import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useAppStore } from "@/lib/app-store"
import {
  createHarnessStreamTracker,
  mapHarnessFrameToLiveEvents,
  mapHistoryMessagesToTurns,
} from "@/lib/harness-adapter"
import { ipcClient, type ExecutionTurn } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { ChatStream } from "../components/chat-stream"
import { TurnActions } from "../components/turn-actions"
import { resetAllLiveTraces } from "../hooks/live-trace-store"

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

describe("Post-turn consumed credits & telemetry parity (Desktop <-> VS Code <-> Rust)", () => {
  beforeEach(() => {
    resetAllLiveTraces()
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: "ses_credits_live",
      pendingPermission: null,
      pendingStreamPrompt: null,
      daemonMode: "live",
      authState: null,
    })
  })

  afterEach(() => {
    cleanup()
    resetAllLiveTraces()
    vi.restoreAllMocks()
  })

  it("displays consumed credits, worked duration, and KV cache hit rate in TurnActions after AI finishes", () => {
    render(
      <TurnActions
        sessionId="ses_1"
        turnId="turn_fin_1"
        responseMarkdown="Completed the refactor."
        timestamp="Just now"
        workedDuration="14s"
        credits="0.42 cr"
        creditsExact="0.42"
        kvCachePct={91}
      />
    )

    expect(screen.getByTestId("turn-duration-turn_fin_1")).toHaveTextContent(
      "Worked for 14s"
    )
    expect(screen.getByTestId("turn-credits-turn_fin_1")).toHaveTextContent(
      "· 0.42 cr"
    )
    expect(screen.getByTestId("turn-kv-cache-turn_fin_1")).toHaveTextContent(
      "· 91% KV"
    )
  })

  it("hides credits and KV cache pills when unmetered (BYOK / zero telemetry) without leaking fake 0.08 cr or 94%", () => {
    render(
      <TurnActions
        sessionId="ses_byok"
        turnId="turn_byok_1"
        responseMarkdown="Answered via BYOK."
        timestamp="History"
        workedDuration=""
        credits=""
        kvCachePct={0}
      />
    )

    expect(
      screen.queryByTestId("turn-duration-turn_byok_1")
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId("turn-credits-turn_byok_1")
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId("turn-kv-cache-turn_byok_1")
    ).not.toBeInTheDocument()
  })

  it("streams multi-step rayu_credits in ChatStream and renders total consumed credits immediately after turn_done", async () => {
    let harnessListener: ((frame: Record<string, unknown>) => void) | null = null
    vi.spyOn(ipcClient.harness, "onEvent").mockImplementation((cb) => {
      harnessListener = cb
      return () => {
        harnessListener = null
      }
    })
    vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([])
    vi.spyOn(ipcClient.fileChanges, "get").mockResolvedValue({
      session_id: "ses_credits_live",
      latest_turn_id: 0,
      total_pending_files: 0,
      total_additions: 0,
      total_deletions: 0,
      files: [],
    })
    vi.spyOn(ipcClient.todos, "get").mockResolvedValue([])

    const queryClient = createQueryClient()
    render(
      <QueryClientProvider client={queryClient}>
        <ChatStream sessionId="ses_credits_live" />
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(harnessListener).not.toBeNull()
    })

    act(() => {
      harnessListener?.({
        ev: "turn_start",
        session_id: "ses_credits_live",
      })
      harnessListener?.({
        ev: "text_delta",
        session_id: "ses_credits_live",
        text: "All checks are green.",
      })
      harnessListener?.({
        ev: "token_usage",
        session_id: "ses_credits_live",
        input: 1000,
        output: 200,
        cache_read_input: 9000,
      })
      // Multi-round turn: first request 0.15, second request brings cumulative turn_credits to 0.42
      harnessListener?.({
        ev: "rayu_credits",
        session_id: "ses_credits_live",
        credits: 0.15,
        turn_credits: 0.15,
      })
      harnessListener?.({
        ev: "rayu_credits",
        session_id: "ses_credits_live",
        credits: 0.27,
        turn_credits: 0.42,
      })
      harnessListener?.({
        ev: "turn_done",
        session_id: "ses_credits_live",
      })
    })

    await waitFor(() => {
      expect(screen.getByText("All checks are green.")).toBeInTheDocument()
      expect(screen.getByText("· 0.42 cr")).toBeInTheDocument()
      expect(screen.getByText("· 90% KV")).toBeInTheDocument()
    })
    expect(screen.queryByText(/0\.08 cr/)).not.toBeInTheDocument()
    expect(screen.queryByText(/94% KV/)).not.toBeInTheDocument()
  })

  it("formats tiny (<0.01 cr) and large (compact k/M) credits identically to Rust SDK and resets tracker between turns", () => {
    const tracker = createHarnessStreamTracker()

    // Turn 1: tiny credit charge
    mapHarnessFrameToLiveEvents({ ev: "turn_start" }, tracker)
    const tiny = mapHarnessFrameToLiveEvents(
      { ev: "rayu_credits", credits: 0.00125, turn_credits: 0.00125 },
      tracker
    )
    expect(tiny).toEqual([
      { type: "credits", credits: "<0.01 cr", creditsExact: "0.00125" },
    ])
    const done1 = mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker)
    expect(done1.find((e) => e.type === "complete")).toMatchObject({
      type: "complete",
      credits: "<0.01 cr",
      creditsExact: "0.00125",
    })

    // Turn 2: unmetered BYOK turn must NOT inherit Turn 1's credits or KV cache
    mapHarnessFrameToLiveEvents({ ev: "message_accepted" }, tracker)
    mapHarnessFrameToLiveEvents({ ev: "text_delta", text: "BYOK reply" }, tracker)
    const done2 = mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker)
    const complete2 = done2.find((e) => e.type === "complete")
    expect(complete2).toBeDefined()
    expect(complete2?.type === "complete" ? complete2.credits : "bad").toBeUndefined()
    expect(complete2?.type === "complete" ? complete2.kvCachePct : -1).toBeUndefined()

    // Turn 3: large credit total (>1000) formats compactly ("2.5k cr")
    mapHarnessFrameToLiveEvents({ ev: "turn_start" }, tracker)
    mapHarnessFrameToLiveEvents(
      { ev: "rayu_credits", credits: 2500 },
      tracker
    )
    const done3 = mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker)
    expect(done3.find((e) => e.type === "complete")).toMatchObject({
      type: "complete",
      credits: "2.5k cr",
      creditsExact: "2,500",
    })
  })

  it("hydrates history response_stats accurately without fake 94% KV, 0.00 cr, or 1s duration, and restores history user images", () => {
    const turns: ExecutionTurn[] = mapHistoryMessagesToTurns(
      "ses_hist_1",
      [
        { role: "user", content: "Inspect this screenshot" },
        {
          role: "assistant",
          content: "Looks good.",
          response_stats: {
            input_tokens: 500,
            cache_read_tokens: 4500,
            rayu_credits: 1.25,
          },
        },
        { role: "user", content: "Plain BYOK question" },
        {
          role: "assistant",
          content: "Plain BYOK answer.",
        },
      ],
      [
        {
          media_type: "image/png",
          data: "iVBORw0KGgo=",
          label: "screen.png",
          source: { kind: "user_input" },
          anchor: { kind: "user_prompt", ordinal: 0 },
        },
      ]
    )

    expect(turns).toHaveLength(2)
    expect(turns[0]?.credits).toBe("1.25 cr")
    expect(turns[0]?.creditsExact).toBe("1.25")
    expect(turns[0]?.kvCachePct).toBe(90)
    expect(turns[0]?.workedDuration).toBe("")
    expect(turns[0]?.userImages).toEqual([
      {
        name: "screen.png",
        mediaType: "image/png",
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      },
    ])

    // Unmetered BYOK turn in history must not fabricate credits or 94% KV
    expect(turns[1]?.credits).toBe("")
    expect(turns[1]?.kvCachePct).toBe(0)
    expect(turns[1]?.workedDuration).toBe("")
  })
})
