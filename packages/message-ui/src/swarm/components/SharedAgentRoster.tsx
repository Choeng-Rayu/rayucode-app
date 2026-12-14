import { cn } from "../../helpers/cn";
import { UiScrollArea } from "../../primitives";
import { resolveAgentAnimalIdentity } from "../animalIdentity";
import {
  getAgentStateDotClass,
  getAgentStateTextClass,
  isCoordinatorAgent,
} from "../helpers";
import type { SharedSwarmAgent } from "../types";

export interface SharedAgentRosterProps {
  agents: readonly SharedSwarmAgent[];
  selectedAgentId: string;
  onSelectAgent: (agentId: string) => void;
  onHoverAgent?: (agentId: string) => void;
  className?: string;
}

function formatLaneSummary(agent: SharedSwarmAgent): string {
  if (agent.todoLane.length > 0 && !isCoordinatorAgent(agent)) {
    const done = agent.todoLane.filter((item) => item.status === "done").length;
    return `${done}/${agent.todoLane.length} todos`;
  }
  return agent.laneProgressLabel;
}

export function SharedAgentRoster({
  agents,
  selectedAgentId,
  onSelectAgent,
  onHoverAgent,
  className,
}: SharedAgentRosterProps) {
  return (
    <section
      data-slot="agent-roster"
      data-testid="agent-roster"
      aria-label="Swarm roster"
      className={cn(
        "rayu-card-bevel overflow-hidden rounded-[14px] bg-pane",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-3.5 py-2.5 text-xs font-medium text-muted-ink">
        <span>Agents</span>
        <span className="font-mono text-[11px] text-faint tabular-nums">
          {agents.length}
        </span>
      </div>

      <UiScrollArea className="max-h-[540px]">
        {agents.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-muted-ink">
            No active swarm workers. Click{" "}
            <span className="font-medium text-ink">Spawn worker</span> above to
            launch a parallel agent.
          </div>
        ) : (
          <div role="list" className="divide-y divide-hairline">
            {agents.map((agent) => {
              const isSelected = agent.id === selectedAgentId;
              const animal = resolveAgentAnimalIdentity(agent);
              const showDistinctWorktree =
                agent.worktree &&
                agent.worktree !== "root" &&
                agent.worktree !== agent.role;

              return (
                <button
                  key={agent.id}
                  type="button"
                  role="listitem"
                  data-slot="agent-roster-row"
                  data-testid={`select-agent-${agent.id}`}
                  data-agent-id={agent.id}
                  data-selected={isSelected ? "true" : "false"}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelectAgent(agent.id)}
                  onMouseEnter={() => onHoverAgent?.(agent.id)}
                  className={cn(
                    "flex w-full cursor-pointer flex-col gap-1.5 border-l-2 px-3.5 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isSelected
                      ? "border-l-brand bg-active"
                      : "border-l-transparent hover:bg-hover",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        getAgentStateDotClass(agent.state),
                      )}
                    />
                    {animal && (
                      <span
                        aria-hidden="true"
                        data-slot="roster-animal-emoji"
                        data-animal={animal.key}
                        title={`${animal.label} · @${agent.name}`}
                        className="inline-flex shrink-0 items-center text-[13px] leading-none"
                      >
                        {animal.emoji}
                      </span>
                    )}
                    <span className="truncate font-mono text-[13px] font-semibold text-ink">
                      {agent.name}
                    </span>

                    <span className="max-w-[130px] truncate rounded-full border border-hairline bg-inset px-[7px] py-px text-[11px] text-muted-ink">
                      {agent.role}
                    </span>

                    {showDistinctWorktree && (
                      <span className="max-w-[120px] truncate rounded-full border border-hairline bg-inset px-[7px] py-px font-mono text-[10.5px] text-muted-ink">
                        {agent.worktree}
                      </span>
                    )}

                    <span
                      className={cn(
                        "ml-auto shrink-0 font-mono text-[11px]",
                        getAgentStateTextClass(agent.state),
                      )}
                    >
                      {agent.state}
                    </span>
                  </div>

                  <div className="truncate text-[12.5px] leading-[1.4] text-body">
                    {agent.task}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-ink tabular-nums">
                    <span className="rounded-sm bg-inset px-1.5 py-px text-[10.5px] text-body">
                      {agent.model}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatLaneSummary(agent)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{agent.duration}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </UiScrollArea>
    </section>
  );
}
