import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __dispatchHostMessageForTest,
  createHarnessStreamTracker,
  createQueryClient,
  mapHarnessFrameToLiveEvents,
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
      activeSwarmRawUpdatedAtMs: 0,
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
    expect(screen.getByTestId("swarm-team-words").textContent).toBe("2 agents, all working");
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
    expect(screen.getByTestId("swarm-team-words").textContent).toBe("1 agent, working");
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
    expect(screen.getByTestId("swarm-team-words").textContent).toBe("2 agents, all done");
    expect(postToHostSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "rayucode.ui.openSwarmTab" }),
    );
  });

  it("hands agents that could not be started to the swarm page when the chat closes", () => {
    const turns = mapHistoryMessagesToTurns(SESSION_ID, [
      { role: "user", content: "Build the search" },
      {
        role: "tool",
        toolName: "swarm",
        toolInput: { action: "spawn", label: "Search", prompt: "Build it" },
        content: "Error: Failed to spawn agent: no folder /x",
      },
      { role: "assistant", content: "That did not work." },
    ]).map((turn) => ({ ...turn, answerBullets: [] }));
    const { unmount } = renderWorkspace(turns);
    expect(screen.getByTestId("swarm-team-words").textContent).toBe("1 agent, not started");
    unmount();
    const { swarmFocus } = useAppStore.getState();
    expect(swarmFocus?.sessionId).toBe(SESSION_ID);
    expect(swarmFocus?.turnActivity?.agents).toContainEqual(
      expect.objectContaining({ name: "Search", status: "failed" }),
    );
  });

  it("evicts per-session swarm caches past 6 sessions", () => {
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

  it("keeps the time when a message was sent, also when its tool answers later", () => {
    const tracker = createHarnessStreamTracker();
    const now = vi.spyOn(Date, "now");
    const frame = (ev: string, id: string, atMs: number, output?: string) => {
      now.mockReturnValue(atMs);
      return mapHarnessFrameToLiveEvents(
        {
          ev,
          session_id: "session_owl_2000_0001",
          call_id: id,
          name: "swarm",
          input: { action: "spawn", label: id, prompt: `Build ${id}` },
          ...(output ? { output } : {}),
        },
        tracker,
      );
    };
    frame("tool_exec", "one", 1_000);
    frame("tool_exec", "two", 1_010);
    const events = frame("tool_done", "one", 5_000, "Spawned new agent: session_fox_2000_beef");
    const live = events.find((event) => event.type === "swarm-activity");
    expect(
      live?.type === "swarm-activity" && live.activity.messages.map((message) => message.timestampMs),
    ).toEqual([1_000, 1_010]);
  });

  it("finalizes VS Code turn swarmActivity on turn_done, syncs sub-500ms completions after auto-open, and clears stale sessionSwarmSnapshot on host rayucode.swarm.snapshot", () => {
    // 1. Harness adapter finalizes swarmActivity on turn_done + resolves Rust spawn session ID
    const tracker = createHarnessStreamTracker();
    mapHarnessFrameToLiveEvents(
      { ev: "turn_start", session_id: "session_owl_2000_0001" },
      tracker,
    );
    mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        session_id: "session_owl_2000_0001",
        call_id: "call_vs_spawn",
        name: "swarm",
        input: { action: "spawn", label: "Verify build", prompt: "Run tests" },
        output: "Spawned new agent: session_otter_2000_cafe\nLane lane_1: ready",
      },
      tracker,
    );
    const doneEvents = mapHarnessFrameToLiveEvents(
      { ev: "turn_done", session_id: "session_owl_2000_0001" },
      tracker,
    );
    const finalEv = doneEvents.find((e) => e.type === "swarm-activity");
    expect(finalEv?.type).toBe("swarm-activity");
    if (finalEv?.type === "swarm-activity") {
      expect(finalEv.activity.hasActiveWork).toBe(false);
      expect(
        finalEv.activity.agents.find((a) => a.kind === "worker")?.sessionId,
      ).toBe("session_otter_2000_cafe");
      expect(
        finalEv.activity.agents.every((a) => a.status === "completed"),
      ).toBe(true);
    }

    // 2. Host rayucode.swarm.snapshot updates existing stale sessionSwarmSnapshotBySession
    useAppStore.setState({
      surface: "sidebar",
      activeSessionId: "session_owl_2000_0001",
      sessionSwarmSnapshotBySession: {
        session_owl_2000_0001: {
          swarmId: "swm_fast",
          agents: [
            {
              id: "session_otter_2000_cafe",
              sessionId: "session_otter_2000_cafe",
              name: "otter",
              kind: "worker",
              role: "worker",
              status: "running",
              todoItems: [],
              todoCompleted: 0,
              todoTotal: 0,
              filesTouched: [],
            },
          ],
          messages: [],
          planItems: [],
          hasActiveWork: true,
          updatedAtMs: 1000,
        },
      },
    });
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: {
        swarmId: "swm_fast",
        label: "Fast",
        planVersion: 1,
        agents: [
          {
            agentId: "otter",
            sessionId: "session_otter_2000_cafe",
            label: "otter",
            role: "agent",
            depth: 1,
            status: "completed",
          },
        ],
        board: [],
        planItems: [],
        pendingProposals: [],
        worktrees: [],
        conflicts: [],
      },
      rawSnapshot: {
        swarm_id: "swm_fast",
        members: [
          {
            session_id: "session_owl_2000_0001",
            friendly_name: "owl",
            role: "coordinator",
            status: "ready",
          },
          {
            session_id: "session_otter_2000_cafe",
            friendly_name: "otter",
            role: "agent",
            status: "completed",
          },
        ],
      },
    });
    const refreshedSnap =
      useAppStore.getState().sessionSwarmSnapshotBySession.session_owl_2000_0001;
    expect(refreshedSnap?.hasActiveWork).toBe(false);

    // 3. Fast sub-500ms completion after autoOpenSwarmTab MUST still sync terminal completed state
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    vi.useFakeTimers();
    try {
      useAppStore.setState({
        autoOpenSwarmTab: true,
        dismissedSwarmRunKey: null,
        sessionSwarmSnapshotBySession: {},
        activeSwarmRaw: null,
      });
      const baseTurn = mapHistoryMessagesToTurns("ses_fast_sub", [
        { role: "user", content: "Quick check" },
        { role: "assistant", content: "Done." },
      ])[0]!;
      const makeFastTurn = (status: "running" | "completed"): ChatTurnView => ({
        ...baseTurn,
        answerBullets: [],
        groups: baseTurn.groups,
        isLive: status === "running",
        swarmActivity: {
          rootSessionId: "ses_fast_sub",
          agents: [
            {
              id: "ses_fast_sub",
              sessionId: "ses_fast_sub",
              name: "Main Agent",
              kind: "coordinator",
              role: "coordinator",
              status,
              todoItems: [],
              todoCompleted: 0,
              todoTotal: 0,
              filesTouched: [],
            },
            {
              id: "sub_fast_1",
              sessionId: "sub_fast_1",
              name: "quick-audit",
              kind: "subagent",
              role: "explore",
              parentSessionId: "ses_fast_sub",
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
          updatedAtMs: status === "running" ? 1000 : 1200,
        },
      });
      const qc = createQueryClient();
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <ChatWorkspaceView
            sessionId="ses_fast_sub"
            initialTurns={[makeFastTurn("running")]}
          />
        </QueryClientProvider>,
      );

      // Only 200ms elapses (< 500ms debounce) before subagent completes!
      act(() => {
        vi.advanceTimersByTime(200);
      });
      rerender(
        <QueryClientProvider client={qc}>
          <ChatWorkspaceView
            sessionId="ses_fast_sub"
            initialTurns={[makeFastTurn("completed")]}
          />
        </QueryClientProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(550);
      });

      const syncCalls = postToHostSpy.mock.calls.filter(
        ([msg]) => msg.type === "rayucode.ui.syncSwarmActivity",
      );
      expect(syncCalls.length).toBeGreaterThanOrEqual(1);
      const lastSync = syncCalls[syncCalls.length - 1]?.[0] as {
        turnActivity?: { hasActiveWork?: boolean };
      };
      expect(lastSync.turnActivity?.hasActiveWork).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles VS Code error/user_cancel outcomes, preserves foreign sessions on partial swarm push while clearing all on swarm null, and flushes terminal completion immediately", () => {
    // 1. error -> failed, user_cancel turn_stopped -> stopped, functions.swarm prefix detected
    const errTracker = createHarnessStreamTracker();
    mapHarnessFrameToLiveEvents(
      { ev: "turn_start", session_id: "ses_vs_err" },
      errTracker,
    );
    const startEvs = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_start",
        session_id: "ses_vs_err",
        call_id: "c_vs_fn",
        name: "functions.swarm",
        input: { action: "spawn", label: "Builder", prompt: "Build" },
      },
      errTracker,
    );
    expect(startEvs.some((e) => e.type === "swarm-activity")).toBe(true);
    const errEvs = mapHarnessFrameToLiveEvents(
      { ev: "error", session_id: "ses_vs_err", message: "Connection dropped" },
      errTracker,
    );
    const errActivity = errEvs.find((e) => e.type === "swarm-activity");
    expect(errActivity?.type).toBe("swarm-activity");
    if (errActivity?.type === "swarm-activity") {
      expect(errActivity.activity.hasActiveWork).toBe(false);
      expect(
        errActivity.activity.agents.some((a) => a.status === "failed"),
      ).toBe(true);
    }
    expect(errTracker.swarmToolCalls).toHaveLength(0);

    const cancelTracker = createHarnessStreamTracker();
    mapHarnessFrameToLiveEvents(
      { ev: "turn_start", session_id: "ses_vs_cancel" },
      cancelTracker,
    );
    mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        session_id: "ses_vs_cancel",
        call_id: "c_vs_cancel",
        name: "swarm",
        input: { action: "spawn", label: "Audit", prompt: "Audit" },
        output: "Spawned new agent: session_fox_555_cafe",
      },
      cancelTracker,
    );
    const cancelEvs = mapHarnessFrameToLiveEvents(
      {
        ev: "turn_stopped",
        session_id: "ses_vs_cancel",
        reason: "user_cancel",
      },
      cancelTracker,
    );
    const cancelActivity = cancelEvs.find((e) => e.type === "swarm-activity");
    expect(cancelActivity?.type).toBe("swarm-activity");
    if (cancelActivity?.type === "swarm-activity") {
      expect(cancelActivity.activity.hasActiveWork).toBe(false);
      expect(
        cancelActivity.activity.agents.find((a) => a.kind === "worker")?.status,
      ).toBe("stopped");
    }

    // 2. app-store partial single-swarm push does NOT wipe foreign session snapshots,
    // while swarm: null clears ALL cached sessions and advances activeSwarmRawUpdatedAtMs
    const sessionASnap = {
      swarmId: "swm_a",
      rootSessionId: "ses_a",
      agents: [
        {
          id: "sub_a",
          sessionId: "sub_a",
          name: "A-Worker",
          kind: "subagent" as const,
          role: "explore",
          status: "running" as const,
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: [],
        },
      ],
      messages: [],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 1000,
    };
    useAppStore.setState({
      surface: "sidebar",
      activeSessionId: "ses_a",
      activeSwarmRawUpdatedAtMs: 0,
      sessionSwarmSnapshotBySession: { ses_a: sessionASnap },
    });
    // Partial push for foreign Session B must leave ses_a untouched
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: {
        swarmId: "swm_b",
        label: "Swarm B",
        planVersion: 1,
        agents: [],
        board: [],
        planItems: [],
        pendingProposals: [],
        worktrees: [],
        conflicts: [],
      },
      rawSnapshot: {
        swarm_id: "swm_b",
        members: [
          {
            session_id: "ses_b",
            friendly_name: "owl",
            role: "coordinator",
            status: "running",
          },
        ],
      },
    });
    expect(useAppStore.getState().sessionSwarmSnapshotBySession.ses_a).toEqual(
      sessionASnap,
    );
    expect(useAppStore.getState().activeSwarmRawUpdatedAtMs).toBeGreaterThan(0);

    // Swarm ended (swarm: null) clears ALL cached per-session snapshots
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: null,
      rawSnapshot: null,
    });
    expect(useAppStore.getState().sessionSwarmSnapshotBySession).toEqual({});

    // 3. Terminal transition flushes rayucode.ui.syncSwarmActivity IMMEDIATELY (0ms, no 500ms delay)
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    vi.useFakeTimers();
    try {
      const baseTurn = mapHistoryMessagesToTurns("ses_immediate_sync", [
        { role: "user", content: "Run fast" },
        { role: "assistant", content: "Done." },
      ])[0]!;
      const makeTurn = (status: "running" | "completed"): ChatTurnView => ({
        ...baseTurn,
        answerBullets: [],
        groups: baseTurn.groups,
        isLive: status === "running",
        swarmActivity: {
          rootSessionId: "ses_immediate_sync",
          agents: [
            {
              id: "sub_imm_1",
              sessionId: "sub_imm_1",
              name: "FastCheck",
              kind: "subagent",
              role: "explore",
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
          updatedAtMs: status === "running" ? 1000 : 1200,
        },
      });
      const qc = createQueryClient();
      const { rerender, unmount } = render(
        <QueryClientProvider client={qc}>
          <ChatWorkspaceView
            sessionId="ses_immediate_sync"
            initialTurns={[makeTurn("running")]}
          />
        </QueryClientProvider>,
      );
      postToHostSpy.mockClear();
      rerender(
        <QueryClientProvider client={qc}>
          <ChatWorkspaceView
            sessionId="ses_immediate_sync"
            initialTurns={[makeTurn("completed")]}
          />
        </QueryClientProvider>,
      );
      // Unmount IMMEDIATELY (0ms elapsed!) — terminal sync must already have fired!
      unmount();
      const syncCalls = postToHostSpy.mock.calls.filter(
        ([msg]) => msg.type === "rayucode.ui.syncSwarmActivity",
      );
      expect(syncCalls).toHaveLength(1);
      expect(
        (syncCalls[0]?.[0] as { turnActivity?: { hasActiveWork?: boolean } })
          .turnActivity?.hasActiveWork,
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
