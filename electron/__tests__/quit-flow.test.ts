import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { QuitFlow, type QuitFlowOptions } from "../quit-flow"
import type { TerminalCommand } from "../terminal-commands"

/** The app first looks what runs in its terminals. */
const looked = () => vi.advanceTimersByTimeAsync(0)

function setup(overrides: Partial<QuitFlowOptions> = {}) {
  const options = {
    runningSessionIds: () => ["a", "b"],
    runningCommands: async (): Promise<TerminalCommand[]> => [],
    stopsWork: () => true,
    restarts: () => false,
    showInApp: vi.fn(() => true),
    askNative: vi.fn(async () => true),
    closeWindows: vi.fn(),
    cleanup: vi.fn(async () => {}),
    quit: vi.fn(),
    forceExit: vi.fn(),
    ...overrides,
  }
  return { flow: new QuitFlow(options), options }
}

describe("QuitFlow", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it("closes the window before cleaning up when nothing is running", async () => {
    const order: string[] = []
    const { flow, options } = setup({
      runningSessionIds: () => [],
      closeWindows: vi.fn(() => void order.push("windows")),
      cleanup: vi.fn(async () => void order.push("cleanup")),
      quit: vi.fn(() => void order.push("quit")),
    })
    expect(flow.request()).toBe(false)
    // A second Cmd+Q meanwhile changes nothing.
    expect(flow.request()).toBe(false)
    await looked()
    expect(order).toEqual(["windows", "cleanup", "quit"])
    expect(flow.request()).toBe(true)
    expect(options.showInApp).not.toHaveBeenCalled()
  })

  it("asks once while work is running, and staying keeps the app open", async () => {
    const { flow, options } = setup()
    flow.request()
    await looked()
    flow.request()
    expect(options.showInApp).toHaveBeenCalledTimes(1)
    expect(options.showInApp).toHaveBeenCalledWith({
      id: 1,
      sessionIds: ["a", "b"],
      commands: [],
      stopsWork: true,
      restarts: false,
    })
    flow.reply(1, "shown")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(options.askNative).not.toHaveBeenCalled()
    flow.reply(1, "stay")
    expect(flow.isClosing).toBe(false)
    expect(options.cleanup).not.toHaveBeenCalled()

    // Asks again next time, and an old answer does not count.
    flow.request()
    await looked()
    flow.reply(1, "quit")
    expect(flow.isClosing).toBe(false)
    flow.reply(2, "quit")
    expect(flow.isClosing).toBe(true)
  })

  it("asks before a restart that stops work, and tells when the user stays", async () => {
    const onStay = vi.fn()
    const { flow, options } = setup({ restarts: () => true, onStay })
    flow.request()
    await looked()
    expect(options.showInApp).toHaveBeenCalledWith(
      expect.objectContaining({ restarts: true })
    )
    flow.reply(1, "stay")
    expect(onStay).toHaveBeenCalledTimes(1)
  })

  it("restarts at once when the shared engine works on meanwhile", async () => {
    const { flow, options } = setup({
      restarts: () => true,
      stopsWork: () => false,
    })
    flow.request()
    await looked()
    expect(options.showInApp).not.toHaveBeenCalled()
    expect(flow.isClosing).toBe(true)
  })

  it("asks about a command in a terminal, which ends in any case, and only about that", async () => {
    const commands = [{ command: "npm run dev", folder: "shop" }]
    const { flow, options } = setup({
      restarts: () => true,
      stopsWork: () => false,
      runningCommands: async () => commands,
    })
    flow.request()
    await looked()
    expect(options.showInApp).toHaveBeenCalledWith(expect.objectContaining({ sessionIds: [], commands }))
    expect(flow.isClosing).toBe(false)
  })

  it("does not keep the user when it cannot see what runs in the terminals", async () => {
    const { flow } = setup({
      runningSessionIds: () => [],
      runningCommands: () => Promise.reject(new Error("no ps")),
    })
    flow.request()
    await looked()
    expect(flow.isClosing).toBe(true)
  })

  it("falls back to a system dialog when the window cannot answer", async () => {
    const { flow, options } = setup()
    flow.request()
    await looked()
    await vi.advanceTimersByTimeAsync(1500)
    expect(options.askNative).toHaveBeenCalledTimes(1)
    expect(flow.isClosing).toBe(true)
  })

  it("still ends the app when cleanup fails or hangs", async () => {
    const failing = setup({
      runningSessionIds: () => [],
      cleanup: async () => {
        throw new Error("boom")
      },
    })
    failing.flow.request()
    await vi.advanceTimersByTimeAsync(0)
    expect(failing.options.quit).toHaveBeenCalledTimes(1)

    const hanging = setup({
      runningSessionIds: () => [],
      cleanup: () => new Promise(() => {}),
    })
    hanging.flow.request()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(hanging.options.quit).not.toHaveBeenCalled()
    expect(hanging.options.forceExit).toHaveBeenCalledTimes(1)
  })
})
