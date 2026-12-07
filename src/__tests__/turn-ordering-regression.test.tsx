import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import {
  ChatStream,
  dispatchPendingStreamPrompt,
  processHarnessFrame,
  resetAllLiveTraces,
  startSessionLiveTurn,
  traceKeys,
  useLiveTraceStore,
} from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import { mapHistoryMessagesToTurns } from "@/lib/harness-adapter"
import { ipcClient, type ExecutionTurn } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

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

describe("Desktop multi-turn chronological ordering regressions", () => {
  beforeEach(() => {
    resetAllLiveTraces()
    useAppStore.setState({
      activeSessionId: null,
      daemonMode: "live",
      pendingStreamPrompt: null,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetAllLiveTraces()
  })

  it("keeps [Turn 1, Turn 2] in chronological order even when React Query cache is empty between turns", async () => {
    const sessionId = "session_order_desktop_1"
    const queryClient = createQueryClient()

    vi.spyOn(ipcClient.trace, "sendPrompt").mockResolvedValue({
      id: "stub",
      sessionId,
      userPrompt: "",
      workedDuration: "1s",
      notes: [],
      groups: [],
      answerIntro: "",
      answerBullets: [],
      diffCard: {
        id: "empty",
        file: "",
        additions: 0,
        deletions: 0,
        hint: "",
        lines: [],
      },
      timestamp: "Just now",
      credits: "",
      kvCachePct: 0,
    })
    vi.spyOn(ipcClient.trace, "listTurns").mockImplementation(async () => {
      return queryClient.getQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId)) ?? []
    })

    // Turn 1 dispatched and completed
    dispatchPendingStreamPrompt(
      {
        sessionId,
        prompt: "First user message",
        modelLabel: "Claude Sonnet",
      },
      queryClient
    )
    processHarnessFrame(
      {
        ev: "text_delta",
        session_id: sessionId,
        text: "First assistant response.",
      },
      queryClient
    )
    processHarnessFrame(
      {
        ev: "turn_done",
        session_id: sessionId,
        duration_secs: 2,
      },
      queryClient
    )

    // Simulate a stale/empty React Query cache right before Turn 2 starts
    queryClient.setQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId), [])

    // Turn 2 dispatched and completed
    dispatchPendingStreamPrompt(
      {
        sessionId,
        prompt: "Second user message",
        modelLabel: "Claude Sonnet",
      },
      queryClient
    )
    expect(
      useLiveTraceStore.getState().baseHistoryTurnCountBySession[sessionId]
    ).toBe(1)

    processHarnessFrame(
      {
        ev: "text_delta",
        session_id: sessionId,
        text: "Second assistant response.",
      },
      queryClient
    )
    processHarnessFrame(
      {
        ev: "turn_done",
        session_id: sessionId,
        duration_secs: 3,
      },
      queryClient
    )

    const cachedTurns =
      queryClient.getQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId)) ?? []
    expect(cachedTurns.map((t) => t.userPrompt)).toEqual([
      "First user message",
      "Second user message",
    ])
    expect(cachedTurns.map((t) => t.answerIntro)).toEqual([
      "First assistant response.",
      "Second assistant response.",
    ])

    // Verify rendered DOM displays First user message BEFORE Second user message
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <ChatStream sessionId={sessionId} />
        </TooltipProvider>
      </QueryClientProvider>
    )

    const firstEl = await screen.findByText("First user message")
    const secondEl = await screen.findByText("Second user message")
    expect(
      firstEl.compareDocumentPosition(secondEl) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("never lets a repeated identical Turn 2 overwrite Turn 1 while streaming", async () => {
    const sessionId = "session_repeat_desktop_2"
    const queryClient = createQueryClient()

    const turn1History: ExecutionTurn = {
      id: "hist_session_repeat_desktop_2_1",
      sessionId,
      userPrompt: "status check",
      workedDuration: "2s",
      notes: [],
      groups: [],
      answerIntro: "First status reply.",
      answerBullets: [],
      diffCard: {
        id: "empty",
        file: "",
        additions: 0,
        deletions: 0,
        hint: "",
        lines: [],
      },
      timestamp: "History",
      credits: "",
      kvCachePct: 0,
    }
    queryClient.setQueryData<ExecutionTurn[]>(traceKeys.turns(sessionId), [
      turn1History,
    ])
    vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([turn1History])

    // Start Turn 2 without passing explicit baseHistoryTurnCount -> must NOT overwrite Turn 1
    startSessionLiveTurn({
      sessionId,
      userPrompt: "status check",
    })
    processHarnessFrame(
      {
        ev: "text_delta",
        session_id: sessionId,
        text: "Second status streaming...",
      },
      queryClient
    )

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <ChatStream sessionId={sessionId} />
        </TooltipProvider>
      </QueryClientProvider>
    )

    const firstReply = await screen.findByText("First status reply.")
    const secondReply = await screen.findByText("Second status streaming...")
    expect(
      firstReply.compareDocumentPosition(secondReply) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("ignores decayed tool screenshot placeholders and strips swarm + active editor suffixes in Desktop history mapping", () => {
    const turns = mapHistoryMessagesToTurns("session_hist_order", [
      {
        role: "user",
        content:
          "First prompt\n\n[Active Editor Selection: src/app.ts#L10-L20]\n\nUse swarms to get things done in parallel.",
      },
      {
        role: "tool",
        content: "Captured screenshot",
        tool: { id: "t1", name: "browser_screenshot", input: {} },
      },
      {
        role: "user",
        content:
          "[Older tool screenshot omitted from history to bound transcript size: media_type=image/png, original_base64_chars=88888. Rely on adjacent tool text, or take a new screenshot if visual details are needed.]",
      },
      {
        role: "assistant",
        content: "First answer",
      },
      {
        role: "user",
        content: "Second prompt\n\nUse swarms to get things done in parallel.",
      },
      {
        role: "assistant",
        content: "Second answer",
      },
    ])

    expect(turns).toHaveLength(2)
    expect(turns[0]?.userPrompt).toBe("First prompt")
    expect(turns[0]?.userRefFiles).toBe("src/app.ts:10-20")
    expect(turns[0]?.answerIntro).toBe("First answer")
    expect(turns[1]?.userPrompt).toBe("Second prompt")
    expect(turns[1]?.answerIntro).toBe("Second answer")
  })
})
