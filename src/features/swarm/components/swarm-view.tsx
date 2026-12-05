import * as React from "react"
import {
  SharedSwarmView,
  type SharedSwarmAgent,
  type SharedSwarmSpawnInput,
  type SharedSwarmWorktree,
} from "@rayu-dev/rayucode-message-ui/swarm"
import { toast } from "sonner"

import { EngineRecoveryButton } from "@/components/shell/EngineRecoveryButton"
import { ErrorState } from "@/components/ui/error-state"
import { SwarmSkeleton } from "@/components/ui/page-skeletons"
import { useAppStore } from "@/lib/app-store"

import {
  toSharedActionResult,
  toSharedSwarmState,
  useDesktopSwarmModelOptions,
} from "../adapter/desktop-swarm-adapter"
import { openWorktreeInVSCode } from "../api/swarm-api"
import { useSwarm } from "../hooks/use-swarm"

export interface SwarmViewProps {
  className?: string
}

export function SwarmView({ className }: SwarmViewProps) {
  const {
    swarm,
    isLoading,
    isError,
    error,
    refetch,
    selectedAgentId,
    selectAgent,
    prefetchSwarm,
    spawnWorker,
    isSpawning,
    toggleAgentState,
    isTogglingAgent,
    sendDm,
    isSendingDm,
    broadcastPlan,
    isBroadcasting,
    togglePauseAll,
    isTogglingAll,
  } = useSwarm()

  const modelOptions = useDesktopSwarmModelOptions()

  const sharedSwarm = React.useMemo(
    () => (swarm ? toSharedSwarmState(swarm) : undefined),
    [swarm]
  )

  const sharedSelectedAgent = React.useMemo(
    () =>
      sharedSwarm?.agents.find((agent) => agent.id === selectedAgentId) ??
      sharedSwarm?.agents[0],
    [selectedAgentId, sharedSwarm]
  )

  const handleSpawnWorker = React.useCallback(
    async (input: SharedSwarmSpawnInput) =>
      toSharedActionResult(await spawnWorker(input)),
    [spawnWorker]
  )

  const handleToggleAgentState = React.useCallback(
    async (agentId: string) =>
      toSharedActionResult(await toggleAgentState(agentId)),
    [toggleAgentState]
  )

  const handleSendDm = React.useCallback(
    async (agentId: string, message: string) =>
      toSharedActionResult(await sendDm(agentId, message)),
    [sendDm]
  )

  const handleBroadcastPlan = React.useCallback(
    async (message: string) =>
      toSharedActionResult(await broadcastPlan(message)),
    [broadcastPlan]
  )

  const handleTogglePauseAll = React.useCallback(
    async () => toSharedActionResult(await togglePauseAll()),
    [togglePauseAll]
  )

  const handleOpenReadFile = React.useCallback((filePath: string) => {
    useAppStore.getState().openCodeFile(filePath, 1)
    toast(`Opened ${filePath}`)
  }, [])

  const handleOpenAgentWorktree = React.useCallback(
    async (agent: SharedSwarmAgent) => {
      const result = await openWorktreeInVSCode(agent.worktree)
      if (result.ok) {
        toast(`Opened ${agent.worktree} in VS Code`)
      } else {
        toast.error(result.error)
      }
    },
    []
  )

  const handleInspectWorktreeDiff = React.useCallback(
    (worktree: SharedSwarmWorktree) => {
      useAppStore.getState().openCodeFile(worktree.file, 1)
      toast(`Inspecting ${worktree.file} (${worktree.branch})`)
    },
    []
  )

  return (
    <SharedSwarmView
      swarm={sharedSwarm}
      selectedAgentId={selectedAgentId}
      selectedAgent={sharedSelectedAgent}
      modelOptions={modelOptions}
      isLoading={isLoading}
      isError={isError || (!isLoading && !swarm)}
      errorMessage={error?.message}
      isSpawning={isSpawning}
      isTogglingAgent={isTogglingAgent}
      isSendingDm={isSendingDm}
      isBroadcasting={isBroadcasting}
      isTogglingAll={isTogglingAll}
      openWorktreeLabel="VS Code"
      loadingFallback={<SwarmSkeleton />}
      errorFallback={
        <div className="mx-auto w-full max-w-[1120px] px-[26px] py-5">
          <ErrorState
            title="Unable to load Swarm orchestration state"
            description={
              error?.message ??
              "The local RayuCode daemon did not return an active swarm snapshot."
            }
            onRetry={refetch}
          />
        </div>
      }
      unavailableActionsSlot={<EngineRecoveryButton onStarted={refetch} />}
      onRefetch={refetch}
      onSelectAgent={selectAgent}
      onHoverAgent={() => prefetchSwarm()}
      onSpawnWorker={handleSpawnWorker}
      onToggleAgentState={handleToggleAgentState}
      onSendDm={handleSendDm}
      onBroadcastPlan={handleBroadcastPlan}
      onTogglePauseAll={handleTogglePauseAll}
      onOpenReadFile={handleOpenReadFile}
      onOpenAgentWorktree={handleOpenAgentWorktree}
      onInspectWorktreeDiff={handleInspectWorktreeDiff}
      className={className}
    />
  )
}
