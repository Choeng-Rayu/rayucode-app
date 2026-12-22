import { ArrowUp, Pencil, Trash2 } from "lucide-react";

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
  /**
   * `inline` (VS Code): dashed bubbles with their own actions. `bubble`
   * (Desktop): filled bubbles like sent messages and one "Send now" button.
   */
  variant?: "inline" | "bubble";
  /** Sends every queued message in order. Used by the `bubble` variant. */
  onSendAllQueuedNow?: () => void;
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
  variant = "inline",
  onSendAllQueuedNow,
  className,
}: MidTurnQueueStripProps) {
  if (items.length === 0) return null;

  const isBubble = variant === "bubble";
  const queued = items.filter((item) => item.mode === "queue");

  return (
    <div
      data-testid="soft-interrupt-queue-strip"
      className={cn(
        "mx-auto mb-2 flex max-h-[40vh] w-full max-w-[732px] min-w-0 shrink-0 flex-col items-end gap-1.5 overflow-y-auto px-3 @min-[420px]/chat:px-4 @min-[640px]/chat:px-6",
        className,
      )}
    >
      {isQueuePaused && !isStreaming && queued.length > 0 && (
        <div className="max-w-full truncate px-1 text-[11px] text-muted-ink">
          Queue paused after stop or send failure. Send or edit a queued message.
        </div>
      )}

      {items.map((item) => {
        const isSteer = item.mode === "steer";
        const position = queued.indexOf(item) + 1;
        // While the agent works, "send now" reaches the running turn.
        const sendNow = isSteer || isBubble
          ? undefined
          : isStreaming
            ? onPromoteQueuedToSteer
            : onSendQueuedNow;

        return (
          <div
            key={item.id}
            data-testid={`midturn-item-${item.id}`}
            data-midturn-mode={item.mode}
            className={cn(
              "group/queued flex max-w-[88%] min-w-0 shrink-0",
              isBubble
                ? "flex-row-reverse items-center gap-1.5 text-[14px] leading-[1.6] text-muted-ink"
                : "items-end gap-2 rounded-[14px] border border-dashed border-hairline-strong py-1.5 pr-1.5 pl-3.5 text-[13.5px] text-body",
            )}
          >
            <div
              className={cn(
                "min-w-0",
                isBubble
                  ? "rounded-2xl bg-active/85 px-4 py-2.5"
                  : "flex-1 py-[3px]",
              )}
            >
              {isSteer ? (
                <span className="flex items-center gap-1.5 text-[11px] text-muted-ink">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 animate-pulse rounded-full bg-brand"
                  />
                  Waiting for the agent to receive this
                </span>
              ) : (
                <span className="sr-only">
                  {`Queued #${position}`}
                </span>
              )}
              <span
                title={item.text}
                className="line-clamp-3 break-words whitespace-pre-wrap"
              >
                {item.text}
              </span>
            </div>

            <div
              className={cn(
                "flex shrink-0 items-center gap-0.5",
                isBubble &&
                  "opacity-0 transition-opacity group-focus-within/queued:opacity-100 group-hover/queued:opacity-100",
              )}
            >
              {onCancelMidTurnMessage && (
                <button
                  type="button"
                  data-testid={`cancel-midturn-${item.id}`}
                  aria-label={
                    isSteer
                      ? "Cancel queued soft interrupt"
                      : "Remove queued message"
                  }
                  title="Remove"
                  onClick={() => onCancelMidTurnMessage(item.id)}
                  className="grid size-7 cursor-pointer place-items-center rounded-lg text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <Trash2 className="size-[15px]" strokeWidth={1.65} aria-hidden="true" />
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
                  className="grid size-7 cursor-pointer place-items-center rounded-lg text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <Pencil className="size-[15px]" strokeWidth={1.65} aria-hidden="true" />
                </button>
              )}

              {sendNow && (
                <button
                  type="button"
                  data-testid={`${isStreaming ? "promote-to-steer" : "send-queued-now"}-${item.id}`}
                  aria-label="Send now"
                  title={
                    isStreaming ? "Send now without interrupting" : "Send now"
                  }
                  onClick={() => sendNow(item.id)}
                  className="ml-0.5 grid size-7 cursor-pointer place-items-center rounded-lg bg-active text-ink transition-colors hover:bg-hover hover:text-brand-text"
                >
                  <ArrowUp className="size-4" strokeWidth={1.9} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        );
      })}

      {isBubble && queued.length > 0 && onSendAllQueuedNow && (
        <button
          type="button"
          data-testid="queue-send-now"
          onClick={onSendAllQueuedNow}
          className="shrink-0 cursor-pointer rounded-md bg-active px-2.5 py-1 text-[12.5px] font-medium text-body transition-colors hover:bg-hover hover:text-ink"
        >
          Send now
        </button>
      )}
    </div>
  );
}
