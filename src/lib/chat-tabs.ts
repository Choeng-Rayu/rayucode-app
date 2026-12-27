import type { ProvisionalDraftSession } from "@rayu-dev/rayucode-session-core/client"

import type { SavedTabs, TabChat } from "../../electron/shared/window-tabs.js"

export type { SavedTabs, TabChat }

/**
 * The tabs of a window: which chats they hold and in which order. What is on
 * screen is decided by the app store, these functions only follow it.
 *
 * From two tabs on, a main chat is never lost: the tabs of its agents stand
 * directly behind its own, and it keeps its tab for as long as they are open.
 */

export interface ChatTab {
  readonly id: string
  /** `null` is a new chat without messages. */
  readonly chat: TabChat | null
  /** Settings of the new chat. The app store only knows the one on screen. */
  readonly draft?: ProvisionalDraftSession
  /** The project picked for a new chat that has no draft. */
  readonly folder?: string
  /** What is written in the new chat so far. */
  readonly text?: string
  /**
   * Nobody asked for this tab: a chat was opened with a normal click, while the
   * tab on screen had to stay. The next click like that uses it again.
   */
  readonly passing?: true
}

export interface ChatTabs {
  readonly tabs: readonly ChatTab[]
  readonly activeId: string
  readonly lastId: number
}

const mainIdOf = (tab: ChatTab) => tab.chat?.main?.sessionId

export function activeTabOf(state: ChatTabs): ChatTab {
  return state.tabs.find((tab) => tab.id === state.activeId) ?? state.tabs[0]!
}

export function tabOfChat(state: ChatTabs, sessionId: string): ChatTab | undefined {
  return state.tabs.find((tab) => tab.chat?.sessionId === sessionId)
}

/** The tabs of the agents that this chat has started. */
export function agentTabsOf(tabs: readonly ChatTab[], tab: ChatTab): ChatTab[] {
  const id = tab.chat?.sessionId
  return id ? tabs.filter((other) => mainIdOf(other) === id) : []
}

function add(state: ChatTabs, tab: Omit<ChatTab, "id">): ChatTabs {
  const lastId = state.lastId + 1
  return { ...state, tabs: [...state.tabs, { ...tab, id: `tab_${lastId}` }], lastId }
}

function replace(state: ChatTabs, id: string, tab: Omit<ChatTab, "id">): ChatTabs {
  return {
    ...state,
    tabs: state.tabs.map((other) => (other.id === id ? { ...tab, id } : other)),
  }
}

/** Puts agents behind their main chat, and gives a main chat without a tab one. */
function arrange(state: ChatTabs): ChatTabs {
  if (state.tabs.length < 2) return state
  let all = state
  for (const { chat } of state.tabs) {
    if (chat?.main && !tabOfChat(all, chat.main.sessionId)) {
      const { folder } = chat
      const added = add(all, { chat: { ...chat.main, ...(folder ? { folder } : {}) } })
      const main = added.tabs[added.tabs.length - 1]!
      const at = all.tabs.findIndex((tab) => mainIdOf(tab) === chat.main?.sessionId)
      all = { ...added, tabs: [...all.tabs.slice(0, at), main, ...all.tabs.slice(at)] }
    }
  }
  const tabs = all.tabs
    .filter((tab) => !mainIdOf(tab))
    .flatMap((tab) => [tab, ...agentTabsOf(all.tabs, tab)])
  const isSame = tabs.length === all.tabs.length && tabs.every((tab, i) => tab === all.tabs[i])
  return isSame ? all : { ...all, tabs }
}

/** One tab with a new chat, as the app starts. */
export function firstTab(): ChatTabs {
  return { tabs: [{ id: "tab_1", chat: null }], activeId: "tab_1", lastId: 1 }
}

/**
 * The tab for what a normal click shows: the one on screen, unless that has to
 * stay. A main chat stays when one of its agents comes, or already has a tab. A
 * new chat stays when something is written in it.
 */
function tabForNext(state: ChatTabs, next: TabChat | null): ChatTabs {
  const active = activeTabOf(state)
  const hasToStay = active.chat
    ? agentTabsOf(state.tabs, active).length > 0 ||
      next?.main?.sessionId === active.chat.sessionId
    : Boolean(active.text?.trim())
  if (state.tabs.length === 1 || !hasToStay) return state
  const passing = state.tabs.find((tab) => tab.passing)
  if (passing) return { ...state, activeId: passing.id }
  const added = add(state, { chat: null, passing: true })
  return { ...added, activeId: `tab_${added.lastId}` }
}

/** This chat is on screen now, by whatever click or key. */
export function showChat(state: ChatTabs, chat: TabChat): ChatTabs {
  const open = tabOfChat(state, chat.sessionId)
  if (open) return open.id === state.activeId ? state : { ...state, activeId: open.id }
  const target = tabForNext(state, chat)
  const { passing } = activeTabOf(target)
  return arrange(replace(target, target.activeId, { chat, ...(passing ? { passing } : {}) }))
}

/** A new chat is on screen now. */
export function showNewChat(
  state: ChatTabs,
  draft: ProvisionalDraftSession | null
): ChatTabs {
  const active = activeTabOf(state)
  const open = draft && state.tabs.find((tab) => tab.draft?.draftId === draft.draftId)
  if (active.chat === null && (!open || open === active)) {
    if (!draft || active.draft === draft) return state
    return replace(state, active.id, { ...active, draft })
  }
  const target = open ? { ...state, activeId: open.id } : tabForNext(state, null)
  const { id, passing } = activeTabOf(target)
  return arrange(
    replace(target, id, {
      chat: null,
      ...(draft ? { draft } : {}),
      ...(passing ? { passing } : {}),
    })
  )
}

/** "Open in new tab". A chat that has a tab already keeps it. */
export function openTab(state: ChatTabs, chat: TabChat, show: boolean): ChatTabs {
  const open = tabOfChat(state, chat.sessionId)
  const next = open ? keepTab(state, open.id) : arrange(add(state, { chat }))
  return show ? { ...next, activeId: tabOfChat(next, chat.sessionId)!.id } : next
}

/** "New tab" */
export function openNewTab(state: ChatTabs, draft: ProvisionalDraftSession): ChatTabs {
  const added = add(state, { chat: null, draft })
  return arrange({ ...added, activeId: `tab_${added.lastId}` })
}

/** The user works in this tab, so it is not used for another chat. */
export function keepTab(state: ChatTabs, id: string): ChatTabs {
  const tab = state.tabs.find((other) => other.id === id)
  if (!tab?.passing) return state
  return {
    ...state,
    tabs: state.tabs.map((other) => (other === tab ? { ...tab, passing: undefined } : other)),
  }
}

/** A new chat in the background got its first message. */
export function fillTab(state: ChatTabs, id: string, chat: TabChat): ChatTabs {
  const isEmpty = state.tabs.some((tab) => tab.id === id && !tab.chat)
  return isEmpty ? arrange(replace(state, id, { chat })) : state
}

/** The user has written something in this new chat, or picked a project for it. */
export function noteNewChat(
  state: ChatTabs,
  id: string,
  note: { text: string } | { folder?: string }
): ChatTabs {
  const tabs = state.tabs.map((tab) =>
    tab.id === id && !tab.chat ? { ...tab, ...note, passing: undefined } : tab
  )
  return { ...state, tabs }
}

/** Goes to a neighbour, and from the last tab to the first one. */
export function stepTab(state: ChatTabs, by: 1 | -1): string {
  const { tabs, activeId } = state
  const at = tabs.findIndex((tab) => tab.id === activeId)
  return tabs[(at + by + tabs.length) % tabs.length]!.id
}

function remove(state: ChatTabs, isGone: (tab: ChatTab) => boolean): ChatTabs {
  const tabs = state.tabs.filter((tab) => !isGone(tab))
  if (tabs.length === state.tabs.length) return state
  if (tabs.length === 0) {
    const added = add({ ...state, tabs }, { chat: null })
    return { ...added, activeId: `tab_${added.lastId}` }
  }
  if (tabs.some((tab) => tab.id === state.activeId)) return { ...state, tabs }
  // From an agent back to its main chat. Otherwise to the tab that takes the place.
  const active = activeTabOf(state)
  const main = tabs.find((tab) => tab.chat && tab.chat.sessionId === mainIdOf(active))
  const at = state.tabs.indexOf(active)
  const next = main ?? tabs.find((tab) => state.tabs.indexOf(tab) > at) ?? tabs[tabs.length - 1]!
  return { ...state, tabs, activeId: next.id }
}

/** Closes a tab. The agents of a main chat go with it. */
export function closeTab(state: ChatTabs, id: string): ChatTabs {
  const tab = state.tabs.find((other) => other.id === id)
  if (!tab) return state
  const agents = agentTabsOf(state.tabs, tab)
  return remove(state, (other) => other === tab || agents.includes(other))
}

/** Closes the tabs of chats that are gone, and of their agents. */
export function closeChats(state: ChatTabs, sessionIds: ReadonlySet<string>): ChatTabs {
  return remove(
    state,
    (tab) =>
      tab.chat !== null &&
      (sessionIds.has(tab.chat.sessionId) || sessionIds.has(mainIdOf(tab) ?? ""))
  )
}

/** Takes over what the chat list says about the chats, such as a new title. */
export function updateChats(
  state: ChatTabs,
  describe: (known: TabChat) => TabChat | undefined
): ChatTabs {
  let changed = false
  const tabs = state.tabs.map((tab) => {
    const chat = tab.chat && describe(tab.chat)
    if (!chat || JSON.stringify(chat) === JSON.stringify(tab.chat)) return tab
    changed = true
    return { ...tab, chat }
  })
  return changed ? arrange({ ...state, tabs }) : state
}

export function saveTabs(state: ChatTabs): SavedTabs {
  return {
    tabs: state.tabs.map((tab) => tab.chat),
    active: Math.max(
      0,
      state.tabs.findIndex((tab) => tab.id === state.activeId)
    ),
  }
}

/** Empty new chats do not come back, except the one that was on screen. */
export function restoreTabs(saved: SavedTabs): ChatTabs {
  const seen = new Set<string>()
  let state: ChatTabs = { tabs: [], activeId: "", lastId: 0 }
  saved.tabs.forEach((chat, index) => {
    if (chat ? seen.has(chat.sessionId) : index !== saved.active) return
    if (chat) seen.add(chat.sessionId)
    state = add(state, { chat })
    if (index === saved.active) state = { ...state, activeId: `tab_${state.lastId}` }
  })
  if (state.tabs.length === 0) return firstTab()
  return arrange(state.activeId ? state : { ...state, activeId: state.tabs[0]!.id })
}
