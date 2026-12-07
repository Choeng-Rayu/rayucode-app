import * as React from "react";

function formatElapsedSeconds(seconds: number): string {
  const safe = Math.max(1, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export interface LiveElapsedClockProps {
  /** Immutable epoch ms when the live turn started. */
  startedAtMs?: number;
  isLive?: boolean;
  /** Static duration label fallback (and final duration once settled). */
  fallback: string;
}

/**
 * Leaf-isolated 1-second timer so live elapsed ticks only re-render this single
 * text node instead of cloning the live turn in Zustand and reconciling the
 * entire TurnView / WorkTrace / EditorialMarkdown tree every second.
 */
export const LiveElapsedClock = React.memo(function LiveElapsedClock({
  startedAtMs,
  isLive = false,
  fallback,
}: LiveElapsedClockProps) {
  const canTick =
    Boolean(isLive) &&
    typeof startedAtMs === "number" &&
    Number.isFinite(startedAtMs) &&
    startedAtMs > 0;

  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  React.useEffect(() => {
    if (!canTick) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => clearInterval(timer);
  }, [canTick, startedAtMs]);

  if (!canTick || !startedAtMs) {
    return <>{fallback || "1s"}</>;
  }

  const elapsedSec = Math.max(1, Math.floor((nowMs - startedAtMs) / 1000));
  return <>{formatElapsedSeconds(elapsedSec)}</>;
});
