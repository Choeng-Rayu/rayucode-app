import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { createPhoneStandIn } from "@rayu-dev/rayucode-message-ui"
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
import { ipcClient, type DaemonStatus } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { SettingsView } from "../index"

const status = (capabilities?: string[]): DaemonStatus => ({
  connected: true,
  reconnecting: false,
  socketPath: "/tmp/rayu-api.sock",
  version: "3.0.134",
  latencyMs: 2,
  ...(capabilities ? { capabilities } : {}),
})
const WITH_PHONES = status(["global_runtime_commands", "phone_v1"])
const OFFLINE = { ...status(), connected: false }

let tellStatus: (next: DaemonStatus) => void

const wait = (ms: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, ms)))

/** The engine has another status now. */
async function engineIs(next: DaemonStatus) {
  tellStatus(next)
  await wait(20)
}

function openSettings(engine: DaemonStatus) {
  vi.spyOn(ipcClient.daemon, "getStatus").mockResolvedValue(engine)
  vi.spyOn(ipcClient.daemon, "onStatusChange").mockImplementation(
    (listener) => {
      tellStatus = listener
      return () => {}
    }
  )
  render(
    <QueryClientProvider client={createQueryClient()}>
      <TooltipProvider delayDuration={0}>
        <SettingsView />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

describe("Settings → Phone in Desktop", () => {
  const engine = createPhoneStandIn()
  const command = () => vi.mocked(ipcClient.harness.globalRuntimeCommand)

  beforeEach(() => {
    window.localStorage.clear()
    engine.answer(["off"])
    engine.phones.length = 0
    vi.spyOn(ipcClient.harness, "globalRuntimeCommand").mockImplementation(
      async (name, args = []) => ({
        command: name,
        message: "",
        data: name === "phone" ? engine.answer(args) : null,
      })
    )
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it.each([
    ["an engine from before", status(["global_runtime_commands"])],
    ["an engine that tells nothing", status()],
    ["no engine", OFFLINE],
  ])("is not there with %s", async (_name, engineStatus) => {
    openSettings(engineStatus)
    await screen.findByTestId("settings-nav-connections")
    expect(screen.queryByTestId("settings-nav-phone")).toBeNull()
    fireEvent.change(screen.getByLabelText("Search settings"), {
      target: { value: "tailscale" },
    })
    expect(screen.getByText(/No settings match/)).toBeInTheDocument()
    expect(command()).not.toHaveBeenCalledWith("phone", expect.anything())
  })

  it("connects a phone, without a chat", async () => {
    openSettings(WITH_PHONES)
    fireEvent.click(await screen.findByTestId("settings-nav-phone"))
    expect(
      screen.getByRole("heading", { level: 1, name: "Phone" })
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(command()).toHaveBeenCalledWith("phone", ["status"])
    )

    fireEvent.click(
      await screen.findByRole("button", { name: "Connect a phone" })
    )
    expect(await screen.findByTestId("phone-qr")).toBeInTheDocument()
    expect(command()).toHaveBeenCalledWith("phone", ["pair"])

    engine.scan("Galaxy S24", "4821")
    expect(
      await screen.findByText("Does your phone show this number?", undefined, {
        timeout: 3_000,
      })
    ).toBeInTheDocument()
    // The page gives the user a moment to read the number.
    await wait(700)
    fireEvent.click(
      screen.getByRole("button", { name: "Yes, this is my phone" })
    )
    expect(
      await screen.findByText("Your phone is connected.")
    ).toBeInTheDocument()
    expect(command()).toHaveBeenCalledWith("phone", [
      "confirm",
      "4821",
      "default",
    ])
    expect(
      screen.getByRole("switch", { name: "Let phones connect" })
    ).toBeChecked()
  })

  it("shows the words of the engine, not those of Electron", async () => {
    openSettings(WITH_PHONES)
    fireEvent.click(await screen.findByTestId("settings-nav-phone"))
    const button = await screen.findByRole("button", {
      name: "Connect a phone",
    })
    command().mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'rayu:harness:global-runtime-command': HarnessError: internal: The disk is full."
      )
    )
    fireEvent.click(button)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^That did not work\. The disk is full\.$/
    )
  })

  it("stays open while the engine restarts, and leaves with an engine from before", async () => {
    openSettings(WITH_PHONES)
    fireEvent.click(await screen.findByTestId("settings-nav-phone"))
    await engineIs(OFFLINE)
    expect(screen.getByTestId("settings-panel-phone")).toBeInTheDocument()
    await engineIs(WITH_PHONES)
    expect(screen.getByTestId("settings-panel-phone")).toBeInTheDocument()

    await engineIs(status(["global_runtime_commands"]))
    expect(screen.queryByTestId("settings-panel-phone")).toBeNull()
    expect(screen.queryByTestId("settings-nav-phone")).toBeNull()
    expect(screen.getByTestId("settings-panel-account")).toBeInTheDocument()
  })
})
