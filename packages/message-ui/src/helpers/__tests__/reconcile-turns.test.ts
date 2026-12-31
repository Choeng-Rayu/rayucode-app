import { describe, expect, it } from "vitest";

import {
  createChatTurnReconciler,
  extractActiveEditorSelectionFromPrompt,
  nextHistorySlot,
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
  it("reuses merged metadata across tokens and still resolves overlapping or replayed turns", () => {
    const saved: TestTurn = {
      id: "saved", userPrompt: "first", answerMarkdown: "done", isLive: false,
    };
    const completed = { ...saved, id: "completed", workedDuration: "2s" };
    const historyTurns = [saved];
    const completedLiveTurns = [completed];
    const reconcile = createChatTurnReconciler(historyTurns, completedLiveTurns);
    const live = { ...saved, id: "new", isLive: true, answerMarkdown: "live" };
    const first = reconcile(live, 1);
    const next = reconcile({ ...live, answerMarkdown: "live text" }, 1);
    expect(first[0]?.workedDuration).toBe("2s");
    expect(next[0]).toBe(first[0]);
    expect(next[1]?.answerMarkdown).toBe("live text");

    for (const liveTurn of [saved, completed, live, null]) {
      for (const baseHistoryTurnCount of [0, 1, undefined]) {
        expect(reconcile(liveTurn, baseHistoryTurnCount)).toEqual(
          reconcileChatTurns({ historyTurns, completedLiveTurns, liveTurn, baseHistoryTurnCount }),
        );
      }
    }
    const overlap = createChatTurnReconciler([saved], []);
    expect(overlap({ ...saved, id: "new", isLive: true }, 0)).toHaveLength(1);
  });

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

  describe("when the connection broke in the middle of an answer", () => {
    const turn = (fields: Partial<TestTurn>): TestTurn => ({
      id: "",
      userPrompt: "",
      answerMarkdown: "",
      isLive: false,
      ...fields,
    });
    const first = turn({ id: "hist_1", userPrompt: "hi", answerMarkdown: "Hello!" });
    const ids = (historyTurns: TestTurn[], completedLiveTurns: TestTurn[]) =>
      reconcileChatTurns({ historyTurns, completedLiveTurns, liveTurn: null }).map((t) => t.id);
    // What the page saw until then, however little, and how the answer went on.
    const cut = turn({
      id: "live_cut",
      userPrompt: "fix it",
      answerMarkdown: "I look",
      baseHistoryTurnCount: 1,
    });
    const rest = turn({ id: "live_rest", answerMarkdown: "Done.", baseHistoryTurnCount: 2 });

    it("shows the parts one below the other until the history has them", () => {
      const saved = turn({ id: "hist_2", userPrompt: "fix it", answerMarkdown: "I look" });
      expect(ids([first], [cut, rest])).toEqual(["hist_1", "live_cut", "live_rest"]);
      expect(ids([first, saved], [cut, rest])).toEqual(["hist_1", "hist_2", "live_rest"]);
    });

    it("shows them once when the history has joined them", () => {
      for (const joined of [
        { answerMarkdown: "I look\n\nDone." },
        { answerMarkdown: "Done.", notes: ["I look"] },
      ]) {
        const saved = turn({ id: "hist_2", userPrompt: "fix it", ...joined });
        expect(ids([first, saved], [cut, rest])).toEqual(["hist_1", "hist_2"]);
        // After a reload of the page only the second part is known.
        expect(ids([first, saved], [rest])).toEqual(["hist_1", "hist_2"]);
      }
    });

    it("shows them once when the page put the rest under the same message", () => {
      const again = { ...rest, userPrompt: "fix it", baseHistoryTurnCount: 1 };
      const saved = (answerMarkdown: string) =>
        turn({ id: "hist_2", userPrompt: "fix it", answerMarkdown });
      // The history does not have the rest yet.
      expect(ids([first, saved("I look")], [cut, again])).toEqual(["hist_1", "hist_2", "live_rest"]);
      expect(ids([first, saved("I look\n\nDone.")], [cut, again])).toEqual(["hist_1", "hist_2"]);

      // The agent took up a second message right after that: a turn of its own in the history.
      const both = { ...again, answerMarkdown: "Done.Hello!" };
      const second = turn({ id: "hist_3", userPrompt: "hi again", answerMarkdown: "Hello!" });
      expect(ids([first, saved("I look\n\nDone."), second], [cut, both])).toEqual([
        "hist_1",
        "hist_2",
        "hist_3",
      ]);
    });

    it("never hides an error", () => {
      const saved = turn({ id: "hist_2", userPrompt: "fix it", answerMarkdown: "I look" });
      const second = turn({ id: "hist_3", userPrompt: "hi again", answerMarkdown: "Hello!" });
      const failed = { ...rest, answerMarkdown: "Do", turnNotice: { title: "Limit reached" } };
      expect(ids([first, saved, second], [cut, failed])).toContain("live_rest");
    });

    it("expects the next message right after them", () => {
      expect(nextHistorySlot(1, [cut, rest])).toBe(2);
      expect(nextHistorySlot(2, [cut, rest])).toBe(2);
      expect(nextHistorySlot(0, [first, first, first])).toBe(3);
      const picture = { ...rest, userImages: [{}] };
      expect(nextHistorySlot(2, [cut, picture])).toBe(3);
    });

    it("keeps the same question with another answer", () => {
      const again = turn({
        id: "live_again",
        userPrompt: "fix it",
        answerMarkdown: "Which one?",
        baseHistoryTurnCount: 2,
      });
      const saved = turn({ id: "hist_2", userPrompt: "fix it", answerMarkdown: "I look" });
      expect(ids([first, saved], [cut, again])).toEqual(["hist_1", "hist_2", "live_again"]);
    });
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
