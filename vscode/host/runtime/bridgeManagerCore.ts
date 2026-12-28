import { execFile, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HarnessError,
  RayucodeClient,
  SHARED_DAEMON_CAPABILITY,
  apiSocketPath as defaultSdkApiSocketPath,
  bundledRayuBinary,
  sharedApiSocketPath,
} from "@rayu-dev/rayucode-sdk";
import {
  findBridgePidsForSocket,
  isSameSocketPath,
  removeStaleWindowsBridgeLockIfClosed,
  terminatePidsBestEffort,
  waitForEndpointClosed,
} from "../../../electron/shared/bridge-process-cleanup.js";
import { inspectEngineCapabilities } from "../../../electron/shared/engine-compat.js";
import { ReconnectLoop, reconnectMessage } from "../../../electron/shared/reconnect.js";
import {
  extractEngineSemver as extractServerSemver,
  requestIdleRuntimeUpgrade,
  requireSharedBridge,
  SharedBridgeLegacyCliError,
  SharedBridgeSpawnError,
  sharedEngineSpawnEnv,
  spawnSharedApiBridge,
  supportsIdleRuntimeUpgrade,
  waitForUpgradedBridge,
} from "../../../electron/shared/shared-bridge-spawn.js";
import { EngineBlockedError, EngineBlockWatch } from "../../../electron/shared/windows-block.js";
import type { DaemonStatusView } from "../../shared/vscodeProtocol.js";
import {
  BundledBinaryIntegrityError,
  checkAndUpdateManagedBinary,
  compareReleaseVersions,
  ensureManagedBinary,
  isValidReleaseTag,
  isValidRustEngineBinary,
  readManagedBinaryInfo,
  resolveSharedEngineStoreDir,
  seedBundledBinaryToSharedStore,
  type InstallProgressEvent,
} from "./binaryInstaller.js";

const FATAL_COOLDOWN_MS = 15_000;
const INITIAL_UPDATE_CHECK_DELAY_MS = 800;
const BACKGROUND_UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const PENDING_UPGRADE_RETRY_INTERVAL_MS = 15_000;

export interface BridgeConfigInspection<T> {
  globalValue?: T;
  workspaceValue?: T;
  workspaceFolderValue?: T;
}

export interface BridgeHostAdapter {
  getWorkspacePaths(): string[];
  isWorkspaceTrusted(): boolean;
  getConfig<T>(key: string): T | undefined;
  getConfig<T>(key: string, defaultValue: T): T;
  inspectConfig<T>(key: string): BridgeConfigInspection<T> | undefined;
  onDidChangeConfiguration?(
    listener: (affectsConfiguration: (section: string) => boolean) => void,
  ): { dispose(): void };
  createOutputChannel(name: string): {
    appendLine(value: string): void;
    show(preserveFocus?: boolean): void;
    dispose(): void;
  };
  withNotificationProgress?(
    title: string,
    task: (progress: {
      report(value: { message?: string; increment?: number }): void;
    }) => Promise<void>,
  ): void;
}

function probeBinarySemver(binaryPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        binaryPath,
        ["--version"],
        {
          timeout: 2_000,
          windowsHide: true,
          env: {
            ...process.env,
            RAYU_NO_AUTO_UPDATE: "1",
          },
        },
        (err, stdout, stderr) => {
          if (err) {
            resolve(undefined);
            return;
          }
          resolve(
            extractServerSemver(stdout) ?? extractServerSemver(stderr),
          );
        },
      );
    } catch {
      resolve(undefined);
    }
  });
}

export type BinarySource =
  | "configured"
  | "env"
  | "workspace"
  | "managed"
  | "local"
  | "path"
  | "bundled"
  | "system";

export interface ResolveBinaryOptions {
  configuredPath?: string;
  workspacePaths?: string[];
  /**
   * SEC-4: workspace `./target/{selfdev,release,debug}/rayu` binaries are ONLY
   * eligible when the VS Code workspace is explicitly trusted (`true`) AND
   * `detectIsRayuRepo(workspacePaths)` is true. Defaults to `false` (fail-closed).
   */
  workspaceTrusted?: boolean;
  storageDir?: string;
  preferManaged?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ResolvedBinary {
  path: string;
  source: BinarySource;
  managedVersion?: string;
}

export interface BridgeManagerOptions {
  /** VS Code extension global storage directory for logs and PID metadata. */
  storageDir?: string;
  /**
   * Unified shared versioned engine store (defaults to
   * `resolveSharedEngineStoreDir()`: `~/.rayu/builds` on Unix,
   * `%LOCALAPPDATA%\rayu\builds` on Windows, or `$RAYU_HOME/builds`).
   */
  engineStorageDir?: string;
  extensionVersion?: string;
  isTurnActive?: () => boolean;
  ensureManagedBinaryImpl?: typeof ensureManagedBinary;
  checkAndUpdateManagedBinaryImpl?: typeof checkAndUpdateManagedBinary;
  validateRustBinaryImpl?: typeof isValidRustEngineBinary;
  seedBundledBinaryImpl?: typeof seedBundledBinaryToSharedStore;
  spawnSharedBridgeImpl?: typeof spawnSharedApiBridge;
}

export class LegacyBridgeCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LegacyBridgeCliError";
  }
}

export class FatalBridgeSpawnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalBridgeSpawnError";
  }
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findInSystemPath(
  binName: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const rawPath = env.PATH ?? "";
  for (const dir of rawPath.split(path.delimiter)) {
    const trimmed = dir.trim();
    // SEC-4: never resolve relative or CWD `.` segments from PATH.
    if (!trimmed || !path.isAbsolute(trimmed)) continue;
    const candidate = path.join(trimmed, binName);
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

export function detectIsRayuRepo(workspacePaths: readonly string[]): boolean {
  for (const ws of workspacePaths) {
    if (
      fs.existsSync(path.join(ws, "crates", "rayucode-harness-api", "Cargo.toml"))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve the `rayu` binary alongside its provenance source.
 * Priority:
 * 1. Explicit `rayucode.binaryPath` (`configured`)
 * 2. `RAYU_BINARY` env var (`env`)
 * 3. Trusted Rayu repo workspace `./target/{selfdev,release,debug}/rayu` (`workspace`, SEC-4 gated!)
 * 4. Shared versioned binary store (`managed`, `~/.rayu/builds` / `%LOCALAPPDATA%\rayu\builds`)
 * 5. `~/.local/bin/rayu`, `~/.rayu/builds/*`, Windows `%LOCALAPPDATA%\rayu\...` (`local`)
 * 6. System `PATH` (`path`)
 * 7. Bundled SDK binary (`bundled`)
 * 8. `~/.cargo/bin`, `/opt/homebrew/bin`, `/usr/local/bin` (`system`)
 */
export function resolveRayuBinaryWithSource(
  options: ResolveBinaryOptions = {},
): ResolvedBinary | undefined {
  const env = options.env ?? process.env;
  const binName = process.platform === "win32" ? "rayu.exe" : "rayu";
  const home = os.homedir();
  const localAppData =
    env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");

  const workspacePaths = options.workspacePaths ?? [];
  const workspaceCandidates: Array<{ path: string; source: BinarySource }> = [];
  // SEC-4: NEVER discover or execute workspace `./target/*/rayu` unless VS Code
  // workspace trust is explicitly granted AND the workspace is a Rayu repo.
  if (options.workspaceTrusted === true && detectIsRayuRepo(workspacePaths)) {
    for (const ws of workspacePaths) {
      workspaceCandidates.push(
        { path: path.join(ws, "target", "selfdev", binName), source: "workspace" },
        { path: path.join(ws, "target", "release", binName), source: "workspace" },
        { path: path.join(ws, "target", "debug", binName), source: "workspace" },
      );
    }
  }

  const engineStoreDir = options.storageDir ?? resolveSharedEngineStoreDir({ env });
  const managedInfo = engineStoreDir
    ? readManagedBinaryInfo(engineStoreDir)
    : null;

  const candidates: Array<{
    path?: string;
    source: BinarySource;
    managedVersion?: string;
  }> = [
    { path: options.configuredPath?.trim(), source: "configured" },
    { path: env.RAYU_BINARY?.trim(), source: "env" },
  ];

  if (options.preferManaged && managedInfo) {
    candidates.push({
      path: managedInfo.binaryPath,
      source: "managed",
      managedVersion: managedInfo.version,
    });
  }

  candidates.push(...workspaceCandidates);

  if (!options.preferManaged && managedInfo) {
    candidates.push({
      path: managedInfo.binaryPath,
      source: "managed",
      managedVersion: managedInfo.version,
    });
  }

  candidates.push(
    { path: path.join(home, ".local", "bin", binName), source: "local" },
    { path: path.join(home, ".rayu", "builds", "current", binName), source: "local" },
    { path: path.join(home, ".rayu", "builds", "stable", binName), source: "local" },
    ...(process.platform === "win32"
      ? [
          {
            path: path.join(localAppData, "rayu", "bin", binName),
            source: "local" as const,
          },
          {
            path: path.join(localAppData, "rayu", "builds", "current", binName),
            source: "local" as const,
          },
          {
            path: path.join(localAppData, "rayu", "builds", "stable", binName),
            source: "local" as const,
          },
        ]
      : []),
    { path: findInSystemPath(binName, env), source: "path" },
    { path: bundledRayuBinary(), source: "bundled" },
    { path: path.join(home, ".cargo", "bin", binName), source: "system" },
    { path: `/opt/homebrew/bin/${binName}`, source: "system" },
    { path: `/usr/local/bin/${binName}`, source: "system" },
  );

  for (const item of candidates) {
    if (item.path && isExecutableFile(item.path)) {
      return {
        path: item.path,
        source: item.source,
        managedVersion: item.managedVersion,
      };
    }
  }
  return undefined;
}

export function resolveRayuBinary(options: ResolveBinaryOptions = {}): string | undefined {
  return resolveRayuBinaryWithSource(options)?.path;
}

/**
 * VS Code's product id. Sent in `Hello.product` when connecting to the unified
 * shared Rust engine (`shared_daemon_v1`) so VS Code keeps its own Rayu sign-in,
 * active-product badge, and attribution inside the single shared daemon.
 */
export const VSCODE_PRODUCT = "vscode" as const;

/**
 * Resolve the Harness API socket path:
 * 1. `rayucode.apiSocketPath` (or `rayucode.runtime.socketPath`) setting
 * 2. `RAYU_API_SOCKET` env var
 * 3. Unified shared runtime socket (`sharedApiSocketPath()` = `base_runtime_dir()/rayu-api.sock`)
 */
export function resolveApiSocketPath(configuredSocketPath?: string): string {
  const trimmed = configuredSocketPath?.trim();
  if (trimmed) return trimmed;
  if (process.env.RAYU_API_SOCKET?.trim()) {
    return process.env.RAYU_API_SOCKET.trim();
  }
  return sharedApiSocketPath();
}

/**
 * Environment for spawning the unified shared `rayu api-bridge` + `serve`.
 * Explicitly omits `RAYU_PRODUCT` (product identity is sent per connection in
 * `Hello.product`).
 */
export function engineSpawnEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return sharedEngineSpawnEnv(extra);
}

/**
 * Environment for legacy `< v1.21` isolated fallback ONLY (when a busy older
 * CLI daemon holds the shared socket without `shared_daemon_v1`).
 */
export function legacyIsolatedEngineSpawnEnv(
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return sharedEngineSpawnEnv({
    RAYU_PRODUCT: VSCODE_PRODUCT,
    ...extra,
  });
}

export class BridgeManagerCore extends EventEmitter {
  private client: RayucodeClient | null = null;
  private bridgeProcess: ChildProcess | null = null;
  private connectingPromise: Promise<RayucodeClient> | null = null;
  private spawningPromise: Promise<void> | null = null;
  private installingPromise: Promise<{ binaryPath: string; version: string }> | null = null;
  private activeUpdatePromise: Promise<DaemonStatusView> | null = null;
  private backgroundUpdatePromise: Promise<void> | null = null;
  private isUpdatingBinary = false;
  private newerExtension: string | undefined;
  private readonly reconnectLoop = new ReconnectLoop(() => {
    this.emit("statusChanged", this.getStatus());
  });
  private initialUpdateTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicUpdateTimer: ReturnType<typeof setInterval> | null = null;
  private pendingUpgradeRetryTimer: ReturnType<typeof setInterval> | null = null;
  private fatalCooldownUntil = 0;
  private lastFatalError: Error | null = null;
  private preferManagedBinary = false;
  private binarySource?: BinarySource;
  private managedVersion?: string;
  private pendingRestartVersion?: string;
  private pendingRestartBinaryPath?: string;
  private connectedToSharedDaemon = false;
  private lastSharedSocketPath?: string;
  private activeSocketPath: string;
  private disposed = false;
  private readonly windowsBlock = new EngineBlockWatch(() => void this.reconnect());
  private readonly host: BridgeHostAdapter;
  private readonly storageDir?: string;
  private readonly engineStorageDir: string;
  private readonly extensionVersion?: string;
  private readonly isTurnActive?: () => boolean;
  private readonly ensureManagedBinaryImpl: typeof ensureManagedBinary;
  private readonly checkAndUpdateManagedBinaryImpl: typeof checkAndUpdateManagedBinary;
  private readonly validateRustBinaryImpl: typeof isValidRustEngineBinary;
  private readonly seedBundledBinaryImpl: typeof seedBundledBinaryToSharedStore;
  private readonly spawnSharedBridgeImpl: typeof spawnSharedApiBridge;
  private readonly outputChannel: {
    appendLine(value: string): void;
    show(preserveFocus?: boolean): void;
    dispose(): void;
  };
  private readonly configDisposable?: { dispose(): void };
  private status: DaemonStatusView;

  constructor(host: BridgeHostAdapter, options: BridgeManagerOptions = {}) {
    super();
    this.host = host;
    this.storageDir = options.storageDir;
    this.engineStorageDir =
      options.engineStorageDir ?? resolveSharedEngineStoreDir();
    this.extensionVersion = options.extensionVersion;
    this.isTurnActive = options.isTurnActive;
    this.ensureManagedBinaryImpl =
      options.ensureManagedBinaryImpl ?? ensureManagedBinary;
    this.checkAndUpdateManagedBinaryImpl =
      options.checkAndUpdateManagedBinaryImpl ?? checkAndUpdateManagedBinary;
    this.validateRustBinaryImpl =
      options.validateRustBinaryImpl ?? isValidRustEngineBinary;
    this.seedBundledBinaryImpl =
      options.seedBundledBinaryImpl ?? seedBundledBinaryToSharedStore;
    this.spawnSharedBridgeImpl =
      options.spawnSharedBridgeImpl ?? spawnSharedApiBridge;
    this.outputChannel = host.createOutputChannel("RayuCode Runtime");

    const socketPath = this.getConfiguredSocketPath();
    this.activeSocketPath = socketPath;
    const managed = readManagedBinaryInfo(this.engineStorageDir);
    this.managedVersion = managed?.version;
    this.status = {
      state: "disconnected",
      socketPath,
      capabilities: [],
      isRayuRepo: detectIsRayuRepo(this.getWorkspacePaths()),
      managedVersion: managed?.version,
    };

    this.configDisposable = host.onDidChangeConfiguration?.((affects) => {
      if (
        affects("rayucode.binaryPath") ||
        affects("rayucode.autoStartBridge") ||
        affects("rayucode.apiSocketPath") ||
        affects("rayucode.runtime.binaryPath") ||
        affects("rayucode.runtime.socketPath")
      ) {
        this.clearFatalCooldown();
      }
      if (affects("rayucode.autoUpdateEngine")) {
        if (this.isAutoUpdateEnabled()) {
          this.bootstrapOnStartup();
        } else {
          if (this.initialUpdateTimer) {
            clearTimeout(this.initialUpdateTimer);
            this.initialUpdateTimer = null;
          }
          if (this.periodicUpdateTimer) {
            clearInterval(this.periodicUpdateTimer);
            this.periodicUpdateTimer = null;
          }
        }
      }
    });
  }

  getWorkspacePaths(): string[] {
    return this.host.getWorkspacePaths();
  }

  isWorkspaceTrusted(): boolean {
    return this.host.isWorkspaceTrusted();
  }

  hasExplicitSocketOverride(): boolean {
    const primary = this.host.getConfig<string>("apiSocketPath")?.trim();
    const legacy = this.host.getConfig<string>("runtime.socketPath")?.trim();
    return Boolean(primary || legacy || process.env.RAYU_API_SOCKET?.trim());
  }

  getConfiguredSocketPath(): string {
    const primary = this.host.getConfig<string>("apiSocketPath")?.trim();
    const legacy = this.host.getConfig<string>("runtime.socketPath")?.trim();
    return resolveApiSocketPath(primary || legacy);
  }

  /**
   * SEC-4: When the workspace is untrusted, strictly ignore workspace/folder
   * `rayucode.binaryPath` settings and only honor user/global settings.
   */
  getConfiguredBinaryPath(): string | undefined {
    const trusted = this.isWorkspaceTrusted();
    const primary = trusted
      ? this.host.getConfig<string>("binaryPath")?.trim()
      : this.host.inspectConfig<string>("binaryPath")?.globalValue?.trim();
    const legacy = this.host
      .inspectConfig<string>("runtime.binaryPath")
      ?.globalValue?.trim();
    return primary || legacy || undefined;
  }

  isAutoStartEnabled(): boolean {
    return this.host.getConfig<boolean>("autoStartBridge", true);
  }

  isAutoUpdateEnabled(): boolean {
    return this.host.getConfig<boolean>("autoUpdateEngine", true);
  }

  getEngineStorageDir(): string {
    return this.engineStorageDir;
  }

  /** Tells all pages that a newer version of the extension waits for a restart. */
  setNewerExtension(version: string): void {
    this.newerExtension = version;
    this.emit("statusChanged", this.getStatus());
  }

  getStatus(): DaemonStatusView {
    const reconnect = this.reconnectLoop.progress;
    return {
      ...this.status,
      ...(reconnect ? { reconnect } : {}),
      ...(reconnect && !reconnect.exhausted && this.status.state !== "downloading"
        ? { state: "reconnecting" as const }
        : {}),
      ...(this.windowsBlock.current ? { blockedBy: this.windowsBlock.current } : {}),
      ...(this.newerExtension ? { newerExtension: this.newerExtension } : {}),
      capabilities: [...this.status.capabilities],
      isRayuRepo: detectIsRayuRepo(this.getWorkspacePaths()),
    };
  }

  getActiveClient(): RayucodeClient | null {
    return this.client;
  }

  openOutputLog(): void {
    this.outputChannel.show(true);
  }

  log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] ${message}`);
  }

  private clearFatalCooldown(): void {
    this.fatalCooldownUntil = 0;
    this.lastFatalError = null;
  }

  private stopPendingUpgradeRetryTimer(): void {
    if (this.pendingUpgradeRetryTimer !== null) {
      clearInterval(this.pendingUpgradeRetryTimer);
      this.pendingUpgradeRetryTimer = null;
    }
  }

  private startPendingUpgradeRetryTimer(): void {
    if (this.disposed || this.pendingUpgradeRetryTimer !== null) return;
    this.pendingUpgradeRetryTimer = setInterval(() => {
      if (this.disposed || !this.pendingRestartVersion) {
        this.stopPendingUpgradeRetryTimer();
        return;
      }
      this.notifyTurnIdle();
    }, PENDING_UPGRADE_RETRY_INTERVAL_MS);
    this.pendingUpgradeRetryTimer.unref?.();
  }

  private updateStatus(patch: Partial<DaemonStatusView>): DaemonStatusView {
    this.status = {
      ...this.status,
      ...patch,
      isRayuRepo: detectIsRayuRepo(this.getWorkspacePaths()),
      binarySource: patch.binarySource ?? this.binarySource,
      managedVersion: patch.managedVersion ?? this.managedVersion,
    };
    const snapshot = this.getStatus();
    this.emit("statusChanged", snapshot);
    return snapshot;
  }

  private emitInstallProgress(socketPath: string, event: InstallProgressEvent): void {
    this.log(`[engine-installer] ${event.message}`);
    if (event.phase === "error") {
      this.finishNotificationProgress();
      this.updateStatus({
        state: this.client ? "connected" : "error",
        socketPath,
        error: this.client ? undefined : event.message,
        downloadProgress: undefined,
        downloadPhase: undefined,
        downloadVersion: undefined,
        downloadedBytes: undefined,
        totalBytes: undefined,
        statusMessage: undefined,
      });
      return;
    }
    const isActiveTransfer =
      event.phase === "downloading" ||
      event.phase === "verifying" ||
      event.phase === "extracting" ||
      event.phase === "installing";
    if (isActiveTransfer) {
      this.ensureNotificationProgress()?.report(event);
    } else if (event.phase === "ready") {
      this.notificationProgress?.report(event);
    }
    this.updateStatus({
      state: this.client ? "connected" : "downloading",
      socketPath,
      error: undefined,
      downloadProgress: event.percent,
      downloadPhase:
        event.phase === "up_to_date" || event.phase === "ready"
          ? "starting"
          : event.phase,
      downloadVersion: event.version,
      downloadedBytes: event.downloadedBytes,
      totalBytes: event.totalBytes,
      statusMessage: event.message,
    });
  }

  private notificationProgress: {
    report: (ev: InstallProgressEvent) => void;
    finish: () => void;
  } | null = null;

  private ensureNotificationProgress() {
    if (this.notificationProgress) return this.notificationProgress;
    if (typeof this.host.withNotificationProgress !== "function") return null;

    let progressSink:
      | { report(value: { message?: string; increment?: number }): void }
      | undefined;
    let lastPct = 0;
    let resolveTask: (() => void) | undefined;
    let latestEvent: InstallProgressEvent | null = null;
    let closed = false;

    const controller = {
      report: (ev: InstallProgressEvent) => {
        if (closed) return;
        latestEvent = ev;
        if (!progressSink) return;
        const targetPct = ev.percent ?? lastPct;
        const increment = Math.max(0, targetPct - lastPct);
        lastPct = Math.max(lastPct, targetPct);
        progressSink.report({
          message: ev.message,
          ...(increment > 0 ? { increment } : {}),
        });
      },
      finish: () => {
        if (closed) return;
        closed = true;
        resolveTask?.();
        resolveTask = undefined;
        progressSink = undefined;
        latestEvent = null;
        if (this.notificationProgress === controller) {
          this.notificationProgress = null;
        }
      },
    };

    this.notificationProgress = controller;
    this.host.withNotificationProgress("RayuCode Engine", (progress) => {
      if (closed) return Promise.resolve();
      progressSink = progress;
      if (latestEvent) {
        controller.report(latestEvent);
      }
      return new Promise<void>((resolve) => {
        resolveTask = resolve;
      });
    });

    return controller;
  }

  private finishNotificationProgress(): void {
    this.notificationProgress?.finish();
    this.notificationProgress = null;
  }

  private async ensureManagedBinaryLocked(
    socketPath: string,
    force = false,
  ): Promise<{ binaryPath: string; version: string }> {
    if (this.installingPromise) {
      return this.installingPromise;
    }

    this.installingPromise = (async () => {
      try {
        const result = await this.ensureManagedBinaryImpl({
          storageDir: this.engineStorageDir,
          extensionVersion: this.extensionVersion,
          force,
          onProgress: (event) => this.emitInstallProgress(socketPath, event),
        });
        this.preferManagedBinary = true;
        this.binarySource = "managed";
        this.managedVersion = result.version;
        return { binaryPath: result.binaryPath, version: result.version };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new FatalBridgeSpawnError(
          `Failed to auto-download Rayu engine: ${msg}. Check your internet connection or set \`rayucode.binaryPath\` in Settings.`,
        );
      } finally {
        this.finishNotificationProgress();
        this.installingPromise = null;
      }
    })();

    return this.installingPromise;
  }

  /**
   * Resolve and validate a Rust engine binary for spawning (`SEC-4`):
   * - Rejects workspace binaries in untrusted workspaces
   * - Validates unmanaged `"local"`/`"path"`/`"system"` binaries via
   *   `isValidRustEngineBinary()` so legacy Node.js `rayu-cli` or world-writable
   *   binaries trigger verified Rust engine auto-install
   * - Best-effort seeds bundled binaries into the shared store so Desktop/CLI
   *   reuse them with zero duplicate downloads
   */
  private async resolveValidatedBinary(): Promise<ResolvedBinary | undefined> {
    let resolved = resolveRayuBinaryWithSource({
      configuredPath: this.getConfiguredBinaryPath(),
      workspacePaths: this.getWorkspacePaths(),
      workspaceTrusted: this.isWorkspaceTrusted(),
      storageDir: this.engineStorageDir,
      preferManaged: this.preferManagedBinary,
    });

    if (
      resolved &&
      (resolved.source === "local" ||
        resolved.source === "path" ||
        resolved.source === "system")
    ) {
      const validation = await this.validateRustBinaryImpl(resolved.path);
      if (!validation.valid) {
        this.log(
          `Ignoring invalid/legacy candidate at ${resolved.path} (${validation.reason ?? "validation failed"}); falling back to managed Rust engine.`,
        );
        resolved = undefined;
      } else if (validation.version && !resolved.managedVersion) {
        resolved = { ...resolved, managedVersion: validation.version };
      }
    }

    if (resolved && resolved.source === "bundled") {
      const versionToSeed =
        resolved.managedVersion ?? (await probeBinarySemver(resolved.path));
      if (versionToSeed && isValidReleaseTag(versionToSeed)) {
        try {
          const seeded = await this.seedBundledBinaryImpl(
            resolved.path,
            versionToSeed,
            this.engineStorageDir,
            { extensionVersion: this.extensionVersion },
          );
          resolved = {
            path: seeded.binaryPath,
            source: "managed",
            managedVersion: seeded.version,
          };
          this.managedVersion = seeded.version;
        } catch (err) {
          if (err instanceof BundledBinaryIntegrityError) {
            this.log(
              `Rejecting bundled binary ${resolved.path} after integrity failure (${err.message}); falling back to verified managed Rust engine.`,
            );
            resolved = undefined;
          }
          // Otherwise keep bundled binary if seeding fails (e.g. read-only store).
        }
      }
    }

    return resolved;
  }

  /**
   * Open a fresh `RayucodeClient` connection to the active bridge socket with
   * `product: "vscode"`, `supportsPermissions: true`, `supportsUserResponse: true`,
   * and `supportsUserQuestions: true`.
   */
  async dialClient(customSocketPath?: string): Promise<RayucodeClient> {
    const socketPath = customSocketPath ?? this.activeSocketPath ?? this.getConfiguredSocketPath();
    const client = await RayucodeClient.connect({
      socketPath,
      clientName: `rayucode-vscode/${this.extensionVersion?.trim() || "3.0.10"}`,
      product: VSCODE_PRODUCT,
      supportsUserResponse: true,
      supportsPermissions: true,
      supportsUserQuestions: true,
      requestTimeoutMs: 45_000,
    });
    return this.lastSharedSocketPath && isSameSocketPath(socketPath, this.lastSharedSocketPath)
      ? requireSharedBridge(client)
      : client;
  }

  /**
   * Ensure the primary control client is connected, auto-downloading into the
   * shared engine store and auto-spawning the shared `rayu --no-update api-bridge`
   * when needed.
   */
  async ensureConnected(options?: {
    manual?: boolean;
    recoveryAttempt?: boolean;
  }): Promise<RayucodeClient> {
    if (this.disposed) throw new Error("RayuCode is shutting down.");
    if (this.client) return this.client;
    if (this.connectingPromise) return this.connectingPromise;

    if (
      this.isUpdatingBinary &&
      (this.activeUpdatePromise || this.backgroundUpdatePromise)
    ) {
      await Promise.resolve(
        this.activeUpdatePromise ?? this.backgroundUpdatePromise,
      ).catch(() => {});
      if (this.client) return this.client;
      if (this.connectingPromise) return this.connectingPromise;
    }

    const recovery = this.reconnectLoop.progress;
    if (recovery && !options?.recoveryAttempt) {
      if (options?.manual && recovery.exhausted) {
        this.reconnectLoop.reset();
        this.clearFatalCooldown();
      } else {
        // Wait in line instead of failing: most connections are back in a second.
        await this.reconnectLoop.wait();
        if (this.client) return this.client;
        const still = this.reconnectLoop.progress;
        if (still) {
          throw new HarnessError("disconnected", reconnectMessage(still));
        }
        return this.ensureConnected(options);
      }
    }

    const isWaiting = Date.now() < this.fatalCooldownUntil || this.windowsBlock.current;
    if (!options?.manual && isWaiting && this.lastFatalError) {
      throw this.lastFatalError;
    }
    this.windowsBlock.clear();

    const configuredSocket = this.getConfiguredSocketPath();
    const explicitOverride = this.hasExplicitSocketOverride();
    const sharedSocket = sharedApiSocketPath();
    const legacyFallbackSocket = defaultSdkApiSocketPath(VSCODE_PRODUCT);

    this.activeSocketPath = configuredSocket;
    this.updateStatus({
      state: "connecting",
      socketPath: configuredSocket,
      error: undefined,
      downloadProgress: undefined,
      downloadPhase: undefined,
      downloadVersion: undefined,
      downloadedBytes: undefined,
      totalBytes: undefined,
      statusMessage: undefined,
    });

    this.connectingPromise = (async () => {
      try {
        const connected = await this.connectAndAttach(configuredSocket);
        const caps = Array.isArray(connected.capabilities)
          ? connected.capabilities
          : [];

        // Adopted unified v1.21+ shared daemon!
        if (caps.includes(SHARED_DAEMON_CAPABILITY)) {
          return connected;
        }

        // Legacy < v1.21 CLI daemon occupying the default shared socket without
        // `shared_daemon_v1`: attempt idle upgrade if supported, otherwise fall
        // back cleanly to VS Code's legacy isolated socket (`RAYU_PRODUCT=vscode`).
        const hitLegacySharedDaemon =
          !explicitOverride &&
          isSameSocketPath(configuredSocket, sharedSocket) &&
          this.isAutoStartEnabled() &&
          caps.length > 0 &&
          !caps.includes(SHARED_DAEMON_CAPABILITY) &&
          !caps.includes(`product:${VSCODE_PRODUCT}`);

        if (hitLegacySharedDaemon) {
          if (supportsIdleRuntimeUpgrade(connected)) {
            try {
              let candidate = await this.resolveValidatedBinary();
              if (!candidate) {
                const installed = await this.ensureManagedBinaryLocked(
                  configuredSocket,
                  false,
                );
                candidate = {
                  path: installed.binaryPath,
                  source: "managed",
                  managedVersion: installed.version,
                };
              }
              const upgradeRes = await requestIdleRuntimeUpgrade(connected, candidate.path, this.engineStorageDir);
              if (upgradeRes.status === "upgrading") {
                this.client = null;
                await connected.close().catch(() => {});
                return await this.waitForSharedBridgeReconnect(
                  configuredSocket,
                  upgradeRes.version ?? candidate.managedVersion,
                  10_000,
                );
              }
            } catch {
              // Fall through to legacy isolated fallback
            }
          }

          this.log(
            `Legacy < v1.21 daemon occupies ${configuredSocket} without shared_daemon_v1; falling back to legacy isolated socket ${legacyFallbackSocket}.`,
          );
          this.client = null;
          await connected.close().catch(() => {});
          return await this.connectOrSpawnLegacyFallback(legacyFallbackSocket);
        }

        return connected;
      } catch (initialError) {
        let spawnOrInstallError: Error | null = null;
        let isFatal = false;

        if (this.isAutoStartEnabled()) {
          try {
            let resolved = await this.resolveValidatedBinary();
            if (!resolved) {
              const installed = await this.ensureManagedBinaryLocked(
                configuredSocket,
                false,
              );
              resolved = {
                path: installed.binaryPath,
                source: "managed",
                managedVersion: installed.version,
              };
            }

            this.binarySource = resolved.source;
            if (resolved.managedVersion) {
              this.managedVersion = resolved.managedVersion;
            }

            this.updateStatus({
              state: "starting",
              socketPath: configuredSocket,
              error: undefined,
              downloadProgress: undefined,
              downloadPhase: "starting",
              downloadVersion: undefined,
              downloadedBytes: undefined,
              totalBytes: undefined,
              statusMessage: undefined,
            });

            try {
              await this.spawnBridgeIdempotent(resolved.path, configuredSocket, {
                legacyIsolated: false,
              });
            } catch (err) {
              if (
                (err instanceof LegacyBridgeCliError ||
                  err instanceof SharedBridgeLegacyCliError) &&
                resolved.source !== "configured" &&
                resolved.source !== "env"
              ) {
                this.log(
                  `Detected legacy CLI at ${resolved.path}; installing latest managed Rayu engine...`,
                );
                const installed = await this.ensureManagedBinaryLocked(
                  configuredSocket,
                  true,
                );
                this.updateStatus({
                  state: "starting",
                  socketPath: configuredSocket,
                  error: undefined,
                  downloadProgress: undefined,
                  downloadPhase: "starting",
                  downloadVersion: undefined,
                  downloadedBytes: undefined,
                  totalBytes: undefined,
                  statusMessage: undefined,
                });
                await this.spawnBridgeIdempotent(
                  installed.binaryPath,
                  configuredSocket,
                  { legacyIsolated: false },
                );
              } else {
                throw err;
              }
            }

            const connected = await this.connectAndAttach(configuredSocket);
            const caps = Array.isArray(connected.capabilities)
              ? connected.capabilities
              : [];
            if (
              !explicitOverride &&
              isSameSocketPath(configuredSocket, sharedSocket) &&
              caps.length > 0 &&
              !caps.includes(SHARED_DAEMON_CAPABILITY) &&
              !caps.includes(`product:${VSCODE_PRODUCT}`)
            ) {
              this.client = null;
              await connected.close().catch(() => {});
              return await this.connectOrSpawnLegacyFallback(
                legacyFallbackSocket,
                resolved,
              );
            }
            return connected;
          } catch (err) {
            if (err instanceof EngineBlockedError) this.windowsBlock.blockedBy(err.block);
            spawnOrInstallError =
              err instanceof Error ? err : new Error(String(err));
            isFatal =
              err instanceof EngineBlockedError ||
              err instanceof FatalBridgeSpawnError ||
              err instanceof LegacyBridgeCliError ||
              err instanceof SharedBridgeSpawnError ||
              err instanceof SharedBridgeLegacyCliError;
          }
        }

        const effectiveError = spawnOrInstallError ?? initialError;
        const message =
          effectiveError instanceof Error
            ? effectiveError.message
            : String(effectiveError);

        if (isFatal) {
          const fatalErr =
            effectiveError instanceof Error
              ? effectiveError
              : new Error(message);
          this.lastFatalError = fatalErr;
          this.fatalCooldownUntil = Date.now() + FATAL_COOLDOWN_MS;
          this.updateStatus({
            state: "error",
            socketPath: configuredSocket,
            error: message,
            downloadProgress: undefined,
            downloadPhase: undefined,
            downloadVersion: undefined,
            downloadedBytes: undefined,
            totalBytes: undefined,
            statusMessage: undefined,
          });
        } else {
          this.updateStatus({
            state: "disconnected",
            socketPath: configuredSocket,
            error: message,
            downloadProgress: undefined,
            downloadPhase: undefined,
            downloadVersion: undefined,
            downloadedBytes: undefined,
            totalBytes: undefined,
            statusMessage: undefined,
          });
        }
        throw effectiveError;
      } finally {
        this.connectingPromise = null;
      }
    })();

    return this.connectingPromise;
  }

  private async connectOrSpawnLegacyFallback(
    legacySocket: string,
    preResolved?: ResolvedBinary,
  ): Promise<RayucodeClient> {
    this.activeSocketPath = legacySocket;
    try {
      return await this.connectAndAttach(legacySocket);
    } catch {
      let resolved = preResolved ?? (await this.resolveValidatedBinary());
      if (!resolved) {
        const installed = await this.ensureManagedBinaryLocked(
          legacySocket,
          false,
        );
        resolved = {
          path: installed.binaryPath,
          source: "managed",
          managedVersion: installed.version,
        };
      }
      await this.spawnBridgeIdempotent(resolved.path, legacySocket, {
        legacyIsolated: true,
      });
      return await this.connectAndAttach(legacySocket);
    }
  }

  private async connectAndAttach(socketPath: string): Promise<RayucodeClient> {
    const startedAt = Date.now();
    const client = await this.dialClient(socketPath);
    if (this.disposed) {
      await client.close();
      throw new Error("RayuCode is shutting down.");
    }
    const latencyMs = Math.max(1, Date.now() - startedAt);
    this.attachPrimaryClient(client, socketPath, latencyMs);
    return client;
  }

  private attachPrimaryClient(
    client: RayucodeClient,
    socketPath: string,
    latencyMs: number,
  ): void {
    const previous = this.client;
    this.client = client;
    this.activeSocketPath = socketPath;
    const capabilities = Array.isArray(client.capabilities)
      ? [...client.capabilities]
      : [];
    this.connectedToSharedDaemon = capabilities.includes(SHARED_DAEMON_CAPABILITY);
    this.lastSharedSocketPath = this.connectedToSharedDaemon ? socketPath : undefined;
    if (previous && previous !== client) {
      void previous.close();
    }
    this.reconnectLoop.reset();
    this.clearFatalCooldown();

    client.on("event", (frame) => {
      this.emit("frame", frame);
    });

    const onDisconnect = (err?: Error) => {
      if (this.client !== client || this.disposed) return;
      this.client = null;
      this.connectedToSharedDaemon = false;
      const reason = err?.message ?? "Bridge connection closed";
      this.log(`Disconnected from ${socketPath}: ${reason}`);
      this.emit("disconnected", reason);
      this.startReconnect();
      this.updateStatus({
        state: "disconnected",
        error: reason,
        downloadProgress: undefined,
        downloadPhase: undefined,
        downloadVersion: undefined,
        downloadedBytes: undefined,
        totalBytes: undefined,
        statusMessage: undefined,
      });
    };

    client.once("close", onDisconnect);
    client.on("error", (err) => {
      this.log(`Client error: ${err instanceof Error ? err.message : String(err)}`);
    });

    this.log(
      `Connected to ${socketPath} (server=${client.server}, capabilities=${capabilities.join(",")})`,
    );
    this.updateStatus({
      state: "connected",
      version: client.server || undefined,
      bridgeVersion: client.server || undefined,
      protocolVersion:
        client.protocolMajor === undefined
          ? undefined
          : [client.protocolMajor, client.protocolMinor]
              .filter((value) => value !== undefined)
              .join("."),
      socketPath,
      latencyMs,
      pid: this.bridgeProcess?.pid,
      capabilities,
      error: undefined,
      downloadProgress: undefined,
      downloadPhase: undefined,
      downloadVersion: undefined,
      downloadedBytes: undefined,
      totalBytes: undefined,
      statusMessage: this.pendingRestartVersion
        ? `Rayu engine ${this.pendingRestartVersion} downloaded; applying when active sessions finish`
        : undefined,
    });
    this.emit("connected", client);
  }

  private async spawnBridgeIdempotent(
    binary: string,
    socketPath: string,
    options?: { legacyIsolated?: boolean },
  ): Promise<void> {
    if (this.spawningPromise) return this.spawningPromise;

    const legacyIsolated = Boolean(options?.legacyIsolated);
    this.spawningPromise = (async () => {
      try {
        const cwd = this.getWorkspacePaths()[0] ?? os.homedir();
        const env = legacyIsolated
          ? legacyIsolatedEngineSpawnEnv({ RAYU_API_SOCKET: socketPath })
          : engineSpawnEnv({ RAYU_API_SOCKET: socketPath });
        await this.spawnSharedBridgeImpl({
          binary,
          socketPath,
          cwd,
          env,
          logDir: this.storageDir ?? os.tmpdir(),
          fallbackLockDir: this.engineStorageDir,
          pidFileDir: this.storageDir,
          managedVersion: this.managedVersion,
          dialProbe: async (sock) => {
            const probe = await this.dialClient(sock);
            await probe.close().catch(() => {});
          },
          log: (msg) => this.log(msg),
          onChildSpawned: (child) => {
            this.bridgeProcess = child;
            child.once("exit", () => {
              if (this.bridgeProcess === child) {
                this.bridgeProcess = null;
              }
            });
          },
        });
      } catch (err) {
        if (err instanceof SharedBridgeLegacyCliError) {
          throw new LegacyBridgeCliError(err.message);
        }
        if (err instanceof SharedBridgeSpawnError) {
          throw new FatalBridgeSpawnError(err.message);
        }
        throw err;
      } finally {
        this.spawningPromise = null;
      }
    })();

    return this.spawningPromise;
  }

  private async waitForSharedBridgeReconnect(
    socketPath: string,
    expectedVersion?: string,
    timeoutMs = 12_000,
  ): Promise<RayucodeClient> {
    const { client, latencyMs } = await waitForUpgradedBridge(
      () => this.dialClient(socketPath),
      () => this.disposed,
      expectedVersion,
      timeoutMs,
    );
    this.attachPrimaryClient(client, socketPath, latencyMs);
    return client;
  }

  private startReconnect(): void {
    if (this.disposed || this.windowsBlock.current) return;
    this.reconnectLoop.start(() =>
      this.ensureConnected({ manual: true, recoveryAttempt: true }),
    );
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; version?: string }> {
    const startedAt = Date.now();
    try {
      const client = await this.ensureConnected();
      await client.ping();
      if (this.client !== client) return { ok: false, latencyMs: 0 };
      const latencyMs = Math.max(1, Date.now() - startedAt);
      const compat = inspectEngineCapabilities(client.capabilities, VSCODE_PRODUCT);
      if (compat.warning) {
        this.log(`[compat] ${compat.warning}`);
      }
      this.updateStatus({
        state: "connected",
        latencyMs,
        capabilities: [...client.capabilities],
        error: undefined,
      });
      return {
        ok: true,
        latencyMs,
        version: client.server || this.status.version,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.updateStatus({
        state: Date.now() < this.fatalCooldownUntil ? "error" : "disconnected",
        error: message,
      });
      return { ok: false, latencyMs: 0 };
    }
  }

  async reconnect(): Promise<DaemonStatusView> {
    const hadRecoveryLoop = Boolean(this.reconnectLoop.progress);
    this.clearFatalCooldown();
    this.reconnectLoop.reset();
    const current = this.client;
    this.client = null;
    this.connectedToSharedDaemon = false;
    if (current) {
      this.emit("disconnected", "Reconnecting to Rayu bridge");
      await current.close().catch(() => {});
    } else if (!hadRecoveryLoop) {
      this.emit("disconnected", "Reconnecting to Rayu bridge");
    }
    try {
      await this.ensureConnected({ manual: true, recoveryAttempt: true });
    } catch {
      // If an immediate manual reconnect still fails (for example while the
      // shared engine is mid-reload), kick off background retry recovery.
      if (!this.client && !this.disposed) {
        this.startReconnect();
      }
    }
    return this.getStatus();
  }

  private async terminateProcess(child: ChildProcess, timeoutMs = 3_000): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.removeListener("exit", done);
        child.removeListener("close", done);
        resolve();
      };

      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        done();
      }, timeoutMs);
      timer.unref?.();

      child.once("exit", done);
      child.once("close", done);
      try {
        child.kill("SIGTERM");
      } catch {
        done();
      }
    });
  }

  private isSharedSocketTarget(socketPath: string): boolean {
    return (
      this.connectedToSharedDaemon ||
      Boolean(
        this.lastSharedSocketPath &&
          isSameSocketPath(socketPath, this.lastSharedSocketPath),
      ) ||
      (!this.hasExplicitSocketOverride() &&
        isSameSocketPath(socketPath, sharedApiSocketPath()))
    );
  }

  async restart(): Promise<DaemonStatusView> {
    this.clearFatalCooldown();
    this.reconnectLoop.reset();
    this.pendingRestartVersion = undefined;
    this.pendingRestartBinaryPath = undefined;
    this.stopPendingUpgradeRetryTimer();
    const targetSocket = this.activeSocketPath || this.getConfiguredSocketPath();
    const wasShared = this.isSharedSocketTarget(targetSocket);
    const current = this.client;
    this.client = null;
    this.connectedToSharedDaemon = false;
    this.emit("disconnected", "Restarting Rayu bridge");
    if (current) {
      await current.close().catch(() => {});
    }
    // Never terminate a shared api-bridge that Desktop or CLI also depend on.
    if (!wasShared && this.bridgeProcess) {
      const child = this.bridgeProcess;
      this.bridgeProcess = null;
      await this.terminateProcess(child, 3_000);
    }
    try {
      await this.ensureConnected({ manual: true, recoveryAttempt: true });
    } catch {
      // status updated in ensureConnected
    }
    return this.getStatus();
  }

  private async stopDetachedManagedBridge(socketPath: string): Promise<void> {
    const pidFile = this.storageDir
      ? path.join(this.storageDir, "api-bridge.pid")
      : undefined;
    try {
      const pids = findBridgePidsForSocket(socketPath, { pidFilePath: pidFile });
      if (pids.length > 0) {
        this.log(
          `Stopping previous managed api-bridge PID(s) ${pids.join(", ")} before upgrade`,
        );
        await terminatePidsBestEffort(pids, { graceMs: 2_000, hardMs: 1_000 });
      }
      if (pidFile) {
        fs.rmSync(pidFile, { force: true });
      }
    } catch {
      // best-effort cleanup
    }
  }

  private async triggerDaemonReloadBestEffort(binaryPath: string): Promise<void> {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      let child: ChildProcess;
      try {
        child = spawn(binaryPath, ["--no-update", "server", "reload"], {
          env: legacyIsolatedEngineSpawnEnv(),
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        done();
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        done();
      }, 5_000);
      timer.unref?.();
      child.once("exit", done);
      child.once("error", done);
    });
  }

  private async restartForEngineUpgrade(
    newBinaryPath?: string,
    expectedVersion?: string,
    allowRetry = true,
  ): Promise<DaemonStatusView> {
    const activeClient = this.client;
    const targetSocket = this.activeSocketPath || this.getConfiguredSocketPath();
    const sharedTarget = this.isSharedSocketTarget(targetSocket);

    if (sharedTarget && !activeClient) {
      // Another product (CLI/Desktop) may already be reloading the shared
      // engine right as our update ran, clearing `this.client` via `close`.
      // Never kill the shared bridge or fall back to `RAYU_PRODUCT=vscode`.
      this.stopPendingUpgradeRetryTimer();
      this.pendingRestartVersion = undefined;
      this.pendingRestartBinaryPath = undefined;
      this.clearFatalCooldown();
      this.reconnectLoop.reset();

      const hadSharedConnection = Boolean(
        this.lastSharedSocketPath &&
          isSameSocketPath(targetSocket, this.lastSharedSocketPath),
      );
      let waitErr: unknown;
      if (hadSharedConnection) {
        try {
          await this.waitForSharedBridgeReconnect(
            targetSocket,
            expectedVersion,
            12_000,
          );
          return this.getStatus();
        } catch (err) {
          waitErr = err;
        }
      }

      try {
        const connected = await this.ensureConnected({
          manual: true,
          recoveryAttempt: true,
        });
        const runningVersion = extractServerSemver(connected.server);
        const needsUpgrade =
          Boolean(expectedVersion && isValidReleaseTag(expectedVersion)) &&
          (!runningVersion ||
            compareReleaseVersions(runningVersion, expectedVersion!) < 0);
        if (
          allowRetry &&
          needsUpgrade &&
          this.connectedToSharedDaemon &&
          supportsIdleRuntimeUpgrade(connected)
        ) {
          return await this.restartForEngineUpgrade(
            newBinaryPath,
            expectedVersion,
            false,
          );
        }
        return this.getStatus();
      } catch (reconnectErr) {
        const effective = reconnectErr ?? waitErr;
        const message =
          effective instanceof Error ? effective.message : String(effective);
        this.startReconnect();
        return this.updateStatus({
          state: "disconnected",
          error: message,
        });
      }
    }

    if (this.connectedToSharedDaemon && activeClient) {
      if (!supportsIdleRuntimeUpgrade(activeClient)) {
        return this.updateStatus({
          state: "connected",
          error: "The connected shared engine does not support idle upgrades.",
        });
      }
      const candidatePath =
        newBinaryPath ??
        readManagedBinaryInfo(this.engineStorageDir)?.binaryPath;
      if (!candidatePath) {
        return this.updateStatus({
          state: "connected",
          error: "Upgraded Rust engine binary path is unavailable.",
        });
      }

      const upgradeRes = await requestIdleRuntimeUpgrade(activeClient, candidatePath, this.engineStorageDir);
      if (upgradeRes.status === "busy") {
        // NEVER kill the shared daemon while Desktop, CLI, or VS Code has an active turn!
        this.pendingRestartVersion = expectedVersion ?? this.managedVersion;
        this.pendingRestartBinaryPath = candidatePath;
        this.startPendingUpgradeRetryTimer();
        return this.updateStatus({
          state: "connected",
          managedVersion: this.pendingRestartVersion,
          binarySource: "managed",
          downloadProgress: undefined,
          downloadPhase: undefined,
          downloadVersion: undefined,
          downloadedBytes: undefined,
          totalBytes: undefined,
          statusMessage:
            upgradeRes.message ||
            `Rayu engine ${this.pendingRestartVersion ?? "update"} downloaded; applying when active sessions finish`,
        });
      }

      if (upgradeRes.status === "unchanged") {
        this.stopPendingUpgradeRetryTimer();
        this.pendingRestartVersion = undefined;
        this.pendingRestartBinaryPath = undefined;
        return this.updateStatus({
          state: "connected",
          downloadProgress: undefined,
          downloadPhase: undefined,
          downloadVersion: undefined,
          downloadedBytes: undefined,
          totalBytes: undefined,
          statusMessage: expectedVersion
            ? `Rayu engine ${expectedVersion} is up to date`
            : undefined,
          error: undefined,
        });
      }

      if (upgradeRes.status !== "upgrading") {
        return this.updateStatus({
          state: "connected",
          error:
            upgradeRes.message ||
            `Shared engine upgrade rejected (${upgradeRes.status}).`,
        });
      }

      // Daemon + bridge accepted idle atomic self-upgrade. Disconnect VS Code's
      // client socket only and wait for the upgraded shared bridge to bind.
      this.stopPendingUpgradeRetryTimer();
      this.pendingRestartVersion = undefined;
      this.pendingRestartBinaryPath = undefined;
      const targetSocket = this.activeSocketPath || this.getConfiguredSocketPath();
      this.client = null;
      this.emit("disconnected", "Upgrading shared Rayu engine");
      await activeClient.close().catch(() => {});

      try {
        await this.waitForSharedBridgeReconnect(
          targetSocket,
          upgradeRes.version ?? expectedVersion,
          12_000,
        );
        return this.getStatus();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.startReconnect();
        return this.updateStatus({
          state: "disconnected",
          error: message,
        });
      }
    }

    // Legacy isolated bridge/daemon fallback upgrade path (never runs on shared_daemon_v1)
    const socketPath = this.activeSocketPath || this.getConfiguredSocketPath();
    if (newBinaryPath) {
      await this.triggerDaemonReloadBestEffort(newBinaryPath);
    }
    const current = this.client;
    this.client = null;
    this.emit("disconnected", "Upgrading Rayu engine");
    if (current) {
      await current.close().catch(() => {});
    }
    if (this.bridgeProcess) {
      const child = this.bridgeProcess;
      this.bridgeProcess = null;
      await this.terminateProcess(child, 3_000);
    }
    await this.stopDetachedManagedBridge(socketPath);
    if (await waitForEndpointClosed(socketPath, 2_000)) {
      removeStaleWindowsBridgeLockIfClosed(socketPath);
    }
    return this.restart();
  }

  /**
   * Explicitly install or update the managed Rayu engine binary from GitHub Releases
   * into the unified shared store and upgrade/connect cleanly.
   */
  async updateEngine(): Promise<DaemonStatusView> {
    if (this.activeUpdatePromise) return this.activeUpdatePromise;
    this.clearFatalCooldown();

    this.activeUpdatePromise = (async () => {
      const socketPath = this.activeSocketPath || this.getConfiguredSocketPath();
      const wasConnected = Boolean(this.client);

      let updated = false;
      let installedBinaryPath: string | undefined;
      let currentVersion: string | undefined;
      try {
        this.isUpdatingBinary = true;
        const res = await this.checkAndUpdateManagedBinaryImpl({
          storageDir: this.engineStorageDir,
          extensionVersion: this.extensionVersion,
          force: true,
          onProgress: (event) => this.emitInstallProgress(socketPath, event),
        });

        if (res.error) {
          return this.updateStatus({
            state: wasConnected ? "connected" : "error",
            error: res.error,
            downloadProgress: undefined,
            downloadPhase: undefined,
            downloadVersion: undefined,
            downloadedBytes: undefined,
            totalBytes: undefined,
            statusMessage: undefined,
          });
        }

        if (res.binaryPath) {
          this.preferManagedBinary = true;
          this.binarySource = "managed";
          this.managedVersion = res.currentVersion;
          installedBinaryPath = res.binaryPath;
          currentVersion = res.currentVersion;
        }
        updated = res.updated;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return this.updateStatus({
          state: wasConnected ? "connected" : "error",
          error: message,
          downloadProgress: undefined,
          downloadPhase: undefined,
          downloadVersion: undefined,
          downloadedBytes: undefined,
          totalBytes: undefined,
          statusMessage: undefined,
        });
      } finally {
        this.isUpdatingBinary = false;
        this.finishNotificationProgress();
      }

      try {
        if (updated) {
          return await this.restartForEngineUpgrade(
            installedBinaryPath,
            currentVersion,
          );
        }
        if (!wasConnected) {
          return await this.restart();
        }
        return this.updateStatus({
          state: "connected",
          downloadProgress: undefined,
          downloadPhase: undefined,
          downloadVersion: undefined,
          downloadedBytes: undefined,
          totalBytes: undefined,
          statusMessage: currentVersion
            ? `Rayu engine ${currentVersion} is up to date`
            : undefined,
          error: undefined,
        });
      } finally {
        this.activeUpdatePromise = null;
      }
    })();

    return this.activeUpdatePromise;
  }

  /**
   * Automatically check & ensure the Rust engine on VS Code startup:
   * - If the shared daemon is already running or a valid Rust engine exists in
   *   the shared store, zero download occurs.
   * - If no valid Rust engine exists on a standalone VS Code install (or only
   *   legacy Node `rayu-cli` is on `PATH`), downloads into the shared store
   *   with live progress and warms up the shared engine.
   */
  bootstrapOnStartup(): void {
    if (this.disposed || this.initialUpdateTimer) return;

    const runStartupOrPeriodicCheck = async () => {
      if (this.disposed) return;
      if (this.backgroundUpdatePromise) {
        await this.backgroundUpdatePromise.catch(() => {});
        return;
      }
      if (this.getConfiguredBinaryPath() || process.env.RAYU_BINARY?.trim()) {
        if (this.isAutoStartEnabled() && this.status.state !== "connected") {
          void this.ensureConnected().catch(() => {});
        }
        return;
      }

      const resolved = await this.resolveValidatedBinary();

      // Fresh standalone VS Code install with no valid Rust engine: download
      // and warm up the shared engine (+ api-bridge when auto-start is enabled).
      if (!resolved) {
        if (this.isAutoStartEnabled()) {
          await this.ensureConnected().catch((err) => {
            this.log(
              `Startup engine bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        } else if (this.isAutoUpdateEnabled()) {
          const socketPath = this.getConfiguredSocketPath();
          await this.ensureManagedBinaryLocked(socketPath, false).catch((err) => {
            this.log(
              `Startup engine download failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        }
        return;
      }

      // Warm up the shared bridge connection on startup when auto-start is
      // enabled so per-product isolation and daemon auth sync settle early.
      if (this.isAutoStartEnabled() && this.status.state !== "connected") {
        void this.ensureConnected().catch(() => {});
      }

      const existingManaged = readManagedBinaryInfo(this.engineStorageDir);
      if (
        !this.isAutoUpdateEnabled() ||
        resolved.source === "configured" ||
        resolved.source === "env" ||
        resolved.source === "workspace"
      ) {
        return;
      }

      const installedVersionHint = existingManaged
        ? undefined
        : extractServerSemver(this.status.version) ??
          (await probeBinarySemver(resolved.path));

      const socketPath = this.activeSocketPath || this.getConfiguredSocketPath();
      const task = (async () => {
        let res;
        let emittedTransferProgress = false;
        try {
          res = await this.checkAndUpdateManagedBinaryImpl({
            storageDir: this.engineStorageDir,
            extensionVersion: this.extensionVersion,
            installedVersionHint,
            checkIntervalMs: BACKGROUND_UPDATE_CHECK_INTERVAL_MS,
            onProgress: (event) => {
              const isActive =
                event.phase === "downloading" ||
                event.phase === "verifying" ||
                event.phase === "extracting" ||
                event.phase === "installing";
              if (isActive) {
                this.isUpdatingBinary = true;
              }
              if (isActive || event.phase === "ready") {
                emittedTransferProgress = true;
                this.emitInstallProgress(socketPath, event);
              } else if (event.phase === "error" && emittedTransferProgress) {
                this.emitInstallProgress(socketPath, event);
              }
            },
          });
        } finally {
          this.isUpdatingBinary = false;
          this.finishNotificationProgress();
        }

        if (!res.updated || !res.currentVersion) {
          return;
        }

        this.preferManagedBinary = true;
        this.binarySource = "managed";
        this.managedVersion = res.currentVersion;
        this.log(`Background engine update installed ${res.currentVersion}`);

        if (!this.isTurnActive?.()) {
          await this.restartForEngineUpgrade(res.binaryPath, res.currentVersion);
        } else {
          this.pendingRestartVersion = res.currentVersion;
          this.pendingRestartBinaryPath = res.binaryPath;
          this.startPendingUpgradeRetryTimer();
          this.updateStatus({
            managedVersion: res.currentVersion,
            binarySource: "managed",
            downloadProgress: undefined,
            downloadPhase: undefined,
            downloadVersion: undefined,
            downloadedBytes: undefined,
            totalBytes: undefined,
            statusMessage: `Rayu engine ${res.currentVersion} downloaded; applying automatically when turn finishes`,
          });
        }
      })();

      this.backgroundUpdatePromise = task;
      try {
        await task;
      } finally {
        if (this.backgroundUpdatePromise === task) {
          this.backgroundUpdatePromise = null;
        }
      }
    };

    this.initialUpdateTimer = setTimeout(() => {
      void runStartupOrPeriodicCheck().catch((err) => {
        this.log(
          `Startup engine bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, INITIAL_UPDATE_CHECK_DELAY_MS);
    this.initialUpdateTimer.unref?.();

    this.periodicUpdateTimer = setInterval(() => {
      void runStartupOrPeriodicCheck().catch((err) => {
        this.log(
          `Periodic engine update check failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, BACKGROUND_UPDATE_CHECK_INTERVAL_MS);
    this.periodicUpdateTimer.unref?.();
  }

  /**
   * Apply a deferred background Rust engine upgrade as soon as active streaming completes.
   */
  notifyTurnIdle(): void {
    if (
      this.disposed ||
      !this.pendingRestartVersion ||
      this.isTurnActive?.() ||
      this.activeUpdatePromise
    ) {
      return;
    }
    const version = this.pendingRestartVersion;
    const binaryPath = this.pendingRestartBinaryPath;
    this.pendingRestartVersion = undefined;
    this.pendingRestartBinaryPath = undefined;
    this.stopPendingUpgradeRetryTimer();
    this.log(`Turn idle; applying downloaded Rayu engine update ${version}`);
    void this.restartForEngineUpgrade(binaryPath, version).catch((err) => {
      this.log(
        `Deferred engine upgrade restart failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  scheduleEngineUpdateCheck(): void {
    this.bootstrapOnStartup();
  }

  async reloadDaemon(
    activeSessionId?: string,
    attachedClient?: RayucodeClient,
  ): Promise<{ ok: boolean; message?: string }> {
    try {
      if (activeSessionId) {
        const client =
          attachedClient ?? (await this.ensureConnected({ manual: true }));
        const res = await client.runtimeCommand(
          activeSessionId,
          "server_reload",
          [],
        );
        return { ok: true, message: res.message || "Daemon reloaded." };
      }
      await this.restart();
      return { ok: true, message: "Bridge restarted." };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  dispose(): void {
    this.disposed = true;
    this.windowsBlock.clear();
    this.reconnectLoop.reset();
    this.finishNotificationProgress();
    this.stopPendingUpgradeRetryTimer();
    if (this.initialUpdateTimer) {
      clearTimeout(this.initialUpdateTimer);
      this.initialUpdateTimer = null;
    }
    if (this.periodicUpdateTimer) {
      clearInterval(this.periodicUpdateTimer);
      this.periodicUpdateTimer = null;
    }
    this.configDisposable?.dispose();
    const current = this.client;
    this.client = null;
    this.connectedToSharedDaemon = false;
    void current?.close();
    // Never terminate the shared api-bridge or daemon on VS Code dispose:
    // other VS Code windows, CLI, and RayuCode Desktop share the same engine.
    this.bridgeProcess = null;
    this.outputChannel.dispose();
  }
}
