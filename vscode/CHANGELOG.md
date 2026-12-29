# Changelog

## Unreleased

### Added

- **Swarm Board:** The Swarm view is new. It opens with the Graph, which shows the whole team and who waits for whom. Above it stands what needs you, with the answer right there: questions of agents, changes to the plan, and agents that are silent or have failed. Agents says what each one does right now. On the Board you read what the agents tell each other, and you write to all of them or, with @, to one. It looks the same in the side bar and in a tab of its own. An answer on the board also closes the question in the chat, and the other way round.
- **Chats and Agents in Tabs and Windows:** Open any chat or agent in an editor tab of its own, or in a window of its own, and look at it next to your main chat. Use the menu of a chat in the list, click it with Cmd or Ctrl, or run "RayuCode: New Chat in New Tab". Each tab keeps its own model and permission mode. Its icon shows when the chat needs you or has finished. The tabs come back after a reload.

- **Restart to Update:** When VS Code has installed a new version of RayuCode, the list of chats offers the restart. Your chats go on meanwhile.

### Changed

- **Arrow Up for Earlier Prompts:** Arrow up and down in the message box go through what you have sent before, as in a terminal. What you were writing comes back at the end.
- **A Faster First Answer:** RayuCode connects to the AI while you write, not after Enter.
- **Lighter While the AI Works:** Loading circles and pulsing dots no longer redraw the page 60 times a second.
- **Your Chat Stays in View:** The Swarm tab no longer opens by itself when agents start. Open it from the chat when you want to see them. If you liked it the old way, switch on "Open by itself when agents start" in the menu of the Swarm view.
- **Tidy Project List:** Projects with chats come first. Folders without a chat share one line at the end, and a click on one starts a chat there. Projects with the same name show their folder, and long names have more room.
- **One Button for the Engine:** "Reconnect", "Restart bridge", "Install / Update Engine" and "Retry" are one button now. It starts or installs the engine when it is off, and looks for a new version when it runs.

### Fixed

- **Panels You Can Read in Every Theme:** With Dark+, Light+ and some other themes, the list of background processes had no background, and the chat showed through it.
- **Your Message Stays in the Chat:** When you sent a message while the AI worked, the answer before it disappeared and your message became a small line, until the AI was done. Both now stay where they belong.
- **Clear Words When Rayu Waits or Cannot Connect:** The line below a chat said "Thinking..." also when Rayu could not even connect. It now says what Rayu waits for. No internet, a blocked network and a model that takes too long each have a message of their own, with what to do.
- **When Windows Blocks the Engine:** On a PC with Smart App Control, RayuCode only said "Engine offline" and "spawn UNKNOWN". It now says what is wrong and what to do, and starts by itself as soon as Windows allows it. An update that Windows blocks no longer takes the place of an engine that works.
- **Questions From Agents:** When agents asked for a permission and the main agent finished, their questions disappeared and the agents waited forever. The questions now stay until you answer them, and say which agent asks.
- **Agents That Did Not Start:** An agent that could not be started, or that was stopped, was shown as completed. The Swarm view now says what happened, and why an agent could not start. It also no longer reports a file conflict when an agent only read a file.
- **Lost Connection:** When the Rayu engine restarts while the AI works, the chat goes on by itself. This also holds for an update of the engine, which used to stop the AI in the middle of its work. The answer is completed, and nothing you have written gets lost or is sent twice. Only when the engine crashed after the AI had used tools, the chat asks you before it continues.
- **Requests That Wait:** While the engine is starting again, whatever you click waits for it instead of failing.
- **Errors You Can Read:** Errors are now one short sentence. The technical text is in the log.
- **Chats of Other Tools:** Chats of Codex, Claude Code and other tools can be archived and pinned.

## 3.0.32

### Added

- **Connect a Phone:** See and steer your chats from the RayuCode app on your phone. Open Settings → Phone, or run "RayuCode: Connect a Phone" from the Command Palette, and scan the QR code. A phone gets in only after you have said yes to the number that it shows. In the same place you choose what each phone may do, remove one, or turn all of them off.
- **Context Circle:** A circle next to the input shows how full the context of the chat is. Click it, or type `/context`, to see what fills it: messages, files, tools, skills and instructions.
- **Readable Summary:** After a compaction, the same panel shows the summary that the AI works from.
- **Auto-Compact per Model:** Choose for each model when long chats are compacted, in the panel or with `/autocompact 300k`. The automatic size stays below the point where a model gets more expensive.
- **Compact With Instructions:** `/compact keep the API schema` tells the AI what its summary must not lose.

These need Rayu engine 3.0.134 or newer, which the extension installs by itself. With an older engine, the circle shows estimates.

## 3.0.31

### Added

- **Subagent Thinking:** Choose a supported reasoning level for this chat or set a global default without changing the main agent. Requires a compatible Rayu engine.

## 3.0.30

### Fixed

- **`rayu` Command Next to the Extension:** Engine updates no longer break the `rayu` command on macOS and Linux, and installing or updating the CLI no longer breaks the engine of the extension.

## 3.0.29

### Added

- **Agents Under Their Chat:** A chat that started agents is one row in the chat list and shows how many it has. Open it to see each agent with its own name. A search finds agents too and says which chat started them.
- **Compaction Progress:** The line above the input shows that `/compact` is running, and then the tokens before and after, or the reason why it failed. Automatic compactions report their result the same way.

### Changed

- The Subagent picker defaults to **This chat**. You can choose a model before the first message, and changing the global default requires an explicit save.

### Fixed

- Chat-only changes no longer fall back to another chat or Global when the session ID is missing. Agents settings now show the global default separately from the current chat’s choice.
- If applying a draft’s subagent model fails, you can retry without losing the prompt or creating another session.
- **Agent Map After a Compaction:** The agent map shows the smaller context right after a compaction.

## 3.0.28

### Added

- **Main / Subagent Composer Model Selector:** Added a tabbed `Main | Subagent` model selector in the composer popover so users can inspect and switch both the main agent model and the subagent model directly from the composer.

### Fixed

- **Multi-Session Model Stability:** Awaited `setModel` before fetching `getRuntimeInfo` during VS Code session creation (with fallback to the applied model if `getRuntimeInfo` fails) so launching multiple sessions cannot clobber the chosen model with the engine's initial default, and isolated Desktop session-scoped `model_info` updates from the global `localModelId` fallback.

## 3.0.27

### Changed

- **Model Access Reconciliation:** Reconciled hosted model access against authoritative entitlements so newly allowed models unlock without reloading, hidden models appear, and stale cached locks or cloud snapshots can no longer override live engine state or independently disabled routes.
- **Silent Model Refresh on Picker Open:** Revalidated the model catalog quietly when opening the model picker (throttled and coalesced, preserving existing notices), and discarded in-flight refresh responses when the account signs out or switches mid-flight.

### Fixed

- **AI Message File Tags:** Resolved file tags in AI messages that reference real workspace files — including bare filenames, partial paths, and editor file URLs — across Desktop and VS Code, while keeping prose like `node.js` and object accesses such as `console.log` unlinked.

## 3.0.26

### Added

- **Hosted Model Discount Badges:** Shown hosted credit discount percentages as badges in the VS Code model picker (including approval-locked and unavailable hosted rows) while preserving engine-provided presentation details.

### Changed

- **Desktop-Parity Chat List:** Moved **Recents** to the top showing the newest chats across all projects, replaced the modal rename dialog with inline row rename/pin/archive actions, matched Desktop wording and headline, and gave chat names more room.
- **Project Archive & Undo:** Added **Archive chats** to archive a whole project, added **Undo** feedback when archiving (leaving the chat if currently open), and updated copy to reflect engine-backed archiving.

### Fixed

- **Chat List Search, Dots & Visibility:** Closing search now restores the full chat list instead of keeping the active filter; status dots appear only on chats that need attention, queued messages are counted, running chats are never hidden behind **Show more**, and the **all projects** toggle is remembered.

## 3.0.25

### Added

- **Agent Map:** Added an Agent map view showing the main agent, spawned agents, and tasks.
- **Persistent Editor Tab & Group Locking:** Made the RayuCode editor tab stay put, display the active chat title, and lock its editor group, while removing redundant buttons that would open a second RayuCode instance from inside its own tab.
- **Mid-Turn Composer Controls & Queue Actions:** Added a Steer/Queue mode menu, restyled queued messages with a **Send now** action, and kept the composer shape consistent while Rayu works.
- **Slash Menu `/usage` Command:** Added `/usage` and improved slash command menu ergonomics and positioning.
- **Attention Alerts:** Added attention alerts when the agent needs input or attention.

### Changed

- **Composer & Sidebar Polish:** Unified the composer around a single border that lights up on focus and matches the width of the task list above it; shortened long chat lists with collapsible sections and showed running chats on closed projects.
- **Shared Engine Package Sync:** Includes the latest shared engine TypeScript updates (`TaskChecklistCard` and workspace registry improvements).

### Fixed

- **Shared Engine Reload & Session Recovery:** Recovered cleanly across shared Rust engine reloads and auto-updates, keeping chats visible and recoverable when the engine restarts.
- **Chat Scrolling & Readability:** Fixed scrolling from anywhere in the chat without unexpectedly pulling readers down, aligned file names with text, rounded the Steer/Queue switch corners, and improved primary button contrast on limit notices.
- **Localhost Preview Links:** Opened localhost links properly via the app browser handling.

## 3.0.23

### Fixed

- **Multi-Window Auth Storm & Rate-Limit Resilience:** Stopped redundant `~/.rayu/auth/vscode.json` rewrites when account user metadata is unchanged, coalesced concurrent account-detail refreshes into a single in-flight request with HTTP 429 / `Retry-After` backoff, gated external auth-file watcher syncs by content fingerprint after self-writes, and gated daemon `notifyAuthChanged` signals strictly on real auth identity transitions.
- **Webview Account Refetch Loop & Proactive Token Fallback:** Replaced broad React Query invalidations on pushed account snapshots with direct `setQueryData` updates tracked against the last local auth identity, and preserved still-valid access tokens when proactive pre-expiry token refreshes hit temporary rate limits or outages.
- **Distinct Gateway Timeout vs. Local Daemon Notices:** Separated upstream Rayu gateway connection timeouts (`Gateway connection timed out`) from local engine disconnects (`Local engine disconnected`) in chat turn notices, and fixed trailing colon capture when extracting request IDs.

## 3.0.22

### Changed

- **Rayu-Only Authentication & Providers:** Standardized RayuCode for VS Code strictly on Rayu Account OAuth or a single `RAYU_API_KEY` — removing legacy third-party provider presets, non-Rayu API-key RPC routes, and non-Rayu model fallbacks across the extension host, Settings, and Composer pickers.
- **Usage Limit Notices & CTAs:** Separated usage-limit banners from transport/runtime errors, added **Use all credits** CTAs/links, and preserved admin `rayu_custom` model notices with **Switch model** actions.

### Fixed

- **Post-Login `auth_required` & Multi-Window Auth Sync:** Fixed VS Code sign-in state synchronization with the shared Rust daemon — activating per-product session isolation immediately when `~/.rayu/auth/vscode.json` exists, preserving isolation across multi-window `vscode://` deep-link callbacks via `.pending-vscode-signin.json`, warming up the shared bridge on startup, propagating external auth-file changes and pre-connection sign-in promotions to the daemon, and fanning out `notifyAuthChanged` across both control and pooled session sockets.
- **API-Key Input Normalization & Sign-Out:** Normalized pasted `export RAYU_API_KEY="..."` and quoted key inputs (plus `rayu.env` parsing) to match the Rust engine, sent `x-rayu-client: vscode` headers on `/v1/credits` and `/billing/limit-mode`, and fixed signing out of an API-key session under product isolation to clear `RAYU_API_KEY` and stale `rayu-apikey-state.json` without affecting CLI or Desktop OAuth sessions.

## 3.0.21

### Fixed

- **Swarm & Subagent Completion State Sync:** Fixed the root causes that left swarm workers or subagents appearing as "working" after the main agent finished responding — resolving Rust `Spawned new agent: session_<animal>_...` IDs, finalizing turn-local activity on `turn_done`, `turn_stopped`, and `error` outcomes (`completed` / `stopped` / `failed`), flushing terminal completion immediately to the Virtual Swarm Editor Tab even when Chat unmounts or switches sessions, and stripping stale live/wait telemetry on finished agents.
- **Extension Host Poll, Digest & Cache Reliability:** Fixed a promise-identity bug in `SessionHubCore.refreshSwarmStatus` that could wedge subsequent status polls, queued a fresh post-flight refresh when `turn_done` arrives mid-poll, expanded `computeSwarmDigest` so `paused -> completed` completion-report transitions always broadcast, stopped duplicate `swarm_status` frame coalescing, and cleared stale per-session swarm caches cleanly when a swarm ends without overwriting other sessions.
- **Rust Wire Schema & Badge Accuracy:** Parsed Rust tuple `batch_progress` and array `file_scope` fields, mapped `cancelled`/`aborted`/`dead` statuses to `stopped`, fixed `"Done"` vs `"Paused"` header pills for completed workers with completion reports, matched `selectedAgentId` by `sessionId` for inspector trace/output tails, and prevented cross-swarm overlay bleed when switching swarms.

## 3.0.20

### Added

- **Native Virtual Swarm Editor Tab:** Redesigned the multi-agent and subagent workspace into a full-screen 2D Virtual Agent Floor that opens in its own VS Code Editor Tab (`ViewColumn.Beside`), with click-to-inspect slide-over progress & direct messaging, collapsible Inter-Agent Talk Stream, Worktree Islands, and cross-webview `Auto-open` sync.
- **60fps Draggable Agent Cards & Reset Layout:** Drag any agent or subagent card freely across the Virtual Floor with zero-render direct-DOM `requestAnimationFrame` tracking, live dynamic edge/island re-routing, per-swarm position persistence, negative-coordinate Fit-to-View, and a one-click **Reset** HUD button.
- **Rust-Parity Animal Emoji Identities:** Added exact 125-entry Rust `SESSION_NAMES` animal emoji resolution across Virtual Floor cards, Agent Inspector, Roster, and inline Chat Swarm trigger chips.

### Changed

- **Lifecycle-Status-Aware Connecting Lines:** Structural tethers and inter-agent talk arcs follow each agent's lifecycle state — halting signal packets immediately when agents stop, pause, complete, or fail, with dotted lines and midpoint break markers for stopped agents.
- **Swarm UI Highlights & Performance Optimization:** Upgraded Swarm header controls, segmented view switcher, semantic action buttons (`Wake All`, `Pause All`, `Stop Swarm`), active card rings, and telemetry pills; removed the duplicate composer input-bar swarm dock; isolated the Swarm tab from 60Hz chat streaming frames; and capped animated packets for low RAM and smooth 60fps rendering.

### Fixed

- **Rust Daemon Swarm Parity:** Field-merged live `swarm_status` push telemetry (`live_status`, `files_touched`, tokens, TPS, `stalled_secs`, `pending_attention`) with polled `/swarm status` metadata (`working_dir`, `latest_completion_report`, `subagents[]`, `board`, `plans`) so neither overwrites the other; fixed `"completion"` and plan/lifecycle notification classification, `SwarmLiveStatus` field parsing, `"closed"`/`"disconnected"`/`"running_stale"` statuses, Rust default `"agent"` role counting in the status bar, session-ID targeting on `salvage`, and duplicate `swarm_message` delivery.
- **Telegram Remote Reliability:** Preserved pending QR state across transient polling errors, surfaced `lastError`, and kept the background link observer active while pairing.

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
- **Live Engine Wiring:** Removed fabricated controls across Shell, Composer, Swarm, Automations, Plugins, Remote, and Settings, and wired the real engine capabilities behind them, including MCP OAuth status inspection (note: OAuth login/logout actions remain unsupported/gated in the UI), Wake All, exact turn-level fork, self-dev build/reload, and all nine lifecycle hooks.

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
- **Automatic Engine Release Updates:** Checks GitHub Releases on startup, immediately on VS Code Marketplace extension updates, and every 4 hours (subsequently tightened to every hour in VS Code via `BACKGROUND_UPDATE_CHECK_INTERVAL_MS`; `rayucode.autoUpdateEngine`), safely staging new versions alongside the running binary and restarting cleanly when idle.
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
