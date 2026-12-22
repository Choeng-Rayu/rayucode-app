import * as React from "react";
import {
  Check,
  ChevronRight,
  Copy,
  Layers,
  MoreHorizontal,
  Terminal,
  X,
} from "lucide-react";

import {
  useMessageHost,
  useMessageSessionId,
} from "../adapter/MessageHostContext";
import { cn } from "../helpers/cn";
import { parseDiffLinesFromText } from "../helpers/diff-highlight";
import { tokenizeCodeLine } from "../helpers/file-icon-theme";
import { TechFileBadge } from "../helpers/TechFileBadge";
import { resolveToolVisual } from "../helpers/tool-visuals";
import type { MessageShellCommandStep } from "../types";
import { ToolDuration } from "./ToolDuration";
import { ToolOutputView } from "./ToolOutputView";
import { ToolVisualIcon } from "./ToolVisualIcon";

export interface ShellCardProps {
  step: MessageShellCommandStep;
  sessionId?: string;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onMoveToBackground?: (step: MessageShellCommandStep) => void;
  showMoveToBackground?: boolean;
  standalone?: boolean;
  className?: string;
}

export const ShellCard = React.memo(function ShellCard({
  step,
  sessionId,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
  onMoveToBackground,
  showMoveToBackground,
  standalone = false,
  className,
}: ShellCardProps) {
  const host = useMessageHost();
  const resolvedSessionId = useMessageSessionId(sessionId);

  const [uncontrolledExpanded, setUncontrolledExpanded] = React.useState(
    standalone || defaultExpanded,
  );
  const [copied, setCopied] = React.useState(false);
  const [backgrounded, setBackgrounded] = React.useState(false);
  const [showFullOutput, setShowFullOutput] = React.useState(false);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const isControlled = controlledExpanded !== undefined;
  const isExpanded = standalone
    ? true
    : isControlled
      ? controlledExpanded
      : uncontrolledExpanded;

  const isFailed = Boolean(step.isFailed) || step.exitCode !== 0;
  const trimmedCmd = step.command.trim();
  const isJsonLikeCommand =
    (trimmedCmd.startsWith("{") && trimmedCmd.endsWith("}")) ||
    (trimmedCmd.startsWith("[") && trimmedCmd.endsWith("]"));
  const isPlaintextTool =
    step.isMono === false ||
    isJsonLikeCommand ||
    step.displayCommand.toLowerCase().startsWith("importing ") ||
    step.displayCommand.toLowerCase().startsWith("inspecting ");
  const cardId = `shell-card-${step.id}`;

  const visual = React.useMemo(
    () =>
      resolveToolVisual(step.toolName, {
        displayCommand: step.displayCommand,
        label: step.intent,
        isFailed,
      }),
    [isFailed, step.displayCommand, step.intent, step.toolName],
  );

  const parsedOutputDiff = React.useMemo(
    () =>
      step.diffLines && step.diffLines.length > 0
        ? null
        : parseDiffLinesFromText(step.output),
    [step.diffLines, step.output],
  );

  const effectiveAdditions = step.additions ?? parsedOutputDiff?.additions;
  const effectiveDeletions = step.deletions ?? parsedOutputDiff?.deletions;
  const effectiveFilePath = step.filePath ?? parsedOutputDiff?.files[0];
  const hasDiffStats =
    (effectiveAdditions !== undefined && effectiveAdditions > 0) ||
    (effectiveDeletions !== undefined && effectiveDeletions > 0);
  const totalOutputLines = React.useMemo(() => {
    if (step.diffLines && step.diffLines.length > 0) {
      return step.diffLines.length;
    }
    return step.output ? step.output.split("\n").length : 0;
  }, [step.diffLines, step.output]);

  const canShowTerminal = Boolean(
    host.capabilities?.shellOpenTerminal && host.onOpenTerminal,
  );
  const canMoveToBackground =
    showMoveToBackground !== undefined
      ? showMoveToBackground
      : Boolean(
          host.capabilities?.shellMoveToBackground &&
            (onMoveToBackground || host.onMoveShellToBackground),
        );

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleToggle = () => {
    const next = !isExpanded;
    if (!isControlled) {
      setUncontrolledExpanded(next);
    }
    onExpandedChange?.(next);
  };

  const handleCopy = async () => {
    const payload = step.output
      ? `$ ${step.command}\n${step.output}`
      : step.command;
    await host.onCopyText(payload, "Copied command output");
    setCopied(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1500);
  };

  const handleMoveToBackground = async () => {
    setBackgrounded(true);
    onMoveToBackground?.(step);
    await host.onMoveShellToBackground?.(step, resolvedSessionId);
  };

  const cardBody = (
    <div
      id={cardId}
      data-slot="shell-card"
      data-testid={`shell-card-${step.id}`}
      data-tool-category={visual.category}
      className={cn(
        "my-1 overflow-hidden rounded-[12px] border bg-inset shadow-bevel-surface",
        isFailed ? "border-danger/35" : "border-hairline",
        standalone && className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft bg-pane/55 px-3.5 py-2 text-[11.5px] font-medium text-muted-ink">
        <div className="flex min-w-0 items-center gap-2">
          <ToolVisualIcon kind={visual.iconKind} className={visual.iconClass} />
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium",
              visual.pillClass,
            )}
          >
            {isPlaintextTool ? (step.toolName ?? visual.badgeLabel) : "Shell"}
          </span>
          {effectiveFilePath ? (
            <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[11px] text-ink">
              <TechFileBadge path={effectiveFilePath} className="size-3.5" />
              <span className="truncate">{effectiveFilePath}</span>
            </span>
          ) : null}
          {hasDiffStats ? (
            <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums">
              {effectiveAdditions ? (
                <span className="text-diff-add-fg">+{effectiveAdditions}</span>
              ) : null}
              {effectiveAdditions && effectiveDeletions ? " " : null}
              {effectiveDeletions ? (
                <span className="text-diff-del-fg">−{effectiveDeletions}</span>
              ) : null}
            </span>
          ) : null}
          {step.intent && step.intent !== step.displayCommand && (
            <span className="truncate text-[11px] text-faint">
              · {step.intent}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!isPlaintextTool && canShowTerminal && (
            <button
              type="button"
              data-testid={`shell-open-terminal-${step.id}`}
              onClick={() => host.onOpenTerminal?.(resolvedSessionId)}
              title="Open Integrated Terminal"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-hairline bg-pane px-2 py-0.5 text-[11px] font-medium text-muted-ink transition-colors hover:border-premium hover:bg-hover hover:text-ink"
            >
              <Terminal className="size-3 shrink-0 text-brand-text" aria-hidden="true" />
              <span>Terminal</span>
            </button>
          )}

          {canMoveToBackground && !isPlaintextTool && (
            <button
              type="button"
              data-testid={`shell-move-to-bg-${step.id}`}
              onClick={() => void handleMoveToBackground()}
              title="Move command to Background Process Viewer (Alt+B)"
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-md border border-hairline bg-pane px-2 py-0.5 text-[11px] font-medium transition-colors hover:border-premium hover:bg-hover hover:text-ink",
                backgrounded ? "text-brand-text" : "text-muted-ink",
              )}
            >
              <Layers className="size-3 shrink-0 text-brand-text" aria-hidden="true" />
              <span>
                {backgrounded ? "Moved to Background" : "Move to Background"}
              </span>
              <kbd className="ml-0.5 rounded bg-active px-1 py-0.2 font-mono text-[9.5px] text-faint">
                Alt+B
              </kbd>
            </button>
          )}

          <span
            data-slot="shell-status"
            className={cn(
              "inline-flex items-center gap-1 text-xs font-medium tabular-nums",
              isFailed ? "text-diff-del-fg" : "text-diff-add-fg",
            )}
          >
            {isFailed ? (
              <X className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <Check className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span>{step.statusLabel}</span>
          </span>

          {standalone && <ToolDuration durationMs={step.durationMs} />}

          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label="Copy command"
            title="Copy command"
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              copied && "text-diff-add-fg",
            )}
          >
            {copied ? (
              <Check className="size-3.5" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {!isPlaintextTool ? (
        <div className="break-words border-b border-hairline-soft/60 px-3.5 pt-2 pb-1.5 font-mono text-[12.2px] leading-relaxed text-ink">
          <span className="font-semibold text-brand-text select-none">$ </span>
          {tokenizeCodeLine(step.command).map((tok, idx) => (
            <span key={idx} className={tok.className}>
              {tok.text}
            </span>
          ))}
        </div>
      ) : null}

      {(step.output || (step.diffLines && step.diffLines.length > 0)) && (
        <div className="relative">
          <ToolOutputView
            output={step.output}
            toolName={step.toolName}
            diffLines={step.diffLines}
            additions={effectiveAdditions}
            deletions={effectiveDeletions}
            maxHeightClass={!showFullOutput ? "max-h-[210px]" : undefined}
          />
          {totalOutputLines > 8 ? (
            <button
              type="button"
              aria-label="Toggle full tool output"
              onClick={() => setShowFullOutput((prev) => !prev)}
              className="absolute right-3 bottom-2.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-full border border-hairline bg-raised text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <MoreHorizontal className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      )}
    </div>
  );

  if (standalone) {
    return cardBody;
  }

  const useMonoRow = !isFailed && !isPlaintextTool;

  return (
    <div
      data-slot="shell-command-row"
      data-tool-category={visual.category}
      className={cn("flex flex-col", className)}
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={cardId}
        onClick={handleToggle}
        className={cn(
          "-ml-2 inline-flex max-w-full cursor-pointer items-center gap-2 self-start rounded-[9px] border border-transparent px-[7px] py-1 text-left text-[13px] leading-[1.4] text-body transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isFailed &&
            !isExpanded &&
            "border-danger/25 bg-danger-soft/35 text-diff-del-fg hover:bg-danger-soft/55 hover:text-diff-del-fg",
          isExpanded &&
            (isFailed
              ? "border-danger/40 bg-danger-soft/45 text-diff-del-fg"
              : "border-hairline bg-inset text-ink"),
        )}
      >
        <ToolVisualIcon kind={visual.iconKind} className={visual.iconClass} />
        {effectiveFilePath ? (
          <TechFileBadge path={effectiveFilePath} className="size-3.5" />
        ) : null}
        <span
          className={cn(
            "min-w-0 truncate",
            useMonoRow
              ? "font-mono text-[12.2px] text-ink first-letter:font-semibold first-letter:text-brand-text"
              : "font-sans",
          )}
        >
          {useMonoRow ? `$ ${step.displayCommand}` : step.displayCommand}
        </span>
        {hasDiffStats ? (
          <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums">
            {effectiveAdditions ? (
              <span className="text-diff-add-fg">+{effectiveAdditions}</span>
            ) : null}
            {effectiveAdditions && effectiveDeletions ? " " : null}
            {effectiveDeletions ? (
              <span className="text-diff-del-fg">−{effectiveDeletions}</span>
            ) : null}
          </span>
        ) : null}
        <ToolDuration durationMs={step.durationMs} />
        <ChevronRight
          className={cn(
            "ml-0.5 size-3 shrink-0 text-muted-ink transition-transform duration-150",
            isExpanded && "rotate-90 text-ink",
          )}
          aria-hidden="true"
        />
      </button>

      {isExpanded && cardBody}
    </div>
  );
});
