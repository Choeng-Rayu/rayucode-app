import { queryOptions } from "@tanstack/react-query"

import { ipcClient, type PreviewsState } from "@/lib/ipc-client"

import {
  browserQuestionInputSchema,
  previewsViewModelSchema,
  updateExcelCellInputSchema,
} from "../schemas"
import type {
  BrowserBoundsSyncPayload,
  BrowserEndpointMetric,
  BrowserTokenBurnPoint,
  ExcelCellFormat,
  ExcelCellValue,
  ExcelRowData,
  ExcelSheetData,
  ExcelWorkbookState,
  PreviewsViewModel,
  UpdateExcelCellInput,
} from "../types"

interface ExtendedPreviewsBridge {
  setBrowserBounds?: (
    payload: BrowserBoundsSyncPayload
  ) => Promise<{ ok: boolean }>
}

const DEFAULT_BROWSER_URL = "http://localhost:3000/credits-dashboard"

const DEFAULT_TOKEN_BURN: BrowserTokenBurnPoint[] = [
  { label: "09:00", cachedK: 142, uncachedK: 18 },
  { label: "10:00", cachedK: 196, uncachedK: 22 },
  { label: "11:00", cachedK: 248, uncachedK: 19 },
  { label: "12:00", cachedK: 184, uncachedK: 14 },
  { label: "13:00", cachedK: 290, uncachedK: 21 },
  { label: "14:00", cachedK: 318, uncachedK: 16 },
]

const DEFAULT_ENDPOINTS: BrowserEndpointMetric[] = [
  {
    id: "ep_sessions",
    route: "POST /v1/sessions/lookup",
    model: "Claude Opus 5.5",
    p50Ms: 14,
    p99Ms: 38,
    status: "Live",
    credits: "0.42",
  },
  {
    id: "ep_swarm",
    route: "POST /v1/swarm/dispatch",
    model: "Claude Sonnet 5",
    p50Ms: 26,
    p99Ms: 64,
    status: "Autonomous",
    credits: "0.31",
  },
  {
    id: "ep_models",
    route: "GET /v1/models/discover",
    model: "DeepSeek V4 Flash",
    p50Ms: 9,
    p99Ms: 21,
    status: "Review",
    credits: "0.13",
  },
]

const DEFAULT_EXCEL_SHEETS: ExcelSheetData[] = [
  {
    id: "sheet_q4",
    name: "Q4 Token Model",
    columns: ["A", "B", "C", "D", "E"],
    rows: [
      {
        rowNumber: 1,
        isHeader: true,
        cells: {
          A: "Surface / Route",
          B: "Primary Model",
          C: "Tokens (K)",
          D: "KV Warm %",
          E: "Net Cost ($)",
        },
      },
      {
        rowNumber: 2,
        cells: {
          A: "Interactive Chat",
          B: "Claude Opus 5.5",
          C: 210,
          D: 94.5,
          E: 68.2,
        },
        formats: { C: "integer", D: "percent", E: "currency" },
      },
      {
        rowNumber: 3,
        cells: {
          A: "Code Edits & Diffs",
          B: "Claude Sonnet 5",
          C: 164,
          D: 93.0,
          E: 41.5,
        },
        formats: { C: "integer", D: "percent", E: "currency" },
      },
      {
        rowNumber: 4,
        cells: {
          A: "Fast Grep / Verify",
          B: "DeepSeek V4 Flash",
          C: 92,
          D: 96.2,
          E: 9.8,
        },
        formats: { C: "integer", D: "percent", E: "currency" },
      },
      {
        rowNumber: 5,
        cells: {
          A: "Swarm Workers (x4)",
          B: "GPT-6.1 Sol",
          C: 88,
          D: 91.3,
          E: 29.4,
        },
        formats: { C: "integer", D: "percent", E: "currency" },
      },
      {
        rowNumber: 6,
        cells: {
          A: "Overnight Soak Runs",
          B: "Claude Sonnet 5",
          C: 60,
          D: 91.0,
          E: 19.5,
        },
        formats: { C: "integer", D: "percent", E: "currency" },
      },
      {
        rowNumber: 7,
        isTotal: true,
        cells: {
          A: "Q4 Total / Avg",
          B: "5 active routes",
          C: 614,
          D: 93.2,
          E: 168.4,
        },
        formulas: {
          C: "=SUM(C2:C6)",
          D: "=AVERAGE(D2:D6)",
          E: "=SUM(E2:E6)",
        },
        formats: { C: "integer", D: "percent", E: "currency" },
      },
    ],
  },
  {
    id: "sheet_providers",
    name: "Provider Unit Costs",
    columns: ["A", "B", "C", "D", "E"],
    rows: [
      {
        rowNumber: 1,
        isHeader: true,
        cells: {
          A: "Provider / Model",
          B: "Route Tier",
          C: "Input / 1M ($)",
          D: "Cached / 1M ($)",
          E: "Output / 1M ($)",
        },
      },
      {
        rowNumber: 2,
        cells: {
          A: "Claude Opus 5.5",
          B: "Coordinator",
          C: 12.0,
          D: 1.2,
          E: 60.0,
        },
        formats: { C: "currency", D: "currency", E: "currency" },
      },
      {
        rowNumber: 3,
        cells: {
          A: "Claude Sonnet 5",
          B: "Primary Edit",
          C: 3.0,
          D: 0.3,
          E: 15.0,
        },
        formats: { C: "currency", D: "currency", E: "currency" },
      },
      {
        rowNumber: 4,
        cells: {
          A: "GPT-6.1 Sol",
          B: "Swarm Worker",
          C: 5.0,
          D: 0.5,
          E: 20.0,
        },
        formats: { C: "currency", D: "currency", E: "currency" },
      },
      {
        rowNumber: 5,
        cells: {
          A: "DeepSeek V4 Flash",
          B: "Fast Verify",
          C: 0.4,
          D: 0.08,
          E: 1.2,
        },
        formats: { C: "currency", D: "currency", E: "currency" },
      },
      {
        rowNumber: 6,
        isTotal: true,
        cells: {
          A: "Blended Avg Rate",
          B: "Rayu Gateway",
          C: 5.1,
          D: 0.52,
          E: 24.05,
        },
        formulas: {
          C: "=AVERAGE(C2:C5)",
          D: "=AVERAGE(D2:D5)",
          E: "=AVERAGE(E2:E5)",
        },
        formats: { C: "currency", D: "currency", E: "currency" },
      },
    ],
  },
  {
    id: "sheet_cache",
    name: "KV Cache Savings",
    columns: ["A", "B", "C", "D", "E"],
    rows: [
      {
        rowNumber: 1,
        isHeader: true,
        cells: {
          A: "TTL Policy",
          B: "Hit Rate %",
          C: "Saved Tok (K)",
          D: "Uncached ($)",
          E: "Net Savings ($)",
        },
      },
      {
        rowNumber: 2,
        cells: {
          A: "5-min hot prefix",
          B: 89.4,
          C: 1420,
          D: 210.0,
          E: 145.8,
        },
        formats: { B: "percent", C: "integer", D: "currency", E: "currency" },
      },
      {
        rowNumber: 3,
        cells: {
          A: "1-hour extended TTL",
          B: 95.2,
          C: 2665,
          D: 394.5,
          E: 300.3,
        },
        formats: { B: "percent", C: "integer", D: "currency", E: "currency" },
      },
      {
        rowNumber: 4,
        cells: {
          A: "Swarm shared prefix",
          B: 94.0,
          C: 1890,
          D: 280.0,
          E: 218.4,
        },
        formats: { B: "percent", C: "integer", D: "currency", E: "currency" },
      },
      {
        rowNumber: 5,
        isTotal: true,
        cells: {
          A: "Total / Avg Savings",
          B: 92.9,
          C: 5975,
          D: 884.5,
          E: 664.5,
        },
        formulas: {
          B: "=AVERAGE(B2:B4)",
          C: "=SUM(C2:C4)",
          D: "=SUM(D2:D4)",
          E: "=SUM(E2:E4)",
        },
        formats: { B: "percent", C: "integer", D: "currency", E: "currency" },
      },
    ],
  },
]

const DEFAULT_MARKDOWN_CONTENT = `# SessionCache Retirement & ShardStore Migration

Route all session reads through \`ShardStore::lookup\` with \`CacheBudget\` preserved so CLI, VS Code, and RayuCode Desktop share one lock-free path.

> **CLI Parity Verified:** Both \`rayu\` CLI and Desktop connect to the shared daemon socket with zero data migration required.

## Verification Checklist

- [x] Audit all 9 references to \`SessionCache\` across \`crates/rayucode-core\`
- [x] Route reads through \`ShardStore::lookup\` with \`CacheBudget\` LRU touch
- [x] Delete legacy \`src/session/cache.rs\` (48 lines removed)
- [x] Verify 14/14 \`session::\` unit tests and −38% RSS reduction

## Lookup Adapter

\`\`\`rust
pub fn get(&self, key: &SessionKey) -> Option<Session> {
    let hit = self.shards.lookup(key)?;
    self.budget.touch(key);
    Some(hit)
}
\`\`\`

## Memory Impact

| Metric | Before | After (ShardStore) |
| :--- | :---: | :---: |
| Per-session RSS | 114 MB | 71 MB (−38%) |
| Lookup p99 (50k keys) | 206 ns | 144 ns (−30.2%) |
| Session test suite | 14 passed | 14 passed |
`

export type FormulaCellLookup =
  | ((cellRef: string) => ExcelCellValue | undefined)
  | Record<string, ExcelCellValue>
  | ExcelSheetData

function isExcelSheetData(
  lookup: FormulaCellLookup
): lookup is ExcelSheetData {
  return (
    typeof lookup === "object" &&
    lookup !== null &&
    "rows" in lookup &&
    Array.isArray(lookup.rows) &&
    "columns" in lookup
  )
}

function columnLettersToIndex(letters: string): number {
  let result = 0
  const upper = letters.toUpperCase()
  for (let i = 0; i < upper.length; i += 1) {
    result = result * 26 + (upper.charCodeAt(i) - 64)
  }
  return result
}

function indexToColumnLetters(index: number): string {
  let num = index
  let letters = ""
  while (num > 0) {
    const rem = (num - 1) % 26
    letters = String.fromCharCode(65 + rem) + letters
    num = Math.floor((num - 1) / 26)
  }
  return letters
}

function parseCellReference(
  ref: string
): { column: string; rowNumber: number } | null {
  const match = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim())
  if (!match) return null
  return {
    column: match[1].toUpperCase(),
    rowNumber: Number.parseInt(match[2], 10),
  }
}

export function parseNumericCellValue(
  value: ExcelCellValue | undefined
): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (trimmed === "" || trimmed === "—" || trimmed === "-") return null
  const cleaned = trimmed.replace(/[$,%\s,]/g, "").replace(/−/g, "-")
  if (!/^[+-]?\d*\.?\d+$/.test(cleaned)) return null
  const parsed = Number.parseFloat(cleaned)
  return Number.isFinite(parsed) ? parsed : null
}

function resolveLookupFunction(
  lookup: FormulaCellLookup
): (cellRef: string) => ExcelCellValue | undefined {
  if (typeof lookup === "function") {
    return lookup
  }

  if (isExcelSheetData(lookup)) {
    const byRow = new Map<number, ExcelRowData>()
    for (const row of lookup.rows) {
      byRow.set(row.rowNumber, row)
    }
    return (cellRef: string) => {
      const parsed = parseCellReference(cellRef)
      if (!parsed) return undefined
      const row = byRow.get(parsed.rowNumber)
      return row?.cells[parsed.column]
    }
  }

  const normalizedMap = new Map<string, ExcelCellValue>()
  for (const [key, val] of Object.entries(lookup)) {
    normalizedMap.set(key.toUpperCase(), val)
  }
  return (cellRef: string) => normalizedMap.get(cellRef.toUpperCase())
}

function expandRangeRefs(rangeExpr: string): string[] {
  const parts = rangeExpr.split(":")
  if (parts.length !== 2) return []
  const start = parseCellReference(parts[0])
  const end = parseCellReference(parts[1])
  if (!start || !end) return []

  const startCol = columnLettersToIndex(start.column)
  const endCol = columnLettersToIndex(end.column)
  const minCol = Math.min(startCol, endCol)
  const maxCol = Math.max(startCol, endCol)
  const minRow = Math.min(start.rowNumber, end.rowNumber)
  const maxRow = Math.max(start.rowNumber, end.rowNumber)

  const refs: string[] = []
  for (let col = minCol; col <= maxCol; col += 1) {
    const colName = indexToColumnLetters(col)
    for (let row = minRow; row <= maxRow; row += 1) {
      refs.push(`${colName}${row}`)
    }
  }
  return refs
}

function roundExcelNumber(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

type FormulaToken =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "ref"; value: string }
  | { kind: "range"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: string }
  | { kind: "paren"; value: "(" | ")" }
  | { kind: "comma" }

function tokenizeExcelFormula(expr: string): FormulaToken[] | null {
  const tokens: FormulaToken[] = []
  let i = 0

  while (i < expr.length) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i += 1
      continue
    }

    // String literal "..."
    if (ch === '"') {
      let str = ""
      i += 1
      while (i < expr.length) {
        if (expr[i] === '"' && expr[i + 1] === '"') {
          str += '"'
          i += 2
          continue
        }
        if (expr[i] === '"') {
          i += 1
          break
        }
        str += expr[i]
        i += 1
      }
      tokens.push({ kind: "string", value: str })
      continue
    }

    // Multi-char comparison operators
    const twoChar = expr.slice(i, i + 2)
    if (
      twoChar === "<=" ||
      twoChar === ">=" ||
      twoChar === "<>" ||
      twoChar === "!="
    ) {
      tokens.push({ kind: "op", value: twoChar })
      i += 2
      continue
    }

    if (
      ch === "+" ||
      ch === "-" ||
      ch === "*" ||
      ch === "/" ||
      ch === "=" ||
      ch === "<" ||
      ch === ">"
    ) {
      tokens.push({ kind: "op", value: ch })
      i += 1
      continue
    }

    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", value: ch })
      i += 1
      continue
    }

    if (ch === ",") {
      tokens.push({ kind: "comma" })
      i += 1
      continue
    }

    // Number literal (with optional trailing %)
    const numMatch = /^(?:\d+\.\d+|\d+|\.\d+)%?/.exec(expr.slice(i))
    if (numMatch) {
      const raw = numMatch[0]
      const isPct = raw.endsWith("%")
      const num = Number.parseFloat(isPct ? raw.slice(0, -1) : raw)
      if (!Number.isFinite(num)) return null
      tokens.push({ kind: "number", value: isPct ? num / 100 : num })
      i += raw.length
      continue
    }

    // Range ($A$1:$B$5), Cell Ref ($A$1), or Function Name (SUM, AVERAGE, IF)
    const rangeMatch = /^\$?[A-Za-z]+\$?\d+:\$?[A-Za-z]+\$?\d+/.exec(
      expr.slice(i)
    )
    if (rangeMatch) {
      tokens.push({ kind: "range", value: rangeMatch[0] })
      i += rangeMatch[0].length
      continue
    }

    const refMatch = /^\$?[A-Za-z]+\$?\d+/.exec(expr.slice(i))
    if (refMatch && expr[i + refMatch[0].length] !== "(") {
      tokens.push({ kind: "ref", value: refMatch[0] })
      i += refMatch[0].length
      continue
    }

    const identMatch = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(expr.slice(i))
    if (identMatch) {
      tokens.push({ kind: "ident", value: identMatch[0].toUpperCase() })
      i += identMatch[0].length
      continue
    }

    return null
  }

  return tokens
}

function isExcelErrorValue(val: ExcelCellValue): boolean {
  return typeof val === "string" && val.startsWith("#")
}

/**
 * Evaluates Excel formulas safely without `eval`, supporting chained arithmetic,
 * parentheses, comparisons, cell/range references, and common functions
 * (`SUM`, `AVERAGE`/`AVG`, `MIN`, `MAX`, `COUNT`, `COUNTA`, `MEDIAN`,
 * `PRODUCT`, `ROUND`, `ABS`, `FLOOR`, `CEIL`/`CEILING`, `IF`).
 */
export function evaluateExcelFormula(
  formula: string,
  lookup: FormulaCellLookup
): ExcelCellValue {
  const trimmed = formula.trim()
  if (!trimmed.startsWith("=")) {
    const num = parseNumericCellValue(trimmed)
    return num !== null ? num : trimmed
  }

  const getCell = resolveLookupFunction(lookup)
  const expr = trimmed.slice(1).trim()
  if (!expr) return ""

  const tokens = tokenizeExcelFormula(expr)
  if (!tokens || tokens.length === 0) return "#ERROR!"

  let pos = 0
  const peek = () => tokens[pos]
  const consume = () => tokens[pos++]

  const toNumber = (val: ExcelCellValue): number | null => {
    if (typeof val === "number") return Number.isFinite(val) ? val : null
    if (typeof val === "string" && val.startsWith("#")) return null
    return parseNumericCellValue(val)
  }

  const parseComparison = (): ExcelCellValue => {
    let left = parseAdditive()
    if (isExcelErrorValue(left)) return left

    while (
      peek()?.kind === "op" &&
      ["=", "<>", "!=", "<", "<=", ">", ">="].includes(
        (peek() as { kind: "op"; value: string }).value
      )
    ) {
      const op = (consume() as { kind: "op"; value: string }).value
      const right = parseAdditive()
      if (isExcelErrorValue(right)) return right
      const ln = toNumber(left)
      const rn = toNumber(right)
      let res = false
      if (ln !== null && rn !== null) {
        if (op === "=") res = Math.abs(ln - rn) < 1e-9
        else if (op === "<>" || op === "!=") res = Math.abs(ln - rn) >= 1e-9
        else if (op === "<") res = ln < rn
        else if (op === "<=") res = ln <= rn
        else if (op === ">") res = ln > rn
        else if (op === ">=") res = ln >= rn
      } else {
        const ls = String(left).toLowerCase()
        const rs = String(right).toLowerCase()
        if (op === "=") res = ls === rs
        else if (op === "<>" || op === "!=") res = ls !== rs
        else if (op === "<") res = ls < rs
        else if (op === "<=") res = ls <= rs
        else if (op === ">") res = ls > rs
        else if (op === ">=") res = ls >= rs
      }
      left = res ? 1 : 0
    }
    return left
  }

  const parseAdditive = (): ExcelCellValue => {
    let left = parseMultiplicative()
    if (isExcelErrorValue(left)) return left

    while (
      peek()?.kind === "op" &&
      ((peek() as { kind: "op"; value: string }).value === "+" ||
        (peek() as { kind: "op"; value: string }).value === "-")
    ) {
      const op = (consume() as { kind: "op"; value: string }).value
      const right = parseMultiplicative()
      if (isExcelErrorValue(right)) return right
      const ln = toNumber(left)
      const rn = toNumber(right)
      if (ln === null || rn === null) return "#VALUE!"
      left = roundExcelNumber(op === "+" ? ln + rn : ln - rn)
    }
    return left
  }

  const parseMultiplicative = (): ExcelCellValue => {
    let left = parseUnary()
    if (isExcelErrorValue(left)) return left

    while (
      peek()?.kind === "op" &&
      ((peek() as { kind: "op"; value: string }).value === "*" ||
        (peek() as { kind: "op"; value: string }).value === "/")
    ) {
      const op = (consume() as { kind: "op"; value: string }).value
      const right = parseUnary()
      if (isExcelErrorValue(right)) return right
      const ln = toNumber(left)
      const rn = toNumber(right)
      if (ln === null || rn === null) return "#VALUE!"
      if (op === "/") {
        if (rn === 0) return "#DIV/0!"
        left = roundExcelNumber(ln / rn)
      } else {
        left = roundExcelNumber(ln * rn)
      }
    }
    return left
  }

  const parseUnary = (): ExcelCellValue => {
    if (
      peek()?.kind === "op" &&
      ((peek() as { kind: "op"; value: string }).value === "+" ||
        (peek() as { kind: "op"; value: string }).value === "-")
    ) {
      const op = (consume() as { kind: "op"; value: string }).value
      const operand = parseUnary()
      if (isExcelErrorValue(operand)) return operand
      const num = toNumber(operand)
      if (num === null) return "#VALUE!"
      return op === "-" ? roundExcelNumber(-num) : num
    }
    return parsePrimary()
  }

  const parseFunctionCall = (fnName: string): ExcelCellValue => {
    // Expect '(' already verified
    consume() // '('
    type ArgItem =
      | { kind: "range"; refs: string[] }
      | { kind: "value"; value: ExcelCellValue }
    const args: ArgItem[] = []

    if (!(peek()?.kind === "paren" && (peek() as { value: string }).value === ")")) {
      while (pos < tokens.length) {
        const cur = peek()
        const next = tokens[pos + 1]
        if (
          cur?.kind === "range" &&
          (!next ||
            next.kind === "comma" ||
            (next.kind === "paren" && next.value === ")"))
        ) {
          consume()
          args.push({ kind: "range", refs: expandRangeRefs(cur.value) })
        } else {
          const val = parseComparison()
          args.push({ kind: "value", value: val })
        }
        if (peek()?.kind === "comma") {
          consume()
          continue
        }
        break
      }
    }

    if (!(peek()?.kind === "paren" && (peek() as { value: string }).value === ")")) {
      return "#ERROR!"
    }
    consume() // ')'

    if (fnName === "IF") {
      const condRaw = args[0]?.kind === "value" ? args[0].value : 0
      if (isExcelErrorValue(condRaw)) return condRaw
      const condNum = toNumber(condRaw)
      const truthy =
        condNum !== null
          ? condNum !== 0
          : String(condRaw).toUpperCase() === "TRUE"
      const branch = truthy ? args[1] : args[2]
      return branch?.kind === "value" ? branch.value : truthy ? "TRUE" : "FALSE"
    }

    const collectNums = (): number[] | string => {
      const nums: number[] = []
      for (const arg of args) {
        if (arg.kind === "range") {
          for (const ref of arg.refs) {
            const raw = getCell(ref)
            const num = parseNumericCellValue(raw)
            if (num !== null) nums.push(num)
          }
        } else {
          if (isExcelErrorValue(arg.value)) return String(arg.value)
          const num = toNumber(arg.value)
          if (num !== null) nums.push(num)
        }
      }
      return nums
    }

    if (fnName === "COUNTA") {
      let count = 0
      for (const arg of args) {
        if (arg.kind === "range") {
          for (const ref of arg.refs) {
            const raw = getCell(ref)
            if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
              count += 1
            }
          }
        } else if (String(arg.value).trim() !== "") {
          count += 1
        }
      }
      return count
    }

    if (fnName === "ROUND" || fnName === "ABS" || fnName === "FLOOR" || fnName === "CEIL" || fnName === "CEILING") {
      const firstVal = args[0]?.kind === "value" ? args[0].value : ""
      if (isExcelErrorValue(firstVal)) return firstVal
      const num = toNumber(firstVal)
      if (num === null) return "#VALUE!"
      if (fnName === "ABS") return roundExcelNumber(Math.abs(num))
      if (fnName === "FLOOR") return Math.floor(num)
      if (fnName === "CEIL" || fnName === "CEILING") return Math.ceil(num)
      const digitsVal = args[1]?.kind === "value" ? toNumber(args[1].value) : 0
      const factor = 10 ** Math.max(0, Math.min(6, Math.trunc(digitsVal ?? 0)))
      return Math.round(num * factor) / factor
    }

    const numsOrErr = collectNums()
    if (typeof numsOrErr === "string") return numsOrErr
    const nums = numsOrErr

    switch (fnName) {
      case "SUM":
        return roundExcelNumber(nums.reduce((acc, n) => acc + n, 0))
      case "AVERAGE":
      case "AVG":
        if (nums.length === 0) return 0
        return roundExcelNumber(
          nums.reduce((acc, n) => acc + n, 0) / nums.length
        )
      case "MIN":
        return nums.length === 0 ? 0 : roundExcelNumber(Math.min(...nums))
      case "MAX":
        return nums.length === 0 ? 0 : roundExcelNumber(Math.max(...nums))
      case "COUNT":
        return nums.length
      case "PRODUCT":
        return nums.length === 0
          ? 0
          : roundExcelNumber(nums.reduce((acc, n) => acc * n, 1))
      case "MEDIAN": {
        if (nums.length === 0) return 0
        const sorted = [...nums].sort((a, b) => a - b)
        const mid = Math.floor(sorted.length / 2)
        const med =
          sorted.length % 2 === 1
            ? sorted[mid]
            : (sorted[mid - 1] + sorted[mid]) / 2
        return roundExcelNumber(med)
      }
      default:
        return "#NAME?"
    }
  }

  const parsePrimary = (): ExcelCellValue => {
    const tok = peek()
    if (!tok) return "#ERROR!"

    if (tok.kind === "number") {
      consume()
      return tok.value
    }
    if (tok.kind === "string") {
      consume()
      return tok.value
    }
    if (tok.kind === "ref") {
      consume()
      const parsed = parseCellReference(tok.value)
      if (!parsed) return "#REF!"
      const resolved = getCell(`${parsed.column}${parsed.rowNumber}`)
      return resolved ?? 0
    }
    if (tok.kind === "ident") {
      consume()
      if (peek()?.kind === "paren" && (peek() as { value: string }).value === "(") {
        return parseFunctionCall(tok.value)
      }
      if (tok.value === "TRUE") return 1
      if (tok.value === "FALSE") return 0
      return "#NAME?"
    }
    if (tok.kind === "paren" && tok.value === "(") {
      consume()
      const inner = parseComparison()
      if (peek()?.kind === "paren" && (peek() as { value: string }).value === ")") {
        consume()
        return inner
      }
      return "#ERROR!"
    }
    return "#ERROR!"
  }

  const result = parseComparison()
  if (pos < tokens.length) return "#ERROR!"
  return result
}

/**
 * Recomputes every formula cell in a worksheet in place on a cloned copy,
 * propagating updates to dependent `SUM`, `AVERAGE`, and arithmetic cells.
 */
export function recalculateExcelSheet(sheet: ExcelSheetData): ExcelSheetData {
  let working: ExcelSheetData = {
    ...sheet,
    columns: [...sheet.columns],
    rows: sheet.rows.map((row) => ({
      ...row,
      cells: { ...row.cells },
      formulas: row.formulas ? { ...row.formulas } : undefined,
      formats: row.formats ? { ...row.formats } : undefined,
    })),
  }

  // Up to 4 passes handles chained multi-step formulas cleanly without infinite loops
  for (let pass = 0; pass < 4; pass += 1) {
    working = {
      ...working,
      rows: working.rows.map((row) => {
        if (!row.formulas) return row
        const nextCells = { ...row.cells }
        for (const [col, formula] of Object.entries(row.formulas)) {
          nextCells[col] = evaluateExcelFormula(formula, working)
        }
        return {
          ...row,
          cells: nextCells,
        }
      }),
    }
  }

  return working
}

/**
 * Hydrates formula cells on a freshly loaded `.xlsx` worksheet: evaluates empty
 * formula results (such as workbooks created by `write_excel`) and updates
 * supported formulas, while preserving Excel's cached value if a formula uses
 * an unsupported Excel-specific function (`#NAME?`).
 */
export function hydrateExcelSheetFormulas(sheet: ExcelSheetData): ExcelSheetData {
  let working: ExcelSheetData = {
    ...sheet,
    columns: [...sheet.columns],
    rows: sheet.rows.map((row) => ({
      ...row,
      cells: { ...row.cells },
      formulas: row.formulas ? { ...row.formulas } : undefined,
      formats: row.formats ? { ...row.formats } : undefined,
    })),
  }

  for (let pass = 0; pass < 4; pass += 1) {
    working = {
      ...working,
      rows: working.rows.map((row) => {
        if (!row.formulas) return row
        const nextCells = { ...row.cells }
        for (const [col, formula] of Object.entries(row.formulas)) {
          const cached = row.cells[col]
          const computed = evaluateExcelFormula(formula, working)
          const computedIsError =
            typeof computed === "string" && computed.startsWith("#")
          const hasCachedValue =
            cached !== undefined && cached !== null && String(cached).trim() !== ""
          if (!computedIsError || !hasCachedValue) {
            nextCells[col] = computed
          }
        }
        return { ...row, cells: nextCells }
      }),
    }
  }

  return working
}

export function formatExcelCellValue(
  value: ExcelCellValue | undefined,
  format?: ExcelCellFormat
): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value

  switch (format) {
    case "currency":
      return `$${value.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
    case "percent": {
      const pct =
        Math.abs(value) > 0 && Math.abs(value) <= 1 ? value * 100 : value
      return `${pct.toFixed(1)}%`
    }
    case "integer":
      return Math.round(value).toLocaleString("en-US")
    case "number":
      return value.toLocaleString("en-US", {
        maximumFractionDigits: 2,
      })
    default:
      return String(value)
  }
}

let workbookSessionCache: ExcelWorkbookState | null = null

function createNormalizedWorkbook(raw: PreviewsState["excel"]): ExcelWorkbookState {
  if (workbookSessionCache) {
    return structuredClone(workbookSessionCache)
  }

  const normalizedSheets = DEFAULT_EXCEL_SHEETS.map((sheet) =>
    recalculateExcelSheet(sheet)
  )

  const workbook: ExcelWorkbookState = {
    fileName: raw.fileName || "Q4-Token-Cost-Model.xlsx",
    filePath:
      raw.filePath ||
      "~/workspace/rayu/specs-and-docs/Q4-Token-Cost-Model.xlsx",
    activeSheetId: normalizedSheets[0].id,
    selectedCellRef: "C7",
    selectedFormula: "=SUM(C2:C6)",
    liveWebUrl: raw.liveWebUrl || "",
    sheets: normalizedSheets,
  }

  workbookSessionCache = structuredClone(workbook)
  return workbook
}

function normalizePreviewsState(raw: PreviewsState): PreviewsViewModel {
  const browserUrl =
    raw.browser.url && raw.browser.url.startsWith("http")
      ? raw.browser.url
      : DEFAULT_BROWSER_URL

  const normalized: PreviewsViewModel = {
    browser: {
      url: browserUrl,
      title: raw.browser.title || "localhost:3000",
      zoom: raw.browser.zoom || 100,
      deviceMode: raw.browser.deviceMode || "desktop",
      kpis:
        raw.browser.kpis.length >= 4
          ? raw.browser.kpis
          : [
              ...raw.browser.kpis,
              {
                label: "Credits Burn",
                value: "0.86 cr",
                delta: "−58% via KV cache",
              },
            ],
      tokenBurn: DEFAULT_TOKEN_BURN,
      endpoints: DEFAULT_ENDPOINTS,
      chatMessages: raw.browser.chatMessages.map((msg) => ({
        ...msg,
        timestamp: msg.sender === "agent" ? "Just now" : "You",
      })),
    },
    excel: createNormalizedWorkbook(raw.excel),
    markdown: {
      fileName: raw.markdown.fileName || "MIGRATION_PLAN.md",
      filePath: "docs/MIGRATION_PLAN.md",
      rawContent: DEFAULT_MARKDOWN_CONTENT,
      sections: [
        { id: "sessioncache-retirement-shardstore-migration", title: "Overview" },
        { id: "verification-checklist", title: "Verification Checklist" },
        { id: "lookup-adapter", title: "Lookup Adapter" },
        { id: "memory-impact", title: "Memory Impact" },
      ],
    },
  }

  return previewsViewModelSchema.parse(normalized)
}

export const previewsKeys = {
  all: ["previews"] as const,
  state: () => [...previewsKeys.all, "state"] as const,
}

export async function fetchPreviewsState(): Promise<PreviewsViewModel> {
  const raw = await ipcClient.previews.getState()
  return normalizePreviewsState(raw)
}

export function previewsQueryOptions() {
  return queryOptions({
    queryKey: previewsKeys.state(),
    queryFn: fetchPreviewsState,
    staleTime: 30_000,
  })
}

export async function updateExcelCell(
  input: UpdateExcelCellInput
): Promise<PreviewsViewModel> {
  const parsed = updateExcelCellInputSchema.parse(input)

  await ipcClient.previews.updateExcelCell({
    sheetId: parsed.sheetId,
    rowNumber: parsed.rowNumber,
    column: parsed.column,
    value: parsed.value,
  })

  if (!workbookSessionCache) {
    await fetchPreviewsState()
  }

  if (workbookSessionCache) {
    workbookSessionCache = {
      ...workbookSessionCache,
      selectedCellRef: `${parsed.column}${parsed.rowNumber}`,
      selectedFormula:
        parsed.formula !== undefined ? parsed.formula : String(parsed.value),
      sheets: workbookSessionCache.sheets.map((sheet) => {
        if (sheet.id !== parsed.sheetId) return sheet
        const updatedSheet: ExcelSheetData = {
          ...sheet,
          rows: sheet.rows.map((row) => {
            if (row.rowNumber !== parsed.rowNumber) return row
            const nextCells = { ...row.cells }
            const nextFormulas = row.formulas ? { ...row.formulas } : {}

            if (
              typeof parsed.formula === "string" &&
              parsed.formula.trim().startsWith("=")
            ) {
              nextFormulas[parsed.column] = parsed.formula.trim()
            } else if (
              typeof parsed.value === "string" &&
              parsed.value.trim().startsWith("=")
            ) {
              nextFormulas[parsed.column] = parsed.value.trim()
            } else {
              delete nextFormulas[parsed.column]
              const numeric = parseNumericCellValue(parsed.value)
              nextCells[parsed.column] = numeric !== null ? numeric : parsed.value
            }

            return {
              ...row,
              cells: nextCells,
              formulas:
                Object.keys(nextFormulas).length > 0 ? nextFormulas : undefined,
            }
          }),
        }
        return recalculateExcelSheet(updatedSheet)
      }),
    }
  }

  return fetchPreviewsState()
}

export async function sendBrowserQuestion(
  question: string
): Promise<PreviewsViewModel> {
  const parsed = browserQuestionInputSchema.parse({ question })
  const raw = await ipcClient.previews.sendBrowserQuestion(parsed.question)
  return normalizePreviewsState(raw)
}

export async function syncBrowserBounds(
  payload: BrowserBoundsSyncPayload
): Promise<{ ok: boolean }> {
  const previewsBridge = ipcClient.previews as typeof ipcClient.previews &
    ExtendedPreviewsBridge

  if (typeof previewsBridge.setBrowserBounds === "function") {
    return previewsBridge.setBrowserBounds(payload)
  }

  return { ok: true }
}

export async function openExcelInNativeApp(
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  return ipcClient.native.openInExcel(filePath)
}

export async function openWordInNativeApp(
  filePath: string
): Promise<{ ok: boolean; error?: string }> {
  return ipcClient.native.openInWord(filePath)
}

export async function openMarkdownInVSCode(
  filePath: string,
  line = 1
): Promise<{ ok: boolean }> {
  return ipcClient.native.openInVSCode(filePath, line)
}

export async function openUrlInSystemBrowser(
  url: string
): Promise<{ ok: boolean }> {
  return ipcClient.native.openExternal(url)
}

export function resetPreviewsCacheForTests(): void {
  workbookSessionCache = null
}
