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
import { ipcClient } from "@/lib/ipc-client"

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
  const swarmTabSessionId = useAppStore((s) => s.swarmTab.sessionId)
  const swarmTabSwarmId = useAppStore((s) => s.swarmTab.swarmId)
  const swarmTabFocusAgentId = useAppStore((s) => s.swarmTab.focusAgentId)
  const swarmTabFocusSeq = useAppStore((s) => s.swarmTab.focusSeq ?? 0)
  const swarmTabTurnActivity = useAppStore((s) => s.swarmTabTurnActivity)
  const swarmPushSeq = useAppStore((s) => s.swarmPushSeq)
  const effectiveSessionId = swarmTabSessionId ?? activeSessionId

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
  }>({ tabSwarmId: swarmTabSwarmId, value: swarmTabSwarmId })
  const selectedSwarmId =
    swarmSelection.tabSwarmId === swarmTabSwarmId
      ? swarmSelection.value
      : swarmTabSwarmId
  const setSelectedSwarmId = React.useCallback(
    (next: string | undefined) => {
      setSwarmSelection({ tabSwarmId: swarmTabSwarmId, value: next })
    },
    [swarmTabSwarmId]
  )

  const [showLaunchpad, setShowLaunchpad] = React.useState(false)

  const agentFocusKey = `${swarmTabFocusAgentId ?? ""}:${swarmTabFocusSeq}`
  const [agentSelection, setAgentSelection] = React.useState<{
    tabFocusKey: string
    value: string
  }>({
    tabFocusKey: agentFocusKey,
    value: swarmTabFocusAgentId || "worker-1",
  })
  const selectedAgentId =
    agentSelection.tabFocusKey === agentFocusKey
      ? agentSelection.value
      : swarmTabFocusAgentId || agentSelection.value
  const setSelectedAgentId = React.useCallback(
    (next: string) => {
      setAgentSelection({ tabFocusKey: agentFocusKey, value: next })
    },
    [agentFocusKey]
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
      return hasActive ? 4_000 : false
    },
  })

  // Coalesced 1s live push sync: ONLY daemon-pushed swarm_status / swarm_message
  // frames advance `swarmPushSeq` (never ChatStream's own polls), breaking the
  // circular triple-polling IPC storm while staying responsive to live events.
  React.useEffect(() => {
    if (import.meta.env.MODE === "test") return
    if (swarmPushSeq === 0) return
    const timer = window.setTimeout(() => {
      ipcClient.swarm.invalidateCache?.()
      void queryClient.invalidateQueries({
        queryKey: swarmKeys.state(selectedSwarmId),
      })
    }, 1_000)
    return () => window.clearTimeout(timer)
  }, [queryClient, selectedSwarmId, swarmPushSeq])

  const sharedSwarm = React.useMemo<SharedSwarmState | undefined>(() => {
    const base = query.data ? toSharedSwarmState(query.data) : null
    const combinedActivity =
      swarmTabTurnActivity && sessionSwarmSnapshot
        ? mergeSwarmActivityModels(swarmTabTurnActivity, sessionSwarmSnapshot)
        : (sessionSwarmSnapshot ?? swarmTabTurnActivity ?? null)
    // Never bleed Session A's turn activity onto a different swarm selected in the switcher.
    const isAuthoritativeBase = Boolean(
      base && base.swarmId && base.swarmId !== "idle"
    )
    const activityMatchesBaseSwarm =
      !isAuthoritativeBase ||
      (!combinedActivity?.swarmId &&
        (!selectedSwarmId ||
          !swarmTabSwarmId ||
          selectedSwarmId === swarmTabSwarmId)) ||
      combinedActivity?.swarmId === base?.swarmId
    if (!activityMatchesBaseSwarm) {
      return base ?? undefined
    }
    const merged = mergeSwarmActivityIntoSharedState(
      base,
      combinedActivity,
      sessionPushMessages
    )
    return merged ?? base ?? undefined
  }, [
    query.data,
    selectedSwarmId,
    sessionPushMessages,
    sessionSwarmSnapshot,
    swarmTabSwarmId,
    swarmTabTurnActivity,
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
      targetSwarmId,
    }: {
      agents: SwarmAgent[]
      shouldStop: boolean
      isMultiSwarm: boolean
      targetSwarmId?: string
    }) =>
      toggleAllSwarmWorkers(agents, shouldStop, {
        swarmId: targetSwarmId,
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

  const findControlAgent = React.useCallback(
    (agentId: string) =>
      query.data?.agents.find(
        (a) => a.id === agentId || a.sessionId === agentId || a.name === agentId
      ) ??
      sharedSwarm?.agents.find(
        (a) => a.id === agentId || a.sessionId === agentId || a.name === agentId
      ),
    [query.data?.agents, sharedSwarm?.agents]
  )

  const toggleAgentState = React.useCallback(
    (agentId: string) => {
      const target = findControlAgent(agentId)
      return toggleAgentMutation.mutateAsync({
        agentId: target?.sessionId || target?.id || agentId,
        currentState: target?.state,
        canResume: target?.canResume,
      })
    },
    [findControlAgent, toggleAgentMutation]
  )

  const stopAgent = React.useCallback(
    (agentId: string) => {
      const target = findControlAgent(agentId)
      return toggleAgentMutation.mutateAsync({
        agentId: target?.sessionId || target?.id || agentId,
        currentState: target?.state,
        canResume: false,
      })
    },
    [findControlAgent, toggleAgentMutation]
  )

  const salvageAgent = React.useCallback(
    (agentId: string) => {
      const target = findControlAgent(agentId)
      return salvageMutation.mutateAsync(
        target?.sessionId || target?.id || agentId
      )
    },
    [findControlAgent, salvageMutation]
  )

  const sendDm = React.useCallback(
    (agentId: string, message: string) => {
      const target = findControlAgent(agentId)
      return sendDmMutation.mutateAsync({
        agentId: target?.sessionId || target?.id || agentId,
        message,
      })
    },
    [findControlAgent, sendDmMutation]
  )

  const broadcastPlan = React.useCallback(
    (message: string) => broadcastMutation.mutateAsync(message),
    [broadcastMutation]
  )

  const togglePauseAll = React.useCallback(async () => {
    const agents = query.data?.agents ?? []
    const shouldStop = !allWorkersWakeable
    const isMultiSwarm = (query.data?.swarms?.length ?? 0) > 1
    const targetSwarmId =
      selectedSwarmId ??
      (isMultiSwarm && query.data?.swarmId && query.data.swarmId !== "idle"
        ? query.data.swarmId
        : undefined)
    return toggleAllMutation.mutateAsync({
      agents,
      shouldStop,
      isMultiSwarm,
      targetSwarmId,
    })
  }, [allWorkersWakeable, query.data, selectedSwarmId, toggleAllMutation])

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
    ipcClient.swarm.invalidateCache?.()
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
