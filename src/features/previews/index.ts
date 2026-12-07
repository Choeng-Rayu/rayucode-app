// Public barrel export for desktop/src/features/previews

export {
  PreviewsHost,
  type PreviewsHostProps,
} from "./components/previews-host"
export { BrowserPane, type BrowserPaneProps } from "./components/browser-pane"
export {
  FloatingAskChat,
  type FloatingAskChatProps,
} from "./components/floating-ask-chat"
export { ExcelPane, type ExcelPaneProps } from "./components/excel-pane"
export { WordPane, type WordPaneProps } from "./components/word-pane"
export {
  MarkdownPane,
  type MarkdownPaneProps,
} from "./components/markdown-pane"
export {
  SlidePane,
  type SlidePaneProps,
} from "./components/slide-pane"
export {
  DiagramPane,
  type DiagramPaneProps,
} from "./components/diagram-pane"
export { VideoPane, type VideoPaneProps } from "./components/video-pane"
export { AudioPane, type AudioPaneProps } from "./components/audio-pane"
export { ImagePane, type ImagePaneProps } from "./components/image-pane"
export { PdfPane, type PdfPaneProps } from "./components/pdf-pane"
export {
  DataTreePane,
  type DataTreePaneProps,
} from "./components/data-tree-pane"
export {
  NotebookPane,
  type NotebookPaneProps,
} from "./components/notebook-pane"

export {
  useBrowserBounds,
  type UseBrowserBoundsOptions,
  type UseBrowserBoundsResult,
} from "./hooks/use-browser-bounds"

export {
  evaluateExcelFormula,
  fetchPreviewsState,
  formatExcelCellValue,
  hydrateExcelSheetFormulas,
  openExcelInNativeApp,
  openMarkdownInVSCode,
  openUrlInSystemBrowser,
  openWordInNativeApp,
  parseNumericCellValue,
  previewsKeys,
  previewsQueryOptions,
  recalculateExcelSheet,
  sendBrowserQuestion,
  syncBrowserBounds,
  updateExcelCell,
  type FormulaCellLookup,
} from "./api/previews-api"

export {
  browserBoundsSchema,
  browserChatMessageSchema,
  browserDeviceModeSchema,
  browserEndpointMetricSchema,
  browserKpiSchema,
  browserPreviewStateSchema,
  browserQuestionInputSchema,
  browserTokenBurnPointSchema,
  excelCellFormatSchema,
  excelCellValueSchema,
  excelEmbedUrlSchema,
  excelRowDataSchema,
  excelSheetDataSchema,
  excelWorkbookStateSchema,
  markdownPreviewStateSchema,
  markdownSectionSchema,
  markdownViewModeSchema,
  previewTabKindSchema,
  previewsViewModelSchema,
  updateExcelCellInputSchema,
} from "./schemas"

export type {
  BrowserBounds,
  BrowserBoundsSyncPayload,
  BrowserChatMessage,
  BrowserDeviceMode,
  BrowserEndpointMetric,
  BrowserKpi,
  BrowserPreviewState,
  BrowserTokenBurnPoint,
  ExcelCellFormat,
  ExcelCellValue,
  ExcelRowData,
  ExcelSheetData,
  ExcelWorkbookState,
  MarkdownPreviewState,
  MarkdownSection,
  MarkdownViewMode,
  PreviewsViewModel,
  PreviewTabKind,
  UpdateExcelCellInput,
} from "./types"
