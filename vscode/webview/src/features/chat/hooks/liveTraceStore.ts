import * as React from "react";
import { redactRayuSecretsForDisplay } from "../../../../../../electron/shared/session-slash-requests.js";
import {
  compactSwarmActivityForSync,
  finalizeSwarmActivityOnTurnEnd,
} from "@rayu-dev/rayucode-message-ui/swarm";
import {
  mergeTurnNotices,
  normalizeTurnNotice,
  showTurnNoticeToast,
  toModelAccessPromptPayload,
} from "@rayu-dev/rayucode-message-ui";
import { nextHistorySlot } from "@rayu-dev/rayucode-message-ui/helpers";
import {
  extractActiveEditorSelectionFromPrompt,
  extractTodosFromHarnessFrame,
  formatActiveProductLabel,
  normalizeActiveProduct,
  normalizeLiveSwarmPushMessage,
  normalizeRawSwarmSnapshot,
  shouldClearStaleLiveTurn,
} from "@rayu-dev/rayucode-session-core/client";
import {
  fromHarnessPermissionMode,
  type RunningTurnView,
} from "@shared/vscodeProtocol";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { create } from "zustand";

import {
  createHarnessStreamTracker,
  createStreamBatcher,
  extractModelAccessBlockedFromFrame,
  formatDurationSeconds,
  makeTurnDurationKey,
  mapHarnessFrameToLiveEvents,
  onHarnessFrame,
  onHostMessage,
  postToHost,
  useAppStore,
  type HarnessStreamTracker,
  type InlineDiffCardData,
  type MappedLiveTraceEvent,
  type MidTurnMessageItem,
  type OptimisticUserTurn,
  type StreamBatcher,
} from "@/lib";

import type {
  ClarifyingQuestionItem,
  ClarifyingQuestionRequest,
} from "../adapter/vscodeMessageAdapter";
import type { ChatTurnView } from "./useChatStream";

const FRAME_BATCH_WINDOW_MS = 16;

const EMPTY_DIFF: InlineDiffCardData = {
  id: "diff_live_empty",
  file: "",
  additions: 0,
  deletions: 0,
  hint: "",
  lines: [],
};

export function chatHistoryQueryKey(sessionId: string) {
  return ["chat", "history", sessionId] as const;
}

export interface StartSessionLiveTurnInput {
  sessionId: string;
  userPrompt: string;
  userRefFiles?: string;
  userImages?: Array<{ name: string; dataUrl: string }>;
  activeToolStatus?: string | null;
  startedAtMs?: number;
  baseHistoryTurnCount?: number;
  awaitingAcceptance?: boolean;
}

interface LiveTraceStoreState {
  liveTurnsBySession: Record<string, ChatTurnView>;
  /** Reference-stable map of actively streaming session IDs (changes only on turn start/end). */
  liveSessionIds: Record<string, true>;
  completedTurnsBySession: Record<string, ChatTurnView[]>;
  pendingQuestionsBySession: Record<string, ClarifyingQuestionRequest | null>;
  baseHistoryTurnCountBySession: Record<string, number>;
  lastEventAtMsBySession: Record<string, number>;
}

function deriveLiveSessionIds(
  prev: Record<string, true>,
  turns: Record<string, ChatTurnView>,
): Record<string, true> {
  let count = 0;
  let same = true;
  for (const [sid, turn] of Object.entries(turns)) {
    if (turn?.isLive) {
      count += 1;
      if (!prev[sid]) same = false;
    }
  }
  if (same && count === Object.keys(prev).length) {
    return prev;
  }
  const next: Record<string, true> = {};
  for (const [sid, turn] of Object.entries(turns)) {
    if (turn?.isLive) next[sid] = true;
  }
  return next;
}

export const useLiveTraceStore = create<LiveTraceStoreState>(() => ({
  liveTurnsBySession: {},
  liveSessionIds: {},
  completedTurnsBySession: {},
  pendingQuestionsBySession: {},
  baseHistoryTurnCountBySession: {},
  lastEventAtMsBySession: {},
}));

useLiveTraceStore.subscribe((state) => {
  const next = deriveLiveSessionIds(
    state.liveSessionIds,
    state.liveTurnsBySession,
  );
  if (next !== state.liveSessionIds) {
    useLiveTraceStore.setState({ liveSessionIds: next });
  }
});

const trackersBySession = new Map<string, HarnessStreamTracker>();
const batchersBySession = new Map<string, StreamBatcher<MappedLiveTraceEvent>>();
// Keep the arrival time visible to stale-session checks without publishing a
// second store update for each token before the batched text is ready.
const pendingDeltaAt = new Map<string, number>();
const startedAtBySession = new Map<string, number>();
const abnormalStopBySession = new Map<string, boolean>();
const lastAbnormalCompletedTurnBySession = new Map<
  string,
  { turnId: string; atMs: number }
>();
const lastStandaloneNoticeToastBySession = new Map<
  string,
  { fingerprint: string; atMs: number }
>();
const awaitingAcceptance = new Map<string, string>();
const drainHandlersBySession = new Map<
  string,
  (item: MidTurnMessageItem) => void | Promise<void>
>();
const completedTurnIds = new Set<string>();
let turnSequence = 1;
let elapsedTimer: ReturnType<typeof setInterval> | null = null;
let controllerMountCount = 0;
let activeHarnessUnsub: (() => void) | null = null;
let activeBridgeQueryClient: QueryClient | null = null;

export function registerSessionQueueDrainHandler(
  sessionId: string,
  handler: ((item: MidTurnMessageItem) => void | Promise<void>) | undefined,
): () => void {
  if (!sessionId || !handler) return () => {};
  drainHandlersBySession.set(sessionId, handler);
  return () => {
    if (drainHandlersBySession.get(sessionId) === handler) {
      drainHandlersBySession.delete(sessionId);
    }
  };
}

export function settleSessionTurnQueue(
  sessionId: string,
  wasAbnormalStop: boolean,
): void {
  if (!sessionId) return;
  const store = useAppStore.getState();
  const isPaused = Boolean(store.pausedQueueSessions[sessionId]);
  if (wasAbnormalStop || isPaused) {
    store.demotePendingSteersToQueue(sessionId);
    store.setQueuePausedForSession(sessionId, true);
    return;
  }
  store.markSteersDelivered(sessionId);
  const drain = drainHandlersBySession.get(sessionId);
  if (drain) {
    const nextQueued = store.shiftNextQueuedMessage(sessionId);
    if (nextQueued) {
      queueMicrotask(() => {
        void drain(nextQueued);
      });
    }
  }
}

function stopElapsedTimerIfIdle(): void {
  if (!elapsedTimer) return;
  clearInterval(elapsedTimer);
  elapsedTimer = null;
}

function ensureElapsedTimer(): void {
  // Live elapsed seconds are rendered by the leaf-isolated <LiveElapsedClock />
  // component using immutable `turn.startedAtMs`, avoiding 1s full-turn store clones.
}

function getOrCreateTracker(sessionId: string): HarnessStreamTracker {
  let tracker = trackersBySession.get(sessionId);
  if (!tracker) {
    tracker = createHarnessStreamTracker();
    trackersBySession.set(sessionId, tracker);
  }
  return tracker;
}

export function applyTraceEvents(
  current: ChatTurnView | null,
  events: MappedLiveTraceEvent[],
): ChatTurnView | null {
  if (!current || events.length === 0) return current;

  // Copy-on-write per slice so pure text-delta batches preserve referential
  // equality for `notes`, `groups`, `timeline`, and `artifacts`.
  let next: ChatTurnView = { ...current };
  let notesCloned = false;
  let groupsCloned = false;
  let timelineCloned = false;

  const ensureNotes = () => {
    if (!notesCloned) {
      next.notes = [...next.notes];
      notesCloned = true;
    }
    return next.notes;
  };
  const ensureGroups = () => {
    if (!groupsCloned) {
      next.groups = [...next.groups];
      groupsCloned = true;
    }
    return next.groups;
  };
  const ensureTimeline = () => {
    if (!timelineCloned) {
      // Entries are replaced on write. Preserve all finished steps for memoized rows.
      next.timeline = [...(next.timeline ?? [])];
      timelineCloned = true;
    }
    return next.timeline!;
  };

  for (const ev of events) {
    switch (ev.type) {
      case "reasoning-delta": {
        if (!ev.delta) break;
        const timeline = ensureTimeline();
        const last = timeline[timeline.length - 1];
        if (last && last.type === "reasoning") {
          timeline[timeline.length - 1] = {
            ...last,
            text: `${last.text}${ev.delta}`,
          };
        } else {
          timeline.push({
            type: "reasoning",
            id: `reasoning_${timeline.length + 1}`,
            text: ev.delta,
          });
        }
        break;
      }
      case "note": {
        ensureNotes().push(ev.text);
        const timeline = ensureTimeline();
        timeline.push({
          type: "note",
          id: `note_${timeline.length + 1}`,
          text: ev.text,
        });
        break;
      }
      case "promote-note": {
        const pendingText = next.answerIntro.trim();
        if (pendingText) {
          ensureNotes().push(pendingText);
          const timeline = ensureTimeline();
          timeline.push({
            type: "note",
            id: `note_${timeline.length + 1}`,
            text: pendingText,
          });
          next.answerIntro = "";
        }
        break;
      }
      case "tool-status":
        next.activeToolStatus = ev.label;
        next.showLiveBackgroundPill = Boolean(
          ev.label &&
            /running command|cargo|npm|pnpm|pytest|bash|shell/i.test(ev.label),
        );
        break;
      case "connection-phase":
        next.connectionPhaseLabel = ev.phase;
        break;
      case "kv-cache-miss":
        next.kvCacheMissReason = ev.reason;
        break;
      case "model-fallback":
        next.modelFallbackNotice = ev.message;
        break;
      case "turn-stopped":
        next.activeToolStatus = null;
        next.connectionPhaseLabel = null;
        break;
      case "turn-notice":
        next.turnNotice = mergeTurnNotices(next.turnNotice, ev.notice);
        break;
      case "swarm-activity":
        next.swarmActivity = ev.activity;
        break;
      case "step": {
        const groups = ensureGroups();
        const timeline = ensureTimeline();
        const gId =
          ev.groupId ?? groups[groups.length - 1]?.id ?? "wg_live";
        const gTitle = ev.groupTitle ?? "Read files, ran commands";
        const idx = groups.findIndex((g) => g.id === gId);
        if (idx === -1) {
          const created = { id: gId, title: gTitle, steps: [ev.step] };
          groups.push(created);
          timeline.push({
            type: "group",
            group: created,
          });
        } else {
          const existing = groups[idx]!;
          const updated = {
            ...existing,
            title: ev.groupTitle ?? existing.title,
            steps: [...existing.steps, ev.step],
          };
          groups[idx] = updated;
          const tlIdx = timeline.findIndex(
            (entry) => entry.type === "group" && entry.group.id === gId,
          );
          if (tlIdx !== -1) {
            timeline[tlIdx] = {
              type: "group",
              group: updated,
            };
          }
        }
        break;
      }
      case "artifact":
        next.artifacts = [...(next.artifacts ?? []), ev.artifact];
        break;
      case "answer-delta":
        next.answerIntro = `${next.answerIntro}${ev.delta}`;
        break;
      case "answer-replace":
        next.answerIntro = ev.text;
        break;
      case "duration":
        next.workedDuration = ev.workedDuration;
        break;
      case "complete":
        next = {
          ...next,
          isLive: false,
          activeToolStatus: null,
          connectionPhaseLabel: null,
          showLiveBackgroundPill: false,
          ...(next.swarmActivity
            ? {
                swarmActivity:
                  finalizeSwarmActivityOnTurnEnd(next.swarmActivity) ??
                  undefined,
              }
            : {}),
          workedDuration: ev.workedDuration || next.workedDuration,
          credits: ev.credits ?? next.credits,
          kvCachePct: ev.kvCachePct ?? next.kvCachePct,
          modelFallbackNotice:
            ev.modelFallbackNotice ?? next.modelFallbackNotice,
          timestamp: ev.timestamp ?? "Just now",
        };
        break;
      default:
        break;
    }
  }

  return next;
}

function hasAssistantOrWorkContent(turn: ChatTurnView): boolean {
  return (
    turn.answerIntro.trim().length > 0 ||
    turn.answerBullets.length > 0 ||
    turn.groups.length > 0 ||
    turn.notes.length > 0 ||
    (turn.timeline?.length ?? 0) > 0 ||
    turn.diffCard.lines.length > 0 ||
    (turn.artifacts?.length ?? 0) > 0 ||
    Boolean(turn.swarmActivity) ||
    Boolean(turn.modelFallbackNotice) ||
    Boolean(turn.turnNotice)
  );
}

function computeNextBaseHistoryTurnCount(
  queryClient: QueryClient | null,
  sessionId: string,
): number {
  const history =
    queryClient?.getQueryData<ChatTurnView[]>(chatHistoryQueryKey(sessionId)) ??
    [];
  const nonLiveCount = history.filter((t) => !t.isLive).length;
  const settled =
    useLiveTraceStore.getState().completedTurnsBySession[sessionId] ?? [];
  return nextHistorySlot(nonLiveCount, settled);
}

function resolveDaemonLiveTurnBase(
  queryClient: QueryClient | null,
  sessionId: string,
): {
  userPrompt: string;
  userRefFiles?: string;
  userImages?: Array<{ name: string; dataUrl: string }>;
  baseHistoryTurnCount: number;
} {
  const existingTurns =
    queryClient?.getQueryData<ChatTurnView[]>(chatHistoryQueryKey(sessionId)) ??
    [];
  const nonLiveTurns = existingTurns.filter((t) => !t.isLive);
  const trailing = nonLiveTurns[nonLiveTurns.length - 1];
  if (
    trailing &&
    (trailing.userPrompt.trim().length > 0 ||
      (trailing.userImages?.length ?? 0) > 0) &&
    !hasAssistantOrWorkContent(trailing)
  ) {
    return {
      userPrompt: trailing.userPrompt,
      ...(trailing.userRefFiles ? { userRefFiles: trailing.userRefFiles } : {}),
      ...(trailing.userImages && trailing.userImages.length > 0
        ? { userImages: trailing.userImages }
        : {}),
      baseHistoryTurnCount: Math.max(0, nonLiveTurns.length - 1),
    };
  }
  return {
    userPrompt: "",
    baseHistoryTurnCount: computeNextBaseHistoryTurnCount(
      queryClient,
      sessionId,
    ),
  };
}

export function startSessionLiveTurn(
  input: StartSessionLiveTurnInput,
): ChatTurnView {
  const startedAt =
    typeof input.startedAtMs === "number" && input.startedAtMs > 0
      ? input.startedAtMs
      : Date.now();
  pendingDeltaAt.delete(input.sessionId);
  startedAtBySession.set(input.sessionId, startedAt);
  abnormalStopBySession.delete(input.sessionId);
  lastAbnormalCompletedTurnBySession.delete(input.sessionId);
  lastStandaloneNoticeToastBySession.delete(input.sessionId);
  const hasImplicitCompletedTurns =
    (useLiveTraceStore.getState().completedTurnsBySession[input.sessionId]
      ?.length ?? 0) > 0;
  const resolvedBaseHistoryTurnCount =
    typeof input.baseHistoryTurnCount === "number" &&
    input.baseHistoryTurnCount >= 0
      ? input.baseHistoryTurnCount
      : hasImplicitCompletedTurns
        ? computeNextBaseHistoryTurnCount(null, input.sessionId)
        : undefined;
  const tracker = getOrCreateTracker(input.sessionId);
  tracker.startedAtMs = startedAt;
  tracker.turnActive = true;
  tracker.turnCompleted = false;
  tracker.stoppedInTurn = false;
  tracker.hasBufferedText = false;
  tracker.textDonePendingTool = false;
  tracker.batchEpoch = 1;
  tracker.hasStreamedTextInPhase = false;
  tracker.phaseHasReads = false;
  tracker.phaseHasCommands = false;
  tracker.phaseHasSearches = false;
  tracker.phaseCommandCount = 0;
  tracker.lastCredits = "";
  tracker.lastKvCachePct = 0;
  tracker.lastModelFallbackKey = undefined;
  tracker.lastModelFallbackNotice = undefined;
  tracker.toolInputs.clear();
  tracker.swarmToolCalls = [];

  const turn: ChatTurnView = {
    id: `live_turn_${Date.now()}_${turnSequence++}`,
    sessionId: input.sessionId,
    userPrompt: redactRayuSecretsForDisplay(input.userPrompt),
    userRefFiles: input.userRefFiles,
    userImages: input.userImages,
    ...(resolvedBaseHistoryTurnCount !== undefined
      ? { baseHistoryTurnCount: resolvedBaseHistoryTurnCount }
      : {}),
    workedDuration: formatDurationSeconds(
      Math.max(1, Math.floor((Date.now() - startedAt) / 1000)),
    ),
    startedAtMs: startedAt,
    isLive: true,
    notes: [],
    groups: [],
    timeline: [],
    activeToolStatus: input.activeToolStatus ?? null,
    answerIntro: "",
    answerBullets: [],
    diffCard: EMPTY_DIFF,
    timestamp: "Just now",
    credits: "",
    kvCachePct: 0,
    pinned: false,
  };

  if (input.awaitingAcceptance) awaitingAcceptance.set(input.sessionId, turn.id);
  useLiveTraceStore.setState((state) => {
    const nextBaseCounts = { ...state.baseHistoryTurnCountBySession };
    if (resolvedBaseHistoryTurnCount !== undefined) {
      nextBaseCounts[input.sessionId] = resolvedBaseHistoryTurnCount;
    } else {
      delete nextBaseCounts[input.sessionId];
    }
    return {
      liveTurnsBySession: {
        ...state.liveTurnsBySession,
        [input.sessionId]: turn,
      },
      baseHistoryTurnCountBySession: nextBaseCounts,
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [input.sessionId]: Date.now(),
      },
    };
  });
  ensureElapsedTimer();
  return turn;
}

export function acknowledgeSessionTurn(sessionId: string, turnId: string): void {
  if (awaitingAcceptance.get(sessionId) === turnId) awaitingAcceptance.delete(sessionId);
}

export function startLiveTurnFromOptimistic(
  turn: OptimisticUserTurn,
): ChatTurnView {
  return startSessionLiveTurn({
    sessionId: turn.sessionId,
    userPrompt: turn.prompt,
    userRefFiles: turn.refFiles,
    userImages: turn.images,
    startedAtMs: turn.createdAtMs,
    baseHistoryTurnCount: turn.baseHistoryTurnCount,
  });
}

export function setSessionPendingQuestion(
  sessionId: string,
  question: ClarifyingQuestionRequest | null,
): void {
  if (!sessionId) return;
  useLiveTraceStore.setState((state) => ({
    pendingQuestionsBySession: {
      ...state.pendingQuestionsBySession,
      [sessionId]: question,
    },
  }));
}

export function toggleCompletedTurnPin(
  sessionId: string,
  turnId: string,
  pinned: boolean,
): void {
  if (!sessionId) return;
  useLiveTraceStore.setState((state) => {
    const existing = state.completedTurnsBySession[sessionId];
    if (!existing) return state;
    return {
      completedTurnsBySession: {
        ...state.completedTurnsBySession,
        [sessionId]: existing.map((t) =>
          t.id === turnId ? { ...t, pinned } : t,
        ),
      },
    };
  });
}

export function discardCompletedTurns(sessionId: string): void {
  useLiveTraceStore.setState((state) => {
    if (!(sessionId in state.completedTurnsBySession)) return state;
    const next = { ...state.completedTurnsBySession };
    delete next[sessionId];
    return { completedTurnsBySession: next };
  });
}

export function clearSessionLiveTurn(sessionId: string): void {
  if (!sessionId) return;
  awaitingAcceptance.delete(sessionId);
  pendingDeltaAt.delete(sessionId);
  const batcher = batchersBySession.get(sessionId);
  if (batcher) {
    batcher.dispose();
    batchersBySession.delete(sessionId);
  }
  startedAtBySession.delete(sessionId);
  abnormalStopBySession.delete(sessionId);
  const tracker = trackersBySession.get(sessionId);
  if (tracker) {
    tracker.turnActive = false;
    tracker.toolInputs.clear();
    tracker.swarmToolCalls = [];
  }
  useLiveTraceStore.setState((state) => {
    const hasLive = sessionId in state.liveTurnsBySession;
    const hasBase = sessionId in state.baseHistoryTurnCountBySession;
    const hasLast = sessionId in state.lastEventAtMsBySession;
    if (!hasLive && !hasBase && !hasLast) return state;
    const nextLive = { ...state.liveTurnsBySession };
    const nextBase = { ...state.baseHistoryTurnCountBySession };
    const nextLast = { ...state.lastEventAtMsBySession };
    delete nextLive[sessionId];
    delete nextBase[sessionId];
    delete nextLast[sessionId];
    return {
      liveTurnsBySession: nextLive,
      baseHistoryTurnCountBySession: nextBase,
      lastEventAtMsBySession: nextLast,
    };
  });
  stopElapsedTimerIfIdle();
}

export function reconcileStaleLiveTurnForSession(
  sessionId: string,
  sessionStatus: string | null | undefined,
  options?: { nowMs?: number; gracePeriodMs?: number },
): boolean {
  if (!sessionId) return false;
  const state = useLiveTraceStore.getState();
  const liveTurn = state.liveTurnsBySession[sessionId];
  if (!liveTurn) return false;
  const lastEventAtMs = Math.max(
    pendingDeltaAt.get(sessionId) ?? 0,
    state.lastEventAtMsBySession[sessionId] ?? startedAtBySession.get(sessionId) ?? 0,
  );
  if (awaitingAcceptance.get(sessionId) === liveTurn.id) return false;
  const stale = shouldClearStaleLiveTurn({
    liveTurn: {
      id: liveTurn.id,
      userPrompt: liveTurn.userPrompt,
      answerMarkdown: liveTurn.answerIntro,
      isLive: liveTurn.isLive,
      workGroups: liveTurn.groups,
    },
    sessionStatus,
    lastEventAtMs,
    nowMs: options?.nowMs,
    gracePeriodMs: options?.gracePeriodMs,
  });
  if (stale) {
    if (activeBridgeQueryClient) {
      processHarnessFrame({ ev: "session_status", status: "idle", session_id: sessionId }, activeBridgeQueryClient);
    } else {
      clearSessionLiveTurn(sessionId);
    }
    return true;
  }
  return false;
}

export function reconcileStaleLiveTurnsFromSessions(
  sessions: readonly { sessionId: string; status?: string | null }[],
  options?: { nowMs?: number; gracePeriodMs?: number },
): string[] {
  const cleared: string[] = [];
  for (const session of sessions) {
    if (
      reconcileStaleLiveTurnForSession(
        session.sessionId,
        session.status,
        options,
      )
    ) {
      cleared.push(session.sessionId);
    }
  }
  return cleared;
}

export function resetAllLiveTraces(): void {
  for (const batcher of batchersBySession.values()) {
    batcher.dispose();
  }
  batchersBySession.clear();
  trackersBySession.clear();
  startedAtBySession.clear();
  pendingDeltaAt.clear();
  abnormalStopBySession.clear();
  lastAbnormalCompletedTurnBySession.clear();
  lastStandaloneNoticeToastBySession.clear();
  awaitingAcceptance.clear();
  completedTurnIds.clear();
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
  useLiveTraceStore.setState({
    liveTurnsBySession: {},
    completedTurnsBySession: {},
    pendingQuestionsBySession: {},
    baseHistoryTurnCountBySession: {},
    lastEventAtMsBySession: {},
  });
}

/** The page shows a finished turn until the history has it. */
function keepFinishedTurn(
  sessionId: string,
  finished: ChatTurnView,
  queryClient: QueryClient,
): ChatTurnView {
  completedTurnIds.add(finished.id);
  let finalTurn = finished;
  let baseCount =
    typeof finalTurn.baseHistoryTurnCount === "number" &&
    finalTurn.baseHistoryTurnCount >= 0
      ? finalTurn.baseHistoryTurnCount
      : useLiveTraceStore.getState().baseHistoryTurnCountBySession[
          sessionId
        ];
  if (!finalTurn.userPrompt.trim()) {
    const resolvedBase = resolveDaemonLiveTurnBase(
      queryClient,
      sessionId,
    );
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
        userRefFiles:
          finalTurn.userRefFiles ?? resolvedBase.userRefFiles,
      };
      baseCount = resolvedBase.baseHistoryTurnCount;
    }
  }
  if (typeof baseCount === "number" && baseCount >= 0) {
    finalTurn = {
      ...finalTurn,
      baseHistoryTurnCount: baseCount,
    };
  }
  if (finalTurn.workedDuration) {
    const appStore = useAppStore.getState();
    if (typeof baseCount === "number") {
      appStore.recordTurnDuration(
        sessionId,
        makeTurnDurationKey(baseCount, finalTurn.userPrompt),
        finalTurn.workedDuration,
      );
    } else if (finalTurn.userPrompt.trim()) {
      appStore.recordTurnDuration(
        sessionId,
        makeTurnDurationKey(-1, finalTurn.userPrompt),
        finalTurn.workedDuration,
      );
    }
  }
  useLiveTraceStore.setState((state) => {
    const prevCompleted = state.completedTurnsBySession[sessionId] ?? [];
    const nextCompleted = prevCompleted.some((t) => t.id === finalTurn.id)
      ? prevCompleted.map((t) => (t.id === finalTurn.id ? finalTurn : t))
      : [...prevCompleted, finalTurn].slice(-12);
    return {
      completedTurnsBySession: {
        ...state.completedTurnsBySession,
        [sessionId]: nextCompleted,
      },
    };
  });
  return finalTurn;
}

/**
 * The agent has received a message while it works. In the history, a new turn starts
 * there. So what the agent has said and done before stays above that message.
 */
function startTurnWithReceivedMessage(
  sessionId: string,
  message: Pick<StartSessionLiveTurnInput, "userPrompt" | "userImages">,
  queryClient: QueryClient,
): void {
  batchersBySession.get(sessionId)?.flushNow();
  const before = useLiveTraceStore.getState().liveTurnsBySession[sessionId];
  if (before && (before.userPrompt.trim() || hasAssistantOrWorkContent(before))) {
    keepFinishedTurn(
      sessionId,
      {
        ...before,
        isLive: false,
        activeToolStatus: null,
        connectionPhaseLabel: null,
        showLiveBackgroundPill: false,
        workedDuration: formatDurationSeconds(
          Math.max(1, Math.floor((Date.now() - (before.startedAtMs ?? Date.now())) / 1000)),
        ),
      },
      queryClient,
    );
  }
  startSessionLiveTurn({
    sessionId,
    ...message,
    baseHistoryTurnCount: computeNextBaseHistoryTurnCount(queryClient, sessionId),
  });
}

function getOrCreateBatcher(
  sessionId: string,
  queryClient: QueryClient,
): StreamBatcher<MappedLiveTraceEvent> {
  const existing = batchersBySession.get(sessionId);
  if (existing) return existing;

  const batcher = createStreamBatcher<MappedLiveTraceEvent>((events) => {
    if (events.some((ev) => ev.type === "turn-stopped")) {
      abnormalStopBySession.set(sessionId, true);
    }

    const current =
      useLiveTraceStore.getState().liveTurnsBySession[sessionId] ?? null;
    const deltaAt = pendingDeltaAt.get(sessionId);
    pendingDeltaAt.delete(sessionId);
    const updated = applyTraceEvents(current, events);
    if (!updated) return;

    const hasComplete = events.some((ev) => ev.type === "complete");
    if (hasComplete) {
      const wasAbnormalStop = Boolean(abnormalStopBySession.get(sessionId));
      const nowMs = Date.now();
      if (wasAbnormalStop) {
        lastAbnormalCompletedTurnBySession.set(sessionId, {
          turnId: updated.id,
          atMs: nowMs,
        });
      } else {
        lastAbnormalCompletedTurnBySession.delete(sessionId);
      }
      if (!completedTurnIds.has(updated.id)) {
        const finalTurn = keepFinishedTurn(sessionId, updated, queryClient);
        if (
          finalTurn.swarmActivity &&
          useAppStore.getState().surface !== "swarmTab"
        ) {
          postToHost({
            type: "rayucode.ui.syncSwarmActivity",
            sessionId,
            turnActivity: compactSwarmActivityForSync(
              finalTurn.swarmActivity,
            ) as unknown as Record<string, unknown>,
          });
        }
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
        void queryClient.invalidateQueries({
          queryKey: chatHistoryQueryKey(sessionId),
        });
      }
      useAppStore.getState().endTurnPermissions(sessionId);
      setSessionPendingQuestion(sessionId, null);
      settleSessionTurnQueue(sessionId, wasAbnormalStop);
      clearSessionLiveTurn(sessionId);
      return;
    }

    useLiveTraceStore.setState((state) => ({
      liveTurnsBySession: {
        ...state.liveTurnsBySession,
        [sessionId]: updated,
      },
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [sessionId]: deltaAt === undefined
          ? Date.now()
          : Math.max(deltaAt, state.lastEventAtMsBySession[sessionId] ?? 0),
      },
    }));
  }, FRAME_BATCH_WINDOW_MS);

  batchersBySession.set(sessionId, batcher);
  return batcher;
}

export function processHarnessFrame(
  frame: Record<string, unknown>,
  queryClient: QueryClient,
  fallbackSessionId?: string,
): void {
  const frameSession =
    typeof frame.session_id === "string" ? frame.session_id.trim() : "";
  if (
    !frameSession &&
    (frame.ev === "error" ||
      frame.ev === "turn_stopped" ||
      frame.ev === "turn_aborted")
  ) {
    // Bound session sockets always stamp session_id onto terminal error/stop
    // frames. Ignore sessionless transport disconnects (e.g. a foreign socket
    // closing with "daemon connection closed") so they never abort or clear
    // pending permissions for whichever session happens to be focused.
    return;
  }
  const targetSessionId = frameSession || fallbackSessionId || "";
  if (!targetSessionId) return;

  const todoUpdate = extractTodosFromHarnessFrame(frame, targetSessionId);
  if (todoUpdate) {
    useAppStore.getState().setSessionTodos(todoUpdate.sessionId, todoUpdate.todos);
    return;
  }

  if (frame.ev === "swarm_status") {
    const normalized = normalizeRawSwarmSnapshot(frame, targetSessionId);
    useAppStore.getState().setSessionSwarmSnapshot(targetSessionId, normalized);
    return;
  }

  if (frame.ev === "swarm_message") {
    const msg = normalizeLiveSwarmPushMessage({
      session_id: targetSessionId,
      swarm_id: typeof frame.swarm_id === "string" ? frame.swarm_id : undefined,
      seq: typeof frame.seq === "number" ? frame.seq : undefined,
      kind: typeof frame.kind === "string" ? frame.kind : "dm",
      from_session:
        typeof frame.from_session === "string" ? frame.from_session : "",
      from_name:
        typeof frame.from_name === "string" ? frame.from_name : undefined,
      to_session:
        typeof frame.to_session === "string" ? frame.to_session : undefined,
      to_name: typeof frame.to_name === "string" ? frame.to_name : undefined,
      channel: typeof frame.channel === "string" ? frame.channel : undefined,
      tldr: typeof frame.tldr === "string" ? frame.tldr : undefined,
      message: typeof frame.message === "string" ? frame.message : "",
      timestamp_ms:
        typeof frame.timestamp_ms === "number"
          ? frame.timestamp_ms
          : Date.now(),
    });
    useAppStore.getState().pushSessionSwarmMessage(targetSessionId, msg);
    return;
  }

  if (frame.ev === "permission_resolved") {
    const reqId =
      typeof frame.request_id === "string" ? frame.request_id.trim() : "";
    useAppStore
      .getState()
      .clearPendingPermission(targetSessionId, reqId || undefined);
    return;
  }

  if (frame.ev === "permission_mode_changed") {
    if (typeof frame.mode === "string") {
      const mode = fromHarnessPermissionMode(frame.mode);
      useAppStore.getState().setSessionPrefs(targetSessionId, {
        permissionMode: mode,
      });
      useAppStore
        .getState()
        .clearPendingSessionPrefs(targetSessionId, "permissionMode");
    }
    return;
  }

  if (frame.ev === "soft_interrupt_injected") {
    if (frame.display_role === "system" || frame.display_role === "background_task") return;

    const clientIds = Array.isArray(frame.client_ids)
      ? frame.client_ids.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        )
      : [];
    const store = useAppStore.getState();
    const currentItems = store.midTurnMessagesBySession[targetSessionId] ?? [];
    const matchedSteers = currentItems.filter(
      (item) =>
        item.mode === "steer" &&
        (clientIds.length === 0 || clientIds.includes(item.id)),
    );
    store.markSteersDelivered(targetSessionId, clientIds);
    if (matchedSteers.length > 0) {
      const texts = matchedSteers
        .map((item) => item.text.trim())
        .filter(Boolean);
      const images = matchedSteers
        .flatMap((item) => item.images ?? [])
        .map((image) => ({ name: image.name ?? "Attachment", dataUrl: image.data }));
      if (texts.length > 0) {
        startTurnWithReceivedMessage(
          targetSessionId,
          {
            userPrompt: texts.join("\n\n"),
            ...(images.length > 0 ? { userImages: images } : {}),
          },
          queryClient,
        );
      }
    }
    return;
  }

  if (frame.ev === "soft_interrupts_cancelled") {
    if (Array.isArray(frame.cancelled)) {
      const store = useAppStore.getState();
      for (const id of frame.cancelled) {
        if (typeof id === "string" && id.length > 0) {
          store.removeMidTurnMessage(targetSessionId, id);
        }
      }
    }
    return;
  }

  if (frame.ev === "question_closed") {
    const closedReqId =
      typeof frame.request_id === "string" ? frame.request_id : null;
    const current =
      useLiveTraceStore.getState().pendingQuestionsBySession[targetSessionId] ??
      null;
    if (current && (!closedReqId || current.requestId === closedReqId)) {
      setSessionPendingQuestion(targetSessionId, null);
    }
    return;
  }

  if (frame.ev === "question_request" || frame.ev === "ask_user_question") {
    const reqId = String(frame.request_id ?? `q_${Date.now()}`);
    const mapRawOptions = (rawOpts: unknown[]) =>
      rawOpts.length > 0
        ? rawOpts.map((o, idx) => {
            const obj =
              o && typeof o === "object"
                ? (o as Record<string, unknown>)
                : { title: String(o) };
            return {
              id: String(obj.id ?? `opt_${idx + 1}`),
              key: String(obj.key ?? idx + 1),
              title: String(obj.title ?? obj.label ?? `Option ${idx + 1}`),
              subtitle:
                typeof obj.subtitle === "string"
                  ? obj.subtitle
                  : typeof obj.description === "string"
                    ? obj.description
                    : undefined,
              preview: typeof obj.preview === "string" ? obj.preview : undefined,
              recommended: Boolean(obj.recommended),
            };
          })
        : [
            {
              id: "opt_1",
              key: "1",
              title: "Proceed with recommended defaults",
              recommended: true,
            },
            {
              id: "opt_2",
              key: "2",
              title: "Review changes step-by-step first",
            },
          ];

    const rawQuestions = Array.isArray(frame.questions)
      ? frame.questions.filter(
          (q): q is Record<string, unknown> =>
            Boolean(q) && typeof q === "object" && !Array.isArray(q),
        )
      : [];

    const parsedQuestions: ClarifyingQuestionItem[] =
      rawQuestions.length > 0
        ? rawQuestions.map((q) => ({
            question: String(
              q.question ?? q.prompt ?? "How would you like to proceed?",
            ),
            header: typeof q.header === "string" ? q.header : undefined,
            placeholder:
              typeof q.placeholder === "string" ? q.placeholder : undefined,
            multiSelect: Boolean(q.multiSelect ?? q.multi_select),
            options: mapRawOptions(Array.isArray(q.options) ? q.options : []),
          }))
        : [
            {
              question: String(
                frame.prompt ??
                  frame.question ??
                  "How would you like to proceed?",
              ),
              placeholder:
                typeof frame.placeholder === "string"
                  ? frame.placeholder
                  : undefined,
              multiSelect: Boolean(frame.multiSelect ?? frame.multi_select),
              options: mapRawOptions(
                Array.isArray(frame.options) ? frame.options : [],
              ),
            },
          ];

    const primary = parsedQuestions[0]!;
    setSessionPendingQuestion(targetSessionId, {
      requestId: reqId,
      sessionId: targetSessionId,
      prompt: primary.question,
      placeholder: primary.placeholder,
      multiSelect: primary.multiSelect,
      options: primary.options,
      questions: parsedQuestions,
    });
    return;
  }

  if (frame.ev === "peer_user_message") {
    const rawContent =
      typeof frame.content === "string" ? frame.content.trim() : "";
    const peerProduct = normalizeActiveProduct(
      typeof frame.product === "string" ? frame.product : undefined,
    );
    const { prompt: strippedPrompt, refFiles } =
      extractActiveEditorSelectionFromPrompt(rawContent);
    const displayPrompt = strippedPrompt || rawContent;
    const peerStatus = peerProduct
      ? `From ${formatActiveProductLabel(peerProduct)}...`
      : "Thinking...";
    abnormalStopBySession.delete(targetSessionId);
    awaitingAcceptance.delete(targetSessionId);
    useLiveTraceStore.setState((state) => ({
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [targetSessionId]: Date.now(),
      },
    }));

    const existing =
      useLiveTraceStore.getState().liveTurnsBySession[targetSessionId];
    if (!existing || !existing.isLive) {
      const baseHistoryTurnCount = computeNextBaseHistoryTurnCount(
        queryClient,
        targetSessionId,
      );
      const tracker = getOrCreateTracker(targetSessionId);
      tracker.turnActive = true;
      tracker.turnCompleted = false;
      startSessionLiveTurn({
        sessionId: targetSessionId,
        userPrompt: displayPrompt,
        ...(refFiles ? { userRefFiles: refFiles } : {}),
        activeToolStatus: peerStatus,
        baseHistoryTurnCount,
      });
    } else if (!existing.userPrompt.trim() && displayPrompt) {
      useLiveTraceStore.setState((state) => {
        const current = state.liveTurnsBySession[targetSessionId];
        if (!current) return state;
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
        };
      });
    } else if (
      displayPrompt &&
      existing.userPrompt.trim() !== displayPrompt.trim()
    ) {
      const noteText = peerProduct
        ? `From ${formatActiveProductLabel(peerProduct)}: ${displayPrompt}`
        : displayPrompt;
      const batcher = getOrCreateBatcher(targetSessionId, queryClient);
      batcher.push({ type: "note", text: noteText });
      batcher.flushNow();
    }
    return;
  }

  if (frame.ev === "session_status") {
    const status = typeof frame.status === "string" ? frame.status.trim().toLowerCase() : "";
    if (
      status === "running" ||
      status === "processing" ||
      status === "busy" ||
      status === "generating" ||
      status === "tool_running"
    ) {
      const existing =
        useLiveTraceStore.getState().liveTurnsBySession[targetSessionId];
      if (!existing) {
        const base = resolveDaemonLiveTurnBase(queryClient, targetSessionId);
        startSessionLiveTurn({
          sessionId: targetSessionId,
          userPrompt: base.userPrompt,
          ...(base.userRefFiles ? { userRefFiles: base.userRefFiles } : {}),
          ...(base.userImages ? { userImages: base.userImages } : {}),
          baseHistoryTurnCount: base.baseHistoryTurnCount,
          activeToolStatus:
            status === "tool_running" ? "Running tool..." : "Thinking...",
        });
      } else if (!existing.isLive) {
        useLiveTraceStore.setState((state) => ({
          liveTurnsBySession: {
            ...state.liveTurnsBySession,
            [targetSessionId]: { ...existing, isLive: true },
          },
        }));
      }
    } else if (status === "idle" || status === "cancelled") {
      const existing = useLiveTraceStore.getState().liveTurnsBySession[targetSessionId];
      if (existing?.isLive && awaitingAcceptance.get(targetSessionId) !== existing.id) {
        // An attach/history snapshot can be the first evidence that an unseen turn finished.
        processHarnessFrame({
          ...frame, ev: status === "cancelled" ? "turn_stopped" : "turn_done", session_id: targetSessionId,
        }, queryClient);
      }
    }
    return;
  }

  if (frame.ev === "error") {
    if (
      frame.non_turn === true ||
      frame.reply_to !== undefined ||
      frame.req === "set_model" ||
      frame.req === "set_reasoning_effort" ||
      frame.req === "set_permission_mode"
    ) {
      // Non-turn control requests and pre-send rejections must never
      // abort an active stream or leave a phantom error turn in Chat.
      return;
    }
  }

  const isTerminalFrame =
    frame.ev === "turn_done" ||
    frame.ev === "turn_stopped" ||
    frame.ev === "error";

  if (frame.ev === "turn_stopped" || frame.ev === "error") {
    abnormalStopBySession.set(targetSessionId, true);
  } else if (frame.ev === "turn_start" || frame.ev === "message_accepted") {
    abnormalStopBySession.delete(targetSessionId);
  }

  const isTextDelta =
    frame.ev === "text_delta" ||
    frame.ev === "reasoning_delta" ||
    frame.ev === "thinking_delta";
  const receivedAt = Date.now();
  const publishArrival = () => {
    useLiveTraceStore.setState((state) => ({
      lastEventAtMsBySession: {
        ...state.lastEventAtMsBySession,
        [targetSessionId]: receivedAt,
      },
    }));
  };
  if (!isTextDelta) publishArrival();

  if (
    frame.ev === "turn_start" || frame.ev === "message_accepted" ||
    frame.ev === "connection_phase" || frame.ev === "text_delta" ||
    frame.ev === "reasoning_delta" || frame.ev === "tool_exec"
  ) {
    awaitingAcceptance.delete(targetSessionId);
  }
  if (
    isTerminalFrame &&
    !useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]
  ) {
    const nowMs = Date.now();
    const tracker = getOrCreateTracker(targetSessionId);
    tracker.turnActive = false;
    tracker.turnCompleted = true;
    tracker.stoppedInTurn = true;
    tracker.toolInputs.clear();
    tracker.swarmToolCalls = [];

    const stopReason =
      typeof frame.reason === "string"
        ? frame.reason.trim().toLowerCase()
        : "";
    const isCancelledOrCompletedStop =
      stopReason === "completed" ||
      stopReason === "interrupted" ||
      stopReason === "user_cancel" ||
      stopReason === "cancelled";
    const isAbnormalTerminal =
      frame.ev === "error" ||
      (frame.ev === "turn_stopped" && !isCancelledOrCompletedStop);

    if (isAbnormalTerminal) {
      const incomingNotice = normalizeTurnNotice(frame, {
        stopReason: stopReason || undefined,
      });
      const blocked = extractModelAccessBlockedFromFrame(
        frame,
        incomingNotice.message,
      );
      if (blocked) {
        useAppStore
          .getState()
          .openModelAccessPrompt(
            toModelAccessPromptPayload(
              {
                ...incomingNotice,
                code: blocked.code,
                reason: blocked.code,
                modelCode: blocked.modelCode ?? incomingNotice.modelCode,
                actionUrl: blocked.requestUrl ?? incomingNotice.actionUrl,
                message: blocked.message,
              },
              targetSessionId,
            ),
          );
      }

      const recentAbnormal =
        lastAbnormalCompletedTurnBySession.get(targetSessionId);
      const isPairedFollowUp = Boolean(
        recentAbnormal && nowMs - recentAbnormal.atMs <= 10_000,
      );
      if (isPairedFollowUp && recentAbnormal) {
        useLiveTraceStore.setState((state) => {
          const prevCompleted = state.completedTurnsBySession[targetSessionId] ?? [];
          let changed = false;
          const nextCompleted = prevCompleted.map((turn) => {
            if (turn.id !== recentAbnormal.turnId) return turn;
            changed = true;
            return {
              ...turn,
              turnNotice: mergeTurnNotices(turn.turnNotice, incomingNotice),
            };
          });
          return changed
            ? {
                completedTurnsBySession: {
                  ...state.completedTurnsBySession,
                  [targetSessionId]: nextCompleted,
                },
              }
            : state;
        });
        queryClient.setQueryData<ChatTurnView[]>(
          chatHistoryQueryKey(targetSessionId),
          (prev) => {
            if (!Array.isArray(prev)) return prev;
            let changed = false;
            const next = prev.map((turn) => {
              if (turn.id !== recentAbnormal.turnId) return turn;
              changed = true;
              return {
                ...turn,
                turnNotice: mergeTurnNotices(turn.turnNotice, incomingNotice),
              };
            });
            return changed ? next : prev;
          },
        );
      } else if (!blocked) {
        const toastFingerprint = `${incomingNotice.severity}:${incomingNotice.category}:${incomingNotice.reason ?? incomingNotice.title}`;
        const recentToast =
          lastStandaloneNoticeToastBySession.get(targetSessionId);
        const isDuplicateToast = Boolean(
          recentToast &&
            nowMs - recentToast.atMs <= 10_000 &&
            (recentToast.fingerprint === toastFingerprint ||
              frame.ev === "error" ||
              frame.ev === "turn_stopped"),
        );
        if (!isDuplicateToast) {
          lastStandaloneNoticeToastBySession.set(targetSessionId, {
            fingerprint: toastFingerprint,
            atMs: nowMs,
          });
          showTurnNoticeToast(toast, incomingNotice);
        }
      }
    }

    useAppStore.getState().endTurnPermissions(targetSessionId);
    setSessionPendingQuestion(targetSessionId, null);
    settleSessionTurnQueue(
      targetSessionId,
      frame.ev === "turn_stopped" || frame.ev === "error",
    );
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    void queryClient.invalidateQueries({
      queryKey: chatHistoryQueryKey(targetSessionId),
    });
    return;
  }

  const tracker = getOrCreateTracker(targetSessionId);
  const mapped = mapHarnessFrameToLiveEvents(frame, tracker);
  if (mapped.length === 0) {
    if (isTextDelta) publishArrival();
    if (isTerminalFrame) {
      tracker.toolInputs.clear();
      tracker.swarmToolCalls = [];
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({
        queryKey: chatHistoryQueryKey(targetSessionId),
      });
    }
    return;
  }

  const traceEvents: MappedLiveTraceEvent[] = [];
  for (const ev of mapped) {
    if (ev.type === "model-access-blocked") {
      useAppStore.getState().openModelAccessPrompt(
        toModelAccessPromptPayload(
          normalizeTurnNotice({
            detail_code: ev.code,
            model_code: ev.modelCode,
            request_url: ev.requestUrl,
            message: ev.message,
          }),
          ev.sessionId || targetSessionId,
        ),
      );
      continue;
    }
    if (ev.type === "permission-request") {
      useAppStore.getState().setPendingPermission({
        sessionId: ev.sessionId || targetSessionId,
        requestId: ev.requestId,
        toolName: ev.toolName,
        description: ev.description,
        riskTier: ev.riskTier,
      });
    } else if (ev.type === "model-fallback") {
      toast.info(ev.message);
      traceEvents.push(ev);
    } else {
      traceEvents.push(ev);
    }
  }

  if (traceEvents.length === 0) return;

  if (!useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]) {
    const base = resolveDaemonLiveTurnBase(queryClient, targetSessionId);
    startSessionLiveTurn({
      sessionId: targetSessionId,
      userPrompt: base.userPrompt,
      ...(base.userRefFiles ? { userRefFiles: base.userRefFiles } : {}),
      ...(base.userImages ? { userImages: base.userImages } : {}),
      baseHistoryTurnCount: base.baseHistoryTurnCount,
    });
  }

  if (isTextDelta) pendingDeltaAt.set(targetSessionId, receivedAt);
  const batcher = getOrCreateBatcher(targetSessionId, queryClient);
  for (const ev of traceEvents) {
    batcher.push(ev);
  }
  if (
    traceEvents.some(
      (e) =>
        e.type === "complete" ||
        e.type === "turn-stopped" ||
        e.type === "note" ||
        e.type === "model-fallback",
    )
  ) {
    batcher.flushNow();
  }
}

/** Shows a turn that was running before this page was there. */
export function replayRunningTurn(
  turn: RunningTurnView,
  queryClient: QueryClient,
): void {
  const { prompt, refFiles } = extractActiveEditorSelectionFromPrompt(
    turn.prompt ?? "",
  );
  clearSessionLiveTurn(turn.sessionId);
  startSessionLiveTurn({
    sessionId: turn.sessionId,
    userPrompt: prompt,
    ...(refFiles ? { userRefFiles: refFiles } : {}),
    startedAtMs: turn.startedAtMs,
  });
  for (const frame of turn.frames) processHarnessFrame(frame, queryClient);
}

export function useLiveTraceBridge(fallbackSessionId?: string | null): void {
  const queryClient = useQueryClient();
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const pendingUserTurn = useAppStore((s) => s.pendingUserTurn);
  const effectiveSessionId = activeSessionId ?? fallbackSessionId ?? null;
  const isCurrentSessionStreaming = useLiveTraceStore((s) =>
    Boolean(
      effectiveSessionId && s.liveTurnsBySession[effectiveSessionId]?.isLive,
    ),
  );

  React.useEffect(() => {
    activeBridgeQueryClient = queryClient;
    controllerMountCount += 1;
    if (!activeHarnessUnsub) {
      const stopFrames = onHarnessFrame((frame) => {
        if (!activeBridgeQueryClient) return;
        processHarnessFrame(
          frame,
          activeBridgeQueryClient,
          useAppStore.getState().activeSessionId ?? undefined,
        );
      });
      const stopMessages = onHostMessage((msg) => {
        if (msg.type === "rayucode.turn.replay" && activeBridgeQueryClient) {
          replayRunningTurn(msg.turn, activeBridgeQueryClient);
        }
      });
      activeHarnessUnsub = () => {
        stopFrames();
        stopMessages();
      };
    }
    return () => {
      controllerMountCount = Math.max(0, controllerMountCount - 1);
      if (controllerMountCount === 0) {
        activeHarnessUnsub?.();
        activeHarnessUnsub = null;
        activeBridgeQueryClient = null;
        resetAllLiveTraces();
      }
    };
  }, [queryClient]);

  React.useEffect(() => {
    if (!pendingUserTurn) return;
    if (useAppStore.getState().pendingUserTurn?.id !== pendingUserTurn.id) {
      return;
    }
    startLiveTurnFromOptimistic(pendingUserTurn);
    useAppStore.getState().consumeOptimisticTurn(pendingUserTurn.id);
  }, [pendingUserTurn]);

  React.useEffect(() => {
    useAppStore.getState().setIsStreamActive(isCurrentSessionStreaming);
  }, [isCurrentSessionStreaming]);
}

export function LiveTraceController(): null {
  useLiveTraceBridge();
  return null;
}
