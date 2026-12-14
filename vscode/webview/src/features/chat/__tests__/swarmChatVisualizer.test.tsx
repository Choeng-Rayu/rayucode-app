import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __dispatchHostMessageForTest,
  createQueryClient,
  mapHistoryMessagesToTurns,
  useAppStore,
} from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

import {
  ChatWorkspaceView,
  LiveTraceController,
  resetAllLiveTraces,
  startSessionLiveTurn,
  type ChatTurnView,
} from "../index";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const SESSION_ID = "ses_vscode_swarm";

function renderWorkspace(initialTurns?: ChatTurnView[]) {
  const client = createQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <LiveTraceController />
      <ChatWorkspaceView sessionId={SESSION_ID} initialTurns={initialTurns} />
    </QueryClientProvider>,
  );
}

describe("VS Code Main Chat Subagent & Swarm Trigger + Native Swarm Editor Tab", () => {
  beforeEach(() => {
    resetAllLiveTraces();
    useAppStore.setState({
      activeSessionId: SESSION_ID,
      activeSwarm: null,
      activeSwarmRaw: null,
      swarmFocus: null,
      autoOpenSwarmTab: true,
      dismissedSwarmRunKey: null,
      sessionSwarmSnapshotBySession: {},
      sessionSwarmPushMessagesBySession: {},
      todosBySession: {},
      pendingPermission: null,
      isStreamActive: false,
      pendingUserTurn: null,
      fileChangesBySession: {},
    });
  });

  afterEach(() => {
    resetAllLiveTraces();
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders lightweight SwarmChatTriggerStrip during live subagent/swarm work, auto-opens native Swarm tab with preserveFocus:true once per run, and opens focused tab on chip click", async () => {
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    renderWorkspace(undefined);

    act(() => {
      startSessionLiveTurn({
        sessionId: SESSION_ID,
        userPrompt: "Coordinate parallel lint + review subagents",
      });
    });

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_start",
          session_id: SESSION_ID,
          call_id: "vs_spawn_1",
          name: "swarm",
          input: {
            action: "spawn",
            name: "schema-worker",
            task: "Validate protocol schema",
          },
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_done",
          session_id: SESSION_ID,
          call_id: "vs_spawn_1",
          name: "swarm",
          output: "Spawned worker schema-worker (session ses_vsw1)",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_start",
          session_id: SESSION_ID,
          call_id: "vs_dm_1",
          name: "swarm",
          input: {
            action: "dm",
            to: "schema-worker",
            tldr: "Check zod schemas",
            message: "Verify all new optional fields in vscodeProtocol.ts.",
          },
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_done",
          session_id: SESSION_ID,
          call_id: "vs_dm_1",
          name: "swarm",
          output: "Delivered DM to schema-worker",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_start",
          session_id: SESSION_ID,
          call_id: "vs_sub_1",
          name: "subagent",
          input: {
            subagent_type: "explore",
            description: "Inspect webview styles",
            prompt: "Confirm Tailwind v4 @source rules",
          },
        },
      });
    });

    const strip = await screen.findByTestId("swarm-chat-trigger-strip");
    expect(strip.getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("swarm-trigger-agent-schema-worker")).toBeTruthy();
    expect(screen.getByTestId("swarm-trigger-latest-talk").textContent).toContain(
      "Inspect webview styles",
    );
    // No duplicate heavy dock mounted above composer
    expect(screen.queryByTestId("swarm-live-dock")).toBeNull();

    // Auto-opened native VS Code Swarm editor tab with preserveFocus: true (never steals typing focus)
    await waitFor(() => {
      expect(postToHostSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "rayucode.ui.openSwarmTab",
          sessionId: SESSION_ID,
          preserveFocus: true,
        }),
      );
    });

    // Clicking an agent chip explicitly opens & focuses the Swarm tab on that agent
    postToHostSpy.mockClear();
    fireEvent.click(screen.getByTestId("swarm-trigger-agent-schema-worker"));
    expect(postToHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.ui.openSwarmTab",
        sessionId: SESSION_ID,
        preserveFocus: false,
      }),
    );

    // Host tab close notifies dismissal for current run
    act(() => {
      useAppStore.getState().applyHostMessage({
        type: "rayucode.ui.swarmTabClosed",
        runKey: "subagents:ses_vscode_swarm:schema-worker",
      });
    });
    expect(useAppStore.getState().dismissedSwarmRunKey).toBe(
      "subagents:ses_vscode_swarm:schema-worker",
    );
  });

  it("renders compact bottom dock above TaskChecklistCard when daemon swarm is active without inline turn trigger", async () => {
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    act(() => {
      useAppStore.getState().setAutoOpenSwarmTab(false);
      useAppStore.getState().setSessionTodos(SESSION_ID, [
        {
          id: "vs_t1",
          content: "Compile extension bundle",
          status: "in_progress",
        },
      ]);
    });

    const { container } = renderWorkspace([]);

    act(() => {
      useAppStore.getState().applyHostMessage({
        type: "rayucode.swarm.snapshot",
        swarm: null,
        rawSnapshot: {
          swarm_id: "swm_raw_vs",
          session_id: SESSION_ID,
          members: [
            {
              session_id: SESSION_ID,
              friendly_name: "coordinator",
              role: "coordinator",
              status: "running",
            },
            {
              session_id: "ses_build_w",
              friendly_name: "build-worker",
              role: "worker",
              status: "running",
              live_status: {
                phase: "running_tool",
                tool_name: "bash",
                tool_intent: "pnpm build:host",
                elapsed_ms: 8000,
              },
            },
          ],
          subagents: [],
        },
      });
      useAppStore.getState().applyHostMessage({
        type: "rayucode.swarm.message",
        sessionId: SESSION_ID,
        swarmId: "swm_raw_vs",
        seq: 2,
        kind: "dm",
        fromSession: "ses_build_w",
        fromName: "build-worker",
        toSession: SESSION_ID,
        toName: "coordinator",
        tldr: "Host compiled with 0 errors",
        message: "Host bundle finished cleanly.",
        timestampMs: 1700000001000,
      });
    });

    const dock = await screen.findByTestId("swarm-live-dock");
    const tasksSlot = container.querySelector(
      '[data-slot="chat-tasks-dock-slot"]',
    );
    expect(dock).toBeTruthy();
    expect(tasksSlot).not.toBeNull();
    expect(
      dock.compareDocumentPosition(tasksSlot!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(dock.getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("swarm-trigger-latest-talk").textContent).toContain(
      "Host compiled with 0 errors",
    );
    // Auto-open is off, so no automatic postToHost happened
    expect(postToHostSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "rayucode.ui.openSwarmTab" }),
    );

    fireEvent.click(screen.getByTestId("swarm-open-tab-btn"));
    expect(postToHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.ui.openSwarmTab",
        swarmId: "swm_raw_vs",
        preserveFocus: false,
      }),
    );
  });

  it("reconstructs lightweight trigger strip from persisted history replay without auto-opening tab", () => {
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    const turns: ChatTurnView[] = mapHistoryMessagesToTurns(SESSION_ID, [
      {
        role: "user",
        content: "Verify both UI targets",
      },
      {
        role: "tool",
        toolName: "swarm",
        toolInput: {
          action: "spawn",
          name: "ui-worker",
          task: "Audit shared swarm components",
        },
        content: "Spawned ui-worker",
      },
      {
        role: "tool",
        toolName: "subagent",
        toolInput: {
          subagent_type: "judge",
          description: "Verify accessibility contrast",
        },
        content: "WCAG AA contrast verified.",
      },
      {
        role: "user",
        content:
          "DM from ui-worker: \u200b\u200bswarm-tldr:collapsed\u200b\u200bShared UI verified\nAll tokens valid.",
      },
      {
        role: "assistant",
        content: "UI audit and accessibility check passed.",
      },
    ]).map((t) => ({
      ...t,
      answerBullets: [],
      groups: t.groups,
    }));

    expect(turns).toHaveLength(1);
    expect(turns[0]?.swarmActivity).toBeDefined();

    renderWorkspace(turns);

    const strip = screen.getByTestId("swarm-chat-trigger-strip");
    expect(strip.getAttribute("data-active")).toBe("false");
    expect(screen.getByTestId("swarm-trigger-agent-ui-worker")).toBeTruthy();
    expect(screen.getByTestId("swarm-trigger-latest-talk").textContent).toContain(
      "Shared UI verified",
    );
    expect(postToHostSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "rayucode.ui.openSwarmTab" }),
    );
  });

  it("evicts per-session swarm caches past 6 sessions and ignores activeSwarmRaw on swarmTab surface", () => {
    const store = useAppStore.getState();
    for (let i = 1; i <= 8; i += 1) {
      store.setSessionSwarmSnapshot(`ses_vs_${i}`, {
        swarmId: `swm_${i}`,
        agents: [],
        messages: [],
        planItems: [],
        hasActiveWork: false,
        updatedAtMs: i,
      });
      store.pushSessionSwarmMessage(`ses_vs_${i}`, {
        id: `msg_${i}`,
        kind: "dm",
        fromId: "a",
        fromName: "worker-1",
        toName: "coordinator",
        body: "ok",
      });
    }

    const snapKeys = Object.keys(
      useAppStore.getState().sessionSwarmSnapshotBySession,
    );
    const msgKeys = Object.keys(
      useAppStore.getState().sessionSwarmPushMessagesBySession,
    );
    expect(snapKeys).toHaveLength(6);
    expect(msgKeys).toHaveLength(6);
    expect(snapKeys).not.toContain("ses_vs_1");
    expect(snapKeys).toContain("ses_vs_8");

    // swarmTab surface ignores rawSnapshot so it never retains duplicate raw JSON in RAM
    useAppStore.setState({ surface: "swarmTab", activeSwarmRaw: null });
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: null,
      rawSnapshot: { swarm_id: "swm_ignored", members: [] },
    });
    expect(useAppStore.getState().activeSwarmRaw).toBeNull();
  });

  it("flushes debounced syncSwarmActivity despite 60Hz updatedAtMs churn and syncs terminal completion state", () => {
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    vi.useFakeTimers();
    try {
      const baseTurn = mapHistoryMessagesToTurns("ses_sync_1", [
        { role: "user", content: "Explore auth" },
        { role: "assistant", content: "Working..." },
      ])[0]!;
      const makeTurn = (status: "running" | "completed", updatedAtMs: number): ChatTurnView => ({
        ...baseTurn,
        answerIntro: status === "running" ? "Working..." : "Done.",
        answerBullets: [],
        groups: baseTurn.groups,
        isLive: status === "running",
        swarmActivity: {
          rootSessionId: "ses_sync_1",
          agents: [
            {
              id: "ses_sync_1",
              sessionId: "ses_sync_1",
              name: "coordinator",
              kind: "coordinator",
              role: "coordinator",
              status,
              todoItems: [],
              todoCompleted: 0,
              todoTotal: 0,
              filesTouched: [],
            },
            {
              id: "sub_exp_1",
              sessionId: "sub_exp_1",
              name: "code-explorer",
              kind: "subagent",
              role: "explore",
              parentSessionId: "ses_sync_1",
              status,
              todoItems: [],
              todoCompleted: status === "completed" ? 1 : 0,
              todoTotal: 1,
              filesTouched: [],
            },
          ],
          messages: [],
          planItems: [],
          hasActiveWork: status === "running",
          updatedAtMs,
        },
      });

      const qc = createQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <ChatWorkspaceView
            sessionId="ses_sync_1"
            initialTurns={[makeTurn("running", 1000)]}
          />
        </QueryClientProvider>,
      );

      // Simulate rapid 60Hz streaming ticks with fresh object references & updatedAtMs
      for (let i = 1; i <= 10; i += 1) {
        act(() => {
          vi.advanceTimersByTime(60);
        });
        rerender(
          <QueryClientProvider client={qc}>
            <ChatWorkspaceView
              sessionId="ses_sync_1"
              initialTurns={[makeTurn("running", 1000 + i * 60)]}
            />
          </QueryClientProvider>,
        );
      }

      // 600ms total elapsed -> 500ms debounce MUST have fired (NOT starved!)
      const syncCallsRunning = postToHostSpy.mock.calls.filter(
        ([msg]) => msg.type === "rayucode.ui.syncSwarmActivity",
      );
      expect(syncCallsRunning.length).toBe(1);

      // Now subagent completes (hasActiveWork: false) -> MUST sync terminal completed state!
      postToHostSpy.mockClear();
      rerender(
        <QueryClientProvider client={qc}>
          <ChatWorkspaceView
            sessionId="ses_sync_1"
            initialTurns={[makeTurn("completed", 5000)]}
          />
        </QueryClientProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(550);
      });
      const syncCallsDone = postToHostSpy.mock.calls.filter(
        ([msg]) => msg.type === "rayucode.ui.syncSwarmActivity",
      );
      expect(syncCallsDone.length).toBe(1);
      const payload = syncCallsDone[0]?.[0] as {
        turnActivity?: { hasActiveWork?: boolean };
      };
      expect(payload.turnActivity?.hasActiveWork).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
