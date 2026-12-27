# RayuCode for VS Code — System Architecture (`ARCHITECTURE.md`)

> **Authority & Boundaries:** Grounded in `vscode/VSCODE_DESIGN.md`, `vscode/shared/vscodeProtocol.ts`, and `vscode/extension.manifest.json`. `Choeng-Rayu/rayucode-app` houses both RayuCode Desktop (`src/`, `electron/`) and RayuCode for VS Code (`vscode/`), sharing the **77-crate** Rust engine (`Choeng-Rayu/rayucode-v2`: `rayu serve` + `rayu api-bridge`, **Harness API v1.21**), synced `.engine/` packages (`@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, `@rayu-dev/rayucode-ui`), and workspace package `@rayu-dev/rayucode-message-ui`.

---

## 1. End-to-End Runtime Topology

```mermaid
flowchart TB
  subgraph RustCore["77-Crate Rust Engine (Choeng-Rayu/rayucode-v2)"]
    Daemon["rayu serve Shared Daemon (rayu.sock)"]
    Bridge["rayu --no-update api-bridge (rayu-api.sock · Harness API v1.21 NDJSON)"]
    Daemon <--> Bridge
  end

  subgraph Host["VS Code Extension Host (Node 22 CJS · esbuild -> dist/extension/extension.js)"]
    BridgeMgr["BridgeManagerCore (Binary discovery, SHA-256 auto-download, 1h auto-update, spawn lock)"]
    AuthMgr["RayuHostAuthManager + RayuAuthProvider (auth/vscode.json, deep-link + loopback OAuth)"]
    SessionHub["SessionHubCore (@rayu-dev/rayucode-sdk · Hello.product='vscode' · Multi-surface fanout)"]
    FeatureRouters["FeatureRouters (200 Zod-validated RPCs across 14 domains)"]
    Bridges["EditorBridge · GitChangesBridge · ReversePatch · CodeActionBridge · TerminalBridge · StatusBarBridge"]
    NotifMgr["PopMessagesManager (Announcements & unseen inbox state)"]
    PanelMgr["WorkspacePanelManager (rayucode.chat · rayucode.workspace · rayucode.chatTab · rayucode.swarm · strict nonce CSP)"]
    BridgeMgr --> SessionHub
    SessionHub <--> Bridge
    SessionHub --- AuthMgr
    SessionHub --- FeatureRouters
    FeatureRouters --- Bridges
    FeatureRouters --- NotifMgr
    PanelMgr --- SessionHub
  end

  subgraph Webview["React 19 + Tailwind v4 + Radix UI + Vite 6 Webview (media/webview.js)"]
    Sidebar["Docked Sidebar (rayucode.chat · <560px)"]
    EditorTab["Mission Control Panel (rayucode.workspace · >=960px)"]
    SwarmTab["Virtual Swarm Tab (rayucode.swarm · 2D Floor)"]
    Features["10 Feature-Sliced Modules + @rayu-dev/rayucode-message-ui + Self-Hosted Fonts"]
    Sidebar --- Features
    EditorTab --- Features
    SwarmTab --- Features
  end

  PanelMgr <-->|"Zod-Validated postMessage RPC & Harness Frames (vscodeProtocol.ts)"| Sidebar
  PanelMgr <-->|"Zod-Validated postMessage RPC & Harness Frames (vscodeProtocol.ts)"| EditorTab
  PanelMgr <-->|"Zod-Validated postMessage RPC & Harness Frames (vscodeProtocol.ts)"| SwarmTab
```

---

## 2. Three-Tier Layer Responsibilities

### 2.1 Tier 1 — Shared Rust Engine (`rayu serve` + `rayu --no-update api-bridge`)
- Owns agent execution, tool execution, provider auth/catalogs, secrets, MCP pooling, Swarm coordination, Overnight/Schedules/Ambient workflows, and Telegram/Gateway bridges.
- Exposed over `sharedApiSocketPath()` (`base_runtime_dir()/rayu-api.sock` on Unix or named pipe on Windows) speaking **Harness API v1.21** (`crates/rayucode-harness-api` + `crates/rayucode-harness-api-server`).
- `shared_daemon_v1` + `product_isolation` let VS Code, CLI, and Desktop share one daemon/bridge while keeping VS Code OAuth (`~/.rayu/auth/vscode.json`) isolated (`Hello.product = "vscode"`). Older `< v1.21` bridges fall back cleanly to an isolated `RAYU_PRODUCT=vscode` socket.

### 2.2 Tier 2 — VS Code Extension Host (`vscode/host/`)
Bundled as CommonJS for Node 22 via `esbuild` (`vscode/build.mjs`), keeping Host APIs cleanly separated from browser code:

- **`vscode/host/harnessExtension.ts`:** Activation entrypoint (`onAuthenticationRequest:rayu`, `onStartupFinished`) registering all **38** contributed commands, `RayuCodeActionProvider`, `RayuAuthProvider`, `rayucode.chat`, `vscode://rayucode.rayucode/auth` URI handler, notifications, and lifecycle disposables.
- **`vscode/host/runtime/bridgeManager.ts` & `bridgeManagerCore.ts` + `binaryInstaller.ts` + `bridgeSocketGuard.ts`:** Resolves `rayu` binary (`rayucode.binaryPath` -> `RAYU_BINARY` -> `preferManaged` store -> trusted `rayucode-v2` `./target/{selfdev,release,debug}/rayu` -> `~/.local/bin`, `~/.rayu/builds/{current,stable}` / Windows equivalents -> `PATH` -> bundled -> cargo/homebrew/usr-local), auto-downloads missing releases verified against `SHA256SUMS`, checks GitHub Releases every **1 hour** (`BACKGROUND_UPDATE_CHECK_INTERVAL_MS`), and spawns shared `rayu --no-update api-bridge` (reusing `electron/shared/engine-binary-installer.ts` & `electron/shared/shared-bridge-spawn.ts`).
- **`vscode/host/runtime/sessionHub.ts` & `sessionHubCore.ts`:** Manages `@rayu-dev/rayucode-sdk` connections (`product: "vscode"`, `clientName: "rayucode-vscode/<ver>"`), session socket pooling, and live `ApiEvent`/peer fanout across all open surfaces (`rayucode.chat`, `rayucode.workspace`, `rayucode.chatTab`, `rayucode.swarm`). Each surface shows a chat of its own: calls from a page run for the chat of that page (`RpcCaller`), and what exists once (status bar, editor commands) follows the surface that was used last. `runningTurns.ts` keeps the running turn of each chat for pages that open in the middle of it. A permission that an agent asks for is shown in its own chat and in its main chat (`shared/agentRequests.ts`), wherever the engine asks.
- **`vscode/host/runtime/featureRouters.ts`:** Validates and routes all **200** `RpcContractSchemas` methods (`vscodeProtocol.ts`) across 14 domains (`daemon`, `workspace`, `sessions`, `background`, `swarm`, `automations`, `plugins`, `changes`, `remote`, `settings`, `inspector`, `capabilities`, `config`, `notifications`).
- **`vscode/host/auth/rayuHostAuthManager.ts`, `rayuAuthProvider.ts`, `authProviderCore.ts`:** Manages isolated VS Code sign-in (`~/.rayu/auth/vscode.json`), `RAYU_API_KEY` (`rayu.env`), deep-link (`vscode://.../auth` -> `/vscode/token`) and loopback (`/cli-login?...&client=vscode` -> `/vscode/token` or `/cli/token`) OAuth with `"x-rayu-client": "vscode"`, and placeholder VS Code `AuthenticationProvider` tokens.
- **`vscode/host/bridges/`:**
  - `editorBridge.ts`: Editor selection listener (for Composer selection pill), `openFile`, `openDiff` (`vscode.diff`), `insertCode`, `openTerminal`, `openWorktreeWindow`, `openMarkdownPreview`, `openSimpleBrowser`, `openExternal`.
  - `gitChangesBridge.ts` & `reversePatch.ts`: Workspace Git status/diff/staging/commit/PR helpers plus safe conflict-checked reverse-patch agent undo.
  - `codeActionBridge.ts`, `terminalBridge.ts`, `statusBarBridge.ts`, `composerDrop.ts`: Diagnostic Quick Fixes, Terminal selection/error capture, Status Bar indicators, and drop utilities.
- **`vscode/host/notifications/popMessagesManager.ts`:** Polls and persists unseen release/system announcement modal & inbox state.
- **`vscode/host/panel/workspacePanelManager.ts`:** Manages `rayucode.chat` (`WebviewViewProvider`), `rayucode.workspace` (`WebviewPanel`), and `rayucode.swarm` (`WebviewPanel` virtual floor), applies strict nonce CSP, and synchronizes appearance/state.
- **`vscode/host/panel/chatTabs.ts`:** One `WebviewPanel` per chat or agent (`rayucode.chatTab`): title, "needs you" and "finished" icons, new windows (`workbench.action.moveEditorToNewWindow`), and the way back after a reload.

### 2.3 Tier 3 — Multi-Surface Webview (`vscode/webview/src/`)
Bundled by **Vite 6** with **React 19 + TypeScript + Tailwind CSS v4 + Radix UI + Zustand + TanStack Query v5**:

- **Single Bundle, Four Surfaces:** `rayucode.chat` (Sidebar), `rayucode.workspace` (Mission Control), `rayucode.chatTab` (one tab per chat or agent), and `rayucode.swarm` (Virtual Swarm Tab) mount `main.tsx` and adapt via `@container/app` breakpoints (`< 560px`, `560–959px`, `>= 960px`).
- **Streaming & Performance:** `stream-batcher.ts` (`16ms` coalescing) updates Zustand + `@rayu-dev/rayucode-ui` state, lazy chunks load heavy renderers (`shiki`, `katex`), `<SectionErrorBoundary>` isolates routes, and `@rayu-dev/rayucode-message-ui` renders shared chat traces, diffs, and 2D Virtual Swarm canvas parity with Desktop.

---

## 3. Repository & Directory Layout

```text
vscode/
├── VSCODE_DESIGN.md                # Visual & interaction contract
├── package.json                    # Scripts, Vite/Vitest/esbuild/vsce config (@rayu-dev/rayucode-vscode)
├── extension.manifest.json         # VS Code Marketplace manifest (38 commands, 11 settings, 9 menus, 5 keybindings)
├── vite.config.ts                  # Webview Vite 6 build -> dist/extension/media/
├── vitest.config.ts                # Webview + shared unit test runner
├── build.mjs                       # Stages dist/extension/ (esbuild host CJS + Vite + icons + manifest + docs)
├── package.mjs                     # Packages dist/rayucode-<version>.vsix via @vscode/vsce
├── assets/
│   ├── rayu-fox-icon.svg           # Monochrome Secondary Sidebar container icon
│   ├── rayu-fox.png                # Marketplace & Hero icon
│   └── fonts/                      # Self-hosted Inter & JetBrains Mono .woff2 fonts
├── scripts/
│   ├── generate-icon-assets.mjs    # Generates media/rayucode-icons.woff command glyph font and the tab icons of a chat
│   ├── lint-design.mjs             # Enforces zero-hex, zero-emoji, zero-node-import & barrel boundaries
│   └── run-host-tests.mjs          # Bundles & executes 14 host tests (or --live-rust)
├── shared/
│   ├── agentRequests.ts            # Which chats show a permission that an agent asks for
│   └── vscodeProtocol.ts           # Zod-validated Host <-> Webview RPC & harness frame schemas (200 methods)
├── docs/
│   ├── ARCHITECTURE.md             # This document
│   ├── PROTOCOL_CONTRACTS.md       # Historical protocol design notes
│   ├── SWARM_WORKSTREAMS.md        # Historical build plan
│   ├── QA_AUDIT_VSCODE_2026-12-10.md
│   ├── VSCODE_RUST_ENGINE_AUDIT.md
│   ├── VSCODE_RPC_TEST_MATRIX.md
│   └── pages/00..09-*.md           # Page design & wiring specifications
├── host/
│   ├── harnessExtension.ts         # Extension activation & 38 command handlers
│   ├── harnessSession.ts           # Session helper class
│   ├── auth/                       # RayuHostAuthManager, RayuAuthProvider, authProviderCore
│   ├── bridges/                    # EditorBridge, GitChangesBridge, ReversePatch, CodeActionBridge, TerminalBridge, StatusBarBridge, ComposerDrop
│   ├── notifications/              # PopMessagesManager
│   ├── panel/                      # WorkspacePanelManager (rayucode.chat, rayucode.workspace, rayucode.swarm), ChatTabs (rayucode.chatTab)
│   └── runtime/                    # BridgeManager*, BinaryInstaller, BridgeSocketGuard, SessionHub*, FeatureRouters
├── webview/src/
│   ├── main.tsx                    # Bootstrap, VS Code polarity observer, mount
│   ├── App.tsx                     # Route normalization & surface hosting
│   ├── styles/globals.css          # Tailwind v4 theme, accent, syntax & diff tokens
│   ├── lib/                        # rpc-client, operation-result, harness-adapter, app-store, query-client, stream-batcher, etc.
│   ├── components/ui/              # 26 UI components (Radix/shadcn primitives, brand-logos (33 specs), rayu-symbols, tech-file-badge, etc.)
│   └── features/ (10 modules)
│       ├── agents/                 # Agents & Personas Studio (embedded in Settings -> Agents)
│       ├── automations/            # Overnight, Schedules, Ambient & Quality (embedded in Settings -> Automations)
│       ├── chat/                   # HomePage, ChatWorkspaceView, liveTraceStore
│       ├── composer/               # SessionComposer, selection pill, @/# mentions, /claude-* commands, voice/model popovers
│       ├── plugins/                # PluginsView (3 tabs: MCP Connectors, Skills, Memory Graph)
│       ├── processes/              # BackgroundDockBar, BackgroundProcessDrawer, ProcessOutputTail
│       ├── remote/                 # Telegram QR/BotFather + Mobile/SSH Gateway (embedded in Settings -> Remote)
│       ├── settings/               # SettingsView (12 sections, 9 hooks, Runtime Doctor, Shortcuts)
│       ├── shell/                  # AppShell, LeftSidebar, SidebarProjectsPane, TopBar, CompactTopBar, AuthWelcomeScreen, Modals
│       └── swarm/                  # SwarmView, Virtual Floor tab adapter, useSwarm
└── test/                           # 12 test suites (host integration, live-rust contract, swarm parity, placement)
```

---

## 4. Feature-Sliced Encapsulation & Security

1. **Public Barrel Rule:** Features under `vscode/webview/src/features/<name>/` expose `index.ts` and import peer features only via `@/features/<name>` (checked by `lint-design.mjs`).
2. **Strict Nonce CSP (`workspacePanelManager.ts`):** `default-src 'none'`, `script-src 'nonce-${nonce}'`, `font-src ${webview.cspSource}`, `connect-src 'none'` — all daemon and GitHub/API calls go through Extension Host RPC.
3. **Zero Secrets in VS Code Storage:** Rayu OAuth credentials reside in `~/.rayu/auth/vscode.json` (`0600`) when product-isolated, `RAYU_API_KEY` in `rayu.env`, and VS Code's `AuthenticationProvider` receives placeholder token `"rayucode-account"`.

---

## 5. Shipped Subsystem & Route Matrix

| Domain | Engine / Native Target | Webview Surface / Location | Notes |
| :--- | :--- | :--- | :--- |
| Sessions, Forks & Review | `HarnessClient` + `GitChangesBridge` + `ReversePatch` | `features/shell`, `features/chat` | Agent Keep/Undo/Redo live inline in Chat; `openChanges`/`scmOpenChanges` invoke `workbench.view.scm` |
| Composer, Commands & Voice | `SendMessage`, `SoftInterrupt`, `SetModel`, `RuntimeCommand` | `features/composer`, `features/chat` | `/claude-code` & `/claude-desktop` built in; `settings.voice.update` host-implemented (UI gated) |
| Background Processes | `BackgroundTool` (`Alt+B`), `BackgroundProgress`, `RuntimeCommand::Background` | `features/processes`, `StatusBarBridge` | Active/stalled dock pill + drawer |
| Swarm Mission Control | `RuntimeCommand::Swarm` (`swarm_mutations_v1`), `PeekSession`, `TodoState`, `openWorktreeWindow` | `rayucode.swarm` tab + `features/swarm` (`Settings -> Swarm`) | Uses `@rayu-dev/rayucode-message-ui/swarm` 2D Virtual Agent Floor |
| Automations | `RuntimeCommand::{Overnight, Schedules, Ambient, Autoreview, Autojudge, Review, Judge, Productivity}` | `features/automations` (`Settings -> Automations`) | `overnight.pause`/`runNow` unsupported; `schedules.toggle`/`runNow` gated on `schedules_cron_v1` |
| Plugins, MCP, Skills & Memory | `RuntimeCommand::{Mcp, Skills, Memory}` | `features/plugins` (3 tabs) | `WorkspaceToolsTab` omitted (`plugins.workspace.status` `available: false`); MCP OAuth login/logout unsupported |
| Remote Access | `RuntimeCommand::{Telegram, Remote}` | `features/remote` (`Settings -> Remote`) | Telegram QR/BotFather + Gateway supported; `remote.cloud.*` actions unsupported |
| Account, Settings & Doctor | `RayuHostAuthManager`, `BridgeManager`, `RuntimeCommand::{Agents, Doctor, Features, Hooks, Telemetry, Transport}` | `features/settings`, `features/agents` | 11 Settings sections, 9 lifecycle hooks, `settings.analytics.get` & `settings.feedback.submit` unavailable |
