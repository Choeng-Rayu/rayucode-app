import * as React from "react";
import { Check, CircleDashed, Clock3, Hand, Pause, TriangleAlert } from "lucide-react";

import { cn } from "../../helpers/cn";
import { RayuProcessingMark } from "../../helpers/RayuProcessingMark";
import type { AgentNow, AgentTone } from "../agents";
import { Clock } from "../clock";

/** The animal of an agent in a small tile. You and other people have a letter. */
export function AgentMark({
  mark,
  isMain = false,
  className,
}: {
  mark: { text: string; isAnimal: boolean };
  isMain?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="agent-mark"
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-[9px] border leading-none select-none",
        mark.isAnimal ? "text-[15px]" : "text-[12px] font-semibold",
        isMain
          ? "border-brand/40 bg-brand-softer text-brand-text"
          : "border-hairline bg-pane text-muted-ink",
        className,
      )}
    >
      {mark.text}
    </span>
  );
}

export const TONE_TEXT: Readonly<Record<AgentTone, string>> = {
  you: "text-warn",
  working: "text-body",
  waiting: "text-muted-ink",
  done: "text-muted-ink",
  bad: "text-danger",
  idle: "text-muted-ink",
};

/** The state as a sign. The words next to it say the same, so screen readers skip it. */
export function ToneSign({ tone, className }: { tone: AgentTone; className?: string }) {
  const size = cn("size-3.5 shrink-0", className);
  switch (tone) {
    case "working":
      return <RayuProcessingMark className={size} />;
    case "you":
      return <Hand className={cn(size, "text-warn")} aria-hidden="true" />;
    case "waiting":
      return <Clock3 className={cn(size, "text-muted-ink")} aria-hidden="true" />;
    case "done":
      return <Check className={cn(size, "text-brand-text")} aria-hidden="true" />;
    case "bad":
      return <TriangleAlert className={cn(size, "text-danger")} aria-hidden="true" />;
    case "idle":
      return <CircleDashed className={cn(size, "text-faint")} aria-hidden="true" />;
  }
}

export function PausedSign({ className }: { className?: string }) {
  return <Pause className={cn("size-3.5 shrink-0 text-muted-ink", className)} aria-hidden="true" />;
}

/** "Reading README.md, 11 s" */
export function NowWords({ now }: { now: AgentNow }) {
  return (
    <span className="flex min-w-0">
      <span className="min-w-0 truncate">{now.text}</span>
      {now.sinceMs !== undefined && (
        <span className="shrink-0 whitespace-pre tabular-nums">
          {", "}
          <Clock sinceMs={now.sinceMs} />
        </span>
      )}
    </span>
  );
}

/** One line of text. Code in it keeps its look, everything else is plain. */
export function CodeLine({ text }: { text: string }) {
  return text.split(/(`[^`]+`)/).map((part, index) =>
    part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
      <code key={index} className="rounded-[5px] bg-inset px-1 py-px font-mono text-[0.92em] text-ink">
        {part.slice(1, -1)}
      </code>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    ),
  );
}

/** Tasks that are done, as a thin bar with the numbers behind it. */
export function ProgressLine({
  done,
  total,
  className,
}: {
  done: number;
  total: number;
  className?: string;
}) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <span
        role="progressbar"
        aria-label="Tasks done"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-[3px] min-w-8 flex-1 overflow-hidden rounded-full bg-hairline"
      >
        <span
          className="block h-full rounded-full bg-brand transition-[width] duration-150 motion-reduce:transition-none"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
      <span className="shrink-0 text-[11px] text-muted-ink tabular-nums">
        {done} of {total}
      </span>
    </span>
  );
}

export const IconButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }
>(function IconButton({ label, className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cn(
        "grid size-7 shrink-0 cursor-pointer place-items-center rounded-[8px] text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-45",
        className,
      )}
    />
  );
});
