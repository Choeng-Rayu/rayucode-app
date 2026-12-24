import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import type { BrowserWindow, OpenDialogOptions } from "electron"
import {
  isExplicitOutsideEscapePath,
  resolveExistingWorkspaceFile,
} from "./shared/file-open-resolver.js"
import {
  isPathWithinAnyRoot,
  renameWithWindowsRetry,
} from "./shared/path-and-git-guards.js"

import { getGitBranch } from "./git-bridge.js"

export interface WorkspaceInfo {
  host: string
  project: string
  path: string
  branch: string
}

export interface WorkspaceCodeFile {
  pill: string
  path: string
  language: string
  startLine: number
  lines: string[]
  sizeBytes?: number
  truncated?: boolean
  isBinary?: boolean
  revision?: string
}

export interface WorkspaceWriteFileResult {
  ok: boolean
  file?: WorkspaceCodeFile
  conflict?: boolean
  currentRevision?: string
  error?: string
}

const EXT_TO_LANG: Record<string, string> = {
  ".rs": "rust",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "jsx",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".json": "json",
  ".jsonc": "jsonc",
  ".ipynb": "json",
  ".md": "markdown",
  ".mdx": "markdown",
  ".css": "css",
  ".scss": "scss",
  ".less": "css",
  ".html": "html",
  ".htm": "html",
  ".xml": "xml",
  ".svg": "xml",
  ".toml": "toml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".py": "python",
  ".go": "go",
  ".sql": "sql",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".swift": "swift",
  ".rb": "ruby",
  ".php": "php",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".vue": "vue",
  ".svelte": "svelte",
  ".diff": "diff",
  ".patch": "diff",
}

export function detectLanguageFromPath(filePath: string): string {
  const base = path.basename(filePath).toLowerCase()
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return "dockerfile"
  }
  const ext = path.extname(filePath).toLowerCase()
  return EXT_TO_LANG[ext] ?? "text"
}

function resolveRealpathWithFallback(targetPath: string): string {
  const abs = path.resolve(targetPath)
  const missingSegments: string[] = []
  let probe = abs
  while (true) {
    try {
      const real = fsSync.realpathSync(probe)
      return missingSegments.length > 0
        ? path.join(real, ...missingSegments)
        : real
    } catch {
      const parent = path.dirname(probe)
      if (parent === probe) {
        return abs
      }
      missingSegments.unshift(path.basename(probe))
      probe = parent
    }
  }
}

export function resolveSafeWorkspacePath(
  rootDir: string,
  targetPath: string
): string {
  const normalizedRoot = path.resolve(rootDir)
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(normalizedRoot, targetPath)
  const lexicalRel = path.relative(normalizedRoot, candidate)
  if (lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
    throw new Error("Path escapes active workspace root")
  }
  const realRoot = resolveRealpathWithFallback(normalizedRoot)
  const realCandidate = resolveRealpathWithFallback(candidate)
  const realRel = path.relative(realRoot, realCandidate)
  if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new Error("Path escapes active workspace root via symlink")
  }
  return fsSync.existsSync(candidate) ? realCandidate : candidate
}

function formatHostLabel(): string {
  const platform =
    process.platform === "darwin"
      ? "macOS"
      : process.platform === "win32"
        ? "Windows"
        : "Linux"
  return `Local · ${platform} (${os.arch()})`
}

export async function getWorkspaceInfo(rootDir: string): Promise<WorkspaceInfo> {
  const resolved = path.resolve(rootDir)
  const branch = (await getGitBranch(resolved)) ?? "main"
  return {
    host: formatHostLabel(),
    project: path.basename(resolved),
    path: resolved,
    branch,
  }
}

export const DEFAULT_MAX_READ_BYTES = 2 * 1024 * 1024
export const MAX_READ_BYTES_CEILING = 32 * 1024 * 1024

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

export async function readWorkspaceFile(
  rootDir: string,
  filePath: string,
  maxBytes = DEFAULT_MAX_READ_BYTES,
  extraRoots?: readonly string[]
): Promise<WorkspaceCodeFile> {
  const effectiveMaxBytes = Math.max(
    1,
    Math.min(
      Number.isFinite(maxBytes) ? Math.floor(maxBytes) : DEFAULT_MAX_READ_BYTES,
      MAX_READ_BYTES_CEILING
    )
  )
  const roots = dedupeNonEmptyRoots([...(extraRoots ?? []), rootDir])
  if (isExplicitOutsideEscapePath(filePath, roots)) {
    throw new Error("Path escapes active workspace root")
  }
  const matchedPath = resolveExistingWorkspaceFile(filePath, {
    roots,
    allowedRoots: roots,
  })
  const matchedRoot = matchedPath
    ? (roots.find((root) => isPathWithinAnyRoot([root], matchedPath)) ??
      rootDir)
    : rootDir
  const resolved = matchedPath
    ? resolveRealpathWithFallback(matchedPath)
    : resolveSafeWorkspacePath(rootDir, filePath)
  const realRoot = resolveRealpathWithFallback(matchedRoot)
  const stat = await fs.stat(resolved)
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`)
  }

  const handle = await fs.open(resolved, "r")
  try {
    const readSize = Math.min(stat.size, effectiveMaxBytes)
    const buffer = Buffer.alloc(readSize)
    const { bytesRead } = await handle.read(buffer, 0, readSize, 0)
    const active = buffer.subarray(0, bytesRead)
    const probeLen = Math.min(bytesRead, 8192)
    const hasNulByte = active.subarray(0, probeLen).includes(0)
    const truncated = stat.size > bytesRead
    const relPath =
      path.relative(realRoot, resolved) ||
      path.relative(path.resolve(matchedRoot), resolved) ||
      path.basename(resolved)

    if (hasNulByte) {
      return {
        pill: path.basename(resolved),
        path: relPath,
        language: "text",
        startLine: 1,
        lines: ["[Binary file — preview unavailable]"],
        sizeBytes: stat.size,
        truncated,
        isBinary: true,
      }
    }

    const decoder = new StringDecoder("utf8")
    const content = truncated ? decoder.write(active) : decoder.end(active)
    const revision = truncated
      ? undefined
      : crypto.createHash("sha256").update(active).digest("hex")
    return {
      pill: path.basename(resolved),
      path: relPath,
      language: detectLanguageFromPath(resolved),
      startLine: 1,
      lines: content.split("\n"),
      sizeBytes: stat.size,
      truncated,
      isBinary: false,
      ...(revision ? { revision } : {}),
    }
  } finally {
    await handle.close()
  }
}

const DEFAULT_MAX_WRITE_BYTES = 2 * 1024 * 1024

export async function writeWorkspaceFile(
  rootDir: string,
  filePath: string,
  content: string,
  options?: {
    expectedRevision?: string
    force?: boolean
    maxBytes?: number
  }
): Promise<WorkspaceWriteFileResult> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_WRITE_BYTES
  const nextBytes = Buffer.from(content, "utf8")
  if (nextBytes.byteLength > maxBytes) {
    return {
      ok: false,
      error: `File exceeds maximum editable size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    }
  }

  const resolved = resolveSafeWorkspacePath(rootDir, filePath)
  const realRoot = resolveRealpathWithFallback(rootDir)

  let existingMode: number | undefined
  try {
    const stat = await fs.stat(resolved)
    if (!stat.isFile()) {
      return {
        ok: false,
        error: `Target path is not a file: ${filePath}`,
      }
    }
    existingMode = stat.mode & 0o777
    const existingBytes = await fs.readFile(resolved)
    const probeLen = Math.min(existingBytes.byteLength, 8192)
    if (existingBytes.subarray(0, probeLen).includes(0)) {
      return {
        ok: false,
        error: "Binary files cannot be modified in the code editor.",
      }
    }
    if (options?.expectedRevision && !options?.force) {
      const currentRevision = crypto
        .createHash("sha256")
        .update(existingBytes)
        .digest("hex")
      if (currentRevision !== options.expectedRevision) {
        return {
          ok: false,
          conflict: true,
          currentRevision,
          error:
            "File changed on disk since you opened it. Reload or force save to overwrite.",
        }
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code !== "ENOENT") {
      throw err
    }
  }

  const parentDir = path.dirname(resolved)
  await fs.mkdir(parentDir, { recursive: true })
  // Re-verify parent containment after mkdir in case an intermediate path changed
  resolveSafeWorkspacePath(rootDir, resolved)

  const nonce = crypto.randomBytes(6).toString("hex")
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(resolved)}.rayu-tmp-${process.pid}-${nonce}`
  )
  try {
    await fs.writeFile(
      tmpPath,
      nextBytes,
      existingMode !== undefined ? { mode: existingMode } : undefined
    )
    await renameWithWindowsRetry(tmpPath, resolved, {
      fallbackContent: nextBytes,
      mode: existingMode,
    })
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw err
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
  }

  const relPath =
    path.relative(realRoot, resolved) ||
    path.relative(path.resolve(rootDir), resolved) ||
    path.basename(resolved)
  const revision = crypto.createHash("sha256").update(nextBytes).digest("hex")

  return {
    ok: true,
    file: {
      pill: path.basename(resolved),
      path: relPath,
      language: detectLanguageFromPath(resolved),
      startLine: 1,
      lines: content.split("\n"),
      sizeBytes: nextBytes.byteLength,
      truncated: false,
      isBinary: false,
      revision,
    },
  }
}

export interface PickedWorkspaceEntry {
  name: string
  path: string
  isDirectory: boolean
  dataUrl?: string
  mediaType?: string
}

const IMAGE_EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
}

const MAX_PICKED_IMAGE_BYTES = 10 * 1024 * 1024

export async function pickWorkspaceFiles(
  parentWindow: BrowserWindow | null,
  defaultPath?: string
): Promise<PickedWorkspaceEntry[]> {
  const { dialog } = await import("electron")
  // On Windows, combining `openFile` and `openDirectory` forces IFileOpenDialog's
  // FOS_PICKFOLDERS mode (folder-only picker where files cannot be selected).
  const isWindows = process.platform === "win32"
  const options: OpenDialogOptions = {
    title: isWindows ? "Add Files" : "Add Files or Folders",
    defaultPath,
    properties: isWindows
      ? ["openFile", "multiSelections"]
      : ["openFile", "openDirectory", "multiSelections"],
  }
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)

  if (result.canceled || result.filePaths.length === 0) {
    return []
  }

  const entries: PickedWorkspaceEntry[] = []
  for (const filePath of result.filePaths) {
    let isDirectory = false
    let dataUrl: string | undefined
    let mediaType: string | undefined
    try {
      const stat = await fs.stat(filePath)
      isDirectory = stat.isDirectory()
      if (!isDirectory && stat.size > 0 && stat.size <= MAX_PICKED_IMAGE_BYTES) {
        const mime = IMAGE_EXT_TO_MIME[path.extname(filePath).toLowerCase()]
        if (mime) {
          const bytes = await fs.readFile(filePath)
          mediaType = mime
          dataUrl = `data:${mime};base64,${bytes.toString("base64")}`
        }
      }
    } catch {
      // ignore stat/read errors
    }
    entries.push({
      name: path.basename(filePath) || filePath,
      path: filePath,
      isDirectory,
      ...(dataUrl ? { dataUrl, mediaType } : {}),
    })
  }
  return entries
}

export async function pickWorkspaceFolder(
  parentWindow: BrowserWindow | null
): Promise<string | null> {
  const { dialog } = await import("electron")
  const options: OpenDialogOptions = {
    title: "Open Project Workspace",
    properties: ["openDirectory", "createDirectory"],
  }
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  return result.filePaths[0]
}
