import * as React from "react";
import { ChevronLeft, Network } from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton } from "../../primitives";
import { createAgentDirectory, isAgentWorking, swarmMood } from "../agents";
import { askedSince, countNeeds, findNeeds, type SwarmNeed } from "../attention";
import {
  keepSent,
  keepTab,
  readSent,
  readTab,
  rememberMessages,
  rememberTasks,
  toSentPost,
} from "../board-memory";
import { useWhileVisible } from "../clock";
import { isCoordinatorAgent } from "../helpers";
import { buildSwarmPosts, isPostBetween, isPostOf } from "../posts";
import type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmCapabilities,
  SharedSwarmModelOption,
  SharedSwarmPermission,
  SharedSwarmPermissionDecision,
  SharedSwarmSpawnInput,
  SharedSwarmState,
  SharedSwarmSummary,
  SharedSwarmTab,
  SharedSwarmWorktree,
} from "../types";
import { NeedsYou, type NeedActions } from "./NeedsYou";
import { PostFeed } from "./PostFeed";
import { SharedAgentInspector } from "./SharedAgentInspector";
import { SharedAgentRoster, type AgentActions } from "./SharedAgentRoster";
import { SharedSpawnWorkerBar } from "./SharedSpawnWorkerBar";
import { SharedSwarmLaunchpad } from "./SharedSwarmLaunchpad";
import { BoardTools, isLookingUp, SwarmBoard, type BoardLookup } from "./SwarmBoard";
import { SwarmGraph } from "./SwarmGraph";
import { SwarmHeader } from "./SwarmHeader";

export interface SharedSwarmViewProps {
  swarm: SharedSwarmState | null | undefined;
  swarms?: readonly SharedSwarmSummary[];
  /** Questions of the agents that wait for an answer of the user. */
  permissions?: readonly SharedSwarmPermission[];
  /** An agent to show, for example after a click on it in the chat. */
  focusedAgentId?: string;
  /** Counts up with every such click, so that the same agent can be asked for again. */
  focusSeq?: number;
  /** Counts up when the host asks for the form that adds an agent. */
  addSeq?: number;
  modelOptions?: readonly SharedSwarmModelOption[];
  capabilities?: SharedSwarmCapabilities;
  showLaunchpad?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  errorMessage?: string | null;
  isSpawning?: boolean;
  openWorktreeLabel?: string;
  loadingFallback?: React.ReactNode;
  errorFallback?: React.ReactNode;
  unavailableActionsSlot?: React.ReactNode;
  /** What the host adds next to the menu: full tab, close. */
  headerExtraSlot?: React.ReactNode;
  autoOpenSwarmTab?: boolean;
  onToggleAutoOpenSwarmTab?: (enabled: boolean) => void;
  onRenameSwarm?: (label: string) => Promise<SharedSwarmActionResult>;
  onRefetch?: () => void;
  onSelectSwarm?: (swarmId: string) => void;
  onShowLaunchpad?: (show: boolean) => void;
  /** The agent whose details are open, for hosts that can load more about it. */
  onInspectAgent?: (agentId: string | null) => void;
  onSpawnWorker: (input: SharedSwarmSpawnInput) => Promise<SharedSwarmActionResult>;
  onLaunchComplete?: (launchedSwarmId?: string) => void;
  onDecidePermission?: (
    permission: SharedSwarmPermission,
    decision: SharedSwarmPermissionDecision,
  ) => Promise<SharedSwarmActionResult>;
  onResumeAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onStopAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onSalvageAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onSendDm?: (agentId: string, message: string) => Promise<SharedSwarmActionResult>;
  onBroadcastPlan?: (message: string) => Promise<SharedSwarmActionResult>;
  onStopAll?: () => Promise<SharedSwarmActionResult>;
  onResumeAll?: () => Promise<SharedSwarmActionResult>;
  onDecidePlan?: (
    proposalId: string,
    decision: "approve" | "reject",
  ) => Promise<SharedSwarmActionResult>;
  onOpenReadFile?: (path: string, line: number, rawEntry: string) => void;
  onOpenAgentWorktree?: (agent: SharedSwarmAgent) => void | Promise<void>;
  onOpenAgentChat?: (agent: SharedSwarmAgent) => void;
  onOpenAgentInNewTab?: (agent: SharedSwarmAgent) => void;
  onOpenAgentInNewWindow?: (agent: SharedSwarmAgent) => void;
  onInspectWorktreeDiff?: (worktree: SharedSwarmWorktree) => void;
  className?: string;
}

/** What is open in the place of the tab: an agent, or the posts between two. */
type Page = { kind: "agent"; id: string } | { kind: "pair"; one: string; other: string };

const TABS: ReadonlyArray<{ id: SharedSwarmTab; word: string }> = [
  { id: "graph", word: "Graph" },
  { id: "agents", word: "Agents" },
  { id: "board", word: "Board" },
];

const NO_PERMISSIONS: readonly SharedSwarmPermission[] = [];

/** "rayu:gpt-6.3" and "gpt-6.3" are the same model. */
function modelKey(model: string): string {
  return model.toLowerCase().replace(/^.*[:/]/, "");
}

export function SharedSwarmView(props: SharedSwarmViewProps) {
  const {
    swarm: latestSwarm,
    modelOptions,
    capabilities,
    showLaunchpad = false,
    isLoading = false,
    isError = false,
    errorMessage,
    isSpawning = false,
    loadingFallback,
    errorFallback,
    unavailableActionsSlot,
    headerExtraSlot,
    autoOpenSwarmTab,
    onToggleAutoOpenSwarmTab,
    onRefetch,
    onShowLaunchpad,
    onSpawnWorker,
    onLaunchComplete,
    className,
  } = props;
  const swarm = useWhileVisible(latestSwarm);
  const frame = cn("@container/swarm flex h-full min-h-0 w-full flex-col bg-canvas", className);

  if (isLoading) {
    return (
      loadingFallback ?? (
        <div data-slot="swarm-view-loading" className="flex w-full flex-col gap-3 p-4">
          <div className="h-6 w-56 animate-pulse rounded-md bg-pane" />
          <div className="h-10 w-full animate-pulse rounded-[12px] bg-pane" />
          <div className="h-64 w-full animate-pulse rounded-[14px] bg-pane" />
        </div>
      )
    );
  }

  if (isError && errorFallback) return errorFallback;
  if (isError || swarm?.available === false) {
    return (
      <div data-slot="swarm-view" data-testid="swarm-view" className={frame}>
        <SwarmHeader title="Swarm" hostSlot={headerExtraSlot} />
        <div
          role={isError ? "alert" : undefined}
          data-testid={isError ? "swarm-error-card" : "swarm-unavailable-card"}
          className="mx-auto flex w-full max-w-[620px] flex-col gap-3 px-5 py-8"
        >
          <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Network className="size-4 shrink-0 text-muted-ink" aria-hidden="true" />
            {isError ? "The swarm could not be loaded" : "Agents cannot work as a team here"}
          </h2>
          <p className="m-0 text-[13px] leading-relaxed text-muted-ink">
            {isError
              ? (errorMessage ?? "The RayuCode engine did not answer.")
              : (swarm?.unavailableReason ?? "The connected engine has swarms switched off.")}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {!isError && unavailableActionsSlot}
            {onRefetch && (
              <UiButton variant="outline" onClick={onRefetch}>
                Try again
              </UiButton>
            )}
          </div>
        </div>
      </div>
    );
  }

  const hasTeam = Boolean(swarm && swarm.agents.length > 0);
  if (!swarm || !hasTeam || showLaunchpad) {
    return (
      <div data-slot="swarm-view" data-testid="swarm-view" className={frame}>
        <SwarmHeader
          title="New swarm"
          hostSlot={headerExtraSlot}
          opensByItself={autoOpenSwarmTab}
          onToggleOpensByItself={onToggleAutoOpenSwarmTab}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {hasTeam && onShowLaunchpad && (
            <button
              type="button"
              data-testid="launchpad-back"
              onClick={() => onShowLaunchpad(false)}
              className="mt-2 ml-2.5 inline-flex h-7 w-fit shrink-0 cursor-pointer items-center gap-0.5 rounded-[8px] pr-2.5 pl-1 text-[12.5px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              {swarm!.title}
            </button>
          )}
          {capabilities?.canSpawn === false ? (
            <p className="m-auto max-w-[420px] px-6 py-10 text-center text-[13px] leading-relaxed text-muted-ink">
              No agents yet. Ask for a swarm in the chat, and you can follow the agents here.
            </p>
          ) : (
            <SharedSwarmLaunchpad
              existingAgentNames={showLaunchpad ? [] : (swarm?.agents ?? []).map((agent) => agent.name)}
              modelOptions={modelOptions}
              isSubmitting={isSpawning}
              onSpawnWorker={onSpawnWorker}
              onLaunchComplete={onLaunchComplete}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div data-slot="swarm-view" data-testid="swarm-view" className={frame}>
      <Team key={swarm.swarmId} {...props} swarm={swarm} />
    </div>
  );
}

function Team({
  swarm,
  swarms = [],
  permissions = NO_PERMISSIONS,
  focusedAgentId,
  focusSeq = 0,
  addSeq = 0,
  modelOptions,
  capabilities,
  isSpawning = false,
  openWorktreeLabel,
  headerExtraSlot,
  autoOpenSwarmTab,
  onToggleAutoOpenSwarmTab,
  onRenameSwarm,
  onSelectSwarm,
  onShowLaunchpad,
  onInspectAgent,
  onSpawnWorker,
  onDecidePermission,
  onResumeAgent,
  onStopAgent,
  onSalvageAgent,
  onSendDm,
  onBroadcastPlan,
  onStopAll,
  onResumeAll,
  onDecidePlan,
  onOpenReadFile,
  onOpenAgentWorktree,
  onOpenAgentChat,
  onOpenAgentInNewTab,
  onOpenAgentInNewWindow,
  onInspectWorktreeDiff,
}: SharedSwarmViewProps & { swarm: SharedSwarmState }) {
  const [tab, setTab] = React.useState<SharedSwarmTab>(readTab);
  const focusKey = focusedAgentId ? `${focusedAgentId}:${focusSeq}` : "";
  const [seenFocus, setSeenFocus] = React.useState(focusKey);
  const [page, setPage] = React.useState<Page | null>(
    focusedAgentId ? { kind: "agent", id: focusedAgentId } : null,
  );
  if (seenFocus !== focusKey) {
    setSeenFocus(focusKey);
    if (focusedAgentId) setPage({ kind: "agent", id: focusedAgentId });
  }
  const [lookup, setLookup] = React.useState<BoardLookup>({});
  const [asideIds, setAsideIds] = React.useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = React.useState<"add" | "stop" | null>(null);
  const [seenAdd, setSeenAdd] = React.useState(addSeq);
  if (seenAdd !== addSeq) {
    setSeenAdd(addSeq);
    setForm("add");
  }
  const [sent, setSent] = React.useState(readSent);
  const [graphTools, setGraphTools] = React.useState<HTMLElement | null>(null);
  const tabsId = React.useId();

  // People know a model by its name in the list of models, not by its id.
  const agents = React.useMemo(() => {
    const labels = new Map(
      (modelOptions ?? [])
        .filter((option) => option.label !== option.value)
        .map((option) => [modelKey(option.value), option.label]),
    );
    return rememberTasks(swarm.agents).map((agent) => {
      const model = labels.get(modelKey(agent.model));
      return model ? { ...agent, model } : agent;
    });
  }, [modelOptions, swarm.agents]);
  const directory = React.useMemo(() => createAgentDirectory(agents), [agents]);
  const posts = React.useMemo(
    () => buildSwarmPosts(agents, rememberMessages(swarm.swarmId, swarm.messages), sent),
    [agents, sent, swarm.messages, swarm.swarmId],
  );
  const allNeeds = React.useMemo(
    () =>
      findNeeds({
        directory,
        permissions,
        proposals: swarm.pendingProposals,
        conflicts: swarm.conflicts,
      }),
    [directory, permissions, swarm.conflicts, swarm.pendingProposals],
  );
  // What has gone away by itself comes back when it happens again.
  const stillAside = [...asideIds].filter((id) => allNeeds.some((need) => need.id === id));
  if (stillAside.length < asideIds.size) setAsideIds(new Set(stillAside));
  const needs = allNeeds.filter((need) => !asideIds.has(need.id));
  const needsCount = countNeeds(needs);
  const asked = React.useMemo(() => askedSince(permissions, directory), [directory, permissions]);
  const conflictIds = React.useMemo(
    () => new Set((swarm.conflicts ?? []).flatMap((conflict) => conflict.agentIds)),
    [swarm.conflicts],
  );

  const openAgent = page?.kind === "agent" ? directory.find(page.id) : undefined;
  const openAgentId = openAgent?.id ?? null;
  React.useEffect(() => {
    onInspectAgent?.(openAgentId);
  }, [onInspectAgent, openAgentId]);

  const showTab = (next: SharedSwarmTab) => {
    keepTab(next);
    setTab(next);
    setPage(null);
  };
  const look = React.useCallback((agentId: string) => setPage({ kind: "agent", id: agentId }), []);
  const lookBetween = React.useCallback(
    (one: string, other: string) => setPage({ kind: "pair", one, other }),
    [],
  );

  const team = agents.filter((agent) => !isCoordinatorAgent(agent));
  const working = team.filter(isAgentWorking);
  const resumable = team.filter((agent) => agent.canResume && !isAgentWorking(agent));
  const canStop = capabilities?.canPauseAll !== false;
  const canSend = capabilities?.canDm !== false;
  const canSendAll = capabilities?.canBroadcast !== false;

  const say = async (
    text: string,
    toId: string | undefined,
    send: () => Promise<SharedSwarmActionResult>,
  ): Promise<SharedSwarmActionResult> => {
    // Known before the engine answers, so that the post never shows a wrong name.
    const mark = toSentPost(text, toId, Date.now());
    setSent((prev) => [...prev, mark]);
    const result = await send();
    setSent((prev) => {
      const next = result.ok ? prev : prev.filter((item) => item !== mark);
      keepSent(next);
      return next;
    });
    return result;
  };
  const sendToOne =
    onSendDm && canSend
      ? (agentId: string, text: string) => say(text, agentId, () => onSendDm(agentId, text))
      : undefined;
  const sendToAll =
    onBroadcastPlan && canSendAll
      ? (text: string) => say(text, undefined, () => onBroadcastPlan(text))
      : undefined;
  const sendPlan = () => {
    const parts = swarm.planScopes.map((part) => {
      const owner = directory.find(part.ownerRoute);
      return `- ${part.description}${owner ? ` (${directory.title(owner)})` : ""}`;
    });
    void sendToAll?.(`Our plan:\n${parts.join("\n")}`);
  };

  const needActions: NeedActions = {
    onDecidePermission,
    onDecidePlan,
    onLook: look,
    onOpenChat: onOpenAgentChat,
    onResumeAgent,
    onStopAgent,
  };
  const agentActions: AgentActions = {
    onOpenChat: onOpenAgentChat,
    onOpenInNewTab: onOpenAgentInNewTab,
    onOpenInNewWindow: onOpenAgentInNewWindow,
    onStop: onStopAgent && ((agentId) => void onStopAgent(agentId)),
    onResume: onResumeAgent && ((agentId) => void onResumeAgent(agentId)),
    onRelease: onSalvageAgent && ((agentId) => void onSalvageAgent(agentId)),
  };
  const isNeedOf = (need: SwarmNeed, agent: SharedSwarmAgent) =>
    need.kind === "permission" || need.kind === "conflict"
      ? need.agents.includes(agent)
      : need.agent === agent;

  const credits = swarm.credits?.trim();
  const facts = [
    credits && credits !== "—" && !/^0(?:\.0+)? /.test(credits) ? credits.replace(/ cr$/, " credits") : "",
    swarm.kvCachePct ? `${swarm.kvCachePct}% from the cache` : "",
    swarm.planScopes.length > 0 ? swarm.planVersion.replace(/^plan v/i, "Plan ") : "",
  ].filter(Boolean);

  const onTabKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const at = TABS.findIndex((item) => item.id === tab);
    const next = TABS[(at + step + TABS.length) % TABS.length]!;
    showTab(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };
  const tabWord = TABS.find((item) => item.id === tab)!.word;
  const pairPosts =
    page?.kind === "pair" ? posts.filter((post) => isPostBetween(post, page.one, page.other)) : [];
  const pairNames =
    page?.kind === "pair"
      ? [page.one, page.other].map((id) => directory.find(id)).map((agent) => (agent ? directory.title(agent) : "an agent"))
      : [];

  return (
    <>
      <SwarmHeader
        title={swarm.title}
        mood={swarmMood(agents, needsCount)}
        hostSlot={headerExtraSlot}
        swarmId={swarm.swarmId}
        swarms={swarms}
        facts={facts.join(" · ")}
        opensByItself={autoOpenSwarmTab}
        workingCount={working.length}
        canResumeCount={resumable.length}
        onRename={onRenameSwarm}
        onAddAgent={capabilities?.canSpawn === false ? undefined : () => setForm("add")}
        onStopAll={onStopAll && canStop ? () => setForm("stop") : undefined}
        onResumeAll={onResumeAll && canStop ? () => void onResumeAll() : undefined}
        onToggleOpensByItself={onToggleAutoOpenSwarmTab}
        onSelectSwarm={onSelectSwarm}
        onNewSwarm={onShowLaunchpad && (() => onShowLaunchpad(true))}
      />
      {form === "add" && (
        <SharedSpawnWorkerBar
          existingAgentNames={agents.map((agent) => agent.name)}
          modelOptions={modelOptions}
          isSubmitting={isSpawning}
          onSpawn={onSpawnWorker}
          onCancel={() => setForm(null)}
        />
      )}
      {form === "stop" && (
        <div
          role="alertdialog"
          aria-label="Stop all agents"
          data-testid="swarm-stop-all-confirm"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline bg-pane px-4 py-2.5"
        >
          <p className="m-0 min-w-[180px] flex-1 text-[12.5px] leading-[1.45] text-body">
            Stop {working.length === 1 ? "the agent" : `all ${working.length} agents`}? What they are doing now is not
            finished.
          </p>
          <UiButton
            autoFocus
            variant="destructive"
            data-testid="swarm-stop-all-yes"
            onClick={() => {
              setForm(null);
              void onStopAll?.();
            }}
          >
            Stop
          </UiButton>
          <UiButton variant="ghost" onClick={() => setForm(null)}>
            Cancel
          </UiButton>
        </div>
      )}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-hairline-soft pr-2 pl-3">
        <div role="tablist" aria-label="Swarm" onKeyDown={onTabKey} className="flex min-w-0 flex-1 items-center gap-0.5">
          {TABS.map((item) => {
            const isSelected = item.id === tab;
            const count = item.id === "board" ? posts.length : item.id === "agents" ? agents.length : 0;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`${tabsId}-${item.id}`}
                data-tab={item.id}
                data-testid={`swarm-tab-${item.id}`}
                aria-selected={isSelected}
                aria-controls={`${tabsId}-panel`}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => showTab(item.id)}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isSelected ? "bg-active text-ink" : "text-muted-ink hover:text-ink",
                )}
              >
                {item.word}
                {count > 0 && (
                  <span
                    data-testid={`swarm-tab-count-${item.id}`}
                    className="text-[11px] text-muted-ink tabular-nums"
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {tab === "board" && !page && (
          <BoardTools lookup={lookup} directory={directory} onChange={setLookup} />
        )}
        {tab === "graph" && !page && <div ref={setGraphTools} className="flex shrink-0 items-center gap-0.5" />}
      </div>
      <div
        role="tabpanel"
        id={`${tabsId}-panel`}
        aria-labelledby={`${tabsId}-${tab}`}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !page || event.defaultPrevented) return;
          event.preventDefault();
          setPage(null);
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        {!page && needs.length > 0 && !(tab === "board" && isLookingUp(lookup)) && (
          <div
            className={cn(
              "shrink-0 overflow-y-auto border-b border-hairline-soft",
              tab === "graph" ? "max-h-1/2" : "max-h-3/5",
            )}
          >
            <NeedsYou
              needs={needs}
              directory={directory}
              capabilities={capabilities}
              actions={needActions}
              onPutAside={(id) => setAsideIds((prev) => new Set(prev).add(id))}
              className="mx-auto w-full max-w-[760px] px-3 py-3"
            />
          </div>
        )}
        {openAgent ? (
          <SharedAgentInspector
            key={openAgent.id}
            agent={openAgent}
            directory={directory}
            askedSinceMs={asked.get(openAgent.id)}
            needs={needs.filter((need) => isNeedOf(need, openAgent) && need.kind !== "conflict")}
            posts={posts.filter((post) => isPostOf(post, openAgent.id))}
            plan={swarm.planScopes}
            conflicts={swarm.conflicts}
            worktree={swarm.worktrees.find((item) => item.path && item.path === openAgent.worktreePath)}
            capabilities={capabilities}
            actions={{ ...agentActions, ...needActions }}
            backLabel={tabWord}
            openWorktreeLabel={openWorktreeLabel}
            onBack={() => setPage(null)}
            onSend={sendToOne}
            onSendPlan={sendToAll && sendPlan}
            onShowPosts={(agentId) => {
              setLookup({ agentId });
              showTab("board");
            }}
            onOpenReadFile={onOpenReadFile}
            onOpenWorktree={onOpenAgentWorktree}
            onInspectWorktreeDiff={onInspectWorktreeDiff}
          />
        ) : page?.kind === "pair" ? (
          <section aria-label="Posts between two agents" className="flex min-h-0 flex-1 flex-col">
            <div className="mx-auto flex w-full max-w-[760px] shrink-0 items-center gap-1 px-2.5 pt-2">
              <button
                type="button"
                autoFocus
                data-testid="pair-back"
                onClick={() => setPage(null)}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-[8px] pr-2.5 pl-1 text-[12.5px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
                {tabWord}
              </button>
              <h2 className="m-0 min-w-0 truncate text-[13px] font-semibold text-ink">
                {pairNames.join(" and ")}
              </h2>
            </div>
            <PostFeed posts={pairPosts} onLook={look} emptyText="These two have not written to each other." />
          </section>
        ) : tab === "board" ? (
          <SwarmBoard
            posts={posts}
            directory={directory}
            lookup={lookup}
            onLook={look}
            onChangeLookup={setLookup}
            onSendToAll={sendToAll}
            onSendToOne={sendToOne}
          />
        ) : tab === "agents" ? (
          <SharedAgentRoster
            directory={directory}
            askedSince={asked}
            conflictIds={conflictIds}
            capabilities={capabilities}
            actions={agentActions}
            onSelectAgent={look}
          />
        ) : (
          <SwarmGraph
            swarmId={swarm.swarmId}
            directory={directory}
            posts={posts}
            askedSince={asked}
            toolsSlot={graphTools}
            onSelectAgent={look}
            onSelectPair={lookBetween}
          />
        )}
      </div>
    </>
  );
}
