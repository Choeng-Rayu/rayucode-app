import * as React from "react";
import {
  AlertTriangle,
  GitBranch,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { resolveAgentAnimalIdentity } from "../animalIdentity";
import {
  applyNodeOffsetsToLayout,
  computeDynamicEdgePath,
  computeIslandBoundsForNodes,
  computeVirtualSwarmLayout,
  computeVirtualSwarmStructureKey,
  type VirtualEdgeLayout,
  type VirtualNodeLayout,
  type VirtualNodeOffset,
  type VirtualWorktreeIsland,
} from "../layout/computeVirtualSwarmLayout";
import type { SharedSwarmAgent, SharedSwarmState } from "../types";
import {
  VirtualAgentNode,
  type VirtualAgentWhisper,
} from "./VirtualAgentNode";
import {
  VirtualEdgeLayer,
  type VirtualEdgeDomHandle,
} from "./VirtualEdgeLayer";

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
const NODE_DRAG_THRESHOLD_PX = 4;
const NODE_OFFSETS_STORAGE_KEY = "rayu-swarm-node-offsets-v1";
const MAX_STORED_SWARM_LAYOUTS = 8;

type SwarmOffsetsMap = Record<string, Record<string, VirtualNodeOffset>>;
const EMPTY_OFFSETS: Readonly<Record<string, VirtualNodeOffset>> = Object.freeze({});
const FORBIDDEN_STORAGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sanitizeSwarmOffsetsMap(raw: unknown): SwarmOffsetsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw as Record<string, unknown>);
  const cleaned: SwarmOffsetsMap = {};
  for (const [swarmKey, rawSwarm] of entries.slice(-MAX_STORED_SWARM_LAYOUTS)) {
    if (
      FORBIDDEN_STORAGE_KEYS.has(swarmKey) ||
      !rawSwarm ||
      typeof rawSwarm !== "object" ||
      Array.isArray(rawSwarm)
    ) {
      continue;
    }
    const cleanedSwarm: Record<string, VirtualNodeOffset> = {};
    let count = 0;
    for (const [agentKey, rawOffset] of Object.entries(
      rawSwarm as Record<string, unknown>,
    )) {
      if (
        FORBIDDEN_STORAGE_KEYS.has(agentKey) ||
        !rawOffset ||
        typeof rawOffset !== "object" ||
        Array.isArray(rawOffset)
      ) {
        continue;
      }
      const candidate = rawOffset as { dx?: unknown; dy?: unknown };
      if (
        typeof candidate.dx === "number" &&
        typeof candidate.dy === "number" &&
        Number.isFinite(candidate.dx) &&
        Number.isFinite(candidate.dy) &&
        (candidate.dx !== 0 || candidate.dy !== 0)
      ) {
        cleanedSwarm[agentKey] = {
          dx: Math.round(candidate.dx),
          dy: Math.round(candidate.dy),
        };
        count += 1;
      }
    }
    if (count > 0) {
      cleaned[swarmKey] = cleanedSwarm;
    }
  }
  return cleaned;
}

function readStoredSwarmOffsets(): SwarmOffsetsMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(NODE_OFFSETS_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeSwarmOffsetsMap(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

function writeStoredSwarmOffsets(next: SwarmOffsetsMap): void {
  if (typeof window === "undefined") return;
  try {
    const bounded = sanitizeSwarmOffsetsMap(next);
    window.sessionStorage.setItem(
      NODE_OFFSETS_STORAGE_KEY,
      JSON.stringify(bounded),
    );
  } catch {
    // Storage may be unavailable in sandboxed webviews
  }
}

function getOwnValidOffset(
  offsets: Readonly<Record<string, VirtualNodeOffset>>,
  agentId: string,
): VirtualNodeOffset | undefined {
  if (!Object.prototype.hasOwnProperty.call(offsets, agentId)) return undefined;
  const off = offsets[agentId];
  if (
    !off ||
    typeof off.dx !== "number" ||
    typeof off.dy !== "number" ||
    !Number.isFinite(off.dx) ||
    !Number.isFinite(off.dy)
  ) {
    return undefined;
  }
  return off;
}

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
 * Supports direct-DOM 60fps rAF canvas panning AND individual agent card
 * dragging (0 React renders during drag, O(degree) live edge & island re-routing),
 * Ctrl/Cmd + wheel zoom, Fit-to-View, Reset Layout, WCAG 2.2.2 Pause Motion +
 * visibility auto-pause, Worktree Islands, status-aware edges, and keyboard navigation.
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
  const viewportRef = React.useRef(viewport);
  React.useEffect(() => {
    viewportRef.current = viewport;
  }, [viewport]);

  // Canvas background pan state
  const [isDragging, setIsDragging] = React.useState(false);
  const dragOriginRef = React.useRef<{
    pointerId: number;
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

  // Per-agent draggable card state (60fps direct-DOM rAF, 0 React renders during drag, 1 commit on drop)
  const [nodeOffsetsBySwarm, setNodeOffsetsBySwarm] =
    React.useState<SwarmOffsetsMap>(readStoredSwarmOffsets);
  const didMountOffsetsRef = React.useRef(false);
  React.useEffect(() => {
    if (!didMountOffsetsRef.current) {
      didMountOffsetsRef.current = true;
      return;
    }
    writeStoredSwarmOffsets(nodeOffsetsBySwarm);
  }, [nodeOffsetsBySwarm]);

  const nodeElementsRef = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const islandElementsRef = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const edgeElementsRef = React.useRef<Map<string, VirtualEdgeDomHandle>>(
    new Map(),
  );
  const nodeDragRafRef = React.useRef<number | null>(null);
  const nodeDragCleanupRef = React.useRef<(() => void) | null>(null);
  const isNodeDraggingRef = React.useRef(false);
  const activeDragResyncRef = React.useRef<(() => void) | null>(null);
  const suppressNextClickRef = React.useRef<{
    agentId: string;
    atMs: number;
  } | null>(null);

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

  // Stage 1: Structural base layout (never recomputes on token/timer ticks)
  const baseLayout = React.useMemo(
    () => computeVirtualSwarmLayout(swarm),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [structureKey],
  );

  const swarmStorageKey = swarm.swarmId || "default";
  const activeOffsets = Object.prototype.hasOwnProperty.call(
    nodeOffsetsBySwarm,
    swarmStorageKey,
  )
    ? (nodeOffsetsBySwarm[swarmStorageKey] ?? EMPTY_OFFSETS)
    : EMPTY_OFFSETS;

  // Stage 2: Apply user-dragged card offsets in O(N + E)
  const layout = React.useMemo(
    () => applyNodeOffsetsToLayout(baseLayout, activeOffsets),
    [activeOffsets, baseLayout],
  );

  const hasCustomOffsets = React.useMemo(
    () =>
      baseLayout.nodes.some((n) => {
        const off = getOwnValidOffset(activeOffsets, n.agentId);
        return Boolean(off && (off.dx !== 0 || off.dy !== 0));
      }),
    [activeOffsets, baseLayout.nodes],
  );

  // Pre-indexed adjacency maps for O(degree) live DOM updates during card drag
  const edgesByAgentId = React.useMemo(() => {
    const map = new Map<string, VirtualEdgeLayout[]>();
    for (const edge of layout.edges) {
      const fromList = map.get(edge.fromId);
      if (fromList) fromList.push(edge);
      else map.set(edge.fromId, [edge]);

      if (edge.toId !== edge.fromId) {
        const toList = map.get(edge.toId);
        if (toList) toList.push(edge);
        else map.set(edge.toId, [edge]);
      }
    }
    return map;
  }, [layout.edges]);

  const islandByAgentId = React.useMemo(() => {
    const map = new Map<string, VirtualWorktreeIsland>();
    for (const island of layout.islands) {
      for (const agentId of island.agentIds) {
        map.set(agentId, island);
      }
    }
    return map;
  }, [layout.islands]);

  // Keep latest layout & adjacency refs for window drag listeners without re-binding
  const liveDragContextRef = React.useRef({
    baseLayout,
    layout,
    activeOffsets,
    edgesByAgentId,
    islandByAgentId,
    swarmStorageKey,
  });
  React.useLayoutEffect(() => {
    liveDragContextRef.current = {
      baseLayout,
      layout,
      activeOffsets,
      edgesByAgentId,
      islandByAgentId,
      swarmStorageKey,
    };
    // If a live snapshot reconciled while dragging a card, re-apply live drag DOM
    // positions synchronously before paint so card, edges, and packets never flicker.
    if (isNodeDraggingRef.current) {
      activeDragResyncRef.current?.();
    }
  }, [
    activeOffsets,
    baseLayout,
    edgesByAgentId,
    islandByAgentId,
    layout,
    swarmStorageKey,
  ]);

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

  const fitToView = React.useCallback(
    (overrideBounds?: {
      minX?: number;
      minY?: number;
      width: number;
      height: number;
    }) => {
      const targetBounds =
        overrideBounds ?? liveDragContextRef.current.layout.bounds;
      const el = containerRef.current;
      if (!el) {
        setViewport({ x: 0, y: 0, zoom: 1 });
        return;
      }
      const rect = el.getBoundingClientRect();
      const cw = Math.max(rect.width, 320);
      const ch = Math.max(rect.height, 260);
      const minX = targetBounds.minX ?? 0;
      const minY = targetBounds.minY ?? 0;
      const spanW = Math.max(targetBounds.width - minX, 1);
      const spanH = Math.max(targetBounds.height - minY, 1);
      const scaleX = (cw - 24) / spanW;
      const scaleY = (ch - 24) / spanH;
      const zoom = Math.max(MIN_ZOOM, Math.min(1, Math.min(scaleX, scaleY)));
      const x = Math.round((cw - spanW * zoom) / 2 - minX * zoom);
      const y = Math.round(
        Math.max(12, (ch - spanH * zoom) / 2) - minY * zoom,
      );
      setViewport({ x, y, zoom: Number(zoom.toFixed(2)) });
    },
    [],
  );

  // Fit on initial mount, when swarm/agent count changes, and when container resizes
  // until the user manually pans, zooms, or drags a card.
  const autoFitKey = `${swarm.swarmId}:${swarm.agents.length}`;
  React.useEffect(() => {
    if (isNodeDraggingRef.current) return;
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
      if (nodeDragRafRef.current !== null) {
        window.cancelAnimationFrame(nodeDragRafRef.current);
        nodeDragRafRef.current = null;
      }
      nodeDragCleanupRef.current?.();
      nodeDragCleanupRef.current = null;
    };
  }, []);

  const handleRegisterNodeEl = React.useCallback(
    (agentId: string, el: HTMLDivElement | null) => {
      if (el) nodeElementsRef.current.set(agentId, el);
      else nodeElementsRef.current.delete(agentId);
    },
    [],
  );

  const handleRegisterEdgeDom = React.useCallback(
    (
      edgeId: string,
      slot: keyof VirtualEdgeDomHandle,
      el:
        | SVGPathElement
        | SVGCircleElement
        | HTMLSpanElement
        | HTMLButtonElement
        | null,
    ) => {
      const map = edgeElementsRef.current;
      let handle = map.get(edgeId);
      if (el) {
        if (!handle) {
          handle = {};
          map.set(edgeId, handle);
        }
        if (slot === "pathEl") handle.pathEl = el as SVGPathElement;
        else if (slot === "stoppedMarkerEl") {
          handle.stoppedMarkerEl = el as SVGCircleElement;
        } else if (slot === "packetEl") handle.packetEl = el as HTMLSpanElement;
        else if (slot === "pillEl") handle.pillEl = el as HTMLButtonElement;
      } else if (handle) {
        handle[slot] = null;
        if (
          !handle.pathEl &&
          !handle.stoppedMarkerEl &&
          !handle.packetEl &&
          !handle.pillEl
        ) {
          map.delete(edgeId);
        }
      }
    },
    [],
  );

  const handleSelectAgentGuarded = React.useCallback(
    (agentId: string) => {
      const suppressed = suppressNextClickRef.current;
      if (
        suppressed &&
        suppressed.agentId === agentId &&
        Date.now() - suppressed.atMs < 250
      ) {
        suppressNextClickRef.current = null;
        return;
      }
      onSelectAgent(agentId);
    },
    [onSelectAgent],
  );

  const handleNodePointerDown = React.useCallback(
    (agentId: string, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.pointerType === "touch" && e.isPrimary === false)) return;
      e.stopPropagation();

      // Restore & clean up any interrupted drag cleanly before starting a new drag
      nodeDragCleanupRef.current?.();
      nodeDragCleanupRef.current = null;
      suppressNextClickRef.current = null;

      const ctx = liveDragContextRef.current;
      const baseNode = ctx.baseLayout.nodeById.get(agentId);
      if (!baseNode) return;

      const pointerId = e.pointerId;
      const captureTarget = e.currentTarget;
      const startSwarmKey = ctx.swarmStorageKey;
      const existingOff = getOwnValidOffset(ctx.activeOffsets, agentId) ?? {
        dx: 0,
        dy: 0,
      };
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      let currentDx = existingOff.dx;
      let currentDy = existingOff.dy;
      let moved = false;
      let captured = false;
      let finished = false;

      const setDragDomActive = (active: boolean) => {
        isNodeDraggingRef.current = active;
        const nodeEl = nodeElementsRef.current.get(agentId);
        if (nodeEl) {
          nodeEl.dataset.dragging = active ? "true" : "false";
          nodeEl.style.willChange = active ? "transform" : "";
        }
        if (containerRef.current) {
          containerRef.current.dataset.nodeDragging = active ? "true" : "false";
        }
      };

      const applyNodePositionToDom = (
        dx: number,
        dy: number,
        activeDrag: boolean,
      ) => {
        const latestCtx = liveDragContextRef.current;
        const latestBaseNode =
          latestCtx.baseLayout.nodeById.get(agentId) ?? baseNode;
        const nodeEl = nodeElementsRef.current.get(agentId);
        const liveX = Math.round(latestBaseNode.x + dx);
        const liveY = Math.round(latestBaseNode.y + dy);

        if (nodeEl) {
          nodeEl.style.transform = activeDrag
            ? `translate3d(${liveX}px, ${liveY}px, 0) scale(1.02)`
            : `translate3d(${liveX}px, ${liveY}px, 0)`;
        }

        const liveNode: VirtualNodeLayout = {
          ...latestBaseNode,
          x: liveX,
          y: liveY,
          centerX: liveX + latestBaseNode.width / 2,
          centerY: liveY + latestBaseNode.height / 2,
        };

        // O(degree) update ONLY for edges connected to this dragged card
        const connectedEdges = latestCtx.edgesByAgentId.get(agentId);
        if (connectedEdges) {
          for (const edge of connectedEdges) {
            const src =
              edge.fromId === agentId
                ? liveNode
                : latestCtx.layout.nodeById.get(edge.fromId);
            const dst =
              edge.toId === agentId
                ? liveNode
                : latestCtx.layout.nodeById.get(edge.toId);
            if (!src || !dst) continue;
            const curve = computeDynamicEdgePath(
              src,
              dst,
              edge.kind,
              Boolean(edge.hasReverse),
            );
            const dom = edgeElementsRef.current.get(edge.id);
            if (!dom) continue;
            if (dom.pathEl) {
              dom.pathEl.setAttribute("d", curve.path);
            }
            if (dom.stoppedMarkerEl) {
              dom.stoppedMarkerEl.setAttribute("cx", String(curve.midX));
              dom.stoppedMarkerEl.setAttribute("cy", String(curve.midY));
            }
            if (dom.pillEl) {
              dom.pillEl.style.transform = `translate3d(${curve.midX}px, ${curve.midY}px, 0) translate(-50%, -50%)`;
            }
            if (dom.packetEl) {
              dom.packetEl.style.offsetPath = `path("${curve.path}")`;
            }
          }
        }

        // Keep Worktree Island hugging its member nodes smoothly (0 Map allocations per frame)
        const island = latestCtx.islandByAgentId.get(agentId);
        if (island) {
          const islandEl = islandElementsRef.current.get(island.id);
          if (islandEl) {
            const box = computeIslandBoundsForNodes(
              island,
              latestCtx.layout.nodeById,
              liveNode,
            );
            if (box) {
              islandEl.style.transform = `translate3d(${box.x}px, ${box.y}px, 0)`;
              islandEl.style.width = `${box.width}px`;
              islandEl.style.height = `${box.height}px`;
            }
          }
        }
      };

      const applyLiveDragFrame = () => {
        nodeDragRafRef.current = null;
        if (finished) return;
        applyNodePositionToDom(currentDx, currentDy, true);
      };

      const onWindowPointerMove = (moveEvent: PointerEvent) => {
        if (finished || moveEvent.pointerId !== pointerId) return;
        // Recover cleanly if a mouse release happened outside an iframe/webview boundary
        if (
          moved &&
          moveEvent.pointerType === "mouse" &&
          (moveEvent.buttons & 1) === 0
        ) {
          commitOrRestore(true);
          return;
        }
        const screenDx = moveEvent.clientX - startClientX;
        const screenDy = moveEvent.clientY - startClientY;
        if (!moved && Math.hypot(screenDx, screenDy) <= NODE_DRAG_THRESHOLD_PX) {
          return;
        }
        if (!moved) {
          moved = true;
          userAdjustedViewportRef.current = true;
          setDragDomActive(true);
          activeDragResyncRef.current = () => {
            applyNodePositionToDom(currentDx, currentDy, true);
          };
          try {
            captureTarget.setPointerCapture?.(pointerId);
            captured = true;
          } catch {
            // Some synthetic/detached environments do not support pointer capture
          }
        }
        const liveZoom = viewportRef.current.zoom || 1;
        currentDx = Math.round(existingOff.dx + screenDx / liveZoom);
        currentDy = Math.round(existingOff.dy + screenDy / liveZoom);

        if (nodeDragRafRef.current === null && typeof window !== "undefined") {
          nodeDragRafRef.current = window.requestAnimationFrame(applyLiveDragFrame);
        }
      };

      const detach = () => {
        window.removeEventListener("pointermove", onWindowPointerMove);
        window.removeEventListener("pointerup", onWindowPointerUp);
        window.removeEventListener("pointercancel", onWindowPointerCancel);
        window.removeEventListener("blur", onWindowBlur);
        if (nodeDragRafRef.current !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(nodeDragRafRef.current);
          nodeDragRafRef.current = null;
        }
        if (captured) {
          captured = false;
          try {
            captureTarget.releasePointerCapture?.(pointerId);
          } catch {
            // Ignore if already released
          }
        }
        activeDragResyncRef.current = null;
        setDragDomActive(false);
        nodeDragCleanupRef.current = null;
      };

      const commitOrRestore = (commit: boolean, suppressClick = false) => {
        if (finished) return;
        finished = true;
        detach();
        if (!moved) return;

        const switchedSwarm =
          liveDragContextRef.current.swarmStorageKey !== startSwarmKey;
        if (commit && !switchedSwarm) {
          if (suppressClick) {
            suppressNextClickRef.current = { agentId, atMs: Date.now() };
          }
          // Flush final DOM transform/edges immediately (in case pointerup raced rAF)
          applyNodePositionToDom(currentDx, currentDy, false);
          setNodeOffsetsBySwarm((prev) => {
            const prevSwarm = Object.prototype.hasOwnProperty.call(
              prev,
              startSwarmKey,
            )
              ? (prev[startSwarmKey] ?? {})
              : {};
            const nextSwarm = { ...prevSwarm };
            if (currentDx === 0 && currentDy === 0) {
              delete nextSwarm[agentId];
            } else {
              nextSwarm[agentId] = { dx: currentDx, dy: currentDy };
            }
            const nextMap = { ...prev };
            if (Object.keys(nextSwarm).length === 0) {
              delete nextMap[startSwarmKey];
            } else {
              nextMap[startSwarmKey] = nextSwarm;
            }
            return sanitizeSwarmOffsetsMap(nextMap);
          });
        } else {
          // Pointer cancelled or swarm switched mid-drag: restore pre-drag DOM state
          applyNodePositionToDom(existingOff.dx, existingOff.dy, false);
        }
      };

      const onWindowPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        commitOrRestore(true, true);
      };
      const onWindowPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        commitOrRestore(false, false);
      };
      const onWindowBlur = () => commitOrRestore(true, false);

      window.addEventListener("pointermove", onWindowPointerMove);
      window.addEventListener("pointerup", onWindowPointerUp);
      window.addEventListener("pointercancel", onWindowPointerCancel);
      window.addEventListener("blur", onWindowBlur);
      nodeDragCleanupRef.current = () => commitOrRestore(false);
    },
    [],
  );

  const handleResetLayout = React.useCallback(() => {
    setNodeOffsetsBySwarm((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, swarmStorageKey)) {
        return prev;
      }
      const next = { ...prev };
      delete next[swarmStorageKey];
      return next;
    });
    userAdjustedViewportRef.current = false;
    fitToView(baseLayout.bounds);
  }, [baseLayout.bounds, fitToView, swarmStorageKey]);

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
      if (isNodeDraggingRef.current) return;
      setHoveredAgentId(id);
      if (id) onHoverAgent?.(id);
    },
    [onHoverAgent],
  );

  const handleHoverEdge = React.useCallback((edge: VirtualEdgeLayout | null) => {
    if (isNodeDraggingRef.current) return;
    setHoveredEdge(edge);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only pan on canvas background (not on agent cards, pills, or HUD controls)
    if (
      (e.target as HTMLElement).closest(
        'button, [data-slot="virtual-canvas-hud"], [data-slot="virtual-agent-node-wrapper"]',
      )
    ) {
      return;
    }
    if (e.button !== 0 || (e.pointerType === "touch" && e.isPrimary === false)) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setIsDragging(true);
    dragOriginRef.current = {
      pointerId: e.pointerId,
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
    if (!origin || e.pointerId !== origin.pointerId) return;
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

  const finishPointerDrag = (allowClickDismiss: boolean, pointerId?: number) => {
    const origin = dragOriginRef.current;
    if (pointerId !== undefined && origin && origin.pointerId !== pointerId) {
      return;
    }
    if (dragRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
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

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) =>
    finishPointerDrag(true, e.pointerId);
  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) =>
    finishPointerDrag(false, e.pointerId);
  const handleLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) =>
    finishPointerDrag(false, e.pointerId);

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
      data-node-dragging="false"
      aria-label="Virtual agent floor"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onWheel={handleWheel}
      style={{ contain: "layout paint style" }}
      className={cn(
        "relative flex-1 touch-none overflow-hidden bg-inset select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        fullBleed
          ? "h-full min-h-0 w-full rounded-none border-0"
          : "min-h-[340px] rounded-[14px] border border-hairline",
        isDragging ? "cursor-grabbing" : "cursor-grab data-[node-dragging=true]:cursor-grabbing",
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
            ref={(el) => {
              if (el) islandElementsRef.current.set(island.id, el);
              else islandElementsRef.current.delete(island.id);
            }}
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

        {/* Status-Aware Directional Hierarchy, Subagent Tether, Talk, and Conflict Edges */}
        <VirtualEdgeLayer
          edges={layout.edges}
          width={layout.bounds.width}
          height={layout.bounds.height}
          highlightedAgentId={activeHoverAgent}
          highlightedPair={activePair}
          motionPaused={effectiveMotionPaused}
          onHoverEdge={handleHoverEdge}
          onSelectEdge={handleSelectEdge}
          onRegisterEdgeDom={handleRegisterEdgeDom}
        />

        {/* Per-Node Memoized Draggable Agent Cards */}
        {layout.nodes.map((nodeLayout) => {
          const agent = agentById.get(nodeLayout.agentId);
          if (!agent) return null;
          const isSpotlit = Boolean(
            (activePair &&
              (agent.id === activePair.fromId ||
                agent.id === activePair.toId)) ||
              activeHoverAgent === agent.id,
          );
          const isDimmed =
            hasSpotlight &&
            !isSpotlit &&
            agent.id !== selectedAgentId;
          const animal = resolveAgentAnimalIdentity(agent);

          return (
            <VirtualAgentNode
              key={agent.id}
              agent={agent}
              layout={nodeLayout}
              isSelected={agent.id === selectedAgentId}
              isSpotlit={isSpotlit}
              isDimmed={isDimmed}
              motionPaused={effectiveMotionPaused}
              animalEmoji={animal?.emoji}
              animalLabel={animal?.label}
              whisper={whisperByAgentId.get(agent.id)}
              onSelect={handleSelectAgentGuarded}
              onHover={handleHoverAgent}
              onNodePointerDown={handleNodePointerDown}
              onRegisterNodeEl={handleRegisterNodeEl}
            />
          );
        })}
      </div>

      {/* Bottom-left Legend Pill */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-2.5 left-3 hidden items-center gap-3 rounded-full border border-hairline-strong/80 bg-popover-solid/95 px-3 py-1 text-[11px] font-medium text-body shadow-bevel-surface backdrop-blur-sm sm:flex"
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-brand shadow-[0_0_0_2px_var(--accent-soft)]" />
          <span className="text-ink">Active</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-info" />
          <span>Subagent</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-warn" />
          <span>Paused</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full border border-hairline-strong bg-inset" />
          <span className="text-muted-ink">Stopped</span>
        </span>
        {!inspectorOpen && (
          <>
            <span className="text-hairline-strong">·</span>
            <span className="text-muted-ink">
              Drag cards · Click to inspect &amp; DM
            </span>
          </>
        )}
      </div>

      {/* Bottom-right Compact HUD Controls (Zoom, Fit, Reset Layout, WCAG 2.2.2 Pause Motion) */}
      <div
        data-slot="virtual-canvas-hud"
        data-inspector-offset={inspectorOpen ? "true" : "false"}
        className={cn(
          "absolute bottom-2.5 z-20 flex items-center gap-1 rounded-[10px] border border-hairline-strong bg-popover-solid/95 p-1 shadow-rayu-1 backdrop-blur-sm transition-[right] duration-150",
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
          className="grid size-6 cursor-pointer place-items-center rounded-md text-body transition-colors hover:bg-hover hover:text-ink"
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </button>

        <span
          data-testid="virtual-zoom-pct"
          className="min-w-[40px] text-center font-mono text-[11px] font-semibold text-ink tabular-nums"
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
          className="grid size-6 cursor-pointer place-items-center rounded-md text-body transition-colors hover:bg-hover hover:text-ink"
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
          className="grid size-6 cursor-pointer place-items-center rounded-md text-body transition-colors hover:bg-hover hover:text-ink"
        >
          <Maximize2 className="size-3" aria-hidden="true" />
        </button>

        {hasCustomOffsets && (
          <button
            type="button"
            data-testid="virtual-reset-layout-btn"
            aria-label="Reset card positions"
            title="Reset card positions to auto-layout"
            onClick={handleResetLayout}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-brand/35 bg-brand-softer px-2 text-[11px] font-semibold text-brand-text transition-colors hover:bg-brand/20"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span className="hidden sm:inline">Reset</span>
          </button>
        )}

        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-hairline-strong" />

        <button
          type="button"
          data-testid="virtual-pause-motion-btn"
          aria-pressed={motionPaused}
          title={motionPaused ? "Resume signal motion" : "Pause signal motion"}
          onClick={() => setMotionPaused((prev) => !prev)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors",
            motionPaused
              ? "border-warn/40 bg-warn-soft font-semibold text-warn"
              : "border-transparent text-body hover:bg-hover hover:text-ink",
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
