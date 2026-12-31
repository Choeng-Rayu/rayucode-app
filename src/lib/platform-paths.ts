/**
 * Single-source platform detection, keyboard shortcut formatting, CRLF
 * preservation, and cross-platform (Windows/POSIX) path helpers for the
 * Desktop renderer.
 */

export function detectRendererPlatform(): "win32" | "darwin" | "linux" {
  if (typeof navigator === "undefined") {
    return "darwin"
  }
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string }
  }
  const raw = (
    nav.userAgentData?.platform ||
    nav.platform ||
    nav.userAgent ||
    ""
  ).toLowerCase()
  if (raw.includes("win")) return "win32"
  if (raw.includes("mac")) return "darwin"
  if (raw.includes("linux") || raw.includes("x11")) return "linux"
  return "darwin"
}

export function isWindowsRenderer(): boolean {
  return detectRendererPlatform() === "win32"
}

export function isMacRenderer(): boolean {
  return detectRendererPlatform() === "darwin"
}

export function getFileManagerName(): string {
  const plat = detectRendererPlatform()
  if (plat === "win32") return "File Explorer"
  if (plat === "linux") return "Files"
  return "Finder"
}

const NON_MAC_KEY_LABELS: Record<string, string> = {
  "⌘": "Ctrl",
  "⇧": "Shift",
  "⌥": "Alt",
}

export function formatShortcutKey(key: string): string {
  if (isMacRenderer()) return key
  return NON_MAC_KEY_LABELS[key] ?? key
}

export function formatShortcutLabel(macLabel: string): string {
  if (isMacRenderer()) return macLabel
  return macLabel
    .replace(/⌘/g, "Ctrl+")
    .replace(/⇧/g, "Shift+")
    .replace(/⌥/g, "Alt+")
    .replace(/\+\s+/g, "+")
    .replace(/\+\+/g, "+")
    .trim()
}

export function isWindowsAbsolutePath(raw: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(raw) || /^\\\\[^\\]/.test(raw) || /^\/\/[^/]/.test(raw)
}

export function normalizePathSlashes(raw: string): string {
  return raw.replace(/\\/g, "/")
}

export function stripTrailingSlashes(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  // Preserve POSIX root `/` or Windows drive root `C:/` / `C:\`
  if (/^[\\/]+$/.test(trimmed)) return trimmed[0] ?? "/"
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) return `${trimmed.slice(0, 2)}${trimmed[2]}`
  return trimmed.replace(/[\\/]+$/, "")
}

export function pathBasename(rawPath?: string | null, fallback = ""): string {
  if (!rawPath) return fallback
  const stripped = stripTrailingSlashes(rawPath)
  const parts = stripped.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || fallback || rawPath
}

export function shortenHomeDisplayPath(rawPath: string): string {
  return rawPath
    .replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, "~")
    .replace(/^\/Users\/[^/]+/, "~")
    .replace(/^\/home\/[^/]+/, "~")
}

/**
 * Canonical comparison key for workspace / project folder matching across
 * Windows (`C:\Users\...`, `c:/users/...`, trailing `\`) and POSIX (`~/...`,
 * `/Users/...`).
 */
export function normalizeWorkspacePathKey(raw?: string | null): string {
  if (!raw) return ""
  const slashes = raw.trim().replace(/\\/g, "/")
  if (!slashes) return ""
  const withoutTrailing =
    /^[A-Za-z]:\/+$/.test(slashes)
      ? `${slashes.slice(0, 2)}/`
      : slashes === "/"
        ? "/"
        : slashes.replace(/\/+$/, "")
  const normalizedHome = withoutTrailing
    .replace(/^~(?=\/|$)/, "/Users/~")
    .replace(/^\/Users\/[^/]+/i, "/Users/~")
  const isWinPath =
    isWindowsAbsolutePath(raw.trim()) || isWindowsRenderer()
  return isWinPath ? normalizedHome.toLowerCase() : normalizedHome
}

/**
 * True when `sessionDir` equals `folder` or is a subdirectory inside `folder`,
 * resilient to Windows backslashes, trailing separators, and case differences.
 */
export function pathMatchesWorkspaceFolder(
  sessionDir: string,
  folder: string
): boolean {
  const s = normalizeWorkspacePathKey(sessionDir).toLowerCase()
  const f = normalizeWorkspacePathKey(folder).toLowerCase()
  if (!s || !f) return false
  if (s === f) return true
  const prefix = f.endsWith("/") ? f : `${f}/`
  return s.startsWith(prefix)
}

/** Index once per project list; nearest ancestor wins, with first project winning ties. */
export function indexWorkspaceFolders<T extends { folders: readonly string[] }>(
  projects: readonly T[]
) {
  const owners = new Map<string, T>()
  for (const project of projects) {
    for (const folder of project.folders) {
      const key = normalizeWorkspacePathKey(folder).toLowerCase()
      if (key && !owners.has(key)) owners.set(key, project)
    }
  }
  return (workingDir?: string): T | undefined => {
    const key = normalizeWorkspacePathKey(workingDir).toLowerCase()
    const exact = owners.get(key)
    if (exact) return exact
    for (let i = key.length - 1; i >= 0; i--) {
      if (key[i] !== "/") continue
      // POSIX and drive roots retain their trailing slash.
      const owner = owners.get(key.slice(0, i + 1)) ?? owners.get(key.slice(0, i))
      if (owner) return owner
    }
    return undefined
  }
}

/**
 * Case-aware path key for Windows/POSIX file deduplication and session
 * file-change matching.
 */
export function normalizeRelativeOrAbsPathKey(raw: string): string {
  const normalized = stripTrailingSlashes(raw.replace(/\\/g, "/")).replace(
    /^\.\//,
    ""
  )
  return isWindowsAbsolutePath(raw) || isWindowsRenderer()
    ? normalized.toLowerCase()
    : normalized
}

export function fileChangePathsMatch(
  entryPath: string,
  entryDisplayPath: string | undefined,
  targetPath: string
): boolean {
  const target = normalizeRelativeOrAbsPathKey(targetPath)
  if (!target) return false
  const a = normalizeRelativeOrAbsPathKey(entryPath)
  const b = entryDisplayPath ? normalizeRelativeOrAbsPathKey(entryDisplayPath) : ""
  return (
    (Boolean(a) && (a === target || a.endsWith(`/${target}`) || target.endsWith(`/${a}`))) ||
    (Boolean(b) && (b === target || b.endsWith(`/${target}`) || target.endsWith(`/${b}`)))
  )
}

export type TextLineEnding = "\r\n" | "\n"

export function detectLineEnding(text: string): TextLineEnding {
  return text.includes("\r\n") ? "\r\n" : "\n"
}

export function normalizeToLf(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
}

export function applyLineEnding(text: string, eol: TextLineEnding): string {
  const lf = normalizeToLf(text)
  return eol === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf
}
