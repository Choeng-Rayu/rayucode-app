import * as React from "react";
import { Check, ExternalLink, FileDiff, Send, X } from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton } from "../../primitives";
import type {
  SharedSwarmActionResult,
  SharedSwarmBoardMessage,
  SharedSwarmLedgerTab,
  SharedSwarmPlanProposal,
  SharedSwarmPlanScope,
  SharedSwarmWorktree,
} from "../types";

export interface SharedCoordinationLedgerProps {
  messages: readonly SharedSwarmBoardMessage[];
  planScopes: readonly SharedSwarmPlanScope[];
  pendingProposals?: readonly SharedSwarmPlanProposal[];
  worktrees: readonly SharedSwarmWorktree[];
  planVersionShort: string;
  activeTab: SharedSwarmLedgerTab;
  onTabChange: (tab: SharedSwarmLedgerTab) => void;
  onInspectWorktreeDiff?: (worktree: SharedSwarmWorktree) => void;
  onOpenWorktreeWindow?: (worktree: SharedSwarmWorktree) => void;
  onDecidePlan?: (
    proposalId: string,
    decision: "approve" | "reject",
  ) => Promise<SharedSwarmActionResult>;
  isDecidingPlan?: boolean;
  onSendBroadcast?: (message: string) => Promise<SharedSwarmActionResult>;
  isSendingBroadcast?: boolean;
  className?: string;
}

function formatHandle(handle: string): string {
  return handle.startsWith("@") ? handle : `@${handle}`;
}

export function SharedCoordinationLedger({
  messages,
  planScopes,
  pendingProposals = [],
  worktrees,
  planVersionShort,
  activeTab,
  onTabChange,
  onInspectWorktreeDiff,
  onOpenWorktreeWindow,
  onDecidePlan,
  isDecidingPlan = false,
  onSendBroadcast,
  isSendingBroadcast = false,
  className,
}: SharedCoordinationLedgerProps) {
  const [broadcastText, setBroadcastText] = React.useState("");
  const [broadcastError, setBroadcastError] = React.useState<string | null>(
    null,
  );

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
      aria-label="Swarm coordination ledger"
      className={cn("flex flex-col gap-2.5", className)}
    >
      {/* Desktop-style Segmented Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Swarm coordination views"
          className="inline-flex h-8 w-fit items-center gap-0.5 rounded-[10px] border border-hairline bg-pane p-0.5"
        >
          {(
            [
              { id: "board", label: "Message Board" },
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
                  "cursor-pointer rounded-[8px] px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
      </div>

      {/* Tab 1: Message Board */}
      {activeTab === "board" && (
        <div className="flex flex-col gap-2.5">
          <div
            data-slot="ledger-board"
            className="divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
          >
            {messages.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-ink">
                No swarm board messages yet.
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  data-slot="ledger-board-row"
                  className="grid grid-cols-1 items-baseline gap-2 px-4 py-2.5 text-[12.5px] text-body @min-[660px]/swarm:grid-cols-[72px_196px_minmax(0,1fr)_auto] @min-[660px]/swarm:gap-3"
                >
                  <span className="font-mono text-[11px] text-muted-ink tabular-nums">
                    {msg.time}
                  </span>
                  <span className="truncate font-mono text-[11.5px] text-ink">
                    {formatHandle(msg.from)}{" "}
                    <span className="text-muted-ink">→</span>{" "}
                    {formatHandle(msg.to)}
                  </span>
                  <span className="min-w-0 break-words text-body">
                    {msg.text}
                  </span>
                  <span
                    className={cn(
                      "w-fit rounded-full border px-[7px] py-px font-mono text-[10.5px]",
                      msg.isOk
                        ? "border-brand/45 bg-brand-softer text-brand-text"
                        : "border-hairline text-muted-ink",
                    )}
                  >
                    {msg.tag}
                  </span>
                </div>
              ))
            )}
          </div>

          {onSendBroadcast && (
            <form
              data-testid="ledger-broadcast-form"
              onSubmit={(e) => void handleBroadcastSubmit(e)}
              className="flex flex-col gap-1.5 rounded-[12px] border border-hairline bg-pane px-3.5 py-2.5"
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
                  placeholder="Broadcast a coordination note to @all..."
                  aria-label="Broadcast to all swarm agents"
                  className="h-8 flex-1 rounded-[9px] border border-premium bg-inset px-3 text-[12.5px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none"
                />
                <UiButton
                  type="submit"
                  variant="default"
                  size="sm"
                  data-testid="ledger-broadcast-submit"
                  disabled={isSendingBroadcast || !broadcastText.trim()}
                >
                  <Send className="size-3" aria-hidden="true" />
                  <span>Broadcast</span>
                </UiButton>
              </div>
              {broadcastError && (
                <p role="alert" className="m-0 text-[11.5px] text-danger">
                  {broadcastError}
                </p>
              )}
            </form>
          )}
        </div>
      )}

      {/* Tab 2: Shared Plan */}
      {activeTab === "plan" && (
        <div className="flex flex-col gap-2.5">
          {pendingProposals.length > 0 && (
            <div
              data-testid="ledger-plan-proposals"
              className="divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
            >
              {pendingProposals.map((proposal) => (
                <div
                  key={proposal.id}
                  data-slot="ledger-plan-proposal-row"
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-[12.5px]"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11.5px] text-ink">
                        {formatHandle(proposal.proposedBy)}
                      </span>
                      <span
                        data-testid={`proposal-status-${proposal.id}`}
                        className={cn(
                          "rounded-full border px-[7px] py-px font-mono text-[10.5px]",
                          proposal.status === "approved"
                            ? "border-brand/45 bg-brand-softer text-brand-text"
                            : proposal.status === "rejected"
                              ? "border-danger/45 bg-danger-soft text-danger"
                              : "border-warn/45 bg-warn-soft text-warn",
                        )}
                      >
                        {proposal.status}
                      </span>
                    </div>
                    <span className="text-body">{proposal.summary}</span>
                    {proposal.rationale && (
                      <span className="text-xs text-muted-ink">
                        {proposal.rationale}
                      </span>
                    )}
                  </div>

                  {proposal.status === "pending" && onDecidePlan && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <UiButton
                        type="button"
                        variant="primary"
                        size="xs"
                        disabled={isDecidingPlan}
                        data-testid={`approve-proposal-${proposal.id}`}
                        onClick={() => void onDecidePlan(proposal.id, "approve")}
                      >
                        <Check className="size-3" aria-hidden="true" />
                        <span>Approve</span>
                      </UiButton>
                      <UiButton
                        type="button"
                        variant="outline"
                        size="xs"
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

          <div
            data-slot="ledger-plan"
            className="divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
          >
            {planScopes.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-ink">
                No file ownership scopes registered in this plan.
              </div>
            ) : (
              planScopes.map((scope) => (
                <div
                  key={scope.id}
                  data-slot="ledger-plan-row"
                  className="grid grid-cols-1 items-baseline gap-2 px-4 py-2.5 text-[12.5px] text-body @min-[660px]/swarm:grid-cols-[72px_196px_minmax(0,1fr)_auto] @min-[660px]/swarm:gap-3"
                >
                  <span className="font-mono text-[11px] text-muted-ink">
                    {scope.scopeLabel}
                  </span>
                  <span className="truncate font-mono text-[11.5px] text-ink">
                    {scope.ownerRoute}
                  </span>
                  <span className="min-w-0 break-words text-body">
                    {scope.description}
                  </span>
                  <span
                    className={cn(
                      "w-fit rounded-full border px-[7px] py-px font-mono text-[10.5px]",
                      scope.isOk
                        ? "border-brand/45 bg-brand-softer text-brand-text"
                        : "border-hairline text-muted-ink",
                    )}
                  >
                    {scope.statusTag}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Worktrees */}
      {activeTab === "worktrees" && (
        <div
          data-slot="ledger-worktrees"
          className="divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
        >
          {worktrees.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-ink">
              No isolated git worktrees active.
            </div>
          ) : (
            worktrees.map((wt) => (
              <div
                key={wt.id}
                data-slot="ledger-worktree-row"
                className="grid grid-cols-1 items-center gap-2 px-4 py-2.5 text-[12.5px] text-body @min-[660px]/swarm:grid-cols-[72px_196px_minmax(0,1fr)_auto] @min-[660px]/swarm:gap-3"
              >
                <span className="font-mono text-[11px] text-muted-ink">
                  {wt.label}
                </span>
                <span className="truncate font-mono text-[11.5px] text-ink">
                  {wt.branch}
                </span>
                <span className="flex flex-wrap items-center gap-1.5 text-body">
                  <span>Owner:</span>
                  <code className="rounded-sm bg-inset px-1.5 py-px font-mono text-[11.5px] text-ink">
                    {wt.owner}
                  </code>
                  {wt.file && (
                    <>
                      <span aria-hidden="true" className="text-muted-ink">
                        ·
                      </span>
                      <code className="rounded-sm bg-inset px-1.5 py-px font-mono text-[11.5px] text-ink">
                        {wt.file}
                      </code>
                    </>
                  )}
                  {(wt.additions > 0 || wt.deletions > 0) && (
                    <>
                      <span aria-hidden="true" className="text-muted-ink">
                        ·
                      </span>
                      <span className="font-mono text-xs text-brand-text tabular-nums">
                        +{wt.additions}
                      </span>
                      <span className="font-mono text-xs text-danger tabular-nums">
                        −{wt.deletions}
                      </span>
                    </>
                  )}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {onInspectWorktreeDiff && (
                    <UiButton
                      type="button"
                      variant="default"
                      size="sm"
                      data-testid={`view-worktree-diff-${wt.id}`}
                      onClick={() => onInspectWorktreeDiff(wt)}
                    >
                      <FileDiff className="size-3.5" aria-hidden="true" />
                      <span>Inspect diff</span>
                    </UiButton>
                  )}
                  {onOpenWorktreeWindow && wt.path && (
                    <UiButton
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={`open-worktree-window-${wt.id}`}
                      onClick={() => onOpenWorktreeWindow(wt)}
                    >
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      <span>Open Window</span>
                    </UiButton>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
