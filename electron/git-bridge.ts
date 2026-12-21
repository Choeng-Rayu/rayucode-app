import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import { isSafeGitBranchRef } from "./shared/path-and-git-guards.js"
import { resolveSafeWorkspacePath } from "./workspace-bridge.js"

const execFileAsync = promisify(execFile)
const MAX_DIFF_CONCURRENCY = 6

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (nextIdx < items.length) {
        const current = nextIdx++
        results[current] = await worker(items[current], current)
      }
    }
  )
  await Promise.all(runners)
  return results
}

export interface GitDiffHunkLine {
  lineNumber: number | null
  type: "hunk" | "ctx" | "add" | "del"
  mark: string
  content: string
}

export interface GitChangedFile {
  id: string
  path: string
  previousPath?: string
  additions: number
  deletions: number
  deleted?: boolean
  ownerBadge: string
  hint: string
  accepted?: boolean
  rejected?: boolean
  staged: boolean
  diffLoaded?: boolean
  lines: GitDiffHunkLine[]
}

export interface GitChangesPayload {
  isGitRepo?: boolean
  branch: string
  upstream?: string | null
  remoteName?: string | null
  hasRemote?: boolean
  ahead?: number
  behind?: number
  pullRequestBase?: string
  aheadOfPullRequestBase?: number
  totalChangedFiles: number
  truncatedDiffCount?: number
  totalAdditions: number
  totalDeletions: number
  files: GitChangedFile[]
}

export interface GitSyncActionResult {
  ok: boolean
  branch: string
  remote?: string | null
  output?: string
  error?: string
}

export interface GitCommitReceipt {
  hash: string
  branch: string
  message: string
  committedCount: number
  committedAt: string
}

export interface GitCreatePrReceipt {
  id: string
  url: string
  baseBranch: string
  headBranch: string
  title: string
  summary: string
  createdAt: string
}

export interface GitCommitSummary {
  hash: string
  message: string
  author: string
  relativeTime: string
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  return stdout
}

export function parseUnifiedDiff(diffText: string): GitDiffHunkLine[] {
  if (!diffText.trim()) return []
  const rawLines = diffText.split("\n")
  const result: GitDiffHunkLine[] = []
  let newLineNum = 1
  let oldLineNum = 1
  let inHunk = false

  for (const raw of rawLines) {
    if (
      raw.startsWith("diff --git ") ||
      raw.startsWith("index ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("new file mode ") ||
      raw.startsWith("deleted file mode ") ||
      raw.startsWith("similarity index ") ||
      raw.startsWith("rename from ") ||
      raw.startsWith("rename to ")
    ) {
      continue
    }

    if (raw.startsWith("@@")) {
      inHunk = true
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
      if (match) {
        oldLineNum = Number.parseInt(match[1], 10)
        newLineNum = Number.parseInt(match[2], 10)
      }
      result.push({
        lineNumber: null,
        type: "hunk",
        mark: "@@",
        content: raw,
      })
      continue
    }

    if (!inHunk) continue
    if (raw.startsWith("\\ No newline at end of file")) continue

    if (raw.startsWith("+")) {
      result.push({
        lineNumber: newLineNum++,
        type: "add",
        mark: "+",
        content: raw.slice(1),
      })
    } else if (raw.startsWith("-")) {
      result.push({
        lineNumber: oldLineNum++,
        type: "del",
        mark: "-",
        content: raw.slice(1),
      })
    } else if (raw.startsWith(" ")) {
      result.push({
        lineNumber: newLineNum++,
        type: "ctx",
        mark: " ",
        content: raw.slice(1),
      })
      oldLineNum++
    }
  }

  return result
}

export interface ParsedPorcelainEntry {
  path: string
  previousPath?: string
  indexStatus: string
  workTreeStatus: string
}

export function parsePorcelainZStatus(raw: string): ParsedPorcelainEntry[] {
  if (!raw) return []
  const tokens = raw.split("\0")
  const entries: ParsedPorcelainEntry[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const rec = tokens[i]
    if (!rec || rec.length < 4) continue
    const indexStatus = rec[0]
    const workTreeStatus = rec[1]
    const filePath = rec.slice(3)
    if (!filePath) continue
    let previousPath: string | undefined
    if (
      indexStatus === "R" ||
      indexStatus === "C" ||
      workTreeStatus === "R" ||
      workTreeStatus === "C"
    ) {
      const next = tokens[i + 1]
      if (next !== undefined && next.length > 0) {
        previousPath = next
        i += 1
      }
    }
    entries.push({
      path: filePath,
      ...(previousPath ? { previousPath } : {}),
      indexStatus,
      workTreeStatus,
    })
  }
  return entries
}

function parseNumstatZ(output: string): Map<string, { add: number; del: number }> {
  const map = new Map<string, { add: number; del: number }>()
  if (!output) return map
  const tokens = output.split("\0")
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    const parts = token.split("\t")
    if (parts.length < 3) continue
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0
    let filePath = parts.slice(2).join("\t")
    if (!filePath && tokens[i + 1] !== undefined && tokens[i + 2] !== undefined) {
      // Rename format under `--numstat -z`: "<add>\t<del>\t\0<old>\0<new>\0"
      filePath = tokens[i + 2]
      i += 2
    }
    if (!filePath) continue
    const prev = map.get(filePath) ?? { add: 0, del: 0 }
    map.set(filePath, { add: prev.add + add, del: prev.del + del })
  }
  return map
}

export async function getGitBranch(cwd: string): Promise<string | null> {
  try {
    const out = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])
    return out.trim() || null
  } catch {
    try {
      // Unborn repository (after `git init`, before first commit)
      const isInside = await runGit(cwd, [
        "rev-parse",
        "--is-inside-work-tree",
      ])
      if (isInside.trim() !== "true") return null
      const sym = await runGit(cwd, ["symbolic-ref", "--short", "HEAD"])
      return sym.trim() || "main"
    } catch {
      return null
    }
  }
}

export interface GitBranchesPayload {
  current: string
  branches: string[]
}

export async function listGitBranches(
  cwd: string
): Promise<GitBranchesPayload> {
  const current = (await getGitBranch(cwd)) ?? "main"
  try {
    const out = await runGit(cwd, [
      "branch",
      "--format=%(refname:short)",
    ])
    const seen = new Set<string>()
    if (current) seen.add(current)
    for (const line of out.split("\n")) {
      const name = line.trim()
      if (name && !name.startsWith("(")) {
        seen.add(name)
      }
    }
    return {
      current,
      branches: Array.from(seen),
    }
  } catch {
    return {
      current,
      branches: [current],
    }
  }
}

function summarizeGitError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err)
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith("Command failed:") &&
        !l.startsWith("Aborting")
    )
  const fatalOrError = lines.find(
    (l) =>
      l.startsWith("fatal:") ||
      l.startsWith("error:") ||
      l.startsWith("Please ")
  )
  const chosen = (fatalOrError ?? lines[0] ?? fallback)
    .replace(/^(fatal|error):\s*/i, "")
    .trim()
  return chosen.length > 140 ? `${chosen.slice(0, 137)}...` : chosen || fallback
}

export async function checkoutGitBranch(
  cwd: string,
  branch: string
): Promise<{
  ok: boolean
  branch: string
  keptWorkingTree?: boolean
  error?: string
}> {
  const target = branch.trim()
  if (!target) {
    return { ok: false, branch: "main", error: "Branch name is required" }
  }
  if (!isSafeGitBranchRef(target)) {
    return {
      ok: false,
      branch: (await getGitBranch(cwd)) ?? "main",
      error: `Invalid branch name: "${target}"`,
    }
  }
  const currentBefore = await getGitBranch(cwd)
  if (currentBefore === target) {
    return { ok: true, branch: target }
  }
  try {
    await runGit(cwd, ["checkout", target])
    const current = (await getGitBranch(cwd)) ?? target
    return { ok: true, branch: current }
  } catch (err) {
    const current = (await getGitBranch(cwd)) ?? target
    return {
      ok: false,
      branch: current,
      error: summarizeGitError(err, `Could not switch to ${target}`),
    }
  }
}

export async function createGitWorktree(
  cwd: string,
  baseBranch?: string
): Promise<{
  ok: boolean
  path: string
  branch: string
  project: string
  error?: string
}> {
  const resolved = path.resolve(cwd)
  const project = path.basename(resolved)
  const currentBranch = (await getGitBranch(resolved)) ?? "main"
  const requestedBase =
    baseBranch &&
    baseBranch !== "Local Checkout" &&
    !baseBranch.startsWith("worktree/")
      ? baseBranch.trim()
      : currentBranch
  if (!isSafeGitBranchRef(requestedBase)) {
    return {
      ok: false,
      path: resolved,
      branch: currentBranch,
      project,
      error: `Invalid base branch name: "${requestedBase}"`,
    }
  }
  const shortId = `${Date.now().toString(36).slice(-4)}-${randomBytes(2).toString("hex")}`
  const safeBase = requestedBase.replace(/[^a-zA-Z0-9._-]+/g, "-")
  const newBranch = `worktree/${safeBase}-${shortId}`
  const worktreesRoot = path.join(os.homedir(), ".rayu", "worktrees")
  const worktreePath = path.join(worktreesRoot, `${project}-${shortId}`)
  try {
    await fs.mkdir(worktreesRoot, { recursive: true })
    await runGit(resolved, [
      "worktree",
      "add",
      "-b",
      newBranch,
      worktreePath,
      requestedBase,
    ]).catch(async () => {
      await runGit(resolved, ["worktree", "add", "-b", newBranch, worktreePath])
    })
    return {
      ok: true,
      path: worktreePath,
      branch: newBranch,
      project,
    }
  } catch (err) {
    return {
      ok: false,
      path: resolved,
      branch: currentBranch,
      project,
      error: summarizeGitError(err, "Could not create git worktree"),
    }
  }
}

const MAX_EAGER_DIFF_FILES = 40

async function loadUnifiedDiffLines(
  cwd: string,
  entry: { path: string; indexStatus: string; workTreeStatus: string }
): Promise<GitDiffHunkLine[]> {
  const staged = entry.indexStatus !== " " && entry.indexStatus !== "?"
  const untracked = entry.indexStatus === "?" && entry.workTreeStatus === "?"
  try {
    let diffText: string
    if (untracked) {
      diffText = await runGit(cwd, [
        "diff",
        "--no-index",
        "--",
        "/dev/null",
        entry.path,
      ]).catch((err: { stdout?: string }) => err.stdout ?? "")
    } else if (staged && entry.workTreeStatus === " ") {
      diffText = await runGit(cwd, ["diff", "--cached", "--", entry.path])
    } else {
      diffText = await runGit(cwd, ["diff", "HEAD", "--", entry.path]).catch(
        () => runGit(cwd, ["diff", "--", entry.path])
      )
    }
    return parseUnifiedDiff(diffText)
  } catch {
    return []
  }
}

export async function getGitFileDiff(
  cwd: string,
  filePath: string
): Promise<GitDiffHunkLine[]> {
  const statusOut = await runGit(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--",
    filePath,
  ]).catch(() => "")
  const parsed = parsePorcelainZStatus(statusOut)[0] ?? {
    path: filePath,
    indexStatus: " ",
    workTreeStatus: "M",
  }
  return loadUnifiedDiffLines(cwd, parsed)
}

export async function getGitChanges(
  cwd: string
): Promise<GitChangesPayload | null> {
  const branch = await getGitBranch(cwd)
  if (!branch) return null

  const [statusOut, unstagedStatOut, stagedStatOut] = await Promise.all([
    runGit(cwd, ["status", "--porcelain=v1", "-uall", "-z"]),
    runGit(cwd, ["diff", "--numstat", "-z"]),
    runGit(cwd, ["diff", "--cached", "--numstat", "-z"]),
  ])

  const unstagedStats = parseNumstatZ(unstagedStatOut)
  const stagedStats = parseNumstatZ(stagedStatOut)
  const entries = parsePorcelainZStatus(statusOut)

  const files: GitChangedFile[] = await mapWithConcurrency(
    entries,
    MAX_DIFF_CONCURRENCY,
    async (entry, idx) => {
      const staged =
        entry.indexStatus !== " " && entry.indexStatus !== "?"
      const deleted =
        entry.indexStatus === "D" || entry.workTreeStatus === "D"
      const untracked = entry.indexStatus === "?" && entry.workTreeStatus === "?"

      const uStat = unstagedStats.get(entry.path) ?? { add: 0, del: 0 }
      const sStat = stagedStats.get(entry.path) ?? { add: 0, del: 0 }
      let additions = uStat.add + sStat.add
      let deletions = uStat.del + sStat.del

      const shouldLoadDiffEagerly = idx < MAX_EAGER_DIFF_FILES
      const lines = shouldLoadDiffEagerly
        ? await loadUnifiedDiffLines(cwd, entry)
        : []

      if (additions === 0 && deletions === 0 && lines.length > 0) {
        additions = lines.filter((l) => l.type === "add").length
        deletions = lines.filter((l) => l.type === "del").length
      }

      const statusHint = deleted
        ? "Deleted in working tree"
        : untracked
          ? "Untracked new file"
          : staged
            ? "Staged for commit"
            : "Modified in working tree"

      return {
        id: `git_${idx}_${entry.path}`,
        path: entry.path,
        ...(entry.previousPath ? { previousPath: entry.previousPath } : {}),
        additions,
        deletions,
        deleted: deleted || undefined,
        ownerBadge: staged ? "staged" : untracked ? "new" : "workspace",
        hint: statusHint,
        staged,
        diffLoaded: shouldLoadDiffEagerly,
        lines:
          lines.length > 0
            ? lines
            : [
                {
                  lineNumber: null,
                  type: "hunk" as const,
                  mark: "@@",
                  content: shouldLoadDiffEagerly
                    ? `@@ ${statusHint}: ${entry.path} @@`
                    : `@@ Diff deferred (${entries.length} total files) — select to load ${entry.path} @@`,
                },
              ],
      }
    }
  )

  let pullRequestBase: string | undefined
  let aheadOfPullRequestBase: number | undefined
  if (entries.length === 0 && branch !== "HEAD") {
    const remoteHead = await runGit(cwd, [
      "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD",
    ]).then((ref) => ref.trim(), () => "")
    const refs = [
      remoteHead && `refs/remotes/${remoteHead}`,
      "refs/remotes/origin/main",
      "refs/heads/main",
      "refs/remotes/origin/master",
      "refs/heads/master",
    ].filter(Boolean)

    for (const ref of new Set(refs)) {
      const count = await runGit(cwd, ["rev-list", "--count", `${ref}..HEAD`])
        .then((value) => Number(value.trim()), () => undefined)
      if (count === undefined) continue
      pullRequestBase = ref.replace(/^refs\/(?:remotes\/origin|heads)\//, "")
      aheadOfPullRequestBase = branch === pullRequestBase ? 0 : count
      break
    }
  }

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0)
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0)

  const [upstreamOut, remotesOut] = await Promise.all([
    runGit(cwd, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{u}",
    ]).catch(() => ""),
    runGit(cwd, ["remote"]).catch(() => ""),
  ])
  const upstream = upstreamOut.trim() || null
  const remotes = remotesOut
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean)
  const remoteName = upstream
    ? upstream.split("/")[0] || remotes[0] || null
    : remotes.includes("origin")
      ? "origin"
      : remotes[0] || null
  let ahead = 0
  let behind = 0
  if (upstream) {
    const lr = await runGit(cwd, [
      "rev-list",
      "--left-right",
      "--count",
      `${upstream}...HEAD`,
    ]).catch(() => "")
    const [bStr, aStr] = lr.trim().split(/\s+/)
    behind = Number.parseInt(bStr ?? "0", 10) || 0
    ahead = Number.parseInt(aStr ?? "0", 10) || 0
  }

  return {
    isGitRepo: true,
    branch,
    upstream,
    remoteName,
    hasRemote: remotes.length > 0,
    ahead,
    behind,
    pullRequestBase,
    aheadOfPullRequestBase,
    totalChangedFiles: entries.length,
    ...(entries.length > MAX_EAGER_DIFF_FILES
      ? { truncatedDiffCount: entries.length - MAX_EAGER_DIFF_FILES }
      : {}),
    totalAdditions,
    totalDeletions,
    files,
  }
}

export async function createGitBranch(
  cwd: string,
  branch: string,
  checkout = true
): Promise<{ ok: boolean; branch: string; error?: string }> {
  const target = branch.trim()
  if (!target) {
    return { ok: false, branch: (await getGitBranch(cwd)) ?? "main", error: "Branch name is required" }
  }
  if (!isSafeGitBranchRef(target)) {
    return {
      ok: false,
      branch: (await getGitBranch(cwd)) ?? "main",
      error: `Invalid branch name: "${target}"`,
    }
  }
  try {
    if (checkout) {
      await runGit(cwd, ["checkout", "-b", target])
    } else {
      await runGit(cwd, ["branch", target])
    }
    const current = (await getGitBranch(cwd)) ?? target
    return { ok: true, branch: current }
  } catch (err) {
    const current = (await getGitBranch(cwd)) ?? target
    return {
      ok: false,
      branch: current,
      error: summarizeGitError(err, `Could not create branch ${target}`),
    }
  }
}

export async function fetchGitOrigin(cwd: string): Promise<GitSyncActionResult> {
  const branch = (await getGitBranch(cwd)) ?? "main"
  try {
    const out = await runGit(cwd, ["fetch", "--all", "--prune"])
    return { ok: true, branch, output: out.trim() || "Fetched latest refs from remote." }
  } catch (err) {
    return {
      ok: false,
      branch,
      error: summarizeGitError(err, "Could not fetch from remote"),
    }
  }
}

export async function pullGitBranch(cwd: string): Promise<GitSyncActionResult> {
  const branch = (await getGitBranch(cwd)) ?? "main"
  try {
    const out = await runGit(cwd, ["pull", "--ff-only"])
    return { ok: true, branch, output: out.trim() || "Already up to date." }
  } catch (err) {
    return {
      ok: false,
      branch,
      error: summarizeGitError(
        err,
        "Could not fast-forward pull. Commit or stash local changes, or rebase in terminal."
      ),
    }
  }
}

export async function pushGitBranch(
  cwd: string,
  setUpstream = true
): Promise<GitSyncActionResult> {
  const branch = (await getGitBranch(cwd)) ?? "main"
  const remotesOut = await runGit(cwd, ["remote"]).catch(() => "")
  const remotes = remotesOut
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean)
  if (remotes.length === 0) {
    return {
      ok: false,
      branch,
      remote: null,
      error: "No git remote configured. Add a remote (e.g. `git remote add origin <url>`) first.",
    }
  }
  const remote = remotes.includes("origin") ? "origin" : remotes[0]
  const hasUpstream = Boolean(
    (
      await runGit(cwd, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{u}",
      ]).catch(() => "")
    ).trim()
  )
  try {
    const args =
      !hasUpstream && setUpstream
        ? ["push", "-u", remote, branch]
        : ["push"]
    const out = await runGit(cwd, args)
    return {
      ok: true,
      branch,
      remote,
      output: out.trim() || `Pushed ${branch} to ${remote}.`,
    }
  } catch (err) {
    return {
      ok: false,
      branch,
      remote,
      error: summarizeGitError(err, `Could not push ${branch} to ${remote}`),
    }
  }
}

export async function initGitRepo(cwd: string): Promise<GitSyncActionResult> {
  try {
    await runGit(cwd, ["init", "-b", "main"]).catch(() => runGit(cwd, ["init"]))
    const branch = (await getGitBranch(cwd)) ?? "main"
    return { ok: true, branch, output: `Initialized git repository on branch ${branch}.` }
  } catch (err) {
    return {
      ok: false,
      branch: "",
      error: summarizeGitError(err, "Could not initialize git repository"),
    }
  }
}

export async function toggleGitStage(
  cwd: string,
  filePath: string,
  currentlyStaged: boolean
): Promise<GitChangesPayload | null> {
  if (currentlyStaged) {
    await runGit(cwd, ["reset", "HEAD", "--", filePath])
  } else {
    await runGit(cwd, ["add", "--", filePath])
  }
  return getGitChanges(cwd)
}

export async function setAllGitStaged(
  cwd: string,
  staged: boolean
): Promise<GitChangesPayload | null> {
  if (staged) {
    await runGit(cwd, ["add", "-A"])
  } else {
    await runGit(cwd, ["reset", "HEAD"])
  }
  return getGitChanges(cwd)
}

export async function discardGitFile(
  cwd: string,
  filePath: string
): Promise<GitChangesPayload | null> {
  const statusOut = await runGit(cwd, [
    "status",
    "--porcelain=v1",
    "-z",
    "--",
    filePath,
  ]).catch(() => "")
  const parsed = parsePorcelainZStatus(statusOut)[0]
  if (parsed && parsed.indexStatus === "?" && parsed.workTreeStatus === "?") {
    const safeAbs = resolveSafeWorkspacePath(cwd, filePath)
    await fs.unlink(safeAbs)
    return getGitChanges(cwd)
  }

  // Preserve staged index hunks when the file has unstaged working tree changes.
  if (parsed && parsed.workTreeStatus !== " " && parsed.indexStatus !== " ") {
    await runGit(cwd, ["restore", "--worktree", "--", filePath]).catch(async () => {
      await runGit(cwd, ["checkout", "--", filePath])
    })
    return getGitChanges(cwd)
  }

  // Only staged-only or clean-index files reset against HEAD / worktree
  if (parsed && parsed.workTreeStatus === " " && parsed.indexStatus !== " ") {
    await runGit(cwd, ["restore", "--staged", "--worktree", "--", filePath]).catch(
      async () => {
        await runGit(cwd, ["reset", "HEAD", "--", filePath])
        await runGit(cwd, ["checkout", "--", filePath])
      }
    )
    return getGitChanges(cwd)
  }

  await runGit(cwd, ["restore", "--worktree", "--", filePath]).catch(async () => {
    await runGit(cwd, ["checkout", "--", filePath])
  })
  return getGitChanges(cwd)
}

export async function commitGitStaged(
  cwd: string,
  message: string
): Promise<GitCommitReceipt> {
  const before = await getGitChanges(cwd)
  const stagedCount = before?.files.filter((f) => f.staged).length ?? 0
  if (stagedCount === 0) {
    throw new Error("No staged files to commit")
  }
  await runGit(cwd, ["commit", "-m", message])
  const [hashOut, branchOut] = await Promise.all([
    runGit(cwd, ["rev-parse", "--short", "HEAD"]),
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
  ])
  return {
    hash: hashOut.trim(),
    branch: branchOut.trim(),
    message,
    committedCount: stagedCount,
    committedAt: "Just now",
  }
}

export async function getGitCommits(
  cwd: string,
  limit = 30
): Promise<GitCommitSummary[]> {
  try {
    const out = await runGit(cwd, [
      "log",
      `-n`,
      String(Math.max(1, Math.min(limit, 100))),
      "--format=%h%x1f%s%x1f%ae%x1f%ar",
    ])
    const commits: GitCommitSummary[] = []
    for (const line of out.split("\n")) {
      if (!line.trim()) continue
      const [hash, message, author, relativeTime] = line.split("\x1f")
      if (!hash || !message) continue
      commits.push({
        hash: hash.trim(),
        message: message.trim(),
        author: (author ?? "").trim(),
        relativeTime: (relativeTime ?? "").trim(),
      })
    }
    return commits
  } catch {
    return []
  }
}

export async function createGitPullRequest(
  cwd: string,
  input: {
    baseBranch: string
    headBranch: string
    title: string
    summary: string
  }
): Promise<GitCreatePrReceipt> {
  // Ensure the head branch is pushed to a remote before running `gh pr create`.
  const hasUpstream = Boolean(
    (
      await runGit(cwd, [
        "rev-parse",
        "--abbrev-ref",
        "--symbolic-full-name",
        "@{u}",
      ]).catch(() => "")
    ).trim()
  )
  if (!hasUpstream) {
    const pushRes = await pushGitBranch(cwd, true)
    if (!pushRes.ok) {
      throw new Error(
        pushRes.error ??
          `Push branch "${input.headBranch}" to a remote before creating a pull request.`
      )
    }
  }

  let stdout: string
  try {
    const res = await execFileAsync(
      "gh",
      [
        "pr",
        "create",
        "--base",
        input.baseBranch,
        "--head",
        input.headBranch,
        "--title",
        input.title,
        "--body",
        input.summary,
      ],
      { cwd, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
    )
    stdout = res.stdout
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === "ENOENT") {
      throw new Error(
        "GitHub CLI (`gh`) is not installed. Install `gh` and run `gh auth login` to create pull requests from Desktop.",
        { cause: err }
      )
    }
    throw new Error(
      summarizeGitError(err, "Could not create pull request via gh CLI"),
      { cause: err }
    )
  }
  const url =
    stdout
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.startsWith("https://")) ?? stdout.trim()
  const prMatch = /\/pull\/(\d+)/.exec(url)
  return {
    id: prMatch ? `pr_${prMatch[1]}` : `pr_${Date.now()}`,
    url,
    baseBranch: input.baseBranch,
    headBranch: input.headBranch,
    title: input.title,
    summary: input.summary,
    createdAt: "Just now",
  }
}
