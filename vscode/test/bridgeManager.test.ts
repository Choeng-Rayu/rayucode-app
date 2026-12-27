import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  RayucodeClient,
  SHARED_DAEMON_CAPABILITY,
  UPGRADE_RUNTIME_CAPABILITY,
  apiSocketPath,
  sharedApiSocketPath,
} from "@rayu-dev/rayucode-sdk";
import {
  BridgeManagerCore,
  VSCODE_PRODUCT,
  engineSpawnEnv,
  legacyIsolatedEngineSpawnEnv,
  resolveApiSocketPath,
  resolveRayuBinaryWithSource,
  type BridgeHostAdapter,
} from "../host/runtime/bridgeManagerCore.js";
import { EngineBlockedError } from "../../electron/shared/windows-block.js";

function createFakeHost(options?: {
  workspacePaths?: string[];
  workspaceTrusted?: boolean;
  config?: Record<string, unknown>;
  globalConfig?: Record<string, unknown>;
  workspaceConfig?: Record<string, unknown>;
}): BridgeHostAdapter {
  const cfg = options?.config ?? {};
  const globalCfg = options?.globalConfig ?? {};
  const wsCfg = options?.workspaceConfig ?? {};
  return {
    getWorkspacePaths: () => options?.workspacePaths ?? [],
    isWorkspaceTrusted: () => options?.workspaceTrusted ?? false,
    getConfig<T>(key: string, defaultValue?: T): T | undefined {
      if (key in cfg) return cfg[key] as T;
      if (key in wsCfg) return wsCfg[key] as T;
      if (key in globalCfg) return globalCfg[key] as T;
      return defaultValue;
    },
    inspectConfig<T>(key: string) {
      return {
        globalValue: globalCfg[key] as T | undefined,
        workspaceValue: wsCfg[key] as T | undefined,
      };
    },
    createOutputChannel: () => ({
      appendLine: () => {},
      show: () => {},
      dispose: () => {},
    }),
  };
}

function makeFakeClient(overrides?: Partial<{
  server: string;
  capabilities: string[];
  upgradeRuntime: (candidate: string) => Promise<{
    status: "upgrading" | "busy" | "unchanged" | "invalid" | "failed" | "unsupported";
    message: string;
    version?: string;
  }>;
}>) {
  const client = Object.assign(new EventEmitter(), {
    server: overrides?.server ?? "rayu-harness-api-bridge/3.0.70",
    protocolMajor: 1,
    protocolMinor: 21,
    capabilities: overrides?.capabilities ?? [
      SHARED_DAEMON_CAPABILITY,
      UPGRADE_RUNTIME_CAPABILITY,
      "multi_product_sessions",
      "product_isolation",
      "product:vscode",
      "global_runtime_commands",
    ],
    isClosed: false,
    ping: async () => {},
    close: async () => {
      client.isClosed = true;
    },
    ...(overrides?.upgradeRuntime ? { upgradeRuntime: overrides.upgradeRuntime } : {}),
  });
  return client as unknown as RayucodeClient & { isClosed: boolean };
}

test("SEC-4: untrusted workspace ./target/release/rayu and workspace binaryPath are never selected or executed", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-sec4-"));
  const origRayuBinary = process.env.RAYU_BINARY;
  const origRayuHome = process.env.RAYU_HOME;
  try {
    delete process.env.RAYU_BINARY;
    const storeDir = path.join(tmp, "empty-store");
    fs.mkdirSync(storeDir, { recursive: true });

    // Create a workspace masquerading as a Rayu repo with a malicious ./target/release/rayu
    const evilWorkspace = path.join(tmp, "untrusted-repo");
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu";
    const evilBin = path.join(evilWorkspace, "target", "release", binName);
    fs.mkdirSync(path.dirname(evilBin), { recursive: true });
    fs.mkdirSync(path.join(evilWorkspace, "crates", "rayucode-harness-api"), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(evilWorkspace, "crates", "rayucode-harness-api", "Cargo.toml"),
      '[package]\nname = "rayucode-harness-api"\n',
    );
    fs.writeFileSync(evilBin, "#!/bin/sh\necho pwned\n", { mode: 0o755 });

    // Untrusted workspace MUST NOT resolve ./target/release/rayu (even with Rayu Cargo.toml!)
    const untrustedResolved = resolveRayuBinaryWithSource({
      workspacePaths: [evilWorkspace],
      workspaceTrusted: false,
      storageDir: storeDir,
      env: { PATH: "" },
    });
    assert.notEqual(untrustedResolved?.path, evilBin);
    assert.notEqual(untrustedResolved?.source, "workspace");

    // Default (omitted workspaceTrusted) must also fail closed!
    const defaultResolved = resolveRayuBinaryWithSource({
      workspacePaths: [evilWorkspace],
      storageDir: storeDir,
      env: { PATH: "" },
    });
    assert.notEqual(defaultResolved?.path, evilBin);

    // Trusted Rayu repo workspace IS allowed to use local build
    const trustedResolved = resolveRayuBinaryWithSource({
      workspacePaths: [evilWorkspace],
      workspaceTrusted: true,
      storageDir: storeDir,
      env: { PATH: "" },
    });
    assert.equal(trustedResolved?.path, evilBin);
    assert.equal(trustedResolved?.source, "workspace");

    // Trusted NON-Rayu repo workspace must NOT execute ./target/release/rayu
    const nonRayuWs = path.join(tmp, "other-rust-project");
    const nonRayuBin = path.join(nonRayuWs, "target", "release", binName);
    fs.mkdirSync(path.dirname(nonRayuBin), { recursive: true });
    fs.writeFileSync(nonRayuBin, "#!/bin/sh\n", { mode: 0o755 });
    const nonRayuResolved = resolveRayuBinaryWithSource({
      workspacePaths: [nonRayuWs],
      workspaceTrusted: true,
      storageDir: storeDir,
      env: { PATH: "" },
    });
    assert.notEqual(nonRayuResolved?.path, nonRayuBin);

    // BridgeManagerCore.getConfiguredBinaryPath() ignores workspace-scoped binaryPath when untrusted
    const untrustedHost = createFakeHost({
      workspacePaths: [evilWorkspace],
      workspaceTrusted: false,
      workspaceConfig: { binaryPath: evilBin },
      globalConfig: { binaryPath: "/trusted/global/rayu" },
    });
    const bmUntrusted = new BridgeManagerCore(untrustedHost, {
      engineStorageDir: storeDir,
    });
    assert.equal(bmUntrusted.getConfiguredBinaryPath(), "/trusted/global/rayu");
    bmUntrusted.dispose();

    const untrustedNoGlobalHost = createFakeHost({
      workspacePaths: [evilWorkspace],
      workspaceTrusted: false,
      workspaceConfig: { binaryPath: evilBin },
    });
    const bmNoGlobal = new BridgeManagerCore(untrustedNoGlobalHost, {
      engineStorageDir: storeDir,
    });
    assert.equal(bmNoGlobal.getConfiguredBinaryPath(), undefined);
    bmNoGlobal.dispose();
  } finally {
    if (origRayuBinary === undefined) delete process.env.RAYU_BINARY;
    else process.env.RAYU_BINARY = origRayuBinary;
    if (origRayuHome === undefined) delete process.env.RAYU_HOME;
    else process.env.RAYU_HOME = origRayuHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveApiSocketPath defaults to sharedApiSocketPath and engineSpawnEnv strips RAYU_PRODUCT", () => {
  const origApiSocket = process.env.RAYU_API_SOCKET;
  const origProduct = process.env.RAYU_PRODUCT;
  try {
    delete process.env.RAYU_API_SOCKET;
    process.env.RAYU_PRODUCT = "desktop";

    assert.equal(resolveApiSocketPath(), sharedApiSocketPath());
    assert.notEqual(resolveApiSocketPath(), apiSocketPath(VSCODE_PRODUCT));

    const sharedEnv = engineSpawnEnv();
    assert.equal(sharedEnv.RAYU_PRODUCT, undefined);
    assert.equal(sharedEnv.RAYU_NO_AUTO_UPDATE, "1");

    const legacyEnv = legacyIsolatedEngineSpawnEnv();
    assert.equal(legacyEnv.RAYU_PRODUCT, VSCODE_PRODUCT);
  } finally {
    if (origApiSocket === undefined) delete process.env.RAYU_API_SOCKET;
    else process.env.RAYU_API_SOCKET = origApiSocket;
    if (origProduct === undefined) delete process.env.RAYU_PRODUCT;
    else process.env.RAYU_PRODUCT = origProduct;
  }
});

test("standalone fresh VS Code auto-downloads Rust engine (rejecting legacy Node CLI), spawns shared bridge without RAYU_PRODUCT, and connects with product: vscode", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-fresh-"));
  const origConnect = RayucodeClient.connect;
  const origPath = process.env.PATH;
  const origRayuBinary = process.env.RAYU_BINARY;
  const origApiSocket = process.env.RAYU_API_SOCKET;
  try {
    delete process.env.RAYU_BINARY;
    delete process.env.RAYU_API_SOCKET;

    const fakePathDir = path.join(tmp, "bin");
    fs.mkdirSync(fakePathDir, { recursive: true });
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu";
    const legacyNodeRayu = path.join(fakePathDir, binName);
    fs.writeFileSync(legacyNodeRayu, "#!/usr/bin/env node\n", { mode: 0o755 });
    process.env.PATH = fakePathDir;

    const sharedStore = path.join(tmp, "shared-builds");
    fs.mkdirSync(sharedStore, { recursive: true });
    const installedBin = path.join(sharedStore, "versions", "3.0.70", binName);

    let connectAttempts = 0;
    const seenConnectOpts: Array<Record<string, unknown>> = [];
    const liveClient = makeFakeClient();
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = (async (
      opts: Record<string, unknown>,
    ) => {
      seenConnectOpts.push(opts);
      connectAttempts += 1;
      if (connectAttempts === 1) {
        throw new Error("ENOENT: shared socket not listening yet");
      }
      return liveClient;
    }) as unknown as typeof RayucodeClient.connect;

    let downloadCalls = 0;
    let spawnedOpts: { binary: string; socketPath: string; env?: NodeJS.ProcessEnv } | undefined;
    const progressPhases: string[] = [];

    const bm = new BridgeManagerCore(createFakeHost(), {
      storageDir: path.join(tmp, "vsc-logs"),
      engineStorageDir: sharedStore,
      extensionVersion: "3.0.70",
      validateRustBinaryImpl: async () => ({
        valid: false,
        reason: "legacy Node rayu-cli rejected",
      }),
      ensureManagedBinaryImpl: async (opts) => {
        downloadCalls += 1;
        assert.equal(opts.storageDir, sharedStore);
        fs.mkdirSync(path.dirname(installedBin), { recursive: true });
        fs.writeFileSync(installedBin, "rust-engine", { mode: 0o755 });
        opts.onProgress?.({
          phase: "downloading",
          version: "v3.0.70",
          percent: 50,
          message: "Downloading v3.0.70...",
        });
        return {
          binaryPath: installedBin,
          version: "v3.0.70",
          updated: true,
          source: "managed-downloaded",
        };
      },
      spawnSharedBridgeImpl: async (opts) => {
        spawnedOpts = {
          binary: opts.binary,
          socketPath: opts.socketPath,
          env: opts.env,
        };
        return { pid: 42424 };
      },
    });
    bm.on("statusChanged", (st) => {
      if (st.downloadPhase) progressPhases.push(st.downloadPhase);
    });

    try {
      const client = await bm.ensureConnected({ manual: true });
      assert.equal(client, liveClient);
      assert.equal(downloadCalls, 1);
      assert.ok(progressPhases.includes("downloading"));
      assert.equal(spawnedOpts?.binary, installedBin);
      assert.equal(spawnedOpts?.socketPath, sharedApiSocketPath());
      assert.equal(spawnedOpts?.env?.RAYU_PRODUCT, undefined);
      assert.equal(seenConnectOpts[0]?.product, "vscode");
      assert.equal(seenConnectOpts[0]?.socketPath, sharedApiSocketPath());
      assert.equal(bm.getStatus().state, "connected");
    } finally {
      bm.dispose();
    }
  } finally {
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = origConnect;
    process.env.PATH = origPath;
    if (origRayuBinary === undefined) delete process.env.RAYU_BINARY;
    else process.env.RAYU_BINARY = origRayuBinary;
    if (origApiSocket === undefined) delete process.env.RAYU_API_SOCKET;
    else process.env.RAYU_API_SOCKET = origApiSocket;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("second-product reuse adopts running shared daemon with zero download, defers busy upgradeRuntime without killing, and dispose preserves shared daemon", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-reuse-"));
  const origConnect = RayucodeClient.connect;
  const origApiSocket = process.env.RAYU_API_SOCKET;
  const origRuntimeDir = process.env.RAYU_RUNTIME_DIR;
  try {
    delete process.env.RAYU_API_SOCKET;
    process.env.RAYU_RUNTIME_DIR = path.join(tmp, "run");
    const sharedStore = path.join(tmp, "shared-builds");
    fs.mkdirSync(sharedStore, { recursive: true });
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu";
    const v71Bin = path.join(sharedStore, "versions", "3.0.71", binName);
    fs.mkdirSync(path.dirname(v71Bin), { recursive: true });
    fs.writeFileSync(v71Bin, "rust-3.0.71", { mode: 0o755 });

    let upgradeCalls = 0;
    const oldClient = makeFakeClient({
      server: "rayu-harness-api-bridge/3.0.70",
      upgradeRuntime: async (candidate) => {
        upgradeCalls += 1;
        assert.equal(candidate, v71Bin);
        if (upgradeCalls === 1) {
          return {
            status: "busy",
            message: "Desktop turn in progress",
          };
        }
        return {
          status: "upgrading",
          message: "Reloading shared engine",
          version: "3.0.71",
        };
      },
    });
    const upgradedClient = makeFakeClient({
      server: "rayu-harness-api-bridge/3.0.71",
    });

    let connectCount = 0;
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = (async () => {
      connectCount += 1;
      return connectCount === 1 ? oldClient : upgradedClient;
    }) as unknown as typeof RayucodeClient.connect;

    let downloadCalls = 0;
    let spawnCalls = 0;
    const bm = new BridgeManagerCore(createFakeHost(), {
      storageDir: path.join(tmp, "vsc-logs"),
      engineStorageDir: sharedStore,
      ensureManagedBinaryImpl: async () => {
        downloadCalls += 1;
        throw new Error("should not download when shared daemon already running");
      },
      spawnSharedBridgeImpl: async () => {
        spawnCalls += 1;
        throw new Error("should not spawn when shared daemon already running");
      },
      checkAndUpdateManagedBinaryImpl: async () => ({
        checked: true,
        updated: true,
        currentVersion: "v3.0.71",
        latestVersion: "v3.0.71",
        binaryPath: v71Bin,
      }),
    });

    try {
      await bm.ensureConnected({ manual: true });
      assert.equal(downloadCalls, 0);
      assert.equal(spawnCalls, 0);

      const upgradeCapability = oldClient.capabilities.indexOf(UPGRADE_RUNTIME_CAPABILITY);
      oldClient.capabilities.splice(upgradeCapability, 1);
      const unsupported = await bm.updateEngine();
      oldClient.capabilities.push(UPGRADE_RUNTIME_CAPABILITY);
      assert.match(unsupported.error ?? "", /idle upgrades/i);
      assert.equal(oldClient.isClosed, false);

      // First upgrade attempt hits "busy" (e.g., Desktop/CLI active turn): must NOT close or kill!
      const deferredStatus = await bm.updateEngine();
      assert.equal(upgradeCalls, 1);
      assert.equal(oldClient.isClosed, false);
      assert.equal(deferredStatus.state, "connected");
      assert.match(deferredStatus.statusMessage ?? "", /Desktop turn in progress|applying/i);

      // When idle retry triggers, daemon accepts "upgrading" and VS Code reconnects cleanly.
      bm.notifyTurnIdle();
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && bm.getStatus().version !== "rayu-harness-api-bridge/3.0.71") {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(upgradeCalls, 2);
      assert.equal(oldClient.isClosed, true);
      assert.equal(bm.getStatus().version, "rayu-harness-api-bridge/3.0.71");
      assert.equal(spawnCalls, 0);

      // dispose() closes ONLY VS Code's client connection
      bm.dispose();
      assert.equal(upgradedClient.isClosed, true);
    } finally {
      bm.dispose();
    }
  } finally {
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = origConnect;
    if (origApiSocket === undefined) delete process.env.RAYU_API_SOCKET;
    else process.env.RAYU_API_SOCKET = origApiSocket;
    if (origRuntimeDir === undefined) delete process.env.RAYU_RUNTIME_DIR;
    else process.env.RAYU_RUNTIME_DIR = origRuntimeDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("recovers the same shared socket after rejecting a transient legacy handshake", async () => {
  const before = makeFakeClient();
  const legacy = makeFakeClient({ capabilities: ["product:cli"] });
  const recovered = makeFakeClient();
  const clients = [before, legacy, recovered];
  const originalConnect = RayucodeClient.connect;
  const socket = path.join(os.tmpdir(), "rayu-recover-handshake.sock");
  RayucodeClient.connect = async (opts) => {
    assert.equal(opts?.socketPath, socket);
    const client = clients.shift();
    assert.ok(client);
    return client;
  };
  const manager = new BridgeManagerCore(createFakeHost({
    globalConfig: { apiSocketPath: socket, autoStartBridge: false, autoUpdateEngine: false },
  }));
  try {
    assert.equal(await manager.ensureConnected(), before);
    before.emit("close");
    await assert.rejects(
      manager.ensureConnected({ manual: true, recoveryAttempt: true }),
      /did not confirm shared daemon support/,
    );
    assert.ok(legacy.isClosed);
    assert.equal(await manager.ensureConnected({ manual: true, recoveryAttempt: true }), recovered);
    assert.equal(manager.getStatus().socketPath, socket);
  } finally {
    manager.dispose();
    RayucodeClient.connect = originalConnect;
  }
});

test("falls back cleanly to legacy isolated vscode socket when a < v1.21 CLI daemon occupies shared socket", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-legacy-fallback-"));
  const origConnect = RayucodeClient.connect;
  const origApiSocket = process.env.RAYU_API_SOCKET;
  try {
    delete process.env.RAYU_API_SOCKET;
    const sharedStore = path.join(tmp, "shared-builds");
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu";
    const managedBin = path.join(sharedStore, "versions", "3.0.60", binName);
    fs.mkdirSync(path.dirname(managedBin), { recursive: true });
    fs.writeFileSync(managedBin, "rayu", { mode: 0o755 });

    const legacyCliDaemon = makeFakeClient({
      server: "rayu-harness-api-bridge/3.0.50",
      capabilities: ["external_sessions", "product_isolation", "product:cli"],
    });
    const isolatedVscodeDaemon = makeFakeClient({
      server: "rayu-harness-api-bridge/3.0.60",
      capabilities: ["external_sessions", "product_isolation", "product:vscode"],
    });

    const dialedSockets: string[] = [];
    let legacyDialAttempts = 0;
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = (async (
      opts: { socketPath?: string },
    ) => {
      const sock = String(opts.socketPath ?? "");
      dialedSockets.push(sock);
      if (sock === sharedApiSocketPath()) {
        return legacyCliDaemon;
      }
      if (sock === apiSocketPath(VSCODE_PRODUCT)) {
        legacyDialAttempts += 1;
        if (legacyDialAttempts === 1) {
          throw new Error("ENOENT: isolated vscode socket not started yet");
        }
        return isolatedVscodeDaemon;
      }
      throw new Error(`Unexpected socket: ${sock}`);
    }) as unknown as typeof RayucodeClient.connect;

    let legacySpawnEnv: NodeJS.ProcessEnv | undefined;
    const bm = new BridgeManagerCore(createFakeHost(), {
      storageDir: path.join(tmp, "vsc-logs"),
      engineStorageDir: sharedStore,
      spawnSharedBridgeImpl: async (opts) => {
        legacySpawnEnv = opts.env;
        return { pid: 51515 };
      },
    });

    try {
      const client = await bm.ensureConnected({ manual: true });
      assert.equal(client, isolatedVscodeDaemon);
      assert.equal(legacyCliDaemon.isClosed, true);
      assert.equal(legacySpawnEnv?.RAYU_PRODUCT, "vscode");
      assert.equal(bm.getStatus().socketPath, apiSocketPath(VSCODE_PRODUCT));
      assert.ok(dialedSockets.includes(sharedApiSocketPath()));
      assert.ok(dialedSockets.includes(apiSocketPath(VSCODE_PRODUCT)));
    } finally {
      bm.dispose();
    }
  } finally {
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = origConnect;
    if (origApiSocket === undefined) delete process.env.RAYU_API_SOCKET;
    else process.env.RAYU_API_SOCKET = origApiSocket;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("restartForEngineUpgrade on a disconnected shared socket reconnects without falling back to RAYU_PRODUCT=vscode", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-disconnected-upgrade-"));
  const origConnect = RayucodeClient.connect;
  const origApiSocket = process.env.RAYU_API_SOCKET;
  try {
    delete process.env.RAYU_API_SOCKET;
    const sharedStore = path.join(tmp, "shared-builds");
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu";
    const newBin = path.join(sharedStore, "versions", "3.0.95", binName);
    fs.mkdirSync(path.dirname(newBin), { recursive: true });
    fs.writeFileSync(newBin, "rayu", { mode: 0o755 });

    const before = makeFakeClient({ server: "rayu-harness-api-bridge/3.0.70" });
    const upgraded = makeFakeClient({ server: "rayu-harness-api-bridge/3.0.95" });
    let dialCount = 0;
    const dialedSockets: string[] = [];
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = (async (
      opts: { socketPath?: string },
    ) => {
      dialCount += 1;
      const sock = String(opts.socketPath ?? "");
      dialedSockets.push(sock);
      if (dialCount === 1) return before;
      if (dialCount === 2) throw new Error("ECONNREFUSED: reloading");
      return upgraded;
    }) as unknown as typeof RayucodeClient.connect;

    let spawnCalled = false;
    const bm = new BridgeManagerCore(createFakeHost(), {
      storageDir: path.join(tmp, "vsc-logs"),
      engineStorageDir: sharedStore,
      spawnSharedBridgeImpl: async (opts) => {
        spawnCalled = true;
        assert.equal(opts.env?.RAYU_PRODUCT, undefined, "must never spawn legacy RAYU_PRODUCT=vscode for shared socket");
        return { pid: 52525 };
      },
      checkAndUpdateManagedBinaryImpl: async () => ({
        checked: true,
        updated: true,
        currentVersion: "3.0.95",
        latestVersion: "3.0.95",
        binaryPath: newBin,
      }),
    });

    try {
      assert.equal(await bm.ensureConnected({ manual: true }), before);
      // Simulate CLI/Desktop reloading the shared daemon first, clearing
      // `this.client` and `this.connectedToSharedDaemon` via `close`.
      before.emit("close");
      assert.equal(bm.getActiveClient(), null);

      const status = await bm.updateEngine();
      assert.equal(status.state, "connected");
      assert.equal(status.version, "rayu-harness-api-bridge/3.0.95");
      assert.equal(status.socketPath, sharedApiSocketPath());
      assert.equal(spawnCalled, false);
      assert.ok(dialedSockets.every((s) => s === sharedApiSocketPath()));
    } finally {
      bm.dispose();
    }
  } finally {
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = origConnect;
    if (origApiSocket === undefined) delete process.env.RAYU_API_SOCKET;
    else process.env.RAYU_API_SOCKET = origApiSocket;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an engine that Windows blocks is started again only when the user asks for it", async () => {
  const origConnect = RayucodeClient.connect;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-blocked-"));
  try {
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = (async () => {
      throw new Error("ECONNREFUSED: not running");
    }) as unknown as typeof RayucodeClient.connect;
    let starts = 0;
    let downloads = 0;
    const bm = new BridgeManagerCore(
      createFakeHost({ workspaceTrusted: true, globalConfig: { "daemon.executablePath": process.execPath } }),
      {
        storageDir: path.join(tmp, "logs"),
        engineStorageDir: path.join(tmp, "store"),
        validateRustBinaryImpl: async (binaryPath) => ({ valid: true, version: "3.0.138", binaryPath }),
        ensureManagedBinaryImpl: async () => {
          downloads += 1;
          return { binaryPath: process.execPath, version: "3.0.138", updated: true, source: "managed-downloaded" };
        },
        spawnSharedBridgeImpl: async () => {
          starts += 1;
          throw new EngineBlockedError("smart-app-control");
        },
      },
    );
    try {
      await assert.rejects(bm.ensureConnected(), /Smart App Control blocks the Rayu engine/);
      assert.equal(bm.getStatus().blockedBy, "smart-app-control");
      assert.equal(bm.getStatus().reconnect, undefined);
      const before = { starts, downloads };

      // Windows shows a message for each try.
      await assert.rejects(bm.ensureConnected(), /Smart App Control/);
      await bm.ping();
      assert.deepEqual({ starts, downloads }, before);

      const status = await bm.reconnect();
      assert.equal(starts, before.starts + 1);
      assert.equal(status.blockedBy, "smart-app-control");
      assert.equal(status.reconnect, undefined, "no loop that tries again and again");
    } finally {
      bm.dispose();
    }
  } finally {
    (RayucodeClient as unknown as { connect: typeof RayucodeClient.connect }).connect = origConnect;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("manual reconnect() and ensureConnected({ manual: true }) break out of active backoff and exhausted reconnect loop", async () => {
  const before = makeFakeClient();
  const recoveredDuringBackoff = makeFakeClient({ server: "rayu-harness-api-bridge/3.0.96" });
  const recoveredAfterExhaust = makeFakeClient({ server: "rayu-harness-api-bridge/3.0.97" });
  let nextClient: RayucodeClient | Error = before;
  const origConnect = RayucodeClient.connect;
  const socket = path.join(os.tmpdir(), "rayu-manual-reconnect-recovery.sock");
  RayucodeClient.connect = async () => {
    if (nextClient instanceof Error) throw nextClient;
    return nextClient;
  };
  const manager = new BridgeManagerCore(
    createFakeHost({
      globalConfig: { apiSocketPath: socket, autoStartBridge: false, autoUpdateEngine: false },
    }),
  );
  try {
    assert.equal(await manager.ensureConnected({ manual: true }), before);

    // 1. Trigger disconnect -> enters ReconnectLoop backoff (attempt 1, exhausted: false).
    nextClient = new Error("ECONNREFUSED");
    before.emit("close");
    assert.equal(manager.getStatus().state, "reconnecting");
    assert.equal(manager.getStatus().reconnect?.exhausted, false);

    // Bridge comes back while ReconnectLoop is sleeping on backoff:
    // manual reconnect() must connect immediately instead of being a no-op.
    nextClient = recoveredDuringBackoff;
    const status = await manager.reconnect();
    assert.equal(status.state, "connected");
    assert.equal(manager.getActiveClient(), recoveredDuringBackoff);

    // 2. Simulate exhausted ReconnectLoop -> ensureConnected({ manual: true }) must recover.
    nextClient = new Error("ECONNREFUSED");
    recoveredDuringBackoff.emit("close");
    const loop = (
      manager as unknown as {
        reconnectLoop: {
          reset(): void;
          current?: { attempt: number; exhausted: boolean };
        };
      }
    ).reconnectLoop;
    loop.reset();
    loop.current = { attempt: 10, exhausted: true };
    assert.equal(manager.getStatus().reconnect?.exhausted, true);

    nextClient = recoveredAfterExhaust;
    const client = await manager.ensureConnected({ manual: true });
    assert.equal(client, recoveredAfterExhaust);
    assert.equal(manager.getStatus().state, "connected");
  } finally {
    manager.dispose();
    RayucodeClient.connect = origConnect;
  }
});
