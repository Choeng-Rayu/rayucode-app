/** @vitest-environment node */

import { describe, expect, it } from "vitest"

import {
  hasPlaceholderTitle,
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
