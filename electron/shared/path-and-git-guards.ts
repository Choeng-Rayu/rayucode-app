import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const WINDOWS_TRANSIENT_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"])

/**
 * Normalize a filesystem path for equality comparison.
 * Resolves relative segments and case-folds on Windows where NTFS/Win32 paths
 * and drive letters are case-insensitive.
 */
export function normalizeFsPathForCompare(
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const resolved = path.resolve(targetPath)
  return platform === "win32" ? resolved.toLowerCase() : resolved
}

/**
 * Platform-aware filesystem path equality check.
 */
export function isSameFsPath(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return (
    normalizeFsPathForCompare(left, platform) ===
    normalizeFsPathForCompare(right, platform)
  )
}

/**
 * Expand a leading home tilde (`~`, `~/...`, or Windows `~\...`) to `os.homedir()`.
 */
export function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === "~") {
    return os.homedir()
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return trimmed
}

/**
 * Check whether `dirPath` is genuinely writable by the current user.
 *
 * On Windows, `fs.accessSync(dir, W_OK)` ignores NTFS ACLs and falsely returns
 * true for protected directories such as `C:\Program Files\RayuCode`. Probing
 * with an atomic temp file creation accurately reflects real write access.
 */
export function isDirectoryWritableSync(
  dirPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!dirPath) return false
  if (platform !== "win32") {
    try {
      fs.accessSync(dirPath, fs.constants.W_OK)
      return true
    } catch {
      return false
    }
  }
  const probePath = path.join(
    dirPath,
    `.rayu-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  )
  try {
    const fd = fs.openSync(probePath, "wx")
    fs.closeSync(fd)
    fs.unlinkSync(probePath)
    return true
  } catch {
    try {
      if (fs.existsSync(probePath)) fs.unlinkSync(probePath)
    } catch {
      // ignore cleanup failure
    }
    return false
  }
}

function sleepSyncMs(ms: number): void {
  if (ms <= 0) return
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {
      // fallback spin if SharedArrayBuffer is unavailable
    }
  }
}

/**
 * Rename `srcPath` onto `destPath`, retrying transient Windows AV/indexer
 * sharing locks (`EPERM`/`EBUSY`/`EACCES`) and optionally falling back to a
 * direct write of `fallbackContent` so callers never leave orphaned `.tmp` files.
 */
export function renameWithWindowsRetrySync(
  srcPath: string,
  destPath: string,
  options?: {
    fallbackContent?: string | Buffer
    mode?: number
    maxAttempts?: number
  }
): void {
  const maxAttempts =
    process.platform === "win32" ? Math.max(1, options?.maxAttempts ?? 5) : 1
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.renameSync(srcPath, destPath)
      return
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (
        process.platform !== "win32" ||
        !code ||
        !WINDOWS_TRANSIENT_FS_CODES.has(code)
      ) {
        throw err
      }
      if (attempt < maxAttempts) {
        sleepSyncMs(25 * attempt)
      }
    }
  }
  if (process.platform === "win32" && options?.fallbackContent !== undefined) {
    fs.writeFileSync(
      destPath,
      options.fallbackContent,
      options.mode !== undefined ? { mode: options.mode } : undefined
    )
    return
  }
  throw lastErr
}

/**
 * Async variant of `renameWithWindowsRetrySync` for `node:fs/promises` callers.
 */
export async function renameWithWindowsRetry(
  srcPath: string,
  destPath: string,
  options?: {
    fallbackContent?: string | Buffer
    mode?: number
    maxAttempts?: number
  }
): Promise<void> {
  const maxAttempts =
    process.platform === "win32" ? Math.max(1, options?.maxAttempts ?? 5) : 1
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await fs.promises.rename(srcPath, destPath)
      return
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (
        process.platform !== "win32" ||
        !code ||
        !WINDOWS_TRANSIENT_FS_CODES.has(code)
      ) {
        throw err
      }
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 25 * attempt))
      }
    }
  }
  if (process.platform === "win32" && options?.fallbackContent !== undefined) {
    await fs.promises.writeFile(
      destPath,
      options.fallbackContent,
      options.mode !== undefined ? { mode: options.mode } : undefined
    )
    return
  }
  throw lastErr
}

/**
 * Atomically write `content` to `destPath` via a sibling `.tmp` file + Windows-
 * resilient rename, always cleaning up any leftover temp file in `finally`.
 */
export function writeFileAtomicSync(
  destPath: string,
  content: string | Buffer,
  options?: {
    mode?: number
    hardenOwnerOnly?: boolean
  }
): void {
  const dir = path.dirname(destPath)
  fs.mkdirSync(dir, {
    recursive: true,
    ...(options?.hardenOwnerOnly ? { mode: 0o700 } : {}),
  })
  const tmpPath = path.join(
    dir,
    `.${path.basename(destPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  )
  try {
    fs.writeFileSync(
      tmpPath,
      content,
      options?.mode !== undefined ? { mode: options.mode } : undefined
    )
    if (options?.hardenOwnerOnly && process.platform !== "win32") {
      try {
        fs.chmodSync(tmpPath, 0o600)
      } catch {
        // ignore chmod errors
      }
    }
    renameWithWindowsRetrySync(tmpPath, destPath, {
      fallbackContent: content,
      mode: options?.mode,
    })
    if (options?.hardenOwnerOnly && process.platform !== "win32") {
      try {
        fs.chmodSync(destPath, 0o600)
      } catch {
        // ignore chmod errors
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath)
      }
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Remove a file or directory with Windows retry backoff for transient Defender
 * / Explorer / indexer locks.
 */
export function rmSyncWithWindowsRetry(
  targetPath: string,
  options?: { recursive?: boolean; force?: boolean }
): void {
  fs.rmSync(targetPath, {
    recursive: options?.recursive ?? false,
    force: options?.force ?? true,
    ...(process.platform === "win32" ? { maxRetries: 5, retryDelay: 80 } : {}),
  })
}

/**
 * Separator-safe containment check (`parentDir` contains `candidatePath` or
 * equals it). Prevents sibling prefix bypasses such as `/tmp/updates-evil`
 * matching `/tmp/updates`.
 */
export function isInsideDir(parentDir: string, candidatePath: string): boolean {
  const normalizedParent = path.resolve(parentDir)
  const normalizedCandidate = path.resolve(candidatePath)
  const relative = path.relative(normalizedParent, normalizedCandidate)
  if (!relative) return true
  return !relative.startsWith("..") && !path.isAbsolute(relative)
}

function canonicalizeWithExistingAncestor(targetPath: string): string {
  const absolute = path.resolve(targetPath)
  const missingSegments: string[] = []
  let probe = absolute

  while (true) {
    try {
      const real = fs.realpathSync(probe)
      return missingSegments.length === 0
        ? real
        : path.join(real, ...missingSegments.reverse())
    } catch {
      const parent = path.dirname(probe)
      if (parent === probe) {
        return absolute
      }
      missingSegments.push(path.basename(probe))
      probe = parent
    }
  }
}

/**
 * Resolve `targetPath` relative to `rootDir`, enforcing symlink-safe realpath
 * containment inside `rootDir`. Throws if `targetPath` escapes `rootDir`.
 */
export function resolveSafePath(
  rootDir: string,
  targetPath: string,
  options?: { allowNonExistent?: boolean }
): string {
  const trimmed = targetPath.trim()
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error("Invalid file path.")
  }
  const canonicalRoot = canonicalizeWithExistingAncestor(rootDir)
  const resolvedCandidate = path.resolve(canonicalRoot, trimmed)
  const canonicalCandidate = options?.allowNonExistent
    ? canonicalizeWithExistingAncestor(resolvedCandidate)
    : fs.realpathSync(resolvedCandidate)

  if (!isInsideDir(canonicalRoot, canonicalCandidate)) {
    throw new Error(`Path "${targetPath}" escapes the allowed root directory.`)
  }
  return canonicalCandidate
}

/**
 * Returns true if `candidatePath` resolves inside any of `roots` after
 * collapsing symlinks on existing path segments.
 */
export function isPathWithinAnyRoot(
  roots: readonly string[],
  candidatePath: string,
  options?: { allowNonExistent?: boolean }
): boolean {
  const trimmed = candidatePath.trim()
  if (!trimmed || trimmed.includes("\0")) return false
  let canonicalCandidate: string
  try {
    canonicalCandidate = options?.allowNonExistent
      ? canonicalizeWithExistingAncestor(trimmed)
      : fs.realpathSync(path.resolve(trimmed))
  } catch {
    return false
  }
  for (const root of roots) {
    if (!root || !root.trim()) continue
    try {
      const canonicalRoot = canonicalizeWithExistingAncestor(root)
      if (isInsideDir(canonicalRoot, canonicalCandidate)) {
        return true
      }
    } catch {
      // skip invalid root
    }
  }
  return false
}

/**
 * Strict Git branch / ref name validator preventing option injection (e.g.
 * `--track`, `-b`, `--upload-pack=...`) and invalid git check-ref-format shapes.
 */
export function isSafeGitBranchRef(branch: string): boolean {
  const trimmed = branch.trim()
  if (!trimmed || trimmed.length > 255) return false
  if (trimmed.startsWith("-") || trimmed.startsWith("/") || trimmed.endsWith("/")) {
    return false
  }
  if (
    trimmed.endsWith(".") ||
    trimmed.endsWith(".lock") ||
    trimmed.includes("..") ||
    trimmed.includes("//") ||
    trimmed.includes("@{") ||
    trimmed === "@"
  ) {
    return false
  }
  // Reject control chars, spaces, glob/rev operators, and backslashes.
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return false
  }
  if (/[~^:?*[\]\\]/.test(trimmed)) return false
  return !trimmed.split("/").some((segment) => !segment || segment.startsWith("."))
}

const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export function isValidReleaseTag(tag: string): boolean {
  const trimmed = tag.trim()
  return trimmed.length <= 64 && RELEASE_TAG_RE.test(trimmed) && !trimmed.includes("..")
}

export function isValidGitHubRepoSlug(slug: string): boolean {
  const trimmed = slug.trim()
  return trimmed.length <= 140 && GITHUB_REPO_RE.test(trimmed) && !trimmed.includes("..")
}

export function isSafeAssetFilename(name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 200) return false
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("..")
  ) {
    return false
  }
  return !/[\r\n]/.test(trimmed)
}

export const TRUSTED_RELEASE_HOSTS: readonly string[] = [
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "releases.rayucode.com",
]

export function isTrustedDownloadUrl(
  urlString: string,
  extraAllowedHosts: readonly string[] = []
): boolean {
  try {
    const parsed = new URL(urlString)
    if (parsed.protocol !== "https:") return false
    const host = parsed.hostname.toLowerCase()
    const allowlist = new Set([
      ...TRUSTED_RELEASE_HOSTS,
      ...extraAllowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean),
    ])
    return allowlist.has(host)
  } catch {
    return false
  }
}

/**
 * Validate an agent-driven browser navigation URL (SSRF / cloud metadata /
 * active OAuth loopback protection). Returns a human-readable rejection reason
 * or `null` when the URL is allowed.
 */
export function getBlockedBrowserTargetReason(
  urlString: string,
  blockedLoopbackPorts: readonly number[] = []
): string | null {
  let parsed: URL
  try {
    parsed = new URL(urlString)
  } catch {
    return "Invalid URL."
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `Blocked browser navigation scheme "${parsed.protocol}". Only http: and https: are allowed.`
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (!host) return "Missing host."

  // Block unspecified / cloud metadata / link-local addresses.
  if (
    host === "0.0.0.0" ||
    host === "::" ||
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host === "169.254.169.254" ||
    host.startsWith("169.254.") ||
    host.startsWith("fe80:") ||
    host.startsWith("fd00:ec2:") ||
    host === "::ffff:169.254.169.254" ||
    host.startsWith("::ffff:169.254.") ||
    host === "::ffff:0.0.0.0"
  ) {
    return `Blocked browser navigation to restricted host "${host}".`
  }

  const isLoopback =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("127.") ||
    host.endsWith(".localhost")

  if (isLoopback && blockedLoopbackPorts.length > 0) {
    const effectivePort = parsed.port
      ? Number.parseInt(parsed.port, 10)
      : parsed.protocol === "https:"
        ? 443
        : 80
    if (blockedLoopbackPorts.includes(effectivePort)) {
      return `Blocked browser navigation to RayuCode's internal authentication port (${effectivePort}).`
    }
  }

  return null
}

/**
 * Quote a POSIX shell argument safely for display in copyable manual install
 * instructions.
 */
export function quotePosixArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}
