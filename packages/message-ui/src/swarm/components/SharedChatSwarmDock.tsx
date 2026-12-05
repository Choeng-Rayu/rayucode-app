import type {
  SwarmActivityModel,
  SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";
import { SwarmLiveDock } from "@rayu-dev/rayucode-ui/swarm";

import { cn } from "../../helpers/cn";

export interface SharedChatSwarmDockProps {
  sessionId?: string | null;
  model: SwarmActivityModel | null | undefined;
  canControlLifecycle?: boolean;
  isMutating?: boolean;
  onStopAgent?: (agent: SwarmAgentNode) => void | Promise<void>;
  onResumeAgent?: (agent: SwarmAgentNode) => void | Promise<void>;
  onOpenFile?: (filePath: string) => void;
  onOpenSwarmView?: () => void;
  slotName?: string;
  className?: string;
}

/**
 * Shared bottom chat dock for active subagent/swarm activity, consumed by both
 * RayuCode Desktop (`ChatStream`) and RayuCode for VS Code (`ChatWorkspaceView`).
 */
export function SharedChatSwarmDock({
  sessionId,
  model,
  canControlLifecycle = true,
  isMutating = false,
  onStopAgent,
  onResumeAgent,
  onOpenFile,
  onOpenSwarmView,
  slotName = "chat-swarm-dock-slot",
  className,
}: SharedChatSwarmDockProps) {
  if (!model || !model.agents.some((a) => a.kind !== "coordinator")) {
    return null;
  }

  return (
    <div
      data-slot={slotName}
      className={cn("mx-auto w-full shrink-0 pb-2", className)}
    >
      <SwarmLiveDock
        sessionId={sessionId}
        model={model}
        canControlLifecycle={canControlLifecycle}
        isMutating={isMutating}
        onStopAgent={onStopAgent}
        onResumeAgent={onResumeAgent}
        onOpenFile={onOpenFile}
        onOpenSwarmView={onOpenSwarmView}
      />
    </div>
  );
}
