import * as React from "react"

import { Button } from "@/components/ui/button"
import { ipcClient, type DaemonStatus } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { reconnectMessage } from "../../../electron/shared/reconnect.js"

export function DaemonBanner() {
  const [status, setStatus] = React.useState<DaemonStatus | null>(null)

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

  if (!status?.reconnect) return null
  const { exhausted } = status.reconnect

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-xs",
        exhausted ? "border-danger/30 bg-danger-soft text-danger" : "border-warn/30 bg-warn-soft text-warn"
      )}
    >
      <span className="font-medium">{reconnectMessage(status.reconnect)}</span>
      {exhausted && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void ipcClient.daemon.launch().then(setStatus).catch(() => {})}
        >
          Retry
        </Button>
      )}
    </div>
  )
}
