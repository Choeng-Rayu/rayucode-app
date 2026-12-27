/** @vitest-environment node */

import { HarnessError } from "@rayu-dev/rayucode-sdk"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  isDisconnected,
  isUnreachable,
  RECONNECT_ATTEMPT_LIMIT,
  RECONNECT_WAIT_MS,
  ReconnectLoop,
  runAgainWhenBack,
} from "../shared/reconnect"

const lost = () => Object.assign(new Error("disconnected: gone"), { code: "disconnected" })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("requests while the connection is being restored", () => {
  it("wait and then go on in the order in which they came", async () => {
    let isBack = false
    const loop = new ReconnectLoop(() => {})
    loop.start(async () => {
      if (!isBack) throw lost()
    })
    const done: number[] = []
    for (const n of [1, 2, 3]) void loop.wait().then(() => done.push(n))

    await vi.advanceTimersByTimeAsync(3_500)
    expect(done).toEqual([])
    isBack = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(done).toEqual([1, 2, 3])
    expect(loop.progress).toBeUndefined()
  })

  it("make the next attempts come sooner", async () => {
    const attempts: number[] = []
    const start = Date.now()
    const loop = new ReconnectLoop(() => {})
    loop.start(async () => {
      attempts.push(Date.now() - start)
      throw lost()
    })
    // 1, 2, 4, 8, 15 seconds while nobody waits.
    await vi.advanceTimersByTimeAsync(16_000)
    expect(attempts).toEqual([1_000, 3_000, 7_000, 15_000])

    void loop.wait()
    await vi.advanceTimersByTimeAsync(2_000)
    void loop.wait()
    await vi.advanceTimersByTimeAsync(7_000)
    expect(attempts.slice(4)).toEqual([20_000, 24_000])
    loop.reset()
  })

  it("do not wait for ever", async () => {
    // Nothing is being restored.
    const loop = new ReconnectLoop(() => {})
    await loop.wait()

    // An attempt that hangs.
    const settled = vi.fn()
    loop.start(() => new Promise(() => {}))
    void loop.wait().then(settled)
    await vi.advanceTimersByTimeAsync(RECONNECT_WAIT_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledTimes(1)
    loop.reset()

    // Given up: those who still wait hear it, and nobody waits after that.
    loop.start(async () => {
      throw lost()
    })
    void loop.wait(10 * RECONNECT_WAIT_MS).then(settled)
    await vi.advanceTimersByTimeAsync(4_000 * RECONNECT_ATTEMPT_LIMIT)
    expect(loop.progress?.exhausted).toBe(true)
    expect(settled).toHaveBeenCalledTimes(2)
    await loop.wait()
  })
})

describe("a connection that breaks during a request", () => {
  it("repeats what may run twice, but not for ever and only for this reason", async () => {
    const ok = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValue("chats")
    const chats = runAgainWhenBack(ok)
    await vi.advanceTimersByTimeAsync(0)
    // Not at once: the other connections have not noticed it yet.
    expect(ok).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(300)
    await expect(chats).resolves.toBe("chats")
    expect(ok).toHaveBeenCalledTimes(2)

    const stillLost = vi.fn().mockRejectedValue(lost())
    const failed = expect(runAgainWhenBack(stillLost)).rejects.toThrow("gone")
    await vi.advanceTimersByTimeAsync(1_000)
    await failed
    expect(stillLost).toHaveBeenCalledTimes(3)

    const refused = vi.fn().mockRejectedValue(new Error("busy"))
    await expect(runAgainWhenBack(refused)).rejects.toThrow("busy")
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it("knows the reason by its code, or by the words of the SDK and the bridge", () => {
    const words = ["client closed", "harness connection closed", "daemon connection closed"]
    const errors = [
      lost(),
      { code: "ECONNRESET" },
      ...words.map((word) => new Error(word)),
      new HarnessError("internal", "daemon connection closed"),
      new HarnessError("unknown_session", "not attached to session `s1`; call attach_session first"),
    ]
    for (const error of errors) expect(isDisconnected(error)).toBe(true)
    const others = [
      new Error("MCP server 'files' exited (connection closed)"),
      { code: "busy", message: "Session is busy" },
      "disconnected",
      null,
    ]
    for (const error of others) expect(isDisconnected(error)).toBe(false)
    expect(isUnreachable({ code: "connect_failed" })).toBe(true)
    expect(isDisconnected({ code: "connect_failed" })).toBe(false)
  })
})
