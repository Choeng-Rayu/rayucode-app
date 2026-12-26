import * as React from "react"
import {
  ContextCircle,
  SessionContextPanel,
  usePanelFocus,
  useSessionContext,
  type SessionContextPanelProps,
} from "@rayu-dev/rayucode-message-ui"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { planUsageWindows } from "@/lib/plan-usage"

import { isLiveDesktopSessionId } from "../../../../electron/shared/subagent-model-selection.js"
import { contextHost } from "../api/context-host"

export type ChatContextProps = Omit<
  SessionContextPanelProps,
  "host" | "sessionId"
> & {
  /** `null` before the first message of a chat. */
  sessionId: string | null
}

/** What fills the context of a chat, and what the user can do about it. */
export function ChatContext({ sessionId, ...props }: ChatContextProps) {
  if (!isLiveDesktopSessionId(sessionId)) {
    return (
      <p className="text-xs text-faint">
        Send a message to see what fills the context.
      </p>
    )
  }
  return (
    <SessionContextPanel sessionId={sessionId} host={contextHost} {...props} />
  )
}

export interface ContextPopoverProps
  extends Pick<SessionContextPanelProps, "labelOf" | "turnRunning"> {
  sessionId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Puts the focus into the input, for when a command has opened the panel. */
  focusInput: () => void
  /** An answer to show above the input, such as why nothing was compacted. */
  onAnswer: (answer: { ok: boolean; message: string }) => void
}

/** The context circle next to the input, and its panel. */
export function ContextPopover({
  sessionId,
  labelOf,
  turnRunning,
  open,
  onOpenChange,
  focusInput,
  onAnswer,
}: ContextPopoverProps) {
  const { onOpenChange: onPopoverOpenChange, ...focus } = usePanelFocus(
    onOpenChange,
    focusInput
  )
  const context = useSessionContext(sessionId, contextHost)
  const { refresh } = context
  const authState = useAppStore((s) => s.authState)
  const signedIn = Boolean(authState?.signedIn)
  const [now, setNow] = React.useState(() => Date.now())

  // `/context` opens the panel as well.
  React.useEffect(() => {
    if (!open) return
    refresh()
    if (!signedIn) return
    void ipcClient.auth.refresh().then((next) => {
      setNow(Date.now())
      useAppStore.getState().setAuthState(next)
    })
  }, [open, refresh, signedIn])

  const planUsage = planUsageWindows(authState, now).flatMap((window) =>
    window.pctLeft === null || !signedIn
      ? []
      : [
          {
            label: window.label,
            usedPercent: 100 - window.pctLeft,
            ...(window.resetLabel ? { detail: window.resetLabel } : {}),
          },
        ]
  )

  return (
    <Popover open={open} onOpenChange={onPopoverOpenChange}>
      <PopoverTrigger asChild>
        <ContextCircle usage={context.usage} />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={12}
        collisionPadding={8}
        {...focus}
        className="max-h-[min(640px,calc(100vh-120px))] w-[min(348px,calc(100vw-24px))] overflow-y-auto rounded-2xl p-4"
      >
        <ChatContext
          sessionId={sessionId}
          labelOf={labelOf}
          turnRunning={turnRunning}
          planUsage={planUsage}
          onCompactStart={() => onOpenChange(false)}
          onAnswer={onAnswer}
        />
      </PopoverContent>
    </Popover>
  )
}
