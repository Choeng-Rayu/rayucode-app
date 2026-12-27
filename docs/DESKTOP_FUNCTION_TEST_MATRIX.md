# RayuCode Desktop–Rust Engine Function-by-Function Test Matrix

This matrix catalogs **every** Desktop screen/surface, **all 207** `ipcClient` functions, **all 154** Electron `ipcMain.handle` channels, **all 13** Electron push events, **all 27** `daemon:invoke` ops, **all 12** registered Desktop SDK tools (+ **12** cloud fallback tools), **all 59** Rust `ApiRequest` variants, **all 65** `ApiEvent` variants, **all 37** `RuntimeCommand` variants, and **all 35** curated slash commands (+ built-in `/claude-code` & `/claude-desktop`), with exact target disposition and pass/fail test oracle.

> **Updated after 2026-12-10.** Section A.5 was updated from 28 to 35 curated slash commands (+ `/claude-code` and `/claude-desktop` built-in setup commands) and `capabilities.commands`. Section B was refreshed from 202 to **207** `ipcClient` methods (adding 5 `swarm` methods: `invalidateCache`, `salvage`, `decidePlan`, `renameLabel`, `resumeAll`) with current `src/lib/ipc-client.ts` line numbers. See [QA_AUDIT_DESKTOP_2026-12-10.md](./QA_AUDIT_DESKTOP_2026-12-10.md) §7 for the 2026-12-10 baseline enumerations and §1 for open defects.

---

## Section A — Screen-by-Screen & Control-by-Control Acceptance Matrix (14 Surface Groups)

### A.1 Startup, Auth Welcome & Sign-In (`AuthWelcomeScreen.tsx`, `AuthSignInDialog.tsx`, `DaemonBanner.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Cold launch signed-out inspection | `App.tsx:294-319`, `daemon-client.ts:723` | `rayu api-bridge` (`allowSignedOut`) + `auth.getState` | Private daemon boots cleanly on Unix socket / Windows named pipe; PID tracked in effective `servers.json`; UI renders `AuthWelcomeScreen` without crash. |
| Welcome (`step="welcome"`) theme toggle | `AuthWelcomeScreen.tsx:370-371` | `settings.updatePreferences` | Toggles Dark/Light immediately via CSS tokens. |
| Welcome -> Browser OAuth (`handleBrowserLogin`, copy URL, cancel) | `AuthWelcomeScreen.tsx:430-494`, `AuthSignInDialog.tsx:51-70,228-274` | `auth.signInWithBrowser`, `auth.cancelSignIn`, `native.openExternal`, `daemon.getStatus` | Opens HTTPS browser URL, copies URL, cancels cleanly; on callback completes `rayu:auth:changed` and notifies daemon (`NotifyAuthChanged`). |
| Welcome -> Continue without signing in (`authBypassed`) | `AuthWelcomeScreen.tsx:527` | `allowSignedOut` private daemon | Enters workspace for read-only inspection (`capabilities`, `models`, `files`, `changes`); sending a chat prompt returns typed D5 auth error promptly and keeps composer draft intact. |
| Manual Key / Callback (`step="manual-key"`) + clipboard paste + show/hide secret | `AuthWelcomeScreen.tsx:538-713`, `AuthSignInDialog.tsx:89` | `auth.signInWithApiKey`, `auth.completeCallback` | Validates key/URL, saves credentials, clears auth gate without stale cached errors. |
| Choose Plan (`step="choose-plan"`) & Onboarding (`step="onboarding"`: theme, accent, permission, pick workspace) | `AuthWelcomeScreen.tsx:729-1004` | `settings.updatePreferences`, `workspace.pickFolder`, `workspace.setPath` | Persists theme (`dark`/`light`), accent (`green`/`blue`), default permission, and workspace folder. |
| Connect Account (`step="connect-account"`) + Sign Out | `AuthWelcomeScreen.tsx:1015-1115`, `AuthSignInDialog.tsx:106,173` | `auth.signOut`, `cloud.cancelStream` | Aborts active cloud/harness streams, clears creds, resets workspace session cleanly. |
| Reconnecting `DaemonBanner` | `DaemonBanner.tsx:9-10`, `App.tsx:311-319` | `daemon.getStatus`, `daemon.onStatusChange`, `daemon.launch` | Displays live reconnecting/error state when socket drops; recovers on reconnect. |

### A.2 App Shell, Icon Rail & Sidebar Projects/Threads (`AppShell.tsx`, `LeftSidebar.tsx`, `sidebar-projects-pane.tsx`, `create/edit-project-dialog.tsx`, `import-sessions-dialog.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Sidebar width & Top-6 Primary Nav (`Home`, `Swarm`, `Automations`, `Plugins`, `Changes`, `Telegram Remote`) + Settings (`Cmd+,`) | `globals.css:98`, `navigation.ts:10-22`, `LeftSidebar.tsx:470-484` | `useAppStore.setActiveRoute`, hover prefetch (`sidebar-projects-pane`, `use-swarm`, `use-automations`, `use-plugins`, `use-changes`, `use-telegram`) | `--sidebar-w: 296px`; rail slot #2 navigates to `swarm`; all 9 routes render inside `<SectionErrorBoundary>` + `<Suspense>` with zero-CLS skeletons; 0 phantom sessions created on hover/click. |
| Toggle sidebar (`aria-label="Toggle sidebar"`), Back/Forward (`Cmd+[` / `Cmd+]`, `LeftSidebar:966-993,1148-1175`) | `LeftSidebar.tsx:433`, `AppShell.tsx:122-131` | `useAppStore` (`toggleLeftSidebar`, `goBack`, `goForward`) | Collapses/restores sidebar cleanly; history back/forward works across routes. |
| Global shortcuts (`Cmd+1`, `Cmd+J`, `Cmd+;`, `Cmd+K` / `/` focus) | `AppShell.tsx:116-165` | `useAppStore.openRightTab`, `toggleRightSidebar` | Matches `Settings -> Shortcuts` 1:1; opens Terminal (`Cmd+J`), Context/Inspector, toggles sidebar (`Cmd+;`). |
| Plan & Usage limits strip (`aria-label="Plan & usage limits"`), Auth refresh, Mini & Pet toggle, External Docs/Changelog/Dashboard/About | `LeftSidebar.tsx:520-887` | `auth.refresh`, `settings.getState`, `settings.updatePreferences`, `native.openExternal` | Displays live usage/plan bars (or signed-out prompt), external links enforce `http:`/`https:`, toggle updates `showMiniPet`. |
| Search chats, Filter by agent source, Organize/Sort/Show menus, Sections create/collapse | `LeftSidebar.tsx:1207-1259`, `sidebar-projects-pane.tsx:1532-1869` | `sidebar.getState`, `sidebar.saveState`, `sidebar.onStateChange` | Persists sort/grouping/filters atomically via `storage:save-sidebar-state`; cross-window `sidebar-changed` stays in sync. |
| Create/Edit Project dialogs, Pin/Unpin, Move Up/Down, Assign Section, Reveal in Finder, Archive Project Chats, Remove Project, Start New Chat in Project | `sidebar-projects-pane.tsx:760-937,1309-1455`, `create-project-dialog.tsx`, `edit-project-dialog.tsx` | `workspace.pickFolder`, `workspace.ensure`, `workspace.setPath`, `native.revealInFinder`, `sessions.createSession`, `sessions.archive`, `sessions.restore` | Folder picker uses `realpath`; creating/opening project updates workspace atomically; archiving/undo restores exact sessions; zero unpinned data loss. |
| Import external sessions (`Claude Code`, `Claude Cowork`, etc.) | `import-sessions-dialog.tsx:59-155`, `GettingStartedCard.tsx:236,486` | `sessions.listExternalProjects`, `sessions.importExternal`, `workspace.importProjectGroup` | Discovers external projects, imports selected sessions idempotently without duplicate threads. |
| Thread row: Open, Rename inline, Pin/Unpin, Archive/Restore toast | `sidebar-projects-pane.tsx:950-1267` | `sessions.rename`, `sessions.archive`, `sessions.restore`, `workspace.setPath`, `trace.listTurns` | Switches workspace cleanly per chat; renames persist in Rust `RenameSession`; archive/restore round-trips cleanly. |
| Swarm workers quick-add / open in VS Code from sidebar | `LeftSidebar.tsx:1023-1126` | `swarm.getState` / `native.openInVSCode` | Reflects live swarm workers (no static fake workers) and opens real worktree paths in VS Code. |

### A.3 Top Bar & Right Inspector Header (`TopBar.tsx`, `RightInspectorHost.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Back / Forward / New chat (`aria-label="New chat"`), Session title badge, Open terminal, Open files & previews | `TopBar.tsx:371-520` | `useAppStore` (`setActiveSession(null)`, `setActiveRoute("home")`, `openRightTab`) | Returns cleanly to `HomeView`; opens `terminal` or `files` right pane. |
| More Actions menu (`Toggle Side Chat`, `Automations`, `Keep computer awake` switch, links) | `TopBar.tsx:111-227` | `native.setKeepAwake`, `useAppStore.toggleSideChat` | `Keep awake` calls `powerSaveBlocker` in Main and persists indicator; Side Chat toggles drawer. |
| Tabs, from two on: select, close (button, middle click, `Cmd/Ctrl+W`), `New tab` (`+`, menus, `Cmd/Ctrl+T`), `Ctrl+Tab`, list of all tabs, `Main chat` | `ChatTabStrip.tsx`, `TitleMenu.tsx`, `AgentChatBar.tsx`, `chat-tabs.ts` | `useAppStore.setActiveSession`, `sessions.follow`, `window.report` | One tab looks like no tabs. Agents stand behind their main chat, which stays in view. Closing a tab stops nothing. The first window gets its tabs back after a restart |
| `New window`, `Open in new window` | `chat-row-menu.tsx`, `TitleMenu.tsx`, File and Dock menu (`app-menu.ts`) | `window.open` | Each window has its own tabs, project, terminal and right panel. A question answered in one window disappears in the others |
| 5 Right Inspector Icon Strip tabs (`overview`, `terminal`, `diff`, `browser`, `files`) + background document pills + Close document + Full View + Close right sidebar + drag-resize handle + Restore chat bar | `TopBar.tsx:235-307,538-692`, `RightInspectorHost.tsx:184-215` | `useAppStore` (`openRightTab`, `closeDocumentToContext`, `setFullView`, `toggleRightSidebar`, `setRightWidthPx`, `setChatCollapsedByRight`) | Dragging left beyond threshold collapses chat cleanly with Restore banner; double-click resets width; full view hides/restores chrome without unmount leaks. |

### A.4 Home View, Workspace Entry & Getting Started (`home-view.tsx`, `GettingStartedCard.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Getting Started checklist: Hide setup / Undo, Collapse, Mark done, Run item action (summarize/import) | `GettingStartedCard.tsx:121-486` | `sessions.getGettingStarted`, `sessions.toggleGettingStarted`, `sessions.importExternal` | Completion state persists across restarts; Undo restores card. |
| First-turn submit from `HomeView` / `ActiveWorkspaceStage` (`handleWorkspaceSubmit`) | `home-view.tsx:72-245`, `App.tsx:88-165` | `sessions.createSession`, `harness.setPermissionMode` (**awaited**), `harness.stagePromptEffort`, `trace.sendPrompt` | Permission mode selected in composer (`Auto-Approve`/`Ask`/`Plan`) is applied via awaited `SetPermissionMode` *before* `SendMessage`; failed send preserves draft & shows inline error without losing user input. |
| Welcome Auth Banner Sign-in CTA | `home-view.tsx:245` | `setAuthDialogOpen(true)` | Opens `AuthSignInDialog` directly from bypassed signed-out mode. |

### A.5 Composer, Model/Effort Picker, Permission Picker, Slash/Mention/Attachments, Sketch & Templates (`composer.tsx`, `model-effort-popover.tsx`, `permission-popover.tsx`, `sketch-dialog.tsx`, `template-carousel.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Project / Folder selector & New Folder, Git Branch checkout & Create Worktree | `composer.tsx:914,1248-1298,1945-2097` | `workspace.getInfo`, `workspace.listRecent`, `workspace.setPath`, `workspace.pickFolder`, `workspace.listBranches`, `workspace.checkoutBranch`, `workspace.createWorktree` | Dirty-tree `checkoutBranch` fails honestly (`ok: false`) with error toast instead of lying; `createWorktree` isolates branch/cwd. |
| Model & Effort popover (`ModelEffortPopover`: catalog list, search, refresh models, effort selector `low`/`medium`/`high`/`xhigh`/`max`) | `model-effort-popover.tsx`, `composer.tsx:1391-1430` | `models.list`, `models.refresh`, `harness.setModel`, `harness.setReasoningEffort` | Force refresh discovers new models from updated provider catalogs (including OpenAI/Gemini/Cursor/Antigravity) and preserves last-good list on network failure; model & effort stick across session reload. |
| Permission Mode popover (`PermissionPopover`) | `permission-popover.tsx`, `composer.tsx:1458` | `sessions.listPermissionModes`, `harness.setPermissionMode` | Syncs bidirectionally with Rust `PermissionModeChanged` events (`App.tsx`). |
| Plus (`+`) menu: Slash commands (`/compact`, `/model`, `/effort`, `/mode`, `/clear`, `/fork`, `/rewind`, `/review`, etc. — all 35 curated commands + built-in `/claude-code` & `/claude-desktop`), Skills, Templates, Attach Files, Appshot, Sketch, Pet toggle | `composer.tsx:785-832,1080-1241,1363-1493,2394-3174` | `harness.getCapabilities`, `plugins.getState`, `templates.list`, `workspace.pickFiles`, `workspace.captureAppshot`, `harness.compact`, `harness.runtimeCommand` | Slash menu merges live `capabilities.commands` + built-in Claude setup commands + enabled local skills; combined file/image attachments respect size guard; keyboard `ArrowUp/Down/Enter/Esc` navigates menu accurately. |
| `@` File Mention autocomplete & Drag-and-Drop attachments + Attachment chips removal | `composer.tsx:637,2263-2353` | `workspace.listFiles` | Lists >250 workspace files accurately (ignoring `.git`/`node_modules`); handles spaces in filenames. |
| Sketch Dialog (Pen, Eraser, Colors, Stroke width 2/4/8, Undo, Clear, Attach PNG) | `sketch-dialog.tsx:167-285` | In-memory canvas -> PNG dataUrl attachment | Attaches rendered PNG to composer tray without UI lag. |
| Templates Carousel & Creator (`spreadsheet`, `presentation`, etc. save/delete/select) | `template-carousel.tsx:403-652`, `composer.tsx:1890,3386-3396` | `templates.list`, `templates.save`, `templates.remove` | Atomic JSON storage; saved template populates composer / Office tool flow cleanly. |
| Send / Steer / Queue / Abort / Stop buttons & Draft Recovery | `composer.tsx:1609-1851,2210-2232,3247-3349` | `trace.sendPrompt`, `trace.softInterrupt`, `trace.cancel` | Mid-turn steer/queue send concurrently with active turn ID tracking; Abort/Stop cancels active Rust turn (`Cancel`); any rejected/D5 error preserves draft text + attachments. |

### A.6 Execution Trace, Approvals, Clarifying Questions, Turn Actions & Inline Diff (`chat-stream.tsx`, `clarifying-question-card.tsx`, `turn-actions.tsx`, `inline-diff-card.tsx`, `work-trace.tsx`, `shell-card.tsx`, `cite-link.tsx`, `turn-file-summary-card.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Live streaming trace (`TextDelta/Done/Replace`, `ReasoningDelta/Done`, `ToolStart/InputDelta/Exec/Done`, `WorkTrace`, `ShellCard`, `CiteLink`) | `chat-stream.tsx:411-574`, `live-trace-store.ts` | `harness.onEvent` (`CreateStreamBatcher` 16–33ms), `trace.listTurns` | History reconciles with live turns without duplicating assistant bubbles; switching between 2 streaming sessions isolates streams cleanly. |
| Permission Request Banner (`Approve Once` / `Allow for Session` / `Deny`) | `chat-stream.tsx:574-619,928-950`, `App.tsx:323,397-403` | `trace.respondToPermission` (`ApiRequest::PermissionResponse`) | Strictly scoped per `sessionId + requestId`; approving unblocks Rust tool execution and clears only that request. |
| Clarifying Question Card (`QuestionRequestCard` options / custom answer / dismiss) | `clarifying-question-card.tsx`, `chat-stream.tsx` (wired Wave 3) | `ApiEvent::QuestionRequest`, `ApiEvent::QuestionClosed`, `ApiRequest::QuestionResponse` | Renders options cleanly inside `ChatStream`, submits exact selected answers to Rust daemon, and clears on `QuestionClosed`. |
| Steer/Queue banner pills (`Send as steer now`, `Send queued message now`, `Edit in composer`, `Cancel`) | `chat-stream.tsx:1030-1087` | `trace.softInterrupt`, `trace.cancelSoftInterrupts` | Promotes queued message, recalls into composer draft, or cancels pending soft interrupts in Rust daemon cleanly. |
| Turn Actions (`Copy`, `Fork from here`, `Pin/Unpin`) | `turn-actions.tsx:123-182` | `trace.forkTurn(sessionId, upToMessageId)`, `trace.togglePin`, `sessions.createSession` | **Exact fork**: forks conversation at the chosen turn's `upToMessageId` / `upToMessageIndex` (`exact_session_fork`), opening the forked thread truncated right after that message; Pin persists in sidebar/storage. |
| Inline Diff Card & Turn File Summary Card + `Open in VS Code` | `inline-diff-card.tsx`, `chat-stream.tsx:288-361` | `fileChanges.get`, `fileChanges.diff`, `native.openInVSCode` | Resolves workspace-relative paths safely and opens VS Code / right diff pane at exact line. |

### A.7 Right Inspector: Context, Files, Code Viewer, Diff Tab & Terminal (`context-panel.tsx`, `files-tab-panel.tsx`, `code-viewer.tsx`, `diff-tab-panel.tsx`, `terminal-panel.tsx`, `xterm-viewport.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Context Panel: Environment settings, Pick folder, Context (`ChatContext`: what fills it, readable summary, auto-compact size, compact now), Connectors link, Outputs open preview, Changes summary -> Changes view | `context-panel.tsx`, `use-context-stats.ts`, `features/context/*` | `inspector.getState`, `harness.runtimeCommand` (`context usage`, `context summary`, `autocompact`), `harness.compact`, `workspace.pickFolder`, `todos.get`, `fileChanges.get` | The context circle in the composer and the inspector show the engine's own numbers, with one request for both; outputs open corresponding preview tab; empty session shows zero phantom metrics. |
| Files Tab: Directory tree expand/collapse, Search filter, Collapse all, Toggle tree, Toggle word wrap, Copy path, Open in VS Code, Ask about line (`SideChat` / Composer cite), Binary/Truncation handling | `files-tab-panel.tsx:213-730` | `workspace.listFiles`, `workspace.read` (via `inspector.getCodeFile`), `native.openInVSCode` | Symlink escape outside workspace fails closed; binary files render binary notice instead of garbled UTF-8; >256KB files show explicit truncation banner. |
| Code Viewer: Referenced code files list, Click line to jump, Copy path, Open in VS Code, Shiki syntax highlighting (dark/light/green/blue) | `code-viewer.tsx:174-265`, `shiki-highlighter.ts` | `inspector.getCodeFile`, `native.openInVSCode` | Shiki highlighter lazy-loads cleanly with dark/light theme sync and exact line highlight. |
| Diff Tab Panel: Session `fileChanges` vs Git changes, Split/Unified toggle, Mark viewed, Comment on line (sends to Composer/SideChat), Stage/Unstage toggle, Stage all, Commit staged, Discard, Open in VS Code | `diff-tab-panel.tsx:262-1225` | `changes.getState`, `changes.toggleStage`, `changes.stageAll`, `changes.commitStaged`, `changes.rejectFile` / `discardGitFile`, `fileChanges.diff`, `fileChanges.action` | Handles >40 changed files and special ` -> ` / Unicode filenames; `discard` preserves staged index when unstaged, or explicitly reverts; commit invalidates diff/commits cache. |
| Terminal Panel (`xterm.js`): New terminal tab, Close tab, Switch tab, Clear, Full view, Terminal actions menu, Real PTY create/write/resize/kill | `terminal-panel.tsx:187-606`, `xterm-viewport.tsx:200-252` | `terminal.hasLivePty`, `terminal.ptyCreate`, `terminal.ptyWrite`, `terminal.ptyResize`, `terminal.ptyKill`, `terminal.onPtyData`, `terminal.onPtyExit` | Real interactive PTY; UTF-8 multi-byte chars intact; closing tab or quitting Electron reaps Python wrapper + child process group cleanly (0 orphans). |

### A.8 Previews & Side Chat (`previews-host.tsx`, `browser-pane.tsx`, `excel-pane.tsx`, `slide-pane.tsx`, `diagram-pane.tsx`, `markdown-pane.tsx`, `floating-ask-chat.tsx`, `SideChatDrawer.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Browser Pane: Tabs add/close/select, URL bar (`localhost` HTTP preserved!), Back/Forward/Reload, Bookmarks, Inspect element, Find in page, Print, Zoom `-/+/reset`, Device mode (`desktop`/`tablet`/`mobile`), Appshot screenshot, CDP automation & `<webview>` security | `browser-pane.tsx:185-1398`, `browser-cdp.ts` | `previews.getState`, `browser.{navigate,snapshot,click,type,screenshot}`, `workspace.captureAppshot`, `main.ts` `will-attach-webview` | `localhost:3000` stays `http://`; `<webview>` blocks `nodeIntegration` & `file://` popups; CDP detaches cleanly on pane/tab close and refreshes stale AX refs cleanly. |
| Floating Ask Chat (`FloatingAskChat`) & Side Chat Drawer (`SideChatDrawer`) | `floating-ask-chat.tsx:78-210`, `SideChatDrawer.tsx:58-126` | `previews.sendBrowserQuestion` / `harness` session turn (no canned mock reply!) | Sends real question + page/selection context through Rust engine / ephemeral ask session and renders real streamed reply or explicit auth error. |
| Excel Pane: Open `.xlsx` picker, Formula bar + grid edit, Multi-sheet switch, Save `.xlsx` (non-destructive!), Toggle Web Viewer URL, Open in Excel | `excel-pane.tsx:298-775`, `office-bridge.ts` | `office.pickExcelFile`, `office.readExcel`, `office.writeExcel`, `previews.updateExcelCell`, `native.openInExcel` | Percent values (`0.15` displayed `15%`) save back as `0.15` (not `1500%`!); untouched sheets/charts/styles in existing workbooks preserved; shared formulas & Excel errors (`#REF!`) display accurately; missing workbook shows error instead of fake demo creation. |
| Slide Pane: Slide rail, Inline edit (`title`/`subtitle`/`body`), Presenter mode, Speaker notes, Zoom (`fit`/`75`/`100`/`125`), Export/Open in PowerPoint | `slide-pane.tsx:90-587`, `office-bridge.ts` | `office.createPowerPoint`, `native.openInPowerPoint` | `OpenInPowerPointPayloadSchema` preserves `filePath`, `metrics`, and `layout`; real `.pptx` generated and opened. |
| Diagram & Markdown Panes: Zoom `-/+/fit/reset`, Copy source, Export SVG, Mermaid render, On-this-page outline, Open in VS Code | `diagram-pane.tsx:184-295`, `markdown-pane.tsx:133-185` | Local SVG export / clipboard / `native.openInVSCode` | Valid SVG export & VS Code open; offline safe Mermaid rendering. |

### A.9 Swarm (`swarm-view.tsx`, `swarm-launchpad.tsx`, `agent-roster.tsx`, `agent-inspector.tsx`, `spawn-worker-bar.tsx`, `coordination-ledger.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Swarm Launchpad (`SwarmView`): Goal, Team preset, Model selector, Launch swarm, Templates, Custom `SpawnWorkerBar` (`name`, `role`, `model`, `scope`, `task`) | `swarm-launchpad.tsx:286-416`, `spawn-worker-bar.tsx:160-247`, `swarm-view.tsx:133-146` | `GlobalRuntimeCommand(Swarm, ...)` + `swarm.*` API + `capabilities.get` | **Zero fake workers**: reads real daemon swarm status (`swarm status|list|board`); spawns real workers via Rust `Swarm` command or surfaces explicit capability-gated banner when unsupported. Opening Swarm creates **0** phantom sessions. |
| Agent Roster & Inspector & Coordination Ledger: Select agent, Toggle Pause/Resume, Direct `@agent` DM, Read touched file, Open worktree in VS Code, Ledger tabs & Inspect diff | `agent-roster.tsx:98`, `agent-inspector.tsx:85-382`, `coordination-ledger.tsx:47-201` | `GlobalRuntimeCommand(Swarm)`, `native.openInVSCode`, `changes` / `inspector` | Real worker status & worktree inspection; pauses/DMs issue real engine commands or disable with explicit reason. |

### A.10 Agents & Personas (`agents-view.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Configuration Scope toggle (`Global` vs `Project`), Default Subagent Model, 4 Built-in Role Models (`explorer`, `reviewer`, `planner`, `fast`), Create/Edit/Delete Persona Dialog (presets, name, model route, reasoning effort, description/instructions), Refresh | `agents-view.tsx:445-1176`, `agents-bridge.ts` | `GlobalRuntimeCommand(Agents / SubagentModel)` (when global) or session `RuntimeCommand` (when project), `agents.*` | Opening Global Agents creates **0** phantom sessions; `--` argument guard before descriptions; model/profile CRUD reflects immediately in Rust config and UI query cache. |

### A.11 Automations (`automations-view.tsx`, `overnight-launcher.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Overnight Launcher (`prompt`, `repo`, `duration`, `maxAgents`, `permissions`, `handoffTime`), Toggle expand/Pause/Run Now/Cancel run, Enable/Run Now scheduled task, Navigate Morning Report -> `swarm`/`changes` | `overnight-launcher.tsx:98-264`, `automations-view.tsx:188-491` | `GlobalRuntimeCommand(Overnight / Schedules)` + `capabilities.get` | Backed strictly by real Rust `Overnight` and `Schedules` commands; if a schedule mutation (`toggle`/`pause`/`run-now`/`cancel`) is unsupported by the active daemon version, control displays explicit capability gate instead of mutating fake local state. Opening creates **0** phantom sessions. |

### A.12 Plugins & MCP Connectors (`plugins-view.tsx`, `plugin-detail-view.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Category tabs / Search plugins / Featured showcase carousel / Install or Configure / Manage menu / Toggle Skill / Create Skill Modal | `plugins-view.tsx:656-1472` | `plugins.*`, `extensions.*`, `storage-bridge` | Skills written atomically to `~/.rayu/skills/` or workspace skills dir; toggle persists cleanly. |
| Plugin Detail View & Custom MCP Modal: Scope (`workspace`/`user`/`global`), Transport (`stdio`/`sse`/`http`), URL/Command/Args/Headers/Timeout/Env, Save, Remove, Run Sample Prompt, Open `~/.rayu/mcp.json` in VS Code | `plugin-detail-view.tsx:100-767`, `plugins-view.tsx:1236-1400` | `extensions.upsert-mcp`, `extensions.remove-mcp`, `GlobalRuntimeCommand(Mcp, ["reload"])`, `sessions.createSession`, `native.openInVSCode` | Editing an MCP server URL preserves existing `headers`, `timeout`, and env secrets (`D3`); malformed `.mcp.json` blocks save with repairable syntax error & keeps original file bytes (`D4`); reload uses session-less `GlobalRuntimeCommand` (`D1`) and reports disk vs reload status separately. |

### A.13 Changes & Git Workflow (`changes-view.tsx`, `diff-panel.tsx`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Changed Files list (>40 files!), Diff view mode (`Unified`/`Split`), Stage/Unstage per file, Stage/Unstage All, Open in VS Code | `changes-view.tsx:78-388`, `diff-panel.tsx:335-636` | `git:changes` (`git status -z`), `changes.*`, `fileChanges.*`, `native.openInVSCode` | Repositories with 43+ modified/untracked files show all 43+ files (`totalChangedFiles`); files named `a -> b.rs`, spaces, Unicode, and renames parse cleanly (`D2`). |
| Review decision (`Accept`/`Reject`/`Pending`), Discard file, Commit Staged, Create PR modal | `changes-view.tsx:358-631`, `diff-panel.tsx:612-636`, `git-bridge.ts:492-607` | `fileChanges.action`, `git:discard-file`, `git:commit`, `git:create-pr` | Rejecting/discarding an unstaged change preserves staged index changes (`D2`); Commit + Create PR execute real git/`gh` commands and refresh diffs & commits. |

### A.14 Settings (`settings-view.tsx`, `appearance-panel.tsx`, `settings/schemas/index.ts`)
| Control / Flow | Source Location | Backend / Engine Binding | Acceptance Oracle |
|---|---|---|---|
| Navigation sidebar collapse/back/search + 6 Panels: `Appearance`, `Account`, `Models & Config`, `Voice`, `Connections`, `Shortcuts` | `settings-view.tsx:315-2117`, `appearance-panel.tsx:33-364` | `settings.getState`, `settings.updatePreferences`, `settings.setUseAllCredits`, `auth.*`, `daemon.*`, `harness.getConfig`, `harness.patchConfig`, `harness.runtimeCommand` | Opening Settings creates **0** sessions. Schema-driven fields patch `config.toml` via Rust `PatchConfig` with optimistic-revision conflict notice; Theme/Accent/Code Font/Font Size/Reduce Motion/Mini-Pet apply immediately; Daemon Reload triggers `GlobalRuntimeCommand(ServerReload)` and confirms active daemon status; Shortcuts table matches `AppShell` keybindings 1:1. |
| `Phone` panel, only with an engine that has `phone_v1`: connect a phone (QR code, number, yes or no), what each phone may do, remove, switch for all | `phone-panel.tsx`, `settings/api/phone-control.ts`, `packages/message-ui/src/phone/*` | `GlobalRuntimeCommand(Phone)`: `status` once a second while the panel is open, `pair`, `stop_pairing`, `confirm`, `decline`, `may`, `remove`, `on`, `off` | Without `phone_v1` there is no panel and no request. Nobody gets in without a yes for the number on the screen. Leaving the panel ends the code, and what was only on because of it goes off again. **0** sessions. |

---

## Section B — All 207 `ipcClient` Functions (`src/lib/ipc-client.ts`)

Rows 1–139 were written against an earlier revision, rows 140–192 were added 2026-12-10, and rows 193–197 were added for the five newer `swarm` methods (`invalidateCache`, `salvage`, `decidePlan`, `renameLabel`, `resumeAll`). For rows 140–197 the mechanism column is derived from the method body and the caller/test columns from a source scan, so they are descriptive rather than reviewed test contracts. `media.inspect` and `updater.setPreferences` have no production caller.

Legend for **Caller Surface**: `[UI]` = direct production React caller; `[Adp]` = invoked via feature API / adapter / hook; `[Tool/Pre]` = invoked via Preload/Main tool push, capability helper, or internal helper (15 helpers covered explicitly by unit/contract tests); `[unused]` = no production caller found.

| # | Line | `ipcClient` Function | Electron IPC Channel / Mechanism | Caller Surface | Test / Verification Target |
|---|---|---|---|---|---|
| 1 | 5358 | `sessions.list` | `rayu:harness:list-sessions`, `rayu:storage:get-sessions` | `[UI][Adp]` | `daemon-client.test`, `rust-engine-acceptance` |
| 2 | 5456 | `sessions.listExternalProjects` | `rayu:harness:list-external-projects` | `[UI]` | `import-sessions-dialog`, `left-sidebar-projects.test` |
| 3 | 5479 | `sessions.importExternal` | `rayu:harness:import-external-sessions` | `[UI]` | `import-sessions-dialog`, `GettingStartedCard` |
| 4 | 5510 | `sessions.listProjects` | `rayu:harness:list-sessions`, `rayu:workspace:info` | `[UI][Adp]` | `left-sidebar-projects.test` |
| 5 | 5580 | `sessions.listRecents` | `rayu:harness:list-sessions`, `rayu:storage:get-sessions` | `[UI]` | `left-sidebar-projects.test` |
| 6 | 5615 | `sessions.getGettingStarted` | `rayu:storage:get-preferences` | `[UI]` | `GettingStartedCard` persistence test |
| 7 | 5619 | `sessions.toggleGettingStarted` | `rayu:storage:update-preferences` | `[UI]` | `GettingStartedCard` persistence test |
| 8 | 5635 | `sessions.createSession` | `rayu:harness:create-session` | `[UI][Adp]` | `App.tsx` home submit, `rust-engine-acceptance` |
| 9 | 5778 | `sessions.archive` | `rayu:harness:archive-session` | `[UI]` | `sidebar-projects-pane` archive flow |
| 10 | 5793 | `sessions.restore` | `rayu:harness:restore-session` | `[UI]` | `sidebar-projects-pane` undo archive |
| 11 | 5832 | `sessions.rename` | `rayu:harness:rename-session` | `[UI]` | `sidebar-projects-pane` inline rename |
| 11a | 5808 | `sessions.setSaved` | `rayu:harness:set-session-saved` | `[UI]` | `sidebar-projects-pane` pin/save chat (`SetSessionSaved`) |
| 12 | 5854 | `sessions.listPermissionModes` | Static + `harness.getCapabilities` | `[UI]` | `permission-popover` |
| 13 | 5884 | `models.list` | `rayu:daemon:invoke` (`models.list`) | `[UI]` | `model-effort-popover.test`, `settings-sync.test` |
| 14 | 5983 | `models.refresh` | `rayu:harness:runtime-command` (`refresh_model_list` global) | `[UI]` | `model-effort-popover.test` + 4 Rust provider tests |
| 15 | 6001 | `trace.listTurns` | `rayu:harness:get-history` | `[UI][Adp]` | `chat-stream-live.test`, `live-trace-persistence.test` |
| 16 | 6083 | `trace.sendPrompt` | `rayu:harness:send-message` / `rayu:cloud:stream-chat` | `[UI][Adp]` | `composer`, `HomeView`, D5 auth rejection + draft retention |
| 17 | 6269 | `trace.recordTurn` | `rayu:storage:save-sessions` | `[Adp]` | `live-trace-store` persistence |
| 18 | 6321 | `trace.togglePin` | `rayu:storage:save-sessions` | `[UI]` | `turn-actions` pin toggle |
| 19 | 6334 | `trace.forkTurn` | `rayu:harness:fork-session` | `[UI]` | `turn-actions` exact-boundary `upToMessageId` fork (`D16`) |
| 20 | 6374 | `trace.cancel` | `rayu:harness:cancel` | `[UI]` | `composer` stop/abort active turn |
| 21 | 6384 | `trace.softInterrupt` | `rayu:harness:soft-interrupt` | `[UI]` | `multi-session-steer-queue.test` |
| 22 | 6419 | `trace.cancelSoftInterrupts` | `rayu:harness:cancel-soft-interrupts` | `[UI]` | `chat-stream-live.test` queue cancel/edit |
| 23 | 6434 | `trace.respondToPermission` | `rayu:harness:permission-response` | `[UI]` | `chat-stream` per-session permission isolation (`D14`) |
| 24 | 6451 | `inspector.getState` | `rayu:daemon:invoke` (`models.runtimeInfo`, `fileChanges.get`, `todos.get`) + `rayu:extensions:list` | `[UI][Adp]` | `context-panel.test` |
| 25 | 6863 | `inspector.getCodeFile` | `rayu:workspace:read-file` | `[UI][Adp]` | `files-tab-panel`, `code-viewer` |
| 26 | 6976 | `inspector.runTerminalCommand` | `rayu:terminal:run` | `[Tool/Pre]` | Legacy command execution helper tested in `terminal-bridge.test` |
| 27 | 7001 | `workspace.getInfo` | `rayu:workspace:info` | `[UI]` | `composer`, `LeftSidebar`, `workspace-bridge.test` |
| 28 | 7010 | `workspace.pickFolder` | `rayu:workspace:pick-folder` | `[UI]` | `create-project-dialog`, `context-panel`, `composer` |
| 29 | 7015 | `workspace.pickFiles` | `rayu:workspace:pick-files` | `[UI]` | `composer` attachment picker |
| 30 | 7028 | `workspace.captureAppshot` | `rayu:workspace:capture-appshot` | `[UI]` | `composer`, `browser-pane` screenshot |
| 31 | 7033 | `workspace.setPath` | `rayu:workspace:set` | `[UI]` | `sidebar-projects-pane`, `composer` |
| 32 | 7038 | `workspace.ensure` | `rayu:workspace:ensure` | `[UI]` | `create-project-dialog` |
| 33 | 7074 | `workspace.importProjectGroup` | `rayu:workspace:import-project-group` | `[UI]` | `import-sessions-dialog` |
| 34 | 7121 | `workspace.listFiles` | `rayu:workspace:list-files` | `[UI][Adp]` | `composer` `@` mentions, `files-tab-panel`, >250 file test |
| 34b | 7098 | `workspace.resolveDroppedReferences` | `rayu:workspace:resolve-dropped` | `[UI]` | `composer` OS folder & file drag-and-drop resolution (`composer-slash-skills.test`) |
| 35 | 7132 | `workspace.listRecent` | `rayu:workspace:list-recent` | `[UI]` | `composer` recent workspace dropdown |
| 36 | 7143 | `workspace.listBranches` | `rayu:git:branches` | `[UI]` | `composer` branch selector |
| 37 | 7163 | `workspace.checkoutBranch` | `rayu:git:checkout` | `[UI]` | `composer` dirty-checkout error test (`D2`) |
| 38 | 7180 | `workspace.createWorktree` | `rayu:git:create-worktree` | `[UI]` | `composer` worktree creation (`D2`) |
| 39 | 7221 | `previews.getState` | `rayu:workspace:info` + store | `[UI][Adp]` | `excel-pane.test`, `browser-pane` |
| 40 | 7224 | `previews.updateExcelCell` | `rayu:office:write-excel` | `[UI][Adp]` | `excel-pane.test`, percent & sheet preservation (`D11`) |
| 41 | 7263 | `previews.sendBrowserQuestion` | Real Rust session / ephemeral side ask (`D17`) | `[UI][Adp]` | `floating-ask-chat` real turn test |
| 42 | 7324 | `swarm.getState` | `GlobalRuntimeCommand(Swarm)` + `capabilities.get` | `[UI][Adp]` | `swarm-view` 0-fake / 0-phantom-session test (`D1`, `D17`) |
| 43 | 7344 | `swarm.spawnWorker` | `GlobalRuntimeCommand(Swarm, ["spawn", ...])` | `[UI][Adp]` | `swarm-launchpad` / capability-gate test |
| 44 | 7541 | `swarm.toggleAgentState` | `GlobalRuntimeCommand(Swarm, ...)` | `[UI][Adp]` | `agent-inspector` capability-gate test |
| 45 | 7621 | `swarm.sendDm` | `GlobalRuntimeCommand(Swarm, ...)` / session | `[UI][Adp]` | `agent-inspector` direct message test |
| 46 | 7831 | `automations.getState` | `GlobalRuntimeCommand(Overnight)` + `GlobalRuntimeCommand(Schedules)` + `capabilities.get` | `[UI][Adp]` | `automations-view.test` (`D1`, `D17`) |
| 47 | 7934 | `automations.launchOvernight` | `GlobalRuntimeCommand(Overnight, ...)` | `[UI][Adp]` | `automations-view.test` |
| 48 | 8242 | `automations.toggleSchedule` | `GlobalRuntimeCommand(Schedules, ...)` / capability gate | `[UI][Adp]` | `automations-view.test` |
| 49 | 8332 | `plugins.getState` | `rayu:extensions:list` | `[UI][Adp]` | `plugins-view.test` |
| 50 | 8853 | `plugins.toggleInstall` | `rayu:storage:get-preferences` / `update-preferences` | `[UI][Adp]` | `plugins-view.test` |
| 51 | 8931 | `plugins.upsertMcp` | `rayu:extensions:upsert-mcp` | `[UI]` | `plugins-view.test`, `storage-bridge.test` (`D3`, `D4`) |
| 52 | 8965 | `plugins.removeMcp` | `rayu:extensions:remove-mcp` | `[UI]` | `storage-bridge.test` (`.mcp.json`, `~/.rayu/mcp.json`, `~/.mcp.json`) |
| 53 | 8990 | `plugins.createSkill` | `rayu:extensions:create-skill` | `[UI]` | `plugins-view` skill creation |
| 53b | 9014 | `plugins.installSkill` | `rayu:extensions:install-skill` | `[UI]` | `plugins-view` Obsidian Connectors & endorsed skill pack installation (`skill-installer.test`, `plugins-view.test`) |
| 54 | 9071 | `plugins.toggleSkill` | `rayu:extensions:toggle-skill` | `[Tool/Pre][UI]` | Wire in `plugins-view` skill switch + `plugins-view.test` (`D19`) |
| 55 | 9218 | `plugins.setFeatured` | `rayu:storage:update-preferences` | `[UI][Adp]` | `plugins-view.test` |
| 56 | 9232 | `changes.getState` | `rayu:git:changes` + `fileChanges.get` | `[UI][Adp]` | `changes-view.test`, `git-bridge.test` (`D2`, >40 files) |
| 57 | 9257 | `changes.acceptFile` | `rayu:file-changes:action` | `[UI][Adp]` | `changes-view.test`, `diff-tab-panel` |
| 58 | 9282 | `changes.rejectFile` | `rayu:file-changes:action`, `rayu:git:discard-file` | `[UI][Adp]` | `git-bridge.test` staged-preserving discard (`D2`) |
| 59 | 9307 | `changes.toggleStage` | `rayu:git:toggle-stage` | `[UI][Adp]` | `changes-view.test` |
| 60 | 9322 | `changes.stageAll` | `rayu:git:stage-all` | `[UI][Adp]` | `changes-view.test` |
| 61 | 9373 | `changes.commitStaged` | `rayu:git:commit` | `[UI][Adp]` | `changes-view.test` |
| 62 | 9380 | `changes.createPullRequest` | `rayu:git:create-pr` | `[Tool/Pre][UI]` | Wire in `changes-view.tsx` PR modal + `changes-view.test` (`D19`) |
| 63 | 9399 | `changes.getCommits` | `rayu:git:commits` | `[UI][Adp]` | `diff-tab-panel`, `changes-view.test` |
| 63a | 9392 | `changes.getFileDiff` | `rayu:git:file-diff` | `[UI][Adp]` | `changes-view`, `wave3-engine-parity.test` lazy diff on deferred (>40) file |
| 64 | 9438 | `telegram.getState` | `rayu:telegram:state` (`GlobalRuntimeCommand`) | `[UI][Adp]` | `telegram-view.test` + `0 phantom chats` (`D1`) |
| 65 | 9448 | `telegram.setMode` | Local mode preference + `rayu:telegram:state` | `[UI][Adp]` | `telegram-view.test` |
| 66 | 9457 | `telegram.startHosted` | `rayu:telegram:start-hosted` | `[UI][Adp]` | `telegram-view.test` |
| 67 | 9485 | `telegram.connectBotToken` | `rayu:telegram:connect-bot-token` | `[UI][Adp]` | `telegram-view.test` |
| 68 | 9515 | `telegram.disconnect` | `rayu:telegram:disconnect` | `[UI][Adp]` | `telegram-view.test` |
| 69 | 9541 | `telegram.resolveApproval` | `rayu:telegram:resolve-approval` | `[UI][Adp]` | `telegram-view.test` |
| 70 | 9566 | `telegram.setRemoteUninstall` | `rayu:telegram:set-remote-uninstall` | `[UI][Adp]` | `telegram-view.test` |
| 71 | 9584 | `telegram.selectSession` | `rayu:telegram:select-session` | `[UI][Adp]` | `telegram-view.test` |
| 72 | 9604 | `telegram.sendTestPing` | `rayu:telegram:ping` | `[UI][Adp]` | `telegram-view.test` |
| 73 | 9629 | `settings.getState` | `rayu:storage:get-preferences` + `rayu:auth:state` + `rayu:daemon:status` + `harness.getConfig` | `[UI][Adp]` | `settings-sync.test`, `settings-view` |
| 74 | 9740 | `settings.updatePreferences` | `rayu:storage:update-preferences` | `[UI][Adp]` | `appearance-panel`, `LeftSidebar`, `AuthWelcomeScreen` |
| 75 | 9753 | `settings.setUseAllCredits` | `rayu:storage:update-preferences` / backend billing | `[UI][Adp]` | `settings-view` account billing toggle |
| 76 | 9767 | `harness.onEvent` | `rayu:harness:event` listener | `[UI]` | `App.tsx`, `chat-stream`, `harness-adapter.test` |
| 77 | 9778 | `harness.recordSyncedModel` | `harness-adapter` store | `[UI]` | `App.tsx:385`, `harness-adapter.test` |
| 78 | 9789 | `harness.recordSyncedEffort` | `harness-adapter` store | `[UI]` | `App.tsx:387`, `harness-adapter.test` |
| 79 | 9802 | `harness.stagePromptEffort` | `harness-adapter` store | `[UI]` | `home-view:158`, `App.tsx:129` |
| 80 | 9811 | `harness.setModel` | `rayu:harness:set-model` | `[UI]` | `composer`, `model-effort-popover.test` |
| 81 | 9826 | `harness.setReasoningEffort` | `rayu:harness:set-effort` | `[UI]` | `composer`, `model-effort-popover.test` |
| 82 | 9843 | `harness.compact` | `rayu:harness:compact` | `[UI]` | `composer` `/compact [what to keep]`, `chat-context.test` |
| 83 | 9868 | `harness.runtimeCommand` | `rayu:harness:runtime-command` (routes global cmds cleanly!) | `[UI]` | `composer`, `settings-view` daemon reload (`D9`) |
| 83a | 9879 | `harness.globalRuntimeCommand` | `rayu:harness:global-runtime-command` | `[UI][Adp]` | `settings-view` `server_reload`, `telegram`, `agents`, 0 phantom chats (`D1`, `D19`) |
| 83b | 9892 | `harness.respondToQuestion` | `rayu:harness:question-response` | `[UI][Adp]` | `chat-stream` live `AskUserQuestion` card (`D15`, `wave3-engine-parity.test`) |
| 84 | 9906 | `harness.getCapabilities` | `rayu:harness:get-capabilities` | `[UI][Adp]` | `composer`, `swarm`, `automations`, `contract-coverage` |
| 85 | 9915 | `harness.getConfig` | `rayu:harness:get-config` | `[UI][Adp]` | `settings-view` Models/Config |
| 86 | 9922 | `harness.patchConfig` | `rayu:harness:patch-config` | `[UI][Adp]` | `settings-view` optimistic revision + conflict error |
| 87 | 9938 | `harness.setPermissionMode` | `rayu:harness:set-permission-mode` | `[UI]` | `App.tsx` awaited submit + `composer` + `permission-popover` |
| 88 | 9958 | `daemon.getStatus` | `rayu:daemon:status` | `[UI]` | `App.tsx:311`, `DaemonBanner`, `settings-view` |
| 89 | 9992 | `daemon.launch` | `rayu:daemon:launch` | `[UI]` | `settings-view:1916` |
| 89b | 9994 | `daemon.openWindowsSecurity` | `rayu:daemon:open-windows-security` | `[UI]` | `EngineBlockedGate` |
| 89a | 10022 | `daemon.updateEngine` | `rayu:daemon:update-engine` | `[UI]` | `AboutDialog`, `settings-view` |
| 90 | 10048 | `daemon.onStatusChange` | `rayu:daemon:status-changed` listener | `[UI]` | `App.tsx:316`, `DaemonBanner` |
| 91 | 10068 | `auth.getState` | `rayu:auth:state` | `[UI]` | `App.tsx:294`, `AuthWelcomeScreen` |
| 92 | 10086 | `auth.refresh` | `rayu:auth:refresh` | `[UI]` | `App.tsx:298`, `LeftSidebar:520` |
| 92a | 10106 | `auth.getModelAccessDetail` | `rayu:auth:model-access-detail` | `[UI]` | `ModelAccessModal` |
| 92b | 10117 | `auth.acceptModelPolicy` | `rayu:auth:accept-model-policy` | `[UI]` | `ModelAccessModal` |
| 92c | 10130 | `auth.cancelModelAccessRequest` | `rayu:auth:cancel-model-access-request` | `[UI]` | `ModelAccessModal` |
| 93 | 10141 | `auth.signInWithBrowser` | `rayu:auth:sign-in-browser` | `[UI]` | `AuthWelcomeScreen`, `AuthSignInDialog` |
| 94 | 10160 | `auth.cancelSignIn` | `rayu:auth:cancel-sign-in` | `[UI]` | `AuthWelcomeScreen`, `AuthSignInDialog` |
| 95 | 10176 | `auth.signInWithApiKey` | `rayu:auth:sign-in-apikey` | `[UI]` | `AuthWelcomeScreen`, `AuthSignInDialog` |
| 96 | 10195 | `auth.completeCallback` | `rayu:auth:complete-callback` | `[UI]` | `AuthWelcomeScreen`, `AuthSignInDialog` |
| 96b | 10141 | `auth.setLimitMode` | `rayu:auth:set-limit-mode` | `[UI]` | `TurnNoticeCard` (`Use all credits` pacing unlock) |
| 97 | 10217 | `auth.signOut` | `rayu:auth:sign-out` | `[UI]` | `LeftSidebar:367`, `settings-view:578`, `AuthSignInDialog` |
| 98 | 10238 | `auth.onAuthChange` | `rayu:auth:changed` listener | `[UI]` | `App.tsx:303` |
| 99 | 10266 | `cloud.streamChat` | `rayu:cloud:stream-chat` | `[Tool/Pre]` | Invoked internally by `trace.sendPrompt` when signed out + cloud fallback |
| 100 | 10314 | `cloud.cancelStream` | `rayu:cloud:cancel-stream` | `[Tool/Pre]` | Invoked internally by `trace.cancel` during cloud stream + `signOut` |
| 101 | 10330 | `native.openInExcel` | `rayu:native:open-excel` | `[UI][Adp]` | `excel-pane`, `native-bridge.test` |
| 102 | 10344 | `native.openInPowerPoint` | `rayu:native:open-powerpoint` | `[UI]` | `slide-pane`, `OpenInPowerPointPayloadSchema` fields intact |
| 103 | 10380 | `native.openInVSCode` | `rayu:native:open-vscode` | `[UI][Adp]` | `files-tab-panel`, `code-viewer`, `changes-view`, `LeftSidebar`, `native-bridge.test` |
| 104 | 10390 | `native.openExternal` | `rayu:native:open-external` | `[UI][Adp]` | `LeftSidebar`, `settings-view`, `plugin-detail`, `native-bridge.test` (`https:`/`http:` allowlist!) |
| 105 | 10400 | `native.revealInFinder` | `rayu:native:reveal-in-finder` | `[UI]` | `sidebar-projects-pane` project menu |
| 106 | 10416 | `native.setKeepAwake` | `rayu:native:keep-awake` | `[UI]` | `TopBar` More actions switch |
| 107 | 10428 | `templates.list` | `rayu:storage:get-templates` | `[UI]` | `composer` template carousel |
| 108 | 10450 | `templates.save` | `rayu:storage:save-template` | `[UI]` | `composer` `TemplateCreatorDialog` |
| 109 | 10501 | `templates.remove` | `rayu:storage:delete-template` | `[UI]` | `composer` template delete |
| 110 | 10523 | `sidebar.getState` | `rayu:storage:get-sidebar-state` | `[UI]` | `sidebar-projects-pane` |
| 111 | 10560 | `sidebar.saveState` | `rayu:storage:save-sidebar-state` | `[UI]` | `sidebar-projects-pane` |
| 112 | 10581 | `sidebar.onStateChange` | `rayu:storage:sidebar-changed` listener | `[UI]` | `sidebar-projects-pane` cross-window sync |
| 113 | 10591 | `terminal.hasLivePty` | Preload bridge presence check | `[UI]` | `terminal-panel` |
| 114 | 10600 | `terminal.ptyCreate` | `rayu:terminal:pty-create` | `[Tool/Pre][UI]` | `xterm-viewport.tsx` live PTY creation |
| 115 | 10612 | `terminal.ptyWrite` | `rayu:terminal:pty-write` | `[UI]` | `xterm-viewport`, `terminal-panel` |
| 116 | 10619 | `terminal.ptyResize` | `rayu:terminal:pty-resize` | `[UI]` | `xterm-viewport` |
| 117 | 10630 | `terminal.ptyKill` | `rayu:terminal:pty-kill` | `[UI]` | `xterm-viewport`, `terminal-panel` (`D12` pgroup reap) |
| 118 | 10637 | `terminal.onPtyData` | `rayu:terminal:pty-data` listener | `[UI]` | `xterm-viewport` UTF-8 decoder test (`D12`) |
| 119 | 10646 | `terminal.onPtyExit` | `rayu:terminal:pty-exit` listener | `[UI]` | `xterm-viewport` generation-safe exit (`D12`) |
| 120 | 10658 | `office.pickExcelFile` | `rayu:office:pick-excel` | `[UI]` | `excel-pane:298` |
| 121 | 10665 | `office.readExcel` | `rayu:office:read-excel` | `[Tool/Pre]` | `office-bridge.test` (`D11` formulas/errors/bounds) |
| 122 | 10672 | `office.writeExcel` | `rayu:office:write-excel` | `[UI]` | `excel-pane:314`, `office-bridge.test` (preserve sheets/percent) |
| 123 | 10711 | `office.createPowerPoint` | `rayu:office:create-pptx` | `[Tool/Pre]` | `office-bridge.test` + Slide export |
| 124 | 10834 | `desktop.onArtifact` | `rayu:desktop:artifact` listener | `[UI]` | `AppShell:76` live artifact preview focus |
| 125 | 10844 | `browser.navigate` | `rayu:browser:cdp-navigate` | `[Tool/Pre]` | `browser-cdp.test` (`localhost` HTTP preserved `D13`) |
| 126 | 10851 | `browser.snapshot` | `rayu:browser:cdp-snapshot` | `[Tool/Pre]` | `browser-cdp.test` |
| 127 | 10865 | `browser.click` | `rayu:browser:cdp-click` | `[Tool/Pre]` | `browser-cdp.test` stale ref recovery (`D13`) |
| 128 | 10872 | `browser.type` | `rayu:browser:cdp-type` | `[Tool/Pre]` | `browser-cdp.test` |
| 129 | 10879 | `browser.screenshot` | `rayu:browser:cdp-screenshot` | `[Tool/Pre]` | `browser-cdp.test` |
| 130 | 10892 | `browser.onEnsureOpen` | `rayu:browser:ensure-open` listener | `[UI]` | `AppShell:102` |
| 131 | 11032 | `fileChanges.get` | `rayu:file-changes:get` | `[UI][Tool/Pre]` | `chat-stream:502`, `changes-api` |
| 132 | 11055 | `fileChanges.diff` | `rayu:file-changes:diff` | `[UI]` | `diff-tab-panel:476` |
| 133 | 11115 | `fileChanges.action` | `rayu:file-changes:action` | `[UI][Adp]` | `changes-api:124`, `diff-tab-panel:521` |
| 134 | 11175 | `todos.get` | `rayu:todos:get` | `[UI][Tool/Pre]` | `chat-stream:528` |
| 135 | 11195 | `agents.getState` | `rayu:agents:state` | `[UI][Adp]` | `agents-view.test` (`0 phantom sessions` `D1`) |
| 136 | 11208 | `agents.setRoleModel` | `rayu:agents:set-role-model` | `[UI][Adp]` | `agents-view.test` |
| 137 | 11244 | `agents.setSubagentModel` | `rayu:agents:set-subagent-model` | `[UI][Adp]` | `agents-view.test` |
| 138 | 11271 | `agents.upsertProfile` | `rayu:agents:upsert-profile` | `[UI][Adp]` | `agents-view.test` (`--` description safety) |
| 139 | 11313 | `agents.deleteProfile` | `rayu:agents:delete-profile` | `[UI][Adp]` | `agents-view.test` |
| 140 | 6908 | `inspector.saveCodeFile` | bridge `workspace.writeFile` | `[UI][Adp]` | `inspector-api.ts`, `markdown-pane.tsx` → `context-panel.test` |
| 141 | 7091 | `workspace.getDroppedFilePath` | none — renderer-local state only | `[UI]` | `composer.tsx` → `composer-slash-skills.test` |
| 142 | 7109 | `workspace.findMentions` | `ipcClient.workspace.listFiles` | `[UI]` | `composer.tsx` → `composer-slash-skills.test` |
| 143 | 7310 | `swarm.getRawSnapshot` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[UI]` | `chat-stream.tsx` → **none** |
| 144 | 7586 | `swarm.stopAll` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.swarm.getState` | `[Adp]` | `swarm-api.ts` → `swarm-view.test` |
| 145 | 7667 | `swarm.broadcast` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.swarm.getState` | `[Adp]` | `swarm-api.ts` → **none** |
| 146 | 7993 | `automations.cancelOvernight` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.automations.getState` | `[Adp]` | `automations-api.ts` → `automations-view.test` |
| 147 | 8025 | `automations.getOvernightLog` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[Adp]` | `automations-api.ts` → **none** |
| 148 | 8068 | `automations.reviewOvernight` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[Adp]` | `automations-api.ts` → `automations-view.test` |
| 149 | 8100 | `automations.createSchedule` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.automations.getState` | `[Adp]` | `automations-api.ts` → **none** |
| 150 | 8164 | `automations.updateSchedule` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.automations.getState` | `[Adp]` | `automations-api.ts` → **none** |
| 151 | 8265 | `automations.runScheduleNow` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.automations.getState` | `[Adp]` | `automations-api.ts` → `automations-view.test` |
| 152 | 8281 | `automations.deleteSchedule` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.automations.getState` | `[Adp]` | `automations-api.ts` → **none** |
| 153 | 8302 | `automations.decideAmbientApproval` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand`, `ipcClient.automations.getState` | `[Adp]` | `automations-api.ts` → **none** |
| 154 | 8723 | `plugins.toggleMcp` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[Adp]` | `plugins-api.ts` → **none** |
| 155 | 8760 | `plugins.testMcp` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[Adp]` | `plugins-api.ts` → **none** |
| 156 | 8796 | `plugins.setMemoryEnabled` | bridge `harness.globalRuntimeCommand`, bridge `harness.runtimeCommand`, `globalRuntimeCommand` | `[Adp]` | `plugins-api.ts` → **none** |
| 157 | 8823 | `plugins.extractMemory` | bridge `harness.runtimeCommand`, `runtimeCommand` | `[Adp]` | `plugins-api.ts` → **none** |
| 158 | 9099 | `plugins.readInstruction` | bridge `extensions.readInstruction` | `[UI]` | `plugins-view.tsx` → **none** |
| 159 | 9115 | `plugins.writeInstruction` | bridge `extensions.writeInstruction` | `[UI]` | `plugins-view.tsx` → **none** |
| 160 | 9152 | `plugins.addMemoryEntry` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[UI]` | `plugins-view.tsx` → **none** |
| 161 | 9193 | `plugins.deleteMemoryEntry` | bridge `harness.globalRuntimeCommand`, `globalRuntimeCommand` | `[UI]` | `plugins-view.tsx` → **none** |
| 162 | 9330 | `changes.createBranch` | bridge `git.createBranch` | `[UI]` | `changes-view.tsx` → **none** |
| 163 | 9340 | `changes.fetch` | `rayu:git:fetch` | `[UI]` | `changes-view.tsx` → **none** |
| 164 | 9347 | `changes.pull` | `rayu:git:pull` | `[UI]` | `changes-view.tsx` → **none** |
| 165 | 9354 | `changes.push` | bridge `git.push` | `[UI]` | `changes-view.tsx` → **none** |
| 166 | 9366 | `changes.initRepo` | `rayu:git:init` | `[UI]` | `changes-view.tsx`, `diff-tab-panel.tsx` → **none** |
| 167 | 9785 | `harness.clearSyncedModel` | none — renderer-local state only | `[Adp]` | `use-sessions.ts` → **none** |
| 168 | 9798 | `harness.clearSyncedEffort` | none — renderer-local state only | `[Adp]` | `use-sessions.ts` → **none** |
| 169 | 9852 | `harness.runSessionSlashRequest` | bridge `harness.runSessionSlashRequest` | `[UI]` | `composer.tsx` → `composer-slash-skills.test` |
| 170 | 10337 | `native.openInWord` | bridge `native.openInWord` | `[Adp]` | `desktop-message-adapter.ts`, `previews-api.ts` → `excel-pane.test` |
| 171 | 10407 | `native.openPath` | bridge `native.openPath` | `[UI]` | `audio-pane.tsx`, `image-pane.tsx` → `media-and-office-panes.test` |
| 172 | 10695 | `office.pickPowerPointFile` | `rayu:office:pick-pptx` | `[UI]` | `slide-pane.tsx` → **none** |
| 173 | 10702 | `office.readPowerPoint` | bridge `office.readPowerPoint` | `[UI]` | `slide-pane.tsx` → `media-and-office-panes.test`, `office-save.test` |
| 174 | 10748 | `office.pickWordFile` | `rayu:office:pick-word` | `[UI]` | `word-pane.tsx` → **none** |
| 175 | 10755 | `office.readWord` | bridge `office.readWord` | `[UI]` | `word-pane.tsx` → `excel-pane.test`, `office-save.test` |
| 176 | 10762 | `office.writeWord` | `rayu:office:write-word` | `[UI]` | `word-pane.tsx` → `excel-pane.test`, `office-save.test` |
| 177 | 10798 | `office.pickMarkdownFile` | `rayu:office:pick-markdown` | `[UI]` | `markdown-pane.tsx` → **none** |
| 178 | 10805 | `office.readMarkdown` | bridge `office.readMarkdown` | `[UI]` | `markdown-pane.tsx` → **none** |
| 179 | 10815 | `media.inspect` | bridge `media.inspect` | `[unused]` | — → `media-and-office-panes.test` |
| 180 | 10822 | `media.pick` | bridge `media.pick` | `[UI]` | `audio-pane.tsx`, `image-pane.tsx` → **none** |
| 181 | 10902 | `app.getVersionInfo` | `rayu:app:version-info` | `[UI]` | `AboutDialog.tsx`, `LeftSidebar.tsx` → `parity-adapters.test` |
| 182 | 10928 | `updater.getState` | `rayu:updater:state` | `[UI]` | `AboutDialog.tsx`, `LeftSidebar.tsx` → `security-hardening.test`, `update-bridge.test` |
| 183 | 10942 | `updater.checkNow` | `rayu:updater:check` | `[UI]` | `AboutDialog.tsx`, `UpdateBanner.tsx` → **none** |
| 184 | 10960 | `updater.downloadUpdate` | `rayu:updater:download` | `[UI]` | `AboutDialog.tsx`, `UpdateBanner.tsx` → `update-bridge.test` |
| 185 | 10974 | `updater.installUpdate` | `rayu:updater:install` | `[UI]` | `UpdateBanner.tsx`, `settings-view.tsx` → `update-bridge.test`, `update-banner.test` |
| 186 | 10990 | `updater.dismissUpdate` | bridge `updater.dismissUpdate` | `[UI]` | `UpdateBanner.tsx` → `update-banner.test` |
| 187 | 11005 | `updater.setPreferences` | bridge `updater.setPreferences` | `[unused]` | — → **none** |
| 188 | 11022 | `updater.onStateChange` | bridge `updater.onStateChange` | `[UI]` | `AboutDialog.tsx`, `LeftSidebar.tsx` → `update-banner.test` |
| 189 | 11347 | `notifications.getState` | `rayu:notifications:state` | `[UI]` | `NotificationsBell.tsx`, `PopMessagesModal.tsx` → `wave3-engine-parity.test`, `cross-agent-sync.test` |
| 190 | 11359 | `notifications.refresh` | `rayu:notifications:refresh` | `[UI]` | `NotificationsBell.tsx` → `model-access-governance.test` |
| 191 | 11371 | `notifications.markSeen` | bridge `notifications.markSeen` | `[UI]` | `NotificationsBell.tsx`, `PopMessagesModal.tsx` → **none** |
| 192 | 11383 | `notifications.onChange` | bridge `notifications.onChange` | `[UI]` | `NotificationsBell.tsx`, `PopMessagesModal.tsx` → **none** |
| 193 | 7307 | `swarm.invalidateCache` | none — renderer-local swarm status cache invalidation | `[Adp]` | `use-swarm.ts`, `live-trace-store.ts` → **none** |
| 194 | 7709 | `swarm.salvage` | bridge `harness.globalRuntimeCommand` (`swarm salvage`) | `[Adp]` | `swarm-api.ts` → **none** |
| 195 | 7731 | `swarm.decidePlan` | bridge `harness.globalRuntimeCommand` (`swarm approve_plan`/`reject_plan`) | `[Adp]` | `swarm-api.ts` → **none** |
| 196 | 7773 | `swarm.renameLabel` | bridge `harness.globalRuntimeCommand` (`swarm label`) | `[Adp]` | `swarm-api.ts` → **none** |
| 197 | 7797 | `swarm.resumeAll` | bridge `harness.globalRuntimeCommand` (`swarm resume all`) | `[Adp]` | `swarm-api.ts` → **none** |

---

## Section C — All 154 IPC Channels, 13 Push Events, 27 `daemon:invoke` Ops & Desktop SDK Tools

### C.1 All 147 `ipcMain.handle` Channels (`electron/main.ts` ↔ `preload.cjs`)

| Domain (#) | Channels (`rayu:*`) | Preload & Schema Guard (`ipc-schemas.ts`) | Verification Target |
|---|---|---|---|
| **Daemon (5)** | `rayu:daemon:status`, `rayu:daemon:launch`, `rayu:daemon:open-windows-security`, `rayu:daemon:update-engine`, `rayu:daemon:invoke` | Sender origin check + Zod payload schema | `daemon-client.test` |
| **Harness (28)** | `rayu:harness:list-sessions`, `rayu:harness:list-external-projects`, `rayu:harness:import-external-sessions`, `rayu:harness:create-session`, `rayu:harness:rename-session`, `rayu:harness:set-session-saved`, `rayu:harness:archive-session`, `rayu:harness:restore-session`, `rayu:harness:attach-session`, `rayu:harness:fork-session`, `rayu:harness:session-slash-request`, `rayu:harness:get-history`, `rayu:harness:send-message`, `rayu:harness:soft-interrupt`, `rayu:harness:cancel-soft-interrupts`, `rayu:harness:cancel`, `rayu:harness:permission-response`, `rayu:harness:question-response`, `rayu:harness:set-permission-mode`, `rayu:harness:runtime-info`, `rayu:harness:set-model`, `rayu:harness:set-effort`, `rayu:harness:compact`, `rayu:harness:get-capabilities`, `rayu:harness:get-config`, `rayu:harness:patch-config`, `rayu:harness:runtime-command`, `rayu:harness:global-runtime-command` | Attachment 20MB cap (`HarnessSendMessageSchema`), explicit `upToMessageId` fork, non-swallowed errors, `QuestionResponse` (`deny_unknown_fields`), global command isolation, session saved/pin sync | `daemon-client.test`, `rust-engine-acceptance.test`, `wave3-engine-parity.test` |
| **FileChanges + Todos (4)** | `rayu:file-changes:get`, `rayu:file-changes:diff`, `rayu:file-changes:action`, `rayu:todos:get` | Session-scoped change tracking & todo state | `daemon-client.test`, `changes-view.test` |
| **Workspace (12)** | `rayu:workspace:info`, `rayu:workspace:set`, `rayu:workspace:ensure`, `rayu:workspace:import-project-group`, `rayu:workspace:pick-folder`, `rayu:workspace:pick-files`, `rayu:workspace:capture-appshot`, `rayu:workspace:read-file`, `rayu:workspace:write-file`, `rayu:workspace:list-files`, `rayu:workspace:resolve-dropped`, `rayu:workspace:list-recent` | `realpathSync` symlink containment, binary NUL detection, UTF-8 safe slice, atomic revision-checked text write, >250 file listing, dropped folder/file stat resolution | `workspace-bridge.test`, `composer-slash-skills.test` |
| **Storage (9)** | `rayu:storage:get-preferences`, `rayu:storage:update-preferences`, `rayu:storage:get-sessions`, `rayu:storage:save-sessions`, `rayu:storage:get-templates`, `rayu:storage:save-template`, `rayu:storage:delete-template`, `rayu:storage:get-sidebar-state`, `rayu:storage:save-sidebar-state` (**9**!) | Atomic write (`temp + rename`), strict JSON error handling | `storage-bridge.test` |
| **Extensions (8)** | `rayu:extensions:list`, `rayu:extensions:upsert-mcp`, `rayu:extensions:remove-mcp`, `rayu:extensions:create-skill`, `rayu:extensions:install-skill`, `rayu:extensions:toggle-skill`, `rayu:extensions:read-instruction`, `rayu:extensions:write-instruction` | `D3` partial patch + `revision`, `D4` malformed `.mcp.json` fail-closed, 3-scope removal, global MCP/skills reload, native Obsidian Connectors & GitHub skill-pack install, allowlisted project/global instruction read/write | `storage-bridge.test`, `skill-installer.test`, `plugins-view.test` |
| **Git (16)** | `rayu:git:changes`, `rayu:git:file-diff`, `rayu:git:toggle-stage`, `rayu:git:stage-all`, `rayu:git:discard-file`, `rayu:git:commit`, `rayu:git:create-pr`, `rayu:git:commits`, `rayu:git:branches`, `rayu:git:checkout`, `rayu:git:create-branch`, `rayu:git:fetch`, `rayu:git:pull`, `rayu:git:push`, `rayu:git:init`, `rayu:git:create-worktree` | `-z` NUL parser, uncapped count (>40), lazy `file-diff`, literal ` -> ` paths, staged-safe discard, fail on dirty checkout, unborn repo & `git init`, branch create, fetch/pull/push with ahead/behind, auto-push PR | `git-bridge.test`, `changes-view.test`, `wave3-engine-parity.test` |
| **Terminal (5)** | `rayu:terminal:run`, `rayu:terminal:pty-create`, `rayu:terminal:pty-write`, `rayu:terminal:pty-resize`, `rayu:terminal:pty-kill` | `StringDecoder`, `SIGTERM` + `killpg` + `waitpid` reap, Windows safety | `terminal-bridge.test` |
| **Auth (11)** | `rayu:auth:state`, `rayu:auth:refresh`, `rayu:auth:model-access-detail`, `rayu:auth:accept-model-policy`, `rayu:auth:cancel-model-access-request`, `rayu:auth:sign-in-browser`, `rayu:auth:cancel-sign-in`, `rayu:auth:sign-in-apikey`, `rayu:auth:complete-callback`, `rayu:auth:set-limit-mode`, `rayu:auth:sign-out` | `signOut` aborts `activeStreams` & notifies daemon; model-access governance & `set-limit-mode` use account JWT + notify UI | `auth-bridge.test`, `model-access-governance.test` |
| **Cloud (2)** | `rayu:cloud:stream-chat`, `rayu:cloud:cancel-stream` | Tool workspace `realpath` containment + `/bin/sh` safety | `auth-bridge.test` |
| **Native (8)** | `rayu:native:open-excel`, `rayu:native:open-word`, `rayu:native:open-powerpoint`, `rayu:native:open-vscode`, `rayu:native:open-external`, `rayu:native:reveal-in-finder`, `rayu:native:open-path`, `rayu:native:keep-awake` | `http:`/`https:` scheme allowlist (`openExternal`), no fake Excel/Word synthesis, `filePath`/`metrics`/`layout` preserved, `openPath` existence guard | `native-bridge.test` |
| **Office (11)** | `rayu:office:pick-excel`, `rayu:office:read-excel`, `rayu:office:write-excel`, `rayu:office:pick-pptx`, `rayu:office:read-pptx`, `rayu:office:create-pptx`, `rayu:office:pick-word`, `rayu:office:read-word`, `rayu:office:write-word`, `rayu:office:pick-markdown`, `rayu:office:read-markdown` | Load-and-patch preserve sheets/charts/styles, CSV/TSV support, 100× percent fix, pure-Node OOXML `.docx` & `.pptx` reader/writer with tables/images/links/notes, un-truncated `.md`/`.mdx` reader & picker | `office-bridge.test`, `markdown-pane.test` |
| **Media (2)** | `rayu:media:inspect`, `rayu:media:pick` | Token-gated `rayu-media://` custom protocol with HTTP 206 byte-range streaming for video/audio/image/SVG/PDF previews | `media-bridge.test` |
| **Browser CDP (5)** | `rayu:browser:cdp-navigate`, `rayu:browser:cdp-snapshot`, `rayu:browser:cdp-click`, `rayu:browser:cdp-type`, `rayu:browser:cdp-screenshot` | `http://localhost` preserved, auto debugger detach, stale ref recovery | `browser-cdp.test` |
| **Telegram (8)** | `rayu:telegram:state`, `rayu:telegram:start-hosted`, `rayu:telegram:connect-bot-token`, `rayu:telegram:disconnect`, `rayu:telegram:resolve-approval`, `rayu:telegram:set-remote-uninstall`, `rayu:telegram:select-session`, `rayu:telegram:ping` | Global calls use `GlobalRuntimeCommand` (`0 phantom chats`) | `telegram-bridge.test`, `telegram-view.test` |
| **Agents (6)** | `rayu:agents:state`, `rayu:agents:set-role-model`, `rayu:agents:set-subagent-model`, `rayu:agents:set-subagent-effort`, `rayu:agents:upsert-profile`, `rayu:agents:delete-profile` | Global scope uses `GlobalRuntimeCommand`; `--` flag separator | `agents-bridge.test`, `agents-view.test` |
| **Updater (6)** | `rayu:updater:state`, `rayu:updater:check`, `rayu:updater:download`, `rayu:updater:install`, `rayu:updater:dismiss`, `rayu:updater:set-preferences` | SHA-256 verified GitHub Releases auto-updater (`update-bridge.ts`) + trusted sender check | `update-bridge.test`, `update-banner.test` |
| **Notifications (3)** | `rayu:notifications:state`, `rayu:notifications:refresh`, `rayu:notifications:mark-seen` | Admin pop-messages fetcher (`notifications-bridge.ts`) with per-product seen persistence + trusted sender check | `rayu-pop-messages.test` |
| **Window (5)** | `rayu:desktop:title-row-zoom` | `TitleRowZoomPayloadSchema`; re-centers the macOS window buttons when the page is zoomed + trusted sender check | `window-chrome.test` |
| | `rayu:desktop:quit-reply` | `QuitReplyPayloadSchema`; answers the "Rayu is still working" prompt before quitting + trusted sender check | `quit-flow.test`, `quit-dialog.test` |
| | `rayu:window:ready` | The page listens now. The window gets the running turns and open questions it has missed (`window-catch-up.ts`), then all engine events | `window-catch-up.test` |
| | `rayu:window:open` | `WindowOpenPayloadSchema`; opens another window, with a chat or with a new one, in the project of the chat or of the window that asks | `window-registry.test`, `app-menu.test` |
| | `rayu:window:report` | `WindowReportPayloadSchema`; tabs and active chat of a window. Keeps the connections of open chats, and the tabs of the first window for the next start | `window-registry.test`, `daemon-client-windows.test`, `storage-bridge.test` |
| **App Info (1)** | `rayu:app:version-info` | Trusted sender check; returns live Electron app version, platform, arch, and connected Rust engine version | `AboutDialog`, `LeftSidebar`, `SettingsView` |

*(Count check: 5 Daemon + 28 Harness + 4 FileChanges/Todos + 12 Workspace + 9 Storage + 8 Extensions + 16 Git + 5 Terminal + 11 Auth + 2 Cloud + 8 Native + 11 Office + 2 Media + 5 Browser CDP + 8 Telegram + 6 Agents + 6 Updater + 3 Notifications + 5 Window + 1 App Info = **155 channels** exact, verified against an AST walk of `handleTrusted` in `electron/main.ts`.)*

### C.2 All 13 Push Events (`webContents.send`)
Engine events, account, updates, notifications, preferences and the left list go to every window. Terminal output goes to the window that asked, the in-app browser and new documents to the window that shows the chat.

`rayu:daemon:status-changed` · `rayu:harness:event` · `rayu:terminal:pty-data` · `rayu:terminal:pty-exit` · `rayu:auth:changed` · `rayu:storage:sidebar-changed` · `rayu:desktop:artifact` · `rayu:browser:ensure-open` · `rayu:updater:state-changed` · `rayu:notifications:changed` · `rayu:storage:preferences-changed` · `rayu:window:command` · `rayu:window:chat-changed`

Before its first paint a page also asks once with `sendSync` (`rayu:window:start`) for its tabs and its project folder.

### C.3 All 27 `rayu:daemon:invoke` Operations (`electron/daemon-client.ts`)
`sessions.list` · `sessions.create` · `sessions.attach` · `sessions.fork` · `sessions.history` · `sessions.findGone` · `sessions.send` · `sessions.softInterrupt` · `sessions.cancelSoftInterrupts` · `sessions.cancel` · `sessions.permission` · `sessions.questionResponse` · `sessions.setPermissionMode` · `sessions.compact` · `models.runtimeInfo` · `models.list` · `models.setModel` · `models.setEffort` · `capabilities.get` · `config.get` · `config.patch` · `runtime.command` · `runtime.globalCommand` · `fileChanges.get` · `fileChanges.diff` · `fileChanges.action` · `todos.get`

### C.4 Desktop SDK Tools (12) & Cloud Fallback Tools (12)
- **Registered Desktop SDK Tools (`electron/desktop-tools.ts`):** `read_excel`, `write_excel`, `create_powerpoint`, `read_powerpoint`, `read_word`, `write_word`, `list_templates`, `save_template`, `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`.
  - Required fixes verified: fix OpenAI/JSON-schema definitions (`write_excel` `headers.type` & `rows.items`, `save_template` `prompt_spec` in `required`), wire `AbortSignal`, scope template/office paths safely, preserve formulas without `=FORMULA` corruption.
- **Cloud Fallback Tools (`electron/auth-bridge.ts:386-399`, exposed by `getCloudWorkspaceTools()` at `:505-513`):** `list_files`, `read_file`, `search_files`, `read_excel`, `write_excel`, `read_word`, `write_word`, `read_powerpoint`, `create_powerpoint`, `browser_snapshot`, `list_templates`, `save_template`.
  - **Corrected 2026-12-10.** The previous version listed only 4 cloud tools and included `run_command`, which is **not** in the allowlist — `auth-bridge.ts:382` states shell execution "is strictly forbidden here". `browser_navigate`, `browser_click`, and `browser_type` are registered SDK tools but are deliberately excluded from the cloud fallback.
  - **Open defect:** these 12 include four write tools (`write_excel`, `write_word`, `create_powerpoint`, `save_template`) that execute with no permission-mode or approval check. See [QA_AUDIT_DESKTOP_2026-12-10.md](./QA_AUDIT_DESKTOP_2026-12-10.md) §1.

---

## Section D — Complete Rust Protocol & Command Disposition (`59 + 65 + 37 + 35`)

> **Corrected 2026-12-10.** Counts verified by complete `awk` extraction over each enum body in `rayucode-v2` @ `d9083a0`. D.1 listed 58 of 59 `ApiRequest` variants (missing `GlobalRuntimeCommand`, which the file itself mentions in a footnote but never tabulates). D.2 listed 62 of 65 `ApiEvent` variants (missing `ModelFallback`, `SwarmStatus`, `SwarmMessage` — all three **are** handled by Desktop: `src/lib/harness-adapter.ts:2562`, `src/features/execution-trace/hooks/live-trace-store.ts:996, 1002`). D.4 listed 28 of 35 curated slash commands.

### D.1 All 59 `ApiRequest` Variants (`crates/rayucode-harness-api/src/requests.rs`)
**Legend:** `Used` = already wired end-to-end; `Newly wired` = wired by this plan; `Capability-gated` = gated when daemon lacks support / future panel; `CLI/Host-only` = owned intentionally by CLI/TUI/VS Code rather than Desktop renderer.

| Variant | Disposition | Desktop Consumer / Notes |
|---|---|---|
| `Hello` | `Used` | `RayucodeClient` handshake + `capabilities` |
| `ListSessions` | `Used` | `sessions.list`, `listProjects`, `listRecents` |
| `ListExternalProjects` | `Used` | `import-sessions-dialog` |
| `ImportExternalSessions` | `Used` | `import-sessions-dialog`, `GettingStartedCard` |
| `ArchiveSession` | `Used` | `sessions.archive` |
| `RestoreSession` | `Used` | `sessions.restore` |
| `SetRetentionPolicy` | `CLI/Host-only` | CLI daemon/config retention management |
| `CreateSession` | `Used` | `sessions.createSession` |
| `AttachSession` | `Used` | `DaemonClient.ensureAttached` |
| `ForkSession` | `Newly wired` | Updated with optional `up_to_message_index` / `up_to_message_id` (`D16`) |
| `TransferSession` | `CLI/Host-only` | CLI/remote session transfer |
| `DetachSession` | `Used` | `DaemonClient` multi-session switching / shutdown |
| `SendMessage` | `Used` | `trace.sendPrompt` (D5 pre-Ack auth/provider gate added) |
| `ConfigureTools` | `Used` | `DaemonClient` registers 9 `desktop-tools` |
| `ListTools` | `CLI/Host-only` | Host diagnostics |
| `ToolResult` | `Used` | `DaemonClient` returns desktop tool output to Rust |
| `Cancel` | `Used` | `trace.cancel` |
| `SoftInterrupt` | `Used` | `trace.softInterrupt` (steer/queue) |
| `GetHistory` | `Used` | `trace.listTurns` |
| `PeekSession` | `CLI/Host-only` | Headless/TUI session peek |
| `Clear` | `Used` | Composer `/clear` slash command -> clears active session history |
| `Rewind` | `Used` | Composer `/rewind` slash command (`D16` / `ui_state`) |
| `QuestionResponse` | `Newly wired` | `ClarifyingQuestionCard` -> `ipcClient.trace.respondToQuestion` (`D15`) |
| `PermissionResponse` | `Used` | `ChatStream` approval banner (`D14` per-session keyed) |
| `SetPermissionMode` | `Used` | `App.tsx` awaited submit + `composer` + `permission-popover` |
| `ListModels` | `Used` | `models.list` |
| `GetRuntimeInfo` | `Used` | `models.runtimeInfo`, `inspector.getState` |
| `RuntimeCommand` | `Used` | Session-scoped `RuntimeCommand` execution (+ new `GlobalRuntimeCommand` for session-less globals!) |
| `SetApiKey` | `Newly wired` | Synced alongside `auth-bridge.ts` API key sign-in (`D7`) |
| `ClearApiKey` | `Newly wired` | Synced alongside `auth-bridge.ts` sign-out (`D7`) |
| `NotifyAuthChanged` | `Used` | Triggered after Desktop browser/API-key/sign-out (`D7`) |
| `InvalidateUsage` | `Newly wired` | Triggered after manual `auth.refresh` in `LeftSidebar` / `Settings` |
| `ReadFile` | `CLI/Host-only` | Desktop reads workspace files safely via `workspace-bridge.ts` (future remote-daemon workspace read option) |
| `FindFiles` | `CLI/Host-only` | Desktop lists local workspace files via `workspace-bridge.ts` |
| `SearchText` | `CLI/Host-only` | Covered locally in Desktop workspace/inspector search |
| `FileStatus` | `CLI/Host-only` | Covered via `GetFileChanges` / `git-bridge` |
| `GetFileChanges` | `Used` | `fileChanges.get`, `changes.getState`, `inspector.getState` |
| `GetFileChangeDiff` | `Used` | `fileChanges.diff`, `diff-tab-panel` |
| `FileChangeAction` | `Used` | `fileChanges.action`, `changes.acceptFile`, `changes.rejectFile` |
| `GetTodoState` | `Used` | `todos.get`, `inspector.getState` |
| `AckTodoFollowUp` | `CLI/Host-only` | Engine internal/TUI ambient todo follow-up ack |
| `SetModel` | `Used` | `harness.setModel` |
| `SetContextCap` | `Capability-gated` | Settings/Composer context cap tuning (when supported by active provider) |
| `SetReasoningEffort` | `Used` | `harness.setReasoningEffort` |
| `Compact` | `Used` | `harness.compact` / `/compact` |
| `RenameSession` | `Used` | `sessions.rename` |
| `SetSessionEnv` | `CLI/Host-only` | CLI/VS Code per-session env override |
| `SetSessionSaved` | `CLI/Host-only` | `/save` CLI bookmark |
| `AppletAction` | `CLI/Host-only` | TUI interactive applet action |
| `CloseApplet` | `CLI/Host-only` | TUI interactive applet close |
| `RewindUndo` | `Capability-gated` | Undo rewind checkpoint when exposed in trace actions |
| `CancelSoftInterrupts` | `Used` | `trace.cancelSoftInterrupts` |
| `BackgroundTool` | `CLI/Host-only` | CLI/engine background tool move (`Ctrl+B`) |
| `GetCapabilities` | `Used` | `harness.getCapabilities` |
| `GetConfig` | `Used` | `harness.getConfig` (`settings-view`) |
| `PatchConfig` | `Used` | `harness.patchConfig` (`settings-view`) |
| `Ping` | `Used` | `DaemonClient` health check / `settings-view` Ping Daemon |
| `Unknown` | `CLI/Host-only` | Forward-compatibility wire fallback (`#[serde(other)]`) |
| `GlobalRuntimeCommand` | `Newly wired` | Session-less globals: swarm status/list/board, overnight, schedules, telegram, agents, mcp reload, server reload, refresh-models (`D1`, `D8`, `D9`, `D17`) |

*(58 tabulated + `GlobalRuntimeCommand` = **59 variants** exact, matching the enum body.)*

### D.2 All 65 `ApiEvent` Variants (`crates/rayucode-harness-api/src/events.rs`)
| Disposition | Count | Variants |
|---|---:|---|
| **`Used` (handled today)** | 47 | `HelloOk`, `Ok`, `RuntimeCommandResult`, `Error`, `Sessions`, `ExternalProjects`, `ExternalSessionsImported`, `Attached`, `History`, `Capabilities`, `ConfigState`, `Pong`, `TextDelta`, `TextDone`, `TextReplace`, `ReasoningDelta`, `ReasoningDone`, `Tools`, `ToolCall`, `ToolStart`, `ToolInputDelta`, `ToolExec`, `ToolDone`, `FileChangesState`, `FileChangeDiff`, `FileChangeActionResult`, `TokenUsage`, `TurnStopped`, `TurnDone`, `SoftInterruptInjected`, `SoftInterruptsCancelled`, `MessageAccepted`, `PermissionRequest`, `PermissionModeChanged`, `SessionStatus`, `ConnectionPhase`, `ModelInfo`, `Models`, `RuntimeInfo`, `CredentialUpdated`, `TodoState`, `Compacted`, `SessionRenamed`, `SessionRecovery`, **`ModelFallback`** (`harness-adapter.ts:2562`), **`SwarmStatus`** (`live-trace-store.ts:996`), **`SwarmMessage`** (`live-trace-store.ts:1002`) |
| **`Newly wired`** | 4 | `QuestionRequest` (`D15`), `QuestionClosed` (`D15`), `ConfigChanged` (global reload broadcast `D9`), `SessionForked` (exact boundary payload `D16`) |
| **`Capability-gated` / Telemetry** | 8 | `RayuCredits`, `ContextCapChanged`, `KvCacheMiss`, `BackgroundToolResult`, `WakeRequested`, `BackgroundProgress`, `SidePaneImages`, `SidePanelState` |
| **`CLI/Host-only` (explicit ignore / fallback)** | 6 | `AppletState`, `FileContent`, `Files`, `TextMatches`, `FileStatus`, `Unknown` |

*(47 + 4 + 8 + 6 = **65 variants** exact. The three bolded variants were missing from the previous version despite being handled in code.)*

### D.3 All 37 `RuntimeCommand` Variants (`crates/rayucode-harness-api/src/runtime_commands.rs`)
| Command (Exact Variant) | Global Scope? | Disposition | Desktop Surface / Oracle |
|---|---|---|---|
| `Skills` | Yes | `Used` | Composer `/skills` & Plugins skill list (`0 phantom sessions`) |
| `Context` | Session | `Used` | Context circle, composer `/context` & Inspector Context (`usage`, `summary`) |
| `Autocompact` | Session | `Used` | Composer `/autocompact` & the context panel (Harness API v1.25) |
| `Info` | Session | `Used` | Composer `/info` |
| `Cache` | Session | `Used` | Composer `/cache` |
| `Memory` | Yes | `Used` | Composer `/memory` (`0 phantom sessions` when global) |
| `Swarm` | Yes | `Newly wired` | Swarm view (`GlobalRuntimeCommand` `status|list|board`) + composer |
| `Agents` | Yes | `Used` | Agents & Personas view (`GlobalRuntimeCommand` when Global scope; Session when Project) |
| `SubagentModel` | Yes | `Used` | Agents & Personas default subagent model (`GlobalRuntimeCommand` when Global) |
| `Autoreview` | Session | `Used` | Composer `/autoreview` |
| `Autojudge` | Session | `Used` | Composer `/autojudge` |
| `Transport` | Session | `Used` | Composer `/transport` |
| `Fast` | Session | `Used` | Composer `/fast` |
| `Telemetry` | Yes | `CLI/Host-only` | CLI `/telemetry` diagnostics |
| `Subscription` | Yes | `Capability-gated` | Settings Account plan info |
| `Overnight` | Yes | `Newly wired` | Automations Overnight launcher/runs (`GlobalRuntimeCommand`) |
| `Productivity` | Yes | `CLI/Host-only` | CLI stats summary |
| `Initiatives` | Yes | `CLI/Host-only` | CLI initiatives viewer |
| `Premium` | Yes | `CLI/Host-only` | CLI premium status |
| `ProviderTestCoverage` | Yes | `CLI/Host-only` | Internal engineering diagnostic command |
| `RefreshModelList` | Yes | `Newly wired` | `models.refresh` + `/refresh-models` via `GlobalRuntimeCommand` (`D8`) |
| `Continue` | Session | `CLI/Host-only` | CLI session continuation shortcut |
| `ResumeAll` | Yes | `CLI/Host-only` | CLI multi-session resume |
| `Remote` | Session | `CLI/Host-only` | CLI remote tunnel |
| `ServerReload` | Yes | `Newly wired` | Settings Connections "Reload daemon config" via `GlobalRuntimeCommand` (`D9`) |
| `Review` | Session | `Used` | Composer `/review` |
| `Judge` | Session | `Used` | Composer `/judge` |
| `Subagent` | Session | `CLI/Host-only` | TUI subagent inspector |
| `Auth` | Yes | `CLI/Host-only` | CLI interactive auth (Desktop uses `auth.*` IPC + `NotifyAuthChanged`) |
| `Logout` | Yes | `CLI/Host-only` | CLI interactive logout (Desktop uses `auth.signOut`) |
| `Background` | Session | `Used` | Composer `/background` |
| `Mcp` | Yes | `Used` | Extensions MCP reload via `GlobalRuntimeCommand` + Composer `/mcp` (`0 phantom sessions`) |
| `Telegram` | Yes | `Used` | Telegram view state/start/pair/approvals/uninstall/ping via `GlobalRuntimeCommand` (`0 phantom sessions`) |
| `Features` | Yes | `Used` | Composer `/features` + Settings features |
| `Doctor` | Yes | `Used` | Composer `/doctor` + Settings diagnostics |
| `SessionSearch` | Yes | `Used` | Composer `/search` + Sidebar filter |
| `Schedules` | Yes | `Newly wired` | Automations Schedules list/create/toggle/cancel via `GlobalRuntimeCommand` |
| `Ambient` | Yes | `Capability-gated` | Settings/Automations ambient background mode when supported |
| `Phone` | Yes | `Capability-gated` | Settings Phone via `GlobalRuntimeCommand`, with `phone_v1` (`0 phantom sessions`) |

### D.4 All 35 Curated Slash Commands (`crates/rayucode-harness-api-server/src/capabilities.rs`, `curated_commands`)
`compact` · `effort` · `model` · `clear` · `fork` · `rewind` · `rename` · `save` · `mode` · **`orchestrator`** · `review` · `judge` · `context` · `cache` · `info` · `skills` · `memory` · `mcp` · `agents` · **`swarm`** · **`subagent`** · **`subagent-model`** · `autoreview` · `autojudge` · `background` · `doctor` · `features` · `refresh-models` · `fast` · `transport` · **`overnight`** · `schedules` · **`ambient`** · **`telegram`** · `search`

*(The seven bolded commands were missing from the previous version, which listed 28. Source of truth is `curated_commands` in `capabilities.rs`; the previous heading cited a line range (`:30-301`) that no longer contains the function.)*

The composer sources these from `capabilitiesQuery.data?.commands` (`composer.tsx:566`), not from a `capabilities.slash_commands` field — no such field exists in `CapabilitiesPayload` (`ipc-client.ts:138-142`). Dispatch is via dedicated IPC (`compact`, `model`, `effort`, `mode`, `fork`, `rename`), `runtimeCommand`/`globalRuntimeCommand`, or legacy control (`clear`, `rewind`, `save`), with verification in `composer-slash-skills.test.tsx` + `contract-coverage.test.ts`. **Whether each of the seven added commands is actually reachable from the composer was not verified in this pass.**
