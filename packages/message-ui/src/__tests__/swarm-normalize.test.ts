import { describe, expect, it } from "vitest";

import {
  compactSwarmActivityForSync,
  computeSwarmActivityDigest,
  deriveChatSwarmState,
  extractSessionAnimalName,
  extractSwarmActivityForTurn,
  finalizeSwarmActivityOnTurnEnd,
  mapRustStatusToSharedAgentState,
  mergeSwarmActivityIntoSharedState,
  normalizeRustSwarmStatus,
  normalizeRustToolIntents,
  normalizeSwarmPush,
  readSwarmSnapshot,
  resolveAgentAnimalIdentity,
  RUST_SESSION_ANIMAL_CODEPOINTS,
  swarmTitle,
} from "../swarm";

describe("swarm data of the engine", () => {
  it("reads the members, helpers, plan and all 7 kinds of events of /swarm status", () => {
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
    expect(verifier.parentId).toBe("ses_worker_1");
    expect(verifier.canSalvage).toBe(true);
    expect(verifier.canResume).toBe(true);

    // Subagent tethered to builder-1
    expect(subagent.kind).toBe("review");
    expect(subagent.parentId).toBe("ses_worker_1");
    expect(subagent.worktree).toBe("in-process");

    // All 7 Rust SwarmEventType variants parsed cleanly (no raw JSON dumps!)
    expect(result.swarm.messages).toHaveLength(7);
    expect(result.swarm.messages[0]?.kind).toBe("file_touch");
    expect(result.swarm.messages[1]?.kind).toBe("dm");
    expect(result.swarm.messages[1]?.tldr).toBe("Ready for PKCE tests");
    expect(result.swarm.messages[2]?.text).toBe("Updated the plan: 3 tasks");
    expect(result.swarm.messages[3]?.text).toBe("Proposed a change to the plan: 2 tasks");
    expect(result.swarm.messages[4]?.text).toMatch(/pkce_spec/);
    expect(result.swarm.messages[5]?.text).toMatch(/running -> crashed/);
    expect(result.swarm.messages[6]?.text).toMatch(/verifier-1 joined swarm/);

    // Exact plan statuses preserved (not mis-mapped!)
    expect(result.swarm.planScopes[0]?.statusTag).toBe("queued");
    expect(result.swarm.planScopes[1]?.statusTag).toBe("failed");

    // builder-1 wrote src/auth.ts, verifier-1 only read it.
    expect(builder.changedFiles).toEqual(["src/auth.ts"]);
    expect(verifier.changedFiles).toBeUndefined();
    expect(result.swarm.conflicts).toBeUndefined();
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
    // The engine sends how many tasks are done as a pair
    expect(worker.progress).toEqual({ done: 2, total: 5 });
    // Selected swarm's pending_proposals preserved even when root.pending_proposals is []
    expect(result.swarm.pendingProposals).toHaveLength(1);
    expect(result.swarm.pendingProposals?.[0]?.summary).toBe("Add retry jitter");
    // Foreign swarm board events filtered out
    expect(result.swarm.messages).toHaveLength(1);
    expect(result.swarm.messages[0]?.text).toBe("Selected swarm msg");
  });

  it("keeps large snapshots small, and a digest that does not change with the clock", () => {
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
    expect(normalizedBytes).toBeLessThan(rawBytes * 0.3);
    expect(normalized.swarm.messages.length).toBe(200);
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
  });

  it("knows every kind of notification and status, and adds live values to a poll", () => {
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

    // Merge live pushed telemetry (files_touched, outputTps) onto polled snapshot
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
    expect(mergedFox.outputTps).toBe(62);
    expect(mergedFox.activeToolIntent).toBe("Editing shared.ts");
    // The files of a push are also those that an agent only read. They say nothing about a conflict.
    expect(mergedFox.readFiles).toEqual(["src/shared.ts"]);
    expect(merged.conflicts).toBeUndefined();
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

  it("handles Rust tuple batch_progress, cancelled/dead statuses, worker handle deduplication, in-flight spawns, and completed-vs-paused header pills", () => {
    // 1. Rust wire schema: batch_progress as [u32, u32] tuple, cancelled/dead -> stopped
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

    // 4. A worker with status "ready" and a report is done, and can still be woken.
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
  });

  const team = (more: Record<string, unknown> = {}) => ({
    enabled: true,
    swarm_id: "session:session_owl_1798366835633_15f3",
    swarms: [
      {
        swarm_id: "session:session_owl_1798366835633_15f3",
        label: null,
        live: true,
        coordinator_session_id: "session_owl_1798366835633_15f3",
        members: [
          { session_id: "session_owl_1798366835633_15f3", friendly_name: "owl", role: "coordinator", status: "ready" },
          { session_id: "session_fox_1798366835700_1a2b", friendly_name: "fox", role: "agent", status: "running", task_label: "Login page" },
          { session_id: "session_bat_1798366835800_3c4d", friendly_name: "bat", role: "agent", status: "running", task_label: "Cart" },
        ],
      },
    ],
    ...more,
  });

  it("never shows an id as the name of a swarm", () => {
    const { swarm, swarms } = normalizeRustSwarmStatus(team());
    expect(swarm.title).toBe("Swarm · owl");
    expect(swarms[0]).toMatchObject({
      title: "Swarm · owl",
      mainSessionId: "session_owl_1798366835633_15f3",
    });
    expect(swarmTitle(swarm.title, "Build the shop")).toBe("Build the shop");
    expect(swarmTitle(swarm.title, "session_owl_1798366835633_15f3")).toBe("Swarm · owl");
    expect(swarmTitle("New shop", "Build the shop")).toBe("New shop");
  });

  it("reports a conflict only when two agents changed the same file", () => {
    const touch = (session: string, op: string) => ({
      session_id: session,
      timestamp_ms: 1,
      event: { type: "file_touch", path: "/work/shop/src/money.ts", op },
    });
    const [fox, bat] = ["session_fox_1798366835700_1a2b", "session_bat_1798366835800_3c4d"];
    const conflictsOf = (board: unknown[]) => normalizeRustSwarmStatus(team({ board })).swarm.conflicts;
    expect(conflictsOf([touch(fox, "wrote"), touch(bat, "read")])).toBeUndefined();
    expect(conflictsOf([touch(fox, "wrote"), touch(bat, "read"), touch(bat, "edited")])).toEqual([
      {
        id: "conflict:/work/shop/src/money.ts",
        file: "/work/shop/src/money.ts",
        agentIds: [fox, bat],
      },
    ]);
  });

  it("finds out what an agent was told that has ended, from the list of the main agent", () => {
    const told = "Build the cart. Prices are whole cents, for example `1999` f";
    const withLists = (own: string) => {
      const raw = team();
      const [owl, fox] = raw.swarms[0]!.members as Array<Record<string, unknown>>;
      owl!.todo_items = [{ content: told, status: "pending" }, { content: "Write the help page.", status: "pending" }];
      fox!.todo_items = [{ content: own, status: "pending" }];
      return normalizeRustSwarmStatus(raw).swarm.agents[1]!.prompt;
    };
    expect(withLists(told)).toBe(`${told}…`);
    expect(withLists("Write the help page.")).toBe("Write the help page.");
    expect(withLists("A list of its own")).toBeUndefined();
  });

  it("tells who waits for whom from the plan", () => {
    const [fox, bat] = ["session_fox_1798366835700_1a2b", "session_bat_1798366835800_3c4d"];
    const planOf = (first: string) => ({
      plans: [
        {
          version: 1,
          items: [
            { id: "a", content: "Cart", status: first, assigned_to: bat },
            { id: "b", content: "Login", status: "queued", assigned_to: fox, blocked_by: ["a"] },
          ],
        },
      ],
    });
    const foxOf = (first: string) =>
      normalizeRustSwarmStatus(team(planOf(first))).swarm.agents.find((agent) => agent.id === fox)!;
    expect(foxOf("running").waitsFor).toEqual([bat]);
    expect(foxOf("completed").waitsFor).toBeUndefined();
    expect(foxOf("completed").comesAfter).toEqual([bat]);
  });

  it("shows an agent whose start went wrong as not started, and only until a second try works", () => {
    const spawn = (id: string, output: string) => ({
      id,
      name: "swarm",
      status: "done" as const,
      input: { action: "spawn", label: "Search", prompt: "Build the search" },
      output,
    });
    const failed = spawn("c1", "Error: Failed to spawn agent: working_dir does not exist: /none");
    const only = extractSwarmActivityForTurn({ toolCalls: [failed], rootSessionId: "main" })!;
    const shown = mergeSwarmActivityIntoSharedState(normalizeRustSwarmStatus(team()).swarm, only)!;
    const search = shown.agents.find((agent) => agent.taskLabel === "Search")!;
    expect(search.state).toBe("not_started");
    expect(search.note).toBe("working_dir does not exist: /none");

    const twice = extractSwarmActivityForTurn({
      toolCalls: [failed, spawn("c2", "Spawned new agent: session_crab_1798366835900_5e6f")],
      rootSessionId: "main",
    })!;
    expect(twice.agents.filter((agent) => agent.kind === "worker").map((agent) => agent.id)).toEqual([
      "session_crab_1798366835900_5e6f",
    ]);
  });

  it("shows an agent that was stopped as stopped, although the engine has taken it out", () => {
    const start = 1_798_366_850_000;
    const ids = { stopped: "session_ram_1798366835910_1", done: "session_pig_1798366835920_2", busy: "session_cod_1798366835930_3" };
    const event = (session_id: string, atMs: number, event: Record<string, unknown>) => ({ session_id, timestamp_ms: start + atMs, event });
    const turnsTo = (new_status: string) => ({ type: "status_change", new_status });
    const left = { type: "member_change", action: "left" };
    const board = [
      event(ids.done, 59_500, turnsTo("ready")),
      event(ids.stopped, 60_000, turnsTo("ready")),
      event(ids.stopped, 60_005, left),
      event(ids.done, 60_500, left),
      event(ids.busy, 62_000, turnsTo("running")),
      event(ids.busy, 63_000, left),
    ];
    const activity = {
      swarmId: "session:session_owl_1798366835633_15f3",
      agents: Object.entries(ids).map(([name, id]) => ({
        id,
        sessionId: id,
        name,
        kind: "worker" as const,
        role: "worker",
        status: "completed" as const,
        todoItems: [],
        todoCompleted: 0,
        todoTotal: 0,
        filesTouched: [],
      })),
      messages: [],
      planItems: [],
      hasActiveWork: false,
      updatedAtMs: 1,
    };
    const statesOf = (raw: Record<string, unknown>) =>
      mergeSwarmActivityIntoSharedState(normalizeRustSwarmStatus(raw).swarm, activity)!
        .agents.filter((agent) => agent.hasLeft)
        .map((agent) => [agent.name, agent.state, agent.canResume]);
    const expected = [
      ["stopped", "stopped", false],
      ["done", "completed", false],
      ["busy", "stopped", false],
    ];
    expect(statesOf(team({ board }))).toEqual(expected);
    // The engine only keeps its last events.
    expect(statesOf(team())).toEqual(expected);
    // Somebody has opened its chat again.
    expect(statesOf(team({ board: [event(ids.busy, 70_000, { type: "member_change", action: "joined" })] }))).toHaveLength(2);
    // The card in the chat says the same.
    const { mergedLatestSwarmActivity } = deriveChatSwarmState({
      turns: [{ swarmActivity: activity }],
      sessionSnapshot: readSwarmSnapshot({ ...team(), members: team().swarms[0]!.members }),
      pushMessages: [],
    });
    expect(mergedLatestSwarmActivity!.agents.find((agent) => agent.name === "stopped")!.status).toBe("stopped");
  });

  it("lets a push that is newer than the poll say that an agent is done", () => {
    const base = normalizeRustSwarmStatus(team()).swarm;
    const push = normalizeSwarmPush(
      {
        swarm_id: "s",
        members: [
          { session_id: "session_owl_1798366835633_15f3", friendly_name: "owl", role: "coordinator", status: "ready" },
          {
            session_id: "session_fox_1798366835700_1a2b",
            friendly_name: "fox",
            role: "agent",
            status: "running",
            live_status: { phase: "ready" },
            runtime: { context_tokens: 12_000, context_limit: 200_000 },
          },
          {
            session_id: "session_bat_1798366835800_3c4d",
            friendly_name: "bat",
            role: "agent",
            status: "running",
            live_status: { phase: "running_tool", tool_name: "bash" },
            runtime: { stalled_secs: 700, pending_attention: { kind: "stalled", summary: "No activity" } },
          },
        ],
      },
      "session_owl_1798366835633_15f3",
    )!;
    const at = (updatedAtMs: number) => {
      const live = { ...push, updatedAtMs };
      const merged = mergeSwarmActivityIntoSharedState(base, live, [], live)!;
      return Object.fromEntries(merged.agents.map((agent) => [agent.name, agent]));
    };
    expect(at(base.updatedAtMs! + 1_000).fox).toMatchObject({ state: "completed", contextTokens: 12_000 });
    expect(at(base.updatedAtMs! - 1_000).fox!.state).toBe("running");
    expect(at(base.updatedAtMs! + 1_000).bat).toMatchObject({ state: "running", stalledSecs: 700, attentionKind: "stalled" });
  });

  it("does not take the new state of an agent for its report", () => {
    const said = (seq: number, body: string) => ({
      id: `board-${seq}`,
      seq,
      kind: "report" as const,
      fromId: "session_fox_1798366835700_1a2b",
      fromName: "fox",
      toName: "Main Agent",
      tldr: body,
      body,
      status: "completed" as const,
    });
    const activity = {
      swarmId: "s",
      agents: [],
      messages: [said(4, "Status changed: running -> completed"), said(5, "The login page works.")],
      planItems: [],
      hasActiveWork: false,
      updatedAtMs: 1,
    };
    const { messages } = mergeSwarmActivityIntoSharedState(null, activity)!;
    expect(messages.map((message) => message.kind)).toEqual(["lifecycle", "report"]);
  });
});
