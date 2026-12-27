import { readSwarmSnapshot } from "@rayu-dev/rayucode-message-ui/swarm"
import type { SwarmActivityModel, SwarmAgentNode } from "@rayu-dev/rayucode-session-core/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useAppStore } from "../app-store"

const S = "session_main_1798366835633_aa"
const store = () => useAppStore.getState()
const open = () => (store().pendingPermissionsBySession[S] ?? []).map((item) => item.requestId)
const ask = (requestId: string, description: string) =>
  store().setPendingPermission({ sessionId: S, requestId, toolName: "bash", description })
const agents = (...list: [name: string, status: SwarmAgentNode["status"]][]) =>
  ({
    agents: list.map(([name, status]) => ({ sessionId: `session_${name}_1798366835633_bb`, status })),
  }) as unknown as SwarmActivityModel

describe("open questions of agents", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useAppStore.setState({
      activeSessionId: S,
      pendingPermission: null,
      pendingPermissionsBySession: {},
    })
    ask("own", "Run `ls`")
    ask("otter", "Worker otter: Run `ls`")
    ask("panda", "Worker panda: Run `ls`")
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("stay when the turn of the main agent ends, one after the other", () => {
    store().endTurnPermissions(S)
    expect(open()).toEqual(["otter", "panda"])
    expect(store().pendingPermission?.requestId).toBe("otter")

    store().clearPendingPermission(S, "otter")
    expect(store().pendingPermission?.requestId).toBe("panda")
    store().clearPendingPermission(S, "panda")
    expect([open(), store().pendingPermission]).toEqual([[], null])
  })

  it("leaves nothing behind when only the main agent has asked", () => {
    store().clearPendingPermission(S, "otter")
    store().clearPendingPermission(S, "panda")
    store().endTurnPermissions(S)
    expect([open(), store().pendingPermission]).toEqual([[], null])
  })

  it("go when their agent has ended, but not because of an older snapshot", () => {
    store().setSessionSwarmSnapshot(S, agents(["otter", "stopped"], ["panda", "running"]))
    expect(open()).toEqual(["own", "otter", "panda"])

    vi.advanceTimersByTime(4_000)
    store().setSessionSwarmSnapshot(S, agents(["otter", "stopped"], ["panda", "running"]))
    expect(open()).toEqual(["own", "panda"])
    store().setSessionSwarmSnapshot(S, null)
    expect(open()).toEqual(["own", "panda"])
  })

  it("go when their agent has left the team, which the snapshot does not list any more", () => {
    readSwarmSnapshot({
      board: [
        { session_id: "session_otter_1798366835633_bb", timestamp_ms: 1, event: { type: "member_change", action: "left" } },
      ],
    })
    vi.advanceTimersByTime(4_000)
    store().setSessionSwarmSnapshot(S, agents(["panda", "running"]))
    expect(open()).toEqual(["own", "panda"])
    // A new agent can have the same name.
    ask("otter", "Worker otter: Run `ls`")
    vi.advanceTimersByTime(4_000)
    store().setSessionSwarmSnapshot(S, agents(["otter", "running"]))
    expect(open()).toEqual(["own", "panda", "otter"])
  })

  it("go when the engine is gone", () => {
    store().dropAllPendingPermissions()
    expect([open(), store().pendingPermission]).toEqual([[], null])
  })
})
