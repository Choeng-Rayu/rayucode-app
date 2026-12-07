import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { AboutDialog } from "@/components/shell/AboutDialog"
import { applyAppearancePreferences } from "@/lib/appearance-prefs"
import { ipcClient } from "@/lib/ipc-client"

describe("Desktop <-> Rust parity utilities & AboutDialog", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    document.documentElement.style.removeProperty("--font-mono")
    document.documentElement.removeAttribute("data-font-scale")
    document.documentElement.removeAttribute("data-reduce-motion")
  })

  it("applies persisted Appearance preferences (codeFont, fontScale, reduceMotion) onto documentElement", () => {
    applyAppearancePreferences({
      codeFont: "Berkeley Mono",
      fontScale: "large",
      reduceMotion: true,
    })

    expect(
      document.documentElement.style.getPropertyValue("--font-mono")
    ).toContain("Berkeley Mono")
    expect(document.documentElement.getAttribute("data-font-scale")).toBe(
      "large"
    )
    expect(document.documentElement.getAttribute("data-reduce-motion")).toBe(
      "true"
    )
  })

  it("renders live Desktop version and Rust engine version in AboutDialog", async () => {
    vi.spyOn(ipcClient.app, "getVersionInfo").mockResolvedValue({
      appVersion: "0.9.4",
      pinnedEngineVersion: "3.0.11",
      electronVersion: "45.4.1",
      nodeVersion: "22.22.1",
      platform: "linux",
      arch: "x64",
      isPackaged: false,
    })
    vi.spyOn(ipcClient.daemon, "getStatus").mockResolvedValue({
      connected: true,
      reconnecting: false,
      socketPath: "/tmp/rayu-api.sock",
      version: "3.0.11",
      latencyMs: 3,
      mode: "live",
    })
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "up-to-date",
      currentVersion: "0.9.4",
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "linux-deb",
      canSelfInstall: true,
    })

    const onOpenChange = vi.fn()
    render(<AboutDialog open onOpenChange={onOpenChange} />)

    await waitFor(() => {
      expect(screen.getByTestId("about-desktop-version")).toHaveTextContent(
        "v0.9.4"
      )
      expect(screen.getByTestId("about-engine-version")).toHaveTextContent(
        "v3.0.11"
      )
    })

    const copyBtn = screen.getByTestId("about-copy-diagnostics-btn")
    fireEvent.click(copyBtn)
    expect(copyBtn).toBeInTheDocument()
  })

  it("shows Restart & update action in AboutDialog when a verified update is ready", async () => {
    vi.spyOn(ipcClient.app, "getVersionInfo").mockResolvedValue({
      appVersion: "0.1.0",
      pinnedEngineVersion: "v3.0.13",
      electronVersion: "45.4.1",
      nodeVersion: "22.22.1",
      platform: "linux",
      arch: "x64",
      isPackaged: true,
    })
    vi.spyOn(ipcClient.daemon, "getStatus").mockResolvedValue({
      connected: false,
      reconnecting: false,
      socketPath: "/tmp/rayu-api.sock",
      version: "",
      latencyMs: 0,
      mode: "demo",
    })
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "ready",
      currentVersion: "0.1.0",
      latestVersion: "v0.1.1",
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "linux-appimage",
      canSelfInstall: true,
      progressPct: 100,
    })
    const installSpy = vi
      .spyOn(ipcClient.updater, "installUpdate")
      .mockResolvedValue({
        status: "installing",
        currentVersion: "0.1.0",
        latestVersion: "v0.1.1",
        channel: "stable",
        autoUpdateEnabled: true,
        installMode: "linux-appimage",
        canSelfInstall: true,
      })

    render(<AboutDialog open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByTestId("about-engine-version")).toHaveTextContent(
        "v3.0.13 (bundled)"
      )
      expect(screen.getByTestId("about-install-update-btn")).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId("about-install-update-btn"))
    await waitFor(() => {
      expect(installSpy).toHaveBeenCalledWith({ relaunch: true })
    })
  })

  it("displays latest engine channel and triggers on-demand Check & update engine in AboutDialog", async () => {
    vi.spyOn(ipcClient.app, "getVersionInfo").mockResolvedValue({
      appVersion: "0.1.11",
      pinnedEngineVersion: "latest",
      engineChannel: "latest",
      bundledEngineVersion: "v3.0.52",
      managedEngineVersion: "v3.0.52",
      electronVersion: "45.5.0",
      nodeVersion: "22.22.1",
      platform: "linux",
      arch: "x64",
      isPackaged: true,
    })
    vi.spyOn(ipcClient.daemon, "getStatus").mockResolvedValue({
      connected: true,
      reconnecting: false,
      socketPath: "/tmp/rayu-api.sock",
      version: "rayu/3.0.52",
      latencyMs: 2,
      mode: "live",
      managedEngineVersion: "v3.0.52",
      engineSource: "managed",
    })
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "up-to-date",
      currentVersion: "0.1.11",
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "linux-appimage",
      canSelfInstall: true,
    })
    const updateEngineSpy = vi
      .spyOn(ipcClient.daemon, "updateEngine")
      .mockResolvedValue({
        checked: true,
        updated: true,
        restarted: true,
        deferred: false,
        currentVersion: "v3.0.53",
        latestVersion: "v3.0.53",
        message: "Rust engine updated to v3.0.53.",
        status: {
          connected: true,
          reconnecting: false,
          socketPath: "/tmp/rayu-api.sock",
          version: "rayu/3.0.53",
          latencyMs: 2,
          mode: "live",
          managedEngineVersion: "v3.0.53",
          engineSource: "managed",
        },
      })

    render(<AboutDialog open onOpenChange={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByTestId("about-engine-channel")).toHaveTextContent(
        "latest · managed v3.0.52"
      )
      expect(screen.getByTestId("about-update-engine-btn")).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId("about-update-engine-btn"))
    await waitFor(() => {
      expect(updateEngineSpy).toHaveBeenCalledWith({ force: true })
      expect(screen.getByTestId("about-engine-version")).toHaveTextContent(
        "v3.0.53"
      )
    })
  })

  it("clears stale local daemon status when AboutDialog closes and reopens with fresher props", async () => {
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "up-to-date",
      currentVersion: "0.1.11",
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "linux-appimage",
      canSelfInstall: true,
    })
    const listenerRef: {
      current:
        | ((st: Parameters<Parameters<typeof ipcClient.daemon.onStatusChange>[0]>[0]) => void)
        | null
    } = { current: null }
    vi.spyOn(ipcClient.daemon, "onStatusChange").mockImplementation((cb) => {
      listenerRef.current = cb
      return () => {
        listenerRef.current = null
      }
    })

    const baseVersionInfo = {
      appVersion: "0.1.11",
      pinnedEngineVersion: "latest",
      engineChannel: "latest" as const,
      bundledEngineVersion: "v3.0.52",
      electronVersion: "45.5.0",
      nodeVersion: "22.22.1",
      platform: "linux",
      arch: "x64",
      isPackaged: true,
    }
    const { rerender } = render(
      <AboutDialog
        open
        onOpenChange={vi.fn()}
        versionInfo={baseVersionInfo}
        daemonStatus={{
          connected: true,
          reconnecting: false,
          socketPath: "/tmp/rayu-api.sock",
          version: "rayu/3.0.38",
          latencyMs: 2,
        }}
      />
    )
    expect(screen.getByTestId("about-engine-version")).toHaveTextContent("v3.0.38")
    act(() => {
      listenerRef.current?.({
        connected: true,
        reconnecting: false,
        socketPath: "/tmp/rayu-api.sock",
        version: "rayu/3.0.39",
        latencyMs: 2,
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId("about-engine-version")).toHaveTextContent("v3.0.39")
    })

    rerender(
      <AboutDialog
        open={false}
        onOpenChange={vi.fn()}
        versionInfo={baseVersionInfo}
        daemonStatus={{
          connected: true,
          reconnecting: false,
          socketPath: "/tmp/rayu-api.sock",
          version: "rayu/3.0.52",
          latencyMs: 2,
        }}
      />
    )
    rerender(
      <AboutDialog
        open
        onOpenChange={vi.fn()}
        versionInfo={baseVersionInfo}
        daemonStatus={{
          connected: true,
          reconnecting: false,
          socketPath: "/tmp/rayu-api.sock",
          version: "rayu/3.0.52",
          latencyMs: 2,
        }}
      />
    )
    await waitFor(() => {
      expect(screen.getByTestId("about-engine-version")).toHaveTextContent("v3.0.52")
    })
  })
})
