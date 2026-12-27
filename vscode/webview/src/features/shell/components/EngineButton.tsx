import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Play, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useAppStore } from "@/lib/app-store";
import { callRpc } from "@/lib/rpc-client";
import { cn } from "@/lib/utils";

/** The one thing that helps right now: start or install the engine, or look for a new version. */
export function useEngineStep() {
  const status = useAppStore((s) => s.daemonStatus);
  const setDaemonStatus = useAppStore((s) => s.setDaemonStatus);
  const queryClient = useQueryClient();
  const [isRunning, setRunning] = React.useState(false);
  const isOn = status.state === "connected";
  const isLoading =
    status.state === "downloading" ||
    (status.downloadPhase !== undefined && status.downloadPhase !== "starting");

  const run = async () => {
    setRunning(true);
    try {
      let next = await callRpc(isOn ? "daemon.updateEngine" : "daemon.restart");
      // It is missing or broken: get a new one.
      if (!isOn && next.state !== "connected" && !next.blockedBy) {
        next = await callRpc("daemon.updateEngine");
      }
      setDaemonStatus(next);
      queryClient.setQueryData(["daemon", "status"], next);
      if (next.blockedBy) return;
      if (next.state !== "connected") {
        toast.error(next.error ?? "The engine did not start. Please try again.");
      } else if (!isOn) {
        toast.success("The engine runs");
      } else {
        toast.success(next.statusMessage ?? "The engine is up to date");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That did not work. Please try again.");
    } finally {
      setRunning(false);
    }
  };

  const percent = status.downloadProgress === undefined ? "..." : ` ${status.downloadProgress}%`;
  const label = isLoading
    ? `${isOn ? "Updating" : "Installing"}${percent}`
    : isRunning
      ? isOn
        ? "Checking..."
        : "Starting..."
      : isOn
        ? "Check for updates"
        : "Start engine";
  return { label, isOn, isBusy: isRunning || isLoading, run };
}

export function EngineButton({
  className,
  variant = "primary",
}: Pick<React.ComponentProps<typeof Button>, "className" | "variant">) {
  const { label, isOn, isBusy, run } = useEngineStep();
  const Icon = isBusy || isOn ? RefreshCw : Play;
  return (
    <Button
      type="button"
      variant={variant}
      size="xs"
      disabled={isBusy}
      onClick={() => void run()}
      data-testid="engine-btn"
      className={className}
    >
      <Icon className={cn("size-3", isBusy && "animate-spin")} aria-hidden="true" />
      <span className="tabular-nums">{label}</span>
    </Button>
  );
}
