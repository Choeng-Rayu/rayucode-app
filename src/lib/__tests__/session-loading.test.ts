import { describe, expect, it } from "vitest"

import { mapHistoryMessagesToTurns } from "../harness-adapter"

type HistoryMessages = Parameters<typeof mapHistoryMessagesToTurns>[1]
type HistoryTurn = ReturnType<typeof mapHistoryMessagesToTurns>[number]

function toolMessage(index: number): HistoryMessages[number] {
  return {
    role: "tool",
    content: `Read src/file-${index}.ts\n1\tconst value = ${index}`,
    tool: {
      id: `tool_${index}`,
      name: "read_file",
      input: { file_path: `src/file-${index}.ts` },
    },
  }
}

function timelineGroups(turn: HistoryTurn) {
  return (turn.timeline ?? []).filter(
    (item): item is Extract<typeof item, { type: "group" }> =>
      item.type === "group"
  )
}

describe("mapHistoryMessagesToTurns tool grouping", () => {
  it("keeps many consecutive and late tools in order without leaking between turns", () => {
    const turns = mapHistoryMessagesToTurns("history_session", [
      { role: "user", content: "Audit the loading path" },
      ...Array.from({ length: 6 }, (_, index) => toolMessage(index)),
      { role: "assistant", content: "First batch inspected." },
      ...Array.from({ length: 3 }, (_, offset) => toolMessage(offset + 6)),
      { role: "assistant", content: "Second batch inspected." },
      { role: "user", content: "What changed?" },
      toolMessage(9),
      { role: "assistant", content: "Done." },
    ])

    expect(turns).toHaveLength(2)

    const [first, second] = turns
    const expectedCommands = Array.from(
      { length: 9 },
      (_, index) => `Read file-${index}.ts`
    )

    const firstBatch = expectedCommands.slice(0, 6)
    const lateBatch = expectedCommands.slice(6)
    expect(first.groups).toHaveLength(1)
    expect(first.groups[0].title).toBe("Ran 9 tools")
    expect(
      first.groups[0].steps.map((step) =>
        "command" in step ? step.command : undefined
      )
    ).toEqual(expectedCommands)

    const timeline = first.timeline ?? []
    expect(timeline.map((item) => item.type)).toEqual(["group", "note", "group"])
    const [firstGroup, lateGroup] = timelineGroups(first)
    expect(firstGroup.group.title).toBe("Ran 6 tools")
    expect(
      firstGroup.group.steps.map((step) =>
        "command" in step ? step.command : undefined
      )
    ).toEqual(firstBatch)
    expect(lateGroup.group.title).toBe("Ran 3 tools")
    expect(
      lateGroup.group.steps.map((step) =>
        "command" in step ? step.command : undefined
      )
    ).toEqual(lateBatch)
    expect(firstGroup.group.steps).not.toBe(first.groups[0].steps)
    expect(new Set(first.groups[0].steps.map((step) => step.id)).size).toBe(9)

    expect(second.groups).toHaveLength(1)
    expect(second.groups[0].title).toBe("Ran 1 tool")
    expect(
      second.groups[0].steps.map((step) =>
        "command" in step ? step.command : undefined
      )
    ).toEqual(["Read file-9.ts"])
    expect(timelineGroups(second)[0]?.group.title).toBe("Ran 1 tool")
  })
})
