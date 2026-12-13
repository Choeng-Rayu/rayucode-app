import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { expect, it, vi } from "vitest"
import type { RayucodeClient } from "@rayu-dev/rayucode-sdk"
import { spawnSharedApiBridge, waitForUpgradedBridge } from "../shared/shared-bridge-spawn.js"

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

it("never reports the old bridge as the result of the upgrade", async () => {
  vi.useFakeTimers()
  const stale = { server: "rayu-harness-api-bridge/3.0.75", close: vi.fn().mockResolvedValue(undefined) }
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
  const client = { server: "rayu-harness-api-bridge/3.0.77", close: vi.fn().mockResolvedValue(undefined) }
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
