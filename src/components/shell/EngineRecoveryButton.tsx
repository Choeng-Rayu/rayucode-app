import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { useDaemonStatus } from "@/features/settings"
import { ipcClient } from "@/lib/ipc-client"

export function EngineRecoveryButton({
  onStarted,
}: {
  onStarted: () => unknown
}) {
  const { data: status, refetch } = useDaemonStatus()
  const [starting, setStarting] = useState(false)

  if (status?.connected !== false && !starting) return null

  async function startEngine() {
    setStarting(true)
    try {
      const next = await ipcClient.daemon.launch()
      if (next.connected) {
        await onStarted()
      } else {
        toast.error(
          "Rayu Engine couldn’t connect. Try again from Connections & Daemon.",
        )
      }
    } catch {
      toast.error(
        "Rayu Engine couldn’t start. Try again from Connections & Daemon.",
      )
    } finally {
      setStarting(false)
      void refetch()
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      disabled={starting}
      onClick={() => void startEngine()}
    >
      {starting ? "Starting engine…" : "Start Engine"}
    </Button>
  )
}
