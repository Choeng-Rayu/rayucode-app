import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { SessionComposer } from "@/features/sessions"
import { useAppStore } from "@/lib/app-store"
import {
  ipcClient,
  type CommandDescriptor,
  type RayuAuthState,
} from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { ChatContext, contextHost } from "../index"

const COMMANDS: readonly CommandDescriptor[] = [
  {
    name: "compact",
    description: "Summarize older messages",
    category: "session",
    arg_hint: "[what to keep]",
    requires_session: true,
    dispatch: { kind: "api_request", req: "compact" },
  },
  ...["context", "autocompact"].map(
    (command): CommandDescriptor => ({
      name: command,
      description: "Context",
      category: "session",
      requires_session: true,
      dispatch: { kind: "runtime_command", command },
    })
  ),
]

const answer = (at: number, chosen = false) => ({
  command: "context",
  message: `Auto-compact for GPT-6.3 Astra: at ${at / 1000}k of 1M tokens.\nThis chat has 187k now.`,
  data: {
    context_usage: {
      model: "gpt-6.3-astra",
      window: 1_000_000,
      used: 187_000,
      measured: true,
      auto_compact: { at, automatic: 245_000, chosen, sizes: [400_000] },
      parts: [
        { id: "messages", label: "Messages", tokens: 170_600 },
        { id: "built_in_tools", label: "Built-in tools", tokens: 16_400 },
      ],
      compactable: 120_000,
    },
  },
})

const signedIn = {
  signedIn: true,
  method: "oauth",
  credits: {
    creditsPer5h: 200,
    windowUsedCredits: 50,
    windowResetSeconds: 3_600,
    creditsPerWeek: 1_000,
    weekUsedCredits: 100,
    weekResetSeconds: 200_000,
    creditsPerPeriod: null,
    limitMode: "gated",
  },
} as unknown as RayuAuthState

let chats = 0
function openChat() {
  const sessionId = `sess_context_${++chats}`
  useAppStore.setState({ activeSessionId: sessionId })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <TooltipProvider delayDuration={0}>
        <SessionComposer mode="workspace" commands={COMMANDS} />
      </TooltipProvider>
    </QueryClientProvider>
  )
  return sessionId
}

function send(text: string) {
  const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: "Escape" })
  fireEvent.keyDown(input, { key: "Enter" })
  return input
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

describe("the context of a chat in Desktop", () => {
  const command = () => vi.mocked(ipcClient.harness.runtimeCommand)

  beforeEach(() => {
    window.localStorage.clear()
    useAppStore.setState({ authState: null })
    vi.spyOn(ipcClient.harness, "runtimeCommand").mockResolvedValue(answer(245_000))
    vi.spyOn(ipcClient.auth, "refresh").mockResolvedValue(signedIn)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows how full it is next to the input, and opens the details", async () => {
    useAppStore.setState({ authState: signedIn })
    const id = openChat()
    const circle = await screen.findByRole("button", { name: "Context: 19% used" })
    expect(command()).toHaveBeenCalledWith(id, "context", ["usage"])
    expect(screen.queryByTestId("context-panel")).toBeNull()

    fireEvent.click(circle)
    expect(await screen.findByText("187k of 1M tokens")).toBeInTheDocument()
    expect(screen.getByText("auto-compact at 245k")).toBeInTheDocument()
    // What is left of the plan, turned around: the panel tells what is used.
    expect(screen.getByText("25% used")).toBeInTheDocument()
    expect(screen.getByText("10% used")).toBeInTheDocument()
    expect(screen.getByText(/Resets in 1h 0m/)).toBeInTheDocument()
  })

  it.each(["/context", "/autocompact"])("opens the details with %s", async (text) => {
    openChat()
    const input = send(text)
    expect(await screen.findByTestId("context-panel")).toBeInTheDocument()
    expect(input).toHaveValue("")
  })

  it("saves a size with /autocompact and says so", async () => {
    const id = openChat()
    await screen.findByRole("button", { name: "Context: 19% used" })
    command().mockResolvedValue(answer(400_000, true))
    send("/autocompact 400k")
    await waitFor(() =>
      expect(command()).toHaveBeenCalledWith(id, "autocompact", ["400k"])
    )
    expect(
      await screen.findByText("Auto-compact for GPT-6.3 Astra: at 400k of 1M tokens.")
    ).toBeInTheDocument()
    expect(screen.queryByTestId("context-panel")).toBeNull()
  })

  it("hands over what /compact has to keep", async () => {
    const compact = vi
      .spyOn(ipcClient.harness, "compact")
      .mockResolvedValue({ ok: true, outcomeFollows: true })
    const id = openChat()
    send("/compact keep the API schema")
    await waitFor(() =>
      expect(compact).toHaveBeenCalledWith(id, "keep the API schema")
    )
  })

  it("has nothing to show before the first message", () => {
    render(<ChatContext sessionId={null} />)
    expect(screen.getByText(/^Send a message/)).toBeInTheDocument()
    expect(command()).not.toHaveBeenCalled()
  })

  it("shows the words of the engine, not those of Electron", async () => {
    command().mockRejectedValue(
      new Error(
        "Error invoking remote method 'rayu:harness:runtime-command': HarnessError: Choose 50k to 900k."
      )
    )
    await expect(contextHost.ask("sess_1", "autocompact", ["1"])).rejects.toThrow(
      /^Choose 50k to 900k\.$/
    )
  })
})
