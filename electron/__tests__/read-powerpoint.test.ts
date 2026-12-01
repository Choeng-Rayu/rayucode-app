/** @vitest-environment node */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { DESKTOP_TOOL_DEFINITIONS, executeDesktopTool } from "../desktop-tools"
import { createRealPowerPointDeck } from "../office-bridge"

describe("read_powerpoint", () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it("is registered next to create_powerpoint", () => {
    const names = DESKTOP_TOOL_DEFINITIONS.map((d) => d.name)
    expect(names.indexOf("read_powerpoint")).toBe(names.indexOf("create_powerpoint") + 1)
  })

  it("summarizes slides, bullets, tables and notes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-read-pptx-"))
    dirs.push(dir)
    await createRealPowerPointDeck(dir, {
      filePath: path.join(dir, "deck.pptx"),
      title: "Review",
      slides: [
        { title: "Review", body: "Quarter recap", layout: "cover" },
        {
          title: "Points",
          body: "",
          bullets: ["a", "b"],
          tables: [{ headers: ["K", "V"], rows: [["x", "1"]] }],
          notes: "speaker",
        },
      ],
    })
    const deps = { getWorkspaceDir: () => dir }
    const res = await executeDesktopTool(deps, "read_powerpoint", { path: "deck.pptx" })
    expect(res?.error).toBeUndefined()
    const output = String(res?.output)
    expect(output).toContain("Deck: deck.pptx")
    expect(output).toContain("Slide 2: Points")
    expect(output).toContain("- a")
    expect(output).toContain("| K | V |")
    expect(output).toContain("Notes: speaker")

    const missing = await executeDesktopTool(deps, "read_powerpoint", {})
    expect(missing?.error).toBe("path is required")
  })
})
