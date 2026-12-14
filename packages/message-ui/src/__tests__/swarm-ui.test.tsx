import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  computeSharedSwarmTelemetry,
  deriveChatSwarmState,
  getDefaultWorkerName,
  INHERIT_MODEL_VALUE,
  parseReadFileEntry,
  resolveSwarmControlTarget,
  SharedChatSwarmDock,
  SharedSwarmView,
  SWARM_TEAM_PRESETS,
  validateSpawnWorkerInput,
  type SharedSwarmState,
} from "../swarm";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function createFixtureSwarm(): SharedSwarmState {
  return {
    swarmId: "swm_shared_1",
    title: "Shared Swarm Mission",
    planVersion: "plan v3",
    credits: "1.42 cr",
    kvCachePct: 94,
    conflictCount: 0,
    agents: [
      {
        id: "coordinator",
        name: "coordinator",
        role: "Coordinator",
        worktree: "root",
        state: "coordinating",
        task: "Coordinate worker-1 and verifier-1",
        model: "Claude Opus",
        laneProgressLabel: "2 scopes",
        duration: "2m 10s",
        isCoordinator: true,
        todoLane: [
          { id: "c1", text: "Approve VersionedPlan v3", status: "done" },
          { id: "c2", text: "Await worker completion", status: "now" },
        ],
        commands: [],
        note: "Holding VersionedPlan v3 lock.",
      },
      {
        id: "worker-1",
        name: "worker-1",
        role: "Worker",
        worktree: "wt/shared-swarm",
        worktreePath: "/workspace/.worktrees/shared-swarm",
        state: "running",
        task: "Extract SharedSwarmView into @rayu-dev/rayucode-message-ui/swarm",
        model: "Claude Sonnet",
        laneProgressLabel: "1 / 2 todos",
        duration: "45s",
        reportsTo: "coordinator",
        sessionId: "ses_worker_1",
        readFiles: ["packages/message-ui/src/swarm/index.ts:10-40"],
        todoLane: [
          { id: "w1", text: "Define canonical SharedSwarmState", status: "done" },
          { id: "w2", text: "Wire Desktop & VS Code adapters", status: "now" },
        ],
        commands: [
          {
            id: "cmd_1",
            kind: "command",
            command: "vitest run src/__tests__/swarm-ui.test.tsx",
            displayCommand: "vitest run src/__tests__/swarm-ui.test.tsx",
            output: "1 passed",
            exitCode: 0,
            statusLabel: "Success",
            isMono: true,
          },
        ],
      },
    ],
    messages: [
      {
        id: "m1",
        time: "10:15:00",
        from: "worker-1",
        to: "coordinator",
        text: "Shared swarm primitives built cleanly.",
        tag: "auto-output",
        isOk: true,
      },
    ],
    planScopes: [
      {
        id: "s1",
        scopeLabel: "Scope 1",
        ownerRoute: "worker-1 · wt/shared-swarm",
        description: "Unify Desktop and VS Code Swarm Mission Control UI.",
        statusTag: "running",
        isOk: true,
      },
    ],
    pendingProposals: [
      {
        id: "prop_1",
        summary: "Unify swarm launchpad presets across Desktop and VS Code",
        proposedBy: "worker-1",
        status: "pending",
        rationale: "Eliminates preset drift between hosts.",
      },
    ],
    worktrees: [
      {
        id: "wt_1",
        label: "wt-1",
        branch: "wt/shared-swarm",
        owner: "worker-1",
        file: "packages/message-ui/src/swarm/index.ts",
        additions: 120,
        deletions: 4,
        path: "/workspace/.worktrees/shared-swarm",
      },
    ],
  };
}

describe("@rayu-dev/rayucode-message-ui/swarm", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the Desktop-style idle launchpad, validates input, and propagates swarmId across multi-worker preset spawns", async () => {
    const onSpawnWorker = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_created_99" })
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_created_99" });

    render(
      <SharedSwarmView
        swarm={{
          swarmId: "idle",
          title: "No active swarm",
          planVersion: "plan v1",
          agents: [],
          messages: [],
          planScopes: [],
          worktrees: [],
        }}
        selectedAgentId=""
        selectedAgent={undefined}
        onSelectAgent={vi.fn()}
        onSpawnWorker={onSpawnWorker}
      />,
    );

    expect(SWARM_TEAM_PRESETS).toHaveLength(3);
    expect(screen.getByRole("heading", { name: "Run parallel agents" })).toBeInTheDocument();

    // Validation when goal is empty
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 4 characters/i);
    expect(onSpawnWorker).not.toHaveBeenCalled();

    // Pick Fix + Review preset and submit goal
    fireEvent.click(screen.getByTestId("swarm-preset-fix-review"));
    fireEvent.change(screen.getByTestId("swarm-launchpad-goal"), {
      target: { value: "Fix retry dedup race and audit edge cases" },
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
        model: INHERIT_MODEL_VALUE,
        worktree: "new git worktree",
      }),
    );
    expect(onSpawnWorker).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        name: "reviewer-1",
        role: "Reviewer",
        swarmId: "swm_created_99",
      }),
    );
  });

  it("renders active telemetry, roster, inspector trace, read-file pills, DM steering, plan approvals, and worktrees", async () => {
    const fixture = createFixtureSwarm();
    const onSelectAgent = vi.fn();
    const onOpenReadFile = vi.fn();
    const onSendDm = vi.fn().mockResolvedValue({ ok: true as const });
    const onDecidePlan = vi.fn().mockResolvedValue({ ok: true as const });
    const onOpenWorktreeWindow = vi.fn();
    const onInspectWorktreeDiff = vi.fn();

    render(
      <SharedSwarmView
        swarm={fixture}
        selectedAgentId="worker-1"
        selectedAgent={fixture.agents[1]}
        onSelectAgent={onSelectAgent}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onToggleAgentState={vi.fn().mockResolvedValue({ ok: true })}
        onTogglePauseAll={vi.fn().mockResolvedValue({ ok: true })}
        onSendDm={onSendDm}
        onBroadcastPlan={vi.fn().mockResolvedValue({ ok: true })}
        onDecidePlan={onDecidePlan}
        onOpenReadFile={onOpenReadFile}
        onInspectWorktreeDiff={onInspectWorktreeDiff}
        onOpenWorktreeWindow={onOpenWorktreeWindow}
      />,
    );

    const strip = screen.getByTestId("swarm-telemetry-strip");
    expect(strip).toHaveTextContent("2 agents");
    expect(strip).toHaveTextContent("1 worktrees");
    expect(strip).toHaveTextContent("Shared Plan v3");
    expect(strip).toHaveTextContent("1.42 cr");
    expect(strip).toHaveTextContent("94% KV warm");

    // Full-screen Virtual Floor auto-hides Inspector & DM bar until an agent is clicked
    expect(screen.queryByTestId("agent-inspector")).toBeNull();
    expect(screen.queryByTestId("agent-dm-input")).toBeNull();
    expect(screen.queryByTestId("coordination-ledger")).toBeNull();

    // Clicking an agent node opens the slide-over progress + DM drawer
    fireEvent.click(screen.getByTestId("select-agent-worker-1"));
    expect(onSelectAgent).toHaveBeenCalledWith("worker-1");
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeInTheDocument();

    // Read-file pill parses line number and fires host callback
    fireEvent.click(screen.getByTestId("owned-file-index.ts"));
    expect(onOpenReadFile).toHaveBeenCalledWith(
      "packages/message-ui/src/swarm/index.ts",
      10,
      "packages/message-ui/src/swarm/index.ts:10-40",
    );

    // Send steering DM
    const dmInput = screen.getByTestId("agent-dm-input") as HTMLInputElement;
    fireEvent.change(dmInput, { target: { value: "Verify compact sidebar mode" } });
    fireEvent.click(screen.getByTestId("agent-dm-submit"));
    await waitFor(() => {
      expect(onSendDm).toHaveBeenCalledWith("worker-1", "Verify compact sidebar mode");
    });
    expect(dmInput.value).toBe("");

    // Closing the inspector drawer returns to full-screen Virtual Floor
    fireEvent.click(screen.getByTestId("inspector-close-btn"));
    expect(screen.queryByTestId("agent-inspector")).toBeNull();

    // Jump to pending plan proposal & approve (auto-opens collapsible ledger drawer)
    fireEvent.click(screen.getByTestId("telemetry-pending-proposals-btn"));
    expect(screen.getByTestId("ledger-plan-proposals")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("approve-proposal-prop_1"));
    await waitFor(() => {
      expect(onDecidePlan).toHaveBeenCalledWith("prop_1", "approve");
    });

    // Switch to Worktrees tab and trigger both diff inspect and open window
    fireEvent.click(screen.getByTestId("ledger-tab-worktrees"));
    fireEvent.click(screen.getByRole("button", { name: /Inspect diff/i }));
    expect(onInspectWorktreeDiff).toHaveBeenCalledWith(fixture.worktrees[0]);
    fireEvent.click(screen.getByTestId("open-worktree-window-wt_1"));
    expect(onOpenWorktreeWindow).toHaveBeenCalledWith(fixture.worktrees[0]);

    // Closing the Talk/Ledger drawer folds it back down cleanly
    fireEvent.click(screen.getByTestId("virtual-talk-drawer-close"));
    expect(screen.queryByTestId("coordination-ledger")).toBeNull();
  });

  it("supports compact sidebar tab mode and capability gating", () => {
    const fixture = createFixtureSwarm();
    const onSelectAgent = vi.fn();

    render(
      <SharedSwarmView
        swarm={fixture}
        selectedAgentId="worker-1"
        selectedAgent={fixture.agents[1]}
        compact
        capabilities={{
          canSpawn: false,
          canPauseAll: false,
          canStopAgent: false,
          canDm: false,
          canBroadcast: false,
          canDecidePlan: false,
        }}
        onSelectAgent={onSelectAgent}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onToggleAgentState={vi.fn().mockResolvedValue({ ok: true })}
        onTogglePauseAll={vi.fn().mockResolvedValue({ ok: true })}
        onStopSwarm={vi.fn().mockResolvedValue({ ok: true })}
        onSendDm={vi.fn().mockResolvedValue({ ok: true })}
        onBroadcastPlan={vi.fn().mockResolvedValue({ ok: true })}
      />,
    );

    expect(screen.getByTestId("swarm-toggle-spawn-btn")).toBeDisabled();
    expect(screen.getByTestId("swarm-pause-all-btn")).toBeDisabled();
    expect(screen.getByTestId("swarm-stop-btn")).toBeDisabled();

    // Selecting an agent in compact mode switches to inspector tab
    fireEvent.click(screen.getByTestId("select-agent-worker-1"));
    expect(onSelectAgent).toHaveBeenCalledWith("worker-1");
    expect(screen.getByTestId("inspector-back-to-roster")).toBeInTheDocument();
    expect(screen.queryByTestId("inspector-kill-btn")).toBeNull();
    expect(screen.getByTestId("agent-dm-submit")).toBeDisabled();

    // Board tab hides broadcast form when canBroadcast=false
    fireEvent.click(screen.getByTestId("compact-swarm-tab-board"));
    expect(screen.queryByTestId("ledger-broadcast-form")).toBeNull();
  });

  it("derives inline chat swarm state, resolves control targets, and renders SharedChatSwarmDock only when workers exist", () => {
    const makeAgentNode = (overrides: {
      id: string;
      name: string;
      kind: "coordinator" | "worker" | "subagent";
      status: "running" | "completed" | "stopped";
      sessionId?: string;
    }) => ({
      role: overrides.kind === "coordinator" ? "coordinator" : "worker",
      sessionId: overrides.sessionId ?? "",
      todoItems: [],
      todoCompleted: 0,
      todoTotal: 0,
      filesTouched: [],
      ...overrides,
    });

    const derived = deriveChatSwarmState({
      turns: [
        {
          isLive: true,
          swarmActivity: {
            swarmId: "swm_chat",
            agents: [
              makeAgentNode({
                id: "coord",
                name: "coordinator",
                kind: "coordinator",
                status: "running",
                sessionId: "ses_coord",
              }),
              makeAgentNode({
                id: "w1",
                name: "worker-1",
                kind: "worker",
                status: "running",
                sessionId: "spawn:tmp-1",
              }),
            ],
            messages: [],
            planItems: [],
            hasActiveWork: true,
            updatedAtMs: 1000,
          },
        },
      ],
      sessionSnapshot: null,
      pushMessages: [],
    });

    expect(derived.hasAnySwarmContext).toBe(true);
    expect(derived.hasActiveSwarmWork).toBe(true);
    expect(derived.liveDockSwarmModel?.agents).toHaveLength(2);
    expect(
      resolveSwarmControlTarget(derived.liveDockSwarmModel!.agents[1]!),
    ).toBe("worker-1");
    expect(
      resolveSwarmControlTarget(
        makeAgentNode({
          id: "w2",
          name: "worker-2",
          kind: "worker",
          status: "running",
          sessionId: "ses_real_123",
        }),
      ),
    ).toBe("ses_real_123");

    // Coordinator-only model renders nothing
    const { container } = render(
      <SharedChatSwarmDock
        sessionId="ses_1"
        model={{
          swarmId: "swm_only_coord",
          agents: [
            makeAgentNode({
              id: "coord",
              name: "coordinator",
              kind: "coordinator",
              status: "running",
              sessionId: "ses_coord",
            }),
          ],
          messages: [],
          planItems: [],
          hasActiveWork: false,
          updatedAtMs: 1000,
        }}
      />,
    );
    expect(container.firstChild).toBeNull();

    // Model with worker renders dock slot
    const { container: withWorker } = render(
      <SharedChatSwarmDock
        sessionId="ses_1"
        model={derived.liveDockSwarmModel}
      />,
    );
    expect(
      within(withWorker).getByText(/worker-1/i),
    ).toBeInTheDocument();
  });

  it("validates spawn input, parses read-file entries, and computes telemetry accurately", () => {
    expect(parseReadFileEntry("src/retry/stream.rs:42-118")).toEqual({
      path: "src/retry/stream.rs",
      line: 42,
    });
    expect(parseReadFileEntry("README.md")).toEqual({
      path: "README.md",
      line: 1,
    });

    const invalid = validateSpawnWorkerInput(
      {
        name: "bad name!",
        role: "Worker",
        model: INHERIT_MODEL_VALUE,
        worktree: "new git worktree",
        task: "ok",
      },
      ["worker-1"],
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.fieldErrors.name).toMatch(/letters, numbers, hyphens/i);
      expect(invalid.fieldErrors.task).toMatch(/at least 4 characters/i);
    }

    const telemetry = computeSharedSwarmTelemetry(createFixtureSwarm());
    expect(telemetry.totalAgents).toBe(2);
    expect(telemetry.runningCount).toBe(1);
    expect(telemetry.pendingProposalCount).toBe(1);
    expect(telemetry.planLabel).toBe("Shared Plan v3");

    expect(getDefaultWorkerName([])).toBe("worker-1");
    expect(getDefaultWorkerName(["coordinator", "ui-shell"])).toBe("worker-1");
    expect(getDefaultWorkerName(["worker-1", "worker-2"])).toBe("worker-3");
  });

  it("hides open-worktree button when worktreePath is unset, deduplicates readFiles, surfaces throwing DM errors, and avoids duplicate Stop wording", async () => {
    const fixture = createFixtureSwarm();
    const mainBranchWorker = {
      ...fixture.agents[1]!,
      worktree: "main",
      worktreePath: undefined,
      todoLane: [],
      readFiles: ["src/a.ts:10", "src/a.ts:10"],
    };
    const onSendDm = vi.fn().mockRejectedValue(new Error("Mailbox offline"));
    const onSelectSwarm = vi.fn();

    render(
      <SharedSwarmView
        swarm={{ ...fixture, agents: [fixture.agents[0]!, mainBranchWorker] }}
        swarms={[
          { swarmId: "swm_shared_1", title: "Shared Swarm Mission", memberCount: 2 },
          { swarmId: "swm_shared_2", title: "Secondary Mission", memberCount: 1 },
        ]}
        selectedAgentId="worker-1"
        selectedAgent={mainBranchWorker}
        openWorktreeLabel="Open Window"
        onSelectSwarm={onSelectSwarm}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onTogglePauseAll={vi.fn().mockResolvedValue({ ok: true })}
        onStopSwarm={vi.fn().mockResolvedValue({ ok: true })}
        onOpenAgentWorktree={vi.fn()}
        onSendDm={onSendDm}
      />,
    );

    // Click worker-1 on the Virtual Floor to open its detail & DM drawer
    fireEvent.click(screen.getByTestId("select-agent-worker-1"));

    // Pause All + Stop Swarm wording avoids confusing duplicate "Stop All" + "Stop Swarm"
    expect(screen.getByTestId("swarm-pause-all-btn")).toHaveTextContent("Pause All");
    expect(screen.getByTestId("swarm-stop-btn")).toHaveTextContent("Stop Swarm");

    // Worktree button must NOT render when worktreePath is undefined
    expect(screen.queryByRole("button", { name: /Open Window/i })).toBeNull();

    // Empty worker checklist shows "Active task" rather than "0 / 0"
    expect(screen.getByText("Active task")).toBeInTheDocument();

    // Duplicate readFiles entries are deduplicated to a single pill
    expect(screen.getAllByTestId("owned-file-a.ts")).toHaveLength(1);

    // Throwing DM handler surfaces error inline instead of crashing
    fireEvent.change(screen.getByTestId("agent-dm-input"), {
      target: { value: "Check retry loop" },
    });
    fireEvent.click(screen.getByTestId("agent-dm-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("agent-dm-error")).toHaveTextContent("Mailbox offline");
    });

    // Multi-swarm switcher exposes testIds and selects target swarm
    fireEvent.click(screen.getByTestId("swarm-switcher-trigger"));
    fireEvent.click(screen.getByTestId("switch-swarm-swm_shared_2"));
    expect(onSelectSwarm).toHaveBeenCalledWith("swm_shared_2");
  });

  it("defers onLaunchComplete until all preset workers succeed and surfaces worker-2 failure inline", async () => {
    const onLaunchComplete = vi.fn();
    const onSpawnWorker = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_new" })
      .mockResolvedValueOnce({ ok: false as const, error: "Verifier spawn quota exceeded" });

    render(
      <SharedSwarmView
        swarm={null}
        selectedAgentId=""
        selectedAgent={undefined}
        onSelectAgent={vi.fn()}
        onSpawnWorker={onSpawnWorker}
        onLaunchComplete={onLaunchComplete}
      />,
    );

    fireEvent.change(screen.getByTestId("swarm-launchpad-goal"), {
      target: { value: "Build shared swarm feature with verifier" },
    });
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Verifier spawn quota exceeded",
      );
    });
    expect(onLaunchComplete).not.toHaveBeenCalled();

    // Retry with both workers succeeding invokes onLaunchComplete once with launchedSwarmId
    onSpawnWorker.mockReset();
    onSpawnWorker
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_ok_2" })
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_ok_2" });

    fireEvent.click(screen.getByTestId("launch-swarm-btn"));
    await waitFor(() => {
      expect(onLaunchComplete).toHaveBeenCalledWith("swm_ok_2");
    });
    expect(onLaunchComplete).toHaveBeenCalledTimes(1);
  });

  it("treats failed/paused workers as wakeable, stopped workers as Closed, and dispatches Wake All to onResumeAll", async () => {
    const fixture = createFixtureSwarm();
    const failedWorker = {
      ...fixture.agents[1]!,
      state: "failed" as const,
    };
    const closedWorker = {
      ...fixture.agents[1]!,
      id: "worker-2",
      name: "worker-2",
      state: "stopped" as const,
    };
    const onTogglePauseAll = vi.fn().mockResolvedValue({ ok: true as const });
    const onResumeAll = vi.fn().mockResolvedValue({ ok: true as const });
    const onToggleAgentState = vi.fn().mockResolvedValue({ ok: true as const });

    const { rerender } = render(
      <SharedSwarmView
        swarm={{ ...fixture, agents: [fixture.agents[0]!, failedWorker, closedWorker] }}
        selectedAgentId="worker-1"
        selectedAgent={failedWorker}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onToggleAgentState={onToggleAgentState}
        onTogglePauseAll={onTogglePauseAll}
        onResumeAll={onResumeAll}
      />,
    );

    // Failed worker shows Wake (not red Stop) when inspected
    fireEvent.click(screen.getByTestId("select-agent-worker-1"));
    expect(screen.getByTestId("inspector-kill-btn")).toHaveTextContent("Wake");
    fireEvent.click(screen.getByTestId("inspector-kill-btn"));
    await waitFor(() => {
      expect(onToggleAgentState).toHaveBeenCalledWith("worker-1");
    });

    // Wake All dispatches to onResumeAll instead of onTogglePauseAll
    const wakeAllBtn = screen.getByTestId("swarm-pause-all-btn");
    expect(wakeAllBtn).toHaveTextContent("Wake All");
    expect(wakeAllBtn).not.toBeDisabled();
    fireEvent.click(wakeAllBtn);
    await waitFor(() => {
      expect(onResumeAll).toHaveBeenCalledTimes(1);
    });
    expect(onTogglePauseAll).not.toHaveBeenCalled();

    // Permanently stopped worker shows Closed badge (no live agent in Rust)
    rerender(
      <SharedSwarmView
        swarm={{ ...fixture, agents: [fixture.agents[0]!, failedWorker, closedWorker] }}
        selectedAgentId="worker-2"
        selectedAgent={closedWorker}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onToggleAgentState={onToggleAgentState}
        onTogglePauseAll={onTogglePauseAll}
        onResumeAll={onResumeAll}
      />,
    );
    expect(screen.getByTestId("inspector-closed-badge")).toHaveTextContent("Closed");
    expect(screen.queryByTestId("inspector-kill-btn")).toBeNull();
  });

  it("preserves Windows drive paths in parseReadFileEntry and enforces case-insensitive worker name uniqueness", () => {
    expect(parseReadFileEntry("C:\\repo\\src\\app.ts")).toEqual({
      path: "C:\\repo\\src\\app.ts",
      line: 1,
    });
    expect(parseReadFileEntry("C:\\repo\\src\\app.ts:42:10")).toEqual({
      path: "C:\\repo\\src\\app.ts",
      line: 42,
    });
    expect(parseReadFileEntry("C:/repo/src/app.ts:L12")).toEqual({
      path: "C:/repo/src/app.ts",
      line: 1,
    });
    expect(parseReadFileEntry("src/app.ts:18-24")).toEqual({
      path: "src/app.ts",
      line: 18,
    });

    expect(getDefaultWorkerName(["Worker-1", "WORKER-2"])).toBe("worker-3");
    const dupCheck = validateSpawnWorkerInput(
      {
        name: "Auth-Worker",
        role: "Worker",
        model: "claude-sonnet-4-5",
        worktree: "new git worktree",
        task: "Check case-insensitive collision",
      },
      ["auth-worker"],
    );
    expect(dupCheck.ok).toBe(false);
    if (!dupCheck.ok) {
      expect(dupCheck.fieldErrors.name).toMatch(/already exists/i);
    }
  });

  it("offers View running swarm on partial launchpad failure and explicit Stop alongside Wake for idle workers", async () => {
    const onLaunchComplete = vi.fn();
    const onSpawnWorker = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_partial_1" })
      .mockResolvedValueOnce({ ok: false as const, error: "Quota exceeded" });

    render(
      <SharedSwarmView
        swarm={null}
        selectedAgentId=""
        selectedAgent={undefined}
        onSelectAgent={vi.fn()}
        onSpawnWorker={onSpawnWorker}
        onLaunchComplete={onLaunchComplete}
      />,
    );

    fireEvent.change(screen.getByTestId("swarm-launchpad-goal"), {
      target: { value: "Verify partial launchpad recovery" },
    });
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Started 1\/2 workers before failing on @verifier-1: Quota exceeded/,
      );
    });
    fireEvent.click(screen.getByTestId("launch-view-running-swarm-btn"));
    expect(onLaunchComplete).toHaveBeenCalledWith("swm_partial_1");

    const fixture = createFixtureSwarm();
    const idleWorker = {
      ...fixture.agents[1]!,
      state: "paused" as const,
      canResume: true,
    };
    const onStopAgent = vi.fn().mockResolvedValue({ ok: true as const });
    const onToggleAgentState = vi.fn().mockResolvedValue({ ok: true as const });

    render(
      <SharedSwarmView
        swarm={{ ...fixture, agents: [fixture.agents[0]!, idleWorker] }}
        selectedAgentId="worker-1"
        selectedAgent={idleWorker}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onToggleAgentState={onToggleAgentState}
        onStopAgent={onStopAgent}
      />,
    );

    fireEvent.click(screen.getByTestId("select-agent-worker-1"));
    expect(screen.getByTestId("inspector-kill-btn")).toHaveTextContent("Wake");
    const explicitStopBtn = screen.getByTestId("inspector-stop-btn");
    expect(explicitStopBtn).toHaveTextContent("Stop");
    fireEvent.click(explicitStopBtn);
    await waitFor(() => {
      expect(onStopAgent).toHaveBeenCalledWith("worker-1");
    });
  });

  it("re-opens closed floating inspector when focusSeq advances, shifts HUD, protects Escape with open dropdown, and handles ArrowLeft from empty selection", () => {
    const fixture = createFixtureSwarm();
    const onSelectAgent = vi.fn();
    const onInspectorOpenChange = vi.fn();

    const { rerender, container } = render(
      <SharedSwarmView
        swarm={fixture}
        swarms={[
          { swarmId: "swarm_01", title: "Swarm 1", memberCount: 2 },
          { swarmId: "swarm_02", title: "Swarm 2", memberCount: 1 },
        ]}
        selectedAgentId="worker-1"
        selectedAgent={fixture.agents[1]}
        focusedAgentId="worker-1"
        focusSeq={1}
        onInspectorOpenChange={onInspectorOpenChange}
        onSelectSwarm={vi.fn()}
        onSelectAgent={onSelectAgent}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
      />,
    );

    // Inspector opens via focusedAgentId + HUD offsets out from under the drawer
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeInTheDocument();
    expect(onInspectorOpenChange).toHaveBeenLastCalledWith(true);
    const hud = container.querySelector('[data-slot="virtual-canvas-hud"]');
    expect(hud?.getAttribute("data-inspector-offset")).toBe("true");

    // Clicking the zoom percentage text inside HUD must NOT dismiss the inspector
    const zoomPct = screen.getByTestId("virtual-zoom-pct");
    fireEvent.pointerDown(zoomPct, { button: 0 });
    fireEvent.pointerUp(zoomPct);
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeInTheDocument();

    // Pressing Escape while Switch swarm dropdown is open closes ONLY the dropdown
    fireEvent.click(screen.getByTestId("swarm-switcher-trigger"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeInTheDocument();

    // Pressing Escape again dismisses the inspector drawer and notifies host
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("virtual-inspector-drawer")).not.toBeInTheDocument();
    expect(onInspectorOpenChange).toHaveBeenLastCalledWith(false);
    expect(hud?.getAttribute("data-inspector-offset")).toBe("false");

    // ArrowLeft when inspector is closed (selectedAgentId="") selects the LAST agent
    const canvas = screen.getByTestId("virtual-swarm-canvas");
    fireEvent.keyDown(canvas, { key: "ArrowLeft" });
    expect(onSelectAgent).toHaveBeenLastCalledWith(
      fixture.agents[fixture.agents.length - 1]!.id,
    );

    // Re-clicking the SAME chat subagent chip bumps focusSeq and re-opens the drawer
    rerender(
      <SharedSwarmView
        swarm={fixture}
        swarms={[
          { swarmId: "swarm_01", title: "Swarm 1", memberCount: 2 },
          { swarmId: "swarm_02", title: "Swarm 2", memberCount: 1 },
        ]}
        selectedAgentId="worker-1"
        selectedAgent={fixture.agents[1]}
        focusedAgentId="worker-1"
        focusSeq={2}
        onInspectorOpenChange={onInspectorOpenChange}
        onSelectSwarm={vi.fn()}
        onSelectAgent={onSelectAgent}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
      />,
    );
    expect(screen.getByTestId("virtual-inspector-drawer")).toBeInTheDocument();
    expect(onInspectorOpenChange).toHaveBeenLastCalledWith(true);
  });
});
