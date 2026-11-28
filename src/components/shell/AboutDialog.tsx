import * as React from "react"
import { formatDaemonVersionLabel } from "@rayu-dev/rayucode-session-core/client"
import {
  ArrowDownToLine,
  Check,
  Copy,
  Cpu,
  RefreshCw,
  RotateCw,
  Terminal,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  ipcClient,
  type AppVersionInfo,
  type DaemonStatus,
  type DesktopUpdateState,
} from "@/lib/ipc-client"

export interface AboutDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  versionInfo?: AppVersionInfo | null
  daemonStatus?: DaemonStatus | null
  updaterState?: DesktopUpdateState | null
}

export function AboutDialog({
  open,
  onOpenChange,
  versionInfo: propVersionInfo,
  daemonStatus: propDaemonStatus,
  updaterState: propUpdaterState,
}: AboutDialogProps) {
  const [fetchedVersionInfo, setFetchedVersionInfo] =
    React.useState<AppVersionInfo | null>(null)
  const [fetchedDaemonStatus, setFetchedDaemonStatus] =
    React.useState<DaemonStatus | null>(null)
  const [fetchedUpdaterState, setFetchedUpdaterState] =
    React.useState<DesktopUpdateState | null>(null)
  const [checking, setChecking] = React.useState(false)
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    let active = true
    if (!propVersionInfo) {
      void ipcClient.app.getVersionInfo().then((info) => {
        if (active) setFetchedVersionInfo(info)
      })
    }
    if (!propDaemonStatus) {
      void ipcClient.daemon.getStatus().then((status) => {
        if (active) setFetchedDaemonStatus(status)
      })
    }
    if (!propUpdaterState) {
      void ipcClient.updater.getState().then((state) => {
        if (active) setFetchedUpdaterState(state)
      })
    }
    const unsubscribe = ipcClient.updater.onStateChange((state) => {
      if (active) setFetchedUpdaterState(state)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [open, propDaemonStatus, propUpdaterState, propVersionInfo])

  const versionInfo = propVersionInfo ?? fetchedVersionInfo
  const daemonStatus = propDaemonStatus ?? fetchedDaemonStatus
  const updaterState = fetchedUpdaterState ?? propUpdaterState ?? null

  const desktopVersion =
    versionInfo?.appVersion ?? updaterState?.currentVersion ?? "dev"
  const pinnedEngine = versionInfo?.pinnedEngineVersion ?? "unknown"
  const engineVersion = daemonStatus?.version
    ? formatDaemonVersionLabel(daemonStatus.version) || daemonStatus.version
    : pinnedEngine !== "unknown"
      ? `${pinnedEngine} (bundled)`
      : "offline"
  const installChannel = updaterState
    ? `${updaterState.installMode} · ${updaterState.channel}`
    : "dev"
  const platformLabel = versionInfo
    ? `${versionInfo.platform}/${versionInfo.arch}${versionInfo.electronVersion ? ` · Electron ${versionInfo.electronVersion}` : ""}`
    : "Desktop runtime"
  const isDownloadingUpdate =
    updaterState?.status === "downloading" ||
    updaterState?.status === "verifying"
  const updatePct = Math.max(
    0,
    Math.min(100, updaterState?.progressPct ?? 0)
  )

  const handleCheckUpdates = async () => {
    setChecking(true)
    try {
      const next = await ipcClient.updater.checkNow({ force: true })
      setFetchedUpdaterState(next)
      if (next.status === "error") {
        toast.error(next.error ?? "Failed to check for updates")
      } else if (next.status === "up-to-date") {
        toast.success(`RayuCode Desktop v${next.currentVersion} is up to date`)
      } else if (
        next.status === "available" ||
        next.status === "downloading" ||
        next.status === "ready"
      ) {
        toast.success(
          `Update ${next.latestVersion ?? ""} ${next.status === "ready" ? "ready to install" : "available"}`
        )
      }
    } finally {
      setChecking(false)
    }
  }

  const handleCopyDiagnostics = async () => {
    const lines = [
      `RayuCode Desktop: v${desktopVersion} (${installChannel})`,
      `Rust Engine: ${engineVersion} (pinned ${pinnedEngine})`,
      `Daemon Connected: ${daemonStatus?.connected ? "yes" : "no"} (${daemonStatus?.latencyMs ?? 0} ms)`,
      `Daemon Socket: ${daemonStatus?.socketPath ?? "unknown"}`,
      `Runtime: ${platformLabel}`,
    ]
    const payload = lines.join("\n")
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload)
      }
      setCopied(true)
      toast.success("Copied RayuCode diagnostics")
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error("Could not copy diagnostics to clipboard")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="about-rayucode-dialog"
        className="max-w-[460px] border-premium-hi bg-popover-solid"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[16px] font-semibold text-ink">
            <Cpu className="size-4 text-brand-text" aria-hidden="true" />
            <span>About RayuCode</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-ink">
            Mission-control desktop workspace powered by the shared Rust{" "}
            <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
              rayu
            </code>{" "}
            engine.
          </DialogDescription>
        </DialogHeader>

        <div className="divide-y divide-hairline-soft overflow-hidden rounded-xl border border-hairline bg-pane text-xs">
          <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
            <span className="text-muted-ink">Desktop version</span>
            <span
              data-testid="about-desktop-version"
              className="font-mono font-medium text-ink tabular-nums"
            >
              v{desktopVersion}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
            <span className="text-muted-ink">Rust engine</span>
            <span
              data-testid="about-engine-version"
              className="inline-flex items-center gap-1.5 font-mono font-medium text-ink tabular-nums"
            >
              <span
                aria-hidden="true"
                className={
                  daemonStatus?.connected
                    ? "size-1.5 rounded-full bg-brand"
                    : "size-1.5 rounded-full bg-warn"
                }
              />
              <span>{engineVersion}</span>
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
            <span className="text-muted-ink">Pinned engine</span>
            <span className="font-mono text-body tabular-nums">
              {pinnedEngine}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
            <span className="text-muted-ink">Install channel</span>
            <span className="font-mono text-body">{installChannel}</span>
          </div>
          <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
            <span className="text-muted-ink">Platform</span>
            <span className="font-mono text-body tabular-nums">
              {platformLabel}
            </span>
          </div>
          <div className="flex flex-col gap-1 px-3.5 py-2.5">
            <span className="flex items-center gap-1.5 text-muted-ink">
              <Terminal className="size-3" aria-hidden="true" />
              <span>Daemon socket</span>
            </span>
            <code
              data-testid="about-socket-path"
              className="truncate rounded bg-inset px-2 py-1 font-mono text-[11px] text-body"
            >
              {daemonStatus?.socketPath ?? "Not connected"}
            </code>
          </div>
        </div>

        {isDownloadingUpdate ? (
          <div
            data-testid="about-update-progress"
            className="space-y-1.5 rounded-xl border border-hairline bg-pane px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-ink">
                {updaterState?.status === "verifying"
                  ? `Verifying ${updaterState.latestVersion ?? "update"} SHA-256...`
                  : `Downloading ${updaterState?.latestVersion ?? "update"}...`}
              </span>
              <span className="font-mono text-[11px] text-muted-ink tabular-nums">
                {updatePct}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset">
              <div
                className="h-full rounded-full bg-brand transition-[width]"
                style={{ width: `${updatePct}%` }}
              />
            </div>
          </div>
        ) : updaterState?.status === "ready" ? (
          <div
            data-testid="about-update-ready-notice"
            className="rounded-xl border border-brand/30 bg-brand-soft px-3.5 py-2.5 text-xs text-brand-text"
          >
            <div className="font-medium">
              RayuCode {updaterState.latestVersion ?? "update"} is verified and ready to install.
            </div>
            {!updaterState.canSelfInstall && updaterState.manualCommand ? (
              <code className="mt-1.5 block truncate rounded bg-inset px-2 py-1 font-mono text-[11px] text-ink">
                {updaterState.manualCommand}
              </code>
            ) : null}
          </div>
        ) : updaterState?.status === "error" && updaterState.error ? (
          <div className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2 font-mono text-[11px] text-danger">
            {updaterState.error}
          </div>
        ) : null}

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="about-copy-diagnostics-btn"
            onClick={() => void handleCopyDiagnostics()}
          >
            {copied ? (
              <Check className="size-3.5 text-brand-text" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy diagnostics"}</span>
          </Button>
          <div className="flex items-center gap-2">
            {updaterState?.status === "available" ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="about-download-update-btn"
                onClick={() => {
                  void ipcClient.updater.downloadUpdate().then((next) => {
                    setFetchedUpdaterState(next)
                  })
                }}
              >
                <ArrowDownToLine className="size-3.5" aria-hidden="true" />
                <span>Download {updaterState.latestVersion ?? "update"}</span>
              </Button>
            ) : updaterState?.status === "ready" &&
              updaterState.canSelfInstall ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="about-install-update-btn"
                onClick={() => {
                  void ipcClient.updater
                    .installUpdate({ relaunch: true })
                    .then((next) => {
                      setFetchedUpdaterState(next)
                    })
                }}
              >
                <RotateCw className="size-3.5" aria-hidden="true" />
                <span>Restart &amp; update</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="about-check-updates-btn"
                disabled={
                  checking ||
                  updaterState?.status === "checking" ||
                  isDownloadingUpdate
                }
                onClick={() => void handleCheckUpdates()}
              >
                <RefreshCw
                  className={
                    checking || updaterState?.status === "checking"
                      ? "size-3.5 animate-spin"
                      : "size-3.5"
                  }
                  aria-hidden="true"
                />
                <span>
                  {checking || updaterState?.status === "checking"
                    ? "Checking..."
                    : "Check for updates"}
                </span>
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
