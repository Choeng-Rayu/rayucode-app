#!/usr/bin/env node
/**
 * Stages the compiled Rust `rayu` CLI sidecar binary into `resources/bin/<os>-<arch>/`
 * so `electron-builder` bundles it outside `app.asar` for all 6 supported targets.
 *
 * By default, downloads the prebuilt release asset from the pinned `engine.json`
 * release in `Choeng-Rayu/rayucode-v2` and verifies its SHA-256 against `SHA256SUMS`.
 *
 * Usage:
 *   node scripts/stage-rayu-binary.mjs [--target-os mac|win|linux] [--target-arch arm64|x64]
 *                                      [--engine-version v3.0.10] [--from-local [path]]
 *   node scripts/stage-rayu-binary.mjs --latest [--target-os ...] [--target-arch ...]
 *
 * `--latest` resolves the newest published engine release (fail-closed: the release
 * must have SHA256SUMS plus the asset for this target) and stages from it. Use
 * `scripts/use-latest-engine.mjs` when the TypeScript packages must match the
 * staged binary — it resolves the tag ONCE and passes it to both scripts.
 */

import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  ASSET_MAP,
  isLatestEngineSelector,
  readEngineConfig,
  resolveLatestEngineVersion,
} from "./lib/engine-release.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(__dirname, "..")
const engineConfigPath = path.join(appRoot, "engine.json")

function mapPlatformToBuilderOs(platform) {
  if (platform === "darwin") return "mac"
  if (platform === "win32") return "win"
  return "linux"
}

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1]
  }
  return fallback
}

function hasFlag(flag) {
  return process.argv.includes(flag)
}

async function fetchWithRetry(url, attempts = 3) {
  let lastError
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const headers = { "User-Agent": "rayucode-app-packager" }
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
      if (token && url.includes("github.com")) {
        headers.Authorization = `Bearer ${token}`
      }
      const res = await fetch(url, { headers, redirect: "follow" })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`)
      }
      return Buffer.from(await res.arrayBuffer())
    } catch (err) {
      lastError = err
      if (i < attempts) {
        console.warn(`Attempt ${i}/${attempts} failed for ${url}: ${err.message}. Retrying...`)
        await new Promise((r) => setTimeout(r, i * 1500))
      }
    }
  }
  throw lastError
}

function parseSha256Sums(content) {
  const map = new Map()
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = /^([0-9a-fA-F]{64})\s+[*]?(.+)$/.exec(line)
    if (match) {
      map.set(path.basename(match[2].trim()), match[1].toLowerCase())
    }
  }
  return map
}

function findFileRecursive(dir, filename) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = findFileRecursive(full, filename)
      if (nested) return nested
    } else if (entry.isFile() && entry.name === filename) {
      return full
    }
  }
  return null
}

function stageFromLocal(targetOs, targetArch, binName, explicitPath) {
  const siblingV2 = path.resolve(appRoot, "..", "rayucode-v2")
  const candidates = [
    explicitPath,
    process.env.RAYU_BINARY,
    path.join(siblingV2, "target", "release", binName),
    path.join(siblingV2, "target", "debug", binName),
  ].filter(Boolean)

  const sourcePath = candidates.find((p) => fs.existsSync(p))
  if (!sourcePath) {
    throw new Error(
      `Could not find local '${binName}'. Checked:\n  - ${candidates.join("\n  - ")}`
    )
  }

  const destDir = path.join(appRoot, "resources", "bin", `${targetOs}-${targetArch}`)
  fs.mkdirSync(destDir, { recursive: true })
  const destPath = path.join(destDir, binName)
  fs.copyFileSync(sourcePath, destPath)
  if (targetOs !== "win") {
    fs.chmodSync(destPath, 0o755)
  }
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(destPath)).digest("hex").toLowerCase()
  fs.writeFileSync(
    path.join(destDir, "engine-manifest.json"),
    JSON.stringify(
      {
        source: "local",
        path: sourcePath,
        target: `${targetOs}-${targetArch}`,
        sha256,
        binarySha256: sha256,
      },
      null,
      2
    )
  )
  const sizeMb = (fs.statSync(destPath).size / (1024 * 1024)).toFixed(2)
  console.log(`Staged local ${binName} (${sizeMb} MB, sha256:${sha256.slice(0, 12)}) -> ${path.relative(appRoot, destPath)}`)
}

async function main() {
  const targetOs = getArg("--target-os", mapPlatformToBuilderOs(process.platform))
  const targetArch = getArg("--target-arch", process.arch)
  const targetKey = `${targetOs}-${targetArch}`
  const targetSpec = ASSET_MAP[targetKey]
  if (!targetSpec) {
    throw new Error(`Unsupported target '${targetKey}'. Supported: ${Object.keys(ASSET_MAP).join(", ")}`)
  }

  if (hasFlag("--from-local")) {
    if (hasFlag("--latest")) {
      throw new Error("--latest cannot be combined with --from-local")
    }
    const explicitPath = getArg("--from-local", undefined)
    stageFromLocal(targetOs, targetArch, targetSpec.binName, explicitPath)
    return
  }

  const useLatest = hasFlag("--latest")
  const explicitVersion = getArg("--engine-version", undefined)
  if (useLatest && (explicitVersion || process.env.RAYU_ENGINE_VERSION)) {
    throw new Error(
      "--latest cannot be combined with --engine-version or RAYU_ENGINE_VERSION; it resolves the version on its own"
    )
  }

  const { repo, version: pinnedVersion } = readEngineConfig(engineConfigPath)
  const configuredVersion =
    explicitVersion || process.env.RAYU_ENGINE_VERSION || pinnedVersion
  const resolveLatest = useLatest || isLatestEngineSelector(configuredVersion)
  const version = resolveLatest
    ? await resolveLatestEngineVersion({ repo, targetKey })
    : configuredVersion
  if (!version) {
    throw new Error("Missing engine version in engine.json / --engine-version")
  }
  if (hasFlag("--print-version")) {
    process.stdout.write(`${version}\n`)
    return
  }

  const baseUrl = `https://github.com/${repo}/releases/download/${version}`
  console.log(
    `${resolveLatest ? "Latest published engine" : "Downloading engine"} ${version} (${targetSpec.assetName}) from ${repo}...`
  )

  const sumsBuf = await fetchWithRetry(`${baseUrl}/SHA256SUMS`)
  const checksums = parseSha256Sums(sumsBuf.toString("utf8"))
  const expectedSha = checksums.get(targetSpec.assetName)
  if (!expectedSha) {
    throw new Error(`SHA256SUMS for ${repo}@${version} is missing entry for ${targetSpec.assetName}`)
  }

  const assetBuf = await fetchWithRetry(`${baseUrl}/${targetSpec.assetName}`)
  const actualSha = crypto.createHash("sha256").update(assetBuf).digest("hex").toLowerCase()
  if (actualSha !== expectedSha) {
    throw new Error(
      `SHA-256 mismatch for ${targetSpec.assetName} (${repo}@${version}): expected ${expectedSha}, got ${actualSha}`
    )
  }
  console.log(`Verified SHA-256 for ${targetSpec.assetName}: ${actualSha}`)

  const destDir = path.join(appRoot, "resources", "bin", targetKey)
  fs.rmSync(destDir, { recursive: true, force: true })
  fs.mkdirSync(destDir, { recursive: true })
  const destPath = path.join(destDir, targetSpec.binName)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-stage-bin-"))
  try {
    const downloadPath = path.join(tmpDir, targetSpec.assetName)
    fs.writeFileSync(downloadPath, assetBuf)

    if (targetSpec.archiveType === "exe") {
      fs.copyFileSync(downloadPath, destPath)
    } else {
      const extractDir = path.join(tmpDir, "extract")
      fs.mkdirSync(extractDir, { recursive: true })
      execFileSync("tar", ["-xzf", downloadPath, "-C", extractDir], { stdio: "inherit" })
      const extractedBin =
        findFileRecursive(extractDir, targetSpec.entryName) ??
        findFileRecursive(extractDir, targetSpec.binName)
      if (!extractedBin) {
        throw new Error(
          `Archive ${targetSpec.assetName} did not contain '${targetSpec.entryName}' or '${targetSpec.binName}'`
        )
      }
      fs.copyFileSync(extractedBin, destPath)

      // Preserve companion .bin payload & bundled OpenSSL libraries used by
      // portable Linux wrapper binaries (built via build_linux_compat.sh).
      const extractParent = path.dirname(extractedBin)
      const companionBinName = `${targetSpec.entryName}.bin`
      for (const entry of fs.readdirSync(extractParent)) {
        if (
          entry === companionBinName ||
          /^lib(?:ssl|crypto)\.so/.test(entry)
        ) {
          const companionSrc = path.join(extractParent, entry)
          const companionDest = path.join(destDir, entry)
          fs.copyFileSync(companionSrc, companionDest)
          fs.chmodSync(companionDest, 0o755)
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  if (targetOs !== "win") {
    fs.chmodSync(destPath, 0o755)
  }

  const companionPath = path.join(destDir, `${targetSpec.entryName}.bin`)
  const binarySizeSource = fs.existsSync(companionPath) ? companionPath : destPath
  const sizeMb = (fs.statSync(binarySizeSource).size / (1024 * 1024)).toFixed(2)
  const binarySha256 = crypto
    .createHash("sha256")
    .update(fs.readFileSync(destPath))
    .digest("hex")
    .toLowerCase()
  fs.writeFileSync(
    path.join(destDir, "engine-manifest.json"),
    JSON.stringify(
      {
        source: "github-release",
        repo,
        version,
        resolved: resolveLatest ? "latest" : "pinned",
        assetName: targetSpec.assetName,
        sha256: actualSha,
        binarySha256,
        target: targetKey,
      },
      null,
      2
    )
  )
  console.log(`Staged ${targetSpec.binName} (${sizeMb} MB) -> ${path.relative(appRoot, destPath)}`)
}

const entry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (entry) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
