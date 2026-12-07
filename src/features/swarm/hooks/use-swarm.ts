import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { SharedSwarmCapabilities } from "@rayu-dev/rayucode-message-ui/swarm"
import { toast } from "sonner"

import { capabilitiesQueryOptions } from "@/features/sessions"
import type { ActionResult } from "@/lib/action-result"
import { useAppStore } from "@/lib/app-store"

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
import type { SpawnWorkerInput, SwarmAgent, SwarmState } from "../types"

function areAllWorkersWakeable(agents: readonly SwarmAgent[]): boolean {
  const runningCount = agents.filter((a) => a.state === "running").length
  const wakeableCount = agents.filter((a) => {
    if (a.id === "coordinator" || a.state === "coordinating") return false
    return a.canResume !== undefined
      ? a.canResume
      : a.state === "paused" || a.state === "failed"
  }).length
  return runningCount === 0 && wakeableCount > 0
}

export interface UseSwarmResult {
  swarm: SwarmState | undefined
  selectedSwarmId: string | undefined
  selectSwarm: (swarmId: string) => void
  showLaunchpad: boolean
  setShowLaunchpad: (show: boolean) => void
  capabilities: SharedSwarmCapabilities
  isLoading: boolean
  isError: boolean
  error: Error | null
  refetch: () => void
  selectedAgentId: string
  selectedAgent: SwarmAgent | undefined
  selectAgent: (agentId: string) => void
  prefetchSwarm: () => void
  spawnWorker: (input: SpawnWorkerInput) => Promise<ActionResult<SwarmState>>
  isSpawning: boolean
  toggleAgentState: (agentId: string) => Promise<ActionResult<SwarmState>>
  stopAgent: (agentId: string) => Promise<ActionResult<SwarmState>>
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
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const [selectedSwarmId, setSelectedSwarmId] = React.useState<
    string | undefined
  >(undefined)
  const [showLaunchpad, setShowLaunchpad] = React.useState(false)
  const [selectedAgentId, setSelectedAgentId] = React.useState<string>("worker-1")

  const capabilitiesQuery = useQuery(capabilitiesQueryOptions(activeSessionId ?? undefined))
  const capabilities = React.useMemo<SharedSwarmCapabilities>(() => {
    const caps = capabilitiesQuery.data
    if (!caps) {
      return {}
    }
    const swarmFlag = caps.features.find(
      (f) => f.key === "swarm" || f.key === "features.swarm"
    )
    const hasSwarmCommand =
      caps.commands.length === 0 ||
      caps.commands.some((c) => c.name === "swarm")
    const canMutate = hasSwarmCommand && (swarmFlag ? swarmFlag.enabled : true)
    return {
      canSpawn: canMutate,
      canPauseAll: canMutate,
      canStopAgent: canMutate,
      canDm: canMutate,
      canBroadcast: canMutate,
      canDecidePlan: canMutate,
    }
  }, [capabilitiesQuery.data])

  const query = useQuery({
    ...swarmStateQueryOptions(selectedSwarmId),
    refetchInterval: (q) => {
      if (import.meta.env.MODE === "test") return false
      if (typeof document !== "undefined" && document.hidden) return false
      const data = q.state.data
      if (data?.available === false) return false
      const hasActive = Boolean(
        data?.agents?.some(
          (a) => a.state === "running" || a.state === "coordinating"
        )
      )
      return hasActive ? 3_000 : false
    },
  })

  const allWorkersWakeable = React.useMemo(
    () => areAllWorkersWakeable(query.data?.agents ?? []),
    [query.data?.agents]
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
      const nextSwarmId =
        result.data.swarmId && result.data.swarmId !== "idle"
          ? result.data.swarmId
          : selectedSwarmId
      if (nextSwarmId && nextSwarmId !== selectedSwarmId) {
        setSelectedSwarmId(nextSwarmId)
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(nextSwarmId),
        result.data
      )
      if (selectedSwarmId === nextSwarmId) {
        queryClient.setQueryData<SwarmState>(
          swarmKeys.state(selectedSwarmId),
          result.data
        )
      }
      const spawned =
        result.data.agents.find(
          (a) => a.name === variables.name.trim() || a.id === variables.name.trim()
        ) ?? result.data.agents[result.data.agents.length - 1]
      setSelectedAgentId(spawned?.id ?? variables.name.trim())
      setShowLaunchpad(false)
      const modelLabel =
        variables.model === "__inherit__" ? "Inherited" : variables.model
      toast(`Spawned ${variables.name.trim()} (${modelLabel})`)
    },
  })

  const toggleAgentMutation = useMutation({
    mutationFn: ({
      agentId,
      currentState,
      canResume,
    }: {
      agentId: string
      currentState?: SwarmAgent["state"]
      canResume?: boolean
    }) =>
      toggleSwarmAgentState(agentId, currentState, {
        swarmId: selectedSwarmId,
        canResume,
      }),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      const updated = result.data.agents.find((a) => a.id === variables.agentId)
      if (updated) {
        toast(
          updated.state === "stopped"
            ? `Stopped ${updated.name} cleanly`
            : `Woke ${updated.name}`
        )
      }
    },
  })

  const sendDmMutation = useMutation({
    mutationFn: ({ agentId, message }: { agentId: string; message: string }) =>
      sendSwarmAgentDm(agentId, message, selectedSwarmId),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      toast(`Sent steering DM to @${variables.agentId}`)
    },
  })

  const broadcastMutation = useMutation({
    mutationFn: (message: string) =>
      broadcastSwarmMessage(message, selectedSwarmId),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      toast(`Broadcasted update to all workers in ${result.data.swarmId}`)
    },
  })

  const toggleAllMutation = useMutation({
    mutationFn: ({
      agents,
      shouldStop,
      isMultiSwarm,
    }: {
      agents: SwarmAgent[]
      shouldStop: boolean
      isMultiSwarm: boolean
    }) =>
      toggleAllSwarmWorkers(agents, shouldStop, {
        swarmId: selectedSwarmId,
        isMultiSwarm,
      }),
    onSuccess: (result, variables) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      toast(
        variables.shouldStop
          ? `Stopped running workers in ${result.data.swarmId}`
          : `Woke idle workers in ${result.data.swarmId}`
      )
    },
  })

  const prefetchSwarm = React.useCallback(() => {
    void prefetchSwarmState(queryClient, selectedSwarmId)
  }, [queryClient, selectedSwarmId])

  const selectSwarm = React.useCallback((swarmId: string) => {
    setSelectedSwarmId(swarmId)
    setShowLaunchpad(false)
  }, [])

  const spawnWorker = React.useCallback(
    (input: SpawnWorkerInput) =>
      spawnMutation.mutateAsync({
        ...input,
        ...(selectedSwarmId && !input.swarmId && !showLaunchpad
          ? { swarmId: selectedSwarmId }
          : {}),
      }),
    [selectedSwarmId, showLaunchpad, spawnMutation]
  )

  const toggleAgentState = React.useCallback(
    (agentId: string) => {
      const target = query.data?.agents.find((a) => a.id === agentId)
      return toggleAgentMutation.mutateAsync({
        agentId,
        currentState: target?.state,
        canResume: target?.canResume,
      })
    },
    [query.data?.agents, toggleAgentMutation]
  )

  const stopAgent = React.useCallback(
    (agentId: string) => {
      const target = query.data?.agents.find((a) => a.id === agentId)
      return toggleAgentMutation.mutateAsync({
        agentId,
        currentState: target?.state,
        canResume: false,
      })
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
    const shouldStop = !allWorkersWakeable
    const isMultiSwarm = (query.data?.swarms?.length ?? 0) > 1
    return toggleAllMutation.mutateAsync({ agents, shouldStop, isMultiSwarm })
  }, [allWorkersWakeable, query.data, toggleAllMutation])

  const refetch = React.useCallback(() => {
    void query.refetch()
  }, [query])

  return {
    swarm: query.data,
    selectedSwarmId,
    selectSwarm,
    showLaunchpad,
    setShowLaunchpad,
    capabilities,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error instanceof Error ? query.error : null,
    refetch,
    selectedAgentId: resolvedSelectedId,
    selectedAgent,
    selectAgent: setSelectedAgentId,
    prefetchSwarm,
    spawnWorker,
    isSpawning: spawnMutation.isPending,
    toggleAgentState,
    stopAgent,
    isTogglingAgent: toggleAgentMutation.isPending,
    sendDm,
    isSendingDm: sendDmMutation.isPending,
    broadcastPlan,
    isBroadcasting: broadcastMutation.isPending,
    togglePauseAll,
    isTogglingAll: toggleAllMutation.isPending,
  }
}
