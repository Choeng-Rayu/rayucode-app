import type {
  SwarmActivityModel,
  SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";

import { cn } from "../../helpers/cn";
import type { SwarmTabOpenOptions } from "../types";
import { SwarmChatTriggerStrip } from "./SwarmChatTriggerStrip";

export interface SharedChatSwarmDockProps {
  sessionId?: string | null;
  model: SwarmActivityModel | null | undefined;
  canControlLifecycle?: boolean;
  isMutating?: boolean;
  onStopAgent?: (agent: SwarmAgentNode) => void | Promise<void>;
  onResumeAgent?: (agent: SwarmAgentNode) => void | Promise<void>;
  onOpenFile?: (filePath: string) => void;
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  onOpenSwarmView?: () => void;
  slotName?: string;
  className?: string;
}

/**
 * Lightweight bottom chat dock for active subagent/swarm activity, consumed by
 * both RayuCode Desktop (`ChatStream`) and RayuCode for VS Code (`ChatWorkspaceView`).
 * Keeps chat light and fast (~40px single strip) while opening the full
 * Virtual Swarm Studio in a dedicated tab on click.
 */
export function SharedChatSwarmDock({
  sessionId,
  model,
  onOpenSwarmTab,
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
      <SwarmChatTriggerStrip
        sessionId={sessionId}
        model={model}
        variant="dock"
        onOpenSwarmTab={onOpenSwarmTab}
        onOpenSwarmView={onOpenSwarmView}
      />
    </div>
  );
}
