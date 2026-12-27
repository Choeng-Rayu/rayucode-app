import * as React from "react";
import {
  isSwarmAgentActiveStatus,
  type SwarmActivityModel,
  type SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";
import { Check, CircleStop, Hand, TriangleAlert } from "lucide-react";

import { cn } from "../../helpers/cn";
import { RayuProcessingMark } from "../../helpers/RayuProcessingMark";
import { firstLine } from "../agent-text";
import { agentName, teamWords, type TeamCounts } from "../agents";
import { extractSessionAnimalName, resolveAgentAnimalIdentity } from "../animalIdentity";
import { hasNotStarted } from "../normalize";
import type { SwarmTabOpenOptions } from "../types";

const CHIPS_SHOWN = 6;

type ChipState = "working" | "you" | "failed" | "notStarted" | "stopped" | "done";

export interface SwarmChatTriggerStripProps {
  sessionId?: string | null;
  model: SwarmActivityModel | null | undefined;
  /** Names of the agents that wait for an answer of the user, as the engine calls them. */
  waitingAgents?: readonly string[];
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  variant?: "inline" | "dock";
  className?: string;
}

function chipState(agent: SwarmAgentNode, waiting: ReadonlySet<string>): ChipState {
  if (hasNotStarted(agent)) return "notStarted";
  if (agent.status === "failed" || agent.status === "crashed") return "failed";
  if (agent.status === "stopped") return "stopped";
  if (!isSwarmAgentActiveStatus(agent.status)) return "done";
  const animal = extractSessionAnimalName(agent.sessionId) ?? "";
  return waiting.has(agent.name.toLowerCase()) || waiting.has(animal) ? "you" : "working";
}

function ChipSign({ state, emoji }: { state: ChipState; emoji?: string }) {
  if (state === "you") return <Hand className="size-3 shrink-0" aria-hidden="true" />;
  if (state === "failed" || state === "notStarted") {
    return <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />;
  }
  if (state === "stopped") return <CircleStop className="size-3 shrink-0" aria-hidden="true" />;
  if (state === "done") return <Check className="size-3 shrink-0" aria-hidden="true" />;
  return emoji ? (
    <span aria-hidden="true" data-slot="chip-animal-emoji" className="text-[12px] leading-none">
      {emoji}
    </span>
  ) : null;
}

const CHIP_WORDS: Readonly<Record<ChipState, string>> = {
  working: "working",
  you: "needs you",
  failed: "failed",
  notStarted: "could not be started",
  stopped: "stopped",
  done: "done",
};

/**
 * The team of agents in the chat: how it is going in one line, the agents as
 * chips, and the way to the board. A click on a chip opens that agent there.
 */
export const SwarmChatTriggerStrip = React.memo(function SwarmChatTriggerStrip({
  sessionId,
  model,
  waitingAgents,
  onOpenSwarmTab,
  variant = "inline",
  className,
}: SwarmChatTriggerStripProps) {
  const agents = (model?.agents ?? []).filter((agent) => agent.kind !== "coordinator");
  if (!model || agents.length === 0) return null;

  const waiting = new Set((waitingAgents ?? []).map((name) => name.toLowerCase()));
  const chips = agents.map((agent) => ({ agent, state: chipState(agent, waiting) }));
  const counts: TeamCounts = {
    total: agents.length,
    working: 0,
    you: 0,
    failed: 0,
    notStarted: 0,
    stopped: 0,
    done: 0,
  };
  for (const { state } of chips) counts[state] += 1;
  // Whoever needs the user must not be the one that is hidden behind "+2".
  chips.sort((a, b) => Number(b.state === "you") - Number(a.state === "you"));
  const shown = chips.slice(0, chips.length > CHIPS_SHOWN + 1 ? CHIPS_SHOWN : CHIPS_SHOWN + 1);
  const isRunning = counts.working + counts.you > 0;

  const open = (focusAgentId?: string) =>
    onOpenSwarmTab?.({
      swarmId: model.swarmId,
      sessionId: sessionId ?? model.rootSessionId ?? undefined,
      focusAgentId,
      preserveFocus: false,
      activity: model,
    });

  return (
    <section
      aria-label="Agents"
      data-slot={variant === "dock" ? "swarm-chat-dock-strip" : "swarm-chat-trigger-strip"}
      data-testid={variant === "dock" ? "swarm-live-dock" : "swarm-chat-trigger-strip"}
      data-active={isRunning ? "true" : "false"}
      className={cn("flex flex-col gap-2 rounded-[12px] border border-hairline bg-pane px-3 py-2.5", className)}
    >
      <div className="flex min-w-0 items-center gap-3">
        <p
          data-testid="swarm-team-words"
          className="m-0 flex min-w-0 flex-1 items-center gap-2 text-[13px] leading-[1.4] font-medium text-ink"
        >
          {counts.you > 0 ? (
            <Hand className="size-3.5 shrink-0 text-warn" aria-hidden="true" />
          ) : isRunning ? (
            <RayuProcessingMark className="size-3.5 shrink-0" />
          ) : null}
          <span className="min-w-0 [text-wrap:balance]">{teamWords(counts)}</span>
        </p>
        <button
          type="button"
          data-testid="swarm-open-tab-btn"
          onClick={() => open()}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-[8px] border border-hairline-strong bg-raised px-2.5 text-[12px] font-medium text-ink transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Open board
        </button>
      </div>
      <ul className="m-0 flex list-none flex-wrap items-center gap-1 p-0">
        {shown.map(({ agent, state }) => {
          const title = firstLine(agent.taskLabel ?? agentName(agent), 48);
          return (
            <li key={agent.id || agent.name} className="min-w-0">
              <button
                type="button"
                data-testid={`swarm-trigger-agent-${agent.name}`}
                data-state={state}
                aria-label={`${title}, ${CHIP_WORDS[state]}`}
                title={`${title}, ${CHIP_WORDS[state]}`}
                onClick={() => open(agent.id || agent.sessionId || agent.name)}
                className={cn(
                  "inline-flex h-6 max-w-[170px] min-w-0 cursor-pointer items-center gap-1.5 rounded-[7px] border px-2 text-[12px] transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  state === "you"
                    ? "border-warn/50 text-warn"
                    : state === "failed" || state === "notStarted"
                      ? "border-danger/40 text-danger"
                      : state === "working"
                        ? "border-hairline-strong text-body"
                        : "border-hairline text-muted-ink",
                )}
              >
                <ChipSign state={state} emoji={resolveAgentAnimalIdentity(agent)?.emoji} />
                <span className="truncate">{title}</span>
              </button>
            </li>
          );
        })}
        {chips.length > shown.length && (
          <li className="px-1 text-[12px] text-muted-ink">+{chips.length - shown.length}</li>
        )}
      </ul>
    </section>
  );
});
