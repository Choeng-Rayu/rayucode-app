import { useQuery } from "@tanstack/react-query";
import {
  ContextCircle,
  SessionContextPanel,
  usePanelFocus,
  useSessionContext,
  type ContextHost,
  type SessionContextPanelProps,
} from "@rayu-dev/rayucode-message-ui";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { callRpc } from "@/lib/rpc-client";

const HOST: ContextHost = {
  ask: async (sessionId, command, args) => {
    const answer = await callRpc("sessions.runtimeCommand", { sessionId, command, args });
    if (!answer.ok) throw new Error(answer.message || "The engine did not answer.");
    return answer.data;
  },
  compact: (sessionId, keep) =>
    callRpc("workspace.compact", { sessionId, ...(keep ? { instructions: keep } : {}) }),
};

export interface ContextPopoverProps
  extends Pick<SessionContextPanelProps, "labelOf" | "turnRunning"> {
  sessionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Puts the focus into the input, for when a command has opened the panel. */
  focusInput: () => void;
  /** An answer to show above the input, such as why nothing was compacted. */
  onAnswer: (answer: { ok: boolean; message: string }) => void;
}

/** The context circle next to the input, and its panel. */
export function ContextPopover({
  sessionId,
  labelOf,
  turnRunning,
  open,
  onOpenChange,
  focusInput,
  onAnswer,
}: ContextPopoverProps) {
  const { onOpenChange: onPopoverOpenChange, ...focus } = usePanelFocus(onOpenChange, focusInput);
  const context = useSessionContext(sessionId, HOST);
  const account = useQuery({
    queryKey: ["shell", "account", "status"],
    queryFn: () => callRpc("settings.account.get"),
    enabled: open,
    staleTime: 30_000,
  });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) context.refresh();
        onPopoverOpenChange(next);
      }}
    >
      <PopoverTrigger asChild>
        <ContextCircle usage={context.usage} />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={12}
        collisionPadding={8}
        {...focus}
        className="rayu-card-bevel max-h-[min(640px,calc(100vh-120px))] w-[min(348px,calc(100vw-24px))] overflow-y-auto rounded-2xl p-4 shadow-rayu-2"
      >
        <SessionContextPanel
          sessionId={sessionId}
          host={HOST}
          labelOf={labelOf}
          turnRunning={turnRunning}
          planUsage={(account.data?.windows ?? []).map((window) => ({
            label: window.label,
            usedPercent: window.usedPercent,
            detail: window.resetCountdown,
          }))}
          onCompactStart={() => onOpenChange(false)}
          onAnswer={onAnswer}
        />
      </PopoverContent>
    </Popover>
  );
}
