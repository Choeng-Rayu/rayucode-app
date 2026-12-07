import { describe, expect, it, vi } from "vitest"
import {
  HostDeltaCoalescer,
  type CoalesceableFrame,
} from "../shared/host-delta-coalescer"
import { SessionOperationQueue } from "../shared/session-lock"

describe("HostDeltaCoalescer", () => {
  it("emits first delta immediately (0ms) and coalesces burst follow-ups into one 16ms frame", () => {
    vi.useFakeTimers()
    const sent: CoalesceableFrame[] = []
    const coalescer = new HostDeltaCoalescer((f) => sent.push(f), {
      windowMs: 16,
    })

    for (let i = 0; i < 20; i++) {
      coalescer.push({
        ev: "text_delta",
        session_id: "s1",
        message_id: "m1",
        text: "a",
        seq: i + 1,
      })
    }

    // Leading edge delivered immediately; remaining 19 coalesced inside 16ms window.
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      ev: "text_delta",
      session_id: "s1",
      text: "a",
      seq: 1,
    })

    vi.advanceTimersByTime(16)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({
      ev: "text_delta",
      session_id: "s1",
      text: "a".repeat(19),
      seq: 20,
    })

    coalescer.dispose()
    vi.useRealTimers()
  })

  it("flushes pending deltas synchronously before any non-delta event", () => {
    vi.useFakeTimers()
    const sent: CoalesceableFrame[] = []
    const coalescer = new HostDeltaCoalescer((f) => sent.push(f), {
      windowMs: 16,
    })

    coalescer.push({ ev: "text_delta", session_id: "s1", text: "hello " })
    coalescer.push({ ev: "text_delta", session_id: "s1", text: "world" })
    coalescer.push({ ev: "text_delta", session_id: "s1", text: "!" })
    coalescer.push({ ev: "turn_done", session_id: "s1" })

    expect(sent).toEqual([
      { ev: "text_delta", session_id: "s1", text: "hello " },
      { ev: "text_delta", session_id: "s1", text: "world!" },
      { ev: "turn_done", session_id: "s1" },
    ])

    coalescer.dispose()
    vi.useRealTimers()
  })

  it("caps sustained token streams to <=1 emit per 16ms window without double-pumping", () => {
    vi.useFakeTimers()
    const sent: CoalesceableFrame[] = []
    const coalescer = new HostDeltaCoalescer((f) => sent.push(f), {
      windowMs: 16,
    })

    for (let i = 0; i < 10; i++) {
      coalescer.push({ ev: "text_delta", session_id: "s1", text: String(i) })
      vi.advanceTimersByTime(4)
    }
    vi.advanceTimersByTime(32)

    expect(sent.map((f) => f.text).join("")).toBe("0123456789")
    expect(sent.length).toBeLessThanOrEqual(4)

    // After quiet window, next delta emits immediately at 0ms.
    const before = sent.length
    coalescer.push({ ev: "text_delta", session_id: "s1", text: "!" })
    expect(sent.length).toBe(before + 1)
    expect(sent.at(-1)?.text).toBe("!")

    coalescer.dispose()
    vi.useRealTimers()
  })
})

describe("SessionOperationQueue", () => {
  it("runs distinct sessions concurrently while serializing within a single session", async () => {
    const queue = new SessionOperationQueue()
    const log: string[] = []
    let releaseA!: () => void
    const gateA = new Promise<void>((r) => {
      releaseA = r
    })

    const pA1 = queue.runForSession("sA", async () => {
      log.push("A1:start")
      await gateA
      log.push("A1:end")
    })
    const pA2 = queue.runForSession("sA", async () => {
      log.push("A2:run")
    })
    const pB = queue.runForSession("sB", async () => {
      log.push("B:run")
    })

    await pB
    expect(log).toEqual(["A1:start", "B:run"])
    releaseA()
    await Promise.all([pA1, pA2])
    expect(log).toEqual(["A1:start", "B:run", "A1:end", "A2:run"])
  })
})
