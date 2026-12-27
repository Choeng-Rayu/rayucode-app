import * as React from "react";
import { createPortal } from "react-dom";
import { Clock3, Maximize2, Minus, Plus, RotateCcw } from "lucide-react";

import { cn } from "../../helpers/cn";
import {
  agentMark,
  agentProgress,
  describeAgent,
  type AgentDirectory,
  type AgentNow,
} from "../agents";
import { isCoordinatorAgent } from "../helpers";
import {
  countPairs,
  layoutSwarmGraph,
  pairKey,
  placeLabels,
  routeLine,
  toPath,
  type GraphLayout,
  type GraphLine,
  type GraphNode,
} from "../layout/swarmGraph";
import type { SwarmPost } from "../posts";
import type { SharedSwarmAgent } from "../types";
import { AgentMark, IconButton, NowWords, ProgressLine, TONE_TEXT, ToneSign } from "./AgentParts";

/** A post is on its way for this long. The style sheets have the same number. */
const FLIGHT_MS = 1_400;
const MAX_FLIGHTS = 12;
const ZOOMS = [0.75, 0.9, 1, 1.15, 1.35] as const;
const NORMAL = 2;
/** With more pairs than this, a line between two agents shows when you point at one of them. */
const MAX_TALK_LINES = 4;
const DRAG_FROM_PX = 4;
const MOVED_KEY = "rayu-swarm-moved-boxes";
const MAX_SWARMS_KEPT = 8;

interface Room {
  width: number;
  height: number;
}

/** The size that the user chose, or else the one that fits the window best and can still be read. */
function fitGraph(
  directory: AgentDirectory,
  pairs: ReadonlyMap<string, number>,
  room: Room,
  chosenStep: number | null,
): { step: number; base: GraphLayout } {
  const layoutAt = (step: number) => layoutSwarmGraph(directory, pairs, Math.floor(room.width / ZOOMS[step]!));
  if (chosenStep !== null) return { step: chosenStep, base: layoutAt(chosenStep) };
  const normal = layoutAt(NORMAL);
  if (normal.columns > 1) {
    // A small team can be larger, and a team that is a little too large for the window smaller.
    for (const step of [NORMAL + 1, NORMAL, NORMAL - 1]) {
      const base = layoutAt(step);
      if (base.columns === normal.columns && base.height * ZOOMS[step]! <= room.height) return { step, base };
    }
  }
  return { step: NORMAL, base: normal };
}

type Moved = Readonly<Record<string, { dx: number; dy: number }>>;

function readMoved(swarmId: string): Moved {
  try {
    const all: unknown = JSON.parse(window.sessionStorage.getItem(MOVED_KEY) ?? "{}");
    const own = (all as Record<string, unknown> | null)?.[swarmId];
    if (!own || typeof own !== "object") return {};
    return Object.fromEntries(
      Object.entries(own as Record<string, { dx?: unknown; dy?: unknown } | null>).filter(
        ([, by]) => Number.isFinite(by?.dx) && Number.isFinite(by?.dy),
      ),
    ) as Moved;
  } catch {
    return {};
  }
}

function keepMoved(swarmId: string, moved: Moved): void {
  try {
    const raw: unknown = JSON.parse(window.sessionStorage.getItem(MOVED_KEY) ?? "{}");
    const others = Object.entries(raw && typeof raw === "object" ? raw : {}).filter(([id]) => id !== swarmId);
    const next = Object.keys(moved).length > 0 ? [...others, [swarmId, moved] as const] : others;
    window.sessionStorage.setItem(
      MOVED_KEY,
      JSON.stringify(Object.fromEntries(next.slice(-MAX_SWARMS_KEPT))),
    );
  } catch {
    // Without a storage the boxes go back to their places when the view closes.
  }
}

const GraphBoxButton = React.memo(
  function GraphBoxButton({
    agent,
    title,
    now,
    x,
    y,
    width,
    height,
    isMoving,
    onOpen,
    onGrab,
    onPoint,
  }: {
    agent: SharedSwarmAgent;
    title: string;
    now: AgentNow;
    x: number;
    y: number;
    width: number;
    height: number;
    isMoving: boolean;
    onOpen: (agentId: string) => void;
    onGrab: (agentId: string, event: React.PointerEvent) => void;
    onPoint: (agentId: string | null) => void;
  }) {
    const progress = agentProgress(agent);
    return (
      <button
        type="button"
        data-slot="graph-agent"
        data-testid={`graph-agent-${agent.id}`}
        data-agent-id={agent.id}
        data-tone={now.tone}
        onClick={() => onOpen(agent.id)}
        onPointerDown={(event) => onGrab(agent.id, event)}
        onMouseEnter={() => onPoint(agent.id)}
        onMouseLeave={() => onPoint(null)}
        onFocus={() => onPoint(agent.id)}
        onBlur={() => onPoint(null)}
        style={{ width, height, transform: `translate(${x}px, ${y}px)` }}
        className={cn(
          "absolute top-0 left-0 flex cursor-pointer items-center gap-2.5 rounded-[12px] border px-2.5 text-left transition-[border-color,background-color] select-none hover:border-hairline-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          now.tone === "you"
            ? "border-warn bg-popover-solid shadow-[0_0_0_3px_var(--warn-soft)]"
            : now.tone === "bad"
              ? "border-danger/60 bg-popover-solid"
              : "border-hairline bg-popover-solid",
          isMoving && "z-10 cursor-grabbing shadow-rayu-2",
        )}
      >
        <AgentMark mark={agentMark(agent)} isMain={isCoordinatorAgent(agent)} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[13px] leading-[18px] font-semibold text-ink">{title}</span>
          <span className={cn("flex min-w-0 items-center gap-1 text-[12px] leading-4", TONE_TEXT[now.tone])}>
            <ToneSign tone={now.tone} className="size-3" />
            <NowWords now={now} />
          </span>
          {progress && <ProgressLine {...progress} className="mt-0.5 [&>span:last-child]:text-[10.5px]" />}
        </span>
      </button>
    );
  },
  (prev, next) =>
    prev.x === next.x &&
    prev.y === next.y &&
    prev.width === next.width &&
    prev.title === next.title &&
    prev.now.text === next.now.text &&
    prev.now.tone === next.now.tone &&
    Math.abs((prev.now.sinceMs ?? 0) - (next.now.sinceMs ?? 0)) <= 1_500 &&
    prev.isMoving === next.isMoving &&
    prev.onOpen === next.onOpen &&
    prev.onGrab === next.onGrab &&
    prev.onPoint === next.onPoint &&
    prev.agent.id === next.agent.id &&
    prev.agent.state === next.agent.state &&
    agentProgress(prev.agent)?.done === agentProgress(next.agent)?.done &&
    agentProgress(prev.agent)?.total === agentProgress(next.agent)?.total,
);

function LinePath({ line, isLit = false }: { line: GraphLine & { path: string }; isLit?: boolean }) {
  const isWaiting = line.kind === "waits";
  return (
    <path
      d={line.path}
      fill="none"
      data-lit={isLit || undefined}
      stroke={isWaiting ? "var(--info)" : isLit ? "var(--accent)" : "var(--border-strong)"}
      strokeWidth={isLit ? 2 : 1.5}
      strokeDasharray={isWaiting ? "5 4" : line.kind === "talk" ? "2 4" : undefined}
      strokeLinecap="round"
      markerEnd={isWaiting && !isLit ? "url(#rayu-swarm-waits)" : undefined}
      className="pointer-events-none"
    />
  );
}

interface Flight {
  key: string;
  lineId: string;
  isBackwards: boolean;
}

/** New posts fly along their lines for a moment, those for everyone along all lines of the sender. */
function useFlights(posts: readonly SwarmPost[], lines: readonly GraphLine[]): readonly Flight[] {
  const [flights, setFlights] = React.useState<readonly Flight[]>([]);
  const [seenId, setSeenId] = React.useState(posts.at(-1)?.id);
  const lastId = posts.at(-1)?.id;
  if (lastId !== seenId) {
    const seenAt = posts.findIndex((post) => post.id === seenId);
    setSeenId(lastId);
    const fresh = seenAt < 0 ? posts.slice(-1) : posts.slice(seenAt + 1);
    setFlights(
      fresh
        .flatMap((post) =>
          lines
            .filter(
              (line) =>
                (line.fromId === post.from.id || line.toId === post.from.id) &&
                (post.to.length === 0 ||
                  post.to.some((party) => party.id === line.fromId || party.id === line.toId)),
            )
            .map((line) => ({
              key: `${post.id}:${line.id}`,
              lineId: line.id,
              isBackwards: line.toId === post.from.id,
            })),
        )
        .slice(-MAX_FLIGHTS),
    );
  }
  React.useEffect(() => {
    if (flights.length === 0) return;
    const timer = window.setTimeout(() => setFlights([]), FLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [flights]);
  return flights;
}

export interface SwarmGraphProps {
  swarmId: string;
  directory: AgentDirectory;
  posts: readonly SwarmPost[];
  askedSince: ReadonlyMap<string, number>;
  /** Where the buttons for the size go: next to the tabs, so that they cover no box. */
  toolsSlot?: HTMLElement | null;
  onSelectAgent: (agentId: string) => void;
  onSelectPair: (one: string, other: string) => void;
}

/** The team as a picture: who belongs to whom, who talks to whom, and who waits for whom. */
export function SwarmGraph({
  swarmId,
  directory,
  posts,
  askedSince,
  toolsSlot,
  onSelectAgent,
  onSelectPair,
}: SwarmGraphProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = React.useState<Room | null>(null);
  /** Unset: the size that fits best. */
  const [chosenStep, setChosenStep] = React.useState<number | null>(null);
  const [moved, setMoved] = React.useState<Moved>(() => readMoved(swarmId));
  const [movedOf, setMovedOf] = React.useState(swarmId);
  const [moving, setMoving] = React.useState<{ id: string; dx: number; dy: number } | null>(null);
  const grabRef = React.useRef<{ hasMoved: boolean; stop: () => void } | null>(null);
  const [pointedLine, setPointedLine] = React.useState<string | null>(null);
  const [pointedAgent, setPointedAgent] = React.useState<string | null>(null);
  if (movedOf !== swarmId) {
    setMovedOf(swarmId);
    setMoved(readMoved(swarmId));
  }

  React.useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const measure = () => setRoom({ width: box.clientWidth, height: box.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  React.useEffect(() => () => grabRef.current?.stop(), []);

  const pairs = React.useMemo(() => countPairs(posts), [posts]);
  const { step, base } = React.useMemo(
    () => (room ? fitGraph(directory, pairs, room, chosenStep) : { step: NORMAL, base: null }),
    [chosenStep, directory, pairs, room],
  );
  const zoom = ZOOMS[step]!;
  const graph = React.useMemo(() => {
    if (!base) return null;
    const nodes = base.nodes.map((node): GraphNode => {
      const by = moving?.id === node.id ? moving : moved[node.id];
      return by ? { ...node, x: Math.max(4, node.x + by.dx), y: Math.max(4, node.y + by.dy) } : node;
    });
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const lines = base.lines.map((line) => {
      // Away from its column, a box is reached from above.
      const isTrunk = line.isTrunk && !moved[line.toId] && moving?.id !== line.toId;
      const points = routeLine(byId.get(line.fromId)!, byId.get(line.toId)!, { ...line, isTrunk }, nodes);
      return { ...line, isTrunk, points };
    });
    const labels = placeLabels(lines);
    return {
      nodes,
      lines: lines.map((line, index) => ({ ...line, path: toPath(line.points), label: labels[index]! })),
      width: Math.max(base.width, ...nodes.map((node) => node.x + node.width + 20)),
      height: Math.max(base.height, ...nodes.map((node) => node.y + node.height + 20)),
    };
  }, [base, moved, moving]);
  const flights = useFlights(posts, base?.lines ?? []);
  const flying = new Set(flights.map((flight) => flight.lineId));
  const isLit = (line: GraphLine) =>
    pointedLine === line.id || flying.has(line.id) || line.fromId === pointedAgent || line.toId === pointedAgent;
  const showsTalk = (base?.lines.filter((line) => line.kind === "talk").length ?? 0) <= MAX_TALK_LINES;
  const lines = graph?.lines.filter((line) => line.kind !== "talk" || showsTalk || isLit(line)) ?? [];

  const onGrab = React.useCallback(
    (agentId: string, event: React.PointerEvent) => {
      if (event.button !== 0 || event.pointerType === "touch") return;
      grabRef.current?.stop();
      const start = { x: event.clientX, y: event.clientY };
      const from = moved[agentId] ?? { dx: 0, dy: 0 };
      let by = from;
      let frame = 0;
      const grab = { hasMoved: false, stop: () => {} };
      const onMove = (move: PointerEvent) => {
        const [dx, dy] = [move.clientX - start.x, move.clientY - start.y];
        if (!grab.hasMoved && Math.hypot(dx, dy) < DRAG_FROM_PX) return;
        grab.hasMoved = true;
        by = { dx: Math.round(from.dx + dx / zoom), dy: Math.round(from.dy + dy / zoom) };
        frame ||= window.requestAnimationFrame(() => {
          frame = 0;
          setMoving({ id: agentId, ...by });
        });
      };
      const onEnd = () => {
        grab.stop();
        if (!grab.hasMoved) return;
        setMoved((prev) => {
          const next = { ...prev, [agentId]: by };
          keepMoved(swarmId, next);
          return next;
        });
      };
      grab.stop = () => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", grab.stop);
        window.removeEventListener("blur", onEnd);
        setMoving(null);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", grab.stop);
      window.addEventListener("blur", onEnd);
      grabRef.current = grab;
    },
    [moved, swarmId, zoom],
  );
  const onOpen = React.useCallback(
    (agentId: string) => {
      // The click that ends a move opens nothing.
      if (grabRef.current?.hasMoved) grabRef.current = null;
      else onSelectAgent(agentId);
    },
    [onSelectAgent],
  );

  const isMovedAway = Object.keys(moved).some((id) => directory.find(id));
  const freeHeight = room && graph ? room.height - graph.height * zoom : 0;
  const tools = (
    <>
      <IconButton
        label="Smaller"
        data-testid="graph-zoom-out"
        disabled={step === 0}
        onClick={() => setChosenStep(Math.max(0, step - 1))}
      >
        <Minus className="size-3.5" aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Larger"
        data-testid="graph-zoom-in"
        disabled={step === ZOOMS.length - 1}
        onClick={() => setChosenStep(Math.min(ZOOMS.length - 1, step + 1))}
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </IconButton>
      {chosenStep !== null && (
        <IconButton label="Fit to the window" data-testid="graph-zoom-fit" onClick={() => setChosenStep(null)}>
          <Maximize2 className="size-3.5" aria-hidden="true" />
        </IconButton>
      )}
      {isMovedAway && (
        <IconButton
          label="Put the boxes back in place"
          data-testid="graph-reset"
          onClick={() => {
            keepMoved(swarmId, {});
            setMoved({});
          }}
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
        </IconButton>
      )}
    </>
  );

  return (
    <div className="relative min-h-0 flex-1 bg-inset">
      {toolsSlot && createPortal(tools, toolsSlot)}
      <div
        ref={scrollRef}
        data-slot="swarm-graph"
        data-testid="swarm-graph"
        data-zoom={zoom}
        role="group"
        aria-label="Agents and their lines"
        className="absolute inset-0 overflow-auto overscroll-contain"
      >
        {graph && (
          <div
            style={{
              width: graph.width * zoom,
              height: graph.height * zoom,
              // A small team sits a little above the middle.
              marginTop: Math.max(0, Math.round(freeHeight * 0.3)),
            }}
          >
            <div
              className="relative origin-top-left"
              style={{ width: graph.width, height: graph.height, transform: `scale(${zoom})` }}
            >
              <svg
                width={graph.width}
                height={graph.height}
                className="absolute top-0 left-0 overflow-visible"
              >
                <defs>
                  <marker id="rayu-swarm-waits" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="var(--info)" strokeWidth="1.4" />
                  </marker>
                </defs>
                {lines.map((line) => (
                  <g key={line.id} data-slot="graph-line" data-line-kind={line.kind}>
                    <LinePath line={line} />
                    <path
                      d={line.path}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14}
                      className="cursor-pointer"
                      onMouseEnter={() => setPointedLine(line.id)}
                      onMouseLeave={() => setPointedLine(null)}
                      onClick={() => onSelectPair(line.fromId, line.toId)}
                    />
                  </g>
                ))}
                {/* Lit lines are drawn once more on top, so that no other line covers them. */}
                {lines.filter(isLit).map((line) => (
                  <LinePath key={`lit-${line.id}`} line={line} isLit />
                ))}
              </svg>
              {flights.map((flight) => {
                const line = graph.lines.find((item) => item.id === flight.lineId);
                return line ? (
                  <span
                    key={flight.key}
                    aria-hidden="true"
                    data-slot="graph-flight"
                    className="rayu-swarm-packet pointer-events-none absolute top-0 left-0 size-2 rounded-full bg-brand"
                    style={{
                      offsetPath: `path("${line.path}")`,
                      offsetRotate: "0deg",
                      animationDirection: flight.isBackwards ? "reverse" : undefined,
                    }}
                  />
                ) : null;
              })}
              {graph.nodes.map((node) => {
                const agent = directory.find(node.id);
                return agent ? (
                  <GraphBoxButton
                    key={node.id}
                    agent={agent}
                    title={directory.title(agent)}
                    now={describeAgent(agent, directory, askedSince.get(agent.id))}
                    x={node.x}
                    y={node.y}
                    width={node.width}
                    height={node.height}
                    isMoving={moving?.id === node.id}
                    onOpen={onOpen}
                    onGrab={onGrab}
                    onPoint={setPointedAgent}
                  />
                ) : null;
              })}
              {lines.map((line) => {
                if (line.posts === 0 && line.kind !== "waits") return null;
                const [from, to] = [directory.find(line.fromId), directory.find(line.toId)];
                if (!from || !to) return null;
                const count = `${line.posts} ${line.posts === 1 ? "post" : "posts"} between ${directory.title(from)} and ${directory.title(to)}`;
                const words = line.kind === "waits" ? `${directory.title(from)} waits for ${directory.title(to)}. ${count}` : count;
                return (
                  <button
                    key={`label-${line.id}`}
                    type="button"
                    data-testid={`graph-line-${pairKey(line.fromId, line.toId)}`}
                    aria-label={words}
                    title={words}
                    onMouseEnter={() => setPointedLine(line.id)}
                    onMouseLeave={() => setPointedLine(null)}
                    onFocus={() => setPointedLine(line.id)}
                    onBlur={() => setPointedLine(null)}
                    onClick={() => onSelectPair(line.fromId, line.toId)}
                    style={{ transform: `translate(${line.label.x}px, ${line.label.y}px) translate(-50%, -50%)` }}
                    className={cn(
                      "absolute top-0 left-0 grid h-[18px] min-w-[18px] cursor-pointer place-items-center rounded-full border bg-popover-solid px-1 text-[10.5px] leading-none font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      line.kind === "waits"
                        ? "border-info/60 px-0 text-info"
                        : isLit(line)
                          ? "border-brand text-brand-text"
                          : "border-hairline-strong text-muted-ink",
                    )}
                  >
                    {line.kind === "waits" ? <Clock3 className="size-3" aria-hidden="true" /> : line.posts}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
