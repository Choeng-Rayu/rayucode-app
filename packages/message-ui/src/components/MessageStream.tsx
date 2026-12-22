import * as React from "react";
import type {
  SwarmActivityModel,
  SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";
import { ArrowDown } from "lucide-react";

import { cn } from "../helpers/cn";
import { UiScrollArea } from "../primitives";
import type { SwarmTabOpenOptions } from "../swarm/types";
import type {
  MessageApprovalRequest,
  MessageClarifyingQuestionRequest,
  MessageClarifyingQuestionSubmitMeta,
  MessageFileChangesSnapshot,
  MessageMidTurnItem,
  MessageTurn,
} from "../types";
import { ApprovalCard } from "./ApprovalCard";
import { ClarifyingQuestionCard } from "./ClarifyingQuestionCard";
import { MidTurnQueueStrip, type MidTurnQueueStripProps } from "./MidTurnQueueStrip";
import { TurnFileSummaryCard } from "./TurnFileSummaryCard";
import { TurnView } from "./TurnView";

export interface MessageStreamProps {
  sessionId?: string;
  turns: MessageTurn[];
  isStreaming?: boolean;
  isLoading?: boolean;
  loadingFallback?: React.ReactNode;
  fileChangesSnapshot?: MessageFileChangesSnapshot | null;
  latestSwarmActivityOverride?: SwarmActivityModel | null;
  canControlSwarmLifecycle?: boolean;
  isSwarmMutating?: boolean;
  onStopSwarmAgent?: (agent: SwarmAgentNode) => void;
  onResumeSwarmAgent?: (agent: SwarmAgentNode) => void;
  onOpenSwarmFile?: (filePath: string) => void;
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  onOpenSwarmView?: () => void;
  onFileChangesUpdated?: (snapshot: MessageFileChangesSnapshot) => void;
  pendingPermission?: MessageApprovalRequest | null;
  pendingPermissionQueueCount?: number;
  isPermissionSubmitting?: boolean;
  pendingQuestion?: MessageClarifyingQuestionRequest | null;
  /** Optional custom question slot if host renders an alternate prompt card */
  customQuestionSlot?: React.ReactNode;
  midTurnMessages?: MessageMidTurnItem[];
  isQueuePaused?: boolean;
  rewoundTurnId?: string | null;
  onPermissionDecision?: (
    decision: "allow_once" | "allow_always" | "deny",
    request: MessageApprovalRequest,
  ) => void;
  onQuestionSubmit?: (
    answers: Record<string, string>,
    notes?: Record<string, string>,
    meta?: MessageClarifyingQuestionSubmitMeta,
  ) => void;
  onQuestionDismiss?: () => void;
  onPromoteQueuedToSteer?: (id: string) => void;
  onEditMidTurnMessage?: (id: string) => void;
  onSendQueuedNow?: (id: string) => void;
  onSendAllQueuedNow?: () => void;
  queueVariant?: MidTurnQueueStripProps["variant"];
  onCancelMidTurnMessage?: (id: string) => void;
  onRewindTurn?: (turnId: string) => void;
  onUndoRewind?: () => void;
  onBackgroundTool?: () => void;
  onPinToggled?: (turnId: string, pinned: boolean) => void;
  onRetryTurn?: (turnId: string) => void;
  /** Optional slots rendered above the mid-turn strip (e.g. Desktop SwarmLiveDock, TaskChecklistCard) */
  beforeComposerSlot?: React.ReactNode;
  /** Optional bottom composer dock */
  composerSlot?: React.ReactNode;
  /** Max container width class (defaults to max-w-[732px]) */
  containerClassName?: string;
  className?: string;
  ref?: React.Ref<HTMLDivElement>;
}

const SCROLL_BOTTOM_THRESHOLD_PX = 48;

/** True when the wheel is over something that scrolls by itself, such as a long draft. */
function hasOwnVerticalScroll(target: EventTarget | null, root: Element): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== root) {
    if (
      el.scrollHeight > el.clientHeight + 1 &&
      /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function MessageStream({
  sessionId,
  turns,
  isStreaming = false,
  isLoading = false,
  loadingFallback,
  fileChangesSnapshot,
  latestSwarmActivityOverride,
  canControlSwarmLifecycle = false,
  isSwarmMutating = false,
  onStopSwarmAgent,
  onResumeSwarmAgent,
  onOpenSwarmFile,
  onOpenSwarmTab,
  onOpenSwarmView,
  onFileChangesUpdated,
  pendingPermission,
  pendingPermissionQueueCount = 1,
  isPermissionSubmitting = false,
  pendingQuestion,
  customQuestionSlot,
  midTurnMessages = [],
  isQueuePaused = false,
  rewoundTurnId,
  onPermissionDecision,
  onQuestionSubmit,
  onQuestionDismiss,
  onPromoteQueuedToSteer,
  onEditMidTurnMessage,
  onSendQueuedNow,
  onSendAllQueuedNow,
  queueVariant,
  onCancelMidTurnMessage,
  onRewindTurn,
  onUndoRewind,
  onBackgroundTool,
  onPinToggled,
  onRetryTurn,
  beforeComposerSlot,
  composerSlot,
  containerClassName,
  className,
  ref,
}: MessageStreamProps) {
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = React.useRef<HTMLDivElement | null>(null);
  const autoFollowRef = React.useRef(true);
  const lastScrollTopRef = React.useRef(0);
  const programmaticScrollUntilRef = React.useRef(0);
  const prevTurnCountRef = React.useRef(turns.length);
  const scrollRafRef = React.useRef<number | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = React.useState(false);
  const INITIAL_VISIBLE_TURNS = 40;
  const TURN_WINDOW_STEP = 40;
  const [visibleTurnState, setVisibleTurnState] = React.useState<{
    sessionId: string | undefined;
    limit: number;
  }>({ sessionId, limit: INITIAL_VISIBLE_TURNS });
  const visibleTurnWindow =
    visibleTurnState.sessionId === sessionId
      ? visibleTurnState.limit
      : INITIAL_VISIBLE_TURNS;

  const setShowScrollIfChanged = React.useCallback((next: boolean) => {
    setShowScrollToBottom((prev) => (prev === next ? prev : next));
  }, []);

  const isViewportNearBottom = React.useCallback(
    (el: HTMLDivElement): boolean => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      return distance <= SCROLL_BOTTOM_THRESHOLD_PX;
    },
    [],
  );

  const scrollViewportToBottom = React.useCallback(
    (behavior: "auto" | "smooth" = "auto") => {
      autoFollowRef.current = true;
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      const viewport = viewportRef.current;
      if (viewport) {
        programmaticScrollUntilRef.current =
          Date.now() + (behavior === "smooth" ? 450 : 80);
        const targetTop = Math.max(
          0,
          viewport.scrollHeight - viewport.clientHeight,
        );
        if (behavior === "smooth" && typeof viewport.scrollTo === "function") {
          viewport.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" });
        } else {
          viewport.scrollTop = viewport.scrollHeight;
        }
        lastScrollTopRef.current = targetTop;
        if (
          viewport.scrollHeight === 0 &&
          typeof bottomAnchorRef.current?.scrollIntoView === "function"
        ) {
          bottomAnchorRef.current.scrollIntoView({ behavior, block: "end" });
        }
        return;
      }
      if (typeof bottomAnchorRef.current?.scrollIntoView === "function") {
        bottomAnchorRef.current.scrollIntoView({ behavior, block: "end" });
      }
    },
    [],
  );

  const scheduleScrollToBottom = React.useCallback(
    (behavior: "auto" | "smooth" = "auto") => {
      if (behavior === "smooth" || typeof requestAnimationFrame !== "function") {
        scrollViewportToBottom(behavior);
        return;
      }
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (autoFollowRef.current) {
          scrollViewportToBottom("auto");
        }
      });
    },
    [scrollViewportToBottom],
  );

  React.useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  const handleJumpToBottom = React.useCallback(
    (behavior: "auto" | "smooth" = "auto") => {
      setShowScrollIfChanged(false);
      scrollViewportToBottom(behavior);
    },
    [scrollViewportToBottom, setShowScrollIfChanged],
  );

  React.useEffect(() => {
    autoFollowRef.current = true;
    scrollViewportToBottom("auto");
  }, [sessionId, scrollViewportToBottom]);

  React.useEffect(() => {
    if (turns.length > prevTurnCountRef.current) {
      scrollViewportToBottom("auto");
    }
    prevTurnCountRef.current = turns.length;
  }, [turns.length, scrollViewportToBottom]);

  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        const canScroll = viewport.scrollHeight > viewport.clientHeight + 4;
        if (canScroll) {
          autoFollowRef.current = false;
          programmaticScrollUntilRef.current = 0;
          if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(scrollRafRef.current);
            scrollRafRef.current = null;
          }
          if (!isViewportNearBottom(viewport)) {
            setShowScrollIfChanged(true);
          }
        }
      }
    };

    // The composer and task list sit below the scroll area, so the wheel does
    // nothing there on its own. Pass it on to the chat.
    // VS Code renders them outside this component and marks the shared parent.
    const wheelRoot =
      viewport.closest("[data-chat-wheel-root]") ??
      viewport.closest('[data-slot="chat-stream"]');
    const handleOutsideWheel = (event: Event) => {
      const wheel = event as WheelEvent;
      if (
        !wheelRoot ||
        wheel.defaultPrevented ||
        wheel.ctrlKey ||
        Math.abs(wheel.deltaX) > Math.abs(wheel.deltaY) ||
        viewport.contains(wheel.target as Node) ||
        hasOwnVerticalScroll(wheel.target, wheelRoot)
      ) {
        return;
      }
      const unit =
        wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? viewport.clientHeight : 1;
      handleWheel(wheel);
      viewport.scrollTop += wheel.deltaY * unit;
    };

    const handleScroll = () => {
      const currentTop = viewport.scrollTop;
      const nearBottom = isViewportNearBottom(viewport);

      // Scrolling up a little must not count as "at the bottom", or the next
      // streamed line pulls the reader straight back down.
      const atBottom =
        viewport.scrollHeight - currentTop - viewport.clientHeight <= 1;
      if (
        nearBottom &&
        !atBottom &&
        !autoFollowRef.current &&
        currentTop <= lastScrollTopRef.current
      ) {
        setShowScrollIfChanged(false);
        lastScrollTopRef.current = currentTop;
        return;
      }

      if (nearBottom) {
        autoFollowRef.current = true;
        setShowScrollIfChanged(false);
        lastScrollTopRef.current = currentTop;
        return;
      }

      const withinProgrammaticGuard =
        Date.now() < programmaticScrollUntilRef.current;

      if (!withinProgrammaticGuard) {
        if (currentTop < lastScrollTopRef.current - 2) {
          autoFollowRef.current = false;
        }
        if (!autoFollowRef.current) {
          setShowScrollIfChanged(true);
        }
      }

      lastScrollTopRef.current = currentTop;
    };

    viewport.addEventListener("wheel", handleWheel, { passive: true });
    viewport.addEventListener("scroll", handleScroll, { passive: true });
    wheelRoot?.addEventListener("wheel", handleOutsideWheel, { passive: true });
    return () => {
      viewport.removeEventListener("wheel", handleWheel);
      viewport.removeEventListener("scroll", handleScroll);
      wheelRoot?.removeEventListener("wheel", handleOutsideWheel);
    };
  }, [isViewportNearBottom, setShowScrollIfChanged]);

  React.useEffect(() => {
    const contentEl = contentRef.current;
    const viewport = viewportRef.current;
    if (!contentEl || !viewport || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (autoFollowRef.current) {
        setShowScrollIfChanged(false);
        scheduleScrollToBottom("auto");
      } else {
        setShowScrollIfChanged(!isViewportNearBottom(viewport));
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [isViewportNearBottom, scheduleScrollToBottom, setShowScrollIfChanged]);

  React.useEffect(() => {
    if (pendingPermission?.requestId || pendingQuestion?.requestId) {
      scheduleScrollToBottom("auto");
    }
  }, [
    pendingPermission?.requestId,
    pendingQuestion?.requestId,
    scheduleScrollToBottom,
  ]);

  React.useLayoutEffect(() => {
    if (autoFollowRef.current) {
      scrollViewportToBottom("auto");
    }
  }, [
    turns,
    fileChangesSnapshot,
    isStreaming,
    pendingPermission,
    pendingQuestion,
    scrollViewportToBottom,
  ]);

  const hasFileChanges = Boolean(
    Array.isArray(fileChangesSnapshot?.files) &&
      fileChangesSnapshot.files.length > 0,
  );
  const fileSummaryTurnIndex = React.useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (Boolean(turns[i]?.isLive) === Boolean(isStreaming)) return i;
    }
    return -1;
  }, [isStreaming, turns]);
  const latestSwarmTurnIndex = React.useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i]?.swarmActivity) return i;
    }
    return -1;
  }, [turns]);
  const anchorSummaryInTurnIndex = hasFileChanges ? fileSummaryTurnIndex : -1;
  const hiddenTurnCount = Math.max(0, turns.length - visibleTurnWindow);
  const visibleTurns = React.useMemo(
    () => (hiddenTurnCount > 0 ? turns.slice(hiddenTurnCount) : turns),
    [hiddenTurnCount, turns],
  );

  return (
    <div
      ref={ref}
      data-slot="chat-stream"
      data-testid="chat-stream"
      className={cn(
        "@container/chat flex min-h-0 min-w-0 flex-1 flex-col",
        className,
      )}
    >
      {isStreaming && (
        <div
          role="presentation"
          aria-hidden="true"
          className="h-[1.5px] shrink-0 animate-pulse bg-brand"
        />
      )}

      {rewoundTurnId && (
        <div
          data-testid="rewind-toast-banner"
          className="flex items-center justify-between gap-2 border-b border-hairline bg-pane px-4 py-1.5 text-xs text-body"
        >
          <span>Turn rewound to checkpoint</span>
          {onUndoRewind && (
            <button
              type="button"
              data-testid="undo-rewind-btn"
              onClick={onUndoRewind}
              className="cursor-pointer font-medium text-brand-text hover:underline"
            >
              Undo Rewind
            </button>
          )}
        </div>
      )}

      <UiScrollArea
        viewportRef={viewportRef}
        // Equal gutters keep the chat centered over the composer when wide.
        className="min-h-0 min-w-0 flex-1 @min-[840px]/chat:[scrollbar-gutter:stable_both-edges]"
      >
        <div
          ref={contentRef}
          data-slot="stream-container"
          className={cn(
            "mx-auto flex w-full max-w-[732px] min-w-0 flex-col gap-6 px-3 pt-4 pb-10 @min-[420px]/chat:px-4 @min-[420px]/chat:pt-5 @min-[640px]/chat:px-6",
            containerClassName,
          )}
        >
          {isLoading && turns.length === 0 && loadingFallback ? (
            loadingFallback
          ) : (
            <>
              {hiddenTurnCount > 0 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    data-testid="show-earlier-turns-btn"
                    onClick={() =>
                      setVisibleTurnState((prev) => ({
                        sessionId,
                        limit:
                          (prev.sessionId === sessionId
                            ? prev.limit
                            : INITIAL_VISIBLE_TURNS) + TURN_WINDOW_STEP,
                      }))
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-pane px-3.5 py-1.5 text-xs font-medium text-body transition-colors hover:border-premium hover:bg-hover hover:text-ink"
                  >
                    Show earlier turns ({hiddenTurnCount} hidden)
                  </button>
                </div>
              )}

              {visibleTurns.map((turn, visibleIdx) => {
                const idx = hiddenTurnCount + visibleIdx;
                return (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  fileChangesSnapshot={
                    idx === anchorSummaryInTurnIndex
                      ? fileChangesSnapshot
                      : null
                  }
                  swarmActivity={
                    idx === latestSwarmTurnIndex && latestSwarmActivityOverride
                      ? latestSwarmActivityOverride
                      : turn.swarmActivity
                  }
                  canControlSwarmLifecycle={
                    canControlSwarmLifecycle &&
                    (idx === latestSwarmTurnIndex || Boolean(turn.isLive))
                  }
                  isSwarmMutating={isSwarmMutating}
                  onStopSwarmAgent={onStopSwarmAgent}
                  onResumeSwarmAgent={onResumeSwarmAgent}
                  onOpenSwarmFile={onOpenSwarmFile}
                  onOpenSwarmTab={onOpenSwarmTab}
                  onOpenSwarmView={onOpenSwarmView}
                  onFileChangesUpdated={onFileChangesUpdated}
                  onPinToggled={onPinToggled}
                  onRetry={onRetryTurn}
                  onRewind={onRewindTurn}
                  onBackgroundTool={onBackgroundTool}
                />
                );
              })}

              {!isStreaming &&
                hasFileChanges &&
                anchorSummaryInTurnIndex === -1 &&
                fileChangesSnapshot && (
                  <TurnFileSummaryCard
                    snapshot={fileChangesSnapshot}
                    sessionId={sessionId}
                    onSnapshotUpdated={onFileChangesUpdated}
                  />
                )}

              {pendingPermission && onPermissionDecision && (
                <ApprovalCard
                  request={pendingPermission}
                  queueCount={pendingPermissionQueueCount}
                  isSubmitting={isPermissionSubmitting}
                  onDecision={onPermissionDecision}
                />
              )}

              {customQuestionSlot ??
                (pendingQuestion && onQuestionSubmit ? (
                  <ClarifyingQuestionCard
                    question={pendingQuestion}
                    onSubmitAnswer={onQuestionSubmit}
                    onDismiss={onQuestionDismiss}
                  />
                ) : null)}
            </>
          )}

          <div ref={bottomAnchorRef} />
        </div>
      </UiScrollArea>

      {showScrollToBottom && (
        <div className="pointer-events-none relative -mt-8 mb-2 flex justify-center">
          <button
            type="button"
            data-testid="chat-scroll-to-bottom-btn"
            aria-label="Scroll to latest output"
            title={
              isStreaming
                ? "Jump to bottom & follow live stream"
                : "Scroll to bottom"
            }
            onClick={() => {
              handleJumpToBottom(isStreaming ? "auto" : "smooth");
            }}
            className="pointer-events-auto relative grid size-8 cursor-pointer place-items-center rounded-full border border-hairline-strong bg-popover-solid/95 text-body shadow-rayu-2 transition-colors hover:bg-hover hover:text-ink"
          >
            <ArrowDown className="size-4" aria-hidden="true" />
            {isStreaming && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-brand"
              />
            )}
          </button>
        </div>
      )}

      {beforeComposerSlot}

      <MidTurnQueueStrip
        items={midTurnMessages}
        isStreaming={isStreaming}
        isQueuePaused={isQueuePaused}
        onPromoteQueuedToSteer={onPromoteQueuedToSteer}
        onSendQueuedNow={onSendQueuedNow}
        onSendAllQueuedNow={onSendAllQueuedNow}
        variant={queueVariant}
        onEditMidTurnMessage={onEditMidTurnMessage}
        onCancelMidTurnMessage={onCancelMidTurnMessage}
      />

      {composerSlot && (
        <div data-slot="chat-stream-composer-slot" className="shrink-0">
          {composerSlot}
        </div>
      )}
    </div>
  );
}
