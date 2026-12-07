import * as React from "react";
import {
  deriveChatSwarmState,
  resolveSwarmControlTarget,
  SharedChatSwarmDock,
} from "@rayu-dev/rayucode-message-ui/swarm";
import {
  normalizeRawSwarmSnapshot,
  type SwarmAgentNode,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";
import { ChatTaskChecklist } from "@rayu-dev/rayucode-message-ui";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ChatSkeleton, SectionErrorBoundary } from "@/components/ui";
import {
  callRpc,
  cn,
  postToHost,
  useAppStore,
  useOperationAvailable,
  type MidTurnMessageItem,
} from "@/lib";

import {
  ChatStream,
  type ApprovalCardRequest,
  type ClarifyingQuestionRequest,
} from "../adapter/vscodeMessageAdapter";
import { useChatStream, type ChatTurnView } from "../hooks/useChatStream";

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
  const canControlSwarmLifecycle = useOperationAvailable("swarm.kill");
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

  const { mergedLatestSwarmActivity, liveDockSwarmModel } = React.useMemo(
    () =>
      deriveChatSwarmState({
        turns: stream.turns,
        sessionSnapshot: sessionSwarmSnapshot,
        globalSnapshot: normalizedGlobalSwarm,
        pushMessages: sessionSwarmPushMessages,
      }),
    [
      normalizedGlobalSwarm,
      sessionSwarmPushMessages,
      sessionSwarmSnapshot,
      stream.turns,
    ],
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
    [],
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
    [],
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
            canControlSwarmLifecycle={canControlSwarmLifecycle}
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

          <SharedChatSwarmDock
            sessionId={stream.sessionId}
            model={liveDockSwarmModel}
            canControlLifecycle={canControlSwarmLifecycle}
            isMutating={isSwarmMutating}
            onStopAgent={handleStopSwarmAgent}
            onResumeAgent={handleResumeSwarmAgent}
            onOpenFile={handleOpenSwarmFile}
            onOpenSwarmView={handleOpenSwarmView}
            slotName="chat-swarm-dock-slot"
            className="max-w-[732px] px-3 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
          />

          {stream.todos.length > 0 && (
            <div
              data-slot="chat-tasks-dock-slot"
              className="mx-auto w-full max-w-[732px] shrink-0 px-3 pb-2 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
            >
              <ChatTaskChecklist
                sessionId={stream.sessionId}
                todos={stream.todos}
                isStreaming={stream.isStreaming}
                waitingForUser={Boolean(effectivePermission || effectiveQuestion)}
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
