/** @vitest-environment node */

import { describe, expect, it } from "vitest"

import {
  emptyProjectsLabel,
  hasPlaceholderTitle,
  isChatOfAnotherTool,
  isNeverUsed,
  projectFolderHints,
  readableSessionTitle,
  windowProjects,
  windowSessions,
  withUniqueProjectIds,
} from "../shared/session-list-window.js"

describe("isNeverUsed", () => {
  it("is a chat the engine made for a connection, with nothing in it", () => {
    expect(isNeverUsed({ status: "idle" })).toBe(true)
  })

  it.each([
    { title: "Fix the login" },
    { agent_label: "Tests" },
    { save_label: "Before the big change" },
    { working_dir: "/work/shop" },
    { transcript_bytes: 12 },
    { updated_at_ms: 1 },
    { status: "running" },
  ])("is not a chat with %o", (info) => {
    expect(isNeverUsed(info)).toBe(false)
  })
})

describe("windowSessions", () => {
  const list = (...titles: string[]) => titles.map((title) => ({ title }))
  const titles = (items: { title: string }[]) => items.map((i) => i.title)

  it("shows the first chats and moves placeholder titles to the end", () => {
    const sessions = list("Untitled session", "a", "Untitled chat", "b", "c")
    expect(windowSessions(sessions, 2)).toMatchObject({ hidden: 3 })
    expect(titles(windowSessions(sessions, 2).visible)).toEqual(["a", "b"])
    expect(titles(windowSessions(sessions, 9).visible)).toEqual([
      "a",
      "b",
      "c",
      "Untitled session",
      "Untitled chat",
    ])
  })

  it("always shows a chat that must be kept", () => {
    const { visible, hidden } = windowSessions(
      list("a", "b", "c"),
      1,
      (session) => session.title === "c"
    )
    expect(titles(visible)).toEqual(["a", "c"])
    expect(hidden).toBe(1)
  })

  it("only treats generated titles as placeholders", () => {
    expect(hasPlaceholderTitle("**Background task** `bgwake`")).toBe(true)
    expect(hasPlaceholderTitle("Untitled chat about fonts")).toBe(false)
  })
})

describe("windowProjects", () => {
  const project = (name: string, chats: number) => ({
    name,
    sessions: Array.from({ length: chats }),
  })
  const names = (items: { name: string }[]) => items.map((i) => i.name)

  it("lists projects without chats on their own, except one that must be kept", () => {
    const projects = [
      project("empty", 0),
      project("just-created", 0),
      project("a", 3),
      project("b", 1),
    ]
    const { visible, hidden, empty } = windowProjects(
      projects,
      2,
      (p) => p.name === "just-created"
    )
    expect(names(visible)).toEqual(["just-created", "a"])
    // Empty ones do not count as "more": they have a line of their own.
    expect(hidden).toBe(1)
    expect(names(empty)).toEqual(["empty"])
    expect([emptyProjectsLabel(1), emptyProjectsLabel(5)]).toEqual([
      "1 empty project",
      "5 empty projects",
    ])
  })

  it("never hides a project that must be kept", () => {
    const { visible } = windowProjects(
      [project("a", 1), project("b", 1), project("busy", 1)],
      1,
      (p) => p.name === "busy"
    )
    expect(names(visible)).toEqual(["a", "busy"])
  })
})

describe("isChatOfAnotherTool", () => {
  it("knows the chats that the engine does not know", () => {
    for (const id of ["codex:0199-ab", "claude_code:77", "claude_desktop:1", "antigravity:x"]) {
      expect(isChatOfAnotherTool(id)).toBe(true)
    }
    for (const id of ["session_otter_1798366835633_15f3", "ses_1", "codex", "codex:", ""]) {
      expect(isChatOfAnotherTool(id)).toBe(false)
    }
  })
})

describe("withUniqueProjectIds", () => {
  it("keeps projects with the same name apart, and all other ids as they are", () => {
    const projects = [
      { id: "proj_plan_work", name: "plan", path: "/home/work/plan" },
      { id: "proj_plan_work", name: "plan", path: "/home/school/plan" },
      { id: "proj_shop_shop", name: "shop", path: "/home/shop" },
    ]
    const ids = (list: typeof projects) => withUniqueProjectIds(list).map(({ id }) => id)
    const [work, school, shop] = ids(projects)
    expect(new Set([work, school, "proj_plan_work"]).size).toBe(3)
    expect(shop).toBe("proj_shop_shop")
    // The same ids after a restart, whatever comes first.
    expect(ids([...projects].reverse())).toEqual([shop, school, work])
  })
})

describe("projectFolderHints", () => {
  const hints = (...paths: string[]) =>
    Object.fromEntries(
      projectFolderHints(
        paths.map((path) => ({ id: path, name: path.split(/[\\/]/).pop() ?? "", path }))
      )
    )

  it("tells projects with the same name apart by the nearest folder that differs", () => {
    expect(hints("/home/work/plan", "/home/school/Plan", "/home/shop")).toEqual({
      "/home/work/plan": "work",
      "/home/school/Plan": "school",
    })
    expect(hints("/a/2025/web/app", "/a/2026/web/app")).toEqual({
      "/a/2025/web/app": "2025",
      "/a/2026/web/app": "2026",
    })
    expect(hints("C:\\work\\plan", "D:\\plan")).toEqual({
      "C:\\work\\plan": "work",
      "D:\\plan": "D:",
    })
  })

  it("adds nothing where it does not help", () => {
    expect(hints("/home/shop", "/home/plan")).toEqual({})
    expect(
      projectFolderHints([
        { id: "a", name: "plan" },
        { id: "b", name: "plan", path: "" },
      ]).size
    ).toBe(0)
  })
})

describe("readableSessionTitle", () => {
  it("replaces setup text from other tools and keeps real titles", () => {
    expect(readableSessionTitle("<cwd>/Users/dev/app</cwd>")).toBe("Untitled chat")
    expect(readableSessionTitle("<environment_context>")).toBe("Untitled chat")
    expect(readableSessionTitle("Fix <cwd> parsing")).toBe("Fix <cwd> parsing")
  })
})
