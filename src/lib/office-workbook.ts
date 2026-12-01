// Pure converters between Electron office-bridge workbook payloads and the
// renderer's Excel pane state. Shared by AppShell (cache hydration) and ExcelPane.

import {
  hydrateExcelSheetFormulas,
  type ExcelSheetData,
  type ExcelWorkbookState,
} from "@/features/previews"

import type {
  OfficeExcelSheetPayload,
  OfficeExcelWorkbookData,
} from "./ipc-client"

export function officeSheetsToExcelSheets(
  list: OfficeExcelSheetPayload[]
): ExcelSheetData[] {
  return list.map((sheet) =>
    hydrateExcelSheetFormulas({
      id: sheet.id,
      name: sheet.name,
      columns: sheet.columns,
      ...(sheet.truncated ? { truncated: true } : {}),
      ...(sheet.totalRows !== undefined ? { totalRows: sheet.totalRows } : {}),
      ...(sheet.totalColumns !== undefined
        ? { totalColumns: sheet.totalColumns }
        : {}),
      rows: [
        {
          rowNumber: 1,
          isHeader: true,
          cells: sheet.headers,
        },
        ...sheet.rows.map((r) => ({
          rowNumber: r.rowNumber,
          cells: r.cells,
          formulas: r.formulas,
          formats: r.formats,
          ...(r.merged ? { merged: r.merged } : {}),
          isTotal: r.isTotal,
        })),
      ],
    })
  )
}

export function officeWorkbookToPreviewState(
  workbook: OfficeExcelWorkbookData
): ExcelWorkbookState {
  const sheets = officeSheetsToExcelSheets(workbook.sheets)
  return {
    fileName: workbook.fileName,
    filePath: workbook.filePath,
    activeSheetId: sheets[0]?.id ?? "",
    selectedCellRef: "A1",
    selectedFormula: "",
    liveWebUrl: "",
    sheets,
  }
}
