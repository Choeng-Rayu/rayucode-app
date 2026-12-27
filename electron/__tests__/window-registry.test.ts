/** @vitest-environment node */

import { describe, expect, it, vi } from "vitest"

import { readSavedTabs } from "../shared/window-tabs"
import { WindowRegistry, type AppWindow } from "../window-registry"

function fakeWindow() {
  const win = {
    destroyed: false,
    webContents: { send: vi.fn() },
    isDestroyed: () => win.destroyed,
  }
  return win
}
type Fake = ReturnType<typeof fakeWindow>

function threeWindows() {
  const windows = new WindowRegistry<Fake>()
  const [a, b, c] = ["/shop", "/blog", "/shop"].map((folder) => windows.add(fakeWindow(), folder))
  return { windows, a: a!, b: b!, c: c! }
}
const close = (windows: WindowRegistry<Fake>, entry: AppWindow<Fake>) => {
  entry.win.destroyed = true
  windows.remove(entry)
}
const tabs = (...ids: string[]) => ({
  tabs: ids.map((sessionId) => ({ sessionId, title: sessionId })),
  active: 0,
})

describe("WindowRegistry", () => {
  it("knows the window of a page, and no other page", () => {
    const { windows, b } = threeWindows()
    expect(windows.of(b.win.webContents)).toBe(b)
    expect(windows.of({ send: vi.fn() })).toBeUndefined()
    expect(windows.of(undefined)).toBeUndefined()
    close(windows, b)
    expect(windows.of(b.contents)).toBeUndefined()
  })

  it("keeps the folder of each window apart", () => {
    const { windows, a, b, c } = threeWindows()
    b.folder = "/other"
    expect(windows.all.map(({ folder }) => folder)).toEqual(["/shop", "/other", "/shop"])
    expect(new Set([a.id, b.id, c.id]).size).toBe(3)
  })

  it("remembers which window was used last, also after windows are closed", () => {
    const { windows, a, b, c } = threeWindows()
    expect(windows.lastUsed).toBe(c)
    windows.use(a)
    windows.use(b)
    expect(windows.lastUsed).toBe(b)
    close(windows, b)
    expect(windows.lastUsed).toBe(a)
    windows.use(b)
    expect(windows.lastUsed).toBe(a)
    close(windows, a)
    close(windows, c)
    expect(windows.lastUsed).toBeUndefined()
  })

  it("makes the oldest open window the first one", () => {
    const { windows, a, b } = threeWindows()
    windows.use(b)
    expect(windows.first).toBe(a)
    close(windows, a)
    expect(windows.first).toBe(b)
  })

  it("finds the window that shows a chat, before one that has it in a tab", () => {
    const { windows, a, b, c } = threeWindows()
    a.shownSessionId = "login"
    b.tabs = tabs("mail", "login")
    c.tabs = tabs("mail")
    windows.use(a)
    windows.use(b)
    windows.use(c)
    expect(windows.withChat("login")).toBe(a)
    // Two windows have it: the one the user was in last.
    expect(windows.withChat("mail")).toBe(c)
    windows.use(b)
    expect(windows.withChat("mail")).toBe(b)
    expect(windows.withChat("nobody")).toBeUndefined()
    close(windows, a)
    expect(windows.withChat("login")).toBe(b)
  })

  it("lists every open chat, so that none loses its connection", () => {
    const { windows, a, b, c } = threeWindows()
    a.shownSessionId = "login"
    a.tabs = tabs("shop", "login")
    b.tabs = { tabs: [null, { sessionId: "mail", title: "" }], active: 0 }
    c.shownSessionId = "login"
    expect([...windows.openSessionIds].sort()).toEqual(["login", "mail", "shop"])
    // Another window still shows it.
    close(windows, a)
    expect([...windows.openSessionIds].sort()).toEqual(["login", "mail"])
  })

  it("sends to all windows, or to all others, and never to a closed one", () => {
    const { windows, a, b, c } = threeWindows()
    close(windows, c)
    windows.sendToAll("event", 1)
    windows.sendToOthers(a, "event", 2)
    a.win.destroyed = true
    a.send("event", 3)
    const sent = (entry: AppWindow<Fake>) => entry.win.webContents.send.mock.calls
    expect(sent(a)).toEqual([["event", 1]])
    expect(sent(b)).toEqual([
      ["event", 1],
      ["event", 2],
    ])
    expect(sent(c)).toEqual([])
  })
})

describe("readSavedTabs", () => {
  it("reads what a window has saved", () => {
    const saved = {
      tabs: [
        { sessionId: "shop", title: "Shop", folder: "/shop" },
        { sessionId: "login", title: "Login", main: { sessionId: "shop", title: "Shop" } },
        null,
      ],
      active: 1,
    }
    expect(readSavedTabs(JSON.parse(JSON.stringify(saved)))).toEqual(saved)
  })

  it("does not trust the file", () => {
    for (const broken of [null, 7, [], {}, { tabs: [] }, { tabs: "shop" }]) {
      expect(readSavedTabs(broken)).toBeNull()
    }
    expect(readSavedTabs({ tabs: [{ title: "No id" }, { sessionId: 3 }], active: 9 })).toEqual({
      tabs: [null, null],
      active: 1,
    })
  })

  it("keeps the active tab when there are too many", () => {
    const many = Array.from({ length: 90 }, (_, i) => ({ sessionId: `s${i}`, title: "" }))
    const read = readSavedTabs({ tabs: many, active: 70 })!
    expect(read.tabs).toHaveLength(40)
    expect(read.tabs[read.active]?.sessionId).toBe("s70")
    expect(readSavedTabs({ tabs: many, active: 2 })!.active).toBe(2)
  })
})
