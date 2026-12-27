import * as React from "react"
import { ArrowDownToLine, CircleHelp, Play, RefreshCw, RotateCw } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { useAppStore } from "@/lib/app-store"
import {
  ipcClient,
  type DaemonStatus,
  type DesktopUpdateState,
} from "@/lib/ipc-client"
import { nextStep, type NextStep } from "@/lib/upkeep"

const ICONS: Record<NextStep["does"], typeof RefreshCw> = {
  wait: RefreshCw,
  "explain-block": CircleHelp,
  "start-engine": Play,
  "restart-app": RotateCw,
  "get-app": ArrowDownToLine,
  check: RefreshCw,
}

export interface UpkeepButtonProps {
  daemon?: DaemonStatus | null
  updater?: DesktopUpdateState | null
  size?: "sm" | "xs"
  onDaemon?: (next: DaemonStatus) => void
  onUpdater?: (next: DesktopUpdateState) => void
}

/** The one button that starts, installs or updates: whatever helps right now. */
export function UpkeepButton({
  daemon,
  updater,
  size = "sm",
  onDaemon,
  onUpdater,
}: UpkeepButtonProps) {
  const showBlock = useAppStore((s) => s.setEngineBlockSkipped)
  const [clicked, setClicked] = React.useState<NextStep["does"] | null>(null)
  const step = nextStep(daemon, updater)
  const isBusy = clicked !== null || step.does === "wait"
  const label =
    step.does !== "wait" && clicked === "start-engine"
      ? "Starting engine..."
      : step.does !== "wait" && clicked
        ? "Checking..."
        : step.label
  const Icon = ICONS[isBusy ? "wait" : step.does]

  const startEngine = async () => {
    const next = await ipcClient.daemon.launch()
    onDaemon?.(next)
    if (next.connected) toast.success("The engine runs")
    else if (next.blockedBy) showBlock(false)
    else toast.error(next.lastError ?? "The engine did not start. Please try again.")
  }

  const check = async () => {
    const [app, engine] = await Promise.all([
      ipcClient.updater.checkNow({ force: true }),
      ipcClient.daemon.updateEngine({ force: true }),
    ])
    onUpdater?.(app)
    if (engine.status) onDaemon?.(engine.status)
    const problem =
      app.status === "error" ? (app.error ?? "Could not look for updates") : engine.error
    if (problem) toast.error(problem)
    else if (app.status === "ready") toast.success(`RayuCode ${app.latestVersion} is ready`)
    else if (app.status === "available" || app.status === "downloading")
      toast.success(`RayuCode ${app.latestVersion} is there. You can keep working.`)
    else if (engine.updated || engine.deferred) toast.success(engine.message)
    else toast.success("Everything is up to date")
  }

  const act = async () => {
    if (step.does === "explain-block") return showBlock(false)
    setClicked(step.does)
    try {
      if (step.does === "start-engine") await startEngine()
      else if (step.does === "restart-app")
        onUpdater?.(await ipcClient.updater.installUpdate({ relaunch: true }))
      else if (step.does === "get-app") onUpdater?.(await ipcClient.updater.downloadUpdate())
      else await check()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That did not work. Please try again.")
    } finally {
      setClicked(null)
    }
  }

  return (
    <Button
      type="button"
      variant="primary"
      size={size}
      data-testid="upkeep-btn"
      data-step={step.does}
      disabled={isBusy}
      onClick={() => void act()}
    >
      <Icon className={isBusy ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />
      <span className="tabular-nums">{label}</span>
    </Button>
  )
}
