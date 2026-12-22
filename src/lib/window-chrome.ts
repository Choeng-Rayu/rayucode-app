import { ipcClient } from "./ipc-client"
import { isMacRenderer } from "./platform-paths"

/**
 * Marks the document so CSS can keep page content clear of the macOS window
 * buttons, which are drawn over the page and disappear in full screen.
 * They keep their size when the page is zoomed, so their space is scaled back
 * and the main process centers them in the zoomed title row.
 */
export function installWindowChrome(): () => void {
  const root = document.documentElement
  if (!isMacRenderer()) return () => {}
  root.dataset.windowButtons = "overlay"

  let appliedZoom = 0
  const syncZoom = () => {
    const zoom = ipcClient.desktop.getZoomFactor()
    if (zoom === appliedZoom) return
    appliedZoom = zoom
    root.style.setProperty("--page-zoom", String(zoom))
    void ipcClient.desktop.setTitleRowZoom(zoom).catch(() => {})
  }
  syncZoom()
  // Zooming changes the viewport size, so it always fires `resize`.
  window.addEventListener("resize", syncZoom)
  const unsubscribe = ipcClient.desktop.onFullScreenChange(({ fullScreen }) => {
    root.dataset.windowButtons = fullScreen ? "hidden" : "overlay"
  })
  return () => {
    window.removeEventListener("resize", syncZoom)
    unsubscribe()
  }
}
