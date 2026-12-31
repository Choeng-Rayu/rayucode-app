import * as React from "react";

import { cn } from "../helpers/cn";
import {
  classifyStructuredOutput,
  parseDiffLinesFromText,
} from "../helpers/diff-highlight";
import { exceedsHighlightBudget, getFileColorClass, tokenizeCodeLine } from "../helpers/file-icon-theme";
import { TechFileBadge } from "../helpers/TechFileBadge";
import type { MessageInlineDiffLine } from "../types";
import { DiffCodeView } from "./DiffCodeView";

export interface ToolOutputViewProps {
  output: string;
  toolName?: string;
  diffLines?: MessageInlineDiffLine[];
  additions?: number;
  deletions?: number;
  maxHeightClass?: string;
  compact?: boolean;
  className?: string;
}

function classifyTerminalLine(
  line: string,
): "error" | "warn" | "success" | "info" | "normal" {
  const trimmed = line.trim();
  if (!trimmed) return "normal";

  if (
    /^\s*(?:[\u2717\u2716]|FAIL\b|FAILED\b|ERROR\b|error(?:\[E\d+\])?:|fatal:|panic|panicked|Unhandled|Traceback|Exception:|SyntaxError:|TypeError:|ReferenceError:|AssertionError:)/i.test(
      trimmed,
    ) ||
    /\b(?:[1-9]\d*\s+failed|ERR!|exit status [1-9])\b/i.test(trimmed)
  ) {
    return "error";
  }
  if (
    /^\s*(?:warning(?:\[[^\]]+\])?:|WARN\b|deprecated\b)/i.test(trimmed) ||
    /\b\d+\s+warnings?\b/i.test(trimmed)
  ) {
    return "warn";
  }
  if (
    /^\s*(?:[\u2713\u2714]|PASS\b|PASSED\b|OK\b|Finished\b|Done\b)/i.test(trimmed) ||
    /\.\.\.\s+ok\s*$/i.test(trimmed) ||
    /\b(?:test result:\s*ok|0 failed|\d+\s+passed|lint:design passed|0 violations)\b/i.test(
      trimmed,
    )
  ) {
    return "success";
  }
  if (
    /^\s*(?:\$\s|Compiling\b|Running\b|Checking\b|Building\b|Test Files\b|Tests\b|Duration\b|---\s*\[\d+\])/i.test(
      trimmed,
    )
  ) {
    return "info";
  }
  return "normal";
}

function gitStatusBadgeMeta(code: string): { label: string; className: string } {
  const clean = code.trim();
  if (clean === "??") {
    return { label: "??", className: "bg-pill-edit-bg text-pill-edit-fg" };
  }
  if (clean.includes("D")) {
    return { label: clean, className: "bg-danger-soft text-diff-del-fg" };
  }
  if (clean.includes("A")) {
    return { label: clean, className: "bg-brand-soft text-diff-add-fg" };
  }
  if (clean.includes("R")) {
    return { label: clean, className: "bg-info-soft text-info" };
  }
  if (clean.includes("M")) {
    return { label: clean, className: "bg-warn-soft text-warn" };
  }
  return { label: clean || "·", className: "bg-active text-muted-ink" };
}

export const ToolOutputView = React.memo(function ToolOutputView({
  output,
  toolName,
  diffLines,
  additions,
  deletions,
  maxHeightClass = "max-h-[240px]",
  compact = false,
  className,
}: ToolOutputViewProps) {
  const oversized = React.useMemo(() => exceedsHighlightBudget(output), [output]);
  const parsedFromOutput = React.useMemo(
    () => (oversized || diffLines?.length ? null : parseDiffLinesFromText(output)),
    [diffLines, output, oversized],
  );

  const effectiveDiffLines =
    diffLines && diffLines.length > 0
      ? diffLines
      : parsedFromOutput?.lines ?? null;

  const outputKind = React.useMemo(() => {
    if (effectiveDiffLines && effectiveDiffLines.length > 0) return "diff";
    return oversized ? "plain" : classifyStructuredOutput(output, toolName);
  }, [effectiveDiffLines, output, oversized, toolName]);

  const rawLines = React.useMemo(
    () => outputKind === "plain" || outputKind === "diff"
      ? []
      : output.replace(/\r\n?/g, "\n").split("\n"),
    [output, outputKind],
  );

  const effectiveAdditions = additions ?? parsedFromOutput?.additions;
  const effectiveDeletions = deletions ?? parsedFromOutput?.deletions;

  if (outputKind === "diff" && effectiveDiffLines && effectiveDiffLines.length > 0) {
    const showMiniStatBar =
      (effectiveAdditions !== undefined && effectiveAdditions > 0) ||
      (effectiveDeletions !== undefined && effectiveDeletions > 0);
    return (
      <div
        data-slot="tool-output-view"
        data-output-kind="diff"
        className={cn("overflow-auto", maxHeightClass, className)}
      >
        {showMiniStatBar ? (
          <div className="flex items-center justify-between gap-2 border-b border-hairline-soft bg-pane/65 px-3 py-1 font-mono text-[11px] tabular-nums">
            <span className="font-sans text-[10.5px] font-medium text-muted-ink">
              Diff preview
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium">
              {effectiveAdditions ? (
                <span className="text-diff-add-fg">+{effectiveAdditions}</span>
              ) : null}
              {effectiveDeletions ? (
                <span className="text-diff-del-fg">−{effectiveDeletions}</span>
              ) : null}
            </span>
          </div>
        ) : null}
        <DiffCodeView
          lines={effectiveDiffLines}
          showFileHeaders="multi"
          compact={compact}
          dataSlot="tool-output-diff"
        />
      </div>
    );
  }

  if (outputKind === "diffstat") {
    return (
      <div
        data-slot="tool-output-view"
        data-output-kind="diffstat"
        className={cn(
          "overflow-auto px-3 py-2 font-mono text-xs leading-[1.6] tabular-nums",
          maxHeightClass,
          className,
        )}
      >
        <div className="w-max min-w-full">
        {rawLines.map((line, idx) => {
          const statMatch = /^(\s*)(\S.+?)(\s*\|\s*)(\d+\s+)([+-]+)\s*$/.exec(line);
          if (statMatch) {
            const [, , filePath, sep, count, bar] = statMatch;
            const plusRun = (bar ?? "").replace(/[^+]/g, "");
            const minusRun = (bar ?? "").replace(/[^-]/g, "");
            return (
              <div
                key={idx}
                className="flex min-w-max items-center gap-1.5 py-px whitespace-pre"
              >
                <TechFileBadge path={filePath!.trim()} className="size-3.5" />
                <span className={cn("font-medium", getFileColorClass(filePath!.trim()))}>
                  {filePath!.trim()}
                </span>
                <span className="text-faint">{sep}</span>
                <span className="text-muted-ink">{count}</span>
                {plusRun ? (
                  <span className="font-semibold text-diff-add-fg">{plusRun}</span>
                ) : null}
                {minusRun ? (
                  <span className="font-semibold text-diff-del-fg">{minusRun}</span>
                ) : null}
              </div>
            );
          }
          if (/\d+\s+files?\s+changed\b/.test(line)) {
            const parts = line.split(/(\d+\s+insertions?\(\+\)|\d+\s+deletions?\(-\))/g);
            return (
              <div
                key={idx}
                className="mt-1 border-t border-hairline-soft pt-1 text-[11.5px] text-muted-ink whitespace-pre"
              >
                {parts.map((part, pIdx) => {
                  if (/insertions?\(\+\)/.test(part)) {
                    return (
                      <span key={pIdx} className="font-medium text-diff-add-fg">
                        {part}
                      </span>
                    );
                  }
                  if (/deletions?\(-\)/.test(part)) {
                    return (
                      <span key={pIdx} className="font-medium text-diff-del-fg">
                        {part}
                      </span>
                    );
                  }
                  return <React.Fragment key={pIdx}>{part}</React.Fragment>;
                })}
              </div>
            );
          }
          return (
            <div key={idx} className="whitespace-pre text-body">
              {line}
            </div>
          );
        })}
        </div>
      </div>
    );
  }

  if (outputKind === "git-status") {
    return (
      <div
        data-slot="tool-output-view"
        data-output-kind="git-status"
        className={cn(
          "overflow-auto px-3 py-2 font-mono text-xs leading-[1.55]",
          maxHeightClass,
          className,
        )}
      >
        <div className="flex w-max min-w-full flex-col gap-0.5">
        {rawLines
          .filter((l) => l.trim().length > 0)
          .map((line, idx) => {
            const match = /^([ MADRCU?!]{2}|[MADRCU?!])\s+(.+)$/.exec(line);
            if (!match) {
              return (
                <div key={idx} className="whitespace-pre text-body">
                  {line}
                </div>
              );
            }
            const [, code, pathStr] = match;
            const badge = gitStatusBadgeMeta(code ?? "");
            const cleanPath = (pathStr ?? "").trim();
            return (
              <div key={idx} className="flex items-center gap-2 py-px">
                <span
                  className={cn(
                    "inline-flex min-w-[22px] justify-center rounded px-1 py-px text-[10px] font-semibold",
                    badge.className,
                  )}
                >
                  {badge.label}
                </span>
                <TechFileBadge path={cleanPath} className="size-3.5" />
                <span className={cn("whitespace-pre", getFileColorClass(cleanPath))}>
                  {cleanPath}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (outputKind === "grep") {
    return (
      <div
        data-slot="tool-output-view"
        data-output-kind="grep"
        className={cn(
          "overflow-auto px-3 py-2 font-mono text-xs leading-[1.58] tabular-nums",
          maxHeightClass,
          className,
        )}
      >
        <div className="w-max min-w-full">
        {rawLines.map((line, idx) => {
          const match = /^((?:[A-Za-z]:[\\/])?[^\s:]+\.[a-z0-9]{1,8}):(\d+)(?::(\d+))?:(.*)$/.exec(
            line.trim(),
          );
          if (!match) {
            return (
              <div key={idx} className="whitespace-pre text-muted-ink">
                {line || " "}
              </div>
            );
          }
          const [, file, ln, col, rest] = match;
          return (
            <div key={idx} className="flex min-w-max items-baseline gap-1 py-px whitespace-pre">
              <span className={cn("font-medium", getFileColorClass(file!))}>
                {file}
              </span>
              <span className="text-faint">:</span>
              <span className="text-code-num">{ln}</span>
              {col ? (
                <>
                  <span className="text-faint">:</span>
                  <span className="text-faint">{col}</span>
                </>
              ) : null}
              <span className="mr-1.5 text-faint">:</span>
              <span>
                {tokenizeCodeLine(rest ?? "").map((tok, tIdx) => (
                  <span key={tIdx} className={tok.className}>
                    {tok.text}
                  </span>
                ))}
              </span>
            </div>
          );
        })}
        </div>
      </div>
    );
  }

  if (outputKind === "json" || outputKind === "code") {
    return (
      <pre
        data-slot="tool-output-view"
        data-output-kind={outputKind}
        className={cn(
          "m-0 overflow-auto px-3.5 py-2 font-mono text-xs leading-[1.55] whitespace-pre tabular-nums",
          maxHeightClass,
          className,
        )}
      >
        <code>
          {rawLines.map((line, idx) => (
            <span key={idx} className="block">
              {tokenizeCodeLine(line).map((tok, tIdx) => (
                <span key={tIdx} className={tok.className}>
                  {tok.text}
                </span>
              ))}
            </span>
          ))}
        </code>
      </pre>
    );
  }

  if (outputKind === "terminal") {
    return (
      <div
        data-slot="tool-output-view"
        data-output-kind="terminal"
        className={cn(
          "overflow-auto py-2 font-mono text-xs leading-[1.55] tabular-nums",
          maxHeightClass,
          className,
        )}
      >
        <div className="w-max min-w-full">
        {rawLines.map((line, idx) => {
          const tone = classifyTerminalLine(line);
          return (
            <div
              key={idx}
              data-log-tone={tone}
              className={cn(
                "border-l-2 px-3 py-px whitespace-pre",
                tone === "error" &&
                  "border-l-diff-del-rail bg-diff-del/55 text-diff-del-fg",
                tone === "warn" &&
                  "border-l-warn bg-warn-soft/40 text-warn",
                tone === "success" &&
                  "border-l-diff-add-rail bg-diff-add/45 text-diff-add-fg",
                tone === "info" && "border-l-transparent text-info",
                tone === "normal" && "border-l-transparent text-body",
              )}
            >
              {line || " "}
            </div>
          );
        })}
        </div>
      </div>
    );
  }

  return (
    <pre
      data-slot="tool-output-view"
      data-output-kind="plain"
      className={cn(
        "m-0 overflow-auto px-3.5 pt-2 pb-3 font-mono text-xs leading-[1.55] whitespace-pre text-body tabular-nums",
        maxHeightClass,
        className,
      )}
    >
      {output}
    </pre>
  );
});
