import { describe, expect, it, vi } from "vitest"

import { RayuAgentsManager, type AgentsDaemonAdapter } from "../agents-bridge"

function createAdapter(options?: {
  subagentStatusData?: Record<string, unknown>
  agentsStatusData?: Record<string, unknown>
}) {
  const calls: Array<{
    kind: string
    sessionId?: string
    command: string
    args?: string[]
  }> = []
  const respond = (command: "agents" | "subagent_model", args?: string[]) => ({
    command,
    data:
      args?.[args.length - 1] === "status" || args?.includes("status")
        ? command === "subagent_model"
          ? (options?.subagentStatusData ?? { model: null, overrides: {} })
          : (options?.agentsStatusData ?? {})
        : {},
    message: "ok",
  })
  const adapter: AgentsDaemonAdapter = {
    runtimeCommand: vi.fn(async (sessionId, command, args) => {
      calls.push({ kind: "session", sessionId, command, args })
      return respond(command as "agents" | "subagent_model", args)
    }),
    runGlobalRuntimeCommand: vi.fn(async (command, args) => {
      calls.push({ kind: "global", command, args })
      return respond(command as "agents" | "subagent_model", args)
    }),
    runRuntimeCommandOnAnySession: vi.fn(async (command, args) => {
      calls.push({ kind: "any", command, args })
      return respond(command as "agents" | "subagent_model", args)
    }),
  }
  return { adapter, calls }
}

describe("RayuAgentsManager subagent model safety and override reporting", () => {
  it("rejects session-scoped writes with missing, empty, whitespace, or draft IDs before any dispatch", async () => {
    const { adapter, calls } = createAdapter()
    const manager = new RayuAgentsManager(adapter, () => "/tmp/work")

    for (const sessionId of [
      undefined,
      null,
      "",
      "   ",
      "ses_draft",
      "ses_draft_1",
      "draft_100",
    ]) {
      await expect(
        manager.setSubagentModel({
          model: "openai:gpt-b",
          scope: "session",
          sessionId,
        }),
      ).rejects.toThrow(/active Rust session/i)
    }

    expect(calls).toEqual([])
    expect(adapter.runtimeCommand).not.toHaveBeenCalled()
    expect(adapter.runGlobalRuntimeCommand).not.toHaveBeenCalled()
    expect(adapter.runRuntimeCommandOnAnySession).not.toHaveBeenCalled()
  })

  it("routes session writes strictly to the supplied live ID and global writes only via explicit global args", async () => {
    const { adapter, calls } = createAdapter({
      subagentStatusData: {
        model: "openai:gpt-b",
        overrides: { swarm: "openai:gpt-b" },
      },
    })
    const manager = new RayuAgentsManager(adapter, () => "/tmp/work")

    await manager.setSubagentModel({
      model: "openai:gpt-b",
      scope: "session",
      sessionId: "chat-a",
    })
    const sessionWrite = calls.find(
      (c) => c.command === "subagent_model" && c.args?.[0] === "openai:gpt-b",
    )
    expect(sessionWrite).toMatchObject({
      kind: "session",
      sessionId: "chat-a",
      args: ["openai:gpt-b"],
    })

    calls.length = 0
    await manager.setSubagentModel({
      model: "rayu:global-a",
      scope: "global",
      sessionId: "chat-a",
    })
    const globalWrite = calls.find((c) => c.command === "subagent_model")
    expect(globalWrite?.kind).toBe("global")
    expect(globalWrite?.args).toEqual(["global", "rayu:global-a"])
  })

  it("exposes raw session override (including inherit) and hosted provider default from status", async () => {
    const { adapter } = createAdapter({
      subagentStatusData: {
        model: "openai:legacy-model",
        overrides: { swarm: "inherit" },
        rayu_default_subagent_model: "rayu:hosted-default",
      },
    })
    const manager = new RayuAgentsManager(adapter, () => "/tmp/work")
    const state = await manager.getState("chat-a")
    expect(state.sessionId).toBe("chat-a")
    expect(state.subagentSessionOverride).toBe("inherit")
    expect(state.providerDefaultSubagentModel).toBe("rayu:hosted-default")

    const unpinned = createAdapter({
      subagentStatusData: {
        model: null,
        overrides: {},
        rayu_default_subagent_model: null,
      },
    })
    const unpinnedState = await new RayuAgentsManager(
      unpinned.adapter,
      () => "/tmp/work",
    ).getState("chat-a")
    expect(unpinnedState.subagentSessionOverride).toBeNull()
    expect(unpinnedState.providerDefaultSubagentModel).toBeNull()
  })

  it("leaves session override undefined when there is no target session or subagent status fails", async () => {
    const globalOnly = createAdapter()
    const globalState = await new RayuAgentsManager(
      globalOnly.adapter,
      () => "/tmp/work",
    ).getState(null)
    expect(globalState.subagentSessionOverride).toBeUndefined()

    const { adapter } = createAdapter()
    vi.mocked(adapter.runtimeCommand).mockImplementation(
      async (_sid, command) => {
        if (command === "subagent_model") throw new Error("unsupported")
        return { command, data: {}, message: "" }
      },
    )
    const unknownState = await new RayuAgentsManager(
      adapter,
      () => "/tmp/work",
    ).getState("chat-a")
    expect(unknownState.subagentSessionOverride).toBeUndefined()
  })
})

describe("RayuAgentsManager subagent thinking effort protocol", () => {
  it("parses session_effort, configured_effort and explicit supports_effort_override capability", async () => {
    const { adapter } = createAdapter({
      subagentStatusData: {
        model: "openai:pin-b",
        session_effort: "high",
        configured_effort: "low",
        supports_effort_override: true,
      },
    })
    const manager = new RayuAgentsManager(adapter, () => "/tmp/work")
    const state = await manager.getState("chat-a")
    expect(state.subagentEffort).toBe("high")
    expect(state.globalSubagentEffort).toBe("low")
    expect(state.supportsSubagentEffort).toBe(true)
    expect(state.subagentModel).toBe("openai:pin-b")

    const legacy = createAdapter({
      subagentStatusData: { model: "openai:pin-b", overrides: {} },
    })
    const legacyState = await new RayuAgentsManager(
      legacy.adapter,
      () => "/tmp/work",
    ).getState("chat-a")
    expect(legacyState.supportsSubagentEffort).toBe(false)
    expect(legacyState.subagentEffort).toBeUndefined()
    expect(legacyState.globalSubagentEffort).toBeUndefined()
  })

  it("sends ['effort', value] for session and ['global','effort', value] for explicit global, and default clears only effort", async () => {
    let sessionEffort: string | null = null
    let globalEffort: string | null = "medium"
    const calls: Array<{ kind: string; sessionId?: string; args?: string[] }> = []
    const adapter: AgentsDaemonAdapter = {
      runtimeCommand: vi.fn(async (sessionId, command, args) => {
        calls.push({ kind: "session", sessionId, args })
        if (command === "subagent_model" && args?.[0] === "effort") {
          sessionEffort = args[1] === "default" ? null : args[1]
        }
        return {
          command,
          data:
            args?.[0] === "status"
              ? {
                  model: "openai:model-a",
                  session_effort: sessionEffort,
                  configured_effort: globalEffort,
                  supports_effort_override: true,
                }
              : {},
          message: "ok",
        }
      }),
      runGlobalRuntimeCommand: vi.fn(async (command, args) => {
        calls.push({ kind: "global", args })
        if (command === "subagent_model" && args?.[0] === "global" && args[1] === "effort") {
          globalEffort = args[2] === "default" ? null : args[2]
        }
        return {
          command,
          data: {
            model: null,
            session_effort: null,
            configured_effort: globalEffort,
            supports_effort_override: true,
          },
          message: "ok",
        }
      }),
      runRuntimeCommandOnAnySession: vi.fn(),
    }
    const manager = new RayuAgentsManager(adapter, () => "/tmp/work")

    const sessionState = await manager.setSubagentEffort({
      effort: "xhigh",
      scope: "session",
      sessionId: "chat-a",
    })
    expect(sessionState.subagentEffort).toBe("xhigh")
    expect(sessionState.globalSubagentEffort).toBe("medium")
    expect(sessionState.subagentModel).toBe("openai:model-a")
    expect(calls).toContainEqual({
      kind: "session",
      sessionId: "chat-a",
      args: ["effort", "xhigh"],
    })

    calls.length = 0
    const globalState = await manager.setSubagentEffort({
      effort: "low",
      scope: "global",
      sessionId: "chat-a",
    })
    expect(globalState.globalSubagentEffort).toBe("low")
    expect(calls[1]).toMatchObject({
      kind: "global",
      args: ["global", "effort", "low"],
    })

    await manager.setSubagentEffort({
      effort: "default",
      scope: "session",
      sessionId: "chat-a",
    })
    expect(sessionEffort).toBeNull()
    expect(globalEffort).toBe("low")
    const afterClear = await manager.getState("chat-a")
    expect(afterClear.subagentModel).toBe("openai:model-a")
  })

  it("rejects without dispatching writes on old engines or invalid/draft session targets so model never mutates", async () => {
    const { adapter, calls } = createAdapter({
      subagentStatusData: { model: "openai:keep-model", overrides: {} },
    })
    const manager = new RayuAgentsManager(adapter, () => "/tmp/work")

    await expect(
      manager.setSubagentEffort({ effort: "high", scope: "session", sessionId: "chat-a" }),
    ).rejects.toThrow(/not supported/i)
    expect(calls.every((c) => c.args?.[0] === "status")).toBe(true)
    expect(calls.some((c) => c.args?.includes("effort") && c.args[0] !== "status")).toBe(false)

    calls.length = 0
    for (const sessionId of [undefined, null, "", "ses_draft_1"]) {
      await expect(
        manager.setSubagentEffort({ effort: "high", scope: "session", sessionId }),
      ).rejects.toThrow(/active Rust session/i)
    }
    await expect(
      manager.setSubagentEffort({ effort: "--model", scope: "global" }),
    ).rejects.toThrow(/Invalid subagent thinking effort/i)
    expect(calls).toEqual([])
  })
})
