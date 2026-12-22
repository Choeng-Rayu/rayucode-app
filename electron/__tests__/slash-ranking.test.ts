/** @vitest-environment node */

import { describe, expect, it } from "vitest"

import {
  mergeBuiltinSlashCommands,
  rankSlashMatches,
} from "../shared/session-slash-requests.js"

describe("slash command menu", () => {
  const rank = (names: string[], query: string, unavailable: string[] = []) =>
    rankSlashMatches(
      names,
      query,
      (name) => name,
      (name) => unavailable.includes(name)
    )

  it("puts name matches before description matches and usable commands first", () => {
    expect(rank(["other", "my-age", "agents", "age"], "age")).toEqual([
      "age",
      "agents",
      "my-age",
      "other",
    ])
    expect(rank(["subagent", "ambient"], "", ["subagent"])).toEqual([
      "ambient",
      "subagent",
    ])
    expect(rank(["ambient", "subagent"], "subagent", ["subagent"])[0]).toBe(
      "subagent"
    )
  })

  it("adds /usage unless the engine provides it", () => {
    const usage = (list: readonly { name: string }[]) =>
      list.filter((command) => command.name === "usage")
    expect(usage(mergeBuiltinSlashCommands([]))).toHaveLength(1)
    const live = {
      name: "usage",
      description: "Live",
      category: "runtime",
      requires_session: false,
      dispatch: { kind: "runtime_command" as const, name: "usage" },
    }
    expect(usage(mergeBuiltinSlashCommands([live as never]))).toEqual([live])
  })
})
