import * as React from "react";
import {
  AppWindow,
  CircleStop,
  Ellipsis,
  Pencil,
  Play,
  Plus,
  Sparkles,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton, UiDropdownMenu, type UiDropdownItem } from "../../primitives";
import { MOOD_WORDS, type SwarmMood } from "../agents";
import type { SharedSwarmActionResult, SharedSwarmSummary } from "../types";
import { IconButton, PausedSign, ToneSign } from "./AgentParts";

function MenuLabel({ icon: Icon, children }: { icon?: typeof Pencil; children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {Icon ? (
        <Icon className="size-3.5 shrink-0 text-muted-ink" aria-hidden="true" />
      ) : (
        <span className="w-3.5 shrink-0" />
      )}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

function MoodSign({ mood }: { mood: SwarmMood }) {
  if (mood === "paused" || mood === "stopped") return <PausedSign />;
  return <ToneSign tone={mood === "you" ? "you" : mood === "working" ? "working" : "done"} />;
}

export interface SwarmHeaderProps {
  title: string;
  /** Unset while there is no swarm yet. */
  mood?: SwarmMood;
  /** What the host adds next to the menu: full tab, close. */
  hostSlot?: React.ReactNode;
  swarmId?: string;
  swarms?: readonly SharedSwarmSummary[];
  /** Cost, cache and plan, as a line at the end of the menu. */
  facts?: string;
  opensByItself?: boolean;
  /** Agents that can be stopped, or can go on when none is working. */
  workingCount?: number;
  canResumeCount?: number;
  isBusy?: boolean;
  onRename?: (name: string) => Promise<SharedSwarmActionResult>;
  onAddAgent?: () => void;
  onStopAll?: () => void;
  onResumeAll?: () => void;
  onToggleOpensByItself?: (enabled: boolean) => void;
  onSelectSwarm?: (swarmId: string) => void;
  onNewSwarm?: () => void;
}

/** One line: what this is, how it is going, and one menu for everything rare. */
export function SwarmHeader({
  title,
  mood,
  hostSlot,
  swarmId,
  swarms = [],
  facts,
  opensByItself,
  workingCount = 0,
  canResumeCount = 0,
  isBusy = false,
  onRename,
  onAddAgent,
  onStopAll,
  onResumeAll,
  onToggleOpensByItself,
  onSelectSwarm,
  onNewSwarm,
}: SwarmHeaderProps) {
  const [name, setName] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [namedSwarm, setNamedSwarm] = React.useState(swarmId);
  if (namedSwarm !== swarmId) {
    setNamedSwarm(swarmId);
    setName(null);
    setError(null);
  }
  const endRename = () => {
    setName(null);
    setError(null);
  };
  const saveName = async (event: React.FormEvent) => {
    event.preventDefault();
    const next = name?.trim();
    if (!next || next === title || !onRename) return endRename();
    try {
      const result = await onRename(next);
      if (result.ok) endRename();
      else setError(result.error);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The name was not saved.");
    }
  };

  const others = swarms.filter((swarm) => swarm.swarmId !== swarmId);
  const items: UiDropdownItem[] = [];
  if (onRename) {
    items.push({
      id: "rename",
      testId: "swarm-rename-btn",
      label: <MenuLabel icon={Pencil}>Rename</MenuLabel>,
      onSelect: () => setName(title),
    });
  }
  if (onAddAgent) {
    items.push({
      id: "add",
      testId: "swarm-toggle-spawn-btn",
      label: <MenuLabel icon={Plus}>Add an agent</MenuLabel>,
      onSelect: onAddAgent,
    });
  }
  if (onStopAll && (workingCount > 0 || !onResumeAll || canResumeCount === 0)) {
    items.push({
      id: "stop",
      testId: "swarm-pause-all-btn",
      disabled: isBusy || workingCount === 0,
      label: <MenuLabel icon={CircleStop}>Stop all agents</MenuLabel>,
      onSelect: onStopAll,
    });
  } else if (onResumeAll && canResumeCount > 0) {
    items.push({
      id: "resume",
      testId: "swarm-resume-all-btn",
      disabled: isBusy,
      label: <MenuLabel icon={Play}>Let all agents go on</MenuLabel>,
      onSelect: onResumeAll,
    });
  }
  if (typeof opensByItself === "boolean" && onToggleOpensByItself) {
    items.push({
      id: "auto-open",
      testId: "swarm-auto-open-toggle",
      startsGroup: items.length > 0,
      checked: opensByItself,
      label: <MenuLabel icon={AppWindow}>Open by itself when agents start</MenuLabel>,
      onSelect: () => onToggleOpensByItself(!opensByItself),
    });
  }
  if (onSelectSwarm && others.length > 0) {
    items.push({ id: "others", startsGroup: true, label: "Other swarms" });
    for (const other of others) {
      items.push({
        id: other.swarmId,
        testId: `switch-swarm-${other.swarmId}`,
        label: (
          <>
            <MenuLabel>{other.title}</MenuLabel>
            <span className="ml-3 shrink-0 text-[11px] text-muted-ink">
              {other.memberCount} {other.memberCount === 1 ? "agent" : "agents"}
            </span>
          </>
        ),
        onSelect: () => onSelectSwarm(other.swarmId),
      });
    }
  }
  if (onNewSwarm) {
    items.push({
      id: "new",
      testId: "open-launchpad-menu-item",
      startsGroup: others.length === 0,
      label: <MenuLabel icon={Sparkles}>New swarm</MenuLabel>,
      onSelect: onNewSwarm,
    });
  }
  if (facts) items.push({ id: "facts", testId: "swarm-facts", startsGroup: true, label: facts });

  return (
    <header
      data-slot="swarm-header"
      data-testid="swarm-header"
      className="rayu-panel-header flex min-h-[46px] shrink-0 items-center gap-1 border-b border-hairline bg-canvas py-1 pr-2 pl-4"
    >
      {name === null ? (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <h1 title={title} className="m-0 min-w-0 truncate text-[14px] font-semibold text-ink">
            {title}
          </h1>
          {mood && (
            <span
              data-testid="swarm-mood"
              data-mood={mood}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium",
                mood === "you" ? "text-warn" : mood === "working" ? "text-brand-text" : "text-muted-ink",
              )}
            >
              <MoodSign mood={mood} />
              {MOOD_WORDS[mood]}
            </span>
          )}
        </div>
      ) : (
        <form
          onSubmit={(event) => void saveName(event)}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
        >
          <input
            autoFocus
            type="text"
            data-testid="swarm-rename-input"
            aria-label="Name of the swarm"
            aria-invalid={Boolean(error)}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              endRename();
            }}
            className={cn(
              "h-8 min-w-0 flex-1 rounded-[8px] border bg-inset px-2.5 text-[13px] text-ink focus:outline-none",
              error ? "border-danger" : "border-brand",
            )}
          />
          <UiButton type="submit" variant="primary">
            Save
          </UiButton>
          <UiButton variant="ghost" onClick={endRename}>
            Cancel
          </UiButton>
          {error && (
            <p role="alert" data-testid="swarm-rename-error" className="m-0 w-full text-[11.5px] text-danger">
              {error}
            </p>
          )}
        </form>
      )}
      {items.length > 0 && name === null && (
        <UiDropdownMenu
          label="Swarm"
          items={items}
          menuClassName="max-h-[min(440px,70vh)] w-[270px] overflow-y-auto"
          trigger={({ open, toggle }) => (
            <IconButton
              label="More about this swarm"
              data-testid="swarm-menu"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={toggle}
              className={cn(open && "bg-active text-ink")}
            >
              <Ellipsis className="size-4" aria-hidden="true" />
            </IconButton>
          )}
        />
      )}
      {hostSlot}
    </header>
  );
}
