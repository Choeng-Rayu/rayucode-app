import * as React from "react";
import {
  mergeSwarmActivityIntoSharedState,
  SharedSwarmView,
  type SharedSwarmAgent,
  type SharedSwarmCapabilities,
  type SharedSwarmSpawnInput,
  type SharedSwarmWorktree,
} from "@rayu-dev/rayucode-message-ui/swarm";
import {
  mergeSwarmActivityModels,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";
import { Maximize2 } from "lucide-react";

import { Button, ErrorState, SwarmSkeleton } from "@/components/ui";
import { useShellFormFactor } from "@/features/shell";
import { cn, postToHost, useAppStore } from "@/lib";
import { useOperationAvailable } from "@/lib/operation-result";

import {
  fromSharedSpawnInput,
  toSharedActionResult,
  toSharedSwarmState,
  toSharedSwarmSummaries,
} from "../adapter/vscodeSwarmAdapter";
import {
  useSwarm,
  type SwarmStatusView,
  type SwarmSummaryView,
} from "../hooks/useSwarm";

export interface SwarmViewProps {
  initialSwarm?: SwarmStatusView | null;
  initialSwarms?: SwarmSummaryView[];
  startInLaunchpad?: boolean;
  className?: string;
}

const EMPTY_PUSH_MESSAGES: SwarmDialogueMessage[] = [];

export function SwarmView({
  initialSwarm,
  initialSwarms,
  startInLaunchpad = false,
  className,
}: SwarmViewProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const surface = useAppStore((s) => s.surface);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const swarmFocus = useAppStore((s) => s.swarmFocus);
  const autoOpenSwarmTab = useAppStore((s) => s.autoOpenSwarmTab);
  const setAutoOpenSwarmTab = useAppStore((s) => s.setAutoOpenSwarmTab);
  const effectiveSessionId = swarmFocus?.sessionId ?? activeSessionId;
  const sessionSwarmSnapshot = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmSnapshotBySession[effectiveSessionId] ?? null)
      : null,
  );
  const sessionPushMessages = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmPushMessagesBySession[effectiveSessionId] ??
        EMPTY_PUSH_MESSAGES)
      : EMPTY_PUSH_MESSAGES,
  );
  const { width } = useShellFormFactor(containerRef);

  const isCompactSurface =
    surface === "sidebar" || (surface !== "swarmTab" && width < 640);
  const [isInspectorOpen, setIsInspectorOpen] = React.useState(() =>
    Boolean(swarmFocus?.focusAgentId),
  );

  const canSpawn = useOperationAvailable("swarm.spawn");
  const canPauseAll = useOperationAvailable("swarm.pauseAll");
  const canKill = useOperationAvailable("swarm.kill");
  const canSalvage = useOperationAvailable("swarm.salvage");
  const canDm = useOperationAvailable("swarm.dm");
  const canBroadcast = useOperationAvailable("swarm.broadcast");
  const canDecidePlan = useOperationAvailable("swarm.planDecide");

  const {
    swarm,
    swarms,
    selectSwarm,
    showLaunchpad,
    setShowLaunchpad,
    isLoading,
    isError,
    error,
    refetch,
    selectedAgentId,
    selectAgent,
    selectedAgentTodos,
    selectedAgentEntries,
    availableModels,
    spawnWorker,
    isSpawning,
    killAgent,
    salvageAgent,
    isMutatingAgent,
    pauseAll,
    resumeAll,
    isPausingAll,
    sendDm,
    isSendingDm,
    sendBroadcast,
    isSendingBroadcast,
    decidePlan,
    isDecidingPlan,
    renameSwarm,
    openWorktreeWindow,
    openFileInEditor,
    openDiffInEditor,
    openAgentSessionInChat,
  } = useSwarm({
    initialSwarm,
    initialSwarms,
    startInLaunchpad,
    inspectorOpen: isInspectorOpen,
  });

  const sharedSwarm = React.useMemo(() => {
    const base = swarm
      ? toSharedSwarmState(swarm, {
          selectedAgentId,
          selectedAgentTodos,
          selectedAgentEntries,
        })
      : null;
    const focusedTurnActivity = swarmFocus?.turnActivity ?? null;
    const combinedActivity =
      focusedTurnActivity && sessionSwarmSnapshot
        ? mergeSwarmActivityModels(focusedTurnActivity, sessionSwarmSnapshot)
        : (sessionSwarmSnapshot ?? focusedTurnActivity);
    const allowSessionOverlay =
      !base ||
      base.swarmId === "idle" ||
      ((!combinedActivity?.swarmId ||
        combinedActivity.swarmId === base.swarmId) &&
        (!swarmFocus?.swarmId || swarmFocus.swarmId === base.swarmId));
    return mergeSwarmActivityIntoSharedState(
      base,
      allowSessionOverlay ? combinedActivity : null,
      allowSessionOverlay ? sessionPushMessages : undefined,
    );
  }, [
    selectedAgentEntries,
    selectedAgentId,
    selectedAgentTodos,
    sessionPushMessages,
    sessionSwarmSnapshot,
    swarm,
    swarmFocus?.swarmId,
    swarmFocus?.turnActivity,
  ]);

  const sharedSwarms = React.useMemo(
    () => toSharedSwarmSummaries(swarms),
    [swarms],
  );

  const sharedSelectedAgent = React.useMemo(
    () =>
      sharedSwarm?.agents.find(
        (agent) =>
          agent.id === selectedAgentId ||
          agent.sessionId === selectedAgentId ||
          agent.name === selectedAgentId,
      ) ?? sharedSwarm?.agents[0],
    [selectedAgentId, sharedSwarm],
  );

  const capabilities = React.useMemo<SharedSwarmCapabilities>(
    () => ({
      canSpawn,
      canPauseAll,
      canStopAgent: canKill,
      canSalvage,
      canDm,
      canBroadcast,
      canDecidePlan,
    }),
    [
      canBroadcast,
      canDecidePlan,
      canDm,
      canKill,
      canPauseAll,
      canSalvage,
      canSpawn,
    ],
  );

  const handleSpawnWorker = React.useCallback(
    async (input: SharedSwarmSpawnInput) => {
      const result = await spawnWorker({
        ...fromSharedSpawnInput(input),
        newSwarm: showLaunchpad && !input.swarmId,
      });
      return toSharedActionResult(result);
    },
    [showLaunchpad, spawnWorker],
  );

  const handleLaunchComplete = React.useCallback(
    (launchedSwarmId?: string) => {
      if (launchedSwarmId) {
        selectSwarm(launchedSwarmId);
      } else {
        setShowLaunchpad(false);
      }
    },
    [selectSwarm, setShowLaunchpad],
  );

  const handleToggleAgentState = React.useCallback(
    async (agentId: string) => toSharedActionResult(await killAgent(agentId)),
    [killAgent],
  );

  const handleStopAgent = React.useCallback(
    async (agentId: string) =>
      toSharedActionResult(await killAgent(agentId, false, { resume: false })),
    [killAgent],
  );

  const handleSalvageAgent = React.useCallback(
    async (agentId: string) =>
      toSharedActionResult(await salvageAgent(agentId)),
    [salvageAgent],
  );

  const handleSendDm = React.useCallback(
    async (agentId: string, message: string) =>
      toSharedActionResult(await sendDm(agentId, message)),
    [sendDm],
  );

  const handleBroadcastPlan = React.useCallback(
    async (message: string) =>
      toSharedActionResult(await sendBroadcast(message)),
    [sendBroadcast],
  );

  const handleTogglePauseAll = React.useCallback(
    async () => toSharedActionResult(await pauseAll()),
    [pauseAll],
  );

  const handleResumeAll = React.useCallback(
    async () => toSharedActionResult(await resumeAll()),
    [resumeAll],
  );

  const handleDecidePlan = React.useCallback(
    async (proposalId: string, decision: "approve" | "reject") =>
      toSharedActionResult(await decidePlan(proposalId, decision)),
    [decidePlan],
  );

  const handleRenameSwarm = React.useCallback(
    async (label: string) => toSharedActionResult(await renameSwarm(label)),
    [renameSwarm],
  );

  const handleOpenAgentWorktree = React.useCallback(
    async (agent: SharedSwarmAgent) => {
      if (agent.worktreePath) {
        await openWorktreeWindow(agent.worktreePath);
      }
    },
    [openWorktreeWindow],
  );

  const handleOpenAgentChat = React.useCallback(
    (agent: SharedSwarmAgent) => {
      const raw = swarm?.agents.find((a) => a.agentId === agent.id);
      if (raw) {
        openAgentSessionInChat(raw);
      }
    },
    [openAgentSessionInChat, swarm?.agents],
  );

  const handleInspectWorktreeDiff = React.useCallback(
    (worktree: SharedSwarmWorktree) => {
      if (worktree.path) {
        openDiffInEditor(worktree.path);
      }
    },
    [openDiffInEditor],
  );

  const handleOpenWorktreeWindow = React.useCallback(
    (worktree: SharedSwarmWorktree) => {
      if (worktree.path) {
        void openWorktreeWindow(worktree.path);
      }
    },
    [openWorktreeWindow],
  );

  const openDedicatedSwarmTab = React.useCallback(() => {
    postToHost({
      type: "rayucode.ui.openSwarmTab",
      ...(sharedSwarm?.swarmId && sharedSwarm.swarmId !== "idle"
        ? { swarmId: sharedSwarm.swarmId }
        : {}),
      ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
      preserveFocus: false,
    });
  }, [effectiveSessionId, sharedSwarm?.swarmId]);

  const compactIdleHeader = isCompactSurface ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-chrome px-3 py-2">
      <span className="text-xs font-medium text-muted-ink">
        Swarm Mission Control
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-testid="swarm-expand-editor-btn"
        onClick={openDedicatedSwarmTab}
      >
        <Maximize2 className="size-3" aria-hidden="true" />
        <span>Expand to Swarm Tab</span>
      </Button>
    </div>
  ) : null;

  const compactActiveExpandBtn = isCompactSurface ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="swarm-expand-editor-btn"
      onClick={openDedicatedSwarmTab}
    >
      <Maximize2 className="size-3.5" aria-hidden="true" />
      <span>Expand to Swarm Tab</span>
    </Button>
  ) : null;

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex h-full min-h-0 w-full flex-col overflow-hidden @container/swarm",
        className,
      )}
    >
      <SharedSwarmView
        swarm={sharedSwarm}
        swarms={sharedSwarms}
        selectedAgentId={selectedAgentId}
        selectedAgent={sharedSelectedAgent}
        focusedAgentId={swarmFocus?.focusAgentId}
        focusSeq={swarmFocus?.focusSeq}
        onInspectorOpenChange={setIsInspectorOpen}
        modelOptions={availableModels}
        capabilities={capabilities}
        compact={isCompactSurface}
        showLaunchpad={showLaunchpad}
        isLoading={isLoading && !sharedSwarm}
        isError={isError && !sharedSwarm}
        errorMessage={error?.message}
        isSpawning={isSpawning}
        isTogglingAgent={isMutatingAgent}
        isSendingDm={isSendingDm}
        isBroadcasting={isSendingBroadcast}
        isTogglingAll={isPausingAll}
        isDecidingPlan={isDecidingPlan}
        openWorktreeLabel="Open Window"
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
        compactHeaderSlot={compactIdleHeader}
        headerExtraSlot={compactActiveExpandBtn}
        autoOpenSwarmTab={autoOpenSwarmTab}
        onToggleAutoOpenSwarmTab={setAutoOpenSwarmTab}
        onRenameSwarm={handleRenameSwarm}
        onRefetch={refetch}
        onSelectSwarm={selectSwarm}
        onShowLaunchpad={setShowLaunchpad}
        onSelectAgent={selectAgent}
        onSpawnWorker={handleSpawnWorker}
        onLaunchComplete={handleLaunchComplete}
        onToggleAgentState={handleToggleAgentState}
        onStopAgent={handleStopAgent}
        onSalvageAgent={handleSalvageAgent}
        onSendDm={handleSendDm}
        onBroadcastPlan={handleBroadcastPlan}
        onTogglePauseAll={handleTogglePauseAll}
        onResumeAll={handleResumeAll}
        onDecidePlan={handleDecidePlan}
        onOpenReadFile={(filePath, line) => openFileInEditor(filePath, line)}
        onOpenAgentWorktree={handleOpenAgentWorktree}
        onOpenAgentChat={handleOpenAgentChat}
        onInspectWorktreeDiff={handleInspectWorktreeDiff}
        onOpenWorktreeWindow={handleOpenWorktreeWindow}
      />
    </div>
  );
}
