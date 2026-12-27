import type { SwarmActivityModel } from "@rayu-dev/rayucode-session-core/client";

import { cn } from "../../helpers/cn";
import type { SwarmTabOpenOptions } from "../types";
import { SwarmChatTriggerStrip } from "./SwarmChatTriggerStrip";

export interface SharedChatSwarmDockProps {
  sessionId?: string | null;
  model: SwarmActivityModel | null | undefined;
  waitingAgents?: readonly string[];
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  slotName?: string;
  className?: string;
}

/** The card of the agents above the input, for agents that no turn in view has started. */
export function SharedChatSwarmDock({
  sessionId,
  model,
  waitingAgents,
  onOpenSwarmTab,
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
        waitingAgents={waitingAgents}
        variant="dock"
        onOpenSwarmTab={onOpenSwarmTab}
      />
    </div>
  );
}
