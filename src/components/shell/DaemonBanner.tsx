import * as React from "react"
import { CloudOff, LoaderCircle } from "lucide-react"

import { Button } from "@/components/ui/button"
import { ipcClient, type DaemonStatus } from "@/lib/ipc-client"

import { RECONNECT_ATTEMPT_LIMIT } from "../../../electron/shared/reconnect.js"

/** Most reconnects finish within this time and are not worth a notice. */
const QUIET_MS = 4_000

export function DaemonBanner() {
  const [status, setStatus] = React.useState<DaemonStatus | null>(null)
  const [slow, setSlow] = React.useState(false)

  React.useEffect(() => {
    let receivedStatus = false
    let mounted = true
    const unsubscribe = ipcClient.daemon.onStatusChange((next) => {
      receivedStatus = true
      setStatus(next)
    })
    void ipcClient.daemon.getStatus().then((next) => {
      if (mounted && !receivedStatus) setStatus(next)
    })
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  const reconnecting = Boolean(status?.reconnect)
  React.useEffect(() => {
    if (!reconnecting) return
    const timer = setTimeout(() => setSlow(true), QUIET_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [reconnecting])

  if (!status?.reconnect) return null
  const { attempt, exhausted } = status.reconnect
  if (!exhausted && !slow) return null

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="daemon-banner"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-hairline bg-pane px-4 py-1.5 text-xs text-body"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {exhausted ? (
          <CloudOff className="size-3.5 shrink-0 text-warn" aria-hidden="true" />
        ) : (
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin text-muted-ink"
            aria-hidden="true"
          />
        )}
        <span className="shrink-0 font-medium text-ink">
          {exhausted ? "Can't reach the Rayu engine" : "Reconnecting to Rayu..."}
        </span>
        <span className="truncate text-muted-ink">
          {exhausted
            ? "Your chats are saved."
            : attempt > 2
              ? `Try ${attempt} of ${RECONNECT_ATTEMPT_LIMIT}`
              : null}
        </span>
      </div>
      {exhausted && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void ipcClient.daemon.launch().then(setStatus).catch(() => {})}
        >
          Try again
        </Button>
      )}
    </div>
  )
}
