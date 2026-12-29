import * as React from "react"
import {
  ChatTaskChecklist,
  HistoryLoadError,
  MessageHostProvider,
  MessageStream,
  type MessageApprovalRequest,
  type MessageClarifyingQuestionSubmitMeta,
} from "@rayu-dev/rayucode-message-ui"
import {
  reconcileChatTurns,
  shouldClearStaleLiveTurn,
} from "@rayu-dev/rayucode-message-ui/helpers"
import {
  compactSwarmActivityForSync,
  computeSwarmActivityDigest,
  computeSwarmRunKey,
  deriveChatSwarmState,
  readSwarmSnapshot,
  SharedChatSwarmDock,
  swarmTitle,
  type SwarmTabOpenOptions,
} from "@rayu-dev/rayucode-message-ui/swarm"
import {
  summarizeSwarmActivity,
  type SessionTodoItem,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { ChatSkeleton } from "@/components/ui/page-skeletons"
import { sessionsQueryOptions } from "@/features/sessions"
import {
  useAppStore,
  type MidTurnMessageItem,
} from "@/lib/app-store"
import { HistorySupersededError, ipcClient } from "@/lib/ipc-client"

import { namesOfWaitingAgents } from "../../../../electron/shared/agent-permissions.js"
import {
  toMessageApprovalRequest,
  toMessageClarifyingQuestionRequest,
  toMessageFileChangesSnapshot,
  toMessageMidTurnItem,
  toMessageTurn,
  useDesktopMessageHostAdapter,
} from "../adapter/desktop-message-adapter"
import { CHAT_COLUMN_CLASS, makeStartingTurn } from "../starting-turn"
import { answerPermission } from "../api/permission-api"
import { traceTurnsQueryOptions } from "../api/trace-api"
import {
  cancelMidTurnMessage,
  clearSessionLiveTurn,
  dispatchPendingStreamPrompt,
  editMidTurnMessage,
  isLiveTraceControllerMounted,
  processHarnessFrame,
  promoteQueuedMessageToSteer,
  sendAllQueuedMessagesNow,
  sendQueuedMessageNow,
  toReconcilableTurn,
  type ReconcilableExecutionTurn,
  useLiveTraceStore,
} from "../hooks/live-trace-store"
import type { ExecutionTurn, SessionSummary } from "../types"

const EMPTY_SESSION_TODOS: SessionTodoItem[] = []
const EMPTY_MID_TURN_MESSAGES: MidTurnMessageItem[] = []
const EMPTY_SWARM_PUSH_MESSAGES: SwarmDialogueMessage[] = []
const EMPTY_EXECUTION_TURNS: ExecutionTurn[] = []

export interface ChatStreamProps {
  sessionId?: string | null
  turns?: ExecutionTurn[]
  composerSlot?: React.ReactNode
  children?: React.ReactNode
  onForked?: (session: SessionSummary) => void
  className?: string
  ref?: React.Ref<HTMLDivElement>
}

export const ChatStream = React.memo(function ChatStream({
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
  const {
    data: fetchedTurns,
    isLoading,
    isFetching: isFetchingHistory,
    error: historyError,
    refetch: refetchHistory,
  } = useQuery({
    ...traceTurnsQueryOptions(effectiveSessionId),
    enabled: controlledTurns === undefined && effectiveSessionId.length > 0,
  })
  // Switching away and back quickly can cancel this session's own request.
  const isHistorySuperseded = historyError instanceof HistorySupersededError
  React.useEffect(() => {
    if (isHistorySuperseded && !isFetchingHistory) void refetchHistory()
  }, [isFetchingHistory, isHistorySuperseded, refetchHistory])
  const isHistoryMissing =
    controlledTurns === undefined &&
    fetchedTurns === undefined &&
    historyError !== null
  const showHistoryError =
    isHistoryMissing && !isHistorySuperseded && !isFetchingHistory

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
  const activeSession = React.useMemo(
    () => sessionsQuery.data?.find((s) => s.id === effectiveSessionId),
    [effectiveSessionId, sessionsQuery.data]
  )
  const activeSessionStatus = activeSession?.status ?? null
  const chatTitle = activeSession?.title
  const pendingStreamPrompt = useAppStore((s) => s.pendingStreamPrompt)
  const isStreaming = Boolean(
    liveTurn?.isLive ||
      controlledTurns?.at(-1)?.isLive ||
      pendingStreamPrompt?.sessionId === effectiveSessionId
  )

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
  const swarmPollInFlightRef = React.useRef(false)

  // Hydrate persisted/session file changes AFTER history finishes loading so
  // getFileChanges never competes ahead of getHistory on daemonClient.attachQueue.
  React.useEffect(() => {
    if (!effectiveSessionId || isLoading) return
    const pending = useAppStore.getState().pendingStreamPrompt
    if (pending && pending.sessionId === effectiveSessionId) return
    let cancelled = false
    const before = useAppStore.getState().sessionFileChangesBySession[effectiveSessionId]
    void ipcClient.fileChanges
      .get(effectiveSessionId)
      .then((snapshot) => {
        if (cancelled || !snapshot) return
        const existing =
          useAppStore.getState().sessionFileChangesBySession[effectiveSessionId]
        if (existing === before) {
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
      processHarnessFrame(frame, queryClient, effectiveSessionId)
    })
    return () => {
      unsubscribe()
      if (!isLiveTraceControllerMounted() && effectiveSessionId) {
        clearSessionLiveTurn(effectiveSessionId)
      }
    }
  }, [effectiveSessionId, queryClient])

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

  const [submittingPermissionId, setSubmittingPermissionId] = React.useState<
    string | null
  >(null)

  const handlePermissionDecision = React.useCallback(
    async (
      decision: "allow_once" | "allow_always" | "deny",
      req: MessageApprovalRequest
    ) => {
      if (submittingPermissionId === req.requestId) return
      setSubmittingPermissionId(req.requestId)
      const result = await answerPermission(req, decision)
      setSubmittingPermissionId((prev) => (prev === req.requestId ? null : prev))
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      if (result.data === "gone") {
        toast("This question is no longer open.")
        return
      }
      if (
        decision !== "deny" &&
        /powerpoint|presentation|slide/i.test(
          `${req.toolName} ${req.description}`
        )
      ) {
        useAppStore.getState().openDocPreview("slide", "Slide")
      }
      toast(
        decision === "deny"
          ? `Denied ${req.toolName}`
          : decision === "allow_always"
            ? `Allowed ${req.toolName} for this session`
            : `Allowed ${req.toolName} once`
      )
    },
    [submittingPermissionId]
  )

  const handleDeclineQuestion = React.useCallback(async () => {
    if (!pendingQuestion) return
    const req = pendingQuestion
    try {
      const res = await ipcClient.harness.respondToQuestion(
        req.sessionId,
        req.requestId,
        {
          kind: "declined",
        }
      )
      if (res && res.ok === false) {
        throw new Error("Failed to dismiss question in daemon")
      }
      clearPendingQuestion(req.sessionId, req.requestId)
    } catch (err) {
      toast.error(
        err instanceof Error && err.message
          ? err.message
          : "Failed to dismiss question in daemon"
      )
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
        { selected?: number[]; custom?: string[]; notes?: string }
      > = {}
      for (const q of req.questions) {
        const selected = meta?.selected?.[q.question]
        const hasSelected = Boolean(selected && selected.length > 0)
        const noteText = notes?.[q.question]?.trim()
        const freeText = !hasSelected ? answers[q.question]?.trim() : undefined
        if (hasSelected || freeText || noteText) {
          formatted[q.question] = {
            ...(hasSelected ? { selected } : {}),
            ...(freeText ? { custom: [freeText] } : {}),
            ...(noteText ? { notes: noteText } : {}),
          }
        }
      }
      try {
        const res = await ipcClient.harness.respondToQuestion(
          req.sessionId,
          req.requestId,
          { kind: "answered", answers: formatted }
        )
        if (res && res.ok === false) {
          throw new Error("Failed to send question response to daemon")
        }
        clearPendingQuestion(req.sessionId, req.requestId)
      } catch (err) {
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : "Failed to send question response to daemon"
        )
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
        processHarnessFrame(
          { ev: "session_status", session_id: effectiveSessionId, status: "idle" },
          queryClient
        )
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

  const baseTurns =
    controlledTurns ?? fetchedTurns ?? EMPTY_EXECUTION_TURNS
  const sessionCompletedTurns =
    controlledTurns === undefined
      ? (completedLiveTurns ?? EMPTY_EXECUTION_TURNS)
      : EMPTY_EXECUTION_TURNS
  const reconcilableBaseTurns = React.useMemo(
    () => baseTurns.map(toReconcilableTurn),
    [baseTurns]
  )
  const reconcilableCompletedTurns = React.useMemo(
    () => sessionCompletedTurns.map(toReconcilableTurn),
    [sessionCompletedTurns]
  )

  const allTurns = React.useMemo(() => {
    const activeLiveTurn: ExecutionTurn | null =
      liveTurn && liveTurn.sessionId === effectiveSessionId
        ? liveTurn
        : pendingStreamPrompt &&
            pendingStreamPrompt.sessionId === effectiveSessionId
          ? makeStartingTurn(pendingStreamPrompt)
          : null

    let effectiveLiveTurn = activeLiveTurn
    const completedNextSlot = sessionCompletedTurns.reduce((count, turn) => {
      const slot = turn.baseHistoryTurnCount
      return Math.max(count, typeof slot === "number" ? slot + 1 : 0)
    }, sessionCompletedTurns.length)
    let effectiveBaseCount =
      liveTurn &&
      liveTurn.sessionId === effectiveSessionId &&
      typeof baseHistoryTurnCount === "number"
        ? baseHistoryTurnCount
        : Math.max(baseTurns.length, completedNextSlot)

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
            Boolean(trailing.swarmActivity) ||
            Boolean(trailing.turnNotice))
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
      historyTurns: reconcilableBaseTurns,
      liveTurn: effectiveLiveTurn
        ? toReconcilableTurn(effectiveLiveTurn)
        : null,
      completedLiveTurns: reconcilableCompletedTurns,
      baseHistoryTurnCount: effectiveBaseCount,
    })
  }, [
    baseHistoryTurnCount,
    baseTurns,
    effectiveSessionId,
    liveTurn,
    pendingStreamPrompt,
    reconcilableBaseTurns,
    reconcilableCompletedTurns,
    sessionCompletedTurns,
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

  const {
    mergedLatestSwarmActivity,
    liveDockSwarmModel,
    hasAnySwarmContext,
    hasActiveSwarmWork,
  } = React.useMemo(
    () =>
      deriveChatSwarmState({
        turns: allTurns,
        sessionSnapshot: sessionSwarmSnapshot,
        pushMessages: sessionSwarmPushMessages,
      }),
    [allTurns, sessionSwarmPushMessages, sessionSwarmSnapshot]
  )

  const refreshSwarmSnapshot = React.useCallback(async () => {
    if (!effectiveSessionId || swarmPollInFlightRef.current) return
    swarmPollInFlightRef.current = true
    try {
      const raw = await ipcClient.swarm.getRawSnapshot()
      if (!raw) return
      const normalized = readSwarmSnapshot(raw, effectiveSessionId)
      setSessionSwarmSnapshot(effectiveSessionId, normalized, "poll")
    } catch {
      // Gracefully ignore when daemon does not expose swarm status
    } finally {
      swarmPollInFlightRef.current = false
    }
  }, [effectiveSessionId, setSessionSwarmSnapshot])

  const swarmTabOpen = useAppStore((s) => s.swarmTab.open)

  React.useEffect(() => {
    if (!effectiveSessionId || isLoading || !hasAnySwarmContext) return
    if (swarmTabOpen) return
    void refreshSwarmSnapshot()
  }, [
    effectiveSessionId,
    hasAnySwarmContext,
    isLoading,
    refreshSwarmSnapshot,
    swarmTabOpen,
  ])

  React.useEffect(() => {
    // When the dedicated Swarm tab is open, `useSwarm()` owns polling.
    if (!effectiveSessionId || !hasActiveSwarmWork || swarmTabOpen) return
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      void refreshSwarmSnapshot()
    }, 4_000)
    return () => window.clearInterval(timer)
  }, [
    effectiveSessionId,
    hasActiveSwarmWork,
    refreshSwarmSnapshot,
    swarmTabOpen,
  ])

  const openSwarmTabContextRef = React.useRef({
    chatTitle,
    effectiveSessionId,
    liveDockSwarmModel,
    mergedLatestSwarmActivity,
  })
  React.useLayoutEffect(() => {
    openSwarmTabContextRef.current = {
      chatTitle,
      effectiveSessionId,
      liveDockSwarmModel,
      mergedLatestSwarmActivity,
    }
  })
  const handleOpenSwarmTab = React.useCallback(
    (options?: SwarmTabOpenOptions) => {
      const store = useAppStore.getState()
      const {
        chatTitle: latestChatTitle,
        effectiveSessionId: latestSessionId,
        liveDockSwarmModel: latestLiveDockSwarmModel,
        mergedLatestSwarmActivity: latestMergedSwarmActivity,
      } = openSwarmTabContextRef.current
      const activeModel =
        options?.activity ??
        latestLiveDockSwarmModel ??
        latestMergedSwarmActivity
      const runKey = computeSwarmRunKey(activeModel, latestSessionId)
      store.openSwarmTab({
        swarmId: options?.swarmId ?? activeModel?.swarmId,
        sessionId: options?.sessionId ?? latestSessionId,
        focusAgentId: options?.focusAgentId,
        label: swarmTitle(activeModel?.label, latestChatTitle),
        runKey,
        activity: activeModel ? compactSwarmActivityForSync(activeModel) : null,
      })
    },
    []
  )

  // Auto-open, only for users who switched it on in the Swarm view: when subagents or
  // swarm workers start working, open the Swarm tab once per run, unless the user
  // has already closed it for this run.
  const autoOpenSwarmTab = useAppStore((s) => s.autoOpenSwarmTab)
  const dismissedSwarmRunKey = useAppStore((s) => s.dismissedSwarmRunKey)
  const lastAutoOpenedRunRef = React.useRef<string | null>(null)
  const lastSyncedSwarmDigestRef = React.useRef<string>("")
  const activeRunKey = React.useMemo(
    () =>
      hasActiveSwarmWork
        ? computeSwarmRunKey(
            liveDockSwarmModel ?? mergedLatestSwarmActivity,
            effectiveSessionId
          )
        : null,
    [
      effectiveSessionId,
      hasActiveSwarmWork,
      liveDockSwarmModel,
      mergedLatestSwarmActivity,
    ]
  )

  React.useEffect(() => {
    if (!activeRunKey) return
    if (!autoOpenSwarmTab) return
    if (dismissedSwarmRunKey === activeRunKey) return
    if (swarmTabOpen || lastAutoOpenedRunRef.current === activeRunKey) return

    lastAutoOpenedRunRef.current = activeRunKey
    const activeModel = liveDockSwarmModel ?? mergedLatestSwarmActivity
    useAppStore.getState().openSwarmTab({
      swarmId: activeModel?.swarmId,
      sessionId: effectiveSessionId,
      label: swarmTitle(activeModel?.label, chatTitle),
      runKey: activeRunKey,
      activity: activeModel ? compactSwarmActivityForSync(activeModel) : null,
    })
  }, [
    activeRunKey,
    autoOpenSwarmTab,
    chatTitle,
    dismissedSwarmRunKey,
    effectiveSessionId,
    liveDockSwarmModel,
    mergedLatestSwarmActivity,
    swarmTabOpen,
  ])

  // Keep open Swarm Tab hydrated with live turn-local subagents & talk messages,
  // gated by semantic digest (ignoring volatile updatedAtMs) + 400ms trailing
  // debounce so 60Hz chat token streaming never causes store/render cascades.
  const liveSwarmActivity = liveDockSwarmModel ?? mergedLatestSwarmActivity
  const openPermissions = useAppStore((s) => s.pendingPermissionsBySession)
  const waitingAgents = React.useMemo(
    () =>
      namesOfWaitingAgents(
        effectiveSessionId,
        liveSwarmActivity?.agents ?? [],
        openPermissions
      ),
    [effectiveSessionId, liveSwarmActivity, openPermissions]
  )
  const latestLiveSwarmActivityRef = React.useRef(liveSwarmActivity)
  React.useEffect(() => {
    latestLiveSwarmActivityRef.current = liveSwarmActivity
  }, [liveSwarmActivity])
  // Only the chat knows which agents could not be started, and what those were
  // told that ended early. The Swarm page needs it too, when it takes this place.
  React.useEffect(
    () => () => {
      const activity = latestLiveSwarmActivityRef.current
      if (!effectiveSessionId || !activity) return
      useAppStore
        .getState()
        .keepSwarmOfChat(
          effectiveSessionId,
          compactSwarmActivityForSync(activity)
        )
    },
    [effectiveSessionId]
  )

  const liveSwarmDigest = React.useMemo(
    () =>
      swarmTabOpen && effectiveSessionId && liveSwarmActivity
        ? `${effectiveSessionId}:${computeSwarmActivityDigest(liveSwarmActivity)}`
        : "",
    [effectiveSessionId, liveSwarmActivity, swarmTabOpen]
  )
  React.useEffect(() => {
    if (!liveSwarmDigest || !effectiveSessionId) {
      if (!swarmTabOpen) {
        lastSyncedSwarmDigestRef.current = ""
      }
      return
    }
    if (lastSyncedSwarmDigestRef.current === liveSwarmDigest) return
    const timer = window.setTimeout(() => {
      const latest = latestLiveSwarmActivityRef.current
      if (!latest) return
      lastSyncedSwarmDigestRef.current = liveSwarmDigest
      useAppStore
        .getState()
        .setSwarmTabTurnActivity(
          effectiveSessionId,
          compactSwarmActivityForSync(latest)
        )
    }, 400)
    return () => window.clearTimeout(timer)
  }, [effectiveSessionId, liveSwarmDigest, swarmTabOpen])

  const hostAdapter = useDesktopMessageHostAdapter({
    queryClient,
    onForked: handleForked,
  })

  const sharedTurns = React.useMemo(
    () => allTurns.map(toMessageTurn),
    [allTurns]
  )

  const retryContextRef = React.useRef<{
    allTurns: ReconcilableExecutionTurn[]
    effectiveSessionId: string
    sessions: SessionSummary[] | undefined
  }>({
    allTurns,
    effectiveSessionId,
    sessions: sessionsQuery.data,
  })
  React.useLayoutEffect(() => {
    retryContextRef.current = {
      allTurns,
      effectiveSessionId,
      sessions: sessionsQuery.data,
    }
  })
  const handleRetryTurn = React.useCallback(
    (turnId: string) => {
      const {
        allTurns: latestTurns,
        effectiveSessionId: latestSessionId,
        sessions,
      } = retryContextRef.current
      if (!latestSessionId) return
      const target = latestTurns.find((t) => t.id === turnId)
      if (!target) return
      const hasPrompt = Boolean(target.userPrompt?.trim())
      const hasImages = Boolean(target.userImages && target.userImages.length > 0)
      if (!hasPrompt && !hasImages) return
      const sessionMeta = (sessions ?? []).find(
        (s) => s.id === latestSessionId
      )
      useAppStore.getState().setPendingStreamPrompt({
        sessionId: latestSessionId,
        prompt: target.userPrompt,
        ...(hasImages ? { images: target.userImages } : {}),
        ...(target.userRefFiles && target.userRefFiles.length > 0
          ? { refFiles: target.userRefFiles }
          : {}),
        ...(sessionMeta?.modelId ? { modelId: sessionMeta.modelId } : {}),
        modelLabel: sessionMeta?.modelLabel || "Auto",
        ...(sessionMeta?.effort ? { effort: sessionMeta.effort } : {}),
        startedAtMs: Date.now(),
      })
    },
    []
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
    return toMessageApprovalRequest(
      pendingPermission,
      sessionSwarmSnapshot?.agents
    )
  }, [effectiveSessionId, pendingPermission, sessionSwarmSnapshot])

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

  const showBottomSwarmDock = Boolean(
    liveDockSwarmModel &&
      (!mergedLatestSwarmActivity ||
        (liveDockSwarmModel.swarmId &&
          mergedLatestSwarmActivity.swarmId &&
          liveDockSwarmModel.swarmId !== mergedLatestSwarmActivity.swarmId) ||
        (summarizeSwarmActivity(liveDockSwarmModel).hasActiveWork &&
          !summarizeSwarmActivity(mergedLatestSwarmActivity).hasActiveWork))
  )

  const beforeComposerSlot = (
    <>
      {showBottomSwarmDock && (
        <SharedChatSwarmDock
          sessionId={effectiveSessionId}
          model={liveDockSwarmModel}
          waitingAgents={waitingAgents}
          onOpenSwarmTab={handleOpenSwarmTab}
          slotName="chat-stream-swarm-dock-slot"
          className="max-w-[780px] px-6"
        />
      )}

      {sessionTodos.length > 0 && (
        <div
          data-slot="chat-stream-tasks-slot"
          className="mx-auto w-full max-w-[780px] shrink-0 px-6 pb-2"
        >
          <ChatTaskChecklist
            sessionId={effectiveSessionId}
            todos={sessionTodos}
            isStreaming={isStreaming}
            waitingForUser={Boolean(activePermission || activeQuestion)}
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
        isLoading={
          (controlledTurns === undefined && isLoading) || isHistoryMissing
        }
        loadingFallback={
          showHistoryError ? (
            <HistoryLoadError onRetry={() => void refetchHistory()} />
          ) : (
            <ChatSkeleton />
          )
        }
        fileChangesSnapshot={sharedFileChanges}
        latestSwarmActivityOverride={mergedLatestSwarmActivity}
        waitingAgents={waitingAgents}
        onOpenSwarmTab={handleOpenSwarmTab}
        pendingPermission={activePermission}
        pendingPermissionQueueCount={pendingPermissionQueueCount}
        isPermissionSubmitting={Boolean(
          activePermission &&
            submittingPermissionId === activePermission.requestId
        )}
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
        queueVariant="bubble"
        onSendAllQueuedNow={() => {
          void sendAllQueuedMessagesNow(effectiveSessionId, queryClient)
        }}
        onEditMidTurnMessage={(id) => {
          editMidTurnMessage(effectiveSessionId, id)
        }}
        onCancelMidTurnMessage={(id) => {
          void cancelMidTurnMessage(effectiveSessionId, id)
        }}
        onRetryTurn={handleRetryTurn}
        beforeComposerSlot={beforeComposerSlot}
        composerSlot={bottomComposer}
        containerClassName={CHAT_COLUMN_CLASS}
        className={className}
      />
    </MessageHostProvider>
  )
})
