import { FileCode2, Folder } from "lucide-react";
import type { WorkspaceMention } from "../../../../../../electron/shared/composer-context.js";

import { ScrollArea, TechFileBadge } from "@/components/ui";
import { cn } from "@/lib";

export interface MentionMenuProps {
  open: boolean;
  query: string;
  entries: readonly WorkspaceMention[];
  loading: boolean;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onSelect: (entry: WorkspaceMention) => void;
  className?: string;
}

export function MentionMenu({
  open,
  query,
  entries: items,
  loading,
  activeIndex,
  onActiveIndexChange,
  onSelect,
  className,
}: MentionMenuProps) {
  if (!open) {
    return null;
  }

  const clampedIndex =
    items.length > 0
      ? Math.max(0, Math.min(items.length - 1, activeIndex))
      : 0;

  return (
    <div
      data-testid="mention-menu"
      role="listbox"
      aria-label="Workspace mentions"
      className={cn(
        "rayu-card-bevel rayu-animate-pop z-40 w-full max-w-[460px] overflow-hidden rounded-xl border border-premium-hi bg-popover-solid p-1.5 shadow-popover",
        className,
      )}
    >
      <div className="flex items-center justify-between border-b border-hairline-soft px-2.5 py-1.5 text-[11px] font-medium text-muted-ink">
        <span className="inline-flex items-center gap-1.5">
          <FileCode2 className="size-3.5 text-brand-text" aria-hidden="true" />
          <span>
            {query.trim()
              ? `Files and folders matching "@${query.trim()}"`
              : "Mention a file or folder"}
          </span>
        </span>
        <span className="font-mono text-[10px] text-faint">
          Enter to insert · Esc
        </span>
      </div>

      {items.length === 0 ? (
        <div
          data-testid="mention-menu-empty"
          className="px-3 py-4 text-center text-xs text-muted-ink"
        >
          {loading ? "Searching workspace…" : "No matching workspace files or folders."}
        </div>
      ) : (
        <ScrollArea className="max-h-[232px]">
          <div className="flex flex-col gap-0.5 py-1">
            {items.map((entry, idx) => {
              const { path: filePath, name, isDirectory } = entry;
              const isSelected = idx === clampedIndex;
              const dir =
                filePath.length > name.length
                  ? filePath.slice(0, filePath.length - name.length - 1)
                  : "";
              return (
                <button
                  key={filePath}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-testid="mention-item"
                  data-file-path={filePath}
                  onMouseEnter={() => onActiveIndexChange(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(entry)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 py-1.5 text-left text-xs transition-colors",
                    isSelected
                      ? "border-hairline bg-active text-ink"
                      : "text-body hover:bg-hover hover:text-ink",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {isDirectory
                      ? <Folder className="size-4 shrink-0 text-folder" aria-label="Folder" />
                      : <TechFileBadge path={filePath} className="shrink-0" />}
                    <span className="truncate font-medium text-ink">
                      {name}
                    </span>
                  </span>
                  {dir ? (
                    <span className="max-w-[55%] truncate font-mono text-[11px] text-muted-ink">
                      {dir}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
