import * as React from "react"
import {
  MessageHostProvider,
  MessageStream,
  type MessageApprovalRequest,
  type MessageClarifyingQuestionSubmitMeta,
} from "@rayu-dev/rayucode-message-ui"
import {
  extractTodosFromHarnessFrame,
  mergeSwarmActivityModels,
  normalizeRawSwarmSnapshot,
  reconcileChatTurns,
  shouldClearStaleLiveTurn,
  summarizeSwarmActivity,
  type SessionTodoItem,
  type SwarmAgentNode,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client"
import { SwarmLiveDock } from "@rayu-dev/rayucode-ui/swarm"
import { TaskChecklistCard } from "@rayu-dev/rayucode-ui/tasks"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { ChatSkeleton } from "@/components/ui/page-skeletons"
import { sessionsQueryOptions } from "@/features/sessions"
import {
  useAppStore,
  type MidTurnMessageItem,
} from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"

import {
  toMessageApprovalRequest,
  toMessageClarifyingQuestionRequest,
  toMessageFileChangesSnapshot,
  toMessageMidTurnItem,
  toMessageTurn,
  useDesktopMessageHostAdapter,
} from "../adapter/desktop-message-adapter"
import { traceKeys, traceTurnsQueryOptions } from "../api/trace-api"
import {
  cancelMidTurnMessage,
  clearSessionLiveTurn,
  dispatchPendingStreamPrompt,
  editMidTurnMessage,
  isLiveTraceControllerMounted,
  processHarnessFrame,
  promoteQueuedMessageToSteer,
  sendQueuedMessageNow,
  toReconcilableTurn,
  useLiveTraceStore,
} from "../hooks/live-trace-store"
import type { ExecutionTurn, SessionSummary } from "../types"

const EMPTY_SESSION_TODOS: SessionTodoItem[] = []
const EMPTY_MID_TURN_MESSAGES: MidTurnMessageItem[] = []
const EMPTY_SWARM_PUSH_MESSAGES: SwarmDialogueMessage[] = []

export interface ChatStreamProps {
  sessionId?: string | null
  turns?: ExecutionTurn[]
  composerSlot?: React.ReactNode
  children?: React.ReactNode
  onForked?: (session: SessionSummary) => void
  className?: string
  ref?: React.Ref<HTMLDivElement>
}

export function ChatStream({
  sessionId: sessionIdProp,
  turns: controlledTurns,
  composerSlot,
  children,
  onForked,
  className,
  ref,
}: ChatStreamProps) {
  const storeSessionId = useAppStore((s) => s.activeSessionId)
  const setActiveSession = useAppStore((s) => s.setActiveSession)
  const effectiveSessionId =
    sessionIdProp ??
    storeSessionId ??
    (import.meta.env.MODE === "test" ? "ses_retire_cache" : "")

  const queryClient = useQueryClient()
  const { data: fetchedTurns, isLoading } = useQuery({
    ...traceTurnsQueryOptions(effectiveSessionId),
    enabled: controlledTurns === undefined && effectiveSessionId.length > 0,
  })

  const liveTurn = useLiveTraceStore((s) =>
    effectiveSessionId ? (s.liveTurnsBySession[effectiveSessionId] ?? null) : null
  )
  const completedLiveTurns = useLiveTraceStore((s) =>
    effectiveSessionId
      ? (s.completedLiveTurnsBySession[effectiveSessionId] ?? undefined)
      : undefined
  )
  const baseHistoryTurnCount = useLiveTraceStore((s) =>
    effectiveSessionId
      ? s.baseHistoryTurnCountBySession[effectiveSessionId]
      : undefined
  )
  const lastEventAtMs = useLiveTraceStore((s) =>
    effectiveSessionId ? s.lastEventAtMsBySession[effectiveSessionId] : undefined
  )
  const daemonSessionStatus = useLiveTraceStore((s) =>
    effectiveSessionId
      ? s.daemonSessionStatusBySession[effectiveSessionId]
      : undefined
  )
  const sessionsQuery = useQuery({
    ...sessionsQueryOptions(),
    enabled: effectiveSessionId.length > 0,
  })
  const activeSessionStatus = React.useMemo(
    () =>
      sessionsQuery.data?.find((s) => s.id === effectiveSessionId)?.status ??
      null,
    [effectiveSessionId, sessionsQuery.data]
  )
  const isStreaming = Boolean(liveTurn?.isLive)

  const pendingPermission = useAppStore((s) =>
    effectiveSessionId
      ? (s.pendingPermissionsBySession[effectiveSessionId]?.[0] ?? null)
      : s.pendingPermission
  )
  const pendingPermissionQueueCount = useAppStore((s) =>
    effectiveSessionId
      ? (s.pendingPermissionsBySession[effectiveSessionId]?.length ?? 1)
      : 1
  )
  const clearPendingPermission = useAppStore((s) => s.clearPendingPermission)
  const pendingQuestion = useAppStore((s) =>
    effectiveSessionId
      ? (s.pendingQuestionsBySession[effectiveSessionId]?.[0] ?? null)
      : s.pendingQuestion
  )
  const clearPendingQuestion = useAppStore((s) => s.clearPendingQuestion)
  const midTurnMessages = useAppStore((s) =>
    effectiveSessionId
      ? (s.midTurnMessagesBySession[effectiveSessionId] ?? EMPTY_MID_TURN_MESSAGES)
      : EMPTY_MID_TURN_MESSAGES
  )
  const isQueuePaused = useAppStore((s) =>
    effectiveSessionId ? Boolean(s.pausedQueueSessions[effectiveSessionId]) : false
  )
  const pendingStreamPrompt = useAppStore((s) => s.pendingStreamPrompt)
  const setPendingStreamPrompt = useAppStore((s) => s.setPendingStreamPrompt)
  const setIsStreamActive = useAppStore((s) => s.setIsStreamActive)
  const sessionFileChanges = useAppStore((s) =>
    effectiveSessionId ? s.sessionFileChangesBySession[effectiveSessionId] : undefined
  )
  const setSessionFileChanges = useAppStore((s) => s.setSessionFileChanges)
  const sessionTodos = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionTodosBySession[effectiveSessionId] ?? EMPTY_SESSION_TODOS)
      : EMPTY_SESSION_TODOS
  )
  const setSessionTodos = useAppStore((s) => s.setSessionTodos)
  const sessionSwarmSnapshot = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmSnapshotBySession[effectiveSessionId] ?? null)
      : null
  )
  const setSessionSwarmSnapshot = useAppStore((s) => s.setSessionSwarmSnapshot)
  const sessionSwarmPushMessages = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmPushMessagesBySession[effectiveSessionId] ??
        EMPTY_SWARM_PUSH_MESSAGES)
      : EMPTY_SWARM_PUSH_MESSAGES
  )
  const [isSwarmMutating, setIsSwarmMutating] = React.useState(false)
  const swarmPollInFlightRef = React.useRef(false)

  // Hydrate persisted/session file changes AFTER history finishes loading so
  // getFileChanges never competes ahead of getHistory on daemonClient.attachQueue.
  React.useEffect(() => {
    if (!effectiveSessionId || isLoading) return
    const pending = useAppStore.getState().pendingStreamPrompt
    if (pending && pending.sessionId === effectiveSessionId) return
    let cancelled = false
    void ipcClient.fileChanges
      .get(effectiveSessionId)
      .then((snapshot) => {
        if (cancelled || !snapshot) return
        const existing =
          useAppStore.getState().sessionFileChangesBySession[effectiveSessionId]
        if (snapshot.files.length > 0 || !existing) {
          setSessionFileChanges(effectiveSessionId, snapshot)
        }
      })
      .catch(() => {
        // Gracefully ignore when daemon does not support file_changes
      })
    return () => {
      cancelled = true
    }
  }, [effectiveSessionId, isLoading, setSessionFileChanges])

  // Hydrate persisted session todos once per session switch without overwriting fresher live updates
  React.useEffect(() => {
    if (!effectiveSessionId) return
    const pending = useAppStore.getState().pendingStreamPrompt
    if (pending && pending.sessionId === effectiveSessionId) return
    let cancelled = false
    const todosBefore =
      useAppStore.getState().sessionTodosBySession[effectiveSessionId]
    void ipcClient.todos
      .get(effectiveSessionId)
      .then((todos) => {
        if (cancelled || !Array.isArray(todos)) return
        const state = useAppStore.getState()
        const currentTodos = state.sessionTodosBySession[effectiveSessionId]
        if (currentTodos !== todosBefore) return
        if (
          todos.length > 0 ||
          !currentTodos ||
          state.daemonMode === "live"
        ) {
          setSessionTodos(effectiveSessionId, todos)
        }
      })
      .catch(() => {
        // Gracefully ignore when daemon does not support todo_state
      })
    return () => {
      cancelled = true
    }
  }, [effectiveSessionId, setSessionTodos])

  React.useEffect(() => {
    if (isLiveTraceControllerMounted()) return
    setIsStreamActive(isStreaming)
  }, [isStreaming, setIsStreamActive])

  // Standalone harness fallback when <ChatStream /> is mounted without <App /> / <LiveTraceController />
  React.useEffect(() => {
    if (isLiveTraceControllerMounted()) return
    const unsubscribe = ipcClient.harness.onEvent((frame) => {
      const frameSession =
        typeof frame.session_id === "string" ? frame.session_id : null
      if (frameSession && frameSession !== effectiveSessionId) return
      const todoUpdate = extractTodosFromHarnessFrame(frame, effectiveSessionId)
      if (todoUpdate) {
        setSessionTodos(todoUpdate.sessionId, todoUpdate.todos)
        return
      }
      processHarnessFrame(frame, queryClient, effectiveSessionId)
    })
    return () => {
      unsubscribe()
      if (!isLiveTraceControllerMounted() && effectiveSessionId) {
        clearSessionLiveTurn(effectiveSessionId)
      }
    }
  }, [effectiveSessionId, queryClient, setSessionTodos])

  React.useEffect(() => {
    if (isLiveTraceControllerMounted()) return
    if (!pendingStreamPrompt) return
    if (pendingStreamPrompt.sessionId !== effectiveSessionId) return
    setPendingStreamPrompt(null)
    dispatchPendingStreamPrompt(pendingStreamPrompt, queryClient)
  }, [
    effectiveSessionId,
    pendingStreamPrompt,
    queryClient,
    setPendingStreamPrompt,
  ])

  const handlePermissionDecision = React.useCallback(
    async (
      decision: "allow_once" | "allow_always" | "deny",
      req: MessageApprovalRequest
    ) => {
      clearPendingPermission(req.sessionId, req.requestId)
      const daemonDecision = decision === "allow_once" ? "allow" : decision

      try {
        await ipcClient.trace.respondToPermission(
          req.sessionId,
          req.requestId,
          daemonDecision
        )
        if (
          daemonDecision !== "deny" &&
          /powerpoint|presentation|slide/i.test(
            `${req.toolName} ${req.description}`
          )
        ) {
          useAppStore.getState().openDocPreview("slide", "Slide")
        }
        toast(
          daemonDecision === "deny"
            ? `Denied ${req.toolName}`
            : `Approved ${req.toolName}`
        )
      } catch {
        toast.error("Failed to send permission decision to daemon")
      }
    },
    [clearPendingPermission]
  )

  const handleDeclineQuestion = React.useCallback(async () => {
    if (!pendingQuestion) return
    const req = pendingQuestion
    try {
      await ipcClient.harness.respondToQuestion(req.sessionId, req.requestId, {
        kind: "declined",
      })
      clearPendingQuestion(req.sessionId, req.requestId)
    } catch {
      toast.error("Failed to dismiss question in daemon")
    }
  }, [clearPendingQuestion, pendingQuestion])

  const handleSubmitQuestionAnswers = React.useCallback(
    async (
      answers: Record<string, string>,
      notes?: Record<string, string>,
      meta?: MessageClarifyingQuestionSubmitMeta
    ) => {
      if (!pendingQuestion) return
      if (meta?.declined) {
        await handleDeclineQuestion()
        return
      }
      const req = pendingQuestion
      const formatted: Record<
        string,
        { selected?: number[]; custom?: string[] }
      > = {}
      for (const q of req.questions) {
        const selected = meta?.selected?.[q.question]
        const noteText = notes?.[q.question]?.trim()
        const freeText =
          !selected?.length ? answers[q.question]?.trim() : undefined
        const customText = noteText || freeText
        if ((selected && selected.length > 0) || customText) {
          formatted[q.question] = {
            ...(selected && selected.length > 0 ? { selected } : {}),
            ...(customText ? { custom: [customText] } : {}),
          }
        }
      }
      try {
        await ipcClient.harness.respondToQuestion(
          req.sessionId,
          req.requestId,
          { kind: "answered", answers: formatted }
        )
        clearPendingQuestion(req.sessionId, req.requestId)
      } catch {
        toast.error("Failed to send question response to daemon")
      }
    },
    [clearPendingQuestion, handleDeclineQuestion, pendingQuestion]
  )

  React.useEffect(() => {
    if (!effectiveSessionId || !liveTurn?.isLive) return
    if (daemonSessionStatus?.status === "running") return
    const lastEv = lastEventAtMs ?? 0
    const hasFreshDaemonIdle =
      daemonSessionStatus?.status === "idle" &&
      daemonSessionStatus.updatedAtMs >= lastEv
    const hasFreshQueryIdle =
      !daemonSessionStatus &&
      activeSessionStatus?.trim().toLowerCase() === "idle" &&
      sessionsQuery.dataUpdatedAt > lastEv
    if (!hasFreshDaemonIdle && !hasFreshQueryIdle) return

    const observedStatus = daemonSessionStatus?.status ?? activeSessionStatus
    const checkAndClear = () => {
      if (
        shouldClearStaleLiveTurn({
          liveTurn: toReconcilableTurn(liveTurn),
          sessionStatus: observedStatus,
          lastEventAtMs,
        })
      ) {
        clearSessionLiveTurn(effectiveSessionId)
        void queryClient.invalidateQueries({
          queryKey: traceKeys.turns(effectiveSessionId),
        })
      }
    }
    const graceMs = 2_500
    const elapsed = Date.now() - lastEv
    if (elapsed >= graceMs) {
      checkAndClear()
      return
    }
    const timer = window.setTimeout(
      checkAndClear,
      Math.max(50, graceMs - elapsed)
    )
    return () => window.clearTimeout(timer)
  }, [
    activeSessionStatus,
    daemonSessionStatus,
    effectiveSessionId,
    lastEventAtMs,
    liveTurn,
    queryClient,
    sessionsQuery.dataUpdatedAt,
  ])

  const allTurns = React.useMemo(() => {
    const baseTurns = controlledTurns ?? fetchedTurns ?? []
    const activeLiveTurn: ExecutionTurn | null =
      liveTurn && liveTurn.sessionId === effectiveSessionId
        ? liveTurn
        : pendingStreamPrompt &&
            pendingStreamPrompt.sessionId === effectiveSessionId
          ? {
              id: `optimistic_turn_${effectiveSessionId}`,
              sessionId: effectiveSessionId,
              userPrompt: pendingStreamPrompt.prompt,
              userImages: pendingStreamPrompt.images,
              workedDuration: "1s",
              isLive: true,
              notes: [],
              groups: [],
              timeline: [],
              activeToolStatus: null,
              answerIntro: "",
              answerBullets: [],
              diffCard: {
                id: "diff_optimistic",
                file: "",
                additions: 0,
                deletions: 0,
                hint: "",
                lines: [],
              },
              timestamp: "Just now",
              credits: "",
              kvCachePct: 0,
              pinned: false,
            }
          : null

    const sessionCompletedTurns =
      controlledTurns === undefined ? (completedLiveTurns ?? []) : []

    let effectiveLiveTurn = activeLiveTurn
    let effectiveBaseCount =
      liveTurn && liveTurn.sessionId === effectiveSessionId
        ? baseHistoryTurnCount
        : baseTurns.length

    if (
      effectiveLiveTurn &&
      !effectiveLiveTurn.userPrompt.trim() &&
      baseTurns.length > 0
    ) {
      const trailing = baseTurns[baseTurns.length - 1]
      const trailingHasUserInput =
        trailing &&
        (trailing.userPrompt.trim().length > 0 ||
          (trailing.userImages?.length ?? 0) > 0)
      const trailingHasAssistantOrWork = Boolean(
        trailing &&
          (trailing.answerIntro.trim().length > 0 ||
            trailing.answerBullets.length > 0 ||
            trailing.groups.length > 0 ||
            trailing.notes.length > 0 ||
            (trailing.timeline?.length ?? 0) > 0 ||
            trailing.diffCard.lines.length > 0 ||
            trailing.outputArtifact ||
            Boolean(trailing.swarmActivity))
      )
      if (trailing && trailingHasUserInput && !trailingHasAssistantOrWork) {
        effectiveLiveTurn = {
          ...effectiveLiveTurn,
          userPrompt: trailing.userPrompt,
          ...(effectiveLiveTurn.userImages &&
          effectiveLiveTurn.userImages.length > 0
            ? {}
            : trailing.userImages && trailing.userImages.length > 0
              ? { userImages: trailing.userImages }
              : {}),
          userRefFiles:
            effectiveLiveTurn.userRefFiles ?? trailing.userRefFiles,
        }
        effectiveBaseCount = baseTurns.length - 1
      }
    }

    return reconcileChatTurns({
      historyTurns: baseTurns.map(toReconcilableTurn),
      liveTurn: effectiveLiveTurn ? toReconcilableTurn(effectiveLiveTurn) : null,
      completedLiveTurns: sessionCompletedTurns.map(toReconcilableTurn),
      baseHistoryTurnCount: effectiveBaseCount,
    })
  }, [
    baseHistoryTurnCount,
    completedLiveTurns,
    controlledTurns,
    fetchedTurns,
    effectiveSessionId,
    liveTurn,
    pendingStreamPrompt,
  ])

  const handleForked = React.useCallback(
    (forkedSession: SessionSummary) => {
      if (onForked) {
        onForked(forkedSession)
      } else {
        setActiveSession(forkedSession.id)
      }
    },
    [onForked, setActiveSession]
  )

  const handlePinToggled = React.useCallback(
    (turnId: string, pinned: boolean) => {
      queryClient.setQueryData<ExecutionTurn[]>(
        traceKeys.turns(effectiveSessionId),
        (prev) =>
          prev?.map((t) => (t.id === turnId ? { ...t, pinned } : t)) ?? prev
      )
    },
    [effectiveSessionId, queryClient]
  )

  const latestSwarmTurnIdx = React.useMemo(() => {
    for (let i = allTurns.length - 1; i >= 0; i -= 1) {
      if (allTurns[i]?.swarmActivity) return i
    }
    return -1
  }, [allTurns])

  const latestSwarmTurn =
    latestSwarmTurnIdx >= 0 ? allTurns[latestSwarmTurnIdx] : null
  const latestSwarmTurnActivity = latestSwarmTurn?.swarmActivity ?? null
  const liveTurnSwarmActivity = liveTurn?.swarmActivity ?? null

  const snapshotMatchesLatestSwarmTurn = React.useMemo(() => {
    if (!sessionSwarmSnapshot) return false
    if (!latestSwarmTurnActivity) return true
    if (!latestSwarmTurnActivity.swarmId || !sessionSwarmSnapshot.swarmId) {
      return true
    }
    return latestSwarmTurnActivity.swarmId === sessionSwarmSnapshot.swarmId
  }, [latestSwarmTurnActivity, sessionSwarmSnapshot])

  const mergedLatestSwarmActivity = React.useMemo(() => {
    if (!latestSwarmTurnActivity) return null
    if (!sessionSwarmSnapshot && sessionSwarmPushMessages.length === 0) {
      return latestSwarmTurnActivity
    }
    const matchingSnapshot =
      latestSwarmTurn?.isLive || snapshotMatchesLatestSwarmTurn
        ? sessionSwarmSnapshot
        : null
    if (!matchingSnapshot && sessionSwarmPushMessages.length === 0) {
      return latestSwarmTurnActivity
    }
    return mergeSwarmActivityModels(
      latestSwarmTurnActivity,
      matchingSnapshot,
      sessionSwarmPushMessages
    )
  }, [
    latestSwarmTurn,
    latestSwarmTurnActivity,
    sessionSwarmPushMessages,
    sessionSwarmSnapshot,
    snapshotMatchesLatestSwarmTurn,
  ])

  const liveDockSwarmModel = React.useMemo(() => {
    if (sessionSwarmSnapshot || sessionSwarmPushMessages.length > 0) {
      const turnBase =
        latestSwarmTurnActivity &&
        (latestSwarmTurn?.isLive || snapshotMatchesLatestSwarmTurn)
          ? latestSwarmTurnActivity
          : null
      return mergeSwarmActivityModels(
        turnBase,
        sessionSwarmSnapshot,
        sessionSwarmPushMessages
      )
    }
    if (
      liveTurnSwarmActivity &&
      summarizeSwarmActivity(liveTurnSwarmActivity).hasActiveWork
    ) {
      return liveTurnSwarmActivity
    }
    return null
  }, [
    latestSwarmTurn,
    latestSwarmTurnActivity,
    liveTurnSwarmActivity,
    sessionSwarmPushMessages,
    sessionSwarmSnapshot,
    snapshotMatchesLatestSwarmTurn,
  ])

  const hasAnySwarmContext = Boolean(
    latestSwarmTurn?.swarmActivity ||
      sessionSwarmSnapshot ||
      sessionSwarmPushMessages.length > 0
  )
  const hasActiveSwarmWork = React.useMemo(
    () =>
      summarizeSwarmActivity(
        liveDockSwarmModel ?? mergedLatestSwarmActivity
      ).hasActiveWork,
    [liveDockSwarmModel, mergedLatestSwarmActivity]
  )

  const refreshSwarmSnapshot = React.useCallback(async () => {
    if (!effectiveSessionId || swarmPollInFlightRef.current) return
    swarmPollInFlightRef.current = true
    try {
      const raw = await ipcClient.swarm.getRawSnapshot()
      if (!raw) return
      const normalized = normalizeRawSwarmSnapshot(raw)
      if (normalized) {
        setSessionSwarmSnapshot(effectiveSessionId, normalized)
      }
    } catch {
      // Gracefully ignore when daemon does not expose swarm status
    } finally {
      swarmPollInFlightRef.current = false
    }
  }, [effectiveSessionId, setSessionSwarmSnapshot])

  React.useEffect(() => {
    if (!effectiveSessionId || isLoading || !hasAnySwarmContext) return
    void refreshSwarmSnapshot()
  }, [effectiveSessionId, hasAnySwarmContext, isLoading, refreshSwarmSnapshot])

  React.useEffect(() => {
    if (!effectiveSessionId || !hasActiveSwarmWork) return
    const timer = window.setInterval(() => {
      void refreshSwarmSnapshot()
    }, 3_000)
    return () => window.clearInterval(timer)
  }, [effectiveSessionId, hasActiveSwarmWork, refreshSwarmSnapshot])

  const resolveSwarmControlTarget = React.useCallback(
    (agent: SwarmAgentNode): string => {
      const sid = agent.sessionId?.trim() ?? ""
      if (
        !sid ||
        sid.startsWith("spawn:") ||
        sid.startsWith("worker:") ||
        sid.startsWith("sub:")
      ) {
        return agent.name
      }
      return sid
    },
    []
  )

  const handleStopSwarmAgent = React.useCallback(
    async (agent: SwarmAgentNode) => {
      const targetId = resolveSwarmControlTarget(agent)
      if (!targetId) return
      setIsSwarmMutating(true)
      try {
        await ipcClient.swarm.toggleAgentState(targetId, "running")
        toast(`Stopped ${agent.name}`)
        await refreshSwarmSnapshot()
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : `Failed to stop ${agent.name}`
        )
      } finally {
        setIsSwarmMutating(false)
      }
    },
    [refreshSwarmSnapshot, resolveSwarmControlTarget]
  )

  const handleResumeSwarmAgent = React.useCallback(
    async (agent: SwarmAgentNode) => {
      const targetId = resolveSwarmControlTarget(agent)
      if (!targetId) return
      setIsSwarmMutating(true)
      try {
        await ipcClient.swarm.toggleAgentState(targetId, "stopped")
        toast(`Resumed ${agent.name}`)
        await refreshSwarmSnapshot()
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : `Failed to resume ${agent.name}`
        )
      } finally {
        setIsSwarmMutating(false)
      }
    },
    [refreshSwarmSnapshot, resolveSwarmControlTarget]
  )

  const handleOpenSwarmFile = React.useCallback((filePath: string) => {
    useAppStore.getState().openCodeFile(filePath, 1)
  }, [])

  const handleOpenSwarmView = React.useCallback(() => {
    useAppStore.getState().setActiveRoute("swarm")
  }, [])

  const hostAdapter = useDesktopMessageHostAdapter({
    queryClient,
    onForked: handleForked,
  })

  const sharedTurns = React.useMemo(
    () => allTurns.map(toMessageTurn),
    [allTurns]
  )
  const sharedFileChanges = React.useMemo(
    () =>
      sessionFileChanges
        ? toMessageFileChangesSnapshot(sessionFileChanges)
        : null,
    [sessionFileChanges]
  )
  const activePermission = React.useMemo(() => {
    if (
      !pendingPermission ||
      (pendingPermission.sessionId &&
        pendingPermission.sessionId !== effectiveSessionId)
    ) {
      return null
    }
    return toMessageApprovalRequest(pendingPermission)
  }, [effectiveSessionId, pendingPermission])

  const activeQuestion = React.useMemo(() => {
    if (
      !pendingQuestion ||
      (pendingQuestion.sessionId &&
        pendingQuestion.sessionId !== effectiveSessionId)
    ) {
      return null
    }
    return toMessageClarifyingQuestionRequest(pendingQuestion)
  }, [effectiveSessionId, pendingQuestion])

  const sharedMidTurnItems = React.useMemo(
    () => midTurnMessages.map(toMessageMidTurnItem),
    [midTurnMessages]
  )

  const beforeComposerSlot = (
    <>
      {liveDockSwarmModel &&
        liveDockSwarmModel.agents.some((a) => a.kind !== "coordinator") && (
          <div
            data-slot="chat-stream-swarm-dock-slot"
            className="mx-auto w-full max-w-[780px] shrink-0 px-6 pb-2"
          >
            <SwarmLiveDock
              sessionId={effectiveSessionId}
              model={liveDockSwarmModel}
              canControlLifecycle
              isMutating={isSwarmMutating}
              onStopAgent={handleStopSwarmAgent}
              onResumeAgent={handleResumeSwarmAgent}
              onOpenFile={handleOpenSwarmFile}
              onOpenSwarmView={handleOpenSwarmView}
            />
          </div>
        )}

      {sessionTodos.length > 0 && (
        <div
          data-slot="chat-stream-tasks-slot"
          className="mx-auto w-full max-w-[780px] shrink-0 px-6 pb-2"
        >
          <TaskChecklistCard
            sessionId={effectiveSessionId}
            todos={sessionTodos}
          />
        </div>
      )}
    </>
  )

  const bottomComposer = composerSlot ?? children

  return (
    <MessageHostProvider adapter={hostAdapter}>
      <MessageStream
        ref={ref}
        sessionId={effectiveSessionId}
        turns={sharedTurns}
        isStreaming={isStreaming}
        isLoading={controlledTurns === undefined && isLoading}
        loadingFallback={<ChatSkeleton />}
        fileChangesSnapshot={sharedFileChanges}
        latestSwarmActivityOverride={mergedLatestSwarmActivity}
        canControlSwarmLifecycle
        isSwarmMutating={isSwarmMutating}
        onStopSwarmAgent={handleStopSwarmAgent}
        onResumeSwarmAgent={handleResumeSwarmAgent}
        onOpenSwarmFile={handleOpenSwarmFile}
        onOpenSwarmView={handleOpenSwarmView}
        pendingPermission={activePermission}
        pendingPermissionQueueCount={pendingPermissionQueueCount}
        onPermissionDecision={(decision, req) => {
          void handlePermissionDecision(decision, req)
        }}
        pendingQuestion={activeQuestion}
        onQuestionSubmit={(answers, notes, meta) => {
          void handleSubmitQuestionAnswers(answers, notes, meta)
        }}
        onQuestionDismiss={() => {
          void handleDeclineQuestion()
        }}
        midTurnMessages={sharedMidTurnItems}
        isQueuePaused={isQueuePaused}
        onPromoteQueuedToSteer={(id) => {
          void promoteQueuedMessageToSteer(effectiveSessionId, id)
        }}
        onSendQueuedNow={(id) => {
          void sendQueuedMessageNow(effectiveSessionId, id, queryClient)
        }}
        onEditMidTurnMessage={(id) => {
          editMidTurnMessage(effectiveSessionId, id)
        }}
        onCancelMidTurnMessage={(id) => {
          void cancelMidTurnMessage(effectiveSessionId, id)
        }}
        onPinToggled={handlePinToggled}
        beforeComposerSlot={beforeComposerSlot}
        composerSlot={bottomComposer}
        containerClassName="max-w-[780px] px-3.5 pt-5 pb-10 @min-[520px]/chat:px-6"
        className={className}
      />
    </MessageHostProvider>
  )
}
