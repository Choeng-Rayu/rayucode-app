import { Pencil, X } from "lucide-react";

import { cn } from "../helpers/cn";
import type { MessageMidTurnItem } from "../types";

export interface MidTurnQueueStripProps {
  items: MessageMidTurnItem[];
  isStreaming?: boolean;
  isQueuePaused?: boolean;
  onPromoteQueuedToSteer?: (id: string) => void;
  onSendQueuedNow?: (id: string) => void;
  onEditMidTurnMessage?: (id: string) => void;
  onCancelMidTurnMessage?: (id: string) => void;
  className?: string;
}

export function MidTurnQueueStrip({
  items,
  isStreaming = false,
  isQueuePaused = false,
  onPromoteQueuedToSteer,
  onSendQueuedNow,
  onEditMidTurnMessage,
  onCancelMidTurnMessage,
  className,
}: MidTurnQueueStripProps) {
  if (items.length === 0) return null;

  const hasQueued = items.some((item) => item.mode === "queue");
  const indexedItems = items.reduce<
    Array<{ item: MessageMidTurnItem; queueRank: number }>
  >((acc, item) => {
    const prevRank = acc.length > 0 ? acc[acc.length - 1]!.queueRank : 0;
    const queueRank = item.mode === "steer" ? prevRank : prevRank + 1;
    acc.push({ item, queueRank });
    return acc;
  }, []);

  return (
    <div
      data-testid="soft-interrupt-queue-strip"
      className={cn(
        "mx-auto mb-1.5 flex w-full max-w-[732px] min-w-0 shrink-0 flex-col gap-1 px-3 @min-[420px]/chat:px-4 @min-[640px]/chat:px-6",
        className,
      )}
    >
      {isQueuePaused && !isStreaming && hasQueued && (
        <div className="truncate px-1 text-[11px] text-muted-ink">
          Queue paused after stop or send failure. Send or edit a queued message.
        </div>
      )}

      {indexedItems.map(({ item, queueRank: currentQueueRank }) => {
        const isSteer = item.mode === "steer";

        return (
          <div
            key={item.id}
            data-testid={`midturn-item-${item.id}`}
            data-midturn-mode={item.mode}
            className="flex min-w-0 items-center gap-1.5 overflow-hidden rounded-lg border border-hairline bg-pane px-2.5 py-1.5 text-xs text-body"
          >
            {isSteer ? (
              <>
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 animate-pulse rounded-full bg-brand"
                />
                <span className="shrink-0 rounded bg-brand-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold text-brand-text">
                  Steer
                </span>
                <span className="hidden shrink-0 text-[11px] text-muted-ink @min-[420px]/chat:inline">
                  Waiting for the agent to receive this
                </span>
              </>
            ) : (
              <span className="shrink-0 rounded border border-hairline bg-inset px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-ink tabular-nums">
                Queued #{currentQueueRank}
              </span>
            )}

            <span className="min-w-0 flex-1 truncate text-ink">
              {item.text}
            </span>

            <div className="flex shrink-0 items-center gap-1">
              {!isSteer && isStreaming && onPromoteQueuedToSteer && (
                <button
                  type="button"
                  data-testid={`promote-to-steer-${item.id}`}
                  title="Send as steer now without interrupting"
                  onClick={() => onPromoteQueuedToSteer(item.id)}
                  className="cursor-pointer rounded-md border border-brand/30 bg-brand-soft px-1.5 py-0.5 text-[11px] font-medium text-brand-text transition-colors hover:border-brand/50"
                >
                  Steer
                </button>
              )}

              {!isSteer && !isStreaming && onSendQueuedNow && (
                <button
                  type="button"
                  data-testid={`send-queued-now-${item.id}`}
                  title="Send queued message now"
                  onClick={() => onSendQueuedNow(item.id)}
                  className="cursor-pointer rounded-md border border-premium bg-active px-1.5 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-brand hover:text-brand-text"
                >
                  Send
                </button>
              )}

              {onEditMidTurnMessage && (
                <button
                  type="button"
                  data-testid={`edit-midturn-${item.id}`}
                  aria-label={
                    isSteer ? "Edit steer message" : "Edit queued message"
                  }
                  title="Edit in composer"
                  onClick={() => onEditMidTurnMessage(item.id)}
                  className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded px-1 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <Pencil className="size-3" aria-hidden="true" />
                  <span className="hidden @min-[460px]/chat:inline">Edit</span>
                </button>
              )}

              {onCancelMidTurnMessage && (
                <button
                  type="button"
                  data-testid={`cancel-midturn-${item.id}`}
                  aria-label={
                    isSteer
                      ? "Cancel queued soft interrupt"
                      : "Remove queued message"
                  }
                  onClick={() => onCancelMidTurnMessage(item.id)}
                  className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-ink hover:bg-hover hover:text-ink"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
