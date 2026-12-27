import * as React from "react"
import { MessageHostProvider } from "@rayu-dev/rayucode-message-ui"
import {
  agentTitle,
  isCoordinatorAgent,
  SharedSwarmView,
  type SharedSwarmActionResult,
  type SharedSwarmAgent,
  type SharedSwarmPermission,
  type SharedSwarmPermissionDecision,
  type SharedSwarmWorktree,
} from "@rayu-dev/rayucode-message-ui/swarm"
import { useQueryClient } from "@tanstack/react-query"
import { Columns2, Maximize2, X } from "lucide-react"
import { toast } from "sonner"

import { openChatIn, type ChatPlace } from "@/components/shell/chat-row-menu"
import { EngineRecoveryButton } from "@/components/shell/EngineRecoveryButton"
import { ErrorState } from "@/components/ui/error-state"
import { SwarmSkeleton } from "@/components/ui/page-skeletons"
import {
  answerPermission,
  useDesktopMessageHostAdapter,
} from "@/features/execution-trace"
import type { ActionResult } from "@/lib/action-result"
import { useAppStore } from "@/lib/app-store"

import { permissionsOfTeam } from "../../../../electron/shared/agent-permissions.js"
import {
  toSharedActionResult,
  useDesktopSwarmModelOptions,
} from "../adapter/desktop-swarm-adapter"
import { openWorktreeInVSCode } from "../api/swarm-api"
import { useSwarm } from "../hooks/use-swarm"
import type { SwarmState } from "../types"

export interface SwarmViewProps {
  /** True when mounted inside Desktop's dedicated Swarm tab (Split Beside Chat or Full Workspace Tab). */
  embedded?: boolean
  className?: string
}

/** For actions out of a menu: there is no place in the view that could show what went wrong. */
async function withToast(
  action: Promise<ActionResult<SwarmState>>
): Promise<SharedSwarmActionResult> {
  const result = toSharedActionResult(await action)
  if (!result.ok) toast.error(result.error)
  return result
}

async function openWorktree(path: string | undefined, name: string) {
  const result = path?.trim()
    ? await openWorktreeInVSCode(path)
    : { ok: false as const, error: `${name} has no folder of its own` }
  if (!result.ok) toast.error(result.error)
}

function openAgentChat(agent: SharedSwarmAgent) {
  if (!agent.sessionId) return
  const store = useAppStore.getState()
  store.setActiveSession(agent.sessionId)
  store.setActiveWorkspaceTab("chat")
  store.setActiveRoute("workspace")
}

function openFile(filePath: string, line: number) {
  useAppStore.getState().openCodeFile(filePath, line)
}

function openWorktreeChanges(worktree: SharedSwarmWorktree) {
  void openWorktree(worktree.path || worktree.file, worktree.branch)
}

async function decidePermission(
  permission: SharedSwarmPermission,
  decision: SharedSwarmPermissionDecision
): Promise<SharedSwarmActionResult> {
  const result = await answerPermission(permission, decision)
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

const HOST_BUTTON =
  "grid size-7 shrink-0 cursor-pointer place-items-center rounded-[8px] text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"

function TabButtons() {
  const isSplit = useAppStore((s) => s.swarmTab.mode === "split")
  const setSwarmTabMode = useAppStore((s) => s.setSwarmTabMode)
  const closeSwarmTab = useAppStore((s) => s.closeSwarmTab)
  const label = isSplit ? "Use the whole window" : "Show beside the chat"
  const Icon = isSplit ? Maximize2 : Columns2
  return (
    <>
      <button
        type="button"
        data-testid="swarm-tab-mode-toggle"
        aria-label={label}
        title={label}
        onClick={() => setSwarmTabMode(isSplit ? "tab" : "split")}
        className={HOST_BUTTON}
      >
        <Icon className="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        data-testid="swarm-tab-close-btn"
        aria-label="Close Swarm tab"
        title="Close"
        onClick={() => closeSwarmTab()}
        className={HOST_BUTTON}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </>
  )
}

export function SwarmView({ embedded = false, className }: SwarmViewProps) {
  const swarm = useSwarm()
  const { sharedSwarm, refetch, selectSwarm, setShowLaunchpad } = swarm
  const openPermissions = useAppStore((s) => s.pendingPermissionsBySession)
  const permissions = React.useMemo(
    () => permissionsOfTeam(sharedSwarm?.agents ?? [], openPermissions),
    [openPermissions, sharedSwarm?.agents]
  )
  const modelOptions = useDesktopSwarmModelOptions()
  const messageHost = useDesktopMessageHostAdapter({
    queryClient: useQueryClient(),
  })

  const openAgentIn = (place: ChatPlace, agent: SharedSwarmAgent) => {
    if (!agent.sessionId) return
    const main = isCoordinatorAgent(agent) ? undefined : sharedSwarm?.agents.find(isCoordinatorAgent)
    openChatIn(place, {
      sessionId: agent.sessionId,
      title: agentTitle(agent),
      ...(main?.sessionId
        ? { main: { sessionId: main.sessionId, title: sharedSwarm!.title } }
        : {}),
    })
  }

  const autoOpenSwarmTab = useAppStore((s) => s.autoOpenSwarmTab)
  const setAutoOpenSwarmTab = useAppStore((s) => s.setAutoOpenSwarmTab)
  const focusAgentId = useAppStore((s) => s.swarmTab.focusAgentId)
  const focusSeq = useAppStore((s) => s.swarmTab.focusSeq ?? 0)
  const addSeq = useAppStore((s) => s.swarmTab.addSeq ?? 0)

  return (
    <MessageHostProvider adapter={messageHost}>
      <SharedSwarmView
        swarm={sharedSwarm}
        swarms={swarm.swarms}
        permissions={permissions}
        focusedAgentId={focusAgentId}
        focusSeq={focusSeq}
        addSeq={addSeq}
        modelOptions={modelOptions}
        capabilities={swarm.capabilities}
        showLaunchpad={swarm.showLaunchpad}
        isLoading={swarm.isLoading && !sharedSwarm}
        isError={swarm.isError && !sharedSwarm}
        errorMessage={swarm.error?.message}
        isSpawning={swarm.isSpawning}
        openWorktreeLabel="VS Code"
        headerExtraSlot={embedded ? <TabButtons /> : undefined}
        autoOpenSwarmTab={autoOpenSwarmTab}
        onToggleAutoOpenSwarmTab={setAutoOpenSwarmTab}
        loadingFallback={<SwarmSkeleton />}
        errorFallback={
          <div className="mx-auto w-full max-w-[1120px] px-[26px] py-5">
            <ErrorState
              title="Unable to load Swarm orchestration state"
              description={
                swarm.error?.message ??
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
          if (launchedSwarmId) selectSwarm(launchedSwarmId)
        }}
        onDecidePermission={decidePermission}
        onRenameSwarm={async (label) =>
          toSharedActionResult(await swarm.renameSwarm(label))
        }
        onSpawnWorker={async (input) =>
          toSharedActionResult(await swarm.spawnWorker(input))
        }
        onResumeAgent={(agentId) => withToast(swarm.resumeAgent(agentId))}
        onStopAgent={(agentId) => withToast(swarm.stopAgent(agentId))}
        onSalvageAgent={(agentId) => withToast(swarm.salvageAgent(agentId))}
        onStopAll={() => withToast(swarm.stopAll())}
        onResumeAll={() => withToast(swarm.resumeAll())}
        onSendDm={async (agentId, message) =>
          toSharedActionResult(await swarm.sendDm(agentId, message))
        }
        onBroadcastPlan={async (message) =>
          toSharedActionResult(await swarm.broadcastPlan(message))
        }
        onDecidePlan={async (proposalId, decision) =>
          toSharedActionResult(await swarm.decidePlan(proposalId, decision))
        }
        onOpenReadFile={openFile}
        onOpenAgentWorktree={(agent) =>
          openWorktree(agent.worktreePath, agent.name)
        }
        onOpenAgentChat={openAgentChat}
        onOpenAgentInNewTab={(agent) => openAgentIn("tab", agent)}
        onOpenAgentInNewWindow={(agent) => openAgentIn("window", agent)}
        onInspectWorktreeDiff={openWorktreeChanges}
        className={className}
      />
    </MessageHostProvider>
  )
}
