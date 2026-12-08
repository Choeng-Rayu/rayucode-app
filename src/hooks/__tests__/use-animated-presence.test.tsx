import "@testing-library/jest-dom/vitest"
import { act, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useAnimatedPresence } from "../use-animated-presence"

function AnimatedProbe({
  open,
  forceAnimate = false,
}: {
  open: boolean
  forceAnimate?: boolean
}) {
  const { mounted, visible, phase } = useAnimatedPresence(open, 180, {
    forceAnimate,
  })
  if (!mounted) return null
  return (
    <div
      data-testid="animated-probe"
      data-visible={visible ? "true" : "false"}
      data-phase={phase}
    >
      Panel
    </div>
  )
}

describe("useAnimatedPresence", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("mounts and unmounts deterministically in test mode by default", () => {
    const { rerender } = render(<AnimatedProbe open={false} />)
    expect(screen.queryByTestId("animated-probe")).not.toBeInTheDocument()

    rerender(<AnimatedProbe open={true} />)
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-phase",
      "open"
    )

    rerender(<AnimatedProbe open={false} />)
    expect(screen.queryByTestId("animated-probe")).not.toBeInTheDocument()
  })

  it("transitions smoothly through opening -> open and closing -> unmounted when animated", () => {
    const rafCallbacks: FrameRequestCallback[] = []
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })
    const cancelSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => {})

    const { rerender } = render(<AnimatedProbe open={false} forceAnimate />)
    expect(screen.queryByTestId("animated-probe")).not.toBeInTheDocument()

    // Slide in: starts in opening phase
    rerender(<AnimatedProbe open={true} forceAnimate />)
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-phase",
      "opening"
    )
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-visible",
      "false"
    )

    // Two animation frames settle into open
    act(() => {
      const first = rafCallbacks.shift()
      first?.(16)
    })
    act(() => {
      const second = rafCallbacks.shift()
      second?.(32)
    })
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-phase",
      "open"
    )
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-visible",
      "true"
    )

    // Slide out: stays mounted in closing phase until durationMs elapses
    rerender(<AnimatedProbe open={false} forceAnimate />)
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-phase",
      "closing"
    )
    expect(screen.getByTestId("animated-probe")).toHaveAttribute(
      "data-visible",
      "false"
    )

    act(() => {
      vi.advanceTimersByTime(180)
    })
    expect(screen.queryByTestId("animated-probe")).not.toBeInTheDocument()

    rafSpy.mockRestore()
    cancelSpy.mockRestore()
  })
})
