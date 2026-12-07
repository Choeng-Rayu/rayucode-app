/** @vitest-environment node */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { RayuDaemonClient } from "../electron/daemon-client"

const BIN_NAME = process.platform === "win32" ? "rayu.exe" : "rayu"
const APP_ROOT = path.resolve(__dirname, "..")
const SIBLING_ENGINE_ROOT = path.resolve(APP_ROOT, "..", "rayucode-v2")
const BUILDER_OS =
  process.platform === "darwin"
    ? "mac"
    : process.platform === "win32"
      ? "win"
      : "linux"
const BUILDER_ARCH = process.arch === "arm64" ? "arm64" : "x64"
const SELFDEV_BINARY =
  [
    process.env.RAYU_BINARY?.trim(),
    path.join(SIBLING_ENGINE_ROOT, "target", "selfdev", BIN_NAME),
    path.join(SIBLING_ENGINE_ROOT, "target", "release", BIN_NAME),
    path.join(APP_ROOT, "resources", "bin", `${BUILDER_OS}-${BUILDER_ARCH}`, BIN_NAME),
  ].find((candidate): candidate is string => Boolean(candidate) && fs.existsSync(candidate)) ??
  path.join(SIBLING_ENGINE_ROOT, "target", "selfdev", BIN_NAME)

const ENV_KEYS = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "RAYU_HOME",
  "RAYU_AUTH_CONFIG_DIR",
  "RAYU_CONFIG_DIR",
  "RAYU_BINARY",
  "RAYU_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "XAI_API_KEY",
  "DEEPSEEK_API_KEY",
] as const

describe("Isolated ./target/selfdev/rayu Engine Acceptance", () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      await fn?.()
    }
  })

  it(
    "boots signed-out and verifies global commands, auth, fork boundaries, and typed session slash commands",
    async () => {
      expect(fs.existsSync(SELFDEV_BINARY)).toBe(true)

      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ra-"))
      const rayuHome = path.join(tmpRoot, ".rayu")
      const workspace = path.join(tmpRoot, "ws")
      fs.mkdirSync(rayuHome, { recursive: true, mode: 0o700 })
      fs.mkdirSync(workspace, { recursive: true })

      const savedEnv = new Map<string, string | undefined>()
      for (const key of ENV_KEYS) {
        savedEnv.set(key, process.env[key])
      }

      process.env.HOME = tmpRoot
      process.env.XDG_CONFIG_HOME = path.join(tmpRoot, ".config")
      process.env.XDG_DATA_HOME = path.join(tmpRoot, ".local", "share")
      process.env.RAYU_HOME = rayuHome
      process.env.RAYU_AUTH_CONFIG_DIR = rayuHome
      process.env.RAYU_CONFIG_DIR = rayuHome
      delete process.env.RAYU_BINARY
      for (const key of [
        "RAYU_API_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "OPENROUTER_API_KEY",
        "GROQ_API_KEY",
        "XAI_API_KEY",
        "DEEPSEEK_API_KEY",
      ]) {
        delete process.env[key]
      }

      const socketPath = path.join(tmpRoot, "accept.sock")
      const client = new RayuDaemonClient({
        socketPath,
        resolveBinary: () => SELFDEV_BINARY,
      })

      cleanups.push(async () => {
        await client.shutdown().catch(() => {})
        for (const [k, v] of savedEnv) {
          if (v === undefined) delete process.env[k]
          else process.env[k] = v
        }
        fs.rmSync(tmpRoot, { recursive: true, force: true })
      })

      // 1. Cold signed-out startup via private instance
      const status = await client.checkConnection(workspace)
      expect(status.connected).toBe(true)
      expect(status.mode).toBe("live")
      expect(client.getStatus().connected).toBe(true)

      // 2. Global runtime commands MUST NOT create phantom sessions
      const tgRes = await client.runGlobalRuntimeCommand(
        "telegram",
        ["status"],
        workspace
      )
      expect(tgRes.command).toBe("telegram")

      const agentsRes = await client.runGlobalRuntimeCommand(
        "agents",
        ["status"],
        workspace
      )
      expect(agentsRes.command).toBe("agents")

      const mcpRes = await client.runGlobalRuntimeCommand(
        "mcp",
        ["list"],
        workspace
      )
      expect(mcpRes.command).toBe("mcp")

      const initialSessions = await client.listSessions()
      expect(initialSessions).toEqual([])

      // 3. Create session -> signed-out turn must fail promptly with typed auth error
      const session = await client.createSession(workspace, "Signed-out check")
      expect(session.session_id).toBeTruthy()

      let sendError: unknown = null
      try {
        await client.sendMessage(session.session_id, "Reply with pong")
      } catch (err) {
        sendError = err
      }
      expect(sendError).toBeTruthy()
      const errCode =
        sendError && typeof sendError === "object" && "code" in sendError
          ? String((sendError as { code?: unknown }).code ?? "")
          : ""
      const errMsg =
        sendError instanceof Error ? sendError.message : String(sendError)
      expect(`${errCode} ${errMsg}`).toMatch(
        /auth_required|not signed in|sign in|api key|credential|provider/i
      )

      const history = await client.getHistory(session.session_id)
      expect(history.messages).toEqual([])

      // 4. Exact fork boundary validation reaches Rust truncate_split_messages + fork works
      await expect(
        client.forkSession(session.session_id, { upToMessageIndex: 999 })
      ).rejects.toThrow(/out of range|not found/i)

      const forked = await client.forkSession(session.session_id)
      expect(forked.session_id).toBeTruthy()
      expect(forked.session_id).not.toBe(session.session_id)

      await client.runSessionSlashRequest(session.session_id, {
        req: "rename_session", title: "Slash command title",
      })
      await client.runSessionSlashRequest(session.session_id, {
        req: "set_session_saved", label: "Slash command bookmark",
      })
      const slashFork = await client.runSessionSlashRequest(session.session_id, { req: "fork_session" })
      expect(slashFork?.session_id).toBeTruthy()
      expect(slashFork?.session_id).not.toBe(session.session_id)
      const fresh = await client.runSessionSlashRequest(session.session_id, { req: "clear" })
      expect(fresh?.session_id).toBeTruthy()
      expect(fresh?.session_id).not.toBe(session.session_id)
      if (!fresh) throw new Error("Clear did not return a replacement session")
      expect(fresh.working_dir).toBe(workspace)
      expect((await client.getHistory(fresh.session_id)).messages).toEqual([])

      // 5. Clean owned shutdown
      await client.shutdown()
      expect(client.getStatus().connected).toBe(false)
    },
    60_000
  )
})
