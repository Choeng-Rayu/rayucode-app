import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import type { ActionResult } from "@/lib/action-result"

import {
  broadcastSwarmMessage,
  prefetchSwarmState,
  sendSwarmAgentDm,
  spawnSwarmWorker,
  swarmKeys,
  swarmStateQueryOptions,
  toggleAllSwarmWorkers,
  toggleSwarmAgentState,
} from "../api/swarm-api"
import type {
  SpawnWorkerInput,
  SwarmAgent,
  SwarmState,
  SwarmTelemetrySummary,
} from "../types"

function formatPlanVersion(planVersion: string): {
  planLabel: string
  planVersionShort: string
} {
  const match = planVersion.match(/v\d+/i)
  const short = match ? match[0].toLowerCase() : planVersion
  return {
    planLabel: `Shared Plan ${short}`,
    planVersionShort: short,
  }
}

export function computeSwarmTelemetry(
  swarm: SwarmState | undefined
): SwarmTelemetrySummary {
  const agents = swarm?.agents ?? []
  const worktrees = swarm?.worktrees ?? []
  const runningCount = agents.filter((a) => a.state === "running").length
  const completedCount = agents.filter((a) => a.state === "completed").length
  const rootCount = agents.filter(
    (a) => a.state === "coordinating" || a.id === "coordinator"
  ).length
  const stoppedCount = agents.filter((a) => a.state === "stopped").length
  const pausedCount = agents.filter((a) => a.state === "paused").length
  const { planLabel, planVersionShort } = formatPlanVersion(
    swarm?.planVersion ?? "plan v3"
  )

  return {
    totalAgents: agents.length,
    runningCount,
    completedCount,
    rootCount,
    stoppedCount,
    pausedCount,
    worktreeCount: worktrees.length,
    conflictCount: 0,
    allWorkersPaused: runningCount === 0 && stoppedCount + pausedCount > 0,
    planLabel,
    planVersionShort,
  }
}

export interface UseSwarmResult {
  swarm: SwarmState | undefined
  isLoading: boolean
  isError: boolean
  error: Error | null
  refetch: () => void
  telemetry: SwarmTelemetrySummary
  selectedAgentId: string
  selectedAgent: SwarmAgent | undefined
  selectAgent: (agentId: string) => void
  prefetchSwarm: () => void
  spawnWorker: (input: SpawnWorkerInput) => Promise<ActionResult<SwarmState>>
  isSpawning: boolean
  toggleAgentState: (agentId: string) => Promise<ActionResult<SwarmState>>
  isTogglingAgent: boolean
  sendDm: (
    agentId: string,
    message: string
  ) => Promise<ActionResult<SwarmState>>
  isSendingDm: boolean
  broadcastPlan: (message: string) => Promise<ActionResult<SwarmState>>
  isBroadcasting: boolean
  togglePauseAll: () => Promise<ActionResult<SwarmState>>
  isTogglingAll: boolean
}

export function useSwarm(): UseSwarmResult {
  const queryClient = useQueryClient()
  const [selectedAgentId, setSelectedAgentId] = React.useState<string>("worker-1")

  const query = useQuery({
    ...swarmStateQueryOptions(),
    refetchInterval: (q) => {
      if (import.meta.env.MODE === "test") return false
      if (q.state.data?.available === false) return false
      return 3_000
    },
  })

  const telemetry = React.useMemo(
    () => computeSwarmTelemetry(query.data),
    [query.data]
  )

  const selectedAgent = React.useMemo(() => {
    const agents = query.data?.agents ?? []
    if (agents.length === 0) return undefined
    return (
      agents.find((agent) => agent.id === selectedAgentId) ??
      agents.find((agent) => agent.name === selectedAgentId) ??
      agents.find((agent) => agent.id === "worker-1") ??
      agents[0]
    )
  }, [query.data, selectedAgentId])

  const resolvedSelectedId = selectedAgent?.id ?? selectedAgentId

  const spawnMutation = useMutation({
    mutationFn: (input: SpawnWorkerInput) => spawnSwarmWorker(input),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(swarmKeys.state(), result.data)
      const spawned =
        result.data.agents.find(
          (a) => a.name === variables.name.trim() || a.id === variables.name.trim()
        ) ?? result.data.agents[result.data.agents.length - 1]
      setSelectedAgentId(spawned?.id ?? variables.name.trim())
      const modelLabel =
        variables.model === "__inherit__" ? "Inherited" : variables.model
      toast(`Spawned ${variables.name.trim()} (${modelLabel})`)
    },
  })

  const toggleAgentMutation = useMutation({
    mutationFn: ({
      agentId,
      currentState,
    }: {
      agentId: string
      currentState?: SwarmAgent["state"]
    }) => toggleSwarmAgentState(agentId, currentState),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(swarmKeys.state(), result.data)
      const updated = result.data.agents.find((a) => a.id === variables.agentId)
      if (updated) {
        toast(
          updated.state === "stopped"
            ? `Stopped ${updated.name} cleanly`
            : `Resumed ${updated.name}`
        )
      }
    },
  })

  const sendDmMutation = useMutation({
    mutationFn: ({ agentId, message }: { agentId: string; message: string }) =>
      sendSwarmAgentDm(agentId, message),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(swarmKeys.state(), result.data)
      toast(`Sent steering DM to @${variables.agentId}`)
    },
  })

  const broadcastMutation = useMutation({
    mutationFn: (message: string) => broadcastSwarmMessage(message),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(swarmKeys.state(), result.data)
      toast(`Broadcasted update to all workers in ${result.data.swarmId}`)
    },
  })

  const toggleAllMutation = useMutation({
    mutationFn: ({
      agents,
      shouldStop,
    }: {
      agents: SwarmAgent[]
      shouldStop: boolean
    }) => toggleAllSwarmWorkers(agents, shouldStop),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(swarmKeys.state(), result.data)
      toast(
        variables.shouldStop
          ? `Stopped running workers in ${result.data.swarmId}`
          : `Resumed workers in ${result.data.swarmId}`
      )
    },
  })

  const prefetchSwarm = React.useCallback(() => {
    void prefetchSwarmState(queryClient)
  }, [queryClient])

  const spawnWorker = React.useCallback(
    (input: SpawnWorkerInput) => spawnMutation.mutateAsync(input),
    [spawnMutation]
  )

  const toggleAgentState = React.useCallback(
    (agentId: string) => {
      const currentState = query.data?.agents.find(
        (a) => a.id === agentId
      )?.state
      return toggleAgentMutation.mutateAsync({ agentId, currentState })
    },
    [query.data?.agents, toggleAgentMutation]
  )

  const sendDm = React.useCallback(
    (agentId: string, message: string) =>
      sendDmMutation.mutateAsync({ agentId, message }),
    [sendDmMutation]
  )

  const broadcastPlan = React.useCallback(
    (message: string) => broadcastMutation.mutateAsync(message),
    [broadcastMutation]
  )

  const togglePauseAll = React.useCallback(async () => {
    const agents = query.data?.agents ?? []
    const shouldStop = !telemetry.allWorkersPaused
    return toggleAllMutation.mutateAsync({ agents, shouldStop })
  }, [query.data, telemetry.allWorkersPaused, toggleAllMutation])

  const refetch = React.useCallback(() => {
    void query.refetch()
  }, [query])

  return {
    swarm: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error instanceof Error ? query.error : null,
    refetch,
    telemetry,
    selectedAgentId: resolvedSelectedId,
    selectedAgent,
    selectAgent: setSelectedAgentId,
    prefetchSwarm,
    spawnWorker,
    isSpawning: spawnMutation.isPending,
    toggleAgentState,
    isTogglingAgent: toggleAgentMutation.isPending,
    sendDm,
    isSendingDm: sendDmMutation.isPending,
    broadcastPlan,
    isBroadcasting: broadcastMutation.isPending,
    togglePauseAll,
    isTogglingAll: toggleAllMutation.isPending,
  }
}
