# RayuCode Desktop — QA Audit (verified findings)

- **Date:** 2026-12-10
- **Method:** Read-only static trace of `rayucode-app` @ branch `dev` and `rayucode-v2` @ `main` (`d9083a0`). No source files were modified to produce this document.
- **Scope:** Desktop renderer (`src/`), Electron main/preload/bridges (`electron/`), shared message UI (`packages/message-ui/`), and the engine crates the Desktop contract depends on.
- **Companion documents:**
  - VS Code: [`vscode/docs/QA_AUDIT_VSCODE_2026-12-10.md`](../vscode/docs/QA_AUDIT_VSCODE_2026-12-10.md)
  - Engine contract: `rayucode-v2/docs/audits/QA_AUDIT_ENGINE_CONTRACT_2026-12-10.md`

## Limits on every claim in this document

1. **`engine.json` is not pinned.** It reads `"version": "latest"` (`engine.json:3`), so the app may run an engine release different from the `rayucode-v2` checkout audited here. Engine-side findings are verified against `rayucode-v2` `main` `d9083a0`, not against the release the app resolves at build time.
2. **No GUI automation was run.** Every finding is code-confirmed. Items marked *needs runtime* cannot be settled without a packaged Electron run.
3. **Counts are exact.** Every count in this document was produced by an AST enumeration (TypeScript compiler API) or a complete `awk` range extraction, not by a capped grep. Counts that could not be produced that way are stated as such.
4. **The app repo has uncommitted work.** `git status` on `dev` showed 34 changed paths at audit time, including `src/lib/ipc-client.ts`, `electron/main.ts`, `electron/auth-bridge.ts`, `electron/preload.cjs`, and both test matrices. Line numbers below were re-verified against the **working tree**, not `HEAD`.

---

## 1. Confirmed defects

### P0 — A fabricated agent message is shown to users in the Browser preview

| Step | Evidence |
|---|---|
| The previews state is a mock, returned unconditionally | `src/lib/ipc-client.ts:7683-7686` — `previews.getState()` is `return structuredClone(mockPreviews)`. There is no bridge call and no test guard. |
| The mock contains a fake agent turn | `src/lib/ipc-client.ts:2245-2251` — `sender: "agent"`, text: *"Inspecting localhost:3000/dashboard in your live local preview: Memory RSS 71 MB across coordinator (< 90 MB target), KV Cache 94.2% warm prefix hit. Ready to accept the ShardStore::lookup diff and retire cache.rs."* |
| The mock is accompanied by fabricated KPIs | `src/lib/ipc-client.ts:2240-2244` — `Memory RSS 71 MB`, `KV Cache Hit 94.2%`, `Swarm Workers 3 live`. |
| There is no real previews bridge | `electron/preload.cjs` — grep for `previews` returns **0 matches**. |
| The Browser pane queries it without a test gate | `src/features/previews/components/browser-pane.tsx:158` — `useQuery(previewsQueryOptions())`, ungated. |
| The messages are rendered | `browser-pane.tsx:307-312` builds `chatMessages` from `browserData?.chatMessages`; `:1433-1442` passes them to `FloatingAskChat` when `fullView` is true. |

**Repro path:** Desktop → Preview → Browser tab → Full View → "Ask RayuCode" drawer. The drawer opens with the fabricated agent turn already present.

**What is *not* part of this defect (previously mis-reported):** the fake KPI / token-burn / endpoint dashboard does **not** render in production. It lives inside the `!liveWebMode` branch (`browser-pane.tsx:1067`), and `liveWebMode` is initialised to `!IS_TEST_ENV` (`browser-pane.tsx:186`). The demo URL is likewise test-only (`browser-pane.tsx:164`). The Excel demo workbook is test-only (`src/features/previews/components/excel-pane.tsx:120`, `:129-133`), and the Markdown pane derives production content from live document state, not the mock.

### P1 — Excel "Ask RayuCode" is wired to browser chat state and corrupts the shared previews cache

| Step | Evidence |
|---|---|
| The Excel pane's previews query is disabled in production | `src/features/previews/components/excel-pane.tsx:120` (`allowDemoFallback = IS_TEST_ENV`), `:129-132` (`enabled: allowDemoFallback`). |
| Its chat drawer still reads from that cache key | `excel-pane.tsx:1424-1435` — `messages={data?.browser.chatMessages ?? []}`, `contextKind="excel"`. |
| Sending calls the **browser** sender | `excel-pane.tsx:274-279` — `mutationFn: (question) => sendBrowserQuestion(question)`. |
| The sender mutates module-level mock state and appends canned agent text | `src/lib/ipc-client.ts:7726-7766` — pushes the user entry, then either *"Sent to the active RayuCode session — follow the streamed response in the chat trace."* (`:7753-7757`) or *"Start or select a live session first so RayuCode can run this preview question against your workspace."* (`:7759-7763`), then returns `structuredClone(mockPreviews)` (`:7765`). |
| The result is written into the shared query key | `excel-pane.tsx:277` — `queryClient.setQueryData(previewsKeys.state(), updated)`. |
| The Browser pane shares that key | `src/features/previews/api/previews-api.ts:1083-1099` (`previewsKeys.state()`); `browser-pane.tsx:158`. |

Two consequences:

1. The Excel drawer displays browser-context messages and canned replies. An Excel-context question is never sent to a session in a way the user can see — the agent reply is a fixed string.
2. **Cache shape mismatch.** `previewsQueryOptions` resolves a normalized `PreviewsViewModel` (`previews-api.ts:1088-1091` → `normalizePreviewsState`, `:1036-1081`), but `sendBrowserQuestion` returns a raw `PreviewsState`. After any send, the cache holds the un-normalized shape, so `timestamp`, `tokenBurn`, and `endpoints` are absent for every consumer of that key until the next refetch (`staleTime: 30_000`, `previews-api.ts:1097`).

### P1 — Cloud fallback executes file writes with no permission gate

| Step | Evidence |
|---|---|
| The allowlist includes write tools | `electron/auth-bridge.ts:386-399` — `ALLOWED_CLOUD_FALLBACK_TOOLS` contains `write_excel`, `write_word`, `create_powerpoint`, `save_template`. |
| The runner has no approval or permission-mode check | `electron/auth-bridge.ts:405-452` — `runWorkspaceAgentTool` checks only `isCloudFallbackToolAllowed(name)` (`:416`) and then dispatches to `executeDesktopTool` (`:430-439`). |
| Model tool calls execute in a loop | `electron/auth-bridge.ts:1471` (`const maxRounds = hasTools ? 6 : 1`), `:1695-1730` (executes `completedToolCalls` while `round < maxRounds - 1`). |

On the daemon path the same tools are classified and gated (`rayucode-v2/crates/rayucode-app-core/src/tool/permission_gate.rs:81-83` classifies `write_excel`, `create_powerpoint`, `save_template` as `Edit`). In the signed-in + daemon-offline fallback, those writes happen with no user confirmation and no mode check.

**Scope note (not a security hole):** the system prompt at `electron/auth-bridge.ts:1335` advertises `run_command`, `browser_navigate`, `browser_click`, and `browser_type`. Those are **not** in `payload.tools` — `getCloudWorkspaceTools()` (`auth-bridge.ts:505-513`) filters `DESKTOP_CLOUD_TOOL_SCHEMAS` through the same allowlist — and a model call for one is rejected at `auth-bridge.ts:416-421`. This is prompt inaccuracy only.

### P2 — Failures are rendered as authoritative state

| Defect | Evidence |
|---|---|
| Any history error silently becomes cached turns | `src/lib/ipc-client.ts:6509-6514` — the `catch` swallows every error except `HistorySupersededError` and falls through to cached turns with no error flag. |
| Disconnected history is indistinguishable from empty history | `electron/main.ts:599-602` — returns `{ messages: [], images: [] }` when `!status.connected`. |
| Stop reports success when it cancelled nothing | `src/lib/ipc-client.ts:6837-6846` — `trace.cancel` returns `{ ok: true }` when there is no live harness bridge. |
| Permission-mode change reports success when nothing was sent | `src/lib/ipc-client.ts:10280-10296` — `harness.setPermissionMode` returns `{ ok: true }` when `bridge.harness.setPermissionMode` is absent. **Production is not affected:** the packaged preload exposes it at `electron/preload.cjs:105-109`. This is a dev-server / bridge-less path. |

### P2 — Desktop swarm controls are not capability-gated (diverges from VS Code)

| Step | Evidence |
|---|---|
| The Desktop capability payload has no capability strings | `src/lib/ipc-client.ts:138-142` — `CapabilitiesPayload` is `{ commands, permission_modes, features }`. |
| Desktop derives mutation rights from commands and a feature flag only | `src/features/swarm/hooks/use-swarm.ts:74-94` — `canSpawn`/`canPauseAll`/`canStopAgent`/`canDm`/`canBroadcast`/`canDecidePlan` all equal `hasSwarmCommand && (swarmFlag ? swarmFlag.enabled : true)`; `{}` when capabilities have not loaded. |
| The shared UI defaults to enabled | `packages/message-ui/src/swarm/components/SharedSwarmView.tsx:169-172` and `SharedAgentInspector.tsx:107-110` — `capabilities?.x !== false`. |
| The engine does advertise a swarm-mutation capability | `rayucode-v2/crates/rayucode-harness-api-server/src/lib.rs:927` — `"swarm_mutations_v1"`, inside a block filtered by `runtime_commands_supported` (`:938`). |
| VS Code gates on it | `vscode/host/runtime/featureRouters.ts:3971, 3992, 4094, 4125, 4146, 4230, 4273, 4313` and `vscode/webview/src/lib/operation-result.ts:26-37`. |

**Effect:** against an engine without `swarm_mutations_v1`, Desktop shows enabled controls that fail with an error toast, where VS Code shows disabled controls. There is no phantom state — errors propagate through `src/features/swarm/api/swarm-api.ts`.

### P2 — Explicit model refresh can report success on a stale catalog

| Step | Evidence |
|---|---|
| The engine refresh command's failure is swallowed | `src/lib/ipc-client.ts:6454-6458` — `runtimeCommand(targetSid, "refresh_model_list").catch(() => {})`. |
| The command is skipped entirely without a live session | `src/lib/ipc-client.ts:6449` — `targetSid` is `null` unless `isHarnessLive()` and `resolveLiveHarnessSessionId` both succeed; `:6459` then returns `models.list(targetSid)`. |
| Only an empty list is treated as failure | `src/features/sessions/api/sessions-api.ts:72-83` — `if (parsed.length === 0) throw`. A stale non-empty list resolves as success. |

### P3 — Smaller confirmed items

| Item | Evidence |
|---|---|
| Fabricated per-session fields. `branch: "main"`, `modelId: ""`, `modelLabel: "Default"`, `effort: "Medium"`, `permissionMode: "default"`, `kvWarmPct: 0`, `creditsUsed: 0` are hardcoded for **every** session. No current renderer reads `branch`/`effort` from a session summary (grep for `session.effort` and for `effort\|branch\|modelLabel` in `src/components/shell/sidebar-projects-pane.tsx` → 0 hits), so this is not user-visible today. It is a trap for any future consumer. | `src/lib/harness-adapter.ts:477-503` |
| Dead code — Telegram mode setter. `ipcClient.telegram.setMode` exists and mutates only local state; `setTelegramMode` / `useSetTelegramMode` have no production caller. The view changes a local setup tab only, and the engine derives real mode from link status. Not a user-facing bug. | `src/lib/ipc-client.ts:9790-9798`; `src/features/telegram/api/telegram-api.ts:52`; `src/features/telegram/hooks/use-telegram.ts:40-44`; `src/features/telegram/components/telegram-view.tsx:371-382` |
| Dead code — Excel patch writer. `updateExcelCell` has no production caller and mutates `mockPreviews`, never a file. | `src/features/previews/api/previews-api.ts:1101-1162`; `src/lib/ipc-client.ts:7687-7725` |
| Dead IPC path — `inspector.runTerminalCommand` via `daemon:invoke`. `daemonClient.invoke` does **not** handle this method; it falls to `default` and returns `{ ok: false, error: "Unsupported daemon invoke method: ..." }`. The renderer swallows that and falls through to an error line. The real path is `ipcClient.inspector.runTerminalCommand` → `bridge.terminal.runCommand` → `rayu:terminal:run`. The dead branch is harmless but is a false lead for anyone tracing the terminal. | `src/features/inspector/api/inspector-api.ts:567-577`; `electron/daemon-client.ts:3895-3896`; `src/lib/ipc-client.ts:7439-7460`; `electron/main.ts:1294-1297` |

---

## 2. Confirmed test and release gaps

| Gap | Evidence |
|---|---|
| The live-engine acceptance suite never runs. `vitest.config.ts:14` includes only `src/**/*.test.{ts,tsx}` and `electron/**/*.test.ts`; `tests/rust-engine-acceptance.test.ts` is outside that glob. `vitest.acceptance.config.ts` exists but is referenced by **no** package script. | `vitest.config.ts:14`; `package.json:27` (`"test": "vitest run && pnpm --filter @rayu-dev/rayucode-message-ui test"`) |
| The visual-parity gate is not wired and hardcodes one machine's Playwright path. | `scripts/verify-parity.mjs:11-14` — candidate `/Users/lyyeakkhai/.gemini/gstack/node_modules/playwright/index.mjs`; no package script references `verify-parity` |
| CI resolves the engine at build time. Both jobs run `node scripts/sync-engine.mjs --remote`, and with `version: "latest"` that resolves the newest published release per build. | `.github/workflows/ci.yml:31, 70`; `engine.json:3`; `scripts/sync-engine.mjs:185-191, 219-230` |

Resolution is fail-closed — `resolveLatestEngineVersion` calls `assertReleaseIsComplete` (`scripts/lib/engine-release.mjs:225-230`), and `stage-rayu-binary.mjs:184-198` verifies `SHA256SUMS` before staging. So this is **safe but not reproducible**: two builds of the same commit can bundle different engines.

---

## 3. Verified-correct (do not re-report)

These were defects in earlier audits and are fixed in the current working tree.

| Area | Evidence |
|---|---|
| IPC sender validation | `electron/main.ts:406-415` — `handleTrusted` calls `assertTrustedSender` before every listener. AST enumeration found **147** `handleTrusted` call sites, all with string-literal channel names, and **one** raw `ipcMain.handle` in the whole `electron/` tree — the one inside that wrapper. `electron/ipc-security.ts:12, 50, 68` — `isTrustedRendererUrl`, `assertTrustedSender`, `isAllowedWebviewUrl`. |
| Webview sandboxing | `electron/main.ts:2297-2326` — `will-attach-webview` deletes `preload` and forces `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`; navigation and redirect are guarded by `isAllowedWebviewUrl`; `setWindowOpenHandler` denies and only opens allowed `http(s)` externally. |
| Global status reads no longer create phantom sessions | `electron/daemon-client.ts` — `runGlobalRuntimeCommand` is separate from the session-scoped helper. |
| Turn-level fork boundary, end to end | Engine: `rayucode-v2/crates/rayucode-harness-api/src/requests.rs:122-129` (inclusive 0-based boundary). Desktop: `electron/main.ts:577-590`, `electron/daemon-client.ts:3767+` (`sessions.fork` passes `upToMessageIndex` / `upToMessageId`), `src/lib/harness-adapter.ts` (`recordTurnMessageBoundary`, `sourceEndMessageIndex`, `sourceEndMessageId`). |
| Previously dropped events are handled | `src/lib/harness-adapter.ts` handles `text_delta`, `text_replace`, `text_done`, `model_info`, `permission_mode_changed`, `config_changed`, `permission_request`, `connection_phase`, `kv_cache_miss`, `model_fallback`, `file_changes_state`, `token_usage`, `rayu_credits`, `provider_guardrail`, `error`, `turn_done`, `turn_stopped`. `src/App.tsx` handles `model_info`, `question_request`, `question_closed`. |
| Git bridge data-loss and parsing defects | `electron/git-bridge.ts` — NUL-delimited porcelain parsing with rename handling, `totalChangedFiles` plus lazy diff beyond 40 files, fail-on-dirty checkout, staged-safe discard, auto-push before `gh pr create`. Tests: `electron/__tests__/git-bridge.test.ts:76-95` (renames and literal ` -> ` names), `:134`. |
| Attachments are restored on send failure | `src/features/sessions/components/composer.tsx:1782` clears on submit; `:1790`, `:1797` restore in the failure branches. |
| Steer/queue failure handling | `src/features/execution-trace/hooks/live-trace-store.ts` — steer rejection converts the item back to a queue entry and surfaces an error. |

---

## 4. Retracted claims

Claims made in earlier audit passes that the current code does **not** support. Recorded here so they are not re-raised.

| Retracted claim | Why it is wrong |
|---|---|
| "Telegram mode is a control that does nothing." | The three tabs are setup views. `handleModeChange` only sets local `selectedTab` (`telegram-view.tsx:371-382`); real mode is derived by the bridge from link status. Only the unused `setMode` plumbing remains, which is dead code, not a broken control. |
| "Fake KPI / token-burn / endpoint / Markdown data renders in production." | Gated by `liveWebMode = !IS_TEST_ENV` (`browser-pane.tsx:186`, `:1067`); Markdown and Excel gate their queries on `IS_TEST_ENV` (`markdown-pane.tsx`, `excel-pane.tsx:120, 129-132`). |
| "The Excel pane shows a demo workbook in production." | `allowDemoFallback = IS_TEST_ENV` (`excel-pane.tsx:120`). |
| "The cloud fallback prompt advertises forbidden tools" as a security issue. | Execution is denied (`auth-bridge.ts:416-421`) and the tools are absent from `payload.tools` (`auth-bridge.ts:505-513`). The real issue is the ungated writes in §1, which is a different defect. |
| "The engine does not advertise `swarm_mutations_v1`." | It does, at `rayucode-v2/crates/rayucode-harness-api-server/src/lib.rs:927`. The earlier "zero matches" result was a bad search. VS Code's gating is correct; only Desktop's is missing (§1, P2). |
| "The Office permission gap covers six tools." | `permission_gate.rs:58-60, 81-83` already classify `read_excel`, `browser_snapshot`, `list_templates` (read-only) and `write_excel`, `create_powerpoint`, `save_template` (edit). Only `read_word`, `write_word`, `read_powerpoint` are missing. See the engine contract doc. |
| "VS Code permanently disables MCP login/logout although they are implemented." | The host returns an explicit unsupported result (`vscode/host/runtime/featureRouters.ts:5240-5248`). The inaccurate artifact is the changelog, not the gate. |
| "Git caps at 40 files / mis-parses ` -> ` / discards staged index / lies on dirty checkout." | All fixed — see §3. |
| "IPC sender validation is missing." | Fixed — see §3. |
| "Global status reads create phantom sessions." | Fixed — see §3. |
| "Fork-from-turn keeps later history." | Fixed on both clients — see §3. |
| "`model_info` / `permission_mode_changed` / `question_request` are dropped." | Fixed — see §3. |
| "Desktop swarm gating is a P1 phantom-state bug." | Downgraded to P2. No phantom state; only missing pre-flight gating. |

---

## 5. Desktop feature inventory (audit areas)

| # | Area | Verified anchors |
|---|---|---|
| A1 | Auth, onboarding, direct cloud fallback | `electron/auth-bridge.ts:386-399, 405-452, 1331-1340, 1471, 1695-1730`; `electron/main.ts:1431-1463` |
| A2 | Daemon lifecycle, engine install/update/rollback | `electron/daemon-client.ts:3767+`; `scripts/stage-rayu-binary.mjs:164-198`; `scripts/sync-engine.mjs:185-230` |
| A3 | Sessions, sidebar, external import, cache/offline | `src/lib/ipc-client.ts:5705-5760, 5819-6318`; `src/components/shell/sidebar-projects-pane.tsx` |
| A4 | Composer: model, effort, permission, slash, mentions, attachments | `src/features/sessions/components/composer.tsx:558, 741, 1782-1797`; `src/lib/ipc-client.ts:6317-6343, 6446-6459` |
| A5 | Chat trace: stream, approvals, questions, steer/queue, fork | `src/features/execution-trace/hooks/live-trace-store.ts`; `src/lib/harness-adapter.ts`; `src/App.tsx` |
| A6 | Inspector: context, files, diff, terminal, source editor | `src/features/inspector/api/inspector-api.ts:553-593, 602-613`; `src/lib/ipc-client.ts:6913-7460` |
| A7 | Previews: browser, Excel, Word, PowerPoint, Markdown, CDP | `src/lib/ipc-client.ts:7683-7766`; `src/features/previews/api/previews-api.ts:1036-1162`; `browser-pane.tsx`; `excel-pane.tsx`; `markdown-pane.tsx` |
| A8 | Swarm | `src/features/swarm/hooks/use-swarm.ts:74-94`; `src/lib/ipc-client.ts:7769+`; `packages/message-ui/src/swarm/` |
| A9 | Agents and personas | `src/lib/ipc-client.ts:11533+`; `electron/preload.cjs:430-441` |
| A10 | Automations, overnight, schedules, ambient | `src/lib/ipc-client.ts:8172+` |
| A11 | Plugins, MCP, skills, storage | `src/lib/ipc-client.ts:8673+` |
| A12 | Changes, Git, Telegram, settings | `electron/git-bridge.ts`; `src/lib/ipc-client.ts:9573+, 9779-9798, 9970+` |

---

## 6. Recommended audit order (Desktop slice)

**Wave 0 — Freeze the baseline.** Re-run the enumerations in §7 and keep them as a checked-in inventory. Any future drift is then a diff, not a re-audit.

**Wave 1 — Honesty and consent.** (1) Browser preview fabricated message; (2) Excel chat cross-context contamination and cache shape; (3) cloud-fallback ungated Office writes; (4) failure-as-authoritative reads (history, cancel, permission-mode).

**Wave 2 — Data-loss surfaces.** Office patch writers, git discard/staging, MCP/skill atomic writes and secret preservation.

**Wave 3 — Session, permission and stream correctness.** Permission ack before first send; two concurrent sessions; approval/question lifecycle; steer/queue FIFO; fork boundary; history↔live reconciliation; model-refresh cache bypass.

**Wave 4 — Engine contract and security.** Office permission classes (see the engine doc), `engine.json` pinning policy, capability advertisement vs Desktop gating, mixed old/new engine behaviour; `<webview>` / media-protocol / `openExternal` / realpath boundaries.

**Wave 5 — Permanent gates.** Wire `tests/rust-engine-acceptance.test.ts` into a script and CI; make `verify-parity.mjs` runnable; add packaged Electron smoke; refresh this repo's test matrix (see `docs/DESKTOP_FUNCTION_TEST_MATRIX.md`); add a regression test asserting no production code path returns `mock*` state.

---

## 7. Exact enumerations (2026-12-10, working tree)

Produced by AST walk of the TypeScript sources, not by grep.

### 7.1 `ipcClient` — 202 methods across 30 namespaces

Declared at `src/lib/ipc-client.ts:5819`.

| Namespace | Methods | Namespace | Methods |
|---|---:|---|---:|
| `sessions` | 13 | `native` | 8 |
| `models` | 2 | `templates` | 3 |
| `trace` | 9 | `sidebar` | 3 |
| `inspector` | 4 | `terminal` | 7 |
| `workspace` | 15 | `office` | 11 |
| `previews` | 3 | `media` | 2 |
| `swarm` | 7 | `desktop` | 1 |
| `automations` | 11 | `browser` | 6 |
| `plugins` | 16 | `app` | 1 |
| `changes` | 14 | `updater` | 7 |
| `telegram` | 9 | `fileChanges` | 3 |
| `settings` | 3 | `todos` | 1 |
| `harness` | 17 | `agents` | 5 |
| `daemon` | 4 | `notifications` | 4 |
| `auth` | 11 | `cloud` | 2 |
| | | **Total** | **202** |

### 7.2 IPC channels — 147

`handleTrusted` call sites in `electron/main.ts`: **147**, all with string-literal channel names, **147 unique**. By domain prefix:

| Prefix | Count | Prefix | Count |
|---|---:|---|---:|
| `harness` | 28 | `telegram` | 8 |
| `git` | 16 | `updater` | 6 |
| `workspace` | 12 | `terminal` | 5 |
| `office` | 11 | `browser` | 5 |
| `auth` | 10 | `agents` | 5 |
| `storage` | 9 | `daemon` | 4 |
| `extensions` | 8 | `file-changes` | 3 |
| `native` | 8 | `notifications` | 3 |
| | | `cloud` / `media` | 2 / 2 |
| | | `app` / `todos` | 1 / 1 |

### 7.3 Push events — 10 unique (12 send sites)

`rayu:desktop:artifact` · `rayu:browser:ensure-open` · `rayu:terminal:pty-data` · `rayu:terminal:pty-exit` · `rayu:harness:event` (3 sites) · `rayu:updater:state-changed` · `rayu:notifications:changed` · `rayu:daemon:status-changed` · `rayu:storage:sidebar-changed` · `rayu:auth:changed`

### 7.4 `daemonClient.invoke` operations — 26

`sessions.list` · `sessions.create` · `sessions.attach` · `sessions.fork` · `sessions.history` · `sessions.send` · `sessions.softInterrupt` · `sessions.cancelSoftInterrupts` · `sessions.cancel` · `sessions.permission` · `sessions.questionResponse` · `sessions.setPermissionMode` · `sessions.compact` · `models.runtimeInfo` · `models.list` · `models.setModel` · `models.setEffort` · `capabilities.get` · `config.get` · `config.patch` · `runtime.command` · `runtime.globalCommand` · `fileChanges.get` · `fileChanges.diff` · `fileChanges.action` · `todos.get`

Unknown methods hit `default` and return `{ ok: false, error: "Unsupported daemon invoke method: …" }` (`electron/daemon-client.ts:3895-3896`).

### 7.5 Desktop SDK tools — 12 registered

From `electron/desktop-tools.ts` (`name:` declarations): `browser_click`, `browser_navigate`, `browser_snapshot`, `browser_type`, `create_powerpoint`, `list_templates`, `read_excel`, `read_powerpoint`, `read_word`, `save_template`, `write_excel`, `write_word`.

### 7.6 Engine protocol (from `rayucode-v2` @ `d9083a0`)

| Enum | Variants (incl. `Unknown`) | Source |
|---|---:|---|
| `ApiRequest` | 59 | `crates/rayucode-harness-api/src/requests.rs` |
| `ApiEvent` | 65 | `crates/rayucode-harness-api/src/events.rs` |
| `RuntimeCommand` | 37 | `crates/rayucode-harness-api/src/runtime_commands.rs` |
| Curated slash commands | 35 | `crates/rayucode-harness-api-server/src/capabilities.rs` (`curated_commands`) |
| `PermissionMode::ALL` | 5 | `crates/rayucode-harness-api/src/requests.rs:487` |
| `API_VERSION` | `1.20` | `crates/rayucode-harness-api/src/lib.rs:67, 78` |

---

## 8. Open decisions

1. **Engine pin.** Should `engine.json` be pinned to a tag, and which? Currently `latest`. Not changed unilaterally.
2. **Engine-side fix scope.** The missing Office permission classes need an additive change in `rayucode-v2` plus an `engine.json` bump here. In scope, or audit-only?
3. **Runtime verification.** §1 P0/P1/P2 items are code-confirmed; end-to-end confirmation needs a packaged Electron run with an isolated `RAYU_HOME`. Set that up, or stay static-only?
4. **Output.** Findings-only (default), or findings plus fixes?

## 9. Assumptions

- This document records findings. No product code was changed.
- `rayucode-v2` `main` is the engine reference. If the app resolves a different release, engine-side findings must be re-checked against that tag.
