import { spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  SHARED_DAEMON_CAPABILITY,
  UPGRADE_RUNTIME_CAPABILITY,
  type RayucodeClient,
} from "@rayu-dev/rayucode-sdk"
import {
  findBridgePidsForSocket,
  formatWindowsApplicationControlMessage,
  isBridgeEndpointListening,
  isProcessAlive,
  isWindowsApplicationControlError,
  terminatePidsBestEffort,
} from "./bridge-process-cleanup.js"
import {
  compareReleaseVersions,
  isValidReleaseTag,
  prepareRuntimeUpgradeCandidate,
  resolveSharedEngineStoreDir,
} from "./engine-binary-installer.js"

export function extractEngineSemver(raw?: string): string | undefined {
  const match = /(?:^|[\s/])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(raw?.trim() ?? "")
  return match?.[1]
}

export function supportsIdleRuntimeUpgrade(client: RayucodeClient): boolean {
  return Array.isArray(client.capabilities) &&
    client.capabilities.includes(UPGRADE_RUNTIME_CAPABILITY) &&
    typeof client.upgradeRuntime === "function"
}

export function isUpgradeStreamDisconnectError(err: unknown): boolean {
  const code =
    err &&
    typeof err === "object" &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
      ? (err as { code: string }).code
      : undefined
  if (
    code === "disconnected" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "EOF"
  ) {
    return true
  }
  const message = err instanceof Error ? err.message : String(err ?? "")
  return /stream closed|connection closed|socket closed|disconnected|ECONNRESET|EPIPE|broken pipe/i.test(
    message
  )
}

export async function requestIdleRuntimeUpgrade(
  client: RayucodeClient,
  binaryPath: string,
  storageDir = resolveSharedEngineStoreDir(),
) {
  const candidate = await prepareRuntimeUpgradeCandidate(binaryPath, { storageDir })
  try {
    return await client.upgradeRuntime(candidate)
  } catch (err) {
    // Older `rayu api-bridge` releases can exec() / exit immediately after
    // accepting `upgrade_runtime` before flushing `UpgradeRuntimeResult`.
    // Treat a mid-request stream disconnect as an in-flight upgrade handoff
    // so callers wait for the replacement bridge instead of failing fatally.
    if (isUpgradeStreamDisconnectError(err)) {
      return {
        status: "upgrading" as const,
        message: "Shared Rayu bridge closed stream during runtime upgrade handoff.",
      }
    }
    throw err
  }
}

function isSharedBridge(client: RayucodeClient): boolean {
  return Array.isArray(client.capabilities) &&
    client.capabilities.includes(SHARED_DAEMON_CAPABILITY)
}

/** A previously shared socket can briefly look legacy while an old daemon restarts. */
export async function requireSharedBridge(client: RayucodeClient): Promise<RayucodeClient> {
  if (isSharedBridge(client)) return client
  await client.close().catch(() => {})
  throw new Error("Bridge did not confirm shared daemon support")
}

export async function waitForUpgradedBridge(
  dial: () => Promise<RayucodeClient>,
  isClosing: () => boolean,
  expectedVersion: string | undefined,
  timeoutMs: number
): Promise<{ client: RayucodeClient; latencyMs: number }> {
  const deadline = Date.now() + timeoutMs
  const target = expectedVersion && isValidReleaseTag(expectedVersion) ? expectedVersion : undefined
  let lastError: unknown
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(timeoutError()), timeoutMs)
  })
  function timeoutError() {
    return new Error(`Timed out waiting for the shared Rayu engine${target ? ` ${target}` : ""}`, { cause: lastError })
  }

  async function poll() {
    while (Date.now() < deadline && !isClosing()) {
      try {
        const startedAt = Date.now()
        const client = await dial()
        const latencyMs = Math.max(1, Date.now() - startedAt)
        const version = extractEngineSemver(client.server)
        const shared = isSharedBridge(client)
        if (shared && Date.now() < deadline && !isClosing() &&
          (!target || (version && compareReleaseVersions(version, target) >= 0))) {
          return { client, latencyMs }
        }
        // A handshake may finish after the overall wait times out.
        await client.close().catch(() => {})
        lastError = new Error(shared
          ? `Bridge reported ${client.server || "an unknown version"}`
          : "Bridge did not confirm shared daemon support")
      } catch (error) {
        lastError = error
      }
      const remaining = deadline - Date.now()
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(150, remaining)))
    }
    if (isClosing()) throw new Error("RayuCode is shutting down.")
    throw timeoutError()
  }

  try {
    return await Promise.race([poll(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export const SHARED_BRIDGE_SPAWN_LOCK_STALE_MS = 60_000
const MALFORMED_LOCK_STALE_MS = 20_000
const MAX_BRIDGE_LOG_BYTES = 512 * 1024
const STDERR_TAIL_BYTES = 4096

export class SharedBridgeLegacyCliError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SharedBridgeLegacyCliError"
  }
}

export class SharedBridgeSpawnError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "SharedBridgeSpawnError"
  }
}

export function isLegacyBridgeCliStderr(stderrText: string): boolean {
  return /unrecognized subcommand.*api-bridge|unknown (?:command|subcommand).*api-bridge|unexpected argument.*api-bridge/i.test(
    stderrText
  )
}

export function isSharedBridgeLockContentionStderr(
  code: number | null,
  stderrText: string
): boolean {
  if (code === 0 && /another bridge already owns\b/i.test(stderrText)) {
    return true
  }
  return /harness API bridge: lock .* is held.*unreachable/i.test(stderrText)
}

/**
 * Canonical cross-product bridge spawn lockfile path shared by Desktop and
 * VS Code so launching both products at the same millisecond never double-spawns
 * `rayu api-bridge` for the same socket.
 */
export function resolveBridgeSpawnLockPath(
  socketPath: string,
  fallbackDir?: string
): string {
  const isWindowsPipe = socketPath.startsWith("\\\\.\\pipe\\")
  if (isWindowsPipe) {
    const hash = crypto
      .createHash("sha256")
      .update(socketPath)
      .digest("hex")
      .slice(0, 12)
    return path.join(
      fallbackDir ?? os.tmpdir(),
      `rayu-api-bridge-${hash}.spawn.lock`
    )
  }
  return `${socketPath}.spawn.lock`
}

interface SpawnLockPayload {
  pid: number
  createdAt: number
  nonce: string
}

function parseLockHolder(raw: string): { pid?: number; nonce?: string; valid: boolean } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: false }
  try {
    const parsed = JSON.parse(trimmed) as Partial<SpawnLockPayload>
    if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      return {
        pid: parsed.pid,
        nonce: typeof parsed.nonce === "string" ? parsed.nonce : undefined,
        valid: true,
      }
    }
  } catch {
    const legacyPid = Number.parseInt(trimmed, 10)
    if (Number.isInteger(legacyPid) && legacyPid > 0) {
      return { pid: legacyPid, valid: true }
    }
  }
  return { valid: false }
}

export interface BridgeSpawnLockHandle {
  lockPath: string
  release: () => void
}

/**
 * Acquire an atomic non-symlink lockfile beside `socketPath` (SEC-7).
 * Reclaims stale locks when the holder PID is dead or older than 60s.
 * Returns `null` when another live process currently holds the spawn lock.
 */
export function acquireBridgeSpawnLock(
  lockPath: string,
  staleMs: number = SHARED_BRIDGE_SPAWN_LOCK_STALE_MS
): BridgeSpawnLockHandle | null {
  const parentDir = path.dirname(lockPath)
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") {
    try {
      const parentStat = fs.lstatSync(parentDir)
      if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        throw new Error(`Refusing symlinked bridge lock directory: ${parentDir}`)
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing symlinked")) {
        throw err
      }
    }
  }

  const nonce = crypto.randomBytes(12).toString("hex")
  const payload: SpawnLockPayload = {
    pid: process.pid,
    createdAt: Date.now(),
    nonce,
  }
  const encoded = `${JSON.stringify(payload)}\n`

  const tryCreate = (): number | undefined => {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600)
      fs.writeFileSync(fd, encoded, "utf8")
      return fd
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      // On Windows, unlinking a lockfile while another process still holds its
      // handle puts the path into STATUS_DELETE_PENDING and openSync("wx")
      // throws EPERM/EACCES instead of EEXIST; treat as contended, not fatal.
      if (
        code === "EEXIST" ||
        (process.platform === "win32" && (code === "EPERM" || code === "EACCES"))
      ) {
        return undefined
      }
      throw err
    }
  }

  let fd = tryCreate()
  if (fd === undefined) {
    try {
      const lstat = fs.lstatSync(lockPath)
      if (lstat.isSymbolicLink()) {
        throw new Error(`Refusing symlinked bridge spawn lock: ${lockPath}`)
      }
      const raw = fs.readFileSync(lockPath, "utf8")
      const holder = parseLockHolder(raw)
      const ageMs = Date.now() - lstat.mtimeMs
      const deadHolder =
        holder.pid !== undefined &&
        holder.pid !== process.pid &&
        !isProcessAlive(holder.pid)
      const stale =
        deadHolder ||
        (!holder.valid && ageMs > MALFORMED_LOCK_STALE_MS) ||
        ageMs > staleMs
      if (stale) {
        fs.unlinkSync(lockPath)
        fd = tryCreate()
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing symlinked")) {
        throw err
      }
      // Lock disappeared or raced with another process; retry create once.
      fd = tryCreate()
    }
  }

  if (fd === undefined) {
    return null
  }

  let released = false
  return {
    lockPath,
    release: () => {
      if (released) return
      released = true
      try {
        fs.closeSync(fd!)
      } catch {
        // ignore
      }
      try {
        const current = parseLockHolder(fs.readFileSync(lockPath, "utf8"))
        if (current.nonce === nonce) {
          fs.unlinkSync(lockPath)
        }
      } catch {
        // already removed
      }
    },
  }
}

/**
 * Environment for spawning the unified shared `rayu api-bridge` (and its
 * auto-started `rayu serve` daemon).
 *
 * Explicitly strips `RAYU_PRODUCT` so a shared engine never inherits a product
 * override from the user's shell — each client identifies itself per connection
 * in `Hello.product`.
 */
export function sharedEngineSpawnEnv(
  extra: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  const deleteEnvKey = (target: NodeJS.ProcessEnv, name: string) => {
    if (process.platform === "win32") {
      const lower = name.toLowerCase()
      for (const existing of Object.keys(target)) {
        if (existing.toLowerCase() === lower) {
          delete target[existing]
        }
      }
      return
    }
    delete target[name]
  }

  const env: NodeJS.ProcessEnv = { ...process.env }
  deleteEnvKey(env, "RAYU_PRODUCT")
  deleteEnvKey(env, "RAYU_NO_AUTO_UPDATE")
  deleteEnvKey(env, "RAYU_DEFERRED_AUTH_BOOTSTRAP")
  env.RAYU_NO_AUTO_UPDATE = "1"
  env.RAYU_DEFERRED_AUTH_BOOTSTRAP = "1"
  for (const [key, value] of Object.entries(extra)) {
    deleteEnvKey(env, key)
    if (value !== undefined) {
      env[key] = value
    }
  }
  return env
}

export function readBridgeLogTailSince(
  logPath: string,
  offsetBefore: number
): string {
  try {
    const stat = fs.statSync(logPath)
    if (stat.size <= offsetBefore) return ""
    const bytesToRead = Math.min(STDERR_TAIL_BYTES, stat.size - offsetBefore)
    const startPos = stat.size - bytesToRead
    const fd = fs.openSync(logPath, "r")
    try {
      const buffer = Buffer.alloc(bytesToRead)
      const read = fs.readSync(fd, buffer, 0, bytesToRead, startPos)
      return buffer.subarray(0, read).toString("utf8").trim()
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ""
  }
}

export interface SpawnSharedBridgeOptions {
  binary: string
  socketPath: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  logDir?: string
  fallbackLockDir?: string
  pidFileDir?: string
  managedVersion?: string
  waitTimeoutMs?: number
  dialProbe: (socketPath: string) => Promise<void>
  log?: (message: string) => void
  onChildSpawned?: (child: ChildProcess) => void
}

async function waitForSharedSocketConnectable(
  socketPath: string,
  dialProbe: (socketPath: string) => Promise<void>,
  timeoutMs: number,
  untilReady?: {
    startupError?: () => Error | null
    tryTakeOver?: () => BridgeSpawnLockHandle | null
  }
): Promise<BridgeSpawnLockHandle | undefined> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    if (process.platform === "win32" || fs.existsSync(socketPath)) {
      try {
        await dialProbe(socketPath)
        return
      } catch (err) {
        lastError = err
      }
    }
    const error = untilReady?.startupError?.()
    if (error) throw error
    const lock = untilReady?.tryTakeOver?.()
    if (lock) return lock
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Timed out waiting for Rayu api-bridge at ${socketPath}`)
}

async function reclaimOrphanedSharedBridgeLock(
  socketPath: string,
  pidFileDir?: string
): Promise<boolean> {
  if (await isBridgeEndpointListening(socketPath)) {
    return false
  }
  const pids = findBridgePidsForSocket(socketPath, {
    pidFilePath: pidFileDir ? path.join(pidFileDir, "api-bridge.pid") : undefined,
  })
  if (pids.length === 0) return false
  await terminatePidsBestEffort(pids, { graceMs: 1_500, hardMs: 1_000 })
  if (process.platform !== "win32") {
    try {
      if (!(await isBridgeEndpointListening(socketPath))) {
        fs.unlinkSync(socketPath)
      }
    } catch {
      // absent
    }
  }
  return true
}

/**
 * Idempotently spawn the shared `rayu --no-update api-bridge --api-socket <socketPath>`
 * under the cross-product spawn lockfile (`SEC-7`), waiting if another product
 * (Desktop or VS Code) is already starting it.
 */
export async function spawnSharedApiBridge(
  options: SpawnSharedBridgeOptions
): Promise<{ pid?: number }> {
  const {
    binary,
    socketPath,
    cwd = os.homedir(),
    env,
    logDir,
    fallbackLockDir,
    pidFileDir,
    managedVersion,
    waitTimeoutMs = 15_000,
    dialProbe,
    log,
    onChildSpawned,
  } = options

  const lockPath = resolveBridgeSpawnLockPath(
    socketPath,
    fallbackLockDir ?? logDir
  )
  let lock = acquireBridgeSpawnLock(lockPath)
  if (!lock) {
    log?.(`Waiting for another process holding ${lockPath} to start api-bridge...`)
    lock = await waitForSharedSocketConnectable(socketPath, dialProbe, Math.min(waitTimeoutMs, 12_000), {
      tryTakeOver: () => acquireBridgeSpawnLock(lockPath),
    }) ?? null
    if (!lock) return {}
  }

  let logFd: number | undefined
  try {
    if (process.platform === "win32" || fs.existsSync(socketPath)) {
      try {
        await dialProbe(socketPath)
        return {}
      } catch {
        // The API socket can outlive its daemon. The Rust launcher starts the
        // daemon first and handles stale API sockets under its listener lock.
      }
    }

    const effectiveLogDir = logDir ?? os.tmpdir()
    fs.mkdirSync(effectiveLogDir, { recursive: true, mode: 0o700 })
    const bridgeLogPath = path.join(effectiveLogDir, "rayu-api-bridge-startup.log")
    try {
      if (
        fs.existsSync(bridgeLogPath) &&
        fs.statSync(bridgeLogPath).size > MAX_BRIDGE_LOG_BYTES
      ) {
        fs.truncateSync(bridgeLogPath, 0)
      }
    } catch {
      // ignore rotation failure
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const offsetBefore = fs.existsSync(bridgeLogPath)
        ? fs.statSync(bridgeLogPath).size
        : 0
      if (logFd !== undefined) {
        try {
          fs.closeSync(logFd)
        } catch {
          // ignore
        }
      }
      logFd = fs.openSync(bridgeLogPath, "a", 0o600)

      log?.(
        `Spawning shared api-bridge: ${binary} --no-update api-bridge --api-socket ${socketPath}`
      )
      let childExitedError: Error | null = null
      let lockContentionDetected = false

      const child = spawn(
        binary,
        ["--no-update", "api-bridge", "--api-socket", socketPath],
        {
          cwd,
          env: env ?? sharedEngineSpawnEnv({ RAYU_API_SOCKET: socketPath }),
          stdio: ["ignore", logFd, logFd],
          detached: true,
          windowsHide: true,
        }
      )
      child.unref()
      onChildSpawned?.(child)

      if (pidFileDir && child.pid) {
        try {
          fs.mkdirSync(pidFileDir, { recursive: true, mode: 0o700 })
          fs.writeFileSync(
            path.join(pidFileDir, "api-bridge.pid"),
            JSON.stringify({
              pid: child.pid,
              socketPath,
              binaryPath: binary,
              version: managedVersion,
            }),
            { encoding: "utf8", mode: 0o600 }
          )
        } catch {
          // best-effort PID metadata
        }
      }

      child.once("exit", (code, signal) => {
        const tail = readBridgeLogTailSince(bridgeLogPath, offsetBefore)
        if (tail) {
          log?.(`Bridge startup stderr/stdout:\n${tail}`)
        }
        log?.(`Bridge process exited (code=${code}, signal=${signal})`)
        lockContentionDetected = isSharedBridgeLockContentionStderr(code, tail)
        if (code === 0 && lockContentionDetected) {
          // Another live api-bridge already owns the socket (for example while
          // `rayu serve` is mid-reload). Keep polling `dialProbe` until the
          // live bridge accepts handshakes instead of tripping a fatal spawn error.
          return
        }
        const suffix = tail ? `: ${tail.split(/\r?\n/).slice(-3).join(" | ")}` : ""
        const baseMessage = `Rayu api-bridge exited before socket became ready (code=${code}, signal=${signal})${suffix}`
        childExitedError = isLegacyBridgeCliStderr(tail)
          ? new SharedBridgeLegacyCliError(baseMessage)
          : new SharedBridgeSpawnError(baseMessage)
      })

      child.once("error", (err) => {
        log?.(`Bridge spawn error: ${err.message}`)
        const message = isWindowsApplicationControlError(err)
          ? formatWindowsApplicationControlMessage("the RayuCode Rust engine (rayu.exe)")
          : `Failed to start Rayu api-bridge (${binary}): ${err.message}`
        childExitedError = new SharedBridgeSpawnError(message, { cause: err })
      })

      try {
        await waitForSharedSocketConnectable(
          socketPath,
          dialProbe,
          waitTimeoutMs,
          { startupError: () => childExitedError }
        )
        return { pid: child.pid }
      } catch (spawnErr) {
        if (
          attempt === 0 &&
          lockContentionDetected &&
          (await reclaimOrphanedSharedBridgeLock(socketPath, pidFileDir))
        ) {
          log?.(
            `Reclaimed orphaned dead-socket bridge lock for ${socketPath}; retrying api-bridge spawn...`
          )
          continue
        }
        throw spawnErr
      }
    }
    return {}
  } finally {
    if (logFd !== undefined) {
      try {
        fs.closeSync(logFd)
      } catch {
        // ignore
      }
    }
    lock.release()
  }
}
