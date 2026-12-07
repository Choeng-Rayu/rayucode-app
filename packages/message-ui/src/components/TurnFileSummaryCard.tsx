import * as React from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FileDiff,
  Loader2,
  Redo2,
  RotateCcw,
} from "lucide-react";

import { useMessageHost } from "../adapter/MessageHostContext";
import { basenameOf, cn } from "../helpers/cn";
import { tokenizeCodeLine } from "../helpers/file-icon-theme";
import { TechFileBadge } from "../helpers/TechFileBadge";
import { UiButton, UiTooltip } from "../primitives";
import type {
  MessageFileChangeActionKind,
  MessageFileChangeActionResult,
  MessageFileChangeEntry,
  MessageFileChangeHunk,
  MessageFileChangeKind,
  MessageFileChangesSnapshot,
} from "../types";
import {
  FileReviewConflictDialog,
  type ConflictDialogState,
} from "./FileReviewConflictDialog";

const MAX_INLINE_PREVIEW_LINES = 40;
const DEFAULT_VISIBLE_FILES = 3;

export interface TurnFileSummaryCardProps {
  snapshot: MessageFileChangesSnapshot;
  sessionId?: string;
  isLive?: boolean;
  defaultExpanded?: boolean;
  onSnapshotUpdated?: (snapshot: MessageFileChangesSnapshot) => void;
  className?: string;
}

interface ParsedHunkRow {
  key: string;
  kind: "hunk" | "add" | "del" | "ctx";
  lineNumber: number | null;
  mark: string;
  text: string;
}

function relativeDirOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx > 0 ? normalized.slice(0, idx) : "";
}

export function firstChangedLineOf(entry: MessageFileChangeEntry): number {
  const hunk = entry.previewHunks[0];
  if (!hunk) return 1;
  let oldLine = Math.max(1, hunk.oldStart || 1);
  let newLine = Math.max(1, hunk.newStart || 1);
  for (const raw of hunk.lines) {
    if (raw.startsWith("+")) return newLine;
    if (raw.startsWith("-")) return oldLine;
    oldLine += 1;
    newLine += 1;
  }
  return Math.max(1, hunk.newStart || hunk.oldStart || 1);
}

function buildPreviewLines(
  hunks: MessageFileChangeHunk[],
  maxLines = MAX_INLINE_PREVIEW_LINES,
): { lines: ParsedHunkRow[]; capped: boolean; firstChangedLine: number } {
  const all: ParsedHunkRow[] = [];
  let firstChangedLine = 1;
  let foundChangedLine = false;

  for (let hIdx = 0; hIdx < hunks.length; hIdx += 1) {
    const hunk = hunks[hIdx]!;
    if (hunk.header) {
      all.push({
        key: `hunk-${hIdx}`,
        kind: "hunk",
        lineNumber: null,
        mark: "",
        text: hunk.header,
      });
    }

    let oldLine = Math.max(1, hunk.oldStart || 1);
    let newLine = Math.max(1, hunk.newStart || 1);

    for (let lIdx = 0; lIdx < hunk.lines.length; lIdx += 1) {
      const raw = hunk.lines[lIdx] ?? "";
      if (raw.startsWith("+")) {
        const ln = newLine;
        newLine += 1;
        if (!foundChangedLine) {
          firstChangedLine = ln;
          foundChangedLine = true;
        }
        all.push({
          key: `h-${hIdx}-l-${lIdx}`,
          kind: "add",
          lineNumber: ln,
          mark: "+",
          text: raw.slice(1),
        });
      } else if (raw.startsWith("-")) {
        const ln = oldLine;
        oldLine += 1;
        if (!foundChangedLine) {
          firstChangedLine = ln;
          foundChangedLine = true;
        }
        all.push({
          key: `h-${hIdx}-l-${lIdx}`,
          kind: "del",
          lineNumber: ln,
          mark: "−",
          text: raw.slice(1),
        });
      } else {
        const ln = newLine;
        oldLine += 1;
        newLine += 1;
        all.push({
          key: `h-${hIdx}-l-${lIdx}`,
          kind: "ctx",
          lineNumber: ln,
          mark: " ",
          text: raw.startsWith(" ") ? raw.slice(1) : raw,
        });
      }
    }
  }

  if (all.length > maxLines) {
    return {
      lines: all.slice(0, maxLines),
      capped: true,
      firstChangedLine,
    };
  }
  return { lines: all, capped: false, firstChangedLine };
}

function kindBadgeSpec(
  kind: MessageFileChangeKind,
  isDesktop: boolean,
): { label: string; className: string } | null {
  switch (kind) {
    case "created":
      return {
        label: isDesktop ? "new" : "New",
        className: "border-brand/30 bg-brand-soft text-brand-text",
      };
    case "deleted":
      return {
        label: isDesktop ? "deleted" : "Del",
        className: "border-danger/30 bg-danger-soft text-danger",
      };
    case "renamed":
      return {
        label: isDesktop ? "moved" : "Ren",
        className: "border-info/30 bg-info-soft text-info",
      };
    default:
      return null;
  }
}

export function TurnFileSummaryCard(props: TurnFileSummaryCardProps) {
  const sessionKey = props.snapshot.sessionId || props.sessionId || "default";
  return <TurnFileSummaryCardInner key={sessionKey} {...props} />;
}

function TurnFileSummaryCardInner({
  snapshot,
  sessionId,
  isLive = false,
  defaultExpanded,
  onSnapshotUpdated,
  className,
}: TurnFileSummaryCardProps) {
  const host = useMessageHost();
  const cardBodyId = React.useId();
  const isDesktop = host.capabilities?.testIdProfile === "desktop";
  const resolvedSessionId = snapshot.sessionId || sessionId || "";
  const canReview =
    !isLive && Boolean(host.fileReview?.canReview?.(resolvedSessionId || undefined) ?? host.fileReview);

  const [expandedRows, setExpandedRows] = React.useState<
    Record<string, boolean>
  >({});
  const [loadedHunksByPath, setLoadedHunksByPath] = React.useState<
    Record<string, MessageFileChangeHunk[]>
  >({});
  const [loadingDiffPath, setLoadingDiffPath] = React.useState<string | null>(
    null,
  );
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [conflictPrompt, setConflictPrompt] =
    React.useState<ConflictDialogState | null>(null);
  const [expandedResolvedKey, setExpandedResolvedKey] = React.useState<
    string | null
  >(null);
  const [showAllFiles, setShowAllFiles] = React.useState(false);

  const files = snapshot.files;
  const orderedFiles = React.useMemo(
    () =>
      files
        .map((entry, idx) => ({ entry, idx }))
        .sort((a, b) => {
          const turnDiff =
            (b.entry.changedInLatestTurn ? 1 : 0) -
            (a.entry.changedInLatestTurn ? 1 : 0);
          if (turnDiff !== 0) return turnDiff;
          const timeDiff =
            (b.entry.updatedAtMs ?? 0) - (a.entry.updatedAtMs ?? 0);
          if (timeDiff !== 0) return timeDiff;
          return a.idx - b.idx;
        })
        .map(({ entry }) => entry),
    [files],
  );

  const hasMoreFiles = orderedFiles.length > DEFAULT_VISIBLE_FILES;
  const visibleFiles =
    hasMoreFiles && !showAllFiles
      ? orderedFiles.slice(0, DEFAULT_VISIBLE_FILES)
      : orderedFiles;
  const hiddenFileCount = Math.max(
    0,
    orderedFiles.length - DEFAULT_VISIBLE_FILES,
  );

  const pendingFiles = React.useMemo(
    () => files.filter((f) => f.status === "pending"),
    [files],
  );
  const keptFiles = React.useMemo(
    () => files.filter((f) => f.status === "kept"),
    [files],
  );
  const undoneFiles = React.useMemo(
    () => files.filter((f) => f.status === "undone"),
    [files],
  );

  const isFullyResolved = files.length > 0 && pendingFiles.length === 0;
  const hasUndoablePending = pendingFiles.some((f) => f.undoable);
  const hasRedoable = undoneFiles.some((f) => f.canRedo);
  const keptAdditions = React.useMemo(
    () => keptFiles.reduce((acc, f) => acc + f.additions, 0),
    [keptFiles],
  );
  const keptDeletions = React.useMemo(
    () => keptFiles.reduce((acc, f) => acc + f.deletions, 0),
    [keptFiles],
  );
  const displayAdditions = isFullyResolved
    ? keptAdditions
    : snapshot.totalAdditions;
  const displayDeletions = isFullyResolved
    ? keptDeletions
    : snapshot.totalDeletions;
  const latestTurnCount = React.useMemo(
    () => files.filter((f) => f.changedInLatestTurn).length,
    [files],
  );
  const showTurnBadge = latestTurnCount > 0 && latestTurnCount < files.length;

  const resolvedReceiptKey = `${resolvedSessionId}:${isFullyResolved ? "resolved" : "pending"}`;
  const receiptExpanded =
    isFullyResolved && expandedResolvedKey === resolvedReceiptKey;
  const setReceiptExpanded = (
    next: boolean | ((prev: boolean) => boolean),
  ) => {
    const resolvedNext =
      typeof next === "function" ? next(receiptExpanded) : next;
    setExpandedResolvedKey(resolvedNext ? resolvedReceiptKey : null);
  };

  const [prevIsLive, setPrevIsLive] = React.useState(isLive);
  const [prevFullyResolved, setPrevFullyResolved] =
    React.useState(isFullyResolved);
  const [userCardExpanded, setUserCardExpanded] = React.useState<
    boolean | null
  >(null);

  if (prevIsLive !== isLive) {
    setPrevIsLive(isLive);
    setUserCardExpanded(null);
    if (isLive) {
      setExpandedResolvedKey(null);
    }
  }
  if (prevFullyResolved !== isFullyResolved) {
    setPrevFullyResolved(isFullyResolved);
    if (!isFullyResolved) {
      setUserCardExpanded(null);
    }
  }

  const isCardExpanded = userCardExpanded ?? defaultExpanded ?? !isLive;
  const isBodyVisible = isFullyResolved ? true : isCardExpanded;

  const handleToggleCard = () => {
    if (isFullyResolved) {
      setReceiptExpanded(false);
    } else {
      setUserCardExpanded(!isCardExpanded);
    }
  };

  if (files.length === 0) {
    return null;
  }

  const applyResult = (
    res: MessageFileChangeActionResult,
    conflictAction: MessageFileChangeActionKind,
    targetPath?: string,
  ): void => {
    if (res.snapshot) {
      onSnapshotUpdated?.(res.snapshot);
    }

    const conflicts = res.conflicts ?? [];
    if (conflicts.length > 0) {
      setConflictPrompt({
        action: conflictAction,
        path: targetPath,
        conflicts,
        message: res.message,
      });
      return;
    }

    if (res.conflict) {
      const fallbackPath = targetPath ?? files[0]?.path ?? "";
      const fallbackDisplay =
        files.find((f) => f.path === fallbackPath)?.displayPath ?? fallbackPath;
      setConflictPrompt({
        action: conflictAction,
        path: targetPath,
        conflicts: [
          {
            path: fallbackPath,
            displayPath: fallbackDisplay,
            reason:
              res.message ??
              "File has manual edits made after the AI snapshot.",
          },
        ],
        message: res.message,
      });
      return;
    }

    if (!res.ok) {
      const msg = res.message || "Unable to apply file change action.";
      setActionError(msg);
      host.onNotify?.(msg, "error");
      return;
    }

    setConflictPrompt(null);
    setActionError(null);
    if (res.message) {
      host.onNotify?.(res.message, "info");
    }
  };

  const runAction = async (
    action: MessageFileChangeActionKind,
    opts?: { path?: string; force?: boolean },
  ) => {
    if (!host.fileReview || !canReview || busyKey !== null) return;
    const key = opts?.path ?? "all";
    setBusyKey(key);
    try {
      const res = await host.fileReview.runAction(
        resolvedSessionId,
        action,
        opts,
      );
      applyResult(res, action, opts?.path);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Failed to apply file change action.";
      setActionError(msg);
      host.onNotify?.(msg, "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleRow = (entry: MessageFileChangeEntry) => {
    const rowKey = `${resolvedSessionId}:${entry.path}`;
    const nextOpen = !expandedRows[rowKey];
    setExpandedRows((prev) => ({ ...prev, [rowKey]: nextOpen }));

    const cacheKey = `${resolvedSessionId}:${entry.path}:${entry.updatedAtMs}`;
    if (
      nextOpen &&
      entry.previewHunks.length === 0 &&
      !entry.isBinary &&
      entry.undoable &&
      !loadedHunksByPath[cacheKey] &&
      host.fileReview?.loadFileDiff
    ) {
      setLoadingDiffPath(entry.path);
      void host.fileReview
        .loadFileDiff(resolvedSessionId, entry.path)
        .then((payload) => {
          if (payload?.hunks) {
            setLoadedHunksByPath((prev) => ({
              ...prev,
              [cacheKey]: payload.hunks,
            }));
          }
        })
        .catch(() => {
          // non-fatal
        })
        .finally(() => {
          setLoadingDiffPath((cur) => (cur === entry.path ? null : cur));
        });
    }
  };

  const openEntryFileOrDiff = (entry: MessageFileChangeEntry) => {
    const targetPath = entry.path || entry.displayPath;
    if (isDesktop) {
      host.onOpenDiff?.({
        path: targetPath,
        sessionId: resolvedSessionId,
      });
      return;
    }
    if (entry.kind === "deleted" && entry.status !== "undone") {
      host.onOpenDiff?.({
        path: targetPath,
        sessionId: resolvedSessionId,
        external: true,
      });
      return;
    }
    host.onOpenFile({
      path: targetPath,
      line: firstChangedLineOf(entry),
      kind: "code",
      sessionId: resolvedSessionId,
    });
  };

  const openDiffExternal = (entry: MessageFileChangeEntry, line?: number) => {
    host.onOpenDiff?.({
      path: entry.path || entry.displayPath,
      line: line ?? firstChangedLineOf(entry),
      sessionId: resolvedSessionId,
      external: true,
    });
  };

  const conflictDialog = (
    <FileReviewConflictDialog
      conflictPrompt={conflictPrompt}
      busy={busyKey !== null}
      onClose={() => setConflictPrompt(null)}
      onOpenDiff={(target) => {
        host.onOpenDiff?.({
          path: target,
          sessionId: resolvedSessionId,
          external: !isDesktop,
        });
        if (isDesktop) {
          setConflictPrompt(null);
        }
      }}
      onForceRestore={() => {
        if (!conflictPrompt) return;
        const pending = conflictPrompt;
        setConflictPrompt(null);
        return runAction(pending.action, { path: pending.path, force: true });
      }}
    />
  );

  // Resolved 1-line compact receipt
  if (isFullyResolved && !receiptExpanded) {
    const isAllKept = keptFiles.length > 0 && undoneFiles.length === 0;
    const isAllUndone = undoneFiles.length > 0 && keptFiles.length === 0;
    const keptCount = keptFiles.length;
    const undoneCount = undoneFiles.length;
    const receiptText = isAllKept
      ? `Kept ${keptCount} ${keptCount === 1 ? "file" : "files"}`
      : isAllUndone
        ? `Undid ${undoneCount} ${undoneCount === 1 ? "file" : "files"}`
        : `Kept ${keptCount}, undid ${undoneCount} files`;

    return (
      <>
        <div
          data-slot="turn-file-summary-receipt"
          data-testid="turn-file-summary-receipt"
          data-expanded="false"
          data-live={isLive ? "true" : "false"}
          className={cn(
            "rayu-card-bevel flex flex-wrap items-center gap-2 rounded-xl border border-premium bg-pane px-3.5 py-2 text-xs",
            className,
          )}
        >
          {isAllUndone ? (
            <RotateCcw
              className="size-3.5 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
          ) : (
            <Check
              className="size-3.5 shrink-0 text-brand-text"
              aria-hidden="true"
            />
          )}
          <span className="font-medium text-ink">{receiptText}</span>
          {!isAllUndone && (keptAdditions > 0 || keptDeletions > 0) && (
            <span className="font-mono text-[11px] tabular-nums">
              <span className="text-brand-text">(+{keptAdditions}</span>{" "}
              <span className="text-danger">−{keptDeletions})</span>
            </span>
          )}
          <span className="flex-1" />
          {hasRedoable && (
            <UiButton
              type="button"
              variant="ghost"
              size="xs"
              disabled={!canReview || busyKey !== null}
              data-testid={
                isDesktop ? "receipt-redo-all-btn" : "file-summary-redo-all-btn"
              }
              onClick={() => void runAction("redo_all")}
            >
              <Redo2 className="size-3" aria-hidden="true" />
              <span>Redo all</span>
            </UiButton>
          )}
          <UiButton
            type="button"
            variant="ghost"
            size="xs"
            data-testid={
              isDesktop
                ? "receipt-expand-btn"
                : "file-summary-receipt-expand-btn"
            }
            onClick={() => setReceiptExpanded(true)}
          >
            <span>Expand</span>
          </UiButton>
          {actionError && (
            <div
              data-testid="file-summary-error"
              role="alert"
              className="flex w-full items-center justify-between gap-2 border-t border-danger/20 pt-1.5 text-[11.5px] text-danger"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="cursor-pointer font-medium text-muted-ink hover:text-ink"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
        {conflictDialog}
      </>
    );
  }

  const fileCountLabel = `${files.length} ${files.length === 1 ? "file" : "files"} changed`;
  const isBusy = busyKey !== null;

  return (
    <>
      <section
        data-slot="turn-file-summary-card"
        data-testid="turn-file-summary-card"
        data-expanded={isBodyVisible ? "true" : "false"}
        data-live={isLive ? "true" : "false"}
        aria-label="Turn file changes summary"
        className={cn(
          "@container/file-summary rayu-card-bevel overflow-hidden rounded-xl border border-premium bg-pane",
          className,
        )}
      >
        <header
          className={cn(
            "flex flex-wrap items-center gap-2 px-2.5 py-2 text-xs",
            (isBodyVisible || Boolean(actionError)) && "border-b border-hairline",
          )}
        >
          <button
            type="button"
            data-testid="file-summary-card-toggle"
            aria-expanded={isBodyVisible}
            aria-controls={cardBodyId}
            title={isBodyVisible ? "Collapse file changes" : "Expand file changes"}
            onClick={handleToggleCard}
            className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-2 rounded-lg px-1 py-0.5 text-left transition-colors hover:bg-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn(
                "size-3.5 shrink-0 text-muted-ink transition-transform duration-150",
                isBodyVisible && "rotate-90 text-ink",
              )}
              aria-hidden="true"
            />
            <FileDiff
              className="size-3.5 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
            <span
              data-testid={isDesktop ? "summary-file-count" : "file-summary-count"}
              className="font-medium text-ink"
            >
              {fileCountLabel}
            </span>
            {isLive && (
              <span className="inline-flex items-center gap-1.5 text-muted-ink">
                <span
                  className="size-1.5 shrink-0 animate-pulse rounded-full bg-brand"
                  aria-hidden="true"
                />
                <span>Live session changes</span>
              </span>
            )}
            {showTurnBadge && (
              <span
                data-testid={
                  isDesktop
                    ? "summary-turn-scoped-badge"
                    : "file-summary-turn-count"
                }
                className="rounded-full border border-hairline bg-raised px-2 py-0.5 text-[11px] text-muted-ink tabular-nums"
              >
                {latestTurnCount} in this turn
              </span>
            )}
            <span
              data-testid={
                isDesktop ? "summary-diff-totals" : "file-summary-stats"
              }
              className="font-mono text-[11.5px] font-medium tabular-nums"
            >
              <span className="text-brand-text">+{displayAdditions}</span>{" "}
              <span className="text-danger">−{displayDeletions}</span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isFullyResolved ? (
              <>
                <UiButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={!canReview || isBusy || !hasUndoablePending}
                  data-testid={
                    isDesktop
                      ? "summary-undo-all-btn"
                      : "file-summary-undo-all-btn"
                  }
                  onClick={() => void runAction("undo_all")}
                >
                  <span>Undo all</span>
                </UiButton>
                <UiButton
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={!canReview || isBusy || pendingFiles.length === 0}
                  data-testid={
                    isDesktop
                      ? "summary-keep-all-btn"
                      : "file-summary-keep-all-btn"
                  }
                  onClick={() => void runAction("keep_all")}
                >
                  <span>Keep all</span>
                </UiButton>
              </>
            ) : (
              <>
                {hasRedoable && (
                  <UiButton
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={!canReview || isBusy}
                    data-testid={
                      isDesktop
                        ? "summary-redo-all-btn"
                        : "file-summary-redo-all-btn"
                    }
                    onClick={() => void runAction("redo_all")}
                  >
                    <Redo2 className="size-3" aria-hidden="true" />
                    <span>Redo all</span>
                  </UiButton>
                )}
                <UiButton
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-testid={
                    isDesktop
                      ? "summary-collapse-btn"
                      : "file-summary-receipt-collapse-btn"
                  }
                  aria-label="Collapse resolved file changes summary"
                  onClick={() => setReceiptExpanded(false)}
                >
                  <ChevronUp className="size-3" aria-hidden="true" />
                  <span>Collapse</span>
                </UiButton>
              </>
            )}
          </div>
        </header>

        {actionError && (
          <div
            data-testid="file-summary-error"
            className="flex items-center justify-between gap-2 border-b border-danger/30 bg-danger-soft px-3 py-1.5 text-[11px] text-danger"
          >
            <span className="min-w-0 truncate">{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="shrink-0 cursor-pointer font-medium hover:underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {isBodyVisible && (
          <div id={cardBodyId} data-slot="turn-file-summary-body">
            <div role="list" className="divide-y divide-hairline-soft">
          {visibleFiles.map((entry) => {
            const rowKey = `${resolvedSessionId}:${entry.path}`;
            const isExpanded = Boolean(expandedRows[rowKey]);
            const baseName = basenameOf(entry.displayPath);
            const relDir = relativeDirOf(entry.displayPath);
            const kindBadge = kindBadgeSpec(entry.kind, isDesktop);
            const cacheKey = `${resolvedSessionId}:${entry.path}:${entry.updatedAtMs}`;
            const effectiveHunks =
              entry.previewHunks.length > 0
                ? entry.previewHunks
                : (loadedHunksByPath[cacheKey] ?? []);
            const { lines, capped, firstChangedLine } =
              buildPreviewLines(effectiveHunks);
            const isLoadingRowDiff = loadingDiffPath === entry.path;
            const isRowBusy = busyKey === "all" || busyKey === entry.path;

            return (
              <div
                key={entry.path}
                role="listitem"
                data-testid={`file-summary-row-${entry.displayPath}`}
                data-status={entry.status}
                className="flex flex-col"
              >
                <div className="flex flex-col gap-1.5 px-2.5 py-2 text-xs transition-colors hover:bg-hover/60 @min-[480px]/file-summary:flex-row @min-[480px]/file-summary:items-center @min-[480px]/file-summary:gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      aria-label={`Toggle diff preview for ${entry.displayPath}`}
                      data-testid={
                        isDesktop
                          ? `file-row-toggle-${entry.displayPath}`
                          : `file-summary-toggle-${entry.displayPath}`
                      }
                      onClick={() => handleToggleRow(entry)}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-xs text-muted-ink transition-colors hover:bg-active hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ChevronRight
                        className={cn(
                          "size-3.5 transition-transform duration-150",
                          isExpanded && "rotate-90 text-ink",
                        )}
                        aria-hidden="true"
                      />
                    </button>

                    <button
                      type="button"
                      data-testid={
                        isDesktop
                          ? `file-row-open-${entry.displayPath}`
                          : `file-summary-open-file-${entry.displayPath}`
                      }
                      onClick={() => openEntryFileOrDiff(entry)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-mono text-xs text-ink transition-colors hover:text-brand-text focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <TechFileBadge path={entry.displayPath} />
                      {isDesktop ? (
                        <span
                          className={cn(
                            "truncate",
                            entry.status === "undone" &&
                              "text-muted-ink line-through",
                          )}
                        >
                          {entry.displayPath}
                        </span>
                      ) : (
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            className={cn(
                              "truncate font-medium",
                              entry.status === "undone" &&
                                "text-muted-ink line-through",
                            )}
                          >
                            {baseName}
                          </span>
                          {relDir && (
                            <span className="hidden truncate text-[11px] text-muted-ink @min-[360px]/file-summary:inline">
                              {relDir}
                            </span>
                          )}
                        </span>
                      )}
                    </button>

                    {kindBadge && (
                      <span
                        data-testid={`file-kind-pill-${entry.displayPath}`}
                        className={cn(
                          "shrink-0 rounded-full border px-1.5 py-px font-mono text-[10px] font-medium",
                          kindBadge.className,
                        )}
                      >
                        {kindBadge.label}
                      </span>
                    )}

                    {entry.status === "kept" && (
                      <span
                        data-testid={
                          isDesktop
                            ? `file-status-badge-${entry.displayPath}`
                            : `file-summary-status-${entry.displayPath}`
                        }
                        className="shrink-0 rounded-full bg-brand-soft px-1.5 py-px text-[10px] font-medium text-brand-text"
                      >
                        Kept
                      </span>
                    )}
                    {entry.status === "undone" && (
                      <span
                        data-testid={
                          isDesktop
                            ? `file-status-badge-${entry.displayPath}`
                            : `file-summary-status-${entry.displayPath}`
                        }
                        className="shrink-0 rounded-full bg-warn-soft px-1.5 py-px text-[10px] font-medium text-warn"
                      >
                        Undone
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pl-6 @min-[480px]/file-summary:justify-end @min-[480px]/file-summary:pl-0">
                    <span className="shrink-0 font-mono text-[11px] tabular-nums">
                      {entry.isBinary ? (
                        <span className="text-muted-ink">binary</span>
                      ) : (
                        <>
                          {entry.additions > 0 && (
                            <span className="text-brand-text">
                              +{entry.additions}
                            </span>
                          )}
                          {entry.additions > 0 && entry.deletions > 0 && " "}
                          {entry.deletions > 0 && (
                            <span className="text-danger">
                              −{entry.deletions}
                            </span>
                          )}
                        </>
                      )}
                    </span>

                    <div className="flex items-center gap-1">
                      {host.capabilities?.fileSummaryRowDiffButton && (
                        <UiTooltip content="Open side-by-side diff in VS Code">
                          <UiButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid={`file-summary-diff-${entry.displayPath}`}
                            onClick={() => openDiffExternal(entry)}
                          >
                            <ExternalLink
                              className="size-3"
                              aria-hidden="true"
                            />
                            <span>Diff</span>
                          </UiButton>
                        </UiTooltip>
                      )}

                      {host.capabilities?.fileSummaryExternalVsCodeButton && (
                        <UiButton
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid={`file-vscode-btn-${entry.displayPath}`}
                          onClick={() =>
                            openDiffExternal(entry, firstChangedLine)
                          }
                        >
                          <span>VS Code</span>
                        </UiButton>
                      )}

                      {entry.status === "pending" && (
                        <>
                          <UiTooltip
                            content={
                              entry.undoable
                                ? "Restore pre-edit snapshot"
                                : "Exceeds 10 MiB snapshot limit — undo unavailable"
                            }
                          >
                            <UiButton
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={
                                !canReview || isRowBusy || !entry.undoable
                              }
                              data-testid={
                                isDesktop
                                  ? `file-undo-btn-${entry.displayPath}`
                                  : `file-summary-undo-${entry.displayPath}`
                              }
                              onClick={() =>
                                void runAction("undo", { path: entry.path })
                              }
                            >
                              <RotateCcw
                                className="size-3 text-danger"
                                aria-hidden="true"
                              />
                              <span>Undo</span>
                            </UiButton>
                          </UiTooltip>

                          <UiTooltip content="Keep edits in this file">
                            <UiButton
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={!canReview || isRowBusy}
                              data-testid={
                                isDesktop
                                  ? `file-keep-btn-${entry.displayPath}`
                                  : `file-summary-keep-${entry.displayPath}`
                              }
                              onClick={() =>
                                void runAction("keep", { path: entry.path })
                              }
                            >
                              <Check
                                className="size-3 text-brand-text"
                                aria-hidden="true"
                              />
                              <span>Keep</span>
                            </UiButton>
                          </UiTooltip>
                        </>
                      )}

                      {entry.status === "undone" && entry.canRedo && (
                        <UiTooltip content="Re-apply undone edits">
                          <UiButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={!canReview || isRowBusy}
                            data-testid={
                              isDesktop
                                ? `file-redo-btn-${entry.displayPath}`
                                : `file-summary-redo-${entry.displayPath}`
                            }
                            onClick={() =>
                              void runAction("redo", { path: entry.path })
                            }
                          >
                            <Redo2
                              className="size-3 text-brand-text"
                              aria-hidden="true"
                            />
                            <span>Redo</span>
                          </UiButton>
                        </UiTooltip>
                      )}
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    data-testid={
                      isDesktop
                        ? `file-diff-preview-${entry.displayPath}`
                        : `file-summary-inline-diff-${entry.displayPath}`
                    }
                    className="border-t border-hairline-soft bg-inset"
                  >
                    {!entry.undoable ? (
                      <div className="px-3 py-3 text-xs text-muted-ink">
                        Exceeds 10 MiB snapshot limit — inline diff and snapshot
                        undo are unavailable for this file.
                      </div>
                    ) : entry.isBinary ? (
                      <div className="px-3 py-3 text-xs text-muted-ink">
                        Binary file changed — open full diff view to inspect.
                      </div>
                    ) : isLoadingRowDiff ? (
                      <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-ink">
                        <Loader2
                          className="size-3.5 animate-spin"
                          aria-hidden="true"
                        />
                        <span>Loading diff preview...</span>
                      </div>
                    ) : lines.length === 0 ? (
                      <div className="px-3 py-3 text-xs text-muted-ink">
                        No inline diff hunks available. Open full diff to
                        inspect contents.
                      </div>
                    ) : (
                      <div className="max-h-[280px] overflow-auto p-1.5 font-mono text-xs leading-[1.55] tabular-nums">
                        {lines.map((row) => (
                          <div
                            key={row.key}
                            data-line-type={row.kind}
                            className={cn(
                              "flex min-w-max border-l-2 px-2 py-px",
                              row.kind === "hunk" &&
                                "border-l-transparent bg-pane/70 py-0.5 text-[11px] text-muted-ink",
                              row.kind === "add" &&
                                "border-l-diff-add-rail bg-diff-add",
                              row.kind === "del" &&
                                "border-l-diff-del-rail bg-diff-del",
                              row.kind === "ctx" && "border-l-transparent",
                            )}
                          >
                            <span className="w-9 shrink-0 pr-2 text-right text-faint select-none">
                              {row.lineNumber ?? ""}
                            </span>
                            <span
                              className={cn(
                                "w-4 shrink-0 text-center select-none",
                                row.kind === "add" && "text-brand-text",
                                row.kind === "del" && "text-danger",
                                row.kind === "ctx" && "text-muted-ink",
                              )}
                            >
                              {row.mark}
                            </span>
                            <span className="whitespace-pre">
                              {row.kind === "hunk" ? (
                                row.text
                              ) : (
                                tokenizeCodeLine(row.text).map((tok, tIdx) => (
                                  <span key={tIdx} className={tok.className}>
                                    {tok.text}
                                  </span>
                                ))
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft bg-pane/70 px-3 py-1.5 text-[11px]">
                      <span className="text-muted-ink">
                        {entry.previewTruncated || capped
                          ? "Preview truncated — open full diff to inspect all changes"
                          : entry.oldPath
                            ? `Renamed from ${entry.oldPath}`
                            : entry.displayPath}
                      </span>
                      <UiButton
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-testid={
                          isDesktop
                            ? `file-open-full-diff-${entry.displayPath}`
                            : `file-summary-inline-open-diff-${entry.displayPath}`
                        }
                        onClick={() =>
                          isDesktop
                            ? host.onOpenDiff?.({
                                path: entry.path || entry.displayPath,
                                sessionId: resolvedSessionId,
                              })
                            : openDiffExternal(entry)
                        }
                      >
                        <ExternalLink className="size-3" aria-hidden="true" />
                        <span>
                          {isDesktop ? "Open full diff" : "Open in VS Code Diff"}
                        </span>
                      </UiButton>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {hasMoreFiles && (
          <div className="border-t border-hairline-soft bg-pane/60">
            <button
              type="button"
              data-testid={
                showAllFiles
                  ? "file-summary-collapse-list-btn"
                  : "file-summary-expand-all-btn"
              }
              aria-expanded={showAllFiles}
              onClick={() => setShowAllFiles((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-muted-ink transition-colors hover:bg-hover/60 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {showAllFiles ? (
                <>
                  <ChevronUp
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>Show recent {DEFAULT_VISIBLE_FILES} files</span>
                </>
              ) : (
                <>
                  <ChevronDown
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    Expand all {orderedFiles.length} files (+{hiddenFileCount}{" "}
                    more)
                  </span>
                </>
              )}
              </button>
            </div>
          )}
          </div>
        )}
      </section>
      {conflictDialog}
    </>
  );
}
