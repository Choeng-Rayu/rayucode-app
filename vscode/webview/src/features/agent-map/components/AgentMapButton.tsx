import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NavGlyph } from "@/components/ui/rayu-symbols";
import { useAppStore } from "@/lib/app-store";

import { useAgentMap } from "../hooks/useAgentMap";

/** Count of working agents and background tasks. Hidden while there are none. */
export function AgentMapButton() {
  const { agents, tasks, activeCount } = useAgentMap();
  const setAgentMapOpen = useAppStore((s) => s.setAgentMapOpen);
  if (activeCount === 0) return null;

  const parts = [
    agents.length > 0
      ? `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`
      : null,
    tasks.length > 0
      ? `${tasks.length} background ${tasks.length === 1 ? "task" : "tasks"}`
      : null,
  ].filter(Boolean);
  const summary = parts.join(", ");

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Open agent map (${summary})`}
          data-testid="agent-map-button"
          onClick={() => setAgentMapOpen(true)}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-brand/30 bg-brand-soft px-1.5 font-mono text-[10.5px] font-semibold text-brand-text tabular-nums transition-colors hover:border-brand/50"
        >
          <NavGlyph icon="processes" className="size-3" />
          <span>{activeCount}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{summary} working</TooltipContent>
    </Tooltip>
  );
}
