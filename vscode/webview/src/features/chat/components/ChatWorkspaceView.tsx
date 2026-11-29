import * as React from "react";
import {
  mergeSwarmActivityModels,
  normalizeRawSwarmSnapshot,
  summarizeSwarmActivity,
  type SwarmAgentNode,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";
import { SwarmLiveDock } from "@rayu-dev/rayucode-ui/swarm";
import { TaskChecklistCard } from "@rayu-dev/rayucode-ui/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ChatSkeleton, SectionErrorBoundary } from "@/components/ui";
import {
  callRpc,
  cn,
  postToHost,
  useAppStore,
  type MidTurnMessageItem,
} from "@/lib";

import { useChatStream, type ChatTurnView } from "../hooks/useChatStream";
import type { ApprovalCardRequest } from "./ApprovalCard";
import { ChatStream } from "./ChatStream";
import type { ClarifyingQuestionRequest } from "./ClarifyingQuestionCard";

const EMPTY_SWARM_PUSH_MESSAGES: SwarmDialogueMessage[] = [];

export interface ChatWorkspaceViewProps {
  sessionId?: string | null;
  initialTurns?: ChatTurnView[];
  pendingPermissionOverride?: ApprovalCardRequest | null;
  pendingQuestionOverride?: ClarifyingQuestionRequest | null;
  onDrainQueuedMessage?: (item: MidTurnMessageItem) => void | Promise<void>;
  backgroundDockSlot?: React.ReactNode;
  composerSlot?: React.ReactNode;
  className?: string;
}

export function ChatWorkspaceView({
  sessionId,
  initialTurns,
  pendingPermissionOverride,
  pendingQuestionOverride,
  onDrainQueuedMessage,
  backgroundDockSlot,
  composerSlot,
  className,
}: ChatWorkspaceViewProps) {
  const queryClient = useQueryClient();
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const stream = useChatStream({
    sessionId,
    initialTurns,
    onDrainQueuedMessage,
  });

  const effectiveSessionId = stream.sessionId;
  const activeSwarmRaw = useAppStore((s) => s.activeSwarmRaw);
  const sessionSwarmSnapshot = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmSnapshotBySession[effectiveSessionId] ?? null)
      : null,
  );
  const sessionSwarmPushMessages = useAppStore((s) =>
    effectiveSessionId
      ? (s.sessionSwarmPushMessagesBySession[effectiveSessionId] ??
        EMPTY_SWARM_PUSH_MESSAGES)
      : EMPTY_SWARM_PUSH_MESSAGES,
  );
  const [isSwarmMutating, setIsSwarmMutating] = React.useState(false);

  const normalizedGlobalSwarm = React.useMemo(
    () =>
      activeSwarmRaw
        ? normalizeRawSwarmSnapshot(activeSwarmRaw, effectiveSessionId)
        : null,
    [activeSwarmRaw, effectiveSessionId],
  );

  const effectiveSessionSwarmSnapshot = React.useMemo(
    () =>
      mergeSwarmActivityModels(normalizedGlobalSwarm, sessionSwarmSnapshot),
    [normalizedGlobalSwarm, sessionSwarmSnapshot],
  );

  const latestSwarmTurn = React.useMemo(() => {
    for (let i = stream.turns.length - 1; i >= 0; i -= 1) {
      if (stream.turns[i]?.swarmActivity) return stream.turns[i]!;
    }
    return null;
  }, [stream.turns]);

  const latestSwarmTurnActivity = latestSwarmTurn?.swarmActivity ?? null;

  const snapshotMatchesLatestTurn = React.useMemo(() => {
    if (!effectiveSessionSwarmSnapshot) return false;
    if (!latestSwarmTurnActivity) return true;
    if (
      !latestSwarmTurnActivity.swarmId ||
      !effectiveSessionSwarmSnapshot.swarmId
    ) {
      return true;
    }
    return (
      latestSwarmTurnActivity.swarmId === effectiveSessionSwarmSnapshot.swarmId
    );
  }, [effectiveSessionSwarmSnapshot, latestSwarmTurnActivity]);

  const mergedLatestSwarmActivity = React.useMemo(() => {
    if (!latestSwarmTurnActivity) return null;
    if (
      !effectiveSessionSwarmSnapshot &&
      sessionSwarmPushMessages.length === 0
    ) {
      return latestSwarmTurnActivity;
    }
    const matchingSnapshot =
      latestSwarmTurn?.isLive || snapshotMatchesLatestTurn
        ? effectiveSessionSwarmSnapshot
        : null;
    if (!matchingSnapshot && sessionSwarmPushMessages.length === 0) {
      return latestSwarmTurnActivity;
    }
    return mergeSwarmActivityModels(
      latestSwarmTurnActivity,
      matchingSnapshot,
      sessionSwarmPushMessages,
    );
  }, [
    effectiveSessionSwarmSnapshot,
    latestSwarmTurn,
    latestSwarmTurnActivity,
    sessionSwarmPushMessages,
    snapshotMatchesLatestTurn,
  ]);

  const liveDockSwarmModel = React.useMemo(() => {
    if (
      effectiveSessionSwarmSnapshot ||
      sessionSwarmPushMessages.length > 0
    ) {
      const turnBase =
        latestSwarmTurn?.swarmActivity &&
        (latestSwarmTurn.isLive || snapshotMatchesLatestTurn)
          ? latestSwarmTurn.swarmActivity
          : null;
      return mergeSwarmActivityModels(
        turnBase,
        effectiveSessionSwarmSnapshot,
        sessionSwarmPushMessages,
      );
    }
    const liveTurn = stream.turns.find((t) => t.isLive);
    if (
      liveTurn?.swarmActivity &&
      summarizeSwarmActivity(liveTurn.swarmActivity).hasActiveWork
    ) {
      return liveTurn.swarmActivity;
    }
    return null;
  }, [
    effectiveSessionSwarmSnapshot,
    latestSwarmTurn,
    sessionSwarmPushMessages,
    snapshotMatchesLatestTurn,
    stream.turns,
  ]);

  const resolveSwarmControlTarget = React.useCallback(
    (agent: SwarmAgentNode): string => {
      const sid = agent.sessionId?.trim() ?? "";
      if (
        !sid ||
        sid.startsWith("spawn:") ||
        sid.startsWith("worker:") ||
        sid.startsWith("sub:")
      ) {
        return agent.name;
      }
      return sid;
    },
    [],
  );

  const handleStopSwarmAgent = React.useCallback(
    async (agent: SwarmAgentNode) => {
      const agentId = resolveSwarmControlTarget(agent);
      if (!agentId) return;
      setIsSwarmMutating(true);
      try {
        const res = await callRpc("swarm.kill", {
          agentId,
          ...(agent.swarmId ? { swarmId: agent.swarmId } : {}),
          resume: false,
        });
        if (res.ok) {
          toast(res.message || `Stopped ${agent.name}`);
        } else {
          toast.error(res.message || `Could not stop ${agent.name}`);
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : `Failed to stop ${agent.name}`,
        );
      } finally {
        setIsSwarmMutating(false);
      }
    },
    [resolveSwarmControlTarget],
  );

  const handleResumeSwarmAgent = React.useCallback(
    async (agent: SwarmAgentNode) => {
      const agentId = resolveSwarmControlTarget(agent);
      if (!agentId) return;
      setIsSwarmMutating(true);
      try {
        const res = await callRpc("swarm.kill", {
          agentId,
          ...(agent.swarmId ? { swarmId: agent.swarmId } : {}),
          resume: true,
        });
        if (res.ok) {
          toast(res.message || `Resumed ${agent.name}`);
        } else {
          toast.error(res.message || `Could not resume ${agent.name}`);
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : `Failed to resume ${agent.name}`,
        );
      } finally {
        setIsSwarmMutating(false);
      }
    },
    [resolveSwarmControlTarget],
  );

  const handleOpenSwarmFile = React.useCallback(
    (filePath: string) => {
      postToHost({
        type: "rayucode.editor.openFile",
        sessionId: effectiveSessionId,
        path: filePath,
      });
    },
    [effectiveSessionId],
  );

  const handleOpenSwarmView = React.useCallback(() => {
    useAppStore.getState().setRoute("swarm");
  }, []);

  const effectivePermission =
    pendingPermissionOverride !== undefined
      ? pendingPermissionOverride
      : stream.pendingPermission;

  const effectiveQuestion =
    pendingQuestionOverride !== undefined
      ? pendingQuestionOverride
      : stream.pendingQuestion;

  return (
    <SectionErrorBoundary title="Chat workspace failed to render">
      <React.Suspense fallback={<ChatSkeleton />}>
        <div
          data-slot="chat-workspace-view"
          data-testid="chat-workspace-view"
          className={cn(
            "@container/workspace flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas",
            className,
          )}
        >
          <ChatStream
            sessionId={stream.sessionId}
            turns={stream.turns}
            isStreaming={stream.isStreaming}
            fileChangesSnapshot={stream.fileChangesSnapshot}
            latestSwarmActivityOverride={mergedLatestSwarmActivity}
            canControlSwarmLifecycle
            isSwarmMutating={isSwarmMutating}
            onStopSwarmAgent={handleStopSwarmAgent}
            onResumeSwarmAgent={handleResumeSwarmAgent}
            onOpenSwarmFile={handleOpenSwarmFile}
            onOpenSwarmView={handleOpenSwarmView}
            onFileChangesUpdated={stream.setFileChangesSnapshot}
            pendingPermission={effectivePermission}
            pendingPermissionQueueCount={
              pendingPermissionOverride !== undefined
                ? pendingPermissionOverride
                  ? 1
                  : 0
                : stream.pendingPermissionQueueCount
            }
            isPermissionSubmitting={stream.isPermissionSubmitting}
            pendingQuestion={effectiveQuestion}
            softInterrupts={stream.softInterrupts}
            midTurnMessages={stream.midTurnMessages}
            isQueuePaused={stream.isQueuePaused}
            rewoundTurnId={stream.rewoundTurnId}
            onPermissionDecision={(decision, req) => {
              void stream.respondPermission(decision, req);
            }}
            onQuestionSubmit={(answers, notes, meta) => {
              void stream.respondQuestion(answers, notes, meta);
            }}
            onQuestionDismiss={stream.dismissQuestion}
            onForked={(forked) => {
              void callRpc("sessions.attach", {
                sessionId: forked.sessionId,
              }).catch(() => {});
              setActiveSession(forked.sessionId, forked.title);
              void queryClient.invalidateQueries({ queryKey: ["sessions"] });
            }}
            onCancelSoftInterrupt={(id) => {
              void stream.cancelSoftInterrupt(id);
            }}
            onPromoteQueuedToSteer={(id) => {
              void stream.promoteQueuedToSteer(id);
            }}
            onEditMidTurnMessage={(id) => {
              void stream.editMidTurnMessage(id);
            }}
            onSendQueuedNow={(id) => {
              void stream.sendQueuedNow(id);
            }}
            onCancelMidTurnMessage={(id) => {
              void stream.cancelMidTurnMessage(id);
            }}
            onRewindTurn={(turnId) => {
              void stream.rewindToTurn(turnId);
            }}
            onUndoRewind={() => {
              void stream.undoRewind();
            }}
            onBackgroundTool={() => {
              void stream.backgroundActiveTool();
            }}
            onPinToggled={stream.togglePinTurn}
            onRetryTurn={stream.retryTurn}
          />

          {backgroundDockSlot && (
            <div
              data-slot="chat-background-dock-slot"
              className="mx-auto w-full max-w-[732px] shrink-0 px-3 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
            >
              {backgroundDockSlot}
            </div>
          )}

          {liveDockSwarmModel &&
            liveDockSwarmModel.agents.some((a) => a.kind !== "coordinator") && (
              <div
                data-slot="chat-swarm-dock-slot"
                className="mx-auto w-full max-w-[732px] shrink-0 px-3 pb-2 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
              >
                <SwarmLiveDock
                  sessionId={stream.sessionId}
                  model={liveDockSwarmModel}
                  canControlLifecycle
                  isMutating={isSwarmMutating}
                  onStopAgent={handleStopSwarmAgent}
                  onResumeAgent={handleResumeSwarmAgent}
                  onOpenFile={handleOpenSwarmFile}
                  onOpenSwarmView={handleOpenSwarmView}
                />
              </div>
            )}

          {stream.todos.length > 0 && (
            <div
              data-slot="chat-tasks-dock-slot"
              className="mx-auto w-full max-w-[732px] shrink-0 px-3 pb-2 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
            >
              <TaskChecklistCard
                sessionId={stream.sessionId}
                todos={stream.todos}
              />
            </div>
          )}

          {composerSlot && (
            <div
              data-slot="chat-composer-slot"
              className="mx-auto w-full max-w-[732px] shrink-0 px-3 pb-3 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
            >
              {composerSlot}
            </div>
          )}
        </div>
      </React.Suspense>
    </SectionErrorBoundary>
  );
}
