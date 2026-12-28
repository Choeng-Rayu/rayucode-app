import * as React from "react"

import { ipcClient, type DesktopUpdateState } from "@/lib/ipc-client"

/** The state of the app's own updates, or null until it is known. */
export function useUpdaterState(): DesktopUpdateState | null {
  const [state, setState] = React.useState<DesktopUpdateState | null>(null)
  React.useEffect(() => {
    let active = true
    const show = (next: DesktopUpdateState) => {
      if (active) setState(next)
    }
    void ipcClient.updater.getState().then(show)
    const unsubscribe = ipcClient.updater.onStateChange(show)
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  return state
}
