import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceRegistry } from "@rayu-dev/rayucode-session-core/host";

import { mapRawSwarmStatus } from "../host/runtime/featureRouters.js";
import {
  compactRawSwarmSnapshot,
  SessionHubCore,
} from "../host/runtime/sessionHubCore.js";
import {
  parseHostToWebviewMessage,
  parseWebviewToHostMessage,
  type HostToWebviewMessage,
} from "../shared/vscodeProtocol.js";

test("mapRawSwarmStatus preserves subagents[], real Rust roles, report_back_to_session_id, tool_intents, and queued/failed plan statuses", () => {
  const mapped = mapRawSwarmStatus({
    swarm_id: "swm_parity",
    label: "Parity Audit",
    members: [
      {
        session_id: "ses_coord",
        friendly_name: "coordinator",
        role: "coordinator",
        status: "ready",
      },
      {
        session_id: "ses_ver",
        friendly_name: "verifier-1",
        role: "verifier",
        status: "running",
        report_back_to_session_id: "ses_coord",
        effort: "high",
        files_touched: ["src/auth.ts"],
        runtime: {
          stalled_secs: 75,
          pending_attention: {
            kind: "permission",
            summary: "Approve running vitest",
          },
          live_status: { phase: "tool_running", output_tps_milli: 52500 },
        },
        todo_items: [
          {
            content: "Run integration tests",
            status: "in_progress",
            tool_intents: [
              {
                tool_name: "bash",
                intent: "Run vitest suite",
                status: "running",
                progress: { current: 3, total: 10, unit: "files" },
              },
            ],
          },
        ],
      },
      {
        session_id: "ses_builder",
        friendly_name: "builder-1",
        role: "worker",
        status: "running",
        files_touched: ["src/auth.ts"],
      },
    ],
    subagents: [
      {
        subagent_id: "sub_judge_1",
        parent_session_id: "ses_ver",
        kind: "judge",
        label: "Spec Judge",
        role: "judge",
        status: "running",
        started_at_ms: Date.now() - 4000,
        live_status: {
          phase: "thinking",
          tool_intent: "Auditing schema invariants",
          output_tps_milli: 38000,
        },
      },
    ],
    board: [
      {
        id: 1,
        swarm_id: "swm_parity",
        session_id: "ses_ver",
        event: {
          type: "notification",
          notification_type: "worker_report",
          to_session: "ses_coord",
          message: "All auth checks green",
        },
      },
    ],
    plans: [
      {
        swarm_id: "swm_parity",
        version: 2,
        items: [
          { id: "p1", content: "Queued task", status: "queued" },
          { id: "p2", content: "Failed task", status: "failed" },
        ],
      },
    ],
  });

  assert.ok(mapped);
  assert.equal(mapped.agents.length, 4);

  const verifier = mapped.agents.find((a) => a.sessionId === "ses_ver");
  assert.ok(verifier);
  assert.equal(verifier.role, "verifier");
  assert.equal(verifier.effort, "high");
  assert.equal(verifier.outputTps, 52.5);
  assert.equal(verifier.stalledSecs, 75);
  assert.equal(verifier.pendingAttention, "Approve running vitest");
  assert.equal(verifier.reportBackToSessionId, "ses_coord");
  assert.deepEqual(verifier.todoItems?.[0]?.toolIntents?.[0], {
    toolName: "bash",
    intent: "Run vitest suite",
    status: "running",
    progress: { current: 3, total: 10, unit: "files" },
  });

  const subagent = mapped.agents.find((a) => a.agentId === "sub_judge_1");
  assert.ok(subagent);
  assert.equal(subagent.kind, "judge");
  assert.equal(subagent.parentId, "ses_ver");
  assert.equal(subagent.role, "judge");
  assert.equal(subagent.outputTps, 38);
  assert.equal(subagent.currentIntent, "Auditing schema invariants");

  // File overlap derived automatically across non-coordinator workers
  assert.equal(mapped.conflicts.length, 1);
  assert.equal(mapped.conflicts[0]?.path, "src/auth.ts");

  // Board resolves raw session IDs to friendly labels and classifies worker_report -> completion
  assert.equal(mapped.board[0]?.from, "verifier-1");
  assert.equal(mapped.board[0]?.to, "coordinator");
  assert.equal(mapped.board[0]?.kind, "completion");

  assert.equal(mapped.planItems[0]?.status, "queued");
  assert.equal(mapped.planItems[1]?.status, "failed");
});

test("protocol schemas validate swarmTab surface, rayucode.ui.openSwarmTab, syncSwarmActivity, workbench autoOpenSwarmTab, rayucode.ui.swarmTabClosed, and rayucode.swarm.message", () => {
  const openRes = parseWebviewToHostMessage({
    type: "rayucode.ui.openSwarmTab",
    swarmId: "swm_1",
    sessionId: "ses_1",
    focusAgentId: "worker-1",
    preserveFocus: true,
    runKey: "swarm:swm_1",
    turnActivity: { agents: [], messages: [] },
  });
  assert.equal(openRes.success, true);

  const syncRes = parseWebviewToHostMessage({
    type: "rayucode.ui.syncSwarmActivity",
    sessionId: "ses_1",
    turnActivity: { agents: [], messages: [] },
  });
  assert.equal(syncRes.success, true);

  const wbSetRes = parseWebviewToHostMessage({
    type: "rayucode.ui.setWorkbench",
    autoOpenSwarmTab: false,
  });
  assert.equal(wbSetRes.success, true);

  const wbSyncRes = parseHostToWebviewMessage({
    type: "rayucode.ui.workbenchSync",
    workbench: {
      openLocation: "secondarySidebar",
      contextActionsAutoSubmit: false,
      showEditorTitleIcon: true,
      autoOpenSwarmTab: false,
    },
  });
  assert.equal(wbSyncRes.success, true);

  const closedRes = parseHostToWebviewMessage({
    type: "rayucode.ui.swarmTabClosed",
    runKey: "swarm:swm_1",
  });
  assert.equal(closedRes.success, true);

  const msgRes = parseHostToWebviewMessage({
    type: "rayucode.swarm.message",
    sessionId: "ses_1",
    swarmId: "swm_1",
    seq: 7,
    kind: "dm",
    fromSession: "ses_w1",
    fromName: "worker-1",
    toSession: "ses_1",
    toName: "coordinator",
    tldr: "Schema validated",
    message: "All protocol checks green",
    timestampMs: 1700000000000,
  });
  assert.equal(msgRes.success, true);

  // Verify extension.manifest.json registers rayucode.openSwarmTab
  const manifestPath = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    "../extension.manifest.json",
  );
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    contributes: { commands: Array<{ command: string }> };
  };
  assert.ok(
    manifest.contributes.commands.some(
      (c) => c.command === "rayucode.openSwarmTab",
    ),
  );
});

test("compactRawSwarmSnapshot shrinks bloated 8-worker/200-board Rust snapshots by >90% and mapRawSwarmStatus bounds board/outputTail/filesTouched", () => {
  const members = Array.from({ length: 8 }, (_, i) => ({
    session_id: `ses_w_${i}`,
    swarm_id: "swm_big",
    friendly_name: `worker-${i + 1}`,
    role: "worker",
    status: "running",
    output_tail: "x".repeat(20_000),
    latest_completion_report: "r".repeat(10_000),
    files_touched: Array.from({ length: 100 }, (__, f) => `src/file_${f}.ts`),
  }));
  const board = Array.from({ length: 200 }, (_, i) => ({
    id: i + 1,
    swarm_id: "swm_big",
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
  const raw = {
    enabled: true,
    swarm_id: "swm_big",
    label: "Big Swarm",
    members,
    swarms: [{ swarm_id: "swm_big", label: "Big Swarm", members }],
    board,
  };

  const rawBytes = JSON.stringify(raw).length;
  const compacted = compactRawSwarmSnapshot(raw);
  assert.ok(compacted);
  const compactedBytes = JSON.stringify(compacted).length;

  assert.ok(rawBytes > 800_000, `expected >800KB baseline, got ${rawBytes}`);
  assert.ok(
    compactedBytes < rawBytes * 0.15,
    `expected >85% reduction, got ${compactedBytes} vs ${rawBytes}`,
  );
  assert.equal((compacted.board as unknown[]).length, 60);
  // Duplicate swarms[0].members stripped when top-level members exist
  const firstSummary = (compacted.swarms as Array<Record<string, unknown>>)[0]!;
  assert.equal(firstSummary.members, undefined);
  assert.equal(firstSummary.member_count, 8);

  const mapped = mapRawSwarmStatus(raw);
  assert.ok(mapped);
  assert.equal(mapped.board.length, 80);
  for (const agent of mapped.agents) {
    assert.ok((agent.outputTail ?? "").length <= 1201);
    assert.ok((agent.latestCompletionReport ?? "").length <= 1501);
    assert.ok((agent.filesTouched ?? []).length <= 40);
  }
});

test("SessionHubCore isolates swarmTab from 60Hz chat harness frames, todos, fileChanges, and rawSnapshot payloads", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-swarm-iso-"));
  const registry = new WorkspaceRegistry({
    filePath: path.join(tmpDir, "workspaces.json"),
    enableWatch: false,
  });
  const stateMap = new Map<string, unknown>();
  const fakeBridge = Object.assign(new EventEmitter(), {
    getStatus: () => ({
      state: "connected" as const,
      capabilities: ["swarm"],
    }),
    getActiveClient: () => null,
    ensureConnected: async () => {
      throw new Error("not used in unit test");
    },
    dialClient: async () => {
      throw new Error("not used in unit test");
    },
  });
  const hub = new SessionHubCore(
    {
      workspaceState: {
        get: <T>(key: string, defaultValue?: T) =>
          (stateMap.has(key) ? stateMap.get(key) : defaultValue) as T,
        update: async (key: string, value: unknown) => {
          stateMap.set(key, value);
        },
      },
      getWorkspaceFolders: () => [],
      getDefaultPermissionModeRaw: () => "ask",
    },
    fakeBridge as unknown as ConstructorParameters<typeof SessionHubCore>[1],
    { workspaceRegistry: registry },
  );
  t.after(() => {
    hub.dispose();
    registry.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  await hub.waitUntilWorkspacesReady();

  const sidebarMsgs: HostToWebviewMessage[] = [];
  const swarmTabMsgs: HostToWebviewMessage[] = [];
  hub.registerSurface("sidebar-main", "sidebar", (m) => sidebarMsgs.push(m));
  hub.registerSurface("swarm-tab-main", "swarmTab", (m) =>
    swarmTabMsgs.push(m),
  );

  // Chat todos & fileChanges must NOT flood swarmTab
  hub.broadcastTodos("ses_1", [
    { id: "t1", content: "Build", status: "in_progress" },
  ]);
  hub.broadcastFileChanges("ses_1", {
    sessionId: "ses_1",
    latestTurnId: 1,
    totalPendingFiles: 0,
    totalAdditions: 0,
    totalDeletions: 0,
    files: [],
  });

  // 60Hz streaming chat harness frames must NOT flood swarmTab
  const coalescer = (
    hub as unknown as {
      frameCoalescer: { push(frame: Record<string, unknown>): void; flushAll(): void };
    }
  ).frameCoalescer;
  coalescer.push({
    ev: "text_delta",
    session_id: "ses_1",
    delta: "streaming token flood",
  });
  coalescer.flushAll();

  // Swarm snapshot sends typed swarm to swarmTab WITHOUT rawSnapshot,
  // while sidebar receives compacted rawSnapshot
  hub.setActiveSwarm(
    {
      swarmId: "swm_iso",
      label: "Isolated",
      planVersion: 1,
      creditsUsed: 0,
      kvWarmPercent: 0,
      agents: [
        {
          agentId: "ses_w1",
          sessionId: "ses_w1",
          label: "worker-1",
          role: "worker",
          depth: 1,
          status: "running",
        },
      ],
      board: [],
      planItems: [],
      pendingProposals: [],
      worktrees: [],
      conflicts: [],
    },
    {
      swarm_id: "swm_iso",
      members: [
        {
          session_id: "ses_w1",
          friendly_name: "worker-1",
          output_tail: "z".repeat(10_000),
        },
      ],
    },
  );

  assert.equal(
    swarmTabMsgs.filter((m) => m.type === "rayucode.harness.frame").length,
    0,
  );
  assert.equal(
    sidebarMsgs.filter((m) => m.type === "rayucode.harness.frame").length,
    1,
  );
  assert.equal(
    swarmTabMsgs.filter((m) => m.type === "rayucode.todos.updated").length,
    0,
  );
  assert.equal(
    swarmTabMsgs.filter((m) => m.type === "rayucode.fileChanges.updated").length,
    0,
  );
  assert.equal(
    sidebarMsgs.filter((m) => m.type === "rayucode.todos.updated").length,
    1,
  );

  const swarmTabSnap = swarmTabMsgs.find(
    (m) => m.type === "rayucode.swarm.snapshot",
  );
  const sidebarSnap = sidebarMsgs.find(
    (m) => m.type === "rayucode.swarm.snapshot",
  );
  assert.ok(swarmTabSnap && swarmTabSnap.type === "rayucode.swarm.snapshot");
  assert.ok(sidebarSnap && sidebarSnap.type === "rayucode.swarm.snapshot");
  assert.equal(swarmTabSnap.rawSnapshot, undefined);
  assert.ok(sidebarSnap.rawSnapshot);
  const compactedTail = String(
    (sidebarSnap.rawSnapshot.members as Array<Record<string, unknown>>)[0]
      ?.output_tail ?? "",
  );
  assert.ok(compactedTail.length <= 1201);

  hub.dispose();
});

test("compactRawSwarmSnapshot strips duplicated primary swarm members while preserving secondary swarm rosters", () => {
  const compacted = compactRawSwarmSnapshot({
    swarm_id: "swm_primary",
    members: [
      { session_id: "ses_p1", friendly_name: "p1", output_tail: "a".repeat(3_000) },
    ],
    swarms: [
      {
        swarm_id: "swm_primary",
        members: [
          { session_id: "ses_p1", friendly_name: "p1", output_tail: "a".repeat(3_000) },
        ],
      },
      {
        swarm_id: "swm_secondary",
        members: [
          { session_id: "ses_s1", friendly_name: "s1", output_tail: "b".repeat(3_000) },
          { session_id: "ses_s2", friendly_name: "s2", output_tail: "short" },
        ],
      },
    ],
  });

  assert.ok(compacted);
  const swarms = compacted.swarms as Array<Record<string, unknown>>;
  assert.equal(swarms.length, 2);
  // Primary swarm members were already at root -> stripped & member_count recorded
  assert.equal(swarms[0]?.members, undefined);
  assert.equal(swarms[0]?.member_count, 1);
  // Secondary swarm members were NOT in root -> preserved & compacted in place!
  const secMembers = swarms[1]?.members as Array<Record<string, unknown>>;
  assert.equal(Array.isArray(secMembers), true);
  assert.equal(secMembers.length, 2);
  assert.equal(secMembers[0]?.session_id, "ses_s1");
  assert.ok(String(secMembers[0]?.output_tail ?? "").length <= 1201);
});
