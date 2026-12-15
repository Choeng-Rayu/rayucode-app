import * as React from "react";
import { formatSwarmElapsed } from "@rayu-dev/rayucode-session-core/client";
import {
  AlertTriangle,
  Cpu,
  GitBranch,
  GripVertical,
  Sparkles,
  Wrench,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { RayuProcessingMark } from "../../helpers/RayuProcessingMark";
import { getAgentStateDotClass, isCoordinatorAgent } from "../helpers";
import type { VirtualNodeLayout } from "../layout/computeVirtualSwarmLayout";
import type { SharedSwarmAgent } from "../types";

export interface VirtualAgentWhisper {
  messageId: string;
  to: string;
  text: string;
}

export interface VirtualAgentNodeProps {
  agent: SharedSwarmAgent;
  layout: VirtualNodeLayout;
  isSelected: boolean;
  isSpotlit: boolean;
  isDimmed: boolean;
  isDragging?: boolean;
  motionPaused: boolean;
  clockTickOffsetSecs?: number;
  animalEmoji?: string;
  animalLabel?: string;
  whisper?: VirtualAgentWhisper;
  onSelect: (agentId: string) => void;
  onHover?: (agentId: string | null) => void;
  onNodePointerDown?: (
    agentId: string,
    event: React.PointerEvent<HTMLDivElement>,
  ) => void;
  onRegisterNodeEl?: (agentId: string, el: HTMLDivElement | null) => void;
}

// Single shared 1-second clock across all mounted running agent timers so ticks
// only re-render the leaf elapsed text span (0 canvas / SVG / sibling renders).
let floorClockTick = 0;
let floorClockTimer: number | null = null;
const floorClockListeners = new Set<() => void>();

function subscribeFloorClock(listener: () => void): () => void {
  floorClockListeners.add(listener);
  if (floorClockTimer === null && typeof window !== "undefined") {
    floorClockTimer = window.setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      floorClockTick += 1;
      for (const notify of floorClockListeners) {
        notify();
      }
    }, 1000);
  }
  return () => {
    floorClockListeners.delete(listener);
    if (floorClockListeners.size === 0 && floorClockTimer !== null) {
      window.clearInterval(floorClockTimer);
      floorClockTimer = null;
    }
  };
}

function getFloorClockSnapshot(): number {
  return floorClockTick;
}

function LiveElapsedTicker({ baseElapsedSecs }: { baseElapsedSecs: number }) {
  const [mountTick] = React.useState(getFloorClockSnapshot);
  const currentTick = React.useSyncExternalStore(
    subscribeFloorClock,
    getFloorClockSnapshot,
    getFloorClockSnapshot,
  );
  const delta = Math.max(0, currentTick - mountTick);
  return <>{formatSwarmElapsed(baseElapsedSecs + delta)}</>;
}

function getAccentBarClass(agent: SharedSwarmAgent): string {
  if (agent.state === "failed") return "bg-danger";
  if (agent.state === "stopped") return "bg-hairline-strong";
  if (agent.state === "blocked" || agent.state === "paused" || (agent.stalledSecs ?? 0) >= 60) {
    return "bg-warn";
  }
  if (isCoordinatorAgent(agent)) return "bg-brand";
  if (agent.kind === "subagent" || agent.kind === "review" || agent.kind === "judge") {
    return "bg-info";
  }
  const roleLower = agent.role.toLowerCase();
  if (roleLower.includes("verif") || roleLower.includes("research")) return "bg-info";
  if (roleLower.includes("review")) return "bg-warn";
  return agent.state === "running" ? "bg-brand" : "bg-hairline-strong";
}

function formatCompactTokens(tokens?: number): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

/**
 * Per-agent memoized draggable node rendered on the Virtual Agent Floor.
 * Positioned purely with GPU-composited `translate3d(...)` and tightly
 * memoized so updates or dragging of one agent never re-renders its siblings.
 */
export const VirtualAgentNode = React.memo(
  function VirtualAgentNode({
    agent,
    layout,
    isSelected,
    isSpotlit,
    isDimmed,
    isDragging = false,
    motionPaused,
    clockTickOffsetSecs,
    animalEmoji,
    animalLabel,
    whisper,
    onSelect,
    onHover,
    onNodePointerDown,
    onRegisterNodeEl,
  }: VirtualAgentNodeProps) {
    const isCoord = isCoordinatorAgent(agent);
    const isSubagent =
      agent.kind === "subagent" ||
      agent.kind === "review" ||
      agent.kind === "judge" ||
      agent.worktree === "in-process";
    const isRunning = agent.state === "running";
    const isStopped = agent.state === "stopped";
    const isStalled = isRunning && (agent.stalledSecs ?? 0) >= 60;

    const doneTodos = agent.todoLane.filter((t) => t.status === "done").length;
    const totalTodos = agent.todoLane.length;
    const todoPct =
      totalTodos > 0 ? Math.min(100, Math.round((doneTodos / totalTodos) * 100)) : null;

    const contextPct =
      agent.contextTokens && agent.contextLimit && agent.contextLimit > 0
        ? Math.min(100, Math.round((agent.contextTokens / agent.contextLimit) * 100))
        : null;

    const activeTicker =
      agent.activeToolIntent ||
      (agent.activeToolName ? `Running ${agent.activeToolName}` : "") ||
      agent.livePhase ||
      agent.task;

    return (
      <div
        ref={(el) => onRegisterNodeEl?.(agent.id, el)}
        data-slot="virtual-agent-node-wrapper"
        data-dragging={isDragging ? "true" : "false"}
        onPointerDown={(e) => onNodePointerDown?.(agent.id, e)}
        style={{
          width: layout.width,
          height: layout.height,
          transform: isDragging
            ? `translate3d(${layout.x}px, ${layout.y}px, 0) scale(1.02)`
            : `translate3d(${layout.x}px, ${layout.y}px, 0)`,
          contain: "layout style",
          willChange: isDragging ? "transform" : undefined,
        }}
        className={cn(
          "group/card absolute top-0 left-0 touch-none transition-opacity duration-150 data-[dragging=true]:z-30 data-[dragging=true]:opacity-100",
          isDragging
            ? "z-30 opacity-100"
            : isDimmed
              ? "opacity-40"
              : isStopped && !isSelected
                ? "opacity-75 hover:opacity-100"
                : "opacity-100",
        )}
      >
        {/* Live Speech Whisper pill floating above active speaker */}
        {whisper && (
          <div
            data-slot="virtual-agent-whisper"
            data-testid={`agent-whisper-${agent.id}`}
            className="pointer-events-none absolute -top-7 left-1/2 z-20 flex max-w-[240px] -translate-x-1/2 items-center gap-1 rounded-full border border-brand/40 bg-popover-solid px-2.5 py-0.5 text-[10.5px] text-ink shadow-bevel-surface"
          >
            <span className="shrink-0 font-mono text-brand-text">
              -&gt; {whisper.to}:
            </span>
            <span className="truncate text-body">{whisper.text}</span>
          </div>
        )}

        <button
          type="button"
          data-slot="virtual-agent-node"
          data-testid={`select-agent-${agent.id}`}
          data-agent-id={agent.id}
          data-agent-kind={agent.kind ?? (isCoord ? "coordinator" : "worker")}
          data-agent-state={agent.state}
          data-selected={isSelected ? "true" : "false"}
          aria-pressed={isSelected}
          aria-label={`${agent.name}, ${agent.role}, ${agent.state}. ${activeTicker}`}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(agent.id);
          }}
          onMouseEnter={() => onHover?.(agent.id)}
          onMouseLeave={() => onHover?.(null)}
          onFocus={() => onHover?.(agent.id)}
          onBlur={() => onHover?.(null)}
          className={cn(
            "group relative flex h-full w-full flex-col justify-between overflow-hidden rounded-[12px] border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-data-[dragging=true]/card:cursor-grabbing group-data-[dragging=true]/card:border-brand group-data-[dragging=true]/card:bg-raised group-data-[dragging=true]/card:shadow-rayu-2 group-data-[dragging=true]/card:ring-2 group-data-[dragging=true]/card:ring-brand/45",
            isDragging ? "cursor-grabbing" : "cursor-grab active:cursor-grabbing",
            isSubagent ? "bg-raised/95" : "bg-pane",
            isDragging
              ? "border-brand bg-raised shadow-rayu-2 ring-2 ring-brand/45"
              : isSelected
                ? "border-brand bg-active shadow-rayu-2 ring-2 ring-brand/40"
                : isSpotlit
                  ? "border-brand/75 bg-raised ring-2 ring-brand/25"
                  : isRunning && isSubagent
                    ? "border-info/45 shadow-bevel-surface ring-1 ring-info/20 hover:border-info/70 hover:bg-raised"
                    : isRunning
                      ? "border-brand/40 shadow-bevel-surface ring-1 ring-brand/15 hover:border-brand/70 hover:bg-raised"
                      : agent.state === "failed"
                        ? "border-danger/45 hover:border-danger/70 hover:bg-raised"
                        : agent.state === "paused" || agent.state === "blocked"
                          ? "border-warn/40 hover:border-warn/65 hover:bg-raised"
                          : isStopped
                            ? "border-hairline/80 bg-pane/90 hover:border-premium"
                            : "border-hairline-strong/80 hover:border-premium hover:bg-raised",
          )}
        >
          {/* Top 3px semantic accent bar */}
          <span
            aria-hidden="true"
            className={cn(
              "h-[3px] w-full shrink-0",
              getAccentBarClass(agent),
            )}
          />

          <div className="flex min-h-0 flex-1 flex-col justify-between px-3 py-2">
            {/* Row 1: Status mark + animal emoji + @name + elapsed + drag grip */}
            <div className="flex items-center gap-1.5">
              {isRunning ? (
                <RayuProcessingMark
                  animated={!motionPaused}
                  className="size-3.5 shrink-0"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    getAgentStateDotClass(agent.state),
                  )}
                />
              )}

              {animalEmoji && (
                <span
                  aria-hidden="true"
                  data-slot="agent-animal-emoji"
                  data-animal={animalLabel?.toLowerCase()}
                  title={
                    animalLabel ? `${animalLabel} · @${agent.name}` : undefined
                  }
                  className="inline-flex shrink-0 items-center text-[14px] leading-none"
                >
                  {animalEmoji}
                </span>
              )}

              <span className="truncate font-mono text-[13px] font-semibold tracking-[-0.01em] text-ink">
                @{agent.name}
              </span>

              <span className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-faint tabular-nums">
                <span>
                  {isRunning && agent.elapsedSecs !== undefined ? (
                    clockTickOffsetSecs !== undefined ? (
                      formatSwarmElapsed(agent.elapsedSecs + clockTickOffsetSecs)
                    ) : (
                      <LiveElapsedTicker
                        key={agent.elapsedSecs}
                        baseElapsedSecs={agent.elapsedSecs}
                      />
                    )
                  ) : (
                    agent.duration
                  )}
                </span>
                <GripVertical
                  aria-hidden="true"
                  className={cn(
                    "size-3 shrink-0 text-faint transition-opacity group-data-[dragging=true]/card:opacity-90",
                    isDragging
                      ? "opacity-90"
                      : "opacity-0 group-hover:opacity-65",
                  )}
                />
              </span>
            </div>

            {/* Row 2: Role badge + worktree / subagent pill + stall alert */}
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex max-w-[104px] items-center gap-1 truncate rounded-full border px-1.5 py-px text-[10px] font-medium",
                  isSubagent
                    ? "border-info/35 bg-info-soft text-info"
                    : isCoord
                      ? "border-brand/35 bg-brand-softer text-brand-text"
                      : "border-hairline bg-inset text-muted-ink",
                )}
              >
                {isSubagent && (
                  <Sparkles className="size-2.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{agent.role}</span>
              </span>

              {agent.worktree &&
                agent.worktree !== "root" &&
                agent.worktree !== "in-process" && (
                  <span className="inline-flex max-w-[92px] items-center gap-0.5 truncate font-mono text-[10px] text-muted-ink">
                    <GitBranch className="size-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{agent.worktree}</span>
                  </span>
                )}

              {(isStalled || agent.pendingAttention) && (
                <span
                  title={agent.pendingAttention ?? `No output for ${agent.stalledSecs}s`}
                  className="ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-full bg-warn-soft px-1.5 py-px text-[9.5px] font-medium text-warn"
                >
                  <AlertTriangle className="size-2.5" aria-hidden="true" />
                  <span>{isStalled ? "Stalled" : "Attn"}</span>
                </span>
              )}
            </div>

            {/* Row 3: Live tool / phase / task ticker */}
            <div
              className={cn(
                "flex items-center gap-1.5 truncate text-[11.5px]",
                isRunning && (agent.activeToolName || agent.activeToolIntent)
                  ? "font-medium text-ink"
                  : "text-body",
              )}
            >
              {agent.activeToolName && (
                <Wrench
                  className="size-3 shrink-0 text-brand-text"
                  aria-hidden="true"
                />
              )}
              <span className="truncate">{activeTicker}</span>
            </div>

            {/* Row 4: Telemetry footer + 3px progress bar */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1 font-mono text-[10.5px] text-muted-ink tabular-nums">
                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                  <Cpu className="size-2.5 shrink-0 text-faint" aria-hidden="true" />
                  <span className="truncate">{agent.model}</span>
                </span>
                <span
                  className={cn(
                    "shrink-0",
                    agent.outputTps && agent.outputTps > 0
                      ? "font-semibold text-brand-text"
                      : agent.state === "failed"
                        ? "font-semibold text-danger"
                        : agent.state === "paused" || agent.state === "blocked"
                          ? "font-medium text-warn"
                          : agent.state === "stopped"
                            ? "text-faint"
                            : "text-muted-ink",
                  )}
                >
                  {agent.outputTps && agent.outputTps > 0
                    ? `${Math.round(agent.outputTps)} t/s`
                    : totalTodos > 0
                      ? `${doneTodos}/${totalTodos}`
                      : agent.outputTokens
                        ? `${formatCompactTokens(agent.outputTokens)} tok`
                        : agent.state}
                </span>
              </div>

              {(todoPct !== null || contextPct !== null) && (
                <div
                  aria-hidden="true"
                  className="h-[3px] w-full overflow-hidden rounded-full bg-inset"
                >
                  <div
                    style={{ width: `${todoPct ?? contextPct ?? 0}%` }}
                    className={cn(
                      "h-full rounded-full transition-all duration-150",
                      todoPct !== null
                        ? "bg-brand"
                        : (contextPct ?? 0) > 85
                          ? "bg-warn"
                          : "bg-info",
                    )}
                  />
                </div>
              )}
            </div>
          </div>
        </button>
      </div>
    );
  },
  (prev, next) =>
    prev.agent.id === next.agent.id &&
    prev.agent.name === next.agent.name &&
    prev.agent.role === next.agent.role &&
    prev.agent.kind === next.agent.kind &&
    prev.agent.isCoordinator === next.agent.isCoordinator &&
    prev.agent.model === next.agent.model &&
    prev.agent.worktree === next.agent.worktree &&
    prev.agent.state === next.agent.state &&
    prev.agent.task === next.agent.task &&
    prev.agent.livePhase === next.agent.livePhase &&
    prev.agent.activeToolName === next.agent.activeToolName &&
    prev.agent.activeToolIntent === next.agent.activeToolIntent &&
    prev.agent.duration === next.agent.duration &&
    prev.agent.elapsedSecs === next.agent.elapsedSecs &&
    prev.agent.outputTps === next.agent.outputTps &&
    prev.agent.outputTokens === next.agent.outputTokens &&
    prev.agent.contextTokens === next.agent.contextTokens &&
    prev.agent.contextLimit === next.agent.contextLimit &&
    prev.agent.stalledSecs === next.agent.stalledSecs &&
    prev.agent.pendingAttention === next.agent.pendingAttention &&
    prev.agent.todoLane.length === next.agent.todoLane.length &&
    prev.agent.todoLane.every(
      (item, idx) => item.status === next.agent.todoLane[idx]?.status,
    ) &&
    prev.layout.x === next.layout.x &&
    prev.layout.y === next.layout.y &&
    prev.layout.width === next.layout.width &&
    prev.layout.height === next.layout.height &&
    prev.isSelected === next.isSelected &&
    prev.isSpotlit === next.isSpotlit &&
    prev.isDimmed === next.isDimmed &&
    prev.isDragging === next.isDragging &&
    prev.motionPaused === next.motionPaused &&
    prev.animalEmoji === next.animalEmoji &&
    prev.animalLabel === next.animalLabel &&
    (prev.agent.state !== "running" ||
      prev.clockTickOffsetSecs === next.clockTickOffsetSecs) &&
    prev.whisper?.messageId === next.whisper?.messageId &&
    prev.whisper?.text === next.whisper?.text &&
    prev.whisper?.to === next.whisper?.to &&
    prev.onSelect === next.onSelect &&
    prev.onHover === next.onHover &&
    prev.onNodePointerDown === next.onNodePointerDown &&
    prev.onRegisterNodeEl === next.onRegisterNodeEl,
);
