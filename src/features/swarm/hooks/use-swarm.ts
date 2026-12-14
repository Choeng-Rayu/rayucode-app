import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  mergeSwarmActivityIntoSharedState,
  type SharedSwarmCapabilities,
  type SharedSwarmState,
} from "@rayu-dev/rayucode-message-ui/swarm"
import { mergeSwarmActivityModels } from "@rayu-dev/rayucode-session-core/client"
import { toast } from "sonner"

import { capabilitiesQueryOptions } from "@/features/sessions"
import type { ActionResult } from "@/lib/action-result"
import { useAppStore } from "@/lib/app-store"

import { toSharedSwarmState } from "../adapter/desktop-swarm-adapter"
import {
  broadcastSwarmMessage,
  decideSwarmPlanProposal,
  prefetchSwarmState,
  renameSwarmLabel,
  resumeAllSwarmWorkers,
  salvageSwarmAgent,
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
  sharedSwarm: SharedSwarmState | undefined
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
  salvageAgent: (agentId: string) => Promise<ActionResult<SwarmState>>
  isTogglingAgent: boolean
  sendDm: (
    agentId: string,
    message: string
  ) => Promise<ActionResult<SwarmState>>
  isSendingDm: boolean
  broadcastPlan: (message: string) => Promise<ActionResult<SwarmState>>
  isBroadcasting: boolean
  togglePauseAll: () => Promise<ActionResult<SwarmState>>
  resumeAll: () => Promise<ActionResult<SwarmState>>
  isTogglingAll: boolean
  decidePlan: (
    proposalId: string,
    decision: "approve" | "reject"
  ) => Promise<ActionResult<SwarmState>>
  isDecidingPlan: boolean
  renameSwarm: (label: string) => Promise<ActionResult<SwarmState>>
}

export function useSwarm(): UseSwarmResult {
  const queryClient = useQueryClient()
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const swarmTab = useAppStore((s) => s.swarmTab)
  const effectiveSessionId = swarmTab.sessionId ?? activeSessionId

  const sessionSwarmSnapshot = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmSnapshotBySession[effectiveSessionId] ?? null)
      : null
  )
  const sessionPushMessages = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmPushMessagesBySession[effectiveSessionId] ?? EMPTY_PUSH)
      : EMPTY_PUSH
  )

  const [swarmSelection, setSwarmSelection] = React.useState<{
    tabSwarmId: string | undefined
    value: string | undefined
  }>({ tabSwarmId: swarmTab.swarmId, value: swarmTab.swarmId })
  const selectedSwarmId =
    swarmSelection.tabSwarmId === swarmTab.swarmId
      ? swarmSelection.value
      : swarmTab.swarmId
  const setSelectedSwarmId = React.useCallback(
    (next: string | undefined) => {
      setSwarmSelection({ tabSwarmId: swarmTab.swarmId, value: next })
    },
    [swarmTab.swarmId]
  )

  const [showLaunchpad, setShowLaunchpad] = React.useState(false)

  const [agentSelection, setAgentSelection] = React.useState<{
    tabFocusId: string | undefined
    value: string
  }>({
    tabFocusId: swarmTab.focusAgentId,
    value: swarmTab.focusAgentId || "worker-1",
  })
  const selectedAgentId =
    agentSelection.tabFocusId === swarmTab.focusAgentId
      ? agentSelection.value
      : swarmTab.focusAgentId || agentSelection.value
  const setSelectedAgentId = React.useCallback(
    (next: string) => {
      setAgentSelection({ tabFocusId: swarmTab.focusAgentId, value: next })
    },
    [swarmTab.focusAgentId]
  )

  const capabilitiesQuery = useQuery(
    capabilitiesQueryOptions(effectiveSessionId ?? undefined)
  )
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
      canSalvage: canMutate,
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
        ) || sessionSwarmSnapshot?.hasActiveWork
      )
      return hasActive ? 3_000 : false
    },
  })

  // Coalesced 150ms live push sync: when Rust emits swarm_status or swarm_message
  // over the daemon stream, refresh authoritative query state without flooding IPC.
  const liveEventVersion =
    (sessionSwarmSnapshot?.updatedAtMs ?? 0) + sessionPushMessages.length
  React.useEffect(() => {
    if (import.meta.env.MODE === "test") return
    if (liveEventVersion === 0) return
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({
        queryKey: swarmKeys.state(selectedSwarmId),
      })
    }, 150)
    return () => window.clearTimeout(timer)
  }, [liveEventVersion, queryClient, selectedSwarmId])

  const sharedSwarm = React.useMemo<SharedSwarmState | undefined>(() => {
    const base = query.data ? toSharedSwarmState(query.data) : null
    const combinedActivity =
      swarmTab.turnActivity && sessionSwarmSnapshot
        ? mergeSwarmActivityModels(swarmTab.turnActivity, sessionSwarmSnapshot)
        : (sessionSwarmSnapshot ?? swarmTab.turnActivity ?? null)
    const merged = mergeSwarmActivityIntoSharedState(
      base,
      combinedActivity,
      sessionPushMessages
    )
    return merged ?? base ?? undefined
  }, [
    query.data,
    sessionPushMessages,
    sessionSwarmSnapshot,
    swarmTab.turnActivity,
  ])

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

  const resolvedSelectedId = React.useMemo(() => {
    const agents = sharedSwarm?.agents ?? query.data?.agents ?? []
    const matched =
      agents.find((agent) => agent.id === selectedAgentId) ??
      agents.find((agent) => agent.sessionId === selectedAgentId) ??
      agents.find((agent) => agent.name === selectedAgentId) ??
      agents.find((agent) => agent.id === "worker-1") ??
      agents[0]
    return matched?.id ?? selectedAgentId
  }, [query.data?.agents, selectedAgentId, sharedSwarm?.agents])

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
          (a) =>
            a.name === variables.name.trim() || a.id === variables.name.trim()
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

  const salvageMutation = useMutation({
    mutationFn: (agentId: string) => salvageSwarmAgent(agentId, selectedSwarmId),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      toast("Salvaged stranded plan assignments back to queue")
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

  const resumeAllMutation = useMutation({
    mutationFn: () => resumeAllSwarmWorkers(selectedSwarmId),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      toast(`Woke idle workers in ${result.data.swarmId}`)
    },
  })

  const decidePlanMutation = useMutation({
    mutationFn: ({
      proposalId,
      decision,
    }: {
      proposalId: string
      decision: "approve" | "reject"
    }) => decideSwarmPlanProposal(proposalId, decision, selectedSwarmId),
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
        variables.decision === "approve"
          ? "Approved plan proposal"
          : "Rejected plan proposal"
      )
    },
  })

  const renameMutation = useMutation({
    mutationFn: (label: string) => renameSwarmLabel(label, selectedSwarmId),
    onSuccess: (result) => {
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(selectedSwarmId),
        result.data
      )
      toast(`Renamed swarm to "${result.data.title}"`)
    },
  })

  const prefetchSwarm = React.useCallback(() => {
    void prefetchSwarmState(queryClient, selectedSwarmId)
  }, [queryClient, selectedSwarmId])

  const selectSwarm = React.useCallback(
    (swarmId: string) => {
      setSelectedSwarmId(swarmId)
      setShowLaunchpad(false)
    },
    [setSelectedSwarmId]
  )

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

  const salvageAgent = React.useCallback(
    (agentId: string) => salvageMutation.mutateAsync(agentId),
    [salvageMutation]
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

  const resumeAll = React.useCallback(
    () => resumeAllMutation.mutateAsync(),
    [resumeAllMutation]
  )

  const decidePlan = React.useCallback(
    (proposalId: string, decision: "approve" | "reject") =>
      decidePlanMutation.mutateAsync({ proposalId, decision }),
    [decidePlanMutation]
  )

  const renameSwarm = React.useCallback(
    (label: string) => renameMutation.mutateAsync(label),
    [renameMutation]
  )

  const refetch = React.useCallback(() => {
    void query.refetch()
  }, [query])

  return {
    swarm: query.data,
    sharedSwarm,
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
    salvageAgent,
    isTogglingAgent:
      toggleAgentMutation.isPending || salvageMutation.isPending,
    sendDm,
    isSendingDm: sendDmMutation.isPending,
    broadcastPlan,
    isBroadcasting: broadcastMutation.isPending,
    togglePauseAll,
    resumeAll,
    isTogglingAll:
      toggleAllMutation.isPending || resumeAllMutation.isPending,
    decidePlan,
    isDecidingPlan: decidePlanMutation.isPending,
    renameSwarm,
  }
}

const EMPTY_PUSH: never[] = []
