import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { resetPreviewsCacheForTests } from "../api/previews-api"
import { ExcelPane, SlidePane, WordPane } from "../index"

function renderWithProviders(ui: React.ReactElement) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>
  )
}

const WORKBOOK = {
  fileName: "Budget.xlsx",
  filePath: "/abs/Budget.xlsx",
  mtimeMs: 1_700_000_000_000,
  sheets: [
    {
      id: "sheet_budget",
      name: "Budget",
      columns: ["A", "B", "C"],
      headers: { A: "Item", B: "Cost", C: "Note" },
      rows: [
        { rowNumber: 2, cells: { A: "Compute", B: 12, C: "" } },
        {
          rowNumber: 3,
          cells: { A: "Merged label", B: "", C: "" },
          merged: { B: "A3", C: "A3" },
        },
      ],
    },
  ],
}

describe("ExcelPane save (in-place patch + conflict)", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    resetPreviewsCacheForTests()
    useAppStore.setState({
      activeRightTab: "excel",
      liveExcelWorkbook: null,
      activeExcelFilePath: "/abs/Budget.xlsx",
    })
    vi.spyOn(ipcClient.office, "readExcel").mockResolvedValue(structuredClone(WORKBOOK))
  })
  afterEach(() => {
    useAppStore.setState({ activeExcelFilePath: null })
  })

  it("does not call the mock previews.updateExcelCell on edit", async () => {
    const mockSpy = vi.spyOn(ipcClient.previews, "updateExcelCell")
    renderWithProviders(<ExcelPane allowDemoFallback={false} />)
    const cell = await screen.findByLabelText("Cell B2")
    fireEvent.change(cell, { target: { value: "99" } })
    expect(mockSpy).not.toHaveBeenCalled()
  })

  it("renders merged non-master cells read-only", async () => {
    renderWithProviders(<ExcelPane allowDemoFallback={false} />)
    await screen.findByLabelText("Cell B2")
    expect(screen.queryByLabelText("Cell B3")).not.toBeInTheDocument()
    expect(document.querySelector('[data-cell-ref="B3"]')).toHaveAttribute(
      "data-merged-into",
      "A3"
    )
  })

  it("sends expectedMtimeMs and shows a conflict banner with Reload / Overwrite", async () => {
    const writeSpy = vi
      .spyOn(ipcClient.office, "writeExcel")
      .mockResolvedValueOnce({
        ok: false,
        conflict: true,
        filePath: "/abs/Budget.xlsx",
        sheetCount: 1,
        rowCount: 0,
      })
      .mockResolvedValueOnce({
        ok: true,
        filePath: "/abs/Budget.xlsx",
        sheetCount: 1,
        rowCount: 2,
        workbook: { ...WORKBOOK, mtimeMs: 1_700_000_005_000 },
      })

    renderWithProviders(<ExcelPane allowDemoFallback={false} />)
    const cell = await screen.findByLabelText("Cell B2")
    fireEvent.change(cell, { target: { value: "99" } })

    await act(async () => {
      fireEvent.click(screen.getByTestId("excel-save-file-btn"))
    })
    expect(writeSpy.mock.calls[0][0]).toMatchObject({
      filePath: "/abs/Budget.xlsx",
      expectedMtimeMs: WORKBOOK.mtimeMs,
    })
    const savedRow = writeSpy.mock.calls[0][0].sheets[0].rows.find((r) => r.rowNumber === 3)
    expect(savedRow?.merged).toEqual({ B: "A3", C: "A3" })

    const banner = await screen.findByTestId("excel-conflict-banner")
    expect(banner).toHaveTextContent("File changed on disk")

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Overwrite" }))
    })
    expect(writeSpy.mock.calls[1][0]).not.toHaveProperty("expectedMtimeMs")
    await waitFor(() =>
      expect(screen.queryByTestId("excel-conflict-banner")).not.toBeInTheDocument()
    )
  })
})

const WORD_DOC = {
  fileName: "Report.docx",
  filePath: "/abs/Report.docx",
  title: "Report",
  mtimeMs: 1_700_000_000_000,
  blocks: [{ id: "wb_1", type: "paragraph" as const, text: "Hello" }],
  stats: { words: 1, paragraphs: 1, headings: 0, tables: 0, pages: 1 },
}

describe("WordPane save conflict", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      activeRightTab: "word",
      liveWordDocument: null,
      activeWordFilePath: "/abs/Report.docx",
    })
  })
  afterEach(() => {
    useAppStore.setState({ activeWordFilePath: null })
  })

  it("sends expectedMtimeMs, shows the banner and reloads from disk", async () => {
    const readSpy = vi
      .spyOn(ipcClient.office, "readWord")
      .mockResolvedValue(structuredClone(WORD_DOC))
    const writeSpy = vi.spyOn(ipcClient.office, "writeWord").mockResolvedValueOnce({
      ok: false,
      conflict: true,
      filePath: "/abs/Report.docx",
      blockCount: 1,
      wordCount: 1,
    })

    renderWithProviders(<WordPane />)
    await screen.findByText("Hello")
    await act(async () => {
      fireEvent.click(screen.getByTestId("word-save-file-btn"))
    })
    expect(writeSpy.mock.calls[0][0]).toMatchObject({
      filePath: "/abs/Report.docx",
      expectedMtimeMs: WORD_DOC.mtimeMs,
    })
    expect(await screen.findByTestId("word-conflict-banner")).toHaveTextContent(
      "File changed on disk"
    )

    readSpy.mockResolvedValueOnce({
      ...structuredClone(WORD_DOC),
      mtimeMs: 1_700_000_009_000,
      blocks: [{ id: "wb_1", type: "paragraph", text: "Agent edit" }],
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reload" }))
    })
    expect(await screen.findByText("Agent edit")).toBeInTheDocument()
    expect(screen.queryByTestId("word-conflict-banner")).not.toBeInTheDocument()
  })
})

const DECK = {
  fileName: "Themed.pptx",
  filePath: "/abs/Themed.pptx",
  title: "Themed Deck",
  slideCount: 1,
  generatedBy: "external" as const,
  mtimeMs: 1_700_000_000_000,
  slides: [{ id: "pptx_slide_1", kicker: "Slide 1", title: "Themed Deck", body: "Intro" }],
}

describe("SlidePane save and open", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({ activeRightTab: "slide", slideDeck: null })
    vi.spyOn(ipcClient.office, "readPowerPoint").mockResolvedValue(structuredClone(DECK))
    useAppStore.getState().setActiveSlideFilePath("/abs/Themed.pptx")
  })
  afterEach(() => {
    useAppStore.setState({ activeSlideFilePath: null })
  })

  it("opens an unedited deck in PowerPoint without saving it", async () => {
    const createSpy = vi.spyOn(ipcClient.office, "createPowerPoint")
    const openSpy = vi
      .spyOn(ipcClient.native, "openInPowerPoint")
      .mockResolvedValue({ ok: true, filePath: "/abs/Themed.pptx" })
    renderWithProviders(<SlidePane />)
    expect(await screen.findByTestId("slide-external-notice")).toHaveTextContent(
      "original keeps its theme"
    )
    await act(async () => {
      fireEvent.pointerDown(screen.getByTestId("slide-open-trigger"), { button: 0, ctrlKey: false })
    })
    await act(async () => {
      fireEvent.click(await screen.findByTestId("open-in-powerpoint-item"))
    })
    expect(createSpy).not.toHaveBeenCalled()
    expect(openSpy.mock.calls[0][0]).toMatchObject({ filePath: "/abs/Themed.pptx" })
    expect(openSpy.mock.calls[0][0]).not.toHaveProperty("dirty")
  })

  it("saves with expectedMtimeMs and shows the conflict banner", async () => {
    const createSpy = vi.spyOn(ipcClient.office, "createPowerPoint").mockResolvedValueOnce({
      ok: false,
      conflict: true,
      filePath: "/abs/Themed.pptx",
      slideCount: 1,
    })
    const openSpy = vi.spyOn(ipcClient.native, "openInPowerPoint")
    renderWithProviders(<SlidePane />)
    await screen.findByTestId("slide-external-notice")
    act(() => {
      useAppStore.getState().updateSlide("pptx_slide_1", { title: "Edited" })
    })
    await act(async () => {
      fireEvent.pointerDown(screen.getByTestId("slide-open-trigger"), { button: 0, ctrlKey: false })
    })
    await act(async () => {
      fireEvent.click(await screen.findByTestId("open-in-powerpoint-item"))
    })
    expect(createSpy.mock.calls[0][0]).toMatchObject({
      filePath: "/abs/Themed.pptx",
      expectedMtimeMs: DECK.mtimeMs,
    })
    expect(openSpy).not.toHaveBeenCalled()
    expect(await screen.findByTestId("slide-conflict-banner")).toHaveTextContent(
      "File changed on disk"
    )
  })
})
