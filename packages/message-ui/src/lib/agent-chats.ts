/** What a chat list entry says about the agent that had the chat, if any. */
export interface AgentChatLike {
  id: string;
  /** The chat that started this one for an agent. Your own chats have none. */
  parentSessionId?: string;
  /** How the agent is doing, or how it ended. */
  agentStatus?: string;
  updatedAtMs?: number;
}

export interface GroupedChats<T> {
  /** Chats with a row of their own, in the order they came in. */
  chats: T[];
  /** The agents of a chat by the id of that chat, most recent first. */
  agentsOf: ReadonlyMap<string, readonly T[]>;
}

/** Agents shown under a chat before "Show more". */
export const AGENTS_SHOWN = 8;

/**
 * Takes the chats of agents out of a list and puts them under the chat that
 * started them. Agents that an agent started belong to the same chat.
 *
 * An agent whose chat is not in the list is left out: the chat is archived,
 * deleted or old. A search still finds the agent.
 *
 * `hasOwnRow` keeps an agent among the chats, for example because it is pinned.
 */
export function groupAgentChats<T extends AgentChatLike>(
  sessions: readonly T[],
  hasOwnRow: (session: T) => boolean = () => false,
): GroupedChats<T> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const isChat = (session: T) =>
    !session.parentSessionId || hasOwnRow(session);

  const chatOf = (agent: T): T | undefined => {
    const passed = new Set<string>();
    let above: T | undefined = agent;
    while (above && !isChat(above)) {
      if (passed.has(above.id)) return undefined;
      passed.add(above.id);
      above = byId.get(above.parentSessionId ?? "");
    }
    return above;
  };

  const chats: T[] = [];
  const agentsOf = new Map<string, T[]>();
  for (const session of sessions) {
    if (isChat(session)) {
      chats.push(session);
      continue;
    }
    const chat = chatOf(session);
    if (!chat) continue;
    const agents = agentsOf.get(chat.id);
    if (agents) agents.push(session);
    else agentsOf.set(chat.id, [session]);
  }
  for (const agents of agentsOf.values()) {
    agents.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
  }
  return { chats, agentsOf };
}

/**
 * Agents with the same task have their name behind it: "Write the page · snail".
 * It is the part that tells them apart, so it must not be cut off.
 */
export function splitAgentTitle(title: string): { task: string; name?: string } {
  const parts = /^(.+) · ([a-z]+)$/.exec(title);
  return parts ? { task: parts[1]!, name: parts[2]! } : { task: title };
}

/** Whether the agent ended without finishing its work. */
export function agentFailed(session: AgentChatLike): boolean {
  return /^(failed|error|crashed)/i.test(session.agentStatus ?? "");
}

export function subagentCount(count: number): string {
  return count === 1 ? "1 subagent" : `${count} subagents`;
}
