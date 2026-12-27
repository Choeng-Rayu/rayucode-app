/** @vitest-environment node */

import { beforeEach, describe, expect, it } from "vitest"

import { WindowCatchUp, type EngineFrame } from "../window-catch-up"

const SHOP = "session_shop"
let catchUp: WindowCatchUp
const say = (ev: string, more: EngineFrame = {}) =>
  catchUp.record({ ev, session_id: SHOP, ...more })
/** What a new window hears, as "event" or "event:text". */
const heard = () =>
  catchUp.frames().map(({ ev, text, delta, status }) => {
    const said = text ?? delta ?? status
    return said === undefined ? String(ev) : `${String(ev)}:${String(said)}`
  })

describe("WindowCatchUp", () => {
  beforeEach(() => {
    catchUp = new WindowCatchUp()
  })

  it("tells a new window the running turn from its start", () => {
    say("peer_user_message", { content: "Fix the price" })
    say("message_accepted")
    say("reasoning_delta", { text: "I read " })
    say("reasoning_delta", { text: "the files." })
    say("text_delta", { text: "One " })
    say("text_delta", { text: "moment." })
    say("tool_start", { call_id: "c1" })
    say("tool_input_delta", { call_id: "c1", delta: "{" })
    say("tool_input_delta", { call_id: "c1", delta: "}" })
    say("tool_input_delta", { call_id: "c2", delta: "{}" })
    say("text_delta", { text: "Done." })
    expect(heard()).toEqual([
      "session_status:running",
      "peer_user_message",
      "message_accepted",
      "reasoning_delta:I read the files.",
      "text_delta:One moment.",
      "tool_start",
      "tool_input_delta:{}",
      "tool_input_delta:{}",
      "text_delta:Done.",
    ])
  })

  it("starts again at a message that goes into a running turn", () => {
    say("peer_user_message", { content: "Fix the price" })
    say("model_info", { model: "m" })
    say("text_delta", { text: "This is in the history." })
    say("soft_interrupt_injected")
    say("peer_user_message", { content: "And the footer" })
    say("text_delta", { text: "Now the footer." })
    expect(heard()).toEqual([
      "session_status:running",
      "model_info",
      "peer_user_message",
      "text_delta:Now the footer.",
    ])
  })

  it("does not change the events that other windows got", () => {
    const first = { ev: "text_delta", session_id: SHOP, text: "a" }
    catchUp.record(first)
    say("text_delta", { text: "b" })
    expect(first.text).toBe("a")
  })

  it("has nothing to tell when no chat is working", () => {
    say("model_info", { model: "m" })
    say("session_status", { status: "idle" })
    catchUp.record({ ev: "config_changed" })
    expect(heard()).toEqual([])
    for (const end of ["turn_done", "turn_stopped", "turn_aborted", "error"]) {
      say("text_delta", { text: "a" })
      expect(heard()).toHaveLength(2)
      say(end)
      expect(heard()).toEqual([])
    }
  })

  it("goes on after an error that only answers a request", () => {
    say("text_delta", { text: "a" })
    say("error", { reply_to: 4 })
    say("error", { non_turn: true })
    expect(heard()).toEqual(["session_status:running", "text_delta:a"])
  })

  it("keeps only the last word on things that change all the time", () => {
    say("turn_start")
    say("token_usage", { status: 1 })
    say("text_delta", { text: "a" })
    say("token_usage", { status: 2 })
    expect(heard()).toEqual([
      "session_status:running",
      "turn_start",
      "text_delta:a",
      "token_usage:2",
    ])
  })

  it("passes on questions until they are answered", () => {
    say("turn_start")
    say("permission_request", { request_id: "p1", description: "Run `ls`" })
    say("question_request", { request_id: "q1" })
    expect(heard().slice(2)).toEqual(["permission_request", "question_request"])
    say("permission_resolved", { request_id: "p1" })
    expect(heard().slice(2)).toEqual(["question_request"])
    say("question_closed", { request_id: "q1" })
    expect(heard().slice(2)).toEqual([])
  })

  it("forgets the questions of a turn that has ended, but not those of its agents", () => {
    say("turn_start")
    say("permission_request", { request_id: "own", description: "Run `ls`" })
    say("permission_request", { request_id: "agent", description: "Worker otter: Run `ls`" })
    say("turn_done")
    expect(catchUp.frames().map((frame) => frame.request_id)).toEqual(["agent"])
    say("permission_resolved", { request_id: "agent" })
    expect(heard()).toEqual([])
  })

  it("knows how the agents are doing, for the last six chats", () => {
    for (let i = 0; i < 8; i += 1) {
      catchUp.record({ ev: "swarm_status", session_id: `s${i}`, status: "old" })
    }
    catchUp.record({ ev: "swarm_status", session_id: "s7", status: "new" })
    expect(catchUp.frames().map((frame) => frame.session_id)).toEqual([
      "s2",
      "s3",
      "s4",
      "s5",
      "s6",
      "s7",
    ])
    expect(heard()[5]).toBe("swarm_status:new")
  })

  it("only says that the chat is working when the turn is too long to keep", () => {
    say("text_delta", { text: "x".repeat(8_000_001) })
    say("text_delta", { text: "more" })
    expect(heard()).toEqual(["session_status:running"])
    say("turn_done")
    say("text_delta", { text: "Next turn" })
    expect(heard()).toEqual(["session_status:running", "text_delta:Next turn"])
  })

  it("forgets everything when the engine is gone", () => {
    say("text_delta", { text: "a" })
    say("permission_request", { request_id: "p1" })
    say("swarm_status")
    catchUp.clear()
    expect(heard()).toEqual([])
  })
})
