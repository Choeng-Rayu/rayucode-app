import * as React from "react";

import { cn } from "../../helpers/cn";
import type {
  VirtualEdgeKind,
  VirtualEdgeLayout,
  VirtualEdgeStatus,
} from "../layout/computeVirtualSwarmLayout";

export interface VirtualEdgeDomHandle {
  pathEl?: SVGPathElement | null;
  stoppedMarkerEl?: SVGCircleElement | null;
  packetEl?: HTMLSpanElement | null;
  pillEl?: HTMLButtonElement | null;
}

export interface VirtualEdgeLayerProps {
  edges: readonly VirtualEdgeLayout[];
  width: number;
  height: number;
  highlightedAgentId: string | null;
  highlightedPair: { fromId: string; toId: string } | null;
  motionPaused: boolean;
  onSelectEdge?: (edge: VirtualEdgeLayout) => void;
  onHoverEdge?: (edge: VirtualEdgeLayout | null) => void;
  /** Optional imperative registry for O(degree) 60fps direct-DOM edge updates during card drag. */
  onRegisterEdgeDom?: (
    edgeId: string,
    slot: keyof VirtualEdgeDomHandle,
    el: SVGPathElement | SVGCircleElement | HTMLSpanElement | HTMLButtonElement | null,
  ) => void;
}

function getBaseStrokeVar(kind: VirtualEdgeKind): string {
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

function getEdgeStrokeVar(
  kind: VirtualEdgeKind,
  status: VirtualEdgeStatus,
): string {
  if (kind === "conflict") return "var(--danger)";
  switch (status) {
    case "stopped":
      return "var(--border-strong)";
    case "failed":
      return "var(--danger)";
    case "paused":
      return "var(--warn)";
    case "completed":
      return kind === "hierarchy" || kind === "subagent"
        ? "var(--border-strong)"
        : getBaseStrokeVar(kind);
    case "active":
    default:
      return kind === "hierarchy" ? "var(--accent)" : getBaseStrokeVar(kind);
  }
}

function getEdgeMarkerKey(
  kind: VirtualEdgeKind,
  status: VirtualEdgeStatus,
): "accent" | "info" | "dm" | "warn" | "danger" | "muted" {
  if (kind === "conflict" || status === "failed") return "danger";
  if (status === "stopped") return "muted";
  if (status === "paused") return "warn";
  if (status === "completed" && (kind === "hierarchy" || kind === "subagent")) {
    return "muted";
  }
  if (kind === "report" || (kind === "hierarchy" && status === "active")) {
    return "accent";
  }
  if (kind === "subagent" || kind === "spawn") return "info";
  if (kind === "dm") return "dm";
  if (kind === "broadcast" || kind === "channel") return "warn";
  return "muted";
}

function getEdgeDashArray(
  kind: VirtualEdgeKind,
  status: VirtualEdgeStatus,
): string | undefined {
  if (kind === "conflict") return "5 3";
  if (status === "stopped") return "2 5";
  if (status === "failed") return "3 5";
  if (status === "paused") return "5 4";
  if (status === "completed") return undefined;
  switch (kind) {
    case "subagent":
      return "4 4";
    case "broadcast":
    case "channel":
      return "6 4";
    default:
      return undefined;
  }
}

function getEdgeBaseOpacity(
  kind: VirtualEdgeKind,
  status: VirtualEdgeStatus,
): number {
  const talk = isTalkEdge(kind);
  switch (status) {
    case "stopped":
      return talk ? 0.28 : 0.32;
    case "failed":
      return talk ? 0.5 : 0.58;
    case "paused":
      return talk ? 0.56 : 0.65;
    case "completed":
      return talk ? 0.48 : 0.46;
    case "active":
    default:
      return talk ? 0.84 : 0.82;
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

const MAX_ANIMATED_PACKETS = 3;

/**
 * Lightweight inline SVG edge renderer for hierarchy links, subagent tethers,
 * directional inter-agent talk arcs, conflict alerts, and GPU-composited
 * HTML signal packets. Every edge strictly mirrors its agent's lifecycle state:
 * stopped, paused, completed, and failed links halt all signal motion cleanly.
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
  onRegisterEdgeDom,
}: VirtualEdgeLayerProps) {
  const hasSpotlight = Boolean(highlightedAgentId || highlightedPair);
  const markerPrefix = React.useId().replace(/:/g, "");

  // Bound active CSS packet dots to at most 3 tiny GPU-composited HTML layers,
  // preferring the newest active talk edges (stopped/paused/completed/failed = 0 packets).
  const animatedPacketEdges = React.useMemo(() => {
    if (motionPaused) return [];
    const talkPackets: VirtualEdgeLayout[] = [];
    const otherPackets: VirtualEdgeLayout[] = [];
    for (const edge of edges) {
      if (!edge.isAnimated || edge.edgeStatus !== "active") continue;
      if (isTalkEdge(edge.kind)) {
        talkPackets.push(edge);
      } else {
        otherPackets.push(edge);
      }
    }
    const newestTalks = talkPackets.slice(-MAX_ANIMATED_PACKETS);
    const remaining = MAX_ANIMATED_PACKETS - newestTalks.length;
    return remaining > 0
      ? [...newestTalks, ...otherPackets.slice(0, remaining)]
      : newestTalks;
  }, [edges, motionPaused]);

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
          const stroke = getEdgeStrokeVar(edge.kind, edge.edgeStatus);
          const dash = getEdgeDashArray(edge.kind, edge.edgeStatus);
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
              : 0.14
            : getEdgeBaseOpacity(edge.kind, edge.edgeStatus);

          const markerKey = getEdgeMarkerKey(edge.kind, edge.edgeStatus);
          const isStoppedStructural =
            !talk && edge.edgeStatus === "stopped";

          return (
            <g
              key={edge.id}
              data-edge-id={edge.id}
              data-edge-status={edge.edgeStatus}
              style={{ opacity }}
            >
              <path
                ref={(el) => onRegisterEdgeDom?.(edge.id, "pathEl", el)}
                data-slot="virtual-edge-path"
                data-edge-id={edge.id}
                data-edge-kind={edge.kind}
                data-edge-status={edge.edgeStatus}
                data-edge-from={edge.fromId}
                data-edge-to={edge.toId}
                d={edge.path}
                fill="none"
                stroke={stroke}
                strokeWidth={
                  isEmphasized
                    ? 2.4
                    : edge.edgeStatus === "active"
                      ? talk
                        ? 1.9
                        : 1.65
                      : 1.25
                }
                strokeDasharray={dash}
                strokeLinecap="round"
                markerEnd={
                  edge.kind === "conflict" || edge.edgeStatus === "stopped"
                    ? undefined
                    : `url(#${markerPrefix}-arrow-${markerKey})`
                }
              />
              {/* Non-color WCAG indicator for stopped structural links */}
              {isStoppedStructural && (
                <circle
                  ref={(el) =>
                    onRegisterEdgeDom?.(edge.id, "stoppedMarkerEl", el)
                  }
                  data-slot="virtual-edge-stopped-marker"
                  cx={edge.midX}
                  cy={edge.midY}
                  r={3.5}
                  fill="var(--bg-inset)"
                  stroke={stroke}
                  strokeWidth={1.3}
                />
              )}
            </g>
          );
        })}
      </svg>

      {/* Tiny isolated HTML composited signal packets (only for active edges) */}
      {animatedPacketEdges.length > 0 && (
        <div
          aria-hidden="true"
          data-slot="virtual-edge-packets"
          className="pointer-events-none absolute top-0 left-0"
          style={{ width, height }}
        >
          {animatedPacketEdges.map((edge) => {
            const stroke = getEdgeStrokeVar(edge.kind, edge.edgeStatus);
            const talk = isTalkEdge(edge.kind);
            const matchesPair =
              highlightedPair &&
              edge.fromId === highlightedPair.fromId &&
              edge.toId === highlightedPair.toId;
            const matchesAgent =
              highlightedAgentId &&
              (edge.fromId === highlightedAgentId ||
                edge.toId === highlightedAgentId);
            // CSS keyframe rayuSwarmPacketTravel animates opacity directly, so
            // hide non-emphasized packets with visibility during spotlighting.
            const hideForSpotlight =
              hasSpotlight && !matchesPair && !matchesAgent;
            return (
              <span
                key={`packet-${edge.id}`}
                ref={(el) => onRegisterEdgeDom?.(edge.id, "packetEl", el)}
                data-slot="virtual-edge-packet"
                data-edge-id={edge.id}
                data-edge-status={edge.edgeStatus}
                className={cn(
                  "rayu-swarm-packet pointer-events-none absolute top-0 left-0 rounded-full",
                  talk ? "size-[7px]" : "size-[5px]",
                )}
                style={
                  {
                    backgroundColor: stroke,
                    boxShadow: `0 0 6px ${stroke}`,
                    visibility: hideForSpotlight ? "hidden" : "visible",
                    offsetPath: `path("${edge.path}")`,
                    offsetRotate: "0deg",
                  } as React.CSSProperties
                }
              />
            );
          })}
        </div>
      )}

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
        const isStopped = edge.edgeStatus === "stopped";

        return (
          <button
            key={`pill-${edge.id}`}
            ref={(el) => onRegisterEdgeDom?.(edge.id, "pillEl", el)}
            type="button"
            data-slot="virtual-edge-pill"
            data-edge-id={edge.id}
            data-edge-status={edge.edgeStatus}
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
              "absolute top-0 left-0 z-10 inline-flex max-w-[188px] cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium leading-tight shadow-bevel-surface transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              edge.kind === "conflict" || edge.edgeStatus === "failed"
                ? "border-danger/55 bg-danger-soft text-danger"
                : isStopped
                  ? "border-hairline bg-inset/90 text-faint shadow-none"
                  : edge.edgeStatus === "paused"
                    ? "border-warn/45 bg-popover-solid text-warn"
                    : edge.kind === "report"
                      ? "border-brand/45 bg-popover-solid text-brand-text"
                      : edge.kind === "dm"
                        ? "border-premium bg-popover-solid text-ink"
                        : "border-hairline-strong bg-popover-solid text-body",
              dimmed
                ? "opacity-25"
                : isStopped
                  ? "opacity-65 hover:opacity-95"
                  : "opacity-95 hover:opacity-100",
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
