/** Shared by the Desktop and VS Code sidebars, so long chat lists stay short. */

export const RECENT_SESSIONS_SHOWN = 8
export const PROJECT_SESSIONS_SHOWN = 5
export const SESSIONS_PER_STEP = 20
export const PROJECTS_SHOWN = 8

/**
 * A chat of another tool that is only listed here, such as "codex:0199-...". The
 * engine does not know it until it is opened: pin and archive are kept in our
 * own list, and its name belongs to the other tool.
 */
export function isChatOfAnotherTool(id: string): boolean {
  return /^(claude_code|claude_desktop|codex|codex_desktop|cursor|opencode|pi|antigravity):./.test(
    id.trim()
  )
}

/** Chats without a title of their own: never used, or started by a task notice. */
export function hasPlaceholderTitle(title: string): boolean {
  return /^(untitled (chat|session)$|\*\*background task\*\*)/i.test(title.trim())
}

/**
 * For each connection the engine makes a chat of its own, until the app says
 * which chat it wants. Nothing is in it and nothing is saved, so no list needs it.
 */
export function isNeverUsed(session: {
  status?: string
  title?: string
  save_label?: string | null
  agent_label?: string
  working_dir?: string
  transcript_bytes?: number
  updated_at_ms?: number
}): boolean {
  return (
    session.status !== "running" &&
    !session.title &&
    !session.save_label &&
    !session.agent_label &&
    !session.working_dir &&
    !session.transcript_bytes &&
    !session.updated_at_ms
  )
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
 * The first `limit` projects that have chats. Every folder that was ever opened
 * is a project, so those without a chat come on their own (`empty`). A project
 * that `keep` accepts (running, open, pinned, just created) is always shown.
 */
export function windowProjects<T extends { sessions: readonly unknown[] }>(
  projects: readonly T[],
  limit: number,
  keep: (project: T) => boolean = () => false
): { visible: T[]; hidden: number; empty: T[] } {
  const isEmpty = (project: T) => project.sessions.length === 0 && !keep(project)
  const used = projects.filter((project) => !isEmpty(project))
  const visible = used.filter((project, index) => index < limit || keep(project))
  return {
    visible,
    hidden: used.length - visible.length,
    empty: projects.filter(isEmpty),
  }
}

/**
 * The id of a project comes from its name and the end of its path. That is the
 * same for ~/work/plan and ~/school/plan, and the list shows an id only once:
 * such projects get an id from their whole path.
 */
export function withUniqueProjectIds<T extends { id: string; name: string; path: string }>(
  projects: readonly T[]
): T[] {
  const counts = new Map<string, number>()
  for (const { id } of projects) counts.set(id, (counts.get(id) ?? 0) + 1)
  return projects.map((project) =>
    counts.get(project.id) === 1
      ? project
      : { ...project, id: `proj_${project.name}_${shortHash(project.path)}` }
  )
}

/** FNV-1a: short and always the same for the same text. Not for secrets. */
function shortHash(text: string): string {
  let hash = 2_166_136_261
  for (const char of text) hash = Math.imul(hash ^ char.codePointAt(0)!, 16_777_619) >>> 0
  return hash.toString(36)
}

/** "1 empty project", "5 empty projects" */
export function emptyProjectsLabel(count: number): string {
  return `${count} empty ${count === 1 ? "project" : "projects"}`
}

/**
 * Projects with the same name, told apart by the nearest parent folder that
 * differs: "work" and "school" for ~/work/plan and ~/school/plan.
 */
export function projectFolderHints(
  projects: readonly { id: string; name: string; path?: string | null }[]
): Map<string, string> {
  const byName = new Map<string, { id: string; parents: string[] }[]>()
  for (const { id, name, path } of projects) {
    const parents = (path ?? "").split(/[\\/]/).filter(Boolean).slice(0, -1).reverse()
    const key = name.trim().toLowerCase()
    byName.set(key, [...(byName.get(key) ?? []), { id, parents }])
  }
  const hints = new Map<string, string>()
  for (const same of byName.values()) {
    if (same.length < 2) continue
    const depth = Math.max(...same.map(({ parents }) => parents.length))
    for (const { id, parents } of same) {
      const others = same.filter((other) => other.id !== id)
      for (let level = 0; level < depth; level++) {
        const folder = parents[level]
        if (folder && others.every((other) => other.parents[level] !== folder)) {
          hints.set(id, folder)
          break
        }
      }
    }
  }
  return hints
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
