import "@testing-library/jest-dom/vitest"
import { act, render, screen } from "@testing-library/react"
import { beforeAll, describe, expect, it, vi } from "vitest"

import App from "@/App"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

describe("compaction in the app", () => {
  it("tells in the open chat how a compaction ended, and shows the new size", async () => {
    const listeners = new Set<(frame: Record<string, unknown>) => void>()
    vi.spyOn(ipcClient.harness, "onEvent").mockImplementation((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
    let used = 180_000
    vi.spyOn(ipcClient.harness, "runtimeCommand").mockImplementation(
      async (_sessionId, command) => ({
        command,
        message: "",
        data: {
          context_usage: {
            model: "claude-opus-5.5",
            window: 1_000_000,
            used,
            measured: true,
            parts: [{ id: "messages", label: "Messages", tokens: used }],
          },
        },
      })
    )
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: "sess_long",
      daemonMode: "live",
      rightCollapsed: false,
      rightMode: "context",
    })
    await act(async () => {
      render(<App />)
    })

    const emit = (frame: Record<string, unknown>) =>
      act(() => {
        for (const listener of listeners) {
          listener({ session_id: "sess_long", ...frame })
        }
      })
    // Next to the input and in the panel on the right.
    expect(await screen.findByText("180k of 1M tokens")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Context: 18% used" })
    ).toBeInTheDocument()

    const message = "Context compacted: about 180,000 → 20,500 tokens."
    used = 20_500
    emit({
      ev: "compaction_ended",
      succeeded: true,
      trigger: "auto",
      pre_tokens: 180_000,
      post_tokens: 20_500,
      message,
    })
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(await screen.findByText("20.5k of 1M tokens")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Context: 2% used" })
    ).toBeInTheDocument()
  })
})
