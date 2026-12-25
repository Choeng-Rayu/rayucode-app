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
  it("tells in the open chat how a compaction ended", async () => {
    const listeners = new Set<(frame: Record<string, unknown>) => void>()
    vi.spyOn(ipcClient.harness, "onEvent").mockImplementation((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: "sess_long",
      daemonMode: "live",
    })
    await act(async () => {
      render(<App />)
    })

    const message = "Context compacted: about 180,000 → 20,500 tokens."
    act(() => {
      for (const listener of listeners) {
        listener({
          ev: "compaction_ended",
          session_id: "sess_long",
          succeeded: true,
          trigger: "auto",
          message,
        })
      }
    })
    expect(await screen.findByText(message)).toBeInTheDocument()
  })
})
