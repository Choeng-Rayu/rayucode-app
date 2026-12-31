// Electron 45 sandboxed preload script (sandbox: true, contextIsolation: true).
// IMPORTANT: Sandboxed preload scripts ONLY receive `require` (for "electron"),
// `process`, and `global`. Do NOT use ESM `import` or CommonJS `exports`/`module`.
"use strict"

const { contextBridge, ipcRenderer, webUtils, webFrame } = require("electron")

const rayuApi = {
  app: {
    getVersionInfo: () => ipcRenderer.invoke("rayu:app:version-info"),
  },
  daemon: {
    getStatus: () => ipcRenderer.invoke("rayu:daemon:status"),
    launch: () => ipcRenderer.invoke("rayu:daemon:launch"),
    openWindowsSecurity: () => ipcRenderer.invoke("rayu:daemon:open-windows-security"),
    updateEngine: (opts) => ipcRenderer.invoke("rayu:daemon:update-engine", opts),
    invoke: (method, params) =>
      ipcRenderer.invoke("rayu:daemon:invoke", { method, params }),
    onStatusChange: (callback) => {
      const listener = (_event, status) => {
        callback(status)
      }
      ipcRenderer.on("rayu:daemon:status-changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:daemon:status-changed", listener)
      }
    },
  },
  harness: {
    listSessions: (options) =>
      ipcRenderer.invoke("rayu:harness:list-sessions", options),
    listExternalProjects: (source) =>
      ipcRenderer.invoke(
        "rayu:harness:list-external-projects",
        source ? { source } : undefined
      ),
    importExternalSessions: (payload) =>
      ipcRenderer.invoke("rayu:harness:import-external-sessions", payload),
    createSession: (workingDir, title) =>
      ipcRenderer.invoke("rayu:harness:create-session", { workingDir, title }),
    runSessionSlashRequest: (sessionId, request) =>
      ipcRenderer.invoke("rayu:harness:session-slash-request", { sessionId, request }),
    renameSession: (sessionId, title) =>
      ipcRenderer.invoke("rayu:harness:rename-session", { sessionId, title }),
    setSessionSaved: (sessionId, saved, label) =>
      ipcRenderer.invoke("rayu:harness:set-session-saved", {
        sessionId,
        saved,
        ...(label !== undefined ? { label } : {}),
      }),
    archiveSession: (sessionId) =>
      ipcRenderer.invoke("rayu:harness:archive-session", { sessionId }),
    restoreSession: (sessionId) =>
      ipcRenderer.invoke("rayu:harness:restore-session", { sessionId }),
    attachSession: (sessionId) =>
      ipcRenderer.invoke("rayu:harness:attach-session", { sessionId }),
    forkSession: (sessionId, options) =>
      ipcRenderer.invoke("rayu:harness:fork-session", {
        sessionId,
        ...(options && options.upToMessageIndex !== undefined
          ? { upToMessageIndex: options.upToMessageIndex }
          : {}),
        ...(options && options.upToMessageId !== undefined
          ? { upToMessageId: options.upToMessageId }
          : {}),
      }),
    getHistory: (sessionId) =>
      ipcRenderer.invoke("rayu:harness:get-history", { sessionId }),
    sendMessage: (sessionId, content, images) =>
      ipcRenderer.invoke("rayu:harness:send-message", {
        sessionId,
        content,
        ...(images && images.length > 0 ? { images } : {}),
      }),
    softInterrupt: (sessionId, content, options) =>
      ipcRenderer.invoke("rayu:harness:soft-interrupt", {
        sessionId,
        content,
        ...(options && options.urgent !== undefined
          ? { urgent: options.urgent }
          : {}),
        ...(options && options.clientId ? { clientId: options.clientId } : {}),
        ...(options && options.images && options.images.length > 0
          ? { images: options.images }
          : {}),
      }),
    cancelSoftInterrupts: (sessionId, interruptId) =>
      ipcRenderer.invoke("rayu:harness:cancel-soft-interrupts", {
        sessionId,
        ...(interruptId ? { interruptId } : {}),
      }),
    cancel: (sessionId) =>
      ipcRenderer.invoke("rayu:harness:cancel", { sessionId }),
    respondToPermission: (sessionId, requestId, decision) =>
      ipcRenderer.invoke("rayu:harness:permission-response", {
        sessionId,
        requestId,
        decision,
      }),
    respondToQuestion: (sessionId, requestId, response) =>
      ipcRenderer.invoke("rayu:harness:question-response", {
        sessionId,
        requestId,
        response,
      }),
    setPermissionMode: (sessionId, mode) =>
      ipcRenderer.invoke("rayu:harness:set-permission-mode", {
        sessionId,
        mode,
      }),
    getRuntimeInfo: (sessionId) =>
      ipcRenderer.invoke("rayu:harness:runtime-info", { sessionId }),
    setModel: (sessionId, model) =>
      ipcRenderer.invoke("rayu:harness:set-model", { sessionId, model }),
    setReasoningEffort: (sessionId, effort) =>
      ipcRenderer.invoke("rayu:harness:set-effort", { sessionId, effort }),
    compact: (sessionId, instructions) =>
      ipcRenderer.invoke("rayu:harness:compact", { sessionId, instructions }),
    getCapabilities: (sessionId) =>
      ipcRenderer.invoke(
        "rayu:harness:get-capabilities",
        sessionId ? { sessionId } : undefined
      ),
    getConfig: (sections) =>
      ipcRenderer.invoke(
        "rayu:harness:get-config",
        sections ? { sections } : undefined
      ),
    patchConfig: (patch) =>
      ipcRenderer.invoke("rayu:harness:patch-config", { patch }),
    runtimeCommand: (sessionId, command, args) =>
      ipcRenderer.invoke("rayu:harness:runtime-command", {
        sessionId,
        command,
        args,
      }),
    globalRuntimeCommand: (command, args) =>
      ipcRenderer.invoke("rayu:harness:global-runtime-command", {
        command,
        args,
      }),
    onEvent: (callback) => {
      const listener = (_event, frame) => {
        callback(frame)
      }
      ipcRenderer.on("rayu:harness:event", listener)
      return () => {
        ipcRenderer.removeListener("rayu:harness:event", listener)
      }
    },
  },
  fileChanges: {
    get: (sessionId) =>
      ipcRenderer.invoke("rayu:file-changes:get", { sessionId }),
    diff: (sessionId, filePath) =>
      ipcRenderer.invoke("rayu:file-changes:diff", {
        sessionId,
        path: filePath,
      }),
    action: (sessionId, action, opts) =>
      ipcRenderer.invoke("rayu:file-changes:action", {
        sessionId,
        action,
        ...(opts && opts.path !== undefined ? { path: opts.path } : {}),
        ...(opts && opts.force !== undefined ? { force: opts.force } : {}),
      }),
  },
  todos: {
    get: (sessionId) => ipcRenderer.invoke("rayu:todos:get", { sessionId }),
  },
  workspace: {
    getInfo: () => ipcRenderer.invoke("rayu:workspace:info"),
    setPath: (targetPath) =>
      ipcRenderer.invoke("rayu:workspace:set", { path: targetPath }),
    ensure: (targetPath, name) =>
      ipcRenderer.invoke("rayu:workspace:ensure", {
        path: targetPath,
        ...(name ? { name } : {}),
      }),
    importProjectGroup: (targetPath, sessionIds, name) =>
      ipcRenderer.invoke("rayu:workspace:import-project-group", {
        path: targetPath,
        sessionIds,
        ...(name ? { name } : {}),
      }),
    pickFolder: () => ipcRenderer.invoke("rayu:workspace:pick-folder"),
    pickFiles: () => ipcRenderer.invoke("rayu:workspace:pick-files"),
    getDroppedFilePath: (file) => webUtils.getPathForFile(file),
    resolveDroppedReferences: (paths) =>
      ipcRenderer.invoke("rayu:workspace:resolve-dropped", { paths }),
    findMentions: (query, sessionId) =>
      ipcRenderer.invoke("rayu:workspace:list-files", { query, sessionId }),
    captureAppshot: () => ipcRenderer.invoke("rayu:workspace:capture-appshot"),
    readFile: (filePath, options) =>
      ipcRenderer.invoke("rayu:workspace:read-file", {
        filePath,
        ...(options && typeof options.maxBytes === "number"
          ? { maxBytes: options.maxBytes }
          : {}),
        ...(options && typeof options.sessionId === "string" && options.sessionId
          ? { sessionId: options.sessionId }
          : {}),
      }),
    writeFile: (input) =>
      ipcRenderer.invoke("rayu:workspace:write-file", input),
    listFiles: () => ipcRenderer.invoke("rayu:workspace:list-files"),
    listPaths: () => ipcRenderer.invoke("rayu:workspace:list-files", "paths"),
    listRecent: () => ipcRenderer.invoke("rayu:workspace:list-recent"),
  },
  storage: {
    getPreferences: () => ipcRenderer.invoke("rayu:storage:get-preferences"),
    updatePreferences: (patch) =>
      ipcRenderer.invoke("rayu:storage:update-preferences", patch),
    onPreferencesChange: (callback) => {
      const listener = (_event, preferences) => callback(preferences)
      ipcRenderer.on("rayu:storage:preferences-changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:storage:preferences-changed", listener)
      }
    },
    getSessionStore: () => ipcRenderer.invoke("rayu:storage:get-sessions"),
    saveSessionStore: (store) =>
      ipcRenderer.invoke("rayu:storage:save-sessions", store),
    getTemplates: () => ipcRenderer.invoke("rayu:storage:get-templates"),
    saveTemplate: (input) =>
      ipcRenderer.invoke("rayu:storage:save-template", input),
    deleteTemplate: (id) =>
      ipcRenderer.invoke("rayu:storage:delete-template", { id }),
    getSidebarState: () =>
      ipcRenderer.invoke("rayu:storage:get-sidebar-state"),
    saveSidebarState: (state) =>
      ipcRenderer.invoke("rayu:storage:save-sidebar-state", state),
    onSidebarStateChange: (callback) => {
      const listener = (_event, state) => {
        callback(state)
      }
      ipcRenderer.on("rayu:storage:sidebar-changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:storage:sidebar-changed", listener)
      }
    },
  },
  extensions: {
    list: () => ipcRenderer.invoke("rayu:extensions:list"),
    upsertMcp: (input) => ipcRenderer.invoke("rayu:extensions:upsert-mcp", input),
    removeMcp: (id, scope) =>
      ipcRenderer.invoke("rayu:extensions:remove-mcp", { id, scope }),
    createSkill: (input) =>
      ipcRenderer.invoke("rayu:extensions:create-skill", input),
    installSkill: (input) =>
      ipcRenderer.invoke("rayu:extensions:install-skill", input),
    toggleSkill: (skillId) =>
      ipcRenderer.invoke("rayu:extensions:toggle-skill", { skillId }),
    readInstruction: (filePath) =>
      ipcRenderer.invoke("rayu:extensions:read-instruction", { filePath }),
    writeInstruction: (filePath, content) =>
      ipcRenderer.invoke("rayu:extensions:write-instruction", {
        filePath,
        content,
      }),
  },
  git: {
    getChanges: () => ipcRenderer.invoke("rayu:git:changes"),
    getFileDiff: (filePath) =>
      ipcRenderer.invoke("rayu:git:file-diff", { filePath }),
    getCommits: () => ipcRenderer.invoke("rayu:git:commits"),
    listBranches: () => ipcRenderer.invoke("rayu:git:branches"),
    checkoutBranch: (branch) =>
      ipcRenderer.invoke("rayu:git:checkout", { branch }),
    createBranch: (branch, checkout) =>
      ipcRenderer.invoke("rayu:git:create-branch", { branch, checkout }),
    fetch: () => ipcRenderer.invoke("rayu:git:fetch"),
    pull: () => ipcRenderer.invoke("rayu:git:pull"),
    push: (setUpstream) =>
      ipcRenderer.invoke("rayu:git:push", setUpstream === undefined ? undefined : { setUpstream }),
    init: () => ipcRenderer.invoke("rayu:git:init"),
    createWorktree: (baseBranch, options) =>
      ipcRenderer.invoke("rayu:git:create-worktree", {
        baseBranch,
        ...(options && typeof options === "object" ? options : {}),
      }),
    toggleStage: (filePath, staged) =>
      ipcRenderer.invoke("rayu:git:toggle-stage", { filePath, staged }),
    stageAll: (staged) =>
      ipcRenderer.invoke("rayu:git:stage-all", { staged }),
    discardFile: (filePath) =>
      ipcRenderer.invoke("rayu:git:discard-file", { filePath }),
    commit: (message) =>
      ipcRenderer.invoke("rayu:git:commit", { message }),
    createPr: (input) => ipcRenderer.invoke("rayu:git:create-pr", input),
  },
  terminal: {
    runCommand: (command) =>
      ipcRenderer.invoke("rayu:terminal:run", { command }),
    ptyCreate: (input) =>
      ipcRenderer.invoke("rayu:terminal:pty-create", input),
    ptyWrite: (sessionId, data) =>
      ipcRenderer.invoke("rayu:terminal:pty-write", { sessionId, data }),
    ptyResize: (sessionId, cols, rows) =>
      ipcRenderer.invoke("rayu:terminal:pty-resize", { sessionId, cols, rows }),
    ptyKill: (sessionId) =>
      ipcRenderer.invoke("rayu:terminal:pty-kill", { sessionId }),
    onPtyData: (callback) => {
      const listener = (_event, payload) => {
        callback(payload)
      }
      ipcRenderer.on("rayu:terminal:pty-data", listener)
      return () => {
        ipcRenderer.removeListener("rayu:terminal:pty-data", listener)
      }
    },
    onPtyExit: (callback) => {
      const listener = (_event, payload) => {
        callback(payload)
      }
      ipcRenderer.on("rayu:terminal:pty-exit", listener)
      return () => {
        ipcRenderer.removeListener("rayu:terminal:pty-exit", listener)
      }
    },
  },
  auth: {
    getState: () => ipcRenderer.invoke("rayu:auth:state"),
    refresh: () => ipcRenderer.invoke("rayu:auth:refresh"),
    getModelAccessDetail: (modelCode) =>
      ipcRenderer.invoke("rayu:auth:model-access-detail", { modelCode }),
    acceptModelPolicy: (input) =>
      ipcRenderer.invoke("rayu:auth:accept-model-policy", input),
    cancelModelAccessRequest: (modelCode) =>
      ipcRenderer.invoke("rayu:auth:cancel-model-access-request", { modelCode }),
    signInWithBrowser: () => ipcRenderer.invoke("rayu:auth:sign-in-browser"),
    cancelSignIn: () => ipcRenderer.invoke("rayu:auth:cancel-sign-in"),
    signInWithApiKey: (apiKey) =>
      ipcRenderer.invoke("rayu:auth:sign-in-apikey", { apiKey }),
    completeCallback: (callbackUrl) =>
      ipcRenderer.invoke("rayu:auth:complete-callback", { callbackUrl }),
    setLimitMode: (mode) =>
      ipcRenderer.invoke("rayu:auth:set-limit-mode", { mode }),
    signOut: () => ipcRenderer.invoke("rayu:auth:sign-out"),
    onAuthChange: (callback) => {
      const listener = (_event, state) => {
        callback(state)
      }
      ipcRenderer.on("rayu:auth:changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:auth:changed", listener)
      }
    },
  },
  cloud: {
    streamChat: (input) => ipcRenderer.invoke("rayu:cloud:stream-chat", input),
    cancelStream: (sessionId) =>
      ipcRenderer.invoke("rayu:cloud:cancel-stream", { sessionId }),
  },
  native: {
    openInExcel: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:native:open-excel",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    openInWord: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:native:open-word",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    openInPowerPoint: (input) =>
      ipcRenderer.invoke("rayu:native:open-powerpoint", input),
    openInVSCode: (targetPath, line, sessionId) =>
      ipcRenderer.invoke("rayu:native:open-vscode", {
        targetPath,
        line,
        ...(sessionId ? { sessionId } : {}),
      }),
    openExternal: (url) =>
      ipcRenderer.invoke("rayu:native:open-external", { url }),
    revealInFinder: (targetPath) =>
      ipcRenderer.invoke("rayu:native:reveal-in-finder", { targetPath }),
    openPath: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:native:open-path",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    setKeepAwake: (enabled) =>
      ipcRenderer.invoke("rayu:native:keep-awake", { enabled }),
  },
  office: {
    pickExcelFile: () => ipcRenderer.invoke("rayu:office:pick-excel"),
    readExcel: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:office:read-excel",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    writeExcel: (input) => ipcRenderer.invoke("rayu:office:write-excel", input),
    pickPowerPointFile: () => ipcRenderer.invoke("rayu:office:pick-pptx"),
    readPowerPoint: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:office:read-pptx",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    createPowerPoint: (input) =>
      ipcRenderer.invoke("rayu:office:create-pptx", input),
    pickWordFile: () => ipcRenderer.invoke("rayu:office:pick-word"),
    readWord: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:office:read-word",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    writeWord: (input) => ipcRenderer.invoke("rayu:office:write-word", input),
    pickMarkdownFile: () => ipcRenderer.invoke("rayu:office:pick-markdown"),
    readMarkdown: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:office:read-markdown",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
  },
  media: {
    inspect: (filePath, sessionId) =>
      ipcRenderer.invoke(
        "rayu:media:inspect",
        sessionId ? { filePath, sessionId } : { filePath }
      ),
    pick: (category) =>
      ipcRenderer.invoke("rayu:media:pick", category ? { category } : undefined),
  },
  desktop: {
    onArtifact: (callback) => {
      const listener = (_event, artifact) => {
        callback(artifact)
      }
      ipcRenderer.on("rayu:desktop:artifact", listener)
      return () => {
        ipcRenderer.removeListener("rayu:desktop:artifact", listener)
      }
    },
    getZoomFactor: () => webFrame.getZoomFactor(),
    onConfirmQuit: (callback) => {
      const listener = (_event, prompt) => callback(prompt)
      ipcRenderer.on("rayu:desktop:confirm-quit", listener)
      return () => {
        ipcRenderer.removeListener("rayu:desktop:confirm-quit", listener)
      }
    },
    replyQuit: (id, action) =>
      ipcRenderer.invoke("rayu:desktop:quit-reply", { id, action }),
    setTitleRowZoom: (zoom) =>
      ipcRenderer.invoke("rayu:desktop:title-row-zoom", { zoom }),
    onFullScreenChange: (callback) => {
      const listener = (_event, payload) => {
        callback(payload)
      }
      ipcRenderer.on("rayu:desktop:full-screen", listener)
      return () => {
        ipcRenderer.removeListener("rayu:desktop:full-screen", listener)
      }
    },
    onOpenSession: (callback) => {
      const listener = (_event, payload) => {
        callback(payload)
      }
      ipcRenderer.on("rayu:desktop:open-session", listener)
      return () => {
        ipcRenderer.removeListener("rayu:desktop:open-session", listener)
      }
    },
  },
  window: {
    // Asked once, before the first paint, so that the page starts with its tabs.
    getStart: () => ipcRenderer.sendSync("rayu:window:start"),
    ready: () => ipcRenderer.invoke("rayu:window:ready"),
    open: (chat) =>
      ipcRenderer.invoke("rayu:window:open", chat ? { chat } : undefined),
    report: (report) => ipcRenderer.invoke("rayu:window:report", report),
    onCommand: (callback) => {
      const listener = (_event, command) => callback(command)
      ipcRenderer.on("rayu:window:command", listener)
      return () => {
        ipcRenderer.removeListener("rayu:window:command", listener)
      }
    },
    onChatChanged: (callback) => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on("rayu:window:chat-changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:window:chat-changed", listener)
      }
    },
  },
  browser: {
    navigate: (url) => ipcRenderer.invoke("rayu:browser:cdp-navigate", { url }),
    snapshot: () => ipcRenderer.invoke("rayu:browser:cdp-snapshot"),
    click: (ref) => ipcRenderer.invoke("rayu:browser:cdp-click", { ref }),
    type: (ref, text, submit) =>
      ipcRenderer.invoke("rayu:browser:cdp-type", { ref, text, submit }),
    screenshot: () => ipcRenderer.invoke("rayu:browser:cdp-screenshot"),
    onEnsureOpen: (callback) => {
      const listener = (_event, payload) => {
        callback(payload)
      }
      ipcRenderer.on("rayu:browser:ensure-open", listener)
      return () => {
        ipcRenderer.removeListener("rayu:browser:ensure-open", listener)
      }
    },
  },
  telegram: {
    getState: () => ipcRenderer.invoke("rayu:telegram:state"),
    startHosted: (replaceExisting) =>
      ipcRenderer.invoke("rayu:telegram:start-hosted", { replaceExisting }),
    connectBotToken: (input) =>
      ipcRenderer.invoke("rayu:telegram:connect-bot-token", input),
    disconnect: (localOnly) =>
      ipcRenderer.invoke("rayu:telegram:disconnect", { localOnly }),
    resolveApproval: (approvalId, decision) =>
      ipcRenderer.invoke("rayu:telegram:resolve-approval", {
        approvalId,
        decision,
      }),
    setRemoteUninstall: (enabled) =>
      ipcRenderer.invoke("rayu:telegram:set-remote-uninstall", { enabled }),
    selectSession: (sessionId) =>
      ipcRenderer.invoke("rayu:telegram:select-session", { sessionId }),
    sendTestPing: () => ipcRenderer.invoke("rayu:telegram:ping"),
  },
  agents: {
    getState: (sessionId) =>
      ipcRenderer.invoke("rayu:agents:state", sessionId ? { sessionId } : {}),
    setRoleModel: (input) =>
      ipcRenderer.invoke("rayu:agents:set-role-model", input),
    setSubagentModel: (input) =>
      ipcRenderer.invoke("rayu:agents:set-subagent-model", input),
    setSubagentEffort: (input) =>
      ipcRenderer.invoke("rayu:agents:set-subagent-effort", input),
    upsertProfile: (input) =>
      ipcRenderer.invoke("rayu:agents:upsert-profile", input),
    deleteProfile: (input) =>
      ipcRenderer.invoke("rayu:agents:delete-profile", input),
  },
  updater: {
    getState: () => ipcRenderer.invoke("rayu:updater:state"),
    checkNow: (opts) => ipcRenderer.invoke("rayu:updater:check", opts),
    downloadUpdate: () => ipcRenderer.invoke("rayu:updater:download"),
    installUpdate: (opts) => ipcRenderer.invoke("rayu:updater:install", opts),
    dismissUpdate: (version) =>
      ipcRenderer.invoke(
        "rayu:updater:dismiss",
        version ? { version } : undefined
      ),
    setPreferences: (patch) =>
      ipcRenderer.invoke("rayu:updater:set-preferences", patch),
    onStateChange: (callback) => {
      const listener = (_event, state) => {
        callback(state)
      }
      ipcRenderer.on("rayu:updater:state-changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:updater:state-changed", listener)
      }
    },
  },
  notifications: {
    getState: () => ipcRenderer.invoke("rayu:notifications:state"),
    refresh: () => ipcRenderer.invoke("rayu:notifications:refresh"),
    markSeen: (ids) =>
      ipcRenderer.invoke("rayu:notifications:mark-seen", { ids }),
    onChange: (callback) => {
      const listener = (_event, snapshot) => {
        callback(snapshot)
      }
      ipcRenderer.on("rayu:notifications:changed", listener)
      return () => {
        ipcRenderer.removeListener("rayu:notifications:changed", listener)
      }
    },
  },
}

contextBridge.exposeInMainWorld("rayu", rayuApi)
