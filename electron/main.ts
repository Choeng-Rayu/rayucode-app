import { SessionSlashRequestSchema } from "./shared/session-slash-requests.js"
import { HostDeltaCoalescer } from "./shared/host-delta-coalescer.js"
import { resolveDroppedReferences } from "./shared/composer-drop-fs.js"
import {
  findDirectWorkspaceFiles,
  findWorkspaceFolders,
} from "./shared/workspace-folders.js"
import { matchWorkspaceMentions } from "./shared/composer-context.js"
import { AttentionTracker, type AttentionAlert } from "./shared/attention-alerts.js"
import {
  installSkillsFromSource,
  isUnsupportedSkillsInstallError,
} from "./shared/skill-installer.js"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  systemPreferences,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron"
import type { RuntimeCommand, ServerFrame } from "@rayu-dev/rayucode-sdk"

import {
  isRayuProductIsolation,
  RayuAuthManager,
  syncDesktopAuthFromDaemonStatus,
  type RayuAuthState,
} from "./auth-bridge.js"
import {
  normalizeRayuApiKeyInput,
  shouldClearSharedApiKeyOnSignOut,
} from "./shared/rayu-product-auth.js"
import { RayuNotificationsBridge } from "./notifications-bridge.js"
import { runAgainWhenBack } from "./shared/reconnect.js"
import type { PopMessagesSnapshot } from "./shared/rayu-pop-messages.js"
import { appMenuTemplate } from "./app-menu.js"
import { BrowserCdpController } from "./browser-cdp.js"
import { QuitFlow } from "./quit-flow.js"
import type {
  TabChat,
  WindowCommand,
  WindowReport,
  WindowStart,
} from "./shared/window-tabs.js"
import { WindowCatchUp, type EngineFrame } from "./window-catch-up.js"
import { placeBeside } from "./window-place.js"
import { WindowRegistry, type AppWindow } from "./window-registry.js"
import {
  getDesktopManagedEngineDir,
  RayuDaemonClient,
} from "./daemon-client.js"
import type { DesktopArtifactEvent } from "./desktop-tools.js"
import {
  assertTrustedSender,
  isAllowedWebviewUrl,
  isTrustedRendererUrl,
} from "./ipc-security.js"
import { isSameFsPath } from "./shared/path-and-git-guards.js"
import {
  checkoutGitBranch,
  commitGitStaged,
  createGitBranch,
  createGitPullRequest,
  createGitWorktree,
  discardGitFile,
  fetchGitOrigin,
  getGitChanges,
  getGitCommits,
  getGitFileDiff,
  initGitRepo,
  listGitBranches,
  pullGitBranch,
  pushGitBranch,
  setAllGitStaged,
  toggleGitStage,
} from "./git-bridge.js"
import {
  AuthApiKeyPayloadSchema,
  AuthCallbackUrlPayloadSchema,
  AuthLimitModePayloadSchema,
  AuthModelAccessCodePayloadSchema,
  AuthAcceptModelPolicyPayloadSchema,
  BrowserCdpClickSchema,
  BrowserCdpNavigateSchema,
  BrowserCdpTypeSchema,
  CloudCancelStreamPayloadSchema,
  CloudStreamChatPayloadSchema,
  DaemonInvokePayloadSchema,
  DaemonUpdateEnginePayloadSchema,
  ExtensionCreateSkillSchema,
  ExtensionInstallSkillSchema,
  ExtensionReadInstructionSchema,
  ExtensionRemoveMcpSchema,
  ExtensionToggleSkillSchema,
  ExtensionUpsertMcpSchema,
  ExtensionWriteInstructionSchema,
  FileChangesActionPayloadSchema,
  FileChangesDiffPayloadSchema,
  FileChangesGetPayloadSchema,
  TodosGetPayloadSchema,
  GitCheckoutBranchPayloadSchema,
  GitCommitPayloadSchema,
  GitCreateBranchPayloadSchema,
  GitCreatePrPayloadSchema,
  GitCreateWorktreePayloadSchema,
  GitDiscardFilePayloadSchema,
  GitFileDiffPayloadSchema,
  GitPushPayloadSchema,
  GitStageAllPayloadSchema,
  GitToggleStagePayloadSchema,
  HarnessCompactSchema,
  HarnessCreateSessionSchema,
  HarnessForkSessionSchema,
  HarnessGetCapabilitiesSchema,
  HarnessGetConfigSchema,
  HarnessGlobalRuntimeCommandSchema,
  HarnessImportExternalSessionsPayloadSchema,
  HarnessListExternalProjectsPayloadSchema,
  HarnessListSessionsPayloadSchema,
  HarnessPatchConfigSchema,
  HarnessPermissionResponseSchema,
  HarnessQuestionResponseSchema,
  HarnessRenameSessionSchema,
  HarnessRuntimeCommandSchema,
  HarnessSendMessageSchema,
  HarnessSessionIdSchema,
  HarnessSetEffortSchema,
  HarnessSetModelSchema,
  HarnessSetPermissionModeSchema,
  HarnessSetSessionSavedSchema,
  HarnessSoftInterruptSchema,
  HarnessCancelSoftInterruptsSchema,
  KeepAwakePayloadSchema,
  MediaInspectPayloadSchema,
  MediaPickPayloadSchema,
  OfficeCreatePptxPayloadSchema,
  OfficeReadExcelPayloadSchema,
  OfficeReadMarkdownPayloadSchema,
  OfficeReadPptxPayloadSchema,
  OfficeReadWordPayloadSchema,
  OfficeWriteExcelPayloadSchema,
  OfficeWriteWordPayloadSchema,
  OpenExternalPayloadSchema,
  OpenInExcelPayloadSchema,
  OpenInPowerPointPayloadSchema,
  OpenInVSCodePayloadSchema,
  OpenInWordPayloadSchema,
  OpenPathPayloadSchema,
  RevealInFinderPayloadSchema,
  StorageDeleteTemplateSchema,
  StoragePreferencesPatchSchema,
  StorageSaveTemplateSchema,
  StorageSessionStoreSchema,
  StorageSidebarStateSchema,
  UpdaterCheckPayloadSchema,
  UpdaterDismissPayloadSchema,
  UpdaterInstallPayloadSchema,
  UpdaterPreferencesPayloadSchema,
  NotificationsMarkSeenPayloadSchema,
  QuitReplyPayloadSchema,
  TitleRowZoomPayloadSchema,
  WindowOpenPayloadSchema,
  WindowReportPayloadSchema,
  TelegramConnectBotTokenSchema,
  TelegramDisconnectSchema,
  TelegramResolveApprovalSchema,
  TelegramSelectSessionSchema,
  TelegramSetRemoteUninstallSchema,
  TelegramStartHostedSchema,
  AgentsDeleteProfileSchema,
  AgentsGetStateSchema,
  AgentsSetRoleModelSchema,
  AgentsSetSubagentModelSchema,
  AgentsSetSubagentEffortSchema,
  AgentsUpsertProfileSchema,
  TerminalPtyCreatePayloadSchema,
  TerminalPtyKillPayloadSchema,
  TerminalPtyResizePayloadSchema,
  TerminalPtyWritePayloadSchema,
  TerminalRunPayloadSchema,
  WorkspaceEnsurePayloadSchema,
  WorkspaceFindMentionsPayloadSchema,
  WorkspaceResolveDroppedPayloadSchema,
  WorkspaceImportProjectGroupPayloadSchema,
  WorkspaceReadFilePayloadSchema,
  WorkspaceSetPayloadSchema,
  WorkspaceWriteFilePayloadSchema,
} from "./ipc-schemas.js"
import {
  openExternal,
  openInExcel,
  openInPowerPoint,
  openInVSCode,
  openInWord,
  openPathInDefaultApp,
  openStoreUpdates,
  openWindowsSecurity,
  revealInFinder,
} from "./native-bridge.js"
import {
  allowExternalMediaPath,
  handleMediaProtocolRequest,
  inspectMediaFile,
  MEDIA_PICKER_FILTERS,
  RAYU_MEDIA_SCHEME,
} from "./media-bridge.js"
import {
  allowExternalOfficePath,
  createRealPowerPointDeck,
  readRealExcelWorkbook,
  readRealMarkdownFile,
  readRealPowerPointDeck,
  readRealWordDocument,
  writeRealExcelWorkbook,
  writeRealWordDocument,
} from "./office-bridge.js"
import {
  createLocalSkill,
  deleteCustomTemplate,
  disposeWorkspaceRegistry,
  ensureRegisteredWorkspace,
  importProjectGroupInRegistry,
  listLocalExtensions,
  readInstructionFile,
  writeInstructionFile,
  listWorkspaceFiles,
  migrateLegacyEngineSettingsOnce,
  readCustomTemplates,
  readDesktopPreferences,
  readDesktopSessionStore,
  readRecentWorkspaces,
  readSidebarState,
  readWindowBounds,
  readWindowTabs,
  recordRecentWorkspace,
  removeLocalMcpServer,
  saveCustomTemplate,
  subscribeExternalWorkspaceChanges,
  syncSessionArchivedInRegistry,
  toggleLocalSkill,
  upsertLocalMcpServer,
  writeDesktopPreferences,
  writeDesktopSessionStore,
  writeSidebarState,
  writeWindowBounds,
  writeWindowTabs,
} from "./storage-bridge.js"
import { RayuAgentsManager } from "./agents-bridge.js"
import {
  ensureLinuxDesktopIconIntegration,
  resolveAppIconPath as resolveBundledAppIconPath,
} from "./app-icon.js"
import { runTerminalCommand, TerminalPtyManager } from "./terminal-bridge.js"
import { RayuTelegramManager } from "./telegram-bridge.js"
import { RayuDesktopUpdater, type DesktopUpdateState } from "./update-bridge.js"
import {
  getWorkspaceInfo,
  pickWorkspaceFiles,
  pickWorkspaceFolder,
  readWorkspaceFile,
  writeWorkspaceFile,
} from "./workspace-bridge.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appVersion = app.getVersion()
const engineConfigMeta = (() => {
  const candidates = [
    path.resolve(__dirname, "..", "engine.json"),
    path.resolve(process.cwd(), "engine.json"),
  ]
  let configuredVersion = "latest"
  let bundledVersion: string | undefined
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as {
        version?: string
        bundledVersion?: string
      }
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        configuredVersion = parsed.version.trim()
      }
      if (
        typeof parsed.bundledVersion === "string" &&
        parsed.bundledVersion.trim()
      ) {
        bundledVersion = parsed.bundledVersion.trim()
      }
      break
    } catch {
      // try next path
    }
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath
  const builderOs =
    process.platform === "darwin"
      ? "mac"
      : process.platform === "win32"
        ? "win"
        : "linux"
  const builderArch = process.arch === "arm64" ? "arm64" : "x64"
  const manifestCandidates = [
    resourcesPath
      ? path.join(resourcesPath, "bin", "engine-manifest.json")
      : undefined,
    path.resolve(
      __dirname,
      "..",
      "resources",
      "bin",
      `${builderOs}-${builderArch}`,
      "engine-manifest.json"
    ),
  ].filter((p): p is string => Boolean(p))
  if (!bundledVersion) {
    for (const manifestPath of manifestCandidates) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
          version?: string
        }
        if (typeof manifest.version === "string" && manifest.version.trim()) {
          bundledVersion = manifest.version.trim()
          break
        }
      } catch {
        // manifest optional
      }
    }
  }
  const engineChannel: "latest" | "pinned" =
    configuredVersion.toLowerCase() === "latest" ? "latest" : "pinned"
  return {
    configuredVersion,
    engineChannel,
    bundledEngineVersion:
      bundledVersion ?? (engineChannel === "pinned" ? configuredVersion : undefined),
  }
})()
const windowsStore = Boolean(
  (process as NodeJS.Process & { windowsStore?: boolean }).windowsStore
)
const daemonClient = new RayuDaemonClient({
  appVersion,
  isPackaged: app.isPackaged,
  windowsStore,
  engineStorageDir: getDesktopManagedEngineDir(),
  bundledEngineVersion: engineConfigMeta.bundledEngineVersion,
  autoUpdateEngine: true,
  readAutoUpdateEnginePreference: () =>
    readDesktopPreferences().autoUpdateEngine !== false,
})
const authManager = new RayuAuthManager()
const notificationsBridge = new RayuNotificationsBridge(authManager)
const terminalPty = new TerminalPtyManager()
const desktopUpdater = new RayuDesktopUpdater({
  appVersion: app.getVersion(),
  electronVersion: process.versions.electron,
  isPackaged: app.isPackaged,
  resourcesPath: (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath,
  userDataDir: () => {
    try {
      return app.getPath("userData")
    } catch {
      return undefined
    }
  },
  windowsStore,
  openStore: () => void openStoreUpdates(),
  onQuitForUpdate: () => {
    app.quit()
  },
})

function resolveAppIconPath(): string {
  return resolveBundledAppIconPath({
    electronDir: __dirname,
    resourcesPath: (process as NodeJS.Process & { resourcesPath?: string })
      .resourcesPath,
  })
}

app.setName("RayuCode")
if (process.platform === "win32") {
  app.setAppUserModelId("dev.rayu.rayucode")
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: RAYU_MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
])

type DesktopWindow = AppWindow<BrowserWindow>

/** The project of a window until the user picks one. */
const startFolder =
  process.env.RAYU_WORKSPACE_DIR ?? path.resolve(__dirname, "..", "..")
const windows = new WindowRegistry<BrowserWindow>()
/** For work that no window asked for, such as connecting to the engine. */
const currentFolder = () => windows.lastUsed?.folder ?? startFolder

const telegramManager = new RayuTelegramManager(daemonClient, currentFolder)
let keepAwakeBlockerId: number | null = null

function bringToFront({ win }: DesktopWindow): void {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const browsers = new WeakMap<DesktopWindow, BrowserCdpController>()

/** The in-app browser of a window. */
function browserOf(appWindow: DesktopWindow): BrowserCdpController {
  let browser = browsers.get(appWindow)
  if (!browser) {
    browser = new BrowserCdpController({
      getBlockedLoopbackPorts: () => authManager.getActiveLoopbackPorts(),
      page: appWindow.contents,
    })
    browser.setEnsureBrowserOpen((url?: string) => {
      appWindow.send("rayu:browser:ensure-open", { url })
    })
    browsers.set(appWindow, browser)
  }
  return browser
}

/** Where the work of a chat is shown: in its window, or else where the user is. */
const windowForChat = (sessionId?: string) =>
  (sessionId ? windows.withChat(sessionId) : undefined) ?? windows.lastUsed

function emitDesktopArtifact(artifact: DesktopArtifactEvent): void {
  windowForChat(artifact.sessionId)?.send("rayu:desktop:artifact", artifact)
}

const catchUp = new WindowCatchUp()

/** Engine events go to every window. One that is still loading catches up later. */
function sendToListeningWindows(frame: object, except?: DesktopWindow): void {
  for (const appWindow of windows.all) {
    if (appWindow.ready && appWindow !== except) {
      appWindow.send("rayu:harness:event", frame)
    }
  }
}

/** Messages on their way to the engine, which only their own window shows so far. */
const unconfirmedMessages = new Map<string, { content: string; from: DesktopWindow }>()
/** The same for messages into a running turn, by their id. */
const unconfirmedSteers = new Map<string, { content: string; from: DesktopWindow }>()

function sendEngineFrame(frame: object): void {
  const { ev, session_id: sessionId, client_ids: steerIds } = frame as {
    ev?: string
    session_id?: string
    client_ids?: string[]
  }
  /** What another window sent, as the engine would tell a second program. */
  const tellOthers = (sent: { content: string; from: DesktopWindow } | undefined) => {
    if (!sent) return
    const message = { v: 1, ev: "peer_user_message", session_id: sessionId, content: sent.content }
    catchUp.record(message)
    sendToListeningWindows(message, sent.from)
  }
  if (ev === "message_accepted" && sessionId) {
    tellOthers(unconfirmedMessages.get(sessionId))
    unconfirmedMessages.delete(sessionId)
  }
  catchUp.record(frame as EngineFrame)
  sendToListeningWindows(frame)
  if (ev === "soft_interrupt_injected") {
    for (const id of steerIds ?? []) {
      tellOthers(unconfirmedSteers.get(id))
      unconfirmedSteers.delete(id)
    }
  }
}

/** Shown notifications stay referenced, or their click handler is collected. */
const shownAttentionNotifications = new Map<string, Notification>()

function showAttentionNotification(alert: AttentionAlert): void {
  if (windows.all.length === 0 || !Notification.isSupported()) return
  if (windows.all.some(({ win }) => win.isFocused())) return
  // One notification per session: a newer state replaces the older one.
  shownAttentionNotifications.get(alert.sessionId)?.close()
  const notification = new Notification({ title: alert.title, body: alert.body })
  const forget = () => {
    if (shownAttentionNotifications.get(alert.sessionId) === notification) {
      shownAttentionNotifications.delete(alert.sessionId)
    }
  }
  notification.on("click", () => {
    forget()
    const appWindow = windowForChat(alert.sessionId)
    if (!appWindow) return
    bringToFront(appWindow)
    appWindow.send("rayu:desktop:open-session", { sessionId: alert.sessionId })
  })
  notification.on("close", forget)
  shownAttentionNotifications.set(alert.sessionId, notification)
  notification.show()
}

const attentionTracker = new AttentionTracker({ onAlert: showAttentionNotification })

/** The window that asks whether to quit. */
let quitPromptWindow: DesktopWindow | undefined
/** While the app quits, the windows close one by one, but this one stays the first. */
let firstAtQuit: DesktopWindow | undefined

/** Reading, and changes that are the same when they are made twice. */
const REPEATABLE_REQUESTS = new Set([
  "rayu:harness:archive-session",
  "rayu:harness:attach-session",
  "rayu:harness:get-capabilities",
  "rayu:harness:get-config",
  "rayu:harness:get-history",
  "rayu:harness:list-external-projects",
  "rayu:harness:list-sessions",
  "rayu:harness:patch-config",
  "rayu:harness:rename-session",
  "rayu:harness:restore-session",
  "rayu:harness:runtime-info",
  "rayu:harness:set-effort",
  "rayu:harness:set-model",
  "rayu:harness:set-permission-mode",
  "rayu:harness:set-session-saved",
  "rayu:todos:get",
])

const quitFlow = new QuitFlow({
  runningSessionIds: () => attentionTracker.runningSessionIds,
  stopsWork: () =>
    daemonClient.stopsEngineOnQuit({
      updating: desktopUpdater.willApplyUpdateOnQuit(),
    }),
  restarts: () => desktopUpdater.isRestartRequested,
  onStay: () => desktopUpdater.cancelRestart(),
  showInApp: (prompt) => {
    quitPromptWindow = windows.lastUsed
    if (!quitPromptWindow) return false
    bringToFront(quitPromptWindow)
    quitPromptWindow.send("rayu:desktop:confirm-quit", prompt)
    return true
  },
  askNative: async ({ sessionIds, stopsWork, restarts }) => {
    const count = sessionIds.length
    const options = {
      type: "warning" as const,
      message: `Rayu is still working in ${count === 1 ? "1 chat" : `${count} chats`}`,
      detail: stopsWork
        ? `${restarts ? "Restarting" : "Quitting"} stops this work. Your chats are saved.`
        : "It keeps going after you quit. Open RayuCode again to see the result.",
      buttons: ["Stay", restarts ? "Restart" : "Quit"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }
    const parent = windows.lastUsed?.win
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)
    return response === 1
  },
  // Nothing in the window works while the engine connection closes.
  closeWindows: () => {
    firstAtQuit = windows.first
    for (const win of BrowserWindow.getAllWindows()) win.close()
  },
  cleanup: async () => {
    attentionTracker.reset()
    terminalPty.killAll()
    notificationsBridge.stop()
    authManager.dispose()
    const updatingDesktopApp = desktopUpdater.willApplyUpdateOnQuit()
    await Promise.race([
      daemonClient.shutdown({ stopExternalDesktopInstance: updatingDesktopApp }),
      new Promise<void>((resolve) =>
        setTimeout(resolve, updatingDesktopApp ? 6500 : 4500)
      ),
    ]).catch(() => {})
    const restarts = desktopUpdater.isRestartRequested
    if (!desktopUpdater.applyReadyUpdateOnQuitIfEligible() && restarts) {
      // The installer could not start. Open the app again as it was.
      app.relaunch()
    }
    desktopUpdater.dispose()
    disposeWorkspaceRegistry()
  },
  quit: () => app.quit(),
  forceExit: () => app.exit(0),
})

daemonClient.setWorkingDir(startFolder)
daemonClient.configureDesktopRuntime({
  getWorkspaceDir: currentFolder,
  getWorkspaceDirForSession: (sessionId?: string) =>
    daemonClient.getWorkingDirForSession(sessionId),
  getBrowserCdp: (sessionId?: string) => {
    const appWindow = windowForChat(sessionId)
    return appWindow && browserOf(appWindow)
  },
  onArtifact: emitDesktopArtifact,
})

const trustedOriginOptions = {
  devServerUrl: process.env.VITE_DEV_SERVER_URL,
  distDir: path.join(__dirname, "..", "dist"),
}

/** Two windows can use the same id for a terminal. */
const terminalId = (appWindow: DesktopWindow, id: string) => `${appWindow.id}:${id}`

function resolveSessionExtraRoots(folder: string, sessionId?: string): string[] {
  const sessionDir = sessionId
    ? daemonClient.getWorkingDirForSession(sessionId, folder).trim()
    : undefined
  if (!sessionDir) return []
  if (path.resolve(sessionDir) === path.resolve(folder)) return []
  return [sessionDir]
}

/** The user works on another project in this window. */
function pickFolder(appWindow: DesktopWindow, folder: string): void {
  appWindow.folder = folder
  appWindow.folderPicked = true
  daemonClient.setWorkingDir(folder)
  recordRecentWorkspace(folder)
}

/** The display stays on while one of the windows wants it. */
function syncKeepAwake(): void {
  const wanted = windows.all.some(({ keepAwake }) => keepAwake)
  const started =
    keepAwakeBlockerId !== null && powerSaveBlocker.isStarted(keepAwakeBlockerId)
  if (wanted && !started) {
    keepAwakeBlockerId = powerSaveBlocker.start("prevent-display-sleep")
  } else if (!wanted && started) {
    powerSaveBlocker.stop(keepAwakeBlockerId!)
    keepAwakeBlockerId = null
  }
}

function registerIpcHandlers(): void {
  const assertOwnWindow = (event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">) =>
    assertTrustedSender(
      event,
      trustedOriginOptions,
      windows.all.map(({ win }) => win.webContents)
    )
  const handleTrusted: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertOwnWindow(event)
      const run = async () => listener(event, ...args)
      return REPEATABLE_REQUESTS.has(channel) ? runAgainWhenBack(run) : run()
    })
  /** The window that asks. `handleTrusted` has checked that it is one of ours. */
  const windowOf = ({ sender }: { sender: WebContents }) => windows.of(sender)!
  const folderOf = (event: { sender: WebContents }) => windowOf(event).folder

  // App metadata & version info
  handleTrusted("rayu:app:version-info", async () => {
    const managedEngineVersion = daemonClient.getManagedEngineVersion()
    return {
      appVersion,
      pinnedEngineVersion:
        engineConfigMeta.engineChannel === "latest"
          ? "latest"
          : engineConfigMeta.configuredVersion,
      engineChannel: engineConfigMeta.engineChannel,
      bundledEngineVersion: engineConfigMeta.bundledEngineVersion,
      managedEngineVersion,
      electronVersion: process.versions.electron ?? "",
      nodeVersion: process.versions.node ?? "",
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
    }
  })

  // Daemon lifecycle
  handleTrusted("rayu:daemon:status", async (event) => {
    return daemonClient.getOrProbeStatus(folderOf(event))
  })

  handleTrusted("rayu:daemon:launch", async (event) => {
    return daemonClient.launchOrRetry(folderOf(event))
  })

  handleTrusted("rayu:daemon:open-windows-security", async () => {
    await openWindowsSecurity()
  })

  handleTrusted("rayu:daemon:update-engine", async (_event, rawPayload: unknown) => {
    const parsed = DaemonUpdateEnginePayloadSchema.parse(rawPayload)
    return daemonClient.checkAndUpdateEngine({
      force: parsed?.force ?? true,
      background: false,
    })
  })

  handleTrusted("rayu:daemon:invoke", async (_event, rawPayload: unknown) => {
    const parsed = DaemonInvokePayloadSchema.parse(rawPayload)
    return daemonClient.invoke(parsed.method, parsed.params)
  })

  // Real RayuCode Harness API (@rayu-dev/rayucode-sdk)
  handleTrusted(
    "rayu:harness:list-sessions",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessListSessionsPayloadSchema.parse(rawPayload)
      const status = await daemonClient.getOrProbeStatus(folderOf(event))
      if (!status.connected) {
        return []
      }
      return await daemonClient.listSessions(parsed?.includeArchived ?? false, {
        includeExternal: parsed?.includeExternal ?? true,
        sources: parsed?.sources,
      })
    }
  )

  handleTrusted(
    "rayu:harness:list-external-projects",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessListExternalProjectsPayloadSchema.parse(rawPayload)
      const status = await daemonClient.getOrProbeStatus(folderOf(event))
      if (!status.connected) {
        throw new Error(status.lastError || "Rayu daemon is offline.")
      }
      return await daemonClient.listExternalProjects(parsed?.source)
    }
  )

  handleTrusted(
    "rayu:harness:import-external-sessions",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessImportExternalSessionsPayloadSchema.parse(rawPayload)
      const status = await daemonClient.getOrProbeStatus(folderOf(event))
      if (!status.connected) {
        return { sessions: [], skipped: [] }
      }
      return daemonClient.importExternalSessions(parsed.items, {
        forceResync: parsed.forceResync,
        forkOnConflict: parsed.forkOnConflict,
      })
    }
  )

  handleTrusted(
    "rayu:harness:create-session",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessCreateSessionSchema.parse(rawPayload ?? {})
      return daemonClient.createSession(
        parsed.workingDir ?? folderOf(event),
        parsed.title
      )
    }
  )

  handleTrusted(
    "rayu:harness:session-slash-request",
    async (event, rawPayload: unknown) => {
      const { sessionId } = HarnessSessionIdSchema.parse(rawPayload)
      const request = SessionSlashRequestSchema.parse(
        (rawPayload as { request?: unknown }).request
      )
      const appWindow = windowOf(event)
      const result = await daemonClient.runSessionSlashRequest(sessionId, request)
      windows.sendToOthers(appWindow, "rayu:window:chat-changed", { sessionId })
      return result
    }
  )

  handleTrusted(
    "rayu:harness:rename-session",
    async (event, rawPayload: unknown) => {
      const { sessionId, title } = HarnessRenameSessionSchema.parse(rawPayload)
      const appWindow = windowOf(event)
      await daemonClient.renameSession(sessionId, title)
      sendToListeningWindows(
        { v: 1, ev: "session_renamed", session_id: sessionId, title },
        appWindow
      )
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:set-session-saved",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSetSessionSavedSchema.parse(rawPayload)
      await daemonClient.setSessionSaved(
        parsed.sessionId,
        parsed.saved,
        parsed.label
      )
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:archive-session",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSessionIdSchema.parse(rawPayload)
      await daemonClient.archiveSession(parsed.sessionId)
      await syncSessionArchivedInRegistry(parsed.sessionId, true).catch(() => {})
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:restore-session",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSessionIdSchema.parse(rawPayload)
      await daemonClient.restoreSession(parsed.sessionId)
      await syncSessionArchivedInRegistry(parsed.sessionId, false).catch(
        () => {}
      )
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:attach-session",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSessionIdSchema.parse(rawPayload)
      return daemonClient.attachSession(parsed.sessionId)
    }
  )

  handleTrusted(
    "rayu:harness:fork-session",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessForkSessionSchema.parse(rawPayload)
      return daemonClient.forkSession(parsed.sessionId, {
        ...(parsed.upToMessageIndex !== undefined
          ? { upToMessageIndex: parsed.upToMessageIndex }
          : {}),
        ...(parsed.upToMessageId !== undefined
          ? { upToMessageId: parsed.upToMessageId }
          : {}),
      })
    }
  )

  handleTrusted(
    "rayu:harness:get-history",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessSessionIdSchema.parse(rawPayload)
      if (!parsed.sessionId || parsed.sessionId.startsWith("ses_")) {
        return { messages: [], images: [] }
      }
      const status = await daemonClient.getOrProbeStatus(folderOf(event))
      if (!status.connected) {
        return { messages: [], images: [] }
      }
      return await daemonClient.getHistory(
        parsed.sessionId,
        String(windowOf(event).id)
      )
    }
  )

  handleTrusted(
    "rayu:harness:send-message",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessSendMessageSchema.parse(rawPayload)
      unconfirmedMessages.set(parsed.sessionId, {
        content: parsed.content,
        from: windowOf(event),
      })
      try {
        await daemonClient.sendMessage(
          parsed.sessionId,
          parsed.content,
          parsed.images
        )
      } finally {
        unconfirmedMessages.delete(parsed.sessionId)
      }
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:soft-interrupt",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessSoftInterruptSchema.parse(rawPayload)
      const { clientId = "" } = parsed
      if (clientId) {
        unconfirmedSteers.set(clientId, {
          content: parsed.content,
          from: windowOf(event),
        })
      }
      const result = await daemonClient.softInterrupt(
        parsed.sessionId,
        parsed.content,
        { urgent: parsed.urgent, clientId: parsed.clientId, images: parsed.images }
      )
      if (!result.ok) unconfirmedSteers.delete(clientId)
      return result
    }
  )

  handleTrusted(
    "rayu:harness:cancel-soft-interrupts",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessCancelSoftInterruptsSchema.parse(rawPayload)
      return daemonClient.cancelSoftInterrupts(
        parsed.sessionId,
        parsed.interruptId
      )
    }
  )

  handleTrusted("rayu:harness:cancel", async (_event, rawPayload: unknown) => {
    const parsed = HarnessSessionIdSchema.parse(rawPayload)
    await daemonClient.cancel(parsed.sessionId)
    return { ok: true }
  })

  handleTrusted(
    "rayu:harness:permission-response",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessPermissionResponseSchema.parse(rawPayload)
      await daemonClient.respondToPermission(
        parsed.sessionId,
        parsed.requestId,
        parsed.decision
      )
      // The engine does not tell the program that gave the answer.
      const resolved = {
        v: 1,
        ev: "permission_resolved",
        session_id: parsed.sessionId,
        request_id: parsed.requestId,
      }
      catchUp.record(resolved)
      attentionTracker.handleFrame(resolved)
      sendToListeningWindows(resolved)
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:question-response",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessQuestionResponseSchema.parse(rawPayload)
      await daemonClient.respondToQuestion(
        parsed.sessionId,
        parsed.requestId,
        parsed.response
      )
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:set-permission-mode",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSetPermissionModeSchema.parse(rawPayload)
      return daemonClient.setPermissionMode(parsed.sessionId, parsed.mode)
    }
  )

  handleTrusted(
    "rayu:harness:runtime-info",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSessionIdSchema.parse(rawPayload)
      return daemonClient.getRuntimeInfo(parsed.sessionId)
    }
  )

  handleTrusted(
    "rayu:harness:set-model",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSetModelSchema.parse(rawPayload)
      try {
        return await daemonClient.setModel(parsed.sessionId, parsed.model)
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }
  )

  handleTrusted(
    "rayu:harness:set-effort",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSetEffortSchema.parse(rawPayload)
      try {
        return await daemonClient.setReasoningEffort(
          parsed.sessionId,
          parsed.effort
        )
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }
  )

  handleTrusted(
    "rayu:harness:compact",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessCompactSchema.parse(rawPayload)
      return daemonClient.compact(parsed.sessionId, parsed.instructions)
    }
  )

  handleTrusted(
    "rayu:harness:get-capabilities",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessGetCapabilitiesSchema.parse(rawPayload)
      return daemonClient.getCapabilities(parsed?.sessionId)
    }
  )

  handleTrusted(
    "rayu:harness:get-config",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessGetConfigSchema.parse(rawPayload)
      return daemonClient.getConfig(parsed?.sections)
    }
  )

  handleTrusted(
    "rayu:harness:patch-config",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessPatchConfigSchema.parse(rawPayload)
      return daemonClient.patchConfig(parsed.patch)
    }
  )

  handleTrusted(
    "rayu:harness:runtime-command",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessRuntimeCommandSchema.parse(rawPayload)
      return daemonClient.runtimeCommand(
        parsed.sessionId,
        parsed.command as RuntimeCommand,
        parsed.args ?? []
      )
    }
  )

  handleTrusted(
    "rayu:harness:global-runtime-command",
    async (event, rawPayload: unknown) => {
      const parsed = HarnessGlobalRuntimeCommandSchema.parse(rawPayload)
      return daemonClient.runGlobalRuntimeCommand(
        parsed.command as RuntimeCommand,
        parsed.args ?? [],
        folderOf(event)
      )
    }
  )

  // Session-scoped File Change Summary & Review Engine
  handleTrusted(
    "rayu:file-changes:get",
    async (_event, rawPayload: unknown) => {
      const parsed = FileChangesGetPayloadSchema.parse(rawPayload)
      return daemonClient.getFileChanges(parsed.sessionId)
    }
  )

  handleTrusted(
    "rayu:file-changes:diff",
    async (_event, rawPayload: unknown) => {
      const parsed = FileChangesDiffPayloadSchema.parse(rawPayload)
      return daemonClient.getFileChangeDiff(parsed.sessionId, parsed.path)
    }
  )

  handleTrusted(
    "rayu:file-changes:action",
    async (_event, rawPayload: unknown) => {
      const parsed = FileChangesActionPayloadSchema.parse(rawPayload)
      return daemonClient.fileChangeAction(parsed.sessionId, parsed.action, {
        path: parsed.path,
        force: parsed.force,
      })
    }
  )

  handleTrusted("rayu:todos:get", async (_event, rawPayload: unknown) => {
    const parsed = TodosGetPayloadSchema.parse(rawPayload)
    return daemonClient.getTodos(parsed.sessionId)
  })

  // Real local Workspace & File Reader
  handleTrusted("rayu:workspace:info", async (event) => {
    const folder = folderOf(event)
    recordRecentWorkspace(folder)
    return getWorkspaceInfo(folder)
  })

  handleTrusted("rayu:workspace:set", async (event, rawPayload: unknown) => {
    const parsed = WorkspaceSetPayloadSchema.parse(rawPayload)
    const candidate = path.resolve(parsed.path)
    let stat: fs.Stats
    try {
      stat = fs.statSync(candidate)
    } catch {
      throw new Error(`Workspace directory does not exist: ${candidate}`)
    }
    if (!stat.isDirectory()) {
      throw new Error(`Workspace path is not a directory: ${candidate}`)
    }
    pickFolder(windowOf(event), candidate)
    void ensureRegisteredWorkspace(candidate).catch(() => {})
    return getWorkspaceInfo(candidate)
  })

  handleTrusted(
    "rayu:workspace:ensure",
    async (_event, rawPayload: unknown) => {
      const parsed = WorkspaceEnsurePayloadSchema.parse(rawPayload)
      return ensureRegisteredWorkspace(parsed.path, {
        name: parsed.name,
        unhide: true,
      })
    }
  )

  handleTrusted(
    "rayu:workspace:import-project-group",
    async (_event, rawPayload: unknown) => {
      const parsed = WorkspaceImportProjectGroupPayloadSchema.parse(rawPayload)
      return importProjectGroupInRegistry(parsed.path, {
        name: parsed.name,
        sessionIds: parsed.sessionIds,
      })
    }
  )

  handleTrusted("rayu:workspace:pick-folder", async (event) => {
    const appWindow = windowOf(event)
    const chosen = await pickWorkspaceFolder(appWindow.win)
    if (!chosen) return null
    const folder = path.resolve(chosen)
    pickFolder(appWindow, folder)
    void ensureRegisteredWorkspace(folder).catch(() => {})
    return getWorkspaceInfo(folder)
  })

  handleTrusted("rayu:workspace:pick-files", async (event) => {
    const { win, folder } = windowOf(event)
    return pickWorkspaceFiles(win, folder)
  })

  handleTrusted("rayu:workspace:capture-appshot", async (event) => {
    const image = await event.sender.capturePage()
    const resized = image.resize({ width: 960 })
    return {
      name: `appshot-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`,
      dataUrl: resized.toDataURL(),
    }
  })

  handleTrusted(
    "rayu:workspace:read-file",
    async (event, rawPayload: unknown) => {
      const parsed = WorkspaceReadFilePayloadSchema.parse(rawPayload)
      return readWorkspaceFile(
        folderOf(event),
        parsed.filePath,
        parsed.maxBytes,
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:workspace:write-file",
    async (event, rawPayload: unknown) => {
      const parsed = WorkspaceWriteFilePayloadSchema.parse(rawPayload)
      return writeWorkspaceFile(
        folderOf(event),
        parsed.filePath,
        parsed.content,
        {
          expectedRevision: parsed.expectedRevision,
          force: parsed.force,
        }
      )
    }
  )

  handleTrusted("rayu:workspace:list-files", async (event, payload?: unknown) => {
    const folder = folderOf(event)
    if (payload === undefined) return listWorkspaceFiles(folder)
    const { query, sessionId } = WorkspaceFindMentionsPayloadSchema.parse(payload)
    const root =
      (sessionId ? daemonClient.getWorkingDirForSession(sessionId) : undefined) ||
      folder
    const [folders, directFiles] = await Promise.all([
      findWorkspaceFolders(root, query, 20),
      findDirectWorkspaceFiles(root, query),
    ])
    const files = matchWorkspaceMentions(
      [
        ...listWorkspaceFiles(root).map(({ path, name }) => ({
          path,
          name,
          isDirectory: false,
        })),
        ...directFiles,
      ],
      query,
      20
    )
    return matchWorkspaceMentions([...folders, ...files], query, 16)
  })

  handleTrusted(
    "rayu:workspace:resolve-dropped",
    async (_event, rawPayload: unknown) => {
      const { paths } = WorkspaceResolveDroppedPayloadSchema.parse(rawPayload)
      return resolveDroppedReferences(paths)
    }
  )

  handleTrusted("rayu:workspace:list-recent", async () => {
    return readRecentWorkspaces()
  })

  // Persistent Desktop Settings & Local Sessions
  handleTrusted("rayu:storage:get-preferences", async () => {
    return readDesktopPreferences()
  })

  handleTrusted(
    "rayu:storage:update-preferences",
    async (event, rawPayload: unknown) => {
      const parsed = StoragePreferencesPatchSchema.parse(rawPayload)
      const saved = writeDesktopPreferences(parsed)
      windows.sendToOthers(windowOf(event), "rayu:storage:preferences-changed", saved)
      if (parsed.autoUpdateEngine !== undefined) {
        daemonClient.setAutoUpdateEngineEnabled(parsed.autoUpdateEngine)
      }
      return saved
    }
  )

  handleTrusted("rayu:storage:get-sessions", async () => {
    return readDesktopSessionStore()
  })

  handleTrusted(
    "rayu:storage:save-sessions",
    async (_event, rawPayload: unknown) => {
      const parsed = StorageSessionStoreSchema.parse(rawPayload)
      return writeDesktopSessionStore(parsed)
    }
  )

  handleTrusted("rayu:storage:get-templates", async () => {
    return readCustomTemplates()
  })

  handleTrusted(
    "rayu:storage:save-template",
    async (_event, rawPayload: unknown) => {
      const parsed = StorageSaveTemplateSchema.parse(rawPayload)
      return saveCustomTemplate(parsed)
    }
  )

  handleTrusted(
    "rayu:storage:delete-template",
    async (_event, rawPayload: unknown) => {
      const parsed = StorageDeleteTemplateSchema.parse(rawPayload)
      return deleteCustomTemplate(parsed.id)
    }
  )

  handleTrusted("rayu:storage:get-sidebar-state", async () => {
    return readSidebarState()
  })

  handleTrusted(
    "rayu:storage:save-sidebar-state",
    async (event, rawPayload: unknown) => {
      const parsed = StorageSidebarStateSchema.parse(rawPayload)
      const appWindow = windowOf(event)
      const saved = await writeSidebarState(parsed)
      windows.sendToOthers(appWindow, "rayu:storage:sidebar-changed", saved)
      return saved
    }
  )

  // Real Local Extensions (MCP servers, Skills, Memory files)
  handleTrusted("rayu:extensions:list", async (event) => {
    return listLocalExtensions(folderOf(event))
  })

  handleTrusted(
    "rayu:extensions:upsert-mcp",
    async (event, rawPayload: unknown) => {
      const folder = folderOf(event)
      const parsed = ExtensionUpsertMcpSchema.parse(rawPayload)
      const snapshot = upsertLocalMcpServer(folder, parsed)
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      let daemonReloaded = false
      let reloadError: string | undefined
      try {
        await daemonClient.runGlobalRuntimeCommand(
          "mcp",
          ["reload"],
          folder
        )
        daemonReloaded = true
      } catch (err) {
        reloadError = err instanceof Error ? err.message : String(err)
      }
      return {
        ...snapshot,
        diskSaved: true,
        daemonReloaded,
        ...(reloadError ? { reloadError } : {}),
      }
    }
  )

  handleTrusted(
    "rayu:extensions:remove-mcp",
    async (event, rawPayload: unknown) => {
      const folder = folderOf(event)
      const parsed = ExtensionRemoveMcpSchema.parse(rawPayload)
      const snapshot = removeLocalMcpServer(
        folder,
        parsed.id,
        parsed.scope
      )
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      let daemonReloaded = false
      let reloadError: string | undefined
      try {
        await daemonClient.runGlobalRuntimeCommand(
          "mcp",
          ["reload"],
          folder
        )
        daemonReloaded = true
      } catch (err) {
        reloadError = err instanceof Error ? err.message : String(err)
      }
      return {
        ...snapshot,
        diskSaved: true,
        daemonReloaded,
        ...(reloadError ? { reloadError } : {}),
      }
    }
  )

  handleTrusted(
    "rayu:extensions:create-skill",
    async (event, rawPayload: unknown) => {
      const folder = folderOf(event)
      const parsed = ExtensionCreateSkillSchema.parse(rawPayload)
      const snapshot = createLocalSkill(folder, parsed)
      await daemonClient
        .runGlobalRuntimeCommand("skills", ["reload"], folder)
        .catch(() => {})
      return snapshot
    }
  )

  handleTrusted(
    "rayu:extensions:install-skill",
    async (event, rawPayload: unknown) => {
      const folder = folderOf(event)
      const parsed = ExtensionInstallSkillSchema.parse(rawPayload)
      const scope = parsed.scope === "project" ? "project" : "global"
      const engineArgs = ["install", parsed.source]
      if (parsed.skills) {
        for (const sk of parsed.skills) {
          engineArgs.push("--skill", sk)
        }
      }
      if (scope === "project") {
        engineArgs.push("--scope", "project")
      }

      try {
        const res = await daemonClient.runGlobalRuntimeCommand(
          "skills",
          engineArgs,
          folder
        )
        const dataObj =
          res.data && typeof res.data === "object"
            ? (res.data as Record<string, unknown>)
            : {}
        const installed = Array.isArray(dataObj.installed_skills)
          ? dataObj.installed_skills
          : []
        return {
          ok: true,
          source:
            typeof dataObj.install_source === "string"
              ? dataObj.install_source
              : parsed.source,
          installedCount: installed.length,
          message:
            res.message ||
            `Installed ${installed.length} skill${installed.length === 1 ? "" : "s"}.`,
          snapshot: listLocalExtensions(folder),
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const fallbackAllowed =
          isUnsupportedSkillsInstallError(msg) ||
          msg.toLowerCase().includes("not connected") ||
          msg.toLowerCase().includes("unavailable") ||
          msg.toLowerCase().includes("enoent") ||
          msg.toLowerCase().includes("econnrefused")
        if (!fallbackAllowed) {
          throw err
        }
      }

      const outcome = await installSkillsFromSource({
        source: parsed.source,
        skills: parsed.skills,
        scope,
        workspaceDir: folder,
      })
      await daemonClient
        .runGlobalRuntimeCommand("skills", ["reload"], folder)
        .catch(() => {})
      return {
        ok: true,
        source: outcome.source,
        installedCount: outcome.installed.length,
        message: `Installed ${outcome.installed.length} skill${outcome.installed.length === 1 ? "" : "s"} from ${outcome.source}.`,
        snapshot: listLocalExtensions(folder),
      }
    }
  )

  handleTrusted(
    "rayu:extensions:toggle-skill",
    async (event, rawPayload: unknown) => {
      const parsed = ExtensionToggleSkillSchema.parse(rawPayload)
      return toggleLocalSkill(folderOf(event), parsed.skillId)
    }
  )

  handleTrusted(
    "rayu:extensions:read-instruction",
    async (event, rawPayload: unknown) => {
      const parsed = ExtensionReadInstructionSchema.parse(rawPayload)
      return readInstructionFile(folderOf(event), parsed.filePath)
    }
  )

  handleTrusted(
    "rayu:extensions:write-instruction",
    async (event, rawPayload: unknown) => {
      const parsed = ExtensionWriteInstructionSchema.parse(rawPayload)
      return writeInstructionFile(
        folderOf(event),
        parsed.filePath,
        parsed.content
      )
    }
  )

  // Real Git Changes & Diff Engine
  handleTrusted("rayu:git:changes", async (event) => {
    return getGitChanges(folderOf(event))
  })

  handleTrusted(
    "rayu:git:file-diff",
    async (event, rawPayload: unknown) => {
      const parsed = GitFileDiffPayloadSchema.parse(rawPayload)
      return getGitFileDiff(folderOf(event), parsed.filePath)
    }
  )

  handleTrusted(
    "rayu:git:toggle-stage",
    async (event, rawPayload: unknown) => {
      const parsed = GitToggleStagePayloadSchema.parse(rawPayload)
      return toggleGitStage(folderOf(event), parsed.filePath, parsed.staged)
    }
  )

  handleTrusted("rayu:git:stage-all", async (event, rawPayload: unknown) => {
    const parsed = GitStageAllPayloadSchema.parse(rawPayload)
    return setAllGitStaged(folderOf(event), parsed.staged)
  })

  handleTrusted(
    "rayu:git:discard-file",
    async (event, rawPayload: unknown) => {
      const parsed = GitDiscardFilePayloadSchema.parse(rawPayload)
      return discardGitFile(folderOf(event), parsed.filePath)
    }
  )

  handleTrusted("rayu:git:commit", async (event, rawPayload: unknown) => {
    const parsed = GitCommitPayloadSchema.parse(rawPayload)
    return commitGitStaged(folderOf(event), parsed.message)
  })

  handleTrusted("rayu:git:create-pr", async (event, rawPayload: unknown) => {
    const parsed = GitCreatePrPayloadSchema.parse(rawPayload)
    return createGitPullRequest(folderOf(event), parsed)
  })

  handleTrusted("rayu:git:commits", async (event) => {
    return getGitCommits(folderOf(event), 30)
  })

  handleTrusted("rayu:git:branches", async (event) => {
    return listGitBranches(folderOf(event))
  })

  handleTrusted(
    "rayu:git:checkout",
    async (event, rawPayload: unknown) => {
      const parsed = GitCheckoutBranchPayloadSchema.parse(rawPayload)
      return checkoutGitBranch(folderOf(event), parsed.branch)
    }
  )

  handleTrusted(
    "rayu:git:create-branch",
    async (event, rawPayload: unknown) => {
      const parsed = GitCreateBranchPayloadSchema.parse(rawPayload)
      return createGitBranch(
        folderOf(event),
        parsed.branch,
        parsed.checkout ?? true
      )
    }
  )

  handleTrusted("rayu:git:fetch", async (event) => {
    return fetchGitOrigin(folderOf(event))
  })

  handleTrusted("rayu:git:pull", async (event) => {
    return pullGitBranch(folderOf(event))
  })

  handleTrusted("rayu:git:push", async (event, rawPayload: unknown) => {
    const parsed = GitPushPayloadSchema.parse(rawPayload)
    return pushGitBranch(folderOf(event), parsed?.setUpstream ?? true)
  })

  handleTrusted("rayu:git:init", async (event) => {
    return initGitRepo(folderOf(event))
  })

  handleTrusted(
    "rayu:git:create-worktree",
    async (event, rawPayload: unknown) => {
      const parsed = GitCreateWorktreePayloadSchema.parse(rawPayload ?? {})
      const appWindow = windowOf(event)
      const created = await createGitWorktree(appWindow.folder, parsed.baseBranch)
      // Only switch the active Desktop workspace when explicitly requested
      // (default true for the workspace switcher; false for swarm worker isolation).
      if (created.ok && created.path && parsed.switchWorkspace !== false) {
        pickFolder(appWindow, path.resolve(created.path))
      }
      return created
    }
  )

  // Real Local Shell Terminal Runner & Interactive OS PTY Sessions
  handleTrusted("rayu:terminal:run", async (event, rawPayload: unknown) => {
    const parsed = TerminalRunPayloadSchema.parse(rawPayload)
    return runTerminalCommand(folderOf(event), parsed.command)
  })

  handleTrusted(
    "rayu:terminal:pty-create",
    async (event, rawPayload: unknown) => {
      const parsed = TerminalPtyCreatePayloadSchema.parse(rawPayload)
      const appWindow = windowOf(event)
      return terminalPty.create({
        sessionId: terminalId(appWindow, parsed.sessionId),
        cwd: parsed.cwd,
        fallbackCwd: appWindow.folder,
        cols: parsed.cols,
        rows: parsed.rows,
        onData: (data) => {
          appWindow.send("rayu:terminal:pty-data", {
            sessionId: parsed.sessionId,
            data,
          })
        },
        onExit: (exitCode) => {
          appWindow.send("rayu:terminal:pty-exit", {
            sessionId: parsed.sessionId,
            exitCode,
          })
        },
      })
    }
  )

  handleTrusted(
    "rayu:terminal:pty-write",
    async (event, rawPayload: unknown) => {
      const parsed = TerminalPtyWritePayloadSchema.parse(rawPayload)
      return terminalPty.write(
        terminalId(windowOf(event), parsed.sessionId),
        parsed.data
      )
    }
  )

  handleTrusted(
    "rayu:terminal:pty-resize",
    async (event, rawPayload: unknown) => {
      const parsed = TerminalPtyResizePayloadSchema.parse(rawPayload)
      return terminalPty.resize(
        terminalId(windowOf(event), parsed.sessionId),
        parsed.cols,
        parsed.rows
      )
    }
  )

  handleTrusted(
    "rayu:terminal:pty-kill",
    async (event, rawPayload: unknown) => {
      const parsed = TerminalPtyKillPayloadSchema.parse(rawPayload)
      return terminalPty.kill(terminalId(windowOf(event), parsed.sessionId))
    }
  )

  // Real Rayu Cloud Authentication (OAuth loopback + API key + live credits/models)
  handleTrusted("rayu:auth:state", async () => {
    return authManager.getState()
  })

  handleTrusted("rayu:auth:refresh", async () => {
    return authManager.refreshAccountDetails()
  })

  handleTrusted(
    "rayu:auth:model-access-detail",
    async (_event, rawPayload: unknown) => {
      const parsed = AuthModelAccessCodePayloadSchema.parse(rawPayload)
      return authManager.getModelAccessDetail(parsed.modelCode)
    }
  )

  handleTrusted(
    "rayu:auth:accept-model-policy",
    async (_event, rawPayload: unknown) => {
      const parsed = AuthAcceptModelPolicyPayloadSchema.parse(rawPayload)
      const detail = await authManager.acceptModelPolicy(parsed)
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      return detail
    }
  )

  handleTrusted(
    "rayu:auth:cancel-model-access-request",
    async (_event, rawPayload: unknown) => {
      const parsed = AuthModelAccessCodePayloadSchema.parse(rawPayload)
      const detail = await authManager.cancelModelAccessRequest(parsed.modelCode)
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      return detail
    }
  )

  handleTrusted("rayu:auth:sign-in-browser", async () => {
    const state = await authManager.signInWithBrowser()
    await daemonClient.notifyAuthChanged("rayu").catch(() => {})
    return state
  })

  handleTrusted("rayu:auth:cancel-sign-in", async () => {
    return authManager.cancelBrowserSignIn()
  })

  handleTrusted(
    "rayu:auth:sign-in-apikey",
    async (_event, rawPayload: unknown) => {
      const parsed = AuthApiKeyPayloadSchema.parse(rawPayload)
      const normalizedKey = normalizeRayuApiKeyInput(parsed.apiKey)
      const state = await authManager.signInWithApiKey(normalizedKey)
      await daemonClient.setApiKey("rayu", normalizedKey).catch(() => {})
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      return state
    }
  )

  handleTrusted(
    "rayu:auth:complete-callback",
    async (_event, rawPayload: unknown) => {
      const parsed = AuthCallbackUrlPayloadSchema.parse(rawPayload)
      const state = await authManager.completeManualCallback(parsed.callbackUrl)
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      return state
    }
  )

  handleTrusted("rayu:auth:set-limit-mode", async (_event, rawPayload: unknown) => {
    const parsed = AuthLimitModePayloadSchema.parse(rawPayload)
    return authManager.setLimitMode(parsed.mode)
  })

  handleTrusted("rayu:auth:sign-out", async () => {
    const priorMethod = authManager.getState().method
    const state = await authManager.signOut()
    if (shouldClearSharedApiKeyOnSignOut(priorMethod, isRayuProductIsolation())) {
      await daemonClient.clearApiKey("rayu").catch(() => {})
    }
    await daemonClient.notifyAuthChanged("rayu").catch(() => {})
    return state
  })

  // Direct Rayu Cloud Gateway Streaming (works immediately after sign-in even before Rust daemon starts)
  handleTrusted(
    "rayu:cloud:stream-chat",
    async (event, rawPayload: unknown) => {
      const parsed = CloudStreamChatPayloadSchema.parse(rawPayload)
      const appWindow = windowOf(event)
      void authManager
        .streamCloudChat({
          sessionId: parsed.sessionId,
          model: parsed.model,
          reasoningEffort: parsed.reasoningEffort,
          messages: parsed.messages,
          workspaceDir: appWindow.folder,
          browserCdp: browserOf(appWindow),
          onArtifact: emitDesktopArtifact,
          onEvent: sendEngineFrame,
        })
        .catch((err: unknown) => {
          sendEngineFrame({
            ev: "turn_stopped",
            session_id: parsed.sessionId,
            reason: "failure",
            message:
              err instanceof Error ? err.message : "Rayu Cloud stream failed",
          })
        })
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:cloud:cancel-stream",
    async (_event, rawPayload: unknown) => {
      const parsed = CloudCancelStreamPayloadSchema.parse(rawPayload)
      authManager.cancelStream(parsed.sessionId)
      return { ok: true }
    }
  )

  // Native OS Actions
  handleTrusted(
    "rayu:native:open-excel",
    async (event, rawPayload: unknown) => {
      const parsed = OpenInExcelPayloadSchema.parse(rawPayload)
      return openInExcel(
        parsed.filePath,
        folderOf(event),
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:open-word",
    async (event, rawPayload: unknown) => {
      const parsed = OpenInWordPayloadSchema.parse(rawPayload)
      return openInWord(
        parsed.filePath,
        folderOf(event),
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:open-powerpoint",
    async (event, rawPayload: unknown) => {
      const parsed = OpenInPowerPointPayloadSchema.parse(rawPayload)
      return openInPowerPoint(parsed, folderOf(event))
    }
  )

  handleTrusted(
    "rayu:native:open-vscode",
    async (event, rawPayload: unknown) => {
      const parsed = OpenInVSCodePayloadSchema.parse(rawPayload)
      return openInVSCode(
        parsed.targetPath,
        parsed.line,
        folderOf(event),
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:open-external",
    async (_event, rawPayload: unknown) => {
      const parsed = OpenExternalPayloadSchema.parse(rawPayload)
      return openExternal(parsed.url)
    }
  )

  handleTrusted(
    "rayu:native:reveal-in-finder",
    async (_event, rawPayload: unknown) => {
      const parsed = RevealInFinderPayloadSchema.parse(rawPayload)
      return revealInFinder(parsed.targetPath)
    }
  )

  handleTrusted(
    "rayu:native:open-path",
    async (event, rawPayload: unknown) => {
      const parsed = OpenPathPayloadSchema.parse(rawPayload)
      return openPathInDefaultApp(
        parsed.filePath,
        folderOf(event),
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:keep-awake",
    async (event, rawPayload: unknown) => {
      const { enabled } = KeepAwakePayloadSchema.parse(rawPayload)
      windowOf(event).keepAwake = enabled
      syncKeepAwake()
      return { ok: true, enabled }
    }
  )

  // Real Microsoft Office (.xlsx / .csv / .tsv / .pptx / .docx) Engine
  handleTrusted("rayu:office:pick-excel", async (event) => {
    const { win, folder } = windowOf(event)
    const result = await dialog.showOpenDialog(win, {
      title: "Open Spreadsheet",
      properties: ["openFile"],
      filters: [
        {
          name: "Spreadsheets & Delimited Data",
          extensions: ["xlsx", "xlsm", "csv", "tsv"],
        },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    allowExternalOfficePath(result.filePaths[0])
    return readRealExcelWorkbook(folder, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-excel",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeReadExcelPayloadSchema.parse(rawPayload)
      return readRealExcelWorkbook(
        folderOf(event),
        parsed.filePath,
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:office:write-excel",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeWriteExcelPayloadSchema.parse(rawPayload)
      return writeRealExcelWorkbook(folderOf(event), parsed)
    }
  )

  handleTrusted("rayu:office:pick-pptx", async (event) => {
    const { win, folder } = windowOf(event)
    const result = await dialog.showOpenDialog(win, {
      title: "Open PowerPoint Presentation",
      properties: ["openFile"],
      filters: [{ name: "PowerPoint Decks", extensions: ["pptx"] }],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    allowExternalOfficePath(result.filePaths[0])
    return readRealPowerPointDeck(folder, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-pptx",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeReadPptxPayloadSchema.parse(rawPayload)
      return readRealPowerPointDeck(
        folderOf(event),
        parsed.filePath,
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:office:create-pptx",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeCreatePptxPayloadSchema.parse(rawPayload)
      return createRealPowerPointDeck(folderOf(event), parsed)
    }
  )

  handleTrusted("rayu:office:pick-word", async (event) => {
    const { win, folder } = windowOf(event)
    const result = await dialog.showOpenDialog(win, {
      title: "Open Word Document",
      properties: ["openFile"],
      filters: [{ name: "Word Documents", extensions: ["docx"] }],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    allowExternalOfficePath(result.filePaths[0])
    return readRealWordDocument(folder, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-word",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeReadWordPayloadSchema.parse(rawPayload)
      return readRealWordDocument(
        folderOf(event),
        parsed.filePath,
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:office:write-word",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeWriteWordPayloadSchema.parse(rawPayload)
      return writeRealWordDocument(folderOf(event), parsed)
    }
  )

  handleTrusted("rayu:office:pick-markdown", async (event) => {
    const { win, folder } = windowOf(event)
    const result = await dialog.showOpenDialog(win, {
      title: "Open Markdown Document",
      properties: ["openFile"],
      filters: [
        { name: "Markdown Documents", extensions: ["md", "mdx", "markdown"] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    allowExternalOfficePath(result.filePaths[0])
    return readRealMarkdownFile(folder, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-markdown",
    async (event, rawPayload: unknown) => {
      const parsed = OfficeReadMarkdownPayloadSchema.parse(rawPayload)
      return readRealMarkdownFile(
        folderOf(event),
        parsed.filePath,
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  // Local Media & PDF Streaming Bridge (rayu-media://)
  handleTrusted(
    "rayu:media:inspect",
    async (event, rawPayload: unknown) => {
      const parsed = MediaInspectPayloadSchema.parse(rawPayload)
      return inspectMediaFile(
        folderOf(event),
        parsed.filePath,
        resolveSessionExtraRoots(folderOf(event), parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:media:pick",
    async (event, rawPayload: unknown) => {
      const parsed = MediaPickPayloadSchema.parse(rawPayload)
      const category = parsed?.category ?? "any"
      const filters = MEDIA_PICKER_FILTERS[category] ?? MEDIA_PICKER_FILTERS.any
      const titleMap: Record<string, string> = {
        video: "Open Video File",
        audio: "Open Audio File",
        image: "Open Image File",
        pdf: "Open PDF Document",
        any: "Open Media or Document",
      }
      const { win, folder } = windowOf(event)
      const result = await dialog.showOpenDialog(win, {
        title: titleMap[category] ?? "Open File",
        properties: ["openFile"],
        filters,
      })
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      allowExternalMediaPath(result.filePaths[0])
      return inspectMediaFile(folder, result.filePaths[0])
    }
  )

  // Native Electron CDP Browser Automation (controls the live right-sidebar <webview>)
  handleTrusted(
    "rayu:browser:cdp-navigate",
    async (event, rawPayload: unknown) => {
      const parsed = BrowserCdpNavigateSchema.parse(rawPayload)
      return browserOf(windowOf(event)).navigate(parsed.url)
    }
  )

  handleTrusted("rayu:browser:cdp-snapshot", async (event) => {
    return browserOf(windowOf(event)).snapshot()
  })

  handleTrusted(
    "rayu:browser:cdp-click",
    async (event, rawPayload: unknown) => {
      const parsed = BrowserCdpClickSchema.parse(rawPayload)
      return browserOf(windowOf(event)).click(parsed.ref)
    }
  )

  handleTrusted(
    "rayu:browser:cdp-type",
    async (event, rawPayload: unknown) => {
      const parsed = BrowserCdpTypeSchema.parse(rawPayload)
      return browserOf(windowOf(event)).type(parsed.ref, parsed.text, parsed.submit)
    }
  )

  handleTrusted("rayu:browser:cdp-screenshot", async (event) => {
    return browserOf(windowOf(event)).screenshot()
  })

  // Real Telegram Remote (backed by Rust rayu daemon telegram_remote & telegram_bridge)
  handleTrusted("rayu:telegram:state", async () => {
    return telegramManager.getState()
  })

  handleTrusted(
    "rayu:telegram:start-hosted",
    async (_event, rawPayload: unknown) => {
      const parsed = TelegramStartHostedSchema.parse(rawPayload ?? {})
      return telegramManager.startHosted(Boolean(parsed.replaceExisting))
    }
  )

  handleTrusted(
    "rayu:telegram:connect-bot-token",
    async (_event, rawPayload: unknown) => {
      const parsed = TelegramConnectBotTokenSchema.parse(rawPayload)
      return telegramManager.connectBotToken(parsed)
    }
  )

  handleTrusted(
    "rayu:telegram:disconnect",
    async (_event, rawPayload: unknown) => {
      const parsed = TelegramDisconnectSchema.parse(rawPayload ?? {})
      return telegramManager.disconnect(Boolean(parsed.localOnly))
    }
  )

  handleTrusted(
    "rayu:telegram:resolve-approval",
    async (_event, rawPayload: unknown) => {
      const parsed = TelegramResolveApprovalSchema.parse(rawPayload)
      return telegramManager.resolveApproval(parsed.approvalId, parsed.decision)
    }
  )

  handleTrusted(
    "rayu:telegram:set-remote-uninstall",
    async (_event, rawPayload: unknown) => {
      const parsed = TelegramSetRemoteUninstallSchema.parse(rawPayload)
      return telegramManager.setRemoteUninstall(parsed.enabled)
    }
  )

  handleTrusted(
    "rayu:telegram:select-session",
    async (_event, rawPayload: unknown) => {
      const parsed = TelegramSelectSessionSchema.parse(rawPayload)
      return telegramManager.selectSession(parsed.sessionId)
    }
  )

  handleTrusted("rayu:telegram:ping", async () => {
    return telegramManager.sendTestPing()
  })

  // Real Subagent Models & Agent Personas (backed by Rust daemon `agents` + `subagent_model`)
  const agentsOf = (event: { sender: WebContents }) => {
    const appWindow = windowOf(event)
    return new RayuAgentsManager(daemonClient, () => appWindow.folder)
  }
  handleTrusted("rayu:agents:state", async (event, rawPayload: unknown) => {
    const parsed = AgentsGetStateSchema.parse(rawPayload ?? undefined)
    return agentsOf(event).getState(parsed?.sessionId)
  })

  handleTrusted(
    "rayu:agents:set-role-model",
    async (event, rawPayload: unknown) => {
      const parsed = AgentsSetRoleModelSchema.parse(rawPayload)
      return agentsOf(event).setRoleModel(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:set-subagent-model",
    async (event, rawPayload: unknown) => {
      const parsed = AgentsSetSubagentModelSchema.parse(rawPayload)
      return agentsOf(event).setSubagentModel(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:set-subagent-effort",
    async (event, rawPayload: unknown) => {
      const parsed = AgentsSetSubagentEffortSchema.parse(rawPayload)
      return agentsOf(event).setSubagentEffort(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:upsert-profile",
    async (event, rawPayload: unknown) => {
      const parsed = AgentsUpsertProfileSchema.parse(rawPayload)
      return agentsOf(event).upsertProfile(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:delete-profile",
    async (event, rawPayload: unknown) => {
      const parsed = AgentsDeleteProfileSchema.parse(rawPayload)
      return agentsOf(event).deleteProfile(parsed)
    }
  )

  // Desktop Auto-Updater (CLI-style SHA-256 verified GitHub Releases)
  handleTrusted("rayu:updater:state", async () => {
    return desktopUpdater.getState()
  })

  handleTrusted(
    "rayu:updater:check",
    async (_event, rawPayload: unknown) => {
      const parsed = UpdaterCheckPayloadSchema.parse(rawPayload ?? undefined)
      return desktopUpdater.checkForUpdates({
        force: parsed?.force ?? true,
        channel: parsed?.channel,
      })
    }
  )

  handleTrusted("rayu:updater:download", async () => {
    return desktopUpdater.downloadUpdate()
  })

  handleTrusted(
    "rayu:updater:install",
    async (_event, rawPayload: unknown) => {
      const parsed = UpdaterInstallPayloadSchema.parse(rawPayload ?? undefined)
      return (parsed?.relaunch ?? true)
        ? desktopUpdater.restartToUpdate()
        : desktopUpdater.installUpdate({ relaunch: false })
    }
  )

  handleTrusted(
    "rayu:updater:dismiss",
    async (_event, rawPayload: unknown) => {
      const parsed = UpdaterDismissPayloadSchema.parse(rawPayload ?? undefined)
      return desktopUpdater.dismissUpdate(parsed?.version)
    }
  )

  handleTrusted(
    "rayu:updater:set-preferences",
    async (_event, rawPayload: unknown) => {
      const parsed = UpdaterPreferencesPayloadSchema.parse(rawPayload)
      return desktopUpdater.setPreferences(parsed)
    }
  )

  desktopUpdater.on("state-changed", (updateState: DesktopUpdateState) => {
    windows.sendToAll("rayu:updater:state-changed", updateState)
  })

  // Admin Pop Messages / Cross-product Notifications
  handleTrusted("rayu:notifications:state", async () => {
    return notificationsBridge.getState()
  })

  handleTrusted("rayu:notifications:refresh", async () => {
    return notificationsBridge.refresh()
  })

  handleTrusted(
    "rayu:notifications:mark-seen",
    async (_event, rawPayload: unknown) => {
      const parsed = NotificationsMarkSeenPayloadSchema.parse(rawPayload)
      return notificationsBridge.markSeen(parsed.ids)
    }
  )

  notificationsBridge.on("changed", (snapshot: PopMessagesSnapshot) => {
    windows.sendToAll("rayu:notifications:changed", snapshot)
  })

  handleTrusted("rayu:desktop:quit-reply", async (_event, rawPayload: unknown) => {
    const { id, action } = QuitReplyPayloadSchema.parse(rawPayload)
    quitFlow.reply(id, action)
  })

  handleTrusted(
    "rayu:desktop:title-row-zoom",
    async (event, rawPayload: unknown) => {
      const { zoom } = TitleRowZoomPayloadSchema.parse(rawPayload)
      if (process.platform !== "darwin") return
      windowOf(event).win.setWindowButtonPosition(windowButtonPosition(zoom))
    }
  )

  // Windows and their tabs
  ipcMain.on("rayu:window:start", (event) => {
    // The page waits for an answer in any case, and gets the first value set here.
    let start: WindowStart | null = null
    try {
      assertOwnWindow(event)
      const { tabs, folder, folderPicked } = windowOf(event)
      start = { tabs, folder: folderPicked ? folder : null }
    } catch {
      // Not one of our windows.
    }
    event.returnValue = start
  })

  handleTrusted("rayu:window:ready", async (event) => {
    const appWindow = windowOf(event)
    if (appWindow.ready) return
    for (const frame of catchUp.frames()) appWindow.send("rayu:harness:event", frame)
    appWindow.ready = true
  })

  handleTrusted("rayu:window:open", async (event, rawPayload: unknown) => {
    const parsed = WindowOpenPayloadSchema.parse(rawPayload)
    await openWindow({ from: windowOf(event), chat: parsed?.chat })
  })

  handleTrusted("rayu:window:report", async (event, rawPayload: unknown) => {
    const report: WindowReport = WindowReportPayloadSchema.parse(rawPayload)
    Object.assign(windowOf(event), report)
    daemonClient.setOpenSessions(windows.openSessionIds)
    nameWindows()
    saveTabsOfFirstWindow()
  })

  // Push events -> Renderer
  let syncingIsolation = false
  daemonClient.on("status", (status) => {
    windows.sendToAll("rayu:daemon:status-changed", status)
    if (status && !status.connected) {
      attentionTracker.reset()
      catchUp.clear()
    }
    let isolationChanged: boolean
    syncingIsolation = true
    try {
      isolationChanged = syncDesktopAuthFromDaemonStatus(authManager, status)
    } finally {
      syncingIsolation = false
    }
    if (isolationChanged && authManager.getState().signedIn) {
      // Mirror any freshly promoted auth/desktop.json into desktop-instance
      // (copy fallback on Windows) and instruct the newly connected daemon to
      // reload credentials immediately without stealing window focus.
      void daemonClient.notifyAuthChanged("rayu").catch(() => {})
    }
    if (status?.connected && status.mode === "live") {
      void migrateLegacyEngineSettingsOnce({
        getConfig: () => daemonClient.getConfig(),
        patchConfig: (patch) => daemonClient.patchConfig(patch),
      }).catch(() => {})
    }
  })

  const harnessEventCoalescer = new HostDeltaCoalescer<ServerFrame>(
    sendEngineFrame,
    { windowMs: 16 }
  )

  daemonClient.on("harness-event", (frame: ServerFrame) => {
    harnessEventCoalescer.push(frame)
    attentionTracker.handleFrame(frame)
  })

  // Not `before-quit`: that quit can still be cancelled by the user.
  app.once("will-quit", () => {
    harnessEventCoalescer.flushAll()
    harnessEventCoalescer.dispose()
  })

  subscribeExternalWorkspaceChanges((state) => {
    windows.sendToAll("rayu:storage:sidebar-changed", state)
  })

  let wasSignedIn = authManager.getState().signedIn
  authManager.on("auth-changed", (state: RayuAuthState) => {
    windows.sendToAll("rayu:auth:changed", state)
    if (!syncingIsolation && state.signedIn && !wasSignedIn) {
      if (windows.lastUsed) bringToFront(windows.lastUsed)
      void daemonClient.notifyAuthChanged("rayu").then(() => {
        if (!daemonClient.getStatus().connected) {
          void daemonClient.checkConnection(currentFolder())
        }
      })
    }
    wasSignedIn = state.signedIn
  })
}

/** Centers the 14px macOS window buttons in the 46px title row at this zoom. */
function windowButtonPosition(zoom: number): { x: number; y: number } {
  return { x: 16, y: Math.max(4, Math.round((46 * zoom - 14) / 2)) }
}

/** The system lists windows by name, so several of them say which chat they show. */
function nameWindows(): void {
  const several = windows.all.length > 1
  for (const { win, tabs } of windows.all) {
    const title = several ? tabs?.tabs[tabs.active]?.title : ""
    win.setTitle(title ? `${title} - RayuCode` : "RayuCode")
  }
}

/** The project of an old chat can be gone. */
function isFolder(candidate: string): boolean {
  return fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory() ?? false
}

/** Its place and its tabs come back after a restart. */
const firstWindow = () => firstAtQuit ?? windows.first
let savedTabs = ""

function saveTabsOfFirstWindow(): void {
  const tabs = firstWindow()?.tabs
  if (!tabs || JSON.stringify(tabs) === savedTabs) return
  savedTabs = JSON.stringify(tabs)
  writeWindowTabs(tabs)
}

/** The first window comes back where it was. Others open beside the one they come from. */
function windowBounds(from?: DesktopWindow) {
  if (from) {
    const { win } = from
    const bounds = win.getNormalBounds()
    return placeBeside(bounds, screen.getDisplayMatching(bounds).workArea)
  }

  const primaryWorkArea = screen.getPrimaryDisplay().workArea
  const defaultWidth = Math.min(
    1680,
    Math.max(1280, Math.round(primaryWorkArea.width * 0.92))
  )
  const defaultHeight = Math.min(
    1060,
    Math.max(820, Math.round(primaryWorkArea.height * 0.92))
  )
  const savedBounds = readWindowBounds()
  const isSavedBoundsVisible =
    savedBounds !== null &&
    savedBounds.x !== undefined &&
    savedBounds.y !== undefined &&
    screen.getAllDisplays().some((display) => {
      const wa = display.workArea
      return (
        savedBounds.x! + savedBounds.width > wa.x + 80 &&
        savedBounds.x! < wa.x + wa.width - 80 &&
        savedBounds.y! + savedBounds.height > wa.y + 80 &&
        savedBounds.y! < wa.y + wa.height - 80
      )
    })

  return {
    width: savedBounds
      ? Math.min(primaryWorkArea.width, Math.max(1024, savedBounds.width))
      : Math.min(primaryWorkArea.width, defaultWidth),
    height: savedBounds
      ? Math.min(primaryWorkArea.height, Math.max(680, savedBounds.height))
      : Math.min(primaryWorkArea.height, defaultHeight),
    ...(isSavedBoundsVisible && savedBounds
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    isMaximized: savedBounds?.isMaximized,
  }
}

/**
 * Opens a window, with this chat or with a new one. It starts in the project of
 * the chat, or else of the window it comes from. The first window also gets back
 * the tabs of the last time.
 */
async function openWindow({
  from,
  chat,
}: { from?: DesktopWindow; chat?: TabChat } = {}): Promise<void> {
  if (quitFlow.isClosing) return
  const isFirst = windows.all.length === 0
  const windowIcon = nativeImage.createFromPath(resolveAppIconPath())
  const preloadCandidates = [
    path.join(__dirname, "preload.cjs"),
    path.join(__dirname, "..", "electron", "preload.cjs"),
  ]
  const preloadPath =
    preloadCandidates.find((p) => fs.existsSync(p)) ?? preloadCandidates[0]
  const { isMaximized, ...bounds } = {
    isMaximized: false,
    ...windowBounds(isFirst ? undefined : (from ?? windows.lastUsed)),
  }

  const win = new BrowserWindow({
    ...bounds,
    minWidth: 1024,
    minHeight: 680,
    title: "RayuCode",
    icon: windowIcon.isEmpty() ? undefined : windowIcon,
    backgroundColor: "#11110E",
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: windowButtonPosition(1),
        }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  })

  const chatFolder = chat?.folder && isFolder(chat.folder) ? chat.folder : undefined
  const appWindow = windows.add(win, chatFolder ?? from?.folder ?? startFolder)
  appWindow.folderPicked = Boolean(chatFolder ?? from?.folderPicked)
  if (chat) {
    appWindow.tabs = { tabs: [chat], active: 0 }
  } else if (isFirst) {
    const lastTime = readWindowTabs()
    if (lastTime && lastTime.tabs.length > 1) appWindow.tabs = lastTime
  }
  win.on("focus", () => windows.use(appWindow))

  if (isMaximized) {
    win.maximize()
  }

  let saveBoundsTimer: ReturnType<typeof setTimeout> | null = null
  const persistCurrentBounds = () => {
    if (win.isDestroyed() || firstWindow() !== appWindow) return
    const isMaximized = win.isMaximized()
    const normal = isMaximized ? win.getNormalBounds() : win.getBounds()
    writeWindowBounds({
      width: normal.width,
      height: normal.height,
      x: normal.x,
      y: normal.y,
      isMaximized,
    })
  }
  const schedulePersistBounds = () => {
    if (saveBoundsTimer !== null) {
      clearTimeout(saveBoundsTimer)
    }
    saveBoundsTimer = setTimeout(() => {
      saveBoundsTimer = null
      persistCurrentBounds()
    }, 250)
  }
  const sendFullScreen = () => {
    if (win.isDestroyed()) return
    appWindow.send("rayu:desktop:full-screen", {
      fullScreen: win.isFullScreen(),
    })
  }
  win.on("enter-full-screen", sendFullScreen)
  win.on("leave-full-screen", sendFullScreen)
  win.webContents.on("did-finish-load", sendFullScreen)
  win.on("resize", schedulePersistBounds)
  win.on("move", schedulePersistBounds)
  win.on("maximize", schedulePersistBounds)
  win.on("unmaximize", schedulePersistBounds)
  win.on("close", (event) => {
    // Closing the last window quits everywhere except macOS. Ask first, while
    // there is still a window to ask in.
    if (
      process.platform !== "darwin" &&
      !quitFlow.isClosing &&
      windows.all.length === 1
    ) {
      event.preventDefault()
      app.quit()
      return
    }
    if (saveBoundsTimer !== null) {
      clearTimeout(saveBoundsTimer)
      saveBoundsTimer = null
    }
    persistCurrentBounds()
  })
  win.on("closed", () => {
    windows.remove(appWindow)
    terminalPty.killAll(terminalId(appWindow, ""))
    browsers.get(appWindow)?.detachAll()
    syncKeepAwake()
    daemonClient.setOpenSessions(windows.openSessionIds)
    nameWindows()
    saveTabsOfFirstWindow()
    if (appWindow === quitPromptWindow) quitFlow.windowGone()
  })
  // The page is reloaded: nobody listens for a moment, and its terminals are gone.
  win.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument) return
    appWindow.ready = false
    terminalPty.killAll(terminalId(appWindow, ""))
  })
  win.on("page-title-updated", (event) => event.preventDefault())

  win.webContents.on("preload-error", (_event, scriptPath, error) => {
    console.error("[RayuCode] Preload script failed:", scriptPath, error)
  })

  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  const isAllowedWindowUrl = (targetUrl: string): boolean => {
    try {
      const parsed = new URL(targetUrl)
      if (devServerUrl) {
        const devOrigin = new URL(devServerUrl).origin
        return parsed.origin === devOrigin
      }
      if (parsed.protocol !== "file:") return false
      const expectedIndex = path.resolve(__dirname, "..", "dist", "index.html")
      const requestedFile = path.resolve(fileURLToPath(parsed))
      return isSameFsPath(requestedFile, expectedIndex)
    } catch {
      return false
    }
  }
  win.webContents.on("will-navigate", (navEvent, targetUrl) => {
    if (!isAllowedWindowUrl(targetUrl)) {
      navEvent.preventDefault()
    }
  })
  win.webContents.on("will-redirect", (navEvent, targetUrl) => {
    if (!isAllowedWindowUrl(targetUrl)) {
      navEvent.preventDefault()
    }
  })

  if (devServerUrl) {
    await win.loadURL(devServerUrl)
  } else {
    await win.loadFile(path.join(__dirname, "..", "dist", "index.html"))
  }
}

const hasSingleInstanceLock =
  process.env.RAYU_ALLOW_MULTI_INSTANCE === "1" ||
  app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    if (windows.lastUsed) bringToFront(windows.lastUsed)
  })
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  const iconPath = resolveAppIconPath()
  ensureLinuxDesktopIconIntegration({
    isPackaged: app.isPackaged,
    resourcesPath: (process as NodeJS.Process & { resourcesPath?: string })
      .resourcesPath,
    fallbackIconPath: iconPath,
  })
  if (process.platform === "darwin" && app.dock) {
    const dockIcon = nativeImage.createFromPath(iconPath)
    if (!dockIcon.isEmpty()) {
      app.dock.setIcon(dockIcon)
    }
  }
  app.setAboutPanelOptions({
    applicationName: "RayuCode",
    applicationVersion: app.getVersion(),
    iconPath,
  })

  const newWindow = () => void openWindow({ from: windows.lastUsed })
  /** The keys only count in one of our windows, not in the developer tools. */
  const focusedWindow = () => windows.all.find(({ win }) => win.isFocused())
  const command = (name: WindowCommand) => () =>
    focusedWindow()?.send("rayu:window:command", name)
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate(
        {
          newTab: () => {
            if (windows.lastUsed) {
              bringToFront(windows.lastUsed)
              windows.lastUsed.send("rayu:window:command", "new-tab" satisfies WindowCommand)
            } else {
              newWindow()
            }
          },
          newWindow,
          closeTab: () => {
            const appWindow = focusedWindow()
            if (appWindow?.canCloseTab) command("close-tab")()
            else appWindow?.win.close()
          },
          closeWindow: () => focusedWindow()?.win.close(),
          nextTab: command("next-tab"),
          previousTab: command("previous-tab"),
          checkForUpdates: () => {
            if (windows.lastUsed) bringToFront(windows.lastUsed)
            void desktopUpdater.checkForUpdates({ force: true })
          },
        },
        process.platform === "darwin"
      )
    )
  )
  app.dock?.setMenu(
    Menu.buildFromTemplate([{ label: "New window", click: newWindow }])
  )

  const SAFE_APP_PERMISSIONS = new Set([
    "clipboard-read",
    "clipboard-sanitized-write",
    "fullscreen",
  ])
  const SAFE_WEBVIEW_PERMISSIONS = new Set([
    "clipboard-sanitized-write",
    "fullscreen",
  ])
  const microphoneGrants = new WeakSet<WebContents>()
  const isComposerFrame = (
    contents: WebContents | null,
    isMainFrame: boolean,
    url: string | undefined
  ) =>
    contents !== null &&
    windows.of(contents) !== undefined &&
    isMainFrame &&
    isTrustedRendererUrl(url ?? "", trustedOriginOptions)

  session.defaultSession.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      if (
        permission !== "media" ||
        !("mediaTypes" in details) ||
        details.mediaTypes?.length !== 1 ||
        details.mediaTypes[0] !== "audio" ||
        !isComposerFrame(contents, details.isMainFrame, details.requestingUrl)
      ) {
        callback(SAFE_APP_PERMISSIONS.has(permission))
        return
      }

      if (microphoneGrants.has(contents)) {
        callback(true)
        return
      }

      const request = process.platform === "darwin"
        ? systemPreferences.askForMediaAccess("microphone")
        : dialog.showMessageBox(windows.of(contents)!.win, {
            type: "question",
            message: "Allow microphone access for RayuCode dictation?",
            buttons: ["Allow", "Cancel"],
            defaultId: 1,
            cancelId: 1,
          }).then(({ response }) => response === 0)

      void request.then((allowed) => {
        if (allowed) microphoneGrants.add(contents)
        callback(allowed)
      }, () => callback(false))
    }
  )
  session.defaultSession.setPermissionCheckHandler(
    (contents, permission, _origin, details) =>
      SAFE_APP_PERMISSIONS.has(permission) ||
      (permission === "media" &&
        details.mediaType === "audio" &&
        contents !== null &&
        microphoneGrants.has(contents) &&
        isComposerFrame(contents, details.isMainFrame, details.requestingUrl))
  )
  const browserPartition = session.fromPartition("persist:rayu-browser")
  browserPartition.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(SAFE_WEBVIEW_PERMISSIONS.has(permission))
  })
  browserPartition.setPermissionCheckHandler((_wc, permission) =>
    SAFE_WEBVIEW_PERMISSIONS.has(permission)
  )

  app.on("web-contents-created", (_event, contents) => {
    const blockedPorts = () => authManager.getActiveLoopbackPorts()
    contents.on("will-attach-webview", (attachEvent, webPreferences, params) => {
      delete webPreferences.preload
      webPreferences.nodeIntegration = false
      webPreferences.contextIsolation = true
      webPreferences.sandbox = true
      if (!isAllowedWebviewUrl(params.src, blockedPorts())) {
        attachEvent.preventDefault()
      }
    })
    if (contents.getType() === "webview") {
      contents.on("will-navigate", (navEvent, targetUrl) => {
        if (!isAllowedWebviewUrl(targetUrl, blockedPorts())) {
          navEvent.preventDefault()
        }
      })
      contents.on("will-redirect", (navEvent, targetUrl) => {
        if (!isAllowedWebviewUrl(targetUrl, blockedPorts())) {
          navEvent.preventDefault()
        }
      })
    }
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedWebviewUrl(url, blockedPorts()) && /^https?:\/\//i.test(url)) {
        void openExternal(url)
      }
      return { action: "deny" }
    })
  })

  protocol.handle(RAYU_MEDIA_SCHEME, handleMediaProtocolRequest)
  registerIpcHandlers()
  await openWindow()
  // Probe local rayu api-bridge, refresh Rayu Cloud session, and check desktop & engine updates in background
  void daemonClient.checkConnection(currentFolder())
  daemonClient.startEngineAutoUpdater()
  void authManager.refreshAccountDetails()
  desktopUpdater.start()
  notificationsBridge.start()

  app.on("activate", async () => {
    if (windows.all.length === 0) {
      await openWindow()
    }
  })
})

app.on("before-quit", (event) => {
  if (!hasSingleInstanceLock) return
  if (!quitFlow.request()) event.preventDefault()
})

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit()
  }
})
