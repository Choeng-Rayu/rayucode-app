/** @vitest-environment node */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  readRealWordDocument,
  writeRealWordDocument,
  type OfficeWordBlockInput,
  type OfficeWordDocumentPayload,
} from "../office-bridge"
import { readZipEntries } from "../ooxml-zip"
import { splitTopLevelElements } from "../office-word-patch"

const FIXTURES = path.join(__dirname, "fixtures")
const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

function hasSoffice(): boolean {
  try {
    execFileSync("soffice", ["--version"], { stdio: "ignore", timeout: 20_000 })
    return true
  } catch {
    return false
  }
}

function parts(file: string): Map<string, Buffer> {
  return readZipEntries(fs.readFileSync(file))
}

function text(file: string, name: string): string {
  return parts(file).get(name)!.toString("utf8")
}

function toInputs(doc: OfficeWordDocumentPayload): OfficeWordBlockInput[] {
  return structuredClone(doc.blocks) as OfficeWordBlockInput[]
}

async function save(tmp: string, doc: OfficeWordDocumentPayload, blocks: OfficeWordBlockInput[]) {
  return writeRealWordDocument(tmp, {
    filePath: doc.filePath,
    title: doc.title,
    subtitle: doc.subtitle,
    author: doc.author,
    blocks,
    expectedMtimeMs: doc.mtimeMs,
  })
}

describe("splitTopLevelElements", () => {
  it("handles nesting, self-closing tags and comments", () => {
    const xml = `<w:p><w:r><w:t>a</w:t></w:r></w:p><!-- <w:p> --><w:bookmarkStart w:id="1"/><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>`
    expect(splitTopLevelElements(xml).map((e) => e.tag)).toEqual([
      "w:p",
      "w:bookmarkStart",
      "w:tbl",
    ])
  })
})

describe("writeRealWordDocument on an existing .docx", () => {
  let tmp: string
  let file: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-docx-"))
    file = path.join(tmp, "header-footer.docx")
    fs.copyFileSync(path.join(FIXTURES, "header-footer.docx"), file)
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("leaves the file untouched when nothing changed", async () => {
    const before = fs.readFileSync(file)
    const doc = await readRealWordDocument(tmp, file)
    const res = await save(tmp, doc, toInputs(doc))
    expect(res.ok).toBe(true)
    expect(res.patched).toBe(true)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it("edits one paragraph and keeps styles, headers, footers and sectPr", async () => {
    const before = parts(file)
    const doc = await readRealWordDocument(tmp, file)
    const blocks = toInputs(doc)
    const intro = blocks.find((b) => b.text === "Intro paragraph in brand style.")!
    intro.text = "Rewritten intro."
    const res = await save(tmp, doc, blocks)
    expect(res.ok).toBe(true)

    const after = parts(file)
    const changed = [...before.keys()].filter((k) => !after.get(k)?.equals(before.get(k)!))
    expect(changed.sort()).toEqual(["docProps/core.xml", "word/document.xml"])
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort())

    const xml = after.get("word/document.xml")!.toString("utf8")
    expect(xml).toContain(
      '<w:p><w:pPr><w:pStyle w:val="BrandBody"/></w:pPr><w:r><w:t xml:space="preserve">Rewritten intro.</w:t></w:r></w:p>'
    )
    const origXml = before.get("word/document.xml")!.toString("utf8")
    const sectPr = /<w:sectPr\b[\s\S]*?<\/w:sectPr>/.exec(origXml)![0]
    expect(xml).toContain(sectPr)
    expect(sectPr).toContain("w:headerReference")
    // Untouched blocks are byte-identical.
    expect(xml).toContain(
      '<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>'
    )
    expect(xml).toContain('<w:tblLook w:firstColumn="1"')
    expect(xml).toContain('r:embed="rId11"')

    const reread = await readRealWordDocument(tmp, file)
    expect(reread.blocks.map((b) => b.type)).toEqual(doc.blocks.map((b) => b.type))
  })

  it("appends new blocks with non-colliding relationship ids and numbering", async () => {
    const doc = await readRealWordDocument(tmp, file)
    const blocks = toInputs(doc)
    blocks.push(
      {
        type: "paragraph",
        text: "See docs",
        runs: [{ text: "See " }, { text: "docs", href: "https://example.com/docs" }],
      },
      { type: "list", ordered: true, items: ["one", "two"] },
      { type: "image", dataUrl: PNG_1PX, alt: "dot", widthPx: 10, heightPx: 10 },
      { type: "callout", title: "Note", text: "Callout body" }
    )
    const res = await save(tmp, doc, blocks)
    expect(res.ok).toBe(true)

    const rels = text(file, "word/_rels/document.xml.rels")
    const ids = [...rels.matchAll(/Id="(rId\d+)"/g)].map((m) => m[1])
    expect(new Set(ids).size).toBe(ids.length)
    expect(rels).toContain('Target="https://example.com/docs" TargetMode="External"')
    expect(rels).toContain('Target="media/rayu-image1.png"')
    expect(rels).toContain('Target="media/image1.png"')
    expect(parts(file).has("word/media/image1.png")).toBe(true)
    expect(parts(file).has("word/media/rayu-image1.png")).toBe(true)

    const numbering = text(file, "word/numbering.xml")
    const numIds = [...numbering.matchAll(/<w:num w:numId="(\d+)"/g)].map((m) => m[1])
    expect(new Set(numIds).size).toBe(numIds.length)

    // New style IDs are appended once, existing ones are kept.
    const styles = text(file, "word/styles.xml")
    expect(styles.match(/w:styleId="Callout"/g)).toHaveLength(1)
    expect(styles).toContain('w:styleId="BrandBody"')

    const docPrIds = [...text(file, "word/document.xml").matchAll(/<wp:docPr\b[^>]*\bid="(\d+)"/g)].map(
      (m) => m[1]
    )
    expect(new Set(docPrIds).size).toBe(docPrIds.length)

    const reread = await readRealWordDocument(tmp, file)
    const list = reread.blocks.find((b) => b.type === "list" && b.ordered)
    expect(list && list.type === "list" ? list.items : []).toEqual(["one", "two"])
    expect(reread.blocks.some((b) => b.type === "callout")).toBe(true)
    expect(reread.blocks.filter((b) => b.type === "image")).toHaveLength(2)
  })

  it("patches table cells and list items in place", async () => {
    const doc = await readRealWordDocument(tmp, file)
    const blocks = toInputs(doc)
    const table = blocks.find((b) => b.type === "table")!
    table.rows = [["A", "7"], ["B", "8"]]
    const list = blocks.find((b) => b.type === "list")!
    list.items = ["First bullet", "Changed bullet", "Third bullet"]
    await save(tmp, doc, blocks)

    const xml = text(file, "word/document.xml")
    expect(xml.match(/<w:tr>/g)).toHaveLength(3)
    expect(xml).toContain('<w:tcW w:type="dxa" w:w="4320"/>')
    expect(xml.match(/<w:pStyle w:val="ListBullet"\/>/g)).toHaveLength(3)

    const reread = await readRealWordDocument(tmp, file)
    const t = reread.blocks.find((b) => b.type === "table")
    expect(t && t.type === "table" ? t.rows : []).toEqual([["A", "7"], ["B", "8"]])
    const l = reread.blocks.find((b) => b.type === "list")
    expect(l && l.type === "list" ? l.items : []).toEqual([
      "First bullet",
      "Changed bullet",
      "Third bullet",
    ])
  })

  it("deletes and reorders blocks without touching unmodelled elements", async () => {
    const doc = await readRealWordDocument(tmp, file)
    const blocks = toInputs(doc)
    const heading = blocks.findIndex((b) => b.type === "heading")
    const [h] = blocks.splice(heading, 1)
    blocks.splice(2, 0, h)
    const without = blocks.filter((b) => b.type !== "table")
    await save(tmp, doc, without)

    const reread = await readRealWordDocument(tmp, file)
    expect(reread.blocks.some((b) => b.type === "table")).toBe(false)
    expect(reread.blocks.map((b) => b.type)).toEqual(without.map((b) => b.type))
    expect(text(file, "word/document.xml")).toContain("w:footerReference")
  })

  it("returns a conflict when the file changed after it was read", async () => {
    const doc = await readRealWordDocument(tmp, file)
    const before = fs.readFileSync(file)
    const res = await writeRealWordDocument(tmp, {
      filePath: file,
      title: doc.title,
      blocks: [{ type: "paragraph", text: "overwrite" }],
      expectedMtimeMs: (doc.mtimeMs ?? 0) - 10_000,
    })
    expect(res.ok).toBe(false)
    expect(res.conflict).toBe(true)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it.skipIf(!hasSoffice())("produces a file LibreOffice can open", async () => {
    const doc = await readRealWordDocument(tmp, file)
    const blocks = toInputs(doc)
    blocks.push({ type: "list", ordered: false, items: ["added"] })
    await save(tmp, doc, blocks)
    execFileSync("soffice", ["--headless", "--convert-to", "txt", "--outdir", tmp, file], {
      stdio: "ignore",
      timeout: 60_000,
    })
    const out = fs.readFileSync(path.join(tmp, "header-footer.txt"), "utf8")
    expect(out).toContain("Quarterly Report")
    expect(out).toContain("added")
  }, 90_000)
})

describe("writeRealWordDocument for a new file", () => {
  let tmp: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-docx-new-"))
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("still builds a fresh package", async () => {
    const res = await writeRealWordDocument(tmp, {
      filePath: path.join(tmp, "fresh.docx"),
      title: "Fresh",
      blocks: [
        { type: "heading", level: 1, text: "Hello" },
        { type: "list", items: ["a"] },
        { type: "image", dataUrl: PNG_1PX },
      ],
    })
    expect(res.ok).toBe(true)
    expect(res.patched).toBe(false)
    expect(res.document.title).toBe("Fresh")
    expect(res.document.blocks.map((b) => b.type)).toEqual(["heading", "list", "image"])
  })
})
