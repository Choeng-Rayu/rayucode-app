import type { DaemonStatus, DesktopUpdateState } from "@/lib/ipc-client"

/** What one click does now. There is one button for the engine and for the app. */
export interface NextStep {
  does:
    | "wait"
    | "explain-block"
    | "start-engine"
    | "restart-app"
    | "get-app"
    | "check"
  label: string
}

const percent = (value: number | undefined) =>
  value === undefined ? "..." : ` ${Math.round(value)}%`

function whatIsRunning(
  daemon: DaemonStatus | null | undefined,
  updater: DesktopUpdateState | null | undefined
): string | null {
  const engine = daemon?.engineUpdate
  switch (engine?.state) {
    case "downloading":
      return `Downloading engine${percent(engine.percent)}`
    case "verifying":
    case "extracting":
    case "installing":
      return "Installing engine..."
    case "restarting":
      return "Starting engine..."
    case "checking":
      return "Checking..."
  }
  switch (updater?.status) {
    case "downloading":
      return `Downloading update${percent(updater.progressPct)}`
    case "verifying":
      return "Checking the update..."
    case "installing":
      return "Installing update..."
    case "checking":
      return "Checking..."
  }
  return null
}

/**
 * The most helpful step. A restart for an update also starts the engine, so it
 * comes before starting the engine alone.
 */
export function nextStep(
  daemon: DaemonStatus | null | undefined,
  updater: DesktopUpdateState | null | undefined
): NextStep {
  if (daemon?.blockedBy) return { does: "explain-block", label: "Show what to do" }
  const running = whatIsRunning(daemon, updater)
  if (running) return { does: "wait", label: running }
  if (updater?.status === "ready" && updater.canSelfInstall) {
    return { does: "restart-app", label: "Restart to update" }
  }
  if (daemon && !daemon.connected) {
    const isThere = daemon.engineSource || daemon.managedEngineVersion
    return { does: "start-engine", label: isThere ? "Start engine" : "Install engine" }
  }
  if (updater?.status === "available") {
    return { does: "get-app", label: `Get version ${updater.latestVersion ?? "now"}` }
  }
  if (updater?.installMode === "win-store") {
    return { does: "get-app", label: "Update in Microsoft Store" }
  }
  return { does: "check", label: "Check for updates" }
}
