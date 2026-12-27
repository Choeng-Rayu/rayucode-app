import { MessageHostProvider } from "@rayu-dev/rayucode-message-ui";
import {
  agentTitle,
  SharedSwarmView,
  type SharedSwarmActionResult,
  type SharedSwarmAgent,
  type SharedSwarmCapabilities,
  type SharedSwarmWorktree,
} from "@rayu-dev/rayucode-message-ui/swarm";
import { Maximize2 } from "lucide-react";
import { toast } from "sonner";

import { ErrorState, SwarmSkeleton } from "@/components/ui";
import { useVsCodeMessageHostAdapter } from "@/features/chat";
import { callRpc, postToHost, useAppStore } from "@/lib";
import { requireOperation, useOperationAvailable } from "@/lib/operation-result";

import { useSwarm } from "../hooks/useSwarm";

/** For actions out of a menu: there is no place in the view that could show what went wrong. */
async function withToast(action: Promise<SharedSwarmActionResult>): Promise<SharedSwarmActionResult> {
  const result = await action;
  if (!result.ok) toast.error(result.error);
  return result;
}

function openFile(path: string, line: number) {
  postToHost({ type: "rayucode.editor.openFile", path, line });
}

function openChanges({ path }: SharedSwarmWorktree) {
  if (path) postToHost({ type: "rayucode.editor.openDiff", path, scope: "git" });
}

async function openWorktree({ worktreePath: path }: SharedSwarmAgent) {
  // It says by itself what went wrong.
  if (path) await requireOperation(callRpc("swarm.worktreeOpen", { path })).catch(() => {});
}

function openAgentTab(agent: SharedSwarmAgent, newWindow = false) {
  if (!agent.sessionId) return;
  postToHost({
    type: "rayucode.ui.openChatTab",
    sessionId: agent.sessionId,
    title: agentTitle(agent),
    ...(newWindow ? { newWindow } : {}),
  });
}

function openAgentChat(agent: SharedSwarmAgent) {
  if (!agent.sessionId) return;
  const { surface, openChat } = useAppStore.getState();
  // The Swarm tab has no chat of its own, and the main chat stays where it is.
  if (surface === "swarmTab") openAgentTab(agent);
  else openChat(agent.sessionId, agentTitle(agent));
}

export interface SwarmViewProps {
  className?: string;
}

export function SwarmView({ className }: SwarmViewProps) {
  const surface = useAppStore((s) => s.surface);
  const swarmFocus = useAppStore((s) => s.swarmFocus);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const autoOpenSwarmTab = useAppStore((s) => s.autoOpenSwarmTab);
  const setAutoOpenSwarmTab = useAppStore((s) => s.setAutoOpenSwarmTab);
  const swarm = useSwarm();
  const { swarm: state, selectSwarm, setShowLaunchpad } = swarm;
  const chatId = swarmFocus?.sessionId ?? activeSessionId ?? undefined;
  const messageHost = useVsCodeMessageHostAdapter({ sessionId: chatId });

  const canSpawn = useOperationAvailable("swarm.spawn");
  const canPauseAll = useOperationAvailable("swarm.pauseAll");
  const canStopAgent = useOperationAvailable("swarm.kill");
  const canSalvage = useOperationAvailable("swarm.salvage");
  const canDm = useOperationAvailable("swarm.dm");
  const canBroadcast = useOperationAvailable("swarm.broadcast");
  const canDecidePlan = useOperationAvailable("swarm.planDecide");
  const canRename = useOperationAvailable("swarm.setLabel");
  const capabilities: SharedSwarmCapabilities = {
    canSpawn,
    canPauseAll,
    canStopAgent,
    canSalvage,
    canDm,
    canBroadcast,
    canDecidePlan,
  };

  const openOwnTab = () =>
    postToHost({
      type: "rayucode.ui.openSwarmTab",
      ...(state && state.swarmId !== "idle" ? { swarmId: state.swarmId } : {}),
      ...(chatId ? { sessionId: chatId } : {}),
      preserveFocus: false,
    });

  return (
    <MessageHostProvider adapter={messageHost}>
      <SharedSwarmView
        swarm={state}
        swarms={swarm.swarms}
        permissions={swarm.permissions}
        focusedAgentId={swarmFocus?.focusAgentId}
        focusSeq={swarmFocus?.focusSeq}
        modelOptions={swarm.modelOptions}
        capabilities={capabilities}
        showLaunchpad={swarm.showLaunchpad}
        isLoading={swarm.isLoading && !state}
        isError={swarm.isError && !state}
        errorMessage={swarm.error?.message}
        isSpawning={swarm.isSpawning}
        openWorktreeLabel="New window"
        loadingFallback={<SwarmSkeleton />}
        errorFallback={
          <div className="mx-auto w-full max-w-[1120px] px-[26px] py-5">
            <ErrorState
              title="Unable to load Swarm orchestration state"
              description={
                swarm.error?.message ??
                "The local RayuCode daemon did not return an active swarm snapshot."
              }
              onRetry={swarm.refetch}
            />
          </div>
        }
        headerExtraSlot={
          surface === "swarmTab" ? undefined : (
            <button
              type="button"
              data-testid="swarm-expand-editor-btn"
              aria-label="Open in a tab of its own"
              title="Open in a tab of its own"
              onClick={openOwnTab}
              className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[8px] text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Maximize2 className="size-3.5" aria-hidden="true" />
            </button>
          )
        }
        autoOpenSwarmTab={autoOpenSwarmTab}
        onToggleAutoOpenSwarmTab={setAutoOpenSwarmTab}
        onRefetch={swarm.refetch}
        onSelectSwarm={selectSwarm}
        onShowLaunchpad={setShowLaunchpad}
        onInspectAgent={swarm.inspectAgent}
        onSpawnWorker={swarm.spawnWorker}
        onLaunchComplete={(launchedSwarmId) => {
          if (launchedSwarmId) selectSwarm(launchedSwarmId);
          else setShowLaunchpad(false);
        }}
        onDecidePermission={swarm.decidePermission}
        onRenameSwarm={canRename ? swarm.renameSwarm : undefined}
        onResumeAgent={(agentId) => withToast(swarm.resumeAgent(agentId))}
        onStopAgent={(agentId) => withToast(swarm.stopAgent(agentId))}
        onSalvageAgent={(agentId) => withToast(swarm.salvageAgent(agentId))}
        onStopAll={() => withToast(swarm.stopAll())}
        onResumeAll={() => withToast(swarm.resumeAll())}
        onSendDm={swarm.sendDm}
        onBroadcastPlan={swarm.broadcast}
        onDecidePlan={swarm.decidePlan}
        onOpenReadFile={openFile}
        onOpenAgentWorktree={openWorktree}
        onOpenAgentChat={openAgentChat}
        onOpenAgentInNewTab={openAgentTab}
        onOpenAgentInNewWindow={(agent) => openAgentTab(agent, true)}
        onInspectWorktreeDiff={openChanges}
        className={className}
      />
    </MessageHostProvider>
  );
}
