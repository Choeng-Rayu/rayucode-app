import * as React from "react"
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Megaphone,
  ShieldAlert,
  X,
} from "lucide-react"

import { PopMessageMarkdown } from "@/components/shell/PopMessageMarkdown"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  ipcClient,
  type DesktopPopMessage,
  type DesktopPopMessageTone,
} from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

export const OPEN_POP_MESSAGE_EVENT = "rayu:open-pop-message"

interface TonePresentation {
  ribbon: string
  badgeBg: string
  badgeBorder: string
  badgeText: string
  Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>
}

const TONE_STYLES: Record<DesktopPopMessageTone, TonePresentation> = {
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
}

export function openDesktopNotificationModal(
  messages: DesktopPopMessage[],
  startIndex = 0
): void {
  if (typeof window === "undefined" || messages.length === 0) return
  window.dispatchEvent(
    new CustomEvent(OPEN_POP_MESSAGE_EVENT, {
      detail: { messages, startIndex },
    })
  )
}

export interface PopMessagesModalProps {
  /** Suppress auto-opening while full-screen onboarding/auth gate is active. */
  blocked?: boolean
}

export function PopMessagesModal({ blocked = false }: PopMessagesModalProps) {
  const [queue, setQueue] = React.useState<DesktopPopMessage[]>([])
  const [index, setIndex] = React.useState(0)
  const [open, setOpen] = React.useState(false)
  const [webBase, setWebBase] = React.useState<string | undefined>(undefined)
  const [failedImages, setFailedImages] = React.useState<Record<number, boolean>>(
    {}
  )
  const openRef = React.useRef(false)
  const blockedRef = React.useRef(blocked)
  const pendingUnseenRef = React.useRef<DesktopPopMessage[]>([])
  const deliveredIdsRef = React.useRef<Set<number>>(new Set())

  React.useEffect(() => {
    openRef.current = open
  }, [open])

  React.useEffect(() => {
    blockedRef.current = blocked
  }, [blocked])

  const presentBatch = React.useCallback(
    (items: DesktopPopMessage[], startIndex = 0, markAsSeen = false) => {
      if (items.length === 0) return
      if (markAsSeen && openRef.current) {
        // Append newly arrived unseen items to the open modal queue without
        // ripping the user away from the announcement they are reading.
        setQueue((prev) => {
          const existing = new Set(prev.map((m) => m.id))
          const additions = items.filter((m) => !existing.has(m.id))
          return additions.length > 0 ? [...prev, ...additions] : prev
        })
      } else {
        setQueue(items)
        setIndex(Math.max(0, Math.min(startIndex, items.length - 1)))
        setOpen(true)
      }
      if (markAsSeen) {
        const ids = items.map((m) => m.id)
        for (const id of ids) deliveredIdsRef.current.add(id)
        void ipcClient.notifications.markSeen(ids)
      }
    },
    []
  )

  const handleUnseenArrival = React.useCallback(
    (unseen: DesktopPopMessage[], nextWebBase?: string) => {
      if (nextWebBase) setWebBase(nextWebBase)
      const unseenIdSet = new Set(unseen.map((m) => m.id))
      pendingUnseenRef.current = pendingUnseenRef.current.filter((m) =>
        unseenIdSet.has(m.id)
      )
      const fresh = unseen.filter((m) => !deliveredIdsRef.current.has(m.id))
      if (fresh.length === 0) return
      if (blockedRef.current) {
        pendingUnseenRef.current = fresh
        return
      }
      pendingUnseenRef.current = []
      presentBatch(fresh, 0, true)
    },
    [presentBatch]
  )

  // Flush any unseen batch once the auth/welcome gate clears.
  React.useEffect(() => {
    if (!blocked && pendingUnseenRef.current.length > 0) {
      const queued = pendingUnseenRef.current
      pendingUnseenRef.current = []
      presentBatch(queued, 0, true)
    }
  }, [blocked, presentBatch])

  React.useEffect(() => {
    let active = true
    void ipcClient.notifications.getState().then((snapshot) => {
      if (active) handleUnseenArrival(snapshot.unseen, snapshot.webBase)
    })
    const unsubscribe = ipcClient.notifications.onChange((snapshot) => {
      if (active) handleUnseenArrival(snapshot.unseen, snapshot.webBase)
    })

    const onManualOpen = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          messages?: DesktopPopMessage[]
          startIndex?: number
        }>
      ).detail
      if (detail?.messages && detail.messages.length > 0) {
        presentBatch(detail.messages, detail.startIndex ?? 0, false)
      }
    }
    window.addEventListener(OPEN_POP_MESSAGE_EVENT, onManualOpen)

    return () => {
      active = false
      unsubscribe()
      window.removeEventListener(OPEN_POP_MESSAGE_EVENT, onManualOpen)
    }
  }, [handleUnseenArrival, presentBatch])

  // Keyboard navigation for queued announcements (ArrowLeft / ArrowRight).
  React.useEffect(() => {
    if (!open || queue.length <= 1) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault()
        setIndex((prev) => Math.max(0, prev - 1))
      } else if (event.key === "ArrowRight") {
        event.preventDefault()
        setIndex((prev) => Math.min(queue.length - 1, prev + 1))
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, queue.length])

  const handleOpenExternal = React.useCallback((url: string) => {
    void ipcClient.native.openExternal(url)
  }, [])

  const message = queue[index] ?? queue[0]
  if (!open || !message) return null

  const total = queue.length
  const last = index >= total - 1
  const toneStyle = TONE_STYLES[message.tone] ?? TONE_STYLES.info
  const ToneIcon = toneStyle.Icon
  const title = message.title?.trim() || "Announcement"
  const showImage = Boolean(message.imageUrl && !failedImages[message.id])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        data-testid="desktop-pop-message-modal"
        className="w-[min(560px,calc(100vw-32px))] max-w-none gap-0 overflow-hidden rounded-[18px] border border-premium bg-pane p-0 shadow-rayu-2"
      >
        {/* Top segmented progress ribbon */}
        <div
          className="flex h-1 w-full gap-1 bg-inset"
          aria-hidden="true"
        >
          {Array.from({ length: total }, (_, segIdx) => (
            <span
              key={segIdx}
              className={cn(
                "h-full flex-1 rounded-full transition-colors duration-200",
                segIdx <= index ? toneStyle.ribbon : "bg-hairline"
              )}
            />
          ))}
        </div>

        {/* Header */}
        <div className="flex items-start gap-3.5 px-6 pt-5 pb-3">
          <div
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl border",
              toneStyle.badgeBg,
              toneStyle.badgeBorder,
              toneStyle.badgeText
            )}
            aria-hidden="true"
          >
            <ToneIcon className="size-[18px]" strokeWidth={1.85} />
          </div>

          <div className="min-w-0 flex-1 pt-0.5">
            <p className="m-0 font-mono text-[10.5px] font-medium tracking-[0.12em] text-muted-ink uppercase">
              {total > 1
                ? `Announcement ${index + 1} of ${total}`
                : "Announcement"}
            </p>
            <DialogTitle className="mt-1 text-[18px] leading-snug font-semibold tracking-tight text-ink">
              {title}
            </DialogTitle>
            <DialogDescription className="sr-only">
              System announcement from RayuCode
            </DialogDescription>
          </div>

          <button
            type="button"
            aria-label="Dismiss announcement"
            data-testid="pop-message-close-btn"
            onClick={() => setOpen(false)}
            className="-mt-1 -mr-1.5 grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <X className="size-4" strokeWidth={1.8} />
          </button>
        </div>

        {/* Scrollable media + markdown body */}
        <div className="max-h-[min(58vh,460px)] overflow-y-auto px-6 py-2">
          {showImage && message.imageUrl ? (
            <img
              src={message.imageUrl}
              alt=""
              referrerPolicy="no-referrer"
              onError={() =>
                setFailedImages((prev) => ({ ...prev, [message.id]: true }))
              }
              className="mb-4 block aspect-video max-h-[210px] w-full rounded-xl border border-hairline bg-inset object-cover"
            />
          ) : null}
          <PopMessageMarkdown
            content={message.body}
            onOpenUrl={handleOpenExternal}
            webBase={webBase}
          />
        </div>

        {/* Footer actions */}
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-raised/50 px-6 py-3.5">
          {message.ctaLabel && message.ctaUrl ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="pop-message-cta-btn"
              onClick={() => {
                if (message.ctaUrl) handleOpenExternal(message.ctaUrl)
                setOpen(false)
              }}
              className="mr-auto gap-1.5"
            >
              <span>{message.ctaLabel}</span>
              <ExternalLink className="size-3.5" />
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
              data-testid="pop-message-got-it-btn"
              onClick={() => setOpen(false)}
            >
              Got it
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              data-testid="pop-message-next-btn"
              onClick={() => setIndex((prev) => Math.min(total - 1, prev + 1))}
            >
              Next
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
