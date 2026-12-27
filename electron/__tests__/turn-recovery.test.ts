/** @vitest-environment node */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ANSWER_NOW, CONNECTION_LOST, fateOf, TurnRecovery } from "../shared/turn-recovery"

type Row = Parameters<typeof fateOf>[0][number]

const LOST = { ev: "turn_stopped", message: CONNECTION_LOST }
const GONE = { ev: "error", code: "internal", message: "daemon connection closed" }
const CONTINUE = { ev: "session_recovery", continuation_message: "Go on where you left off." }

const user = (content: string): Row => ({ role: "user", content, visibility: "visible" })
const note: Row = { role: "user", content: "[auto] A note", visibility: "hidden" }
const answer = (content = "Done."): Row => ({ role: "assistant", content, response_stats: {} })
const tool: Row = { role: "tool", content: "ok" }
const disconnected = () => Object.assign(new Error("closed"), { code: "disconnected" })

const create = (options: { history?: Row[]; isWorking?: boolean; isLost?: boolean } = {}) => {
  const ask = vi.fn().mockResolvedValue(undefined)
  const add = vi.fn().mockResolvedValue(undefined)
  const takeBack = vi.fn().mockResolvedValue(undefined)
  const attach = vi.fn(async (_sessionId: string) => {
    if (options.isLost) throw new Error("still lost")
    return {
      getHistory: async () => options.history ?? [],
      sendMessageWithReminder: ask,
      softInterruptWithId: add,
      cancelSoftInterruptsById: takeBack,
    }
  })
  const shown: string[] = []
  const working: boolean[] = []
  const recovery = new TurnRecovery({
    attach,
    isWorking: () => options.isWorking ?? false,
    markWorking: (_, isWorking) => working.push(isWorking),
    show: (frame) =>
      shown.push(frame.ev === "text_replace" && frame.text ? `${frame.ev}: ${frame.text}` : frame.ev),
  })
  const close = vi.fn()
  const comes = (...frames: (string | object)[]) =>
    frames.map((frame) =>
      recovery.takes("chat", typeof frame === "string" ? { ev: frame } : frame, { close })
    )
  const send = (text: string, ...frames: (string | object)[]) => {
    recovery.sent("chat", { text })
    comes(...frames)
  }
  /** What the engine was asked: the text, or the note in brackets. */
  const asked = () => ask.mock.calls.map(([, text, , note]) => text || `(${note})`)
  const added = () => add.mock.calls.map(([, , { clientId }]) => clientId as string)
  return { added, ask, asked, attach, close, comes, options, recovery, send, shown, takeBack, working }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("a connection that is lost during a turn", () => {
  it("sends the message again when it has not arrived", async () => {
    const { asked, comes, recovery, send, shown } = create({ history: [user("old"), answer()] })
    send("hi", "session_status", "token_usage", { ev: "error", reply_to: 7 })
    recovery.takes("other", { ev: "tool_start" }, { close() {} })
    expect(comes(LOST)).toEqual([true])
    await recovery.recover("chat")
    expect([asked(), shown]).toEqual([["hi"], []])
  })

  it("asks for the answer when only the message is there, and clears the page", async () => {
    const { asked, recovery, send, shown } = create({ history: [user("hi")] })
    send("hi", "message_accepted", "reasoning_delta", "text_delta", "token_usage")
    await recovery.recover("chat")
    expect([asked(), shown]).toEqual([[`(${ANSWER_NOW})`], ["text_replace"]])
  })

  it("only shows the whole answer when the engine had finished it", async () => {
    for (const events of [["text_delta"], ["tool_start", "text_delta"], []]) {
      const { asked, recovery, send, shown } = create({ history: [user("hi"), tool, answer()] })
      send("hi", ...events)
      await recovery.recover("chat")
      expect([asked(), shown]).toEqual([[], ["text_replace: Done.", "turn_done"]])
    }
  })

  it("leaves it to the user once the agent has acted", async () => {
    for (const ev of ["tool_start", "permission_request", "something_new"]) {
      const { asked, recovery, send, shown } = create({ history: [user("hi")] })
      send("hi", "text_delta", ev, "text_delta")
      await recovery.recover("chat")
      expect([asked(), shown]).toEqual([[], ["turn_stopped"]])
    }
    // The page has not seen it, but the history has.
    const { asked, recovery, send, shown } = create({ history: [user("hi"), tool] })
    send("hi")
    await recovery.recover("chat")
    expect([asked(), shown]).toEqual([[], ["turn_stopped"]])
  })

  it("goes on silently when the engine still works, as often as needed", async () => {
    const { asked, recovery, send, shown } = create({ isWorking: true })
    send("hi", "text_delta", "tool_start")
    for (let time = 0; time < 3; time++) await recovery.recover("chat")
    expect([asked(), shown]).toEqual([[], []])
  })

  it("asks again only once", async () => {
    const { asked, recovery, send, shown } = create()
    send("hi")
    await Promise.all([recovery.recover("chat"), recovery.recover("chat")])
    expect([asked(), shown]).toEqual([["hi"], []])
    await recovery.recover("chat")
    expect([asked(), shown]).toEqual([["hi"], ["turn_stopped"]])
  })

  it("does not ask again when the user has stopped the chat or sent something new", async () => {
    const stopped = create()
    stopped.send("hi", "message_accepted")
    stopped.recovery.stopped("chat")
    expect(stopped.comes(LOST)).toEqual([false])

    const inTheMeantime = create()
    inTheMeantime.send("hi", "message_accepted")
    const recovering = inTheMeantime.recovery.recover("chat")
    inTheMeantime.recovery.stopped("chat")
    await recovering
    expect([inTheMeantime.asked(), inTheMeantime.shown]).toEqual([[], []])

    const newer = create()
    newer.send("hi", "message_accepted")
    const old = newer.recovery.recover("chat")
    newer.send("no, this")
    await old
    expect([newer.asked(), newer.shown]).toEqual([[], []])
  })

  it("tries again when a newer connection replaces its own, but not for ever", async () => {
    const recover = async (recovery: TurnRecovery) => {
      void recovery.recover("chat")
      await vi.runAllTimersAsync()
    }
    const once = create()
    once.ask.mockRejectedValueOnce(disconnected())
    once.attach.mockRejectedValueOnce(Object.assign(new Error("no answer"), { code: "connect_failed" }))
    once.send("hi")
    await recover(once.recovery)
    expect([once.asked(), once.shown]).toEqual([["hi", "hi"], []])
    // What failed must not look like work.
    expect(once.working).toEqual([true, false, true])

    const always = create()
    always.ask.mockRejectedValue(disconnected())
    always.send("hi")
    await recover(always.recovery)
    expect([always.asked().length, always.shown]).toEqual([3, ["turn_stopped"]])

    const refused = create()
    refused.ask.mockRejectedValue(new Error("no"))
    refused.send("hi")
    await recover(refused.recovery)
    expect([refused.asked().length, refused.shown]).toEqual([1, ["turn_stopped"]])
  })

  it("keeps pictures, and tells the chat when the engine stays away", async () => {
    const images = [{ media_type: "image/png", data: "aGk=" }] as never
    const { ask, recovery } = create()
    recovery.sent("chat", { text: "hi", images })
    await recovery.recover("chat")
    expect(ask).toHaveBeenCalledWith("chat", "hi", images, undefined, { waitForAccept: true })

    const lost = create({ isLost: true })
    lost.send("hi")
    await lost.recovery.recover("chat")
    expect(lost.shown).toEqual(["turn_stopped"])
  })

  it("follows a turn that began elsewhere, but does not repeat it", async () => {
    const finished = create({ history: [user("hi"), answer(), note, answer()] })
    finished.comes("text_delta")
    await finished.recovery.recover("chat")
    expect([finished.asked(), finished.shown]).toEqual([[], ["text_replace: Done.", "turn_done"]])

    const unanswered = create({ history: [user("hi"), answer(), note] })
    await unanswered.recovery.recover("chat")
    expect([unanswered.asked(), unanswered.shown]).toEqual([[`(${ANSWER_NOW})`], []])

    const begun = create({ history: [user("hi"), answer(), note, tool] })
    await begun.recovery.recover("chat")
    expect([begun.asked(), begun.shown]).toEqual([[], ["turn_stopped"]])
  })
})

describe("an update of the engine in the middle of a turn", () => {
  const history = [user("hi"), tool, answer("Half of i")]

  it("goes on with the words of the engine, also when the agent had acted", async () => {
    const { asked, attach, comes, recovery, send, shown } = create({ history })
    attach.mockImplementationOnce(async (sessionId) => {
      comes(CONTINUE)
      return attach(sessionId)
    })
    // The old engine says "done" although it has only stopped.
    send("hi", "tool_start", "text_delta", "turn_done")
    vi.advanceTimersByTime(2_000)
    recovery.closed("chat")
    await vi.runAllTimersAsync()
    expect([asked(), shown]).toEqual([["(Go on where you left off.)"], []])

    // The next update, before the end of the same turn: the page has to separate the parts.
    comes("text_delta", CONTINUE, LOST)
    await vi.runAllTimersAsync()
    expect([asked().length, shown]).toEqual([2, ["text_delta"]])
  })

  it("goes on whoever has opened the chat, and however late", async () => {
    const { asked, comes, recovery, send, shown } = create({ history })
    send("hi", "text_delta", "turn_done")
    vi.advanceTimersByTime(60_000)
    comes(CONTINUE)
    await vi.runAllTimersAsync()
    expect([asked(), shown]).toEqual([["(Go on where you left off.)"], []])

    // Not when the user has stopped it, and not in a chat that this app has not used.
    send("hi", "text_delta")
    recovery.stopped("chat")
    comes(CONTINUE)
    recovery.takes("other", CONTINUE, { close() {} })
    await vi.runAllTimersAsync()
    expect(asked().length).toBe(1)
  })

  it("leaves it alone when another window has continued it already", async () => {
    const { asked, comes, options, send, shown } = create({ history, isWorking: true })
    send("hi", "text_delta", "turn_done")
    comes(CONTINUE)
    await vi.runAllTimersAsync()
    // The words are used up: they do not fit for a later break.
    options.isWorking = false
    comes("text_delta", LOST)
    await vi.runAllTimersAsync()
    expect([asked(), shown]).toEqual([[], ["text_replace: Half of i", "turn_done"]])
  })

  it("does not lose a message that was sent right then", async () => {
    // The old engine does not answer any more, and the new one does not know the message.
    const lost = create({ history })
    lost.recovery.read("chat", history)
    lost.send("and this?")
    lost.comes(LOST, CONTINUE)
    await vi.runAllTimersAsync()
    expect(lost.ask.mock.calls.map(([, text, , words]) => [text, words])).toEqual([
      ["and this?", "Go on where you left off."],
    ])

    // It comes when the chat is back, before anybody has continued it.
    const next = create({ history })
    next.send("hi", "text_delta", "turn_done", CONTINUE)
    expect(next.recovery.sent("chat", { text: "and this?" })).toBe("Go on where you left off.")
    await vi.runAllTimersAsync()
    expect(next.asked()).toEqual([])
    expect(next.recovery.sent("chat", { text: "and that?" })).toBeUndefined()
  })

  it("asks for all chats when all connections are closed", async () => {
    const { attach, recovery, send } = create()
    send("hi", "text_delta", "turn_done")
    recovery.sent("other", { text: "ho" })
    recovery.takes("other", { ev: "turn_done" }, { close() {} })
    recovery.sent("third", { text: "still open: the pool says it" })
    recovery.closed()
    await vi.runAllTimersAsync()
    expect(attach.mock.calls).toEqual([["chat"], ["other"]])
  })

  it("has nothing to do when the turn was really over", async () => {
    const { asked, attach, recovery, send, shown } = create()
    send("hi", "text_delta", "turn_done")
    recovery.closed("chat")
    await vi.runAllTimersAsync()
    expect([asked(), shown, attach.mock.calls.length]).toEqual([[], [], 1])

    // Long after the end nobody waits for this chat.
    send("hi", "text_delta", "turn_done")
    vi.advanceTimersByTime(60_000)
    recovery.closed("chat")
    recovery.closed("never used")
    expect(attach).toHaveBeenCalledTimes(1)
  })

  it("stays silent when the turn was over and the engine stays away", async () => {
    const { recovery, send, shown } = create({ isLost: true })
    send("hi", "text_delta", "turn_done")
    recovery.closed("chat")
    await vi.runAllTimersAsync()
    expect(shown).toEqual([])
  })
})

describe("what the user adds while the agent works", () => {
  const steer = (clientId: string) => ({ text: `text of ${clientId}`, clientId })
  const add = async ({ recovery }: ReturnType<typeof create>, ...ids: string[]) => {
    for (const id of ids) await recovery.steer("chat", steer(id), async () => {})
  }
  const lose = async ({ comes }: ReturnType<typeof create>) => {
    comes(LOST)
    await vi.runAllTimersAsync()
  }

  it("goes along when the answer begins anew", async () => {
    const chat = create({ history: [user("hi")] })
    chat.send("hi", "text_delta")
    await add(chat, "a", "b", "c")
    chat.recovery.unsteer("chat", "b")
    chat.comes({ ev: "soft_interrupt_injected", display_role: "system" })
    await lose(chat)
    expect([chat.asked(), chat.added()]).toEqual([[`(${ANSWER_NOW})`], ["a", "c"]])

    // Taken back: all of it.
    chat.recovery.unsteer("chat")
    chat.comes("text_delta")
    await lose(chat)
    expect(chat.added()).toEqual(["a", "c"])
  })

  it("goes along after an update of the engine, but never twice", async () => {
    const chat = create({ history: [user("hi"), answer("Half of i")] })
    chat.send("hi", "text_delta")
    await add(chat, "a")
    // Older engines do not know this request.
    chat.takeBack.mockRejectedValue(new Error("unknown request"))
    chat.comes("turn_done", CONTINUE)
    await vi.runAllTimersAsync()
    expect([chat.asked(), chat.added()]).toEqual([["(Go on where you left off.)"], ["a"]])
    // The new engine could have kept it.
    expect(chat.takeBack).toHaveBeenCalledWith("chat", ["a"])
    expect(chat.takeBack.mock.invocationCallOrder[0]).toBeLessThan(chat.ask.mock.invocationCallOrder[0])
  })

  it("begins a new turn when the answer was finished", async () => {
    const chat = create({ history: [user("hi"), answer()] })
    chat.send("hi", "text_delta")
    await add(chat, "a")
    await lose(chat)
    expect([chat.asked(), chat.added(), chat.shown]).toEqual([[], ["a"], ["text_replace: Done."]])
  })

  it("is not repeated when the engine has it", async () => {
    const working = create({ isWorking: true })
    working.send("hi", "text_delta")
    await add(working, "a")
    await lose(working)
    expect(working.added()).toEqual([])

    // The agent answers it already, so it is the last message now.
    const arrived = create({ history: [user("hi"), tool, user("text of a")] })
    arrived.send("hi", "tool_start")
    await add(arrived, "a", "b")
    arrived.comes({ ev: "soft_interrupt_injected", client_ids: ["a"] }, "text_delta")
    await lose(arrived)
    expect([arrived.asked(), arrived.added()]).toEqual([[`(${ANSWER_NOW})`], ["b"]])
  })

  it("is not lost when the connection breaks on the way", async () => {
    const fails = (error: Error) => async () => {
      throw error
    }
    const chat = create({ isWorking: true })
    chat.send("hi", "text_delta")
    await chat.recovery.steer("chat", steer("a"), fails(disconnected()))
    await lose(chat)
    expect(chat.added()).toEqual(["a"])

    // Nobody would hand it over later: the page has to know.
    const refused = chat.recovery.steer("chat", steer("b"), fails(new Error("no")))
    await expect(refused).rejects.toThrow("no")
    chat.comes("turn_done")
    const late = chat.recovery.steer("chat", steer("c"), fails(disconnected()))
    await expect(late).rejects.toThrow("closed")
    const unknown = chat.recovery.steer("other", steer("d"), fails(disconnected()))
    await expect(unknown).rejects.toThrow("closed")
  })
})

describe("frames about the connection", () => {
  it("are kept from the page when the engine behind the bridge is gone", () => {
    const { close, comes, send, working } = create()
    expect(comes(GONE)).toEqual([true])
    expect([working, close.mock.calls.length]).toEqual([[], 1])

    // Only the closing starts the recovery, so the turn must not look finished.
    send("hi", "text_delta")
    expect(comes(GONE)).toEqual([true])
    expect([working, close.mock.calls.length]).toEqual([[true], 2])
  })

  it("are shown when they are about anything else", () => {
    const { close, comes, send } = create()
    send("hi")
    const busy = { ev: "error", code: "busy", message: "Already processing a message" }
    expect(comes({ ...GONE, reply_to: 3 }, busy)).toEqual([false, false])
    send("hi")
    expect(comes({ ev: "turn_stopped", message: "Stopped by the user" })).toEqual([false])
    expect(close).not.toHaveBeenCalled()
  })

  it("hide that the engine was already busy with what was asked again", async () => {
    const { comes, recovery, send } = create()
    send("hi")
    await recovery.recover("chat")
    expect(comes({ ev: "error", code: "busy", message: "Already processing a message" })).toEqual([true])
  })
})

describe("what has become of a message", () => {
  const fate = (history: Row[], hasArrived = false, messagesBefore = 0) =>
    fateOf(history, { message: { text: "go on\n" }, messagesBefore, hasArrived })

  it("is read from the history", () => {
    expect(fate([])).toBe("missing")
    expect(fate([user("hi"), answer()])).toBe("missing")
    expect(fate([user("hi"), answer(), user("go on")])).toBe("unanswered")
    expect(fate([user("go on"), note])).toBe("unanswered")
    expect(fate([user("go on"), answer("Half of i"), note])).toBe("unanswered")
    expect(fate([user("go on"), tool])).toBe("begun")
    expect(fate([user("go on"), { ...answer(), response_stats: undefined }, tool])).toBe("begun")
    expect(fate([user("go on"), tool, answer()])).toBe("answered")
    // The engine may change a text a little.
    expect(fate([user("[note] go on"), answer()], true)).toBe("answered")
    // Older engines have no statistics.
    expect(fate([user("go on"), { ...answer(), response_stats: undefined }])).toBe("answered")
  })

  it("is not confused by the same words from before", async () => {
    const before = [user("go on"), answer()]
    expect(fate(before, false, 1)).toBe("missing")
    expect(fate(before, true, 1)).toBe("answered")
    expect(fate([...before, user("go on"), answer()], false, 1)).toBe("answered")

    const { asked, recovery, send } = create({ history: before })
    recovery.read("chat", before)
    send("go on")
    await recovery.recover("chat")
    expect(asked()).toEqual(["go on"])
  })
})
