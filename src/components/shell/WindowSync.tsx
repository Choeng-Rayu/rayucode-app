import * as React from "react"
import { refreshContextUsage } from "@rayu-dev/rayucode-message-ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import { useFinishedTabs } from "@/components/shell/chat-tab-states"
import { closeTabWithUndo } from "@/components/shell/ChatTabStrip"
import { traceKeys } from "@/features/execution-trace"
import { sessionsQueryOptions } from "@/features/sessions"
import { useAppStore } from "@/lib/app-store"
import { applyAppearancePreferences } from "@/lib/appearance-prefs"
import {
  closeTabsOf,
  openNewTab,
  setChatList,
  stepTab,
  useChatTabs,
} from "@/lib/chat-tabs-store"
import { ipcClient } from "@/lib/ipc-client"

/** "Close tab": closes what is on screen, but never a tab that the user does not see. */
function closeWhatIsShown(): void {
  const app = useAppStore.getState()
  if (app.activeRoute === "workspace" && app.swarmTab.open && app.activeWorkspaceTab === "swarm") {
    app.closeSwarmTab()
  } else if (app.activeRoute === "workspace" || app.activeRoute === "home") {
    closeTabWithUndo(useChatTabs.getState().activeId)
  } else {
    app.setActiveRoute(app.activeSessionId ? "workspace" : "home")
  }
}

/**
 * Keeps this window in step with the menu, the other windows and the chat list.
 * Shows nothing itself.
 */
export function WindowSync() {
  const queryClient = useQueryClient()
  const isLive = useAppStore((s) => s.daemonMode === "live")
  const { data: chats } = useQuery(sessionsQueryOptions())
  useFinishedTabs()

  React.useEffect(() => {
    if (chats) setChatList(chats)
  }, [chats])

  // Effects of the parents, which listen to the engine, have not run yet. The
  // answer comes later than they do.
  React.useEffect(() => {
    void ipcClient.window.ready().catch(() => {})
  }, [])

  // Chats in the tabs of the last time can be gone by now.
  React.useEffect(() => {
    if (!isLive) return
    const ids = useChatTabs.getState().tabs.flatMap(({ chat }) => chat?.sessionId ?? [])
    void ipcClient.sessions.findGone(ids).then(closeTabsOf, () => {})
  }, [isLive])

  React.useEffect(() => {
    const stops = [
      ipcClient.window.onCommand((command) => {
        if (command === "new-tab") openNewTab()
        else if (command === "close-tab") closeWhatIsShown()
        else stepTab(command === "next-tab" ? 1 : -1)
      }),
      ipcClient.window.onChatChanged(({ sessionId }) => {
        refreshContextUsage(sessionId)
        void queryClient.invalidateQueries({ queryKey: traceKeys.turns(sessionId) })
        void queryClient.invalidateQueries({ queryKey: ["sessions"] })
      }),
      ipcClient.sidebar.onStateChange(({ archivedChatIds }) => closeTabsOf(archivedChatIds ?? [])),
      ipcClient.settings.onPreferencesChange((preferences) => {
        applyAppearancePreferences(preferences)
        void queryClient.invalidateQueries({ queryKey: ["settings"] })
      }),
    ]
    return () => stops.forEach((stop) => stop())
  }, [queryClient])

  React.useEffect(() => {
    // Before the page: the terminal and the code editor would take the Tab key.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault()
      event.stopPropagation()
      stepTab(event.shiftKey ? -1 : 1)
    }
    // Colors are the same in all windows. The page that changes them does not get this event.
    const onStorage = ({ key, newValue }: StorageEvent) => {
      const { setAccent, setTheme } = useAppStore.getState()
      if (key === "rayu-theme" && /^(dark|light|system)$/.test(newValue ?? "")) {
        setTheme(newValue as "dark" | "light" | "system")
      } else if (key === "rayu-accent" && /^(green|blue)$/.test(newValue ?? "")) {
        setAccent(newValue as "green" | "blue")
      }
    }
    window.addEventListener("keydown", onKeyDown, true)
    window.addEventListener("storage", onStorage)
    return () => {
      window.removeEventListener("keydown", onKeyDown, true)
      window.removeEventListener("storage", onStorage)
    }
  }, [])

  return null
}
