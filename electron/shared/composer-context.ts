export interface WorkspaceMention {
  path: string
  name: string
  isDirectory?: boolean
}

export interface DroppedReference {
  path: string
  isDirectory?: boolean
}

function normalizeMentionPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "")
}

function mentionDepth(normalizedPath: string): number {
  let depth = 0
  for (let i = 0; i < normalizedPath.length; i++) {
    if (normalizedPath.charCodeAt(i) === 47) depth++
  }
  return depth
}

function isOrderedSubsequence(haystack: string, needle: string): boolean {
  let needleIndex = 0
  for (let i = 0; i < haystack.length && needleIndex < needle.length; i++) {
    if (haystack.charCodeAt(i) === needle.charCodeAt(needleIndex)) {
      needleIndex++
    }
  }
  return needleIndex === needle.length
}

export function activeMention(value: string, caret: number) {
  const before = value.slice(0, caret)
  const quoted = /(?:^|\s)@"([^"@\r\n]*)$/.exec(before)
  if (quoted) {
    const query = quoted[1]
    const trailing = value.slice(caret).match(/^[^"@\r\n]*"?/)?.[0].length ?? 0
    return {
      query,
      tokenStart: caret - query.length - 2,
      tokenEnd: caret + trailing,
    }
  }
  const match = /(?:^|\s)@([^\s@"]*)$/.exec(before)
  if (!match) return null
  const query = match[1]
  return {
    query,
    tokenStart: caret - query.length - 1,
    tokenEnd: caret + (value.slice(caret).match(/^[^\s@"]*/)?.[0].length ?? 0),
  }
}

export function deriveWorkspaceFoldersFromFiles(
  filePaths: readonly string[],
): WorkspaceMention[] {
  const folders = new Map<string, WorkspaceMention>()
  for (const rawPath of filePaths) {
    const normalized = normalizeMentionPath(rawPath)
    if (!normalized) continue
    const segments = normalized.split("/").filter(Boolean)
    for (let i = 1; i < segments.length; i++) {
      const folderPath = segments.slice(0, i).join("/")
      if (!folders.has(folderPath)) {
        folders.set(folderPath, {
          path: folderPath,
          name: segments[i - 1],
          isDirectory: true,
        })
      }
    }
  }
  return [...folders.values()]
}

export function matchWorkspaceMentions<T extends WorkspaceMention>(
  entries: readonly T[],
  query: string,
  limit: number,
): T[] {
  if (limit <= 0) return []
  const q = normalizeMentionPath(query.trim().toLowerCase())

  // Deduplicate by normalized path, preserving a directory entry if both exist.
  const deduped = new Map<string, { entry: T; normalizedPath: string }>()
  for (const entry of entries) {
    const normalizedPath = normalizeMentionPath(entry.path)
    if (!normalizedPath) continue
    const key = normalizedPath.toLowerCase()
    const existing = deduped.get(key)
    if (!existing || (!existing.entry.isDirectory && entry.isDirectory)) {
      deduped.set(key, { entry, normalizedPath })
    }
  }

  const score = (entry: T, normalizedPath: string) => {
    if (!q) return 0
    const name = entry.name.toLowerCase()
    const lowerPath = normalizedPath.toLowerCase()
    if (name === q || lowerPath === q) return 5
    if (name.startsWith(q) || lowerPath.startsWith(q)) return 4
    if (lowerPath.split("/").some((segment) => segment.startsWith(q))) return 3
    if (name.includes(q)) return 2
    if (lowerPath.includes(q)) return 1
    return isOrderedSubsequence(lowerPath, q) ? 0.5 : -1
  }

  const ranked = [...deduped.values()]
    .map(({ entry, normalizedPath }) => ({
      entry,
      depth: mentionDepth(normalizedPath),
      score: score(entry, normalizedPath),
    }))
    .filter((match) => match.score >= 0)
    .sort((a, b) =>
      b.score - a.score ||
      a.depth - b.depth ||
      Number(Boolean(b.entry.isDirectory)) - Number(Boolean(a.entry.isDirectory)) ||
      a.entry.path.localeCompare(b.entry.path)
    )

  // On an empty `@` query, show a balanced mix of top-level folders and files
  // instead of letting a large folder list crowd out all files (or vice versa).
  if (!q && limit > 1) {
    const dirs = ranked.filter((item) => item.entry.isDirectory)
    const files = ranked.filter((item) => !item.entry.isDirectory)
    if (dirs.length > 0 && files.length > 0) {
      const dirQuota = Math.min(dirs.length, Math.ceil(limit / 2))
      const fileQuota = Math.min(files.length, limit - dirQuota)
      const selectedDirs = dirs.slice(0, dirQuota)
      const selectedFiles = files.slice(0, fileQuota)
      const remaining = limit - selectedDirs.length - selectedFiles.length
      const extra = remaining > 0
        ? [
            ...dirs.slice(dirQuota),
            ...files.slice(fileQuota),
          ].slice(0, remaining)
        : []
      return [...selectedDirs, ...selectedFiles, ...extra].map(({ entry }) => entry)
    }
  }

  return ranked.slice(0, limit).map(({ entry }) => entry)
}

export function formatWorkspaceMention(path: string, isDirectory = false): string {
  const trailingSep = path.includes("\\") && !path.includes("/") ? "\\" : "/"
  const reference = isDirectory
    ? `${path.replace(/[\\/]+$/, "")}${trailingSep}`
    : path
  // Wrap in literal quotes rather than JSON.stringify so Windows backslashes
  // (e.g. `C:\Users\First Last\spec.md`) are not double-escaped into `\\`.
  return `@${/[\s"@]/.test(reference) ? `"${reference.replace(/"/g, "")}"` : reference}`
}
