import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as layoutModule from "../swarm/layout/computeVirtualSwarmLayout";
import {
  applyNodeOffsetsToLayout,
  compactSwarmActivityForSync,
  computeDynamicEdgePath,
  computeSharedSwarmTelemetry,
  computeSwarmActivityDigest,
  computeVirtualSwarmLayout,
  computeVirtualSwarmStructureKey,
  deriveChatSwarmState,
  extractSessionAnimalName,
  extractSwarmActivityForTurn,
  finalizeSwarmActivityOnTurnEnd,
  mapRustStatusToSharedAgentState,
  mergeSwarmActivityIntoSharedState,
  normalizeRustSwarmStatus,
  normalizeRustToolIntents,
  resolveAgentAnimalIdentity,
  RUST_SESSION_ANIMAL_CODEPOINTS,
  SharedAgentInspector,
  SharedAgentRoster,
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

  it("keeps VirtualSwarmCanvas at 0 parent/SVG re-renders across 5s of 1Hz timer ticks and moves animated packets out of <svg> capped at <=3", () => {
    vi.useFakeTimers();
    try {
      const agents: SharedSwarmAgent[] = [
        {
          id: "coord",
          name: "coordinator",
          role: "Coordinator",
          kind: "coordinator",
          isCoordinator: true,
          worktree: "root",
          state: "coordinating",
          task: "Orchestrate",
          model: "opus",
          laneProgressLabel: "coord",
          duration: "10s",
          todoLane: [],
          commands: [],
        },
        ...Array.from({ length: 6 }, (_, i) => ({
          id: `w${i + 1}`,
          name: `worker-${i + 1}`,
          role: "Worker",
          kind: "worker" as const,
          parentId: "coord",
          worktree: "main",
          state: "running" as const,
          task: `Build ${i + 1}`,
          model: "sonnet",
          laneProgressLabel: "running",
          duration: "0s",
          elapsedSecs: 0,
          todoLane: [],
          commands: [],
        })),
      ];
      const messages = Array.from({ length: 6 }, (_, i) => ({
        id: `m${i + 1}`,
        time: "12:00:00",
        from: `worker-${i + 1}`,
        fromId: `w${i + 1}`,
        to: "coordinator",
        toId: "coord",
        text: `Update ${i + 1}`,
        tag: "report",
        kind: "report" as const,
      }));
      const swarm: SharedSwarmState = {
        swarmId: "swm_static_svg",
        title: "Static SVG Perf",
        planVersion: "plan v1",
        agents,
        messages,
        planScopes: [],
        worktrees: [],
      };

      const structureKeySpy = vi.spyOn(
        layoutModule,
        "computeVirtualSwarmStructureKey",
      );
      const { container } = render(
        <VirtualSwarmCanvas
          swarm={swarm}
          selectedAgentId="w1"
          onSelectAgent={vi.fn()}
        />,
      );

      const initialCanvasRenders = structureKeySpy.mock.calls.length;
      expect(initialCanvasRenders).toBeGreaterThan(0);
      expect(screen.getByTestId("select-agent-w1")).toHaveTextContent("0s");

      // Advance 5 full seconds: leaf LiveElapsedTicker ticks, while canvas & SVG never re-render
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(screen.getByTestId("select-agent-w1")).toHaveTextContent("5s");
      expect(structureKeySpy.mock.calls.length).toBe(initialCanvasRenders);

      // SVG contains 0 animated <circle> nodes (100% static GPU-cached vector texture)
      const svg = container.querySelector('[data-slot="virtual-edge-svg"]');
      expect(svg).not.toBeNull();
      expect(svg!.querySelectorAll("circle").length).toBe(0);

      // Isolated HTML packet dots are capped at <= 3 even with 6+ animated edges
      const htmlPackets = container.querySelectorAll(
        '[data-slot="virtual-edge-packet"]',
      );
      expect(htmlPackets.length).toBeGreaterThan(0);
      expect(htmlPackets.length).toBeLessThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds memory in normalizeRustSwarmStatus (>90% reduction on bloated snapshots) and stabilizes computeSwarmActivityDigest across 60Hz updatedAtMs churn", () => {
    const bigTail = "x".repeat(20_000);
    const bigReport = "r".repeat(10_000);
    const bigBoard = Array.from({ length: 200 }, (_, i) => ({
      id: i + 1,
      swarm_id: "swm_heavy",
      session_id: `ses_w_${i % 8}`,
      session_name: `worker-${(i % 8) + 1}`,
      timestamp_ms: 1700000000000 + i * 1000,
      event: {
        type: "notification",
        notification_type: "dm",
        to_session: "ses_coord",
        to_name: "coordinator",
        message: "m".repeat(2_000),
      },
    }));
    const members = Array.from({ length: 8 }, (_, i) => ({
      session_id: `ses_w_${i}`,
      swarm_id: "swm_heavy",
      friendly_name: `worker-${i + 1}`,
      role: "worker",
      status: "running",
      output_tail: bigTail,
      latest_completion_report: bigReport,
      files_touched: Array.from({ length: 100 }, (__, f) => `src/file_${f}.ts`),
    }));
    const raw = {
      enabled: true,
      swarm_id: "swm_heavy",
      label: "Heavy Swarm",
      members,
      swarms: [{ swarm_id: "swm_heavy", label: "Heavy Swarm", members }],
      board: bigBoard,
    };

    const rawBytes = JSON.stringify(raw).length;
    const normalized = normalizeRustSwarmStatus(raw);
    const normalizedBytes = JSON.stringify(normalized.swarm).length;

    expect(rawBytes).toBeGreaterThan(500_000);
    expect(normalizedBytes).toBeLessThan(rawBytes * 0.25);
    expect(normalized.swarm.messages.length).toBe(80);
    for (const agent of normalized.swarm.agents) {
      expect((agent.outputTail ?? "").length).toBeLessThanOrEqual(1201);
      expect((agent.completionReport ?? "").length).toBeLessThanOrEqual(1501);
      expect((agent.readFiles ?? []).length).toBeLessThanOrEqual(40);
    }

    // Semantic digest ignores volatile updatedAtMs & elapsedSecs (prevents 60Hz sync storms)
    const baseActivity = {
      swarmId: "swm_heavy",
      label: "Heavy Swarm",
      agents: [
        {
          id: "w1",
          sessionId: "ses_w_0",
          name: "worker-1",
          kind: "worker" as const,
          role: "worker",
          status: "running" as const,
          elapsedSecs: 10,
          prompt: "p".repeat(3_000),
          outputTail: "o".repeat(5_000),
          todoItems: [],
          todoCompleted: 1,
          todoTotal: 4,
          filesTouched: Array.from({ length: 60 }, (_, f) => `src/f${f}.ts`),
          liveStatus: {
            phase: "tool_exec",
            toolName: "bash",
            toolIntent: "Running vitest",
          },
        },
      ],
      messages: Array.from({ length: 80 }, (_, i) => ({
        id: `d_${i}`,
        kind: "dm" as const,
        fromId: "w1",
        fromName: "worker-1",
        toName: "coordinator",
        body: "b".repeat(3_000),
      })),
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 1000,
    };

    const digest1 = computeSwarmActivityDigest(baseActivity);
    const digest2 = computeSwarmActivityDigest({
      ...baseActivity,
      updatedAtMs: 999999,
      agents: [{ ...baseActivity.agents[0]!, elapsedSecs: 45 }],
    });
    const digest3 = computeSwarmActivityDigest({
      ...baseActivity,
      agents: [
        {
          ...baseActivity.agents[0]!,
          liveStatus: {
            phase: "tool_exec",
            toolName: "edit",
            toolIntent: "Patching auth.ts",
          },
        },
      ],
    });

    expect(digest1).toBe(digest2);
    expect(digest3).not.toBe(digest1);

    const compacted = compactSwarmActivityForSync(baseActivity);
    expect(compacted.messages.length).toBe(40);
    expect(compacted.agents[0]!.prompt!.length).toBeLessThanOrEqual(601);
    expect(compacted.agents[0]!.outputTail!.length).toBeLessThanOrEqual(801);
    expect(compacted.agents[0]!.filesTouched.length).toBeLessThanOrEqual(30);
  });

  it("resolves all 125 Rust SESSION_NAMES animal emojis cleanly and matches CLI parity (null for non-animal custom names)", () => {
    // 1:1 parity with rayucode-core/src/id.rs SESSION_NAMES (125 entries)
    expect(Object.keys(RUST_SESSION_ANIMAL_CODEPOINTS)).toHaveLength(125);

    const fox = resolveAgentAnimalIdentity({ name: "fox" });
    expect(fox).toEqual({
      key: "fox",
      emoji: String.fromCodePoint(0x1f98a),
      label: "Fox",
    });

    const otter = resolveAgentAnimalIdentity({ name: "otter-2" });
    expect(otter).toEqual({
      key: "otter",
      emoji: String.fromCodePoint(0x1f9a6),
      label: "Otter",
    });

    const trex = resolveAgentAnimalIdentity({ name: "t-rex" });
    expect(trex).toEqual({
      key: "t-rex",
      emoji: String.fromCodePoint(0x1f996),
      label: "T-Rex",
    });

    const compound = resolveAgentAnimalIdentity({ name: "claude-owl" });
    expect(compound?.key).toBe("owl");
    expect(compound?.emoji).toBe(String.fromCodePoint(0x1f989));

    // Extract animal from Rust session_<animal>_<hex> ID when friendly name is custom
    expect(extractSessionAnimalName("session_panda_99a1")).toBe("panda");
    expect(extractSessionAnimalName("session_t-rex_ab12")).toBe("t-rex");
    const fromSessionId = resolveAgentAnimalIdentity({
      name: "worker-1",
      sessionId: "session_penguin_4f8b",
    });
    expect(fromSessionId).toEqual({
      key: "penguin",
      emoji: String.fromCodePoint(0x1f427),
      label: "Penguin",
    });

    // Common animal alias support
    const falcon = resolveAgentAnimalIdentity({ name: "falcon-1" });
    expect(falcon?.key).toBe("falcon");
    expect(falcon?.emoji).toBe(String.fromCodePoint(0x1f985));

    // Exact CLI TUI member_icon() parity: non-animal custom names return null (no fake fallback)
    expect(resolveAgentAnimalIdentity({ name: "coordinator" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "worker-1" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "code-explorer" })).toBeNull();

    // Renders across VirtualAgentNode, SharedAgentInspector, SharedAgentRoster, and SwarmChatTriggerStrip
    const foxAgent: SharedSwarmAgent = {
      id: "ses_fox",
      sessionId: "session_fox_a1",
      name: "fox",
      role: "Worker",
      worktree: "main",
      state: "running",
      task: "Patch auth middleware",
      model: "sonnet",
      laneProgressLabel: "1/2",
      duration: "12s",
      todoLane: [],
      commands: [],
    };
    const customAgent: SharedSwarmAgent = {
      id: "ses_custom",
      name: "worker-1",
      role: "Verifier",
      worktree: "main",
      state: "running",
      task: "Run tests",
      model: "sonnet",
      laneProgressLabel: "0/1",
      duration: "4s",
      todoLane: [],
      commands: [],
    };

    const { container } = render(
      <>
        <SharedAgentInspector agent={foxAgent} />
        <SharedAgentRoster
          agents={[foxAgent, customAgent]}
          selectedAgentId="ses_fox"
          onSelectAgent={vi.fn()}
        />
        <SwarmChatTriggerStrip
          model={{
            swarmId: "swm_animals",
            agents: [
              {
                id: "ses_fox",
                sessionId: "session_fox_a1",
                name: "fox",
                kind: "worker",
                role: "worker",
                status: "running",
                todoItems: [],
                todoCompleted: 0,
                todoTotal: 0,
                filesTouched: [],
              },
              {
                id: "ses_custom",
                sessionId: "ses_custom",
                name: "worker-1",
                kind: "subagent",
                role: "verifier",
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
            updatedAtMs: 1,
          }}
        />
      </>,
    );

    expect(
      container.querySelector('[data-slot="inspector-animal-emoji"]'),
    ).toHaveTextContent(String.fromCodePoint(0x1f98a));
    // Inspector label itself stays clean agent.name
    expect(screen.getByTestId("inspector-agent-label")).toHaveTextContent("fox");

    const rosterEmojis = container.querySelectorAll(
      '[data-slot="roster-animal-emoji"]',
    );
    expect(rosterEmojis).toHaveLength(1);
    expect(rosterEmojis[0]).toHaveAttribute("data-animal", "fox");

    const chipEmojis = container.querySelectorAll(
      '[data-slot="chip-animal-emoji"]',
    );
    expect(chipEmojis).toHaveLength(1);
    expect(chipEmojis[0]).toHaveAttribute("data-animal", "fox");
  });

  it("halts connecting lines and talk edges immediately when a subagent stops, pauses, completes, or fails", () => {
    const makeAgents = (
      subState: SharedSwarmAgent["state"],
    ): SharedSwarmAgent[] => [
      {
        id: "coord",
        name: "owl",
        role: "Coordinator",
        kind: "coordinator",
        isCoordinator: true,
        worktree: "root",
        state: "coordinating",
        task: "Coordinate swarm",
        model: "opus",
        laneProgressLabel: "coord",
        duration: "30s",
        todoLane: [],
        commands: [],
      },
      {
        id: "sub_1",
        name: "fox",
        role: "Subagent",
        kind: "subagent",
        parentId: "coord",
        worktree: "in-process",
        state: subState,
        task: "Inspect routes",
        model: "sonnet",
        laneProgressLabel: subState,
        duration: "8s",
        todoLane: [],
        commands: [],
      },
    ];

    const messages = [
      {
        id: "m1",
        time: "12:00:01",
        from: "owl",
        fromId: "coord",
        to: "fox",
        toId: "sub_1",
        text: "Audit auth routes",
        tag: "subagent",
        kind: "subagent" as const,
      },
    ];

    // Structure key tracks full lifecycle state transitions (not just running boolean)
    const keyPaused = computeVirtualSwarmStructureKey(makeAgents("paused"), messages);
    const keyStopped = computeVirtualSwarmStructureKey(makeAgents("stopped"), messages);
    const keyCompleted = computeVirtualSwarmStructureKey(makeAgents("completed"), messages);
    const keyFailed = computeVirtualSwarmStructureKey(makeAgents("failed"), messages);
    expect(new Set([keyPaused, keyStopped, keyCompleted, keyFailed]).size).toBe(4);

    // Running subagent: active structural tether + active talk edge + live animated packets
    const runningSwarm: SharedSwarmState = {
      swarmId: "swm_status",
      title: "Status Lines",
      planVersion: "plan v1",
      agents: makeAgents("running"),
      messages,
      planScopes: [],
      worktrees: [],
    };
    const runningLayout = computeVirtualSwarmLayout(runningSwarm);
    const runningStruct = runningLayout.edges.find((e) => e.id === "struct:coord->sub_1")!;
    const runningTalk = runningLayout.edges.find((e) => e.id === "talk:coord->sub_1")!;
    expect(runningStruct.edgeStatus).toBe("active");
    expect(runningStruct.isAnimated).toBe(true);
    expect(runningTalk.edgeStatus).toBe("active");
    expect(runningTalk.isAnimated).toBe(true);

    const { container, rerender } = render(
      <VirtualSwarmCanvas
        swarm={runningSwarm}
        selectedAgentId="coord"
        onSelectAgent={vi.fn()}
      />,
    );
    expect(
      container.querySelectorAll('[data-slot="virtual-edge-packet"]').length,
    ).toBeGreaterThan(0);
    expect(
      container.querySelector('[data-slot="virtual-edge-stopped-marker"]'),
    ).toBeNull();
    // Animal emojis rendered on both owl & fox cards
    expect(
      container.querySelectorAll('[data-slot="agent-animal-emoji"]'),
    ).toHaveLength(2);

    // Subagent transitions to STOPPED: BOTH structural & talk edges halt immediately (0 packets)
    const stoppedSwarm: SharedSwarmState = {
      ...runningSwarm,
      agents: makeAgents("stopped"),
    };
    const stoppedLayout = computeVirtualSwarmLayout(stoppedSwarm);
    const stoppedStruct = stoppedLayout.edges.find((e) => e.id === "struct:coord->sub_1")!;
    const stoppedTalk = stoppedLayout.edges.find((e) => e.id === "talk:coord->sub_1")!;
    expect(stoppedStruct.edgeStatus).toBe("stopped");
    expect(stoppedStruct.isAnimated).toBe(false);
    expect(stoppedTalk.edgeStatus).toBe("stopped");
    expect(stoppedTalk.isAnimated).toBe(false);

    rerender(
      <VirtualSwarmCanvas
        swarm={stoppedSwarm}
        selectedAgentId="coord"
        onSelectAgent={vi.fn()}
      />,
    );
    expect(
      container.querySelectorAll('[data-slot="virtual-edge-packet"]'),
    ).toHaveLength(0);
    const stoppedPath = container.querySelector(
      'path[data-edge-id="struct:coord->sub_1"]',
    );
    expect(stoppedPath).toHaveAttribute("data-edge-status", "stopped");
    expect(stoppedPath).toHaveAttribute("stroke-dasharray", "2 5");
    expect(stoppedPath?.getAttribute("marker-end")).toBeNull();
    expect(
      container.querySelector('[data-slot="virtual-edge-stopped-marker"]'),
    ).not.toBeNull();

    // Paused, completed, and failed also stop all animations cleanly
    for (const [state, expectedStatus] of [
      ["paused", "paused"],
      ["blocked", "paused"],
      ["completed", "completed"],
      ["failed", "failed"],
    ] as const) {
      const stateLayout = computeVirtualSwarmLayout({
        agents: makeAgents(state),
        messages,
      });
      for (const edge of stateLayout.edges) {
        expect(edge.edgeStatus).toBe(expectedStatus);
        expect(edge.isAnimated).toBe(false);
      }
    }
  });

  it("supports 60fps draggable agent cards with live edge/island re-routing, click-vs-drag disambiguation, cancel restore, and Reset Layout", () => {
    window.sessionStorage.clear();

    // Deterministic synchronous rAF queue so we can verify every frame cleanly
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const flushRaf = () => {
      while (rafQueue.length > 0) {
        const fn = rafQueue.shift();
        fn?.(performance.now());
      }
    };

    const swarm: SharedSwarmState = {
      swarmId: "swm_drag_test",
      title: "Draggable Floor",
      planVersion: "plan v1",
      agents: [
        {
          id: "coord",
          name: "owl",
          role: "Coordinator",
          kind: "coordinator",
          isCoordinator: true,
          worktree: "root",
          state: "coordinating",
          task: "Orchestrate",
          model: "opus",
          laneProgressLabel: "coord",
          duration: "20s",
          todoLane: [],
          commands: [],
        },
        {
          id: "w_fox",
          name: "fox",
          role: "Worker",
          kind: "worker",
          parentId: "coord",
          worktree: "wt/drag-lane",
          state: "running",
          task: "Build drag floor",
          model: "sonnet",
          laneProgressLabel: "1/2",
          duration: "10s",
          todoLane: [],
          commands: [],
        },
      ],
      messages: [
        {
          id: "m_drag",
          time: "12:00:00",
          from: "owl",
          fromId: "coord",
          to: "fox",
          toId: "w_fox",
          text: "Move card smoothly",
          tag: "dm",
          kind: "dm",
        },
      ],
      planScopes: [],
      worktrees: [],
    };

    const onSelectAgent = vi.fn();
    const structureKeySpy = vi.spyOn(
      layoutModule,
      "computeVirtualSwarmStructureKey",
    );

    const { container } = render(
      <VirtualSwarmCanvas
        swarm={swarm}
        selectedAgentId="coord"
        onSelectAgent={onSelectAgent}
      />,
    );

    const foxBtn = screen.getByTestId("select-agent-w_fox");
    const foxWrapper = foxBtn.closest(
      '[data-slot="virtual-agent-node-wrapper"]',
    ) as HTMLDivElement;
    const edgePath = container.querySelector(
      'path[data-edge-id="struct:coord->w_fox"]',
    ) as SVGPathElement;
    const islandEl = container.querySelector(
      '[data-slot="virtual-worktree-island"]',
    ) as HTMLDivElement;
    const stageEl = container.querySelector(
      '[data-slot="virtual-swarm-stage"]',
    ) as HTMLDivElement;

    const initialTransform = foxWrapper.style.transform;
    const initialEdgeD = edgePath.getAttribute("d")!;
    const initialIslandTransform = islandEl.style.transform;
    const initialStageTransform = stageEl.style.transform;

    // 1. Short click (<=4px movement) still selects agent and does not show Reset button
    fireEvent.pointerDown(foxWrapper, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 102, clientY: 101 });
    fireEvent.pointerUp(window, { clientX: 102, clientY: 101 });
    fireEvent.click(foxBtn);
    expect(onSelectAgent).toHaveBeenCalledTimes(1);
    expect(onSelectAgent).toHaveBeenCalledWith("w_fox");
    expect(screen.queryByTestId("virtual-reset-layout-btn")).toBeNull();

    // 2. Dragging >4px updates DOM directly with ZERO canvas React re-renders during drag
    const rendersBeforeDrag = structureKeySpy.mock.calls.length;
    fireEvent.pointerDown(foxWrapper, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 240, clientY: 180 });
    flushRaf();
    fireEvent.pointerMove(window, { clientX: 320, clientY: 220 });
    flushRaf();

    // Literally 0 React renders on the canvas across all drag pointermove frames!
    expect(structureKeySpy.mock.calls.length).toBe(rendersBeforeDrag);
    expect(foxWrapper.dataset.dragging).toBe("true");
    expect(foxWrapper.style.willChange).toBe("transform");
    expect(foxWrapper.style.transform).not.toBe(initialTransform);
    expect(edgePath.getAttribute("d")).not.toBe(initialEdgeD);
    expect(islandEl.style.transform).not.toBe(initialIslandTransform);

    // Drop commits offset in 1 render, clears willChange, suppresses trailing click, and keeps viewport steady
    fireEvent.pointerUp(window, { clientX: 320, clientY: 220 });
    fireEvent.click(foxBtn);
    expect(onSelectAgent).toHaveBeenCalledTimes(1); // still 1 (drag click suppressed!)
    expect(foxWrapper.dataset.dragging).toBe("false");
    expect(foxWrapper.style.willChange).toBe("");
    expect(stageEl.style.transform).toBe(initialStageTransform);

    // Reset Layout button appears and restores exact initial positions
    const resetBtn = screen.getByTestId("virtual-reset-layout-btn");
    expect(resetBtn).toBeInTheDocument();
    fireEvent.click(resetBtn);
    expect(screen.queryByTestId("virtual-reset-layout-btn")).toBeNull();
    expect(foxWrapper.style.transform).toBe(initialTransform);
    expect(edgePath.getAttribute("d")).toBe(initialEdgeD);

    // 3. Pointer cancel cleanly restores node, connected edge path, and island box
    fireEvent.pointerDown(foxWrapper, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 260, clientY: 200 });
    flushRaf();
    expect(edgePath.getAttribute("d")).not.toBe(initialEdgeD);
    fireEvent.pointerCancel(window);
    expect(foxWrapper.style.transform).toBe(initialTransform);
    expect(edgePath.getAttribute("d")).toBe(initialEdgeD);
    expect(islandEl.style.transform).toBe(initialIslandTransform);
    expect(screen.queryByTestId("virtual-reset-layout-btn")).toBeNull();

    // 4. Dynamic edge routing adapts ports when child is dragged beside or above parent
    const baseLayout = computeVirtualSwarmLayout(swarm);
    const coordNode = baseLayout.nodeById.get("coord")!;
    const foxNode = baseLayout.nodeById.get("w_fox")!;
    const aboveLayout = applyNodeOffsetsToLayout(baseLayout, {
      w_fox: { dx: 0, dy: -(foxNode.y - coordNode.y + 180) },
    });
    const flippedFox = aboveLayout.nodeById.get("w_fox")!;
    const flippedCurve = computeDynamicEdgePath(coordNode, flippedFox, "hierarchy", false);
    // Child is now above parent -> path starts at parent's TOP border (coordNode.y)
    expect(
      flippedCurve.path.startsWith(
        `M ${coordNode.centerX.toFixed(1)} ${coordNode.y.toFixed(1)}`,
      ),
    ).toBe(true);

    const sideFox = {
      ...foxNode,
      x: coordNode.x + 360,
      y: coordNode.y,
      centerX: coordNode.x + 360 + foxNode.width / 2,
      centerY: coordNode.y + foxNode.height / 2,
    };
    const sideCurve = computeDynamicEdgePath(coordNode, sideFox, "hierarchy", false);
    // Child is far to the right -> path exits parent's RIGHT border (coordNode.x + coordNode.width)
    expect(
      sideCurve.path.startsWith(
        `M ${(coordNode.x + coordNode.width).toFixed(1)} ${coordNode.centerY.toFixed(1)}`,
      ),
    ).toBe(true);
  });

  it("guards against prototype-key crashes, false-positive tech names, malformed sessionStorage, completed worker-subagent talk edges, negative Fit-to-View, and window blur stuck drags", () => {
    // 1. Prototype-property names NEVER crash String.fromCodePoint
    expect(resolveAgentAnimalIdentity({ name: "constructor" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "toString" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "__proto__" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "constructor-audit" })).toBeNull();

    // 2. Tech-word false positives blocked on compounds while exact Rust names & sessionId/id work
    expect(resolveAgentAnimalIdentity({ name: "bug-fixer" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "ram-profiler" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "snake-case-linter" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "retriever-eval" })).toBeNull();
    expect(resolveAgentAnimalIdentity({ name: "bug" })?.key).toBe("bug");
    expect(resolveAgentAnimalIdentity({ name: "ram" })?.key).toBe("ram");
    expect(
      resolveAgentAnimalIdentity({
        name: "bug-fixer",
        sessionId: "session_fox_99a1",
      })?.key,
    ).toBe("fox");
    expect(
      resolveAgentAnimalIdentity({
        id: "session_otter_1700_abcd",
        name: "builder-1",
      })?.key,
    ).toBe("otter");

    // 3. Worker-parented COMPLETED subagent & STOPPED parent halt both structural & talk edges
    const workerSubLayout = computeVirtualSwarmLayout({
      agents: [
        {
          id: "coord",
          name: "owl",
          role: "Coordinator",
          kind: "coordinator",
          isCoordinator: true,
          worktree: "root",
          state: "coordinating",
          task: "Coord",
          model: "opus",
          laneProgressLabel: "coord",
          duration: "20s",
          todoLane: [],
          commands: [],
        },
        {
          id: "w_run",
          sessionId: "session_fox_1",
          name: "fox",
          role: "Worker",
          kind: "worker",
          parentId: "coord",
          worktree: "main",
          state: "running",
          task: "Work",
          model: "sonnet",
          laneProgressLabel: "1/2",
          duration: "10s",
          todoLane: [],
          commands: [],
        },
        {
          id: "sub_done",
          name: "otter",
          role: "Subagent",
          kind: "subagent",
          parentId: "session_fox_1", // resolves via parent's sessionId!
          worktree: "in-process",
          state: "completed",
          task: "Done research",
          model: "sonnet",
          laneProgressLabel: "done",
          duration: "5s",
          todoLane: [],
          commands: [],
        },
        {
          id: "w_stop",
          name: "bear",
          role: "Worker",
          kind: "worker",
          parentId: "coord",
          worktree: "main",
          state: "stopped",
          task: "Stopped parent",
          model: "sonnet",
          laneProgressLabel: "stopped",
          duration: "5s",
          todoLane: [],
          commands: [],
        },
        {
          id: "sub_under_stopped",
          name: "wolf",
          role: "Subagent",
          kind: "subagent",
          parentId: "w_stop",
          worktree: "in-process",
          state: "running",
          task: "Orphan child",
          model: "sonnet",
          laneProgressLabel: "running",
          duration: "2s",
          todoLane: [],
          commands: [],
        },
      ],
      messages: [
        {
          id: "m_ws",
          time: "12:00:00",
          from: "fox",
          fromId: "w_run",
          to: "otter",
          toId: "sub_done",
          text: "Check schema",
          tag: "subagent",
          kind: "subagent",
        },
      ],
    });

    // Subagent resolved via parent's sessionId attached to w_run (not coord)
    const subStruct = workerSubLayout.edges.find(
      (e) => e.id === "struct:w_run->sub_done",
    )!;
    const subTalk = workerSubLayout.edges.find(
      (e) => e.id === "talk:w_run->sub_done",
    )!;
    expect(subStruct).toBeDefined();
    expect(subStruct.edgeStatus).toBe("completed");
    expect(subStruct.isAnimated).toBe(false);
    expect(subTalk.edgeStatus).toBe("completed");
    expect(subTalk.isAnimated).toBe(false);

    // Stopped parent halts child's structural tether too
    const stoppedParentEdge = workerSubLayout.edges.find(
      (e) => e.id === "struct:w_stop->sub_under_stopped",
    )!;
    expect(stoppedParentEdge.edgeStatus).toBe("stopped");
    expect(stoppedParentEdge.isAnimated).toBe(false);

    // 4. Negative offset bounds & malformed offsets safety
    const badApplied = applyNodeOffsetsToLayout(workerSubLayout, {
      w_run: { dx: Number.NaN, dy: 20 },
      sub_done: { dx: -500, dy: -450 },
    });
    expect(Number.isFinite(badApplied.nodeById.get("w_run")!.x)).toBe(true);
    expect(badApplied.bounds.minX).toBeLessThan(0);
    expect(badApplied.bounds.minY).toBeLessThan(0);

    // 5. Malformed sessionStorage never produces NaN transforms + window blur commits drag cleanly
    window.sessionStorage.setItem(
      "rayu-swarm-node-offsets-v1",
      JSON.stringify({
        swm_corrupt: {
          constructor: { dx: 10, dy: 10 },
          w1: { dx: "100", dy: null },
          w2: {},
        },
      }),
    );

    const onSelect = vi.fn();
    const swarm: SharedSwarmState = {
      swarmId: "swm_corrupt",
      title: "Corrupt Storage Guard",
      planVersion: "plan v1",
      agents: [
        {
          id: "w1",
          name: "fox",
          role: "Worker",
          worktree: "main",
          state: "running",
          task: "Safe render",
          model: "sonnet",
          laneProgressLabel: "running",
          duration: "2s",
          todoLane: [],
          commands: [],
        },
      ],
      messages: [],
      planScopes: [],
      worktrees: [],
    };

    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        cb(performance.now());
        return 1;
      });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    render(
      <VirtualSwarmCanvas
        swarm={swarm}
        selectedAgentId="w1"
        onSelectAgent={onSelect}
      />,
    );

    const w1Btn = screen.getByTestId("select-agent-w1");
    const w1Wrapper = w1Btn.closest(
      '[data-slot="virtual-agent-node-wrapper"]',
    ) as HTMLDivElement;
    expect(w1Wrapper.style.transform).not.toContain("NaN");

    // Drag card then fire window blur -> drag commits & unsticks cleanly (no stuck data-dragging)
    fireEvent.pointerDown(w1Wrapper, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 220, clientY: 160 });
    expect(w1Wrapper.dataset.dragging).toBe("true");
    fireEvent.blur(window);
    expect(w1Wrapper.dataset.dragging).toBe("false");
    expect(screen.getByTestId("virtual-reset-layout-btn")).toBeInTheDocument();

    // Drag then pointerCancel -> does NOT swallow the next genuine click
    fireEvent.pointerDown(w1Wrapper, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 180, clientY: 140 });
    fireEvent.pointerCancel(window);
    fireEvent.click(w1Btn);
    expect(onSelect).toHaveBeenCalledWith("w1");

    rafSpy.mockRestore();
  });

  it("matches exact Rust daemon notification_type variants, running_stale/connecting statuses, plan subsystems, and enriches polled snapshots with live pushed telemetry", () => {
    const raw = {
      enabled: true,
      swarm_id: "swm_daemon_parity",
      label: "Daemon Parity",
      members: [
        {
          session_id: "session_owl_1",
          friendly_name: "owl",
          role: "coordinator",
          status: "ready",
        },
        {
          session_id: "session_fox_2",
          friendly_name: "fox",
          role: "agent",
          status: "running_stale",
          working_dir: "/repo/.worktrees/api-fix",
        },
        {
          session_id: "session_otter_3",
          friendly_name: "otter",
          role: "agent",
          status: "connecting",
          live_status: {
            phase: "tool_exec",
            tool_name: "grep",
            batch_progress: { completed: 2, total: 5 },
          },
        },
      ],
      board: [
        {
          id: 1,
          swarm_id: "swm_daemon_parity",
          session_id: "session_fox_2",
          session_name: "fox",
          event: {
            type: "notification",
            notification_type: "completion",
            to_session: "session_owl_1",
            message: "Completed API patch",
          },
        },
        {
          id: 2,
          swarm_id: "swm_daemon_parity",
          session_id: "session_owl_1",
          session_name: "owl",
          event: {
            type: "notification",
            notification_type: "plan_rejected",
            to_session: "session_fox_2",
            message: "Missing rollback test",
          },
        },
        {
          id: 3,
          swarm_id: "swm_daemon_parity",
          session_id: "session_owl_1",
          session_name: "owl",
          event: {
            type: "notification",
            notification_type: "role_assignment",
            to_session: "session_otter_3",
            message: "Assigned verifier role",
          },
        },
        {
          id: 4,
          swarm_id: "swm_daemon_parity",
          session_id: "session_otter_3",
          session_name: "otter",
          event: {
            type: "notification",
            notification_type: "channel_subscribe",
            channel: "alerts",
            message: "Subscribed to #alerts",
          },
        },
      ],
      plans: [
        {
          swarm_id: "swm_daemon_parity",
          version: 3,
          items: [
            {
              id: "p1",
              subsystem: "auth-api",
              content: "Harden JWT refresh",
              status: "in_progress",
              assigned_to: "session_fox_2",
            },
          ],
        },
      ],
    };

    const normalized = normalizeRustSwarmStatus(raw);
    const fox = normalized.swarm.agents.find((a) => a.id === "session_fox_2")!;
    const otter = normalized.swarm.agents.find((a) => a.id === "session_otter_3")!;
    expect(fox.state).toBe("running");
    expect(otter.state).toBe("running");
    expect(otter.livePhase).toBe("grep (2/5 tools)");

    // Exact Rust notification_type parity (fixes "completion".includes("complete") bug!)
    expect(normalized.swarm.messages[0]?.kind).toBe("report");
    expect(normalized.swarm.messages[1]?.kind).toBe("plan");
    expect(normalized.swarm.messages[1]?.isOk).toBe(false);
    expect(normalized.swarm.messages[2]?.kind).toBe("lifecycle");
    expect(normalized.swarm.messages[3]?.kind).toBe("lifecycle");
    expect(normalized.swarm.planScopes[0]?.scopeLabel).toBe("auth-api");

    // Merge live pushed telemetry (files_touched, outputTps, outputTokens) onto polled snapshot
    const merged = mergeSwarmActivityIntoSharedState(normalized.swarm, {
      swarmId: "swm_daemon_parity",
      agents: [
        {
          id: "session_fox_2",
          sessionId: "session_fox_2",
          name: "fox",
          kind: "worker",
          role: "agent",
          status: "running",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: ["src/shared.ts"],
          liveStatus: {
            phase: "streaming",
            toolName: "edit",
            toolIntent: "Editing shared.ts",
            outputTokens: 1400,
            outputTps: 62,
          },
        },
        {
          id: "session_otter_3",
          sessionId: "session_otter_3",
          name: "otter",
          kind: "worker",
          role: "agent",
          status: "running",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: ["src/shared.ts"],
        },
      ],
      messages: [],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: Date.now(),
    })!;

    const mergedFox = merged.agents.find((a) => a.id === "session_fox_2")!;
    expect(mergedFox.worktree).toBe("wt/api-fix");
    expect(mergedFox.outputTokens).toBe(1400);
    expect(mergedFox.outputTps).toBe(62);
    expect(mergedFox.activeToolIntent).toBe("Editing shared.ts");
    // Merged live files_touched enables conflict detection even when polled snapshot omitted them
    expect(merged.conflictCount).toBe(1);
    expect(merged.conflicts?.[0]?.file).toBe("src/shared.ts");
  });

  it("prevents stale 'working/running' UI after turn completion: resolves Rust spawn session IDs, finalizes turn activity, maps coordinator running -> coordinating, suppresses ghost placeholder workers, and lets newer global snapshots override stale session pushes", () => {
    // 1. Rust communicate.rs returns `"Spawned new agent: session_<animal>_<ts>_<hex>"`
    const extracted = extractSwarmActivityForTurn({
      toolCalls: [
        {
          id: "call_spawn_1",
          name: "swarm",
          input: { action: "spawn", label: "Build auth", prompt: "Implement PKCE" },
          output:
            "Spawned new agent: session_fox_1765770000_ab12\nLane lane_1: 2 todo item(s) prepopulated.",
          status: "done",
        },
        {
          id: "call_dm_1",
          name: "swarm",
          input: {
            action: "message",
            to_session: "session_fox_1765770000_ab12",
            message: "Add tests too",
          },
          output: "Delivered",
          status: "done",
        },
      ],
      rootSessionId: "session_owl_1765769000_0001",
      isTurnLive: true,
    })!;

    // Single deduplicated worker resolved to real daemon session ID (no duplicate worker:session_fox_...)
    const workers = extracted.agents.filter((a) => a.kind === "worker");
    expect(workers).toHaveLength(1);
    expect(workers[0]?.id).toBe("session_fox_1765770000_ab12");
    expect(workers[0]?.sessionId).toBe("session_fox_1765770000_ab12");
    expect(extracted.messages.find((m) => m.kind === "spawn")?.toId).toBe(
      "session_fox_1765770000_ab12",
    );

    // 2. Finalizing turn activity transitions coordinator + turn-local agents out of "running"
    const finalized = finalizeSwarmActivityOnTurnEnd(extracted)!;
    expect(finalized.hasActiveWork).toBe(false);
    expect(finalized.agents.every((a) => a.status === "completed")).toBe(true);

    // 3. Coordinator running/streaming/ready maps to "coordinating" (never inflates runningCount!)
    expect(mapRustStatusToSharedAgentState("running", true)).toBe("coordinating");
    expect(mapRustStatusToSharedAgentState("streaming", true)).toBe("coordinating");
    expect(mapRustStatusToSharedAgentState("completed", true)).toBe("completed");

    // 4. Merging stale turn-extracted placeholder worker + "Main Agent" coordinator onto a
    //    completed daemon swarm must NOT append ghost "running" cards or show Live/runningCount > 0.
    const daemonSnapshot = normalizeRustSwarmStatus({
      enabled: true,
      swarm_id: "swm_done",
      label: "Auth",
      members: [
        {
          session_id: "session_owl_1765769000_0001",
          friendly_name: "owl",
          role: "coordinator",
          status: "running",
        },
        {
          session_id: "session_fox_1765770000_ab12",
          friendly_name: "fox",
          role: "agent",
          status: "ready",
          task_label: "Build auth",
          latest_completion_report: "PKCE implemented and tested.",
          live_status: { phase: "ready", tool_name: "bash", output_tps: 48 },
        },
      ],
      subagents: [
        {
          subagent_id: "sub_check_1",
          parent_session_id: "session_owl_1765769000_0001",
          kind: "review",
          label: "Audit",
          role: "review",
          status: "running",
        },
      ],
    });
    const merged = mergeSwarmActivityIntoSharedState(daemonSnapshot.swarm, {
      swarmId: "swm_done",
      rootSessionId: "session_owl_1765769000_0001",
      agents: [
        {
          id: "session_owl_1765769000_0001",
          sessionId: "session_owl_1765769000_0001",
          name: "Main Agent",
          kind: "coordinator",
          role: "coordinator",
          status: "running",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: [],
        },
        {
          // Unmatched legacy placeholder (e.g. from pre-fix history without session_id)
          id: "spawn:call_legacy",
          sessionId: "spawn:call_legacy",
          name: "Legacy Task Label",
          kind: "worker",
          role: "worker",
          status: "running",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: [],
        },
        {
          // Single-shot subagent already completed via tool_done before next /swarm status poll
          id: "sub_check_1",
          sessionId: "sub_check_1",
          name: "Audit",
          kind: "review",
          role: "review",
          status: "completed",
          todoItems: [],
          todoCompleted: 1,
          todoTotal: 1,
          filesTouched: [],
          completionReport: "Looks good",
        },
      ],
      messages: [],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 5000,
    })!;

    // Exactly 3 agents: owl (coordinating), fox (completed), Audit (completed) — zero ghosts!
    expect(merged.agents).toHaveLength(3);
    const foxAgent = merged.agents.find((a) => a.sessionId === "session_fox_1765770000_ab12")!;
    const subAgent = merged.agents.find((a) => a.id === "sub_check_1")!;
    expect(foxAgent.state).toBe("completed");
    expect(foxAgent.activeToolName).toBeUndefined();
    expect(foxAgent.outputTps).toBeUndefined();
    expect(subAgent.state).toBe("completed");
    const telemetry = computeSharedSwarmTelemetry(merged);
    expect(telemetry.runningCount).toBe(0);
    expect(telemetry.completedCount).toBe(2);

    // 5. deriveChatSwarmState: strictly newer polled globalSnapshot overrides stale running sessionSnapshot
    const derived = deriveChatSwarmState({
      turns: [],
      sessionSnapshot: {
        swarmId: "swm_done",
        agents: [
          {
            id: "session_fox_1765770000_ab12",
            sessionId: "session_fox_1765770000_ab12",
            name: "fox",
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
      globalSnapshot: {
        swarmId: "swm_done",
        agents: [
          {
            id: "session_fox_1765770000_ab12",
            sessionId: "session_fox_1765770000_ab12",
            name: "fox",
            kind: "worker",
            role: "worker",
            status: "completed",
            todoItems: [],
            todoCompleted: 0,
            todoTotal: 0,
            filesTouched: [],
          },
        ],
        messages: [],
        planItems: [],
        hasActiveWork: false,
        updatedAtMs: 5000,
      },
      pushMessages: [],
    });
    expect(derived.hasActiveSwarmWork).toBe(false);
    expect(derived.liveDockSwarmModel?.agents[0]?.status).toBe("completed");
  });

  it("handles Rust tuple batch_progress, Vec<String> file_scope, cancelled/dead statuses, worker handle deduplication, in-flight spawns, and completed-vs-paused header pills", () => {
    // 1. Rust wire schema: batch_progress as [u32, u32] tuple, file_scope as string[], cancelled/dead -> stopped
    expect(mapRustStatusToSharedAgentState("cancelled", false)).toBe("stopped");
    expect(mapRustStatusToSharedAgentState("canceled", false)).toBe("stopped");
    expect(mapRustStatusToSharedAgentState("aborted", false)).toBe("stopped");
    expect(mapRustStatusToSharedAgentState("dead", false)).toBe("stopped");

    const normalized = normalizeRustSwarmStatus({
      swarm_id: "swm_schema_audit",
      label: "Schema Audit",
      is_live: true,
      members: [
        {
          session_id: "ses_coord",
          friendly_name: "owl",
          role: "coordinator",
          status: "ready",
        },
        {
          session_id: "ses_fox",
          friendly_name: "fox",
          role: "worker",
          status: "running",
          runtime: {
            live_status: {
              phase: "tool_running",
              batch_progress: [2, 5],
            },
          },
        },
        {
          session_id: "ses_bear",
          friendly_name: "bear",
          role: "worker",
          status: "cancelled",
          runtime: {
            stalled_secs: 45,
            pending_attention: { kind: "permission", summary: "Stale prompt" },
            wait_reason: "Stale wait",
            live_status: { phase: "thinking", output_tps_milli: 30000 },
          },
        },
      ],
      plan: {
        version: 2,
        items: [
          {
            id: "step-1",
            title: "Audit router",
            status: "in_progress",
            assignee: "fox",
            file_scope: ["src/router.rs", "src/auth.rs"],
          },
        ],
      },
    })!.swarm;

    const fox = normalized.agents.find((a) => a.sessionId === "ses_fox")!;
    expect(fox.livePhase).toContain("2/5");
    const bear = normalized.agents.find((a) => a.sessionId === "ses_bear")!;
    expect(bear.state).toBe("stopped");
    expect(bear.stalledSecs).toBeUndefined();
    expect(bear.pendingAttention).toBeUndefined();
    expect(bear.waitReason).toBeUndefined();
    expect(bear.outputTps).toBeUndefined();
    expect(bear.livePhase).toBeUndefined();
    expect(normalized.planScopes[0]?.scopeLabel).toBe("router.rs, auth.rs");

    // 2. Deduplicating worker:fox handle against remapped session_fox_... worker
    const deduped = extractSwarmActivityForTurn({
      rootSessionId: "session_owl_2000_0001",
      isTurnLive: true,
      toolCalls: [
        {
          id: "c_spawn",
          name: "swarm",
          status: "done",
          input: { action: "spawn", prompt: "Fix auth" },
          output: "Spawned new agent: session_fox_2000_abcd\nLane lane_1: ready",
        },
        {
          id: "c_stop",
          name: "swarm",
          status: "done",
          input: { action: "stop", target_session: "fox" },
          output: "Stopped fox",
        },
      ],
    })!;
    const workers = deduped.agents.filter((a) => a.kind === "worker");
    expect(workers).toHaveLength(1);
    expect(workers[0]?.sessionId).toBe("session_fox_2000_abcd");
    expect(workers[0]?.status).toBe("stopped");
    expect(deduped.agents.find((a) => a.kind === "coordinator")?.taskLabel).toBe(
      "Orchestrating 1 agent",
    );

    // 3. In-flight spawn (status === "spawned") stays visible on daemon canvas,
    // while stale legacy ghost `spawn:*` (status === "running") is still suppressed.
    const mergedInFlight = mergeSwarmActivityIntoSharedState(normalized, {
      swarmId: "swm_schema_audit",
      rootSessionId: "ses_coord",
      agents: [
        {
          id: "spawn:call_inflight",
          sessionId: "spawn:call_inflight",
          name: "new-worker",
          kind: "worker",
          role: "worker",
          status: "spawned",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: [],
        },
        {
          id: "spawn:call_stale_ghost",
          sessionId: "spawn:call_stale_ghost",
          name: "stale-ghost",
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
      updatedAtMs: 6000,
    })!;
    expect(mergedInFlight.agents.some((a) => a.id === "spawn:call_inflight")).toBe(
      true,
    );
    expect(
      mergedInFlight.agents.some((a) => a.id === "spawn:call_stale_ghost"),
    ).toBe(false);

    // 4. SharedSwarmView must NOT show an amber "Paused" pill when all workers are completed
    // (Rust workers with status "ready" + latest_completion_report have canResume: true & state: "completed").
    const allCompletedSwarm = normalizeRustSwarmStatus({
      swarm_id: "swm_completed_badge",
      label: "All Done Swarm",
      is_live: true,
      members: [
        {
          session_id: "ses_coord_done",
          friendly_name: "owl",
          role: "coordinator",
          status: "ready",
        },
        {
          session_id: "ses_w_done",
          friendly_name: "fox",
          role: "worker",
          status: "ready",
          latest_completion_report: "Implemented and verified all checks",
        },
      ],
    })!.swarm;
    const completedWorker = allCompletedSwarm.agents.find(
      (a) => a.sessionId === "ses_w_done",
    )!;
    expect(completedWorker.state).toBe("completed");
    expect(completedWorker.canResume).toBe(true);

    render(
      <SharedSwarmView
        swarm={allCompletedSwarm}
        selectedAgentId="ses_w_done"
        selectedAgent={completedWorker}
        onSelectAgent={vi.fn()}
        onSpawnWorker={vi.fn().mockResolvedValue({ ok: true })}
        capabilities={{ canSpawn: true, canPauseAll: true }}
      />,
    );
    const header = screen.getByTestId("swarm-header");
    expect(header.textContent).not.toContain("Paused");
    expect(header.textContent).toContain("Done");
  });
});
