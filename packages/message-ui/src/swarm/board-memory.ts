import { messageKey } from "./normalize";
import { sentPostKey, type SentPost } from "./posts";
import type { SharedSwarmAgent, SharedSwarmBoardMessage, SharedSwarmTab } from "./types";

const TAB_KEY = "rayu-swarm-tab";
const SENT_KEY = "rayu-swarm-sent";
const MAX_SENT = 60;
const MAX_SWARMS = 6;
const MAX_MESSAGES = 900;
const MAX_TASKS = 300;

const TABS: readonly SharedSwarmTab[] = ["board", "agents", "graph"];

/** The tab that was open last. The first time it is the graph: it shows the whole team at once. */
export function readTab(): SharedSwarmTab {
  try {
    const saved = window.localStorage.getItem(TAB_KEY);
    return TABS.find((tab) => tab === saved) ?? "graph";
  } catch {
    return "graph";
  }
}

export function keepTab(tab: SharedSwarmTab): void {
  try {
    window.localStorage.setItem(TAB_KEY, tab);
  } catch {
    // The choice still counts until the view closes.
  }
}

/** What you wrote yourself, as short marks and not as text. */
export function readSent(): readonly SentPost[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(SENT_KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((item): item is SentPost => typeof item?.key === "string" && typeof item?.atMs === "number")
      : [];
  } catch {
    return [];
  }
}

export function keepSent(sent: readonly SentPost[]): void {
  try {
    window.localStorage.setItem(SENT_KEY, JSON.stringify(sent.slice(-MAX_SENT)));
  } catch {
    // The names on the board are then right until the view closes.
  }
}

export function toSentPost(text: string, toId: string | undefined, atMs: number): SentPost {
  return { key: sentPostKey(text, toId), atMs };
}

const logs = new Map<string, readonly SharedSwarmBoardMessage[]>();

/**
 * All messages of a swarm that this page has seen. The engine only gives its
 * last 200 events, and an agent that reads many files pushes the posts out.
 */
export function rememberMessages(
  swarmId: string,
  messages: readonly SharedSwarmBoardMessage[],
): readonly SharedSwarmBoardMessage[] {
  const known = logs.get(swarmId) ?? [];
  const keys = new Set(messages.map(messageKey));
  // Messages out of the chat get other ids when its history is loaded again, and they never get lost.
  const older = known.filter((message) => message.source !== "turn" && !keys.has(messageKey(message)));
  const all = older.length > 0 ? [...older, ...messages].slice(-MAX_MESSAGES) : messages;
  logs.delete(swarmId);
  logs.set(swarmId, all);
  if (logs.size > MAX_SWARMS) logs.delete(logs.keys().next().value!);
  return all;
}

const tasks = new Map<string, string>();

/** Whether this is the same text, and only the other one was cut off. */
function isWholeOf(text: string, cut: string): boolean {
  return text.length > cut.length && text.startsWith(cut.replace(/(?:\.{3}|…)$/, ""));
}

/** What each agent was told to do. The engine only says it while the agent works, and not all of it. */
export function rememberTasks(agents: readonly SharedSwarmAgent[]): SharedSwarmAgent[] {
  return agents.map((agent) => {
    const { id, prompt } = agent;
    const known = tasks.get(id);
    if (known && !(prompt && isWholeOf(prompt, known))) {
      return prompt === known ? agent : { ...agent, prompt: known };
    }
    if (prompt) tasks.set(id, prompt);
    if (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value!);
    return agent;
  });
}

/** For tests: forget everything that was seen. */
export function forgetMessages(): void {
  logs.clear();
  tasks.clear();
}
