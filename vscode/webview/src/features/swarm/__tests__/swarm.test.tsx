import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  SWARM_LAUNCH_PRESETS,
  SwarmLaunchpad,
  SwarmView,
  toSharedSwarmState,
} from "@/features/swarm";
import * as rpcClient from "@/lib/rpc-client";
import {
  __dispatchHostMessageForTest,
  createQueryClient,
  handleMockHostMessage,
  useAppStore,
} from "@/lib";

function renderWithQuery(ui: React.ReactElement, client = createQueryClient()) {
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
    ),
  };
}

describe("Swarm Mission Control (Wave 3D, Spec 04)", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1280,
    });
    useAppStore.setState({
      surface: "editorPanel",
      route: "swarm",
      activeRoute: "swarm",
    });
    vi.restoreAllMocks();
  });

  it("renders shared Desktop-style SwarmLaunchpad with 3 curated presets, goal input, and spawns preset squad via onSpawnWorker", async () => {
    const onSpawnWorker = vi.fn().mockResolvedValue({ ok: true });

    renderWithQuery(
      <SwarmLaunchpad
        existingAgentNames={[]}
        onSpawnWorker={onSpawnWorker}
      />,
    );

    expect(SWARM_LAUNCH_PRESETS.length).toBe(3);
    expect(screen.getByTestId("swarm-preset-build-verify")).toBeTruthy();
    expect(screen.getByTestId("swarm-preset-fix-review")).toBeTruthy();
    expect(screen.getByTestId("swarm-preset-single")).toBeTruthy();

    fireEvent.click(screen.getByTestId("swarm-preset-fix-review"));

    const goalTextarea = screen.getByTestId(
      "swarm-launchpad-goal",
    ) as HTMLTextAreaElement;
    fireEvent.change(goalTextarea, {
      target: { value: "Fix race condition in ShardStore lookup retry loop" },
    });

    fireEvent.click(screen.getByTestId("launch-swarm-btn"));

    await waitFor(() => {
      expect(onSpawnWorker).toHaveBeenCalledTimes(2);
    });
    expect(onSpawnWorker).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        name: "fixer-1",
        role: "Worker",
        worktree: "new git worktree",
      }),
    );
    expect(onSpawnWorker).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        name: "reviewer-1",
        role: "Reviewer",
      }),
    );
  });

  it("renders active SwarmTelemetryStrip with agent counts, worktrees, plan version, and cost/KV warm telemetry", async () => {
    renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getByTestId("swarm-telemetry-strip")).toBeTruthy();
    });

    expect(screen.getByTestId("telemetry-total-agents").textContent).toContain(
      "2 agents",
    );
    expect(
      screen.getByTestId("telemetry-worktree-count").textContent,
    ).toContain("1 worktrees");
    expect(screen.getByTestId("telemetry-plan-label").textContent).toContain(
      "Plan v3",
    );
    expect(screen.getByTestId("telemetry-cost-kv").textContent).toContain(
      "93% KV warm",
    );
  });

  it("supports agent selection in AgentRoster, clickable owned file badge, and DM steering via swarm.dm RPC", async () => {
    const callRpcSpy = vi.spyOn(rpcClient, "callRpc");
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");

    renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getByTestId("virtual-swarm-canvas")).toBeTruthy();
    });

    // Inspector & DM bar auto-hide on initial Virtual Floor render
    expect(screen.queryByTestId("agent-inspector")).toBeNull();
    expect(screen.queryByTestId("agent-dm-input")).toBeNull();

    fireEvent.click(screen.getByTestId("select-agent-coordinator"));
    expect(screen.getByTestId("inspector-agent-label").textContent).toBe(
      "coordinator",
    );

    fireEvent.click(screen.getByTestId("select-agent-ui-shell"));
    expect(screen.getByTestId("inspector-agent-label").textContent).toBe(
      "ui-shell",
    );

    fireEvent.click(screen.getByTestId("owned-file-AppShell.tsx"));
    expect(postToHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.editor.openFile",
        path: "vscode/webview/src/features/shell/components/AppShell.tsx",
      }),
    );

    const dmInput = screen.getByTestId("agent-dm-input");
    fireEvent.change(dmInput, {
      target: { value: "Prioritize CompactTopBar accessibility attributes" },
    });
    fireEvent.click(screen.getByTestId("agent-dm-submit"));

    await waitFor(() => {
      expect(callRpcSpy).toHaveBeenCalledWith(
        "swarm.dm",
        expect.objectContaining({
          agentId: "ses_worker_shell",
          message: "Prioritize CompactTopBar accessibility attributes",
        }),
      );
    });

    await waitFor(() => {
      expect(
        screen.getAllByText("Prioritize CompactTopBar accessibility attributes")
          .length,
      ).toBeGreaterThanOrEqual(1);
    });
  });

  it("approves and rejects pending plan proposals in CoordinationLedger via swarm.planDecide RPC", async () => {
    const callRpcSpy = vi.spyOn(rpcClient, "callRpc");

    renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getByTestId("telemetry-pending-proposals-btn")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("telemetry-pending-proposals-btn"));
    expect(screen.getByTestId("coordination-ledger")).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByTestId("ledger-plan-proposals")).toBeTruthy();
    });

    const approveBtn = screen.getByTestId("approve-proposal-prop_wave3_ledger");
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(callRpcSpy).toHaveBeenCalledWith(
        "swarm.planDecide",
        expect.objectContaining({
          proposalId: "prop_wave3_ledger",
          decision: "approve",
        }),
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("proposal-status-prop_wave3_ledger").textContent,
      ).toBe("approved");
    });
  });

  it("triggers Open in New VS Code Window for worktrees and renders Expand to Full Editor Panel in Compact Sidebar", async () => {
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");

    renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getByTestId("virtual-talk-drawer-toggle")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("virtual-talk-drawer-toggle"));
    expect(screen.getByTestId("coordination-ledger")).toBeTruthy();

    const worktreesTab = screen.getByTestId("ledger-tab-worktrees");
    fireEvent.mouseDown(worktreesTab);
    fireEvent.click(worktreesTab);

    await waitFor(() => {
      expect(screen.getByTestId("open-worktree-window-wt_main")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("open-worktree-window-wt_main"));

    expect(postToHostSpy).toHaveBeenCalledWith({
      type: "rayucode.editor.openWorktreeWindow",
      path: "/workspace/rayucode-v2",
    });

    useAppStore.setState({ surface: "sidebar" });
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 360,
    });

    renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getAllByTestId("swarm-expand-editor-btn").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByTestId("swarm-expand-editor-btn")[0]);
    expect(postToHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.ui.openSwarmTab",
        preserveFocus: false,
      }),
    );
  });

  it("shows visible errors on { ok: false } and rejected Swarm RPC mutations without publishing success, mutating cache, or clearing DM input", async () => {
    const origCallRpc = rpcClient.callRpc;
    const rpcSpy = vi.spyOn(rpcClient, "callRpc");
    const toastErrorSpy = vi.spyOn(toast, "error");
    const toastSuccessSpy = vi.spyOn(toast, "success");

    rpcSpy.mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "swarm.dm") {
        return { ok: false, message: "Worker steering mailbox rejected DM" };
      }
      if (method === "swarm.planDecide") {
        return { ok: false, message: "Plan proposal decision failed" };
      }
      if (method === "swarm.kill") {
        return { ok: false, message: "Worker cannot be stopped right now" };
      }
      if (method === "swarm.worktreeOpen") {
        return { ok: false, message: "Worktree directory not found on disk" };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    try {
      renderWithQuery(<SwarmView />);

      await waitFor(() => {
        expect(screen.getByTestId("virtual-swarm-canvas")).toBeTruthy();
      });

      // 1. Failed DM shows alert + toast.error, does not show ack, and retains DM input text
      fireEvent.click(screen.getByTestId("select-agent-ui-shell"));
      const dmInput = screen.getByTestId("agent-dm-input") as HTMLInputElement;
      fireEvent.change(dmInput, {
        target: { value: "Hold off on merging until tests pass" },
      });
      fireEvent.click(screen.getByTestId("agent-dm-submit"));

      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(
          "Worker steering mailbox rejected DM",
        );
        expect(screen.getByTestId("agent-dm-error").textContent).toContain(
          "Worker steering mailbox rejected DM",
        );
      });
      expect(screen.queryByTestId("agent-dm-ack")).toBeNull();
      expect(dmInput.value).toBe("Hold off on merging until tests pass");
      expect(toastSuccessSpy).not.toHaveBeenCalled();

      // 2. Failed planDecide leaves proposal in pending state
      toastErrorSpy.mockClear();
      fireEvent.click(screen.getByTestId("telemetry-pending-proposals-btn"));
      await waitFor(() => {
        expect(screen.getByTestId("ledger-plan-proposals")).toBeTruthy();
      });
      fireEvent.click(
        screen.getByTestId("approve-proposal-prop_wave3_ledger"),
      );
      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(
          "Plan proposal decision failed",
        );
      });
      expect(
        screen.getByTestId("proposal-status-prop_wave3_ledger").textContent,
      ).toBe("pending");

      // 3. Failed worktreeOpen surfaces toast.error
      toastErrorSpy.mockClear();
      const worktreesTab = screen.getByTestId("ledger-tab-worktrees");
      fireEvent.mouseDown(worktreesTab);
      fireEvent.click(worktreesTab);
      await waitFor(() => {
        expect(screen.getByTestId("open-worktree-window-wt_main")).toBeTruthy();
      });
      fireEvent.click(screen.getByTestId("open-worktree-window-wt_main"));
      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(
          "Worktree directory not found on disk",
        );
      });
    } finally {
      rpcSpy.mockRestore();
      toastErrorSpy.mockRestore();
      toastSuccessSpy.mockRestore();
    }
  });

  it("gates unsupported swarm mutation controls in VS Code webview host mode", async () => {
    const prevAcquire = window.acquireVsCodeApi;
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => {
        handleMockHostMessage(msg as never, __dispatchHostMessageForTest);
      },
      getState: () => undefined,
      setState: () => {},
    });

    try {
      renderWithQuery(<SwarmView />);

      await waitFor(() => {
        expect(screen.getByTestId("swarm-header")).toBeTruthy();
      });

      expect(
        (screen.getByTestId("swarm-toggle-spawn-btn") as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      expect(
        (screen.getByTestId("swarm-pause-all-btn") as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      // Redundant swarm-stop-btn was removed (Kill All is the single truthful stop control)
      expect(screen.queryByTestId("swarm-stop-btn")).toBeNull();
      // Click an agent on the Virtual Floor to open its slide-over inspector drawer
      fireEvent.click(screen.getByTestId("select-agent-ui-shell"));
      expect(
        (screen.getByTestId("agent-dm-submit") as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(screen.queryByTestId("inspector-kill-btn")).toBeNull();
    } finally {
      window.acquireVsCodeApi = prevAcquire;
    }
  });

  it("unlocks live swarm controls in VS Code webview host mode when engine advertises swarm_mutations_v1", async () => {
    const prevAcquire = window.acquireVsCodeApi;
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => {
        handleMockHostMessage(msg as never, __dispatchHostMessageForTest);
      },
      getState: () => undefined,
      setState: () => {},
    });
    useAppStore.setState({
      capabilities: ["swarm_control", "swarm_mutations_v1"],
    });

    try {
      renderWithQuery(<SwarmView />);

      await waitFor(() => {
        expect(screen.getByTestId("swarm-header")).toBeTruthy();
      });

      expect(
        (screen.getByTestId("swarm-toggle-spawn-btn") as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      expect(
        (screen.getByTestId("swarm-pause-all-btn") as HTMLButtonElement)
          .disabled,
      ).toBe(false);
      // Click an agent & Talk drawer to inspect unlocked controls
      fireEvent.click(screen.getByTestId("select-agent-ui-shell"));
      fireEvent.click(screen.getByTestId("virtual-talk-drawer-toggle"));
      expect(
        (screen.getByTestId("agent-dm-submit") as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(screen.getByTestId("inspector-kill-btn")).toBeTruthy();
      expect(screen.getByTestId("ledger-broadcast-form")).toBeTruthy();
    } finally {
      useAppStore.setState({ capabilities: [] });
      window.acquireVsCodeApi = prevAcquire;
    }
  });

  it("opens New Swarm Launchpad from switcher, starts a fresh multi-worker preset without reusing old swarmId, and waits until all workers spawn before closing launchpad", async () => {
    const callRpcSpy = vi.spyOn(rpcClient, "callRpc");

    renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getByTestId("swarm-switcher-trigger")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("swarm-switcher-trigger"));
    fireEvent.click(screen.getByTestId("open-launchpad-menu-item"));

    await waitFor(() => {
      expect(screen.getByTestId("swarm-launchpad")).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId("swarm-launchpad-goal"), {
      target: { value: "Implement shared swarm view with parallel verifier" },
    });
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));

    await waitFor(() => {
      const spawnCalls = callRpcSpy.mock.calls.filter(
        ([method]) => method === "swarm.spawn",
      );
      expect(spawnCalls).toHaveLength(2);
      // Worker 1 starts a fresh swarm (swarmId omitted, NOT the previous swarm's ID)
      expect(spawnCalls[0]?.[1]).toEqual(
        expect.objectContaining({
          swarmId: undefined,
          label: "builder-1",
          useWorktree: true,
        }),
      );
      expect(spawnCalls[1]?.[1]).toEqual(
        expect.objectContaining({
          label: "verifier-1",
          useWorktree: false,
        }),
      );
    });

    // Transitions cleanly back to active swarm view once all preset workers finish
    await waitFor(() => {
      expect(screen.queryByTestId("swarm-launchpad")).toBeNull();
      expect(screen.getByTestId("swarm-header")).toBeTruthy();
    });
  });

  it("syncs Auto-open toggle via host workbenchSync, opens Chat from swarmTab via host message, hydrates turnActivity subagents, and skips peekSession for in-process subagents", async () => {
    const postToHostSpy = vi.spyOn(rpcClient, "postToHost");
    const callRpcSpy = vi.spyOn(rpcClient, "callRpc");
    useAppStore.setState({ surface: "swarmTab", autoOpenSwarmTab: true });

    const firstRender = renderWithQuery(<SwarmView />);

    await waitFor(() => {
      expect(screen.getByTestId("swarm-auto-open-toggle")).toBeTruthy();
    });

    // Toggling Auto-open: Off posts rayucode.ui.setWorkbench so sidebar Chat receives it
    fireEvent.click(screen.getByTestId("swarm-auto-open-toggle"));
    expect(postToHostSpy).toHaveBeenCalledWith({
      type: "rayucode.ui.setWorkbench",
      autoOpenSwarmTab: false,
    });

    // Receiving workbenchSync from another webview updates autoOpenSwarmTab reactively
    useAppStore.getState().applyHostMessage({
      type: "rayucode.ui.workbenchSync",
      workbench: {
        openLocation: "secondarySidebar",
        contextActionsAutoSubmit: false,
        showEditorTitleIcon: true,
        autoOpenSwarmTab: true,
      },
    });
    expect(useAppStore.getState().autoOpenSwarmTab).toBe(true);

    // Clicking an agent then Chat inside swarmTab posts rayucode.ui.openEditorPanel (not a local no-op)
    fireEvent.click(screen.getByTestId("select-agent-ui-shell"));
    postToHostSpy.mockClear();
    fireEvent.click(screen.getByTestId("inspector-open-chat-btn"));
    expect(postToHostSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.ui.openEditorPanel",
        route: "workspace",
        beside: false,
      }),
    );

    // Hydrate standalone in-process subagent via swarmFocus.turnActivity when swarm.status returns null
    callRpcSpy.mockImplementation((async (method: string) => {
      if (method === "swarm.status") return { swarm: null };
      if (method === "swarm.list") return { swarms: [] };
      if (method === "settings.models.get") return { routes: [] };
      return { entries: [], todos: [] };
    }) as typeof rpcClient.callRpc);

    useAppStore.setState({
      activeSwarm: null,
      swarmFocus: {
        sessionId: "ses_sub_vs",
        focusAgentId: "sub_review_vs",
        turnActivity: {
          rootSessionId: "ses_sub_vs",
          agents: [
            {
              id: "ses_sub_vs",
              sessionId: "ses_sub_vs",
              name: "coordinator",
              kind: "coordinator",
              role: "coordinator",
              status: "running",
              todoItems: [],
              todoCompleted: 0,
              todoTotal: 0,
              filesTouched: [],
            },
            {
              id: "sub_review_vs",
              sessionId: "sub_review_vs",
              name: "diff-reviewer",
              kind: "review",
              role: "reviewer",
              parentSessionId: "ses_sub_vs",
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
          updatedAtMs: Date.now(),
        },
      },
    });

    firstRender.unmount();
    callRpcSpy.mockClear();
    renderWithQuery(<SwarmView />, createQueryClient());

    const subNode = await screen.findByTestId("select-agent-sub_review_vs");
    expect(subNode).toBeTruthy();
    // Explicitly focused subagent chip from chat auto-opens its slide-over inspector
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeTruthy();
    // Must not spam swarm.peekSession for ephemeral in-process subagents
    const peekCalls = callRpcSpy.mock.calls.filter(
      ([method, params]) =>
        method === "swarm.peekSession" &&
        (params as { sessionId?: string })?.sessionId === "sub_review_vs",
    );
    expect(peekCalls).toHaveLength(0);
  });

  it("pauses swarm.peekSession while floating inspector is closed, fires on click, and re-opens on repeated focusAgentId", async () => {
    const callRpcSpy = vi.spyOn(rpcClient, "callRpc");
    useAppStore.setState({
      surface: "swarmTab",
      activeSwarm: null,
      swarmFocus: null,
    });

    renderWithQuery(<SwarmView />, createQueryClient());

    await screen.findByTestId("virtual-swarm-canvas");
    expect(screen.queryByTestId("virtual-inspector-drawer")).toBeNull();
    // Inspector is hidden -> zero swarm.peekSession background polling!
    expect(
      callRpcSpy.mock.calls.filter(([method]) => method === "swarm.peekSession"),
    ).toHaveLength(0);

    // Click worker -> drawer opens and swarm.peekSession fires immediately
    fireEvent.click(screen.getByTestId("select-agent-ui-shell"));
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeTruthy();
    await waitFor(() => {
      expect(
        callRpcSpy.mock.calls.filter(([method]) => method === "swarm.peekSession"),
      ).toHaveLength(1);
    });

    // Close drawer via close button
    fireEvent.click(screen.getByTestId("inspector-close-btn"));
    expect(screen.queryByTestId("virtual-inspector-drawer")).toBeNull();

    // Live turnActivity sync must NOT re-open the closed inspector drawer
    act(() => {
      useAppStore.getState().applyHostMessage({
        type: "rayucode.swarm.focus",
        sessionId: "ses_coord",
        turnActivity: {
          rootSessionId: "ses_coord",
          agents: [],
          messages: [],
          planItems: [],
          hasActiveWork: true,
          updatedAtMs: Date.now(),
        },
      });
    });
    expect(screen.queryByTestId("virtual-inspector-drawer")).toBeNull();

    // Explicit focusAgentId for the SAME worker re-opens the drawer (via focusSeq bump) without flashing a skeleton
    const loadedSwarmId = useAppStore.getState().activeSwarm?.swarmId;
    act(() => {
      useAppStore.getState().applyHostMessage({
        type: "rayucode.swarm.focus",
        ...(loadedSwarmId ? { swarmId: loadedSwarmId } : {}),
        sessionId: "ses_coord",
        focusAgentId: "ui-shell",
      });
    });
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeTruthy();
  });

  it("matches selectedAgentId by sessionId in toSharedSwarmState and strips stale live/wait telemetry on completed agents", () => {
    const shared = toSharedSwarmState(
      {
        swarmId: "swm_sel_match",
        label: "Selection Parity",
        planVersion: 1,
        isLive: true,
        agents: [
          {
            agentId: "fox",
            sessionId: "session_fox_1234_abcd",
            label: "fox",
            role: "worker",
            depth: 1,
            status: "ready",
            liveStatus: "Stale running tool",
            outputTps: 62,
            stalledSecs: 90,
            pendingAttention: "Stale permission",
            waitReason: "Stale wait",
            latestCompletionReport: "Implemented fix cleanly",
          },
        ],
        board: [],
        planItems: [],
        pendingProposals: [],
        worktrees: [],
        conflicts: [],
      },
      {
        selectedAgentId: "session_fox_1234_abcd",
        selectedAgentTodos: [],
        selectedAgentEntries: [
          {
            role: "tool",
            name: "bash",
            input: { command: "npm test" },
            content: "PASS",
          },
          {
            role: "assistant",
            content: "All 12 unit tests passed cleanly.",
          },
        ],
      },
    );

    const fox = shared.agents[0]!;
    expect(fox.state).toBe("completed");
    expect(fox.commands).toHaveLength(1);
    expect(fox.commands[0]?.command).toBe("npm test");
    expect(fox.outputTail).toBe("All 12 unit tests passed cleanly.");
    expect(fox.livePhase).toBeUndefined();
    expect(fox.outputTps).toBeUndefined();
    expect(fox.stalledSecs).toBeUndefined();
    expect(fox.pendingAttention).toBeUndefined();
    expect(fox.waitReason).toBeUndefined();
  });
});
