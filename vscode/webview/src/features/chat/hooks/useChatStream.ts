import * as React from "react";
import { toast } from "sonner";
import {
  normalizeTurnNotice,
  refreshContextUsage,
  showTurnNoticeToast,
  toModelAccessPromptPayload,
  type MessageTurnNotice,
} from "@rayu-dev/rayucode-message-ui";
import { createChatTurnReconciler, nextHistorySlot } from "@rayu-dev/rayucode-message-ui/helpers";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  callRpc,
  isVsCodeWebview,
  isSwarmOf,
  makeTurnDurationKey,
  mapHistoryMessagesToTurns,
  onHostMessage,
  requestHarnessAck,
  RpcError,
  useAppStore,
  type ExecutionTurn,
  type HarnessHistoryMessageLike,
  type InlineDiffCardData,
  type MappedLiveTraceEvent,
  type MidTurnMessageItem,
  type PendingPermissionRequest,
  type TraceTimelineItem,
} from "@/lib";
import { requestsFromOtherChats } from "@shared/agentRequests";
import type {
  FileChangesSnapshotView,
  SessionSummaryView,
  TodoItemView,
} from "@shared/vscodeProtocol";

import type {
  ApprovalCardRequest,
  CitationItem,
  ClarifyingQuestionRequest,
  ClarifyingQuestionSubmitMeta,
  ExtendedWorkStepGroup,
} from "../adapter/vscodeMessageAdapter";
import { isPermissionGone } from "../../../../../../electron/shared/agent-permissions.js";
import {
  acknowledgeSessionTurn,
  applyTraceEvents,
  chatHistoryQueryKey,
  discardCompletedTurns,
  clearSessionLiveTurn,
  registerSessionQueueDrainHandler,
  setSessionPendingQuestion,
  settleSessionTurnQueue,
  startSessionLiveTurn,
  toggleCompletedTurnPin,
  useLiveTraceBridge,
  useLiveTraceStore,
} from "./liveTraceStore";

export interface TurnBulletItem {
  id: string;
  title: string;
  body: string;
  citations: CitationItem[];
}

export interface ChatTurnView
  extends Omit<ExecutionTurn, "groups" | "answerBullets"> {
  startedAtMs?: number;
  isLive?: boolean;
  baseHistoryTurnCount?: number;
  compactedNotice?: string;
  modelFallbackNotice?: string;
  turnNotice?: MessageTurnNotice;
  userRefFiles?: string;
  userImages?: Array<{ name: string; dataUrl: string }>;
  userMeta?: string;
  activeToolStatus?: string | null;
  showLiveBackgroundPill?: boolean;
  connectionPhaseLabel?: string | null;
  answerSummaryTitle?: string;
  answerBullets: TurnBulletItem[];
  groups: ExtendedWorkStepGroup[];
  diffCards?: InlineDiffCardData[];
  kvCacheMissReason?: string;
}

export interface SoftInterruptQueueItem {
  id: string;
  text: string;
  urgent?: boolean;
  queuedAtMs: number;
}

const DEFAULT_SAMPLE_TURNS: ChatTurnView[] = [
  {
    id: "turn_vscode_1",
    sessionId: "ses_vscode_shell",
    userPrompt:
      "Inspect the dual-form-factor shell and optimize the ShardStore lookup latency.",
    userRefFiles:
      "vscode/webview/src/features/shell/components/AppShell.tsx:1-60",
    workedDuration: "14s",
    notes: [
      "Inspected the shell layout and coalesced consecutive workspace file reads before benchmarking `lookup.rs`.",
    ],
    groups: [
      {
        id: "wg_explore_1",
        title: "Read files, ran commands",
        steps: [
          {
            id: "step_read_1",
            kind: "read",
            label: "Read",
            files: [
              {
                file: "AppShell.tsx",
                path: "vscode/webview/src/features/shell/components/AppShell.tsx",
                line: 1,
                rangeLabel: "AppShell.tsx:1-60",
              },
            ],
          },
          {
            id: "step_read_2",
            kind: "read",
            label: "Read",
            files: [
              {
                file: "lookup.rs",
                path: "crates/rayu-harness/src/lookup.rs",
                line: 42,
                rangeLabel: "lookup.rs:42-98",
              },
              {
                file: "globals.css",
                path: "vscode/webview/src/styles/globals.css",
                line: 18,
                rangeLabel: "globals.css:18-95",
              },
            ],
          },
          {
            id: "step_cmd_1",
            kind: "command",
            command: "cargo test -p rayu-harness lookup::tests",
            displayCommand: "cargo test -p rayu-harness lookup::tests",
            output:
              "running 6 tests\ntest lookup::tests::fast_path_hit ... ok\ntest lookup::tests::zero_alloc_key ... ok\ntest result: ok. 6 passed; 0 failed; finished in 0.42s",
            exitCode: 0,
            statusLabel: "Success · 0.4s",
            isMono: true,
            toolName: "bash",
            intent: "Run ShardStore lookup unit tests",
          },
        ],
        toolSteps: [
          {
            id: "ts_agentgrep_1",
            toolName: "agentgrep",
            intent: 'Searched "ShardStore::lookup" across crates/ (4 hits)',
            status: "completed",
            durationLabel: "0.2s",
            filePath: "crates/rayu-harness/src/lookup.rs",
            line: 42,
          },
        ],
      },
    ],
    answerIntro:
      "Replaced the secondary hash probe in `crates/rayu-harness/src/lookup.rs:42` with a direct inline slice lookup and verified the dual-form-factor container breakpoints in `vscode/webview/src/features/shell/components/AppShell.tsx:24`.",
    answerSummaryTitle: "Key Changes",
    answerBullets: [
      {
        id: "b_1",
        title: "Zero-allocation hot lookup:",
        body: "Eliminated the temporary `String` clone on cache hits.",
        citations: [
          {
            label: "lookup.rs:42",
            file: "crates/rayu-harness/src/lookup.rs",
            line: 42,
            kind: "code",
          },
        ],
      },
      {
        id: "b_2",
        title: "Quiet 3-Depth Trace:",
        body: "Coalesced consecutive read and search steps into a single expandable line.",
        citations: [
          {
            label: "AppShell.tsx:24",
            file: "vscode/webview/src/features/shell/components/AppShell.tsx",
            line: 24,
            kind: "code",
          },
        ],
      },
    ],
    diffCard: {
      id: "diff_lookup_1",
      file: "crates/rayu-harness/src/lookup.rs",
      additions: 4,
      deletions: 2,
      hint: "Zero-allocation ShardStore slice lookup",
      lines: [
        {
          kind: "context",
          oldLine: 41,
          newLine: 41,
          text: "pub fn lookup(&self, key: &str) -> Option<&ShardEntry> {",
        },
        {
          kind: "del",
          oldLine: 42,
          text: "    let owned = key.to_owned();",
        },
        {
          kind: "del",
          oldLine: 43,
          text: "    self.entries.get(&owned)",
        },
        {
          kind: "add",
          newLine: 42,
          text: "    self.entries.get(key)",
        },
        {
          kind: "context",
          oldLine: 44,
          newLine: 43,
          text: "}",
        },
      ],
    },
    artifacts: [
      {
        kind: "markdown",
        title: "Extension Architecture.md",
        subtitle: "SidePanel specification & token audit",
        pillLabel: "Extension Architecture.md",
        filePath: "vscode/VSCODE_DESIGN.md",
      },
    ],
    timestamp: "2m ago",
    credits: "0.42 cr",
    kvCachePct: 94,
    pinned: false,
  },
];

const EMPTY_COMPLETED_TURNS: ChatTurnView[] = [];
const EMPTY_TODOS: TodoItemView[] = [];

function toChatTurnViews(
  sessionId: string,
  messages: HarnessHistoryMessageLike[],
): ChatTurnView[] {
  return mapHistoryMessagesToTurns(sessionId, messages).map((turn) => ({
    ...turn,
    groups: turn.groups,
    answerBullets: [],
  }));
}

function toReconcilable(turn: ChatTurnView, pinned = turn.pinned) {
  return {
    ...turn,
    pinned,
    answerMarkdown: turn.answerIntro,
    workGroups: turn.groups,
  };
}

function stepsOf(turn: ChatTurnView): TraceTimelineItem[] {
  if (turn.timeline?.length) return turn.timeline;
  const { notes, groups } = turn;
  return Array.from({ length: Math.max(notes.length, groups.length) }).flatMap(
    (_, index): TraceTimelineItem[] => [
      ...(notes[index]
        ? [{ type: "note" as const, id: `note_${index + 1}`, text: notes[index] }]
        : []),
      ...(groups[index]
        ? [{ type: "group" as const, group: groups[index] }]
        : []),
    ],
  );
}

/**
 * A page that comes while the chat works gets the steps so far as a saved turn, and
 * the rest as a live turn without a prompt. To the user it is one turn.
 */
export function joinRunningTurn(turns: ChatTurnView[]): ChatTurnView[] {
  const live = turns.at(-1);
  const saved = turns.at(-2);
  if (!live?.startedAtMs || live.userPrompt.trim()) return turns;
  // Only a turn that has ended knows how long it took.
  if (!saved || saved.startedAtMs || saved.workedDuration) return turns;
  const text = saved.answerIntro.trim();
  const savedSteps = stepsOf(saved).map((step) =>
    step.type === "group" ? step : { ...step, id: `saved_${step.id}` },
  );
  return [
    ...turns.slice(0, -2),
    {
      ...live,
      userPrompt: saved.userPrompt,
      userRefFiles: saved.userRefFiles,
      userImages: saved.userImages,
      userMessageIndex: saved.userMessageIndex,
      notes: [...saved.notes, ...(text ? [text] : []), ...live.notes],
      groups: [...saved.groups, ...live.groups],
      timeline: [
        ...savedSteps,
        ...(text ? [{ type: "note" as const, id: "saved_text", text }] : []),
        ...stepsOf(live),
      ],
      swarmActivity: live.swarmActivity ?? saved.swarmActivity,
    },
  ];
}

const EMPTY_MIDTURN_MESSAGES: MidTurnMessageItem[] = [];

const isChatMissing = (error: unknown): boolean =>
  error instanceof RpcError && error.code === "SESSION_NOT_FOUND";

export interface UseChatStreamOptions {
  sessionId?: string | null;
  initialTurns?: ChatTurnView[];
  initialFileChanges?: FileChangesSnapshotView | null;
  onDrainQueuedMessage?: (item: MidTurnMessageItem) => void | Promise<void>;
}

export interface UseChatStreamResult {
  sessionId: string;
  turns: ChatTurnView[];
  todos: TodoItemView[];
  isStreaming: boolean;
  fileChangesSnapshot: FileChangesSnapshotView | null;
  setFileChangesSnapshot: (snapshot: FileChangesSnapshotView) => void;
  pendingPermission: ApprovalCardRequest | null;
  pendingPermissionQueueCount: number;
  isPermissionSubmitting: boolean;
  pendingQuestion: ClarifyingQuestionRequest | null;
  softInterrupts: SoftInterruptQueueItem[];
  midTurnMessages: MidTurnMessageItem[];
  isQueuePaused: boolean;
  /** First load of this session's saved messages is in progress. */
  isHistoryLoading: boolean;
  /** Saved messages could not be loaded and none are cached. */
  isHistoryError: boolean;
  /** The engine does not have this chat any more. */
  isMissing: boolean;
  retryHistory: () => void;
  rewoundTurnId: string | null;
  sendPrompt: (
    prompt: string,
    opts?: {
      refFiles?: string;
      images?: Array<{ name: string; dataUrl: string }>;
    },
  ) => void;
  pushLiveEvents: (events: MappedLiveTraceEvent[]) => void;
  respondPermission: (
    decision: "allow_once" | "allow_always" | "deny",
    req?: ApprovalCardRequest,
  ) => Promise<void>;
  respondQuestion: (
    answers: Record<string, string>,
    notes?: Record<string, string>,
    meta?: ClarifyingQuestionSubmitMeta,
  ) => Promise<void>;
  dismissQuestion: () => void;
  setPendingQuestion: React.Dispatch<
    React.SetStateAction<ClarifyingQuestionRequest | null>
  >;
  backgroundActiveTool: () => Promise<void>;
  rewindToTurn: (turnId: string) => Promise<void>;
  undoRewind: () => Promise<void>;
  queueSoftInterrupt: (text: string, urgent?: boolean) => Promise<void>;
  cancelSoftInterrupt: (interruptId?: string) => Promise<void>;
  promoteQueuedToSteer: (id: string) => Promise<void>;
  editMidTurnMessage: (id: string) => Promise<void>;
  sendQueuedNow: (id: string) => Promise<void>;
  cancelMidTurnMessage: (id?: string) => Promise<void>;
  forkFromTurn: (turnId: string) => Promise<SessionSummaryView | null>;
  togglePinTurn: (turnId: string, pinned: boolean) => void;
  retryTurn: (turnId: string) => void;
}

/** An agent asks in its own chat or in its main chat. Both show it. */
function usePermissionsFromOtherChats(sessionId: string): PendingPermissionRequest[] {
  const open = useAppStore((s) => s.pendingPermissionsBySession);
  const chat = useAppStore((s) => s.activeChat);
  const swarm = useAppStore((s) => s.activeSwarm);
  return React.useMemo(() => {
    const mainChatId = chat?.sessionId === sessionId ? chat.mainChatId : undefined;
    const agents = isSwarmOf(swarm, sessionId) ? (swarm?.agents ?? []) : [];
    return requestsFromOtherChats(
      { sessionId, mainChatId },
      open,
      (other) => !mainChatId && agents.some((agent) => agent.sessionId === other),
    );
  }, [chat, open, sessionId, swarm]);
}

export function useChatStream(
  options: UseChatStreamOptions = {},
): UseChatStreamResult {
  const queryClient = useQueryClient();
  const storeSessionId = useAppStore((s) => s.activeSessionId);
  const setStorePermission = useAppStore((s) => s.setPendingPermission);
  const clearStorePermission = useAppStore((s) => s.clearPendingPermission);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const setStoreFileChangesSnapshot = useAppStore(
    (s) => s.setFileChangesSnapshot,
  );
  const setStoreSessionTodos = useAppStore((s) => s.setSessionTodos);

  const sessionId =
    options.sessionId ??
    storeSessionId ??
    (!isVsCodeWebview() ? "ses_vscode_shell" : "");

  const ownPermission = useAppStore((s) => {
    if (!sessionId) return null;
    const queue = s.pendingPermissionsBySession[sessionId];
    if (queue && queue.length > 0) return queue[0] ?? null;
    const perSession = s.pendingPermissionBySession[sessionId];
    if (perSession !== undefined) return perSession;
    if (
      s.pendingPermission &&
      (!s.pendingPermission.sessionId ||
        s.pendingPermission.sessionId === sessionId)
    ) {
      return s.pendingPermission;
    }
    return null;
  });
  const ownPermissionCount = useAppStore((s) => {
    if (!sessionId) return 0;
    const queue = s.pendingPermissionsBySession[sessionId];
    if (queue && queue.length > 0) return queue.length;
    return ownPermission ? 1 : 0;
  });
  const otherPermissions = usePermissionsFromOtherChats(sessionId);
  const storePermission = ownPermission ?? otherPermissions[0] ?? null;
  const pendingPermissionQueueCount = ownPermissionCount + otherPermissions.length;
  const [isPermissionSubmitting, setIsPermissionSubmitting] =
    React.useState(false);

  useLiveTraceBridge(sessionId);

  const isMockDemoSession =
    !isVsCodeWebview() && sessionId === "ses_vscode_shell";

  const midTurnMessages = useAppStore((s) =>
    sessionId
      ? (s.midTurnMessagesBySession[sessionId] ?? EMPTY_MIDTURN_MESSAGES)
      : EMPTY_MIDTURN_MESSAGES,
  );
  const isQueuePaused = useAppStore((s) =>
    sessionId ? Boolean(s.pausedQueueSessions[sessionId]) : false,
  );

  const softInterrupts = React.useMemo<SoftInterruptQueueItem[]>(
    () =>
      midTurnMessages.map((item) => ({
        id: item.id,
        text: item.text,
        urgent: false,
        queuedAtMs: item.createdAtMs,
      })),
    [midTurnMessages],
  );

  const storeFileChanges = useAppStore((s) =>
    sessionId ? (s.fileChangesBySession[sessionId] ?? null) : null,
  );
  const [localFileChanges, setLocalFileChanges] =
    React.useState<FileChangesSnapshotView | null>(
      options.initialFileChanges ?? null,
    );

  const setFileChangesSnapshot = React.useCallback(
    (snapshot: FileChangesSnapshotView) => {
      const targetSid = snapshot.sessionId || sessionId;
      if (options.initialFileChanges !== undefined) {
        setLocalFileChanges(snapshot);
      }
      if (targetSid) {
        setStoreFileChangesSnapshot(targetSid, snapshot);
      }
    },
    [options.initialFileChanges, sessionId, setStoreFileChangesSnapshot],
  );

  React.useEffect(() => {
    if (options.initialFileChanges !== undefined) {
      setLocalFileChanges(options.initialFileChanges);
    } else {
      setLocalFileChanges(null);
    }
  }, [options.initialFileChanges, sessionId]);

  React.useEffect(() => {
    if (!sessionId) return;
    return onHostMessage((msg) => {
      if (
        msg.type === "rayucode.fileChanges.updated" &&
        msg.sessionId === sessionId
      ) {
        if (options.initialFileChanges !== undefined) {
          setLocalFileChanges(msg.snapshot);
        }
        setStoreFileChangesSnapshot(msg.sessionId, msg.snapshot);
      } else if (
        msg.type === "rayucode.permission.resolved" &&
        msg.sessionId === sessionId
      ) {
        clearStorePermission(msg.sessionId, msg.requestId);
      }
    });
  }, [clearStorePermission, options.initialFileChanges, sessionId, setStoreFileChangesSnapshot]);

  React.useEffect(() => {
    if (options.initialFileChanges !== undefined) return;
    if (!sessionId) return;
    let cancelled = false;
    const before = useAppStore.getState().fileChangesBySession[sessionId];
    void callRpc("changes.getSessionSummary", { sessionId })
      .then((snapshot) => {
        if (cancelled || useAppStore.getState().fileChangesBySession[sessionId] !== before) return;
        setStoreFileChangesSnapshot(sessionId, snapshot);
      })
      .catch(() => {
        // Offline / unsupported bridge: rely on live events if any
      });
    return () => {
      cancelled = true;
    };
  }, [options.initialFileChanges, sessionId, setStoreFileChangesSnapshot]);

  const fileChangesSnapshot =
    options.initialFileChanges !== undefined
      ? (localFileChanges ?? options.initialFileChanges)
      : storeFileChanges;

  const todos = useAppStore((s) =>
    sessionId ? (s.todosBySession[sessionId] ?? EMPTY_TODOS) : EMPTY_TODOS,
  );
  const sessionTurnDurations = useAppStore((s) =>
    sessionId ? s.turnDurationsBySession[sessionId] : undefined,
  );

  React.useEffect(() => {
    if (!sessionId || isMockDemoSession) return;
    let cancelled = false;
    const todosBefore = useAppStore.getState().todosBySession[sessionId];
    void callRpc("inspector.todos.get", { sessionId })
      .then((res) => {
        if (cancelled || !Array.isArray(res?.todos)) return;
        const state = useAppStore.getState();
        const currentTodos = state.todosBySession[sessionId];
        // Never overwrite fresher live todo_state updates that arrived while RPC was in-flight
        if (currentTodos !== todosBefore) return;
        if (
          res.todos.length > 0 ||
          !currentTodos ||
          state.daemonStatus.state === "connected"
        ) {
          setStoreSessionTodos(sessionId, res.todos);
        }
      })
      .catch(() => {
        // Offline / unsupported bridge: rely on live events if any
      });
    return () => {
      cancelled = true;
    };
  }, [isMockDemoSession, sessionId, setStoreSessionTodos]);

  const liveTurn = useLiveTraceStore((s) =>
    sessionId ? (s.liveTurnsBySession[sessionId] ?? null) : null,
  );
  const completedTurns = useLiveTraceStore((s) =>
    sessionId
      ? (s.completedTurnsBySession[sessionId] ?? EMPTY_COMPLETED_TURNS)
      : EMPTY_COMPLETED_TURNS,
  );
  const baseHistoryTurnCount = useLiveTraceStore((s) =>
    sessionId ? s.baseHistoryTurnCountBySession[sessionId] : undefined,
  );
  const pendingQuestion = useLiveTraceStore((s) =>
    sessionId ? (s.pendingQuestionsBySession[sessionId] ?? null) : null,
  );

  const historyQuery = useQuery({
    queryKey: chatHistoryQueryKey(sessionId),
    queryFn: async () => {
      const res = await callRpc("sessions.history", { sessionId });
      return toChatTurnViews(
        sessionId,
        (res.messages ?? []) as HarnessHistoryMessageLike[],
      );
    },
    enabled:
      options.initialTurns === undefined &&
      Boolean(sessionId) &&
      !isMockDemoSession,
    staleTime: 15_000,
    retry: (failures, error) => !isChatMissing(error) && failures < 2,
  });
  const [pinnedOverrides, setPinnedOverrides] = React.useState<
    Record<string, boolean>
  >({});
  const [rewoundTurnId, setRewoundTurnId] = React.useState<string | null>(null);

  const onDrainQueuedMessageRef = React.useRef(options.onDrainQueuedMessage);
  onDrainQueuedMessageRef.current = options.onDrainQueuedMessage;
  const hasDrainHandler = Boolean(options.onDrainQueuedMessage);

  React.useEffect(() => {
    if (!sessionId || !hasDrainHandler) return;
    return registerSessionQueueDrainHandler(sessionId, (item) =>
      onDrainQueuedMessageRef.current?.(item),
    );
  }, [hasDrainHandler, sessionId]);

  React.useEffect(() => {
    setRewoundTurnId(null);
  }, [sessionId]);

  const baseTurns = React.useMemo(() => {
    if (options.initialTurns) return options.initialTurns;
    if (isMockDemoSession) return DEFAULT_SAMPLE_TURNS;
    return historyQuery.data ?? [];
  }, [historyQuery.data, isMockDemoSession, options.initialTurns]);

  const visibleHistoryTurns = React.useMemo(() => {
    const sliced = rewoundTurnId
      ? (() => {
          const idx = baseTurns.findIndex((t) => t.id === rewoundTurnId);
          return idx >= 0 ? baseTurns.slice(0, idx + 1) : baseTurns;
        })()
      : baseTurns;
    return sliced.map((t, idx) => {
      const cachedDuration =
        !t.workedDuration && sessionTurnDurations
          ? (sessionTurnDurations[makeTurnDurationKey(idx, t.userPrompt)] ??
              (idx === sliced.length - 1
                ? sessionTurnDurations[makeTurnDurationKey(-1, t.userPrompt)]
                : undefined))
          : undefined;
      const pinned = pinnedOverrides[t.id];
      if (pinned === undefined && !cachedDuration) {
        return t;
      }
      return {
        ...t,
        ...(cachedDuration ? { workedDuration: cachedDuration } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
      };
    });
  }, [baseTurns, pinnedOverrides, rewoundTurnId, sessionTurnDurations]);

  const isStreaming = Boolean(liveTurn?.isLive);
  const turnsRef = React.useRef<ChatTurnView[]>([]);

  const pushLiveEvents = React.useCallback(
    (events: MappedLiveTraceEvent[]) => {
      if (!sessionId || events.length === 0) return;

      const traceEvents: MappedLiveTraceEvent[] = [];
      for (const ev of events) {
        if (ev.type === "permission-request") {
          setStorePermission({
            sessionId: ev.sessionId || sessionId,
            requestId: ev.requestId,
            toolName: ev.toolName,
            description: ev.description,
            riskTier: ev.riskTier,
          });
        } else {
          traceEvents.push(ev);
        }
      }
      if (traceEvents.length === 0) return;

      const current =
        useLiveTraceStore.getState().liveTurnsBySession[sessionId] ??
        startSessionLiveTurn({ sessionId, userPrompt: "" });
      const updated = applyTraceEvents(current, traceEvents);
      if (!updated) return;
      if (traceEvents.some((ev) => ev.type === "complete")) {
        const wasAbnormalStop = traceEvents.some(
          (ev) => ev.type === "turn-stopped",
        );
        const baseCount =
          typeof updated.baseHistoryTurnCount === "number" &&
          updated.baseHistoryTurnCount >= 0
            ? updated.baseHistoryTurnCount
            : useLiveTraceStore.getState().baseHistoryTurnCountBySession[
                sessionId
              ];
        const finalTurn =
          typeof baseCount === "number" && baseCount >= 0
            ? { ...updated, baseHistoryTurnCount: baseCount }
            : updated;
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
          const prev = state.completedTurnsBySession[sessionId] ?? [];
          return {
            completedTurnsBySession: {
              ...state.completedTurnsBySession,
              [sessionId]: prev.some((t) => t.id === finalTurn.id)
                ? prev.map((t) => (t.id === finalTurn.id ? finalTurn : t))
                : [...prev, finalTurn].slice(-12),
            },
          };
        });
        settleSessionTurnQueue(sessionId, wasAbnormalStop);
        clearSessionLiveTurn(sessionId);
        return;
      }
      useLiveTraceStore.setState((state) => ({
        liveTurnsBySession: {
          ...state.liveTurnsBySession,
          [sessionId]: updated,
        },
      }));
    },
    [sessionId, setStorePermission],
  );

  const sendPrompt = React.useCallback(
    (
      prompt: string,
      opts?: {
        refFiles?: string;
        images?: Array<{ name: string; dataUrl: string }>;
      },
    ) => {
      const trimmed = prompt.trim();
      const targetSessionId = sessionId;
      if (!trimmed || !targetSessionId) return;

      if (isStreaming) {
        const clientId = `si_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        useAppStore.getState().addMidTurnMessage({
          id: clientId,
          sessionId: targetSessionId,
          mode: "steer",
          text: trimmed,
          createdAtMs: Date.now(),
        });
        void callRpc("sessions.softInterrupt", {
          sessionId: targetSessionId,
          text: trimmed,
          urgent: false,
          clientId,
        }).catch(() => {
          useAppStore
            .getState()
            .removeMidTurnMessage(targetSessionId, clientId);
        });
        return;
      }

      const state = useAppStore.getState();
      const ackPrefs = state.sessionPrefsBySession[targetSessionId];
      const pendingPrefs = state.pendingSessionPrefsBySession[targetSessionId];
      const prefs = { ...ackPrefs, ...pendingPrefs };
      const permissionMode =
        prefs.permissionMode ?? state.defaultPermissionMode;
      const settled =
        useLiveTraceStore.getState().completedTurnsBySession[targetSessionId] ??
        [];
      const submittedTurn = startSessionLiveTurn({
        sessionId: targetSessionId,
        userPrompt: trimmed,
        awaitingAcceptance: true,
        userRefFiles: opts?.refFiles,
        userImages: opts?.images,
        baseHistoryTurnCount: Math.max(
          nextHistorySlot(visibleHistoryTurns.length, settled),
          nextHistorySlot(0, turnsRef.current),
        ),
      });
      if (useAppStore.getState().activeSessionId === targetSessionId) {
        state.setIsStreamActive(true);
      }

      void requestHarnessAck({
        req: "send_message",
        session_id: targetSessionId,
        content: trimmed,
        ...(prefs.modelId ? { model: prefs.modelId } : {}),
        ...(prefs.apiMethod ? { api_method: prefs.apiMethod } : {}),
        ...(prefs.effort ? { effort: prefs.effort } : {}),
        ...(permissionMode ? { permission_mode: permissionMode } : {}),
        ...(prefs.serviceTier ? { service_tier: prefs.serviceTier } : {}),
        ...(opts?.images && opts.images.length > 0 ? { images: opts.images } : {}),
      })
        .then(() => {
          const current = useAppStore.getState();
          current.setSessionPrefs(targetSessionId, {
            ...(prefs.modelId ? { modelId: prefs.modelId } : {}),
            ...(prefs.modelLabel ? { modelLabel: prefs.modelLabel } : {}),
            ...(prefs.apiMethod ? { apiMethod: prefs.apiMethod } : {}),
            ...(prefs.effort ? { effort: prefs.effort } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(prefs.serviceTier ? { serviceTier: prefs.serviceTier } : {}),
          });
          current.clearPendingSessionPrefs(targetSessionId);
        })
        .catch((error) => {
          if (useLiveTraceStore.getState().liveTurnsBySession[targetSessionId]?.id !== submittedTurn.id) return;
          clearSessionLiveTurn(targetSessionId);
          if (useAppStore.getState().activeSessionId === targetSessionId) {
            useAppStore.getState().setIsStreamActive(false);
          }
          const notice = normalizeTurnNotice(error, {
            fallbackMessage: "Rayu could not submit the prompt.",
          });
          if (notice.category === "model_access") {
            useAppStore
              .getState()
              .openModelAccessPrompt(
                toModelAccessPromptPayload(notice, targetSessionId),
              );
            return;
          }
          showTurnNoticeToast(toast, notice);
        })
        .finally(() => acknowledgeSessionTurn(targetSessionId, submittedTurn.id));
    },
    [isStreaming, sessionId, visibleHistoryTurns.length],
  );

  const respondPermission = React.useCallback(
    async (
      decision: "allow_once" | "allow_always" | "deny",
      req?: ApprovalCardRequest,
    ) => {
      // The card shows an agent's question in other words. Keep the original.
      const target =
        req && storePermission?.requestId !== req.requestId ? req : storePermission;
      if (!target) return;
      const targetSid = req?.sessionId ?? target.sessionId ?? sessionId;
      setIsPermissionSubmitting(true);
      clearStorePermission(targetSid, target.requestId);
      try {
        await callRpc("sessions.respondPermission", {
          sessionId: targetSid,
          requestId: target.requestId,
          decision,
        });
      } catch (error) {
        if (isPermissionGone(error)) {
          toast("This question is no longer open.");
          return;
        }
        // Restore pending permission if RPC failed so the user can retry
        setStorePermission(target, targetSid);
      } finally {
        setIsPermissionSubmitting(false);
      }
    },
    [clearStorePermission, sessionId, setStorePermission, storePermission],
  );

  const respondQuestion = React.useCallback(
    async (
      answers: Record<string, string>,
      notes?: Record<string, string>,
      meta?: ClarifyingQuestionSubmitMeta,
    ) => {
      if (!pendingQuestion) return;
      const q = pendingQuestion;
      const targetSid = q.sessionId || sessionId;
      try {
        await callRpc("sessions.respondQuestion", {
          sessionId: targetSid,
          requestId: q.requestId,
          answers,
          ...(notes ? { notes } : {}),
          ...(meta?.selected ? { selected: meta.selected } : {}),
          ...(meta?.declined ? { declined: meta.declined } : {}),
        });
        setSessionPendingQuestion(targetSid, null);
        if (targetSid !== sessionId) {
          setSessionPendingQuestion(sessionId, null);
        }
      } catch {
        // Keep question visible so user can retry on transient transport errors
      }
    },
    [pendingQuestion, sessionId],
  );

  const dismissQuestion = React.useCallback(() => {
    const current = sessionId
      ? (useLiveTraceStore.getState().pendingQuestionsBySession[sessionId] ??
        null)
      : null;
    const targetSid = current?.sessionId || sessionId;
    setSessionPendingQuestion(targetSid, null);
    if (targetSid !== sessionId) {
      setSessionPendingQuestion(sessionId, null);
    }
    if (current) {
      void callRpc("sessions.respondQuestion", {
        sessionId: targetSid,
        requestId: current.requestId,
        answers: {},
        declined: true,
      }).catch(() => {
        // ignore offline errors on decline
      });
    }
  }, [sessionId]);

  const setPendingQuestion = React.useCallback<
    React.Dispatch<React.SetStateAction<ClarifyingQuestionRequest | null>>
  >(
    (updater) => {
      const current = sessionId
        ? (useLiveTraceStore.getState().pendingQuestionsBySession[sessionId] ??
          null)
        : null;
      const next =
        typeof updater === "function" ? updater(current) : updater;
      setSessionPendingQuestion(sessionId, next);
    },
    [sessionId],
  );

  const backgroundActiveTool = React.useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await callRpc("background.backgroundTool", { sessionId });
      if (res && res.ok === false) {
        toast.error("No running foreground tool to move to background.");
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Failed to move tool to background.",
      );
    }
  }, [sessionId]);

  const rewindToTurn = React.useCallback(
    async (turnId: string) => {
      const idx = turnsRef.current.findIndex((t) => t.id === turnId);
      const targetTurn = idx >= 0 ? turnsRef.current[idx] : undefined;
      const messageIndex =
        targetTurn?.userMessageIndex ?? (idx >= 0 ? idx + 1 : undefined);
      const prevRewound = rewoundTurnId;
      setRewoundTurnId(turnId);
      try {
        const res = await callRpc("sessions.rewind", {
          sessionId,
          turnId,
          ...(messageIndex !== undefined ? { messageIndex } : {}),
        });
        if (res && res.ok === false) {
          setRewoundTurnId(prevRewound);
          toast.error(res.message || "Could not rewind session.");
          return;
        }
        // Prune local completed turns after rewind and refresh canonical history
        discardCompletedTurns(sessionId);
        if (sessionId) refreshContextUsage(sessionId);
        if (!options.initialTurns && !isMockDemoSession && sessionId) {
          await queryClient.invalidateQueries({
            queryKey: chatHistoryQueryKey(sessionId),
          });
        }
      } catch (err) {
        setRewoundTurnId(prevRewound);
        toast.error(
          err instanceof Error ? err.message : "Failed to rewind session.",
        );
      }
    },
    [isMockDemoSession, options.initialTurns, queryClient, rewoundTurnId, sessionId],
  );

  const undoRewind = React.useCallback(async () => {
    const prevRewound = rewoundTurnId;
    setRewoundTurnId(null);
    try {
      const res = await callRpc("sessions.rewindUndo", { sessionId });
      if (res && res.ok === false) {
        setRewoundTurnId(prevRewound);
        toast.error(res.message || "Could not undo rewind.");
        return;
      }
    } catch (err) {
      setRewoundTurnId(prevRewound);
      toast.error(
        err instanceof Error ? err.message : "Failed to undo rewind.",
      );
      return;
    }
    if (sessionId) refreshContextUsage(sessionId);
    if (!options.initialTurns && !isMockDemoSession && sessionId) {
      await queryClient.invalidateQueries({
        queryKey: chatHistoryQueryKey(sessionId),
      });
    }
  }, [isMockDemoSession, options.initialTurns, queryClient, rewoundTurnId, sessionId]);

  const queueSoftInterrupt = React.useCallback(
    async (text: string, urgent = false) => {
      const trimmed = text.trim();
      if (!trimmed || !sessionId) return;
      const clientId = `si_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      useAppStore.getState().addMidTurnMessage({
        id: clientId,
        sessionId,
        mode: "steer",
        text: trimmed,
        createdAtMs: Date.now(),
      });
      try {
        await callRpc("sessions.softInterrupt", {
          sessionId,
          text: trimmed,
          urgent,
          clientId,
        });
      } catch {
        useAppStore.getState().removeMidTurnMessage(sessionId, clientId);
      }
    },
    [sessionId],
  );

  const cancelMidTurnMessage = React.useCallback(
    async (id?: string) => {
      if (!sessionId) return;
      const store = useAppStore.getState();
      if (!id) {
        const items = store.midTurnMessagesBySession[sessionId] ?? [];
        const hasSteer = items.some((m) => m.mode === "steer");
        for (const item of items) {
          store.removeMidTurnMessage(sessionId, item.id);
        }
        if (hasSteer) {
          try {
            await callRpc("sessions.cancelSoftInterrupts", { sessionId });
          } catch {
            // ignore offline errors
          }
        }
        return;
      }
      const item = (store.midTurnMessagesBySession[sessionId] ?? []).find(
        (m) => m.id === id,
      );
      store.removeMidTurnMessage(sessionId, id);
      if (!item || item.mode === "steer") {
        try {
          await callRpc("sessions.cancelSoftInterrupts", {
            sessionId,
            interruptId: id,
          });
        } catch {
          // ignore offline errors
        }
      }
    },
    [sessionId],
  );

  const promoteQueuedToSteer = React.useCallback(
    async (id: string) => {
      if (!sessionId) return;
      const store = useAppStore.getState();
      const item = (store.midTurnMessagesBySession[sessionId] ?? []).find(
        (m) => m.id === id && m.mode === "queue",
      );
      if (!item) return;
      store.updateMidTurnMessage(sessionId, id, { mode: "steer" });
      const steerText = item.text.trim() || "[Image attachment]";
      try {
        await callRpc("sessions.softInterrupt", {
          sessionId,
          text: steerText,
          urgent: false,
          clientId: item.id,
          ...(item.images && item.images.length > 0
            ? { images: item.images }
            : {}),
        });
      } catch {
        // Revert back to queue if softInterrupt failed
        useAppStore
          .getState()
          .updateMidTurnMessage(sessionId, id, { mode: "queue" });
      }
    },
    [sessionId],
  );

  const editMidTurnMessage = React.useCallback(
    async (id: string) => {
      if (!sessionId) return;
      const store = useAppStore.getState();
      const item = (store.midTurnMessagesBySession[sessionId] ?? []).find(
        (m) => m.id === id,
      );
      if (!item) return;
      store.removeMidTurnMessage(sessionId, id);
      if (item.mode === "steer") {
        try {
          await callRpc("sessions.cancelSoftInterrupts", {
            sessionId,
            interruptId: id,
          });
        } catch {
          // ignore offline errors
        }
      }
      store.setComposerDraft(sessionId, item.text);
      store.requestComposerFocus();
    },
    [sessionId],
  );

  const sendQueuedNow = React.useCallback(
    async (id: string) => {
      if (!sessionId) return;
      const store = useAppStore.getState();
      const item = (store.midTurnMessagesBySession[sessionId] ?? []).find(
        (m) => m.id === id && m.mode === "queue",
      );
      if (!item) return;
      store.removeMidTurnMessage(sessionId, id);
      store.setQueuePausedForSession(sessionId, false);
      const drain = onDrainQueuedMessageRef.current;
      if (drain) {
        await drain(item);
      } else {
        sendPrompt(item.text, {
          refFiles: item.editorSelection
            ? `${item.editorSelection.relativePath}:${item.editorSelection.lineStart}-${item.editorSelection.lineEnd}`
            : undefined,
          images: item.images?.map((img) => ({
            name: img.name ?? "Attachment",
            dataUrl: img.data,
          })),
        });
      }
    },
    [sendPrompt, sessionId],
  );

  const forkFromTurn = React.useCallback(
    async (turnId: string): Promise<SessionSummaryView | null> => {
      try {
        const res = await callRpc("sessions.fork", {
          sessionId,
          atTurnId: turnId,
        });
        await callRpc("sessions.attach", {
          sessionId: res.session.sessionId,
        }).catch(() => {});
        setActiveSession(res.session.sessionId, res.session.title);
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
        return res.session;
      } catch {
        return null;
      }
    },
    [queryClient, sessionId, setActiveSession],
  );

  const togglePinTurn = React.useCallback(
    (turnId: string, pinned: boolean) => {
      setPinnedOverrides((prev) => ({ ...prev, [turnId]: pinned }));
      toggleCompletedTurnPin(sessionId, turnId, pinned);
    },
    [sessionId],
  );

  const retryTurn = React.useCallback(
    (turnId: string) => {
      const target =
        turnsRef.current.find((t) => t.id === turnId) ??
        visibleHistoryTurns.find((t) => t.id === turnId);
      if (target) {
        sendPrompt(target.userPrompt, {
          refFiles: target.userRefFiles,
          images: target.userImages,
        });
      }
    },
    [sendPrompt, visibleHistoryTurns],
  );

  const reconcilableHistory = React.useMemo(
    () => visibleHistoryTurns.map((turn) => toReconcilable(turn)),
    [visibleHistoryTurns],
  );
  const reconcileTurns = React.useMemo(
    () =>
      createChatTurnReconciler(
        reconcilableHistory,
        options.initialTurns
          ? undefined
          : completedTurns.map((turn) =>
              toReconcilable(turn, pinnedOverrides[turn.id]),
            ),
      ),
    [completedTurns, options.initialTurns, pinnedOverrides, reconcilableHistory],
  );
  const allTurns = React.useMemo(
    () =>
      joinRunningTurn(
        reconcileTurns(
          liveTurn ? toReconcilable(liveTurn, pinnedOverrides[liveTurn.id]) : null,
          baseHistoryTurnCount,
        ),
      ),
    [baseHistoryTurnCount, liveTurn, pinnedOverrides, reconcileTurns],
  );
  turnsRef.current = allTurns;

  return {
    sessionId,
    turns: allTurns,
    todos,
    isStreaming,
    fileChangesSnapshot,
    setFileChangesSnapshot,
    pendingPermission: storePermission,
    pendingPermissionQueueCount,
    isPermissionSubmitting,
    pendingQuestion,
    softInterrupts,
    midTurnMessages,
    isQueuePaused,
    rewoundTurnId,
    isHistoryLoading: historyQuery.data === undefined && historyQuery.isFetching,
    isHistoryError:
      historyQuery.data === undefined &&
      historyQuery.isError &&
      !historyQuery.isFetching,
    isMissing: isChatMissing(historyQuery.error),
    retryHistory: () => void historyQuery.refetch(),
    sendPrompt,
    pushLiveEvents,
    respondPermission,
    respondQuestion,
    dismissQuestion,
    setPendingQuestion,
    backgroundActiveTool,
    rewindToTurn,
    undoRewind,
    queueSoftInterrupt,
    cancelSoftInterrupt: cancelMidTurnMessage,
    promoteQueuedToSteer,
    editMidTurnMessage,
    sendQueuedNow,
    cancelMidTurnMessage,
    forkFromTurn,
    togglePinTurn,
    retryTurn,
  };
}
