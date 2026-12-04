import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GitChangesBridge } from "../host/bridges/gitChangesBridge.js";
import { resolveTerminalCwdForMessage } from "../host/panel/workspacePanelManager.js";
import {
  isBridgeLockContentionStderr,
  isUnixSocketListening,
  reclaimOrphanedBridgeLock,
} from "../host/runtime/bridgeSocketGuard.js";
import {
  SessionHubCore,
  type SessionHubBridgeLike,
  type SessionHubHostAdapter,
} from "../host/runtime/sessionHubCore.js";

test("S6: GitChangesBridge rejects git flag injection and workspace escapes", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-git-sec-"));
  const workspace = path.join(tmp, "ws");
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret");
  fs.symlinkSync(outside, path.join(workspace, "sym-escape"));

  try {
    const bridge = new GitChangesBridge(() => workspace);
    await assert.rejects(
      () => bridge.checkoutBranch(workspace, "--track"),
      /Invalid Git branch name/i,
    );
    await assert.rejects(
      () => bridge.checkoutBranch(workspace, "-b"),
      /Invalid Git branch name/i,
    );
    await assert.rejects(
      () => bridge.getDiff({ path: "../outside/secret.txt", workingDir: workspace }),
      /escapes/i,
    );
    await assert.rejects(
      () => bridge.getDiff({ path: "sym-escape/secret.txt", workingDir: workspace }),
      /escapes/i,
    );
    await assert.rejects(
      () => bridge.undo({ path: "../outside/secret.txt" }),
      /escapes/i,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("S10: resolveTerminalCwdForMessage blocks absolute and traversal paths outside session worktree", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-cwd-sec-"));
  const worktree = path.join(tmp, "repo");
  const sub = path.join(worktree, "packages");
  fs.mkdirSync(sub, { recursive: true });

  try {
    const lookup = {
      getSessionWorkingDir: () => worktree,
      getSessionWorkingDirForSession: (id: string) =>
        id === "sess_1" ? worktree : undefined,
    };

    const okRel = resolveTerminalCwdForMessage(lookup, {
      sessionId: "sess_1",
      cwd: "packages",
    });
    assert.equal(okRel.ok, true);
    if (okRel.ok) assert.equal(okRel.cwd, sub);

    const blockedAbs = resolveTerminalCwdForMessage(lookup, {
      sessionId: "sess_1",
      cwd: "/etc",
    });
    assert.equal(blockedAbs.ok, false);

    const blockedRel = resolveTerminalCwdForMessage(lookup, {
      sessionId: "sess_1",
      cwd: "../../etc",
    });
    assert.equal(blockedRel.ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("T3: SessionHubCore dispatches telegram via globalRuntimeCommand without creating phantom sessions", async () => {
  let globalCalls = 0;
  let createCalls = 0;
  const fakeControl = {
    capabilities: ["global_runtime_commands", "product_isolation", "product:vscode"],
    globalRuntimeCommand: async (command: string, args: string[]) => {
      globalCalls += 1;
      return {
        session_id: "",
        command,
        data: { linked: false, args },
        message: "ok",
      };
    },
    listSessions: async () => [],
    createSession: async () => {
      createCalls += 1;
      return { session_id: "phantom" };
    },
  };

  const stateMap = new Map<string, unknown>();
  const adapter: SessionHubHostAdapter = {
    workspaceState: {
      get: <T>(key: string, defaultValue?: T) =>
        (stateMap.has(key) ? stateMap.get(key) : defaultValue) as T,
      update: async (key: string, value: unknown) => {
        stateMap.set(key, value);
      },
    },
    getWorkspaceFolders: () => [{ name: "tmp", fsPath: "/tmp" }],
    getDefaultPermissionModeRaw: () => "default",
  };

  const fakeBridge = {
    ensureConnected: async () => fakeControl,
    getStatus: () => ({ state: "connected", capabilities: fakeControl.capabilities }),
    on: () => fakeBridge,
    off: () => fakeBridge,
    getWorkspacePaths: () => ["/tmp"],
  } as unknown as SessionHubBridgeLike;

  const hub = new SessionHubCore(adapter, fakeBridge);
  try {
    const res = await hub.runtimeCommand("telegram", ["status"]);
    assert.equal(globalCalls, 1);
    assert.equal(createCalls, 0);
    assert.equal(res.command, "telegram");
  } finally {
    hub.dispose();
  }

  // Even when daemon lacks global_runtime_commands, global commands must NEVER spawn phantom sessions.
  const legacyControl = {
    capabilities: ["capabilities_v1"],
    listSessions: async () => [],
    createSession: async () => {
      createCalls += 1;
      return { session_id: "phantom" };
    },
  };
  const legacyBridge = {
    ensureConnected: async () => legacyControl,
    getStatus: () => ({ state: "connected", capabilities: legacyControl.capabilities }),
    on: () => legacyBridge,
    off: () => legacyBridge,
    getWorkspacePaths: () => ["/tmp"],
  } as unknown as SessionHubBridgeLike;

  const legacyHub = new SessionHubCore(adapter, legacyBridge);
  try {
    await assert.rejects(
      () => legacyHub.runtimeCommand("telegram", ["status"]),
      /global_runtime_commands/i,
    );
    assert.equal(createCalls, 0);
  } finally {
    legacyHub.dispose();
  }
});

test(
  "BridgeSocketGuard detects live Unix listeners, never reclaims live sockets, and reclaims orphaned dead-socket lock holders",
  { skip: process.platform === "win32" },
  async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-sock-guard-"));
    const liveSocket = path.join(tmp, "live-api.sock");
    const deadSocket = path.join(tmp, "dead-api.sock");
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(liveSocket, resolve));

    const orphanScript = path.join(tmp, "orphan.mjs");
    fs.writeFileSync(orphanScript, "setInterval(() => {}, 1000);\n", {
      mode: 0o700,
    });
    const orphan = spawn(
      process.execPath,
      [orphanScript, "api-bridge", "--api-socket", deadSocket],
      { stdio: "ignore" },
    );

    try {
      assert.equal(
        isBridgeLockContentionStderr(
          0,
          "Starting server...\nharness API bridge: another bridge already owns /tmp/x.sock; exiting",
        ),
        true,
      );
      assert.equal(
        isBridgeLockContentionStderr(
          1,
          "harness API bridge: lock /tmp/x.lock is held by pid 123 but socket /tmp/x.sock is unreachable",
        ),
        true,
      );

      assert.equal(await isUnixSocketListening(liveSocket), true);
      assert.equal(await isUnixSocketListening(deadSocket), false);

      // Must NEVER disturb a live listening bridge.
      assert.equal(await reclaimOrphanedBridgeLock(liveSocket), false);
      assert.equal(fs.existsSync(liveSocket), true);

      // Orphaned dead-socket lock holder (even with 0-byte legacy lock file) is reclaimed cleanly.
      fs.writeFileSync(path.join(tmp, "dead-api.lock"), "");
      const reclaimed = await reclaimOrphanedBridgeLock(deadSocket);
      assert.equal(reclaimed, true);
      assert.ok(orphan.pid);
      let alive = false;
      try {
        process.kill(orphan.pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
      assert.equal(alive, false);
    } finally {
      try {
        orphan.kill("SIGKILL");
      } catch {
        // already dead
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
