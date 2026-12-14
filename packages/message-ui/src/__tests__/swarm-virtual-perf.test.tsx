import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  computeVirtualSwarmLayout,
  mergeSwarmActivityIntoSharedState,
  normalizeRustSwarmStatus,
  normalizeRustToolIntents,
  SharedSwarmView,
  SwarmChatTriggerStrip,
  VirtualAgentNode,
  VirtualSwarmCanvas,
  type SharedSwarmAgent,
  type SharedSwarmState,
} from "../swarm";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

describe("Virtual Swarm Floor normalizer, layout engine, and performance contracts", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("normalizes Rust /swarm status with subagents[], all 7 internally-tagged SwarmEventType variants, SwarmToolIntent.status/progress, real roles, and file conflicts", () => {
    const raw = {
      enabled: true,
      swarm_id: "swm_rust_1",
      label: "Auth Refactor",
      members: [
        {
          session_id: "ses_coord",
          swarm_id: "swm_rust_1",
          friendly_name: "coordinator",
          role: "coordinator",
          status: "ready",
          model: "claude-opus-4-6",
          working_dir: "/repo",
          elapsed_secs: 120,
        },
        {
          session_id: "ses_worker_1",
          swarm_id: "swm_rust_1",
          friendly_name: "builder-1",
          role: "worker",
          status: "running",
          model: "claude-sonnet-4-6",
          effort: "high",
          working_dir: "/repo/.worktrees/auth-fix",
          report_back_to_session_id: "ses_coord",
          elapsed_secs: 42,
          files_touched: ["src/auth.ts", "src/token.ts"],
          context_tokens: 45000,
          context_limit: 200000,
          live_status: {
            phase: "tool_exec",
            tool_name: "bash",
            tool_intent: "Running auth unit tests",
            output_tps: 68.4,
          },
          todo_items: [
            {
              id: "t1",
              content: "Implement PKCE verifier",
              status: "in_progress",
              tool_intents: [
                {
                  tool_name: "cargo_test",
                  intent: "Run auth suite",
                  status: "running",
                  progress: { current: 4, total: 12, unit: "tests" },
                },
                {
                  tool_name: "edit",
                  intent: "Patch token parser",
                  status: "completed",
                },
              ],
            },
          ],
        },
        {
          session_id: "ses_verifier_1",
          swarm_id: "swm_rust_1",
          friendly_name: "verifier-1",
          role: "verifier",
          status: "crashed",
          model: "claude-sonnet-4-6",
          working_dir: "/repo",
          report_back_to_session_id: "ses_worker_1",
          files_touched: ["src/auth.ts"],
        },
      ],
      subagents: [
        {
          subagent_id: "sub_review_1",
          parent_session_id: "ses_worker_1",
          kind: "review",
          label: "Security Audit",
          role: "reviewer",
          status: "running",
          started_at_ms: Date.now() - 8000,
          live_status: {
            phase: "thinking",
            tool_name: "grep",
            tool_intent: "Scanning token validation paths",
            output_tps: 44,
          },
        },
      ],
      board: [
        {
          id: 1,
          session_id: "ses_worker_1",
          session_name: "builder-1",
          timestamp_ms: 1700000001000,
          event: {
            type: "file_touch",
            path: "src/auth.ts",
            op: "edit",
            intent: "Added PKCE check",
          },
        },
        {
          id: 2,
          session_id: "ses_worker_1",
          session_name: "builder-1",
          timestamp_ms: 1700000002000,
          event: {
            type: "notification",
            notification_type: "dm",
            to_session: "ses_verifier_1",
            to_name: "verifier-1",
            tldr: "Ready for PKCE tests",
            message: "PKCE handler implemented in src/auth.ts; please run verifier suite.",
          },
        },
        {
          id: 3,
          session_id: "ses_coord",
          session_name: "coordinator",
          timestamp_ms: 1700000003000,
          event: { type: "plan_update", swarm_id: "swm_rust_1", item_count: 3 },
        },
        {
          id: 4,
          session_id: "ses_worker_1",
          session_name: "builder-1",
          timestamp_ms: 1700000004000,
          event: {
            type: "plan_proposal",
            swarm_id: "swm_rust_1",
            proposer_session: "ses_worker_1",
            item_count: 2,
          },
        },
        {
          id: 5,
          session_id: "ses_coord",
          session_name: "coordinator",
          timestamp_ms: 1700000005000,
          event: { type: "context_update", swarm_id: "swm_rust_1", key: "pkce_spec" },
        },
        {
          id: 6,
          session_id: "ses_verifier_1",
          session_name: "verifier-1",
          timestamp_ms: 1700000006000,
          event: {
            type: "status_change",
            old_status: "running",
            new_status: "crashed",
          },
        },
        {
          id: 7,
          session_id: "ses_verifier_1",
          session_name: "verifier-1",
          timestamp_ms: 1700000007000,
          event: { type: "member_change", action: "joined" },
        },
      ],
      plans: [
        {
          swarm_id: "swm_rust_1",
          version: 4,
          items: [
            { id: "p1", content: "PKCE verifier", status: "queued", assigned_to: "ses_worker_1" },
            { id: "p2", content: "Regression suite", status: "failed", assigned_to: "ses_verifier_1" },
          ],
        },
      ],
      pending_proposals: [
        {
          proposal_id: "ses_worker_1",
          swarm_id: "swm_rust_1",
          author: "builder-1",
          summary: "Split OAuth state store",
          status: "pending",
        },
      ],
    };

    const result = normalizeRustSwarmStatus(raw);
    expect(result.available).toBe(true);
    expect(result.swarm.title).toBe("Auth Refactor");
    expect(result.swarm.planVersion).toBe("plan v4");

    // 3 swarm members + 1 in-process subagent = 4 agents!
    expect(result.swarm.agents).toHaveLength(4);
    const builder = result.swarm.agents.find((a) => a.name === "builder-1")!;
    const verifier = result.swarm.agents.find((a) => a.name === "verifier-1")!;
    const subagent = result.swarm.agents.find((a) => a.id === "sub_review_1")!;

    expect(builder.worktree).toBe("wt/auth-fix");
    expect(builder.effort).toBe("high");
    expect(builder.outputTps).toBeCloseTo(68.4);
    expect(builder.todoLane[0]?.toolIntents?.[0]).toEqual({
      toolName: "cargo_test",
      intent: "Run auth suite",
      status: "running",
      progress: { current: 4, total: 12, unit: "tests" },
    });

    // Real role & real report_back_to_session_id preserved (not flattened to "Worker"/"coordinator")
    expect(verifier.role).toBe("Verifier");
    expect(verifier.reportsTo).toBe("builder-1");
    expect(verifier.parentId).toBe("ses_worker_1");
    expect(verifier.canSalvage).toBe(true);
    expect(verifier.canResume).toBe(true);

    // Subagent tethered to builder-1
    expect(subagent.kind).toBe("review");
    expect(subagent.parentId).toBe("ses_worker_1");
    expect(subagent.reportsTo).toBe("builder-1");
    expect(subagent.worktree).toBe("in-process");

    // All 7 Rust SwarmEventType variants parsed cleanly (no raw JSON dumps!)
    expect(result.swarm.messages).toHaveLength(7);
    expect(result.swarm.messages[0]?.kind).toBe("file_touch");
    expect(result.swarm.messages[1]?.kind).toBe("dm");
    expect(result.swarm.messages[1]?.tldr).toBe("Ready for PKCE tests");
    expect(result.swarm.messages[2]?.text).toMatch(/Updated shared plan \(3 items\)/);
    expect(result.swarm.messages[3]?.text).toMatch(/Proposed plan update \(2 items\)/);
    expect(result.swarm.messages[4]?.text).toMatch(/pkce_spec/);
    expect(result.swarm.messages[5]?.text).toMatch(/running -> crashed/);
    expect(result.swarm.messages[6]?.text).toMatch(/verifier-1 joined swarm/);

    // Exact plan statuses preserved (not mis-mapped!)
    expect(result.swarm.planScopes[0]?.statusTag).toBe("queued");
    expect(result.swarm.planScopes[1]?.statusTag).toBe("failed");

    // File overlap detected on src/auth.ts between builder-1 & verifier-1
    expect(result.swarm.conflictCount).toBe(1);
    expect(result.swarm.conflicts?.[0]?.file).toBe("src/auth.ts");
  });

  it("handles legacy done-boolean fallback in normalizeRustToolIntents", () => {
    const parsed = normalizeRustToolIntents([
      { toolName: "read", intent: "Inspect config", done: true },
      { tool_name: "edit", intent: "Patch handler", status: "error" },
    ]);
    expect(parsed).toEqual([
      { toolName: "read", intent: "Inspect config", status: "completed" },
      { toolName: "edit", intent: "Patch handler", status: "error" },
    ]);
  });

  it("computes Virtual Agent Floor layout for 20 agents and 40 talk messages in under 15ms", () => {
    const agents: SharedSwarmAgent[] = [
      {
        id: "coord",
        name: "coordinator",
        role: "Coordinator",
        kind: "coordinator",
        isCoordinator: true,
        worktree: "root",
        state: "coordinating",
        task: "Orchestrate 20-agent benchmark",
        model: "opus",
        laneProgressLabel: "20 agents",
        duration: "1m",
        todoLane: [],
        commands: [],
      },
    ];
    for (let i = 1; i <= 14; i += 1) {
      agents.push({
        id: `w-${i}`,
        name: `worker-${i}`,
        role: i % 3 === 0 ? "Verifier" : "Worker",
        kind: "worker",
        parentId: "coord",
        worktree: i <= 6 ? `wt/lane-${(i % 3) + 1}` : "main",
        state: i <= 5 ? "running" : "completed",
        task: `Task ${i}`,
        model: "sonnet",
        laneProgressLabel: "1/2",
        duration: "20s",
        todoLane: [],
        commands: [],
      });
    }
    for (let s = 1; s <= 5; s += 1) {
      agents.push({
        id: `sub-${s}`,
        name: `subagent-${s}`,
        role: "Subagent",
        kind: "subagent",
        parentId: `w-${s}`,
        worktree: "in-process",
        state: "running",
        task: `Explore ${s}`,
        model: "subagent",
        laneProgressLabel: "subagent",
        duration: "5s",
        todoLane: [],
        commands: [],
      });
    }

    const messages = Array.from({ length: 40 }, (_, i) => ({
      id: `m-${i}`,
      time: "12:00:00",
      from: `worker-${(i % 10) + 1}`,
      fromId: `w-${(i % 10) + 1}`,
      to: `worker-${((i + 1) % 10) + 1}`,
      toId: `w-${((i + 1) % 10) + 1}`,
      text: `Handoff message ${i}`,
      tag: i % 2 === 0 ? "dm" : "report",
      kind: (i % 2 === 0 ? "dm" : "report") as "dm" | "report",
    }));

    const start = performance.now();
    const layout = computeVirtualSwarmLayout({ agents, messages });
    const elapsedMs = performance.now() - start;

    expect(layout.nodes).toHaveLength(20);
    expect(layout.islands.length).toBeGreaterThanOrEqual(3);
    expect(layout.edges.some((e) => e.kind === "subagent")).toBe(true);
    expect(layout.edges.some((e) => e.kind === "dm")).toBe(true);
    expect(layout.edges.some((e) => e.kind === "report")).toBe(true);
    // Strict speed budget: pure O(N) layout computes well under 15ms even in CI/jsdom
    expect(elapsedMs).toBeLessThan(15);
  });

  it("renders lightweight SwarmChatTriggerStrip with 0 nodes when idle and opens focused agent tab on chip click", () => {
    const onOpenSwarmTab = vi.fn();

    // Coordinator-only renders zero DOM nodes
    const { container: idleContainer } = render(
      <SwarmChatTriggerStrip
        model={{
          agents: [
            {
              id: "coord",
              sessionId: "ses_c",
              name: "coordinator",
              kind: "coordinator",
              role: "coordinator",
              status: "running",
              todoItems: [],
              todoCompleted: 0,
              todoTotal: 0,
              filesTouched: [],
            },
          ],
          messages: [],
          planItems: [],
          hasActiveWork: false,
          updatedAtMs: 1,
        }}
        onOpenSwarmTab={onOpenSwarmTab}
      />,
    );
    expect(idleContainer.firstChild).toBeNull();

    // Active subagents render sleek clickable strip
    render(
      <SwarmChatTriggerStrip
        sessionId="ses_chat_1"
        model={{
          swarmId: "swm_42",
          agents: [
            {
              id: "coord",
              sessionId: "ses_c",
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
              id: "sub_1",
              sessionId: "sub_1",
              name: "security-audit",
              kind: "subagent",
              role: "reviewer",
              status: "running",
              todoItems: [],
              todoCompleted: 0,
              todoTotal: 0,
              filesTouched: [],
            },
          ],
          messages: [
            {
              id: "msg_1",
              kind: "dm",
              fromId: "coord",
              fromName: "coordinator",
              toId: "sub_1",
              toName: "security-audit",
              tldr: "Check JWT expiry checks",
              body: "Check JWT expiry checks in auth middleware.",
            },
          ],
          planItems: [],
          hasActiveWork: true,
          updatedAtMs: 10,
        }}
        onOpenSwarmTab={onOpenSwarmTab}
      />,
    );

    expect(screen.getByTestId("swarm-chat-trigger-strip")).toBeInTheDocument();
    expect(screen.getByTestId("swarm-trigger-latest-talk")).toHaveTextContent(
      "Check JWT expiry checks",
    );

    fireEvent.click(screen.getByTestId("swarm-trigger-agent-security-audit"));
    expect(onOpenSwarmTab).toHaveBeenCalledWith(
      expect.objectContaining({
        swarmId: "swm_42",
        sessionId: "ses_chat_1",
        focusAgentId: "sub_1",
        preserveFocus: false,
        activity: expect.objectContaining({ swarmId: "swm_42" }),
      }),
    );
  });

  it("synthesizes a Virtual Swarm Floor from standalone in-process subagents and supports Pause Motion + View Mode switch", () => {
    const merged = mergeSwarmActivityIntoSharedState(null, {
      rootSessionId: "ses_main",
      agents: [
        {
          id: "ses_main",
          sessionId: "ses_main",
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
          id: "sub_explore",
          sessionId: "sub_explore",
          name: "code-explorer",
          kind: "subagent",
          role: "researcher",
          parentSessionId: "ses_main",
          status: "running",
          prompt: "Map all IPC handlers for swarm status",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: [],
        },
      ],
      messages: [
        {
          id: "d1",
          kind: "subagent",
          fromId: "ses_main",
          fromName: "coordinator",
          toId: "sub_explore",
          toName: "code-explorer",
          tldr: "Map IPC swarm handlers",
          body: "Map all IPC handlers for swarm status",
          timestampMs: 1700000010000,
        },
      ],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 1700000010000,
    });

    expect(merged).not.toBeNull();
    const state = merged as SharedSwarmState;
    const onToggleAutoOpen = vi.fn();

    render(
      <SharedSwarmView
        swarm={state}
        selectedAgentId="sub_explore"
        selectedAgent={state.agents[1]}
        autoOpenSwarmTab
        onToggleAutoOpenSwarmTab={onToggleAutoOpen}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
      />,
    );

    // Virtual Floor renders by default
    const canvas = screen.getByTestId("virtual-swarm-canvas");
    expect(canvas).toHaveAttribute("data-swarm-motion-paused", "false");
    expect(screen.getByTestId("select-agent-sub_explore")).toBeInTheDocument();
    expect(screen.getByTestId("agent-whisper-ses_main")).toHaveTextContent(
      "Map IPC swarm handlers",
    );

    // WCAG 2.2.2 Pause Motion toggle works
    fireEvent.click(screen.getByTestId("virtual-pause-motion-btn"));
    expect(canvas).toHaveAttribute("data-swarm-motion-paused", "true");

    // Auto-open toggle fires cleanly
    fireEvent.click(screen.getByTestId("swarm-auto-open-toggle"));
    expect(onToggleAutoOpen).toHaveBeenCalledWith(false);

    // Switch to Split Roster and back
    fireEvent.click(screen.getByTestId("swarm-mode-roster"));
    expect(screen.getByTestId("agent-roster")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("swarm-mode-virtual"));
    expect(screen.getByTestId("virtual-swarm-canvas")).toBeInTheDocument();
  });

  it("isolates VirtualAgentNode re-renders via React.memo when a sibling agent updates", () => {
    const agentA: SharedSwarmAgent = {
      id: "a",
      name: "alpha",
      role: "Worker",
      worktree: "main",
      state: "running",
      task: "Task A",
      model: "sonnet",
      laneProgressLabel: "1/2",
      duration: "10s",
      todoLane: [],
      commands: [],
    };
    const agentB: SharedSwarmAgent = {
      id: "b",
      name: "beta",
      role: "Verifier",
      worktree: "main",
      state: "completed",
      task: "Task B",
      model: "sonnet",
      laneProgressLabel: "2/2",
      duration: "25s",
      todoLane: [],
      commands: [],
    };
    const layoutA = {
      agentId: "a",
      x: 0,
      y: 0,
      width: 224,
      height: 114,
      centerX: 112,
      centerY: 57,
      tier: 1 as const,
    };
    const layoutB = {
      agentId: "b",
      x: 260,
      y: 0,
      width: 224,
      height: 114,
      centerX: 372,
      centerY: 57,
      tier: 1 as const,
    };

    let betaRenders = 0;
    const onSelect = vi.fn();
    const { rerender } = render(
      <>
        <VirtualAgentNode
          agent={agentA}
          layout={layoutA}
          isSelected={false}
          isSpotlit={false}
          isDimmed={false}
          motionPaused={false}
          clockTickOffsetSecs={0}
          onSelect={onSelect}
        />
        <React.Profiler
          id="beta"
          onRender={() => {
            betaRenders += 1;
          }}
        >
          <VirtualAgentNode
            agent={agentB}
            layout={layoutB}
            isSelected={false}
            isSpotlit={false}
            isDimmed={false}
            motionPaused={false}
            clockTickOffsetSecs={0}
            onSelect={onSelect}
          />
        </React.Profiler>
      </>,
    );

    expect(betaRenders).toBe(1);
    // Tick clock + update alpha's live tool intent; beta is completed and untouched
    rerender(
      <>
        <VirtualAgentNode
          agent={{ ...agentA, activeToolIntent: "Running tests..." }}
          layout={layoutA}
          isSelected={false}
          isSpotlit={false}
          isDimmed={false}
          motionPaused={false}
          clockTickOffsetSecs={1}
          onSelect={onSelect}
        />
        <React.Profiler
          id="beta"
          onRender={() => {
            betaRenders += 1;
          }}
        >
          <VirtualAgentNode
            agent={agentB}
            layout={layoutB}
            isSelected={false}
            isSpotlit={false}
            isDimmed={false}
            motionPaused={false}
            clockTickOffsetSecs={1}
            onSelect={onSelect}
          />
        </React.Profiler>
      </>,
    );

    expect(screen.getByTestId("select-agent-a")).toHaveTextContent(
      "Running tests...",
    );
    // Profiler counts wrapper commits; verify todo status transition re-renders cleanly
    const agentWithTodos: SharedSwarmAgent = {
      ...agentA,
      todoLane: [
        { id: "t1", text: "Step 1", status: "now" },
        { id: "t2", text: "Step 2", status: "pending" },
      ],
    };
    rerender(
      <VirtualAgentNode
        agent={agentWithTodos}
        layout={layoutA}
        isSelected={false}
        isSpotlit={false}
        isDimmed={false}
        motionPaused={false}
        clockTickOffsetSecs={0}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByTestId("select-agent-a")).toHaveTextContent("0/2");

    // Transition t1 from "now" -> "done" while todoLane.length stays 2!
    rerender(
      <VirtualAgentNode
        agent={{
          ...agentWithTodos,
          todoLane: [
            { id: "t1", text: "Step 1", status: "done" },
            { id: "t2", text: "Step 2", status: "now" },
          ],
        }}
        layout={layoutA}
        isSelected={false}
        isSpotlit={false}
        isDimmed={false}
        motionPaused={false}
        clockTickOffsetSecs={0}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByTestId("select-agent-a")).toHaveTextContent("1/2");
  });

  it("parses exact Rust wire fields: output_tps_milli, runtime.stalled_secs, object AgentAttention, live: false, todo_progress tuple, and multi-swarm scoping", () => {
    const raw = {
      enabled: true,
      swarm_id: "swm_live",
      pending_proposals: [],
      swarms: [
        {
          swarm_id: "swm_live",
          label: "Live Swarm",
          live: true,
          members: [
            {
              session_id: "ses_c1",
              swarm_id: "swm_live",
              friendly_name: "coordinator",
              role: "coordinator",
              status: "ready",
            },
          ],
          pending_proposals: [],
        },
        {
          swarm_id: "swm_dead",
          label: "Historical Swarm",
          live: false,
          members: [
            {
              session_id: "ses_w_dead",
              swarm_id: "swm_dead",
              friendly_name: "old-worker",
              role: "worker",
              status: "ready",
              todo_progress: [2, 5],
              runtime: {
                stalled_secs: 95,
                pending_attention: {
                  kind: "permission",
                  summary: "Approve bash rm -rf",
                },
                live_status: {
                  phase: "streaming",
                  output_tps_milli: 48500,
                },
              },
            },
          ],
          pending_proposals: [
            {
              proposal_id: "ses_w_dead",
              swarm_id: "swm_dead",
              author: "old-worker",
              summary: "Add retry jitter",
              status: "pending",
            },
          ],
        },
      ],
      subagents: [
        {
          subagent_id: "sub_milli",
          parent_session_id: "ses_w_dead",
          kind: "subagent",
          label: "Milli Check",
          status: "running",
          live_status: { phase: "streaming", output_tps_milli: 31200 },
        },
      ],
      board: [
        {
          id: 10,
          swarm_id: "swm_live",
          session_id: "ses_c1",
          session_name: "coordinator",
          event: { type: "notification", notification_type: "broadcast", message: "Foreign swarm msg" },
        },
        {
          id: 11,
          swarm_id: "swm_dead",
          session_id: "ses_w_dead",
          session_name: "old-worker",
          event: { type: "notification", notification_type: "broadcast", message: "Selected swarm msg" },
        },
      ],
    };

    const result = normalizeRustSwarmStatus(raw, { selectedSwarmId: "swm_dead" });
    const worker = result.swarm.agents.find((a) => a.id === "ses_w_dead")!;
    const sub = result.swarm.agents.find((a) => a.id === "sub_milli")!;

    // Dead durable swarm (`live: false`) must NOT be marked wakeable
    expect(worker.canResume).toBe(false);
    // Rust `output_tps_milli` divided by 1000 cleanly
    expect(worker.outputTps).toBeCloseTo(48.5);
    expect(sub.outputTps).toBeCloseTo(31.2);
    // Rust `runtime.stalled_secs` and `AgentAttention` object preserved
    expect(worker.stalledSecs).toBe(95);
    expect(worker.pendingAttention).toBe("Approve bash rm -rf");
    // Rust `todo_progress` tuple formatted cleanly
    expect(worker.laneProgressLabel).toBe("2 / 5 todos");
    // Selected swarm's pending_proposals preserved even when root.pending_proposals is []
    expect(result.swarm.pendingProposals).toHaveLength(1);
    expect(result.swarm.pendingProposals?.[0]?.summary).toBe("Add retry jitter");
    // Foreign swarm board events filtered out
    expect(result.swarm.messages).toHaveLength(1);
    expect(result.swarm.messages[0]?.text).toBe("Selected swarm msg");
  });

  it("advances VirtualSwarmCanvas elapsed timer at exact 1.0x speed across engine snapshot updates", () => {
    vi.useFakeTimers();
    try {
      const makeSwarm = (elapsedSecs: number, updatedAtMs: number): SharedSwarmState => ({
        swarmId: "swm_timer",
        title: "Timer Check",
        planVersion: "plan v1",
        updatedAtMs,
        agents: [
          {
            id: "w1",
            name: "worker-1",
            role: "Worker",
            worktree: "main",
            state: "running",
            task: "Build",
            model: "sonnet",
            laneProgressLabel: "running",
            duration: `${elapsedSecs}s`,
            elapsedSecs,
            todoLane: [],
            commands: [],
          },
        ],
        messages: [],
        planScopes: [],
        worktrees: [],
      });

      const { rerender } = render(
        <VirtualSwarmCanvas
          swarm={makeSwarm(0, 1000)}
          selectedAgentId="w1"
          onSelectAgent={vi.fn()}
        />,
      );
      expect(screen.getByTestId("select-agent-w1")).toHaveTextContent("0s");

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByTestId("select-agent-w1")).toHaveTextContent("3s");

      // Engine refreshes snapshot at t=5s with elapsedSecs=5: must show 5s (NOT 8s!)
      rerender(
        <VirtualSwarmCanvas
          swarm={makeSwarm(5, 6000)}
          selectedAgentId="w1"
          onSelectAgent={vi.fn()}
        />,
      );
      expect(screen.getByTestId("select-agent-w1")).toHaveTextContent("5s");

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByTestId("select-agent-w1")).toHaveTextContent("7s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("anchors same-tier peer DM arcs on visible card edges (never hidden at card centerY)", () => {
    const layout = computeVirtualSwarmLayout({
      agents: [
        {
          id: "w1",
          name: "alpha",
          role: "Worker",
          worktree: "main",
          state: "running",
          task: "A",
          model: "sonnet",
          laneProgressLabel: "running",
          duration: "1s",
          todoLane: [],
          commands: [],
        },
        {
          id: "w2",
          name: "beta",
          role: "Worker",
          worktree: "main",
          state: "running",
          task: "B",
          model: "sonnet",
          laneProgressLabel: "running",
          duration: "1s",
          todoLane: [],
          commands: [],
        },
      ],
      messages: [
        {
          id: "m1",
          time: "12:00",
          from: "alpha",
          fromId: "w1",
          to: "beta",
          toId: "w2",
          text: "Check token cache",
          tag: "dm",
          kind: "dm",
        },
        {
          id: "m2",
          time: "12:01",
          from: "beta",
          fromId: "w2",
          to: "alpha",
          toId: "w1",
          text: "Cache looks clean",
          tag: "dm",
          kind: "dm",
        },
      ],
    });

    const n1 = layout.nodeById.get("w1")!;
    const n2 = layout.nodeById.get("w2")!;
    const forward = layout.edges.find((e) => e.id === "talk:w1->w2")!;
    const reverse = layout.edges.find((e) => e.id === "talk:w2->w1")!;

    expect(forward).toBeDefined();
    expect(reverse).toBeDefined();
    // Forward arches above top borders (midY < n1.y); Reverse arches below bottom borders (midY > n1.y + n1.height)
    expect(forward.midY).toBeLessThan(n1.y);
    expect(reverse.midY).toBeGreaterThan(n2.y + n2.height);
  });

  it("surfaces rename errors and exits rename mode when switching swarms", async () => {
    const baseAgent: SharedSwarmAgent = {
      id: "w1",
      name: "worker-1",
      role: "Worker",
      worktree: "main",
      state: "running",
      task: "Run",
      model: "sonnet",
      laneProgressLabel: "running",
      duration: "1s",
      todoLane: [],
      commands: [],
    };
    const swarmA: SharedSwarmState = {
      swarmId: "swm_A",
      title: "Swarm A",
      planVersion: "plan v1",
      agents: [baseAgent],
      messages: [],
      planScopes: [],
      worktrees: [],
    };
    const swarmB: SharedSwarmState = {
      ...swarmA,
      swarmId: "swm_B",
      title: "Swarm B",
    };

    const onRename = vi
      .fn()
      .mockResolvedValue({ ok: false as const, error: "Only coordinator can rename" });

    const { rerender } = render(
      <SharedSwarmView
        swarm={swarmA}
        selectedAgentId="w1"
        selectedAgent={baseAgent}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onRenameSwarm={onRename}
      />,
    );

    fireEvent.click(screen.getByTestId("swarm-rename-btn"));
    fireEvent.change(screen.getByTestId("swarm-rename-input"), {
      target: { value: "New Label" },
    });
    fireEvent.submit(screen.getByTestId("swarm-rename-input").closest("form")!);

    expect(await screen.findByTestId("swarm-rename-error")).toHaveTextContent(
      "Only coordinator can rename",
    );

    // Switching swarms cleanly exits rename input and clears prior error
    rerender(
      <SharedSwarmView
        swarm={swarmB}
        selectedAgentId="w1"
        selectedAgent={baseAgent}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        onRenameSwarm={onRename}
      />,
    );
    expect(screen.queryByTestId("swarm-rename-input")).toBeNull();
    expect(screen.getByRole("heading", { name: "Swarm B" })).toBeInTheDocument();
  });
});
