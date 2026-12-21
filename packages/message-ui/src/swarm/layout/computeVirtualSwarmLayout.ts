import { isCoordinatorAgent } from "../helpers";
import type {
  SharedSwarmAgent,
  SharedSwarmBoardKind,
  SharedSwarmBoardMessage,
  SharedSwarmConflict,
  SharedSwarmState,
} from "../types";

export const VIRTUAL_NODE_WIDTH = 224;
export const VIRTUAL_NODE_HEIGHT = 114;
export const VIRTUAL_SUBAGENT_WIDTH = 204;
export const VIRTUAL_SUBAGENT_HEIGHT = 98;

const TIER_0_Y = 34;
const TIER_1_Y = 206;
const TIER_2_Y = 386;
const NODE_GAP_X = 32;
const ISLAND_PAD_X = 18;
const ISLAND_PAD_TOP = 34;
const ISLAND_PAD_BOTTOM = 16;
const ISLAND_GAP_X = 28;
const CANVAS_PAD_X = 48;
const CANVAS_PAD_BOTTOM = 56;

export interface VirtualNodeLayout {
  agentId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  tier: 0 | 1 | 2;
}

export interface VirtualWorktreeIsland {
  id: string;
  label: string;
  branch: string;
  x: number;
  y: number;
  width: number;
  height: number;
  agentIds: string[];
  hasConflict: boolean;
}

export type VirtualEdgeKind =
  | "hierarchy"
  | "subagent"
  | "dm"
  | "report"
  | "broadcast"
  | "channel"
  | "spawn"
  | "conflict";

export type VirtualEdgeStatus =
  | "active"
  | "paused"
  | "completed"
  | "stopped"
  | "failed";

export interface VirtualNodeOffset {
  dx: number;
  dy: number;
}

export interface VirtualEdgeLayout {
  id: string;
  fromId: string;
  toId: string;
  kind: VirtualEdgeKind;
  edgeStatus: VirtualEdgeStatus;
  path: string;
  midX: number;
  midY: number;
  /** Latest talk preview label for clickable midpoint pills (omitted for structural edges). */
  label?: string;
  messageId?: string;
  messageCount?: number;
  isAnimated: boolean;
  /** True when the opposite directional talk edge also exists (keeps bidirectional arcs separated during drag). */
  hasReverse?: boolean;
}

export interface VirtualSwarmLayout {
  nodes: VirtualNodeLayout[];
  nodeById: ReadonlyMap<string, VirtualNodeLayout>;
  islands: VirtualWorktreeIsland[];
  edges: VirtualEdgeLayout[];
  bounds: {
    minX?: number;
    minY?: number;
    width: number;
    height: number;
  };
  structureKey: string;
}

function isSubagentLike(agent: SharedSwarmAgent): boolean {
  return (
    agent.kind === "subagent" ||
    agent.kind === "review" ||
    agent.kind === "judge" ||
    agent.worktree === "in-process"
  );
}

function computeQuadraticArc(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  curveOffset: number,
): { path: string; midX: number; midY: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy) || 1;
  // Perpendicular unit vector
  const nx = -dy / dist;
  const ny = dx / dist;
  const cx = (x1 + x2) / 2 + nx * curveOffset;
  const cy = (y1 + y2) / 2 + ny * curveOffset;
  // Midpoint at t = 0.5 on quadratic Bezier: 0.25*P0 + 0.5*C + 0.25*P1
  const midX = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
  const midY = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
  return {
    path: `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    midX,
    midY,
  };
}

function computeVerticalBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { path: string; midX: number; midY: number } {
  const midY = (y1 + y2) / 2;
  return {
    path: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${midY.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    midX: (x1 + x2) / 2,
    midY,
  };
}

function computeHorizontalBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { path: string; midX: number; midY: number } {
  const midX = (x1 + x2) / 2;
  return {
    path: `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${midX.toFixed(1)} ${y1.toFixed(1)}, ${midX.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    midX,
    midY: (y1 + y2) / 2,
  };
}

/**
 * Single-source dynamic edge router shared by initial auto-layout, offset
 * recomputation, and the 60fps direct-DOM drag hot path. Anchors cleanly to
 * visible card perimeters regardless of where the user drags any card.
 */
export function computeDynamicEdgePath(
  src: Pick<VirtualNodeLayout, "x" | "y" | "width" | "height" | "centerX" | "centerY">,
  dst: Pick<VirtualNodeLayout, "x" | "y" | "width" | "height" | "centerX" | "centerY">,
  kind: VirtualEdgeKind,
  hasReverse = false,
): { path: string; midX: number; midY: number } {
  const dx = dst.centerX - src.centerX;
  const dy = dst.centerY - src.centerY;

  if (kind === "conflict") {
    return computeQuadraticArc(src.centerX, src.y, dst.centerX, dst.y, -38);
  }

  if (kind === "hierarchy" || kind === "subagent") {
    const isPredominantlyVertical =
      Math.abs(dy) >= Math.abs(dx) * 0.55 || Math.abs(dx) < 20;
    if (isPredominantlyVertical) {
      return dy >= 0
        ? computeVerticalBezier(src.centerX, src.y + src.height, dst.centerX, dst.y)
        : computeVerticalBezier(src.centerX, src.y, dst.centerX, dst.y + dst.height);
    }
    return dx >= 0
      ? computeHorizontalBezier(src.x + src.width, src.centerY, dst.x, dst.centerY)
      : computeHorizontalBezier(src.x, src.centerY, dst.x + dst.width, dst.centerY);
  }

  // Talk edges (dm, report, spawn, broadcast, channel)
  const sameRowBand = Math.abs(dy) < Math.min(src.height, dst.height) * 0.65;
  if (sameRowBand) {
    const leftToRight = src.centerX <= dst.centerX;
    const y1 = leftToRight ? src.y : src.y + src.height;
    const y2 = leftToRight ? dst.y : dst.y + dst.height;
    const offset = -Math.min(54, Math.max(32, Math.abs(dst.centerX - src.centerX) * 0.12));
    return computeQuadraticArc(src.centerX, y1, dst.centerX, y2, offset);
  }

  const isPredominantlyVertical = Math.abs(dy) >= Math.abs(dx) * 0.55;
  if (isPredominantlyVertical) {
    const y1 = dy >= 0 ? src.y + src.height : src.y;
    const y2 = dy >= 0 ? dst.y : dst.y + dst.height;
    return computeQuadraticArc(
      src.centerX,
      y1,
      dst.centerX,
      y2,
      hasReverse ? 34 : 20,
    );
  }

  const x1 = dx >= 0 ? src.x + src.width : src.x;
  const x2 = dx >= 0 ? dst.x : dst.x + dst.width;
  return computeQuadraticArc(
    x1,
    src.centerY,
    x2,
    dst.centerY,
    hasReverse ? 34 : 20,
  );
}

/**
 * Recomputes a Worktree Island's tight bounding box around its member nodes.
 * Shared by static offset layout and live 60fps drag DOM updates (accepts an
 * optional `overrideNode` so hot drag frames allocate zero Maps).
 */
export function computeIslandBoundsForNodes(
  island: Pick<VirtualWorktreeIsland, "agentIds">,
  nodeById: ReadonlyMap<string, Pick<VirtualNodeLayout, "x" | "y" | "width" | "height">>,
  overrideNode?: Pick<VirtualNodeLayout, "agentId" | "x" | "y" | "width" | "height">,
): { x: number; y: number; width: number; height: number } | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let found = 0;

  for (const agentId of island.agentIds) {
    const node =
      overrideNode && overrideNode.agentId === agentId
        ? overrideNode
        : nodeById.get(agentId);
    if (!node) continue;
    found += 1;
    if (node.x < minX) minX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.x + node.width > maxX) maxX = node.x + node.width;
    if (node.y + node.height > maxY) maxY = node.y + node.height;
  }

  if (found === 0) return null;
  return {
    x: minX - ISLAND_PAD_X,
    y: minY - ISLAND_PAD_TOP,
    width: maxX - minX + ISLAND_PAD_X * 2,
    height: maxY - minY + ISLAND_PAD_TOP + ISLAND_PAD_BOTTOM,
  };
}

function resolveStructuralEdgeStatus(
  parentAgent: SharedSwarmAgent | undefined,
  childAgent: SharedSwarmAgent,
): VirtualEdgeStatus {
  // If either child or parent is stopped/failed, halt the connecting tether too
  if (childAgent.state === "stopped" || parentAgent?.state === "stopped") {
    return "stopped";
  }
  if (childAgent.state === "failed" || parentAgent?.state === "failed") {
    return "failed";
  }
  switch (childAgent.state) {
    case "running":
    case "coordinating":
      return "active";
    case "paused":
    case "blocked":
      return "paused";
    case "completed":
      return "completed";
  }
}

function resolveTalkEdgeStatus(
  fromAgent: SharedSwarmAgent | undefined,
  toAgent: SharedSwarmAgent | undefined,
): VirtualEdgeStatus {
  const endpoints = [fromAgent, toAgent].filter(
    (a): a is SharedSwarmAgent => Boolean(a),
  );
  if (endpoints.length === 0) return "completed";

  // Stopped / failed / paused status on either connected agent stops the line
  if (endpoints.some((a) => a.state === "stopped")) return "stopped";
  if (endpoints.some((a) => a.state === "failed")) return "failed";
  if (endpoints.some((a) => a.state === "paused" || a.state === "blocked")) {
    return "paused";
  }

  // If a non-coordinator endpoint has completed (e.g. a worker's finished subagent
  // or a finished peer worker), halt talk animation cleanly as completed.
  const nonCoordinators = endpoints.filter((a) => !isCoordinatorAgent(a));
  if (nonCoordinators.length > 0) {
    if (nonCoordinators.some((a) => a.state === "completed")) {
      return "completed";
    }
    return nonCoordinators.some((a) => a.state === "running")
      ? "active"
      : "completed";
  }

  return endpoints.some(
    (a) => a.state === "running" || a.state === "coordinating",
  )
    ? "active"
    : "completed";
}

function resolveAgentIdByHandle(
  handle: string | undefined,
  agents: readonly SharedSwarmAgent[],
  idLookup: ReadonlyMap<string, string>,
): string | undefined {
  if (!handle) return undefined;
  const cleaned = handle.trim().replace(/^@/, "").toLowerCase();
  if (!cleaned) return undefined;
  const direct = idLookup.get(cleaned);
  if (direct) return direct;
  if (cleaned === "coordinator" || cleaned === "main" || cleaned === "root") {
    return agents.find((a) => isCoordinatorAgent(a))?.id;
  }
  return undefined;
}

function boardKindToEdgeKind(
  kind: SharedSwarmBoardKind | undefined,
  isBroadcast = false,
): VirtualEdgeKind {
  if (isBroadcast) return "broadcast";
  switch (kind) {
    case "report":
    case "plan":
      return "report";
    case "dm":
      return "dm";
    case "channel":
      return "channel";
    case "spawn":
    case "subagent":
      return "spawn";
    case "broadcast":
    default:
      return "broadcast";
  }
}

/**
 * Produces a lightweight topology signature so callers can memoize
 * `computeVirtualSwarmLayout` cleanly without recomputing on timer or token ticks.
 */
export function computeVirtualSwarmStructureKey(
  agents: readonly SharedSwarmAgent[],
  messages: readonly SharedSwarmBoardMessage[],
  conflicts: readonly SharedSwarmConflict[] = [],
): string {
  const agentKey = agents
    .map(
      (a) =>
        `${a.id}:${a.sessionId ?? ""}:${a.name}:${a.kind ?? ""}:${a.isCoordinator ? 1 : 0}:${a.role}:${a.parentId ?? ""}:${a.reportsTo ?? ""}:${a.worktree}:${a.worktreePath ? 1 : 0}:${a.state}`,
    )
    .join("|");
  // Match computeVirtualSwarmLayout's exact 40-message scan window
  const recentMsgKey = messages
    .slice(-40)
    .map(
      (m) =>
        `${m.id}:${m.fromId ?? m.from}->${m.toId ?? m.to}:${m.kind ?? ""}:${(m.tldr || m.text).slice(0, 40)}`,
    )
    .join("|");
  const conflictKey = conflicts.map((c) => `${c.file}:${c.agentIds.join(",")}`).join("|");
  return `${agentKey}#${recentMsgKey}#${conflictKey}`;
}

/**
 * Pure O(N) deterministic spatial layout engine for the Virtual Agent Floor.
 * Arranges:
 * - Tier 0: Coordinator(s)
 * - Tier 1: Swarm Workers grouped into Git Worktree Islands
 * - Tier 2: Ephemeral Subagents tethered below their spawning parent
 *   (automatically promotes to Tier 1 when no persistent workers exist).
 */
export function computeVirtualSwarmLayout(
  swarm: Pick<SharedSwarmState, "agents" | "messages" | "conflicts">,
): VirtualSwarmLayout {
  const { agents, messages, conflicts = [] } = swarm;
  const structureKey = computeVirtualSwarmStructureKey(agents, messages, conflicts);

  if (agents.length === 0) {
    return {
      nodes: [],
      nodeById: new Map(),
      islands: [],
      edges: [],
      bounds: { minX: 0, minY: 0, width: 640, height: 320 },
      structureKey,
    };
  }

  const coordinators: SharedSwarmAgent[] = [];
  const workers: SharedSwarmAgent[] = [];
  const subagents: SharedSwarmAgent[] = [];

  for (const agent of agents) {
    if (isCoordinatorAgent(agent)) {
      coordinators.push(agent);
    } else if (isSubagentLike(agent)) {
      subagents.push(agent);
    } else {
      workers.push(agent);
    }
  }

  // Group Tier-1 workers by worktree bucket so isolated git worktrees form visual islands
  const workerGroups = new Map<string, SharedSwarmAgent[]>();
  for (const worker of workers) {
    const key = worker.worktree?.trim() || "main";
    const list = workerGroups.get(key) ?? [];
    list.push(worker);
    workerGroups.set(key, list);
  }

  const conflictAgentIds = new Set<string>();
  for (const conflict of conflicts) {
    for (const id of conflict.agentIds) conflictAgentIds.add(id);
  }

  // Measure Tier 1 width (islands + nodes)
  interface MeasuredGroup {
    key: string;
    agents: SharedSwarmAgent[];
    isIsland: boolean;
    width: number;
  }
  const measuredGroups: MeasuredGroup[] = [];
  for (const [key, groupAgents] of workerGroups.entries()) {
    const isIsland =
      key.startsWith("wt/") ||
      groupAgents.some((a) => Boolean(a.worktreePath)) ||
      (workerGroups.size > 1 && groupAgents.length > 0);
    const innerWidth =
      groupAgents.length * VIRTUAL_NODE_WIDTH +
      Math.max(0, groupAgents.length - 1) * NODE_GAP_X;
    measuredGroups.push({
      key,
      agents: groupAgents,
      isIsland,
      width: isIsland ? innerWidth + ISLAND_PAD_X * 2 : innerWidth,
    });
  }

  const tier1Width =
    measuredGroups.reduce((acc, g) => acc + g.width, 0) +
    Math.max(0, measuredGroups.length - 1) * ISLAND_GAP_X;

  const tier0Width =
    coordinators.length * VIRTUAL_NODE_WIDTH +
    Math.max(0, coordinators.length - 1) * NODE_GAP_X;

  const tier2Width =
    subagents.length * VIRTUAL_SUBAGENT_WIDTH +
    Math.max(0, subagents.length - 1) * NODE_GAP_X;

  const contentWidth = Math.max(tier0Width, tier1Width, tier2Width, 520);
  const totalWidth = contentWidth + CANVAS_PAD_X * 2;

  const nodes: VirtualNodeLayout[] = [];
  const nodeById = new Map<string, VirtualNodeLayout>();
  const islands: VirtualWorktreeIsland[] = [];

  // Place Tier 0 (Coordinators) centered horizontally
  let cursorX = CANVAS_PAD_X + (contentWidth - tier0Width) / 2;
  for (const coord of coordinators) {
    const layout: VirtualNodeLayout = {
      agentId: coord.id,
      x: cursorX,
      y: TIER_0_Y,
      width: VIRTUAL_NODE_WIDTH,
      height: VIRTUAL_NODE_HEIGHT,
      centerX: cursorX + VIRTUAL_NODE_WIDTH / 2,
      centerY: TIER_0_Y + VIRTUAL_NODE_HEIGHT / 2,
      tier: 0,
    };
    nodes.push(layout);
    nodeById.set(coord.id, layout);
    cursorX += VIRTUAL_NODE_WIDTH + NODE_GAP_X;
  }

  // Place Tier 1 (Workers grouped into Worktree Islands)
  let groupX = CANVAS_PAD_X + (contentWidth - tier1Width) / 2;
  for (const group of measuredGroups) {
    const startX = group.isIsland ? groupX + ISLAND_PAD_X : groupX;
    let nodeX = startX;
    for (const worker of group.agents) {
      const layout: VirtualNodeLayout = {
        agentId: worker.id,
        x: nodeX,
        y: TIER_1_Y,
        width: VIRTUAL_NODE_WIDTH,
        height: VIRTUAL_NODE_HEIGHT,
        centerX: nodeX + VIRTUAL_NODE_WIDTH / 2,
        centerY: TIER_1_Y + VIRTUAL_NODE_HEIGHT / 2,
        tier: 1,
      };
      nodes.push(layout);
      nodeById.set(worker.id, layout);
      nodeX += VIRTUAL_NODE_WIDTH + NODE_GAP_X;
    }

    if (group.isIsland) {
      islands.push({
        id: `island:${group.key}`,
        label: group.key === "main" ? "Main workspace" : group.key,
        branch: group.key,
        x: groupX,
        y: TIER_1_Y - ISLAND_PAD_TOP,
        width: group.width,
        height: VIRTUAL_NODE_HEIGHT + ISLAND_PAD_TOP + ISLAND_PAD_BOTTOM,
        agentIds: group.agents.map((a) => a.id),
        hasConflict: group.agents.some((a) => conflictAgentIds.has(a.id)),
      });
    }

    groupX += group.width + ISLAND_GAP_X;
  }

  // Build lookup for matching parent/message handles (id, name, or sessionId) to rendered node IDs
  const idLookup = new Map<string, string>();
  for (const a of agents) {
    idLookup.set(a.id.toLowerCase(), a.id);
    idLookup.set(a.name.toLowerCase(), a.id);
    if (a.sessionId) {
      idLookup.set(a.sessionId.toLowerCase(), a.id);
    }
  }

  // Place Tier 2 (Subagents) — promote to TIER_1_Y when there are no Tier-1 workers!
  const subagentY = workers.length > 0 ? TIER_2_Y : TIER_1_Y;
  // Sort subagents by their parent's X position to minimize edge crossings
  const sortedSubagents = [...subagents].sort((a, b) => {
    const resolvedA =
      (a.parentId && nodeById.has(a.parentId)
        ? a.parentId
        : resolveAgentIdByHandle(a.parentId, agents, idLookup)) ?? undefined;
    const resolvedB =
      (b.parentId && nodeById.has(b.parentId)
        ? b.parentId
        : resolveAgentIdByHandle(b.parentId, agents, idLookup)) ?? undefined;
    const pxA = (resolvedA ? nodeById.get(resolvedA)?.centerX : undefined) ?? 0;
    const pxB = (resolvedB ? nodeById.get(resolvedB)?.centerX : undefined) ?? 0;
    return pxA - pxB;
  });

  let subX = CANVAS_PAD_X + (contentWidth - tier2Width) / 2;
  for (const sub of sortedSubagents) {
    const layout: VirtualNodeLayout = {
      agentId: sub.id,
      x: subX,
      y: subagentY,
      width: VIRTUAL_SUBAGENT_WIDTH,
      height: VIRTUAL_SUBAGENT_HEIGHT,
      centerX: subX + VIRTUAL_SUBAGENT_WIDTH / 2,
      centerY: subagentY + VIRTUAL_SUBAGENT_HEIGHT / 2,
      tier: workers.length > 0 ? 2 : 1,
    };
    nodes.push(layout);
    nodeById.set(sub.id, layout);
    subX += VIRTUAL_SUBAGENT_WIDTH + NODE_GAP_X;
  }

  const agentById = new Map<string, SharedSwarmAgent>();
  for (const a of agents) {
    agentById.set(a.id, a);
  }

  const edges: VirtualEdgeLayout[] = [];
  const defaultCoordId = coordinators[0]?.id;

  // 1. Structural hierarchy / subagent tether edges (follow child + parent status)
  for (const agent of agents) {
    if (isCoordinatorAgent(agent)) continue;
    const targetNode = nodeById.get(agent.id);
    if (!targetNode) continue;

    const parentId =
      (agent.parentId && nodeById.has(agent.parentId)
        ? agent.parentId
        : resolveAgentIdByHandle(agent.parentId, agents, idLookup)) ??
      resolveAgentIdByHandle(agent.reportsTo, agents, idLookup) ??
      defaultCoordId;

    if (!parentId || parentId === agent.id) continue;
    const parentNode = nodeById.get(parentId);
    if (!parentNode) continue;

    const isSub = isSubagentLike(agent);
    const kind: VirtualEdgeKind = isSub ? "subagent" : "hierarchy";
    const edgeStatus = resolveStructuralEdgeStatus(agentById.get(parentId), agent);
    const curve = computeDynamicEdgePath(parentNode, targetNode, kind, false);
    edges.push({
      id: `struct:${parentId}->${agent.id}`,
      fromId: parentId,
      toId: agent.id,
      kind,
      edgeStatus,
      path: curve.path,
      midX: curve.midX,
      midY: curve.midY,
      isAnimated: edgeStatus === "active",
    });
  }

  // 2. Inter-agent Talk Edges (deduplicated per directional pair, newest wins)
  interface TalkAggregate {
    fromId: string;
    toId: string;
    kind: VirtualEdgeKind;
    latestMessage: SharedSwarmBoardMessage;
    count: number;
  }
  const talkMap = new Map<string, TalkAggregate>();
  const recentMessages = messages.slice(-40);

  for (const msg of recentMessages) {
    if (msg.kind === "file_touch" || msg.kind === "lifecycle") continue;
    const fromId =
      resolveAgentIdByHandle(msg.fromId, agents, idLookup) ??
      resolveAgentIdByHandle(msg.from, agents, idLookup);
    if (!fromId) continue;

    const toLower = msg.to.trim().toLowerCase();
    const isBroadcast =
      msg.kind === "broadcast" ||
      toLower === "all" ||
      toLower === "swarm" ||
      toLower === "@all" ||
      toLower.startsWith("#");

    const targets: string[] = [];
    if (isBroadcast) {
      // Fan out to up to 4 peer agents, prioritizing active agents so stopped ones don't starve live ones
      const activePeers = agents.filter(
        (a) =>
          a.id !== fromId &&
          (a.state === "running" || a.state === "coordinating"),
      );
      const otherPeers = agents.filter(
        (a) =>
          a.id !== fromId &&
          a.state !== "running" &&
          a.state !== "coordinating",
      );
      for (const a of [...activePeers, ...otherPeers]) {
        if (targets.length >= 4) break;
        targets.push(a.id);
      }
    } else {
      const toId =
        resolveAgentIdByHandle(msg.toId, agents, idLookup) ??
        resolveAgentIdByHandle(msg.to, agents, idLookup);
      if (toId && toId !== fromId) {
        targets.push(toId);
      }
    }

    const edgeKind = boardKindToEdgeKind(msg.kind, isBroadcast);
    for (const toId of targets) {
      const pairKey = `${fromId}->${toId}`;
      const prev = talkMap.get(pairKey);
      // Delete and re-insert so talkMap iteration order always reflects recency
      if (prev) talkMap.delete(pairKey);
      talkMap.set(pairKey, {
        fromId,
        toId,
        kind: edgeKind,
        latestMessage: msg,
        count: (prev?.count ?? 0) + 1,
      });
    }
  }

  // Keep the 3 most recent ACTIVE talk pulses animated for 60fps smoothness;
  // stopped, paused, completed, and failed endpoints NEVER animate.
  const talkEntries = Array.from(talkMap.values()).map((entry) => ({
    entry,
    edgeStatus: resolveTalkEdgeStatus(
      agentById.get(entry.fromId),
      agentById.get(entry.toId),
    ),
  }));
  const activeTalkIndices = talkEntries
    .map((item, i) => (item.edgeStatus === "active" ? i : -1))
    .filter((i) => i >= 0);
  const animatedActiveSet = new Set(activeTalkIndices.slice(-3));

  talkEntries.forEach(({ entry, edgeStatus }, idx) => {
    const src = nodeById.get(entry.fromId);
    const dst = nodeById.get(entry.toId);
    if (!src || !dst) return;

    const hasReverse = talkMap.has(`${entry.toId}->${entry.fromId}`);
    const arc = computeDynamicEdgePath(src, dst, entry.kind, hasReverse);
    const rawPreview = entry.latestMessage.tldr || entry.latestMessage.text;
    const label =
      rawPreview.length > 34 ? `${rawPreview.slice(0, 31).trim()}...` : rawPreview;

    edges.push({
      id: `talk:${entry.fromId}->${entry.toId}`,
      fromId: entry.fromId,
      toId: entry.toId,
      kind: entry.kind,
      edgeStatus,
      path: arc.path,
      midX: arc.midX,
      midY: arc.midY,
      label,
      messageId: entry.latestMessage.id,
      messageCount: entry.count,
      isAnimated: edgeStatus === "active" && animatedActiveSet.has(idx),
      hasReverse,
    });
  });

  // 3. File-conflict dashed arcs between workers editing the same file
  for (const conflict of conflicts) {
    if (conflict.agentIds.length < 2) continue;
    const a = nodeById.get(conflict.agentIds[0]!);
    const b = nodeById.get(conflict.agentIds[1]!);
    if (!a || !b) continue;
    const arc = computeDynamicEdgePath(a, b, "conflict", false);
    edges.push({
      id: `conflict:${conflict.file}`,
      fromId: a.agentId,
      toId: b.agentId,
      kind: "conflict",
      edgeStatus: "failed",
      path: arc.path,
      midX: arc.midX,
      midY: arc.midY,
      label: `conflict: ${conflict.file.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? conflict.file}`,
      isAnimated: false,
    });
  }

  const maxBottom = nodes.reduce(
    (max, n) => Math.max(max, n.y + n.height),
    TIER_0_Y + VIRTUAL_NODE_HEIGHT,
  );

  return {
    nodes,
    nodeById,
    islands,
    edges,
    bounds: {
      minX: 0,
      minY: 0,
      width: Math.ceil(totalWidth),
      height: Math.ceil(maxBottom + CANVAS_PAD_BOTTOM),
    },
    structureKey,
  };
}

function getSafeNodeOffset(
  offsets: Readonly<Record<string, VirtualNodeOffset>>,
  agentId: string,
): VirtualNodeOffset | null {
  if (!Object.prototype.hasOwnProperty.call(offsets, agentId)) return null;
  const off = offsets[agentId];
  if (
    !off ||
    typeof off !== "object" ||
    typeof off.dx !== "number" ||
    typeof off.dy !== "number" ||
    !Number.isFinite(off.dx) ||
    !Number.isFinite(off.dy)
  ) {
    return null;
  }
  return off.dx !== 0 || off.dy !== 0 ? off : null;
}

/**
 * Applies user-dragged `{ dx, dy }` card offsets onto a memoized base layout in
 * O(N + E), recomputing only moved nodes, affected worktree island boxes, and
 * connected edge curves without re-running topology/message scans.
 */
export function applyNodeOffsetsToLayout(
  baseLayout: VirtualSwarmLayout,
  offsets: Readonly<Record<string, VirtualNodeOffset>>,
): VirtualSwarmLayout {
  const movedIds = new Set<string>();
  for (const node of baseLayout.nodes) {
    if (getSafeNodeOffset(offsets, node.agentId)) {
      movedIds.add(node.agentId);
    }
  }
  if (movedIds.size === 0) {
    return baseLayout;
  }

  const nextNodeById = new Map<string, VirtualNodeLayout>();
  const nextNodes: VirtualNodeLayout[] = baseLayout.nodes.map((node) => {
    const off = getSafeNodeOffset(offsets, node.agentId);
    if (!off) {
      nextNodeById.set(node.agentId, node);
      return node;
    }
    const x = Math.round(node.x + off.dx);
    const y = Math.round(node.y + off.dy);
    const updated: VirtualNodeLayout = {
      ...node,
      x,
      y,
      centerX: x + node.width / 2,
      centerY: y + node.height / 2,
    };
    nextNodeById.set(node.agentId, updated);
    return updated;
  });

  const nextIslands: VirtualWorktreeIsland[] = baseLayout.islands.map((island) => {
    if (!island.agentIds.some((id) => movedIds.has(id))) {
      return island;
    }
    const nextBox = computeIslandBoundsForNodes(island, nextNodeById);
    return nextBox ? { ...island, ...nextBox } : island;
  });

  const nextEdges: VirtualEdgeLayout[] = baseLayout.edges.map((edge) => {
    if (!movedIds.has(edge.fromId) && !movedIds.has(edge.toId)) {
      return edge;
    }
    const src = nextNodeById.get(edge.fromId);
    const dst = nextNodeById.get(edge.toId);
    if (!src || !dst) return edge;
    const curve = computeDynamicEdgePath(
      src,
      dst,
      edge.kind,
      Boolean(edge.hasReverse),
    );
    return {
      ...edge,
      path: curve.path,
      midX: curve.midX,
      midY: curve.midY,
    };
  });

  let minX = baseLayout.bounds.minX ?? 0;
  let minY = baseLayout.bounds.minY ?? 0;
  let maxRight = baseLayout.bounds.width;
  let maxBottom = baseLayout.bounds.height;
  for (const node of nextNodes) {
    if (node.x - CANVAS_PAD_X < minX) {
      minX = node.x - CANVAS_PAD_X;
    }
    if (node.y - TIER_0_Y < minY) {
      minY = node.y - TIER_0_Y;
    }
    if (node.x + node.width + CANVAS_PAD_X > maxRight) {
      maxRight = node.x + node.width + CANVAS_PAD_X;
    }
    if (node.y + node.height + CANVAS_PAD_BOTTOM > maxBottom) {
      maxBottom = node.y + node.height + CANVAS_PAD_BOTTOM;
    }
  }
  for (const island of nextIslands) {
    if (island.x - CANVAS_PAD_X < minX) {
      minX = island.x - CANVAS_PAD_X;
    }
    if (island.y - TIER_0_Y < minY) {
      minY = island.y - TIER_0_Y;
    }
    if (island.x + island.width + CANVAS_PAD_X > maxRight) {
      maxRight = island.x + island.width + CANVAS_PAD_X;
    }
    if (island.y + island.height + CANVAS_PAD_BOTTOM > maxBottom) {
      maxBottom = island.y + island.height + CANVAS_PAD_BOTTOM;
    }
  }

  return {
    nodes: nextNodes,
    nodeById: nextNodeById,
    islands: nextIslands,
    edges: nextEdges,
    bounds: {
      minX: Math.floor(minX),
      minY: Math.floor(minY),
      width: Math.ceil(maxRight),
      height: Math.ceil(maxBottom),
    },
    structureKey: baseLayout.structureKey,
  };
}
