import { QueryClient } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  processHarnessFrame,
  resetAllLiveTraces,
  startSessionLiveTurn,
  useLiveTraceStore,
} from "../hooks/live-trace-store"

import { applyTraceEvents } from "../hooks/use-live-trace"
import { makeStartingTurn } from "../starting-turn"

const SESSION_A = "sess_stream_perf_a"
const SESSION_B = "sess_stream_perf_b"

type StreamNotification = {
  aAnswer: string
  aReasoning: string
  aLastEventAtMs: number | undefined
  bAnswer: string
  bReasoning: string
  bLastEventAtMs: number | undefined
}

describe("live-trace-store hot streaming publications", () => {
  let queryClient: QueryClient

  beforeEach(() => {
    vi.useFakeTimers()
    resetAllLiveTraces()
    queryClient = new QueryClient()
  })

  afterEach(() => {
    resetAllLiveTraces()
    vi.useRealTimers()
  })

  it("coalesces text/reasoning delta frames into one store publication per batch per session", () => {
    startSessionLiveTurn({
      sessionId: SESSION_A,
      userPrompt: "stream A",
      startedAtMs: Date.now(),
    })
    vi.advanceTimersByTime(1)
    const startedAtB = Date.now()
    startSessionLiveTurn({
      sessionId: SESSION_B,
      userPrompt: "stream B",
      startedAtMs: startedAtB,
    })

    const notifications: StreamNotification[] = []
    const unsubscribe = useLiveTraceStore.subscribe((state) => {
      const reasoningOf = (sessionId: string) =>
        (state.liveTurnsBySession[sessionId]?.timeline ?? [])
          .filter((entry) => entry.type === "reasoning")
          .map((entry) => (entry.type === "reasoning" ? entry.text : ""))
          .join("")
      notifications.push({
        aAnswer: state.liveTurnsBySession[SESSION_A]?.answerIntro ?? "",
        aReasoning: reasoningOf(SESSION_A),
        aLastEventAtMs: state.lastEventAtMsBySession[SESSION_A],
        bAnswer: state.liveTurnsBySession[SESSION_B]?.answerIntro ?? "",
        bReasoning: reasoningOf(SESSION_B),
        bLastEventAtMs: state.lastEventAtMsBySession[SESSION_B],
      })
    })

    processHarnessFrame(
      { ev: "text_delta", session_id: SESSION_A, text: "Hel" },
      queryClient
    )
    vi.advanceTimersByTime(1)
    processHarnessFrame(
      { ev: "reasoning_delta", session_id: SESSION_A, text: "Think " },
      queryClient
    )
    vi.advanceTimersByTime(1)
    processHarnessFrame(
      { ev: "text_delta", session_id: SESSION_A, text: "lo" },
      queryClient
    )
    vi.advanceTimersByTime(1)
    processHarnessFrame(
      { ev: "reasoning_delta", session_id: SESSION_A, text: "hard" },
      queryClient
    )
    const lastAAtMs = Date.now()
    vi.advanceTimersByTime(1)
    processHarnessFrame(
      { ev: "text_delta", session_id: SESSION_B, text: "Wor" },
      queryClient
    )
    vi.advanceTimersByTime(1)
    processHarnessFrame(
      { ev: "reasoning_delta", session_id: SESSION_B, text: "Plan" },
      queryClient
    )
    vi.advanceTimersByTime(1)
    processHarnessFrame(
      { ev: "text_delta", session_id: SESSION_B, text: "ld" },
      queryClient
    )
    const lastBAtMs = Date.now()

    // Nothing published from raw delta frames before the existing 16ms batch flush.
    expect(notifications).toHaveLength(0)

    vi.advanceTimersByTime(30)
    unsubscribe()

    expect(notifications).toHaveLength(2)
    expect(notifications[0]).toEqual({
      aAnswer: "Hello",
      aReasoning: "Think hard",
      aLastEventAtMs: lastAAtMs,
      bAnswer: "",
      bReasoning: "",
      bLastEventAtMs: startedAtB,
    })
    expect(notifications[1]).toEqual({
      aAnswer: "Hello",
      aReasoning: "Think hard",
      aLastEventAtMs: lastAAtMs,
      bAnswer: "World",
      bReasoning: "Plan",
      bLastEventAtMs: lastBAtMs,
    })
    const finalState = useLiveTraceStore.getState()
    expect(finalState.liveTurnsBySession[SESSION_A]?.answerIntro).toBe("Hello")
    expect(finalState.liveTurnsBySession[SESSION_A]?.timeline).toEqual([
      { type: "reasoning", id: "reasoning_1", text: "Think hard" },
    ])
    expect(finalState.liveTurnsBySession[SESSION_B]?.answerIntro).toBe("World")
    expect(finalState.liveTurnsBySession[SESSION_B]?.timeline).toEqual([
      { type: "reasoning", id: "reasoning_1", text: "Plan" },
    ])
    expect(finalState.lastEventAtMsBySession[SESSION_A]).toBe(lastAAtMs)
    expect(finalState.lastEventAtMsBySession[SESSION_B]).toBe(lastBAtMs)
  })

  it("copies only the group that receives a new step during a stream", () => {
    const initial = makeStartingTurn({ sessionId: SESSION_A, prompt: "Read files" })
    const step = { id: "r", kind: "read" as const, label: "Read", files: [] }
    const first = applyTraceEvents(initial, [
      { type: "step", groupId: "a", step },
      { type: "step", groupId: "b", step },
    ])!
    const next = applyTraceEvents(first, [
      { type: "reasoning-delta", delta: "Read one more" },
      { type: "step", groupId: "b", step: { ...step, id: "r2" } },
    ])!
    expect(next.timeline?.[0]).toBe(first.timeline?.[0])
    expect(next.groups[0]).toBe(first.groups[0])
    expect(next.groups[1]?.steps).toHaveLength(2)
    expect(first.groups[1]?.steps).toHaveLength(1)
  })

  it("keeps freshness ordering and terminal completion after pending deltas", () => {
    startSessionLiveTurn({
      sessionId: SESSION_A,
      userPrompt: "Keep order",
      startedAtMs: Date.now(),
    })

    processHarnessFrame(
      { ev: "text_delta", session_id: SESSION_A, text: "Hello" },
      queryClient
    )
    vi.advanceTimersByTime(1)
    const statusAtMs = Date.now()
    processHarnessFrame(
      { ev: "session_status", session_id: SESSION_A, status: "running" },
      queryClient
    )
    // A newer non-streaming timestamp must survive the pending delta flush.
    expect(
      useLiveTraceStore.getState().lastEventAtMsBySession[SESSION_A]
    ).toBe(statusAtMs)

    vi.advanceTimersByTime(30)
    expect(
      useLiveTraceStore.getState().liveTurnsBySession[SESSION_A]?.answerIntro
    ).toBe("Hello")
    expect(
      useLiveTraceStore.getState().lastEventAtMsBySession[SESSION_A]
    ).toBe(statusAtMs)

    processHarnessFrame(
      { ev: "turn_done", session_id: SESSION_A, reason: "completed" },
      queryClient
    )

    const state = useLiveTraceStore.getState()
    expect(state.liveTurnsBySession[SESSION_A]).toBeUndefined()
    expect(state.lastEventAtMsBySession[SESSION_A]).toBeUndefined()
    expect(state.completedLiveTurnsBySession[SESSION_A]?.at(-1)).toMatchObject({
      userPrompt: "Keep order",
      answerIntro: "Hello",
    })
  })
})
