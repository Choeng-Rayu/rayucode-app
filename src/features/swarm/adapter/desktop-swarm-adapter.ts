import * as React from "react"
import {
  INHERIT_MODEL_VALUE,
  type SharedSwarmActionResult,
  type SharedSwarmAgent,
  type SharedSwarmModelOption,
  type SharedSwarmState,
} from "@rayu-dev/rayucode-message-ui/swarm"

import { useAgentsState } from "@/features/agents"
import { useModelCatalog } from "@/features/sessions"
import type { ActionResult } from "@/lib/action-result"
import { useAppStore } from "@/lib/app-store"

import type { SwarmAgent, SwarmState } from "../types"

export function toSharedSwarmAgent(agent: SwarmAgent): SharedSwarmAgent {
  const hasIsolatedWorktree =
    Boolean(agent.worktree) &&
    agent.worktree !== "local checkout" &&
    agent.worktree !== "root"
  return {
    id: agent.id,
    name: agent.name,
    role: agent.role,
    worktree: agent.worktree,
    worktreePath: hasIsolatedWorktree ? agent.worktree : undefined,
    state: agent.state,
    task: agent.task,
    model: agent.model,
    laneProgressLabel: agent.laneProgressLabel,
    duration: agent.duration,
    reportsTo: agent.reportsTo,
    todoLane: agent.todoLane,
    commands: agent.commands,
    readFiles: agent.readFiles,
    note: agent.note,
    isCoordinator: agent.id === "coordinator" || agent.state === "coordinating",
  }
}

export function toSharedSwarmState(swarm: SwarmState): SharedSwarmState {
  return {
    swarmId: swarm.swarmId,
    title: swarm.title,
    planVersion: swarm.planVersion,
    credits: swarm.credits,
    kvCachePct: swarm.kvCachePct,
    agents: swarm.agents.map(toSharedSwarmAgent),
    messages: swarm.messages,
    planScopes: swarm.planScopes,
    worktrees: swarm.worktrees,
    conflictCount: 0,
    available: swarm.available,
    unavailableReason: swarm.unavailableReason,
  }
}

export function toSharedActionResult(
  result: ActionResult<SwarmState>
): SharedSwarmActionResult {
  if (result.ok) {
    return {
      ok: true,
      swarmId: result.data.swarmId,
    }
  }
  return {
    ok: false,
    error: result.error,
    fieldErrors: result.fieldErrors,
  }
}

export function useDesktopSwarmModelOptions(): SharedSwarmModelOption[] {
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const { models: liveModels } = useModelCatalog()
  const agentsQuery = useAgentsState(activeSessionId)

  return React.useMemo(() => {
    const options: SharedSwarmModelOption[] = [
      { value: INHERIT_MODEL_VALUE, label: "Inherit coordinator" },
    ]
    const seen = new Set<string>([INHERIT_MODEL_VALUE])
    for (const profile of agentsQuery.data?.profiles ?? []) {
      const value = `profile:${profile.name}`
      if (seen.has(value)) continue
      seen.add(value)
      options.push({
        value,
        label: `Persona: ${profile.name} (${profile.model})`,
      })
    }
    for (const item of liveModels) {
      if (!item.id || seen.has(item.id)) continue
      seen.add(item.id)
      options.push({
        value: item.id,
        label: item.label || item.id,
      })
    }
    return options
  }, [agentsQuery.data?.profiles, liveModels])
}
