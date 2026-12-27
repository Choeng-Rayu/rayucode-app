import assert from "node:assert/strict";
import { test } from "node:test";
import { RunningTurns } from "../host/runtime/runningTurns.js";

const chat = "ses_1";
const frame = (ev: string, more: Record<string, unknown> = {}) => ({
  ev,
  session_id: chat,
  ...more,
});
const saved = (...roles: string[]) =>
  roles.map((entry) => {
    const [role, content = ""] = entry.split(":");
    return { role, content };
  });

test("a new page gets the whole running turn, with the prompt that started it", () => {
  const turns = new RunningTurns(() => 1_000);
  turns.setSentPrompt(chat, "Fix the price");
  turns.note(frame("message_accepted"));
  turns.setSentPrompt(chat, undefined);
  turns.note(frame("reasoning_delta", { text: "Let me " }));
  turns.note(frame("reasoning_delta", { text: "look." }));
  turns.note(frame("tool_start", { call_id: "c1", name: "bash" }));
  turns.note(frame("tool_input_delta", { call_id: "c1", delta: "{" }));
  turns.note(frame("tool_input_delta", { call_id: "c1", delta: "}" }));
  turns.note(frame("tool_done", { call_id: "c1", name: "bash", output: "ok" }));
  turns.note(frame("swarm_status"));

  assert.deepEqual(turns.view(chat), {
    sessionId: chat,
    prompt: "Fix the price",
    startedAtMs: 1_000,
    frames: [
      frame("reasoning_delta", { text: "Let me look." }),
      frame("tool_start", { call_id: "c1", name: "bash" }),
      frame("tool_input_delta", { call_id: "c1", delta: "{}" }),
      frame("tool_done", { call_id: "c1", name: "bash", output: "ok" }),
    ],
  });

  // The saved messages end with the prompt, so that no step is shown twice.
  assert.equal(
    turns.savedCount(
      chat,
      saved("user:hi", "assistant:Hello", "user:Fix the price", "assistant:Let", "tool:ok"),
    ),
    3,
  );

  turns.note(frame("turn_done"));
  assert.equal(turns.view(chat), undefined);
  assert.equal(turns.savedCount(chat, saved("user:hi", "assistant:Hello")), 2);
});

test("a turn from another app, or one that a background task woke up, is whole as well", () => {
  const turns = new RunningTurns();
  turns.note(frame("peer_user_message", { content: "From the phone" }));
  turns.note(frame("message_accepted"));
  turns.note(frame("text_delta", { text: "On it" }));
  assert.equal(turns.view(chat)?.prompt, "From the phone");

  // A message to the running turn does not start another one.
  turns.note(frame("peer_user_message", { content: "and the tests" }));
  assert.equal(turns.view(chat)?.prompt, "From the phone");
  assert.equal(turns.view(chat)?.frames.length, 2);

  turns.note(frame("turn_stopped", { reason: "interrupted" }));
  turns.note(frame("message_accepted"));
  turns.note(frame("text_delta", { text: "The task is done" }));
  assert.equal(turns.view(chat)?.prompt, undefined);
  assert.equal(
    turns.savedCount(chat, saved("user:a", "assistant:b", "user:notice", "assistant:c")),
    3,
  );
});

test("of a turn that already ran, saved steps are not brought again", () => {
  const turns = new RunningTurns();
  turns.join(chat);
  assert.deepEqual(turns.view(chat)?.frames, []);
  turns.note(frame("text_delta", { text: "t. I write my part." }));
  assert.equal(turns.savedCount(chat, saved("user:Do it", "assistant:I look", "tool:x")), 3);

  // More gets saved while the turn goes on. Its first page has these steps from the frames.
  turns.note(frame("tool_start", { call_id: "c2" }));
  turns.note(frame("tool_done", { call_id: "c2" }));
  turns.note(frame("text_delta", { text: "I check it." }));
  assert.equal(
    turns.savedCount(
      chat,
      saved("user:Do it", "assistant:I look", "tool:x", "assistant:I write", "tool:y"),
    ),
    3,
  );
  assert.equal(turns.view(chat)?.frames.length, 4);
  assert.equal(turns.view(chat)?.prompt, undefined);
});

test("steps that ended before the saved messages were read are left to those", () => {
  const turns = new RunningTurns();
  turns.note(frame("tool_start", { call_id: "a" }));
  turns.note(frame("tool_start", { call_id: "b" }));
  turns.note(frame("tool_done", { call_id: "a" }));
  turns.note(frame("tool_done", { call_id: "b" }));
  turns.note(frame("tool_start", { call_id: "c" }));
  assert.equal(turns.savedCount(chat, saved("user:Do it", "assistant:x", "tool:a", "tool:b")), 4);
  assert.deepEqual(turns.view(chat)?.frames, [frame("tool_start", { call_id: "c" })]);
});

test("an open question comes last, until it is answered", () => {
  const turns = new RunningTurns();
  turns.setSentPrompt(chat, "Ask me");
  turns.note(frame("message_accepted"));
  turns.note(frame("question_request", { request_id: "q1" }));
  turns.note(frame("token_usage", { input: 1 }));
  assert.equal(turns.hasQuestion(chat), true);
  assert.equal(turns.view(chat)?.frames.at(-1)?.ev, "question_request");

  turns.note(frame("question_closed", { request_id: "another" }));
  assert.equal(turns.hasQuestion(chat), true);
  turns.note(frame("question_closed", { request_id: "q1" }));
  assert.equal(turns.hasQuestion(chat), false);
});

test("a very long turn is not kept, and a failed request does not end a turn", () => {
  const turns = new RunningTurns();
  turns.setSentPrompt(chat, "Long");
  turns.note(frame("message_accepted"));
  turns.note(frame("error", { reply_to: 7 }));
  turns.note(frame("tool_done", { call_id: "c", output: "x".repeat(2_000_001) }));
  turns.note(frame("text_delta", { text: "more" }));
  assert.deepEqual(turns.view(chat)?.frames, []);
  assert.equal(turns.view(chat)?.prompt, undefined);
  assert.equal(turns.savedCount(chat, saved("user:Long", "assistant:a", "tool:b")), 3);

  turns.note(frame("error"));
  assert.equal(turns.view(chat), undefined);
});
