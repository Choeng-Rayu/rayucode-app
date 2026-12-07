import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui";
import {
  ChatWorkspaceView,
  chatHistoryQueryKey,
  processHarnessFrame,
  resetAllLiveTraces,
  startSessionLiveTurn,
  useLiveTraceStore,
  type ChatTurnView,
} from "@/features/chat";
import { createQueryClient, mapHistoryMessagesToTurns, useAppStore } from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

describe("VS Code multi-turn chronological ordering regressions", () => {
  beforeEach(() => {
    resetAllLiveTraces();
    useAppStore.setState({
      activeSessionId: "ses_order_vsc_1",
      activeSessionTitle: "Order check",
      activeProjectPath: "/workspace/repo-a",
      daemonStatus: {
        state: "connected",
        version: "rayu-harness-api-bridge/0.1.0",
        capabilities: ["sessions", "permissions"],
      },
      pendingPermission: null,
      isStreamActive: false,
      pendingUserTurn: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllLiveTraces();
    cleanup();
  });

  it("keeps [Turn 1, Turn 2] chronological when Turn 2 arrives via daemon stream without explicit baseHistoryTurnCount", async () => {
    const sessionId = "ses_order_vsc_1";
    const queryClient = createQueryClient();

    vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method) => {
      if (method === "sessions.history") {
        return {
          sessionId,
          messages: [
            { role: "user", content: "First VS Code prompt" },
            { role: "assistant", content: "First VS Code answer." },
          ],
        } as never;
      }
      if (method === "changes.getSessionSummary") {
        return {
          sessionId,
          latestTurnId: 0,
          totalPendingFiles: 0,
          totalAdditions: 0,
          totalDeletions: 0,
          files: [],
        } as never;
      }
      return {} as never;
    });

    // Turn 1 starts and completes
    startSessionLiveTurn({
      sessionId,
      userPrompt: "First VS Code prompt",
      baseHistoryTurnCount: 0,
    });
    processHarnessFrame(
      { ev: "text_delta", session_id: sessionId, text: "First VS Code answer." },
      queryClient,
    );
    processHarnessFrame(
      { ev: "turn_done", session_id: sessionId, duration_secs: 2 },
      queryClient,
    );

    // Ensure settled Turn 1 recorded baseHistoryTurnCount = 0
    const settledAfterTurn1 =
      useLiveTraceStore.getState().completedTurnsBySession[sessionId] ?? [];
    expect(settledAfterTurn1).toHaveLength(1);
    expect(settledAfterTurn1[0]?.baseHistoryTurnCount).toBe(0);

    // Turn 2 starts from daemon stream frames (no optimistic baseHistoryTurnCount passed)
    processHarnessFrame(
      { ev: "session_status", session_id: sessionId, status: "running" },
      queryClient,
    );
    expect(
      useLiveTraceStore.getState().baseHistoryTurnCountBySession[sessionId],
    ).toBe(1);

    processHarnessFrame(
      {
        ev: "text_delta",
        session_id: sessionId,
        text: "Second VS Code answer.",
      },
      queryClient,
    );
    processHarnessFrame(
      { ev: "turn_done", session_id: sessionId, duration_secs: 3 },
      queryClient,
    );

    const historyStub: ChatTurnView[] = [
      {
        id: "hist_vsc_1",
        sessionId,
        userPrompt: "First VS Code prompt",
        workedDuration: "2s",
        notes: [],
        groups: [],
        answerIntro: "First VS Code answer.",
        answerBullets: [],
        diffCard: {
          id: "empty",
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
      },
    ];
    queryClient.setQueryData(chatHistoryQueryKey(sessionId), historyStub);

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <ChatWorkspaceView sessionId={sessionId} />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const firstAnswer = await screen.findByText("First VS Code answer.");
    const secondAnswer = await screen.findByText("Second VS Code answer.");
    expect(
      firstAnswer.compareDocumentPosition(secondAnswer) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("ignores decayed tool screenshot placeholders and strips swarm reminders alongside active editor selection", () => {
    const turns = mapHistoryMessagesToTurns("ses_vsc_hist_order", [
      {
        role: "user",
        content:
          "First question\n\n[Active Editor Selection: src/main.ts#L5-L12]\n\nUse swarms to get things done in parallel.",
      },
      {
        role: "tool",
        content: "Screenshot taken",
        tool: { id: "tool_1", name: "browser_screenshot", input: {} },
      },
      {
        role: "user",
        content:
          "[Older tool screenshot omitted from history to bound transcript size: media_type=image/png, original_base64_chars=54321. Rely on adjacent tool text, or take a new screenshot if visual details are needed.]",
      },
      {
        role: "assistant",
        content: "First reply",
      },
      {
        role: "user",
        content: "Second question\n\nUse swarms to get things done in parallel.",
      },
      {
        role: "assistant",
        content: "Second reply",
      },
    ]);

    expect(turns).toHaveLength(2);
    expect(turns[0]?.userPrompt).toBe("First question");
    expect(turns[0]?.userRefFiles).toBe("src/main.ts:5-12");
    expect(turns[0]?.answerIntro).toBe("First reply");
    expect(turns[1]?.userPrompt).toBe("Second question");
    expect(turns[1]?.answerIntro).toBe("Second reply");
  });
});
