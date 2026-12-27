import {
  createOrReuseDraft,
  type ProvisionalDraftSession,
  type SessionTodoItem,
  type SwarmActivityModel,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client"
import { toOpenableLocalUrl } from "@rayu-dev/rayucode-message-ui/helpers"
import { endedAgents, type SwarmLiveModel } from "@rayu-dev/rayucode-message-ui/swarm"
import { create } from "zustand"

import { hasAgentEnded, isAgentPermission } from "../../electron/shared/agent-permissions.js"

import type {
  FileChangesSnapshot,
  OfficeExcelWorkbookData,
  OfficePowerPointImage,
  OfficePowerPointTable,
  OfficeWordDocumentPayload,
  PromptImageAttachment,
  RayuAuthState,
} from "./ipc-client"

export type ThemeMode = "dark" | "light"
export type ThemePreference = ThemeMode | "system"
export type AccentColor = "green" | "blue"
export type AppRoute =
  | "home"
  | "workspace"
  | "swarm"
  | "agents"
  | "automations"
  | "plugins"
  | "changes"
  | "telegram"
  | "settings"

export type RightPaneMode = "context" | "document"
export type RightTabId =
  | "overview"
  | "terminal"
  | "diff"
  | "browser"
  | "files"
  | "code"
  | "excel"
  | "word"
  | "markdown"
  | "slide"
  | "diagram"
  | "video"
  | "audio"
  | "image"
  | "pdf"
  | "data"
  | "notebook"
  | "swarm"

export type SwarmTabDisplayMode = "split" | "tab"

export interface SwarmTabState {
  open: boolean
  mode: SwarmTabDisplayMode
  swarmId?: string
  sessionId?: string
  focusAgentId?: string
  focusSeq?: number
  /** Counts the requests for the form that adds an agent. */
  addSeq?: number
  label?: string
  runKey?: string | null
}

export type DocPreviewKind =
  | "code"
  | "excel"
  | "word"
  | "markdown"
  | "browser"
  | "terminal"
  | "diff"
  | "files"
  | "slide"
  | "diagram"
  | "video"
  | "audio"
  | "image"
  | "pdf"
  | "data"
  | "notebook"

export interface ActiveDiagramState {
  title: string
  source: string
}
export type DaemonRuntimeMode = "live" | "demo"

export interface SlideItem {
  id: string
  kicker: string
  title: string
  subtitle: string
  body: string
  bullets?: string[]
  metrics?: Array<{ label: string; value: string; note: string }>
  tables?: OfficePowerPointTable[]
  images?: OfficePowerPointImage[]
  notes?: string
  layout?: "cover" | "scorecard" | "two-col" | "decisions" | "bullets"
}

export interface SlideDeckState {
  title: string
  templateName: string
  filePath?: string
  author?: string
  aspectRatio?: number
  activeSlideIndex: number
  slides: SlideItem[]
  /** "external" decks were made outside RayuCode (keep their theme on save). */
  generatedBy?: "rayucode" | "external"
  /** File modification time when read, used for save conflict detection. */
  mtimeMs?: number
}

export interface OpenDocTabItem {
  tab: RightTabId
  pill: string
  filePath?: string
}

export interface NavHistoryEntry {
  route: AppRoute
  sessionId: string | null
  sessionTitle: string | null
}

export interface PendingPermission {
  sessionId: string
  requestId: string
  toolName: string
  description: string
  askedAtMs?: number
}

export interface ModelAccessPromptState {
  modelCode: string
  modelLabel?: string
  accessStatus: string
  requestUrl?: string
  policyTitle?: string
  policyVersion?: number
  message?: string
  sessionId?: string
}

export interface PendingQuestionOption {
  label: string
  description: string
  preview?: string
}

export interface PendingQuestionItem {
  question: string
  header: string
  options: PendingQuestionOption[]
  multiSelect?: boolean
}

export interface PendingQuestion {
  sessionId: string
  requestId: string
  questions: PendingQuestionItem[]
}

export type MidTurnSendMode = "steer" | "queue"

export interface MidTurnMessageItem {
  id: string
  sessionId: string
  mode: MidTurnSendMode
  text: string
  createdAtMs: number
  images?: PromptImageAttachment[]
  modelId?: string
  modelLabel?: string
  effort?: string
  permissionMode?: string
}

export interface PendingStreamPrompt {
  sessionId: string
  prompt: string
  images?: PromptImageAttachment[]
  modelId?: string
  modelLabel: string
  effort?: string
  startedAtMs?: number
}

export interface SessionTokenUsageSnapshot {
  input: number
  output: number
  cacheRead: number
  cacheCreation: number
  effectiveBudget: number | null
}

export interface SessionModelInfoSnapshot {
  model?: string
  provider?: string
  reasoningEffort?: string
}

export interface AppStoreState {
  theme: ThemeMode
  themePreference: ThemePreference
  voiceInputEnabled: boolean
  accent: AccentColor
  activeRoute: AppRoute
  activeSessionId: string | null
  activeSessionTitle: string | null
  activeDraft: ProvisionalDraftSession | null
  navHistory: NavHistoryEntry[]
  navHistoryIndex: number
  activeWorkspacePath: string | null
  daemonMode: DaemonRuntimeMode
  authState: RayuAuthState | null
  authLoaded: boolean
  authBypassed: boolean
  authDialogOpen: boolean
  /** The user has left the page about an engine that Windows blocks. */
  engineBlockSkipped: boolean
  modelAccessPrompt: ModelAccessPromptState | null
  pendingPermission: PendingPermission | null
  pendingPermissionsBySession: Record<string, PendingPermission[]>
  pendingQuestion: PendingQuestion | null
  pendingQuestionsBySession: Record<string, PendingQuestion[]>
  pendingStreamPrompt: PendingStreamPrompt | null
  isStreamActive: boolean
  midTurnSendMode: MidTurnSendMode
  midTurnMessagesBySession: Record<string, MidTurnMessageItem[]>
  pausedQueueSessions: Record<string, boolean>
  composerDraftBySession: Record<string, string>
  composerFocusNonce: number
  usageOpen: boolean
  leftCollapsed: boolean
  rightCollapsed: boolean
  rightMode: RightPaneMode
  activeRightTab: RightTabId
  activeDocPill: string | null
  activeCodeFile: string | null
  activeCodeLine: number | null
  fullView: boolean
  keepAwake: boolean
  sideChatOpen: boolean
  rightWidthPx: number | null
  chatCollapsedByRight: boolean
  gettingStartedHidden: boolean
  openFilesActiveFile: string | null
  openDocTabs: OpenDocTabItem[]
  slideDeck: SlideDeckState | null
  /** Bumps whenever `setSlideDeck` replaces the deck (load, save, agent artifact). */
  slideDeckVersion: number
  activeSlideFilePath: string | null
  liveExcelWorkbook: OfficeExcelWorkbookData | null
  liveExcelWorkbookVersion: number
  activeExcelFilePath: string | null
  liveWordDocument: OfficeWordDocumentPayload | null
  liveWordDocumentVersion: number
  activeWordFilePath: string | null
  activeMarkdownFilePath: string | null
  activeMediaFilePath: string | null
  activeImageDataUrl: string | null
  activeDataFilePath: string | null
  activeNotebookFilePath: string | null
  activeDiagram: ActiveDiagramState
  sessionFileChangesBySession: Record<string, FileChangesSnapshot>
  sessionTodosBySession: Record<string, SessionTodoItem[]>
  sessionSwarmSnapshotBySession: Record<string, SwarmLiveModel | null>
  sessionSwarmPushMessagesBySession: Record<string, SwarmDialogueMessage[]>
  sessionTokenUsageBySession: Record<string, SessionTokenUsageSnapshot>
  sessionModelInfoBySession: Record<string, SessionModelInfoSnapshot>
  selectedDiffFilePath: string | null
  swarmTab: SwarmTabState
  swarmTabTurnActivity: SwarmActivityModel | null
  swarmPushSeq: number
  activeWorkspaceTab: "chat" | "swarm"
  autoOpenSwarmTab: boolean
  dismissedSwarmRunKey: string | null

  setVoiceInputEnabled: (enabled: boolean) => void
  setTheme: (theme: ThemePreference) => void
  toggleTheme: () => void
  setAccent: (accent: AccentColor) => void
  setActiveRoute: (route: AppRoute) => void
  setActiveSession: (sessionId: string | null, title?: string | null) => void
  setActiveSessionTitle: (title: string | null) => void
  openNewChatDraft: (target?: {
    workingDir?: string | null
    workspaceId?: string | null
    model?: string
    reasoningEffort?: string
    permissionMode?: string
  }) => ProvisionalDraftSession
  clearActiveDraft: () => void
  goBack: () => void
  goForward: () => void
  setActiveWorkspacePath: (workspacePath: string | null) => void
  setDaemonMode: (mode: DaemonRuntimeMode) => void
  setAuthState: (state: RayuAuthState | null) => void
  setAuthLoaded: (loaded: boolean) => void
  setAuthBypassed: (bypassed: boolean) => void
  setAuthDialogOpen: (open: boolean) => void
  setEngineBlockSkipped: (skipped: boolean) => void
  openModelAccessPrompt: (prompt: ModelAccessPromptState) => void
  clearModelAccessPrompt: () => void
  setPendingPermission: (permission: PendingPermission | null) => void
  clearPendingPermission: (sessionId: string, requestId?: string) => void
  /** The turn of the main agent has ended. Its agents may still wait for answers. */
  endTurnPermissions: (sessionId: string) => void
  setPendingQuestion: (question: PendingQuestion | null) => void
  clearPendingQuestion: (sessionId: string, requestId?: string) => void
  setPendingStreamPrompt: (prompt: PendingStreamPrompt | null) => void
  setIsStreamActive: (active: boolean) => void
  setMidTurnSendMode: (mode: MidTurnSendMode) => void
  addMidTurnMessage: (sessionId: string, item: MidTurnMessageItem, restoreFirst?: boolean) => void
  removeMidTurnMessage: (sessionId: string, id: string) => void
  updateMidTurnMessage: (
    sessionId: string,
    id: string,
    patch: Partial<MidTurnMessageItem>
  ) => void
  markSteersDelivered: (sessionId: string, clientIds?: string[]) => void
  demotePendingSteersToQueue: (sessionId: string) => void
  shiftNextQueuedMessage: (sessionId: string) => MidTurnMessageItem | null
  setQueuePausedForSession: (sessionId: string, paused: boolean) => void
  setComposerDraft: (sessionId: string, text: string) => void
  requestComposerFocus: () => void
  setUsageOpen: (open: boolean) => void
  toggleLeftSidebar: () => void
  setLeftCollapsed: (collapsed: boolean) => void
  toggleRightSidebar: () => void
  setRightCollapsed: (collapsed: boolean) => void
  openRightTab: (
    tab: RightTabId,
    pillLabel?: string | null,
    filePath?: string
  ) => void
  openCodeFile: (file: string, line?: number | null) => void
  openDiffFile: (filePath: string, sessionId?: string) => void
  setSessionFileChanges: (
    sessionId: string,
    snapshot: FileChangesSnapshot
  ) => void
  setSessionTodos: (sessionId: string, todos: SessionTodoItem[]) => void
  setSessionSwarmSnapshot: (
    sessionId: string,
    snapshot: SwarmLiveModel | null,
    source?: "poll" | "push"
  ) => void
  pushSessionSwarmMessage: (
    sessionId: string,
    message: SwarmDialogueMessage
  ) => void
  setSessionTokenUsage: (
    sessionId: string,
    usage: SessionTokenUsageSnapshot
  ) => void
  setSessionModelInfo: (
    sessionId: string,
    info: SessionModelInfoSnapshot
  ) => void
  setSelectedDiffFilePath: (filePath: string | null) => void
  openDocPreview: (
    kind: DocPreviewKind,
    pillLabel: string,
    filePath?: string
  ) => void
  /** Page the in-app browser shows. `seq` changes when someone asks to open a page. */
  browserTarget: { url: string; seq: number } | null
  /** Show a page in the in-app browser. */
  openInAppBrowser: (url: string) => void
  /** Remember where the in-app browser is, so it returns there after switching tabs. */
  setBrowserLocation: (url: string | null) => void
  closeDocTab: (pill: string) => void
  closeDocumentToContext: () => void
  setFullView: (fullView: boolean) => void
  setKeepAwake: (keepAwake: boolean) => void
  setSideChatOpen: (open: boolean) => void
  toggleSideChat: () => void
  setRightWidthPx: (width: number | null) => void
  setChatCollapsedByRight: (collapsed: boolean) => void
  setGettingStartedHidden: (hidden: boolean) => void
  setOpenFilesActiveFile: (file: string | null) => void
  setSlideDeck: (deck: SlideDeckState | null) => void
  setActiveSlideFilePath: (filePath: string | null) => void
  openSlideFile: (filePath: string, pillLabel?: string) => void
  setLiveExcelWorkbook: (workbook: OfficeExcelWorkbookData | null) => void
  setActiveExcelFilePath: (filePath: string | null) => void
  openExcelFile: (filePath: string, pillLabel?: string) => void
  setLiveWordDocument: (doc: OfficeWordDocumentPayload | null) => void
  setActiveWordFilePath: (filePath: string | null) => void
  openWordFile: (filePath: string, pillLabel?: string) => void
  openMarkdownFile: (filePath: string, pillLabel?: string) => void
  openVideoFile: (filePath: string, pillLabel?: string) => void
  openAudioFile: (filePath: string, pillLabel?: string) => void
  openImageFile: (filePath: string, pillLabel?: string) => void
  openImageDataUrl: (dataUrl: string, pillLabel?: string) => void
  openPdfFile: (filePath: string, pillLabel?: string) => void
  openDataFile: (filePath: string, pillLabel?: string) => void
  openNotebookFile: (filePath: string, pillLabel?: string) => void
  setActiveSlideIndex: (index: number) => void
  updateSlide: (slideId: string, patch: Partial<SlideItem>) => void
  addSlide: (slide?: Partial<SlideItem>) => void
  openDiagramPreview: (source: string, title?: string) => void
  setActiveDiagramSource: (source: string) => void
  openSwarmTab: (options?: {
    swarmId?: string
    sessionId?: string
    focusAgentId?: string
    label?: string
    runKey?: string | null
    mode?: SwarmTabDisplayMode
    activity?: SwarmActivityModel | null
  }) => void
  setSwarmTabTurnActivity: (
    sessionId: string,
    activity: SwarmActivityModel | null
  ) => void
  closeSwarmTab: (dismissRunKey?: string | null) => void
  /** Keeps what a chat knows about its agents when the Swarm page takes its place. */
  keepSwarmOfChat: (sessionId: string, activity: SwarmActivityModel) => void
  /** Shows the details of an agent in the Swarm view, wherever that is open. */
  focusSwarmAgent: (agentId: string) => void
  /** Opens the form for one more agent in the Swarm view. */
  requestSwarmAgent: () => void
  setSwarmTabMode: (mode: SwarmTabDisplayMode) => void
  setActiveWorkspaceTab: (tab: "chat" | "swarm") => void
  setAutoOpenSwarmTab: (enabled: boolean) => void
}

const DEFAULT_SLIDE_DECK: SlideDeckState = {
  title: "Enterprise Quarterly Business Review",
  templateName: "Business Review",
  activeSlideIndex: 0,
  slides: [
    {
      id: "slide_1",
      kicker: "Company or team name",
      title: "Enterprise Quarterly Business Review",
      subtitle: "Q3 2026",
      body: "A structured review of Q1 2026 performance, strategic outcomes, and the operational plan for Q2. This deck covers our scorecard against targets, key initiatives delivered, value created, critical learnings, and the decisions needed to accelerate execution in the next quarter.",
      notes:
        "Framed from repository documentation; external revenue/adoption KPIs marked as unavailable until provided.",
      layout: "cover",
    },
    {
      id: "slide_2",
      kicker: "Executive Scorecard · Product & Architecture",
      title: "Platform Capabilities & Operational Readiness",
      subtitle: "Repository-Verified Highlights",
      body: "Core harness, desktop client, and multi-agent swarm capabilities verified directly from workspace source and CI checks.",
      metrics: [
        {
          label: "Session Lookup Latency",
          value: "144 ns p99",
          note: "−30.2% via ShardStore::lookup",
        },
        {
          label: "Warm KV Cache Hit Rate",
          value: "94.2%",
          note: "Shared prefix across CLI & Desktop",
        },
        {
          label: "Business Revenue KPIs",
          value: "Unavailable",
          note: "Not present in repository README",
        },
      ],
      notes:
        "Highlight technical metrics verified in repository and explicitly mark financial KPIs as unavailable.",
      layout: "scorecard",
    },
    {
      id: "slide_3",
      kicker: "Architecture & Delivery",
      title: "Key Initiatives Delivered in Repository",
      subtitle: "Engineering & Desktop Milestones",
      body: "Unified daemon bridge, sandboxed Electron 45 desktop shell, and real MCP plugin configuration.",
      bullets: [
        "Shared Rayu daemon over local Unix socket with automatic launch & auth sync",
        "Interactive Excel formula grid, Markdown preview, and PowerPoint Slide Studio",
        "Multi-agent Swarm worktree isolation with automated verification gates",
        "Zero-trust permission gate with per-conversation and always-allow controls",
      ],
      notes: "Walk through the four pillars shipped in the current release branch.",
      layout: "two-col",
    },
    {
      id: "slide_4",
      kicker: "Next Quarter Execution",
      title: "Decisions Needed & Next Steps",
      subtitle: "Q4 2026 Priorities",
      body: "Key alignment items for engineering, product, and go-to-market stakeholders.",
      bullets: [
        "Attach financial actuals CSV to populate revenue & adoption scorecard cells",
        "Approve production rollout of ShardStore session cache retirement",
        "Finalize default MCP plugin bundle for enterprise workspaces",
      ],
      notes: "Confirm owners and target dates before exporting final PowerPoint deck.",
      layout: "decisions",
    },
  ],
}

const DEFAULT_TAB_PILLS: Record<RightTabId, string | null> = {
  overview: null,
  terminal: "Terminal",
  diff: "Changes",
  browser: "Browser",
  files: "Files",
  code: "Code",
  excel: "Excel",
  word: "Document",
  markdown: "Markdown",
  slide: "Slide",
  diagram: "Flowchart",
  video: "Video",
  audio: "Audio",
  image: "Image",
  pdf: "PDF",
  data: "Data",
  notebook: "Notebook",
  swarm: "Swarm",
}

const DEFAULT_DIAGRAM_STATE: ActiveDiagramState = {
  title: "RayuCode Architecture",
  source: `flowchart LR
  subgraph Renderer["Renderer: React 19 + Vite"]
    UI[Feature views] --> IPC[ipc-client facade]
    IPC --> Store[Zustand app-store]
    IPC --> TQ[TanStack Query]
    IPC --> Batch[16ms stream batcher]
  end
  subgraph Preload["preload.cjs (sandboxed)"]
    Bridge["contextBridge: window.rayu"]
  end
  subgraph Main["Electron main"]
    H[56 IPC handlers + Zod]
    DC[RayuDaemonClient]
    AM[RayuAuthManager]
    FS[fs / git / gh / shell]
  end
  SDK["@rayu-dev/rayucode-sdk"]
  Rust["Rust rayu daemon"]
  Cloud["Rayu Cloud gateway + API"]

  UI --> Bridge --> H
  H --> DC --> SDK --> Rust
  H --> AM --> Cloud
  H --> FS
  Batch --> UI`,
}

function readInitialTheme(): ThemePreference {
  if (typeof window === "undefined") return "dark"
  try {
    const saved = window.localStorage.getItem("rayu-theme")
    return saved === "light" || saved === "system" ? saved : "dark"
  } catch {
    return "dark"
  }
}

function readInitialVoiceInput(): boolean {
  try {
    return window.localStorage.getItem("rayu-voice-input") !== "false"
  } catch {
    return true
  }
}

const MAX_SWARM_SESSIONS_CACHED = 6
const MAX_SWARM_PUSH_MESSAGES_PER_SESSION = 50

/** A snapshot of the agents can be older than a question that has just arrived. */
const AGENT_SNAPSHOT_LAG_MS = 3_000

function withPendingPermissions(
  state: Pick<AppStoreState, "activeSessionId" | "pendingPermissionsBySession">,
  sessionId: string,
  open: PendingPermission[]
): Pick<AppStoreState, "pendingPermission" | "pendingPermissionsBySession"> {
  const pendingPermissionsBySession = { ...state.pendingPermissionsBySession }
  if (open.length > 0) pendingPermissionsBySession[sessionId] = open
  else delete pendingPermissionsBySession[sessionId]
  return {
    pendingPermissionsBySession,
    pendingPermission:
      (state.activeSessionId
        ? pendingPermissionsBySession[state.activeSessionId]?.[0]
        : null) ?? null,
  }
}

function upsertBoundedSessionRecord<T>(
  map: Record<string, T>,
  sessionId: string,
  value: T,
  maxEntries = MAX_SWARM_SESSIONS_CACHED
): Record<string, T> {
  const next: Record<string, T> = {}
  const keys = Object.keys(map)
  for (const key of keys) {
    if (key !== sessionId) {
      next[key] = map[key]!
    }
  }
  next[sessionId] = value
  const nextKeys = Object.keys(next)
  if (nextKeys.length > maxEntries) {
    const excess = nextKeys.length - maxEntries
    for (let i = 0; i < excess; i += 1) {
      delete next[nextKeys[i]!]
    }
  }
  return next
}

function readInitialAutoOpenSwarmTab(): boolean {
  // Off unless chosen: the Swarm view takes half of the chat's room.
  if (typeof window === "undefined") return false
  try {
    return window.localStorage.getItem("rayu-swarm-auto-open") === "true"
  } catch {
    return false
  }
}

function readInitialAccent(): AccentColor {
  if (typeof window === "undefined") return "green"
  try {
    const saved = window.localStorage.getItem("rayu-accent")
    return saved === "blue" ? "blue" : "green"
  } catch {
    return "green"
  }
}

function readInitialGettingStartedHidden(): boolean {
  if (typeof window === "undefined") return false
  try {
    return window.localStorage.getItem("rayu-getting-started-hidden") === "true"
  } catch {
    return false
  }
}

function resolveTheme(preference: ThemePreference): ThemeMode {
  if (preference !== "system") return preference
  return typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark"
}

export function syncThemeToDom(theme: ThemeMode): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme)
  }
}

function persistThemePreference(preference: ThemePreference) {
  try {
    window.localStorage.setItem("rayu-theme", preference)
  } catch {
    // Storage can be unavailable in restricted contexts.
  }
}

export function syncAccentToDom(accent: AccentColor): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-accent", accent)
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem("rayu-accent", accent)
    } catch {
      // ignore storage errors in restricted contexts
    }
  }
}

const IS_TEST_ENV = import.meta.env.MODE === "test"

export const useAppStore = create<AppStoreState>((set, get) => ({
  theme: resolveTheme(readInitialTheme()),
  themePreference: readInitialTheme(),
  voiceInputEnabled: readInitialVoiceInput(),
  accent: readInitialAccent(),
  activeRoute: "home",
  activeSessionId: null,
  activeSessionTitle: null,
  activeDraft: null,
  navHistory: [{ route: "home", sessionId: null, sessionTitle: null }],
  navHistoryIndex: 0,
  activeWorkspacePath: null,
  daemonMode: "demo",
  authState: null,
  authLoaded: false,
  authBypassed: false,
  authDialogOpen: false,
  engineBlockSkipped: false,
  modelAccessPrompt: null,
  pendingPermission: null,
  pendingPermissionsBySession: {},
  pendingQuestion: null,
  pendingQuestionsBySession: {},
  pendingStreamPrompt: null,
  isStreamActive: false,
  midTurnSendMode: "steer",
  midTurnMessagesBySession: {},
  pausedQueueSessions: {},
  composerDraftBySession: {},
  composerFocusNonce: 0,
  usageOpen: false,
  leftCollapsed: false,
  rightCollapsed: true,
  rightMode: "context",
  activeRightTab: "overview",
  activeDocPill: null,
  activeCodeFile: IS_TEST_ENV ? "lookup.rs" : null,
  activeCodeLine: IS_TEST_ENV ? 21 : null,
  fullView: false,
  keepAwake: false,
  sideChatOpen: false,
  rightWidthPx: null,
  chatCollapsedByRight: false,
  gettingStartedHidden: readInitialGettingStartedHidden(),
  openFilesActiveFile: null,
  openDocTabs: IS_TEST_ENV
    ? [
        { tab: "markdown", pill: "template_following.md" },
        { tab: "slide", pill: "Slide" },
      ]
    : [],
  slideDeck: IS_TEST_ENV ? DEFAULT_SLIDE_DECK : null,
  slideDeckVersion: 0,
  activeSlideFilePath: null,
  liveExcelWorkbook: null,
  liveExcelWorkbookVersion: 0,
  activeExcelFilePath: null,
  liveWordDocument: null,
  liveWordDocumentVersion: 0,
  activeWordFilePath: null,
  activeMarkdownFilePath: null,
  activeMediaFilePath: null,
  activeImageDataUrl: null,
  activeDataFilePath: null,
  activeNotebookFilePath: null,
  browserTarget: null,
  activeDiagram: DEFAULT_DIAGRAM_STATE,
  sessionFileChangesBySession: {},
  sessionTodosBySession: {},
  sessionSwarmSnapshotBySession: {},
  sessionSwarmPushMessagesBySession: {},
  sessionTokenUsageBySession: {},
  sessionModelInfoBySession: {},
  selectedDiffFilePath: null,
  swarmTab: {
    open: false,
    mode: "split",
    focusSeq: 0,
  },
  swarmTabTurnActivity: null,
  swarmPushSeq: 0,
  activeWorkspaceTab: "chat",
  autoOpenSwarmTab: readInitialAutoOpenSwarmTab(),
  dismissedSwarmRunKey: null,

  setVoiceInputEnabled: (voiceInputEnabled) => {
    try {
      window.localStorage.setItem("rayu-voice-input", String(voiceInputEnabled))
    } catch {
      // The preference still applies for this session.
    }
    set({ voiceInputEnabled })
  },

  setTheme: (themePreference) => {
    const theme = resolveTheme(themePreference)
    syncThemeToDom(theme)
    persistThemePreference(themePreference)
    set({ theme, themePreference })
  },

  toggleTheme: () => {
    get().setTheme(get().theme === "light" ? "dark" : "light")
  },

  setAccent: (accent) => {
    syncAccentToDom(accent)
    set({ accent })
  },

  setActiveRoute: (activeRoute) => {
    set((state) => {
      const nextEntry: NavHistoryEntry = {
        route: activeRoute,
        sessionId: activeRoute === "workspace" ? state.activeSessionId : null,
        sessionTitle:
          activeRoute === "workspace" ? state.activeSessionTitle : null,
      }
      const current = state.navHistory[state.navHistoryIndex]
      const isSame =
        current &&
        current.route === nextEntry.route &&
        current.sessionId === nextEntry.sessionId
      const nextHistory = isSame
        ? state.navHistory
        : [
            ...state.navHistory.slice(0, state.navHistoryIndex + 1),
            nextEntry,
          ].slice(-50)
      return {
        activeRoute,
        navHistory: nextHistory,
        navHistoryIndex: nextHistory.length - 1,
        rightCollapsed: activeRoute === "home" ? true : state.rightCollapsed,
      }
    })
  },

  setActiveSession: (activeSessionId, title) => {
    set((state) => {
      const resolvedRoute: AppRoute = activeSessionId ? "workspace" : "home"
      const resolvedTitle =
        activeSessionId === null
          ? null
          : title !== undefined
            ? title
            : null
      const nextEntry: NavHistoryEntry = {
        route: resolvedRoute,
        sessionId: activeSessionId,
        sessionTitle: resolvedTitle,
      }
      const current = state.navHistory[state.navHistoryIndex]
      const isSame =
        current &&
        current.route === nextEntry.route &&
        current.sessionId === nextEntry.sessionId
      const nextHistory = isSame
        ? state.navHistory
        : [
            ...state.navHistory.slice(0, state.navHistoryIndex + 1),
            nextEntry,
          ].slice(-50)
      return {
        activeSessionId,
        activeSessionTitle: resolvedTitle,
        activeDraft: activeSessionId ? null : state.activeDraft,
        activeRoute: resolvedRoute,
        activeWorkspaceTab: "chat",
        navHistory: nextHistory,
        navHistoryIndex: nextHistory.length - 1,
        pendingPermission:
          (activeSessionId
            ? state.pendingPermissionsBySession[activeSessionId]?.[0]
            : null) ?? null,
        pendingQuestion:
          (activeSessionId
            ? state.pendingQuestionsBySession[activeSessionId]?.[0]
            : null) ?? null,
        rightCollapsed: !activeSessionId,
        rightMode: "context",
        activeRightTab: "overview",
        activeDocPill: null,
        fullView: false,
        chatCollapsedByRight: false,
      }
    })
  },

  setActiveSessionTitle: (activeSessionTitle) => {
    set({ activeSessionTitle })
  },

  openNewChatDraft: (target) => {
    const draft = createOrReuseDraft(get().activeDraft, target ?? {})
    set({ activeDraft: draft })
    get().setActiveSession(null)
    get().setActiveRoute("home")
    // On an empty new chat already, the cursor is the only visible response.
    get().requestComposerFocus()
    return draft
  },

  clearActiveDraft: () => {
    set({ activeDraft: null })
  },

  goBack: () => {
    set((state) => {
      if (state.navHistoryIndex <= 0) return state
      const nextIndex = state.navHistoryIndex - 1
      const target = state.navHistory[nextIndex]
      if (!target) return state
      const nextPendingPerm =
        (target.sessionId
          ? state.pendingPermissionsBySession[target.sessionId]?.[0]
          : null) ?? null
      const nextPendingQ =
        (target.sessionId
          ? state.pendingQuestionsBySession[target.sessionId]?.[0]
          : null) ?? null
      return {
        navHistoryIndex: nextIndex,
        activeRoute: target.route,
        activeSessionId: target.sessionId,
        activeSessionTitle: target.sessionTitle,
        pendingPermission: nextPendingPerm,
        pendingQuestion: nextPendingQ,
        rightCollapsed: target.route === "home" ? true : state.rightCollapsed,
        chatCollapsedByRight: false,
      }
    })
  },

  goForward: () => {
    set((state) => {
      if (state.navHistoryIndex >= state.navHistory.length - 1) return state
      const nextIndex = state.navHistoryIndex + 1
      const target = state.navHistory[nextIndex]
      if (!target) return state
      return {
        navHistoryIndex: nextIndex,
        activeRoute: target.route,
        activeSessionId: target.sessionId,
        activeSessionTitle: target.sessionTitle,
        pendingPermission:
          (target.sessionId
            ? state.pendingPermissionsBySession[target.sessionId]?.[0]
            : null) ?? null,
        pendingQuestion:
          (target.sessionId
            ? state.pendingQuestionsBySession[target.sessionId]?.[0]
            : null) ?? null,
        rightCollapsed: target.route === "home" ? true : state.rightCollapsed,
        chatCollapsedByRight: false,
      }
    })
  },

  setActiveWorkspacePath: (activeWorkspacePath) => {
    set({ activeWorkspacePath })
  },

  setDaemonMode: (daemonMode) => {
    set({ daemonMode })
  },

  setAuthState: (authState) => {
    set({ authState })
  },

  setAuthLoaded: (authLoaded) => {
    set({ authLoaded })
  },

  setAuthBypassed: (authBypassed) => {
    set({ authBypassed })
  },

  setEngineBlockSkipped: (engineBlockSkipped) => {
    set({ engineBlockSkipped })
  },

  setAuthDialogOpen: (authDialogOpen) => {
    set({ authDialogOpen })
  },

  openModelAccessPrompt: (modelAccessPrompt) => {
    set({ modelAccessPrompt })
  },

  clearModelAccessPrompt: () => {
    set({ modelAccessPrompt: null })
  },

  setPendingPermission: (pendingPermission) => {
    set((state) => {
      if (!pendingPermission) {
        const sid = state.activeSessionId
        if (!sid) {
          return { pendingPermission: null }
        }
        const existing = state.pendingPermissionsBySession[sid] ?? []
        const remaining = existing.slice(1)
        const nextMap = { ...state.pendingPermissionsBySession }
        if (remaining.length > 0) {
          nextMap[sid] = remaining
        } else {
          delete nextMap[sid]
        }
        return {
          pendingPermissionsBySession: nextMap,
          pendingPermission: remaining[0] ?? null,
        }
      }
      const targetSid =
        pendingPermission.sessionId || state.activeSessionId || "__global__"
      const normalized = {
        ...pendingPermission,
        sessionId: targetSid,
        askedAtMs: pendingPermission.askedAtMs ?? Date.now(),
      }
      const existing = state.pendingPermissionsBySession[targetSid] ?? []
      const filtered = existing.filter(
        (item) => item.requestId !== normalized.requestId
      )
      const nextList = [...filtered, normalized]
      const nextMap = {
        ...state.pendingPermissionsBySession,
        [targetSid]: nextList,
      }
      const activeKey = state.activeSessionId || "__global__"
      const nextActivePerm =
        nextMap[activeKey]?.[0] ??
        (targetSid === "__global__" ? normalized : state.pendingPermission)
      return {
        pendingPermissionsBySession: nextMap,
        pendingPermission: nextActivePerm,
      }
    })
  },

  clearPendingPermission: (sessionId, requestId) => {
    if (!sessionId) return
    set((state) => {
      const existing = state.pendingPermissionsBySession[sessionId]
      if (!existing || existing.length === 0) {
        if (state.pendingPermission?.sessionId === sessionId) {
          return { pendingPermission: null }
        }
        return state
      }
      const remaining = requestId
        ? existing.filter((item) => item.requestId !== requestId)
        : []
      return withPendingPermissions(state, sessionId, remaining)
    })
  },

  endTurnPermissions: (sessionId) => {
    const open = get().pendingPermissionsBySession[sessionId] ?? []
    const waiting = open.filter(isAgentPermission)
    if (waiting.length === 0) get().clearPendingPermission(sessionId)
    else if (waiting.length < open.length) {
      set((state) => withPendingPermissions(state, sessionId, waiting))
    }
  },

  setPendingQuestion: (pendingQuestion) => {
    set((state) => {
      if (!pendingQuestion) {
        const sid = state.activeSessionId
        if (!sid) {
          return { pendingQuestion: null }
        }
        const existing = state.pendingQuestionsBySession[sid] ?? []
        const remaining = existing.slice(1)
        const nextMap = { ...state.pendingQuestionsBySession }
        if (remaining.length > 0) {
          nextMap[sid] = remaining
        } else {
          delete nextMap[sid]
        }
        return {
          pendingQuestionsBySession: nextMap,
          pendingQuestion: remaining[0] ?? null,
        }
      }
      const targetSid =
        pendingQuestion.sessionId || state.activeSessionId || "__global__"
      const normalized = {
        ...pendingQuestion,
        sessionId: targetSid,
      }
      const existing = state.pendingQuestionsBySession[targetSid] ?? []
      const filtered = existing.filter(
        (item) => item.requestId !== normalized.requestId
      )
      const nextList = [...filtered, normalized]
      const nextMap = {
        ...state.pendingQuestionsBySession,
        [targetSid]: nextList,
      }
      const activeKey = state.activeSessionId || "__global__"
      const nextActiveQ =
        nextMap[activeKey]?.[0] ??
        (targetSid === "__global__" ? normalized : state.pendingQuestion)
      return {
        pendingQuestionsBySession: nextMap,
        pendingQuestion: nextActiveQ,
      }
    })
  },

  clearPendingQuestion: (sessionId, requestId) => {
    if (!sessionId) return
    set((state) => {
      const existing = state.pendingQuestionsBySession[sessionId]
      if (!existing || existing.length === 0) {
        if (state.pendingQuestion?.sessionId === sessionId) {
          return { pendingQuestion: null }
        }
        return state
      }
      const remaining = requestId
        ? existing.filter((item) => item.requestId !== requestId)
        : []
      const nextMap = { ...state.pendingQuestionsBySession }
      if (remaining.length > 0) {
        nextMap[sessionId] = remaining
      } else {
        delete nextMap[sessionId]
      }
      const nextActive =
        (state.activeSessionId
          ? nextMap[state.activeSessionId]?.[0]
          : null) ?? null
      return {
        pendingQuestionsBySession: nextMap,
        pendingQuestion: nextActive,
      }
    })
  },

  setPendingStreamPrompt: (pendingStreamPrompt) => {
    set({ pendingStreamPrompt })
  },

  setIsStreamActive: (isStreamActive) => {
    set({ isStreamActive })
  },

  setMidTurnSendMode: (midTurnSendMode) => {
    set({ midTurnSendMode })
  },

  addMidTurnMessage: (sessionId, item, restoreFirst) => {
    if (!sessionId) return
    set((state) => {
      const prev = state.midTurnMessagesBySession[sessionId] ?? []
      if (prev.some((existing) => existing.id === item.id)) return state
      return {
        midTurnMessagesBySession: {
          ...state.midTurnMessagesBySession,
          [sessionId]: restoreFirst ? [item, ...prev] : [...prev, item],
        },
      }
    })
  },

  removeMidTurnMessage: (sessionId, id) => {
    if (!sessionId || !id) return
    set((state) => {
      const prev = state.midTurnMessagesBySession[sessionId]
      if (!prev) return state
      const next = prev.filter((item) => item.id !== id)
      const nextMap = { ...state.midTurnMessagesBySession }
      if (next.length > 0) {
        nextMap[sessionId] = next
      } else {
        delete nextMap[sessionId]
      }
      return { midTurnMessagesBySession: nextMap }
    })
  },

  updateMidTurnMessage: (sessionId, id, patch) => {
    if (!sessionId || !id) return
    set((state) => {
      const prev = state.midTurnMessagesBySession[sessionId]
      if (!prev) return state
      return {
        midTurnMessagesBySession: {
          ...state.midTurnMessagesBySession,
          [sessionId]: prev.map((item) =>
            item.id === id ? { ...item, ...patch } : item
          ),
        },
      }
    })
  },

  markSteersDelivered: (sessionId, clientIds) => {
    if (!sessionId) return
    set((state) => {
      const prev = state.midTurnMessagesBySession[sessionId]
      if (!prev || prev.length === 0) return state
      const idSet =
        clientIds && clientIds.length > 0 ? new Set(clientIds) : null
      const next = prev.filter((item) => {
        if (item.mode !== "steer") return true
        return idSet ? !idSet.has(item.id) : false
      })
      if (next.length === prev.length) return state
      const nextMap = { ...state.midTurnMessagesBySession }
      if (next.length > 0) {
        nextMap[sessionId] = next
      } else {
        delete nextMap[sessionId]
      }
      return { midTurnMessagesBySession: nextMap }
    })
  },

  demotePendingSteersToQueue: (sessionId) => {
    if (!sessionId) return
    set((state) => {
      const prev = state.midTurnMessagesBySession[sessionId]
      if (!prev || !prev.some((item) => item.mode === "steer")) return state
      const steers = prev
        .filter((item) => item.mode === "steer")
        .map((item) => ({ ...item, mode: "queue" as const }))
      const queued = prev.filter((item) => item.mode !== "steer")
      return {
        midTurnMessagesBySession: {
          ...state.midTurnMessagesBySession,
          [sessionId]: [...steers, ...queued],
        },
      }
    })
  },

  shiftNextQueuedMessage: (sessionId) => {
    if (!sessionId) return null
    const prev = get().midTurnMessagesBySession[sessionId] ?? []
    const nextIdx = prev.findIndex((item) => item.mode === "queue")
    if (nextIdx === -1) return null
    const nextItem = prev[nextIdx] ?? null
    if (!nextItem) return null
    const remaining = prev.filter((_, idx) => idx !== nextIdx)
    set((state) => {
      const nextMap = { ...state.midTurnMessagesBySession }
      if (remaining.length > 0) {
        nextMap[sessionId] = remaining
      } else {
        delete nextMap[sessionId]
      }
      return { midTurnMessagesBySession: nextMap }
    })
    return nextItem
  },

  setQueuePausedForSession: (sessionId, paused) => {
    if (!sessionId) return
    set((state) => {
      const next = { ...state.pausedQueueSessions }
      if (paused) {
        next[sessionId] = true
      } else {
        delete next[sessionId]
      }
      return { pausedQueueSessions: next }
    })
  },

  setComposerDraft: (sessionId, text) => {
    if (!sessionId) return
    set((state) => {
      const next = { ...state.composerDraftBySession }
      if (text.length > 0) {
        next[sessionId] = text
      } else {
        delete next[sessionId]
      }
      return { composerDraftBySession: next }
    })
  },

  setUsageOpen: (usageOpen) => {
    set({ usageOpen })
  },

  requestComposerFocus: () => {
    set((state) => ({ composerFocusNonce: state.composerFocusNonce + 1 }))
  },

  toggleLeftSidebar: () => {
    set((state) => ({ leftCollapsed: !state.leftCollapsed }))
  },

  setLeftCollapsed: (leftCollapsed) => {
    set({ leftCollapsed })
  },

  toggleRightSidebar: () => {
    set((state) => {
      const closingSwarm =
        !state.rightCollapsed && state.activeRightTab === "swarm"
      return {
        rightCollapsed: !state.rightCollapsed,
        fullView: state.rightCollapsed ? state.fullView : false,
        chatCollapsedByRight: state.rightCollapsed
          ? state.chatCollapsedByRight
          : false,
        ...(closingSwarm
          ? {
              swarmTab: { ...state.swarmTab, open: false, focusAgentId: undefined },
              swarmTabTurnActivity: null,
              dismissedSwarmRunKey:
                state.swarmTab.runKey ?? state.dismissedSwarmRunKey,
            }
          : {}),
      }
    })
  },

  setRightCollapsed: (rightCollapsed) => {
    set((state) => {
      const closingSwarm = rightCollapsed && state.activeRightTab === "swarm"
      return {
        rightCollapsed,
        fullView: rightCollapsed ? false : state.fullView,
        chatCollapsedByRight: rightCollapsed
          ? false
          : state.chatCollapsedByRight,
        ...(closingSwarm
          ? {
              swarmTab: { ...state.swarmTab, open: false, focusAgentId: undefined },
              swarmTabTurnActivity: null,
              dismissedSwarmRunKey:
                state.swarmTab.runKey ?? state.dismissedSwarmRunKey,
              openDocTabs: state.openDocTabs.filter((t) => t.tab !== "swarm"),
            }
          : {}),
      }
    })
  },

  openRightTab: (tab, pillLabel, filePath) => {
    if (tab === "overview") {
      set({
        rightCollapsed: false,
        rightMode: "context",
        activeRightTab: "overview",
        activeDocPill: null,
        fullView: false,
      })
      return
    }
    const resolvedPill =
      pillLabel !== undefined ? pillLabel : DEFAULT_TAB_PILLS[tab]
    set((state) => {
      const matchedTab = resolvedPill
        ? state.openDocTabs.find(
            (t) => t.tab === tab && t.pill === resolvedPill
          ) ?? state.openDocTabs.find((t) => t.pill === resolvedPill)
        : undefined
      const effectiveFilePath = filePath ?? matchedTab?.filePath
      const pathPatch: Partial<AppStoreState> = {}
      if (effectiveFilePath) {
        if (tab === "excel") pathPatch.activeExcelFilePath = effectiveFilePath
        else if (tab === "word") pathPatch.activeWordFilePath = effectiveFilePath
        else if (tab === "slide")
          pathPatch.activeSlideFilePath = effectiveFilePath
        else if (tab === "markdown")
          pathPatch.activeMarkdownFilePath = effectiveFilePath
        else if (
          tab === "video" ||
          tab === "audio" ||
          tab === "image" ||
          tab === "pdf"
        ) {
          pathPatch.activeMediaFilePath = effectiveFilePath
          if (tab === "image") pathPatch.activeImageDataUrl = null
        } else if (tab === "data")
          pathPatch.activeDataFilePath = effectiveFilePath
        else if (tab === "notebook")
          pathPatch.activeNotebookFilePath = effectiveFilePath
        else if (tab === "code") pathPatch.activeCodeFile = effectiveFilePath
      }
      const nextTabs = resolvedPill
        ? state.openDocTabs.some((t) => t.pill === resolvedPill && t.tab === tab)
          ? state.openDocTabs.map((t) =>
              t.pill === resolvedPill && t.tab === tab && effectiveFilePath
                ? { ...t, filePath: effectiveFilePath }
                : t
            )
          : [
              ...state.openDocTabs,
              {
                tab,
                pill: resolvedPill,
                ...(effectiveFilePath ? { filePath: effectiveFilePath } : {}),
              },
            ].slice(-5)
        : state.openDocTabs
      return {
        ...pathPatch,
        rightCollapsed: false,
        rightMode: "document",
        activeRightTab: tab,
        activeDocPill: resolvedPill,
        openDocTabs: nextTabs,
      }
    })
  },

  openCodeFile: (file, line = null) => {
    set((state) => ({
      rightCollapsed: false,
      rightMode: "document",
      activeRightTab: "code",
      activeDocPill: file,
      activeCodeFile: file,
      activeCodeLine: line,
      openDocTabs: state.openDocTabs.some((t) => t.pill === file)
        ? state.openDocTabs.map((t) =>
            t.pill === file ? { ...t, filePath: file } : t
          )
        : [
            ...state.openDocTabs,
            { tab: "code" as RightTabId, pill: file, filePath: file },
          ].slice(-5),
    }))
  },

  openDiffFile: (filePath, sessionId) => {
    const pill = DEFAULT_TAB_PILLS.diff ?? "Changes"
    set((state) => ({
      rightCollapsed: false,
      rightMode: "document",
      activeRightTab: "diff",
      activeDocPill: pill,
      selectedDiffFilePath: filePath,
      activeSessionId: sessionId ?? state.activeSessionId,
      openDocTabs: state.openDocTabs.some(
        (t) => t.tab === "diff" && t.pill === pill
      )
        ? state.openDocTabs
        : [
            ...state.openDocTabs,
            { tab: "diff" as RightTabId, pill },
          ].slice(-5),
    }))
  },

  setSessionFileChanges: (sessionId, snapshot) => {
    if (!sessionId) return
    set((state) => ({
      sessionFileChangesBySession: {
        ...state.sessionFileChangesBySession,
        [sessionId]: snapshot,
      },
    }))
  },

  setSessionTodos: (sessionId, todos) => {
    if (!sessionId) return
    set((state) => ({
      sessionTodosBySession: {
        ...state.sessionTodosBySession,
        [sessionId]: todos,
      },
    }))
  },

  setSessionSwarmSnapshot: (sessionId, snapshot, source = "poll") => {
    if (!sessionId) return
    set((state) => {
      const open = state.pendingPermissionsBySession[sessionId] ?? []
      const askedBefore = Date.now() - AGENT_SNAPSHOT_LAG_MS
      const agents = open.length > 0 ? [...(snapshot?.agents ?? []), ...endedAgents()] : []
      const waiting = open.filter(
        (item) => (item.askedAtMs ?? 0) > askedBefore || !hasAgentEnded(item, agents)
      )
      // Only pushes know how full the context of an agent is and whether it is silent.
      const runtime =
        snapshot?.runtime ??
        state.sessionSwarmSnapshotBySession[sessionId]?.runtime
      return {
        sessionSwarmSnapshotBySession: upsertBoundedSessionRecord(
          state.sessionSwarmSnapshotBySession,
          sessionId,
          snapshot && runtime ? { ...snapshot, runtime } : snapshot
        ),
        ...(source === "push" ? { swarmPushSeq: state.swarmPushSeq + 1 } : {}),
        ...(waiting.length < open.length
          ? withPendingPermissions(state, sessionId, waiting)
          : {}),
      }
    })
  },

  pushSessionSwarmMessage: (sessionId, message) => {
    if (!sessionId) return
    set((state) => {
      const existing = state.sessionSwarmPushMessagesBySession[sessionId] ?? []
      if (existing.some((item) => item.id === message.id)) {
        return state
      }
      const nextMessages = [...existing, message].slice(
        -MAX_SWARM_PUSH_MESSAGES_PER_SESSION
      )
      return {
        sessionSwarmPushMessagesBySession: upsertBoundedSessionRecord(
          state.sessionSwarmPushMessagesBySession,
          sessionId,
          nextMessages
        ),
        swarmPushSeq: state.swarmPushSeq + 1,
      }
    })
  },

  setSessionTokenUsage: (sessionId, usage) => {
    if (!sessionId) return
    set((state) => ({
      sessionTokenUsageBySession: {
        ...state.sessionTokenUsageBySession,
        [sessionId]: usage,
      },
    }))
  },

  setSessionModelInfo: (sessionId, info) => {
    if (!sessionId) return
    set((state) => ({
      sessionModelInfoBySession: {
        ...state.sessionModelInfoBySession,
        [sessionId]: info,
      },
    }))
  },

  setSelectedDiffFilePath: (selectedDiffFilePath) => {
    set({ selectedDiffFilePath })
  },

  openDocPreview: (kind, pillLabel, filePath) => {
    const tabMap: Record<DocPreviewKind, RightTabId> = {
      code: "code",
      excel: "excel",
      word: "word",
      markdown: "markdown",
      browser: "browser",
      terminal: "terminal",
      diff: "diff",
      files: "files",
      slide: "slide",
      diagram: "diagram",
      video: "video",
      audio: "audio",
      image: "image",
      pdf: "pdf",
      data: "data",
      notebook: "notebook",
    }
    const targetTab = tabMap[kind]
    set((state) => {
      const existingTab = state.openDocTabs.find(
        (t) => t.pill === pillLabel && t.tab === targetTab
      )
      const effectivePath = filePath?.trim() || existingTab?.filePath?.trim()
      const pathPatch: Partial<AppStoreState> = {}
      if (kind === "code") {
        pathPatch.activeCodeFile = effectivePath || pillLabel
      } else if (effectivePath) {
        if (kind === "excel") pathPatch.activeExcelFilePath = effectivePath
        else if (kind === "word") pathPatch.activeWordFilePath = effectivePath
        else if (kind === "slide") pathPatch.activeSlideFilePath = effectivePath
        else if (kind === "markdown")
          pathPatch.activeMarkdownFilePath = effectivePath
        else if (
          kind === "video" ||
          kind === "audio" ||
          kind === "image" ||
          kind === "pdf"
        ) {
          pathPatch.activeMediaFilePath = effectivePath
          if (kind === "image") pathPatch.activeImageDataUrl = null
        } else if (kind === "data") pathPatch.activeDataFilePath = effectivePath
        else if (kind === "notebook")
          pathPatch.activeNotebookFilePath = effectivePath
      }
      return {
        ...pathPatch,
        rightCollapsed: false,
        rightMode: "document",
        activeRightTab: targetTab,
        activeDocPill: pillLabel,
        openDocTabs: existingTab
          ? state.openDocTabs.map((t) =>
              t.pill === pillLabel && t.tab === targetTab && effectivePath
                ? { ...t, filePath: effectivePath }
                : t
            )
          : [
              ...state.openDocTabs,
              {
                tab: targetTab,
                pill: pillLabel,
                ...(effectivePath ? { filePath: effectivePath } : {}),
              },
            ].slice(-5),
      }
    })
  },

  openInAppBrowser: (rawUrl) => {
    const url = toOpenableLocalUrl(rawUrl)
    set((state) => ({
      browserTarget: { url, seq: (state.browserTarget?.seq ?? 0) + 1 },
    }))
    get().openDocPreview("browser", "Browser")
  },

  setBrowserLocation: (url) => {
    set((state) => ({
      browserTarget: url
        ? { url, seq: state.browserTarget?.seq ?? 0 }
        : null,
    }))
  },

  closeDocTab: (pill) => {
    set((state) => {
      const closedTab = state.openDocTabs.find((t) => t.pill === pill)
      const closingSwarm = closedTab?.tab === "swarm"
      const swarmPatch = closingSwarm
        ? {
            swarmTab: { ...state.swarmTab, open: false, focusAgentId: undefined },
            swarmTabTurnActivity: null,
            dismissedSwarmRunKey:
              state.swarmTab.runKey ?? state.dismissedSwarmRunKey,
          }
        : {}
      const remaining = state.openDocTabs.filter((t) => t.pill !== pill)
      if (remaining.length === 0 || state.activeDocPill === pill) {
        const fallback = remaining[remaining.length - 1]
        if (!fallback) {
          return {
            ...swarmPatch,
            openDocTabs: [],
            rightMode: "context",
            activeRightTab: "overview",
            activeDocPill: null,
            fullView: false,
          }
        }
        const pathPatch: Partial<AppStoreState> = {}
        if (fallback.filePath) {
          if (fallback.tab === "excel")
            pathPatch.activeExcelFilePath = fallback.filePath
          else if (fallback.tab === "word")
            pathPatch.activeWordFilePath = fallback.filePath
          else if (fallback.tab === "slide")
            pathPatch.activeSlideFilePath = fallback.filePath
          else if (fallback.tab === "markdown")
            pathPatch.activeMarkdownFilePath = fallback.filePath
          else if (
            fallback.tab === "video" ||
            fallback.tab === "audio" ||
            fallback.tab === "image" ||
            fallback.tab === "pdf"
          ) {
            pathPatch.activeMediaFilePath = fallback.filePath
            if (fallback.tab === "image") pathPatch.activeImageDataUrl = null
          } else if (fallback.tab === "data")
            pathPatch.activeDataFilePath = fallback.filePath
          else if (fallback.tab === "notebook")
            pathPatch.activeNotebookFilePath = fallback.filePath
          else if (fallback.tab === "code")
            pathPatch.activeCodeFile = fallback.filePath
        }
        return {
          ...swarmPatch,
          ...pathPatch,
          openDocTabs: remaining,
          activeRightTab: fallback.tab,
          activeDocPill: fallback.pill,
        }
      }
      return { ...swarmPatch, openDocTabs: remaining }
    })
  },

  closeDocumentToContext: () => {
    set((state) => {
      const closingSwarm = state.activeRightTab === "swarm"
      return {
        rightMode: "context",
        activeRightTab: "overview",
        activeDocPill: null,
        fullView: false,
        chatCollapsedByRight: false,
        ...(closingSwarm
          ? {
              swarmTab: { ...state.swarmTab, open: false, focusAgentId: undefined },
              swarmTabTurnActivity: null,
              dismissedSwarmRunKey:
                state.swarmTab.runKey ?? state.dismissedSwarmRunKey,
              openDocTabs: state.openDocTabs.filter((t) => t.tab !== "swarm"),
            }
          : {}),
      }
    })
  },

  setFullView: (fullView) => {
    set((state) => ({
      fullView,
      rightCollapsed: fullView ? false : state.rightCollapsed,
    }))
  },

  setKeepAwake: (keepAwake) => {
    set({ keepAwake })
  },

  setSideChatOpen: (sideChatOpen) => {
    set({ sideChatOpen })
  },

  toggleSideChat: () => {
    set((state) => ({ sideChatOpen: !state.sideChatOpen }))
  },

  setRightWidthPx: (rightWidthPx) => {
    set({ rightWidthPx })
  },

  setChatCollapsedByRight: (chatCollapsedByRight) => {
    set({ chatCollapsedByRight })
  },

  setGettingStartedHidden: (gettingStartedHidden) => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(
          "rayu-getting-started-hidden",
          gettingStartedHidden ? "true" : "false"
        )
      } catch {
        // ignore storage errors
      }
    }
    set({ gettingStartedHidden })
  },

  setOpenFilesActiveFile: (openFilesActiveFile) => {
    set({ openFilesActiveFile })
  },

  setSlideDeck: (slideDeck) => {
    set((state) => ({
      slideDeck,
      slideDeckVersion: state.slideDeckVersion + 1,
      activeSlideFilePath: slideDeck?.filePath ?? null,
    }))
  },

  setActiveSlideFilePath: (activeSlideFilePath) => {
    set({ activeSlideFilePath })
  },

  openSlideFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Slide"
    set({ activeSlideFilePath: clean || null })
    get().openDocPreview("slide", base, clean || undefined)
  },

  setLiveExcelWorkbook: (liveExcelWorkbook) => {
    set((state) => ({
      liveExcelWorkbook,
      liveExcelWorkbookVersion: state.liveExcelWorkbookVersion + 1,
      activeExcelFilePath: liveExcelWorkbook?.filePath ?? null,
    }))
  },

  setActiveExcelFilePath: (activeExcelFilePath) => {
    set({ activeExcelFilePath })
  },

  openExcelFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Excel"
    set({ activeExcelFilePath: clean || null })
    get().openDocPreview("excel", base, clean || undefined)
  },

  setLiveWordDocument: (liveWordDocument) => {
    set((state) => ({
      liveWordDocument,
      liveWordDocumentVersion: state.liveWordDocumentVersion + 1,
      activeWordFilePath: liveWordDocument?.filePath ?? null,
    }))
  },

  setActiveWordFilePath: (activeWordFilePath) => {
    set({ activeWordFilePath })
  },

  openWordFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Document"
    set({ activeWordFilePath: clean || null })
    get().openDocPreview("word", base, clean || undefined)
  },

  openMarkdownFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Markdown"
    set({ activeMarkdownFilePath: clean || null })
    get().openDocPreview("markdown", base, clean || undefined)
  },

  openVideoFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Video"
    set({ activeMediaFilePath: clean || null })
    get().openDocPreview("video", base, clean || undefined)
  },

  openAudioFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Audio"
    set({ activeMediaFilePath: clean || null })
    get().openDocPreview("audio", base, clean || undefined)
  },

  openImageFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Image"
    set({ activeMediaFilePath: clean || null, activeImageDataUrl: null })
    get().openDocPreview("image", base, clean || undefined)
  },

  openImageDataUrl: (dataUrl, pillLabel) => {
    const base = pillLabel?.trim() || "Attached image"
    set({ activeMediaFilePath: null, activeImageDataUrl: dataUrl })
    get().openDocPreview("image", base)
  },

  openPdfFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "PDF"
    set({ activeMediaFilePath: clean || null })
    get().openDocPreview("pdf", base, clean || undefined)
  },

  openDataFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Data"
    set({ activeDataFilePath: clean || null })
    get().openDocPreview("data", base, clean || undefined)
  },

  openNotebookFile: (filePath, pillLabel) => {
    const clean = filePath.trim()
    const base = pillLabel?.trim() || clean.split(/[\\/]/).pop() || "Notebook"
    set({ activeNotebookFilePath: clean || null })
    get().openDocPreview("notebook", base, clean || undefined)
  },

  setActiveSlideIndex: (activeSlideIndex) => {
    set((state) => {
      if (!state.slideDeck || state.slideDeck.slides.length === 0) return state
      return {
        slideDeck: {
          ...state.slideDeck,
          activeSlideIndex: Math.max(
            0,
            Math.min(activeSlideIndex, state.slideDeck.slides.length - 1)
          ),
        },
      }
    })
  },

  updateSlide: (slideId, patch) => {
    set((state) => {
      if (!state.slideDeck) return state
      return {
        slideDeck: {
          ...state.slideDeck,
          slides: state.slideDeck.slides.map((s) =>
            s.id === slideId ? { ...s, ...patch } : s
          ),
        },
      }
    })
  },

  addSlide: (partial) => {
    set((state) => {
      const baseDeck: SlideDeckState = state.slideDeck ?? {
        title: partial?.title ?? "Untitled Presentation",
        templateName: "Custom Deck",
        activeSlideIndex: 0,
        slides: [],
      }
      const nextNum = baseDeck.slides.length + 1
      const newSlide: SlideItem = {
        id: `slide_${Date.now()}`,
        kicker: partial?.kicker ?? `${baseDeck.templateName} · Slide ${nextNum}`,
        title: partial?.title ?? `Slide ${nextNum} Title`,
        subtitle: partial?.subtitle ?? "",
        body:
          partial?.body ??
          "Click any text on this slide or use Request edits to customize the layout and key takeaways.",
        bullets: partial?.bullets,
        metrics: partial?.metrics,
        notes: partial?.notes ?? "Speaker notes for this slide.",
        layout: partial?.layout ?? "cover",
      }
      const nextSlides = [...baseDeck.slides, newSlide]
      return {
        slideDeck: {
          ...baseDeck,
          slides: nextSlides,
          activeSlideIndex: nextSlides.length - 1,
        },
      }
    })
  },

  openDiagramPreview: (source, title) => {
    const pill = title?.trim() || "Flowchart"
    set((state) => ({
      rightCollapsed: false,
      rightMode: "document",
      activeRightTab: "diagram",
      activeDocPill: pill,
      activeDiagram: {
        title: pill,
        source,
      },
      openDocTabs: state.openDocTabs.some((t) => t.pill === pill)
        ? state.openDocTabs
        : [
            ...state.openDocTabs,
            { tab: "diagram" as RightTabId, pill },
          ].slice(-5),
    }))
  },

  setActiveDiagramSource: (source) => {
    set((state) => ({
      activeDiagram: {
        ...state.activeDiagram,
        source,
      },
    }))
  },

  openSwarmTab: (options) => {
    const state = get()
    const nextMode = options?.mode ?? state.swarmTab.mode ?? "split"
    const pillLabel = options?.label?.trim() || "Swarm"
    const nextSessionId =
      options?.sessionId ?? state.activeSessionId ?? state.swarmTab.sessionId
    const sessionChanged =
      Boolean(nextSessionId) &&
      Boolean(state.swarmTab.sessionId) &&
      nextSessionId !== state.swarmTab.sessionId
    const nextFocusSeq = options?.focusAgentId
      ? (state.swarmTab.focusSeq ?? 0) + 1
      : (state.swarmTab.focusSeq ?? 0)
    const nextSwarmTab: SwarmTabState = {
      ...state.swarmTab,
      open: true,
      mode: nextMode,
      swarmId: options?.swarmId ?? state.swarmTab.swarmId,
      sessionId: nextSessionId,
      focusAgentId: options?.focusAgentId,
      focusSeq: nextFocusSeq,
      label: pillLabel,
      runKey:
        options?.runKey !== undefined ? options.runKey : state.swarmTab.runKey,
    }
    const nextTurnActivity =
      options?.activity !== undefined
        ? options.activity
        : sessionChanged
          ? null
          : state.swarmTabTurnActivity

    if (nextMode === "tab") {
      set((prev) => ({
        swarmTab: nextSwarmTab,
        swarmTabTurnActivity: nextTurnActivity,
        activeWorkspaceTab: "swarm",
        activeRoute:
          prev.activeRoute === "home" || prev.activeRoute === "workspace"
            ? prev.activeRoute
            : "workspace",
        ...(prev.activeRightTab === "swarm"
          ? {
              rightCollapsed: true,
              rightMode: "context" as RightPaneMode,
              activeRightTab: "overview" as RightTabId,
              activeDocPill: null,
            }
          : {}),
      }))
      return
    }

    set((prev) => ({
      swarmTab: nextSwarmTab,
      swarmTabTurnActivity: nextTurnActivity,
      activeWorkspaceTab: "chat",
      rightCollapsed: false,
      rightMode: "document",
      activeRightTab: "swarm",
      activeDocPill: pillLabel,
      openDocTabs: prev.openDocTabs.some((t) => t.tab === "swarm")
        ? prev.openDocTabs.map((t) =>
            t.tab === "swarm" ? { ...t, pill: pillLabel } : t
          )
        : [
            ...prev.openDocTabs,
            { tab: "swarm" as RightTabId, pill: pillLabel },
          ].slice(-5),
    }))
  },

  closeSwarmTab: (dismissRunKey) => {
    set((state) => {
      const keyToDismiss =
        dismissRunKey !== undefined ? dismissRunKey : state.swarmTab.runKey
      const closingRightSwarm = state.activeRightTab === "swarm"
      return {
        swarmTab: { ...state.swarmTab, open: false, focusAgentId: undefined },
        swarmTabTurnActivity: null,
        activeWorkspaceTab: "chat",
        dismissedSwarmRunKey: keyToDismiss ?? state.dismissedSwarmRunKey,
        openDocTabs: state.openDocTabs.filter((t) => t.tab !== "swarm"),
        ...(closingRightSwarm
          ? {
              rightCollapsed: true,
              rightMode: "context" as RightPaneMode,
              activeRightTab: "overview" as RightTabId,
              activeDocPill: null,
              fullView: false,
              chatCollapsedByRight: false,
            }
          : {}),
      }
    })
  },

  keepSwarmOfChat: (sessionId, activity) => {
    set((state) =>
      state.swarmTab.open
        ? state
        : {
            swarmTab: {
              ...state.swarmTab,
              sessionId,
              swarmId: activity.swarmId,
              focusAgentId: undefined,
            },
            swarmTabTurnActivity: activity,
          }
    )
  },

  focusSwarmAgent: (focusAgentId) => {
    set(({ swarmTab }) => ({
      swarmTab: { ...swarmTab, focusAgentId, focusSeq: (swarmTab.focusSeq ?? 0) + 1 },
    }))
  },

  requestSwarmAgent: () => {
    set(({ swarmTab }) => ({
      swarmTab: { ...swarmTab, addSeq: (swarmTab.addSeq ?? 0) + 1 },
    }))
  },

  setSwarmTabTurnActivity: (sessionId, activity) => {
    set((state) => {
      // Without a tab, the Swarm page can still show what this chat has left.
      if (!state.swarmTab.open && !state.swarmTabTurnActivity) return state
      if (state.swarmTab.sessionId && state.swarmTab.sessionId !== sessionId) {
        return state
      }
      if (state.swarmTabTurnActivity === activity) return state
      return {
        swarmTabTurnActivity: activity,
      }
    })
  },

  setSwarmTabMode: (mode) => {
    const state = get()
    const current = state.swarmTab
    state.openSwarmTab({
      swarmId: current.swarmId,
      sessionId: current.sessionId,
      label: current.label,
      runKey: current.runKey,
      activity: state.swarmTabTurnActivity,
      mode,
    })
  },

  setActiveWorkspaceTab: (activeWorkspaceTab) => {
    set({ activeWorkspaceTab })
  },

  setAutoOpenSwarmTab: (autoOpenSwarmTab) => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(
          "rayu-swarm-auto-open",
          String(autoOpenSwarmTab)
        )
      } catch {
        // Still apply preference in memory
      }
    }
    set({ autoOpenSwarmTab })
  },
}))

const VALID_ROUTES = new Set<AppRoute>([
  "home",
  "workspace",
  "swarm",
  "agents",
  "automations",
  "plugins",
  "changes",
  "telegram",
  "settings",
])

const VALID_TABS = new Set<RightTabId>([
  "overview",
  "terminal",
  "diff",
  "browser",
  "files",
  "code",
  "excel",
  "word",
  "markdown",
  "slide",
  "diagram",
  "video",
  "audio",
  "image",
  "pdf",
  "data",
  "notebook",
  "swarm",
])

export function applyUrlQueryParamsToStore(search?: string): void {
  const queryString =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : ""
  if (!queryString) return

  const params = new URLSearchParams(queryString)
  const store = useAppStore.getState()

  const themeParam = params.get("theme")
  if (themeParam === "dark" || themeParam === "light") {
    store.setTheme(themeParam)
  }

  const accentParam = params.get("accent")
  if (accentParam === "green" || accentParam === "blue") {
    store.setAccent(accentParam)
  }

  const routeParam = params.get("route") as AppRoute | null
  const sessionParam = params.get("session")
  const tabParam = params.get("tab")

  if (routeParam && VALID_ROUTES.has(routeParam)) {
    if (routeParam === "workspace") {
      const defaultSession =
        sessionParam ??
        (IS_TEST_ENV
          ? tabParam === "excel"
            ? "ses_q4_excel"
            : "ses_retire_cache"
          : store.activeSessionId)
      useAppStore.setState({
        activeRoute: "workspace",
        activeSessionId: defaultSession,
      })
    } else {
      useAppStore.setState({
        activeRoute: routeParam,
        activeSessionId:
          sessionParam !== null ? sessionParam : store.activeSessionId,
      })
    }
  } else if (sessionParam) {
    store.setActiveSession(sessionParam)
  }

  if (tabParam === "context" || tabParam === "overview") {
    store.openRightTab("overview", null)
  } else if (tabParam && VALID_TABS.has(tabParam as RightTabId)) {
    const rightTab = tabParam as RightTabId
    const pillParam = params.get("pill")
    if (rightTab === "code") {
      const fileParam =
        params.get("file") ?? pillParam ?? (IS_TEST_ENV ? "lookup.rs" : "")
      const lineParam = params.get("line")
      if (fileParam) {
        store.openCodeFile(
          fileParam,
          lineParam !== null ? Number(lineParam) : null
        )
      }
    } else if (rightTab === "diff") {
      const fileParam = params.get("file")
      if (fileParam) {
        store.openDiffFile(fileParam, sessionParam ?? undefined)
      } else {
        store.openRightTab(
          rightTab,
          pillParam !== null ? pillParam : DEFAULT_TAB_PILLS[rightTab]
        )
      }
    } else {
      store.openRightTab(
        rightTab,
        pillParam !== null ? pillParam : DEFAULT_TAB_PILLS[rightTab]
      )
    }
  } else if (params.has("file")) {
    const fileParam = params.get("file")
    const lineParam = params.get("line")
    if (fileParam) {
      store.openCodeFile(
        fileParam,
        lineParam !== null ? Number(lineParam) : null
      )
    }
  }

  const fullviewParam = params.get("fullview")
  if (fullviewParam === "1" || fullviewParam === "true") {
    store.setFullView(true)
  } else if (fullviewParam === "0" || fullviewParam === "false") {
    store.setFullView(false)
  }

  const leftCollapsedParam = params.get("leftCollapsed")
  if (leftCollapsedParam === "1" || leftCollapsedParam === "true") {
    store.setLeftCollapsed(true)
  }

  const rightCollapsedParam = params.get("rightCollapsed")
  if (rightCollapsedParam === "1" || rightCollapsedParam === "true") {
    store.setRightCollapsed(true)
  }
}

if (typeof window !== "undefined" && window.location.search) {
  applyUrlQueryParamsToStore(window.location.search)
}

