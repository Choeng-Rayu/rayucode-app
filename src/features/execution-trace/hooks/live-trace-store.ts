import * as React from "react"
import { redactRayuSecretsForDisplay } from "../../../../electron/shared/session-slash-requests.js"
import { nextHistorySlot, reconcileChatTurns } from "@rayu-dev/rayucode-message-ui/helpers"
import {
  compactSwarmActivityForSync,
  finalizeSwarmActivityOnTurnEnd,
  normalizeSwarmPush,
  readSwarmSnapshot,
} from "@rayu-dev/rayucode-message-ui/swarm"
import {
  mergeTurnNotices,
  normalizeTurnNotice,
  showTurnNoticeToast,
  toModelAccessPromptPayload,
} from "@rayu-dev/rayucode-message-ui"
import {
  extractActiveEditorSelectionFromPrompt,
  extractTodosFromHarnessFrame,
  formatActiveProductLabel,
  normalizeActiveProduct,
  normalizeLiveSwarmPushMessage,
} from "@rayu-dev/rayucode-session-core/client"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { create } from "zustand"

import { changesQueryKeys } from "@/features/changes"
import {
  useAppStore,
  type MidTurnMessageItem,
  type MidTurnSendMode,
  type PendingQuestionItem,
  type PendingStreamPrompt,
} from "@/lib/app-store"
import {
  createHarnessStreamTracker,
  extractModelAccessBlockedFromFrame,
  formatDurationSeconds,
  mapHarnessFrameToLiveEvents,
  type HarnessStreamTracker,
} from "@/lib/harness-adapter"
import {
  clearNewlyCreatedEmptySession,
  ipcClient,
  type CloudChatMessage,
  type PromptImageAttachment,
} from "@/lib/ipc-client"
import { createStreamBatcher, type StreamBatcher } from "@/lib/stream-batcher"

import { traceKeys } from "../api/trace-api"
import type { ExecutionTurn, LiveTraceEvent, SessionSummary } from "../types"
import {
  applyTraceEvents,
  EMPTY_DIFF_CARD,
  type StartLiveTurnInput,
} from "./use-live-trace"

const FRAME_BATCH_WINDOW_MS = 16

export type DaemonSessionRuntimeStatus = {
  status: "running" | "idle"
  updatedAtMs: number
}

export type ReconcilableExecutionTurn = ExecutionTurn & {
  answerMarkdown: string
  workGroups: ExecutionTurn["groups"]
}

export function toReconcilableTurn(
  turn: ExecutionTurn
): ReconcilableExecutionTurn {
  const recordedBaseCount =
    typeof turn.baseHistoryTurnCount === "number" &&
    turn.baseHistoryTurnCount >= 0
      ? turn.baseHistoryTurnCount
      : baseHistoryCountByTurnId.get(turn.id)
  return {
    ...turn,
    ...(recordedBaseCount !== undefined
      ? { baseHistoryTurnCount: recordedBaseCount }
      : {}),
    answerMarkdown:
      turn.answerIntro.trim() ||
      (turn.answerBullets.length > 0 ? turn.answerBullets[0]!.body : ""),
    workGroups: turn.groups,
  }
}

function hasRenderableTurnContent(turn: ExecutionTurn): boolean {
  return (
    turn.userPrompt.trim().length > 0 ||
    Boolean(turn.userImages && turn.userImages.length > 0) ||
    Boolean(turn.userRefFiles) ||
    Boolean(turn.compactedNotice) ||
    turn.answerIntro.trim().length > 0 ||
    turn.answerBullets.length > 0 ||
    turn.groups.length > 0 ||
    turn.notes.length > 0 ||
    (turn.timeline?.length ?? 0) > 0 ||
    turn.diffCard.lines.length > 0 ||
    Boolean(turn.outputArtifact) ||
    Boolean(turn.swarmActivity) ||
    Boolean(turn.modelFallbackNotice) ||
    Boolean(turn.turnNotice)
  )
}

function hasAssistantOrWorkContent(turn: ExecutionTurn): boolean {
  return (
    turn.answerIntro.trim().length > 0 ||
    turn.answerBullets.length > 0 ||
    turn.groups.length > 0 ||
    turn.notes.length > 0 ||
    (turn.timeline?.length ?? 0) > 0 ||
    turn.diffCard.lines.length > 0 ||
    Boolean(turn.outputArtifact) ||
    Boolean(turn.swarmActivity) ||
    Boolean(turn.modelFallbackNotice) ||
    Boolean(turn.turnNotice)
  )
}

function patchCachedSessionStatus(
  queryClient: QueryClient | null,
  sessionId: string,
  status: "running" | "idle"
): void {
  if (!queryClient || !sessionId) return
  queryClient.setQueriesData<SessionSummary[]>(
    { queryKey: ["sessions"] },
    (prev) => {
      if (!Array.isArray(prev)) return prev
      let changed = false
      const next = prev.map((item) => {
        if (item.id !== sessionId) return item
        const desiredUpdatedAt = status === "running" ? "Live" : item.updatedAt
        if (item.status === status && item.updatedAt === desiredUpdatedAt) {
          return item
        }
        changed = true
        return {
          ...item,
          status,
          updatedAt: desiredUpdatedAt,
        }
      })
      return changed ? next : prev
    }
  )
}

interface LiveTraceStoreState {
  liveTurnsBySession: Record<string, ExecutionTurn>
  /** Reference-stable set of currently streaming session IDs (changes only on turn start/end). */
  liveSessionIds: Record<string, true>
  completedLiveTurnsBySession: Record<string, ExecutionTurn[]>
  baseHistoryTurnCountBySession: Record<string, number>
  lastEventAtMsBySession: Record<string, number>
  daemonSessionStatusBySession: Record<string, DaemonSessionRuntimeStatus>
}

function deriveLiveSessionIds(
  prev: Record<string, true>,
  turns: Record<string, ExecutionTurn>
): Record<string, true> {
  let count = 0
  let same = true
  for (const [sid, turn] of Object.entries(turns)) {
    if (turn?.isLive) {
      count += 1
      if (!prev[sid]) same = false
    }
  }
  if (same && count === Object.keys(prev).length) {
    return prev
  }
  const next: Record<string, true> = {}
  for (const [sid, turn] of Object.entries(turns)) {
    if (turn?.isLive) next[sid] = true
  }
  return next
}

export const useLiveTraceStore = create<LiveTraceStoreState>(() => ({
  liveTurnsBySession: {},
  liveSessionIds: {},
  completedLiveTurnsBySession: {},
  baseHistoryTurnCountBySession: {},
  lastEventAtMsBySession: {},
  daemonSessionStatusBySession: {},
}))

useLiveTraceStore.subscribe((state) => {
  const next = deriveLiveSessionIds(
    state.liveSessionIds,
    state.liveTurnsBySession
  )
  if (next !== state.liveSessionIds) {
    useLiveTraceStore.setState({ liveSessionIds: next })
  }
})

const trackersBySession = new Map<string, HarnessStreamTracker>()
const batchersBySession = new Map<string, StreamBatcher<LiveTraceEvent>>()
const startedAtBySession = new Map<string, number>()
const abnormalStopBySession = new Map<string, boolean>()
const lastAbnormalCompletedTurnBySession = new Map<
  string,
  { turnId: string; atMs: number }
>()
const lastStandaloneNoticeToastBySession = new Map<
  string,
  { fingerprint: string; atMs: number }
>()
const pendingSoftInterruptsAtDoneBySession = new Map<string, number>()
const awaitingAcceptance = new Map<string, string>()
const pendingLastEventAtMsBySession = new Map<string, number>()
const baseHistoryCountByTurnId = new Map<string, number>()
const sentSteersById = new Map<
  string,
  { sessionId: string; text: string; images?: PromptImageAttachment[] }
>()
const completedTurnIds = new Set<string>()

function clearSessionSentSteers(sessionId: string): void {
  for (const [id, entry] of sentSteersById) {
    if (entry.sessionId === sessionId) {
      sentSteersById.delete(id)
    }
  }
}
let turnSequence = 1
let elapsedTimer: ReturnType<typeof setInterval> | null = null
let controllerMountCount = 0
let activeControllerQueryClient: QueryClient | null = null

export function isLiveTraceControllerMounted(): boolean {
  return controllerMountCount > 0
}

function stopElapsedTimerIfIdle(): void {
  if (!elapsedTimer) return
  clearInterval(elapsedTimer)
  elapsedTimer = null
}

function ensureElapsedTimer(): void {
  // Live elapsed seconds are rendered by the leaf-isolated <LiveElapsedClock />
  // component using immutable `turn.startedAtMs`, avoiding 1s full-turn store clones.
}

function getOrCreateTracker(sessionId: string): HarnessStreamTracker {
  let tracker = trackersBySession.get(sessionId)
  if (!tracker) {
    tracker = createHarnessStreamTracker()
    trackersBySession.set(sessionId, tracker)
  }
  return tracker
}

function prepareTrackerForPrompt(
  sessionId: string,
  startedAtMs: number
): HarnessStreamTracker {
  const tracker = getOrCreateTracker(sessionId)
  tracker.startedAtMs = startedAtMs
  tracker.turnActive = true
  tracker.turnCompleted = false
  tracker.hasStreamedTextInPhase = false
  tracker.batchEpoch = 1
  tracker.phaseHasReads = false
  tracker.phaseHasCommands = false
  tracker.phaseHasSearches = false
  tracker.phaseCommandCount = 0
  tracker.lastCredits = undefined
  tracker.lastCreditsExact = undefined
  tracker.lastKvCachePct = undefined
  tracker.lastKvCacheMissReason = undefined
  tracker.lastModelFallbackKey = undefined
  tracker.lastModelFallbackNotice = undefined
  tracker.toolInputs.clear()
  tracker.swarmToolCalls = []
  return tracker
}

function computeNextBaseHistoryTurnCount(
  queryClient: QueryClient | null,
  sessionId: string
): number {
  const existingTurns =
    queryClient?.getQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId)) ?? []
  const nonLiveCount = existingTurns.filter((t) => !t.isLive).length
  const settled =
    useLiveTraceStore.getState().completedLiveTurnsBySession[sessionId] ?? []
  return nextHistorySlot(nonLiveCount, settled.map(toReconcilableTurn))
}

function flushPendingLastEventAt(sessionId: string): void {
  const pending = pendingLastEventAtMsBySession.get(sessionId)
  if (pending === undefined) return
  pendingLastEventAtMsBySession.delete(sessionId)
  useLiveTraceStore.setState((state) => {
    if (state.lastEventAtMsBySession[sessionId] === pending) return state
    return {
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [sessionId]: pending,
      },
    }
  })
}

function resolveDaemonLiveTurnBase(
  queryClient: QueryClient,
  sessionId: string
): {
  userPrompt: string
  userImages?: PromptImageAttachment[]
  userRefFiles?: string
  baseHistoryTurnCount: number
} {
  const existingTurns =
    queryClient.getQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId)) ?? []
  const nonLiveTurns = existingTurns.filter((t) => !t.isLive)
  const trailing = nonLiveTurns[nonLiveTurns.length - 1]
  if (
    trailing &&
    (trailing.userPrompt.trim().length > 0 ||
      (trailing.userImages?.length ?? 0) > 0) &&
    !hasAssistantOrWorkContent(trailing)
  ) {
    return {
      userPrompt: trailing.userPrompt,
      ...(trailing.userImages && trailing.userImages.length > 0
        ? { userImages: trailing.userImages }
        : {}),
      ...(trailing.userRefFiles ? { userRefFiles: trailing.userRefFiles } : {}),
      baseHistoryTurnCount: Math.max(0, nonLiveTurns.length - 1),
    }
  }
  return {
    userPrompt: "",
    baseHistoryTurnCount: computeNextBaseHistoryTurnCount(
      queryClient,
      sessionId
    ),
  }
}

export function startSessionLiveTurn(input: StartLiveTurnInput & { turnId?: string }): ExecutionTurn {
  const startedAt =
    typeof input.startedAtMs === "number" && input.startedAtMs > 0
      ? input.startedAtMs
      : Date.now()
  startedAtBySession.set(input.sessionId, startedAt)
  abnormalStopBySession.delete(input.sessionId)
  lastAbnormalCompletedTurnBySession.delete(input.sessionId)
  lastStandaloneNoticeToastBySession.delete(input.sessionId)
  const hasImplicitHistoryContext =
    activeControllerQueryClient !== null ||
    (useLiveTraceStore.getState().completedLiveTurnsBySession[input.sessionId]
      ?.length ?? 0) > 0
  const resolvedBaseHistoryTurnCount =
    typeof input.baseHistoryTurnCount === "number" &&
    input.baseHistoryTurnCount >= 0
      ? input.baseHistoryTurnCount
      : hasImplicitHistoryContext
        ? computeNextBaseHistoryTurnCount(
            activeControllerQueryClient,
            input.sessionId
          )
        : undefined
  const elapsedSec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000))
  const turn: ExecutionTurn = {
    id: input.turnId ?? `live_turn_${Date.now()}_${turnSequence++}`,
    sessionId: input.sessionId,
    userRefFiles: input.userRefFiles,
    userPrompt: redactRayuSecretsForDisplay(input.userPrompt),
    userImages: input.userImages,
    ...(resolvedBaseHistoryTurnCount !== undefined
      ? { baseHistoryTurnCount: resolvedBaseHistoryTurnCount }
      : {}),
    workedDuration: formatDurationSeconds(elapsedSec),
    startedAtMs: startedAt,
    isLive: true,
    notes: input.initialNote ? [input.initialNote] : [],
    groups: [],
    timeline: input.initialNote
      ? [{ type: "note", id: "note_0", text: input.initialNote }]
      : [],
    activeToolStatus: input.activeToolStatus ?? null,
    answerIntro: "",
    answerBullets: [],
    diffCard: EMPTY_DIFF_CARD,
    timestamp: "Just now",
    credits: "",
    kvCachePct: 0,
    pinned: false,
  }
  if (resolvedBaseHistoryTurnCount !== undefined) {
    baseHistoryCountByTurnId.set(turn.id, resolvedBaseHistoryTurnCount)
  }
  pendingLastEventAtMsBySession.delete(input.sessionId)
  useLiveTraceStore.setState((state) => {
    const nextBaseCounts = { ...state.baseHistoryTurnCountBySession }
    if (resolvedBaseHistoryTurnCount !== undefined) {
      nextBaseCounts[input.sessionId] = resolvedBaseHistoryTurnCount
    } else {
      delete nextBaseCounts[input.sessionId]
    }
    return {
      liveTurnsBySession: {
        ...state.liveTurnsBySession,
        [input.sessionId]: turn,
      },
      baseHistoryTurnCountBySession: nextBaseCounts,
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [input.sessionId]: startedAt,
      },
      daemonSessionStatusBySession: {
        ...state.daemonSessionStatusBySession,
        [input.sessionId]: { status: "running", updatedAtMs: startedAt },
      },
    }
  })
  patchCachedSessionStatus(
    activeControllerQueryClient,
    input.sessionId,
    "running"
  )
  ensureElapsedTimer()
  return turn
}

export function clearSessionLiveTurn(sessionId: string): void {
  if (!sessionId) return
  awaitingAcceptance.delete(sessionId)
  pendingLastEventAtMsBySession.delete(sessionId)
  const batcher = batchersBySession.get(sessionId)
  if (batcher) {
    batcher.dispose()
    batchersBySession.delete(sessionId)
  }
  startedAtBySession.delete(sessionId)
  abnormalStopBySession.delete(sessionId)
  pendingSoftInterruptsAtDoneBySession.delete(sessionId)
  const tracker = trackersBySession.get(sessionId)
  if (tracker) {
    tracker.turnActive = false
    tracker.toolInputs.clear()
  }
  useLiveTraceStore.setState((state) => {
    const hasLive = sessionId in state.liveTurnsBySession
    const hasBase = sessionId in state.baseHistoryTurnCountBySession
    const hasEvent = sessionId in state.lastEventAtMsBySession
    if (!hasLive && !hasBase && !hasEvent) return state
    const nextLive = { ...state.liveTurnsBySession }
    const nextBase = { ...state.baseHistoryTurnCountBySession }
    const nextLastEvent = { ...state.lastEventAtMsBySession }
    delete nextLive[sessionId]
    delete nextBase[sessionId]
    delete nextLastEvent[sessionId]
    return {
      liveTurnsBySession: nextLive,
      baseHistoryTurnCountBySession: nextBase,
      lastEventAtMsBySession: nextLastEvent,
    }
  })
  stopElapsedTimerIfIdle()
}

export function resetAllLiveTraces(): void {
  for (const batcher of batchersBySession.values()) {
    batcher.dispose()
  }
  batchersBySession.clear()
  trackersBySession.clear()
  startedAtBySession.clear()
  abnormalStopBySession.clear()
  lastAbnormalCompletedTurnBySession.clear()
  lastStandaloneNoticeToastBySession.clear()
  pendingSoftInterruptsAtDoneBySession.clear()
  awaitingAcceptance.clear()
  pendingLastEventAtMsBySession.clear()
  baseHistoryCountByTurnId.clear()
  sentSteersById.clear()
  completedTurnIds.clear()
  if (elapsedTimer) {
    clearInterval(elapsedTimer)
    elapsedTimer = null
  }
  useLiveTraceStore.setState({
    liveTurnsBySession: {},
    completedLiveTurnsBySession: {},
    baseHistoryTurnCountBySession: {},
    lastEventAtMsBySession: {},
    daemonSessionStatusBySession: {},
  })
}

export function settleSessionTurnQueue(
  sessionId: string,
  wasAbnormalStop: boolean,
  queryClient?: QueryClient | null,
  pendingSoftInterrupts = 0
): void {
  if (!sessionId) return
  const store = useAppStore.getState()
  if (wasAbnormalStop || store.pausedQueueSessions[sessionId]) {
    store.demotePendingSteersToQueue(sessionId)
    clearSessionSentSteers(sessionId)
    const remaining = useAppStore.getState().midTurnMessagesBySession[sessionId]
    if (remaining && remaining.some((item) => item.mode === "queue")) {
      store.setQueuePausedForSession(sessionId, true)
    }
    if (pendingSoftInterrupts > 0) {
      void ipcClient.trace.cancelSoftInterrupts(sessionId).catch(() => {})
    }
    return
  }

  if (pendingSoftInterrupts > 0) {
    clearSessionSentSteers(sessionId)
    void ipcClient.trace.cancelSoftInterrupts(sessionId).catch(() => {})
    store.demotePendingSteersToQueue(sessionId)
  } else {
    store.markSteersDelivered(sessionId)
  }
  const next = store.shiftNextQueuedMessage(sessionId)
  if (next) dispatchQueuedMessage(next, queryClient)
}

function dispatchQueuedMessage(next: MidTurnMessageItem, queryClient?: QueryClient | null): void {
  const { sessionId } = next
  const qc = queryClient ?? activeControllerQueryClient
  const nextPrompt: PendingStreamPrompt = {
    sessionId,
    prompt: next.text,
    ...(next.images && next.images.length > 0 ? { images: next.images } : {}),
    ...(next.modelId ? { modelId: next.modelId } : {}),
    modelLabel: next.modelLabel ?? "Default",
    ...(next.effort ? { effort: next.effort } : {}),
    startedAtMs: Date.now(),
  }
  const dispatchNext = () => {
    if (qc) {
      dispatchPendingStreamPrompt(nextPrompt, qc, next)
    } else {
      useAppStore.getState().setPendingStreamPrompt(nextPrompt)
    }
  }
  const queuedMode = next.permissionMode
  if (
    queuedMode === "default" ||
    queuedMode === "acceptEdits" ||
    queuedMode === "plan" ||
    queuedMode === "fullManage" ||
    queuedMode === "orchestrator"
  ) {
    void ipcClient.harness
      .setPermissionMode(sessionId, queuedMode)
      .then((res) => {
        if (!res.ok) {
          toast.error(
            res.error ?? "RayuCode core rejected the queued permission mode"
          )
          restoreQueuedMessage(next)
          return
        }
        dispatchNext()
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Failed to sync queued permission mode"
        )
        restoreQueuedMessage(next)
      })
    return
  }
  dispatchNext()
}

function restoreQueuedMessage(item: MidTurnMessageItem): void {
  const store = useAppStore.getState()
  store.setQueuePausedForSession(item.sessionId, true)
  store.addMidTurnMessage(item.sessionId, item, true)
}

export async function sendMidTurnMessage(
  input: {
    sessionId: string
    mode: MidTurnSendMode
    prompt: string
    images?: PromptImageAttachment[]
    modelId?: string
    modelLabel?: string
    effort?: string
    permissionMode?: string
  },
  queryClient?: QueryClient
): Promise<void> {
  const { sessionId, mode, prompt, images, modelId, modelLabel, effort, permissionMode } =
    input
  if (!sessionId) return
  const store = useAppStore.getState()
  const itemId = `mid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  const item = {
    id: itemId,
    sessionId,
    mode,
    text: prompt,
    createdAtMs: Date.now(),
    ...(images && images.length > 0 ? { images } : {}),
    ...(modelId ? { modelId } : {}),
    ...(modelLabel ? { modelLabel } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {}),
  }

  store.setQueuePausedForSession(sessionId, false)

  if (mode === "queue") {
    store.addMidTurnMessage(sessionId, item)
    return
  }

  store.addMidTurnMessage(sessionId, item)
  sentSteersById.set(itemId, {
    sessionId,
    text: prompt,
    ...(images && images.length > 0 ? { images } : {}),
  })
  try {
    const res = await ipcClient.trace.softInterrupt({
      sessionId,
      prompt,
      clientId: itemId,
      urgent: false,
      images,
    })
    if (res.ok) {
      return
    }
    sentSteersById.delete(itemId)
    // Live steer not supported (e.g., cloud-only stream or offline daemon) or failed -> keep message in Queue
    useAppStore.getState().updateMidTurnMessage(sessionId, itemId, {
      mode: "queue",
    })
    if (res.code === "unsupported") {
      toast("Queued for next turn (live steer requires local daemon)")
    } else {
      toast.error(res.error ?? "Failed to steer turn; moved to queue")
    }
  } catch (err) {
    useAppStore.getState().updateMidTurnMessage(sessionId, itemId, {
      mode: "queue",
    })
    toast.error(
      err instanceof Error
        ? `${err.message}; moved to queue`
        : "Failed to steer turn; moved to queue"
    )
  }
  void queryClient
}

export async function promoteQueuedMessageToSteer(
  sessionId: string,
  itemId: string
): Promise<void> {
  if (!sessionId || !itemId) return
  const store = useAppStore.getState()
  const item = (store.midTurnMessagesBySession[sessionId] ?? []).find(
    (entry) => entry.id === itemId
  )
  if (!item || item.mode === "steer") return

  store.updateMidTurnMessage(sessionId, itemId, { mode: "steer" })
  sentSteersById.set(itemId, {
    sessionId,
    text: item.text,
    ...(item.images && item.images.length > 0 ? { images: item.images } : {}),
  })
  try {
    const res = await ipcClient.trace.softInterrupt({
      sessionId,
      prompt: item.text,
      clientId: itemId,
      urgent: false,
      images: item.images,
    })
    if (!res.ok) {
      sentSteersById.delete(itemId)
      useAppStore.getState().updateMidTurnMessage(sessionId, itemId, {
        mode: "queue",
      })
      toast.error(res.error ?? "Failed to steer message")
    }
  } catch (err) {
    useAppStore.getState().updateMidTurnMessage(sessionId, itemId, {
      mode: "queue",
    })
    toast.error(err instanceof Error ? err.message : "Failed to steer message")
  }
}

export function sendQueuedMessageNow(
  sessionId: string,
  itemId: string,
  queryClient: QueryClient
): void {
  if (!sessionId || !itemId) return
  const store = useAppStore.getState()
  const item = (store.midTurnMessagesBySession[sessionId] ?? []).find(
    (entry) => entry.id === itemId
  )
  if (!item || item.mode !== "queue" || useLiveTraceStore.getState().liveTurnsBySession[sessionId]?.isLive) return
  store.removeMidTurnMessage(sessionId, itemId)
  store.setQueuePausedForSession(sessionId, false)
  dispatchQueuedMessage(item, queryClient)
}

/**
 * Sends everything queued in this session, in order. A running turn receives
 * all of it; when idle, the first message starts a turn and the rest follow.
 */
export async function sendAllQueuedMessagesNow(
  sessionId: string,
  queryClient: QueryClient
): Promise<void> {
  const queued = (
    useAppStore.getState().midTurnMessagesBySession[sessionId] ?? []
  ).filter((entry) => entry.mode === "queue")
  if (queued.length === 0) return
  if (!useLiveTraceStore.getState().liveTurnsBySession[sessionId]?.isLive) {
    sendQueuedMessageNow(sessionId, queued[0]!.id, queryClient)
    return
  }
  for (const item of queued) {
    await promoteQueuedMessageToSteer(sessionId, item.id)
  }
}

export async function cancelMidTurnMessage(
  sessionId: string,
  itemId: string
): Promise<void> {
  if (!sessionId || !itemId) return
  const store = useAppStore.getState()
  const existing = (store.midTurnMessagesBySession[sessionId] ?? []).find(
    (entry) => entry.id === itemId
  )
  store.removeMidTurnMessage(sessionId, itemId)
  sentSteersById.delete(itemId)
  if (existing?.mode === "steer") {
    await ipcClient.trace.cancelSoftInterrupts(sessionId, itemId).catch(() => {})
  }
}

export function editMidTurnMessage(sessionId: string, itemId: string): void {
  if (!sessionId || !itemId) return
  const store = useAppStore.getState()
  const existing = (store.midTurnMessagesBySession[sessionId] ?? []).find(
    (entry) => entry.id === itemId
  )
  if (!existing) return
  store.removeMidTurnMessage(sessionId, itemId)
  sentSteersById.delete(itemId)
  if (existing.mode === "steer") {
    void ipcClient.trace.cancelSoftInterrupts(sessionId, itemId).catch(() => {})
  }
  store.setComposerDraft(sessionId, existing.text)
  store.requestComposerFocus()
}

function refreshPostTurnSwarmState(
  sessionId: string,
  queryClient: QueryClient | null,
  hadTurnSwarmActivity = false,
  finalizedTurnActivity?: ExecutionTurn["swarmActivity"],
  outcome: "completed" | "stopped" | "failed" = "completed"
): void {
  const store = useAppStore.getState()
  // Keep Desktop's dedicated Swarm Tab updated even in Full Tab mode (`mode: "tab"`),
  // where `<ChatStream />` is unmounted and cannot run its debounced sync effect.
  if (store.swarmTab.sessionId === sessionId) {
    const nextTabActivity = finalizedTurnActivity
      ? finalizeSwarmActivityOnTurnEnd(finalizedTurnActivity, outcome)
      : store.swarmTabTurnActivity
        ? finalizeSwarmActivityOnTurnEnd(store.swarmTabTurnActivity, outcome)
        : null
    if (nextTabActivity) {
      store.setSwarmTabTurnActivity(
        sessionId,
        compactSwarmActivityForSync(nextTabActivity)
      )
    }
  }
  const hadSessionSnapshot = Boolean(
    store.sessionSwarmSnapshotBySession[sessionId]
  )
  const shouldRefresh =
    hadTurnSwarmActivity || hadSessionSnapshot || store.swarmTab.open
  if (!shouldRefresh) return
  ipcClient.swarm.invalidateCache?.()
  if (queryClient) {
    void queryClient.invalidateQueries({ queryKey: ["swarm"] })
  }
  if (hadSessionSnapshot || hadTurnSwarmActivity) {
    void ipcClient.swarm
      .getRawSnapshot()
      .then((raw) => {
        if (!raw) return
        const normalized = readSwarmSnapshot(raw, sessionId)
        useAppStore
          .getState()
          .setSessionSwarmSnapshot(sessionId, normalized, "poll")
      })
      .catch(() => {})
  }
}

export function stopActiveSessionTurn(sessionId: string): void {
  if (!sessionId) return
  const store = useAppStore.getState()
  if (store.pendingStreamPrompt?.sessionId === sessionId) {
    store.setPendingStreamPrompt(null)
  }
  store.demotePendingSteersToQueue(sessionId)
  clearSessionSentSteers(sessionId)
  const remaining = useAppStore.getState().midTurnMessagesBySession[sessionId]
  if (remaining && remaining.some((item) => item.mode === "queue")) {
    store.setQueuePausedForSession(sessionId, true)
  }
  const traceState = useLiveTraceStore.getState()
  const existingLive = traceState.liveTurnsBySession[sessionId]
  let baseHistoryCount = traceState.baseHistoryTurnCountBySession[sessionId]
  const tracker = trackersBySession.get(sessionId)
  if (tracker) {
    tracker.turnActive = false
    tracker.turnCompleted = true
    tracker.toolInputs.clear()
    tracker.swarmToolCalls = []
  }

  if (existingLive && hasRenderableTurnContent(existingLive)) {
    const startedAt =
      existingLive.startedAtMs ?? startedAtBySession.get(sessionId);
    const finalWorkedDuration =
      typeof startedAt === "number" && startedAt > 0
        ? formatDurationSeconds(
            Math.max(1, Math.floor((Date.now() - startedAt) / 1000))
          )
        : existingLive.workedDuration
    let stoppedTurn: ExecutionTurn = {
      ...existingLive,
      isLive: false,
      activeToolStatus: null,
      ...(existingLive.swarmActivity
        ? {
            swarmActivity:
              finalizeSwarmActivityOnTurnEnd(
                existingLive.swarmActivity,
                "stopped"
              ) ?? undefined,
          }
        : {}),
      workedDuration: finalWorkedDuration,
    }
    if (
      !stoppedTurn.userPrompt.trim() &&
      activeControllerQueryClient
    ) {
      const resolvedBase = resolveDaemonLiveTurnBase(
        activeControllerQueryClient,
        sessionId
      )
      if (
        resolvedBase.userPrompt.trim().length > 0 ||
        (resolvedBase.userImages?.length ?? 0) > 0
      ) {
        stoppedTurn = {
          ...stoppedTurn,
          userPrompt: resolvedBase.userPrompt,
          ...(stoppedTurn.userImages && stoppedTurn.userImages.length > 0
            ? {}
            : resolvedBase.userImages
              ? { userImages: resolvedBase.userImages }
              : {}),
          userRefFiles: stoppedTurn.userRefFiles ?? resolvedBase.userRefFiles,
        }
        baseHistoryCount = resolvedBase.baseHistoryTurnCount
      }
    }
    if (typeof baseHistoryCount === "number" && baseHistoryCount >= 0) {
      baseHistoryCountByTurnId.set(stoppedTurn.id, baseHistoryCount)
      stoppedTurn = {
        ...stoppedTurn,
        baseHistoryTurnCount: baseHistoryCount,
      }
    }
    if (!completedTurnIds.has(stoppedTurn.id)) {
      completedTurnIds.add(stoppedTurn.id)
      const priorCompleted = (
        useLiveTraceStore.getState().completedLiveTurnsBySession[sessionId] ?? []
      ).filter((t) => t.id !== stoppedTurn.id)
      ipcClient.trace.recordTurn(stoppedTurn)
      useLiveTraceStore.setState((state) => {
        const prevCompleted = state.completedLiveTurnsBySession[sessionId] ?? []
        const nextCompleted = [
          ...prevCompleted.filter((t) => t.id !== stoppedTurn.id),
          stoppedTurn,
        ].slice(-12)
        return {
          completedLiveTurnsBySession: {
            ...state.completedLiveTurnsBySession,
            [sessionId]: nextCompleted,
          },
        }
      })
      if (activeControllerQueryClient) {
        activeControllerQueryClient.setQueryData<ExecutionTurn[]>(
          traceKeys.turns(sessionId),
          (prev) => {
            const history = prev ?? []
            return reconcileChatTurns({
              historyTurns: history.map(toReconcilableTurn),
              completedLiveTurns: priorCompleted.map(toReconcilableTurn),
              liveTurn: toReconcilableTurn(stoppedTurn),
              baseHistoryTurnCount: baseHistoryCount,
            })
          }
        )
      }
    }
  }

  useLiveTraceStore.setState((state) => ({
    daemonSessionStatusBySession: {
      ...state.daemonSessionStatusBySession,
      [sessionId]: { status: "idle", updatedAtMs: Date.now() },
    },
  }))
  patchCachedSessionStatus(activeControllerQueryClient, sessionId, "idle")
  clearSessionLiveTurn(sessionId)
  if (activeControllerQueryClient) {
    void activeControllerQueryClient.invalidateQueries({
      queryKey: ["sessions"],
    })
    void activeControllerQueryClient.invalidateQueries({
      queryKey: traceKeys.turns(sessionId),
    })
  }
  const stoppedSwarmActivity = existingLive?.swarmActivity
    ? finalizeSwarmActivityOnTurnEnd(existingLive.swarmActivity, "stopped") ??
      undefined
    : undefined
  void ipcClient.trace.cancelSoftInterrupts(sessionId).catch(() => {})
  void Promise.resolve(ipcClient.trace.cancel(sessionId))
    .catch(() => {})
    .finally(() => {
      refreshPostTurnSwarmState(
        sessionId,
        activeControllerQueryClient,
        Boolean(existingLive?.swarmActivity),
        stoppedSwarmActivity,
        "stopped"
      )
    })
}

/** The chat shows a finished turn until the history has it. */
function keepFinishedTurn(
  sessionId: string,
  finished: ExecutionTurn,
  queryClient: QueryClient,
  baseHistoryTurnCount: number | undefined
): void {
  completedTurnIds.add(finished.id)
  const priorCompleted = (
    useLiveTraceStore.getState().completedLiveTurnsBySession[
      sessionId
    ] ?? []
  ).filter((t) => t.id !== finished.id)
  ipcClient.trace.recordTurn(finished)
  useLiveTraceStore.setState((state) => {
    const prevCompleted =
      state.completedLiveTurnsBySession[sessionId] ?? []
    const nextCompleted = [
      ...prevCompleted.filter((t) => t.id !== finished.id),
      finished,
    ].slice(-12)
    return {
      completedLiveTurnsBySession: {
        ...state.completedLiveTurnsBySession,
        [sessionId]: nextCompleted,
      },
    }
  })
  queryClient.setQueryData<ExecutionTurn[]>(
    traceKeys.turns(sessionId),
    (prev) => {
      const history = prev ?? []
      return reconcileChatTurns({
        historyTurns: history.map(toReconcilableTurn),
        completedLiveTurns: priorCompleted.map(toReconcilableTurn),
        liveTurn: toReconcilableTurn(finished),
        baseHistoryTurnCount,
      })
    }
  )
}

/**
 * The agent has received a message while it works. In the history, a new turn starts
 * there. So what the agent has said and done before stays above that message.
 */
function startTurnWithReceivedMessage(
  sessionId: string,
  message: Pick<StartLiveTurnInput, "userPrompt" | "userImages">,
  queryClient: QueryClient,
  nowMs: number
): void {
  batchersBySession.get(sessionId)?.flushNow()
  const state = useLiveTraceStore.getState()
  const before = state.liveTurnsBySession[sessionId]
  if (before && (before.userPrompt.trim() || hasAssistantOrWorkContent(before))) {
    const slot = state.baseHistoryTurnCountBySession[sessionId]
    if (slot !== undefined) baseHistoryCountByTurnId.set(before.id, slot)
    keepFinishedTurn(
      sessionId,
      {
        ...before,
        isLive: false,
        activeToolStatus: null,
        connectionPhaseLabel: null,
        workedDuration: formatDurationSeconds(
          Math.max(1, Math.floor((nowMs - (before.startedAtMs ?? nowMs)) / 1000))
        ),
        ...(slot !== undefined ? { baseHistoryTurnCount: slot } : {}),
      },
      queryClient,
      slot
    )
  }
  const baseHistoryTurnCount = computeNextBaseHistoryTurnCount(queryClient, sessionId)
  prepareTrackerForPrompt(sessionId, nowMs)
  startSessionLiveTurn({ sessionId, ...message, startedAtMs: nowMs, baseHistoryTurnCount })
}

function getOrCreateBatcher(
  sessionId: string,
  queryClient: QueryClient
): StreamBatcher<LiveTraceEvent> {
  const existing = batchersBySession.get(sessionId)
  if (existing) return existing

  const batcher = createStreamBatcher<LiveTraceEvent>((events) => {
    const storeState = useLiveTraceStore.getState()
    const current = storeState.liveTurnsBySession[sessionId] ?? null
    const updated = applyTraceEvents(current, events)
    if (!updated) {
      flushPendingLastEventAt(sessionId)
      return
    }

    const hasComplete = events.some((ev) => ev.type === "complete")
    if (hasComplete) {
      const wasAbnormalStop = Boolean(abnormalStopBySession.get(sessionId))
      const pendingSoftInterrupts =
        pendingSoftInterruptsAtDoneBySession.get(sessionId) ?? 0
      pendingSoftInterruptsAtDoneBySession.delete(sessionId)
      const nowMs = Date.now()
      useLiveTraceStore.setState((state) => ({
        daemonSessionStatusBySession: {
          ...state.daemonSessionStatusBySession,
          [sessionId]: { status: "idle", updatedAtMs: nowMs },
        },
      }))
      patchCachedSessionStatus(queryClient, sessionId, "idle")

      let finalTurn = updated
      let baseHistoryCount = storeState.baseHistoryTurnCountBySession[sessionId]
      if (!finalTurn.userPrompt.trim()) {
        const resolvedBase = resolveDaemonLiveTurnBase(queryClient, sessionId)
        if (
          resolvedBase.userPrompt.trim().length > 0 ||
          (resolvedBase.userImages?.length ?? 0) > 0
        ) {
          finalTurn = {
            ...finalTurn,
            userPrompt: resolvedBase.userPrompt,
            ...(finalTurn.userImages && finalTurn.userImages.length > 0
              ? {}
              : resolvedBase.userImages
                ? { userImages: resolvedBase.userImages }
                : {}),
            userRefFiles: finalTurn.userRefFiles ?? resolvedBase.userRefFiles,
          }
          baseHistoryCount = resolvedBase.baseHistoryTurnCount
        }
      }
      if (typeof baseHistoryCount === "number" && baseHistoryCount >= 0) {
        baseHistoryCountByTurnId.set(finalTurn.id, baseHistoryCount)
        finalTurn = {
          ...finalTurn,
          baseHistoryTurnCount: baseHistoryCount,
        }
      }

      const shouldPersistAndDisplay =
        hasRenderableTurnContent(finalTurn) &&
        (finalTurn.userPrompt.trim().length > 0 ||
          hasAssistantOrWorkContent(finalTurn))

      if (shouldPersistAndDisplay) {
        if (wasAbnormalStop) {
          lastAbnormalCompletedTurnBySession.set(sessionId, {
            turnId: finalTurn.id,
            atMs: nowMs,
          })
        } else {
          lastAbnormalCompletedTurnBySession.delete(sessionId)
        }
        if (!completedTurnIds.has(finalTurn.id)) {
          keepFinishedTurn(sessionId, finalTurn, queryClient, baseHistoryCount)
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
      void queryClient.invalidateQueries({
        queryKey: traceKeys.turns(sessionId),
      })
      refreshPostTurnSwarmState(
        sessionId,
        queryClient,
        Boolean(finalTurn.swarmActivity),
        finalTurn.swarmActivity,
        wasAbnormalStop ? "stopped" : "completed"
      )
      useAppStore.getState().endTurnPermissions(sessionId)
      useAppStore.getState().clearPendingQuestion(sessionId)
      clearSessionLiveTurn(sessionId)
      settleSessionTurnQueue(
        sessionId,
        wasAbnormalStop,
        queryClient,
        pendingSoftInterrupts
      )
      return
    }

    const pendingLastEventAtMs = pendingLastEventAtMsBySession.get(sessionId)
    if (pendingLastEventAtMs !== undefined) {
      pendingLastEventAtMsBySession.delete(sessionId)
    }
    useLiveTraceStore.setState((state) => ({
      liveTurnsBySession: {
        ...state.liveTurnsBySession,
        [sessionId]: updated,
      },
      ...(pendingLastEventAtMs !== undefined
        ? {
            lastEventAtMsBySession: {
              ...state.lastEventAtMsBySession,
              [sessionId]: pendingLastEventAtMs,
            },
          }
        : {}),
    }))
  }, FRAME_BATCH_WINDOW_MS)

  batchersBySession.set(sessionId, batcher)
  return batcher
}

export function processHarnessFrame(
  frame: Record<string, unknown>,
  queryClient: QueryClient,
  fallbackSessionId?: string
): void {
  const frameSession =
    typeof frame.session_id === "string" ? frame.session_id.trim() : ""
  const evName = typeof frame.ev === "string" ? frame.ev : ""
  if (
    !frameSession &&
    (evName === "error" ||
      evName === "turn_stopped" ||
      evName === "turn_aborted")
  ) {
    return
  }
  const targetSessionId = frameSession || fallbackSessionId || ""
  if (!targetSessionId) return

  const todoUpdate = extractTodosFromHarnessFrame(frame, targetSessionId)
  if (todoUpdate) {
    useAppStore.getState().setSessionTodos(todoUpdate.sessionId, todoUpdate.todos)
    return
  }

  const nowMs = Date.now()
  if (evName === "swarm_status") {
    const normalized = normalizeSwarmPush(frame, targetSessionId)
    useAppStore
      .getState()
      .setSessionSwarmSnapshot(targetSessionId, normalized, "push")
    return
  }

  if (evName === "swarm_message") {
    const msg = normalizeLiveSwarmPushMessage({
      session_id: targetSessionId,
      swarm_id: typeof frame.swarm_id === "string" ? frame.swarm_id : undefined,
      seq: typeof frame.seq === "number" ? frame.seq : undefined,
      kind: typeof frame.kind === "string" ? frame.kind : "dm",
      from_session: typeof frame.from_session === "string" ? frame.from_session : "",
      from_name: typeof frame.from_name === "string" ? frame.from_name : undefined,
      to_session: typeof frame.to_session === "string" ? frame.to_session : undefined,
      to_name: typeof frame.to_name === "string" ? frame.to_name : undefined,
      channel: typeof frame.channel === "string" ? frame.channel : undefined,
      tldr: typeof frame.tldr === "string" ? frame.tldr : undefined,
      message: typeof frame.message === "string" ? frame.message : "",
      timestamp_ms:
        typeof frame.timestamp_ms === "number" ? frame.timestamp_ms : nowMs,
    })
    useAppStore.getState().pushSessionSwarmMessage(targetSessionId, msg)
    return
  }

  if (evName === "permission_resolved") {
    const reqId =
      typeof frame.request_id === "string" ? frame.request_id.trim() : ""
    useAppStore
      .getState()
      .clearPendingPermission(targetSessionId, reqId || undefined)
    return
  }

  if (evName === "question_request") {
    const reqId =
      typeof frame.request_id === "string" ? frame.request_id.trim() : ""
    const rawQuestions = Array.isArray(frame.questions) ? frame.questions : []
    const questions: PendingQuestionItem[] = rawQuestions
      .map((rawItem) => {
        if (!rawItem || typeof rawItem !== "object") return null
        const q = rawItem as Record<string, unknown>
        const question = typeof q.question === "string" ? q.question.trim() : ""
        if (!question) return null
        const header =
          typeof q.header === "string" && q.header.trim()
            ? q.header.trim()
            : "Question"
        const options = Array.isArray(q.options)
          ? q.options
              .map((opt) => {
                if (!opt || typeof opt !== "object") return null
                const o = opt as Record<string, unknown>
                const label = typeof o.label === "string" ? o.label : ""
                const description =
                  typeof o.description === "string" ? o.description : ""
                if (!label) return null
                return {
                  label,
                  description,
                  ...(typeof o.preview === "string"
                    ? { preview: o.preview }
                    : {}),
                }
              })
              .filter((o): o is NonNullable<typeof o> => o !== null)
          : []
        return {
          question,
          header,
          options,
          ...(q.multiSelect === true || q.multi_select === true
            ? { multiSelect: true }
            : {}),
        }
      })
      .filter((item): item is PendingQuestionItem => item !== null)
    if (reqId && questions.length > 0) {
      useAppStore.getState().setPendingQuestion({
        sessionId: targetSessionId,
        requestId: reqId,
        questions,
      })
    }
    return
  }

  if (evName === "question_closed") {
    const reqId =
      typeof frame.request_id === "string" ? frame.request_id.trim() : ""
    useAppStore
      .getState()
      .clearPendingQuestion(targetSessionId, reqId || undefined)
    return
  }

  if (evName === "soft_interrupt_injected") {
    const displayRole =
      typeof frame.display_role === "string"
        ? frame.display_role.trim().toLowerCase()
        : ""
    if (displayRole === "system" || displayRole === "background_task") {
      return
    }
    const clientIds = Array.isArray(frame.client_ids)
      ? frame.client_ids.filter(
          (id): id is string => typeof id === "string" && id.length > 0
        )
      : []
    const store = useAppStore.getState()
    const currentItems = store.midTurnMessagesBySession[targetSessionId] ?? []
    const matchedSteers = currentItems.filter(
      (item) =>
        item.mode === "steer" &&
        (clientIds.length === 0 || clientIds.includes(item.id))
    )
    const fallbackSteers: Array<{
      id: string
      text: string
      images?: PromptImageAttachment[]
    }> =
      matchedSteers.length > 0
        ? matchedSteers
        : clientIds
            .map((id) => {
              const recorded = sentSteersById.get(id)
              if (!recorded || recorded.sessionId !== targetSessionId) {
                return null
              }
              return {
                id,
                text: recorded.text,
                ...(recorded.images ? { images: recorded.images } : {}),
              }
            })
            .filter(
              (
                entry
              ): entry is {
                id: string
                text: string
                images?: PromptImageAttachment[]
              } => entry !== null
            )
    for (const id of clientIds) {
      sentSteersById.delete(id)
    }
    store.markSteersDelivered(targetSessionId, clientIds)
    if (fallbackSteers.length > 0) {
      const texts = fallbackSteers
        .map((item) => item.text.trim())
        .filter(Boolean)
      const mergedImages = fallbackSteers.flatMap((item) => item.images ?? [])
      if (texts.length > 0 || mergedImages.length > 0) {
        startTurnWithReceivedMessage(
          targetSessionId,
          {
            userPrompt: texts.join("\n\n"),
            ...(mergedImages.length > 0 ? { userImages: mergedImages } : {}),
          },
          queryClient,
          nowMs
        )
      }
    }
    return
  }

  if (evName === "soft_interrupts_cancelled") {
    if (Array.isArray(frame.cancelled)) {
      const store = useAppStore.getState()
      for (const id of frame.cancelled) {
        if (typeof id === "string" && id.length > 0) {
          sentSteersById.delete(id)
          store.removeMidTurnMessage(targetSessionId, id)
        }
      }
    }
    return
  }

  if (evName === "peer_user_message") {
    const rawContent = typeof frame.content === "string" ? frame.content.trim() : ""
    const peerProduct = normalizeActiveProduct(
      typeof frame.product === "string" ? frame.product : undefined
    )
    const { prompt: strippedPrompt, refFiles } =
      extractActiveEditorSelectionFromPrompt(rawContent)
    const displayPrompt = strippedPrompt || rawContent
    const peerStatus = peerProduct
      ? `From ${formatActiveProductLabel(peerProduct)}...`
      : "Thinking..."
    abnormalStopBySession.delete(targetSessionId)
    awaitingAcceptance.delete(targetSessionId)
    pendingLastEventAtMsBySession.delete(targetSessionId)
    useLiveTraceStore.setState((state) => ({
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [targetSessionId]: nowMs,
      },
      daemonSessionStatusBySession: {
        ...state.daemonSessionStatusBySession,
        [targetSessionId]: { status: "running", updatedAtMs: nowMs },
      },
    }))
    patchCachedSessionStatus(queryClient, targetSessionId, "running")

    const existing =
      useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]
    if (!existing || !existing.isLive) {
      const baseHistoryTurnCount = computeNextBaseHistoryTurnCount(
        queryClient,
        targetSessionId
      )
      prepareTrackerForPrompt(targetSessionId, nowMs)
      startSessionLiveTurn({
        sessionId: targetSessionId,
        userPrompt: displayPrompt,
        ...(refFiles ? { userRefFiles: refFiles } : {}),
        startedAtMs: nowMs,
        activeToolStatus: peerStatus,
        baseHistoryTurnCount,
      })
    } else if (!existing.userPrompt.trim() && displayPrompt) {
      useLiveTraceStore.setState((state) => {
        const current = state.liveTurnsBySession[targetSessionId]
        if (!current) return state
        return {
          liveTurnsBySession: {
            ...state.liveTurnsBySession,
            [targetSessionId]: {
              ...current,
              userPrompt: displayPrompt,
              ...(refFiles && !current.userRefFiles
                ? { userRefFiles: refFiles }
                : {}),
            },
          },
        }
      })
    } else if (
      displayPrompt &&
      existing.userPrompt.trim() !== displayPrompt.trim()
    ) {
      const noteText = peerProduct
        ? `From ${formatActiveProductLabel(peerProduct)}: ${displayPrompt}`
        : displayPrompt
      const batcher = getOrCreateBatcher(targetSessionId, queryClient)
      batcher.push({ type: "note", text: noteText })
      batcher.flushNow()
    }
    return
  }

  if (evName === "session_status") {
    const status =
      typeof frame.status === "string" ? frame.status.trim().toLowerCase() : ""
    if (
      status === "running" ||
      status === "processing" ||
      status === "busy" ||
      status === "generating" ||
      status === "tool_running"
    ) {
      const existing =
        useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]
      pendingLastEventAtMsBySession.delete(targetSessionId)
      useLiveTraceStore.setState((state) => ({
        lastEventAtMsBySession: {
          ...state.lastEventAtMsBySession,
          [targetSessionId]: nowMs,
        },
        daemonSessionStatusBySession: {
          ...state.daemonSessionStatusBySession,
          [targetSessionId]: { status: "running", updatedAtMs: nowMs },
        },
      }))
      patchCachedSessionStatus(queryClient, targetSessionId, "running")
      if (!existing) {
        prepareTrackerForPrompt(targetSessionId, nowMs)
        const base = resolveDaemonLiveTurnBase(queryClient, targetSessionId)
        startSessionLiveTurn({
          sessionId: targetSessionId,
          userPrompt: base.userPrompt,
          ...(base.userImages ? { userImages: base.userImages } : {}),
          ...(base.userRefFiles ? { userRefFiles: base.userRefFiles } : {}),
          activeToolStatus:
            status === "tool_running" ? "Running tool..." : "Thinking...",
          baseHistoryTurnCount: base.baseHistoryTurnCount,
        })
      } else if (!existing.isLive) {
        useLiveTraceStore.setState((state) => ({
          liveTurnsBySession: {
            ...state.liveTurnsBySession,
            [targetSessionId]: { ...existing, isLive: true },
          },
        }))
      }
    } else if (status === "idle" || status === "cancelled") {
      const existing = useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]
      // Attach/history can report the previous idle state while a send is awaiting acceptance.
      if (existing && awaitingAcceptance.get(targetSessionId) === existing.id) return
      useLiveTraceStore.setState((state) => ({
        daemonSessionStatusBySession: {
          ...state.daemonSessionStatusBySession,
          [targetSessionId]: { status: "idle", updatedAtMs: nowMs },
        },
      }))
      patchCachedSessionStatus(queryClient, targetSessionId, "idle")
      if (existing?.isLive) {
        // On reconnect a fresh Rust snapshot may be the only completion signal.
        processHarnessFrame(
          { ...frame, ev: status === "cancelled" ? "turn_stopped" : "turn_done", session_id: targetSessionId },
          queryClient
        )
      }
    }
    return
  }

  if (
    evName === "error" &&
    (frame.non_turn === true ||
      frame.reply_to !== undefined ||
      frame.req === "set_model" ||
      frame.req === "set_reasoning_effort" ||
      frame.req === "set_permission_mode")
  ) {
    return
  }

  const isTerminalFrame =
    evName === "turn_done" || evName === "turn_stopped" || evName === "error"
  const pendingSoftInterrupts =
    evName === "turn_done" &&
    typeof frame.pending_soft_interrupts === "number" &&
    Number.isFinite(frame.pending_soft_interrupts) &&
    frame.pending_soft_interrupts > 0
      ? Math.floor(frame.pending_soft_interrupts)
      : 0
  if (pendingSoftInterrupts > 0) {
    pendingSoftInterruptsAtDoneBySession.set(
      targetSessionId,
      pendingSoftInterrupts
    )
  }
  if (evName === "turn_stopped" || evName === "error") {
    abnormalStopBySession.set(targetSessionId, true)
  } else if (evName === "turn_start" || evName === "message_accepted") {
    abnormalStopBySession.delete(targetSessionId)
  }

  if (
    evName === "text_delta" ||
    evName === "reasoning_delta" ||
    evName === "thinking_delta"
  ) {
    // Coalesce per-token freshness timestamps with the existing batched turn
    // publication instead of notifying the whole store for every delta frame.
    pendingLastEventAtMsBySession.set(targetSessionId, nowMs)
  } else {
    pendingLastEventAtMsBySession.delete(targetSessionId)
    useLiveTraceStore.setState((state) => ({
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [targetSessionId]: nowMs,
      },
      ...(evName === "turn_start" || evName === "message_accepted"
        ? {
            daemonSessionStatusBySession: {
              ...state.daemonSessionStatusBySession,
              [targetSessionId]: { status: "running", updatedAtMs: nowMs },
            },
          }
        : {}),
    }))
  }

  if (
    evName === "turn_start" || evName === "message_accepted" ||
    evName === "connection_phase" || evName === "text_delta" ||
    evName === "reasoning_delta" || evName === "tool_exec"
  ) {
    awaitingAcceptance.delete(targetSessionId)
  }
  const tracker = getOrCreateTracker(targetSessionId)
  if (isTerminalFrame && !useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]) {
    tracker.turnActive = false
    tracker.turnCompleted = true
    tracker.toolInputs.clear()
    tracker.swarmToolCalls = []
    pendingSoftInterruptsAtDoneBySession.delete(targetSessionId)

    const stopReason =
      typeof frame.reason === "string"
        ? frame.reason.trim().toLowerCase()
        : ""
    const isCancelledOrCompletedStop =
      stopReason === "completed" ||
      stopReason === "interrupted" ||
      stopReason === "user_cancel" ||
      stopReason === "cancelled"
    const isAbnormalTerminal =
      evName === "error" ||
      (evName === "turn_stopped" && !isCancelledOrCompletedStop)

    if (isAbnormalTerminal) {
      const incomingNotice = normalizeTurnNotice(frame, {
        stopReason: stopReason || undefined,
      })
      const blocked = extractModelAccessBlockedFromFrame(
        frame,
        incomingNotice.message
      )
      if (blocked) {
        useAppStore.getState().openModelAccessPrompt(
          toModelAccessPromptPayload(
            {
              ...incomingNotice,
              code: blocked.code,
              reason: blocked.code,
              modelCode: blocked.modelCode ?? incomingNotice.modelCode,
              actionUrl: blocked.requestUrl ?? incomingNotice.actionUrl,
              message: blocked.message,
            },
            targetSessionId
          )
        )
      }

      const recentAbnormal =
        lastAbnormalCompletedTurnBySession.get(targetSessionId)
      const isPairedFollowUp = Boolean(
        recentAbnormal && nowMs - recentAbnormal.atMs <= 10_000
      )
      if (isPairedFollowUp && recentAbnormal) {
        useLiveTraceStore.setState((state) => {
          const prevCompleted =
            state.completedLiveTurnsBySession[targetSessionId] ?? []
          let changed = false
          const nextCompleted = prevCompleted.map((turn) => {
            if (turn.id !== recentAbnormal.turnId) return turn
            changed = true
            return {
              ...turn,
              turnNotice: mergeTurnNotices(turn.turnNotice, incomingNotice),
            }
          })
          return changed
            ? {
                completedLiveTurnsBySession: {
                  ...state.completedLiveTurnsBySession,
                  [targetSessionId]: nextCompleted,
                },
              }
            : state
        })
        queryClient.setQueryData<ExecutionTurn[]>(
          traceKeys.turns(targetSessionId),
          (prev) => {
            if (!Array.isArray(prev)) return prev
            let changed = false
            const next = prev.map((turn) => {
              if (turn.id !== recentAbnormal.turnId) return turn
              changed = true
              return {
                ...turn,
                turnNotice: mergeTurnNotices(turn.turnNotice, incomingNotice),
              }
            })
            return changed ? next : prev
          }
        )
      } else if (!blocked) {
        const toastFingerprint = `${incomingNotice.severity}:${incomingNotice.category}:${incomingNotice.reason ?? incomingNotice.title}`
        const recentToast =
          lastStandaloneNoticeToastBySession.get(targetSessionId)
        const isDuplicateToast = Boolean(
          recentToast &&
            nowMs - recentToast.atMs <= 10_000 &&
            (recentToast.fingerprint === toastFingerprint ||
              evName === "error" ||
              evName === "turn_stopped")
        )
        if (!isDuplicateToast) {
          lastStandaloneNoticeToastBySession.set(targetSessionId, {
            fingerprint: toastFingerprint,
            atMs: nowMs,
          })
          showTurnNoticeToast(toast, incomingNotice)
        }
      }
    }

    useLiveTraceStore.setState((state) => ({
      daemonSessionStatusBySession: {
        ...state.daemonSessionStatusBySession,
        [targetSessionId]: { status: "idle", updatedAtMs: nowMs },
      },
    }))
    patchCachedSessionStatus(queryClient, targetSessionId, "idle")
    useAppStore.getState().endTurnPermissions(targetSessionId)
    useAppStore.getState().clearPendingQuestion(targetSessionId)
    settleSessionTurnQueue(
      targetSessionId,
      evName === "turn_stopped" || evName === "error",
      queryClient,
      pendingSoftInterrupts
    )
    void queryClient.invalidateQueries({ queryKey: ["sessions"] })
    void queryClient.invalidateQueries({
      queryKey: traceKeys.turns(targetSessionId),
    })
    refreshPostTurnSwarmState(targetSessionId, queryClient)
    return
  }

  const mapped = mapHarnessFrameToLiveEvents(frame, tracker)
  if (mapped.length === 0) {
    flushPendingLastEventAt(targetSessionId)
    if (isTerminalFrame) {
      pendingSoftInterruptsAtDoneBySession.delete(targetSessionId)
      useLiveTraceStore.setState((state) => ({
        daemonSessionStatusBySession: {
          ...state.daemonSessionStatusBySession,
          [targetSessionId]: { status: "idle", updatedAtMs: nowMs },
        },
      }))
      patchCachedSessionStatus(queryClient, targetSessionId, "idle")
      settleSessionTurnQueue(
        targetSessionId,
        evName === "turn_stopped" || evName === "error",
        queryClient,
        pendingSoftInterrupts
      )
      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
      void queryClient.invalidateQueries({
        queryKey: traceKeys.turns(targetSessionId),
      })
      refreshPostTurnSwarmState(targetSessionId, queryClient)
    }
    return
  }

  const store = useAppStore.getState()
  const traceEvents: LiveTraceEvent[] = []
  for (const ev of mapped) {
    if (ev.type === "model-access-blocked") {
      store.openModelAccessPrompt(
        toModelAccessPromptPayload(
          normalizeTurnNotice({
            detail_code: ev.code,
            model_code: ev.modelCode,
            request_url: ev.requestUrl,
            message: ev.message,
          }),
          ev.sessionId || targetSessionId
        )
      )
      continue
    }
    if (ev.type === "permission-request") {
      store.setPendingPermission({
        sessionId: ev.sessionId || targetSessionId,
        requestId: ev.requestId,
        toolName: ev.toolName,
        description: ev.description,
      })
    } else if (ev.type === "file-changes") {
      const changesSid = ev.snapshot.session_id || targetSessionId
      if (changesSid) {
        store.setSessionFileChanges(changesSid, ev.snapshot)
        void queryClient.invalidateQueries({
          queryKey: changesQueryKeys.state(),
        })
        void queryClient.invalidateQueries({
          queryKey: ["inspector", "changes"],
        })
        const hasOpenNotebookPane = Boolean(
          useAppStore.getState().activeNotebookFilePath
        )
        const hasNotebookFileChange = Boolean(
          ev.snapshot.files?.some((entry) =>
            entry.display_path.toLowerCase().endsWith(".ipynb")
          )
        )
        if (hasNotebookFileChange || hasOpenNotebookPane) {
          void queryClient.invalidateQueries({
            queryKey: ["notebook-pane"],
          })
        }
      }
    } else if (ev.type === "model-fallback") {
      toast.info(ev.message)
      traceEvents.push(ev)
    } else if (
      ev.type === "text-done" ||
      ev.type === "model-info" ||
      ev.type === "permission-mode-changed" ||
      ev.type === "config-changed"
    ) {
      // Handled at session/app level rather than live trace step reducer
    } else {
      traceEvents.push(ev)
    }
  }

  if (traceEvents.length === 0) {
    flushPendingLastEventAt(targetSessionId)
    if (isTerminalFrame) {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
      void queryClient.invalidateQueries({
        queryKey: traceKeys.turns(targetSessionId),
      })
    }
    return
  }

  if (!useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]) {
    const base = resolveDaemonLiveTurnBase(queryClient, targetSessionId)
    startSessionLiveTurn({
      sessionId: targetSessionId,
      userPrompt: base.userPrompt,
      ...(base.userImages ? { userImages: base.userImages } : {}),
      ...(base.userRefFiles ? { userRefFiles: base.userRefFiles } : {}),
      baseHistoryTurnCount: base.baseHistoryTurnCount,
    })
  }

  const batcher = getOrCreateBatcher(targetSessionId, queryClient)
  for (const ev of traceEvents) {
    batcher.push(ev)
  }
  if (
    isTerminalFrame ||
    traceEvents.some((e) => e.type === "model-fallback")
  ) {
    batcher.flushNow()
  }
}

export function dispatchPendingStreamPrompt(
  promptToSend: PendingStreamPrompt,
  queryClient: QueryClient,
  queuedItem?: MidTurnMessageItem
): void {
  const sessionId = promptToSend.sessionId
  const store = useAppStore.getState()
  const isLiveDaemon =
    !sessionId.startsWith("ses_") &&
    (store.daemonMode === "live" ||
      (typeof window !== "undefined" &&
        Boolean(window.rayu?.harness?.sendMessage)))
  const isCloudLive = Boolean(
    store.authState?.signedIn &&
      typeof window !== "undefined" &&
      (window.rayu?.cloud?.streamChat ||
        (import.meta.env.DEV && import.meta.env.MODE !== "test"))
  )

  if (isLiveDaemon || isCloudLive) {
    clearNewlyCreatedEmptySession(sessionId)
    const existingTurns =
      queryClient.getQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId)) ??
      []
    const baseHistoryTurnCount = computeNextBaseHistoryTurnCount(
      queryClient,
      sessionId
    )
    const history: CloudChatMessage[] = []
    for (const t of existingTurns) {
      if (t.isLive) continue
      if (t.userPrompt.trim()) {
        history.push({ role: "user", content: t.userPrompt })
      }
      if (t.answerIntro.trim()) {
        history.push({ role: "assistant", content: t.answerIntro })
      }
    }

    const startedAtMs = promptToSend.startedAtMs ?? Date.now()
    prepareTrackerForPrompt(sessionId, startedAtMs)
    const submittedTurn = startSessionLiveTurn({
      turnId: promptToSend.turnId,
      sessionId,
      userPrompt: promptToSend.prompt,
      userImages: promptToSend.images,
      startedAtMs,
      baseHistoryTurnCount,
    })

    awaitingAcceptance.set(sessionId, submittedTurn.id)
    void ipcClient.trace
      .sendPrompt({
        sessionId,
        prompt: promptToSend.prompt,
        images: promptToSend.images,
        modelId: promptToSend.modelId,
        modelLabel: promptToSend.modelLabel,
        ...(promptToSend.effort ? { effort: promptToSend.effort } : {}),
        history,
      })
      .catch((error: unknown) => {
        if (useLiveTraceStore.getState().liveTurnsBySession[sessionId]?.id !== submittedTurn.id) return
        clearSessionLiveTurn(sessionId)
        useLiveTraceStore.setState((state) => ({
          daemonSessionStatusBySession: {
            ...state.daemonSessionStatusBySession,
            [sessionId]: { status: "idle", updatedAtMs: Date.now() },
          },
        }))
        patchCachedSessionStatus(queryClient, sessionId, "idle")
        const storeState = useAppStore.getState()
        if (queuedItem) {
          restoreQueuedMessage(queuedItem)
        } else if (!storeState.composerDraftBySession[sessionId]?.trim()) {
          storeState.setComposerDraft(sessionId, promptToSend.prompt)
        }
        const notice = normalizeTurnNotice(error, {
          fallbackMessage: "Failed to stream response from Rayu Cloud",
        })
        if (notice.category === "model_access") {
          storeState.openModelAccessPrompt(
            toModelAccessPromptPayload(notice, sessionId)
          )
        } else {
          showTurnNoticeToast(toast, notice, {
            ...(notice.category === "auth_required"
              ? { descriptionSuffix: "Your draft has been kept." }
              : {}),
          })
        }
      })
      .finally(() => {
        if (awaitingAcceptance.get(sessionId) === submittedTurn.id) awaitingAcceptance.delete(sessionId)
      })
    return
  }

  void ipcClient.trace
    .sendPrompt({
      sessionId,
      prompt: promptToSend.prompt,
      images: promptToSend.images,
      modelId: promptToSend.modelId,
      modelLabel: promptToSend.modelLabel,
      ...(promptToSend.effort ? { effort: promptToSend.effort } : {}),
    })
    .then((turn) => {
      queryClient.setQueryData<ExecutionTurn[]>(
        traceKeys.turns(sessionId),
        (prev) => {
          if (!prev) return [turn]
          return prev.some((t) => t.id === turn.id) ? prev : [...prev, turn]
        }
      )
    })
    .catch((error: unknown) => {
      const storeState = useAppStore.getState()
      if (queuedItem) {
        restoreQueuedMessage(queuedItem)
      } else if (!storeState.composerDraftBySession[sessionId]?.trim()) {
        storeState.setComposerDraft(sessionId, promptToSend.prompt)
      }
      const notice = normalizeTurnNotice(error, {
        fallbackMessage: "Failed to send prompt",
      })
      showTurnNoticeToast(toast, notice)
    })
}

export function LiveTraceController() {
  const queryClient = useQueryClient()
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const isCurrentSessionStreaming = useLiveTraceStore((s) =>
    Boolean(activeSessionId && s.liveTurnsBySession[activeSessionId]?.isLive)
  )

  React.useEffect(() => {
    controllerMountCount += 1
    activeControllerQueryClient = queryClient
    const unsubscribe = ipcClient.harness.onEvent((frame) => {
      processHarnessFrame(
        frame,
        queryClient,
        useAppStore.getState().activeSessionId ?? undefined
      )
    })
    return () => {
      unsubscribe()
      controllerMountCount = Math.max(0, controllerMountCount - 1)
      if (controllerMountCount === 0) {
        activeControllerQueryClient = null
        resetAllLiveTraces()
      }
    }
  }, [queryClient])

  React.useEffect(() => {
    // Two tabs can finish permission sync in the same React batch. Consume
    // each store transition before a later prompt can replace it.
    const consume = () => {
      const { pendingStreamPrompt, setPendingStreamPrompt } = useAppStore.getState()
      if (!pendingStreamPrompt) return
      setPendingStreamPrompt(null)
      dispatchPendingStreamPrompt(pendingStreamPrompt, queryClient)
    }
    const unsubscribe = useAppStore.subscribe((state, before) => {
      if (state.pendingStreamPrompt !== before.pendingStreamPrompt) consume()
    })
    consume()
    return unsubscribe
  }, [queryClient])

  React.useEffect(() => {
    useAppStore.getState().setIsStreamActive(isCurrentSessionStreaming)
  }, [isCurrentSessionStreaming])

  return null
}
