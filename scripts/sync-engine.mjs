#!/usr/bin/env node
/**
 * Synchronizes the shared TypeScript packages from the pinned `rayucode-v2` engine
 * repository into `.engine/` so Desktop consumes the single shared engine packages
 * without duplicating source code.
 *
 * Usage:
 *   node scripts/sync-engine.mjs [--local | --remote] [--version <tag>] [--source-dir <path>]
 *   node scripts/sync-engine.mjs --latest            # newest published release (remote only)
 *
 * `--latest` is a build-time escape hatch: it resolves the newest published engine
 * release and syncs from it. It always clones remotely (a sibling checkout cannot
 * be proven to match a published tag) and records the resolved tag in
 * `.engine/sync-meta.json` so `scripts/use-latest-engine.mjs` can verify the Rust
 * sidecar is staged from the very same tag.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  isDirectScriptRun,
  isLatestEngineSelector,
  readEngineConfig,
  resolveLatestEngineVersion,
  rmSyncWithRetry,
} from "./lib/engine-release.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(__dirname, "..")
const engineConfigPath = path.join(appRoot, "engine.json")
const destRoot = path.join(appRoot, ".engine")

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1]
  }
  return undefined
}

function hasFlag(flag) {
  return process.argv.includes(flag)
}

function copyFilteredDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === ".turbo" ||
      entry.name === "dist"
    ) {
      continue
    }
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyFilteredDir(srcPath, destPath)
    } else if (entry.isSymbolicLink()) {
      const target = fs.realpathSync(srcPath)
      const stat = fs.statSync(target)
      if (stat.isDirectory()) {
        copyFilteredDir(target, destPath)
      } else {
        fs.copyFileSync(target, destPath)
      }
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath)
    }
  }
}

const ENGINE_WORKSPACE_PKGS = new Set([
  "@rayu-dev/rayucode-sdk",
  "@rayu-dev/rayucode-session-core",
  "@rayu-dev/rayucode-ui",
])

function normalizeEngineManifest(pkgJsonPath) {
  const manifest = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"))
  let changed = false
  for (const section of ["dependencies", "devDependencies", "peerDependencies"]) {
    const deps = manifest[section]
    if (!deps || typeof deps !== "object") continue
    for (const depName of Object.keys(deps)) {
      if (ENGINE_WORKSPACE_PKGS.has(depName) && deps[depName] !== "workspace:*") {
        deps[depName] = "workspace:*"
        changed = true
      }
    }
  }
  // Desktop stages the verified Rust binary directly via stage-rayu-binary.mjs
  // rather than fetching unpublished npm optional platform packages.
  if (manifest.name === "@rayu-dev/rayucode-sdk" && manifest.optionalDependencies) {
    delete manifest.optionalDependencies
    changed = true
  }
  if (changed) {
    fs.writeFileSync(pkgJsonPath, `${JSON.stringify(manifest, null, 2)}\n`)
  }
}

function copyEnginePackages(sourceRoot, packages) {
  rmSyncWithRetry(destRoot, { recursive: true, force: true })
  fs.mkdirSync(destRoot, { recursive: true })

  for (const relPkg of packages) {
    const srcPkg = path.join(sourceRoot, relPkg)
    if (!fs.existsSync(path.join(srcPkg, "package.json"))) {
      throw new Error(`Missing engine package '${relPkg}' in ${sourceRoot}`)
    }
    const destPkg = path.join(destRoot, relPkg)
    copyFilteredDir(srcPkg, destPkg)
    normalizeEngineManifest(path.join(destPkg, "package.json"))
    console.log(`Synced engine package: ${relPkg}`)
  }
}

function main() {
  const { repo, version: pinnedVersion, cfg } = readEngineConfig(engineConfigPath)
  const packages = Array.isArray(cfg.packages)
    ? cfg.packages
    : ["sdk/typescript", "packages/session-core", "packages/ui"]
  const useLatest = hasFlag("--latest")
  const explicitSourceDir = getArgValue("--source-dir")
  const explicitVersion = getArgValue("--version")

  if (useLatest) {
    const conflicts = [
      hasFlag("--local") && "--local",
      hasFlag("--remote") && "--remote",
      explicitSourceDir && "--source-dir",
      explicitVersion && "--version",
      process.env.RAYU_ENGINE_VERSION && "RAYU_ENGINE_VERSION",
    ].filter(Boolean)
    if (conflicts.length > 0) {
      throw new Error(
        `--latest cannot be combined with ${conflicts.join(", ")}; it resolves the version on its own`
      )
    }
    runLatestSync(repo, packages).catch((err) => {
      console.error(err)
      process.exit(1)
    })
    return
  }

  const version = explicitVersion || process.env.RAYU_ENGINE_VERSION || pinnedVersion
  if (!version) {
    throw new Error("Missing engine version in engine.json or --version")
  }

  if (explicitSourceDir) {
    const resolved = path.resolve(explicitSourceDir)
    console.log(`Using explicit engine source directory: ${resolved}`)
    copyEnginePackages(resolved, packages)
    fs.writeFileSync(
      path.join(destRoot, "sync-meta.json"),
      JSON.stringify({ mode: "source-dir", source: resolved, version }, null, 2)
    )
    return
  }

  const forceLocal = hasFlag("--local")
  const forceRemote = hasFlag("--remote")
  const siblingV2 = path.resolve(appRoot, "..", "rayucode-v2")
  const hasSibling = fs.existsSync(path.join(siblingV2, "sdk", "typescript", "package.json"))
  const useLocal = forceLocal || (!forceRemote && !process.env.CI && hasSibling)

  if (useLocal) {
    if (!hasSibling) {
      throw new Error(`--local requested but sibling repo not found at ${siblingV2}`)
    }
    console.log(`Syncing shared engine packages from local sibling checkout: ${siblingV2}`)
    copyEnginePackages(siblingV2, packages)
    fs.writeFileSync(
      path.join(destRoot, "sync-meta.json"),
      JSON.stringify({ mode: "local", source: siblingV2, version }, null, 2)
    )
    return
  }

  if (isLatestEngineSelector(version)) {
    runLatestSync(repo, packages).catch((err) => {
      console.error(err)
      process.exit(1)
    })
    return
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-engine-sync-"))
  try {
    clonePackagesAtVersion(repo, version, packages, tmpDir)
    copyEnginePackages(tmpDir, packages)
    fs.writeFileSync(
      path.join(destRoot, "sync-meta.json"),
      JSON.stringify({ mode: "remote", repo, version }, null, 2)
    )
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true })
  }
}

function clonePackagesAtVersion(repo, version, packages, tmpDir) {
  const cloneUrl = `https://github.com/${repo}.git`
  console.log(`Cloning ${cloneUrl} (${version}) into temp dir...`)
  execFileSync(
    "git",
    ["clone", "--depth", "1", "--branch", version, "--filter=blob:none", "--sparse", cloneUrl, tmpDir],
    { stdio: "inherit" }
  )
  execFileSync("git", ["-C", tmpDir, "sparse-checkout", "set", ...packages], {
    stdio: "inherit",
  })
}

async function runLatestSync(repo, packages) {
  console.log(`Resolving the latest published engine release from ${repo}...`)
  const version = await resolveLatestEngineVersion({ repo })
  console.log(`Latest published engine release: ${version}`)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-engine-sync-"))
  try {
    clonePackagesAtVersion(repo, version, packages, tmpDir)
    copyEnginePackages(tmpDir, packages)
    fs.writeFileSync(
      path.join(destRoot, "sync-meta.json"),
      JSON.stringify({ mode: "remote", repo, version, resolved: "latest" }, null, 2)
    )
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true })
  }
  console.log(`Synced engine packages from the latest published release ${version}.`)
}

if (isDirectScriptRun(import.meta.url)) {
  main()
}
