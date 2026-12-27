import {
  extractSwarmActivityFromToolCalls,
  isSwarmAgentActiveStatus,
  normalizeRawSwarmSnapshot,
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

import { cleanAgentTask, cleanReason, isTechnicalName, readAgentReport } from "./agent-text";
import { extractSessionAnimalName } from "./animalIdentity";
import { endingOf, noteEndings } from "./endings";
import { basenameOfPath, isCoordinatorAgent } from "./helpers";
import type {
  SharedSwarmAgent,
  SharedSwarmAgentKind,
  SharedSwarmAgentState,
  SharedSwarmAttentionKind,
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

/** What a swarm is called until it or its chat has a name. */
const UNNAMED_SWARM = "Swarm";

const MAX_OUTPUT_TAIL_CHARS = 1_200;
const MAX_TEXT_FIELD_CHARS = 1_500;
const MAX_TLDR_CHARS = 280;
const MAX_PROMPT_CHARS = 800;
const MAX_FILES_PER_AGENT = 40;
/** Messages between agents. The view shows them as posts, and stays fast with this many. */
const MAX_TALK_MESSAGES = 500;
/** What agents do: joined, read a file, changed their state. There is far more of it. */
const MAX_EVENT_MESSAGES = 80;
/** Older messages are kept as short as the board of the engine keeps all of them. */
const MAX_RECENT_LONG_TEXTS = 80;
const MAX_OLD_TEXT_CHARS = 400;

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

const ATTENTION_KINDS = new Set<string>(["permission", "question", "stdin", "stalled", "failed"]);

function readAttentionKind(raw: unknown): SharedSwarmAttentionKind | undefined {
  const kind = asString(asRecord(raw)?.kind);
  return ATTENTION_KINDS.has(kind) ? (kind as SharedSwarmAttentionKind) : undefined;
}

function readProgress(raw: unknown): { done: number; total: number } | undefined {
  if (!Array.isArray(raw)) return undefined;
  const [done, total] = [asNumber(raw[0]), asNumber(raw[1])];
  return done !== undefined && total !== undefined && total > 0 ? { done, total } : undefined;
}

/** Keeps the newest messages, and among those between agents more than among the rest. */
function boundMessages(messages: SharedSwarmBoardMessage[]): SharedSwarmBoardMessage[] {
  const isEvent = (message: SharedSwarmBoardMessage) =>
    message.kind === "lifecycle" || message.kind === "file_touch";
  let talk = 0;
  let events = 0;
  const kept: SharedSwarmBoardMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (isEvent(message)) {
      // Who joined when is needed for as long as the swarm is shown.
      if (message.tag !== "member" && (events += 1) > MAX_EVENT_MESSAGES) continue;
      kept.push(message);
    } else if ((talk += 1) <= MAX_TALK_MESSAGES) {
      kept.push(
        talk > MAX_RECENT_LONG_TEXTS && message.text.length > MAX_OLD_TEXT_CHARS
          ? { ...message, text: truncateHead(message.text, MAX_OLD_TEXT_CHARS) }
          : message,
      );
    }
  }
  return kept.reverse();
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

function formatRustRoleLabel(rawRole: string | undefined, kind?: string): string {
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

const ACTIVE_RUST_STATUS =
  /^(?:running(?:_stale|_tool)?|streaming|thinking|reasoning|sending|connecting|active|working|tool_exec|tool_running|in_progress|busy)$/i;

function isActiveRustStatus(rawStatus: string): boolean {
  return ACTIVE_RUST_STATUS.test(rawStatus.trim());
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
      let decision = "";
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
        // The message of a rejection is only the id of the agent.
        if (isTechnicalName(rawMessage)) {
          decision = notifType === "plan_approved" ? "Approved the change to the plan" : "Rejected the change to the plan";
        }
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
        timestampMs,
        from,
        fromId: fromSession || from,
        to,
        toId: toSession,
        channel,
        tldr,
        text: decision || body || tldr || "Notification",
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
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "all",
        text: `Updated the plan: ${count} task${count === 1 ? "" : "s"}`,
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
        timestampMs,
        from: proposerName,
        fromId: proposer || fromSession || proposerName,
        to: "coordinator",
        text: `Proposed a change to the plan: ${count} task${count === 1 ? "" : "s"}`,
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
        timestampMs,
        from,
        fromId: fromSession || from,
        to: "all",
        text: `Updated shared context "${key}"`,
        tag: "context",
        kind: "lifecycle",
        isOk: true,
      };
    }

    case "status_change": {
      const oldStatus = asString(payload.old_status) || "unknown";
      const newStatus = asString(payload.new_status) || "unknown";
      return {
        id,
        seq,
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

/** Files that more than one agent changed. Agents that only read the same file do not get in each other's way. */
export function computeAgentFileConflicts(
  agents: readonly SharedSwarmAgent[],
): SharedSwarmConflict[] {
  const changedBy = new Map<string, SharedSwarmAgent[]>();
  for (const agent of agents) {
    if (isCoordinatorAgent(agent)) continue;
    for (const file of new Set(agent.changedFiles ?? [])) {
      changedBy.set(file, [...(changedBy.get(file) ?? []), agent]);
    }
  }
  return [...changedBy]
    .filter(([, owners]) => owners.length > 1)
    .map(([file, owners]) => ({
      id: `conflict:${file}`,
      file,
      agentIds: owners.map((agent) => agent.id),
    }));
}

/** The engine lists a task by its first 60 characters, without a mark where it was cut. */
const LISTED_TASK_CHARS = 60;

/**
 * Fills in what agents were told that have ended. The engine does not say it any
 * more, but the list of the main agent has the start of it, word for word.
 */
function fillInTasks(agents: SharedSwarmAgent[]): void {
  const main = agents.find(isCoordinatorAgent);
  const given = new Set(main?.todoLane.map((item) => item.text));
  for (const agent of agents) {
    const only = agent.todoLane.length === 1 ? agent.todoLane[0]!.text : undefined;
    if (agent === main || agent.prompt || only === undefined || !given.has(only)) continue;
    agent.prompt = only.length < LISTED_TASK_CHARS - 2 ? only : `${only.trimEnd()}…`;
  }
}

/**
 * Fills in who waits for whom: the owner of a part of the plan waits for the
 * owners of the parts that have to be done before it.
 */
function linkWaitingAgents(
  agents: SharedSwarmAgent[],
  plan: readonly SharedSwarmPlanScope[],
): void {
  const isDone = (part: SharedSwarmPlanScope) => /^(?:completed|done|finished)$/i.test(part.statusTag);
  const partById = new Map(plan.map((part) => [part.id, part]));
  const ownerOf = (part: SharedSwarmPlanScope) => {
    const owner = part.ownerRoute.replace(/^@/, "").toLowerCase();
    return agents.find((agent) => agent.name.toLowerCase() === owner || agent.id.toLowerCase() === owner);
  };
  const add = (ids: string[] | undefined, id: string) => (ids?.includes(id) ? ids : [...(ids ?? []), id]);
  for (const part of plan) {
    const agent = part.blockedBy?.length ? ownerOf(part) : undefined;
    if (!agent) continue;
    const isWaiting = !isDone(part) && agent.state !== "completed" && agent.state !== "stopped";
    for (const id of part.blockedBy!) {
      const before = partById.get(id);
      const other = before && ownerOf(before);
      if (!other || other === agent) continue;
      agent.comesAfter = add(agent.comesAfter, other.id);
      if (isWaiting && !isDone(before)) agent.waitsFor = add(agent.waitsFor, other.id);
    }
  }
}

/** The files that each session wrote or edited, from the events of the board. */
function readChangedFiles(rawBoard: readonly unknown[]): ReadonlyMap<string, string[]> {
  const files = new Map<string, string[]>();
  for (const raw of rawBoard) {
    const entry = asRecord(raw);
    const event = asRecord(entry?.event);
    const path = asString(event?.path).trim();
    const sessionId = asString(entry?.session_id);
    if (asString(event?.type) !== "file_touch" || !path || !sessionId) continue;
    if (/^(?:read|touch|open|view)/i.test(asString(event?.op) || "touch")) continue;
    const known = files.get(sessionId) ?? [];
    if (!known.includes(path)) files.set(sessionId, [...known, path]);
  }
  return files;
}

/** Whether a swarm still needs a name, for example that of the chat that started it. */
function isUnnamedSwarm(title: string | undefined): boolean {
  return isTechnicalName(title) || /^(?:Swarm(?: · [a-z-]+)?|No active swarm)$/.test(title!.trim());
}

/** What to call a swarm: its own name, or else the title of the chat that started it. Never an id. */
export function swarmTitle(title: string | undefined, chatTitle?: string | null): string {
  if (!isUnnamedSwarm(title)) return title!.trim();
  if (chatTitle && !isTechnicalName(chatTitle)) return chatTitle.trim();
  return isTechnicalName(title) ? UNNAMED_SWARM : title!.trim();
}

/** The name of a swarm in words. Without one, the animal of its main agent tells it from others. */
function nameSwarm(label: string, mainSessionId: string | undefined): string {
  if (!isTechnicalName(label)) return label.trim();
  const animal = extractSessionAnimalName(mainSessionId);
  return animal ? `${UNNAMED_SWARM} · ${animal}` : UNNAMED_SWARM;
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
  options?: { selectedSwarmId?: string | null },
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
      const mainSessionId = asString(s.coordinator_session_id) || undefined;
      return {
        swarmId,
        title: nameSwarm(asString(s.label) || asString(s.title), mainSessionId),
        memberCount: asNumber(s.member_count) ?? members.length,
        ...(mainSessionId ? { mainSessionId } : {}),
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
  let coordinatorId: string | undefined;
  for (let i = 0; i < rawMembers.length; i += 1) {
    const m = asRecord(rawMembers[i]);
    if (!m) continue;
    const sessionId = asString(m.session_id) || asString(m.sessionId);
    const id = sessionId || asString(m.id) || `member_${i}`;
    if (asString(m.role).toLowerCase() === "coordinator") coordinatorId ??= id;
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
  const rawBoard = Array.isArray(root.board)
    ? root.board
    : Array.isArray(selectedSwarmRec?.board)
      ? selectedSwarmRec.board
      : [];
  const changedFilesBySession = readChangedFiles(rawBoard);
  noteEndings(rawBoard);
  const nowMs = Date.now();

  for (let i = 0; i < rawMembers.length; i += 1) {
    const m = asRecord(rawMembers[i]);
    if (!m) continue;
    const runtime = asRecord(m.runtime);
    const liveStatus = asRecord(m.live_status ?? runtime?.live_status);

    const sessionId = asString(m.session_id) || asString(m.sessionId);
    const id = sessionId || asString(m.id) || `member_${i}`;
    const rawRole = asString(m.role);
    const isCoord = rawRole.toLowerCase() === "coordinator";

    const name =
      asString(m.friendly_name) ||
      asString(m.name) ||
      (isCoord ? "coordinator" : `worker-${i + 1}`);
    const role = formatRustRoleLabel(rawRole || (isCoord ? "coordinator" : "worker"));

    const rawStatus = asString(m.status);
    const rawCompletionReport = asString(m.latest_completion_report);
    const completionReport = rawCompletionReport
      ? truncateHead(readAgentReport(rawCompletionReport).text, MAX_TEXT_FIELD_CHARS)
      : undefined;
    const isLive =
      m.live !== false &&
      m.is_live !== false &&
      selectedSwarmRec?.live !== false &&
      selectedSwarmRec?.is_live !== false;
    const baseState = mapRustStatusToSharedAgentState(rawStatus, isCoord);
    const state: SharedSwarmAgentState =
      !isCoord &&
      rawCompletionReport &&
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

    const { todoLane, toolIntents } = normalizeTodoItems(
      m.todo_items ?? m.todoItems,
    );
    const elapsedSecs =
      asNumber(m.elapsed_secs) ?? asNumber(runtime?.elapsed_secs);
    const isInTurn = isCoord && isActiveRustStatus(asString(liveStatus?.phase) || rawStatus);
    const isActiveMemberState = state === "running" || state === "blocked" || isInTurn;
    const isTerminalMemberState =
      state === "completed" || state === "stopped" || state === "failed";
    const stalledSecs = isTerminalMemberState
      ? undefined
      : asNumber(m.stalled_secs) ?? asNumber(runtime?.stalled_secs);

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

    const taskLabel = asString(m.task_label).trim();
    const detail = cleanAgentTask(asString(m.detail));
    const hasGoneWrong = state === "failed" || state === "stopped" || state === "blocked";
    const task =
      taskLabel ||
      (hasGoneWrong ? "" : detail) ||
      statusDetail ||
      (isCoord ? "Coordinating active swarm" : "Assigned swarm task");

    const contextTokens =
      asNumber(m.context_tokens) ?? asNumber(runtime?.context_tokens);
    const contextLimit =
      asNumber(m.context_limit) ?? asNumber(runtime?.context_limit);
    const outputTps = isTerminalMemberState ? undefined : parseOutputTps(liveStatus);
    const pendingAttention = isTerminalMemberState
      ? undefined
      : formatRustAgentAttention(m.pending_attention) ||
        formatRustAgentAttention(runtime?.pending_attention) ||
        asString(m.wait_reason).trim() ||
        asString(runtime?.wait_reason).trim() ||
        asString(runtime?.todo_blocked_reason).trim() ||
        undefined;

    const changedFiles = changedFilesBySession.get(sessionId);
    const attention = m.pending_attention ?? runtime?.pending_attention;
    agents.push({
      id,
      name,
      role,
      kind: isCoord ? "coordinator" : "worker",
      ...(taskLabel ? { taskLabel } : {}),
      progress: readProgress(m.todo_progress),
      worktree: worktreeLabel,
      worktreePath: hasIsolatedWorktree ? workingDir : undefined,
      branch: hasIsolatedWorktree ? worktreeLabel : undefined,
      state,
      ...(isCoord ? { isInTurn } : {}),
      task,
      model: asString(m.model) || asString(runtime?.model) || "default",
      effort: asString(m.effort) || asString(runtime?.effort) || undefined,
      elapsedSecs,
      startedAtMs: elapsedSecs === undefined ? undefined : nowMs - elapsedSecs * 1_000,
      parentId,
      todoLane,
      toolIntents: toolIntents.length > 0 ? toolIntents : undefined,
      commands: [],
      readFiles: readFiles.length > 0 ? readFiles : undefined,
      ...(changedFiles ? { changedFiles } : {}),
      note:
        completionReport ||
        truncateHead(
          hasGoneWrong ? cleanReason(asString(m.detail)) : statusDetail,
          MAX_TEXT_FIELD_CHARS,
        ) ||
        undefined,
      completionReport,
      prompt: (!isCoord && !hasGoneWrong && detail) || undefined,
      livePhase,
      activeToolName: isActiveMemberState && toolName ? toolName : undefined,
      activeToolIntent: isActiveMemberState && toolIntent ? toolIntent : undefined,
      contextTokens,
      contextLimit,
      outputTps,
      stalledSecs,
      pendingAttention,
      attentionKind: isTerminalMemberState ? undefined : readAttentionKind(attention),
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
      elapsedSecs,
      startedAtMs:
        startedAtMs ?? (elapsedSecs === undefined ? undefined : nowMs - elapsedSecs * 1_000),
      parentId,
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
      outputTps: isActiveSubagentState ? parseOutputTps(liveStatus) : undefined,
      isCoordinator: false,
      canResume: false,
      canSalvage: false,
    });
  }

  // Pass 4: Board events (all 7 Rust SwarmEventType variants, scoped to selected swarm & bounded)
  const messages: SharedSwarmBoardMessage[] = [];
  rawBoard.forEach((entry, index) => {
    const entrySwarmId = asString(asRecord(entry)?.swarm_id).trim();
    if (requestedSwarmId && entrySwarmId && entrySwarmId !== requestedSwarmId) return;
    const parsed = normalizeRustBoardEvent(entry, index, nameBySessionId);
    if (parsed) messages.push(parsed);
  });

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
    return {
      id: asString(p.id) || `plan_${idx}`,
      ownerRoute: ownerName,
      description:
        asString(p.content) ||
        asString(p.description) ||
        asString(p.title) ||
        "Plan item",
      statusTag: status,
      ...(Array.isArray(p.blocked_by) && p.blocked_by.length > 0
        ? { blockedBy: p.blocked_by.map((id) => asString(id)).filter(Boolean) }
        : {}),
    };
  });
  linkWaitingAgents(agents, planScopes);
  fillInTasks(agents);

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
        rationale: asString(p.diff_summary) || asString(p.rationale) || undefined,
      };
    })
    .filter((item): item is SharedSwarmPlanProposal => item !== null);

  // Pass 7: File conflicts
  const conflicts = computeAgentFileConflicts(agents);

  const title = nameSwarm(
    asString(selectedSwarmRec?.label) || asString(root.label) || asString(selectedSwarmRec?.title),
    asString(selectedSwarmRec?.coordinator_session_id) || coordinatorId,
  );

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
      messages: boundMessages(messages),
      planScopes,
      worktrees,
      pendingProposals,
      ...(conflicts.length > 0 ? { conflicts } : {}),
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

/** An agent whose start went wrong. It has no chat, only the call that should have started it. */
export function hasNotStarted(agent: SwarmAgentNode): boolean {
  return agent.kind === "worker" && agent.status === "failed" && agent.id.startsWith("spawn:");
}

/**
 * The history of a chat keeps a start that went wrong as "done", with the error
 * as its text. The agent would then count as completed.
 */
function markFailedStart(call: SwarmToolCallRecord): SwarmToolCallRecord {
  if (asString(call.input?.action).trim().toLowerCase() !== "spawn" || call.status === "running") {
    return call;
  }
  if (extractRustSpawnSessionId(call.output)) return call;
  const text = call.error || call.output || "";
  const isError =
    Boolean(call.error) || call.status === "error" || !text || /^\s*(?:error|failed)\b/i.test(text);
  return isError
    ? {
        ...call,
        status: "error",
        error: cleanReason(text) || "The chat ended before the agent could start.",
        output: undefined,
      }
    : call;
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
  const toolCalls = options.toolCalls.map(markFailedStart);
  const raw = extractSwarmActivityFromToolCalls({ ...options, toolCalls });
  if (!raw) return null;

  const spawnIdByCallId = new Map<string, string>();
  for (const call of toolCalls) {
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

  // A second try with the same task makes the first one that failed old news.
  const started = new Set(
    dedupedAgents.filter((agent) => !hasNotStarted(agent)).map((agent) => agent.name.toLowerCase()),
  );
  const currentAgents = dedupedAgents.filter(
    (agent) => !hasNotStarted(agent) || !started.has(agent.name.toLowerCase()),
  );
  if (!remappedAny && currentAgents.length === dedupedAgents.length) return raw;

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

  const nonCoordAgents = currentAgents.filter((a) => a.kind !== "coordinator");
  const nonCoordActive = nonCoordAgents.some((a) =>
    isSwarmAgentActiveStatus(a.status),
  );
  const finalAgents = currentAgents.map((agent) => {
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
  seenAtMs: number,
): SharedSwarmAgent {
  const isCoord = node.kind === "coordinator";
  const baseState = mapRustStatusToSharedAgentState(node.status, isCoord);
  const state: SharedSwarmAgentState = hasNotStarted(node)
    ? "not_started"
    : !isCoord && node.completionReport?.trim() && node.status === "ready"
      ? "completed"
      : baseState;
  const isInTurn = isCoord && isSwarmAgentActiveStatus(node.status);
  const isActiveNode = state === "running" || state === "blocked" || isInTurn;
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
  const report = node.completionReport
    ? truncateHead(readAgentReport(node.completionReport).text, MAX_TEXT_FIELD_CHARS)
    : undefined;
  const livePhase = isActiveNode
    ? node.liveStatus?.statusDetail || node.liveStatus?.phase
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
    ...(isCoord ? { isInTurn } : {}),
    // A turn calls an agent by its task. The engine names it after an animal.
    ...(node.kind === "worker" && node.taskLabel ? { taskLabel: node.taskLabel } : {}),
    progress:
      node.kind === "worker" && node.todoTotal > 0
        ? { done: node.todoCompleted, total: node.todoTotal }
        : undefined,
    task:
      node.taskLabel ||
      cleanAgentTask(node.detail ?? "") ||
      node.prompt ||
      (isCoord ? "Orchestrating current turn" : "Running delegated task"),
    prompt: node.prompt
      ? truncateHead(cleanAgentTask(node.prompt), MAX_PROMPT_CHARS)
      : undefined,
    model: node.model || (node.kind === "worker" ? "default" : node.kind),
    effort: node.effort,
    elapsedSecs: node.elapsedSecs,
    startedAtMs:
      node.elapsedSecs === undefined ? undefined : seenAtMs - node.elapsedSecs * 1_000,
    parentId: isCoord ? undefined : node.parentSessionId || coordinatorId,
    todoLane,
    toolIntents: toolIntents.length > 0 ? toolIntents : undefined,
    commands: [],
    readFiles:
      node.filesTouched.length > 0
        ? node.filesTouched.slice(-MAX_FILES_PER_AGENT)
        : undefined,
    note:
      report ||
      (state === "failed" || state === "not_started" || state === "stopped"
        ? truncateHead(cleanReason(node.detail ?? ""), MAX_TEXT_FIELD_CHARS)
        : "") ||
      undefined,
    completionReport: report,
    outputTail: node.outputTail
      ? truncateTail(node.outputTail, MAX_OUTPUT_TAIL_CHARS)
      : undefined,
    livePhase,
    activeToolName: isActiveNode ? node.liveStatus?.toolName : undefined,
    activeToolIntent: isActiveNode ? node.liveStatus?.toolIntent : undefined,
    outputTps: isActiveNode ? node.liveStatus?.outputTps : undefined,
    waitReason: isActiveNode ? node.waitReason : undefined,
    isCoordinator: isCoord,
    canResume: state !== "not_started" && canResumeRustStatus(
      node.status as SwarmAgentLifecycleStatus,
      isCoord,
      node.kind === "worker",
    ),
    canSalvage:
      state !== "not_started" &&
      canSalvageRustStatus(node.status, isCoord) &&
      node.kind === "worker",
  };
}

function dialogueSource(
  msg: SwarmDialogueMessage,
): NonNullable<SharedSwarmBoardMessage["source"]> {
  return msg.id.startsWith("push-") ? "push" : msg.id.startsWith("board-") ? "board" : "turn";
}

/** Leaves out what the agent wrote on the way, but not whether it failed. */
function reportOnly(body: string): string {
  const { text, outcome } = readAgentReport(body);
  if (outcome === "failed") return `with status failed. ${text}`.trim();
  return text;
}

function mapDialogueToBoardMessage(
  msg: SwarmDialogueMessage,
): SharedSwarmBoardMessage {
  const body = msg.body || msg.tldr || "";
  const source = dialogueSource(msg);
  // An agent that is done has two events: its report, and that its state has changed.
  const kind =
    source === "board" && /^Status(?: changed)?: /.test(body) ? "lifecycle" : msg.kind;
  return {
    id: msg.id,
    seq: msg.seq,
    source,
    timestampMs: msg.timestampMs,
    from: msg.fromName,
    fromId: msg.fromId,
    to: msg.channel ? `#${msg.channel}` : msg.toName,
    toId: msg.toId,
    channel: msg.channel,
    tldr: msg.tldr ? truncateHead(msg.tldr, MAX_TLDR_CHARS) : undefined,
    // Only the end of a report counts, so take it before the text is cut.
    text: truncateHead(
      kind === "report" ? reportOnly(body) : body,
      MAX_TEXT_FIELD_CHARS,
    ),
    tag: kind,
    kind: mapDialogueKindToBoardKind(kind),
    isOk: msg.status !== "error",
  };
}

/**
 * Tells the same message from two places. The board of the engine numbers its
 * events, pushes have numbers of their own, and the chat only has ids.
 */
export function messageKey(message: SharedSwarmBoardMessage): string {
  const { id, seq, source = "board" } = message;
  return source === "board" && seq !== undefined ? `board:${seq}` : `${source}:${id}`;
}

/** What only a push of the engine tells about an agent. A poll leaves these fields empty. */
export interface SwarmAgentRuntime {
  stalledSecs?: number;
  contextTokens?: number;
  contextLimit?: number;
  attentionKind?: SharedSwarmAttentionKind;
  pendingAttention?: string;
}

export interface SwarmLiveModel extends SwarmActivityModel {
  /** By the id of the chat of each agent. */
  runtime?: Readonly<Record<string, SwarmAgentRuntime>>;
}

/** A `swarm_status` push as an activity model, with the fields that the model has no place for. */
export function normalizeSwarmPush(
  raw: Record<string, unknown>,
  rootSessionId?: string | null,
): SwarmLiveModel | null {
  const model = normalizeRawSwarmSnapshot(raw, rootSessionId);
  if (!model) return null;
  const runtime: Record<string, SwarmAgentRuntime> = {};
  for (const entry of Array.isArray(raw.members) ? raw.members : []) {
    const member = asRecord(entry);
    const values = asRecord(member?.runtime);
    const sessionId = asString(member?.session_id);
    if (!values || !sessionId) continue;
    runtime[sessionId] = {
      stalledSecs: asNumber(values.stalled_secs),
      contextTokens: asNumber(values.context_tokens),
      contextLimit: asNumber(values.context_limit),
      attentionKind: readAttentionKind(values.pending_attention),
      pendingAttention: formatRustAgentAttention(values.pending_attention),
    };
  }
  return { ...model, runtime };
}

/**
 * The state of an agent when a push is newer than the last poll. Without it, an
 * agent that is done would look busy until the next poll.
 */
function newerState(
  known: SharedSwarmAgent,
  node: SwarmAgentNode,
  mapped: SharedSwarmAgent,
): SharedSwarmAgentState {
  const phase = node.liveStatus?.phase;
  if (!phase || isCoordinatorAgent(known)) return known.state;
  if (isActiveRustStatus(phase)) return "running";
  if (mapped.state === "failed" || mapped.state === "stopped") return mapped.state;
  return phase === "ready" && known.state === "running" ? "completed" : known.state;
}

function mergeAgent(
  known: SharedSwarmAgent,
  node: SwarmAgentNode,
  mapped: SharedSwarmAgent,
  isNewer: boolean,
): SharedSwarmAgent {
  // A helper runs once. Its chat knows that it is done before the next poll.
  const isHelper = [known.kind, mapped.kind].some(
    (kind) => kind === "subagent" || kind === "review" || kind === "judge",
  );
  const hasEnded = /^(?:completed|failed|stopped)$/.test(mapped.state);
  const state =
    isHelper && hasEnded && (known.state === "running" || known.state === "blocked")
      ? mapped.state
      : isNewer
        ? newerState(known, node, mapped)
        : known.state;
  const isInTurn = isNewer ? (mapped.isInTurn ?? known.isInTurn) : (known.isInTurn ?? mapped.isInTurn);
  const isActive = state === "running" || state === "blocked" || Boolean(isInTurn);
  const files = [...new Set([...(known.readFiles ?? []), ...(mapped.readFiles ?? [])])];
  const whileActive = <T,>(one: T | undefined, other: T | undefined) =>
    isActive ? (one ?? other) : undefined;
  return {
    ...known,
    state,
    ...(isInTurn === undefined ? {} : { isInTurn }),
    taskLabel: known.taskLabel ?? mapped.taskLabel,
    // The chat has the whole task, the engine only its start.
    prompt: mapped.prompt ?? known.prompt,
    kind: known.kind ?? mapped.kind,
    parentId: known.parentId ?? mapped.parentId,
    livePhase: whileActive(known.livePhase, mapped.livePhase),
    activeToolName: whileActive(known.activeToolName, mapped.activeToolName),
    activeToolIntent: whileActive(known.activeToolIntent, mapped.activeToolIntent),
    outputTps: whileActive(known.outputTps, mapped.outputTps),
    stalledSecs: whileActive(known.stalledSecs, mapped.stalledSecs),
    waitReason: whileActive(known.waitReason, mapped.waitReason),
    readFiles: files.length > 0 ? files.slice(-MAX_FILES_PER_AGENT) : undefined,
    elapsedSecs: known.elapsedSecs ?? mapped.elapsedSecs,
    startedAtMs: known.startedAtMs ?? mapped.startedAtMs,
    outputTail: known.outputTail ?? mapped.outputTail,
    completionReport: known.completionReport ?? mapped.completionReport,
    note: known.note ?? mapped.note,
    todoLane: known.todoLane.length > 0 ? known.todoLane : mapped.todoLane,
    progress: known.progress ?? mapped.progress,
    toolIntents: known.toolIntents?.length ? known.toolIntents : mapped.toolIntents,
  };
}

function withRuntime(agent: SharedSwarmAgent, runtime: SwarmAgentRuntime | undefined): SharedSwarmAgent {
  if (!runtime) return agent;
  const hasEnded = agent.state === "completed" || agent.state === "stopped";
  return {
    ...agent,
    contextTokens: agent.contextTokens ?? runtime.contextTokens,
    contextLimit: agent.contextLimit ?? runtime.contextLimit,
    ...(hasEnded
      ? {}
      : {
          stalledSecs: agent.stalledSecs ?? runtime.stalledSecs,
          attentionKind: agent.attentionKind ?? runtime.attentionKind,
          pendingAttention: agent.pendingAttention ?? runtime.pendingAttention,
        }),
  };
}

/**
 * Merges a chat session's turn-extracted `SwarmActivityModel` (including in-process
 * subagents & live pushed inter-agent messages) into an existing `SharedSwarmState`
 * (or synthesizes a `SharedSwarmState` when only in-process subagents are running!).
 * `live` is the last push of the engine, for hosts whose `base` comes from polls.
 */
export function mergeSwarmActivityIntoSharedState(
  base: SharedSwarmState | null | undefined,
  activity: SwarmActivityModel | null | undefined,
  extraPushMessages?: readonly SwarmDialogueMessage[],
  live?: SwarmLiveModel | null,
): SharedSwarmState | null {
  const hasActivity = Boolean(
    activity &&
      (activity.agents.length > 0 || activity.messages.length > 0),
  );
  const hasPush = Boolean(extraPushMessages && extraPushMessages.length > 0);

  if (!hasActivity && !hasPush) {
    return base ?? null;
  }

  let agents: SharedSwarmAgent[] = base ? base.agents.map((a) => ({ ...a })) : [];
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
    const isNewer = Boolean(live && live.updatedAtMs > (base?.updatedAtMs ?? 0));
    const seenAtMs = live?.updatedAtMs ?? activity.updatedAtMs;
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
      const mapped = mapSwarmNodeToSharedAgent(node, coordinatorId, seenAtMs);
      const mappedIsPlaceholder =
        isPlaceholderSwarmAgentId(mapped.id) ||
        isPlaceholderSwarmAgentId(mapped.sessionId);

      let existingIdx = isCoordinatorAgent(mapped)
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
        // (`node.status === "spawned"`) until the daemon reports them, and starts
        // that went wrong: the daemon never hears of those agents.
        const isSuppressedGhostWorker =
          hasAuthoritativeDaemonSwarm &&
          mappedIsPlaceholder &&
          mapped.kind === "worker" &&
          node.status !== "spawned" &&
          mapped.state !== "not_started" &&
          baseWorkers.length > 0 &&
          (mapped.id.startsWith("worker:") ||
            !baseHasRunningWorkers ||
            baseWorkers.length >= activityWorkerCount);
        const ending = base ? endingOf(mapped.sessionId) : undefined;
        if (ending) {
          agents.push({ ...mapped, state: ending, hasLeft: true, canResume: false, canSalvage: false });
        } else if (!isSuppressedGhostWorker) {
          agents.push(mapped);
        }
      } else {
        agents[existingIdx] = mergeAgent(agents[existingIdx]!, node, mapped, isNewer);
      }
    }
  }
  if (live?.runtime) {
    agents = agents.map((agent) => withRuntime(agent, live.runtime?.[agent.sessionId ?? agent.id]));
  }

  const messages: SharedSwarmBoardMessage[] = [...(base?.messages ?? [])];
  const seenMsgKeys = new Set<string>(messages.map(messageKey));
  for (const dialogue of [...(activity?.messages ?? []), ...(extraPushMessages ?? [])]) {
    const message = mapDialogueToBoardMessage(dialogue);
    const key = messageKey(message);
    if (seenMsgKeys.has(key)) continue;
    seenMsgKeys.add(key);
    messages.push(message);
  }

  const computedConflicts = computeAgentFileConflicts(agents);
  const conflicts = computedConflicts.length > 0 ? computedConflicts : (base?.conflicts ?? []);
  const hasOwnTitle = Boolean(base?.title) && !isUnnamedSwarm(base?.title);

  return {
    swarmId:
      base?.swarmId && base.swarmId !== "idle"
        ? base.swarmId
        : activity?.swarmId || "session-subagents",
    title: hasOwnTitle
      ? base!.title
      : isTechnicalName(activity?.label)
        ? (base?.title ?? UNNAMED_SWARM)
        : activity!.label!,
    planVersion:
      base?.planVersion ??
      (activity?.planVersion ? `plan v${activity.planVersion}` : "plan v1"),
    credits: base?.credits,
    kvCachePct: base?.kvCachePct,
    agents,
    messages: boundMessages(messages),
    planScopes: base?.planScopes ?? [],
    worktrees: base?.worktrees ?? [],
    pendingProposals: base?.pendingProposals,
    ...(conflicts.length > 0 ? { conflicts } : {}),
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
        ? truncateHead(
            readAgentReport(agent.completionReport).text || agent.completionReport,
            MAX_SYNC_TEXT_CHARS,
          )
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
      body: truncateHead(
        msg.kind === "report" ? reportOnly(msg.body) : msg.body,
        MAX_SYNC_TEXT_CHARS,
      ),
    })),
  };
}
