import * as React from "react";
import {
  ChevronDown,
  LayoutGrid,
  List,
  MessageSquareText,
  Network,
  Pause,
  Pencil,
  Play,
  Plus,
  Square,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton, UiDropdownMenu } from "../../primitives";
import { computeSharedSwarmTelemetry } from "../helpers";
import type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmCapabilities,
  SharedSwarmCompactPanel,
  SharedSwarmLedgerTab,
  SharedSwarmModelOption,
  SharedSwarmSpawnInput,
  SharedSwarmState,
  SharedSwarmSummary,
  SharedSwarmTelemetry,
  SharedSwarmViewMode,
  SharedSwarmWorktree,
} from "../types";
import { SharedAgentInspector } from "./SharedAgentInspector";
import { SharedAgentRoster } from "./SharedAgentRoster";
import { SharedCoordinationLedger } from "./SharedCoordinationLedger";
import { SharedSpawnWorkerBar } from "./SharedSpawnWorkerBar";
import { SharedSwarmLaunchpad } from "./SharedSwarmLaunchpad";
import { VirtualSwarmCanvas } from "./VirtualSwarmCanvas";
import { VirtualTalkStream } from "./VirtualTalkStream";

export interface SharedSwarmViewProps {
  swarm: SharedSwarmState | null | undefined;
  swarms?: readonly SharedSwarmSummary[];
  telemetry?: SharedSwarmTelemetry;
  selectedAgentId: string;
  selectedAgent: SharedSwarmAgent | undefined;
  /** Explicitly focused agent (e.g. clicked from chat chip) to auto-open the slide-over inspector. */
  focusedAgentId?: string;
  /** Monotonic sequence incremented on every explicit focus request so re-clicking the same chat chip re-opens the inspector. */
  focusSeq?: number;
  /** Notifies host hooks when the agent inspector becomes visible or hidden (lets hosts pause per-agent session polling). */
  onInspectorOpenChange?: (open: boolean) => void;
  modelOptions?: readonly SharedSwarmModelOption[];
  capabilities?: SharedSwarmCapabilities;
  compact?: boolean;
  showLaunchpad?: boolean;
  isLoading?: boolean;
  isError?: boolean;
  errorMessage?: string | null;
  isSpawning?: boolean;
  isTogglingAgent?: boolean;
  isSendingDm?: boolean;
  isBroadcasting?: boolean;
  isTogglingAll?: boolean;
  isDecidingPlan?: boolean;
  openWorktreeLabel?: string;
  loadingFallback?: React.ReactNode;
  errorFallback?: React.ReactNode;
  unavailableActionsSlot?: React.ReactNode;
  compactHeaderSlot?: React.ReactNode;
  headerExtraSlot?: React.ReactNode;
  defaultViewMode?: SharedSwarmViewMode;
  autoOpenSwarmTab?: boolean;
  onToggleAutoOpenSwarmTab?: (enabled: boolean) => void;
  onRenameSwarm?: (label: string) => Promise<SharedSwarmActionResult>;
  onRefetch?: () => void;
  onSelectSwarm?: (swarmId: string) => void;
  onShowLaunchpad?: (show: boolean) => void;
  onSelectAgent: (agentId: string) => void;
  onHoverAgent?: (agentId: string) => void;
  onSpawnWorker: (
    input: SharedSwarmSpawnInput,
  ) => Promise<SharedSwarmActionResult>;
  onLaunchComplete?: (launchedSwarmId?: string) => void;
  onToggleAgentState?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onStopAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onSalvageAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onSendDm?: (
    agentId: string,
    message: string,
  ) => Promise<SharedSwarmActionResult>;
  onBroadcastPlan?: (message: string) => Promise<SharedSwarmActionResult>;
  onTogglePauseAll?: () => Promise<SharedSwarmActionResult>;
  onResumeAll?: () => Promise<SharedSwarmActionResult>;
  onStopSwarm?: () => Promise<SharedSwarmActionResult>;
  onDecidePlan?: (
    proposalId: string,
    decision: "approve" | "reject",
  ) => Promise<SharedSwarmActionResult>;
  onOpenReadFile?: (path: string, line: number, rawEntry: string) => void;
  onOpenAgentWorktree?: (agent: SharedSwarmAgent) => void | Promise<void>;
  onOpenAgentChat?: (agent: SharedSwarmAgent) => void;
  onInspectWorktreeDiff?: (worktree: SharedSwarmWorktree) => void;
  onOpenWorktreeWindow?: (worktree: SharedSwarmWorktree) => void;
  className?: string;
}

export function SharedSwarmView({
  swarm,
  swarms = [],
  telemetry: telemetryProp,
  selectedAgentId,
  selectedAgent,
  focusedAgentId,
  focusSeq = 0,
  onInspectorOpenChange,
  modelOptions,
  capabilities,
  compact = false,
  showLaunchpad = false,
  isLoading = false,
  isError = false,
  errorMessage,
  isSpawning = false,
  isTogglingAgent = false,
  isSendingDm = false,
  isBroadcasting = false,
  isTogglingAll = false,
  isDecidingPlan = false,
  openWorktreeLabel = "VS Code",
  loadingFallback,
  errorFallback,
  unavailableActionsSlot,
  compactHeaderSlot,
  headerExtraSlot,
  defaultViewMode = "virtual",
  autoOpenSwarmTab,
  onToggleAutoOpenSwarmTab,
  onRenameSwarm,
  onRefetch,
  onSelectSwarm,
  onShowLaunchpad,
  onSelectAgent,
  onHoverAgent,
  onSpawnWorker,
  onLaunchComplete,
  onToggleAgentState,
  onStopAgent,
  onSalvageAgent,
  onSendDm,
  onBroadcastPlan,
  onTogglePauseAll,
  onResumeAll,
  onStopSwarm,
  onDecidePlan,
  onOpenReadFile,
  onOpenAgentWorktree,
  onOpenAgentChat,
  onInspectWorktreeDiff,
  onOpenWorktreeWindow,
  className,
}: SharedSwarmViewProps) {
  const activeSwarmId = swarm?.swarmId ?? "";
  const [spawnBarSwarmId, setSpawnBarSwarmId] = React.useState<string | null>(
    null,
  );
  const [ledgerTab, setLedgerTab] = React.useState<SharedSwarmLedgerTab>("board");
  const [viewMode, setViewMode] =
    React.useState<SharedSwarmViewMode>(defaultViewMode);
  const [talkDrawerOpen, setTalkDrawerOpen] = React.useState(false);
  const focusKey = `${activeSwarmId}:${focusedAgentId ?? ""}:${focusSeq}`;
  const [inspectorState, setInspectorState] = React.useState<{
    focusKey: string;
    open: boolean;
  }>({
    focusKey,
    open: Boolean(focusedAgentId),
  });
  const inspectorOpen =
    inspectorState.focusKey === focusKey
      ? inspectorState.open
      : Boolean(focusedAgentId);
  const setInspectorOpen = React.useCallback(
    (open: boolean) => {
      setInspectorState({ focusKey, open });
    },
    [focusKey],
  );
  const handleCloseInspector = React.useCallback(() => {
    setInspectorOpen(false);
  }, [setInspectorOpen]);
  const [spotlightPair, setSpotlightPair] = React.useState<{
    fromId: string;
    toId: string;
  } | null>(null);
  const [focusedMessageId, setFocusedMessageId] = React.useState<string | null>(
    null,
  );
  const [renameState, setRenameState] = React.useState<{
    swarmId: string;
    open: boolean;
    draft: string;
    error: string | null;
  }>({ swarmId: activeSwarmId, open: false, draft: "", error: null });
  const isRenaming = renameState.open && renameState.swarmId === activeSwarmId;
  const renameDraft =
    renameState.swarmId === activeSwarmId ? renameState.draft : "";
  const renameError =
    renameState.swarmId === activeSwarmId ? renameState.error : null;
  const [compactPanelState, setCompactPanelState] = React.useState<{
    swarmId: string;
    panel: SharedSwarmCompactPanel;
  }>({ swarmId: activeSwarmId, panel: "roster" });

  const spawnBarOpen = spawnBarSwarmId === activeSwarmId;
  const setSpawnBarOpen = React.useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setSpawnBarSwarmId((prev) => {
        const wasOpen = prev === activeSwarmId;
        const shouldOpen = typeof next === "function" ? next(wasOpen) : next;
        return shouldOpen ? activeSwarmId : null;
      });
    },
    [activeSwarmId],
  );

  const compactPanel: SharedSwarmCompactPanel =
    compactPanelState.swarmId === activeSwarmId
      ? compactPanelState.panel
      : "roster";
  const setCompactPanel = React.useCallback(
    (panel: SharedSwarmCompactPanel) => {
      setCompactPanelState({ swarmId: activeSwarmId, panel });
    },
    [activeSwarmId],
  );

  const telemetry = React.useMemo(
    () => telemetryProp ?? computeSharedSwarmTelemetry(swarm),
    [swarm, telemetryProp],
  );

  const canSpawn = capabilities?.canSpawn !== false;
  const canPauseAll = capabilities?.canPauseAll !== false;
  const canBroadcast = capabilities?.canBroadcast !== false;
  const canDecidePlan = capabilities?.canDecidePlan !== false;
  const activePlanSummary = React.useMemo(() => {
    const scopes = swarm?.planScopes ?? [];
    if (scopes.length === 0) return undefined;
    return scopes
      .slice(0, 3)
      .map((s) => `${s.ownerRoute}: ${s.description}`)
      .join(" | ");
  }, [swarm?.planScopes]);

  const handleSelectAgent = React.useCallback(
    (agentId: string) => {
      onSelectAgent(agentId);
      if (compact) {
        setCompactPanel("inspector");
      } else {
        setInspectorOpen(true);
      }
    },
    [compact, onSelectAgent, setCompactPanel, setInspectorOpen],
  );

  const handleSendDm = React.useCallback(
    async (agentId: string, message: string) => {
      if (!onSendDm) {
        return { ok: false as const, error: "Direct steering is unavailable." };
      }
      const result = await onSendDm(agentId, message);
      if (result.ok) {
        setLedgerTab("board");
        setTalkDrawerOpen(true);
      }
      return result;
    },
    [onSendDm],
  );

  const handleBroadcast = React.useCallback(
    async (message: string) => {
      if (!onBroadcastPlan) {
        return { ok: false as const, error: "Broadcast is unavailable." };
      }
      const result = await onBroadcastPlan(message);
      if (result.ok) {
        setLedgerTab("board");
        setTalkDrawerOpen(true);
      }
      return result;
    },
    [onBroadcastPlan],
  );

  const handleJumpToPlan = React.useCallback(() => {
    setLedgerTab("plan");
    if (compact) {
      setCompactPanel("plan");
    } else {
      setTalkDrawerOpen(true);
    }
  }, [compact, setCompactPanel]);

  const handleSelectTalkMessage = React.useCallback(
    (messageId: string, fromId: string, toId: string) => {
      setFocusedMessageId(messageId);
      setSpotlightPair({ fromId, toId });
      setLedgerTab("board");
      setTalkDrawerOpen(true);
    },
    [],
  );

  const isInspectorVisible = compact
    ? compactPanel === "inspector"
    : viewMode === "roster" || inspectorOpen;

  React.useEffect(() => {
    onInspectorOpenChange?.(isInspectorVisible);
  }, [isInspectorVisible, onInspectorOpenChange]);

  // Escape smoothly dismisses open slide-over inspector or talk drawer on Virtual Floor
  React.useEffect(() => {
    if (compact || viewMode !== "virtual" || (!inspectorOpen && !talkDrawerOpen)) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isRenaming) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector('[role="menu"], [role="dialog"]')
      ) {
        return;
      }
      if (inspectorOpen) {
        setInspectorOpen(false);
      } else if (talkDrawerOpen) {
        setTalkDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compact, inspectorOpen, isRenaming, setInspectorOpen, talkDrawerOpen, viewMode]);

  if (isLoading) {
    return (
      loadingFallback ?? (
        <div
          data-slot="swarm-view-loading"
          className="mx-auto flex w-full max-w-[1120px] flex-col gap-3 px-[26px] py-6"
        >
          <div className="h-6 w-56 animate-pulse rounded-md bg-pane" />
          <div className="h-10 w-full animate-pulse rounded-[12px] bg-pane" />
          <div className="h-64 w-full animate-pulse rounded-[14px] bg-pane" />
        </div>
      )
    );
  }

  if (isError) {
    return (
      errorFallback ?? (
        <div className="mx-auto w-full max-w-[1120px] px-[26px] py-5">
          <div
            role="alert"
            className="rayu-card-bevel flex flex-col gap-3 rounded-[16px] border border-premium bg-pane p-6"
          >
            <h1 className="m-0 text-[15px] font-semibold text-ink">
              Unable to load Swarm orchestration state
            </h1>
            <p className="m-0 text-[13px] text-muted-ink">
              {errorMessage ??
                "The local RayuCode daemon did not return an active swarm snapshot."}
            </p>
            {onRefetch && (
              <div>
                <UiButton
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRefetch}
                >
                  Retry
                </UiButton>
              </div>
            )}
          </div>
        </div>
      )
    );
  }

  if (swarm && swarm.available === false) {
    return (
      <div
        data-slot="swarm-view"
        data-testid="swarm-view"
        className={cn(
          "mx-auto flex w-full max-w-[780px] flex-col px-[26px] py-10",
          className,
        )}
      >
        <div
          data-testid="swarm-unavailable-card"
          className="rayu-card-bevel flex flex-col gap-3 rounded-[16px] border border-premium bg-pane p-6"
        >
          <div className="flex items-center gap-2 text-ink">
            <Network
              className="size-4 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
            <h1 className="m-0 text-[16px] font-semibold tracking-tight text-ink">
              Swarm orchestration unavailable
            </h1>
          </div>
          <p className="m-0 text-[13px] leading-relaxed text-muted-ink">
            {swarm.unavailableReason ??
              "Swarm worker coordination is not enabled in the connected Rayu daemon."}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {unavailableActionsSlot}
            {onRefetch && (
              <UiButton
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefetch}
              >
                Retry connection
              </UiButton>
            )}
          </div>
        </div>
      </div>
    );
  }

  const existingAgentNames = (swarm?.agents ?? []).map((a) => a.name);
  const isIdle = !swarm || swarm.agents.length === 0 || showLaunchpad;

  if (isIdle) {
    return (
      <div
        data-slot="swarm-view"
        data-testid="swarm-view"
        data-surface={compact ? "compact" : "wide"}
        className={cn(
          "flex h-full min-h-0 w-full flex-col overflow-y-auto",
          className,
        )}
      >
        {compact && compactHeaderSlot}
        {!canSpawn ? (
          <div className="mx-auto flex w-full max-w-[740px] flex-1 flex-col justify-center px-6 py-10">
            <p className="m-0 text-sm text-muted-ink">
              Start a swarm from a Rayu session. This view displays the
              engine&apos;s workers and coordination state.
            </p>
          </div>
        ) : (
          <SharedSwarmLaunchpad
            existingAgentNames={showLaunchpad ? [] : existingAgentNames}
            modelOptions={modelOptions}
            isSubmitting={isSpawning}
            onSpawnWorker={onSpawnWorker}
            onLaunchComplete={onLaunchComplete}
          />
        )}
      </div>
    );
  }

  const hasMultiSwarmMenu = Boolean(
    onSelectSwarm && (swarms.length > 0 || onShowLaunchpad),
  );
  const isFullVirtualMode = !compact && viewMode === "virtual";

  return (
    <div
      data-slot="swarm-view"
      data-testid="swarm-view"
      data-surface={compact ? "compact" : "wide"}
      data-view-mode={isFullVirtualMode ? "virtual" : compact ? "compact" : "roster"}
      className={cn(
        "@container/swarm flex min-h-0 w-full flex-col",
        isFullVirtualMode
          ? "h-full overflow-hidden bg-canvas"
          : compact
            ? "mx-auto h-full max-w-[1120px] gap-4 overflow-y-auto px-3 py-3"
            : "mx-auto h-full max-w-[1120px] gap-4 overflow-y-auto px-[26px] pt-5 pb-8",
        className,
      )}
    >
      {/* Top Chrome: Swarm Header + Slim Telemetry Strip (+ optional Spawn Bar) */}
      <div
        className={cn(
          "flex shrink-0 flex-col",
          isFullVirtualMode
            ? "gap-2 border-b border-hairline bg-chrome/65 px-3.5 py-2"
            : "gap-3",
        )}
      >
        {/* Swarm Header */}
        <div
          data-slot="swarm-header"
          data-testid="swarm-header"
          className="flex flex-wrap items-center justify-between gap-2.5"
        >
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 text-ink">
            <span
              aria-hidden="true"
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-[8px] border transition-colors",
                telemetry.runningCount > 0
                  ? "border-brand/35 bg-brand-softer text-brand-text shadow-bevel-surface"
                  : "border-hairline bg-pane text-muted-ink",
              )}
            >
              <Network className="size-3.5" />
            </span>
            {isRenaming && onRenameSwarm ? (
              <div className="flex flex-col gap-1">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const trimmed = renameDraft.trim();
                    if (!trimmed) {
                      setRenameState({
                        swarmId: activeSwarmId,
                        open: false,
                        draft: "",
                        error: null,
                      });
                      return;
                    }
                    try {
                      const res = await onRenameSwarm(trimmed);
                      if (res.ok) {
                        setRenameState({
                          swarmId: activeSwarmId,
                          open: false,
                          draft: "",
                          error: null,
                        });
                      } else {
                        setRenameState((prev) => ({
                          ...prev,
                          swarmId: activeSwarmId,
                          error: res.error || "Failed to rename swarm",
                        }));
                      }
                    } catch (err) {
                      setRenameState((prev) => ({
                        ...prev,
                        swarmId: activeSwarmId,
                        error:
                          err instanceof Error
                            ? err.message
                            : "Failed to rename swarm",
                      }));
                    }
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    autoFocus
                    data-testid="swarm-rename-input"
                    value={renameDraft}
                    onChange={(e) =>
                      setRenameState({
                        swarmId: activeSwarmId,
                        open: true,
                        draft: e.target.value,
                        error: null,
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setRenameState({
                          swarmId: activeSwarmId,
                          open: false,
                          draft: "",
                          error: null,
                        });
                      }
                    }}
                    aria-label="Rename swarm label"
                    aria-invalid={Boolean(renameError)}
                    className={cn(
                      "h-7 rounded-md border bg-inset px-2 text-[14px] font-semibold text-ink focus:outline-none",
                      renameError ? "border-danger" : "border-brand",
                    )}
                  />
                  <UiButton type="submit" variant="primary" size="sm">
                    Save
                  </UiButton>
                </form>
                {renameError && (
                  <span
                    role="alert"
                    data-testid="swarm-rename-error"
                    className="text-[11px] text-danger"
                  >
                    {renameError}
                  </span>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <h1 className="m-0 truncate text-[16px] font-semibold tracking-tight text-ink">
                  {swarm.title}
                </h1>
                {telemetry.runningCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand/35 bg-brand-softer px-2 py-0.5 font-mono text-[10.5px] font-semibold text-brand-text">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-brand shadow-[0_0_0_2px_var(--accent-soft)]"
                    />
                    <span>Live</span>
                  </span>
                ) : telemetry.pausedCount + telemetry.blockedCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warn/35 bg-warn-soft px-2 py-0.5 font-mono text-[10.5px] font-medium text-warn">
                    Paused
                  </span>
                ) : null}
                {onRenameSwarm && (
                  <button
                    type="button"
                    data-testid="swarm-rename-btn"
                    aria-label="Rename swarm"
                    title="Rename swarm"
                    onClick={() =>
                      setRenameState({
                        swarmId: activeSwarmId,
                        open: true,
                        draft: swarm.title,
                        error: null,
                      })
                    }
                    className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                  >
                    <Pencil className="size-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>

          {hasMultiSwarmMenu && (
            <UiDropdownMenu
              align="start"
              trigger={({ toggle }) => (
                <button
                  type="button"
                  data-testid="swarm-switcher-trigger"
                  onClick={toggle}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-hairline bg-pane px-2 font-mono text-[11px] text-muted-ink transition-colors hover:border-premium hover:text-ink"
                >
                  <span>Switch swarm</span>
                  {swarms.length > 1 && (
                    <span className="rounded-full bg-brand-softer px-1.5 text-[10px] text-brand-text">
                      {swarms.length}
                    </span>
                  )}
                  <ChevronDown className="size-3" aria-hidden="true" />
                </button>
              )}
              items={[
                ...swarms.map((item) => ({
                  id: item.swarmId,
                  testId: `switch-swarm-${item.swarmId}`,
                  active: item.swarmId === swarm.swarmId,
                  label: (
                    <span className="flex w-full items-center justify-between gap-3">
                      <span className="font-medium text-ink">{item.title}</span>
                      <span className="font-mono text-[11px] text-muted-ink">
                        {item.memberCount} agents
                      </span>
                    </span>
                  ),
                  onSelect: () => onSelectSwarm?.(item.swarmId),
                })),
                ...(onShowLaunchpad
                  ? [
                      {
                        id: "__new_launchpad__",
                        testId: "open-launchpad-menu-item",
                        label: (
                          <span className="inline-flex items-center gap-1.5 text-brand-text">
                            <Plus className="size-3.5" aria-hidden="true" />
                            <span>New Swarm Launchpad...</span>
                          </span>
                        ),
                        onSelect: () => onShowLaunchpad(true),
                      },
                    ]
                  : []),
              ]}
            />
          )}

          <span className="rounded-md border border-hairline bg-inset/80 px-2 py-0.5 font-mono text-[11px] font-medium text-body">
            {swarm.swarmId} · {telemetry.planLabel}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {!compact && (
            <div
              role="group"
              aria-label="Swarm layout view"
              className="inline-flex h-7 items-center gap-0.5 rounded-[9px] border border-hairline-strong bg-inset p-0.5"
            >
              <button
                type="button"
                data-testid="swarm-mode-virtual"
                aria-pressed={viewMode === "virtual"}
                onClick={() => setViewMode("virtual")}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[6px] border px-2.5 text-[11.5px] transition-colors",
                  viewMode === "virtual"
                    ? "border-brand/35 bg-brand-softer font-semibold text-brand-text shadow-bevel-surface"
                    : "border-transparent font-medium text-muted-ink hover:text-ink",
                )}
              >
                <LayoutGrid className="size-3" aria-hidden="true" />
                <span>Virtual Floor</span>
              </button>
              <button
                type="button"
                data-testid="swarm-mode-roster"
                aria-pressed={viewMode === "roster"}
                onClick={() => setViewMode("roster")}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[6px] border px-2.5 text-[11.5px] transition-colors",
                  viewMode === "roster"
                    ? "border-brand/35 bg-brand-softer font-semibold text-brand-text shadow-bevel-surface"
                    : "border-transparent font-medium text-muted-ink hover:text-ink",
                )}
              >
                <List className="size-3" aria-hidden="true" />
                <span>Split Roster</span>
              </button>
            </div>
          )}

          {isFullVirtualMode && (
            <button
              type="button"
              data-testid="virtual-talk-drawer-toggle"
              aria-expanded={talkDrawerOpen}
              onClick={() => setTalkDrawerOpen((prev) => !prev)}
              title={
                talkDrawerOpen
                  ? "Hide Talk Stream & Plan drawer"
                  : "Show Talk Stream, Shared Plan & Worktrees"
              }
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 text-[11.5px] font-medium transition-colors",
                talkDrawerOpen
                  ? "border-brand/45 bg-brand-softer font-semibold text-brand-text shadow-bevel-surface"
                  : "border-hairline-strong bg-pane text-body hover:border-premium hover:bg-hover hover:text-ink",
              )}
            >
              <MessageSquareText className="size-3.5" aria-hidden="true" />
              <span>Talk</span>
              <span
                className={cn(
                  "rounded-full px-1.5 py-px font-mono text-[10px] font-semibold tabular-nums",
                  talkDrawerOpen || swarm.messages.length > 0
                    ? "bg-brand/15 text-brand-text"
                    : "bg-inset text-muted-ink",
                )}
              >
                {swarm.messages.length}
              </span>
            </button>
          )}

          {typeof autoOpenSwarmTab === "boolean" && onToggleAutoOpenSwarmTab && (
            <button
              type="button"
              data-testid="swarm-auto-open-toggle"
              aria-pressed={autoOpenSwarmTab}
              onClick={() => onToggleAutoOpenSwarmTab(!autoOpenSwarmTab)}
              title="Automatically open Swarm tab when subagents or swarm workers start"
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] border px-2.5 text-[11.5px] font-medium transition-colors",
                autoOpenSwarmTab
                  ? "border-brand/40 bg-brand-softer text-brand-text"
                  : "border-hairline-strong bg-pane text-muted-ink hover:border-premium hover:bg-hover hover:text-ink",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  autoOpenSwarmTab ? "bg-brand" : "bg-hairline-strong",
                )}
              />
              <span>Auto-open: {autoOpenSwarmTab ? "On" : "Off"}</span>
            </button>
          )}

          {headerExtraSlot}

          <UiButton
            type="button"
            variant="primary"
            size="sm"
            disabled={!canSpawn}
            aria-expanded={spawnBarOpen}
            onClick={() => setSpawnBarOpen((prev) => !prev)}
            data-slot="toggle-spawn-worker-btn"
            data-testid="swarm-toggle-spawn-btn"
            className="font-semibold active:scale-[0.98]"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>Spawn worker</span>
          </UiButton>

          {(onTogglePauseAll || onResumeAll) && (
            <UiButton
              type="button"
              variant="outline"
              size="sm"
              disabled={
                isTogglingAll ||
                !canPauseAll ||
                (telemetry.runningCount === 0 && !telemetry.allWorkersPaused)
              }
              onClick={() => {
                if (telemetry.allWorkersPaused) {
                  void (onResumeAll ?? onTogglePauseAll)?.();
                } else {
                  void onTogglePauseAll?.();
                }
              }}
              data-slot="toggle-pause-all-btn"
              data-testid="swarm-pause-all-btn"
              className={cn(
                telemetry.allWorkersPaused &&
                  "border-brand/45 bg-brand-softer font-semibold text-brand-text hover:bg-brand/20",
              )}
            >
              {telemetry.allWorkersPaused ? (
                <>
                  <Play className="size-3.5" aria-hidden="true" />
                  <span>Wake All</span>
                </>
              ) : onStopSwarm ? (
                <>
                  <Pause className="size-3.5" aria-hidden="true" />
                  <span>Pause All</span>
                </>
              ) : (
                <>
                  <Square className="size-3.5" aria-hidden="true" />
                  <span>Stop All</span>
                </>
              )}
            </UiButton>
          )}

          {onStopSwarm && (
            <UiButton
              type="button"
              variant="destructive"
              size="sm"
              disabled={isTogglingAll || !canPauseAll}
              onClick={() => void onStopSwarm()}
              data-testid="swarm-stop-btn"
              className="font-medium"
            >
              <Square className="size-3.5" aria-hidden="true" />
              <span>Stop Swarm</span>
            </UiButton>
          )}
        </div>
      </div>

      {/* Single-Line Desktop Status Bar */}
      <div
        data-slot="swarm-telemetry-strip"
        data-testid="swarm-telemetry-strip"
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-1.5 text-body",
          isFullVirtualMode
            ? "rounded-[10px] border border-hairline bg-pane/90 px-3 py-1.5 text-[12px]"
            : "rounded-[12px] border border-hairline bg-pane px-3.5 py-2 text-[12.5px]",
        )}
      >
        <span
          data-testid="telemetry-total-agents"
          className="inline-flex flex-wrap items-center gap-1.5 whitespace-nowrap"
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              telemetry.runningCount > 0
                ? "bg-brand shadow-[0_0_0_3px_var(--accent-soft)]"
                : "bg-muted-ink",
            )}
          />
          <strong className="font-semibold text-ink tabular-nums">
            {telemetry.totalAgents} agents
          </strong>
          <span className="text-hairline-strong">·</span>
          <span
            className={cn(
              "rounded-full px-1.5 py-px font-medium tabular-nums",
              telemetry.runningCount > 0
                ? "bg-brand-softer font-semibold text-brand-text"
                : "text-muted-ink",
            )}
          >
            {telemetry.runningCount} running
          </span>
          <span className="text-muted-ink tabular-nums">
            , {telemetry.completedCount} completed
          </span>
          {telemetry.stoppedCount > 0 && (
            <span className="rounded-full border border-hairline bg-inset px-1.5 py-px font-mono text-[11px] text-muted-ink tabular-nums">
              , {telemetry.stoppedCount} stopped
            </span>
          )}
        </span>

        <span aria-hidden="true" className="text-hairline-strong">
          ·
        </span>

        <span
          data-testid="telemetry-worktree-count"
          className="inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <strong className="font-semibold text-ink tabular-nums">
            {telemetry.worktreeCount} worktrees
          </strong>
          {typeof swarm.conflictCount === "number" && (
            <span
              className={cn(
                telemetry.conflictCount > 0
                  ? "rounded-full border border-warn/40 bg-warn-soft px-2 py-px font-semibold text-warn"
                  : "text-muted-ink",
              )}
            >
              · {telemetry.conflictCount} file conflicts
            </span>
          )}
        </span>

        <span aria-hidden="true" className="text-hairline-strong">
          ·
        </span>

        <span
          data-testid="telemetry-plan-label"
          className="rounded-md bg-inset px-2 py-0.5 font-mono text-[11.5px] font-medium whitespace-nowrap text-body"
        >
          {telemetry.planLabel}
        </span>

        {telemetry.pendingProposalCount > 0 && (
          <button
            type="button"
            data-testid="telemetry-pending-proposals-btn"
            onClick={handleJumpToPlan}
            className="cursor-pointer rounded-full border border-warn/45 bg-warn-soft px-2.5 py-0.5 font-mono text-[11px] font-semibold text-warn transition-colors hover:bg-warn/20"
          >
            {telemetry.pendingProposalCount} pending plan
          </button>
        )}

        <span className="flex-1" />

        {(() => {
          const hasCredits =
            Boolean(swarm.credits) && swarm.credits?.trim() !== "—";
          const hasKv =
            typeof swarm.kvCachePct === "number" &&
            (swarm.kvCachePct > 0 || hasCredits);
          if (!hasCredits && !hasKv) return null;
          return (
            <span
              data-testid="telemetry-cost-kv"
              className="inline-flex items-center gap-1.5 rounded-full border border-brand/30 bg-brand-softer/70 px-2.5 py-0.5 font-mono text-[11.5px] font-semibold whitespace-nowrap text-brand-text tabular-nums"
            >
              {hasCredits && <span>{swarm.credits}</span>}
              {hasCredits && hasKv && <span aria-hidden="true">·</span>}
              {hasKv && <span>{swarm.kvCachePct}% KV warm</span>}
            </span>
          );
        })()}
      </div>

      {/* Inline Spawn Worker Bar */}
      {spawnBarOpen && canSpawn && (
        <SharedSpawnWorkerBar
          existingAgentNames={existingAgentNames}
          modelOptions={modelOptions}
          isSubmitting={isSpawning}
          onSpawn={onSpawnWorker}
          onCancel={() => setSpawnBarOpen(false)}
        />
      )}
      </div>

      {/* Responsive Layout: Compact Sidebar Tabs vs Full-Screen Virtual Floor vs Split Roster */}
      {compact ? (
        <div className="flex flex-col gap-3">
          <div
            role="tablist"
            aria-label="Compact swarm panels"
            className="flex items-center gap-1 overflow-x-auto rounded-[10px] border border-hairline bg-pane p-1"
          >
            {(
              [
                { id: "roster", label: `Agents (${swarm.agents.length})` },
                {
                  id: "inspector",
                  label: `Inspector (${selectedAgent?.name ?? "none"})`,
                },
                { id: "board", label: `Board (${swarm.messages.length})` },
                { id: "plan", label: `Plan (${telemetry.planVersionShort})` },
                {
                  id: "worktrees",
                  label: `Worktrees (${swarm.worktrees.length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={compactPanel === tab.id}
                data-testid={`compact-swarm-tab-${tab.id}`}
                onClick={() => {
                  setCompactPanel(tab.id);
                  if (
                    tab.id === "board" ||
                    tab.id === "plan" ||
                    tab.id === "worktrees"
                  ) {
                    setLedgerTab(tab.id);
                  }
                }}
                className={cn(
                  "cursor-pointer rounded-[7px] px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                  compactPanel === tab.id
                    ? "bg-active text-ink"
                    : "text-muted-ink hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {compactPanel === "roster" && (
            <SharedAgentRoster
              agents={swarm.agents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={handleSelectAgent}
              onHoverAgent={onHoverAgent}
            />
          )}

          {compactPanel === "inspector" && (
            <SharedAgentInspector
              agent={selectedAgent}
              planVersion={swarm.planVersion}
              planSummary={activePlanSummary}
              capabilities={capabilities}
              isTogglingAgent={isTogglingAgent}
              isSendingDm={isSendingDm}
              isBroadcasting={isBroadcasting}
              showBackButton
              openWorktreeLabel={openWorktreeLabel}
              onBackToRoster={() => setCompactPanel("roster")}
              onToggleAgentState={onToggleAgentState}
              onStopAgent={onStopAgent}
              onSalvageAgent={onSalvageAgent}
              onSendDm={onSendDm ? handleSendDm : undefined}
              onBroadcast={
                onBroadcastPlan && canBroadcast ? handleBroadcast : undefined
              }
              onOpenReadFile={onOpenReadFile}
              onOpenWorktree={onOpenAgentWorktree}
              onOpenChat={onOpenAgentChat}
            />
          )}

          {(compactPanel === "board" ||
            compactPanel === "plan" ||
            compactPanel === "worktrees") && (
            <SharedCoordinationLedger
              messages={swarm.messages}
              planScopes={swarm.planScopes}
              pendingProposals={swarm.pendingProposals}
              worktrees={swarm.worktrees}
              planVersionShort={telemetry.planVersionShort}
              activeTab={compactPanel}
              onTabChange={(next) => {
                setLedgerTab(next);
                setCompactPanel(next);
              }}
              onInspectWorktreeDiff={onInspectWorktreeDiff}
              onOpenWorktreeWindow={onOpenWorktreeWindow}
              onDecidePlan={
                onDecidePlan && canDecidePlan ? onDecidePlan : undefined
              }
              isDecidingPlan={isDecidingPlan}
              onSendBroadcast={
                onBroadcastPlan && canBroadcast ? handleBroadcast : undefined
              }
              isSendingBroadcast={isBroadcasting}
            />
          )}
        </div>
      ) : viewMode === "virtual" ? (
        <div
          data-slot="virtual-swarm-stage-container"
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {/* Full-Screen Virtual Agent Floor */}
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <VirtualSwarmCanvas
              swarm={swarm}
              selectedAgentId={inspectorOpen ? selectedAgentId : ""}
              spotlightPair={spotlightPair}
              fullBleed
              inspectorOpen={inspectorOpen}
              onSelectAgent={handleSelectAgent}
              onDismissSelection={handleCloseInspector}
              onHoverAgent={onHoverAgent}
              onSelectTalkMessage={handleSelectTalkMessage}
            />

            {/* Click-to-Open Floating Agent Progress & Direct Message Drawer */}
            {inspectorOpen && selectedAgent && (
              <div
                data-slot="virtual-inspector-drawer"
                data-testid="virtual-inspector-drawer"
                className="rayu-panel-content-enter absolute top-3 right-3 bottom-3 z-30 flex w-[min(390px,calc(100%-24px))] flex-col overflow-hidden rounded-[14px] border border-premium bg-pane shadow-bevel-surface"
              >
                <SharedAgentInspector
                  agent={selectedAgent}
                  planVersion={swarm.planVersion}
                  planSummary={activePlanSummary}
                  capabilities={capabilities}
                  isTogglingAgent={isTogglingAgent}
                  isSendingDm={isSendingDm}
                  isBroadcasting={isBroadcasting}
                  openWorktreeLabel={openWorktreeLabel}
                  onClose={handleCloseInspector}
                  onToggleAgentState={onToggleAgentState}
                  onStopAgent={onStopAgent}
                  onSalvageAgent={onSalvageAgent}
                  onSendDm={onSendDm ? handleSendDm : undefined}
                  onBroadcast={
                    onBroadcastPlan && canBroadcast ? handleBroadcast : undefined
                  }
                  onOpenReadFile={onOpenReadFile}
                  onOpenWorktree={onOpenAgentWorktree}
                  onOpenChat={onOpenAgentChat}
                  className="h-full rounded-none border-0 shadow-none"
                />
              </div>
            )}
          </div>

          {/* Collapsible Inter-Agent Talk Stream, Shared Plan & Worktrees Drawer */}
          {talkDrawerOpen && (
            <VirtualTalkStream
              agents={swarm.agents}
              messages={swarm.messages}
              planScopes={swarm.planScopes}
              pendingProposals={swarm.pendingProposals}
              worktrees={swarm.worktrees}
              conflicts={swarm.conflicts}
              planVersionShort={telemetry.planVersionShort}
              activeTab={ledgerTab}
              focusedMessageId={focusedMessageId}
              onTabChange={setLedgerTab}
              onHoverPair={setSpotlightPair}
              onSelectAgent={handleSelectAgent}
              onInspectWorktreeDiff={onInspectWorktreeDiff}
              onOpenWorktreeWindow={onOpenWorktreeWindow}
              onDecidePlan={
                onDecidePlan && canDecidePlan ? onDecidePlan : undefined
              }
              isDecidingPlan={isDecidingPlan}
              onSendBroadcast={
                onBroadcastPlan && canBroadcast ? handleBroadcast : undefined
              }
              isSendingBroadcast={isBroadcasting}
              onClose={() => setTalkDrawerOpen(false)}
              className="max-h-[42%] shrink-0 rounded-none border-x-0 border-b-0 shadow-none"
            />
          )}
        </div>
      ) : (
        <>
          {/* Two-Column Agent Roster + Live Worker Inspector */}
          <div className="grid grid-cols-1 items-start gap-4 @min-[780px]/swarm:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
            <SharedAgentRoster
              agents={swarm.agents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={handleSelectAgent}
              onHoverAgent={onHoverAgent}
            />

            <SharedAgentInspector
              agent={selectedAgent}
              planVersion={swarm.planVersion}
              planSummary={activePlanSummary}
              capabilities={capabilities}
              isTogglingAgent={isTogglingAgent}
              isSendingDm={isSendingDm}
              isBroadcasting={isBroadcasting}
              openWorktreeLabel={openWorktreeLabel}
              onToggleAgentState={onToggleAgentState}
              onStopAgent={onStopAgent}
              onSalvageAgent={onSalvageAgent}
              onSendDm={onSendDm ? handleSendDm : undefined}
              onBroadcast={
                onBroadcastPlan && canBroadcast ? handleBroadcast : undefined
              }
              onOpenReadFile={onOpenReadFile}
              onOpenWorktree={onOpenAgentWorktree}
              onOpenChat={onOpenAgentChat}
            />
          </div>

          {/* Bottom Tabbed Coordination Ledger */}
          <SharedCoordinationLedger
            messages={swarm.messages}
            planScopes={swarm.planScopes}
            pendingProposals={swarm.pendingProposals}
            worktrees={swarm.worktrees}
            planVersionShort={telemetry.planVersionShort}
            activeTab={ledgerTab}
            onTabChange={setLedgerTab}
            onInspectWorktreeDiff={onInspectWorktreeDiff}
            onOpenWorktreeWindow={onOpenWorktreeWindow}
            onDecidePlan={
              onDecidePlan && canDecidePlan ? onDecidePlan : undefined
            }
            isDecidingPlan={isDecidingPlan}
            onSendBroadcast={
              onBroadcastPlan && canBroadcast ? handleBroadcast : undefined
            }
            isSendingBroadcast={isBroadcasting}
          />
        </>
      )}
    </div>
  );
}
