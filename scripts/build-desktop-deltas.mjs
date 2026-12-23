#!/usr/bin/env node
/**
 * Generates compact differential/delta desktop update artifacts and
 * `desktop-update-manifest.json` inside the release staging directory BEFORE
 * `SHA256SUMS` is computed and uploaded to GitHub Releases.
 *
 * Outputs (all additive and backwards-compatible with older Desktop versions):
 * 1. Compressed `app.asar.zst` + `zstd --patch-from` `app.asar` deltas for
 *    unpacked writable installs (`win-nsis`, `win-portable`, `linux-targz`),
 *    enabling sub-second in-place updates with ZERO NSIS uninstall/reinstall
 *    whenever the Electron runtime version has not changed.
 * 2. `zstd --patch-from` binary deltas for Linux `.AppImage` (`x86_64`, `arm64`)
 *    that reconstruct the exact byte-for-byte target AppImage verified against
 *    `SHA256SUMS`.
 * 3. Signed-bundle-preserving macOS patch archives (`.tar.zst` of changed files
 *    + deleted paths + full bundle tree SHA-256 digest) for `mac-arm64` / `mac-x64`.
 * 4. `desktop-update-manifest.json` describing every patch/delta and its exact
 *    SHA-256 verification metadata.
 */

import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isDirectScriptRun } from "./lib/engine-release.mjs"

const ASAR_WINDOW_LOG = 28
const APPIMAGE_WINDOW_LOG = 29

function getArg(flag, fallback = "") {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1]
  }
  return fallback
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256")
  const fd = fs.openSync(filePath, "r")
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024)
    let read = 0
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, read))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest("hex")
}

function sha256String(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex")
}

function commandExists(cmd) {
  const locator = process.platform === "win32" ? "where.exe" : "which"
  try {
    execFileSync(locator, [cmd], { stdio: "ignore", windowsHide: true })
    return true
  } catch {
    return false
  }
}

async function verifyZstdPatchRoundtrip(basePath, deltaPath, expectedSha256, windowLog) {
  return new Promise((resolve) => {
    const proc = spawn(
      "zstd",
      [
        "-q",
        "-d",
        `--long=${windowLog}`,
        "--patch-from",
        basePath,
        deltaPath,
        "--stdout",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    )
    const hash = crypto.createHash("sha256")
    let stderr = ""
    proc.stdout.on("data", (chunk) => hash.update(chunk))
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8")
    })
    proc.on("error", () => resolve(false))
    proc.on("close", (code) => {
      if (code !== 0) {
        console.error(
          `[desktop-delta] round-trip decode failed for ${path.basename(deltaPath)}: ${stderr.trim() || `exit ${code}`}`
        )
        resolve(false)
        return
      }
      const actual = hash.digest("hex")
      if (actual !== expectedSha256) {
        console.error(
          `[desktop-delta] round-trip SHA-256 mismatch for ${path.basename(deltaPath)}: expected ${expectedSha256}, got ${actual}`
        )
        resolve(false)
        return
      }
      resolve(true)
    })
  })
}

function listZipEntries(zipPath) {
  if (process.platform === "win32" && !commandExists("unzip")) {
    const psScript = `
param([string]$ZipPath)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
try {
  foreach ($e in $zip.Entries) {
    Write-Output ($e.FullName -replace '\\\\', '/')
  }
} finally {
  $zip.Dispose()
}
`
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", `& { ${psScript} } -ZipPath $args[0]`, zipPath],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true }
    )
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  }
  const out = execFileSync("unzip", ["-Z1", zipPath], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  })
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function extractZipEntryToFile(zipPath, entryName, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  if (process.platform === "win32" && !commandExists("unzip")) {
    const psScript = `
param([string]$ZipPath, [string]$EntryName, [string]$DestPath)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
try {
  $entry = $zip.Entries | Where-Object { ($_.FullName -replace '\\\\', '/') -eq $EntryName } | Select-Object -First 1
  if (-not $entry) { throw "Zip entry not found: $EntryName" }
  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $DestPath, $true)
} finally {
  $zip.Dispose()
}
`
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `& { ${psScript} } -ZipPath $args[0] -EntryName $args[1] -DestPath $args[2]`,
        zipPath,
        entryName,
        destPath,
      ],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true }
    )
    return
  }
  const fd = fs.openSync(destPath, "w")
  try {
    execFileSync("unzip", ["-p", zipPath, entryName], {
      stdio: ["ignore", fd, "pipe"],
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true,
    })
  } finally {
    fs.closeSync(fd)
  }
}

function listTarGzEntries(tarGzPath) {
  const out = execFileSync("tar", ["-tzf", tarGzPath], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function extractTarGzEntryToFile(tarGzPath, entryName, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const fd = fs.openSync(destPath, "w")
  try {
    execFileSync("tar", ["-xzOf", tarGzPath, entryName], {
      stdio: ["ignore", fd, "pipe"],
      maxBuffer: 512 * 1024 * 1024,
    })
  } finally {
    fs.closeSync(fd)
  }
}

function extractAsarFromArchive(archivePath, destPath) {
  if (archivePath.endsWith(".zip")) {
    const entries = listZipEntries(archivePath)
    const asarEntry = entries.find(
      (e) => e === "resources/app.asar" || e.endsWith("/resources/app.asar")
    )
    if (!asarEntry) return null
    extractZipEntryToFile(archivePath, asarEntry, destPath)
    return destPath
  }
  if (archivePath.endsWith(".tar.gz")) {
    const entries = listTarGzEntries(archivePath)
    const asarEntry = entries.find(
      (e) => e === "resources/app.asar" || e.endsWith("/resources/app.asar")
    )
    if (!asarEntry) return null
    extractTarGzEntryToFile(archivePath, asarEntry, destPath)
    return destPath
  }
  return null
}

function findPrevAsset(assetName, { prevDir, repo, prevTag, downloadDir }) {
  if (prevDir) {
    const localCandidate = path.join(prevDir, assetName)
    return fs.existsSync(localCandidate) ? localCandidate : null
  }
  if (!repo || !prevTag) return null
  const dest = path.join(downloadDir, assetName)
  if (fs.existsSync(dest)) return dest
  try {
    execFileSync(
      "gh",
      [
        "release",
        "download",
        prevTag,
        "--repo",
        repo,
        "--pattern",
        assetName,
        "--dir",
        downloadDir,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    )
    return fs.existsSync(dest) ? dest : null
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : String(err)
    console.error(`[desktop-delta] skipping ${assetName} from ${prevTag}: ${msg}`)
    return null
  }
}

/**
 * Walk a bundle directory (e.g. `RayuCode.app`) and collect deterministic
 * metadata for every regular file and symlink (ignoring `.DS_Store`).
 */
export function scanBundleEntries(bundleDir) {
  /** @type {Map<string, { type: "F", mode: "755" | "644", sha256: string } | { type: "L", target: string }>} */
  const entries = new Map()

  function walk(absDir, relPrefix) {
    const items = fs.readdirSync(absDir, { withFileTypes: true })
    for (const item of items) {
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
          sha256: sha256File(absPath),
        })
      }
    }
  }

  walk(bundleDir, "")
  return entries
}

/**
 * Compute a deterministic SHA-256 digest of every file and symlink inside a
 * macOS `.app` bundle. Must stay byte-for-byte identical to the client verifier
 * in `electron/shared/desktop-patch-utils.ts`.
 */
export function computeBundleTreeDigest(bundleDir) {
  const entries = scanBundleEntries(bundleDir)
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
  return hash.digest("hex")
}

export function computeMacBaseBundleSha16(bundleDir) {
  const infoPlist = path.join(bundleDir, "Contents", "Info.plist")
  const appAsar = path.join(bundleDir, "Contents", "Resources", "app.asar")
  if (!fs.existsSync(infoPlist) || !fs.existsSync(appAsar)) {
    return null
  }
  return sha256String(`${sha256File(infoPlist)}:${sha256File(appAsar)}`).slice(
    0,
    16
  )
}

function locateExtractedMacApp(rootDir) {
  const direct = path.join(rootDir, "RayuCode.app")
  if (fs.existsSync(direct) && fs.statSync(direct).isDirectory()) {
    return direct
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const nested = path.join(rootDir, entry.name, "RayuCode.app")
    if (fs.existsSync(nested) && fs.statSync(nested).isDirectory()) {
      return nested
    }
  }
  return null
}

/** Joins what was built for several earlier versions. The app picks the one it has. */
function mergeManifests(manifests) {
  const [first, ...others] = manifests
  for (const other of others) {
    first.binaryDeltas.push(...other.binaryDeltas)
    for (const [key, target] of Object.entries(other.appAsarTargets)) {
      first.appAsarTargets[key]?.deltas.push(...target.deltas)
    }
    for (const [key, patches] of Object.entries(other.macBundlePatches)) {
      ;(first.macBundlePatches[key] ??= []).push(...patches)
    }
  }
  return first
}

/**
 * Build all compact desktop update artifacts in `stagingDir` and write
 * `desktop-update-manifest.json`. `prevTags` are the versions to update from.
 */
export async function buildDesktopDeltas({ prevTag = "", prevTags = [prevTag], ...options }) {
  const manifests = []
  for (const tag of prevTags.length > 0 ? prevTags : [""]) {
    manifests.push(await buildDeltasFrom({ ...options, prevTag: tag }))
  }
  const manifest = mergeManifests(manifests)

  const manifestPath = path.join(options.stagingDir, "desktop-update-manifest.json")
  // Apps up to 0.1.39 fail on these patches, so keep them out of the place
  // those versions look. See parseDesktopUpdateManifest.
  const { appAsarTargets, macBundlePatches, ...rest } = manifest
  const published = {
    ...rest,
    appAsarTargets: {},
    macBundlePatches: {},
    asarPatches: { appAsarTargets, macBundlePatches },
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(published, null, 2)}\n`, "utf8")
  console.log(`[desktop-delta] Wrote ${manifestPath}`)
  return manifest
}

/** The artifacts for updates from one earlier version. */
async function buildDeltasFrom({
  stagingDir,
  tag,
  semver,
  electronVersion = "",
  repo = "",
  prevTag = "",
  prevDir = "",
  maxDeltaRatio = 0.8,
  zstdLevel = 12,
  deltaLevel = 9,
}) {
  if (!commandExists("zstd")) {
    throw new Error("zstd CLI is required to build desktop update deltas")
  }

  const cleanSemver = semver || String(tag || "").replace(/^(desktop-)?v/i, "")
  const cleanPrevTag = String(prevTag || "").trim()
  const prevVer = cleanPrevTag.replace(/^(desktop-)?v/i, "")

  const manifest = {
    schemaVersion: 1,
    tag,
    version: cleanSemver,
    electronVersion: String(electronVersion || "").trim(),
    appAsarTargets: {},
    binaryDeltas: [],
    macBundlePatches: {},
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-desktop-deltas-"))
  const dlDir = path.join(tmpRoot, "prev-downloads")
  fs.mkdirSync(dlDir, { recursive: true })

  try {
    const lookupCtx = { prevDir, repo, prevTag: cleanPrevTag, downloadDir: dlDir }

    // Try fetching previous release's manifest once so we can reuse its small
    // `app.asar.zst` instead of downloading full 180 MB archives when possible.
    let prevManifest = null
    if (prevVer) {
      const prevManifestPath = findPrevAsset("desktop-update-manifest.json", lookupCtx)
      if (prevManifestPath) {
        try {
          prevManifest = JSON.parse(fs.readFileSync(prevManifestPath, "utf8"))
        } catch {
          prevManifest = null
        }
      }
    }

    // -------------------------------------------------------------------------
    // 1. In-place `app.asar` compressed archives & `zstd --patch-from` deltas
    //    (used by win-nsis, win-portable, and linux-targz when Electron matches)
    // -------------------------------------------------------------------------
    const asarTargetSpecs = [
      { key: "win-x64", archive: `RayuCode-${cleanSemver}-win-x64.zip`, prevArchive: prevVer ? `RayuCode-${prevVer}-win-x64.zip` : "" },
      { key: "win-arm64", archive: `RayuCode-${cleanSemver}-win-arm64.zip`, prevArchive: prevVer ? `RayuCode-${prevVer}-win-arm64.zip` : "" },
      { key: "linux-x64", archive: `RayuCode-${cleanSemver}-linux-x64.tar.gz`, prevArchive: prevVer ? `RayuCode-${prevVer}-linux-x64.tar.gz` : "" },
      { key: "linux-arm64", archive: `RayuCode-${cleanSemver}-linux-arm64.tar.gz`, prevArchive: prevVer ? `RayuCode-${prevVer}-linux-arm64.tar.gz` : "" },
    ]

    /** @type {Array<{ key: string, asarPath: string, sha256: string, size: number, prevArchive: string }>} */
    const extractedTargets = []
    for (const spec of asarTargetSpecs) {
      const archivePath = path.join(stagingDir, spec.archive)
      if (!fs.existsSync(archivePath)) continue
      const outAsar = path.join(tmpRoot, `new-${spec.key}.asar`)
      if (!extractAsarFromArchive(archivePath, outAsar)) continue
      extractedTargets.push({
        key: spec.key,
        asarPath: outAsar,
        sha256: sha256File(outAsar),
        size: fs.statSync(outAsar).size,
        prevArchive: spec.prevArchive,
      })
    }

    const distinctNewAsarHashes = new Set(extractedTargets.map((t) => t.sha256))
    /** @type {Map<string, { zstAsset: string, zstSha256: string, zstSize: number }>} */
    const zstByNewHash = new Map()
    /** @type {Map<string, { fromVersion: string, baseSha16: string, asset: string, sha256: string, size: number, windowLog: number } | null>} */
    const deltaByPairKey = new Map()

    for (const target of extractedTargets) {
      let zstMeta = zstByNewHash.get(target.sha256)
      if (!zstMeta) {
        const zstName =
          distinctNewAsarHashes.size === 1
            ? `RayuCode-${cleanSemver}-app.asar.zst`
            : `RayuCode-${cleanSemver}-${target.key}-app.asar.zst`
        const zstPath = path.join(stagingDir, zstName)
        execFileSync("zstd", [
          "-q",
          "-f",
          "--check",
          "-T0",
          `-${zstdLevel}`,
          target.asarPath,
          "-o",
          zstPath,
        ])
        zstMeta = {
          zstAsset: zstName,
          zstSha256: sha256File(zstPath),
          zstSize: fs.statSync(zstPath).size,
        }
        zstByNewHash.set(target.sha256, zstMeta)
        console.log(
          `[desktop-delta] ${zstName}: ${(zstMeta.zstSize / 1048576).toFixed(2)} MiB (from ${(target.size / 1048576).toFixed(2)} MiB app.asar)`
        )
      }

      const deltas = []
      if (prevVer) {
        let prevAsarPath = null
        // Prefer small previous `app.asar.zst` if listed in previous manifest
        const prevManifestAsar = (prevManifest?.asarPatches ?? prevManifest)?.appAsarTargets?.[target.key]
        if (prevManifestAsar?.zstAsset) {
          const prevZst = findPrevAsset(prevManifestAsar.zstAsset, lookupCtx)
          if (prevZst) {
            const decompressed = path.join(tmpRoot, `prev-${target.key}.asar`)
            try {
              execFileSync("zstd", ["-q", "-f", "-d", prevZst, "-o", decompressed])
              prevAsarPath = decompressed
            } catch {
              prevAsarPath = null
            }
          }
        }
        if (!prevAsarPath && target.prevArchive) {
          const prevArchivePath = findPrevAsset(target.prevArchive, lookupCtx)
          if (prevArchivePath) {
            const extractedPrev = path.join(tmpRoot, `prev-${target.key}.asar`)
            prevAsarPath = extractAsarFromArchive(prevArchivePath, extractedPrev)
          }
        }

        if (prevAsarPath && fs.existsSync(prevAsarPath)) {
          const prevSha = sha256File(prevAsarPath)
          const baseSha16 = prevSha.slice(0, 16)
          const pairKey = `${target.sha256}:${prevSha}`

          if (!deltaByPairKey.has(pairKey)) {
            const deltaName =
              distinctNewAsarHashes.size === 1
                ? `RayuCode-${cleanSemver}-app-delta-from-${prevVer}-${baseSha16}.asar.zst`
                : `RayuCode-${cleanSemver}-${target.key}-app-delta-from-${prevVer}-${baseSha16}.asar.zst`
            const deltaPath = path.join(stagingDir, deltaName)
            try {
              execFileSync("zstd", [
                "-q",
                "-f",
                "--check",
                `--long=${ASAR_WINDOW_LOG}`,
                "--patch-from",
                prevAsarPath,
                "-T0",
                `-${deltaLevel}`,
                target.asarPath,
                "-o",
                deltaPath,
              ])
              const deltaSize = fs.statSync(deltaPath).size
              const ok =
                deltaSize < Math.floor(zstMeta.zstSize * maxDeltaRatio) &&
                (await verifyZstdPatchRoundtrip(
                  prevAsarPath,
                  deltaPath,
                  target.sha256,
                  ASAR_WINDOW_LOG
                ))
              if (ok) {
                const entry = {
                  fromVersion: prevVer,
                  baseSha16,
                  asset: deltaName,
                  sha256: sha256File(deltaPath),
                  size: deltaSize,
                  windowLog: ASAR_WINDOW_LOG,
                }
                deltaByPairKey.set(pairKey, entry)
                console.log(
                  `[desktop-delta] ${deltaName}: ${(deltaSize / 1024).toFixed(1)} KiB (vs ${(zstMeta.zstSize / 1048576).toFixed(2)} MiB app.asar.zst)`
                )
              } else {
                fs.rmSync(deltaPath, { force: true })
                deltaByPairKey.set(pairKey, null)
              }
            } catch (err) {
              fs.rmSync(deltaPath, { force: true })
              deltaByPairKey.set(pairKey, null)
              console.error(
                `[desktop-delta] failed generating ${deltaName}: ${err instanceof Error ? err.message : String(err)}`
              )
            }
          }

          const resolvedDelta = deltaByPairKey.get(pairKey)
          if (resolvedDelta) {
            deltas.push(resolvedDelta)
          }
        }
      }

      manifest.appAsarTargets[target.key] = {
        sha256: target.sha256,
        size: target.size,
        zstAsset: zstMeta.zstAsset,
        zstSha256: zstMeta.zstSha256,
        zstSize: zstMeta.zstSize,
        deltas,
      }
    }

    // -------------------------------------------------------------------------
    // 2. Linux AppImage `zstd --patch-from` binary deltas
    // -------------------------------------------------------------------------
    if (prevVer) {
      for (const appImageArch of ["x86_64", "arm64"]) {
        const targetAsset = `RayuCode-${cleanSemver}-linux-${appImageArch}.AppImage`
        const targetPath = path.join(stagingDir, targetAsset)
        if (!fs.existsSync(targetPath)) continue

        const prevAssetName = `RayuCode-${prevVer}-linux-${appImageArch}.AppImage`
        const prevPath = findPrevAsset(prevAssetName, lookupCtx)
        if (!prevPath) continue

        const targetSha = sha256File(targetPath)
        const targetSize = fs.statSync(targetPath).size
        const baseSha16 = sha256File(prevPath).slice(0, 16)
        const deltaName = `RayuCode-delta-linux-${appImageArch}.AppImage-from-${prevVer}-${baseSha16}.zst`
        const deltaPath = path.join(stagingDir, deltaName)

        try {
          execFileSync("zstd", [
            "-q",
            "-f",
            "--check",
            `--long=${APPIMAGE_WINDOW_LOG}`,
            "--patch-from",
            prevPath,
            "-T0",
            `-${deltaLevel}`,
            targetPath,
            "-o",
            deltaPath,
          ])
          const deltaSize = fs.statSync(deltaPath).size
          const ok =
            deltaSize < Math.floor(targetSize * maxDeltaRatio) &&
            (await verifyZstdPatchRoundtrip(
              prevPath,
              deltaPath,
              targetSha,
              APPIMAGE_WINDOW_LOG
            ))
          if (ok) {
            manifest.binaryDeltas.push({
              targetAsset,
              targetSha256: targetSha,
              targetSize,
              fromVersion: prevVer,
              baseSha16,
              asset: deltaName,
              sha256: sha256File(deltaPath),
              size: deltaSize,
              windowLog: APPIMAGE_WINDOW_LOG,
            })
            console.log(
              `[desktop-delta] ${deltaName}: ${(deltaSize / 1048576).toFixed(2)} MiB (vs ${(targetSize / 1048576).toFixed(2)} MiB AppImage)`
            )
          } else {
            fs.rmSync(deltaPath, { force: true })
          }
        } catch (err) {
          fs.rmSync(deltaPath, { force: true })
          console.error(
            `[desktop-delta] failed generating ${deltaName}: ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. macOS signed-bundle-preserving patches (`.tar.zst` of changed files +
    //    deleted paths + exact tree SHA-256 digest)
    // -------------------------------------------------------------------------
    if (prevVer && commandExists("unzip") && commandExists("tar")) {
      for (const macArch of ["arm64", "x64"]) {
        const targetKey = `mac-${macArch}`
        const newZip = path.join(
          stagingDir,
          `RayuCode-${cleanSemver}-mac-${macArch}.zip`
        )
        if (!fs.existsSync(newZip)) continue

        const prevZip = findPrevAsset(
          `RayuCode-${prevVer}-mac-${macArch}.zip`,
          lookupCtx
        )
        if (!prevZip) continue

        const prevExtract = path.join(tmpRoot, `mac-prev-${macArch}`)
        const newExtract = path.join(tmpRoot, `mac-new-${macArch}`)
        fs.mkdirSync(prevExtract, { recursive: true })
        fs.mkdirSync(newExtract, { recursive: true })

        try {
          execFileSync("unzip", ["-q", prevZip, "-d", prevExtract])
          execFileSync("unzip", ["-q", newZip, "-d", newExtract])
          const prevApp = locateExtractedMacApp(prevExtract)
          const newApp = locateExtractedMacApp(newExtract)
          if (!prevApp || !newApp) continue

          const baseBundleSha16 = computeMacBaseBundleSha16(prevApp)
          if (!baseBundleSha16) continue

          const prevEntries = scanBundleEntries(prevApp)
          const newEntries = scanBundleEntries(newApp)

          const changedPaths = []
          for (const [rel, newMeta] of newEntries.entries()) {
            const prevMeta = prevEntries.get(rel)
            if (!prevMeta || prevMeta.type !== newMeta.type) {
              changedPaths.push(rel)
            } else if (
              newMeta.type === "F" &&
              (prevMeta.sha256 !== newMeta.sha256 || prevMeta.mode !== newMeta.mode)
            ) {
              changedPaths.push(rel)
            } else if (newMeta.type === "L" && prevMeta.target !== newMeta.target) {
              changedPaths.push(rel)
            }
          }
          changedPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

          const deletedPaths = []
          for (const rel of prevEntries.keys()) {
            if (!newEntries.has(rel)) {
              deletedPaths.push(rel)
            }
          }
          deletedPaths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

          const targetTreeDigest = computeBundleTreeDigest(newApp)
          const patchName = `RayuCode-bundle-patch-mac-${macArch}-from-${prevVer}-${baseBundleSha16}.tar.zst`
          const patchPath = path.join(stagingDir, patchName)
          const tmpTar = path.join(tmpRoot, `mac-patch-${macArch}.tar`)
          const fileListPath = path.join(tmpRoot, `mac-patch-${macArch}.nul`)

          if (changedPaths.length > 0) {
            fs.writeFileSync(fileListPath, `${changedPaths.join("\0")}\0`)
            execFileSync("tar", [
              "--format=posix",
              "-cf",
              tmpTar,
              "-C",
              newApp,
              "--no-recursion",
              "--null",
              "-T",
              fileListPath,
            ], {
              // macOS tar otherwise adds `._*` metadata files, which break the
              // tree digest check and force a full download.
              env: { ...process.env, COPYFILE_DISABLE: "1" },
            })
          } else {
            // Empty tar archive (two 512-byte zero blocks)
            fs.writeFileSync(tmpTar, Buffer.alloc(1024))
          }

          execFileSync("zstd", [
            "-q",
            "-f",
            "--check",
            "-T0",
            `-${zstdLevel}`,
            tmpTar,
            "-o",
            patchPath,
          ])

          const patchSize = fs.statSync(patchPath).size
          const newZipSize = fs.statSync(newZip).size
          if (patchSize < Math.floor(newZipSize * maxDeltaRatio)) {
            manifest.macBundlePatches[targetKey] = [
              {
                fromVersion: prevVer,
                baseBundleSha16,
                asset: patchName,
                sha256: sha256File(patchPath),
                size: patchSize,
                deletedPaths,
                targetTreeDigest,
              },
            ]
            console.log(
              `[desktop-delta] ${patchName}: ${(patchSize / 1048576).toFixed(2)} MiB (${changedPaths.length} changed, ${deletedPaths.length} deleted vs ${(newZipSize / 1048576).toFixed(2)} MiB .zip)`
            )
          } else {
            fs.rmSync(patchPath, { force: true })
          }
        } catch (err) {
          console.error(
            `[desktop-delta] failed generating macOS bundle patch for ${targetKey}: ${err instanceof Error ? err.message : String(err)}`
          )
        } finally {
          fs.rmSync(prevExtract, { recursive: true, force: true })
          fs.rmSync(newExtract, { recursive: true, force: true })
        }
      }
    }

    return manifest
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

async function main() {
  const stagingDir = getArg("--staging", "staging")
  const tag = getArg("--tag", process.env.TAG || "")
  const semver = getArg("--semver", tag.replace(/^(desktop-)?v/i, ""))
  const electronVersion = getArg("--electron-version", process.env.ELECTRON_VERSION || "")
  const repo = getArg("--repo", process.env.GITHUB_REPOSITORY || "")
  // The newest first. People who skipped some versions get a small update too.
  const prevTags = getArg("--prev-tag", process.env.PREV_TAG || "")
    .split(/[\s,]+/)
    .filter(Boolean)
  const prevDir = getArg("--prev-dir", "")
  const maxDeltaRatio = Number.parseFloat(getArg("--max-delta-ratio", "0.8"))

  await buildDesktopDeltas({
    stagingDir,
    tag,
    semver,
    electronVersion,
    repo,
    prevTags,
    prevDir,
    maxDeltaRatio: Number.isFinite(maxDeltaRatio) ? maxDeltaRatio : 0.8,
  })
}

if (isDirectScriptRun(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
