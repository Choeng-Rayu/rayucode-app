import * as React from "react"

export type AnimatedPresencePhase = "unmounted" | "opening" | "open" | "closing"

const IS_TEST_ENV =
  typeof import.meta !== "undefined" &&
  (import.meta as { env?: { MODE?: string } }).env?.MODE === "test"

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false
  if (document.documentElement.getAttribute("data-reduce-motion") === "true") {
    return true
  }
  return Boolean(
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  )
}

/**
 * Coordinates smooth CSS slide-in / slide-out mount lifecycles while keeping
 * unit tests deterministic and respecting reduced-motion preferences.
 */
export function useAnimatedPresence(
  open: boolean,
  durationMs = 180,
  options?: { forceAnimate?: boolean }
): {
  mounted: boolean
  visible: boolean
  phase: AnimatedPresencePhase
} {
  const instant =
    !options?.forceAnimate && (IS_TEST_ENV || prefersReducedMotion())
  const [prevOpen, setPrevOpen] = React.useState(open)
  const [phase, setPhase] = React.useState<AnimatedPresencePhase>(() =>
    open ? "open" : "unmounted"
  )

  if (open !== prevOpen) {
    setPrevOpen(open)
    if (instant) {
      setPhase(open ? "open" : "unmounted")
    } else if (open) {
      setPhase((prev) => (prev === "open" ? "open" : "opening"))
    } else {
      setPhase((prev) => (prev === "unmounted" ? "unmounted" : "closing"))
    }
  }

  React.useEffect(() => {
    if (instant) return
    if (phase === "opening") {
      let innerRaf = 0
      const outerRaf = window.requestAnimationFrame(() => {
        innerRaf = window.requestAnimationFrame(() => {
          setPhase("open")
        })
      })
      return () => {
        window.cancelAnimationFrame(outerRaf)
        if (innerRaf) window.cancelAnimationFrame(innerRaf)
      }
    }
    if (phase === "closing") {
      const timer = window.setTimeout(() => {
        setPhase("unmounted")
      }, durationMs)
      return () => {
        window.clearTimeout(timer)
      }
    }
  }, [durationMs, instant, phase])

  if (instant) {
    return {
      mounted: open,
      visible: open,
      phase: open ? "open" : "unmounted",
    }
  }

  return {
    mounted: phase !== "unmounted",
    visible: phase === "open",
    phase,
  }
}
