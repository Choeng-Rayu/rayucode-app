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
import { BrowserCdpController } from "./browser-cdp.js"
import { QuitFlow } from "./quit-flow.js"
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
const browserCdp = new BrowserCdpController({
  getBlockedLoopbackPorts: () => authManager.getActiveLoopbackPorts(),
})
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

let activeWorkspaceDir =
  process.env.RAYU_WORKSPACE_DIR ?? path.resolve(__dirname, "..", "..")
const telegramManager = new RayuTelegramManager(
  daemonClient,
  () => activeWorkspaceDir
)
const agentsManager = new RayuAgentsManager(
  daemonClient,
  () => activeWorkspaceDir
)
let mainWindow: BrowserWindow | null = null
let keepAwakeBlockerId: number | null = null

function emitDesktopArtifact(artifact: DesktopArtifactEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("rayu:desktop:artifact", artifact)
  }
}

/** Shown notifications stay referenced, or their click handler is collected. */
const shownAttentionNotifications = new Map<string, Notification>()

function showAttentionNotification(alert: AttentionAlert): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isFocused() || !Notification.isSupported()) return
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
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    mainWindow.webContents.send("rayu:desktop:open-session", {
      sessionId: alert.sessionId,
    })
  })
  notification.on("close", forget)
  shownAttentionNotifications.set(alert.sessionId, notification)
  notification.show()
}

const attentionTracker = new AttentionTracker({ onAlert: showAttentionNotification })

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
    if (!mainWindow || mainWindow.isDestroyed()) return false
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    mainWindow.webContents.send("rayu:desktop:confirm-quit", prompt)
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
    const { response } =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options)
    return response === 1
  },
  // Nothing in the window works while the engine connection closes.
  closeWindows: () => {
    for (const win of BrowserWindow.getAllWindows()) win.close()
  },
  cleanup: async () => {
    attentionTracker.reset()
    terminalPty.killAll()
    notificationsBridge.stop()
    authManager.dispose()
    browserCdp.detachAll()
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

browserCdp.setEnsureBrowserOpen(async (url?: string) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("rayu:browser:ensure-open", { url })
  }
})

daemonClient.setWorkingDir(activeWorkspaceDir)
daemonClient.configureDesktopRuntime({
  getWorkspaceDir: () => activeWorkspaceDir,
  getWorkspaceDirForSession: (sessionId?: string) =>
    daemonClient.getWorkingDirForSession(sessionId),
  browserCdp,
  onArtifact: emitDesktopArtifact,
})

const trustedOriginOptions = {
  devServerUrl: process.env.VITE_DEV_SERVER_URL,
  distDir: path.join(__dirname, "..", "dist"),
}

function resolveSessionExtraRoots(sessionId?: string): string[] {
  const sessionDir = sessionId
    ? daemonClient.getWorkingDirForSession(sessionId)?.trim()
    : undefined
  if (!sessionDir) return []
  if (path.resolve(sessionDir) === path.resolve(activeWorkspaceDir)) return []
  return [sessionDir]
}

function registerIpcHandlers(): void {
  const handleTrusted: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, trustedOriginOptions, mainWindow?.webContents)
      const run = async () => listener(event, ...args)
      return REPEATABLE_REQUESTS.has(channel) ? runAgainWhenBack(run) : run()
    })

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
  handleTrusted("rayu:daemon:status", async () => {
    return daemonClient.getOrProbeStatus(activeWorkspaceDir)
  })

  handleTrusted("rayu:daemon:launch", async () => {
    return daemonClient.launchOrRetry(activeWorkspaceDir)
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
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessListSessionsPayloadSchema.parse(rawPayload)
      const status = await daemonClient.getOrProbeStatus(activeWorkspaceDir)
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
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessListExternalProjectsPayloadSchema.parse(rawPayload)
      const status = await daemonClient.getOrProbeStatus(activeWorkspaceDir)
      if (!status.connected) {
        throw new Error(status.lastError || "Rayu daemon is offline.")
      }
      return await daemonClient.listExternalProjects(parsed?.source)
    }
  )

  handleTrusted(
    "rayu:harness:import-external-sessions",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessImportExternalSessionsPayloadSchema.parse(rawPayload)
      const status = await daemonClient.getOrProbeStatus(activeWorkspaceDir)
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
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessCreateSessionSchema.parse(rawPayload ?? {})
      return daemonClient.createSession(
        parsed.workingDir ?? activeWorkspaceDir,
        parsed.title
      )
    }
  )

  handleTrusted(
    "rayu:harness:session-slash-request",
    async (_event, rawPayload: unknown) => {
      const { sessionId } = HarnessSessionIdSchema.parse(rawPayload)
      const request = SessionSlashRequestSchema.parse(
        (rawPayload as { request?: unknown }).request
      )
      return daemonClient.runSessionSlashRequest(sessionId, request)
    }
  )

  handleTrusted(
    "rayu:harness:rename-session",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessRenameSessionSchema.parse(rawPayload)
      await daemonClient.renameSession(parsed.sessionId, parsed.title)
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
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSessionIdSchema.parse(rawPayload)
      if (!parsed.sessionId || parsed.sessionId.startsWith("ses_")) {
        return { messages: [], images: [] }
      }
      const status = await daemonClient.getOrProbeStatus(activeWorkspaceDir)
      if (!status.connected) {
        return { messages: [], images: [] }
      }
      return await daemonClient.getHistory(parsed.sessionId)
    }
  )

  handleTrusted(
    "rayu:harness:send-message",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSendMessageSchema.parse(rawPayload)
      await daemonClient.sendMessage(
        parsed.sessionId,
        parsed.content,
        parsed.images
      )
      return { ok: true }
    }
  )

  handleTrusted(
    "rayu:harness:soft-interrupt",
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessSoftInterruptSchema.parse(rawPayload)
      return daemonClient.softInterrupt(parsed.sessionId, parsed.content, {
        urgent: parsed.urgent,
        clientId: parsed.clientId,
        images: parsed.images,
      })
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
    async (_event, rawPayload: unknown) => {
      const parsed = HarnessGlobalRuntimeCommandSchema.parse(rawPayload)
      return daemonClient.runGlobalRuntimeCommand(
        parsed.command as RuntimeCommand,
        parsed.args ?? [],
        activeWorkspaceDir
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
  handleTrusted("rayu:workspace:info", async () => {
    recordRecentWorkspace(activeWorkspaceDir)
    return getWorkspaceInfo(activeWorkspaceDir)
  })

  handleTrusted("rayu:workspace:set", async (_event, rawPayload: unknown) => {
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
    activeWorkspaceDir = candidate
    daemonClient.setWorkingDir(activeWorkspaceDir)
    recordRecentWorkspace(activeWorkspaceDir)
    void ensureRegisteredWorkspace(activeWorkspaceDir).catch(() => {})
    return getWorkspaceInfo(activeWorkspaceDir)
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

  handleTrusted("rayu:workspace:pick-folder", async () => {
    const chosen = await pickWorkspaceFolder(mainWindow)
    if (!chosen) return null
    activeWorkspaceDir = path.resolve(chosen)
    daemonClient.setWorkingDir(activeWorkspaceDir)
    recordRecentWorkspace(activeWorkspaceDir)
    void ensureRegisteredWorkspace(activeWorkspaceDir).catch(() => {})
    return getWorkspaceInfo(activeWorkspaceDir)
  })

  handleTrusted("rayu:workspace:pick-files", async () => {
    return pickWorkspaceFiles(mainWindow, activeWorkspaceDir)
  })

  handleTrusted("rayu:workspace:capture-appshot", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null
    const image = await mainWindow.webContents.capturePage()
    const resized = image.resize({ width: 960 })
    return {
      name: `appshot-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.png`,
      dataUrl: resized.toDataURL(),
    }
  })

  handleTrusted(
    "rayu:workspace:read-file",
    async (_event, rawPayload: unknown) => {
      const parsed = WorkspaceReadFilePayloadSchema.parse(rawPayload)
      return readWorkspaceFile(
        activeWorkspaceDir,
        parsed.filePath,
        parsed.maxBytes,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:workspace:write-file",
    async (_event, rawPayload: unknown) => {
      const parsed = WorkspaceWriteFilePayloadSchema.parse(rawPayload)
      return writeWorkspaceFile(
        activeWorkspaceDir,
        parsed.filePath,
        parsed.content,
        {
          expectedRevision: parsed.expectedRevision,
          force: parsed.force,
        }
      )
    }
  )

  handleTrusted("rayu:workspace:list-files", async (_event, payload?: unknown) => {
    if (payload === undefined) return listWorkspaceFiles(activeWorkspaceDir)
    const { query, sessionId } = WorkspaceFindMentionsPayloadSchema.parse(payload)
    const root =
      (sessionId ? daemonClient.getWorkingDirForSession(sessionId) : undefined) ||
      activeWorkspaceDir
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
    async (_event, rawPayload: unknown) => {
      const parsed = StoragePreferencesPatchSchema.parse(rawPayload)
      const saved = writeDesktopPreferences(parsed)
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
    async (_event, rawPayload: unknown) => {
      const parsed = StorageSidebarStateSchema.parse(rawPayload)
      return writeSidebarState(parsed)
    }
  )

  // Real Local Extensions (MCP servers, Skills, Memory files)
  handleTrusted("rayu:extensions:list", async () => {
    return listLocalExtensions(activeWorkspaceDir)
  })

  handleTrusted(
    "rayu:extensions:upsert-mcp",
    async (_event, rawPayload: unknown) => {
      const parsed = ExtensionUpsertMcpSchema.parse(rawPayload)
      const snapshot = upsertLocalMcpServer(activeWorkspaceDir, parsed)
      await daemonClient.notifyAuthChanged("rayu").catch(() => {})
      let daemonReloaded = false
      let reloadError: string | undefined
      try {
        await daemonClient.runGlobalRuntimeCommand(
          "mcp",
          ["reload"],
          activeWorkspaceDir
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
    async (_event, rawPayload: unknown) => {
      const parsed = ExtensionRemoveMcpSchema.parse(rawPayload)
      const snapshot = removeLocalMcpServer(
        activeWorkspaceDir,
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
          activeWorkspaceDir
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
    async (_event, rawPayload: unknown) => {
      const parsed = ExtensionCreateSkillSchema.parse(rawPayload)
      const snapshot = createLocalSkill(activeWorkspaceDir, parsed)
      await daemonClient
        .runGlobalRuntimeCommand("skills", ["reload"], activeWorkspaceDir)
        .catch(() => {})
      return snapshot
    }
  )

  handleTrusted(
    "rayu:extensions:install-skill",
    async (_event, rawPayload: unknown) => {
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
          activeWorkspaceDir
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
          snapshot: listLocalExtensions(activeWorkspaceDir),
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
        workspaceDir: activeWorkspaceDir,
      })
      await daemonClient
        .runGlobalRuntimeCommand("skills", ["reload"], activeWorkspaceDir)
        .catch(() => {})
      return {
        ok: true,
        source: outcome.source,
        installedCount: outcome.installed.length,
        message: `Installed ${outcome.installed.length} skill${outcome.installed.length === 1 ? "" : "s"} from ${outcome.source}.`,
        snapshot: listLocalExtensions(activeWorkspaceDir),
      }
    }
  )

  handleTrusted(
    "rayu:extensions:toggle-skill",
    async (_event, rawPayload: unknown) => {
      const parsed = ExtensionToggleSkillSchema.parse(rawPayload)
      return toggleLocalSkill(activeWorkspaceDir, parsed.skillId)
    }
  )

  handleTrusted(
    "rayu:extensions:read-instruction",
    async (_event, rawPayload: unknown) => {
      const parsed = ExtensionReadInstructionSchema.parse(rawPayload)
      return readInstructionFile(activeWorkspaceDir, parsed.filePath)
    }
  )

  handleTrusted(
    "rayu:extensions:write-instruction",
    async (_event, rawPayload: unknown) => {
      const parsed = ExtensionWriteInstructionSchema.parse(rawPayload)
      return writeInstructionFile(
        activeWorkspaceDir,
        parsed.filePath,
        parsed.content
      )
    }
  )

  // Real Git Changes & Diff Engine
  handleTrusted("rayu:git:changes", async () => {
    return getGitChanges(activeWorkspaceDir)
  })

  handleTrusted(
    "rayu:git:file-diff",
    async (_event, rawPayload: unknown) => {
      const parsed = GitFileDiffPayloadSchema.parse(rawPayload)
      return getGitFileDiff(activeWorkspaceDir, parsed.filePath)
    }
  )

  handleTrusted(
    "rayu:git:toggle-stage",
    async (_event, rawPayload: unknown) => {
      const parsed = GitToggleStagePayloadSchema.parse(rawPayload)
      return toggleGitStage(activeWorkspaceDir, parsed.filePath, parsed.staged)
    }
  )

  handleTrusted("rayu:git:stage-all", async (_event, rawPayload: unknown) => {
    const parsed = GitStageAllPayloadSchema.parse(rawPayload)
    return setAllGitStaged(activeWorkspaceDir, parsed.staged)
  })

  handleTrusted(
    "rayu:git:discard-file",
    async (_event, rawPayload: unknown) => {
      const parsed = GitDiscardFilePayloadSchema.parse(rawPayload)
      return discardGitFile(activeWorkspaceDir, parsed.filePath)
    }
  )

  handleTrusted("rayu:git:commit", async (_event, rawPayload: unknown) => {
    const parsed = GitCommitPayloadSchema.parse(rawPayload)
    return commitGitStaged(activeWorkspaceDir, parsed.message)
  })

  handleTrusted("rayu:git:create-pr", async (_event, rawPayload: unknown) => {
    const parsed = GitCreatePrPayloadSchema.parse(rawPayload)
    return createGitPullRequest(activeWorkspaceDir, parsed)
  })

  handleTrusted("rayu:git:commits", async () => {
    return getGitCommits(activeWorkspaceDir, 30)
  })

  handleTrusted("rayu:git:branches", async () => {
    return listGitBranches(activeWorkspaceDir)
  })

  handleTrusted(
    "rayu:git:checkout",
    async (_event, rawPayload: unknown) => {
      const parsed = GitCheckoutBranchPayloadSchema.parse(rawPayload)
      return checkoutGitBranch(activeWorkspaceDir, parsed.branch)
    }
  )

  handleTrusted(
    "rayu:git:create-branch",
    async (_event, rawPayload: unknown) => {
      const parsed = GitCreateBranchPayloadSchema.parse(rawPayload)
      return createGitBranch(
        activeWorkspaceDir,
        parsed.branch,
        parsed.checkout ?? true
      )
    }
  )

  handleTrusted("rayu:git:fetch", async () => {
    return fetchGitOrigin(activeWorkspaceDir)
  })

  handleTrusted("rayu:git:pull", async () => {
    return pullGitBranch(activeWorkspaceDir)
  })

  handleTrusted("rayu:git:push", async (_event, rawPayload: unknown) => {
    const parsed = GitPushPayloadSchema.parse(rawPayload)
    return pushGitBranch(activeWorkspaceDir, parsed?.setUpstream ?? true)
  })

  handleTrusted("rayu:git:init", async () => {
    return initGitRepo(activeWorkspaceDir)
  })

  handleTrusted(
    "rayu:git:create-worktree",
    async (_event, rawPayload: unknown) => {
      const parsed = GitCreateWorktreePayloadSchema.parse(rawPayload ?? {})
      const created = await createGitWorktree(
        activeWorkspaceDir,
        parsed.baseBranch
      )
      // Only switch the active Desktop workspace when explicitly requested
      // (default true for the workspace switcher; false for swarm worker isolation).
      if (created.ok && created.path && parsed.switchWorkspace !== false) {
        activeWorkspaceDir = path.resolve(created.path)
        daemonClient.setWorkingDir(activeWorkspaceDir)
        recordRecentWorkspace(activeWorkspaceDir)
      }
      return created
    }
  )

  // Real Local Shell Terminal Runner & Interactive OS PTY Sessions
  handleTrusted("rayu:terminal:run", async (_event, rawPayload: unknown) => {
    const parsed = TerminalRunPayloadSchema.parse(rawPayload)
    return runTerminalCommand(activeWorkspaceDir, parsed.command)
  })

  handleTrusted(
    "rayu:terminal:pty-create",
    async (_event, rawPayload: unknown) => {
      const parsed = TerminalPtyCreatePayloadSchema.parse(rawPayload)
      return terminalPty.create({
        sessionId: parsed.sessionId,
        cwd: parsed.cwd,
        fallbackCwd: activeWorkspaceDir,
        cols: parsed.cols,
        rows: parsed.rows,
        onData: (data) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("rayu:terminal:pty-data", {
              sessionId: parsed.sessionId,
              data,
            })
          }
        },
        onExit: (exitCode) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("rayu:terminal:pty-exit", {
              sessionId: parsed.sessionId,
              exitCode,
            })
          }
        },
      })
    }
  )

  handleTrusted(
    "rayu:terminal:pty-write",
    async (_event, rawPayload: unknown) => {
      const parsed = TerminalPtyWritePayloadSchema.parse(rawPayload)
      return terminalPty.write(parsed.sessionId, parsed.data)
    }
  )

  handleTrusted(
    "rayu:terminal:pty-resize",
    async (_event, rawPayload: unknown) => {
      const parsed = TerminalPtyResizePayloadSchema.parse(rawPayload)
      return terminalPty.resize(parsed.sessionId, parsed.cols, parsed.rows)
    }
  )

  handleTrusted(
    "rayu:terminal:pty-kill",
    async (_event, rawPayload: unknown) => {
      const parsed = TerminalPtyKillPayloadSchema.parse(rawPayload)
      return terminalPty.kill(parsed.sessionId)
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
    async (_event, rawPayload: unknown) => {
      const parsed = CloudStreamChatPayloadSchema.parse(rawPayload)
      void authManager
        .streamCloudChat({
          sessionId: parsed.sessionId,
          model: parsed.model,
          reasoningEffort: parsed.reasoningEffort,
          messages: parsed.messages,
          workspaceDir: activeWorkspaceDir,
          browserCdp,
          onArtifact: emitDesktopArtifact,
          onEvent: (frame) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send("rayu:harness:event", frame)
            }
          },
        })
        .catch((err: unknown) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("rayu:harness:event", {
              ev: "turn_stopped",
              session_id: parsed.sessionId,
              reason: "failure",
              message:
                err instanceof Error ? err.message : "Rayu Cloud stream failed",
            })
          }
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
    async (_event, rawPayload: unknown) => {
      const parsed = OpenInExcelPayloadSchema.parse(rawPayload)
      return openInExcel(
        parsed.filePath,
        activeWorkspaceDir,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:open-word",
    async (_event, rawPayload: unknown) => {
      const parsed = OpenInWordPayloadSchema.parse(rawPayload)
      return openInWord(
        parsed.filePath,
        activeWorkspaceDir,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:open-powerpoint",
    async (_event, rawPayload: unknown) => {
      const parsed = OpenInPowerPointPayloadSchema.parse(rawPayload)
      return openInPowerPoint(parsed, activeWorkspaceDir)
    }
  )

  handleTrusted(
    "rayu:native:open-vscode",
    async (_event, rawPayload: unknown) => {
      const parsed = OpenInVSCodePayloadSchema.parse(rawPayload)
      return openInVSCode(
        parsed.targetPath,
        parsed.line,
        activeWorkspaceDir,
        resolveSessionExtraRoots(parsed.sessionId)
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
    async (_event, rawPayload: unknown) => {
      const parsed = OpenPathPayloadSchema.parse(rawPayload)
      return openPathInDefaultApp(
        parsed.filePath,
        activeWorkspaceDir,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:native:keep-awake",
    async (_event, rawPayload: unknown) => {
      const parsed = KeepAwakePayloadSchema.parse(rawPayload)
      if (parsed.enabled) {
        if (
          keepAwakeBlockerId === null ||
          !powerSaveBlocker.isStarted(keepAwakeBlockerId)
        ) {
          keepAwakeBlockerId = powerSaveBlocker.start("prevent-display-sleep")
        }
        return { ok: true, enabled: true }
      }
      if (
        keepAwakeBlockerId !== null &&
        powerSaveBlocker.isStarted(keepAwakeBlockerId)
      ) {
        powerSaveBlocker.stop(keepAwakeBlockerId)
      }
      keepAwakeBlockerId = null
      return { ok: true, enabled: false }
    }
  )

  // Real Microsoft Office (.xlsx / .csv / .tsv / .pptx / .docx) Engine
  handleTrusted("rayu:office:pick-excel", async () => {
    const win = mainWindow ?? undefined
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: "Open Spreadsheet",
          properties: ["openFile"],
          filters: [
            {
              name: "Spreadsheets & Delimited Data",
              extensions: ["xlsx", "xlsm", "csv", "tsv"],
            },
          ],
        })
      : await dialog.showOpenDialog({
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
    return readRealExcelWorkbook(activeWorkspaceDir, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-excel",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeReadExcelPayloadSchema.parse(rawPayload)
      return readRealExcelWorkbook(
        activeWorkspaceDir,
        parsed.filePath,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:office:write-excel",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeWriteExcelPayloadSchema.parse(rawPayload)
      return writeRealExcelWorkbook(activeWorkspaceDir, parsed)
    }
  )

  handleTrusted("rayu:office:pick-pptx", async () => {
    const win = mainWindow ?? undefined
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: "Open PowerPoint Presentation",
          properties: ["openFile"],
          filters: [{ name: "PowerPoint Decks", extensions: ["pptx"] }],
        })
      : await dialog.showOpenDialog({
          title: "Open PowerPoint Presentation",
          properties: ["openFile"],
          filters: [{ name: "PowerPoint Decks", extensions: ["pptx"] }],
        })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    allowExternalOfficePath(result.filePaths[0])
    return readRealPowerPointDeck(activeWorkspaceDir, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-pptx",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeReadPptxPayloadSchema.parse(rawPayload)
      return readRealPowerPointDeck(
        activeWorkspaceDir,
        parsed.filePath,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:office:create-pptx",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeCreatePptxPayloadSchema.parse(rawPayload)
      return createRealPowerPointDeck(activeWorkspaceDir, parsed)
    }
  )

  handleTrusted("rayu:office:pick-word", async () => {
    const win = mainWindow ?? undefined
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: "Open Word Document",
          properties: ["openFile"],
          filters: [{ name: "Word Documents", extensions: ["docx"] }],
        })
      : await dialog.showOpenDialog({
          title: "Open Word Document",
          properties: ["openFile"],
          filters: [{ name: "Word Documents", extensions: ["docx"] }],
        })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    allowExternalOfficePath(result.filePaths[0])
    return readRealWordDocument(activeWorkspaceDir, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-word",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeReadWordPayloadSchema.parse(rawPayload)
      return readRealWordDocument(
        activeWorkspaceDir,
        parsed.filePath,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:office:write-word",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeWriteWordPayloadSchema.parse(rawPayload)
      return writeRealWordDocument(activeWorkspaceDir, parsed)
    }
  )

  handleTrusted("rayu:office:pick-markdown", async () => {
    const win = mainWindow ?? undefined
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: "Open Markdown Document",
          properties: ["openFile"],
          filters: [
            { name: "Markdown Documents", extensions: ["md", "mdx", "markdown"] },
          ],
        })
      : await dialog.showOpenDialog({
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
    return readRealMarkdownFile(activeWorkspaceDir, result.filePaths[0])
  })

  handleTrusted(
    "rayu:office:read-markdown",
    async (_event, rawPayload: unknown) => {
      const parsed = OfficeReadMarkdownPayloadSchema.parse(rawPayload)
      return readRealMarkdownFile(
        activeWorkspaceDir,
        parsed.filePath,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  // Local Media & PDF Streaming Bridge (rayu-media://)
  handleTrusted(
    "rayu:media:inspect",
    async (_event, rawPayload: unknown) => {
      const parsed = MediaInspectPayloadSchema.parse(rawPayload)
      return inspectMediaFile(
        activeWorkspaceDir,
        parsed.filePath,
        resolveSessionExtraRoots(parsed.sessionId)
      )
    }
  )

  handleTrusted(
    "rayu:media:pick",
    async (_event, rawPayload: unknown) => {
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
      const win = mainWindow ?? undefined
      const result = win
        ? await dialog.showOpenDialog(win, {
            title: titleMap[category] ?? "Open File",
            properties: ["openFile"],
            filters,
          })
        : await dialog.showOpenDialog({
            title: titleMap[category] ?? "Open File",
            properties: ["openFile"],
            filters,
          })
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      allowExternalMediaPath(result.filePaths[0])
      return inspectMediaFile(activeWorkspaceDir, result.filePaths[0])
    }
  )

  // Native Electron CDP Browser Automation (controls the live right-sidebar <webview>)
  handleTrusted(
    "rayu:browser:cdp-navigate",
    async (_event, rawPayload: unknown) => {
      const parsed = BrowserCdpNavigateSchema.parse(rawPayload)
      return browserCdp.navigate(parsed.url)
    }
  )

  handleTrusted("rayu:browser:cdp-snapshot", async () => {
    return browserCdp.snapshot()
  })

  handleTrusted(
    "rayu:browser:cdp-click",
    async (_event, rawPayload: unknown) => {
      const parsed = BrowserCdpClickSchema.parse(rawPayload)
      return browserCdp.click(parsed.ref)
    }
  )

  handleTrusted(
    "rayu:browser:cdp-type",
    async (_event, rawPayload: unknown) => {
      const parsed = BrowserCdpTypeSchema.parse(rawPayload)
      return browserCdp.type(parsed.ref, parsed.text, parsed.submit)
    }
  )

  handleTrusted("rayu:browser:cdp-screenshot", async () => {
    return browserCdp.screenshot()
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
  handleTrusted("rayu:agents:state", async (_event, rawPayload: unknown) => {
    const parsed = AgentsGetStateSchema.parse(rawPayload ?? undefined)
    return agentsManager.getState(parsed?.sessionId)
  })

  handleTrusted(
    "rayu:agents:set-role-model",
    async (_event, rawPayload: unknown) => {
      const parsed = AgentsSetRoleModelSchema.parse(rawPayload)
      return agentsManager.setRoleModel(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:set-subagent-model",
    async (_event, rawPayload: unknown) => {
      const parsed = AgentsSetSubagentModelSchema.parse(rawPayload)
      return agentsManager.setSubagentModel(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:set-subagent-effort",
    async (_event, rawPayload: unknown) => {
      const parsed = AgentsSetSubagentEffortSchema.parse(rawPayload)
      return agentsManager.setSubagentEffort(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:upsert-profile",
    async (_event, rawPayload: unknown) => {
      const parsed = AgentsUpsertProfileSchema.parse(rawPayload)
      return agentsManager.upsertProfile(parsed)
    }
  )

  handleTrusted(
    "rayu:agents:delete-profile",
    async (_event, rawPayload: unknown) => {
      const parsed = AgentsDeleteProfileSchema.parse(rawPayload)
      return agentsManager.deleteProfile(parsed)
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("rayu:updater:state-changed", updateState)
    }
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("rayu:notifications:changed", snapshot)
    }
  })

  handleTrusted("rayu:desktop:quit-reply", async (_event, rawPayload: unknown) => {
    const { id, action } = QuitReplyPayloadSchema.parse(rawPayload)
    quitFlow.reply(id, action)
  })

  handleTrusted(
    "rayu:desktop:title-row-zoom",
    async (_event, rawPayload: unknown) => {
      const { zoom } = TitleRowZoomPayloadSchema.parse(rawPayload)
      if (process.platform !== "darwin") return
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.setWindowButtonPosition(windowButtonPosition(zoom))
    }
  )

  // Push events -> Renderer
  let syncingIsolation = false
  daemonClient.on("status", (status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("rayu:daemon:status-changed", status)
    }
    if (status && !status.connected) attentionTracker.reset()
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
    (frame) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("rayu:harness:event", frame)
      }
    },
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("rayu:storage:sidebar-changed", state)
    }
  })

  let wasSignedIn = authManager.getState().signedIn
  authManager.on("auth-changed", (state: RayuAuthState) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("rayu:auth:changed", state)
      if (!syncingIsolation && state.signedIn && !wasSignedIn) {
        mainWindow.show()
        mainWindow.focus()
      }
    }
    if (!syncingIsolation && state.signedIn && !wasSignedIn) {
      void daemonClient.notifyAuthChanged("rayu").then(() => {
        if (!daemonClient.getStatus().connected) {
          void daemonClient.checkConnection(activeWorkspaceDir)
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

async function createMainWindow(): Promise<void> {
  const iconPath = resolveAppIconPath()
  const windowIcon = nativeImage.createFromPath(iconPath)

  const preloadCandidates = [
    path.join(__dirname, "preload.cjs"),
    path.join(__dirname, "..", "electron", "preload.cjs"),
  ]
  const preloadPath =
    preloadCandidates.find((p) => fs.existsSync(p)) ?? preloadCandidates[0]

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

  const initialWidth = savedBounds
    ? Math.min(primaryWorkArea.width, Math.max(1024, savedBounds.width))
    : Math.min(primaryWorkArea.width, defaultWidth)
  const initialHeight = savedBounds
    ? Math.min(primaryWorkArea.height, Math.max(680, savedBounds.height))
    : Math.min(primaryWorkArea.height, defaultHeight)

  mainWindow = new BrowserWindow({
    width: initialWidth,
    height: initialHeight,
    ...(isSavedBoundsVisible && savedBounds
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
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

  if (savedBounds?.isMaximized) {
    mainWindow.maximize()
  }

  let saveBoundsTimer: ReturnType<typeof setTimeout> | null = null
  const persistCurrentBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const isMaximized = mainWindow.isMaximized()
    const normal = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds()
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
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send("rayu:desktop:full-screen", {
      fullScreen: mainWindow.isFullScreen(),
    })
  }
  mainWindow.on("enter-full-screen", sendFullScreen)
  mainWindow.on("leave-full-screen", sendFullScreen)
  mainWindow.webContents.on("did-finish-load", sendFullScreen)
  mainWindow.on("resize", schedulePersistBounds)
  mainWindow.on("move", schedulePersistBounds)
  mainWindow.on("maximize", schedulePersistBounds)
  mainWindow.on("unmaximize", schedulePersistBounds)
  mainWindow.on("close", (event) => {
    // Closing the last window quits everywhere except macOS. Ask first, while
    // there is still a window to ask in.
    if (process.platform !== "darwin" && !quitFlow.isClosing) {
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
  mainWindow.on("closed", () => quitFlow.windowGone())

  mainWindow.webContents.on("preload-error", (_event, scriptPath, error) => {
    console.error("[RayuCode] Preload script failed:", scriptPath, error)
  })

  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  const isAllowedMainWindowUrl = (targetUrl: string): boolean => {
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
  mainWindow.webContents.on("will-navigate", (navEvent, targetUrl) => {
    if (!isAllowedMainWindowUrl(targetUrl)) {
      navEvent.preventDefault()
    }
  })
  mainWindow.webContents.on("will-redirect", (navEvent, targetUrl) => {
    if (!isAllowedMainWindowUrl(targetUrl)) {
      navEvent.preventDefault()
    }
  })

  if (devServerUrl) {
    await mainWindow.loadURL(devServerUrl)
  } else {
    await mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"))
  }
}

const hasSingleInstanceLock =
  process.env.RAYU_ALLOW_MULTI_INSTANCE === "1" ||
  app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore()
      }
      mainWindow.show()
      mainWindow.focus()
    }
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

  if (process.platform === "darwin") {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: "RayuCode",
        submenu: [
          { role: "about", label: "About RayuCode" },
          {
            label: "Check for Updates...",
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show()
                mainWindow.focus()
              }
              void desktopUpdater.checkForUpdates({ force: true })
            },
          },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide", label: "Hide RayuCode" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit", label: "Quit RayuCode" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  } else {
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: "File",
        submenu: [
          {
            label: "Check for Updates...",
            click: () => {
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show()
                mainWindow.focus()
              }
              void desktopUpdater.checkForUpdates({ force: true })
            },
          },
          { type: "separator" },
          { role: "quit", label: "Exit" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  }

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
    contents === mainWindow?.webContents &&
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
        : dialog.showMessageBox(mainWindow!, {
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
  await createMainWindow()
  // Probe local rayu api-bridge, refresh Rayu Cloud session, and check desktop & engine updates in background
  void daemonClient.checkConnection(activeWorkspaceDir)
  daemonClient.startEngineAutoUpdater()
  void authManager.refreshAccountDetails()
  desktopUpdater.start()
  notificationsBridge.start()

  app.on("activate", async () => {
    if (quitFlow.isClosing) return
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow()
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
