import { describe, expect, it } from "vitest";

import {
  extractActiveEditorSelectionFromPrompt,
  reconcileChatTurns,
  shouldClearStaleLiveTurn,
  type ReconcilableTurnLike,
} from "../reconcile-turns";

interface TestTurn extends ReconcilableTurnLike {
  id: string;
  userPrompt: string;
  answerMarkdown: string;
  isLive: boolean;
}

describe("reconcileChatTurns (shared message-ui helper)", () => {
  it("never inverts [Turn 1, Turn 2] into [Turn 2, Turn 1] when historyTurns only holds Turn 2", () => {
    const turn1: TestTurn = {
      id: "live_turn_1",
      userPrompt: "first message",
      answerMarkdown: "First assistant response.",
      workedDuration: "3s",
      baseHistoryTurnCount: 0,
      isLive: false,
    };
    const turn2: TestTurn = {
      id: "live_turn_2",
      userPrompt: "second message",
      answerMarkdown: "Second assistant response.",
      workedDuration: "4s",
      baseHistoryTurnCount: 1,
      isLive: false,
    };

    const result = reconcileChatTurns({
      historyTurns: [turn2],
      liveTurn: null,
      completedLiveTurns: [turn1, turn2],
    });

    expect(result.map((t) => t.id)).toEqual(["live_turn_1", "live_turn_2"]);
  });

  it("never lets a streaming Turn 2 overwrite Turn 1 even with stale baseHistoryTurnCount", () => {
    const historyTurns: TestTurn[] = [
      {
        id: "hist_1",
        userPrompt: "hi",
        answerMarkdown: "Hello! How can I help?",
        isLive: false,
      },
    ];
    const completedLiveTurns: TestTurn[] = [
      {
        id: "live_1",
        userPrompt: "hi",
        answerMarkdown: "Hello! How can I help?",
        workedDuration: "2s",
        baseHistoryTurnCount: 0,
        isLive: false,
      },
    ];
    const liveTurn: TestTurn = {
      id: "live_2",
      userPrompt: "hi",
      answerMarkdown: "Second reply streaming...",
      isLive: true,
    };

    const result = reconcileChatTurns({
      historyTurns,
      liveTurn,
      completedLiveTurns,
      baseHistoryTurnCount: 0,
    });

    expect(result.map((t) => t.id)).toEqual(["hist_1", "live_2"]);
  });

  it("matches empty-prompt / image-only Turn 1 against hist_1 after Turn 2 arrives", () => {
    const result = reconcileChatTurns({
      historyTurns: [
        {
          id: "hist_1",
          userPrompt: "Analyze the attached image(s).",
          answerMarkdown: "Done.",
          isLive: false,
        },
        {
          id: "hist_2",
          userPrompt: "Follow-up",
          answerMarkdown: "Second answer.",
          isLive: false,
        },
      ],
      liveTurn: null,
      completedLiveTurns: [
        {
          id: "live_1",
          userPrompt: "",
          answerMarkdown: "Done.",
          workedDuration: "2s",
          baseHistoryTurnCount: 0,
          isLive: false,
        },
        {
          id: "live_2",
          userPrompt: "Follow-up",
          answerMarkdown: "Second answer.",
          workedDuration: "3s",
          baseHistoryTurnCount: 1,
          isLive: false,
        },
      ],
    });

    expect(result.map((t) => t.id)).toEqual(["hist_1", "hist_2"]);
    expect(result[0]?.workedDuration).toBe("2s");
  });

  it("strips engine swarm reminders alongside [Active Editor Selection: ...]", () => {
    expect(
      extractActiveEditorSelectionFromPrompt(
        "fix ordering\n\n[Active Editor Selection: src/app.ts#L1-L10]\n\nUse swarms to get things done in parallel."
      )
    ).toEqual({
      prompt: "fix ordering",
      refFiles: "src/app.ts:1-10",
    });

    expect(
      shouldClearStaleLiveTurn({
        liveTurn: { id: "l1", userPrompt: "x", isLive: true },
        sessionStatus: "idle",
        lastEventAtMs: 1000,
        nowMs: 5000,
        gracePeriodMs: 2500,
      })
    ).toBe(true);
  });
});
