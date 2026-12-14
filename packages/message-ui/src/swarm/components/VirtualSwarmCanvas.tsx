import * as React from "react";
import {
  AlertTriangle,
  GitBranch,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import {
  computeVirtualSwarmLayout,
  computeVirtualSwarmStructureKey,
  type VirtualEdgeLayout,
} from "../layout/computeVirtualSwarmLayout";
import type { SharedSwarmAgent, SharedSwarmState } from "../types";
import {
  VirtualAgentNode,
  type VirtualAgentWhisper,
} from "./VirtualAgentNode";
import { VirtualEdgeLayer } from "./VirtualEdgeLayer";

export interface VirtualSwarmCanvasProps {
  swarm: SharedSwarmState;
  selectedAgentId: string;
  spotlightPair?: { fromId: string; toId: string } | null;
  fullBleed?: boolean;
  inspectorOpen?: boolean;
  onSelectAgent: (agentId: string) => void;
  onDismissSelection?: () => void;
  onHoverAgent?: (agentId: string) => void;
  onSelectTalkMessage?: (messageId: string, fromId: string, toId: string) => void;
  className?: string;
}

const MIN_ZOOM = 0.55;
const MAX_ZOOM = 1.65;

function subscribeDocumentVisibility(listener: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

function getDocumentHiddenSnapshot(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );
}

/**
 * Lightweight, zero-dependency 2D Virtual Agent Floor.
 * Supports direct-DOM rAF pointer panning (zero React renders during drag),
 * Ctrl/Cmd + wheel zoom, Fit-to-View, WCAG 2.2.2 Pause Motion + auto visibility
 * pause, Worktree Island grouping, static SVG edges + isolated HTML signal
 * packets, live speaker whispers, and keyboard navigation.
 */
export function VirtualSwarmCanvas({
  swarm,
  selectedAgentId,
  spotlightPair = null,
  fullBleed = false,
  inspectorOpen = false,
  onSelectAgent,
  onDismissSelection,
  onHoverAgent,
  onSelectTalkMessage,
  className,
}: VirtualSwarmCanvasProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = React.useState({ x: 0, y: 0, zoom: 1 });
  const [isDragging, setIsDragging] = React.useState(false);
  const dragOriginRef = React.useRef<{
    clientX: number;
    clientY: number;
    startX: number;
    startY: number;
    zoom: number;
    nextX: number;
    nextY: number;
    moved: boolean;
  } | null>(null);
  const dragRafRef = React.useRef<number | null>(null);
  const [hoveredAgentId, setHoveredAgentId] = React.useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = React.useState<VirtualEdgeLayout | null>(
    null,
  );
  const [motionPaused, setMotionPaused] = React.useState(false);
  const isDocHidden = React.useSyncExternalStore(
    subscribeDocumentVisibility,
    getDocumentHiddenSnapshot,
    () => false,
  );
  const effectiveMotionPaused = motionPaused || isDocHidden;

  const structureKey = computeVirtualSwarmStructureKey(
    swarm.agents,
    swarm.messages,
    swarm.conflicts,
  );

  // Structural layout memo: never recomputes on token/timer ticks unless topology changes
  const layout = React.useMemo(
    () => computeVirtualSwarmLayout(swarm),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [structureKey],
  );

  const userAdjustedViewportRef = React.useRef(false);

  const agentById = React.useMemo(() => {
    const map = new Map<string, SharedSwarmAgent>();
    for (const agent of swarm.agents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [swarm.agents]);

  // Latest active talk whisper per speaking agent (bounded to most recent 2 speakers)
  const whisperByAgentId = React.useMemo(() => {
    const map = new Map<string, VirtualAgentWhisper>();
    const recent = swarm.messages.slice(-8).reverse();
    for (const msg of recent) {
      if (msg.kind === "file_touch" || msg.kind === "lifecycle") continue;
      const speaker = swarm.agents.find(
        (a) =>
          (msg.fromId && (a.id === msg.fromId || a.sessionId === msg.fromId)) ||
          a.name.toLowerCase() === msg.from.toLowerCase(),
      );
      if (!speaker || map.has(speaker.id)) continue;
      map.set(speaker.id, {
        messageId: msg.id,
        to: msg.to,
        text: msg.tldr || msg.text,
      });
      if (map.size >= 2) break;
    }
    return map;
  }, [swarm.agents, swarm.messages]);

  const fitToView = React.useCallback(() => {
    const el = containerRef.current;
    if (!el) {
      setViewport({ x: 0, y: 0, zoom: 1 });
      return;
    }
    const rect = el.getBoundingClientRect();
    const cw = Math.max(rect.width, 320);
    const ch = Math.max(rect.height, 260);
    const scaleX = (cw - 24) / Math.max(layout.bounds.width, 1);
    const scaleY = (ch - 24) / Math.max(layout.bounds.height, 1);
    const zoom = Math.max(MIN_ZOOM, Math.min(1, Math.min(scaleX, scaleY)));
    const x = Math.round((cw - layout.bounds.width * zoom) / 2);
    const y = Math.max(12, Math.round((ch - layout.bounds.height * zoom) / 2));
    setViewport({ x, y, zoom: Number(zoom.toFixed(2)) });
  }, [layout.bounds.height, layout.bounds.width]);

  // Fit on initial mount, when swarm/agent count changes, and when container resizes
  // (e.g. split drawer animating open) until the user manually pans or zooms.
  const autoFitKey = `${swarm.swarmId}:${swarm.agents.length}`;
  React.useEffect(() => {
    userAdjustedViewportRef.current = false;
    fitToView();
  }, [autoFitKey, fitToView]);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastW = Math.round(el.getBoundingClientRect().width);
    let lastH = Math.round(el.getBoundingClientRect().height);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = Math.round(entry.contentRect.width);
      const nextH = Math.round(entry.contentRect.height);
      if (nextW <= 0 || nextH <= 0) return;
      if (nextW === lastW && nextH === lastH) return;
      lastW = nextW;
      lastH = nextH;
      if (!userAdjustedViewportRef.current) {
        fitToView();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitToView]);

  React.useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
    };
  }, []);

  const handleSelectEdge = React.useCallback(
    (edge: VirtualEdgeLayout) => {
      if (edge.messageId && onSelectTalkMessage) {
        onSelectTalkMessage(edge.messageId, edge.fromId, edge.toId);
      } else {
        onSelectAgent(edge.toId);
      }
    },
    [onSelectAgent, onSelectTalkMessage],
  );

  const handleHoverAgent = React.useCallback(
    (id: string | null) => {
      setHoveredAgentId(id);
      if (id) onHoverAgent?.(id);
    },
    [onHoverAgent],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only drag on canvas background (not on agent buttons or HUD controls)
    if (
      (e.target as HTMLElement).closest('button, [data-slot="virtual-canvas-hud"]')
    ) {
      return;
    }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setIsDragging(true);
    dragOriginRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startX: viewport.x,
      startY: viewport.y,
      zoom: viewport.zoom,
      nextX: viewport.x,
      nextY: viewport.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const dx = e.clientX - origin.clientX;
    const dy = e.clientY - origin.clientY;
    if (!origin.moved && Math.abs(dx) <= 3 && Math.abs(dy) <= 3) {
      return;
    }
    userAdjustedViewportRef.current = true;
    origin.moved = true;
    origin.nextX = origin.startX + dx;
    origin.nextY = origin.startY + dy;
    // Apply direct GPU transform on vsync without triggering React renders per pointermove
    if (dragRafRef.current === null && typeof window !== "undefined") {
      dragRafRef.current = window.requestAnimationFrame(() => {
        dragRafRef.current = null;
        const active = dragOriginRef.current;
        const stage = stageRef.current;
        if (!active || !stage) return;
        stage.style.transform = `translate3d(${active.nextX}px, ${active.nextY}px, 0) scale(${active.zoom})`;
      });
    }
  };

  const finishPointerDrag = (allowClickDismiss: boolean) => {
    if (dragRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    const origin = dragOriginRef.current;
    dragOriginRef.current = null;
    setIsDragging(false);
    if (!origin) return;
    if (!origin.moved) {
      if (allowClickDismiss) {
        onDismissSelection?.();
      }
      return;
    }
    if (origin.nextX !== origin.startX || origin.nextY !== origin.startY) {
      setViewport((prev) => ({
        ...prev,
        x: origin.nextX,
        y: origin.nextY,
      }));
    }
  };

  const handlePointerUp = () => finishPointerDrag(true);
  const handlePointerCancel = () => finishPointerDrag(false);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    userAdjustedViewportRef.current = true;
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    setViewport((prev) => ({
      ...prev,
      zoom: Number(
        Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev.zoom * factor)).toFixed(2),
      ),
    }));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (swarm.agents.length === 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      const idx = swarm.agents.findIndex((a) => a.id === selectedAgentId);
      const nextIdx = idx < 0 ? 0 : (idx + 1) % swarm.agents.length;
      const next = swarm.agents[nextIdx];
      if (next) onSelectAgent(next.id);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      const idx = swarm.agents.findIndex((a) => a.id === selectedAgentId);
      const prevIdx =
        idx < 0
          ? swarm.agents.length - 1
          : (idx - 1 + swarm.agents.length) % swarm.agents.length;
      const prev = swarm.agents[prevIdx];
      if (prev) onSelectAgent(prev.id);
    }
  };

  const activePair =
    spotlightPair ??
    (hoveredEdge ? { fromId: hoveredEdge.fromId, toId: hoveredEdge.toId } : null);
  const activeHoverAgent = activePair ? null : hoveredAgentId;
  const hasSpotlight = Boolean(activePair || activeHoverAgent);

  return (
    <section
      ref={containerRef}
      data-slot="virtual-swarm-canvas"
      data-testid="virtual-swarm-canvas"
      data-swarm-motion-paused={effectiveMotionPaused ? "true" : "false"}
      aria-label="Virtual agent floor"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onWheel={handleWheel}
      style={{ contain: "layout paint style" }}
      className={cn(
        "relative flex-1 overflow-hidden bg-inset select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        fullBleed
          ? "h-full min-h-0 w-full rounded-none border-0"
          : "min-h-[340px] rounded-[14px] border border-hairline",
        isDragging ? "cursor-grabbing" : "cursor-grab",
        className,
      )}
    >
      {/* Subtle architectural dot-grid backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage:
            "radial-gradient(circle, var(--border-strong) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />

      {/* Transformed 2D stage */}
      <div
        ref={stageRef}
        data-slot="virtual-swarm-stage"
        style={{
          width: layout.bounds.width,
          height: layout.bounds.height,
          transformOrigin: "0 0",
          transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})`,
        }}
        className="relative"
      >
        {/* Worktree Islands */}
        {layout.islands.map((island) => (
          <div
            key={island.id}
            data-slot="virtual-worktree-island"
            style={{
              width: island.width,
              height: island.height,
              transform: `translate3d(${island.x}px, ${island.y}px, 0)`,
            }}
            className={cn(
              "pointer-events-none absolute top-0 left-0 rounded-[14px] border border-dashed",
              island.hasConflict
                ? "border-warn/60 bg-warn-soft/20"
                : "border-hairline-strong bg-chrome/45",
            )}
          >
            <div className="flex items-center gap-1.5 px-3 py-1.5 font-mono text-[10.5px] text-muted-ink">
              <GitBranch className="size-3 shrink-0 text-faint" aria-hidden="true" />
              <span className="truncate">{island.label}</span>
              {island.hasConflict && (
                <span className="ml-auto inline-flex items-center gap-1 text-warn">
                  <AlertTriangle className="size-3" aria-hidden="true" />
                  <span>overlap</span>
                </span>
              )}
            </div>
          </div>
        ))}

        {/* Directional Hierarchy, Subagent Tether, Talk, and Conflict Edges */}
        <VirtualEdgeLayer
          edges={layout.edges}
          width={layout.bounds.width}
          height={layout.bounds.height}
          highlightedAgentId={activeHoverAgent}
          highlightedPair={activePair}
          motionPaused={effectiveMotionPaused}
          onHoverEdge={setHoveredEdge}
          onSelectEdge={handleSelectEdge}
        />

        {/* Per-Node Memoized Agent Cards */}
        {layout.nodes.map((nodeLayout) => {
          const agent = agentById.get(nodeLayout.agentId);
          if (!agent) return null;
          const isSpotlit = Boolean(
            (activePair &&
              (agent.id === activePair.fromId ||
                agent.id === activePair.toId)) ||
              activeHoverAgent === agent.id,
          );
          const isDimmed = hasSpotlight && !isSpotlit && agent.id !== selectedAgentId;

          return (
            <VirtualAgentNode
              key={agent.id}
              agent={agent}
              layout={nodeLayout}
              isSelected={agent.id === selectedAgentId}
              isSpotlit={isSpotlit}
              isDimmed={isDimmed}
              motionPaused={effectiveMotionPaused}
              whisper={whisperByAgentId.get(agent.id)}
              onSelect={onSelectAgent}
              onHover={handleHoverAgent}
            />
          );
        })}
      </div>

      {/* Bottom-left Legend Pill */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-2.5 left-3 hidden items-center gap-3 rounded-full border border-hairline bg-popover-solid/90 px-2.5 py-1 text-[10.5px] text-muted-ink sm:flex"
      >
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-brand" />
          <span>Report / Active</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-info" />
          <span>Subagent</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-warn" />
          <span>Broadcast / Attn</span>
        </span>
        {!inspectorOpen && (
          <>
            <span className="text-hairline-strong">·</span>
            <span className="text-body">Click any agent to inspect &amp; DM</span>
          </>
        )}
      </div>

      {/* Bottom-right Compact HUD Controls (Zoom, Fit, WCAG 2.2.2 Pause Motion) */}
      <div
        data-slot="virtual-canvas-hud"
        data-inspector-offset={inspectorOpen ? "true" : "false"}
        className={cn(
          "absolute bottom-2.5 z-20 flex items-center gap-1 rounded-[10px] border border-hairline bg-popover-solid/95 p-1 shadow-bevel-surface transition-[right] duration-150",
          inspectorOpen ? "right-3 @min-[680px]/swarm:right-[414px]" : "right-3",
        )}
      >
        <button
          type="button"
          data-testid="virtual-zoom-out"
          aria-label="Zoom out"
          onClick={() => {
            userAdjustedViewportRef.current = true;
            setViewport((prev) => ({
              ...prev,
              zoom: Number(Math.max(MIN_ZOOM, prev.zoom - 0.12).toFixed(2)),
            }));
          }}
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </button>

        <span
          data-testid="virtual-zoom-pct"
          className="min-w-[38px] text-center font-mono text-[10.5px] text-muted-ink tabular-nums"
        >
          {Math.round(viewport.zoom * 100)}%
        </span>

        <button
          type="button"
          data-testid="virtual-zoom-in"
          aria-label="Zoom in"
          onClick={() => {
            userAdjustedViewportRef.current = true;
            setViewport((prev) => ({
              ...prev,
              zoom: Number(Math.min(MAX_ZOOM, prev.zoom + 0.12).toFixed(2)),
            }));
          }}
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          data-testid="virtual-zoom-fit"
          aria-label="Fit agents to view"
          title="Fit to view"
          onClick={() => {
            userAdjustedViewportRef.current = false;
            fitToView();
          }}
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
        >
          <Maximize2 className="size-3" aria-hidden="true" />
        </button>

        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-hairline" />

        <button
          type="button"
          data-testid="virtual-pause-motion-btn"
          aria-pressed={motionPaused}
          title={motionPaused ? "Resume signal motion" : "Pause signal motion"}
          onClick={() => setMotionPaused((prev) => !prev)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[10.5px] font-medium transition-colors",
            motionPaused
              ? "bg-active text-ink"
              : "text-muted-ink hover:bg-hover hover:text-ink",
          )}
        >
          {motionPaused ? (
            <Play className="size-3" aria-hidden="true" />
          ) : (
            <Pause className="size-3" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">
            {motionPaused ? "Resume" : "Pause"}
          </span>
        </button>
      </div>
    </section>
  );
}
