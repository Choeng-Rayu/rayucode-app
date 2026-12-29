import * as React from "react"
import { createOrReuseDraft } from "@rayu-dev/rayucode-session-core/client"
import { create } from "zustand"

import { readableSessionTitle } from "../../electron/shared/session-list-window.js"
import { useAppStore } from "./app-store"
import {
  activeTabOf,
  closeChats,
  closeTab as withoutTab,
  fillTab,
  firstTab,
  keepTab,
  noteNewChat,
  openNewTab as withNewTab,
  openTab as withTab,
  restoreTabs,
  saveTabs,
  showChat,
  showNewChat,
  stepTab as neighbourOf,
  tabOfChat,
  updateChats,
  type ChatTabs,
  type TabChat,
} from "./chat-tabs"
import { ipcClient, type SessionSummary } from "./ipc-client"
import { normalizeWorkspacePathKey } from "./platform-paths"
import { queryClient } from "./query-client"

interface ChatTabsStore extends ChatTabs {
  /** Chats that ended a turn while another one was on screen. */
  readonly unseen: Readonly<Record<string, true>>
}

/**
 * The tabs of this window. `activeSessionId` and `activeDraft` in the app store
 * decide what is on screen. The tabs follow them, and clicks on a tab change them.
 */
export const useChatTabs = create<ChatTabsStore>(() => ({
  ...firstTab(),
  unseen: {},
}))

/** The chats of the left list. They know titles, folders and who started an agent. */
let chatList = new Map<string, SessionSummary>()

/** How a chat looks in a tab. `known` helps when the list does not have it. */
export function describeChat(sessionId: string, known?: TabChat): TabChat | undefined {
  const session = chatList.get(sessionId)
  if (!session) return known
  let main = session.parentSessionId ? chatList.get(session.parentSessionId) : undefined
  // Agents of an agent belong to the same main chat.
  for (let depth = 0; main?.parentSessionId && depth < 20; depth += 1) {
    main = chatList.get(main.parentSessionId)
  }
  const mainChat = main
    ? { sessionId: main.id, title: readableSessionTitle(main.title) }
    : session.parentSessionId
      ? known?.main
      : undefined
  return {
    sessionId,
    title: readableSessionTitle(session.title),
    ...(session.workingDir ? { folder: session.workingDir } : {}),
    ...(mainChat ? { main: mainChat } : {}),
  }
}

function setTabs(next: ChatTabs): void {
  const before = useChatTabs.getState()
  const { tabs, activeId, lastId } = next
  if (tabs === before.tabs && activeId === before.activeId) return
  const shown = activeTabOf(next).chat?.sessionId
  const isUnseen = (id: string) => id !== shown && Boolean(tabOfChat(next, id))
  const unseen = Object.keys(before.unseen).every(isUnseen)
    ? before.unseen
    : Object.fromEntries(Object.entries(before.unseen).filter(([id]) => isUnseen(id)))
  useChatTabs.setState({ tabs, activeId, lastId, unseen })
}

/** The chat whose project the window has switched to. */
let projectOf = ""

/**
 * Files, changes and the terminal belong to the project of the chat on screen.
 * The user can still pick another one while the chat stays.
 */
function showProject(): void {
  const { id, chat, draft, folder = chat?.folder ?? draft?.workingDir } = activeTabOf(
    useChatTabs.getState()
  )
  const content = chat?.sessionId ?? draft?.draftId ?? id
  if (content === projectOf) return
  projectOf = folder ? content : ""
  if (!folder) return
  const isShown = () =>
    normalizeWorkspacePathKey(folder) ===
    normalizeWorkspacePathKey(useAppStore.getState().activeWorkspacePath)
  if (isShown()) return
  void ipcClient.workspace
    .setPath(folder)
    .then(() => {
      useAppStore.getState().setActiveWorkspacePath(folder)
      for (const queryKey of [["changes"], ["inspector"], ["plugins"], ["workspace", "files"]]) {
        void queryClient.invalidateQueries({ queryKey })
      }
    })
    // The folder is gone. The window stays in the project it has.
    .catch(() => {})
}

let isPaused = false

/** Brings the tabs in line with what is on screen. */
function followScreen(): void {
  if (isPaused) return
  const { activeRoute, activeSessionId, activeSessionTitle, activeDraft } =
    useAppStore.getState()
  const state = useChatTabs.getState()
  if (activeRoute === "workspace" && activeSessionId) {
    const title = activeSessionTitle ?? ""
    const chat = describeChat(activeSessionId) ?? { sessionId: activeSessionId, title }
    setTabs(showChat(state, chat))
  } else if (activeRoute === "home" || activeRoute === "workspace") {
    setTabs(showNewChat(state, activeDraft))
  } else {
    return
  }
  showProject()
}

useAppStore.subscribe((state, before) => {
  if (
    state.activeSessionId !== before.activeSessionId ||
    state.activeRoute !== before.activeRoute ||
    state.activeDraft !== before.activeDraft
  ) {
    followScreen()
  }
  // The user writes in this chat, so it keeps its tab.
  const sent = state.pendingStreamPrompt
  if (sent && sent !== before.pendingStreamPrompt) {
    const tabs = useChatTabs.getState()
    const tab = tabOfChat(tabs, sent.sessionId)
    if (tab) setTabs(keepTab(tabs, tab.id))
  }
})

/** Puts the active tab on screen. The right panel stays as it is. */
function showActiveTab(): void {
  const app = useAppStore.getState()
  const { chat, draft } = activeTabOf(useChatTabs.getState())
  isPaused = true
  try {
    if (chat) {
      const { rightCollapsed, rightMode, activeRightTab, activeDocPill } = app
      const wasInChat = app.activeRoute === "workspace" && app.activeSessionId !== null
      app.setActiveSession(chat.sessionId, chat.title || null)
      if (wasInChat) {
        useAppStore.setState({ rightCollapsed, rightMode, activeRightTab, activeDocPill })
      }
    } else {
      useAppStore.setState({ activeDraft: draft ?? null })
      app.setActiveSession(null)
      app.setActiveRoute("home")
    }
    app.requestComposerFocus()
  } finally {
    isPaused = false
  }
  followScreen()
}

/** "Open in new tab". `show: false` leaves the current chat on screen. */
export function openInNewTab(chat: TabChat, { show = true } = {}): void {
  const described = describeChat(chat.sessionId, chat) ?? chat
  setTabs(withTab(useChatTabs.getState(), described, show))
  if (show) showActiveTab()
  // The tab shows whether the chat works, so its events are needed from now on.
  else void ipcClient.sessions.follow(chat.sessionId).catch(() => {})
}

export function openNewTab(): void {
  const workingDir = useAppStore.getState().activeWorkspacePath
  setTabs(withNewTab(useChatTabs.getState(), createOrReuseDraft(null, { workingDir })))
  showActiveTab()
}

export function selectTab(id: string): void {
  const state = useChatTabs.getState()
  if (!state.tabs.some((tab) => tab.id === id)) return
  setTabs({ ...state, activeId: id })
  showActiveTab()
}

/** Shows a chat like a normal click, in its own tab if it has one. */
export function goToChat({ sessionId, title }: Pick<TabChat, "sessionId" | "title">): void {
  const tab = tabOfChat(useChatTabs.getState(), sessionId)
  if (tab) selectTab(tab.id)
  else useAppStore.getState().setActiveSession(sessionId, title)
}

export function stepTab(by: 1 | -1): void {
  const state = useChatTabs.getState()
  if (state.tabs.length > 1) selectTab(neighbourOf(state, by))
}

function closeWith(close: (state: ChatTabs) => ChatTabs): number {
  const before = useChatTabs.getState()
  const next = close(before)
  setTabs(next)
  if (next.activeId !== before.activeId) showActiveTab()
  return before.tabs.length - next.tabs.length
}

/** Closes a tab, and with a main chat the tabs of its agents. Returns how many. */
export function closeTab(id: string): number {
  return closeWith((state) => withoutTab(state, id))
}

/** For chats that are in the archive or deleted. */
export function closeTabsOf(sessionIds: Iterable<string>): void {
  const gone = new Set(sessionIds)
  closeWith((state) => closeChats(state, gone))
}

/** Brings closed tabs back, as they were. */
export function reopenTabs({ tabs, activeId }: Pick<ChatTabs, "tabs" | "activeId">): void {
  const { lastId } = useChatTabs.getState()
  setTabs({ tabs, activeId, lastId })
  showActiveTab()
}

/** Call with every new version of the chat list. */
export function setChatList(sessions: readonly SessionSummary[]): void {
  chatList = new Map(sessions.map((session) => [session.id, session]))
  const state = useChatTabs.getState()
  setTabs(updateChats(state, (known) => describeChat(known.sessionId, known)))
  showProject()
}

/**
 * The first message of a new chat is on its way, and the user has gone to another
 * tab, closed this one, or reused it for a sidebar chat. The chat starts all the same.
 */
export function goesOnInBackground(tabId: string): boolean {
  const { tabs, activeId } = useChatTabs.getState()
  return tabId !== activeId || tabs.find(({ id }) => id === tabId)?.chat !== null
}

/** The new chat of this tab has started. It comes on screen only if its tab is. */
export function showStartedChat(tabId: string, chat: TabChat): void {
  if (goesOnInBackground(tabId)) setTabs(fillTab(useChatTabs.getState(), tabId, chat))
  else useAppStore.getState().setActiveSession(chat.sessionId, chat.title, { isNewChat: true })
}

/** The user has picked the project of the window for the new chat on screen. */
export function keepProjectOfNewChat(): void {
  const { activeDraft, activeWorkspacePath: workingDir } = useAppStore.getState()
  if (activeDraft) {
    useAppStore.setState({ activeDraft: { ...activeDraft, workingDir, workspaceId: null } })
  } else {
    const state = useChatTabs.getState()
    setTabs(noteNewChat(state, state.activeId, { folder: workingDir ?? undefined }))
  }
}

/** What is written in the new chat on screen. It is still there after a look at another tab. */
export function useNewChatText(): [string, (text: string) => void] {
  const id = useChatTabs((s) => s.activeId)
  const text = useChatTabs((s) => activeTabOf(s).text ?? "")
  const setText = React.useCallback(
    (next: string) => setTabs(noteNewChat(useChatTabs.getState(), id, { text: next })),
    [id]
  )
  return [text, setText]
}

export function setUnseen(sessionId: string, isUnseen = true): void {
  const state = useChatTabs.getState()
  const { [sessionId]: was, ...unseen } = state.unseen
  if (Boolean(was) === isUnseen || !tabOfChat(state, sessionId)) return
  useChatTabs.setState({ unseen: isUnseen ? { ...unseen, [sessionId]: true } : unseen })
}

/** Opens the tabs this window starts with, and reports every change from then on. */
export function startChatTabs(): void {
  const { tabs, folder } = ipcClient.window.getStart()
  if (folder) useAppStore.getState().setActiveWorkspacePath(folder)
  if (tabs) {
    setTabs(restoreTabs(tabs))
    showActiveTab()
  }

  let reported = ""
  const report = () => {
    const { activeRoute, activeSessionId, activeWorkspaceTab, swarmTab } =
      useAppStore.getState()
    const state = useChatTabs.getState()
    const next = {
      tabs: saveTabs(state),
      shownSessionId: activeRoute === "home" ? null : activeSessionId,
      canCloseTab:
        state.tabs.length > 1 ||
        (activeRoute === "workspace" && swarmTab.open && activeWorkspaceTab === "swarm"),
    }
    const text = JSON.stringify(next)
    if (text === reported) return
    reported = text
    void ipcClient.window.report(next).catch(() => {})
  }
  report()
  useChatTabs.subscribe(report)
  useAppStore.subscribe((state, before) => {
    if (
      state.activeRoute !== before.activeRoute ||
      state.activeSessionId !== before.activeSessionId ||
      state.activeWorkspaceTab !== before.activeWorkspaceTab ||
      state.swarmTab !== before.swarmTab
    ) {
      report()
    }
  })
}
