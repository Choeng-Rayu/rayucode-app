import {
  extractSwarmActivityFromToolCalls,
  formatSwarmElapsed,
  formatSwarmLivePhase,
  isSwarmAgentActiveStatus,
  unwrapSwarmTldrContent,
  type SwarmActivityModel,
  type SwarmAgentKind,
  type SwarmAgentLifecycleStatus,
  type SwarmAgentNode,
  type SwarmDialogueKind,
  type SwarmDialogueMessage,
  type SwarmSyntheticNotice,
  type SwarmToolCallRecord,
} from "@rayu-dev/rayucode-session-core/client";

import { extractSessionAnimalName } from "./animalIdentity";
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
  "cancelled",
  "canceled",
  "aborted",
  "dead",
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
  if (
    isCoordinator &&
    (!status ||
      status === "coordinating" ||
      status === "ready" ||
      status === "idle" ||
      status === "active" ||
      status === "running" ||
      status === "running_stale" ||
      status === "running_tool" ||
      status === "streaming" ||
      status === "thinking" ||
      status === "reasoning" ||
      status === "sending" ||
      status === "connecting" ||
      status === "working" ||
      status === "spawned" ||
      status === "starting" ||
      status === "in_progress" ||
      status === "busy")
  ) {
    return "coordinating";
  }
  switch (status) {
    case "coordinating":
      return "coordinating";
    case "running":
    case "running_stale":
    case "running_tool":
    case "streaming":
    case "thinking":
    case "reasoning":
    case "sending":
    case "connecting":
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
    case "cancelled":
    case "canceled":
    case "aborted":
    case "dead":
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
      let channel = asString(payload.channel) || undefined;
      if (!channel && notifType.startsWith("#")) {
        channel = notifType.slice(1);
      }
      const to =
        asString(payload.to_name) ||
        (toSession ? nameBySessionId.get(toSession) ?? toSession : undefined) ||
        (channel ? `#${channel}` : "all");

      let kind: SharedSwarmBoardKind = "broadcast";
      let tag = notifType || kind;
      if (
        notifType === "completion" ||
        notifType.includes("complet") ||
        notifType.includes("report") ||
        notifType.includes("output")
      ) {
        kind = "report";
        tag = notifType || "report";
      } else if (
        notifType === "plan_rejected" ||
        notifType === "plan_approved" ||
        notifType === "plan_proposal"
      ) {
        kind = "plan";
        tag = notifType.replace(/_/g, " ");
      } else if (
        notifType === "role_assignment" ||
        notifType === "channel_subscribe" ||
        notifType === "channel_unsubscribe" ||
        notifType === "swarm_label"
      ) {
        kind = "lifecycle";
        tag = notifType.replace(/_/g, " ");
      } else if (channel) {
        kind = "channel";
        tag = `#${channel}`;
      } else if (toSession || (to !== "all" && to !== "swarm")) {
        kind = "dm";
        tag = notifType || "dm";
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
        tag,
        kind,
        isOk:
          !notifType.includes("error") &&
          !notifType.includes("fail") &&
          !notifType.includes("reject"),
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
    const isActiveMemberState = state === "running" || state === "blocked";
    const isTerminalMemberState =
      state === "completed" || state === "stopped" || state === "failed";
    const stalledSecs = isTerminalMemberState
      ? undefined
      : asNumber(m.stalled_secs) ??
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
    const batchProgress = (() => {
      const rawBp = liveStatus?.batch_progress ?? liveStatus?.batchProgress;
      if (Array.isArray(rawBp) && rawBp.length >= 2) {
        const completed = asNumber(rawBp[0]);
        const total = asNumber(rawBp[1]);
        if (completed !== undefined && total !== undefined && total > 0) {
          return `${completed}/${total} tools`;
        }
      }
      const bp = asRecord(rawBp);
      const completed = asNumber(bp?.completed);
      const total = asNumber(bp?.total);
      if (completed !== undefined && total !== undefined && total > 0) {
        return `${completed}/${total} tools`;
      }
      return "";
    })();
    const livePhase = isActiveMemberState
      ? toolIntent ||
        (toolName && batchProgress ? `${toolName} (${batchProgress})` : "") ||
        (toolName ? `Running ${toolName}` : "") ||
        statusDetail ||
        batchProgress ||
        phase ||
        undefined
      : undefined;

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
    const outputTps = isTerminalMemberState ? undefined : parseOutputTps(liveStatus);
    const pendingAttention = isTerminalMemberState
      ? undefined
      : formatRustAgentAttention(m.pending_attention) ||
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
      activeToolName: isActiveMemberState && toolName ? toolName : undefined,
      activeToolIntent: isActiveMemberState && toolIntent ? toolIntent : undefined,
      contextTokens,
      contextLimit,
      outputTokens,
      outputTps,
      stalledSecs,
      pendingAttention,
      waitReason: isTerminalMemberState
        ? undefined
        : asString(m.wait_reason) || asString(runtime?.wait_reason) || undefined,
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

    const isActiveSubagentState = state === "running" || state === "blocked";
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
      livePhase: isActiveSubagentState
        ? toolIntent ||
          (toolName ? `Running ${toolName}` : "") ||
          statusDetail ||
          phase ||
          undefined
        : undefined,
      activeToolName: isActiveSubagentState && toolName ? toolName : undefined,
      activeToolIntent:
        isActiveSubagentState && toolIntent ? toolIntent : undefined,
      outputTokens: asNumber(liveStatus?.output_tokens),
      outputTps: isActiveSubagentState ? parseOutputTps(liveStatus) : undefined,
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
  const rootMatchesSelected =
    !requestedSwarmId ||
    !asString(root.swarm_id).trim() ||
    asString(root.swarm_id).trim() === requestedSwarmId;
  const rawPlans = Array.isArray(root.plans) ? root.plans : [];
  const matchingPlan =
    asRecord(selectedSwarmRec?.plan) ??
    (requestedSwarmId
      ? rawPlans.find((p) => {
          const sid = asString(asRecord(p)?.swarm_id);
          return sid === requestedSwarmId || !sid;
        })
      : rawPlans[0]) ??
    (rootMatchesSelected ? asRecord(root.plan) : undefined);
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
    const fileScopeLabel = (() => {
      if (typeof p.file_scope === "string" && p.file_scope.trim()) {
        return p.file_scope.trim();
      }
      if (Array.isArray(p.file_scope)) {
        const files = p.file_scope
          .map((entry) => asString(entry).trim())
          .filter(Boolean);
        if (files.length === 1) return basenameOfPath(files[0]!) || files[0]!;
        if (files.length > 1) {
          const head = files
            .slice(0, 2)
            .map((entry) => basenameOfPath(entry) || entry)
            .join(", ");
          return files.length > 2 ? `${head} +${files.length - 2}` : head;
        }
      }
      return "";
    })();
    return {
      id: asString(p.id) || `plan_${idx}`,
      scopeLabel:
        asString(p.subsystem) ||
        fileScopeLabel ||
        asString(p.id) ||
        `Task ${idx + 1}`,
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

function extractRustSpawnSessionId(output: string | undefined): string | undefined {
  if (!output) return undefined;
  const patterns = [
    /spawned(?:\s+new)?\s+(?:agent|worker|session)\s*[:=#]\s*`?([A-Za-z0-9_.:-]+)`?/i,
    /\b(session_[a-z0-9-]+_\d+(?:_[0-9a-f]+)?)\b/i,
  ];
  for (const re of patterns) {
    const match = output.match(re);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

function isPlaceholderSwarmAgentId(id: string | undefined): boolean {
  if (!id) return false;
  const lower = id.trim().toLowerCase();
  return (
    lower.startsWith("spawn:") ||
    lower.startsWith("worker:") ||
    lower.startsWith("member_") ||
    lower.startsWith("sub:") ||
    lower.startsWith("call_") ||
    lower.startsWith("toolu_")
  );
}

/**
 * Shared turn-level swarm/subagent extractor wrapping `extractSwarmActivityFromToolCalls`.
 * Resolves Rust `communicate.rs` `"Spawned new agent: session_<animal>_<ts>_<hex>"`
 * outputs into real daemon session IDs (so turn-local workers deduplicate 1:1
 * with live daemon snapshots instead of leaving ghost placeholder cards).
 */
export function extractSwarmActivityForTurn(options: {
  toolCalls: readonly SwarmToolCallRecord[];
  syntheticNotices?: readonly SwarmSyntheticNotice[];
  rootSessionId?: string | null;
  rootName?: string;
  rootModel?: string;
  isTurnLive?: boolean;
}): SwarmActivityModel | null {
  const raw = extractSwarmActivityFromToolCalls(options);
  if (!raw) return null;

  const spawnIdByCallId = new Map<string, string>();
  for (const call of options.toolCalls) {
    const sid = extractRustSpawnSessionId(call.output);
    if (sid) {
      spawnIdByCallId.set(call.id, sid);
    }
  }

  const remappedAnimalToSession = new Map<string, string>();
  for (const sid of spawnIdByCallId.values()) {
    const animal = extractSessionAnimalName(sid);
    if (animal && !remappedAnimalToSession.has(animal)) {
      remappedAnimalToSession.set(animal, sid);
    }
  }

  const remapId = (candidateId: string): string => {
    if (candidateId.startsWith("spawn:")) {
      const callId = candidateId.slice("spawn:".length);
      return spawnIdByCallId.get(callId) ?? candidateId;
    }
    if (candidateId.startsWith("worker:")) {
      const inner = candidateId.slice("worker:".length).trim();
      const parsed = extractRustSpawnSessionId(inner);
      if (parsed) return parsed;
      const byAnimal = remappedAnimalToSession.get(inner.toLowerCase());
      if (byAnimal) return byAnimal;
      return candidateId;
    }
    return candidateId;
  };

  let remappedAny = false;
  const idRedirect = new Map<string, string>();
  const dedupedAgents: SwarmAgentNode[] = [];
  const agentIndexBySession = new Map<string, number>();

  for (const agent of raw.agents) {
    const nextId = remapId(agent.id);
    const nextSessionId = remapId(agent.sessionId);
    const resolvedId = nextId !== agent.id ? nextId : nextSessionId;
    if (resolvedId !== agent.id || resolvedId !== agent.sessionId) {
      remappedAny = true;
      idRedirect.set(agent.id, resolvedId);
      idRedirect.set(agent.sessionId, resolvedId);
    }
    const normalizedAgent: SwarmAgentNode =
      resolvedId !== agent.id || resolvedId !== agent.sessionId
        ? { ...agent, id: resolvedId, sessionId: resolvedId }
        : agent;

    const lookupKey = normalizedAgent.sessionId.toLowerCase();
    const existingIdx = agentIndexBySession.get(lookupKey);
    if (existingIdx === undefined) {
      agentIndexBySession.set(lookupKey, dedupedAgents.length);
      dedupedAgents.push(normalizedAgent);
    } else {
      remappedAny = true;
      const existing = dedupedAgents[existingIdx]!;
      // Preserve richer spawn metadata (friendly label, prompt, model, workingDir)
      // while adopting any newer terminal status/completion report from later calls.
      const keepName =
        existing.name.toLowerCase() !== lookupKey
          ? existing.name
          : normalizedAgent.name;
      dedupedAgents[existingIdx] = {
        ...existing,
        name: keepName,
        taskLabel: existing.taskLabel ?? normalizedAgent.taskLabel,
        prompt: existing.prompt ?? normalizedAgent.prompt,
        model: existing.model ?? normalizedAgent.model,
        workingDir: existing.workingDir ?? normalizedAgent.workingDir,
        status: !isSwarmAgentActiveStatus(normalizedAgent.status)
          ? normalizedAgent.status
          : existing.status,
        completionReport:
          normalizedAgent.completionReport ?? existing.completionReport,
      };
    }
  }

  if (!remappedAny) return raw;

  const remappedMessages = raw.messages.map((msg) => {
    const nextFromId = idRedirect.get(msg.fromId) ?? msg.fromId;
    const nextToId = msg.toId ? (idRedirect.get(msg.toId) ?? msg.toId) : undefined;
    if (nextFromId === msg.fromId && nextToId === msg.toId) return msg;
    return {
      ...msg,
      fromId: nextFromId,
      ...(nextToId !== undefined ? { toId: nextToId } : {}),
    };
  });

  const nonCoordAgents = dedupedAgents.filter((a) => a.kind !== "coordinator");
  const nonCoordActive = nonCoordAgents.some((a) =>
    isSwarmAgentActiveStatus(a.status),
  );
  const finalAgents = dedupedAgents.map((agent) => {
    if (agent.kind !== "coordinator") return agent;
    const updatedTaskLabel =
      agent.taskLabel && /^Orchestrating \d+ agents?$/i.test(agent.taskLabel)
        ? `Orchestrating ${nonCoordAgents.length} agent${nonCoordAgents.length === 1 ? "" : "s"}`
        : agent.taskLabel;
    const updatedStatus: SwarmAgentLifecycleStatus =
      nonCoordActive || options.isTurnLive ? "running" : "completed";
    if (
      updatedTaskLabel === agent.taskLabel &&
      updatedStatus === agent.status
    ) {
      return agent;
    }
    return {
      ...agent,
      taskLabel: updatedTaskLabel,
      status: updatedStatus,
    };
  });
  return {
    ...raw,
    agents: finalAgents,
    messages: remappedMessages,
    hasActiveWork: nonCoordActive,
  };
}

/**
 * Transitions any turn-local active agents inside a `SwarmActivityModel` to a
 * settled state when the coordinator's live turn finishes (`turn_done` /
 * `turn_stopped` / cancel). Authoritative live daemon snapshots still override
 * worker statuses if a background worker genuinely remains running.
 */
export function finalizeSwarmActivityOnTurnEnd(
  activity: SwarmActivityModel | null | undefined,
  outcome: "completed" | "stopped" | "failed" = "completed",
): SwarmActivityModel | null {
  if (!activity) return null;
  let changed = activity.hasActiveWork;
  const nextAgents = activity.agents.map((agent) => {
    if (!isSwarmAgentActiveStatus(agent.status)) {
      if (agent.liveStatus) {
        changed = true;
        return { ...agent, liveStatus: undefined };
      }
      return agent;
    }
    changed = true;
    const nextTodoCompleted =
      outcome === "completed" &&
      agent.kind !== "coordinator" &&
      agent.kind !== "worker" &&
      agent.todoTotal > 0
        ? agent.todoTotal
        : agent.todoCompleted;
    return {
      ...agent,
      status: outcome,
      liveStatus: undefined,
      todoCompleted: nextTodoCompleted,
      ...(agent.detail === "Working on delegated task…"
        ? {
            detail:
              outcome === "failed"
                ? "Failed"
                : outcome === "stopped"
                  ? "Stopped"
                  : "Completed",
          }
        : {}),
    };
  });
  if (!changed) return activity;
  return {
    ...activity,
    agents: nextAgents,
    hasActiveWork: false,
    updatedAtMs: Date.now(),
  };
}

function mapSwarmNodeToSharedAgent(
  node: SwarmAgentNode,
  coordinatorId: string | undefined,
): SharedSwarmAgent {
  const isCoord = node.kind === "coordinator";
  const baseState = mapRustStatusToSharedAgentState(node.status, isCoord);
  const state: SharedSwarmAgentState =
    !isCoord &&
    node.completionReport?.trim() &&
    node.status === "ready"
      ? "completed"
      : baseState;
  const isActiveNode = state === "running" || state === "blocked";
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
          toolIntents: item.toolIntents.map((ti) => {
            const rawStatus = (
              (ti as { status?: string }).status ?? ""
            ).toLowerCase();
            const status: "running" | "completed" | "error" =
              rawStatus === "error" || rawStatus === "failed"
                ? "error"
                : rawStatus === "completed" || rawStatus === "done"
                  ? "completed"
                  : rawStatus === "running" || rawStatus === "in_progress"
                    ? "running"
                    : ti.done || !isActiveNode
                      ? "completed"
                      : "running";
            return {
              toolName: ti.toolName,
              intent: ti.intent,
              status,
            };
          }),
        }
      : {}),
  }));
  const toolIntents = todoLane.flatMap((t) => t.toolIntents ?? []);
  const livePhase = isActiveNode
    ? formatSwarmLivePhase(node) || node.liveStatus?.phase || undefined
    : undefined;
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
    activeToolName: isActiveNode ? node.liveStatus?.toolName : undefined,
    activeToolIntent: isActiveNode ? node.liveStatus?.toolIntent : undefined,
    outputTokens: node.liveStatus?.outputTokens,
    outputTps: isActiveNode ? node.liveStatus?.outputTps : undefined,
    waitReason: isActiveNode ? node.waitReason : undefined,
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
    const hasAuthoritativeDaemonSwarm = Boolean(
      base &&
        base.swarmId &&
        base.swarmId !== "idle" &&
        base.swarmId !== "session-subagents",
    );
    const baseWorkers = agents.filter(
      (a) => !isCoordinatorAgent(a) && (a.kind === "worker" || !a.kind),
    );
    const baseHasRunningWorkers = baseWorkers.some(
      (a) => a.state === "running" || a.state === "blocked",
    );
    const activityWorkerCount = activity.agents.filter(
      (a) => a.kind === "worker",
    ).length;

    for (const node of activity.agents) {
      const mapped = mapSwarmNodeToSharedAgent(node, coordinatorId);
      const mappedIsCoord = isCoordinatorAgent(mapped);
      const mappedIsPlaceholder =
        isPlaceholderSwarmAgentId(mapped.id) ||
        isPlaceholderSwarmAgentId(mapped.sessionId);

      let existingIdx = mappedIsCoord
        ? agents.findIndex((existing) => isCoordinatorAgent(existing))
        : -1;
      if (existingIdx === -1) {
        existingIdx = agents.findIndex(
          (existing) =>
            existing.id === mapped.id ||
            (mapped.sessionId && existing.sessionId === mapped.sessionId) ||
            existing.name.toLowerCase() === mapped.name.toLowerCase(),
        );
      }
      if (
        existingIdx === -1 &&
        mappedIsPlaceholder &&
        mapped.kind === "worker"
      ) {
        const mappedNameLower = mapped.name.trim().toLowerCase();
        const mappedTaskLower = mapped.task.trim().toLowerCase();
        existingIdx = agents.findIndex((existing) => {
          if (isCoordinatorAgent(existing)) return false;
          if (existing.kind && existing.kind !== "worker") return false;
          const existingTaskLower = existing.task.trim().toLowerCase();
          return (
            Boolean(existingTaskLower) &&
            (existingTaskLower === mappedNameLower ||
              existingTaskLower === mappedTaskLower)
          );
        });
      }
      if (existingIdx === -1) {
        // Never append a ghost placeholder worker (`spawn:*` / `worker:*`) on top
        // of an authoritative daemon swarm whose worker roster is already known
        // (e.g. when Rust named workers by animal while tool-call extraction used
        // the task label). Preserve genuinely in-flight `spawn` tool calls
        // (`node.status === "spawned"`) until the daemon reports them.
        const isInFlightSpawn = node.status === "spawned";
        const isSuppressedGhostWorker =
          hasAuthoritativeDaemonSwarm &&
          mappedIsPlaceholder &&
          mapped.kind === "worker" &&
          !isInFlightSpawn &&
          baseWorkers.length > 0 &&
          (mapped.id.startsWith("worker:") ||
            !baseHasRunningWorkers ||
            baseWorkers.length >= activityWorkerCount);
        if (!isSuppressedGhostWorker) {
          agents.push(mapped);
        }
      } else {
        const existing = agents[existingIdx]!;
        // Enrich missing live telemetry from pushed SwarmActivityModel (since Rust
        // `/swarm status` omits dynamic runtime telemetry that `SwarmStatus` pushes carry)
        // without clobbering authoritative daemon lifecycle state or worktrees.
        const mergedReadFiles = (() => {
          const baseFiles = existing.readFiles ?? [];
          const pushedFiles = mapped.readFiles ?? [];
          if (pushedFiles.length === 0) return existing.readFiles;
          if (baseFiles.length === 0) return pushedFiles;
          return Array.from(new Set([...baseFiles, ...pushedFiles])).slice(
            -MAX_FILES_PER_AGENT,
          );
        })();
        const isSingleShotSubagent =
          existing.kind === "subagent" ||
          existing.kind === "review" ||
          existing.kind === "judge" ||
          mapped.kind === "subagent" ||
          mapped.kind === "review" ||
          mapped.kind === "judge";
        const mappedIsTerminal =
          mapped.state === "completed" ||
          mapped.state === "failed" ||
          mapped.state === "stopped";
        const resolvedState: SharedSwarmAgentState =
          isSingleShotSubagent &&
          (existing.state === "running" || existing.state === "blocked") &&
          mappedIsTerminal
            ? mapped.state
            : existing.state;
        const resolvedActive =
          resolvedState === "running" || resolvedState === "blocked";
        agents[existingIdx] = {
          ...existing,
          state: resolvedState,
          prompt: existing.prompt ?? mapped.prompt,
          kind: existing.kind ?? mapped.kind,
          parentId: existing.parentId ?? mapped.parentId,
          livePhase: resolvedActive
            ? existing.livePhase ?? mapped.livePhase
            : undefined,
          activeToolName: resolvedActive
            ? existing.activeToolName ?? mapped.activeToolName
            : undefined,
          activeToolIntent: resolvedActive
            ? existing.activeToolIntent ?? mapped.activeToolIntent
            : undefined,
          readFiles: mergedReadFiles,
          outputTokens: existing.outputTokens ?? mapped.outputTokens,
          outputTps: resolvedActive
            ? existing.outputTps ?? mapped.outputTps
            : undefined,
          contextTokens: existing.contextTokens ?? mapped.contextTokens,
          contextLimit: existing.contextLimit ?? mapped.contextLimit,
          stalledSecs: resolvedActive
            ? existing.stalledSecs ?? mapped.stalledSecs
            : undefined,
          pendingAttention: resolvedActive
            ? existing.pendingAttention ?? mapped.pendingAttention
            : undefined,
          waitReason: resolvedActive
            ? existing.waitReason ?? mapped.waitReason
            : undefined,
          elapsedSecs: existing.elapsedSecs ?? mapped.elapsedSecs,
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
