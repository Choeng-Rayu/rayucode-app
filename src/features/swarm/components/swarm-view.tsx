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
    selectSwarm,
    showLaunchpad,
    setShowLaunchpad,
    capabilities,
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
    stopAgent,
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

  const handleStopAgent = React.useCallback(
    async (agentId: string) => toSharedActionResult(await stopAgent(agentId)),
    [stopAgent]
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
      const targetPath = agent.worktreePath?.trim()
      if (!targetPath) {
        toast.error(`No isolated worktree path available for ${agent.name}`)
        return
      }
      const result = await openWorktreeInVSCode(targetPath)
      if (result.ok) {
        toast(`Opened ${targetPath} in VS Code`)
      } else {
        toast.error(result.error)
      }
    },
    []
  )

  const handleOpenAgentChat = React.useCallback((agent: SharedSwarmAgent) => {
    if (!agent.sessionId) return
    const store = useAppStore.getState()
    store.setActiveSession(agent.sessionId)
    store.setActiveRoute("workspace")
  }, [])

  const handleInspectWorktreeDiff = React.useCallback(
    (worktree: SharedSwarmWorktree) => {
      const target = worktree.path || worktree.file
      const looksLikeFile =
        !worktree.path && /\.[a-zA-Z0-9]{1,8}$/.test(worktree.file)
      if (looksLikeFile) {
        useAppStore.getState().openCodeFile(worktree.file, 1)
        toast(`Inspecting ${worktree.file} (${worktree.branch})`)
        return
      }
      void openWorktreeInVSCode(target).then((res) => {
        if (res.ok) {
          toast(`Opened worktree ${worktree.branch} in VS Code`)
        } else {
          useAppStore.getState().setActiveRoute("changes")
          toast.error(res.error)
        }
      })
    },
    []
  )

  return (
    <SharedSwarmView
      swarm={sharedSwarm}
      swarms={swarm?.swarms}
      selectedAgentId={selectedAgentId}
      selectedAgent={sharedSelectedAgent}
      modelOptions={modelOptions}
      capabilities={capabilities}
      showLaunchpad={showLaunchpad}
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
      onSelectSwarm={selectSwarm}
      onShowLaunchpad={setShowLaunchpad}
      onLaunchComplete={(launchedSwarmId) => {
        setShowLaunchpad(false)
        if (launchedSwarmId) {
          selectSwarm(launchedSwarmId)
        }
      }}
      onSelectAgent={selectAgent}
      onHoverAgent={() => prefetchSwarm()}
      onSpawnWorker={handleSpawnWorker}
      onToggleAgentState={handleToggleAgentState}
      onStopAgent={handleStopAgent}
      onSendDm={handleSendDm}
      onBroadcastPlan={handleBroadcastPlan}
      onTogglePauseAll={handleTogglePauseAll}
      onOpenReadFile={handleOpenReadFile}
      onOpenAgentWorktree={handleOpenAgentWorktree}
      onOpenAgentChat={handleOpenAgentChat}
      onInspectWorktreeDiff={handleInspectWorktreeDiff}
      onOpenWorktreeWindow={(wt) => {
        const target = wt.path || wt.file
        void openWorktreeInVSCode(target).then((res) => {
          if (res.ok) {
            toast(`Opened ${wt.branch} in VS Code`)
          } else {
            toast.error(res.error)
          }
        })
      }}
      className={className}
    />
  )
}
