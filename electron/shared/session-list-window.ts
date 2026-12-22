/** Shared by the Desktop and VS Code sidebars, so long chat lists stay short. */

export const RECENT_SESSIONS_SHOWN = 8
export const PROJECT_SESSIONS_SHOWN = 5
export const SESSIONS_PER_STEP = 20
export const PROJECTS_SHOWN = 8

const DAY_MS = 86_400_000

/** Chats without a title of their own: never used, or started by a task notice. */
export function hasPlaceholderTitle(title: string): boolean {
  return /^(untitled (chat|session)$|\*\*background task\*\*)/i.test(title.trim())
}

/**
 * Chats from other tools can be titled with the setup text those tools send
 * first, such as `<cwd>/Users/...`. That names every chat in a folder the same.
 */
export function readableSessionTitle(title: string): string {
  return /^<(cwd|environment_context|user_instructions)>/i.test(title.trim())
    ? "Untitled chat"
    : title
}

/**
 * The first `limit` chats. Chats with only a placeholder title come after all
 * others. A chat that `keep` accepts (open, running, pinned) is always shown.
 */
export function windowSessions<T extends { title: string }>(
  sessions: readonly T[],
  limit: number,
  keep: (session: T) => boolean = () => false
): { visible: T[]; hidden: number } {
  const isLast = (session: T) =>
    hasPlaceholderTitle(session.title) && !keep(session)
  const ordered = [
    ...sessions.filter((session) => !isLast(session)),
    ...sessions.filter(isLast),
  ]
  const visible = ordered.filter(
    (session, index) => index < limit || keep(session)
  )
  return { visible, hidden: ordered.length - visible.length }
}

/**
 * The first `limit` projects. Projects without chats come last, unless they are
 * new. A project that `keep` accepts (running, open, pinned) is always shown.
 */
export function windowProjects<
  T extends { sessions: readonly unknown[]; lastActivityMs?: number },
>(
  projects: readonly T[],
  limit: number,
  keep: (project: T) => boolean = () => false,
  now = Date.now()
): { visible: T[]; hidden: number } {
  const isLast = (project: T) =>
    project.sessions.length === 0 &&
    now - (project.lastActivityMs ?? 0) > DAY_MS &&
    !keep(project)
  const ordered = [
    ...projects.filter((project) => !isLast(project)),
    ...projects.filter(isLast),
  ]
  const visible = ordered.filter(
    (project, index) => index < limit || keep(project)
  )
  return { visible, hidden: ordered.length - visible.length }
}

function storageKey(section: string): string {
  return `rayu.sidebar.collapsed.${section}`
}

export function readSectionCollapsed(section: string): boolean {
  try {
    return globalThis.localStorage?.getItem(storageKey(section)) === "1"
  } catch {
    return false
  }
}

export function writeSectionCollapsed(section: string, collapsed: boolean): void {
  try {
    globalThis.localStorage?.setItem(storageKey(section), collapsed ? "1" : "0")
  } catch {
    // Storage is unavailable: the choice lasts until the window closes.
  }
}
