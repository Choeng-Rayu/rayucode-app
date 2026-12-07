import * as React from "react";
import type {
  PopMessageItemView,
  PopMessagesSnapshotView,
  PopMessageToneView,
} from "@shared/vscodeProtocol";
import { Bell, RefreshCw } from "lucide-react";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { callRpc, onHostMessage } from "@/lib/rpc-client";
import { cn } from "@/lib/utils";

import { openVsCodeNotificationModal } from "./PopMessagesModal";

function toneDotClass(tone: PopMessageToneView): string {
  switch (tone) {
    case "warning":
      return "bg-warn";
    case "danger":
      return "bg-danger";
    case "info":
    case "success":
    default:
      return "bg-brand";
  }
}

function summarizeBody(body: string, max = 90): string {
  const flat = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function formatAge(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function NotificationsBell({ className }: { className?: string }) {
  const [snapshot, setSnapshot] = React.useState<PopMessagesSnapshotView>({
    active: [],
    unseen: [],
    seenIds: [],
    fetchedAt: 0,
  });
  const [open, setOpen] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void callRpc("notifications.list")
      .then((next) => {
        if (active) setSnapshot(next);
      })
      .catch(() => {});
    const unsubscribe = onHostMessage((msg) => {
      if (msg.type === "rayucode.notifications.updated" && active) {
        setSnapshot(msg.snapshot);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const next = await callRpc("notifications.refresh");
      setSnapshot(next);
    } catch {
      // keep existing state on offline failure
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenItem = (item: PopMessageItemView, idx: number) => {
    setOpen(false);
    if (snapshot.unseen.some((u) => u.id === item.id)) {
      void callRpc("notifications.markSeen", { ids: [item.id] }).catch(
        () => {},
      );
    }
    openVsCodeNotificationModal(snapshot.active, idx);
  };

  const unseenSet = React.useMemo(
    () => new Set(snapshot.unseen.map((m) => m.id)),
    [snapshot.unseen],
  );
  const hasUnseen = snapshot.unseen.length > 0;
  const hasAny = snapshot.active.length > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="Announcements"
              data-testid="vscode-notifications-bell"
              className={cn(
                "relative grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink",
                className,
              )}
            >
              <Bell className="size-3.5" strokeWidth={1.7} />
              {hasUnseen ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-brand"
                />
              ) : hasAny ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 size-1 rounded-full bg-muted-ink/70"
                />
              ) : null}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {hasUnseen
            ? `${snapshot.unseen.length} new announcement${snapshot.unseen.length === 1 ? "" : "s"}`
            : "Announcements"}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-[min(320px,calc(100vw-16px))] rounded-[14px] border border-premium bg-popover-solid p-0 shadow-modal"
      >
        <div className="flex items-center justify-between border-b border-hairline px-3 py-2">
          <span className="text-[12px] font-semibold tracking-tight text-ink">
            Announcements
          </span>
          <button
            type="button"
            aria-label="Refresh announcements"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
          >
            <RefreshCw
              className={cn("size-3.5", refreshing && "animate-spin")}
            />
          </button>
        </div>

        {snapshot.active.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-muted-ink">
            No active announcements right now.
          </div>
        ) : (
          <div className="max-h-[300px] divide-y divide-hairline overflow-y-auto">
            {snapshot.active.map((item, idx) => {
              const isUnseen = unseenSet.has(item.id);
              const age = formatAge(item.updatedAt);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleOpenItem(item, idx)}
                  className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-hover"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-1.5 size-2 shrink-0 rounded-full",
                      toneDotClass(item.tone),
                      !isUnseen && "opacity-60",
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={cn(
                          "truncate text-[12px] text-ink",
                          isUnseen ? "font-semibold" : "font-medium",
                        )}
                      >
                        {item.title?.trim() || "Announcement"}
                      </span>
                      {age ? (
                        <span className="shrink-0 font-mono text-[10px] text-muted-ink">
                          {age}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-ink">
                      {summarizeBody(item.body)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
