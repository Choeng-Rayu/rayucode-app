import * as React from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ChevronRight,
  ExternalLink,
  MessageSquare,
  Play,
  Radio,
  RotateCcw,
  Send,
  Square,
  Wrench,
  X,
} from "lucide-react";

import { ShellCard } from "../../components/ShellCard";
import { cn } from "../../helpers/cn";
import { UiButton, UiTooltip } from "../../primitives";
import { resolveAgentAnimalIdentity } from "../animalIdentity";
import {
  basenameOfPath,
  getAgentStateDotClass,
  isCoordinatorAgent,
  parseReadFileEntry,
  validateSendDmInput,
} from "../helpers";
import type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmCapabilities,
} from "../types";

export interface SharedAgentInspectorProps {
  agent: SharedSwarmAgent | undefined;
  planVersion?: string;
  planSummary?: string;
  capabilities?: SharedSwarmCapabilities;
  isTogglingAgent?: boolean;
  isSendingDm?: boolean;
  isBroadcasting?: boolean;
  showBackButton?: boolean;
  openWorktreeLabel?: string;
  onBackToRoster?: () => void;
  onClose?: () => void;
  onToggleAgentState?: (agentId: string) => Promise<SharedSwarmActionResult>;
  /** Explicit stop action for idle/wakeable workers so users can both Wake and Stop them. */
  onStopAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onSalvageAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onSendDm?: (
    agentId: string,
    message: string,
  ) => Promise<SharedSwarmActionResult>;
  onBroadcast?: (message: string) => Promise<SharedSwarmActionResult>;
  onOpenReadFile?: (path: string, line: number, rawEntry: string) => void;
  onOpenWorktree?: (agent: SharedSwarmAgent) => void | Promise<void>;
  onOpenChat?: (agent: SharedSwarmAgent) => void;
  className?: string;
}

export const SharedAgentInspector = React.memo(function SharedAgentInspector({
  agent,
  planVersion = "plan v3",
  planSummary,
  capabilities,
  isTogglingAgent = false,
  isSendingDm = false,
  isBroadcasting = false,
  showBackButton = false,
  openWorktreeLabel = "VS Code",
  onBackToRoster,
  onClose,
  onToggleAgentState,
  onStopAgent,
  onSalvageAgent,
  onSendDm,
  onBroadcast,
  onOpenReadFile,
  onOpenWorktree,
  onOpenChat,
  className,
}: SharedAgentInspectorProps) {
  const [collapsedByAgent, setCollapsedByAgent] = React.useState<
    Record<string, boolean>
  >({});
  const [dmTextByAgent, setDmTextByAgent] = React.useState<
    Record<string, string>
  >({});
  const [dmErrorState, setDmErrorState] = React.useState<{
    agentId: string;
    message: string;
  } | null>(null);
  const dmInputRef = React.useRef<HTMLInputElement | null>(null);

  if (!agent) {
    return (
      <section
        data-slot="agent-inspector"
        data-testid="agent-inspector-empty"
        aria-label="Selected agent trace"
        className={cn(
          "rayu-card-bevel flex min-h-[280px] items-center justify-center rounded-[14px] bg-pane p-6 text-xs text-muted-ink",
          className,
        )}
      >
        Select an agent from the roster to inspect its todo lane and live work
        trace.
      </section>
    );
  }

  const canStopAgent = capabilities?.canStopAgent !== false;
  const canSalvageCap = capabilities?.canSalvage !== false;
  const canDm = capabilities?.canDm !== false && Boolean(onSendDm);
  const canBroadcast = capabilities?.canBroadcast !== false;

  const traceExpanded = !collapsedByAgent[agent.id];
  const dmText = dmTextByAgent[agent.id] ?? "";
  const dmError =
    dmErrorState && dmErrorState.agentId === agent.id
      ? dmErrorState.message
      : null;

  const isCoordinator = isCoordinatorAgent(agent);
  const animal = resolveAgentAnimalIdentity(agent);
  const isWakeable =
    agent.canResume !== undefined
      ? agent.canResume
      : agent.state === "paused" || agent.state === "failed";
  const isClosed = agent.state === "stopped" && !isWakeable;
  const isActiveWorker =
    !isCoordinator &&
    !isClosed &&
    (agent.state === "running" || agent.state === "blocked");
  const doneTodos = agent.todoLane.filter(
    (item) => item.status === "done",
  ).length;
  const totalTodos = agent.todoLane.length;
  const readFiles = Array.from(new Set(agent.readFiles ?? []));
  const trimmedOutputTail = agent.outputTail?.trim() ?? "";
  const hasTraceEntries = readFiles.length > 0 || agent.commands.length > 0;
  const showOpenWorktree = Boolean(onOpenWorktree && agent.worktreePath);

  const handleOpenFileClick = (entry: string) => {
    if (!onOpenReadFile) return;
    const parsed = parseReadFileEntry(entry);
    onOpenReadFile(parsed.path, parsed.line, entry);
  };

  const handleSendDmSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (!canDm || !onSendDm) return;
    const validation = validateSendDmInput(dmText);
    if (!validation.ok) {
      setDmErrorState({
        agentId: agent.id,
        message: validation.error,
      });
      dmInputRef.current?.focus();
      return;
    }
    setDmErrorState(null);
    let result: SharedSwarmActionResult;
    try {
      result = await onSendDm(agent.id, validation.message);
    } catch (err) {
      setDmErrorState({
        agentId: agent.id,
        message: err instanceof Error ? err.message : "Failed to send DM",
      });
      return;
    }
    if (result.ok) {
      setDmTextByAgent((prev) => ({ ...prev, [agent.id]: "" }));
    } else {
      setDmErrorState({ agentId: agent.id, message: result.error });
    }
  };

  return (
    <section
      data-slot="agent-inspector"
      data-testid="agent-inspector"
      data-agent-id={agent.id}
      aria-label="Selected agent trace"
      className={cn(
        "rayu-card-bevel flex min-h-0 flex-col overflow-hidden rounded-[14px] bg-pane",
        className,
      )}
    >
      {showBackButton && onBackToRoster && (
        <div className="flex shrink-0 items-center border-b border-hairline bg-chrome px-3 py-2">
          <button
            type="button"
            data-testid="inspector-back-to-roster"
            onClick={onBackToRoster}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            <span>Back to Roster</span>
          </button>
        </div>
      )}

      {/* Inspector Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline bg-chrome px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              getAgentStateDotClass(agent.state),
            )}
          />
          {animal && (
            <span
              aria-hidden="true"
              data-slot="inspector-animal-emoji"
              data-animal={animal.key}
              title={`${animal.label} · @${agent.name}`}
              className="inline-flex shrink-0 items-center text-[14px] leading-none"
            >
              {animal.emoji}
            </span>
          )}
          <strong
            data-testid="inspector-agent-label"
            className="font-mono text-[14px] font-semibold tracking-[-0.01em] text-ink"
          >
            {agent.name}
          </strong>
          <span
            className={cn(
              "rounded-full border px-2 py-px font-mono text-[10.5px] font-semibold",
              agent.state === "running"
                ? "border-brand/35 bg-brand-softer text-brand-text"
                : agent.state === "failed"
                  ? "border-danger/35 bg-danger-soft text-danger"
                  : agent.state === "paused" || agent.state === "blocked"
                    ? "border-warn/35 bg-warn-soft text-warn"
                    : "border-hairline bg-inset text-muted-ink",
            )}
          >
            {agent.state}
          </span>
          <span className="rounded-full border border-hairline bg-inset px-2 py-px text-[11px] font-medium text-body">
            {agent.role}
          </span>
          <span className="rounded-sm bg-inset px-1.5 py-0.5 font-mono text-[11px] text-body">
            {agent.model}
          </span>
          <span className="truncate font-mono text-[11.5px] text-muted-ink">
            {agent.worktree}
            {agent.reportsTo ? ` · reports → ${agent.reportsTo}` : ""}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {onOpenChat &&
            agent.sessionId &&
            agent.kind !== "subagent" &&
            agent.kind !== "review" &&
            agent.kind !== "judge" && (
            <UiButton
              type="button"
              variant="outline"
              size="sm"
              data-testid="inspector-open-chat-btn"
              onClick={() => onOpenChat(agent)}
            >
              <MessageSquare className="size-3" aria-hidden="true" />
              <span>Chat</span>
            </UiButton>
          )}

          {isCoordinator ? (
            onBroadcast && (
              <UiButton
                type="button"
                variant="outline"
                size="sm"
                disabled={isBroadcasting || !canBroadcast}
                data-testid="swarm-broadcast-plan-btn"
                className="border-brand/40 bg-brand-softer font-semibold text-brand-text hover:bg-brand/20"
                onClick={() => {
                  const activeTodoTexts = agent.todoLane
                    .filter((t) => t.status !== "done")
                    .slice(0, 3)
                    .map((t) => t.text);
                  const detail =
                    planSummary?.trim() ||
                    (activeTodoTexts.length > 0
                      ? activeTodoTexts.join("; ")
                      : agent.task.trim());
                  const text = detail
                    ? `Shared ${planVersion}: ${detail}`
                    : `Align on shared ${planVersion}.`;
                  void onBroadcast(text);
                }}
              >
                <Radio className="size-3.5" aria-hidden="true" />
                <span>
                  {isBroadcasting ? "Broadcasting..." : "Broadcast plan"}
                </span>
              </UiButton>
            )
          ) : (
            <>
              {showOpenWorktree && (
                <UiTooltip
                  side="bottom"
                  content={`Open ${agent.worktree} in ${openWorktreeLabel}`}
                >
                  <UiButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void onOpenWorktree?.(agent)}
                  >
                    <ExternalLink className="size-3" aria-hidden="true" />
                    <span>{openWorktreeLabel}</span>
                  </UiButton>
                </UiTooltip>
              )}

              {agent.canSalvage && onSalvageAgent && canSalvageCap && (
                <UiButton
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isTogglingAgent}
                  data-testid="inspector-salvage-btn"
                  onClick={() => void onSalvageAgent(agent.id)}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span>Salvage</span>
                </UiButton>
              )}

              {isClosed ? (
                <span
                  data-testid="inspector-closed-badge"
                  className="rounded-full border border-hairline bg-inset px-2.5 py-1 font-mono text-[11px] text-muted-ink"
                >
                  Closed
                </span>
              ) : (
                <>
                  {onToggleAgentState &&
                    canStopAgent &&
                    (isActiveWorker || isWakeable) && (
                      <UiButton
                        type="button"
                        variant={isWakeable ? "outline" : "destructive"}
                        size="sm"
                        disabled={isTogglingAgent}
                        onClick={() => void onToggleAgentState(agent.id)}
                        data-slot="agent-lifecycle-toggle"
                        data-testid="inspector-kill-btn"
                        className={cn(
                          isWakeable &&
                            "border-brand/45 bg-brand-softer font-semibold text-brand-text hover:bg-brand/20",
                        )}
                      >
                        {isWakeable ? (
                          <>
                            <Play className="size-3" aria-hidden="true" />
                            <span>Wake</span>
                          </>
                        ) : (
                          <>
                            <Square className="size-3" aria-hidden="true" />
                            <span>Stop</span>
                          </>
                        )}
                      </UiButton>
                    )}

                  {onStopAgent && canStopAgent && isWakeable && (
                    <UiButton
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={isTogglingAgent}
                      onClick={() => void onStopAgent(agent.id)}
                      data-slot="agent-stop-btn"
                      data-testid="inspector-stop-btn"
                    >
                      <Square className="size-3" aria-hidden="true" />
                      <span>Stop</span>
                    </UiButton>
                  )}
                </>
              )}
            </>
          )}

          {onClose && (
            <button
              type="button"
              data-testid="inspector-close-btn"
              aria-label="Close agent inspector"
              title="Close (Esc)"
              onClick={onClose}
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Inspector Body */}
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-3.5">
        {/* Stall / Attention Banner + Live Context Telemetry */}
        {((agent.stalledSecs ?? 0) >= 60 ||
          agent.pendingAttention ||
          agent.contextTokens ||
          agent.outputTps) && (
          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            {((agent.stalledSecs ?? 0) >= 60 || agent.pendingAttention) && (
              <div
                data-slot="agent-attention-banner"
                className="flex items-center gap-1.5 rounded-lg border border-warn/40 bg-warn-soft px-2.5 py-1 text-warn"
              >
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {agent.pendingAttention ||
                    `No activity for ${agent.stalledSecs}s`}
                </span>
              </div>
            )}
            {agent.contextTokens && agent.contextLimit ? (
              <span className="rounded-md border border-hairline bg-inset px-2 py-0.5 font-mono text-[10.5px] text-muted-ink tabular-nums">
                ctx {Math.round((agent.contextTokens / agent.contextLimit) * 100)}%
              </span>
            ) : null}
            {agent.outputTps && agent.outputTps > 0 ? (
              <span className="rounded-md border border-hairline bg-inset px-2 py-0.5 font-mono text-[10.5px] text-brand-text tabular-nums">
                {Math.round(agent.outputTps)} tok/s
              </span>
            ) : null}
          </div>
        )}

        {/* Delegated Subagent Prompt */}
        {agent.prompt && agent.prompt !== agent.task && (
          <div
            data-slot="agent-delegated-prompt"
            className="rounded-[10px] border border-info/30 bg-info-soft/20 px-3 py-2 text-[12px] text-body"
          >
            <div className="mb-1 font-mono text-[10.5px] font-semibold text-info uppercase">
              Delegated Prompt
            </div>
            <p className="m-0 line-clamp-4 whitespace-pre-wrap leading-relaxed">
              {agent.prompt}
            </p>
          </div>
        )}

        {/* Assigned Todo Lane */}
        <div
          data-slot="agent-todo-lane"
          className="flex flex-col gap-1.5 rounded-[10px] border border-hairline bg-inset px-3 py-2.5"
        >
          <div className="mb-0.5 flex items-center justify-between text-[11.5px] font-medium text-muted-ink">
            <span>
              {isCoordinator ? "Coordinator checklist" : "Task checklist"}
            </span>
            <span className="font-mono tabular-nums">
              {isCoordinator
                ? `${planVersion} approved`
                : totalTodos > 0
                  ? `${doneTodos} / ${totalTodos}`
                  : "Active task"}
            </span>
          </div>

          {agent.todoLane.length === 0 ? (
            <div className="text-[12px] text-muted-ink">
              {agent.task || "No checklist items recorded yet."}
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {agent.todoLane.map((item) => (
                <li
                  key={item.id}
                  data-status={item.status}
                  className="flex flex-col gap-1"
                >
                  <div
                    className={cn(
                      "flex items-center gap-2 text-[12.5px] leading-snug",
                      item.status === "done" && "text-muted-ink line-through",
                      item.status === "now" && "font-medium text-ink",
                      item.status === "pending" && "text-body",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        item.status === "done" && "bg-brand",
                        item.status === "now" &&
                          "bg-brand-bright shadow-[0_0_0_3px_var(--accent-soft)]",
                        item.status === "pending" && "bg-hairline-strong",
                      )}
                    />
                    <span>{item.text}</span>
                  </div>

                  {item.toolIntents && item.toolIntents.length > 0 && (
                    <div className="ml-3.5 flex flex-col gap-0.5 border-l border-hairline pl-2.5">
                      {item.toolIntents.map((intent, idx) => (
                        <div
                          key={`${item.id}-ti-${idx}`}
                          data-slot="agent-tool-intent"
                          data-intent-status={intent.status}
                          className="flex items-center gap-1.5 font-mono text-[11px] text-muted-ink"
                        >
                          <Wrench
                            className={cn(
                              "size-2.5 shrink-0",
                              intent.status === "running"
                                ? "text-brand-text"
                                : intent.status === "error"
                                  ? "text-danger"
                                  : "text-faint",
                            )}
                            aria-hidden="true"
                          />
                          <span className="truncate">{intent.intent}</span>
                          {intent.progress && (
                            <span className="ml-auto shrink-0 text-[10px] text-faint tabular-nums">
                              {intent.progress.current}/{intent.progress.total}
                              {intent.progress.unit
                                ? ` ${intent.progress.unit}`
                                : ""}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Live Progress Note */}
        {agent.note && (
          <p
            data-slot="agent-progress-note"
            className="m-0 text-[12.5px] leading-relaxed text-body"
          >
            {agent.note}
          </p>
        )}

        {/* Live Output Tail (when no structured shell cards yet) */}
        {trimmedOutputTail && agent.commands.length === 0 && (
          <pre
            data-slot="agent-output-tail"
            className="m-0 max-h-[180px] overflow-auto rounded-[10px] border border-hairline bg-inset px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-body"
          >
            {trimmedOutputTail}
          </pre>
        )}

        {/* Live Codex-Style Work Trace */}
        {hasTraceEntries && (
          <div data-slot="agent-work-trace" className="flex flex-col gap-1.5">
            <button
              type="button"
              aria-expanded={traceExpanded}
              onClick={() =>
                setCollapsedByAgent((prev) => ({
                  ...prev,
                  [agent.id]: !prev[agent.id],
                }))
              }
              className="-ml-1.5 inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-[12.5px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Read files, ran commands</span>
              <ChevronRight
                className={cn(
                  "size-3.5 shrink-0 transition-transform duration-150",
                  traceExpanded && "rotate-90",
                )}
                aria-hidden="true"
              />
            </button>

            {traceExpanded && (
              <div className="ml-[7px] flex flex-col gap-2 border-l border-hairline pl-3.5">
                {readFiles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted-ink">
                    <BookOpen
                      className="size-3.5 shrink-0 text-muted-ink"
                      aria-hidden="true"
                    />
                    <span>Read</span>
                    {readFiles.map((fileEntry) => {
                      const parsed = parseReadFileEntry(fileEntry);
                      const base = basenameOfPath(parsed.path);
                      return (
                        <button
                          key={fileEntry}
                          type="button"
                          data-slot="read-file-pill"
                          data-testid={`owned-file-${base}`}
                          onClick={() => handleOpenFileClick(fileEntry)}
                          className="cursor-pointer rounded-md border border-hairline bg-inset px-2 py-0.5 font-mono text-[11.5px] text-brand-text transition-colors hover:border-brand/50 hover:bg-brand-softer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {fileEntry}
                        </button>
                      );
                    })}
                  </div>
                )}

                {agent.commands.map((commandStep, idx) => (
                  <ShellCard
                    key={commandStep.id}
                    step={commandStep}
                    defaultExpanded={idx === agent.commands.length - 1}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Direct Steering DM Bar */}
      <form
        data-slot="agent-dm-bar"
        onSubmit={(e) => void handleSendDmSubmit(e)}
        className="flex shrink-0 flex-col gap-1.5 border-t border-hairline bg-chrome px-3.5 py-2.5"
      >
        <div className="flex items-center gap-2">
          <input
            ref={dmInputRef}
            type="text"
            data-testid="agent-dm-input"
            value={dmText}
            disabled={!canDm}
            onChange={(e) => {
              const value = e.target.value;
              setDmTextByAgent((prev) => ({ ...prev, [agent.id]: value }));
              if (dmError) setDmErrorState(null);
            }}
            placeholder={`Message @${agent.name} directly...`}
            aria-label={`Message @${agent.name} directly`}
            aria-invalid={Boolean(dmError)}
            className={cn(
              "h-8 flex-1 rounded-[9px] border bg-inset px-3 text-[12.5px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none disabled:opacity-50",
              dmError ? "border-danger" : "border-premium",
            )}
          />
          <UiButton
            type="submit"
            variant="primary"
            size="sm"
            data-testid="agent-dm-submit"
            disabled={isSendingDm || !canDm}
          >
            <Send className="size-3" aria-hidden="true" />
            <span>Send DM</span>
          </UiButton>
        </div>

        {dmError && (
          <p
            role="alert"
            data-testid="agent-dm-error"
            className="m-0 text-[11.5px] text-danger"
          >
            {dmError}
          </p>
        )}
      </form>
    </section>
  );
});
