import type { RayuAuthState } from "@/lib/ipc-client"

/** One of the limits of the plan, such as the 5-hour window. */
export interface PlanUsageWindow {
  id: "5h" | "weekly" | "monthly"
  label: string
  /** How much is left. `null` if the plan does not tell. */
  pctLeft: number | null
  valueLabel: string
  resetLabel: string | null
}

type LimitMode = NonNullable<RayuAuthState["credits"]>["limitMode"]

function resetCountdown(
  resetSeconds?: number,
  fetchedAt?: number,
  nowMs?: number
): string | null {
  if (!resetSeconds || resetSeconds <= 0) return null
  const elapsedSec =
    fetchedAt && nowMs ? Math.max(0, Math.floor((nowMs - fetchedAt) / 1000)) : 0
  const remaining = Math.max(0, Math.round(resetSeconds - elapsedSec))
  if (remaining <= 0) return "Resets soon"
  const days = Math.floor(remaining / 86400)
  const hours = Math.floor((remaining % 86400) / 3600)
  const mins = Math.floor((remaining % 3600) / 60)
  if (days > 0) return `Resets in ${days}d ${hours}h`
  if (hours > 0) return `Resets in ${hours}h ${mins}m`
  return `Resets in ${Math.max(1, mins)}m`
}

function pctLeft(
  cap: number | null | undefined,
  used: number | undefined,
  limitMode: LimitMode,
  isPacingWindow: boolean
): number | null {
  if (limitMode === "unlimited" || (isPacingWindow && limitMode === "full_credits")) {
    return 100
  }
  if (!cap || cap <= 0) return null
  const left = Math.max(0, cap - (used ?? 0))
  return Math.max(0, Math.min(100, Math.round((left / cap) * 1000) / 10))
}

function pctLeftLabel(
  pct: number | null,
  limitMode: LimitMode,
  isPacingWindow: boolean
): string {
  if (limitMode === "unlimited") return "Unlimited"
  if (isPacingWindow && limitMode === "full_credits") return "Bypassed"
  if (pct == null) return "—"
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}% left`
}

/** The limits of the plan, with what is left of each. */
export function planUsageWindows(
  authState: RayuAuthState | null,
  nowMs: number
): PlanUsageWindow[] {
  const signedIn = Boolean(authState?.signedIn)
  const credits = authState?.credits ?? null
  const limitMode = credits?.limitMode
  const window = (
    id: PlanUsageWindow["id"],
    label: string,
    cap: number | null | undefined,
    used: number | undefined,
    resetSeconds: number | undefined
  ): PlanUsageWindow => {
    const isPacingWindow = id !== "monthly"
    const pct = signedIn ? pctLeft(cap, used, limitMode, isPacingWindow) : null
    const resets =
      signedIn &&
      limitMode !== "unlimited" &&
      !(isPacingWindow && limitMode === "full_credits")
    return {
      id,
      label,
      pctLeft: pct,
      valueLabel: signedIn ? pctLeftLabel(pct, limitMode, isPacingWindow) : "—",
      resetLabel: resets
        ? resetCountdown(resetSeconds, credits?.fetchedAt, nowMs)
        : null,
    }
  }
  return [
    window(
      "5h",
      "5h session window",
      credits?.creditsPer5h,
      credits?.windowUsedCredits,
      credits?.windowResetSeconds
    ),
    window(
      "weekly",
      "Weekly limit",
      credits?.creditsPerWeek,
      credits?.weekUsedCredits,
      credits?.weekResetSeconds
    ),
    ...(credits?.creditsPerPeriod && credits.creditsPerPeriod > 0
      ? [
          window(
            "monthly",
            "Monthly allowance",
            credits.creditsPerPeriod,
            credits.usedCredits,
            credits.resetSeconds
          ),
        ]
      : []),
  ]
}
