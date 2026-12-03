import { readdir, stat } from "node:fs/promises"
import path from "node:path"

import { matchWorkspaceMentions, type WorkspaceMention } from "./composer-context.js"

export const IGNORED_WORKSPACE_DIRS = new Set([
  "node_modules",
  "vendor",
  "dist",
  "dist-electron",
  "release",
  "target",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
])

export const IGNORED_VCS_DIRS = new Set([".git", ".hg", ".svn"])

function isWithinRoot(resolvedRoot: string, candidate: string): boolean {
  const relative = path.relative(resolvedRoot, candidate)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

function toPosixRelative(resolvedRoot: string, absolutePath: string): string {
  return path.relative(resolvedRoot, absolutePath).split(path.sep).join("/")
}

function shouldSkipDirectoryName(name: string): boolean {
  return IGNORED_WORKSPACE_DIRS.has(name) || IGNORED_VCS_DIRS.has(name)
}

/**
 * Inspect a specific directory targeted by a `@dir` or `@dir/...` query so
 * users can still tag or drill into ignored directories (e.g. `@dist`,
 * `@dist/`, `@target/debug`) or deep directories beyond the walk budget.
 */
async function collectDirectTargetEntries(
  resolvedRoot: string,
  query: string,
): Promise<WorkspaceMention[]> {
  const normalized = query.trim().replace(/\\/g, "/").replace(/^\/+/, "")
  const trimmed = normalized.replace(/\/+$/, "")
  if (!trimmed) return []

  const hasSlash = normalized.includes("/")
  const candidates = new Set<string>()
  if (hasSlash) {
    candidates.add(trimmed)
    const parent = path.posix.dirname(trimmed)
    if (parent && parent !== ".") candidates.add(parent)
  } else if (IGNORED_WORKSPACE_DIRS.has(trimmed)) {
    // Allow directly tagging top-level ignored folders like `@dist` or `@target`
    // without requiring the user to type a trailing slash first.
    candidates.add(trimmed)
  } else {
    return []
  }

  const results: WorkspaceMention[] = []
  for (const relDir of candidates) {
    const baseSegment = relDir.split("/").pop() ?? ""
    if (IGNORED_VCS_DIRS.has(baseSegment)) continue
    const absDir = path.resolve(resolvedRoot, relDir)
    if (!isWithinRoot(resolvedRoot, absDir) || absDir === resolvedRoot) continue
    const info = await stat(absDir).catch(() => null)
    if (!info?.isDirectory()) continue

    const relPosix = toPosixRelative(resolvedRoot, absDir)
    results.push({
      path: relPosix,
      name: path.basename(absDir),
      isDirectory: true,
    })

    if (!hasSlash) continue

    const children = await readdir(absDir, { withFileTypes: true }).catch(() => [])
    for (const child of children) {
      if (child.isSymbolicLink() || IGNORED_VCS_DIRS.has(child.name)) continue
      const childAbs = path.join(absDir, child.name)
      const childRel = toPosixRelative(resolvedRoot, childAbs)
      if (child.isDirectory()) {
        results.push({ path: childRel, name: child.name, isDirectory: true })
      } else if (child.isFile()) {
        results.push({ path: childRel, name: child.name, isDirectory: false })
      }
    }
  }
  return results
}

/** Search real directories, including empty and dot-config folders, with a bounded BFS walk. */
export async function findWorkspaceFolders(root: string, query: string, limit: number) {
  const resolvedRoot = path.resolve(root)
  const queue = [resolvedRoot]
  const folders: Array<{ path: string; name: string; isDirectory: true }> = []

  for (let index = 0; index < queue.length && index < 2000; index++) {
    const dir = queue[index]
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory() || shouldSkipDirectoryName(entry.name)) continue
      const absolutePath = path.join(dir, entry.name)
      queue.push(absolutePath)
      folders.push({
        path: toPosixRelative(resolvedRoot, absolutePath),
        name: entry.name,
        isDirectory: true,
      })
    }
  }

  const directEntries = await collectDirectTargetEntries(resolvedRoot, query)
  for (const entry of directEntries) {
    if (entry.isDirectory) {
      folders.push({ path: entry.path, name: entry.name, isDirectory: true })
    }
  }

  return matchWorkspaceMentions(folders, query, limit)
}

/** Search direct files inside a slash-targeted directory (complements bounded walks). */
export async function findDirectWorkspaceFiles(
  root: string,
  query: string,
): Promise<WorkspaceMention[]> {
  const resolvedRoot = path.resolve(root)
  const directEntries = await collectDirectTargetEntries(resolvedRoot, query)
  return directEntries.filter((entry) => !entry.isDirectory)
}
