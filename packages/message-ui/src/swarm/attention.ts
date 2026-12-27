import { cleanReason, firstLine } from "./agent-text";
import { agentTitle, isAgentStuck, type AgentDirectory } from "./agents";
import type {
  SharedSwarmAgent,
  SharedSwarmConflict,
  SharedSwarmPermission,
  SharedSwarmPlanProposal,
} from "./types";

/** Something that waits for the user, or that the user should know. */
export type SwarmNeed =
  | {
      kind: "permission";
      id: string;
      /** The same question of several agents is one need. */
      asks: SharedSwarmPermission[];
      agents: SharedSwarmAgent[];
      sinceMs?: number;
    }
  | { kind: "question"; id: string; agent: SharedSwarmAgent; text: string }
  | { kind: "plan"; id: string; agent?: SharedSwarmAgent; proposal: SharedSwarmPlanProposal }
  | { kind: "stuck" | "failed" | "not_started"; id: string; agent: SharedSwarmAgent; reason?: string }
  | { kind: "conflict"; id: string; agents: SharedSwarmAgent[]; file: string };

/** An agent asks through the main chat, or in its own chat when that is open. */
function askingAgent(
  ask: SharedSwarmPermission,
  directory: AgentDirectory,
): SharedSwarmAgent | undefined {
  return directory.find(ask.agentName) ?? directory.find(ask.sessionId);
}

/** Since when each agent waits for an answer of the user, by the id of the agent. */
export function askedSince(
  permissions: readonly SharedSwarmPermission[],
  directory: AgentDirectory,
): ReadonlyMap<string, number> {
  const since = new Map<string, number>();
  for (const ask of permissions) {
    const agent = askingAgent(ask, directory);
    if (agent && !since.has(agent.id)) since.set(agent.id, ask.askedAtMs ?? 0);
  }
  for (const agent of directory.agents) {
    if (isWaitingForAnswer(agent) && !since.has(agent.id)) since.set(agent.id, 0);
  }
  return since;
}

function isWaitingForAnswer(agent: SharedSwarmAgent): boolean {
  return agent.attentionKind === "question" || agent.attentionKind === "stdin";
}

/** Someone else has taken over the task, or the agent itself got another try. */
function isReplaced(agent: SharedSwarmAgent, agents: readonly SharedSwarmAgent[]): boolean {
  const title = agentTitle(agent).toLowerCase();
  return agents.some(
    (other) =>
      other !== agent &&
      other.state !== "failed" &&
      other.state !== "not_started" &&
      agentTitle(other).toLowerCase() === title,
  );
}

export function findNeeds({
  directory,
  permissions = [],
  proposals = [],
  conflicts = [],
}: {
  directory: AgentDirectory;
  permissions?: readonly SharedSwarmPermission[];
  proposals?: readonly SharedSwarmPlanProposal[];
  conflicts?: readonly SharedSwarmConflict[];
}): SwarmNeed[] {
  const needs: SwarmNeed[] = [];
  const asking = new Set<string>();
  const sameQuestion = new Map<string, Extract<SwarmNeed, { kind: "permission" }>>();

  for (const ask of permissions) {
    const agent = askingAgent(ask, directory);
    if (agent?.hasLeft) continue;
    if (agent) asking.add(agent.id);
    const key = `${ask.toolName}|${ask.description}`;
    const known = sameQuestion.get(key);
    if (known && agent && !known.agents.includes(agent)) {
      known.asks.push(ask);
      known.agents.push(agent);
      continue;
    }
    const need: SwarmNeed = {
      kind: "permission",
      id: ask.requestId,
      asks: [ask],
      agents: agent ? [agent] : [],
      ...(ask.askedAtMs ? { sinceMs: ask.askedAtMs } : {}),
    };
    needs.push(need);
    sameQuestion.set(key, need);
  }
  for (const agent of directory.agents) {
    if (isWaitingForAnswer(agent) && !asking.has(agent.id)) {
      needs.push({
        kind: "question",
        id: `question:${agent.id}:${agent.pendingAttention ?? ""}`,
        agent,
        text: firstLine(agent.pendingAttention ?? ""),
      });
    }
  }
  for (const proposal of proposals) {
    if (proposal.status !== "pending") continue;
    needs.push({
      kind: "plan",
      id: `plan:${proposal.id}`,
      agent: directory.find(proposal.id) ?? directory.find(proposal.proposedBy),
      proposal,
    });
  }
  for (const agent of directory.agents) {
    const kind = isAgentStuck(agent)
      ? "stuck"
      : agent.state === "failed" || agent.state === "not_started"
        ? agent.state
        : null;
    // The engine also calls an agent silent while it waits for an answer.
    if (!kind || agent.hasLeft || asking.has(agent.id) || isReplaced(agent, directory.agents)) continue;
    const reason = kind === "stuck" ? "" : cleanReason(agent.note ?? "");
    needs.push({ kind, id: `${kind}:${agent.id}`, agent, ...(reason ? { reason } : {}) });
  }
  for (const conflict of conflicts) {
    const agents = conflict.agentIds
      .map((id) => directory.find(id))
      .filter((agent): agent is SharedSwarmAgent => Boolean(agent));
    if (agents.length > 1) {
      needs.push({ kind: "conflict", id: `conflict:${conflict.file}`, agents, file: conflict.file });
    }
  }
  return needs;
}

/** Four agents with the same question are four who wait, even though one answer is enough. */
export function countNeeds(needs: readonly SwarmNeed[]): number {
  return needs.reduce((sum, need) => sum + (need.kind === "permission" ? need.asks.length : 1), 0);
}

/** Things to know can be put aside. A question has to be answered. */
export function canPutAside(need: SwarmNeed): boolean {
  return need.kind !== "permission" && need.kind !== "question" && need.kind !== "plan";
}
