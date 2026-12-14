import {
  formatSwarmElapsed,
  formatSwarmLivePhase,
  unwrapSwarmTldrContent,
  type SwarmActivityModel,
  type SwarmAgentKind,
  type SwarmAgentLifecycleStatus,
  type SwarmAgentNode,
  type SwarmDialogueKind,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";

import { basenameOfPath, isCoordinatorAgent } from "./helpers";
import type {
  SharedSwarmAgent,
  SharedSwarmAgentKind,
  SharedSwarmAgentState,
  SharedSwarmBoardKind,
  SharedSwarmBoardMessage,
  SharedSwarmConflict,
  SharedSwarmPlanProposal,
  SharedSwarmPlanScope,
  SharedSwarmState,
  SharedSwarmSummary,
  SharedSwarmTodoItem,
  SharedSwarmToolIntent,
  SharedSwarmWorktree,
} from "./types";

const WAKEABLE_RUST_STATUSES = new Set([
  "ready",
  "idle",
  "waiting",
  "paused",
  "failed",
  "crashed",
  "error",
]);

const TERMINAL_RUST_STATUSES = new Set([
  "completed",
  "done",
  "stopped",
  "closed",
  "disconnected",
  "killed",
  "removed",
  "left",
  "exited",
  "terminated",
]);

const SALVAGEABLE_RUST_STATUSES = new Set([
  "failed",
  "crashed",
  "stopped",
  "closed",
  "killed",
  "dead",
  "terminated",
]);

const MAX_OUTPUT_TAIL_CHARS = 1_200;
const MAX_TEXT_FIELD_CHARS = 1_500;
const MAX_TLDR_CHARS = 280;
const MAX_PROMPT_CHARS = 800;
const MAX_FILES_PER_AGENT = 40;
const MAX_BOARD_MESSAGES = 80;

const MAX_SYNC_OUTPUT_TAIL_CHARS = 800;
const MAX_SYNC_PROMPT_CHARS = 600;
const MAX_SYNC_TEXT_CHARS = 1_000;
const MAX_SYNC_FILES_PER_AGENT = 30;
const MAX_SYNC_MESSAGES = 40;

function truncateHead(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}…`;
}

function truncateTail(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `…${value.slice(value.length - maxChars)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function parseOutputTps(liveStatus: Record<string, unknown> | null): number | undefined {
  const direct = asNumber(liveStatus?.output_tps);
  if (direct !== undefined) return Math.max(0, direct);
  const milli = asNumber(liveStatus?.output_tps_milli);
  if (milli !== undefined) return Math.max(0, milli / 1000);
  return undefined;
}

function formatRustAgentAttention(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || undefined;
  }
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const summary = asString(rec.summary).trim();
  if (summary) return summary;
  const detail = asString(rec.detail).trim();
  if (detail) return detail;
  const kind = asString(rec.kind).trim();
  return kind || undefined;
}

function formatRustTodoProgress(raw: unknown): string | undefined {
  if (Array.isArray(raw) && raw.length >= 2) {
    const done = asNumber(raw[0]);
    const total = asNumber(raw[1]);
    if (done !== undefined && total !== undefined && total > 0) {
      return `${done} / ${total} todos`;
    }
  }
  const str = asString(raw).trim();
  return str || undefined;
}

function formatTimeFromMs(timestampMs?: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) {
    return "now";
  }
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return "now";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatRustRoleLabel(rawRole: string | undefined, kind?: string): string {
  const normalized = (rawRole || "").trim();
  if (normalized) {
    const lower = normalized.toLowerCase();
    if (lower === "coordinator") return "Coordinator";
    if (lower === "worker") return "Worker";
    if (lower === "verifier") return "Verifier";
    if (lower === "reviewer" || lower === "review") return "Reviewer";
    if (lower === "researcher" || lower === "explore") return "Researcher";
    if (lower === "worktree_manager" || lower === "worktree manager") {
      return "Worktree Manager";
    }
    if (lower === "judge") return "Judge";
    if (lower === "subagent") return "Subagent";
    return normalized
      .split(/[_\s-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }
  if (kind) {
    return formatRustRoleLabel(kind);
  }
  return "Worker";
}

export function mapRustStatusToSharedAgentState(
  rawStatus: string | undefined,
  isCoordinator: boolean,
): SharedSwarmAgentState {
  const status = (rawStatus || "").trim().toLowerCase();
  if (isCoordinator && (!status || status === "ready" || status === "idle" || status === "active")) {
    return "coordinating";
  }
  switch (status) {
    case "coordinating":
      return "coordinating";
    case "running":
    case "streaming":
    case "thinking":
    case "active":
    case "working":
    case "spawned":
    case "starting":
    case "in_progress":
    case "busy":
      return "running";
    case "completed":
    case "done":
    case "finished":
    case "succeeded":
      return "completed";
    case "paused":
    case "waiting":
    case "idle":
    case "ready":
      return "paused";
    case "blocked":
    case "stalled":
    case "needs_attention":
      return "blocked";
    case "failed":
    case "crashed":
    case "error":
      return "failed";
    case "stopped":
    case "closed":
    case "disconnected":
    case "killed":
    case "removed":
    case "left":
    case "terminated":
    case "exited":
      return "stopped";
    default:
      return isCoordinator ? "coordinating" : "paused";
  }
}

export function canResumeRustStatus(
  rawStatus: string | undefined,
  isCoordinator: boolean,
  isLive = true,
): boolean {
  if (isCoordinator || !isLive) return false;
  const status = (rawStatus || "").trim().toLowerCase();
  if (!status || TERMINAL_RUST_STATUSES.has(status)) return false;
  return WAKEABLE_RUST_STATUSES.has(status);
}

export function canSalvageRustStatus(
  rawStatus: string | undefined,
  isCoordinator: boolean,
): boolean {
  if (isCoordinator) return false;
  const status = (rawStatus || "").trim().toLowerCase();
  return SALVAGEABLE_RUST_STATUSES.has(status);
}

/**
 * Parses Rust `SwarmToolIntent` (`{ tool_name, intent, status, progress? }`)
 * as well as legacy `{ toolName, intent, done }` shapes.
 */
export function normalizeRustToolIntents(raw: unknown): SharedSwarmToolIntent[] {
  if (!Array.isArray(raw)) return [];
  const intents: SharedSwarmToolIntent[] = [];
  for (const item of raw) {
    const obj = asRecord(item);
    if (!obj) continue;
    const toolName =
      asString(obj.tool_name) || asString(obj.toolName) || "tool";
    const intent = asString(obj.intent) || asString(obj.summary) || toolName;
    const rawStatus = asString(obj.status).toLowerCase();
    let status: SharedSwarmToolIntent["status"];
    if (rawStatus === "running" || rawStatus === "in_progress") {
      status = "running";
    } else if (rawStatus === "error" || rawStatus === "failed") {
      status = "error";
    } else if (rawStatus === "completed" || rawStatus === "done") {
      status = "completed";
    } else if (typeof obj.done === "boolean") {
      status = obj.done ? "completed" : "running";
    } else {
      status = "completed";
    }

    const progressObj = asRecord(obj.progress);
    const current = asNumber(progressObj?.current);
    const total = asNumber(progressObj?.total);
    const unit = asString(progressObj?.unit) || undefined;

    intents.push({
      toolName,
      intent,
      status,
      ...(current !== undefined && total !== undefined && total > 0
        ? { progress: { current, total, unit } }
        : {}),
    });
  }
  return intents;
}

function normalizeTodoItems(raw: unknown): {
  todoLane: SharedSwarmTodoItem[];
  toolIntents: SharedSwarmToolIntent[];
} {
  if (!Array.isArray(raw)) return { todoLane: [], toolIntents: [] };
  const todoLane: SharedSwarmTodoItem[] = [];
  const allIntents: SharedSwarmToolIntent[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = asRecord(raw[i]);
    if (!item) continue;
    const text =
      asString(item.content) ||
      asString(item.text) ||
      asString(item.title) ||
      `Task ${i + 1}`;
    const rawStatus = asString(item.status).toLowerCase();
    const status: SharedSwarmTodoItem["status"] =
      rawStatus === "completed" || rawStatus === "done"
        ? "done"
        : rawStatus === "in_progress" ||
            rawStatus === "running" ||
            rawStatus === "now"
          ? "now"
          : "pending";
    const toolIntents = normalizeRustToolIntents(
      item.tool_intents ?? item.toolIntents,
    );
    if (toolIntents.length > 0) {
      allIntents.push(...toolIntents);
    }
    todoLane.push({
      id: asString(item.id) || `todo_${i}`,
      text,
      status,
      ...(toolIntents.length > 0 ? { toolIntents } : {}),
    });
  }
  return { todoLane, toolIntents: allIntents };
}

function resolveMemberDisplayName(
  sessionId: string | undefined,
  fallbackName: string | undefined,
  nameBySessionId: ReadonlyMap<string, string>,
): string {
  if (fallbackName && fallbackName.trim()) return fallbackName.trim();
  if (sessionId && nameBySessionId.has(sessionId)) {
    return nameBySessionId.get(sessionId)!;
  }
  if (sessionId && sessionId.trim()) {
    return sessionId.length > 14 ? sessionId.slice(0, 12) : sessionId;
  }
  return "agent";
}

function normalizeWorktreeLabel(workingDir: string | undefined, isCoord: boolean): string {
  const dir = (workingDir || "").trim();
  if (!dir) return isCoord ? "root" : "main";
  const normalized = dir.replace(/\\/g, "/");
  const wtMatch = normalized.match(/(?:^|\/)(?:\.worktrees|worktrees)\/([^/]+)/i);
  if (wtMatch?.[1]) {
    return `wt/${wtMatch[1]}`;
  }
  return basenameOfPath(normalized) || (isCoord ? "root" : "main");
}

function mapDialogueKindToBoardKind(kind: SwarmDialogueKind): SharedSwarmBoardKind {
  switch (kind) {
    case "spawn":
      return "spawn";
    case "dm":
      return "dm";
    case "broadcast":
      return "broadcast";
    case "channel":
      return "channel";
    case "report":
      return "report";
    case "subagent":
      return "subagent";
    case "lifecycle":
    default:
      return "lifecycle";
  }
}

/**
 * Parses a Rust `SwarmEvent` entry from `/swarm status` (`board[]`).
 * Handles BOTH internally-tagged `#[serde(tag = "type", rename_all = "snake_case")]`
 * (actual Rust `SwarmEventType` with all 7 variants) AND externally-tagged legacy objects.
 */
export function normalizeRustBoardEvent(
  rawEntry: unknown,
  index: number,
  nameBySessionId: ReadonlyMap<string, string>,
): SharedSwarmBoardMessage | null {
  const entry = asRecord(rawEntry);
  if (!entry) return null;

  const id = String(entry.id ?? entry.seq ?? `board_${index}`);
  const seq = asNumber(entry.seq) ?? asNumber(entry.id);
  const fromSession = asString(entry.session_id) || asString(entry.from_session);
  const from = resolveMemberDisplayName(
    fromSession,
    asString(entry.session_name) || asString(entry.from_name),
    nameBySessionId,
  );
  const timestampMs =
    asNumber(entry.timestamp_ms) ?? asNumber(entry.timestampMs);
  const time = asString(entry.time) || formatTimeFromMs(timestampMs);

  // Extract event payload (either nested under `event` or flattened on `entry`)
  const rawEvent = asRecord(entry.event) ?? entry;
  let variantType = asString(rawEvent.type).toLowerCase();
  let payload: Record<string, unknown> = rawEvent;

  // Support externally-tagged legacy fixtures like `{ Notification: { ... } }`
  if (!variantType) {
    const keys = Object.keys(rawEvent);
    if (keys.length === 1) {
      const candidateKey = keys[0]!;
      const inner = asRecord(rawEvent[candidateKey]);
      if (inner) {
        variantType = candidateKey
          .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
          .toLowerCase();
        payload = inner;
      }
    }
  }

  switch (variantType) {
    case "notification": {
      const notifType = asString(payload.notification_type).toLowerCase();
      const rawMessage = asString(payload.message) || asString(payload.text);
      const unwrapped = unwrapSwarmTldrContent(rawMessage);
      const tldr = truncateHead(
        asString(payload.tldr) || unwrapped.tldr || "",
        MAX_TLDR_CHARS,
      ) || undefined;
      const body = truncateHead(
        unwrapped.body || rawMessage,
        MAX_TEXT_FIELD_CHARS,
      );
      const toSession = asString(payload.to_session) || undefined;
      const channel = asString(payload.channel) || undefined;
      const to =
        asString(payload.to_name) ||
        (toSession ? nameBySessionId.get(toSession) ?? toSession : undefined) ||
        (channel ? `#${channel}` : "all");

      let kind: SharedSwarmBoardKind = "broadcast";
      if (
        notifType.includes("report") ||
        notifType.includes("complete") ||
        notifType.includes("output")
      ) {
        kind = "report";
      } else if (channel) {
        kind = "channel";
      } else if (toSession || (to !== "all" && to !== "swarm")) {
        kind = "dm";
      }

      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to,
        toId: toSession,
        channel,
        tldr,
        text: body || tldr || "Notification",
        tag: notifType || kind,
        kind,
        isOk: !notifType.includes("error") && !notifType.includes("fail"),
      };
    }

    case "file_touch": {
      const path = asString(payload.path);
      const op = asString(payload.op) || "touch";
      const summary =
        asString(payload.intent) ||
        asString(payload.summary) ||
        asString(payload.detail);
      const text = summary
        ? `${op} ${path} — ${summary}`
        : `${op} ${path || "file"}`;
      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "workspace",
        text,
        tag: `file:${op}`,
        kind: "file_touch",
        isOk: true,
      };
    }

    case "plan_update": {
      const count = asNumber(payload.item_count) ?? 0;
      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "all",
        text: `Updated shared plan (${count} item${count === 1 ? "" : "s"})`,
        tag: "plan",
        kind: "plan",
        isOk: true,
      };
    }

    case "plan_proposal": {
      const count = asNumber(payload.item_count) ?? 0;
      const proposer = asString(payload.proposer_session);
      const proposerName = resolveMemberDisplayName(
        proposer || fromSession,
        asString(entry.session_name),
        nameBySessionId,
      );
      return {
        id,
        seq,
        time,
        timestampMs,
        from: proposerName,
        fromId: proposer || fromSession || proposerName,
        to: "coordinator",
        text: `Proposed plan update (${count} item${count === 1 ? "" : "s"})`,
        tag: "proposal",
        kind: "plan",
        isOk: true,
      };
    }

    case "context_update": {
      const key = asString(payload.key) || "context";
      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "all",
        text: `Updated shared context "${key}"`,
        tag: "context",
        kind: "broadcast",
        isOk: true,
      };
    }

    case "status_change": {
      const oldStatus = asString(payload.old_status) || "unknown";
      const newStatus = asString(payload.new_status) || "unknown";
      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "swarm",
        text: `Status changed: ${oldStatus} -> ${newStatus}`,
        tag: "status",
        kind: "lifecycle",
        isOk: newStatus !== "failed" && newStatus !== "crashed",
      };
    }

    case "member_change": {
      const action = asString(payload.action) || "updated";
      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "swarm",
        text: `${from} ${action} swarm`,
        tag: "member",
        kind: "lifecycle",
        isOk: action !== "left",
      };
    }

    default: {
      const rawText =
        asString(payload.message) ||
        asString(payload.text) ||
        asString(entry.text);
      if (!rawText) return null;
      const unwrapped = unwrapSwarmTldrContent(rawText);
      return {
        id,
        seq,
        time,
        timestampMs,
        from,
        fromId: fromSession || from,
        to: asString(entry.to) || asString(payload.to_name) || "all",
        tldr:
          truncateHead(
            asString(payload.tldr) || unwrapped.tldr || "",
            MAX_TLDR_CHARS,
          ) || undefined,
        text: truncateHead(unwrapped.body || rawText, MAX_TEXT_FIELD_CHARS),
        tag: asString(entry.tag) || "board",
        kind: "broadcast",
      };
    }
  }
}

/**
 * Computes workspace file-overlap conflicts across distinct non-coordinator agents.
 */
export function computeAgentFileConflicts(
  agents: readonly SharedSwarmAgent[],
): SharedSwarmConflict[] {
  const fileOwners = new Map<string, Array<{ id: string; name: string }>>();
  for (const agent of agents) {
    if (isCoordinatorAgent(agent)) continue;
    const seenForAgent = new Set<string>();
    for (const rawFile of agent.readFiles ?? []) {
      const clean = rawFile.split(":")[0]?.trim();
      if (!clean || seenForAgent.has(clean)) continue;
      seenForAgent.add(clean);
      const list = fileOwners.get(clean) ?? [];
      list.push({ id: agent.id, name: agent.name });
      fileOwners.set(clean, list);
    }
  }

  const conflicts: SharedSwarmConflict[] = [];
  for (const [file, owners] of fileOwners.entries()) {
    if (owners.length >= 2) {
      conflicts.push({
        id: `conflict:${file}`,
        file,
        agentIds: owners.map((o) => o.id),
        agentNames: owners.map((o) => o.name),
      });
    }
  }
  return conflicts;
}

export interface NormalizedRustSwarmResult {
  swarm: SharedSwarmState;
  swarms: SharedSwarmSummary[];
  available: boolean;
  unavailableReason?: string;
}

/**
 * Canonical Rust `/swarm status` payload normalizer shared across Desktop and VS Code.
 * Preserves:
 * - all members (with real roles, `report_back_to_session_id`, `tool_intents`, context/TPS/stall telemetry)
 * - all in-process `subagents[]` tethered to `parent_session_id`
 * - all 7 internally-tagged `SwarmEventType` board events
 * - `plans[]` preserving exact Rust statuses (`queued`, `running`, `completed`, `failed`, `blocked`)
 * - `pending_proposals[]`
 * - Rust-accurate `canResume` & `canSalvage`
 * - computed file-overlap `conflicts`
 */
export function normalizeRustSwarmStatus(
  raw: unknown,
  options?: {
    selectedSwarmId?: string | null;
    fallbackTitle?: string;
  },
): NormalizedRustSwarmResult {
  const root = asRecord(raw) ?? {};
  const enabled = root.enabled !== false;
  const rawSwarms = Array.isArray(root.swarms) ? root.swarms : [];

  const summaries: SharedSwarmSummary[] = rawSwarms
    .map((entry) => {
      const s = asRecord(entry);
      if (!s) return null;
      const swarmId = asString(s.swarm_id) || asString(s.id);
      if (!swarmId) return null;
      const members = Array.isArray(s.members) ? s.members : [];
      const title =
        asString(s.label) ||
        asString(s.title) ||
        `Swarm ${swarmId.slice(0, 8)}`;
      return {
        swarmId,
        title,
        memberCount: asNumber(s.member_count) ?? members.length,
      };
    })
    .filter((item): item is SharedSwarmSummary => item !== null);

  const requestedSwarmId =
    options?.selectedSwarmId?.trim() ||
    asString(root.swarm_id).trim() ||
    summaries[0]?.swarmId ||
    "";

  const selectedRawSwarm =
    rawSwarms.find((entry) => {
      const s = asRecord(entry);
      return (asString(s?.swarm_id) || asString(s?.id)) === requestedSwarmId;
    }) ?? rawSwarms[0];
  const selectedSwarmRec = asRecord(selectedRawSwarm);

  const rootMembers = Array.isArray(root.members) ? root.members : [];
  const filteredRootMembers = requestedSwarmId
    ? rootMembers.filter((m) => {
        const sid = asString(asRecord(m)?.swarm_id);
        return !sid || sid === requestedSwarmId;
      })
    : rootMembers;
  const rawMembers: unknown[] =
    Array.isArray(selectedSwarmRec?.members) &&
    selectedSwarmRec.members.length > 0
      ? selectedSwarmRec.members
      : filteredRootMembers.length > 0
        ? filteredRootMembers
        : rootMembers;

  const rawSubagents: unknown[] = Array.isArray(root.subagents)
    ? root.subagents
    : Array.isArray(selectedSwarmRec?.subagents)
      ? selectedSwarmRec.subagents
      : [];

  // Pass 1: Build session_id -> friendly name lookup
  const nameBySessionId = new Map<string, string>();
  const idBySessionId = new Map<string, string>();
  for (let i = 0; i < rawMembers.length; i += 1) {
    const m = asRecord(rawMembers[i]);
    if (!m) continue;
    const sessionId = asString(m.session_id) || asString(m.sessionId);
    const id = sessionId || asString(m.id) || `member_${i}`;
    const name =
      asString(m.friendly_name) ||
      asString(m.name) ||
      (sessionId ? sessionId.slice(0, 10) : `agent-${i + 1}`);
    if (sessionId) {
      nameBySessionId.set(sessionId, name);
      idBySessionId.set(sessionId, id);
    }
  }

  // Pass 2: Normalize swarm members
  const agents: SharedSwarmAgent[] = [];
  const worktrees: SharedSwarmWorktree[] = [];
  const seenWorktrees = new Set<string>();
  let coordinatorId: string | undefined;

  for (let i = 0; i < rawMembers.length; i += 1) {
    const m = asRecord(rawMembers[i]);
    if (!m) continue;
    const runtime = asRecord(m.runtime);
    const liveStatus = asRecord(m.live_status ?? runtime?.live_status);

    const sessionId = asString(m.session_id) || asString(m.sessionId);
    const id = sessionId || asString(m.id) || `member_${i}`;
    const rawRole = asString(m.role);
    const isCoord = rawRole.toLowerCase() === "coordinator";
    if (isCoord && !coordinatorId) coordinatorId = id;

    const name =
      asString(m.friendly_name) ||
      asString(m.name) ||
      (isCoord ? "coordinator" : `worker-${i + 1}`);
    const role = formatRustRoleLabel(rawRole || (isCoord ? "coordinator" : "worker"));

    const rawStatus = asString(m.status);
    const rawCompletionReport = asString(m.latest_completion_report);
    const completionReport = rawCompletionReport
      ? truncateHead(rawCompletionReport, MAX_TEXT_FIELD_CHARS)
      : undefined;
    const isLive =
      m.live !== false &&
      m.is_live !== false &&
      selectedSwarmRec?.live !== false &&
      selectedSwarmRec?.is_live !== false;
    const baseState = mapRustStatusToSharedAgentState(rawStatus, isCoord);
    const state: SharedSwarmAgentState =
      !isCoord &&
      completionReport &&
      (rawStatus.trim().toLowerCase() === "idle" ||
        rawStatus.trim().toLowerCase() === "ready")
        ? "completed"
        : baseState;
    const workingDir = asString(m.working_dir) || asString(m.workingDir);
    const worktreeLabel = normalizeWorktreeLabel(workingDir, isCoord);
    const hasIsolatedWorktree =
      Boolean(workingDir) &&
      (worktreeLabel.startsWith("wt/") || Boolean(m.worktree_path));

    const reportBackSessionId =
      asString(m.report_back_to_session_id) || asString(m.parent_session_id);
    const parentId =
      (reportBackSessionId && idBySessionId.get(reportBackSessionId)) ||
      (isCoord ? undefined : coordinatorId);
    const reportsTo =
      reportBackSessionId && nameBySessionId.has(reportBackSessionId)
        ? nameBySessionId.get(reportBackSessionId)
        : !isCoord && coordinatorId
          ? nameBySessionId.get(coordinatorId) ?? "coordinator"
          : undefined;

    const { todoLane, toolIntents } = normalizeTodoItems(
      m.todo_items ?? m.todoItems,
    );
    const doneTodos = todoLane.filter((t) => t.status === "done").length;
    const totalTodos = todoLane.length;
    const elapsedSecs =
      asNumber(m.elapsed_secs) ?? asNumber(runtime?.elapsed_secs);
    const activityAgeSecs =
      asNumber(m.activity_age_secs) ?? asNumber(runtime?.activity_age_secs);
    const stalledSecs =
      asNumber(m.stalled_secs) ??
      asNumber(runtime?.stalled_secs) ??
      (state === "running" && activityAgeSecs !== undefined && activityAgeSecs >= 60
        ? activityAgeSecs
        : undefined);

    const filesTouchedRaw = Array.isArray(m.files_touched)
      ? m.files_touched
      : Array.isArray(runtime?.files_touched)
        ? runtime.files_touched
        : [];
    const readFiles = filesTouchedRaw
      .slice(-MAX_FILES_PER_AGENT)
      .map((f) => asString(f).trim())
      .filter(Boolean);

    const phase = asString(liveStatus?.phase);
    const toolName = asString(liveStatus?.tool_name) || asString(liveStatus?.toolName);
    const toolIntent =
      asString(liveStatus?.tool_intent) || asString(liveStatus?.toolIntent);
    const statusDetail =
      asString(liveStatus?.status_detail) || asString(liveStatus?.statusDetail);
    const livePhase =
      toolIntent ||
      (toolName ? `Running ${toolName}` : "") ||
      statusDetail ||
      phase ||
      undefined;

    const taskLabel =
      asString(m.task_label) ||
      asString(m.detail) ||
      statusDetail ||
      (isCoord ? "Coordinating active swarm" : "Assigned swarm task");

    const contextTokens =
      asNumber(m.context_tokens) ?? asNumber(runtime?.context_tokens);
    const contextLimit =
      asNumber(m.context_limit) ?? asNumber(runtime?.context_limit);
    const outputTokens =
      asNumber(m.output_tokens) ??
      asNumber(runtime?.output_tokens) ??
      asNumber(liveStatus?.output_tokens);
    const outputTps = parseOutputTps(liveStatus);
    const pendingAttention =
      formatRustAgentAttention(m.pending_attention) ||
      formatRustAgentAttention(runtime?.pending_attention) ||
      asString(m.wait_reason).trim() ||
      asString(runtime?.wait_reason).trim() ||
      asString(runtime?.todo_blocked_reason).trim() ||
      undefined;

    agents.push({
      id,
      name,
      role,
      kind: isCoord ? "coordinator" : "worker",
      worktree: worktreeLabel,
      worktreePath: hasIsolatedWorktree ? workingDir : undefined,
      branch: hasIsolatedWorktree ? worktreeLabel : undefined,
      state,
      task: taskLabel,
      model: asString(m.model) || asString(runtime?.model) || "default",
      effort: asString(m.effort) || asString(runtime?.effort) || undefined,
      laneProgressLabel:
        totalTodos > 0
          ? `${doneTodos} / ${totalTodos} todos`
          : formatRustTodoProgress(m.todo_progress) || (isCoord ? "Coordinator" : state),
      duration: formatSwarmElapsed(elapsedSecs) || "0s",
      elapsedSecs,
      reportsTo,
      parentId,
      todoLane,
      toolIntents: toolIntents.length > 0 ? toolIntents : undefined,
      commands: [],
      readFiles: readFiles.length > 0 ? readFiles : undefined,
      note:
        completionReport ||
        truncateHead(asString(m.detail) || statusDetail || "", MAX_TEXT_FIELD_CHARS) ||
        undefined,
      completionReport,
      livePhase,
      activeToolName: toolName || undefined,
      activeToolIntent: toolIntent || undefined,
      contextTokens,
      contextLimit,
      outputTokens,
      outputTps,
      stalledSecs,
      pendingAttention,
      waitReason: asString(m.wait_reason) || asString(runtime?.wait_reason) || undefined,
      isCoordinator: isCoord,
      sessionId: sessionId || undefined,
      outputTail: (() => {
        const rawTail = asString(m.output_tail);
        return rawTail ? truncateTail(rawTail, MAX_OUTPUT_TAIL_CHARS) : undefined;
      })(),
      canResume: canResumeRustStatus(rawStatus, isCoord, isLive),
      canSalvage: canSalvageRustStatus(rawStatus, isCoord),
    });

    if (hasIsolatedWorktree && !seenWorktrees.has(workingDir)) {
      seenWorktrees.add(workingDir);
      worktrees.push({
        id: `wt_${id}`,
        label: worktreeLabel,
        branch: worktreeLabel,
        owner: name,
        file: readFiles[0] ?? workingDir,
        additions: 0,
        deletions: 0,
        path: workingDir,
      });
    }
  }

  // Pass 3: Append in-process `subagents[]` from Rust `subagent_registry`!
  const nowMs = Date.now();
  for (let i = 0; i < rawSubagents.length; i += 1) {
    const sub = asRecord(rawSubagents[i]);
    if (!sub) continue;
    const subId = asString(sub.subagent_id) || asString(sub.id) || `sub_${i}`;
    if (agents.some((a) => a.id === subId || a.sessionId === subId)) continue;

    const rawKind = asString(sub.kind).toLowerCase();
    const kind: SharedSwarmAgentKind =
      rawKind === "review"
        ? "review"
        : rawKind === "judge"
          ? "judge"
          : "subagent";
    const parentSessionId = asString(sub.parent_session_id);
    const parentId =
      (parentSessionId && idBySessionId.get(parentSessionId)) ||
      coordinatorId ||
      parentSessionId ||
      undefined;
    const reportsTo =
      (parentSessionId && nameBySessionId.get(parentSessionId)) ||
      (coordinatorId ? nameBySessionId.get(coordinatorId) : undefined) ||
      "coordinator";
    const label = asString(sub.label) || `${kind}-${i + 1}`;
    const role = formatRustRoleLabel(asString(sub.role), kind);
    const rawStatus = asString(sub.status) || "running";
    const state = mapRustStatusToSharedAgentState(rawStatus, false);
    const liveStatus = asRecord(sub.live_status);
    const startedAtMs = asNumber(sub.started_at_ms);
    const elapsedSecs =
      asNumber(liveStatus?.elapsed_ms) !== undefined
        ? Math.round((asNumber(liveStatus?.elapsed_ms) ?? 0) / 1000)
        : startedAtMs
          ? Math.max(0, Math.round((nowMs - startedAtMs) / 1000))
          : undefined;
    const toolName = asString(liveStatus?.tool_name);
    const toolIntent = asString(liveStatus?.tool_intent);
    const statusDetail = asString(liveStatus?.status_detail);
    const phase = asString(liveStatus?.phase);

    agents.push({
      id: subId,
      sessionId: subId,
      name: label,
      role,
      kind,
      worktree: "in-process",
      state,
      task: statusDetail || toolIntent || label,
      model: "subagent",
      laneProgressLabel: kind,
      duration: formatSwarmElapsed(elapsedSecs) || "0s",
      elapsedSecs,
      startedAtMs,
      parentId,
      reportsTo,
      todoLane: [],
      commands: [],
      livePhase:
        toolIntent ||
        (toolName ? `Running ${toolName}` : "") ||
        statusDetail ||
        phase ||
        undefined,
      activeToolName: toolName || undefined,
      activeToolIntent: toolIntent || undefined,
      outputTokens: asNumber(liveStatus?.output_tokens),
      outputTps: parseOutputTps(liveStatus),
      isCoordinator: false,
      canResume: false,
      canSalvage: false,
    });
  }

  // Pass 4: Board events (all 7 Rust SwarmEventType variants, scoped to selected swarm & bounded)
  const rawBoard = Array.isArray(root.board)
    ? root.board
    : Array.isArray(selectedSwarmRec?.board)
      ? selectedSwarmRec.board
      : [];
  const matchingBoardEntries: Array<{ entry: unknown; index: number }> = [];
  for (let i = 0; i < rawBoard.length; i += 1) {
    const entryRec = asRecord(rawBoard[i]);
    const entrySwarmId = asString(entryRec?.swarm_id).trim();
    if (requestedSwarmId && entrySwarmId && entrySwarmId !== requestedSwarmId) {
      continue;
    }
    matchingBoardEntries.push({ entry: rawBoard[i], index: i });
  }
  const boundedBoardEntries =
    matchingBoardEntries.length > MAX_BOARD_MESSAGES
      ? matchingBoardEntries.slice(matchingBoardEntries.length - MAX_BOARD_MESSAGES)
      : matchingBoardEntries;
  const messages: SharedSwarmBoardMessage[] = [];
  for (const { entry, index } of boundedBoardEntries) {
    const parsed = normalizeRustBoardEvent(entry, index, nameBySessionId);
    if (parsed) messages.push(parsed);
  }

  // Pass 5: Shared plan items (preserving real Rust statuses like queued/failed, without bleeding foreign swarms)
  const rawPlans = Array.isArray(root.plans) ? root.plans : [];
  const matchingPlan =
    asRecord(selectedSwarmRec?.plan) ??
    (requestedSwarmId
      ? rawPlans.find((p) => {
          const sid = asString(asRecord(p)?.swarm_id);
          return sid === requestedSwarmId || !sid;
        })
      : rawPlans[0]);
  const planRec = asRecord(matchingPlan);
  const planVersionNum = asNumber(planRec?.version) ?? 1;
  const rawPlanItems = Array.isArray(planRec?.items) ? planRec.items : [];
  const planScopes: SharedSwarmPlanScope[] = rawPlanItems.map((item, idx) => {
    const p = asRecord(item) ?? {};
    const status = asString(p.status) || "pending";
    const assignedTo = asString(p.assigned_to);
    const ownerName = assignedTo
      ? nameBySessionId.get(assignedTo) ?? assignedTo
      : "unassigned";
    return {
      id: asString(p.id) || `plan_${idx}`,
      scopeLabel: asString(p.id) || `Task ${idx + 1}`,
      ownerRoute: ownerName,
      description:
        asString(p.content) ||
        asString(p.description) ||
        asString(p.title) ||
        "Plan item",
      statusTag: status,
      isOk:
        status === "completed" ||
        status === "done" ||
        status === "running" ||
        status === "in_progress",
    };
  });

  // Pass 6: Pending plan proposals (prefer selected swarm's proposals in multi-swarm snapshots)
  const selectedProposals = Array.isArray(selectedSwarmRec?.pending_proposals)
    ? selectedSwarmRec.pending_proposals
    : null;
  const rootMatchesSelected =
    !requestedSwarmId ||
    !asString(root.swarm_id).trim() ||
    asString(root.swarm_id).trim() === requestedSwarmId;
  const rawProposals =
    selectedProposals !== null
      ? selectedProposals
      : rootMatchesSelected && Array.isArray(root.pending_proposals)
        ? root.pending_proposals
        : [];
  const pendingProposals: SharedSwarmPlanProposal[] = rawProposals
    .map((entry, idx): SharedSwarmPlanProposal | null => {
      const p = asRecord(entry);
      if (!p) return null;
      const statusRaw = asString(p.status).toLowerCase();
      const status: SharedSwarmPlanProposal["status"] =
        statusRaw === "approved"
          ? "approved"
          : statusRaw === "rejected"
            ? "rejected"
            : "pending";
      return {
        id:
          asString(p.proposal_id) ||
          asString(p.proposer_session) ||
          asString(p.id) ||
          `proposal_${idx}`,
        summary: asString(p.summary) || "Proposed plan update",
        proposedBy: asString(p.author) || asString(p.proposer_session) || "worker",
        status,
        createdAt: p.created_at_ms
          ? formatTimeFromMs(asNumber(p.created_at_ms))
          : undefined,
        rationale: asString(p.diff_summary) || asString(p.rationale) || undefined,
      };
    })
    .filter((item): item is SharedSwarmPlanProposal => item !== null);

  // Pass 7: File conflicts
  const conflicts = computeAgentFileConflicts(agents);

  const title =
    asString(selectedSwarmRec?.label) ||
    asString(root.label) ||
    options?.fallbackTitle ||
    (requestedSwarmId
      ? `Swarm ${requestedSwarmId.slice(0, 8)}`
      : agents.length > 0
        ? "Active Agents"
        : "No active swarm");

  const unavailableReason = !enabled
    ? "Swarm worker coordination is disabled in the connected Rayu daemon."
    : undefined;

  return {
    available: enabled,
    unavailableReason,
    swarms: summaries,
    swarm: {
      swarmId: requestedSwarmId || (agents.length > 0 ? "local-agents" : "idle"),
      title,
      planVersion: `plan v${planVersionNum}`,
      agents,
      messages,
      planScopes,
      worktrees,
      pendingProposals,
      ...(conflicts.length > 0
        ? { conflicts, conflictCount: conflicts.length }
        : {}),
      available: enabled,
      unavailableReason,
      updatedAtMs: Date.now(),
    },
  };
}

function mapSwarmNodeToSharedAgent(
  node: SwarmAgentNode,
  coordinatorId: string | undefined,
): SharedSwarmAgent {
  const isCoord = node.kind === "coordinator";
  const state = mapRustStatusToSharedAgentState(node.status, isCoord);
  const todoLane: SharedSwarmTodoItem[] = node.todoItems.map((item, idx) => ({
    id: item.id || `todo_${idx}`,
    text: item.content,
    status:
      item.status === "completed"
        ? "done"
        : item.status === "in_progress"
          ? "now"
          : "pending",
    ...(item.toolIntents && item.toolIntents.length > 0
      ? {
          toolIntents: item.toolIntents.map((ti) => ({
            toolName: ti.toolName,
            intent: ti.intent,
            status: ti.done ? "completed" : "running",
          })),
        }
      : {}),
  }));
  const toolIntents = todoLane.flatMap((t) => t.toolIntents ?? []);
  const livePhase = formatSwarmLivePhase(node) || node.liveStatus?.phase || undefined;
  const worktreeLabel =
    node.kind === "subagent" || node.kind === "review" || node.kind === "judge"
      ? "in-process"
      : normalizeWorktreeLabel(node.workingDir, isCoord);

  return {
    id: node.id || node.sessionId || node.name,
    sessionId: node.sessionId || undefined,
    name: node.name,
    role: formatRustRoleLabel(node.role, node.kind),
    kind: node.kind as SwarmAgentKind,
    worktree: worktreeLabel,
    worktreePath:
      node.workingDir && worktreeLabel.startsWith("wt/")
        ? node.workingDir
        : undefined,
    branch: worktreeLabel.startsWith("wt/") ? worktreeLabel : undefined,
    state,
    task:
      node.taskLabel ||
      node.detail ||
      node.prompt ||
      (isCoord ? "Orchestrating current turn" : "Running delegated task"),
    prompt: node.prompt ? truncateHead(node.prompt, MAX_PROMPT_CHARS) : undefined,
    model: node.model || (node.kind === "worker" ? "default" : node.kind),
    effort: node.effort,
    laneProgressLabel:
      node.todoTotal > 0
        ? `${node.todoCompleted} / ${node.todoTotal} todos`
        : node.kind,
    duration: formatSwarmElapsed(node.elapsedSecs) || "0s",
    elapsedSecs: node.elapsedSecs,
    parentId: isCoord ? undefined : node.parentSessionId || coordinatorId,
    reportsTo: isCoord ? undefined : "coordinator",
    todoLane,
    toolIntents: toolIntents.length > 0 ? toolIntents : undefined,
    commands: [],
    readFiles:
      node.filesTouched.length > 0
        ? node.filesTouched.slice(-MAX_FILES_PER_AGENT)
        : undefined,
    note: (() => {
      const rawNote = node.completionReport || node.detail;
      return rawNote ? truncateHead(rawNote, MAX_TEXT_FIELD_CHARS) : undefined;
    })(),
    completionReport: node.completionReport
      ? truncateHead(node.completionReport, MAX_TEXT_FIELD_CHARS)
      : undefined,
    outputTail: node.outputTail
      ? truncateTail(node.outputTail, MAX_OUTPUT_TAIL_CHARS)
      : undefined,
    livePhase,
    activeToolName: node.liveStatus?.toolName,
    activeToolIntent: node.liveStatus?.toolIntent,
    outputTokens: node.liveStatus?.outputTokens,
    outputTps: node.liveStatus?.outputTps,
    waitReason: node.waitReason,
    isCoordinator: isCoord,
    canResume: canResumeRustStatus(
      node.status as SwarmAgentLifecycleStatus,
      isCoord,
      node.kind === "worker",
    ),
    canSalvage: canSalvageRustStatus(node.status, isCoord) && node.kind === "worker",
  };
}

function mapDialogueToBoardMessage(
  msg: SwarmDialogueMessage,
): SharedSwarmBoardMessage {
  return {
    id: msg.id,
    seq: msg.seq,
    time: formatTimeFromMs(msg.timestampMs),
    timestampMs: msg.timestampMs,
    from: msg.fromName,
    fromId: msg.fromId,
    to: msg.channel ? `#${msg.channel}` : msg.toName,
    toId: msg.toId,
    channel: msg.channel,
    tldr: msg.tldr ? truncateHead(msg.tldr, MAX_TLDR_CHARS) : undefined,
    text: truncateHead(msg.body || msg.tldr || "", MAX_TEXT_FIELD_CHARS),
    tag: msg.kind,
    kind: mapDialogueKindToBoardKind(msg.kind),
    isOk: msg.status !== "error",
  };
}

/**
 * Merges a chat session's turn-extracted `SwarmActivityModel` (including in-process
 * subagents & live pushed inter-agent messages) into an existing `SharedSwarmState`
 * (or synthesizes a `SharedSwarmState` when only in-process subagents are running!).
 */
export function mergeSwarmActivityIntoSharedState(
  base: SharedSwarmState | null | undefined,
  activity: SwarmActivityModel | null | undefined,
  extraPushMessages?: readonly SwarmDialogueMessage[],
): SharedSwarmState | null {
  const hasActivity = Boolean(
    activity &&
      (activity.agents.length > 0 || activity.messages.length > 0),
  );
  const hasPush = Boolean(extraPushMessages && extraPushMessages.length > 0);

  if (!hasActivity && !hasPush) {
    return base ?? null;
  }

  const agents: SharedSwarmAgent[] = base ? base.agents.map((a) => ({ ...a })) : [];
  const coordinatorId =
    agents.find((a) => isCoordinatorAgent(a))?.id ??
    activity?.agents.find((a) => a.kind === "coordinator")?.id ??
    activity?.rootSessionId;

  if (activity) {
    for (const node of activity.agents) {
      const mapped = mapSwarmNodeToSharedAgent(node, coordinatorId);
      const existingIdx = agents.findIndex(
        (existing) =>
          existing.id === mapped.id ||
          (mapped.sessionId && existing.sessionId === mapped.sessionId) ||
          existing.name.toLowerCase() === mapped.name.toLowerCase(),
      );
      if (existingIdx === -1) {
        agents.push(mapped);
      } else {
        const existing = agents[existingIdx]!;
        // Enrich missing fields from activity without clobbering authoritative daemon state
        agents[existingIdx] = {
          ...existing,
          prompt: existing.prompt ?? mapped.prompt,
          kind: existing.kind ?? mapped.kind,
          parentId: existing.parentId ?? mapped.parentId,
          livePhase: existing.livePhase ?? mapped.livePhase,
          activeToolName: existing.activeToolName ?? mapped.activeToolName,
          activeToolIntent: existing.activeToolIntent ?? mapped.activeToolIntent,
          outputTail: existing.outputTail ?? mapped.outputTail,
          completionReport: existing.completionReport ?? mapped.completionReport,
          todoLane:
            existing.todoLane.length > 0 ? existing.todoLane : mapped.todoLane,
          toolIntents:
            existing.toolIntents && existing.toolIntents.length > 0
              ? existing.toolIntents
              : mapped.toolIntents,
        };
      }
    }
  }

  // Merge board messages + dialogue messages + live push messages (deduped by id/seq)
  const messages: SharedSwarmBoardMessage[] = [...(base?.messages ?? [])];
  const seenMsgKeys = new Set<string>(
    messages.map((m) => (m.seq !== undefined ? `seq:${m.seq}` : `id:${m.id}`)),
  );

  const incomingDialogue = [
    ...(activity?.messages ?? []),
    ...(extraPushMessages ?? []),
  ];
  for (const msg of incomingDialogue) {
    const key = msg.seq !== undefined ? `seq:${msg.seq}` : `id:${msg.id}`;
    if (seenMsgKeys.has(key)) continue;
    seenMsgKeys.add(key);
    messages.push(mapDialogueToBoardMessage(msg));
  }

  // Keep bounded for speed & predictable memory (newest 80 messages)
  const boundedMessages =
    messages.length > MAX_BOARD_MESSAGES
      ? messages.slice(messages.length - MAX_BOARD_MESSAGES)
      : messages;

  const conflicts = computeAgentFileConflicts(agents);

  return {
    swarmId:
      base?.swarmId && base.swarmId !== "idle"
        ? base.swarmId
        : activity?.swarmId || "session-subagents",
    title:
      base?.title && base.title !== "No active swarm"
        ? base.title
        : activity?.label || "Subagent Floor",
    planVersion:
      base?.planVersion ??
      (activity?.planVersion ? `plan v${activity.planVersion}` : "plan v1"),
    credits: base?.credits,
    kvCachePct: base?.kvCachePct,
    agents,
    messages: boundedMessages,
    planScopes: base?.planScopes ?? [],
    worktrees: base?.worktrees ?? [],
    pendingProposals: base?.pendingProposals,
    ...(conflicts.length > 0
      ? { conflicts, conflictCount: conflicts.length }
      : base?.conflictCount !== undefined
        ? { conflictCount: base.conflictCount }
        : {}),
    available: base?.available ?? true,
    unavailableReason: base?.unavailableReason,
    updatedAtMs: Math.max(base?.updatedAtMs ?? 0, activity?.updatedAtMs ?? 0, Date.now()),
  };
}

/**
 * Produces a stable run key for the current set of active swarm/subagent work
 * so closing the Swarm Tab remembers dismissal for this run, and auto-opens
 * again cleanly when a brand-new swarm or subagent batch starts.
 */
export function computeSwarmRunKey(
  activity: SwarmActivityModel | null | undefined,
  sessionId?: string | null,
): string | null {
  if (!activity) return null;
  const nonCoord = activity.agents.filter((a) => a.kind !== "coordinator");
  if (nonCoord.length === 0) return null;
  if (activity.swarmId) {
    return `swarm:${activity.swarmId}`;
  }
  const firstIds = nonCoord
    .map((a) => a.id || a.name)
    .sort()
    .slice(0, 3)
    .join(",");
  return `subagents:${sessionId ?? "root"}:${firstIds}`;
}

/**
 * Produces a semantic digest of a `SwarmActivityModel` excluding volatile
 * timestamps (`updatedAtMs`) and ticking `elapsedSecs`. Used to suppress
 * 60Hz token-streaming IPC/store sync storms when swarm topology & tool
 * intents have not meaningfully changed.
 */
export function computeSwarmActivityDigest(
  activity: SwarmActivityModel | null | undefined,
): string {
  if (!activity) return "";
  const agentsSig = activity.agents
    .map(
      (a) =>
        `${a.id}|${a.name}|${a.status}|${a.kind}|${a.liveStatus?.phase ?? ""}|${a.liveStatus?.toolName ?? ""}|${a.liveStatus?.toolIntent ?? ""}|${a.todoCompleted}/${a.todoTotal}|${a.filesTouched.length}|${a.outputTail?.length ?? 0}|${a.completionReport?.length ?? 0}`,
    )
    .join(";");
  const lastMsg = activity.messages[activity.messages.length - 1];
  const msgSig = lastMsg
    ? `${activity.messages.length}:${lastMsg.id}:${lastMsg.seq ?? ""}:${(lastMsg.tldr ?? lastMsg.body ?? "").length}`
    : "0";
  return `${activity.swarmId ?? ""}|${activity.label ?? ""}|${activity.hasActiveWork ? 1 : 0}|${activity.planVersion ?? 0}|${activity.planItems.length}|${agentsSig}|${msgSig}`;
}

/**
 * Returns a memory-bounded copy of `SwarmActivityModel` safe for cross-tab
 * IPC and Zustand storage (trims verbose logs, prompts, files, and old messages).
 */
export function compactSwarmActivityForSync(
  activity: SwarmActivityModel,
): SwarmActivityModel {
  const boundedMessages =
    activity.messages.length > MAX_SYNC_MESSAGES
      ? activity.messages.slice(activity.messages.length - MAX_SYNC_MESSAGES)
      : activity.messages;
  return {
    ...activity,
    agents: activity.agents.map((agent) => ({
      ...agent,
      prompt: agent.prompt
        ? truncateHead(agent.prompt, MAX_SYNC_PROMPT_CHARS)
        : undefined,
      detail: agent.detail
        ? truncateHead(agent.detail, MAX_SYNC_TEXT_CHARS)
        : undefined,
      completionReport: agent.completionReport
        ? truncateHead(agent.completionReport, MAX_SYNC_TEXT_CHARS)
        : undefined,
      outputTail: agent.outputTail
        ? truncateTail(agent.outputTail, MAX_SYNC_OUTPUT_TAIL_CHARS)
        : undefined,
      filesTouched:
        agent.filesTouched.length > MAX_SYNC_FILES_PER_AGENT
          ? agent.filesTouched.slice(-MAX_SYNC_FILES_PER_AGENT)
          : agent.filesTouched,
    })),
    messages: boundedMessages.map((msg) => ({
      ...msg,
      tldr: msg.tldr ? truncateHead(msg.tldr, MAX_TLDR_CHARS) : undefined,
      body: truncateHead(msg.body, MAX_SYNC_TEXT_CHARS),
    })),
  };
}
