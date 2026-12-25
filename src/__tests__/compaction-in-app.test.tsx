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
  it("tells in the open chat how a compaction ended, and frees the context meter", async () => {
    const listeners = new Set<(frame: Record<string, unknown>) => void>()
    vi.spyOn(ipcClient.harness, "onEvent").mockImplementation((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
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
    emit({ ev: "token_usage", input: 180_000, effective_budget: 200_000 })
    expect(await screen.findByText("180K / 200K")).toBeInTheDocument()

    const message = "Context compacted: about 180,000 → 20,500 tokens."
    emit({
      ev: "compaction_ended",
      succeeded: true,
      trigger: "auto",
      pre_tokens: 180_000,
      post_tokens: 20_500,
      message,
    })
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getByText("20.5K / 200K")).toBeInTheDocument()
    expect(screen.getByText("10% used")).toBeInTheDocument()

    // The next message tells the exact size.
    emit({ ev: "token_usage", input: 24_000, effective_budget: 200_000 })
    expect(screen.getByText("24K / 200K")).toBeInTheDocument()
  })
})
