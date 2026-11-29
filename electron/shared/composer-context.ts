export interface WorkspaceMention {
  path: string
  name: string
  isDirectory?: boolean
}

export function activeMention(value: string, caret: number) {
  const match = /(?:^|\s)@([^\s@"]*)$/.exec(value.slice(0, caret))
  if (!match) return null
  const query = match[1]
  return {
    query,
    tokenStart: caret - query.length - 1,
    tokenEnd: caret + (value.slice(caret).match(/^[^\s@"]*/)?.[0].length ?? 0),
  }
}

export function matchWorkspaceMentions<T extends WorkspaceMention>(
  entries: readonly T[],
  query: string,
  limit: number,
): T[] {
  const q = query.trim().toLowerCase().replace(/\\/g, "/").replace(/\/$/, "")
  const score = (entry: T) => {
    const name = entry.name.toLowerCase()
    const path = entry.path.toLowerCase().replace(/\\/g, "/")
    if (!q) return 0
    if (name === q || path === q) return 4
    if (name.startsWith(q) || path.startsWith(q)) return 3
    if (name.includes(q)) return 2
    return path.includes(q) ? 1 : -1
  }

  return entries
    .map((entry) => ({ entry, score: score(entry) }))
    .filter((match) => match.score >= 0)
    .sort((a, b) =>
      b.score - a.score ||
      Number(Boolean(b.entry.isDirectory)) - Number(Boolean(a.entry.isDirectory)) ||
      a.entry.path.localeCompare(b.entry.path)
    )
    .slice(0, limit)
    .map(({ entry }) => entry)
}

export function formatWorkspaceMention(path: string, isDirectory = false): string {
  const reference = isDirectory ? `${path.replace(/[\\/]+$/, "")}/` : path
  return `@${/[\s"@]/.test(reference) ? JSON.stringify(reference) : reference}`
}
