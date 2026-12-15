import { describe, expect, it } from "vitest";

import {
  createHarnessStreamTracker,
  mapHarnessFrameToLiveEvents,
  mapHistoryMessagesToTurns,
} from "../harness-adapter";

describe("vscode harness-adapter", () => {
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

  it("unpacks batch tool calls, promotes prose on tool_exec, and deduplicates turn completion", () => {
    const tracker = createHarnessStreamTracker();

    expect(
      mapHarnessFrameToLiveEvents({ ev: "turn_start" }, tracker),
    ).toEqual([]);

    const deltaEvents = mapHarnessFrameToLiveEvents(
      { ev: "text_delta", text: "Let me inspect the workspace first." },
      tracker,
    );
    expect(deltaEvents).toEqual([
      { type: "answer-delta", delta: "Let me inspect the workspace first." },
    ]);

    const execEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_exec",
        call_id: "call_batch_1",
        name: "batch",
        input: {
          tool_calls: [
            { tool: "read_file", path: "src/app.ts", start_line: 10, end_line: 20 },
            { tool: "grep", pattern: "ShardStore" },
            { tool: "run_command", command: "cargo test" },
          ],
        },
      },
      tracker,
    );
    expect(execEvents[0]).toEqual({ type: "promote-note" });
    expect(execEvents[1]).toEqual({
      type: "tool-status",
      label: "Running 3 parallel checks...",
    });

    const batchDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "call_batch_1",
        name: "batch",
        input: {
          tool_calls: [
            { tool: "read_file", path: "src/app.ts", start_line: 10, end_line: 20 },
            { tool: "grep", pattern: "ShardStore" },
            { tool: "run_command", command: "cargo test" },
          ],
        },
        output: [
          "--- [0] read_file ---",
          "fn main() {}",
          "--- [1] grep ---",
          "src/lookup.rs:42",
          "--- [2] run_command ---",
          "test result: ok.",
        ].join("\n"),
      },
      tracker,
    );

    const stepEvents = batchDone.filter((e) => e.type === "step");
    expect(stepEvents).toHaveLength(3);
    expect(stepEvents[0]).toMatchObject({
      type: "step",
      groupId: "codex_work_2",
      step: { kind: "read", label: "Read" },
    });
    expect(stepEvents[1]).toMatchObject({
      type: "step",
      groupId: "codex_work_2",
      step: { kind: "search", text: "Searched for", highlight: "ShardStore" },
    });
    expect(stepEvents[2]).toMatchObject({
      type: "step",
      groupId: "codex_work_2",
      groupTitle: "Read files, ran commands",
      step: {
        kind: "command",
        command: "Ran tests",
        displayCommand: "Ran tests",
        isMono: false,
        output: "test result: ok.",
      },
    });

    const permEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "permission_request",
        session_id: "ses_1",
        request_id: "perm_1",
        tool_name: "bash",
        description: "Run cargo test?",
        risk_tier: "confirm",
      },
      tracker,
    );
    expect(permEvents).toEqual([
      {
        type: "permission-request",
        sessionId: "ses_1",
        requestId: "perm_1",
        toolName: "bash",
        description: "Run cargo test?",
        riskTier: "confirm",
      },
    ]);

    const guardrailEvents = mapHarnessFrameToLiveEvents(
      { ev: "provider_guardrail", message: "Request declined by policy." },
      tracker,
    );
    expect(guardrailEvents).toEqual([
      { type: "answer-delta", delta: "\n\nRequest declined by policy." },
    ]);

    const done1 = mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker);
    const done2 = mapHarnessFrameToLiveEvents({ ev: "turn_done" }, tracker);
    expect(done1.some((e) => e.type === "complete")).toBe(true);
    expect(done2).toEqual([]);
  });

  it("settles ev: error frames with error text and complete event so turns never spin forever", () => {
    const tracker = createHarnessStreamTracker();
    mapHarnessFrameToLiveEvents({ ev: "turn_start" }, tracker);

    const errEvents = mapHarnessFrameToLiveEvents(
      { ev: "error", message: "Provider rate limited (429)" },
      tracker,
    );
    expect(errEvents).toContainEqual({ type: "tool-status", label: null });
    expect(errEvents).toContainEqual({
      type: "turn-notice",
      notice: expect.objectContaining({
        severity: "limit",
        transient: true,
      }),
    });
    expect(errEvents.some((e) => e.type === "complete")).toBe(true);
    expect(tracker.turnActive).toBe(false);
    expect(tracker.turnCompleted).toBe(true);

    // Duplicate error frame after settlement produces no duplicate events
    expect(
      mapHarnessFrameToLiveEvents(
        { ev: "error", message: "Duplicate error" },
        tracker,
      ),
    ).toEqual([]);
  });

  it("cleans hidden recovery prompts, splits reasoning sentinels, and maps tool/stats/images in history", () => {
    const turns = mapHistoryMessagesToTurns("ses_hist", [
      {
        role: "user",
        content: "Inspect lookup.rs",
        images: [{ mediaType: "image/png", data: "YWJj" }],
      },
      {
        role: "user",
        origin: "engine_internal",
        visibility: "hidden",
        content: "Reassess the user's request using its full context.",
      },
      {
        role: "assistant",
        content: "*\u2063Checking lookup.rs first.\u2063*\n\nStarting check.",
      },
      {
        role: "tool",
        toolName: "bash",
        toolInput: { command: "cargo test lookup" },
        content: "6 passed",
      },
      {
        role: "user",
        content: "Base directory for this skill: /repo/.agents/skills/brainstorming\n...",
      },
      {
        role: "assistant",
        content: "All 6 lookup tests pass.",
        responseStats: {
          durationSecs: 12,
          inputTokens: 100,
          cacheReadTokens: 900,
          rayuCredits: 0.35,
        },
      },
    ]);

    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.userPrompt).toBe("Inspect lookup.rs");
    expect(turn.userImages).toEqual([
      { name: "Attachment", dataUrl: "data:image/png;base64,YWJj" },
    ]);
    expect(turn.hiddenInternalMessages).toHaveLength(1);
    expect(turn.notes).toEqual(["Checking lookup.rs first.", "Starting check."]);
    expect(turn.groups[0]?.steps).toHaveLength(2);
    expect(turn.groups[0]?.steps[0]).toMatchObject({
      kind: "command",
      command: "Ran tests",
      displayCommand: "Ran tests",
      isMono: false,
      output: "6 passed",
    });
    expect(turn.groups[0]?.steps[1]).toMatchObject({
      kind: "command",
      statusLabel: "Loaded",
    });
    expect(turn.answerIntro).toBe("All 6 lookup tests pass.");
    expect(turn.workedDuration).toBe("12s");
    expect(turn.credits).toBe("0.35 cr");
    expect(turn.kvCachePct).toBe(90);
  });

  it("maps model_fallback frames once per turn, preserves notice on turn_done, and clears on next turn", () => {
    const tracker = createHarnessStreamTracker();
    mapHarnessFrameToLiveEvents({ ev: "turn_start", session_id: "s1" }, tracker);

    const first = mapHarnessFrameToLiveEvents(
      {
        ev: "model_fallback",
        session_id: "s1",
        requested_model: "claude-opus-4-6",
        served_model: "claude-sonnet-4-6",
        served_model_label: "Claude Sonnet 4.6",
        reason: "provider_error",
      },
      tracker,
    );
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
    ]);

    expect(
      mapHarnessFrameToLiveEvents(
        {
          ev: "model_fallback",
          session_id: "s1",
          requested_model: "claude-opus-4-6",
          served_model: "claude-sonnet-4-6",
        },
        tracker,
      ),
    ).toEqual([]);

    const done = mapHarnessFrameToLiveEvents(
      { ev: "turn_done", session_id: "s1" },
      tracker,
    );
    expect(done).toContainEqual(
      expect.objectContaining({
        type: "complete",
        modelFallbackNotice:
          'Model "claude-opus-4-6" is temporarily unavailable — Rayu automatically switched to "Claude Sonnet 4.6" (equivalent capability) for this response.',
      }),
    );

    mapHarnessFrameToLiveEvents({ ev: "turn_start", session_id: "s1" }, tracker);
    const nextDone = mapHarnessFrameToLiveEvents(
      { ev: "turn_done", session_id: "s1" },
      tracker,
    );
    const nextComplete = nextDone.find((ev) => ev.type === "complete");
    expect(nextComplete).toBeDefined();
    expect("modelFallbackNotice" in (nextComplete ?? {})).toBe(false);
  });

  it("maps notebook_edit live events and history steps with notebook_path and cell_id", () => {
    const tracker = createHarnessStreamTracker();
    const execEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_exec",
        call_id: "nb-vsc-1",
        name: "notebook_edit",
        input: {
          notebook_path: "notebooks/explore.ipynb",
          cell_id: "cell-0",
          edit_mode: "delete",
          new_source: "",
        },
      },
      tracker,
    );
    expect(execEvents).toContainEqual({
      type: "tool-status",
      label: "Deleting cell from explore.ipynb...",
    });

    const doneEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "nb-vsc-1",
        name: "NotebookEdit",
        input: {
          notebook_path: "notebooks/explore.ipynb",
          cell_id: "cell-0",
          new_source: "print('updated')",
        },
        output: "Edited notebooks/explore.ipynb: replaced code cell cell-0",
        duration_ms: 14,
      },
      tracker,
    );
    expect(doneEvents).toContainEqual(
      expect.objectContaining({
        type: "step",
        step: expect.objectContaining({
          id: "nb-vsc-1",
          kind: "read",
          label: "Edited",
          durationMs: 14,
          files: [
            expect.objectContaining({
              file: "explore.ipynb",
              path: "notebooks/explore.ipynb",
              rangeLabel: "notebooks/explore.ipynb@cell-0",
            }),
          ],
        }),
      }),
    );

    const historyTurns = mapHistoryMessagesToTurns("ses_nb_hist", [
      { role: "user", content: "Edit notebook cell" },
      {
        role: "tool",
        content: "Edited notebooks/explore.ipynb",
        tool: {
          id: "nb-vsc-hist",
          name: "notebook_edit",
          input: {
            notebook_path: "notebooks/explore.ipynb",
            cell_id: "cell-3",
            new_source: "z = 1",
          },
        },
      },
      { role: "assistant", content: "Done." },
    ]);
    expect(historyTurns[0]?.groups[0]?.steps[0]).toMatchObject({
      kind: "command",
      displayCommand: "Edited explore.ipynb@cell-3",
    });
  });

  it("attaches colored diff lines and stats for live and historical edit and apply_patch tools", () => {
    const tracker = createHarnessStreamTracker();
    const editDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "vsc_edit_1",
        name: "edit_file",
        input: {
          file_path: "src/view.tsx",
          old_string: "return null;",
          new_string: "return <DiffCodeView />;",
        },
        output: "Edited src/view.tsx",
      },
      tracker,
    );
    expect(editDone).toContainEqual(
      expect.objectContaining({
        type: "step",
        step: expect.objectContaining({
          id: "vsc_edit_1",
          kind: "read",
          label: "Edited",
          toolName: "edit_file",
          additions: 1,
          deletions: 1,
          diffLines: expect.arrayContaining([
            expect.objectContaining({ kind: "del", text: "return null;" }),
            expect.objectContaining({ kind: "add", text: "return <DiffCodeView />;" }),
          ]),
        }),
      }),
    );

    const historyTurns = mapHistoryMessagesToTurns("ses_vsc_diff", [
      { role: "user", content: "Patch file" },
      {
        role: "tool",
        content: "Patch applied",
        tool: {
          id: "vsc_patch_hist",
          name: "apply_patch",
          input: {
            patch_text:
              "*** Begin Patch\n*** Update File: src/view.tsx\n@@\n-const a = 1;\n+const a = 2;\n*** End Patch",
          },
        },
      },
      { role: "assistant", content: "Patched." },
    ]);
    expect(historyTurns[0]?.groups[0]?.steps[0]).toMatchObject({
      kind: "command",
      toolName: "apply_patch",
      filePath: "src/view.tsx",
      additions: 1,
      deletions: 1,
    });
  });

  it("labels live edit phases as Edited files and avoids fabricating diffs for failed historical edits", () => {
    const tracker = createHarnessStreamTracker();
    const editDone = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        call_id: "vsc_fn_edit_1",
        name: "functions.edit",
        input: {
          file_path: "src/view.tsx",
          old_string: "const a = 1;",
          new_string: "const a = 2;",
        },
        output: "Edited src/view.tsx",
      },
      tracker,
    );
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
      }),
    );

    const failedTurns = mapHistoryMessagesToTurns("ses_vsc_fail", [
      { role: "user", content: "Edit file" },
      {
        role: "tool",
        content: "Error: old_string not found in src/view.tsx",
        tool: {
          id: "vsc_fail_1",
          name: "edit",
          input: {
            file_path: "src/view.tsx",
            old_string: "missing",
            new_string: "present",
          },
        },
      },
      { role: "assistant", content: "Failed to edit." },
    ]);
    const failedStep = failedTurns[0]?.groups[0]?.steps[0];
    expect(failedStep).toMatchObject({
      kind: "command",
      exitCode: 1,
      statusLabel: "Failed",
      isFailed: true,
    });
    expect(failedStep && "diffLines" in failedStep ? failedStep.diffLines : undefined).toBeUndefined();
  });
});
