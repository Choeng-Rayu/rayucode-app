/** @vitest-environment node */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  createRealPowerPointDeck,
  rayuCopyPath,
  readRealPowerPointDeck,
  type OfficePowerPointDeckPayload,
  type OfficePowerPointSlideSpec,
} from "../office-bridge"
import { readZipEntries } from "../ooxml-zip"
import { hasSoffice, sofficeConvert } from "./soffice"

const FIXTURES = path.join(__dirname, "fixtures")

function parts(file: string): Map<string, Buffer> {
  return readZipEntries(fs.readFileSync(file))
}

function changedParts(before: Map<string, Buffer>, after: Map<string, Buffer>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((k) => !before.get(k) || !after.get(k)?.equals(before.get(k)!))
    .sort()
}

function edit(deck: OfficePowerPointDeckPayload): OfficePowerPointSlideSpec[] {
  return structuredClone(deck.slides)
}

describe("createRealPowerPointDeck on an existing deck", () => {
  let tmp: string
  let file: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-pptx-"))
    file = path.join(tmp, "themed.pptx")
    fs.copyFileSync(path.join(FIXTURES, "themed.pptx"), file)
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("does not touch the file when nothing changed", async () => {
    const before = fs.readFileSync(file)
    const deck = await readRealPowerPointDeck(tmp, file)
    expect(deck.generatedBy).toBe("external")
    const res = await createRealPowerPointDeck(tmp, {
      filePath: file,
      title: deck.title,
      slides: edit(deck),
      expectedMtimeMs: deck.mtimeMs,
    })
    expect(res.ok).toBe(true)
    expect(res.patched).toBe(true)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it("patches title, subtitle, body and notes text and keeps the theme", async () => {
    const before = parts(file)
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = edit(deck)
    slides[0].title = "Renamed Deck"
    slides[0].subtitle = "New subtitle"
    slides[1].body = "First point\n\nEdited second point"
    slides[1].notes = "New speaker notes"

    const res = await createRealPowerPointDeck(tmp, {
      filePath: file,
      title: deck.title,
      slides,
      expectedMtimeMs: deck.mtimeMs,
    })
    expect(res).toMatchObject({ ok: true, patched: true, filePath: file })
    expect(changedParts(before, parts(file))).toEqual([
      "ppt/notesSlides/notesSlide1.xml",
      "ppt/slides/slide1.xml",
      "ppt/slides/slide2.xml",
    ])

    const slide2 = parts(file).get("ppt/slides/slide2.xml")!.toString("utf8")
    expect(slide2).toContain("<a:t>Edited second point</a:t>")
    expect(slide2).toContain('<p:ph idx="1"/>')
    expect(slide2).toContain('r:embed="rId2"')

    const reread = await readRealPowerPointDeck(tmp, file)
    expect(reread.slides[0].title).toBe("Renamed Deck")
    expect(reread.slides[0].subtitle).toBe("New subtitle")
    expect(reread.slides[1].body).toBe("First point\n\nEdited second point")
    expect(reread.slides[1].notes).toBe("New speaker notes")
    expect(reread.slides[1].images).toHaveLength(1)
    expect(reread.author).toBe("Jane Analyst")
  })

  it("adds and removes paragraphs inside one text box", async () => {
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = edit(deck)
    slides[1].body = "Only point"
    slides[1].bullets = ["Bullet A", "Bullet B"]
    await createRealPowerPointDeck(tmp, { filePath: file, title: deck.title, slides })

    const reread = await readRealPowerPointDeck(tmp, file)
    expect(reread.slides[1].body).toBe("Only point")
    expect(reread.slides[1].bullets).toEqual(["Bullet A", "Bullet B"])
  })

  it("writes structural edits of an external deck to a .rayu.pptx copy", async () => {
    const before = fs.readFileSync(file)
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = edit(deck)
    slides.push({ id: "new", title: "Added slide", body: "" })

    const res = await createRealPowerPointDeck(tmp, { filePath: file, title: deck.title, slides })
    expect(res.ok).toBe(true)
    expect(res.savedAsCopy).toBe(true)
    expect(res.reason).toBe("Slides were added or removed")
    expect(res.filePath).toBe(path.join(tmp, "themed.rayu.pptx"))
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    const copy = await readRealPowerPointDeck(tmp, res.filePath)
    expect(copy.slideCount).toBe(3)
    expect(copy.generatedBy).toBe("rayucode")
  })

  it("returns a conflict when the file changed after it was read", async () => {
    const deck = await readRealPowerPointDeck(tmp, file)
    const before = fs.readFileSync(file)
    const slides = edit(deck)
    slides[0].title = "Mine"
    const res = await createRealPowerPointDeck(tmp, {
      filePath: file,
      title: deck.title,
      slides,
      expectedMtimeMs: (deck.mtimeMs ?? 0) - 10_000,
    })
    expect(res).toMatchObject({ ok: false, conflict: true })
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it("still regenerates RayuCode decks in place for structural edits", async () => {
    const own = path.join(tmp, "own.pptx")
    await createRealPowerPointDeck(tmp, {
      filePath: own,
      title: "Own",
      slides: [{ title: "One", body: "Body" }],
    })
    const deck = await readRealPowerPointDeck(tmp, own)
    expect(deck.generatedBy).toBe("rayucode")
    const res = await createRealPowerPointDeck(tmp, {
      filePath: own,
      title: "Own",
      slides: [...edit(deck), { title: "Two", body: "More" }],
    })
    expect(res.filePath).toBe(own)
    expect(res.savedAsCopy).toBeUndefined()
    expect((await readRealPowerPointDeck(tmp, own)).slideCount).toBe(2)
  })

  it.skipIf(!hasSoffice())("produces a deck LibreOffice can open", async () => {
    const deck = await readRealPowerPointDeck(tmp, file)
    const slides = edit(deck)
    slides[1].bullets = ["Converted bullet"]
    await createRealPowerPointDeck(tmp, { filePath: file, title: deck.title, slides })
    sofficeConvert(file, "pdf", tmp)
    expect(fs.statSync(path.join(tmp, "themed.pdf")).size).toBeGreaterThan(1000)
  }, 90_000)
})

describe("rayuCopyPath", () => {
  it("adds .rayu once", () => {
    expect(rayuCopyPath("/a/deck.pptx")).toBe("/a/deck.rayu.pptx")
    expect(rayuCopyPath("/a/deck.rayu.pptx")).toBe("/a/deck.rayu.pptx")
  })
})
