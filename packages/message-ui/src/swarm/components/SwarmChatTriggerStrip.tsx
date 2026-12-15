import * as React from "react";
import {
  formatSwarmElapsed,
  isSwarmAgentActiveStatus,
  summarizeSwarmActivity,
  type SwarmActivityModel,
  type SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";
import { ArrowUpRight, MessageSquare, Network, Sparkles } from "lucide-react";

import { cn } from "../../helpers/cn";
import { RayuProcessingMark } from "../../helpers/RayuProcessingMark";
import { resolveAgentAnimalIdentity } from "../animalIdentity";
import type { SwarmTabOpenOptions } from "../types";

export interface SwarmChatTriggerStripProps {
  sessionId?: string | null;
  model: SwarmActivityModel | null | undefined;
  isTurnLive?: boolean;
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  onOpenSwarmView?: () => void;
  variant?: "inline" | "dock";
  className?: string;
}

function getAgentChipTone(agent: SwarmAgentNode): string {
  if (isSwarmAgentActiveStatus(agent.status)) {
    return agent.kind === "subagent" || agent.kind === "review" || agent.kind === "judge"
      ? "border-info/40 bg-info-soft text-info"
      : "border-brand/40 bg-brand-softer text-brand-text";
  }
  if (agent.status === "failed" || agent.status === "crashed") {
    return "border-danger/40 bg-danger-soft text-danger";
  }
  if (agent.status === "blocked") {
    return "border-warn/40 bg-warn-soft text-warn";
  }
  return "border-hairline bg-inset text-muted-ink";
}

/**
 * Lightweight (~40px) single-row clickable trigger rendered inside chat turns
 * or as a compact bottom dock. Replaces heavy auto-expanded inline swarm cards
 * so chat stays fast and clean while giving 1-click jump into the dedicated
 * Virtual Swarm Tab (focused on any clicked agent or subagent).
 */
export const SwarmChatTriggerStrip = React.memo(function SwarmChatTriggerStrip({
  sessionId,
  model,
  isTurnLive = false,
  onOpenSwarmTab,
  onOpenSwarmView,
  variant = "inline",
  className,
}: SwarmChatTriggerStripProps) {
  const nonCoordinators = React.useMemo(
    () => (model?.agents ?? []).filter((a) => a.kind !== "coordinator"),
    [model?.agents],
  );

  const summary = React.useMemo(
    () => summarizeSwarmActivity(model),
    [model],
  );

  if (!model || nonCoordinators.length === 0) {
    return null;
  }

  const latestTalk =
    model.messages.length > 0
      ? model.messages[model.messages.length - 1]
      : undefined;
  const latestTalkText = latestTalk
    ? `${latestTalk.fromName} -> ${latestTalk.toName}: ${latestTalk.tldr || latestTalk.body}`
    : undefined;
  const isRunning = summary.hasActiveWork || (isTurnLive && summary.runningCount > 0);
  const visibleChips = nonCoordinators.slice(0, 3);
  const extraCount = Math.max(0, nonCoordinators.length - visibleChips.length);
  const isSubagentOnly =
    summary.workerCount === 0 && summary.subagentCount > 0;

  const openTab = (focusAgentId?: string) => {
    if (onOpenSwarmTab) {
      onOpenSwarmTab({
        swarmId: model.swarmId,
        sessionId: sessionId ?? model.rootSessionId ?? undefined,
        focusAgentId,
        preserveFocus: false,
        activity: model,
      });
      return;
    }
    onOpenSwarmView?.();
  };

  return (
    <div
      data-slot={
        variant === "dock" ? "swarm-chat-dock-strip" : "swarm-chat-trigger-strip"
      }
      data-testid={
        variant === "dock" ? "swarm-live-dock" : "swarm-chat-trigger-strip"
      }
      data-active={isRunning ? "true" : "false"}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-2 rounded-[12px] border px-3 py-1.5 text-[12px] transition-colors",
        isRunning
          ? "border-brand/35 bg-pane shadow-bevel-surface"
          : "border-hairline bg-pane/80",
        className,
      )}
    >
      {/* Primary clickable summary button */}
      <button
        type="button"
        data-testid={
          variant === "dock"
            ? "swarm-live-dock-open-tab"
            : "swarm-trigger-open-tab"
        }
        onClick={() => openTab()}
        className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {isRunning ? (
          <RayuProcessingMark animated className="size-3.5 shrink-0" />
        ) : isSubagentOnly ? (
          <Sparkles className="size-3.5 shrink-0 text-info" aria-hidden="true" />
        ) : (
          <Network
            className="size-3.5 shrink-0 text-brand-text"
            aria-hidden="true"
          />
        )}
        <span className="truncate font-medium text-ink">
          {summary.headline ||
            `${nonCoordinators.length} ${isSubagentOnly ? "subagents" : "agents"}`}
        </span>
      </button>

      {/* Up to 3 clickable agent/subagent chips */}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {visibleChips.map((agent) => {
          const animal = resolveAgentAnimalIdentity(agent);
          return (
            <button
              key={agent.id || agent.name}
              type="button"
              data-testid={`swarm-trigger-agent-${agent.name}`}
              onClick={() => openTab(agent.id || agent.sessionId || agent.name)}
              title={`Open ${agent.name} in Swarm tab`}
              className={cn(
                "inline-flex max-w-[140px] cursor-pointer items-center gap-1 rounded-full border px-2 py-px font-mono text-[11px] transition-colors hover:border-premium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                getAgentChipTone(agent),
              )}
            >
              {animal && (
                <span
                  aria-hidden="true"
                  data-slot="chip-animal-emoji"
                  data-animal={animal.key}
                  className="inline-flex shrink-0 items-center text-[11.5px] leading-none"
                >
                  {animal.emoji}
                </span>
              )}
              <span className="truncate">@{agent.name}</span>
            </button>
          );
        })}
        {extraCount > 0 && (
          <span className="font-mono text-[10.5px] text-muted-ink">
            +{extraCount}
          </span>
        )}
      </div>

      {/* Latest inter-agent talk whisper */}
      {latestTalkText && (
        <button
          type="button"
          data-testid="swarm-trigger-latest-talk"
          onClick={() => openTab(latestTalk?.fromId || latestTalk?.fromName)}
          className="hidden min-w-0 flex-1 cursor-pointer items-center gap-1.5 truncate text-left text-[11.5px] text-muted-ink transition-colors hover:text-body sm:inline-flex"
        >
          <MessageSquare className="size-3 shrink-0 text-faint" aria-hidden="true" />
          <span className="truncate">{latestTalkText}</span>
        </button>
      )}

      <span className="ml-auto flex shrink-0 items-center gap-2">
        {summary.elapsedSecs > 0 && (
          <span className="font-mono text-[11px] text-faint tabular-nums">
            {formatSwarmElapsed(summary.elapsedSecs)}
          </span>
        )}

        <button
          type="button"
          data-testid="swarm-open-tab-btn"
          onClick={() => openTab()}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isRunning
              ? "border-brand/45 bg-brand-softer text-brand-text hover:bg-brand/20"
              : "border-hairline-strong bg-inset text-ink hover:border-brand/50 hover:bg-brand-softer hover:text-brand-text",
          )}
        >
          <span>Open Swarm Tab</span>
          <ArrowUpRight className="size-3" aria-hidden="true" />
        </button>
      </span>
    </div>
  );
});
