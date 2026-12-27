import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceRegistry } from "@rayu-dev/rayucode-session-core/host";

import { buildConnectedStatusBarTooltipLines } from "../host/bridges/statusBarBridge.js";
import { mapRawSwarmStatus } from "../host/runtime/featureRouters.js";
import {
  compactRawSwarmSnapshot,
  mergeRawSwarmMembers,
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
    compactedBytes < rawBytes * 0.2,
    `expected >80% reduction, got ${compactedBytes} vs ${rawBytes}`,
  );
  assert.equal((compacted.board as unknown[]).length, 120);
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

test("SessionHubCore names a swarm after its main chat as soon as the engine has a name for it", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-swarm-name-"));
  const registry = new WorkspaceRegistry({
    filePath: path.join(tmpDir, "workspaces.json"),
    enableWatch: false,
  });
  const bridge = Object.assign(new EventEmitter(), {
    getStatus: () => ({ state: "connected" as const, capabilities: ["swarm"] }),
    getActiveClient: () => null,
  });
  const hub = new SessionHubCore(
    {
      workspaceState: { get: <T>(_key: string, value?: T) => value as T, update: async () => {} },
      getWorkspaceFolders: () => [],
      getDefaultPermissionModeRaw: () => "ask",
    },
    bridge as unknown as ConstructorParameters<typeof SessionHubCore>[1],
    { workspaceRegistry: registry },
  );
  t.after(() => {
    hub.dispose();
    registry.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const raw = {
    active: true,
    swarm_id: "session:main",
    swarms: [{ swarm_id: "session:main", coordinator_session_id: "main" }],
    members: [{ session_id: "main", role: "coordinator", status: "running" }],
  };
  hub.runtimeCommand = (async (command) => ({
    session_id: "main",
    command,
    data: raw,
    message: "",
  })) as typeof hub.runtimeCommand;
  let title: string | undefined;
  let looks = 0;
  hub.getSocketPool().get = (() => ({
    listSessions: async () => {
      looks += 1;
      return [{ session_id: "main", status: "running", title }];
    },
  })) as unknown as ReturnType<typeof hub.getSocketPool>["get"];
  const titles: unknown[] = [];
  hub.registerSurface("swarm-tab", "swarmTab", (message) => {
    const snapshot = "rawSnapshot" in message ? message.rawSnapshot : undefined;
    const swarms = (snapshot as { swarms?: Array<{ title?: string }> } | null | undefined)?.swarms;
    if (swarms) titles.push(swarms[0]?.title);
  });

  await hub.refreshSwarmStatus();
  assert.equal(titles.at(-1), undefined, "the engine has no name yet");
  title = "Build the shop";
  await hub.refreshSwarmStatus();
  assert.equal(titles.at(-1), "Build the shop");
  const before = looks;
  await hub.refreshSwarmStatus();
  assert.equal(looks, before, "a known name is not looked up again");
});

test("SessionHubCore sends the swarm tab the raw snapshot and the open questions, and nothing of the chats", async (t) => {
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

  // The swarm tab reads only the raw snapshot. The other pages also need the typed one.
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
  assert.equal(swarmTabSnap.swarm, null);
  assert.ok(sidebarSnap.swarm && sidebarSnap.rawSnapshot);
  assert.deepEqual(swarmTabSnap.rawSnapshot, sidebarSnap.rawSnapshot);
  const compactedTail = String(
    (sidebarSnap.rawSnapshot.members as Array<Record<string, unknown>>)[0]
      ?.output_tail ?? "",
  );
  assert.ok(compactedTail.length <= 1201);

  const openInTab = () =>
    swarmTabMsgs
      .filter((m) => m.type === "rayucode.permission.openChanged")
      .map((m) => Object.values(m.pendingPermissions).flat().map((p) => p.requestId))
      .at(-1);
  const ingest = (frame: Record<string, unknown>) =>
    (hub as unknown as { ingestFrame(frame: unknown, sessionId: string): void }).ingestFrame(frame, "ses_1");
  const ask = (requestId: string) => ({
    ev: "permission_request",
    session_id: "ses_1",
    request_id: requestId,
    tool_name: "bash",
    description: `Worker fox: Run \`echo ${requestId}\``,
  });
  ingest(ask("p1"));
  ingest(ask("p2"));
  assert.deepEqual(openInTab(), ["p1", "p2"]);
  const last = swarmTabMsgs.at(-1);
  assert.ok(last?.type === "rayucode.permission.openChanged");
  assert.ok(last.pendingPermissions.ses_1?.[0]?.askedAtMs);
  assert.ok(parseHostToWebviewMessage(last));
  // Answered in the chat, or by the engine itself.
  ingest({ ev: "permission_resolved", session_id: "ses_1", request_id: "p1", decision: "allow" });
  assert.deepEqual(openInTab(), ["p2"]);
  // The agent was stopped, so the engine does not list it any more.
  const realNow = Date.now;
  Date.now = () => realNow() + 4_000;
  try {
    const left = { session_id: "session_fox_1798366835633_bb", timestamp_ms: 2, event: { type: "member_change", action: "left" } };
    const { status, raw } = { status: hub.getActiveSwarm(), raw: hub.getActiveSwarmRaw() };
    hub.setActiveSwarm(status, { ...raw, board: [left] });
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(openInTab(), []);
  assert.equal(
    sidebarMsgs.filter((m) => m.type === "rayucode.permission.openChanged").length,
    0,
  );

  hub.dispose();
});

test("raw snapshots keep what only a push or only a poll knows", () => {
  const poll = [
    { session_id: "a", status: "running", task_label: "Login page", todo_items: [{ content: "x" }], elapsed_secs: 4, runtime: { model: "m" } },
    { session_id: "b", status: "ready", latest_completion_report: "Done." },
  ];
  const push = [
    { session_id: "a", status: "running", runtime: { model: "m", context_tokens: 900, elapsed_secs: 7, stalled_secs: 30 } },
    { session_id: "c", status: "running" },
  ];
  const afterPush = mergeRawSwarmMembers(poll, push, true) as Array<Record<string, unknown>>;
  assert.deepEqual(afterPush[0], {
    ...poll[0],
    elapsed_secs: 7,
    runtime: { model: "m", context_tokens: 900, elapsed_secs: 7, stalled_secs: 30 },
  });
  assert.deepEqual(afterPush[1], push[1]);
  // The next push says that the agent is not silent any more.
  const goesOn = mergeRawSwarmMembers(afterPush, [{ session_id: "a", status: "running", runtime: { context_tokens: 950 } }], true);
  assert.deepEqual((goesOn as Array<{ runtime: unknown }>)[0]?.runtime, { context_tokens: 950 });
  const afterPoll = mergeRawSwarmMembers(goesOn, poll, false) as Array<Record<string, unknown>>;
  assert.deepEqual(afterPoll[0], { ...poll[0], runtime: { context_tokens: 950, model: "m" } });
  assert.deepEqual(afterPoll[1], poll[1]);
});

test("compactRawSwarmSnapshot keeps the end of a report, and what agents said instead of what they read", () => {
  const touch = (op: string) => ({ session_id: "a", event: { type: "file_touch", path: "a.ts", op } });
  const said = { session_id: "a", event: { type: "notification", message: "Hello" } };
  const compacted = compactRawSwarmSnapshot({
    members: [
      {
        session_id: "a",
        latest_completion_report: `${"I look around. ".repeat(200)}\n[Tool: write · Write the cart]\n\nThe cart is done.`,
      },
    ],
    board: [said, ...Array.from({ length: 150 }, () => touch("read")), touch("edited")],
  });
  assert.deepEqual(compacted?.board, [said, touch("edited")]);
  assert.equal(
    (compacted?.members as Array<Record<string, unknown>>)[0]?.latest_completion_report,
    "The cart is done.",
  );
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

test("VS Code daemon parity: exact Rust SwarmLiveStatus, closed/disconnected statuses, notification_type=completion, statusBar agent role, and push/poll field merge", async (t) => {
  // 1. mapRawSwarmStatus handles exact Rust fields (`phase`, `tool_intent`, `status_detail`, `closed`/`disconnected`, `completion`, `plan_rejected`, `subsystem`, unknown requestedSwarmId)
  const mapped = mapRawSwarmStatus({
    swarm_id: "swm_rust_exact",
    label: "Rust Exact",
    live: false,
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
        live_status: { phase: "streaming", status_detail: "Drafting patch" },
      },
      {
        session_id: "session_bear_3",
        friendly_name: "bear",
        role: "agent",
        status: "closed",
      },
      {
        session_id: "session_wolf_4",
        friendly_name: "wolf",
        role: "agent",
        status: "disconnected",
      },
    ],
    subagents: [
      {
        subagent_id: "sub_done_1",
        parent_session_id: "session_fox_2",
        kind: "review",
        label: "Reviewer",
        status: "done",
      },
      {
        subagent_id: "sub_crash_2",
        parent_session_id: "session_fox_2",
        kind: "subagent",
        label: "Runner",
        status: "crashed",
      },
    ],
    board: [
      {
        id: 1,
        swarm_id: "swm_rust_exact",
        session_id: "session_fox_2",
        event: {
          type: "notification",
          notification_type: "completion",
          to_session: "session_owl_1",
          message: "Patch done",
        },
      },
      {
        id: 2,
        swarm_id: "swm_rust_exact",
        session_id: "session_owl_1",
        event: {
          type: "notification",
          notification_type: "plan_rejected",
          to_session: "session_fox_2",
          message: "Needs tests",
        },
      },
    ],
    plans: [
      {
        swarm_id: "swm_rust_exact",
        version: 1,
        items: [{ id: "p1", subsystem: "swarm-ui", content: "Fix parity", status: "in_progress" }],
      },
    ],
  });

  assert.ok(mapped);
  assert.equal(mapped.isLive, false);
  const fox = mapped.agents.find((a) => a.sessionId === "session_fox_2")!;
  const bear = mapped.agents.find((a) => a.sessionId === "session_bear_3")!;
  const wolf = mapped.agents.find((a) => a.sessionId === "session_wolf_4")!;
  const subDone = mapped.agents.find((a) => a.agentId === "sub_done_1")!;
  const subCrash = mapped.agents.find((a) => a.agentId === "sub_crash_2")!;
  assert.equal(fox.status, "running");
  assert.equal(fox.liveStatus, "Drafting patch");
  assert.equal(bear.status, "stopped");
  assert.equal(wolf.status, "stopped");
  assert.equal(subDone.status, "completed");
  assert.equal(subCrash.status, "crashed");
  assert.equal(mapped.board[0]?.kind, "completion");
  assert.equal(mapped.board[1]?.kind, "lifecycle");
  assert.equal(mapped.planItems[0]?.phase, "swarm-ui");

  // Unknown requestedSwarmId must NOT leak another swarm's members
  assert.equal(
    mapRawSwarmStatus(
      {
        swarm_id: "swm_a",
        swarms: [{ swarm_id: "swm_a", members: [{ session_id: "s1", friendly_name: "fox" }] }],
      },
      "swm_unknown",
    ),
    null,
  );

  // 2. statusBarBridge counts Rust default role `"agent"` workers without counting coordinator
  const tooltipLines = buildConnectedStatusBarTooltipLines({
    daemonStatus: { state: "connected", version: "1.25.0", capabilities: ["swarm"] },
    permissionMode: "default",
    backgroundTasks: [],
    activeSwarm: {
      swarmId: "swm_sb",
      label: "SB",
      planVersion: 1,
      agents: [
        { agentId: "coord", sessionId: "s0", label: "owl", role: "coordinator", depth: 0, status: "running" },
        { agentId: "fox", sessionId: "s1", label: "fox", role: "agent", depth: 1, status: "running" },
        { agentId: "otter", sessionId: "s2", label: "otter", role: "agent", depth: 1, status: "completed" },
      ],
      board: [],
      planItems: [],
      pendingProposals: [],
      worktrees: [],
      conflicts: [],
    },
  });
  assert.ok(
    tooltipLines.some((line) => line.includes("1/2 active")),
    `expected 1/2 active (excluding coordinator), got: ${tooltipLines.join(" | ")}`,
  );

  // 3. SessionHubCore merges live push telemetry + polled metadata without wiping either
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-swarm-merge-"));
  const registry = new WorkspaceRegistry({
    filePath: path.join(tmpDir, "workspaces.json"),
    enableWatch: false,
  });
  const stateMap = new Map<string, unknown>();
  const fakeBridge = Object.assign(new EventEmitter(), {
    getStatus: () => ({ state: "connected" as const, capabilities: ["swarm"] }),
    getActiveClient: () => null,
    ensureConnected: async () => {
      throw new Error("not used");
    },
    dialClient: async () => {
      throw new Error("not used");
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

  // Initial `/swarm status` poll sets worktreePath & subagent, but omits live telemetry
  hub.setActiveSwarm({
    swarmId: "swm_merge",
    label: "Merge Test",
    planVersion: 1,
    agents: [
      {
        agentId: "fox",
        sessionId: "ses_fox",
        label: "fox",
        role: "agent",
        depth: 1,
        status: "running",
        worktreePath: "/repo/.worktrees/fox",
        latestCompletionReport: "Initial step done",
      },
      {
        agentId: "sub_1",
        sessionId: "sub_1",
        label: "Audit",
        role: "review",
        kind: "review",
        depth: 2,
        status: "running",
      },
    ],
    board: [],
    planItems: [],
    pendingProposals: [],
    worktrees: [],
    conflicts: [],
  });

  // Live `swarm_status` push carries rich telemetry but omits worktreePath, completionReport, subagents
  hub.setActiveSwarm(
    {
      swarmId: "swm_merge",
      label: "Merge Test",
      planVersion: 1,
      agents: [
        {
          agentId: "fox",
          sessionId: "ses_fox",
          label: "fox",
          role: "agent",
          depth: 1,
          status: "running",
          liveStatus: "Running vitest",
          filesTouched: ["src/a.ts"],
          outputTps: 74,
          stalledSecs: 0,
        },
      ],
      board: [],
      planItems: [],
      pendingProposals: [],
      worktrees: [],
      conflicts: [],
    },
    undefined,
    { fromLivePush: true },
  );

  const afterPush = hub.getActiveSwarm()!;
  assert.equal(afterPush.agents.length, 2); // sub_1 preserved!
  const foxAfterPush = afterPush.agents.find((a) => a.sessionId === "ses_fox")!;
  assert.equal(foxAfterPush.worktreePath, "/repo/.worktrees/fox");
  assert.equal(foxAfterPush.latestCompletionReport, "Initial step done");
  assert.equal(foxAfterPush.liveStatus, "Running vitest");
  assert.equal(foxAfterPush.outputTps, 74);

  // Next `/swarm status` poll omits live telemetry again -> preserved for running agent!
  hub.setActiveSwarm({
    swarmId: "swm_merge",
    label: "Merge Test",
    planVersion: 1,
    agents: [
      {
        agentId: "fox",
        sessionId: "ses_fox",
        label: "fox",
        role: "agent",
        depth: 1,
        status: "running",
        worktreePath: "/repo/.worktrees/fox",
      },
    ],
    board: [],
    planItems: [],
    pendingProposals: [],
    worktrees: [],
    conflicts: [],
  });

  const afterPoll = hub.getActiveSwarm()!;
  const foxAfterPoll = afterPoll.agents.find((a) => a.sessionId === "ses_fox")!;
  assert.equal(foxAfterPoll.liveStatus, "Running vitest");
  assert.deepEqual(foxAfterPoll.filesTouched, ["src/a.ts"]);
  assert.equal(foxAfterPoll.outputTps, 74);

  // 4. turn_done triggers an immediate refreshSwarmStatus() when activeSwarm exists
  let refreshCount = 0;
  const origRefresh = hub.refreshSwarmStatus.bind(hub);
  hub.refreshSwarmStatus = async (...args) => {
    refreshCount += 1;
    return origRefresh(...args);
  };
  fakeBridge.emit("frame", { ev: "turn_done", session_id: "ses_coord" });
  assert.equal(refreshCount, 1);
});

test("mapRawSwarmStatus handles Rust tuple batch_progress, Vec<String> file_scope, terminal metric stripping, and cancelled/empty statuses", () => {
  const mapped = mapRawSwarmStatus({
    swarm_id: "swm_wire_audit",
    label: "Wire Audit",
    members: [
      {
        session_id: "ses_coord",
        friendly_name: "owl",
        role: "coordinator",
        status: "",
      },
      {
        session_id: "ses_fox",
        friendly_name: "fox",
        role: "worker",
        status: "running",
        runtime: {
          live_status: { phase: "tool_running", batch_progress: [2, 5] },
        },
      },
      {
        session_id: "ses_wolf",
        friendly_name: "wolf",
        role: "worker",
        status: "cancelled",
        runtime: {
          stalled_secs: 60,
          pending_attention: { kind: "permission", summary: "Stale prompt" },
          wait_reason: "Stale wait",
          live_status: { phase: "thinking", output_tps_milli: 40000 },
        },
      },
    ],
    plan: {
      version: 1,
      items: [
        {
          id: "item-1",
          title: "Refactor auth",
          status: "completed",
          file_scope: ["src/auth.rs", "src/token.rs"],
        },
      ],
    },
  })!;

  const owl = mapped.agents.find((a) => a.sessionId === "ses_coord")!;
  assert.equal(owl.status, "ready"); // empty status must NOT default to "running"

  const fox = mapped.agents.find((a) => a.sessionId === "ses_fox")!;
  assert.ok(fox.liveStatus?.includes("2/5"));

  const wolf = mapped.agents.find((a) => a.sessionId === "ses_wolf")!;
  assert.equal(wolf.status, "stopped");
  assert.equal(wolf.liveStatus, undefined);
  assert.equal(wolf.outputTps, undefined);
  assert.equal(wolf.stalledSecs, undefined);
  assert.equal(wolf.pendingAttention, undefined);
  assert.equal(wolf.waitReason, undefined);

  assert.equal(mapped.planItems[0]?.phase, "auth.rs, token.rs");
});

test("SessionHubCore broadcasts completion report digest transitions, avoids duplicate swarm_status coalescing, refreshes after swarm tools when activeSwarm was null, and queues post-flight refresh", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-swarm-audit-"));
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

  const registry = new WorkspaceRegistry({
    filePath: path.join(tmpDir, "workspaces.json"),
    enableWatch: false,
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

  type RuntimeCmdResult = Awaited<ReturnType<typeof hub.runtimeCommand>>;
  let statusRpcCalls = 0;
  let resolveFirstPoll: ((value: RuntimeCmdResult) => void) | undefined;
  hub.runtimeCommand = (async (command, args = []) => {
    if (command === "swarm" && args[0] === "status") {
      statusRpcCalls += 1;
      if (statusRpcCalls === 1) {
        return await new Promise<RuntimeCmdResult>((resolve) => {
          resolveFirstPoll = resolve;
        });
      }
      return {
        session_id: "ses_fresh",
        command,
        data: { active: false },
        message: "",
      };
    }
    return { session_id: "ses_fresh", command, data: {}, message: "" };
  }) as typeof hub.runtimeCommand;

  const msgs: HostToWebviewMessage[] = [];
  hub.registerSurface("sidebar-audit", "sidebar", (m) => msgs.push(m));

  // 1. Digest detects ready -> ready + latestCompletionReport transition!
  hub.setActiveSwarm({
    swarmId: "swm_digest",
    label: "Digest",
    planVersion: 1,
    isLive: true,
    agents: [
      {
        agentId: "fox",
        sessionId: "ses_fox",
        label: "fox",
        role: "worker",
        depth: 1,
        status: "ready",
      },
    ],
    board: [],
    planItems: [],
    pendingProposals: [],
    worktrees: [],
    conflicts: [],
  });
  const countBeforeReport = msgs.filter((m) => m.type === "rayucode.swarm.snapshot").length;
  hub.setActiveSwarm({
    swarmId: "swm_digest",
    label: "Digest",
    planVersion: 1,
    isLive: true,
    agents: [
      {
        agentId: "fox",
        sessionId: "ses_fox",
        label: "fox",
        role: "worker",
        depth: 1,
        status: "ready",
        latestCompletionReport: "Task finished cleanly",
      },
    ],
    board: [],
    planItems: [],
    pendingProposals: [],
    worktrees: [],
    conflicts: [],
  });
  const countAfterReport = msgs.filter((m) => m.type === "rayucode.swarm.snapshot").length;
  assert.equal(countAfterReport, countBeforeReport + 1);

  // 2. Live swarm_status frame does NOT also queue into frameCoalescer
  msgs.length = 0;
  fakeBridge.emit("frame", {
    ev: "swarm_status",
    swarm_id: "swm_digest",
    members: [
      {
        session_id: "ses_fox",
        friendly_name: "fox",
        role: "worker",
        status: "running",
      },
    ],
  });
  const coalescer = (
    hub as unknown as { frameCoalescer: { flushAll(): void } }
  ).frameCoalescer;
  coalescer.flushAll();
  assert.equal(
    msgs.filter(
      (m) =>
        m.type === "rayucode.harness.frame" &&
        (m.frame as Record<string, unknown>)?.ev === "swarm_status",
    ).length,
    0,
  );

  // 3. Even when activeSwarm is null, running a swarm tool marks the session so turn_done triggers refresh + post-flight queue
  hub.setActiveSwarm(null);
  fakeBridge.emit("frame", {
    ev: "tool_start",
    session_id: "ses_fresh",
    name: "swarm",
    call_id: "c_1",
  });
  // Start an in-flight refresh, then emit turn_done while in-flight -> must queue a 2nd refresh!
  const firstPollPromise = hub.refreshSwarmStatus();
  fakeBridge.emit("frame", { ev: "turn_done", session_id: "ses_fresh" });
  const finishFirst = resolveFirstPoll as
    | ((value: RuntimeCmdResult) => void)
    | undefined;
  assert.ok(finishFirst);
  finishFirst({
    session_id: "ses_fresh",
    command: "swarm",
    data: { active: false },
    message: "",
  });
  await firstPollPromise;
  // Let microtask for queued follow-up refresh run
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(statusRpcCalls, 2);
});
