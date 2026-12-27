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
import {
  isWindowsAbsolutePath,
  normalizeWorkspacePathKey,
} from "@/lib/platform-paths"

import type { SwarmAgent, SwarmState } from "../types"

function isAbsolutePathLike(pathLike: string): boolean {
  return (
    pathLike.startsWith("/") ||
    pathLike.startsWith("~") ||
    isWindowsAbsolutePath(pathLike)
  )
}

export function toSharedSwarmAgent(
  agent: SwarmAgent,
  coordinatorWorkingDir?: string
): SharedSwarmAgent {
  const normalizedWorktree = normalizeWorkspacePathKey(agent.worktree)
  const normalizedCoord = normalizeWorkspacePathKey(coordinatorWorkingDir)
  const hasIsolatedWorktree =
    Boolean(agent.worktreePath) ||
    (isAbsolutePathLike((agent.worktree ?? "").trim()) &&
      (!normalizedCoord || normalizedWorktree !== normalizedCoord))
  return {
    ...agent,
    worktreePath:
      agent.worktreePath ?? (hasIsolatedWorktree ? agent.worktree : undefined),
    canResume:
      agent.canResume !== undefined
        ? agent.canResume
        : agent.state === "paused" || agent.state === "failed",
    isCoordinator:
      agent.isCoordinator ??
      (agent.id === "coordinator" || agent.state === "coordinating"),
  }
}

export function toSharedSwarmState(swarm: SwarmState): SharedSwarmState {
  const coordinatorDir =
    swarm.agents.find((a) => a.id === "coordinator" || a.state === "coordinating")
      ?.worktree ??
    useAppStore.getState().activeWorkspacePath ??
    undefined
  return { ...swarm, agents: swarm.agents.map((a) => toSharedSwarmAgent(a, coordinatorDir)) }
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
      { value: INHERIT_MODEL_VALUE, label: "Same model" },
    ]
    const seen = new Set<string>([INHERIT_MODEL_VALUE])
    for (const profile of agentsQuery.data?.profiles ?? []) {
      const value = `profile:${profile.name}`
      if (seen.has(value)) continue
      seen.add(value)
      options.push({
        value,
        label: `${profile.name} (${profile.model})`,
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
