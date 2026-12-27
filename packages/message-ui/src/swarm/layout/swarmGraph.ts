import { orderAgents, type AgentDirectory } from "../agents";
import { isCoordinatorAgent } from "../helpers";
import type { SwarmPost } from "../posts";

/** Boxes keep this size, whatever room there is. What does not fit is reached by scrolling. */
const NODE_WIDTH = 220;
const NODE_HEIGHT = 74;

/**
 * Lines never cross a box: they run in the gaps. From the main agent they come
 * down on the left of a column, between agents they go on its right.
 */
const GAP_X = 48;
const GAP_Y = 20;
/** Under the main agent, and above agents that come after others. */
const STEP_GAP = 44;
const MAIN_LINE = 16;
const WAITS_LINE = 12;
const TALK_LINE = 21;
/** Room beside the outer columns for these lines and their numbers. */
const SIDE = 30;
const EDGE_Y = 20;
/** One column: the line from the main agent starts at its left side, and the team is moved in. */
const ONE_COLUMN_MAIN_X = 12;
const ONE_COLUMN_X = 40;
const WIDE_NODE = 420;
const HELPER_INDENT = 26;
const CORNER = 9;

export interface GraphBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GraphNode extends GraphBox {
  id: string;
}

/** "team": who started whom. "waits": one needs the other first. "talk": two agents wrote to each other. */
export type GraphLineKind = "team" | "waits" | "talk";

export interface GraphLine {
  id: string;
  fromId: string;
  toId: string;
  kind: GraphLineKind;
  /** Posts between the two, in both directions. */
  posts: number;
  /** Runs down beside the boxes, because others are in the way. */
  isTrunk: boolean;
}

export interface GraphLayout {
  nodes: GraphNode[];
  lines: GraphLine[];
  columns: number;
  width: number;
  height: number;
}

export function pairKey(one: string, other: string): string {
  return one < other ? `${one}|${other}` : `${other}|${one}`;
}

/** How many posts went between two agents. What is for everyone is between nobody. */
export function countPairs(posts: readonly SwarmPost[]): Map<string, number> {
  const pairs = new Map<string, number>();
  for (const post of posts) {
    if (!post.from.id) continue;
    for (const party of post.to) {
      if (!party.id || party.id === post.from.id) continue;
      const key = pairKey(post.from.id, party.id);
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
  }
  return pairs;
}

/** An agent with the helpers that it started. */
interface Team {
  id: string;
  helperIds: string[];
  /** Agents that come first in the plan, by id. */
  after: string[];
  /** 0: can start at once. 1: comes after one of those, and so on. */
  step: number;
}

function readTeams(directory: AgentDirectory): { mainId?: string; teams: Team[] } {
  const teams: Team[] = [];
  let mainId: string | undefined;
  for (const { agent, isUnder } of orderAgents(directory.agents)) {
    if (!mainId && isCoordinatorAgent(agent)) mainId = agent.id;
    else if (isUnder && teams.length > 0) teams.at(-1)!.helperIds.push(agent.id);
    else {
      const after = [...new Set([...(agent.comesAfter ?? []), ...(agent.waitsFor ?? [])])];
      teams.push({ id: agent.id, helperIds: [], after, step: -1 });
    }
  }
  const byId = new Map(teams.map((team) => [team.id, team]));
  const stepOf = (team: Team, path: readonly Team[]): number => {
    if (team.step >= 0) return team.step;
    // Two that wait for each other: one of them has to be first here.
    if (path.includes(team)) return -1;
    const before = team.after.map((id) => byId.get(id)).filter((other): other is Team => Boolean(other));
    team.step = 1 + Math.max(-1, ...before.map((other) => stepOf(other, [...path, team])));
    return team.step;
  };
  teams.forEach((team) => stepOf(team, []));
  return { mainId, teams };
}

/** The fewest columns that do not need more rows, so that the last row is not almost empty. */
function chooseColumns(count: number, most: number): number {
  return count <= most ? Math.max(1, count) : Math.ceil(count / Math.ceil(count / most));
}

/** Rows from top to bottom: whoever comes after another agent is below it, if possible in its column. */
function toRows(teams: readonly Team[], most: number): { columns: number; rows: Array<{ step: number; cells: Array<Team | undefined> }> } {
  const isAwaited = new Set(teams.flatMap((team) => team.after));
  const steps = new Map<number, Team[]>();
  for (const team of teams) steps.set(team.step, [...(steps.get(team.step) ?? []), team]);
  const columns = Math.max(1, ...[...steps.values()].map((group) => chooseColumns(group.length, most)));
  const columnOf = new Map<string, number>();
  const rows: Array<{ step: number; cells: Array<Team | undefined> }> = [];
  for (const step of [...steps.keys()].sort((a, b) => a - b)) {
    // Those that others wait for come last, right above the others.
    const group = [...steps.get(step)!].sort((a, b) => Number(isAwaited.has(a.id)) - Number(isAwaited.has(b.id)));
    for (let start = 0; start < group.length; start += columns) {
      const cells = new Array<Team | undefined>(columns).fill(undefined);
      const left: Team[] = [];
      for (const team of group.slice(start, start + columns)) {
        const wished = team.after.map((id) => columnOf.get(id)).find((column) => column !== undefined && !cells[column]);
        if (wished === undefined) left.push(team);
        else cells[wished] = team;
      }
      for (const team of left) cells[cells.indexOf(undefined)] = team;
      cells.forEach((team, column) => team && columnOf.set(team.id, column));
      rows.push({ step, cells });
    }
  }
  return { columns, rows };
}

/**
 * Places the main agent on top and its team below it, in as many columns as the
 * width allows. In a narrow window that is one column, read from top to bottom.
 */
export function layoutSwarmGraph(
  directory: AgentDirectory,
  pairs: ReadonlyMap<string, number>,
  availableWidth: number,
): GraphLayout {
  const { mainId, teams } = readTeams(directory);
  const most = Math.max(1, Math.floor((availableWidth - SIDE * 2 + GAP_X) / (NODE_WIDTH + GAP_X)));
  const { columns, rows } = toRows(teams, most);
  const isOneColumn = most === 1;
  const width = Math.max(availableWidth, isOneColumn ? ONE_COLUMN_X + NODE_WIDTH + SIDE : 0);
  const nodeWidth = isOneColumn ? Math.min(WIDE_NODE, width - ONE_COLUMN_X - SIDE) : NODE_WIDTH;
  const teamWidth = columns * nodeWidth + (columns - 1) * GAP_X;
  const left = isOneColumn ? ONE_COLUMN_X : Math.round((width - teamWidth) / 2);

  const nodes: GraphNode[] = [];
  const lines: GraphLine[] = [];
  const linked = new Set<string>();
  const link = (fromId: string, toId: string, kind: GraphLineKind, isTrunk = false) => {
    linked.add(pairKey(fromId, toId));
    lines.push({
      id: `${kind}:${fromId}:${toId}`,
      fromId,
      toId,
      kind,
      posts: pairs.get(pairKey(fromId, toId)) ?? 0,
      isTrunk,
    });
  };

  const isAlone = (column: number) => !isOneColumn && rows.every(({ cells }, row) => row === 0 || !cells[column]);
  let y = EDGE_Y;
  if (mainId) {
    // An even number of columns has a line in the middle. The main agent stands right above it.
    const shift = columns % 2 === 0 && !isAlone(columns / 2) ? GAP_X / 2 - MAIN_LINE : 0;
    const x = isOneColumn ? ONE_COLUMN_MAIN_X : left + Math.round((teamWidth - nodeWidth) / 2) + shift;
    nodes.push({ id: mainId, x, y, width: nodeWidth, height: NODE_HEIGHT });
    y += NODE_HEIGHT + (isOneColumn ? GAP_Y : STEP_GAP);
  }
  rows.forEach(({ step, cells }, row) => {
    if (row > 0) y += step > rows[row - 1]!.step ? STEP_GAP : GAP_Y;
    let rowHeight = NODE_HEIGHT;
    cells.forEach((team, column) => {
      if (!team) return;
      const x = left + column * (nodeWidth + GAP_X);
      nodes.push({ id: team.id, x, y, width: nodeWidth, height: NODE_HEIGHT });
      if (mainId) link(mainId, team.id, "team", !isAlone(column));
      let bottom = y + NODE_HEIGHT;
      for (const helperId of team.helperIds) {
        nodes.push({
          id: helperId,
          x: x + HELPER_INDENT,
          y: bottom + GAP_Y / 2,
          width: nodeWidth - HELPER_INDENT,
          height: NODE_HEIGHT,
        });
        link(team.id, helperId, "team", true);
        bottom += GAP_Y / 2 + NODE_HEIGHT;
      }
      rowHeight = Math.max(rowHeight, bottom - y);
    });
    y += rowHeight;
  });

  for (const agent of directory.agents) {
    for (const id of agent.waitsFor ?? []) {
      const other = directory.find(id);
      if (other && !linked.has(pairKey(agent.id, other.id))) link(agent.id, other.id, "waits");
    }
  }
  const ids = new Set(directory.agents.map((agent) => agent.id));
  for (const key of pairs.keys()) {
    const [one, other] = key.split("|") as [string, string];
    if (!linked.has(key) && ids.has(one) && ids.has(other)) link(one, other, "talk");
  }
  return { nodes, lines, columns, width, height: y + EDGE_Y };
}

export interface GraphPoint {
  x: number;
  y: number;
}

/** The corners of a line between two boxes. `boxes` are all boxes, so that the line can go around them. */
export function routeLine(
  from: GraphBox,
  to: GraphBox,
  line: Pick<GraphLine, "kind" | "isTrunk">,
  boxes: readonly GraphBox[],
): GraphPoint[] {
  const a = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const b = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  const fromBottom = from.y + from.height;
  const toBottom = to.y + to.height;

  if (line.kind === "team") {
    const busY = fromBottom + STEP_GAP / 2;
    if (line.isTrunk) {
      const lineX = to.x - MAIN_LINE;
      const isAtLeftSide = lineX > from.x + CORNER && lineX < from.x + from.width / 4;
      return isAtLeftSide
        ? [{ x: lineX, y: fromBottom }, { x: lineX, y: b.y }, { x: to.x, y: b.y }]
        : [{ x: a.x, y: fromBottom }, { x: a.x, y: busY }, { x: lineX, y: busY }, { x: lineX, y: b.y }, { x: to.x, y: b.y }];
    }
    return [{ x: a.x, y: fromBottom }, { x: a.x, y: busY }, { x: b.x, y: busY }, { x: b.x, y: to.y > busY ? to.y : toBottom }];
  }

  const isClear = (x: number, y1: number, y2: number) =>
    boxes.every(
      (box) =>
        box === from ||
        box === to ||
        x < box.x ||
        x > box.x + box.width ||
        Math.max(y1, y2) < box.y ||
        Math.min(y1, y2) > box.y + box.height,
    );
  const outX = from.x + from.width + (line.kind === "waits" ? WAITS_LINE : TALK_LINE);
  if (Math.abs(a.y - b.y) < (from.height + to.height) / 2) {
    // Side by side: through the gap below the two.
    const y = Math.max(fromBottom, toBottom) + GAP_Y / 2;
    return [{ x: a.x, y: fromBottom }, { x: a.x, y }, { x: b.x, y }, { x: b.x, y: toBottom }];
  }
  const isUp = b.y < a.y;
  const start = isUp ? from.y : fromBottom;
  const end = isUp ? toBottom : to.y;
  const isSameColumn = Math.abs(a.x - b.x) < 2;
  // Through the gap that is next to the other box.
  const near = Math.abs(start - end) <= STEP_GAP + 2 ? (start + end) / 2 : end + (isUp ? 1 : -1) * (GAP_Y / 2);
  if (isClear(a.x, start, isSameColumn ? end : near)) {
    return isSameColumn
      ? [{ x: a.x, y: start }, { x: b.x, y: end }]
      : [{ x: a.x, y: start }, { x: a.x, y: near }, { x: b.x, y: near }, { x: b.x, y: end }];
  }
  const out = [{ x: from.x + from.width, y: a.y }, { x: outX, y: a.y }];
  return isSameColumn
    ? [...out, { x: outX, y: b.y }, { x: to.x + to.width, y: b.y }]
    : [...out, { x: outX, y: near }, { x: b.x, y: near }, { x: b.x, y: end }];
}

/** A line with straight parts and round corners. */
export function toPath(points: readonly GraphPoint[]): string {
  let path = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [before, at, after] = [points[i - 1]!, points[i]!, points[i + 1]!];
    const cut = Math.min(
      CORNER,
      Math.hypot(at.x - before.x, at.y - before.y) / 2,
      Math.hypot(after.x - at.x, after.y - at.y) / 2,
    );
    const toward = (point: GraphPoint): GraphPoint => {
      const length = Math.hypot(point.x - at.x, point.y - at.y) || 1;
      return {
        x: at.x + ((point.x - at.x) / length) * cut,
        y: at.y + ((point.y - at.y) / length) * cut,
      };
    };
    const [start, end] = [toward(before), toward(after)];
    path += ` L ${start.x} ${start.y} Q ${at.x} ${at.y} ${end.x} ${end.y}`;
  }
  const last = points.at(-1)!;
  return `${path} L ${last.x} ${last.y}`;
}

function pointAt(points: readonly GraphPoint[], part: number): GraphPoint {
  const lengths = points.slice(1).map((point, i) => Math.hypot(point.x - points[i]!.x, point.y - points[i]!.y));
  let rest = lengths.reduce((sum, length) => sum + length, 0) * part;
  for (const [i, length] of lengths.entries()) {
    if (rest > length && i < lengths.length - 1) {
      rest -= length;
      continue;
    }
    const share = length > 0 ? rest / length : 0;
    const [one, next] = [points[i]!, points[i + 1]!];
    return { x: one.x + (next.x - one.x) * share, y: one.y + (next.y - one.y) * share };
  }
  return points[0]!;
}

/** How far a point is from a line, whose parts all go straight across or straight down. */
function distanceTo(points: readonly GraphPoint[], { x, y }: GraphPoint): number {
  const outside = (value: number, one: number, other: number) =>
    Math.max(Math.min(one, other) - value, 0, value - Math.max(one, other));
  return Math.min(
    ...points.slice(1).map((end, i) => {
      const start = points[i]!;
      return Math.hypot(outside(x, start.x, end.x), outside(y, start.y, end.y));
    }),
  );
}

const LABEL_ROOM = 21;

/** A place on its line for the number of each one, away from the other numbers and lines. */
export function placeLabels(
  lines: ReadonlyArray<Pick<GraphLine, "kind" | "isTrunk"> & { points: readonly GraphPoint[] }>,
): GraphPoint[] {
  const placed: GraphPoint[] = [];
  return lines.map((line) => {
    const { kind, isTrunk, points } = line;
    const places =
      kind === "team"
        ? // Where the line turns to the box, or right above it.
          [isTrunk ? points.at(-2)! : pointAt(points.slice(-2), 0.5)]
        : [0.5, 0.36, 0.64, 0.22, 0.78].map((part) => pointAt(points, part));
    const isFree = (point: GraphPoint) =>
      placed.every((other) => Math.hypot(point.x - other.x, point.y - other.y) >= LABEL_ROOM);
    const isClear = (point: GraphPoint) =>
      lines.every((other) => other === line || distanceTo(other.points, point) >= LABEL_ROOM / 2);
    const place =
      places.find((point) => isFree(point) && isClear(point)) ?? places.find(isFree) ?? places[0]!;
    placed.push(place);
    return place;
  });
}
