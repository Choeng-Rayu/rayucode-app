/** What the main process and the page of a window tell each other about tabs. */

/** A chat in a tab, with what has to be known before the chat list is loaded. */
export interface TabChat {
  sessionId: string
  title: string
  /** The project folder of the chat. */
  folder?: string
  /** The chat that started this one, when an agent has it. */
  main?: { sessionId: string; title: string }
}

export interface SavedTabs {
  /** From left to right. `null` is a new chat without messages. */
  tabs: (TabChat | null)[]
  /** Position of the active tab. */
  active: number
}

/** What a page has to know when it starts. */
export interface WindowStart {
  /** Tabs to open. `null` starts with a new chat. */
  tabs: SavedTabs | null
  /** The project folder that was picked for this window. */
  folder: string | null
}

/** What a page shows. Sent whenever it changes. */
export interface WindowReport {
  tabs: SavedTabs
  /** The chat on screen. */
  shownSessionId: string | null
  /** "Close tab" closes something in the page. Otherwise it closes the window. */
  canCloseTab: boolean
}

/** Menu commands that the page carries out. */
export type WindowCommand = "new-tab" | "close-tab" | "next-tab" | "previous-tab"

/** More tabs than this are not kept. */
export const MAX_SAVED_TABS = 40

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

function readChat(value: unknown): TabChat | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Record<string, unknown>
  const sessionId = text(raw.sessionId, 256)
  if (!sessionId) return null
  const folder = text(raw.folder, 4096)
  const main = raw.main && typeof raw.main === "object" ? (raw.main as Record<string, unknown>) : {}
  const mainId = text(main.sessionId, 256)
  return {
    sessionId,
    title: text(raw.title, 300),
    ...(folder ? { folder } : {}),
    ...(mainId ? { main: { sessionId: mainId, title: text(main.title, 300) } } : {}),
  }
}

/** Reads tabs from a file or another process. `null` when there is nothing usable. */
export function readSavedTabs(value: unknown): SavedTabs | null {
  if (!value || typeof value !== "object") return null
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.tabs) || raw.tabs.length === 0) return null
  const active = typeof raw.active === "number" ? Math.trunc(raw.active) : 0
  const start = Math.max(0, Math.min(active - MAX_SAVED_TABS + 1, raw.tabs.length - 1))
  const tabs = raw.tabs.slice(start, start + MAX_SAVED_TABS).map(readChat)
  return { tabs, active: Math.max(0, Math.min(active - start, tabs.length - 1)) }
}
