#!/usr/bin/env node
/**
 * Resolve the newest published `rayucode-v2` engine ONCE, then sync the TypeScript
 * packages AND stage the Rust sidecar from that exact tag.
 *
 * Why this exists: `sync-engine.mjs --latest` and `stage-rayu-binary.mjs --latest`
 * each resolve "latest" independently. If upstream publishes between the two runs
 * the SDK and the daemon come from different tags, which breaks the wire protocol.
 * This script is the only supported way to use `--latest` for both at once:
 *
 *   1. resolve + fail-closed verify the newest release (SHA256SUMS + asset HEAD)
 *   2. `sync-engine.mjs --remote --version <tag>`
 *   3. `stage-rayu-binary.mjs --engine-version <tag>`
 *   4. prove both artifacts recorded the same tag (sync-meta.json / engine-manifest.json)
 *   5. optionally `--pin` writes the tag into engine.json
 *
 * Does NOT touch engine.json unless `--pin` is passed, so release CI defaults
 * (which read engine.json) stay deterministic.
 *
 * Usage:
 *   node scripts/use-latest-engine.mjs [--pin] [--target-os mac|win|linux] [--target-arch arm64|x64]
 *   node scripts/use-latest-engine.mjs --check-only        # resolve + verify, change nothing
 */

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readEngineConfig, writeEngineVersion } from "./lib/engine-release.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(__dirname, "..")
const engineConfigPath = path.join(appRoot, "engine.json")
const syncMetaPath = path.join(appRoot, ".engine", "sync-meta.json")

export function parseUseLatestArgs(argv) {
  const getArg = (flag) => {
    const idx = argv.indexOf(flag)
    if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) {
      return argv[idx + 1]
    }
    return undefined
  }
  return {
    pin: argv.includes("--pin"),
    checkOnly: argv.includes("--check-only"),
    targetOs: getArg("--target-os"),
    targetArch: getArg("--target-arch"),
  }
}

export function buildPlan(version, opts) {
  const targetArgs = [
    ...(opts.targetOs ? ["--target-os", opts.targetOs] : []),
    ...(opts.targetArch ? ["--target-arch", opts.targetArch] : []),
  ]
  return [
    {
      name: "sync",
      cmd: process.execPath,
      args: [path.join("scripts", "sync-engine.mjs"), "--remote", "--version", version],
    },
    {
      name: "stage",
      cmd: process.execPath,
      args: [
        path.join("scripts", "stage-rayu-binary.mjs"),
        "--engine-version",
        version,
        ...targetArgs,
      ],
    },
  ]
}

export function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

/** Both artifacts must record exactly `version`, otherwise the engine is mixed. */
export function verifySameVersion(version, syncMeta, engineManifest) {
  const problems = []
  if (!syncMeta || typeof syncMeta.version !== "string") {
    problems.push(`${path.relative(appRoot, syncMetaPath)} is missing or unreadable`)
  } else if (syncMeta.version !== version) {
    problems.push(`TypeScript packages synced from ${syncMeta.version}, expected ${version}`)
  }
  if (!engineManifest || typeof engineManifest.version !== "string") {
    problems.push("resources/bin/<os>-<arch>/engine-manifest.json is missing or unreadable")
  } else if (engineManifest.version !== version) {
    problems.push(`Rust sidecar staged from ${engineManifest.version}, expected ${version}`)
  }
  return problems
}

export function resolveStagedManifestPath(opts) {
  const os = opts.targetOs ?? (process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux")
  const arch = opts.targetArch ?? (process.arch === "arm64" ? "arm64" : "x64")
  return path.join(appRoot, "resources", "bin", `${os}-${arch}`, "engine-manifest.json")
}

function runStep(step) {
  console.log(`\n$ ${step.args.join(" ")}`)
  const res = spawnSync(step.cmd, step.args, { cwd: appRoot, stdio: "inherit" })
  if (res.status !== 0) {
    throw new Error(`Step '${step.name}' failed with exit code ${res.status}`)
  }
}

async function main() {
  const opts = parseUseLatestArgs(process.argv.slice(2))
  if (opts.pin && opts.checkOnly) {
    throw new Error("--pin and --check-only are mutually exclusive")
  }
  const { repo, version: pinnedVersion } = readEngineConfig(engineConfigPath)

  const resolveArgs = [
    path.join("scripts", "stage-rayu-binary.mjs"),
    "--latest",
    "--print-version",
    ...(opts.targetOs ? ["--target-os", opts.targetOs] : []),
    ...(opts.targetArch ? ["--target-arch", opts.targetArch] : []),
  ]
  console.log(`Resolving the latest published engine release from ${repo}...`)
  const resolved = spawnSync(process.execPath, resolveArgs, {
    cwd: appRoot,
    encoding: "utf8",
    env: { ...process.env, RAYU_ENGINE_VERSION: "" },
  })
  if (resolved.status !== 0) {
    process.stderr.write(resolved.stderr ?? "")
    throw new Error("Could not resolve a complete latest engine release")
  }
  const version = resolved.stdout.trim()
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Resolver returned an unexpected version '${version}'`)
  }
  console.log(`Latest published engine release: ${version} (engine.json pins ${pinnedVersion || "nothing"})`)

  if (opts.checkOnly) {
    console.log("--check-only: no files changed.")
    return
  }

  for (const step of buildPlan(version, opts)) {
    runStep(step)
  }

  const problems = verifySameVersion(
    version,
    readJsonIfExists(syncMetaPath),
    readJsonIfExists(resolveStagedManifestPath(opts))
  )
  if (problems.length > 0) {
    throw new Error(`Engine is mixed after staging:\n  - ${problems.join("\n  - ")}`)
  }
  console.log(`\nVerified TypeScript packages and Rust sidecar both come from ${version}.`)

  if (opts.pin) {
    writeEngineVersion(engineConfigPath, version)
    console.log(`Pinned engine.json -> ${version}`)
  } else {
    console.log(
      "engine.json left unchanged. Re-run pnpm install && pnpm build:engine before packaging."
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
