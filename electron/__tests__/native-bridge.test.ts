/** @vitest-environment node */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { openPath } = vi.hoisted(() => ({ openPath: vi.fn().mockResolvedValue("") }))
vi.mock("electron", () => ({
  shell: { openPath, openExternal: vi.fn(), showItemInFolder: vi.fn() },
}))

import { readRealPowerPointDeck } from "../office-bridge"
import { openInPowerPoint, openInVSCode } from "../native-bridge"

const FIXTURES = path.join(__dirname, "fixtures")

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
}

describe("openInPowerPoint", () => {
  let tmp: string
  let file: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-open-pptx-"))
    file = path.join(tmp, "themed.pptx")
    fs.copyFileSync(path.join(FIXTURES, "themed.pptx"), file)
    openPath.mockClear()
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("opens an existing deck without rewriting it", async () => {
    const before = sha256(file)
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = deck.slides.map((s, i) => ({ ...s, id: s.id ?? `s${i}`, title: "Changed" }))
    const res = await openInPowerPoint({ filePath: file, title: deck.title, slides }, tmp)
    expect(res.filePath).toBe(file)
    expect(sha256(file)).toBe(before)
  })

  it("saves dirty text edits in place before opening", async () => {
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = deck.slides.map((s, i) => ({ ...s, id: s.id ?? `s${i}` }))
    slides[0].title = "Edited before open"
    const res = await openInPowerPoint(
      { filePath: file, title: deck.title, slides, dirty: true, expectedMtimeMs: deck.mtimeMs },
      tmp
    )
    expect(res.filePath).toBe(file)
    expect((await readRealPowerPointDeck(tmp, file)).slides[0].title).toBe("Edited before open")
  })

  it("does not open a stale file when the dirty save conflicts", async () => {
    const before = sha256(file)
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = deck.slides.map((s, i) => ({ ...s, id: s.id ?? `s${i}`, title: "Mine" }))
    const res = await openInPowerPoint(
      { filePath: file, title: deck.title, slides, dirty: true, expectedMtimeMs: 1 },
      tmp
    )
    expect(res).toMatchObject({ ok: false, conflict: true })
    expect(openPath).not.toHaveBeenCalled()
    expect(sha256(file)).toBe(before)
  })

  it("creates a deck when there is no file yet", async () => {
    const target = path.join(tmp, "new.pptx")
    const res = await openInPowerPoint(
      { filePath: target, title: "New", slides: [{ id: "a", title: "One", body: "" }] },
      tmp
    )
    expect(res.filePath).toBe(target)
    expect(fs.existsSync(target)).toBe(true)
  })
})

describe("openInVSCode path confinement", () => {
  let workspace: string
  let outside: string
  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-ws-"))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vsc-out-"))
  })
  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it("rejects flag-like paths and paths outside the workspace or ~/.rayu/worktrees", async () => {
    const flagRes = await openInVSCode("--install-extension=evil.ext", undefined, workspace)
    expect(flagRes.ok).toBe(false)
    expect(flagRes.error).toMatch(/invalid path/i)

    const outsideFile = path.join(outside, "secret.txt")
    fs.writeFileSync(outsideFile, "secret")
    const outRes = await openInVSCode(outsideFile, 1, workspace)
    expect(outRes.ok).toBe(false)
    expect(outRes.error).toMatch(/outside the active workspace/i)
  })

  it("rejects non-existent deep paths that escape through a symlinked ancestor", async () => {
    const linkDir = path.join(workspace, "escaped-link")
    fs.symlinkSync(outside, linkDir)
    const escapedNested = path.join(linkDir, "nonexistent-dir", "deep", "file.ts")
    const res = await openInVSCode(escapedNested, 10, workspace)
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/outside the active workspace/i)
  })
})
