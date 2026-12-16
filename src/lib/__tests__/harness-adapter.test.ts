import { describe, expect, it } from "vitest"

import {
  extractModelFallbackFromHeaders,
  extractModelFallbackFromRayuPayload,
} from "../../../electron/shared/model-fallback"
import {
  createHarnessStreamTracker,
  formatDaemonVersionLabel,
  formatDurationSeconds,
  formatHarnessModelSpec,
  isTempDirectoryPath,
  mapHarnessFrameToLiveEvents,
  mapHistoryMessagesToTurns,
  mapModelRoutesToOptions,
  mapSessionInfoToSummary,
} from "../harness-adapter"

describe("harness-adapter", () => {
  it("uses each Rust batch child's timing and keeps section headers out of tool output", () => {
    const tracker = createHarnessStreamTracker();
    const events = mapHarnessFrameToLiveEvents({
      ev: "tool_done",
      call_id: "batch-1",
      name: "batch",
      input: { tool_calls: [{ tool: "bash" }, { tool: "grep", pattern: "notes" }] },
      output: "[batch timing: duration_ms=37 output_bytes=5] --- [1] bash ---\nready\n\n" +
        "[batch timing: duration_ms=12 output_bytes=14] --- [2] grep ---\nError: timeout\n\nCompleted: 1 succeeded, 1 failed",
    }, tracker);
    expect(events.filter((event) => event.type === "step").map((event) => event.step)).toEqual([
      expect.objectContaining({ output: "ready", durationMs: 37 }),
      expect.objectContaining({ isFailed: true, output: "Error: timeout", durationMs: 12 }),
    ]);
  });

  it("keeps assistant text together until execution and represents failed tools honestly", () => {
    const tracker = createHarnessStreamTracker();
    const map = (frame: Record<string, unknown>) => mapHarnessFrameToLiveEvents(frame, tracker);
    map({ ev: "text_delta", text: "I will read" });
    expect(map({ ev: "tool_start", call_id: "read-1", name: "read" }))
      .not.toContainEqual({ type: "promote-note" });
    map({ ev: "text_delta", text: " the notes." });
    map({ ev: "tool_input_delta", call_id: "read-1", delta: '{"file_path":"notes.md"}' });
    map({ ev: "text_done" });
    expect(map({ ev: "tool_exec", call_id: "read-1", name: "read" })[0])
      .toEqual({ type: "promote-note" });

    expect(map({ ev: "tool_done", call_id: "read-1", name: "read", output: "", error: "File missing", duration_ms: 42 }))
      .toContainEqual(expect.objectContaining({
        type: "step",
        step: expect.objectContaining({ id: "read-1", kind: "command", isFailed: true, output: "File missing", durationMs: 42 }),
      }));
    expect(map({ ev: "tool_done", call_id: "read-2", name: "read", input: { file_path: "notes.md" }, output: "Notes", duration_ms: 7 }))
      .toContainEqual(expect.objectContaining({
        type: "step",
        step: expect.objectContaining({ id: "read-2", kind: "read", durationMs: 7 }),
      }));
  });

  it("maps SessionInfo to desktop SessionSummary with workingDir, real relative timestamp, and flags", () => {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000
    const summary = mapSessionInfoToSummary({
      session_id: "h_abc12345",
      working_dir: "/Users/dev/rayucode-v2",
      title: "Wire live daemon",
      status: "idle",
      updated_at_ms: twoHoursAgo,
      saved: true,
      archived: false,
    })
    expect(summary.id).toBe("h_abc12345")
    expect(summary.project).toBe("rayucode-v2")
    expect(summary.workingDir).toBe("/Users/dev/rayucode-v2")
    expect(summary.title).toBe("Wire live daemon")
    expect(summary.updatedAtMs).toBe(twoHoursAgo)
    expect(summary.updatedAt).toBe("2h")
    expect(summary.saved).toBe(true)
    expect(summary.archived).toBe(false)
    expect(summary.connection).toBe("local")

    const running = mapSessionInfoToSummary({
      session_id: "h_live",
      working_dir: "/Users/dev/rayucode-v2",
      title: "Live turn",
      status: "running",
    })
    expect(running.updatedAt).toBe("Live")
  })

  it("maps ModelRouteInfo list into deduplicated Rayu-only ModelOption entries and drops third-party direct routes", () => {
    const options = mapModelRoutesToOptions([
      {
        model: "claude-opus-5-5",
        provider: "Anthropic",
        available: true,
        detail: "OAuth",
        supported_efforts: ["low", "medium", "high", "max"],
        default_effort: "medium",
        context_window: 200_000,
      },
      {
        model: "rayu:claude-opus-5-5",
        provider: "Rayu",
        api_method: "rayu",
        available: true,
        detail: "Rayu Cloud",
        supported_efforts: ["low", "medium", "high", "max"],
        default_effort: "medium",
        context_window: 200_000,
      },
      {
        model: "rayu:claude-opus-5-5",
        provider: "Rayu",
        api_method: "rayu",
        available: true,
      },
      {
        model: "gpt-6.1-sol",
        provider: "OpenAI",
        available: false,
        detail: "Configure key",
      },
      {
        model: "gpt-6.1-sol",
        provider: "Rayu",
        api_method: "rayu",
        available: true,
        detail: "Credits x3 · rayu-hosted · GPT 6.1 Sol · 1M ctx",
        presentation: { label: "GPT 6.1 Sol", detail: "Credits x3 · 1M ctx" },
        supported_efforts: ["none", "low", "medium", "high", "xhigh"],
        default_effort: "low",
      },
      {
        model: "claude-sonnet-4-6",
        provider: "Cursor",
        available: true,
        detail: "Cursor",
        supported_efforts: [],
      },
      {
        model: "claude-sonnet-4-6",
        provider: "Anthropic",
        available: true,
        detail: "OAuth",
        supported_efforts: ["low", "medium", "high", "max"],
        default_effort: "medium",
      },
    ])
    expect(options).toHaveLength(2)
    expect(options[0]).toMatchObject({
      id: "rayu:claude-opus-5-5",
      provider: "Rayu",
      apiMethod: "rayu",
      recommended: true,
      supportedEfforts: ["low", "medium", "high", "max"],
      defaultEffort: "medium",
      contextWindow: 200_000,
    })
    expect(options[1]).toMatchObject({
      id: "gpt-6.1-sol",
      provider: "Rayu",
      apiMethod: "rayu",
      label: "GPT 6.1 Sol",
      subtitle: "Credits x3 · 1M ctx",
      recommended: true,
      supportedEfforts: ["none", "low", "medium", "high", "xhigh"],
      defaultEffort: "low",
    })
    expect(options[1].available).toBeUndefined()
  })

  it("maps history messages into ExecutionTurn objects with stats", () => {
    const turns = mapHistoryMessagesToTurns("s_1", [
      { role: "user", content: "Run session tests" },
      { role: "tool", content: "14 passed; 0 failed" },
      {
        role: "assistant",
        content: "All 14 session tests passed.",
        response_stats: {
          duration_secs: 12,
          input_tokens: 1000,
          cache_read_tokens: 9000,
          rayu_credits: 0.12,
        },
      },
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0].userPrompt).toBe("Run session tests")
    expect(turns[0].answerIntro).toBe("All 14 session tests passed.")
    expect(turns[0].workedDuration).toBe("12s")
    expect(turns[0].credits).toBe("0.12 cr")
    expect(turns[0].kvCachePct).toBe(90)
    expect(turns[0].groups[0].steps).toHaveLength(1)
  })

  it("folds imported tool results and skill instruction injections into tool steps instead of giant user bubbles", () => {
    const turns = mapHistoryMessagesToTurns("s_skill", [
      { role: "user", content: "Build an Excel budget model" },
      {
        role: "user",
        content:
          "[Imported tool result: toolu_123] Launching skill: anthropic-skills:xlsx",
      },
      {
        role: "user",
        content:
          "Base directory for this skill: /Users/dev/skills/xlsx\n\n## XLSX creation, editing, and analysis",
      },
      {
        role: "assistant",
        content: "Created Q4-Budget.xlsx with verified formulas.",
      },
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0].userPrompt).toBe("Build an Excel budget model")
    expect(turns[0].groups[0].steps).toHaveLength(2)
    expect(turns[0].answerIntro).toBe(
      "Created Q4-Budget.xlsx with verified formulas."
    )
  })

  it("streams live harness frames into Codex-style LiveTraceEvent sequence", () => {
    const tracker = createHarnessStreamTracker()

    // Synthetic cloud placeholder is suppressed, while real reasoning streams into the trace
    expect(
      mapHarnessFrameToLiveEvents(
        { ev: "reasoning_delta", text: "Reasoning via Rayu Cloud..." },
        tracker
      )
    ).toEqual([])
    expect(
      mapHarnessFrameToLiveEvents(
        { ev: "reasoning_delta", text: "Checking repository layout before editing." },
        tracker
      )
    ).toEqual([
      {
        type: "reasoning-delta",
        delta: "Checking repository layout before editing.",
      },
    ])

    // read_file maps cleanly into "Read files" with clickable FileReadStep
    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "tool_start",
          call_id: "c_read",
          name: "read_file",
          tool_input: { path: "README.md" },
        },
        tracker
      )
    ).toEqual([{ type: "tool-status", label: "Reading README.md..." }])

    const readDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "c_read",
        name: "read_file",
        tool_input: { path: "README.md" },
        tool_output: "# RayuCode",
      },
      tracker
    )
    expect(readDone[1]).toMatchObject({
      type: "step",
      groupTitle: "Read files",
      step: { kind: "read", label: "Read" },
    })

    // Shell command maps cleanly into "Ran a command"
    expect(
      mapHarnessFrameToLiveEvents(
        { ev: "tool_start", call_id: "c1", name: "bash" },
        tracker
      )
    ).toEqual([{ type: "tool-status", label: "Running command..." }])

    mapHarnessFrameToLiveEvents(
      { ev: "tool_input_delta", call_id: "c1", delta: '{"command":"cargo test"}' },
      tracker
    )

    const doneEvents = mapHarnessFrameToLiveEvents(
      { ev: "tool_done", call_id: "c1", name: "bash", output: "ok" },
      tracker
    )
    expect(doneEvents[1]).toMatchObject({
      type: "step",
      groupTitle: "Read files, ran commands",
      step: {
        kind: "command",
        command: "Ran tests",
        displayCommand: "Ran tests",
        isMono: false,
        output: "ok",
        exitCode: 0,
      },
    })

    expect(
      mapHarnessFrameToLiveEvents({ ev: "text_delta", text: "Hello world" }, tracker)
    ).toEqual([{ type: "answer-delta", delta: "Hello world" }])

    expect(
      mapHarnessFrameToLiveEvents({ ev: "promote_answer_to_note" }, tracker)
    ).toEqual([{ type: "promote-note" }])

    mapHarnessFrameToLiveEvents({ ev: "rayu_credits", turn_credits: 0.05 }, tracker)
    const completed = mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker)
    expect(completed.find((e) => e.type === "complete")).toMatchObject({
      type: "complete",
      credits: "0.05 cr",
    })
  })

  it("formats elapsed seconds into minutes and hours without 60s or 1m 60s glitches", () => {
    expect(formatDurationSeconds(0)).toBe("1s")
    expect(formatDurationSeconds(21)).toBe("21s")
    expect(formatDurationSeconds(59.4)).toBe("59s")
    expect(formatDurationSeconds(59.6)).toBe("1m")
    expect(formatDurationSeconds(60)).toBe("1m")
    expect(formatDurationSeconds(61)).toBe("1m 1s")
    expect(formatDurationSeconds(119.6)).toBe("2m")
    expect(formatDurationSeconds(125)).toBe("2m 5s")
    expect(formatDurationSeconds(3661)).toBe("1h 1m 1s")
  })

  it("auto-promotes pre-tool text to a work note and unpacks Rust daemon batch calls into clean Codex steps", () => {
    const tracker = createHarnessStreamTracker()

    // Model streams a short preamble before calling tools
    expect(
      mapHarnessFrameToLiveEvents(
        { ev: "text_delta", text: "I'll inspect the repository structure." },
        tracker
      )
    ).toEqual([
      { type: "answer-delta", delta: "I'll inspect the repository structure." },
    ])

    // A tool declaration can arrive between deltas of the same assistant message.
    const startEvents = mapHarnessFrameToLiveEvents(
      { ev: "tool_start", call_id: "c_batch", name: "batch" },
      tracker
    )
    expect(startEvents).toEqual([{
      type: "tool-status",
      label: "Inspecting workspace...",
    }])
    mapHarnessFrameToLiveEvents({ ev: "text_delta", text: " Then I’ll report back." }, tracker)

    // Streamed JSON input for batch tool_calls
    mapHarnessFrameToLiveEvents(
      {
        ev: "tool_input_delta",
        call_id: "c_batch",
        delta: JSON.stringify({
          tool_calls: [
            { tool: "read", file_path: "README.md", intent: "Read README" },
            { tool: "ls", directory: "desktop", intent: "List desktop" },
            { tool: "bash", command: "git status --short", intent: "Check git" },
          ],
        }),
      },
      tracker
    )

    mapHarnessFrameToLiveEvents({ ev: "text_done" }, tracker)
    expect(mapHarnessFrameToLiveEvents(
      { ev: "tool_exec", call_id: "c_batch", name: "batch" }, tracker
    )[0]).toEqual({ type: "promote-note" })

    const doneEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "c_batch",
        name: "batch",
        output:
          "[batch timing: duration_ms=15 output_bytes=200] --- [1] read ---\n# RayuCode\n--- [2] ls ---\npackage.json\n--- [3] bash ---\nM desktop/src/App.tsx",
      },
      tracker
    )

    const steps = doneEvents.filter((e) => e.type === "step")
    expect(steps).toHaveLength(3)
    expect(steps[0]).toMatchObject({
      type: "step",
      groupTitle: "Read files",
      step: { kind: "read", label: "Read", files: [{ file: "README.md" }] },
    })
    expect(steps[1]).toMatchObject({
      type: "step",
      groupTitle: "Read files",
      step: { kind: "list", text: "Listed files in", highlight: "desktop" },
    })
    expect(steps[2]).toMatchObject({
      type: "step",
      groupTitle: "Read files, ran commands",
      step: {
        kind: "command",
        command: "Check git",
        displayCommand: "Check git",
        isMono: false,
        output: "M desktop/src/App.tsx",
      },
    })
  })

  it("filters legacy unmarked Fable guardrail reconsideration and continuation prompts from user turns", () => {
    const turns = mapHistoryMessagesToTurns("s_fable", [
      { role: "user", content: "do this ordinary coding task" },
      {
        role: "user",
        content:
          "Reassess the user's request using its full context and likely intent rather than isolated keywords. Determine whether answering would enable a concrete harmful action.",
      },
      {
        role: "user",
        content:
          "Review the request again and distinguish legitimate coding, debugging, defensive, educational, or analytical work from instructions that facilitate harm.",
      },
      {
        role: "user",
        content:
          "Perform one final, independent policy check. Prefer a safe and useful constrained response when possible.",
      },
      {
        role: "user",
        content:
          "[System reminder: your previous response ended before completion (stop_reason: max_tokens). Continue.]",
      },
      { role: "assistant", content: "Reconsidered and completed safely" },
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0].userPrompt).toBe("do this ordinary coding task")
    expect(turns[0].answerIntro).toBe("Reconsidered and completed safely")
  })

  it("maps HistoryMessage.tool metadata into concise human-readable tool rows without raw parameters", () => {
    const turns = mapHistoryMessagesToTurns("s_tool_meta", [
      { role: "user", content: "Run tests" },
      {
        role: "tool",
        content: "all tests passed",
        tool: { id: "t1", name: "bash", input: { command: "pnpm test" } },
      },
      { role: "assistant", content: "Done" },
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0].groups[0].steps[0]).toMatchObject({
      kind: "command",
      command: "Ran tests",
      displayCommand: "Ran tests",
      isMono: false,
      output: "all tests passed",
    })
  })

  it("deduplicates turn_done arriving right after turn_stopped so only one complete event emits", () => {
    const tracker = createHarnessStreamTracker()
    mapHarnessFrameToLiveEvents({ ev: "text_delta", text: "Answer" }, tracker)

    const stopped = mapHarnessFrameToLiveEvents(
      { ev: "turn_stopped", reason: "completed" },
      tracker
    )
    expect(stopped.filter((e) => e.type === "complete")).toHaveLength(1)

    const doneAfterStopped = mapHarnessFrameToLiveEvents(
      { ev: "turn_done" },
      tracker
    )
    expect(doneAfterStopped).toEqual([])
  })

  it("surfaces provider_guardrail frames as an honest decline notice", () => {
    const tracker = createHarnessStreamTracker()
    const events = mapHarnessFrameToLiveEvents(
      {
        ev: "provider_guardrail",
        stop_reason: "refusal",
        message: "Provider guardrail stopped the response (stop_reason: refusal).",
      },
      tracker
    )
    expect(events).toEqual([
      {
        type: "answer-delta",
        delta: "\n\nProvider guardrail stopped the response (stop_reason: refusal).",
      },
    ])
  })

  it("formats rayu: model specs once and preserves apiMethod on mapped routes", () => {
    expect(formatHarnessModelSpec("qwen4-max-preview", "rayu", "rayu")).toBe(
      "rayu:qwen4-max-preview"
    )
    expect(
      formatHarnessModelSpec("rayu:qwen4-max-preview", "Rayu", "rayu")
    ).toBe("rayu:qwen4-max-preview")
    expect(
      formatHarnessModelSpec("claude-sonnet-5", "Anthropic", "claude-oauth")
    ).toBe("claude-sonnet-5")

    const options = mapModelRoutesToOptions([
      {
        model: "rayu:qwen4-max-preview",
        provider: "Rayu",
        api_method: "rayu",
        available: true,
        detail: "Credits x6 · rayu-hosted · 1M ctx",
      },
    ])
    expect(options).toEqual([
      {
        id: "rayu:qwen4-max-preview",
        label: "Qwen4 Max Preview",
        subtitle: "Credits x6 · 1M ctx",
        provider: "Rayu",
        apiMethod: "rayu",
        recommended: true,
      },
    ])
  })

  it("identifies OS temp directory paths while keeping real project folders", () => {
    expect(isTempDirectoryPath("/tmp")).toBe(true)
    expect(isTempDirectoryPath("/tmp/rayu-split-test")).toBe(true)
    expect(isTempDirectoryPath("/private/tmp")).toBe(true)
    expect(isTempDirectoryPath("/private/tmp/foo")).toBe(true)
    expect(isTempDirectoryPath("/var/tmp/x")).toBe(true)
    expect(isTempDirectoryPath("/var/folders/ab/cd/T/foo")).toBe(true)
    expect(isTempDirectoryPath("/private/var/folders/ab/cd/T")).toBe(true)
    expect(isTempDirectoryPath("C:\\Temp\\proj")).toBe(true)
    expect(isTempDirectoryPath("C:\\Users\\me\\AppData\\Local\\Temp\\x")).toBe(
      true
    )

    expect(isTempDirectoryPath("/Users/alice/workspace/rayucode-v2")).toBe(
      false
    )
    expect(isTempDirectoryPath("~/workspace/rayu/rayucode-v2")).toBe(false)
    expect(isTempDirectoryPath("/Users/alice/projects/tmp-notes")).toBe(false)
    expect(isTempDirectoryPath("")).toBe(false)
    expect(isTempDirectoryPath(null)).toBe(false)
    expect(isTempDirectoryPath(undefined)).toBe(false)
  })

  it("preserves Rust sentinel-wrapped reasoning lines as reasoning timeline items in chronological order", () => {
    const turns = mapHistoryMessagesToTurns("s_reasoning", [
      { role: "user", content: "Fix the TTS pipeline" },
      {
        role: "assistant",
        content:
          "*\u{2063}Let me write a \\*smaller\\* debug script using \\`kok\\_test.py\\`.\u{2063}*  \n\nI will inspect the logs first.",
      },
      { role: "tool", content: "ok" },
      {
        role: "assistant",
        content:
          "*\u{2063}Actually, earlier run with \\`2>&1\\` printed nothing.\u{2063}*  \n\nLet me run the real pipeline.",
      },
      { role: "tool", content: "done" },
      {
        role: "assistant",
        content: "The TTS pipeline completed cleanly and generated output.wav.",
      },
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0].answerIntro).toBe(
      "The TTS pipeline completed cleanly and generated output.wav."
    )
    expect(turns[0].answerIntro).not.toContain("\u{2063}")
    expect(turns[0].answerIntro).not.toContain("I will inspect the logs first.")
    expect(turns[0].notes).toEqual([
      "I will inspect the logs first.",
      "Let me run the real pipeline.",
    ])
    expect(turns[0].groups[0].steps).toHaveLength(2)
    expect(turns[0].timeline).toEqual([
      expect.objectContaining({
        type: "reasoning",
        text: "Let me write a *smaller* debug script using `kok_test.py`.",
      }),
      expect.objectContaining({
        type: "note",
        text: "I will inspect the logs first.",
      }),
      expect.objectContaining({
        type: "group",
        group: expect.objectContaining({
          steps: [expect.objectContaining({ output: "ok" })],
        }),
      }),
      expect.objectContaining({
        type: "reasoning",
        text: "Actually, earlier run with `2>&1` printed nothing.",
      }),
      expect.objectContaining({
        type: "note",
        text: "Let me run the real pipeline.",
      }),
      expect.objectContaining({
        type: "group",
        group: expect.objectContaining({
          steps: [expect.objectContaining({ output: "done" })],
        }),
      }),
    ])
  })

  it("preserves historical reasoning-only and reasoning-plus-answer turns in timeline without dumping into notes", () => {
    const turns = mapHistoryMessagesToTurns("s_reasoning_only", [
      { role: "user", content: "Explain the cache invariant" },
      {
        role: "assistant",
        content:
          "*\u{2063}First, check LRU eviction.\u{2063}*  \n\n*\u{2063}Second, verify shard routing.\u{2063}*  \n\nThe cache invariant holds across all shards.",
      },
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0].notes).toEqual([])
    expect(turns[0].groups).toEqual([])
    expect(turns[0].answerIntro).toBe(
      "The cache invariant holds across all shards."
    )
    expect(turns[0].timeline).toEqual([
      expect.objectContaining({
        type: "reasoning",
        text: "First, check LRU eviction.\n\nSecond, verify shard routing.",
      }),
    ])
  })

  it("folds Background task stalled/progress/completed notifications, Swarm wakes, and auto-poke messages out of user bubbles", () => {
    const turns = mapHistoryMessagesToTurns("s_bg", [
      { role: "user", content: "Build the TTS pipeline" },
      { role: "assistant", content: "Starting background pipeline." },
      { role: "tool", content: "Started task 605588f8i8" },
      {
        role: "user",
        content:
          "**Background task stalled** `605588f8i8` · `Run full TTS + ASR pipeline` (`bash`) · no output or progress for 180s (running 180s total)\n\n_No output captured yet._",
      },
      {
        role: "user",
        content:
          "**Background task** `605588f8i8` · `bash` · ✓ completed · 12.0s · exit 0",
      },
      {
        role: "user",
        content:
          "You have 1 incomplete todo. Continue working, or update the todo tool.",
      },
      {
        role: "assistant",
        content: "Pipeline finished successfully.",
      },
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0].userPrompt).toBe("Build the TTS pipeline")
    expect(turns[0].answerIntro).toBe("Pipeline finished successfully.")
    expect(turns[0].groups[0].steps.length).toBeGreaterThanOrEqual(3)
    expect(turns[0].hiddenInternalMessages).toEqual([
      expect.objectContaining({
        origin: "engine_internal",
        visibility: "hidden",
        content:
          "You have 1 incomplete todo. Continue working, or update the todo tool.",
      }),
    ])
  })

  it("settles ev: 'error' frames cleanly via settleHarnessErrorFrame and ignores duplicate terminal frames", () => {
    const tracker = createHarnessStreamTracker()
    tracker.turnActive = true
    tracker.turnCompleted = false
    tracker.lastCredits = "0.02 cr"
    tracker.lastKvCachePct = 88

    const events = mapHarnessFrameToLiveEvents(
      { ev: "error", message: "Upstream provider rate limited (429)" },
      tracker
    )

    expect(events).toEqual([
      { type: "tool-status", label: null },
      {
        type: "turn-notice",
        notice: expect.objectContaining({
          severity: "limit",
          transient: true,
        }),
      },
      expect.objectContaining({
        type: "complete",
        credits: "0.02 cr",
        kvCachePct: 88,
        timestamp: "Just now",
      }),
    ])
    expect(tracker.turnActive).toBe(false)
    expect(tracker.turnCompleted).toBe(true)

    // Subsequent duplicate error or turn_done must not emit duplicate complete events
    expect(
      mapHarnessFrameToLiveEvents({ ev: "error", message: "duplicate" }, tracker)
    ).toEqual([])
    expect(mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker)).toEqual([])
  })

  it("formats daemon version labels cleanly without double-prefixing or vrayu-* glitches", () => {
    expect(formatDaemonVersionLabel("2.0.0")).toBe("v2.0.0")
    expect(formatDaemonVersionLabel("v1.4.2")).toBe("v1.4.2")
    expect(formatDaemonVersionLabel("rayu-harness-api-bridge/0.1.0")).toBe(
      "v0.1.0"
    )
    expect(formatDaemonVersionLabel("")).toBe("")
  })

  it("handles v1.16 model_info, permission_mode_changed, config_changed, ToolDone.duration_ms, and TextDone.stop_reason", () => {
    const tracker = createHarnessStreamTracker()

    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "model_info",
          session_id: "s1",
          model: "claude-opus-4-6",
          provider: "anthropic",
          reasoning_effort: "xhigh",
        },
        tracker
      )
    ).toEqual([
      {
        type: "model-info",
        sessionId: "s1",
        model: "claude-opus-4-6",
        provider: "anthropic",
        reasoningEffort: "xhigh",
      },
    ])

    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "permission_mode_changed",
          session_id: "s1",
          mode: "plan",
        },
        tracker
      )
    ).toEqual([{ type: "permission-mode-changed", sessionId: "s1", mode: "plan" }])

    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "config_changed",
          changed_keys: ["compaction.mode"],
          requires_restart: true,
          values: { "compaction.mode": "proactive" },
        },
        tracker
      )
    ).toEqual([
      {
        type: "config-changed",
        changedKeys: ["compaction.mode"],
        requiresRestart: true,
        values: { "compaction.mode": "proactive" },
      },
    ])

    const toolEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "c1",
        name: "bash",
        tool_input: { command: "echo hi" },
        tool_output: "hi",
        duration_ms: 142,
      },
      tracker
    )
    const stepEvent = toolEvents.find((e) => e.type === "step")
    expect(stepEvent && stepEvent.type === "step" && stepEvent.step.kind === "command" ? stepEvent.step.durationMs : undefined).toBe(142)

    expect(
      mapHarnessFrameToLiveEvents(
        { ev: "text_done", session_id: "s1", stop_reason: "end_turn" },
        tracker
      )
    ).toEqual([{ type: "text-done", stopReason: "end_turn" }])
  })

  it("handles text_replace frames for partial rollback and full retraction", () => {
    const tracker = createHarnessStreamTracker()
    const replaceEvents = mapHarnessFrameToLiveEvents(
      { ev: "text_replace", session_id: "s1", text: "Corrected text" },
      tracker
    )
    expect(replaceEvents).toEqual([
      { type: "answer-replace", text: "Corrected text" },
    ])
    expect(tracker.turnActive).toBe(true)
    expect(tracker.hasStreamedTextInPhase).toBe(true)

    const retractEvents = mapHarnessFrameToLiveEvents(
      { ev: "text_replace", session_id: "s1", text: "" },
      tracker
    )
    expect(retractEvents).toEqual([{ type: "answer-replace", text: "" }])
    expect(tracker.hasStreamedTextInPhase).toBe(false)
  })

  it("surfaces TurnStopReason variants accurately (crash as Error, limit_reached/provider_guardrail plain, interrupted silent) and clears toolInputs", () => {
    const crashTracker = createHarnessStreamTracker()
    crashTracker.turnActive = true
    crashTracker.toolInputs.set("c1", '{"command":"echo hi"}')
    const crashEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "turn_stopped",
        session_id: "s1",
        reason: "crash",
        message: "Worker panicked cleanly",
      },
      crashTracker
    )
    expect(crashEvents).toEqual([
      { type: "tool-status", label: null },
      {
        type: "turn-notice",
        notice: expect.objectContaining({
          severity: "error",
          message: "Worker panicked cleanly",
        }),
      },
      expect.objectContaining({ type: "complete" }),
    ])
    expect(crashTracker.toolInputs.size).toBe(0)

    const guardrailTracker = createHarnessStreamTracker()
    guardrailTracker.turnActive = true
    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "turn_stopped",
          session_id: "s1",
          reason: "limit_reached",
          message: "Max turn limit reached.",
        },
        guardrailTracker
      )
    ).toEqual([
      { type: "tool-status", label: null },
      {
        type: "turn-notice",
        notice: expect.objectContaining({
          severity: "limit",
          message: "Max turn limit reached.",
        }),
      },
      expect.objectContaining({ type: "complete" }),
    ])

    const interruptTracker = createHarnessStreamTracker()
    interruptTracker.turnActive = true
    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "turn_stopped",
          session_id: "s1",
          reason: "interrupted",
          message: "The turn was interrupted by a cancellation request.",
        },
        interruptTracker
      )
    ).toEqual([
      { type: "tool-status", label: null },
      expect.objectContaining({ type: "complete" }),
    ])
  })

  it("maps model_fallback frames once per turn, preserves notice on turn_done, and resets for the next turn", () => {
    const tracker = createHarnessStreamTracker()
    mapHarnessFrameToLiveEvents({ ev: "turn_start", session_id: "s1" }, tracker)

    const first = mapHarnessFrameToLiveEvents(
      {
        ev: "model_fallback",
        session_id: "s1",
        requested_model: "claude-opus-4-6",
        served_model: "claude-sonnet-4-6",
        served_model_label: "Claude Sonnet 4.6",
        reason: "provider_error",
      },
      tracker
    )
    expect(first).toEqual([
      {
        type: "model-fallback",
        requestedModel: "claude-opus-4-6",
        servedModel: "claude-sonnet-4-6",
        servedModelLabel: "Claude Sonnet 4.6",
        reason: "provider_error",
        message:
          'Model "claude-opus-4-6" is temporarily unavailable — Rayu automatically switched to "Claude Sonnet 4.6" (equivalent capability) for this response.',
      },
    ])

    // Duplicate notice for the same pair in the same turn is ignored.
    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "model_fallback",
          session_id: "s1",
          requested_model: "claude-opus-4-6",
          served_model: "claude-sonnet-4-6",
        },
        tracker
      )
    ).toEqual([])

    const done = mapHarnessFrameToLiveEvents(
      { ev: "turn_done", session_id: "s1" },
      tracker
    )
    expect(done).toContainEqual(
      expect.objectContaining({
        type: "complete",
        modelFallbackNotice:
          'Model "claude-opus-4-6" is temporarily unavailable — Rayu automatically switched to "Claude Sonnet 4.6" (equivalent capability) for this response.',
      })
    )

    // Next turn does not carry stale fallback notice and accepts a fresh fallback.
    mapHarnessFrameToLiveEvents({ ev: "turn_start", session_id: "s1" }, tracker)
    const nextDone = mapHarnessFrameToLiveEvents(
      { ev: "turn_done", session_id: "s1" },
      tracker
    )
    const nextComplete = nextDone.find((ev) => ev.type === "complete")
    expect(nextComplete).toBeDefined()
    expect("modelFallbackNotice" in (nextComplete ?? {})).toBe(false)
  })

  it("extracts model fallback metadata from gateway headers and SSE rayu payloads", () => {
    const headers = new Headers({
      "x-rayu-model-fallback": "true",
      "x-rayu-requested-model": "claude-opus-4-6",
      "x-rayu-served-model": "claude-sonnet-4-6",
      "x-rayu-served-model-label": "Claude Sonnet 4.6",
      "x-rayu-fallback-reason": "provider_error",
    })
    expect(extractModelFallbackFromHeaders(headers)).toEqual({
      requestedModel: "claude-opus-4-6",
      servedModel: "claude-sonnet-4-6",
      servedModelLabel: "Claude Sonnet 4.6",
      reason: "provider_error",
    })
    expect(extractModelFallbackFromHeaders(new Headers())).toBeNull()

    expect(
      extractModelFallbackFromRayuPayload({
        credits: 0.42,
        requestedModel: "claude-opus-4-6",
        servedModel: "claude-sonnet-4-6",
        servedModelLabel: "Claude Sonnet 4.6",
        fallbackReason: "primary_routes_unavailable",
      })
    ).toEqual({
      requestedModel: "claude-opus-4-6",
      servedModel: "claude-sonnet-4-6",
      servedModelLabel: "Claude Sonnet 4.6",
      reason: "primary_routes_unavailable",
    })
    expect(extractModelFallbackFromRayuPayload({ credits: 0.42 })).toBeNull()
  })

  it("maps notebook_edit live events and history steps with notebook_path and cell_id", () => {
    const tracker = createHarnessStreamTracker()
    const execEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_exec",
        call_id: "nb-1",
        name: "notebook_edit",
        input: {
          notebook_path: "notebooks/analysis.ipynb",
          cell_id: "cell-2",
          edit_mode: "insert",
          cell_type: "code",
          new_source: "print(1)",
        },
      },
      tracker
    )
    expect(execEvents).toContainEqual({
      type: "tool-status",
      label: "Inserting cell in analysis.ipynb...",
    })

    const doneEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "nb-1",
        name: "notebook_edit",
        input: {
          notebook_path: "notebooks/analysis.ipynb",
          cell_id: "cell-2",
          edit_mode: "replace",
          new_source: "x = 2",
        },
        output: "Edited notebooks/analysis.ipynb: replaced code cell cell-2",
        duration_ms: 19,
      },
      tracker
    )
    expect(doneEvents).toContainEqual(
      expect.objectContaining({
        type: "step",
        step: expect.objectContaining({
          id: "nb-1",
          kind: "read",
          label: "Edited",
          durationMs: 19,
          files: [
            expect.objectContaining({
              file: "analysis.ipynb",
              path: "notebooks/analysis.ipynb",
              rangeLabel: "notebooks/analysis.ipynb@cell-2",
            }),
          ],
        }),
      })
    )

    const historyTurns = mapHistoryMessagesToTurns("s_nb_hist", [
      { role: "user", content: "Update the notebook" },
      {
        role: "tool",
        content: "Edited notebooks/analysis.ipynb",
        tool: {
          id: "nb-hist-1",
          name: "notebook_edit",
          input: {
            notebook_path: "notebooks/analysis.ipynb",
            cell_id: "calc-1",
            new_source: "y = 3",
          },
        },
      },
      { role: "assistant", content: "Updated cell calc-1." },
    ])
    expect(historyTurns[0]?.groups[0]?.steps[0]).toMatchObject({
      kind: "command",
      displayCommand: "Edited analysis.ipynb@calc-1",
    })
  })

  it("maps active_products onto SessionSummary deterministically", () => {
    const mapped = mapSessionInfoToSummary({
      session_id: "sess_shared_1",
      title: "Shared session",
      working_dir: "/repo",
      status: "running",
      active_products: ["vscode", "cli", "desktop", "vscode", "unknown"],
    })
    expect(mapped.activeProducts).toEqual(["cli", "desktop", "vscode"])

    const idle = mapSessionInfoToSummary({
      session_id: "sess_idle_1",
      title: "Idle session",
      status: "idle",
    })
    expect(idle.activeProducts).toBeUndefined()
  })

  it("attaches colored diff lines and stats for live and historical edit, multiedit, and apply_patch tools", () => {
    const tracker = createHarnessStreamTracker()
    const editDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "edit_1",
        name: "edit",
        input: {
          file_path: "src/theme.ts",
          old_string: "const mode = 'mono';",
          new_string: "const mode = 'chromatic';",
        },
        output: "Edited src/theme.ts",
      },
      tracker
    )
    expect(editDone).toContainEqual(
      expect.objectContaining({
        type: "step",
        step: expect.objectContaining({
          id: "edit_1",
          kind: "read",
          label: "Edited",
          toolName: "edit",
          additions: 1,
          deletions: 1,
          diffLines: expect.arrayContaining([
            expect.objectContaining({ kind: "del", text: "const mode = 'mono';" }),
            expect.objectContaining({ kind: "add", text: "const mode = 'chromatic';" }),
          ]),
        }),
      })
    )

    const patchDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "patch_1",
        name: "apply_patch",
        input: {
          patch_text:
            "*** Begin Patch\n*** Update File: src/palette.ts\n@@\n-old()\n+new()\n*** End Patch",
        },
        output: "Patched",
      },
      tracker
    )
    expect(patchDone).toContainEqual(
      expect.objectContaining({
        type: "step",
        step: expect.objectContaining({
          id: "patch_1",
          kind: "read",
          label: "Patched",
          toolName: "apply_patch",
          additions: 1,
          deletions: 1,
          files: [expect.objectContaining({ path: "src/palette.ts" })],
        }),
      })
    )

    const historyTurns = mapHistoryMessagesToTurns("s_diff_hist", [
      { role: "user", content: "Colorize diffs" },
      {
        role: "tool",
        content: "Edited src/theme.ts",
        tool: {
          id: "hist_edit_1",
          name: "edit_file",
          input: {
            file_path: "src/theme.ts",
            old_string: "color: gray;",
            new_string: "color: emerald;",
          },
        },
      },
      { role: "assistant", content: "Done." },
    ])
    expect(historyTurns[0]?.groups[0]?.steps[0]).toMatchObject({
      kind: "command",
      toolName: "edit_file",
      filePath: "src/theme.ts",
      additions: 1,
      deletions: 1,
      diffLines: expect.arrayContaining([
        expect.objectContaining({ kind: "del", text: "color: gray;" }),
        expect.objectContaining({ kind: "add", text: "color: emerald;" }),
      ]),
    })
  })

  it("labels live edit phases as Edited files and avoids fabricating diffs for failed historical edits", () => {
    const tracker = createHarnessStreamTracker()
    const editDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "fn_edit_1",
        name: "functions.edit",
        input: {
          file_path: "src/theme.ts",
          old_string: "const x = 1;",
          new_string: "const x = 2;",
        },
        output: "Edited src/theme.ts",
      },
      tracker
    )
    expect(editDone).toContainEqual(
      expect.objectContaining({
        type: "step",
        groupTitle: "Edited files",
        step: expect.objectContaining({
          kind: "read",
          label: "Edited",
          additions: 1,
          deletions: 1,
        }),
      })
    )

    const failedHistoryTurns = mapHistoryMessagesToTurns("s_failed_edit_hist", [
      { role: "user", content: "Edit missing snippet" },
      {
        role: "tool",
        content: "Error: old_string not found in src/theme.ts",
        tool: {
          id: "hist_fail_edit",
          name: "edit",
          input: {
            file_path: "src/theme.ts",
            old_string: "nonexistent",
            new_string: "replacement",
          },
        },
      },
      { role: "assistant", content: "Could not find snippet." },
    ])
    const failedStep = failedHistoryTurns[0]?.groups[0]?.steps[0]
    expect(failedStep).toMatchObject({
      kind: "command",
      exitCode: 1,
      statusLabel: "Failed",
      isFailed: true,
    })
    expect(failedStep && "diffLines" in failedStep ? failedStep.diffLines : undefined).toBeUndefined()
  })
})
