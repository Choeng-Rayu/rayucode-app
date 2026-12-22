/** @vitest-environment node */

import { describe, expect, it } from "vitest"

import {
  hasPlaceholderTitle,
  readableSessionTitle,
  windowProjects,
  windowSessions,
} from "../shared/session-list-window.js"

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
  const now = 10 * 86_400_000
  const project = (name: string, chats: number, lastActivityMs = 0) => ({
    name,
    sessions: Array.from({ length: chats }),
    lastActivityMs,
  })
  const names = (items: { name: string }[]) => items.map((i) => i.name)

  it("puts old empty projects last but leaves a new one in place", () => {
    const projects = [
      project("old-empty", 0),
      project("new-empty", 0, now - 1000),
      project("a", 3),
      project("b", 1),
    ]
    const { visible, hidden } = windowProjects(projects, 3, () => false, now)
    expect(names(visible)).toEqual(["new-empty", "a", "b"])
    expect(hidden).toBe(1)
  })

  it("never hides a project that must be kept", () => {
    const { visible } = windowProjects(
      [project("a", 1), project("b", 1), project("busy", 1)],
      1,
      (p) => p.name === "busy",
      now
    )
    expect(names(visible)).toEqual(["a", "busy"])
  })
})

describe("readableSessionTitle", () => {
  it("replaces setup text from other tools and keeps real titles", () => {
    expect(readableSessionTitle("<cwd>/Users/dev/app</cwd>")).toBe("Untitled chat")
    expect(readableSessionTitle("<environment_context>")).toBe("Untitled chat")
    expect(readableSessionTitle("Fix <cwd> parsing")).toBe("Fix <cwd> parsing")
  })
})
