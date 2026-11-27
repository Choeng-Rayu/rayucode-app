import * as React from "react"
import {
  ArrowDownToLine,
  CheckCircle2,
  Copy,
  FolderOpen,
  RefreshCw,
  RotateCw,
  X,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { ipcClient, type DesktopUpdateState } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

function formatMegabytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "0 MB"
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function UpdateBanner() {
  const [state, setState] = React.useState<DesktopUpdateState | null>(null)
  const [copiedCommand, setCopiedCommand] = React.useState(false)

  React.useEffect(() => {
    let active = true
    void ipcClient.updater.getState().then((next) => {
      if (active) setState(next)
    })
    const unsubscribe = ipcClient.updater.onStateChange((next) => {
      if (active) setState(next)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  if (!state) {
    return null
  }

  if (
    state.status === "idle" ||
    state.status === "checking" ||
    state.status === "up-to-date"
  ) {
    return null
  }

  if (
    state.latestVersion &&
    state.dismissedVersion === state.latestVersion &&
    state.status !== "installing" &&
    state.status !== "error"
  ) {
    return null
  }

  const versionLabel = state.latestVersion ?? "update"
  const pct =
    typeof state.progressPct === "number"
      ? Math.max(0, Math.min(100, state.progressPct))
      : state.totalBytes && state.downloadedBytes
        ? Math.min(
            100,
            Math.round((state.downloadedBytes / state.totalBytes) * 100)
          )
        : 0

  const isError = state.status === "error"
  const isDownloading =
    state.status === "downloading" || state.status === "verifying"

  const handleCopyCommand = () => {
    if (!state.manualCommand) return
    void navigator.clipboard?.writeText(state.manualCommand).then(
      () => {
        setCopiedCommand(true)
        setTimeout(() => setCopiedCommand(false), 2000)
      },
      () => {}
    )
  }

  return (
    <div
      data-testid="desktop-update-banner"
      role="status"
      aria-live="polite"
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-1.5 text-xs",
        isError
          ? "border-danger/30 bg-danger-soft text-danger"
          : "border-brand/30 bg-brand-soft text-brand-text"
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {isDownloading ? (
          <RefreshCw className="size-3.5 shrink-0 animate-spin" />
        ) : state.status === "ready" ? (
          <CheckCircle2 className="size-3.5 shrink-0" />
        ) : (
          <ArrowDownToLine className="size-3.5 shrink-0" />
        )}

        <span className="truncate font-medium">
          {state.status === "downloading"
            ? `Downloading RayuCode ${versionLabel}...`
            : state.status === "verifying"
              ? `Verifying RayuCode ${versionLabel} SHA-256...`
              : state.status === "ready"
                ? `RayuCode ${versionLabel} ready (SHA-256 verified)`
                : state.status === "installing"
                  ? `Installing RayuCode ${versionLabel} and restarting...`
                  : state.status === "available"
                    ? `RayuCode ${versionLabel} is available`
                    : `Desktop update error: ${state.error ?? "Update failed"}`}
        </span>

        {isDownloading ? (
          <div className="flex items-center gap-2">
            <div className="h-1.5 w-24 overflow-hidden rounded-full bg-inset">
              <div
                className="h-full rounded-full bg-brand transition-[width]"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="font-mono text-[11px] tabular-nums text-muted-ink">
              {pct}%
              {state.totalBytes
                ? ` · ${formatMegabytes(state.downloadedBytes)} / ${formatMegabytes(state.totalBytes)}`
                : ""}
            </span>
          </div>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        {state.status === "available" ? (
          <Button
            type="button"
            size="xs"
            data-testid="update-banner-download-btn"
            onClick={() => {
              void ipcClient.updater.downloadUpdate()
            }}
          >
            Download update
          </Button>
        ) : null}

        {state.status === "ready" && state.canSelfInstall ? (
          <Button
            type="button"
            size="xs"
            data-testid="update-banner-install-btn"
            onClick={() => {
              void ipcClient.updater.installUpdate({ relaunch: true })
            }}
          >
            <RotateCw className="size-3" />
            Restart &amp; update
          </Button>
        ) : null}

        {state.status === "ready" && !state.canSelfInstall ? (
          <>
            {state.manualCommand ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="update-banner-copy-cmd-btn"
                onClick={handleCopyCommand}
              >
                <Copy className="size-3" />
                {copiedCommand ? "Copied" : "Copy install command"}
              </Button>
            ) : null}
            {state.downloadedPath ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="update-banner-reveal-btn"
                onClick={() => {
                  if (state.downloadedPath) {
                    void ipcClient.native.revealInFinder(state.downloadedPath)
                  }
                }}
              >
                <FolderOpen className="size-3" />
                Reveal package
              </Button>
            ) : null}
          </>
        ) : null}

        {isError ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="update-banner-retry-btn"
            onClick={() => {
              void ipcClient.updater.checkNow({ force: true })
            }}
          >
            Retry
          </Button>
        ) : null}

        {state.status !== "installing" ? (
          <button
            type="button"
            data-testid="update-banner-dismiss-btn"
            aria-label="Dismiss update notice"
            onClick={() => {
              void ipcClient.updater.dismissUpdate(state.latestVersion)
            }}
            className="inline-flex size-5 items-center justify-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
