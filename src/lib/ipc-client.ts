import type { AgentProfileItem, AgentRoleId, AgentsState } from "../../electron/shared/agents-state.js"
import type { SessionSlashRequest } from "../../electron/shared/session-slash-requests.js"
import type { ReconnectProgress } from "../../electron/shared/reconnect.js"
import {
  deriveWorkspaceFoldersFromFiles,
  type DroppedReference,
  type WorkspaceMention,
} from "../../electron/shared/composer-context.js"
// Comprehensive typed IPC client with Live Electron + RayuCode Harness SDK wiring
// Shared contract between Electron window.rayu.*, Vite browser preview, and Vitest

import {
  hasEnginePresentationDetail,
  mergeModelPickerDiscount,
  presentModelRoute,
} from "../../electron/shared/model-presentation.js"
import {
  normalizeTodoItems,
  sessionSourceToFilterGroup,
  type SessionTodoItem,
  type SwarmActivityModel,
} from "@rayu-dev/rayucode-session-core/client"
import {
  normalizeRustSwarmStatus,
  type SharedSwarmAgentKind,
  type SharedSwarmBoardKind,
  type SharedSwarmConflict,
  type SharedSwarmPlanProposal,
  type SharedSwarmToolIntent,
} from "@rayu-dev/rayucode-message-ui/swarm"
import type { MessageTurnNotice } from "@rayu-dev/rayucode-message-ui"

import { useAppStore } from "./app-store"
import { findMcpBlueprint, REAL_MCP_BLUEPRINTS } from "./mcp-registry"
import {
  detectRendererPlatform,
  normalizeWorkspacePathKey,
  stripTrailingSlashes,
} from "./platform-paths"

import {
  formatHarnessModelSpec,
  formatRelativeTimestamp,
  isTempDirectoryPath,
  mapHistoryMessagesToTurns,
  mapModelRoutesToOptions,
  mapSessionInfoToSummary,
  type HarnessHistoryMessageLike,
  type HarnessModelRouteLike,
  type HarnessSessionInfoLike,
} from "./harness-adapter"

export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | (string & {})

export type CommandCategory =
  | "session"
  | "model"
  | "quality"
  | "tools"
  | "runtime"
  | (string & {})

export type CommandDispatch =
  | { kind: "api_request"; req: string }
  | { kind: "runtime_command"; command: string }
  | { kind: "skill"; name: string }

/** Sent when the user quits while turns are running. */
export interface DesktopQuitPrompt {
  id: number
  sessionIds: string[]
  /** False when the shared engine finishes the work after the app closes. */
  stopsWork: boolean
  /** The app opens again by itself, to finish an update. */
  restarts?: boolean
}

export interface CommandDescriptor {
  name: string
  description: string
  category: CommandCategory
  arg_hint?: string
  requires_session?: boolean
  dispatch: CommandDispatch
}

export interface PermissionModeDescriptor {
  id: string
  label: string
  description: string
  is_default?: boolean
}

export interface FeatureFlagDescriptor {
  key: string
  enabled: boolean
  description: string
  requires_restart?: boolean
}

export type DesktopUpdateChannel = "stable" | "preview"

export type DesktopInstallMode =
  | "mac-app"
  | "linux-appimage"
  | "linux-targz"
  | "linux-deb"
  | "linux-rpm"
  | "win-nsis"
  | "win-portable"
  | "win-store"
  | "dev"

export type DesktopUpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "installing"
  | "error"

export interface DesktopUpdateState {
  status: DesktopUpdateStatus
  currentVersion: string
  latestVersion?: string
  releaseUrl?: string
  releaseNotesSummary?: string
  assetName?: string
  updateStrategy?:
    | "full"
    | "delta"
    | "app-asar"
    | "app-asar-delta"
    | "mac-bundle-patch"
  downloadedPath?: string
  downloadedBytes?: number
  totalBytes?: number
  progressPct?: number
  channel: DesktopUpdateChannel
  autoUpdateEnabled: boolean
  installMode: DesktopInstallMode
  canSelfInstall: boolean
  manualCommand?: string
  lastCheckedAt?: number
  dismissedVersion?: string
  error?: string
}

export interface AppVersionInfo {
  appVersion: string
  pinnedEngineVersion: string
  engineChannel?: "latest" | "pinned"
  bundledEngineVersion?: string
  managedEngineVersion?: string
  electronVersion: string
  nodeVersion: string
  platform: string
  arch: string
  isPackaged: boolean
}

export interface CapabilitiesPayload {
  commands: CommandDescriptor[]
  permission_modes: PermissionModeDescriptor[]
  features: FeatureFlagDescriptor[]
}

export type ConfigFieldKind =
  | "boolean"
  | "string"
  | "integer"
  | "number"
  | "enum"
  | "string_array"

export type ConfigApplyMode = "immediate" | "next_turn" | "restart_required"

export interface ConfigEnumOption {
  value: string
  label: string
}

export interface ConfigFieldSchema {
  key: string
  section: string
  label: string
  description: string
  kind: ConfigFieldKind
  options?: ConfigEnumOption[]
  default_value: unknown
  apply_mode: ConfigApplyMode
}

export interface ConfigStatePayload {
  path: string
  sections: string[]
  values: Record<string, unknown>
  schema: ConfigFieldSchema[]
}
export type PermissionModeId =
  | "default"
  | "acceptEdits"
  | "plan"
  | "fullManage"
  | "orchestrator"

export interface CompactAnswer {
  ok: boolean
  message?: string
  error?: string
  code?: string
  /** The engine will tell how the compaction ended. */
  outcomeFollows?: boolean
}

export interface SessionSummary {
  id: string
  title: string
  project: string
  workingDir?: string
  checkout: string
  branch: string
  updatedAt: string
  updatedAtMs?: number
  status?: string
  /** The chat that started this one for an agent. */
  parentSessionId?: string
  /** How the agent is doing, or how it ended. */
  agentStatus?: string
  activeProducts?: ("cli" | "desktop" | "vscode")[]
  connection?: "local" | "cloud"
  saved?: boolean
  archived?: boolean
  source?: string
  externalSessionId?: string
  externalPath?: string
  externalProjectName?: string
  imported?: boolean
  syncStale?: boolean
  modelId: string
  modelLabel: string
  effort: ReasoningEffort
  permissionMode: PermissionModeId
  kvWarmPct: number
  creditsUsed: number
}

export interface ProjectGroupSessionItem {
  id: string
  title: string
  route?: string
  workingDir?: string
  updatedAtMs?: number
  updatedAt?: string
  activeProducts?: ("cli" | "desktop" | "vscode")[]
  connection?: "local" | "cloud"
  saved?: boolean
  source?: string
  externalSessionId?: string
  externalPath?: string
  externalProjectName?: string
  imported?: boolean
  syncStale?: boolean
}

export interface ProjectGroup {
  id: string
  name: string
  path: string
  expanded: boolean
  sessions: ProjectGroupSessionItem[]
}

export type ProjectIconColor =
  | "folder"
  | "brand"
  | "info"
  | "type"
  | "num"
  | "danger"

export interface SidebarProjectMeta {
  id: string
  name: string
  folders: string[]
  iconKind: "icon" | "emoji"
  iconValue: string
  iconColor: ProjectIconColor
  pinned?: boolean
  sectionId?: string | null
  gitRemote?: string
  updatedAt: number
}

export interface SidebarSectionItem {
  id: string
  name: string
  collapsed?: boolean
}

export interface SidebarState {
  projects: SidebarProjectMeta[]
  sections: SidebarSectionItem[]
  pinnedChatIds: string[]
  archivedChatIds: string[]
  organizeBy: "project" | "connection" | "flat"
  sortBy: "updated" | "manual"
  showProjectChatsInRecents: boolean
  manualProjectOrder: string[]
  collapsedProjectIds?: string[]
  hiddenProjectPaths?: string[]
}

export interface GettingStartedItem {
  id: string
  label: string
  completed: boolean
  badge?:
    | "claude"
    | "notifications"
    | "daily"
    | "github"
    | "linear"
    | "gdrive"
    | "telegram"
    | "browser"
    | "sheet"
    | "markdown"
    | "swarm"
}

export interface ModelOption {
  id: string
  label: string
  subtitle?: string
  provider: string
  apiMethod?: string
  recommended?: boolean
  available?: boolean
  unavailableReason?: string
  supportedEfforts?: string[]
  defaultEffort?: string
  contextWindow?: number
  accessMode?: string
  accessStatus?: string
  requestUrl?: string
  requiresPolicy?: boolean
  policyVersion?: number
  policyTitle?: string
}

export interface PermissionModeOption {
  id: PermissionModeId
  label: string
  description: string
  isDefault?: boolean
  iconName: "lock" | "shield-outline" | "eye" | "shield-alert" | "swarm"
}

export interface StepDiffLine {
  kind: "hunk" | "context" | "add" | "del"
  lineNumber?: number | null
  oldLine?: number
  newLine?: number
  mark?: string
  text: string
  filePath?: string
}

export interface ShellCommandStep {
  id: string
  kind: "command"
  command: string
  displayCommand: string
  output: string
  exitCode: number
  statusLabel: string
  isFailed?: boolean
  isMono?: boolean
  toolName?: string
  intent?: string
  durationMs?: number
  filePath?: string
  additions?: number
  deletions?: number
  diffLines?: StepDiffLine[]
}

export interface FileReadStep {
  durationMs?: number
  id: string
  kind: "read"
  label: string
  files: Array<{ file: string; path: string; line: number; rangeLabel: string }>
  toolName?: string
  additions?: number
  deletions?: number
  diffLines?: StepDiffLine[]
}

export interface ListStep {
  durationMs?: number
  id: string
  kind: "list" | "search" | "previews"
  text: string
  highlight?: string
  previews?: Array<{
    id: string
    kind: "browser" | "excel" | "markdown" | "slide" | "word"
    badge: string
    label: string
    pillLabel: string
    filePath?: string
  }>
}

export type TraceStepItem = ShellCommandStep | FileReadStep | ListStep

export interface TraceGroup {
  id: string
  title: string
  steps: TraceStepItem[]
}

export type TraceTimelineItem =
  | { type: "reasoning"; id: string; text: string }
  | { type: "note"; id: string; text: string }
  | { type: "group"; group: TraceGroup }

export interface TurnOutputArtifact {
  kind: "slide" | "excel" | "word" | "markdown"
  title: string
  subtitle: string
  pillLabel: string
  filePath?: string
}

export interface InlineDiffHunkLine {
  lineNumber: number | null
  type: "hunk" | "ctx" | "add" | "del"
  mark: string
  content: string
}

export interface InlineDiffCardData {
  id: string
  file: string
  additions: number
  deletions: number
  ownerBadge?: string
  hint: string
  accepted?: boolean
  rejected?: boolean
  lines: InlineDiffHunkLine[]
}

export interface GitCommitSummary {
  hash: string
  message: string
  author: string
  relativeTime: string
}

export interface PromptImageAttachment {
  name: string
  mediaType: string
  dataUrl: string
}

export function parseImageDataUrl(
  dataUrl: string
): [string, string] | null {
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl.trim())
  if (!match) return null
  const mediaType = match[1].trim().toLowerCase()
  const base64 = match[2].trim()
  if (!mediaType || !base64) return null
  return [mediaType, base64]
}

export type MessageOrigin =
  | "user_typed"
  | "user_attachment"
  | "assistant_model"
  | "engine_internal"
  | "tool_output"
  | "legacy_unknown"

export type MessageVisibility = "visible" | "hidden" | "shown" | "collapsed"

export type TurnAttemptReason =
  | "initial"
  | "retry_error"
  | "reassess_refusal"
  | "user_regenerate"

export type TurnOutcome =
  | "answered"
  | "answered_partial"
  | "declined"
  | "failed"
  | "cancelled"
  | "timed_out"

export interface TurnAttempt {
  id: string
  reason: TurnAttemptReason
  status: TurnOutcome
  answerText: string
  stopReason?: string | null
}

export interface HiddenInternalMessage {
  origin: MessageOrigin
  visibility: MessageVisibility
  content: string
}

export interface ExecutionTurn {
  id: string
  sessionId: string
  compactedNotice?: string
  modelFallbackNotice?: string
  turnNotice?: MessageTurnNotice
  userRefFiles?: string
  userImages?: PromptImageAttachment[]
  userPrompt: string
  userMeta?: string
  baseHistoryTurnCount?: number
  workedDuration: string
  startedAtMs?: number
  isLive?: boolean
  notes: string[]
  groups: TraceGroup[]
  timeline?: TraceTimelineItem[]
  activeToolStatus?: string | null
  connectionPhaseLabel?: string | null
  outputArtifact?: TurnOutputArtifact
  swarmActivity?: SwarmActivityModel
  answerIntro: string
  answerSummaryTitle?: string
  answerBullets: Array<{
    id: string
    title: string
    body: string
    citations: Array<{
      label: string
      kind: "code" | "excel" | "word" | "markdown" | "browser" | "slide"
      file: string
      line?: number
    }>
  }>
  diffCard: InlineDiffCardData
  timestamp: string
  credits: string
  creditsExact?: string
  kvCachePct: number
  kvCacheMissReason?: string
  pinned?: boolean
  outcome?: TurnOutcome
  attempts?: TurnAttempt[]
  finalAttemptId?: string | null
  hiddenInternalMessages?: HiddenInternalMessage[]
  sourceEndMessageIndex?: number
  sourceEndMessageId?: string
}

export interface ContextDetailBreakdown {
  id: string
  label: string
  tokensLabel: string
  pctLabel: string
  colorClass: string
  dotted?: boolean
  items?: Array<{ key: string; tokens: string }>
}

export interface InspectorState {
  environment: {
    host: string
    project: string
    path: string
    branch: string
  }
  context: {
    usedPctLabel: string
    tokensSummary: string
    rows: ContextDetailBreakdown[]
    bufferRow: ContextDetailBreakdown
    freeRow: ContextDetailBreakdown
    disclosures: Array<{
      id: string
      label: string
      count: number
      items: string[]
    }>
  }
  connectors: Array<{
    id: string
    glyph: string
    name: string
    status?: "Reconnect" | "Linked" | "Disabled"
    primary: boolean
  }>
  outputs: Array<{
    id: string
    kind: "browser" | "markdown" | "excel" | "slide" | "word"
    label: string
    pillLabel: string
    filePath?: string
  }>
  changesSummary: {
    additions: number
    deletions: number
    changedFilesCount: number
  }
  codeFiles: Record<
    string,
    {
      pill: string
      path: string
      language: string
      startLine: number
      lines: string[]
    }
  >
  terminalLines: Array<{
    id: string
    prompt?: string
    command?: string
    output?: string
    isOk?: boolean
  }>
}

export interface ExcelCell {
  ref: string
  raw: string
  formula?: string
  computed: string | number
  isNumeric?: boolean
  isTotal?: boolean
}

export interface OfficeExcelRowData {
  rowNumber: number
  cells: Record<string, string | number>
  formulas?: Record<string, string>
  formats?: Record<string, "currency" | "percent" | "number" | "text">
  types?: Record<string, "date" | "boolean" | "richText" | "hyperlink">
  merged?: Record<string, string>
  isHeader?: boolean
  isTotal?: boolean
}

export interface OfficeExcelSheetPayload {
  id: string
  name: string
  columns: string[]
  headers: Record<string, string>
  rows: OfficeExcelRowData[]
  merges?: string[]
  truncated?: boolean
  totalRows?: number
  totalColumns?: number
}

export interface OfficeExcelWorkbookData {
  fileName: string
  filePath: string
  sheets: OfficeExcelSheetPayload[]
  mtimeMs?: number
}

export type OfficeExcelWorkbookPayload = OfficeExcelWorkbookData

export type MediaAssetCategory = "video" | "audio" | "image" | "pdf"

export interface MediaAssetDescriptor {
  token: string
  mediaUrl: string
  filePath: string
  fileName: string
  ext: string
  mime: string
  category: MediaAssetCategory
  sizeBytes: number
  modifiedAt: string
  textContent?: string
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
  /** "rayucode" when the deck was generated by RayuCode, otherwise "external". */
  generatedBy?: "rayucode" | "external"
  /** File modification time when read, used for save conflict detection. */
  mtimeMs?: number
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

export interface OfficeMarkdownPayload {
  fileName: string
  filePath: string
  content: string
  mtimeMs?: number
  truncated?: boolean
}

export interface InstructionFilePayload {
  path: string
  label: string
  scope: "project" | "global"
  exists: boolean
  content: string
  mtimeMs?: number
  saved?: boolean
}

export interface GitSyncActionResult {
  ok: boolean
  branch: string
  remote?: string | null
  output?: string
  error?: string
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
  /** File modification time when read, used for save conflict detection. */
  mtimeMs?: number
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

export type DesktopArtifactEvent =
  | {
      kind: "slide"
      sessionId?: string
      title: string
      filePath: string
      slides: Array<{
        id?: string
        kicker?: string
        title: string
        subtitle?: string
        body: string
        bullets?: string[]
        metrics?: Array<{ label: string; value: string; note?: string }>
        notes?: string
        layout?: "cover" | "scorecard" | "bullets"
      }>
    }
  | {
      kind: "excel"
      sessionId?: string
      workbook: OfficeExcelWorkbookPayload
    }
  | {
      kind: "word"
      sessionId?: string
      document: OfficeWordDocumentPayload
    }

export interface ExcelSheetData {
  id: string
  name: string
  columns: string[]
  rows: Array<{
    rowNumber: number
    isTotal?: boolean
    cells: Record<string, string | number>
    formulas?: Record<string, string>
  }>
}

export interface PreviewsState {
  browser: {
    url: string
    title: string
    zoom: number
    deviceMode: "desktop" | "mobile"
    kpis: Array<{ label: string; value: string; delta: string }>
    chatMessages: Array<{ id: string; sender: "user" | "agent"; text: string }>
  }
  excel: {
    fileName: string
    filePath: string
    activeSheetId: string
    selectedCellRef: string
    selectedFormula: string
    liveWebUrl: string
    sheets: ExcelSheetData[]
  }
  markdown: {
    fileName: string
    filePath: string
    rawContent: string
    sections: Array<{ id: string; title: string }>
  }
}

export interface SwarmAgent {
  id: string
  name: string
  role: string
  worktree: string
  state:
    | "coordinating"
    | "running"
    | "completed"
    | "paused"
    | "stopped"
    | "blocked"
    | "failed"
  task: string
  model: string
  laneProgressLabel: string
  duration: string
  reportsTo?: string
  todoLane: Array<{
    id: string
    text: string
    status: "done" | "now" | "pending"
    toolIntents?: SharedSwarmToolIntent[]
  }>
  commands: ShellCommandStep[]
  readFiles?: string[]
  note?: string
  kind?: SharedSwarmAgentKind
  parentId?: string
  prompt?: string
  livePhase?: string
  activeToolName?: string
  activeToolIntent?: string
  toolIntents?: SharedSwarmToolIntent[]
  elapsedSecs?: number
  startedAtMs?: number
  outputTokens?: number
  outputTps?: number
  contextTokens?: number
  contextLimit?: number
  stalledSecs?: number
  pendingAttention?: string
  waitReason?: string
  completionReport?: string
  effort?: string
  isCoordinator?: boolean
  sessionId?: string
  branch?: string
  worktreePath?: string
  outputTail?: string
  canSalvage?: boolean
  canResume?: boolean
}

export interface SwarmSummary {
  swarmId: string
  title: string
  memberCount: number
}

export interface SwarmBoardMessage {
  id: string
  time: string
  from: string
  to: string
  text: string
  tag: string
  isOk?: boolean
  kind?: SharedSwarmBoardKind
  seq?: number
  fromId?: string
  toId?: string
  tldr?: string
  channel?: string
  timestampMs?: number
}

export interface SwarmPlanScope {
  id: string
  scopeLabel: string
  ownerRoute: string
  description: string
  statusTag: string
  isOk?: boolean
}

export interface SwarmWorktree {
  id: string
  label: string
  branch: string
  owner: string
  file: string
  path?: string
  additions: number
  deletions: number
}

export interface SwarmState {
  swarmId: string
  title: string
  planVersion: string
  credits?: string
  kvCachePct?: number
  conflictCount?: number
  conflicts?: SharedSwarmConflict[]
  pendingProposals?: SharedSwarmPlanProposal[]
  swarms?: SwarmSummary[]
  agents: SwarmAgent[]
  messages: SwarmBoardMessage[]
  planScopes: SwarmPlanScope[]
  worktrees: SwarmWorktree[]
  available?: boolean
  unavailableReason?: string
  updatedAtMs?: number
}

export interface OvernightRun {
  id: string
  title: string
  status: "Running" | "Cancelling" | "Paused" | "Completed" | "Cancelled" | "Failed"
  host: string
  repo?: string
  workingDir?: string
  maxAgents: string
  duration: string
  wakeTime: string
  handoffTime: string
  taskCardsCount: number
  validationsGreen: number
  eventLog: string[]
  reviewAvailable?: boolean
}

export interface AutomationSchedule {
  id: string
  title: string
  modeBadge: "Default" | "Plan" | "Auto-edit" | "Full Manage"
  cronSummary: string
  repo: string
  workingDir?: string
  description: string
  enabled: boolean
  prompt?: string
  recurrenceKind?: "once" | "cron" | "interval"
  cronExpr?: string
  everyMinutes?: number
  nextRunAt?: string | null
  lastRunAt?: string | null
  lastStatus?: string | null
  lastSessionId?: string | null
  lastError?: string | null
}

export interface AmbientApprovalItem {
  id: string
  toolName: string
  summary: string
  description?: string
  sessionId?: string | null
  requestedAt?: string | null
  riskLevel?: string | null
}

export interface CreateScheduleInput {
  title: string
  prompt: string
  recurrenceKind: "once" | "cron" | "interval"
  wakeInMinutes?: number
  wakeAt?: string
  cronExpr?: string
  everyMinutes?: number
  workingDir?: string
  permissionMode?: "Default" | "Plan" | "Auto-edit" | "Full Manage"
  enabled?: boolean
}

export interface OvernightReviewResult {
  runId: string
  markdown: string
  html?: string
  path?: string
}

export interface MorningHandoffReport {
  id: string
  title: string
  status: "Completed" | "Cancelled" | "Failed"
  timestamp: string
  testsSummary: string
  credits: string
  kvWarmPct: number
  actionLabel: string
  targetRoute: "changes" | "workspace"
}

export interface AutomationsState {
  running: OvernightRun[]
  schedules: AutomationSchedule[]
  reports: MorningHandoffReport[]
  ambientEnabled?: boolean
  ambientApprovals?: AmbientApprovalItem[]
  available?: boolean
  unavailableReason?: string
}

export interface PluginCatalogItem {
  id: string
  name: string
  description: string
  category: "featured" | "popular" | "noteworthy" | "business"
  heroDescription?: string
  installed: boolean
  infoOnly?: boolean
  infoToast?: string
  searchKeywords: string
  mcpServerId?: string
  sourcePath?: string
  scope?: "global" | "workspace"
  transport?: "stdio" | "url"
  type?: string
  command?: string
  args?: string[]
  url?: string
  headers?: Record<string, string>
  headerKeys?: string[]
  envKeys?: string[]
  timeout?: number
  revision?: string
  isCustomMcp?: boolean
  liveConnected?: boolean
  liveStatus?: "connected" | "disconnected" | "disabled"
  liveToolCount?: number
  liveError?: string | null
}

export interface SkillItem {
  id: string
  name: string
  scope: string
  tokens: string
  description: string
  enabled: boolean
}

export interface MemoryFileItem {
  id: string
  path: string
  filePath?: string
  scope?: "project" | "global"
  tokens: string
  updatedAt: string
  preview: string
}

export interface MemoryGraphItem {
  id: string
  scope: string
  category: string
  content: string
  tags: string[]
  confidence?: number
  updatedAt: string
  tokens: string
}

export interface EndorsedSkillItem {
  name: string
  description: string
  category: string
  source: string
  install?: string
  installed: boolean
}

export interface PluginsState {
  featuredId: string
  plugins: PluginCatalogItem[]
  skills: SkillItem[]
  endorsedSkills?: EndorsedSkillItem[]
  memories: MemoryFileItem[]
  memoryGraph?: MemoryGraphItem[]
  memoryEnabled?: boolean
  memoryJevProvider?: boolean
  mcpConfigErrors?: Array<{
    filePath: string
    scope: "global" | "workspace"
    message: string
  }>
  revisions?: Record<string, string>
  lastWriteStatus?: {
    diskSaved: boolean
    daemonReloaded: boolean
    reloadError?: string
  }
}

export interface ChangedFileDiff {
  id: string
  path: string
  previousPath?: string
  additions: number
  deletions: number
  deleted?: boolean
  ownerBadge: string
  hint: string
  accepted?: boolean
  rejected?: boolean
  staged?: boolean
  diffLoaded?: boolean
  lines: InlineDiffHunkLine[]
}

export interface ChangesState {
  isGitRepo?: boolean
  branch: string
  upstream?: string | null
  remoteName?: string | null
  hasRemote?: boolean
  ahead?: number
  behind?: number
  pullRequestBase?: string
  aheadOfPullRequestBase?: number
  totalChangedFiles?: number
  truncatedDiffCount?: number
  totalAdditions: number
  totalDeletions: number
  files: ChangedFileDiff[]
}

export type FileChangeKind = "created" | "modified" | "deleted" | "renamed"
export type FileChangeStatus = "pending" | "kept" | "undone"
export type FileChangeActionKind =
  | "keep"
  | "undo"
  | "redo"
  | "keep_all"
  | "undo_all"
  | "redo_all"

export interface FileChangeHunk {
  old_start: number
  old_lines: number
  new_start: number
  new_lines: number
  header: string
  lines: string[]
}

export interface FileChangeEntrySummary {
  path: string
  display_path: string
  old_path?: string
  kind: FileChangeKind
  status: FileChangeStatus
  additions: number
  deletions: number
  changed_in_latest_turn: boolean
  turn_id: number
  edit_count: number
  is_binary: boolean
  undoable: boolean
  can_redo: boolean
  preview_hunks?: FileChangeHunk[]
  preview_truncated?: boolean
  updated_at_ms: number
}

export interface FileChangesSnapshot {
  session_id: string
  latest_turn_id: number
  total_pending_files: number
  total_additions: number
  total_deletions: number
  files: FileChangeEntrySummary[]
}

export interface FileChangeDiffPayload {
  path: string
  display_path: string
  old_path?: string
  kind: FileChangeKind
  status: FileChangeStatus
  additions: number
  deletions: number
  is_binary: boolean
  original_content: string
  modified_content: string
  unified_diff: string
  hunks: FileChangeHunk[]
}

export interface FileChangeConflict {
  path: string
  display_path: string
  reason: string
}

export interface FileChangeActionResponse {
  ok: boolean
  message: string
  conflicts: FileChangeConflict[]
  snapshot: FileChangesSnapshot
}

export interface TelegramApprovalItem {
  id: string
  toolBadge: string
  commandOrSummary: string
  requestedBy: string
  timeAgo: string
  status: "pending" | "approved" | "denied"
}

export interface TelegramEligibleSession {
  id: string
  title: string
  cwd: string
  attached: boolean
  status: string
  product?: "cli" | "desktop" | "vscode" | null
  updatedAt?: number
}

export interface TelegramState {
  mode: "connected" | "hosted" | "byo"
  connectedBotHandle: string
  chatId: string
  drivingSession: string
  mediaDelivery: string
  authPath: string
  pairingCommand: string
  pairingLink: string
  remoteUninstallEnabled: boolean
  approvals: TelegramApprovalItem[]
  commands: Array<{ command: string; description: string }>
  linked?: boolean
  configured?: boolean
  expired?: boolean
  statusLabel?: string
  bridgeMode?: "hosted" | "botfather" | null
  daemonConnected?: boolean
  bridgeRunning?: boolean
  bridgeWarning?: string | null
  qrSize?: number | null
  qrPath?: string | null
  pendingUntil?: number | null
  daemonError?: string | null
  lastError?: string | null
  eligibleSessions?: TelegramEligibleSession[]
}

export type { AgentProfileItem, AgentRoleId, AgentsRouteOption, AgentsState } from "../../electron/shared/agents-state.js"

export interface SettingsState {
  account: {
    name: string
    username: string
    email: string
    plan: string
    ageRange: string
    builderProfile: string
    streakDays: number
    sessionsCompleted: number
    kvSavingsPct: string
  }
  usage: {
    planName: string
    monthlyCreditsAllowance: number
    monthlyCreditsRemaining: number
    fiveHourCap: number
    fiveHourLeft: number
    weeklyCap: number
    weeklyLeft: number
    useAllCredits: boolean
    paygCredits: number
  }
  preferences: {
    notificationsEnabled: boolean
    voiceModel: string
    autoCompactContext: boolean
    showMiniPet: boolean
    defaultPermissionMode: PermissionModeId
    autoUpdateEngine?: boolean
    codeFont?: "JetBrains Mono" | "SF Mono" | "Berkeley Mono"
    fontScale?: "compact" | "default" | "large"
    reduceMotion?: boolean
  }
}

export interface DaemonEngineUpdateStatus {
  state:
    | "idle"
    | "checking"
    | "downloading"
    | "verifying"
    | "extracting"
    | "installing"
    | "restarting"
    | "up_to_date"
    | "updated"
    | "pending_restart"
    | "error"
  currentVersion?: string
  latestVersion?: string
  percent?: number
  downloadedBytes?: number
  totalBytes?: number
  message?: string
  error?: string
  checkedAt?: number
}

export interface DesktopEngineUpdateResult {
  checked: boolean
  updated: boolean
  restarted: boolean
  deferred: boolean
  currentVersion?: string
  latestVersion?: string
  message: string
  error?: string
  status: DaemonStatus & { mode?: "live" | "demo" }
}

export interface DaemonStatus {
  reconnect?: ReconnectProgress
  connected: boolean
  reconnecting: boolean
  socketPath: string
  version: string
  latencyMs: number
  lastError?: string | null
  engineSource?: "env" | "dev" | "managed" | "bundled" | "local"
  managedEngineVersion?: string
  engineUpdate?: DaemonEngineUpdateStatus
}

// ============================================================================
// Realistic Prototype Mock State (1:1 with prototype/*.html & prototype/js/app.js)
// ============================================================================

// Engine-derived effort ladders (aligned 1:1 with crates/rayucode-provider-core/src/reasoning.rs
// & crates/rayucode-provider-core/src/anthropic.rs, minus TUI-only `swarm` sentinel).
const RAYU_FALLBACK_EFFORTS: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]
const ANTHROPIC_FULL_FALLBACK_EFFORTS: readonly string[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]
const ANTHROPIC_NO_XHIGH_FALLBACK_EFFORTS: readonly string[] = [
  "none",
  "low",
  "medium",
  "high",
  "max",
]
const OPENAI_FALLBACK_EFFORTS: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]
const OPENAI_PRO_FALLBACK_EFFORTS: readonly string[] = [
  "medium",
  "high",
  "xhigh",
]
const DEEPSEEK_FALLBACK_EFFORTS: readonly string[] = [
  "none",
  "low",
  "medium",
  "high",
  "max",
]
const OPENROUTER_FALLBACK_EFFORTS: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]

const MOCK_MODELS: ModelOption[] = [
  {
    id: "default",
    label: "Default",
    subtitle: "Recommended set of models",
    provider: "rayu",
    apiMethod: "rayu",
    recommended: true,
    supportedEfforts: [...RAYU_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...ANTHROPIC_FULL_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "claude-opus-5",
    label: "Claude Opus 5",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...ANTHROPIC_FULL_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "claude-fable-5-1",
    label: "Claude Fable 5.1",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...ANTHROPIC_FULL_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...ANTHROPIC_FULL_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...ANTHROPIC_NO_XHIGH_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    provider: "rayu",
    apiMethod: "rayu",
  },
  {
    id: "gpt-5.6-sol",
    label: "GPT-5.6 Sol",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "gpt-5.6-pro",
    label: "GPT-5.6 Pro",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_PRO_FALLBACK_EFFORTS],
    defaultEffort: "high",
  },
  {
    id: "gpt-5.6-terra",
    label: "GPT-5.6 Terra",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "gpt-5.6-luna",
    label: "GPT-5.6 Luna",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro",
    provider: "rayu",
    apiMethod: "rayu",
  },
  {
    id: "gemini-3-flash",
    label: "Gemini 3 Flash",
    provider: "rayu",
    apiMethod: "rayu",
  },
  {
    id: "deepseek-v4-flash",
    label: "DeepSeek V4 Flash",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...DEEPSEEK_FALLBACK_EFFORTS],
    defaultEffort: "high",
  },
  {
    id: "kimi-k2.5",
    label: "Kimi K2.5",
    provider: "rayu",
    apiMethod: "rayu",
  },
  {
    id: "gpt-oss-120b",
    label: "GPT-OSS 120B",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENROUTER_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
  {
    id: "minimax-m2.7",
    label: "MiniMax M2.7",
    provider: "rayu",
    apiMethod: "rayu",
  },
  {
    id: "GLM-5.1",
    label: "GLM-5.1",
    provider: "rayu",
    apiMethod: "rayu",
    supportedEfforts: [...OPENAI_FALLBACK_EFFORTS],
    defaultEffort: "low",
  },
]

const MOCK_PERMISSION_MODES: PermissionModeOption[] = [
  {
    id: "default",
    label: "Ask",
    description: "Ask before running tools that change anything.",
    isDefault: true,
    iconName: "lock",
  },
  {
    id: "acceptEdits",
    label: "Auto-edit",
    description: "Apply file edits without asking. Still asks for commands.",
    iconName: "shield-outline",
  },
  {
    id: "plan",
    label: "Plan",
    description: "Investigate and write a plan without asking. Never changes your code.",
    iconName: "eye",
  },
  {
    id: "fullManage",
    label: "Full Manage",
    description: "Run all non-interactive tools without asking.",
    iconName: "shield-alert",
  },
  {
    id: "orchestrator",
    label: "Orchestrator",
    description: "Full access for delegated workers; the main agent only coordinates.",
    iconName: "swarm",
  },
]

let mockSessions: SessionSummary[] = [
  {
    id: "ses_retire_cache",
    title: "Retire legacy session cache",
    project: "rayucode-v2",
    checkout: "Local Checkout",
    branch: "feat/retire-session-cache",
    updatedAt: "2m ago",
    modelId: "claude-opus-5-5",
    modelLabel: "Claude Opus 5.5",
    effort: "Medium",
    permissionMode: "default",
    kvWarmPct: 94,
    creditsUsed: 0.42,
  },
  {
    id: "ses_model_picker",
    title: "VS Code: model picker refresh",
    project: "rayucode-v2",
    checkout: "Local Checkout",
    branch: "main",
    updatedAt: "18m ago",
    modelId: "claude-sonnet-5",
    modelLabel: "Claude Sonnet 5",
    effort: "Medium",
    permissionMode: "acceptEdits",
    kvWarmPct: 91,
    creditsUsed: 0.28,
  },
  {
    id: "ses_q4_excel",
    title: "Q4 token cost spreadsheet",
    project: "specs-and-docs",
    checkout: "Local Checkout",
    branch: "main",
    updatedAt: "1h ago",
    modelId: "claude-opus-5-5",
    modelLabel: "Claude Opus 5.5",
    effort: "Medium",
    permissionMode: "acceptEdits",
    kvWarmPct: 95,
    creditsUsed: 0.14,
  },
]

const MOCK_PROJECTS: ProjectGroup[] = [
  {
    id: "proj_rayucode",
    name: "rayucode-v2",
    path: "~/workspace/rayu/rayucode-v2",
    expanded: true,
    sessions: [
      { id: "ses_retire_cache", title: "Retire legacy session cache" },
      { id: "ses_model_picker", title: "VS Code: model picker refresh" },
    ],
  },
  {
    id: "proj_rayu_web",
    name: "rayu-web",
    path: "~/workspace/rayu/rayu-web",
    expanded: false,
    sessions: [{ id: "ses_credits_dash", title: "Credits usage dashboard" }],
  },
  {
    id: "proj_specs",
    name: "specs-and-docs",
    path: "~/workspace/rayu/specs-and-docs",
    expanded: false,
    sessions: [
      { id: "ses_q4_excel", title: "Q4 token cost spreadsheet" },
      { id: "ses_migration_md", title: "Desktop v1 migration plan MD" },
    ],
  },
]

const MOCK_RECENTS: Array<{ id: string; title: string; route?: string }> = [
  { id: "ses_retire_cache", title: "Retire legacy session cache" },
  { id: "ses_model_picker", title: "VS Code: model picker refresh" },
  { id: "ses_gateway_retry", title: "Gateway: retry budget tests", route: "swarm" },
  { id: "ses_credits_dash", title: "Credits usage dashboard preview" },
  { id: "ses_q4_excel", title: "Q4 token cost spreadsheet model" },
  { id: "ses_migration_md", title: "Desktop v1 migration plan MD" },
]

const GETTING_STARTED_STORAGE_KEY = "rayu-getting-started-completed-v2"

const DEFAULT_GETTING_STARTED_ITEMS: GettingStartedItem[] = [
  { id: "gs_import_ai", label: "Import from Claude", completed: false, badge: "claude" },
  { id: "gs_notify", label: "Enable notifications", completed: false, badge: "notifications" },
  { id: "gs_daily", label: "Set up a daily update", completed: false, badge: "daily" },
  { id: "gs_github", label: "Triage GitHub PRs", completed: false, badge: "github" },
  { id: "gs_linear", label: "Catch me up on Linear", completed: false, badge: "linear" },
  {
    id: "gs_decisions",
    label: "Review the latest project decisions",
    completed: false,
    badge: "gdrive",
  },
]

function loadGettingStartedItems(): GettingStartedItem[] {
  if (typeof window === "undefined") {
    return DEFAULT_GETTING_STARTED_ITEMS.map((item) => ({ ...item }))
  }
  try {
    const raw = window.localStorage.getItem(GETTING_STARTED_STORAGE_KEY)
    if (!raw) return DEFAULT_GETTING_STARTED_ITEMS.map((item) => ({ ...item }))
    const doneIds = new Set<string>(JSON.parse(raw) as string[])
    return DEFAULT_GETTING_STARTED_ITEMS.map((item) => ({
      ...item,
      completed: doneIds.has(item.id),
    }))
  } catch {
    return DEFAULT_GETTING_STARTED_ITEMS.map((item) => ({ ...item }))
  }
}

function persistGettingStartedItems(items: GettingStartedItem[]): void {
  if (typeof window === "undefined") return
  try {
    const doneIds = items.filter((i) => i.completed).map((i) => i.id)
    window.localStorage.setItem(
      GETTING_STARTED_STORAGE_KEY,
      JSON.stringify(doneIds)
    )
  } catch {
    // ignore storage errors
  }
}

let mockGettingStarted: GettingStartedItem[] = loadGettingStartedItems()

let mockTurns: ExecutionTurn[] = [
  {
    id: "turn_retire_cache_1",
    sessionId: "ses_retire_cache",
    compactedNotice: "Context automatically compacted",
    userRefFiles: "src/session/cache.rs · src/shard/store.rs",
    userPrompt:
      "Retire SessionCache in src/session/cache.rs and route reads through ShardStore::lookup with the LRU budget preserved. Update the dashboard preview, cost sheet, and MIGRATION_PLAN.md.",
    workedDuration: "1m 25s",
    notes: [
      "I'll audit all SessionCache callers across rayucode-v2 and verify that ShardStore::lookup preserves the existing LRU budget before editing.",
      "Routing through ShardStore::lookup passes all 14 unit tests without data migration. Next I'll verify the localhost dashboard, cost workbook, and migration spec.",
    ],
    groups: [
      {
        id: "wg_1",
        title: "Read files, ran commands",
        steps: [
          {
            id: "sh_cmd_0",
            kind: "command",
            command: "git status --short && rg --files -g 'cache.rs' -g 'store.rs'",
            displayCommand:
              "Command failed (git status --short && rg --files -g 'cache.rs' -g 'store.rs')",
            output:
              "rg: No files were searched, which means ripgrep probably applied a filter you didn't expect.",
            exitCode: 1,
            statusLabel: "Exit 1 · retried with fd/grep",
            isFailed: true,
          },
          {
            id: "rd_1",
            kind: "read",
            label: "Read",
            files: [
              {
                file: "cache.rs",
                path: "src/session/cache.rs",
                line: 1,
                rangeLabel: "src/session/cache.rs:1-6",
              },
              {
                file: "store.rs",
                path: "src/shard/store.rs",
                line: 15,
                rangeLabel: "src/shard/store.rs:14-23",
              },
            ],
          },
          {
            id: "sh_cmd_1",
            kind: "command",
            command: 'grep -rn "SessionCache\\|CacheBudget" crates/rayucode-core/src/session/',
            displayCommand:
              'grep -rn "SessionCache\\|CacheBudget" crates/rayucode-core/src/session/',
            output:
              "crates/rayucode-core/src/session/lookup.rs:19:    self.cache.read().get(key).cloned()\ncrates/rayucode-core/src/session/cache.rs:12:     pub struct SessionCache { ... }\ncrates/rayucode-core/src/session/budget.rs:41:    pub fn touch(&self, key: &SessionKey)",
            exitCode: 0,
            statusLabel: "Success",
            isMono: true,
          },
          {
            id: "sh_cmd_2",
            kind: "command",
            command: "cargo test -p rayucode session:: -- --nocapture",
            displayCommand: "cargo test -p rayucode session:: -- --nocapture",
            output:
              "   Compiling rayucode-core v2.0.0 (/Users/lyyeakkhai/workspace/rayu/rayucode-v2)\nrunning 14 tests\ntest session::lookup::routes_via_shard_store ... ok\ntest session::lookup::touches_lru_budget_on_hit ... ok\ntest session::budget::evicts_oldest_over_cap ... ok\ntest session::store::zero_migration_key_derivation ... ok\ntest result: ok. 14 passed; 0 failed; 0 ignored; finished in 0.48s",
            exitCode: 0,
            statusLabel: "Success",
            isMono: true,
          },
          {
            id: "ls_1",
            kind: "list",
            text: "Listed files in",
            highlight: "docs/specs",
          },
        ],
      },
      {
        id: "wg_2",
        title: "Read files, ran commands",
        steps: [
          {
            id: "sh_cmd_3",
            kind: "command",
            command: "git diff --stat src/session/lookup.rs docs/MIGRATION_PLAN.md",
            displayCommand: "git diff --stat src/session/lookup.rs docs/MIGRATION_PLAN.md",
            output:
              " src/session/lookup.rs   | 19 +++++++-----\n src/session/cache.rs    | 48 ------------------------------\n docs/MIGRATION_PLAN.md  | 14 ++++++++-\n 3 files changed, 26 insertions(+), 55 deletions(-)",
            exitCode: 0,
            statusLabel: "Success",
            isMono: true,
          },
          {
            id: "rd_2",
            kind: "read",
            label: "Read",
            files: [
              {
                file: "MIGRATION_PLAN.md",
                path: "MIGRATION_PLAN.md",
                line: 1,
                rangeLabel: "MIGRATION_PLAN.md",
              },
            ],
          },
          {
            id: "pv_1",
            kind: "previews",
            text: "Viewed 3 previews",
            previews: [
              {
                id: "thumb_browser",
                kind: "browser",
                badge: ":3000",
                label: "Dashboard UI",
                pillLabel: "localhost:3000",
              },
              {
                id: "thumb_excel",
                kind: "excel",
                badge: ".xlsx",
                label: "Token-Cost-Model",
                pillLabel: "Q4-Token-Cost-Model.xlsx",
              },
              {
                id: "thumb_md",
                kind: "markdown",
                badge: ".md",
                label: "MIGRATION_PLAN",
                pillLabel: "MIGRATION_PLAN.md",
              },
            ],
          },
        ],
      },
    ],
    answerIntro:
      "Done — safe to ship without data migration. All session reads now route through ShardStore::lookup with CacheBudget preserved, and all 14/14 tests in session:: pass. Swarm worker-1 also confirmed zero conflicting gateway edits.",
    answerSummaryTitle: "Summary of changes",
    answerBullets: [
      {
        id: "b1",
        title: "Routed reads through ShardStore.",
        body: "Replaced self.cache.read().get(key) with self.shards.lookup(key)? and touched self.budget.touch(key) on every hit so eviction order matches the CLI daemon byte for byte.",
        citations: [
          {
            label: "lookup.rs (line 21)",
            kind: "code",
            file: "lookup.rs",
            line: 21,
          },
        ],
      },
      {
        id: "b2",
        title: "Removed dead cache path.",
        body: "Deleted 48 lines of legacy SessionCache locking in src/session/cache.rs and confirmed zero remaining references across crates/rayucode-core.",
        citations: [
          { label: "cache.rs", kind: "code", file: "cache.rs", line: 5 },
          { label: "store.rs (line 15)", kind: "code", file: "store.rs", line: 15 },
        ],
      },
      {
        id: "b3",
        title: "Synced previews & cost model.",
        body: "Refreshed the localhost dashboard preview, Token-Cost-Model.xlsx, and MIGRATION_PLAN.md in the right sidebar.",
        citations: [
          { label: "localhost:3000", kind: "browser", file: "localhost:3000" },
          {
            label: "Token-Cost-Model.xlsx",
            kind: "excel",
            file: "Q4-Token-Cost-Model.xlsx",
          },
        ],
      },
    ],
    diffCard: {
      id: "diff_lookup_rs",
      file: "src/session/lookup.rs",
      additions: 12,
      deletions: 7,
      hint: "1 of 3 changed files · 14/14 tests passed",
      lines: [
        {
          lineNumber: null,
          type: "hunk",
          mark: "",
          content: "@@ -18,14 +18,19 @@ impl SessionLookup {",
        },
        {
          lineNumber: 18,
          type: "ctx",
          mark: "",
          content: "     pub fn get(&self, key: &SessionKey) -> Option<Session> {",
        },
        {
          lineNumber: 19,
          type: "del",
          mark: "−",
          content: "         self.cache.read().get(key).cloned()",
        },
        {
          lineNumber: 19,
          type: "add",
          mark: "+",
          content: "         let hit = self.shards.lookup(key)?;",
        },
        {
          lineNumber: 20,
          type: "add",
          mark: "+",
          content: "         self.budget.touch(key);",
        },
        {
          lineNumber: 21,
          type: "add",
          mark: "+",
          content: "         Some(hit)",
        },
        {
          lineNumber: 22,
          type: "ctx",
          mark: "",
          content: "     }",
        },
      ],
    },
    timestamp: "2m ago",
    credits: "0.42 cr",
    kvCachePct: 94,
    pinned: false,
  },
]

const MOCK_INSPECTOR: InspectorState = {
  environment: {
    host: "This computer",
    project: "rayucode-v2",
    path: "~/workspace/rayu",
    branch: "feat/retire-session-cache",
  },
  context: {
    usedPctLabel: "6% used",
    tokensSummary: "55.5K / 1M",
    rows: [
      {
        id: "messages",
        label: "Messages",
        tokensLabel: "38.6K",
        pctLabel: "3.9%",
        colorClass: "bg-info",
      },
      {
        id: "skills",
        label: "Skills",
        tokensLabel: "10K",
        pctLabel: "1.0%",
        colorClass: "bg-warn",
        dotted: true,
        items: [
          { key: "impeccable", tokens: "4.2K" },
          { key: "systematic-debugging", tokens: "2.6K" },
          { key: "test-driven-development", tokens: "1.9K" },
          { key: "verification-before-completion", tokens: "1.3K" },
        ],
      },
      {
        id: "system",
        label: "System prompt",
        tokensLabel: "6.7K",
        pctLabel: "0.7%",
        colorClass: "bg-brand",
      },
      {
        id: "mcp",
        label: "MCP server instructions",
        tokensLabel: "700",
        pctLabel: "0.1%",
        colorClass: "bg-pill-done-fg",
        dotted: true,
        items: [
          { key: "chrome-devtools", tokens: "280" },
          { key: "context7", tokens: "240" },
          { key: "github", tokens: "180" },
        ],
      },
      {
        id: "memory",
        label: "Memory files",
        tokensLabel: "353",
        pctLabel: "0.0%",
        colorClass: "bg-muted-ink",
        dotted: true,
        items: [
          { key: "~/.rayu/memory/rayucode-v2.md", tokens: "214" },
          { key: "~/.rayu/memory/shard-store.md", tokens: "139" },
        ],
      },
      {
        id: "agents",
        label: "Custom agents",
        tokensLabel: "132",
        pctLabel: "0.0%",
        colorClass: "bg-muted-ink",
        dotted: true,
        items: [
          { key: "coordinator · Claude Opus 5.5", tokens: "42" },
          { key: "worker-1 · Claude Sonnet 5", tokens: "34" },
          { key: "reviewer · GPT-6.1 Sol", tokens: "30" },
          { key: "verifier · DeepSeek V4 Flash", tokens: "26" },
        ],
      },
    ],
    bufferRow: {
      id: "buffer",
      label: "Autocompact buffer",
      tokensLabel: "33K",
      pctLabel: "3.3%",
      colorClass: "bg-faint",
    },
    freeRow: {
      id: "free",
      label: "Free space",
      tokensLabel: "910.5K",
      pctLabel: "91.0%",
      colorClass: "bg-active",
    },
    disclosures: [
      {
        id: "disc-mcp",
        label: "MCP tools",
        count: 190,
        items: [
          "chrome-devtools · 26",
          "github · 48",
          "rayu-gateway · 14",
          "local-preview · 102",
        ],
      },
      {
        id: "disc-mem",
        label: "Memory files",
        count: 2,
        items: [
          "~/.rayu/memory/rayucode-v2.md",
          "~/.rayu/memory/shard-store.md",
        ],
      },
      {
        id: "disc-agents",
        label: "Custom agents",
        count: 4,
        items: [
          "coordinator · Claude Opus 5.5",
          "worker-1 · Claude Sonnet 5",
          "reviewer · GPT-6.1 Sol",
          "verifier · DeepSeek V4 Flash",
        ],
      },
    ],
  },
  connectors: [
    { id: "exa", glyph: "E", name: "Exa", primary: true },
    { id: "playwright", glyph: "P", name: "Playwright", primary: true },
    {
      id: "github",
      glyph: "G",
      name: "GitHub",
      status: "Reconnect",
      primary: true,
    },
    {
      id: "telegram",
      glyph: "T",
      name: "Telegram Bot",
      status: "Linked",
      primary: false,
    },
    {
      id: "chrome-devtools",
      glyph: "C",
      name: "Chrome devtools",
      primary: false,
    },
    {
      id: "microsoft-office",
      glyph: "M",
      name: "Microsoft Office",
      status: "Linked",
      primary: false,
    },
  ],
  outputs: [
    {
      id: "out_browser",
      kind: "browser",
      label: "dashboard-preview.html",
      pillLabel: "localhost:3000",
    },
    {
      id: "out_md",
      kind: "markdown",
      label: "MIGRATION_PLAN.md",
      pillLabel: "MIGRATION_PLAN.md",
    },
    {
      id: "out_excel",
      kind: "excel",
      label: "Q4-Token-Cost-Model.xlsx",
      pillLabel: "Q4-Token-Cost-Model.xlsx",
    },
  ],
  changesSummary: {
    additions: 60,
    deletions: 221,
    changedFilesCount: 3,
  },
  codeFiles: {
    "lookup.rs": {
      pill: "lookup.rs",
      path: "crates / rayucode-core / src / session / lookup.rs",
      language: "rust",
      startLine: 10,
      lines: [
        "use crate::session::{CacheBudget, Session, SessionKey};",
        "use crate::shard::ShardStore;",
        "",
        "pub struct SessionLookup {",
        "  shards: ShardStore,",
        "  budget: CacheBudget,",
        "}",
        "",
        "impl SessionLookup {",
        "  pub fn get(&self, key: &SessionKey) -> Option<Session> {",
        "    // Routed directly through ShardStore with LRU touch",
        "    let hit = self.shards.lookup(key)?;",
        "    self.budget.touch(key);",
        "    Some(hit)",
        "  }",
        "",
        "  pub fn evict_over_cap(&self) -> usize {",
        "    self.budget.evict_oldest(&self.shards)",
        "  }",
        "}",
      ],
    },
    "cache.rs": {
      pill: "cache.rs",
      path: "crates / rayucode-core / src / session / cache.rs",
      language: "rust",
      startLine: 1,
      lines: [
        "// Legacy SessionCache retired in favor of ShardStore::lookup.",
        "// 48 lines of RwLock cache state removed; key derivation",
        "// now lives directly in src/shard/store.rs.",
        "",
        "pub use crate::session::lookup::SessionLookup;",
        "pub use crate::session::budget::CacheBudget;",
      ],
    },
    "store.rs": {
      pill: "store.rs",
      path: "crates / rayucode-core / src / shard / store.rs",
      language: "rust",
      startLine: 14,
      lines: [
        "impl ShardStore {",
        "  pub fn lookup(&self, key: &SessionKey) -> Option<Session> {",
        "    let shard_idx = self.shard_for(key);",
        "    self.shards[shard_idx].read().get(key).cloned()",
        "  }",
        "",
        "  fn shard_for(&self, key: &SessionKey) -> usize {",
        "    (key.hash64() as usize) % self.shards.len()",
        "  }",
        "}",
      ],
    },
  },
  terminalLines: [
    {
      id: "t1",
      prompt: "$",
      command: "rayu swarm status",
      output: "  ● 3 agents live · 214 MB RAM",
      isOk: true,
    },
    {
      id: "t2",
      prompt: "$",
      command: "rayu cache stats",
      output: "  KV cache: warm · 94.2% hit",
      isOk: true,
    },
  ],
}

const mockPreviews: PreviewsState = {
  browser: {
    url: "localhost:3000/dashboard",
    title: "localhost:3000",
    zoom: 100,
    deviceMode: "desktop",
    kpis: [
      { label: "Memory RSS", value: "71 MB", delta: "−38% vs legacy" },
      { label: "KV Cache Hit", value: "94.2%", delta: "warm · 1h TTL" },
      { label: "Swarm Workers", value: "3 live", delta: "0 conflicts" },
    ],
    chatMessages: [
      {
        id: "fb_1",
        sender: "agent",
        text: "Inspecting localhost:3000/dashboard in your live local preview: Memory RSS 71 MB across coordinator (< 90 MB target), KV Cache 94.2% warm prefix hit. Ready to accept the ShardStore::lookup diff and retire cache.rs.",
      },
    ],
  },
  excel: {
    fileName: "Q4-Token-Cost-Model.xlsx",
    filePath: "~/workspace/rayu/specs-and-docs/Q4-Token-Cost-Model.xlsx",
    activeSheetId: "sheet_q4",
    selectedCellRef: "C7",
    selectedFormula: "=SUM(C2:C6)",
    liveWebUrl: "",
    sheets: [
      {
        id: "sheet_q4",
        name: "Q4 Cost Model",
        columns: ["A", "B", "C", "D", "E", "F"],
        rows: [
          {
            rowNumber: 1,
            cells: {
              A: "Surface / Route",
              B: "Primary Model",
              C: "Tokens (K)",
              D: "KV Warm %",
              E: "Rate / 1M",
              F: "Net Cost ($)",
            },
          },
          {
            rowNumber: 2,
            cells: {
              A: "Interactive Chat",
              B: "Claude Opus 5.5",
              C: 210,
              D: 94.5,
              E: "$1.20",
              F: 68.2,
            },
          },
          {
            rowNumber: 3,
            cells: {
              A: "Code Edits & Diffs",
              B: "Claude Sonnet 5",
              C: 164,
              D: 93.0,
              E: "$0.60",
              F: 41.5,
            },
          },
          {
            rowNumber: 4,
            cells: {
              A: "Fast Grep / Verify",
              B: "DeepSeek V4 Flash",
              C: 92,
              D: 96.2,
              E: "$0.14",
              F: 9.8,
            },
          },
          {
            rowNumber: 5,
            cells: {
              A: "Swarm Workers (x4)",
              B: "GPT-6.1 Sol",
              C: 88,
              D: 91.3,
              E: "$0.80",
              F: 29.4,
            },
          },
          {
            rowNumber: 6,
            cells: {
              A: "Overnight Soak Runs",
              B: "Claude Sonnet 5",
              C: 60,
              D: 91.0,
              E: "$0.60",
              F: 19.5,
            },
          },
          {
            rowNumber: 7,
            isTotal: true,
            cells: {
              A: "Q4 Total / Avg",
              B: "5 active routes",
              C: 614,
              D: 93.2,
              E: "—",
              F: 168.4,
            },
            formulas: {
              C: "=SUM(C2:C6)",
              D: "=AVERAGE(D2:D6)",
              F: "=SUM(F2:F6)",
            },
          },
        ],
      },
      {
        id: "sheet_cache",
        name: "KV Cache ROI",
        columns: ["A", "B", "C", "D"],
        rows: [
          {
            rowNumber: 1,
            cells: {
              A: "TTL Window",
              B: "Hit Rate %",
              C: "Uncached ($)",
              D: "Cached ($)",
            },
          },
          {
            rowNumber: 2,
            cells: {
              A: "5-minute hot window",
              B: 91.4,
              C: 420.0,
              D: 74.2,
            },
          },
          {
            rowNumber: 3,
            cells: {
              A: "1-hour extended TTL",
              B: 95.0,
              C: 510.0,
              D: 94.2,
            },
          },
        ],
      },
      {
        id: "sheet_swarm",
        name: "Swarm Budgets",
        columns: ["A", "B", "C", "D"],
        rows: [
          {
            rowNumber: 1,
            cells: {
              A: "Worker Role",
              B: "Model",
              C: "Credits",
              D: "Duration (s)",
            },
          },
          {
            rowNumber: 2,
            cells: {
              A: "coordinator",
              B: "Claude Opus 5.5",
              C: 0.34,
              D: 134,
            },
          },
          {
            rowNumber: 3,
            cells: {
              A: "worker-1",
              B: "Claude Sonnet 5",
              C: 0.24,
              D: 48,
            },
          },
          {
            rowNumber: 4,
            cells: {
              A: "worker-2",
              B: "GPT-6.1 Sol",
              C: 0.2,
              D: 34,
            },
          },
          {
            rowNumber: 5,
            cells: {
              A: "verifier",
              B: "DeepSeek V4 Flash",
              C: 0.08,
              D: 19,
            },
          },
        ],
      },
    ],
  },
  markdown: {
    fileName: "MIGRATION_PLAN.md",
    filePath: "~/workspace/rayu/rayucode-v2/docs/MIGRATION_PLAN.md",
    rawContent: `# SessionCache Retirement & ShardStore Migration

Route all session reads through \`ShardStore::lookup\` with \`CacheBudget\` preserved so CLI, VS Code, and Desktop share one lock-free path.

## Verification Checklist
- [x] Route reads through \`ShardStore::lookup\` with \`CacheBudget\`
- [x] Delete legacy \`src/session/cache.rs\` (48 lines removed)
- [x] Verify 14/14 \`session::\` unit tests and −38% RSS reduction

\`\`\`rust
pub fn get(&self, key: &SessionKey) -> Option<Session> {
    let hit = self.shards.lookup(key)?;
    self.budget.touch(key);
    Some(hit)
}
\`\`\`
`,
    sections: [
      { id: "overview", title: "Overview" },
      { id: "checklist", title: "Verification Checklist" },
      { id: "benchmarks", title: "Benchmarks" },
    ],
  },
}

let mockSwarm: SwarmState = {
  swarmId: "swm_a41f",
  title: "Gateway retry & session shards",
  planVersion: "plan v3",
  credits: "0.86 cr",
  kvCachePct: 94,
  agents: [
    {
      id: "coordinator",
      name: "coordinator",
      role: "Root · depth 0",
      worktree: "root",
      state: "coordinating",
      task: "Owns VersionedPlan v3 · waiting on worker-1 & worker-2",
      model: "Claude Opus 5.5",
      laneProgressLabel: "3 scopes",
      duration: "2m 14s",
      todoLane: [
        {
          id: "c1",
          text: "Split work into 2 isolated git worktrees (zero file overlap)",
          status: "done",
        },
        {
          id: "c2",
          text: "Received automatic completion report from verifier (14/14 green)",
          status: "done",
        },
        {
          id: "c3",
          text: "Awaiting worker-1 and worker-2 completion before handing off to Worktree Manager",
          status: "now",
        },
      ],
      commands: [],
      note: "Coordinator holds the single VersionedPlan slot and never performs git merges directly; worktree managers integrate once all scopes are verified.",
    },
    {
      id: "worker-1",
      name: "worker-1",
      role: "wt/retry-budget",
      worktree: "wt/retry-budget",
      state: "running",
      task: "Fix streaming_midflight_retry_dedup in src/retry/stream.rs",
      model: "Claude Sonnet 5",
      laneProgressLabel: "2 / 3 lane items",
      duration: "48s",
      reportsTo: "coordinator",
      readFiles: ["src/retry/stream.rs:42-118"],
      todoLane: [
        {
          id: "w1_1",
          text: "Reproduce mid-flight retry dedup failure in retry_budget tests",
          status: "done",
        },
        {
          id: "w1_2",
          text: "Guard duplicate attempt key in src/retry/stream.rs",
          status: "done",
        },
        {
          id: "w1_3",
          text: "Re-run cargo test -p rayu-gateway retry_budget and forward output",
          status: "now",
        },
      ],
      commands: [
        {
          id: "sw_sh_w1_1",
          kind: "command",
          command: "cargo test -p rayu-gateway retry_budget",
          displayCommand: "cargo test -p rayu-gateway retry_budget (first run)",
          output:
            "test retry::budget::tests::streaming_midflight_retry_dedup ... FAILED\nassertion `left == right` failed: left: 2, right: 1",
          exitCode: 1,
          statusLabel: "Exit 1 · isolated to stream.rs:78",
          isFailed: true,
          isMono: true,
        },
        {
          id: "sw_sh_w1_2",
          kind: "command",
          command: "cargo test -p rayu-gateway retry_budget -- --nocapture",
          displayCommand: "cargo test -p rayu-gateway retry_budget -- --nocapture",
          output:
            "running 6 tests\ntest retry::budget::tests::exponential_jitter_bounds ... ok\ntest retry::budget::tests::respects_provider_retry_after ... ok\ntest retry::budget::tests::streaming_midflight_retry_dedup ... ok\ntest result: ok. 6 passed; 0 failed; finished in 0.31s",
          exitCode: 0,
          statusLabel: "Success · auto-forwarding tail to coordinator",
          isMono: true,
        },
      ],
    },
    {
      id: "worker-2",
      name: "worker-2",
      role: "wt/session-shards",
      worktree: "wt/session-shards",
      state: "running",
      task: "Benchmark ShardStore::lookup p99 under 50k active keys",
      model: "GPT-6.1 Sol",
      laneProgressLabel: "1 / 2 lane items",
      duration: "34s",
      reportsTo: "coordinator",
      todoLane: [
        {
          id: "w2_1",
          text: "Add 50k-key lookup benchmark to crates/rayucode-core/benches",
          status: "done",
        },
        {
          id: "w2_2",
          text: "Measure p99 latency delta vs retired SessionCache",
          status: "now",
        },
      ],
      commands: [
        {
          id: "sw_sh_w2_1",
          kind: "command",
          command: "cargo bench -p rayucode-core shard_lookup_50k",
          displayCommand: "cargo bench -p rayucode-core shard_lookup_50k",
          output:
            "shard_lookup_50k        time: [142.4 ns 144.1 ns 146.0 ns]\n                        change: [-31.8% -30.2% -28.9%] (p < 0.001)",
          exitCode: 0,
          statusLabel: "Success",
          isMono: true,
        },
      ],
    },
    {
      id: "verifier",
      name: "verifier",
      role: "read-only",
      worktree: "local checkout",
      state: "completed",
      task: "Verified 14/14 session:: unit tests · auto-reported to root",
      model: "DeepSeek V4 Flash",
      laneProgressLabel: "2 / 2 lane items",
      duration: "19s",
      reportsTo: "coordinator",
      todoLane: [
        {
          id: "v1",
          text: "Verify session:: test suite across workspace",
          status: "done",
        },
        {
          id: "v2",
          text: "Check zero conflicting edits across active worktrees",
          status: "done",
        },
      ],
      commands: [
        {
          id: "sw_sh_v1",
          kind: "command",
          command: "cargo test -p rayucode session::",
          displayCommand: "cargo test -p rayucode session::",
          output: "test result: ok. 14 passed; 0 failed; 0 ignored; finished in 0.44s",
          exitCode: 0,
          statusLabel: "Auto-reported to coordinator",
          isMono: true,
        },
      ],
    },
  ],
  messages: [
    {
      id: "msg_1",
      time: "01:49:18",
      from: "worker-1",
      to: "coordinator",
      text: "Fixed mid-flight retry dedup in src/retry/stream.rs:78 — 6/6 retry_budget tests green.",
      tag: "auto-output",
      isOk: true,
    },
    {
      id: "msg_2",
      time: "01:48:52",
      from: "verifier",
      to: "coordinator",
      text: "Completed read-only check: 14/14 session:: tests pass, zero cross-worktree conflicts.",
      tag: "completed",
      isOk: true,
    },
    {
      id: "msg_3",
      time: "01:48:10",
      from: "coordinator",
      to: "@all",
      text: "Approved VersionedPlan v3: isolated wt/retry-budget and wt/session-shards scopes.",
      tag: "broadcast",
    },
  ],
  planScopes: [
    {
      id: "sc_1",
      scopeLabel: "Scope 1",
      ownerRoute: "worker-1 · wt/retry-budget",
      description:
        "Deduplicate streaming mid-flight retries in rayu-gateway and verify 6 unit tests.",
      statusTag: "6/6 green",
      isOk: true,
    },
    {
      id: "sc_2",
      scopeLabel: "Scope 2",
      ownerRoute: "worker-2 · wt/session-shards",
      description:
        "Benchmark ShardStore::lookup p99 under 50k keys (-30.2% latency confirmed).",
      statusTag: "running",
      isOk: true,
    },
    {
      id: "sc_3",
      scopeLabel: "Scope 3",
      ownerRoute: "verifier · read-only",
      description:
        "Validate workspace session regression suite and report conflicts to root.",
      statusTag: "done",
      isOk: true,
    },
  ],
  worktrees: [
    {
      id: "wt_1",
      label: "wt-1",
      branch: "wt/retry-budget",
      owner: "worker-1",
      file: "src/retry/stream.rs",
      additions: 28,
      deletions: 9,
    },
    {
      id: "wt_2",
      label: "wt-2",
      branch: "wt/session-shards",
      owner: "worker-2",
      file: "benches/shard_lookup.rs",
      additions: 44,
      deletions: 0,
    },
  ],
}

let mockAutomations: AutomationsState = {
  running: [
    {
      id: "ovn_8f2a",
      title: "Overnight: Gateway soak & retry dedup",
      status: "Running",
      host: "choeng-rayu-1",
      maxAgents: "max 4 agents",
      duration: "8h overnight",
      wakeTime: "07:00",
      handoffTime: "06:45",
      taskCardsCount: 3,
      validationsGreen: 1,
      eventLog: [
        "01:14:02  preflight   repo clean on feat/retire-session-cache · 214 MB RAM budget",
        "01:16:40  task_card   spawned worker-1 (e7b3) → stress retry_budget streaming dedup",
        "01:28:11  validation  cargo test -p rayu-gateway retry_budget → 5 ok, 1 patch queued",
        "01:31:05  handoff     drafting review_notes.md for 06:45 morning report",
      ],
    },
  ],
  schedules: [
    {
      id: "sch_1",
      title: "Daily PR & CI triage",
      modeBadge: "Plan",
      cronSummary: "08:30 Mon–Fri",
      repo: "rayucode-v2",
      description: "summarizes failing checks & open review comments to Telegram",
      enabled: true,
    },
    {
      id: "sch_2",
      title: "Nightly Rust clippy + cargo test",
      modeBadge: "Auto-edit",
      cronSummary: "02:00 Daily",
      repo: "rayucode-v2",
      description: "fixes lint warnings on an isolated worktree branch",
      enabled: true,
    },
    {
      id: "sch_3",
      title: "Weekly token & KV cache digest",
      modeBadge: "Plan",
      cronSummary: "Sun 18:00",
      repo: "rayu-web",
      description: "exports Excel cost breakdown & cache hit trend",
      enabled: false,
    },
  ],
  reports: [
    {
      id: "rep_1",
      title: "SessionCache audit & ShardStore port",
      status: "Completed",
      timestamp: "Yesterday · 06:52",
      testsSummary: "14 unit tests passing · 2 issue drafts staged",
      credits: "1.84 credits",
      kvWarmPct: 93,
      actionLabel: "Review diffs",
      targetRoute: "changes",
    },
    {
      id: "rep_2",
      title: "VS Code model picker parity check",
      status: "Completed",
      timestamp: "Nov 20 · 06:48",
      testsSummary: "0 regressions",
      credits: "0.62 credits",
      kvWarmPct: 91,
      actionLabel: "Open session",
      targetRoute: "workspace",
    },
  ],
}

let mockPlugins: PluginsState = {
  featuredId: "Dynatrace",
  plugins: [
    {
      id: "Firebase",
      name: "Firebase",
      description: "Firestore, Auth, Functions & preview channels",
      heroDescription:
        "Inspect Firestore collections, Auth users, Cloud Functions logs, and deploy preview channels directly from RayuCode via MCP.",
      category: "featured",
      installed: false,
      searchKeywords: "firebase firestore google cloud functions auth featured",
    },
    {
      id: "Supabase",
      name: "Supabase",
      description: "Postgres, RLS policies, migrations & Edge logs",
      heroDescription:
        "Query Postgres tables, inspect RLS policies, run migrations, and tail Edge Function logs straight from your RayuCode workspace.",
      category: "featured",
      installed: false,
      searchKeywords: "supabase postgres database rls edge functions featured",
    },
    {
      id: "Dynatrace",
      name: "Dynatrace",
      description: "Production problems, root causes, traces & logs",
      heroDescription:
        "Investigate production issues with real Dynatrace data: problems and root causes, logs, metrics, traces, and vulnerabilities, via skills and the MCP...",
      category: "featured",
      installed: false,
      searchKeywords: "dynatrace observability logs metrics traces apm featured",
    },
    {
      id: "Notion",
      name: "Notion",
      description: "Team wikis, RFC specs & sprint databases",
      heroDescription:
        "Search team wikis, sync RFC specs into Markdown previews, and update sprint databases automatically as RayuCode ships PRs.",
      category: "featured",
      installed: false,
      searchKeywords: "notion docs wiki database specs featured",
    },
    {
      id: "Linear",
      name: "Linear",
      description: "Triage cycles, pull issue context & link PRs",
      heroDescription:
        "Triage cycles, pull issue context directly into your prompt, and auto-link RayuCode Swarm branches and pull requests.",
      category: "featured",
      installed: false,
      searchKeywords: "linear issues cycles project tracking featured",
    },
    {
      id: "Gmail",
      name: "Gmail",
      description: "Read and manage Gmail",
      category: "popular",
      installed: false,
      searchKeywords: "gmail google email mail popular",
    },
    {
      id: "Google Drive",
      name: "Google Drive",
      description: "Drive, Docs, Sheets or Slides",
      category: "popular",
      installed: false,
      searchKeywords: "google drive docs sheets slides popular",
    },
    {
      id: "Health",
      name: "Health",
      description: "Explore your health data",
      category: "popular",
      installed: false,
      infoOnly: true,
      infoToast: "Health requires macOS Apple Health permission",
      searchKeywords: "health apple fitness wellness popular",
    },
    {
      id: "Remote Desktop Commander",
      name: "Remote Desktop Commander",
      description: "Use your computer from chat",
      category: "popular",
      installed: false,
      searchKeywords: "remote desktop commander computer terminal popular",
    },
    {
      id: "Writing Style",
      name: "Writing Style",
      description: "Write with context from your own writing",
      category: "popular",
      installed: false,
      searchKeywords: "writing style prose copywriter popular",
    },
    {
      id: "GitHub",
      name: "GitHub",
      description: "Triage PRs, issues, CI, and publish flows",
      category: "popular",
      installed: false,
      searchKeywords: "github git pr issues ci popular",
    },
    {
      id: "iCloud Mail",
      name: "iCloud Mail",
      description: "Read and manage iCloud email",
      category: "noteworthy",
      installed: false,
      searchKeywords: "icloud mail apple email new noteworthy",
    },
    {
      id: "iCloud Calendar",
      name: "iCloud Calendar",
      description: "Read and manage iCloud events",
      category: "noteworthy",
      installed: false,
      searchKeywords: "icloud calendar apple events schedule new noteworthy",
    },
    {
      id: "ElevenLabs",
      name: "ElevenLabs",
      description: "Voice agents and media",
      category: "noteworthy",
      installed: false,
      searchKeywords: "elevenlabs voice audio agents media tts new noteworthy",
    },
    {
      id: "Tripsy",
      name: "Tripsy",
      description: "Plan and organize your trips",
      category: "noteworthy",
      installed: false,
      searchKeywords: "tripsy travel trips itinerary new noteworthy",
    },
    {
      id: "Sonos",
      name: "Sonos",
      description: "Control your Sonos system",
      category: "noteworthy",
      installed: false,
      searchKeywords: "sonos speaker audio music home new noteworthy",
    },
    {
      id: "Hevy",
      name: "Hevy",
      description: "Gym workout plans and insights",
      category: "noteworthy",
      installed: false,
      searchKeywords: "hevy gym workout fitness new noteworthy",
    },
    {
      id: "Dropbox",
      name: "Dropbox",
      description: "Find, create, and take action",
      category: "business",
      installed: false,
      searchKeywords: "dropbox files cloud storage small business",
    },
    {
      id: "HubSpot",
      name: "HubSpot",
      description: "Insights to action in HubSpot",
      category: "business",
      installed: false,
      searchKeywords: "hubspot crm sales marketing small business",
    },
    {
      id: "Stripe",
      name: "Stripe",
      description: "Accept payments, grow revenue.",
      heroDescription:
        "Inspect payment intents, test webhooks locally, and scaffold billing & checkout flows with real Stripe API schemas.",
      category: "business",
      installed: false,
      searchKeywords: "stripe payments billing revenue small business featured",
    },
    {
      id: "Canva",
      name: "Canva",
      description: "Create and export brand visuals",
      category: "business",
      installed: false,
      searchKeywords: "canva design graphics slides small business",
    },
  ],
  skills: [
    {
      id: "sk_impeccable",
      name: "impeccable",
      scope: "~/.rayu/skills/impeccable",
      tokens: "4.2K",
      description: "High-craft UI design, typography, token hierarchy & anti-slop audits",
      enabled: true,
    },
    {
      id: "sk_debug",
      name: "systematic-debugging",
      scope: "~/.rayu/skills/systematic-debugging",
      tokens: "2.6K",
      description: "Root-cause isolation and reproducible regression tests before fixes",
      enabled: true,
    },
    {
      id: "sk_tdd",
      name: "test-driven-development",
      scope: "~/.rayu/skills/test-driven-development",
      tokens: "1.9K",
      description: "Red-green-refactor workflow across Rust crates and TypeScript features",
      enabled: true,
    },
    {
      id: "sk_verify",
      name: "verification-before-completion",
      scope: "~/.rayu/skills/verification-before-completion",
      tokens: "1.3K",
      description: "Mandatory typecheck, lint, test, and visual verification gates",
      enabled: true,
    },
  ],
  memories: [
    {
      id: "mem_1",
      path: "~/.rayu/memory/rayucode-v2.md",
      tokens: "214 tok",
      updatedAt: "14m ago",
      preview:
        "Shared Rust coding engine in crates/; Desktop uses Warm Graphite Dark (--bg-chrome / --bg-canvas) and Rayu Green or Ocean Blue accent tokens.",
    },
    {
      id: "mem_2",
      path: "~/.rayu/memory/shard-store.md",
      tokens: "139 tok",
      updatedAt: "1h ago",
      preview:
        "SessionLookup routes directly through ShardStore::lookup and touches CacheBudget on every hit.",
    },
  ],
}

let mockChanges: ChangesState = {
  branch: "feat/retire-session-cache",
  totalAdditions: 82,
  totalDeletions: 224,
  files: [
    {
      id: "chg-lookup",
      path: "src/session/lookup.rs",
      additions: 12,
      deletions: 7,
      ownerBadge: "coordinator · a41f",
      hint: "Ready for review · 14 tests green",
      lines: [
        {
          lineNumber: null,
          type: "hunk",
          mark: "@@",
          content: " -41,12 +41,17 @@ impl SessionLookup {",
        },
        {
          lineNumber: 41,
          type: "ctx",
          mark: "",
          content: "     pub async fn get(&self, id: &SessionId) -> Result<Option<Session>> {",
        },
        {
          lineNumber: 42,
          type: "del",
          mark: "−",
          content: "         if let Some(hit) = self.legacy_cache.get(id).await {",
        },
        {
          lineNumber: 43,
          type: "del",
          mark: "−",
          content: "             return Ok(Some(hit));",
        },
        {
          lineNumber: 44,
          type: "del",
          mark: "−",
          content: "         }",
        },
        {
          lineNumber: 42,
          type: "add",
          mark: "+",
          content: "         if let Some(hit) = self.shards.lookup(id, &self.budget).await? {",
        },
        {
          lineNumber: 43,
          type: "add",
          mark: "+",
          content: '             metrics::increment_counter!("rayu.shard.cache_hit");',
        },
        {
          lineNumber: 44,
          type: "add",
          mark: "+",
          content: "             return Ok(Some(hit));",
        },
        {
          lineNumber: 45,
          type: "add",
          mark: "+",
          content: "         }",
        },
        {
          lineNumber: 46,
          type: "ctx",
          mark: "",
          content: "         self.store.load(id).await",
        },
        {
          lineNumber: 47,
          type: "ctx",
          mark: "",
          content: "     }",
        },
      ],
    },
    {
      id: "chg-budget",
      path: "src/retry/budget.rs",
      additions: 22,
      deletions: 3,
      ownerBadge: "worker-1 · e7b3",
      hint: "Fixes streaming_midflight_retry (40 == 40)",
      lines: [
        {
          lineNumber: null,
          type: "hunk",
          mark: "@@",
          content: " -209,8 +209,14 @@ impl StreamRetry {",
        },
        {
          lineNumber: 209,
          type: "ctx",
          mark: "",
          content:
            "     pub fn accept_chunk(&mut self, seq: u64, bytes: Bytes) -> Option<Bytes> {",
        },
        {
          lineNumber: 210,
          type: "del",
          mark: "−",
          content: "         self.last_seq = seq;",
        },
        {
          lineNumber: 211,
          type: "del",
          mark: "−",
          content: "         Some(bytes)",
        },
        {
          lineNumber: 210,
          type: "add",
          mark: "+",
          content: "         if seq <= self.last_seq {",
        },
        {
          lineNumber: 211,
          type: "add",
          mark: "+",
          content: "             return None; // dedup mid-flight replay chunk",
        },
        {
          lineNumber: 212,
          type: "add",
          mark: "+",
          content: "         }",
        },
        {
          lineNumber: 213,
          type: "add",
          mark: "+",
          content: "         self.last_seq = seq;",
        },
        {
          lineNumber: 214,
          type: "add",
          mark: "+",
          content: "         Some(bytes)",
        },
        {
          lineNumber: 215,
          type: "ctx",
          mark: "",
          content: "     }",
        },
      ],
    },
    {
      id: "chg-cache",
      path: "src/session/cache.rs",
      additions: 0,
      deletions: 214,
      deleted: true,
      ownerBadge: "Delete file",
      hint: "0 remaining references across workspace",
      lines: [
        {
          lineNumber: null,
          type: "hunk",
          mark: "@@",
          content: " -1,6 +0,0 @@",
        },
        {
          lineNumber: 1,
          type: "del",
          mark: "−",
          content: " //! Legacy in-memory SessionCache (replaced by ShardStore::lookup)",
        },
        {
          lineNumber: 2,
          type: "del",
          mark: "−",
          content:
            " pub struct SessionCache { map: RwLock<HashMap<SessionId, Session>> }",
        },
      ],
    },
    {
      id: "chg-plan",
      path: "MIGRATION_PLAN.md",
      additions: 48,
      deletions: 0,
      ownerBadge: "docs",
      hint: "Markdown spec updated automatically",
      lines: [
        {
          lineNumber: 1,
          type: "add",
          mark: "+",
          content: " # SessionCache Retirement & ShardStore Migration",
        },
        {
          lineNumber: 2,
          type: "add",
          mark: "+",
          content: " - [x] Route reads through ShardStore::lookup with CacheBudget",
        },
        {
          lineNumber: 3,
          type: "add",
          mark: "+",
          content: " - [x] Verify 14 session:: unit tests and −38% RSS reduction",
        },
      ],
    },
  ],
}

let mockTelegram: TelegramState = {
  mode: "connected",
  connectedBotHandle: "@RayuCodeBot",
  chatId: "842910443",
  drivingSession: "a41f · rayucode-v2",
  mediaDelivery: "Text notice",
  authPath: "~/.rayu/rayu-auth.json",
  pairingCommand: "/start rayu_9k4m2p",
  pairingLink: "https://t.me/RayuCodeBot?start=rayu_9k4m2p",
  remoteUninstallEnabled: false,
  approvals: [
    {
      id: "appr_1",
      toolBadge: "Bash",
      commandOrSummary: "cargo test -p rayu-gateway retry_budget",
      requestedBy: "worker-1 (e7b3)",
      timeAgo: "12s ago",
      status: "pending",
    },
    {
      id: "appr_2",
      toolBadge: "ExitPlanMode",
      commandOrSummary: "Delete legacy src/session/cache.rs after ShardStore migration",
      requestedBy: "coordinator (a41f)",
      timeAgo: "2m ago",
      status: "pending",
    },
  ],
  commands: [
    {
      command: "/sessions",
      description: "Pick which local RayuCode session to drive",
    },
    {
      command: "/model",
      description: "Switch model route in Rayu-first gateway order",
    },
    {
      command: "/provider",
      description: "Switch configured provider on the host",
    },
    {
      command: "/interrupt",
      description: "Soft-cancel the active Telegram turn",
    },
    {
      command: "/connect",
      description: "Prompt host login when auth is missing",
    },
    {
      command: "/stop",
      description: "Disconnect the Telegram remote link",
    },
  ],
}

let mockSettings: SettingsState = {
  account: {
    name: "ly yeak khai",
    username: "@yeakhaily",
    email: "yeakhaily@gmail.com",
    plan: "Plus",
    ageRange: "18 or older",
    builderProfile: "ly yeak khai",
    streakDays: 14,
    sessionsCompleted: 128,
    kvSavingsPct: "94.2%",
  },
  usage: {
    planName: "RayuCode Plus",
    monthlyCreditsAllowance: 115000,
    monthlyCreditsRemaining: 104200,
    fiveHourCap: 1437,
    fiveHourLeft: 1437,
    weeklyCap: 28750,
    weeklyLeft: 28750,
    useAllCredits: false,
    paygCredits: 0,
  },
  preferences: {
    notificationsEnabled: true,
    voiceModel: "Rayu Natural Voice",
    autoCompactContext: true,
    showMiniPet: false,
    defaultPermissionMode: "default",
    autoUpdateEngine: true,
  },
}

const mockDaemonStatus: DaemonStatus = {
  connected: true,
  reconnecting: false,
  socketPath: "~/.rayu/builds/shared-server/rayu",
  version: "2.0.0",
  latencyMs: 2,
}

function createEmptyFileChangesSnapshot(sessionId: string): FileChangesSnapshot {
  return {
    session_id: sessionId,
    latest_turn_id: 0,
    total_pending_files: 0,
    total_additions: 0,
    total_deletions: 0,
    files: [],
  }
}

function recalcFileChangesSnapshot(
  snapshot: FileChangesSnapshot
): FileChangesSnapshot {
  const pending = snapshot.files.filter((f) => f.status === "pending")
  return {
    ...snapshot,
    total_pending_files: pending.length,
    total_additions: snapshot.files.reduce((sum, f) => sum + f.additions, 0),
    total_deletions: snapshot.files.reduce((sum, f) => sum + f.deletions, 0),
  }
}

const mockFileChangesBySession: Record<string, FileChangesSnapshot> = {
  ses_retire_cache: {
    session_id: "ses_retire_cache",
    latest_turn_id: 3,
    total_pending_files: 3,
    total_additions: 26,
    total_deletions: 55,
    files: [
      {
        path: "src/session/lookup.rs",
        display_path: "src/session/lookup.rs",
        kind: "modified",
        status: "pending",
        additions: 12,
        deletions: 7,
        changed_in_latest_turn: true,
        turn_id: 3,
        edit_count: 2,
        is_binary: false,
        undoable: true,
        can_redo: false,
        preview_hunks: [
          {
            old_start: 18,
            old_lines: 5,
            new_start: 18,
            new_lines: 7,
            header: "@@ -18,5 +18,7 @@ impl SessionLookup {",
            lines: [
              "     pub fn get(&self, key: &SessionKey) -> Option<Session> {",
              "-        self.cache.read().get(key).cloned()",
              "+        let hit = self.shards.lookup(key)?;",
              "+        self.budget.touch(key);",
              "+        Some(hit)",
              "     }",
            ],
          },
        ],
        preview_truncated: false,
        updated_at_ms: 1_764_000_000_000,
      },
      {
        path: "src/session/cache.rs",
        display_path: "src/session/cache.rs",
        kind: "deleted",
        status: "pending",
        additions: 0,
        deletions: 48,
        changed_in_latest_turn: true,
        turn_id: 3,
        edit_count: 1,
        is_binary: false,
        undoable: true,
        can_redo: false,
        preview_hunks: [
          {
            old_start: 1,
            old_lines: 4,
            new_start: 0,
            new_lines: 0,
            header: "@@ -1,4 +0,0 @@",
            lines: [
              "-//! Legacy in-memory SessionCache (replaced by ShardStore::lookup)",
              "-pub struct SessionCache {",
              "-    map: RwLock<HashMap<SessionId, Session>>,",
              "-}",
            ],
          },
        ],
        preview_truncated: true,
        updated_at_ms: 1_763_999_990_000,
      },
      {
        path: "MIGRATION_PLAN.md",
        display_path: "MIGRATION_PLAN.md",
        kind: "created",
        status: "pending",
        additions: 14,
        deletions: 0,
        changed_in_latest_turn: false,
        turn_id: 2,
        edit_count: 1,
        is_binary: false,
        undoable: true,
        can_redo: false,
        preview_hunks: [
          {
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: 3,
            header: "@@ -0,0 +1,3 @@",
            lines: [
              "+# SessionCache Retirement & ShardStore Migration",
              "+- [x] Route reads through ShardStore::lookup with CacheBudget",
              "+- [x] Verify 14 session:: unit tests and -38% RSS reduction",
            ],
          },
        ],
        preview_truncated: false,
        updated_at_ms: 1_763_999_940_000,
      },
    ],
  },
}

// ============================================================================
// Window Bridge Interface & Typed Client
// ============================================================================

export interface WorkspaceInfo {
  host: string
  project: string
  path: string
  branch: string
}

export interface TerminalCommandResult {
  id: string
  prompt: string
  command: string
  output: string
  exitCode: number
  durationMs: number
  isOk: boolean
  isError: boolean
}

export interface RayuSessionUser {
  id: number
  email: string | null
  displayName: string | null
  avatarUrl: string | null
  role: string
}

export interface RayuCloudCredits {
  plan: string
  planName: string
  creditsPerPeriod: number | null
  usedCredits: number
  remainingCredits: number | null
  resetSeconds: number
  periodEnd: string | null
  topupBalance: number
  topUpEnabled: boolean
  creditsPerWeek?: number | null
  weekUsedCredits?: number
  weekResetSeconds?: number
  creditsPer5h?: number | null
  windowUsedCredits?: number
  windowResetSeconds?: number
  sessionWindowMinutes?: number
  limitMode?: "gated" | "full_credits" | "unlimited" | null
  fetchedAt?: number
}

export interface RayuCloudModelEntry {
  code: string
  label?: string
  description?: string
  contextWindow?: number
  supportsReasoning?: boolean
  supportedEfforts?: string[]
  defaultEffort?: string
  discountPercent?: number
  accessMode?: string
  accessStatus?: string
  requestUrl?: string
  requiresPolicy?: boolean
  policyVersion?: number
  policyTitle?: string
}

export interface RayuModelAccessDetail {
  model: {
    id: number
    code: string
    label: string
    description?: string | null
    accessMode?: string
    requestable?: boolean
  }
  userEmail?: string | null
  accessStatus: string
  effectiveAccess: boolean
  hasActiveGrant: boolean
  grantExpiresAt?: string | null
  deniedReason?: string | null
  policy?: {
    id: number
    slug: string
    title: string
    riskLevel: string
    version: number
    summary: string
    content: string
    requiresAdminApproval: boolean
    requiresIdentityVerification: boolean
    requiresPolicyAcceptance: boolean
  } | null
  acceptance?: {
    acceptedVersion: number
    acceptedAt: string
    source: string
  } | null
  latestRequest?: {
    id: number
    status: string
    submittedEmail?: string | null
    identityDocumentUrl?: string | null
    purpose?: string | null
    policyVersion: number
    rejectionReason?: string | null
    grantedExpiresAt?: string | null
    createdAt?: string | null
    reviewedAt?: string | null
  } | null
}

export interface RayuAuthState {
  signedIn: boolean
  method: "oauth" | "apiKey" | "none"
  signingIn: boolean
  pendingAuthUrl: string | null
  user: RayuSessionUser | null
  credits: RayuCloudCredits | null
  allowedModels: RayuCloudModelEntry[]
  modelsFresh?: boolean
  apiBase: string
  webBase: string
  gatewayBase: string
  error: string | null
}

export interface CloudChatMessage {
  role: "user" | "assistant"
  content: string
  images?: Array<[string, string]>
}

export interface PersistedComposerTemplate {
  id: string
  kind: "spreadsheet" | "presentation" | "document"
  name: string
  description: string
  promptSpec: string
  accent: "emerald" | "navy" | "amber" | "forest" | "obsidian"
  createdAt: number
}

export interface ExtensionMcpServerBridgeEntry {
  id: string
  name: string
  description: string
  sourcePath: string
  scope: "global" | "workspace"
  transport: "stdio" | "url"
  type?: string
  command?: string
  args?: string[]
  url?: string
  headers?: Record<string, string>
  headerKeys?: string[]
  envKeys?: string[]
  timeout?: number
  revision?: string
  installed: boolean
  enabled?: boolean
}

export interface ExtensionSnapshotBridgePayload {
  mcpConfigPath: string
  mcpServers: ExtensionMcpServerBridgeEntry[]
  mcpConfigErrors?: Array<{
    filePath: string
    scope: "global" | "workspace"
    message: string
  }>
  revisions?: Record<string, string>
  skills: SkillItem[]
  memories: MemoryFileItem[]
  diskSaved?: boolean
  daemonReloaded?: boolean
  reloadError?: string
}

export interface RayuBridgeApi {
  daemon?: {
    getStatus?: () => Promise<DaemonStatus & { mode?: "live" | "demo" }>
    launch?: () => Promise<DaemonStatus & { mode?: "live" | "demo" }>
    updateEngine?: (opts?: { force?: boolean }) => Promise<DesktopEngineUpdateResult>
    invoke?: <T = unknown>(method: string, params?: unknown) => Promise<T>
    onStatusChange?: (
      cb: (status: DaemonStatus & { mode?: "live" | "demo" }) => void
    ) => () => void
  }
  harness?: {
    listSessions?: (options?: {
      includeArchived?: boolean
      includeExternal?: boolean
      sources?: string[]
    }) => Promise<HarnessSessionInfoLike[]>
    listExternalProjects?: (source?: string) => Promise<
      Array<{
        id: string
        source: string
        name: string
        working_dir?: string | null
        session_count: number
        updated_at_ms?: number
        sessions: HarnessSessionInfoLike[]
      }>
    >
    importExternalSessions?: (payload: {
      items: ImportExternalSessionInput[]
      forceResync?: boolean
      forkOnConflict?: boolean
    }) => Promise<{
      sessions: HarnessSessionInfoLike[]
      skipped: Array<{
        external_session_id: string
        source: string
        reason: string
        message: string
        existing_session_id?: string | null
      }>
    }>
    createSession?: (
      workingDir?: string,
      title?: string
    ) => Promise<HarnessSessionInfoLike>
    runSessionSlashRequest?: (
      sessionId: string,
      request: SessionSlashRequest
    ) => Promise<HarnessSessionInfoLike | undefined>
    renameSession?: (sessionId: string, title: string) => Promise<{ ok: boolean }>
    setSessionSaved?: (
      sessionId: string,
      saved: boolean,
      label?: string
    ) => Promise<{ ok: boolean }>
    archiveSession?: (sessionId: string) => Promise<{ ok: boolean }>
    restoreSession?: (sessionId: string) => Promise<{ ok: boolean }>
    attachSession?: (sessionId: string) => Promise<HarnessSessionInfoLike>
    forkSession?: (
      sessionId: string,
      options?: { upToMessageIndex?: number; upToMessageId?: string }
    ) => Promise<HarnessSessionInfoLike>
    getHistory?: (sessionId: string) => Promise<{
      messages: HarnessHistoryMessageLike[]
      images?: unknown[]
      superseded?: boolean
    }>
    sendMessage?: (
      sessionId: string,
      content: string,
      images?: Array<[string, string]>
    ) => Promise<{ ok: boolean }>
    softInterrupt?: (
      sessionId: string,
      content: string,
      options?: {
        urgent?: boolean
        clientId?: string
        images?: Array<[string, string]>
      }
    ) => Promise<{ ok: boolean; error?: string; code?: string }>
    cancelSoftInterrupts?: (
      sessionId: string,
      interruptId?: string
    ) => Promise<{ ok: boolean; cancelled?: boolean; error?: string; code?: string }>
    cancel?: (sessionId: string) => Promise<{ ok: boolean }>
    respondToPermission?: (
      sessionId: string,
      requestId: string,
      decision: "allow" | "allow_always" | "deny"
    ) => Promise<{ ok: boolean }>
    respondToQuestion?: (
      sessionId: string,
      requestId: string,
      response: Record<string, unknown>
    ) => Promise<{ ok: boolean }>
    setPermissionMode?: (
      sessionId: string,
      mode: PermissionModeId
    ) => Promise<{ ok: boolean; error?: string }>
    getRuntimeInfo?: (sessionId: string) => Promise<{
      provider?: string
      model?: string
      reasoningEffort?: string
      reasoning_effort?: string
      routes?: HarnessModelRouteLike[]
    }>
    setModel?: (
      sessionId: string,
      model: string
    ) => Promise<{ ok: boolean; error?: string; code?: string }>
    setReasoningEffort?: (
      sessionId: string,
      effort: string
    ) => Promise<{ ok: boolean; error?: string; code?: string }>
    compact?: (sessionId: string) => Promise<CompactAnswer>
    getCapabilities?: (sessionId?: string) => Promise<CapabilitiesPayload | null>
    getConfig?: (sections?: string[]) => Promise<ConfigStatePayload | null>
    patchConfig?: (patch: Record<string, unknown>) => Promise<{
      ok: boolean
      state?: ConfigStatePayload
      error?: string
      code?: string
    }>
    runtimeCommand?: (
      sessionId: string,
      command: string,
      args?: string[]
    ) => Promise<{ command: string; data: unknown; message: string }>
    globalRuntimeCommand?: (
      command: string,
      args?: string[]
    ) => Promise<{ command: string; data: unknown; message: string }>
    onEvent?: (cb: (frame: Record<string, unknown>) => void) => () => void
  }
  fileChanges?: {
    get?: (sessionId: string) => Promise<FileChangesSnapshot>
    diff?: (
      sessionId: string,
      filePath: string
    ) => Promise<FileChangeDiffPayload | null>
    action?: (
      sessionId: string,
      action: FileChangeActionKind,
      opts?: { path?: string; force?: boolean }
    ) => Promise<FileChangeActionResponse>
  }
  todos?: {
    get?: (
      sessionId: string
    ) => Promise<
      { sessionId: string; todos: SessionTodoItem[] } | SessionTodoItem[]
    >
  }
  workspace?: {
    getInfo?: () => Promise<WorkspaceInfo>
    setPath?: (targetPath: string) => Promise<WorkspaceInfo>
    ensure?: (
      targetPath: string,
      name?: string
    ) => Promise<{
      id: string
      name: string
      path: string
      canonicalPath: string
      created: boolean
    }>
    importProjectGroup?: (
      targetPath: string,
      sessionIds: string[],
      name?: string
    ) => Promise<{
      id: string
      name: string
      path: string
      canonicalPath: string
      created: boolean
    }>
    pickFolder?: () => Promise<WorkspaceInfo | null>
    pickFiles?: () => Promise<
      Array<{
        name: string
        path: string
        isDirectory: boolean
        dataUrl?: string
        mediaType?: string
      }>
    >
    captureAppshot?: () => Promise<{ name: string; dataUrl: string } | null>
    readFile?: (
      filePath: string,
      options?: { maxBytes?: number; sessionId?: string }
    ) => Promise<{
      pill: string
      path: string
      language: string
      startLine: number
      lines: string[]
      sizeBytes?: number
      truncated?: boolean
      isBinary?: boolean
      revision?: string
    }>
    writeFile?: (input: {
      filePath: string
      content: string
      expectedRevision?: string
      force?: boolean
    }) => Promise<{
      ok: boolean
      file?: {
        pill: string
        path: string
        language: string
        startLine: number
        lines: string[]
        sizeBytes?: number
        truncated?: boolean
        isBinary?: boolean
        revision?: string
      }
      conflict?: boolean
      currentRevision?: string
      error?: string
    }>
    getDroppedFilePath?: (file: File) => string
    resolveDroppedReferences?: (paths: string[]) => Promise<DroppedReference[]>
    findMentions?: (query: string, sessionId?: string) => Promise<WorkspaceMention[]>
    listFiles?: () => Promise<
      Array<{ path: string; name: string; sizeBytes: number; language: string }>
    >
    listRecent?: () => Promise<
      Array<{ name: string; path: string; lastOpenedAt: number }>
    >
  }
  storage?: {
    getPreferences?: () => Promise<
      Partial<SettingsState["preferences"]> & { useAllCredits?: boolean }
    >
    updatePreferences?: (
      patch: Partial<SettingsState["preferences"]> & { useAllCredits?: boolean }
    ) => Promise<
      Partial<SettingsState["preferences"]> & { useAllCredits?: boolean }
    >
    getSessionStore?: () => Promise<{
      sessions: SessionSummary[]
      turns: ExecutionTurn[]
    }>
    saveSessionStore?: (store: {
      sessions: SessionSummary[]
      turns: ExecutionTurn[]
    }) => Promise<{ sessions: SessionSummary[]; turns: ExecutionTurn[] }>
    getTemplates?: () => Promise<PersistedComposerTemplate[]>
    saveTemplate?: (input: {
      id?: string
      kind: "spreadsheet" | "presentation" | "document"
      name: string
      description: string
      promptSpec: string
      accent?: "emerald" | "navy" | "amber" | "forest" | "obsidian"
    }) => Promise<PersistedComposerTemplate[]>
    deleteTemplate?: (id: string) => Promise<PersistedComposerTemplate[]>
    getSidebarState?: () => Promise<SidebarState>
    saveSidebarState?: (state: SidebarState) => Promise<SidebarState>
    onSidebarStateChange?: (cb: (state: SidebarState) => void) => () => void
  }
  extensions?: {
    list?: () => Promise<ExtensionSnapshotBridgePayload>
    upsertMcp?: (input: {
      id: string
      scope?: "global" | "workspace"
      type?: string
      command?: string
      args?: string[]
      url?: string
      headers?: Record<string, string>
      env?: Record<string, string>
      timeout?: number
      expectedRevision?: string
      clearFields?: string[]
    }) => Promise<ExtensionSnapshotBridgePayload>
    removeMcp?: (
      id: string,
      scope?: "global" | "workspace"
    ) => Promise<ExtensionSnapshotBridgePayload>
    createSkill?: (input: {
      name: string
      description: string
      instructions?: string
    }) => Promise<ExtensionSnapshotBridgePayload>
    installSkill?: (input: {
      source: string
      skills?: string[]
      scope?: "global" | "project"
    }) => Promise<{
      ok: boolean
      source: string
      installedCount: number
      message: string
      snapshot?: ExtensionSnapshotBridgePayload
    }>
    toggleSkill?: (skillId: string) => Promise<ExtensionSnapshotBridgePayload>
    readInstruction?: (filePath: string) => Promise<InstructionFilePayload>
    writeInstruction?: (
      filePath: string,
      content: string
    ) => Promise<InstructionFilePayload>
  }
  git?: {
    getChanges?: () => Promise<ChangesState | null>
    getFileDiff?: (filePath: string) => Promise<InlineDiffHunkLine[]>
    getCommits?: () => Promise<GitCommitSummary[]>
    listBranches?: () => Promise<{ current: string; branches: string[] }>
    checkoutBranch?: (
      branch: string
    ) => Promise<{ ok: boolean; branch: string; error?: string }>
    createBranch?: (
      branch: string,
      checkout?: boolean
    ) => Promise<{ ok: boolean; branch: string; error?: string }>
    fetch?: () => Promise<GitSyncActionResult>
    pull?: () => Promise<GitSyncActionResult>
    push?: (setUpstream?: boolean) => Promise<GitSyncActionResult>
    init?: () => Promise<GitSyncActionResult>
    createWorktree?: (
      baseBranch?: string,
      options?: { switchWorkspace?: boolean }
    ) => Promise<{
      ok: boolean
      path: string
      branch: string
      project: string
      error?: string
    }>
    toggleStage?: (
      filePath: string,
      staged: boolean
    ) => Promise<ChangesState | null>
    stageAll?: (staged: boolean) => Promise<ChangesState | null>
    discardFile?: (filePath: string) => Promise<ChangesState | null>
    commit?: (message: string) => Promise<{
      hash: string
      branch: string
      message: string
      committedCount: number
      committedAt: string
    }>
    createPr?: (input: {
      baseBranch: string
      headBranch: string
      title: string
      summary: string
    }) => Promise<{
      id: string
      url: string
      baseBranch: string
      headBranch: string
      title: string
      summary: string
      createdAt: string
    }>
  }
  terminal?: {
    runCommand?: (command: string) => Promise<TerminalCommandResult>
    ptyCreate?: (input: {
      sessionId: string
      cwd?: string
      cols?: number
      rows?: number
    }) => Promise<{ ok: boolean; cwd: string; shell: string }>
    ptyWrite?: (sessionId: string, data: string) => Promise<{ ok: boolean }>
    ptyResize?: (
      sessionId: string,
      cols: number,
      rows: number
    ) => Promise<{ ok: boolean }>
    ptyKill?: (sessionId: string) => Promise<{ ok: boolean }>
    onPtyData?: (
      cb: (payload: { sessionId: string; data: string }) => void
    ) => () => void
    onPtyExit?: (
      cb: (payload: { sessionId: string; exitCode: number }) => void
    ) => () => void
  }
  auth?: {
    getState?: () => Promise<RayuAuthState>
    refresh?: () => Promise<RayuAuthState>
    getModelAccessDetail?: (modelCode: string) => Promise<RayuModelAccessDetail>
    acceptModelPolicy?: (input: {
      modelCode: string
      acceptedPolicyVersion: number
      agreeToPolicy: boolean
    }) => Promise<RayuModelAccessDetail>
    cancelModelAccessRequest?: (
      modelCode: string
    ) => Promise<RayuModelAccessDetail>
    signInWithBrowser?: () => Promise<RayuAuthState>
    cancelSignIn?: () => Promise<RayuAuthState>
    signInWithApiKey?: (apiKey: string) => Promise<RayuAuthState>
    completeCallback?: (callbackUrl: string) => Promise<RayuAuthState>
    setLimitMode?: (mode: "gated" | "full_credits") => Promise<RayuAuthState>
    signOut?: () => Promise<RayuAuthState>
    onAuthChange?: (cb: (state: RayuAuthState) => void) => () => void
  }
  cloud?: {
    streamChat?: (input: {
      sessionId: string
      model: string
      messages: CloudChatMessage[]
      reasoningEffort?: string
    }) => Promise<{ ok: boolean }>
    cancelStream?: (sessionId: string) => Promise<{ ok: boolean }>
  }
  native?: {
    openInExcel?: (
      filePath: string,
      sessionId?: string
    ) => Promise<{ ok: boolean; error?: string }>
    openInWord?: (
      filePath: string,
      sessionId?: string
    ) => Promise<{ ok: boolean; error?: string }>
    openInPowerPoint?: (input: {
      filePath?: string
      fileName?: string
      title: string
      slides: Array<{
        id: string
        kicker?: string
        title: string
        subtitle?: string
        body: string
        bullets?: string[]
        metrics?: Array<{ label: string; value: string; note?: string }>
        notes?: string
        layout?: "cover" | "scorecard" | "two-col" | "decisions" | "bullets"
      }>
      dirty?: boolean
      expectedMtimeMs?: number
    }) => Promise<{
      ok: boolean
      filePath: string
      conflict?: boolean
      savedAsCopy?: boolean
    }>
    openInVSCode?: (
      targetPath: string,
      line?: number,
      sessionId?: string
    ) => Promise<{ ok: boolean; error?: string }>
    openExternal?: (url: string) => Promise<{ ok: boolean }>
    revealInFinder?: (targetPath: string) => Promise<{ ok: boolean }>
    openPath?: (
      filePath: string,
      sessionId?: string
    ) => Promise<{ ok: boolean; filePath?: string; error?: string }>
    setKeepAwake?: (enabled: boolean) => Promise<{ ok: boolean; enabled: boolean }>
  }
  office?: {
    pickExcelFile?: () => Promise<OfficeExcelWorkbookData | null>
    readExcel?: (
      filePath: string,
      sessionId?: string
    ) => Promise<OfficeExcelWorkbookData>
    writeExcel?: (input: {
      filePath: string
      sheets: OfficeExcelSheetPayload[]
      expectedMtimeMs?: number
    }) => Promise<{
      ok: boolean
      filePath: string
      sheetCount: number
      rowCount: number
      conflict?: boolean
      workbook?: OfficeExcelWorkbookPayload
    }>
    pickPowerPointFile?: () => Promise<OfficePowerPointDeckPayload | null>
    readPowerPoint?: (
      filePath: string,
      sessionId?: string
    ) => Promise<OfficePowerPointDeckPayload>
    pickWordFile?: () => Promise<OfficeWordDocumentPayload | null>
    readWord?: (
      filePath: string,
      sessionId?: string
    ) => Promise<OfficeWordDocumentPayload>
    writeWord?: (input: {
      filePath?: string
      fileName?: string
      title: string
      subtitle?: string
      author?: string
      blocks: OfficeWordBlockInput[]
      expectedMtimeMs?: number
    }) => Promise<{
      ok: boolean
      filePath: string
      blockCount: number
      wordCount: number
      document: OfficeWordDocumentPayload
      conflict?: boolean
      patched?: boolean
    }>
    pickMarkdownFile?: () => Promise<OfficeMarkdownPayload | null>
    readMarkdown?: (
      filePath: string,
      sessionId?: string
    ) => Promise<OfficeMarkdownPayload>
    createPowerPoint?: (input: {
      filePath?: string
      fileName?: string
      title: string
      slides: Array<{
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
      }>
      expectedMtimeMs?: number
    }) => Promise<{
      ok: boolean
      filePath: string
      slideCount: number
      conflict?: boolean
      patched?: boolean
      savedAsCopy?: boolean
      reason?: string
      title?: string
      slides?: Array<{
        id?: string
        kicker?: string
        title: string
        subtitle?: string
        body: string
        bullets?: string[]
        metrics?: Array<{ label: string; value: string; note?: string }>
        notes?: string
        layout?: "cover" | "scorecard" | "bullets"
      }>
    }>
  }
  desktop?: {
    onArtifact?: (cb: (artifact: DesktopArtifactEvent) => void) => () => void
    getZoomFactor?: () => number
    setTitleRowZoom?: (zoom: number) => Promise<void>
    onConfirmQuit?: (cb: (prompt: DesktopQuitPrompt) => void) => () => void
    replyQuit?: (id: number, action: "shown" | "stay" | "quit") => Promise<void>
    onFullScreenChange?: (cb: (payload: { fullScreen: boolean }) => void) => () => void
    onOpenSession?: (cb: (payload: { sessionId?: string }) => void) => () => void
  }
  media?: {
    inspect?: (
      filePath: string,
      sessionId?: string
    ) => Promise<MediaAssetDescriptor>
    pick?: (
      category?: MediaAssetCategory | "any"
    ) => Promise<MediaAssetDescriptor | null>
  }
  browser?: {
    navigate?: (url: string) => Promise<{ ok: boolean; url: string; title: string; error?: string }>
    snapshot?: () => Promise<{
      ok: boolean
      url: string
      title: string
      refCount: number
      tree: string
      error?: string
    }>
    click?: (ref: string) => Promise<{ ok: boolean; message: string }>
    type?: (
      ref: string,
      text: string,
      submit?: boolean
    ) => Promise<{ ok: boolean; message: string }>
    screenshot?: () => Promise<{
      ok: boolean
      url: string
      title: string
      dataUrl: string
      error?: string
    }>
    onEnsureOpen?: (cb: (payload: { url?: string }) => void) => () => void
  }
  telegram?: {
    getState?: () => Promise<TelegramState>
    startHosted?: (replaceExisting?: boolean) => Promise<TelegramState>
    connectBotToken?: (input: {
      botToken: string
      allowedChatId?: string
      replaceExisting?: boolean
    }) => Promise<TelegramState>
    disconnect?: (localOnly?: boolean) => Promise<TelegramState>
    resolveApproval?: (
      approvalId: string,
      decision: "approved" | "denied"
    ) => Promise<TelegramState>
    setRemoteUninstall?: (enabled: boolean) => Promise<TelegramState>
    selectSession?: (sessionId: string) => Promise<TelegramState>
    sendTestPing?: () => Promise<{
      ok: boolean
      target?: string
      chatId?: string
    }>
  }
  agents?: {
    getState?: (sessionId?: string) => Promise<AgentsState>
    setRoleModel?: (input: {
      role: AgentRoleId
      model: string
      scope: "global" | "session"
      sessionId?: string
    }) => Promise<AgentsState>
    setSubagentModel?: (input: {
      model: string
      scope?: "global" | "session"
      sessionId?: string
    }) => Promise<AgentsState>
    setSubagentEffort?: (input: {
      effort: string
      scope?: "global" | "session"
      sessionId?: string
    }) => Promise<AgentsState>
    upsertProfile?: (input: {
      name: string
      model: string
      effort?: string | null
      description?: string
      scope: "global" | "session"
      sessionId?: string
    }) => Promise<AgentsState>
    deleteProfile?: (input: {
      name: string
      scope: "global" | "session"
      sessionId?: string
    }) => Promise<AgentsState>
  }
  app?: {
    getVersionInfo?: () => Promise<AppVersionInfo>
  }
  updater?: {
    getState?: () => Promise<DesktopUpdateState>
    checkNow?: (opts?: {
      channel?: DesktopUpdateChannel
      force?: boolean
    }) => Promise<DesktopUpdateState>
    downloadUpdate?: () => Promise<DesktopUpdateState>
    installUpdate?: (opts?: { relaunch?: boolean }) => Promise<DesktopUpdateState>
    dismissUpdate?: (version?: string) => Promise<DesktopUpdateState>
    setPreferences?: (patch: {
      autoUpdateEnabled?: boolean
      updateChannel?: DesktopUpdateChannel
    }) => Promise<DesktopUpdateState>
    onStateChange?: (cb: (state: DesktopUpdateState) => void) => () => void
  }
  notifications?: {
    getState?: () => Promise<DesktopPopMessagesSnapshot>
    refresh?: () => Promise<DesktopPopMessagesSnapshot>
    markSeen?: (ids: number[]) => Promise<DesktopPopMessagesSnapshot>
    onChange?: (
      cb: (snapshot: DesktopPopMessagesSnapshot) => void
    ) => () => void
  }
}

export type DesktopPopMessageTone = "info" | "success" | "warning" | "danger"

export interface DesktopPopMessage {
  id: number
  title: string | null
  body: string
  tone: DesktopPopMessageTone
  ctaLabel: string | null
  ctaUrl: string | null
  imageUrl: string | null
  updatedAt: string | null
}

export interface DesktopPopMessagesSnapshot {
  active: DesktopPopMessage[]
  unseen: DesktopPopMessage[]
  seenIds: number[]
  fetchedAt: number
  webBase?: string
}

declare global {
  interface Window {
    rayu?: RayuBridgeApi
  }
}

function getBridge(): RayuBridgeApi | undefined {
  if (typeof window === "undefined") return undefined
  return window.rayu
}

const IS_TEST_ENV = import.meta.env.MODE === "test"

const IS_DEV_SERVER =
  Boolean(import.meta.env.DEV) &&
  !IS_TEST_ENV &&
  typeof window !== "undefined" &&
  window.location.protocol.startsWith("http")

const localHarnessListeners = new Set<
  (frame: Record<string, unknown>) => void
>()

function emitLocalHarnessFrame(frame: Record<string, unknown>): void {
  for (const listener of localHarnessListeners) {
    listener(frame)
  }
}

async function devAuthFetch<T>(
  route: string,
  options?: { method?: "GET" | "POST"; body?: unknown }
): Promise<T> {
  const res = await fetch(`/__rayu_dev/${route}`, {
    method: options?.method ?? "GET",
    headers: options?.body
      ? { "Content-Type": "application/json" }
      : undefined,
    body: options?.body ? JSON.stringify(options.body) : undefined,
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (HTTP ${res.status})`)
  }
  return data
}

let lastKnownDaemonLive = false
let lastActiveHarnessSessionId: string | null = null
let lastKnownAuthState: RayuAuthState | null = null
let hasFreshCloudAuth = false
let lastListedModelOptions: ModelOption[] = []
let authStateVersion = 0
let inFlightModelsRefresh: {
  key: string
  promise: Promise<ModelOption[]>
} | null = null
const lastSyncedModelBySession = new Map<string, string>()
const lastSyncedEffortBySession = new Map<string, string>()
const pendingEffortBySession = new Map<string, string>()

function getAuthIdentityKey(authState: RayuAuthState | null | undefined): string {
  if (!authState?.signedIn) return "signed-out"
  const userId = authState.user?.id
  const userEmail = authState.user?.email?.trim().toLowerCase() ?? ""
  const userPart =
    userId !== undefined && userId !== null
      ? `id:${String(userId)}`
      : userEmail
        ? `email:${userEmail}`
        : "unknown"
  return `${authState.method}|${authState.apiBase ?? ""}|${authState.gatewayBase ?? ""}|${userPart}`
}

function setLastKnownAuthState(
  next: RayuAuthState | null,
  options?: { fresh?: boolean }
): void {
  const prevKey = getAuthIdentityKey(lastKnownAuthState)
  const nextKey = getAuthIdentityKey(next)
  lastKnownAuthState = next
  const nextFresh =
    next?.modelsFresh !== undefined
      ? next.modelsFresh
      : Boolean(options?.fresh)
  if (prevKey !== nextKey) {
    authStateVersion += 1
    hasFreshCloudAuth = nextFresh
    lastListedModelOptions = []
    lastActiveHarnessSessionId = null
    inFlightModelsRefresh = null
  } else if (next?.modelsFresh !== undefined || options?.fresh !== undefined) {
    hasFreshCloudAuth = nextFresh
  }
}

function isLiveHarnessSessionId(sessionId?: string | null): sessionId is string {
  return Boolean(sessionId && sessionId.trim().length > 0 && !sessionId.startsWith("ses_"))
}

async function resolveLiveHarnessSessionId(
  explicitSessionId?: string | null
): Promise<string | null> {
  if (isLiveHarnessSessionId(explicitSessionId)) {
    lastActiveHarnessSessionId = explicitSessionId
    return explicitSessionId
  }
  const activeSid = useAppStore.getState().activeSessionId
  if (isLiveHarnessSessionId(activeSid)) {
    lastActiveHarnessSessionId = activeSid
    return activeSid
  }
  if (isLiveHarnessSessionId(lastActiveHarnessSessionId)) {
    return lastActiveHarnessSessionId
  }
  const bridge = getBridge()
  if (bridge?.harness?.listSessions && (await isHarnessLive())) {
    try {
      const liveSessions = await bridge.harness.listSessions({
        includeExternal: false,
      })
      const firstLive = liveSessions.find(
        (s) => isLiveHarnessSessionId(s.session_id) && !s.archived
      )
      if (firstLive) {
        lastActiveHarnessSessionId = firstLive.session_id
        return firstLive.session_id
      }
    } catch {
      // Ignore probe failure and fall through to fallback catalog
    }
  }
  return null
}

function hydrateSessionRuntimeInfo(
  sessionId: string,
  info: {
    provider?: string
    model?: string
    reasoningEffort?: string
    reasoning_effort?: string
  }
): void {
  const rawEffort =
    typeof info.reasoningEffort === "string"
      ? info.reasoningEffort
      : typeof info.reasoning_effort === "string"
        ? info.reasoning_effort
        : undefined
  const trimmedEffort = rawEffort?.trim().toLowerCase()
  const cleanEffort =
    trimmedEffort && trimmedEffort !== "auto" ? trimmedEffort : undefined
  const model = typeof info.model === "string" && info.model.trim() ? info.model.trim() : undefined
  const provider =
    typeof info.provider === "string" && info.provider.trim()
      ? info.provider.trim()
      : undefined

  useAppStore.getState().setSessionModelInfo(sessionId, {
    provider,
    model,
    reasoningEffort: cleanEffort,
  })
  if (model) {
    const spec = formatHarnessModelSpec(model, provider)
    if (spec) {
      lastSyncedModelBySession.set(sessionId, spec)
    }
  }
  if (cleanEffort) {
    lastSyncedEffortBySession.set(sessionId, cleanEffort)
  } else {
    lastSyncedEffortBySession.delete(sessionId)
  }
}

function resolveRayuCloudFallbackEffort(entry: RayuCloudModelEntry): {
  supportedEfforts: string[]
  defaultEffort?: string
} {
  if (entry.supportsReasoning === false) {
    return { supportedEfforts: [] }
  }
  const hasExplicitEfforts = Array.isArray(entry.supportedEfforts)
  const serverEfforts = hasExplicitEfforts
    ? (entry.supportedEfforts ?? [])
        .map((v) => v.trim().toLowerCase())
        .filter((v) => v.length > 0 && v !== "auto" && !v.startsWith("swarm"))
    : []
  if (hasExplicitEfforts && serverEfforts.length === 0) {
    return { supportedEfforts: [] }
  }
  const supportedEfforts = hasExplicitEfforts
    ? serverEfforts
    : [...RAYU_FALLBACK_EFFORTS]
  const rawDefault = entry.defaultEffort?.trim().toLowerCase()
  // Like the engine: DeepSeek starts at its own default, other models at "low".
  const usualDefault = entry.code.toLowerCase().includes("deepseek")
    ? "high"
    : "low"
  const defaultEffort =
    rawDefault &&
    rawDefault !== "auto" &&
    supportedEfforts.includes(rawDefault)
      ? rawDefault
      : supportedEfforts.includes(usualDefault)
        ? usualDefault
        : supportedEfforts[0]
  return {
    supportedEfforts,
    ...(defaultEffort ? { defaultEffort } : {}),
  }
}

const LOCKED_MODEL_STATUSES = new Set([
  "request_required",
  "request_pending",
  "request_rejected",
  "policy_acceptance_required",
  "identity_verification_required",
  "permission_required",
  "denied",
])

function isLockedModelStatus(status?: string): boolean {
  return Boolean(status && LOCKED_MODEL_STATUSES.has(status))
}

function isGovernanceGatedStatus(status?: string): boolean {
  return isLockedModelStatus(status) || status === "plan_required"
}

const GOVERNANCE_META_KEYS = [
  "accessMode",
  "requestUrl",
  "requiresPolicy",
  "policyVersion",
  "policyTitle",
] as const

function applyGovernanceField(
  next: ModelOption,
  cloud: RayuCloudModelEntry,
  key: (typeof GOVERNANCE_META_KEYS)[number],
  clearMissing: boolean
): void {
  const value = cloud[key]
  if (value !== undefined) {
    Object.assign(next, { [key]: value })
  } else if (clearMissing) {
    delete next[key]
  }
}

function buildRayuCloudModelOption(
  entry: RayuCloudModelEntry,
  options?: {
    provider?: string
    available?: boolean
    recommended?: boolean
  }
): ModelOption {
  const effortMeta = resolveRayuCloudFallbackEffort(entry)
  const display = presentModelRoute({
    model: entry.code,
    provider: "rayu",
    label: entry.label,
    detail: entry.description,
    discountPercent: entry.discountPercent,
  })
  return {
    id: entry.code,
    label: display.label,
    subtitle: display.detail || undefined,
    provider: options?.provider ?? "rayu",
    apiMethod: "rayu",
    ...(options?.available !== undefined ? { available: options.available } : {}),
    ...(options?.recommended !== undefined
      ? { recommended: options.recommended }
      : {}),
    ...(entry.contextWindow ? { contextWindow: entry.contextWindow } : {}),
    supportedEfforts: effortMeta.supportedEfforts,
    ...(effortMeta.defaultEffort
      ? { defaultEffort: effortMeta.defaultEffort }
      : {}),
    ...(entry.accessMode ? { accessMode: entry.accessMode } : {}),
    ...(entry.accessStatus ? { accessStatus: entry.accessStatus } : {}),
    ...(entry.requestUrl ? { requestUrl: entry.requestUrl } : {}),
    ...(entry.requiresPolicy !== undefined
      ? { requiresPolicy: entry.requiresPolicy }
      : {}),
    ...(entry.policyVersion !== undefined
      ? { policyVersion: entry.policyVersion }
      : {}),
    ...(entry.policyTitle ? { policyTitle: entry.policyTitle } : {}),
  }
}

function mergeRayuCloudGovernance(
  options: ModelOption[],
  authState: RayuAuthState | null,
  rawRoutes?: readonly {
    model?: string
    available?: boolean
    presentation?: unknown
  }[],
  mergeOptions?: { authoritative?: boolean }
): ModelOption[] {
  const authoritative = Boolean(mergeOptions?.authoritative)
  const cloudModels = authState?.allowedModels
  if (
    !authState?.signedIn ||
    !Array.isArray(cloudModels) ||
    (cloudModels.length === 0 && !authoritative)
  ) {
    return options
  }
  const enginePresentedCodes = new Set<string>()
  const rawAvailableByCode = new Map<string, boolean>()
  for (const raw of rawRoutes ?? []) {
    if (!raw.model) continue
    const key = raw.model.trim().replace(/^rayu:/i, "").toLowerCase()
    if (!key) continue
    if (hasEnginePresentationDetail(raw.presentation)) {
      enginePresentedCodes.add(key)
    }
    if (typeof raw.available === "boolean") {
      rawAvailableByCode.set(key, raw.available)
    }
  }
  const byCode = new Map<string, RayuCloudModelEntry>()
  for (const entry of cloudModels) {
    const key = entry.code.trim().replace(/^rayu:/i, "").toLowerCase()
    if (key) byCode.set(key, entry)
  }
  const matchedCodes = new Set<string>()
  const merged: ModelOption[] = []
  for (const opt of options) {
    const normProvider = opt.provider.trim().toLowerCase()
    const isRayu =
      normProvider === "rayu" ||
      normProvider === "rayu cloud" ||
      normProvider === "rayu-hosted" ||
      opt.apiMethod?.toLowerCase() === "rayu" ||
      /^rayu:/i.test(opt.id)
    if (!isRayu) {
      merged.push(opt)
      continue
    }
    const bareKey = opt.id.trim().replace(/^rayu:/i, "").toLowerCase()
    const cloud = byCode.get(bareKey)
    if (!cloud) {
      if (!authoritative) {
        merged.push(opt)
      }
      continue
    }
    matchedCodes.add(bareKey)
    const mergedSubtitle = enginePresentedCodes.has(bareKey)
      ? opt.subtitle ?? ""
      : mergeModelPickerDiscount(opt.subtitle, cloud.discountPercent)
    const baseSubtitlePatch =
      mergedSubtitle !== (opt.subtitle ?? "") ? { subtitle: mergedSubtitle } : {}

    const cloudStatus = cloud.accessStatus?.trim()
    const engineStatus = opt.accessStatus?.trim()
    const cloudLocked = isLockedModelStatus(cloudStatus)
    const cloudAllowed = cloudStatus === "allowed"
    const cloudExplicitNonAllowed = Boolean(cloudStatus) && !cloudAllowed
    const engineAllowed = engineStatus === "allowed"
    const engineGated = isGovernanceGatedStatus(engineStatus)
    const engineAffirmative =
      opt.available === true ||
      engineAllowed ||
      rawAvailableByCode.get(bareKey) === true
    const engineExplicitNonGatedStatus =
      Boolean(engineStatus) && !engineGated && !engineAllowed
    const canUnlock = authoritative && cloudAllowed
    const applyCloudNonAllowed =
      (authoritative && cloudExplicitNonAllowed) ||
      (!authoritative &&
        cloudLocked &&
        !engineAffirmative &&
        !engineGated &&
        !engineExplicitNonGatedStatus)

    if (applyCloudNonAllowed || canUnlock) {
      const next: ModelOption = {
        ...opt,
        ...baseSubtitlePatch,
        accessStatus: cloudStatus,
      }
      const clearMissing = canUnlock || opt.accessStatus !== cloudStatus
      for (const key of GOVERNANCE_META_KEYS) {
        applyGovernanceField(next, cloud, key, clearMissing)
      }
      if (applyCloudNonAllowed) {
        next.available = false
        next.recommended = false
      } else if (engineGated) {
        // Clear stale lock/plan-gate unavailability; preserve independent disabled/outage states.
        next.available = true
        delete next.unavailableReason
      }
      merged.push(next)
      continue
    }

    // Without an authoritative allowed/locked verdict, never strip engine governance
    // locks or alter unrelated availability.
    merged.push({
      ...opt,
      ...baseSubtitlePatch,
      ...(!engineGated && cloud.accessMode ? { accessMode: cloud.accessMode } : {}),
    })
  }

  if (!authoritative) {
    return merged
  }

  for (const entry of cloudModels) {
    const bareKey = entry.code.trim().replace(/^rayu:/i, "").toLowerCase()
    if (!bareKey || matchedCodes.has(bareKey)) continue
    const entryStatus = entry.accessStatus?.trim()
    const locked = isLockedModelStatus(entryStatus)
    if (entryStatus !== "allowed" && !locked) continue
    matchedCodes.add(bareKey)
    merged.push(
      buildRayuCloudModelOption(entry, {
        provider: "Rayu",
        available: !locked,
        recommended: false,
      })
    )
  }

  return merged
}

function resolveHarnessModelSpec(modelId: string): string {
  const normalized = modelId.trim().replace(/^rayu:/i, "").toLowerCase()
  const matched =
    lastListedModelOptions.find((m) => m.id === modelId) ??
    lastListedModelOptions.find(
      (m) => m.id.trim().replace(/^rayu:/i, "").toLowerCase() === normalized
    )
  if (matched) {
    return formatHarnessModelSpec(matched.id, matched.provider, matched.apiMethod)
  }
  const cloudMatched = lastKnownAuthState?.allowedModels?.find(
    (m) =>
      m.code === modelId ||
      m.code.trim().replace(/^rayu:/i, "").toLowerCase() === normalized
  )
  if (cloudMatched) {
    return formatHarnessModelSpec(cloudMatched.code, "rayu", "rayu")
  }
  return formatHarnessModelSpec(modelId)
}
let cachedAppVersionInfo: AppVersionInfo | null = null

function getFallbackAppVersion(): string {
  return cachedAppVersionInfo?.appVersion ?? "dev"
}

function formatShortBasename(pathLike: string): string {
  const cleaned = pathLike.replace(/[\\/]+$/, "")
  const parts = cleaned.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || cleaned || "workspace"
}

export function mapRustSwarmSnapshotToSwarmState(
  raw: unknown,
  requestedSwarmId?: string
): SwarmState | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>

  // Preserve direct/legacy SwarmState payloads (used in tests and direct mocks)
  if ("agents" in obj && Array.isArray(obj.agents)) {
    return {
      ...runtimeSwarm,
      ...(obj as Partial<SwarmState>),
      available: true,
    }
  }

  if (
    !("members" in obj) &&
    !("swarms" in obj) &&
    !("subagents" in obj) &&
    !("enabled" in obj)
  ) {
    return null
  }

  const normalized = normalizeRustSwarmStatus(raw, {
    selectedSwarmId: requestedSwarmId,
  })
  return {
    ...normalized.swarm,
    ...(normalized.swarms.length > 0 ? { swarms: normalized.swarms } : {}),
  }
}

/** Automation forms use display labels; the engine expects wire ids. Engines
 * up to v3.0.19 store but ignore the field; later ones enforce it and accept
 * both forms. */
function automationModeToWire(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[\s_-]/g, "")
  switch (key) {
    case "plan":
      return "plan"
    case "fullmanage":
      return "full_manage"
    case "autoedit":
    case "acceptedits":
      return "accept_edits"
    case "ask":
    case "default":
      return "default"
    case "orchestrator":
      return "orchestrator"
    default:
      return raw
  }
}

function normalizeAutomationPermissionBadge(
  raw?: string | null
): AutomationSchedule["modeBadge"] {
  const value = (raw ?? "").trim().toLowerCase()
  if (!value || value === "default" || value === "ask") return "Default"
  if (value.includes("plan") || value.includes("read")) return "Plan"
  if (
    value.includes("full") ||
    value.includes("manage") ||
    value.includes("yolo") ||
    value.includes("bypass")
  ) {
    return "Full Manage"
  }
  return "Auto-edit"
}

function formatOvernightDuration(minutes?: number | null): string {
  if (!minutes || minutes <= 0) return "8h"
  if (minutes < 60) return `${minutes}m`
  const hrs = Math.round((minutes / 60) * 10) / 10
  return `${hrs}h`
}

function formatIsoTimeShort(iso?: string | null): string {
  if (!iso) return "—"
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  return new Date(parsed).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

export function mapRustAutomationsState(input: {
  overnightList?: unknown
  schedulesList?: unknown
  ambientStatus?: unknown
  ambientApprovals?: unknown
  logsByRunId?: Record<string, string[]>
}): AutomationsState {
  const logsByRunId = input.logsByRunId ?? {}
  const running: OvernightRun[] = []
  const reports: MorningHandoffReport[] = []

  const overnightObj =
    input.overnightList && typeof input.overnightList === "object"
      ? (input.overnightList as Record<string, unknown>)
      : {}
  const rawRuns = Array.isArray(overnightObj.runs)
    ? (overnightObj.runs as Array<Record<string, unknown>>)
    : []

  for (const manifest of rawRuns) {
    const runId = String(manifest.run_id ?? manifest.id ?? "").trim()
    if (!runId) continue
    const rawStatus = String(manifest.status ?? "running").toLowerCase()
    const mission =
      typeof manifest.mission === "string" && manifest.mission.trim()
        ? manifest.mission.trim()
        : `Overnight run ${runId}`
    const workingDir =
      typeof manifest.working_dir === "string" && manifest.working_dir.trim()
        ? manifest.working_dir.trim()
        : undefined
    const taskSummary =
      manifest.task_summary && typeof manifest.task_summary === "object"
        ? (manifest.task_summary as Record<string, unknown>)
        : {}
    const taskCounts =
      taskSummary.counts && typeof taskSummary.counts === "object"
        ? (taskSummary.counts as Record<string, unknown>)
        : {}
    const taskCardsCount =
      typeof taskSummary.total === "number" ? taskSummary.total : 0
    const completedCards =
      typeof taskCounts.completed === "number"
        ? taskCounts.completed
        : typeof taskSummary.completed === "number"
          ? taskSummary.completed
          : typeof taskSummary.passed === "number"
            ? taskSummary.passed
            : 0
    const validationsGreen =
      typeof taskSummary.validated === "number"
        ? taskSummary.validated
        : completedCards

    if (
      rawStatus === "completed" ||
      rawStatus === "cancelled" ||
      rawStatus === "canceled" ||
      rawStatus === "failed"
    ) {
      const reportStatus: MorningHandoffReport["status"] =
        rawStatus === "failed"
          ? "Failed"
          : rawStatus === "cancelled" || rawStatus === "canceled"
            ? "Cancelled"
            : "Completed"
      reports.push({
        id: runId,
        title: mission,
        status: reportStatus,
        timestamp:
          formatIsoTimeShort(
            typeof manifest.completed_at === "string"
              ? manifest.completed_at
              : typeof manifest.updated_at === "string"
                ? manifest.updated_at
                : typeof manifest.started_at === "string"
                  ? manifest.started_at
                  : null
          ) || reportStatus,
        testsSummary: `${completedCards} / ${taskCardsCount} task cards completed${validationsGreen > 0 ? ` · ${validationsGreen} validated` : ""}`,
        credits: "local",
        kvWarmPct: 0,
        actionLabel: "Inspect review",
        targetRoute: "workspace",
      })
      continue
    }

    const mappedStatus: OvernightRun["status"] =
      rawStatus === "cancel_requested"
        ? "Cancelling"
        : rawStatus === "paused"
          ? "Paused"
          : "Running"

    const budgetMinutes =
      typeof manifest.budget_minutes === "number"
        ? manifest.budget_minutes
        : undefined
    const maxAgentsNum =
      typeof manifest.max_agents_guidance === "number"
        ? manifest.max_agents_guidance
        : 4

    running.push({
      id: runId,
      title: mission,
      status: mappedStatus,
      host: "local",
      ...(workingDir ? { repo: formatShortBasename(workingDir), workingDir } : {}),
      maxAgents: `max ${maxAgentsNum} agents`,
      duration: formatOvernightDuration(budgetMinutes),
      wakeTime: formatIsoTimeShort(
        typeof manifest.target_wake_at === "string"
          ? manifest.target_wake_at
          : null
      ),
      handoffTime: formatIsoTimeShort(
        typeof manifest.target_wake_at === "string"
          ? manifest.target_wake_at
          : null
      ),
      taskCardsCount,
      validationsGreen,
      eventLog: logsByRunId[runId] ?? ["Event log available on expand."],
      reviewAvailable: true,
    })
  }

  const schedulesObj =
    input.schedulesList && typeof input.schedulesList === "object"
      ? (input.schedulesList as Record<string, unknown>)
      : {}
  const rawSchedules = Array.isArray(schedulesObj.schedules)
    ? (schedulesObj.schedules as Array<Record<string, unknown>>)
    : []

  const schedules: AutomationSchedule[] = rawSchedules
    .filter((s) => typeof s.id === "string" && s.id.trim().length > 0)
    .map((s) => {
      const rec =
        s.recurrence && typeof s.recurrence === "object"
          ? (s.recurrence as Record<string, unknown>)
          : null
      const recurrenceKind: "once" | "cron" | "interval" =
        rec?.kind === "cron"
          ? "cron"
          : rec?.kind === "interval"
            ? "interval"
            : "once"
      const prompt = String(s.prompt ?? s.context ?? s.title ?? "").trim()
      const title =
        String(s.title ?? s.task_description ?? prompt).trim() ||
        "Scheduled task"
      const workingDir =
        typeof s.working_dir === "string" && s.working_dir.trim()
          ? s.working_dir.trim()
          : ""
      return {
        id: String(s.id),
        title,
        modeBadge: normalizeAutomationPermissionBadge(
          typeof s.permission_mode === "string" ? s.permission_mode : undefined
        ),
        cronSummary:
          typeof s.cron_summary === "string" && s.cron_summary.trim()
            ? s.cron_summary.trim()
            : typeof s.next_run === "string" && s.next_run.trim()
              ? s.next_run.trim()
              : "Scheduled",
        repo: workingDir ? formatShortBasename(workingDir) : "ambient",
        ...(workingDir ? { workingDir } : {}),
        description: prompt || title,
        enabled: typeof s.enabled === "boolean" ? s.enabled : true,
        prompt,
        recurrenceKind,
        ...(recurrenceKind === "cron" && typeof rec?.expr === "string"
          ? { cronExpr: rec.expr }
          : {}),
        ...(recurrenceKind === "interval" &&
        typeof rec?.every_minutes === "number"
          ? { everyMinutes: rec.every_minutes }
          : {}),
        nextRunAt: typeof s.next_run === "string" ? s.next_run : null,
        lastRunAt: typeof s.last_run_at === "string" ? s.last_run_at : null,
        lastStatus: typeof s.last_status === "string" ? s.last_status : null,
        lastSessionId:
          typeof s.last_session_id === "string" ? s.last_session_id : null,
        lastError: typeof s.last_error === "string" ? s.last_error : null,
      }
    })

  const ambientStatusObj =
    input.ambientStatus && typeof input.ambientStatus === "object"
      ? (input.ambientStatus as Record<string, unknown>)
      : {}
  const ambientApprovalsObj =
    input.ambientApprovals && typeof input.ambientApprovals === "object"
      ? (input.ambientApprovals as Record<string, unknown>)
      : {}
  const rawApprovals = Array.isArray(ambientApprovalsObj.approvals)
    ? (ambientApprovalsObj.approvals as Array<Record<string, unknown>>)
    : Array.isArray(ambientStatusObj.pending_approvals)
      ? (ambientStatusObj.pending_approvals as Array<Record<string, unknown>>)
      : []

  const ambientApprovals: AmbientApprovalItem[] = rawApprovals
    .filter((a) => typeof a.id === "string" && a.id.trim().length > 0)
    .map((a) => ({
      id: String(a.id),
      toolName: String(a.tool_name ?? a.tool ?? a.action ?? "Action"),
      summary: String(
        a.summary ?? a.command ?? a.description ?? a.reason ?? a.id
      ),
      ...(typeof a.description === "string"
        ? { description: a.description }
        : {}),
      sessionId: typeof a.session_id === "string" ? a.session_id : null,
      requestedAt:
        typeof a.created_at === "string"
          ? a.created_at
          : typeof a.requested_at === "string"
            ? a.requested_at
            : null,
      riskLevel: typeof a.risk_level === "string" ? a.risk_level : null,
    }))

  return {
    running,
    schedules,
    reports,
    ambientEnabled:
      typeof ambientStatusObj.enabled === "boolean"
        ? ambientStatusObj.enabled
        : undefined,
    ambientApprovals,
    available: true,
  }
}

let runtimeSessions: SessionSummary[] = []
/** Last full list from the engine, shown while the engine is unreachable. */
let lastLiveSessions: SessionSummary[] = []
let runtimeTurns: ExecutionTurn[] = []
let runtimeSessionsHydrated = false
let runtimeHydrationPromise: Promise<void> | null = null
const newlyCreatedEmptySessions = new Set<string>()

export class HistorySupersededError extends Error {
  constructor() {
    super("History request superseded by a newer session switch")
    this.name = "HistorySupersededError"
  }
}

export function clearNewlyCreatedEmptySession(sessionId: string): void {
  if (sessionId) {
    newlyCreatedEmptySessions.delete(sessionId)
  }
}
const runtimeSwarm: SwarmState = {
  swarmId: "idle",
  title: "No active swarm",
  planVersion: "v1",
  credits: "0.00 cr",
  kvCachePct: 0,
  agents: [],
  messages: [],
  planScopes: [],
  worktrees: [],
}
const runtimeAutomations: AutomationsState = {
  running: [],
  schedules: [],
  reports: [],
}
let runtimeTelegram: TelegramState = {
  mode: "hosted",
  connectedBotHandle: "@rayucode_bot",
  chatId: "Not paired",
  drivingSession: "None",
  mediaDelivery: "Disabled until paired",
  authPath: "~/.rayu/telegram-remote.json",
  pairingCommand: "rayu telegram link",
  pairingLink: "https://t.me/rayucode_bot",
  remoteUninstallEnabled: false,
  approvals: [],
  commands: mockTelegram.commands,
}

let mockAgents: AgentsState = {
  sessionId: null,
  subagentModel: null,
  subagentEffort: null,
  globalSubagentEffort: null,
  supportsSubagentEffort: true,
  inheritModel: "rayu:claude-sonnet-4-5",
  defaults: {
    swarm: "rayu:claude-sonnet-4-5",
    review: "architect",
    judge: null,
    memory: null,
    ambient: null,
  },
  overrides: {
    swarm: null,
    review: null,
    judge: null,
    memory: null,
    ambient: null,
  },
  effective: {
    swarm: "rayu:claude-sonnet-4-5",
    review: "rayu:claude-opus-4-5",
    judge: null,
    memory: null,
    ambient: null,
  },
  profiles: [
    {
      name: "architect",
      model: "rayu:claude-opus-4-5",
      effort: "high",
      description: "Systems design, architecture reviews, and complex debugging.",
      scope: "global",
    },
    {
      name: "coder",
      model: "rayu:claude-sonnet-4-5",
      effort: "medium",
      description: "Fast feature implementation, refactoring, and unit tests.",
      scope: "global",
    },
  ],
  globalProfiles: [
    {
      name: "architect",
      model: "rayu:claude-opus-4-5",
      effort: "high",
      description: "Systems design, architecture reviews, and complex debugging.",
      scope: "global",
    },
    {
      name: "coder",
      model: "rayu:claude-sonnet-4-5",
      effort: "medium",
      description: "Fast feature implementation, refactoring, and unit tests.",
      scope: "global",
    },
  ],
  sessionProfiles: [],
  swarmAllowlist: [],
  models: ["rayu:claude-sonnet-4-5", "rayu:claude-opus-4-5", "rayu:gpt-5.2"],
  routes: [
    {
      id: "rayu:claude-sonnet-4-5",
      label: "Claude Sonnet 4.5",
      provider: "rayu",
      model: "claude-sonnet-4-5",
      modelSpec: "rayu:claude-sonnet-4-5",
      available: true,
    },
    {
      id: "rayu:claude-opus-4-5",
      label: "Claude Opus 4.5",
      provider: "rayu",
      model: "claude-opus-4-5",
      modelSpec: "rayu:claude-opus-4-5",
      available: true,
    },
    {
      id: "rayu:gpt-5.2",
      label: "GPT-5.2",
      provider: "rayu",
      model: "gpt-5.2",
      modelSpec: "rayu:gpt-5.2",
      available: true,
    },
  ],
  configPath: "~/.rayu/config.toml",
  daemonConnected: true,
  daemonError: null,
}

let runtimeAgents: AgentsState = structuredClone(mockAgents)
const fallbackSubagentRules = new Map<string, string>()
const fallbackSubagentEfforts = new Map<string, string>()
let fallbackGlobalSubagentEffort: string | null = null

function fallbackAgentsState(sessionId?: string): AgentsState {
  const state = structuredClone(IS_TEST_ENV ? mockAgents : runtimeAgents)
  const id = sessionId?.trim() || null
  const rule = id ? fallbackSubagentRules.get(id) ?? null : null
  state.sessionId = id
  state.subagentModel = rule
  state.subagentSessionOverride = id ? rule : undefined
  state.subagentEffort = id ? fallbackSubagentEfforts.get(id) ?? null : undefined
  state.globalSubagentEffort = fallbackGlobalSubagentEffort
  state.supportsSubagentEffort = true
  state.overrides.swarm = rule
  state.effective.swarm = rule ?? state.defaults.swarm
  return state
}

export function isPhantomLiveDaemonTurn(turn: ExecutionTurn): boolean {
  if (turn.isLive) return false
  const hasAssistantOrWork =
    turn.answerIntro.trim().length > 0 ||
    turn.answerBullets.length > 0 ||
    turn.groups.length > 0 ||
    turn.notes.length > 0 ||
    (turn.timeline?.length ?? 0) > 0 ||
    turn.diffCard.lines.length > 0 ||
    Boolean(turn.outputArtifact)
  if (hasAssistantOrWork) return false

  const trimmedPrompt = turn.userPrompt.trim()
  if (trimmedPrompt === "Live daemon turn") return true
  if (
    !trimmedPrompt &&
    !(turn.userImages && turn.userImages.length > 0) &&
    !turn.userRefFiles &&
    !turn.compactedNotice
  ) {
    return true
  }
  return false
}

function normalizeWorkspacePath(raw?: string | null): string {
  return normalizeWorkspacePathKey(raw)
}

async function ensureRuntimeSessionsHydrated(): Promise<void> {
  if (runtimeSessionsHydrated || IS_TEST_ENV) return
  if (runtimeHydrationPromise) return runtimeHydrationPromise
  const bridge = getBridge()
  const getSessionStore = bridge?.storage?.getSessionStore
  if (!getSessionStore) {
    runtimeSessionsHydrated = true
    return
  }
  runtimeHydrationPromise = (async () => {
    try {
      const saved = await getSessionStore()
      if (Array.isArray(saved.sessions) && saved.sessions.length > 0) {
        const existingIds = new Set(runtimeSessions.map((s) => s.id))
        const merged = [
          ...runtimeSessions,
          ...saved.sessions.filter((s) => !existingIds.has(s.id)),
        ]
        runtimeSessions = merged.slice(0, 50)
      }
      let removedPhantomTurns = false
      if (Array.isArray(saved.turns) && saved.turns.length > 0) {
        const sanitizedSaved = saved.turns.filter((t) => {
          const phantom = isPhantomLiveDaemonTurn(t)
          if (phantom) removedPhantomTurns = true
          return !phantom
        })
        const existingTurnIds = new Set(runtimeTurns.map((t) => t.id))
        const mergedTurns = [
          ...sanitizedSaved.filter((t) => !existingTurnIds.has(t.id)),
          ...runtimeTurns,
        ]
        runtimeTurns = mergedTurns.slice(-500)
      }
      if (removedPhantomTurns) {
        persistRuntimeSessions()
      }
    } catch {
      // ignore storage read error
    } finally {
      runtimeSessionsHydrated = true
      runtimeHydrationPromise = null
    }
  })()
  return runtimeHydrationPromise
}

function persistRuntimeSessions(): void {
  if (IS_TEST_ENV) return
  const bridge = getBridge()
  if (!bridge?.storage?.saveSessionStore) return
  void bridge.storage
    .saveSessionStore({
      sessions: runtimeSessions.slice(0, 50),
      turns: runtimeTurns.slice(-500),
    })
    .catch(() => {})
}

const DEFAULT_SIGNED_OUT_AUTH_STATE: RayuAuthState = {
  signedIn: false,
  method: "none",
  signingIn: false,
  pendingAuthUrl: null,
  user: null,
  credits: null,
  allowedModels: [],
  apiBase: "https://api.rayucode.com/api",
  webBase: "https://rayucode.com",
  gatewayBase: "https://gateway.rayucode.com",
  error: null,
}

async function isHarnessLive(): Promise<boolean> {
  const bridge = getBridge()
  if (!bridge?.harness || !bridge?.daemon?.getStatus) return false
  if (lastKnownDaemonLive && !IS_TEST_ENV) return true
  try {
    const status = await bridge.daemon.getStatus()
    lastKnownDaemonLive = Boolean(status.connected && status.mode !== "demo")
    return lastKnownDaemonLive
  } catch {
    lastKnownDaemonLive = false
    return false
  }
}

export interface ExternalProjectSummary {
  id: string
  source: string
  name: string
  workingDir?: string | null
  sessionCount: number
  updatedAtMs?: number
  sessions: SessionSummary[]
}

export interface ImportExternalSessionInput {
  source: string
  external_session_id: string
  external_path?: string
  working_dir?: string
}

export interface ImportExternalSkipSummary {
  externalSessionId: string
  source: string
  reason: string
  message: string
  existingSessionId?: string | null
}

let inFlightSessionsList: Promise<SessionSummary[]> | null = null

const SWARM_STATUS_CACHE_TTL_MS = 2_000
let swarmStatusInFlight: Promise<unknown> | null = null
let swarmStatusInFlightGen = 0
let swarmStatusGeneration = 0
let swarmStatusCache: { data: unknown; fetchedAtMs: number } | null = null

function invalidateSwarmStatusCache(): void {
  swarmStatusGeneration += 1
  swarmStatusCache = null
}

function seedSwarmStatusCache(data: unknown): void {
  if (!data || typeof data !== "object" || Array.isArray(data)) return
  const rec = data as Record<string, unknown>
  if (Array.isArray(rec.members) || Array.isArray(rec.swarms)) {
    swarmStatusCache = { data, fetchedAtMs: Date.now() }
  }
}

async function fetchCoalescedRawSwarmStatus(): Promise<unknown> {
  const now = Date.now()
  if (
    swarmStatusCache &&
    now - swarmStatusCache.fetchedAtMs < SWARM_STATUS_CACHE_TTL_MS
  ) {
    return swarmStatusCache.data
  }
  const gen = swarmStatusGeneration
  if (swarmStatusInFlight && swarmStatusInFlightGen === gen) {
    return swarmStatusInFlight
  }
  const bridge = getBridge()
  if (!bridge?.harness?.globalRuntimeCommand || !(await isHarnessLive())) {
    swarmStatusCache = null
    return null
  }
  const promise = bridge.harness
    .globalRuntimeCommand("swarm", ["status"])
    .then((res) => {
      const data = res?.data ?? null
      if (swarmStatusGeneration === gen) {
        swarmStatusCache = { data, fetchedAtMs: Date.now() }
      }
      return data
    })
    .finally(() => {
      if (swarmStatusInFlight === promise) {
        swarmStatusInFlight = null
      }
    })
  swarmStatusInFlight = promise
  swarmStatusInFlightGen = gen
  return promise
}

export const ipcClient = {
  sessions: {
    async list(options?: {
      includeExternal?: boolean
      sources?: string[]
    }): Promise<SessionSummary[]> {
      const requestedSources = options?.sources?.filter(Boolean)
      const isFilteredRequest = Boolean(
        (requestedSources && requestedSources.length > 0) ||
          options?.includeExternal === false
      )
      if (!isFilteredRequest && inFlightSessionsList) {
        return inFlightSessionsList
      }
      const matchesRequestedSources = (session: SessionSummary): boolean => {
        if (!requestedSources || requestedSources.length === 0) return true
        const rawSource = (session.source ?? "rayu").toLowerCase()
        const group = sessionSourceToFilterGroup(rawSource)
        return requestedSources.some((src) => {
          const normalized = src.trim().toLowerCase()
          return (
            normalized === "all" ||
            normalized === rawSource ||
            normalized === group
          )
        })
      }
      const runFetch = (async () => {
        await ensureRuntimeSessionsHydrated()
        const bridge = getBridge()
        if (bridge?.harness?.listSessions && !IS_TEST_ENV && (await isHarnessLive())) {
          try {
            const liveSessions = await bridge.harness.listSessions({
              includeExternal: options?.includeExternal ?? true,
              ...(requestedSources && requestedSources.length > 0
                ? { sources: requestedSources }
                : {}),
            })
            lastKnownDaemonLive = true
            const mappedLive = liveSessions.map((info) => {
              const summary = mapSessionInfoToSummary(info)
              const cached = runtimeSessions.find((s) => s.id === summary.id)
              if (!cached) return summary
              const mergedUpdatedAtMs =
                Math.max(summary.updatedAtMs ?? 0, cached.updatedAtMs ?? 0) ||
                undefined
              const hasRealLiveTitle =
                Boolean(info.title?.trim()) &&
                summary.title !== "Untitled session"
              return {
                ...summary,
                title: hasRealLiveTitle
                  ? summary.title
                  : cached.title || summary.title,
                workingDir: summary.workingDir ?? cached.workingDir,
                updatedAtMs: mergedUpdatedAtMs,
                updatedAt:
                  info.status === "running"
                    ? "Live"
                    : formatRelativeTimestamp(
                        mergedUpdatedAtMs,
                        summary.updatedAt
                      ),
                connection: summary.connection ?? cached.connection ?? "local",
                modelId: cached.modelId ?? summary.modelId,
                modelLabel: cached.modelLabel ?? summary.modelLabel,
                effort: cached.effort ?? summary.effort,
                permissionMode: cached.permissionMode ?? summary.permissionMode,
              }
            })
            mappedLive.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
            if (!isFilteredRequest && !lastActiveHarnessSessionId) {
              const firstLive = mappedLive.find(
                (s) => isLiveHarnessSessionId(s.id) && !s.archived && !s.imported
              )
              if (firstLive) {
                lastActiveHarnessSessionId = firstLive.id
              }
            }
            if (!isFilteredRequest) lastLiveSessions = mappedLive
            return mappedLive
          } catch {
            // Fall through if daemon could not be reached
          }
        }
        if (!IS_TEST_ENV) {
          // Without this, every chat would vanish while the engine restarts.
          const byId = new Map(lastLiveSessions.map((s) => [s.id, s]))
          for (const s of runtimeSessions) {
            const live = byId.get(s.id)
            byId.set(
              s.id,
              live ? { ...live, archived: live.archived || s.archived } : s
            )
          }
          return Array.from(byId.values())
            .filter((s) => !s.archived && matchesRequestedSources(s))
            .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
        }
        return mockSessions.filter(matchesRequestedSources)
      })()
      if (isFilteredRequest) {
        return runFetch
      }
      inFlightSessionsList = runFetch.finally(() => {
        inFlightSessionsList = null
      })
      return inFlightSessionsList
    },
    async listExternalProjects(
      source?: string
    ): Promise<ExternalProjectSummary[]> {
      const bridge = getBridge()
      if (!bridge?.harness?.listExternalProjects || IS_TEST_ENV) {
        return []
      }
      if (!(await isHarnessLive())) {
        throw new Error(
          "Rayu daemon is offline. Reconnect the daemon to scan external sessions."
        )
      }
      const raw = await bridge.harness.listExternalProjects(source)
      return raw.map((proj) => ({
        id: proj.id,
        source: proj.source,
        name: proj.name,
        workingDir: proj.working_dir ?? null,
        sessionCount: proj.session_count,
        updatedAtMs: proj.updated_at_ms,
        sessions: proj.sessions.map((s) => mapSessionInfoToSummary(s)),
      }))
    },
    async importExternal(
      items: ImportExternalSessionInput[],
      options?: { forceResync?: boolean; forkOnConflict?: boolean }
    ): Promise<{
      sessions: SessionSummary[]
      skipped: ImportExternalSkipSummary[]
    }> {
      const bridge = getBridge()
      if (
        !bridge?.harness?.importExternalSessions ||
        IS_TEST_ENV ||
        !(await isHarnessLive())
      ) {
        return { sessions: [], skipped: [] }
      }
      const res = await bridge.harness.importExternalSessions({
        items,
        forceResync: options?.forceResync,
        forkOnConflict: options?.forkOnConflict,
      })
      return {
        sessions: res.sessions.map((s) => mapSessionInfoToSummary(s)),
        skipped: res.skipped.map((skip) => ({
          externalSessionId: skip.external_session_id,
          source: skip.source,
          reason: skip.reason,
          message: skip.message,
          existingSessionId: skip.existing_session_id ?? null,
        })),
      }
    },
    async listProjects(): Promise<ProjectGroup[]> {
      const bridge = getBridge()
      if (IS_TEST_ENV && !bridge?.workspace?.getInfo) {
        return MOCK_PROJECTS.map((p) => ({ ...p, sessions: [...p.sessions] }))
      }
      const liveSessions = await ipcClient.sessions.list()
      let activeInfo: { project: string; path: string } | null = null
      if (bridge?.workspace?.getInfo) {
        try {
          const info = await bridge.workspace.getInfo()
          activeInfo = { project: info.project, path: info.path }
        } catch {
          // ignore
        }
      }
      const groupsByNormPath = new Map<string, ProjectGroup>()
      const addOrGetGroup = (rawPath: string, name?: string) => {
        const cleanPath = stripTrailingSlashes(rawPath)
        const norm = normalizeWorkspacePath(cleanPath)
        if (!norm || isTempDirectoryPath(cleanPath)) return null
        const existing = groupsByNormPath.get(norm)
        if (existing) return existing
        const derivedName =
          name?.trim() ||
          cleanPath.split(/[\\/]/).filter(Boolean).pop() ||
          "Workspace"
        const created: ProjectGroup = {
          id: `proj_${derivedName}_${norm.slice(-12).replace(/[^a-zA-Z0-9]/g, "")}`,
          name: derivedName,
          path: cleanPath,
          expanded: true,
          sessions: [],
        }
        groupsByNormPath.set(norm, created)
        return created
      }

      if (activeInfo?.path) {
        addOrGetGroup(activeInfo.path, activeInfo.project)
      }

      for (const s of liveSessions) {
        if (s.archived) continue
        if (!s.workingDir || isTempDirectoryPath(s.workingDir)) continue
        const group = addOrGetGroup(s.workingDir, s.project)
        if (group) {
          group.sessions.push({
            id: s.id,
            title: s.title,
            workingDir: s.workingDir,
            updatedAtMs: s.updatedAtMs,
            updatedAt: s.updatedAt,
            connection: s.connection,
            saved: s.saved,
            source: s.source,
            externalSessionId: s.externalSessionId,
            externalPath: s.externalPath,
            externalProjectName: s.externalProjectName,
            imported: s.imported,
            syncStale: s.syncStale,
          })
        }
      }

      const groups = Array.from(groupsByNormPath.values())
      if (groups.length === 0 && !IS_TEST_ENV) {
        return []
      }
      return groups
    },
    async listRecents(): Promise<ProjectGroupSessionItem[]> {
      if (!IS_TEST_ENV) {
        const liveSessions = await ipcClient.sessions.list()
        return liveSessions
          .filter((s) => !s.archived && !isTempDirectoryPath(s.workingDir))
          .slice()
          .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
          .map((s) => ({
            id: s.id,
            title: s.title,
            workingDir: s.workingDir,
            updatedAtMs: s.updatedAtMs,
            updatedAt: s.updatedAt,
            connection: s.connection,
            saved: s.saved,
            source: s.source,
            externalSessionId: s.externalSessionId,
            externalPath: s.externalPath,
            externalProjectName: s.externalProjectName,
            imported: s.imported,
            syncStale: s.syncStale,
          }))
      }
      const createdRecents = mockSessions
        .filter((s) => !MOCK_RECENTS.some((r) => r.id === s.id))
        .map((s) => ({
          id: s.id,
          title: s.title,
          workingDir: s.workingDir,
          updatedAtMs: s.updatedAtMs,
          updatedAt: s.updatedAt,
          connection: s.connection,
        }))
      return [...createdRecents, ...MOCK_RECENTS]
    },
    async getGettingStarted(): Promise<GettingStartedItem[]> {
      mockGettingStarted = loadGettingStartedItems()
      return mockGettingStarted.map((item) => ({ ...item }))
    },
    async toggleGettingStarted(
      id: string,
      forceCompleted?: boolean
    ): Promise<GettingStartedItem[]> {
      mockGettingStarted = mockGettingStarted.map((item) =>
        item.id === id
          ? {
              ...item,
              completed:
                forceCompleted !== undefined ? forceCompleted : !item.completed,
            }
          : item
      )
      persistGettingStartedItems(mockGettingStarted)
      return mockGettingStarted.map((item) => ({ ...item }))
    },
    async createSession(input: {
      prompt: string
      project?: string
      workingDir?: string
      checkout?: string
      modelId?: string
      modelLabel?: string
      effort?: ReasoningEffort
      permissionMode?: PermissionModeId
    }): Promise<SessionSummary> {
      await ensureRuntimeSessionsHydrated()
      const bridge = getBridge()
      let resolvedWorkingDir = input.workingDir?.trim() || undefined
      if (!resolvedWorkingDir && bridge?.workspace?.getInfo && !IS_TEST_ENV) {
        try {
          const info = await bridge.workspace.getInfo()
          if (info?.path) resolvedWorkingDir = info.path
        } catch {
          // ignore
        }
      }
      const derivedTitle =
        input.prompt.trim().length > 48
          ? `${input.prompt.trim().slice(0, 48)}...`
          : input.prompt.trim() || "New session"
      const nowMs = Date.now()
      if (bridge?.harness?.createSession && !IS_TEST_ENV) {
        try {
          const live = await bridge.harness.createSession(
            resolvedWorkingDir,
            derivedTitle
          )
          lastKnownDaemonLive = true
          lastActiveHarnessSessionId = live.session_id
          newlyCreatedEmptySessions.add(live.session_id)
          if (
            input.modelId &&
            input.modelId !== "default" &&
            bridge.harness.setModel
          ) {
            const modelSpec = resolveHarnessModelSpec(input.modelId)
            if (modelSpec) {
              const modelRes = await bridge.harness
                .setModel(live.session_id, modelSpec)
                .catch(() => ({ ok: false }))
              if (modelRes?.ok !== false) {
                lastSyncedModelBySession.set(live.session_id, modelSpec)
              }
            }
          }
          const normalizedEffort = input.effort?.trim().toLowerCase()
          if (
            normalizedEffort &&
            normalizedEffort !== "auto" &&
            bridge.harness.setReasoningEffort
          ) {
            const effortRes = await bridge.harness
              .setReasoningEffort(live.session_id, normalizedEffort)
              .catch(() => ({ ok: false }))
            if (effortRes?.ok !== false) {
              lastSyncedEffortBySession.set(live.session_id, normalizedEffort)
            }
          }
          // Apply the composer's mode before the first turn. Without this a
          // new chat started from the main composer ran under the engine
          // default (Ask) whatever the picker showed.
          if (input.permissionMode && bridge.harness.setPermissionMode) {
            const permRes = await bridge.harness
              .setPermissionMode(live.session_id, input.permissionMode)
              .catch((error: unknown) => ({
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }))
            if (permRes?.ok === false) {
              throw new Error(
                permRes.error ?? "RayuCode core rejected the permission mode"
              )
            }
          }
          useAppStore.getState().setSessionModelInfo(live.session_id, {
            model:
              input.modelId && input.modelId !== "default"
                ? input.modelId
                : undefined,
            reasoningEffort:
              normalizedEffort && normalizedEffort !== "auto"
                ? normalizedEffort
                : undefined,
          })
          const mapped = mapSessionInfoToSummary(live)
          const summary: SessionSummary = {
            ...mapped,
            title: derivedTitle || mapped.title,
            workingDir: mapped.workingDir ?? resolvedWorkingDir,
            updatedAt: "Now",
            updatedAtMs: nowMs,
            connection: "local",
            modelId: input.modelId ?? mapped.modelId,
            modelLabel: input.modelLabel ?? mapped.modelLabel,
            effort: input.effort ?? mapped.effort,
            permissionMode: input.permissionMode ?? mapped.permissionMode,
          }
          runtimeSessions = [
            summary,
            ...runtimeSessions.filter((s) => s.id !== summary.id),
          ]
          persistRuntimeSessions()
          return summary
        } catch (error) {
          // Preserve the user's draft and target instead of creating an offline
          // session while the same daemon connection is recovering.
          if ((await ipcClient.daemon.getStatus()).reconnect) throw error
        }
      }

      const created: SessionSummary = {
        id: `ses_${nowMs}`,
        title: derivedTitle,
        project:
          input.project ??
          (resolvedWorkingDir
            ? resolvedWorkingDir.split(/[\\/]/).filter(Boolean).pop() ?? "Workspace"
            : "rayucode-v2"),
        workingDir: resolvedWorkingDir,
        checkout: input.checkout ?? "Local Checkout",
        branch: "main",
        updatedAt: "Now",
        updatedAtMs: nowMs,
        connection: "cloud",
        modelId: input.modelId ?? "",
        modelLabel: input.modelLabel ?? "Default",
        effort: input.effort ?? "Medium",
        permissionMode: input.permissionMode ?? "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      }
      runtimeSessions = [created, ...runtimeSessions]
      persistRuntimeSessions()
      if (IS_TEST_ENV) {
        mockSessions = [created, ...mockSessions]
      }
      return created
    },
    async archive(sessionId: string): Promise<void> {
      await ensureRuntimeSessionsHydrated()
      const bridge = getBridge()
      if (
        bridge?.harness?.archiveSession &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        await bridge.harness.archiveSession(sessionId)
      }
      runtimeSessions = runtimeSessions.map((s) =>
        s.id === sessionId ? { ...s, archived: true } : s
      )
      persistRuntimeSessions()
    },
    async restore(sessionId: string): Promise<void> {
      await ensureRuntimeSessionsHydrated()
      const bridge = getBridge()
      if (
        bridge?.harness?.restoreSession &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        await bridge.harness.restoreSession(sessionId)
      }
      runtimeSessions = runtimeSessions.map((s) =>
        s.id === sessionId ? { ...s, archived: false } : s
      )
      persistRuntimeSessions()
    },
    async setSaved(
      sessionId: string,
      saved: boolean,
      label?: string
    ): Promise<void> {
      await ensureRuntimeSessionsHydrated()
      const bridge = getBridge()
      if (
        bridge?.harness?.setSessionSaved &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        await bridge.harness.setSessionSaved(sessionId, saved, label)
      }
      runtimeSessions = runtimeSessions.map((s) =>
        s.id === sessionId ? { ...s, saved } : s
      )
      if (IS_TEST_ENV) {
        mockSessions = mockSessions.map((s) =>
          s.id === sessionId ? { ...s, saved } : s
        )
      }
      persistRuntimeSessions()
    },
    async rename(sessionId: string, title: string): Promise<void> {
      const clean = title.trim()
      if (!clean) return
      await ensureRuntimeSessionsHydrated()
      const bridge = getBridge()
      if (
        bridge?.harness?.renameSession &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        await bridge.harness.renameSession(sessionId, clean)
      }
      runtimeSessions = runtimeSessions.map((s) =>
        s.id === sessionId ? { ...s, title: clean } : s
      )
      if (IS_TEST_ENV) {
        mockSessions = mockSessions.map((s) =>
          s.id === sessionId ? { ...s, title: clean } : s
        )
      }
      persistRuntimeSessions()
    },
    async listPermissionModes(): Promise<PermissionModeOption[]> {
      if (!IS_TEST_ENV) {
        const caps = await ipcClient.harness.getCapabilities().catch(() => null)
        const liveModes = caps?.permission_modes
        if (Array.isArray(liveModes) && liveModes.length > 0) {
          const allowedIds = new Set<PermissionModeId>(
            liveModes
              .map((m): PermissionModeId | null => {
                const key = typeof m === "string" ? m : m.id
                if (key === "accept_edits" || key === "acceptEdits") return "acceptEdits"
                if (key === "full_manage" || key === "fullManage") return "fullManage"
                if (key === "default" || key === "plan" || key === "orchestrator") {
                  return key
                }
                return null
              })
              .filter((id): id is PermissionModeId => id !== null)
          )
          if (allowedIds.size > 0) {
            return MOCK_PERMISSION_MODES.filter((mode) =>
              allowedIds.has(mode.id)
            )
          }
        }
      }
      return [...MOCK_PERMISSION_MODES]
    },
  },

  models: {
    async list(sessionId?: string | null): Promise<ModelOption[]> {
      const bridge = getBridge()
      const listAuthVersion = authStateVersion
      if (bridge?.harness?.getRuntimeInfo && (await isHarnessLive())) {
        const usedCachedOnly =
          !isLiveHarnessSessionId(sessionId) &&
          !isLiveHarnessSessionId(useAppStore.getState().activeSessionId) &&
          isLiveHarnessSessionId(lastActiveHarnessSessionId)
        const targetSid = await resolveLiveHarnessSessionId(sessionId)
        if (targetSid) {
          try {
            const info = await bridge.harness.getRuntimeInfo(targetSid)
            hydrateSessionRuntimeInfo(targetSid, info)
            if (info.routes && info.routes.length > 0) {
              const mapped = mergeRayuCloudGovernance(
                mapModelRoutesToOptions(info.routes),
                lastKnownAuthState,
                info.routes,
                { authoritative: hasFreshCloudAuth }
              )
              if (authStateVersion === listAuthVersion) {
                lastListedModelOptions = mapped
              }
              return mapped
            }
          } catch {
            // If a stale cached session ID failed, clear it and probe once for a live session
            if (usedCachedOnly) {
              lastActiveHarnessSessionId = null
              const probedSid = await resolveLiveHarnessSessionId(null)
              if (probedSid && probedSid !== targetSid) {
                try {
                  const info = await bridge.harness.getRuntimeInfo(probedSid)
                  hydrateSessionRuntimeInfo(probedSid, info)
                  if (info.routes && info.routes.length > 0) {
                    const mapped = mergeRayuCloudGovernance(
                      mapModelRoutesToOptions(info.routes),
                      lastKnownAuthState,
                      info.routes,
                      { authoritative: hasFreshCloudAuth }
                    )
                    if (authStateVersion === listAuthVersion) {
                      lastListedModelOptions = mapped
                    }
                    return mapped
                  }
                } catch {
                  // Fall back to Rayu Cloud or curated catalog
                }
              }
            }
          }
        }
      }
      if (lastKnownAuthState?.signedIn) {
        if (lastKnownAuthState.allowedModels.length > 0) {
          const cloudOptions: ModelOption[] = [
            {
              id: "default",
              label: "Default",
              subtitle: "Recommended model",
              provider: "rayu",
              apiMethod: "rayu",
              recommended: true,
              supportedEfforts: [...RAYU_FALLBACK_EFFORTS],
              defaultEffort: "low",
            },
            ...lastKnownAuthState.allowedModels.map((m) => {
              const entryStatus = m.accessStatus?.trim()
              const available = entryStatus
                ? entryStatus === "allowed"
                : hasFreshCloudAuth
                  ? false
                  : undefined
              return buildRayuCloudModelOption(m, {
                provider: "rayu",
                available,
              })
            }),
          ]
          if (authStateVersion === listAuthVersion) {
            lastListedModelOptions = cloudOptions
          }
          return cloudOptions
        }
        if (hasFreshCloudAuth) {
          if (authStateVersion === listAuthVersion) {
            lastListedModelOptions = []
          }
          return []
        }
      }
      if (!IS_TEST_ENV) {
        return lastListedModelOptions.length > 0 ? [...lastListedModelOptions] : []
      }
      return [...MOCK_MODELS]
    },
    async refresh(sessionId?: string | null): Promise<ModelOption[]> {
      const startVersion = authStateVersion
      const refreshKey = `${startVersion}|${getAuthIdentityKey(lastKnownAuthState)}|${sessionId ?? ""}`
      if (inFlightModelsRefresh && inFlightModelsRefresh.key === refreshKey) {
        return inFlightModelsRefresh.promise
      }

      const run = (async (): Promise<ModelOption[]> => {
        const bridge = getBridge()
        const live = await isHarnessLive()
        const targetSid = live ? await resolveLiveHarnessSessionId(sessionId) : null
        if (bridge?.auth?.refresh) {
          const refreshed = await bridge.auth.refresh().catch(() => null)
          if (authStateVersion !== startVersion) {
            return ipcClient.models.list(targetSid)
          }
          if (refreshed) {
            setLastKnownAuthState(refreshed, {
              fresh: refreshed.modelsFresh === true,
            })
          } else {
            hasFreshCloudAuth = false
          }
        }
        if (live) {
          if (bridge?.harness?.runtimeCommand && targetSid) {
            await bridge.harness
              .runtimeCommand(targetSid, "refresh_model_list")
              .catch(() => {})
          } else if (bridge?.harness?.globalRuntimeCommand && !targetSid) {
            await bridge.harness
              .globalRuntimeCommand("refresh_model_list")
              .catch(() => {})
          }
        }
        return ipcClient.models.list(targetSid)
      })()

      const entry = { key: refreshKey, promise: run }
      inFlightModelsRefresh = entry
      return run.finally(() => {
        if (inFlightModelsRefresh === entry) {
          inFlightModelsRefresh = null
        }
      })
    },
  },

  trace: {
    async listTurns(sessionId?: string | null): Promise<ExecutionTurn[]> {
      await ensureRuntimeSessionsHydrated()
      const bridge = getBridge()
      if (
        sessionId &&
        bridge?.harness?.getHistory &&
        !sessionId.startsWith("ses_") &&
        !newlyCreatedEmptySessions.has(sessionId) &&
        !IS_TEST_ENV
      ) {
        try {
          lastActiveHarnessSessionId = sessionId
          const history = await bridge.harness.getHistory(sessionId)
          if (history.superseded) {
            const cachedOnSupersede = runtimeTurns.filter(
              (t) => t.sessionId === sessionId && !isPhantomLiveDaemonTurn(t)
            )
            if (cachedOnSupersede.length > 0) {
              return cachedOnSupersede
            }
            throw new HistorySupersededError()
          }
          lastKnownDaemonLive = true
          const turns = mapHistoryMessagesToTurns(
            sessionId,
            history.messages,
            Array.isArray(history.images)
              ? (history.images as Parameters<typeof mapHistoryMessagesToTurns>[2])
              : undefined
          )
          if (turns.length > 0) {
            runtimeTurns = [
              ...runtimeTurns.filter((t) => t.sessionId !== sessionId),
              ...turns,
            ]
            persistRuntimeSessions()
            return turns
          }
          const fallbackCached = runtimeTurns.filter(
            (t) => t.sessionId === sessionId && !isPhantomLiveDaemonTurn(t)
          )
          if (fallbackCached.length > 0) {
            return fallbackCached
          }
          return turns
        } catch (err) {
          if (err instanceof HistorySupersededError) {
            throw err
          }
          // Show cached turns when there are any. Otherwise report the failure:
          // an empty list would make a saved chat look like it was lost.
          const cachedOnError = runtimeTurns.filter(
            (t) => t.sessionId === sessionId && !isPhantomLiveDaemonTurn(t)
          )
          if (cachedOnError.length === 0) throw err
          return cachedOnError
        }
      }
      if (sessionId) {
        const cachedTurns = runtimeTurns.filter(
          (t) => t.sessionId === sessionId && !isPhantomLiveDaemonTurn(t)
        )
        if (cachedTurns.length > 0) {
          return cachedTurns
        }
      }

      if (!sessionId) {
        return IS_TEST_ENV ? [...mockTurns] : []
      }
      const localTurns = runtimeTurns.filter(
        (t) => t.sessionId === sessionId && !isPhantomLiveDaemonTurn(t)
      )
      if (localTurns.length > 0) return localTurns
      if (!IS_TEST_ENV) {
        return []
      }
      const filtered = mockTurns.filter((t) => t.sessionId === sessionId)
      if (filtered.length > 0) return filtered
      if (
        sessionId === "ses_retire_cache" ||
        sessionId === "ses_model_picker" ||
        sessionId === "ses_q4_excel"
      ) {
        return [...mockTurns]
      }
      return []
    },
    async sendPrompt(input: {
      sessionId: string
      prompt: string
      images?: PromptImageAttachment[]
      modelId?: string
      modelLabel: string
      effort?: string
      history?: CloudChatMessage[]
    }): Promise<ExecutionTurn> {
      if (input.sessionId) {
        newlyCreatedEmptySessions.delete(input.sessionId)
      }
      const stagedEffort = pendingEffortBySession.get(input.sessionId)
      pendingEffortBySession.delete(input.sessionId)
      const normalizedEffort = (input.effort ?? stagedEffort ?? "")
        .trim()
        .toLowerCase()
      const bridge = getBridge()
      const imageTuples: Array<[string, string]> = (input.images ?? [])
        .map((img) => parseImageDataUrl(img.dataUrl))
        .filter((pair): pair is [string, string] => pair !== null)
      const effectivePrompt =
        input.prompt.trim().length > 0
          ? input.prompt
          : imageTuples.length > 0
            ? "Analyze the attached image(s)."
            : input.prompt

      if (
        bridge?.harness?.sendMessage &&
        !input.sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        if (
          input.modelId &&
          input.modelId !== "default" &&
          bridge.harness.setModel
        ) {
          const modelSpec = resolveHarnessModelSpec(input.modelId)
          if (
            modelSpec &&
            lastSyncedModelBySession.get(input.sessionId) !== modelSpec
          ) {
            const modelRes = await bridge.harness.setModel(
              input.sessionId,
              modelSpec
            )
            if (modelRes && modelRes.ok === false) {
              throw new Error(
                modelRes.error || `Failed to switch model to ${input.modelId}`
              )
            }
            lastSyncedModelBySession.set(input.sessionId, modelSpec)
            lastSyncedEffortBySession.delete(input.sessionId)
          }
        }
        if (
          normalizedEffort &&
          normalizedEffort !== "auto" &&
          bridge.harness.setReasoningEffort &&
          lastSyncedEffortBySession.get(input.sessionId) !== normalizedEffort
        ) {
          const effortRes = await bridge.harness
            .setReasoningEffort(input.sessionId, normalizedEffort)
            .catch(() => ({ ok: false }))
          if (effortRes && effortRes.ok !== false) {
            lastSyncedEffortBySession.set(input.sessionId, normalizedEffort)
          }
        }
        const sendResult = (await bridge.harness.sendMessage(
          input.sessionId,
          effectivePrompt,
          imageTuples.length > 0 ? imageTuples : undefined
        )) as { ok?: boolean; error?: string; code?: string } | void
        if (sendResult && sendResult.ok === false) {
          const err = new Error(
            sendResult.error || "Rayu daemon rejected message"
          ) as Error & { code?: string }
          if (sendResult.code) err.code = sendResult.code
          throw err
        }
        lastKnownDaemonLive = true
        return {
          id: `live_turn_${Date.now()}`,
          sessionId: input.sessionId,
          userImages: input.images,
          userPrompt: input.prompt,
          workedDuration: "1s",
          isLive: true,
          notes: [],
          groups: [],
          answerIntro: "",
          answerBullets: [],
          diffCard: {
            id: `diff_${Date.now()}`,
            file: "workspace",
            additions: 0,
            deletions: 0,
            hint: "Streaming response from rayu daemon",
            lines: [],
          },
          timestamp: "Just now",
          credits: "",
          kvCachePct: 0,
          pinned: false,
        }
      }

      if (
        (bridge?.cloud?.streamChat || IS_DEV_SERVER) &&
        lastKnownAuthState?.signedIn
      ) {
        const messages: CloudChatMessage[] = [
          ...(input.history ?? []),
          {
            role: "user",
            content: effectivePrompt,
            ...(imageTuples.length > 0 ? { images: imageTuples } : {}),
          },
        ]
        await ipcClient.cloud.streamChat({
          sessionId: input.sessionId,
          model: input.modelId || "default",
          messages,
          ...(normalizedEffort && normalizedEffort !== "auto"
            ? { reasoningEffort: normalizedEffort }
            : {}),
        })
        return {
          id: `cloud_turn_${Date.now()}`,
          sessionId: input.sessionId,
          userImages: input.images,
          userPrompt: input.prompt,
          workedDuration: "1s",
          isLive: true,
          notes: [],
          groups: [],
          answerIntro: "",
          answerBullets: [],
          diffCard: {
            id: `diff_${Date.now()}`,
            file: "workspace",
            additions: 0,
            deletions: 0,
            hint: "Streamed via Rayu Cloud",
            lines: [],
          },
          timestamp: "Just now",
          credits: "",
          kvCachePct: 0,
          pinned: false,
        }
      }

      const newTurn: ExecutionTurn = {
        id: `turn_${Date.now()}`,
        sessionId: input.sessionId,
        userPrompt: input.prompt,
        workedDuration: "0s",
        notes: [],
        groups: [],
        answerIntro:
          "You are not signed in to Rayu Cloud and the local `rayu` daemon is offline, so this prompt was not sent to **" +
          input.modelLabel +
          "**.\n\nClick **Sign in to Rayu Cloud** in the Profile menu or **Settings → Account & Usage** to authenticate and stream live responses immediately.",
        answerBullets: [],
        diffCard: {
          id: `diff_empty_${Date.now()}`,
          file: "workspace",
          additions: 0,
          deletions: 0,
          hint: "No workspace changes yet",
          lines: [],
        },
        timestamp: "Just now",
        credits: "0.00 cr",
        kvCachePct: 0,
        pinned: false,
      }
      runtimeTurns = [...runtimeTurns, newTurn]
      persistRuntimeSessions()
      if (IS_TEST_ENV) {
        mockTurns = [...mockTurns, newTurn]
      }
      return newTurn
    },
    recordTurn(turn: ExecutionTurn): void {
      if (isPhantomLiveDaemonTurn(turn)) {
        return
      }
      if (turn.sessionId) {
        newlyCreatedEmptySessions.delete(turn.sessionId)
      }
      const existingTurnIdx = runtimeTurns.findIndex((t) => t.id === turn.id)
      runtimeTurns =
        existingTurnIdx >= 0
          ? runtimeTurns.map((t, idx) => (idx === existingTurnIdx ? turn : t))
          : [...runtimeTurns, turn]
      const nowMs = Date.now()
      const existingIdx = runtimeSessions.findIndex((s) => s.id === turn.sessionId)
      if (existingIdx >= 0) {
        runtimeSessions = runtimeSessions.map((s) =>
          s.id === turn.sessionId
            ? { ...s, updatedAtMs: nowMs, updatedAt: "Now" }
            : s
        )
      } else if (turn.sessionId) {
        const promptTitle =
          turn.userPrompt.trim().length > 48
            ? `${turn.userPrompt.trim().slice(0, 48)}...`
            : turn.userPrompt.trim() || "New session"
        const activeWsPath = useAppStore.getState().activeWorkspacePath
        const activeProjectName = activeWsPath
          ? activeWsPath.replace(/\/+$/, "").split(/[\\/]/).pop() || "Workspace"
          : "Workspace"
        runtimeSessions = [
          {
            id: turn.sessionId,
            title: promptTitle,
            project: activeProjectName,
            ...(activeWsPath ? { workingDir: activeWsPath } : {}),
            checkout: "Local Checkout",
            branch: "",
            updatedAt: "Now",
            updatedAtMs: nowMs,
            connection: "local",
            modelId: "",
            modelLabel: "Default",
            effort: "Medium",
            permissionMode: "default",
            kvWarmPct: turn.kvCachePct ?? 0,
            creditsUsed: 0,
          },
          ...runtimeSessions,
        ]
      }
      persistRuntimeSessions()
    },
    async togglePin(turnId: string): Promise<ExecutionTurn | undefined> {
      runtimeTurns = runtimeTurns.map((t) =>
        t.id === turnId ? { ...t, pinned: !t.pinned } : t
      )
      persistRuntimeSessions()
      if (!IS_TEST_ENV) {
        return runtimeTurns.find((t) => t.id === turnId)
      }
      mockTurns = mockTurns.map((t) =>
        t.id === turnId ? { ...t, pinned: !t.pinned } : t
      )
      return mockTurns.find((t) => t.id === turnId)
    },
    async forkTurn(
      turnId: string,
      options?: {
        sessionId?: string
        upToMessageIndex?: number
        upToMessageId?: string
      }
    ): Promise<SessionSummary> {
      const bridge = getBridge()
      const targetSessionId = options?.sessionId ?? lastActiveHarnessSessionId
      if (
        bridge?.harness?.forkSession &&
        targetSessionId &&
        !targetSessionId.startsWith("ses_") &&
        (await isHarnessLive())
      ) {
        const forkOpts = {
          ...(options?.upToMessageIndex !== undefined
            ? { upToMessageIndex: options.upToMessageIndex }
            : {}),
          ...(options?.upToMessageId
            ? { upToMessageId: options.upToMessageId }
            : {}),
        }
        const forked = await bridge.harness.forkSession(
          targetSessionId,
          Object.keys(forkOpts).length > 0 ? forkOpts : undefined
        )
        return mapSessionInfoToSummary(forked)
      }
      if (!IS_TEST_ENV) {
        throw new Error(
          "Forking a turn requires an active Rayu daemon connection."
        )
      }
      const source = mockTurns.find((t) => t.id === turnId) ?? mockTurns[0]
      return ipcClient.sessions.createSession({
        prompt: `Forked: ${source.userPrompt}`,
      })
    },
    async cancel(sessionId: string): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.cloud?.cancelStream) {
        await bridge.cloud.cancelStream(sessionId).catch(() => {})
      }
      if (bridge?.harness?.cancel && (await isHarnessLive())) {
        return bridge.harness.cancel(sessionId)
      }
      return { ok: true }
    },
    async softInterrupt(input: {
      sessionId: string
      prompt: string
      clientId?: string
      urgent?: boolean
      images?: PromptImageAttachment[]
    }): Promise<{ ok: boolean; error?: string; code?: string }> {
      const bridge = getBridge()
      if (
        !input.sessionId ||
        input.sessionId.startsWith("ses_") ||
        !bridge?.harness?.softInterrupt ||
        !(await isHarnessLive())
      ) {
        return {
          ok: false,
          code: "unsupported",
          error: "Live steer requires an active daemon session.",
        }
      }
      const imageTuples: Array<[string, string]> = (input.images ?? [])
        .map((img) => parseImageDataUrl(img.dataUrl))
        .filter((pair): pair is [string, string] => pair !== null)
      const effectivePrompt =
        input.prompt.trim().length > 0
          ? input.prompt
          : imageTuples.length > 0
            ? "Analyze the attached image(s)."
            : input.prompt
      return bridge.harness.softInterrupt(input.sessionId, effectivePrompt, {
        urgent: Boolean(input.urgent),
        ...(input.clientId ? { clientId: input.clientId } : {}),
        ...(imageTuples.length > 0 ? { images: imageTuples } : {}),
      })
    },
    async cancelSoftInterrupts(
      sessionId: string,
      interruptId?: string
    ): Promise<{ ok: boolean; cancelled?: boolean; error?: string; code?: string }> {
      const bridge = getBridge()
      if (
        !sessionId ||
        sessionId.startsWith("ses_") ||
        !bridge?.harness?.cancelSoftInterrupts ||
        !(await isHarnessLive())
      ) {
        return { ok: true, cancelled: true }
      }
      return bridge.harness.cancelSoftInterrupts(sessionId, interruptId)
    },
    async respondToPermission(
      sessionId: string,
      requestId: string,
      decision: "allow" | "allow_always" | "deny"
    ): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.harness?.respondToPermission) {
        return bridge.harness.respondToPermission(sessionId, requestId, decision)
      }
      if (IS_TEST_ENV) {
        return { ok: true }
      }
      throw new Error("Rayu daemon is not connected.")
    },
  },

  inspector: {
    async getState(): Promise<InspectorState> {
      const state: InspectorState = IS_TEST_ENV
        ? structuredClone(MOCK_INSPECTOR)
        : {
            environment: {
              host: "Local",
              project: "workspace",
              path: ".",
              branch: "main",
            },
            context: {
              usedPctLabel: "—",
              tokensSummary: "Awaiting usage",
              rows: [],
              bufferRow: {
                id: "ctx_buf",
                label: "Autocompact buffer",
                tokensLabel: "0",
                pctLabel: "0%",
                colorClass: "bg-muted-ink",
              },
              freeRow: {
                id: "ctx_free",
                label: "Available window",
                tokensLabel: "200k",
                pctLabel: "100%",
                colorClass: "bg-active",
              },
              disclosures: [],
            },
            connectors: [],
            outputs: [],
            changesSummary: {
              additions: 0,
              deletions: 0,
              changedFilesCount: 0,
            },
            codeFiles: {},
            terminalLines: [],
          }
      const bridge = getBridge()
      if (bridge?.workspace?.getInfo) {
        try {
          const info = await bridge.workspace.getInfo()
          state.environment = {
            host: info.host,
            project: info.project,
            path: info.path,
            branch: info.branch,
          }
        } catch {
          // Keep default environment metadata
        }
      }
      if (bridge?.git?.getChanges) {
        try {
          const gitChanges = await bridge.git.getChanges()
          if (gitChanges) {
            state.environment.branch = gitChanges.branch
            state.changesSummary = {
              additions: gitChanges.totalAdditions,
              deletions: gitChanges.totalDeletions,
              changedFilesCount: gitChanges.files.length,
            }
          }
        } catch {
          // Keep default changes summary
        }
      }
      if (!IS_TEST_ENV && bridge?.extensions?.list) {
        try {
          const ext = await bridge.extensions.list()
          const liveMcpById = new Map<string, string>()
          if (bridge.harness?.globalRuntimeCommand && (await isHarnessLive())) {
            try {
              const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
              const mcpRes = await bridge.harness.globalRuntimeCommand(
                "mcp",
                wsDir ? ["list", "--working-dir", wsDir] : ["list"]
              )
              const liveServers =
                mcpRes?.data &&
                typeof mcpRes.data === "object" &&
                Array.isArray((mcpRes.data as { servers?: unknown }).servers)
                  ? ((mcpRes.data as { servers: Array<Record<string, unknown>> })
                      .servers)
                  : []
              for (const srv of liveServers) {
                const sid = String(srv.id ?? "").trim().toLowerCase()
                if (!sid) continue
                const rawSt = String(
                  srv.status ?? (srv.connected ? "connected" : "disconnected")
                ).toLowerCase()
                liveMcpById.set(sid, rawSt)
              }
            } catch {
              // Fall back to disk config enabled flag
            }
          }
          state.connectors = ext.mcpServers.map((srv) => {
            const liveSt = liveMcpById.get(srv.id.toLowerCase())
            const status: "Linked" | "Reconnect" | "Disabled" =
              liveSt === "connected"
                ? "Linked"
                : liveSt === "disabled" || srv.enabled === false
                  ? "Disabled"
                  : liveSt === "disconnected"
                    ? "Reconnect"
                    : "Linked"
            return {
              id: srv.id,
              glyph: srv.name.slice(0, 2).toUpperCase(),
              name: srv.name,
              status,
              primary: status !== "Disabled",
            }
          })
          if (ext.skills.length > 0 || ext.memories.length > 0) {
            state.context.disclosures = [
              ...(ext.skills.length > 0
                ? [
                    {
                      id: "disc_skills",
                      label: "Loaded skills",
                      count: ext.skills.length,
                      items: ext.skills.map((s) => s.name),
                    },
                  ]
                : []),
              ...(ext.memories.length > 0
                ? [
                    {
                      id: "disc_memory",
                      label: "Workspace memory files",
                      count: ext.memories.length,
                      items: ext.memories.map((m) => m.path),
                    },
                  ]
                : []),
            ]
          }
        } catch {
          // ignore
        }
      }
      if (!IS_TEST_ENV) {
        const appState = useAppStore.getState()
        const activeSessionId = appState.activeSessionId

        // Populate live outputs from active previews/artifacts and top workspace docs
        const liveOutputs: InspectorState["outputs"] = []
        const seenOutputPaths = new Set<string>()
        if (appState.activeRightTab === "browser" && appState.activeDocPill) {
          liveOutputs.push({
            id: "out_live_browser",
            kind: "browser",
            label: appState.activeDocPill,
            pillLabel: appState.activeDocPill,
          })
        }
        if (appState.liveExcelWorkbook) {
          const excelLabel =
            appState.liveExcelWorkbook.fileName || "Workbook.xlsx"
          const fp = appState.liveExcelWorkbook.filePath
          if (fp) seenOutputPaths.add(fp)
          liveOutputs.push({
            id: "out_live_excel",
            kind: "excel",
            label: excelLabel,
            pillLabel: excelLabel,
            ...(fp ? { filePath: fp } : {}),
          })
        }
        if (appState.slideDeck) {
          const slideLabel = appState.slideDeck.title || "Presentation"
          const fp = appState.slideDeck.filePath
          if (fp) seenOutputPaths.add(fp)
          liveOutputs.push({
            id: "out_live_slides",
            kind: "slide",
            label: slideLabel,
            pillLabel: slideLabel,
            ...(fp ? { filePath: fp } : {}),
          })
        }
        if (appState.liveWordDocument) {
          const wordLabel =
            appState.liveWordDocument.fileName ||
            appState.liveWordDocument.title ||
            "Document.docx"
          const fp = appState.liveWordDocument.filePath
          if (fp) seenOutputPaths.add(fp)
          liveOutputs.push({
            id: "out_live_word",
            kind: "word",
            label: wordLabel,
            pillLabel: wordLabel,
            ...(fp ? { filePath: fp } : {}),
          })
        }
        if (appState.activeMarkdownFilePath) {
          const fp = appState.activeMarkdownFilePath
          const mdLabel = fp.split(/[\\/]/).pop() || appState.activeDocPill || "Markdown"
          seenOutputPaths.add(fp)
          liveOutputs.push({
            id: "out_live_md",
            kind: "markdown",
            label: mdLabel,
            pillLabel: mdLabel,
            filePath: fp,
          })
        } else if (appState.activeRightTab === "markdown" && appState.activeDocPill) {
          liveOutputs.push({
            id: "out_live_md",
            kind: "markdown",
            label: appState.activeDocPill,
            pillLabel: appState.activeDocPill,
          })
        }
        if (bridge?.workspace?.listFiles && liveOutputs.length < 6) {
          try {
            const wsFiles = await bridge.workspace.listFiles()
            for (const f of wsFiles) {
              if (liveOutputs.length >= 6) break
              if (seenOutputPaths.has(f.path)) continue
              const lower = f.path.toLowerCase()
              const kind: InspectorState["outputs"][number]["kind"] | null =
                lower.endsWith(".xlsx") || lower.endsWith(".xlsm")
                  ? "excel"
                  : lower.endsWith(".pptx")
                    ? "slide"
                    : lower.endsWith(".docx")
                      ? "word"
                      : lower.endsWith(".md") || lower.endsWith(".mdx")
                        ? "markdown"
                        : null
              if (!kind) continue
              seenOutputPaths.add(f.path)
              liveOutputs.push({
                id: `out_ws_${kind}_${liveOutputs.length}`,
                kind,
                label: f.name || f.path.split(/[\\/]/).pop() || f.path,
                pillLabel: f.name || f.path.split(/[\\/]/).pop() || f.path,
                filePath: f.path,
              })
            }
          } catch {
            // ignore workspace file scan errors
          }
        }
        state.outputs = liveOutputs

        // Fetch live /context token breakdown from Rust daemon when attached to a live session
        if (
          activeSessionId &&
          !activeSessionId.startsWith("ses_") &&
          bridge?.harness?.runtimeCommand &&
          (await isHarnessLive())
        ) {
          try {
            const ctxRes = await bridge.harness.runtimeCommand(
              activeSessionId,
              "context",
              []
            )
            const ctxObj =
              ctxRes?.data && typeof ctxRes.data === "object"
                ? (ctxRes.data as Record<string, unknown>)
                : null
            const breakdown =
              ctxObj?.token_breakdown &&
              typeof ctxObj.token_breakdown === "object"
                ? (ctxObj.token_breakdown as Record<string, unknown>)
                : null
            if (breakdown) {
              const num = (k: string) =>
                typeof breakdown[k] === "number" &&
                Number.isFinite(breakdown[k] as number)
                  ? Math.max(0, breakdown[k] as number)
                  : 0
              const contextWindow = Math.max(
                1,
                num("context_window") ||
                  (typeof ctxObj?.context_window === "number"
                    ? (ctxObj.context_window as number)
                    : 200_000)
              )
              const totalUsed = num("total_used")
              const freeTokens =
                typeof breakdown.free === "number"
                  ? Math.max(0, breakdown.free)
                  : Math.max(0, contextWindow - totalUsed)
              const fmtTok = (n: number) =>
                n >= 1_000_000
                  ? `${(n / 1_000_000).toFixed(1)}M`
                  : n >= 1_000
                    ? `${(n / 1_000).toFixed(1)}K`
                    : String(Math.round(n))
              const fmtPct = (n: number) =>
                `${((n / contextWindow) * 100).toFixed(1)}%`

              const systemBase =
                typeof breakdown.system_base === "number"
                  ? num("system_base")
                  : num("system")
              const instructionFiles = num("instruction_files")
              const skillsTokens = num("skills")
              const builtinTools =
                typeof breakdown.builtin_tools === "number"
                  ? num("builtin_tools")
                  : num("tools")
              const mcpTools = num("mcp_tools")
              const memoryTokens = num("memory")
              const filesTokens = num("files")
              const messagesTokens = num("messages")

              const candidates: Array<{
                id: string
                label: string
                tokens: number
                colorClass: string
              }> = [
                {
                  id: "system-prompt",
                  label: "System prompt",
                  tokens: systemBase,
                  colorClass: "bg-pill-done-fg",
                },
                {
                  id: "instruction-files",
                  label: "Instruction files",
                  tokens: instructionFiles,
                  colorClass: "bg-muted-ink",
                },
                {
                  id: "skills",
                  label: "Skills",
                  tokens: skillsTokens,
                  colorClass: "bg-brand",
                },
                {
                  id: "system-tools",
                  label: "Built-in tools",
                  tokens: builtinTools,
                  colorClass: "bg-warn",
                },
                {
                  id: "mcp-tools",
                  label: "MCP tools",
                  tokens: mcpTools,
                  colorClass: "bg-info",
                },
                {
                  id: "memory-files",
                  label: "Memory",
                  tokens: memoryTokens,
                  colorClass: "bg-pill-read-fg",
                },
                {
                  id: "files",
                  label: "Files",
                  tokens: filesTokens,
                  colorClass: "bg-pill-grep-fg",
                },
                {
                  id: "messages",
                  label: "Messages",
                  tokens: messagesTokens,
                  colorClass: "bg-pill-edit-fg",
                },
              ]

              const bufferTokens =
                typeof breakdown.autocompact_buffer === "number"
                  ? num("autocompact_buffer")
                  : typeof breakdown.buffer === "number"
                    ? num("buffer")
                    : 0

              state.context.usedPctLabel = `${Math.min(100, Math.round((totalUsed / contextWindow) * 100))}% used`
              state.context.tokensSummary = `${fmtTok(totalUsed)} / ${fmtTok(contextWindow)}`
              state.context.rows = candidates
                .filter((c) => c.tokens > 0)
                .map((c) => ({
                  id: c.id,
                  label: c.label,
                  tokensLabel: fmtTok(c.tokens),
                  pctLabel: fmtPct(c.tokens),
                  colorClass: c.colorClass,
                }))
              state.context.bufferRow = {
                id: "ctx_buffer",
                label: "Autocompact buffer",
                tokensLabel: fmtTok(bufferTokens),
                pctLabel: fmtPct(bufferTokens),
                colorClass: "bg-active",
              }
              state.context.freeRow = {
                id: "ctx_free",
                label: "Free space",
                tokensLabel: fmtTok(freeTokens),
                pctLabel: fmtPct(freeTokens),
                colorClass: "bg-active",
              }
            }
          } catch {
            // Keep baseline telemetry when /context is unavailable
          }
        }
      }
      return state
    },
    async getCodeFile(
      fileKey: string,
      options?: { maxBytes?: number; sessionId?: string }
    ): Promise<{
      pill: string
      path: string
      language: string
      startLine: number
      lines: string[]
      sizeBytes?: number
      truncated?: boolean
      isBinary?: boolean
      revision?: string
    }> {
      const bridge = getBridge()
      if (bridge?.workspace?.readFile && fileKey) {
        try {
          const sessionId =
            options?.sessionId ||
            useAppStore.getState().activeSessionId ||
            undefined
          const readOptions =
            options?.maxBytes !== undefined || sessionId
              ? {
                  ...(options?.maxBytes !== undefined
                    ? { maxBytes: options.maxBytes }
                    : {}),
                  ...(sessionId ? { sessionId } : {}),
                }
              : undefined
          const realFile = readOptions
            ? await bridge.workspace.readFile(fileKey, readOptions)
            : await bridge.workspace.readFile(fileKey)
          if (realFile && realFile.lines.length > 0) {
            return realFile
          }
        } catch {
          // Fall through to test fixture or empty placeholder
        }
      }
      if (IS_TEST_ENV) {
        const direct = MOCK_INSPECTOR.codeFiles[fileKey]
        if (direct) return direct
        const byPath = Object.values(MOCK_INSPECTOR.codeFiles).find(
          (entry) => entry.path === fileKey
        )
        return byPath ?? MOCK_INSPECTOR.codeFiles["lookup.rs"]
      }
      const displayPill = fileKey || "Code"
      return {
        pill: displayPill,
        path: fileKey || "",
        language: "typescript",
        startLine: 1,
        lines: ["// Select a workspace file from Files or Diff to inspect."],
      }
    },
    async saveCodeFile(
      filePath: string,
      content: string,
      options?: { expectedRevision?: string; force?: boolean }
    ): Promise<{
      ok: boolean
      file?: {
        pill: string
        path: string
        language: string
        startLine: number
        lines: string[]
        sizeBytes?: number
        truncated?: boolean
        isBinary?: boolean
        revision?: string
      }
      conflict?: boolean
      currentRevision?: string
      error?: string
    }> {
      const bridge = getBridge()
      if (bridge?.workspace?.writeFile && filePath) {
        try {
          return await bridge.workspace.writeFile({
            filePath,
            content,
            ...(options?.expectedRevision
              ? { expectedRevision: options.expectedRevision }
              : {}),
            ...(options?.force ? { force: true } : {}),
          })
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "Failed to write workspace file.",
          }
        }
      }
      if (IS_TEST_ENV) {
        const lines = content.split("\n")
        const existingKey =
          Object.keys(MOCK_INSPECTOR.codeFiles).find(
            (key) =>
              key === filePath || MOCK_INSPECTOR.codeFiles[key]?.path === filePath
          ) ?? filePath
        const existing = MOCK_INSPECTOR.codeFiles[existingKey]
        const updated = {
          pill: existing?.pill ?? (filePath.split("/").pop() || filePath),
          path: existing?.path ?? filePath,
          language: existing?.language ?? "text",
          startLine: 1,
          lines,
          truncated: false,
          isBinary: false,
          revision: `mock-${Date.now()}`,
        }
        MOCK_INSPECTOR.codeFiles[existingKey] = updated
        return { ok: true, file: updated }
      }
      return {
        ok: false,
        error: "Workspace file editing requires the desktop Electron bridge.",
      }
    },
    async runTerminalCommand(command: string): Promise<{
      id: string
      prompt: string
      command: string
      output: string
      isOk: boolean
      isError: boolean
    } | null> {
      const bridge = getBridge()
      if (bridge?.terminal?.runCommand) {
        const res = await bridge.terminal.runCommand(command)
        return {
          id: res.id,
          prompt: res.prompt,
          command: res.command,
          output: res.output,
          isOk: res.isOk,
          isError: res.isError,
        }
      }
      return null
    },
  },

  workspace: {
    async getInfo(): Promise<WorkspaceInfo | null> {
      const bridge = getBridge()
      if (!bridge?.workspace?.getInfo) return null
      try {
        return await bridge.workspace.getInfo()
      } catch {
        return null
      }
    },
    async pickFolder(): Promise<WorkspaceInfo | null> {
      const bridge = getBridge()
      if (!bridge?.workspace?.pickFolder) return null
      return bridge.workspace.pickFolder()
    },
    async pickFiles(): Promise<
      Array<{
        name: string
        path: string
        isDirectory: boolean
        dataUrl?: string
        mediaType?: string
      }>
    > {
      const bridge = getBridge()
      if (!bridge?.workspace?.pickFiles) return []
      return bridge.workspace.pickFiles()
    },
    async captureAppshot(): Promise<{ name: string; dataUrl: string } | null> {
      const bridge = getBridge()
      if (!bridge?.workspace?.captureAppshot) return null
      return bridge.workspace.captureAppshot()
    },
    async setPath(targetPath: string): Promise<WorkspaceInfo | null> {
      const bridge = getBridge()
      if (!bridge?.workspace?.setPath) return null
      return bridge.workspace.setPath(targetPath)
    },
    async ensure(
      targetPath: string,
      name?: string
    ): Promise<{
      id: string
      name: string
      path: string
      canonicalPath: string
      created: boolean
    }> {
      const bridge = getBridge()
      if (bridge?.workspace?.ensure && !IS_TEST_ENV) {
        return bridge.workspace.ensure(targetPath, name)
      }
      const cleanPath = targetPath.trim().replace(/[\\/]+$/, "") || targetPath
      const base =
        cleanPath.split(/[\\/]/).filter(Boolean).pop() ?? "workspace"
      const slug =
        base
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 24) || "workspace"
      const normKey = normalizeWorkspacePath(cleanPath)
      let hash = 0
      for (let i = 0; i < normKey.length; i += 1) {
        hash = (hash * 31 + normKey.charCodeAt(i)) >>> 0
      }
      return {
        id: `ws_${slug}_${hash.toString(16).padStart(8, "0")}`,
        name: name?.trim() || base,
        path: cleanPath,
        canonicalPath: cleanPath,
        created: true,
      }
    },
    async importProjectGroup(
      targetPath: string,
      sessionIds: string[],
      name?: string
    ): Promise<{
      id: string
      name: string
      path: string
      canonicalPath: string
      created: boolean
    }> {
      const bridge = getBridge()
      if (bridge?.workspace?.importProjectGroup && !IS_TEST_ENV) {
        return bridge.workspace.importProjectGroup(targetPath, sessionIds, name)
      }
      return ipcClient.workspace.ensure(targetPath, name)
    },
    getDroppedFilePath(file: File): string | undefined {
      try {
        return getBridge()?.workspace?.getDroppedFilePath?.(file) || undefined
      } catch {
        return undefined
      }
    },
    async resolveDroppedReferences(paths: string[]): Promise<DroppedReference[]> {
      const bridge = getBridge()
      if (!bridge?.workspace?.resolveDroppedReferences || paths.length === 0) {
        return []
      }
      try {
        return await bridge.workspace.resolveDroppedReferences(paths)
      } catch {
        return []
      }
    },
    async findMentions(query: string, sessionId?: string): Promise<WorkspaceMention[]> {
      const workspace = getBridge()?.workspace
      if (workspace?.findMentions) {
        return workspace.findMentions(query, sessionId)
      }
      const files = await ipcClient.workspace.listFiles()
      const folders = deriveWorkspaceFoldersFromFiles(files.map((file) => file.path))
      return [
        ...folders,
        ...files.map(({ path, name }) => ({ path, name, isDirectory: false })),
      ]
    },
    async listFiles(): Promise<
      Array<{ path: string; name: string; sizeBytes: number; language: string }>
    > {
      const bridge = getBridge()
      if (!bridge?.workspace?.listFiles) return []
      try {
        return await bridge.workspace.listFiles()
      } catch {
        return []
      }
    },
    async listRecent(): Promise<
      Array<{ name: string; path: string; lastOpenedAt: number }>
    > {
      const bridge = getBridge()
      if (!bridge?.workspace?.listRecent) return []
      try {
        return await bridge.workspace.listRecent()
      } catch {
        return []
      }
    },
    async listBranches(): Promise<{ current: string; branches: string[] }> {
      const bridge = getBridge()
      if (bridge?.git?.listBranches) {
        try {
          const live = await bridge.git.listBranches()
          if (live && Array.isArray(live.branches) && live.branches.length > 0) {
            return live
          }
        } catch {
          // Fall through to default branches
        }
      }
      if (!IS_TEST_ENV) {
        return { current: "", branches: [] }
      }
      return {
        current: "feat/desktop-ui",
        branches: ["feat/desktop-ui", "main", "prototype-ui"],
      }
    },
    async checkoutBranch(
      branch: string
    ): Promise<{ ok: boolean; branch: string; error?: string }> {
      const bridge = getBridge()
      if (bridge?.git?.checkoutBranch) {
        try {
          return await bridge.git.checkoutBranch(branch)
        } catch (err) {
          return {
            ok: false,
            branch,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }
      return { ok: true, branch }
    },
    async createWorktree(baseBranch?: string): Promise<{
      ok: boolean
      path: string
      branch: string
      project: string
      error?: string
    }> {
      const bridge = getBridge()
      if (bridge?.git?.createWorktree) {
        try {
          return await bridge.git.createWorktree(baseBranch)
        } catch (err) {
          return {
            ok: false,
            path: "",
            branch: baseBranch ?? "main",
            project: "rayucode-v2",
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }
      if (!IS_TEST_ENV) {
        return {
          ok: false,
          path: "",
          branch: baseBranch ?? "",
          project: "",
          error: "Creating a git worktree requires the local Electron git bridge.",
        }
      }
      const shortId = Date.now().toString(36).slice(-4)
      return {
        ok: true,
        path: `~/.rayu/worktrees/rayucode-v2-${shortId}`,
        branch: `worktree/${baseBranch ?? "main"}-${shortId}`,
        project: "rayucode-v2",
      }
    },
  },

  previews: {
    async getState(): Promise<PreviewsState> {
      return structuredClone(mockPreviews)
    },
    async updateExcelCell(input: {
      sheetId: string
      rowNumber: number
      column: string
      value: string | number
    }): Promise<PreviewsState> {
      const sheet = mockPreviews.excel.sheets.find((s) => s.id === input.sheetId)
      if (sheet) {
        const row = sheet.rows.find((r) => r.rowNumber === input.rowNumber)
        if (row) {
          const numVal = Number(input.value)
          row.cells[input.column] =
            typeof input.value === "string" &&
            input.value.trim() !== "" &&
            !Number.isNaN(numVal)
              ? numVal
              : input.value
        }
        const dataRows = sheet.rows.filter((r) => r.rowNumber >= 2 && !r.isTotal)
        const totalRow = sheet.rows.find((r) => r.isTotal)
        if (totalRow) {
          const sumC = dataRows.reduce(
            (acc, r) => acc + (Number(r.cells.C) || 0),
            0
          )
          const avgD =
            dataRows.reduce((acc, r) => acc + (Number(r.cells.D) || 0), 0) /
            Math.max(1, dataRows.length)
          const sumF = dataRows.reduce(
            (acc, r) => acc + (Number(r.cells.F) || 0),
            0
          )
          totalRow.cells.C = Math.round(sumC * 100) / 100
          totalRow.cells.D = Math.round(avgD * 10) / 10
          totalRow.cells.F = Math.round(sumF * 100) / 100
        }
      }
      return structuredClone(mockPreviews)
    },
    async sendBrowserQuestion(question: string): Promise<PreviewsState> {
      if (IS_TEST_ENV) {
        mockPreviews.browser.chatMessages.push(
          { id: `u_${Date.now()}`, sender: "user", text: question },
          {
            id: `a_${Date.now() + 1}`,
            sender: "agent",
            text: "Inspected the live page DOM and updated the active session context.",
          }
        )
        return structuredClone(mockPreviews)
      }
      const userEntry = {
        id: `u_${Date.now()}`,
        sender: "user" as const,
        text: question,
      }
      mockPreviews.browser.chatMessages.push(userEntry)
      const activeSessionId = useAppStore.getState().activeSessionId
      if (activeSessionId && !activeSessionId.startsWith("ses_")) {
        const modelInfo =
          useAppStore.getState().sessionModelInfoBySession[activeSessionId]
        await ipcClient.trace.sendPrompt({
          sessionId: activeSessionId,
          prompt: `[Preview context question]\n${question}`,
          modelLabel: modelInfo?.model || "Default",
        })
        mockPreviews.browser.chatMessages.push({
          id: `a_${Date.now() + 1}`,
          sender: "agent",
          text: "Sent to the active RayuCode session — follow the streamed response in the chat trace.",
        })
      } else {
        mockPreviews.browser.chatMessages.push({
          id: `a_${Date.now() + 1}`,
          sender: "agent",
          text: "Start or select a live session first so RayuCode can run this preview question against your workspace.",
        })
      }
      return structuredClone(mockPreviews)
    },
  },

  swarm: {
    invalidateCache(): void {
      invalidateSwarmStatusCache()
    },
    async getRawSnapshot(): Promise<Record<string, unknown> | null> {
      if (IS_TEST_ENV) {
        return null
      }
      try {
        const data = await fetchCoalescedRawSwarmStatus()
        if (data && typeof data === "object" && !Array.isArray(data)) {
          return data as Record<string, unknown>
        }
      } catch {
        // Capability unavailable in current daemon build
      }
      return null
    },
    async getState(swarmId?: string): Promise<SwarmState> {
      if (IS_TEST_ENV) {
        return structuredClone(mockSwarm)
      }
      try {
        const data = await fetchCoalescedRawSwarmStatus()
        const mapped = mapRustSwarmSnapshotToSwarmState(data, swarmId)
        if (mapped) {
          return mapped
        }
      } catch {
        // Capability unavailable in current daemon build
      }
      return {
        ...structuredClone(runtimeSwarm),
        available: false,
        unavailableReason:
          "Swarm multi-agent orchestration is not enabled in this daemon build yet.",
      }
    },
    async spawnWorker(input: {
      name: string
      model: string
      worktree: string
      task: string
      role?: string
      effort?: string
      workingDir?: string
      swarmId?: string
    }): Promise<SwarmState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const workspaceRoot =
            useAppStore.getState().activeWorkspacePath?.trim() || undefined
          let resolvedWorkingDir = input.workingDir?.trim() || undefined
          if (input.worktree === "new git worktree") {
            if (bridge.git?.createWorktree) {
              const wt = await bridge.git.createWorktree(undefined, {
                switchWorkspace: false,
              })
              if (wt.ok && wt.path) {
                resolvedWorkingDir = wt.path
              } else if (
                wt.error &&
                !/not a git repository/i.test(wt.error)
              ) {
                throw new Error(wt.error)
              } else {
                // Non-git folder: fall back cleanly to the workspace directory.
                resolvedWorkingDir = resolvedWorkingDir || workspaceRoot
              }
            } else {
              resolvedWorkingDir = resolvedWorkingDir || workspaceRoot
            }
          } else if (
            input.worktree === "local checkout" ||
            !input.worktree.trim()
          ) {
            resolvedWorkingDir = resolvedWorkingDir || workspaceRoot
          } else {
            const customWorktree = input.worktree.trim()
            if (
              customWorktree.startsWith("-") ||
              /[\r\n\0]/.test(customWorktree) ||
              /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(customWorktree)
            ) {
              throw new Error(
                `Invalid worktree path "${customWorktree}": path traversal and control characters are not allowed.`
              )
            }
            resolvedWorkingDir = customWorktree
          }

          const payload: Record<string, unknown> = {
            name: input.name.trim(),
            task: input.task.trim(),
          }
          if (input.role?.trim()) {
            payload.role = input.role.trim().toLowerCase().replace(/[\s-]+/g, "_")
          }
          if (resolvedWorkingDir) {
            payload.working_dir = resolvedWorkingDir
          }
          if (workspaceRoot) {
            payload.coordinator_working_dir = workspaceRoot
          }
          if (input.swarmId?.trim()) {
            payload.swarm_id = input.swarmId.trim()
          }
          const rawEffort = input.effort?.trim().toLowerCase()
          if (rawEffort && rawEffort !== "auto") {
            payload.effort = rawEffort
          }
          const rawModel = input.model.trim()
          if (
            rawModel &&
            rawModel !== "__inherit__" &&
            rawModel.toLowerCase() !== "inherit"
          ) {
            if (rawModel.startsWith("profile:")) {
              payload.profile = rawModel.slice("profile:".length)
            } else {
              payload.model = rawModel
            }
          }

          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", [
            "spawn",
            JSON.stringify(payload),
          ])
          seedSwarmStatusCache(res?.data)
          let targetSwarmId = input.swarmId?.trim() || undefined
          if (!targetSwarmId && res?.data && typeof res.data === "object") {
            const rawObj = res.data as Record<string, unknown>
            const spawnedSid =
              typeof rawObj.spawned_session_id === "string"
                ? rawObj.spawned_session_id.trim()
                : ""
            const membersList = Array.isArray(rawObj.members)
              ? (rawObj.members as Array<Record<string, unknown>>)
              : []
            const spawnedMember = spawnedSid
              ? membersList.find(
                  (m) => String(m.session_id ?? m.id ?? "").trim() === spawnedSid
                )
              : undefined
            if (
              spawnedMember &&
              typeof spawnedMember.swarm_id === "string" &&
              spawnedMember.swarm_id.trim()
            ) {
              targetSwarmId = spawnedMember.swarm_id.trim()
            }
          }
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) {
            return mapped
          }
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm worker spawning is unavailable in the connected daemon."
        )
      }
      const worker: SwarmAgent = {
        id: input.name,
        name: input.name,
        role: input.role || input.worktree,
        worktree: input.worktree,
        state: "running",
        task: input.task,
        model: input.model === "__inherit__" ? "Inherited" : input.model,
        laneProgressLabel: "0 / 2 lane items",
        duration: "1s",
        reportsTo: "coordinator",
        todoLane: [
          { id: `${input.name}_1`, text: input.task, status: "now" },
          {
            id: `${input.name}_2`,
            text: "Run verification checks and report diff summary",
            status: "pending",
          },
        ],
        commands: [],
      }
      const target = mockSwarm
      const wasIdle = target.agents.length === 0
      const derivedTitle =
        input.task.length > 56 ? `${input.task.slice(0, 53)}...` : input.task
      const nextWorktrees =
        input.worktree !== "local checkout"
          ? [
              ...target.worktrees,
              {
                id: `wt_${Date.now()}_${target.worktrees.length + 1}`,
                label: `wt-${target.worktrees.length + 1}`,
                branch:
                  input.worktree === "new git worktree"
                    ? `wt/${input.name}`
                    : input.worktree,
                owner: input.name,
                file: "workspace",
                additions: 0,
                deletions: 0,
              },
            ]
          : target.worktrees
      const updated: SwarmState = {
        ...target,
        swarmId:
          wasIdle && target.swarmId === "idle"
            ? `swm_${Math.random().toString(16).slice(2, 6)}`
            : target.swarmId,
        title: wasIdle ? derivedTitle : target.title,
        agents: [...target.agents, worker],
        worktrees: nextWorktrees,
        messages: [
          {
            id: `msg_${Date.now()}`,
            time: "Just now",
            from: "coordinator",
            to: input.name,
            text: `Spawned ${input.name} (${worker.model}) in ${input.worktree}: ${input.task}`,
            tag: "spawned",
            isOk: true,
          },
          ...target.messages,
        ],
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
    async toggleAgentState(
      agentId: string,
      currentState?: SwarmAgent["state"],
      options?: { swarmId?: string; canResume?: boolean }
    ): Promise<SwarmState> {
      const targetSwarmId = options?.swarmId?.trim() || undefined
      const shouldResume =
        options?.canResume !== undefined
          ? options.canResume
          : currentState === "paused" ||
            (currentState as string | undefined) === "failed"
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const action = shouldResume ? "resume" : "stop"
          const args = targetSwarmId
            ? [action, "--swarm", targetSwarmId, agentId]
            : [action, agentId]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) {
            return mapped
          }
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm agent control is unavailable in the connected daemon."
        )
      }
      const updated: SwarmState = {
        ...mockSwarm,
        agents: mockSwarm.agents.map((a) => {
          if (a.id !== agentId) return a
          const nextState = shouldResume ? "running" : "stopped"
          return { ...a, state: nextState }
        }),
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
    async stopAll(swarmId?: string): Promise<SwarmState> {
      const targetSwarmId = swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const args = targetSwarmId
            ? ["stop", "--swarm", targetSwarmId, "all"]
            : ["stop", "all"]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) {
            return mapped
          }
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm stop-all is unavailable in the connected daemon."
        )
      }
      const updated: SwarmState = {
        ...mockSwarm,
        agents: mockSwarm.agents.map((a) =>
          a.id === "coordinator" || a.state === "coordinating"
            ? a
            : { ...a, state: "stopped" }
        ),
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
    async sendDm(input: {
      agentId: string
      message: string
      swarmId?: string
    }): Promise<SwarmState> {
      const targetSwarmId = input.swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const args = targetSwarmId
            ? ["dm", "--swarm", targetSwarmId, input.agentId, input.message]
            : ["dm", input.agentId, input.message]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) {
            return mapped
          }
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm steering messages are unavailable in the connected daemon."
        )
      }
      const updated: SwarmState = {
        ...mockSwarm,
        messages: [
          {
            id: `dm_${Date.now()}`,
            time: "Just now",
            from: "you",
            to: input.agentId,
            text: input.message,
            tag: "steering-dm",
            isOk: true,
          },
          ...mockSwarm.messages,
        ],
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
    async broadcast(message: string, swarmId?: string): Promise<SwarmState> {
      const targetSwarmId = swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const args = targetSwarmId
            ? ["broadcast", "--swarm", targetSwarmId, message]
            : ["broadcast", message]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) {
            return mapped
          }
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm broadcast is unavailable in the connected daemon."
        )
      }
      const updated: SwarmState = {
        ...mockSwarm,
        messages: [
          {
            id: `bcast_${Date.now()}`,
            time: "Just now",
            from: "coordinator",
            to: "@all",
            text: message,
            tag: "broadcast",
            isOk: true,
          },
          ...mockSwarm.messages,
        ],
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
    async salvage(agentId: string, swarmId?: string): Promise<SwarmState> {
      const targetSwarmId = swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const args = targetSwarmId
            ? ["salvage", "--swarm", targetSwarmId, agentId]
            : ["salvage", agentId]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) return mapped
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error("Swarm salvage is unavailable in the connected daemon.")
      }
      return structuredClone(mockSwarm)
    },
    async decidePlan(
      proposalId: string,
      decision: "approve" | "reject",
      swarmId?: string
    ): Promise<SwarmState> {
      const targetSwarmId = swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const subcmd =
            decision === "approve" ? "approve_plan" : "reject_plan"
          const args = targetSwarmId
            ? [subcmd, "--swarm", targetSwarmId, proposalId]
            : [subcmd, proposalId]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) return mapped
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm plan decisions are unavailable in the connected daemon."
        )
      }
      const updated: SwarmState = {
        ...mockSwarm,
        pendingProposals: (mockSwarm.pendingProposals ?? []).map((p) =>
          p.id === proposalId
            ? {
                ...p,
                status: decision === "approve" ? "approved" : "rejected",
              }
            : p
        ),
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
    async renameLabel(label: string, swarmId?: string): Promise<SwarmState> {
      const trimmed = label.trim()
      const targetSwarmId = swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const args = targetSwarmId
            ? ["label", "--swarm", targetSwarmId, trimmed]
            : ["label", trimmed]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) return mapped
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error("Swarm rename is unavailable in the connected daemon.")
      }
      mockSwarm = { ...mockSwarm, title: trimmed || mockSwarm.title }
      return structuredClone(mockSwarm)
    },
    async resumeAll(swarmId?: string): Promise<SwarmState> {
      const targetSwarmId = swarmId?.trim() || undefined
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const args = targetSwarmId
            ? ["resume", "--swarm", targetSwarmId, "all"]
            : ["resume", "all"]
          invalidateSwarmStatusCache()
          const res = await bridge.harness.globalRuntimeCommand("swarm", args)
          seedSwarmStatusCache(res?.data)
          const mapped = mapRustSwarmSnapshotToSwarmState(
            res?.data,
            targetSwarmId
          )
          if (mapped) return mapped
          return ipcClient.swarm.getState(targetSwarmId)
        }
        throw new Error(
          "Swarm resume-all is unavailable in the connected daemon."
        )
      }
      const updated: SwarmState = {
        ...mockSwarm,
        agents: mockSwarm.agents.map((a) =>
          a.canResume ? { ...a, state: "running" } : a
        ),
      }
      mockSwarm = updated
      return structuredClone(updated)
    },
  },

  automations: {
    async getState(): Promise<AutomationsState> {
      if (IS_TEST_ENV) {
        return structuredClone(mockAutomations)
      }
      const bridge = getBridge()
      if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
        try {
          const [overnightRes, schedulesRes, ambientStatusRes, ambientApprovalsRes] =
            await Promise.all([
              bridge.harness
                .globalRuntimeCommand("overnight", ["list"])
                .catch(() => null),
              bridge.harness
                .globalRuntimeCommand("schedules", ["list"])
                .catch(() => null),
              bridge.harness
                .globalRuntimeCommand("ambient", ["status"])
                .catch(() => null),
              bridge.harness
                .globalRuntimeCommand("ambient", ["approvals"])
                .catch(() => null),
            ])

          if (
            overnightRes ||
            schedulesRes ||
            ambientStatusRes ||
            ambientApprovalsRes
          ) {
            const logsByRunId: Record<string, string[]> = {}
            const rawRuns =
              overnightRes?.data &&
              typeof overnightRes.data === "object" &&
              Array.isArray((overnightRes.data as { runs?: unknown }).runs)
                ? ((overnightRes.data as { runs: Array<Record<string, unknown>> })
                    .runs)
                : []
            const activeRunIds = rawRuns
              .filter((r) => {
                const st = String(r.status ?? "").toLowerCase()
                return st === "running" || st === "starting" || st === "cancel_requested"
              })
              .slice(0, 3)
              .map((r) => String(r.run_id ?? r.id ?? "").trim())
              .filter(Boolean)

            await Promise.all(
              activeRunIds.map(async (runId) => {
                try {
                  const logRes = await bridge.harness!.globalRuntimeCommand!(
                    "overnight",
                    ["log", runId]
                  )
                  const events =
                    logRes?.data &&
                    typeof logRes.data === "object" &&
                    Array.isArray((logRes.data as { events?: unknown }).events)
                      ? ((logRes.data as { events: Array<Record<string, unknown>> })
                          .events)
                      : []
                  if (events.length > 0) {
                    logsByRunId[runId] = events.slice(-40).map((ev) => {
                      const ts = formatIsoTimeShort(
                        typeof ev.timestamp === "string"
                          ? ev.timestamp
                          : typeof ev.at === "string"
                            ? ev.at
                            : null
                      )
                      const kind = String(ev.kind ?? ev.event ?? "event")
                      const msg = String(
                        ev.message ?? ev.detail ?? ev.summary ?? JSON.stringify(ev)
                      )
                      return `${ts}  ${kind}  ${msg}`
                    })
                  } else if (logRes?.message) {
                    logsByRunId[runId] = logRes.message.split("\n").slice(-40)
                  }
                } catch {
                  // Best-effort event log loading
                }
              })
            )

            return mapRustAutomationsState({
              overnightList: overnightRes?.data,
              schedulesList: schedulesRes?.data,
              ambientStatus: ambientStatusRes?.data,
              ambientApprovals: ambientApprovalsRes?.data,
              logsByRunId,
            })
          }
        } catch {
          // Capability unavailable in current daemon build
        }
      }
      return {
        ...structuredClone(runtimeAutomations),
        available: false,
        unavailableReason:
          "Overnight missions and recurring schedules are not enabled in this daemon build yet.",
      }
    },
    async launchOvernight(input: {
      mission: string
      duration: string
      maxAgents: string
      repo?: string
      workingDir?: string
    }): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const parsedMaxAgents = Number.parseInt(
            input.maxAgents.replace(/[^0-9]/g, ""),
            10
          )
          const durationToken = input.duration.trim().split(/\s+/)[0] || "8h"
          const workingDir =
            input.workingDir?.trim() ||
            (input.repo && input.repo.includes("/") ? input.repo.trim() : undefined) ||
            useAppStore.getState().activeWorkspacePath ||
            undefined
          const payload: Record<string, unknown> = {
            mission: input.mission.trim(),
            duration: durationToken,
            max_agents: Number.isFinite(parsedMaxAgents) ? parsedMaxAgents : 4,
            ...(workingDir ? { working_dir: workingDir } : {}),
          }
          await bridge.harness.globalRuntimeCommand("overnight", [
            "start",
            JSON.stringify(payload),
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Overnight automation launching is unavailable in the connected daemon."
        )
      }
      const run: OvernightRun = {
        id: `ovn_${Math.random().toString(36).slice(2, 6)}`,
        title: input.mission,
        status: "Running",
        host: "local",
        ...(input.repo ? { repo: input.repo } : {}),
        maxAgents: input.maxAgents,
        duration: input.duration,
        wakeTime: "07:00",
        handoffTime: "06:45",
        taskCardsCount: 1,
        validationsGreen: 0,
        eventLog: [
          `Just now  preflight   launched ${input.duration} (${input.maxAgents})`,
        ],
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        running: [run, ...mockAutomations.running],
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
    async cancelOvernight(runId: string): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          await bridge.harness.globalRuntimeCommand("overnight", [
            "cancel",
            runId,
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Overnight cancellation is unavailable in the connected daemon."
        )
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        running: mockAutomations.running.map((run) =>
          run.id === runId
            ? {
                ...run,
                status: "Cancelled",
                eventLog: [
                  ...run.eventLog,
                  `Just now  coordinator cancelled overnight run (${run.id})`,
                ],
              }
            : run
        ),
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
    async getOvernightLog(runId: string): Promise<string[]> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const logRes = await bridge.harness.globalRuntimeCommand("overnight", [
            "log",
            runId,
          ])
          const events =
            logRes?.data &&
            typeof logRes.data === "object" &&
            Array.isArray((logRes.data as { events?: unknown }).events)
              ? ((logRes.data as { events: Array<Record<string, unknown>> })
                  .events)
              : []
          if (events.length > 0) {
            return events.slice(-80).map((ev) => {
              const ts = formatIsoTimeShort(
                typeof ev.timestamp === "string"
                  ? ev.timestamp
                  : typeof ev.at === "string"
                    ? ev.at
                    : null
              )
              const kind = String(ev.kind ?? ev.event ?? "event")
              const msg = String(
                ev.message ?? ev.detail ?? ev.summary ?? JSON.stringify(ev)
              )
              return `${ts}  ${kind}  ${msg}`
            })
          }
          if (logRes?.message?.trim()) {
            return logRes.message.split("\n").slice(-80)
          }
          return ["No events recorded yet for this overnight run."]
        }
        throw new Error(
          "Overnight event logs are unavailable in the connected daemon."
        )
      }
      const found = mockAutomations.running.find((r) => r.id === runId)
      return found?.eventLog ?? []
    },
    async reviewOvernight(runId: string): Promise<OvernightReviewResult> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const res = await bridge.harness.globalRuntimeCommand("overnight", [
            "review",
            runId,
          ])
          const dataObj =
            res?.data && typeof res.data === "object"
              ? (res.data as Record<string, unknown>)
              : {}
          return {
            runId:
              typeof dataObj.run_id === "string" ? dataObj.run_id : runId,
            markdown: res?.message || "No review details recorded yet.",
            ...(typeof dataObj.html === "string" ? { html: dataObj.html } : {}),
            ...(typeof dataObj.path === "string" ? { path: dataObj.path } : {}),
          }
        }
        throw new Error(
          "Overnight review is unavailable in the connected daemon."
        )
      }
      const found =
        mockAutomations.running.find((r) => r.id === runId) ??
        mockAutomations.reports.find((r) => r.id === runId)
      return {
        runId,
        markdown: `# Overnight review: ${runId}\n\n${found ? found.title : "Completed overnight run"}`,
      }
    },
    async createSchedule(input: CreateScheduleInput): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const payload: Record<string, unknown> = {
            title: input.title.trim(),
            prompt: input.prompt.trim(),
            task: input.prompt.trim(),
            working_dir:
              input.workingDir?.trim() ||
              useAppStore.getState().activeWorkspacePath ||
              undefined,
            permission_mode: automationModeToWire(
              input.permissionMode ?? "Auto-edit"
            ),
            enabled: input.enabled ?? true,
          }
          if (input.recurrenceKind === "cron" && input.cronExpr?.trim()) {
            payload.cron = input.cronExpr.trim()
          } else if (
            input.recurrenceKind === "interval" &&
            input.everyMinutes
          ) {
            payload.every_minutes = input.everyMinutes
          } else if (input.wakeAt?.trim()) {
            payload.wake_at = input.wakeAt.trim()
          } else {
            payload.wake_in_minutes = input.wakeInMinutes ?? 30
          }
          await bridge.harness.globalRuntimeCommand("schedules", [
            "create",
            JSON.stringify(payload),
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Creating schedules is unavailable in the connected daemon."
        )
      }
      const created: AutomationSchedule = {
        id: `sch_${Date.now()}`,
        title: input.title.trim(),
        modeBadge: input.permissionMode ?? "Auto-edit",
        cronSummary:
          input.recurrenceKind === "cron"
            ? input.cronExpr?.trim() || "0 9 * * *"
            : input.recurrenceKind === "interval"
              ? `Every ${input.everyMinutes ?? 30}m`
              : `In ${input.wakeInMinutes ?? 30}m`,
        repo: input.workingDir
          ? formatShortBasename(input.workingDir)
          : "ambient",
        description: input.prompt.trim(),
        enabled: input.enabled ?? true,
        prompt: input.prompt.trim(),
        recurrenceKind: input.recurrenceKind,
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        schedules: [created, ...mockAutomations.schedules],
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
    async updateSchedule(
      scheduleId: string,
      input: CreateScheduleInput
    ): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          const payload: Record<string, unknown> = {
            title: input.title.trim(),
            prompt: input.prompt.trim(),
            working_dir: input.workingDir?.trim() || "",
            permission_mode: automationModeToWire(
              input.permissionMode ?? "Default"
            ),
            ...(typeof input.enabled === "boolean"
              ? { enabled: input.enabled }
              : {}),
          }
          if (input.recurrenceKind === "cron" && input.cronExpr?.trim()) {
            payload.cron = input.cronExpr.trim()
          } else if (
            input.recurrenceKind === "interval" &&
            input.everyMinutes
          ) {
            payload.every_minutes = input.everyMinutes
          } else if (
            input.recurrenceKind === "once" &&
            input.wakeInMinutes
          ) {
            payload.wake_at = new Date(
              Date.now() + input.wakeInMinutes * 60_000
            ).toISOString()
          }
          await bridge.harness.globalRuntimeCommand("schedules", [
            "update",
            scheduleId,
            JSON.stringify(payload),
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Updating schedules is unavailable in the connected daemon."
        )
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        schedules: mockAutomations.schedules.map((s) =>
          s.id === scheduleId
            ? {
                ...s,
                title: input.title.trim(),
                description: input.prompt.trim(),
                prompt: input.prompt.trim(),
                modeBadge: input.permissionMode ?? s.modeBadge,
                recurrenceKind: input.recurrenceKind,
                cronExpr:
                  input.recurrenceKind === "cron" ? input.cronExpr : undefined,
                everyMinutes:
                  input.recurrenceKind === "interval"
                    ? input.everyMinutes
                    : undefined,
                cronSummary:
                  input.recurrenceKind === "cron"
                    ? input.cronExpr?.trim() || s.cronSummary
                    : input.recurrenceKind === "interval"
                      ? `Every ${input.everyMinutes ?? 30}m`
                      : s.cronSummary,
                repo: input.workingDir
                  ? formatShortBasename(input.workingDir)
                  : s.repo,
                workingDir: input.workingDir,
              }
            : s
        ),
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
    async toggleSchedule(scheduleId: string): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          await bridge.harness.globalRuntimeCommand("schedules", [
            "toggle",
            scheduleId,
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Recurring schedule toggling is unavailable in the connected daemon."
        )
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        schedules: mockAutomations.schedules.map((s) =>
          s.id === scheduleId ? { ...s, enabled: !s.enabled } : s
        ),
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
    async runScheduleNow(scheduleId: string): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          await bridge.harness.globalRuntimeCommand("schedules", [
            "run",
            scheduleId,
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Running scheduled tasks is unavailable in the connected daemon."
        )
      }
      return structuredClone(mockAutomations)
    },
    async deleteSchedule(scheduleId: string): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          await bridge.harness.globalRuntimeCommand("schedules", [
            "cancel",
            scheduleId,
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Deleting scheduled tasks is unavailable in the connected daemon."
        )
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        schedules: mockAutomations.schedules.filter((s) => s.id !== scheduleId),
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
    async decideAmbientApproval(
      requestId: string,
      allow: boolean
    ): Promise<AutomationsState> {
      if (!IS_TEST_ENV) {
        const bridge = getBridge()
        if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
          await bridge.harness.globalRuntimeCommand("ambient", [
            "decide",
            requestId,
            allow ? "allow" : "deny",
          ])
          return ipcClient.automations.getState()
        }
        throw new Error(
          "Ambient approval decisions are unavailable in the connected daemon."
        )
      }
      const updated: AutomationsState = {
        ...mockAutomations,
        ambientApprovals: (mockAutomations.ambientApprovals ?? []).filter(
          (item) => item.id !== requestId
        ),
      }
      mockAutomations = updated
      return structuredClone(updated)
    },
  },

  plugins: {
    async getState(): Promise<PluginsState> {
      const mapExtensionsSnapshot = (
        ext: ExtensionSnapshotBridgePayload
      ): PluginsState => {
        const installedById = new Map(
          ext.mcpServers.map((s) => [s.id.toLowerCase(), s])
        )

        const blueprintPlugins: PluginCatalogItem[] = REAL_MCP_BLUEPRINTS.map(
          (bp) => {
            const live =
              installedById.get(bp.mcpServerId.toLowerCase()) ??
              installedById.get(bp.id.toLowerCase())
            return {
              id: bp.id,
              mcpServerId: live?.id ?? bp.mcpServerId,
              name: bp.name,
              description: live ? live.description : bp.description,
              category: bp.category,
              installed: Boolean(live),
              sourcePath: live?.sourcePath,
              scope: live?.scope ?? "global",
              transport: live?.transport ?? bp.transport,
              ...(live?.type ? { type: live.type } : {}),
              command: live?.command ?? bp.command,
              args: live?.args ?? bp.args,
              url: live?.url ?? bp.url,
              ...(live?.headers ? { headers: live.headers } : {}),
              ...(live?.headerKeys ? { headerKeys: live.headerKeys } : {}),
              envKeys: live?.envKeys,
              ...(typeof live?.timeout === "number"
                ? { timeout: live.timeout }
                : {}),
              ...(live?.revision ? { revision: live.revision } : {}),
              ...(live?.enabled === false ? { liveStatus: "disabled" as const } : {}),
              searchKeywords: `${bp.searchKeywords} ${bp.mcpServerId}`.toLowerCase(),
            }
          }
        )

        const matchedServerIds = new Set(
          blueprintPlugins
            .filter((p) => p.installed && p.mcpServerId)
            .map((p) => p.mcpServerId!.toLowerCase())
        )

        const customMcpPlugins: PluginCatalogItem[] = ext.mcpServers
          .filter((s) => !matchedServerIds.has(s.id.toLowerCase()))
          .map((s) => ({
            id: s.id,
            mcpServerId: s.id,
            name: s.name,
            description: s.description,
            category: "featured" as const,
            installed: true,
            ...(s.enabled === false ? { liveStatus: "disabled" as const } : {}),
            sourcePath: s.sourcePath,
            scope: s.scope,
            transport: s.transport,
            ...(s.type ? { type: s.type } : {}),
            command: s.command,
            args: s.args,
            url: s.url,
            ...(s.headers ? { headers: s.headers } : {}),
            ...(s.headerKeys ? { headerKeys: s.headerKeys } : {}),
            envKeys: s.envKeys,
            ...(typeof s.timeout === "number" ? { timeout: s.timeout } : {}),
            ...(s.revision ? { revision: s.revision } : {}),
            isCustomMcp: true,
            searchKeywords: `${s.name} mcp custom ${s.description}`.toLowerCase(),
          }))

        const allPlugins = [...customMcpPlugins, ...blueprintPlugins]
        return {
          featuredId: allPlugins[0]?.id ?? "Context7 Docs",
          plugins: allPlugins,
          skills: ext.skills,
          memories: ext.memories,
          ...(ext.mcpConfigErrors && ext.mcpConfigErrors.length > 0
            ? { mcpConfigErrors: ext.mcpConfigErrors }
            : {}),
          ...(ext.revisions ? { revisions: ext.revisions } : {}),
          ...(ext.diskSaved !== undefined
            ? {
                lastWriteStatus: {
                  diskSaved: Boolean(ext.diskSaved),
                  daemonReloaded: Boolean(ext.daemonReloaded),
                  ...(ext.reloadError ? { reloadError: ext.reloadError } : {}),
                },
              }
            : {}),
        }
      }

      const bridge = getBridge()
      let baseState: PluginsState
      if (!IS_TEST_ENV && bridge?.extensions?.list) {
        try {
          const ext = await bridge.extensions.list()
          baseState = mapExtensionsSnapshot(ext)
        } catch {
          baseState = mapExtensionsSnapshot({
            mcpConfigPath: "~/.rayu/mcp.json",
            mcpServers: [],
            skills: [],
            memories: [],
          })
        }
      } else if (!IS_TEST_ENV) {
        baseState = mapExtensionsSnapshot({
          mcpConfigPath: "~/.rayu/mcp.json",
          mcpServers: [],
          skills: [],
          memories: [],
        })
      } else {
        return structuredClone(mockPlugins)
      }

      if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        const wdArgs = wsDir ? ["--working-dir", wsDir] : []
        const [mcpRes, skillsRes, memoryRes] = await Promise.all([
          bridge.harness
            .globalRuntimeCommand("mcp", ["list", ...wdArgs])
            .catch(() => null),
          bridge.harness
            .globalRuntimeCommand("skills", ["list", ...wdArgs])
            .catch(() => null),
          bridge.harness
            .globalRuntimeCommand("memory", ["list", ...wdArgs])
            .catch(() => null),
        ])

        // Overlay live MCP connection status & tool counts from Rust SharedMcpPool
        if (
          mcpRes?.data &&
          typeof mcpRes.data === "object" &&
          Array.isArray((mcpRes.data as { servers?: unknown }).servers)
        ) {
          const liveServers = (
            mcpRes.data as { servers: Array<Record<string, unknown>> }
          ).servers
          const liveById = new Map<string, Record<string, unknown>>()
          for (const srv of liveServers) {
            const id = String(srv.id ?? "").trim().toLowerCase()
            if (id) liveById.set(id, srv)
          }
          baseState = {
            ...baseState,
            plugins: baseState.plugins.map((plugin) => {
              const key = (plugin.mcpServerId ?? plugin.id).toLowerCase()
              const live = liveById.get(key)
              if (!live) return plugin
              const rawStatus = String(live.status ?? "disconnected")
              const liveStatus: "connected" | "disconnected" | "disabled" =
                rawStatus === "connected"
                  ? "connected"
                  : rawStatus === "disabled"
                    ? "disabled"
                    : "disconnected"
              return {
                ...plugin,
                installed: true,
                liveConnected: Boolean(live.connected),
                liveStatus,
                liveToolCount:
                  typeof live.tool_count === "number" ? live.tool_count : 0,
                liveError:
                  typeof live.last_error === "string" ? live.last_error : null,
              }
            }),
          }
        }

        // Replace Skills with live Rust SkillRegistry + config.toml skills.disabled
        if (
          skillsRes?.data &&
          typeof skillsRes.data === "object" &&
          Array.isArray((skillsRes.data as { skills?: unknown }).skills)
        ) {
          const skillsPayload = skillsRes.data as {
            skills: Array<Record<string, unknown>>
            endorsed?: Array<Record<string, unknown>>
          }
          const rustSkills = skillsPayload.skills
          const mappedEndorsed: EndorsedSkillItem[] = Array.isArray(
            skillsPayload.endorsed
          )
            ? skillsPayload.endorsed.map((item) => ({
                name: String(item.name ?? "skill"),
                description: String(item.description ?? ""),
                category: String(item.category ?? "Endorsed"),
                source: String(item.source ?? ""),
                ...(typeof item.install === "string"
                  ? { install: item.install }
                  : {}),
                installed: Boolean(item.installed),
              }))
            : []
          baseState = {
            ...baseState,
            skills: rustSkills.map((sk) => {
              const name = String(sk.name ?? "skill")
              const tokensNum =
                typeof sk.tokens === "number" ? sk.tokens : 0
              const tokensLabel =
                tokensNum >= 1_000
                  ? `${(tokensNum / 1_000).toFixed(1)}K tok`
                  : `${tokensNum} tok`
              const rawScope = String(sk.scope ?? "global")
              const scopeLabel =
                rawScope === "project" ? "Workspace" : "Global"
              return {
                id: name,
                name,
                scope: scopeLabel,
                tokens: tokensLabel,
                description:
                  typeof sk.description === "string" && sk.description.trim()
                    ? sk.description.trim()
                    : typeof sk.path === "string"
                      ? sk.path
                      : "Loaded Rayu skill",
                enabled: sk.enabled !== false,
              }
            }),
            endorsedSkills: mappedEndorsed,
          }
        }

        // Replace Memory files & add live Jev Memory Graph entries from Rust
        if (memoryRes?.data && typeof memoryRes.data === "object") {
          const memData = memoryRes.data as Record<string, unknown>
          const rawFiles = Array.isArray(memData.instruction_files)
            ? (memData.instruction_files as Array<Record<string, unknown>>)
            : null
          const rawGraph = Array.isArray(memData.graph_entries)
            ? (memData.graph_entries as Array<Record<string, unknown>>)
            : []
          const formatTok = (n: number) =>
            n >= 1_000 ? `${(n / 1_000).toFixed(1)}K tok` : `${n} tok`
          const mappedFiles: MemoryFileItem[] | null = rawFiles
            ? rawFiles.map((f, idx) => {
                const modMs =
                  typeof f.modified_ms === "number" ? f.modified_ms : null
                const label = String(f.name ?? f.path ?? "AGENTS.md")
                const realPath =
                  typeof f.path === "string" && f.path.trim()
                    ? f.path.trim()
                    : label
                const scope: "project" | "global" =
                  f.scope === "global" || label.startsWith("~")
                    ? "global"
                    : "project"
                return {
                  id: `mem_${idx}_${label}`,
                  path: label,
                  filePath: realPath,
                  scope,
                  tokens: formatTok(
                    typeof f.tokens === "number" ? f.tokens : 0
                  ),
                  updatedAt: modMs
                    ? formatRelativeTimestamp(modMs)
                    : "Loaded",
                  preview:
                    typeof f.preview === "string" && f.preview.trim()
                      ? f.preview.trim()
                      : "Instruction file",
                }
              })
            : null
          const mappedGraph: MemoryGraphItem[] = rawGraph.map((g, idx) => ({
            id: String(g.id ?? `graph_${idx}`),
            scope: String(g.scope ?? "global"),
            category: String(g.category ?? "learning"),
            content: String(g.content ?? ""),
            tags: Array.isArray(g.tags)
              ? g.tags.filter((t): t is string => typeof t === "string")
              : [],
            ...(typeof g.confidence === "number"
              ? { confidence: g.confidence }
              : {}),
            updatedAt:
              typeof g.updated_at === "string"
                ? formatRelativeTimestamp(Date.parse(g.updated_at))
                : "Active",
            tokens: formatTok(typeof g.tokens === "number" ? g.tokens : 0),
          }))
          baseState = {
            ...baseState,
            ...(mappedFiles ? { memories: mappedFiles } : {}),
            memoryGraph: mappedGraph,
            ...(typeof memData.enabled === "boolean"
              ? { memoryEnabled: memData.enabled }
              : {}),
            ...(typeof memData.jev_provider === "boolean"
              ? { memoryJevProvider: memData.jev_provider }
              : {}),
          }
        }
      }

      const installedSkillNames = new Set(
        baseState.skills.map((s) => s.name.toLowerCase())
      )
      const existingEndorsed = baseState.endorsedSkills ?? []
      const seenEndorsed = new Set(
        existingEndorsed.map((e) => e.name.toLowerCase())
      )
      const fallbackObsidianEndorsed: EndorsedSkillItem[] = [
        {
          name: "obsidian-markdown",
          description:
            "Create and edit Obsidian Flavored Markdown (.md) notes with wikilinks, embeds, callouts, properties, and Obsidian-specific syntax.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install obsidian-markdown",
          installed: installedSkillNames.has("obsidian-markdown"),
        },
        {
          name: "obsidian-bases",
          description:
            "Create and edit Obsidian Bases (.base) with views, filters, formulas, and summaries.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install obsidian-bases",
          installed: installedSkillNames.has("obsidian-bases"),
        },
        {
          name: "json-canvas",
          description:
            "Create and edit Obsidian Canvas (.canvas) files using the JSON Canvas format with nodes, edges, groups, and connections.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install json-canvas",
          installed: installedSkillNames.has("json-canvas"),
        },
        {
          name: "obsidian-cli",
          description:
            "Interact with local Obsidian vaults via the Obsidian CLI, including searching, reading, managing notes, and plugin/theme development.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install obsidian-cli",
          installed: installedSkillNames.has("obsidian-cli"),
        },
        {
          name: "obsidian-headless",
          description:
            "Sync and publish Obsidian vaults from the command line using Obsidian Headless (ob) without the desktop app.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install obsidian-headless",
          installed: installedSkillNames.has("obsidian-headless"),
        },
        {
          name: "defuddle",
          description:
            "Extract clean Markdown from web pages using Defuddle, removing clutter to save tokens.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install defuddle",
          installed: installedSkillNames.has("defuddle"),
        },
        {
          name: "knap",
          description:
            "Render Markdown templates from JSON or CSV data using Knap, including batch file generation.",
          category: "Obsidian Connectors",
          source: "obsidianmd/obsidian-skills (https://obsidian.md/help/connectors)",
          install: "rayu skills install knap",
          installed: installedSkillNames.has("knap"),
        },
      ]
      const mergedEndorsed: EndorsedSkillItem[] = [
        ...existingEndorsed.map((item) => ({
          ...item,
          installed:
            item.installed || installedSkillNames.has(item.name.toLowerCase()),
        })),
        ...fallbackObsidianEndorsed.filter(
          (item) => !seenEndorsed.has(item.name.toLowerCase())
        ),
      ]
      return {
        ...baseState,
        endorsedSkills: mergedEndorsed,
      }
    },
    async toggleMcp(serverId: string, enable: boolean): Promise<PluginsState> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        const wdArgs = wsDir ? ["--working-dir", wsDir] : []
        await bridge.harness.globalRuntimeCommand("mcp", [
          "toggle",
          serverId,
          enable ? "on" : "off",
          ...wdArgs,
        ])
        await bridge.harness
          .globalRuntimeCommand("mcp", ["reload", ...wdArgs])
          .catch(() => {})
        return this.getState()
      }
      if (!IS_TEST_ENV) {
        throw new Error("Rayu daemon is not connected.")
      }
      mockPlugins = {
        ...mockPlugins,
        plugins: mockPlugins.plugins.map((p) =>
          p.id === serverId || p.mcpServerId === serverId
            ? {
                ...p,
                liveStatus: enable ? "connected" : "disabled",
                liveConnected: enable,
              }
            : p
        ),
      }
      return structuredClone(mockPlugins)
    },
    async testMcp(serverId: string): Promise<{
      ok: boolean
      status: string
      toolCount: number
      message: string
    }> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        const args = ["test", serverId, ...(wsDir ? ["--working-dir", wsDir] : [])]
        const res = await bridge.harness.globalRuntimeCommand("mcp", args)
        const d =
          res?.data && typeof res.data === "object"
            ? (res.data as Record<string, unknown>)
            : {}
        return {
          ok: d.connected === true || d.ok === true,
          status: String(d.status ?? (d.connected ? "connected" : "failed")),
          toolCount: typeof d.tool_count === "number" ? d.tool_count : 0,
          message: res?.message || `Tested MCP server ${serverId}`,
        }
      }
      if (!IS_TEST_ENV) {
        throw new Error("Rayu daemon is not connected.")
      }
      return {
        ok: true,
        status: "connected",
        toolCount: 0,
        message: `Tested ${serverId}`,
      }
    },
    async setMemoryEnabled(enabled: boolean): Promise<PluginsState> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        await bridge.harness.globalRuntimeCommand("memory", [
          enabled ? "on" : "off",
        ])
        const activeSessionId = useAppStore.getState().activeSessionId
        if (
          activeSessionId &&
          !activeSessionId.startsWith("ses_") &&
          bridge.harness.runtimeCommand
        ) {
          await bridge.harness
            .runtimeCommand(activeSessionId, "memory", [enabled ? "on" : "off"])
            .catch(() => {})
        }
        return this.getState()
      }
      if (!IS_TEST_ENV) {
        throw new Error("Rayu daemon is not connected.")
      }
      return { ...structuredClone(mockPlugins), memoryEnabled: enabled }
    },
    async extractMemory(
      sessionId: string
    ): Promise<{ scheduled: boolean; message: string }> {
      const bridge = getBridge()
      if (!IS_TEST_ENV) {
        if (!sessionId || sessionId.startsWith("ses_")) {
          throw new Error(
            "Open or start a live daemon session first to extract memory."
          )
        }
        if (bridge?.harness?.runtimeCommand && (await isHarnessLive())) {
          const res = await bridge.harness.runtimeCommand(sessionId, "memory", [
            "extract",
          ])
          const d =
            res?.data && typeof res.data === "object"
              ? (res.data as Record<string, unknown>)
              : {}
          return {
            scheduled: d.scheduled !== false,
            message: res?.message || "Memory extraction scheduled.",
          }
        }
        throw new Error("Rayu daemon is not connected.")
      }
      return {
        scheduled: true,
        message: "Extracted durable learnings from active session.",
      }
    },
    async toggleInstall(pluginId: string): Promise<PluginsState> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.extensions?.list &&
        bridge.extensions.upsertMcp &&
        bridge.extensions.removeMcp
      ) {
        const current = await this.getState()
        const target = current.plugins.find(
          (p) =>
            p.id === pluginId ||
            p.mcpServerId?.toLowerCase() === pluginId.toLowerCase()
        )
        const serverId = target?.mcpServerId ?? pluginId
        if (target?.installed) {
          const writeRes = await bridge.extensions.removeMcp(
            serverId,
            target.scope
          )
          const next = await this.getState()
          return {
            ...next,
            ...(writeRes?.diskSaved !== undefined
              ? {
                  lastWriteStatus: {
                    diskSaved: Boolean(writeRes.diskSaved),
                    daemonReloaded: Boolean(writeRes.daemonReloaded),
                    ...(writeRes.reloadError
                      ? { reloadError: writeRes.reloadError }
                      : {}),
                  },
                }
              : {}),
          }
        }
        const bp = findMcpBlueprint(pluginId)
        if (bp) {
          const writeRes = await bridge.extensions.upsertMcp({
            id: bp.mcpServerId,
            scope: "global",
            command: bp.command,
            args: bp.args,
            url: bp.url,
          })
          const next = await this.getState()
          return {
            ...next,
            ...(writeRes?.diskSaved !== undefined
              ? {
                  lastWriteStatus: {
                    diskSaved: Boolean(writeRes.diskSaved),
                    daemonReloaded: Boolean(writeRes.daemonReloaded),
                    ...(writeRes.reloadError
                      ? { reloadError: writeRes.reloadError }
                      : {}),
                  },
                }
              : {}),
          }
        }
        throw new Error(
          `No default MCP configuration for "${target?.name ?? pluginId}". Use Configure to enter its server command or URL.`
        )
      }
      if (!IS_TEST_ENV) {
        throw new Error("MCP extensions bridge is unavailable.")
      }
      mockPlugins = {
        ...mockPlugins,
        plugins: mockPlugins.plugins.map((p) =>
          p.id === pluginId && !p.infoOnly
            ? { ...p, installed: !p.installed }
            : p
        ),
      }
      return structuredClone(mockPlugins)
    },
    async upsertMcp(input: {
      id: string
      scope?: "global" | "workspace"
      type?: string
      command?: string
      args?: string[]
      url?: string
      headers?: Record<string, string>
      env?: Record<string, string>
      timeout?: number
      expectedRevision?: string
      clearFields?: string[]
    }): Promise<PluginsState> {
      const bridge = getBridge()
      let writeRes: ExtensionSnapshotBridgePayload | undefined
      if (bridge?.extensions?.upsertMcp) {
        writeRes = await bridge.extensions.upsertMcp(input)
      }
      const next = await this.getState()
      return {
        ...next,
        ...(writeRes?.diskSaved !== undefined
          ? {
              lastWriteStatus: {
                diskSaved: Boolean(writeRes.diskSaved),
                daemonReloaded: Boolean(writeRes.daemonReloaded),
                ...(writeRes.reloadError
                  ? { reloadError: writeRes.reloadError }
                  : {}),
              },
            }
          : {}),
      }
    },
    async removeMcp(
      id: string,
      scope?: "global" | "workspace"
    ): Promise<PluginsState> {
      const bridge = getBridge()
      let writeRes: ExtensionSnapshotBridgePayload | undefined
      if (bridge?.extensions?.removeMcp) {
        writeRes = await bridge.extensions.removeMcp(id, scope)
      }
      const next = await this.getState()
      return {
        ...next,
        ...(writeRes?.diskSaved !== undefined
          ? {
              lastWriteStatus: {
                diskSaved: Boolean(writeRes.diskSaved),
                daemonReloaded: Boolean(writeRes.daemonReloaded),
                ...(writeRes.reloadError
                  ? { reloadError: writeRes.reloadError }
                  : {}),
              },
            }
          : {}),
      }
    },
    async createSkill(input: {
      name: string
      description: string
      instructions?: string
    }): Promise<PluginsState> {
      const bridge = getBridge()
      if (bridge?.extensions?.createSkill) {
        await bridge.extensions.createSkill(input)
      }
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        await bridge.harness
          .globalRuntimeCommand(
            "skills",
            wsDir ? ["list", "--working-dir", wsDir] : ["list"]
          )
          .catch(() => {})
      }
      return this.getState()
    },
    async installSkill(input: {
      source: string
      skills?: string[]
      scope?: "global" | "project"
    }): Promise<{
      state: PluginsState
      installedCount: number
      message: string
    }> {
      const bridge = getBridge()
      if (!IS_TEST_ENV && bridge?.extensions?.installSkill) {
        const res = await bridge.extensions.installSkill(input)
        const state = await this.getState()
        return {
          state,
          installedCount: res.installedCount,
          message: res.message,
        }
      }
      const target = input.source.trim().toLowerCase()
      const toAdd =
        target === "obsidian" || target.includes("obsidian.md/help/connectors")
          ? [
              "obsidian-markdown",
              "obsidian-bases",
              "json-canvas",
              "obsidian-cli",
              "obsidian-headless",
              "defuddle",
              "knap",
            ]
          : [input.source.trim()]
      for (const name of toAdd) {
        if (!mockPlugins.skills.some((s) => s.name === name)) {
          mockPlugins = {
            ...mockPlugins,
            skills: [
              {
                id: name,
                name,
                scope: input.scope === "project" ? "Workspace" : "Global",
                tokens: "1.2K tok",
                description: `Installed ${name} skill`,
                enabled: true,
              },
              ...mockPlugins.skills,
            ],
          }
        }
      }
      const state = await this.getState()
      return {
        state,
        installedCount: toAdd.length,
        message: `Installed ${toAdd.length} skill${toAdd.length === 1 ? "" : "s"}.`,
      }
    },
    async toggleSkill(skillId: string): Promise<PluginsState> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        const args = [
          "toggle",
          skillId.trim(),
          ...(wsDir ? ["--working-dir", wsDir] : []),
        ]
        await bridge.harness.globalRuntimeCommand("skills", args)
        return this.getState()
      }
      if (!IS_TEST_ENV && bridge?.extensions?.toggleSkill) {
        await bridge.extensions.toggleSkill(skillId)
        return this.getState()
      }
      mockPlugins = {
        ...mockPlugins,
        skills: mockPlugins.skills.map((s) =>
          s.id === skillId ? { ...s, enabled: !s.enabled } : s
        ),
      }
      return structuredClone(mockPlugins)
    },
    async readInstruction(filePath: string): Promise<InstructionFilePayload> {
      const bridge = getBridge()
      if (!IS_TEST_ENV && bridge?.extensions?.readInstruction) {
        return bridge.extensions.readInstruction(filePath)
      }
      const existing = mockPlugins.memories.find(
        (m) => m.path === filePath || m.filePath === filePath
      )
      return {
        path: filePath,
        label: existing?.path ?? filePath,
        scope: filePath.startsWith("~") ? "global" : "project",
        exists: Boolean(existing),
        content: existing?.preview ?? "",
      }
    },
    async writeInstruction(
      filePath: string,
      content: string
    ): Promise<InstructionFilePayload> {
      const bridge = getBridge()
      if (!IS_TEST_ENV && bridge?.extensions?.writeInstruction) {
        return bridge.extensions.writeInstruction(filePath, content)
      }
      const nextItem: MemoryFileItem = {
        id: `mem_${filePath}`,
        path: filePath,
        filePath,
        scope: filePath.startsWith("~") ? "global" : "project",
        tokens: `${Math.max(1, Math.round(content.length / 4))} tok`,
        updatedAt: "Just now",
        preview: content.slice(0, 180) || "Instruction file",
      }
      const exists = mockPlugins.memories.some(
        (m) => m.path === filePath || m.filePath === filePath
      )
      mockPlugins = {
        ...mockPlugins,
        memories: exists
          ? mockPlugins.memories.map((m) =>
              m.path === filePath || m.filePath === filePath ? nextItem : m
            )
          : [nextItem, ...mockPlugins.memories],
      }
      return {
        path: filePath,
        label: filePath,
        scope: filePath.startsWith("~") ? "global" : "project",
        exists: true,
        content,
        saved: true,
      }
    },
    async addMemoryEntry(input: {
      scope: "project" | "global"
      category: string
      content: string
    }): Promise<PluginsState> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        const wdArgs = wsDir ? ["--working-dir", wsDir] : []
        await bridge.harness.globalRuntimeCommand("memory", [
          "add",
          input.scope,
          input.category || "fact",
          input.content.trim(),
          ...wdArgs,
        ])
        return this.getState()
      }
      if (!IS_TEST_ENV) {
        throw new Error("Rayu daemon is not connected.")
      }
      const nextEntry: MemoryGraphItem = {
        id: `mem_local_${Date.now()}`,
        scope: input.scope,
        category: input.category || "fact",
        content: input.content.trim(),
        tags: [],
        confidence: 1,
        updatedAt: "Just now",
        tokens: `${Math.max(1, Math.round(input.content.length / 4))} tok`,
      }
      mockPlugins = {
        ...mockPlugins,
        memoryGraph: [nextEntry, ...(mockPlugins.memoryGraph ?? [])],
      }
      return structuredClone(mockPlugins)
    },
    async deleteMemoryEntry(id: string): Promise<PluginsState> {
      const bridge = getBridge()
      if (
        !IS_TEST_ENV &&
        bridge?.harness?.globalRuntimeCommand &&
        (await isHarnessLive())
      ) {
        const wsDir = useAppStore.getState().activeWorkspacePath?.trim()
        const wdArgs = wsDir ? ["--working-dir", wsDir] : []
        await bridge.harness.globalRuntimeCommand("memory", [
          "delete",
          id,
          ...wdArgs,
        ])
        return this.getState()
      }
      if (!IS_TEST_ENV) {
        throw new Error("Rayu daemon is not connected.")
      }
      mockPlugins = {
        ...mockPlugins,
        memoryGraph: (mockPlugins.memoryGraph ?? []).filter((e) => e.id !== id),
      }
      return structuredClone(mockPlugins)
    },
    async setFeatured(pluginId: string): Promise<PluginsState> {
      mockPlugins = {
        ...mockPlugins,
        featuredId: pluginId,
      }
      if (!IS_TEST_ENV) {
        const next = await this.getState()
        return { ...next, featuredId: pluginId }
      }
      return structuredClone(mockPlugins)
    },
  },

  changes: {
    async getState(): Promise<ChangesState> {
      const bridge = getBridge()
      if (bridge?.git?.getChanges) {
        try {
          const live = await bridge.git.getChanges()
          // CRITICAL FIX: return live even when files.length === 0 (clean repo!),
          // never fall back to fake prototype diffs on a clean git worktree.
          if (live) {
            return live
          }
        } catch {
          // Fall through when outside a git repository
        }
      }
      if (!IS_TEST_ENV) {
        return {
          isGitRepo: false,
          branch: "",
          totalAdditions: 0,
          totalDeletions: 0,
          files: [],
        }
      }
      return structuredClone(mockChanges)
    },
    async acceptFile(fileId: string): Promise<ChangesState> {
      const bridge = getBridge()
      if (!IS_TEST_ENV) {
        if (!bridge?.git?.getChanges || !bridge?.git?.toggleStage) {
          throw new Error("Git staging bridge is unavailable.")
        }
        const live = await bridge.git.getChanges()
        const target = live?.files.find((f) => f.id === fileId)
        if (!target) {
          throw new Error("Changed file is no longer present in git status.")
        }
        const updated = await bridge.git.toggleStage(target.path, false)
        if (!updated) {
          throw new Error(`Failed to stage ${target.path}.`)
        }
        return updated
      }
      mockChanges = {
        ...mockChanges,
        files: mockChanges.files.map((f) =>
          f.id === fileId ? { ...f, accepted: true, rejected: false } : f
        ),
      }
      return structuredClone(mockChanges)
    },
    async rejectFile(fileId: string): Promise<ChangesState> {
      const bridge = getBridge()
      if (!IS_TEST_ENV) {
        if (!bridge?.git?.getChanges || !bridge?.git?.discardFile) {
          throw new Error("Git discard bridge is unavailable.")
        }
        const live = await bridge.git.getChanges()
        const target = live?.files.find((f) => f.id === fileId)
        if (!target) {
          throw new Error("Changed file is no longer present in git status.")
        }
        const updated = await bridge.git.discardFile(target.path)
        if (!updated) {
          throw new Error(`Failed to discard changes in ${target.path}.`)
        }
        return updated
      }
      mockChanges = {
        ...mockChanges,
        files: mockChanges.files.map((f) =>
          f.id === fileId ? { ...f, rejected: true, accepted: false } : f
        ),
      }
      return structuredClone(mockChanges)
    },
    async toggleStage(fileId: string): Promise<ChangesState | null> {
      const bridge = getBridge()
      if (bridge?.git?.getChanges && bridge?.git?.toggleStage) {
        const live = await bridge.git.getChanges()
        const target = live?.files.find((f) => f.id === fileId)
        if (target) {
          const updated = await bridge.git.toggleStage(
            target.path,
            Boolean(target.staged)
          )
          if (updated) return updated
        }
      }
      return null
    },
    async stageAll(staged: boolean): Promise<ChangesState | null> {
      const bridge = getBridge()
      if (bridge?.git?.stageAll) {
        const updated = await bridge.git.stageAll(staged)
        if (updated) return updated
      }
      return null
    },
    async createBranch(
      branch: string,
      checkout = true
    ): Promise<{ ok: boolean; branch: string; error?: string }> {
      const bridge = getBridge()
      if (bridge?.git?.createBranch) {
        return bridge.git.createBranch(branch, checkout)
      }
      return { ok: true, branch }
    },
    async fetch(): Promise<GitSyncActionResult> {
      const bridge = getBridge()
      if (bridge?.git?.fetch) {
        return bridge.git.fetch()
      }
      return { ok: true, branch: mockChanges.branch, output: "Fetched origin." }
    },
    async pull(): Promise<GitSyncActionResult> {
      const bridge = getBridge()
      if (bridge?.git?.pull) {
        return bridge.git.pull()
      }
      return { ok: true, branch: mockChanges.branch, output: "Already up to date." }
    },
    async push(setUpstream = true): Promise<GitSyncActionResult> {
      const bridge = getBridge()
      if (bridge?.git?.push) {
        return bridge.git.push(setUpstream)
      }
      return {
        ok: true,
        branch: mockChanges.branch,
        remote: "origin",
        output: `Pushed ${mockChanges.branch} to origin.`,
      }
    },
    async initRepo(): Promise<GitSyncActionResult> {
      const bridge = getBridge()
      if (bridge?.git?.init) {
        return bridge.git.init()
      }
      return { ok: true, branch: "main", output: "Initialized git repository." }
    },
    async commitStaged(input: { message: string }) {
      const bridge = getBridge()
      if (bridge?.git?.commit) {
        return bridge.git.commit(input.message)
      }
      return null
    },
    async createPullRequest(input: {
      baseBranch: string
      headBranch: string
      title: string
      summary: string
    }) {
      const bridge = getBridge()
      if (bridge?.git?.createPr) {
        return bridge.git.createPr(input)
      }
      return null
    },
    async getFileDiff(filePath: string): Promise<InlineDiffHunkLine[]> {
      const bridge = getBridge()
      if (bridge?.git?.getFileDiff) {
        return bridge.git.getFileDiff(filePath)
      }
      return []
    },
    async getCommits(): Promise<GitCommitSummary[]> {
      const bridge = getBridge()
      if (bridge?.git?.getCommits) {
        try {
          const live = await bridge.git.getCommits()
          if (Array.isArray(live)) {
            return live
          }
        } catch {
          // Fall back below
        }
      }
      if (!IS_TEST_ENV) {
        return []
      }
      return [
        {
          hash: "d28d576f",
          message: "feat(session): route lookups through ShardStore::lookup",
          author: "rayu@rayucode.com",
          relativeTime: "2h ago",
        },
        {
          hash: "42d20e80",
          message: "refactor(cache): retire legacy RwLock SessionCache path",
          author: "rayu@rayucode.com",
          relativeTime: "5h ago",
        },
        {
          hash: "2fe96905",
          message: "docs(migration): document KV prefix cache rollout plan",
          author: "rayu@rayucode.com",
          relativeTime: "1d ago",
        },
      ]
    },
  },

  telegram: {
    async getState(): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.getState && !IS_TEST_ENV) {
        return bridge.telegram.getState()
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/state")
      }
      return structuredClone(IS_TEST_ENV ? mockTelegram : runtimeTelegram)
    },
    async setMode(mode: TelegramState["mode"]): Promise<TelegramState> {
      if (IS_TEST_ENV) {
        mockTelegram = { ...mockTelegram, mode }
        return structuredClone(mockTelegram)
      }
      const current = await ipcClient.telegram.getState()
      runtimeTelegram = { ...current, mode }
      return structuredClone(runtimeTelegram)
    },
    async startHosted(replaceExisting = false): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.startHosted && !IS_TEST_ENV) {
        return bridge.telegram.startHosted(replaceExisting)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/start-hosted", {
          method: "POST",
          body: { replaceExisting },
        })
      }
      const target = IS_TEST_ENV ? mockTelegram : runtimeTelegram
      const token = `rayu_${Math.random().toString(36).slice(2, 10)}`
      const updated: TelegramState = {
        ...target,
        mode: "hosted",
        linked: false,
        configured: true,
        pairingCommand: `/start ${token}`,
        pairingLink: `https://t.me/RayuCodeBot?start=${token}`,
        qrSize: 29,
        qrPath: "M4 4h7v1h-7z",
        pendingUntil: Math.floor(Date.now() / 1000) + 600,
      }
      if (IS_TEST_ENV) mockTelegram = updated
      else runtimeTelegram = updated
      return structuredClone(updated)
    },
    async connectBotToken(input: {
      botToken: string
      allowedChatId?: string
      replaceExisting?: boolean
    }): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.connectBotToken && !IS_TEST_ENV) {
        return bridge.telegram.connectBotToken(input)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/connect-bot-token", {
          method: "POST",
          body: input,
        })
      }
      const target = IS_TEST_ENV ? mockTelegram : runtimeTelegram
      const updated: TelegramState = {
        ...target,
        mode: "connected",
        linked: true,
        configured: true,
        bridgeMode: "botfather",
        connectedBotHandle: "@custom_rayu_bot",
        chatId: input.allowedChatId?.trim() || target.chatId,
        mediaDelivery: "Inline images & MP4",
      }
      if (IS_TEST_ENV) mockTelegram = updated
      else runtimeTelegram = updated
      return structuredClone(updated)
    },
    async disconnect(localOnly = false): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.disconnect && !IS_TEST_ENV) {
        return bridge.telegram.disconnect(localOnly)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/disconnect", {
          method: "POST",
          body: { localOnly },
        })
      }
      const target = IS_TEST_ENV ? mockTelegram : runtimeTelegram
      const updated: TelegramState = {
        ...target,
        mode: "hosted",
        linked: false,
        configured: false,
        chatId: "Not paired",
        qrSize: null,
        qrPath: null,
        pairingLink: "",
      }
      if (IS_TEST_ENV) mockTelegram = updated
      else runtimeTelegram = updated
      return structuredClone(updated)
    },
    async resolveApproval(
      approvalId: string,
      decision: "approved" | "denied"
    ): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.resolveApproval && !IS_TEST_ENV) {
        return bridge.telegram.resolveApproval(approvalId, decision)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/resolve-approval", {
          method: "POST",
          body: { approvalId, decision },
        })
      }
      const target = IS_TEST_ENV ? mockTelegram : runtimeTelegram
      const updated = {
        ...target,
        approvals: target.approvals.map((a) =>
          a.id === approvalId ? { ...a, status: decision } : a
        ),
      }
      if (IS_TEST_ENV) mockTelegram = updated
      else runtimeTelegram = updated
      return structuredClone(updated)
    },
    async setRemoteUninstall(enabled: boolean): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.setRemoteUninstall && !IS_TEST_ENV) {
        return bridge.telegram.setRemoteUninstall(enabled)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/set-remote-uninstall", {
          method: "POST",
          body: { enabled },
        })
      }
      if (IS_TEST_ENV) {
        mockTelegram = { ...mockTelegram, remoteUninstallEnabled: enabled }
        return structuredClone(mockTelegram)
      }
      runtimeTelegram = { ...runtimeTelegram, remoteUninstallEnabled: enabled }
      return structuredClone(runtimeTelegram)
    },
    async selectSession(sessionId: string): Promise<TelegramState> {
      const bridge = getBridge()
      if (bridge?.telegram?.selectSession && !IS_TEST_ENV) {
        return bridge.telegram.selectSession(sessionId)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<TelegramState>("telegram/select-session", {
          method: "POST",
          body: { sessionId },
        })
      }
      const target = IS_TEST_ENV ? mockTelegram : runtimeTelegram
      const updated: TelegramState = {
        ...target,
        drivingSession: sessionId,
      }
      if (IS_TEST_ENV) mockTelegram = updated
      else runtimeTelegram = updated
      return structuredClone(updated)
    },
    async sendTestPing(): Promise<{
      ok: boolean
      target?: string
      chatId?: string
    }> {
      const bridge = getBridge()
      if (bridge?.telegram?.sendTestPing && !IS_TEST_ENV) {
        return bridge.telegram.sendTestPing()
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<{ ok: boolean; target?: string; chatId?: string }>(
          "telegram/ping",
          { method: "POST", body: {} }
        )
      }
      const target = IS_TEST_ENV ? mockTelegram : runtimeTelegram
      return {
        ok: true,
        target: target.connectedBotHandle,
        chatId: target.chatId,
      }
    },
  },

  settings: {
    async getState(): Promise<SettingsState> {
      if (IS_TEST_ENV) {
        return structuredClone(mockSettings)
      }

      const bridge = getBridge()
      let persistedPrefs: Partial<SettingsState["preferences"]> & {
        useAllCredits?: boolean
      } = {}
      if (bridge?.storage?.getPreferences) {
        try {
          persistedPrefs = await bridge.storage.getPreferences()
        } catch {
          // ignore
        }
      }
      const mergedPrefs: SettingsState["preferences"] = {
        ...mockSettings.preferences,
        ...persistedPrefs,
      }

      const signedOutState: SettingsState = {
        account: {
          name: "Not signed in",
          username: "Guest",
          email: "Sign in to connect your Rayu Cloud account",
          plan: "Signed out",
          ageRange: "—",
          builderProfile: "Not connected",
          streakDays: 0,
          sessionsCompleted: runtimeSessions.length,
          kvSavingsPct: "0%",
        },
        usage: {
          planName: "No active plan",
          monthlyCreditsAllowance: 0,
          monthlyCreditsRemaining: 0,
          fiveHourCap: 0,
          fiveHourLeft: 0,
          weeklyCap: 0,
          weeklyLeft: 0,
          useAllCredits:
            persistedPrefs.useAllCredits ?? mockSettings.usage.useAllCredits,
          paygCredits: 0,
        },
        preferences: mergedPrefs,
      }

      if (!lastKnownAuthState?.signedIn) {
        return signedOutState
      }

      const state = structuredClone(signedOutState)
      const user = lastKnownAuthState.user
      if (user) {
        const email = user.email ?? ""
        const handle = email.includes("@")
          ? `@${email.split("@")[0]}`
          : user.role || "member"
        const displayName = user.displayName?.trim() || email || "Rayu User"
        state.account = {
          ...state.account,
          name: displayName,
          email: email || "Connected via Rayu Cloud",
          username: handle,
          builderProfile: displayName,
        }
      } else if (lastKnownAuthState.method === "apiKey") {
        state.account = {
          ...state.account,
          name: "Rayu Cloud API Key",
          email: "Authenticated via RAYU_API_KEY",
          username: "api-key",
          builderProfile: "API Key",
        }
      }

      const credits = lastKnownAuthState.credits
      if (credits) {
        const fiveHourCap = credits.creditsPer5h ?? 0
        const fiveHourUsed = credits.windowUsedCredits ?? 0
        const fiveHourLeft =
          fiveHourCap > 0
            ? Math.max(0, Math.round((fiveHourCap - fiveHourUsed) * 100) / 100)
            : 0

        const weeklyCap = credits.creditsPerWeek ?? 0
        const weeklyUsed = credits.weekUsedCredits ?? 0
        const weeklyLeft =
          weeklyCap > 0
            ? Math.max(0, Math.round((weeklyCap - weeklyUsed) * 100) / 100)
            : 0

        state.account.plan = credits.plan || "Rayu Cloud"
        state.usage = {
          ...state.usage,
          planName: credits.planName || credits.plan || "Rayu Cloud",
          monthlyCreditsAllowance: credits.creditsPerPeriod ?? 0,
          monthlyCreditsRemaining: credits.remainingCredits ?? 0,
          fiveHourCap,
          fiveHourLeft,
          weeklyCap,
          weeklyLeft,
          useAllCredits:
            credits.limitMode != null
              ? credits.limitMode === "full_credits" ||
                credits.limitMode === "unlimited"
              : state.usage.useAllCredits,
          paygCredits: Math.round(credits.topupBalance ?? 0),
        }
      }
      return state
    },
    async updatePreferences(
      patch: Partial<SettingsState["preferences"]>
    ): Promise<SettingsState> {
      mockSettings = {
        ...mockSettings,
        preferences: { ...mockSettings.preferences, ...patch },
      }
      const bridge = getBridge()
      if (!IS_TEST_ENV && bridge?.storage?.updatePreferences) {
        await bridge.storage.updatePreferences(patch).catch(() => {})
      }
      return ipcClient.settings.getState()
    },
    async setUseAllCredits(useAllCredits: boolean): Promise<SettingsState> {
      const bridge = getBridge()
      if (!IS_TEST_ENV && bridge?.auth?.setLimitMode) {
        const nextAuth = await bridge.auth.setLimitMode(
          useAllCredits ? "full_credits" : "gated"
        )
        setLastKnownAuthState(nextAuth)
      }
      mockSettings = {
        ...mockSettings,
        usage: { ...mockSettings.usage, useAllCredits },
      }
      if (!IS_TEST_ENV && bridge?.storage?.updatePreferences) {
        await bridge.storage.updatePreferences({ useAllCredits }).catch(() => {})
      }
      return ipcClient.settings.getState()
    },
  },

  harness: {
    onEvent(cb: (frame: Record<string, unknown>) => void): () => void {
      localHarnessListeners.add(cb)
      const bridge = getBridge()
      const unsubBridge = bridge?.harness?.onEvent
        ? bridge.harness.onEvent(cb)
        : () => {}
      return () => {
        localHarnessListeners.delete(cb)
        unsubBridge()
      }
    },
    recordSyncedModel(sessionId: string, model: string, provider?: string): void {
      if (!sessionId || !model) return
      const spec = formatHarnessModelSpec(model, provider)
      if (spec) {
        lastSyncedModelBySession.set(sessionId, spec)
      }
    },
    clearSyncedModel(sessionId: string): void {
      if (!sessionId) return
      lastSyncedModelBySession.delete(sessionId)
    },
    recordSyncedEffort(sessionId: string, effort?: string): void {
      if (!sessionId) return
      const normalized = effort?.trim().toLowerCase() ?? ""
      if (normalized && normalized !== "auto") {
        lastSyncedEffortBySession.set(sessionId, normalized)
      } else {
        lastSyncedEffortBySession.delete(sessionId)
      }
    },
    clearSyncedEffort(sessionId: string): void {
      if (!sessionId) return
      lastSyncedEffortBySession.delete(sessionId)
    },
    stagePromptEffort(sessionId: string, effort?: string): void {
      if (!sessionId) return
      const normalized = effort?.trim().toLowerCase() ?? ""
      if (normalized && normalized !== "auto") {
        pendingEffortBySession.set(sessionId, normalized)
      } else {
        pendingEffortBySession.delete(sessionId)
      }
    },
    async setModel(
      sessionId: string,
      model: string
    ): Promise<{ ok: boolean; error?: string; code?: string }> {
      const bridge = getBridge()
      if (bridge?.harness?.setModel && (await isHarnessLive())) {
        const res = await bridge.harness.setModel(sessionId, model)
        if (res.ok !== false) {
          lastSyncedModelBySession.set(sessionId, model)
          lastSyncedEffortBySession.delete(sessionId)
        }
        return res
      }
      return IS_TEST_ENV ? { ok: true } : { ok: false, code: "disconnected", error: "Rayu daemon is not connected." }
    },
    async setReasoningEffort(
      sessionId: string,
      effort: string
    ): Promise<{ ok: boolean; error?: string; code?: string }> {
      const bridge = getBridge()
      if (bridge?.harness?.setReasoningEffort && (await isHarnessLive())) {
        const res = await bridge.harness.setReasoningEffort(sessionId, effort)
        if (res.ok !== false) {
          const normalized = effort.trim().toLowerCase()
          if (normalized && normalized !== "auto") {
            lastSyncedEffortBySession.set(sessionId, normalized)
          }
        }
        return res
      }
      return IS_TEST_ENV ? { ok: true } : { ok: false, code: "disconnected", error: "Rayu daemon is not connected." }
    },
    async compact(sessionId: string): Promise<CompactAnswer> {
      const bridge = getBridge()
      if (bridge?.harness?.compact && (await isHarnessLive())) {
        return bridge.harness.compact(sessionId)
      }
      return { ok: false, code: "disconnected", error: "Rayu daemon is not connected." }
    },
    async runSessionSlashRequest(
      sessionId: string,
      request: SessionSlashRequest
    ): Promise<SessionSummary | undefined> {
      const bridge = getBridge()
      if (!bridge?.harness?.runSessionSlashRequest || !(await isHarnessLive())) {
        throw new Error("Rayu daemon is not connected.")
      }
      const session = await bridge.harness.runSessionSlashRequest(sessionId, request)
      if (request.req === "rewind") {
        await ensureRuntimeSessionsHydrated()
        runtimeTurns = runtimeTurns.filter((turn) => turn.sessionId !== sessionId)
        persistRuntimeSessions()
      }
      return session ? mapSessionInfoToSummary(session) : undefined
    },
    async runtimeCommand(
      sessionId: string,
      command: string,
      args: string[] = []
    ): Promise<{ command: string; data: unknown; message: string }> {
      const bridge = getBridge()
      if (bridge?.harness?.runtimeCommand && (await isHarnessLive())) {
        return bridge.harness.runtimeCommand(sessionId, command, args)
      }
      throw new Error("Rayu daemon is not connected.")
    },
    async globalRuntimeCommand(
      command: string,
      args: string[] = []
    ): Promise<{ command: string; data: unknown; message: string }> {
      const bridge = getBridge()
      if (bridge?.harness?.globalRuntimeCommand && (await isHarnessLive())) {
        return bridge.harness.globalRuntimeCommand(command, args)
      }
      if (IS_TEST_ENV) {
        return { command, data: null, message: `Ran /${command}` }
      }
      throw new Error("Rayu daemon is not connected.")
    },
    async respondToQuestion(
      sessionId: string,
      requestId: string,
      response: Record<string, unknown>
    ): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.harness?.respondToQuestion && (await isHarnessLive())) {
        return bridge.harness.respondToQuestion(sessionId, requestId, response)
      }
      if (IS_TEST_ENV) {
        return { ok: true }
      }
      throw new Error("Rayu daemon is not connected.")
    },
    async getCapabilities(
      sessionId?: string
    ): Promise<CapabilitiesPayload | null> {
      const bridge = getBridge()
      if (bridge?.harness?.getCapabilities && (await isHarnessLive())) {
        return bridge.harness.getCapabilities(sessionId)
      }
      return null
    },
    async getConfig(sections?: string[]): Promise<ConfigStatePayload | null> {
      const bridge = getBridge()
      if (bridge?.harness?.getConfig && (await isHarnessLive())) {
        return bridge.harness.getConfig(sections)
      }
      return null
    },
    async patchConfig(patch: Record<string, unknown>): Promise<{
      ok: boolean
      state?: ConfigStatePayload
      error?: string
      code?: string
    }> {
      const bridge = getBridge()
      if (bridge?.harness?.patchConfig && (await isHarnessLive())) {
        return bridge.harness.patchConfig(patch)
      }
      return {
        ok: false,
        code: "unsupported",
        error: "Connected daemon does not support config_v1.",
      }
    },
    async setPermissionMode(
      sessionId: string,
      mode: PermissionModeId
    ): Promise<{ ok: boolean; error?: string; code?: string }> {
      const bridge = getBridge()
      if (bridge?.harness?.setPermissionMode) {
        try {
          return await bridge.harness.setPermissionMode(sessionId, mode)
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }
      return { ok: true }
    },
  },

  daemon: {
    async getStatus(): Promise<DaemonStatus & { mode?: "live" | "demo" }> {
      const bridge = getBridge()
      if (bridge?.daemon?.getStatus) {
        try {
          const status = await bridge.daemon.getStatus()
          lastKnownDaemonLive = Boolean(
            status.connected && status.mode !== "demo"
          )
          return status
        } catch {
          lastKnownDaemonLive = false
        }
      }
      if (IS_DEV_SERVER) {
        try {
          const status = await devAuthFetch<
            DaemonStatus & { mode?: "live" | "demo" }
          >("daemon/status")
          lastKnownDaemonLive = Boolean(status.connected)
          return { ...status, mode: status.connected ? "live" : "demo" }
        } catch {
          lastKnownDaemonLive = false
          return {
            connected: false,
            reconnecting: false,
            socketPath: "~/.rayu/rayu.sock",
            version: "",
            latencyMs: 0,
            mode: "demo",
          }
        }
      }
      return { ...mockDaemonStatus, mode: "demo" }
    },
    async launch(): Promise<DaemonStatus & { mode?: "live" | "demo" }> {
      const bridge = getBridge()
      if (bridge?.daemon?.launch) {
        const status = await bridge.daemon.launch()
        lastKnownDaemonLive = Boolean(
          status.connected && status.mode !== "demo"
        )
        return status
      }
      if (IS_DEV_SERVER) {
        try {
          const status = await devAuthFetch<
            DaemonStatus & { mode?: "live" | "demo" }
          >("daemon/launch", { method: "POST" })
          lastKnownDaemonLive = Boolean(status.connected)
          return { ...status, mode: status.connected ? "live" : "demo" }
        } catch {
          lastKnownDaemonLive = false
          return {
            connected: false,
            reconnecting: false,
            socketPath: "~/.rayu/rayu.sock",
            version: "",
            latencyMs: 0,
            mode: "demo",
          }
        }
      }
      return { ...mockDaemonStatus, mode: "demo" }
    },
    async updateEngine(opts?: {
      force?: boolean
    }): Promise<DesktopEngineUpdateResult> {
      const bridge = getBridge()
      if (bridge?.daemon?.updateEngine && !IS_TEST_ENV) {
        const res = await bridge.daemon.updateEngine({
          force: opts?.force ?? true,
        })
        if (res.status) {
          lastKnownDaemonLive = Boolean(
            res.status.connected && res.status.mode !== "demo"
          )
        }
        return res
      }
      const status = { ...mockDaemonStatus, mode: "demo" as const }
      return {
        checked: false,
        updated: false,
        restarted: false,
        deferred: false,
        currentVersion: status.version,
        message: "Rust engine auto-update requires the Desktop Electron runtime.",
        status,
      }
    },
    onStatusChange(
      cb: (status: DaemonStatus & { mode?: "live" | "demo" }) => void
    ): () => void {
      const bridge = getBridge()
      if (bridge?.daemon?.onStatusChange) {
        return bridge.daemon.onStatusChange((status) => {
          lastKnownDaemonLive = Boolean(
            status.connected && status.mode !== "demo"
          )
          if (!lastKnownDaemonLive) {
            invalidateSwarmStatusCache()
          }
          cb(status)
        })
      }
      return () => {}
    },
  },

  auth: {
    async getState(): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.getState) {
        const state = await bridge.auth.getState()
        setLastKnownAuthState(state)
        return state
      }
      if (IS_DEV_SERVER) {
        try {
          const state = await devAuthFetch<RayuAuthState>("auth/state")
          setLastKnownAuthState(state)
          return state
        } catch {
          // Fall through
        }
      }
      return { ...DEFAULT_SIGNED_OUT_AUTH_STATE }
    },
    async refresh(): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.refresh) {
        const state = await bridge.auth.refresh()
        setLastKnownAuthState(state, { fresh: state.modelsFresh === true })
        return state
      }
      if (IS_DEV_SERVER) {
        try {
          const state = await devAuthFetch<RayuAuthState>("auth/refresh", {
            method: "POST",
          })
          setLastKnownAuthState(state, { fresh: state.modelsFresh === true })
          return state
        } catch {
          // Fall through
        }
      }
      return { ...DEFAULT_SIGNED_OUT_AUTH_STATE }
    },
    async getModelAccessDetail(
      modelCode: string
    ): Promise<RayuModelAccessDetail> {
      const bridge = getBridge()
      if (bridge?.auth?.getModelAccessDetail) {
        return bridge.auth.getModelAccessDetail(modelCode)
      }
      throw new Error(
        "Model access terms lookup requires the RayuCode Desktop app (Electron)."
      )
    },
    async acceptModelPolicy(input: {
      modelCode: string
      acceptedPolicyVersion: number
      agreeToPolicy: boolean
    }): Promise<RayuModelAccessDetail> {
      const bridge = getBridge()
      if (bridge?.auth?.acceptModelPolicy) {
        return bridge.auth.acceptModelPolicy(input)
      }
      throw new Error(
        "In-app policy acceptance requires the RayuCode Desktop app (Electron)."
      )
    },
    async cancelModelAccessRequest(
      modelCode: string
    ): Promise<RayuModelAccessDetail> {
      const bridge = getBridge()
      if (bridge?.auth?.cancelModelAccessRequest) {
        return bridge.auth.cancelModelAccessRequest(modelCode)
      }
      throw new Error(
        "Cancelling a model access request requires the RayuCode Desktop app (Electron)."
      )
    },
    async setLimitMode(
      mode: "gated" | "full_credits"
    ): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.setLimitMode) {
        const state = await bridge.auth.setLimitMode(mode)
        setLastKnownAuthState(state)
        return state
      }
      throw new Error(
        "Changing credit pacing requires the RayuCode Desktop app (Electron)."
      )
    },
    async signInWithBrowser(): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.signInWithBrowser) {
        const state = await bridge.auth.signInWithBrowser()
        setLastKnownAuthState(state)
        return state
      }
      if (IS_DEV_SERVER) {
        const state = await devAuthFetch<RayuAuthState>(
          "auth/sign-in-browser",
          { method: "POST" }
        )
        setLastKnownAuthState(state)
        return state
      }
      throw new Error(
        "Rayu Cloud sign-in requires the RayuCode Desktop app (Electron)."
      )
    },
    async cancelSignIn(): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.cancelSignIn) {
        const state = await bridge.auth.cancelSignIn()
        setLastKnownAuthState(state)
        return state
      }
      if (IS_DEV_SERVER) {
        const state = await devAuthFetch<RayuAuthState>("auth/cancel-sign-in", {
          method: "POST",
        })
        setLastKnownAuthState(state)
        return state
      }
      return { ...DEFAULT_SIGNED_OUT_AUTH_STATE }
    },
    async signInWithApiKey(apiKey: string): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.signInWithApiKey) {
        const state = await bridge.auth.signInWithApiKey(apiKey)
        setLastKnownAuthState(state)
        return state
      }
      if (IS_DEV_SERVER) {
        const state = await devAuthFetch<RayuAuthState>("auth/sign-in-apikey", {
          method: "POST",
          body: { apiKey },
        })
        setLastKnownAuthState(state)
        return state
      }
      throw new Error(
        "Saving a Rayu API key requires the RayuCode Desktop app (Electron)."
      )
    },
    async completeCallback(callbackUrl: string): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.completeCallback) {
        const state = await bridge.auth.completeCallback(callbackUrl)
        setLastKnownAuthState(state)
        return state
      }
      if (IS_DEV_SERVER) {
        const state = await devAuthFetch<RayuAuthState>(
          "auth/complete-callback",
          {
            method: "POST",
            body: { callbackUrl },
          }
        )
        setLastKnownAuthState(state)
        return state
      }
      throw new Error(
        "Completing Rayu Cloud sign-in requires the RayuCode Desktop app (Electron)."
      )
    },
    async signOut(): Promise<RayuAuthState> {
      const bridge = getBridge()
      if (bridge?.auth?.signOut) {
        const state = await bridge.auth.signOut()
        setLastKnownAuthState(state)
        return state
      }
      if (IS_DEV_SERVER) {
        try {
          const state = await devAuthFetch<RayuAuthState>("auth/sign-out", {
            method: "POST",
          })
          setLastKnownAuthState(state)
          return state
        } catch {
          // Fall through
        }
      }
      const signedOut = { ...DEFAULT_SIGNED_OUT_AUTH_STATE }
      setLastKnownAuthState(signedOut)
      return signedOut
    },
    onAuthChange(cb: (state: RayuAuthState) => void): () => void {
      const bridge = getBridge()
      if (bridge?.auth?.onAuthChange) {
        return bridge.auth.onAuthChange((state) => {
          setLastKnownAuthState(state)
          cb(state)
        })
      }
      if (IS_DEV_SERVER && typeof EventSource !== "undefined") {
        const es = new EventSource("/__rayu_dev/auth/events")
        es.onmessage = (event) => {
          try {
            const state = JSON.parse(event.data) as RayuAuthState
            setLastKnownAuthState(state)
            cb(state)
          } catch {
            // ignore malformed event
          }
        }
        return () => {
          es.close()
        }
      }
      return () => {}
    },
  },

  cloud: {
    async streamChat(input: {
      sessionId: string
      model: string
      messages: CloudChatMessage[]
      reasoningEffort?: string
    }): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.cloud?.streamChat) {
        return bridge.cloud.streamChat(input)
      }
      if (IS_DEV_SERVER) {
        const res = await fetch("/__rayu_dev/cloud/stream-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        })
        if (!res.ok || !res.body) {
          throw new Error(`Rayu Cloud dev stream failed (HTTP ${res.status})`)
        }
        const reader = res.body.getReader()
        const decoder = new TextDecoder("utf-8")
        let buffer = ""
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split(/\r?\n\r?\n/)
          buffer = parts.pop() ?? ""
          for (const block of parts) {
            for (const line of block.split(/\r?\n/)) {
              const trimmed = line.trim()
              if (!trimmed.startsWith("data:")) continue
              try {
                const frame = JSON.parse(trimmed.slice(5).trim()) as Record<
                  string,
                  unknown
                >
                emitLocalHarnessFrame(frame)
              } catch {
                // ignore malformed frame
              }
            }
          }
        }
        return { ok: true }
      }
      throw new Error("Rayu Cloud streaming is only available in Desktop.")
    },
    async cancelStream(sessionId: string): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.cloud?.cancelStream) {
        return bridge.cloud.cancelStream(sessionId)
      }
      if (IS_DEV_SERVER) {
        await devAuthFetch("cloud/cancel-stream", {
          method: "POST",
          body: { sessionId },
        }).catch(() => {})
      }
      return { ok: true }
    },
  },

  native: {
    async openInExcel(
      filePath: string,
      sessionId?: string
    ): Promise<{ ok: boolean; error?: string }> {
      const bridge = getBridge()
      if (bridge?.native?.openInExcel) {
        return bridge.native.openInExcel(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return { ok: true }
    },
    async openInWord(
      filePath: string,
      sessionId?: string
    ): Promise<{ ok: boolean; error?: string }> {
      const bridge = getBridge()
      if (bridge?.native?.openInWord) {
        return bridge.native.openInWord(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return { ok: true }
    },
    async openInPowerPoint(input: {
      filePath?: string
      fileName?: string
      title: string
      slides: Array<{
        id: string
        kicker?: string
        title: string
        subtitle?: string
        body: string
        bullets?: string[]
        metrics?: Array<{ label: string; value: string; note?: string }>
        notes?: string
        layout?: "cover" | "scorecard" | "two-col" | "decisions" | "bullets"
      }>
      dirty?: boolean
      expectedMtimeMs?: number
    }): Promise<{
      ok: boolean
      filePath: string
      conflict?: boolean
      savedAsCopy?: boolean
    }> {
      const bridge = getBridge()
      if (bridge?.native?.openInPowerPoint) {
        return bridge.native.openInPowerPoint(input)
      }
      return {
        ok: true,
        filePath:
          input.filePath ||
          `~/.rayu/presentations/${(input.fileName ?? input.title)
            .toLowerCase()
            .replace(/[^a-z0-9-_]+/g, "-")}.html`,
      }
    },
    async openInVSCode(
      targetPath: string,
      line?: number,
      sessionId?: string
    ): Promise<{ ok: boolean; error?: string }> {
      const bridge = getBridge()
      if (bridge?.native?.openInVSCode) {
        return bridge.native.openInVSCode(
          targetPath,
          line,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return { ok: true }
    },
    async openExternal(url: string): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.native?.openExternal) {
        return bridge.native.openExternal(url)
      }
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(url, "_blank", "noopener,noreferrer")
      }
      return { ok: true }
    },
    async revealInFinder(targetPath: string): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.native?.revealInFinder) {
        return bridge.native.revealInFinder(targetPath)
      }
      return { ok: true }
    },
    async openPath(
      filePath: string,
      sessionId?: string
    ): Promise<{ ok: boolean; filePath?: string; error?: string }> {
      const bridge = getBridge()
      if (bridge?.native?.openPath) {
        return bridge.native.openPath(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return { ok: false, error: "Desktop native bridge unavailable" }
    },
    async setKeepAwake(
      enabled: boolean
    ): Promise<{ ok: boolean; enabled: boolean }> {
      const bridge = getBridge()
      if (bridge?.native?.setKeepAwake) {
        return bridge.native.setKeepAwake(enabled)
      }
      return { ok: true, enabled }
    },
  },

  templates: {
    async list(): Promise<PersistedComposerTemplate[]> {
      const bridge = getBridge()
      if (bridge?.storage?.getTemplates && !IS_TEST_ENV) {
        try {
          return await bridge.storage.getTemplates()
        } catch {
          // Fall back to localStorage below
        }
      }
      if (typeof window !== "undefined") {
        try {
          const raw = window.localStorage.getItem("rayu.customTemplates.v1")
          if (raw) {
            const parsed = JSON.parse(raw) as PersistedComposerTemplate[]
            if (Array.isArray(parsed)) return parsed
          }
        } catch {
          // ignore
        }
      }
      return []
    },
    async save(input: {
      id?: string
      kind: "spreadsheet" | "presentation" | "document"
      name: string
      description: string
      promptSpec: string
      accent?: "emerald" | "navy" | "amber" | "forest" | "obsidian"
    }): Promise<PersistedComposerTemplate[]> {
      const bridge = getBridge()
      if (bridge?.storage?.saveTemplate && !IS_TEST_ENV) {
        return bridge.storage.saveTemplate(input)
      }
      const existing = await ipcClient.templates.list()
      const id =
        input.id?.trim() ||
        `tpl_${input.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")}_${Date.now().toString(36)}`
      const entry: PersistedComposerTemplate = {
        id,
        kind: input.kind,
        name: input.name.trim(),
        description: input.description.trim() || "Custom reusable template",
        promptSpec: input.promptSpec.trim(),
        accent:
          input.accent ??
          (input.kind === "spreadsheet"
            ? "emerald"
            : input.kind === "presentation"
              ? "navy"
              : "obsidian"),
        createdAt: Date.now(),
      }
      const next = [entry, ...existing.filter((item) => item.id !== id)].slice(
        0,
        50
      )
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(
            "rayu.customTemplates.v1",
            JSON.stringify(next)
          )
        } catch {
          // ignore
        }
      }
      return next
    },
    async remove(id: string): Promise<PersistedComposerTemplate[]> {
      const bridge = getBridge()
      if (bridge?.storage?.deleteTemplate && !IS_TEST_ENV) {
        return bridge.storage.deleteTemplate(id)
      }
      const existing = await ipcClient.templates.list()
      const next = existing.filter((item) => item.id !== id)
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(
            "rayu.customTemplates.v1",
            JSON.stringify(next)
          )
        } catch {
          // ignore
        }
      }
      return next
    },
  },

  sidebar: {
    async getState(): Promise<SidebarState> {
      const fallback: SidebarState = {
        projects: [],
        sections: [],
        pinnedChatIds: [],
        archivedChatIds: [],
        organizeBy: "project",
        sortBy: "updated",
        showProjectChatsInRecents: true,
        manualProjectOrder: [],
      }
      const bridge = getBridge()
      if (bridge?.storage?.getSidebarState && !IS_TEST_ENV) {
        try {
          const loaded = await bridge.storage.getSidebarState()
          if (loaded && typeof loaded === "object") {
            return { ...fallback, ...loaded }
          }
        } catch {
          // Fall back to localStorage below
        }
      }
      if (typeof window !== "undefined" && !IS_TEST_ENV) {
        try {
          const raw = window.localStorage.getItem("rayu.sidebarState.v1")
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<SidebarState>
            if (parsed && typeof parsed === "object") {
              return { ...fallback, ...parsed }
            }
          }
        } catch {
          // ignore
        }
      }
      return fallback
    },
    async saveState(state: SidebarState): Promise<SidebarState> {
      const bridge = getBridge()
      if (bridge?.storage?.saveSidebarState && !IS_TEST_ENV) {
        try {
          return await bridge.storage.saveSidebarState(state)
        } catch {
          // Fall back to localStorage below
        }
      }
      if (typeof window !== "undefined" && !IS_TEST_ENV) {
        try {
          window.localStorage.setItem(
            "rayu.sidebarState.v1",
            JSON.stringify(state)
          )
        } catch {
          // ignore
        }
      }
      return state
    },
    onStateChange(cb: (state: SidebarState) => void): () => void {
      const bridge = getBridge()
      if (bridge?.storage?.onSidebarStateChange && !IS_TEST_ENV) {
        return bridge.storage.onSidebarStateChange(cb)
      }
      return () => {}
    },
  },

  terminal: {
    hasLivePty(): boolean {
      const bridge = getBridge()
      return Boolean(
        !IS_TEST_ENV &&
          bridge?.terminal?.ptyCreate &&
          bridge?.terminal?.ptyWrite &&
          bridge?.terminal?.onPtyData
      )
    },
    async ptyCreate(input: {
      sessionId: string
      cwd?: string
      cols?: number
      rows?: number
    }): Promise<{ ok: boolean; cwd: string; shell: string }> {
      const bridge = getBridge()
      if (bridge?.terminal?.ptyCreate) {
        return bridge.terminal.ptyCreate(input)
      }
      return { ok: false, cwd: input.cwd ?? "", shell: "" }
    },
    async ptyWrite(sessionId: string, data: string): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.terminal?.ptyWrite) {
        return bridge.terminal.ptyWrite(sessionId, data)
      }
      return { ok: false }
    },
    async ptyResize(
      sessionId: string,
      cols: number,
      rows: number
    ): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.terminal?.ptyResize) {
        return bridge.terminal.ptyResize(sessionId, cols, rows)
      }
      return { ok: false }
    },
    async ptyKill(sessionId: string): Promise<{ ok: boolean }> {
      const bridge = getBridge()
      if (bridge?.terminal?.ptyKill) {
        return bridge.terminal.ptyKill(sessionId)
      }
      return { ok: false }
    },
    onPtyData(
      cb: (payload: { sessionId: string; data: string }) => void
    ): () => void {
      const bridge = getBridge()
      if (bridge?.terminal?.onPtyData) {
        return bridge.terminal.onPtyData(cb)
      }
      return () => {}
    },
    onPtyExit(
      cb: (payload: { sessionId: string; exitCode: number }) => void
    ): () => void {
      const bridge = getBridge()
      if (bridge?.terminal?.onPtyExit) {
        return bridge.terminal.onPtyExit(cb)
      }
      return () => {}
    },
  },

  office: {
    async pickExcelFile(): Promise<OfficeExcelWorkbookData | null> {
      const bridge = getBridge()
      if (bridge?.office?.pickExcelFile) {
        return bridge.office.pickExcelFile()
      }
      return null
    },
    async readExcel(
      filePath: string,
      sessionId?: string
    ): Promise<OfficeExcelWorkbookData | null> {
      const bridge = getBridge()
      if (bridge?.office?.readExcel) {
        return bridge.office.readExcel(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return null
    },
    async writeExcel(input: {
      filePath: string
      sheets: OfficeExcelSheetPayload[]
      expectedMtimeMs?: number
    }): Promise<{
      ok: boolean
      filePath: string
      sheetCount: number
      rowCount: number
      conflict?: boolean
      workbook?: OfficeExcelWorkbookPayload
    }> {
      const bridge = getBridge()
      if (bridge?.office?.writeExcel) {
        return bridge.office.writeExcel(input)
      }
      return {
        ok: true,
        filePath: input.filePath,
        sheetCount: input.sheets.length,
        rowCount: input.sheets.reduce((sum, s) => sum + s.rows.length, 0),
      }
    },
    async pickPowerPointFile(): Promise<OfficePowerPointDeckPayload | null> {
      const bridge = getBridge()
      if (bridge?.office?.pickPowerPointFile) {
        return bridge.office.pickPowerPointFile()
      }
      return null
    },
    async readPowerPoint(
      filePath: string,
      sessionId?: string
    ): Promise<OfficePowerPointDeckPayload | null> {
      const bridge = getBridge()
      if (bridge?.office?.readPowerPoint) {
        return bridge.office.readPowerPoint(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return null
    },
    async createPowerPoint(input: {
      filePath?: string
      fileName?: string
      title: string
      slides: Array<{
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
      }>
      expectedMtimeMs?: number
    }): Promise<{
      ok: boolean
      filePath: string
      slideCount: number
      conflict?: boolean
      patched?: boolean
      savedAsCopy?: boolean
      reason?: string
    }> {
      const bridge = getBridge()
      if (bridge?.office?.createPowerPoint) {
        return bridge.office.createPowerPoint(input)
      }
      return {
        ok: true,
        filePath: input.filePath ?? "~/.rayu/presentations/deck.pptx",
        slideCount: input.slides.length,
      }
    },
    async pickWordFile(): Promise<OfficeWordDocumentPayload | null> {
      const bridge = getBridge()
      if (bridge?.office?.pickWordFile) {
        return bridge.office.pickWordFile()
      }
      return null
    },
    async readWord(
      filePath: string,
      sessionId?: string
    ): Promise<OfficeWordDocumentPayload | null> {
      const bridge = getBridge()
      if (bridge?.office?.readWord) {
        return bridge.office.readWord(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return null
    },
    async writeWord(input: {
      filePath?: string
      fileName?: string
      title: string
      subtitle?: string
      author?: string
      blocks: OfficeWordBlockInput[]
      expectedMtimeMs?: number
    }): Promise<{
      ok: boolean
      filePath: string
      blockCount: number
      wordCount: number
      document?: OfficeWordDocumentPayload
      conflict?: boolean
      patched?: boolean
    }> {
      const bridge = getBridge()
      if (bridge?.office?.writeWord) {
        return bridge.office.writeWord(input)
      }
      const fallbackPath =
        input.filePath ??
        `~/.rayu/documents/${(input.fileName ?? input.title)
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, "-") || "document"}.docx`
      return {
        ok: true,
        filePath: fallbackPath,
        blockCount: input.blocks.length,
        wordCount: input.blocks.reduce(
          (sum, b) => sum + (b.text?.split(/\s+/).filter(Boolean).length ?? 0),
          0
        ),
      }
    },
    async pickMarkdownFile(): Promise<OfficeMarkdownPayload | null> {
      const bridge = getBridge()
      if (bridge?.office?.pickMarkdownFile) {
        return bridge.office.pickMarkdownFile()
      }
      return null
    },
    async readMarkdown(
      filePath: string,
      sessionId?: string
    ): Promise<OfficeMarkdownPayload | null> {
      const bridge = getBridge()
      if (bridge?.office?.readMarkdown) {
        return bridge.office.readMarkdown(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return null
    },
  },

  media: {
    async inspect(
      filePath: string,
      sessionId?: string
    ): Promise<MediaAssetDescriptor | null> {
      const bridge = getBridge()
      if (bridge?.media?.inspect) {
        return bridge.media.inspect(
          filePath,
          sessionId || useAppStore.getState().activeSessionId || undefined
        )
      }
      return null
    },
    async pick(
      category?: MediaAssetCategory | "any"
    ): Promise<MediaAssetDescriptor | null> {
      const bridge = getBridge()
      if (bridge?.media?.pick) {
        return bridge.media.pick(category)
      }
      return null
    },
  },

  desktop: {
    onArtifact(listener: (artifact: DesktopArtifactEvent) => void): () => void {
      const bridge = getBridge()
      if (bridge?.desktop?.onArtifact) {
        return bridge.desktop.onArtifact(listener)
      }
      return () => {}
    },
    getZoomFactor(): number {
      return getBridge()?.desktop?.getZoomFactor?.() || 1
    },
    onConfirmQuit(listener: (prompt: DesktopQuitPrompt) => void): () => void {
      return getBridge()?.desktop?.onConfirmQuit?.(listener) ?? (() => {})
    },
    async replyQuit(
      id: number,
      action: "shown" | "stay" | "quit"
    ): Promise<void> {
      await getBridge()?.desktop?.replyQuit?.(id, action)
    },
    async setTitleRowZoom(zoom: number): Promise<void> {
      await getBridge()?.desktop?.setTitleRowZoom?.(zoom)
    },
    onFullScreenChange(
      listener: (payload: { fullScreen: boolean }) => void
    ): () => void {
      const bridge = getBridge()
      if (bridge?.desktop?.onFullScreenChange) {
        return bridge.desktop.onFullScreenChange(listener)
      }
      return () => {}
    },
    onOpenSession(listener: (payload: { sessionId?: string }) => void): () => void {
      const bridge = getBridge()
      if (bridge?.desktop?.onOpenSession) {
        return bridge.desktop.onOpenSession(listener)
      }
      return () => {}
    },
  },

  browser: {
    async navigate(url: string) {
      const bridge = getBridge()
      if (bridge?.browser?.navigate) {
        return bridge.browser.navigate(url)
      }
      return { ok: false, url, title: "", error: "Electron browser bridge unavailable" }
    },
    async snapshot() {
      const bridge = getBridge()
      if (bridge?.browser?.snapshot) {
        return bridge.browser.snapshot()
      }
      return {
        ok: false,
        url: "",
        title: "",
        refCount: 0,
        tree: "",
        error: "Electron browser bridge unavailable",
      }
    },
    async click(ref: string) {
      const bridge = getBridge()
      if (bridge?.browser?.click) {
        return bridge.browser.click(ref)
      }
      return { ok: false, message: "Electron browser bridge unavailable" }
    },
    async type(ref: string, text: string, submit?: boolean) {
      const bridge = getBridge()
      if (bridge?.browser?.type) {
        return bridge.browser.type(ref, text, submit)
      }
      return { ok: false, message: "Electron browser bridge unavailable" }
    },
    async screenshot() {
      const bridge = getBridge()
      if (bridge?.browser?.screenshot) {
        return bridge.browser.screenshot()
      }
      return {
        ok: false,
        url: "",
        title: "",
        dataUrl: "",
        error: "Electron browser bridge unavailable",
      }
    },
    onEnsureOpen(listener: (payload: { url?: string }) => void): () => void {
      const bridge = getBridge()
      if (bridge?.browser?.onEnsureOpen) {
        return bridge.browser.onEnsureOpen(listener)
      }
      return () => {}
    },
  },

  app: {
    async getVersionInfo(): Promise<AppVersionInfo> {
      const bridge = getBridge()
      if (bridge?.app?.getVersionInfo && !IS_TEST_ENV) {
        try {
          const info = await bridge.app.getVersionInfo()
          cachedAppVersionInfo = info
          return info
        } catch {
          // Fall back to runtime defaults when IPC is unavailable
        }
      }
      if (cachedAppVersionInfo) return cachedAppVersionInfo
      return {
        appVersion: "dev",
        pinnedEngineVersion: "latest",
        engineChannel: "latest",
        electronVersion: "",
        nodeVersion: "",
        platform: detectRendererPlatform(),
        arch: "unknown",
        isPackaged: false,
      }
    },
  },

  updater: {
    async getState(): Promise<DesktopUpdateState> {
      const bridge = getBridge()
      if (bridge?.updater?.getState && !IS_TEST_ENV) {
        return bridge.updater.getState()
      }
      return {
        status: "idle",
        currentVersion: getFallbackAppVersion(),
        channel: "preview",
        autoUpdateEnabled: true,
        installMode: "dev",
        canSelfInstall: false,
      }
    },
    async checkNow(opts?: {
      channel?: DesktopUpdateChannel
      force?: boolean
    }): Promise<DesktopUpdateState> {
      const bridge = getBridge()
      if (bridge?.updater?.checkNow && !IS_TEST_ENV) {
        return bridge.updater.checkNow(opts)
      }
      return {
        status: "up-to-date",
        currentVersion: getFallbackAppVersion(),
        channel: opts?.channel ?? "preview",
        autoUpdateEnabled: true,
        installMode: "dev",
        canSelfInstall: false,
        lastCheckedAt: Date.now(),
      }
    },
    async downloadUpdate(): Promise<DesktopUpdateState> {
      const bridge = getBridge()
      if (bridge?.updater?.downloadUpdate && !IS_TEST_ENV) {
        return bridge.updater.downloadUpdate()
      }
      return {
        status: "idle",
        currentVersion: getFallbackAppVersion(),
        channel: "preview",
        autoUpdateEnabled: true,
        installMode: "dev",
        canSelfInstall: false,
      }
    },
    async installUpdate(opts?: {
      relaunch?: boolean
    }): Promise<DesktopUpdateState> {
      const bridge = getBridge()
      if (bridge?.updater?.installUpdate && !IS_TEST_ENV) {
        return bridge.updater.installUpdate(opts)
      }
      return {
        status: "idle",
        currentVersion: getFallbackAppVersion(),
        channel: "preview",
        autoUpdateEnabled: true,
        installMode: "dev",
        canSelfInstall: false,
      }
    },
    async dismissUpdate(version?: string): Promise<DesktopUpdateState> {
      const bridge = getBridge()
      if (bridge?.updater?.dismissUpdate && !IS_TEST_ENV) {
        return bridge.updater.dismissUpdate(version)
      }
      return {
        status: "idle",
        currentVersion: getFallbackAppVersion(),
        channel: "preview",
        autoUpdateEnabled: true,
        installMode: "dev",
        canSelfInstall: false,
        dismissedVersion: version,
      }
    },
    async setPreferences(patch: {
      autoUpdateEnabled?: boolean
      updateChannel?: DesktopUpdateChannel
    }): Promise<DesktopUpdateState> {
      const bridge = getBridge()
      if (bridge?.updater?.setPreferences && !IS_TEST_ENV) {
        return bridge.updater.setPreferences(patch)
      }
      return {
        status: "idle",
        currentVersion: getFallbackAppVersion(),
        channel: patch.updateChannel ?? "preview",
        autoUpdateEnabled: patch.autoUpdateEnabled ?? true,
        installMode: "dev",
        canSelfInstall: false,
      }
    },
    onStateChange(listener: (state: DesktopUpdateState) => void): () => void {
      const bridge = getBridge()
      if (bridge?.updater?.onStateChange && !IS_TEST_ENV) {
        return bridge.updater.onStateChange(listener)
      }
      return () => {}
    },
  },

  fileChanges: {
    async get(sessionId: string): Promise<FileChangesSnapshot> {
      if (!sessionId) {
        return createEmptyFileChangesSnapshot("")
      }
      const bridge = getBridge()
      if (
        bridge?.fileChanges?.get &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        try {
          return await bridge.fileChanges.get(sessionId)
        } catch {
          return createEmptyFileChangesSnapshot(sessionId)
        }
      }
      const existing = mockFileChangesBySession[sessionId]
      if (existing) {
        return structuredClone(existing)
      }
      return createEmptyFileChangesSnapshot(sessionId)
    },

    async diff(
      sessionId: string,
      filePath: string
    ): Promise<FileChangeDiffPayload | null> {
      if (!sessionId || !filePath) return null
      const bridge = getBridge()
      if (
        bridge?.fileChanges?.diff &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        try {
          return await bridge.fileChanges.diff(sessionId, filePath)
        } catch {
          return null
        }
      }
      const snap = mockFileChangesBySession[sessionId]
      const entry = snap?.files.find(
        (f) => f.path === filePath || f.display_path === filePath
      )
      if (!entry) return null
      const originalLines: string[] = []
      const modifiedLines: string[] = []
      const diffParts: string[] = [
        `--- a/${entry.old_path ?? entry.display_path}`,
        `+++ b/${entry.display_path}`,
      ]
      const entryHunks = entry.preview_hunks ?? []
      for (const hunk of entryHunks) {
        diffParts.push(hunk.header)
        for (const line of hunk.lines) {
          diffParts.push(line)
          if (line.startsWith("-")) {
            originalLines.push(line.slice(1))
          } else if (line.startsWith("+")) {
            modifiedLines.push(line.slice(1))
          } else {
            const body = line.startsWith(" ") ? line.slice(1) : line
            originalLines.push(body)
            modifiedLines.push(body)
          }
        }
      }
      return {
        path: entry.path,
        display_path: entry.display_path,
        ...(entry.old_path ? { old_path: entry.old_path } : {}),
        kind: entry.kind,
        status: entry.status,
        additions: entry.additions,
        deletions: entry.deletions,
        is_binary: entry.is_binary,
        original_content: originalLines.join("\n"),
        modified_content: modifiedLines.join("\n"),
        unified_diff: diffParts.join("\n"),
        hunks: structuredClone(entryHunks),
      }
    },

    async action(
      sessionId: string,
      action: FileChangeActionKind,
      opts?: { path?: string; force?: boolean }
    ): Promise<FileChangeActionResponse> {
      const bridge = getBridge()
      if (
        bridge?.fileChanges?.action &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        return bridge.fileChanges.action(sessionId, action, opts)
      }
      const existing =
        mockFileChangesBySession[sessionId] ??
        createEmptyFileChangesSnapshot(sessionId)
      const targetPath = opts?.path
      const nextFiles = existing.files.map((entry) => {
        const matches =
          !targetPath ||
          entry.path === targetPath ||
          entry.display_path === targetPath
        if (!matches) return entry
        if (action === "keep" || action === "keep_all") {
          if (entry.status !== "pending") return entry
          return { ...entry, status: "kept" as const, can_redo: false }
        }
        if (action === "undo" || action === "undo_all") {
          if (entry.status !== "pending" || !entry.undoable) return entry
          return { ...entry, status: "undone" as const, can_redo: true }
        }
        if (action === "redo" || action === "redo_all") {
          if (entry.status !== "undone" || !entry.can_redo) return entry
          return { ...entry, status: "pending" as const, can_redo: false }
        }
        return entry
      })
      const updated = recalcFileChangesSnapshot({
        ...existing,
        files: nextFiles,
      })
      mockFileChangesBySession[sessionId] = updated
      const messageMap: Record<FileChangeActionKind, string> = {
        keep: targetPath ? `Kept ${targetPath}` : "Kept file",
        undo: targetPath ? `Undid ${targetPath}` : "Undid file",
        redo: targetPath ? `Redid ${targetPath}` : "Redid file",
        keep_all: "Kept all changed files",
        undo_all: "Undid all changed files",
        redo_all: "Redid all undone files",
      }
      return {
        ok: true,
        message: messageMap[action],
        conflicts: [],
        snapshot: structuredClone(updated),
      }
    },
  },

  todos: {
    async get(sessionId: string): Promise<SessionTodoItem[] | null> {
      if (!sessionId) return null
      const bridge = getBridge()
      if (
        bridge?.todos?.get &&
        !sessionId.startsWith("ses_") &&
        !IS_TEST_ENV
      ) {
        try {
          const result = await bridge.todos.get(sessionId)
          return normalizeTodoItems(result)
        } catch {
          return null
        }
      }
      return null
    },
  },

  agents: {
    async getState(sessionId?: string): Promise<AgentsState> {
      const bridge = getBridge()
      if (bridge?.agents?.getState && !IS_TEST_ENV) {
        return bridge.agents.getState(sessionId)
      }
      if (IS_DEV_SERVER) {
        const query = sessionId
          ? `agents/state?sessionId=${encodeURIComponent(sessionId)}`
          : "agents/state"
        return devAuthFetch<AgentsState>(query)
      }
      return fallbackAgentsState(sessionId)
    },
    async setRoleModel(input: {
      role: AgentRoleId
      model: string
      scope: "global" | "session"
      sessionId?: string
    }): Promise<AgentsState> {
      const bridge = getBridge()
      if (bridge?.agents?.setRoleModel && !IS_TEST_ENV) {
        return bridge.agents.setRoleModel(input)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<AgentsState>("agents/set-role-model", {
          method: "POST",
          body: input,
        })
      }
      if (input.role === "swarm") return ipcClient.agents.setSubagentModel(input)
      const target = IS_TEST_ENV ? mockAgents : runtimeAgents
      const nextVal = input.model === "default" ? null : input.model
      const updated: AgentsState = structuredClone(target)
      if (input.scope === "global") {
        updated.defaults[input.role] = nextVal
      } else {
        updated.overrides[input.role] = nextVal
      }
      const rawEff =
        updated.overrides[input.role] ?? updated.defaults[input.role]
      const matchedProfile = rawEff
        ? updated.profiles.find(
            (p) => p.name.toLowerCase() === rawEff.toLowerCase()
          )
        : undefined
      updated.effective[input.role] = matchedProfile?.model ?? rawEff ?? null
      if (IS_TEST_ENV) mockAgents = updated
      else runtimeAgents = updated
      return structuredClone(updated)
    },
    async setSubagentModel(input: {
      model: string
      scope?: "global" | "session"
      sessionId?: string
    }): Promise<AgentsState> {
      const bridge = getBridge()
      if (bridge?.agents?.setSubagentModel && !IS_TEST_ENV) {
        return bridge.agents.setSubagentModel(input)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<AgentsState>("agents/set-subagent-model", {
          method: "POST",
          body: input,
        })
      }
      const target = IS_TEST_ENV ? mockAgents : runtimeAgents
      const nextVal = input.model === "default" ? null : input.model
      if (input.scope === "global") {
        target.defaults.swarm = nextVal
      } else {
        const id = input.sessionId?.trim()
        if (!id) throw new Error("Select a chat before changing the subagent model.")
        if (nextVal === null) fallbackSubagentRules.delete(id)
        else fallbackSubagentRules.set(id, nextVal)
      }
      return fallbackAgentsState(input.sessionId)
    },
    async setSubagentEffort(input: {
      effort: string
      scope?: "global" | "session"
      sessionId?: string
    }): Promise<AgentsState> {
      const bridge = getBridge()
      if (bridge?.agents?.setSubagentEffort && !IS_TEST_ENV) {
        return bridge.agents.setSubagentEffort(input)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<AgentsState>("agents/set-subagent-effort", {
          method: "POST",
          body: input,
        })
      }
      const effort = input.effort.trim()
      if (!effort) throw new Error("Select a subagent thinking effort.")
      const nextVal = effort === "default" ? null : effort
      if (input.scope === "global") {
        fallbackGlobalSubagentEffort = nextVal
      } else {
        const id = input.sessionId?.trim()
        if (!id) throw new Error("Select a chat before changing subagent effort.")
        if (nextVal === null) fallbackSubagentEfforts.delete(id)
        else fallbackSubagentEfforts.set(id, nextVal)
      }
      return fallbackAgentsState(input.sessionId)
    },
    async upsertProfile(input: {
      name: string
      model: string
      effort?: string | null
      description?: string
      scope: "global" | "session"
      sessionId?: string
    }): Promise<AgentsState> {
      const bridge = getBridge()
      if (bridge?.agents?.upsertProfile && !IS_TEST_ENV) {
        return bridge.agents.upsertProfile(input)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<AgentsState>("agents/upsert-profile", {
          method: "POST",
          body: input,
        })
      }
      const target = IS_TEST_ENV ? mockAgents : runtimeAgents
      const updated: AgentsState = structuredClone(target)
      const normalized: AgentProfileItem = {
        name: input.name.trim().toLowerCase(),
        model: input.model.trim(),
        effort: input.effort?.trim() || null,
        description: input.description?.trim() || "",
        scope: input.scope,
      }
      const listKey =
        input.scope === "global" ? "globalProfiles" : "sessionProfiles"
      const list = updated[listKey].filter((p) => p.name !== normalized.name)
      list.push(normalized)
      updated[listKey] = list
      updated.profiles = [
        ...updated.globalProfiles.filter(
          (gp) => !updated.sessionProfiles.some((sp) => sp.name === gp.name)
        ),
        ...updated.sessionProfiles,
      ]
      if (IS_TEST_ENV) mockAgents = updated
      else runtimeAgents = updated
      return structuredClone(updated)
    },
    async deleteProfile(input: {
      name: string
      scope: "global" | "session"
      sessionId?: string
    }): Promise<AgentsState> {
      const bridge = getBridge()
      if (bridge?.agents?.deleteProfile && !IS_TEST_ENV) {
        return bridge.agents.deleteProfile(input)
      }
      if (IS_DEV_SERVER) {
        return devAuthFetch<AgentsState>("agents/delete-profile", {
          method: "POST",
          body: input,
        })
      }
      const target = IS_TEST_ENV ? mockAgents : runtimeAgents
      const updated: AgentsState = structuredClone(target)
      const cleanName = input.name.trim().toLowerCase()
      const listKey =
        input.scope === "global" ? "globalProfiles" : "sessionProfiles"
      updated[listKey] = updated[listKey].filter((p) => p.name !== cleanName)
      updated.profiles = [
        ...updated.globalProfiles.filter(
          (gp) => !updated.sessionProfiles.some((sp) => sp.name === gp.name)
        ),
        ...updated.sessionProfiles,
      ]
      if (IS_TEST_ENV) mockAgents = updated
      else runtimeAgents = updated
      return structuredClone(updated)
    },
  },

  notifications: {
    async getState(): Promise<DesktopPopMessagesSnapshot> {
      const bridge = getBridge()
      if (bridge?.notifications?.getState && !IS_TEST_ENV) {
        return bridge.notifications.getState()
      }
      return {
        active: [],
        unseen: [],
        seenIds: [],
        fetchedAt: 0,
      }
    },
    async refresh(): Promise<DesktopPopMessagesSnapshot> {
      const bridge = getBridge()
      if (bridge?.notifications?.refresh && !IS_TEST_ENV) {
        return bridge.notifications.refresh()
      }
      return {
        active: [],
        unseen: [],
        seenIds: [],
        fetchedAt: Date.now(),
      }
    },
    async markSeen(ids: number[]): Promise<DesktopPopMessagesSnapshot> {
      const bridge = getBridge()
      if (bridge?.notifications?.markSeen && !IS_TEST_ENV) {
        return bridge.notifications.markSeen(ids)
      }
      return {
        active: [],
        unseen: [],
        seenIds: ids,
        fetchedAt: Date.now(),
      }
    },
    onChange(
      callback: (snapshot: DesktopPopMessagesSnapshot) => void
    ): () => void {
      const bridge = getBridge()
      if (bridge?.notifications?.onChange && !IS_TEST_ENV) {
        return bridge.notifications.onChange(callback)
      }
      return () => {}
    },
  },
}
