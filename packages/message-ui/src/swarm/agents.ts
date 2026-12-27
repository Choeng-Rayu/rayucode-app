import { cleanAgentTask, firstLine, isTechnicalName } from "./agent-text";
import { extractSessionAnimalName, resolveAgentAnimalIdentity } from "./animalIdentity";
import { isCoordinatorAgent } from "./helpers";
import type { SharedSwarmAgent } from "./types";

const MAX_TITLE_CHARS = 48;
/** Texts that stand in for a task that is not known. They name no agent. */
const NO_TASK = /^(?:assigned swarm task|running delegated task|executing assigned task)$/i;

export function isHelperAgent(agent: SharedSwarmAgent): boolean {
  return agent.kind === "subagent" || agent.kind === "review" || agent.kind === "judge";
}

/** The name of an agent. Some places only know the id of its chat: then it is its animal. */
export function agentName(agent: { name: string; sessionId?: string }): string {
  const name = isTechnicalName(agent.name)
    ? (extractSessionAnimalName(agent.sessionId ?? agent.name) ?? "agent")
    : agent.name.trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** People know an agent by its task, such as "Login page". Its animal is only a mark. */
export function agentTitle(agent: SharedSwarmAgent): string {
  if (isCoordinatorAgent(agent)) return "Main agent";
  if (isHelperAgent(agent)) return firstLine(agent.name, MAX_TITLE_CHARS);
  const task = agent.taskLabel?.trim() || cleanAgentTask(agent.task);
  if (task && !NO_TASK.test(task) && !isTechnicalName(task)) return firstLine(task, MAX_TITLE_CHARS);
  return agentName(agent);
}

/** The small name next to the title, if it says more than the title. */
function agentNickname(agent: SharedSwarmAgent): string | undefined {
  const name = agent.name.trim();
  const isKnown =
    !name ||
    isTechnicalName(name) ||
    /^(?:coordinator|main agent)$/i.test(name) ||
    name.toLowerCase() === agentTitle(agent).toLowerCase();
  return isKnown ? undefined : name;
}

/** The mark of an agent: its animal, or the first letter of its title. */
export function agentMark(agent: SharedSwarmAgent): { text: string; isAnimal: boolean } {
  const animal = resolveAgentAnimalIdentity(agent);
  return animal
    ? { text: animal.emoji, isAnimal: true }
    : { text: (Array.from(agentTitle(agent))[0] ?? "A").toUpperCase(), isAnimal: false };
}

export interface AgentDirectory {
  agents: readonly SharedSwarmAgent[];
  main?: SharedSwarmAgent;
  /** Finds an agent by its id, its chat, its name or its task. */
  find: (ref: string | undefined) => SharedSwarmAgent | undefined;
  /** The title. Agents with the same task have their name behind it: "Write the page · snail". */
  title: (agent: SharedSwarmAgent) => string;
  /** The small name next to that title. */
  nickname: (agent: SharedSwarmAgent) => string | undefined;
}

export function createAgentDirectory(agents: readonly SharedSwarmAgent[]): AgentDirectory {
  const byRef = new Map<string, SharedSwarmAgent>();
  const titles = new Map<string, number>();
  const main = agents.find(isCoordinatorAgent);
  // The strongest references last: an id must not lose against a task with the same text.
  const refsOf: Array<(agent: SharedSwarmAgent) => string | null | undefined> = [
    agentTitle,
    (agent) => extractSessionAnimalName(agent.sessionId),
    (agent) => agent.name,
    (agent) => agent.sessionId,
    (agent) => agent.id,
  ];
  for (const refOf of refsOf) {
    for (const agent of agents) {
      const ref = refOf(agent)?.trim().toLowerCase();
      if (ref) byRef.set(ref, agent);
    }
  }
  for (const agent of agents) {
    const title = agentTitle(agent).toLowerCase();
    titles.set(title, (titles.get(title) ?? 0) + 1);
  }
  const isShared = (agent: SharedSwarmAgent) => (titles.get(agentTitle(agent).toLowerCase()) ?? 0) > 1;
  return {
    agents,
    main,
    find(ref) {
      const key = ref?.trim().replace(/^(?:@|name:)/i, "").toLowerCase();
      if (!key) return undefined;
      return (
        byRef.get(key) ??
        (/^(?:coordinator|main|main agent|root)$/.test(key) ? main : undefined)
      );
    },
    title(agent) {
      const nickname = isShared(agent) ? agentNickname(agent) : undefined;
      return nickname ? `${agentTitle(agent)} · ${nickname}` : agentTitle(agent);
    },
    nickname: (agent) => (isShared(agent) ? undefined : agentNickname(agent)),
  };
}

/** When the agent was started: the engine puts the time into the id of its chat. */
function startedAt(agent: SharedSwarmAgent): number {
  return Number(/_(\d{12,})(?:_|$)/.exec(agent.sessionId ?? "")?.[1] ?? Infinity);
}

/** The main agent first, then the others as they were started, each followed by its helpers. */
export function orderAgents(
  agents: readonly SharedSwarmAgent[],
): Array<{ agent: SharedSwarmAgent; isUnder: boolean }> {
  const directory = createAgentDirectory(agents);
  const helpersOf = new Map<string, SharedSwarmAgent[]>();
  const rows: SharedSwarmAgent[] = [];
  for (const agent of agents) {
    const parent = directory.find(agent.parentId);
    if (isHelperAgent(agent) && parent && parent !== directory.main && !isHelperAgent(parent)) {
      helpersOf.set(parent.id, [...(helpersOf.get(parent.id) ?? []), agent]);
    } else {
      rows.push(agent);
    }
  }
  rows.sort((a, b) => {
    const [isMainFirst, one, other] = [Number(isCoordinatorAgent(b)) - Number(isCoordinatorAgent(a)), startedAt(a), startedAt(b)];
    return isMainFirst || (one === other ? 0 : one - other);
  });
  return rows.flatMap((agent) => [
    { agent, isUnder: false },
    ...(helpersOf.get(agent.id) ?? []).map((helper) => ({ agent: helper, isUnder: true })),
  ]);
}

/** The engine says so: no word, no tool and no other sign of life for a long time. */
export function isAgentStuck(agent: SharedSwarmAgent): boolean {
  return agent.state === "running" && (agent.stalledSecs ?? 0) > 0;
}

export function isAgentWorking(agent: SharedSwarmAgent): boolean {
  return agent.state === "running" || agent.state === "blocked" || Boolean(agent.isInTurn);
}

/** What an agent is doing, for its color. The words always say it too. */
export type AgentTone = "you" | "working" | "waiting" | "done" | "bad" | "idle";

export interface AgentNow {
  tone: AgentTone;
  /** "Reading README.md", "Waits for you", "Done in 2 min" */
  text: string;
  /** Since when: a running clock comes behind the text. */
  sinceMs?: number;
}

const TOOL_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/^(?:read|read_file|view_image)$/, "Reading a file"],
  [/^(?:write|write_file)$/, "Writing a file"],
  [/^(?:edit|edit_file|multi_?edit|apply_patch|patch|replace|notebook_?edit)$/, "Editing a file"],
  [/^(?:bash|run_command|bg|shell)$/, "Running a command"],
  [/^(?:agentgrep|search_files|grep|rg|glob|find_files|list_files|ls)$/, "Searching the project"],
  [/^(?:websearch|webfetch|browser|open)$/, "Looking something up on the web"],
  [/^(?:todo|todowrite)$/, "Planning its tasks"],
  [/^(?:swarm|communicate)$/, "Talking to the other agents"],
  [/^(?:subagent|task|task_runner|review|autoreview|judge|autojudge)$/, "Waiting for a helper"],
  [/^(?:session_search|conversation_search|memory)$/, "Looking into earlier chats"],
];

const PHASE_WORDS: Readonly<Record<string, string>> = {
  thinking: "Thinking",
  reasoning: "Thinking",
  streaming: "Writing",
  sending: "Waiting for the model",
  connecting: "Connecting to the model",
  retrying: "Trying again",
};

function doingWords(agent: SharedSwarmAgent): string {
  if (agent.activeToolIntent?.trim()) return firstLine(agent.activeToolIntent, 90);
  const tool = agent.activeToolName?.trim().toLowerCase().replace(/^functions\./, "");
  if (tool) return TOOL_WORDS.find(([names]) => names.test(tool))?.[1] ?? `Using ${tool}`;
  const phase = agent.livePhase?.trim();
  if (!phase) return "Working";
  // "ready", "running_tool" and the like are states of the engine, not words.
  return PHASE_WORDS[phase.toLowerCase()] ?? (/^[a-z]+(?:_[a-z]+)*$/.test(phase) ? "Working" : firstLine(phase, 90));
}

function countWords(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What the agent does right now, in words. `askedAtMs` is set while the agent
 * waits for an answer of the user.
 */
export function describeAgent(
  agent: SharedSwarmAgent,
  directory: AgentDirectory,
  askedAtMs?: number,
): AgentNow {
  const waitsFor = (agent.waitsFor ?? [])
    .map((id) => directory.find(id))
    .filter((other): other is SharedSwarmAgent => Boolean(other));
  const waiting: AgentNow | undefined =
    waitsFor.length > 0
      ? {
          tone: "waiting",
          text: `Waits for ${waitsFor.length > 2 ? countWords(waitsFor.length, "agent") : waitsFor.map(directory.title).join(" and ")}`,
        }
      : agent.waitReason
        ? { tone: "waiting", text: firstLine(agent.waitReason, 90) }
        : undefined;

  switch (agent.state) {
    case "not_started":
      return { tone: "bad", text: "Could not be started" };
    case "failed":
      return { tone: "bad", text: "Failed" };
    case "stopped":
      return { tone: "idle", text: "Stopped" };
    case "completed":
      return {
        tone: "done",
        text: agent.elapsedSecs ? `Done in ${durationWords(agent.elapsedSecs)}` : "Done",
      };
    default:
  }
  if (askedAtMs !== undefined) {
    return { tone: "you", text: "Waits for you", ...(askedAtMs > 0 ? { sinceMs: askedAtMs } : {}) };
  }
  if (isCoordinatorAgent(agent)) {
    if (agent.isInTurn) return { tone: "working", text: doingWords(agent), sinceMs: agent.startedAtMs };
    const others = directory.agents.filter((other) => other !== agent);
    const working = others.filter(isAgentWorking);
    if (working.length === 1) return { tone: "waiting", text: `Waits for ${directory.title(working[0]!)}` };
    if (working.length > 1) return { tone: "waiting", text: `Waits for ${countWords(working.length, "agent")}` };
    return others.some((other) => other.state === "completed")
      ? { tone: "done", text: "Done" }
      : { tone: "idle", text: "Ready" };
  }
  if (isAgentStuck(agent)) {
    return { tone: "bad", text: `No sign of life for ${durationWords(agent.stalledSecs!)}` };
  }
  if (agent.state === "running") {
    // A plan can say that the agent has to wait, while it already does something else.
    if (waiting && !agent.activeToolName && !agent.livePhase) return waiting;
    return { tone: "working", text: doingWords(agent), sinceMs: agent.startedAtMs };
  }
  if (agent.state === "blocked") return waiting ?? { tone: "waiting", text: "Cannot go on" };
  return waiting ?? { tone: "idle", text: "Ready for work" };
}

/** "11 s", "2 min", "1 h 5 min" */
export function durationWords(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest > 0 ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
}

/**
 * Tasks of the agent that are done. A single task says no more than the state of
 * the agent, and agents that have ended rarely ticked off the last one.
 */
export function agentProgress(
  agent: SharedSwarmAgent,
): { done: number; total: number } | undefined {
  const total = agent.todoLane.length || (agent.progress?.total ?? 0);
  if (total < 2) return undefined;
  const done = agent.todoLane.length
    ? agent.todoLane.filter((item) => item.status === "done").length
    : (agent.progress?.done ?? 0);
  const hasEnded = agent.state === "completed" || agent.state === "stopped";
  return hasEnded && done < total ? undefined : { done: Math.min(done, total), total };
}

export type SwarmMood = "you" | "working" | "paused" | "done" | "stopped";

export const MOOD_WORDS: Readonly<Record<SwarmMood, string>> = {
  you: "Needs you",
  working: "Working",
  paused: "Paused",
  done: "Done",
  stopped: "Stopped",
};

export function swarmMood(agents: readonly SharedSwarmAgent[], needsYou: number): SwarmMood {
  if (needsYou > 0) return "you";
  if (agents.some(isAgentWorking)) return "working";
  const team = agents.filter((agent) => !isCoordinatorAgent(agent));
  if (team.some((agent) => agent.state === "paused")) return "paused";
  if (team.some((agent) => agent.state === "completed")) return "done";
  return team.length > 0 && team.every((agent) => agent.state === "stopped") ? "stopped" : "done";
}

export interface TeamCounts {
  total: number;
  working: number;
  you: number;
  failed: number;
  notStarted: number;
  stopped: number;
  done: number;
}

/** "4 agents: 3 working, 1 needs you" */
export function teamWords(counts: TeamCounts): string {
  const { total } = counts;
  const parts: Array<[number, string]> = [
    [counts.working, "working"],
    [counts.you, counts.you === 1 ? "needs you" : "need you"],
    [counts.failed, "failed"],
    [counts.notStarted, "not started"],
    [counts.stopped, "stopped"],
    [counts.done, "done"],
  ];
  const known = parts.filter(([count]) => count > 0);
  const agents = countWords(total, "agent");
  if (known.length === 0) return agents;
  if (known.length === 1 && known[0]![0] === total) {
    return `${agents}, ${total > 1 ? "all " : ""}${known[0]![1]}`;
  }
  return `${agents}: ${known.map(([count, words]) => `${count} ${words}`).join(", ")}`;
}
