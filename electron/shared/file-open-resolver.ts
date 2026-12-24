import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isInsideDir, isPathWithinAnyRoot } from "./path-and-git-guards.js"

const DEFAULT_MAX_WALK_DEPTH = 8
const DEFAULT_MAX_WALK_FILES = 8000

const SKIP_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist-electron",
  "target",
  ".next",
  "build",
  "coverage",
  ".turbo",
  ".cache",
  "out",
  "__pycache__",
])

const OS_ABSOLUTE_ROOT_PREFIXES = new Set([
  "users",
  "home",
  "tmp",
  "var",
  "etc",
  "opt",
  "usr",
  "bin",
  "sbin",
  "system",
  "library",
  "volumes",
  "proc",
  "sys",
  "dev",
  "mnt",
  "private",
])

const TS_ALIAS_SUBDIRS = [
  "src",
  "webview/src",
  "vscode/webview/src",
  "app",
] as const

export interface SanitizedFileOpenTarget {
  path: string
  line?: number
  endLine?: number
  column?: number
}

export interface ResolveWorkspaceFileOptions {
  roots: readonly string[]
  allowedRoots?: readonly string[]
  maxWalkFiles?: number
  maxWalkDepth?: number
}

const EDITOR_FILE_URL_PREFIX_RE =
  /^(?:vscode(?:-insiders)?|cursor|rayucode):\/\/file(?=[\\/])/i

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function hasWindowsDrivePrefix(filePath: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(filePath)
}

function hasUncPrefix(filePath: string): boolean {
  return filePath.startsWith("\\\\")
}

function hasOsAbsolutePrefix(posixPath: string): boolean {
  if (!posixPath.startsWith("/") || posixPath.startsWith("//")) {
    return false
  }
  const firstSegment = posixPath.slice(1).split("/")[0]?.toLowerCase() ?? ""
  return OS_ABSOLUTE_ROOT_PREFIXES.has(firstSegment)
}

function isExistingRegularFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function parseHashFragment(fragment: string): {
  line?: number
  column?: number
} {
  const lineColMatch = fragment.match(
    /^L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C(\d+))?)?$/i
  )
  if (lineColMatch) {
    return {
      line: Number.parseInt(lineColMatch[1] ?? "", 10),
      column: lineColMatch[2]
        ? Number.parseInt(lineColMatch[2], 10)
        : undefined,
    }
  }
  const bareLineMatch = fragment.match(/^(\d+)$/)
  if (bareLineMatch) {
    return {
      line: Number.parseInt(bareLineMatch[1] ?? "", 10),
    }
  }
  return {}
}

/**
 * Normalizes a raw file reference from markdown, citations, or user pills:
 * strips surrounding punctuation, leading `@` (preserving `@/` TS aliases),
 * `file://` URLs, percent-encoding, query strings, `#` line/heading anchors,
 * `:line[:col]` ranges, and parenthesized compiler `(line[,col])` suffixes.
 */
export function sanitizeFileOpenTarget(rawPath: string): SanitizedFileOpenTarget {
  let text = rawPath.trim().replace(/^[`'"<]+|[`'">,;.!?]+$/g, "")
  if (text.startsWith("@") && !text.startsWith("@/")) {
    text = text.slice(1)
  }

  let line: number | undefined
  let column: number | undefined

  const hashIdx = text.lastIndexOf("#")
  const lastSepIdx = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"))
  if (hashIdx > lastSepIdx && hashIdx > 0) {
    const beforeHash = text.slice(0, hashIdx)
    const fragment = text.slice(hashIdx + 1)
    if (beforeHash && fragment) {
      text = beforeHash
      const parsed = parseHashFragment(fragment)
      line = parsed.line
      column = parsed.column
    }
  }

  const querySearchStart = text.startsWith("\\\\?\\") ? 4 : 0
  const queryIdx = text.indexOf("?", querySearchStart)
  if (queryIdx > querySearchStart) {
    text = text.slice(0, queryIdx)
  }

  let isUncFileUrl = false
  if (/^file:\/\//i.test(text)) {
    const withoutScheme = text.replace(/^file:\/\//i, "")
    if (/^localhost\//i.test(withoutScheme)) {
      text = safeDecodeURIComponent(withoutScheme.slice("localhost".length))
    } else if (withoutScheme.startsWith("/")) {
      text = safeDecodeURIComponent(withoutScheme)
    } else {
      const decoded = safeDecodeURIComponent(withoutScheme)
      if (hasWindowsDrivePrefix(decoded)) {
        text = decoded
      } else {
        text = decoded
        isUncFileUrl = true
      }
    }
    if (/^[\\/][A-Za-z]:[\\/]/.test(text)) {
      text = text.slice(1)
    }
  } else if (EDITOR_FILE_URL_PREFIX_RE.test(text)) {
    text = safeDecodeURIComponent(text.replace(EDITOR_FILE_URL_PREFIX_RE, ""))
    if (/^[\\/][A-Za-z]:[\\/]/.test(text)) {
      text = text.slice(1)
    }
  } else if (/%[0-9A-Fa-f]{2}/.test(text)) {
    text = safeDecodeURIComponent(text)
  }

  if (line === undefined) {
    const parenMatch = text.match(/^(.+?)\((\d+)(?:,\s*(\d+))?\)$/)
    if (parenMatch && parenMatch[1]) {
      text = parenMatch[1]
      line = Number.parseInt(parenMatch[2] ?? "", 10)
      if (parenMatch[3]) {
        column = Number.parseInt(parenMatch[3], 10)
      }
    } else {
      const colonMatch = text.match(
        /^(.+?):(\d+)(?:-(\d+)|:(\d+)(?:-\d+(?::\d+)?)?)?$/
      )
      if (colonMatch && colonMatch[1] && !/^[A-Za-z]$/.test(colonMatch[1])) {
        text = colonMatch[1]
        line = Number.parseInt(colonMatch[2] ?? "", 10)
        if (colonMatch[4]) {
          column = Number.parseInt(colonMatch[4], 10)
        }
      }
    }
  }

  if (isUncFileUrl) {
    text = `\\\\${text.replace(/\//g, "\\")}`
  }

  while (text.startsWith("./") || text.startsWith(".\\")) {
    text = text.slice(2)
  }

  return {
    path: text.trim(),
    ...(line !== undefined && Number.isFinite(line) && line > 0 ? { line } : {}),
    ...(column !== undefined && Number.isFinite(column) && column > 0
      ? { column }
      : {}),
  }
}

export function isAbsoluteFilePath(filePath: string): boolean {
  return (
    filePath.startsWith("/") ||
    hasWindowsDrivePrefix(filePath) ||
    hasUncPrefix(filePath)
  )
}

function isExplicitOutsideEscapeCleanPath(
  clean: string,
  allowedRoots: readonly string[]
): boolean {
  if (!clean || clean.includes("\0")) {
    return false
  }

  if (isAbsoluteFilePath(clean)) {
    const insideLexically = allowedRoots.some((root) => {
      const trimmed = root.trim()
      return trimmed ? isInsideDir(trimmed, clean) : false
    })
    if (
      insideLexically ||
      isPathWithinAnyRoot(allowedRoots, clean, { allowNonExistent: true })
    ) {
      return false
    }
    if (
      hasWindowsDrivePrefix(clean) ||
      hasUncPrefix(clean) ||
      hasOsAbsolutePrefix(clean)
    ) {
      return true
    }
    try {
      if (fs.existsSync(path.resolve(clean))) {
        return true
      }
    } catch {
      // ignore stat errors
    }
    return false
  }

  const normalizedRel = clean.replace(/\\/g, "/")
  const segments = normalizedRel.split("/").filter(Boolean)
  if (!segments.includes("..")) {
    return false
  }

  if (allowedRoots.length === 0) {
    return true
  }

  return !allowedRoots.some((root) => {
    const trimmed = root.trim()
    if (!trimmed) return false
    return isInsideDir(trimmed, path.resolve(trimmed, normalizedRel))
  })
}

/**
 * Returns true when `rawPath` explicitly attempts to reference a location
 * outside `allowedRoots` (via `..` traversal or an OS/existing absolute path),
 * preventing security tests and outside paths from falling back into a workspace.
 */
export function isExplicitOutsideEscapePath(
  rawPath: string,
  allowedRoots: readonly string[]
): boolean {
  const { path: clean } = sanitizeFileOpenTarget(rawPath)
  return isExplicitOutsideEscapeCleanPath(clean, allowedRoots)
}

function buildCandidatesForCleanPath(
  clean: string,
  roots: readonly string[]
): string[] {
  if (!clean) return []

  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string) => {
    const normalized = candidate.trim()
    if (!normalized || seen.has(normalized)) return
    seen.add(normalized)
    candidates.push(normalized)
  }

  if (clean === "~") {
    add(os.homedir())
    return candidates
  }
  if (clean.startsWith("~/") || clean.startsWith("~\\")) {
    const rest = clean.slice(2).replace(/\\/g, "/")
    add(path.join(os.homedir(), rest))
    if (rest) {
      for (const rawRoot of roots) {
        const root = rawRoot.trim()
        if (!root) continue
        add(path.join(root, "src", rest))
        add(path.join(root, rest))
      }
    }
    return candidates
  }
  if (isAbsoluteFilePath(clean)) {
    add(clean)
    if (
      clean.startsWith("/") &&
      !clean.startsWith("//") &&
      !hasOsAbsolutePrefix(clean)
    ) {
      const stripped = clean.slice(1)
      let existsAtRoot = false
      try {
        existsAtRoot = fs.existsSync(clean)
      } catch {
        // ignore stat errors
      }
      if (stripped && !existsAtRoot) {
        for (const rawRoot of roots) {
          const root = rawRoot.trim()
          if (!root) continue
          add(path.join(root, stripped))
        }
      }
    }
    return candidates
  }

  if (clean.startsWith("@/")) {
    const rest = clean.slice(2).replace(/\\/g, "/")
    if (!rest) return candidates
    for (const rawRoot of roots) {
      const root = rawRoot.trim()
      if (!root) continue
      for (const subdir of TS_ALIAS_SUBDIRS) {
        add(path.join(root, subdir, rest))
      }
      add(path.join(root, rest))
    }
    return candidates
  }

  const normalizedRel = clean.replace(/\\/g, "/")
  const relSegments = normalizedRel.split("/").filter(Boolean)

  for (const rawRoot of roots) {
    const root = rawRoot.trim()
    if (!root) continue

    add(path.join(root, normalizedRel))

    const rootBase = path.basename(root)
    if (
      rootBase &&
      normalizedRel.length > rootBase.length + 1 &&
      normalizedRel.slice(0, rootBase.length).toLowerCase() ===
        rootBase.toLowerCase() &&
      normalizedRel[rootBase.length] === "/"
    ) {
      add(path.join(root, normalizedRel.slice(rootBase.length + 1)))
    }

    const rootSegments = root.replace(/\\/g, "/").split("/").filter(Boolean)
    const maxOverlap = Math.min(rootSegments.length, relSegments.length - 1)
    for (let overlap = maxOverlap; overlap >= 2; overlap -= 1) {
      let matched = true
      for (let i = 0; i < overlap; i += 1) {
        if (
          rootSegments[rootSegments.length - overlap + i]?.toLowerCase() !==
          relSegments[i]?.toLowerCase()
        ) {
          matched = false
          break
        }
      }
      if (matched) {
        add(path.join(root, relSegments.slice(overlap).join("/")))
        break
      }
    }

    const parent = path.dirname(root)
    if (parent && parent !== root) {
      add(path.join(parent, normalizedRel))
    }
  }

  return candidates
}

/**
 * Generates ordered filesystem candidate paths for a file reference against
 * `roots`, covering `~` / `~/...`, absolute and LLM leading-slash repo paths,
 * `@/` TS path aliases, workspace-folder-name prefixes, multi-segment root
 * tail overlaps, and parent-directory fallbacks.
 */
export function buildFilePathCandidates(
  rawPath: string,
  roots: readonly string[]
): string[] {
  const { path: clean } = sanitizeFileOpenTarget(rawPath)
  return buildCandidatesForCleanPath(clean, roots)
}

function rankMatchesForCleanTarget(
  clean: string,
  candidatePaths: readonly string[],
  preferredDirs: readonly string[] = []
): string[] {
  const targetNorm = clean.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()
  const targetBase = path.posix.basename(targetNorm)
  const targetSegments = targetNorm.split("/").filter(Boolean)
  const strippedFirst =
    targetSegments.length > 1 ? targetSegments.slice(1).join("/") : ""
  const isAtAlias = targetNorm.startsWith("@/")
  const aliasRest = isAtAlias ? targetNorm.slice(2) : ""
  const aliasSrcSuffix = aliasRest ? `src/${aliasRest}` : ""

  const normPreferred = preferredDirs
    .map((d) => d.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase())
    .filter(Boolean)

  const scored = candidatePaths.map((fsPath) => {
    const norm = fsPath.replace(/\\/g, "/").toLowerCase()
    let score = 0
    if (norm === targetNorm || norm.endsWith(`/${targetNorm}`)) {
      score += 1000
    } else if (
      aliasSrcSuffix &&
      (norm === aliasSrcSuffix || norm.endsWith(`/${aliasSrcSuffix}`))
    ) {
      score += 1000
    } else if (
      aliasRest &&
      (norm === aliasRest || norm.endsWith(`/${aliasRest}`))
    ) {
      score += 900
    } else if (
      strippedFirst &&
      (norm === strippedFirst || norm.endsWith(`/${strippedFirst}`))
    ) {
      score += 800
    } else if (path.posix.basename(norm) === targetBase) {
      score += 500
    }

    for (let i = 0; i < normPreferred.length; i += 1) {
      const pref = normPreferred[i]!
      if (norm === pref || norm.startsWith(`${pref}/`)) {
        score += 120 - Math.min(i * 20, 80)
        break
      }
    }

    const depth = norm.split("/").length
    return { fsPath, score, depth }
  })

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.depth - b.depth ||
      a.fsPath.localeCompare(b.fsPath)
  )
  return scored.map((entry) => entry.fsPath)
}

/**
 * Ranks workspace file matches for a mention, preferring exact suffix matches,
 * `@/` alias `src/` matches, stripped-prefix suffix matches, preferred
 * directories, shallower depth, and deterministic alphabetical order.
 */
export function rankWorkspaceFileMatches(
  rawTarget: string,
  candidatePaths: readonly string[],
  preferredDirs: readonly string[] = []
): string[] {
  const { path: clean } = sanitizeFileOpenTarget(rawTarget)
  return rankMatchesForCleanTarget(clean, candidatePaths, preferredDirs)
}

function buildSearchSuffixes(cleanTarget: string): {
  suffixes: string[]
  basename: string
} {
  const targetNorm = cleanTarget
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .toLowerCase()
  const suffixes = new Set<string>()
  if (targetNorm) {
    suffixes.add(targetNorm)
  }
  const segments = targetNorm.split("/").filter(Boolean)
  if (segments.length > 1) {
    suffixes.add(segments.slice(1).join("/"))
  }
  if (targetNorm.startsWith("@/")) {
    const rest = targetNorm.slice(2)
    if (rest) {
      for (const subdir of TS_ALIAS_SUBDIRS) {
        suffixes.add(`${subdir}/${rest}`)
      }
      suffixes.add(rest)
    }
  }
  const basename = path.posix.basename(targetNorm)
  return {
    suffixes: [...suffixes].filter(Boolean),
    basename,
  }
}

/**
 * Resolves a raw file reference to an existing regular file strictly contained
 * inside `options.allowedRoots ?? options.roots` (symlink-safe). Tries direct
 * candidates first, then falls back to a bounded BFS walk over `options.roots`.
 */
export function resolveExistingWorkspaceFile(
  rawPath: string,
  options: ResolveWorkspaceFileOptions
): string | null {
  const allowedRoots = options.allowedRoots ?? options.roots
  const { path: clean } = sanitizeFileOpenTarget(rawPath)
  if (!clean || clean.includes("\0")) {
    return null
  }
  if (isExplicitOutsideEscapeCleanPath(clean, allowedRoots)) {
    return null
  }

  const isLexicallyInAllowedRoot = (candidate: string): boolean =>
    allowedRoots.some((root) => {
      const trimmed = root.trim()
      return trimmed ? isInsideDir(trimmed, candidate) : false
    })

  const candidates = buildCandidatesForCleanPath(clean, options.roots)
  for (const candidate of candidates) {
    if (!isExistingRegularFile(candidate)) continue
    if (isPathWithinAnyRoot(allowedRoots, candidate, { allowNonExistent: false })) {
      return candidate
    }
    if (isLexicallyInAllowedRoot(candidate)) {
      return null
    }
  }

  const { suffixes, basename } = buildSearchSuffixes(clean)
  if (!basename || basename === "." || basename === "..") {
    return null
  }

  const maxWalkDepth = options.maxWalkDepth ?? DEFAULT_MAX_WALK_DEPTH
  const maxWalkFiles = options.maxWalkFiles ?? DEFAULT_MAX_WALK_FILES
  const visitedDirs = new Set<string>()
  const matches = new Set<string>()
  let scannedFiles = 0

  for (const rawRoot of options.roots) {
    const root = rawRoot.trim()
    if (!root || scannedFiles >= maxWalkFiles) continue

    const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
    while (queue.length > 0 && scannedFiles < maxWalkFiles) {
      const current = queue.shift()!
      let realDir: string
      try {
        realDir = fs.realpathSync(current.dir)
      } catch {
        continue
      }
      if (visitedDirs.has(realDir)) {
        continue
      }
      visitedDirs.add(realDir)

      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(current.dir, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        const fullPath = path.join(current.dir, entry.name)
        if (entry.isDirectory()) {
          if (!SKIP_WALK_DIRS.has(entry.name) && current.depth < maxWalkDepth) {
            queue.push({ dir: fullPath, depth: current.depth + 1 })
          }
          continue
        }
        if (!entry.isFile()) continue

        scannedFiles += 1
        const normPath = fullPath.replace(/\\/g, "/").toLowerCase()
        const isSuffixMatch = suffixes.some(
          (suffix) => normPath === suffix || normPath.endsWith(`/${suffix}`)
        )
        if (isSuffixMatch || entry.name.toLowerCase() === basename) {
          matches.add(fullPath)
        }
        if (scannedFiles >= maxWalkFiles) break
      }
    }
  }

  if (matches.size === 0) {
    return null
  }

  const ranked = rankMatchesForCleanTarget(clean, [...matches], options.roots)
  for (const match of ranked) {
    if (
      isExistingRegularFile(match) &&
      isPathWithinAnyRoot(allowedRoots, match, { allowNonExistent: false })
    ) {
      return match
    }
  }

  return null
}
