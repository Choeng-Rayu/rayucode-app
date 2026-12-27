import {
  normalizeRawSwarmSnapshot,
  type SwarmActivityModel,
} from "@rayu-dev/rayucode-session-core/client";

export type AgentEnding = "completed" | "failed" | "stopped";

interface BoardEvent {
  session_id?: string;
  timestamp_ms?: number;
  event?: { type?: string; action?: string; new_status?: string };
}

/**
 * A stopped agent leaves the moment it goes to rest, within a few milliseconds.
 * One that was done stays at least until the main agent has read its report.
 */
export const STOPPED_WITHIN_MS = 250;
const MAX_ENDINGS = 300;
const endings = new Map<string, AgentEnding>();

/**
 * Remembers how agents ended that have left the team. The engine takes an agent
 * out when it is stopped, and says so only on its board, which soon forgets it.
 */
export function noteEndings(rawBoard: readonly unknown[]): void {
  const latest = new Map<string, { status: string; atMs: number }>();
  for (const raw of rawBoard as ReadonlyArray<BoardEvent | null>) {
    const { session_id: id, timestamp_ms: atMs = 0, event } = raw ?? {};
    if (!id) continue;
    if (event?.type === "status_change") {
      latest.set(id, { status: event.new_status ?? "", atMs });
    } else if (event?.type === "member_change" && event.action !== "left") {
      endings.delete(id);
    } else if (event?.type === "member_change" && !endings.has(id)) {
      const before = latest.get(id);
      const wasAtWork = before && (before.status === "running" || atMs - before.atMs < STOPPED_WITHIN_MS);
      const hasFailed = before?.status === "failed" || before?.status === "crashed";
      endings.set(id, hasFailed ? "failed" : wasAtWork ? "stopped" : "completed");
    }
  }
  while (endings.size > MAX_ENDINGS) endings.delete(endings.keys().next().value!);
}

/** How the agent of a chat ended, if it is not in its team any more. */
export function endingOf(sessionId: string | undefined): AgentEnding | undefined {
  return sessionId ? endings.get(sessionId) : undefined;
}

/** All agents that have left their team, as far as it is known. Nobody waits for an answer to them. */
export function endedAgents(): Array<{ sessionId: string; status: AgentEnding }> {
  return [...endings].map(([sessionId, status]) => ({ sessionId, status }));
}

/** `/swarm status` as the chat needs it: who is in the team, and how those ended that have left. */
export function readSwarmSnapshot(
  raw: Record<string, unknown>,
  rootSessionId?: string | null,
): SwarmActivityModel | null {
  if (Array.isArray(raw.board)) noteEndings(raw.board);
  return normalizeRawSwarmSnapshot(raw, rootSessionId);
}
