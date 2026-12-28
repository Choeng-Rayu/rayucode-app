import { ArrowRight, RotateCw } from "lucide-react";
import { toast } from "sonner";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppStore } from "@/lib/app-store";
import { callRpc } from "@/lib/rpc-client";
import { cn } from "@/lib/utils";

/**
 * VS Code has installed a newer version of RayuCode. It runs after the extensions of
 * the window restart. The engine is a program of its own, so all chats go on.
 */
export function RestartToUpdate({
  isSmall = false,
  className,
}: {
  isSmall?: boolean;
  className?: string;
}) {
  const version = useAppStore((s) => s.daemonStatus.newerExtension);
  if (!version) return null;

  const hint = `RayuCode ${version} is installed. This restarts the extensions of this window. Your chats go on.`;
  const restart = () =>
    void callRpc("extension.restart").catch(() =>
      toast.error("That did not work. Please reload the window of VS Code."),
    );

  if (isSmall) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Restart to update"
            data-testid="restart-to-update"
            onClick={restart}
            className={cn(
              "relative grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              className,
            )}
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-brand" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-[240px]">
          Restart to update. {hint}
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <button
      type="button"
      title={hint}
      data-testid="restart-to-update"
      onClick={restart}
      className={cn(
        "flex shrink-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-hairline bg-pane px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:border-premium hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        className,
      )}
    >
      Restart to update
      <ArrowRight className="size-3.5 text-muted-ink" aria-hidden="true" />
    </button>
  );
}
