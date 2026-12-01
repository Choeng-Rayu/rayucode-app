import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  ArrowDownAZ,
  ArrowUpAZ,
  Columns3,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  List,
  Loader2,
  Plus,
  Rows3,
  Save,
  Search,
  Sigma,
  Table2,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import {
  ipcClient,
  type OfficeExcelSheetPayload,
} from "@/lib/ipc-client"
import { officeSheetsToExcelSheets } from "@/lib/office-workbook"
import { cn } from "@/lib/utils"

import {
  formatExcelCellValue,
  openExcelInNativeApp,
  parseNumericCellValue,
  previewsKeys,
  previewsQueryOptions,
  recalculateExcelSheet,
  sendBrowserQuestion,
} from "../api/previews-api"
import { excelEmbedUrlSchema } from "../schemas"
import type { ExcelCellFormat, ExcelRowData, ExcelSheetData } from "../types"
import { FloatingAskChat } from "./floating-ask-chat"

export interface ExcelPaneProps {
  className?: string
  allowDemoFallback?: boolean
}

const IS_TEST_ENV =
  typeof import.meta !== "undefined" &&
  (import.meta as { env?: { MODE?: string } }).env?.MODE === "test"

function indexToColLetters(index: number): string {
  let n = index
  let out = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out || "A"
}

function getDefaultCellForSheet(sheet: ExcelSheetData): {
  ref: string
  formula: string
} {
  const totalRow = sheet.rows.find((row) => row.isTotal)
  if (totalRow?.formulas) {
    const firstFormulaEntry = Object.entries(totalRow.formulas)[0]
    if (firstFormulaEntry) {
      return {
        ref: `${firstFormulaEntry[0]}${totalRow.rowNumber}`,
        formula: firstFormulaEntry[1],
      }
    }
  }
  return { ref: "A1", formula: String(sheet.rows[0]?.cells.A ?? "") }
}

function parseRef(ref: string): { column: string; rowNumber: number } | null {
  const match = /^([A-Z]+)(\d+)$/.exec(ref.trim().toUpperCase())
  if (!match) return null
  return { column: match[1], rowNumber: Number.parseInt(match[2], 10) }
}

function buildOfficeEmbedSrc(rawUrl: string): string {
  if (
    /view\.officeapps\.live\.com|onedrive\.live\.com\/embed|sharepoint\.com/i.test(
      rawUrl
    )
  ) {
    return rawUrl
  }
  return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(rawUrl)}`
}

function sheetToCsv(sheet: ExcelSheetData): string {
  const escapeCsv = (val: string | number | undefined) => {
    const str = val === undefined || val === null ? "" : String(val)
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`
    }
    return str
  }
  return sheet.rows
    .map((row) => sheet.columns.map((c) => escapeCsv(row.cells[c])).join(","))
    .join("\n")
}

export function ExcelPane({
  className,
  allowDemoFallback = IS_TEST_ENV,
}: ExcelPaneProps) {
  const queryClient = useQueryClient()
  const fullView = useAppStore((s) => s.fullView)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)
  const liveWorkbook = useAppStore((s) => s.liveExcelWorkbook)
  const liveWorkbookVersion = useAppStore((s) => s.liveExcelWorkbookVersion)
  const activeExcelFilePath = useAppStore((s) => s.activeExcelFilePath)

  const { data } = useQuery({
    ...previewsQueryOptions(),
    enabled: allowDemoFallback,
  })
  const serverWorkbook = allowDemoFallback ? data?.excel : undefined

  const [sheetsState, setSheetsState] = React.useState<ExcelSheetData[] | null>(
    null
  )
  const [loadedFileName, setLoadedFileName] = React.useState<string | null>(null)
  const [loadedFilePath, setLoadedFilePath] = React.useState<string | null>(null)
  const [loadedMtimeMs, setLoadedMtimeMs] = React.useState<number | undefined>(
    undefined
  )
  const [saveConflict, setSaveConflict] = React.useState(false)
  const [activeSheetId, setActiveSheetId] = React.useState<string | null>(null)
  const [selectedCellOverride, setSelectedCellRef] = React.useState<
    string | null
  >(null)
  const [formulaBarOverride, setFormulaBarValue] = React.useState<
    string | null
  >(null)
  const [focusedCellRef, setFocusedCellRef] = React.useState<string | null>(null)
  const [isLiveWebMode, setIsLiveWebMode] = React.useState<boolean>(false)
  const [embedUrlInput, setEmbedUrlInput] = React.useState<string>("")
  const [activeEmbedSrc, setActiveEmbedSrc] = React.useState<string>("")
  const [chatMinimized, setChatMinimized] = React.useState(false)
  const [appliedLiveVersion, setAppliedLiveVersion] = React.useState(0)
  const [isDirty, setIsDirty] = React.useState(false)
  const [lastLoadedRequestPath, setLastLoadedRequestPath] = React.useState<
    string | null
  >(null)
  const [failedExcelPath, setFailedExcelPath] = React.useState<string | null>(
    null
  )
  const [filterQuery, setFilterQuery] = React.useState("")
  const [sortState, setSortState] = React.useState<{
    col: string
    dir: "asc" | "desc"
  } | null>(null)

  const formulaInputRef = React.useRef<HTMLInputElement | null>(null)
  const cellInputRefs = React.useRef<Map<string, HTMLInputElement>>(new Map())

  // Smoothly adopt freshly generated workbooks (write_excel -> desktop artifact event)
  if (liveWorkbookVersion !== appliedLiveVersion) {
    setAppliedLiveVersion(liveWorkbookVersion)
    if (liveWorkbook && liveWorkbook.sheets.length > 0) {
      const converted = officeSheetsToExcelSheets(liveWorkbook.sheets)
      setSheetsState(converted)
      setLoadedFileName(liveWorkbook.fileName)
      setLoadedFilePath(liveWorkbook.filePath)
      setLoadedMtimeMs(liveWorkbook.mtimeMs)
      setSaveConflict(false)
      setLastLoadedRequestPath(liveWorkbook.filePath)
      setFailedExcelPath(null)
      setActiveSheetId(converted[0]?.id ?? null)
      setSelectedCellRef(null)
      setFormulaBarValue(null)
      setIsLiveWebMode(false)
      setIsDirty(false)
      setFilterQuery("")
      setSortState(null)
    } else if (!liveWorkbook) {
      setSheetsState(null)
      setLoadedFileName(null)
      setLoadedFilePath(null)
      setLastLoadedRequestPath(null)
      setFailedExcelPath(null)
      setActiveSheetId(null)
      setSelectedCellRef(null)
      setFormulaBarValue(null)
      setIsDirty(false)
    }
  }

  // Auto-load real .xlsx from workspace/disk when opened via Files tab, CiteLink, or WorkTrace
  const trimmedExcelPath = activeExcelFilePath?.trim() ?? ""
  const isExcelAlreadyLoaded = Boolean(
    trimmedExcelPath &&
      (lastLoadedRequestPath === trimmedExcelPath ||
        loadedFilePath === trimmedExcelPath)
  )
  const isLoadingFile = Boolean(
    trimmedExcelPath &&
      !isExcelAlreadyLoaded &&
      failedExcelPath !== trimmedExcelPath
  )

  React.useEffect(() => {
    const targetPath = trimmedExcelPath
    if (!targetPath || isExcelAlreadyLoaded) return

    let cancelled = false
    void ipcClient.office
      .readExcel(targetPath)
      .then((wb) => {
        if (cancelled) return
        if (!wb || wb.sheets.length === 0) {
          setFailedExcelPath(targetPath)
          return
        }
        const converted = officeSheetsToExcelSheets(wb.sheets)
        setSheetsState(converted)
        setLoadedFileName(wb.fileName)
        setLoadedFilePath(wb.filePath)
        setLoadedMtimeMs(wb.mtimeMs)
        setSaveConflict(false)
        setLastLoadedRequestPath(targetPath)
        setFailedExcelPath(null)
        setActiveSheetId(converted[0]?.id ?? null)
        setSelectedCellRef(null)
        setFormulaBarValue(null)
        setIsLiveWebMode(false)
        setIsDirty(false)
        setFilterQuery("")
        setSortState(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setFailedExcelPath(targetPath)
        toast.error(
          err instanceof Error ? err.message : `Failed to load ${targetPath}`
        )
      })

    return () => {
      cancelled = true
    }
  }, [isExcelAlreadyLoaded, trimmedExcelPath])

  const sheets = sheetsState ?? serverWorkbook?.sheets ?? []
  const fileName =
    loadedFileName ?? serverWorkbook?.fileName ?? "No workbook open"
  const filePath = loadedFilePath ?? serverWorkbook?.filePath ?? ""

  const activeSheet =
    sheets.find((sheet) => sheet.id === activeSheetId) ?? sheets[0]

  const defaultCell = activeSheet
    ? getDefaultCellForSheet(activeSheet)
    : { ref: "A1", formula: "" }
  const selectedCellRef = selectedCellOverride ?? defaultCell.ref
  const formulaBarValue = formulaBarOverride ?? defaultCell.formula

  const sendQuestionMutation = useMutation({
    mutationFn: (question: string) => sendBrowserQuestion(question),
    onSuccess: (updated) => {
      queryClient.setQueryData(previewsKeys.state(), updated)
    },
  })

  const selectCell = (column: string, row: ExcelRowData) => {
    const ref = `${column}${row.rowNumber}`
    setSelectedCellRef(ref)
    const formula = row.formulas?.[column]
    if (formula) {
      setFormulaBarValue(formula)
    } else {
      const val = row.cells[column]
      setFormulaBarValue(val !== undefined ? String(val) : "")
    }
  }

  const commitCellEdit = (
    sheetId: string,
    rowNumber: number,
    column: string,
    rawInput: string
  ) => {
    const baseSheets = sheetsState ?? serverWorkbook?.sheets ?? []
    const isFormula = rawInput.trim().startsWith("=")

    const nextSheets = baseSheets.map((sheet) => {
      if (sheet.id !== sheetId) return sheet
      const updatedSheet: ExcelSheetData = {
        ...sheet,
        rows: sheet.rows.map((row) => {
          if (row.rowNumber !== rowNumber) return row
          const nextCells = { ...row.cells }
          const nextFormulas = row.formulas ? { ...row.formulas } : {}

          if (isFormula) {
            nextFormulas[column] = rawInput.trim()
          } else {
            delete nextFormulas[column]
            const parsed = parseNumericCellValue(rawInput)
            nextCells[column] = parsed !== null ? parsed : rawInput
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
    })

    setSheetsState(nextSheets)
    setFormulaBarValue(rawInput)
    setIsDirty(true)

  }

  const handleFormulaBarCommit = (event?: React.FormEvent) => {
    event?.preventDefault()
    if (!activeSheet) return
    const parsed = parseRef(selectedCellRef)
    if (!parsed) return
    commitCellEdit(
      activeSheet.id,
      parsed.rowNumber,
      parsed.column,
      formulaBarValue
    )
  }

  const handleSwitchSheet = (sheetId: string) => {
    setActiveSheetId(sheetId)
    setFilterQuery("")
    setSortState(null)
    const target = sheets.find((sheet) => sheet.id === sheetId)
    if (target) {
      const def = getDefaultCellForSheet(target)
      setSelectedCellRef(def.ref)
      setFormulaBarValue(def.formula)
    }
  }

  const handleAddRow = () => {
    if (!activeSheet) return
    const baseSheets = sheetsState ?? serverWorkbook?.sheets ?? []
    const nextSheets = baseSheets.map((sheet) => {
      if (sheet.id !== activeSheet.id) return sheet
      const totalIdx = sheet.rows.findIndex((r) => r.isTotal)
      const insertAt = totalIdx >= 0 ? totalIdx : sheet.rows.length
      const blankCells: Record<string, string | number> = {}
      for (const col of sheet.columns) {
        blankCells[col] = ""
      }
      const inserted: ExcelRowData = {
        rowNumber: insertAt + 1,
        cells: blankCells,
      }
      const nextRows = [
        ...sheet.rows.slice(0, insertAt),
        inserted,
        ...sheet.rows.slice(insertAt),
      ].map((row, idx) => {
        const nextRowNum = idx + 1
        // Expand single-column range references in total row formulas cleanly
        if (row.isTotal && row.formulas) {
          const updatedFormulas: Record<string, string> = {}
          for (const [c, f] of Object.entries(row.formulas)) {
            updatedFormulas[c] = f.replace(
              /([A-Z]+)(\d+):([A-Z]+)(\d+)/gi,
              (_m, c1: string, r1: string, c2: string, r2: string) => {
                const endRow = Number.parseInt(r2, 10)
                return endRow >= insertAt
                  ? `${c1}${r1}:${c2}${endRow + 1}`
                  : `${c1}${r1}:${c2}${r2}`
              }
            )
          }
          return { ...row, rowNumber: nextRowNum, formulas: updatedFormulas }
        }
        return { ...row, rowNumber: nextRowNum }
      })
      return recalculateExcelSheet({ ...sheet, rows: nextRows })
    })
    setSheetsState(nextSheets)
    setIsDirty(true)
    toast("Added row to worksheet")
  }

  const handleAddColumn = () => {
    if (!activeSheet) return
    const nextCol = indexToColLetters(activeSheet.columns.length + 1)
    const baseSheets = sheetsState ?? serverWorkbook?.sheets ?? []
    const nextSheets = baseSheets.map((sheet) => {
      if (sheet.id !== activeSheet.id) return sheet
      return {
        ...sheet,
        columns: [...sheet.columns, nextCol],
        rows: sheet.rows.map((row) => ({
          ...row,
          cells: {
            ...row.cells,
            [nextCol]: row.isHeader ? `Column ${nextCol}` : "",
          },
        })),
      }
    })
    setSheetsState(nextSheets)
    setIsDirty(true)
    toast(`Added column ${nextCol}`)
  }

  const handleAddWorksheet = () => {
    const baseSheets = sheetsState ?? serverWorkbook?.sheets ?? []
    const nextIndex = baseSheets.length + 1
    const newId = `sheet_${Date.now()}_${nextIndex}`
    const newSheet: ExcelSheetData = {
      id: newId,
      name: `Sheet ${nextIndex}`,
      columns: ["A", "B", "C", "D"],
      rows: [
        {
          rowNumber: 1,
          isHeader: true,
          cells: { A: "Item", B: "Category", C: "Amount", D: "Notes" },
        },
        {
          rowNumber: 2,
          cells: { A: "", B: "", C: 0, D: "" },
        },
        {
          rowNumber: 3,
          isTotal: true,
          cells: { A: "Total", B: "", C: 0, D: "" },
          formulas: { C: "=SUM(C2:C2)" },
        },
      ],
    }
    setSheetsState([...baseSheets, recalculateExcelSheet(newSheet)])
    if (!loadedFileName && !serverWorkbook) {
      setLoadedFileName("Untitled-Workbook.xlsx")
    }
    setActiveSheetId(newId)
    setSelectedCellRef("A2")
    setFormulaBarValue("")
    setIsDirty(true)
    toast(`Added worksheet "${newSheet.name}"`)
  }

  const handleApplyCellFormat = (nextFormat: ExcelCellFormat | "auto") => {
    if (!activeSheet) return
    const parsed = parseRef(selectedCellRef)
    if (!parsed) return
    const baseSheets = sheetsState ?? serverWorkbook?.sheets ?? []
    const nextSheets = baseSheets.map((sheet) => {
      if (sheet.id !== activeSheet.id) return sheet
      return {
        ...sheet,
        rows: sheet.rows.map((row) => {
          if (row.rowNumber !== parsed.rowNumber) return row
          const nextFormats = { ...(row.formats ?? {}) }
          if (nextFormat === "auto") {
            delete nextFormats[parsed.column]
          } else {
            nextFormats[parsed.column] = nextFormat
          }
          return {
            ...row,
            formats: Object.keys(nextFormats).length > 0 ? nextFormats : undefined,
          }
        }),
      }
    })
    setSheetsState(nextSheets)
    setIsDirty(true)
  }

  const handleToggleSortColumn = (col: string) => {
    setSortState((prev) => {
      if (!prev || prev.col !== col) return { col, dir: "asc" }
      if (prev.dir === "asc") return { col, dir: "desc" }
      return null
    })
  }

  const handleExportCsv = () => {
    if (!activeSheet) return
    const csv = sheetToCsv(activeSheet)
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(csv)
    }
    toast(`Copied "${activeSheet.name}" as CSV`)
  }

  const handleCellKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
    colIdx: number,
    rowNumber: number
  ) => {
    if (!activeSheet) return
    if (event.key === "Enter") {
      event.preventDefault()
      const nextRef = `${activeSheet.columns[colIdx]}${rowNumber + 1}`
      cellInputRefs.current.get(nextRef)?.focus()
      return
    }
    if (event.key === "Tab") {
      const nextColIdx = event.shiftKey ? colIdx - 1 : colIdx + 1
      if (nextColIdx >= 0 && nextColIdx < activeSheet.columns.length) {
        const nextRef = `${activeSheet.columns[nextColIdx]}${rowNumber}`
        const target = cellInputRefs.current.get(nextRef)
        if (target) {
          event.preventDefault()
          target.focus()
        }
      }
    }
  }

  const toOfficeSheetPayloads = (
    list: ExcelSheetData[]
  ): OfficeExcelSheetPayload[] =>
    list.map((sheet) => {
      const headerRow = sheet.rows.find((r) => r.isHeader)
      const headers: Record<string, string> = {}
      for (const col of sheet.columns) {
        headers[col] = String(headerRow?.cells[col] ?? col)
      }
      return {
        id: sheet.id,
        name: sheet.name,
        columns: sheet.columns,
        headers,
        rows: sheet.rows
          .filter((r) => !r.isHeader)
          .map((r) => {
            const mappedFormats:
              | Record<string, "currency" | "percent" | "number" | "text">
              | undefined = r.formats
              ? Object.fromEntries(
                  Object.entries(r.formats).map(([k, v]) => [
                    k,
                    v === "currency" || v === "percent" || v === "text"
                      ? v
                      : "number",
                  ])
                )
              : undefined
            return {
              rowNumber: r.rowNumber,
              cells: r.cells,
              formulas: r.formulas,
              formats: mappedFormats,
              ...(r.merged ? { merged: r.merged } : {}),
              isTotal: r.isTotal,
            }
          }),
      }
    })

  const fromOfficeSheetPayloads = officeSheetsToExcelSheets

  const handleOpenRealExcelFile = async () => {
    const wb = await ipcClient.office.pickExcelFile()
    if (!wb || wb.sheets.length === 0) return
    const converted = fromOfficeSheetPayloads(wb.sheets)
    setLoadedFileName(wb.fileName)
    setLoadedFilePath(wb.filePath)
    setLoadedMtimeMs(wb.mtimeMs)
    setSaveConflict(false)
    setLastLoadedRequestPath(wb.filePath)
    setFailedExcelPath(null)
    setSheetsState(converted)
    setActiveSheetId(converted[0].id)
    setSelectedCellRef(null)
    setFormulaBarValue(null)
    setIsLiveWebMode(false)
    setIsDirty(false)
    setFilterQuery("")
    setSortState(null)
    useAppStore.getState().openExcelFile(wb.filePath, wb.fileName)
    toast(`Opened real workbook: ${wb.fileName}`)
  }

  const handleSaveRealExcelFile = async (
    options: { overwrite?: boolean } = {}
  ): Promise<boolean> => {
    if (sheets.length === 0) return false
    const target = loadedFilePath ?? (filePath || `~/.rayu/workbooks/${fileName}`)
    const res = await ipcClient.office.writeExcel({
      filePath: target,
      sheets: toOfficeSheetPayloads(sheets),
      ...(loadedFilePath && loadedMtimeMs !== undefined && !options.overwrite
        ? { expectedMtimeMs: loadedMtimeMs }
        : {}),
    })
    if (res.conflict) {
      setSaveConflict(true)
      toast.error("File changed on disk. Reload it or overwrite.")
      return false
    }
    if (res.ok) {
      const savedName = res.filePath.split(/[\\/]/).pop() || fileName
      setLoadedFileName(savedName)
      setLoadedFilePath(res.filePath)
      setLoadedMtimeMs(res.workbook?.mtimeMs)
      setSaveConflict(false)
      setLastLoadedRequestPath(res.filePath)
      setFailedExcelPath(null)
      setIsDirty(false)
      useAppStore.getState().openExcelFile(res.filePath, savedName)
      toast(`Saved ${savedName} (${res.sheetCount} sheets)`)
      return true
    }
    toast.error("Failed to save Excel workbook")
    return false
  }

  const handleReloadFromDisk = async () => {
    if (!loadedFilePath) return
    try {
      const wb = await ipcClient.office.readExcel(loadedFilePath)
      if (!wb || wb.sheets.length === 0) return
      const converted = officeSheetsToExcelSheets(wb.sheets)
      setSheetsState(converted)
      setLoadedMtimeMs(wb.mtimeMs)
      setActiveSheetId(converted[0]?.id ?? null)
      setSelectedCellRef(null)
      setFormulaBarValue(null)
      setIsDirty(false)
      setSaveConflict(false)
      toast(`Reloaded ${wb.fileName} from disk`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reload workbook")
    }
  }

  const handleOpenInExcelApp = async () => {
    if (!filePath) {
      toast("No workbook open yet - ask RayuCode to create one or use Open .xlsx")
      return
    }
    if (loadedFilePath && sheets.length > 0 && isDirty) {
      const saved = await handleSaveRealExcelFile()
      if (!saved) return
    }
    await openExcelInNativeApp(filePath)
    toast(`Opened ${fileName} in Microsoft Excel`)
  }

  const handleToggleLiveWeb = () => {
    setIsLiveWebMode((prev) => {
      const next = !prev
      toast(
        next
          ? "Switched to Microsoft Office Web Viewer preview"
          : "Switched back to interactive local workbook"
      )
      return next
    })
  }

  const handleLoadEmbedUrl = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = excelEmbedUrlSchema.safeParse(embedUrlInput)
    if (!result.success) {
      toast(result.error.issues[0]?.message ?? "Enter a valid HTTPS URL")
      return
    }
    setActiveEmbedSrc(buildOfficeEmbedSrc(result.data))
    setIsLiveWebMode(true)
    toast("Loaded live Microsoft Office Web Viewer")
  }

  // Visible rows (respecting filter & column sort while pinning header first and total last)
  const visibleRows = React.useMemo(() => {
    if (!activeSheet) return []
    const headerRows = activeSheet.rows.filter((r) => r.isHeader)
    const totalRows = activeSheet.rows.filter((r) => r.isTotal)
    let dataRows = activeSheet.rows.filter((r) => !r.isHeader && !r.isTotal)

    const q = filterQuery.trim().toLowerCase()
    if (q) {
      dataRows = dataRows.filter((row) =>
        activeSheet.columns.some((col) =>
          String(row.cells[col] ?? "")
            .toLowerCase()
            .includes(q)
        )
      )
    }

    if (sortState) {
      const { col, dir } = sortState
      dataRows = [...dataRows].sort((a, b) => {
        const av = a.cells[col] ?? ""
        const bv = b.cells[col] ?? ""
        const an = parseNumericCellValue(av)
        const bn = parseNumericCellValue(bv)
        const cmp =
          an !== null && bn !== null
            ? an - bn
            : String(av).localeCompare(String(bv), undefined, {
                numeric: true,
                sensitivity: "base",
              })
        return dir === "asc" ? cmp : -cmp
      })
    }

    return [...headerRows, ...dataRows, ...totalRows]
  }, [activeSheet, filterQuery, sortState])

  // Active cell format for highlighting format toolbar buttons
  const selectedCellFormat = React.useMemo<ExcelCellFormat | undefined>(() => {
    if (!activeSheet) return undefined
    const parsed = parseRef(selectedCellRef)
    if (!parsed) return undefined
    const row = activeSheet.rows.find((r) => r.rowNumber === parsed.rowNumber)
    return row?.formats?.[parsed.column]
  }, [activeSheet, selectedCellRef])

  // Compute summary metrics for status bar (total row or live numeric stats on selected/last column)
  const statusSummary = React.useMemo(() => {
    if (!activeSheet) return { count: 0, sumLabel: "Sum: —", avgLabel: "" }
    const dataRows = activeSheet.rows.filter(
      (row) => !row.isHeader && !row.isTotal
    )
    const totalRow = activeSheet.rows.find((row) => row.isTotal)
    const lastCol = activeSheet.columns[activeSheet.columns.length - 1]
    const totalVal = totalRow?.cells[lastCol]
    const totalFormat = totalRow?.formats?.[lastCol]

    if (totalVal !== undefined) {
      const formatted = formatExcelCellValue(totalVal, totalFormat)
      const colNums = dataRows
        .map((r) => parseNumericCellValue(r.cells[lastCol]))
        .filter((n): n is number => n !== null)
      const avg =
        colNums.length > 0
          ? colNums.reduce((a, b) => a + b, 0) / colNums.length
          : null
      return {
        count: dataRows.length,
        sumLabel: `Sum: ${formatted}`,
        avgLabel:
          avg !== null
            ? `Avg: ${formatExcelCellValue(avg, totalFormat)}`
            : "",
      }
    }

    const parsedSel = parseRef(selectedCellRef)
    const targetCol = parsedSel?.column ?? lastCol
    const nums = dataRows
      .map((r) => parseNumericCellValue(r.cells[targetCol]))
      .filter((n): n is number => n !== null)
    const sampleFmt = dataRows.find((r) => r.formats?.[targetCol])?.formats?.[
      targetCol
    ]
    if (nums.length > 0) {
      const sum = nums.reduce((a, b) => a + b, 0)
      const avg = sum / nums.length
      return {
        count: dataRows.length,
        sumLabel: `Sum: ${formatExcelCellValue(sum, sampleFmt)}`,
        avgLabel: `Avg: ${formatExcelCellValue(avg, sampleFmt)}`,
      }
    }

    return {
      count: dataRows.length,
      sumLabel: "Sum: —",
      avgLabel: "",
    }
  }, [activeSheet, selectedCellRef])

  const fileExtLabel = React.useMemo(() => {
    const lower = (loadedFilePath || fileName).toLowerCase()
    if (lower.endsWith(".csv")) return ".csv"
    if (lower.endsWith(".tsv")) return ".tsv"
    if (lower.endsWith(".xlsm")) return ".xlsm"
    return ".xlsx"
  }, [fileName, loadedFilePath])

  return (
    <div
      data-testid="excel-pane"
      data-live-web={isLiveWebMode ? "true" : "false"}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col bg-pane text-ink select-none",
        className
      )}
    >
      {/* Excel Workbook Header Strip (--office-excel / --office-excel-soft semantic tokens) */}
      <div
        style={{
          backgroundColor: "var(--office-excel-soft)",
          borderColor: "var(--border)",
        }}
        className="flex flex-wrap items-center gap-2 border-b px-3 py-2"
      >
        <span
          style={{
            backgroundColor: "var(--office-excel)",
            color: "var(--accent-ink)",
          }}
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-[5px] font-mono text-[11px] font-bold"
        >
          {fileExtLabel === ".csv" || fileExtLabel === ".tsv" ? "C" : "X"}
        </span>
        <span
          style={{ color: "var(--office-excel)" }}
          className="min-w-0 truncate text-xs font-semibold"
        >
          {fileName}
        </span>
        {isDirty ? (
          <span
            data-testid="excel-unsaved-badge"
            className="inline-flex items-center gap-1 rounded-full border border-warn/30 bg-warn-soft px-2 py-0.5 text-[10px] font-medium text-warn"
          >
            <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />
            Unsaved
          </span>
        ) : (
          <span className="rounded-full border border-brand/25 bg-brand-soft px-2 py-0.5 text-[10px] font-medium text-brand-text">
            {fileExtLabel === ".csv" || fileExtLabel === ".tsv"
              ? `${fileExtLabel.slice(1).toUpperCase()} · Saved`
              : "Saved"}
          </span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="excel-open-file-btn"
            onClick={() => void handleOpenRealExcelFile()}
            className="h-6 px-2 text-[11px]"
          >
            <FolderOpen className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Open .xlsx</span>
          </Button>

          <Button
            type="button"
            variant={isDirty ? "primary" : "outline"}
            size="xs"
            data-testid="excel-save-file-btn"
            onClick={() => void handleSaveRealExcelFile()}
            className="h-6 px-2 text-[11px]"
          >
            <Save className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Save {fileExtLabel}</span>
          </Button>

          <Button
            type="button"
            variant={isLiveWebMode ? "primary" : "outline"}
            size="xs"
            aria-pressed={isLiveWebMode}
            onClick={handleToggleLiveWeb}
            className="h-6 px-2 text-[11px]"
          >
            <Globe className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Live Excel Web</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={handleOpenInExcelApp}
            className="h-6 px-2 text-[11px]"
          >
            <ExternalLink
              className="size-3"
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <span>Open in Excel App</span>
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Context"
                onClick={closeDocumentToContext}
                className="size-6"
              >
                <List className="size-3.5" strokeWidth={1.7} aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Environment &amp; Context</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Compact Productivity Ribbon Toolbar */}
      {saveConflict ? (
        <div
          role="alert"
          data-testid="excel-conflict-banner"
          className="flex items-center gap-2 border-b border-warn/30 bg-warn-soft px-3 py-1.5 text-[11px] text-warn"
        >
          <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">
            File changed on disk since you opened it.
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleReloadFromDisk()}
            className="h-6 px-2 text-[11px]"
          >
            Reload
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            onClick={() => void handleSaveRealExcelFile({ overwrite: true })}
            className="h-6 px-2 text-[11px]"
          >
            Overwrite
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-hairline bg-chrome px-3 py-1 text-[11px] text-muted-ink">
        <button
          type="button"
          onClick={() => {
            if (!activeSheet) return
            const def = getDefaultCellForSheet(activeSheet)
            setSelectedCellRef(def.ref)
            setFormulaBarValue(def.formula)
            formulaInputRef.current?.focus()
            toast(`Selected AutoSum cell ${def.ref} (${def.formula})`)
          }}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
        >
          <Sigma className="size-3" strokeWidth={1.7} aria-hidden="true" />
          <span>AutoSum</span>
        </button>

        <span className="h-3.5 w-px bg-hairline" aria-hidden="true" />

        <button
          type="button"
          data-testid="excel-add-row-btn"
          disabled={!activeSheet || isLiveWebMode}
          onClick={handleAddRow}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          <Rows3 className="size-3" aria-hidden="true" />
          <span>+ Row</span>
        </button>

        <button
          type="button"
          data-testid="excel-add-col-btn"
          disabled={!activeSheet || isLiveWebMode}
          onClick={handleAddColumn}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          <Columns3 className="size-3" aria-hidden="true" />
          <span>+ Col</span>
        </button>

        <span className="h-3.5 w-px bg-hairline" aria-hidden="true" />

        {/* Number Format Quick Toggles */}
        <div
          role="group"
          aria-label="Cell number format"
          className="inline-flex items-center gap-0.5 rounded border border-hairline bg-inset p-0.5 font-mono text-[10px]"
        >
          {(
            [
              { id: "currency", label: "$" },
              { id: "percent", label: "%" },
              { id: "number", label: "#" },
              { id: "auto", label: "Auto" },
            ] as const
          ).map((fmt) => {
            const active =
              fmt.id === "auto"
                ? !selectedCellFormat
                : selectedCellFormat === fmt.id
            return (
              <button
                key={fmt.id}
                type="button"
                disabled={!activeSheet || isLiveWebMode}
                onClick={() => handleApplyCellFormat(fmt.id)}
                className={cn(
                  "cursor-pointer rounded px-1.5 py-0.5 transition-colors disabled:opacity-40",
                  active
                    ? "bg-active font-semibold text-ink"
                    : "text-muted-ink hover:text-ink"
                )}
              >
                {fmt.label}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          data-testid="excel-export-csv-btn"
          disabled={!activeSheet}
          onClick={handleExportCsv}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink disabled:opacity-40"
        >
          <Download className="size-3" aria-hidden="true" />
          <span>CSV</span>
        </button>

        {/* Quick Row Filter */}
        {!isLiveWebMode && activeSheet && (
          <div className="relative ml-auto flex items-center">
            <Search
              className="pointer-events-none absolute left-2 size-3 text-faint"
              aria-hidden="true"
            />
            <input
              type="text"
              data-testid="excel-filter-input"
              aria-label="Filter rows"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="Filter rows..."
              className="h-6 w-32 rounded border border-hairline bg-inset pr-5 pl-6 text-[11px] text-ink outline-none placeholder:text-faint focus:w-44 focus:border-brand transition-[width]"
            />
            {filterQuery && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setFilterQuery("")}
                className="absolute right-1.5 cursor-pointer text-faint hover:text-ink"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Truncation Notice Banner (for very large workbooks >500 rows / >52 cols) */}
      {activeSheet?.truncated && !isLiveWebMode && (
        <div
          data-testid="excel-truncated-banner"
          className="flex items-center justify-between gap-2 border-b border-warn/30 bg-warn-soft px-3 py-1 text-[11px] text-warn"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
            <span>
              Previewing {activeSheet.rows.length} of{" "}
              {activeSheet.totalRows ?? activeSheet.rows.length} rows (
              {activeSheet.columns.length} of{" "}
              {activeSheet.totalColumns ?? activeSheet.columns.length} cols).
              Open in Excel App for the full workbook.
            </span>
          </span>
        </div>
      )}

      {/* Formula Bar (Name Box + fx + Editable Formula/Value Input) */}
      <form
        onSubmit={handleFormulaBarCommit}
        className="flex h-8 shrink-0 items-center border-b border-hairline bg-canvas text-xs"
      >
        <div
          data-testid="excel-name-box"
          className="grid h-full w-14 shrink-0 place-items-center border-r border-hairline bg-inset font-mono text-[11.5px] font-semibold text-ink tabular-nums"
        >
          {selectedCellRef}
        </div>
        <div
          aria-hidden="true"
          className="border-r border-hairline-soft px-2.5 font-serif text-xs text-muted-ink italic"
        >
          fx
        </div>
        <input
          ref={formulaInputRef}
          type="text"
          value={formulaBarValue}
          onChange={(event) => setFormulaBarValue(event.target.value)}
          onBlur={() => handleFormulaBarCommit()}
          aria-label="Excel formula bar"
          className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-[11.5px] text-brand-text outline-none placeholder:text-muted-ink"
        />
      </form>

      {/* Main Workbook Surface: Live Office Web Viewer OR Interactive Spreadsheet Grid */}
      {isLiveWebMode ? (
        <div
          data-testid="excel-live-web-viewer"
          className="flex min-h-0 flex-1 flex-col bg-canvas"
        >
          <form
            onSubmit={handleLoadEmbedUrl}
            className="flex flex-wrap items-center gap-2 border-b border-hairline bg-brand-softer px-3 py-2 text-xs"
          >
            <span className="font-medium text-brand-text">
              Microsoft Office Embed:
            </span>
            <input
              type="url"
              value={embedUrlInput}
              onChange={(event) => setEmbedUrlInput(event.target.value)}
              placeholder="Paste OneDrive, SharePoint, or public HTTPS .xlsx URL..."
              aria-label="Office Web Viewer URL"
              className="h-7 min-w-[160px] flex-1 rounded-sm border border-hairline bg-canvas px-2 font-mono text-[11px] text-ink outline-none focus:border-brand"
            />
            <Button type="submit" variant="primary" size="xs">
              Load live Excel
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setIsLiveWebMode(false)}
            >
              <Table2 className="size-3" strokeWidth={1.65} aria-hidden="true" />
              <span>Local workbook</span>
            </Button>
          </form>

          <div className="relative flex min-h-0 flex-1 flex-col">
            {activeEmbedSrc ? (
              <iframe
                title="Microsoft Excel Online Live Embed"
                src={activeEmbedSrc}
                referrerPolicy="no-referrer"
                className="min-h-0 w-full flex-1 border-0 bg-canvas"
              />
            ) : (
              <div
                data-testid="excel-live-web-empty"
                className="grid min-h-0 flex-1 place-items-center px-6 text-center text-xs text-muted-ink"
              >
                Paste a OneDrive, SharePoint, or public HTTPS .xlsx URL above to
                preview it with Microsoft Office Web Viewer.
              </div>
            )}
          </div>
        </div>
      ) : isLoadingFile && !activeSheet ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 bg-canvas text-xs text-muted-ink">
          <Loader2 className="size-4 animate-spin text-office-excel" aria-hidden="true" />
          <span>Loading Excel workbook...</span>
        </div>
      ) : (
        <div
          data-testid="excel-grid-scroll"
          className="min-h-0 flex-1 overflow-auto bg-canvas"
        >
          {activeSheet ? (
            <table
              data-testid={`excel-sheet-${activeSheet.id}`}
              className="w-max min-w-full border-collapse text-xs tabular-nums"
            >
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="sticky top-0 left-0 z-20 h-6 w-9 border border-hairline bg-inset text-center font-mono text-[10.5px] font-medium text-muted-ink"
                  />
                  {activeSheet.columns.map((col) => {
                    const isSorted = sortState?.col === col
                    return (
                      <th
                        key={col}
                        scope="col"
                        className={cn(
                          "sticky top-0 z-10 h-6 border border-hairline bg-inset px-1 text-center font-mono text-[11px] font-medium text-muted-ink",
                          col === "A"
                            ? "min-w-[152px]"
                            : col === "B"
                              ? "min-w-[132px]"
                              : "min-w-[92px]"
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => handleToggleSortColumn(col)}
                          title={`Sort column ${col}`}
                          className="inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded py-0.5 hover:bg-hover hover:text-ink"
                        >
                          <span>{col}</span>
                          {isSorted &&
                            (sortState.dir === "asc" ? (
                              <ArrowUpAZ
                                className="size-3 text-brand-text"
                                aria-hidden="true"
                              />
                            ) : (
                              <ArrowDownAZ
                                className="size-3 text-brand-text"
                                aria-hidden="true"
                              />
                            ))}
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const isHeader = Boolean(row.isHeader)
                  const isTotal = Boolean(row.isTotal)
                  return (
                    <tr
                      key={row.rowNumber}
                      data-row-number={row.rowNumber}
                      className={cn(
                        isHeader && "bg-brand-softer font-semibold text-ink",
                        isTotal && "bg-raised font-semibold text-ink"
                      )}
                    >
                      <td className="sticky left-0 z-10 h-7 w-9 border border-hairline bg-inset text-center font-mono text-[10.5px] text-muted-ink">
                        {row.rowNumber}
                      </td>
                      {activeSheet.columns.map((col, colIdx) => {
                        const cellRef = `${col}${row.rowNumber}`
                        const rawValue = row.cells[col]
                        const formula = row.formulas?.[col]
                        const format = row.formats?.[col]
                        const isSelected = selectedCellRef === cellRef
                        const isFocused = focusedCellRef === cellRef
                        const isNumeric =
                          typeof rawValue === "number" ||
                          format === "currency" ||
                          format === "percent" ||
                          format === "integer" ||
                          format === "number"
                        const formatted = formatExcelCellValue(rawValue, format)
                        const mergedInto = row.merged?.[col]
                        const isEditable =
                          !isHeader && !isTotal && !formula && !mergedInto

                        return (
                          <td
                            key={cellRef}
                            data-cell-ref={cellRef}
                            data-formula={formula}
                            {...(mergedInto
                              ? { "data-merged-into": mergedInto, title: `Merged into ${mergedInto}` }
                              : {})}
                            onClick={() => selectCell(col, row)}
                            onDoubleClick={() => {
                              if (!isEditable) {
                                selectCell(col, row)
                                formulaInputRef.current?.focus()
                              }
                            }}
                            className={cn(
                              "relative h-7 border border-hairline px-0 py-0 align-middle",
                              isHeader && "border-b-brand/50 px-2.5 text-ink",
                              isTotal &&
                                "border-t-brand/60 border-b-brand/60 px-2.5",
                              isSelected &&
                                "z-10 bg-brand-soft ring-2 ring-brand ring-inset"
                            )}
                          >
                            {isEditable ? (
                              <input
                                ref={(el) => {
                                  if (el) cellInputRefs.current.set(cellRef, el)
                                  else cellInputRefs.current.delete(cellRef)
                                }}
                                type="text"
                                aria-label={`Cell ${cellRef}`}
                                value={
                                  isFocused
                                    ? rawValue !== undefined
                                      ? String(rawValue)
                                      : ""
                                    : formatted
                                }
                                onFocus={() => {
                                  setFocusedCellRef(cellRef)
                                  selectCell(col, row)
                                }}
                                onBlur={() => setFocusedCellRef(null)}
                                onKeyDown={(e) =>
                                  handleCellKeyDown(e, colIdx, row.rowNumber)
                                }
                                onChange={(event) => {
                                  commitCellEdit(
                                    activeSheet.id,
                                    row.rowNumber,
                                    col,
                                    event.target.value
                                  )
                                }}
                                className={cn(
                                  "h-full w-full bg-transparent px-2.5 text-xs text-ink outline-none",
                                  isNumeric && "text-right font-mono tabular-nums"
                                )}
                              />
                            ) : (
                              <div
                                data-testid={`excel-cell-${cellRef}`}
                                title={
                                  formula
                                    ? `${formula} (double-click to edit in formula bar)`
                                    : "Double-click to edit in formula bar"
                                }
                                className={cn(
                                  "flex h-full w-full items-center whitespace-nowrap",
                                  !isHeader && !isTotal && "px-2.5",
                                  isNumeric &&
                                    "justify-end font-mono tabular-nums",
                                  formula && "text-brand-text"
                                )}
                              >
                                {formatted}
                              </div>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <div
              data-testid="excel-empty-state"
              className="grid h-full min-h-[160px] place-items-center px-6 text-center text-xs text-muted-ink"
            >
              No workbook open yet. Ask RayuCode to create a spreadsheet or use
              Open .xlsx.
            </div>
          )}
        </div>
      )}

      {/* Bottom Worksheet Tab Switcher */}
      <div
        role="tablist"
        aria-label="Workbook sheets"
        className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-t border-hairline bg-chrome px-2"
      >
        {sheets.map((sheet) => {
          const isActive = sheet.id === activeSheet?.id
          return (
            <button
              key={sheet.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleSwitchSheet(sheet.id)}
              className={cn(
                "h-6 cursor-pointer rounded-t-sm border-b-2 px-2.5 text-[11.5px] whitespace-nowrap transition-colors",
                isActive
                  ? "border-brand bg-canvas font-semibold text-brand-text"
                  : "border-transparent text-muted-ink hover:bg-hover hover:text-ink"
              )}
            >
              {sheet.name}
            </button>
          )
        })}

        <button
          type="button"
          aria-label="Add worksheet"
          onClick={handleAddWorksheet}
          className="ml-1 grid size-5 cursor-pointer place-items-center rounded text-muted-ink hover:bg-hover hover:text-ink"
        >
          <Plus className="size-3" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      {/* Excel Status Strip */}
      <div
        style={{
          backgroundColor: "var(--office-excel-soft)",
          color: "var(--office-excel)",
        }}
        className="flex h-6 shrink-0 items-center gap-4 border-t border-hairline px-3 font-mono text-[10.5px] font-medium tabular-nums"
      >
        <span>{isDirty ? "Modified" : "Ready"}</span>
        <span className="flex-1" />
        <span>Count: {statusSummary.count}</span>
        {statusSummary.avgLabel ? <span>{statusSummary.avgLabel}</span> : null}
        <span data-testid="excel-status-sum">{statusSummary.sumLabel}</span>
        <span>100%</span>
      </div>

      {/* Floating Ask RayuCode Chat Drawer in Full View */}
      {fullView && (
        <FloatingAskChat
          title="Ask RayuCode"
          contextLabel={fileName}
          contextKind="excel"
          messages={data?.browser.chatMessages ?? []}
          isSending={sendQuestionMutation.isPending}
          minimized={chatMinimized}
          onMinimizedChange={setChatMinimized}
          onSendMessage={(question: string) => {
            sendQuestionMutation.mutate(question)
          }}
        />
      )}
    </div>
  )
}
