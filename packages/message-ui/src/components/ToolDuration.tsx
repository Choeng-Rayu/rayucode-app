import { formatToolDuration, readToolDurationMs } from "../helpers/tool-telemetry";

export function ToolDuration({ durationMs }: { durationMs?: number }) {
  const duration = readToolDurationMs(durationMs);
  if (duration === undefined) return null;
  return (
    <span className="shrink-0 text-[11px] text-muted-ink tabular-nums" title="Execution time">
      <span aria-hidden="true">· </span>{formatToolDuration(duration)}
    </span>
  );
}
