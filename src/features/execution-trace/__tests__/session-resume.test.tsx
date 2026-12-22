import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  HistorySupersededError,
  ipcClient,
  type ExecutionTurn,
} from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { ChatStream } from "../index"

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

const SESSION_ID = "session_resume"
const TURN: ExecutionTurn = {
  id: "turn_1",
  sessionId: SESSION_ID,
  userPrompt: "My saved question",
  workedDuration: "1s",
  notes: [],
  groups: [],
  answerIntro: "My saved answer",
  answerBullets: [],
  diffCard: { id: "d", file: "", additions: 0, deletions: 0, hint: "", lines: [] },
  timestamp: "Just now",
  credits: "",
  kvCachePct: 0,
  pinned: false,
}

function renderChat() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ChatStream sessionId={SESSION_ID} />
    </QueryClientProvider>
  )
}

describe("resuming a session", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows an error with a working retry instead of an empty chat", async () => {
    const list = vi
      .spyOn(ipcClient.trace, "listTurns")
      .mockRejectedValue(new Error("Daemon socket closed"))
    renderChat()
    expect(
      await screen.findByTestId("history-load-error", {}, { timeout: 8_000 })
    ).toBeInTheDocument()

    list.mockResolvedValue([TURN])
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }))
    expect(await screen.findByText("My saved question")).toBeInTheDocument()
    expect(screen.queryByTestId("history-load-error")).not.toBeInTheDocument()
  }, 12_000)

  it("loads again by itself when a quick switch cancelled the request", async () => {
    const list = vi
      .spyOn(ipcClient.trace, "listTurns")
      .mockRejectedValueOnce(new HistorySupersededError())
      .mockResolvedValue([TURN])
    renderChat()
    expect(await screen.findByText("My saved question")).toBeInTheDocument()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })
})
