import { describe, expect, it } from "vitest"

import {
  describeAgentPermission,
  hasAgentEnded,
  isAgentPermission,
  isPermissionGone,
  namesOfWaitingAgents,
  OpenPermissions,
  permissionsOfTeam,
  readAgentPermission,
} from "../shared/agent-permissions"

describe("questions of agents", () => {
  it("reads the agent and what it wants to do", () => {
    expect(readAgentPermission("Worker otter: Run `ls -la`")).toEqual({
      agent: "otter",
      description: "Run `ls -la`",
    })
    expect(readAgentPermission("Worker blue whale: write a.txt\nb: c")).toEqual({
      agent: "blue whale",
      description: "write a.txt\nb: c",
    })
  })

  it("leaves the questions of the main agent alone", () => {
    for (const description of [
      "Run `ls -la`",
      "Run `echo Worker otter: hi`",
      "Worker: stop",
      "Worker otter",
      "Workers otter: go",
      "",
    ]) {
      expect(readAgentPermission(description)).toBeNull()
      expect(isAgentPermission({ description })).toBe(false)
    }
  })

  it("knows when the agent can no longer wait for an answer", () => {
    const asked = { description: "Worker otter: Run `ls`" }
    const agent = (status: string, name = "otter") => ({
      sessionId: `session_${name}_1798366835633_15f35c16`,
      status,
    })
    for (const status of ["completed", "failed", "stopped", "crashed"]) {
      expect(hasAgentEnded(asked, [agent(status)])).toBe(true)
    }
    for (const status of ["running", "waiting", "ready"]) {
      expect(hasAgentEnded(asked, [agent(status)])).toBe(false)
    }
    // Another agent has ended, or nothing is known yet.
    expect(hasAgentEnded(asked, [agent("stopped", "panda")])).toBe(false)
    expect(hasAgentEnded(asked, [])).toBe(false)
    // A question of the main agent does not depend on agents.
    expect(hasAgentEnded({ description: "Run `ls`" }, [agent("stopped")])).toBe(false)
  })

  it("names the agent by its task", () => {
    const asked = { description: "Worker otter: Run `ls`" }
    const otter = (taskLabel?: string) => [
      { sessionId: "session_otter_1798366835633_15f35c16", status: "running", taskLabel },
    ]
    expect(describeAgentPermission(asked, otter("Login page"))).toEqual({
      agent: "Login page",
      description: "Run `ls`",
    })
    // Without a short task the name has to do.
    for (const agents of [otter(), otter(" "), otter("x".repeat(41)), []]) {
      expect(describeAgentPermission(asked, agents)?.agent).toBe("otter")
    }
    expect(describeAgentPermission({ description: "Run `ls`" }, otter("Login page"))).toBeNull()
    // The main agent itself, after its agents have woken it.
    const own = { ...asked, sessionId: "session_otter_1798366835633_15f3" }
    expect(describeAgentPermission(own, otter("Login page"))).toEqual({ agent: "", description: "Run `ls`" })
  })

  it("recognises an answer that comes too late", () => {
    expect(
      isPermissionGone(
        new Error(
          "Error invoking remote method 'rayu:harness:permission-response': Error: Unknown or closed permission request"
        )
      )
    ).toBe(true)
    expect(isPermissionGone("Permission request was cancelled")).toBe(true)
    expect(isPermissionGone(new Error("Rayu daemon is not connected."))).toBe(false)
    expect(isPermissionGone(undefined)).toBe(false)
  })
})

describe("questions of a team", () => {
  const ask = (requestId: string, sessionId: string, description: string, askedAtMs?: number) => ({
    requestId,
    sessionId,
    toolName: "bash",
    description,
    askedAtMs,
  })
  const open = {
    main: [ask("p1", "main", "Worker fox: Run `ls`", 30), ask("p2", "main", "Run `make`", 10)],
    owl: [ask("p3", "owl", "Run `npm test`", 20)],
    other: [ask("p4", "other", "Worker crab: Run `ls`", 5)],
  }

  it("finds those of the main chat and of the chats of its agents, oldest first", () => {
    const team = [{ id: "main" }, { id: "x", sessionId: "owl" }, { id: "y", sessionId: "fox" }]
    expect(permissionsOfTeam(team, open)).toEqual([
      { requestId: "p2", sessionId: "main", toolName: "bash", description: "Run `make`", askedAtMs: 10 },
      { requestId: "p3", sessionId: "owl", toolName: "bash", description: "Run `npm test`", askedAtMs: 20 },
      {
        requestId: "p1",
        sessionId: "main",
        toolName: "bash",
        description: "Run `ls`",
        agentName: "fox",
        askedAtMs: 30,
      },
    ])
    expect(permissionsOfTeam([], open)).toEqual([])
  })

  it("names the agents that wait, but not the main agent", () => {
    const agents = [
      { sessionId: "main", name: "otter" },
      { sessionId: "owl", name: "owl" },
      { sessionId: "fox", name: "fox" },
    ]
    expect(namesOfWaitingAgents("main", agents, open)).toEqual(["fox", "owl"])
    // In the chat of one agent, the others still wait. What the main agent asks counts there too.
    expect(namesOfWaitingAgents("owl", agents, open)).toEqual(["fox", "otter"])
    expect(namesOfWaitingAgents(undefined, [], open)).toEqual([])
  })
})

describe("OpenPermissions", () => {
  it("keeps the questions of agents when the turn of the main agent ends", () => {
    const open = new OpenPermissions()
    open.ask("main", "p1", "Run `ls`")
    open.ask("main", "p2", "Worker otter: Run `ls`")
    open.ask("main", "p3", "Worker panda: Run `ls`")
    open.ask("other", "p4", "Run `ls`")

    open.endTurn("main")
    open.endTurn("other")
    expect([open.has("main"), open.has("other")]).toEqual([true, false])

    // Open until the last one is answered.
    open.close("main", "p2")
    expect(open.has("main")).toBe(true)
    open.close("main", "p3")
    expect(open.has("main")).toBe(false)
  })

  it("forgets a chat whose connection is gone, and ignores requests without an id", () => {
    const open = new OpenPermissions()
    open.ask("main", "p1", "Worker otter: Run `ls`")
    open.ask("main", "p2", "Run `ls`")
    expect(open.forget("main")).toEqual(["p1", "p2"])
    expect(open.forget("main")).toEqual([])
    open.ask("main", "", "Worker otter: Run `ls`")
    open.ask("", "p2", "Worker otter: Run `ls`")
    open.close("unknown", "p1")
    expect([open.has("main"), open.has(""), open.has("unknown")]).toEqual([false, false, false])
  })
})
