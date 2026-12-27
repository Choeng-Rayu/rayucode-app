import { readSwarmSnapshot } from "@rayu-dev/rayucode-message-ui/swarm";
import {
  createOrReuseDraft,
  normalizeLiveSwarmPushMessage,
  type ProvisionalDraftSession,
  type SwarmActivityModel,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";
import { create } from "zustand";
import { isAgentPermission } from "../../../../electron/shared/agent-permissions.js";
import type {
  AccentPreference,
  AccountStatusView,
  AppRoute,
  BackgroundProcessView,
  CacheTtl,
  ChatInfoView,
  ComposerInjectionPayload,
  DaemonStatusView,
  DensityPreference,
  EditorSelectionView,
  EffortLevel,
  FileChangesSnapshotView,
  HostToWebviewMessage,
  ImageAttachmentView,
  OpenLocation,
  PendingPermissionView,
  PermissionModeId,
  ServiceTier,
  SessionSummaryView,
  SurfaceKind,
  SwarmStatusView,
  ThemePreference,
  TodoItemView,
  WorkbenchPreferences,
  WorkspaceFolderView,
  WorkspaceLedgerView,
} from "@shared/vscodeProtocol";

import type { PendingPermissionRequest } from "./harness-adapter";
import { setMediaBaseUri } from "./media-url";
import { getWebviewState, postToHost, setWebviewState } from "./rpc-client";
import { isSwarmOf } from "./swarm-owner";

export type {
  AccentPreference,
  AppRoute,
  ComposerInjectionPayload,
  DensityPreference,
  OpenLocation,
  SurfaceKind,
  ThemePreference,
  WorkbenchPreferences,
};

export type ResolvedThemePolarity = "dark" | "light";

export interface NavHistoryEntry {
  route: AppRoute;
  sessionId: string | null;
  sessionTitle: string | null;
  settingsSection?: string;
}

export function normalizeRouteTarget(
  route: AppRoute,
  activeSessionId: string | null,
): { route: AppRoute; settingsSection?: string } {
  if (
    route === "agents" ||
    route === "swarm" ||
    route === "automations" ||
    route === "remote"
  ) {
    return { route: "settings", settingsSection: route };
  }
  if (route === "changes") {
    return { route: activeSessionId ? "workspace" : "home" };
  }
  return { route };
}

export function makeTurnDurationKey(
  turnIndex: number,
  userPrompt: string,
): string {
  const normalized = userPrompt.trim().replace(/\s+/g, " ").slice(0, 120);
  return `${turnIndex}:${normalized}`;
}

export interface OptimisticUserTurn {
  id: string;
  sessionId: string;
  prompt: string;
  refFiles?: string;
  images?: Array<{ name: string; dataUrl: string }>;
  createdAtMs: number;
  baseHistoryTurnCount?: number;
}

export type MidTurnSendMode = "steer" | "queue";

export interface SessionComposerPrefs {
  modelId?: string;
  modelLabel?: string;
  apiMethod?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionModeId;
  serviceTier?: ServiceTier;
  cacheTtl?: CacheTtl;
}

export interface ModelAccessPromptState {
  modelCode: string;
  modelLabel?: string;
  accessStatus: string;
  requestUrl?: string;
  policyTitle?: string;
  policyVersion?: number;
  message?: string;
  sessionId?: string;
}

export interface MidTurnMessageItem {
  id: string;
  sessionId: string;
  mode: MidTurnSendMode;
  text: string;
  createdAtMs: number;
  workingDir?: string;
  images?: ImageAttachmentView[];
  editorSelection?: EditorSelectionView | null;
  modelSpec?: string;
  apiMethod?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionModeId;
  serviceTier?: ServiceTier;
  cacheTtl?: CacheTtl;
}

export interface AppStoreState {
  // Surface & navigation
  surface: SurfaceKind;
  route: AppRoute;
  activeRoute: AppRoute;
  activeSettingsSection: string;
  navHistory: NavHistoryEntry[];
  navHistoryIndex: number;

  // Appearance & Workbench
  theme: ThemePreference;
  resolvedTheme: ResolvedThemePolarity;
  accent: AccentPreference;
  density: DensityPreference;
  reduceMotion: boolean;
  highContrast: boolean;
  workbench: WorkbenchPreferences;

  // Sessions & workspace
  activeSessionId: string | null;
  activeSessionTitle: string | null;
  /** What the host knows about the open chat, once it has told. */
  activeChat: ChatInfoView | null;
  activeProjectPath: string | null;
  workspaces: WorkspaceFolderView[];
  workspaceLedger: WorkspaceLedgerView | null;
  activeDraft: ProvisionalDraftSession | null;
  editorSelection: EditorSelectionView | null;
  pendingComposerInjection: ComposerInjectionPayload | null;

  // Shell chrome & drawers
  sidebarCollapsed: boolean;
  mobileSidebarOpen: boolean;
  backgroundDrawerOpen: boolean;
  agentMapOpen: boolean;
  backgroundTasks: BackgroundProcessView[];
  activeSwarm: SwarmStatusView | null;
  activeSwarmRaw: Record<string, unknown> | null;
  activeSwarmRawUpdatedAtMs: number;
  swarmFocus: {
    swarmId?: string;
    sessionId?: string;
    focusAgentId?: string;
    focusSeq?: number;
    turnActivity?: SwarmActivityModel | null;
  } | null;
  autoOpenSwarmTab: boolean;
  dismissedSwarmRunKey: string | null;
  sessionSwarmSnapshotBySession: Record<string, SwarmActivityModel | null>;
  sessionSwarmPushMessagesBySession: Record<string, SwarmDialogueMessage[]>;
  fileChangesBySession: Record<string, FileChangesSnapshotView>;
  todosBySession: Record<string, TodoItemView[]>;
  turnDurationsBySession: Record<string, Record<string, string>>;

  // Daemon, Auth & Notifications
  daemonStatus: DaemonStatusView;
  capabilities: string[];
  accountStatus: AccountStatusView | null;
  authLoaded: boolean;
  authBypassed: boolean;
  authDialogOpen: boolean;
  modelAccessPrompt: ModelAccessPromptState | null;
  pendingPermission: PendingPermissionRequest | null;
  pendingPermissionBySession: Record<string, PendingPermissionRequest | null>;
  pendingPermissionsBySession: Record<string, PendingPermissionRequest[]>;
  defaultPermissionMode: PermissionModeId;
  isStreamActive: boolean;
  keepAwake: boolean;
  unreadNotifications: number;
  pendingUserTurn: OptimisticUserTurn | null;
  composerDrafts: Record<string, string>;
  draftSubagentModels: Record<string, string>;
  draftSubagentEfforts: Record<string, string>;
  sessionPrefsBySession: Record<string, SessionComposerPrefs>;
  pendingSessionPrefsBySession: Record<string, SessionComposerPrefs>;
  midTurnSendMode: MidTurnSendMode;
  midTurnMessagesBySession: Record<string, MidTurnMessageItem[]>;
  pausedQueueSessions: Record<string, boolean>;
  sessionSearchFocusNonce: number;
  composerFocusNonce: number;

  // Actions
  setSurface: (surface: SurfaceKind) => void;
  setTheme: (theme: ThemePreference, syncHost?: boolean) => void;
  setResolvedTheme: (polarity: ResolvedThemePolarity) => void;
  setHighContrast: (hc: boolean) => void;
  cycleTheme: () => void;
  setAccent: (accent: AccentPreference, syncHost?: boolean) => void;
  toggleAccent: () => void;
  setDensity: (density: DensityPreference, syncHost?: boolean) => void;
  setReduceMotion: (reduce: boolean, syncHost?: boolean) => void;
  setWorkbench: (
    patch: Partial<WorkbenchPreferences>,
    syncHost?: boolean,
  ) => void;

  setRoute: (route: AppRoute) => void;
  setActiveRoute: (route: AppRoute) => void;
  setActiveSettingsSection: (section: string) => void;
  openSettingsSection: (section: string) => void;
  setActiveSession: (sessionId: string | null, title?: string | null) => void;
  /** Opens another chat: here, or in a tab of its own when this is the tab of a chat. */
  openChat: (sessionId: string, title?: string | null) => void;
  setActiveSessionTitle: (title: string | null) => void;
  setActiveProjectPath: (path: string | null) => void;
  setWorkspaces: (workspaces: WorkspaceFolderView[]) => void;
  setWorkspaceLedger: (ledger: WorkspaceLedgerView | null) => void;
  openNewChatDraft: (target?: {
    workingDir?: string | null;
    workspaceId?: string | null;
    model?: string;
    reasoningEffort?: string;
    permissionMode?: string;
  }) => ProvisionalDraftSession;
  updateActiveDraft: (
    patch: Partial<
      Pick<
        ProvisionalDraftSession,
        "workingDir" | "workspaceId" | "model" | "reasoningEffort" | "permissionMode"
      >
    >,
  ) => void;
  clearActiveDraft: () => void;
  setEditorSelection: (selection: EditorSelectionView | null) => void;
  queueComposerInjection: (injection: ComposerInjectionPayload) => void;
  consumeComposerInjection: (id: string) => void;
  setComposerDraft: (key: string, value: string) => void;
  setDraftSubagentModel: (key: string, model: string) => void;
  clearDraftSubagentModel: (key: string) => void;
  setDraftSubagentEffort: (key: string, effort: string) => void;
  clearDraftSubagentEffort: (key: string) => void;
  setSessionPrefs: (
    sessionId: string,
    patch: Partial<SessionComposerPrefs>,
  ) => void;
  clearSessionPrefField: (
    sessionId: string,
    field: keyof SessionComposerPrefs,
  ) => void;
  setPendingSessionPrefs: (
    sessionId: string,
    patch: Partial<SessionComposerPrefs> | null,
    replace?: boolean,
  ) => void;
  clearPendingSessionPrefs: (
    sessionId: string,
    field?: keyof SessionComposerPrefs,
  ) => void;
  seedSessionPrefsFromSummary: (
    summary: Pick<
      SessionSummaryView,
      | "sessionId"
      | "model"
      | "effort"
      | "permissionMode"
      | "serviceTier"
      | "cacheTtl"
    >,
  ) => void;
  goBack: () => void;
  goForward: () => void;

  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setBackgroundDrawerOpen: (open: boolean) => void;
  toggleBackgroundDrawer: () => void;
  setAgentMapOpen: (open: boolean) => void;
  setBackgroundTasks: (tasks: BackgroundProcessView[]) => void;
  setActiveSwarm: (swarm: SwarmStatusView | null) => void;
  setSwarmFocus: (
    focus: {
      swarmId?: string;
      sessionId?: string;
      focusAgentId?: string;
      focusSeq?: number;
      turnActivity?: SwarmActivityModel | null;
    } | null,
  ) => void;
  setAutoOpenSwarmTab: (enabled: boolean) => void;
  setDismissedSwarmRunKey: (runKey: string | null) => void;
  setSessionSwarmSnapshot: (
    sessionId: string,
    snapshot: SwarmActivityModel | null,
  ) => void;
  pushSessionSwarmMessage: (
    sessionId: string,
    message: SwarmDialogueMessage,
  ) => void;
  setFileChangesSnapshot: (
    sessionId: string,
    snapshot: FileChangesSnapshotView,
  ) => void;
  setSessionTodos: (sessionId: string, todos: TodoItemView[]) => void;
  recordTurnDuration: (
    sessionId: string,
    key: string,
    workedDuration: string,
  ) => void;

  setDaemonStatus: (status: DaemonStatusView) => void;
  setAccountStatus: (status: AccountStatusView | null) => void;
  setAuthLoaded: (loaded: boolean) => void;
  setAuthBypassed: (bypassed: boolean) => void;
  setAuthDialogOpen: (open: boolean) => void;
  openModelAccessPrompt: (prompt: ModelAccessPromptState) => void;
  clearModelAccessPrompt: () => void;
  setPendingPermission: (
    perm: PendingPermissionRequest | null,
    sessionId?: string,
  ) => void;
  clearPendingPermission: (sessionId: string, requestId?: string) => void;
  /** The turn of the main agent has ended. Its agents may still wait for answers. */
  endTurnPermissions: (sessionId: string) => void;
  setDefaultPermissionMode: (mode: PermissionModeId) => void;
  setIsStreamActive: (active: boolean) => void;
  setKeepAwake: (keepAwake: boolean) => void;
  setUnreadNotifications: (count: number) => void;
  enqueueOptimisticTurn: (turn: OptimisticUserTurn) => void;
  consumeOptimisticTurn: (id: string) => void;
  setMidTurnSendMode: (mode: MidTurnSendMode) => void;
  addMidTurnMessage: (item: MidTurnMessageItem, restoreFirst?: boolean) => void;
  removeMidTurnMessage: (sessionId: string, id: string) => void;
  updateMidTurnMessage: (
    sessionId: string,
    id: string,
    patch: Partial<MidTurnMessageItem>,
  ) => void;
  markSteersDelivered: (sessionId: string, clientIds?: string[]) => void;
  demotePendingSteersToQueue: (sessionId: string) => void;
  shiftNextQueuedMessage: (sessionId: string) => MidTurnMessageItem | null;
  setQueuePausedForSession: (sessionId: string, paused: boolean) => void;
  requestSessionSearchFocus: () => void;
  requestComposerFocus: () => void;
  applyHostMessage: (msg: HostToWebviewMessage) => void;
}

const DEFAULT_DAEMON_STATUS: DaemonStatusView = {
  state: "connecting",
  capabilities: [],
};

const DEFAULT_WORKBENCH_PREFERENCES: WorkbenchPreferences = {
  openLocation: "secondarySidebar",
  contextActionsAutoSubmit: false,
  showEditorTitleIcon: true,
};

export function detectVsCodeBodyPolarity(): {
  polarity: ResolvedThemePolarity;
  highContrast: boolean;
} {
  if (typeof document === "undefined") {
    return { polarity: "dark", highContrast: false };
  }
  const cls = document.body.classList;
  const isLight =
    cls.contains("vscode-light") || cls.contains("vscode-high-contrast-light");
  const highContrast =
    cls.contains("vscode-high-contrast") ||
    cls.contains("vscode-high-contrast-light");
  return {
    polarity: isLight ? "light" : "dark",
    highContrast,
  };
}

export function resolveThemePolarity(
  theme: ThemePreference,
): ResolvedThemePolarity {
  if (theme === "light") return "light";
  if (theme === "dark") return "dark";
  return detectVsCodeBodyPolarity().polarity;
}

export function syncThemeToDom(
  theme: ThemePreference,
  resolvedPolarity?: ResolvedThemePolarity,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const polarity = resolvedPolarity ?? resolveThemePolarity(theme);
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-resolved-theme", polarity);
  const { highContrast } = detectVsCodeBodyPolarity();
  if (highContrast) {
    root.setAttribute("data-hc", "true");
  } else {
    root.removeAttribute("data-hc");
  }
}

export function syncAccentToDom(accent: AccentPreference): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-accent", accent);
}

export function syncDensityToDom(density: DensityPreference): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-density", density);
}

export function syncReduceMotionToDom(reduceMotion: boolean): void {
  if (typeof document === "undefined") return;
  if (reduceMotion) {
    document.documentElement.setAttribute("data-reduce-motion", "true");
  } else {
    document.documentElement.removeAttribute("data-reduce-motion");
  }
}

/**
 * Watches `document.body.classList` for VS Code theme class changes
 * (`vscode-light`, `vscode-dark`, `vscode-high-contrast*`) and keeps
 * `data-theme`, `data-resolved-theme`, and `data-hc` synchronized.
 */
export function installVsCodePolarityObserver(): () => void {
  if (typeof document === "undefined") return () => {};

  const apply = () => {
    const state = useAppStore.getState();
    const { polarity, highContrast } = detectVsCodeBodyPolarity();
    const resolved =
      state.theme === "light"
        ? "light"
        : state.theme === "dark"
          ? "dark"
          : polarity;
    syncThemeToDom(state.theme, resolved);
    if (state.resolvedTheme !== resolved) {
      state.setResolvedTheme(resolved);
    }
    if (state.highContrast !== highContrast) {
      state.setHighContrast(highContrast);
    }
  };

  apply();

  if (typeof MutationObserver === "undefined") {
    return () => {};
  }

  const observer = new MutationObserver(apply);
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

function detectInitialSurface(): SurfaceKind {
  if (typeof window !== "undefined") {
    const surface = window.__RAYU_SURFACE__;
    if (
      surface === "sidebar" ||
      surface === "chatTab" ||
      surface === "swarmTab"
    ) {
      return surface;
    }
  }
  return "editorPanel";
}

function readInitialAutoOpenSwarmTab(): boolean {
  // Off unless chosen: the Swarm tab takes half of the editor.
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem("rayu-vscode-swarm-auto-open") === "true";
  } catch {
    return false;
  }
}

function readInitialSessionPrefs(): Record<string, SessionComposerPrefs> {
  try {
    const raw = getWebviewState<{
      sessionPrefsBySession?: Record<string, SessionComposerPrefs>;
    }>();
    if (
      raw &&
      typeof raw === "object" &&
      raw.sessionPrefsBySession &&
      typeof raw.sessionPrefsBySession === "object"
    ) {
      return { ...raw.sessionPrefsBySession };
    }
  } catch {
    // ignore storage read errors in test/non-webview environments
  }
  return {};
}

function readInitialTurnDurations(): Record<string, Record<string, string>> {
  try {
    const raw = getWebviewState<{
      turnDurationsBySession?: Record<string, Record<string, string>>;
    }>();
    if (
      raw &&
      typeof raw === "object" &&
      raw.turnDurationsBySession &&
      typeof raw.turnDurationsBySession === "object"
    ) {
      return { ...raw.turnDurationsBySession };
    }
  } catch {
    // ignore storage read errors in test/non-webview environments
  }
  return {};
}

/** Tabs come back with their page after VS Code reloads. */
const isRestoredSurface = (surface: SurfaceKind): boolean =>
  surface === "editorPanel" || surface === "chatTab";

/** A chat tab keeps what was typed when it moves to another window or VS Code reloads. */
function readInitialDrafts(): Record<string, string> {
  try {
    return { ...getWebviewState<{ drafts?: Record<string, string> }>()?.drafts };
  } catch {
    return {};
  }
}

function persistWebviewStateSnapshot(state: {
  surface: SurfaceKind;
  activeRoute: AppRoute;
  activeSessionId: string | null;
  composerDrafts: Record<string, string>;
  sessionPrefsBySession: Record<string, SessionComposerPrefs>;
  turnDurationsBySession: Record<string, Record<string, string>>;
}): void {
  try {
    const prev = getWebviewState<Record<string, unknown>>();
    const base = prev && typeof prev === "object" ? prev : {};
    const hasPrefs = Object.keys(state.sessionPrefsBySession).length > 0;
    const hasDurations = Object.keys(state.turnDurationsBySession).length > 0;
    const nextState: Record<string, unknown> = {
      ...base,
      ...(state.surface === "editorPanel"
        ? {
            route: state.activeRoute,
            sessionId: state.activeSessionId ?? undefined,
          }
        : {}),
      ...(state.surface === "chatTab"
        ? {
            sessionId: state.activeSessionId ?? undefined,
            drafts: state.composerDrafts,
          }
        : {}),
    };
    if (hasPrefs) {
      nextState.sessionPrefsBySession = state.sessionPrefsBySession;
    } else {
      delete nextState.sessionPrefsBySession;
    }
    if (hasDurations) {
      nextState.turnDurationsBySession = state.turnDurationsBySession;
    } else {
      delete nextState.turnDurationsBySession;
    }
    setWebviewState(nextState);
  } catch {
    // ignore
  }
}

/** The open questions of all chats, as the host sends them. */
function toPermissionQueues(
  open: Record<string, PendingPermissionView[]> | undefined,
): {
  queues: Record<string, PendingPermissionRequest[]>;
  heads: Record<string, PendingPermissionRequest | null>;
} {
  const queues: Record<string, PendingPermissionRequest[]> = {};
  const heads: Record<string, PendingPermissionRequest | null> = {};
  for (const [sessionId, list] of Object.entries(open ?? {})) {
    if (list.length === 0) continue;
    queues[sessionId] = list.map((item) => ({
      ...item,
      sessionId: item.sessionId || sessionId,
      riskTier: item.riskTier === "hard_deny" ? "catastrophic" : item.riskTier,
    }));
    heads[sessionId] = queues[sessionId][0] ?? null;
  }
  return { queues, heads };
}

const MAX_SWARM_SESSIONS_CACHED = 6;
const MAX_SWARM_PUSH_MESSAGES_PER_SESSION = 50;

function upsertBoundedSessionRecord<T>(
  map: Record<string, T>,
  sessionId: string,
  value: T,
  maxEntries = MAX_SWARM_SESSIONS_CACHED,
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const key of Object.keys(map)) {
    if (key !== sessionId) {
      next[key] = map[key]!;
    }
  }
  next[sessionId] = value;
  const nextKeys = Object.keys(next);
  if (nextKeys.length > maxEntries) {
    const excess = nextKeys.length - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      delete next[nextKeys[i]!];
    }
  }
  return next;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  surface: detectInitialSurface(),
  route: "home",
  activeRoute: "home",
  activeSettingsSection: "account",
  navHistory: [{ route: "home", sessionId: null, sessionTitle: null }],
  navHistoryIndex: 0,

  theme: "auto",
  resolvedTheme: resolveThemePolarity("auto"),
  accent: "green",
  density: "comfortable",
  reduceMotion: false,
  highContrast: detectVsCodeBodyPolarity().highContrast,
  workbench: { ...DEFAULT_WORKBENCH_PREFERENCES },

  activeSessionId: null,
  activeSessionTitle: null,
  activeChat: null,
  activeProjectPath: null,
  workspaces: [],
  workspaceLedger: null,
  activeDraft: null,
  editorSelection: null,
  pendingComposerInjection: null,

  sidebarCollapsed: false,
  mobileSidebarOpen: false,
  backgroundDrawerOpen: false,
  agentMapOpen: false,
  backgroundTasks: [],
  activeSwarm: null,
  activeSwarmRaw: null,
  activeSwarmRawUpdatedAtMs: 0,
  swarmFocus: null,
  autoOpenSwarmTab: readInitialAutoOpenSwarmTab(),
  dismissedSwarmRunKey: null,
  sessionSwarmSnapshotBySession: {},
  sessionSwarmPushMessagesBySession: {},
  fileChangesBySession: {},
  todosBySession: {},
  turnDurationsBySession: readInitialTurnDurations(),

  daemonStatus: DEFAULT_DAEMON_STATUS,
  capabilities: [],
  accountStatus: null,
  authLoaded: false,
  authBypassed: false,
  authDialogOpen: false,
  modelAccessPrompt: null,
  pendingPermission: null,
  pendingPermissionBySession: {},
  pendingPermissionsBySession: {},
  defaultPermissionMode: "default",
  isStreamActive: false,
  keepAwake: false,
  unreadNotifications: 0,
  pendingUserTurn: null,
  composerDrafts: readInitialDrafts(),
  draftSubagentModels: {},
  draftSubagentEfforts: {},
  sessionPrefsBySession: readInitialSessionPrefs(),
  pendingSessionPrefsBySession: {},
  midTurnSendMode: "steer",
  midTurnMessagesBySession: {},
  pausedQueueSessions: {},
  sessionSearchFocusNonce: 0,
  composerFocusNonce: 0,

  setSurface: (surface) => set({ surface }),

  setTheme: (theme, syncHost = true) => {
    const resolvedTheme = resolveThemePolarity(theme);
    syncThemeToDom(theme, resolvedTheme);
    set({ theme, resolvedTheme });
    if (syncHost) {
      postToHost({ type: "rayucode.ui.setAppearance", theme });
    }
  },

  setResolvedTheme: (resolvedTheme) => set({ resolvedTheme }),

  setHighContrast: (highContrast) => set({ highContrast }),

  cycleTheme: () => {
    const order: ThemePreference[] = ["auto", "dark", "light", "vscode"];
    const current = get().theme;
    const next = order[(order.indexOf(current) + 1) % order.length];
    get().setTheme(next, true);
  },

  setAccent: (accent, syncHost = true) => {
    syncAccentToDom(accent);
    set({ accent });
    if (syncHost) {
      postToHost({ type: "rayucode.ui.setAppearance", accent });
    }
  },

  toggleAccent: () => {
    const next: AccentPreference = get().accent === "green" ? "blue" : "green";
    get().setAccent(next, true);
  },

  setDensity: (density, syncHost = true) => {
    syncDensityToDom(density);
    set({ density });
    if (syncHost) {
      postToHost({ type: "rayucode.ui.setAppearance", density });
    }
  },

  setReduceMotion: (reduceMotion, syncHost = true) => {
    syncReduceMotionToDom(reduceMotion);
    set({ reduceMotion });
    if (syncHost) {
      postToHost({ type: "rayucode.ui.setAppearance", reduceMotion });
    }
  },

  setWorkbench: (patch, syncHost = true) => {
    set((state) => ({
      workbench: {
        ...state.workbench,
        ...patch,
      },
    }));
    if (syncHost) {
      postToHost({
        type: "rayucode.ui.setWorkbench",
        ...patch,
      });
    }
  },

  setRoute: (route) => get().setActiveRoute(route),

  setActiveRoute: (rawRoute) => {
    set((state) => {
      const normalized = normalizeRouteTarget(rawRoute, state.activeSessionId);
      const nextRoute = normalized.route;
      const nextSettingsSection =
        normalized.settingsSection ??
        (nextRoute === "settings" ? state.activeSettingsSection : undefined);
      const nextEntry: NavHistoryEntry = {
        route: nextRoute,
        sessionId: nextRoute === "workspace" ? state.activeSessionId : null,
        sessionTitle:
          nextRoute === "workspace" ? state.activeSessionTitle : null,
        ...(nextSettingsSection ? { settingsSection: nextSettingsSection } : {}),
      };
      const current = state.navHistory[state.navHistoryIndex];
      const isSame =
        current &&
        current.route === nextEntry.route &&
        current.sessionId === nextEntry.sessionId &&
        current.settingsSection === nextEntry.settingsSection;
      const nextHistory = isSame
        ? state.navHistory
        : [
            ...state.navHistory.slice(0, state.navHistoryIndex + 1),
            nextEntry,
          ].slice(-50);
      return {
        route: nextRoute,
        activeRoute: nextRoute,
        ...(normalized.settingsSection
          ? { activeSettingsSection: normalized.settingsSection }
          : {}),
        navHistory: nextHistory,
        navHistoryIndex: nextHistory.length - 1,
      };
    });
    const next = get();
    if (isRestoredSurface(next.surface)) {
      persistWebviewStateSnapshot(next);
    }
  },

  setActiveSettingsSection: (activeSettingsSection) =>
    set({ activeSettingsSection }),

  openSettingsSection: (section) => {
    set((state) => {
      const nextEntry: NavHistoryEntry = {
        route: "settings",
        sessionId: null,
        sessionTitle: null,
        settingsSection: section,
      };
      const current = state.navHistory[state.navHistoryIndex];
      const isSame =
        current &&
        current.route === "settings" &&
        current.settingsSection === section;
      const nextHistory = isSame
        ? state.navHistory
        : [
            ...state.navHistory.slice(0, state.navHistoryIndex + 1),
            nextEntry,
          ].slice(-50);
      return {
        route: "settings",
        activeRoute: "settings",
        activeSettingsSection: section,
        navHistory: nextHistory,
        navHistoryIndex: nextHistory.length - 1,
      };
    });
    const next = get();
    if (isRestoredSurface(next.surface)) {
      persistWebviewStateSnapshot(next);
    }
  },

  setActiveSession: (activeSessionId, title) => {
    set((state) => {
      const resolvedRoute: AppRoute = activeSessionId ? "workspace" : "home";
      const resolvedTitle =
        activeSessionId === null
          ? null
          : title !== undefined
            ? title
            : state.activeSessionTitle;
      const nextEntry: NavHistoryEntry = {
        route: resolvedRoute,
        sessionId: activeSessionId,
        sessionTitle: resolvedTitle,
      };
      const current = state.navHistory[state.navHistoryIndex];
      const isSame =
        current &&
        current.route === nextEntry.route &&
        current.sessionId === nextEntry.sessionId;
      const nextHistory = isSame
        ? state.navHistory
        : [
            // A chat tab does not go back to another chat.
            ...(state.surface === "chatTab"
              ? []
              : state.navHistory.slice(0, state.navHistoryIndex + 1)),
            nextEntry,
          ].slice(-50);
      return {
        activeSessionId,
        activeSessionTitle: resolvedTitle,
        activeChat:
          state.activeChat?.sessionId === activeSessionId
            ? state.activeChat
            : null,
        ...(activeSessionId ? { activeDraft: null } : {}),
        route: resolvedRoute,
        activeRoute: resolvedRoute,
        navHistory: nextHistory,
        navHistoryIndex: nextHistory.length - 1,
        pendingPermission: activeSessionId
          ? (state.pendingPermissionBySession[activeSessionId] ?? null)
          : null,
        backgroundTasks: activeSessionId
          ? state.backgroundTasks.filter((t) => t.sessionId === activeSessionId)
          : [],
      };
    });
    const next = get();
    if (isRestoredSurface(next.surface)) {
      persistWebviewStateSnapshot(next);
    }
  },

  openChat: (sessionId, title) => {
    const { surface, activeSessionId, setActiveSession } = get();
    if (
      surface !== "chatTab" ||
      !activeSessionId ||
      activeSessionId === sessionId
    ) {
      setActiveSession(sessionId, title);
      return;
    }
    postToHost({
      type: "rayucode.ui.openChatTab",
      sessionId,
      ...(title ? { title: title.slice(0, 300) } : {}),
    });
  },

  setActiveSessionTitle: (activeSessionTitle) => set({ activeSessionTitle }),

  setActiveProjectPath: (activeProjectPath) => set({ activeProjectPath }),

  setWorkspaces: (workspaces) =>
    set((state) => ({
      workspaces,
      activeProjectPath:
        state.activeProjectPath ?? workspaces[0]?.path ?? null,
    })),

  setWorkspaceLedger: (workspaceLedger) =>
    set((state) => ({
      workspaceLedger,
      activeProjectPath:
        state.activeProjectPath ??
        workspaceLedger?.openFolderPaths[0] ??
        workspaceLedger?.workspaces[0]?.path ??
        null,
    })),

  openNewChatDraft: (target = {}) => {
    const state = get();
    const resolvedDir =
      target.workingDir !== undefined
        ? target.workingDir
        : state.activeProjectPath ??
          state.workspaceLedger?.openFolderPaths[0] ??
          state.workspaces[0]?.path ??
          null;
    const draft = createOrReuseDraft(state.activeDraft, {
      ...target,
      workingDir: resolvedDir,
    });
    const nextEntry: NavHistoryEntry = {
      route: "home",
      sessionId: null,
      sessionTitle: null,
    };
    const current = state.navHistory[state.navHistoryIndex];
    const isSame =
      current && current.route === "home" && current.sessionId === null;
    const nextHistory = isSame
      ? state.navHistory
      : [
          ...state.navHistory.slice(0, state.navHistoryIndex + 1),
          nextEntry,
        ].slice(-50);

    const nextDraftPrefs: SessionComposerPrefs = {
      ...(draft.model ? { modelId: draft.model } : {}),
      ...(draft.reasoningEffort
        ? { effort: draft.reasoningEffort as EffortLevel }
        : {}),
      ...(draft.permissionMode
        ? { permissionMode: draft.permissionMode as PermissionModeId }
        : {}),
    };
    const nextSessionPrefs = { ...state.sessionPrefsBySession };
    if (Object.keys(nextDraftPrefs).length > 0) {
      nextSessionPrefs.__draft__ = nextDraftPrefs;
    } else {
      delete nextSessionPrefs.__draft__;
    }

    set({
      activeDraft: draft,
      activeSessionId: null,
      activeSessionTitle: null,
      activeProjectPath: draft.workingDir ?? state.activeProjectPath,
      sessionPrefsBySession: nextSessionPrefs,
      route: "home",
      activeRoute: "home",
      navHistory: nextHistory,
      navHistoryIndex: nextHistory.length - 1,
      pendingPermission: null,
      backgroundTasks: [],
    });
    return draft;
  },

  updateActiveDraft: (patch) =>
    set((state) => {
      if (!state.activeDraft) return state;
      return {
        activeDraft: {
          ...state.activeDraft,
          ...patch,
        },
      };
    }),

  clearActiveDraft: () =>
    set({
      activeDraft: null,
      draftSubagentModels: {},
      draftSubagentEfforts: {},
    }),

  setEditorSelection: (editorSelection) => set({ editorSelection }),

  queueComposerInjection: (pendingComposerInjection) =>
    set({ pendingComposerInjection }),

  consumeComposerInjection: (id) =>
    set((state) =>
      state.pendingComposerInjection?.id === id
        ? { pendingComposerInjection: null }
        : state,
    ),

  setComposerDraft: (key, value) => {
    set((state) => {
      const current = state.composerDrafts[key] ?? "";
      if (current === value) return state;
      const next = { ...state.composerDrafts };
      if (value.length === 0) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return { composerDrafts: next };
    });
    if (get().surface === "chatTab") persistWebviewStateSnapshot(get());
  },

  setDraftSubagentModel: (key, model) =>
    set((state) => {
      if (!key || !model.trim()) return state;
      return {
        draftSubagentModels: { ...state.draftSubagentModels, [key]: model.trim() },
      };
    }),

  clearDraftSubagentModel: (key) =>
    set((state) => {
      if (!(key in state.draftSubagentModels)) return state;
      const next = { ...state.draftSubagentModels };
      delete next[key];
      return { draftSubagentModels: next };
    }),

  setDraftSubagentEffort: (key, effort) =>
    set((state) => {
      const nextEffort = effort.trim();
      if (!key || !nextEffort || /\s/.test(nextEffort)) return state;
      return {
        draftSubagentEfforts: {
          ...state.draftSubagentEfforts,
          [key]: nextEffort,
        },
      };
    }),

  clearDraftSubagentEffort: (key) =>
    set((state) => {
      if (!(key in state.draftSubagentEfforts)) return state;
      const next = { ...state.draftSubagentEfforts };
      delete next[key];
      return { draftSubagentEfforts: next };
    }),

  setSessionPrefs: (sessionId, patch) => {
    if (!sessionId) return;
    let didChange = false;
    set((state) => {
      const prev = state.sessionPrefsBySession[sessionId] ?? {};
      const next: SessionComposerPrefs = { ...prev };
      if (patch.modelId !== undefined && patch.modelId !== prev.modelId) {
        next.modelId = patch.modelId;
        if (patch.modelLabel === undefined) {
          delete next.modelLabel;
        }
        didChange = true;
      }
      if (
        patch.modelLabel !== undefined &&
        patch.modelLabel !== prev.modelLabel
      ) {
        next.modelLabel = patch.modelLabel;
        didChange = true;
      }
      if (patch.apiMethod !== undefined && patch.apiMethod !== prev.apiMethod) {
        next.apiMethod = patch.apiMethod;
        didChange = true;
      }
      if (patch.effort !== undefined && patch.effort !== prev.effort) {
        next.effort = patch.effort;
        didChange = true;
      }
      if (
        patch.permissionMode !== undefined &&
        patch.permissionMode !== prev.permissionMode
      ) {
        next.permissionMode = patch.permissionMode;
        didChange = true;
      }
      if (
        patch.serviceTier !== undefined &&
        patch.serviceTier !== prev.serviceTier
      ) {
        next.serviceTier = patch.serviceTier;
        didChange = true;
      }
      if ("cacheTtl" in next) {
        delete next.cacheTtl;
        didChange = true;
      }

      const prevPending = state.pendingSessionPrefsBySession[sessionId];
      let nextPendingMap = state.pendingSessionPrefsBySession;
      if (prevPending) {
        const nextPending: SessionComposerPrefs = { ...prevPending };
        let pendingChanged = false;
        if (
          patch.modelId !== undefined &&
          nextPending.modelId === patch.modelId
        ) {
          delete nextPending.modelId;
          delete nextPending.modelLabel;
          delete nextPending.apiMethod;
          pendingChanged = true;
        }
        if (patch.effort !== undefined && nextPending.effort === patch.effort) {
          delete nextPending.effort;
          pendingChanged = true;
        }
        if (
          patch.permissionMode !== undefined &&
          nextPending.permissionMode === patch.permissionMode
        ) {
          delete nextPending.permissionMode;
          pendingChanged = true;
        }
        if (
          patch.serviceTier !== undefined &&
          nextPending.serviceTier === patch.serviceTier
        ) {
          delete nextPending.serviceTier;
          pendingChanged = true;
        }
        if (pendingChanged) {
          nextPendingMap = { ...state.pendingSessionPrefsBySession };
          if (Object.keys(nextPending).length === 0) {
            delete nextPendingMap[sessionId];
          } else {
            nextPendingMap[sessionId] = nextPending;
          }
        }
      }

      if (!didChange && nextPendingMap === state.pendingSessionPrefsBySession) {
        return state;
      }
      return {
        ...(didChange
          ? {
              sessionPrefsBySession: {
                ...state.sessionPrefsBySession,
                [sessionId]: next,
              },
            }
          : {}),
        ...(nextPendingMap !== state.pendingSessionPrefsBySession
          ? { pendingSessionPrefsBySession: nextPendingMap }
          : {}),
      };
    });
    if (didChange) {
      persistWebviewStateSnapshot(get());
    }
  },

  clearSessionPrefField: (sessionId, field) => {
    if (!sessionId) return;
    let didChange = false;
    set((state) => {
      const prev = state.sessionPrefsBySession[sessionId];
      if (!prev || !(field in prev)) return state;
      const next: SessionComposerPrefs = { ...prev };
      delete next[field];
      didChange = true;
      return {
        sessionPrefsBySession: {
          ...state.sessionPrefsBySession,
          [sessionId]: next,
        },
      };
    });
    if (didChange) {
      persistWebviewStateSnapshot(get());
    }
  },

  setPendingSessionPrefs: (sessionId, patch, replace = false) => {
    if (!sessionId) return;
    set((state) => {
      const nextMap = { ...state.pendingSessionPrefsBySession };
      if (patch === null) {
        if (!(sessionId in nextMap)) return state;
        delete nextMap[sessionId];
        return { pendingSessionPrefsBySession: nextMap };
      }
      const base: SessionComposerPrefs = replace
        ? {}
        : { ...(state.pendingSessionPrefsBySession[sessionId] ?? {}) };
      if (patch.modelId !== undefined) base.modelId = patch.modelId;
      if (patch.modelLabel !== undefined) base.modelLabel = patch.modelLabel;
      if (patch.apiMethod !== undefined) base.apiMethod = patch.apiMethod;
      if (patch.effort !== undefined) base.effort = patch.effort;
      if (patch.permissionMode !== undefined) {
        base.permissionMode = patch.permissionMode;
      }
      if (patch.serviceTier !== undefined) base.serviceTier = patch.serviceTier;
      delete base.cacheTtl;

      if (Object.keys(base).length === 0) {
        if (!(sessionId in nextMap)) return state;
        delete nextMap[sessionId];
      } else {
        nextMap[sessionId] = base;
      }
      return { pendingSessionPrefsBySession: nextMap };
    });
  },

  clearPendingSessionPrefs: (sessionId, field) => {
    if (!sessionId) return;
    set((state) => {
      const prev = state.pendingSessionPrefsBySession[sessionId];
      if (!prev) return state;
      const nextMap = { ...state.pendingSessionPrefsBySession };
      if (!field) {
        delete nextMap[sessionId];
        return { pendingSessionPrefsBySession: nextMap };
      }
      if (!(field in prev)) return state;
      const next: SessionComposerPrefs = { ...prev };
      delete next[field];
      if (field === "modelId") {
        delete next.modelLabel;
        delete next.apiMethod;
      }
      if (Object.keys(next).length === 0) {
        delete nextMap[sessionId];
      } else {
        nextMap[sessionId] = next;
      }
      return { pendingSessionPrefsBySession: nextMap };
    });
  },

  seedSessionPrefsFromSummary: (summary) => {
    if (!summary.sessionId) return;
    const prev = get().sessionPrefsBySession[summary.sessionId] ?? {};
    const patch: Partial<SessionComposerPrefs> = {};
    if (summary.model && prev.modelId === undefined) {
      patch.modelId = summary.model;
    }
    if (summary.effort && prev.effort === undefined) {
      patch.effort = summary.effort;
    }
    if (summary.permissionMode && prev.permissionMode === undefined) {
      patch.permissionMode = summary.permissionMode;
    }
    if (summary.serviceTier && prev.serviceTier === undefined) {
      patch.serviceTier = summary.serviceTier;
    }
    if (Object.keys(patch).length > 0) {
      get().setSessionPrefs(summary.sessionId, patch);
    }
  },

  goBack: () => {
    set((state) => {
      if (state.navHistoryIndex <= 0) return state;
      const nextIndex = state.navHistoryIndex - 1;
      const target = state.navHistory[nextIndex];
      if (!target) return state;
      return {
        navHistoryIndex: nextIndex,
        route: target.route,
        activeRoute: target.route,
        ...(target.settingsSection
          ? { activeSettingsSection: target.settingsSection }
          : {}),
        activeSessionId: target.sessionId,
        activeSessionTitle: target.sessionTitle,
        pendingPermission: target.sessionId
          ? (state.pendingPermissionBySession[target.sessionId] ?? null)
          : null,
        backgroundTasks: target.sessionId
          ? state.backgroundTasks.filter((t) => t.sessionId === target.sessionId)
          : [],
      };
    });
  },

  goForward: () => {
    set((state) => {
      if (state.navHistoryIndex >= state.navHistory.length - 1) return state;
      const nextIndex = state.navHistoryIndex + 1;
      const target = state.navHistory[nextIndex];
      if (!target) return state;
      return {
        navHistoryIndex: nextIndex,
        route: target.route,
        activeRoute: target.route,
        ...(target.settingsSection
          ? { activeSettingsSection: target.settingsSection }
          : {}),
        activeSessionId: target.sessionId,
        activeSessionTitle: target.sessionTitle,
        pendingPermission: target.sessionId
          ? (state.pendingPermissionBySession[target.sessionId] ?? null)
          : null,
        backgroundTasks: target.sessionId
          ? state.backgroundTasks.filter((t) => t.sessionId === target.sessionId)
          : [],
      };
    });
  },

  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),

  toggleSidebar: () =>
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),

  setBackgroundDrawerOpen: (backgroundDrawerOpen) =>
    set({ backgroundDrawerOpen }),

  toggleBackgroundDrawer: () =>
    set((state) => ({ backgroundDrawerOpen: !state.backgroundDrawerOpen })),

  setAgentMapOpen: (agentMapOpen) => set({ agentMapOpen }),

  setBackgroundTasks: (backgroundTasks) => set({ backgroundTasks }),

  setActiveSwarm: (activeSwarm) => set({ activeSwarm }),

  setSwarmFocus: (swarmFocus) => set({ swarmFocus }),

  setAutoOpenSwarmTab: (autoOpenSwarmTab) => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(
          "rayu-vscode-swarm-auto-open",
          String(autoOpenSwarmTab),
        );
      } catch {
        // Ignore storage errors in sandboxed webview tests
      }
    }
    set((state) => ({
      autoOpenSwarmTab,
      workbench: {
        ...state.workbench,
        autoOpenSwarmTab,
      },
    }));
    postToHost({
      type: "rayucode.ui.setWorkbench",
      autoOpenSwarmTab,
    });
  },

  setDismissedSwarmRunKey: (dismissedSwarmRunKey) =>
    set({ dismissedSwarmRunKey }),

  setSessionSwarmSnapshot: (sessionId, snapshot) => {
    if (!sessionId) return;
    set((state) => ({
      sessionSwarmSnapshotBySession: upsertBoundedSessionRecord(
        state.sessionSwarmSnapshotBySession,
        sessionId,
        snapshot,
      ),
    }));
  },

  pushSessionSwarmMessage: (sessionId, message) => {
    if (!sessionId) return;
    set((state) => {
      const existing = state.sessionSwarmPushMessagesBySession[sessionId] ?? [];
      if (existing.some((m) => m.id === message.id)) {
        return state;
      }
      const nextMessages = [...existing, message].slice(
        -MAX_SWARM_PUSH_MESSAGES_PER_SESSION,
      );
      return {
        sessionSwarmPushMessagesBySession: upsertBoundedSessionRecord(
          state.sessionSwarmPushMessagesBySession,
          sessionId,
          nextMessages,
        ),
      };
    });
  },

  setFileChangesSnapshot: (sessionId, snapshot) =>
    set((state) => ({
      fileChangesBySession: {
        ...state.fileChangesBySession,
        [sessionId]: snapshot,
      },
    })),

  setSessionTodos: (sessionId, todos) => {
    if (!sessionId) return;
    set((state) => ({
      todosBySession: {
        ...state.todosBySession,
        [sessionId]: todos,
      },
    }));
  },

  recordTurnDuration: (sessionId, key, workedDuration) => {
    if (!sessionId || !key || !workedDuration.trim()) return;
    let didChange = false;
    set((state) => {
      const prevSession = state.turnDurationsBySession[sessionId] ?? {};
      if (prevSession[key] === workedDuration) return state;
      didChange = true;
      const nextSessionEntries = Object.entries({
        ...prevSession,
        [key]: workedDuration,
      }).slice(-50);
      const nextBySession: Record<string, Record<string, string>> = {
        ...state.turnDurationsBySession,
        [sessionId]: Object.fromEntries(nextSessionEntries),
      };
      const sessionKeys = Object.keys(nextBySession);
      if (sessionKeys.length > 40) {
        for (const staleKey of sessionKeys.slice(0, sessionKeys.length - 40)) {
          delete nextBySession[staleKey];
        }
      }
      return { turnDurationsBySession: nextBySession };
    });
    if (didChange) {
      persistWebviewStateSnapshot(get());
    }
  },

  setDaemonStatus: (daemonStatus) =>
    set({ daemonStatus, capabilities: daemonStatus.capabilities }),

  setAccountStatus: (accountStatus) => set({ accountStatus }),

  setAuthLoaded: (authLoaded) => set({ authLoaded }),

  setAuthBypassed: (authBypassed) => set({ authBypassed }),

  setAuthDialogOpen: (authDialogOpen) => set({ authDialogOpen }),

  openModelAccessPrompt: (modelAccessPrompt) => set({ modelAccessPrompt }),

  clearModelAccessPrompt: () => set({ modelAccessPrompt: null }),

  setPendingPermission: (pendingPermission, explicitSessionId) =>
    set((state) => {
      const nextQueues = { ...state.pendingPermissionsBySession };
      const nextMap = { ...state.pendingPermissionBySession };
      if (pendingPermission) {
        const targetSid =
          pendingPermission.sessionId ||
          explicitSessionId ||
          state.activeSessionId ||
          "__default__";
        const currentQueue = nextQueues[targetSid] ?? [];
        const existingIdx = currentQueue.findIndex(
          (item) => item.requestId === pendingPermission.requestId,
        );
        const asked = {
          ...pendingPermission,
          askedAtMs:
            pendingPermission.askedAtMs ??
            currentQueue[existingIdx]?.askedAtMs ??
            Date.now(),
        };
        const updatedQueue =
          existingIdx >= 0
            ? currentQueue.map((item, i) => (i === existingIdx ? asked : item))
            : [...currentQueue, asked];
        nextQueues[targetSid] = updatedQueue;
        const head = updatedQueue[0] ?? null;
        nextMap[targetSid] = head;
        const isActive =
          !state.activeSessionId ||
          targetSid === state.activeSessionId ||
          targetSid === "__default__";
        return {
          pendingPermissionsBySession: nextQueues,
          pendingPermissionBySession: nextMap,
          ...(isActive ? { pendingPermission: head } : {}),
        };
      }
      const targetSid = explicitSessionId ?? state.activeSessionId;
      if (targetSid) {
        delete nextQueues[targetSid];
        delete nextMap[targetSid];
      } else {
        delete nextQueues.__default__;
        delete nextMap.__default__;
      }
      const shouldClearActive =
        !explicitSessionId || explicitSessionId === state.activeSessionId;
      return {
        pendingPermissionsBySession: nextQueues,
        pendingPermissionBySession: nextMap,
        ...(shouldClearActive ? { pendingPermission: null } : {}),
      };
    }),

  clearPendingPermission: (sessionId, requestId) =>
    set((state) => {
      const existingQueue = state.pendingPermissionsBySession[sessionId] ?? [];
      const fallbackSingle = state.pendingPermissionBySession[sessionId];
      const effectiveQueue =
        existingQueue.length > 0
          ? existingQueue
          : fallbackSingle
            ? [fallbackSingle]
            : [];
      const nextQueue = requestId
        ? effectiveQueue.filter((item) => item.requestId !== requestId)
        : [];
      const queueChanged = nextQueue.length !== effectiveQueue.length;
      const activeMatch =
        state.pendingPermission &&
        (!state.pendingPermission.sessionId ||
          state.pendingPermission.sessionId === sessionId) &&
        (!requestId || state.pendingPermission.requestId === requestId);
      if (!queueChanged && !activeMatch) return state;

      const nextQueues = { ...state.pendingPermissionsBySession };
      const nextMap = { ...state.pendingPermissionBySession };
      const nextHead = nextQueue[0] ?? null;
      if (nextQueue.length === 0) {
        delete nextQueues[sessionId];
        delete nextMap[sessionId];
      } else {
        nextQueues[sessionId] = nextQueue;
        nextMap[sessionId] = nextHead;
      }

      const isActiveSession =
        !state.activeSessionId || state.activeSessionId === sessionId;
      return {
        pendingPermissionsBySession: nextQueues,
        pendingPermissionBySession: nextMap,
        ...(isActiveSession || activeMatch
          ? { pendingPermission: isActiveSession ? nextHead : state.pendingPermission }
          : {}),
      };
    }),

  endTurnPermissions: (sessionId) => {
    const open = get().pendingPermissionsBySession[sessionId] ?? [];
    if (!open.some(isAgentPermission)) {
      get().clearPendingPermission(sessionId);
      return;
    }
    for (const permission of open) {
      if (!isAgentPermission(permission)) {
        get().clearPendingPermission(sessionId, permission.requestId);
      }
    }
  },

  setDefaultPermissionMode: (defaultPermissionMode) =>
    set({ defaultPermissionMode }),

  setIsStreamActive: (isStreamActive) => set({ isStreamActive }),

  setKeepAwake: (keepAwake) => set({ keepAwake }),

  setUnreadNotifications: (unreadNotifications) => set({ unreadNotifications }),

  enqueueOptimisticTurn: (pendingUserTurn) => set({ pendingUserTurn }),

  consumeOptimisticTurn: (id) =>
    set((state) =>
      state.pendingUserTurn?.id === id ? { pendingUserTurn: null } : state,
    ),

  setMidTurnSendMode: (midTurnSendMode) => set({ midTurnSendMode }),

  addMidTurnMessage: (item, restoreFirst) =>
    set((state) => {
      const existing = state.midTurnMessagesBySession[item.sessionId] ?? [];
      if (existing.some((m) => m.id === item.id)) return state;
      return {
        midTurnMessagesBySession: {
          ...state.midTurnMessagesBySession,
          [item.sessionId]: restoreFirst ? [item, ...existing] : [...existing, item],
        },
      };
    }),

  removeMidTurnMessage: (sessionId, id) =>
    set((state) => {
      const existing = state.midTurnMessagesBySession[sessionId];
      if (!existing || existing.length === 0) return state;
      const filtered = existing.filter((m) => m.id !== id);
      if (filtered.length === existing.length) return state;
      const next = { ...state.midTurnMessagesBySession };
      if (filtered.length === 0) {
        delete next[sessionId];
      } else {
        next[sessionId] = filtered;
      }
      return { midTurnMessagesBySession: next };
    }),

  updateMidTurnMessage: (sessionId, id, patch) =>
    set((state) => {
      const existing = state.midTurnMessagesBySession[sessionId];
      if (!existing || existing.length === 0) return state;
      let changed = false;
      const updated = existing.map((m) => {
        if (m.id !== id) return m;
        changed = true;
        return { ...m, ...patch };
      });
      if (!changed) return state;
      return {
        midTurnMessagesBySession: {
          ...state.midTurnMessagesBySession,
          [sessionId]: updated,
        },
      };
    }),

  markSteersDelivered: (sessionId, clientIds) =>
    set((state) => {
      const existing = state.midTurnMessagesBySession[sessionId];
      if (!existing || existing.length === 0) return state;
      const idSet =
        clientIds && clientIds.length > 0 ? new Set(clientIds) : null;
      const remaining = existing.filter((m) => {
        if (m.mode !== "steer") return true;
        if (!idSet) return false;
        return !idSet.has(m.id);
      });
      if (remaining.length === existing.length) return state;
      const next = { ...state.midTurnMessagesBySession };
      if (remaining.length === 0) {
        delete next[sessionId];
      } else {
        next[sessionId] = remaining;
      }
      return { midTurnMessagesBySession: next };
    }),

  demotePendingSteersToQueue: (sessionId) =>
    set((state) => {
      const existing = state.midTurnMessagesBySession[sessionId];
      if (!existing || existing.length === 0) return state;
      let changed = false;
      const updated = existing.map((m) => {
        if (m.mode !== "steer") return m;
        changed = true;
        return { ...m, mode: "queue" as const };
      });
      if (!changed) return state;
      return {
        midTurnMessagesBySession: {
          ...state.midTurnMessagesBySession,
          [sessionId]: updated,
        },
      };
    }),

  shiftNextQueuedMessage: (sessionId) => {
    const existing = get().midTurnMessagesBySession[sessionId];
    if (!existing || existing.length === 0) return null;
    const targetIdx = existing.findIndex((m) => m.mode === "queue");
    if (targetIdx < 0) return null;
    const item = existing[targetIdx];
    const remaining = existing.filter((_, idx) => idx !== targetIdx);
    set((state) => {
      const next = { ...state.midTurnMessagesBySession };
      if (remaining.length === 0) {
        delete next[sessionId];
      } else {
        next[sessionId] = remaining;
      }
      return { midTurnMessagesBySession: next };
    });
    return item;
  },

  setQueuePausedForSession: (sessionId, paused) =>
    set((state) => {
      const currentlyPaused = Boolean(state.pausedQueueSessions[sessionId]);
      if (currentlyPaused === paused) return state;
      const next = { ...state.pausedQueueSessions };
      if (paused) {
        next[sessionId] = true;
      } else {
        delete next[sessionId];
      }
      return { pausedQueueSessions: next };
    }),

  requestSessionSearchFocus: () =>
    set((state) => ({
      sessionSearchFocusNonce: state.sessionSearchFocusNonce + 1,
      mobileSidebarOpen: true,
      sidebarCollapsed: false,
    })),

  requestComposerFocus: () =>
    set((state) => ({
      composerFocusNonce: state.composerFocusNonce + 1,
    })),

  applyHostMessage: (msg) => {
    switch (msg.type) {
      case "rayucode.host.init": {
        setMediaBaseUri(msg.mediaBaseUri);
        const resolvedTheme = resolveThemePolarity(msg.theme);
        syncThemeToDom(msg.theme, resolvedTheme);
        syncAccentToDom(msg.accent);
        if (msg.density) syncDensityToDom(msg.density);
        if (msg.reduceMotion !== undefined) {
          syncReduceMotionToDom(msg.reduceMotion);
        }
        set((state) => {
          const resolvedSessionId = msg.sessionId ?? state.activeSessionId;
          const normalized = normalizeRouteTarget(msg.route, resolvedSessionId);
          const rawTasks = msg.backgroundTasks ?? state.backgroundTasks;
          const scopedTasks = resolvedSessionId
            ? rawTasks.filter((t) => t.sessionId === resolvedSessionId)
            : [];
          const openPermissions = toPermissionQueues(msg.pendingPermissions);
          const nextPendingQueues = {
            ...state.pendingPermissionsBySession,
            ...openPermissions.queues,
          };
          const nextPendingHeads = {
            ...state.pendingPermissionBySession,
            ...openPermissions.heads,
          };
          const activePendingHead = resolvedSessionId
            ? (nextPendingHeads[resolvedSessionId] ?? state.pendingPermission)
            : state.pendingPermission;
          const nextSessionPrefs = { ...state.sessionPrefsBySession };
          if (resolvedSessionId && msg.activePermissionMode) {
            nextSessionPrefs[resolvedSessionId] = {
              ...nextSessionPrefs[resolvedSessionId],
              permissionMode: msg.activePermissionMode,
            };
          }
          return {
            surface: msg.surface,
            theme: msg.theme,
            resolvedTheme,
            accent: msg.accent,
            density: msg.density ?? state.density,
            reduceMotion: msg.reduceMotion ?? state.reduceMotion,
            ...(msg.workbench
              ? {
                  workbench: msg.workbench,
                  ...(typeof msg.workbench.autoOpenSwarmTab === "boolean"
                    ? { autoOpenSwarmTab: msg.workbench.autoOpenSwarmTab }
                    : {}),
                }
              : {}),
            ...(msg.defaultPermissionMode
              ? { defaultPermissionMode: msg.defaultPermissionMode }
              : {}),
            sessionPrefsBySession: nextSessionPrefs,
            pendingPermissionsBySession: nextPendingQueues,
            pendingPermissionBySession: nextPendingHeads,
            pendingPermission: activePendingHead,
            route: normalized.route,
            activeRoute: normalized.route,
            ...(normalized.settingsSection
              ? { activeSettingsSection: normalized.settingsSection }
              : {}),
            activeSessionId: resolvedSessionId,
            ...(msg.chat
              ? { activeChat: msg.chat, activeSessionTitle: msg.chat.title }
              : {}),
            ...(msg.surface === "chatTab"
              ? {
                  navHistory: [
                    {
                      route: normalized.route,
                      sessionId: resolvedSessionId,
                      sessionTitle: msg.chat?.title ?? null,
                    },
                  ],
                  navHistoryIndex: 0,
                }
              : {}),
            capabilities: msg.capabilities,
            daemonStatus: msg.daemonStatus,
            workspaces: msg.workspaces,
            ...(msg.workspaceLedger !== undefined
              ? { workspaceLedger: msg.workspaceLedger }
              : {}),
            activeProjectPath:
              state.activeProjectPath ??
              msg.workspaces[0]?.path ??
              msg.workspaceLedger?.openFolderPaths[0] ??
              null,
            editorSelection:
              msg.editorSelection !== undefined
                ? msg.editorSelection
                : state.editorSelection,
            backgroundTasks: scopedTasks,
            ...(msg.activeSwarm !== undefined
              ? { activeSwarm: msg.activeSwarm }
              : {}),
            ...(msg.activeSwarmRaw !== undefined
              ? {
                  activeSwarmRaw: msg.activeSwarmRaw,
                  activeSwarmRawUpdatedAtMs: Date.now(),
                }
              : {}),
            ...(msg.swarmFocus
              ? {
                  swarmFocus: {
                    swarmId: msg.swarmFocus.swarmId,
                    sessionId: msg.swarmFocus.sessionId,
                    focusAgentId: msg.swarmFocus.focusAgentId,
                    ...(msg.swarmFocus.focusSeq !== undefined
                      ? { focusSeq: msg.swarmFocus.focusSeq }
                      : {}),
                    ...(msg.swarmFocus.turnActivity
                      ? {
                          turnActivity: msg.swarmFocus
                            .turnActivity as unknown as SwarmActivityModel,
                        }
                      : {}),
                  },
                }
              : {}),
            ...(msg.sessionId && msg.fileChanges
              ? {
                  fileChangesBySession: {
                    ...state.fileChangesBySession,
                    [msg.sessionId]: msg.fileChanges,
                  },
                }
              : {}),
            ...(resolvedSessionId && msg.todos
              ? {
                  todosBySession: {
                    ...state.todosBySession,
                    [resolvedSessionId]: msg.todos,
                  },
                }
              : {}),
            ...(msg.accountStatus !== undefined
              ? {
                  accountStatus: msg.accountStatus,
                  authLoaded: true,
                  ...(msg.accountStatus.signedIn
                    ? { authBypassed: false, authDialogOpen: false }
                    : {}),
                }
              : {}),
          };
        });
        if (msg.surface === "chatTab") persistWebviewStateSnapshot(get());
        return;
      }
      case "rayucode.account.changed": {
        set((state) => ({
          accountStatus: msg.account,
          authLoaded: true,
          authBypassed: msg.account.signedIn ? false : state.authBypassed,
          authDialogOpen: msg.account.signedIn ? false : state.authDialogOpen,
        }));
        return;
      }
      case "rayucode.ui.appearanceSync": {
        const resolvedTheme = resolveThemePolarity(msg.theme);
        syncThemeToDom(msg.theme, resolvedTheme);
        syncAccentToDom(msg.accent);
        if (msg.density) syncDensityToDom(msg.density);
        if (msg.reduceMotion !== undefined) {
          syncReduceMotionToDom(msg.reduceMotion);
        }
        set((state) => ({
          theme: msg.theme,
          resolvedTheme,
          accent: msg.accent,
          density: msg.density ?? state.density,
          reduceMotion: msg.reduceMotion ?? state.reduceMotion,
        }));
        return;
      }
      case "rayucode.ui.workbenchSync": {
        set((state) => ({
          workbench: msg.workbench,
          autoOpenSwarmTab:
            typeof msg.workbench.autoOpenSwarmTab === "boolean"
              ? msg.workbench.autoOpenSwarmTab
              : state.autoOpenSwarmTab,
        }));
        return;
      }
      case "rayucode.composer.inject": {
        const { injection } = msg;
        set((state) => {
          const nextRoute: AppRoute = state.activeSessionId
            ? "workspace"
            : "home";
          const matchedWorkspace = injection.workingDir
            ? state.workspaces.find((w) => w.path === injection.workingDir)
            : undefined;
          const nextProjectPath = matchedWorkspace
            ? matchedWorkspace.path
            : injection.workingDir && state.activeProjectPath === null
              ? injection.workingDir
              : state.activeProjectPath;
          const nextEntry: NavHistoryEntry = {
            route: nextRoute,
            sessionId:
              nextRoute === "workspace" ? state.activeSessionId : null,
            sessionTitle:
              nextRoute === "workspace" ? state.activeSessionTitle : null,
          };
          const current = state.navHistory[state.navHistoryIndex];
          const isSame =
            current &&
            current.route === nextEntry.route &&
            current.sessionId === nextEntry.sessionId;
          const nextHistory = isSame
            ? state.navHistory
            : [
                ...state.navHistory.slice(0, state.navHistoryIndex + 1),
                nextEntry,
              ].slice(-50);
          return {
            pendingComposerInjection: injection,
            ...(injection.selection !== undefined
              ? { editorSelection: injection.selection }
              : {}),
            activeProjectPath: nextProjectPath,
            route: nextRoute,
            activeRoute: nextRoute,
            navHistory: nextHistory,
            navHistoryIndex: nextHistory.length - 1,
            composerFocusNonce: state.composerFocusNonce + 1,
          };
        });
        const next = get();
        if (isRestoredSurface(next.surface)) {
          persistWebviewStateSnapshot(next);
        }
        return;
      }
      case "rayucode.daemon.statusChanged":
        set({
          daemonStatus: msg.status,
          capabilities: msg.status.capabilities,
        });
        return;
      case "rayucode.workspaces.changed":
        set((state) => ({
          workspaces: msg.workspaces,
          ...(msg.workspaceLedger !== undefined
            ? { workspaceLedger: msg.workspaceLedger }
            : {}),
          activeProjectPath:
            state.activeProjectPath ?? msg.workspaces[0]?.path ?? null,
        }));
        return;
      case "rayucode.workspaces.ledgerChanged":
        set((state) => ({
          workspaceLedger: msg.ledger,
          activeProjectPath:
            state.activeProjectPath ??
            msg.ledger.openFolderPaths[0] ??
            msg.ledger.workspaces[0]?.path ??
            null,
        }));
        return;
      case "rayucode.editor.selectionChanged":
        set({ editorSelection: msg.selection });
        return;
      case "rayucode.processes.snapshot":
        set((state) => {
          // Processes of the chat on another page.
          if ((msg.sessionId ?? null) !== state.activeSessionId) return state;
          return {
            backgroundTasks: state.activeSessionId
              ? msg.tasks.filter((t) => t.sessionId === state.activeSessionId)
              : [],
          };
        });
        return;
      case "rayucode.swarm.snapshot":
        set((state) => {
          const nextRaw =
            msg.rawSnapshot !== undefined
              ? msg.rawSnapshot
              : msg.swarm
                ? state.activeSwarmRaw
                : null;
          // Lists all swarms. Otherwise it is about one.
          const isFullStatus = Array.isArray(msg.rawSnapshot?.swarms);
          const chatId =
            state.surface === "swarmTab" ? "" : (state.activeSessionId ?? "");
          const isOfOtherChat =
            msg.swarm !== null &&
            !isSwarmOf(msg.swarm, chatId) &&
            isSwarmOf(state.activeSwarm, chatId);
          if (isOfOtherChat && !isFullStatus) return state;
          const nowMs = Date.now();
          const rawChanged =
            msg.rawSnapshot !== undefined ||
            (msg.swarm === null && state.activeSwarmRaw !== null);
          // Keep any cached per-session push snapshots synchronized with fresher
          // host `/swarm status` snapshots so an older `swarm_status` push never
          // pins workers/subagents in "running" after the host already sees them done.
          // Partial single-swarm pushes only update sessions they actually match so
          // a push for foreign Session B never wipes Session A's cached snapshot.
          let nextSessionSwarmMap = state.sessionSwarmSnapshotBySession;
          const cachedSessionIds = Object.keys(
            state.sessionSwarmSnapshotBySession,
          );
          if (state.surface !== "swarmTab" && cachedSessionIds.length > 0) {
            if (msg.swarm === null) {
              nextSessionSwarmMap = {};
            } else if (msg.rawSnapshot !== undefined) {
              const updated: Record<string, SwarmActivityModel | null> = {
                ...state.sessionSwarmSnapshotBySession,
              };
              let changed = false;
              for (const cachedSid of cachedSessionIds) {
                const normalizedForSid =
                  nextRaw && isSwarmOf(nextRaw, cachedSid)
                    ? readSwarmSnapshot(nextRaw, cachedSid)
                    : null;
                if (isFullStatus) {
                  updated[cachedSid] = normalizedForSid;
                  changed = true;
                } else if (normalizedForSid) {
                  updated[cachedSid] = normalizedForSid;
                  changed = true;
                }
              }
              if (changed) {
                nextSessionSwarmMap = updated;
              }
            }
          }
          return {
            activeSwarm:
              isOfOtherChat && isSwarmOf(nextRaw, chatId)
                ? state.activeSwarm
                : msg.swarm,
            activeSwarmRaw: nextRaw,
            ...(rawChanged ? { activeSwarmRawUpdatedAtMs: nowMs } : {}),
            sessionSwarmSnapshotBySession: nextSessionSwarmMap,
          };
        });
        return;
      case "rayucode.swarm.focus":
        set((state) => {
          const prev = state.swarmFocus;
          const sessionChanged = Boolean(
            msg.sessionId && prev?.sessionId && msg.sessionId !== prev.sessionId,
          );
          const hasExplicitAgent = Boolean(msg.focusAgentId);
          const isActivityOnlySync =
            msg.turnActivity !== undefined &&
            !hasExplicitAgent &&
            msg.swarmId === undefined;
          const nextFocusAgentId = hasExplicitAgent
            ? msg.focusAgentId
            : isActivityOnlySync
              ? prev?.focusAgentId
              : undefined;
          const nextFocusSeq = hasExplicitAgent
            ? (msg.focusSeq ?? (prev?.focusSeq ?? 0) + 1)
            : prev?.focusSeq;
          const nextTurnActivity =
            msg.turnActivity !== undefined
              ? (msg.turnActivity as unknown as SwarmActivityModel)
              : sessionChanged
                ? undefined
                : prev?.turnActivity;
          return {
            swarmFocus: {
              swarmId:
                msg.swarmId ?? (sessionChanged ? undefined : prev?.swarmId),
              sessionId: msg.sessionId ?? prev?.sessionId,
              focusAgentId: nextFocusAgentId,
              ...(nextFocusSeq !== undefined ? { focusSeq: nextFocusSeq } : {}),
              turnActivity: nextTurnActivity,
            },
          };
        });
        return;
      case "rayucode.swarm.message": {
        const normalized = normalizeLiveSwarmPushMessage({
          session_id: msg.sessionId,
          swarm_id: msg.swarmId,
          seq: msg.seq,
          kind: msg.kind,
          from_session: msg.fromSession,
          from_name: msg.fromName,
          to_session: msg.toSession,
          to_name: msg.toName,
          channel: msg.channel,
          tldr: msg.tldr,
          message: msg.message,
          timestamp_ms: msg.timestampMs,
        });
        const targetSid =
          msg.sessionId || get().activeSessionId || "global";
        get().pushSessionSwarmMessage(targetSid, normalized);
        return;
      }
      case "rayucode.ui.swarmTabClosed":
        set((state) => ({
          dismissedSwarmRunKey: msg.runKey ?? state.dismissedSwarmRunKey,
          swarmFocus: null,
        }));
        return;
      case "rayucode.fileChanges.updated":
        set((state) => ({
          fileChangesBySession: {
            ...state.fileChangesBySession,
            [msg.sessionId]: msg.snapshot,
          },
        }));
        return;
      case "rayucode.todos.updated":
        set((state) => ({
          todosBySession: {
            ...state.todosBySession,
            [msg.sessionId]: msg.todos,
          },
        }));
        return;
      case "rayucode.chat.changed":
        set((state) =>
          state.activeSessionId === msg.chat.sessionId
            ? { activeChat: msg.chat, activeSessionTitle: msg.chat.title }
            : state,
        );
        return;
      case "rayucode.permission.resolved":
        get().clearPendingPermission(msg.sessionId, msg.requestId);
        return;
      case "rayucode.permission.openChanged": {
        const { queues, heads } = toPermissionQueues(msg.pendingPermissions);
        set({
          pendingPermissionsBySession: queues,
          pendingPermissionBySession: heads,
        });
        return;
      }
      case "rayucode.permission.modeSync": {
        if (msg.isDefault) {
          set({ defaultPermissionMode: msg.mode });
        }
        if (msg.sessionId) {
          get().setSessionPrefs(msg.sessionId, { permissionMode: msg.mode });
          get().clearPendingSessionPrefs(msg.sessionId, "permissionMode");
        }
        return;
      }
      case "rayucode.session.prefsSync": {
        const sid = msg.sessionId;
        if (!sid) return;
        const prevPending = get().pendingSessionPrefsBySession[sid];
        const ackRaw = (msg.acknowledged ?? {}) as Record<string, unknown>;
        const ackModel =
          typeof ackRaw.model === "string" && ackRaw.model
            ? ackRaw.model
            : typeof ackRaw.modelId === "string" && ackRaw.modelId
              ? ackRaw.modelId
              : undefined;
        const ackPatch: Partial<SessionComposerPrefs> = {
          ...(ackModel !== undefined ? { modelId: ackModel } : {}),
          ...(ackModel !== undefined &&
          prevPending?.modelId === ackModel &&
          prevPending.modelLabel
            ? { modelLabel: prevPending.modelLabel }
            : {}),
          ...(ackModel !== undefined &&
          prevPending?.modelId === ackModel &&
          prevPending.apiMethod
            ? { apiMethod: prevPending.apiMethod }
            : {}),
          ...(typeof ackRaw.effort === "string"
            ? { effort: ackRaw.effort as EffortLevel }
            : {}),
          ...(typeof ackRaw.permissionMode === "string"
            ? { permissionMode: ackRaw.permissionMode as PermissionModeId }
            : {}),
          ...(typeof ackRaw.serviceTier === "string"
            ? { serviceTier: ackRaw.serviceTier as ServiceTier }
            : {}),
        };
        if (Object.keys(ackPatch).length > 0) {
          get().setSessionPrefs(sid, ackPatch);
        }

        const pendingRaw = (msg.pending ?? {}) as Record<string, unknown>;
        const pendingModel =
          typeof pendingRaw.model === "string" && pendingRaw.model
            ? pendingRaw.model
            : typeof pendingRaw.modelId === "string" && pendingRaw.modelId
              ? pendingRaw.modelId
              : undefined;
        const pendingPatch: Partial<SessionComposerPrefs> = {
          ...(pendingModel !== undefined ? { modelId: pendingModel } : {}),
          ...(pendingModel !== undefined &&
          prevPending?.modelId === pendingModel &&
          prevPending.modelLabel
            ? { modelLabel: prevPending.modelLabel }
            : {}),
          ...(pendingModel !== undefined &&
          prevPending?.modelId === pendingModel &&
          prevPending.apiMethod
            ? { apiMethod: prevPending.apiMethod }
            : {}),
          ...(typeof pendingRaw.effort === "string"
            ? { effort: pendingRaw.effort as EffortLevel }
            : {}),
          ...(typeof pendingRaw.permissionMode === "string"
            ? { permissionMode: pendingRaw.permissionMode as PermissionModeId }
            : {}),
          ...(typeof pendingRaw.serviceTier === "string"
            ? { serviceTier: pendingRaw.serviceTier as ServiceTier }
            : {}),
        };
        get().setPendingSessionPrefs(sid, pendingPatch, true);
        return;
      }
      case "rayucode.ui.navigate": {
        if (msg.sessionId) {
          get().setActiveSession(msg.sessionId);
        }
        get().setActiveRoute(msg.route);
        if (msg.openProcessesDrawer !== undefined) {
          set({ backgroundDrawerOpen: msg.openProcessesDrawer });
        }
        return;
      }
      default:
        return;
    }
  },
}));

export { queryClient, createQueryClient } from "./query-client";
