import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  apiSocketPath,
  HarnessError,
  RayucodeClient,
  SHARED_DAEMON_CAPABILITY,
  sharedApiSocketPath,
  UPGRADE_RUNTIME_CAPABILITY,
  type RuntimeCommand,
  type SdkTool,
  type Transport,
} from "@rayu-dev/rayucode-sdk"

import {
  DESKTOP_PRODUCT,
  getDesktopManagedEngineDir,
  hasLeftoverLegacyDesktopInstance,
  hasLocalRayuCredentials,
  RayuDaemonClient,
  resolveLocalRayuBinaryWithMeta,
  syncRayuCredentialsToInstanceHome,
  wrapTransportWithSupportsPermissions,
} from "../daemon-client"
import {
  BundledBinaryIntegrityError,
  resolveSharedEngineStoreDir,
} from "../shared/engine-binary-installer"
import { EngineBlockedError } from "../shared/windows-block"

describe("RayuDaemonClient startup coalescing & reconnecting state", () => {
  const originalEnv = { ...process.env }
  let tmpHome: string

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-daemon-test-"))
    process.env.RAYU_HOME = tmpHome
    process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
    delete process.env.RAYU_API_KEY
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
    fs.rmSync(tmpHome, { recursive: true, force: true })
  })

  it("coalesces concurrent checkConnection/getOrProbeStatus calls to a single launch without sticking reconnecting=true", async () => {
    process.env.RAYU_BINARY = process.execPath
    fs.writeFileSync(
      path.join(tmpHome, "rayu-auth.json"),
      JSON.stringify({ accessToken: "tok", refreshToken: "ref" })
    )

    let connectCount = 0
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockImplementation(async () => {
      connectCount += 1
      if (connectCount === 1) {
        throw new Error("ENOENT: no shared socket")
      }
      return fakeClient
    })

    let resolveSpawn!: () => void
    const spawnSpy = vi.fn(
      () =>
        new Promise<{ pid?: number }>((resolve) => {
          resolveSpawn = () => resolve({ pid: 12345 })
        })
    )

    const customSock = "/tmp/nonexistent-rayu-api.sock"
    const daemon = new RayuDaemonClient(customSock, {
      spawnSharedBridgeImpl: spawnSpy,
    })
    const seenStatuses: Array<{ connected: boolean; reconnecting: boolean }> = []
    daemon.on("status", (s) =>
      seenStatuses.push({ connected: s.connected, reconnecting: s.reconnecting })
    )

    // Simulate main.ts + App.tsx + DaemonBanner.tsx all probing at startup
    const p1 = daemon.checkConnection("/tmp")
    const p2 = daemon.getOrProbeStatus("/tmp")
    const p3 = daemon.getOrProbeStatus("/tmp")

    // Give connect() rejection a tick to enter launchAndConnect()
    await new Promise((r) => setTimeout(r, 15))
    expect(spawnSpy).toHaveBeenCalledTimes(1)

    // Cold startup must NOT flash reconnecting=true banner before ever connecting
    expect(seenStatuses.some((s) => s.reconnecting)).toBe(false)

    resolveSpawn()
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])

    expect(r1.connected).toBe(true)
    expect(r2.connected).toBe(true)
    expect(r3.connected).toBe(true)
    expect(r1.reconnecting).toBe(false)
    expect(r1.socketPath).toBe(customSock)
  })

  it("does not stick reconnecting=true when offline with no local binary, and spawns shared engine signed-out when binary exists", async () => {
    const connectSpy = vi
      .spyOn(RayucodeClient, "connect")
      .mockRejectedValue(new Error("ENOENT: no shared socket"))
    const spawnSpy = vi.fn().mockResolvedValue({ pid: 22222 })

    // 1. No binary -> stays offline cleanly without launching
    const daemonNoBin = new RayuDaemonClient("/tmp/nonexistent-rayu-api.sock", {
      resolveBinary: () => undefined,
      spawnSharedBridgeImpl: spawnSpy,
    })
    const offlineStatus = await daemonNoBin.checkConnection("/tmp")
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(offlineStatus.connected).toBe(false)
    expect(offlineStatus.reconnecting).toBe(false)
    expect(offlineStatus.lastError).toMatch(/ENOENT/i)

    // 2. Signed out + binary present -> spawns shared engine without RAYU_PRODUCT and connects with product: desktop
    const launchedFake = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    connectSpy
      .mockRejectedValueOnce(new Error("ENOENT: no shared socket"))
      .mockResolvedValueOnce(launchedFake)

    const daemonSignedOut = new RayuDaemonClient("/tmp/nonexistent-rayu-api.sock", {
      resolveBinary: () => "/usr/local/bin/rayu",
      spawnSharedBridgeImpl: spawnSpy,
    })
    const signedOutStatus = await daemonSignedOut.checkConnection("/tmp")
    expect(signedOutStatus.connected).toBe(true)
    expect(signedOutStatus.mode).toBe("live")
    expect(spawnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        binary: "/usr/local/bin/rayu",
        env: expect.objectContaining({
          RAYU_HOME: tmpHome,
          RAYU_AUTH_CONFIG_DIR: tmpHome,
        }),
      })
    )
    expect(spawnSpy.mock.calls[0]?.[0]?.env?.RAYU_PRODUCT).toBeUndefined()
    expect(connectSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ product: DESKTOP_PRODUCT })
    )
    await daemonSignedOut.shutdown()
  })

  it("retries a lost connection exactly ten times, then allows manual retry", async () => {
    vi.useFakeTimers()
    const createClient = () => Object.assign(new EventEmitter(), {
      server: "rayu",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product:desktop"],
      close: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({ session_id: "resume_me", status: "idle" }),
      sendMessage: vi.fn(),
    })
    const legacy = Object.assign(createClient(), { capabilities: ["product:cli"] })
    const first = createClient()
    const recovered = createClient()
    const connect = vi.spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(first as unknown as RayucodeClient)
      .mockResolvedValueOnce(legacy as unknown as RayucodeClient)
      .mockRejectedValue(new Error("socket unavailable"))
    const launch = vi.spyOn(RayucodeClient, "launch")
    const socketPath = "/tmp/rayu-reconnect-test.sock"
    const daemon = new RayuDaemonClient(socketPath, {
      resolveBinary: () => "/usr/local/bin/rayu",
    })
    try {
      await daemon.attachSession("resume_me")
      first.emit("close")
      expect(daemon.getStatus().reconnect).toEqual({ attempt: 1, exhausted: false })
      // A request waits in line, and hears the reason when it takes too long.
      const waited = expect(daemon.connect()).rejects.toMatchObject({ code: "disconnected" })
      await vi.advanceTimersByTimeAsync(180_000)
      await waited
      expect(connect).toHaveBeenCalledTimes(11)
      expect(legacy.close).toHaveBeenCalledOnce()
      expect(connect.mock.calls.every(([options]) => options.socketPath === socketPath)).toBe(true)
      expect(launch).not.toHaveBeenCalled()
      expect(daemon.getStatus().reconnect).toEqual({ attempt: 10, exhausted: true })
      await expect(daemon.connect()).rejects.toMatchObject({ code: "disconnected" })

      connect.mockResolvedValueOnce(recovered as unknown as RayucodeClient)
      expect((await daemon.launchOrRetry()).reconnect?.attempt).toBe(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(daemon.getStatus()).toMatchObject({ connected: true, reconnecting: false })
      expect(daemon.getStatus().reconnect).toBeUndefined()
      expect(recovered.attachSession).toHaveBeenCalledWith("resume_me")
      expect(recovered.sendMessage).not.toHaveBeenCalled()

      recovered.emit("close")
      await daemon.shutdown()
      await vi.advanceTimersByTimeAsync(180_000)
      expect(connect).toHaveBeenCalledTimes(12)
    } finally {
      await daemon.shutdown()
      vi.useRealTimers()
    }
  })

  describe("a message while the connection breaks", () => {
    const lost = () => new HarnessError("disconnected", "harness connection closed")
    const createClient = (chat: { status: string; history?: string[] }) =>
      Object.assign(new EventEmitter(), {
        server: "rayu",
        capabilities: [SHARED_DAEMON_CAPABILITY, "product:desktop"],
        close: vi.fn().mockResolvedValue(undefined),
        attachSession: vi.fn().mockResolvedValue({ session_id: "chat", status: chat.status }),
        getHistory: vi
          .fn()
          .mockResolvedValue((chat.history ?? []).map((content) => ({ role: "user", content }))),
        sendMessage: vi.fn().mockResolvedValue(undefined),
        sendMessageWithReminder: vi.fn().mockResolvedValue(undefined),
      })
    /** What was sent after the break: the text, or "" when the chat has it already. */
    const askedAgain = (client: ReturnType<typeof createClient>) =>
      client.sendMessageWithReminder.mock.calls.map(([, text]) => text as string)
    const stops = (daemon: RayuDaemonClient) => {
      const frames: unknown[] = []
      daemon.on("harness-event", (frame: Record<string, unknown>) => {
        if (frame.ev === "turn_stopped") frames.push(frame.message)
      })
      return frames
    }
    const start = async (...clients: ReturnType<typeof createClient>[]) => {
      vi.useFakeTimers()
      // A chat may dial a connection of its own after the first one is back.
      const connect = vi.spyOn(RayucodeClient, "connect")
      connect.mockResolvedValue(clients[clients.length - 1] as unknown as RayucodeClient)
      connect.mockResolvedValueOnce(clients[0] as unknown as RayucodeClient)
      const daemon = new RayuDaemonClient("/tmp/rayu-message-test.sock", {
        resolveBinary: () => "/usr/local/bin/rayu",
      })
      await daemon.attachSession("chat")
      return daemon
    }
    afterEach(() => {
      vi.useRealTimers()
    })

    it("waits in line and is sent once, in order", async () => {
      const [first, second] = [createClient({ status: "idle" }), createClient({ status: "idle" })]
      const daemon = await start(first, second)
      first.emit("close")
      const sent = Promise.all([daemon.sendMessage("chat", "one"), daemon.sendMessage("chat", "two")])
      await vi.advanceTimersByTimeAsync(1_500)
      await sent
      expect(first.sendMessage).not.toHaveBeenCalled()
      expect(second.sendMessage.mock.calls.map(([, text]) => text)).toEqual(["one", "two"])
      await daemon.shutdown()
    })

    it.each([
      { name: "is sent again when the engine does not have it", status: "idle", history: [], again: ["hi"] },
      { name: "is answered when it has arrived", status: "idle", history: ["hi"], again: [""] },
      { name: "is left alone when the engine works on it", status: "running", history: ["hi"], again: [] },
    ])("$name", async ({ status, history, again }) => {
      const [first, second] = [createClient({ status: "idle" }), createClient({ status, history })]
      const daemon = await start(first, second)
      const stopped = stops(daemon)
      first.sendMessage.mockImplementation(async () => {
        first.emit("close")
        throw lost()
      })
      const message = daemon.sendMessage("chat", "hi")
      await vi.advanceTimersByTimeAsync(1_500)
      await message
      expect(first.sendMessage).toHaveBeenCalledTimes(1)
      expect(askedAgain(second)).toEqual(again)
      // The chat does not even notice.
      expect(stopped).toEqual([])
      await daemon.shutdown()
    })

    it("is asked again only once, and not when the answer has begun", async () => {
      const [first, second] = [createClient({ status: "idle" }), createClient({ status: "idle" })]
      const daemon = await start(first, second)
      const stopped = stops(daemon)
      await daemon.sendMessage("chat", "hi")
      first.emit("event", { ev: "message_accepted", session_id: "chat" })
      first.emit("close")
      await vi.advanceTimersByTimeAsync(1_500)
      expect(askedAgain(second)).toEqual(["hi"])
      second.emit("close")
      await vi.advanceTimersByTimeAsync(1_500)
      expect(askedAgain(second)).toEqual(["hi"])
      expect(stopped).toEqual(["Connection to Rayu daemon lost."])
      await daemon.shutdown()
    })

    it("goes on by itself after an update of the engine in the middle of the answer", async () => {
      const [first, second] = [
        createClient({ status: "idle" }),
        createClient({ status: "idle", history: ["hi"] }),
      ]
      const daemon = await start(first, second)
      const errors: unknown[] = []
      daemon.on("harness-event", (frame: Record<string, unknown>) => {
        if (frame.ev === "error" || frame.ev === "turn_stopped") errors.push(frame)
      })
      first.close.mockImplementation(async () => void first.emit("close"))
      second.attachSession.mockImplementation(async () => {
        second.emit("event", { ev: "session_recovery", session_id: "chat", continuation_message: "Go on." })
        return { session_id: "chat", status: "idle" }
      })
      await daemon.sendMessage("chat", "hi")
      for (const ev of ["message_accepted", "tool_start", "text_delta", "turn_done"]) {
        first.emit("event", { ev, session_id: "chat" })
      }
      await vi.advanceTimersByTimeAsync(2_000)
      // The bridge has no reply for anybody here, it only says that the engine is gone.
      first.emit("event", { ev: "error", code: "internal", message: "daemon connection closed" })
      await vi.advanceTimersByTimeAsync(1_500)
      expect(first.close).toHaveBeenCalled()
      expect(second.sendMessageWithReminder.mock.calls.map(([, text, , note]) => [text, note])).toEqual([["", "Go on."]])
      expect(errors).toEqual([])
      await daemon.shutdown()
    })

    it("keeps the reason when the engine says no", async () => {
      const first = createClient({ status: "idle" })
      const daemon = await start(first)
      first.sendMessage.mockRejectedValue(new HarnessError("busy", "Session is busy"))
      await expect(daemon.sendMessage("chat", "hi")).rejects.toMatchObject({ code: "busy" })
      expect(first.sendMessage).toHaveBeenCalledTimes(1)
      await daemon.shutdown()
    })
  })

  it("restarts the default shared runtime after disconnect and reattaches the session", async () => {
    vi.useFakeTimers()
    process.env.RAYU_RUNTIME_DIR = tmpHome
    delete process.env.RAYU_API_SOCKET
    const createClient = () => Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.77",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product:desktop"],
      close: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({ session_id: "resume_me", status: "idle" }),
    })
    const initial = createClient()
    const recovered = createClient()
    const connect = vi.spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(initial as unknown as RayucodeClient)
      .mockRejectedValue(new Error("native daemon unavailable"))
    const spawnSharedBridgeImpl = vi.fn(async () => {
      connect.mockResolvedValue(recovered as unknown as RayucodeClient)
      return {}
    })
    const daemon = new RayuDaemonClient(undefined, {
      resolveBinary: () => process.execPath,
      spawnSharedBridgeImpl,
    })
    try {
      await daemon.attachSession("resume_me")
      initial.emit("close")
      await vi.advanceTimersByTimeAsync(1_000)
      expect(spawnSharedBridgeImpl).toHaveBeenCalledTimes(1)
      expect(daemon.getStatus()).toMatchObject({ connected: true, socketPath: sharedApiSocketPath() })
      expect(recovered.attachSession).toHaveBeenCalledWith("resume_me")
    } finally {
      await daemon.shutdown()
      vi.useRealTimers()
    }
  })

  it("allows a later launch if the binary was unavailable when the first launch failed", async () => {
    const resolveBinary = vi.fn<() => string | undefined>()
      .mockReturnValueOnce(undefined)
      .mockReturnValue("/usr/local/bin/rayu")
    const client = Object.assign(new EventEmitter(), {
      server: "rayu",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop"],
      close: vi.fn(),
    })
    const spawnSpy = vi.fn().mockResolvedValue({ pid: 33333 })
    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(client as unknown as RayucodeClient)
    const daemon = new RayuDaemonClient({
      resolveBinary,
      spawnSharedBridgeImpl: spawnSpy,
    })
    try {
      expect((await daemon.launchAndConnect()).lastError).toBe("Local rayu binary not found.")
      expect((await daemon.launchAndConnect()).connected).toBe(true)
      expect(spawnSpy).toHaveBeenCalledTimes(1)
    } finally {
      await daemon.shutdown()
    }
  })

  it("persists initial title on createSession, skips redundant attachSession on getHistory/sendMessage, and dials a fresh socket for a second session", async () => {
    const client1 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "session_first",
        working_dir: "/tmp/proj",
        status: "idle",
      }),
      renameSession: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "session_first",
        working_dir: "/tmp/proj",
        status: "idle",
      }),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [], images: [] }),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const client2 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "session_second",
        working_dir: "/tmp/proj",
        status: "idle",
      }),
      renameSession: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn(),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [], images: [] }),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const connectSpy = vi
      .spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(client1)
      .mockResolvedValueOnce(client2)

    const daemon = new RayuDaemonClient("/tmp/shared-rayu-api.sock")

    // 1st session creation: names and persists immediately in Rust via renameSession
    const created1 = await daemon.createSession("/tmp/proj", "Fix session storage")
    expect(created1.session_id).toBe("session_first")
    expect(created1.title).toBe("Fix session storage")
    expect(client1.renameSession).toHaveBeenCalledWith(
      "session_first",
      "Fix session storage"
    )

    // Subsequent getHistory + sendMessage for the same session must NOT send a redundant attachSession
    await daemon.getHistory("session_first")
    await daemon.sendMessage("session_first", "Fix session storage")
    expect(client1.attachSession).not.toHaveBeenCalled()
    expect(client1.sendMessage).toHaveBeenCalledWith(
      "session_first",
      "Fix session storage",
      { waitForAccept: true }
    )

    // Multimodal image attachments forward directly to Rust core sendMessage({ images })
    await daemon.sendMessage("session_first", "Inspect this screenshot", [
      ["image/png", "iVBORw0KGgo="],
    ])
    expect(client1.sendMessage).toHaveBeenLastCalledWith(
      "session_first",
      "Inspect this screenshot",
      {
        waitForAccept: true,
        images: [["image/png", "iVBORw0KGgo="]],
      }
    )

    // 2nd session creation: opens a fresh socket so the Rust daemon mints a new session_id
    const created2 = await daemon.createSession("/tmp/proj", "Second session")
    expect(connectSpy).toHaveBeenCalledTimes(2)
    expect(created2.session_id).toBe("session_second")
    expect(created2.title).toBe("Second session")
    expect(client2.renameSession).toHaveBeenCalledWith(
      "session_second",
      "Second session"
    )
  })

  it("registers Desktop SdkTools via configureTools on BOTH createSession and attachSession", async () => {
    const configureTools = vi.fn().mockResolvedValue(undefined)
    const request = vi.fn().mockResolvedValue({ v: 1, ev: "ok" })
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permissions", "permission_modes"],
      supports: (cap: string) =>
        ["session_tools", "permissions", "permission_modes"].includes(cap),
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "sess_created",
        working_dir: "/tmp/ws",
        status: "idle",
      }),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_attached",
        working_dir: "/tmp/ws",
        status: "idle",
      }),
      configureTools,
      request,
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(fakeClient)

    const daemon = new RayuDaemonClient("/tmp/tools-test-rayu.sock")
    daemon.configureDesktopRuntime({
      getWorkspaceDir: () => "/tmp/ws",
    })

    await daemon.createSession("/tmp/ws")
    expect(configureTools).toHaveBeenCalledTimes(1)
    const [firstSessionId, firstOpts] = configureTools.mock.calls[0] as [
      string,
      { custom: SdkTool[] },
    ]
    expect(firstSessionId).toBe("sess_created")
    const toolNames = firstOpts.custom.map((t) => t.name)
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "read_excel",
        "write_excel",
        "create_powerpoint",
        "list_templates",
        "save_template",
        "browser_navigate",
        "browser_snapshot",
        "browser_click",
        "browser_type",
      ])
    )

    await daemon.attachSession("sess_attached")
    expect(configureTools).toHaveBeenCalledTimes(2)
    expect(configureTools.mock.calls[1]?.[0]).toBe("sess_attached")
  })

  it("keeps the connection of a chat while one of its agents waits for an answer", async () => {
    const respondToPermission = vi.fn().mockResolvedValue(undefined)
    const client = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["permissions"],
      supports: () => false,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_main",
        working_dir: "/tmp/ws",
        status: "idle",
      }),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      respondToPermission,
      close: vi.fn(),
    }) as unknown as RayucodeClient
    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(client)
    const daemon = new RayuDaemonClient("/tmp/agent-questions-rayu.sock")
    const closed: unknown[] = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      if (frame.ev === "permission_resolved") closed.push(frame.request_id)
    })
    await daemon.attachSession("sess_main")

    const pool = (
      daemon as unknown as { pool: { getPendingPermissionSessionIds(): string[] } }
    ).pool
    const isProtected = () => pool.getPendingPermissionSessionIds().includes("sess_main")
    const send = (frame: Record<string, unknown>) =>
      (client as unknown as EventEmitter).emit("event", { v: 1, session_id: "sess_main", ...frame })
    const ask = (request_id: string, description: string) =>
      send({ ev: "permission_request", request_id, tool_name: "bash", description })

    ask("own", "Run `ls`")
    ask("otter", "Worker otter: Run `ls`")
    ask("panda", "Worker panda: Run `ls`")
    send({ ev: "turn_done" })
    expect(isProtected()).toBe(true)
    await daemon.respondToPermission("sess_main", "otter", "allow")
    expect(isProtected()).toBe(true)
    await daemon.respondToPermission("sess_main", "panda", "allow")
    expect(isProtected()).toBe(false)
    expect(closed).toEqual([])

    // Without its connection the engine denies the question: the page has to know.
    ask("whale", "Worker whale: Run `ls`")
    ;(client as unknown as EventEmitter).emit("close")
    expect(closed).toEqual(["whale"])
    await daemon.shutdown()
  })

  it("syncs setPermissionMode, retries busy sessions on turn_done, and re-syncs on attach", async () => {
    const configureTools = vi.fn().mockResolvedValue(undefined)
    const request = vi
      .fn()
      // 1st call: plan succeeds immediately
      .mockResolvedValueOnce({ v: 1, ev: "ok" })
      // 2nd call: acceptEdits returns structured busy
      .mockResolvedValueOnce({
        v: 1,
        ev: "error",
        code: "busy",
        message: "Session is busy",
      })
      // 3rd call (retry on turn_done): succeeds
      .mockResolvedValueOnce({ v: 1, ev: "ok" })
      // 4th call (hard error): returns error
      .mockResolvedValueOnce({
        v: 1,
        ev: "error",
        code: "invalid_request",
        message: "Unsupported permission mode",
      })

    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permissions", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "sess_perm_1",
        working_dir: "/tmp/ws",
        status: "idle",
      }),
      attachSession: vi.fn().mockImplementation(async (sessionId: string) => ({
        session_id: sessionId,
        working_dir: "/tmp/ws",
        status: "idle",
      })),
      listSessions: vi.fn().mockResolvedValue([]),
      configureTools,
      request,
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(fakeClient)

    const daemon = new RayuDaemonClient("/tmp/perm-test-rayu.sock")
    await daemon.createSession("/tmp/ws")

    const res1 = await daemon.setPermissionMode("sess_perm_1", "plan")
    expect(res1).toEqual({ ok: true })
    expect(request).toHaveBeenNthCalledWith(1, {
      req: "set_permission_mode",
      session_id: "sess_perm_1",
      mode: "plan",
    })

    // Busy response queues retry until turn_done
    const res2 = await daemon.setPermissionMode("sess_perm_1", "acceptEdits")
    expect(res2).toEqual({ ok: true, code: "busy" })
    expect(request).toHaveBeenNthCalledWith(2, {
      req: "set_permission_mode",
      session_id: "sess_perm_1",
      mode: "accept_edits",
    })

    fakeClient.emit("event", {
      v: 1,
      ev: "turn_done",
      session_id: "sess_perm_1",
    })
    await new Promise((r) => setTimeout(r, 15))
    expect(request).toHaveBeenNthCalledWith(3, {
      req: "set_permission_mode",
      session_id: "sess_perm_1",
      mode: "accept_edits",
    })

    // Attaching another session must NOT leak sess_perm_1's permission mode ("acceptEdits")
    await daemon.attachSession("sess_perm_2")
    expect(request).toHaveBeenCalledTimes(3)

    // Hard rejection surfaces { ok: false, code, error }
    const resErr = await daemon.setPermissionMode("sess_perm_2", "orchestrator")
    expect(resErr).toEqual({
      ok: false,
      code: "invalid_request",
      error: "Unsupported permission mode",
    })
  })

  it("flushes unsynced orchestrator permission mode before sendMessage and aborts if rejected", async () => {
    const callOrder: string[] = []
    const request = vi.fn().mockImplementation(async (payload: Record<string, unknown>) => {
      if (payload.req === "set_permission_mode") {
        callOrder.push(`mode:${String(payload.mode)}`)
        if (payload.session_id === "sess_orch_reject") {
          return {
            v: 1,
            ev: "error",
            code: "invalid_request",
            message: "Orchestrator rejected",
          }
        }
        return { v: 1, ev: "permission_mode_changed", mode: payload.mode }
      }
      return { v: 1, ev: "ok" }
    })
    const sendMessage = vi.fn().mockImplementation(async () => {
      callOrder.push("send_message")
    })
    const fakeClient = Object.assign(new EventEmitter(), {
      capabilities: ["session_tools", "permissions", "permission_modes"],
      supports: (cap: string) =>
        ["session_tools", "permissions", "permission_modes"].includes(cap),
      listSessions: vi.fn().mockResolvedValue([]),
      createSession: vi
        .fn()
        .mockResolvedValueOnce({ session_id: "sess_orch_sync", working_dir: "/tmp/ws" })
        .mockResolvedValueOnce({ session_id: "sess_orch_reject", working_dir: "/tmp/ws" }),
      attachSession: vi.fn().mockImplementation(async (sid: string) => ({
        session_id: sid,
        working_dir: "/tmp/ws",
      })),
      configureTools: vi.fn().mockResolvedValue(undefined),
      sendMessage,
      request,
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(fakeClient)

    const daemon = new RayuDaemonClient("/tmp/orch-send-rayu.sock")
    // Stage desired orchestrator mode BEFORE connecting, then send a message.
    await daemon.setPermissionMode("sess_orch_sync", "orchestrator")
    await daemon.createSession("/tmp/ws")
    // Simulate a socket eviction/reconnect that cleared syncedPermissionModeBySession.
    ;(
      daemon as unknown as {
        syncedPermissionModeBySession: Map<string, string>
      }
    ).syncedPermissionModeBySession.clear()

    callOrder.length = 0
    await daemon.sendMessage("sess_orch_sync", "Refactor auth via workers")
    expect(callOrder).toEqual(["mode:orchestrator", "send_message"])

    // If the engine rejects orchestrator mode right before sendMessage, never send the prompt.
    await daemon.createSession("/tmp/ws")
    ;(
      daemon as unknown as {
        desiredPermissionModeBySession: Map<string, string>
        syncedPermissionModeBySession: Map<string, string>
      }
    ).desiredPermissionModeBySession.set("sess_orch_reject", "orchestrator")
    ;(
      daemon as unknown as {
        syncedPermissionModeBySession: Map<string, string>
      }
    ).syncedPermissionModeBySession.delete("sess_orch_reject")
    sendMessage.mockClear()

    await expect(
      daemon.sendMessage("sess_orch_reject", "Should not run in wrong mode")
    ).rejects.toThrow("Orchestrator rejected")
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it("injects supports_permissions: true into outgoing hello frames via transport wrapper", () => {
    const written: string[] = []
    const base: Transport = {
      write: (data) => written.push(data),
      onData: () => {},
      onClose: () => {},
      close: () => {},
    }
    const wrapped = wrapTransportWithSupportsPermissions(base)
    wrapped.write(
      `${JSON.stringify({
        v: 1,
        id: 1,
        req: "hello",
        min_version: 1,
        max_version: 1,
        client: "rayucode-desktop/0.1.0",
        supports_user_response: true,
      })}\n`
    )
    wrapped.write(`${JSON.stringify({ v: 1, id: 2, req: "ping" })}\n`)

    const first = JSON.parse(written[0]!.trim()) as Record<string, unknown>
    const second = JSON.parse(written[1]!.trim()) as Record<string, unknown>
    expect(first.supports_permissions).toBe(true)
    expect(first.supports_user_response).toBe(true)
    expect(second).toEqual({ v: 1, id: 2, req: "ping" })
  })

  it("forwards file_changes_state frames and bridges getFileChanges/getFileChangeDiff/fileChangeAction with capability fallback", async () => {
    const sampleSnapshot = {
      session_id: "sess_fc_1",
      latest_turn_id: 2,
      total_pending_files: 1,
      total_additions: 4,
      total_deletions: 1,
      files: [],
    }
    const sampleDiff = {
      path: "/repo/src/lib.rs",
      display_path: "src/lib.rs",
      kind: "modified" as const,
      status: "pending" as const,
      additions: 4,
      deletions: 1,
      is_binary: false,
      original_content: "old\n",
      modified_content: "new\n",
      unified_diff: "@@ -1 +1 @@\n-old\n+new\n",
      hunks: [],
    }
    const sampleResponse = {
      ok: true,
      message: "Kept src/lib.rs",
      conflicts: [],
      snapshot: { ...sampleSnapshot, total_pending_files: 0 },
    }

    const capableClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["file_changes"],
      supports: (cap: string) => cap === "file_changes",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_fc_1",
        working_dir: "/repo",
        status: "idle",
      }),
      getFileChanges: vi.fn().mockResolvedValue(sampleSnapshot),
      getFileChangeDiff: vi.fn().mockResolvedValue(sampleDiff),
      fileChangeAction: vi.fn().mockResolvedValue(sampleResponse),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(capableClient)

    // Cold-start client auto-connects and attaches before querying file changes
    const coldDaemon = new RayuDaemonClient("/tmp/fc-cold-rayu.sock")
    expect(await coldDaemon.getFileChanges("sess_fc_1")).toEqual(sampleSnapshot)

    const daemon = new RayuDaemonClient("/tmp/fc-test-rayu.sock")
    const receivedFrames: Array<Record<string, unknown>> = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      receivedFrames.push(frame)
    })

    await daemon.attachSession("sess_fc_1")

    capableClient.emit("event", {
      v: 1,
      ev: "file_changes_state",
      session_id: "sess_fc_1",
      snapshot: sampleSnapshot,
    })
    expect(receivedFrames).toContainEqual(
      expect.objectContaining({
        ev: "file_changes_state",
        session_id: "sess_fc_1",
      })
    )

    expect(await daemon.getFileChanges("sess_fc_1")).toEqual(sampleSnapshot)
    expect(await daemon.getFileChangeDiff("sess_fc_1", "/repo/src/lib.rs")).toEqual(
      sampleDiff
    )
    expect(
      await daemon.fileChangeAction("sess_fc_1", "keep", {
        path: "/repo/src/lib.rs",
      })
    ).toEqual(sampleResponse)

    // Older daemon lacking file_changes capability degrades gracefully
    const legacyClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-legacy",
      capabilities: ["session_tools"],
      supports: (cap: string) => cap === "session_tools",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_legacy",
        working_dir: "/repo",
        status: "idle",
      }),
      getFileChanges: vi.fn(),
      getFileChangeDiff: vi.fn(),
      fileChangeAction: vi.fn(),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(legacyClient)
    const legacyDaemon = new RayuDaemonClient("/tmp/fc-legacy-rayu.sock")
    await legacyDaemon.attachSession("sess_legacy")

    const empty = await legacyDaemon.getFileChanges("sess_legacy")
    expect(empty.files).toEqual([])
    expect(
      await legacyDaemon.getFileChangeDiff("sess_legacy", "/repo/src/lib.rs")
    ).toBeNull()
    const unsupportedAction = await legacyDaemon.fileChangeAction(
      "sess_legacy",
      "keep",
      { path: "/repo/src/lib.rs" }
    )
    expect(unsupportedAction.ok).toBe(false)
    expect(unsupportedAction.message).toMatch(/does not support file_changes/i)
  })

  it("refreshes and emits todo_state on todo/batch tool_done events and degrades cleanly without todo_state capability", async () => {
    const todoState = vi.fn().mockResolvedValue({
      todos: [
        { id: "1", content: "Inspect schema", status: "done" },
        {
          id: "2",
          name: "Render checklist",
          status: "running",
          active_form: "Rendering checklist",
        },
        { id: "3", title: "Skipped item", status: "canceled" },
      ],
    })
    const liveClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["todo_state"],
      supports: (cap: string) => cap === "todo_state",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_todo_1",
        working_dir: "/repo",
        status: "idle",
      }),
      todoState,
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(liveClient)
    const daemon = new RayuDaemonClient("/tmp/todo-live-rayu.sock")
    const emitted: Array<Record<string, unknown>> = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      emitted.push(frame)
    })

    await daemon.attachSession("sess_todo_1")

    const initial = await daemon.getTodos("sess_todo_1")
    expect(initial.todos).toEqual([
      { id: "1", content: "Inspect schema", status: "completed" },
      {
        id: "2",
        content: "Render checklist",
        status: "in_progress",
        activeForm: "Rendering checklist",
      },
      { id: "3", content: "Skipped item", status: "cancelled" },
    ])

    ;(liveClient as unknown as EventEmitter).emit("event", {
      ev: "tool_done",
      session_id: "sess_todo_1",
      call_id: "c_todo_1",
      name: "todo",
      output: "ok",
    })
    await new Promise((r) => setTimeout(r, 10))

    let todoEvents = emitted.filter((f) => f.ev === "todo_state")
    expect(todoEvents.length).toBe(1)
    expect(todoEvents[0]).toMatchObject({
      ev: "todo_state",
      session_id: "sess_todo_1",
      state: {
        todos: initial.todos,
      },
    })

    // Batch tool_done containing a todo sub-call also triggers todoState pull
    ;(liveClient as unknown as EventEmitter).emit("event", {
      ev: "tool_done",
      session_id: "sess_todo_1",
      call_id: "c_batch_1",
      name: "batch",
      tool_input: { tool_calls: [{ name: "todo", input: { action: "update" } }] },
      output: "ok",
    })
    await new Promise((r) => setTimeout(r, 10))

    todoEvents = emitted.filter((f) => f.ev === "todo_state")
    expect(todoEvents.length).toBe(2)

    // Older daemon lacking todo_state capability returns empty safely
    const legacyClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-legacy",
      capabilities: ["session_tools"],
      supports: (cap: string) => cap === "session_tools",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_todo_legacy",
        working_dir: "/repo",
        status: "idle",
      }),
      todoState: vi.fn(),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(legacyClient)
    const legacyDaemon = new RayuDaemonClient("/tmp/todo-legacy-rayu.sock")
    await legacyDaemon.attachSession("sess_todo_legacy")
    expect(await legacyDaemon.getTodos("sess_todo_legacy")).toEqual({
      sessionId: "sess_todo_legacy",
      todos: [],
    })
  })

  it("preserves cached todos on transient getTodos failure and never lets a slower pull overwrite a pushed todo_state", async () => {
    let resolveSlowPull!: (value: { todos: Array<{ id: string; content: string; status: string }> }) => void
    const slowPullPromise = new Promise<{ todos: Array<{ id: string; content: string; status: string }> }>(
      (resolve) => {
        resolveSlowPull = resolve
      }
    )
    const todoState = vi
      .fn()
      .mockResolvedValueOnce({
        todos: [{ id: "1", content: "Initial task", status: "in_progress" }],
      })
      .mockRejectedValueOnce(new Error("RPC timeout"))
      .mockReturnValueOnce(slowPullPromise)

    const liveClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["todo_state"],
      supports: (cap: string) => cap === "todo_state",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_todo_race",
        working_dir: "/repo",
        status: "idle",
      }),
      todoState,
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(liveClient)
    const daemon = new RayuDaemonClient("/tmp/todo-race-rayu.sock")
    const emittedTodos: Array<unknown> = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      if (frame.ev === "todo_state") {
        emittedTodos.push((frame.state as Record<string, unknown>)?.todos)
      }
    })

    await daemon.attachSession("sess_todo_race")
    const first = await daemon.getTodos("sess_todo_race")
    expect(first.todos).toEqual([
      { id: "1", content: "Initial task", status: "in_progress" },
    ])

    // Transient failure must preserve last-good cached todos instead of returning []
    const duringOutage = await daemon.getTodos("sess_todo_race")
    expect(duringOutage.todos).toEqual(first.todos)

    // Start a slow tool_done pull, then receive a fresher daemon-pushed todo_state
    ;(liveClient as unknown as EventEmitter).emit("event", {
      ev: "tool_done",
      session_id: "sess_todo_race",
      call_id: "c_slow",
      name: "todo",
      output: "ok",
    })
    ;(liveClient as unknown as EventEmitter).emit("event", {
      ev: "todo_state",
      session_id: "sess_todo_race",
      state: {
        todos: [{ id: "1", content: "Initial task", status: "completed" }],
      },
    })
    // Now resolve the older pull with stale data; it must be discarded
    resolveSlowPull({
      todos: [{ id: "1", content: "Initial task", status: "pending" }],
    })
    await new Promise((r) => setTimeout(r, 15))

    expect(emittedTodos).toEqual([
      [{ id: "1", content: "Initial task", status: "completed" }],
    ])
  })

  it("supersedes stale queued getHistory calls during rapid switches without dialing extra sockets or blocking on post-attach sync", async () => {
    let releaseFirstAttach!: () => void
    const firstClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseFirstAttach = () =>
              resolve({
                session_id: "sess_first",
                working_dir: "/repo",
                status: "idle",
              })
          })
      ),
      configureTools: vi.fn(() => new Promise(() => {})),
      request: vi.fn(() => new Promise(() => {})),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [{ role: "user", content: "first" }], images: [] }),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const middleClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn(),
      getHistoryWithImages: vi.fn(),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const finalClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_final",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn(() => new Promise(() => {})),
      request: vi.fn(() => new Promise(() => {})),
      getHistoryWithImages: vi.fn().mockResolvedValue({
        messages: [{ role: "user", content: "final prompt" }],
        images: [],
      }),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const connectSpy = vi
      .spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(firstClient)
      .mockResolvedValueOnce(finalClient)
      .mockResolvedValueOnce(middleClient)

    const daemon = new RayuDaemonClient("/tmp/rapid-switch-rayu.sock")
    const pFirst = daemon.getHistory("sess_first")
    await new Promise((r) => setTimeout(r, 5))
    const pMiddle = daemon.getHistory("sess_middle")
    const pFinal = daemon.getHistory("sess_final")

    releaseFirstAttach()
    const [resFirst, resMiddle, resFinal] = await Promise.all([
      pFirst,
      pMiddle,
      pFinal,
    ])

    expect(resFirst.messages).toEqual([])
    expect(resFirst.superseded).toBe(true)
    expect(resMiddle.messages).toEqual([])
    expect(resMiddle.superseded).toBe(true)
    expect(resFinal.messages).toEqual([{ role: "user", content: "final prompt" }])
    expect(resFinal.superseded).toBeUndefined()
    expect(middleClient.attachSession).not.toHaveBeenCalled()
    expect(connectSpy).toHaveBeenCalledTimes(2)
  })

  it("returns explicit { ok: false, error } when setModel is rejected by the daemon", async () => {
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_err",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      setModel: vi
        .fn()
        .mockRejectedValue(new Error("unknown model: qwen4-max-preview")),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(fakeClient)

    const daemon = new RayuDaemonClient("/tmp/set-model-error-rayu.sock")
    const result = await daemon.setModel("sess_err", "qwen4-max-preview")

    expect(result).toEqual({
      ok: false,
      error: "unknown model: qwen4-max-preview",
    })
  })

  it("keeps an active streaming session socket open when creating, attaching, or fetching history for another session", async () => {
    const client1 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "sess_stream_1",
        working_dir: "/repo",
        status: "idle",
      }),
      renameSession: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_stream_1",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [{ role: "user", content: "hi" }], images: [] }),
      cancel: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const client2 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "sess_new_2",
        working_dir: "/repo",
        status: "idle",
      }),
      renameSession: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn(),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [], images: [] }),
      cancel: vi.fn(),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const client3 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_other_3",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [], images: [] }),
      cancel: vi.fn(),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const connectSpy = vi
      .spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(client1)
      .mockResolvedValueOnce(client2)
      .mockResolvedValueOnce(client3)

    const daemon = new RayuDaemonClient("/tmp/pool-stream-rayu.sock")
    const receivedFrames: Array<Record<string, unknown>> = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      receivedFrames.push(frame)
    })

    await daemon.createSession("/repo", "Chat 1")
    await daemon.sendMessage("sess_stream_1", "Long task")

    // Creating a second chat and viewing a third chat must keep client1 open
    await daemon.createSession("/repo", "Chat 2")
    await daemon.getHistory("sess_other_3")
    expect(client1.close).not.toHaveBeenCalled()

    // Background stream frames emitted on client1 still arrive on daemon
    client1.emit("event", {
      v: 1,
      ev: "text_delta",
      session_id: "sess_stream_1",
      text: "still alive",
    })
    expect(receivedFrames).toContainEqual(
      expect.objectContaining({
        ev: "text_delta",
        session_id: "sess_stream_1",
        text: "still alive",
      })
    )

    // Returning to sess_stream_1 reuses pooled client1 without dialing a 4th socket
    await daemon.getHistory("sess_stream_1")
    expect(connectSpy).toHaveBeenCalledTimes(3)
    expect(client1.attachSession).not.toHaveBeenCalled()

    // Cancel routes to client1 (owning sess_stream_1) rather than client3
    await daemon.cancel("sess_stream_1")
    expect(client1.cancel).toHaveBeenCalledWith("sess_stream_1")
    expect(client3.cancel).not.toHaveBeenCalled()

    client1.emit("event", {
      v: 1,
      ev: "turn_done",
      session_id: "sess_stream_1",
    })
    expect(receivedFrames).toContainEqual(
      expect.objectContaining({
        ev: "turn_done",
        session_id: "sess_stream_1",
      })
    )
  })

  it("synthesizes turn_stopped failure frame when a streaming session socket closes mid-turn", async () => {
    const client = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "permission_modes"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "sess_drop_1",
        working_dir: "/repo",
        status: "idle",
      }),
      renameSession: vi.fn().mockResolvedValue(undefined),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(client)

    const daemon = new RayuDaemonClient("/tmp/drop-test-rayu.sock")
    const receivedFrames: Array<Record<string, unknown>> = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      receivedFrames.push(frame)
    })

    await daemon.createSession("/repo", "Drop test")
    await daemon.sendMessage("sess_drop_1", "Run long task")

    // Socket closes mid-turn without turn_done -> SessionSocketPool synthesizes turn_stopped
    client.emit("event", { ev: "tool_start", session_id: "sess_drop_1", name: "bash" })
    client.emit("close")
    // First it connects again, to see whether the engine still works.
    await vi.waitFor(() => expect(receivedFrames.at(-1)?.ev).toBe("turn_stopped"), 5_000)

    expect(receivedFrames).toContainEqual(
      expect.objectContaining({
        ev: "turn_stopped",
        reason: "failure",
        session_id: "sess_drop_1",
      })
    )
  })

  it("bridges v1.16 getCapabilities, getConfig, patchConfig, and returns structured ErrorCode::Busy / Unsupported without regex scraping", async () => {
    const mockCaps = {
      commands: [
        {
          name: "compact",
          description: "Compact session history",
          category: "session",
          dispatch: { kind: "api_request", req: "compact" },
        },
      ],
      permission_modes: [
        { id: "default", label: "Ask", description: "Prompt before edits", is_default: true },
      ],
      features: [{ key: "memory", enabled: true, description: "Memory" }],
    }
    const mockConfig = {
      path: "/tmp/.rayu/config.toml",
      sections: ["provider", "compaction"],
      values: { "provider.default_model": "claude-sonnet-4-6" },
      schema: [],
    }
    const client = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["capabilities_v1", "config_v1"],
      supports: () => true,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_v16",
        working_dir: "/repo",
        status: "idle",
      }),
      getCapabilities: vi.fn().mockResolvedValue(mockCaps),
      getConfig: vi.fn().mockResolvedValue(mockConfig),
      patchConfig: vi.fn().mockResolvedValue(mockConfig),
      setReasoningEffort: vi
        .fn()
        .mockRejectedValue(new HarnessError("busy", "Session is busy")),
      setModel: vi
        .fn()
        .mockRejectedValue(new HarnessError("busy", "Turn in progress")),
      getFileChanges: vi
        .fn()
        .mockRejectedValue(new HarnessError("unsupported", "Not supported")),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(client)

    const daemon = new RayuDaemonClient("/tmp/v16-test-rayu.sock")
    expect(await daemon.getCapabilities("sess_v16")).toEqual(mockCaps)
    expect(await daemon.getConfig(["provider"])).toEqual(mockConfig)
    expect(await daemon.patchConfig({ "provider.default_model": "gpt-5" })).toEqual({
      ok: true,
      state: mockConfig,
    })

    const effortRes = await daemon.setReasoningEffort("sess_v16", "xhigh")
    expect(effortRes).toMatchObject({ ok: false, code: "busy" })

    const modelRes = await daemon.setModel("sess_v16", "gpt-5")
    expect(modelRes).toMatchObject({ ok: false, code: "busy" })

    const fc = await daemon.getFileChanges("sess_v16")
    expect(fc.files).toEqual([])
  })

  it("hands over what the summary of a compaction has to keep", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ ev: "compacted", message: "Compacting context" })
      .mockResolvedValueOnce({
        ev: "error",
        code: "busy",
        message: "Turn in progress",
      })
    const compact = vi.fn().mockResolvedValue("Compacting context")
    const client = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["compaction_outcome_v1"],
      supports: (capability: string) => capability === "compaction_outcome_v1",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_keep",
        working_dir: "/repo",
        status: "idle",
      }),
      compact,
      request,
      close: vi.fn(),
    }) as unknown as RayucodeClient
    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(client)

    const daemon = new RayuDaemonClient("/tmp/keep-test-rayu.sock")
    expect(await daemon.compact("sess_keep", "the API schema")).toEqual({
      ok: true,
      message: "Compacting context",
      outcomeFollows: true,
    })
    expect(request).toHaveBeenCalledWith({
      req: "compact",
      session_id: "sess_keep",
      instructions: "the API schema",
    })
    expect(await daemon.compact("sess_keep", "the tests")).toMatchObject({
      ok: false,
      code: "busy",
      error: "busy: Turn in progress",
    })
    expect(compact).not.toHaveBeenCalled()
    expect(await daemon.compact("sess_keep", " ")).toMatchObject({ ok: true })
    expect(compact).toHaveBeenCalledWith("sess_keep")
    expect(await daemon.compact("ses_draft")).toMatchObject({ ok: false })
  })

  it("routes softInterrupt and cancelSoftInterrupts to owning session socket without disrupting other sessions", async () => {
    const client1 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools", "soft_interrupt_ids"],
      supports: (cap: string) => cap === "session_tools" || cap === "soft_interrupt_ids",
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        session_id: "sess_steer_1",
        working_dir: "/repo",
        status: "idle",
      }),
      renameSession: vi.fn().mockResolvedValue(undefined),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      softInterruptWithId: vi.fn().mockResolvedValue(undefined),
      cancelSoftInterrupt: vi.fn().mockResolvedValue(true),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const client2 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["session_tools"],
      supports: () => false,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_other_2",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [{ role: "user", content: "hi" }], images: [] }),
      softInterruptWithId: vi.fn(),
      cancelSoftInterrupt: vi.fn(),
      cancelSoftInterrupts: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(client1)
      .mockResolvedValueOnce(client2)

    const daemon = new RayuDaemonClient("/tmp/steer-route-rayu.sock")
    await daemon.createSession("/repo", "Chat 1")
    await daemon.sendMessage("sess_steer_1", "Long task")
    await daemon.getHistory("sess_other_2")

    const steerRes = await daemon.softInterrupt("sess_steer_1", "also check tests", {
      clientId: "mid_1",
      urgent: false,
    })
    expect(steerRes).toEqual({ ok: true })
    expect(client1.softInterruptWithId).toHaveBeenCalledWith(
      "sess_steer_1",
      "also check tests",
      { urgent: false, clientId: "mid_1" }
    )
    expect(client2.softInterruptWithId).not.toHaveBeenCalled()

    const cancelRes = await daemon.cancelSoftInterrupts("sess_steer_1", "mid_1")
    expect(cancelRes).toEqual({ ok: true, cancelled: true })
    expect(client1.cancelSoftInterrupt).toHaveBeenCalledWith("sess_steer_1", "mid_1")
    expect(client1.close).not.toHaveBeenCalled()
  })

  it("emits running session_status when attaching a background-active session and preserves concurrent getHistory responses", async () => {
    const clientA = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: [],
      supports: () => false,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_bg_running",
        working_dir: "/repo",
        status: "running",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      getHistoryWithImages: vi.fn().mockResolvedValue({
        messages: [{ role: "user", content: "Session A prompt" }],
        images: [],
      }),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const clientB = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: [],
      supports: () => false,
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_fg_idle",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      getHistoryWithImages: vi.fn().mockResolvedValue({
        messages: [{ role: "user", content: "Session B prompt" }],
        images: [],
      }),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(clientA)
      .mockResolvedValueOnce(clientB)

    const daemon = new RayuDaemonClient("/tmp/bg-running-rayu.sock")
    const receivedFrames: Array<Record<string, unknown>> = []
    daemon.on("harness-event", (frame: Record<string, unknown>) => {
      receivedFrames.push(frame)
    })

    const histA = await daemon.getHistory("sess_bg_running")
    const histB = await daemon.getHistory("sess_fg_idle")

    expect(histA.messages).toHaveLength(1)
    expect(histB.messages).toHaveLength(1)
    expect(clientA.close).not.toHaveBeenCalled()
    expect(receivedFrames).toContainEqual(
      expect.objectContaining({
        ev: "session_status",
        session_id: "sess_bg_running",
        status: "running",
      })
    )
  })

  it("attaches and routes cancel, cancelSoftInterrupts, and respondToPermission to the target session instead of another session's active socket", async () => {
    const clientA = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["soft_interrupt_ids"],
      supports: (cap: string) => cap === "soft_interrupt_ids",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_focus_a",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      getHistoryWithImages: vi
        .fn()
        .mockResolvedValue({ messages: [], images: [] }),
      cancel: vi.fn(),
      cancelSoftInterrupt: vi.fn(),
      cancelSoftInterrupts: vi.fn(),
      respondToPermission: vi.fn(),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    const clientB = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["soft_interrupt_ids"],
      supports: (cap: string) => cap === "soft_interrupt_ids",
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_target_b",
        working_dir: "/repo",
        status: "running",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn().mockResolvedValue(undefined),
      cancelSoftInterrupt: vi.fn().mockResolvedValue(true),
      cancelSoftInterrupts: vi.fn().mockResolvedValue(undefined),
      respondToPermission: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(clientA)
      .mockResolvedValueOnce(clientB)

    const daemon = new RayuDaemonClient("/tmp/target-route-rayu.sock")
    // Attach and focus session A first; session B is NOT yet in pool
    await daemon.getHistory("sess_focus_a")

    await daemon.respondToPermission("sess_target_b", "req_1", "allow")
    expect(clientB.respondToPermission).toHaveBeenCalledWith(
      "sess_target_b",
      "req_1",
      "allow"
    )
    expect(clientA.respondToPermission).not.toHaveBeenCalled()

    await daemon.cancelSoftInterrupts("sess_target_b", "mid_1")
    expect(clientB.cancelSoftInterrupt).toHaveBeenCalledWith(
      "sess_target_b",
      "mid_1"
    )
    expect(clientA.cancelSoftInterrupt).not.toHaveBeenCalled()

    await daemon.cancel("sess_target_b")
    expect(clientB.cancel).toHaveBeenCalledWith("sess_target_b")
    expect(clientA.cancel).not.toHaveBeenCalled()
  })

  it("executes global runtime commands without creating sessions, forwards fork boundary and question answers, and only stops owned daemons on shutdown", async () => {
    const createSessionSpy = vi.fn()
    const forkSpy = vi.fn().mockResolvedValue({
      session_id: "sess_forked",
      working_dir: "/repo",
      status: "idle",
    })
    const respondToQuestionSpy = vi.fn().mockResolvedValue(undefined)
    const globalRuntimeCommandSpy = vi.fn().mockResolvedValue({
      command: "telegram",
      data: { linked: false },
      message: "ok",
    })
    const externalClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["global_runtime_commands", "exact_session_fork"],
      supports: (cap: string) =>
        cap === "global_runtime_commands" || cap === "exact_session_fork",
      ping: vi.fn().mockResolvedValue(undefined),
      createSession: createSessionSpy,
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_parent",
        working_dir: "/repo",
        status: "idle",
      }),
      configureTools: vi.fn().mockResolvedValue(undefined),
      forkSession: forkSpy,
      respondToQuestion: respondToQuestionSpy,
      globalRuntimeCommand: globalRuntimeCommandSpy,
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(externalClient)

    const daemon = new RayuDaemonClient("/tmp/shared-external.sock")
    const tgRes = await daemon.runRuntimeCommandOnAnySession(
      "telegram",
      ["status"],
      "/repo"
    )
    expect(tgRes.command).toBe("telegram")
    expect(globalRuntimeCommandSpy).toHaveBeenCalledWith("telegram", ["status"])
    // The SDK before `phone_v1` does not know the name of this command yet.
    await daemon.runRuntimeCommandOnAnySession(
      "phone" as RuntimeCommand,
      ["pair"],
      "/repo"
    )
    expect(globalRuntimeCommandSpy).toHaveBeenLastCalledWith("phone", ["pair"])
    expect(createSessionSpy).not.toHaveBeenCalled()

    await daemon.forkSession("sess_parent", {
      upToMessageIndex: 2,
      upToMessageId: "m2",
    })
    expect(forkSpy).toHaveBeenCalledWith("sess_parent", {
      upToMessageIndex: 2,
      upToMessageId: "m2",
    })

    await daemon.respondToQuestion("sess_parent", "q_1", {
      answers: { q_1: "Option A" },
    })
    expect(respondToQuestionSpy).toHaveBeenCalledWith("sess_parent", "q_1", {
      answers: { q_1: "Option A" },
    })

    await daemon.shutdown()
    expect(externalClient.close).toHaveBeenCalledTimes(1)
  })

  it("uses unified shared socket by default, sends product: desktop in Hello, omits RAYU_PRODUCT on shared spawn, and surfaces capabilities on status", async () => {
    delete process.env.RAYU_API_SOCKET
    const spawnSpy = vi.fn().mockResolvedValue({ pid: 44444 })
    const defaultDaemon = new RayuDaemonClient({
      resolveBinary: () => "/usr/local/bin/rayu",
      spawnSharedBridgeImpl: spawnSpy,
    })
    expect(defaultDaemon.getStatus().socketPath).toBe(sharedApiSocketPath())
    expect(defaultDaemon.getStatus().socketPath).not.toBe(
      apiSocketPath(DESKTOP_PRODUCT)
    )

    const launchedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: [
        SHARED_DAEMON_CAPABILITY,
        UPGRADE_RUNTIME_CAPABILITY,
        "product_isolation",
        "product:desktop",
        "config_v1",
      ],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    const connectSpy = vi
      .spyOn(RayucodeClient, "connect")
      .mockRejectedValueOnce(new Error("ENOENT: no shared socket"))
      .mockResolvedValueOnce(launchedClient)

    const seenCaps: Array<string[] | undefined> = []
    defaultDaemon.on("status", (s) => {
      if (s.connected) seenCaps.push(s.capabilities)
    })

    const status = await defaultDaemon.checkConnection("/tmp")
    expect(spawnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        binary: "/usr/local/bin/rayu",
        socketPath: sharedApiSocketPath(),
        env: expect.objectContaining({
          RAYU_HOME: tmpHome,
          RAYU_AUTH_CONFIG_DIR: tmpHome,
        }),
      })
    )
    expect(spawnSpy.mock.calls[0]?.[0]?.env?.RAYU_PRODUCT).toBeUndefined()
    expect(connectSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        socketPath: sharedApiSocketPath(),
        product: "desktop",
      })
    )
    expect(status.connected).toBe(true)
    expect(status.capabilities).toEqual([
      SHARED_DAEMON_CAPABILITY,
      UPGRADE_RUNTIME_CAPABILITY,
      "product_isolation",
      "product:desktop",
      "config_v1",
    ])
    // Both attachClient and checkConnection preserve capabilities
    expect(seenCaps.length).toBeGreaterThanOrEqual(2)
    expect(seenCaps.every((c) => c?.includes("product:desktop"))).toBe(true)

    await defaultDaemon.shutdown()
  })

  it("syncRayuCredentialsToInstanceHome stops symlinking rayu-auth.json when isolated, cleans up Windows-style file copies on sign-out, and legacy desktop-instance launch never creates a cold-start CLI symlink", async () => {
    expect(hasLocalRayuCredentials()).toBe(false)

    const instanceHome = path.join(tmpHome, "desktop-instance")
    const instanceSocket = path.join(instanceHome, "run", "rayu-api.sock")
    const cliAuth = path.join(tmpHome, "rayu-auth.json")
    const cliBody = JSON.stringify({ accessToken: "cli_tok" })
    fs.writeFileSync(cliAuth, cliBody, { mode: 0o600 })

    // Cold-start legacy desktop-instance launch must NOT create desktop-instance/rayu-auth.json even before connecting
    const launchedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["product_isolation", "product:desktop"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    vi.spyOn(RayucodeClient, "launch").mockResolvedValueOnce(launchedClient)
    const daemon = new RayuDaemonClient(instanceSocket, {
      resolveBinary: () => "/usr/local/bin/rayu",
    })
    await daemon.launchAndConnect("/tmp")
    expect(fs.existsSync(path.join(instanceHome, "rayu-auth.json"))).toBe(false)
    await daemon.shutdown()

    // Legacy (non-isolated) mode links rayu-auth.json
    syncRayuCredentialsToInstanceHome(instanceHome, { isolated: false })
    expect(fs.existsSync(path.join(instanceHome, "rayu-auth.json"))).toBe(true)

    // Isolated mode removes stale CLI symlink and never links rayu-auth.json,
    // linking auth/desktop.json when present instead
    const desktopAuth = path.join(tmpHome, "auth", "desktop.json")
    fs.mkdirSync(path.dirname(desktopAuth), { recursive: true, mode: 0o700 })
    fs.writeFileSync(desktopAuth, JSON.stringify({ accessToken: "desk_tok" }), {
      mode: 0o600,
    })

    syncRayuCredentialsToInstanceHome(instanceHome, { isolated: true })
    expect(fs.existsSync(path.join(instanceHome, "rayu-auth.json"))).toBe(false)
    expect(fs.readFileSync(cliAuth, "utf8")).toBe(cliBody)
    expect(
      fs.existsSync(path.join(instanceHome, "auth", "desktop.json"))
    ).toBe(true)

    // Removing CLI auth still reports local credentials because auth/desktop.json exists
    fs.unlinkSync(cliAuth)
    expect(hasLocalRayuCredentials()).toBe(true)

    // Third-party provider auth files must NEVER count as local Rayu credentials
    fs.unlinkSync(desktopAuth)
    for (const foreign of [
      "auth.json",
      "openai-auth.json",
      "gemini_oauth.json",
      "antigravity_oauth.json",
    ]) {
      fs.writeFileSync(path.join(tmpHome, foreign), "{}", { mode: 0o600 })
    }
    expect(hasLocalRayuCredentials()).toBe(false)

    // Daemon credential mutators must reject non-Rayu providers
    const guardDaemon = new RayuDaemonClient(instanceSocket, {
      resolveBinary: () => "/usr/local/bin/rayu",
    })
    await expect(guardDaemon.setApiKey("openai", "sk-nope")).rejects.toThrow(/Rayu/i)
    await expect(guardDaemon.clearApiKey("anthropic")).rejects.toThrow(/Rayu/i)
    await expect(guardDaemon.notifyAuthChanged("gemini")).rejects.toThrow(/Rayu/i)
    await guardDaemon.shutdown()

    // Simulate Windows fallback copy (regular file instead of symlink) in instanceHome/auth/desktop.json,
    // then sign out by removing userHome/auth/desktop.json: isolated sync must delete the stale copy too.
    fs.writeFileSync(desktopAuth, JSON.stringify({ accessToken: "desk_tok" }), {
      mode: 0o600,
    })
    const instDesktopAuth = path.join(instanceHome, "auth", "desktop.json")
    fs.unlinkSync(instDesktopAuth)
    fs.writeFileSync(instDesktopAuth, JSON.stringify({ accessToken: "desk_copy" }), {
      mode: 0o600,
    })
    fs.unlinkSync(desktopAuth)
    syncRayuCredentialsToInstanceHome(instanceHome, { isolated: true })
    expect(fs.existsSync(instDesktopAuth)).toBe(false)
  })

  it("omits RAYU_HOME on launchAndConnect when using canonical ~/.rayu so older engines do not sandbox external stores", async () => {
    delete process.env.RAYU_HOME
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-realhome-"))
    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
    const launchedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const launchSpy = vi
      .spyOn(RayucodeClient, "launch")
      .mockResolvedValueOnce(launchedClient)

    const instanceSocket = path.join(
      fakeHome,
      ".rayu",
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )
    const daemon = new RayuDaemonClient(instanceSocket, {
      resolveBinary: () => "/usr/local/bin/rayu",
    })
    try {
      await daemon.launchAndConnect("/tmp")
      expect(launchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          env: expect.objectContaining({
            RAYU_HOME: undefined,
            RAYU_AUTH_CONFIG_DIR: path.join(fakeHome, ".rayu"),
          }),
        })
      )
    } finally {
      await daemon.shutdown()
      homedirSpy.mockRestore()
      fs.rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  it("resolves synthetic external IDs on attachSession/getHistory and evicts stale pooled sockets on importExternalSessions re-sync", async () => {
    const syntheticId = "codex_desktop:01a20cda-5903-7ce3-978b-9c5b6a3938f0"
    const materializedId =
      "imported_codex_desktop_01a20cda-5903-7ce3-978b-9c5b6a3938f0"

    let attachCount = 0
    const detachMock = vi.fn().mockResolvedValue(undefined)
    const primaryClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["external_sessions", "external_sessions_antigravity"],
      supports: (cap: string) =>
        cap === "external_sessions" || cap === "external_sessions_antigravity",
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      detachSession: detachMock,
      listSessions: vi.fn().mockResolvedValue([
        {
          session_id: syntheticId,
          title: "Codex Desktop Sync",
          working_dir: "/workspace/demo",
          status: "idle",
          source: "codex_desktop",
          external_session_id: "01a20cda-5903-7ce3-978b-9c5b6a3938f0",
          external_path: "/tmp/rollout.jsonl.zst",
          imported: false,
        },
      ]),
      importExternalSessions: vi.fn().mockResolvedValue({
        sessions: [
          {
            session_id: materializedId,
            title: "Codex Desktop Sync",
            working_dir: "/workspace/demo",
            status: "idle",
            source: "codex_desktop",
            external_session_id: "01a20cda-5903-7ce3-978b-9c5b6a3938f0",
            external_path: "/tmp/rollout.jsonl.zst",
            imported: true,
          },
        ],
        skipped: [],
      }),
      attachSession: vi.fn().mockImplementation(async (sid: string) => {
        attachCount += 1
        return {
          session_id: sid,
          title: "Codex Desktop Sync",
          working_dir: "/workspace/demo",
          status: "idle",
        }
      }),
      getHistoryWithImages: vi.fn().mockResolvedValue({
        messages: [{ role: "user", content: "hello" }],
        images: [],
      }),
      registerTools: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValue(primaryClient)
    const daemon = new RayuDaemonClient("/tmp/ext-sync-test.sock", {
      resolveBinary: () => undefined,
    })

    try {
      await daemon.listSessions(false, { includeExternal: true })
      const attached = await daemon.attachSession(syntheticId)
      expect(attached.session_id).toBe(materializedId)
      expect(attachCount).toBe(1)

      // Re-syncing the already-pooled imported session must evict its idle
      // pooled socket so the next attachSession re-attaches and refreshes history.
      await daemon.importExternalSessions(
        [
          {
            source: "codex_desktop",
            external_session_id: "01a20cda-5903-7ce3-978b-9c5b6a3938f0",
            external_path: "/tmp/rollout.jsonl.zst",
          },
        ],
        { forceResync: true }
      )
      expect(detachMock).toHaveBeenCalledWith(materializedId)

      await daemon.attachSession(materializedId)
      expect(attachCount).toBe(2)
    } finally {
      await daemon.shutdown()
    }
  })

  it("checkConnection attempts launchAndConnect only once on failure and preserves full compact error text without 96-char truncation", async () => {
    vi.spyOn(RayucodeClient, "connect").mockRejectedValue(
      new Error("ENOENT: no shared socket")
    )
    const detailedErr =
      "startup_failed: rayu exited during startup (code 0, signal null):\nStarting server...\nharness API bridge: another bridge already owns /home/rayu/.rayu/desktop-instance/run/rayu-api.sock; exiting"
    const spawnSpy = vi.fn().mockRejectedValue(new Error(detailedErr))

    const daemon = new RayuDaemonClient("/tmp/no-double-launch.sock", {
      resolveBinary: () => "/usr/local/bin/rayu",
      spawnSharedBridgeImpl: spawnSpy,
    })
    try {
      const status = await daemon.checkConnection("/tmp")
      expect(spawnSpy).toHaveBeenCalledTimes(1)
      expect(status.connected).toBe(false)
      expect(status.lastError).toBe(detailedErr)
      expect(status.version).toContain("another bridge already owns")
    } finally {
      await daemon.shutdown()
    }
  })

  it("shutdown awaits ownedLauncher.close() to completion even when ownedLauncher is bound in SessionSocketPool", async () => {
    vi.spyOn(RayucodeClient, "connect").mockRejectedValue(
      new Error("ENOENT: no shared socket")
    )
    let resolveClose!: () => void
    let closeFinished = false
    let cachedClosePromise: Promise<void> | undefined
    const launchedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-v1",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_owned_1",
        status: "idle",
      }),
      detachSession: vi.fn().mockResolvedValue(undefined),
      registerTools: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockImplementation(() => {
        if (!cachedClosePromise) {
          cachedClosePromise = new Promise<void>((resolve) => {
            resolveClose = () => {
              closeFinished = true
              resolve()
            }
          })
        }
        return cachedClosePromise
      }),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "launch").mockResolvedValueOnce(launchedClient)
    const instanceSocket = path.join(
      tmpHome,
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )
    const daemon = new RayuDaemonClient(instanceSocket, {
      resolveBinary: () => "/usr/local/bin/rayu",
    })

    await daemon.checkConnection("/tmp")
    await daemon.attachSession("sess_owned_1")

    let shutdownResolved = false
    const shutdownPromise = daemon.shutdown().then(() => {
      shutdownResolved = true
    })
    await new Promise((r) => setTimeout(r, 15))
    expect(shutdownResolved).toBe(false)
    expect(closeFinished).toBe(false)

    resolveClose()
    await shutdownPromise
    expect(closeFinished).toBe(true)
    expect(shutdownResolved).toBe(true)
  })
})

describe("RayuDaemonClient managed latest engine auto-download & update", () => {
  const originalEnv = { ...process.env }
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-engine-auto-test-"))
    process.env.RAYU_HOME = path.join(tmpDir, "rayu-home")
    process.env.XDG_CONFIG_HOME = path.join(tmpDir, "xdg")
    delete process.env.RAYU_BINARY
    delete process.env.RAYU_NO_AUTO_UPDATE
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.env = { ...originalEnv }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("prefers a newer managed binary over a stale bundled binary in packaged builds", () => {
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const resourcesPath = path.join(tmpDir, "resources")
    const bundledDir = path.join(resourcesPath, "bin")
    fs.mkdirSync(bundledDir, { recursive: true })
    const bundledBin = path.join(bundledDir, binName)
    fs.writeFileSync(bundledBin, "bundled", { mode: 0o755 })
    fs.writeFileSync(
      path.join(bundledDir, "engine-manifest.json"),
      JSON.stringify({ version: "v3.0.38" })
    )

    const engineStorageDir = path.join(tmpDir, "engine-storage")
    const managedDir = path.join(engineStorageDir, "versions", "v3.0.52")
    fs.mkdirSync(managedDir, { recursive: true })
    const managedBin = path.join(managedDir, binName)
    fs.writeFileSync(managedBin, "managed", { mode: 0o755 })
    fs.writeFileSync(
      path.join(engineStorageDir, "current.json"),
      JSON.stringify({ version: "v3.0.52", binaryPath: managedBin })
    )

    const resolved = resolveLocalRayuBinaryWithMeta({
      isPackaged: true,
      resourcesPath,
      engineStorageDir,
      appRoot: path.join(tmpDir, "app"),
      env: {},
    })
    expect(resolved?.source).toBe("managed")
    expect(resolved?.version).toBe("v3.0.52")
    expect(resolved?.path).toBe(fs.realpathSync(managedBin))

    // When a newly packaged Desktop ships an even newer bundled binary, prefer it until updated
    fs.writeFileSync(
      path.join(bundledDir, "engine-manifest.json"),
      JSON.stringify({ version: "v3.0.60" })
    )
    const newerBundled = resolveLocalRayuBinaryWithMeta({
      isPackaged: true,
      resourcesPath,
      engineStorageDir,
      appRoot: path.join(tmpDir, "app"),
      env: {},
    })
    expect(newerBundled?.source).toBe("bundled")
    expect(newerBundled?.version).toBe("v3.0.60")
  })

  it("auto-downloads the latest engine when no local binary exists and launches it", async () => {
    const downloadedPath = path.join(tmpDir, "managed", "v3.0.52", "rayu")
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop", "external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(fakeClient)
    const spawnSpy = vi.fn().mockResolvedValue({ pid: 50001 })
    const ensureImpl = vi.fn().mockResolvedValue({
      binaryPath: downloadedPath,
      version: "v3.0.52",
      updated: true,
      source: "managed-downloaded" as const,
    })

    const daemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "missing.sock"),
      resolveBinary: () => undefined,
      engineStorageDir: path.join(tmpDir, "engine-storage"),
      autoUpdateEngine: true,
      ensureManagedBinaryImpl: ensureImpl,
      spawnSharedBridgeImpl: spawnSpy,
    })

    try {
      const status = await daemon.launchAndConnect("/tmp")
      expect(ensureImpl).toHaveBeenCalledTimes(1)
      expect(spawnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ binary: downloadedPath })
      )
      expect(status.connected).toBe(true)
      expect(status.managedEngineVersion).toBe("v3.0.52")
      expect(status.engineSource).toBe("managed")
    } finally {
      await daemon.shutdown()
    }
  })

  it("self-heals by downloading the latest managed engine when launching a stale binary fails", async () => {
    const downloadedPath = path.join(tmpDir, "managed", "v3.0.52", "rayu")
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop", "external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(fakeClient)
    const spawnSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("harness connection closed"))
      .mockResolvedValueOnce({ pid: 50002 })
    const ensureImpl = vi.fn().mockResolvedValue({
      binaryPath: downloadedPath,
      version: "v3.0.52",
      updated: true,
      source: "managed-downloaded" as const,
    })

    const daemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "self-heal.sock"),
      resolveBinary: () => "/tmp/stale-v3.0.38/rayu",
      engineStorageDir: path.join(tmpDir, "engine-storage"),
      autoUpdateEngine: true,
      ensureManagedBinaryImpl: ensureImpl,
      spawnSharedBridgeImpl: spawnSpy,
    })

    try {
      const status = await daemon.launchAndConnect("/tmp")
      expect(ensureImpl).toHaveBeenCalledWith(
        expect.objectContaining({ force: true })
      )
      expect(spawnSpy).toHaveBeenCalledTimes(2)
      expect(spawnSpy).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ binary: "/tmp/stale-v3.0.38/rayu" })
      )
      expect(spawnSpy).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ binary: downloadedPath })
      )
      expect(status.connected).toBe(true)
      expect(status.version).toBe("rayu/3.0.52")
    } finally {
      await daemon.shutdown()
    }
  })

  it("checkAndUpdateEngine downloads latest, emits progress, and restarts onto the upgraded engine", async () => {
    const engineStorageDir = path.join(tmpDir, "engine-storage")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const upgradedDir = path.join(engineStorageDir, "versions", "v3.0.52")
    fs.mkdirSync(upgradedDir, { recursive: true })
    const upgradedBin = path.join(upgradedDir, binName)
    fs.writeFileSync(upgradedBin, "upgraded", { mode: 0o755 })

    const oldClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.38",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const newClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockRejectedValue(
      new Error("ENOENT: no shared socket")
    )
    const launchSpy = vi
      .spyOn(RayucodeClient, "launch")
      .mockResolvedValueOnce(oldClient)
      .mockResolvedValueOnce(newClient)

    const checkUpdateImpl = vi.fn().mockImplementation(async (opts) => {
      opts.onProgress?.({
        phase: "downloading",
        version: "v3.0.52",
        percent: 50,
        message: "Downloading Rayu engine v3.0.52 (50%)...",
      })
      fs.writeFileSync(
        path.join(engineStorageDir, "current.json"),
        JSON.stringify({ version: "v3.0.52", binaryPath: upgradedBin })
      )
      return {
        checked: true,
        updated: true,
        currentVersion: "v3.0.52",
        latestVersion: "v3.0.52",
        binaryPath: upgradedBin,
      }
    })

    const instanceSocket = path.join(
      process.env.RAYU_HOME!,
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )
    const daemon = new RayuDaemonClient({
      socketPath: instanceSocket,
      resolveBinary: () => "/tmp/bundled-v3.0.38/rayu",
      engineStorageDir,
      autoUpdateEngine: true,
      checkAndUpdateManagedBinaryImpl: checkUpdateImpl,
    })

    const observedStates: string[] = []
    daemon.on("status", (st) => {
      if (st.engineUpdate?.state) {
        observedStates.push(st.engineUpdate.state)
      }
    })

    try {
      await daemon.launchAndConnect("/tmp")
      const res = await daemon.checkAndUpdateEngine({ force: true })
      expect(res.updated).toBe(true)
      expect(res.restarted).toBe(true)
      expect(res.currentVersion).toBe("v3.0.52")
      expect(oldClient.close).toHaveBeenCalled()
      expect(launchSpy).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ binary: fs.realpathSync(upgradedBin) })
      )
      expect(observedStates).toContain("checking")
      expect(observedStates).toContain("downloading")
      expect(observedStates).toContain("restarting")
      expect(observedStates).toContain("updated")
      expect(daemon.getStatus().version).toBe("rayu/3.0.52")
    } finally {
      await daemon.shutdown()
    }
  })

  it("clears engineUpdate state from restarting to updated/error after auto-download inside launchAndConnect", async () => {
    const downloadedPath = path.join(tmpDir, "managed", "v3.0.52", "rayu")
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop", "external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(fakeClient)
    const ensureImpl = vi.fn().mockImplementation(async (opts) => {
      opts.onProgress?.({
        phase: "ready",
        version: "v3.0.52",
        percent: 100,
        message: "Rayu engine v3.0.52 installed — starting daemon...",
      })
      return {
        binaryPath: downloadedPath,
        version: "v3.0.52",
        updated: true,
        source: "managed-downloaded" as const,
      }
    })

    const daemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "clear-restarting.sock"),
      resolveBinary: () => undefined,
      engineStorageDir: path.join(tmpDir, "engine-storage"),
      autoUpdateEngine: true,
      ensureManagedBinaryImpl: ensureImpl,
      spawnSharedBridgeImpl: vi.fn().mockResolvedValue({ pid: 50003 }),
    })

    try {
      const status = await daemon.launchAndConnect("/tmp")
      expect(status.connected).toBe(true)
      expect(status.engineUpdate?.state).toBe("updated")
    } finally {
      await daemon.shutdown()
    }

    // Failure after auto-download must also clear restarting -> error
    const failingDaemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "fail-after-download.sock"),
      resolveBinary: () => undefined,
      engineStorageDir: path.join(tmpDir, "engine-storage-2"),
      autoUpdateEngine: true,
      ensureManagedBinaryImpl: ensureImpl,
      spawnSharedBridgeImpl: vi.fn().mockRejectedValueOnce(new Error("spawn ENOEXEC")),
    })
    try {
      const failedStatus = await failingDaemon.launchAndConnect("/tmp")
      expect(failedStatus.connected).toBe(false)
      expect(failedStatus.engineUpdate?.state).toBe("error")
    } finally {
      await failingDaemon.shutdown()
    }
  })

  it("handles unexpected exceptions in checkAndUpdateEngine and omits bundled hint for offline repair", async () => {
    const throwingDaemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "throw-update.sock"),
      resolveBinary: () => "/tmp/bundled/rayu",
      bundledEngineVersion: "v3.0.52",
      engineStorageDir: path.join(tmpDir, "engine-storage-throw"),
      autoUpdateEngine: true,
      checkAndUpdateManagedBinaryImpl: vi
        .fn()
        .mockRejectedValue(new Error("disk quota exceeded")),
    })
    try {
      const res = await throwingDaemon.checkAndUpdateEngine({ force: true })
      expect(res.error).toContain("disk quota exceeded")
      expect(throwingDaemon.getStatus().engineUpdate?.state).toBe("error")
    } finally {
      await throwingDaemon.shutdown()
    }

    // Offline forced check with no managed binary must omit bundled hint so a fresh copy is fetched
    let capturedHint: string | undefined = "sentinel"
    const repairStorage = path.join(tmpDir, "engine-storage-repair")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const repairedDir = path.join(repairStorage, "versions", "v3.0.52")
    fs.mkdirSync(repairedDir, { recursive: true })
    const repairedBin = path.join(repairedDir, binName)
    fs.writeFileSync(repairedBin, "repaired", { mode: 0o755 })

    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop", "external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(fakeClient)

    const repairDaemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "offline-repair.sock"),
      resolveBinary: () => "/tmp/broken-bundled/rayu",
      bundledEngineVersion: "v3.0.52",
      engineStorageDir: repairStorage,
      autoUpdateEngine: true,
      spawnSharedBridgeImpl: vi.fn().mockResolvedValue({ pid: 50004 }),
      checkAndUpdateManagedBinaryImpl: vi.fn().mockImplementation(async (opts) => {
        capturedHint = opts.installedVersionHint
        fs.writeFileSync(
          path.join(repairStorage, "current.json"),
          JSON.stringify({ version: "v3.0.52", binaryPath: repairedBin })
        )
        return {
          checked: true,
          updated: true,
          currentVersion: "v3.0.52",
          latestVersion: "v3.0.52",
          binaryPath: repairedBin,
        }
      }),
    })
    try {
      const res = await repairDaemon.checkAndUpdateEngine({ force: true })
      expect(capturedHint).toBeUndefined()
      expect(res.updated).toBe(true)
      expect(res.restarted).toBe(true)
      expect(repairDaemon.getStatus().connected).toBe(true)
    } finally {
      await repairDaemon.shutdown()
    }
  })

  it("defers upgrade while a turn is active and applies automatically when the turn finishes", async () => {
    const engineStorageDir = path.join(tmpDir, "engine-storage-defer")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const upgradedDir = path.join(engineStorageDir, "versions", "v3.0.53")
    fs.mkdirSync(upgradedDir, { recursive: true })
    const upgradedBin = path.join(upgradedDir, binName)
    fs.writeFileSync(upgradedBin, "upgraded", { mode: 0o755 })

    const oldClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_busy_1",
        status: "running",
      }),
      detachSession: vi.fn().mockResolvedValue(undefined),
      setPermissionMode: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const newClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.53",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      attachSession: vi.fn().mockResolvedValue({
        session_id: "sess_busy_1",
        status: "idle",
      }),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockRejectedValue(
      new Error("ENOENT: no shared socket")
    )
    const launchSpy = vi
      .spyOn(RayucodeClient, "launch")
      .mockResolvedValueOnce(oldClient)
      .mockResolvedValueOnce(newClient)

    const instanceSocket = path.join(
      process.env.RAYU_HOME!,
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )
    const daemon = new RayuDaemonClient({
      socketPath: instanceSocket,
      resolveBinary: () => "/tmp/bundled-v3.0.52/rayu",
      engineStorageDir,
      autoUpdateEngine: true,
      checkAndUpdateManagedBinaryImpl: vi.fn().mockImplementation(async () => {
        fs.writeFileSync(
          path.join(engineStorageDir, "current.json"),
          JSON.stringify({ version: "v3.0.53", binaryPath: upgradedBin })
        )
        return {
          checked: true,
          updated: true,
          currentVersion: "v3.0.53",
          latestVersion: "v3.0.53",
          binaryPath: upgradedBin,
        }
      }),
    })

    try {
      await daemon.launchAndConnect("/tmp")
      await daemon.attachSession("sess_busy_1")
      // Mark turn active via streaming event
      ;(oldClient as unknown as EventEmitter).emit("event", {
        ev: "session_status",
        session_id: "sess_busy_1",
        status: "running",
      })

      const res = await daemon.checkAndUpdateEngine({ force: true })
      expect(res.deferred).toBe(true)
      expect(res.restarted).toBe(false)
      expect(launchSpy).toHaveBeenCalledTimes(1)
      expect(daemon.getStatus().engineUpdate?.state).toBe("pending_restart")

      // Completing via session_status idle automatically triggers the deferred upgrade
      ;(oldClient as unknown as EventEmitter).emit("event", {
        ev: "session_status",
        session_id: "sess_busy_1",
        status: "idle",
      })

      await vi.waitFor(() => {
        expect(launchSpy).toHaveBeenCalledTimes(2)
        expect(daemon.getStatus().version).toBe("rayu/3.0.53")
        expect(daemon.getStatus().engineUpdate?.state).toBe("updated")
      })
    } finally {
      await daemon.shutdown()
    }
  })

  it("background update check waits for in-flight launch and avoids double-restarting when already on latest", async () => {
    const engineStorageDir = path.join(tmpDir, "engine-storage-race")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const v52Dir = path.join(engineStorageDir, "versions", "v3.0.52")
    fs.mkdirSync(v52Dir, { recursive: true })
    const v52Bin = path.join(v52Dir, binName)
    fs.writeFileSync(v52Bin, "v52", { mode: 0o755 })
    fs.writeFileSync(
      path.join(engineStorageDir, "current.json"),
      JSON.stringify({ version: "v3.0.52", binaryPath: v52Bin })
    )

    let releaseSpawn!: () => void
    const fakeClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop", "external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(fakeClient)
    const spawnSpy = vi.fn().mockImplementationOnce(
      () =>
        new Promise<{ pid?: number }>((resolve) => {
          releaseSpawn = () => resolve({ pid: 50005 })
        })
    )

    const daemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "race.sock"),
      resolveBinary: () => v52Bin,
      engineStorageDir,
      autoUpdateEngine: true,
      spawnSharedBridgeImpl: spawnSpy,
      checkAndUpdateManagedBinaryImpl: vi.fn().mockResolvedValue({
        checked: true,
        updated: false,
        currentVersion: "v3.0.52",
        latestVersion: "v3.0.52",
        binaryPath: v52Bin,
      }),
    })

    try {
      const launchPromise = daemon.launchAndConnect("/tmp")
      const bgPromise = daemon.checkAndUpdateEngine({
        force: false,
        background: true,
      })
      await vi.waitFor(() => expect(releaseSpawn).toBeTypeOf("function"))
      releaseSpawn()
      await launchPromise
      const bgRes = await bgPromise
      expect(bgRes.restarted).toBe(false)
      expect(spawnSpy).toHaveBeenCalledTimes(1)
    } finally {
      await daemon.shutdown()
    }
  })

  it("DC-3: restartForEngineUpgrade stops the desktop-instance daemon even after owned launcher close preserves it", async () => {
    const engineStorageDir = path.join(tmpDir, "engine-storage-tg-upgrade")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const v52Dir = path.join(engineStorageDir, "versions", "v3.0.52")
    const v53Dir = path.join(engineStorageDir, "versions", "v3.0.53")
    fs.mkdirSync(v52Dir, { recursive: true })
    fs.mkdirSync(v53Dir, { recursive: true })
    const v52Bin = path.join(v52Dir, binName)
    const v53Bin = path.join(v53Dir, binName)
    fs.writeFileSync(v52Bin, "v52", { mode: 0o755 })
    fs.writeFileSync(v53Bin, "v53", { mode: 0o755 })

    const oldClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.52",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const newClient = Object.assign(new EventEmitter(), {
      server: "rayu/3.0.53",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "launch")
      .mockResolvedValueOnce(oldClient)
      .mockResolvedValueOnce(newClient)

    const instanceSocket = path.join(
      process.env.RAYU_HOME!,
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )
    const daemon = new RayuDaemonClient({
      socketPath: instanceSocket,
      resolveBinary: () => v52Bin,
      engineStorageDir,
      autoUpdateEngine: false,
      checkAndUpdateManagedBinaryImpl: vi.fn().mockResolvedValue({
        checked: true,
        updated: true,
        currentVersion: "v3.0.52",
        latestVersion: "v3.0.53",
        binaryPath: v53Bin,
      }),
    })

    const stopExternalSpy = vi
      .spyOn(
        daemon as unknown as {
          stopExternalDesktopInstanceBridgeAndDaemonBestEffort: (
            binaryPath: string,
            instanceHome: string
          ) => Promise<void>
        },
        "stopExternalDesktopInstanceBridgeAndDaemonBestEffort"
      )
      .mockResolvedValue(undefined)

    try {
      await daemon.launchAndConnect("/tmp")
      const res = await daemon.checkAndUpdateEngine({
        force: true,
        background: false,
      })
      expect(res.restarted).toBe(true)
      expect(oldClient.close).toHaveBeenCalledTimes(1)
      expect(stopExternalSpy).toHaveBeenCalledWith(
        v53Bin,
        expect.stringContaining("desktop-instance")
      )
    } finally {
      await daemon.shutdown()
    }
  })

  it("reports an error instead of falsely succeeding when restart reconnects to an older engine version", async () => {
    const engineStorageDir = path.join(tmpDir, "engine-storage-stale-restart")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const v52Dir = path.join(engineStorageDir, "versions", "v3.0.52")
    const v53Dir = path.join(engineStorageDir, "versions", "v3.0.53")
    fs.mkdirSync(v52Dir, { recursive: true })
    fs.mkdirSync(v53Dir, { recursive: true })
    const v52Bin = path.join(v52Dir, binName)
    const v53Bin = path.join(v53Dir, binName)
    fs.writeFileSync(v52Bin, "v52", { mode: 0o755 })
    fs.writeFileSync(v53Bin, "v53", { mode: 0o755 })

    const oldClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.52",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const staleReconnectedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.52",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "launch")
      .mockResolvedValueOnce(oldClient)
      .mockResolvedValueOnce(staleReconnectedClient)

    const instanceSocket = path.join(
      process.env.RAYU_HOME!,
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )
    const daemon = new RayuDaemonClient({
      socketPath: instanceSocket,
      resolveBinary: () => v52Bin,
      engineStorageDir,
      autoUpdateEngine: false,
      checkAndUpdateManagedBinaryImpl: vi.fn().mockResolvedValue({
        checked: true,
        updated: true,
        currentVersion: "v3.0.53",
        latestVersion: "v3.0.53",
        binaryPath: v53Bin,
      }),
    })

    vi.spyOn(
      daemon as unknown as {
        stopExternalDesktopInstanceBridgeAndDaemonBestEffort: (
          binaryPath: string | undefined,
          instanceHome: string
        ) => Promise<void>
      },
      "stopExternalDesktopInstanceBridgeAndDaemonBestEffort"
    ).mockResolvedValue(undefined)

    try {
      await daemon.launchAndConnect("/tmp")
      const res = await daemon.checkAndUpdateEngine({
        force: true,
        background: false,
      })
      expect(res.restarted).toBe(false)
      expect(res.error).toMatch(/stayed on v3\.0\.52/i)
      expect(daemon.getStatus().engineUpdate?.state).toBe("error")
    } finally {
      await daemon.shutdown()
    }
  })

  it("shutdown({ stopExternalDesktopInstance: true }) stops lingering desktop-instance engine before app update", async () => {
    const daemon = new RayuDaemonClient({
      socketPath: path.join(tmpDir, "update-shutdown.sock"),
      resolveBinary: () => "/tmp/fake-rayu",
      autoUpdateEngine: false,
    })

    const stopExternalSpy = vi
      .spyOn(
        daemon as unknown as {
          stopExternalDesktopInstanceBridgeAndDaemonBestEffort: (
            binaryPath: string | undefined,
            instanceHome: string
          ) => Promise<void>
        },
        "stopExternalDesktopInstanceBridgeAndDaemonBestEffort"
      )
      .mockResolvedValue(undefined)

    await daemon.shutdown({ stopExternalDesktopInstance: true })
    expect(stopExternalSpy).toHaveBeenCalledTimes(1)
    expect(stopExternalSpy).toHaveBeenCalledWith(
      "/tmp/fake-rayu",
      expect.stringContaining("desktop-instance")
    )
  })

  it("replaces a stale adopted desktop-instance bridge when a newer managed engine is installed locally", async () => {
    const engineStorageDir = path.join(tmpDir, "engine-storage-stale-adopt")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const v63Dir = path.join(engineStorageDir, "versions", "v3.0.63")
    fs.mkdirSync(v63Dir, { recursive: true })
    const v63Bin = path.join(v63Dir, binName)
    fs.writeFileSync(v63Bin, "v63", { mode: 0o755 })
    fs.writeFileSync(
      path.join(engineStorageDir, "current.json"),
      JSON.stringify({
        version: "v3.0.63",
        binaryPath: v63Bin,
        installedAt: new Date().toISOString(),
        assetName: "rayu.tar.gz",
        sha256: "0".repeat(64),
      })
    )

    const staleAdopted = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.59",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const freshLaunched = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.63",
      capabilities: ["external_sessions"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    const instanceSocket = path.join(
      process.env.RAYU_HOME ?? path.join(os.homedir(), ".rayu"),
      "desktop-instance",
      "run",
      "rayu-api.sock"
    )

    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(staleAdopted)
    vi.spyOn(RayucodeClient, "launch").mockResolvedValueOnce(freshLaunched)

    const daemon = new RayuDaemonClient({
      socketPath: instanceSocket,
      isPackaged: true,
      engineStorageDir,
      autoUpdateEngine: false,
    })

    const stopExternalSpy = vi
      .spyOn(
        daemon as unknown as {
          stopExternalDesktopInstanceBridgeAndDaemonBestEffort: (
            binaryPath: string | undefined,
            instanceHome: string
          ) => Promise<void>
        },
        "stopExternalDesktopInstanceBridgeAndDaemonBestEffort"
      )
      .mockResolvedValue(undefined)

    try {
      const client = await daemon.connect("/tmp")
      expect(client).toBe(freshLaunched)
      expect(staleAdopted.close).toHaveBeenCalledTimes(1)
      expect(stopExternalSpy).toHaveBeenCalledWith(
        fs.realpathSync(v63Bin),
        expect.stringContaining("desktop-instance")
      )
      expect(daemon.getStatus().version).toBe("rayu-harness-api-bridge/3.0.63")
    } finally {
      await daemon.shutdown()
    }
  })

  it("v1.21 shared engine: defaults engine store to resolveSharedEngineStoreDir, rejects legacy Node CLI, and uses idle-only upgradeRuntime without killing shared daemon on busy or shutdown", async () => {
    delete process.env.RAYU_API_SOCKET
    expect(getDesktopManagedEngineDir()).toBe(resolveSharedEngineStoreDir())

    const sharedStore = path.join(tmpDir, "shared-store")
    fs.mkdirSync(sharedStore, { recursive: true })
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const v70Bin = path.join(sharedStore, "versions", "3.0.70", binName)
    const v71Bin = path.join(sharedStore, "versions", "3.0.71", binName)
    fs.mkdirSync(path.dirname(v70Bin), { recursive: true })
    fs.mkdirSync(path.dirname(v71Bin), { recursive: true })
    fs.writeFileSync(v70Bin, "rust-3.0.70", { mode: 0o755 })
    fs.writeFileSync(v71Bin, "rust-3.0.71", { mode: 0o755 })

    let upgradeCalls = 0
    const sharedV70 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.70",
      capabilities: [
        SHARED_DAEMON_CAPABILITY,
        UPGRADE_RUNTIME_CAPABILITY,
        "multi_product_sessions",
        "product_isolation",
        "product:desktop",
      ],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      upgradeRuntime: vi.fn().mockImplementation(async (candidate: string) => {
        upgradeCalls += 1
        expect(candidate).toBe(v71Bin)
        if (upgradeCalls === 1) {
          return {
            status: "busy" as const,
            message: "VS Code turn is active",
          }
        }
        return {
          status: "upgrading" as const,
          message: "Upgrading shared daemon",
          version: "3.0.71",
        }
      }),
    }) as unknown as RayucodeClient

    const sharedV71 = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.71",
      capabilities: [
        SHARED_DAEMON_CAPABILITY,
        UPGRADE_RUNTIME_CAPABILITY,
        "multi_product_sessions",
        "product_isolation",
        "product:desktop",
      ],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect")
      .mockRejectedValueOnce(new Error("ENOENT: not started yet"))
      .mockResolvedValueOnce(sharedV70)
      .mockResolvedValueOnce(sharedV71)

    const spawnSpy = vi.fn().mockResolvedValue({ pid: 61616 })
    const ensureImpl = vi.fn().mockResolvedValue({
      binaryPath: v70Bin,
      version: "v3.0.70",
      updated: true,
      source: "managed-downloaded" as const,
    })

    const daemon = new RayuDaemonClient({
      resolveBinary: () => "/usr/local/bin/legacy-node-rayu",
      engineStorageDir: sharedStore,
      autoUpdateEngine: true,
      validateRustBinaryImpl: vi.fn().mockResolvedValue({
        valid: false,
        reason: "legacy Node rayu-cli",
      }),
      ensureManagedBinaryImpl: ensureImpl,
      spawnSharedBridgeImpl: spawnSpy,
      checkAndUpdateManagedBinaryImpl: vi.fn().mockResolvedValue({
        checked: true,
        updated: true,
        currentVersion: "v3.0.71",
        latestVersion: "v3.0.71",
        binaryPath: v71Bin,
      }),
    })

    const stopExternalSpy = vi.spyOn(
      daemon as unknown as {
        stopExternalDesktopInstanceBridgeAndDaemonBestEffort: () => Promise<void>
      },
      "stopExternalDesktopInstanceBridgeAndDaemonBestEffort"
    )

    try {
      const started = await daemon.checkConnection("/tmp")
      expect(started.connected).toBe(true)
      expect(ensureImpl).toHaveBeenCalledTimes(1)
      expect(spawnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          binary: v70Bin,
          socketPath: sharedApiSocketPath(),
        })
      )
      expect(spawnSpy.mock.calls[0]?.[0]?.env?.RAYU_PRODUCT).toBeUndefined()

      const upgradeCapability = sharedV70.capabilities.indexOf(UPGRADE_RUNTIME_CAPABILITY)
      sharedV70.capabilities.splice(upgradeCapability, 1)
      const unsupported = await daemon.checkAndUpdateEngine({ force: true })
      sharedV70.capabilities.push(UPGRADE_RUNTIME_CAPABILITY)
      expect(unsupported.error).toMatch(/idle upgrades/i)
      expect(sharedV70.close).not.toHaveBeenCalled()
      expect(spawnSpy).toHaveBeenCalledTimes(1)

      // First upgrade hits "busy" (VS Code active turn): MUST defer without closing or killing!
      const busyRes = await daemon.checkAndUpdateEngine({ force: true })
      expect(busyRes.deferred).toBe(true)
      expect(busyRes.restarted).toBe(false)
      expect(sharedV70.close).not.toHaveBeenCalled()
      expect(stopExternalSpy).not.toHaveBeenCalled()

      // Second upgrade succeeds via atomic idle upgrade_runtime_v1 (no stop/kill, clean reconnect)
      const okRes = await daemon.checkAndUpdateEngine({ force: true })
      expect(okRes.deferred).toBe(false)
      expect(okRes.restarted).toBe(true)
      expect(sharedV70.close).toHaveBeenCalledTimes(1)
      expect(stopExternalSpy).not.toHaveBeenCalled()
      expect(daemon.getStatus().version).toBe("rayu-harness-api-bridge/3.0.71")

      // shutdown() on shared daemon closes ONLY Desktop's client socket and NEVER stops shared daemon
      await daemon.shutdown({ stopExternalDesktopInstance: true })
      expect(sharedV71.close).toHaveBeenCalledTimes(1)
      expect(stopExternalSpy).not.toHaveBeenCalled()
    } finally {
      await daemon.shutdown()
    }
  })

  it("v1.21 shared engine: falls back to legacy isolated desktop-instance when a < v1.21 CLI daemon occupies sharedApiSocketPath", async () => {
    delete process.env.RAYU_API_SOCKET
    const legacyCliDaemon = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.50",
      capabilities: ["external_sessions", "product_isolation", "product:cli"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient
    const isolatedDesktopDaemon = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.60",
      capabilities: ["external_sessions", "product_isolation", "product:desktop"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect").mockResolvedValueOnce(legacyCliDaemon)
    const launchSpy = vi
      .spyOn(RayucodeClient, "launch")
      .mockResolvedValueOnce(isolatedDesktopDaemon)

    const daemon = new RayuDaemonClient({
      resolveBinary: () => "/usr/local/bin/rayu",
      autoUpdateEngine: false,
    })

    try {
      const client = await daemon.connect("/tmp")
      expect(client).toBe(isolatedDesktopDaemon)
      expect(legacyCliDaemon.close).toHaveBeenCalledTimes(1)
      expect(launchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          product: DESKTOP_PRODUCT,
        })
      )
      expect(daemon.getStatus().socketPath).toContain("desktop-instance")
    } finally {
      await daemon.shutdown()
    }
  })

  it("N-2: rejects a tampered bundled binary on BundledBinaryIntegrityError and falls through to verified auto-download", async () => {
    delete process.env.RAYU_API_SOCKET
    const bundledBin = path.join(tmpDir, "bundled", "rayu")
    fs.mkdirSync(path.dirname(bundledBin), { recursive: true })
    fs.writeFileSync(bundledBin, "tampered", { mode: 0o755 })
    fs.writeFileSync(
      path.join(path.dirname(bundledBin), "engine-manifest.json"),
      JSON.stringify({ version: "v3.0.70", binarySha256: "a".repeat(64) })
    )

    const downloadedBin = path.join(tmpDir, "store", "versions", "3.0.71", "rayu")
    const sharedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.71",
      capabilities: [SHARED_DAEMON_CAPABILITY, "product:desktop"],
      ping: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
    }) as unknown as RayucodeClient

    vi.spyOn(RayucodeClient, "connect")
      .mockRejectedValueOnce(new Error("ENOENT"))
      .mockResolvedValueOnce(sharedClient)
    const spawnSpy = vi.fn().mockResolvedValue({ pid: 77777 })
    const ensureImpl = vi.fn().mockResolvedValue({
      binaryPath: downloadedBin,
      version: "v3.0.71",
      updated: true,
      source: "managed-downloaded" as const,
    })

    const daemon = new RayuDaemonClient({
      engineStorageDir: path.join(tmpDir, "store"),
      autoUpdateEngine: true,
      resolveBinary: () => bundledBin,
      seedBundledBinaryImpl: async () => {
        throw new BundledBinaryIntegrityError("SHA-256 mismatch")
      },
      ensureManagedBinaryImpl: ensureImpl,
      spawnSharedBridgeImpl: spawnSpy,
    })

    // Simulate resolveBinaryWithSource returning a bundled candidate
    vi.spyOn(
      daemon as unknown as {
        resolveBinaryWithSource: () => { path: string; source: "bundled"; version: string }
      },
      "resolveBinaryWithSource"
    ).mockReturnValue({
      path: bundledBin,
      source: "bundled",
      version: "v3.0.70",
    })

    try {
      const status = await daemon.checkConnection("/tmp")
      expect(status.connected).toBe(true)
      expect(ensureImpl).toHaveBeenCalledTimes(1)
      expect(spawnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ binary: downloadedBin })
      )
      expect(spawnSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ binary: bundledBin })
      )
    } finally {
      await daemon.shutdown()
    }
  })

  describe("an engine that came with the app", () => {
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    let resourcesPath: string
    let withTheApp: string
    let sharedStore: string
    let inSharedStore: string

    const addEngine = (file: string, content: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content, { mode: 0o755 })
    }
    const answers = (version: string) => {
      const client = Object.assign(new EventEmitter(), {
        server: `rayu-harness-api-bridge/${version}`,
        capabilities: [SHARED_DAEMON_CAPABILITY, "product:desktop"],
        ping: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
      }) as unknown as RayucodeClient
      vi.spyOn(RayucodeClient, "connect")
        .mockRejectedValueOnce(new Error("ENOENT"))
        .mockResolvedValue(client)
    }

    beforeEach(() => {
      delete process.env.RAYU_API_SOCKET
      delete process.env.RAYU_BINARY
      resourcesPath = path.join(tmpDir, "app", "resources")
      withTheApp = path.join(resourcesPath, "bin", binName)
      addEngine(withTheApp, "engine")
      fs.writeFileSync(
        path.join(resourcesPath, "bin", "engine-manifest.json"),
        JSON.stringify({ version: "v3.0.138" })
      )
      sharedStore = path.join(tmpDir, "store")
      inSharedStore = path.join(sharedStore, "versions", "3.0.150", binName)
      addEngine(inSharedStore, "engine")
      fs.writeFileSync(
        path.join(sharedStore, "current.json"),
        JSON.stringify({ version: "3.0.150", binaryPath: inSharedStore })
      )
    })

    it("is the only one that an app from the Microsoft Store runs", async () => {
      answers("3.0.138")
      const spawn = vi.fn().mockResolvedValue({ pid: 1 })
      const others = { copy: vi.fn(), download: vi.fn(), update: vi.fn() }
      const daemon = new RayuDaemonClient({
        isPackaged: true,
        windowsStore: true,
        resourcesPath,
        engineStorageDir: sharedStore,
        autoUpdateEngine: true,
        spawnSharedBridgeImpl: spawn,
        seedBundledBinaryImpl: others.copy,
        ensureManagedBinaryImpl: others.download,
        checkAndUpdateManagedBinaryImpl: others.update,
      })
      try {
        const status = await daemon.checkConnection("/tmp")
        expect(status).toMatchObject({ connected: true, engineSource: "bundled" })
        expect(status.managedEngineVersion).toBeUndefined()
        expect(spawn).toHaveBeenCalledTimes(1)
        expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ binary: withTheApp }))

        const update = await daemon.checkAndUpdateEngine({ force: true })
        expect(update.updated).toBe(false)
        expect(update.error).toBeUndefined()
        for (const other of Object.values(others)) expect(other).not.toHaveBeenCalled()
      } finally {
        await daemon.shutdown()
      }
    })

    it.each([
      { is: "signed", content: "engine with a signature", starts: 2, connected: true },
      { is: "the same file", content: "engine", starts: 1, connected: false },
    ])("helps after a block only if it is not the same: $is", async ({ content, starts, connected }) => {
      addEngine(withTheApp, content)
      answers("3.0.138")
      const spawn = vi
        .fn()
        .mockResolvedValue({ pid: 1 })
        .mockRejectedValueOnce(new EngineBlockedError("smart-app-control"))
      const daemon = new RayuDaemonClient({
        isPackaged: true,
        resourcesPath,
        engineStorageDir: sharedStore,
        autoUpdateEngine: true,
        spawnSharedBridgeImpl: spawn,
      })
      try {
        const status = await daemon.checkConnection("/tmp")
        expect(status.connected).toBe(connected)
        expect(status.blockedBy).toBe(connected ? undefined : "smart-app-control")
        expect(spawn).toHaveBeenCalledTimes(starts)
        expect(spawn).toHaveBeenLastCalledWith(
          expect.objectContaining({ binary: connected ? withTheApp : fs.realpathSync(inSharedStore) })
        )
      } finally {
        await daemon.shutdown()
      }
    })
  })

  it("hasLeftoverLegacyDesktopInstance detects live Windows legacy desktop-instance daemons without requiring a Unix socket file", () => {
    const instanceHome = path.join(tmpDir, "desktop-instance")
    const canonicalHome = path.join(tmpDir, "canonical")
    const findBridgePids = vi.fn().mockReturnValue([])
    const readDaemonPids = vi.fn().mockReturnValue([])

    // Fresh Windows install: no registry PID and no legacy run dir -> fast false without process scan.
    expect(
      hasLeftoverLegacyDesktopInstance(instanceHome, canonicalHome, {
        platform: "win32",
        findBridgePids,
        readDaemonPids,
      })
    ).toBe(false)
    expect(readDaemonPids).toHaveBeenCalledTimes(1)
    expect(findBridgePids).not.toHaveBeenCalled()

    // Live legacy daemon registered in servers.json on Windows -> true (triggers retirement).
    readDaemonPids.mockReturnValueOnce([4242])
    expect(
      hasLeftoverLegacyDesktopInstance(instanceHome, canonicalHome, {
        platform: "win32",
        findBridgePids,
        readDaemonPids,
      })
    ).toBe(true)
    expect(findBridgePids).not.toHaveBeenCalled()

    // Legacy run directory present with a live api-bridge process on Windows -> true.
    fs.mkdirSync(path.join(instanceHome, "run"), { recursive: true })
    findBridgePids.mockReturnValueOnce([5151])
    expect(
      hasLeftoverLegacyDesktopInstance(instanceHome, canonicalHome, {
        platform: "win32",
        findBridgePids,
        readDaemonPids,
      })
    ).toBe(true)
    expect(findBridgePids).toHaveBeenCalledTimes(1)

    // Non-Windows still checks for the Unix socket file directly.
    expect(
      hasLeftoverLegacyDesktopInstance(instanceHome, canonicalHome, {
        platform: "linux",
        findBridgePids,
        readDaemonPids,
      })
    ).toBe(false)
    fs.writeFileSync(path.join(instanceHome, "run", "rayu-api.sock"), "")
    expect(
      hasLeftoverLegacyDesktopInstance(instanceHome, canonicalHome, {
        platform: "linux",
        findBridgePids,
        readDaemonPids,
      })
    ).toBe(true)
  })

  it.each([
    { second: "upgrading", tools: ["set", "taken back"] },
    { second: "busy", tools: ["set", "taken back", "set"] },
  ])(
    "takes its tools back when an older engine refuses an upgrade because of them ($second)",
    async ({ second, tools }) => {
      const store = path.join(tmpDir, "shared-builds")
      const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
      const newBin = path.join(store, "versions", "3.0.128", binName)
      fs.mkdirSync(path.dirname(newBin), { recursive: true })
      fs.writeFileSync(newBin, "fake-rayu-binary", { mode: 0o700 })

      const seen: string[] = []
      const engine = (version: string, methods: object) =>
        Object.assign(new EventEmitter(), {
          server: `rayu-harness-api-bridge/${version}`,
          capabilities: [SHARED_DAEMON_CAPABILITY, UPGRADE_RUNTIME_CAPABILITY, "product:desktop"],
          close: vi.fn().mockResolvedValue(undefined),
          ...methods,
        })
      const refused =
        "Runtime upgrade deferred without interrupting work: session-local SDK tool restrictions/callbacks must be reconfigured before an automatic upgrade can proceed"
      const oldEngine = engine("3.0.127", {
        attachSession: vi.fn().mockResolvedValue({ session_id: "sess_open", status: "idle" }),
        configureTools: vi.fn(async (_id: string, options: { custom?: unknown[] }) => {
          seen.push(options.custom?.length ? "set" : "taken back")
        }),
        upgradeRuntime: vi
          .fn()
          .mockResolvedValueOnce({ status: "busy", message: refused })
          .mockResolvedValue({ status: second, message: "", version: "3.0.128" }),
      })
      vi.spyOn(RayucodeClient, "connect")
        .mockResolvedValueOnce(oldEngine as unknown as RayucodeClient)
        .mockResolvedValue(engine("3.0.128", {}) as unknown as RayucodeClient)

      const daemon = new RayuDaemonClient({
        engineStorageDir: store,
        autoUpdateEngine: false,
        checkAndUpdateManagedBinaryImpl: vi.fn().mockResolvedValue({
          checked: true,
          updated: true,
          currentVersion: "3.0.128",
          latestVersion: "3.0.128",
          binaryPath: newBin,
        }),
      })
      try {
        await daemon.connect()
        await daemon.attachSession("sess_open")
        const result = await daemon.checkAndUpdateEngine({ force: true })
        expect(oldEngine.upgradeRuntime).toHaveBeenCalledTimes(2)
        expect(seen).toEqual(tools)
        expect(result.deferred).toBe(second === "busy")
        expect(daemon.getStatus().version).toBe(
          `rayu-harness-api-bridge/${second === "busy" ? "3.0.127" : "3.0.128"}`
        )
      } finally {
        await daemon.shutdown()
      }
    }
  )

  it("shared engine upgrade recovers cleanly when older bridge closes stream before flushing upgrade_runtime_result", async () => {
    const sharedStore = path.join(tmpDir, "shared-builds")
    const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
    const newBin = path.join(sharedStore, "versions", "3.0.98", binName)
    fs.mkdirSync(path.dirname(newBin), { recursive: true })
    fs.writeFileSync(newBin, "fake-rayu-binary", { mode: 0o700 })

    const oldClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.70",
      capabilities: [SHARED_DAEMON_CAPABILITY, UPGRADE_RUNTIME_CAPABILITY, "product:desktop"],
      close: vi.fn().mockResolvedValue(undefined),
      upgradeRuntime: vi
        .fn()
        .mockRejectedValue(new HarnessError("disconnected", "harness API stream closed")),
    })
    const upgradedClient = Object.assign(new EventEmitter(), {
      server: "rayu-harness-api-bridge/3.0.98",
      capabilities: [SHARED_DAEMON_CAPABILITY, UPGRADE_RUNTIME_CAPABILITY, "product:desktop"],
      close: vi.fn().mockResolvedValue(undefined),
    })

    const connectSpy = vi
      .spyOn(RayucodeClient, "connect")
      .mockResolvedValueOnce(oldClient as unknown as RayucodeClient)
      .mockResolvedValue(upgradedClient as unknown as RayucodeClient)

    const daemon = new RayuDaemonClient({
      engineStorageDir: sharedStore,
      autoUpdateEngine: false,
      checkAndUpdateManagedBinaryImpl: vi.fn().mockResolvedValue({
        checked: true,
        updated: true,
        currentVersion: "3.0.98",
        latestVersion: "3.0.98",
        binaryPath: newBin,
      }),
    })
    try {
      await daemon.connect()
      const res = await daemon.checkAndUpdateEngine({ force: true })
      expect(res.updated).toBe(true)
      expect(res.restarted).toBe(true)
      expect(res.error).toBeUndefined()
      expect(daemon.getStatus().connected).toBe(true)
      expect(daemon.getStatus().version).toBe("rayu-harness-api-bridge/3.0.98")
      expect(oldClient.upgradeRuntime).toHaveBeenCalledTimes(1)
      expect(connectSpy).toHaveBeenCalled()
    } finally {
      await daemon.shutdown()
    }
  })
})
