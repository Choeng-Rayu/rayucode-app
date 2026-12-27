/** @vitest-environment node */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AttentionTracker, type AttentionAlert } from "../shared/attention-alerts"

const S = "session_a"

describe("AttentionTracker", () => {
  let alerts: AttentionAlert[]
  let tracker: AttentionTracker
  const kinds = () => alerts.map((a) => a.kind)

  beforeEach(() => {
    vi.useFakeTimers()
    alerts = []
    tracker = new AttentionTracker({ onAlert: (a) => alerts.push(a) })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("alerts once per approval request, even when it is replayed on re-attach", () => {
    const frame = {
      ev: "permission_request",
      session_id: S,
      request_id: "r1",
      tool_name: "bash",
      description: "rm -rf secret-dir",
    }
    tracker.handleFrame(frame)
    vi.advanceTimersByTime(1_000)
    tracker.handleFrame(frame)
    vi.advanceTimersByTime(1_000)
    expect(kinds()).toEqual(["permission"])
    expect(alerts[0]?.body).toContain("bash")
    expect(JSON.stringify(alerts)).not.toContain("secret-dir")
  })

  it("stays silent when a request is answered at once", () => {
    tracker.handleFrame({ ev: "permission_request", session_id: S, request_id: "r1" })
    tracker.handleFrame({ ev: "permission_resolved", session_id: S, request_id: "r1" })
    tracker.handleFrame({ ev: "question_request", session_id: S, request_id: "q1" })
    tracker.handleFrame({ ev: "question_closed", session_id: S, request_id: "q1" })
    vi.advanceTimersByTime(5_000)
    expect(alerts).toEqual([])
  })

  it("still alerts for an agent when the turn of the main agent ends", () => {
    const ask = (request_id: string, description: string) =>
      tracker.handleFrame({ ev: "permission_request", session_id: S, request_id, description })
    ask("own", "Run `ls`")
    ask("agent", "Worker otter: Run `ls`")
    tracker.handleFrame({ ev: "turn_done", session_id: S })
    vi.advanceTimersByTime(5_000)
    expect(kinds()).toEqual(["permission"])
  })

  it("resolving one request keeps the alert of another", () => {
    tracker.handleFrame({ ev: "permission_request", session_id: S, request_id: "r1" })
    tracker.handleFrame({ ev: "question_request", session_id: S, request_id: "q1" })
    tracker.handleFrame({ ev: "permission_resolved", session_id: S, request_id: "r1" })
    vi.advanceTimersByTime(5_000)
    expect(kinds()).toEqual(["question"])
  })

  it("alerts once for a failed turn that sends both error and turn_stopped", () => {
    tracker.handleFrame({ ev: "message_accepted", session_id: S })
    tracker.handleFrame({ ev: "error", session_id: S, message: "boom" })
    tracker.handleFrame({ ev: "turn_stopped", session_id: S, reason: "failure" })
    expect(kinds()).toEqual(["failed"])
  })

  it("ignores request-scoped errors and stops the user asked for", () => {
    tracker.handleFrame({ ev: "message_accepted", session_id: S })
    tracker.handleFrame({ ev: "error", session_id: S, reply_to: 4 })
    expect(tracker.runningCount).toBe(1)
    tracker.handleFrame({ ev: "turn_stopped", session_id: S, reason: "interrupted" })
    expect(alerts).toEqual([])
    expect(tracker.runningCount).toBe(0)
  })

  it("alerts for long turns only, also when idle arrives before turn_done", () => {
    tracker.handleFrame({ ev: "message_accepted", session_id: S })
    vi.advanceTimersByTime(5_000)
    tracker.handleFrame({ ev: "turn_done", session_id: S })
    expect(alerts).toEqual([])

    tracker.handleFrame({ ev: "session_status", session_id: S, status: "running" })
    vi.advanceTimersByTime(31_000)
    tracker.handleFrame({ ev: "session_status", session_id: S, status: "idle" })
    tracker.handleFrame({ ev: "turn_done", session_id: S })
    expect(kinds()).toEqual(["finished"])
  })

  it("reset drops running turns and waiting alerts", () => {
    tracker.handleFrame({ ev: "message_accepted", session_id: S })
    tracker.handleFrame({ ev: "permission_request", session_id: S, request_id: "r1" })
    tracker.reset()
    vi.advanceTimersByTime(5_000)
    expect(tracker.runningCount).toBe(0)
    expect(alerts).toEqual([])
  })
})
