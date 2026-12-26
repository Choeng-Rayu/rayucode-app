// Public barrel export for desktop/src/features/inspector
export {
  ContextPanel,
  type ContextPanelProps,
} from "./components/context-panel"
export type { CodeViewerProps } from "./components/code-viewer"
export type { TerminalPanelProps } from "./components/terminal-panel"
export {
  DiffTabPanel,
  type DiffTabPanelProps,
} from "./components/diff-tab-panel"
export {
  FilesTabPanel,
  type FilesTabPanelProps,
} from "./components/files-tab-panel"
export {
  InspectorSidebar,
  type InspectorSidebarProps,
} from "./components/inspector-sidebar"

export {
  useCodeFile,
  useContextStats,
  useDiffDecisionMutation,
  useInspectorChanges,
  useInspectorState,
  usePrefetchCodeFile,
  useSaveCodeFile,
} from "./hooks/use-context-stats"

export {
  useHighlightedCodeLines,
  type UseHighlightedCodeOptions,
} from "./hooks/use-highlighted-code"

export {
  acceptInspectorDiff,
  codeFileQueryOptions,
  fetchCodeFile,
  fetchInspectorChanges,
  fetchInspectorState,
  inspectorChangesQueryOptions,
  inspectorKeys,
  inspectorStateQueryOptions,
  openFileInVSCode,
  rejectInspectorDiff,
  runInspectorTerminalCommand,
  saveCodeFile,
} from "./api/inspector-api"

export {
  inspectorChangesSummarySchema,
  inspectorCodeFileSchema,
  inspectorConnectorSchema,
  inspectorEnvironmentSchema,
  inspectorOutputSchema,
  inspectorTaskItemSchema,
  inspectorTerminalLineSchema,
  inspectorViewModelSchema,
  terminalCommandInputSchema,
  type TerminalCommandInput,
} from "./schemas"

export type {
  InspectorChangedFile,
  InspectorChangesState,
  InspectorChangesSummary,
  InspectorCodeFile,
  InspectorConnector,
  InspectorConnectorStatus,
  InspectorEnvironment,
  InspectorOutput,
  InspectorOutputKind,
  InspectorTaskItem,
  InspectorTerminalLine,
  InspectorViewModel,
  PreviewDocumentTab,
  SaveCodeFileResult,
} from "./types"
