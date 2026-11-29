import { readdir } from "node:fs/promises"
import path from "node:path"

import { matchWorkspaceMentions } from "./composer-context.js"

const IGNORED_FOLDERS = new Set([
  "node_modules", "vendor", "dist", "target", "build", "coverage",
])

/** Search real directories, including empty ones, with a bounded workspace walk. */
export async function findWorkspaceFolders(root: string, query: string, limit: number) {
  const queue = [root]
  const folders: Array<{ path: string; name: string; isDirectory: true }> = []

  for (let index = 0; index < queue.length && index < 2000; index++) {
    const dir = queue[index]
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || IGNORED_FOLDERS.has(entry.name)) continue
      const absolutePath = path.join(dir, entry.name)
      queue.push(absolutePath)
      folders.push({
        path: path.relative(root, absolutePath).split(path.sep).join("/"),
        name: entry.name,
        isDirectory: true,
      })
    }
  }

  return matchWorkspaceMentions(folders, query, limit)
}
