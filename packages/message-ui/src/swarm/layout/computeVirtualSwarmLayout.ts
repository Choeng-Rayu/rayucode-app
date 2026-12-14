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

export interface VirtualEdgeLayout {
  id: string;
  fromId: string;
  toId: string;
  kind: VirtualEdgeKind;
  path: string;
  midX: number;
  midY: number;
  /** Latest talk preview label for clickable midpoint pills (omitted for structural edges). */
  label?: string;
  messageId?: string;
  messageCount?: number;
  isAnimated: boolean;
}

export interface VirtualSwarmLayout {
  nodes: VirtualNodeLayout[];
  nodeById: ReadonlyMap<string, VirtualNodeLayout>;
  islands: VirtualWorktreeIsland[];
  edges: VirtualEdgeLayout[];
  bounds: {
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

function boardKindToEdgeKind(kind: SharedSwarmBoardKind | undefined): VirtualEdgeKind {
  switch (kind) {
    case "report":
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
        `${a.id}:${a.kind ?? ""}:${a.parentId ?? ""}:${a.worktree}:${a.state === "running" ? 1 : 0}`,
    )
    .join("|");
  // Include only the last 24 talk pairs so edge topology updates immediately when agents talk
  const recentMsgKey = messages
    .slice(-24)
    .map((m) => `${m.id}:${m.fromId ?? m.from}->${m.toId ?? m.to}:${m.kind ?? ""}`)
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
      bounds: { width: 640, height: 320 },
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

  // Place Tier 2 (Subagents) — promote to TIER_1_Y when there are no Tier-1 workers!
  const subagentY = workers.length > 0 ? TIER_2_Y : TIER_1_Y;
  // Sort subagents by their parent's X position to minimize edge crossings
  const sortedSubagents = [...subagents].sort((a, b) => {
    const pxA = (a.parentId ? nodeById.get(a.parentId)?.centerX : undefined) ?? 0;
    const pxB = (b.parentId ? nodeById.get(b.parentId)?.centerX : undefined) ?? 0;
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

  // Build lookup for matching message from/to handles to rendered node IDs
  const idLookup = new Map<string, string>();
  for (const a of agents) {
    idLookup.set(a.id.toLowerCase(), a.id);
    idLookup.set(a.name.toLowerCase(), a.id);
    if (a.sessionId) {
      idLookup.set(a.sessionId.toLowerCase(), a.id);
    }
  }

  const edges: VirtualEdgeLayout[] = [];
  const defaultCoordId = coordinators[0]?.id;

  // 1. Structural hierarchy / subagent tether edges
  for (const agent of agents) {
    if (isCoordinatorAgent(agent)) continue;
    const targetNode = nodeById.get(agent.id);
    if (!targetNode) continue;

    const parentId =
      (agent.parentId && nodeById.has(agent.parentId)
        ? agent.parentId
        : undefined) ??
      resolveAgentIdByHandle(agent.reportsTo, agents, idLookup) ??
      defaultCoordId;

    if (!parentId || parentId === agent.id) continue;
    const parentNode = nodeById.get(parentId);
    if (!parentNode) continue;

    const isSub = isSubagentLike(agent);
    const curve = computeVerticalBezier(
      parentNode.centerX,
      parentNode.y + parentNode.height,
      targetNode.centerX,
      targetNode.y,
    );
    edges.push({
      id: `struct:${parentId}->${agent.id}`,
      fromId: parentId,
      toId: agent.id,
      kind: isSub ? "subagent" : "hierarchy",
      path: curve.path,
      midX: curve.midX,
      midY: curve.midY,
      isAnimated: agent.state === "running",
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
      // Fan out to up to 4 peer agents so broadcasts remain readable without clutter
      for (const a of agents) {
        if (a.id !== fromId && targets.length < 4) {
          targets.push(a.id);
        }
      }
    } else {
      const toId =
        resolveAgentIdByHandle(msg.toId, agents, idLookup) ??
        resolveAgentIdByHandle(msg.to, agents, idLookup);
      if (toId && toId !== fromId) {
        targets.push(toId);
      }
    }

    const edgeKind = boardKindToEdgeKind(msg.kind);
    for (const toId of targets) {
      const pairKey = `${fromId}->${toId}`;
      const prev = talkMap.get(pairKey);
      talkMap.set(pairKey, {
        fromId,
        toId,
        kind: edgeKind,
        latestMessage: msg,
        count: (prev?.count ?? 0) + 1,
      });
    }
  }

  // Keep at most 4 concurrently animated talk pulses for 60fps smoothness
  const talkEntries = Array.from(talkMap.values());
  const animatedStartIdx = Math.max(0, talkEntries.length - 4);

  talkEntries.forEach((entry, idx) => {
    const src = nodeById.get(entry.fromId);
    const dst = nodeById.get(entry.toId);
    if (!src || !dst) return;

    const hasReverse = talkMap.has(`${entry.toId}->${entry.fromId}`);
    const sameTier = src.tier === dst.tier;

    // Anchor cleanly to visible card borders (never card centers) so arrowheads
    // and animated packets remain unobstructed even for same-tier peer DMs.
    const x1 = src.centerX;
    const x2 = dst.centerX;
    let y1: number;
    let y2: number;
    let offset: number;
    if (sameTier) {
      const leftToRight = src.centerX <= dst.centerX;
      // Left->Right arches cleanly above the row; Right->Left arches cleanly below,
      // forming an unobstructed loop when peers converse bi-directionally.
      y1 = leftToRight ? src.y : src.y + src.height;
      y2 = leftToRight ? dst.y : dst.y + dst.height;
      offset = -Math.min(54, Math.max(32, Math.abs(x2 - x1) * 0.12));
    } else {
      y1 = src.tier < dst.tier ? src.y + src.height : src.y;
      y2 = dst.tier > src.tier ? dst.y : dst.y + dst.height;
      offset = hasReverse ? 34 : 20;
    }

    const arc = computeQuadraticArc(x1, y1, x2, y2, offset);
    const rawPreview = entry.latestMessage.tldr || entry.latestMessage.text;
    const label =
      rawPreview.length > 34 ? `${rawPreview.slice(0, 31).trim()}...` : rawPreview;

    edges.push({
      id: `talk:${entry.fromId}->${entry.toId}`,
      fromId: entry.fromId,
      toId: entry.toId,
      kind: entry.kind,
      path: arc.path,
      midX: arc.midX,
      midY: arc.midY,
      label,
      messageId: entry.latestMessage.id,
      messageCount: entry.count,
      isAnimated: idx >= animatedStartIdx,
    });
  });

  // 3. File-conflict dashed arcs between workers editing the same file
  for (const conflict of conflicts) {
    if (conflict.agentIds.length < 2) continue;
    const a = nodeById.get(conflict.agentIds[0]!);
    const b = nodeById.get(conflict.agentIds[1]!);
    if (!a || !b) continue;
    const arc = computeQuadraticArc(a.centerX, a.y, b.centerX, b.y, -38);
    edges.push({
      id: `conflict:${conflict.file}`,
      fromId: a.agentId,
      toId: b.agentId,
      kind: "conflict",
      path: arc.path,
      midX: arc.midX,
      midY: arc.midY,
      label: `conflict: ${conflict.file.split("/").pop() ?? conflict.file}`,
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
      width: Math.ceil(totalWidth),
      height: Math.ceil(maxBottom + CANVAS_PAD_BOTTOM),
    },
    structureKey,
  };
}
