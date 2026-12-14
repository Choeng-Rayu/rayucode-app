import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileDiff,
  Send,
  X,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton } from "../../primitives";
import type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmBoardMessage,
  SharedSwarmConflict,
  SharedSwarmLedgerTab,
  SharedSwarmPlanProposal,
  SharedSwarmPlanScope,
  SharedSwarmWorktree,
} from "../types";

export interface VirtualTalkStreamProps {
  agents: readonly SharedSwarmAgent[];
  messages: readonly SharedSwarmBoardMessage[];
  planScopes: readonly SharedSwarmPlanScope[];
  pendingProposals?: readonly SharedSwarmPlanProposal[];
  worktrees: readonly SharedSwarmWorktree[];
  conflicts?: readonly SharedSwarmConflict[];
  planVersionShort: string;
  activeTab: SharedSwarmLedgerTab;
  focusedMessageId?: string | null;
  onTabChange: (tab: SharedSwarmLedgerTab) => void;
  onHoverPair?: (pair: { fromId: string; toId: string } | null) => void;
  onSelectAgent?: (agentId: string) => void;
  onInspectWorktreeDiff?: (worktree: SharedSwarmWorktree) => void;
  onOpenWorktreeWindow?: (worktree: SharedSwarmWorktree) => void;
  onDecidePlan?: (
    proposalId: string,
    decision: "approve" | "reject",
  ) => Promise<SharedSwarmActionResult>;
  isDecidingPlan?: boolean;
  onSendBroadcast?: (message: string) => Promise<SharedSwarmActionResult>;
  isSendingBroadcast?: boolean;
  onClose?: () => void;
  className?: string;
}

type TalkFilter = "all" | "dm" | "report" | "broadcast" | "system";

function formatHandle(handle: string): string {
  if (!handle) return "@agent";
  if (handle.startsWith("@") || handle.startsWith("#")) return handle;
  return `@${handle}`;
}

function getKindBadgeClass(kind: SharedSwarmBoardMessage["kind"]): string {
  switch (kind) {
    case "report":
      return "border-brand/35 bg-brand-softer text-brand-text";
    case "dm":
      return "border-premium bg-active text-ink";
    case "spawn":
    case "subagent":
      return "border-info/35 bg-info-soft text-info";
    case "broadcast":
    case "channel":
      return "border-warn/35 bg-warn-soft text-warn";
    default:
      return "border-hairline bg-inset text-muted-ink";
  }
}

const ROW_PERF_STYLE: React.CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 42px",
};

/**
 * Interactive bottom coordination panel for the Virtual Swarm Studio.
 * Shows the live Inter-Agent Talk Stream (hover-to-spotlight exact Speaker ->
 * Listener edges on the Virtual Floor), Shared Plan & Proposals, and Worktrees
 * with file-overlap alerts. Preserves all canonical ledger test IDs.
 */
export const VirtualTalkStream = React.memo(function VirtualTalkStream({
  agents,
  messages,
  planScopes,
  pendingProposals = [],
  worktrees,
  conflicts = [],
  planVersionShort,
  activeTab,
  focusedMessageId = null,
  onTabChange,
  onHoverPair,
  onSelectAgent,
  onInspectWorktreeDiff,
  onOpenWorktreeWindow,
  onDecidePlan,
  isDecidingPlan = false,
  onSendBroadcast,
  isSendingBroadcast = false,
  onClose,
  className,
}: VirtualTalkStreamProps) {
  const [filter, setFilter] = React.useState<TalkFilter>("all");
  const [expandedIds, setExpandedIds] = React.useState<Record<string, boolean>>(
    {},
  );
  const [broadcastText, setBroadcastText] = React.useState("");
  const [broadcastError, setBroadcastError] = React.useState<string | null>(
    null,
  );

  const agentLookup = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) {
      map.set(a.id.toLowerCase(), a.id);
      map.set(a.name.toLowerCase(), a.id);
      if (a.sessionId) map.set(a.sessionId.toLowerCase(), a.id);
    }
    return map;
  }, [agents]);

  const resolveId = React.useCallback(
    (handle: string | undefined) => {
      if (!handle) return undefined;
      return agentLookup.get(handle.trim().replace(/^@/, "").toLowerCase());
    },
    [agentLookup],
  );

  const boundedMessages = React.useMemo(() => {
    const slice = messages.length > 80 ? messages.slice(messages.length - 80) : messages;
    if (filter === "all") return slice;
    return slice.filter((m) => {
      if (filter === "dm") return m.kind === "dm";
      if (filter === "report") return m.kind === "report";
      if (filter === "broadcast") {
        return m.kind === "broadcast" || m.kind === "channel";
      }
      return (
        m.kind === "lifecycle" ||
        m.kind === "file_touch" ||
        m.kind === "plan" ||
        m.kind === "spawn" ||
        m.kind === "subagent"
      );
    });
  }, [filter, messages]);

  const activePendingCount = pendingProposals.filter(
    (p) => p.status === "pending",
  ).length;

  const handleBroadcastSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    const trimmed = broadcastText.trim();
    if (!trimmed || !onSendBroadcast) return;
    setBroadcastError(null);
    let res: SharedSwarmActionResult;
    try {
      res = await onSendBroadcast(trimmed);
    } catch (err) {
      setBroadcastError(
        err instanceof Error ? err.message : "Failed to send broadcast",
      );
      return;
    }
    if (res.ok) {
      setBroadcastText("");
    } else {
      setBroadcastError(res.error);
    }
  };

  return (
    <section
      data-slot="coordination-ledger"
      data-testid="coordination-ledger"
      aria-label="Inter-agent talk stream and coordination ledger"
      className={cn(
        "rayu-card-bevel flex flex-col overflow-hidden rounded-[14px] border border-hairline bg-pane",
        className,
      )}
    >
      {/* Top Bar: Tabs + Talk Filters */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline bg-chrome px-3 py-2">
        <div
          role="tablist"
          aria-label="Swarm coordination views"
          className="inline-flex h-7 items-center gap-0.5 rounded-[9px] border border-hairline bg-pane p-0.5"
        >
          {(
            [
              { id: "board", label: `Talk Stream (${messages.length})` },
              {
                id: "plan",
                label:
                  activePendingCount > 0
                    ? `Shared Plan (${planVersionShort}) · ${activePendingCount} pending`
                    : `Shared Plan (${planVersionShort})`,
              },
              { id: "worktrees", label: `Worktrees (${worktrees.length})` },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`ledger-tab-${tab.id}`}
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "cursor-pointer rounded-[6px] px-2.5 py-0.5 text-[11.5px] font-medium whitespace-nowrap transition-colors",
                  active
                    ? "bg-active text-ink"
                    : "text-muted-ink hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {activeTab === "board" &&
            (
              [
                { id: "all", label: "All" },
                { id: "dm", label: "DMs" },
                { id: "report", label: "Reports" },
                { id: "broadcast", label: "Broadcasts" },
                { id: "system", label: "Events" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`talk-filter-${item.id}`}
                onClick={() => setFilter(item.id)}
                className={cn(
                  "cursor-pointer rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                  filter === item.id
                    ? "bg-brand-softer text-brand-text"
                    : "text-muted-ink hover:bg-hover hover:text-ink",
                )}
              >
                {item.label}
              </button>
            ))}

          {onClose && (
            <button
              type="button"
              data-testid="virtual-talk-drawer-close"
              aria-label="Hide coordination drawer"
              title="Hide (Esc)"
              onClick={onClose}
              className="ml-1 grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Inter-Agent Talk Stream */}
      {activeTab === "board" && (
        <div data-slot="ledger-board" className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 max-h-[240px] flex-1 divide-y divide-hairline overflow-y-auto">
            {boundedMessages.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-ink">
                No inter-agent messages recorded yet. When agents delegate, DM,
                or report back, their live conversation appears here.
              </div>
            ) : (
              boundedMessages.map((msg) => {
                const isExpanded =
                  Boolean(expandedIds[msg.id]) || msg.id === focusedMessageId;
                const hasLongBody = Boolean(
                  msg.tldr && msg.text && msg.text !== msg.tldr,
                );
                const fromId = resolveId(msg.fromId) ?? resolveId(msg.from);
                const toId = resolveId(msg.toId) ?? resolveId(msg.to);

                return (
                  <div
                    key={msg.id}
                    data-slot="talk-stream-row"
                    data-testid={`talk-row-${msg.id}`}
                    style={ROW_PERF_STYLE}
                    onMouseEnter={() => {
                      if (fromId && toId) {
                        onHoverPair?.({ fromId, toId });
                      }
                    }}
                    onMouseLeave={() => onHoverPair?.(null)}
                    className={cn(
                      "flex flex-col gap-1 px-3.5 py-2 text-[12px] transition-colors hover:bg-hover",
                      msg.id === focusedMessageId && "bg-brand-softer/60",
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <span className="mt-0.5 shrink-0 font-mono text-[10.5px] text-faint tabular-nums">
                        {msg.time}
                      </span>

                      <button
                        type="button"
                        onClick={() => fromId && onSelectAgent?.(fromId)}
                        className="shrink-0 cursor-pointer font-mono text-[11.5px] font-semibold text-ink hover:text-brand-text"
                      >
                        {formatHandle(msg.from)}
                      </button>

                      <ArrowRight
                        className="mt-1 size-3 shrink-0 text-faint"
                        aria-hidden="true"
                      />

                      <button
                        type="button"
                        onClick={() => toId && onSelectAgent?.(toId)}
                        className="shrink-0 cursor-pointer font-mono text-[11.5px] text-muted-ink hover:text-ink"
                      >
                        {formatHandle(msg.to)}
                      </button>

                      <span
                        className={cn(
                          "shrink-0 rounded-full border px-1.5 py-px font-mono text-[9.5px]",
                          getKindBadgeClass(msg.kind),
                        )}
                      >
                        {msg.tag}
                      </span>

                      <span className="min-w-0 flex-1 text-body">
                        {msg.tldr || msg.text}
                      </span>

                      {hasLongBody && (
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedIds((prev) => ({
                              ...prev,
                              [msg.id]: !prev[msg.id],
                            }))
                          }
                          className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-muted-ink hover:bg-inset hover:text-ink"
                        >
                          {isExpanded ? (
                            <ChevronDown className="size-3" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-3" aria-hidden="true" />
                          )}
                          <span>{isExpanded ? "Hide" : "Full"}</span>
                        </button>
                      )}
                    </div>

                    {isExpanded && hasLongBody && (
                      <pre className="m-0 ml-14 max-h-[140px] overflow-auto rounded-md border border-hairline bg-inset px-2.5 py-1.5 font-mono text-[11px] whitespace-pre-wrap text-body">
                        {msg.text}
                      </pre>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {onSendBroadcast && (
            <form
              data-testid="ledger-broadcast-form"
              onSubmit={(e) => void handleBroadcastSubmit(e)}
              className="flex shrink-0 flex-col gap-1.5 border-t border-hairline bg-chrome px-3 py-2"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  data-testid="ledger-broadcast-input"
                  value={broadcastText}
                  onChange={(e) => {
                    setBroadcastText(e.target.value);
                    if (broadcastError) setBroadcastError(null);
                  }}
                  placeholder="Broadcast instruction to all swarm agents..."
                  aria-label="Broadcast instruction to all swarm agents"
                  className="h-7 flex-1 rounded-[8px] border border-premium bg-inset px-2.5 text-[12px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none"
                />
                <UiButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  data-testid="ledger-broadcast-submit"
                  disabled={isSendingBroadcast || !broadcastText.trim()}
                >
                  <Send className="size-3" aria-hidden="true" />
                  <span>Broadcast</span>
                </UiButton>
              </div>
              {broadcastError && (
                <p role="alert" className="m-0 text-[11px] text-danger">
                  {broadcastError}
                </p>
              )}
            </form>
          )}
        </div>
      )}

      {/* Tab 2: Shared Plan & Pending Proposals */}
      {activeTab === "plan" && (
        <div className="flex min-h-0 max-h-[260px] flex-1 flex-col gap-3 overflow-y-auto p-3.5">
          {pendingProposals.length > 0 && (
            <div
              data-testid="ledger-plan-proposals"
              className="flex flex-col gap-2"
            >
              <div className="text-[11px] font-semibold tracking-wide text-warn uppercase">
                Pending Plan Proposals ({activePendingCount})
              </div>
              {pendingProposals.map((proposal) => (
                <div
                  key={proposal.id}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-[10px] border border-warn/35 bg-warn-soft/30 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
                      <span>{proposal.summary}</span>
                      <span className="font-mono text-[10.5px] text-muted-ink">
                        by @{proposal.proposedBy}
                      </span>
                      <span
                        data-testid={`proposal-status-${proposal.id}`}
                        className="rounded-full border border-hairline bg-inset px-1.5 py-px font-mono text-[10px] text-muted-ink"
                      >
                        {proposal.status}
                      </span>
                    </div>
                    {proposal.rationale && (
                      <p className="m-0 mt-1 text-[11.5px] whitespace-pre-line text-muted-ink">
                        {proposal.rationale}
                      </p>
                    )}
                  </div>

                  {proposal.status === "pending" && onDecidePlan && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <UiButton
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={isDecidingPlan}
                        data-testid={`approve-proposal-${proposal.id}`}
                        onClick={() => void onDecidePlan(proposal.id, "approve")}
                      >
                        <Check className="size-3" aria-hidden="true" />
                        <span>Approve</span>
                      </UiButton>
                      <UiButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isDecidingPlan}
                        data-testid={`reject-proposal-${proposal.id}`}
                        onClick={() => void onDecidePlan(proposal.id, "reject")}
                      >
                        <X className="size-3" aria-hidden="true" />
                        <span>Reject</span>
                      </UiButton>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {planScopes.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted-ink">
              No shared plan items published yet.
            </div>
          ) : (
            <div className="divide-y divide-hairline rounded-[10px] border border-hairline bg-inset">
              {planScopes.map((scope) => (
                <div
                  key={scope.id}
                  className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px]"
                >
                  <span className="font-mono text-[11px] font-semibold text-ink">
                    {scope.scopeLabel}
                  </span>
                  <span className="font-mono text-[11px] text-muted-ink">
                    {scope.ownerRoute}
                  </span>
                  <span className="min-w-0 flex-1 text-body">
                    {scope.description}
                  </span>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-px font-mono text-[10.5px]",
                      scope.statusTag === "failed" || scope.statusTag === "crashed"
                        ? "border-danger/40 bg-danger-soft text-danger"
                        : scope.statusTag === "blocked" || scope.statusTag === "queued"
                          ? "border-warn/40 bg-warn-soft text-warn"
                          : scope.isOk
                            ? "border-brand/40 bg-brand-softer text-brand-text"
                            : "border-hairline bg-pane text-muted-ink",
                    )}
                  >
                    {scope.statusTag}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Worktrees & File Conflicts */}
      {activeTab === "worktrees" && (
        <div className="flex min-h-0 max-h-[260px] flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
          {conflicts.length > 0 && (
            <div
              data-testid="ledger-file-conflicts"
              className="flex flex-col gap-1.5 rounded-[10px] border border-warn/40 bg-warn-soft/30 px-3 py-2"
            >
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-warn">
                <AlertTriangle className="size-3.5" aria-hidden="true" />
                <span>File Overlap Warnings ({conflicts.length})</span>
              </div>
              {conflicts.map((conflict) => (
                <div
                  key={conflict.id}
                  className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-body"
                >
                  <span className="truncate">{conflict.file}</span>
                  <span className="text-muted-ink">
                    {conflict.agentNames.map((n) => `@${n}`).join(" & ")}
                  </span>
                </div>
              ))}
            </div>
          )}

          {worktrees.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted-ink">
              All agents are running in the main workspace or in-process.
            </div>
          ) : (
            <div className="divide-y divide-hairline rounded-[10px] border border-hairline bg-inset">
              {worktrees.map((wt) => (
                <div
                  key={wt.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-ink">
                      {wt.branch}
                    </span>
                    <span className="font-mono text-[11px] text-muted-ink">
                      @{wt.owner}
                    </span>
                    <span className="truncate font-mono text-[11px] text-faint">
                      {wt.file}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onInspectWorktreeDiff && (
                      <UiButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => onInspectWorktreeDiff(wt)}
                      >
                        <FileDiff className="size-3" aria-hidden="true" />
                        <span>Inspect diff</span>
                      </UiButton>
                    )}
                    {onOpenWorktreeWindow && (
                      <UiButton
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid={`open-worktree-window-${wt.id}`}
                        onClick={() => onOpenWorktreeWindow(wt)}
                      >
                        <ExternalLink className="size-3" aria-hidden="true" />
                        <span>Open</span>
                      </UiButton>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
