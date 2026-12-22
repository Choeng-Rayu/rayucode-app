import "@testing-library/jest-dom/vitest"
import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ipcClient, type DaemonStatus } from "@/lib/ipc-client"

import { DaemonBanner } from "../DaemonBanner"

describe("DaemonBanner", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("stays quiet for a short reconnect and speaks up when it takes long", () => {
    let emit: (status: DaemonStatus) => void = () => {}
    vi.spyOn(ipcClient.daemon, "getStatus").mockReturnValue(new Promise(() => {}))
    vi.spyOn(ipcClient.daemon, "onStatusChange").mockImplementation((cb) => {
      emit = cb
      return () => {}
    })
    const send = (reconnect?: { attempt: number; exhausted: boolean }) =>
      act(() => emit({ reconnect } as DaemonStatus))
    render(<DaemonBanner />)

    send({ attempt: 1, exhausted: false })
    act(() => void vi.advanceTimersByTime(3_000))
    expect(screen.queryByTestId("daemon-banner")).not.toBeInTheDocument()
    send(undefined)
    act(() => void vi.advanceTimersByTime(5_000))
    expect(screen.queryByTestId("daemon-banner")).not.toBeInTheDocument()

    send({ attempt: 1, exhausted: false })
    act(() => void vi.advanceTimersByTime(4_000))
    expect(screen.getByTestId("daemon-banner")).toHaveTextContent("Reconnecting to Rayu...")
    send({ attempt: 3, exhausted: false })
    expect(screen.getByTestId("daemon-banner")).toHaveTextContent("Try 3 of 10")
    send({ attempt: 10, exhausted: true })
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument()
  })
})
