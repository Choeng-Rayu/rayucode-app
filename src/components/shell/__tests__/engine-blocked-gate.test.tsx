import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ipcClient, type DaemonStatus } from "@/lib/ipc-client"

import { EngineBlockedGate } from "../EngineBlockedGate"

const status = (blockedBy?: DaemonStatus["blockedBy"]): DaemonStatus => ({
  connected: !blockedBy,
  reconnecting: false,
  socketPath: "",
  version: "",
  latencyMs: 0,
  ...(blockedBy ? { blockedBy } : {}),
})

let tell: (next: DaemonStatus) => void
const page = () => screen.queryByTestId("engine-blocked")

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(ipcClient.daemon, "onStatusChange").mockImplementation((listener) => {
    tell = (next) => act(() => listener(next))
    return () => {}
  })
  render(
    <EngineBlockedGate>
      <p>The app</p>
    </EngineBlockedGate>
  )
})

describe("EngineBlockedGate", () => {
  it("takes the place of the app only while Windows blocks the engine", () => {
    expect(screen.getByText("The app")).toBeTruthy()
    tell(status("smart-app-control"))
    expect(page()).toBeTruthy()
    expect(screen.queryByText("The app")).toBeNull()
    tell(status())
    expect(page()).toBeNull()
    expect(screen.getByText("The app")).toBeTruthy()
  })

  it("stays while the engine starts again, and shows what Windows says then", async () => {
    let finish: (next: DaemonStatus) => void = () => {}
    vi.spyOn(ipcClient.daemon, "launch").mockReturnValue(
      new Promise((resolve) => (finish = resolve))
    )
    tell(status("smart-app-control"))
    fireEvent.click(screen.getByText("Try again"))
    tell(status())
    expect(page()?.dataset.block).toBe("smart-app-control")
    await act(async () => finish(status("restart")))
    expect(page()?.dataset.block).toBe("restart")
  })

  it("opens Windows Security, and can be left", () => {
    const open = vi.spyOn(ipcClient.daemon, "openWindowsSecurity").mockResolvedValue()
    tell(status("smart-app-control"))
    fireEvent.click(screen.getByText("Open Windows Security"))
    expect(open).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText("Continue without it"))
    expect(screen.getByText("The app")).toBeTruthy()
  })
})
