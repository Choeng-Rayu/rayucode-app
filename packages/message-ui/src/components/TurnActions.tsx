import * as React from "react";
import {
  Check,
  Clock,
  Copy,
  Download,
  GitFork,
  Pin,
  RotateCcw,
} from "lucide-react";

import { useMessageHost } from "../adapter/MessageHostContext";
import { cn } from "../helpers/cn";
import { UiTooltip } from "../primitives";

export interface TurnActionsProps {
  sessionId: string;
  turnId: string;
  upToMessageIndex?: number;
  upToMessageId?: string;
  responseMarkdown: string;
  timestamp: string;
  workedDuration?: string;
  credits?: string;
  creditsExact?: string;
  kvCachePct?: number;
  kvCacheMissReason?: string;
  pinned?: boolean;
  onFork?: () => void | Promise<void>;
  onPinToggled?: (turnId: string, pinned: boolean) => void;
  onRetry?: (turnId: string) => void;
  onExport?: (sessionId: string) => void | Promise<void>;
  className?: string;
}

export const TurnActions = React.memo(function TurnActions({
  sessionId,
  turnId,
  upToMessageIndex,
  upToMessageId,
  responseMarkdown,
  timestamp,
  workedDuration,
  credits,
  creditsExact,
  kvCachePct,
  kvCacheMissReason,
  pinned: initialPinned = false,
  onFork,
  onPinToggled,
  onRetry,
  onExport,
  className,
}: TurnActionsProps) {
  const host = useMessageHost();
  const [copied, setCopied] = React.useState(false);
  const [pinnedOverride, setPinnedOverride] = React.useState<{
    base: boolean;
    value: boolean;
  } | null>(null);
  const [isForking, setIsForking] = React.useState(false);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const pinned =
    pinnedOverride !== null && pinnedOverride.base === initialPinned
      ? pinnedOverride.value
      : initialPinned;

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    await host.onCopyText(
      responseMarkdown.trim(),
      "Copied response to clipboard",
    );
    setCopied(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const handleFork = async () => {
    if (isForking) return;
    setIsForking(true);
    try {
      if (onFork) {
        await onFork();
      } else if (host.onForkTurn) {
        await host.onForkTurn({
          sessionId,
          turnId,
          upToMessageIndex,
          upToMessageId,
        });
      }
    } finally {
      setIsForking(false);
    }
  };

  const handleTogglePin = async () => {
    const optimistic = !pinned;
    setPinnedOverride({ base: initialPinned, value: optimistic });
    if (host.onTogglePinTurn) {
      const resolved = await host.onTogglePinTurn(sessionId, turnId, optimistic);
      const nextPinned = typeof resolved === "boolean" ? resolved : optimistic;
      setPinnedOverride({ base: initialPinned, value: nextPinned });
      onPinToggled?.(turnId, nextPinned);
      return;
    }
    onPinToggled?.(turnId, optimistic);
  };

  const handleExport = async () => {
    if (onExport) {
      await onExport(sessionId);
    } else if (host.onExportSession) {
      await host.onExportSession(sessionId);
    }
  };

  const showFork = Boolean(
    onFork || (host.capabilities?.turnForkAction && host.onForkTurn),
  );
  const showPin = Boolean(host.onTogglePinTurn || onPinToggled);
  const showExport = Boolean(
    onExport || (host.capabilities?.turnExportAction && host.onExportSession),
  );

  return (
    <div
      data-slot="turn-actions"
      data-testid={`turn-actions-${turnId}`}
      className={cn("flex flex-wrap items-center gap-0.5 pt-1", className)}
    >
      <UiTooltip
        side="top"
        align="start"
        content={
          <span className="font-medium text-ink">
            {copied ? "Copied" : "Copy response"}
          </span>
        }
      >
        <button
          type="button"
          data-testid={`turn-copy-${turnId}`}
          onClick={() => void handleCopy()}
          aria-label="Copy response"
          className={cn(
            "grid size-7 cursor-pointer place-items-center rounded-lg border border-transparent text-muted-ink transition-colors hover:bg-active hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            copied && "text-brand-text",
          )}
        >
          {copied ? (
            <Check className="size-[15px]" aria-hidden="true" />
          ) : (
            <Copy className="size-[15px]" aria-hidden="true" />
          )}
        </button>
      </UiTooltip>

      {showFork && (
        <UiTooltip
          side="top"
          align="start"
          contentClassName="w-[248px] px-3.5 py-2.5"
          content={
            <div className="flex flex-col gap-1">
              <div className="text-[13px] leading-tight font-medium text-ink">
                Fork from here
              </div>
              <div className="text-[12px] leading-[1.42] font-normal text-muted-ink">
                Starts a new session from this point. This one stays as it is.
              </div>
            </div>
          }
        >
          <button
            type="button"
            data-testid={`turn-fork-${turnId}`}
            onClick={() => void handleFork()}
            disabled={isForking}
            aria-label="Fork from here"
            className="grid size-7 cursor-pointer place-items-center rounded-lg border border-transparent text-muted-ink transition-colors hover:bg-active hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <GitFork className="size-[15px]" aria-hidden="true" />
          </button>
        </UiTooltip>
      )}

      {onRetry && (
        <UiTooltip side="top" align="start" content="Retry / Regenerate">
          <button
            type="button"
            data-testid={`turn-retry-${turnId}`}
            onClick={() => onRetry(turnId)}
            aria-label="Retry turn"
            className="grid size-7 cursor-pointer place-items-center rounded-lg border border-transparent text-muted-ink transition-colors hover:bg-active hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RotateCcw className="size-[14px]" aria-hidden="true" />
          </button>
        </UiTooltip>
      )}

      {showPin && (
        <UiTooltip
          side="top"
          align="start"
          content={pinned ? "Pinned response" : "Pin response"}
        >
          <button
            type="button"
            data-testid={`turn-pin-${turnId}`}
            onClick={() => void handleTogglePin()}
            aria-pressed={pinned}
            aria-label="Pin response"
            className={cn(
              "grid size-7 cursor-pointer place-items-center rounded-lg border border-transparent text-muted-ink transition-colors hover:bg-active hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              pinned && "bg-brand-soft text-brand-text",
            )}
          >
            <Pin className="size-[15px]" aria-hidden="true" />
          </button>
        </UiTooltip>
      )}

      {showExport && (
        <UiTooltip side="top" align="start" content="Export session">
          <button
            type="button"
            data-testid={`turn-export-${turnId}`}
            onClick={() => void handleExport()}
            aria-label="Export session markdown"
            className="grid size-7 cursor-pointer place-items-center rounded-lg border border-transparent text-muted-ink transition-colors hover:bg-active hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Download className="size-[14px]" aria-hidden="true" />
          </button>
        </UiTooltip>
      )}

      <span className="ml-2 text-[12.5px] text-muted-ink">{timestamp}</span>

      {workedDuration && (
        <span
          data-slot="turn-duration"
          data-testid={`turn-duration-${turnId}`}
          className="ml-2 inline-flex items-center gap-1 font-mono text-[11px] text-muted-ink tabular-nums"
        >
          <Clock className="size-3 shrink-0 text-faint" aria-hidden="true" />
          <span>Worked for {workedDuration}</span>
        </span>
      )}

      {credits && credits.trim().length > 0 && (
        <UiTooltip
          side="top"
          content={
            creditsExact
              ? `Rayu credits charged for this turn: ${creditsExact}`
              : `Total Rayu credits consumed: ${credits}`
          }
        >
          <span
            data-slot="turn-credits"
            data-testid={`turn-credits-${turnId}`}
            className="ml-2 cursor-default font-mono text-[11px] text-faint tabular-nums"
          >
            · {credits}
          </span>
        </UiTooltip>
      )}

      {kvCachePct !== undefined && kvCachePct > 0 && (
        <UiTooltip
          side="top"
          content={
            kvCacheMissReason
              ? `KV cache notice: ${kvCacheMissReason}`
              : `${kvCachePct}% warm KV cache hit rate`
          }
        >
          <span
            data-slot="turn-kv-cache"
            data-testid={`turn-kv-cache-${turnId}`}
            className="ml-1.5 cursor-default font-mono text-[11px] text-faint tabular-nums"
          >
            · {kvCachePct}% KV
          </span>
        </UiTooltip>
      )}
    </div>
  );
});
