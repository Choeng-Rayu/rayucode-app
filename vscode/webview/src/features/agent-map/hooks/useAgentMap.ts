import * as React from "react";
import type {
  BackgroundProcessView,
  SwarmAgentView,
  SwarmStatusView,
} from "@shared/vscodeProtocol";

import { useAppStore } from "@/lib/app-store";

const ACTIVE_AGENT_STATUSES = new Set(["spawned", "running", "blocked"]);

/** Agents that work for this session, without the session's own main agent. */
export function agentsForSession(
  swarm: SwarmStatusView | null,
  sessionId: string | null,
): SwarmAgentView[] {
  if (!swarm || !sessionId) return [];
  // The store holds one swarm at a time, which can belong to another session.
  const belongs = swarm.agents.some(
    (agent) =>
      agent.sessionId === sessionId || agent.reportBackToSessionId === sessionId,
  );
  if (!belongs) return [];
  return swarm.agents.filter((agent) => agent.sessionId !== sessionId);
}

/** What is working for the open session right now. */
export function useAgentMap(): {
  agents: SwarmAgentView[];
  tasks: BackgroundProcessView[];
  activeCount: number;
} {
  const sessionId = useAppStore((s) => s.activeSessionId);
  const swarm = useAppStore((s) => s.activeSwarm);
  const backgroundTasks = useAppStore((s) => s.backgroundTasks);

  return React.useMemo(() => {
    const agents = agentsForSession(swarm, sessionId).filter((agent) =>
      ACTIVE_AGENT_STATUSES.has(agent.status),
    );
    const tasks = sessionId
      ? backgroundTasks
          .filter(
            (task) =>
              task.sessionId === sessionId &&
              (task.status === "running" || task.status === "stalled"),
          )
          .sort((a, b) => a.startedAtMs - b.startedAtMs)
      : [];
    return { agents, tasks, activeCount: agents.length + tasks.length };
  }, [backgroundTasks, sessionId, swarm]);
}
