import { ipcClient } from "./ipc-client"
import { isMacRenderer } from "./platform-paths"

/**
 * Marks the document so CSS can keep page content clear of the macOS window
 * buttons, which are drawn over the page and disappear in full screen.
 */
export function installWindowChrome(): () => void {
  const root = document.documentElement
  if (!isMacRenderer()) return () => {}
  root.dataset.windowButtons = "overlay"
  return ipcClient.desktop.onFullScreenChange(({ fullScreen }) => {
    root.dataset.windowButtons = fullScreen ? "hidden" : "overlay"
  })
}
