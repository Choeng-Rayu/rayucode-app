import { queryOptions, type QueryClient } from "@tanstack/react-query"

import { err, ok, type ActionResult } from "@/lib/action-result"
import { ipcClient } from "@/lib/ipc-client"

import {
  sendDmInputSchema,
  spawnWorkerInputSchema,
  swarmStateSchema,
  toggleAgentStateInputSchema,
} from "../schemas"
import type { SpawnWorkerInput, SwarmAgent, SwarmState } from "../types"

export const swarmKeys = {
  all: ["swarm"] as const,
  state: (swarmId?: string) =>
    swarmId
      ? ([...swarmKeys.all, "state", swarmId] as const)
      : ([...swarmKeys.all, "state"] as const),
}

export function swarmStateQueryOptions(swarmId?: string) {
  return queryOptions({
    queryKey: swarmKeys.state(swarmId),
    queryFn: async (): Promise<SwarmState> => {
      const raw = await ipcClient.swarm.getState(swarmId)
      return swarmStateSchema.parse(raw)
    },
    staleTime: 15_000,
    gcTime: 60_000,
  })
}

export function prefetchSwarmState(
  client: QueryClient,
  swarmId?: string
): Promise<void> {
  return client.prefetchQuery(swarmStateQueryOptions(swarmId))
}

function extractFieldErrors(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>
): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  for (const issue of issues) {
    const key = String(issue.path[0] ?? "form")
    map[key] = [...(map[key] ?? []), issue.message]
  }
  return map
}

export async function spawnSwarmWorker(
  input: SpawnWorkerInput
): Promise<ActionResult<SwarmState>> {
  const parsed = spawnWorkerInputSchema.safeParse(input)
  if (!parsed.success) {
    const fieldErrors = extractFieldErrors(parsed.error.issues)
    const firstMessage =
      parsed.error.issues[0]?.message ?? "Invalid worker configuration"
    return err(firstMessage, fieldErrors)
  }

  try {
    const raw = await ipcClient.swarm.spawnWorker({
      name: parsed.data.name,
      role: parsed.data.role,
      model: parsed.data.model,
      worktree: parsed.data.worktree,
      task: parsed.data.task,
      ...(parsed.data.effort ? { effort: parsed.data.effort } : {}),
      ...(parsed.data.swarmId ? { swarmId: parsed.data.swarmId } : {}),
    })
    const validated = swarmStateSchema.parse(raw)
    return ok(validated)
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to spawn swarm worker"
    )
  }
}

export async function toggleSwarmAgentState(
  agentId: string,
  currentState?: SwarmAgent["state"],
  options?: { swarmId?: string; canResume?: boolean }
): Promise<ActionResult<SwarmState>> {
  const parsed = toggleAgentStateInputSchema.safeParse({ agentId })
  if (!parsed.success) {
    return err("Agent ID is required to toggle lifecycle state")
  }

  try {
    const cleanOptions =
      options &&
      (options.swarmId !== undefined || options.canResume !== undefined)
        ? {
            ...(options.swarmId !== undefined
              ? { swarmId: options.swarmId }
              : {}),
            ...(options.canResume !== undefined
              ? { canResume: options.canResume }
              : {}),
          }
        : undefined
    const raw = cleanOptions
      ? await ipcClient.swarm.toggleAgentState(
          parsed.data.agentId,
          currentState,
          cleanOptions
        )
      : await ipcClient.swarm.toggleAgentState(
          parsed.data.agentId,
          currentState
        )
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to update agent state"
    )
  }
}

export async function sendSwarmAgentDm(
  agentId: string,
  message: string,
  swarmId?: string
): Promise<ActionResult<SwarmState>> {
  const parsed = sendDmInputSchema.safeParse({ agentId, message })
  if (!parsed.success) {
    const fieldErrors = extractFieldErrors(parsed.error.issues)
    const firstMessage =
      parsed.error.issues[0]?.message ?? "Steering message cannot be empty"
    return err(firstMessage, fieldErrors)
  }

  try {
    const raw = await ipcClient.swarm.sendDm({
      agentId: parsed.data.agentId,
      message: parsed.data.message,
      ...(swarmId ? { swarmId } : {}),
    })
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to send steering DM"
    )
  }
}

export async function broadcastSwarmMessage(
  message: string,
  swarmId?: string
): Promise<ActionResult<SwarmState>> {
  const trimmed = message.trim()
  if (!trimmed) {
    return err("Broadcast message cannot be empty")
  }
  try {
    const raw = swarmId
      ? await ipcClient.swarm.broadcast(trimmed, swarmId)
      : await ipcClient.swarm.broadcast(trimmed)
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to broadcast message"
    )
  }
}

export async function toggleAllSwarmWorkers(
  agents: SwarmAgent[],
  shouldStop: boolean,
  options?: { swarmId?: string; isMultiSwarm?: boolean }
): Promise<ActionResult<SwarmState>> {
  const swarmId = options?.swarmId
  const targets = agents.filter((agent) => {
    if (agent.id === "coordinator" || agent.state === "coordinating") {
      return false
    }
    if (shouldStop) {
      return agent.state === "running"
    }
    const isWakeable =
      agent.canResume !== undefined
        ? agent.canResume
        : agent.state === "paused" || agent.state === "failed"
    return isWakeable
  })

  if (targets.length === 0) {
    try {
      const current = await ipcClient.swarm.getState(swarmId)
      return ok(swarmStateSchema.parse(current))
    } catch (error) {
      return err(
        error instanceof Error ? error.message : "Failed to read swarm state"
      )
    }
  }

  try {
    // Rust `/swarm stop [--swarm <id>] all` natively supports multi-swarm scoping,
    // but never send an unscoped `stop all` in multi-swarm mode without a target swarmId.
    if (
      shouldStop &&
      (!options?.isMultiSwarm || Boolean(swarmId)) &&
      typeof ipcClient.swarm.stopAll === "function"
    ) {
      const stopped = swarmId
        ? await ipcClient.swarm.stopAll(swarmId)
        : await ipcClient.swarm.stopAll()
      return ok(swarmStateSchema.parse(stopped))
    }
    let latest: SwarmState | null = null
    for (const target of targets) {
      latest = await ipcClient.swarm.toggleAgentState(
        target.id,
        target.state,
        {
          swarmId,
          canResume: shouldStop ? false : true,
        }
      )
    }
    if (!latest) {
      latest = await ipcClient.swarm.getState(swarmId)
    }
    return ok(swarmStateSchema.parse(latest))
  } catch (error) {
    return err(
      error instanceof Error
        ? error.message
        : shouldStop
          ? "Failed to stop running workers"
          : "Failed to resume stopped workers"
    )
  }
}

export async function salvageSwarmAgent(
  agentId: string,
  swarmId?: string
): Promise<ActionResult<SwarmState>> {
  const parsed = toggleAgentStateInputSchema.safeParse({ agentId })
  if (!parsed.success) {
    return err("Agent ID is required to salvage tasks")
  }
  try {
    const raw = await ipcClient.swarm.salvage(parsed.data.agentId, swarmId)
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to salvage agent tasks"
    )
  }
}

export async function decideSwarmPlanProposal(
  proposalId: string,
  decision: "approve" | "reject",
  swarmId?: string
): Promise<ActionResult<SwarmState>> {
  const trimmed = proposalId.trim()
  if (!trimmed) {
    return err("Proposal ID is required")
  }
  try {
    const raw = await ipcClient.swarm.decidePlan(trimmed, decision, swarmId)
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to decide plan proposal"
    )
  }
}

export async function renameSwarmLabel(
  label: string,
  swarmId?: string
): Promise<ActionResult<SwarmState>> {
  const trimmed = label.trim()
  if (!trimmed) {
    return err("Swarm label cannot be empty")
  }
  try {
    const raw = await ipcClient.swarm.renameLabel(trimmed, swarmId)
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to rename swarm"
    )
  }
}

export async function resumeAllSwarmWorkers(
  swarmId?: string
): Promise<ActionResult<SwarmState>> {
  try {
    const raw = await ipcClient.swarm.resumeAll(swarmId)
    return ok(swarmStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to resume swarm workers"
    )
  }
}

export async function openWorktreeInVSCode(
  worktreePath: string
): Promise<ActionResult<{ ok: boolean }>> {
  try {
    const res = await ipcClient.native.openInVSCode(worktreePath)
    if (!res.ok) {
      return err(res.error || "Failed to open worktree in VS Code")
    }
    return ok(res)
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to open in VS Code"
    )
  }
}
