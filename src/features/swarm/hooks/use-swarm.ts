import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  mergeSwarmActivityIntoSharedState,
  swarmTitle,
  type SharedSwarmCapabilities,
  type SharedSwarmState,
  type SharedSwarmSummary,
} from "@rayu-dev/rayucode-message-ui/swarm"
import {
  mergeSwarmActivityModels,
  type SwarmActivityModel,
} from "@rayu-dev/rayucode-session-core/client"

import { useLiveTraceStore } from "@/features/execution-trace"
import {
  capabilitiesQueryOptions,
  sessionsQueryOptions,
} from "@/features/sessions"
import type { ActionResult } from "@/lib/action-result"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"

import { toSharedSwarmState } from "../adapter/desktop-swarm-adapter"
import {
  broadcastSwarmMessage,
  decideSwarmPlanProposal,
  renameSwarmLabel,
  resumeAllSwarmWorkers,
  salvageSwarmAgent,
  sendSwarmAgentDm,
  spawnSwarmWorker,
  stopAllSwarmWorkers,
  swarmKeys,
  swarmStateQueryOptions,
  toggleSwarmAgentState,
} from "../api/swarm-api"
import type { SpawnWorkerInput, SwarmAgent, SwarmState } from "../types"

type SwarmAction = Promise<ActionResult<SwarmState>>
type Activity = SwarmActivityModel | null | undefined

function joinActivity(known: Activity, latest: Activity): SwarmActivityModel | null {
  return known && latest
    ? mergeSwarmActivityModels(known, latest)
    : (latest ?? known ?? null)
}

export interface UseSwarmResult {
  sharedSwarm: SharedSwarmState | undefined
  /** All swarms of the engine, for the menu. */
  swarms: SharedSwarmSummary[]
  selectSwarm: (swarmId: string) => void
  showLaunchpad: boolean
  setShowLaunchpad: (show: boolean) => void
  capabilities: SharedSwarmCapabilities
  isLoading: boolean
  isError: boolean
  error: Error | null
  refetch: () => void
  spawnWorker: (input: SpawnWorkerInput) => SwarmAction
  isSpawning: boolean
  resumeAgent: (agentId: string) => SwarmAction
  stopAgent: (agentId: string) => SwarmAction
  salvageAgent: (agentId: string) => SwarmAction
  sendDm: (agentId: string, message: string) => SwarmAction
  broadcastPlan: (message: string) => SwarmAction
  stopAll: () => SwarmAction
  resumeAll: () => SwarmAction
  decidePlan: (proposalId: string, decision: "approve" | "reject") => SwarmAction
  renameSwarm: (label: string) => SwarmAction
}

export function useSwarm(): UseSwarmResult {
  const queryClient = useQueryClient()
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const swarmTabSessionId = useAppStore((s) => s.swarmTab.sessionId)
  const swarmTabSwarmId = useAppStore((s) => s.swarmTab.swarmId)
  const swarmTabTurnActivity = useAppStore((s) => s.swarmTabTurnActivity)
  const swarmPushSeq = useAppStore((s) => s.swarmPushSeq)
  const effectiveSessionId = swarmTabSessionId ?? activeSessionId

  const sessionSwarmSnapshot = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmSnapshotBySession[effectiveSessionId] ?? null)
      : null
  )
  // The turn of the chat goes on while this view has taken its place.
  const liveTurnActivity = useLiveTraceStore((s) =>
    effectiveSessionId
      ? s.liveTurnsBySession[effectiveSessionId]?.swarmActivity
      : undefined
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
          (a) => a.state === "running" || a.state === "blocked" || a.isInTurn
        ) || sessionSwarmSnapshot?.hasActiveWork
      )
      return hasActive ? 4_000 : false
    },
  })

  // Pushes of the engine come up to ten times a second. They say what each agent
  // does, but not what is new in the plan or on the board: ask for that, at most
  // every two seconds and only while somebody can see it.
  const refetchTimerRef = React.useRef<number | null>(null)
  React.useEffect(() => {
    if (import.meta.env.MODE === "test" || swarmPushSeq === 0) return
    refetchTimerRef.current ??= window.setTimeout(() => {
      refetchTimerRef.current = null
      if (document.hidden) return
      ipcClient.swarm.invalidateCache?.()
      void queryClient.invalidateQueries({ queryKey: swarmKeys.all })
    }, 2_000)
  }, [queryClient, swarmPushSeq])
  React.useEffect(
    () => () => {
      if (refetchTimerRef.current !== null) {
        window.clearTimeout(refetchTimerRef.current)
        refetchTimerRef.current = null
      }
    },
    []
  )

  const sessionsQuery = useQuery(sessionsQueryOptions())
  const titleOf = React.useCallback(
    (sessionId: string | undefined) =>
      sessionsQuery.data?.find((session) => session.id === sessionId)?.title,
    [sessionsQuery.data]
  )

  const sharedSwarm = React.useMemo<SharedSwarmState | undefined>(() => {
    const base = query.data ? toSharedSwarmState(query.data) : null
    const combinedActivity = joinActivity(
      joinActivity(swarmTabTurnActivity, liveTurnActivity),
      sessionSwarmSnapshot
    )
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
      sessionPushMessages,
      sessionSwarmSnapshot
    )
    return merged ?? base ?? undefined
  }, [
    liveTurnActivity,
    query.data,
    selectedSwarmId,
    sessionPushMessages,
    sessionSwarmSnapshot,
    swarmTabSwarmId,
    swarmTabTurnActivity,
  ])

  const namedSwarm = React.useMemo(() => {
    if (!sharedSwarm) return undefined
    const main = sharedSwarm.agents.find((agent) => agent.isCoordinator)
    return {
      ...sharedSwarm,
      title: swarmTitle(sharedSwarm.title, titleOf(main?.sessionId)),
    }
  }, [sharedSwarm, titleOf])
  const swarms = React.useMemo(
    () =>
      (query.data?.swarms ?? []).map((item) => ({
        ...item,
        title: swarmTitle(item.title, titleOf(item.mainSessionId)),
      })),
    [query.data?.swarms, titleOf]
  )

  const spawnMutation = useMutation({
    mutationFn: (input: SpawnWorkerInput) => spawnSwarmWorker(input),
    onSuccess: (result) => {
      if (!result.ok) return
      const nextSwarmId =
        result.data.swarmId && result.data.swarmId !== "idle"
          ? result.data.swarmId
          : selectedSwarmId
      setSelectedSwarmId(nextSwarmId)
      queryClient.setQueryData<SwarmState>(
        swarmKeys.state(nextSwarmId),
        result.data
      )
      setShowLaunchpad(false)
    },
  })

  /** Runs an action and shows the state that the engine answers with. */
  const act = React.useCallback(
    async (action: SwarmAction): SwarmAction => {
      const result = await action
      if (result.ok) {
        queryClient.setQueryData<SwarmState>(
          swarmKeys.state(selectedSwarmId),
          result.data
        )
      }
      return result
    },
    [queryClient, selectedSwarmId]
  )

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

  const findAgent = React.useCallback(
    (agentId: string) => {
      const isMatch = (agent: SwarmAgent) =>
        agent.id === agentId ||
        agent.sessionId === agentId ||
        agent.name === agentId
      return (
        query.data?.agents.find(isMatch) ?? sharedSwarm?.agents.find(isMatch)
      )
    },
    [query.data?.agents, sharedSwarm?.agents]
  )
  const controlId = React.useCallback(
    (agentId: string) => {
      const target = findAgent(agentId)
      return target?.sessionId || target?.id || agentId
    },
    [findAgent]
  )
  const setAgentState = React.useCallback(
    (agentId: string, canResume: boolean) =>
      act(
        toggleSwarmAgentState(controlId(agentId), findAgent(agentId)?.state, {
          swarmId: selectedSwarmId,
          canResume,
        })
      ),
    [act, controlId, findAgent, selectedSwarmId]
  )
  const resumeAgent = React.useCallback(
    (agentId: string) => setAgentState(agentId, true),
    [setAgentState]
  )
  const stopAgent = React.useCallback(
    (agentId: string) => setAgentState(agentId, false),
    [setAgentState]
  )
  const salvageAgent = React.useCallback(
    (agentId: string) =>
      act(salvageSwarmAgent(controlId(agentId), selectedSwarmId)),
    [act, controlId, selectedSwarmId]
  )
  const sendDm = React.useCallback(
    (agentId: string, message: string) =>
      act(sendSwarmAgentDm(controlId(agentId), message, selectedSwarmId)),
    [act, controlId, selectedSwarmId]
  )
  const broadcastPlan = React.useCallback(
    (message: string) => act(broadcastSwarmMessage(message, selectedSwarmId)),
    [act, selectedSwarmId]
  )
  const stopAll = React.useCallback(() => {
    const isMultiSwarm = (query.data?.swarms?.length ?? 0) > 1
    const swarmId =
      selectedSwarmId ??
      (isMultiSwarm && query.data?.swarmId !== "idle"
        ? query.data?.swarmId
        : undefined)
    return act(
      stopAllSwarmWorkers(query.data?.agents ?? [], { swarmId, isMultiSwarm })
    )
  }, [act, query.data, selectedSwarmId])
  const resumeAll = React.useCallback(
    () => act(resumeAllSwarmWorkers(selectedSwarmId)),
    [act, selectedSwarmId]
  )
  const decidePlan = React.useCallback(
    (proposalId: string, decision: "approve" | "reject") =>
      act(decideSwarmPlanProposal(proposalId, decision, selectedSwarmId)),
    [act, selectedSwarmId]
  )
  const renameSwarm = React.useCallback(
    (label: string) => act(renameSwarmLabel(label, selectedSwarmId)),
    [act, selectedSwarmId]
  )

  const refetch = React.useCallback(() => {
    ipcClient.swarm.invalidateCache?.()
    void query.refetch()
  }, [query])

  return {
    sharedSwarm: namedSwarm,
    swarms,
    selectSwarm,
    showLaunchpad,
    setShowLaunchpad,
    capabilities,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error instanceof Error ? query.error : null,
    refetch,
    spawnWorker,
    isSpawning: spawnMutation.isPending,
    resumeAgent,
    stopAgent,
    salvageAgent,
    sendDm,
    broadcastPlan,
    stopAll,
    resumeAll,
    decidePlan,
    renameSwarm,
  }
}

const EMPTY_PUSH: never[] = []
