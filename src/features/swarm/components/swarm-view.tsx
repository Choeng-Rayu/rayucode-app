import * as React from "react"
import {
  SharedSwarmView,
  type SharedSwarmAgent,
  type SharedSwarmSpawnInput,
  type SharedSwarmWorktree,
} from "@rayu-dev/rayucode-message-ui/swarm"
import { Columns2, Maximize2, X } from "lucide-react"
import { toast } from "sonner"

import { EngineRecoveryButton } from "@/components/shell/EngineRecoveryButton"
import { ErrorState } from "@/components/ui/error-state"
import { SwarmSkeleton } from "@/components/ui/page-skeletons"
import { useAppStore } from "@/lib/app-store"

import {
  toSharedActionResult,
  useDesktopSwarmModelOptions,
} from "../adapter/desktop-swarm-adapter"
import { openWorktreeInVSCode } from "../api/swarm-api"
import { useSwarm } from "../hooks/use-swarm"

export interface SwarmViewProps {
  /** True when mounted inside Desktop's dedicated Swarm tab (Split Beside Chat or Full Workspace Tab). */
  embedded?: boolean
  className?: string
}

export function SwarmView({ embedded = false, className }: SwarmViewProps) {
  const {
    swarm,
    sharedSwarm,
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
    spawnWorker,
    isSpawning,
    toggleAgentState,
    stopAgent,
    salvageAgent,
    isTogglingAgent,
    sendDm,
    isSendingDm,
    broadcastPlan,
    isBroadcasting,
    togglePauseAll,
    resumeAll,
    isTogglingAll,
    decidePlan,
    isDecidingPlan,
    renameSwarm,
  } = useSwarm()

  const autoOpenSwarmTab = useAppStore((s) => s.autoOpenSwarmTab)
  const setAutoOpenSwarmTab = useAppStore((s) => s.setAutoOpenSwarmTab)
  const swarmTabMode = useAppStore((s) => s.swarmTab.mode)
  const swarmTabFocusAgentId = useAppStore((s) => s.swarmTab.focusAgentId)
  const swarmTabFocusSeq = useAppStore((s) => s.swarmTab.focusSeq ?? 0)
  const setSwarmTabMode = useAppStore((s) => s.setSwarmTabMode)
  const closeSwarmTab = useAppStore((s) => s.closeSwarmTab)

  const modelOptions = useDesktopSwarmModelOptions()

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

  const handleSalvageAgent = React.useCallback(
    async (agentId: string) => toSharedActionResult(await salvageAgent(agentId)),
    [salvageAgent]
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

  const handleResumeAll = React.useCallback(
    async () => toSharedActionResult(await resumeAll()),
    [resumeAll]
  )

  const handleDecidePlan = React.useCallback(
    async (proposalId: string, decision: "approve" | "reject") =>
      toSharedActionResult(await decidePlan(proposalId, decision)),
    [decidePlan]
  )

  const handleRenameSwarm = React.useCallback(
    async (label: string) => toSharedActionResult(await renameSwarm(label)),
    [renameSwarm]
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
    store.setActiveWorkspaceTab("chat")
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

  const headerExtraSlot = embedded ? (
    <div className="inline-flex items-center gap-1">
      <button
        type="button"
        data-testid="swarm-tab-mode-toggle"
        onClick={() =>
          setSwarmTabMode(swarmTabMode === "split" ? "tab" : "split")
        }
        title={
          swarmTabMode === "split"
            ? "Expand to full workspace tab"
            : "Dock split beside chat"
        }
        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] border border-hairline bg-pane px-2 text-[11px] font-medium text-muted-ink transition-colors hover:border-premium hover:text-ink"
      >
        {swarmTabMode === "split" ? (
          <>
            <Maximize2 className="size-3" aria-hidden="true" />
            <span>Full Tab</span>
          </>
        ) : (
          <>
            <Columns2 className="size-3" aria-hidden="true" />
            <span>Split Chat</span>
          </>
        )}
      </button>
      <button
        type="button"
        data-testid="swarm-tab-close-btn"
        aria-label="Close Swarm tab"
        title="Close Swarm tab"
        onClick={() => closeSwarmTab()}
        className="grid size-7 cursor-pointer place-items-center rounded-[8px] border border-hairline bg-pane text-muted-ink transition-colors hover:border-premium hover:text-ink"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  ) : undefined

  return (
    <SharedSwarmView
      swarm={sharedSwarm}
      swarms={swarm?.swarms}
      selectedAgentId={selectedAgentId}
      selectedAgent={sharedSelectedAgent}
      focusedAgentId={swarmTabFocusAgentId}
      focusSeq={swarmTabFocusSeq}
      modelOptions={modelOptions}
      capabilities={capabilities}
      showLaunchpad={showLaunchpad}
      isLoading={isLoading && !sharedSwarm}
      isError={isError && !sharedSwarm}
      errorMessage={error?.message}
      isSpawning={isSpawning}
      isTogglingAgent={isTogglingAgent}
      isSendingDm={isSendingDm}
      isBroadcasting={isBroadcasting}
      isTogglingAll={isTogglingAll}
      isDecidingPlan={isDecidingPlan}
      openWorktreeLabel="VS Code"
      headerExtraSlot={headerExtraSlot}
      autoOpenSwarmTab={autoOpenSwarmTab}
      onToggleAutoOpenSwarmTab={setAutoOpenSwarmTab}
      onRenameSwarm={handleRenameSwarm}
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
      onSpawnWorker={handleSpawnWorker}
      onToggleAgentState={handleToggleAgentState}
      onStopAgent={handleStopAgent}
      onSalvageAgent={handleSalvageAgent}
      onSendDm={handleSendDm}
      onBroadcastPlan={handleBroadcastPlan}
      onTogglePauseAll={handleTogglePauseAll}
      onResumeAll={handleResumeAll}
      onDecidePlan={handleDecidePlan}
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
