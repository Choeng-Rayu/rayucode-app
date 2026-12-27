import * as React from "react"
import { EngineBlockedPanel } from "@rayu-dev/rayucode-message-ui"

import { Button } from "@/components/ui/button"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type DaemonStatus } from "@/lib/ipc-client"

const COMPONENTS = { Button }

/** Shows what to do when Windows refuses to start the engine, instead of an app that does nothing. */
export function EngineBlockedGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = React.useState<DaemonStatus | null>(null)
  const [isTrying, setTrying] = React.useState(false)
  const isSkipped = useAppStore((s) => s.engineBlockSkipped)
  const setSkipped = useAppStore((s) => s.setEngineBlockSkipped)

  React.useEffect(() => ipcClient.daemon.onStatusChange(setStatus), [])

  // While the engine starts again it is not known yet whether Windows allows it.
  const [block, setBlock] = React.useState<DaemonStatus["blockedBy"]>()
  if (status && !isTrying && status.blockedBy !== block) setBlock(status.blockedBy)

  if (!block || isSkipped) return children
  return (
    <div className="flex h-screen w-screen flex-col overflow-y-auto bg-canvas">
      <div className="rayu-titlebar h-[46px] shrink-0" />
      <div className="m-auto flex w-full justify-center px-6 pb-16">
        <EngineBlockedPanel
          block={block}
          isTrying={isTrying}
          onOpenSecurity={() => void ipcClient.daemon.openWindowsSecurity()}
          onTryAgain={() => {
            setTrying(true)
            void ipcClient.daemon
              .launch()
              .then(setStatus)
              .catch(() => {})
              .finally(() => setTrying(false))
          }}
          onSkip={() => setSkipped(true)}
          components={COMPONENTS}
        />
      </div>
    </div>
  )
}
