import crypto from "node:crypto"
import type { WriteStream } from "node:fs"
import path from "node:path"
import { type Readable, type Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import zlib from "node:zlib"

import { isInsideDir, isSafeAssetFilename } from "./path-and-git-guards.js"
import fs from "./real-fs.js"

export type DesktopUpdateStrategy =
  | "full"
  | "delta"
  | "app-asar"
  | "app-asar-delta"
  | "mac-bundle-patch"

export type StagedArtifactKind = "full" | "app-asar" | "mac-bundle-dir"

export interface DesktopAsarDeltaEntry {
  fromVersion: string
  baseSha16: string
  asset: string
  sha256: string
  size: number
  windowLog: number
}

export interface DesktopAsarTargetManifest {
  sha256: string
  size: number
  zstAsset: string
  zstSha256: string
  zstSize: number
  deltas: DesktopAsarDeltaEntry[]
}

export interface DesktopBinaryDeltaEntry {
  targetAsset: string
  targetSha256: string
  targetSize: number
  fromVersion: string
  baseSha16: string
  asset: string
  sha256: string
  size: number
  windowLog: number
}

export interface DesktopMacBundlePatchEntry {
  fromVersion: string
  baseBundleSha16: string
  asset: string
  sha256: string
  size: number
  deletedPaths: string[]
  targetTreeDigest: string
}

export interface DesktopUpdateManifest {
  schemaVersion: 1
  tag: string
  version: string
  electronVersion: string
  appAsarTargets: Record<string, DesktopAsarTargetManifest>
  binaryDeltas: DesktopBinaryDeltaEntry[]
  macBundlePatches: Record<string, DesktopMacBundlePatchEntry[]>
}

interface ZstdZlibLike {
  createZstdDecompress?: (options?: {
    dictionary?: Uint8Array
    params?: Record<number, number>
  }) => Transform
  constants?: {
    ZSTD_d_windowLogMax?: number
  }
}

const DEFAULT_WINDOW_LOG_MAX = 30
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i
const SHA16_HEX_RE = /^[0-9a-f]{16}$/i

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0
}

function isSafeRelativeBundlePath(rel: string): boolean {
  if (!rel || rel.includes("\0") || rel.includes("\\")) return false
  if (rel.startsWith("/") || rel.endsWith("/")) return false
  const segments = rel.split("/")
  return segments.every((s) => s.length > 0 && s !== "." && s !== "..")
}

export function parseDesktopUpdateManifest(
  raw: unknown
): DesktopUpdateManifest | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== 1) return null
  if (!isNonEmptyString(obj.tag) || !isNonEmptyString(obj.version)) return null

  const electronVersion =
    typeof obj.electronVersion === "string" ? obj.electronVersion.trim() : ""

  // Releases up to 0.1.39 cannot read app.asar, and a patch in the old place
  // makes their update fail. New patches live under `asarPatches`, which those
  // versions ignore, so they download the full package instead.
  const patches = (
    obj.asarPatches && typeof obj.asarPatches === "object"
      ? obj.asarPatches
      : obj
  ) as Record<string, unknown>

  const appAsarTargets: Record<string, DesktopAsarTargetManifest> = {}
  if (patches.appAsarTargets && typeof patches.appAsarTargets === "object") {
    for (const [key, val] of Object.entries(
      patches.appAsarTargets as Record<string, unknown>
    )) {
      if (!val || typeof val !== "object") continue
      const t = val as Record<string, unknown>
      if (
        !isNonEmptyString(t.sha256) ||
        !SHA256_HEX_RE.test(t.sha256) ||
        !isPositiveInt(t.size) ||
        !isNonEmptyString(t.zstAsset) ||
        !isSafeAssetFilename(t.zstAsset) ||
        !isNonEmptyString(t.zstSha256) ||
        !SHA256_HEX_RE.test(t.zstSha256) ||
        !isPositiveInt(t.zstSize)
      ) {
        continue
      }
      const deltas: DesktopAsarDeltaEntry[] = []
      if (Array.isArray(t.deltas)) {
        for (const dRaw of t.deltas) {
          if (!dRaw || typeof dRaw !== "object") continue
          const d = dRaw as Record<string, unknown>
          if (
            isNonEmptyString(d.fromVersion) &&
            isNonEmptyString(d.baseSha16) &&
            SHA16_HEX_RE.test(d.baseSha16) &&
            isNonEmptyString(d.asset) &&
            isSafeAssetFilename(d.asset) &&
            isNonEmptyString(d.sha256) &&
            SHA256_HEX_RE.test(d.sha256) &&
            isPositiveInt(d.size) &&
            isPositiveInt(d.windowLog)
          ) {
            deltas.push({
              fromVersion: d.fromVersion.trim(),
              baseSha16: d.baseSha16.toLowerCase(),
              asset: d.asset.trim(),
              sha256: d.sha256.toLowerCase(),
              size: d.size,
              windowLog: d.windowLog,
            })
          }
        }
      }
      appAsarTargets[key] = {
        sha256: t.sha256.toLowerCase(),
        size: t.size,
        zstAsset: t.zstAsset.trim(),
        zstSha256: t.zstSha256.toLowerCase(),
        zstSize: t.zstSize,
        deltas,
      }
    }
  }

  const binaryDeltas: DesktopBinaryDeltaEntry[] = []
  if (Array.isArray(obj.binaryDeltas)) {
    for (const dRaw of obj.binaryDeltas) {
      if (!dRaw || typeof dRaw !== "object") continue
      const d = dRaw as Record<string, unknown>
      if (
        isNonEmptyString(d.targetAsset) &&
        isSafeAssetFilename(d.targetAsset) &&
        isNonEmptyString(d.targetSha256) &&
        SHA256_HEX_RE.test(d.targetSha256) &&
        isPositiveInt(d.targetSize) &&
        isNonEmptyString(d.fromVersion) &&
        isNonEmptyString(d.baseSha16) &&
        SHA16_HEX_RE.test(d.baseSha16) &&
        isNonEmptyString(d.asset) &&
        isSafeAssetFilename(d.asset) &&
        isNonEmptyString(d.sha256) &&
        SHA256_HEX_RE.test(d.sha256) &&
        isPositiveInt(d.size) &&
        isPositiveInt(d.windowLog)
      ) {
        binaryDeltas.push({
          targetAsset: d.targetAsset.trim(),
          targetSha256: d.targetSha256.toLowerCase(),
          targetSize: d.targetSize,
          fromVersion: d.fromVersion.trim(),
          baseSha16: d.baseSha16.toLowerCase(),
          asset: d.asset.trim(),
          sha256: d.sha256.toLowerCase(),
          size: d.size,
          windowLog: d.windowLog,
        })
      }
    }
  }

  const macBundlePatches: Record<string, DesktopMacBundlePatchEntry[]> = {}
  if (patches.macBundlePatches && typeof patches.macBundlePatches === "object") {
    for (const [key, listRaw] of Object.entries(
      patches.macBundlePatches as Record<string, unknown>
    )) {
      if (!Array.isArray(listRaw)) continue
      const entries: DesktopMacBundlePatchEntry[] = []
      for (const pRaw of listRaw) {
        if (!pRaw || typeof pRaw !== "object") continue
        const p = pRaw as Record<string, unknown>
        if (
          !isNonEmptyString(p.fromVersion) ||
          !isNonEmptyString(p.baseBundleSha16) ||
          !SHA16_HEX_RE.test(p.baseBundleSha16) ||
          !isNonEmptyString(p.asset) ||
          !isSafeAssetFilename(p.asset) ||
          !isNonEmptyString(p.sha256) ||
          !SHA256_HEX_RE.test(p.sha256) ||
          !isPositiveInt(p.size) ||
          !isNonEmptyString(p.targetTreeDigest) ||
          !SHA256_HEX_RE.test(p.targetTreeDigest) ||
          !Array.isArray(p.deletedPaths)
        ) {
          continue
        }
        const deletedPaths: string[] = []
        let allSafe = true
        for (const dp of p.deletedPaths) {
          if (typeof dp !== "string" || !isSafeRelativeBundlePath(dp)) {
            allSafe = false
            break
          }
          deletedPaths.push(dp)
        }
        if (!allSafe) continue
        entries.push({
          fromVersion: p.fromVersion.trim(),
          baseBundleSha16: p.baseBundleSha16.toLowerCase(),
          asset: p.asset.trim(),
          sha256: p.sha256.toLowerCase(),
          size: p.size,
          deletedPaths,
          targetTreeDigest: p.targetTreeDigest.toLowerCase(),
        })
      }
      if (entries.length > 0) {
        macBundlePatches[key] = entries
      }
    }
  }

  return {
    schemaVersion: 1,
    tag: obj.tag.trim(),
    version: obj.version.trim(),
    electronVersion,
    appAsarTargets,
    binaryDeltas,
    macBundlePatches,
  }
}

export async function sha256FileAsync(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256")
    const stream = fs.createReadStream(filePath)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("error", reject)
    stream.on("end", () => resolve(hash.digest("hex").toLowerCase()))
  })
}

export function sha256FileSync(filePath: string): string {
  const hash = crypto.createHash("sha256")
  const fd = fs.openSync(filePath, "r")
  try {
    const buf = Buffer.allocUnsafe(256 * 1024)
    let read = 0
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, read))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest("hex").toLowerCase()
}

export async function decompressZstdFile(
  zstPath: string,
  destPath: string,
  options?: {
    dictionaryPath?: string
    windowLogMax?: number
  }
): Promise<void> {
  const z = zlib as unknown as ZstdZlibLike
  if (typeof z.createZstdDecompress !== "function") {
    throw new Error("Current Node/Electron runtime does not support native zstd.")
  }

  const decOpts: {
    dictionary?: Uint8Array
    params?: Record<number, number>
  } = {}

  if (options?.dictionaryPath) {
    decOpts.dictionary = await fs.promises.readFile(options.dictionaryPath)
  }
  const windowLogKey = z.constants?.ZSTD_d_windowLogMax
  if (typeof windowLogKey === "number") {
    decOpts.params = {
      [windowLogKey]: Math.max(
        options?.windowLogMax ?? DEFAULT_WINDOW_LOG_MAX,
        DEFAULT_WINDOW_LOG_MAX
      ),
    }
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  await pipeline(
    fs.createReadStream(zstPath),
    z.createZstdDecompress(decOpts),
    fs.createWriteStream(destPath)
  )
}

function readTarString(buf: Buffer, offset: number, length: number): string {
  let end = offset
  const max = Math.min(buf.length, offset + length)
  while (end < max && buf[end] !== 0) {
    end += 1
  }
  return buf.subarray(offset, end).toString("utf8")
}

function readTarOctal(buf: Buffer, offset: number, length: number): number {
  if (offset < buf.length && (buf[offset] & 0x80) !== 0) {
    // GNU base-256 big-endian numeric encoding
    let value = 0
    for (let i = 1; i < length; i += 1) {
      value = value * 256 + buf[offset + i]
    }
    return value
  }
  const raw = readTarString(buf, offset, length).trim()
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 8)
  return Number.isFinite(parsed) ? parsed : 0
}

function parsePaxRecords(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let pos = 0
  while (pos < data.length) {
    const spaceIdx = data.indexOf(0x20, pos)
    if (spaceIdx === -1) break
    const lenStr = data.subarray(pos, spaceIdx).toString("ascii").trim()
    const recordLen = Number.parseInt(lenStr, 10)
    if (!Number.isFinite(recordLen) || recordLen <= 0 || pos + recordLen > data.length) {
      break
    }
    const body = data.subarray(spaceIdx + 1, pos + recordLen)
    const trimmedBody =
      body.length > 0 && body[body.length - 1] === 0x0a
        ? body.subarray(0, body.length - 1)
        : body
    const eqIdx = trimmedBody.indexOf(0x3d)
    if (eqIdx > 0) {
      const key = trimmedBody.subarray(0, eqIdx).toString("utf8")
      const value = trimmedBody.subarray(eqIdx + 1).toString("utf8")
      out[key] = value
    }
    pos += recordLen
  }
  return out
}

function normalizeTarRelativePath(rawPath: string): string | null {
  let cleaned = rawPath.replace(/\\/g, "/").replace(/^(\.\/)+/, "")
  while (cleaned.endsWith("/")) {
    cleaned = cleaned.slice(0, -1)
  }
  if (!cleaned || cleaned === ".") return null
  if (!isSafeRelativeBundlePath(cleaned)) {
    throw new Error(`Refused unsafe tar entry path "${rawPath}".`)
  }
  return cleaned
}

function removeExistingEntry(targetPath: string): void {
  try {
    const lst = fs.lstatSync(targetPath)
    if (lst.isDirectory()) {
      fs.rmSync(targetPath, { recursive: true, force: true })
    } else {
      fs.unlinkSync(targetPath)
    }
  } catch {
    // does not exist
  }
}

/**
 * Pure Node.js POSIX/PAX/GNU streaming tar extractor for desktop patch archives.
 * Enforces strict root containment for both file paths and symlink targets.
 */
export async function extractTarStreamToDir(
  tarStream: Readable,
  destDir: string
): Promise<void> {
  const resolvedRoot = path.resolve(destDir)
  fs.mkdirSync(resolvedRoot, { recursive: true })

  let buffer: Buffer = Buffer.alloc(0)
  let state: "header" | "file" | "meta" | "skip" = "header"
  let remainingBytes = 0
  let paddingBytes = 0
  let currentWriteStream: WriteStream | null = null
  let currentFileDest = ""
  let currentFileMode = 0o644
  let currentMetaKind: "pax" | "gnu-longname" | "gnu-longlink" = "pax"
  let currentMetaChunks: Buffer[] = []
  let nextPax: Record<string, string> | null = null
  let nextLongName: string | null = null
  let nextLongLink: string | null = null

  const flushWriteStream = async (ws: WriteStream): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      ws.on("error", reject)
      ws.end(() => resolve())
    })
  }

  for await (const rawChunk of tarStream) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
    buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk

    while (true) {
      if (state === "header") {
        if (buffer.length < 512) break
        const header = buffer.subarray(0, 512)
        buffer = buffer.subarray(512)

        // End-of-archive zero block
        let allZero = true
        for (let i = 0; i < 512; i += 1) {
          if (header[i] !== 0) {
            allZero = false
            break
          }
        }
        if (allZero) continue

        const typeFlag = String.fromCharCode(header[156] || 0x30)
        const mode = readTarOctal(header, 100, 8)
        let size = readTarOctal(header, 124, 12)
        const nameField = readTarString(header, 0, 100)
        const prefixField = readTarString(header, 345, 155)
        const linkField = readTarString(header, 157, 100)

        if (typeFlag === "x" || typeFlag === "g" || typeFlag === "L" || typeFlag === "K") {
          remainingBytes = size
          paddingBytes = (512 - (size % 512)) % 512
          currentMetaChunks = []
          if (typeFlag === "L") currentMetaKind = "gnu-longname"
          else if (typeFlag === "K") currentMetaKind = "gnu-longlink"
          else currentMetaKind = "pax"
          state = remainingBytes > 0 ? "meta" : "header"
          continue
        }

        const pax = nextPax
        nextPax = null
        const longName = nextLongName
        nextLongName = null
        const longLink = nextLongLink
        nextLongLink = null

        if (pax?.size) {
          const paxSize = Number.parseInt(pax.size, 10)
          if (Number.isFinite(paxSize) && paxSize >= 0) {
            size = paxSize
          }
        }

        const rawName =
          pax?.path ??
          longName ??
          (prefixField ? `${prefixField}/${nameField}` : nameField)
        const rawLink = pax?.linkpath ?? longLink ?? linkField

        remainingBytes = size
        paddingBytes = (512 - (size % 512)) % 512

        const relPath = normalizeTarRelativePath(rawName)
        if (!relPath) {
          if (remainingBytes > 0 || paddingBytes > 0) {
            remainingBytes += paddingBytes
            paddingBytes = 0
            state = "skip"
          }
          continue
        }

        const targetPath = path.resolve(resolvedRoot, relPath)
        if (!isInsideDir(resolvedRoot, targetPath)) {
          throw new Error(`Tar entry "${relPath}" escapes destination directory.`)
        }

        if (typeFlag === "5") {
          fs.mkdirSync(targetPath, { recursive: true })
          if (remainingBytes > 0 || paddingBytes > 0) {
            remainingBytes += paddingBytes
            paddingBytes = 0
            state = "skip"
          }
          continue
        }

        if (typeFlag === "2") {
          if (!rawLink || rawLink.includes("\0") || path.isAbsolute(rawLink)) {
            throw new Error(`Refused unsafe symlink target "${rawLink}" for "${relPath}".`)
          }
          const resolvedLinkTarget = path.resolve(path.dirname(targetPath), rawLink)
          if (!isInsideDir(resolvedRoot, resolvedLinkTarget)) {
            throw new Error(`Symlink "${relPath}" -> "${rawLink}" escapes destination directory.`)
          }
          fs.mkdirSync(path.dirname(targetPath), { recursive: true })
          removeExistingEntry(targetPath)
          fs.symlinkSync(rawLink, targetPath)
          if (remainingBytes > 0 || paddingBytes > 0) {
            remainingBytes += paddingBytes
            paddingBytes = 0
            state = "skip"
          }
          continue
        }

        if (typeFlag === "0" || typeFlag === "\0") {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true })
          removeExistingEntry(targetPath)
          currentFileDest = targetPath
          currentFileMode = (mode & 0o111) !== 0 ? 0o755 : 0o644
          if (remainingBytes === 0) {
            fs.writeFileSync(targetPath, Buffer.alloc(0), { mode: currentFileMode })
            fs.chmodSync(targetPath, currentFileMode)
            if (paddingBytes > 0) {
              remainingBytes = paddingBytes
              paddingBytes = 0
              state = "skip"
            }
          } else {
            currentWriteStream = fs.createWriteStream(targetPath, {
              mode: currentFileMode,
            })
            state = "file"
          }
          continue
        }

        // Ignore unsupported metadata/header records by skipping their payload
        if (remainingBytes > 0 || paddingBytes > 0) {
          remainingBytes += paddingBytes
          paddingBytes = 0
          state = "skip"
        }
        continue
      }

      if (state === "meta") {
        if (buffer.length === 0) break
        const take = Math.min(buffer.length, remainingBytes)
        currentMetaChunks.push(buffer.subarray(0, take))
        buffer = buffer.subarray(take)
        remainingBytes -= take
        if (remainingBytes === 0) {
          const metaBuf = Buffer.concat(currentMetaChunks)
          currentMetaChunks = []
          if (currentMetaKind === "pax") {
            nextPax = parsePaxRecords(metaBuf)
          } else {
            const nul = metaBuf.indexOf(0)
            const text = (nul >= 0 ? metaBuf.subarray(0, nul) : metaBuf).toString("utf8")
            if (currentMetaKind === "gnu-longname") {
              nextLongName = text
            } else {
              nextLongLink = text
            }
          }
          if (paddingBytes > 0) {
            remainingBytes = paddingBytes
            paddingBytes = 0
            state = "skip"
          } else {
            state = "header"
          }
        }
        continue
      }

      if (state === "file") {
        if (buffer.length === 0) break
        const take = Math.min(buffer.length, remainingBytes)
        const slice = buffer.subarray(0, take)
        buffer = buffer.subarray(take)
        remainingBytes -= take
        if (currentWriteStream && !currentWriteStream.write(slice)) {
          await new Promise<void>((resolve) =>
            currentWriteStream!.once("drain", resolve)
          )
        }
        if (remainingBytes === 0) {
          if (currentWriteStream) {
            const ws = currentWriteStream
            currentWriteStream = null
            await flushWriteStream(ws)
            fs.chmodSync(currentFileDest, currentFileMode)
          }
          if (paddingBytes > 0) {
            remainingBytes = paddingBytes
            paddingBytes = 0
            state = "skip"
          } else {
            state = "header"
          }
        }
        continue
      }

      if (state === "skip") {
        if (buffer.length === 0) break
        const take = Math.min(buffer.length, remainingBytes)
        buffer = buffer.subarray(take)
        remainingBytes -= take
        if (remainingBytes === 0) {
          state = "header"
        }
      }
    }
  }

  if (currentWriteStream) {
    currentWriteStream.destroy()
    throw new Error("Truncated tar archive during desktop patch extraction.")
  }
}

export async function extractTarZstToDir(
  tarZstPath: string,
  destDir: string
): Promise<void> {
  const z = zlib as unknown as ZstdZlibLike
  if (typeof z.createZstdDecompress !== "function") {
    throw new Error("Current Node/Electron runtime does not support native zstd.")
  }
  const src = fs.createReadStream(tarZstPath)
  const zstdStream = z.createZstdDecompress()
  src.on("error", (err) => zstdStream.destroy(err))
  src.pipe(zstdStream)
  try {
    await extractTarStreamToDir(zstdStream as unknown as Readable, destDir)
  } finally {
    src.destroy()
    zstdStream.destroy()
  }
}

/**
 * Compute the deterministic SHA-256 digest of every file and symlink inside a
 * macOS `.app` bundle. Must match `scripts/build-desktop-deltas.mjs`.
 */
export function computeBundleTreeDigest(bundleDir: string): string {
  const entries = new Map<
    string,
    { type: "F"; mode: "755" | "644"; sha256: string } | { type: "L"; target: string }
  >()

  function walk(absDir: string, relPrefix: string): void {
    for (const item of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (item.name === ".DS_Store") continue
      const absPath = path.join(absDir, item.name)
      const relPosix = relPrefix ? `${relPrefix}/${item.name}` : item.name
      const lst = fs.lstatSync(absPath)
      if (lst.isSymbolicLink()) {
        entries.set(relPosix, {
          type: "L",
          target: fs.readlinkSync(absPath),
        })
      } else if (lst.isDirectory()) {
        walk(absPath, relPosix)
      } else if (lst.isFile()) {
        entries.set(relPosix, {
          type: "F",
          mode: (lst.mode & 0o111) !== 0 ? "755" : "644",
          sha256: sha256FileSync(absPath),
        })
      }
    }
  }

  walk(bundleDir, "")
  const sortedPaths = [...entries.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )
  const hash = crypto.createHash("sha256")
  for (const rel of sortedPaths) {
    const meta = entries.get(rel)
    if (!meta) continue
    if (meta.type === "F") {
      hash.update(`F\t${rel}\t${meta.mode}\t${meta.sha256}\n`, "utf8")
    } else {
      hash.update(`L\t${rel}\t${meta.target}\n`, "utf8")
    }
  }
  return hash.digest("hex").toLowerCase()
}

export function computeMacBaseBundleSha16(bundleDir: string): string | null {
  const infoPlist = path.join(bundleDir, "Contents", "Info.plist")
  const appAsar = path.join(bundleDir, "Contents", "Resources", "app.asar")
  if (!fs.existsSync(infoPlist) || !fs.existsSync(appAsar)) {
    return null
  }
  const digest = crypto
    .createHash("sha256")
    .update(`${sha256FileSync(infoPlist)}:${sha256FileSync(appAsar)}`, "utf8")
    .digest("hex")
  return digest.slice(0, 16).toLowerCase()
}
