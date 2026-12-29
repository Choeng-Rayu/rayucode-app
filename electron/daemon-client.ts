import { execFile } from "node:child_process"
import { EventEmitter } from "node:events"
import {
  findBridgePidsForSocket,
  isSameSocketPath,
  readDaemonPidsFromRegistries,
  removeStaleWindowsBridgeLockIfClosed,
  terminatePidsBestEffort,
  waitForEndpointClosed,
} from "./shared/bridge-process-cleanup.js"
import { clearAttachedSession, type SessionSlashRequest } from "./shared/session-slash-requests.js"
import {
  BundledBinaryIntegrityError,
  checkAndUpdateManagedBinary,
  compareReleaseVersions,
  computeSha256,
  ensureManagedBinary,
  isValidRustEngineBinary,
  isValidReleaseTag,
  readManagedBinaryInfo,
  resolveSharedEngineStoreDir,
  seedBundledBinaryToSharedStore,
  type InstallProgressEvent,
} from "./shared/engine-binary-installer.js"
import {
  EngineBlockedError,
  EngineBlockWatch,
  explainStartError,
} from "./shared/windows-block.js"
import type { EngineBlock } from "./shared/engine-block.js"
import {
  extractEngineSemver as readEngineSemver,
  requestIdleRuntimeUpgrade,
  requireSharedBridge,
  SharedBridgeLegacyCliError,
  sharedEngineSpawnEnv,
  spawnSharedApiBridge,
  supportsIdleRuntimeUpgrade,
  waitForUpgradedBridge,
} from "./shared/shared-bridge-spawn.js"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  HarnessError,
  RayucodeClient,
  SHARED_DAEMON_CAPABILITY,
  sharedApiSocketPath,
  unixSocketTransport,
  type ApiRequest,
  type CapabilitiesPayload,
  type ConfigStatePayload,
  type ConnectOptions,
  type ErrorCode,
  type FileChangeActionKind,
  type FileChangeActionResponse,
  type FileChangeDiffPayload,
  type FileChangesSnapshot,
  type FileContent,
  type HistoryMessage,
  type ImageAttachment,
  type PermissionDecision,
  type RenderedImage,
  type RuntimeCommand,
  type RuntimeInfo,
  type ServerFrame,
  type SessionInfo,
  type Transport,
} from "@rayu-dev/rayucode-sdk"

import {
  isTodoToolEvent,
  normalizeTodoItems,
  type SessionTodoItem,
} from "@rayu-dev/rayucode-session-core/client"
import {
  SessionSocketPool,
  type HarnessFrameLike,
} from "@rayu-dev/rayucode-session-core/host"

import {
  getRayuAppConfigDir,
  getRayuConfigDir,
  isRayuProductIsolation,
  ownsDesktopSignIn,
} from "./auth-bridge.js"
import {
  buildDesktopSdkTools,
  type DesktopToolDeps,
} from "./desktop-tools.js"

import {
  RAYU_ENV_FILE,
  RAYU_SESSION_FILE,
  assertRayuProviderId,
  productSessionRelativePath,
  resolveLegacyXdgConfigDir,
} from "./shared/rayu-product-auth.js"
import { inspectEngineCapabilities } from "./shared/engine-compat.js"
import { compactSession } from "./shared/compact-request.js"
import { OpenPermissions } from "./shared/agent-permissions.js"
import { CONNECTION_LOST, TurnRecovery } from "./shared/turn-recovery.js"
import { GLOBAL_RUNTIME_COMMANDS } from "./shared/runtime-commands.js"
import {
  isDisconnected,
  ReconnectLoop,
  reconnectMessage,
  runAgainWhenBack,
  type ReconnectProgress,
} from "./shared/reconnect.js"
import {
  evictPooledSession,
  listPooledClients,
} from "./shared/session-pool-compat.js"
import { isNeverUsed } from "./shared/session-list-window.js"
import { SessionOperationQueue } from "./shared/session-lock.js"

/**
 * Desktop's product id. Sent in `Hello.product` when connecting to the unified
 * shared Rust engine (`shared_daemon_v1`) so Desktop keeps its own Rayu sign-in,
 * active-product badge, and attribution inside the single shared daemon.
 * Also passed to legacy `RayucodeClient.launch({ product })` fallback when an
 * older `< v1.21` daemon occupies the shared socket.
 */
export const DESKTOP_PRODUCT = "desktop" as const

export type PermissionModeId =
  | "default"
  | "acceptEdits"
  | "plan"
  | "fullManage"
  | "orchestrator"

function toWirePermissionMode(mode: PermissionModeId): string {
  if (mode === "acceptEdits") return "accept_edits"
  if (mode === "fullManage") return "full_manage"
  return mode
}

function fromWirePermissionMode(raw: string): PermissionModeId | null {
  switch (raw.trim()) {
    case "default":
      return "default"
    case "accept_edits":
    case "acceptEdits":
      return "acceptEdits"
    case "plan":
      return "plan"
    case "full_manage":
    case "fullManage":
      return "fullManage"
    case "orchestrator":
      return "orchestrator"
    default:
      return null
  }
}

function isUnixSocketPath(socketPath: string): boolean {
  try {
    return fs.statSync(socketPath).isSocket()
  } catch {
    return false
  }
}

export function wrapTransportWithSupportsPermissions(base: Transport): Transport {
  let patchedHello = false
  return {
    write(data: string) {
      if (!patchedHello && data.includes('"hello"')) {
        const rewritten = data
          .split("\n")
          .map((line) => {
            const trimmed = line.trim()
            if (!trimmed || patchedHello) return line
            try {
              const parsed = JSON.parse(trimmed) as Record<string, unknown>
              if (parsed.req === "hello") {
                patchedHello = true
                if (parsed.supports_permissions === undefined) {
                  parsed.supports_permissions = true
                }
                return JSON.stringify(parsed)
              }
            } catch {
              // preserve non-JSON line
            }
            return line
          })
          .join("\n")
        base.write(rewritten)
        return
      }
      base.write(data)
    },
    onData: (listener) => base.onData(listener),
    onClose: (listener) => base.onClose(listener),
    close: () => base.close(),
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function getDesktopInstanceHome(): string {
  return path.join(getRayuConfigDir(), "desktop-instance")
}

function safeSymlinkFile(source: string, destination: string): void {
  try {
    if (!fs.existsSync(source)) return
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(destination)
      } catch {
        // absent
      }
      fs.symlinkSync(source, destination)
      return
    }
    // On Windows without Developer Mode, symlinkSync throws EPERM; try symlink
    // only when destination doesn't exist, and fall back to atomic temp+rename
    // copy so the Rust daemon never observes a missing or truncated auth file.
    try {
      if (!fs.existsSync(destination)) {
        fs.symlinkSync(source, destination)
        return
      }
      if (fs.lstatSync(destination).isSymbolicLink()) {
        fs.unlinkSync(destination)
        fs.symlinkSync(source, destination)
        return
      }
    } catch {
      // fall through to atomic copy fallback
    }
    throw new Error("fallback-to-copy")
  } catch {
    // Fallback to atomic copy if symlinks are restricted (e.g. Windows without Developer Mode)
    const tmpDest = `${destination}.tmp-${process.pid}-${Date.now()}`
    try {
      fs.copyFileSync(source, tmpDest)
      try {
        fs.renameSync(tmpDest, destination)
      } catch {
        fs.copyFileSync(source, destination)
      }
      if (process.platform !== "win32") {
        fs.chmodSync(destination, 0o600)
      }
    } catch {
      // non-fatal
    } finally {
      try {
        if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest)
      } catch {
        // ignore
      }
    }
  }
}

function unlinkIfSymlink(targetPath: string): void {
  try {
    if (fs.lstatSync(targetPath).isSymbolicLink()) {
      fs.unlinkSync(targetPath)
    }
  } catch {
    // absent
  }
}

/**
 * Mirror shared Rayu credentials and MCP config into our persistent Desktop
 * instance home. When `isolated` is true (protocol 1.17+ `product_isolation`),
 * never symlink the CLI's `rayu-auth.json` — remove any stale CLI symlink and
 * mirror Desktop's own `auth/desktop.json` instead.
 */
export function syncRayuCredentialsToInstanceHome(
  instanceHome: string,
  options?: { isolated?: boolean }
): void {
  try {
    fs.mkdirSync(instanceHome, { recursive: true, mode: 0o700 })
  } catch {
    return
  }

  const isolated = options?.isolated ?? isRayuProductIsolation()
  const userHome = getRayuConfigDir()
  const cliAuthSource = path.join(userHome, RAYU_SESSION_FILE)
  const cliAuthDest = path.join(instanceHome, RAYU_SESSION_FILE)
  if (isolated) {
    unlinkIfSymlink(cliAuthDest)
    const desktopRel = productSessionRelativePath(DESKTOP_PRODUCT)
    const desktopAuthSource = path.join(userHome, desktopRel)
    const desktopAuthDest = path.join(instanceHome, desktopRel)
    if (fs.existsSync(desktopAuthSource)) {
      safeSymlinkFile(desktopAuthSource, desktopAuthDest)
    } else {
      try {
        fs.unlinkSync(desktopAuthDest)
      } catch {
        // absent
      }
    }
  } else if (fs.existsSync(cliAuthSource)) {
    safeSymlinkFile(cliAuthSource, cliAuthDest)
  } else {
    try {
      fs.unlinkSync(cliAuthDest)
    } catch {
      // absent
    }
  }

  const envSource = path.join(getRayuAppConfigDir(), RAYU_ENV_FILE)
  const envDest = path.join(instanceHome, "config", "rayucode", RAYU_ENV_FILE)
  if (fs.existsSync(envSource)) {
    safeSymlinkFile(envSource, envDest)
  } else {
    try {
      fs.unlinkSync(envDest)
    } catch {
      // absent
    }
  }

  // Share user's MCP server registry (~/.rayu/mcp.json) with the Desktop daemon
  const mcpSource = path.join(userHome, "mcp.json")
  const mcpDest = path.join(instanceHome, "mcp.json")
  if (fs.existsSync(mcpSource)) {
    safeSymlinkFile(mcpSource, mcpDest)
  } else {
    try {
      fs.unlinkSync(mcpDest)
    } catch {
      // absent
    }
  }

  // Share Telegram remote settings (~/.rayu/telegram-remote.json) so even legacy
  // isolated Desktop daemon instances observe the same pairing state as CLI/VS Code.
  const telegramSource = path.join(userHome, "telegram-remote.json")
  const telegramDest = path.join(instanceHome, "telegram-remote.json")
  if (fs.existsSync(telegramSource)) {
    safeSymlinkFile(telegramSource, telegramDest)
  } else {
    unlinkIfSymlink(telegramDest)
  }

  // Migrate any legacy isolated sessions from ~/.rayu/desktop-instance/sessions
  // into the canonical shared ~/.rayu/sessions directory so CLI, VS Code, and
  // Desktop all see the same unified session store.
  const isolatedSessionsDir = path.join(instanceHome, "sessions")
  const canonicalSessionsDir = path.join(userHome, "sessions")
  try {
    if (
      fs.existsSync(isolatedSessionsDir) &&
      !fs.lstatSync(isolatedSessionsDir).isSymbolicLink()
    ) {
      fs.mkdirSync(canonicalSessionsDir, { recursive: true, mode: 0o700 })
      for (const entry of fs.readdirSync(isolatedSessionsDir)) {
        const srcPath = path.join(isolatedSessionsDir, entry)
        const dstPath = path.join(canonicalSessionsDir, entry)
        if (!fs.existsSync(dstPath)) {
          try {
            fs.renameSync(srcPath, dstPath)
          } catch {
            try {
              fs.copyFileSync(srcPath, dstPath)
            } catch {
              // ignore individual copy error
            }
          }
        }
      }
    }
  } catch {
    // non-fatal migration
  }
}

function pickNewestExisting(paths: string[]): string | undefined {
  let bestPath: string | undefined
  let bestMtime = -1
  for (const p of paths) {
    try {
      const st = fs.statSync(p)
      if (st.isFile() && st.mtimeMs > bestMtime) {
        bestMtime = st.mtimeMs
        bestPath = p
      }
    } catch {
      // absent
    }
  }
  return bestPath
}

export type DesktopBinarySource = "env" | "dev" | "managed" | "bundled" | "local"

export interface ResolvedDesktopBinary {
  path: string
  source: DesktopBinarySource
  version?: string
}

export interface ResolveDesktopBinaryOptions {
  engineStorageDir?: string
  isPackaged?: boolean
  bundledEngineVersion?: string
  preferManaged?: boolean
  resourcesPath?: string
  appRoot?: string
  env?: NodeJS.ProcessEnv
}

export function getDesktopManagedEngineDir(): string {
  return resolveSharedEngineStoreDir()
}

export function extractEngineSemver(raw?: string): string | undefined {
  const version = readEngineSemver(raw)
  return version ? `v${version}` : undefined
}

function readBundledManifestVersion(binaryPath: string): string | undefined {
  try {
    const manifestPath = path.join(path.dirname(binaryPath), "engine-manifest.json")
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      version?: unknown
    }
    if (typeof parsed.version === "string" && isValidReleaseTag(parsed.version)) {
      return parsed.version.trim()
    }
  } catch {
    // manifest optional
  }
  return undefined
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
            resolve(undefined)
            return
          }
          resolve(extractEngineSemver(stdout) ?? extractEngineSemver(stderr))
        }
      )
    } catch {
      resolve(undefined)
    }
  })
}

async function hasSameContent(one: string, other: string): Promise<boolean> {
  if (one === other) return true
  const [first, second] = await Promise.all([computeSha256(one), computeSha256(other)])
  return first === second
}

export function resolveBundledRayuBinaryWithMeta(
  options: {
    resourcesPath?: string
    appRoot?: string
    bundledEngineVersion?: string
  } = {}
): ResolvedDesktopBinary | undefined {
  const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
  const appRoot = options.appRoot ?? path.resolve(__dirname, "..")
  const builderOs =
    process.platform === "darwin"
      ? "mac"
      : process.platform === "win32"
        ? "win"
        : "linux"
  const builderArch = process.arch === "arm64" ? "arm64" : "x64"
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const bundledCandidates = [
    // Packaged desktop app: bundled inside Resources/bin/rayu(.exe)
    resourcesPath ? path.join(resourcesPath, "bin", binName) : undefined,
    // Pre-staged desktop sidecar in local standalone repo
    path.join(appRoot, "resources", "bin", `${builderOs}-${builderArch}`, binName),
  ].filter((p): p is string => Boolean(p))
  const bundledPath = bundledCandidates.find((candidate) => fs.existsSync(candidate))
  if (!bundledPath) return undefined
  const bundledVersion =
    readBundledManifestVersion(bundledPath) ??
    (options.bundledEngineVersion && isValidReleaseTag(options.bundledEngineVersion)
      ? options.bundledEngineVersion.trim()
      : undefined)
  return {
    path: bundledPath,
    source: "bundled",
    version: bundledVersion,
  }
}

export function resolveLocalRayuBinaryWithMeta(
  options: ResolveDesktopBinaryOptions = {}
): ResolvedDesktopBinary | undefined {
  const env = options.env ?? process.env
  if (env.RAYU_BINARY !== undefined) {
    const overridden = env.RAYU_BINARY.trim()
    return overridden && fs.existsSync(overridden)
      ? { path: overridden, source: "env" }
      : undefined
  }
  const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
  const appRoot = options.appRoot ?? path.resolve(__dirname, "..")
  const siblingEngineRoot = path.resolve(appRoot, "..", "rayucode-v2")
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const localDevBinary = pickNewestExisting([
    path.join(siblingEngineRoot, "target", "selfdev", binName),
    path.join(siblingEngineRoot, "target", "release", binName),
    path.join(siblingEngineRoot, "target", "debug", binName),
  ])

  // In unpackaged local development, prefer the sibling rayucode-v2 dev build
  // unless an explicit managed upgrade was requested.
  if (!options.isPackaged && !options.preferManaged && localDevBinary) {
    return { path: localDevBinary, source: "dev" }
  }

  const engineStorageDir = options.engineStorageDir ?? getDesktopManagedEngineDir()
  const managedInfo = engineStorageDir ? readManagedBinaryInfo(engineStorageDir) : null

  const bundledResolved = resolveBundledRayuBinaryWithMeta({
    resourcesPath,
    appRoot,
    bundledEngineVersion: options.bundledEngineVersion,
  })
  const bundledPath = bundledResolved?.path
  const bundledVersion = bundledResolved?.version

  if (managedInfo) {
    const managedIsCurrentOrPreferred =
      Boolean(options.preferManaged) ||
      !bundledPath ||
      !bundledVersion ||
      compareReleaseVersions(managedInfo.version, bundledVersion) >= 0
    if (managedIsCurrentOrPreferred) {
      return {
        path: managedInfo.binaryPath,
        source: "managed",
        version: managedInfo.version,
      }
    }
  }

  if (bundledPath) {
    return {
      path: bundledPath,
      source: "bundled",
      version: bundledVersion,
    }
  }

  if (localDevBinary) {
    return { path: localDevBinary, source: "dev" }
  }

  const home = os.homedir()
  const localAppData = env.LOCALAPPDATA ?? path.join(home, "AppData", "Local")
  const localCandidates = [
    path.join(home, ".local", "bin", binName),
    path.join(home, ".rayu", "builds", "current", binName),
    path.join(home, ".rayu", "builds", "stable", binName),
    ...(process.platform === "win32"
      ? [
          path.join(localAppData, "rayu", "bin", binName),
          path.join(localAppData, "rayu", "builds", "current", binName),
          path.join(localAppData, "rayu", "builds", "stable", binName),
        ]
      : []),
    path.join(home, ".cargo", "bin", binName),
    `/opt/homebrew/bin/${binName}`,
    `/usr/local/bin/${binName}`,
  ]
  const localFound = localCandidates.find((candidate) => fs.existsSync(candidate))
  if (localFound) {
    return { path: localFound, source: "local" }
  }

  const rawPath = env.PATH ?? ""
  for (const dir of rawPath.split(path.delimiter)) {
    const trimmedDir = dir.trim()
    // SEC-4: never resolve relative or CWD entries from PATH.
    if (!trimmedDir || !path.isAbsolute(trimmedDir)) continue
    const candidate = path.join(trimmedDir, binName)
    try {
      if (fs.statSync(candidate).isFile()) {
        return { path: candidate, source: "local" }
      }
    } catch {
      // absent
    }
  }
  return undefined
}

export function resolveLocalRayuBinary(): string | undefined {
  return resolveLocalRayuBinaryWithMeta()?.path
}

const SYNTHETIC_EXTERNAL_SESSION_RE =
  /^(claude_code|claude_desktop|codex|codex_desktop|cursor|opencode|pi|antigravity):(.+)$/

export function parseSyntheticExternalSessionId(
  sessionId: string
): { source: string; externalSessionId: string } | null {
  const match = SYNTHETIC_EXTERNAL_SESSION_RE.exec(sessionId.trim())
  if (!match) return null
  const source = match[1]
  const externalSessionId = match[2]?.trim() ?? ""
  if (!externalSessionId) return null
  return { source, externalSessionId }
}

export interface DaemonEngineUpdateStatus {
  state:
    | "idle"
    | "checking"
    | "downloading"
    | "verifying"
    | "extracting"
    | "installing"
    | "restarting"
    | "up_to_date"
    | "updated"
    | "pending_restart"
    | "error"
  currentVersion?: string
  latestVersion?: string
  percent?: number
  downloadedBytes?: number
  totalBytes?: number
  message?: string
  error?: string
  checkedAt?: number
}

export interface DesktopEngineUpdateResult {
  checked: boolean
  updated: boolean
  restarted: boolean
  deferred: boolean
  currentVersion?: string
  latestVersion?: string
  message: string
  error?: string
  status: DaemonConnectionStatus
}

export interface DaemonConnectionStatus {
  connected: boolean
  reconnecting: boolean
  reconnect?: ReconnectProgress
  socketPath: string
  version: string
  latencyMs: number
  mode?: "live" | "demo"
  capabilities?: string[]
  lastError?: string | null
  /** Windows refuses to start the engine, and why. */
  blockedBy?: EngineBlock
  engineSource?: DesktopBinarySource
  managedEngineVersion?: string
  engineUpdate?: DaemonEngineUpdateStatus
}

export interface RayuDaemonClientOptions {
  socketPath?: string
  resolveBinary?: () => string | undefined
  appVersion?: string
  isPackaged?: boolean
  engineStorageDir?: string
  bundledEngineVersion?: string
  resourcesPath?: string
  /**
   * The app came from the Microsoft Store. Windows trusts it because of its package,
   * so only the engine inside is safe from Smart App Control: a copy or a download
   * has no signature. The Store updates the app and its engine together.
   */
  windowsStore?: boolean
  autoUpdateEngine?: boolean
  initialEngineUpdateDelayMs?: number
  periodicEngineUpdateIntervalMs?: number
  readAutoUpdateEnginePreference?: () => boolean
  ensureManagedBinaryImpl?: typeof ensureManagedBinary
  checkAndUpdateManagedBinaryImpl?: typeof checkAndUpdateManagedBinary
  spawnSharedBridgeImpl?: typeof spawnSharedApiBridge
  validateRustBinaryImpl?: typeof isValidRustEngineBinary
  seedBundledBinaryImpl?: typeof seedBundledBinaryToSharedStore
}

function readClientCapabilities(client: RayucodeClient): string[] {
  return Array.isArray(client.capabilities) ? [...client.capabilities] : []
}

export function hasLocalRayuCredentials(): boolean {
  if (process.env.RAYU_API_KEY?.trim()) return true
  const userHome = getRayuConfigDir()
  const credentialFiles = [
    RAYU_SESSION_FILE,
    productSessionRelativePath(DESKTOP_PRODUCT),
  ]
  for (const file of credentialFiles) {
    if (fs.existsSync(path.join(userHome, file))) return true
  }
  if (fs.existsSync(path.join(getRayuAppConfigDir(), RAYU_ENV_FILE))) return true
  const legacyEnv = path.join(resolveLegacyXdgConfigDir(), RAYU_ENV_FILE)
  return fs.existsSync(legacyEnv)
}

function emptyFileChangesSnapshot(sessionId: string): FileChangesSnapshot {
  return {
    session_id: sessionId,
    latest_turn_id: 0,
    total_pending_files: 0,
    total_additions: 0,
    total_deletions: 0,
    files: [],
  }
}

export function extractHarnessErrorCode(
  err: unknown
): ErrorCode | string | undefined {
  if (err instanceof HarnessError) {
    return err.code
  }
  if (
    err &&
    typeof err === "object" &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    return (err as { code: string }).code
  }
  return undefined
}

function isBusyError(err: unknown): boolean {
  return extractHarnessErrorCode(err) === "busy"
}

function isUnsupportedFileChangesError(err: unknown): boolean {
  const code = extractHarnessErrorCode(err)
  return code === "unsupported" || code === "unknown_request"
}

export function hasLeftoverLegacyDesktopInstance(
  instanceHome: string,
  canonicalHome: string,
  options?: {
    platform?: NodeJS.Platform
    findBridgePids?: (socketPath: string) => number[]
    readDaemonPids?: (
      homeDirs: readonly string[],
      daemonSocketPath: string
    ) => number[]
  }
): boolean {
  const platform = options?.platform ?? process.platform
  const runtimeDir = path.join(instanceHome, "run")
  const apiSocket = path.join(runtimeDir, "rayu-api.sock")
  const daemonSocket = path.join(runtimeDir, "rayu.sock")
  if (platform !== "win32") {
    return fs.existsSync(apiSocket)
  }

  // Windows named pipes do not create a filesystem node at `rayu-api.sock`.
  // Check the fast `servers.json` daemon registries first, then only fall back
  // to the Windows process scan if a legacy `desktop-instance/run` directory or
  // bridge lock file exists on disk.
  const readDaemonPids =
    options?.readDaemonPids ??
    ((homeDirs, sock) =>
      readDaemonPidsFromRegistries(homeDirs, sock, { platform }))
  if (readDaemonPids([canonicalHome, instanceHome], daemonSocket).length > 0) {
    return true
  }

  const apiLock = path.join(runtimeDir, "rayu-api.lock")
  if (!fs.existsSync(apiLock) && !fs.existsSync(runtimeDir)) {
    return false
  }
  const findBridgePids =
    options?.findBridgePids ??
    ((sock) => findBridgePidsForSocket(sock, { platform }))
  return findBridgePids(apiSocket).length > 0
}

interface OpenedSession {
  client: RayucodeClient
  info: SessionInfo
}

export class RayuDaemonClient extends EventEmitter {
  private socketPath: string
  private client: RayucodeClient | null = null
  private launchedClient: RayucodeClient | null = null
  private ownsLaunchedDaemon = false
  private attachedSessionId: string | null = null
  private connecting: Promise<RayucodeClient> | null = null
  private launching: Promise<DaemonConnectionStatus> | null = null
  private checking: Promise<DaemonConnectionStatus> | null = null
  private shuttingDown = false
  private readonly windowsBlock = new EngineBlockWatch(() => {
    void this.launchOrRetry(this.activeWorkingDir ?? undefined)
  })
  private recoverySessionId: string | null = null
  private readonly reconnectLoop = new ReconnectLoop(() => {
    this.emit("status", this.getStatus())
  })
  private hasConnectedOnce = false
  private hasProbedOnce = false
  private desktopRuntime: DesktopToolDeps | null = null
  private activeWorkingDir: string | null = null
  private readonly sessionWorkingDirs = new Map<string, string>()
  private readonly sessionInfoCache = new Map<string, SessionInfo>()
  private readonly resolvedExternalSessionIds = new Map<string, string>()
  private readonly resolvingExternalSessionPromises = new Map<
    string,
    Promise<string>
  >()
  /** Mode the user picked per session. Replayed when that session re-attaches
   * (reconnect, pool eviction). Never applied to other sessions: picking Plan
   * in one chat must not put the next chat in Plan. */
  private desiredPermissionModeBySession = new Map<string, PermissionModeId>()
  private syncedPermissionModeBySession = new Map<string, PermissionModeId>()
  private readonly openPermissions = new OpenPermissions()
  private readonly turnRecovery = new TurnRecovery({
    // In one line with what the page does: two connections for one chat replace each other.
    attach: (sessionId) =>
      this.runForSession(sessionId, async () =>
        this.ensureAttached(await this.connect(), sessionId, { deferPostAttachSync: true })
      ),
    isWorking: (sessionId) => this.pool.getActiveTurnSessionIds().includes(sessionId),
    markWorking: (sessionId, isWorking) =>
      isWorking ? this.pool.markTurnActive(sessionId) : this.pool.markTurnSettled(sessionId),
    show: (frame) => this.emit("harness-event", frame as unknown as ServerFrame),
  })
  private pendingPermissionSync = new Map<string, PermissionModeId>()
  private pendingToolSync = new Set<string>()
  private configuredToolSessions = new Set<string>()
  private readonly MAX_SESSION_CLIENTS = 6
  private readonly pool: SessionSocketPool<RayucodeClient>
  private readonly sessionQueue = new SessionOperationQueue()
  private readonly openings = new Map<string, Promise<OpenedSession>>()
  private readonly claimingClients = new WeakSet<RayucodeClient>()
  private knownSessionIds = new Set<string>()
  private boundPrimaryCloseClients = new WeakSet<RayucodeClient>()
  /** The chat that each window asked for last. */
  private readonly latestHistoryRequest = new Map<string, string>()
  /** Chats that a window has on screen or in a tab. */
  private openSessionIds: ReadonlySet<string> = new Set()
  private status: DaemonConnectionStatus
  private readonly customResolveBinary?: () => string | undefined
  private readonly resolveBinary: () => string | undefined
  private readonly appVersion: string
  private readonly isPackaged: boolean
  private readonly engineStorageDir?: string
  private readonly bundledEngineVersion?: string
  private readonly resourcesPath?: string
  private readonly windowsStore: boolean
  private readonly autoUpdateEngine: boolean
  private readonly initialEngineUpdateDelayMs: number
  private readonly periodicEngineUpdateIntervalMs: number
  private readonly readAutoUpdateEnginePreference?: () => boolean
  private readonly ensureManagedBinaryImpl: typeof ensureManagedBinary
  private readonly checkAndUpdateManagedBinaryImpl: typeof checkAndUpdateManagedBinary
  private readonly spawnSharedBridgeImpl: typeof spawnSharedApiBridge
  private readonly validateRustBinaryImpl: typeof isValidRustEngineBinary
  private readonly hasCustomValidateRustBinary: boolean
  private readonly seedBundledBinaryImpl: typeof seedBundledBinaryToSharedStore
  private readonly hasCustomSocketPath: boolean
  private connectedToSharedDaemon = false
  private lastSharedSocketPath?: string
  private activeBinarySource?: DesktopBinarySource
  private managedEngineVersion?: string
  private engineUpdateStatus?: DaemonEngineUpdateStatus
  private preferManagedBinary = false
  private engineInstallPromise: Promise<{ binaryPath: string; version: string; updated: boolean }> | null = null
  private engineUpdatePromise: Promise<DesktopEngineUpdateResult> | null = null
  private pendingEngineUpgradeVersion?: string
  private pendingEngineUpgradeBinaryPath?: string
  private pendingUpgradeRetryTimer: ReturnType<typeof setInterval> | null = null
  private initialEngineUpdateTimer: ReturnType<typeof setTimeout> | null = null
  private periodicEngineUpdateTimer: ReturnType<typeof setInterval> | null = null

  private readonly todoRefreshSeqBySession = new Map<string, number>()
  private readonly todosCacheBySession = new Map<string, SessionTodoItem[]>()

  constructor(
    customSocketPathOrOptions?: string | RayuDaemonClientOptions,
    options?: Omit<RayuDaemonClientOptions, "socketPath">
  ) {
    super()
    const mergedOptions: RayuDaemonClientOptions =
      typeof customSocketPathOrOptions === "object" && customSocketPathOrOptions !== null
        ? { ...customSocketPathOrOptions, ...options }
        : {
            ...(customSocketPathOrOptions ? { socketPath: customSocketPathOrOptions } : {}),
            ...options,
          }
    const customSocketPath = mergedOptions.socketPath
    this.customResolveBinary = mergedOptions.resolveBinary
    this.isPackaged = mergedOptions.isPackaged ?? false
    this.bundledEngineVersion = mergedOptions.bundledEngineVersion
    this.resourcesPath = mergedOptions.resourcesPath
    const isTestEnv =
      Boolean(process.env.VITEST) || process.env.NODE_ENV === "test"
    this.autoUpdateEngine =
      mergedOptions.autoUpdateEngine ??
      (!mergedOptions.resolveBinary && !isTestEnv)
    this.windowsStore = mergedOptions.windowsStore ?? false
    this.engineStorageDir = this.windowsStore
      ? undefined
      : (mergedOptions.engineStorageDir ??
        (this.autoUpdateEngine ? getDesktopManagedEngineDir() : undefined))
    this.initialEngineUpdateDelayMs =
      mergedOptions.initialEngineUpdateDelayMs ?? 1_500
    this.periodicEngineUpdateIntervalMs =
      mergedOptions.periodicEngineUpdateIntervalMs ?? 60 * 60 * 1000
    this.readAutoUpdateEnginePreference =
      mergedOptions.readAutoUpdateEnginePreference
    this.ensureManagedBinaryImpl =
      mergedOptions.ensureManagedBinaryImpl ?? ensureManagedBinary
    this.checkAndUpdateManagedBinaryImpl =
      mergedOptions.checkAndUpdateManagedBinaryImpl ?? checkAndUpdateManagedBinary
    this.spawnSharedBridgeImpl =
      mergedOptions.spawnSharedBridgeImpl ?? spawnSharedApiBridge
    this.validateRustBinaryImpl =
      mergedOptions.validateRustBinaryImpl ?? isValidRustEngineBinary
    this.hasCustomValidateRustBinary = Boolean(mergedOptions.validateRustBinaryImpl)
    this.seedBundledBinaryImpl =
      mergedOptions.seedBundledBinaryImpl ?? seedBundledBinaryToSharedStore
    this.hasCustomSocketPath = Boolean(customSocketPath)

    const existingManaged = this.engineStorageDir
      ? readManagedBinaryInfo(this.engineStorageDir)
      : null
    this.managedEngineVersion = existingManaged?.version

    this.resolveBinary = () => this.resolveBinaryWithSource()?.path
    this.appVersion =
      mergedOptions.appVersion ??
      process.env.npm_package_version ??
      "dev"
    this.socketPath = customSocketPath ?? sharedApiSocketPath()
    this.status = {
      connected: false,
      reconnecting: false,
      socketPath: this.socketPath,
      version: "offline",
      latencyMs: 0,
      mode: "demo",
      lastError: null,
      ...(this.managedEngineVersion
        ? { managedEngineVersion: this.managedEngineVersion }
        : {}),
    }
    this.pool = new SessionSocketPool<RayucodeClient>({
      maxIdleClients: this.MAX_SESSION_CLIENTS,
      dialClient: async () => {
        const fresh = await this.connectRawSocket(this.socketPath)
        this.hasConnectedOnce = true
        this.bindPrimaryCloseFallback(fresh)
        return fresh
      },
      onFrame: (frame: HarnessFrameLike, sessionId: string, client: RayucodeClient) => {
        const resolvedSid =
          (typeof frame.session_id === "string" && frame.session_id.trim()) ||
          sessionId
        if (resolvedSid && this.turnRecovery.takes(resolvedSid, frame, client)) return
        this.emit("harness-event", frame as ServerFrame)
        if (resolvedSid) this.followPermissions(resolvedSid, frame)
        if (
          resolvedSid &&
          frame.ev === "permission_mode_changed" &&
          typeof frame.mode === "string"
        ) {
          const mapped = fromWirePermissionMode(frame.mode)
          if (mapped) {
            this.syncedPermissionModeBySession.set(resolvedSid, mapped)
            // Another client may have changed the session's mode. Adopt it so a
            // later re-attach does not revert their choice.
            this.desiredPermissionModeBySession.set(resolvedSid, mapped)
          }
        }
        if (resolvedSid && frame.ev === "todo_state") {
          // Bump refresh sequence so any older in-flight get_todo_state pull
          // cannot overwrite this fresher daemon-pushed snapshot.
          this.todoRefreshSeqBySession.set(
            resolvedSid,
            (this.todoRefreshSeqBySession.get(resolvedSid) ?? 0) + 1
          )
          const rawState =
            frame.state && typeof frame.state === "object"
              ? (frame.state as Record<string, unknown>).todos
              : frame.todos
          if (Array.isArray(rawState)) {
            this.todosCacheBySession.set(
              resolvedSid,
              normalizeTodoItems(rawState)
            )
          }
        }
        if (
          resolvedSid &&
          isTodoToolEvent(frame as unknown as Record<string, unknown>)
        ) {
          void this.refreshAndEmitTodos(resolvedSid, client)
        }
        if (
          (frame.ev === "turn_done" ||
            frame.ev === "turn_stopped" ||
            frame.ev === "turn_aborted") &&
          sessionId
        ) {
          const cachedInfo = this.sessionInfoCache.get(sessionId)
          if (
            cachedInfo &&
            (cachedInfo.status === "running" ||
              cachedInfo.status === "processing")
          ) {
            this.sessionInfoCache.set(sessionId, {
              ...cachedInfo,
              status: "idle",
            })
          }
        }
        if (frame.ev === "session_status" && resolvedSid) {
          const rawStatus =
            typeof (frame as { status?: unknown }).status === "string"
              ? (frame as { status: string }).status
              : null
          const cachedInfo = this.sessionInfoCache.get(resolvedSid)
          if (cachedInfo && rawStatus) {
            this.sessionInfoCache.set(resolvedSid, {
              ...cachedInfo,
              status: rawStatus,
            })
          }
          if (rawStatus?.trim().toLowerCase() === "idle") {
            this.applyPendingEngineUpgradeIfIdle()
          }
        }
        const isTerminalFrame =
          frame.ev === "turn_done" ||
          frame.ev === "turn_stopped" ||
          frame.ev === "turn_aborted" ||
          (frame.ev === "error" &&
            (frame as { reply_to?: unknown }).reply_to === undefined)
        if (isTerminalFrame && sessionId) {
          if (
            (frame.ev === "turn_done" || frame.ev === "turn_stopped") &&
            this.pendingToolSync.has(sessionId)
          ) {
            this.pendingToolSync.delete(sessionId)
            void this.syncSessionTools(client, sessionId)
          }
          const queuedMode =
            frame.ev === "turn_done" || frame.ev === "turn_stopped"
              ? this.pendingPermissionSync.get(sessionId)
              : undefined
          if (queuedMode) {
            this.pendingPermissionSync.delete(sessionId)
            void this.sendPermissionModeToClient(client, sessionId, queuedMode)
          }
          this.applyPendingEngineUpgradeIfIdle()
        }
      },
      onClientEvicted: (sessionId: string) => {
        this.closePermissions(sessionId)
        this.knownSessionIds.delete(sessionId)
        this.configuredToolSessions.delete(sessionId)
        this.syncedPermissionModeBySession.delete(sessionId)
      },
      onSessionClosed: (sessionId: string, client: RayucodeClient) => {
        this.closePermissions(sessionId)
        this.knownSessionIds.delete(sessionId)
        this.configuredToolSessions.delete(sessionId)
        this.syncedPermissionModeBySession.delete(sessionId)
        if (this.client === client) {
          this.handlePrimaryClientDisconnected(client)
        }
        this.turnRecovery.closed(sessionId)
        this.applyPendingEngineUpgradeIfIdle()
      },
      disconnectMessage: CONNECTION_LOST,
    })
  }

  configureDesktopRuntime(deps: DesktopToolDeps): void {
    this.desktopRuntime = deps
  }

  setWorkingDir(workingDir: string, sessionId?: string): void {
    this.activeWorkingDir = workingDir
    if (sessionId) {
      this.sessionWorkingDirs.set(sessionId, workingDir)
    }
  }

  getWorkingDirForSession(sessionId?: string, fallback?: string): string {
    if (sessionId) {
      const mapped = this.sessionWorkingDirs.get(sessionId)
      if (mapped) return mapped
    }
    return fallback ?? this.activeWorkingDir ?? process.cwd()
  }

  /**
   * Chats on screen or in a tab keep their connection, in every window and however
   * many others are opened. The pool itself only knows the chat opened last.
   */
  setOpenSessions(sessionIds: ReadonlySet<string>): void {
    const before = this.openSessionIds
    this.openSessionIds = new Set(sessionIds)
    for (const id of before) if (!sessionIds.has(id)) this.unpinSession(id)
    for (const id of sessionIds) this.pinIfOpen(id)
  }

  private pinIfOpen(sessionId: string): void {
    const client = this.openSessionIds.has(sessionId) ? this.pool.get(sessionId) : undefined
    if (client) this.pool.pinClient(client)
  }

  private unpinSession(sessionId: string): void {
    const client = this.pool.get(sessionId)
    // The connection that launched the engine is pinned for good.
    if (client && client !== this.launchedClient) this.pool.unpinClient(client)
  }

  private getDesktopToolDeps(): DesktopToolDeps {
    return (
      this.desktopRuntime ?? {
        getWorkspaceDir: () => this.activeWorkingDir ?? process.cwd(),
        getWorkspaceDirForSession: (sessionId?: string) =>
          this.getWorkingDirForSession(sessionId),
      }
    )
  }

  getStatus(): DaemonConnectionStatus {
    const reconnect = this.reconnectLoop.progress
    return {
      ...this.status,
      ...(this.status.capabilities
        ? { capabilities: [...this.status.capabilities] }
        : {}),
      ...(this.activeBinarySource ? { engineSource: this.activeBinarySource } : {}),
      ...(this.managedEngineVersion
        ? { managedEngineVersion: this.managedEngineVersion }
        : {}),
      ...(this.engineUpdateStatus
        ? { engineUpdate: { ...this.engineUpdateStatus } }
        : {}),
      ...(reconnect ? { reconnect, reconnecting: !reconnect.exhausted } : {}),
      ...(this.windowsBlock.current ? { blockedBy: this.windowsBlock.current } : {}),
    }
  }

  getManagedEngineVersion(): string | undefined {
    if (this.managedEngineVersion) return this.managedEngineVersion
    if (!this.engineStorageDir) return undefined
    const info = readManagedBinaryInfo(this.engineStorageDir)
    if (info?.version) {
      this.managedEngineVersion = info.version
      return info.version
    }
    return undefined
  }

  private resolveBinaryWithSource(): ResolvedDesktopBinary | undefined {
    if (this.windowsStore && !process.env.RAYU_BINARY?.trim()) {
      const inPackage = this.resolveBundledBinaryFallback()
      if (inPackage) return inPackage
    }
    if (this.customResolveBinary) {
      if (this.preferManagedBinary && this.engineStorageDir) {
        const managed = readManagedBinaryInfo(this.engineStorageDir)
        if (managed) {
          return {
            path: managed.binaryPath,
            source: "managed",
            version: managed.version,
          }
        }
      }
      const p = this.customResolveBinary()
      return p ? { path: p, source: "local" } : undefined
    }
    return resolveLocalRayuBinaryWithMeta({
      engineStorageDir: this.engineStorageDir,
      isPackaged: this.isPackaged,
      resourcesPath: this.resourcesPath,
      bundledEngineVersion: this.bundledEngineVersion,
      preferManaged: this.preferManagedBinary,
    })
  }

  private resolveBundledBinaryFallback(): ResolvedDesktopBinary | undefined {
    return resolveBundledRayuBinaryWithMeta({
      resourcesPath: this.resourcesPath,
      bundledEngineVersion: this.bundledEngineVersion,
    })
  }

  private canAutoDownloadEngine(): boolean {
    return (
      this.autoUpdateEngine &&
      Boolean(this.engineStorageDir) &&
      !process.env.RAYU_BINARY?.trim()
    )
  }

  private isBackgroundEngineAutoUpdateEnabled(): boolean {
    if (!this.canAutoDownloadEngine()) return false
    if (
      process.env.RAYU_NO_AUTO_UPDATE === "1" ||
      process.env.RAYU_NO_AUTO_UPDATE === "true"
    ) {
      return false
    }
    if (this.readAutoUpdateEnginePreference) {
      return this.readAutoUpdateEnginePreference()
    }
    return true
  }

  private emitEngineUpdateStatus(update: DaemonEngineUpdateStatus): void {
    this.engineUpdateStatus = update
    this.emit("status", this.getStatus())
  }

  private mapInstallProgress(event: InstallProgressEvent): DaemonEngineUpdateStatus {
    const state: DaemonEngineUpdateStatus["state"] =
      event.phase === "ready" ? "restarting" : event.phase
    return {
      state,
      currentVersion: this.managedEngineVersion ?? extractEngineSemver(this.status.version),
      latestVersion: event.version,
      percent: event.percent,
      downloadedBytes: event.downloadedBytes,
      totalBytes: event.totalBytes,
      message: event.message,
      ...(event.phase === "error"
        ? { error: event.message, checkedAt: Date.now() }
        : {}),
    }
  }

  private async ensureManagedEngineBinaryLocked(options?: {
    force?: boolean
  }): Promise<{ binaryPath: string; version: string; updated: boolean }> {
    if (!this.engineStorageDir) {
      throw new Error("Desktop managed engine storage directory is unavailable.")
    }
    if (this.engineInstallPromise) {
      return this.engineInstallPromise
    }

    const storageDir = this.engineStorageDir
    const task = (async () => {
      try {
        const res = await this.ensureManagedBinaryImpl({
          storageDir,
          extensionVersion: this.appVersion,
          force: Boolean(options?.force),
          userAgent: "rayucode-desktop",
          onProgress: (event) => {
            this.emitEngineUpdateStatus(this.mapInstallProgress(event))
          },
        })
        this.preferManagedBinary = true
        this.managedEngineVersion = res.version
        this.activeBinarySource = "managed"
        return {
          binaryPath: res.binaryPath,
          version: res.version,
          updated: res.updated,
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.emitEngineUpdateStatus({
          state: "error",
          currentVersion:
            this.managedEngineVersion ?? extractEngineSemver(this.status.version),
          message: msg,
          error: msg,
          checkedAt: Date.now(),
        })
        throw err
      }
    })()

    this.engineInstallPromise = task
    try {
      return await task
    } finally {
      if (this.engineInstallPromise === task) {
        this.engineInstallPromise = null
      }
    }
  }

  private async stopExternalDesktopInstanceBridgeAndDaemonBestEffort(
    binaryPath: string | undefined,
    instanceHome: string
  ): Promise<void> {
    const runtimeDir = path.join(instanceHome, "run")
    const apiSocket = path.join(runtimeDir, "rayu-api.sock")
    const daemonSocket = path.join(runtimeDir, "rayu.sock")
    const registryHomes = [getRayuConfigDir(), instanceHome]

    // 1. Stop any previously adopted desktop-instance api-bridge first (across
    //    Linux, macOS, and Windows) so `RayucodeClient.launch()` never silently
    //    re-adopts the old binary over a still-open socket/named pipe.
    const bridgePids = findBridgePidsForSocket(apiSocket)
    await terminatePidsBestEffort(bridgePids, { graceMs: 1_500, hardMs: 1_000 })

    // 2. Ask the desktop-instance daemon to stop with `--force` (`rayu server
    //    stop` without `--force` is a deliberate safety no-op).
    if (binaryPath) {
      await new Promise<void>((resolve) => {
        try {
          execFile(
            binaryPath,
            ["--no-update", "server", "stop", "--force"],
            {
              timeout: 4_000,
              windowsHide: true,
              env: {
                ...process.env,
                RAYU_RUNTIME_DIR: runtimeDir,
                RAYU_SOCKET: daemonSocket,
                RAYU_NO_AUTO_UPDATE: "1",
              },
            },
            () => resolve()
          )
        } catch {
          resolve()
        }
      })
    }

    // 3. Fallback: if the daemon PID is still alive in `servers.json` (e.g.
    //    `binaryPath` failed to execute or `RAYU_HOME` differed), terminate it
    //    directly and wait for both sockets/pipes to finish closing.
    const daemonPids = readDaemonPidsFromRegistries(registryHomes, daemonSocket)
    if (daemonPids.length > 0) {
      await terminatePidsBestEffort(daemonPids, { graceMs: 1_500, hardMs: 1_000 })
    }

    const [apiClosed] = await Promise.all([
      waitForEndpointClosed(apiSocket, 2_000),
      waitForEndpointClosed(daemonSocket, 2_000),
    ])
    if (apiClosed) {
      removeStaleWindowsBridgeLockIfClosed(apiSocket)
    }
  }

  private getStaleRestartedEngineError(
    nextStatus: DaemonConnectionStatus,
    expectedVersion: string
  ): string | null {
    const restartedSemver = extractEngineSemver(nextStatus.version)
    if (
      restartedSemver &&
      isValidReleaseTag(expectedVersion) &&
      compareReleaseVersions(restartedSemver, expectedVersion) < 0
    ) {
      return `Downloaded Rust engine ${expectedVersion}, but the daemon stayed on ${restartedSemver}. Close RayuCode completely and reopen it to finish switching engines.`
    }
    return null
  }

  private stopPendingUpgradeRetryTimer(): void {
    if (this.pendingUpgradeRetryTimer !== null) {
      clearInterval(this.pendingUpgradeRetryTimer)
      this.pendingUpgradeRetryTimer = null
    }
  }

  private startPendingUpgradeRetryTimer(): void {
    if (this.shuttingDown || this.pendingUpgradeRetryTimer !== null) return
    this.pendingUpgradeRetryTimer = setInterval(() => {
      if (this.shuttingDown || !this.pendingEngineUpgradeVersion) {
        this.stopPendingUpgradeRetryTimer()
        return
      }
      this.applyPendingEngineUpgradeIfIdle()
    }, 15_000)
    this.pendingUpgradeRetryTimer.unref?.()
  }

  private async waitForSharedBridgeReconnect(
    targetSocket: string,
    expectedVersion?: string,
    timeoutMs = 12_000
  ): Promise<RayucodeClient> {
    const { client, latencyMs } = await waitForUpgradedBridge(
      () => this.connectRawSocket(targetSocket),
      () => this.shuttingDown,
      expectedVersion,
      timeoutMs
    )
    this.attachClient(client, latencyMs, targetSocket)
    return client
  }

  /**
   * Engines without rayucode-v2#107 refuse every upgrade while an app has tools
   * registered, which Desktop has for each open chat. Take them back for that
   * moment. After the upgrade every chat gets them again when it is opened.
   */
  private async requestSharedEngineUpgrade(client: RayucodeClient, candidatePath: string) {
    const ask = () => requestIdleRuntimeUpgrade(client, candidatePath, this.engineStorageDir)
    const answer = await ask()
    if (answer.status !== "busy" || !/SDK tool restrictions/i.test(answer.message)) return answer

    const owners = [...this.configuredToolSessions].flatMap((sessionId) => {
      const owner = this.pool.get(sessionId)
      return owner ? [{ sessionId, owner }] : []
    })
    await Promise.allSettled(
      owners.map(({ sessionId, owner }) => {
        this.configuredToolSessions.delete(sessionId)
        return owner.configureTools(sessionId, {})
      })
    )
    const retried = await ask()
    if (retried.status !== "upgrading") {
      await Promise.all(owners.map(({ sessionId, owner }) => this.syncSessionTools(owner, sessionId)))
    }
    return retried
  }

  private async restartForEngineUpgrade(
    newBinaryPath?: string,
    expectedVersion?: string
  ): Promise<{
    status: DaemonConnectionStatus
    deferred: boolean
    error?: string
  }> {
    if (this.shuttingDown) {
      return { status: this.getStatus(), deferred: false }
    }
    if (this.launching) {
      await this.launching.catch(() => {})
      if (this.shuttingDown) {
        return { status: this.getStatus(), deferred: false }
      }
    }

    const activeClient = this.client
    const wasSharedSocket =
      this.connectedToSharedDaemon ||
      Boolean(
        this.lastSharedSocketPath &&
          isSameSocketPath(this.socketPath, this.lastSharedSocketPath)
      )
    if (wasSharedSocket && !activeClient) {
      this.stopPendingUpgradeRetryTimer()
      this.pendingEngineUpgradeVersion = undefined
      this.pendingEngineUpgradeBinaryPath = undefined
      this.recoverySessionId = this.attachedSessionId ?? this.recoverySessionId
      this.reconnectLoop.reset()
      this.preferManagedBinary = true
      try {
        await this.waitForSharedBridgeReconnect(
          this.socketPath,
          expectedVersion,
          12_000
        )
        return { status: this.getStatus(), deferred: false }
      } catch {
        const nextStatus = await this.launchAndConnect(
          this.activeWorkingDir ?? undefined
        )
        return { status: nextStatus, deferred: false }
      }
    }
    if (this.connectedToSharedDaemon && activeClient) {
      if (!supportsIdleRuntimeUpgrade(activeClient)) {
        return {
          status: this.getStatus(),
          deferred: false,
          error: "The connected shared engine does not support idle upgrades.",
        }
      }
      const candidatePath =
        newBinaryPath ?? this.resolveBinaryWithSource()?.path
      if (!candidatePath) {
        return {
          status: this.getStatus(),
          deferred: false,
          error: "Upgraded Rust engine binary path is unavailable.",
        }
      }
      const upgradeRes = await this.requestSharedEngineUpgrade(activeClient, candidatePath)
      if (upgradeRes.status === "busy") {
        // NEVER force-kill the shared daemon while VS Code, CLI, or Desktop has an active turn.
        this.pendingEngineUpgradeVersion =
          expectedVersion ?? this.managedEngineVersion
        this.pendingEngineUpgradeBinaryPath = candidatePath
        this.startPendingUpgradeRetryTimer()
        const msg =
          upgradeRes.message ||
          `Rust engine ${expectedVersion ?? "update"} downloaded; waiting for active sessions to finish.`
        this.emitEngineUpdateStatus({
          state: "pending_restart",
          currentVersion: expectedVersion ?? this.managedEngineVersion,
          latestVersion: expectedVersion ?? this.managedEngineVersion,
          percent: 100,
          message: msg,
          checkedAt: Date.now(),
        })
        return { status: this.getStatus(), deferred: true }
      }

      if (upgradeRes.status === "unchanged") {
        this.stopPendingUpgradeRetryTimer()
        this.pendingEngineUpgradeVersion = undefined
        this.pendingEngineUpgradeBinaryPath = undefined
        return { status: this.getStatus(), deferred: false }
      }

      if (upgradeRes.status !== "upgrading") {
        const errMsg =
          upgradeRes.message ||
          `Shared engine upgrade rejected (${upgradeRes.status}).`
        return { status: this.getStatus(), deferred: false, error: errMsg }
      }

      // Daemon + bridge accepted atomic idle self-upgrade. Close only our local
      // sockets and reconnect cleanly once the upgraded bridge binds.
      this.stopPendingUpgradeRetryTimer()
      this.pendingEngineUpgradeVersion = undefined
      this.pendingEngineUpgradeBinaryPath = undefined
      this.recoverySessionId = this.attachedSessionId ?? this.recoverySessionId
      this.reconnectLoop.reset()

      const previousClient = this.client
      this.client = null
      this.attachedSessionId = null
      this.configuredToolSessions.clear()
      this.pool.closeAll()
      if (previousClient) {
        await previousClient.close().catch(() => {})
      }

      this.preferManagedBinary = true
      try {
        await this.waitForSharedBridgeReconnect(
          this.socketPath,
          upgradeRes.version ?? expectedVersion,
          12_000
        )
        return { status: this.getStatus(), deferred: false }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        this.startReconnect()
        return {
          status: this.updateStatus({
            connected: false,
            reconnecting: false,
            socketPath: this.socketPath,
            version: "offline",
            latencyMs: 0,
            mode: "demo",
            lastError: errMsg,
          }),
          deferred: false,
          error: errMsg,
        }
      }
    }

    const instanceHome = getDesktopInstanceHome()
    const instanceSocket = path.join(instanceHome, "run", "rayu-api.sock")
    this.recoverySessionId = this.attachedSessionId ?? this.recoverySessionId
    this.reconnectLoop.reset()

    const previousClient = this.client
    const previousLauncher = this.ownsLaunchedDaemon ? this.launchedClient : null
    const wasOnDesktopInstance = isSameSocketPath(this.socketPath, instanceSocket)

    this.client = null
    this.launchedClient = null
    this.ownsLaunchedDaemon = false
    this.attachedSessionId = null
    this.configuredToolSessions.clear()
    this.pool.closeAll()

    if (previousClient && previousClient !== previousLauncher) {
      await previousClient.close().catch(() => {})
    }
    if (previousLauncher) {
      await previousLauncher.close().catch(() => {})
    }
    // Stop legacy desktop-instance bridge/daemon ONLY when upgrading an isolated
    // desktop-instance (never touch the shared engine socket).
    if (wasOnDesktopInstance || Boolean(previousLauncher)) {
      await this.stopExternalDesktopInstanceBridgeAndDaemonBestEffort(
        newBinaryPath ?? this.resolveBinaryWithSource()?.path,
        instanceHome
      )
    }

    this.preferManagedBinary = true
    const nextStatus = await this.launchAndConnect(
      this.activeWorkingDir ?? undefined
    )
    return { status: nextStatus, deferred: false }
  }

  private applyPendingEngineUpgradeIfIdle(): void {
    if (
      this.shuttingDown ||
      !this.pendingEngineUpgradeVersion ||
      this.engineUpdatePromise ||
      this.pool.getActiveTurnSessionIds().length > 0
    ) {
      return
    }
    const version = this.pendingEngineUpgradeVersion
    const binaryPath = this.pendingEngineUpgradeBinaryPath
    this.pendingEngineUpgradeVersion = undefined
    this.pendingEngineUpgradeBinaryPath = undefined
    this.stopPendingUpgradeRetryTimer()
    this.emitEngineUpdateStatus({
      state: "restarting",
      currentVersion: version,
      latestVersion: version,
      percent: 100,
      message: `Applying Rust engine ${version}...`,
    })
    void this.restartForEngineUpgrade(binaryPath, version)
      .then(({ status: nextStatus, deferred, error: upgradeError }) => {
        if (deferred) {
          return
        }
        const staleErr = nextStatus.connected
          ? this.getStaleRestartedEngineError(nextStatus, version)
          : null
        if (nextStatus.connected && !staleErr && !upgradeError) {
          this.emitEngineUpdateStatus({
            state: "updated",
            currentVersion: version,
            latestVersion: version,
            percent: 100,
            message: `Rust engine updated to ${version}`,
            checkedAt: Date.now(),
          })
        } else {
          const errMsg =
            upgradeError ??
            staleErr ??
            nextStatus.lastError ??
            `Installed Rust engine ${version}, but failed to restart daemon.`
          this.emitEngineUpdateStatus({
            state: "error",
            currentVersion:
              extractEngineSemver(nextStatus.version) ?? version,
            latestVersion: version,
            message: errMsg,
            error: errMsg,
            checkedAt: Date.now(),
          })
        }
      })
      .catch((err) => {
        const errMsg = err instanceof Error ? err.message : String(err)
        this.emitEngineUpdateStatus({
          state: "error",
          currentVersion: version,
          latestVersion: version,
          message: errMsg,
          error: errMsg,
          checkedAt: Date.now(),
        })
      })
  }

  startEngineAutoUpdater(): void {
    if (this.shuttingDown || !this.isBackgroundEngineAutoUpdateEnabled()) {
      return
    }
    if (this.initialEngineUpdateTimer === null) {
      this.initialEngineUpdateTimer = setTimeout(() => {
        this.initialEngineUpdateTimer = null
        if (!this.shuttingDown && this.isBackgroundEngineAutoUpdateEnabled()) {
          void this.checkAndUpdateEngine({ force: false, background: true })
        }
      }, this.initialEngineUpdateDelayMs)
      this.initialEngineUpdateTimer.unref?.()
    }
    if (this.periodicEngineUpdateTimer === null) {
      this.periodicEngineUpdateTimer = setInterval(() => {
        if (!this.shuttingDown && this.isBackgroundEngineAutoUpdateEnabled()) {
          void this.checkAndUpdateEngine({ force: false, background: true })
        }
      }, this.periodicEngineUpdateIntervalMs)
      this.periodicEngineUpdateTimer.unref?.()
    }
  }

  stopEngineAutoUpdater(): void {
    if (this.initialEngineUpdateTimer !== null) {
      clearTimeout(this.initialEngineUpdateTimer)
      this.initialEngineUpdateTimer = null
    }
    if (this.periodicEngineUpdateTimer !== null) {
      clearInterval(this.periodicEngineUpdateTimer)
      this.periodicEngineUpdateTimer = null
    }
  }

  setAutoUpdateEngineEnabled(enabled: boolean): void {
    if (enabled) {
      this.startEngineAutoUpdater()
    } else {
      this.stopEngineAutoUpdater()
    }
  }

  async checkAndUpdateEngine(options?: {
    force?: boolean
    background?: boolean
  }): Promise<DesktopEngineUpdateResult> {
    if (this.engineUpdatePromise) {
      return this.engineUpdatePromise
    }
    const force = Boolean(options?.force)
    const background = Boolean(options?.background)

    const task = (async (): Promise<DesktopEngineUpdateResult> => {
      try {
        if (this.shuttingDown) {
          const msg = "RayuCode is shutting down."
          return {
            checked: false,
            updated: false,
            restarted: false,
            deferred: false,
            message: msg,
            status: this.getStatus(),
          }
        }
        if (process.env.RAYU_BINARY?.trim()) {
          const msg = "Engine auto-update skipped because RAYU_BINARY is overridden."
          return {
            checked: false,
            updated: false,
            restarted: false,
            deferred: false,
            currentVersion: extractEngineSemver(this.status.version),
            message: msg,
            status: this.getStatus(),
          }
        }
        if (this.windowsStore) {
          return {
            checked: false,
            updated: false,
            restarted: false,
            deferred: false,
            currentVersion: extractEngineSemver(this.status.version),
            message: "The Microsoft Store updates RayuCode and its engine.",
            status: this.getStatus(),
          }
        }
        if (!this.engineStorageDir) {
          const msg = "Desktop managed engine storage is unavailable."
          return {
            checked: false,
            updated: false,
            restarted: false,
            deferred: false,
            error: msg,
            message: msg,
            status: this.getStatus(),
          }
        }

        // Wait for any in-flight startup probe/launch/download to finish before a
        // background check so startup and auto-update never race or double-restart.
        if (background) {
          if (this.engineInstallPromise) {
            await this.engineInstallPromise.catch(() => {})
          }
          if (this.launching) {
            await this.launching.catch(() => {})
          } else if (this.checking) {
            await this.checking.catch(() => {})
          } else if (this.connecting) {
            await this.connecting.catch(() => {})
          }
          if (this.shuttingDown) {
            return {
              checked: false,
              updated: false,
              restarted: false,
              deferred: false,
              message: "RayuCode is shutting down.",
              status: this.getStatus(),
            }
          }
        }

        const resolved = this.resolveBinaryWithSource()
        if (background && resolved?.source === "dev") {
          const msg = "Using local developer rayu build; skipping background engine update."
          return {
            checked: false,
            updated: false,
            restarted: false,
            deferred: false,
            currentVersion: extractEngineSemver(this.status.version),
            message: msg,
            status: this.getStatus(),
          }
        }

        const existingManaged = readManagedBinaryInfo(this.engineStorageDir)
        const initialRunningSemver = this.status.connected
          ? extractEngineSemver(this.status.version)
          : undefined
        // When the user explicitly clicks "Check & update engine" while offline
        // and no managed binary exists yet, omit the bundled version hint so a
        // fresh verified copy of the latest engine is downloaded to repair startup.
        const omitHintForOfflineRepair =
          force && !this.status.connected && !existingManaged
        const installedVersionHint =
          existingManaged || omitHintForOfflineRepair
            ? undefined
            : initialRunningSemver ??
              resolved?.version ??
              (this.bundledEngineVersion &&
              isValidReleaseTag(this.bundledEngineVersion)
                ? this.bundledEngineVersion.trim()
                : undefined) ??
              (resolved?.path ? await probeBinarySemver(resolved.path) : undefined)

        if (force) {
          this.emitEngineUpdateStatus({
            state: "checking",
            currentVersion:
              initialRunningSemver ?? existingManaged?.version ?? installedVersionHint,
            message: "Checking for latest Rust engine release...",
          })
        }

        let emittedTransferProgress = false
        const res = await this.checkAndUpdateManagedBinaryImpl({
          storageDir: this.engineStorageDir,
          extensionVersion: this.appVersion,
          installedVersionHint,
          force,
          checkIntervalMs: this.periodicEngineUpdateIntervalMs,
          userAgent: "rayucode-desktop",
          onProgress: (event) => {
            const isActiveTransfer =
              event.phase === "downloading" ||
              event.phase === "verifying" ||
              event.phase === "extracting" ||
              event.phase === "installing" ||
              event.phase === "ready"
            if (isActiveTransfer) {
              emittedTransferProgress = true
            }
            if (
              force ||
              isActiveTransfer ||
              (event.phase === "error" && emittedTransferProgress)
            ) {
              this.emitEngineUpdateStatus(this.mapInstallProgress(event))
            }
          },
        })

        // Re-read live connection version AFTER the async check so concurrent
        // startup launches cannot trigger a redundant restart.
        const liveRunningSemver = this.status.connected
          ? extractEngineSemver(this.status.version)
          : undefined

        if (res.error) {
          const msg = res.error
          if (force) {
            this.emitEngineUpdateStatus({
              state: "error",
              currentVersion:
                liveRunningSemver ?? res.currentVersion ?? existingManaged?.version,
              latestVersion: res.latestVersion,
              message: msg,
              error: msg,
              checkedAt: Date.now(),
            })
          }
          return {
            checked: res.checked,
            updated: false,
            restarted: false,
            deferred: false,
            currentVersion:
              liveRunningSemver ?? res.currentVersion ?? existingManaged?.version,
            latestVersion: res.latestVersion,
            error: msg,
            message: msg,
            status: this.getStatus(),
          }
        }

        const targetVersion = res.currentVersion ?? res.latestVersion
        const cachedManagedIsNewerThanRunning =
          Boolean(res.binaryPath && res.currentVersion) &&
          (!this.status.connected ||
            (liveRunningSemver !== undefined &&
              compareReleaseVersions(res.currentVersion!, liveRunningSemver) > 0))
        const shouldSwitchToManaged =
          Boolean(res.binaryPath) &&
          (res.updated || cachedManagedIsNewerThanRunning)

        if (res.binaryPath && res.currentVersion) {
          this.managedEngineVersion = res.currentVersion
        }

        if (shouldSwitchToManaged && res.binaryPath && res.currentVersion) {
          this.preferManagedBinary = true
          this.activeBinarySource = "managed"
          if (this.pool.getActiveTurnSessionIds().length > 0) {
            this.pendingEngineUpgradeVersion = res.currentVersion
            this.pendingEngineUpgradeBinaryPath = res.binaryPath
            const msg = `Rust engine ${res.currentVersion} downloaded; will apply when active turn finishes.`
            this.emitEngineUpdateStatus({
              state: "pending_restart",
              currentVersion: res.currentVersion,
              latestVersion: res.latestVersion ?? res.currentVersion,
              percent: 100,
              message: msg,
              checkedAt: Date.now(),
            })
            return {
              checked: res.checked,
              updated: res.updated,
              restarted: false,
              deferred: true,
              currentVersion: res.currentVersion,
              latestVersion: res.latestVersion ?? res.currentVersion,
              message: msg,
              status: this.getStatus(),
            }
          }

          this.emitEngineUpdateStatus({
            state: "restarting",
            currentVersion: res.currentVersion,
            latestVersion: res.latestVersion ?? res.currentVersion,
            percent: 100,
            message: `Switching to Rust engine ${res.currentVersion}...`,
          })
          const {
            status: nextStatus,
            deferred: upgradeDeferred,
            error: upgradeError,
          } = await this.restartForEngineUpgrade(
            res.binaryPath,
            res.currentVersion
          )
          if (upgradeDeferred) {
            return {
              checked: res.checked,
              updated: res.updated,
              restarted: false,
              deferred: true,
              currentVersion: res.currentVersion,
              latestVersion: res.latestVersion ?? res.currentVersion,
              message:
                this.engineUpdateStatus?.message ??
                `Rust engine ${res.currentVersion} downloaded; waiting for active sessions to finish.`,
              status: this.getStatus(),
            }
          }
          const staleErr = nextStatus.connected
            ? this.getStaleRestartedEngineError(nextStatus, res.currentVersion)
            : null
          if (!nextStatus.connected || staleErr || upgradeError) {
            const errMsg =
              upgradeError ??
              staleErr ??
              nextStatus.lastError ??
              `Installed Rust engine ${res.currentVersion}, but failed to start daemon.`
            this.emitEngineUpdateStatus({
              state: "error",
              currentVersion:
                extractEngineSemver(nextStatus.version) ?? res.currentVersion,
              latestVersion: res.latestVersion ?? res.currentVersion,
              message: errMsg,
              error: errMsg,
              checkedAt: Date.now(),
            })
            return {
              checked: res.checked,
              updated: res.updated,
              restarted: false,
              deferred: false,
              currentVersion:
                extractEngineSemver(nextStatus.version) ?? res.currentVersion,
              latestVersion: res.latestVersion ?? res.currentVersion,
              error: errMsg,
              message: errMsg,
              status: this.getStatus(),
            }
          }

          const msg = `Rust engine updated to ${res.currentVersion}.`
          this.emitEngineUpdateStatus({
            state: "updated",
            currentVersion: res.currentVersion,
            latestVersion: res.latestVersion ?? res.currentVersion,
            percent: 100,
            message: msg,
            checkedAt: Date.now(),
          })
          return {
            checked: res.checked,
            updated: true,
            restarted: true,
            deferred: false,
            currentVersion: res.currentVersion,
            latestVersion: res.latestVersion ?? res.currentVersion,
            message: msg,
            status: this.getStatus(),
          }
        }

        // If the user explicitly clicked "Check & update engine" while offline
        // and the local binary already matches latest, still attempt to start it.
        if (force && !this.status.connected) {
          this.emitEngineUpdateStatus({
            state: "restarting",
            currentVersion: targetVersion,
            latestVersion: res.latestVersion ?? targetVersion,
            percent: 100,
            message: targetVersion
              ? `Starting Rust engine ${targetVersion}...`
              : "Starting Rust engine...",
          })
          const started = await this.launchAndConnect(this.activeWorkingDir ?? undefined)
          if (started.connected) {
            const liveVer =
              extractEngineSemver(started.version) ?? targetVersion
            const msg = liveVer
              ? `Rust engine ${liveVer} is up to date and connected.`
              : "Rust engine is connected."
            this.emitEngineUpdateStatus({
              state: "up_to_date",
              currentVersion: liveVer,
              latestVersion: res.latestVersion ?? liveVer,
              percent: 100,
              message: msg,
              checkedAt: Date.now(),
            })
            return {
              checked: res.checked,
              updated: false,
              restarted: true,
              deferred: false,
              currentVersion: liveVer,
              latestVersion: res.latestVersion ?? liveVer,
              message: msg,
              status: this.getStatus(),
            }
          }
          const errMsg =
            started.lastError ?? "Failed to start the local Rust engine."
          this.emitEngineUpdateStatus({
            state: "error",
            currentVersion: targetVersion,
            latestVersion: res.latestVersion ?? targetVersion,
            message: errMsg,
            error: errMsg,
            checkedAt: Date.now(),
          })
          return {
            checked: res.checked,
            updated: false,
            restarted: false,
            deferred: false,
            currentVersion: targetVersion,
            latestVersion: res.latestVersion ?? targetVersion,
            error: errMsg,
            message: errMsg,
            status: this.getStatus(),
          }
        }

        const upToDateMsg = targetVersion
          ? `Rust engine ${targetVersion} is up to date.`
          : "Rust engine is up to date."
        if (force || res.checked) {
          this.emitEngineUpdateStatus({
            state: "up_to_date",
            currentVersion: liveRunningSemver ?? targetVersion,
            latestVersion: res.latestVersion ?? targetVersion,
            percent: 100,
            message: upToDateMsg,
            checkedAt: Date.now(),
          })
        }
        return {
          checked: res.checked,
          updated: false,
          restarted: false,
          deferred: false,
          currentVersion: liveRunningSemver ?? targetVersion,
          latestVersion: res.latestVersion ?? targetVersion,
          message: upToDateMsg,
          status: this.getStatus(),
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (force || this.engineUpdateStatus?.state === "checking" || this.engineUpdateStatus?.state === "restarting") {
          this.emitEngineUpdateStatus({
            state: "error",
            currentVersion:
              this.managedEngineVersion ?? extractEngineSemver(this.status.version),
            message: msg,
            error: msg,
            checkedAt: Date.now(),
          })
        }
        return {
          checked: true,
          updated: false,
          restarted: false,
          deferred: false,
          currentVersion:
            this.managedEngineVersion ?? extractEngineSemver(this.status.version),
          error: msg,
          message: msg,
          status: this.getStatus(),
        }
      }
    })()

    this.engineUpdatePromise = task
    try {
      return await task
    } finally {
      if (this.engineUpdatePromise === task) {
        this.engineUpdatePromise = null
      }
    }
  }

  /**
   * Safe status reader for IPC `rayu:daemon:status`:
   * returns the live/cached status immediately if already connected, in-flight,
   * or already probed, so multiple UI mounts and window-focus refetches never
   * spawn duplicate daemon launches or flash a false Reconnecting banner.
   */
  async getOrProbeStatus(workingDir?: string): Promise<DaemonConnectionStatus> {
    if (this.client) {
      return this.getStatus()
    }
    if (this.launching) {
      return this.launching
    }
    if (this.checking) {
      return this.checking
    }
    if (this.hasProbedOnce) {
      return this.getStatus()
    }
    return this.checkConnection(workingDir)
  }

  private updateStatus(next: DaemonConnectionStatus): DaemonConnectionStatus {
    this.status = next
    this.emit("status", this.getStatus())
    return this.getStatus()
  }

  private bindPrimaryCloseFallback(client: RayucodeClient): void {
    if (this.boundPrimaryCloseClients.has(client)) return
    this.boundPrimaryCloseClients.add(client)
    // Forward sessionless global daemon broadcasts (config_changed,
    // credential_updated, models, runtime_info) once from the active primary
    // control client. SessionSocketPool intentionally drops sessionless frames
    // on per-session sockets so multi-session pools don't emit duplicates.
    client.on("event", (frame: ServerFrame) => {
      if (this.client !== client) return
      const rec = frame as unknown as Record<string, unknown>
      const hasSessionId =
        typeof rec.session_id === "string" && rec.session_id.trim().length > 0
      if (!hasSessionId) {
        this.emit("harness-event", frame)
      }
    })
    client.once("close", () => {
      if (this.client === client) {
        this.handlePrimaryClientDisconnected(client)
      }
    })
  }

  private handlePrimaryClientDisconnected(closedClient: RayucodeClient): void {
    if (this.client !== closedClient) return
    let fallbackSid: string | null = null
    let fallbackClient: RayucodeClient | null = null
    for (const sid of this.knownSessionIds) {
      const candidate = this.pool.get(sid)
      if (candidate && candidate !== closedClient) {
        fallbackSid = sid
        fallbackClient = candidate
      }
    }
    if (fallbackSid && fallbackClient) {
      this.attachedSessionId = fallbackSid
      this.client = fallbackClient
      this.pool.setFocusedSession(fallbackSid)
      return
    }
    this.recoverySessionId = this.attachedSessionId ?? this.recoverySessionId
    this.client = null
    this.attachedSessionId = null
    this.configuredToolSessions.clear()
    this.updateStatus({
      connected: false,
      reconnecting: false,
      socketPath: this.socketPath,
      version: "offline",
      latencyMs: 0,
      mode: "demo",
      lastError: "Daemon socket closed",
    })
    this.startReconnect()
  }

  private startReconnect(workingDir = this.activeWorkingDir ?? undefined): void {
    if (this.shuttingDown) return
    this.reconnectLoop.start(() => this.connect(workingDir, { recoveryAttempt: true }))
  }

  async launchOrRetry(workingDir?: string): Promise<DaemonConnectionStatus> {
    if (this.reconnectLoop.progress?.exhausted) {
      this.reconnectLoop.reset()
      this.startReconnect(workingDir)
      return this.getStatus()
    }
    if (this.reconnectLoop.progress) return this.getStatus()
    this.windowsBlock.clear()
    return this.launchAndConnect(workingDir)
  }

  private runForSession<T>(
    sessionId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    return this.sessionQueue.runForSession(sessionId, fn)
  }

  private registerSessionClient(sessionId: string, client: RayucodeClient): void {
    if (!sessionId) return
    this.bindPrimaryCloseFallback(client)
    // The pool closes a connection that is replaced, unless it is pinned.
    if (this.pool.get(sessionId) !== client) this.unpinSession(sessionId)
    this.pool.register(sessionId, client)
    this.pinIfOpen(sessionId)
    this.pool.setFocusedSession(sessionId)
    this.knownSessionIds.add(sessionId)
  }

  private attachClient(
    client: RayucodeClient,
    latencyMs: number,
    activeSocketPath?: string
  ): void {
    if (
      this.client &&
      this.client !== client &&
      this.client !== this.launchedClient &&
      !this.pool.isClientBound(this.client)
    ) {
      this.client.close()
    }
    this.reconnectLoop.reset()
    this.windowsBlock.clear()
    this.client = client
    this.attachedSessionId = null
    this.configuredToolSessions.clear()
    this.syncedPermissionModeBySession.clear()
    this.hasConnectedOnce = true
    if (activeSocketPath) {
      this.socketPath = activeSocketPath
    }

    this.pool.bindListeners(client)
    this.bindPrimaryCloseFallback(client)

    const capabilities = readClientCapabilities(client)
    this.connectedToSharedDaemon = capabilities.includes(SHARED_DAEMON_CAPABILITY)
    this.lastSharedSocketPath = this.connectedToSharedDaemon
      ? this.socketPath
      : undefined
    const compat = inspectEngineCapabilities(capabilities, DESKTOP_PRODUCT)
    if (compat.warning) {
      console.warn(`[RayuCode Desktop] ${compat.warning}`)
    }
    const instanceHome = getDesktopInstanceHome()
    const instanceSocket = path.join(instanceHome, "run", "rayu-api.sock")
    if (
      !this.connectedToSharedDaemon &&
      (this.ownsLaunchedDaemon || isSameSocketPath(this.socketPath, instanceSocket)) &&
      ownsDesktopSignIn(capabilities)
    ) {
      syncRayuCredentialsToInstanceHome(instanceHome, { isolated: true })
    }

    this.updateStatus({
      connected: true,
      reconnecting: false,
      socketPath: this.socketPath,
      version: client.server || "rayu-harness-v1",
      latencyMs,
      mode: "live",
      capabilities,
      lastError: null,
    })
    const resumeSessionId = this.recoverySessionId
    if (resumeSessionId) {
      void this.runSerialized(async () => {
        if (this.shuttingDown || this.client !== client) return
        this.recoverySessionId = null
        if (this.attachedSessionId === null) {
          await this.ensureAttached(client, resumeSessionId, { deferPostAttachSync: true })
        }
      }).catch(() => {})
    }
  }

  private async connectRawSocket(targetSocket: string): Promise<RayucodeClient> {
    let transport: Transport | undefined
    const isPipeTarget =
      process.platform === "win32" || targetSocket.startsWith("\\\\.\\pipe\\")
    if (isUnixSocketPath(targetSocket) || isPipeTarget) {
      try {
        const rawTransport = await unixSocketTransport(targetSocket)
        transport = wrapTransportWithSupportsPermissions(rawTransport)
      } catch {
        transport = undefined
      }
    }
    const connectOptions = {
      socketPath: targetSocket,
      ...(transport ? { transport } : {}),
      clientName: `rayucode-desktop/${this.appVersion}`,
      product: DESKTOP_PRODUCT,
      supportsUserResponse: true,
      supportsUserQuestions: true,
      supportsPermissions: true,
      requestTimeoutMs: 45_000,
    } as ConnectOptions & { supportsPermissions?: boolean }
    const client = await RayucodeClient.connect(connectOptions)
    return this.connectedToSharedDaemon && isSameSocketPath(targetSocket, this.socketPath)
      ? requireSharedBridge(client)
      : client
  }

  private async dialSocket(targetSocket: string): Promise<RayucodeClient> {
    const startedAt = Date.now()
    const client = await this.connectRawSocket(targetSocket)
    if (this.shuttingDown) {
      await client.close()
      throw new Error("RayuCode is shutting down.")
    }
    const latencyMs = Math.max(1, Date.now() - startedAt)
    this.attachClient(client, latencyMs, targetSocket)
    return client
  }

  private async dialSessionSocket(): Promise<RayucodeClient> {
    return this.pool.dialFreshClient()
  }

  private buildSharedSpawnEnv(socketPath: string): NodeJS.ProcessEnv {
    const canonicalHome = getRayuConfigDir()
    const defaultRayuHome = path.join(os.homedir(), ".rayu")
    const explicitRayuHome = process.env.RAYU_HOME?.trim()
    const forwardRayuHome =
      Boolean(explicitRayuHome) ||
      path.resolve(canonicalHome) !== path.resolve(defaultRayuHome)
    return sharedEngineSpawnEnv({
      RAYU_API_SOCKET: socketPath,
      RAYU_HOME: forwardRayuHome ? canonicalHome : undefined,
      RAYU_AUTH_CONFIG_DIR: canonicalHome,
      RAYU_ENABLE_MERMAID: process.env.RAYU_ENABLE_MERMAID ?? "false",
    })
  }

  private async retireLeftoverLegacyDesktopInstanceBestEffort(): Promise<void> {
    const instanceHome = getDesktopInstanceHome()
    if (!hasLeftoverLegacyDesktopInstance(instanceHome, getRayuConfigDir())) {
      return
    }
    try {
      await this.stopExternalDesktopInstanceBridgeAndDaemonBestEffort(
        this.resolveBinaryWithSource()?.path,
        instanceHome
      )
    } catch {
      // best-effort cleanup of pre-migration desktop-instance daemon
    }
  }

  private async resolveVerifiedBinaryForLaunch(): Promise<{
    resolved: ResolvedDesktopBinary
    downloadedVersion?: string
    usedFreshManaged: boolean
  }> {
    let resolved = this.resolveBinaryWithSource()
    let downloadedVersion: string | undefined
    let usedFreshManaged = false

    // SEC-4: validate unmanaged system/PATH binaries via `version --json` +
    // owner/mode checks so legacy Node.js `rayu-cli` or world-writable binaries
    // cleanly fall through to verified Rust engine auto-install.
    // Skip validation only when a caller injected a synthetic `resolveBinary`
    // stub without also supplying `validateRustBinaryImpl`.
    if (
      resolved &&
      resolved.source === "local" &&
      (!this.customResolveBinary || this.hasCustomValidateRustBinary)
    ) {
      const check = await this.validateRustBinaryImpl(resolved.path)
      if (!check.valid) {
        resolved = undefined
      } else if (check.version && !resolved.version) {
        resolved = { ...resolved, version: check.version }
      }
    }

    // Seed Desktop's bundled sidecar into the unified shared store so VS Code
    // reuses it with zero download and `SEC-1` `.sha256` verification succeeds.
    if (resolved && resolved.source === "bundled" && this.engineStorageDir) {
      const versionToSeed =
        resolved.version ?? (await probeBinarySemver(resolved.path))
      if (versionToSeed && isValidReleaseTag(versionToSeed)) {
        try {
          const seeded = await this.seedBundledBinaryImpl(
            resolved.path,
            versionToSeed,
            this.engineStorageDir,
            { extensionVersion: this.appVersion }
          )
          resolved = {
            path: seeded.binaryPath,
            source: "managed",
            version: seeded.version,
          }
          this.managedEngineVersion = seeded.version
        } catch (err) {
          if (err instanceof BundledBinaryIntegrityError) {
            // Fail closed on tampered/corrupted bundled binary so Desktop never
            // executes it; fall through to verified auto-download instead.
            resolved = undefined
          }
          // Otherwise keep bundled binary path if seeding fails (e.g. read-only store).
        }
      }
    }

    if (!resolved && this.canAutoDownloadEngine()) {
      const downloaded = await this.ensureManagedEngineBinaryLocked({
        force: false,
      })
      resolved = {
        path: downloaded.binaryPath,
        source: "managed",
        version: downloaded.version,
      }
      downloadedVersion = downloaded.version
      usedFreshManaged = downloaded.updated
    }

    if (!resolved) {
      throw new Error("Local rayu binary not found.")
    }

    return { resolved, downloadedVersion, usedFreshManaged }
  }

  private async launchLegacyDesktopInstance(
    resolved: ResolvedDesktopBinary,
    workingDir: string | undefined,
    startedAt: number,
    options?: {
      downloadedDuringLaunch?: string
      usedFreshManaged?: boolean
    }
  ): Promise<DaemonConnectionStatus> {
    const instanceHome = getDesktopInstanceHome()
    const canonicalHome = getRayuConfigDir()
    const instanceSocket = path.join(instanceHome, "run", "rayu-api.sock")
    let currentResolved = resolved
    let downloadedDuringLaunch = options?.downloadedDuringLaunch
    const usedFreshManaged = Boolean(options?.usedFreshManaged)

    const previousLauncher = this.launchedClient
    if (previousLauncher && this.ownsLaunchedDaemon) {
      this.launchedClient = null
      await previousLauncher.close()
      if (this.shuttingDown) return this.getStatus()
    }
    syncRayuCredentialsToInstanceHome(instanceHome, { isolated: true })

    const defaultRayuHome = path.join(os.homedir(), ".rayu")
    const explicitRayuHome = process.env.RAYU_HOME?.trim()
    const forwardRayuHome =
      Boolean(explicitRayuHome) ||
      path.resolve(canonicalHome) !== path.resolve(defaultRayuHome)

    const spawnLaunch = (binaryPath: string) =>
      RayucodeClient.launch({
        binary: binaryPath,
        workingDir,
        product: DESKTOP_PRODUCT,
        rayuHome: instanceHome,
        env: {
          RAYU_HOME: forwardRayuHome ? canonicalHome : undefined,
          RAYU_AUTH_CONFIG_DIR: canonicalHome,
          RAYU_ENABLE_MERMAID: process.env.RAYU_ENABLE_MERMAID ?? "false",
        },
        inheritLogins: true,
        allowSignedOut: true,
        clientName: `rayucode-desktop/${this.appVersion}`,
        supportsUserResponse: true,
        supportsUserQuestions: true,
        supportsPermissions: true,
        requestTimeoutMs: 45_000,
      } as Parameters<typeof RayucodeClient.launch>[0] & {
        supportsPermissions?: boolean
      })

    let launched: RayucodeClient
    try {
      launched = await spawnLaunch(currentResolved.path)
    } catch (initialLaunchErr) {
      const canRecoverWithLatest =
        !this.shuttingDown &&
        this.canAutoDownloadEngine() &&
        !usedFreshManaged &&
        currentResolved.source !== "env" &&
        currentResolved.source !== "dev"
      if (!canRecoverWithLatest) {
        throw initialLaunchErr
      }
      const downloaded = await this.ensureManagedEngineBinaryLocked({
        force: true,
      })
      if (this.shuttingDown) return this.getStatus()
      if (downloaded.binaryPath === currentResolved.path && !downloaded.updated) {
        throw initialLaunchErr
      }
      currentResolved = {
        path: downloaded.binaryPath,
        source: "managed",
        version: downloaded.version,
      }
      downloadedDuringLaunch = downloaded.version
      launched = await spawnLaunch(currentResolved.path)
    }

    if (this.shuttingDown) {
      await launched.close()
      return this.getStatus()
    }
    this.activeBinarySource = currentResolved.source
    if (currentResolved.source === "managed" && currentResolved.version) {
      this.managedEngineVersion = currentResolved.version
    }
    if (downloadedDuringLaunch) {
      this.engineUpdateStatus = {
        state: "updated",
        currentVersion: downloadedDuringLaunch,
        latestVersion: downloadedDuringLaunch,
        percent: 100,
        message: `Rust engine ${downloadedDuringLaunch} installed and running.`,
        checkedAt: Date.now(),
      }
    }
    this.launchedClient = launched
    this.ownsLaunchedDaemon = true
    this.pool.pinClient(launched)
    const latencyMs = Math.max(1, Date.now() - startedAt)
    this.attachClient(launched, latencyMs, instanceSocket)
    return this.getStatus()
  }

  async connect(
    workingDir?: string,
    options?: { autoLaunch?: boolean; recoveryAttempt?: boolean }
  ): Promise<RayucodeClient> {
    if (this.client) return this.client
    if (this.launching) {
      await this.launching.catch(() => {})
      if (this.client) return this.client
    }
    if (this.connecting) return this.connecting
    if (this.reconnectLoop.progress && !options?.recoveryAttempt) {
      // Wait in line instead of failing: most connections are back in a second.
      await this.reconnectLoop.wait()
      if (this.client) return this.client
      const recovery = this.reconnectLoop.progress
      if (recovery) throw new HarnessError("disconnected", reconnectMessage(recovery))
      return this.connect(workingDir, options)
    }

    if (this.shuttingDown) throw new Error("RayuCode is shutting down.")
    const allowFallback = !options?.recoveryAttempt || this.ownsLaunchedDaemon
    const canRecoverShared = !this.hasCustomSocketPath && this.connectedToSharedDaemon
    const allowAutoLaunch = (allowFallback || canRecoverShared) && (options?.autoLaunch ?? true)

    if (this.hasConnectedOnce) {
      this.updateStatus({
        ...this.status,
        reconnecting: true,
      })
    }

    this.connecting = (async () => {
      const instanceSocket = path.join(
        getDesktopInstanceHome(),
        "run",
        "rayu-api.sock"
      )
      const sharedSocket = sharedApiSocketPath()

      const tryAdoptInstanceSocket = async (): Promise<RayucodeClient | null> => {
        const adopted = await this.dialSocket(instanceSocket)
        if (allowAutoLaunch) {
          const adoptedSemver = extractEngineSemver(adopted.server)
          const localBinary = this.resolveBinaryWithSource()
          if (
            adoptedSemver &&
            localBinary &&
            (localBinary.source === "managed" || localBinary.source === "bundled") &&
            localBinary.version &&
            isValidReleaseTag(localBinary.version) &&
            compareReleaseVersions(localBinary.version, adoptedSemver) > 0
          ) {
            this.client = null
            this.attachedSessionId = null
            this.configuredToolSessions.clear()
            await adopted.close().catch(() => {})
            await this.stopExternalDesktopInstanceBridgeAndDaemonBestEffort(
              localBinary.path,
              getDesktopInstanceHome()
            )
            return null
          }
        }
        return adopted
      }

      try {
        if (isSameSocketPath(this.socketPath, instanceSocket)) {
          const adopted = await tryAdoptInstanceSocket()
          if (adopted) return adopted
          if (allowAutoLaunch && (this.resolveBinary() || this.canAutoDownloadEngine())) {
            const launchedStatus = await this.launchAndConnect(workingDir)
            if (this.client) return this.client
            throw new Error(
              launchedStatus.lastError ?? "Failed to restart stale Rayu daemon."
            )
          }
          return await this.dialSocket(this.socketPath)
        }

        const connected = await this.dialSocket(this.socketPath)
        const caps = readClientCapabilities(connected)

        // Adopted unified v1.21+ shared daemon! Best-effort retire any idle
        // leftover pre-migration desktop-instance daemon so no orphan lingers.
        if (caps.includes(SHARED_DAEMON_CAPABILITY)) {
          if (!this.hasCustomSocketPath && allowAutoLaunch) {
            void this.retireLeftoverLegacyDesktopInstanceBestEffort()
          }
          return connected
        }

        // Legacy < v1.21 CLI daemon occupying the default shared socket without
        // `shared_daemon_v1`: attempt idle upgrade if supported, otherwise fall
        // back cleanly to Desktop's legacy isolated `desktop-instance` so Desktop
        // preserves independent product sign-in.
        const hitLegacySharedDaemon =
          !this.hasCustomSocketPath &&
          isSameSocketPath(this.socketPath, sharedSocket) &&
          allowAutoLaunch &&
          caps.length > 0 &&
          !caps.includes(SHARED_DAEMON_CAPABILITY) &&
          !caps.includes(`product:${DESKTOP_PRODUCT}`)

        if (hitLegacySharedDaemon) {
          if (supportsIdleRuntimeUpgrade(connected)) {
            try {
              const { resolved } = await this.resolveVerifiedBinaryForLaunch()
              const upgradeRes = await requestIdleRuntimeUpgrade(connected, resolved.path, this.engineStorageDir)
              if (upgradeRes.status === "upgrading") {
                this.client = null
                this.attachedSessionId = null
                this.configuredToolSessions.clear()
                await connected.close().catch(() => {})
                const upgraded = await this.waitForSharedBridgeReconnect(
                  sharedSocket,
                  upgradeRes.version ?? resolved.version,
                  10_000
                )
                void this.retireLeftoverLegacyDesktopInstanceBestEffort()
                return upgraded
              }
            } catch {
              // Fall through to legacy isolated fallback
            }
          }

          this.client = null
          this.attachedSessionId = null
          this.configuredToolSessions.clear()
          await connected.close().catch(() => {})

          if (process.platform === "win32" || fs.existsSync(instanceSocket)) {
            try {
              const adopted = await tryAdoptInstanceSocket()
              if (adopted) return adopted
            } catch {
              // Fall through to legacy isolated launch
            }
          }

          const startedAt = Date.now()
          const { resolved, downloadedVersion, usedFreshManaged } =
            await this.resolveVerifiedBinaryForLaunch()
          await this.launchLegacyDesktopInstance(resolved, workingDir, startedAt, {
            downloadedDuringLaunch: downloadedVersion,
            usedFreshManaged,
          })
          if (this.client) return this.client
          throw new Error(
            this.status.lastError ??
              "Failed to start isolated Desktop fallback daemon."
          )
        }

        return connected
      } catch (firstErr) {
        if (allowAutoLaunch && (this.resolveBinary() || this.canAutoDownloadEngine())) {
          const launchedStatus = await this.launchAndConnect(workingDir)
          if (this.client) return this.client
          if (launchedStatus.lastError) {
            throw new Error(launchedStatus.lastError, { cause: firstErr })
          }
        }
        const reason =
          firstErr instanceof Error ? firstErr.message : String(firstErr)
        this.updateStatus({
          connected: false,
          reconnecting: false,
          socketPath: this.socketPath,
          version: "offline",
          latencyMs: 0,
          mode: "demo",
          lastError: reason,
        })
        throw firstErr
      } finally {
        this.connecting = null
      }
    })()

    return this.connecting
  }

  async launchAndConnect(workingDir?: string): Promise<DaemonConnectionStatus> {
    if (this.shuttingDown || this.client || this.windowsBlock.current) {
      return this.getStatus()
    }
    if (this.launching) {
      return this.launching
    }

    const startedAt = Date.now()
    const instanceHome = getDesktopInstanceHome()
    const instanceSocket = path.join(instanceHome, "run", "rayu-api.sock")
    const targetSocket = this.hasCustomSocketPath
      ? this.socketPath
      : sharedApiSocketPath()

    if (this.hasConnectedOnce) {
      this.updateStatus({
        ...this.status,
        reconnecting: true,
        socketPath: targetSocket,
        lastError: null,
      })
    }

    const launch = (async () => {
      let downloadedDuringLaunch: string | undefined
      try {
        const verified = await this.resolveVerifiedBinaryForLaunch()
        if (this.shuttingDown) return this.getStatus()
        let resolved = verified.resolved
        downloadedDuringLaunch = verified.downloadedVersion
        const usedFreshManaged = verified.usedFreshManaged

        // Explicit legacy `desktop-instance` target -> use legacy isolated launcher.
        if (isSameSocketPath(targetSocket, instanceSocket)) {
          return await this.launchLegacyDesktopInstance(
            resolved,
            workingDir,
            startedAt,
            {
              downloadedDuringLaunch,
              usedFreshManaged,
            }
          )
        }

        // Primary v1.21+ path: spawn the unified shared `api-bridge` (and its
        // auto-started shared `rayu serve`) on `targetSocket` WITHOUT
        // `RAYU_PRODUCT`, serialized by the cross-product spawn lock, then dial
        // with `Hello.product = "desktop"`.
        const spawnShared = async (binaryPath: string, version?: string) => {
          await this.spawnSharedBridgeImpl({
            binary: binaryPath,
            socketPath: targetSocket,
            cwd: workingDir ?? this.activeWorkingDir ?? os.homedir(),
            env: this.buildSharedSpawnEnv(targetSocket),
            logDir: getRayuAppConfigDir(),
            fallbackLockDir: this.engineStorageDir ?? getRayuAppConfigDir(),
            managedVersion: version,
            dialProbe: async (sock) => {
              const probe = await this.connectRawSocket(sock)
              await probe.close().catch(() => {})
            },
          })
        }

        try {
          await spawnShared(resolved.path, resolved.version)
        } catch (initialSpawnErr) {
          // Windows blocked this engine. The one that came with the app can have a
          // signature. The same file again would only bring the same message again.
          let recoveredWithBundled = false
          if (initialSpawnErr instanceof EngineBlockedError) {
            const bundledFallback = this.resolveBundledBinaryFallback()
            if (this.shuttingDown || !bundledFallback) throw initialSpawnErr
            // A blocked file may already be inaccessible. Don't lose the policy
            // error or retry a binary we couldn't distinguish from the first.
            const sameBinary = await hasSameContent(bundledFallback.path, resolved.path).catch(() => {
              throw initialSpawnErr
            })
            if (sameBinary) throw initialSpawnErr
            this.preferManagedBinary = false
            resolved = bundledFallback
            downloadedDuringLaunch = undefined
            await spawnShared(resolved.path, resolved.version)
            recoveredWithBundled = true
          }

          if (!recoveredWithBundled) {
            const canRecoverWithLatest =
              !this.shuttingDown &&
              this.canAutoDownloadEngine() &&
              !usedFreshManaged &&
              resolved.source !== "env" &&
              resolved.source !== "dev" &&
              (initialSpawnErr instanceof SharedBridgeLegacyCliError || true)
            if (!canRecoverWithLatest) {
              throw initialSpawnErr
            }
            const downloaded = await this.ensureManagedEngineBinaryLocked({
              force: true,
            })
            if (this.shuttingDown) return this.getStatus()
            if (downloaded.binaryPath === resolved.path && !downloaded.updated) {
              throw initialSpawnErr
            }
            resolved = {
              path: downloaded.binaryPath,
              source: "managed",
              version: downloaded.version,
            }
            downloadedDuringLaunch = downloaded.version
            await spawnShared(resolved.path, resolved.version)
          }
        }

        if (this.shuttingDown) return this.getStatus()

        const connected = await this.dialSocket(targetSocket)
        const caps = readClientCapabilities(connected)

        // If the spawned binary was an older < v1.21 release without
        // `shared_daemon_v1` (and not already isolating Desktop), fall back
        // cleanly to the legacy `desktop-instance` so Desktop keeps isolated auth.
        if (
          caps.length > 0 &&
          !caps.includes(SHARED_DAEMON_CAPABILITY) &&
          !caps.includes(`product:${DESKTOP_PRODUCT}`)
        ) {
          this.client = null
          this.attachedSessionId = null
          this.configuredToolSessions.clear()
          await connected.close().catch(() => {})
          return await this.launchLegacyDesktopInstance(
            resolved,
            workingDir,
            startedAt,
            {
              downloadedDuringLaunch,
              usedFreshManaged,
            }
          )
        }

        this.activeBinarySource = resolved.source
        if (resolved.source === "managed" && resolved.version) {
          this.managedEngineVersion = resolved.version
        }
        if (downloadedDuringLaunch) {
          this.engineUpdateStatus = {
            state: "updated",
            currentVersion: downloadedDuringLaunch,
            latestVersion: downloadedDuringLaunch,
            percent: 100,
            message: `Rust engine ${downloadedDuringLaunch} installed and running.`,
            checkedAt: Date.now(),
          }
        }
        this.launchedClient = null
        this.ownsLaunchedDaemon = false
        if (caps.includes(SHARED_DAEMON_CAPABILITY) && !this.hasCustomSocketPath) {
          void this.retireLeftoverLegacyDesktopInstanceBestEffort()
        }
        return this.getStatus()
      } catch (startError) {
        const error = await explainStartError(startError)
        if (error instanceof EngineBlockedError) this.windowsBlock.blockedBy(error.block)
        const reason = error instanceof Error ? error.message : String(error)
        const compactReason = reason.replace(/\s+/g, " ").trim()
        if (
          downloadedDuringLaunch ||
          this.engineUpdateStatus?.state === "restarting"
        ) {
          this.engineUpdateStatus = {
            state: "error",
            currentVersion: downloadedDuringLaunch ?? this.managedEngineVersion,
            latestVersion: downloadedDuringLaunch,
            message: compactReason,
            error: reason,
            checkedAt: Date.now(),
          }
        }
        return this.updateStatus({
          connected: false,
          reconnecting: false,
          socketPath: targetSocket,
          version: `offline (${compactReason.slice(0, 240)})`,
          latencyMs: 0,
          mode: "demo",
          lastError: reason,
        })
      }
    })()

    this.launching = launch
    try {
      return await launch
    } finally {
      this.launching = null
    }
  }

  async checkConnection(workingDir?: string): Promise<DaemonConnectionStatus> {
    if (this.reconnectLoop.progress) return this.getStatus()
    if (this.launching) {
      return this.launching
    }
    if (this.checking) {
      return this.checking
    }

    this.hasProbedOnce = true
    const startedAt = Date.now()

    this.checking = (async () => {
      const canAutoLaunch =
        Boolean(this.resolveBinary()) || this.canAutoDownloadEngine()
      let connectedViaConnect = false
      try {
        const current = this.client
        if (current) {
          await current.ping()
          if (this.client !== current) return this.getStatus()
          return this.updateStatus({
            connected: true,
            reconnecting: false,
            socketPath: this.socketPath,
            version: current.server || "rayu-harness-v1",
            latencyMs: Math.max(1, Date.now() - startedAt),
            mode: "live",
            capabilities: readClientCapabilities(current),
            lastError: null,
          })
        }

        const client = await this.connect(workingDir, {
          autoLaunch: canAutoLaunch,
        })
        connectedViaConnect = true
        await client.ping()
        if (this.client !== client) return this.getStatus()
        return this.updateStatus({
          connected: true,
          reconnecting: false,
          socketPath: this.socketPath,
          version: client.server || "rayu-harness-v1",
          latencyMs: Math.max(1, Date.now() - startedAt),
          mode: "live",
          capabilities: readClientCapabilities(client),
          lastError: null,
        })
      } catch (connectErr) {
        if (this.reconnectLoop.progress) return this.getStatus()
        // If `connect()` already attempted `launchAndConnect()` (canAutoLaunch
        // was true) and failed, return its recorded offline status instead of
        // spawning the bridge a second time back-to-back.
        if (canAutoLaunch && !connectedViaConnect) {
          return this.getStatus()
        }
        // Auto-launch a private local rayu engine even before sign-in so
        // signed-out inspection routes work against real Rust metadata.
        if (this.resolveBinary() || this.canAutoDownloadEngine()) {
          return this.launchAndConnect(workingDir)
        }
        const reason =
          connectErr instanceof Error
            ? connectErr.message
            : !hasLocalRayuCredentials()
              ? "Sign in to Rayu Cloud or install the local rayu binary."
              : String(connectErr)
        return this.updateStatus({
          connected: false,
          reconnecting: false,
          socketPath: this.socketPath,
          version: "offline",
          latencyMs: 0,
          mode: "demo",
          lastError: reason,
        })
      } finally {
        this.checking = null
      }
    })()

    return this.checking
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    return this.pool.runSerialized(fn)
  }

  private async syncSessionTools(
    client: RayucodeClient,
    sessionId: string
  ): Promise<void> {
    if (!sessionId || typeof client.configureTools !== "function") {
      return
    }
    if (
      typeof client.supports === "function" &&
      !client.supports("session_tools")
    ) {
      return
    }
    // Never fire configure_tools into a session with an active streaming turn:
    // the daemon rejects or stalls on the busy agent lock, and a timeout would
    // cause the SDK to close the live socket mid-turn. Defer until turn end.
    if (this.pool.getActiveTurnSessionIds().includes(sessionId)) {
      this.pendingToolSync.add(sessionId)
      return
    }
    const desktopTools = buildDesktopSdkTools(this.getDesktopToolDeps())
    try {
      await client.configureTools(sessionId, { custom: desktopTools })
      this.configuredToolSessions.add(sessionId)
      this.pendingToolSync.delete(sessionId)
    } catch (err) {
      if (isBusyError(err)) {
        this.pendingToolSync.add(sessionId)
      }
    }
  }

  private async sendPermissionModeToClient(
    client: RayucodeClient,
    sessionId: string,
    mode: PermissionModeId
  ): Promise<{ ok: boolean; error?: string; code?: string }> {
    if (typeof client.request !== "function") {
      return { ok: true }
    }
    try {
      const frame = await client.request({
        req: "set_permission_mode",
        session_id: sessionId,
        mode: toWirePermissionMode(mode),
      } as unknown as ApiRequest)
      if (frame?.ev === "error") {
        const msg = String(frame.message ?? "Failed to set permission mode")
        const code = typeof frame.code === "string" ? frame.code : undefined
        if (code === "busy") {
          this.pendingPermissionSync.set(sessionId, mode)
          return { ok: true, code }
        }
        return { ok: false, error: msg, code }
      }
      this.pendingPermissionSync.delete(sessionId)
      this.syncedPermissionModeBySession.set(sessionId, mode)
      return { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const code = extractHarnessErrorCode(err)
      if (code === "busy") {
        this.pendingPermissionSync.set(sessionId, mode)
        return { ok: true, code }
      }
      return { ok: false, error: msg, code }
    }
  }

  private async syncDesiredPermissionMode(
    client: RayucodeClient,
    sessionId: string
  ): Promise<void> {
    const desired = sessionId
      ? this.desiredPermissionModeBySession.get(sessionId)
      : undefined
    if (!desired) return
    if (
      typeof client.supports === "function" &&
      Array.isArray(client.capabilities) &&
      client.capabilities.length > 0 &&
      !client.supports("permission_modes") &&
      !client.supports("permissions")
    ) {
      return
    }
    await this.sendPermissionModeToClient(client, sessionId, desired).catch(
      () => {}
    )
  }

  private async ensureAttached(
    client: RayucodeClient,
    sessionId: string,
    options?: { deferPostAttachSync?: boolean }
  ): Promise<RayucodeClient> {
    if (!sessionId) {
      return client
    }
    const pooled = this.pool.get(sessionId)
    if (pooled) {
      this.client = pooled
      this.attachedSessionId = sessionId
      this.registerSessionClient(sessionId, pooled)
      if (!this.configuredToolSessions.has(sessionId)) {
        const toolSync = this.syncSessionTools(pooled, sessionId)
        if (!options?.deferPostAttachSync) {
          await toolSync
        } else {
          void toolSync
        }
      }
      return pooled
    }
    if (this.attachedSessionId === sessionId) {
      this.registerSessionClient(sessionId, client)
      if (!this.configuredToolSessions.has(sessionId)) {
        const toolSync = this.syncSessionTools(client, sessionId)
        if (!options?.deferPostAttachSync) {
          await toolSync
        } else {
          void toolSync
        }
      }
      return client
    }
    const { client: targetClient, info } = await this.openSession(client, sessionId)
    const postAttachSync = Promise.allSettled([
      this.syncSessionTools(targetClient, info.session_id),
      this.syncDesiredPermissionMode(targetClient, info.session_id),
    ])
    if (!options?.deferPostAttachSync) {
      await postAttachSync
    } else {
      void postAttachSync
    }
    return targetClient
  }

  /**
   * Opens a chat. Two connections for one chat replace each other, so everybody
   * who wants the same chat in the meantime gets the connection of the first.
   */
  private openSession(client: RayucodeClient, sessionId: string): Promise<OpenedSession> {
    let opening = this.openings.get(sessionId)
    if (!opening) {
      opening = this.openSessionOnSocket(client, sessionId).finally(() =>
        this.openings.delete(sessionId)
      )
      this.openings.set(sessionId, opening)
    }
    return opening
  }

  private async openSessionOnSocket(
    client: RayucodeClient,
    sessionId: string
  ): Promise<OpenedSession> {
    // Just like `vscode/host/harnessSession.ts`, a socket connection in the
    // Rust daemon is bound to the first session it subscribes to. When
    // switching to a different sessionId, open a fresh socket connection so
    // `attach_session` replies immediately without timing out OR closing
    // any active streaming session's socket.
    let targetClient = client
    const boundToOther =
      (this.attachedSessionId !== null && this.attachedSessionId !== sessionId) ||
      this.pool.isClientBound(targetClient) ||
      this.claimingClients.has(targetClient)
    if (boundToOther) {
      targetClient = await this.dialSessionSocket()
    }
    this.claimingClients.add(targetClient)
    let info: SessionInfo
    try {
      info = await targetClient.attachSession(sessionId)
    } catch (err) {
      if (targetClient !== client) {
        try {
          targetClient.close()
        } catch {
          // ignore close errors on failed attach
        }
      }
      throw err
    } finally {
      this.claimingClients.delete(targetClient)
    }
    this.client = targetClient
    this.attachedSessionId = info.session_id
    this.sessionInfoCache.set(info.session_id, info)
    if (info.working_dir) {
      this.sessionWorkingDirs.set(info.session_id, info.working_dir)
    }
    this.registerSessionClient(info.session_id, targetClient)
    if (info.status === "running" || info.status === "processing") {
      this.pool.markTurnActive(info.session_id)
      this.emit("harness-event", {
        v: 1,
        ev: "session_status",
        session_id: info.session_id,
        status: "running",
      } as unknown as ServerFrame)
    }
    return { client: targetClient, info }
  }

  async listSessions(
    includeArchived = false,
    options?: { includeExternal?: boolean; sources?: string[] }
  ): Promise<SessionInfo[]> {
    const client = await this.connect()
    const supportsExternal =
      typeof client.supports === "function"
        ? client.supports("external_sessions")
        : false
    const includeExternal =
      (options?.includeExternal ?? true) && supportsExternal
    // Antigravity is opt-in on the engine side: request it explicitly when the
    // daemon advertises support, alongside every default source.
    const supportsAntigravity =
      typeof client.supports === "function" &&
      client.supports("external_sessions_antigravity")
    const sources = options?.sources?.length
      ? options.sources
      : supportsAntigravity
        ? ["all", "antigravity"]
        : undefined
    const sessions = await client.listSessions({
      includeArchived,
      limit: 200,
      ...(includeExternal ? { includeExternal: true } : {}),
      ...(includeExternal && sources ? { sources } : {}),
    })
    for (const info of sessions) {
      this.sessionInfoCache.set(info.session_id, info)
      if (info.working_dir) {
        this.sessionWorkingDirs.set(info.session_id, info.working_dir)
      }
    }
    return sessions.filter(
      ({ session_id: id, ...info }) =>
        !isNeverUsed(info) || this.pool.has(id) || this.openSessionIds.has(id)
    )
  }

  async resolveAttachableSessionId(sessionId: string): Promise<string> {
    const trimmed = sessionId.trim()
    if (!trimmed) return trimmed
    const alreadyMapped = this.resolvedExternalSessionIds.get(trimmed)
    if (alreadyMapped) return alreadyMapped

    const cached = this.sessionInfoCache.get(trimmed)
    const parsed = parseSyntheticExternalSessionId(trimmed)
    const isUnimportedCached = Boolean(
      cached &&
        cached.imported === false &&
        typeof cached.external_session_id === "string" &&
        cached.external_session_id.trim().length > 0
    )
    if (!parsed && !isUnimportedCached) {
      return trimmed
    }

    const inFlight = this.resolvingExternalSessionPromises.get(trimmed)
    if (inFlight) return inFlight

    const task = (async (): Promise<string> => {
      const source =
        (typeof cached?.source === "string" && cached.source.trim()) ||
        parsed?.source ||
        "claude_code"
      const externalSessionId =
        (typeof cached?.external_session_id === "string" &&
          cached.external_session_id.trim()) ||
        parsed?.externalSessionId ||
        trimmed
      const res = await this.importExternalSessions([
        {
          source,
          external_session_id: externalSessionId,
          ...(cached?.external_path
            ? { external_path: cached.external_path }
            : {}),
          ...(cached?.working_dir ? { working_dir: cached.working_dir } : {}),
        },
      ])
      const imported = res.sessions[0]
      if (imported?.session_id) {
        this.resolvedExternalSessionIds.set(trimmed, imported.session_id)
        return imported.session_id
      }
      const skippedWithExisting = res.skipped.find((s) =>
        Boolean(s.existing_session_id)
      )
      if (skippedWithExisting?.existing_session_id) {
        this.resolvedExternalSessionIds.set(
          trimmed,
          skippedWithExisting.existing_session_id
        )
        return skippedWithExisting.existing_session_id
      }
      const skipDetail = res.skipped[0]?.message || res.skipped[0]?.reason
      throw new HarnessError(
        "not_found",
        skipDetail
          ? `Could not import external session '${trimmed}': ${skipDetail}`
          : `Could not import external session '${trimmed}'. Ensure the RayuCode daemon is up to date and the source transcript exists on disk.`
      )
    })().finally(() => {
      this.resolvingExternalSessionPromises.delete(trimmed)
    })

    this.resolvingExternalSessionPromises.set(trimmed, task)
    return task
  }

  async listExternalProjects(source?: string) {
    const client = await this.connect()
    const supportsExternal =
      typeof client.supports === "function"
        ? client.supports("external_sessions")
        : false
    if (!supportsExternal || typeof client.listExternalProjects !== "function") {
      return []
    }
    return client.listExternalProjects(source ? { source } : {})
  }

  async importExternalSessions(
    items: Array<{
      source: string
      external_session_id: string
      external_path?: string
      working_dir?: string
    }>,
    options?: { forceResync?: boolean; forkOnConflict?: boolean }
  ) {
    const client = await this.connect()
    const supportsExternal =
      typeof client.supports === "function"
        ? client.supports("external_sessions")
        : false
    if (
      !supportsExternal ||
      typeof client.importExternalSessions !== "function"
    ) {
      return { sessions: [], skipped: [] }
    }
    const result = await client.importExternalSessions(items, options)
    for (const info of result.sessions) {
      this.sessionInfoCache.set(info.session_id, info)
      if (info.working_dir) {
        this.sessionWorkingDirs.set(info.session_id, info.working_dir)
      }
      // Evict any idle pooled socket for a newly imported / re-synced session
      // so the next attachSession / getHistory re-attaches cleanly and loads
      // fresh history from disk instead of serving stale in-memory turns.
      this.unpinSession(info.session_id)
      if (evictPooledSession(this.pool, info.session_id)) {
        if (this.attachedSessionId === info.session_id) {
          this.attachedSessionId = null
        }
      }
    }
    return result
  }

  async createSession(
    workingDir: string,
    title?: string
  ): Promise<SessionInfo> {
    return this.runSerialized(async () => {
      this.activeWorkingDir = workingDir
      let client = await this.connect(workingDir)
      // In the RayuCode Harness protocol, a socket connection binds its
      // provisional session on the first `create_session` subscribe. Open a
      // fresh session socket without closing previous session sockets so
      // background streams keep running uninterrupted.
      if (
        this.attachedSessionId !== null ||
        this.pool.size() > 0 ||
        this.claimingClients.has(client)
      ) {
        client = await this.dialSessionSocket()
      }
      this.claimingClients.add(client)
      let info: SessionInfo
      try {
        info = await client.createSession({ workingDir })
      } finally {
        this.claimingClients.delete(client)
      }
      this.client = client
      this.attachedSessionId = info.session_id
      this.sessionWorkingDirs.set(
        info.session_id,
        info.working_dir || workingDir
      )
      this.registerSessionClient(info.session_id, client)
      const normalizedTitle = title?.trim()
      let renamed = false
      await Promise.allSettled([
        this.syncSessionTools(client, info.session_id),
        this.syncDesiredPermissionMode(client, info.session_id),
        normalizedTitle
          ? client
              .renameSession(info.session_id, normalizedTitle)
              .then(() => {
                renamed = true
              })
          : Promise.resolve(),
      ])
      if (normalizedTitle && renamed) {
        const renamedInfo: SessionInfo = {
          ...info,
          title: normalizedTitle,
        }
        this.sessionInfoCache.set(info.session_id, renamedInfo)
        return renamedInfo
      }
      this.sessionInfoCache.set(info.session_id, info)
      return info
    })
  }

  async attachSession(rawSessionId: string): Promise<SessionInfo> {
    const sessionId = await this.resolveAttachableSessionId(rawSessionId)
    return this.runForSession(sessionId, async () => {
      const pooled = this.pool.get(sessionId)
      if (pooled) {
        this.client = pooled
        this.attachedSessionId = sessionId
        this.registerSessionClient(sessionId, pooled)
        if (!this.configuredToolSessions.has(sessionId)) {
          await this.syncSessionTools(pooled, sessionId)
        }
        await this.syncDesiredPermissionMode(pooled, sessionId)
        const cached = this.sessionInfoCache.get(sessionId)
        if (cached) {
          const isActive = this.pool
            .getActiveTurnSessionIds()
            .includes(sessionId)
          const resolved: SessionInfo = isActive
            ? { ...cached, status: "running" }
            : cached.status === "running" || cached.status === "processing"
              ? { ...cached, status: "idle" }
              : cached
          if (resolved !== cached) {
            this.sessionInfoCache.set(sessionId, resolved)
          }
          if (isActive) {
            this.pool.markTurnActive(resolved.session_id)
            this.emit("harness-event", {
              v: 1,
              ev: "session_status",
              session_id: resolved.session_id,
              status: "running",
            } as unknown as ServerFrame)
          }
          return resolved
        }
        const list = await pooled
          .listSessions({ includeArchived: true, limit: 100 })
          .catch(() => [])
        const matched = list.find((s) => s.session_id === sessionId)
        if (matched) {
          this.sessionInfoCache.set(matched.session_id, matched)
          if (matched.status === "running" || matched.status === "processing") {
            this.pool.markTurnActive(matched.session_id)
            this.emit("harness-event", {
              v: 1,
              ev: "session_status",
              session_id: matched.session_id,
              status: "running",
            } as unknown as ServerFrame)
          }
          return matched
        }
        const attached = await pooled.attachSession(sessionId)
        this.sessionInfoCache.set(attached.session_id, attached)
        this.registerSessionClient(attached.session_id, pooled)
        if (attached.status === "running" || attached.status === "processing") {
          this.pool.markTurnActive(attached.session_id)
          this.emit("harness-event", {
            v: 1,
            ev: "session_status",
            session_id: attached.session_id,
            status: "running",
          } as unknown as ServerFrame)
        }
        return attached
      }

      const client = await this.connect()
      if (this.attachedSessionId === sessionId) {
        this.registerSessionClient(sessionId, client)
        if (!this.configuredToolSessions.has(sessionId)) {
          await this.syncSessionTools(client, sessionId)
        }
        await this.syncDesiredPermissionMode(client, sessionId)
        const cached = this.sessionInfoCache.get(sessionId)
        if (cached) {
          const isActive = this.pool
            .getActiveTurnSessionIds()
            .includes(sessionId)
          const resolved: SessionInfo = isActive
            ? { ...cached, status: "running" }
            : cached.status === "running" || cached.status === "processing"
              ? { ...cached, status: "idle" }
              : cached
          if (resolved !== cached) {
            this.sessionInfoCache.set(sessionId, resolved)
          }
          if (isActive) {
            this.pool.markTurnActive(resolved.session_id)
            this.emit("harness-event", {
              v: 1,
              ev: "session_status",
              session_id: resolved.session_id,
              status: "running",
            } as unknown as ServerFrame)
          }
          return resolved
        }
        const list = await client
          .listSessions({ includeArchived: true, limit: 100 })
          .catch(() => [])
        const matched = list.find((s) => s.session_id === sessionId)
        if (matched) {
          this.sessionInfoCache.set(matched.session_id, matched)
          if (matched.status === "running" || matched.status === "processing") {
            this.pool.markTurnActive(matched.session_id)
            this.emit("harness-event", {
              v: 1,
              ev: "session_status",
              session_id: matched.session_id,
              status: "running",
            } as unknown as ServerFrame)
          }
          return matched
        }
      }
      const opened = await this.openSession(client, sessionId)
      await Promise.allSettled([
        this.syncSessionTools(opened.client, opened.info.session_id),
        this.syncDesiredPermissionMode(opened.client, opened.info.session_id),
      ])
      return opened.info
    })
  }

  async forkSession(
    sessionId: string,
    options?: { upToMessageIndex?: number; upToMessageId?: string }
  ): Promise<SessionInfo> {
    return this.runSerialized(async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      const forked = await client.forkSession(sessionId, options)
      if (forked.working_dir) {
        this.sessionWorkingDirs.set(forked.session_id, forked.working_dir)
      }
      return forked
    })
  }

  async runSessionSlashRequest(sessionId: string, request: SessionSlashRequest) {
    if (request.req === "fork_session") return this.forkSession(sessionId)
    if (request.req === "rename_session") {
      await this.renameSession(sessionId, request.title)
      return
    }
    if (request.req === "clear") {
      const replacement = await this.runSerialized(async () => {
        await this.connect()
        const client = await this.dialSessionSocket()
        try {
          const source = await client.attachSession(sessionId)
          const id = await clearAttachedSession(client, sessionId)
          const workingDir = source.working_dir ?? this.sessionWorkingDirs.get(sessionId)
          if (workingDir) this.sessionWorkingDirs.set(id, workingDir)
          this.registerSessionClient(id, client)
          return { id, workingDir }
        } catch (error) {
          await client.close()
          throw error
        }
      })
      const attached = await this.attachSession(replacement.id)
      return { ...attached, working_dir: attached.working_dir ?? replacement.workingDir }
    }
    await this.runSerialized(async () => {
      const client = await this.ensureAttached(await this.connect(), sessionId)
      if (request.req === "rewind") await client.rewind(sessionId, request.message_index)
      else await client.setSessionSaved(sessionId, true, request.label)
    })
  }

  async setSessionSaved(
    sessionId: string,
    saved: boolean,
    label?: string
  ): Promise<void> {
    return this.runSerialized(async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      await client.setSessionSaved(sessionId, saved, label)
    })
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    return this.runSerialized(async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      await client.renameSession(sessionId, title)
      const cached = this.sessionInfoCache.get(sessionId)
      if (cached) {
        this.sessionInfoCache.set(sessionId, { ...cached, title })
      }
    })
  }

  async archiveSession(sessionId: string): Promise<void> {
    const client = await this.connect()
    await client.archiveSession(sessionId)
    this.sessionInfoCache.delete(sessionId)
  }

  async restoreSession(sessionId: string): Promise<void> {
    const client = await this.connect()
    await client.restoreSession(sessionId)
    this.sessionInfoCache.delete(sessionId)
  }

  /**
   * A window that asks for another chat meanwhile no longer needs this one, so
   * the request is given up. `requester` tells the windows apart.
   */
  async getHistory(
    rawSessionId: string,
    requester = ""
  ): Promise<{
    messages: HistoryMessage[]
    images: RenderedImage[]
    superseded?: boolean
  }> {
    const sessionId = await this.resolveAttachableSessionId(rawSessionId)
    this.latestHistoryRequest.set(requester, sessionId)
    const isSuperseded = () => this.latestHistoryRequest.get(requester) !== sessionId
    // Fast path: when this session already owns a pooled socket, read history
    // directly on it without blocking or being blocked by the global serialized
    // control queue (prevents multi-MB history reads from cascading timeouts).
    const pooled = this.pool.get(sessionId)
    if (pooled) {
      return this.readHistory(pooled, sessionId)
    }
    return this.runForSession(sessionId, async () => {
      if (isSuperseded()) {
        return { messages: [], images: [], superseded: true }
      }
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId, {
        deferPostAttachSync: true,
      })
      if (isSuperseded()) {
        return { messages: [], images: [], superseded: true }
      }
      return this.readHistory(client, sessionId)
    })
  }

  /** Which of these chats are gone: deleted, or moved to the archive. */
  async findGoneSessions(sessionIds: readonly string[]): Promise<string[]> {
    const client = await this.connect()
    const listed = new Map(
      (await client.listSessions({ includeArchived: true, limit: 200 })).map((info) => [
        info.session_id,
        Boolean(info.archived),
      ])
    )
    const gone = await Promise.all(
      sessionIds.map(async (sessionId) => {
        const archived = listed.get(sessionId)
        if (archived !== undefined) return archived
        // The list ends after the newest chats. Ask for an older one by name. The
        // engine has no messages of a chat that it does not know.
        try {
          return (await client.peekSession(sessionId, 1)).length === 0
        } catch (err) {
          return extractHarnessErrorCode(err) === "unknown_session"
        }
      })
    )
    return sessionIds.filter((_, index) => gone[index])
  }

  private async readHistory(
    client: RayucodeClient,
    sessionId: string
  ): Promise<{ messages: HistoryMessage[]; images: RenderedImage[] }> {
    const history = await client.getHistoryWithImages(sessionId)
    this.turnRecovery.read(sessionId, history.messages)
    return history
  }

  /**
   * Fetch a bounded tail-first or older history page when the connected bridge
   * advertises `history_pagination` (protocol v1.20+), falling back seamlessly
   * to full history on older engines.
   */
  async getHistoryPage(
    rawSessionId: string,
    options: { limit?: number; beforeIndex?: number } = {}
  ): Promise<{
    messages: HistoryMessage[]
    images: RenderedImage[]
    hasMore: boolean
    nextBeforeIndex?: number
    totalMessages?: number
  }> {
    const sessionId = await this.resolveAttachableSessionId(rawSessionId)
    const runOnClient = async (client: RayucodeClient) => {
      const supportsPaging =
        typeof client.supports === "function" &&
        client.supports("history_pagination")
      if (
        supportsPaging &&
        (options.limit !== undefined || options.beforeIndex !== undefined)
      ) {
        const pageClient = client as RayucodeClient & {
          getHistoryPage?: (
            sid: string,
            opts?: { limit?: number; beforeIndex?: number }
          ) => Promise<{
            messages: HistoryMessage[]
            images: RenderedImage[]
            hasMore: boolean
            nextBeforeIndex?: number
            totalMessages?: number
          }>
        }
        if (typeof pageClient.getHistoryPage === "function") {
          return pageClient.getHistoryPage(sessionId, options)
        }
        const frame = (await client.request({
          req: "get_history",
          session_id: sessionId,
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.beforeIndex !== undefined
            ? { before_index: options.beforeIndex }
            : {}),
        } as unknown as Parameters<RayucodeClient["request"]>[0])) as unknown as {
          ev?: string
          messages?: HistoryMessage[]
          images?: RenderedImage[]
          has_more?: boolean
          next_before_index?: number
          total_messages?: number
        }
        if (frame.ev === "history") {
          return {
            messages: frame.messages ?? [],
            images: frame.images ?? [],
            hasMore: Boolean(frame.has_more),
            nextBeforeIndex: frame.next_before_index,
            totalMessages: frame.total_messages,
          }
        }
      }
      const full = await client.getHistoryWithImages(sessionId)
      return {
        messages: full.messages,
        images: full.images,
        hasMore: false,
      }
    }

    const pooled = this.pool.get(sessionId)
    if (pooled) {
      return runOnClient(pooled)
    }
    return this.runForSession(sessionId, async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId, {
        deferPostAttachSync: true,
      })
      return runOnClient(client)
    })
  }

  async sendMessage(
    sessionId: string,
    content: string,
    images?: ImageAttachment[]
  ): Promise<void> {
    // Until the message is on its way, every step may be repeated.
    const isOnItsWay = { current: false }
    const { recovery } = await runAgainWhenBack(
      () => this.deliverMessage(sessionId, content, images, isOnItsWay),
      (error) => !isOnItsWay.current && isDisconnected(error)
    )
    await recovery
  }

  private async deliverMessage(
    sessionId: string,
    content: string,
    images: ImageAttachment[] | undefined,
    isOnItsWay: { current: boolean }
  ): Promise<{ recovery?: Promise<void> }> {
    return this.runForSession(sessionId, async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      const desiredMode =
        this.pendingPermissionSync.get(sessionId) ??
        this.desiredPermissionModeBySession.get(sessionId)
      if (
        desiredMode &&
        this.syncedPermissionModeBySession.get(sessionId) !== desiredMode
      ) {
        const supportsModes =
          typeof client.supports !== "function" ||
          !Array.isArray(client.capabilities) ||
          client.capabilities.length === 0 ||
          client.supports("permission_modes") ||
          client.supports("permissions")
        if (supportsModes) {
          const modeRes = await this.sendPermissionModeToClient(
            client,
            sessionId,
            desiredMode
          )
          if (!modeRes.ok) {
            throw new Error(
              modeRes.error ??
                `RayuCode core rejected permission mode '${desiredMode}'`
            )
          }
        } else if (desiredMode !== "default") {
          throw new Error("The engine cannot apply this permission mode.")
        }
      }
      const trimmed = content.trim()
      const finalContent =
        trimmed.length > 0 ? content : "Analyze the attached image(s)."
      isOnItsWay.current = true
      const note = this.turnRecovery.sent(sessionId, {
        text: finalContent,
        ...(images && images.length > 0 ? { images } : {}),
      })
      this.pool.markTurnActive(sessionId)
      try {
        if (note) {
          await client.sendMessageWithReminder(sessionId, finalContent, images ?? [], note, {
            waitForAccept: true,
          })
        } else {
          await client.sendMessage(sessionId, finalContent, {
            waitForAccept: true,
            ...(images && images.length > 0 ? { images } : {}),
          })
        }
      } catch (err) {
        this.pool.markTurnSettled(sessionId)
        const recovery = isDisconnected(err) ? this.turnRecovery.recover(sessionId) : undefined
        if (!recovery) throw err
        // Not awaited here: it needs this chat, which is ours until we return.
        return { recovery }
      }
      return {}
    })
  }

  private async resolveSessionTarget(
    sessionId: string
  ): Promise<RayucodeClient> {
    const pooled = this.pool.get(sessionId)
    if (pooled) {
      return pooled
    }
    if (this.client && this.attachedSessionId === sessionId) {
      return this.client
    }
    return this.runSerialized(async () => {
      const base = await this.connect()
      return this.ensureAttached(base, sessionId, {
        deferPostAttachSync: true,
      })
    })
  }

  async softInterrupt(
    sessionId: string,
    content: string,
    options?: {
      urgent?: boolean
      clientId?: string
      images?: ImageAttachment[]
    }
  ): Promise<{ ok: boolean; error?: string; code?: string }> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return {
        ok: false,
        code: "unsupported",
        error: "Live steer requires an active daemon session.",
      }
    }
    const trimmed = content.trim()
    const images = options?.images
    if (!trimmed && (!images || images.length === 0)) {
      return { ok: false, error: "Steer content cannot be empty." }
    }
    const finalContent =
      trimmed.length > 0 ? content : "Analyze the attached image(s)."
    const urgent = Boolean(options?.urgent)
    const clientId = options?.clientId

    try {
      const target = await this.resolveSessionTarget(sessionId)
      this.pool.markTurnActive(sessionId)
      if (typeof target.softInterruptWithId === "function") {
        const options = {
          urgent,
          ...(clientId ? { clientId } : {}),
          ...(images && images.length > 0 ? { images } : {}),
        }
        await this.turnRecovery.steer(sessionId, { text: finalContent, ...options }, () =>
          target.softInterruptWithId(sessionId, finalContent, options)
        )
      } else if (
        images &&
        images.length > 0 &&
        typeof target.softInterruptWithImages === "function"
      ) {
        await target.softInterruptWithImages(
          sessionId,
          finalContent,
          images,
          urgent
        )
      } else {
        await target.softInterrupt(sessionId, finalContent, urgent)
      }
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        code: extractHarnessErrorCode(err),
      }
    }
  }

  async cancelSoftInterrupts(
    sessionId: string,
    interruptId?: string
  ): Promise<{ ok: boolean; cancelled?: boolean; error?: string; code?: string }> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return { ok: true, cancelled: true }
    }
    try {
      const target = await this.resolveSessionTarget(sessionId)
      if (
        interruptId &&
        typeof target.cancelSoftInterrupt === "function" &&
        (typeof target.supports !== "function" ||
          !Array.isArray(target.capabilities) ||
          target.capabilities.length === 0 ||
          target.supports("soft_interrupt_ids"))
      ) {
        this.turnRecovery.unsteer(sessionId, interruptId)
        const cancelled = await target.cancelSoftInterrupt(
          sessionId,
          interruptId
        )
        return { ok: true, cancelled }
      }
      this.turnRecovery.unsteer(sessionId)
      await target.cancelSoftInterrupts(sessionId)
      return { ok: true, cancelled: true }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        code: extractHarnessErrorCode(err),
      }
    }
  }

  async cancel(sessionId: string): Promise<void> {
    this.turnRecovery.stopped(sessionId)
    const target = await this.resolveSessionTarget(sessionId)
    this.pool.markTurnSettled(sessionId)
    await target.cancel(sessionId)
  }

  async respondToPermission(
    sessionId: string,
    requestId: string,
    decision: PermissionDecision
  ): Promise<void> {
    const target = await this.resolveSessionTarget(sessionId)
    this.openPermissions.close(sessionId, requestId)
    this.pool.markPermissionPending(sessionId, this.openPermissions.has(sessionId))
    await target.respondToPermission(sessionId, requestId, decision)
  }

  /** The engine denies open questions when the connection of their chat closes. */
  private closePermissions(sessionId: string): void {
    for (const requestId of this.openPermissions.forget(sessionId)) {
      this.emit("harness-event", {
        ev: "permission_resolved",
        session_id: sessionId,
        request_id: requestId,
        decision: "deny",
      } as unknown as ServerFrame)
    }
  }

  /**
   * The pool may close the connection of a chat that is idle, and the engine
   * then denies its open questions. At the end of a turn the pool forgets
   * these, but the agents of the chat still wait for their answers.
   */
  private followPermissions(sessionId: string, frame: HarnessFrameLike): void {
    const requestId = typeof frame.request_id === "string" ? frame.request_id.trim() : ""
    if (frame.ev === "permission_request") {
      this.openPermissions.ask(sessionId, requestId, String(frame.description ?? ""))
    } else if (frame.ev === "permission_resolved") {
      this.openPermissions.close(sessionId, requestId)
    } else if (
      frame.ev === "turn_done" ||
      frame.ev === "turn_stopped" ||
      frame.ev === "turn_aborted" ||
      (frame.ev === "error" && frame.reply_to === undefined)
    ) {
      this.openPermissions.endTurn(sessionId)
    }
    if (this.openPermissions.has(sessionId)) {
      this.pool.markPermissionPending(sessionId, true)
    }
  }

  async respondToQuestion(
    sessionId: string,
    requestId: string,
    response: Record<string, unknown>
  ): Promise<void> {
    const target = await this.resolveSessionTarget(sessionId)
    await target.respondToQuestion(sessionId, requestId, response)
  }

  async setPermissionMode(
    sessionId: string,
    mode: PermissionModeId
  ): Promise<{ ok: boolean; error?: string }> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return { ok: true }
    }
    this.desiredPermissionModeBySession.set(sessionId, mode)
    const pooled = this.pool.get(sessionId)
    if (pooled) {
      if (this.syncedPermissionModeBySession.get(sessionId) === mode) {
        return { ok: true }
      }
      return this.sendPermissionModeToClient(pooled, sessionId, mode)
    }
    if (!this.client) {
      return { ok: true }
    }
    if (this.syncedPermissionModeBySession.get(sessionId) === mode) {
      return { ok: true }
    }
    if (this.attachedSessionId === sessionId) {
      return this.sendPermissionModeToClient(this.client, sessionId, mode)
    }
    return this.runForSession(sessionId, async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      return this.sendPermissionModeToClient(client, sessionId, mode)
    })
  }

  async getRuntimeInfo(sessionId: string): Promise<RuntimeInfo> {
    return this.runForSession(sessionId, async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      return client.getRuntimeInfo(sessionId)
    })
  }

  async listModels(
    sessionId: string
  ): Promise<{ models: string[]; current?: string }> {
    return this.runForSession(sessionId, async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      return client.listModels(sessionId)
    })
  }

  async setModel(
    sessionId: string,
    model: string
  ): Promise<{ ok: boolean; error?: string; code?: string }> {
    if (!sessionId || sessionId.startsWith("ses_")) return { ok: true }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        client = await this.ensureAttached(client, sessionId)
        await client.setModel(sessionId, model)
        return { ok: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = extractHarnessErrorCode(err)
        return { ok: false, error: msg, code }
      }
    })
  }

  async setReasoningEffort(
    sessionId: string,
    effort: string
  ): Promise<{ ok: boolean; error?: string; code?: string }> {
    if (!sessionId || sessionId.startsWith("ses_")) return { ok: true }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        client = await this.ensureAttached(client, sessionId)
        await client.setReasoningEffort(sessionId, effort)
        return { ok: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = extractHarnessErrorCode(err)
        return { ok: false, error: msg, code }
      }
    })
  }

  /** `instructions` is what the summary has to keep. */
  async compact(sessionId: string, instructions?: string): Promise<{
    ok: boolean
    message?: string
    error?: string
    code?: string
    /** `compaction_ended` will tell how it ended. */
    outcomeFollows?: boolean
  }> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return { ok: false, error: "No active daemon session to compact." }
    }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        client = await this.ensureAttached(client, sessionId)
        const message = await compactSession(client, sessionId, instructions)
        const outcomeFollows =
          typeof client.supports === "function" &&
          client.supports("compaction_outcome_v1")
        return { ok: true, message, outcomeFollows }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = extractHarnessErrorCode(err)
        return { ok: false, error: msg, code }
      }
    })
  }

  async getCapabilities(
    sessionId?: string
  ): Promise<CapabilitiesPayload | null> {
    return this.runSerialized(async () => {
      try {
        const client = await this.connect()
        if (typeof client.getCapabilities !== "function") {
          return null
        }
        return await client.getCapabilities(sessionId)
      } catch (err) {
        const code = extractHarnessErrorCode(err)
        if (code === "unsupported" || code === "unknown_request") {
          return null
        }
        throw err
      }
    })
  }

  async getConfig(sections?: string[]): Promise<ConfigStatePayload | null> {
    return this.runSerialized(async () => {
      try {
        const client = await this.connect()
        if (typeof client.getConfig !== "function") {
          return null
        }
        return await client.getConfig(sections)
      } catch (err) {
        const code = extractHarnessErrorCode(err)
        if (code === "unsupported" || code === "unknown_request") {
          return null
        }
        throw err
      }
    })
  }

  async patchConfig(patch: Record<string, unknown>): Promise<{
    ok: boolean
    state?: ConfigStatePayload
    error?: string
    code?: string
  }> {
    return this.runSerialized(async () => {
      try {
        const client = await this.connect()
        if (typeof client.patchConfig !== "function") {
          return {
            ok: false,
            code: "unsupported",
            error: "Daemon client does not support config_v1.",
          }
        }
        const state = await client.patchConfig(patch)
        return { ok: true, state }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = extractHarnessErrorCode(err)
        return { ok: false, error: msg, code }
      }
    })
  }

  async readFile(sessionId: string, filePath: string): Promise<FileContent> {
    return this.runSerialized(async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId, {
        deferPostAttachSync: true,
      })
      return client.readFile(sessionId, filePath)
    })
  }

  async runtimeCommand(
    sessionId: string,
    command: RuntimeCommand,
    args: string[] = []
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }> {
    return this.runSerialized(async () => {
      let client = await this.connect()
      client = await this.ensureAttached(client, sessionId)
      return client.runtimeCommand(sessionId, command, args)
    })
  }

  async runGlobalRuntimeCommand(
    command: RuntimeCommand,
    args: string[] = [],
    workingDir?: string
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }> {
    const client = await this.connect(workingDir)
    const supportsGlobal =
      typeof client.globalRuntimeCommand === "function" &&
      (typeof client.supports !== "function" ||
        !Array.isArray(client.capabilities) ||
        client.capabilities.length === 0 ||
        client.supports("global_runtime_commands"))
    if (supportsGlobal) {
      return client.globalRuntimeCommand(command, args)
    }

    // Legacy fallback: reuse an existing session only; NEVER create a phantom session.
    let sessionId = this.attachedSessionId
    if (!sessionId) {
      const list = await client.listSessions({
        includeArchived: false,
        limit: 1,
      })
      if (list.length > 0 && list[0]?.session_id) {
        sessionId = list[0].session_id
      }
    }
    if (!sessionId) {
      throw new Error(
        `Daemon does not support global_runtime_commands and has no active session for "${command}".`
      )
    }
    return this.runtimeCommand(sessionId, command, args)
  }

  async runRuntimeCommandOnAnySession(
    command: RuntimeCommand,
    args: string[] = [],
    workingDir?: string
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }> {
    if (GLOBAL_RUNTIME_COMMANDS.has(command)) {
      return this.runGlobalRuntimeCommand(command, args, workingDir)
    }
    const client = await this.connect(workingDir)
    let sessionId = this.attachedSessionId
    if (!sessionId) {
      const list = await client.listSessions({
        includeArchived: false,
        limit: 1,
      })
      if (list.length > 0 && list[0]?.session_id) {
        sessionId = list[0].session_id
      }
    }
    if (!sessionId) {
      throw new Error(
        `No existing session available to run session-scoped command "${command}".`
      )
    }
    return this.runtimeCommand(sessionId, command, args)
  }

  private supportsFileChanges(client: RayucodeClient): boolean {
    if (typeof client.getFileChanges !== "function") {
      return false
    }
    if (
      typeof client.supports === "function" &&
      Array.isArray(client.capabilities) &&
      client.capabilities.length > 0 &&
      !client.supports("file_changes")
    ) {
      return false
    }
    return true
  }

  async getFileChanges(sessionId: string): Promise<FileChangesSnapshot> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return emptyFileChangesSnapshot(sessionId)
    }
    const pooled = this.pool.get(sessionId)
    const activeClient =
      pooled ??
      (this.client && this.attachedSessionId === sessionId ? this.client : null)
    if (activeClient) {
      try {
        if (!this.supportsFileChanges(activeClient)) {
          return emptyFileChangesSnapshot(sessionId)
        }
        return await activeClient.getFileChanges(sessionId)
      } catch {
        return emptyFileChangesSnapshot(sessionId)
      }
    }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        if (!this.supportsFileChanges(client)) {
          return emptyFileChangesSnapshot(sessionId)
        }
        client = await this.ensureAttached(client, sessionId)
        return await client.getFileChanges(sessionId)
      } catch (err) {
        if (isUnsupportedFileChangesError(err)) {
          return emptyFileChangesSnapshot(sessionId)
        }
        return emptyFileChangesSnapshot(sessionId)
      }
    })
  }

  async getFileChangeDiff(
    sessionId: string,
    filePath: string
  ): Promise<FileChangeDiffPayload | null> {
    if (!sessionId || sessionId.startsWith("ses_") || !filePath) {
      return null
    }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        if (!this.supportsFileChanges(client)) {
          return null
        }
        client = await this.ensureAttached(client, sessionId)
        return await client.getFileChangeDiff(sessionId, filePath)
      } catch (err) {
        if (isUnsupportedFileChangesError(err)) {
          return null
        }
        throw err
      }
    })
  }

  async fileChangeAction(
    sessionId: string,
    action: FileChangeActionKind,
    opts?: { path?: string; force?: boolean }
  ): Promise<FileChangeActionResponse> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return {
        ok: false,
        message: "Daemon is not connected",
        conflicts: [],
        snapshot: emptyFileChangesSnapshot(sessionId),
      }
    }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        if (!this.supportsFileChanges(client)) {
          return {
            ok: false,
            message: "Connected daemon does not support file_changes",
            conflicts: [],
            snapshot: emptyFileChangesSnapshot(sessionId),
          }
        }
        client = await this.ensureAttached(client, sessionId)
        const response = await client.fileChangeAction(sessionId, action, opts)
        if (response.snapshot) {
          this.emit("harness-event", {
            ev: "file_changes_state",
            session_id: sessionId,
            snapshot: response.snapshot,
          } as unknown as ServerFrame)
        }
        return response
      } catch (err) {
        if (isUnsupportedFileChangesError(err)) {
          return {
            ok: false,
            message: "Connected daemon does not support file_changes",
            conflicts: [],
            snapshot: emptyFileChangesSnapshot(sessionId),
          }
        }
        throw err
      }
    })
  }

  private supportsTodoState(client: RayucodeClient): boolean {
    if (typeof client.todoState !== "function") {
      return false
    }
    if (
      typeof client.supports === "function" &&
      Array.isArray(client.capabilities) &&
      client.capabilities.length > 0 &&
      !client.supports("todo_state")
    ) {
      return false
    }
    return true
  }

  async getTodos(
    sessionId: string
  ): Promise<{ sessionId: string; todos: SessionTodoItem[] }> {
    if (!sessionId || sessionId.startsWith("ses_")) {
      return { sessionId, todos: [] }
    }
    const pooled = this.pool.get(sessionId)
    const activeClient =
      pooled ??
      (this.client && this.attachedSessionId === sessionId ? this.client : null)
    if (activeClient) {
      try {
        if (!this.supportsTodoState(activeClient)) {
          return {
            sessionId,
            todos: this.todosCacheBySession.get(sessionId) ?? [],
          }
        }
        const snapshot = await activeClient.todoState(sessionId)
        const todos = normalizeTodoItems(snapshot)
        this.todosCacheBySession.set(sessionId, todos)
        return { sessionId, todos }
      } catch {
        // Preserve last known good todos on transient error/timeout rather than wiping UI
        return {
          sessionId,
          todos: this.todosCacheBySession.get(sessionId) ?? [],
        }
      }
    }
    return this.runSerialized(async () => {
      try {
        let client = await this.connect()
        if (!this.supportsTodoState(client)) {
          return {
            sessionId,
            todos: this.todosCacheBySession.get(sessionId) ?? [],
          }
        }
        client = await this.ensureAttached(client, sessionId)
        const snapshot = await client.todoState(sessionId)
        const todos = normalizeTodoItems(snapshot)
        this.todosCacheBySession.set(sessionId, todos)
        return { sessionId, todos }
      } catch {
        return {
          sessionId,
          todos: this.todosCacheBySession.get(sessionId) ?? [],
        }
      }
    })
  }

  private async refreshAndEmitTodos(
    sessionId: string,
    client?: RayucodeClient
  ): Promise<void> {
    if (!sessionId || sessionId.startsWith("ses_")) return
    const seq = (this.todoRefreshSeqBySession.get(sessionId) ?? 0) + 1
    this.todoRefreshSeqBySession.set(sessionId, seq)
    try {
      const targetClient =
        client ??
        this.pool.get(sessionId) ??
        (this.client && this.attachedSessionId === sessionId
          ? this.client
          : null)
      if (!targetClient || !this.supportsTodoState(targetClient)) {
        return
      }
      const snapshot = await targetClient.todoState(sessionId)
      const todos = normalizeTodoItems(snapshot)
      if (this.todoRefreshSeqBySession.get(sessionId) !== seq) return
      this.todosCacheBySession.set(sessionId, todos)
      this.emit("harness-event", {
        ev: "todo_state",
        session_id: sessionId,
        state: { todos },
      } as unknown as ServerFrame)
    } catch {
      // Ignore transient pull failures so we never emit an empty list over live tasks
    }
  }

  async notifyAuthChanged(provider = "rayu"): Promise<void> {
    const canonical = assertRayuProviderId(provider)
    if (!this.connectedToSharedDaemon) {
      syncRayuCredentialsToInstanceHome(getDesktopInstanceHome())
    }
    const clients = new Set<RayucodeClient>()
    if (this.client) clients.add(this.client)
    for (const pooled of listPooledClients(this.pool)) {
      clients.add(pooled)
    }
    if (clients.size === 0) return
    await Promise.allSettled(
      Array.from(clients).flatMap((client) => [
        client.notifyAuthChanged(canonical),
        typeof client.invalidateUsage === "function"
          ? client.invalidateUsage(canonical)
          : Promise.resolve(),
      ])
    )
  }

  async setApiKey(provider: string, apiKey: string): Promise<void> {
    const canonical = assertRayuProviderId(provider)
    if (!this.connectedToSharedDaemon) {
      syncRayuCredentialsToInstanceHome(getDesktopInstanceHome())
    }
    if (!this.client) return
    await this.client.setApiKey(canonical, apiKey)
    if (typeof this.client.invalidateUsage === "function") {
      await this.client.invalidateUsage(canonical).catch(() => {})
    }
  }

  async clearApiKey(provider: string): Promise<void> {
    const canonical = assertRayuProviderId(provider)
    if (!this.connectedToSharedDaemon) {
      syncRayuCredentialsToInstanceHome(getDesktopInstanceHome())
    }
    if (!this.client) return
    await this.client.clearApiKey(canonical)
    if (typeof this.client.invalidateUsage === "function") {
      await this.client.invalidateUsage(canonical).catch(() => {})
    }
  }

  async invoke<T = unknown>(method: string, params?: unknown): Promise<T> {
    const p = (params ?? {}) as Record<string, unknown>
    switch (method) {
      case "sessions.list":
        return (await this.listSessions(Boolean(p.includeArchived), {
          ...(typeof p.includeExternal === "boolean"
            ? { includeExternal: p.includeExternal }
            : {}),
          ...(Array.isArray(p.sources)
            ? { sources: p.sources.map(String) }
            : {}),
        })) as T
      case "sessions.create":
        return (await this.createSession(String(p.workingDir ?? process.cwd()))) as T
      case "sessions.attach":
        return (await this.attachSession(String(p.sessionId))) as T
      case "sessions.fork":
        return (await this.forkSession(String(p.sessionId), {
          upToMessageIndex:
            typeof p.upToMessageIndex === "number"
              ? p.upToMessageIndex
              : undefined,
          upToMessageId:
            typeof p.upToMessageId === "string" ? p.upToMessageId : undefined,
        })) as T
      case "sessions.history":
        return (await this.getHistory(String(p.sessionId))) as T
      case "sessions.findGone":
        return (await this.findGoneSessions(
          Array.isArray(p.sessionIds) ? p.sessionIds.map(String).slice(0, 100) : []
        )) as T
      case "sessions.send":
        await this.sendMessage(
          String(p.sessionId),
          String(p.content),
          Array.isArray(p.images) ? (p.images as ImageAttachment[]) : undefined
        )
        return { ok: true } as T
      case "sessions.softInterrupt":
        return (await this.softInterrupt(
          String(p.sessionId),
          String(p.content ?? ""),
          {
            urgent: Boolean(p.urgent),
            clientId:
              typeof p.clientId === "string" ? p.clientId : undefined,
            images: Array.isArray(p.images)
              ? (p.images as ImageAttachment[])
              : undefined,
          }
        )) as T
      case "sessions.cancelSoftInterrupts":
        return (await this.cancelSoftInterrupts(
          String(p.sessionId),
          typeof p.interruptId === "string" ? p.interruptId : undefined
        )) as T
      case "sessions.cancel":
        await this.cancel(String(p.sessionId))
        return { ok: true } as T
      case "sessions.permission":
        await this.respondToPermission(
          String(p.sessionId),
          String(p.requestId),
          p.decision as PermissionDecision
        )
        return { ok: true } as T
      case "sessions.questionResponse":
        await this.respondToQuestion(
          String(p.sessionId),
          String(p.requestId),
          (p.response ?? {}) as Record<string, unknown>
        )
        return { ok: true } as T
      case "sessions.setPermissionMode":
        return (await this.setPermissionMode(
          String(p.sessionId),
          p.mode as PermissionModeId
        )) as T
      case "models.runtimeInfo":
        return (await this.getRuntimeInfo(String(p.sessionId))) as T
      case "models.list":
        return (await this.listModels(String(p.sessionId))) as T
      case "models.setModel":
        return (await this.setModel(String(p.sessionId), String(p.model))) as T
      case "models.setEffort":
        return (await this.setReasoningEffort(
          String(p.sessionId),
          String(p.effort)
        )) as T
      case "sessions.compact":
        return (await this.compact(
          String(p.sessionId),
          typeof p.instructions === "string" ? p.instructions : undefined
        )) as T
      case "capabilities.get":
        return (await this.getCapabilities(
          typeof p.sessionId === "string" ? p.sessionId : undefined
        )) as T
      case "config.get":
        return (await this.getConfig(
          Array.isArray(p.sections) ? p.sections.map(String) : undefined
        )) as T
      case "config.patch":
        return (await this.patchConfig(
          (p.patch ?? {}) as Record<string, unknown>
        )) as T
      case "runtime.command":
        return (await this.runtimeCommand(
          String(p.sessionId),
          p.command as RuntimeCommand,
          Array.isArray(p.args) ? p.args.map(String) : []
        )) as T
      case "runtime.globalCommand":
        return (await this.runGlobalRuntimeCommand(
          p.command as RuntimeCommand,
          Array.isArray(p.args) ? p.args.map(String) : []
        )) as T
      case "fileChanges.get":
        return (await this.getFileChanges(String(p.sessionId))) as T
      case "fileChanges.diff":
        return (await this.getFileChangeDiff(
          String(p.sessionId),
          String(p.path)
        )) as T
      case "fileChanges.action":
        return (await this.fileChangeAction(
          String(p.sessionId),
          p.action as FileChangeActionKind,
          {
            path: typeof p.path === "string" ? p.path : undefined,
            force: typeof p.force === "boolean" ? p.force : undefined,
          }
        )) as T
      case "todos.get":
        return (await this.getTodos(String(p.sessionId))) as T
      default:
        return { ok: false, error: `Unsupported daemon invoke method: ${method}` } as T
    }
  }

  /**
   * True when quitting stops the engine and every running turn with it. The
   * shared daemon outlives Desktop, so its turns keep running after quit.
   */
  /** An update also stops an engine of this app that an earlier start left running. */
  stopsEngineOnQuit(options?: { updating?: boolean }): boolean {
    return (
      !this.connectedToSharedDaemon &&
      (this.ownsLaunchedDaemon || Boolean(options?.updating))
    )
  }

  async shutdown(options?: { stopExternalDesktopInstance?: boolean }): Promise<void> {
    this.shuttingDown = true
    this.windowsBlock.clear()
    this.stopEngineAutoUpdater()
    this.stopPendingUpgradeRetryTimer()
    this.reconnectLoop.reset()
    const wasOnSharedDaemon = this.connectedToSharedDaemon
    const extraClients = new Set<RayucodeClient>()
    if (this.client && !this.pool.isClientBound(this.client)) {
      extraClients.add(this.client)
    }
    const ownedLauncher =
      !wasOnSharedDaemon && this.ownsLaunchedDaemon ? this.launchedClient : null
    if (
      this.launchedClient &&
      !this.pool.isClientBound(this.launchedClient) &&
      this.launchedClient !== ownedLauncher
    ) {
      extraClients.add(this.launchedClient)
    }
    this.client = null
    this.launchedClient = null
    this.ownsLaunchedDaemon = false
    this.connectedToSharedDaemon = false
    this.attachedSessionId = null
    this.knownSessionIds.clear()
    this.configuredToolSessions.clear()
    this.sessionWorkingDirs.clear()
    this.sessionInfoCache.clear()
    this.resolvedExternalSessionIds.clear()
    this.pool.closeAll()
    for (const c of extraClients) {
      try {
        await c.close()
      } catch {
        // ignore client close errors during shutdown
      }
    }
    if (ownedLauncher) {
      try {
        await ownedLauncher.close()
      } catch {
        // ignore owned launcher close errors during shutdown
      }
    }
    // Never terminate the shared daemon/bridge on Desktop shutdown; only stop a
    // legacy isolated desktop-instance daemon if explicitly requested.
    if (options?.stopExternalDesktopInstance && !wasOnSharedDaemon) {
      try {
        await this.stopExternalDesktopInstanceBridgeAndDaemonBestEffort(
          this.resolveBinaryWithSource()?.path,
          getDesktopInstanceHome()
        )
      } catch {
        // best-effort cleanup before Desktop app update overwrites binaries
      }
    }
    this.updateStatus({
      connected: false,
      reconnecting: false,
      socketPath: this.socketPath,
      version: "offline",
      latencyMs: 0,
      mode: "demo",
      lastError: null,
    })
  }

  dispose(): void {
    void this.shutdown()
  }
}
