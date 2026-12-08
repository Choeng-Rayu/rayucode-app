import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  createRealPowerPointDeck,
  formatExcelSummaryForAi,
  formatWordSummaryForAi,
  readRealExcelWorkbook,
  readRealMarkdownFile,
  readRealPowerPointDeck,
  readRealWordDocument,
  writeRealExcelWorkbook,
  writeRealWordDocument,
} from "../office-bridge"

describe("office-bridge (real .xlsx & .pptx generation and reading)", () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-office-test-"))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("writes a real .xlsx workbook with live formulas and reads it back accurately", async () => {
    const outPath = path.join(tmpDir, "Q4-Model.xlsx")
    const written = await writeRealExcelWorkbook(tmpDir, {
      filePath: outPath,
      sheets: [
        {
          name: "Budget",
          columns: ["A", "B", "C"],
          headers: { A: "Item", B: "Units", C: "Cost" },
          rows: [
            {
              rowNumber: 2,
              cells: { A: "Compute", B: 10, C: 250 },
              formats: { C: "currency" },
            },
            {
              rowNumber: 3,
              cells: { A: "Storage", B: 5, C: 100 },
              formats: { C: "currency" },
            },
            {
              rowNumber: 4,
              cells: { A: "Total", B: 15, C: 350 },
              formulas: { B: "=SUM(B2:B3)", C: "=SUM(C2:C3)" },
              formats: { C: "currency" },
              isTotal: true,
            },
          ],
        },
      ],
    })

    expect(written.ok).toBe(true)
    expect(fs.existsSync(written.filePath)).toBe(true)
    expect(written.workbook.fileName).toBe("Q4-Model.xlsx")
    expect(written.workbook.filePath).toBe(written.filePath)
    expect(written.workbook.sheets).toHaveLength(1)
    expect(written.workbook.sheets[0].name).toBe("Budget")
    expect(written.workbook.sheets[0].rows[2].formulas?.C).toBe("=SUM(C2:C3)")

    const loaded = await readRealExcelWorkbook(tmpDir, written.filePath)
    expect(loaded.fileName).toBe("Q4-Model.xlsx")
    expect(loaded.sheets).toHaveLength(1)
    expect(loaded.sheets[0].name).toBe("Budget")
    expect(loaded.sheets[0].headers.A).toBe("Item")
    expect(loaded.sheets[0].rows).toHaveLength(3)
    expect(loaded.sheets[0].rows[2].formulas?.C).toBe("=SUM(C2:C3)")

    const summary = formatExcelSummaryForAi(loaded)
    expect(summary).toContain("Budget")
    expect(summary).toContain("=SUM(C2:C3)")
  })

  it("creates a real OOXML .pptx PowerPoint file on disk", async () => {
    const outPath = path.join(tmpDir, "Review.pptx")
    const created = await createRealPowerPointDeck(tmpDir, {
      filePath: outPath,
      title: "Q3 Product Review",
      slides: [
        {
          kicker: "RayuCode",
          title: "Q3 Product Review",
          subtitle: "Executive Summary",
          body: "Real OOXML PowerPoint deck generated from RayuCode Desktop.",
          layout: "cover",
        },
        {
          kicker: "Scorecard",
          title: "Key Metrics",
          body: "Verified latency and cache performance.",
          metrics: [
            { label: "p99 Lookup", value: "144 ns", note: "-30% latency" },
            { label: "KV Warm", value: "94.2%", note: "Shared cache" },
          ],
          bullets: ["Native PTY terminal", "Real Chromium CDP browser"],
          notes: "Present metric highlights first.",
        },
      ],
    })

    expect(created.ok).toBe(true)
    expect(created.slideCount).toBe(2)
    expect(created.title).toBe("Q3 Product Review")
    expect(created.slides).toHaveLength(2)
    expect(created.slides[0].title).toBe("Q3 Product Review")
    expect(fs.existsSync(created.filePath)).toBe(true)

    // Verify real OOXML ZIP header (PK\x03\x04)
    const buf = fs.readFileSync(created.filePath)
    expect(buf.length).toBeGreaterThan(2000)
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)
  })

  it("preserves untouched sheets when updating an existing workbook and round-trips fractional percents accurately", async () => {
    const outPath = path.join(tmpDir, "Preserve.xlsx")
    await writeRealExcelWorkbook(tmpDir, {
      filePath: outPath,
      sheets: [
        {
          name: "Existing",
          columns: ["A", "B"],
          headers: { A: "Key", B: "Rate" },
          rows: [
            {
              rowNumber: 2,
              cells: { A: "Margin", B: 94.5 },
              formats: { B: "percent" },
            },
          ],
        },
        {
          name: "Notes",
          columns: ["A"],
          headers: { A: "Keep Me" },
          rows: [{ rowNumber: 2, cells: { A: "Untouched sheet row" } }],
        },
      ],
    })

    // Read fractional decimal (0.945) then write another sheet update
    const before = await readRealExcelWorkbook(tmpDir, outPath)
    const decimalRate = before.sheets[0].rows[0].cells.B
    expect(Number(decimalRate)).toBeCloseTo(0.945, 4)

    await writeRealExcelWorkbook(tmpDir, {
      filePath: outPath,
      sheets: [
        {
          name: "Existing",
          columns: ["A", "B"],
          headers: { A: "Key", B: "Rate" },
          rows: [
            {
              rowNumber: 2,
              cells: { A: "Margin", B: decimalRate },
              formats: { B: "percent" },
            },
          ],
        },
      ],
    })

    const after = await readRealExcelWorkbook(tmpDir, outPath)
    expect(after.sheets.map((s) => s.name)).toContain("Notes")
    expect(after.sheets.find((s) => s.name === "Notes")?.rows[0].cells.A).toBe(
      "Untouched sheet row"
    )
    expect(Number(after.sheets[0].rows[0].cells.B)).toBeCloseTo(0.945, 4)
  })

  it("writes a real OOXML .docx Word document with headings, rich text runs, lists, callouts, and tables and reads it back accurately", async () => {
    const outPath = path.join(tmpDir, "Architecture-Spec.docx")
    const written = await writeRealWordDocument(tmpDir, {
      filePath: outPath,
      title: "RayuCode Engine Architecture",
      subtitle: "Desktop & CLI Runtime Specification",
      author: "RayuCode QA",
      blocks: [
        { type: "heading", level: 1, text: "Executive Summary" },
        {
          type: "paragraph",
          text: "The engine shares a **single Rust daemon** with `rayu api-bridge` for *deterministic* tool execution.",
        },
        {
          type: "list",
          ordered: false,
          items: ["Zero external docx deps", "Live split-view rendering"],
        },
        {
          type: "list",
          ordered: true,
          items: ["Parse OOXML document.xml", "Render editable blocks"],
        },
        {
          type: "callout",
          title: "Security Note",
          text: "All IPC channels validate payloads through Zod schemas.",
        },
        {
          type: "table",
          headers: ["Component", "Format", "Status"],
          rows: [
            ["Word", ".docx", "Ready"],
            ["Excel", ".xlsx", "Ready"],
            ["PowerPoint", ".pptx", "Ready"],
          ],
        },
        { type: "divider" },
      ],
    })

    expect(written.ok).toBe(true)
    expect(fs.existsSync(written.filePath)).toBe(true)
    expect(written.wordCount).toBeGreaterThan(25)

    // Verify valid PKZIP signature (PK\x03\x04)
    const buf = fs.readFileSync(written.filePath)
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)
    expect(buf[2]).toBe(0x03)
    expect(buf[3]).toBe(0x04)

    const loaded = await readRealWordDocument(tmpDir, written.filePath)
    expect(loaded.fileName).toBe("Architecture-Spec.docx")
    expect(loaded.title).toBe("RayuCode Engine Architecture")
    expect(loaded.subtitle).toBe("Desktop & CLI Runtime Specification")
    expect(loaded.author).toBe("RayuCode QA")
    expect(loaded.stats.headings).toBe(1)
    expect(loaded.stats.tables).toBe(1)
    expect(loaded.stats.pages).toBe(1)

    const heading = loaded.blocks.find((b) => b.type === "heading")
    expect(heading?.type === "heading" && heading.text).toBe("Executive Summary")

    const para = loaded.blocks.find((b) => b.type === "paragraph")
    expect(para?.type === "paragraph" && para.text).toContain("single Rust daemon")
    expect(
      para?.type === "paragraph" &&
        para.runs?.some((r) => r.bold && r.text === "single Rust daemon")
    ).toBe(true)
    expect(
      para?.type === "paragraph" &&
        para.runs?.some((r) => r.code && r.text === "rayu api-bridge")
    ).toBe(true)

    const lists = loaded.blocks.filter((b) => b.type === "list")
    expect(lists).toHaveLength(2)
    expect(lists[0].type === "list" && lists[0].ordered).toBe(false)
    expect(lists[1].type === "list" && lists[1].ordered).toBe(true)

    const callout = loaded.blocks.find((b) => b.type === "callout")
    expect(callout?.type === "callout" && callout.title).toBe("Security Note")
    expect(callout?.type === "callout" && callout.text).toContain("Zod schemas")

    const table = loaded.blocks.find((b) => b.type === "table")
    expect(table?.type === "table" && table.headers).toEqual([
      "Component",
      "Format",
      "Status",
    ])
    expect(table?.type === "table" && table.rows).toHaveLength(3)

    const summary = formatWordSummaryForAi(loaded)
    expect(summary).toContain("RayuCode Engine Architecture")
    expect(summary).toContain("| Component | Format | Status |")
  })

  it("reads back a real OOXML .pptx PowerPoint deck with slide titles, bullets, and speaker notes", async () => {
    const outPath = path.join(tmpDir, "Board-Deck.pptx")
    await createRealPowerPointDeck(tmpDir, {
      filePath: outPath,
      title: "Q4 Board Deck",
      slides: [
        {
          kicker: "Executive Brief",
          title: "Q4 Board Deck",
          subtitle: "Growth & Reliability",
          body: "Strong adoption across desktop and VS Code workspaces.",
          notes: "Open with adoption numbers.",
          layout: "cover",
        },
        {
          kicker: "Delivery",
          title: "Key Shipping Milestones",
          body: "Major upgrades shipped this quarter.",
          bullets: [
            "Real OOXML PowerPoint & Word readers",
            "HTTP 206 streaming local video player",
            "Interactive JSON/YAML & CSV inspection",
          ],
          notes: "Highlight zero external binary dependencies.",
          layout: "bullets",
        },
      ],
    })

    const deck = await readRealPowerPointDeck(tmpDir, outPath)
    expect(deck.fileName).toBe("Board-Deck.pptx")
    expect(deck.title).toBe("Q4 Board Deck")
    expect(deck.slideCount).toBe(2)
    expect(deck.slides).toHaveLength(2)
    expect(deck.slides[0].title).toBe("Q4 Board Deck")
    expect(deck.slides[0].notes).toContain("Open with adoption numbers.")
    expect(deck.slides[1].title).toBe("Key Shipping Milestones")
    expect(deck.slides[1].bullets).toEqual([
      "Real OOXML PowerPoint & Word readers",
      "HTTP 206 streaming local video player",
      "Interactive JSON/YAML & CSV inspection",
    ])
    expect(deck.slides[1].notes).toContain("zero external binary")
  })

  it("parses and writes real .csv and .tsv files through the Excel workbook engine", async () => {
    const csvPath = path.join(tmpDir, "metrics.csv")
    fs.writeFileSync(
      csvPath,
      [
        'Route,"Cost, USD",Cache Hit',
        'Chat,"$68.20",94.5%',
        'Swarm,"$29.40",91.3%',
        'Total,"$97.60",92.9%',
      ].join("\n"),
      "utf8"
    )

    const loaded = await readRealExcelWorkbook(tmpDir, csvPath)
    expect(loaded.fileName).toBe("metrics.csv")
    expect(loaded.sheets).toHaveLength(1)
    expect(loaded.sheets[0].headers).toEqual({
      A: "Route",
      B: "Cost, USD",
      C: "Cache Hit",
    })
    expect(loaded.sheets[0].rows).toHaveLength(3)
    expect(loaded.sheets[0].rows[0].cells.B).toBe(68.2)
    expect(loaded.sheets[0].rows[0].formats?.B).toBe("currency")
    expect(loaded.sheets[0].rows[0].formats?.C).toBe("percent")
    expect(loaded.sheets[0].rows[2].isTotal).toBe(true)

    const tsvPath = path.join(tmpDir, "summary.tsv")
    const saved = await writeRealExcelWorkbook(tmpDir, {
      filePath: tsvPath,
      sheets: [
        {
          name: "Summary",
          columns: ["A", "B"],
          headers: { A: "Metric", B: "Value" },
          rows: [{ rowNumber: 2, cells: { A: "p99", B: 144 } }],
        },
      ],
    })
    expect(saved.ok).toBe(true)
    expect(fs.readFileSync(tsvPath, "utf8")).toContain("Metric\tValue\np99\t144")

    const reloadedTsv = await readRealExcelWorkbook(tmpDir, tsvPath)
    expect(reloadedTsv.sheets[0].rows[0].cells.B).toBe(144)
  })

  it("round-trips embedded PNG images and hyperlinks in Word .docx and tables/images in PowerPoint .pptx", async () => {
    // Valid 1x1 transparent PNG
    const tinyPngDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

    const docxPath = path.join(tmpDir, "Rich-Media.docx")
    const docRes = await writeRealWordDocument(tmpDir, {
      filePath: docxPath,
      title: "Rich Media Spec",
      blocks: [
        {
          type: "paragraph",
          text: "See RayuCode Docs for details.",
          runs: [
            { text: "See " },
            {
              text: "RayuCode Docs",
              href: "https://rayucode.com/docs",
              bold: true,
            },
            { text: " for details." },
          ],
        },
        {
          type: "image",
          dataUrl: tinyPngDataUrl,
          alt: "Architecture Diagram",
          widthPx: 320,
          heightPx: 180,
        },
      ],
    })
    expect(docRes.ok).toBe(true)

    const reloadedDoc = await readRealWordDocument(tmpDir, docxPath)
    const linkPara = reloadedDoc.blocks.find((b) => b.type === "paragraph")
    expect(
      linkPara?.type === "paragraph" &&
        linkPara.runs?.some(
          (r) =>
            r.text === "RayuCode Docs" && r.href === "https://rayucode.com/docs"
        )
    ).toBe(true)
    const imgBlock = reloadedDoc.blocks.find((b) => b.type === "image")
    expect(imgBlock?.type).toBe("image")
    if (imgBlock?.type === "image") {
      expect(imgBlock.dataUrl.startsWith("data:image/png;base64,")).toBe(true)
      expect(imgBlock.alt).toBe("Architecture Diagram")
    }

    const pptxPath = path.join(tmpDir, "Rich-Deck.pptx")
    const pptRes = await createRealPowerPointDeck(tmpDir, {
      filePath: pptxPath,
      title: "Rich Deck",
      slides: [
        {
          title: "Metrics & Visuals",
          body: "Deck with embedded table and image.",
          tables: [
            {
              headers: ["Channel", "Latency"],
              rows: [
                ["Desktop", "12ms"],
                ["VS Code", "18ms"],
              ],
            },
          ],
          images: [
            {
              dataUrl: tinyPngDataUrl,
              alt: "Latency chart",
              widthPx: 300,
              heightPx: 200,
            },
          ],
          notes: "Table and image should round-trip cleanly.",
        },
      ],
    })
    expect(pptRes.ok).toBe(true)

    const reloadedDeck = await readRealPowerPointDeck(tmpDir, pptxPath)
    expect(reloadedDeck.slides).toHaveLength(1)
    expect(reloadedDeck.slides[0].tables).toHaveLength(1)
    expect(reloadedDeck.slides[0].tables?.[0].headers).toEqual([
      "Channel",
      "Latency",
    ])
    expect(reloadedDeck.slides[0].tables?.[0].rows).toEqual([
      ["Desktop", "12ms"],
      ["VS Code", "18ms"],
    ])
    expect(reloadedDeck.slides[0].images).toHaveLength(1)
    expect(
      reloadedDeck.slides[0].images?.[0].dataUrl.startsWith(
        "data:image/png;base64,"
      )
    ).toBe(true)
  })

  it("reads real UTF-8 markdown files larger than 256 KB without truncation and rejects non-markdown extensions", () => {
    const largeBody = "# Large Design Doc\n\n" + "Line of prose for markdown preview.\n".repeat(9000)
    expect(Buffer.byteLength(largeBody, "utf8")).toBeGreaterThan(256 * 1024)
    const mdPath = path.join(tmpDir, "ARCHITECTURE.md")
    fs.writeFileSync(mdPath, largeBody, "utf8")

    const parsed = readRealMarkdownFile(tmpDir, mdPath)
    expect(parsed.fileName).toBe("ARCHITECTURE.md")
    expect(parsed.filePath).toBe(mdPath)
    expect(parsed.content).toBe(largeBody)
    expect(parsed.truncated).toBeUndefined()

    const txtPath = path.join(tmpDir, "notes.txt")
    fs.writeFileSync(txtPath, "plain text", "utf8")
    expect(() => readRealMarkdownFile(tmpDir, txtPath)).toThrow(/Unsupported markdown file/i)
  })
})
