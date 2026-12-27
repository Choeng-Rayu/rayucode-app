import * as React from "react"

import { useLiveTraceStore } from "@/features/execution-trace"
import { sessionsQueryOptions } from "@/features/sessions"
import { useAppStore, type AppStoreState } from "@/lib/app-store"
import { activeTabOf } from "@/lib/chat-tabs"
import { setUnseen, useChatTabs } from "@/lib/chat-tabs-store"
import { useQuery } from "@tanstack/react-query"

export type ChatTabState = "working" | "waiting" | "finished"

const WORKING = new Set(["running", "processing", "streaming", "thinking", "spawned", "waiting"])

/** Agents work without a connection of their own. Their main chat hears how they are doing. */
function workingAgents(state: AppStoreState): string {
  return Object.values(state.sessionSwarmSnapshotBySession)
    .flatMap((swarm) => swarm?.agents ?? [])
    .filter((agent) => agent.kind !== "coordinator" && WORKING.has(agent.status))
    .map((agent) => agent.sessionId)
    .join("\n")
}

/** The chats and agents that are working right now. */
export function useWorkingChats(): ReadonlySet<string> {
  const live = useLiveTraceStore((s) => s.liveSessionIds)
  const agents = useAppStore(workingAgents)
  const { data: sessions } = useQuery(sessionsQueryOptions())
  return React.useMemo(
    () =>
      new Set([
        ...Object.keys(live),
        ...agents.split("\n").filter(Boolean),
        ...(sessions ?? [])
          .filter(({ status = "" }) => status === "running" || status === "processing")
          .map(({ id }) => id),
      ]),
    [agents, live, sessions]
  )
}

/** Marks tabs whose chat has finished while the user looked at something else. */
export function useFinishedTabs(): void {
  const working = useWorkingChats()
  const before = React.useRef(working)
  React.useEffect(() => {
    const { activeRoute, activeSessionId } = useAppStore.getState()
    for (const id of before.current) {
      const isShown = activeRoute === "workspace" && activeSessionId === id
      if (!working.has(id) && !isShown) setUnseen(id)
    }
    before.current = working
  }, [working])

  // Coming back from another page shows the chat of the active tab again.
  const isInChat = useAppStore((s) => s.activeRoute === "workspace")
  const shown = useChatTabs((s) => activeTabOf(s).chat?.sessionId)
  React.useEffect(() => {
    if (isInChat && shown) setUnseen(shown, false)
  }, [isInChat, shown])
}

/** What a tab says about its chat. */
export function useChatTabStates(): (sessionId?: string) => ChatTabState | undefined {
  const working = useWorkingChats()
  const permissions = useAppStore((s) => s.pendingPermissionsBySession)
  const questions = useAppStore((s) => s.pendingQuestionsBySession)
  const unseen = useChatTabs((s) => s.unseen)
  return (sessionId = "") =>
    permissions[sessionId]?.length || questions[sessionId]?.length
      ? "waiting"
      : working.has(sessionId)
        ? "working"
        : unseen[sessionId]
          ? "finished"
          : undefined
}
