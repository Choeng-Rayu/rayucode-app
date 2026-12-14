import * as React from "react";

import { cn } from "../../helpers/cn";
import type {
  VirtualEdgeKind,
  VirtualEdgeLayout,
} from "../layout/computeVirtualSwarmLayout";

export interface VirtualEdgeLayerProps {
  edges: readonly VirtualEdgeLayout[];
  width: number;
  height: number;
  highlightedAgentId: string | null;
  highlightedPair: { fromId: string; toId: string } | null;
  motionPaused: boolean;
  onSelectEdge?: (edge: VirtualEdgeLayout) => void;
  onHoverEdge?: (edge: VirtualEdgeLayout | null) => void;
}

function getEdgeStrokeVar(kind: VirtualEdgeKind): string {
  switch (kind) {
    case "report":
      return "var(--accent)";
    case "subagent":
    case "spawn":
      return "var(--info)";
    case "dm":
      return "var(--pf-edit, var(--accent-bright))";
    case "broadcast":
    case "channel":
      return "var(--warn)";
    case "conflict":
      return "var(--danger)";
    case "hierarchy":
    default:
      return "var(--border-strong)";
  }
}

function getEdgeDashArray(kind: VirtualEdgeKind): string | undefined {
  switch (kind) {
    case "subagent":
      return "4 4";
    case "conflict":
      return "5 3";
    case "broadcast":
    case "channel":
      return "6 4";
    default:
      return undefined;
  }
}

function isTalkEdge(kind: VirtualEdgeKind): boolean {
  return (
    kind === "dm" ||
    kind === "report" ||
    kind === "broadcast" ||
    kind === "channel" ||
    kind === "spawn" ||
    kind === "conflict"
  );
}

/**
 * Lightweight inline SVG edge renderer for hierarchy links, subagent tethers,
 * directional inter-agent talk arcs, conflict alerts, and GPU-composited
 * CSS signal packets (zero rAF loops, honors prefers-reduced-motion + Pause Motion).
 */
export const VirtualEdgeLayer = React.memo(function VirtualEdgeLayer({
  edges,
  width,
  height,
  highlightedAgentId,
  highlightedPair,
  motionPaused,
  onSelectEdge,
  onHoverEdge,
}: VirtualEdgeLayerProps) {
  const hasSpotlight = Boolean(highlightedAgentId || highlightedPair);
  const markerPrefix = React.useId().replace(/:/g, "");

  return (
    <>
      <svg
        data-slot="virtual-edge-svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 overflow-visible"
      >
        <defs>
          {(
            [
              ["accent", "var(--accent)"],
              ["info", "var(--info)"],
              ["dm", "var(--pf-edit, var(--accent-bright))"],
              ["warn", "var(--warn)"],
              ["danger", "var(--danger)"],
              ["muted", "var(--border-strong)"],
            ] as const
          ).map(([key, color]) => (
            <marker
              key={key}
              id={`${markerPrefix}-arrow-${key}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill={color} />
            </marker>
          ))}
        </defs>

        {edges.map((edge) => {
          const stroke = getEdgeStrokeVar(edge.kind);
          const dash = getEdgeDashArray(edge.kind);
          const talk = isTalkEdge(edge.kind);
          const matchesPair =
            highlightedPair &&
            edge.fromId === highlightedPair.fromId &&
            edge.toId === highlightedPair.toId;
          const matchesAgent =
            highlightedAgentId &&
            (edge.fromId === highlightedAgentId ||
              edge.toId === highlightedAgentId);
          const isEmphasized = Boolean(matchesPair || matchesAgent);
          const opacity = hasSpotlight
            ? isEmphasized
              ? 0.96
              : 0.16
            : talk
              ? 0.78
              : 0.55;

          const markerKey =
            edge.kind === "report"
              ? "accent"
              : edge.kind === "subagent" || edge.kind === "spawn"
                ? "info"
                : edge.kind === "dm"
                  ? "dm"
                  : edge.kind === "broadcast" || edge.kind === "channel"
                    ? "warn"
                    : edge.kind === "conflict"
                      ? "danger"
                      : "muted";

          return (
            <g key={edge.id} style={{ opacity }}>
              <path
                d={edge.path}
                fill="none"
                stroke={stroke}
                strokeWidth={isEmphasized ? 2.2 : talk ? 1.7 : 1.25}
                strokeDasharray={dash}
                strokeLinecap="round"
                markerEnd={
                  edge.kind === "conflict"
                    ? undefined
                    : `url(#${markerPrefix}-arrow-${markerKey})`
                }
              />

              {/* GPU-composited signal packet traveling along active edges */}
              {edge.isAnimated && !motionPaused && (
                <circle
                  r={talk ? 3.5 : 2.5}
                  fill={stroke}
                  className="rayu-swarm-packet"
                  style={
                    {
                      offsetPath: `path("${edge.path}")`,
                    } as React.CSSProperties
                  }
                />
              )}
            </g>
          );
        })}
      </svg>

      {/* Clickable midpoint talk pills (HTML layer for sharp crisp typography & focus) */}
      {edges.map((edge) => {
        if (!edge.label || !isTalkEdge(edge.kind)) return null;
        const matchesPair =
          highlightedPair &&
          edge.fromId === highlightedPair.fromId &&
          edge.toId === highlightedPair.toId;
        const matchesAgent =
          highlightedAgentId &&
          (edge.fromId === highlightedAgentId ||
            edge.toId === highlightedAgentId);
        const dimmed = hasSpotlight && !matchesPair && !matchesAgent;

        return (
          <button
            key={`pill-${edge.id}`}
            type="button"
            data-slot="virtual-edge-pill"
            data-testid={`virtual-edge-pill-${edge.kind}`}
            style={{
              transform: `translate3d(${edge.midX}px, ${edge.midY}px, 0) translate(-50%, -50%)`,
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSelectEdge?.(edge);
            }}
            onMouseEnter={() => onHoverEdge?.(edge)}
            onMouseLeave={() => onHoverEdge?.(null)}
            className={cn(
              "absolute top-0 left-0 z-10 inline-flex max-w-[180px] cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] leading-tight transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              edge.kind === "conflict"
                ? "border-danger/50 bg-danger-soft text-danger"
                : edge.kind === "report"
                  ? "border-brand/40 bg-popover-solid text-brand-text"
                  : edge.kind === "dm"
                    ? "border-premium bg-popover-solid text-ink"
                    : "border-hairline bg-popover-solid text-muted-ink",
              dimmed ? "opacity-25" : "opacity-95 hover:opacity-100",
            )}
          >
            <span className="truncate">{edge.label}</span>
            {edge.messageCount && edge.messageCount > 1 && (
              <span className="shrink-0 rounded-full bg-inset px-1 font-mono text-[9px] text-faint">
                {edge.messageCount}
              </span>
            )}
          </button>
        );
      })}
    </>
  );
});
