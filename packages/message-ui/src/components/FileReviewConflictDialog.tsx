import { AlertTriangle, ExternalLink } from "lucide-react";

import { useMessageHost } from "../adapter/MessageHostContext";
import { TechFileBadge } from "../helpers/TechFileBadge";
import { UiButton, UiDialog } from "../primitives";
import type {
  MessageFileChangeActionKind,
  MessageFileChangeConflict,
} from "../types";

export interface ConflictDialogState {
  action: MessageFileChangeActionKind;
  path?: string;
  conflicts: MessageFileChangeConflict[];
  message?: string;
}

export interface FileReviewConflictDialogProps {
  conflictPrompt: ConflictDialogState | null;
  busy?: boolean;
  onClose: () => void;
  onOpenDiff: (path: string) => void;
  onForceRestore: () => void | Promise<void>;
}

export function FileReviewConflictDialog({
  conflictPrompt,
  busy = false,
  onClose,
  onOpenDiff,
  onForceRestore,
}: FileReviewConflictDialogProps) {
  const host = useMessageHost();
  const isDesktopProfile = host.capabilities?.testIdProfile === "desktop";

  return (
    <UiDialog
      open={Boolean(conflictPrompt)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      testId="file-change-conflict-dialog"
    >
      <div className="flex flex-col gap-1.5 pr-6">
        <div className="mb-0.5 inline-flex w-fit items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-0.5 text-[11px] font-medium text-warn">
          <AlertTriangle className="size-3" aria-hidden="true" />
          <span>Manual edits detected</span>
        </div>
        <h3 className="m-0 text-[15px] font-semibold tracking-tight text-ink">
          Resolve file change conflict
        </h3>
        <p className="m-0 text-xs leading-relaxed text-muted-ink">
          {conflictPrompt?.message ||
            "One or more files were modified on disk after the AI finished. Force Restore overwrites manual edits in the listed files."}
        </p>
      </div>

      {conflictPrompt && conflictPrompt.conflicts.length > 0 && (
        <div className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-lg border border-hairline bg-inset p-2.5">
          {conflictPrompt.conflicts.map((conflict) => (
            <div
              key={conflict.path}
              data-testid={`conflict-item-${conflict.displayPath}`}
              className="flex items-start gap-2 rounded-md border border-hairline-soft bg-pane px-2.5 py-2 text-xs"
            >
              <TechFileBadge path={conflict.displayPath} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono font-medium text-ink">
                  {conflict.displayPath}
                </div>
                <p className="m-0 mt-0.5 text-[11.5px] leading-snug text-muted-ink">
                  {conflict.reason}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {conflictPrompt?.conflicts[0] && (
          <UiButton
            type="button"
            variant="outline"
            size="sm"
            data-testid="conflict-open-diff-btn"
            onClick={() => onOpenDiff(conflictPrompt.conflicts[0]!.path)}
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            <span>{isDesktopProfile ? "Open Diff" : "Open in VS Code Diff"}</span>
          </UiButton>
        )}
        <UiButton
          type="button"
          variant="ghost"
          size="sm"
          data-testid="conflict-cancel-btn"
          onClick={onClose}
        >
          Cancel
        </UiButton>
        <UiButton
          type="button"
          variant="destructive"
          size="sm"
          disabled={busy}
          data-testid="conflict-force-restore-btn"
          onClick={() => void onForceRestore()}
        >
          {isDesktopProfile ? "Force Restore Pre-Edit" : "Force Restore"}
        </UiButton>
      </div>
    </UiDialog>
  );
}
