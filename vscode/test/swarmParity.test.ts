import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { mapRawSwarmStatus } from "../host/runtime/featureRouters.js";
import {
  parseHostToWebviewMessage,
  parseWebviewToHostMessage,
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
