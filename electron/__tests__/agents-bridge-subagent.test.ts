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
