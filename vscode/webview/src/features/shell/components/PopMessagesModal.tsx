import * as React from "react";
import type {
  PopMessageItemView,
  PopMessageToneView,
  SurfaceKind,
} from "@shared/vscodeProtocol";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Megaphone,
  ShieldAlert,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAppStore } from "@/lib/app-store";
import { callRpc, onHostMessage, postToHost } from "@/lib/rpc-client";
import { cn } from "@/lib/utils";

import { PopMessageMarkdown } from "./PopMessageMarkdown";

export const VSCODE_OPEN_POP_MESSAGE_EVENT = "rayu:vscode:open-pop-message";

interface TonePresentation {
  ribbon: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const TONE_STYLES: Record<PopMessageToneView, TonePresentation> = {
  info: {
    ribbon: "bg-brand",
    badgeBg: "bg-brand-soft",
    badgeBorder: "border-brand/25",
    badgeText: "text-brand-text",
    Icon: Megaphone,
  },
  success: {
    ribbon: "bg-brand",
    badgeBg: "bg-brand-soft",
    badgeBorder: "border-brand/25",
    badgeText: "text-brand-text",
    Icon: CheckCircle2,
  },
  warning: {
    ribbon: "bg-warn",
    badgeBg: "bg-warn-soft",
    badgeBorder: "border-warn/30",
    badgeText: "text-warn",
    Icon: AlertTriangle,
  },
  danger: {
    ribbon: "bg-danger",
    badgeBg: "bg-danger-soft",
    badgeBorder: "border-danger/30",
    badgeText: "text-danger",
    Icon: ShieldAlert,
  },
};

export function openVsCodeNotificationModal(
  messages: PopMessageItemView[],
  startIndex = 0,
): void {
  if (typeof window === "undefined" || messages.length === 0) return;
  window.dispatchEvent(
    new CustomEvent(VSCODE_OPEN_POP_MESSAGE_EVENT, {
      detail: { messages, startIndex },
    }),
  );
}

export interface PopMessagesModalProps {
  blocked?: boolean;
}

export function PopMessagesModal({ blocked = false }: PopMessagesModalProps) {
  const surface = useAppStore((s) => s.surface);
  const surfaceRef = React.useRef<SurfaceKind>(surface);
  React.useEffect(() => {
    surfaceRef.current = surface;
  }, [surface]);
  const [queue, setQueue] = React.useState<PopMessageItemView[]>([]);
  const [index, setIndex] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const [webBase, setWebBase] = React.useState<string | undefined>(undefined);
  const [visible, setVisible] = React.useState<boolean>(() =>
    typeof document === "undefined"
      ? true
      : document.visibilityState !== "hidden",
  );
  const [failedImages, setFailedImages] = React.useState<
    Record<number, boolean>
  >({});
  const openRef = React.useRef(false);
  const pendingUnseenRef = React.useRef<PopMessageItemView[]>([]);
  const deliveredIdsRef = React.useRef<Set<number>>(new Set());

  React.useEffect(() => {
    openRef.current = open;
  }, [open]);

  // VS Code editor panels use `retainContextWhenHidden: true`. Wait until the
  // webview is actually visible before auto-opening or marking unseen items
  // seen, so hidden panels never swallow notifications meant for the native toast.
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      setVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const effectiveBlocked = blocked || !visible;
  const effectiveBlockedRef = React.useRef(effectiveBlocked);

  React.useEffect(() => {
    effectiveBlockedRef.current = effectiveBlocked;
  }, [effectiveBlocked]);

  const presentBatch = React.useCallback(
    (items: PopMessageItemView[], startIndex = 0, markAsSeen = false) => {
      if (items.length === 0) return;
      if (markAsSeen && openRef.current) {
        setQueue((prev) => {
          const existing = new Set(prev.map((m) => m.id));
          const additions = items.filter((m) => !existing.has(m.id));
          return additions.length > 0 ? [...prev, ...additions] : prev;
        });
      } else {
        setQueue(items);
        setIndex(Math.max(0, Math.min(startIndex, items.length - 1)));
        setOpen(true);
      }
      if (markAsSeen) {
        const ids = items.map((m) => m.id);
        for (const id of ids) deliveredIdsRef.current.add(id);
        void callRpc("notifications.markSeen", { ids }).catch(() => {});
      }
    },
    [],
  );

  const handleUnseenArrival = React.useCallback(
    (
      unseen: PopMessageItemView[],
      nextWebBase?: string,
      preferredModalSurface?: SurfaceKind,
    ) => {
      if (nextWebBase) setWebBase(nextWebBase);
      // Prune anything dismissed from another VS Code surface or native toast.
      const unseenIdSet = new Set(unseen.map((m) => m.id));
      pendingUnseenRef.current = pendingUnseenRef.current.filter((m) =>
        unseenIdSet.has(m.id),
      );
      // When both sidebar and editor panel are visible, only the host-selected
      // primary surface auto-opens the modal so the user never dismisses twice.
      if (preferredModalSurface && preferredModalSurface !== surfaceRef.current) {
        return;
      }
      const fresh = unseen.filter((m) => !deliveredIdsRef.current.has(m.id));
      if (fresh.length === 0) return;
      if (effectiveBlockedRef.current) {
        pendingUnseenRef.current = fresh;
        return;
      }
      pendingUnseenRef.current = [];
      presentBatch(fresh, 0, true);
    },
    [presentBatch],
  );

  React.useEffect(() => {
    if (!effectiveBlocked && pendingUnseenRef.current.length > 0) {
      const queued = pendingUnseenRef.current;
      pendingUnseenRef.current = [];
      presentBatch(queued, 0, true);
    }
  }, [effectiveBlocked, presentBatch]);

  React.useEffect(() => {
    let active = true;
    void callRpc("notifications.list")
      .then((snapshot) => {
        if (active) {
          handleUnseenArrival(
            snapshot.unseen,
            snapshot.webBase,
            snapshot.preferredModalSurface,
          );
        }
      })
      .catch(() => {});

    const unsubscribe = onHostMessage((msg) => {
      if (msg.type === "rayucode.notifications.updated" && active) {
        handleUnseenArrival(
          msg.snapshot.unseen,
          msg.snapshot.webBase,
          msg.snapshot.preferredModalSurface,
        );
      }
    });

    const onManualOpen = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          messages?: PopMessageItemView[];
          startIndex?: number;
        }>
      ).detail;
      if (detail?.messages && detail.messages.length > 0) {
        presentBatch(detail.messages, detail.startIndex ?? 0, false);
      }
    };
    window.addEventListener(VSCODE_OPEN_POP_MESSAGE_EVENT, onManualOpen);

    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener(VSCODE_OPEN_POP_MESSAGE_EVENT, onManualOpen);
    };
  }, [handleUnseenArrival, presentBatch]);

  React.useEffect(() => {
    if (!open || queue.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex((prev) => Math.max(0, prev - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setIndex((prev) => Math.min(queue.length - 1, prev + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, queue.length]);

  const handleOpenExternal = React.useCallback((url: string) => {
    postToHost({ type: "rayucode.editor.openExternal", url });
  }, []);

  const message = queue[index] ?? queue[0];
  if (!open || !message) return null;

  const total = queue.length;
  const last = index >= total - 1;
  const toneStyle = TONE_STYLES[message.tone] ?? TONE_STYLES.info;
  const ToneIcon = toneStyle.Icon;
  const title = message.title?.trim() || "Announcement";
  const showImage = Boolean(message.imageUrl && !failedImages[message.id]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        data-testid="vscode-pop-message-modal"
        className="w-[min(520px,calc(100vw-20px))] max-w-none gap-0 overflow-hidden rounded-[16px] border border-premium bg-pane p-0 shadow-modal sm:max-w-[520px] sm:p-0"
      >
        {/* Segmented progress ribbon */}
        <div className="flex h-1 w-full gap-1 bg-inset" aria-hidden="true">
          {Array.from({ length: total }, (_, segIdx) => (
            <span
              key={segIdx}
              className={cn(
                "h-full flex-1 rounded-full transition-colors duration-200",
                segIdx <= index ? toneStyle.ribbon : "bg-hairline",
              )}
            />
          ))}
        </div>

        {/* Header */}
        <div className="flex items-start gap-3 px-4 pt-4 pb-2.5 sm:px-5 sm:pt-5">
          <div
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-xl border",
              toneStyle.badgeBg,
              toneStyle.badgeBorder,
              toneStyle.badgeText,
            )}
            aria-hidden="true"
          >
            <ToneIcon className="size-4" strokeWidth={1.85} />
          </div>

          <div className="min-w-0 flex-1 pt-0.5">
            <p className="m-0 font-mono text-[10px] font-medium tracking-[0.12em] text-muted-ink uppercase">
              {total > 1
                ? `Announcement ${index + 1} of ${total}`
                : "Announcement"}
            </p>
            <DialogTitle className="mt-0.5 text-[16px] leading-snug font-semibold tracking-tight text-ink sm:text-[17px]">
              {title}
            </DialogTitle>
            <DialogDescription className="sr-only">
              System announcement from RayuCode
            </DialogDescription>
          </div>

          <button
            type="button"
            aria-label="Dismiss announcement"
            data-testid="vscode-pop-message-close-btn"
            onClick={() => setOpen(false)}
            className="-mt-1 -mr-1 grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <X className="size-4" strokeWidth={1.8} />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="max-h-[min(54vh,400px)] overflow-y-auto px-4 py-2 sm:px-5">
          {showImage && message.imageUrl ? (
            <img
              src={message.imageUrl}
              alt=""
              referrerPolicy="no-referrer"
              onError={() =>
                setFailedImages((prev) => ({ ...prev, [message.id]: true }))
              }
              className="mb-3 block aspect-video max-h-[180px] w-full rounded-xl border border-hairline bg-inset object-cover"
            />
          ) : null}
          <PopMessageMarkdown
            content={message.body}
            onOpenUrl={handleOpenExternal}
            webBase={webBase}
          />
        </div>

        {/* Footer */}
        <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-raised/50 px-4 py-3 sm:px-5">
          {message.ctaLabel && message.ctaUrl ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="vscode-pop-message-cta-btn"
              onClick={() => {
                if (message.ctaUrl) handleOpenExternal(message.ctaUrl);
                setOpen(false);
              }}
              className="mr-auto gap-1.5"
            >
              <span className="max-w-[160px] truncate">{message.ctaLabel}</span>
              <ExternalLink className="size-3.5 shrink-0" />
            </Button>
          ) : null}

          {total > 1 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={index === 0}
              onClick={() => setIndex((prev) => Math.max(0, prev - 1))}
            >
              Back
            </Button>
          ) : null}

          {last ? (
            <Button
              type="button"
              size="sm"
              data-testid="vscode-pop-message-got-it-btn"
              onClick={() => setOpen(false)}
            >
              Got it
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              data-testid="vscode-pop-message-next-btn"
              onClick={() => setIndex((prev) => Math.min(total - 1, prev + 1))}
            >
              Next
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
