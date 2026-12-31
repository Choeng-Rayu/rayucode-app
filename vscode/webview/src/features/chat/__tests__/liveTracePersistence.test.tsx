import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __dispatchHostMessageForTest,
  createQueryClient,
  useAppStore,
} from "@/lib";

import {
  ChatWorkspaceView,
  LiveTraceController,
  chatHistoryQueryKey,
  processHarnessFrame,
  reconcileStaleLiveTurnForSession,
  resetAllLiveTraces,
  startSessionLiveTurn,
  useLiveTraceStore,
  type ChatTurnView,
} from "../index";

describe("VS Code live trace persistence and shared 1s timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetAllLiveTraces();
    useAppStore.setState({
      activeSessionId: "ses_live_1",
      pendingPermission: null,
      isStreamActive: false,
      pendingUserTurn: null,
      fileChangesBySession: {},
    });
  });

  afterEach(() => {
    resetAllLiveTraces();
    vi.useRealTimers();
  });

  it("publishes a burst once even when animation frames are suspended", () => {
    const client = createQueryClient();
    const sessionId = "ses_live_1";
    startSessionLiveTurn({ sessionId, userPrompt: "Continue" });
    vi.advanceTimersByTime(3_000);
    const published = vi.fn();
    const unsubscribe = useLiveTraceStore.subscribe(published);
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(42);
    try {
      for (const text of ["one", " two", " three"]) {
        processHarnessFrame({ ev: "text_delta", session_id: sessionId, text }, client);
      }
      const receivedAt = Date.now();
      expect(reconcileStaleLiveTurnForSession(sessionId, "idle")).toBe(false);
      expect(published).not.toHaveBeenCalled();
      vi.advanceTimersByTime(500);
      expect(published).toHaveBeenCalledTimes(1);
      const state = useLiveTraceStore.getState();
      expect(state.liveTurnsBySession[sessionId]?.answerIntro).toBe("one two three");
      expect(state.lastEventAtMsBySession[sessionId]).toBe(receivedAt);
    } finally {
      frame.mockRestore();
      unsubscribe();
    }
  });

  it("leaves saved turns untouched while new text streams through the chat workspace", async () => {
    const client = createQueryClient();
    const sessionId = "ses_live_1";
    let historyReads = 0;
    let attachmentRenders = 0;
    const history = Array.from({ length: 100 }, (_, index): ChatTurnView => ({
      id: `saved_${index}`,
      sessionId,
      userPrompt: `Saved prompt ${index}`,
      get answerIntro() {
        historyReads++;
        return `Saved answer ${index}`;
      },
      // The adapter passes attachments through. Only the rendered turn needs the URL.
      userImages: [
        {
          name: "example.png",
          get dataUrl() {
            attachmentRenders++;
            return "data:image/png;base64,AA==";
          },
        },
      ],
      workedDuration: "",
      notes: [],
      groups: [],
      answerBullets: [],
      diffCard: {
        id: "d",
        file: "",
        additions: 0,
        deletions: 0,
        hint: "",
        lines: [],
      },
      timestamp: "History",
      credits: "",
      kvCachePct: 0,
      pinned: false,
    }));
    client.setQueryData(chatHistoryQueryKey(sessionId), history);
    useLiveTraceStore.setState({
      completedTurnsBySession: {
        [sessionId]: [{ ...history[99]!, workedDuration: "12s" }],
      },
    });
    startSessionLiveTurn({
      sessionId,
      userPrompt: "Continue",
      baseHistoryTurnCount: history.length,
    });
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <LiveTraceController />
        <ChatWorkspaceView sessionId={sessionId} />
      </QueryClientProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("turn-pin-saved_98"));
    });
    expect(screen.getByTestId("turn-duration-saved_99").textContent).toContain(
      "12s",
    );
    expect(attachmentRenders).toBeGreaterThan(0);
    historyReads = 0;
    attachmentRenders = 0;

    for (let i = 0; i < 8; i++) {
      act(() => {
        __dispatchHostMessageForTest({
          type: "rayucode.harness.frame",
          frame: {
            ev: "text_delta",
            session_id: sessionId,
            text: `chunk${i} `,
          },
        });
        vi.advanceTimersByTime(50);
      });
    }
    expect(screen.getByText(/chunk0 .*chunk7/)).toBeTruthy();
    expect(
      screen.getByTestId("turn-pin-saved_98").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("turn-duration-saved_99").textContent).toContain(
      "12s",
    );
    unmount();
    expect({ historyReads, attachmentRenders }).toEqual({
      historyReads: 0,
      attachmentRenders: 0,
    });
  });

  it("ticks Working duration every 1s, survives route/view unmount, and commits on turn_done", () => {
    const client = createQueryClient();

    const Harness = ({
      showChat,
      sessionId,
    }: {
      showChat: boolean;
      sessionId: string;
    }) => (
      <QueryClientProvider client={client}>
        <LiveTraceController />
        {showChat ? (
          <ChatWorkspaceView sessionId={sessionId} />
        ) : (
          <div data-testid="other-route" />
        )}
      </QueryClientProvider>
    );

    const { rerender } = render(<Harness showChat sessionId="ses_live_1" />);

    act(() => {
      startSessionLiveTurn({
        sessionId: "ses_live_1",
        userPrompt: "Run tests and explain",
      });
    });

    expect(screen.getByTestId("work-trace-summary").textContent).toBe(
      "Working · 1s",
    );

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("work-trace-summary").textContent).toBe(
      "Working · 3s",
    );

    // Navigate away from chat to another route (unmounts ChatWorkspaceView, keeps LiveTraceController)
    rerender(<Harness showChat={false} sessionId="ses_live_1" />);
    expect(screen.getByTestId("other-route")).toBeTruthy();

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_exec",
          session_id: "ses_live_1",
          call_id: "c_1",
          name: "bash",
          input: { command: "cargo test" },
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "text_delta",
          session_id: "ses_live_1",
          text: "Streamed while on another route.",
        },
      });
      vi.advanceTimersByTime(50);
    });

    // Switch to another session and back
    rerender(<Harness showChat sessionId="ses_other" />);
    rerender(<Harness showChat sessionId="ses_live_1" />);

    expect(screen.getByText("Streamed while on another route.")).toBeTruthy();
    expect(screen.getByTestId("work-trace-live-bg-btn")).toBeTruthy();

    // Finish turn while mounted (and verify second turn_done does not duplicate)
    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_done",
          session_id: "ses_live_1",
          call_id: "c_1",
          name: "bash",
          input: { command: "cargo test" },
          output: "ok",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: { ev: "turn_done", session_id: "ses_live_1" },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: { ev: "turn_done", session_id: "ses_live_1" },
      });
      vi.advanceTimersByTime(50);
    });

    expect(screen.getAllByText("Streamed while on another route.")).toHaveLength(
      1,
    );
    expect(screen.getByTestId("work-trace").getAttribute("data-live")).toBe(
      "false",
    );
  });

  it("merges paired turn_stopped and error frames into a single TurnNoticeCard without duplicate banners", () => {
    const client = createQueryClient();

    render(
      <QueryClientProvider client={client}>
        <LiveTraceController />
        <ChatWorkspaceView sessionId="ses_pair_1" />
      </QueryClientProvider>,
    );

    act(() => {
      useAppStore.setState({ activeSessionId: "ses_pair_1" });
      startSessionLiveTurn({
        sessionId: "ses_pair_1",
        userPrompt: "Run big analysis",
      });
    });

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "turn_stopped",
          session_id: "ses_pair_1",
          reason: "limit_reached",
          message: "Weekly credit allowance reached.",
          notice: {
            severity: "limit",
            category: "pacing_limit",
            reason: "weekly_limit",
            title: "Weekly credit allowance reached",
            message:
              'You have reached your weekly pacing limit. Turn on "Use all credits" to continue.',
            reset_seconds: 14400,
            transient: false,
            can_enable_use_all_credits: true,
          },
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "error",
          session_id: "ses_pair_1",
          message: "Weekly credit limit reached\nrequest_id: req_pair_123",
        },
      });
      vi.advanceTimersByTime(50);
    });

    expect(screen.getAllByTestId("turn-notice-card")).toHaveLength(1);
    expect(screen.getByTestId("turn-notice-card").textContent).toContain(
      "Weekly credit allowance reached",
    );
    expect(screen.queryByTestId("turn-error-card")).toBeNull();
  });
});
