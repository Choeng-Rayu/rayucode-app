---
name: RayuCode for VS Code
status: binding
stack: React 19 + TypeScript + Tailwind CSS v4 + Radix UI + Vite 6
description: Calm, high-performance multi-surface coding workspace for RayuCode inside VS Code — Rayu Signature Warm Graphite Dark & Warm Paper Light (auto-following VS Code polarity) + optional Match VS Code Theme & High Contrast, Rayu Green default + Ocean Blue accent, Quiet 3-Depth Trace, first-class Background Process Viewer, Virtual Swarm Editor Tab, and capability-truthful Harness API v1.21 coverage.
---

# RayuCode for VS Code — Authoritative Design Contract (`VSCODE_DESIGN.md`)

> **Binding Rule for All Agents & Engineers:** `vscode/webview/src/styles/globals.css` is the single source of truth for all colors, surfaces, borders, bevels, and theme/accent tokens across the Compact Docked Sidebar (`rayucode.chat`), the Full Editor Mission-Control Panel (`rayucode.workspace`), and the Virtual Swarm Editor Tab (`rayucode.swarm`). Change a token once in `vscode/webview/src/styles/globals.css` and every screen updates.
>
> This extension is built strictly as pure **React 19 + TypeScript + Tailwind CSS v4 + Radix UI + Vite 6** with **zero static HTML prototypes**. **Never** write raw hex colors (`#...`), arbitrary Tailwind color classes (`bg-[#...]`), default shadcn zinc/slate/gray/neutral/stone classes, or raw UI emoji characters in `vscode/webview/src/**/*.{ts,tsx}` — all are mechanically rejected by `pnpm --filter @rayu-dev/rayucode-vscode lint:design` (or `pnpm lint:design:vscode`).

---

## 1. Visual Identity, Themes & Token Architecture (`vscode/webview/src/styles/globals.css`)

All surfaces, ink tiers, borders, specular bevels, chromatic syntax tokens, step pills, tech file badges, and diff gutters live in `vscode/webview/src/styles/globals.css` using Tailwind CSS v4 `@theme inline`.

### 1.1 Warm Graphite Dark (Rayu Signature Default — `:root`)

| Token | Value | Semantic Utility / Role |
| :--- | :--- | :--- |
| `--bg-chrome` | `#11110E` | `bg-chrome` — Outer frame, left icon rail, top bar, session pane |
| `--bg-canvas` | `#0C0C0A` | `bg-canvas` — Deep warm inset main canvas |
| `--bg-pane` | `#161613` | `bg-pane` — Drawers, inspector panels, cards, diff cards, dock bar |
| `--bg-shell` | `#141411` | `bg-shell` — Floating composer outer tray |
| `--bg-raised` | `#1B1B17` | `bg-raised` — Composer inner surface, elevated controls |
| `--bg-popover-solid` | `#1D1D1A` | `bg-popover-solid` — Opaque floating popovers, rich hover cards |
| `--bg-control` | `#24231F` | `bg-control` — Interactive segmented controls, secondary pills |
| `--bg-inset` | `#10100D` | `bg-inset` — Code wells, `ShellCard`, background process output tail, inline code pills |
| `--bg-hover` | `rgba(255, 255, 255, 0.06)` | `bg-hover` — Hover surface fill |
| `--bg-active` | `#262520` | `bg-active` — Active nav pill, selected list option, user prompt bubble |
| `--border` | `#2A2924` | `border-hairline` — 1px structural hairline |
| `--border-soft` | `#22211D` | `border-hairline-soft` — Subtle internal separator |
| `--border-strong` | `#3A3832` | `border-hairline-strong` — Emphasized divider |
| `--border-control` | `#35342E` | `border-control` — Interactive control hairline |
| `--border-premium` | `rgba(255, 255, 255, 0.11)` | `border-premium` — Machined card/pill edge |
| `--border-premium-hi` | `rgba(255, 255, 255, 0.18)` | `border-premium-hi` — Floating popover/card edge |
| `--text-1` | `#ECEAE3` | `text-ink` — Primary ink (warm cream-ivory) |
| `--text-2` | `#D4D0C5` | `text-body` — Body & conversation prose |
| `--text-3` | `#8F8B80` | `text-muted-ink` — Muted metadata, folders, timestamps, placeholders |
| `--text-4` | `#68645B` | `text-faint` — Faint line numbers / empty states |

### 1.2 Warm Paper Light (`[data-theme="light"]`)

| Token | Value | Role |
| :--- | :--- | :--- |
| `--bg-chrome` | `#F7F7F4` | Outer frame, rail, top bar |
| `--bg-canvas` | `#FFFFFF` | Pure crisp white main canvas |
| `--bg-pane` | `#FAFAF7` | Inspector panels, drawers & cards |
| `--bg-shell` | `#F7F7F4` | Floating composer outer tray |
| `--bg-raised` | `#FFFFFF` | Composer inner surface & opaque controls |
| `--bg-popover-solid` | `#FFFFFF` | Opaque floating popovers |
| `--bg-inset` | `#F4F4F0` | Code wells, `ShellCard`, output tails |
| `--bg-active` | `#ECEBE5` | Active row highlight |
| `--border` | `#E6E5E0` | 1px structural hairline |
| `--text-1` / `--text-2` / `--text-3` / `--text-4` | `#26251E` / `#5A5852` / `#6F6C62` / `#8E8B80` | Warm charcoal ink hierarchy |

### 1.3 VS Code Polarity, Match VS Code Theme & High Contrast

1. **Auto-Follow VS Code Polarity (`themeMode: "auto"` — Default):**
   - `vscode/webview/src/main.tsx` mounts a `MutationObserver` on `document.body.classList`:
     - `body.vscode-light` sets `document.documentElement.dataset.theme = "light"` (Warm Paper Light).
     - `body.vscode-dark` removes `data-theme` (Warm Graphite Dark).
     - `body.vscode-high-contrast` / `body.vscode-high-contrast-light` sets `document.documentElement.dataset.hc = "true"`, enforcing crisp `--vscode-contrastBorder` and `--vscode-foreground` high-contrast accessibility overrides.
2. **Match VS Code Theme (`[data-theme="vscode"]` — Optional Setting):**
   - Maps semantic surfaces directly to VS Code CSS variables:
     - `--bg-chrome: var(--vscode-sideBar-background)`
     - `--bg-canvas: var(--vscode-editor-background)`
     - `--bg-pane: var(--vscode-sideBarSectionHeader-background, var(--vscode-sideBar-background))`
     - `--bg-raised: var(--vscode-input-background)`
     - `--bg-popover-solid: var(--vscode-editorWidget-background)`
     - `--bg-inset: var(--vscode-textCodeBlock-background)`
     - `--bg-active: var(--vscode-list-activeSelectionBackground)`
     - `--border: var(--vscode-panel-border)`
     - `--text-1: var(--vscode-foreground)`
     - `--text-2: var(--vscode-editor-foreground)`
     - `--text-3: var(--vscode-descriptionForeground)`

### 1.4 User-Selectable Accents (`globalState` synced via `data-accent="green" | "blue"`)

- **Rayu Green (Brand Default):**
  - Dark: `--accent: #3DBD84`, `--accent-bright: #52C993`, `--accent-ink: #06140C`, `--accent-text: #5FD19C`, `--effort-grad: linear-gradient(90deg, #1E9E6B 0%, #3DBD84 100%)`
  - Light: `--accent: #0F7B4F`, `--accent-bright: #0B6E45`, `--accent-ink: #FFFFFF`, `--accent-text: #0D7449`, `--effort-grad: linear-gradient(90deg, #0F7B4F 0%, #1F9A68 100%)`
- **Ocean Blue (`[data-accent="blue"]`):**
  - Dark: `--accent: #3B82F6`, `--accent-bright: #60A5FA`, `--accent-ink: #FFFFFF`, `--accent-text: #5EA6FF`, `--effort-grad: linear-gradient(90deg, #2563EB 0%, #4B9BFF 100%)`
  - Light: `--accent: #1D6FE2`, `--accent-bright: #1458B8`, `--accent-ink: #FFFFFF`, `--accent-text: #1A63CC`, `--effort-grad: linear-gradient(90deg, #1D6FE2 0%, #3B82F6 100%)`
- **Instant Multi-Surface Sync:** Switching theme or accent from **Settings -> Appearance**, the Profile menu, or the top-right `⋯` overflow menu updates both the Compact Sidebar and Full Editor Panel simultaneously through VS Code `globalState` (`rayucode.ui.appearanceSync`).

### 1.5 Semantic, Syntax & Specular Bevel Tokens

- Semantic status tokens: `--danger: #CF2D56`, `--warn: #DCAE66` (dark) / `#9A6414` (light), `--info: #A9C4EA` (dark) / `#1E5A9E` (light).
- Specular bevel utilities (`.rayu-surface-bevel`, `.rayu-card-bevel`, `.rayu-primary-bevel`, `.rayu-effort-bar`) provide subtle machined tactile depth on cards, buttons, floating popovers, and the double-bordered composer.
- Full chromatic syntax palette (`--code-kw`, `--code-str`, `--code-fn`, `--code-type`, `--code-num`, `--code-prop`, `--code-com`, `--folder`), diff gutters (`--diff-add-*`, `--diff-del-*`), and tech file badge tokens (`--tech-ts-*` through `--tech-sql-*`) live exclusively in `globals.css`.

---

## 2. Typography, Self-Hosted Fonts & Motion

- **CSP-Safe Self-Hosted Fonts:** `vscode/assets/fonts/{inter-latin,inter-latin-ext,jetbrains-mono-latin,jetbrains-mono-latin-ext}.woff2` are bundled by Vite into `dist/extension/media/assets/` and resolved through `webview.asWebviewUri(...)` with zero external CDN requests.
- **Font Stacks:**
  - `--font-ui`: `"Inter", -apple-system, "SF Pro Text", "Segoe UI", sans-serif` (all chrome and controls)
  - `--font-ui-prose`: `"Inter", -apple-system, "SF Pro Text", "Segoe UI", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"` (applied **only** to user prompts, assistant Markdown prose, and terminal output so user/assistant content emojis render cleanly)
  - `--font-mono`: `"JetBrains Mono", var(--vscode-editor-font-family, "SF Mono", ui-monospace, monospace)` with `font-variant-numeric: tabular-nums` for tokens, credits, durations, diffs, and line numbers
  - `--font-serif`: `"Instrument Serif", "New York", Georgia, serif` (used **only** on the Home hero emphasis word *"next?"*)
- **Motion:** `--dur: 150ms`, `--ease: cubic-bezier(0.2, 0.7, 0.2, 1)`; strictly honors `prefers-reduced-motion` and the in-app Reduce Motion toggle.

---

## 3. Brand Logos, Symbols & Emoji Governance

| Asset / Component | Extension Path | Role |
| :--- | :--- | :--- |
| **Rayu Fox Hero Logo** | `vscode/assets/rayu-fox.png` | Marketplace extension icon, `HomePage` (`h-[74px]` Wide / `h-[48px]` Compact), and `AuthWelcomeScreen` via `mediaUrl("rayu-fox.png")`. |
| **Sidebar & Font Brand Icons** | `vscode/assets/rayu-fox-icon.svg`, `vscode/scripts/generate-icon-assets.mjs` | Monochrome Secondary Sidebar icon (`rayucode` container) and generated command icon font `media/rayucode-icons.woff` (`\ea01`). Note: `assets/icon.svg` must **not** exist (`workbenchPlacement.test.ts`). |
| **Chat Tab Icons** | `vscode/scripts/generate-icon-assets.mjs` | `media/rayu-fox-{waiting,finished}-{dark,light}.svg`: the fox with a mark in the `--warn` or `--accent` of the theme (§4.4). |
| **`RayuProcessingMark`** | `vscode/webview/src/components/ui/rayu-processing-mark.tsx` | Signature orbital animated SVG (`rayu-dot-orbit`, `size-4 text-brand`) for live traces, optimistic turn start, `BackgroundDockBar`, and running Swarm rows. |
| **`TechFileBadge`** | `vscode/webview/src/components/ui/tech-file-badge.tsx` | `16px` rounded (`3.5px`) chromatic badges (`TS`, `TX`, `RS`, `PY`, `GO`, `{}`, `MD`, `#`, `<>`, `$`, `DB`, `YM`, `DK`, `CF`, Image/Excel/PPT). |
| **`NavGlyph` & `#i-ring`** | `vscode/webview/src/components/ui/rayu-symbols.tsx` | Custom 17px stroke navigation glyphs (`home`, `swarm`, `clock`, `plug`, `branch`, `telegram`, etc.) and Plan & Usage ring. |
| **`BrandLogo` (33 SVG Specs)** | `vscode/webview/src/components/ui/brand-logos.tsx` | 33 official brand tiles/glyphs built with `rgb(...)` fills (zero hex literals) for MCP Connectors, Providers, and Skills. |
| **`ProjectIconPicker` & `ProjectIconGlyph`** | `vscode/webview/src/features/shell/components/ProjectIconPicker.tsx` | User-selectable workspace/project icons: **12 ASCII-safe native emoji presets** constructed via `String.fromCodePoint(...)` (zero raw emoji literals in source) + 10 Lucide icons × 6 semantic colors (`folder`, `brand`, `info`, `type`, `num`, `danger`). |
| **Zero Raw UI-Chrome Emojis** | `vscode/scripts/lint-design.mjs` | Enforced in CI: zero `\p{Extended_Pictographic}` literals in `vscode/webview/src/**/*.{ts,tsx}`, zero raw `#hex`, zero `bg-[#...]`, zero default Tailwind gray/zinc/slate/neutral/stone classes, zero `node:*` imports in webview code, and zero cross-feature deep imports. |

---

## 4. Multi-Surface Shell Geometry (`@container/app`)

The root container uses `className="@container/app flex h-screen w-screen overflow-hidden"` across **4** VS Code workbench surfaces (`rayucode.chat` Secondary Sidebar, `rayucode.workspace` Mission Control Editor Panel, `rayucode.chatTab` Editor Tabs with one chat each, and `rayucode.swarm` dedicated Virtual Swarm Editor Tab) synchronized via `SessionHub`.

### 4.1 Wide Editor Panel (`rayucode.workspace`, `@min-[960px]/app`) & Swarm Tab (`rayucode.swarm`)
- **Left Icon Rail (`52px`, `bg-chrome`, `LeftSidebar.tsx`):**
  - Top `46px` sidebar collapse trigger (`⇧⌘S`).
  - **2 persistent primary destinations (`PRIMARY_NAV_ITEMS`):** `Chat` (`home`) and `Plugins` (`plugins`), plus conditional live indicators for active Background Processes and active Swarm sessions.
  - **Bottom controls:** `Settings` (`settings`), `Plan & Usage` ring popover, and `Profile` dropdown (`Theme`, `Accent`, `Background Processes`, `Restart Bridge`, `Sign out`).
  - **No folder tree anywhere in v1.**
- **Collapsible Session & Projects Pane (`244px`, total left `296px`):**
  - `+ New session`, Search filter (`⌘K` with Rust cross-tool `session_search` toggle across Rayu, Claude, Codex, Cursor, OpenCode, Pi), and Organize/Sort menu.
  - Project groups with `ProjectIconGlyph` (`ProjectIconPicker`), single-line truncated session rows, status dots, `+A -R` diff badges, hover previews (`bg-popover-solid`), context menu (`Pin`, `Rename`, `Fork`, `Transfer`, local `Archive in Sidebar`), and collapsible `Archived (Local Sidebar)` section.
- **Main Stage (`bg-canvas`, `rounded-tl-[14px] border-t border-l border-hairline` when pane open):**
  - Slim `DaemonBanner` (hidden when healthy).
  - `46px` `TopBar` (`⌘[` / `⌘]` history, `<Session Title ▾>`, quick links for Swarm, Processes, Terminal, Changes/`workbench.view.scm`, and Settings/Overflow).
  - **No Right Inspector drawer (`RightInspectorHost`/`CodeViewer`/`DiffTabPanel`) or standalone `ChangesView` in the shipped extension:** Todos, file/tool diffs, and snapshot Keep/Undo/Redo live inline inside Chat (`@rayu-dev/rayucode-message-ui`), while `rayucode.openChanges` / `rayucode.scmOpenChanges` delegate to native VS Code Source Control (`workbench.view.scm`). `agents`, `swarm`, `automations`, and `remote` routes select matching sections inside `SettingsView` (`settings`), while `rayucode.openSwarmTab` opens the standalone 2D Virtual Agent Floor (`rayucode.swarm`).

### 4.2 Medium Split (`560px–959px`, `@min-[560px]/app` to `@max-[959px]/app`)
- `52px` Left Icon Rail remains docked; `SidebarProjectsPane` (`244px`) opens as a slide-over drawer so the center canvas stays readable.

### 4.3 Compact Docked Sidebar (`rayucode.chat`, `< 560px`, `@max-[559px]/app`)
- **Zero permanent side rails** — 100% of sidebar width belongs to the active conversation or view.
- **Compact `40px` Top Chrome Bar (`CompactTopBar.tsx`):**
  - `[☰]` Slide-over Session & Projects Drawer (`⇧⌘S`)
  - `<Session Title ▾>` single-line truncated switcher
  - Compact icon cluster: `[+]` New Session, `[Sw]` Virtual Swarm (`rayucode.swarm`), `[Bg·N]` Background Processes (when active/stalled), `[⤢]` **Pop out to Mission Control (`rayucode.workspace`)**, and `[⋯]` Overflow menu (`Agents`, `Automations`, `Plugins & MCP`, `Remote`, `Plan & Usage`, `Changes`, `Settings`, `Theme & Accent`, `Restart Bridge`).

### 4.4 Chat Tab (`rayucode.chatTab`, any width)
- **One chat or one agent per tab, at most one tab per chat.** It opens only when the user asks for it: "Open in new tab" / "Open in new window" in the menu of a row, Cmd/Ctrl-click or middle click on a row, "New Chat in New Tab" / "New Chat in New Window" in the palette, or an agent in the agent map of a chat tab.
- **No rail, no project list, no announcements.** The Compact layout of the chat fills the tab.
- **`40px` Top Bar (`ChatTabBar.tsx`):** `[‹ Main chat]` (agents only), `<Session Title ▾>`, engine status, agent map (when active), Terminal, and `[⋯]`. On another page, such as Plugins, `[‹ Back to chat]`.
- **Tab title:** the name of the chat or agent, at most 40 characters, "New chat" before the first message.
- **Tab icon:** the fox. With a dot in `--warn` when the chat needs the user, with a check mark in `--accent` when it has finished in the background. The shape differs too, not only the color.
- Closing a tab does not stop the chat. A chat that no longer exists says so and offers "Close tab".

---

## 5. Page Specifications & Shipped Surface Mapping

Original detailed design briefs live in `vscode/docs/pages/` (some pre-split or aspirational sections differ from the shipped 10-feature extension; see `docs/ARCHITECTURE.md` and `docs/VSCODE_RPC_TEST_MATRIX.md` for live host wiring):

| Spec | Page / Surface | Current Extension Mapping |
| :--- | :--- | :--- |
| **[00](docs/pages/00-vscode-design-system-and-shell.md)** | Design System & Multi-Surface Shell | Tailwind v4 tokens, VS Code polarity observer, `BrandLogo` (33 specs), `ProjectIconPicker`, Compact (`rayucode.chat`) / Wide (`rayucode.workspace`) / Chat Tab (`rayucode.chatTab`) / Swarm Tab (`rayucode.swarm`), `AuthWelcomeScreen`. |
| **[01](docs/pages/01-home-and-composer.md)** | Home / New Session & Composer | `rayu-fox.png` + serif *"next?"*, double-bordered composer, VS Code Editor Selection Pill, `@` file/folder & `/` command/skill autocomplete, Model/Effort & 5-mode Permission popovers, Soft Interrupt steer, Queue, Voice controls. |
| **[02](docs/pages/02-chat-and-inspector.md)** | Active Chat & Inline Review | Quiet tool traces (`@rayu-dev/rayucode-message-ui`), `InlineDiffCard`, `TurnFileSummaryCard` (`reversePatch.ts`), `ApprovalCard`, `ClarifyingQuestionCard`, Mermaid & citations; no Right Inspector drawer in shipped webview. |
| **[03](docs/pages/03-background-processes.md)** | Background Process Viewer | `BackgroundDockBar` above composer, `BackgroundProcessDrawer`, stall alerts, bounded output tail, `Open Output File in VS Code`, Stop & Cleanup. |
| **[04](docs/pages/04-swarm.md)** | Swarm Mission Control & Virtual Floor | Dedicated `rayucode.swarm` 2D Virtual Agent Floor (`@rayu-dev/rayucode-message-ui/swarm`) + `Settings -> Swarm` view, `swarm_mutations_v1` worker controls, DM steering, board messages, versioned plans, worktrees. |
| **[05](docs/pages/05-automations.md)** | Automations (Overnight, Schedules, Ambient, Quality) | `Settings -> Automations` (Overnight start/cancel/log/report, `schedules_cron_v1` toggle/runNow/create/cancel, Ambient inbox/decide, Auto-Review/Auto-Judge/Productivity). |
| **[06](docs/pages/06-plugins-skills-memory.md)** | Plugins, MCP, Skills & Memory | `PluginsView` renders **3** tabs (`Plugins & MCP`, `Skills`, `Memory`); `WorkspaceToolsTab` is hidden (`plugins.workspace.status` returns `available: false`) and MCP OAuth login/logout controls remain gated. |
| **[07](docs/pages/07-changes.md)** | Changes & SCM Integration | `rayucode.openChanges` & `rayucode.scmOpenChanges` delegate directly to native VS Code Source Control (`workbench.view.scm`); agent file review & Keep/Undo/Redo stay inline in Chat. |
| **[08](docs/pages/08-remote-telegram-cloud.md)** | Remote Access | `Settings -> Remote`: Telegram Hosted QR / `@BotFather` token / ping / driving session / approvals + Mobile Gateway status/pair/revoke; Cloud move/return/attach/sync remain gated unavailable stubs. |
| **[09](docs/pages/09-settings.md)** | Settings Shell (12 Sections) | `SettingsView` covers `Account` (analytics stub `available: false`), `Appearance`, `Models`, `Features` (`settings.voice.update` currently UI-gated), `Phone` (shared `PhonePanel`, only with an engine that has `phone_v1`), `Agents`, `Swarm`, `Automations`, `Remote`, `Safety` (9 lifecycle hooks), `Runtime`, and `Shortcuts` (38 commands). |

---

## 6. Rust Engine & Contract Coverage (`v1.21`)

This extension connects directly to the **77-crate** `Choeng-Rayu/rayucode-v2` Rust workspace (`rayu serve` + `rayu --no-update api-bridge`, **Harness API `v1.21`**, `shared_daemon_v1`, `Hello.product = "vscode"`) across **200** typed Host↔Webview RPCs (`vscode/shared/vscodeProtocol.ts`), **38** contributed VS Code commands, and **11** VS Code settings (`vscode/extension.manifest.json`):

1. **Shared Daemon, Binary Auto-Download & Hourly Updates:** `bridgeManagerCore.ts` auto-discovers verified `rayu` binaries, downloads missing releases with `SHA256SUMS` verification, checks GitHub Releases every **1 hour** (`rayucode.autoUpdateEngine`), and upgrades cleanly via `upgrade_runtime_v1`.
2. **Per-Product Isolation & Auth:** Uses `~/.rayu/auth/vscode.json` when `product_isolation` + `product:vscode` are advertised, deep-link (`vscode://rayucode.rayucode/auth`) + loopback OAuth (`/vscode/token`, `"x-rayu-client": "vscode"`), and multi-UI live session mirroring.
3. **Sessions, Checkpoints & Inline Review:** Create/attach/fork/transfer/rewind/compact/search sessions, live steer (`soft_interrupt`) & queue drain, snapshot-verified Keep/Undo/Redo (`reversePatch.ts`), and `workbench.view.scm` integration.
4. **Permissions, Agents & Swarm Virtual Floor:** 5 permission modes (`Shift+Tab` + `rayucode.defaultPermissionMode`), per-role agent overrides + `[[agents.profiles]]`, 2D Virtual Swarm Editor Tab (`rayucode.swarm`), and `swarm_mutations_v1` worker actions.
5. **Automations, Plugins, Remote & System Settings:** Overnight/cron (`schedules_cron_v1`)/Ambient/Quality workflows, 7-layer MCP + `SKILL.md` + Memory status, Telegram Remote + WS Gateway, and Settings across 12 sections including all **9** lifecycle hooks (`pre_tool`, `post_tool`, `post_tool_feedback`, `turn_start`, `turn_start_context`, `turn_end`, `session_start`, `session_start_context`, `session_end`).

---

## 7. Strict Anti-Slop & Quality Gates (Enforced by CI)

Every commit touching `vscode/` must pass these non-negotiable gates:

- [ ] **Zero raw hex colors** (`#...`) or arbitrary Tailwind color values (`bg-[#...]`, `text-[#...]`, `border-[#...]`) inside `vscode/webview/src/**/*.{ts,tsx}`.
- [ ] **Zero default shadcn/Tailwind gray classes** (`bg-zinc-*`, `text-slate-*`, `border-gray-*`, `bg-neutral-*`, `text-stone-*`).
- [ ] **Zero raw UI emoji characters** (`\p{Extended_Pictographic}`) inside `vscode/webview/src/**/*.{ts,tsx}` — use `lucide-react`, `NavGlyph`, `BrandLogo`, `TechFileBadge`, or ASCII-safe `String.fromCodePoint(...)` inside `ProjectIconPicker`.
- [ ] **One composer border, in the accent color while focused, with no glow ring**, **zero composer file-chip walls**, **zero folder trees in v1**, and **zero AI-slop chat headers/thinking boxes**.
- [ ] **Feature-sliced isolation:** features under `vscode/webview/src/features/<name>/` (10 modules) import other features **only** through `@/features/<name>` barrels; zero `node:*` imports inside `vscode/webview/src/`.
- [ ] **Mandatory verification commands (`rayucode-app` root):**
  - `pnpm --filter @rayu-dev/rayucode-vscode typecheck`
  - `pnpm lint:design:vscode`
  - `pnpm test:vscode` (and `pnpm --filter @rayu-dev/rayucode-vscode test:live-rust` for local live Rust contract verification)
  - `pnpm build:vscode`
  - `pnpm verify:vscode` + `pnpm package:vscode` + `pnpm test:release-scripts`
- [ ] **Visual parity check:** Verify **Compact Sidebar (`360px`)**, **Wide Editor Panel (`>= 1280px`)**, and **Virtual Swarm Tab (`rayucode.swarm`)** in Warm Graphite Dark (Rayu Green & Ocean Blue), Warm Paper Light, and Match VS Code / High Contrast modes.
