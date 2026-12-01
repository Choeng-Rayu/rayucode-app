import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import {
  appendRelationships,
  assertOoxmlZip,
  atomicWriteFile,
  escapeXml,
  hasMtimeConflict,
  parseOoxmlRelationships,
  readZipEntries,
  resolveOoxmlZipTarget,
  writeZipEntryMap,
} from "./ooxml-zip.js"

/**
 * In-place .xlsx cell patcher.
 *
 * Edits only the `<c>` elements named by the patches inside each sheet's XML.
 * Every other part of the package (charts, drawings, pivots, conditional
 * formatting, styles, shared strings, themes, defined names) is copied
 * byte-for-byte, so saving from the preview never loses workbook content
 * the preview does not model.
 */

export type OfficeExcelPatchFormat = "currency" | "percent" | "number" | "text" | "date"

export interface OfficeExcelCellPatch {
  /** Worksheet name as shown in the tab. */
  sheet: string
  /** A1-style cell reference, e.g. "C2". */
  ref: string
  /** New value. `null`/`""` clears the cell (keeping its style). */
  value?: string | number | boolean | null
  /** Formula with or without the leading `=`. Takes precedence over `value`. */
  formula?: string
  /** Display format hint; only applied when the cell has no style yet. */
  format?: OfficeExcelPatchFormat
}

export interface PatchExcelInput {
  filePath: string
  patches: OfficeExcelCellPatch[]
  /** Sheets to create (appended, empty) before applying patches. */
  addSheets?: string[]
  /** mtime from the last read; a newer file on disk returns `conflict`. */
  expectedMtimeMs?: number
}

export type PatchExcelResult =
  | { ok: true; filePath: string; patchedCells: number }
  | { ok: false; conflict: true; filePath: string }

const SHEET_REL_TYPE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
const SHEET_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"

function expandPath(rawPath: string, workspaceDir: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2))
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed)
  return path.resolve(workspaceDir, trimmed)
}

export function columnLettersToNumber(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64)
  }
  return n
}

export function parseCellRef(ref: string): { col: string; colNum: number; row: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref.trim())
  if (!m) return null
  const row = Number.parseInt(m[2], 10)
  if (!Number.isFinite(row) || row < 1) return null
  const col = m[1].toUpperCase()
  return { col, colNum: columnLettersToNumber(col), row }
}

/** Map sheet display name -> zip entry path of its worksheet XML. */
function resolveSheetPaths(entries: Map<string, Buffer>): Map<string, string> {
  const result = new Map<string, string>()
  const workbookXml = entries.get("xl/workbook.xml")?.toString("utf8")
  if (!workbookXml) return result
  const rels = parseOoxmlRelationships(entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8"))
  for (const m of workbookXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const attrs = m[1]
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1]
    const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1] ?? /\bid="([^"]+)"/.exec(attrs)?.[1]
    if (!name || !rid) continue
    const rel = rels.get(rid)
    if (!rel) continue
    result.set(decodeName(name), resolveOoxmlZipTarget("xl", rel.target))
  }
  return result
}

function decodeName(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}

/** Style index -> number format id, from xl/styles.xml cellXfs. */
function readCellXfNumFmts(stylesXml?: string): number[] {
  if (!stylesXml) return []
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1]
  if (!cellXfs) return []
  const out: number[] = []
  for (const m of cellXfs.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)) {
    out.push(Number.parseInt(/\bnumFmtId="(\d+)"/.exec(m[1])?.[1] ?? "0", 10))
  }
  return out
}

/** Find the first existing style index whose number format matches `format`. */
function findStyleForFormat(numFmts: number[], stylesXml: string | undefined, format: OfficeExcelPatchFormat): number | undefined {
  const custom = new Map<number, string>()
  if (stylesXml) {
    for (const m of stylesXml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
      custom.set(Number.parseInt(m[1], 10), m[2])
    }
  }
  const matches = (id: number): boolean => {
    const code = custom.get(id) ?? ""
    switch (format) {
      case "percent":
        return id === 9 || id === 10 || code.includes("%")
      case "currency":
        return (id >= 5 && id <= 8) || /[$€£¥]/.test(code)
      case "date":
        return (id >= 14 && id <= 22) || /[dmy]{2,}/i.test(code)
      case "number":
        return id >= 1 && id <= 4
      default:
        return false
    }
  }
  const idx = numFmts.findIndex((id) => matches(id))
  return idx >= 0 ? idx : undefined
}

interface CellSpan {
  start: number
  end: number
  xml: string
}

/** Locate `<row r="N">` in sheetData; returns open/close offsets or null. */
function findRow(sheetXml: string, rowNum: number): { start: number; openEnd: number; end: number; selfClosing: boolean } | null {
  const re = new RegExp(`<row\\b[^>]*\\br="${rowNum}"[^>]*?(/?)>`, "g")
  const m = re.exec(sheetXml)
  if (!m) return null
  const start = m.index
  const openEnd = start + m[0].length
  if (m[1] === "/") return { start, openEnd, end: openEnd, selfClosing: true }
  const close = sheetXml.indexOf("</row>", openEnd)
  if (close < 0) return null
  return { start, openEnd, end: close + "</row>".length, selfClosing: false }
}

function listCells(rowInner: string, offset: number): Array<CellSpan & { colNum: number }> {
  const out: Array<CellSpan & { colNum: number }> = []
  const re = /<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(rowInner)) !== null) {
    const ref = /\br="([A-Z]+)\d+"/.exec(m[1])?.[1]
    out.push({
      start: offset + m.index,
      end: offset + m.index + m[0].length,
      xml: m[0],
      colNum: ref ? columnLettersToNumber(ref) : 0,
    })
  }
  return out
}

function buildCellXml(ref: string, patch: OfficeExcelCellPatch, styleAttr: string): string {
  const formula = patch.formula?.trim().replace(/^=/, "")
  if (formula) {
    return `<c r="${ref}"${styleAttr}><f>${escapeXml(formula)}</f></c>`
  }
  const value = patch.value
  if (value === null || value === undefined || value === "") {
    return styleAttr ? `<c r="${ref}"${styleAttr}/>` : ""
  }
  if (typeof value === "boolean") {
    return `<c r="${ref}"${styleAttr} t="b"><v>${value ? 1 : 0}</v></c>`
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<c r="${ref}"${styleAttr}><v>${value}</v></c>`
  }
  const text = String(value)
  const space = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : ""
  return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t${space}>${escapeXml(text)}</t></is></c>`
}

function applyPatchToSheet(
  sheetXml: string,
  patch: OfficeExcelCellPatch,
  pickStyle: (format: OfficeExcelPatchFormat) => number | undefined
): string {
  const parsed = parseCellRef(patch.ref)
  if (!parsed) throw new Error(`Invalid cell reference: ${patch.ref}`)
  const ref = `${parsed.col}${parsed.row}`

  let xml = sheetXml
  const sdOpen = /<sheetData\b[^>]*?(\/?)>/.exec(xml)
  if (!sdOpen) throw new Error("Worksheet has no sheetData")
  if (sdOpen[1] === "/") {
    xml = `${xml.slice(0, sdOpen.index)}<sheetData></sheetData>${xml.slice(sdOpen.index + sdOpen[0].length)}`
  }
  const sdOpenTag = /<sheetData\b[^>]*>/.exec(xml)!
  const sdStart = sdOpenTag.index + sdOpenTag[0].length
  const sdEnd = xml.indexOf("</sheetData>", sdStart)

  let row = findRow(xml, parsed.row)
  if (!row) {
    // Insert a new row in ascending order.
    const inner = xml.slice(sdStart, sdEnd)
    let insertAt = sdEnd
    for (const m of inner.matchAll(/<row\b[^>]*\br="(\d+)"/g)) {
      if (Number.parseInt(m[1], 10) > parsed.row) {
        insertAt = sdStart + (m.index ?? 0)
        break
      }
    }
    const rowXml = `<row r="${parsed.row}"></row>`
    xml = `${xml.slice(0, insertAt)}${rowXml}${xml.slice(insertAt)}`
    row = findRow(xml, parsed.row)
    if (!row) throw new Error("Failed to insert row")
  }
  if (row.selfClosing) {
    const openTag = xml.slice(row.start, row.openEnd).replace(/\/>$/, ">")
    xml = `${xml.slice(0, row.start)}${openTag}</row>${xml.slice(row.end)}`
    row = findRow(xml, parsed.row)
    if (!row) throw new Error("Failed to expand row")
  }

  const closeIdx = row.end - "</row>".length
  const cells = listCells(xml.slice(row.openEnd, closeIdx), row.openEnd)
  const existing = cells.find((c) => c.colNum === parsed.colNum)

  let styleAttr = ""
  const existingStyle = existing ? /\bs="(\d+)"/.exec(existing.xml.slice(0, existing.xml.indexOf(">")))?.[1] : undefined
  if (existingStyle !== undefined) {
    styleAttr = ` s="${existingStyle}"`
  } else if (patch.format && patch.format !== "text") {
    const idx = pickStyle(patch.format)
    if (idx !== undefined && idx > 0) styleAttr = ` s="${idx}"`
  }

  const newCell = buildCellXml(ref, patch, styleAttr)
  if (existing) {
    return `${xml.slice(0, existing.start)}${newCell}${xml.slice(existing.end)}`
  }
  if (!newCell) return xml
  const after = cells.find((c) => c.colNum > parsed.colNum)
  const insertAt = after ? after.start : closeIdx
  return `${xml.slice(0, insertAt)}${newCell}${xml.slice(insertAt)}`
}

/** Grow `<dimension ref>` so it still covers every patched cell. */
function updateDimension(sheetXml: string, refs: string[]): string {
  const m = /<dimension\b[^>]*\bref="([^"]+)"[^>]*\/>/.exec(sheetXml)
  if (!m) return sheetXml
  const [a, b] = m[1].split(":")
  const first = parseCellRef(a)
  const last = parseCellRef(b ?? a)
  if (!first || !last) return sheetXml
  let maxCol = last.colNum
  let maxRow = last.row
  for (const r of refs) {
    const p = parseCellRef(r)
    if (!p) continue
    maxCol = Math.max(maxCol, p.colNum)
    maxRow = Math.max(maxRow, p.row)
  }
  if (maxCol === last.colNum && maxRow === last.row) return sheetXml
  let col = ""
  let n = maxCol
  while (n > 0) {
    const rem = (n - 1) % 26
    col = String.fromCharCode(65 + rem) + col
    n = Math.floor((n - 1) / 26)
  }
  const nextRef = `${first.col}${first.row}:${col}${maxRow}`
  return sheetXml.replace(m[0], m[0].replace(m[1], nextRef))
}

/** Drop calcChain so Excel rebuilds it, and force full recalculation on load. */
function invalidateCalcChain(entries: Map<string, Buffer>): void {
  if (entries.has("xl/calcChain.xml")) {
    entries.delete("xl/calcChain.xml")
    const relsKey = "xl/_rels/workbook.xml.rels"
    const rels = entries.get(relsKey)?.toString("utf8")
    if (rels) {
      entries.set(
        relsKey,
        Buffer.from(rels.replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/g, ""), "utf8")
      )
    }
    const ct = entries.get("[Content_Types].xml")?.toString("utf8")
    if (ct) {
      entries.set(
        "[Content_Types].xml",
        Buffer.from(ct.replace(/<Override\b[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, ""), "utf8")
      )
    }
  }
  const wbKey = "xl/workbook.xml"
  const wb = entries.get(wbKey)?.toString("utf8")
  if (!wb) return
  let next: string
  if (/<calcPr\b/.test(wb)) {
    next = wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (_full, attrs: string, slash: string) => {
      const cleaned = attrs.replace(/\s+fullCalcOnLoad="[^"]*"/, "")
      return `<calcPr${cleaned} fullCalcOnLoad="1"${slash}>`
    })
  } else {
    next = wb.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>')
  }
  entries.set(wbKey, Buffer.from(next, "utf8"))
}

function addEmptySheet(entries: Map<string, Buffer>, name: string): string {
  const safeName = name.slice(0, 31)
  const wbXml = entries.get("xl/workbook.xml")?.toString("utf8") ?? ""
  const relsKey = "xl/_rels/workbook.xml.rels"
  const relsXml = entries.get(relsKey)?.toString("utf8") ?? ""
  const rels = parseOoxmlRelationships(relsXml)
  let relMax = 0
  for (const id of rels.keys()) {
    const n = Number.parseInt(/^rId(\d+)$/.exec(id)?.[1] ?? "0", 10)
    if (n > relMax) relMax = n
  }
  const rid = `rId${relMax + 1}`
  let sheetIdMax = 0
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\bsheetId="(\d+)"/g)) {
    sheetIdMax = Math.max(sheetIdMax, Number.parseInt(m[1], 10))
  }
  let fileNum = 1
  while (entries.has(`xl/worksheets/sheet${fileNum}.xml`)) fileNum += 1
  const partPath = `xl/worksheets/sheet${fileNum}.xml`

  entries.set(
    partPath,
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData/></worksheet>',
      "utf8"
    )
  )
  entries.set(
    relsKey,
    Buffer.from(
      appendRelationships(relsXml, [
        `<Relationship Id="${rid}" Type="${SHEET_REL_TYPE}" Target="worksheets/sheet${fileNum}.xml"/>`,
      ]),
      "utf8"
    )
  )
  const rAttrPrefix = /xmlns:r="/.test(wbXml) ? "" : ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  entries.set(
    "xl/workbook.xml",
    Buffer.from(
      wbXml.replace(
        /<\/sheets>/,
        `<sheet${rAttrPrefix} name="${escapeXml(safeName)}" sheetId="${sheetIdMax + 1}" r:id="${rid}"/></sheets>`
      ),
      "utf8"
    )
  )
  const ct = entries.get("[Content_Types].xml")?.toString("utf8") ?? ""
  entries.set(
    "[Content_Types].xml",
    Buffer.from(
      ct.replace(/<\/Types>/, `<Override PartName="/${partPath}" ContentType="${SHEET_CONTENT_TYPE}"/></Types>`),
      "utf8"
    )
  )
  return partPath
}

/**
 * Apply cell patches to an existing .xlsx without touching anything else.
 * Throws for missing files, legacy .xls, unknown sheets and bad refs.
 */
export function patchRealExcelWorkbook(workspaceDir: string, input: PatchExcelInput): PatchExcelResult {
  const resolved = expandPath(input.filePath, workspaceDir)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Excel file not found: ${resolved}`)
  }
  if (hasMtimeConflict(resolved, input.expectedMtimeMs)) {
    return { ok: false, conflict: true, filePath: resolved }
  }
  const buf = fs.readFileSync(resolved)
  assertOoxmlZip(buf, "Excel", path.basename(resolved))
  const entries = readZipEntries(buf)

  let sheetPaths = resolveSheetPaths(entries)
  for (const name of input.addSheets ?? []) {
    if (!sheetPaths.has(name.slice(0, 31))) {
      addEmptySheet(entries, name)
    }
  }
  sheetPaths = resolveSheetPaths(entries)

  const stylesXml = entries.get("xl/styles.xml")?.toString("utf8")
  const numFmts = readCellXfNumFmts(stylesXml)
  const styleCache = new Map<OfficeExcelPatchFormat, number | undefined>()
  const pickStyle = (format: OfficeExcelPatchFormat) => {
    if (!styleCache.has(format)) {
      styleCache.set(format, findStyleForFormat(numFmts, stylesXml, format))
    }
    return styleCache.get(format)
  }

  const bySheet = new Map<string, OfficeExcelCellPatch[]>()
  for (const p of input.patches) {
    const list = bySheet.get(p.sheet) ?? []
    list.push(p)
    bySheet.set(p.sheet, list)
  }

  let patched = 0
  for (const [sheetName, patches] of bySheet) {
    const partPath = sheetPaths.get(sheetName)
    if (!partPath) throw new Error(`Worksheet not found: ${sheetName}`)
    let xml = entries.get(partPath)?.toString("utf8")
    if (xml === undefined) throw new Error(`Worksheet part missing: ${partPath}`)
    for (const p of patches) {
      xml = applyPatchToSheet(xml, p, pickStyle)
      patched += 1
    }
    xml = updateDimension(xml, patches.map((p) => p.ref))
    entries.set(partPath, Buffer.from(xml, "utf8"))
  }

  // A value change can affect dependent formulas: drop calcChain and ask
  // Excel to recalculate everything when the file is next opened.
  if (patched > 0) {
    invalidateCalcChain(entries)
  }

  atomicWriteFile(resolved, writeZipEntryMap(entries))
  return { ok: true, filePath: resolved, patchedCells: patched }
}

/** Sheet spec shape accepted by `write_excel` / the Excel pane. */
export interface ExcelSheetSpecForDiff {
  name: string
  columns?: string[]
  headers: Record<string, string>
  rows: Array<{
    rowNumber?: number
    cells: Record<string, string | number>
    formulas?: Record<string, string>
    formats?: Record<string, "currency" | "percent" | "number" | "text">
  }>
}

/** What the file currently holds, as returned by readRealExcelWorkbook. */
export interface ExcelSheetSnapshot {
  name: string
  headers: Record<string, string>
  rows: Array<{
    rowNumber: number
    cells: Record<string, string | number>
    formulas?: Record<string, string>
    merged?: Record<string, string>
  }>
}

function normalizeFormula(f: string | undefined): string {
  return (f ?? "").trim().replace(/^=/, "").replace(/\s+/g, "").toUpperCase()
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  const na = typeof a === "string" ? a.trim() : a
  const nb = typeof b === "string" ? b.trim() : b
  if ((na === "" || na === undefined || na === null) && (nb === "" || nb === undefined || nb === null)) {
    return true
  }
  if (typeof na === "number" && typeof nb === "string" && nb !== "" && Number(nb) === na) return true
  if (typeof nb === "number" && typeof na === "string" && na !== "" && Number(na) === nb) return true
  return false
}

/**
 * Compute the minimal cell patches that turn `current` into `desired`.
 * Cells the caller did not mention are left alone; merged non-master cells
 * are never written. New sheets are reported in `addSheets`.
 */
export function diffSheetsToPatches(
  current: ExcelSheetSnapshot[],
  desired: ExcelSheetSpecForDiff[]
): { patches: OfficeExcelCellPatch[]; addSheets: string[] } {
  const patches: OfficeExcelCellPatch[] = []
  const addSheets: string[] = []
  const byName = new Map(current.map((s) => [s.name, s]))

  for (const spec of desired) {
    const name = spec.name.slice(0, 31) || "Sheet1"
    const cur = byName.get(name)
    if (!cur) addSheets.push(name)
    const cols = spec.columns && spec.columns.length > 0 ? spec.columns : Object.keys(spec.headers)
    const curRows = new Map((cur?.rows ?? []).map((r) => [r.rowNumber, r]))

    for (const col of cols) {
      const header = spec.headers[col]
      if (header === undefined) continue
      if (!sameValue(cur?.headers[col], header) && !(cur === undefined && header === col)) {
        patches.push({ sheet: name, ref: `${col}1`, value: header })
      }
    }

    spec.rows.forEach((row, idx) => {
      const rowNumber = row.rowNumber ?? idx + 2
      const curRow = curRows.get(rowNumber)
      for (const col of cols) {
        if (curRow?.merged?.[col]) continue
        const formula = row.formulas?.[col]
        const value = row.cells[col]
        const fmt = row.formats?.[col]
        if (formula && formula.trim()) {
          if (normalizeFormula(curRow?.formulas?.[col]) !== normalizeFormula(formula)) {
            patches.push({ sheet: name, ref: `${col}${rowNumber}`, formula, ...(fmt ? { format: fmt } : {}) })
          }
          continue
        }
        if (value === undefined) continue
        const hadFormula = Boolean(curRow?.formulas?.[col])
        let nextValue: string | number = value
        if (fmt === "percent" && typeof value === "string" && value.trim().endsWith("%")) {
          const parsed = Number.parseFloat(value.trim().slice(0, -1))
          if (Number.isFinite(parsed)) nextValue = parsed / 100
        }
        if (hadFormula || !sameValue(curRow?.cells[col], nextValue)) {
          patches.push({ sheet: name, ref: `${col}${rowNumber}`, value: nextValue, ...(fmt ? { format: fmt } : {}) })
        }
      }
    })
  }
  return { patches, addSheets }
}
