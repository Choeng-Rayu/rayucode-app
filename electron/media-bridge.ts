import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"

import { getRayuConfigDir } from "./auth-bridge.js"
import {
  isExplicitOutsideEscapePath,
  resolveExistingWorkspaceFile,
  sanitizeFileOpenTarget,
} from "./shared/file-open-resolver.js"
import {
  expandHomePath,
  isPathWithinAnyRoot,
  normalizeFsPathForCompare,
} from "./shared/path-and-git-guards.js"

const allowedExternalMediaPaths = new Set<string>()

export function allowExternalMediaPath(filePath: string): void {
  try {
    allowedExternalMediaPaths.add(
      normalizeFsPathForCompare(fs.realpathSync(path.resolve(filePath)))
    )
  } catch {
    allowedExternalMediaPaths.add(normalizeFsPathForCompare(filePath))
  }
}

export type MediaAssetCategory = "video" | "audio" | "image" | "pdf"

export interface MediaAssetDescriptor {
  token: string
  mediaUrl: string
  filePath: string
  fileName: string
  ext: string
  mime: string
  category: MediaAssetCategory
  sizeBytes: number
  modifiedAt: string
  textContent?: string
}

interface MediaTypeSpec {
  mime: string
  category: MediaAssetCategory
}

const EXT_TO_MEDIA_SPEC: Record<string, MediaTypeSpec> = {
  // Video
  ".mp4": { mime: "video/mp4", category: "video" },
  ".m4v": { mime: "video/mp4", category: "video" },
  ".webm": { mime: "video/webm", category: "video" },
  ".mov": { mime: "video/quicktime", category: "video" },
  ".mkv": { mime: "video/x-matroska", category: "video" },
  ".ogv": { mime: "video/ogg", category: "video" },
  ".avi": { mime: "video/x-msvideo", category: "video" },

  // Audio
  ".mp3": { mime: "audio/mpeg", category: "audio" },
  ".wav": { mime: "audio/wav", category: "audio" },
  ".m4a": { mime: "audio/mp4", category: "audio" },
  ".ogg": { mime: "audio/ogg", category: "audio" },
  ".flac": { mime: "audio/flac", category: "audio" },
  ".aac": { mime: "audio/aac", category: "audio" },
  ".opus": { mime: "audio/opus", category: "audio" },

  // Image & SVG
  ".png": { mime: "image/png", category: "image" },
  ".jpg": { mime: "image/jpeg", category: "image" },
  ".jpeg": { mime: "image/jpeg", category: "image" },
  ".gif": { mime: "image/gif", category: "image" },
  ".webp": { mime: "image/webp", category: "image" },
  ".avif": { mime: "image/avif", category: "image" },
  ".bmp": { mime: "image/bmp", category: "image" },
  ".ico": { mime: "image/x-icon", category: "image" },
  ".svg": { mime: "image/svg+xml", category: "image" },

  // PDF
  ".pdf": { mime: "application/pdf", category: "pdf" },
}

export const MEDIA_PICKER_FILTERS: Record<
  MediaAssetCategory | "any",
  Array<{ name: string; extensions: string[] }>
> = {
  video: [
    { name: "Video Files", extensions: ["mp4", "m4v", "webm", "mov", "mkv", "ogv", "avi"] },
  ],
  audio: [
    { name: "Audio Files", extensions: ["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"] },
  ],
  image: [
    { name: "Image Files", extensions: ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"] },
  ],
  pdf: [{ name: "PDF Documents", extensions: ["pdf"] }],
  any: [
    {
      name: "Media & Documents",
      extensions: [
        "mp4",
        "m4v",
        "webm",
        "mov",
        "mkv",
        "mp3",
        "wav",
        "m4a",
        "ogg",
        "flac",
        "png",
        "jpg",
        "jpeg",
        "gif",
        "webp",
        "svg",
        "pdf",
      ],
    },
  ],
}

export const RAYU_MEDIA_SCHEME = "rayu-media"

const MAX_REGISTERED_ASSETS = 256
const MAX_SVG_TEXT_BYTES = 512 * 1024

interface RegisteredMediaEntry {
  absPath: string
  mime: string
  category: MediaAssetCategory
  createdAt: number
}

const mediaRegistry = new Map<string, RegisteredMediaEntry>()
const pathToToken = new Map<string, string>()

function expandMediaPath(rawPath: string, workspaceDir: string): string {
  const trimmed = rawPath.trim()
  const resolveCandidate = (candidate: string): string => {
    if (candidate.startsWith("file://")) {
      try {
        return path.resolve(fileURLToPath(candidate))
      } catch {
        // fall through
      }
    }
    const expanded = expandHomePath(candidate)
    if (path.isAbsolute(expanded)) {
      return path.resolve(expanded)
    }
    return path.resolve(workspaceDir, expanded)
  }

  const direct = resolveCandidate(trimmed)
  if (fs.existsSync(direct) || !/%[0-9a-fA-F]{2}/.test(trimmed)) {
    return direct
  }
  try {
    const decodedPath = resolveCandidate(decodeURIComponent(trimmed))
    if (fs.existsSync(decodedPath)) {
      return decodedPath
    }
  } catch {
    // ignore malformed URI escapes
  }
  return direct
}

export function getMediaTypeSpec(filePath: string): MediaTypeSpec | null {
  const ext = path.extname(filePath).toLowerCase()
  return EXT_TO_MEDIA_SPEC[ext] ?? null
}

function registerMediaEntry(
  absPath: string,
  spec: MediaTypeSpec
): string {
  const pathKey = normalizeFsPathForCompare(absPath)
  const existing = pathToToken.get(pathKey)
  if (existing && mediaRegistry.has(existing)) {
    // Refresh insertion order for LRU retention
    const entry = mediaRegistry.get(existing)!
    mediaRegistry.delete(existing)
    mediaRegistry.set(existing, {
      ...entry,
      mime: spec.mime,
      category: spec.category,
      createdAt: Date.now(),
    })
    return existing
  }

  const token = crypto.randomBytes(16).toString("hex")
  mediaRegistry.set(token, {
    absPath,
    mime: spec.mime,
    category: spec.category,
    createdAt: Date.now(),
  })
  pathToToken.set(pathKey, token)

  while (mediaRegistry.size > MAX_REGISTERED_ASSETS) {
    const oldestKey = mediaRegistry.keys().next().value
    if (!oldestKey) break
    const evicted = mediaRegistry.get(oldestKey)
    mediaRegistry.delete(oldestKey)
    if (
      evicted &&
      pathToToken.get(normalizeFsPathForCompare(evicted.absPath)) === oldestKey
    ) {
      pathToToken.delete(normalizeFsPathForCompare(evicted.absPath))
    }
  }

  return token
}

export function clearMediaRegistryForTests(): void {
  mediaRegistry.clear()
  pathToToken.clear()
}

function dedupeNonEmptyRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of roots) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = path.resolve(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

function isAllowedExternalMediaCandidate(candidatePath: string): boolean {
  let realCandidate: string
  try {
    realCandidate = fs.realpathSync(candidatePath)
  } catch {
    return false
  }
  return allowedExternalMediaPaths.has(normalizeFsPathForCompare(realCandidate))
}

export function inspectMediaFile(
  workspaceDir: string,
  targetPath: string,
  extraRoots?: readonly string[]
): MediaAssetDescriptor {
  const roots = dedupeNonEmptyRoots([...(extraRoots ?? []), workspaceDir])
  const allowedRoots = dedupeNonEmptyRoots([...roots, getRayuConfigDir()])
  const fallbackRoot = roots[0] ?? workspaceDir

  const direct = expandMediaPath(targetPath, fallbackRoot)
  let resolved = direct
  if (!isAllowedExternalMediaCandidate(direct)) {
    const sanitized = sanitizeFileOpenTarget(targetPath).path || targetPath
    const sanitizedDirect = expandMediaPath(sanitized, fallbackRoot)
    if (isAllowedExternalMediaCandidate(sanitizedDirect)) {
      resolved = sanitizedDirect
    } else if (!isExplicitOutsideEscapePath(targetPath, allowedRoots)) {
      resolved =
        resolveExistingWorkspaceFile(targetPath, { roots, allowedRoots }) ??
        sanitizedDirect
    } else {
      resolved = sanitizedDirect
    }
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`Media file not found: ${resolved}`)
  }

  const stat = fs.statSync(resolved)
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${resolved}`)
  }

  const ext = path.extname(resolved).toLowerCase()
  const spec = EXT_TO_MEDIA_SPEC[ext]
  if (!spec) {
    throw new Error(`Unsupported media file type: ${ext || path.basename(resolved)}`)
  }

  const realPath = fs.realpathSync(resolved)
  if (
    !allowedExternalMediaPaths.has(normalizeFsPathForCompare(realPath)) &&
    !isPathWithinAnyRoot(allowedRoots, realPath)
  ) {
    throw new Error(
      `Refused to inspect media outside the active workspace or Rayu directory: ${path.basename(resolved)}`
    )
  }
  const token = registerMediaEntry(realPath, spec)
  const fileName = path.basename(resolved)
  const encodedFileName = encodeURIComponent(fileName)
  const cacheBust = Math.round(stat.mtimeMs)
  const mediaUrl = `${RAYU_MEDIA_SCHEME}://asset/${token}/${encodedFileName}?v=${cacheBust}`

  let textContent: string | undefined
  if (ext === ".svg" && stat.size <= MAX_SVG_TEXT_BYTES) {
    try {
      textContent = fs.readFileSync(realPath, "utf8")
    } catch {
      // ignore read failure for optional SVG source view
    }
  }

  return {
    token,
    mediaUrl,
    filePath: resolved,
    fileName,
    ext,
    mime: spec.mime,
    category: spec.category,
    sizeBytes: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    ...(textContent !== undefined ? { textContent } : {}),
  }
}

export function parseByteRangeHeader(
  rangeHeader: string,
  fileSize: number
): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) return null

  const [, rawStart, rawEnd] = match
  if (fileSize <= 0) return "unsatisfiable"

  if (rawStart === "" && rawEnd === "") {
    return "unsatisfiable"
  }

  // Suffix byte-range: bytes=-500 (last 500 bytes)
  if (rawStart === "") {
    const suffixLength = Number.parseInt(rawEnd, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return "unsatisfiable"
    }
    const start = Math.max(0, fileSize - suffixLength)
    return { start, end: fileSize - 1 }
  }

  const start = Number.parseInt(rawStart, 10)
  if (!Number.isFinite(start) || start < 0 || start >= fileSize) {
    return "unsatisfiable"
  }

  if (rawEnd === "") {
    return { start, end: fileSize - 1 }
  }

  const requestedEnd = Number.parseInt(rawEnd, 10)
  if (!Number.isFinite(requestedEnd) || requestedEnd < start) {
    return "unsatisfiable"
  }

  return { start, end: Math.min(requestedEnd, fileSize - 1) }
}

export async function handleMediaProtocolRequest(
  request: Request
): Promise<Response> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(request.url)
  } catch {
    return new Response("Invalid media URL", { status: 400 })
  }

  if (parsedUrl.protocol !== `${RAYU_MEDIA_SCHEME}:` || parsedUrl.hostname !== "asset") {
    return new Response("Not found", { status: 404 })
  }

  const segments = parsedUrl.pathname.split("/").filter(Boolean)
  const token = segments[0] ?? ""
  const entry = mediaRegistry.get(token)
  if (!entry) {
    return new Response("Media asset not found or expired", { status: 404 })
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(entry.absPath)
    if (!stat.isFile()) {
      return new Response("Media asset is not a file", { status: 404 })
    }
  } catch {
    return new Response("Media file missing on disk", { status: 404 })
  }

  const fileSize = stat.size
  const method = request.method.toUpperCase()
  const baseHeaders: Record<string, string> = {
    "Content-Type": entry.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  }

  const rangeHeader = request.headers.get("range")
  if (rangeHeader) {
    const parsedRange = parseByteRangeHeader(rangeHeader, fileSize)
    if (parsedRange === "unsatisfiable") {
      return new Response("Requested range not satisfiable", {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${fileSize}`,
        },
      })
    }

    if (parsedRange) {
      const { start, end } = parsedRange
      const chunkLength = end - start + 1
      const headers = {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": String(chunkLength),
      }
      if (method === "HEAD") {
        return new Response(null, { status: 206, headers })
      }
      const stream = fs.createReadStream(entry.absPath, { start, end })
      stream.on("error", () => {
        stream.destroy()
      })
      if (request.signal) {
        request.signal.addEventListener(
          "abort",
          () => {
            stream.destroy()
          },
          { once: true }
        )
      }
      return new Response(
        Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0],
        {
          status: 206,
          headers,
        }
      )
    }
  }

  const headers = {
    ...baseHeaders,
    "Content-Length": String(fileSize),
  }
  if (method === "HEAD") {
    return new Response(null, { status: 200, headers })
  }

  const stream = fs.createReadStream(entry.absPath)
  stream.on("error", () => {
    stream.destroy()
  })
  if (request.signal) {
    request.signal.addEventListener(
      "abort",
      () => {
        stream.destroy()
      },
      { once: true }
    )
  }
  return new Response(
    Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0],
    {
      status: 200,
      headers,
    }
  )
}
