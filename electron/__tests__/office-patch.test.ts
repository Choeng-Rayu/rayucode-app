/** @vitest-environment node */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import ExcelJS from "exceljs"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  readRealExcelWorkbook,
  readRealPowerPointDeck,
  readRealWordDocument,
} from "../office-bridge"
import { patchRealExcelWorkbook } from "../office-excel-patch"
import { legacyOfficeMessage, readZipEntries } from "../ooxml-zip"

const FIXTURES = path.join(__dirname, "fixtures")

function hasSoffice(): boolean {
  try {
    execFileSync("soffice", ["--version"], { stdio: "ignore", timeout: 20_000 })
    return true
  } catch {
    return false
  }
}

function zipParts(file: string): Map<string, Buffer> {
  return readZipEntries(fs.readFileSync(file))
}

describe("legacy binary Office files", () => {
  let tmp: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-legacy-"))
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])

  it("explains .xls, .doc and .ppt instead of throwing zip errors", async () => {
    for (const name of ["old.xls", "old.doc", "old.ppt"]) {
      fs.writeFileSync(path.join(tmp, name), OLE)
    }
    await expect(readRealExcelWorkbook(tmp, "old.xls")).rejects.toThrow(
      legacyOfficeMessage("Excel")
    )
    await expect(readRealWordDocument(tmp, "old.doc")).rejects.toThrow(
      legacyOfficeMessage("Word")
    )
    await expect(readRealPowerPointDeck(tmp, "old.ppt")).rejects.toThrow(
      legacyOfficeMessage("PowerPoint")
    )
    expect(legacyOfficeMessage("Excel")).toBe(
      'Legacy .xls files are not supported for preview. Click "Open in Excel" or save it as .xlsx.'
    )
  })
})

describe("Excel reader fidelity", () => {
  let tmp: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-xlsx-read-"))
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("reads shared formulas, merges, dates, booleans, rich text and hyperlinks", async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet("Data")
    ws.addRow(["Name", "Date", "Val", "Calc"])
    ws.addRow(["a", new Date("2026-01-15"), 10, { formula: "C2*2", result: 20 }])
    ws.addRow(["b", new Date("2026-02-15"), 5, { sharedFormula: "D2", result: 10 }])
    ws.addRow([
      { richText: [{ text: "rich " }, { text: "text", font: { bold: true } }] },
      true,
      { hyperlink: "https://x.com", text: "link" },
    ])
    ws.mergeCells("A6:C6")
    ws.getCell("A6").value = "merged"
    const file = path.join(tmp, "t.xlsx")
    await wb.xlsx.writeFile(file)

    const read = await readRealExcelWorkbook(tmp, file)
    const sheet = read.sheets[0]
    const row = (n: number) => sheet.rows.find((r) => r.rowNumber === n)!

    expect(row(3).formulas?.D).toBe("=C3*2")
    expect(row(3).cells.D).toBe(10)
    expect(row(2).types?.B).toBe("date")
    expect(row(4).types).toMatchObject({ A: "richText", B: "boolean", C: "hyperlink" })
    expect(row(4).cells.C).toBe("link")
    expect(row(6).cells).toMatchObject({ A: "merged", B: "", C: "" })
    expect(row(6).merged).toEqual({ B: "A6", C: "A6" })
    expect(sheet.merges).toEqual(["A6:C6"])
    expect(typeof read.mtimeMs).toBe("number")
  })
})

describe("patchRealExcelWorkbook (XML-level in-place patch)", () => {
  let tmp: string
  let file: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-xlsx-patch-"))
    file = path.join(tmp, "chart.xlsx")
    fs.copyFileSync(path.join(FIXTURES, "chart.xlsx"), file)
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("changes only the patched cell and keeps every untouched part byte-equal", async () => {
    const before = zipParts(file)
    const res = patchRealExcelWorkbook(tmp, {
      filePath: file,
      patches: [{ sheet: "Data", ref: "C2", value: 11 }],
    })
    expect(res).toEqual({ ok: true, filePath: file, patchedCells: 1 })

    const after = zipParts(file)
    for (const [name, data] of before) {
      if (name === "xl/worksheets/sheet1.xml" || name === "xl/workbook.xml") continue
      expect(after.get(name)?.equals(data), name).toBe(true)
    }
    expect(after.has("xl/charts/chart1.xml")).toBe(true)

    const sheetXml = after.get("xl/worksheets/sheet1.xml")!.toString("utf8")
    expect(sheetXml).toContain('<c r="C2"><v>11</v></c>')
    expect(sheetXml).toContain("<conditionalFormatting")
    expect(sheetXml).toContain('<mergeCell ref="A6:C6"/>')
    expect(sheetXml).toContain('<c r="B2" s="2" t="n"><v>46037</v></c>')
    expect(sheetXml).toContain("<f>C3*2</f>")
    expect(sheetXml).toContain('<c r="A7" t="b"><v>1</v></c>')
    expect(after.get("xl/workbook.xml")!.toString("utf8")).toContain('fullCalcOnLoad="1"')

    const reread = await readRealExcelWorkbook(tmp, file)
    const data = reread.sheets.find((s) => s.name === "Data")!
    const r2 = data.rows.find((r) => r.rowNumber === 2)!
    expect(r2.cells.C).toBe(11)
    expect(r2.types?.B).toBe("date")
    expect(data.rows.find((r) => r.rowNumber === 7)!.types?.A).toBe("boolean")
    expect(reread.sheets.find((s) => s.name === "Other")!.headers.A).toBe("keep me")
  })

  it("opens chart workbooks that ExcelJS cannot reconcile, without touching the file", async () => {
    const before = fs.readFileSync(file)
    const wb = await readRealExcelWorkbook(tmp, file)
    expect(wb.sheets.map((s) => s.name)).toEqual(["Data", "Other"])
    expect(wb.sheets[0].rows.find((r) => r.rowNumber === 2)!.formulas?.D).toBe("=C2*2")
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it("keeps the existing cell style and writes strings, booleans and formulas", () => {
    patchRealExcelWorkbook(tmp, {
      filePath: file,
      patches: [
        { sheet: "Data", ref: "E2", value: 0.5 },
        { sheet: "Data", ref: "A3", value: "Beta & <Co>" },
        { sheet: "Data", ref: "D2", formula: "=C2*3" },
        { sheet: "Data", ref: "F9", value: false },
      ],
    })
    const xml = zipParts(file).get("xl/worksheets/sheet1.xml")!.toString("utf8")
    expect(xml).toContain('<c r="E2" s="3"><v>0.5</v></c>')
    expect(xml).toContain('<c r="A3" t="inlineStr"><is><t>Beta &amp; &lt;Co&gt;</t></is></c>')
    expect(xml).toContain('<c r="D2"><f>C2*3</f></c>')
    expect(xml).toMatch(/<row r="9"><c r="F9" t="b"><v>0<\/v><\/c><\/row>/)
    expect(xml).toContain('<dimension ref="A1:F9"/>')
  })

  it("inserts new cells and rows in column / row order", () => {
    patchRealExcelWorkbook(tmp, {
      filePath: file,
      patches: [
        { sheet: "Data", ref: "A5", value: "between" },
        { sheet: "Data", ref: "AA2", value: 1 },
      ],
    })
    const xml = zipParts(file).get("xl/worksheets/sheet1.xml")!.toString("utf8")
    const r4 = xml.indexOf('<row r="4"')
    const r5 = xml.indexOf('<row r="5"')
    const r6 = xml.indexOf('<row r="6"')
    expect(r4).toBeLessThan(r5)
    expect(r5).toBeLessThan(r6)
    const row2 = /<row r="2"[^>]*>([\s\S]*?)<\/row>/.exec(xml)![1]
    expect(row2.indexOf('r="E2"')).toBeLessThan(row2.indexOf('r="AA2"'))
  })

  it("keeps rows beyond the 500-row read window", async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet("Big")
    for (let r = 1; r <= 600; r += 1) ws.addRow([`row ${r}`, r])
    const big = path.join(tmp, "big.xlsx")
    await wb.xlsx.writeFile(big)

    patchRealExcelWorkbook(tmp, { filePath: big, patches: [{ sheet: "Big", ref: "B2", value: 99 }] })
    const check = new ExcelJS.Workbook()
    await check.xlsx.readFile(big)
    const sheet = check.getWorksheet("Big")!
    expect(sheet.getCell("B2").value).toBe(99)
    expect(sheet.getCell("A600").value).toBe("row 600")
  })

  it("returns a conflict when the file changed after it was read", () => {
    const stale = fs.statSync(file).mtimeMs - 10_000
    const res = patchRealExcelWorkbook(tmp, {
      filePath: file,
      expectedMtimeMs: stale,
      patches: [{ sheet: "Data", ref: "C2", value: 1 }],
    })
    expect(res).toEqual({ ok: false, conflict: true, filePath: file })
  })

  it("adds new sheets and rejects unknown sheets", async () => {
    patchRealExcelWorkbook(tmp, {
      filePath: file,
      addSheets: ["Notes"],
      patches: [{ sheet: "Notes", ref: "A1", value: "hello" }],
    })
    const wb = await readRealExcelWorkbook(tmp, file)
    expect(wb.sheets.find((s) => s.name === "Notes")!.headers.A).toBe("hello")

    expect(() =>
      patchRealExcelWorkbook(tmp, { filePath: file, patches: [{ sheet: "Nope", ref: "A1", value: 1 }] })
    ).toThrow("Worksheet not found: Nope")
  })

  it.skipIf(!hasSoffice())("produces a file LibreOffice can open", () => {
    patchRealExcelWorkbook(tmp, { filePath: file, patches: [{ sheet: "Data", ref: "C2", value: 11 }] })
    execFileSync("soffice", ["--headless", "--convert-to", "csv", "--outdir", tmp, file], {
      stdio: "ignore",
      timeout: 60_000,
    })
    const csv = fs.readFileSync(path.join(tmp, "chart.csv"), "utf8")
    expect(csv).toContain("Alpha")
    expect(csv).toContain("11")
  }, 90_000)
})

describe("writeRealExcelWorkbook on an existing workbook", () => {
  let tmp: string
  let file: string
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-xlsx-write-"))
    file = path.join(tmp, "chart.xlsx")
    fs.copyFileSync(path.join(FIXTURES, "chart.xlsx"), file)
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it("round-trips the read model as a no-op and patches only changed cells", async () => {
    const { writeRealExcelWorkbook } = await import("../office-bridge")
    const before = zipParts(file)
    const read = await readRealExcelWorkbook(tmp, file)
    const data = read.sheets.find((s) => s.name === "Data")!

    // Unchanged round-trip: nothing in the package changes.
    await writeRealExcelWorkbook(tmp, { filePath: file, sheets: [data] })
    const same = zipParts(file)
    for (const [name, buf] of before) {
      expect(same.get(name)?.equals(buf), name).toBe(true)
    }

    // One edited cell: only the sheet XML changes (fullCalcOnLoad is already set).
    const edited = structuredClone(data)
    edited.rows.find((r) => r.rowNumber === 3)!.cells.C = 42
    await writeRealExcelWorkbook(tmp, { filePath: file, sheets: [edited] })
    const after = zipParts(file)
    const changed = [...before.keys()].filter((k) => !after.get(k)?.equals(before.get(k)!))
    expect(changed).toEqual(["xl/worksheets/sheet1.xml"])
    const xml = after.get("xl/worksheets/sheet1.xml")!.toString("utf8")
    expect(xml).toContain('<c r="C3"><v>42</v></c>')
    expect(xml).toContain('<c r="B2" s="2" t="n"><v>46037</v></c>')
    expect(xml).not.toMatch(/<c r="B6"[^>]*>.*Merged note/)
  })
})
