import * as React from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { cn } from "../helpers/cn";
import { buildAnnotatedDiffRows } from "../helpers/diff-highlight";
import { TechFileBadge } from "../helpers/TechFileBadge";
import type { MessageInlineDiffLine } from "../types";

export interface DiffCodeViewProps {
  lines: MessageInlineDiffLine[];
  keyPrefix?: string;
  /** Optional fold cap; if rows exceed maxVisibleLines + 1, offers a show-all toggle */
  maxVisibleLines?: number;
  /** Show inline file header bands when `line.filePath` changes across rows */
  showFileHeaders?: boolean;
  compact?: boolean;
  dataSlot?: string;
  className?: string;
}

export const DiffCodeView = React.memo(function DiffCodeView({
  lines,
  keyPrefix = "diff",
  maxVisibleLines,
  showFileHeaders = false,
  compact = false,
  dataSlot = "diff-code-view",
  className,
}: DiffCodeViewProps) {
  const [expandedAll, setExpandedAll] = React.useState(false);

  const annotatedRows = React.useMemo(
    () => buildAnnotatedDiffRows(lines),
    [lines],
  );

  const canFold = Boolean(
    maxVisibleLines && annotatedRows.length > maxVisibleLines + 1,
  );
  const visibleRows =
    canFold && !expandedAll && maxVisibleLines
      ? annotatedRows.slice(0, maxVisibleLines)
      : annotatedRows;
  const hiddenCount = Math.max(0, annotatedRows.length - visibleRows.length);

  if (annotatedRows.length === 0) {
    return null;
  }

  let lastRenderedFile: string | undefined;

  return (
    <div
      data-slot={dataSlot}
      className={cn(
        "overflow-x-auto bg-inset font-mono text-xs tabular-nums",
        compact ? "p-1 leading-[1.52]" : "p-1.5 leading-[1.6]",
        className,
      )}
    >
      {visibleRows.map((row, index) => {
        const { line, spans } = row;
        const lineNum = line.newLine ?? line.oldLine ?? line.lineNumber ?? "";
        const mark =
          line.mark ??
          (line.kind === "add"
            ? "+"
            : line.kind === "del"
              ? "−"
              : line.kind === "hunk"
                ? ""
                : " ");

        const shouldRenderFileBanner = Boolean(
          showFileHeaders &&
            line.filePath &&
            line.filePath !== lastRenderedFile &&
            line.kind !== "hunk",
        );
        if (line.filePath) {
          lastRenderedFile = line.filePath;
        }

        return (
          <React.Fragment key={`${keyPrefix}-line-${index}`}>
            {shouldRenderFileBanner && line.filePath ? (
              <div
                data-slot="diff-file-header"
                className={cn(
                  "flex min-w-max items-center gap-1.5 border-y border-hairline-soft bg-pane/80 px-2.5 py-1 text-[11px] font-medium text-ink",
                  index > 0 && "mt-1",
                )}
              >
                <TechFileBadge path={line.filePath} className="size-3.5" />
                <span className="truncate">{line.filePath}</span>
              </div>
            ) : null}
            <div
              data-line-type={line.kind}
              className={cn(
                "flex min-w-max border-l-2",
                compact ? "px-2 py-px" : "px-2.5 py-0.5",
                line.kind === "hunk" &&
                  "border-l-info/60 bg-diff-hunk py-1 text-[11px] font-medium text-diff-hunk-fg",
                line.kind === "add" && "border-l-diff-add-rail bg-diff-add",
                line.kind === "del" && "border-l-diff-del-rail bg-diff-del",
                line.kind === "context" && "border-l-transparent",
              )}
            >
              <span
                className={cn(
                  "shrink-0 pr-2 text-right select-none",
                  compact ? "w-8 text-[11px]" : "w-[38px]",
                  line.kind === "add" && "text-diff-add-fg/75",
                  line.kind === "del" && "text-diff-del-fg/75",
                  line.kind === "context" && "text-faint",
                  line.kind === "hunk" && "text-diff-hunk-fg/70",
                )}
              >
                {lineNum}
              </span>
              <span
                className={cn(
                  "w-4 shrink-0 text-center font-semibold select-none",
                  line.kind === "add" && "text-diff-add-fg",
                  line.kind === "del" && "text-diff-del-fg",
                  line.kind === "context" && "text-faint",
                  line.kind === "hunk" && "text-diff-hunk-fg",
                )}
              >
                {mark}
              </span>
              <span className="whitespace-pre">
                {spans.map((span, sIdx) => (
                  <span
                    key={sIdx}
                    data-word-diff={span.wordDiff ?? undefined}
                    className={cn(
                      span.className,
                      span.wordDiff === "add" &&
                        "rounded-[2px] bg-diff-add-word text-ink",
                      span.wordDiff === "del" &&
                        "rounded-[2px] bg-diff-del-word text-ink",
                    )}
                  >
                    {span.text}
                  </span>
                ))}
              </span>
            </div>
          </React.Fragment>
        );
      })}

      {canFold ? (
        <button
          type="button"
          data-slot="diff-fold-toggle"
          onClick={() => setExpandedAll((prev) => !prev)}
          className="mt-1 flex w-full cursor-pointer items-center justify-center gap-1 rounded-md border border-hairline-soft bg-pane/70 px-2.5 py-1 font-sans text-[11px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expandedAll ? (
            <>
              <ChevronUp className="size-3" aria-hidden="true" />
              <span>Show fewer lines</span>
            </>
          ) : (
            <>
              <ChevronDown className="size-3" aria-hidden="true" />
              <span>
                Show {hiddenCount} more {hiddenCount === 1 ? "line" : "lines"}
              </span>
            </>
          )}
        </button>
      ) : null}
    </div>
  );
});
