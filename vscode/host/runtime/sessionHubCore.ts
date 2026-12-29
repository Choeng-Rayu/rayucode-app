import { clearAttachedSession } from "../../../electron/shared/session-slash-requests.js";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import {
  API_VERSION_MAJOR,
  HarnessError,
  RayuCreditsAccumulator,
  type AppletInstance,
  type PermissionDecision,
  type RayucodeClient,
  type RuntimeCommand,
  type ServerFrame,
  type SessionInfo,
  type SidePanelPage,
  type TodoSnapshot,
} from "@rayu-dev/rayucode-sdk";
import {
  SessionSocketPool,
  WorkspaceRegistry,
  type WorkspaceLedger,
} from "@rayu-dev/rayucode-session-core/host";
import {
  isSwarmOrSubagentToolName,
  isTodoToolEvent,
  normalizeActiveProducts,
  normalizeSessionSource,
  normalizeTodoItems,
  sessionSourceToFilterGroup,
} from "@rayu-dev/rayucode-session-core/client";
import {
  isGlobalRuntimeCommand,
  shouldUseGlobalRuntimeCommand,
  supportsGlobalRuntimeCommands,
} from "../../../electron/shared/runtime-commands.js";
import {
  evictIdlePooledSessions,
  evictPooledSession,
  listPooledClients,
} from "../../../electron/shared/session-pool-compat.js";
import {
  hasAgentEnded,
  isAgentPermission,
  isPermissionGone,
} from "../../../electron/shared/agent-permissions.js";
import { HostDeltaCoalescer } from "../../../electron/shared/host-delta-coalescer.js";
import {
  isDisconnected,
  isWorthAnotherRun,
} from "../../../electron/shared/reconnect.js";
import {
  isChatOfAnotherTool,
  isNeverUsed,
  readableSessionTitle,
} from "../../../electron/shared/session-list-window.js";
import {
  CONNECTION_LOST,
  TurnRecovery,
  type Steer,
} from "../../../electron/shared/turn-recovery.js";
import { readAgentReport } from "../../../packages/message-ui/src/swarm/agent-text.js";
import { endedAgents, noteEndings } from "../../../packages/message-ui/src/swarm/endings.js";
import { assertRayuProviderId } from "../../../electron/shared/rayu-product-auth.js";
import {
  EffortLevelSchema,
  fromHarnessPermissionMode,
  toHarnessPermissionMode,
  type AccountStatusView,
  type AppletStateView,
  type BackgroundProcessView,
  type CacheTtl,
  type ChatInfoView,
  type DaemonStatusView,
  type EffortLevel,
  type ExternalProjectView,
  type FileChangeActionKind,
  type FileChangeActionResultView,
  type FileChangesSnapshotView,
  type FileDiffView,
  type HistoryImageView,
  type HistoryMessageView,
  type HostToWebviewMessage,
  type ImportExternalSessionItemView,
  type ImportSkipView,
  type PendingPermissionView,
  type PermissionModeId,
  type ProjectIconView,
  type RiskTier,
  type RunningTurnView,
  type ServiceTier,
  type SessionHistoryView,
  type SessionPrefsPatch,
  type SessionSourceId,
  type SessionSummaryView,
  type SidePanelPageView,
  type SurfaceKind,
  type SwarmStatusView,
  type TodoItemView,
  type WorkspaceLedgerView,
} from "../../shared/vscodeProtocol.js";
import {
  buildQuestionResponseWire,
  emptyFileChangesSnapshot,
  formatHarnessModelSpec,
  mapRawBackgroundTask,
  mapRawFileChangeActionResponse,
  mapRawFileChangeDiff,
  mapRawFileChangesSnapshot,
  mapRawHistoryMessage,
  mapRawSwarmStatus,
  normalizeHarnessRequestFrame,
  normalizeImageAttachments,
  type RpcCaller,
} from "./featureRouters.js";
import { requestsFromOtherChats } from "../../shared/agentRequests.js";
import { RunningTurns } from "./runningTurns.js";

/** A snapshot of the agents can be older than a question that has just arrived. */
const AGENT_SNAPSHOT_LAG_MS = 3_000;
/** The engine keeps an unused connection for five minutes. */
const PREPARE_AGAIN_AFTER_MS = 60_000;

export const PINNED_SESSIONS_KEY = "rayucode.sessions.pinned";
export const ARCHIVED_SESSIONS_KEY = "rayucode.sessions.archived";
export const PERMISSION_MODES_KEY = "rayucode.sessions.permissionModes";
export const SESSION_PREFS_KEY = "rayucode.sessions.composerPrefs";
export const ACTIVE_SESSION_KEY = "rayucode.sessions.activeSessionId";

export interface StoredSessionComposerPrefs {
  model?: string;
  provider?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionModeId;
  serviceTier?: ServiceTier;
}

function normalizeStoredEffort(raw: unknown): EffortLevel | undefined {
  if (typeof raw !== "string") return undefined;
  const parsed = EffortLevelSchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : undefined;
}

export interface SessionHubWorkspaceFolder {
  name: string;
  fsPath: string;
}

export interface SessionHubMemento {
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): PromiseLike<void> | void;
}

const SYNTHETIC_EXTERNAL_SESSION_RE =
  /^(claude_code|claude_desktop|codex|codex_desktop|cursor|opencode|pi|antigravity):(.+)$/;

export function parseSyntheticExternalSessionId(
  sessionId: string,
): { source: SessionSourceId; externalSessionId: string } | null {
  const match = SYNTHETIC_EXTERNAL_SESSION_RE.exec(sessionId.trim());
  if (!match) return null;
  const source = match[1] as SessionSourceId;
  const externalSessionId = match[2]?.trim() ?? "";
  if (!externalSessionId) return null;
  return { source, externalSessionId };
}

export interface SessionHubHostAdapter {
  workspaceState: SessionHubMemento;
  getWorkspaceFolders(): SessionHubWorkspaceFolder[];
  getDefaultPermissionModeRaw(): string;
  setDefaultPermissionMode?(mode: PermissionModeId): PromiseLike<void> | void;
  onDidChangeWorkspaceFolders?(listener: () => void): { dispose(): void };
  getProjectIcons?(): Record<string, ProjectIconView>;
}

export interface SessionHubBridgeLike extends EventEmitter {
  getStatus(): DaemonStatusView;
  getActiveClient(): RayucodeClient | null;
  ensureConnected(): Promise<RayucodeClient>;
  dialClient(customSocketPath?: string): Promise<RayucodeClient>;
}

export interface SessionHubCoreOptions {
  workspaceRegistry?: WorkspaceRegistry;
  maxIdleClients?: number;
}

interface RegisteredSurface {
  id: string;
  surface: SurfaceKind;
  postMessage: (message: HostToWebviewMessage) => void;
  /** The chat it shows: `null` on a new chat, `undefined` until it has told. */
  chatId?: string | null;
  newChat?: RpcCaller["newChat"];
}

/** What the engine sends once it has a prompt. */
const PROMPT_ACCEPTED = /^(message_accepted|turn_start|\w+_delta|tool_\w+)$/;

const isChatSurface = (surface: RegisteredSurface): boolean =>
  surface.surface !== "swarmTab";

/** Agents of one swarm can share a title. Their label tells them apart. */
function sessionTitle(info: SessionInfo, unnamed = "Untitled session"): string {
  return (
    info.save_label ||
    (info.parent_session_id?.trim() && info.agent_label) ||
    info.title ||
    info.agent_label ||
    unnamed
  );
}

const FILE_EDIT_TOOL_NAMES = new Set([
  "edit",
  "write",
  "multiedit",
  "patch",
  "edit_file",
  "write_file",
  "multi_edit",
  "apply_patch",
  "notebook_edit",
  "notebookedit",
]);

function isFileEditToolEvent(frame: Record<string, unknown>): boolean {
  if (frame.error) return false;
  const rawName =
    typeof frame.tool_name === "string"
      ? frame.tool_name
      : typeof frame.name === "string"
        ? frame.name
        : "";
  const lower = rawName.trim().replace(/^functions\./i, "").toLowerCase();
  if (FILE_EDIT_TOOL_NAMES.has(lower)) return true;
  if (lower !== "batch") return false;
  const rawInput = frame.tool_input ?? frame.input;
  const input =
    rawInput && typeof rawInput === "object"
      ? (rawInput as Record<string, unknown>)
      : null;
  const calls = Array.isArray(input?.tool_calls) ? input.tool_calls : [];
  return calls.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const obj = entry as Record<string, unknown>;
    const subName =
      typeof obj.tool === "string"
        ? obj.tool
        : typeof obj.name === "string"
          ? obj.name
          : "";
    const subLower = subName.trim().replace(/^functions\./i, "").toLowerCase();
    return FILE_EDIT_TOOL_NAMES.has(subLower);
  });
}

const MAX_COMPACT_OUTPUT_TAIL_CHARS = 1_200;
const MAX_COMPACT_TEXT_CHARS = 1_200;
const MAX_COMPACT_PROMPT_CHARS = 800;
const MAX_COMPACT_FILES_TOUCHED = 40;
const MAX_COMPACT_BOARD_EVENTS = 120;
/** The engine cuts them at 400 itself. */
const MAX_COMPACT_BOARD_TEXT_CHARS = 600;

function trimHeadStr(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function trimTailStr(value: string, max: number): string {
  return value.length > max ? `…${value.slice(value.length - max)}` : value;
}

function compactSwarmMemberRecord(entry: unknown): unknown {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const rec = entry as Record<string, unknown>;
  const out: Record<string, unknown> = { ...rec };
  if (typeof out.output_tail === "string" && out.output_tail.length > MAX_COMPACT_OUTPUT_TAIL_CHARS) {
    out.output_tail = trimTailStr(out.output_tail, MAX_COMPACT_OUTPUT_TAIL_CHARS);
  }
  if (typeof out.latest_completion_report === "string") {
    // The engine sends all that the agent wrote. Its report is the end of that.
    out.latest_completion_report = trimHeadStr(
      readAgentReport(out.latest_completion_report).text ||
        out.latest_completion_report,
      MAX_COMPACT_TEXT_CHARS,
    );
  }
  if (typeof out.detail === "string" && out.detail.length > MAX_COMPACT_TEXT_CHARS) {
    out.detail = trimHeadStr(out.detail, MAX_COMPACT_TEXT_CHARS);
  }
  if (typeof out.prompt === "string" && out.prompt.length > MAX_COMPACT_PROMPT_CHARS) {
    out.prompt = trimHeadStr(out.prompt, MAX_COMPACT_PROMPT_CHARS);
  }
  if (Array.isArray(out.files_touched) && out.files_touched.length > MAX_COMPACT_FILES_TOUCHED) {
    out.files_touched = out.files_touched.slice(-MAX_COMPACT_FILES_TOUCHED);
  }
  if (out.runtime && typeof out.runtime === "object" && !Array.isArray(out.runtime)) {
    const rt = { ...(out.runtime as Record<string, unknown>) };
    if (Array.isArray(rt.files_touched) && rt.files_touched.length > MAX_COMPACT_FILES_TOUCHED) {
      rt.files_touched = rt.files_touched.slice(-MAX_COMPACT_FILES_TOUCHED);
    }
    out.runtime = rt;
  }
  return out;
}

function compactSwarmBoardEntry(entry: unknown): unknown {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const rec = entry as Record<string, unknown>;
  const out: Record<string, unknown> = { ...rec };
  if (typeof out.text === "string" && out.text.length > MAX_COMPACT_BOARD_TEXT_CHARS) {
    out.text = trimHeadStr(out.text, MAX_COMPACT_BOARD_TEXT_CHARS);
  }
  if (typeof out.message === "string" && out.message.length > MAX_COMPACT_BOARD_TEXT_CHARS) {
    out.message = trimHeadStr(out.message, MAX_COMPACT_BOARD_TEXT_CHARS);
  }
  if (out.event && typeof out.event === "object" && !Array.isArray(out.event)) {
    const ev = { ...(out.event as Record<string, unknown>) };
    if (typeof ev.message === "string" && ev.message.length > MAX_COMPACT_BOARD_TEXT_CHARS) {
      ev.message = trimHeadStr(ev.message, MAX_COMPACT_BOARD_TEXT_CHARS);
    }
    if (typeof ev.text === "string" && ev.text.length > MAX_COMPACT_BOARD_TEXT_CHARS) {
      ev.text = trimHeadStr(ev.text, MAX_COMPACT_BOARD_TEXT_CHARS);
    }
    out.event = ev;
  }
  return out;
}

/** Files that agents only read are no news, and would push out what the agents said. */
function compactSwarmBoard(board: readonly unknown[]): unknown[] {
  return board
    .filter((entry) => {
      const event = (entry as { event?: { type?: unknown; op?: unknown } } | null)?.event;
      return event?.type !== "file_touch" || !/^read/i.test(String(event.op ?? ""));
    })
    .slice(-MAX_COMPACT_BOARD_EVENTS)
    .map(compactSwarmBoardEntry);
}

function extractSwarmMemberKey(entry: unknown): string | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const rec = entry as Record<string, unknown>;
  for (const field of [rec.session_id, rec.agent_id, rec.id, rec.friendly_name]) {
    if (typeof field === "string" && field.trim()) return field.trim();
  }
  return null;
}

/**
 * Pushes tell what an agent does right now, polls its tasks, report and folder.
 * Each of them keeps what only the other one knows.
 */
export function mergeRawSwarmMembers(
  before: unknown,
  next: unknown,
  isPush: boolean,
): unknown {
  if (!Array.isArray(before) || !Array.isArray(next)) return next;
  type Member = { runtime?: Record<string, unknown>; elapsed_secs?: unknown };
  const known = new Map(before.map((entry) => [extractSwarmMemberKey(entry), entry as Member]));
  return next.map((entry: Member) => {
    const previous = known.get(extractSwarmMemberKey(entry));
    if (!previous) return entry;
    if (!isPush) return { ...entry, runtime: { ...previous.runtime, ...entry.runtime } };
    return {
      ...previous,
      ...entry,
      runtime: entry.runtime ?? {},
      elapsed_secs: entry.runtime?.elapsed_secs ?? previous.elapsed_secs,
    };
  });
}

/**
 * Strips redundant duplicated member arrays and truncates verbose output/board
 * payloads from Rust `/swarm status` raw JSON before holding it in memory or
 * broadcasting it across IPC to chat webviews (~90%+ payload reduction).
 */
export function compactRawSwarmSnapshot(
  raw: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!raw) return null;
  const out: Record<string, unknown> = { ...raw };
  const topMemberKeys = new Set<string>();
  const hasTopMembers = Array.isArray(out.members) && out.members.length > 0;
  if (Array.isArray(out.members)) {
    out.members = out.members.map((entry) => {
      const key = extractSwarmMemberKey(entry);
      if (key) topMemberKeys.add(key);
      return compactSwarmMemberRecord(entry);
    });
  }
  if (Array.isArray(out.subagents)) {
    out.subagents = out.subagents.map(compactSwarmMemberRecord);
  }
  if (Array.isArray(out.board)) out.board = compactSwarmBoard(out.board);
  if (Array.isArray(out.swarms)) {
    out.swarms = out.swarms.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const s = { ...(entry as Record<string, unknown>) };
      if (Array.isArray(s.members)) {
        if (s.member_count === undefined) {
          s.member_count = s.members.length;
        }
        // Only strip `s.members` when EVERY member is already present in
        // top-level `out.members` so secondary swarms never lose their roster.
        const isDuplicatedInTopMembers =
          hasTopMembers &&
          s.members.length > 0 &&
          s.members.every((member) => {
            const key = extractSwarmMemberKey(member);
            return key !== null && topMemberKeys.has(key);
          });
        if (isDuplicatedInTopMembers) {
          delete s.members;
        } else {
          s.members = s.members.map(compactSwarmMemberRecord);
        }
      }
      if (Array.isArray(s.board)) s.board = compactSwarmBoard(s.board);
      return s;
    });
  }
  return out;
}

/** Reading, and changes that are the same when they are made twice. */
const REPEATABLE_REQUESTS =
  /^(archive_session|attach_session|file_status|find_files|get_\w+|list_\w+|patch_config|peek_session|read_file|rename_session|restore_session|search_text|set_\w+)$/;

export class SessionHubCore extends EventEmitter {
  private readonly surfaces = new Map<string, RegisteredSurface>();
  private readonly backgroundTasksBySession = new Map<
    string,
    Map<string, BackgroundProcessView>
  >();
  private readonly streamingBySession = new Map<string, boolean>();
  private readonly sidePanelsBySession = new Map<
    string,
    { pages: SidePanelPageView[]; activePageId?: string }
  >();
  private readonly appletsBySession = new Map<string, AppletStateView[]>();
  private readonly todosBySession = new Map<string, TodoItemView[]>();
  private readonly todoRefreshSeqBySession = new Map<string, number>();
  private readonly lastUserMsgCountBySession = new Map<string, number>();
  private lastPreparedAtMs = -Infinity;
  private readonly lastUserPromptBySession = new Map<string, string>();
  private readonly fileChangesBySession = new Map<
    string,
    FileChangesSnapshotView
  >();
  private readonly sessionInfoCache = new Map<string, SessionInfo>();
  private readonly sessionWorkingDirs = new Map<string, string>();
  private readonly pendingCatalogSessions = new Set<string>();
  private catalogTimer?: ReturnType<typeof setTimeout>;
  private catalogBroadcastAll = false;
  private catalogCredentialsChanged = false;
  private readonly sessionOperations = new Map<string, Promise<unknown>>();
  private readonly appliedTierBySession = new Map<string, ServiceTier>();
  private readonly appliedPermissionBySession = new Map<string, PermissionModeId>();
  private readonly newlyCreatedSessions = new Set<string>();
  private readonly meteredTurnSessions = new Set<string>();
  private readonly creditsAccumulator = new RayuCreditsAccumulator();

  private readonly socketPool: SessionSocketPool<RayucodeClient>;
  private readonly workspaceRegistry: WorkspaceRegistry;
  private readonly ownsWorkspaceRegistry: boolean;
  private workspaceUnsub: (() => void) | null = null;
  private folderWatchDisposable: { dispose(): void } | null = null;
  private readonly workspacesReadyPromise: Promise<WorkspaceLedgerView>;

  /** The chat of the surface that was used last. What exists only once follows it. */
  private activeSessionId: string | undefined;
  /** The active chat before a new chat took its place. */
  private lastChatId: string | undefined;
  private lastUsedSurfaceId: string | undefined;
  private readonly runningTurns = new RunningTurns();
  /** The side bar gets a new page when the user moves it. It keeps its chat. */
  private sidebarChatId?: string | null;
  /** Prompts on their way, and the page they come from. */
  private readonly sendingPrompts = new Map<
    string,
    { content: string; surfaceId?: string }
  >();
  /** Connections that are kept because their chat is on a page. */
  private readonly shownClients = new Map<string, RayucodeClient>();
  private activeModel: string | undefined;
  private activeProvider: string | undefined;
  private activePermissionMode: PermissionModeId;
  private isTurnStreaming = false;
  private backgroundPollTimer: ReturnType<typeof setInterval> | null = null;
  private activeSwarm: SwarmStatusView | null = null;
  private activeSwarmRaw: Record<string, unknown> | null = null;
  private activeSwarmDigest = "";
  private swarmPollTimer: ReturnType<typeof setInterval> | null = null;
  private swarmRefreshInFlight: Promise<SwarmStatusView | null> | null = null;
  private swarmRefreshPendingAfterInFlight = false;
  private readonly swarmToolSessions = new Set<string>();
  private lastEventSwarmRefreshMs = 0;
  private swarmEventRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly frameCoalescer: HostDeltaCoalescer<Record<string, unknown>>;
  private readonly pendingModelBySession = new Map<
    string,
    { modelSpec: string; provider?: string }
  >();
  private readonly pendingEffortBySession = new Map<string, string>();
  private readonly pendingPermissionModeBySession = new Map<
    string,
    PermissionModeId
  >();
  private readonly pendingPermissionsBySession = new Map<
    string,
    PendingPermissionView[]
  >();
  private readonly permissionAskedAtMs = new Map<string, number>();
  private readonly turnRecovery = new TurnRecovery({
    attach: (sessionId) => this.ensureAttachedClient(sessionId),
    isWorking: (sessionId) =>
      this.socketPool.getActiveTurnSessionIds().includes(sessionId) ||
      ["running", "processing"].includes(
        this.sessionInfoCache.get(sessionId)?.status ?? "",
      ),
    markWorking: (sessionId, isWorking) =>
      isWorking
        ? this.socketPool.markTurnActive(sessionId)
        : this.socketPool.markTurnSettled(sessionId),
    show: (frame) =>
      this.ingestFrame(frame as unknown as ServerFrame, frame.session_id),
  });
  private readonly resolvedExternalSessionIds = new Map<string, string>();
  private readonly resolvingExternalSessionPromises = new Map<
    string,
    Promise<string>
  >();
  private readonly appliedModelBySession = new Map<string, string>();
  private readonly appliedEffortBySession = new Map<string, string>();

  constructor(
    protected readonly host: SessionHubHostAdapter,
    protected readonly bridgeManager: SessionHubBridgeLike,
    options: SessionHubCoreOptions = {},
  ) {
    super();
    this.activeSessionId = this.host.workspaceState.get<string>(ACTIVE_SESSION_KEY);
    this.activePermissionMode = this.getDefaultPermissionMode();
    this.frameCoalescer = new HostDeltaCoalescer<Record<string, unknown>>(
      (coalescedFrame) => {
        this.runningTurns.note(coalescedFrame);
        // Never flood dedicated Swarm tabs with chat text/tool delta frames;
        // swarmTab receives typed `rayucode.swarm.snapshot` and `rayucode.swarm.message`.
        this.broadcastToSurfaces(
          {
            type: "rayucode.harness.frame",
            frame: coalescedFrame,
          },
          (surface) => surface.surface !== "swarmTab",
        );
      },
    );

    this.socketPool = new SessionSocketPool<RayucodeClient>({
      maxIdleClients: options.maxIdleClients ?? 6,
      dialClient: async () => {
        if (this.bridgeManager.getStatus().state !== "connected") {
          await this.bridgeManager.ensureConnected();
        }
        try {
          return await this.bridgeManager.dialClient();
        } catch {
          await this.bridgeManager.ensureConnected();
          return this.bridgeManager.dialClient();
        }
      },
      onFrame: (frame, sessionId, client) => {
        if (sessionId && this.turnRecovery.takes(sessionId, frame, client)) return;
        this.ingestFrame(frame as ServerFrame, sessionId);
      },
      onSessionClosed: (sessionId) => {
        if (sessionId) {
          this.streamingBySession.set(sessionId, false);
          this.runningTurns.end(sessionId);
          this.appliedModelBySession.delete(sessionId);
          this.appliedEffortBySession.delete(sessionId);
          this.appliedPermissionBySession.delete(sessionId);
          this.appliedTierBySession.delete(sessionId);
          this.closePermissionsOfChat(sessionId);
          if (sessionId === this.activeSessionId) {
            this.isTurnStreaming = false;
          }
          this.turnRecovery.closed(sessionId);
        }
        this.emit("stateChanged");
      },
      onClientEvicted: (sessionId) => {
        if (sessionId) {
          this.appliedModelBySession.delete(sessionId);
          this.appliedEffortBySession.delete(sessionId);
          this.appliedPermissionBySession.delete(sessionId);
          this.appliedTierBySession.delete(sessionId);
          this.closePermissionsOfChat(sessionId);
        }
      },
      disconnectMessage: CONNECTION_LOST,
    });

    this.ownsWorkspaceRegistry = !options.workspaceRegistry;
    this.workspaceRegistry = options.workspaceRegistry ?? new WorkspaceRegistry();

    this.workspaceUnsub = this.workspaceRegistry.subscribe((event) => {
      this.broadcastWorkspaceLedger(event.ledger);
    });

    if (this.host.onDidChangeWorkspaceFolders) {
      this.folderWatchDisposable = this.host.onDidChangeWorkspaceFolders(() => {
        void this.syncOpenWorkspaceFolders().catch(() => {});
      });
    }

    this.workspacesReadyPromise = this.initializeWorkspaces().catch(() =>
      this.getWorkspaceLedger(),
    );

    this.bridgeManager.on("statusChanged", (status) => {
      if (status.state === "disconnected" || status.state === "error") {
        const livePerSession = new Set(
          this.socketPool.getActiveTurnSessionIds(),
        );
        for (const sid of Array.from(this.streamingBySession.keys())) {
          if (!livePerSession.has(sid)) {
            this.streamingBySession.delete(sid);
          }
        }
        this.isTurnStreaming = Array.from(this.streamingBySession.values()).some(
          Boolean,
        );
      }
      this.broadcast({ type: "rayucode.daemon.statusChanged", status });
      this.emit("stateChanged");
    });

    this.bridgeManager.on("disconnected", () => {
      const livePerSession = new Set(this.socketPool.getActiveTurnSessionIds());
      // Only close all pooled sockets when no dedicated per-session stream is
      // actively running; otherwise preserve healthy in-flight session sockets
      // so long-running turns survive a primary control-channel blip.
      if (livePerSession.size === 0) {
        this.socketPool.closeAll();
        this.streamingBySession.clear();
        this.runningTurns.clear();
        this.appliedModelBySession.clear();
        this.appliedEffortBySession.clear();
        this.appliedPermissionBySession.clear();
        this.appliedTierBySession.clear();
        for (const sessionId of [...this.pendingPermissionsBySession.keys()]) {
          this.closePermissionsOfChat(sessionId);
        }
        this.isTurnStreaming = false;
      } else {
        // Evict idle pooled sockets so they re-dial cleanly against the new
        // bridge after a reload, while keeping active-turn sockets untouched.
        evictIdlePooledSessions(this.socketPool);
        for (const sid of Array.from(this.streamingBySession.keys())) {
          if (!livePerSession.has(sid)) {
            this.streamingBySession.delete(sid);
          }
        }
        this.isTurnStreaming = Array.from(this.streamingBySession.values()).some(
          Boolean,
        );
      }
      this.turnRecovery.closed();
      this.emit("stateChanged");
    });

    this.bridgeManager.on("connected", () => {
      if (this.activeSessionId && !this.socketPool.has(this.activeSessionId)) {
        void this.attachSession(this.activeSessionId).catch(() => {});
      }
      for (const { chatId } of this.surfaces.values()) {
        if (!chatId || chatId === this.activeSessionId) continue;
        if (this.socketPool.has(chatId)) continue;
        void this.attachSession(chatId, { keepActive: true }).catch(() => {});
      }
    });

    this.bridgeManager.on("frame", (frame: ServerFrame) => {
      const sid =
        typeof frame.session_id === "string" ? frame.session_id.trim() : "";
      if (!sid || !this.socketPool.has(sid)) {
        this.ingestFrame(frame, sid || undefined);
      }
    });
  }

  private async initializeWorkspaces(): Promise<WorkspaceLedgerView> {
    const legacyPinnedMap = this.getLegacyPinnedMap();
    const legacyArchivedMap = this.getLegacyArchivedMap();
    const pinnedSessionIds = Object.entries(legacyPinnedMap)
      .filter(([, pinned]) => Boolean(pinned))
      .map(([sid]) => sid);
    const archivedSessionIds = Object.entries(legacyArchivedMap)
      .filter(([, archived]) => Boolean(archived))
      .map(([sid]) => sid);
    const openFolders = this.host.getWorkspaceFolders();

    await this.workspaceRegistry.migrateLegacy({
      sourceKey: "vscode-v1",
      pinnedSessionIds,
      archivedSessionIds,
      workspaces: openFolders.map((folder) => ({
        name: folder.name,
        path: folder.fsPath,
      })),
    });

    for (const folder of openFolders) {
      await this.workspaceRegistry.ensureWorkspace(folder.fsPath, {
        name: folder.name,
        unhide: true,
      });
    }

    return this.getWorkspaceLedger();
  }

  async waitUntilWorkspacesReady(): Promise<WorkspaceLedgerView> {
    return this.workspacesReadyPromise;
  }

  async syncOpenWorkspaceFolders(): Promise<WorkspaceLedgerView> {
    const openFolders = this.host.getWorkspaceFolders();
    let latest: WorkspaceLedger | null = null;
    for (const folder of openFolders) {
      const res = await this.workspaceRegistry.ensureWorkspace(folder.fsPath, {
        name: folder.name,
        unhide: true,
      });
      latest = res.ledger;
    }
    const ledgerView = this.buildWorkspaceLedgerView(
      latest ?? this.workspaceRegistry.getSnapshot(),
    );
    if (latest === null) {
      this.broadcast({
        type: "rayucode.workspaces.ledgerChanged",
        ledger: ledgerView,
      });
    }
    return ledgerView;
  }

  private buildWorkspaceLedgerView(ledger: WorkspaceLedger): WorkspaceLedgerView {
    const openFolders = this.host.getWorkspaceFolders();
    const openFolderPaths = openFolders.map((f) => f.fsPath);
    const primaryPath = openFolderPaths[0];
    const icons = this.host.getProjectIcons?.() ?? {};

    return {
      version: ledger.version,
      updatedAt: ledger.updatedAt,
      workspaces: ledger.workspaces.map((ws) => ({
        ...ws,
        icon: icons[ws.path] ?? icons[ws.canonicalPath],
        isPrimary:
          primaryPath !== undefined &&
          (ws.path === primaryPath || ws.canonicalPath === primaryPath),
      })),
      pinnedSessionIds: [...ledger.pinnedSessionIds],
      archivedSessionIds: [...ledger.archivedSessionIds],
      collapsedWorkspaceIds: [...ledger.collapsedWorkspaceIds],
      manualWorkspaceOrder: [...ledger.manualWorkspaceOrder],
      openFolderPaths,
    };
  }

  private broadcastWorkspaceLedger(ledger: WorkspaceLedger): void {
    const ledgerView = this.buildWorkspaceLedgerView(ledger);
    this.broadcast({
      type: "rayucode.workspaces.ledgerChanged",
      ledger: ledgerView,
    });
    this.emit("workspacesChanged", ledgerView);
  }

  getWorkspaceLedger(): WorkspaceLedgerView {
    return this.buildWorkspaceLedgerView(this.workspaceRegistry.getSnapshot());
  }

  async loadWorkspaceLedger(): Promise<WorkspaceLedgerView> {
    await this.workspacesReadyPromise;
    const ledger = await this.workspaceRegistry.load();
    return this.buildWorkspaceLedgerView(ledger);
  }

  async ensureWorkspace(
    rawPath: string,
    options?: { name?: string; unhide?: boolean },
  ): Promise<WorkspaceLedgerView> {
    const { ledger } = await this.workspaceRegistry.ensureWorkspace(
      rawPath,
      options,
    );
    return this.buildWorkspaceLedgerView(ledger);
  }

  async removeWorkspace(idOrPath: string): Promise<WorkspaceLedgerView> {
    const ledger = await this.workspaceRegistry.removeWorkspace(idOrPath);
    return this.buildWorkspaceLedgerView(ledger);
  }

  async setWorkspaceCollapsed(
    workspaceId: string,
    collapsed: boolean,
  ): Promise<WorkspaceLedgerView> {
    const ledger = await this.workspaceRegistry.setCollapsed(
      workspaceId,
      collapsed,
    );
    return this.buildWorkspaceLedgerView(ledger);
  }

  async attachSessionToWorkspace(
    workspaceIdOrPath: string,
    sessionId: string,
  ): Promise<WorkspaceLedgerView> {
    const ledger = await this.workspaceRegistry.attachSession(
      workspaceIdOrPath,
      sessionId,
    );
    return this.buildWorkspaceLedgerView(ledger);
  }

  async importProjectGroup(
    rawPath: string,
    options: { name?: string; sessionIds: readonly string[] },
  ): Promise<WorkspaceLedgerView> {
    const { ledger } = await this.workspaceRegistry.importProjectGroup(
      rawPath,
      options,
    );
    return this.buildWorkspaceLedgerView(ledger);
  }

  getSocketPool(): SessionSocketPool<RayucodeClient> {
    return this.socketPool;
  }

  getWorkspaceRegistry(): WorkspaceRegistry {
    return this.workspaceRegistry;
  }

  getDefaultPermissionMode(): PermissionModeId {
    return fromHarnessPermissionMode(this.host.getDefaultPermissionModeRaw());
  }

  async setDefaultPermissionMode(
    mode: PermissionModeId,
  ): Promise<{ ok: boolean; mode: PermissionModeId; deferred?: boolean }> {
    await this.host.setDefaultPermissionMode?.(mode);
    if (!this.activeSessionId) {
      this.activePermissionMode = mode;
    }
    this.broadcast({
      type: "rayucode.permission.modeSync",
      mode,
      isDefault: true,
    });
    this.emit("stateChanged");
    return { ok: true, mode };
  }

  broadcastDefaultPermissionModeSync(): void {
    const mode = this.getDefaultPermissionMode();
    if (!this.activeSessionId) {
      this.activePermissionMode = mode;
    }
    this.broadcast({
      type: "rayucode.permission.modeSync",
      mode,
      isDefault: true,
    });
    this.emit("stateChanged");
  }

  getPendingPermissionsSnapshot(): Record<string, PendingPermissionView[]> {
    const snapshot: Record<string, PendingPermissionView[]> = {};
    for (const [sid, list] of this.pendingPermissionsBySession.entries()) {
      if (list.length > 0) {
        snapshot[sid] = [...list];
      }
    }
    return snapshot;
  }

  private recordPendingPermission(perm: PendingPermissionView): void {
    const sid = perm.sessionId;
    if (!sid || !perm.requestId) return;
    const existing = this.pendingPermissionsBySession.get(sid) ?? [];
    const idx = existing.findIndex((item) => item.requestId === perm.requestId);
    const next =
      idx >= 0
        ? existing.map((item, i) => (i === idx ? perm : item))
        : [...existing, perm];
    const askedAtMs = Date.now();
    this.pendingPermissionsBySession.set(
      sid,
      next.map((item) => (item === perm ? { ...perm, askedAtMs } : item)),
    );
    this.permissionAskedAtMs.set(perm.requestId, askedAtMs);
    this.socketPool.markPermissionPending(sid, true);
    this.tellSwarmTabPermissions();
    this.emit("stateChanged");
  }

  /** The swarm tab gets no frames of the chats, but it answers their questions too. */
  private tellSwarmTabPermissions(): void {
    this.broadcastToSurfaces(
      {
        type: "rayucode.permission.openChanged",
        pendingPermissions: this.getPendingPermissionsSnapshot(),
      },
      (surface) => surface.surface === "swarmTab",
    );
  }

  private removePendingPermission(sessionId: string, requestId?: string): void {
    const existing = this.pendingPermissionsBySession.get(sessionId);
    if (!existing || existing.length === 0) {
      if (!requestId) {
        this.socketPool.markPermissionPending(sessionId, false);
      }
      return;
    }
    const next = requestId
      ? existing.filter((item) => item.requestId !== requestId)
      : [];
    if (next.length === 0) {
      this.pendingPermissionsBySession.delete(sessionId);
      this.socketPool.markPermissionPending(sessionId, false);
    } else {
      this.pendingPermissionsBySession.set(sessionId, next);
    }
    this.tellSwarmTabPermissions();
    this.emit("stateChanged");
  }

  private clearPendingPermissionsForSession(sessionId: string): void {
    if (!sessionId) return;
    if (this.pendingPermissionsBySession.has(sessionId)) {
      this.pendingPermissionsBySession.delete(sessionId);
      this.socketPool.markPermissionPending(sessionId, false);
      this.tellSwarmTabPermissions();
    }
  }

  /**
   * The turn of the main agent has ended. Its agents may still wait for
   * answers: keep these questions, and the connection that the engine needs.
   */
  private endTurnPermissions(sessionId: string): void {
    const open = this.pendingPermissionsBySession.get(sessionId) ?? [];
    const waiting = open.filter(isAgentPermission);
    if (waiting.length === 0) {
      this.clearPendingPermissionsForSession(sessionId);
      return;
    }
    this.pendingPermissionsBySession.set(sessionId, waiting);
    this.socketPool.markPermissionPending(sessionId, true);
    this.tellSwarmTabPermissions();
  }

  /** Nobody waits for these answers any more: take them off every page. */
  private closePermission(sessionId: string, requestId: string): void {
    this.removePendingPermission(sessionId, requestId);
    this.permissionAskedAtMs.delete(requestId);
    this.broadcast({
      type: "rayucode.permission.resolved",
      sessionId,
      requestId,
      decision: "deny",
    });
  }

  /** The engine denies open questions when the connection of their chat closes. */
  private closePermissionsOfChat(sessionId: string): void {
    for (const { requestId } of this.pendingPermissionsBySession.get(sessionId) ?? []) {
      this.closePermission(sessionId, requestId);
    }
  }

  private closePermissionsOfEndedAgents(inTeam: SwarmStatusView["agents"]): void {
    const left = endedAgents();
    const leftIds = new Set(left.map((agent) => agent.sessionId));
    const agents = [...inTeam.filter((agent) => !leftIds.has(agent.sessionId ?? "")), ...left];
    const askedBefore = Date.now() - AGENT_SNAPSHOT_LAG_MS;
    for (const [sessionId, open] of [...this.pendingPermissionsBySession]) {
      for (const permission of open) {
        const askedAtMs = this.permissionAskedAtMs.get(permission.requestId) ?? 0;
        if (askedAtMs <= askedBefore && hasAgentEnded(permission, agents)) {
          this.closePermission(sessionId, permission.requestId);
        }
      }
    }
  }

  private clientSupportsPermissionModes(client: RayucodeClient): boolean {
    if (typeof client.supports !== "function") return true;
    return client.supports("permission_modes") || client.supports("permissions");
  }

  async resolveAttachableSessionId(sessionId: string): Promise<string> {
    const trimmed = sessionId.trim();
    if (!trimmed) return trimmed;
    const alreadyMapped = this.resolvedExternalSessionIds.get(trimmed);
    if (alreadyMapped) return alreadyMapped;

    const cached = this.sessionInfoCache.get(trimmed);
    const parsed = parseSyntheticExternalSessionId(trimmed);
    const isUnimportedCached = Boolean(
      cached &&
        cached.imported === false &&
        typeof cached.external_session_id === "string" &&
        cached.external_session_id.trim().length > 0,
    );
    if (!parsed && !isUnimportedCached) {
      return trimmed;
    }

    const inFlight = this.resolvingExternalSessionPromises.get(trimmed);
    if (inFlight) return inFlight;

    const task = (async (): Promise<string> => {
      const source =
        (typeof cached?.source === "string" && cached.source.trim()) ||
        parsed?.source ||
        "claude_code";
      const externalSessionId =
        (typeof cached?.external_session_id === "string" &&
          cached.external_session_id.trim()) ||
        parsed?.externalSessionId ||
        trimmed;
      const res = await this.importExternalSessions([
        {
          source,
          externalSessionId,
          ...(cached?.external_path ? { externalPath: cached.external_path } : {}),
          ...(cached?.working_dir ? { workingDir: cached.working_dir } : {}),
        },
      ]);
      const imported = res.sessions[0];
      if (imported?.sessionId) {
        this.resolvedExternalSessionIds.set(trimmed, imported.sessionId);
        return imported.sessionId;
      }
      const skippedWithExisting = res.skipped.find((s) =>
        Boolean(s.existingSessionId),
      );
      if (skippedWithExisting?.existingSessionId) {
        this.resolvedExternalSessionIds.set(
          trimmed,
          skippedWithExisting.existingSessionId,
        );
        return skippedWithExisting.existingSessionId;
      }
      const skipDetail = res.skipped[0]?.message || res.skipped[0]?.reason;
      throw new HarnessError(
        "not_found",
        skipDetail
          ? `Could not import external session '${trimmed}': ${skipDetail}`
          : `Could not import external session '${trimmed}'. Ensure the RayuCode daemon is up to date and the source transcript exists on disk.`,
      );
    })().finally(() => {
      this.resolvingExternalSessionPromises.delete(trimmed);
    });

    this.resolvingExternalSessionPromises.set(trimmed, task);
    return task;
  }

  getActiveSessionId(): string | undefined {
    return this.activeSessionId;
  }

  getLastChatId(): string | undefined {
    return this.activeSessionId ?? this.lastChatId;
  }

  getSessionWorkingDirForSession(sessionId: string): string | undefined {
    const sid = sessionId.trim();
    if (!sid) return undefined;
    return (
      this.sessionWorkingDirs.get(sid) ??
      this.sessionInfoCache.get(sid)?.working_dir
    );
  }

  getSessionWorkingDir(sessionId?: string): string | undefined {
    if (sessionId !== undefined) {
      return this.getSessionWorkingDirForSession(sessionId);
    }
    if (!this.activeSessionId) return undefined;
    return this.getSessionWorkingDirForSession(this.activeSessionId);
  }

  private canonicalizeDirPath(rawPath: string): string {
    const trimmed = rawPath.trim();
    try {
      return fs.realpathSync(trimmed);
    } catch {
      return path.resolve(trimmed);
    }
  }

  private resolveAvailableWorkspaceCandidates(): string[] {
    const candidates = new Set<string>();
    for (const folder of this.host.getWorkspaceFolders()) {
      if (folder.fsPath?.trim()) {
        candidates.add(this.canonicalizeDirPath(folder.fsPath));
      }
    }
    const ledger = this.workspaceRegistry.getSnapshot();
    for (const ws of ledger.workspaces) {
      if (
        !ws.hidden &&
        !ws.missingOnDisk &&
        (ws.canonicalPath || ws.path)?.trim()
      ) {
        candidates.add(this.canonicalizeDirPath(ws.canonicalPath || ws.path));
      }
    }
    return [...candidates];
  }

  private resolveCreateSessionWorkingDir(
    requestedWorkingDir?: string,
    fallbackToCwd = true,
  ): string | undefined {
    const trimmed = requestedWorkingDir?.trim();
    if (trimmed) {
      try {
        return fs.realpathSync(trimmed);
      } catch {
        return trimmed;
      }
    }
    const candidates = this.resolveAvailableWorkspaceCandidates();
    if (candidates.length > 1) {
      throw new HarnessError(
        "invalid_request",
        "Select a project workspace before starting a session.",
      );
    }
    if (candidates.length === 1) {
      return candidates[0];
    }
    return fallbackToCwd ? process.cwd() : undefined;
  }

  private buildAcknowledgedPrefs(sessionId: string): SessionPrefsPatch {
    const saved = this.getSessionPrefs(sessionId);
    const appliedModel = this.appliedModelBySession.get(sessionId);
    const appliedEffort = normalizeStoredEffort(
      this.appliedEffortBySession.get(sessionId),
    );
    const appliedPermission = this.appliedPermissionBySession.get(sessionId);
    const appliedTier = this.appliedTierBySession.get(sessionId);
    const model = appliedModel ?? saved?.model;
    const provider =
      saved?.provider ?? (model?.startsWith("rayu:") ? "rayu" : undefined);
    const effort = appliedEffort ?? saved?.effort;
    const permissionMode = appliedPermission ?? saved?.permissionMode;
    const serviceTier = appliedTier ?? saved?.serviceTier;
    return {
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
      ...(effort ? { effort } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(serviceTier ? { serviceTier } : {}),
    };
  }

  private buildPendingPrefs(sessionId: string): SessionPrefsPatch {
    const pendingModel = this.pendingModelBySession.get(sessionId);
    const pendingEffort = normalizeStoredEffort(
      this.pendingEffortBySession.get(sessionId),
    );
    const pendingPermission = this.pendingPermissionModeBySession.get(sessionId);
    return {
      ...(pendingModel?.modelSpec ? { model: pendingModel.modelSpec } : {}),
      ...(pendingModel?.provider ? { provider: pendingModel.provider } : {}),
      ...(pendingEffort ? { effort: pendingEffort } : {}),
      ...(pendingPermission ? { permissionMode: pendingPermission } : {}),
    };
  }

  private broadcastSessionPrefsSync(sessionId: string): void {
    if (!sessionId) return;
    this.broadcast({
      type: "rayucode.session.prefsSync",
      sessionId,
      acknowledged: this.buildAcknowledgedPrefs(sessionId),
      pending: this.buildPendingPrefs(sessionId),
    });
  }

  getActiveModel(): string | undefined {
    return this.activeModel;
  }

  getActiveProvider(): string | undefined {
    return this.activeProvider;
  }

  getActivePermissionMode(): PermissionModeId {
    return this.activePermissionMode;
  }

  getIsTurnStreaming(): boolean {
    return this.isTurnStreaming;
  }

  private setTurnStreaming(next: boolean): void {
    if (this.isTurnStreaming === next) return;
    this.isTurnStreaming = next;
    this.emit("stateChanged");
  }

  private setSessionTurnStreaming(
    sessionId: string,
    isFocusedSession: boolean,
    next: boolean,
  ): void {
    if (sessionId) {
      this.streamingBySession.set(sessionId, next);
    }
    if (isFocusedSession) {
      this.setTurnStreaming(next);
    }
    if (sessionId && !next) {
      this.flushPendingNextTurnSettings(sessionId);
    }
  }

  private isSessionTurnActive(sessionId: string): boolean {
    if (!sessionId) return false;
    return (
      Boolean(this.streamingBySession.get(sessionId)) ||
      this.socketPool.getActiveTurnSessionIds().includes(sessionId)
    );
  }

  private isTimeoutError(error: unknown): boolean {
    if (error instanceof HarnessError && error.code === "timeout") {
      return true;
    }
    const msg = error instanceof Error ? error.message : String(error ?? "");
    return /\btimeout\b|timed out/i.test(msg);
  }

  private runSessionOperation<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionOperations.get(sessionId);
    const next = (previous?.catch(() => {}) ?? Promise.resolve()).then(operation);
    this.sessionOperations.set(sessionId, next);
    const cleanup = () => {
      if (this.sessionOperations.get(sessionId) === next) this.sessionOperations.delete(sessionId);
    };
    void next.then(cleanup, cleanup);
    return next;
  }

  private flushPendingNextTurnSettings(sessionId: string): void {
    if (
      !this.pendingModelBySession.has(sessionId) &&
      !this.pendingEffortBySession.has(sessionId) &&
      !this.pendingPermissionModeBySession.has(sessionId)
    ) return;
    void this.runSessionOperation(sessionId, async () => {
      const client = this.socketPool.get(sessionId);
      if (client && !this.isSessionTurnActive(sessionId)) {
        await this.applyNextTurnSettings(sessionId, client, {}, true);
      }
    }).catch(() => {
      // Retain unacknowledged selections for the next explicit submit.
    });
  }

  private async applyNextTurnSettings(
    sessionId: string,
    client: RayucodeClient,
    requested: {
      model?: string;
      provider?: string;
      effort?: string;
      permissionMode?: PermissionModeId;
      serviceTier?: ServiceTier;
    },
    applyDeferred = false,
  ): Promise<void> {
    let prefsDirty = false;
    try {
      const pendingMode = applyDeferred
        ? this.pendingPermissionModeBySession.get(sessionId)
        : undefined;
      const mode = requested.permissionMode ?? pendingMode;
      if (mode) {
        if (this.appliedPermissionBySession.get(sessionId) !== mode) {
          if (this.clientSupportsPermissionModes(client)) {
            await client.setPermissionMode(
              sessionId,
              toHarnessPermissionMode(mode),
            );
          } else if (mode !== "default") {
            throw new HarnessError(
              "unsupported",
              "The engine cannot apply this permission mode.",
            );
          }
          this.appliedPermissionBySession.set(sessionId, mode);
          if (this.activeSessionId === sessionId) this.activePermissionMode = mode;
          await this.saveSessionPrefs(sessionId, { permissionMode: mode });
          this.broadcast({
            type: "rayucode.permission.modeSync",
            sessionId,
            mode,
          });
          prefsDirty = true;
        }
        if (
          requested.permissionMode !== undefined ||
          this.pendingPermissionModeBySession.get(sessionId) === pendingMode
        ) {
          if (this.pendingPermissionModeBySession.delete(sessionId)) {
            prefsDirty = true;
          }
        }
      }

      const pendingModel = applyDeferred
        ? this.pendingModelBySession.get(sessionId)
        : undefined;
      const requestedModel = requested.model?.trim() || undefined;
      const model = requestedModel ?? pendingModel?.modelSpec;
      const provider = requestedModel
        ? requested.provider ?? (model?.startsWith("rayu:") ? "rayu" : undefined)
        : pendingModel?.provider ??
          (model?.startsWith("rayu:") ? "rayu" : undefined);
      const modelChanged = Boolean(
        model &&
          ((!requestedModel && pendingModel) ||
            model !== this.appliedModelBySession.get(sessionId)),
      );
      if (model) {
        if (modelChanged) {
          await client.setModel(sessionId, model);
          this.appliedModelBySession.set(sessionId, model);
          this.appliedEffortBySession.delete(sessionId);
          if (this.activeSessionId === sessionId) {
            this.activeModel = model;
            if (provider) this.activeProvider = provider;
          }
          await this.saveSessionPrefs(sessionId, { model, provider });
          prefsDirty = true;
        }
        if (
          requestedModel !== undefined ||
          this.pendingModelBySession.get(sessionId) === pendingModel
        ) {
          if (this.pendingModelBySession.delete(sessionId)) {
            prefsDirty = true;
          }
        }
      }

      const pendingEffort = applyDeferred
        ? this.pendingEffortBySession.get(sessionId)
        : undefined;
      const requestedEffort = requested.effort?.trim() || undefined;
      const effort = requestedEffort ?? pendingEffort;
      if (effort) {
        if (effort !== this.appliedEffortBySession.get(sessionId)) {
          await client.setReasoningEffort(sessionId, effort);
          this.appliedEffortBySession.set(sessionId, effort);
          const normalized = normalizeStoredEffort(effort);
          if (normalized) {
            await this.saveSessionPrefs(sessionId, { effort: normalized });
          }
          prefsDirty = true;
        }
        if (
          requestedEffort !== undefined ||
          this.pendingEffortBySession.get(sessionId) === pendingEffort
        ) {
          if (this.pendingEffortBySession.delete(sessionId)) {
            prefsDirty = true;
          }
        }
      }

      if (requested.serviceTier) {
        const appliedTier = this.appliedTierBySession.get(sessionId);
        const hasActiveNonAutoTier =
          appliedTier === "priority" ||
          appliedTier === "ultrafast" ||
          appliedTier === "flex";
        if (requested.serviceTier === "auto") {
          if (hasActiveNonAutoTier) {
            await client.runtimeCommand(sessionId, "fast", ["off"]);
            this.appliedTierBySession.set(sessionId, "auto");
            await this.saveSessionPrefs(sessionId, { serviceTier: "auto" });
            prefsDirty = true;
          } else if (appliedTier !== "auto") {
            this.appliedTierBySession.set(sessionId, "auto");
            const prevSaved = this.getSessionPrefs(sessionId)?.serviceTier;
            if (prevSaved && prevSaved !== "auto") {
              await this.saveSessionPrefs(sessionId, { serviceTier: "auto" });
              prefsDirty = true;
            }
          }
        } else if (requested.serviceTier === "off") {
          if (appliedTier !== "off") {
            await client.runtimeCommand(sessionId, "fast", ["off"]);
            this.appliedTierBySession.set(sessionId, "off");
            await this.saveSessionPrefs(sessionId, { serviceTier: "off" });
            prefsDirty = true;
          }
        } else if (modelChanged || appliedTier !== requested.serviceTier) {
          await client.runtimeCommand(sessionId, "fast", [requested.serviceTier]);
          this.appliedTierBySession.set(sessionId, requested.serviceTier);
          await this.saveSessionPrefs(sessionId, {
            serviceTier: requested.serviceTier,
          });
          prefsDirty = true;
        }
      }
    } finally {
      if (prefsDirty) {
        this.broadcastSessionPrefsSync(sessionId);
      }
      this.emit("stateChanged");
    }
  }

  getTotalSessionCredits(): number | undefined {
    return this.creditsAccumulator.totalCredits;
  }

  getBackgroundTasks(sessionId?: string): BackgroundProcessView[] {
    const targetSessionId = sessionId ?? this.activeSessionId;
    if (!targetSessionId) {
      return [];
    }
    return [
      ...(this.backgroundTasksBySession.get(targetSessionId)?.values() ?? []),
    ].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  getSidePanelState(sessionId: string): {
    pages: SidePanelPageView[];
    activePageId?: string;
  } {
    return (
      this.sidePanelsBySession.get(sessionId) ?? {
        pages: [],
        activePageId: undefined,
      }
    );
  }

  closeSidePanelPage(sessionId: string, pageId?: string): void {
    const current = this.sidePanelsBySession.get(sessionId);
    if (!current) return;
    if (!pageId) {
      this.sidePanelsBySession.set(sessionId, {
        pages: [],
        activePageId: undefined,
      });
      return;
    }
    const pages = current.pages.filter((p) => p.id !== pageId);
    const activePageId =
      current.activePageId === pageId ? pages[0]?.id : current.activePageId;
    this.sidePanelsBySession.set(sessionId, { pages, activePageId });
  }

  getApplets(sessionId: string): AppletStateView[] {
    return this.appletsBySession.get(sessionId) ?? [];
  }

  getCachedTodos(sessionId: string): TodoItemView[] {
    return this.todosBySession.get(sessionId) ?? [];
  }

  setCachedTodos(sessionId: string, todos: TodoItemView[]): void {
    this.todosBySession.set(sessionId, todos);
  }

  broadcastTodos(sessionId: string, todos: TodoItemView[]): void {
    this.todosBySession.set(sessionId, todos);
    this.broadcastToSurfaces(
      {
        type: "rayucode.todos.updated",
        sessionId,
        todos,
      },
      (surface) => surface.surface !== "swarmTab",
    );
    this.emit("todosUpdated", { sessionId, todos });
  }

  private clientSupportsTodoState(client: RayucodeClient): boolean {
    if (typeof client.todoState !== "function") {
      return false;
    }
    if (typeof client.supports === "function") {
      return client.supports("todo_state");
    }
    const caps = this.bridgeManager.getStatus().capabilities;
    return caps.length === 0 || caps.includes("todo_state");
  }

  async refreshAndBroadcastTodos(sessionId: string): Promise<TodoItemView[]> {
    // Bump sequence BEFORE any await so a pushed todo_state arriving during
    // session-id resolution or attach supersedes this pull cleanly.
    const preSeq = (this.todoRefreshSeqBySession.get(sessionId) ?? 0) + 1;
    this.todoRefreshSeqBySession.set(sessionId, preSeq);
    const resolvedId = await this.resolveAttachableSessionId(sessionId).catch(
      () => sessionId,
    );
    let seq = preSeq;
    if (resolvedId === sessionId) {
      if (this.todoRefreshSeqBySession.get(sessionId) !== preSeq) {
        return this.todosBySession.get(resolvedId) ?? [];
      }
    } else {
      seq = (this.todoRefreshSeqBySession.get(resolvedId) ?? 0) + 1;
      this.todoRefreshSeqBySession.set(resolvedId, seq);
    }
    try {
      const client = await this.ensureAttachedClient(resolvedId);
      if (!this.clientSupportsTodoState(client)) {
        return this.todosBySession.get(resolvedId) ?? [];
      }
      const snapshot = await client.todoState(resolvedId);
      const todos = this.mapTodoSnapshot(snapshot);
      if (this.todoRefreshSeqBySession.get(resolvedId) === seq) {
        this.broadcastTodos(resolvedId, todos);
      }
      return todos;
    } catch {
      return this.todosBySession.get(resolvedId) ?? [];
    }
  }

  getFileChangesSnapshot(sessionId: string): FileChangesSnapshotView | undefined {
    return this.fileChangesBySession.get(sessionId);
  }

  broadcastFileChanges(
    sessionId: string,
    snapshot: FileChangesSnapshotView,
  ): void {
    this.fileChangesBySession.set(sessionId, snapshot);
    this.broadcastToSurfaces(
      {
        type: "rayucode.fileChanges.updated",
        sessionId,
        snapshot,
      },
      (surface) => surface.surface !== "swarmTab",
    );
    this.emit("fileChangesUpdated", { sessionId, snapshot });
  }

  private clientSupportsFileChanges(client: RayucodeClient): boolean {
    if (typeof client.supports === "function") {
      return client.supports("file_changes");
    }
    return this.bridgeManager.getStatus().capabilities.includes("file_changes");
  }

  private resolveTrackedFilePath(sessionId: string, filePath: string): string {
    const cached = this.fileChangesBySession.get(sessionId);
    const matched = cached?.files.find(
      (f) => f.path === filePath || f.displayPath === filePath,
    );
    return matched?.path ?? filePath;
  }

  async fetchFileChanges(
    sessionId?: string,
    opts?: { throwOnError?: boolean },
  ): Promise<FileChangesSnapshotView | null> {
    const rawSid = sessionId ?? this.activeSessionId;
    if (!rawSid) return null;
    try {
      const sid = await this.resolveAttachableSessionId(rawSid);
      const client = await this.ensureAttachedClient(sid);
      if (!this.clientSupportsFileChanges(client)) {
        return opts?.throwOnError ? null : (this.fileChangesBySession.get(sid) ?? null);
      }
      const raw = await client.getFileChanges(sid);
      const snapshot = mapRawFileChangesSnapshot(raw, sid);
      this.fileChangesBySession.set(sid, snapshot);
      return snapshot;
    } catch (error) {
      if (opts?.throwOnError) throw error;
      return this.fileChangesBySession.get(rawSid) ?? null;
    }
  }

  async getFileChangeDiff(
    sessionId: string,
    filePath: string,
  ): Promise<FileDiffView | null> {
    const sid = await this.resolveAttachableSessionId(sessionId);
    const client = await this.ensureAttachedClient(sid);
    if (!this.clientSupportsFileChanges(client)) {
      return null;
    }
    const targetPath = this.resolveTrackedFilePath(sid, filePath);
    const raw = await client.getFileChangeDiff(sid, targetPath);
    return mapRawFileChangeDiff(raw, filePath);
  }

  async runFileChangeAction(
    sessionId: string,
    action: FileChangeActionKind,
    opts?: { path?: string; force?: boolean },
  ): Promise<FileChangeActionResultView | null> {
    const sid = await this.resolveAttachableSessionId(sessionId);
    const client = await this.ensureAttachedClient(sid);
    if (!this.clientSupportsFileChanges(client)) {
      return null;
    }
    const snapshot = mapRawFileChangesSnapshot(await client.getFileChanges(sid), sid);
    const target = opts?.path === undefined
      ? undefined
      : snapshot.files.find((file) => file.path === opts.path || file.displayPath === opts.path);
    if (snapshot.sessionId !== sid || (opts?.path !== undefined && !target)) {
      return { ok: false, message: "This file has no review snapshot in the selected session." };
    }
    let mapped: FileChangeActionResultView | undefined;
    try {
      const raw = await client.fileChangeAction(sid, action, {
        ...(target ? { path: target.path } : {}),
        ...(opts?.force ? { force: true } : {}),
      });
      mapped = mapRawFileChangeActionResponse(raw, sid);
      if (mapped.snapshot?.sessionId === sid) {
        this.broadcastFileChanges(sid, mapped.snapshot);
      }
      return mapped;
    } finally {
      try {
        const latest = await this.fetchFileChanges(sid, { throwOnError: true });
        if (latest?.sessionId === sid) {
          this.broadcastFileChanges(sid, latest);
        }
      } catch {
        // Never re-broadcast pre-action cached snapshot if fresh readback fails.
      }
    }
  }

  registerSurface(
    id: string,
    surface: SurfaceKind,
    postMessage: (message: HostToWebviewMessage) => void,
  ): { dispose(): void } {
    const chatId = surface === "sidebar" ? this.sidebarChatId : undefined;
    this.surfaces.set(id, {
      id,
      surface,
      postMessage,
      chatId,
      newChat: chatId === null ? {} : undefined,
    });
    return {
      dispose: () => {
        this.surfaces.delete(id);
        if (this.lastUsedSurfaceId === id) this.lastUsedSurfaceId = undefined;
        this.keepShownChatsConnected();
      },
    };
  }

  /** The chat that a surface shows: `null` on a new chat, `undefined` until it has told. */
  getSurfaceChat(surfaceId: string): string | null | undefined {
    return this.surfaces.get(surfaceId)?.chatId;
  }

  setSurfaceChat(surfaceId: string, chatId: string | null): void {
    const surface = this.surfaces.get(surfaceId);
    if (!surface || !isChatSurface(surface) || surface.chatId === chatId) return;
    surface.chatId = chatId;
    surface.newChat = chatId === null ? {} : undefined;
    if (surface.surface === "sidebar") this.sidebarChatId = chatId;
    this.keepShownChatsConnected();
    const chat = chatId ? this.getChatInfo(chatId) : undefined;
    if (chat) this.postToSurface(surfaceId, { type: "rayucode.chat.changed", chat });
    if (surfaceId === this.lastUsedSurfaceId) this.setActiveChat(chatId ?? undefined);
    this.syncBackgroundPollTimer();
  }

  /** The page behind a call. One that has not told its chat yet counts as the active chat. */
  getCaller(surfaceId: string): RpcCaller | undefined {
    const surface = this.surfaces.get(surfaceId);
    if (!surface || surface.chatId === undefined) return undefined;
    return { chatId: surface.chatId ?? undefined, newChat: surface.newChat };
  }

  getLastUsedSurfaceId(): string | undefined {
    return this.lastUsedSurfaceId;
  }

  /** The user works in this surface now. */
  useSurface(surfaceId: string): void {
    const surface = this.surfaces.get(surfaceId);
    if (!surface || !isChatSurface(surface)) return;
    this.lastUsedSurfaceId = surfaceId;
    if (surface.chatId !== undefined) this.setActiveChat(surface.chatId ?? undefined);
  }

  private isShown(chatId: string): boolean {
    for (const surface of this.surfaces.values()) {
      if (surface.chatId === chatId) return true;
    }
    return false;
  }

  private setActiveChat(chatId: string | undefined): void {
    if (this.activeSessionId === chatId) return;
    if (!chatId) this.lastChatId = this.activeSessionId;
    this.activeSessionId = chatId;
    this.socketPool.setFocusedSession(chatId ?? null);
    const prefs = chatId ? this.buildAcknowledgedPrefs(chatId) : {};
    this.activeModel = prefs.model;
    this.activeProvider = prefs.provider;
    this.activePermissionMode =
      prefs.permissionMode ?? this.getDefaultPermissionMode();
    this.isTurnStreaming = chatId ? this.isSessionTurnActive(chatId) : false;
    if (chatId) {
      void Promise.resolve(
        this.host.workspaceState.update(ACTIVE_SESSION_KEY, chatId),
      ).catch(() => {});
    }
    this.emit("stateChanged");
  }

  /** Chats that are on a page stay connected, also while nothing happens in them. */
  private keepShownChatsConnected(): void {
    for (const [chatId, client] of this.shownClients) {
      if (this.isShown(chatId) && this.socketPool.get(chatId) === client) continue;
      this.socketPool.unpinClient(client);
      this.shownClients.delete(chatId);
    }
    for (const { chatId } of this.surfaces.values()) {
      const client = chatId ? this.socketPool.get(chatId) : undefined;
      if (!chatId || !client || this.shownClients.has(chatId)) continue;
      this.socketPool.pinClient(client);
      this.shownClients.set(chatId, client);
    }
  }

  getRunningTurn(chatId: string): RunningTurnView | undefined {
    return this.runningTurns.view(chatId);
  }

  private showRunningTurn(chatId: string): void {
    const turn = this.runningTurns.view(chatId);
    if (!turn) return;
    this.broadcastToSurfaces(
      { type: "rayucode.turn.replay", turn },
      (surface) => surface.chatId === chatId,
    );
  }

  /** The chat waits for the user: for a permission or for an answer. */
  needsAnswer(chatId: string): boolean {
    return this.asksPermission(chatId) || this.runningTurns.hasQuestion(chatId);
  }

  /** In the chat itself, or for it in another one. */
  private asksPermission(chatId: string): boolean {
    if ((this.pendingPermissionsBySession.get(chatId)?.length ?? 0) > 0) return true;
    if (this.pendingPermissionsBySession.size === 0) return false;
    return (
      requestsFromOtherChats(
        { sessionId: chatId, mainChatId: this.getChatInfo(chatId)?.mainChatId },
        Object.fromEntries(this.pendingPermissionsBySession),
        (other) => this.getChatInfo(other)?.mainChatId === chatId,
      ).length > 0
    );
  }

  isAnyChatWorking(): boolean {
    return [...this.streamingBySession.values()].some(Boolean);
  }

  getPermissionModeOf(chatId: string | undefined): PermissionModeId {
    return (
      (chatId ? this.buildAcknowledgedPrefs(chatId).permissionMode : undefined) ??
      this.getDefaultPermissionMode()
    );
  }

  getChatInfo(chatId: string): ChatInfoView | undefined {
    const info = this.sessionInfoCache.get(chatId);
    if (!info) return undefined;
    const mainChatId = this.mainChatOf(info);
    return {
      sessionId: chatId,
      title: readableSessionTitle(sessionTitle(info, "New chat")),
      ...(mainChatId ? { mainChatId } : {}),
    };
  }

  /** An agent can be started by an agent. The main chat is the one above all of them. */
  private mainChatOf(info: SessionInfo): string | undefined {
    const passed = new Set([info.session_id]);
    let above = info.parent_session_id?.trim();
    let main: string | undefined;
    while (above && !passed.has(above)) {
      passed.add(above);
      main = above;
      above = this.sessionInfoCache.get(above)?.parent_session_id?.trim();
    }
    return main;
  }

  private rememberSessionInfo(info: SessionInfo): void {
    const before = this.getChatInfo(info.session_id);
    this.sessionInfoCache.set(info.session_id, info);
    if (info.working_dir) {
      this.sessionWorkingDirs.set(info.session_id, info.working_dir);
    }
    const chat = this.getChatInfo(info.session_id);
    if (
      !chat ||
      (before?.title === chat.title && before.mainChatId === chat.mainChatId)
    ) {
      return;
    }
    this.broadcastToSurfaces(
      { type: "rayucode.chat.changed", chat },
      (surface) => surface.chatId === chat.sessionId,
    );
    this.emit("chatChanged", chat);
  }

  /** The engine names a chat after its first message, and tells nobody. */
  async refreshChatInfo(chatId: string): Promise<void> {
    const client = this.socketPool.get(chatId);
    if (!client) return;
    const newest = await client.listSessions({ includeArchived: true, limit: 20 });
    for (const info of newest) this.rememberSessionInfo(info);
  }

  /** An answer from one page closes the question on all of them. */
  questionAnswered(chatId: string, requestId: string): void {
    this.ingestFrame({
      ev: "question_closed",
      session_id: chatId,
      request_id: requestId,
    } as unknown as ServerFrame);
  }

  broadcast(message: HostToWebviewMessage): void {
    for (const surface of this.surfaces.values()) {
      try {
        surface.postMessage(message);
      } catch {
        // ignore disposed surface
      }
    }
  }

  broadcastToSurfaces(
    message: HostToWebviewMessage,
    predicate: (surface: RegisteredSurface) => boolean,
  ): void {
    for (const surface of this.surfaces.values()) {
      if (!predicate(surface)) continue;
      try {
        surface.postMessage(message);
      } catch {
        // ignore disposed surface
      }
    }
  }

  postToSurface(surfaceId: string, message: HostToWebviewMessage): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) return false;
    try {
      surface.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }

  broadcastAccountChanged(account: AccountStatusView): void {
    this.broadcast({
      type: "rayucode.account.changed",
      account,
    });
  }

  async notifyDaemonAuthChanged(provider = "rayu"): Promise<void> {
    const canonical = assertRayuProviderId(provider);
    const attachedClient = this.activeSessionId
      ? this.socketPool.get(this.activeSessionId)
      : undefined;
    const clients = new Set<RayucodeClient>();
    const controlClient = this.bridgeManager.getActiveClient();
    if (controlClient) clients.add(controlClient);
    if (attachedClient) clients.add(attachedClient);
    for (const pooled of listPooledClients(this.socketPool)) {
      clients.add(pooled);
    }
    if (clients.size > 0) {
      await Promise.allSettled(
        Array.from(clients).map((client) => client.notifyAuthChanged(canonical)),
      );
      if (this.activeSessionId && attachedClient) {
        await attachedClient
          .runtimeCommand(this.activeSessionId, "refresh_model_list", [])
          .catch(() => {});
      }
    }
    this.notifyCatalogChanged(undefined, true);
  }

  async setDaemonApiKey(provider: string, apiKey: string): Promise<void> {
    const canonical = assertRayuProviderId(provider);
    const client =
      (this.activeSessionId
        ? this.socketPool.get(this.activeSessionId)
        : undefined) ?? this.bridgeManager.getActiveClient();
    if (!client) return;
    await client.setApiKey(canonical, apiKey);
    this.notifyCatalogChanged(undefined, true);
  }

  async clearDaemonApiKey(provider: string): Promise<void> {
    const canonical = assertRayuProviderId(provider);
    const client =
      (this.activeSessionId
        ? this.socketPool.get(this.activeSessionId)
        : undefined) ?? this.bridgeManager.getActiveClient();
    if (!client) return;
    await client.clearApiKey(canonical);
    this.notifyCatalogChanged(undefined, true);
  }

  async logoutDaemonProvider(provider: string): Promise<void> {
    const canonical = assertRayuProviderId(provider);
    const sid = this.activeSessionId;
    if (!sid) return;
    await this.runtimeCommand("logout", [canonical, "confirm"], sid);
    this.notifyCatalogChanged(undefined, true);
  }

  /**
   * Return the pooled client for `sessionId` (or the focused session) if bound,
   * otherwise the primary control client.
   */
  async getClient(sessionId?: string): Promise<RayucodeClient> {
    if (sessionId) {
      const pooled = this.socketPool.get(sessionId);
      if (pooled) return pooled;
    }
    if (this.activeSessionId) {
      const focused = this.socketPool.get(this.activeSessionId);
      if (focused) return focused;
    }
    return this.bridgeManager.ensureConnected();
  }

  /**
   * Return a client guaranteed to be attached to `sessionId` (or the active session),
   * attaching on demand via the session socket pool so `REQUIRES_ATTACH` RPCs never
   * fail with `unknown_session` on unattached or evicted sockets.
   */
  async ensureAttachedClient(sessionId?: string): Promise<RayucodeClient> {
    const target = sessionId ?? this.activeSessionId;
    if (target) {
      return this.ensureSessionClient(target);
    }
    return this.bridgeManager.ensureConnected();
  }

  /** A chat got a connection of its own. */
  private chatConnected(info: SessionInfo): void {
    this.rememberSessionInfo(info);
    this.keepShownChatsConnected();
    const status = (info.status ?? "").toLowerCase();
    const isRunning =
      status === "running" || status === "processing" || status === "busy";
    this.streamingBySession.set(info.session_id, isRunning);
    if (!isRunning) return;
    this.runningTurns.join(info.session_id);
    this.showRunningTurn(info.session_id);
  }

  private async ensureSessionClient(sessionId: string): Promise<RayucodeClient> {
    const resolvedId = await this.resolveAttachableSessionId(sessionId);
    const existing = this.socketPool.get(resolvedId);
    if (existing) return existing;

    return this.runSessionOperation(resolvedId, async () => {
      const already = this.socketPool.get(resolvedId);
      if (already) return already;
      const { client, reused } = await this.socketPool.acquireForSession(resolvedId);
      if (!reused) {
        try {
          const attached = await client.attachSession(resolvedId);
          this.socketPool.register(attached.session_id, client);
          this.chatConnected(attached);
          const savedPrefs = this.getSessionPrefs(attached.session_id);
          const desiredMode =
            savedPrefs?.permissionMode ?? this.getDefaultPermissionMode();
          if (
            (savedPrefs?.permissionMode !== undefined ||
              desiredMode !== "default") &&
            this.clientSupportsPermissionModes(client)
          ) {
            await client
              .setPermissionMode(
                attached.session_id,
                toHarnessPermissionMode(desiredMode),
              )
              .then(() => {
                this.appliedPermissionBySession.set(
                  attached.session_id,
                  desiredMode,
                );
              })
              .catch(() => {});
          }
        } catch (err) {
          try {
            client.close();
          } catch {
            // ignore close errors on failed attach
          }
          throw err;
        }
      }
      return client;
    });
  }

  public notifyCatalogChanged(
    sessionId?: string,
    credentialsChanged = false,
  ): void {
    this.publishCatalogChange(sessionId, credentialsChanged);
  }

  private publishCatalogChange(sessionId?: string, credentialsChanged = false): void {
    const trimmed = sessionId?.trim();
    if (!trimmed) {
      this.catalogBroadcastAll = true;
    } else {
      this.pendingCatalogSessions.add(trimmed);
      if (this.pendingCatalogSessions.size > 1) {
        this.catalogBroadcastAll = true;
      }
    }
    this.catalogCredentialsChanged ||= credentialsChanged;
    if (this.catalogTimer) return;
    this.catalogTimer = setTimeout(() => {
      this.catalogTimer = undefined;
      const sessionIds = this.catalogBroadcastAll
        ? []
        : [...this.pendingCatalogSessions];
      this.pendingCatalogSessions.clear();
      this.catalogBroadcastAll = false;
      const credentialsChanged = this.catalogCredentialsChanged;
      this.catalogCredentialsChanged = false;
      this.broadcast({ type: "rayucode.models.changed", sessionIds, credentialsChanged });
    }, 40);
    this.catalogTimer.unref?.();
  }

  private ingestFrame(rawFrame: ServerFrame, boundSessionId?: string): void {
    const rawSid =
      typeof rawFrame.session_id === "string" ? rawFrame.session_id.trim() : "";
    const resolvedSessionId = rawSid || boundSessionId || "";
    const frame: ServerFrame =
      resolvedSessionId && !rawSid
        ? ({ ...rawFrame, session_id: resolvedSessionId } as ServerFrame)
        : rawFrame;

    // Session-bound sockets always stamp session_id via SessionSocketPool.
    // An unsolicited sessionless error/stop (e.g. "daemon connection closed"
    // from an unbound or one-shot control socket) must never terminate or
    // broadcast onto whichever unrelated session happens to be focused.
    if (
      !resolvedSessionId &&
      frame.reply_to === undefined &&
      (frame.ev === "error" ||
        frame.ev === "turn_stopped" ||
        frame.ev === "turn_aborted")
    ) {
      return;
    }

    this.emit("harnessFrame", frame);

    const isFocusedSession =
      !resolvedSessionId ||
      resolvedSessionId === this.activeSessionId ||
      // No chat is known yet. A new chat on a page is something else.
      (!this.activeSessionId && !this.lastUsedSurfaceId);

    this.tellOtherPages(resolvedSessionId, frame);

    switch (frame.ev) {
      case "message_accepted":
      case "peer_user_message":
      case "turn_start":
      case "text_delta":
      case "reasoning_delta":
      case "thinking_delta":
      case "tool_start":
      case "tool_exec":
      case "tool_call":
      case "soft_interrupt_injected": {
        this.setSessionTurnStreaming(resolvedSessionId, isFocusedSession, true);
        const toolName =
          typeof frame.tool_name === "string"
            ? frame.tool_name
            : typeof frame.name === "string"
              ? frame.name
              : "";
        if (
          toolName &&
          (isSwarmOrSubagentToolName(toolName) ||
            /swarm|comm_spawn|spawn_agent|agent_spawn|comm_stop|comm_message/i.test(
              toolName,
            ))
        ) {
          if (resolvedSessionId) {
            this.swarmToolSessions.add(resolvedSessionId);
          }
          this.triggerSwarmRefreshFromEvent();
        }
        break;
      }
      case "swarm_status": {
        const raw = frame as Record<string, unknown>;
        const mapped = mapRawSwarmStatus(raw);
        if (
          mapped &&
          this.activeSwarm &&
          mapped.swarmId === this.activeSwarm.swarmId
        ) {
          // Partial push frames only carry `members` / `subagents` and omit
          // `board`, `plans`, `worktrees`, `pendingProposals`, and `conflicts`.
          // Preserve existing ledger/plan state instead of wiping them on every push.
          const hasBoard = Array.isArray(raw.board) || Array.isArray(raw.messages);
          const hasPlans = Array.isArray(raw.plans) || Array.isArray(raw.plan_items);
          const hasWorktrees =
            Array.isArray(raw.worktrees) || mapped.worktrees.length > 0;
          const hasProposals =
            Array.isArray(raw.pending_proposals) ||
            Array.isArray(raw.pendingProposals);
          const hasConflicts = Array.isArray(raw.conflicts);
          const merged: SwarmStatusView = {
            ...this.activeSwarm,
            ...mapped,
            label:
              mapped.label && mapped.label !== mapped.swarmId
                ? mapped.label
                : this.activeSwarm.label,
            planVersion: hasPlans ? mapped.planVersion : this.activeSwarm.planVersion,
            board: hasBoard ? mapped.board : this.activeSwarm.board,
            planItems: hasPlans ? mapped.planItems : this.activeSwarm.planItems,
            pendingProposals: hasProposals
              ? mapped.pendingProposals
              : this.activeSwarm.pendingProposals,
            worktrees: hasWorktrees ? mapped.worktrees : this.activeSwarm.worktrees,
            conflicts: hasConflicts ? mapped.conflicts : this.activeSwarm.conflicts,
          };
          const mergedRaw: Record<string, unknown> = {
            ...(this.activeSwarmRaw ?? {}),
            ...raw,
            members: mergeRawSwarmMembers(this.activeSwarmRaw?.members, raw.members, true),
            ...(hasBoard ? {} : this.activeSwarmRaw?.board ? { board: this.activeSwarmRaw.board } : {}),
            ...(hasPlans ? {} : this.activeSwarmRaw?.plans ? { plans: this.activeSwarmRaw.plans } : {}),
          };
          this.setActiveSwarm(merged, mergedRaw, { fromLivePush: true });
          if (!hasBoard || !hasPlans) {
            this.triggerSwarmRefreshFromEvent();
          }
        } else {
          this.setActiveSwarm(mapped, raw, { fromLivePush: true });
          if (mapped && (!Array.isArray(raw.board) || !Array.isArray(raw.plans))) {
            this.triggerSwarmRefreshFromEvent();
          }
        }
        return;
      }
      case "swarm_message": {
        const msgSessionId =
          typeof frame.session_id === "string" && frame.session_id.trim()
            ? frame.session_id.trim()
            : resolvedSessionId || this.activeSessionId || "";
        const msgText =
          typeof frame.message === "string"
            ? frame.message
            : typeof frame.text === "string"
              ? frame.text
              : "";
        this.broadcast({
          type: "rayucode.swarm.message",
          sessionId: msgSessionId,
          ...(typeof frame.swarm_id === "string" && frame.swarm_id.trim()
            ? { swarmId: frame.swarm_id.trim() }
            : {}),
          ...(typeof frame.seq === "number" ? { seq: frame.seq } : {}),
          kind:
            typeof frame.kind === "string" && frame.kind.trim()
              ? frame.kind.trim()
              : "dm",
          fromSession:
            typeof frame.from_session === "string"
              ? frame.from_session
              : msgSessionId,
          ...(typeof frame.from_name === "string" && frame.from_name.trim()
            ? { fromName: frame.from_name.trim() }
            : {}),
          ...(typeof frame.to_session === "string" && frame.to_session.trim()
            ? { toSession: frame.to_session.trim() }
            : {}),
          ...(typeof frame.to_name === "string" && frame.to_name.trim()
            ? { toName: frame.to_name.trim() }
            : {}),
          ...(typeof frame.channel === "string" && frame.channel.trim()
            ? { channel: frame.channel.trim() }
            : {}),
          ...(typeof frame.tldr === "string" && frame.tldr.trim()
            ? { tldr: frame.tldr.trim() }
            : {}),
          message: msgText,
          timestampMs:
            typeof frame.timestamp_ms === "number"
              ? frame.timestamp_ms
              : Date.now(),
        });
        if (!this.activeSwarm) {
          void this.refreshSwarmStatus().catch(() => {});
        } else {
          this.triggerSwarmRefreshFromEvent();
        }
        return;
      }
      case "turn_done":
      case "turn_stopped":
      case "turn_aborted": {
        const hadSwarmTool = Boolean(
          resolvedSessionId && this.swarmToolSessions.delete(resolvedSessionId),
        );
        if (resolvedSessionId) {
          this.endTurnPermissions(resolvedSessionId);
        }
        this.setSessionTurnStreaming(resolvedSessionId, isFocusedSession, false);
        const wasMetered =
          (resolvedSessionId ? this.meteredTurnSessions.delete(resolvedSessionId) : false) ||
          this.meteredTurnSessions.delete("__active__");
        const stopReason =
          typeof frame.reason === "string" ? frame.reason.trim().toLowerCase() : "";
        const isAbnormal =
          frame.ev === "turn_stopped" &&
          stopReason !== "completed" &&
          stopReason !== "interrupted" &&
          stopReason !== "user_cancel" &&
          stopReason !== "cancelled";
        if (wasMetered || isAbnormal) {
          this.emit("turnCreditsDirty");
        }
        if (this.activeSwarm || hadSwarmTool) {
          void this.refreshSwarmStatus().catch(() => {});
        }
        break;
      }
      case "session_status": {
        if (typeof frame.status === "string") {
          const status = frame.status.trim().toLowerCase();
          if (
            status === "running" ||
            status === "processing" ||
            status === "generating" ||
            status === "tool_running" ||
            status === "busy"
          ) {
            this.setSessionTurnStreaming(
              resolvedSessionId,
              isFocusedSession,
              true,
            );
          } else if (status === "idle") {
            const hadSwarmTool = Boolean(
              resolvedSessionId &&
                this.swarmToolSessions.delete(resolvedSessionId),
            );
            this.setSessionTurnStreaming(
              resolvedSessionId,
              isFocusedSession,
              false,
            );
            if (this.activeSwarm || hadSwarmTool) {
              void this.refreshSwarmStatus().catch(() => {});
            }
          }
        }
        break;
      }
      case "error": {
        if (frame.reply_to === undefined) {
          const hadSwarmTool = Boolean(
            resolvedSessionId &&
              this.swarmToolSessions.delete(resolvedSessionId),
          );
          if (resolvedSessionId) {
            this.endTurnPermissions(resolvedSessionId);
            this.meteredTurnSessions.delete(resolvedSessionId);
          }
          this.meteredTurnSessions.delete("__active__");
          this.setSessionTurnStreaming(
            resolvedSessionId,
            isFocusedSession,
            false,
          );
          this.emit("turnCreditsDirty");
          if (this.activeSwarm || hadSwarmTool) {
            void this.refreshSwarmStatus().catch(() => {});
          }
        }
        break;
      }
      case "permission_request": {
        if (
          resolvedSessionId &&
          typeof frame.request_id === "string" &&
          frame.request_id.trim()
        ) {
          const rawTier = frame.risk_tier;
          const riskTier: RiskTier | undefined =
            rawTier === "safe" ||
            rawTier === "bounded" ||
            rawTier === "confirm" ||
            rawTier === "catastrophic" ||
            rawTier === "hard_deny"
              ? rawTier
              : undefined;
          const toolName =
            typeof frame.tool_name === "string" ? frame.tool_name : "tool";
          const description =
            typeof frame.description === "string" && frame.description.trim()
              ? frame.description.trim()
              : `Allow RayuCode to run ${toolName}?`;
          this.recordPendingPermission({
            sessionId: resolvedSessionId,
            requestId: frame.request_id.trim(),
            toolName,
            description,
            ...(riskTier ? { riskTier } : {}),
          });
        }
        break;
      }
      case "permission_resolved": {
        if (resolvedSessionId) {
          const reqId =
            typeof frame.request_id === "string" ? frame.request_id.trim() : "";
          this.removePendingPermission(resolvedSessionId, reqId || undefined);
          if (reqId) {
            const rawDecision = String(frame.decision ?? "allow");
            const decision: "allow_once" | "allow_always" | "deny" =
              rawDecision === "allow_always"
                ? "allow_always"
                : rawDecision === "deny"
                  ? "deny"
                  : "allow_once";
            this.broadcast({
              type: "rayucode.permission.resolved",
              sessionId: resolvedSessionId,
              requestId: reqId,
              decision,
            });
          }
        }
        break;
      }
      case "permission_mode_changed": {
        if (typeof frame.mode === "string") {
          const uiMode = fromHarnessPermissionMode(frame.mode);
          if (resolvedSessionId) {
            this.appliedPermissionBySession.set(resolvedSessionId, uiMode);
            if (
              this.pendingPermissionModeBySession.get(resolvedSessionId) === uiMode
            ) {
              this.pendingPermissionModeBySession.delete(resolvedSessionId);
            }
          }
          if (isFocusedSession) {
            this.activePermissionMode = uiMode;
          }
          if (resolvedSessionId) {
            void this.saveSessionPrefs(resolvedSessionId, {
              permissionMode: uiMode,
            });
            this.broadcastSessionPrefsSync(resolvedSessionId);
          }
          this.broadcast({
            type: "rayucode.permission.modeSync",
            ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
            mode: uiMode,
          });
          this.emit("stateChanged");
        }
        break;
      }
      case "models": {
        if (frame.reply_to === undefined) this.publishCatalogChange(resolvedSessionId);
        break;
      }
      case "credential_updated": {
        this.publishCatalogChange(undefined, true);
        break;
      }
      case "model_info":
      case "runtime_info": {
        if (frame.reply_to === undefined) this.publishCatalogChange(resolvedSessionId);
        if (resolvedSessionId) {
          let reconciled = false;
          if (typeof frame.model === "string" && frame.model.trim()) {
            const formatted = formatHarnessModelSpec(
              frame.model,
              typeof frame.provider === "string" ? frame.provider : undefined,
            );
            if (formatted) {
              this.appliedModelBySession.set(resolvedSessionId, formatted);
              if (
                this.pendingModelBySession.get(resolvedSessionId)?.modelSpec ===
                formatted
              ) {
                this.pendingModelBySession.delete(resolvedSessionId);
              }
              reconciled = true;
            }
          }
          const rawEffort =
            typeof frame.reasoning_effort === "string"
              ? frame.reasoning_effort.trim()
              : typeof frame.effort === "string"
                ? frame.effort.trim()
                : "";
          if (rawEffort) {
            this.appliedEffortBySession.set(resolvedSessionId, rawEffort);
            if (
              this.pendingEffortBySession.get(resolvedSessionId) === rawEffort
            ) {
              this.pendingEffortBySession.delete(resolvedSessionId);
            }
            reconciled = true;
          }
          if (reconciled) {
            this.broadcastSessionPrefsSync(resolvedSessionId);
          }
        }
        if (isFocusedSession) {
          if (typeof frame.model === "string") {
            this.activeModel = frame.model;
          }
          if (typeof frame.provider === "string") {
            this.activeProvider = frame.provider;
          }
          this.emit("stateChanged");
        }
        break;
      }
      case "rayu_credits": {
        this.meteredTurnSessions.add(resolvedSessionId || "__active__");
        if (typeof frame.turn_credits === "number") {
          this.creditsAccumulator.syncTurnTotal(frame.turn_credits);
        } else if (typeof frame.credits === "number") {
          this.creditsAccumulator.recordCredits(frame.credits);
        }
        this.emit("stateChanged");
        break;
      }
      case "background_progress": {
        const frameSessionId = resolvedSessionId || this.activeSessionId;
        if (!frameSessionId) {
          break;
        }
        let sessionTasks = this.backgroundTasksBySession.get(frameSessionId);
        if (!sessionTasks) {
          sessionTasks = new Map<string, BackgroundProcessView>();
          this.backgroundTasksBySession.set(frameSessionId, sessionTasks);
        }
        const existing =
          typeof frame.task_id === "string"
            ? sessionTasks.get(frame.task_id)
            : undefined;
        const mapped = mapRawBackgroundTask(
          {
            ...existing,
            ...frame,
            updated_at_ms: Date.now(),
            session_id: frameSessionId,
          },
          frameSessionId,
        );
        sessionTasks.set(mapped.taskId, {
          ...mapped,
          sessionId: frameSessionId,
        });
        this.broadcastProcessesSnapshot(frameSessionId);
        this.syncBackgroundPollTimer();
        if (frame.done === true) {
          void this.refreshBackgroundProcesses(frameSessionId).catch(() => {});
        }
        break;
      }
      case "side_panel_state": {
        if (
          resolvedSessionId &&
          frame.snapshot &&
          typeof frame.snapshot === "object"
        ) {
          const snapshot = frame.snapshot as {
            focused_page_id?: string | null;
            pages?: SidePanelPage[];
          };
          const pages: SidePanelPageView[] = (snapshot.pages ?? []).map((p) => ({
            id: p.id,
            title: p.title,
            kind: p.format === "pdf" ? "pdf" : "markdown",
            content: p.content,
            filePath: p.file_path,
            updatedAtMs: p.updated_at_ms,
          }));
          this.sidePanelsBySession.set(resolvedSessionId, {
            pages,
            activePageId: snapshot.focused_page_id ?? pages[0]?.id,
          });
        }
        break;
      }
      case "applet_state": {
        if (
          resolvedSessionId &&
          frame.snapshot &&
          typeof frame.snapshot === "object"
        ) {
          const snapshot = frame.snapshot as { instances?: AppletInstance[] };
          const applets: AppletStateView[] = (snapshot.instances ?? []).map(
            (inst) => ({
              appletId: inst.id,
              title: inst.document?.title ?? inst.applet,
              kind: inst.applet,
              state: inst.document?.state ?? {},
              schema: inst.document?.view,
              updatedAtMs: Date.now(),
            }),
          );
          this.appletsBySession.set(resolvedSessionId, applets);
        }
        break;
      }
      case "todo_state": {
        if (resolvedSessionId && frame.state && typeof frame.state === "object") {
          // Bump sequence so an older in-flight refreshAndBroadcastTodos RPC
          // cannot overwrite this fresher daemon-pushed snapshot.
          this.todoRefreshSeqBySession.set(
            resolvedSessionId,
            (this.todoRefreshSeqBySession.get(resolvedSessionId) ?? 0) + 1,
          );
          const todos = this.mapTodoSnapshot(frame.state as TodoSnapshot);
          this.broadcastTodos(resolvedSessionId, todos);
        }
        break;
      }
      case "file_changes_state": {
        const sid = resolvedSessionId || this.activeSessionId;
        if (sid && frame.snapshot && typeof frame.snapshot === "object") {
          const snapshot = mapRawFileChangesSnapshot(frame.snapshot, sid);
          this.broadcastFileChanges(sid, snapshot);
        }
        break;
      }
      case "session_renamed": {
        const info = this.sessionInfoCache.get(resolvedSessionId);
        const title = frame.display_title ?? frame.title;
        if (info && typeof title === "string") {
          this.rememberSessionInfo({ ...info, title });
        }
        break;
      }
      case "config_changed": {
        const changedKeys = Array.isArray(frame.changed_keys)
          ? frame.changed_keys.filter((k): k is string => typeof k === "string")
          : [];
        const values =
          frame.values && typeof frame.values === "object" && !Array.isArray(frame.values)
            ? (frame.values as Record<string, unknown>)
            : {};
        this.broadcast({
          type: "rayucode.config.changed",
          changedKeys,
          requiresRestart: frame.requires_restart === true,
          values,
        });
        break;
      }
      case "tool_done": {
        if (
          resolvedSessionId &&
          isFileEditToolEvent(frame as Record<string, unknown>)
        ) {
          this.emit("filesChanged", resolvedSessionId);
          void this.fetchFileChanges(resolvedSessionId)
            .then((snapshot) => {
              if (snapshot) {
                this.broadcastFileChanges(resolvedSessionId, snapshot);
              }
            })
            .catch(() => {});
        }
        if (
          resolvedSessionId &&
          isTodoToolEvent(frame as Record<string, unknown>)
        ) {
          void this.refreshAndBroadcastTodos(resolvedSessionId);
        }
        const doneToolName =
          typeof frame.tool_name === "string"
            ? frame.tool_name
            : typeof frame.name === "string"
              ? frame.name
              : "";
        if (doneToolName && isSwarmOrSubagentToolName(doneToolName)) {
          this.triggerSwarmRefreshFromEvent();
        }
        break;
      }
    }

    this.frameCoalescer.push(frame as Record<string, unknown>);
    if (/question/.test(String(frame.ev))) this.emit("stateChanged");
  }

  /** The pages that did not send a prompt show it too, once the engine has it. */
  private tellOtherPages(sessionId: string, frame: ServerFrame): void {
    const prompt = this.sendingPrompts.get(sessionId);
    if (!prompt || !PROMPT_ACCEPTED.test(String(frame.ev))) return;
    this.sendingPrompts.delete(sessionId);
    if (!prompt.surfaceId) return;
    this.broadcastToSurfaces(
      {
        type: "rayucode.harness.frame",
        frame: {
          ev: "peer_user_message",
          session_id: sessionId,
          content: prompt.content,
        },
      },
      (surface) => isChatSurface(surface) && surface.id !== prompt.surfaceId,
    );
  }

  mapTodoSnapshot(snapshot: TodoSnapshot | unknown): TodoItemView[] {
    return normalizeTodoItems(snapshot);
  }

  private getLegacyPinnedMap(): Record<string, boolean> {
    return this.host.workspaceState.get<Record<string, boolean>>(
      PINNED_SESSIONS_KEY,
      {},
    );
  }

  private getLegacyArchivedMap(): Record<string, boolean> {
    return this.host.workspaceState.get<Record<string, boolean>>(
      ARCHIVED_SESSIONS_KEY,
      {},
    );
  }

  private getPermissionModesMap(): Record<string, PermissionModeId> {
    return this.host.workspaceState.get<Record<string, PermissionModeId>>(
      PERMISSION_MODES_KEY,
      {},
    );
  }

  private getSessionPrefsMap(): Record<string, StoredSessionComposerPrefs> {
    return this.host.workspaceState.get<Record<string, StoredSessionComposerPrefs>>(
      SESSION_PREFS_KEY,
      {},
    );
  }

  getSessionPrefs(sessionId: string): StoredSessionComposerPrefs | undefined {
    if (!sessionId) return undefined;
    const stored = this.getSessionPrefsMap()[sessionId];
    const legacyMode = this.getPermissionModesMap()[sessionId];
    if (!stored && !legacyMode) return undefined;
    return {
      ...stored,
      ...(stored?.permissionMode
        ? { permissionMode: stored.permissionMode }
        : legacyMode
          ? { permissionMode: legacyMode }
          : {}),
    };
  }

  async saveSessionPrefs(
    sessionId: string,
    patch: Partial<StoredSessionComposerPrefs>,
  ): Promise<void> {
    if (!sessionId) return;
    const existingMap = this.getSessionPrefsMap();
    const prev = existingMap[sessionId] ?? {};
    const next: StoredSessionComposerPrefs = { ...prev };
    if (patch.model !== undefined) next.model = patch.model;
    if (patch.provider !== undefined) next.provider = patch.provider;
    if (patch.effort !== undefined) next.effort = patch.effort;
    if (patch.permissionMode !== undefined) {
      next.permissionMode = patch.permissionMode;
    }
    if (patch.serviceTier !== undefined) next.serviceTier = patch.serviceTier;
    delete (next as Record<string, unknown>).cacheTtl;
    await this.host.workspaceState.update(SESSION_PREFS_KEY, {
      ...existingMap,
      [sessionId]: next,
    });
    if (patch.permissionMode !== undefined) {
      await this.saveSessionPermissionMode(sessionId, patch.permissionMode);
    }
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
    await this.setSessionPinnedLedger(sessionId, pinned);
  }

  async setSessionPinnedLedger(
    sessionId: string,
    pinned: boolean,
  ): Promise<WorkspaceLedgerView> {
    const ledger = await this.workspaceRegistry.setPinned(sessionId, pinned);
    const map = { ...this.getLegacyPinnedMap(), [sessionId]: pinned };
    await this.host.workspaceState.update(PINNED_SESSIONS_KEY, map);
    const client = await this.getClient(sessionId).catch(() => null);
    if (client) {
      await client.setSessionSaved(sessionId, pinned).catch(() => {});
    }
    return this.buildWorkspaceLedgerView(ledger);
  }

  async setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
    await this.setSessionArchivedLedger(sessionId, archived);
  }

  async setSessionArchivedLedger(
    sessionId: string,
    archived: boolean,
  ): Promise<WorkspaceLedgerView> {
    await this.workspacesReadyPromise;
    const caps = this.bridgeManager.getStatus().capabilities;
    if (caps.includes("session_archive") && !isChatOfAnotherTool(sessionId)) {
      const client = await this.getClient(sessionId).catch(() => null);
      if (client) {
        if (archived && typeof client.archiveSession === "function") {
          await client.archiveSession(sessionId).catch((err) => {
            if (
              err instanceof HarnessError &&
              (err.code === "unsupported" || err.code === "unknown_request")
            ) {
              return;
            }
            throw err;
          });
        } else if (!archived && typeof client.restoreSession === "function") {
          await client.restoreSession(sessionId).catch((err) => {
            if (
              err instanceof HarnessError &&
              (err.code === "unsupported" || err.code === "unknown_request")
            ) {
              return;
            }
            throw err;
          });
        }
      }
    }
    const ledger = await this.workspaceRegistry.setArchived(sessionId, archived);
    const map = { ...this.getLegacyArchivedMap(), [sessionId]: archived };
    await this.host.workspaceState.update(ARCHIVED_SESSIONS_KEY, map);
    return this.buildWorkspaceLedgerView(ledger);
  }

  private async saveSessionPermissionMode(
    sessionId: string,
    mode: PermissionModeId,
  ): Promise<void> {
    const map = { ...this.getPermissionModesMap(), [sessionId]: mode };
    await this.host.workspaceState.update(PERMISSION_MODES_KEY, map);
  }

  mapSessionInfoToSummary(info: SessionInfo): SessionSummaryView {
    const ledger = this.workspaceRegistry.getSnapshot();
    const pinnedSet = new Set(ledger.pinnedSessionIds);
    const archivedSet = new Set(ledger.archivedSessionIds);
    const hasPendingPermission = this.asksPermission(info.session_id);
    const rawStatus = (info.status ?? "idle").toLowerCase();
    const status = hasPendingPermission
      ? "waiting"
      : this.isSessionTurnActive(info.session_id) ||
          rawStatus === "running" ||
          rawStatus === "processing" ||
          rawStatus === "busy"
        ? "running"
        : rawStatus === "waiting" || rawStatus === "permission"
          ? "waiting"
          : rawStatus === "error" || rawStatus === "failed"
            ? "error"
            : "idle";

    const isPinned = pinnedSet.has(info.session_id) || Boolean(info.saved);
    const supportsEngineArchive = this.bridgeManager
      .getStatus()
      .capabilities.includes("session_archive");
    const isArchived =
      !isPinned &&
      (supportsEngineArchive && typeof info.archived === "boolean"
        ? info.archived
        : archivedSet.has(info.session_id) || Boolean(info.archived));

    const normalizedSource = normalizeSessionSource(info.source);
    const sourceTool = sessionSourceToFilterGroup(normalizedSource);

    const activeProducts = normalizeActiveProducts(info.active_products);
    const savedPrefs = this.getSessionPrefs(info.session_id);
    const resolvedPermissionMode =
      savedPrefs?.permissionMode ??
      (info.session_id === this.activeSessionId
        ? this.activePermissionMode
        : this.getDefaultPermissionMode());

    const parentSessionId = info.parent_session_id?.trim() || undefined;

    return {
      sessionId: info.session_id,
      title: sessionTitle(info),
      workingDir: info.working_dir,
      status,
      ...(parentSessionId
        ? { parentSessionId, agentStatus: info.swarm_status }
        : {}),
      ...(activeProducts.length > 0 ? { activeProducts } : {}),
      model:
        savedPrefs?.model ??
        (info.session_id === this.activeSessionId ? this.activeModel : undefined),
      provider:
        savedPrefs?.provider ??
        (info.session_id === this.activeSessionId
          ? this.activeProvider
          : undefined),
      ...(savedPrefs?.effort ? { effort: savedPrefs.effort } : {}),
      ...(savedPrefs?.serviceTier ? { serviceTier: savedPrefs.serviceTier } : {}),
      permissionMode: resolvedPermissionMode,
      updatedAtMs: info.updated_at_ms ?? info.last_active_at_ms ?? Date.now(),
      pinned: isPinned,
      archived: isArchived,
      diffAdditions: info.edit_stats?.added,
      diffDeletions: info.edit_stats?.removed,
      sourceTool,
      source: normalizedSource,
      externalSessionId: info.external_session_id,
      externalPath: info.external_path,
      externalProjectName: info.external_project_name,
      imported: info.imported,
      syncStale: info.sync_stale,
    };
  }

  async listSessions(
    includeArchived = false,
    options?: { includeExternal?: boolean; sources?: string[] },
  ): Promise<{
    sessions: SessionSummaryView[];
    activeSessionId?: string;
  }> {
    const client = await this.getClient();
    const supportsExternal =
      typeof client.supports === "function"
        ? client.supports("external_sessions")
        : false;
    const includeExternal =
      (options?.includeExternal ?? true) && supportsExternal;
    // Antigravity is opt-in on the engine side: request it explicitly when the
    // daemon advertises support, alongside every default source.
    const supportsAntigravity =
      typeof client.supports === "function" &&
      client.supports("external_sessions_antigravity");
    const sources = options?.sources?.length
      ? options.sources
      : supportsAntigravity
        ? ["all", "antigravity"]
        : undefined;
    const rawList = await client.listSessions({
      includeArchived,
      limit: 200,
      ...(includeExternal ? { includeExternal: true } : {}),
      ...(includeExternal && sources ? { sources } : {}),
    });
    for (const info of rawList) this.rememberSessionInfo(info);
    const summaries = rawList
      .filter(
        ({ session_id: id, ...info }) =>
          !isNeverUsed(info) || this.socketPool.has(id) || id === this.activeSessionId,
      )
      .map((info) => this.mapSessionInfoToSummary(info))
      .filter((s) => includeArchived || !s.archived)
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) {
          return a.pinned ? -1 : 1;
        }
        return b.updatedAtMs - a.updatedAtMs;
      });
    return {
      sessions: summaries,
      activeSessionId: this.activeSessionId,
    };
  }

  async listExternalProjects(
    source?: string,
  ): Promise<{ projects: ExternalProjectView[] }> {
    const client = await this.getClient();
    const supportsExternal =
      typeof client.supports === "function"
        ? client.supports("external_sessions")
        : false;
    if (!supportsExternal || typeof client.listExternalProjects !== "function") {
      return { projects: [] };
    }
    const rawProjects = await client.listExternalProjects(
      source ? { source } : {},
    );
    return {
      projects: rawProjects.map((project) => ({
        id: project.id,
        source: normalizeSessionSource(project.source),
        name: project.name,
        workingDir: project.working_dir ?? null,
        sessionCount: project.session_count,
        updatedAtMs: project.updated_at_ms,
        sessions: project.sessions.map((s) => this.mapSessionInfoToSummary(s)),
      })),
    };
  }

  async importExternalSessions(
    items: ImportExternalSessionItemView[],
    options?: { forceResync?: boolean; forkOnConflict?: boolean },
  ): Promise<{ sessions: SessionSummaryView[]; skipped: ImportSkipView[] }> {
    const client = await this.getClient();
    const supportsExternal =
      typeof client.supports === "function"
        ? client.supports("external_sessions")
        : false;
    if (
      !supportsExternal ||
      typeof client.importExternalSessions !== "function"
    ) {
      return { sessions: [], skipped: [] };
    }
    const wireItems = items.map((item) => ({
      source: item.source,
      external_session_id: item.externalSessionId,
      ...(item.externalPath ? { external_path: item.externalPath } : {}),
      ...(item.workingDir ? { working_dir: item.workingDir } : {}),
    }));
    const result = await client.importExternalSessions(wireItems, {
      forceResync: options?.forceResync,
      forkOnConflict: options?.forkOnConflict,
    });
    for (const info of result.sessions) {
      this.rememberSessionInfo(info);
      // Evict any idle pooled socket for a newly imported / re-synced session
      // so the next attach reloads fresh history from disk instead of serving
      // stale in-memory turns.
      evictPooledSession(this.socketPool, info.session_id);
    }
    return {
      sessions: result.sessions.map((info) =>
        this.mapSessionInfoToSummary(info),
      ),
      skipped: result.skipped.map((skip) => ({
        externalSessionId: skip.external_session_id,
        source: skip.source,
        reason: skip.reason,
        message: skip.message,
        existingSessionId: skip.existing_session_id ?? null,
      })),
    };
  }

  /**
   * Create a new session WITHOUT disabling tools and WITHOUT killing existing
   * active-turn / pending-permission sockets (managed by `SessionSocketPool`).
   */
  async createSession(
    options: {
      workingDir?: string;
      permissionMode?: PermissionModeId;
      model?: string;
      provider?: string;
      apiMethod?: string;
      effort?: EffortLevel;
      serviceTier?: ServiceTier;
      cacheTtl?: CacheTtl;
      deferSettings?: boolean;
      /** The page that asked tells itself which chat it shows. */
      keepActive?: boolean;
    } = {},
  ): Promise<SessionSummaryView> {
    return this.socketPool.runSerialized(async () => {
      const defaultDir = this.resolveCreateSessionWorkingDir(
        options.workingDir,
        true,
      )!;
      const client = await this.socketPool.dialFreshClient();
      let info: SessionInfo;
      try {
        info = await client.createSession({ workingDir: defaultDir });
      } catch (err) {
        try {
          client.close();
        } catch {
          // ignore close errors on failed create
        }
        throw err;
      }
      this.socketPool.register(info.session_id, client);
      this.sessionInfoCache.set(info.session_id, info);
      this.sessionWorkingDirs.set(info.session_id, info.working_dir || defaultDir);
      this.newlyCreatedSessions.add(info.session_id);
      this.streamingBySession.set(info.session_id, false);
      this.backgroundTasksBySession.set(info.session_id, new Map());
      if (!options.keepActive) {
        this.socketPool.setFocusedSession(info.session_id);
        this.activeSessionId = info.session_id;
        this.setTurnStreaming(false);
        void Promise.resolve(
          this.host.workspaceState.update(ACTIVE_SESSION_KEY, info.session_id),
        ).catch(() => {});
      }
      const isActive = () => this.activeSessionId === info.session_id;
      this.broadcastProcessesSnapshot(info.session_id);
      this.syncBackgroundPollTimer();

      if (!options.deferSettings) {
        await this.applyNextTurnSettings(info.session_id, client, {
          permissionMode:
            options.permissionMode ?? this.getDefaultPermissionMode(),
          model: options.model
            ? formatHarnessModelSpec(
                options.model,
                options.provider,
                options.apiMethod,
              )
            : undefined,
          provider: options.provider,
          effort: normalizeStoredEffort(options.effort),
          serviceTier: options.serviceTier,
        });
      }
      const runtimeInfo = await client
        .getRuntimeInfo(info.session_id)
        .catch(() => null);
      if (runtimeInfo?.model) {
        const actualSpec = formatHarnessModelSpec(
          runtimeInfo.model,
          runtimeInfo.provider,
        );
        if (actualSpec && !this.appliedModelBySession.has(info.session_id)) {
          this.appliedModelBySession.set(info.session_id, actualSpec);
        }
        if (isActive()) this.activeModel = runtimeInfo.model;
      } else if (
        isActive() &&
        options.model &&
        this.appliedModelBySession.has(info.session_id)
      ) {
        this.activeModel = options.model;
      }
      if (!isActive()) {
        // The status bar shows another chat.
      } else if (runtimeInfo?.provider) {
        this.activeProvider = runtimeInfo.provider;
      } else if (
        options.provider &&
        this.appliedModelBySession.has(info.session_id)
      ) {
        this.activeProvider = options.provider;
      }

      this.fileChangesBySession.set(
        info.session_id,
        emptyFileChangesSnapshot(info.session_id),
      );
      this.broadcastSessionPrefsSync(info.session_id);
      this.emit("stateChanged");
      return this.mapSessionInfoToSummary(info);
    });
  }

  async clearSession(
    sessionId: string,
    options: { keepActive?: boolean } = {},
  ): Promise<SessionSummaryView> {
    const replacementId = await this.socketPool.runSerialized(async () => {
      const client = await this.socketPool.dialFreshClient();
      try {
        const source = await client.attachSession(sessionId);
        const id = await clearAttachedSession(client, sessionId);
        this.socketPool.register(id, client);
        this.sessionInfoCache.set(id, { session_id: id, working_dir: source.working_dir, status: "idle" });
        return id;
      } catch (error) {
        await client.close();
        throw error;
      }
    });
    return this.attachSession(replacementId, options);
  }

  /** `keepActive`: the page that shows the chat decides whether it is the active one. */
  async attachSession(
    sessionId: string,
    options: { keepActive?: boolean } = {},
  ): Promise<SessionSummaryView> {
    const resolvedSessionId = await this.resolveAttachableSessionId(sessionId);
    return this.runSessionOperation(resolvedSessionId, async () => {
      const { client, reused } =
        await this.socketPool.acquireForSession(resolvedSessionId);
      let info: SessionInfo;
      if (reused) {
        const cached = this.sessionInfoCache.get(resolvedSessionId);
        if (cached) {
          info = cached;
        } else {
          const listed = await client
            .listSessions({ includeArchived: true, limit: 200 })
            .catch(() => []);
          info = listed.find((s) => s.session_id === resolvedSessionId) ?? {
            session_id: resolvedSessionId,
            status: this.streamingBySession.get(resolvedSessionId)
              ? "running"
              : "idle",
          };
        }
      } else {
        try {
          info = await client.attachSession(resolvedSessionId);
        } catch (err) {
          try {
            client.close();
          } catch {
            // ignore close errors on failed attach
          }
          throw err;
        }
        this.socketPool.register(info.session_id, client);
        this.chatConnected(info);
      }

      if (reused) this.rememberSessionInfo(info);
      if (!options.keepActive) {
        this.socketPool.setFocusedSession(info.session_id);
        this.activeSessionId = info.session_id;
        void Promise.resolve(
          this.host.workspaceState.update(ACTIVE_SESSION_KEY, info.session_id),
        ).catch(() => {});
      }
      const isActive = () => this.activeSessionId === info.session_id;
      if (isActive()) {
        this.setTurnStreaming(
          this.streamingBySession.get(info.session_id) ?? false,
        );
      }
      this.broadcastProcessesSnapshot(info.session_id);
      this.syncBackgroundPollTimer();
      void this.refreshBackgroundProcesses(info.session_id).catch(() => {});

      const savedPrefs = this.getSessionPrefs(info.session_id);
      const savedMode = savedPrefs?.permissionMode;
      const desiredMode = savedMode ?? this.getDefaultPermissionMode();
      if (isActive()) {
        this.activePermissionMode = desiredMode;
        if (savedPrefs?.model) {
          this.activeModel = savedPrefs.model;
          if (savedPrefs.provider) {
            this.activeProvider = savedPrefs.provider;
          }
        }
      }

      if (!reused) {
        const permTask =
          (savedMode !== undefined || desiredMode !== "default") &&
          this.clientSupportsPermissionModes(client)
            ? client
                .setPermissionMode(
                  info.session_id,
                  toHarnessPermissionMode(desiredMode),
                )
                .then(() => {
                  this.appliedPermissionBySession.set(
                    info.session_id,
                    desiredMode,
                  );
                })
                .catch(() => {})
            : Promise.resolve();
        const effortTask =
          savedPrefs?.effort && !this.isSessionTurnActive(info.session_id)
            ? client
                .setReasoningEffort(info.session_id, savedPrefs.effort)
                .then(() => {
                  this.appliedEffortBySession.set(
                    info.session_id,
                    savedPrefs.effort!,
                  );
                })
                .catch(() => {})
            : Promise.resolve();
        const runtimeInfoTask = client
          .getRuntimeInfo(info.session_id)
          .catch(() => null);

        const [, , runtimeInfo] = await Promise.all([
          permTask,
          effortTask,
          runtimeInfoTask,
        ]);
        if (runtimeInfo) {
          if (runtimeInfo.model) {
            const actualSpec = formatHarnessModelSpec(
              runtimeInfo.model,
              runtimeInfo.provider,
            );
            if (actualSpec) {
              this.appliedModelBySession.set(info.session_id, actualSpec);
              if (
                this.pendingModelBySession.get(info.session_id)?.modelSpec ===
                actualSpec
              ) {
                this.pendingModelBySession.delete(info.session_id);
              }
            }
          }
          if (isActive()) {
            this.activeModel =
              savedPrefs?.model ?? runtimeInfo.model ?? this.activeModel;
            this.activeProvider =
              savedPrefs?.provider ??
              runtimeInfo.provider ??
              this.activeProvider;
          }
        }
      }

      if (!this.isSessionTurnActive(info.session_id)) {
        this.flushPendingNextTurnSettings(info.session_id);
      }
      this.broadcastSessionPrefsSync(info.session_id);

      if (this.clientSupportsFileChanges(client)) {
        void this.fetchFileChanges(info.session_id)
          .then((snapshot) => {
            if (snapshot) {
              this.broadcastFileChanges(info.session_id, snapshot);
            }
          })
          .catch(() => {});
      }

      this.emit("stateChanged");
      return this.mapSessionInfoToSummary(info);
    });
  }

  async setPermissionMode(
    sessionId: string,
    mode: PermissionModeId,
  ): Promise<{ ok: boolean; mode: PermissionModeId; deferred?: boolean }> {
    const resolvedId = await this.resolveAttachableSessionId(sessionId);
    return this.runSessionOperation(resolvedId, async () => {
      const client = await this.ensureAttachedClient(resolvedId);
      try {
        await this.applyNextTurnSettings(resolvedId, client, { permissionMode: mode });
      } catch (error) {
        if (this.isTimeoutError(error) || (error instanceof HarnessError && error.code === "busy")) {
          this.pendingPermissionModeBySession.set(resolvedId, mode);
          this.broadcastSessionPrefsSync(resolvedId);
          return { ok: true, mode, deferred: true };
        }
        throw error;
      }
      return { ok: true, mode };
    });
  }

  async setSessionModel(
    sessionId: string,
    model: string,
    options: {
      provider?: string;
      apiMethod?: string;
      applyNextTurn?: boolean;
    } = {},
  ): Promise<{ ok: boolean; deferred?: boolean; code?: string; message?: string }> {
    const requestedProvider = options.provider?.trim() || undefined;
    const requestedApiMethod = options.apiMethod?.trim() || undefined;
    const modelSpec = formatHarnessModelSpec(
      model,
      requestedProvider,
      requestedApiMethod,
    );
    if (!modelSpec) {
      return { ok: true };
    }

    const resolvedId = await this.resolveAttachableSessionId(sessionId);
    const pending = { modelSpec, provider: requestedProvider };
    return this.runSessionOperation(resolvedId, async () => {
      if (options.applyNextTurn || this.isSessionTurnActive(resolvedId)) {
        this.pendingModelBySession.set(resolvedId, pending);
        this.broadcastSessionPrefsSync(resolvedId);
        return { ok: true, deferred: true, message: "Applies on next turn" };
      }
      const client = await this.ensureAttachedClient(resolvedId);
      try {
        await this.applyNextTurnSettings(resolvedId, client, { model: modelSpec, provider: requestedProvider });
      } catch (error) {
        if (this.isTimeoutError(error) || (error instanceof HarnessError && error.code === "busy")) {
          this.pendingModelBySession.set(resolvedId, pending);
          this.broadcastSessionPrefsSync(resolvedId);
          return { ok: true, deferred: true, message: "Applies on next turn" };
        }
        throw error;
      }
      return { ok: true };
    });
  }

  async setSessionEffort(
    sessionId: string,
    rawEffort: string,
    options: { applyNextTurn?: boolean } = {},
  ): Promise<{ ok: boolean; deferred?: boolean; code?: string; message?: string }> {
    const effort = rawEffort.trim();
    if (!effort) return { ok: true };
    const resolvedId = await this.resolveAttachableSessionId(sessionId);
    return this.runSessionOperation(resolvedId, async () => {
      if (options.applyNextTurn || this.isSessionTurnActive(resolvedId)) {
        this.pendingEffortBySession.set(resolvedId, effort);
        this.broadcastSessionPrefsSync(resolvedId);
        return { ok: true, deferred: true, message: "Applies on next turn" };
      }
      const client = await this.ensureAttachedClient(resolvedId);
      try {
        await this.applyNextTurnSettings(resolvedId, client, { effort });
      } catch (error) {
        if (this.isTimeoutError(error) || (error instanceof HarnessError && error.code === "busy")) {
          this.pendingEffortBySession.set(resolvedId, effort);
          this.broadcastSessionPrefsSync(resolvedId);
          return { ok: true, deferred: true, message: "Applies on next turn" };
        }
        throw error;
      }
      return { ok: true };
    });
  }

  steer(sessionId: string, steer: Steer, send: () => Promise<void>): Promise<void> {
    return this.turnRecovery.steer(sessionId, steer, send);
  }

  unsteer(sessionId: string, clientId?: string): void {
    this.turnRecovery.unsteer(sessionId, clientId);
  }

  async cancelSession(sessionId: string): Promise<void> {
    this.turnRecovery.stopped(sessionId);
    const client = await this.ensureAttachedClient(sessionId);
    await client.cancel(sessionId);
  }

  async respondPermission(options: {
    sessionId: string;
    requestId: string;
    decision: "allow_once" | "allow_always" | "deny";
  }): Promise<void> {
    const client = await this.ensureAttachedClient(options.sessionId);
    const wireDecision: PermissionDecision =
      options.decision === "allow_once"
        ? "allow"
        : options.decision === "allow_always"
          ? "allow_always"
          : "deny";
    try {
      await client.respondToPermission(
        options.sessionId,
        options.requestId,
        wireDecision,
      );
    } catch (error) {
      if (isPermissionGone(error)) {
        this.closePermission(options.sessionId, options.requestId);
      }
      throw error;
    }
    this.removePendingPermission(options.sessionId, options.requestId);
    this.permissionAskedAtMs.delete(options.requestId);
    this.broadcast({
      type: "rayucode.permission.resolved",
      sessionId: options.sessionId,
      requestId: options.requestId,
      decision: options.decision,
    });
  }

  async getHistory(sessionId: string): Promise<SessionHistoryView> {
    const resolvedId = await this.resolveAttachableSessionId(sessionId);
    const client = await this.ensureAttachedClient(resolvedId);
    const { messages: rawMessages, images: rawImages } =
      await client.getHistoryWithImages(resolvedId);

    this.turnRecovery.read(resolvedId, rawMessages);

    const imagesByMessageIndex = new Map<number, HistoryImageView[]>();
    const userOrdinalToIndex: number[] = [];
    const toolCallIdToIndex = new Map<string, number>();

    rawMessages.forEach((msg, idx) => {
      if (msg.role === "user") {
        userOrdinalToIndex.push(idx);
      }
      if (msg.tool?.id) {
        toolCallIdToIndex.set(msg.tool.id, idx);
      }
    });

    for (const img of rawImages ?? []) {
      let targetIdx: number | undefined;
      if (img.anchor?.kind === "tool_call") {
        targetIdx = toolCallIdToIndex.get(img.anchor.id);
      } else if (img.anchor?.kind === "user_prompt") {
        targetIdx = userOrdinalToIndex[img.anchor.ordinal];
      }
      if (
        targetIdx === undefined &&
        typeof img.history_message_index === "number"
      ) {
        targetIdx = Math.min(
          Math.max(0, img.history_message_index),
          Math.max(0, rawMessages.length - 1),
        );
      }
      if (targetIdx !== undefined && rawMessages[targetIdx]) {
        const list = imagesByMessageIndex.get(targetIdx) ?? [];
        list.push({
          mediaType: img.media_type,
          data: img.data,
        });
        imagesByMessageIndex.set(targetIdx, list);
      }
    }

    const messages: HistoryMessageView[] = rawMessages.map((msg, idx) =>
      mapRawHistoryMessage(msg as unknown as Record<string, unknown>, {
        id: `hist_${resolvedId}_${idx}`,
        model:
          msg.role === "assistant" && resolvedId === this.activeSessionId
            ? this.activeModel
            : undefined,
        images: imagesByMessageIndex.get(idx),
      }),
    );

    const savedCount = this.runningTurns.savedCount(resolvedId, rawMessages);
    this.lastUserMsgCountBySession.set(resolvedId, userOrdinalToIndex.length);
    const lastUserIdx = userOrdinalToIndex[userOrdinalToIndex.length - 1];
    if (lastUserIdx !== undefined && messages[lastUserIdx]) {
      this.lastUserPromptBySession.set(resolvedId, messages[lastUserIdx].content);
    }

    return { sessionId: resolvedId, messages: messages.slice(0, savedCount) };
  }

  /**
   * A message will come soon: a new chat is open, or the user has begun to write. The
   * engine opens its connection to the AI meanwhile, so the message does not wait for
   * that. Older engines do not know this, which is fine.
   */
  private async prepare(): Promise<void> {
    if (Date.now() - this.lastPreparedAtMs < PREPARE_AGAIN_AFTER_MS) return;
    this.lastPreparedAtMs = Date.now();
    try {
      const control = await this.bridgeManager.ensureConnected();
      if (supportsGlobalRuntimeCommands(control.capabilities)) {
        await control.globalRuntimeCommand("prepare", []);
      }
    } catch {
      // The message itself says what is wrong, if it still is.
    }
  }

  async runtimeCommand(
    command: RuntimeCommand,
    args: string[] = [],
    sessionId?: string,
  ): Promise<{
    session_id: string;
    command: RuntimeCommand;
    data: unknown;
    message: string;
  }> {
    if (command === "prepare") {
      await this.prepare();
      return { session_id: "", command, data: null, message: "" };
    }
    let dispatchSessionId = sessionId;
    if (command === "subagent_model") {
      const firstArg = args[0]?.trim().toLowerCase();
      const isStatusRead =
        args.length === 0 ||
        (args.length === 1 && (firstArg === "status" || firstArg === "show"));
      if (!isStatusRead) {
        if (firstArg === "global") {
          dispatchSessionId = undefined;
        } else {
          const targetSessionId = sessionId?.trim();
          if (!targetSessionId) {
            throw new Error(
              "Session-scoped subagent_model writes require a nonblank sessionId.",
            );
          }
          const client = await this.ensureAttachedClient(targetSessionId);
          return client.runtimeCommand(targetSessionId, command, args);
        }
      }
    }
    const control = await this.bridgeManager.ensureConnected();
    const supportsGlobal =
      typeof control.globalRuntimeCommand === "function" &&
      (shouldUseGlobalRuntimeCommand(command, control.capabilities, dispatchSessionId) ||
        (!dispatchSessionId &&
          isGlobalRuntimeCommand(command) &&
          (!Array.isArray(control.capabilities) ||
            control.capabilities.length === 0)));
    if (supportsGlobal) {
      try {
        const res = await control.globalRuntimeCommand(command, args);
        return {
          ...res,
          session_id: res.session_id ?? "",
        };
      } catch (err) {
        const code =
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { code?: unknown }).code ?? "")
            : "";
        if (code !== "unknown_request" && code !== "unsupported") {
          throw err;
        }
        // Legacy daemon without global_runtime_commands; fall back below.
      }
    }

    let targetSessionId = dispatchSessionId ?? this.activeSessionId;
    if (!targetSessionId) {
      const listed = await control.listSessions({ limit: 1 }).catch(() => []);
      if (listed[0]) {
        targetSessionId = listed[0].session_id;
      } else if (
        command === "background" &&
        typeof control.globalRuntimeCommand === "function" &&
        control.capabilities?.includes("global_runtime_commands")
      ) {
        const res = await control.globalRuntimeCommand(command, args);
        return {
          ...res,
          session_id: res.session_id ?? "",
        };
      } else if (isGlobalRuntimeCommand(command)) {
        throw new Error(
          `Daemon does not support global_runtime_commands and has no active session for "${command}".`,
        );
      } else {
        const created = await this.createSession();
        targetSessionId = created.sessionId;
      }
    }
    const client = await this.ensureAttachedClient(targetSessionId);
    return client.runtimeCommand(targetSessionId, command, args);
  }

  /**
   * Forward raw `rayucode.harness.request` frames from webviews to the pooled
   * per-session client without killing background streams.
   */
  async handleHarnessRequest(
    rawFrame: Record<string, unknown>,
    replyCallback: (replyFrame: Record<string, unknown>) => void,
    surfaceId?: string,
    run = 1,
  ): Promise<void> {
    const id = typeof rawFrame.id === "number" ? rawFrame.id : undefined;
    const replyMeta =
      id !== undefined
        ? { v: API_VERSION_MAJOR, reply_to: id }
        : { v: API_VERSION_MAJOR };
    let sendDispatched = false;

    try {
      const apiReq = normalizeHarnessRequestFrame(rawFrame);
      const req = apiReq.req;

      if (req === "create_session") {
        const session = await this.socketPool.runSerialized(async () => {
          const rawWorkingDir =
            typeof apiReq.working_dir === "string" && apiReq.working_dir.trim()
              ? apiReq.working_dir.trim()
              : undefined;
          const workingDir = this.resolveCreateSessionWorkingDir(
            rawWorkingDir,
            false,
          );
          const systemPrompt =
            typeof apiReq.system_prompt === "string"
              ? apiReq.system_prompt
              : undefined;
          const client = await this.socketPool.dialFreshClient();
          let created: SessionInfo;
          try {
            created = await client.createSession({
              workingDir,
              ...(systemPrompt !== undefined ? { systemPrompt } : {}),
            });
          } catch (err) {
            try {
              client.close();
            } catch {
              // ignore close errors on failed create
            }
            throw err;
          }
          this.socketPool.register(created.session_id, client);
          this.socketPool.setFocusedSession(created.session_id);
          this.sessionInfoCache.set(created.session_id, created);
          if (created.working_dir || workingDir) {
            this.sessionWorkingDirs.set(
              created.session_id,
              created.working_dir || workingDir!,
            );
          }
          const initialMode = this.getDefaultPermissionMode();
          if (
            initialMode !== "default" &&
            this.clientSupportsPermissionModes(client)
          ) {
            await client
              .setPermissionMode(
                created.session_id,
                toHarnessPermissionMode(initialMode),
              )
              .then(() => {
                this.appliedPermissionBySession.set(
                  created.session_id,
                  initialMode,
                );
              })
              .catch(() => {});
          }
          this.newlyCreatedSessions.add(created.session_id);
          this.activeSessionId = created.session_id;
          this.activePermissionMode = initialMode;
          this.streamingBySession.set(created.session_id, false);
          this.setTurnStreaming(false);
          this.backgroundTasksBySession.set(created.session_id, new Map());
          this.broadcastProcessesSnapshot();
          this.syncBackgroundPollTimer();
          await this.host.workspaceState.update(
            ACTIVE_SESSION_KEY,
            created.session_id,
          );
          this.broadcastSessionPrefsSync(created.session_id);
          this.emit("stateChanged");
          return created;
        });
        replyCallback({ ...replyMeta, ev: "attached", session });
        return;
      }

      if (req === "attach_session" && typeof apiReq.session_id === "string") {
        const targetSessionId = await this.resolveAttachableSessionId(
          apiReq.session_id,
        );
        const session = await this.socketPool.runSerialized(async () => {
          const { client, reused } =
            await this.socketPool.acquireForSession(targetSessionId);
          let attached: SessionInfo;
          if (reused && this.sessionInfoCache.has(targetSessionId)) {
            attached = this.sessionInfoCache.get(targetSessionId)!;
          } else if (reused) {
            const listed = await client
              .listSessions({ includeArchived: true, limit: 200 })
              .catch(() => []);
            attached = listed.find((s) => s.session_id === targetSessionId) ?? {
              session_id: targetSessionId,
              status: this.streamingBySession.get(targetSessionId)
                ? "running"
                : "idle",
            };
          } else {
            try {
              attached = await client.attachSession(targetSessionId);
            } catch (err) {
              try {
                client.close();
              } catch {
                // ignore close errors on failed attach
              }
              throw err;
            }
            this.socketPool.register(attached.session_id, client);
          }
          const savedPrefs = this.getSessionPrefs(attached.session_id);
          const desiredMode =
            savedPrefs?.permissionMode ?? this.getDefaultPermissionMode();
          if (
            !reused &&
            (savedPrefs?.permissionMode !== undefined ||
              desiredMode !== "default") &&
            this.clientSupportsPermissionModes(client)
          ) {
            await client
              .setPermissionMode(
                attached.session_id,
                toHarnessPermissionMode(desiredMode),
              )
              .then(() => {
                this.appliedPermissionBySession.set(
                  attached.session_id,
                  desiredMode,
                );
              })
              .catch(() => {});
          }
          this.sessionInfoCache.set(attached.session_id, attached);
          if (attached.working_dir) {
            this.sessionWorkingDirs.set(attached.session_id, attached.working_dir);
          }
          this.socketPool.setFocusedSession(attached.session_id);
          this.activeSessionId = attached.session_id;
          this.activePermissionMode = desiredMode;
          if (!reused) {
            const rawStatus = (attached.status ?? "").toLowerCase();
            const isRunning =
              rawStatus === "running" ||
              rawStatus === "processing" ||
              rawStatus === "busy";
            this.streamingBySession.set(attached.session_id, isRunning);
          }
          this.setTurnStreaming(
            this.streamingBySession.get(attached.session_id) ?? false,
          );
          this.broadcastProcessesSnapshot();
          this.syncBackgroundPollTimer();
          void this.refreshBackgroundProcesses(attached.session_id).catch(() => {});
          await this.host.workspaceState.update(
            ACTIVE_SESSION_KEY,
            attached.session_id,
          );
          if (!this.isSessionTurnActive(attached.session_id)) {
            this.flushPendingNextTurnSettings(attached.session_id);
          }
          this.broadcastSessionPrefsSync(attached.session_id);
          this.emit("stateChanged");
          return attached;
        });
        replyCallback({ ...replyMeta, ev: "attached", session });
        return;
      }

      if (req === "send_message" && typeof apiReq.session_id === "string") {
        const sessionId = await this.resolveAttachableSessionId(
          apiReq.session_id,
        );
        const client = await this.ensureSessionClient(sessionId);
        const content = typeof apiReq.content === "string" ? apiReq.content : "";
        const images = normalizeImageAttachments(apiReq.images);
        const reminder =
          typeof apiReq.system_reminder === "string"
            ? apiReq.system_reminder
            : undefined;
        const rawRequestedModel =
          typeof apiReq.model === "string" && apiReq.model.trim()
            ? apiReq.model.trim()
            : undefined;
        const requestedProvider =
          typeof apiReq.provider === "string" && apiReq.provider.trim()
            ? apiReq.provider.trim()
            : undefined;
        const requestedApiMethod =
          typeof apiReq.api_method === "string" && apiReq.api_method.trim()
            ? apiReq.api_method.trim()
            : typeof apiReq.apiMethod === "string" && apiReq.apiMethod.trim()
              ? apiReq.apiMethod.trim()
              : undefined;
        const requestedModelSpec = rawRequestedModel
          ? formatHarnessModelSpec(
              rawRequestedModel,
              requestedProvider,
              requestedApiMethod,
            )
          : "";
        const requestedEffort =
          typeof apiReq.effort === "string" && apiReq.effort.trim()
            ? apiReq.effort.trim()
            : undefined;

        await this.runSessionOperation(sessionId, async () => {
          if (apiReq.no_reply !== true && this.isSessionTurnActive(sessionId)) {
            throw new HarnessError("busy", "This session is already running. Queue the message or wait for the turn to finish.");
          }
          const permission = typeof apiReq.permission_mode === "string"
            ? fromHarnessPermissionMode(apiReq.permission_mode)
            : undefined;
          const tier = apiReq.service_tier;
          const serviceTier: ServiceTier | undefined =
            tier === "auto" ||
            tier === "off" ||
            tier === "priority" ||
            tier === "ultrafast" ||
            tier === "flex"
              ? tier
              : undefined;
          await this.applyNextTurnSettings(sessionId, client, {
            model: requestedModelSpec,
            provider: requestedProvider,
            effort: requestedEffort,
            permissionMode: permission,
            serviceTier,
          }, true);

          const workingDir = this.sessionWorkingDirs.get(sessionId);
          if (workingDir && this.newlyCreatedSessions.has(sessionId)) {
            await this.workspaceRegistry.attachSession(workingDir, sessionId);
            this.newlyCreatedSessions.delete(sessionId);
          }

          const noReply = apiReq.no_reply === true;
          // Use locally tracked user-message count instead of fetching the entire
          // multi-MB session transcript synchronously before every send_message.
          const beforeCount = this.lastUserMsgCountBySession.get(sessionId);
          const beforePrompt = this.lastUserPromptBySession.get(sessionId);
          let note = reminder;
          if (!noReply) {
            note = this.turnRecovery.sent(sessionId, { text: content, images }) ?? reminder;
            this.socketPool.markTurnActive(sessionId);
            this.runningTurns.setSentPrompt(sessionId, content);
            this.sendingPrompts.set(sessionId, { content, surfaceId });
          }
          sendDispatched = true;
          try {
            if (note && !noReply) {
              await client.sendMessageWithReminder(sessionId, content, images, note, {
                requireAccept: true, acceptTimeoutMs: 30_000,
              });
            } else {
              await client.sendMessage(sessionId, content, {
                images,
                ...(reminder ? { systemReminder: reminder } : {}),
                ...(noReply ? { noReply: true } : { requireAccept: true, acceptTimeoutMs: 30_000 }),
              });
            }
            if (!noReply) {
              if (beforeCount !== undefined) {
                this.lastUserMsgCountBySession.set(sessionId, beforeCount + 1);
              }
              this.lastUserPromptBySession.set(sessionId, content);
            }
          } catch (error) {
            // Not awaited: it needs this chat, which is ours until we return.
            if (isDisconnected(error) && this.turnRecovery.recover(sessionId)) {
              return;
            }
            if (error instanceof HarnessError && (error.code === "timeout" || error.code === "disconnected")) {
              const history = await this.getHistory(sessionId).catch(() => undefined);
              const users = history?.messages.filter((message) => message.role === "user");
              const lastUser = users && users.length > 0 ? users[users.length - 1] : undefined;
              const trimmedSent = content.trim();
              const lastMatches =
                lastUser !== undefined &&
                (lastUser.content === content ||
                  (trimmedSent.length > 0 &&
                    (lastUser.content.trim() === trimmedSent ||
                      lastUser.content.includes(trimmedSent))));
              const confirmed =
                lastMatches &&
                (beforeCount !== undefined
                  ? (users?.length ?? 0) > beforeCount
                  : content !== beforePrompt);
              if (confirmed) {
                return;
              }
              if (!noReply) this.socketPool.markTurnSettled(sessionId);
              throw new HarnessError("timeout", "Rayu could not confirm this prompt. Review session history before retrying.");
            }
            if (!noReply) this.socketPool.markTurnSettled(sessionId);
            throw error;
          } finally {
            this.runningTurns.setSentPrompt(sessionId, undefined);
            this.sendingPrompts.delete(sessionId);
          }
        });
        replyCallback({ ...replyMeta, ev: "ok" });
        return;
      }

      if (req === "cancel" && typeof apiReq.session_id === "string") {
        await this.cancelSession(apiReq.session_id);
        replyCallback({ ...replyMeta, ev: "ok" });
        return;
      }

      if (
        req === "permission_response" &&
        typeof apiReq.session_id === "string" &&
        typeof apiReq.request_id === "string"
      ) {
        const rawDecision = String(apiReq.decision ?? "deny");
        const decision: "allow_once" | "allow_always" | "deny" =
          rawDecision === "allow_always"
            ? "allow_always"
            : rawDecision === "allow" || rawDecision === "allow_once"
              ? "allow_once"
              : "deny";
        await this.respondPermission({
          sessionId: apiReq.session_id,
          requestId: apiReq.request_id,
          decision,
        });
        replyCallback({ ...replyMeta, ev: "ok" });
        return;
      }

      if (
        req === "set_model" &&
        typeof apiReq.session_id === "string" &&
        typeof apiReq.model === "string"
      ) {
        const res = await this.setSessionModel(apiReq.session_id, apiReq.model, {
          provider:
            typeof apiReq.provider === "string" ? apiReq.provider : undefined,
          apiMethod:
            typeof apiReq.api_method === "string"
              ? apiReq.api_method
              : typeof apiReq.apiMethod === "string"
                ? apiReq.apiMethod
                : undefined,
          applyNextTurn: apiReq.apply_next_turn === true,
        });
        replyCallback({
          ...replyMeta,
          ev: "ok",
          ...(res.deferred ? { deferred: true } : {}),
        });
        return;
      }

      if (
        req === "set_reasoning_effort" &&
        typeof apiReq.session_id === "string" &&
        typeof apiReq.effort === "string"
      ) {
        const res = await this.setSessionEffort(
          apiReq.session_id,
          apiReq.effort,
          { applyNextTurn: apiReq.apply_next_turn === true },
        );
        replyCallback({
          ...replyMeta,
          ev: "ok",
          ...(res.deferred ? { deferred: true } : {}),
        });
        return;
      }

      if (req === "set_permission_mode" && typeof apiReq.session_id === "string") {
        const uiMode = fromHarnessPermissionMode(
          String(apiReq.mode ?? "default"),
        );
        await this.setPermissionMode(apiReq.session_id, uiMode);
        replyCallback({ ...replyMeta, ev: "ok" });
        return;
      }

      const rawReqSessionId =
        typeof apiReq.session_id === "string" ? apiReq.session_id : undefined;
      const reqSessionId = rawReqSessionId
        ? await this.resolveAttachableSessionId(rawReqSessionId)
        : undefined;
      if (reqSessionId && reqSessionId !== rawReqSessionId) {
        apiReq.session_id = reqSessionId;
      }
      const client = reqSessionId
        ? await this.ensureAttachedClient(reqSessionId)
        : await this.getClient();

      if (req === "soft_interrupt" && typeof apiReq.session_id === "string") {
        const content = typeof apiReq.content === "string" ? apiReq.content : "";
        const images = normalizeImageAttachments(apiReq.images);
        const urgent = apiReq.urgent === true;
        const clientId =
          typeof apiReq.client_id === "string" && apiReq.client_id.length > 0
            ? apiReq.client_id
            : undefined;
        const steerSessionId = apiReq.session_id;
        const steer = { urgent, clientId, ...(images.length > 0 ? { images } : {}) };
        await this.steer(steerSessionId, { text: content, ...steer }, () =>
          client.softInterruptWithId(steerSessionId, content, steer),
        );
        replyCallback({ ...replyMeta, ev: "ok" });
        return;
      }

      if (
        req === "cancel_soft_interrupts" &&
        typeof apiReq.session_id === "string"
      ) {
        const clientIds = Array.isArray(apiReq.client_ids)
          ? apiReq.client_ids.filter(
              (x): x is string => typeof x === "string" && x.length > 0,
            )
          : [];
        if (
          clientIds.length > 0 &&
          (typeof client.supports !== "function" ||
            client.supports("soft_interrupt_ids"))
        ) {
          for (const id of clientIds) this.turnRecovery.unsteer(apiReq.session_id, id);
          const res = await client.cancelSoftInterruptsById(
            apiReq.session_id,
            clientIds,
          );
          replyCallback({
            ...replyMeta,
            ev: "soft_interrupts_cancelled",
            cancelled: res.cancelled,
            not_queued: res.notQueued,
          });
          return;
        }
        this.turnRecovery.unsteer(apiReq.session_id);
        await client.cancelSoftInterrupts(apiReq.session_id);
        replyCallback({ ...replyMeta, ev: "ok" });
        return;
      }

      const response = await client.request(
        apiReq as unknown as Parameters<RayucodeClient["request"]>[0],
      );
      replyCallback({ ...response, ...replyMeta });
    } catch (error) {
      const code = error instanceof HarnessError ? error.code : "internal";
      const message =
        error instanceof Error
          ? error.message
          : "Rayu could not complete the request.";
      const sessionId =
        typeof rawFrame.session_id === "string" ? rawFrame.session_id : undefined;
      const reqName =
        typeof rawFrame.req === "string"
          ? rawFrame.req
          : typeof rawFrame.type === "string"
            ? rawFrame.type
            : typeof rawFrame.op === "string"
              ? rawFrame.op
              : undefined;
      const isTurnMutation =
        (reqName === "send_message" || reqName === "user_input") &&
        sendDispatched;
      const isRepeatable =
        REPEATABLE_REQUESTS.test(reqName ?? "") ||
        (reqName === "send_message" && !sendDispatched);
      if (isRepeatable && (await isWorthAnotherRun(run, error))) {
        return this.handleHarnessRequest(rawFrame, replyCallback, surfaceId, run + 1);
      }
      replyCallback({
        ...replyMeta,
        ev: "error",
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(reqName ? { req: reqName } : {}),
        ...(!isTurnMutation ? { non_turn: true } : {}),
        code,
        message,
        ...(error instanceof HarnessError && error.detailCode
          ? { detail_code: error.detailCode }
          : {}),
        ...(error instanceof HarnessError && error.modelCode
          ? { model_code: error.modelCode }
          : {}),
        ...(error instanceof HarnessError && error.requestUrl
          ? { request_url: error.requestUrl }
          : {}),
        ...(error instanceof HarnessError &&
        typeof error.retryAfterSecs === "number"
          ? { retry_after_secs: error.retryAfterSecs }
          : {}),
        ...(error instanceof HarnessError && error.notice
          ? { notice: error.notice }
          : {}),
      });
    }
  }

  async refreshBackgroundProcesses(
    sessionId?: string,
  ): Promise<BackgroundProcessView[]> {
    const normalizedSessionId =
      typeof sessionId === "string" && sessionId.trim()
        ? sessionId.trim()
        : undefined;
    const targetSessionId = normalizedSessionId ?? this.activeSessionId;
    if (!targetSessionId) {
      if (!this.activeSessionId) {
        this.broadcastProcessesSnapshot();
      }
      this.syncBackgroundPollTimer();
      return [];
    }
    try {
      const out = await this.runtimeCommand(
        "background",
        ["list", "session"],
        targetSessionId,
      );
      const data =
        typeof out.data === "object" && out.data !== null
          ? (out.data as Record<string, unknown>)
          : {};
      const rawTasks = Array.isArray(data.tasks) ? data.tasks : [];
      const nextMap = new Map<string, BackgroundProcessView>();
      for (const item of rawTasks) {
        if (typeof item === "object" && item !== null) {
          const rec = item as Record<string, unknown>;
          const explicitSessionId =
            typeof rec.session_id === "string" && rec.session_id.trim()
              ? rec.session_id.trim()
              : typeof rec.sessionId === "string" && rec.sessionId.trim()
                ? rec.sessionId.trim()
                : undefined;
          if (explicitSessionId && explicitSessionId !== targetSessionId) {
            continue;
          }
          const mapped = mapRawBackgroundTask(rec, targetSessionId);
          nextMap.set(mapped.taskId, {
            ...mapped,
            sessionId: targetSessionId,
          });
        }
      }
      this.backgroundTasksBySession.set(targetSessionId, nextMap);
      this.broadcastProcessesSnapshot(targetSessionId);
      this.syncBackgroundPollTimer();
    } catch {
      // keep existing snapshot if bridge is offline
    }
    return this.getBackgroundTasks(targetSessionId);
  }

  removeCompletedBackgroundTasks(sessionId?: string): number {
    const targetSessionId = sessionId ?? this.activeSessionId;
    if (!targetSessionId) {
      return 0;
    }
    const sessionTasks = this.backgroundTasksBySession.get(targetSessionId);
    let removed = 0;
    if (sessionTasks) {
      for (const [id, task] of sessionTasks.entries()) {
        if (
          task.status === "completed" ||
          task.status === "failed" ||
          task.status === "superseded"
        ) {
          sessionTasks.delete(id);
          removed += 1;
        }
      }
    }
    this.broadcastProcessesSnapshot(targetSessionId);
    this.syncBackgroundPollTimer();
    return removed;
  }

  getActiveSwarm(): SwarmStatusView | null {
    return this.activeSwarm;
  }

  getActiveSwarmRaw(): Record<string, unknown> | null {
    return this.activeSwarmRaw;
  }

  /** A swarm has no name at first. People know it by the chat that started it. */
  private nameRawSwarms(
    raw: Record<string, unknown> | null,
  ): Record<string, unknown> | null {
    if (!raw || !Array.isArray(raw.swarms)) return raw;
    return {
      ...raw,
      swarms: raw.swarms.map((entry: Record<string, unknown>) => {
        const title = this.nameOfMainChat(entry);
        return entry.label || !title ? entry : { ...entry, title };
      }),
    };
  }

  private nameOfMainChat(swarm: Record<string, unknown>): string | undefined {
    const info = this.sessionInfoCache.get(String(swarm.coordinator_session_id ?? ""));
    return info?.save_label || info?.title;
  }

  /** The main chat may have got its name only now. One look at the list tells all names. */
  private async learnNamesOfSwarms(raw: Record<string, unknown>): Promise<void> {
    const swarms = Array.isArray(raw.swarms) ? (raw.swarms as Record<string, unknown>[]) : [];
    const unnamed = swarms.find((swarm) => !swarm.label && !this.nameOfMainChat(swarm));
    const chatId = unnamed?.coordinator_session_id;
    if (typeof chatId === "string") await this.refreshChatInfo(chatId).catch(() => {});
  }

  private computeSwarmDigest(
    swarm: SwarmStatusView | null,
    rawSnapshot: Record<string, unknown> | null,
  ): string {
    if (!swarm && !rawSnapshot) return "";
    const parts: string[] = [];
    if (swarm) {
      const lastBoard = swarm.board.at(-1);
      parts.push(
        `s:${swarm.swarmId}:${swarm.label}:${swarm.isLive !== false ? 1 : 0}:${swarm.planVersion}:${swarm.planLabel ?? ""}:${swarm.creditsUsed ?? ""}:${swarm.kvWarmPercent ?? ""}:${swarm.board.length}:${lastBoard?.seq ?? ""}:${lastBoard?.text.slice(-32) ?? ""}:${swarm.planItems.length}:${swarm.pendingProposals.length}:${swarm.worktrees.length}:${swarm.conflicts.length}`,
      );
      for (const a of swarm.agents) {
        const tailSlice = a.outputTail ? a.outputTail.slice(-64) : "";
        parts.push(
          `${a.agentId}|${a.status}|${a.model ?? ""}|${a.taskLabel ?? ""}|${a.liveStatus ?? ""}|${a.currentIntent ?? ""}|${a.worktreePath ?? ""}|${a.waitReason ?? ""}|${a.latestCompletionReport?.length ?? 0}|${a.stalledSecs ?? ""}|${a.pendingAttention ?? ""}|${a.outputTps ?? ""}|${a.outputTokens ?? ""}|${a.outputTail?.length ?? 0}:${tailSlice}|${a.filesTouched?.length ?? 0}|+${a.diffAdditions ?? 0}/-${a.diffDeletions ?? 0}|${a.todoItems?.length ?? 0}|${a.todoCompleted ?? 0}/${a.todoTotal ?? 0}|${a.updatedAtMs ?? 0}`,
        );
      }
    }
    if (rawSnapshot) {
      const swarms = Array.isArray(rawSnapshot.swarms)
        ? (rawSnapshot.swarms as Array<Record<string, unknown>>)
        : [];
      parts.push(`titles:${swarms.map((s) => String(s.title ?? "")).join("|")}`);
      const subagents = Array.isArray(rawSnapshot.subagents)
        ? (rawSnapshot.subagents as Array<Record<string, unknown>>)
        : [];
      parts.push(`raw_sub:${subagents.length}`);
      for (const s of subagents) {
        const rawTail = String(s.output_tail ?? "");
        const live =
          s.live_status && typeof s.live_status === "object"
            ? (s.live_status as Record<string, unknown>)
            : null;
        parts.push(
          `${String(s.subagent_id ?? s.id ?? s.session_id ?? "")}|${String(s.status ?? "")}|${String(live?.phase ?? "")}|${String(live?.tool_intent ?? live?.status_detail ?? "")}|${rawTail.length}:${rawTail.slice(-64)}`,
        );
      }
    }
    return parts.join(";");
  }

  private triggerSwarmRefreshFromEvent(): void {
    const now = Date.now();
    const elapsed = now - this.lastEventSwarmRefreshMs;
    if (elapsed >= 2_000) {
      if (this.swarmEventRefreshTimer) {
        clearTimeout(this.swarmEventRefreshTimer);
        this.swarmEventRefreshTimer = null;
      }
      this.lastEventSwarmRefreshMs = now;
      void this.refreshSwarmStatus().catch(() => {});
      return;
    }
    // Schedule a single trailing refresh so rapid spawn -> complete events
    // inside the 2s throttle window never leave the UI stuck on an earlier state.
    if (!this.swarmEventRefreshTimer) {
      this.swarmEventRefreshTimer = setTimeout(() => {
        this.swarmEventRefreshTimer = null;
        this.lastEventSwarmRefreshMs = Date.now();
        void this.refreshSwarmStatus().catch(() => {});
      }, 2_000 - elapsed);
      this.swarmEventRefreshTimer.unref?.();
    }
  }

  setActiveSwarm(
    swarm: SwarmStatusView | null,
    rawSnapshot?: Record<string, unknown> | null,
    options?: { fromLivePush?: boolean },
  ): void {
    const fromLivePush = Boolean(options?.fromLivePush);
    let next = swarm && swarm.agents.length > 0 ? swarm : null;
    if (
      next &&
      this.activeSwarm &&
      next.swarmId === this.activeSwarm.swarmId
    ) {
      // Field-level agent merge: Rust live `SwarmStatus` pushes carry rich live
      // telemetry (`live_status`, `files_touched`, tokens, TPS, `stalled_secs`,
      // `pending_attention`) while omitting `working_dir`, `latest_completion_report`,
      // and `subagents[]`, whereas `/swarm status` polls carry metadata & subagents
      // while omitting dynamic `runtime` telemetry. Merge both cleanly so neither wipes the other.
      const prevByKey = new Map<string, SwarmStatusView["agents"][number]>();
      for (const prevAgent of this.activeSwarm.agents) {
        if (prevAgent.sessionId) prevByKey.set(prevAgent.sessionId, prevAgent);
        if (prevAgent.agentId) prevByKey.set(prevAgent.agentId, prevAgent);
      }
      const mergedAgents = next.agents.map((incoming) => {
        const prev =
          (incoming.sessionId ? prevByKey.get(incoming.sessionId) : undefined) ??
          prevByKey.get(incoming.agentId);
        if (!prev) return incoming;
        if (fromLivePush) {
          return {
            ...incoming,
            worktreePath: incoming.worktreePath ?? prev.worktreePath,
            branch: incoming.branch ?? prev.branch,
            latestCompletionReport:
              incoming.latestCompletionReport ?? prev.latestCompletionReport,
            todoItems:
              incoming.todoItems && incoming.todoItems.length > 0
                ? incoming.todoItems
                : prev.todoItems,
            prompt: incoming.prompt ?? prev.prompt,
            model: incoming.model ?? prev.model,
            provider: incoming.provider ?? prev.provider,
            effort: incoming.effort ?? prev.effort,
            taskLabel: incoming.taskLabel ?? prev.taskLabel,
            reportBackToSessionId:
              incoming.reportBackToSessionId ?? prev.reportBackToSessionId,
          };
        }
        const isActive =
          incoming.status === "running" ||
          incoming.status === "spawned" ||
          incoming.status === "blocked";
        const mergedFiles =
          incoming.filesTouched && incoming.filesTouched.length > 0
            ? incoming.filesTouched
            : prev.filesTouched;
        return {
          ...incoming,
          liveStatus:
            incoming.liveStatus ?? (isActive ? prev.liveStatus : undefined),
          filesTouched: mergedFiles,
          contextTokens: incoming.contextTokens ?? prev.contextTokens,
          contextLimit: incoming.contextLimit ?? prev.contextLimit,
          outputTokens: incoming.outputTokens ?? prev.outputTokens,
          outputTps:
            incoming.outputTps ?? (isActive ? prev.outputTps : undefined),
          stalledSecs:
            incoming.stalledSecs ?? (isActive ? prev.stalledSecs : undefined),
          pendingAttention:
            incoming.pendingAttention ??
            (isActive ? prev.pendingAttention : undefined),
          waitReason:
            incoming.waitReason ?? (isActive ? prev.waitReason : undefined),
          activityAgeSecs:
            incoming.activityAgeSecs ??
            (isActive ? prev.activityAgeSecs : undefined),
        };
      });
      if (fromLivePush) {
        const seenIds = new Set(
          mergedAgents.flatMap((a) => [a.agentId, a.sessionId].filter(Boolean)),
        );
        const statusBySession = new Map<string, SwarmStatusView["agents"][number]["status"]>();
        for (const agent of mergedAgents) {
          if (agent.sessionId) statusBySession.set(agent.sessionId, agent.status);
          if (agent.agentId) statusBySession.set(agent.agentId, agent.status);
        }
        for (const prevAgent of this.activeSwarm.agents) {
          const isSub =
            prevAgent.kind === "subagent" ||
            prevAgent.kind === "review" ||
            prevAgent.kind === "judge";
          if (
            isSub &&
            !seenIds.has(prevAgent.agentId) &&
            !seenIds.has(prevAgent.sessionId)
          ) {
            const parentRef = prevAgent.parentId ?? prevAgent.reportBackToSessionId;
            const parentStatus = parentRef ? statusBySession.get(parentRef) : undefined;
            const parentSettled =
              parentStatus !== undefined &&
              parentStatus !== "running" &&
              parentStatus !== "spawned" &&
              parentStatus !== "blocked";
            if (parentSettled && prevAgent.status === "running") {
              mergedAgents.push({
                ...prevAgent,
                status:
                  parentStatus === "failed" || parentStatus === "crashed"
                    ? "failed"
                    : parentStatus === "stopped"
                      ? "stopped"
                      : "completed",
                liveStatus: undefined,
                outputTps: undefined,
              });
            } else {
              mergedAgents.push(prevAgent);
            }
          }
        }
      }
      let conflicts = next.conflicts;
      if (conflicts.length === 0) {
        const ownersByFile = new Map<string, string[]>();
        for (const agent of mergedAgents) {
          if (
            agent.role.toLowerCase() === "coordinator" ||
            agent.kind === "coordinator"
          ) {
            continue;
          }
          const seen = new Set<string>();
          const ownerKey = agent.sessionId || agent.agentId;
          for (const rawFile of agent.filesTouched ?? []) {
            const clean = rawFile.split(":")[0]?.trim();
            if (!clean || seen.has(clean)) continue;
            seen.add(clean);
            const list = ownersByFile.get(clean) ?? [];
            if (!list.includes(ownerKey)) list.push(ownerKey);
            ownersByFile.set(clean, list);
          }
        }
        const computed: SwarmStatusView["conflicts"] = [];
        for (const [filePath, owners] of ownersByFile.entries()) {
          if (owners.length >= 2) {
            computed.push({ path: filePath, agents: owners });
          }
        }
        conflicts = computed;
      }
      next = {
        ...next,
        agents: mergedAgents,
        conflicts,
      };
    }
    const nextRaw =
      rawSnapshot !== undefined
        ? this.nameRawSwarms(
            compactRawSwarmSnapshot(
              fromLivePush || !rawSnapshot
                ? rawSnapshot
                : {
                    ...rawSnapshot,
                    members: mergeRawSwarmMembers(this.activeSwarmRaw?.members, rawSnapshot.members, false),
                  },
            ),
          )
        : next
          ? this.activeSwarmRaw
          : null;
    const digest = this.computeSwarmDigest(next, nextRaw);
    const changed = digest !== this.activeSwarmDigest;
    if (Array.isArray(nextRaw?.board)) noteEndings(nextRaw.board);
    if (next) this.closePermissionsOfEndedAgents(next.agents);
    this.activeSwarm = next;
    this.activeSwarmRaw = nextRaw;
    this.activeSwarmDigest = digest;
    this.syncSwarmPollTimer();
    if (changed) {
      // The swarm view reads the raw snapshot, as on Desktop. Its own tab needs nothing else.
      this.broadcastToSurfaces(
        { type: "rayucode.swarm.snapshot", swarm: null, rawSnapshot: nextRaw },
        (surface) => surface.surface === "swarmTab",
      );
      this.broadcastToSurfaces(
        { type: "rayucode.swarm.snapshot", swarm: next, rawSnapshot: nextRaw },
        (surface) => surface.surface !== "swarmTab",
      );
      this.emit("swarmChanged", next);
      this.emit("stateChanged");
    }
  }

  async refreshSwarmStatus(swarmId?: string): Promise<SwarmStatusView | null> {
    if (this.bridgeManager.getStatus().state !== "connected") {
      return this.activeSwarm;
    }
    if (!swarmId && this.swarmRefreshInFlight) {
      // Queue one fresh post-flight poll so a turn_done/status transition arriving
      // mid-poll never gets stuck on the stale pre-transition response.
      this.swarmRefreshPendingAfterInFlight = true;
      return this.swarmRefreshInFlight;
    }
    const task = (async (): Promise<SwarmStatusView | null> => {
      try {
        const out = await this.runtimeCommand("swarm", ["status"]);
        const data =
          typeof out.data === "object" && out.data !== null
            ? (out.data as Record<string, unknown>)
            : {};
        await this.learnNamesOfSwarms(data);
        const mapped = mapRawSwarmStatus(data, swarmId);
        const hasRawSubagents =
          Array.isArray(data.subagents) && data.subagents.length > 0;
        this.setActiveSwarm(
          mapped,
          mapped || hasRawSubagents ? data : null,
        );
        return this.activeSwarm;
      } catch {
        return this.activeSwarm;
      }
    })();
    if (!swarmId) {
      const inFlight = task.finally(() => {
        if (this.swarmRefreshInFlight === inFlight) {
          this.swarmRefreshInFlight = null;
          if (this.swarmRefreshPendingAfterInFlight) {
            this.swarmRefreshPendingAfterInFlight = false;
            void this.refreshSwarmStatus().catch(() => {});
          }
        }
      });
      this.swarmRefreshInFlight = inFlight;
      return inFlight;
    }
    return task;
  }

  private syncSwarmPollTimer(): void {
    const hasActiveAgents = Boolean(
      this.activeSwarm?.agents.some((a) => {
        const status = String(a.status ?? "").toLowerCase();
        return (
          status === "running" ||
          status === "streaming" ||
          status === "thinking" ||
          status === "spawned" ||
          status === "blocked"
        );
      }),
    );
    const shouldPoll = hasActiveAgents && this.surfaces.size > 0;
    if (shouldPoll && !this.swarmPollTimer) {
      this.swarmPollTimer = setInterval(() => {
        if (this.surfaces.size === 0) {
          this.syncSwarmPollTimer();
          return;
        }
        void this.refreshSwarmStatus();
      }, 4_000);
      this.swarmPollTimer.unref?.();
    } else if (!shouldPoll && this.swarmPollTimer) {
      clearInterval(this.swarmPollTimer);
      this.swarmPollTimer = null;
    }
  }

  private broadcastProcessesSnapshot(sessionId = this.activeSessionId): void {
    const isActive = sessionId === this.activeSessionId;
    if (!isActive && !(sessionId && this.isShown(sessionId))) return;
    const tasks = this.getBackgroundTasks(sessionId);
    this.broadcastToSurfaces(
      {
        type: "rayucode.processes.snapshot",
        sessionId,
        tasks,
      },
      (surface) => surface.surface !== "swarmTab",
    );
    if (!isActive) return;
    this.emit("processesChanged", tasks);
    this.emit("stateChanged");
  }

  /** The chats that are on a page and have a background task at work. */
  private chatsWithRunningTasks(): string[] {
    return [...this.backgroundTasksBySession.keys()].filter(
      (chatId) =>
        (chatId === this.activeSessionId || this.isShown(chatId)) &&
        this.getBackgroundTasks(chatId).some(
          (task) => task.status === "running" || task.status === "stalled",
        ),
    );
  }

  private syncBackgroundPollTimer(): void {
    const hasRunning = this.chatsWithRunningTasks().length > 0;
    if (hasRunning && !this.backgroundPollTimer) {
      this.backgroundPollTimer = setInterval(() => {
        for (const chatId of this.chatsWithRunningTasks()) {
          void this.refreshBackgroundProcesses(chatId);
        }
      }, 3_000);
      this.backgroundPollTimer.unref?.();
    } else if (!hasRunning && this.backgroundPollTimer) {
      clearInterval(this.backgroundPollTimer);
      this.backgroundPollTimer = null;
    }
  }

  dispose(): void {
    this.frameCoalescer.flushAll();
    this.frameCoalescer.dispose();
    if (this.catalogTimer) {
      clearTimeout(this.catalogTimer);
      this.catalogTimer = undefined;
    }
    this.pendingCatalogSessions.clear();
    this.catalogBroadcastAll = false;
    this.catalogCredentialsChanged = false;
    if (this.backgroundPollTimer) {
      clearInterval(this.backgroundPollTimer);
      this.backgroundPollTimer = null;
    }
    if (this.swarmPollTimer) {
      clearInterval(this.swarmPollTimer);
      this.swarmPollTimer = null;
    }
    if (this.swarmEventRefreshTimer) {
      clearTimeout(this.swarmEventRefreshTimer);
      this.swarmEventRefreshTimer = null;
    }
    this.streamingBySession.clear();
    this.runningTurns.clear();
    this.sendingPrompts.clear();
    this.shownClients.clear();
    this.pendingModelBySession.clear();
    this.pendingEffortBySession.clear();
    this.pendingPermissionModeBySession.clear();
    this.appliedModelBySession.clear();
    this.appliedEffortBySession.clear();
    this.isTurnStreaming = false;
    this.workspaceUnsub?.();
    this.workspaceUnsub = null;
    this.folderWatchDisposable?.dispose();
    this.folderWatchDisposable = null;
    if (this.ownsWorkspaceRegistry) {
      this.workspaceRegistry.dispose();
    }
    this.socketPool.closeAll();
    this.surfaces.clear();
  }
}
