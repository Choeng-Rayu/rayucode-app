# Changelog

## 3.0.19

### Fixed

- **Claude Setup Commands & Secret Protection:** Prevented active VS Code editor selections from being appended to `/claude-code` or `/claude-desktop` invocations, and redacted pasted `rayu_sk_live_...` / `RAYU_API_KEY=...` credentials from live chat bubbles while still delivering the key to the local setup engine turn.

## 3.0.18

### Added

- **Built-in `/claude-code` & `/claude-desktop` Setup Commands:** Added separated AI-guided slash commands in the composer (available both on Home and inside active sessions, with Tab completion for optional args like `restore` or `<model>`) to configure Claude Code CLI or Claude Desktop with Rayu's live gateway models and API key preference flow.
- **Semantic Diff & Tool Colors in Message UI:** Added high-contrast semantic colors across all AI tool usages and code diffs in chat, including green/red row highlights, left accent rails, syntax-preserving intra-line word-diff highlights, multi-file diff headers, collapsible inline edit previews in `WorkTrace`, colored Markdown `diff`/`patch` blocks, and structured semantic coloring for diffstat, `git status`, `grep`, JSON, code, and terminal/test logs.
- **Light VS Code Theme Token Parity:** Added dedicated light-polarity chromatic and diff tokens when "Match VS Code Theme" runs on a light VS Code theme, plus Windows Forced Colors structural diff borders.

### Fixed

- **Edit Trace Accuracy & Scroll Polish:** Kept edit/write/patch steps distinct from read-group coalescing, labeled live edit phases as `Edited files`, avoided fabricating diffs for failed historical edit tool calls, normalized `functions.*` tool names, extracted `batch` edit diffs, and prevented horizontal scroll clipping on wide diff rows.
- **Shared Daemon Reconnects & Portable Upgrades:** Included runtime recovery and portable binary upgrade verification fixes on top of `3.0.17`.

## 3.0.17

### Fixed

- **Windows Smart App Control & bridge spawn diagnostics:** Expanded shared Application Control / WDAC policy detection (`Smart App Control`, `Application Control / WDAC policy`, `0x800711c7`, `4551`) and preserved the underlying spawn `cause` on `SharedBridgeSpawnError` so `rayu api-bridge` startup failures surface accurate recovery guidance.

### Changed

- **Deployment release:** Repackaged the VS Code extension at `3.0.17` with shared engine v1.21 compatibility and verified bundle assets.

## 3.0.16

### Changed

- **Shared engine v1.21:** The extension now attaches to the same shared `rayu serve` daemon and `rayu api-bridge` as the CLI and RayuCode Desktop, with per-product sign-in and live multi-UI session mirroring across every open client.
- **Verified engine auto-install:** Engine downloads land in the shared versioned binary store, are SHA-256 verified before use, and are gated by an engine-compatibility check so an incompatible `rayu` is reported instead of silently failing.

### Added

- **Skill installer:** Browse and install skill packs (including Obsidian Connectors) from inside the extension.
- **Peer live traces:** Turns running in another RayuCode client stream their progress and user messages into the current session view.

## 3.0.15

### Changed

- **Engine Sync & Maintenance Release:** Synced against the latest `Choeng-Rayu/rayucode-v2` shared engine packages and repackaged for VS Code Marketplace release (`3.0.15`), ready to auto-provision the latest Windows-hardened `rayu` engine releases.

## 3.0.14

### Added

- **Collapsible Live File-Change Cards:** Inline diff and turn file-summary cards collapse by default while a turn is streaming and auto-expand once the turn finishes, keeping active chat focused.
- **Notebook File Recognition:** Recognized Jupyter Notebook (`.ipynb`) files with dedicated notebook badges across citations, Markdown links, and work traces.

### Changed

- **Faster Delta & Resumable Engine Updates:** The shared engine binary installer now prefers zstd binary delta patches (`--patch-from`) and `.tar.zst` archives when supported by the host Node runtime, discovers SHA-256-verified base binaries across both managed storage and `~/.rayu/builds/versions/`, falls back automatically to full `.tar.zst`/`.tar.gz` archives on error, and resumes interrupted downloads via disk-backed HTTP `Range` `.part` files.

### Fixed

- **Swarm Security & Mutations:** Confined `swarm.spawn` working directories to the active workspace or `~/.rayu/worktrees` (walking ancestor symlinks), propagated `EditorBridge.openWorktreeWindow` refusals cleanly, and wired `swarm.setLabel`, `swarm.salvage`, and `swarm.planDecide` to Rust `/swarm` commands behind `swarm_mutations_v1` with `--swarm` scoping and multi-swarm launchpad resolution.
- **Swarm Snapshot & UI Accuracy:** Merged partial `swarm_status` push frames without wiping board/plan/worktree ledgers, mapped `streaming`/`thinking`/`ready` worker states accurately, prevented foreign-swarm plan fallbacks, unwrapped TLDR markers, preserved Windows drive paths and case-insensitive duplicate checks, added explicit **Stop** alongside **Wake** for idle workers, and surfaced partial launchpad failure recovery (**View running swarm**).
- **Telegram Remote Routing & Bridge Status:** Populated Driving Session pickers from cross-product `telegram sessions` with `[CLI]`, `[Desktop]`, and `[VS Code]` badges, hydrated pending QR metadata across reloads, gated Connected/Ping/Drive controls on active bridge status, added **Clear local link**, and included `/disconnect` in the command catalog.
- **Chronological Turn Ordering:** Preserved Rust engine chronological turn ordering across reconnects and live streams, anchoring unmatched turns without tail-inversion and stripping engine swarm reminders alongside active editor selections.

## 3.0.13

### Added

- **Notifications and Announcements:** A bell inbox in the TopBar, a centered queued announcement modal rendered from Markdown, and native VS Code toast fallbacks for system admin messages. Hidden retained webviews no longer mark announcements as seen, and refreshes fire after sign-in.

### Changed

- **Shared Binary Installer:** The SHA-256 verified managed `rayu` installer now lives in one implementation shared with RayuCode Desktop, so engine download, verification, and update behaviour can no longer drift between the two products.

### Fixed

- **Stale Engine Handling:** The extension now defaults to the latest published engine release instead of a hard-pinned tag, so a stale bundled engine no longer blocks launch after an upstream release.

## 3.0.12

### Added

- **Tool Execution Durations:** Tool cards now show how long each tool call took, with batched tool output split into clearly separated sections shared with RayuCode Desktop.
- **Session Slash Requests & Effort Levels:** Slash commands issued inside a session are routed through a typed request path, and the composer reasoning-effort picker exposes the expanded engine effort levels.
- **Plan Approval Previews:** Clarifying questions and `exit_plan_mode` approvals render the selected option's preview as scrollable Markdown.

### Changed

- **Faster Host IPC and Streaming UI:** A 16 ms delta coalescer and per-session operation locks replace global session serialization, so background sessions no longer block active chat. Completed turns render with content visibility windowing, Markdown blocks are memoized, and the webview bundle is split into lazy chunks (webview.js drops roughly 40%).
- **Swarm Telemetry:** Swarm refresh digests now include rolling output tails and telemetry metrics, with leading-plus-trailing throttling so spawn and completion events are never dropped.

### Fixed

- **Explicit Offline Errors:** Commands issued while the engine is disconnected now fail with a clear error instead of reporting silent success.
- **Stale Running State:** Settled turns no longer resurrect as stuck `running` on re-attach; session status is reconciled from engine idle snapshots and live events.
- **Managed Binary Containment:** Tightened path containment checks for the auto-downloaded `rayu` binary.
- **Live Engine Wiring:** Removed fabricated controls across Shell, Composer, Swarm, Automations, Plugins, Remote, and Settings, and wired the real engine capabilities behind them, including MCP OAuth login/logout, Wake All, exact turn-level fork, self-dev build/reload, and all nine lifecycle hooks.

## 3.0.11

### Fixed

- **Hosted Model Names:** Composer, Settings, and agent pickers now show the compact hosted model names from the engine presentation layer while keeping the original routing ID for requests. The formatter is shared with RayuCode Desktop and accepts both current-engine typed presentation and legacy catalog detail from the pinned engine, so model selection works on every supported engine build.

## 3.0.10

### Added

- **Shared Swarm & Subagent UI:** Unified VS Code's Swarm mission control and subagent display onto the shared `@rayu-dev/rayucode-message-ui/swarm` component library (`SharedSwarmView`) for 1:1 parity with RayuCode Desktop, removing duplicated VS Code Swarm components.
- **Orchestrator Mode Controls & Shortcuts:** Added an **Orchestrator mode** toggle in the Composer `+` menu, `/orchestrator [task]` slash shortcut (works both pre-session and in active sessions), and Orchestrator-specific composer guidance.

### Fixed

- **Orchestrator Mode Persistence & Socket Re-Sync:** Clear cached `appliedPermissionBySession` and `appliedTierBySession` on socket eviction/close in `SessionHubCore` so re-attached sessions always re-apply Orchestrator mode before submitting prompts.
- **Slash Mode Command Validation & Rollback:** Hardened `/mode`, `/orchestrator`, and `/plan` slash commands to validate mode arguments, handle mid-turn deferred updates, and revert UI state on daemon rejection.

## 3.0.9

### Fixed

- **External Agent Session Discovery & Re-Sync Loading:** Query external agent sessions with source-scoped requests, surface discovery errors cleanly, auto-import synthetic external IDs on attach and history load, and evict stale idle pooled sockets on re-sync so updated history reloads from disk immediately.
- **Persistent Bridge Socket & Lock Recovery:** Preserve live persistent bridge sockets across reloads, verify PIDs before reclaiming orphaned dead-socket lock holders (`BridgeSocketGuard`), coalesce concurrent startup failures without double-launching, and guard single-instance shutdown cleanup.
- **Engine Compatibility:** Kept pooled session eviction compatible across both `v3.0.38` and newer shared engine builds (`evictPooledSession`).

## 3.0.8

### Added

- **Shared Message UI & Rolling 3-Line Thinking Preview:** Unified VS Code message rendering onto the shared `@rayu-dev/rayucode-message-ui` package for 1:1 visual parity with RayuCode Desktop. Thinking blocks now collapse by default with a live rolling 3-line streaming preview and expand on click to inspect the full trace.
- **Voice Dictation & Shell/UI Polish:** Added improved voice dictation controls (`VoiceMicButton`) in the Composer, refreshed brand logos, Background Dock Bar, Plugins, Settings/Appearance, Auth Welcome, TopBar, and AppShell polish, and pinned the shared engine packages to `v3.0.38`.
- **Swarm Git Worktree Isolation:** Wired real `git worktree add` isolation (`~/.rayu/worktrees`) when launching Swarm workers with worktree mode enabled, defaulting worker models to `inherit` and threading `coordinator_working_dir` and `swarm_id` across preset launches.

### Fixed

- **Long-Running Session Stability:** Raised bridge RPC timeouts to `45s`, preserved active per-session streaming sockets across control-channel disconnect/reconnect cycles, removed redundant full `getHistory()` fetches before every `send_message`, and hardened NDJSON streaming UTF-8 decoding.
- **Tasks (`todos`) Live Sync & Cancellation Display:** Closed the `todo_state` push vs. in-flight `get_todo_state` microtask race, allowed live empty hydration to clear stale tasks on session switch, and fixed all-cancelled task checklists so they collapse cleanly with a dismiss button and lane pills.
- **Model Governance & Picker Polish:** Recognized `identity_verification_required` policy status across the model picker and modals, and removed the deprecated `Recorded` status badge.

## 3.0.7

### Added

- **Folder `@` Mentions & File/Folder Drag-and-Drop:** Tag both files and folders directly in the composer using `@` (supporting quoted `@"..."` paths, fuzzy and shallow-first ranking, `.github`/`.agents`/`.vscode` dot-config folders, and direct `@dist`/`@dist/` drill-down). Drag and drop OS folders, files, and images directly into the composer (or hold `Shift` while dragging from VS Code Explorer), and format Explorer context-menu folder mentions cleanly.
- **In-App Governance Policy Modals & Recorded Indicators:** Added in-app policy acceptance modals, no-permission dialogs, and `Recorded` indicators for restricted models.

### Fixed

- **Workspace Folder Fallback & Drop Handling:** Fixed `workspace.findFiles` losing folders when an active session had an unmapped working directory, prevented 0-byte directory handles from failing drop uploads, normalized trailing-slash `file://` drop URIs, and unified file scoring via shared composer helpers.
- **Rayu API Key Switching & Bridge Hardening:** Cleared stale OAuth sessions and pending browser sign-in flows when switching to a Rayu API key, and aligned global runtime commands, `swarm_message`, Telegram UX, and webview/editor security guards with the Rust engine.

## 3.0.6

### Added

- **Model Access Policies & Web Request/Policy Flow:** Locked restricted and policy-gated Rayu models now display in a dedicated *Approval or policy required* group inside the Composer model picker with status badges (`Request access`, `Pending`, `Accept policy`) and prompt-recording notices. Selecting a locked model blocks switching and opens a card linking directly to the web request & policy acceptance form on `rayucode.com` (honoring configured `webBase`), plus a `Refresh status` action to reload entitlements after admin approval or web policy acceptance.

### Fixed

- **Auth & Product Isolation Hardening:** Includes VS Code isolated sign-in/daemon ownership when supported by the Rust engine, cross-product token refresh race guards, safe HTTP(S) URL scheme validation for external model policy links, and awaited catalog refresh state handling on locked model cards.

## 3.0.5

### Changed

- **Unified Client Repository (`Choeng-Rayu/rayucode-app`):** Moved RayuCode for VS Code alongside RayuCode Desktop to share `@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, and `@rayu-dev/rayucode-ui` cleanly with zero duplicate extension code.

### Fixed

- **Engine Auto-Download & Auto-Update Hardening:** Hardened SHA-256 verified Rust engine download/update flows on startup and extension upgrades, ensured clean idle restart when new `Choeng-Rayu/rayucode-v2` releases are detected, and removed unused legacy extension files.

## 3.0.4

### Added

- **Unified Background Processes & Live Agent Swarm Progress UI:** Surfaced active background swarm agents alongside shell background tasks across the Background Dock Bar, Background Process Drawer (with a new `SwarmAgentProgressPane` showing live status, elapsed time, context usage, progress bar, real output tail/completion reports, todos, clickable touched files, stop/resume, and inline DM steering), Compact/Wide shell chrome, and VS Code Status Bar — with zero visual noise when idle.
- **Live Host Swarm Snapshots & Global Scope Toggle:** Added real-time `rayucode.swarm.snapshot` host pushes with calm active-only polling triggered on swarm tool activity, plus a `Current session` / `All sessions` scope switch in the Background Process Drawer.
- **Capability-Gated Rust Engine Parity:** Unlocked live Swarm mutations (`swarm_mutations_v1`: spawn headless workers, stop/resume, pause all, DM, inline Broadcast), Cron Schedule controls (`schedules_cron_v1`: toggle, Run Now, `working_dir`, natural intervals, and `lastStatus` badges), Overnight run orchestration (`overnight_v1`), Skill enable/disable switches with token counts, real clickable Memory instruction files (`AGENTS.md` / `RAYU.md`), MCP `live_tools` & `last_error` surfacing, granular `contextSnapshot` breakdowns, and Telegram `bridgeWarning` alerts.

### Fixed

- **Rust Protocol Wire Mismatches:** Fixed Rust 2-tuple `todo_progress` parsing, full `SwarmEventType` tagged board message formatting, `permission_mode` snake_case schedule creation, `memory list` graph/instruction loading, and `background_progress` batching dropping newly started tasks before reconciliation.
- **Truthful Telemetry Across Swarm, Automations & Plugins:** Removed fabricated fallback proposals, synthetic token budgets, placeholder metrics/timings, fake owned files/todos/logs, and duplicate worktree opens; fixed Swarm query invalidation keys and wired real discovered models from `settings.models.get`.
- **Session Credits & Primary Control Events:** Preserved credits/internal history and global primary-control event handling across session reconciliation.

## 3.0.3

### Added

- **Container-Responsive Layout Across All VS Code Pane Widths (`240px`–`1440px`):** Rebuilt Chat, Shell, TopBar, Composer, Settings, Agents & Personas, Swarm Mission Control, Plugins/MCP/Skills/Memory, Automations, Remote Access, and Background Processes around local CSS container queries (`@container`), viewport-bounded popovers/drawers, and progressive compact controls so every view fits cleanly from narrow Sidebars to full Editor Panels with zero horizontal overflow.
- **Unified File-Review Conflict Handling & Force Restore:** Shared mutation pipeline between inline diff cards and turn file summaries with per-file conflict detection, explicit confirmation for Force Restore, and automatic snapshot refresh after partial or uncertain results.

### Changed

- **AI Response Typography Parity:** Matched AI text responses (`agent-answer`, intermediate `work-note` prose, and Markdown paragraphs/lists/blockquotes/tables) to the user message font size (`14px`, `1.6` line height) while keeping thinking/reasoning and tool usage rows at their distinct compact sizes.
- **Settings Navigation Density:** Collapsed the Settings side rail below `760px` container width to prevent double-sidebar crowding alongside the workspace rail, with automatic active-tab scroll alignment in the compact strip.

### Fixed

- **File & Config Safety:** Required a Rust `file_changes` snapshot for agent Keep/Undo/Redo (removing the unsafe Git `HEAD` fallback that could revert manual or untracked edits), merged MCP config edits atomically while preserving unrelated fields and secrets, rejected malformed MCP JSON, and created skill files exclusively without overwriting existing files.
- **Strict Session Binding:** Bound queued messages, mid-turn drains, cancellations, permissions, citations, previews, and terminal actions to their originating session and workspace so switching focus never cross-routes actions.
- **Truthful UI Receipts & Live Model Catalog Sync:** Standardized mutation receipts (`requireOperation`) across Swarm, Automations, Settings, and Feedback to eliminate false-success updates, surfaced negotiated protocol version and capabilities truthfully, verified Changes commands route to native VS Code Source Control, and synchronized open Composer, Settings, and Agents model pickers with live catalog invalidation and explicit cache-bypassing refresh.

## 3.0.2

### Added

- **Zero-Setup Cross-Platform Engine Auto-Download & Auto-Update:** Single universal `.vsix` automatically downloads, SHA-256 verifies, and installs the matching `rayu` Rust binary (`linux` x64/arm64, `darwin` arm64/x64, `win32` x64/arm64) into versioned extension storage on VS Code startup (`onStartupFinished`), even before opening the RayuCode sidebar or editor panel.
- **Automatic Engine Release Updates:** Checks GitHub Releases on startup, immediately on VS Code Marketplace extension updates, and every 4 hours (`rayucode.autoUpdateEngine`), safely staging new versions alongside the running binary and restarting cleanly when idle.
- **Live Download & Install Progress UI:** Displays `"please wait"` status messages, MB progress, and percentage progress bars across VS Code Notifications, the Status Bar, `AuthWelcomeScreen`, `DaemonBanner`, and `RuntimeDoctorSection`, alongside a one-click **Install / Update Rayu Engine** command (`rayucode.updateEngine`).

### Fixed

- Enabled `rayu api-bridge` across Windows named pipes (`Cargo.toml`, `src/cli/*`), allowing fresh Windows installs to connect without Unix-only restrictions.
- Honored `RAYU_DEFERRED_AUTH_BOOTSTRAP=1` inside `Command::ApiBridge` so fresh unsigned-in computers can launch the bridge and complete onboarding in VS Code.
- Captured `api-bridge` startup stderr logs, added `windowsHide: true`, automatically upgraded legacy CLI binaries lacking `api-bridge`, and added a fatal-error cooldown to eliminate infinite `"Connecting to Rayu daemon..."` UI flicker.

## 3.0.1

### Changed

- Slim webview shell, inspector/changes panel cleanup, and Harness API v1.16 protocol sync.

## 3.0.0

### Added

- **Native Rust Engine Architecture (`rayu api-bridge`, Harness API v1.14):** Rebuilt the VS Code extension host and React 19 + Tailwind CSS v4 webview to connect directly to the `rayucode-v2` Rust daemon with auto-discovery and lockfile-guarded auto-start.
- **Dual Form-Factor Workbench Placement:** Dedicated Secondary Sidebar container (`rayucode.chat`), live RayuCode Fox button in the Editor Tab Bar, full Mission Control editor panel (`rayucode.workspace`), Explorer/Editor/Terminal/SCM context menus, and Diagnostic Quick Fixes.
- **Agents & Personas Studio (`rayucode.openAgents`):** Dedicated page to configure the default subagent model (`/subagent-model`), per-role model/persona routing (`swarm`, `review`, `judge`, `memory`, `ambient`) in Global or Session scope, and full `[[agents.profiles]]` CRUD with live `~/.rayu/config.toml` preview.
- **Real Telegram Remote Control:** Backed end-to-end by the Rust daemon with scannable ISO QR pairing for Rayu Hosted Bot, custom `@BotFather` token verification (direct chat link or 10-minute QR pairing), live session switcher, test ping, real-time pending tool approvals, and remote `/uninstall` guardrail.
- **Mid-Turn Queue & Steer:** Send messages while the assistant is streaming using live **Steer** (soft-interrupt without cancelling the turn) or **Queue** (auto-dispatch on turn completion).
- **Session-Scoped Background Processes, Swarm Mission Control, Automations, Plugins/MCP/Skills & Changes Review:** Full visual mission control synced with the local Rust engine and native VS Code diffs/terminals.

### Fixed

- Unified provider authentication and live model catalog discovery so authenticated providers immediately expose their models in the composer picker and settings.
- Scoped the Background Processes viewer strictly to the active chat session.
- Hardened external link and Simple Browser URI handling to strictly allow safe HTTP/HTTPS/mailto schemes.
- Replaced placeholder daemon version/latency/PID fallbacks in Runtime Doctor with truthful live status telemetry.

## 2.4.1

### Added

- A Settings tab (gear in the sidebar title bar, the Command Palette, or the Accounts
  menu) with General, Account, Integrations and About sections.
- Account details in the editor: profile, plan, credits, usage limits, this month's
  feature usage, and device management.
- A Rayu entry in VS Code's Accounts menu, and a credits status-bar item.
- Integrations: connect Telegram (shared bot by QR, or your own bot token), turn on
  Studio Remote or pair it with a QR code, and install Rayu's GitHub Actions workflows.
- Platform VSIX packages with a compiled engine and bundled ripgrep.
- A memory watchdog: an engine that reaches its limit is replaced, and the next message
  continues the same conversation.

### Changed

- The engine now starts in the permission mode you chose, so a
  `permissions.defaultMode` written for the terminal no longer overrides it.
- The Telegram connect panel moved from the chat into Settings → Integrations.
- Signing out of Rayucode clears the same caches as the CLI's `/logout` and keeps a
  configured API key.
- Icons are now VS Code codicons, and the panel's corner radii/focus/high-contrast
  styling follow the editor.
- Plan mode runs without asking, as Full Manage does, but never changes your code. It
  refuses file edits outside the plan file and commands that change files, git state
  or dependencies, and asks the model to write the change into the plan instead.
- A Telegram link made while a reply is running now attaches that conversation when the
  reply ends. Before, it waited until the engine next restarted.

### Fixed

- A crashed engine's replacement resumes the same conversation instead of starting over.
- Plan mode no longer lets edits through. Rayucode always starts its engine with
  bypass permissions available, and plan mode used to inherit them.

## 1.6.23

- Initial release of Rayucode Visual Studio Code extension.
- Native sidebar panel with streaming chat transcript and permission controls.
- Interactive file change review card for keeping/undoing modifications with editor diffs.
- Slash-command autocomplete and workspace file @-mention popover.
- Context window usage metrics in panel header.
- Model Context Protocol (MCP) server status reporting.
- Shared authentication with the Rayu CLI.
