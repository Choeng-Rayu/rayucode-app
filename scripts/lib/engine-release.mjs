/**
 * Build-time resolver for the newest published `rayucode-v2` engine release.
 *
 * Shared by `sync-engine.mjs --latest` and `stage-rayu-binary.mjs --latest` so a
 * single resolved tag can drive BOTH the TypeScript packages and the Rust sidecar.
 * Mixing tags between them breaks the daemon <-> SDK wire protocol, which is
 * exactly why `scripts/use-latest-engine.mjs` resolves once and hands the same
 * tag to both.
 *
 * Lookup order (each step only runs if the previous one fails):
 *   1. static `release-metadata` branch (no API rate limits)
 *   2. GitHub Releases REST API `/releases/latest`
 *   3. `github.com/<repo>/releases/latest` HEAD redirect probe (rate-limit immune)
 *
 * Fail-closed: a resolved tag is only returned once the release is provably
 * complete for the current platform — `SHA256SUMS` fetchable AND every asset
 * the stager needs answers HTTP 200 to HEAD. The upstream publish pipeline
 * writes `releases/latest/version` BEFORE uploading assets, so an unverified
 * "latest" can otherwise point at a half-published release.
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Windows-safe ESM direct-execution check.
 * Handles lowercase drive letters, mismatched case, 8.3 short paths, and
 * directory junctions where `import.meta.url === pathToFileURL(process.argv[1]).href`
 * falsely evaluates to `false` on Windows.
 */
export function isDirectScriptRun(importMetaUrl) {
  if (!process.argv[1]) return false
  const canonicalize = (target) => {
    const resolved = path.resolve(target)
    try {
      const real = fs.realpathSync(resolved)
      return process.platform === "win32" ? real.toLowerCase() : real
    } catch {
      return process.platform === "win32" ? resolved.toLowerCase() : resolved
    }
  }
  return canonicalize(fileURLToPath(importMetaUrl)) === canonicalize(process.argv[1])
}

/**
 * Remove a file or directory with Windows retry backoff for transient
 * Defender / Explorer / Git read-only handle locks.
 */
export function rmSyncWithRetry(targetPath, options = {}) {
  fs.rmSync(targetPath, {
    recursive: options.recursive ?? false,
    force: options.force ?? true,
    ...(process.platform === "win32" ? { maxRetries: 5, retryDelay: 80 } : {}),
  })
}

const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

export const DEFAULT_ENGINE_REPO = "Choeng-Rayu/rayucode-v2"
export const METADATA_TIMEOUT_MS = 15_000

/** Every platform/arch the stager knows how to fetch, by electron-builder target key. */
export const ASSET_MAP = {
  "mac-arm64": {
    assetName: "rayu-macos-aarch64.tar.gz",
    entryName: "rayu-macos-aarch64",
    binName: "rayu",
    archiveType: "tar.gz",
  },
  "mac-x64": {
    assetName: "rayu-macos-x86_64.tar.gz",
    entryName: "rayu-macos-x86_64",
    binName: "rayu",
    archiveType: "tar.gz",
  },
  "win-x64": {
    assetName: "rayu-windows-x86_64.exe",
    entryName: "rayu-windows-x86_64.exe",
    binName: "rayu.exe",
    archiveType: "exe",
  },
  "win-arm64": {
    assetName: "rayu-windows-aarch64.exe",
    entryName: "rayu-windows-aarch64.exe",
    binName: "rayu.exe",
    archiveType: "exe",
  },
  "linux-x64": {
    assetName: "rayu-linux-x86_64.tar.gz",
    entryName: "rayu-linux-x86_64",
    binName: "rayu",
    archiveType: "tar.gz",
  },
  "linux-arm64": {
    assetName: "rayu-linux-aarch64.tar.gz",
    entryName: "rayu-linux-aarch64",
    binName: "rayu",
    archiveType: "tar.gz",
  },
}

export const ENGINE_ASSET_NAMES = Object.fromEntries(
  Object.entries(ASSET_MAP).map(([key, spec]) => [key, spec.assetName])
)

export function isValidReleaseTag(tag) {
  const trimmed = tag.trim()
  return trimmed.length <= 64 && RELEASE_TAG_RE.test(trimmed) && !trimmed.includes("..")
}

export function isValidGitHubRepoSlug(slug) {
  const trimmed = slug.trim()
  return trimmed.length <= 140 && GITHUB_REPO_RE.test(trimmed) && !trimmed.includes("..")
}

export function isLatestEngineSelector(tag) {
  return String(tag ?? "").trim().toLowerCase() === "latest"
}

export function isValidEngineVersionTag(tag) {
  const t = String(tag ?? "").trim()
  return isValidReleaseTag(t) && t.startsWith("v")
}

export function releaseDownloadUrl(repo, version, assetName) {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(version)}/${assetName}`
}

function buildRequestHeaders(url, extraHeaders = {}) {
  const headers = { "User-Agent": "rayucode-app-packager", ...extraHeaders }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (token && !headers.Authorization) {
    try {
      const host = new URL(url).hostname.toLowerCase()
      if (host === "api.github.com" || host === "github.com") {
        headers.Authorization = `Bearer ${token}`
      }
    } catch {
      // ignore invalid url
    }
  }
  return headers
}

async function fetchTextWithTimeout(fetchImpl, url, headers, timeoutMs) {
  const res = await fetchImpl(url, {
    headers: buildRequestHeaders(url, headers),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${url}`)
  }
  return res.text()
}

async function headOk(fetchImpl, url, timeoutMs) {
  const res = await fetchImpl(url, {
    method: "HEAD",
    redirect: "follow",
    headers: buildRequestHeaders(url),
    signal: AbortSignal.timeout(timeoutMs),
  })
  return res
}

function validateRepo(repo) {
  if (!isValidGitHubRepoSlug(repo)) {
    throw new Error(`Invalid engine repo slug '${repo}'`)
  }
}

/**
 * Resolve the newest published stable engine tag WITHOUT verifying assets.
 * Exposed for tests; production callers want `resolveLatestEngineVersion`.
 */
export async function fetchLatestReleaseVersion(options = {}) {
  const repo = options.repo ?? DEFAULT_ENGINE_REPO
  validateRepo(repo)
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS

  // 1. Static release-metadata CDN branch (avoids unauthenticated GitHub API limits)
  try {
    const raw = await fetchTextWithTimeout(
      fetchImpl,
      `https://raw.githubusercontent.com/${repo}/release-metadata/releases/latest/version`,
      {},
      timeoutMs
    )
    const ver = raw.trim()
    if (isValidEngineVersionTag(ver)) return ver
  } catch {
    // fall through to API
  }

  // 2. GitHub Releases REST API
  try {
    const jsonText = await fetchTextWithTimeout(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases/latest`,
      { Accept: "application/vnd.github+json" },
      timeoutMs
    )
    const parsed = JSON.parse(jsonText)
    if (typeof parsed?.tag_name === "string" && isValidEngineVersionTag(parsed.tag_name)) {
      return parsed.tag_name.trim()
    }
  } catch {
    // fall through to redirect probe
  }

  // 3. /releases/latest HTTP redirect probe (immune to REST API rate limit)
  const res = await headOk(fetchImpl, `https://github.com/${repo}/releases/latest`, timeoutMs)
  if (res.ok && res.url) {
    const match = /\/releases\/tag\/([^/?#]+)$/.exec(res.url)
    if (match?.[1]) {
      const decoded = decodeURIComponent(match[1]).trim()
      if (isValidEngineVersionTag(decoded)) return decoded
    }
  }

  throw new Error(`Unable to determine the latest engine release from ${repo}`)
}

/**
 * Throw unless `version` has a complete public release: SHA256SUMS plus every
 * asset for `targetKey` must be downloadable (HTTP 200).
 */
export async function assertReleaseIsComplete(repo, version, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS
  const targetKey = options.targetKey
  const assetNames = targetKey ? [ENGINE_ASSET_NAMES[targetKey]] : Object.values(ENGINE_ASSET_NAMES)

  if (!assetNames.every(Boolean)) {
    throw new Error(`Unknown engine target '${targetKey}'`)
  }

  const sumsUrl = releaseDownloadUrl(repo, version, "SHA256SUMS")
  await fetchTextWithTimeout(fetchImpl, sumsUrl, {}, timeoutMs)

  for (const assetName of assetNames) {
    const url = releaseDownloadUrl(repo, version, assetName)
    const res = await headOk(fetchImpl, url, timeoutMs)
    if (!res.ok) {
      throw new Error(
        `Engine release ${version} is incomplete: ${assetName} answered HTTP ${res.status} (${url})`
      )
    }
  }
}

/**
 * Resolve the newest published engine tag and prove it is stageable for
 * `targetKey` before returning it. Never returns a half-published release.
 */
export async function resolveLatestEngineVersion(options = {}) {
  const repo = options.repo ?? DEFAULT_ENGINE_REPO
  const tag = await fetchLatestReleaseVersion({ ...options, repo })
  await assertReleaseIsComplete(repo, tag, { ...options, targetKey: options.targetKey })
  return tag
}

export function builderTargetKey(platform = process.platform, arch = process.arch) {
  const os = platform === "darwin" ? "mac" : platform === "win32" ? "win" : "linux"
  const builderArch = arch === "arm64" ? "arm64" : "x64"
  return `${os}-${builderArch}`
}

export function readEngineConfig(engineConfigPath) {
  const cfg = JSON.parse(fs.readFileSync(engineConfigPath, "utf8"))
  const version = typeof cfg.version === "string" ? cfg.version.trim() : ""
  const bundledVersion =
    typeof cfg.bundledVersion === "string" ? cfg.bundledVersion.trim() : ""
  return {
    repo: cfg.repo || DEFAULT_ENGINE_REPO,
    version,
    bundledVersion,
    isLatest: isLatestEngineSelector(version),
    cfg,
  }
}

/** Write `version` into engine.json preserving key order and formatting. */
export function writeEngineVersion(engineConfigPath, version) {
  if (!isValidEngineVersionTag(version)) {
    throw new Error(`Refusing to pin invalid engine version '${version}'`)
  }
  const { cfg } = readEngineConfig(engineConfigPath)
  cfg.version = version
  fs.writeFileSync(engineConfigPath, `${JSON.stringify(cfg, null, 2)}\n`)
}
