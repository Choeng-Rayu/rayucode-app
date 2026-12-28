import "@testing-library/jest-dom/vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ipcClient, type DesktopUpdateState } from "@/lib/ipc-client"

import { RestartToUpdate } from "../RestartToUpdate"
import { UpdateBanner } from "../UpdateBanner"

describe("UpdateBanner", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("stays hidden when updater is idle or up-to-date", async () => {
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "up-to-date",
      currentVersion: "0.1.0-preview.5",
      channel: "preview",
      autoUpdateEnabled: true,
      installMode: "mac-app",
      canSelfInstall: true,
    })
    vi.spyOn(ipcClient.updater, "onStateChange").mockReturnValue(() => {})

    await act(async () => {
      render(<UpdateBanner />)
    })

    expect(screen.queryByTestId("desktop-update-banner")).not.toBeInTheDocument()
  })

  const update = (more: Partial<DesktopUpdateState>): DesktopUpdateState => ({
    status: "downloading",
    currentVersion: "0.1.57",
    latestVersion: "v0.2.0",
    channel: "stable",
    autoUpdateEnabled: true,
    installMode: "mac-app",
    canSelfInstall: true,
    ...more,
  })
  const listen = (first: DesktopUpdateState) => {
    let tell: (state: DesktopUpdateState) => void = () => {}
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue(first)
    vi.spyOn(ipcClient.updater, "onStateChange").mockImplementation((cb) => {
      tell = cb
      return () => {}
    })
    return (state: DesktopUpdateState) => act(async () => tell(state))
  }

  it("shows the progress only when the user gets the update by hand", async () => {
    const tell = listen(update({ progressPct: 50 }))
    await act(async () => void render(<UpdateBanner />))
    expect(screen.queryByTestId("desktop-update-banner")).toBeNull()
    await tell(update({ progressPct: 50, autoUpdateEnabled: false }))
    const banner = screen.getByTestId("desktop-update-banner")
    expect(banner).toHaveTextContent("Downloading RayuCode v0.2.0...")
    expect(banner).toHaveTextContent("50%")
    // The side bar offers the restart.
    await tell(update({ status: "ready", autoUpdateEnabled: false }))
    expect(screen.queryByTestId("desktop-update-banner")).toBeNull()
  })

  it("offers the restart in the side bar once an update is ready", async () => {
    const tell = listen(update({}))
    const install = vi.spyOn(ipcClient.updater, "installUpdate").mockResolvedValue(update({ status: "installing" }))
    await act(async () => void render(<RestartToUpdate />))
    expect(screen.queryByTestId("restart-to-update")).toBeNull()
    await tell(update({ status: "ready", canSelfInstall: false }))
    expect(screen.queryByTestId("restart-to-update")).toBeNull()
    await tell(update({ status: "ready" }))
    const row = screen.getByRole("button", { name: "Restart to update" })
    expect(row).toHaveAttribute("title", "RayuCode 0.2.0 is ready")
    fireEvent.click(row)
    expect(install).toHaveBeenCalledWith({ relaunch: true })
  })

  it("explains a failed update in plain words and keeps the raw error behind Details", async () => {
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "error",
      error: "EISDIR: illegal operation on a directory",
      currentVersion: "0.1.38",
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "mac-app",
      canSelfInstall: true,
    })
    vi.spyOn(ipcClient.updater, "onStateChange").mockReturnValue(() => {})
    await act(async () => {
      render(<UpdateBanner />)
    })
    const banner = screen.getByTestId("desktop-update-banner")
    expect(banner).toHaveTextContent("Couldn't update RayuCode")
    expect(banner).not.toHaveTextContent("EISDIR")
    fireEvent.click(screen.getByTestId("update-banner-details-btn"))
    expect(banner).toHaveTextContent("EISDIR")
  })
})
