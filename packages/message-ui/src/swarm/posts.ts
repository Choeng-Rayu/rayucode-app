import { cleanAgentTask, cleanReason, firstLine, readAgentReport, stripSender } from "./agent-text";
import {
  agentMark,
  agentTitle,
  createAgentDirectory,
  type AgentDirectory,
} from "./agents";
import { STOPPED_WITHIN_MS } from "./endings";
import { isCoordinatorAgent } from "./helpers";
import type { SharedSwarmAgent, SharedSwarmBoardMessage } from "./types";

export type SwarmPostKind = "task" | "report" | "question" | "note";

export interface SwarmPostParty {
  /** Unset for people and groups: you, everyone, a channel. */
  id?: string;
  title: string;
  nickname?: string;
  mark?: { text: string; isAnimal: boolean };
  isMain?: boolean;
}

export interface SwarmPost {
  id: string;
  /** Counts up from the first post that is known. */
  number: number;
  kind: SwarmPostKind;
  from: SwarmPostParty;
  /** Empty: the post is for everyone. */
  to: SwarmPostParty[];
  line: string;
  /** The whole text as Markdown, when it says more than the line. */
  body?: string;
  /** The line is a summary of its own, not the start of the text. */
  hasSummary: boolean;
  hasFailed: boolean;
  atMs?: number;
}

/** What you wrote from this board. The engine only knows the main agent as its sender. */
export interface SentPost {
  key: string;
  atMs: number;
}

/**
 * The same message can come from up to three places: a push, the chat, and the
 * board of the engine, which keeps only the start. "agent" is a task that is
 * only known from its agent. The first place in this list names the post.
 */
const SOURCES = ["push", "turn", "board", "agent"] as const;
type Source = (typeof SOURCES)[number];
type Group = "task" | "report" | "talk";

interface Draft {
  id: string;
  source: Source;
  sources: Set<Source>;
  group: Group;
  from?: SharedSwarmAgent;
  fromName: string;
  to?: SharedSwarmAgent;
  /** Empty: everyone. */
  toName: string;
  text: string;
  summary?: string;
  hasFailed: boolean;
  atMs?: number;
  sortMs: number;
}

const SAME_MESSAGE_MS = 90_000;
/** An agent does not report twice in this time, so two reports are one, whatever part of it they hold. */
const SAME_REPORT_MS = 10_000;
const SAME_TEXT_TO_MORE_MS = 15_000;
const SENT_SEEN_AFTER_MS = 120_000;

function flat(text: string): string {
  return text.replace(/\s+/g, " ").replace(/(?:\.{3}|…)$/, "").trim();
}

/** One of two texts can be cut off, because the board of the engine keeps only the start. */
function isSameText(a: string, b: string): boolean {
  const [x, y] = [flat(a), flat(b)];
  return x === y || (Math.min(x.length, y.length) >= 12 && (x.startsWith(y) || y.startsWith(x)));
}

function isSameMessage(known: Draft, next: Draft): boolean {
  if (known.group !== next.group || known.from !== next.from) return false;
  if (!known.from && known.fromName !== next.fromName) return false;
  if (known.to !== next.to || Boolean(known.toName) !== Boolean(next.toName)) return false;
  if (known.sources.has(next.source)) return false;
  if (known.atMs === undefined || next.atMs === undefined) return isSameText(known.text, next.text);
  const apart = Math.abs(known.atMs - next.atMs);
  if (known.group === "report" && apart <= SAME_REPORT_MS) return true;
  return apart <= SAME_MESSAGE_MS && isSameText(known.text, next.text);
}

export function sentPostKey(text: string, toId?: string): string {
  let hash = 5381;
  for (const char of `${toId ?? ""}|${flat(text)}`) hash = ((hash * 33) ^ char.codePointAt(0)!) >>> 0;
  return hash.toString(36);
}

function toDraft(
  message: SharedSwarmBoardMessage,
  directory: AgentDirectory,
  latestReports: ReadonlyMap<string, SharedSwarmBoardMessage>,
): Draft | null {
  const { kind, source = "board" } = message;
  if (kind === "lifecycle" || kind === "file_touch") return null;
  const group: Group =
    kind === "spawn" || kind === "subagent" ? "task" : kind === "report" ? "report" : "talk";
  const from = directory.find(message.fromId) ?? directory.find(message.from);
  const isForAll = kind === "broadcast" || /^@?(?:all|swarm)$/i.test(message.to) || Boolean(message.channel);
  const to = isForAll ? undefined : (directory.find(message.toId) ?? directory.find(message.to));
  if (group === "task" && message.isOk === false && to?.state !== "not_started") {
    // The agent started later, at a second try. That try has a post of its own.
    return null;
  }

  const report = group === "report" ? readAgentReport(message.text) : null;
  let text = report ? report.text : stripSender(message.text);
  const hasFailed =
    group === "task"
      ? message.isOk === false || to?.state === "not_started"
      : group === "report" && (message.isOk === false || report?.outcome === "failed");
  if (!text && hasFailed) text = cleanReason(from?.note ?? "") || "It ended without a report.";
  if (group === "task") text = cleanAgentTask(text);
  if (from?.completionReport && latestReports.get(from.id) === message) {
    // The board has the start of what the agent wrote, not the report at its end.
    text = from.completionReport;
  }
  const summary = message.tldr ? stripSender(message.tldr) : "";
  const isOwnSummary =
    summary !== "" &&
    group === "talk" &&
    flat(summary).toLowerCase() !== (to ? agentTitle(to).toLowerCase() : "") &&
    !isSameText(text, summary);
  return {
    id: message.id,
    source,
    sources: new Set([source]),
    group,
    from,
    fromName: message.from,
    to,
    toName: isForAll ? (message.channel ? `#${message.channel}` : "") : message.to,
    text,
    ...(isOwnSummary ? { summary } : {}),
    hasFailed,
    atMs: message.timestampMs,
    sortMs: 0,
  };
}

/** The task that an agent was given, for the case that the chat which gave it is not at hand. */
function taskOf(agent: SharedSwarmAgent, joinedAtMs: number | undefined, directory: AgentDirectory): Draft | null {
  if (isCoordinatorAgent(agent) || (agent.kind && agent.kind !== "worker")) return null;
  const text = cleanAgentTask(agent.prompt ?? "");
  if (!text || text.toLowerCase() === agentTitle(agent).toLowerCase()) return null;
  const from = directory.find(agent.parentId) ?? directory.main;
  return {
    id: `task:${agent.id}`,
    source: "agent",
    sources: new Set(["agent"]),
    group: "task",
    from,
    fromName: from ? "" : "Main agent",
    to: agent,
    toName: agent.name,
    text,
    hasFailed: agent.state === "not_started",
    atMs: joinedAtMs ?? agent.startedAtMs,
    sortMs: 0,
  };
}

function toParty(agent: SharedSwarmAgent | undefined, name: string, directory: AgentDirectory): SwarmPostParty {
  if (!agent) return { title: name.replace(/^@/, "") || "Someone" };
  return {
    id: agent.id,
    title: directory.title(agent),
    nickname: directory.nickname(agent),
    mark: agentMark(agent),
    ...(agent === directory.main ? { isMain: true } : {}),
  };
}

/** A sentence that asks something. A "?" in code or in an address is none. */
function isQuestion(text: string): boolean {
  return /[?？](?=["'”’)*_]*(?:\s|$))/.test(text.replace(/`[^`]*`/g, ""));
}

/**
 * Turns the messages of a swarm into the posts of the board, oldest first:
 * who to whom in words, every message once, and the same text to several
 * agents as one post.
 */
export function buildSwarmPosts(
  agents: readonly SharedSwarmAgent[],
  messages: readonly SharedSwarmBoardMessage[],
  sent: readonly SentPost[] = [],
): SwarmPost[] {
  const directory = createAgentDirectory(agents);
  const joinedAt = new Map<string, number>();
  const buckets = new Map<string, Draft[]>();
  const drafts: Draft[] = [];
  /** Texts without a time stay behind the one that came before them from the same place. */
  const lastMs = new Map<Source, number>();

  const latestReports = new Map<string, SharedSwarmBoardMessage>();
  const leftAt = new Map<string, number>();

  for (const message of messages) {
    const agent = directory.find(message.fromId);
    if (message.kind === "lifecycle" && message.tag === "member" && message.timestampMs) {
      if (message.isOk === false) leftAt.set(message.fromId ?? "", message.timestampMs);
      else if (agent && !joinedAt.has(agent.id)) joinedAt.set(agent.id, message.timestampMs);
    } else if (!agent) {
      continue;
    } else if (message.kind === "report" && (message.source ?? "board") === "board") {
      latestReports.set(agent.id, message);
    }
  }
  const add = (draft: Draft) => {
    const { source } = draft;
    draft.sortMs = draft.atMs ?? lastMs.get(source) ?? 0;
    lastMs.set(source, draft.sortMs);
    const key = `${draft.group}|${draft.from?.id ?? draft.fromName}`;
    const bucket = buckets.get(key) ?? [];
    buckets.set(key, bucket);
    const known = bucket.find((other) => isSameMessage(other, draft));
    if (!known) {
      bucket.push(draft);
      drafts.push(draft);
      return;
    }
    // The board cuts texts off. Everything else has the whole one.
    if (known.source === "board" || draft.text.length > known.text.length) {
      if (draft.text) known.text = draft.text;
    }
    known.summary ??= draft.summary;
    known.atMs ??= draft.atMs;
    known.sortMs ||= draft.sortMs;
    known.sources.add(source);
    if (SOURCES.indexOf(source) < SOURCES.indexOf(known.source)) {
      known.id = draft.id;
      known.source = source;
    }
  };

  for (const message of messages) {
    // The engine calls the work of a stopped agent finished, and sends what it has said so far.
    const endedAtMs = message.kind === "report" ? leftAt.get(message.fromId ?? "") : undefined;
    if (endedAtMs && Math.abs(endedAtMs - (message.timestampMs ?? 0)) < STOPPED_WITHIN_MS) continue;
    const draft = toDraft(message, directory, latestReports);
    if (!draft) continue;
    if (draft.group === "task" && draft.to) draft.atMs ??= joinedAt.get(draft.to.id);
    add(draft);
  }
  for (const agent of agents) {
    if (drafts.some((draft) => draft.group === "task" && draft.to === agent)) continue;
    const task = taskOf(agent, joinedAt.get(agent.id), directory);
    if (task) add(task);
  }

  drafts.sort((a, b) => a.sortMs - b.sortMs);
  const unseen = [...sent];
  const posts: SwarmPost[] = [];
  const lastOf = new Map<string, { post: SwarmPost; draft: Draft }>();
  for (const draft of drafts) {
    const to = draft.toName ? toParty(draft.to, draft.toName, directory) : undefined;
    const key = `${draft.group}|${draft.from?.id ?? draft.fromName}|${flat(draft.text)}`;
    const last = lastOf.get(key);
    if (
      last &&
      to &&
      last.post.to.length > 0 &&
      Math.abs(draft.sortMs - last.draft.sortMs) <= SAME_TEXT_TO_MORE_MS &&
      draft.hasFailed === last.post.hasFailed
    ) {
      if (!last.post.to.some((party) => party.title === to.title)) last.post.to.push(to);
      last.draft = draft;
      continue;
    }

    const byUser = unseen.findIndex(
      (item) =>
        draft.group === "talk" &&
        item.key === sentPostKey(draft.text, draft.to?.id) &&
        draft.atMs !== undefined &&
        draft.atMs > item.atMs - SENT_SEEN_AFTER_MS &&
        draft.atMs < item.atMs + SENT_SEEN_AFTER_MS,
    );
    if (byUser >= 0) unseen.splice(byUser, 1);

    const text = draft.text || (draft.group === "report" ? "Finished without a report." : "");
    const line = draft.summary ? firstLine(draft.summary) : firstLine(text);
    if (!line) continue;
    const hasMore = draft.summary !== undefined || flat(text) !== flat(line);
    const asks =
      draft.group === "talk" && (isQuestion(line) || isQuestion(text.trim().split(/\r?\n/).at(-1) ?? ""));
    const post: SwarmPost = {
      id: draft.id,
      number: posts.length + 1,
      kind: draft.group === "talk" ? (asks ? "question" : "note") : draft.group,
      from: byUser >= 0 ? { title: "You" } : toParty(draft.from, draft.fromName, directory),
      to: to ? [to] : [],
      line,
      ...(hasMore ? { body: text } : {}),
      hasSummary: draft.summary !== undefined,
      hasFailed: draft.hasFailed,
      ...(draft.atMs !== undefined ? { atMs: draft.atMs } : {}),
    };
    posts.push(post);
    lastOf.set(key, { post, draft });
  }
  return posts;
}

export function isPostOf(post: SwarmPost, agentId: string): boolean {
  return post.from.id === agentId || post.to.some((party) => party.id === agentId);
}

export function isPostBetween(post: SwarmPost, one: string, other: string): boolean {
  return isPostOf(post, one) && isPostOf(post, other);
}

export function searchPosts(posts: readonly SwarmPost[], query: string): readonly SwarmPost[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return posts;
  return posts.filter((post) => {
    const text = [
      `#${post.number}`,
      post.from.title,
      post.from.nickname,
      ...post.to.map((party) => `${party.title} ${party.nickname ?? ""}`),
      post.line,
      post.body,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
