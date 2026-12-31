export { basenameOf, cn } from "./cn";
export {
  buildAnnotatedDiffRows,
  classifyStructuredOutput,
  computeLineDiffFromStrings,
  extractApplyPatchPrimaryFile,
  extractDiffPreviewFromToolCall,
  parseDiffLinesFromText,
  type AnnotatedDiffRow,
  type AnnotatedDiffSpan,
  type ParsedDiffResult,
  type StructuredOutputKind,
} from "./diff-highlight";
export {
  isEditStepLabel,
  isEditToolName,
  resolveToolVisual,
  type ToolVisualCategory,
  type ToolVisualIconKind,
  type ToolVisualSpec,
} from "./tool-visuals";
export {
  classifyInlineCode,
  getFileColorClass,
  tokenizeCodeLine,
  type CodeSyntaxToken,
  type InlineCodeCategory,
} from "./file-icon-theme";
export {
  ALL_RECOGNIZED_FILE_EXTS,
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  isLocalFileLinkUrl,
  isRecognizedFilePath,
  KNOWN_EXTENSIONLESS_FILENAMES,
  parseFileLineTarget,
  parseFileReference,
  type FilePreviewCategory,
  type ParsedFileLineTarget,
  type ParsedFileReference,
  type PlainTextSegment,
} from "./file-preview-classifier";
export {
  layoutMermaidFlowchart,
  parseMermaidFlowchart,
  type FlowchartDirection,
  type LaidOutMermaidDiagram,
  type ParsedMermaidDiagram,
  type ParsedMermaidEdge,
  type ParsedMermaidNode,
  type ParsedMermaidSubgraph,
  type PositionedEdge,
  type PositionedNode,
  type PositionedSubgraph,
} from "./mermaid-flowchart";
export {
  MermaidDiagramSvg,
  type MermaidDiagramSvgProps,
} from "./MermaidDiagramSvg";
export { moveInStep } from "./move-in-step";
export {
  RayuProcessingMark,
  type RayuProcessingMarkProps,
} from "./RayuProcessingMark";
export { TechFileBadge, type TechFileBadgeProps } from "./TechFileBadge";
export {
  extractModelFallbackFromFrame,
  formatModelFallbackNotice,
  type ModelFallbackNoticePayload,
} from "./model-fallback";
export { readToolDurationMs, splitBatchOutputSections } from "./tool-telemetry";
export {
  extractFirstMermaidSource,
  splitStableMarkdownBlocks,
} from "./markdown-blocks";
export {
  createChatTurnReconciler,
  extractActiveEditorSelectionFromPrompt,
  nextHistorySlot,
  normalizePromptForDedup,
  reconcileChatTurns,
  shouldClearStaleLiveTurn,
  type ReconcilableTurnLike,
  type ReconcileChatTurnsInput,
  type StaleLiveTurnCheckInput,
} from "./reconcile-turns";
export { isLocalhostBrowserUrl, toOpenableLocalUrl } from "./local-url";
