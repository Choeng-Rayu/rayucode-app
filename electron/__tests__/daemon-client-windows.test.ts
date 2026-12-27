/** @vitest-environment node */

import { EventEmitter } from "node:events"
import { HarnessError, RayucodeClient } from "@rayu-dev/rayucode-sdk"
import { afterEach, describe, expect, it, vi } from "vitest"

import { RayuDaemonClient } from "../daemon-client"

/** A connection to an engine that knows every chat, except those in `gone`. */
function connection(gone: string[] = [], archived: string[] = []) {
  return Object.assign(new EventEmitter(), {
    server: "rayu-harness-v1",
    capabilities: ["session_tools", "permission_modes"],
    supports: () => true,
    ping: vi.fn().mockResolvedValue(undefined),
    attachSession: vi.fn(async (id: string) => ({ session_id: id, working_dir: "/repo", status: "idle" })),
    detachSession: vi.fn().mockResolvedValue(undefined),
    configureTools: vi.fn().mockResolvedValue(undefined),
    request: vi.fn().mockResolvedValue({ v: 1, ev: "ok" }),
    getHistoryWithImages: vi.fn(async (id: string) => ({ messages: [{ role: "user", content: id }], images: [] })),
    todoState: vi.fn().mockResolvedValue({ todos: [] }),
    listSessions: vi.fn(async () => archived.map((id) => ({ session_id: id, archived: true }))),
    peekSession: vi.fn(async (id: string) => {
      if (id === "unknown") throw new HarnessError("unknown_session", `Unknown session '${id}'`)
      if (id === "slow") throw new HarnessError("timeout", "No answer")
      return gone.includes(id) ? [] : [{ role: "user", content: "Hello" }]
    }),
    close: vi.fn(),
  })
}

function engine(...known: Parameters<typeof connection>) {
  const connections: ReturnType<typeof connection>[] = []
  vi.spyOn(RayucodeClient, "connect").mockImplementation(async () => {
    const next = connection(...known)
    connections.push(next)
    return next as unknown as RayucodeClient
  })
  const daemon = new RayuDaemonClient("/tmp/windows-test-rayu.sock")
  /** Chats that got a connection. */
  const attached = () => connections.flatMap((c) => c.attachSession.mock.calls.map(([id]) => id as string))
  /** Chats whose connection was given up. */
  const detached = () => connections.flatMap((c) => c.detachSession.mock.calls.map(([id]) => id as string))
  const open = async (...ids: string[]) => {
    for (const id of ids) await daemon.getHistory(id)
  }
  return { daemon, attached, detached, open }
}
const chats = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `chat_${from + i}`)

describe("an engine connection for several windows", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("gives up the oldest idle chat, but none that a window has open", async () => {
    const { daemon, detached, open } = engine()
    await open("shown", "in_a_tab")
    daemon.setOpenSessions(new Set(["shown", "in_a_tab"]))
    // The other window looks through many chats.
    await open(...chats(1, 9))
    expect(detached()).toEqual(chats(1, 5))
  })

  it("protects a chat that is opened later, and lets go of it when its window is closed", async () => {
    const { daemon, detached, open } = engine()
    daemon.setOpenSessions(new Set(["shown"]))
    await open("shown", ...chats(1, 7))
    expect(detached()).not.toContain("shown")
    daemon.setOpenSessions(new Set(["chat_7"]))
    await open("chat_8")
    expect(detached()).toContain("shown")
  })

  it("gives a chat one connection, however many requests need it at the same time", async () => {
    const { daemon, attached, detached } = engine()
    // A chat comes back in a tab: its state, its messages and its tasks are asked for.
    daemon.setOpenSessions(new Set(["chat"]))
    const [info, history, tasks] = await Promise.all([
      daemon.attachSession("chat"),
      daemon.getHistory("chat", "1"),
      daemon.getTodos("chat"),
      daemon.getTodos("other"),
    ])
    expect(info.session_id).toBe("chat")
    expect(history.messages).toHaveLength(1)
    expect(tasks.todos).toEqual([])
    expect(attached().sort()).toEqual(["chat", "other"])
    expect(detached()).toEqual([])
  })

  it("does not give up the request of one window because another one asks", async () => {
    const { daemon } = engine()
    const [first, second, third] = await Promise.all([
      daemon.getHistory("a", "1"),
      daemon.getHistory("b", "2"),
      daemon.getHistory("c", "2"),
    ])
    expect(first!.messages).toHaveLength(1)
    // The second window has gone on to another chat itself.
    expect(second!.superseded).toBe(true)
    expect(third!.messages).toHaveLength(1)
  })

  it("finds chats that are gone, and is careful when it cannot tell", async () => {
    const { daemon } = engine(["deleted"], ["archived"])
    expect(
      await daemon.findGoneSessions(["old", "deleted", "unknown", "archived", "slow"])
    ).toEqual(["deleted", "unknown", "archived"])
    expect(await daemon.invoke("sessions.findGone", { sessionIds: ["deleted"] })).toEqual(["deleted"])
    expect(await daemon.invoke("sessions.findGone", {})).toEqual([])
  })

  it("uses the folder of the window for a chat it does not know", async () => {
    const { daemon, open } = engine()
    daemon.setWorkingDir("/other-window")
    await open("known")
    expect(daemon.getWorkingDirForSession("known", "/mine")).toBe("/repo")
    expect(daemon.getWorkingDirForSession("unknown", "/mine")).toBe("/mine")
    expect(daemon.getWorkingDirForSession("unknown")).toBe("/other-window")
  })
})
