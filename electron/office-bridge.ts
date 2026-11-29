import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import ExcelJS from "exceljs"
import PptxGenJS from "pptxgenjs"

import { getRayuConfigDir } from "./auth-bridge.js"

export interface OfficeExcelRow {
  rowNumber: number
  cells: Record<string, string | number>
  formulas?: Record<string, string>
  formats?: Record<string, "currency" | "percent" | "number" | "text">
  isTotal?: boolean
}

export interface OfficeExcelSheet {
  id: string
  name: string
  columns: string[]
  headers: Record<string, string>
  rows: OfficeExcelRow[]
  truncated?: boolean
  totalRows?: number
  totalColumns?: number
}

export interface OfficeExcelWorkbookPayload {
  fileName: string
  filePath: string
  sheets: OfficeExcelSheet[]
}

export interface OfficePowerPointTable {
  headers: string[]
  rows: string[][]
}

export interface OfficePowerPointImage {
  dataUrl: string
  alt?: string
  widthPx?: number
  heightPx?: number
}

export interface OfficePowerPointSlideSpec {
  id?: string
  kicker?: string
  title: string
  subtitle?: string
  body: string
  bullets?: string[]
  metrics?: Array<{ label: string; value: string; note?: string }>
  tables?: OfficePowerPointTable[]
  images?: OfficePowerPointImage[]
  notes?: string
  layout?: "cover" | "scorecard" | "bullets"
}

export interface OfficePowerPointDeckPayload {
  fileName: string
  filePath: string
  title: string
  author?: string
  updatedAt?: string
  slideCount: number
  aspectRatio?: number
  slides: OfficePowerPointSlideSpec[]
}

export interface OfficeWordTextRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  code?: boolean
  href?: string
}

export type OfficeWordBlock =
  | {
      id: string
      type: "heading"
      level: 1 | 2 | 3
      text: string
      runs?: OfficeWordTextRun[]
    }
  | {
      id: string
      type: "paragraph"
      text: string
      runs?: OfficeWordTextRun[]
      align?: "left" | "center" | "right"
    }
  | {
      id: string
      type: "list"
      ordered?: boolean
      items: string[]
    }
  | {
      id: string
      type: "table"
      headers: string[]
      rows: string[][]
    }
  | {
      id: string
      type: "callout"
      title?: string
      text: string
    }
  | {
      id: string
      type: "image"
      dataUrl: string
      alt?: string
      widthPx?: number
      heightPx?: number
    }
  | {
      id: string
      type: "divider"
    }

export interface OfficeWordDocumentStats {
  words: number
  paragraphs: number
  headings: number
  tables: number
  pages: number
  images?: number
}

export interface OfficeWordDocumentPayload {
  fileName: string
  filePath: string
  title: string
  subtitle?: string
  author?: string
  updatedAt?: string
  blocks: OfficeWordBlock[]
  stats: OfficeWordDocumentStats
}

export interface OfficeWordBlockInput {
  id?: string
  type: "heading" | "paragraph" | "list" | "table" | "callout" | "image" | "divider"
  level?: 1 | 2 | 3
  text?: string
  runs?: OfficeWordTextRun[]
  align?: "left" | "center" | "right"
  ordered?: boolean
  items?: string[]
  headers?: string[]
  rows?: string[][]
  title?: string
  dataUrl?: string
  alt?: string
  widthPx?: number
  heightPx?: number
}

function expandPath(rawPath: string, workspaceDir: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed)
  }
  return path.resolve(workspaceDir, trimmed)
}

function colIndexToLetter(index: number): string {
  let n = index
  let result = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result || "A"
}

function detectCellFormat(
  numFmt?: string
): "currency" | "percent" | "number" | "text" | undefined {
  if (!numFmt) return undefined
  if (numFmt.includes("$") || numFmt.includes("€") || numFmt.includes("£")) {
    return "currency"
  }
  if (numFmt.includes("%")) {
    return "percent"
  }
  if (numFmt.includes("0") || numFmt.includes("#")) {
    return "number"
  }
  return undefined
}

function extractPrimitiveCellValue(raw: ExcelJS.CellValue): {
  value: string | number
  formula?: string
} {
  if (raw === null || raw === undefined) {
    return { value: "" }
  }
  if (typeof raw === "number" || typeof raw === "string") {
    return { value: raw }
  }
  if (typeof raw === "boolean") {
    return { value: raw ? "TRUE" : "FALSE" }
  }
  if (raw instanceof Date) {
    return { value: raw.toISOString().slice(0, 10) }
  }
  if (typeof raw === "object") {
    if ("error" in raw && raw.error !== undefined) {
      return { value: String(raw.error) }
    }
    if ("formula" in raw && typeof raw.formula === "string") {
      const formulaStr = raw.formula.startsWith("=")
        ? raw.formula
        : `=${raw.formula}`
      const result = "result" in raw ? raw.result : undefined
      let resolved: string | number = ""
      if (typeof result === "number" || typeof result === "string") {
        resolved = result
      } else if (typeof result === "boolean") {
        resolved = result ? "TRUE" : "FALSE"
      } else if (
        result &&
        typeof result === "object" &&
        "error" in result &&
        (result as { error?: unknown }).error !== undefined
      ) {
        resolved = String((result as { error?: unknown }).error)
      }
      return {
        value: resolved,
        formula: formulaStr,
      }
    }
    if ("richText" in raw && Array.isArray(raw.richText)) {
      return { value: raw.richText.map((r) => r.text).join("") }
    }
    if ("text" in raw && typeof raw.text === "string") {
      return { value: raw.text }
    }
    if ("hyperlink" in raw && typeof raw.hyperlink === "string") {
      return { value: raw.hyperlink }
    }
    return { value: "" }
  }
  return { value: String(raw) }
}

function parseDelimitedRows(content: string, delimiter: "," | "\t"): string[][] {
  const cleaned = content.replace(/^\uFEFF/, "")
  const rows: string[][] = []
  let currentRow: string[] = []
  let field = ""
  let inQuotes = false

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
      continue
    }
    if (ch === delimiter) {
      currentRow.push(field)
      field = ""
      continue
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleaned[i + 1] === "\n") {
        i += 1
      }
      currentRow.push(field)
      field = ""
      if (currentRow.some((cell) => cell.trim() !== "")) {
        rows.push(currentRow)
      }
      currentRow = []
      continue
    }
    field += ch
  }

  currentRow.push(field)
  if (currentRow.some((cell) => cell.trim() !== "")) {
    rows.push(currentRow)
  }

  return rows
}

function coerceDelimitedCell(raw: string): {
  value: string | number
  format?: "currency" | "percent" | "number" | "text"
} {
  const trimmed = raw.trim()
  if (!trimmed) return { value: "" }
  if (/^[$€£]-?[\d,]+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number.parseFloat(trimmed.replace(/[$€£,]/g, ""))
    if (Number.isFinite(num)) return { value: num, format: "currency" }
  }
  if (/^-?[\d,]+(?:\.\d+)?%$/.test(trimmed)) {
    const num = Number.parseFloat(trimmed.replace(/[%,]/g, ""))
    if (Number.isFinite(num)) return { value: num / 100, format: "percent" }
  }
  if (/^-?\d[\d,]*(?:\.\d+)?$/.test(trimmed) && !/^0\d+$/.test(trimmed)) {
    const num = Number.parseFloat(trimmed.replace(/,/g, ""))
    if (Number.isFinite(num)) return { value: num, format: "number" }
  }
  return { value: trimmed }
}

function escapeDelimitedField(
  val: string | number | undefined,
  delimiter: "," | "\t"
): string {
  const str = val === undefined || val === null ? "" : String(val)
  if (
    str.includes(delimiter) ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r")
  ) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function readDelimitedWorkbook(
  resolved: string,
  delimiter: "," | "\t"
): OfficeExcelWorkbookPayload {
  const rawText = fs.readFileSync(resolved, "utf8")
  const parsedRows = parseDelimitedRows(rawText, delimiter)
  const rawRowCount = parsedRows.length
  const rawColCount = parsedRows.reduce((max, row) => Math.max(max, row.length), 0)
  const colCount = Math.max(1, Math.min(52, rawColCount || 1))
  const columns: string[] = []
  for (let c = 1; c <= colCount; c += 1) {
    columns.push(colIndexToLetter(c))
  }

  const headers: Record<string, string> = {}
  const headerSource = parsedRows[0] ?? []
  for (let c = 0; c < colCount; c += 1) {
    const colLetter = columns[c]
    headers[colLetter] = (headerSource[c] ?? "").trim() || colLetter
  }

  const maxRow = Math.min(500, rawRowCount)
  const truncated = rawRowCount > 500 || rawColCount > 52
  const rows: OfficeExcelRow[] = []

  for (let r = 1; r < maxRow; r += 1) {
    const sourceRow = parsedRows[r] ?? []
    const cells: Record<string, string | number> = {}
    const formats: Record<string, "currency" | "percent" | "number" | "text"> = {}
    let hasAnyContent = false

    for (let c = 0; c < colCount; c += 1) {
      const colLetter = columns[c]
      const { value, format } = coerceDelimitedCell(sourceRow[c] ?? "")
      if (value !== "") hasAnyContent = true
      cells[colLetter] = value
      if (format) formats[colLetter] = format
    }

    if (!hasAnyContent) continue
    const firstLabel = String(cells.A ?? "").toLowerCase()
    const isTotal =
      firstLabel.startsWith("total") || firstLabel.startsWith("summary")

    rows.push({
      rowNumber: r + 1,
      cells,
      ...(Object.keys(formats).length > 0 ? { formats } : {}),
      ...(isTotal ? { isTotal: true } : {}),
    })
  }

  const baseTitle = path.basename(resolved, path.extname(resolved)).slice(0, 31) || "Sheet1"

  return {
    fileName: path.basename(resolved),
    filePath: resolved,
    sheets: [
      {
        id: `sheet_1_${baseTitle.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
        name: baseTitle,
        columns,
        headers,
        rows,
        ...(truncated
          ? {
              truncated: true,
              totalRows: rawRowCount,
              totalColumns: rawColCount,
            }
          : {}),
      },
    ],
  }
}

export async function readRealExcelWorkbook(
  workspaceDir: string,
  targetPath: string
): Promise<OfficeExcelWorkbookPayload> {
  const resolved = expandPath(targetPath, workspaceDir)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Excel file not found: ${resolved}`)
  }

  const ext = path.extname(resolved).toLowerCase()
  if (ext === ".csv" || ext === ".tsv") {
    return readDelimitedWorkbook(resolved, ext === ".tsv" ? "\t" : ",")
  }

  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(resolved)

  const sheets: OfficeExcelSheet[] = []

  workbook.eachSheet((ws, idx) => {
    const rawColCount = ws.columnCount || 0
    const rawRowCount = ws.rowCount || 0
    const colCount = Math.max(1, Math.min(52, rawColCount || 6))
    const columns: string[] = []
    for (let c = 1; c <= colCount; c += 1) {
      columns.push(colIndexToLetter(c))
    }

    const headers: Record<string, string> = {}
    const rows: OfficeExcelRow[] = []
    const maxRow = Math.min(500, rawRowCount || 1)
    const truncated = rawRowCount > 500 || rawColCount > 52

    for (let r = 1; r <= maxRow; r += 1) {
      const excelRow = ws.getRow(r)
      if (r === 1) {
        for (let c = 1; c <= colCount; c += 1) {
          const colLetter = columns[c - 1]
          const { value } = extractPrimitiveCellValue(excelRow.getCell(c).value)
          headers[colLetter] = String(value || colLetter)
        }
        continue
      }

      const cells: Record<string, string | number> = {}
      const formulas: Record<string, string> = {}
      const formats: Record<string, "currency" | "percent" | "number" | "text"> =
        {}
      let hasAnyContent = false

      for (let c = 1; c <= colCount; c += 1) {
        const colLetter = columns[c - 1]
        const cell = excelRow.getCell(c)
        const { value, formula } = extractPrimitiveCellValue(cell.value)
        if (value !== "" || formula) {
          hasAnyContent = true
        }
        cells[colLetter] = value
        if (formula) {
          formulas[colLetter] = formula
        }
        const fmt = detectCellFormat(cell.numFmt)
        if (fmt) {
          formats[colLetter] = fmt
        }
      }

      if (!hasAnyContent) continue
      const firstLabel = String(cells.A ?? "").toLowerCase()
      const isTotal =
        firstLabel.startsWith("total") ||
        firstLabel.startsWith("summary")

      rows.push({
        rowNumber: r,
        cells,
        ...(Object.keys(formulas).length > 0 ? { formulas } : {}),
        ...(Object.keys(formats).length > 0 ? { formats } : {}),
        ...(isTotal ? { isTotal: true } : {}),
      })
    }

    sheets.push({
      id: `sheet_${idx}_${ws.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
      name: ws.name,
      columns,
      headers,
      rows,
      ...(truncated
        ? {
            truncated: true,
            totalRows: rawRowCount,
            totalColumns: rawColCount,
          }
        : {}),
    })
  })

  return {
    fileName: path.basename(resolved),
    filePath: resolved,
    sheets,
  }
}

export async function writeRealExcelWorkbook(
  workspaceDir: string,
  input: {
    filePath: string
    sheets: Array<{
      name: string
      columns?: string[]
      headers: Record<string, string>
      rows: Array<{
        rowNumber?: number
        cells: Record<string, string | number>
        formulas?: Record<string, string>
        formats?: Record<string, "currency" | "percent" | "number" | "text">
        isTotal?: boolean
      }>
    }>
  }
): Promise<{
  ok: boolean
  filePath: string
  sheetCount: number
  rowCount: number
  workbook: OfficeExcelWorkbookPayload
}> {
  const resolved = expandPath(input.filePath, workspaceDir)
  const lowerResolved = resolved.toLowerCase()
  if (lowerResolved.endsWith(".csv") || lowerResolved.endsWith(".tsv")) {
    const delimiter: "," | "\t" = lowerResolved.endsWith(".tsv") ? "\t" : ","
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const primarySheet = input.sheets[0]
    const cols =
      primarySheet.columns && primarySheet.columns.length > 0
        ? primarySheet.columns
        : Object.keys(primarySheet.headers)
    const lines: string[] = [
      cols
        .map((col) =>
          escapeDelimitedField(primarySheet.headers[col] ?? col, delimiter)
        )
        .join(delimiter),
    ]
    for (const rowSpec of primarySheet.rows) {
      lines.push(
        cols
          .map((col) => escapeDelimitedField(rowSpec.cells[col], delimiter))
          .join(delimiter)
      )
    }
    const tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, `${lines.join("\n")}\n`, "utf8")
    fs.renameSync(tmpPath, resolved)
    const hydrated = await readRealExcelWorkbook(workspaceDir, resolved)
    return {
      ok: true,
      filePath: resolved,
      sheetCount: hydrated.sheets.length,
      rowCount: primarySheet.rows.length,
      workbook: hydrated,
    }
  }

  const finalPath = lowerResolved.endsWith(".xlsx")
    ? resolved
    : `${resolved}.xlsx`
  fs.mkdirSync(path.dirname(finalPath), { recursive: true })

  const workbook = new ExcelJS.Workbook()
  const existsOnDisk = fs.existsSync(finalPath)
  if (existsOnDisk) {
    await workbook.xlsx.readFile(finalPath)
  } else {
    workbook.creator = "RayuCode Desktop"
    workbook.created = new Date()
  }

  let totalRows = 0

  for (const sheetSpec of input.sheets) {
    const safeName = sheetSpec.name.slice(0, 31) || "Sheet1"
    const existingWs = workbook.getWorksheet(safeName)
    const ws =
      existingWs ??
      workbook.addWorksheet(safeName, {
        views: [{ state: "frozen", ySplit: 1 }],
      })

    const cols =
      sheetSpec.columns && sheetSpec.columns.length > 0
        ? sheetSpec.columns
        : Object.keys(sheetSpec.headers)

    // Styled Header Row (Row 1) — preserve custom fills/fonts when patching existing workbook
    const headerRow = ws.getRow(1)
    cols.forEach((colLetter, idx) => {
      const cell = headerRow.getCell(idx + 1)
      cell.value = sheetSpec.headers[colLetter] ?? colLetter
      if (!existingWs) {
        cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 }
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF1F2937" },
        }
        cell.alignment = { vertical: "middle", horizontal: "left" }
      }
    })
    if (!existingWs) {
      headerRow.height = 24
    }

    // Data & Formula Rows
    sheetSpec.rows.forEach((rowSpec, rIdx) => {
      const rowNum = rowSpec.rowNumber ?? rIdx + 2
      const excelRow = ws.getRow(rowNum)
      totalRows += 1

      cols.forEach((colLetter, cIdx) => {
        const cell = excelRow.getCell(cIdx + 1)
        const formulaRaw = rowSpec.formulas?.[colLetter]
        const rawVal = rowSpec.cells[colLetter]

        if (formulaRaw && formulaRaw.trim()) {
          const cleanFormula = formulaRaw.trim().replace(/^=/, "")
          cell.value = {
            formula: cleanFormula,
            result: typeof rawVal === "number" ? rawVal : undefined,
          }
        } else if (rawVal !== undefined) {
          cell.value = rawVal
        }

        const fmt = rowSpec.formats?.[colLetter]
        if (fmt === "currency") {
          cell.numFmt = "$#,##0.00"
        } else if (fmt === "percent") {
          cell.numFmt = "0.0%"
          if (!formulaRaw) {
            if (typeof rawVal === "string" && rawVal.trim().endsWith("%")) {
              const parsed = Number.parseFloat(rawVal.trim().slice(0, -1))
              if (Number.isFinite(parsed)) {
                cell.value = parsed / 100
              }
            } else if (typeof rawVal === "number" && Math.abs(rawVal) > 1) {
              cell.value = rawVal / 100
            }
          }
        } else if (fmt === "number") {
          cell.numFmt = "#,##0.##"
        }

        if (rowSpec.isTotal && !existingWs) {
          cell.font = { bold: true, size: 11 }
          cell.border = {
            top: { style: "thin", color: { argb: "FF94A3B8" } },
            bottom: { style: "double", color: { argb: "FF475569" } },
          }
        }
      })
    })

    // Auto-size columns comfortably only on new sheets or narrower columns
    cols.forEach((colLetter, idx) => {
      let maxLen = String(sheetSpec.headers[colLetter] ?? colLetter).length
      for (const rowSpec of sheetSpec.rows) {
        const v = String(rowSpec.cells[colLetter] ?? "")
        if (v.length > maxLen) maxLen = v.length
      }
      const targetWidth = Math.min(44, Math.max(12, maxLen + 4))
      const col = ws.getColumn(idx + 1)
      if (!existingWs || !col.width || col.width < targetWidth) {
        col.width = targetWidth
      }
    })
  }

  await workbook.xlsx.writeFile(finalPath)
  const hydrated = await readRealExcelWorkbook(workspaceDir, finalPath)

  return {
    ok: true,
    filePath: finalPath,
    sheetCount: input.sheets.length,
    rowCount: totalRows,
    workbook: hydrated,
  }
}

export async function createRealPowerPointDeck(
  workspaceDir: string,
  input: {
    filePath?: string
    fileName?: string
    title: string
    slides: OfficePowerPointSlideSpec[]
  }
): Promise<{
  ok: boolean
  filePath: string
  slideCount: number
  title: string
  slides: OfficePowerPointSlideSpec[]
}> {
  let finalPath: string
  if (input.filePath?.trim()) {
    const resolved = expandPath(input.filePath, workspaceDir)
    finalPath = resolved.toLowerCase().endsWith(".pptx")
      ? resolved
      : `${resolved}.pptx`
  } else {
    const outDir = path.join(getRayuConfigDir(), "presentations")
    const safeName =
      (input.fileName ?? input.title)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || "rayucode-deck"
    finalPath = path.join(outDir, `${safeName}.pptx`)
  }
  fs.mkdirSync(path.dirname(finalPath), { recursive: true })

  type PptxInstance = InstanceType<typeof PptxGenJS.default>
  type PptxConstructor = new () => PptxInstance
  const mod = PptxGenJS as unknown as
    | { default?: PptxConstructor }
    | PptxConstructor
  const PptxCtor: PptxConstructor =
    typeof mod === "function" ? mod : (mod.default as PptxConstructor)
  const pptx = new PptxCtor()
  pptx.layout = "LAYOUT_WIDE" // 13.33 x 7.5 in (16:9)
  pptx.title = input.title
  pptx.author = "RayuCode Desktop"

  for (let i = 0; i < input.slides.length; i += 1) {
    const spec = input.slides[i]
    const slide = pptx.addSlide()
    slide.background = { color: "FFFFFF" }

    // Top subtle kicker
    slide.addText(spec.kicker ?? `Slide ${i + 1}`, {
      x: 0.75,
      y: 0.48,
      w: 11.8,
      h: 0.35,
      fontSize: 11,
      color: "64748B",
      fontFace: "Arial",
    })

    // Title
    const isCover = spec.layout === "cover" || i === 0
    slide.addText(spec.title, {
      x: 0.75,
      y: isCover ? 1.15 : 0.9,
      w: 11.8,
      h: isCover ? 1.45 : 0.85,
      fontSize: isCover ? 34 : 26,
      bold: true,
      color: "1E3A8A",
      fontFace: "Arial",
      valign: "top",
    })

    // Divider hairline
    slide.addShape(pptx.ShapeType.line, {
      x: 0.75,
      y: isCover ? 2.75 : 1.85,
      w: 11.8,
      h: 0,
      line: { color: "CBD5E1", width: 1 },
    })

    let cursorY = isCover ? 3.05 : 2.1

    if (spec.subtitle) {
      slide.addText(spec.subtitle, {
        x: 0.75,
        y: cursorY,
        w: 11.8,
        h: 0.4,
        fontSize: 14,
        bold: true,
        color: "2563EB",
        fontFace: "Arial",
      })
      cursorY += 0.48
    }

    if (spec.body?.trim()) {
      slide.addText(spec.body.trim(), {
        x: 0.75,
        y: cursorY,
        w: 11.2,
        h: spec.metrics?.length ? 1.1 : 1.7,
        fontSize: 14,
        color: "334155",
        fontFace: "Arial",
        valign: "top",
      })
      cursorY += spec.metrics?.length ? 1.25 : 1.85
    }

    // Optional KPI metric cards
    if (spec.metrics && spec.metrics.length > 0) {
      const count = Math.min(3, spec.metrics.length)
      const gap = 0.3
      const cardW = (11.8 - gap * (count - 1)) / count
      for (let m = 0; m < count; m += 1) {
        const metric = spec.metrics[m]
        const cardX = 0.75 + m * (cardW + gap)
        slide.addShape(pptx.ShapeType.roundRect, {
          x: cardX,
          y: cursorY,
          w: cardW,
          h: 1.75,
          fill: { color: "F8FAFC" },
          line: { color: "E2E8F0", width: 1 },
          rectRadius: 0.12,
        })
        slide.addText(metric.label, {
          x: cardX + 0.22,
          y: cursorY + 0.2,
          w: cardW - 0.44,
          h: 0.32,
          fontSize: 11,
          color: "64748B",
          fontFace: "Arial",
        })
        slide.addText(metric.value, {
          x: cardX + 0.22,
          y: cursorY + 0.56,
          w: cardW - 0.44,
          h: 0.55,
          fontSize: 22,
          bold: true,
          color: "0F172A",
          fontFace: "Arial",
        })
        if (metric.note) {
          slide.addText(metric.note, {
            x: cardX + 0.22,
            y: cursorY + 1.18,
            w: cardW - 0.44,
            h: 0.4,
            fontSize: 10.5,
            color: "475569",
            fontFace: "Arial",
          })
        }
      }
      cursorY += 2.0
    }

    // Optional bullet list
    if (spec.bullets && spec.bullets.length > 0) {
      slide.addText(
        spec.bullets.map((text) => ({
          text,
          options: { bullet: true, breakLine: true, paraSpaceAfter: 8 },
        })),
        {
          x: 0.85,
          y: Math.min(cursorY, 4.6),
          w: 11.4,
          h: 2.2,
          fontSize: 14,
          color: "1E293B",
          fontFace: "Arial",
          valign: "top",
        }
      )
      cursorY = Math.min(cursorY + 1.8, 5.2)
    }

    // Optional tables
    if (spec.tables && spec.tables.length > 0) {
      const firstTable = spec.tables[0]
      const tableRows: Array<Array<{ text: string; options?: Record<string, unknown> }>> = []
      if (firstTable.headers.length > 0) {
        tableRows.push(
          firstTable.headers.map((h) => ({
            text: h,
            options: { bold: true, fill: { color: "1F2937" }, color: "FFFFFF" },
          }))
        )
      }
      for (const row of firstTable.rows) {
        tableRows.push(row.map((cell) => ({ text: cell })))
      }
      if (tableRows.length > 0) {
        slide.addTable(tableRows, {
          x: 0.75,
          y: Math.min(cursorY, 4.4),
          w: 11.8,
          fontSize: 11,
          color: "1E293B",
          border: { pt: 0.5, color: "CBD5E1" },
          fontFace: "Arial",
        })
        cursorY = Math.min(cursorY + 1.8, 5.4)
      }
    }

    // Optional embedded images
    if (spec.images && spec.images.length > 0) {
      const imgCount = Math.min(2, spec.images.length)
      const imgW = imgCount === 1 ? 5.2 : 4.2
      for (let imgIdx = 0; imgIdx < imgCount; imgIdx += 1) {
        const img = spec.images[imgIdx]
        if (!img.dataUrl?.startsWith("data:image/")) continue
        try {
          slide.addImage({
            data: img.dataUrl,
            x: 0.75 + imgIdx * (imgW + 0.4),
            y: Math.min(cursorY, 4.2),
            w: imgW,
            h: 2.3,
            altText: img.alt,
          })
        } catch {
          // skip unsupported image formats safely
        }
      }
    }

    // Footer slide number
    slide.addText(`${input.title} · ${i + 1} / ${input.slides.length}`, {
      x: 0.75,
      y: 6.95,
      w: 11.8,
      h: 0.3,
      fontSize: 9.5,
      color: "94A3B8",
      align: "right",
      fontFace: "Arial",
    })

    if (spec.notes?.trim()) {
      slide.addNotes(spec.notes.trim())
    }
  }

  await pptx.writeFile({ fileName: finalPath })

  return {
    ok: true,
    filePath: finalPath,
    slideCount: input.slides.length,
    title: input.title,
    slides: input.slides,
  }
}

export function formatExcelSummaryForAi(wb: OfficeExcelWorkbookPayload): string {
  const parts: string[] = [`Workbook: ${wb.fileName} (${wb.filePath})`]
  for (const sheet of wb.sheets) {
    parts.push(`\n## Sheet: ${sheet.name}`)
    const headerLine = sheet.columns
      .map((c) => `${c}: ${sheet.headers[c] ?? c}`)
      .join(" | ")
    parts.push(`Headers: ${headerLine}`)
    for (const row of sheet.rows.slice(0, 60)) {
      const vals = sheet.columns
        .map((c) => {
          const formula = row.formulas?.[c]
          const val = row.cells[c]
          return formula ? `${c}${row.rowNumber}=${val} (${formula})` : `${c}${row.rowNumber}=${val ?? ""}`
        })
        .join(" | ")
      parts.push(`Row ${row.rowNumber}: ${vals}`)
    }
  }
  return parts.join("\n").slice(0, 12_000)
}

// ---------------------------------------------------------------------------
// Pure-Node PKZIP + OOXML Word (.docx) Reader & Writer (Zero External Deps)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  if (buffer.length < 22) {
    throw new Error("Invalid .docx archive: file is too small")
  }

  // Locate End of Central Directory (0x06054b50) scanning backwards
  const minOffset = Math.max(0, buffer.length - 65557)
  let eocdOffset = -1
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid .docx archive: missing ZIP central directory")
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16)
  let offset = cdOffset

  for (let idx = 0; idx < entryCount; idx += 1) {
    if (offset + 46 > buffer.length) break
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break

    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localHeaderOffset = buffer.readUInt32LE(offset + 42)

    const rawName = buffer.toString("utf8", offset + 46, offset + 46 + nameLen)
    const name = rawName.replace(/\\/g, "/")
    offset += 46 + nameLen + extraLen + commentLen

    if (name.endsWith("/")) continue
    if (
      localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      continue
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > buffer.length) continue

    const rawSlice = buffer.subarray(dataStart, dataEnd)
    if (method === 0) {
      entries.set(name, Buffer.from(rawSlice))
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(rawSlice))
    }
  }

  return entries
}

function writeZipEntries(
  entries: Array<{ name: string; data: Buffer }>
): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8")
    const compressed = zlib.deflateRawSync(entry.data, { level: 6 })
    const checksum = crc32(entry.data)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4) // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8) // Deflate compression
    localHeader.writeUInt16LE(0, 10) // Mod time
    localHeader.writeUInt16LE(0, 12) // Mod date
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(entry.data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // Extra length

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central directory signature
    centralHeader.writeUInt16LE(20, 4) // Version made by
    centralHeader.writeUInt16LE(20, 6) // Version needed
    centralHeader.writeUInt16LE(0x0800, 8) // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10) // Deflate
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(entry.data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(localOffset, 42)

    centralParts.push(centralHeader, nameBuf)
    localOffset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDirBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirBuf.length, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDirBuf, eocd])
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      switch (entity) {
        case "amp":
          return "&"
        case "lt":
          return "<"
        case "gt":
          return ">"
        case "quot":
          return '"'
        case "apos":
          return "'"
        default:
          if (entity.startsWith("#x") || entity.startsWith("#X")) {
            const code = Number.parseInt(entity.slice(2), 16)
            return Number.isFinite(code) ? String.fromCodePoint(code) : full
          }
          if (entity.startsWith("#")) {
            const code = Number.parseInt(entity.slice(1), 10)
            return Number.isFinite(code) ? String.fromCodePoint(code) : full
          }
          return full
      }
    }
  )
}

function parseNumberingOrderedMap(numberingXml?: string): Map<string, boolean> {
  const orderedByNumId = new Map<string, boolean>()
  if (!numberingXml) return orderedByNumId

  const abstractOrdered = new Map<string, boolean>()
  const absRegex =
    /<w:abstractNum\b[^>]*w:abstractNumId="([^"]+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g
  for (const match of numberingXml.matchAll(absRegex)) {
    const absId = match[1]
    const inner = match[2]
    const fmtMatch = /<w:numFmt\b[^>]*w:val="([^"]+)"/.exec(inner)
    const fmt = (fmtMatch?.[1] ?? "").toLowerCase()
    const isOrdered =
      fmt !== "" && fmt !== "bullet" && fmt !== "none"
    abstractOrdered.set(absId, isOrdered)
  }

  const numRegex =
    /<w:num\b[^>]*w:numId="([^"]+)"[^>]*>([\s\S]*?)<\/w:num>/g
  for (const match of numberingXml.matchAll(numRegex)) {
    const numId = match[1]
    const inner = match[2]
    const absRef = /<w:abstractNumId\b[^>]*w:val="([^"]+)"/.exec(inner)?.[1]
    if (absRef && abstractOrdered.has(absRef)) {
      orderedByNumId.set(numId, Boolean(abstractOrdered.get(absRef)))
    }
  }

  return orderedByNumId
}

function extractTagBlocks(
  xml: string,
  tagNames: string[]
): Array<{ tag: string; xml: string }> {
  const results: Array<{ tag: string; xml: string }> = []
  let cursor = 0
  const tagSet = new Set(tagNames)

  while (cursor < xml.length) {
    const nextLt = xml.indexOf("<", cursor)
    if (nextLt < 0) break
    if (xml[nextLt + 1] === "/" || xml[nextLt + 1] === "!" || xml[nextLt + 1] === "?") {
      const closeGt = xml.indexOf(">", nextLt)
      cursor = closeGt < 0 ? xml.length : closeGt + 1
      continue
    }

    const nameMatch = /^<([a-zA-Z0-9:_-]+)/.exec(xml.slice(nextLt))
    if (!nameMatch) {
      cursor = nextLt + 1
      continue
    }
    const tag = nameMatch[1]
    const openEnd = xml.indexOf(">", nextLt)
    if (openEnd < 0) break

    const selfClosing = xml[openEnd - 1] === "/"
    if (!tagSet.has(tag)) {
      cursor = openEnd + 1
      continue
    }
    if (selfClosing) {
      results.push({ tag, xml: xml.slice(nextLt, openEnd + 1) })
      cursor = openEnd + 1
      continue
    }

    // Track nesting depth for matching tag (handles nested tables/paragraphs cleanly)
    let depth = 1
    const scan = openEnd + 1
    const tokenRe = new RegExp(`<(/?)(${tag})(?:\\s[^>]*|/)?>`, "g")
    tokenRe.lastIndex = scan
    let endIdx = -1
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(xml)) !== null) {
      const full = m[0]
      const isClose = m[1] === "/"
      const isSelf = !isClose && full.endsWith("/>")
      if (isSelf) continue
      if (isClose) {
        depth -= 1
        if (depth === 0) {
          endIdx = m.index + full.length
          break
        }
      } else {
        depth += 1
      }
    }
    if (endIdx < 0) {
      cursor = openEnd + 1
      continue
    }
    results.push({ tag, xml: xml.slice(nextLt, endIdx) })
    cursor = endIdx
  }

  return results
}

function isRunFlagEnabled(rPrXml: string, tag: string): boolean {
  const match = new RegExp(`<w:${tag}(?:\\s+([^/>]*))?/?\\s*>`).exec(rPrXml)
  if (!match) return false
  const attrs = match[1] ?? ""
  if (/w:val="(?:0|false|none)"/i.test(attrs)) return false
  return true
}

interface OoxmlRelationship {
  id: string
  type: string
  target: string
  targetMode?: string
}

function parseOoxmlRelationships(
  relsXml?: string
): Map<string, OoxmlRelationship> {
  const map = new Map<string, OoxmlRelationship>()
  if (!relsXml) return map
  const relRegex = /<Relationship\b([^>]*?)\/?>/g
  for (const match of relsXml.matchAll(relRegex)) {
    const attrs = match[1] ?? ""
    const id = /\bId="([^"]+)"/.exec(attrs)?.[1]
    const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1]
    if (!id || !target) continue
    const type = /\bType="([^"]+)"/.exec(attrs)?.[1] ?? ""
    const targetMode = /\bTargetMode="([^"]+)"/.exec(attrs)?.[1]
    map.set(id, {
      id,
      type,
      target: decodeXmlEntities(target),
      ...(targetMode ? { targetMode } : {}),
    })
  }
  return map
}

function resolveOoxmlZipTarget(baseDir: string, target: string): string {
  const normalizedTarget = target.replace(/\\/g, "/")
  if (normalizedTarget.startsWith("/")) {
    return normalizedTarget.replace(/^\/+/, "")
  }
  const combined = baseDir
    ? path.posix.normalize(path.posix.join(baseDir, normalizedTarget))
    : path.posix.normalize(normalizedTarget)
  return combined.replace(/^\/+/, "")
}

const MAX_EMBEDDED_IMAGE_BYTES = 3 * 1024 * 1024

function bufferToImageDataUrl(buf: Buffer, entryName: string): string | null {
  if (!buf || buf.length === 0 || buf.length > MAX_EMBEDDED_IMAGE_BYTES) {
    return null
  }
  const ext = path.posix.extname(entryName).toLowerCase()
  const mimeMap: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
  }
  const mime = mimeMap[ext]
  if (!mime) return null
  return `data:${mime};base64,${buf.toString("base64")}`
}

function extractSingleRunFromXml(
  rXml: string,
  href?: string
): OfficeWordTextRun | null {
  const rPrMatch = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(rXml)
  const rPr = rPrMatch?.[1] ?? ""
  const bold = isRunFlagEnabled(rPr, "b")
  const italic = isRunFlagEnabled(rPr, "i")
  const underline = isRunFlagEnabled(rPr, "u")
  const fontMatch = /<w:rFonts\b[^>]*w:(?:ascii|hAnsi)="([^"]+)"/i.exec(rPr)
  const fontName = (fontMatch?.[1] ?? "").toLowerCase()
  const code =
    fontName.includes("mono") ||
    fontName.includes("consolas") ||
    fontName.includes("courier") ||
    fontName.includes("menlo") ||
    /<w:rStyle\b[^>]*w:val="[^"]*code[^"]*"/i.test(rPr)

  let text = ""
  const partRegex =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g
  for (const part of rXml.matchAll(partRegex)) {
    if (part[0].startsWith("<w:tab")) {
      text += "\t"
    } else if (part[0].startsWith("<w:br")) {
      text += "\n"
    } else {
      text += decodeXmlEntities(part[1] ?? "")
    }
  }
  if (!text) return null

  return {
    text,
    ...(bold ? { bold: true } : {}),
    ...(italic ? { italic: true } : {}),
    ...(underline ? { underline: true } : {}),
    ...(code ? { code: true } : {}),
    ...(href ? { href } : {}),
  }
}

function appendMergedRun(
  runs: OfficeWordTextRun[],
  run: OfficeWordTextRun
): void {
  const prev = runs[runs.length - 1]
  if (
    prev &&
    Boolean(prev.bold) === Boolean(run.bold) &&
    Boolean(prev.italic) === Boolean(run.italic) &&
    Boolean(prev.underline) === Boolean(run.underline) &&
    Boolean(prev.code) === Boolean(run.code) &&
    (prev.href ?? "") === (run.href ?? "")
  ) {
    prev.text += run.text
  } else {
    runs.push(run)
  }
}

function extractParagraphRuns(
  pXml: string,
  relsMap?: Map<string, OoxmlRelationship>
): OfficeWordTextRun[] {
  const runs: OfficeWordTextRun[] = []
  const innerMatch = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/.exec(pXml)
  const innerXml = innerMatch?.[1] ?? pXml
  const childBlocks = extractTagBlocks(innerXml, ["w:r", "w:hyperlink"])

  for (const child of childBlocks) {
    if (child.tag === "w:hyperlink") {
      const rId = /\br:id="([^"]+)"/.exec(child.xml)?.[1]
      const rel = rId ? relsMap?.get(rId) : undefined
      const rawHref = rel?.target?.trim()
      const safeHref =
        rawHref && /^(https?:\/\/|mailto:)/i.test(rawHref) ? rawHref : undefined
      const innerRuns = extractTagBlocks(child.xml, ["w:r"])
      for (const innerRun of innerRuns) {
        const parsed = extractSingleRunFromXml(innerRun.xml, safeHref)
        if (parsed) appendMergedRun(runs, parsed)
      }
      continue
    }

    const parsed = extractSingleRunFromXml(child.xml)
    if (parsed) appendMergedRun(runs, parsed)
  }

  return runs
}

function extractParagraphEmbeddedImages(
  pXml: string,
  relsMap: Map<string, OoxmlRelationship>,
  entries: Map<string, Buffer>
): Array<{ dataUrl: string; alt?: string; widthPx?: number; heightPx?: number }> {
  const images: Array<{
    dataUrl: string
    alt?: string
    widthPx?: number
    heightPx?: number
  }> = []
  const drawingBlocks = extractTagBlocks(pXml, ["w:drawing", "w:pict"])
  for (const drawing of drawingBlocks) {
    const rId =
      /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(drawing.xml)?.[1] ??
      /<v:imagedata\b[^>]*\br:id="([^"]+)"/.exec(drawing.xml)?.[1]
    if (!rId) continue
    const rel = relsMap.get(rId)
    if (!rel) continue
    const zipEntryPath = resolveOoxmlZipTarget("word", rel.target)
    const imgBuf = entries.get(zipEntryPath)
    if (!imgBuf) continue
    const dataUrl = bufferToImageDataUrl(imgBuf, zipEntryPath)
    if (!dataUrl) continue

    const docPrMatch = /<wp:docPr\b([^>]*?)\/?>/.exec(drawing.xml)
    const docPrAttrs = docPrMatch?.[1] ?? ""
    const descr = /\bdescr="([^"]*)"/.exec(docPrAttrs)?.[1]
    const name = /\bname="([^"]*)"/.exec(docPrAttrs)?.[1]
    const alt = decodeXmlEntities((descr || name || "").trim()) || undefined

    const extentMatch = /<wp:extent\b([^>]*?)\/?>/.exec(drawing.xml)
    const extentAttrs = extentMatch?.[1] ?? ""
    const cx = Number.parseInt(/\bcx="(\d+)"/.exec(extentAttrs)?.[1] ?? "", 10)
    const cy = Number.parseInt(/\bcy="(\d+)"/.exec(extentAttrs)?.[1] ?? "", 10)
    const widthPx =
      Number.isFinite(cx) && cx > 0 ? Math.round(cx / 9525) : undefined
    const heightPx =
      Number.isFinite(cy) && cy > 0 ? Math.round(cy / 9525) : undefined

    images.push({
      dataUrl,
      ...(alt ? { alt } : {}),
      ...(widthPx ? { widthPx } : {}),
      ...(heightPx ? { heightPx } : {}),
    })
  }
  return images
}

function parseInlineMarkdownRuns(rawText: string): OfficeWordTextRun[] {
  const runs: OfficeWordTextRun[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g
  let lastIndex = 0

  for (const match of rawText.matchAll(pattern)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) {
      runs.push({ text: rawText.slice(lastIndex, idx) })
    }
    const token = match[0]
    if (token.startsWith("**") && token.endsWith("**")) {
      runs.push({ text: token.slice(2, -2), bold: true })
    } else if (token.startsWith("`") && token.endsWith("`")) {
      runs.push({ text: token.slice(1, -1), code: true })
    } else if (token.startsWith("*") && token.endsWith("*")) {
      runs.push({ text: token.slice(1, -1), italic: true })
    }
    lastIndex = idx + token.length
  }

  if (lastIndex < rawText.length) {
    runs.push({ text: rawText.slice(lastIndex) })
  }
  return runs.length > 0 ? runs : [{ text: rawText }]
}

function computeWordStats(
  title: string,
  subtitle: string | undefined,
  blocks: OfficeWordBlock[]
): OfficeWordDocumentStats {
  let words = 0
  let paragraphs = 0
  let headings = 0
  let tables = 0
  let images = 0

  const countWords = (text?: string) => {
    if (!text) return
    const trimmed = text.trim()
    if (!trimmed) return
    words += trimmed.split(/\s+/).length
  }

  countWords(title)
  countWords(subtitle)

  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        headings += 1
        countWords(block.text)
        break
      case "paragraph":
        paragraphs += 1
        countWords(block.text)
        break
      case "list":
        paragraphs += block.items.length
        for (const item of block.items) countWords(item)
        break
      case "table":
        tables += 1
        for (const h of block.headers) countWords(h)
        for (const row of block.rows) {
          for (const cell of row) countWords(cell)
        }
        break
      case "callout":
        paragraphs += 1
        countWords(block.title)
        countWords(block.text)
        break
      case "image":
        images += 1
        break
      case "divider":
        break
    }
  }

  return {
    words,
    paragraphs,
    headings,
    tables,
    pages: Math.max(1, Math.ceil(words / 350)),
    ...(images > 0 ? { images } : {}),
  }
}

export async function readRealWordDocument(
  workspaceDir: string,
  targetPath: string
): Promise<OfficeWordDocumentPayload> {
  const resolved = expandPath(targetPath, workspaceDir)
  if (!fs.existsSync(resolved)) {
    throw new Error(`Word document not found: ${resolved}`)
  }

  const fileBuf = fs.readFileSync(resolved)
  const entries = readZipEntries(fileBuf)
  const documentBuf = entries.get("word/document.xml")
  if (!documentBuf) {
    throw new Error(
      `Invalid Word document (${path.basename(resolved)}): missing word/document.xml`
    )
  }

  const documentXml = documentBuf.toString("utf8")
  const numberingXml = entries.get("word/numbering.xml")?.toString("utf8")
  const docRelsXml = entries.get("word/_rels/document.xml.rels")?.toString("utf8")
  const coreXml = entries.get("docProps/core.xml")?.toString("utf8")
  const docRelsMap = parseOoxmlRelationships(docRelsXml)

  const coreTitle = coreXml
    ? decodeXmlEntities(
        /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/.exec(coreXml)?.[1]?.trim() ?? ""
      )
    : ""
  const author = coreXml
    ? decodeXmlEntities(
        /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/.exec(coreXml)?.[1]?.trim() ??
          ""
      )
    : undefined
  const updatedAt = coreXml
    ? decodeXmlEntities(
        /<dcterms:modified[^>]*>([\s\S]*?)<\/dcterms:modified>/.exec(coreXml)?.[1]?.trim() ??
          ""
      )
    : undefined

  const orderedByNumId = parseNumberingOrderedMap(numberingXml)

  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(documentXml)
  const bodyXml = bodyMatch?.[1] ?? documentXml
  const topElements = extractTagBlocks(bodyXml, ["w:p", "w:tbl"])

  let title = coreTitle
  let subtitle: string | undefined
  const blocks: OfficeWordBlock[] = []
  let blockSeq = 0
  const nextId = () => `wb_${++blockSeq}`

  for (const el of topElements) {
    if (el.tag === "w:tbl") {
      const trBlocks = extractTagBlocks(el.xml, ["w:tr"])
      const matrix: string[][] = []
      for (const tr of trBlocks) {
        const tcBlocks = extractTagBlocks(tr.xml, ["w:tc"])
        const rowCells: string[] = []
        for (const tc of tcBlocks) {
          const pBlocks = extractTagBlocks(tc.xml, ["w:p"])
          const cellText = pBlocks
            .map((p) =>
              extractParagraphRuns(p.xml)
                .map((r) => r.text)
                .join("")
            )
            .filter((t) => t.length > 0)
            .join(" ")
            .trim()
          rowCells.push(cellText)
        }
        if (rowCells.length > 0) {
          matrix.push(rowCells)
        }
      }
      if (matrix.length > 0) {
        const headers = matrix[0]
        const rows = matrix.slice(1)
        blocks.push({
          id: nextId(),
          type: "table",
          headers,
          rows,
        })
      }
      continue
    }

    // Paragraph (<w:p>)
    const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(el.xml)
    const pPr = pPrMatch?.[1] ?? ""
    const styleVal =
      /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(pPr)?.[1] ?? ""
    const styleLower = styleVal.toLowerCase()
    const alignVal = /<w:jc\b[^>]*w:val="([^"]+)"/.exec(pPr)?.[1]?.toLowerCase()
    const align: "left" | "center" | "right" | undefined =
      alignVal === "center" || alignVal === "right" ? alignVal : undefined

    const runs = extractParagraphRuns(el.xml, docRelsMap)
    const text = runs.map((r) => r.text).join("").trim()
    const embeddedImages = extractParagraphEmbeddedImages(
      el.xml,
      docRelsMap,
      entries
    )
    for (const img of embeddedImages) {
      blocks.push({
        id: nextId(),
        type: "image",
        dataUrl: img.dataUrl,
        ...(img.alt ? { alt: img.alt } : {}),
        ...(img.widthPx ? { widthPx: img.widthPx } : {}),
        ...(img.heightPx ? { heightPx: img.heightPx } : {}),
      })
    }

    // Horizontal divider paragraph
    if (!text && /<w:pBdr\b[^>]*>[\s\S]*?<w:bottom\b/.test(pPr)) {
      blocks.push({ id: nextId(), type: "divider" })
      continue
    }
    if (!text) continue

    // Title / Subtitle styles (deduplicate against core.xml title)
    if (styleLower === "title") {
      if (!title || text.toLowerCase() === title.toLowerCase()) {
        title = text
        continue
      }
    }
    if (styleLower === "subtitle") {
      if (!subtitle || text.toLowerCase() === subtitle.toLowerCase()) {
        subtitle = text
        continue
      }
    }

    // Callout / Quote style or shaded left-bordered box
    const isCallout =
      styleLower === "callout" ||
      styleLower === "quote" ||
      styleLower === "intensequote" ||
      (/<w:pBdr\b[^>]*>[\s\S]*?<w:left\b/.test(pPr) &&
        /<w:shd\b/.test(pPr))
    if (isCallout) {
      const nlIdx = text.indexOf("\n")
      if (nlIdx > 0 && nlIdx < 80) {
        blocks.push({
          id: nextId(),
          type: "callout",
          title: text.slice(0, nlIdx).trim(),
          text: text.slice(nlIdx + 1).trim(),
        })
      } else {
        blocks.push({
          id: nextId(),
          type: "callout",
          text,
        })
      }
      continue
    }

    // Heading styles (Heading1 / Heading 1 / 1 / Heading2 / Heading3)
    const headingMatch = /^(?:heading\s*)?([1-6])$/i.exec(styleVal.trim())
    if (headingMatch) {
      const rawLevel = Number.parseInt(headingMatch[1], 10)
      const level: 1 | 2 | 3 = rawLevel <= 1 ? 1 : rawLevel === 2 ? 2 : 3
      blocks.push({
        id: nextId(),
        type: "heading",
        level,
        text,
        ...(runs.some((r) => r.bold || r.italic || r.underline || r.code || r.href)
          ? { runs }
          : {}),
      })
      continue
    }

    // List item (<w:numPr> or List style)
    const numIdMatch = /<w:numId\b[^>]*w:val="([^"]+)"/.exec(pPr)
    const isList =
      Boolean(numIdMatch && numIdMatch[1] !== "0") ||
      styleLower.startsWith("list")
    if (isList) {
      const numId = numIdMatch?.[1]
      const ordered = numId
        ? orderedByNumId.get(numId) ?? styleLower.includes("number")
        : styleLower.includes("number")
      const prevBlock = blocks[blocks.length - 1]
      if (
        prevBlock &&
        prevBlock.type === "list" &&
        Boolean(prevBlock.ordered) === Boolean(ordered)
      ) {
        prevBlock.items.push(text)
      } else {
        blocks.push({
          id: nextId(),
          type: "list",
          ordered: Boolean(ordered),
          items: [text],
        })
      }
      continue
    }

    // Standard paragraph
    blocks.push({
      id: nextId(),
      type: "paragraph",
      text,
      ...(runs.some((r) => r.bold || r.italic || r.underline || r.code || r.href)
        ? { runs }
        : {}),
      ...(align ? { align } : {}),
    })
  }

  const fallbackTitle = path
    .basename(resolved, path.extname(resolved))
    .replace(/[-_]+/g, " ")
    .trim()
  const finalTitle = title || fallbackTitle || "Untitled Document"
  const stats = computeWordStats(finalTitle, subtitle, blocks)

  return {
    fileName: path.basename(resolved),
    filePath: resolved,
    title: finalTitle,
    ...(subtitle ? { subtitle } : {}),
    ...(author ? { author } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    blocks,
    stats,
  }
}

function renderRunsToWordXml(
  runs: OfficeWordTextRun[],
  registerHyperlink?: (href: string) => string
): string {
  return runs
    .map((run) => {
      const rPrParts: string[] = []
      if (run.bold) rPrParts.push("<w:b/>")
      if (run.italic) rPrParts.push("<w:i/>")
      if (run.underline || run.href) rPrParts.push('<w:u w:val="single"/>')
      if (run.href) rPrParts.push('<w:color w:val="1D4ED8"/>')
      if (run.code) {
        rPrParts.push(
          '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>'
        )
      }
      const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join("")}</w:rPr>` : ""
      const lines = run.text.split("\n")
      const content = lines
        .map((seg, idx) => {
          const textXml = `<w:t xml:space="preserve">${escapeXml(seg)}</w:t>`
          return idx === 0 ? textXml : `<w:br/>${textXml}`
        })
        .join("")
      const runXml = `<w:r>${rPr}${content}</w:r>`
      if (
        run.href &&
        registerHyperlink &&
        /^(https?:\/\/|mailto:)/i.test(run.href.trim())
      ) {
        const relId = registerHyperlink(run.href.trim())
        return `<w:hyperlink r:id="${relId}">${runXml}</w:hyperlink>`
      }
      return runXml
    })
    .join("")
}

function parseDataUrlImageBuffer(dataUrl: string): {
  ext: string
  mime: string
  data: Buffer
} | null {
  const match = /^data:(image\/(png|jpeg|jpg|gif|webp|bmp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim()
  )
  if (!match) return null
  const rawMime = match[1].toLowerCase()
  const rawSub = match[2].toLowerCase()
  const ext = rawSub === "jpeg" ? "jpg" : rawSub
  const data = Buffer.from(match[3].replace(/\s+/g, ""), "base64")
  if (data.length === 0 || data.length > MAX_EMBEDDED_IMAGE_BYTES) return null
  return { ext, mime: rawMime, data }
}

export async function writeRealWordDocument(
  workspaceDir: string,
  input: {
    filePath?: string
    fileName?: string
    title: string
    subtitle?: string
    author?: string
    blocks: OfficeWordBlockInput[]
  }
): Promise<{
  ok: boolean
  filePath: string
  blockCount: number
  wordCount: number
  document: OfficeWordDocumentPayload
}> {
  let finalPath: string
  if (input.filePath?.trim()) {
    const resolved = expandPath(input.filePath, workspaceDir)
    finalPath = resolved.toLowerCase().endsWith(".docx")
      ? resolved
      : `${resolved}.docx`
  } else {
    const outDir = path.join(getRayuConfigDir(), "documents")
    const safeName =
      (input.fileName ?? input.title)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || "rayucode-document"
    finalPath = path.join(outDir, `${safeName}.docx`)
  }
  fs.mkdirSync(path.dirname(finalPath), { recursive: true })

  const nowIso = new Date().toISOString()
  const author = input.author?.trim() || "RayuCode Desktop"
  const bodyChunks: string[] = []
  const extraDocRels: string[] = []
  const mediaEntries: Array<{ name: string; data: Buffer }> = []
  const extraImageContentTypes = new Map<string, string>()
  let nextRelNum = 3
  let nextImageSeq = 1
  const registerHyperlink = (href: string): string => {
    const id = `rId${nextRelNum++}`
    extraDocRels.push(
      `  <Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(href)}" TargetMode="External"/>`
    )
    return id
  }

  // Document Title & Subtitle
  if (input.title?.trim()) {
    bodyChunks.push(
      `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(input.title.trim())}</w:t></w:r></w:p>`
    )
  }
  if (input.subtitle?.trim()) {
    bodyChunks.push(
      `<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(input.subtitle.trim())}</w:t></w:r></w:p>`
    )
  }

  for (const block of input.blocks) {
    if (block.type === "heading") {
      const level = block.level === 2 ? 2 : block.level === 3 ? 3 : 1
      const runs =
        block.runs && block.runs.length > 0
          ? block.runs
          : parseInlineMarkdownRuns(block.text ?? "")
      bodyChunks.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr>${renderRunsToWordXml(runs, registerHyperlink)}</w:p>`
      )
      continue
    }

    if (block.type === "paragraph") {
      const runs =
        block.runs && block.runs.length > 0
          ? block.runs
          : parseInlineMarkdownRuns(block.text ?? "")
      const jcXml =
        block.align && block.align !== "left"
          ? `<w:jc w:val="${block.align}"/>`
          : ""
      const pPr = jcXml
        ? `<w:pPr><w:pStyle w:val="Normal"/>${jcXml}</w:pPr>`
        : `<w:pPr><w:pStyle w:val="Normal"/></w:pPr>`
      bodyChunks.push(
        `<w:p>${pPr}${renderRunsToWordXml(runs, registerHyperlink)}</w:p>`
      )
      continue
    }

    if (block.type === "image" && block.dataUrl) {
      const decodedImg = parseDataUrlImageBuffer(block.dataUrl)
      if (decodedImg) {
        const imgIndex = nextImageSeq++
        const relId = `rId${nextRelNum++}`
        const fileName = `image${imgIndex}.${decodedImg.ext}`
        mediaEntries.push({ name: `word/media/${fileName}`, data: decodedImg.data })
        extraImageContentTypes.set(decodedImg.ext, decodedImg.mime)
        extraDocRels.push(
          `  <Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${fileName}"/>`
        )
        const cx = Math.round((block.widthPx ?? 480) * 9525)
        const cy = Math.round((block.heightPx ?? 270) * 9525)
        const altAttr = escapeXml(block.alt?.trim() || `Image ${imgIndex}`)
        bodyChunks.push(
          `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${imgIndex}" name="${altAttr}" descr="${altAttr}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${imgIndex}" name="${altAttr}" descr="${altAttr}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
        )
      }
      continue
    }

    if (block.type === "list") {
      const numId = block.ordered ? "2" : "1"
      const items = Array.isArray(block.items) ? block.items : []
      for (const item of items) {
        const trimmed = String(item ?? "").trim()
        if (!trimmed) continue
        const runs = parseInlineMarkdownRuns(trimmed)
        bodyChunks.push(
          `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${renderRunsToWordXml(runs)}</w:p>`
        )
      }
      continue
    }

    if (block.type === "callout") {
      const calloutRuns: OfficeWordTextRun[] = []
      if (block.title?.trim()) {
        calloutRuns.push({ text: `${block.title.trim()}\n`, bold: true })
      }
      calloutRuns.push(...parseInlineMarkdownRuns(block.text ?? ""))
      bodyChunks.push(
        `<w:p><w:pPr><w:pStyle w:val="Callout"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="2B579A"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/><w:ind w:left="240" w:right="160"/><w:spacing w:before="140" w:after="140" w:line="276" w:lineRule="auto"/></w:pPr>${renderRunsToWordXml(calloutRuns)}</w:p>`
      )
      continue
    }

    if (block.type === "divider") {
      bodyChunks.push(
        `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="120" w:after="120"/></w:pPr></w:p>`
      )
      continue
    }

    if (block.type === "table") {
      const headers = Array.isArray(block.headers) ? block.headers : []
      const rows = Array.isArray(block.rows) ? block.rows : []
      const colCount = Math.max(
        headers.length,
        ...rows.map((r) => (Array.isArray(r) ? r.length : 0)),
        1
      )
      const colWidth = Math.floor(9360 / colCount)
      const tblGrid = Array.from({ length: colCount })
        .map(() => `<w:gridCol w:w="${colWidth}"/>`)
        .join("")

      const renderCell = (text: string, isHeader: boolean, shaded: boolean) => {
        const fill = isHeader ? "1F2937" : shaded ? "F8FAFC" : "FFFFFF"
        const runProps = isHeader
          ? '<w:rPr><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="20"/></w:rPr>'
          : '<w:rPr><w:color w:val="1E293B"/><w:sz w:val="20"/></w:rPr>'
        return `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/><w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:left w:w="130" w:type="dxa"/><w:right w:w="130" w:type="dxa"/></w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r>${runProps}<w:t xml:space="preserve">${escapeXml(String(text ?? ""))}</w:t></w:r></w:p></w:tc>`
      }

      const rowXmlParts: string[] = []
      if (headers.length > 0) {
        const hdrCells = Array.from({ length: colCount })
          .map((_, cIdx) => renderCell(headers[cIdx] ?? "", true, false))
          .join("")
        rowXmlParts.push(`<w:tr><w:trPr><w:tblHeader/></w:trPr>${hdrCells}</w:tr>`)
      }
      rows.forEach((row, rIdx) => {
        const dataCells = Array.from({ length: colCount })
          .map((_, cIdx) =>
            renderCell(row?.[cIdx] ?? "", false, rIdx % 2 === 1)
          )
          .join("")
        rowXmlParts.push(`<w:tr>${dataCells}</w:tr>`)
      })

      bodyChunks.push(
        `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/></w:tblBorders></w:tblPr><w:tblGrid>${tblGrid}</w:tblGrid>${rowXmlParts.join("")}</w:tbl>`
      )
    }
  }

  const extraTypeLines = Array.from(extraImageContentTypes.entries())
    .map(
      ([ext, mime]) => `  <Default Extension="${ext}" ContentType="${mime}"/>`
    )
    .join("\n")

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>${extraTypeLines ? `\n${extraTypeLines}` : ""}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${extraDocRels.length > 0 ? `\n${extraDocRels.join("\n")}` : ""}
</Relationships>`

  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(input.title.trim())}</dc:title>
  <dc:creator>${escapeXml(author)}</dc:creator>
  <cp:lastModifiedBy>${escapeXml(author)}</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:color w:val="1E293B"/>
        <w:sz w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="140" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="0F172A"/><w:sz w:val="52"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle">
    <w:name w:val="Subtitle"/>
    <w:pPr><w:spacing w:before="0" w:after="240"/></w:pPr>
    <w:rPr><w:color w:val="475569"/><w:sz w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1E3A8A"/><w:sz w:val="34"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:keepNext/><w:spacing w:before="220" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="2B579A"/><w:sz w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:pPr><w:keepNext/><w:spacing w:before="180" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph">
    <w:name w:val="List Paragraph"/>
    <w:pPr><w:ind w:left="540" w:hanging="260"/><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Callout">
    <w:name w:val="Callout"/>
    <w:pPr><w:spacing w:before="140" w:after="140"/></w:pPr>
    <w:rPr><w:color w:val="1E293B"/><w:sz w:val="21"/></w:rPr>
  </w:style>
</w:styles>`

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="bullet"/>
      <w:lvlText w:val="•"/>
      <w:lvlJc w:val="left"/>
      <w:pPr><w:ind w:left="540" w:hanging="260"/></w:pPr>
    </w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="decimal"/>
      <w:lvlText w:val="%1."/>
      <w:lvlJc w:val="left"/>
      <w:pPr><w:ind w:left="540" w:hanging="260"/></w:pPr>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${bodyChunks.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`

  const zipBuf = writeZipEntries([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypesXml, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRelsXml, "utf8") },
    { name: "docProps/core.xml", data: Buffer.from(coreXml, "utf8") },
    {
      name: "word/_rels/document.xml.rels",
      data: Buffer.from(docRelsXml, "utf8"),
    },
    { name: "word/styles.xml", data: Buffer.from(stylesXml, "utf8") },
    { name: "word/numbering.xml", data: Buffer.from(numberingXml, "utf8") },
    { name: "word/document.xml", data: Buffer.from(documentXml, "utf8") },
    ...mediaEntries,
  ])

  const tmpPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, zipBuf)
  fs.renameSync(tmpPath, finalPath)

  const hydrated = await readRealWordDocument(workspaceDir, finalPath)
  return {
    ok: true,
    filePath: finalPath,
    blockCount: hydrated.blocks.length,
    wordCount: hydrated.stats.words,
    document: hydrated,
  }
}

export function formatWordSummaryForAi(doc: OfficeWordDocumentPayload): string {
  const parts: string[] = [
    `Document: ${doc.fileName} (${doc.filePath})`,
    `Title: ${doc.title}`,
  ]
  if (doc.subtitle) parts.push(`Subtitle: ${doc.subtitle}`)
  parts.push(
    `Stats: ${doc.stats.words} words, ${doc.stats.headings} headings, ${doc.stats.paragraphs} paragraphs, ${doc.stats.tables} tables (~${doc.stats.pages} pages)`
  )
  parts.push("")

  for (const block of doc.blocks) {
    if (block.type === "heading") {
      parts.push(`${"#".repeat(block.level)} ${block.text}`)
    } else if (block.type === "paragraph") {
      parts.push(block.text)
    } else if (block.type === "list") {
      block.items.forEach((item, idx) => {
        parts.push(block.ordered ? `${idx + 1}. ${item}` : `- ${item}`)
      })
    } else if (block.type === "callout") {
      parts.push(`> ${block.title ? `${block.title}: ` : ""}${block.text}`)
    } else if (block.type === "image") {
      parts.push(`[Image${block.alt ? `: ${block.alt}` : ""}]`)
    } else if (block.type === "divider") {
      parts.push("---")
    } else if (block.type === "table") {
      if (block.headers.length > 0) {
        parts.push(`| ${block.headers.join(" | ")} |`)
        parts.push(`| ${block.headers.map(() => "---").join(" | ")} |`)
      }
      for (const row of block.rows) {
        parts.push(`| ${row.join(" | ")} |`)
      }
    }
  }

  return parts.join("\n").slice(0, 14_000)
}

// ---------------------------------------------------------------------------
// Pure-Node OOXML PowerPoint (.pptx) Reader (Zero External Deps)
// ---------------------------------------------------------------------------

interface ParsedSlideParagraph {
  text: string
  isBullet: boolean
  maxFontPt: number
  isBold: boolean
}

interface ParsedSlideShape {
  placeholderType: string
  yEmu: number
  maxFontPt: number
  paragraphs: ParsedSlideParagraph[]
}

function extractDrawingParagraphs(xml: string): ParsedSlideParagraph[] {
  const result: ParsedSlideParagraph[] = []
  const pBlocks = extractTagBlocks(xml, ["a:p"])

  for (const { xml: pXml } of pBlocks) {
    const pPr = /<a:pPr\b([^>]*)>([\s\S]*?)<\/a:pPr>/.exec(pXml)
    const pPrSelf = /<a:pPr\b([^>]*?)\/>/.exec(pXml)
    const pPrAttrs = pPr?.[1] ?? pPrSelf?.[1] ?? ""
    const pPrBody = pPr?.[2] ?? ""

    const hasBuNone = /<a:buNone\b/.test(pPrBody)
    const hasExplicitBullet =
      !hasBuNone &&
      (/<a:buChar\b/.test(pPrBody) ||
        /<a:buAutoNum\b/.test(pPrBody) ||
        /<a:buBlip\b/.test(pPrBody))
    const lvlMatch = /\blvl="(\d+)"/.exec(pPrAttrs)
    const lvl = lvlMatch ? Number.parseInt(lvlMatch[1], 10) : 0

    let maxFontPt = 0
    let isBold = false
    for (const rPrMatch of pXml.matchAll(/<a:(?:rPr|defRPr)\b([^>]*?)(?:\/>|>)/g)) {
      const attrs = rPrMatch[1] ?? ""
      const szMatch = /\bsz="(\d+)"/.exec(attrs)
      if (szMatch) {
        const pt = Number.parseInt(szMatch[1], 10) / 100
        if (pt > maxFontPt) maxFontPt = pt
      }
      if (/\bb="(?:1|true)"/i.test(attrs)) {
        isBold = true
      }
    }

    let text = ""
    const partRe = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g
    for (const part of pXml.matchAll(partRe)) {
      if (part[0].startsWith("<a:br")) {
        text += "\n"
      } else {
        text += decodeXmlEntities(part[1] ?? "")
      }
    }
    const trimmed = text.trim()
    if (!trimmed) continue

    result.push({
      text: trimmed,
      isBullet: hasExplicitBullet || (!hasBuNone && lvl > 0),
      maxFontPt,
      isBold,
    })
  }

  return result
}

function collectSlideNodes(
  containerXml: string,
  out: { shapes: string[]; pics: string[]; tables: string[] }
): void {
  const blocks = extractTagBlocks(containerXml, [
    "p:sp",
    "p:pic",
    "p:graphicFrame",
    "p:grpSp",
  ])
  for (const block of blocks) {
    if (block.tag === "p:sp") {
      out.shapes.push(block.xml)
    } else if (block.tag === "p:pic") {
      out.pics.push(block.xml)
    } else if (block.tag === "p:graphicFrame") {
      const tblBlocks = extractTagBlocks(block.xml, ["a:tbl"])
      for (const tbl of tblBlocks) {
        out.tables.push(tbl.xml)
      }
    } else if (block.tag === "p:grpSp") {
      const inner = /<p:grpSp\b[^>]*>([\s\S]*)<\/p:grpSp>/.exec(block.xml)?.[1]
      if (inner) collectSlideNodes(inner, out)
    }
  }
}

function extractSlideNotesText(notesXml?: string): string | undefined {
  if (!notesXml) return undefined
  const spBlocks = extractTagBlocks(notesXml, ["p:sp"])
  const chunks: string[] = []
  for (const { xml: spXml } of spBlocks) {
    const phType = /<p:ph\b[^>]*\btype="([^"]+)"/.exec(spXml)?.[1]?.toLowerCase() ?? ""
    if (phType === "sldnum" || phType === "ftr" || phType === "dt" || phType === "hdr") {
      continue
    }
    const paras = extractDrawingParagraphs(spXml)
    for (const p of paras) {
      if (p.text) chunks.push(p.text)
    }
  }
  const joined = chunks.join("\n").trim()
  return joined || undefined
}

export async function readRealPowerPointDeck(
  workspaceDir: string,
  targetPath: string
): Promise<OfficePowerPointDeckPayload> {
  const resolved = expandPath(targetPath, workspaceDir)
  if (!fs.existsSync(resolved)) {
    throw new Error(`PowerPoint file not found: ${resolved}`)
  }

  const fileBuf = fs.readFileSync(resolved)
  const entries = readZipEntries(fileBuf)
  const presXml = entries.get("ppt/presentation.xml")?.toString("utf8")
  if (!presXml) {
    throw new Error(
      `Invalid PowerPoint file (${path.basename(resolved)}): missing ppt/presentation.xml`
    )
  }

  const presRelsXml = entries
    .get("ppt/_rels/presentation.xml.rels")
    ?.toString("utf8")
  const presRelsMap = parseOoxmlRelationships(presRelsXml)

  // Determine slide aspect ratio from <p:sldSz cx="..." cy="..."/>
  let aspectRatio = 16 / 9
  const sldSzMatch = /<p:sldSz\b([^>]*?)\/?>/.exec(presXml)
  if (sldSzMatch) {
    const cx = Number.parseInt(/\bcx="(\d+)"/.exec(sldSzMatch[1])?.[1] ?? "", 10)
    const cy = Number.parseInt(/\bcy="(\d+)"/.exec(sldSzMatch[1])?.[1] ?? "", 10)
    if (Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0) {
      aspectRatio = Math.round((cx / cy) * 1000) / 1000
    }
  }

  // Resolve ordered slide paths from <p:sldIdLst>
  const orderedSlidePaths: string[] = []
  const sldIdLstMatch = /<p:sldIdLst\b[^>]*>([\s\S]*?)<\/p:sldIdLst>/.exec(presXml)
  if (sldIdLstMatch) {
    for (const m of sldIdLstMatch[1].matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
      const rel = presRelsMap.get(m[1])
      if (!rel) continue
      const slideEntry = resolveOoxmlZipTarget("ppt", rel.target)
      if (entries.has(slideEntry)) {
        orderedSlidePaths.push(slideEntry)
      }
    }
  }

  // Fallback: numeric sort of ppt/slides/slideN.xml
  if (orderedSlidePaths.length === 0) {
    const discovered = Array.from(entries.keys())
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number.parseInt(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? "0", 10)
        const nb = Number.parseInt(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? "0", 10)
        return na - nb
      })
    orderedSlidePaths.push(...discovered)
  }

  const coreXml = entries.get("docProps/core.xml")?.toString("utf8")
  const coreTitle = coreXml
    ? decodeXmlEntities(
        /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/.exec(coreXml)?.[1]?.trim() ?? ""
      )
    : ""
  const author = coreXml
    ? decodeXmlEntities(
        /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/.exec(coreXml)?.[1]?.trim() ??
          ""
      )
    : undefined
  const updatedAt = coreXml
    ? decodeXmlEntities(
        /<dcterms:modified[^>]*>([\s\S]*?)<\/dcterms:modified>/.exec(coreXml)?.[1]?.trim() ??
          ""
      )
    : undefined

  const slides: OfficePowerPointSlideSpec[] = []

  orderedSlidePaths.forEach((slideEntryPath, slideIdx) => {
    const slideXml = entries.get(slideEntryPath)?.toString("utf8")
    if (!slideXml) return

    const slideDir = path.posix.dirname(slideEntryPath)
    const slideBase = path.posix.basename(slideEntryPath)
    const relsEntryPath = `${slideDir}/_rels/${slideBase}.rels`
    const slideRelsMap = parseOoxmlRelationships(
      entries.get(relsEntryPath)?.toString("utf8")
    )

    const spTreeMatch = /<p:spTree\b[^>]*>([\s\S]*)<\/p:spTree>/.exec(slideXml)
    const collected = { shapes: [] as string[], pics: [] as string[], tables: [] as string[] }
    collectSlideNodes(spTreeMatch?.[1] ?? slideXml, collected)

    const parsedShapes: ParsedSlideShape[] = []
    for (const spXml of collected.shapes) {
      const phType =
        /<p:ph\b[^>]*\btype="([^"]+)"/.exec(spXml)?.[1]?.toLowerCase() ?? ""
      if (phType === "sldnum" || phType === "ftr" || phType === "dt") {
        continue
      }
      const offYMatch = /<a:off\b[^>]*\by="(-?\d+)"/.exec(spXml)
      const yEmu = offYMatch ? Number.parseInt(offYMatch[1], 10) : 0
      const paragraphs = extractDrawingParagraphs(spXml)
      if (paragraphs.length === 0) continue

      const maxFontPt = paragraphs.reduce((max, p) => Math.max(max, p.maxFontPt), 0)
      // Skip generated footer lines positioned near the very bottom of a 7.5in slide
      const joined = paragraphs.map((p) => p.text).join(" ").trim()
      if (
        !phType &&
        yEmu > 6_000_000 &&
        maxFontPt > 0 &&
        maxFontPt <= 10.5 &&
        /\d+\s*\/\s*\d+$/.test(joined)
      ) {
        continue
      }

      parsedShapes.push({
        placeholderType: phType,
        yEmu,
        maxFontPt,
        paragraphs,
      })
    }

    // Sort non-placeholder shapes top-to-bottom for deterministic reading order
    parsedShapes.sort((a, b) => a.yEmu - b.yEmu)

    let kicker = ""
    let title = ""
    let subtitle = ""
    const bodyParts: string[] = []
    const bullets: string[] = []

    // Pass 1: assign explicit title / subtitle placeholders or largest headline
    let titleShapeIdx = parsedShapes.findIndex(
      (s) => s.placeholderType === "ctrtitle" || s.placeholderType === "title"
    )
    if (titleShapeIdx === -1 && parsedShapes.length > 0) {
      let bestIdx = -1
      let bestPt = 19.5
      parsedShapes.forEach((s, idx) => {
        if (s.maxFontPt > bestPt && s.paragraphs.length <= 2) {
          bestPt = s.maxFontPt
          bestIdx = idx
        }
      })
      titleShapeIdx = bestIdx >= 0 ? bestIdx : 0
    }

    if (titleShapeIdx >= 0) {
      title = parsedShapes[titleShapeIdx].paragraphs.map((p) => p.text).join(" ")
    }

    parsedShapes.forEach((shape, idx) => {
      if (idx === titleShapeIdx) return

      if (shape.placeholderType === "subtitle" && !subtitle) {
        subtitle = shape.paragraphs.map((p) => p.text).join(" ")
        return
      }

      // Small top kicker above title
      if (
        !kicker &&
        titleShapeIdx >= 0 &&
        idx < titleShapeIdx &&
        shape.paragraphs.length === 1 &&
        shape.paragraphs[0].text.length <= 90
      ) {
        kicker = shape.paragraphs[0].text
        return
      }

      // Short bold subhead right below title
      if (
        !subtitle &&
        shape.paragraphs.length === 1 &&
        shape.paragraphs[0].isBold &&
        !shape.paragraphs[0].isBullet &&
        shape.paragraphs[0].text.length <= 120 &&
        bodyParts.length === 0 &&
        bullets.length === 0
      ) {
        subtitle = shape.paragraphs[0].text
        return
      }

      for (const p of shape.paragraphs) {
        if (p.isBullet) {
          bullets.push(p.text)
        } else {
          bodyParts.push(p.text)
        }
      }
    })

    // Parse slide tables (<a:tbl>)
    const tables: OfficePowerPointTable[] = []
    for (const tblXml of collected.tables) {
      const trBlocks = extractTagBlocks(tblXml, ["a:tr"])
      const matrix: string[][] = []
      for (const tr of trBlocks) {
        const tcBlocks = extractTagBlocks(tr.xml, ["a:tc"])
        const rowCells: string[] = []
        for (const tc of tcBlocks) {
          const cellText = extractDrawingParagraphs(tc.xml)
            .map((p) => p.text)
            .join(" ")
            .trim()
          rowCells.push(cellText)
        }
        if (rowCells.length > 0) matrix.push(rowCells)
      }
      if (matrix.length > 0) {
        tables.push({
          headers: matrix[0],
          rows: matrix.slice(1),
        })
      }
    }

    // Parse embedded images (<p:pic>)
    const images: OfficePowerPointImage[] = []
    for (const picXml of collected.pics.slice(0, 6)) {
      const rId = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(picXml)?.[1]
      if (!rId) continue
      const rel = slideRelsMap.get(rId)
      if (!rel) continue
      const imgEntryPath = resolveOoxmlZipTarget(slideDir, rel.target)
      const imgBuf = entries.get(imgEntryPath)
      if (!imgBuf) continue
      const dataUrl = bufferToImageDataUrl(imgBuf, imgEntryPath)
      if (!dataUrl) continue

      const cNvPrAttrs = /<p:cNvPr\b([^>]*?)\/?>/.exec(picXml)?.[1] ?? ""
      const descr = /\bdescr="([^"]*)"/.exec(cNvPrAttrs)?.[1]
      const name = /\bname="([^"]*)"/.exec(cNvPrAttrs)?.[1]
      const alt = decodeXmlEntities((descr || name || "").trim()) || undefined

      const extAttrs = /<a:ext\b([^>]*?)\/?>/.exec(picXml)?.[1] ?? ""
      const cx = Number.parseInt(/\bcx="(\d+)"/.exec(extAttrs)?.[1] ?? "", 10)
      const cy = Number.parseInt(/\bcy="(\d+)"/.exec(extAttrs)?.[1] ?? "", 10)
      const widthPx =
        Number.isFinite(cx) && cx > 0 ? Math.round(cx / 9525) : undefined
      const heightPx =
        Number.isFinite(cy) && cy > 0 ? Math.round(cy / 9525) : undefined

      images.push({
        dataUrl,
        ...(alt ? { alt } : {}),
        ...(widthPx ? { widthPx } : {}),
        ...(heightPx ? { heightPx } : {}),
      })
    }

    // Parse speaker notes if linked
    let notes: string | undefined
    for (const rel of slideRelsMap.values()) {
      if (rel.type.toLowerCase().includes("notesslide")) {
        const notesPath = resolveOoxmlZipTarget(slideDir, rel.target)
        notes = extractSlideNotesText(entries.get(notesPath)?.toString("utf8"))
        break
      }
    }

    slides.push({
      id: `pptx_slide_${slideIdx + 1}`,
      kicker: kicker || `Slide ${slideIdx + 1}`,
      title: title || `Slide ${slideIdx + 1}`,
      ...(subtitle ? { subtitle } : {}),
      body: bodyParts.join("\n\n"),
      ...(bullets.length > 0 ? { bullets } : {}),
      ...(tables.length > 0 ? { tables } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(notes ? { notes } : {}),
      layout:
        slideIdx === 0 ? "cover" : bullets.length > 0 ? "bullets" : "scorecard",
    })
  })

  const fallbackTitle = path
    .basename(resolved, path.extname(resolved))
    .replace(/[-_]+/g, " ")
    .trim()

  return {
    fileName: path.basename(resolved),
    filePath: resolved,
    title: coreTitle || slides[0]?.title || fallbackTitle || "Untitled Presentation",
    ...(author ? { author } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    slideCount: slides.length,
    aspectRatio,
    slides,
  }
}
