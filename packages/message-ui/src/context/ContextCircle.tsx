import type { ComponentProps } from "react";

import { cn } from "../helpers/cn";
import { compactsSoon, contextPercent, type ContextUsage } from "./context-usage";

const RADIUS = 6.5;
const AROUND = 2 * Math.PI * RADIUS;

/**
 * How full the context is, next to the input. A click opens the
 * {@link ContextPanel}, so it is the trigger of a popover of the app.
 */
export function ContextCircle({
  usage,
  className,
  ...props
}: ComponentProps<"button"> & { usage: ContextUsage | null }) {
  const percent = usage ? contextPercent(usage) : 0;
  const shown = usage ? `${Math.round(percent)}%` : "";
  const soon = usage !== null && compactsSoon(usage);
  return (
    <button
      type="button"
      data-testid="context-circle"
      aria-label={usage ? `Context: ${shown} used` : "Context"}
      title={usage ? `Context: ${shown} used` : "Context"}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-1.5 py-[5px] text-xs font-medium whitespace-nowrap text-body transition-all outline-none select-none hover:border-premium hover:bg-active hover:text-ink focus-visible:border-premium data-[state=open]:border-premium data-[state=open]:bg-active data-[state=open]:text-ink disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <svg viewBox="0 0 16 16" className="size-4 shrink-0 -rotate-90" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r={RADIUS}
          fill="none"
          strokeWidth="2.5"
          className="stroke-hairline-strong"
        />
        <circle
          cx="8"
          cy="8"
          r={RADIUS}
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={`${(Math.min(percent, 100) / 100) * AROUND} ${AROUND}`}
          className={cn(
            "transition-[stroke-dasharray] duration-300",
            percent < 0.5 && "opacity-0",
            soon ? "stroke-warn" : "stroke-brand",
          )}
        />
      </svg>
      <span className={cn("tabular-nums @max-[420px]/composer:hidden group-data-running/row:@max-[480px]/composer:hidden", soon && "text-warn")}>
        {shown}
      </span>
    </button>
  );
}
