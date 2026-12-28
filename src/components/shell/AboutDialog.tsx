import * as React from "react"
import { formatDaemonVersionLabel } from "@rayu-dev/rayucode-session-core/client"
import { Check, Copy, Cpu, Terminal } from "lucide-react"
import { toast } from "sonner"

import { UpkeepButton } from "@/components/shell/UpkeepButton"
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

/** The percent stands next to the text, so the text does not repeat it. */
function shortProgress(message: string): string {
  return message
    .replace(/\s*—\s*please wait\.*$/, "")
    .replace(/\(\d+%, /, "(")
    .replace(" engine delta ", " engine ")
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
  const [prevOpen, setPrevOpen] = React.useState(open)
  const [copied, setCopied] = React.useState(false)

  if (open !== prevOpen) {
    setPrevOpen(open)
    if (!open) {
      setFetchedVersionInfo(null)
      setFetchedDaemonStatus(null)
    }
  }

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
    const unsubscribeUpdater = ipcClient.updater.onStateChange((state) => {
      if (active) setFetchedUpdaterState(state)
    })
    const unsubscribeDaemon = ipcClient.daemon.onStatusChange((status) => {
      if (active) setFetchedDaemonStatus(status)
    })
    return () => {
      active = false
      unsubscribeUpdater()
      unsubscribeDaemon()
    }
  }, [open, propDaemonStatus, propUpdaterState, propVersionInfo])

  const versionInfo = fetchedVersionInfo ?? propVersionInfo
  const daemonStatus = fetchedDaemonStatus ?? propDaemonStatus
  const updaterState = fetchedUpdaterState ?? propUpdaterState ?? null

  const desktopVersion =
    versionInfo?.appVersion ?? updaterState?.currentVersion ?? "dev"
  const pinnedEngine = versionInfo?.pinnedEngineVersion ?? "unknown"
  const tracksLatestEngine =
    versionInfo?.engineChannel === "latest" ||
    pinnedEngine.toLowerCase() === "latest"
  const managedEngine =
    daemonStatus?.managedEngineVersion ?? versionInfo?.managedEngineVersion
  const bundledEngine = versionInfo?.bundledEngineVersion
  const fallbackEngineVersion =
    managedEngine ??
    bundledEngine ??
    (!tracksLatestEngine && pinnedEngine !== "unknown" ? pinnedEngine : undefined)
  const engineVersion = daemonStatus?.blockedBy
    ? "blocked by Windows"
    : daemonStatus?.version
    ? formatDaemonVersionLabel(daemonStatus.version) || daemonStatus.version
    : fallbackEngineVersion
      ? `${fallbackEngineVersion} (${managedEngine ? "managed" : "bundled"})`
      : "offline"
  const engineChannelLabel = tracksLatestEngine
    ? managedEngine
      ? `latest · managed ${managedEngine}`
      : bundledEngine
        ? `latest · bundled ${bundledEngine}`
        : "latest (auto-update)"
    : pinnedEngine
  const engineUpdate = daemonStatus?.engineUpdate
  const isEngineTransfer =
    engineUpdate?.state === "downloading" ||
    engineUpdate?.state === "verifying" ||
    engineUpdate?.state === "extracting" ||
    engineUpdate?.state === "installing" ||
    engineUpdate?.state === "restarting"
  const engineUpdatePct = Math.max(
    0,
    Math.min(100, engineUpdate?.percent ?? 0)
  )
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

  const handleCopyDiagnostics = async () => {
    const engineMetaSuffix = tracksLatestEngine
      ? `(channel latest${managedEngine ? `, managed ${managedEngine}` : bundledEngine ? `, bundled ${bundledEngine}` : ""})`
      : `(pinned ${pinnedEngine})`
    const lines = [
      `RayuCode Desktop: v${desktopVersion} (${installChannel})`,
      `Rust Engine: ${engineVersion} ${engineMetaSuffix}`,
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
            <span className="text-muted-ink">
              {tracksLatestEngine ? "Engine channel" : "Pinned engine"}
            </span>
            <span
              data-testid="about-engine-channel"
              className="font-mono text-body tabular-nums"
            >
              {engineChannelLabel}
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

        {isEngineTransfer ? (
          <div
            data-testid="about-engine-update-progress"
            className="space-y-1.5 rounded-xl border border-hairline bg-pane px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate font-medium text-ink">
                {engineUpdate?.message
                  ? shortProgress(engineUpdate.message)
                  : `Updating Rust engine ${engineUpdate?.latestVersion ?? ""}...`}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-muted-ink tabular-nums">
                {engineUpdatePct}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset">
              <div
                className="h-full rounded-full bg-brand transition-[width]"
                style={{ width: `${engineUpdatePct}%` }}
              />
            </div>
          </div>
        ) : engineUpdate?.state === "pending_restart" && engineUpdate.message ? (
          <div className="rounded-xl border border-brand/30 bg-brand-soft px-3.5 py-2.5 text-xs text-brand-text">
            {engineUpdate.message}
          </div>
        ) : engineUpdate?.state === "error" && engineUpdate.error ? (
          <div className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2 font-mono text-[11px] wrap-anywhere text-danger">
            {engineUpdate.error}
          </div>
        ) : null}

        {isDownloadingUpdate ? (
          <div
            data-testid="about-update-progress"
            className="space-y-1.5 rounded-xl border border-hairline bg-pane px-3.5 py-2.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate font-medium text-ink">
                {updaterState?.status === "verifying"
                  ? `Verifying ${updaterState.latestVersion ?? "update"} SHA-256...`
                  : `Downloading ${updaterState?.latestVersion ?? "update"}...`}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-muted-ink tabular-nums">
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
          <div className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2 font-mono text-[11px] wrap-anywhere text-danger">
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
          <UpkeepButton
            daemon={daemonStatus}
            updater={updaterState}
            onDaemon={setFetchedDaemonStatus}
            onUpdater={setFetchedUpdaterState}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
