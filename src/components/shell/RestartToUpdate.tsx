import { ArrowRight, RotateCw } from "lucide-react"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useUpdaterState } from "@/hooks/use-updater-state"
import { ipcClient } from "@/lib/ipc-client"

/**
 * An update is ready. It also installs when the app quits, so this only offers it.
 * The app asks before it restarts if something would end, see QuitDialog.
 */
export function RestartToUpdate({ isSmall = false }: { isSmall?: boolean }) {
  const updater = useUpdaterState()
  if (updater?.status !== "ready" || !updater.canSelfInstall) return null

  const version = updater.latestVersion?.replace(/^v/, "")
  const hint = version ? `RayuCode ${version} is ready` : "An update is ready"
  const restart = () => void ipcClient.updater.installUpdate({ relaunch: true })

  if (isSmall) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Restart to update"
            data-testid="restart-to-update"
            onClick={restart}
            className="relative grid size-9 cursor-pointer place-items-center rounded-[10px] text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <RotateCw className="size-4" aria-hidden="true" />
            <span aria-hidden="true" className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-brand" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">Restart to update. {hint}.</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <button
      type="button"
      title={hint}
      data-testid="restart-to-update"
      onClick={restart}
      className="mt-1.5 flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-hairline bg-pane px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:border-premium hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      Restart to update
      <ArrowRight className="size-3.5 text-muted-ink" aria-hidden="true" />
    </button>
  )
}
