#!/usr/bin/env node
/**
 * Resolve the next release tag and metadata for `.github/workflows/release.yml`.
 *
 * Mirrors `Choeng-Rayu/rayucode-v2/scripts/resolve_release_version.py` so every
 * push/merge to `main` automatically bumps and publishes a verified Desktop
 * GitHub Release without requiring manual tag pushes:
 *
 * 1. Push / PR merge to `main` (or `workflow_dispatch` with blank `version`):
 *    - Skips when commit message contains `[skip release]` or `[no release]`.
 *    - Skips when HEAD already carries a stable `vMAJOR.MINOR.PATCH` tag.
 *    - Honors a manual minor/major bump in `package.json` when strictly newer
 *      than the highest stable tag; otherwise auto-bumps the patch version
 *      (e.g. first stable `v0.1.0` from `package.json`, then `v0.1.1`, `v0.1.2`).
 * 2. Explicit tag push (`refs/tags/v*` or `refs/tags/desktop-v*`).
 * 3. Manual `workflow_dispatch` with an explicit `version` input.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import {
  isDirectScriptRun,
  isLatestEngineSelector,
  resolveLatestEngineVersion,
} from "./lib/engine-release.mjs"

const STABLE_TAG_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/
const ANY_SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?$/
const SKIP_MARKER_RE = /\[(skip release|no release)\]/i
const VSCODE_ONLY_PATH_RE =
  /^(?:vscode\/|how-to-release-vscode\.md$|scripts\/publish_vscode\.mjs$|scripts\/test_publish_vscode\.mjs$|\.github\/workflows\/publish-vscode\.yml$)/

/**
 * Returns true if `filePath` belongs exclusively to the VS Code extension
 * workspace / release tooling and should not trigger a Desktop auto-release.
 * @param {string} filePath
 */
export function isVsCodeOnlyPath(filePath) {
  return VSCODE_ONLY_PATH_RE.test(String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, ""))
}

/**
 * @param {string} tag
 * @returns {[number, number, number] | null}
 */
export function parseStableTag(tag) {
  const m = STABLE_TAG_RE.exec(String(tag || "").trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/**
 * @param {[number, number, number]} a
 * @param {[number, number, number]} b
 * @returns {number}
 */
export function compareTriple(a, b) {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1
  if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1
  return 0
}

/**
 * @param {string} raw
 * @returns {[number, number, number]}
 */
export function parsePackageBaseVersion(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^(desktop-)?v/i, "")
    .split("+")[0]
    .split("-")[0]
  const parsed = parseStableTag(`v${cleaned}`)
  if (!parsed) {
    throw new Error(
      `Invalid package.json version: ${JSON.stringify(raw)} (expected MAJOR.MINOR.PATCH)`
    )
  }
  return parsed
}

/**
 * @param {string[]} tags
 * @returns {{ triple: [number, number, number], tag: string } | null}
 */
export function highestStableTag(tags) {
  let best = null
  for (const raw of tags) {
    const tag = String(raw || "").trim()
    const triple = parseStableTag(tag)
    if (!triple) continue
    if (!best || compareTriple(triple, best.triple) > 0) {
      best = { triple, tag }
    }
  }
  return best
}

/** Versions that get a small update to the new one, for people who skipped some. */
const SMALL_UPDATES_FROM = 3

/**
 * The newest stable tags, newest first.
 * @param {string[]} tags
 */
export function recentStableTags(tags, count = SMALL_UPDATES_FROM) {
  const rest = [...tags]
  const recent = []
  while (recent.length < count) {
    const best = highestStableTag(rest)
    if (!best) break
    recent.push(best.tag)
    rest.splice(0, rest.length, ...rest.filter((tag) => String(tag).trim() !== best.tag))
  }
  return recent
}

/**
 * @param {{
 *   packageVersion: [number, number, number]
 *   allTags: string[]
 *   headTags: string[]
 *   commitMessage: string
 *   headSha: string
 *   changedFiles?: string[]
 *   allowAlreadyTagged?: boolean
 * }} input
 */
export function computeNextMainRelease(input) {
  const {
    packageVersion,
    allTags,
    headTags,
    commitMessage,
    headSha,
    changedFiles,
    allowAlreadyTagged = false,
  } = input

  if (SKIP_MARKER_RE.test(commitMessage || "")) {
    return {
      should_release: "false",
      reason: "Commit message contains [skip release] / [no release]",
      tag: "",
      semver: "",
      prev_tag: "",
      tag_sha: headSha,
      create_tag: "false",
      is_prerelease: "false",
    }
  }

  const existingHead = highestStableTag(headTags)
  if (existingHead && !allowAlreadyTagged) {
    return {
      should_release: "false",
      reason: `Commit ${headSha.slice(0, 7)} already has stable release tag ${existingHead.tag}`,
      tag: existingHead.tag,
      semver: existingHead.tag.replace(/^v/, ""),
      prev_tag: "",
      tag_sha: headSha,
      create_tag: "false",
      is_prerelease: "false",
    }
  }

  const latest = highestStableTag(allTags)
  const prevTag = latest ? latest.tag : ""

  if (
    !allowAlreadyTagged &&
    Array.isArray(changedFiles) &&
    changedFiles.length > 0 &&
    changedFiles.every((file) => isVsCodeOnlyPath(file))
  ) {
    return {
      should_release: "false",
      reason: prevTag
        ? `Only VS Code extension files changed since ${prevTag}; skipping Desktop auto-release`
        : "Only VS Code extension files changed; skipping Desktop auto-release",
      tag: "",
      semver: "",
      prev_tag: prevTag,
      tag_sha: headSha,
      create_tag: "false",
      is_prerelease: "false",
    }
  }
  /** @type {[number, number, number]} */
  const nextTriple =
    !latest || compareTriple(packageVersion, latest.triple) > 0
      ? packageVersion
      : [latest.triple[0], latest.triple[1], latest.triple[2] + 1]

  const semver = `${nextTriple[0]}.${nextTriple[1]}.${nextTriple[2]}`
  const tag = `v${semver}`
  return {
    should_release: "true",
    reason: `Auto-releasing ${tag} from main (${headSha.slice(0, 7)})`,
    tag,
    semver,
    prev_tag: prevTag,
    prev_tags: recentStableTags(allTags).join(" "),
    tag_sha: headSha,
    create_tag: "true",
    is_prerelease: "false",
  }
}

function gitOutput(repo, args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}

function gitTagExists(repo, tag) {
  try {
    execFileSync("git", ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`], {
      cwd: repo,
      stdio: "ignore",
    })
    return true
  } catch {
    return false
  }
}

/**
 * @param {string} repo
 * @param {{
 *   eventName: string
 *   ref: string
 *   refName: string
 *   sha: string
 *   inputVersion: string
 *   inputPrerelease: string
 *   inputEngineVersion: string
 *   inputPublish: string
 *   runNumber: string
 * }} opts
 */
export function resolveFromRepo(repo, opts) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"))
  const engineCfg = JSON.parse(
    fs.readFileSync(path.join(repo, "engine.json"), "utf8")
  )

  const engineRepo = engineCfg.repo || "Choeng-Rayu/rayucode-v2"
  const engineVersion = String(
    opts.inputEngineVersion || engineCfg.version || ""
  ).trim()
  if (!engineVersion) {
    throw new Error("Missing engine version in engine.json")
  }

  const runNum = Number.parseInt(opts.runNumber || "1", 10) || 1
  const buildNumber = String(((runNum - 1) % 65000) + 1)
  const publishRelease =
    opts.eventName === "push"
      ? "true"
      : opts.inputPublish === "false"
        ? "false"
        : "true"

  const allTagsRaw = gitOutput(repo, ["tag", "-l", "v*"])
  const allTags = allTagsRaw
    ? allTagsRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : []

  const rawInputVersion = String(opts.inputVersion || "").trim()
  const preInput = String(opts.inputPrerelease || "auto").trim()

  const finalize = (base) => {
    let isPrerelease = base.is_prerelease
    if (base.semver) {
      isPrerelease =
        preInput === "true" ||
        (preInput === "auto" && /-(alpha|beta|rc|preview)/i.test(base.semver))
          ? "true"
          : "false"
    }
    return {
      ...base,
      is_prerelease: isPrerelease,
      build_number: buildNumber,
      engine_repo: engineRepo,
      engine_version: engineVersion,
      publish_release: publishRelease,
    }
  }

  // Case 1: explicit tag push OR workflow_dispatch with explicit version input
  if (
    (opts.eventName === "push" && opts.ref.startsWith("refs/tags/")) ||
    (opts.eventName === "workflow_dispatch" && rawInputVersion)
  ) {
    const tag = rawInputVersion
      ? rawInputVersion.startsWith("v") || rawInputVersion.startsWith("desktop-v")
        ? rawInputVersion
        : `v${rawInputVersion}`
      : String(opts.refName || "").trim()

    const semver = tag.replace(/^(desktop-)?v/, "")
    if (!ANY_SEMVER_RE.test(semver)) {
      throw new Error(`Invalid SemVer derived from tag '${tag}': '${semver}'`)
    }

    const exists = gitTagExists(repo, tag)
    const tagSha = exists
      ? gitOutput(repo, ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`])
      : gitOutput(repo, ["rev-parse", "HEAD"])

    if (
      opts.eventName === "push" &&
      opts.sha &&
      exists &&
      tagSha !== opts.sha
    ) {
      throw new Error(
        `Tag ${tag} (${tagSha}) does not match triggering commit (${opts.sha})`
      )
    }

    const parsedStable = parseStableTag(tag)
    const olderTags = parsedStable
      ? allTags.filter((t) => {
          const p = parseStableTag(t)
          return p !== null && compareTriple(p, parsedStable) < 0
        })
      : allTags
    const prev = highestStableTag(olderTags)

    return finalize({
      should_release: "true",
      reason: exists
        ? `Releasing existing tag ${tag} at ${tagSha.slice(0, 7)}`
        : `Releasing requested tag ${tag} at ${tagSha.slice(0, 7)}`,
      tag,
      semver,
      prev_tag: prev ? prev.tag : "",
      prev_tags: recentStableTags(olderTags).join(" "),
      tag_sha: tagSha,
      create_tag: exists ? "false" : "true",
      is_prerelease: "false",
    })
  }

  // Case 2: push/merge to main, or workflow_dispatch on main with blank version
  if (opts.ref !== "refs/heads/main") {
    return finalize({
      should_release: "false",
      reason: `Skipping release for non-main ref '${opts.ref}'`,
      tag: "",
      semver: "",
      prev_tag: "",
      tag_sha: opts.sha || "",
      create_tag: "false",
      is_prerelease: "false",
    })
  }

  const headSha = gitOutput(repo, ["rev-parse", "HEAD"])
  const headTagsRaw = gitOutput(repo, ["tag", "--points-at", headSha, "v*"])
  const headTags = headTagsRaw
    ? headTagsRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : []
  const commitMessage = gitOutput(repo, ["log", "-1", "--format=%B", headSha])
  const packageVersion = parsePackageBaseVersion(pkg.version || "0.1.0")
  const latestStable = highestStableTag(allTags)
  let changedFiles
  if (opts.eventName === "push") {
    try {
      const diffRaw = latestStable
        ? gitOutput(repo, ["diff", "--name-only", `${latestStable.tag}..${headSha}`])
        : gitOutput(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", headSha])
      changedFiles = diffRaw
        ? diffRaw
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
        : []
    } catch {
      changedFiles = undefined
    }
  }

  return finalize(
    computeNextMainRelease({
      packageVersion,
      allTags,
      headTags,
      commitMessage,
      headSha,
      changedFiles,
      allowAlreadyTagged: opts.eventName === "workflow_dispatch",
    })
  )
}

/**
 * Resolve `engineVersion` to a concrete published tag when it is `"latest"`.
 * Fail-closed across all 6 desktop targets so every matrix job builds against
 * the exact same complete `rayucode-v2` release.
 */
export async function resolveReleaseEngineVersion(
  engineRepo,
  configuredVersion,
  options = {}
) {
  const trimmed = String(configuredVersion || "").trim()
  if (!trimmed) {
    throw new Error("Missing engine version in engine.json")
  }
  if (!isLatestEngineSelector(trimmed)) {
    return trimmed
  }
  const resolver = options.resolveLatestImpl ?? resolveLatestEngineVersion
  return resolver({
    repo: engineRepo,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  })
}

export async function resolveFromRepoAsync(repo, opts, resolverOptions = {}) {
  const result = resolveFromRepo(repo, opts)
  if (
    result.should_release === "true" &&
    isLatestEngineSelector(result.engine_version)
  ) {
    result.engine_version = await resolveReleaseEngineVersion(
      result.engine_repo,
      result.engine_version,
      resolverOptions
    )
  }
  return result
}

function getArg(argv, flag) {
  const idx = argv.indexOf(flag)
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : undefined
}

if (isDirectScriptRun(import.meta.url)) {
  const repo = path.resolve(getArg(process.argv, "--repo") || ".")
  const githubOutput = getArg(process.argv, "--github-output")

  resolveFromRepoAsync(repo, {
    eventName: getArg(process.argv, "--event") ?? process.env.GITHUB_EVENT_NAME ?? "",
    ref: getArg(process.argv, "--ref") ?? process.env.GITHUB_REF ?? "",
    refName: getArg(process.argv, "--ref-name") ?? process.env.GITHUB_REF_NAME ?? "",
    sha: getArg(process.argv, "--sha") ?? process.env.GITHUB_SHA ?? "",
    inputVersion: getArg(process.argv, "--input-version") ?? process.env.INPUT_VERSION ?? "",
    inputPrerelease:
      getArg(process.argv, "--input-prerelease") ?? process.env.INPUT_PRERELEASE ?? "auto",
    inputEngineVersion:
      getArg(process.argv, "--input-engine-version") ??
      process.env.INPUT_ENGINE_VERSION ??
      "",
    inputPublish:
      getArg(process.argv, "--input-publish") ?? process.env.INPUT_PUBLISH ?? "true",
    runNumber: getArg(process.argv, "--run-number") ?? process.env.GITHUB_RUN_NUMBER ?? "1",
  })
    .then((result) => {
      for (const [k, v] of Object.entries(result)) {
        console.log(`${k}=${v}`)
      }
      if (githubOutput) {
        const lines = Object.entries(result)
          .map(([k, v]) => `${k}=${v}\n`)
          .join("")
        fs.appendFileSync(githubOutput, lines, "utf8")
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err)
      process.exit(1)
    })
}
