import "@testing-library/jest-dom/vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ipcClient, type DesktopUpdateState } from "@/lib/ipc-client"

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

  it("renders download progress bar and offers Restart now or Later when it is ready", async () => {
    let listener: ((state: DesktopUpdateState) => void) | null = null

    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "downloading",
      currentVersion: "0.1.0-preview.5",
      latestVersion: "v0.2.0",
      assetName: "RayuCode-0.2.0-mac-arm64.zip",
      downloadedBytes: 50 * 1024 * 1024,
      totalBytes: 100 * 1024 * 1024,
      progressPct: 50,
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "mac-app",
      canSelfInstall: true,
    })
    vi.spyOn(ipcClient.updater, "onStateChange").mockImplementation((cb) => {
      listener = cb
      return () => {}
    })
    const installSpy = vi
      .spyOn(ipcClient.updater, "installUpdate")
      .mockResolvedValue({
        status: "installing",
        currentVersion: "0.1.0-preview.5",
        latestVersion: "v0.2.0",
        channel: "stable",
        autoUpdateEnabled: true,
        installMode: "mac-app",
        canSelfInstall: true,
      })
    const dismissSpy = vi
      .spyOn(ipcClient.updater, "dismissUpdate")
      .mockResolvedValue({
        status: "ready",
        currentVersion: "0.1.0-preview.5",
        latestVersion: "v0.2.0",
        dismissedVersion: "v0.2.0",
        channel: "stable",
        autoUpdateEnabled: true,
        installMode: "mac-app",
        canSelfInstall: true,
      })

    await act(async () => {
      render(<UpdateBanner />)
    })

    expect(screen.getByTestId("desktop-update-banner")).toHaveTextContent(
      "Downloading RayuCode v0.2.0..."
    )
    expect(screen.getByTestId("desktop-update-banner")).toHaveTextContent("50%")

    await act(async () => {
      listener?.({
        status: "ready",
        currentVersion: "0.1.0-preview.5",
        latestVersion: "v0.2.0",
        channel: "stable",
        autoUpdateEnabled: true,
        installMode: "mac-app",
        canSelfInstall: true,
      })
    })

    const installBtn = screen.getByTestId("update-banner-install-btn")
    expect(installBtn).toHaveTextContent("Restart now")

    await act(async () => {
      fireEvent.click(installBtn)
    })
    expect(installSpy).toHaveBeenCalledWith({ relaunch: true })

    // Dismissing would also keep it from being installed on quit; later does not.
    expect(screen.queryByTestId("update-banner-dismiss-btn")).toBeNull()
    fireEvent.click(screen.getByTestId("update-banner-later-btn"))
    expect(screen.queryByTestId("desktop-update-banner")).toBeNull()
    expect(dismissSpy).not.toHaveBeenCalled()

    const ready = {
      status: "ready" as const,
      currentVersion: "0.1.0",
      channel: "stable" as const,
      autoUpdateEnabled: true,
      installMode: "mac-app" as const,
      canSelfInstall: true,
    }
    await act(async () => listener?.({ ...ready, latestVersion: "v0.2.0" }))
    expect(screen.queryByTestId("desktop-update-banner")).toBeNull()
    await act(async () => listener?.({ ...ready, latestVersion: "v0.3.0" }))
    expect(screen.getByTestId("desktop-update-banner")).toHaveTextContent(
      "v0.3.0 is ready"
    )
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
