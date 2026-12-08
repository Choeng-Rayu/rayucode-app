import * as React from "react";
import {
  Check,
  ChevronRight,
  ExternalLink,
  FileDiff,
  RotateCcw,
} from "lucide-react";

import {
  useMessageHost,
  useMessageSessionId,
} from "../adapter/MessageHostContext";
import { basenameOf, cn } from "../helpers/cn";
import { TechFileBadge } from "../helpers/TechFileBadge";
import { UiButton } from "../primitives";
import type {
  MessageDiffDecision,
  MessageInlineDiffCard,
} from "../types";
import {
  FileReviewConflictDialog,
  type ConflictDialogState,
} from "./FileReviewConflictDialog";

export interface InlineDiffCardProps {
  diff: MessageInlineDiffCard;
  sessionId?: string;
  isLive?: boolean;
  defaultExpanded?: boolean;
  ownerBadge?: string;
  initialDecision?: MessageDiffDecision;
  onAccept?: (diffId: string, file: string) => void;
  onReject?: (diffId: string, file: string) => void;
  onReset?: (diffId: string, file: string) => void;
  onOpenExternalDiff?: (file: string, line?: number) => void;
  className?: string;
}

export function InlineDiffCard({
  diff,
  sessionId,
  isLive = false,
  defaultExpanded,
  ownerBadge,
  initialDecision,
  onAccept,
  onReject,
  onReset,
  onOpenExternalDiff,
  className,
}: InlineDiffCardProps) {
  const host = useMessageHost();
  const bodyId = React.useId();
  const resolvedSessionId = useMessageSessionId(sessionId);
  const fileReview = host.fileReview;
  const allowLiveInlineReview =
    host.capabilities?.inlineDiffUsesLiveReview !== false;
  const entry = allowLiveInlineReview
    ? fileReview?.getEntryStatus?.(resolvedSessionId, diff.file)
    : undefined;
  const useLiveReview = Boolean(
    allowLiveInlineReview &&
      fileReview &&
      resolvedSessionId &&
      (fileReview.canReview ? fileReview.canReview(resolvedSessionId) : true),
  );
  const isDesktopProfile = host.capabilities?.testIdProfile === "desktop";

  const derivedInitial: MessageDiffDecision =
    initialDecision ??
    (diff.accepted ? "accepted" : diff.rejected ? "rejected" : "pending");

  const [localDecision, setLocalDecision] =
    React.useState<MessageDiffDecision>(derivedInitial);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const [conflictPrompt, setConflictPrompt] =
    React.useState<ConflictDialogState | null>(null);
  const [prevIsLive, setPrevIsLive] = React.useState(isLive);
  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  if (prevIsLive !== isLive) {
    setPrevIsLive(isLive);
    setUserExpanded(null);
  }
  const isExpanded = userExpanded ?? defaultExpanded ?? !isLive;

  const decision: MessageDiffDecision = entry
    ? entry.status === "kept"
      ? "accepted"
      : entry.status === "undone"
        ? "rejected"
        : "pending"
    : localDecision;

  const undoDisabled = entry ? !entry.undoable : false;
  const redoVisible = entry ? entry.canRedo : true;

  const firstCodeLine = React.useMemo(() => {
    const match = diff.lines.find(
      (line) =>
        line.kind !== "hunk" &&
        (line.newLine !== undefined ||
          line.oldLine !== undefined ||
          (line.lineNumber !== undefined && line.lineNumber !== null)),
    );
    return match?.newLine ?? match?.oldLine ?? match?.lineNumber ?? undefined;
  }, [diff.lines]);

  const effectiveOwnerBadge = ownerBadge ?? diff.ownerBadge;

  const runLiveReview = async (
    action: "keep" | "undo" | "redo",
    force = false,
  ) => {
    if (!fileReview || !resolvedSessionId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const targetPath = entry?.path ?? diff.file;
      const result = await fileReview.runAction(resolvedSessionId, action, {
        path: targetPath,
        force,
      });
      if (!result.ok) {
        const conflicts = result.conflicts ?? [];
        if (
          (conflicts.length > 0 || result.conflict) &&
          !force &&
          (action === "undo" || action === "redo")
        ) {
          setConflictPrompt({
            action,
            path: targetPath,
            conflicts:
              conflicts.length > 0
                ? conflicts
                : [
                    {
                      path: targetPath,
                      displayPath: entry?.displayPath ?? diff.file,
                      reason:
                        result.message ??
                        "File has manual edits made after the AI snapshot.",
                    },
                  ],
            message: result.message,
          });
          return;
        }
        setError(result.message ?? "File review failed.");
        return;
      }
      if (action === "keep") {
        setLocalDecision("accepted");
        onAccept?.(diff.id, diff.file);
      } else if (action === "undo") {
        setLocalDecision("rejected");
        onReject?.(diff.id, diff.file);
      } else if (action === "redo") {
        setLocalDecision("pending");
        onReset?.(diff.id, diff.file);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "File review failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleAccept = () => {
    if (useLiveReview) {
      void runLiveReview("keep");
      return;
    }
    setLocalDecision("accepted");
    onAccept?.(diff.id, diff.file);
    host.onNotify?.(`Accepted changes in ${diff.file}`, "info");
  };

  const handleReject = () => {
    if (useLiveReview) {
      void runLiveReview("undo");
      return;
    }
    setLocalDecision("rejected");
    onReject?.(diff.id, diff.file);
    host.onNotify?.(`Rejected changes in ${diff.file}`, "info");
  };

  const handleReset = () => {
    if (useLiveReview) {
      void runLiveReview("redo");
      return;
    }
    setLocalDecision("pending");
    onReset?.(diff.id, diff.file);
    host.onNotify?.(`Restored review state for ${diff.file}`, "info");
  };

  const handleForceRestore = async () => {
    if (!conflictPrompt) return;
    const action = conflictPrompt.action === "redo" ? "redo" : "undo";
    setConflictPrompt(null);
    await runLiveReview(action, true);
  };

  const handleOpenExternalDiff = () => {
    if (onOpenExternalDiff) {
      onOpenExternalDiff(diff.file, firstCodeLine);
    } else if (host.onOpenDiff) {
      host.onOpenDiff({
        path: diff.file,
        line: firstCodeLine ?? null,
        sessionId: resolvedSessionId,
        external: true,
      });
    }
    const lineSuffix = firstCodeLine ? `:${firstCodeLine}` : "";
    host.onNotify?.(
      `Opened ${diff.file}${lineSuffix} in Visual Studio Code`,
      "info",
    );
  };

  const handleOpenFile = () => {
    host.onOpenFile({
      path: isDesktopProfile ? basenameOf(diff.file) : diff.file,
      line: firstCodeLine ?? null,
      kind: "code",
      sessionId: resolvedSessionId,
    });
  };

  const externalButtonLabel =
    host.capabilities?.diffOpenExternalLabel ?? "VS Code";
  const canClickLiveActions = !isLive && (isDesktopProfile ? true : useLiveReview);

  return (
    <div
      data-slot="inline-diff-card"
      data-testid={`inline-diff-card-${diff.id}`}
      data-decision={decision}
      data-expanded={isExpanded ? "true" : "false"}
      data-live={isLive ? "true" : "false"}
      className={cn(
        "rayu-card-bevel overflow-hidden rounded-xl bg-pane shadow-diff-card",
        className,
      )}
    >
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 px-2.5 py-2 text-xs",
          (isExpanded || Boolean(error)) && "border-b border-hairline",
        )}
      >
        <button
          type="button"
          data-testid={`toggle-diff-${diff.id}`}
          aria-expanded={isExpanded}
          aria-controls={bodyId}
          aria-label={
            isExpanded
              ? `Collapse diff for ${diff.file}`
              : `Expand diff for ${diff.file}`
          }
          title={isExpanded ? "Collapse diff" : "Expand diff"}
          onClick={() => setUserExpanded(!isExpanded)}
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
        <FileDiff
          className="size-[13px] shrink-0 text-muted-ink"
          aria-hidden="true"
        />
        <TechFileBadge path={diff.file} className="size-3.5" />
        <button
          type="button"
          onClick={handleOpenFile}
          title={`Open ${diff.file}${firstCodeLine ? `:${firstCodeLine}` : ""}`}
          className="cursor-pointer truncate font-mono font-medium text-ink transition-colors hover:text-brand-text focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {diff.file}
        </button>
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-brand-text">+{diff.additions}</span>{" "}
          <span className="text-danger">−{diff.deletions}</span>
        </span>
        {isLive && (
          <span className="inline-flex items-center gap-1.5 text-muted-ink">
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-brand"
              aria-hidden="true"
            />
            <span>Editing</span>
          </span>
        )}
        {!isExpanded && decision !== "pending" && (
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium",
              decision === "accepted"
                ? "bg-brand-soft text-brand-text"
                : "bg-danger-soft text-danger",
            )}
          >
            {decision === "accepted" ? "Accepted" : "Reverted"}
          </span>
        )}
        {effectiveOwnerBadge && (
          <span className="rounded-full border border-hairline bg-raised px-2 py-0.5 font-mono text-[11px] text-body">
            {effectiveOwnerBadge}
          </span>
        )}
        <span className="flex-1" />
        <UiButton
          type="button"
          variant="ghost"
          size="xs"
          data-testid={`open-vscode-diff-${diff.id}`}
          onClick={handleOpenExternalDiff}
        >
          {!isDesktopProfile && (
            <ExternalLink className="size-3" aria-hidden="true" />
          )}
          <span>{externalButtonLabel}</span>
        </UiButton>
      </div>

      {isExpanded && (
        <div id={bodyId}>
          {diff.lines.length > 0 && (
        <div
          data-slot="inline-diff-body"
          className="overflow-x-auto bg-inset p-1.5 font-mono text-xs leading-[1.6] tabular-nums"
        >
          {diff.lines.map((line, index) => {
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
            return (
              <div
                key={`${diff.id}-line-${index}`}
                data-line-type={line.kind}
                className={cn(
                  "flex min-w-max border-l-2 px-2.5 py-0.5",
                  line.kind === "hunk" &&
                    "border-l-transparent bg-pane py-1 text-muted-ink",
                  line.kind === "add" && "border-l-diff-add-rail bg-diff-add",
                  line.kind === "del" && "border-l-diff-del-rail bg-diff-del",
                  line.kind === "context" && "border-l-transparent",
                )}
              >
                <span className="w-[38px] shrink-0 pr-2 text-right text-muted-ink select-none">
                  {lineNum}
                </span>
                <span
                  className={cn(
                    "w-4 shrink-0 text-center select-none",
                    line.kind === "add" && "text-brand-text",
                    line.kind === "del" && "text-danger",
                  )}
                >
                  {mark}
                </span>
                <span
                  className={cn(
                    "whitespace-pre",
                    line.kind === "hunk" && "text-muted-ink",
                    line.kind === "add" && "text-ink",
                    line.kind === "del" && "text-body",
                    line.kind === "context" && "text-body",
                  )}
                >
                  {line.text}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div
        className={cn(
          "flex items-center gap-2 px-3 py-2",
          diff.lines.length > 0 && "border-t border-hairline",
        )}
      >
        <span
          data-slot="inline-diff-hint"
          className={cn(
            "text-[11px] text-muted-ink",
            decision === "accepted" && "text-brand-text",
            decision === "rejected" && "text-danger",
          )}
        >
          {decision === "accepted"
            ? isDesktopProfile
              ? "Accepted · kept in session"
              : "Accepted · staged in session"
            : decision === "rejected"
              ? "Reverted · changes undone"
              : diff.hint}
        </span>
        <span className="flex-1" />

        {decision === "pending" ? (
          <>
            <UiButton
              type="button"
              variant="destructive"
              size="xs"
              data-testid={`reject-diff-${diff.id}`}
              disabled={!canClickLiveActions || busy || undoDisabled}
              title={
                undoDisabled
                  ? "Exceeds 10 MiB snapshot limit — undo unavailable"
                  : undefined
              }
              onClick={handleReject}
            >
              Reject
            </UiButton>
            <UiButton
              type="button"
              variant="primary"
              size="xs"
              data-testid={`accept-diff-${diff.id}`}
              disabled={!canClickLiveActions || busy}
              onClick={handleAccept}
            >
              <Check className="size-3" aria-hidden="true" />
              <span>Accept</span>
            </UiButton>
          </>
        ) : isDesktopProfile ? (
          <UiButton
            type="button"
            variant="ghost"
            size="xs"
            data-testid={`undo-diff-${diff.id}`}
            onClick={handleReset}
          >
            Undo
          </UiButton>
        ) : decision === "rejected" && redoVisible ? (
          <UiButton
            type="button"
            variant="ghost"
            size="xs"
            data-testid={`undo-diff-${diff.id}`}
            disabled={!canClickLiveActions || busy}
            onClick={handleReset}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>Redo</span>
          </UiButton>
        ) : null}
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="m-0 px-3 pb-2 text-xs text-danger">
          {error}
        </p>
      )}

      <FileReviewConflictDialog
        conflictPrompt={conflictPrompt}
        busy={busy}
        onClose={() => setConflictPrompt(null)}
        onOpenDiff={(target) => {
          host.onOpenDiff?.({
            path: target,
            sessionId: resolvedSessionId,
            external: true,
          });
          onOpenExternalDiff?.(target);
        }}
        onForceRestore={handleForceRestore}
      />
    </div>
  );
}
