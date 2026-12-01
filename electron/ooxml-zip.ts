import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"

/**
 * Shared OOXML package helpers (zip container, XML escaping, relationships).
 * Used by the Office readers in office-bridge.ts and the in-place patchers
 * (office-excel-patch.ts, office-word-patch.ts, office-pptx-patch.ts).
 */

export type OfficeKind = "Excel" | "Word" | "PowerPoint"

const LEGACY_EXT_HINT: Record<OfficeKind, { legacy: string; modern: string; app: string }> = {
  Excel: { legacy: ".xls", modern: ".xlsx", app: "Excel" },
  Word: { legacy: ".doc", modern: ".docx", app: "Word" },
  PowerPoint: { legacy: ".ppt", modern: ".pptx", app: "PowerPoint" },
}

/** First 4 bytes of an OLE2 compound file (legacy .xls / .doc / .ppt). */
const OLE2_MAGIC = 0xe011cfd0
/** First 4 bytes of a zip local file header (`PK\x03\x04`). */
const ZIP_MAGIC = 0x04034b50

export function legacyOfficeMessage(kind: OfficeKind): string {
  const hint = LEGACY_EXT_HINT[kind]
  return `Legacy ${hint.legacy} files are not supported for preview. Click "Open in ${hint.app}" or save it as ${hint.modern}.`
}

/**
 * Throw a clear, user-facing error when `buffer` is not an OOXML zip package.
 * Legacy binary Office files get a dedicated message the panes can act on.
 */
export function assertOoxmlZip(buffer: Buffer, kind: OfficeKind, fileName: string): void {
  if (buffer.length >= 4 && buffer.readUInt32LE(0) === OLE2_MAGIC) {
    throw new Error(legacyOfficeMessage(kind))
  }
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== ZIP_MAGIC) {
    throw new Error(`Invalid ${kind} file (${fileName}): not an Office Open XML package`)
  }
}

/** True when the file starts with the legacy OLE2 compound-file signature. */
export function isLegacyOfficeFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, "r")
    try {
      const head = Buffer.alloc(4)
      const read = fs.readSync(fd, head, 0, 4, 0)
      return read === 4 && head.readUInt32LE(0) === OLE2_MAGIC
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Read every file entry of a zip archive, in central-directory order. */
export function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  if (buffer.length < 22) {
    throw new Error("Invalid Office archive: file is too small")
  }

  // Locate End of Central Directory (0x06054b50) scanning backwards
  const minOffset = Math.max(0, buffer.length - 65557)
  let eocdOffset = -1
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid Office archive: missing ZIP central directory")
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16)
  let offset = cdOffset

  for (let idx = 0; idx < entryCount; idx += 1) {
    if (offset + 46 > buffer.length) break
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break

    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localHeaderOffset = buffer.readUInt32LE(offset + 42)

    const rawName = buffer.toString("utf8", offset + 46, offset + 46 + nameLen)
    const name = rawName.replace(/\\/g, "/")
    offset += 46 + nameLen + extraLen + commentLen

    if (name.endsWith("/")) continue
    if (
      localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      continue
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) continue

    const rawSlice = buffer.subarray(dataStart, dataEnd)
    if (method === 0) {
      entries.set(name, Buffer.from(rawSlice))
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(rawSlice))
    }
  }

  return entries
}

/** Write a deflated zip archive. Entry order is preserved. */
export function writeZipEntries(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8")
    const compressed = zlib.deflateRawSync(entry.data, { level: 6 })
    const checksum = crc32(entry.data)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4) // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8) // Deflate compression
    localHeader.writeUInt16LE(0, 10) // Mod time
    localHeader.writeUInt16LE(0x21, 12) // Mod date (1980-01-01)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(entry.data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // Extra length

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central directory signature
    centralHeader.writeUInt16LE(20, 4) // Version made by
    centralHeader.writeUInt16LE(20, 6) // Version needed
    centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10) // Deflate
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0x21, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(entry.data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(localOffset, 42)

    centralParts.push(centralHeader, nameBuf)
    localOffset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDirBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirBuf.length, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDirBuf, eocd])
}

/** Serialize a (possibly modified) entry map back into a zip, keeping order. */
export function writeZipEntryMap(entries: Map<string, Buffer>): Buffer {
  return writeZipEntries(Array.from(entries, ([name, data]) => ({ name, data })))
}

/** Write `data` to `filePath` through a temp file + rename. */
export function atomicWriteFile(filePath: string, data: Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

/** Modification time in ms, or undefined when the file is missing. */
export function fileMtimeMs(filePath: string): number | undefined {
  try {
    return fs.statSync(filePath).mtimeMs
  } catch {
    return undefined
  }
}

/**
 * True when the caller's snapshot is older than the file on disk.
 * A missing `expectedMtimeMs` means "no conflict check requested".
 */
export function hasMtimeConflict(filePath: string, expectedMtimeMs?: number): boolean {
  if (expectedMtimeMs === undefined) return false
  const current = fileMtimeMs(filePath)
  if (current === undefined) return false
  return Math.abs(current - expectedMtimeMs) > 1
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      switch (entity) {
        case "amp":
          return "&"
        case "lt":
          return "<"
        case "gt":
          return ">"
        case "quot":
          return '"'
        case "apos":
          return "'"
        default:
          if (entity.startsWith("#x") || entity.startsWith("#X")) {
            const code = Number.parseInt(entity.slice(2), 16)
            return Number.isFinite(code) ? String.fromCodePoint(code) : full
          }
          if (entity.startsWith("#")) {
            const code = Number.parseInt(entity.slice(1), 10)
            return Number.isFinite(code) ? String.fromCodePoint(code) : full
          }
          return full
      }
    }
  )
}

export interface OoxmlRelationship {
  id: string
  type: string
  target: string
  targetMode?: string
}

export function parseOoxmlRelationships(relsXml?: string): Map<string, OoxmlRelationship> {
  const map = new Map<string, OoxmlRelationship>()
  if (!relsXml) return map
  const relRegex = /<Relationship\b([^>]*?)\/?>/g
  for (const match of relsXml.matchAll(relRegex)) {
    const attrs = match[1] ?? ""
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1]
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1]
    if (!id || !target) continue
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1] ?? ""
    const targetMode = /\bTargetMode="([^"]+)"/.exec(attrs)?.[1]
    map.set(id, {
      id,
      type,
      target: decodeXmlEntities(target),
      ...(targetMode ? { targetMode } : {}),
    })
  }
  return map
}

export function resolveOoxmlZipTarget(baseDir: string, target: string): string {
  const normalizedTarget = target.replace(/\\/g, "/")
  if (normalizedTarget.startsWith("/")) {
    return normalizedTarget.replace(/^\/+/, "")
  }
  const combined = baseDir
    ? path.posix.normalize(path.posix.join(baseDir, normalizedTarget))
    : path.posix.normalize(normalizedTarget)
  return combined.replace(/^\/+/, "")
}

/** Next unused `rIdN` for a relationships part. */
export function nextRelationshipId(rels: Map<string, OoxmlRelationship>): () => string {
  let max = 0
  for (const id of rels.keys()) {
    const n = Number.parseInt(/^rId(\d+)$/.exec(id)?.[1] ?? "", 10)
    if (Number.isFinite(n) && n > max) max = n
  }
  return () => {
    max += 1
    return `rId${max}`
  }
}

/** Insert `<Relationship .../>` lines before `</Relationships>`. */
export function appendRelationships(relsXml: string, lines: string[]): string {
  if (lines.length === 0) return relsXml
  const idx = relsXml.lastIndexOf("</Relationships>")
  if (idx < 0) return relsXml
  return `${relsXml.slice(0, idx)}${lines.join("")}${relsXml.slice(idx)}`
}

/** Ensure `[Content_Types].xml` has a `<Default>` for each extension. */
export function ensureContentTypeDefaults(
  contentTypesXml: string,
  defaults: Map<string, string>
): string {
  let xml = contentTypesXml
  for (const [ext, mime] of defaults) {
    const re = new RegExp(`<Default\\b[^>]*\\bExtension="${ext}"`, "i")
    if (re.test(xml)) continue
    const idx = xml.lastIndexOf("</Types>")
    if (idx < 0) continue
    xml = `${xml.slice(0, idx)}<Default Extension="${ext}" ContentType="${mime}"/>${xml.slice(idx)}`
  }
  return xml
}
