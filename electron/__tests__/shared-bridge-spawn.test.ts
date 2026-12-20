import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { expect, it, vi } from "vitest"
import { HarnessError, SHARED_DAEMON_CAPABILITY, type RayucodeClient } from "@rayu-dev/rayucode-sdk"
import {
  acquireBridgeSpawnLock,
  requestIdleRuntimeUpgrade,
  resolveBridgeSpawnLockPath,
  spawnSharedApiBridge,
  waitForUpgradedBridge,
} from "../shared/shared-bridge-spawn.js"

it.skipIf(process.platform === "win32")("repairs a listening bridge whose daemon is gone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-bridge-recovery-"))
  const socketPath = path.join(dir, "rayu-api.sock")
  const ready = path.join(dir, "daemon-ready")
  const binary = path.join(dir, "rayu")
  // `rayu api-bridge` starts the native daemon before yielding to a bridge
  // that already owns the API socket.
  fs.writeFileSync(binary, '#!/bin/sh\ntouch "$RAYU_TEST_DAEMON_READY"\necho "another bridge already owns the socket" >&2\n', { mode: 0o700 })
  const listener = net.createServer((socket) => socket.end(fs.existsSync(ready) ? "hello_ok" : ""))
  try {
    await new Promise<void>((resolve, reject) => listener.once("error", reject).listen(socketPath, resolve))
    const dialProbe = (socketPath: string) => new Promise<void>((resolve, reject) => {
      const connection = net.createConnection(socketPath)
      let reply = ""
      connection.on("data", (data) => { reply += data })
      connection.once("error", reject)
      connection.once("end", () => {
        if (reply === "hello_ok") resolve()
        else reject(new Error("Bridge closed the handshake without a daemon"))
      })
    })
    const options = {
      binary, socketPath, dialProbe,
      env: { ...process.env, RAYU_TEST_DAEMON_READY: ready },
      logDir: dir,
      waitTimeoutMs: 1_000,
    }
    await expect(dialProbe(socketPath)).rejects.toThrow("without a daemon")
    await spawnSharedApiBridge(options)
    expect(fs.existsSync(ready)).toBe(true)
    await expect(dialProbe(socketPath)).resolves.toBeUndefined()
    await expect(spawnSharedApiBridge(options)).resolves.toEqual({})
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  }
}, 8_000)

it.skipIf(process.platform === "win32")("takes over startup when the first launcher releases the lock without starting the bridge", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-bridge-takeover-"))
  const socketPath = path.join(dir, "rayu-api.sock")
  const binary = path.join(dir, "rayu")
  const first = acquireBridgeSpawnLock(resolveBridgeSpawnLockPath(socketPath))!
  let listener: net.Server | undefined
  try {
    fs.writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 })
    const spawned = vi.fn(() => {
      listener = net.createServer((socket) => socket.end()).listen(socketPath)
    })
    const recovery = spawnSharedApiBridge({
      binary,
      socketPath,
      logDir: dir,
      waitTimeoutMs: 800,
      onChildSpawned: spawned,
      dialProbe: (target) => new Promise((resolve, reject) => {
        const socket = net.createConnection(target)
        socket.once("connect", () => {
          socket.end()
          resolve()
        })
        socket.once("error", reject)
      }),
    })
    first.release()
    await recovery
    expect(spawned).toHaveBeenCalledOnce()
  } finally {
    first.release()
    const server = listener
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it("never reports the old bridge as the result of the upgrade", async () => {
  vi.useFakeTimers()
  const stale = { server: "rayu-harness-api-bridge/3.0.75", capabilities: [SHARED_DAEMON_CAPABILITY], close: vi.fn().mockResolvedValue(undefined) }
  try {
    const reconnect = waitForUpgradedBridge(
      async () => stale as unknown as RayucodeClient, () => false, "3.0.77", 600
    )
    const result = expect(reconnect).rejects.toThrow("3.0.77")
    await vi.advanceTimersByTimeAsync(600)
    await result
    expect(stale.close).toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it("closes a handshake that eventually finishes after the upgrade deadline", async () => {
  vi.useFakeTimers()
  const client = { server: "rayu-harness-api-bridge/3.0.77", capabilities: [SHARED_DAEMON_CAPABILITY], close: vi.fn().mockResolvedValue(undefined) }
  try {
    const dial = () => new Promise<RayucodeClient>((resolve) => {
      setTimeout(() => resolve(client as unknown as RayucodeClient), 1_000)
    })
    const reconnect = waitForUpgradedBridge(dial, () => false, "3.0.77", 600)
    const result = expect(reconnect).rejects.toThrow("3.0.77")
    await vi.advanceTimersByTimeAsync(600)
    await result
    await vi.advanceTimersByTimeAsync(400)
    expect(client.close).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it("waits for shared daemon capabilities even if the bridge already reports the target version", async () => {
  vi.useFakeTimers()
  const legacy = {
    server: "rayu-harness-api-bridge/3.0.77",
    capabilities: ["product:cli"],
    close: vi.fn().mockResolvedValue(undefined),
  }
  const shared = { ...legacy, capabilities: [SHARED_DAEMON_CAPABILITY], close: vi.fn() }
  try {
    const dial = vi.fn<() => Promise<RayucodeClient>>()
      .mockResolvedValueOnce(legacy as unknown as RayucodeClient)
      .mockResolvedValueOnce(shared as unknown as RayucodeClient)
    const [result] = await Promise.all([
      waitForUpgradedBridge(dial, () => false, "3.0.77", 600),
      vi.advanceTimersByTimeAsync(150),
    ])
    expect(result.client).toBe(shared)
    expect(legacy.close).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

it("keeps the replacement startup lock when the old holder releases its lock", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-bridge-lock-"))
  const lockPath = path.join(dir, "bridge.lock")
  try {
    const stale = acquireBridgeSpawnLock(lockPath)!
    const replacement = acquireBridgeSpawnLock(lockPath, -1)!
    stale.release()
    expect(acquireBridgeSpawnLock(lockPath)).toBeNull()
    replacement.release()
    expect(fs.existsSync(lockPath)).toBe(false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === "win32")(
  "waits for a reloading daemon instead of failing fatally when spawned bridge exits 0 due to lock contention",
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-bridge-reload-contention-"))
    const socketPath = path.join(dir, "rayu-api.sock")
    const binary = path.join(dir, "rayu")
    let daemonReady = false
    // Simulate a spawned bridge that immediately yields with exit 0 because
    // another live api-bridge already owns the socket while `rayu serve` is
    // still finishing its reload.
    fs.writeFileSync(
      binary,
      '#!/bin/sh\necho "harness API bridge: another bridge already owns the socket; exiting" >&2\nexit 0\n',
      { mode: 0o700 },
    )
    const listener = net.createServer((socket) => socket.end(daemonReady ? "hello_ok" : ""))
    let readyTimer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) =>
        listener.once("error", reject).listen(socketPath, resolve),
      )
      readyTimer = setTimeout(() => {
        daemonReady = true
      }, 280)
      const dialProbe = (target: string) =>
        new Promise<void>((resolve, reject) => {
          const connection = net.createConnection(target)
          let reply = ""
          connection.on("data", (data) => {
            reply += data
          })
          connection.once("error", reject)
          connection.once("end", () => {
            if (reply === "hello_ok") resolve()
            else reject(new Error("Bridge closed the handshake while daemon was reloading"))
          })
        })
      await expect(
        spawnSharedApiBridge({
          binary,
          socketPath,
          dialProbe,
          logDir: dir,
          waitTimeoutMs: 2_000,
        }),
      ).resolves.toBeDefined()
      expect(daemonReady).toBe(true)
    } finally {
      if (readyTimer) clearTimeout(readyTimer)
      await new Promise<void>((resolve) => listener.close(() => resolve()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
  8_000,
)

it("treats premature socket disconnect during requestIdleRuntimeUpgrade as an in-flight upgrade handoff", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-upgrade-disconnect-"))
  const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
  const candidate = path.join(dir, "versions", "3.0.99", binName)
  fs.mkdirSync(path.dirname(candidate), { recursive: true })
  fs.writeFileSync(candidate, "fake-rayu-binary", { mode: 0o700 })
  const client = {
    upgradeRuntime: vi
      .fn()
      .mockRejectedValue(new HarnessError("disconnected", "harness API stream closed")),
  } as unknown as RayucodeClient
  try {
    const res = await requestIdleRuntimeUpgrade(client, candidate, dir)
    expect(res.status).toBe("upgrading")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
