import { describe, expect, it } from "vitest"

import type { RayuAuthState } from "@/lib/ipc-client"
import { planUsageWindows } from "@/lib/plan-usage"

const NOW = 1_800_000_000_000
const account = (credits: Partial<NonNullable<RayuAuthState["credits"]>>) =>
  ({
    signedIn: true,
    credits: {
      creditsPer5h: 200,
      windowUsedCredits: 50,
      windowResetSeconds: 3_700,
      creditsPerWeek: 1_000,
      weekUsedCredits: 875,
      weekResetSeconds: 200_000,
      creditsPerPeriod: 4_000,
      usedCredits: 1,
      resetSeconds: 1,
      fetchedAt: NOW - 100_000,
      limitMode: "gated",
      ...credits,
    },
  }) as unknown as RayuAuthState
const labels = (state: RayuAuthState | null) =>
  planUsageWindows(state, NOW).map((w) => [w.id, w.pctLeft, w.valueLabel, w.resetLabel])

describe("plan usage", () => {
  it("tells what is left of each limit and when it starts again", () => {
    expect(labels(account({}))).toEqual([
      ["5h", 75, "75% left", "Resets in 1h 0m"],
      ["weekly", 12.5, "12.5% left", "Resets in 2d 7h"],
      ["monthly", 100, "100% left", "Resets soon"],
    ])
  })

  it("does not pace a plan that uses all credits", () => {
    expect(labels(account({ limitMode: "full_credits" }))).toEqual([
      ["5h", 100, "Bypassed", null],
      ["weekly", 100, "Bypassed", null],
      ["monthly", 100, "100% left", "Resets soon"],
    ])
    expect(labels(account({ limitMode: "unlimited" }))[0]).toEqual(["5h", 100, "Unlimited", null])
  })

  it("claims nothing when signed out or when the plan does not tell", () => {
    expect(labels(null)).toEqual([
      ["5h", null, "—", null],
      ["weekly", null, "—", null],
    ])
    expect(labels(account({ creditsPer5h: null, creditsPerPeriod: null }))[0].slice(1, 3)).toEqual([null, "—"])
  })
})
