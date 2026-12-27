import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { ipcClient, type ConfigStatePayload } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { SettingsView } from "../index"

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver =
      ResizeObserverStub as unknown as typeof ResizeObserver
  }
})

const MOCK_CONFIG: ConfigStatePayload = {
  path: "/Users/test/.rayu/config.toml",
  sections: ["provider", "compaction", "features", "notifications"],
  values: {
    "provider.anthropic_cache_ttl_1h": true,
    "compaction.mode": "reactive",
    "features.swarm": true,
    "notifications.turn_complete": false,
  },
  schema: [
    {
      key: "provider.anthropic_cache_ttl_1h",
      section: "provider",
      label: "1-Hour Prompt Cache TTL",
      description: "Request one-hour Anthropic prompt caching.",
      kind: "boolean",
      default_value: true,
      apply_mode: "next_turn",
    },
    {
      key: "compaction.mode",
      section: "compaction",
      label: "Compaction Mode",
      description: "Strategy used to automatically compact transcripts.",
      kind: "enum",
      options: [
        { value: "reactive", label: "Reactive" },
        { value: "proactive", label: "Proactive" },
      ],
      default_value: "reactive",
      apply_mode: "immediate",
    },
    {
      key: "features.swarm",
      section: "features",
      label: "Swarm Mode",
      description: "Enable multi-agent swarm orchestration.",
      kind: "boolean",
      default_value: true,
      apply_mode: "restart_required",
    },
    {
      key: "notifications.turn_complete",
      section: "notifications",
      label: "Turn Complete Notifications",
      description: "Notify when a long turn completes.",
      kind: "boolean",
      default_value: false,
      apply_mode: "immediate",
    },
  ],
}

function renderSettings(
  initialSection: "models" | "appearance" | "connections" = "models"
) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <SettingsView initialSection={initialSection} />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

describe("SettingsView v1.16 ~/.rayu/config.toml sync & local preference separation", () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders Synced with ~/.rayu/config.toml badge, patches real config, shows Reload required banner, and reacts to config_changed", async () => {
    let harnessListener: ((frame: Record<string, unknown>) => void) | null = null
    vi.spyOn(ipcClient.harness, "onEvent").mockImplementation((cb) => {
      harnessListener = cb
      return () => {
        harnessListener = null
      }
    })
    vi.spyOn(ipcClient.harness, "getConfig").mockResolvedValue(MOCK_CONFIG)
    const patchSpy = vi
      .spyOn(ipcClient.harness, "patchConfig")
      .mockResolvedValue({
        ok: true,
        state: {
          ...MOCK_CONFIG,
          values: {
            ...MOCK_CONFIG.values,
            "features.swarm": false,
          },
        },
      })

    renderSettings("models")

    expect(
      await screen.findByTestId("settings-synced-badge")
    ).toHaveTextContent("Synced with ~/.rayu/config.toml")
    expect(
      await screen.findByTestId("reload-badge-features.swarm")
    ).toHaveTextContent("Reload required")

    const swarmSwitch = screen.getByTestId("config-field-features.swarm")
    expect(swarmSwitch).toHaveAttribute("aria-checked", "true")
    fireEvent.click(swarmSwitch)

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith({ "features.swarm": false })
    })
    expect(
      await screen.findByTestId("settings-restart-banner")
    ).toHaveTextContent("Reload the Rayu daemon to apply updated settings.")

    // Live external config_changed broadcast updates UI reactively
    act(() => {
      harnessListener?.({
        ev: "config_changed",
        changed_keys: ["notifications.turn_complete"],
        values: { "notifications.turn_complete": true },
      })
    })

    await waitFor(() => {
      expect(
        screen.getByTestId("config-field-notifications.turn_complete")
      ).toHaveAttribute("aria-checked", "true")
    })
    expect(
      screen.getByTestId("settings-external-sync-notice")
    ).toHaveTextContent("Synced update from ~/.rayu/config.toml")
  })

  it("shows inline validation error and never fakes success when patchConfig rejects", async () => {
    vi.spyOn(ipcClient.harness, "getConfig").mockResolvedValue(MOCK_CONFIG)
    vi.spyOn(ipcClient.harness, "patchConfig").mockResolvedValue({
      ok: false,
      code: "invalid_request",
      error: "Value violates schema constraint",
    })

    renderSettings("models")

    const ttlSwitch = await screen.findByTestId(
      "config-field-provider.anthropic_cache_ttl_1h"
    )
    expect(ttlSwitch).toHaveAttribute("aria-checked", "true")
    fireEvent.click(ttlSwitch)

    const inlineErr = await screen.findByTestId(
      "config-error-provider.anthropic_cache_ttl_1h"
    )
    expect(inlineErr).toHaveTextContent("Value violates schema constraint")
    // Control remains at last accepted server value
    expect(ttlSwitch).toHaveAttribute("aria-checked", "true")
  })

  it("shows that configuration is unavailable without guessing the daemon version", async () => {
    vi.spyOn(ipcClient.harness, "getConfig").mockResolvedValue(null)

    renderSettings("models")

    expect(
      await screen.findByTestId("settings-config-unavailable-banner")
    ).toHaveTextContent("Engine configuration is unavailable")

    // Switch to Appearance -> Local to Desktop badge + persisted Appearance controls
    fireEvent.click(screen.getByTestId("settings-nav-appearance"))
    expect(
      await screen.findByTestId("settings-local-badge")
    ).toHaveTextContent("Local to Desktop")
    expect(screen.getByTestId("appearance-panel")).toBeInTheDocument()
    expect(screen.queryByTestId("mini-pet-switch")).not.toBeInTheDocument()
  })

  it("leaves updates to the Microsoft Store when the app came from there", async () => {
    vi.spyOn(ipcClient.updater, "getState").mockResolvedValue({
      status: "idle",
      currentVersion: "0.1.55",
      channel: "stable",
      autoUpdateEnabled: true,
      installMode: "win-store",
      canSelfInstall: false,
    })
    renderSettings("connections")

    const card = within(await screen.findByTestId("desktop-updates-card"))
    expect(await card.findByText(/The Microsoft Store keeps RayuCode/)).toBeInTheDocument()
    expect(card.queryByRole("switch")).not.toBeInTheDocument()
  })

  it("checks & updates the Rust engine and persists Auto-update Rust engine preference", async () => {
    const updateEngineSpy = vi
      .spyOn(ipcClient.daemon, "updateEngine")
      .mockResolvedValue({
        checked: true,
        updated: true,
        restarted: true,
        deferred: false,
        currentVersion: "v3.0.52",
        latestVersion: "v3.0.52",
        message: "Rust engine updated to v3.0.52.",
        status: {
          connected: true,
          reconnecting: false,
          socketPath: "/tmp/rayu-api.sock",
          version: "rayu/3.0.52",
          latencyMs: 2,
          mode: "live",
        },
      })
    const updatePrefsSpy = vi.spyOn(ipcClient.settings, "updatePreferences")

    renderSettings("connections")

    const card = within(await screen.findByTestId("desktop-updates-card"))
    fireEvent.click(card.getByTestId("upkeep-btn"))
    await waitFor(() => {
      expect(updateEngineSpy).toHaveBeenCalledWith({ force: true })
    })

    const autoUpdateEngineSwitch = await screen.findByTestId(
      "auto-update-engine-switch"
    )
    expect(autoUpdateEngineSwitch).toHaveAttribute("aria-checked", "true")
    fireEvent.click(autoUpdateEngineSwitch)
    await waitFor(() => {
      expect(updatePrefsSpy).toHaveBeenCalledWith({ autoUpdateEngine: false })
    })
  })
})
