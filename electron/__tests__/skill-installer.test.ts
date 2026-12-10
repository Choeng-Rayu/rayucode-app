/** @vitest-environment node */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { describe, expect, it } from "vitest"

import {
  OBSIDIAN_CONNECTORS_CATALOG,
  installSkillsFromSource,
  installSkillsFromTarGzBuffer,
  resolveSkillSource,
} from "../shared/skill-installer"

function buildTarGz(entries: Array<{ path: string; content: string }>): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const data = Buffer.from(entry.content, "utf8")
    const header = Buffer.alloc(512, 0)
    header.write(entry.path, 0, Math.min(entry.path.length, 100), "utf8")
    header.write("0000644\0", 100, 8, "ascii")
    header.write("0000000\0", 108, 8, "ascii")
    header.write("0000000\0", 116, 8, "ascii")
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii")
    header.write("00000000000\0", 136, 12, "ascii")
    header.fill(0x20, 148, 156)
    header.write("0", 156, 1, "ascii")
    header.write("ustar\0", 257, 6, "ascii")
    header.write("00", 263, 2, "ascii")
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii")

    chunks.push(header)
    chunks.push(data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0))
  }
  chunks.push(Buffer.alloc(1024, 0))
  return zlib.gzipSync(Buffer.concat(chunks))
}

describe("Shared Skill Pack Installer (Obsidian Connectors & GitHub repos)", () => {
  it("resolves Obsidian aliases, official docs URLs, endorsed skills, and GitHub repos", () => {
    for (const input of [
      "obsidian",
      "obsidian-connectors",
      "obsidian-skills",
      "https://obsidian.md/help/connectors",
      "https://help.obsidian.md/connectors",
      "https://github.com/obsidianmd/obsidian-skills",
      "obsidianmd/obsidian-skills",
    ]) {
      const resolved = resolveSkillSource(input)
      expect(resolved.owner).toBe("obsidianmd")
      expect(resolved.repo).toBe("obsidian-skills")
      expect(resolved.skillFilter).toEqual([])
      expect(resolved.archiveUrl).toBe(
        "https://github.com/obsidianmd/obsidian-skills/archive/HEAD.tar.gz"
      )
    }

    const single = resolveSkillSource("obsidian-markdown")
    expect(single.owner).toBe("obsidianmd")
    expect(single.repo).toBe("obsidian-skills")
    expect(single.skillFilter).toEqual(["obsidian-markdown"])

    expect(OBSIDIAN_CONNECTORS_CATALOG).toHaveLength(7)
  })

  it("rejects insecure URLs, embedded credentials, and path traversal", () => {
    for (const bad of [
      "",
      "http://github.com/obsidianmd/obsidian-skills",
      "https://user:pass@github.com/obsidianmd/obsidian-skills",
      "https://example.com/obsidian-skills",
      "../evil/repo",
      "nonexistent-skill",
    ]) {
      expect(() => resolveSkillSource(bad)).toThrow()
    }
  })

  it("extracts Obsidian plugin skills and reference files safely from a tar.gz archive", () => {
    const archive = buildTarGz([
      {
        path: "obsidian-skills-main/plugins/obsidian/skills/obsidian-markdown/SKILL.md",
        content:
          "---\nname: obsidian-markdown\ndescription: Obsidian Flavored Markdown\n---\n\n# Markdown\n",
      },
      {
        path: "obsidian-skills-main/plugins/obsidian/skills/obsidian-markdown/references/CALLOUTS.md",
        content: "# Callouts\n",
      },
      {
        path: "obsidian-skills-main/plugins/obsidian/skills/defuddle/SKILL.md",
        content:
          "---\nname: defuddle\ndescription: Clean markdown extractor\n---\n\n# Defuddle\n",
      },
    ])

    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-skill-test-"))
    try {
      const outcome = installSkillsFromTarGzBuffer(
        archive,
        dest,
        "global",
        [],
        "obsidianmd/obsidian-skills"
      )
      expect(outcome.installed).toHaveLength(2)
      expect(outcome.installed.every((r) => !r.updated)).toBe(true)
      expect(
        fs.existsSync(path.join(dest, "obsidian-markdown", "SKILL.md"))
      ).toBe(true)
      expect(
        fs.existsSync(
          path.join(dest, "obsidian-markdown", "references", "CALLOUTS.md")
        )
      ).toBe(true)

      // Filtered re-install marks existing skill as updated
      const updated = installSkillsFromTarGzBuffer(
        archive,
        dest,
        "global",
        ["obsidian-markdown"],
        "obsidianmd/obsidian-skills"
      )
      expect(updated.installed).toHaveLength(1)
      expect(updated.installed[0]?.name).toBe("obsidian-markdown")
      expect(updated.installed[0]?.updated).toBe(true)
    } finally {
      fs.rmSync(dest, { recursive: true, force: true })
    }
  })

  it("rejects path traversal entries in tarballs", () => {
    const badArchive = buildTarGz([
      { path: "../escape.txt", content: "owned" },
    ])
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-skill-traversal-"))
    try {
      expect(() =>
        installSkillsFromTarGzBuffer(badArchive, dest, "global", [], "evil/repo")
      ).toThrow(/unsafe path|traversal/i)
    } finally {
      fs.rmSync(dest, { recursive: true, force: true })
    }
  })

  it("downloads and installs via injected fetchImpl into global rayuHome", async () => {
    const archive = buildTarGz([
      {
        path: "obsidian-skills-main/plugins/obsidian/skills/knap/SKILL.md",
        content: "---\nname: knap\ndescription: Template renderer\n---\n\n# Knap\n",
      },
    ])
    const rayuHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-home-test-"))
    try {
      const outcome = await installSkillsFromSource({
        source: "https://obsidian.md/help/connectors",
        skills: ["knap"],
        scope: "global",
        rayuHome,
        fetchImpl: async () =>
          new Response(new Uint8Array(archive), { status: 200 }),
      })
      expect(outcome.installed).toHaveLength(1)
      expect(outcome.installed[0]?.name).toBe("knap")
      expect(
        fs.existsSync(path.join(rayuHome, "skills", "knap", "SKILL.md"))
      ).toBe(true)
    } finally {
      fs.rmSync(rayuHome, { recursive: true, force: true })
    }
  })
})
