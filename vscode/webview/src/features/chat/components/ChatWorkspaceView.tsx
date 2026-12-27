import * as React from "react";
import {
  compactSwarmActivityForSync,
  computeSwarmActivityDigest,
  computeSwarmRunKey,
  deriveChatSwarmState,
  resolveSwarmControlTarget,
  SharedChatSwarmDock,
  type SwarmTabOpenOptions,
} from "@rayu-dev/rayucode-message-ui/swarm";
import {
  normalizeRawSwarmSnapshot,
  summarizeSwarmActivity,
  type SwarmAgentNode,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";
import {
  ChatTaskChecklist,
  HistoryLoadError,
} from "@rayu-dev/rayucode-message-ui";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button, ChatSkeleton, SectionErrorBoundary } from "@/components/ui";
import {
  callRpc,
  cn,
  isSwarmOf,
  postToHost,
  useAppStore,
  useOperationAvailable,
  type MidTurnMessageItem,
} from "@/lib";

import { describeAgentPermission } from "../../../../../../electron/shared/agent-permissions.js";
import {
  ChatStream,
  type ApprovalCardRequest,
  type ClarifyingQuestionRequest,
} from "../adapter/vscodeMessageAdapter";
import { useChatStream, type ChatTurnView } from "../hooks/useChatStream";

const EMPTY_SWARM_PUSH_MESSAGES: SwarmDialogueMessage[] = [];

function MissingChat() {
  const isTab = useAppStore((s) => s.surface === "chatTab");
  return (
    <div
      role="alert"
      data-testid="missing-chat"
      className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-muted-ink"
    >
      This chat no longer exists.
      {isTab ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => postToHost({ type: "rayucode.ui.closeTab" })}
        >
          Close tab
        </Button>
      ) : null}
    </div>
  );
}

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
  const activeSwarmRawUpdatedAtMs = useAppStore(
    (s) => s.activeSwarmRawUpdatedAtMs,
  );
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

  const normalizedGlobalSwarm = React.useMemo(() => {
    if (!activeSwarmRaw) return null;
    if (!isSwarmOf(activeSwarmRaw, effectiveSessionId)) return null;
    const normalized = normalizeRawSwarmSnapshot(
      activeSwarmRaw,
      effectiveSessionId,
    );
    if (!normalized) return null;
    return activeSwarmRawUpdatedAtMs > 0
      ? { ...normalized, updatedAtMs: activeSwarmRawUpdatedAtMs }
      : normalized;
  }, [activeSwarmRaw, activeSwarmRawUpdatedAtMs, effectiveSessionId]);

  const { mergedLatestSwarmActivity, liveDockSwarmModel, hasActiveSwarmWork } =
    React.useMemo(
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

  const syncedActivityDigestRef = React.useRef<string>("");
  const syncedActivitySessionRef = React.useRef<string | null>(null);

  const handleOpenSwarmTab = React.useCallback(
    (options?: SwarmTabOpenOptions) => {
      const activeModel =
        options?.activity ?? liveDockSwarmModel ?? mergedLatestSwarmActivity;
      const runKey = computeSwarmRunKey(activeModel, effectiveSessionId);
      if (effectiveSessionId && activeModel) {
        syncedActivitySessionRef.current = effectiveSessionId;
      }
      postToHost({
        type: "rayucode.ui.openSwarmTab",
        ...(options?.swarmId ?? activeModel?.swarmId
          ? { swarmId: options?.swarmId ?? activeModel?.swarmId }
          : {}),
        ...(options?.sessionId ?? effectiveSessionId
          ? { sessionId: options?.sessionId ?? effectiveSessionId }
          : {}),
        ...(options?.focusAgentId
          ? { focusAgentId: options.focusAgentId }
          : {}),
        preserveFocus: options?.preserveFocus ?? false,
        ...(runKey ? { runKey } : {}),
        ...(activeModel
          ? {
              turnActivity: compactSwarmActivityForSync(
                activeModel,
              ) as unknown as Record<string, unknown>,
            }
          : {}),
      });
    },
    [effectiveSessionId, liveDockSwarmModel, mergedLatestSwarmActivity],
  );

  const handleOpenSwarmView = React.useCallback(() => {
    handleOpenSwarmTab({ preserveFocus: false });
  }, [handleOpenSwarmTab]);

  // Auto-open, only for users who switched it on in the Swarm view: when subagents
  // or swarm workers become active in chat, open the dedicated native VS Code Editor Tab (`rayucode.swarm`) beside the
  // sidebar with `preserveFocus: true` (never steals typing focus) once per run
  // unless disabled or dismissed via closing the tab.
  // The tab of a chat, or of an agent, opens no other tab by itself.
  const autoOpenSwarmTab = useAppStore(
    (s) => s.autoOpenSwarmTab && s.surface !== "chatTab",
  );
  const dismissedSwarmRunKey = useAppStore((s) => s.dismissedSwarmRunKey);
  const lastAutoOpenedRunRef = React.useRef<string | null>(null);
  const activeRunKey = React.useMemo(
    () =>
      hasActiveSwarmWork
        ? computeSwarmRunKey(
            liveDockSwarmModel ?? mergedLatestSwarmActivity,
            effectiveSessionId,
          )
        : null,
    [
      effectiveSessionId,
      hasActiveSwarmWork,
      liveDockSwarmModel,
      mergedLatestSwarmActivity,
    ],
  );

  React.useEffect(() => {
    if (!activeRunKey) return;
    if (!autoOpenSwarmTab) return;
    if (dismissedSwarmRunKey === activeRunKey) return;
    if (lastAutoOpenedRunRef.current === activeRunKey) return;

    lastAutoOpenedRunRef.current = activeRunKey;
    const activeModel = liveDockSwarmModel ?? mergedLatestSwarmActivity;
    if (effectiveSessionId && activeModel) {
      syncedActivitySessionRef.current = effectiveSessionId;
    }
    postToHost({
      type: "rayucode.ui.openSwarmTab",
      ...(activeModel?.swarmId ? { swarmId: activeModel.swarmId } : {}),
      ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
      preserveFocus: true,
      runKey: activeRunKey,
      ...(activeModel
        ? {
            turnActivity: compactSwarmActivityForSync(
              activeModel,
            ) as unknown as Record<string, unknown>,
          }
        : {}),
    });
  }, [
    activeRunKey,
    autoOpenSwarmTab,
    dismissedSwarmRunKey,
    effectiveSessionId,
    liveDockSwarmModel,
    mergedLatestSwarmActivity,
  ]);

  // Stream live turn-local subagent updates across the Extension Host to any
  // open Swarm Tab, gated by semantic digest (excluding volatile updatedAtMs)
  // + 500ms trailing debounce so 60Hz chat token streaming never floods IPC.
  // Also syncs the terminal completed state after active work finishes.
  const liveSwarmActivity = liveDockSwarmModel ?? mergedLatestSwarmActivity;
  const latestLiveSwarmActivityRef = React.useRef(liveSwarmActivity);
  React.useEffect(() => {
    latestLiveSwarmActivityRef.current = liveSwarmActivity;
  }, [liveSwarmActivity]);

  const liveSwarmDigest = React.useMemo(
    () =>
      effectiveSessionId && liveSwarmActivity
        ? `${effectiveSessionId}:${computeSwarmActivityDigest(liveSwarmActivity)}`
        : "",
    [effectiveSessionId, liveSwarmActivity],
  );
  React.useEffect(() => {
    if (!liveSwarmDigest || !effectiveSessionId) return;
    if (
      !hasActiveSwarmWork &&
      syncedActivitySessionRef.current !== effectiveSessionId
    ) {
      return;
    }
    if (liveSwarmDigest === syncedActivityDigestRef.current) return;
    const flushSync = () => {
      const latest = latestLiveSwarmActivityRef.current;
      if (!latest) return;
      syncedActivityDigestRef.current = liveSwarmDigest;
      syncedActivitySessionRef.current = effectiveSessionId;
      postToHost({
        type: "rayucode.ui.syncSwarmActivity",
        sessionId: effectiveSessionId,
        turnActivity: compactSwarmActivityForSync(
          latest,
        ) as unknown as Record<string, unknown>,
      });
    };
    // Flush terminal completion immediately so switching tabs/sessions within
    // 500ms of turn_done never cancels the final completed-state sync.
    if (!hasActiveSwarmWork) {
      flushSync();
      return;
    }
    const timer = window.setTimeout(flushSync, 500);
    return () => window.clearTimeout(timer);
  }, [effectiveSessionId, hasActiveSwarmWork, liveSwarmDigest]);

  const showBottomSwarmDock = Boolean(
    liveDockSwarmModel &&
      (!mergedLatestSwarmActivity ||
        (liveDockSwarmModel.swarmId &&
          mergedLatestSwarmActivity.swarmId &&
          liveDockSwarmModel.swarmId !== mergedLatestSwarmActivity.swarmId) ||
        (summarizeSwarmActivity(liveDockSwarmModel).hasActiveWork &&
          !summarizeSwarmActivity(mergedLatestSwarmActivity).hasActiveWork)),
  );

  const pendingPermission =
    pendingPermissionOverride !== undefined
      ? pendingPermissionOverride
      : stream.pendingPermission;
  const effectivePermission = React.useMemo(() => {
    const agent = pendingPermission
      ? describeAgentPermission(
          pendingPermission,
          normalizedGlobalSwarm?.agents ?? [],
        )
      : null;
    return pendingPermission && agent
      ? {
          ...pendingPermission,
          description: agent.description,
          agentName: agent.agent,
        }
      : pendingPermission;
  }, [normalizedGlobalSwarm, pendingPermission]);

  const effectiveQuestion =
    pendingQuestionOverride !== undefined
      ? pendingQuestionOverride
      : stream.pendingQuestion;

  if (stream.isMissing) return <MissingChat />;

  return (
    <SectionErrorBoundary title="Chat workspace failed to render">
      <React.Suspense fallback={<ChatSkeleton />}>
        <div
          data-slot="chat-workspace-view"
          data-testid="chat-workspace-view"
          data-chat-wheel-root=""
          className={cn(
            "@container/workspace flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas",
            className,
          )}
        >
          <ChatStream
            sessionId={stream.sessionId}
            turns={stream.turns}
            isStreaming={stream.isStreaming}
            isLoading={stream.isHistoryLoading || stream.isHistoryError}
            loadingFallback={
              stream.isHistoryError ? (
                <HistoryLoadError onRetry={stream.retryHistory} />
              ) : (
                <ChatSkeleton />
              )
            }
            fileChangesSnapshot={stream.fileChangesSnapshot}
            latestSwarmActivityOverride={mergedLatestSwarmActivity}
            canControlSwarmLifecycle={canControlSwarmLifecycle}
            isSwarmMutating={isSwarmMutating}
            onStopSwarmAgent={handleStopSwarmAgent}
            onResumeSwarmAgent={handleResumeSwarmAgent}
            onOpenSwarmFile={handleOpenSwarmFile}
            onOpenSwarmTab={handleOpenSwarmTab}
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

          {showBottomSwarmDock && (
            <SharedChatSwarmDock
              sessionId={stream.sessionId}
              model={liveDockSwarmModel}
              canControlLifecycle={canControlSwarmLifecycle}
              isMutating={isSwarmMutating}
              onStopAgent={handleStopSwarmAgent}
              onResumeAgent={handleResumeSwarmAgent}
              onOpenFile={handleOpenSwarmFile}
              onOpenSwarmTab={handleOpenSwarmTab}
              onOpenSwarmView={handleOpenSwarmView}
              slotName="chat-swarm-dock-slot"
              className="max-w-[732px] px-3 @min-[420px]/workspace:px-4 @min-[640px]/workspace:px-6"
            />
          )}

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
