# RayuCode for VS Code

**RayuCode** brings the native Rust AI coding engine (`rayu`, Harness API v1.21 shared daemon) and multi-agent mission control directly into Visual Studio Code — in your **Secondary Sidebar**, **Mission Control Editor Tab**, **Virtual Swarm Editor Tab**, context menus, terminal, and Source Control view.

## Key Features

- **Native VS Code Workbench Placement:** Lives in the **Secondary Sidebar** (`rayucode.chat`) alongside your code, with a **RayuCode Fox** button in the Editor Tab Bar (`Ctrl+Alt+R` / `Cmd+Alt+R`), split-beside mode (`Ctrl+Alt+Shift+R` / `Cmd+Alt+Shift+R`), full **Mission Control Panel** (`Ctrl+Shift+R` / `Cmd+Shift+R`), dedicated **Virtual Swarm Tab** (`rayucode.swarm`), Diagnostic Quick Fixes, Terminal error actions, and Source Control Git actions.
- **Shared Daemon & Multi-UI Mirroring (v1.21+):** Attaches to the same shared `rayu serve` + `rayu api-bridge` (`base_runtime_dir()/rayu-api.sock`, `Hello.product = "vscode"`) as the CLI and RayuCode Desktop while keeping VS Code sign-in (`~/.rayu/auth/vscode.json`) isolated. Turns and sessions mirror live across clients.
- **Dual Form-Factor Workspace:** Seamlessly synchronizes between the compact docked Secondary Sidebar, the full-width Mission Control editor panel, and the standalone Virtual Swarm editor tab over a single Extension Host runtime (`SessionHub`).
- **Chats and Agents in Tabs and Windows:** Open any chat or agent of the list in an editor tab or a window of its own ("Open in new tab", "Open in new window", or Cmd/Ctrl-click), and look at several at the same time. Each tab has its own model and permission mode, and its icon tells when the chat needs you or has finished.
- **Mid-Turn Queue & Steer:** Send follow-up prompts while an AI turn is actively streaming — **Steer** injects a soft-interrupt into the running turn without cancelling progress, or **Queue** messages to drain automatically once the turn completes.
- **Virtual Swarm Editor Tab & Mission Control:** Coordinate multi-agent swarms across isolated git worktrees (`~/.rayu/worktrees`) on the swarm board (`rayucode.swarm`, or `Settings -> Swarm`): answer the questions of agents, read what they tell each other, write to all or to one, and see in a graph who waits for whom.
- **Agents & Personas Studio:** Configure your default subagent model, per-role routing (`Swarm`, `Review`, `Judge`, `Memory`, `Ambient`) in Global or Session scope, and reusable `[[agents.profiles]]` personas synced with `~/.rayu/config.toml`.
- **Telegram & Remote Access:** Drive local sessions from Telegram with Hosted QR pairing, custom `@BotFather` tokens, live approval cards, test ping, and Mobile/SSH gateway status.
- **Session-Scoped Background Processes:** Monitor long-running commands and background jobs (`Alt+Shift+B`) with live ANSI output streaming, stall alerts, and native log opening.
- **Inline Agent File Review & Native SCM Changes:** Review agent edits inline in Chat (side-by-side `vscode.diff` + snapshot-verified Keep/Undo/Redo), while **Open Changes** (`rayucode.openChanges`) and **Review Changes in RayuCode** (`rayucode.scmOpenChanges`) open VS Code's built-in **Source Control** view (`workbench.view.scm`) alongside Git diff review and commit message drafting.
- **Plugins, MCP, Skills & Automations:** Manage 7-layer MCP connectors, install or create `SKILL.md` skills, inspect Memory Graph status, and run Overnight jobs, cron Schedules, Ambient mode, and Auto-Review/Auto-Judge quality gates.
- **Signature Theme System:** Warm Graphite Dark & Warm Paper Light (auto-following VS Code polarity), optional **Match VS Code Theme**, High Contrast support, and selectable **Rayu Green** or **Ocean Blue** accents.

## Requirements & Automatic Engine Setup

- **Automatic First-Launch Engine Provisioning:** You do **not** need to install `rayu` beforehand. On startup (`onStartupFinished`), if no compatible Rust `rayu` binary is present, RayuCode automatically downloads and SHA-256 verifies the matching `rayu` release from `Choeng-Rayu/rayucode-v2` into the shared versioned store (`~/.rayu/builds/versions/<version>/` on macOS/Linux, `%LOCALAPPDATA%\rayu\builds\versions\<version>\` on Windows, or `$RAYU_HOME/builds`).
- **Automatic Hourly Updates:** With `rayucode.autoUpdateEngine` enabled (default), VS Code checks for newer `rayu` engine releases on startup, after extension updates, and **every hour**, applying verified upgrades cleanly when idle.
- **Optional Manual CLI Install:**
  - macOS / Linux:
    ```sh
    curl -fsSL https://rayucode.com/install | bash
    ```
  - Windows (PowerShell):
    ```powershell
    irm https://rayucode.com/install.ps1 | iex
    ```
- **Trusted Workspace Required:** Open a **trusted** local workspace folder in VS Code (`untrustedWorkspaces` and `virtualWorkspaces` are unsupported because the extension connects to the local `rayu` runtime).
- Click the **RayuCode Fox** icon in the Editor Tab Bar or Secondary Sidebar (or press `Cmd+Alt+R` / `Ctrl+Alt+R`). With `rayucode.autoStartBridge` enabled (default), the extension automatically connects to or starts `rayu --no-update api-bridge`.

## Commands & Keyboard Shortcuts

### Primary Shortcuts & Panels

| Command | ID | Shortcut | Description |
| :--- | :--- | :--- | :--- |
| `RayuCode: Open RayuCode` | `rayucode.openFromEditorTitle` | `Cmd/Ctrl+Alt+R` | Focus RayuCode in your preferred `openLocation` |
| `RayuCode: Open RayuCode Beside Editor` | `rayucode.openBeside` | `Cmd/Ctrl+Alt+Shift+R` | Open RayuCode split beside the active editor |
| `RayuCode: Open Mission Control Panel` | `rayucode.openWorkspacePanel` | `Cmd/Ctrl+Shift+R` | Open or reveal the full-width Mission Control tab |
| `RayuCode: Add Selection to RayuCode Context` | `rayucode.sendSelection` | `Cmd/Ctrl+Shift+L` | Attach the focused editor selection to the composer |
| `RayuCode: Open Background Processes` | `rayucode.openBackgroundProcesses` | `Alt+Shift+B` | Open the active session's Background Process drawer |

### All Other Contributed Commands (38 Total)

- **Navigation & Sessions:** `rayucode.newSession` (*New Session*), `rayucode.newChatInNewTab` (*New Chat in New Tab*), `rayucode.newChatInNewWindow` (*New Chat in New Window*), `rayucode.resumeSession` (*Resume Session*), `rayucode.openSidebar` (*Focus RayuCode Sidebar*), `rayucode.openSwarm` (*Open Swarm Mission Control*), `rayucode.openSwarmTab` (*Open Virtual Swarm Tab*), `rayucode.openAgents` (*Open Agents & Personas*), `rayucode.openAutomations` (*Open Automations*), `rayucode.openPlugins` (*Open Plugins, MCP & Skills*), `rayucode.openRemote` (*Open Remote Access*), `rayucode.openSettings` (*Open RayuCode Settings*), `rayucode.connectPhone` (*Connect a Phone*, with an engine that can do it).
- **Workbench, Browser & Source Control:** `rayucode.openTerminal` (*Open Terminal in VS Code*), `rayucode.openBrowser` (*Open Browser in VS Code*), `rayucode.openChanges` (*Open Changes & Diff Review* — focuses VS Code Source Control `workbench.view.scm`), `rayucode.scmOpenChanges` (*Review Changes in RayuCode* — SCM title action opening `workbench.view.scm`), `rayucode.reviewGitDiff` (*Review Working Tree Diff with RayuCode*), `rayucode.draftCommitMessage` (*Draft Commit Message with RayuCode*).
- **Editor, Explorer, Diagnostics & Terminal Actions:** `rayucode.addToContext` (*Add to RayuCode Context*), `rayucode.askAboutResource` (*Ask RayuCode about this...*), `rayucode.explainSelection` (*Explain Selection with RayuCode*), `rayucode.refactorSelection` (*Refactor / Fix Selection with RayuCode*), `rayucode.generateTestsForSelection` (*Generate Tests with RayuCode*), `rayucode.fixDiagnostic` (*Fix with RayuCode* — Quick Fix Code Action), `rayucode.explainDiagnostic` (*Explain Error with RayuCode* — Quick Fix Code Action), `rayucode.askTerminal` (*Ask RayuCode about Terminal Output*), `rayucode.fixTerminalError` (*Fix Terminal Error with RayuCode*).
- **Engine, Status & Account:** `rayucode.reloadDaemon` (*Reload Daemon / Restart API Bridge*), `rayucode.updateEngine` (*Install or Update Rayu Engine*), `rayucode.statusBarAction` (*RayuCode Quick Actions*), `rayucode.signIn` (*Sign In to RayuCode*), `rayucode.signOut` (*Sign Out of RayuCode*).

## Extension Settings (12 Settings)

- `rayucode.openLocation`: Default launch placement (`secondarySidebar`, `beside`, or `editorTab`; default `secondarySidebar`).
- `rayucode.showEditorTitleIcon`: Show the RayuCode Fox icon button in the Editor Tab Bar (`true`).
- `rayucode.contextActionsAutoSubmit`: Auto-submit contextual code/terminal actions (`true`) or prefill composer for review (`false`, default).
- `rayucode.apiSocketPath` *(machine)*: Custom path to `rayu-api.sock` (falls back to `rayucode.runtime.socketPath`, `RAYU_API_SOCKET`, or shared runtime default).
- `rayucode.binaryPath` *(machine)*: Custom path to the `rayu` binary (empty uses managed/discovered binaries).
- `rayucode.autoStartBridge` *(machine)*: Automatically start `rayu --no-update api-bridge` if no bridge is listening (`true`).
- `rayucode.autoUpdateEngine` *(machine)*: Automatically check GitHub Releases for newer `rayu` engine binaries on startup, extension updates, and **every hour**, installing verified updates when idle (`true`).
- `rayucode.notifyWhenAway`: Notify when RayuCode needs approval, has a question, stops with an error, or finishes a longer turn while VS Code is unfocused or RayuCode is hidden (`true`).
- `rayucode.theme`: Theme polarity (`auto`, `dark`, `light`, or `vscode`; default `auto`).
- `rayucode.accent`: Brand accent color (`green` or `blue`; default `green`).
- `rayucode.defaultPermissionMode`: Default permission mode for new sessions (`default`, `acceptEdits`, `plan`, `fullManage`, or `orchestrator`; default `default`).
- `rayucode.runtime.socketPath` *(machine)*: Legacy alias for `rayucode.apiSocketPath`.

## Links & Support

- **Website:** [https://rayucode.com](https://rayucode.com)
- **VS Code Guide & Docs:** [https://rayucode.com/docs/17-vscode-extension](https://rayucode.com/docs/17-vscode-extension) ([Rayu-Code/RayuCode-Docs](https://github.com/Rayu-Code/RayuCode-Docs))
- **Source Repository:** [https://github.com/Choeng-Rayu/rayucode-app](https://github.com/Choeng-Rayu/rayucode-app)
- **Issues & Feedback:** [https://github.com/Choeng-Rayu/rayucode-app/issues](https://github.com/Choeng-Rayu/rayucode-app/issues)
