# RayuCode for VS Code — QA Audit (verified findings)

- **Date:** 2026-12-10
- **Method:** Read-only static trace of `rayucode-app` @ branch `dev` and `rayucode-v2` @ `main` (`d9083a0`). No source files were modified to produce this document.
- **Scope:** Extension host (`vscode/host/`), webview (`vscode/webview/src/`), typed RPC contract (`vscode/shared/vscodeProtocol.ts`), build and test scripts (`vscode/scripts/`, `vscode/package.json`).
- **Companion documents:**
  - Desktop: [`docs/QA_AUDIT_DESKTOP_2026-12-10.md`](../../docs/QA_AUDIT_DESKTOP_2026-12-10.md)
  - Engine contract: `rayucode-v2/docs/audits/QA_AUDIT_ENGINE_CONTRACT_2026-12-10.md`

## Limits on every claim in this document

1. **`engine.json` is not pinned.** It reads `"version": "latest"` (`engine.json:3`). Engine-side findings are verified against `rayucode-v2` `main` `d9083a0`, not against the release the extension resolves.
2. **No packaged VSIX or GUI automation was run.** Every finding is code-confirmed. Items marked *needs runtime* require a packaged extension run.
3. **Counts are exact.** The RPC count below was produced by an AST walk of `RpcContractSchemas` (TypeScript compiler API), not by a capped grep. An earlier pass reported "≈200" from a grep capped at 200 regions; that figure was a lower bound, not a count.
4. **The repo has uncommitted work.** `git status` on `dev` showed 34 changed paths at audit time, including `vscode/shared/vscodeProtocol.ts`, `vscode/host/runtime/featureRouters.ts`, `vscode/webview/src/lib/operation-result.ts`, and `vscode/docs/VSCODE_RPC_TEST_MATRIX.md`. All line numbers were re-verified against the **working tree**.

---

## 1. Confirmed defects

### P2 — The RPC test matrix is missing 11 declared methods

An AST enumeration of `RpcContractSchemas` (`vscode/shared/vscodeProtocol.ts:1593-3004`) yields exactly **200** methods. `vscode/docs/VSCODE_RPC_TEST_MATRIX.md` contains exactly **189** rows covering **189** unique methods. The diff is **11 methods declared in the contract and handled by the host, with no matrix row**:

| Method | Protocol line | Host handler | Webview call site (non-test) |
|---|---:|---|---|
| `workspace.resolveDroppedReferences` | 1703 | `featureRouters.ts:3393` | `features/composer/components/SessionComposer.tsx:1297` |
| `workspace.importDroppedFiles` | 1707 | `featureRouters.ts:3394` | `SessionComposer.tsx:1329` |
| `sessions.runSlashRequest` | 1825 | `featureRouters.ts:3601` | `SessionComposer.tsx:961` |
| `swarm.broadcast` | 2014 | `featureRouters.ts:4229` | `features/swarm/hooks/useSwarm.ts:472` |
| `plugins.skills.toggle` | 2332 | `featureRouters.ts:5479` | `features/plugins/hooks/usePlugins.ts:1348` |
| `settings.account.getModelAccessDetail` | 2622 | `featureRouters.ts:6506` | `features/composer/components/ModelAccessModal.tsx:73` |
| `settings.account.acceptModelPolicy` | 2626 | `featureRouters.ts:6515` | `ModelAccessModal.tsx:163` |
| `settings.account.cancelModelAccessRequest` | 2634 | `featureRouters.ts:6526` | `ModelAccessModal.tsx:205` |
| `notifications.list` | 2671 | `featureRouters.ts:6600` | `features/shell/components/NotificationsBell.tsx:75`, `PopMessagesModal.tsx:193` |
| `notifications.refresh` | 2675 | `featureRouters.ts:6609` | `NotificationsBell.tsx:94` |
| `notifications.markSeen` | 2679 | `featureRouters.ts:6618` | `NotificationsBell.tsx:106`, `PopMessagesModal.tsx:148` |

All 11 have a live React caller, so none is host-only. No matrix row references a method absent from the contract, and there are no duplicate rows or duplicate protocol keys.

Because of this, `vscode/docs/VSCODE_RUST_ENGINE_AUDIT.md` is now wrong in three places: `:3` and `:306` claim "189 typed RPCs … zero `Fixture pending`", and `:15` states "Typed webview-to-host RPC methods | 189". The true contract size is 200.

### P2 — Two methods are permanently disabled although the host implements them

`permanentlyUnavailableMethods` (`operation-result.ts:6-24`) is meant to mirror host stubs. Two entries do not:

**`settings.voice.update`** — fully implemented, permanently disabled.

| Evidence | Detail |
|---|---|
| `operation-result.ts:23` | Listed in `permanentlyUnavailableMethods`, so `operationAvailable` returns `false` in any VS Code webview (`:44-45`). |
| `featureRouters.ts:7425-7446` | A complete implementation: reads `rayucode.settings.voice` from global state, merges `enabled` / `deviceId` / `noiseSuppression` / `autoSendOnSilence`, persists via `deps.updateGlobalState`, returns the updated `VoiceStatusView`. No unsupported branch. |
| `shared/vscodeProtocol.ts` | The contract declares the full params and `VoiceStatusViewSchema` result. |
| `FeaturesVoiceSection.tsx:145, 374, 391, 403, 423, 452, 471` | `canUpdateVoice = useOperationAvailable("settings.voice.update")` disables four controls and hides the section unless `voice.supported` is separately true. |
| `VoiceMicButton.tsx:60, 66-72` | `hostAllowsVoice` is a required term in `hostSupportsVoice`, so the composer mic is unavailable. |

The control is dead in the packaged extension. It is *currently* masked because `DEFAULT_VOICE_STATUS.supported` is `false` (`featureRouters.ts:2232-2239`) and nothing sets it true for voice — the `supported: true` hits at `:7636` and `:7666` are in a different handler. So the practical symptom is that voice dictation is unreachable, and the reason recorded in the matrix ("Gate dictation until actual start, transcript and stop are wired") no longer matches the code: the settings write is wired.

**`plugins.mcp.oauth`** — a working `status` action is disabled with the unsupported ones.

| Evidence | Detail |
|---|---|
| `operation-result.ts:11` | Listed in `permanentlyUnavailableMethods`. |
| `featureRouters.ts:5250-5265` | `action === "status"` is implemented: calls `plugins.mcp.list`, finds the server, returns `{ ok: true, authenticated: Boolean(server?.oauthAuthenticated) }`. Only `login` / `logout` return unsupported. |
| `shared/vscodeProtocol.ts` | Params are `{ id, action: "status" \| "login" \| "logout" }`. |

**Currently unreachable, so no live impact.** No UI reads the gate for this method (`useOperationAvailable("plugins.mcp.oauth")` has no call site), and the only caller — `oauthMutation` in `usePlugins.ts:1146-1170`, invoked from `McpConnectorsTab.tsx:635` — only ever passes `login` or `logout` (`:635-640`). The gate is therefore inert today, but it would block the `status` action if anyone wired it.

**Both are documentation-and-gating drift, not crashes.** Recorded so the next person does not "fix" the host stub that does not exist.

### P2 — Every handler line link in the matrix is stale

All **189** rows link to `../host/runtime/featureRouters.ts#L<n>`. A script resolved each link against the working tree and compared it with the line where that method is actually declared:

| Measure | Value |
|---|---:|
| Rows with a line link | 189 |
| Link points at the method declaration | **0** |
| Link points at a different line | **189** |
| Method not found as a handler key | 0 |

The offset is not uniform — it ranges from 28 to 2,213 lines, median 1,672 — so the links cannot be repaired with a single shift. Example: row 1 `daemon.status` claims `L1990`, which is now `sessionId?: string,`; the handler is at `L3200`.

Every link was accurate when the matrix was written and has drifted as `featureRouters.ts` grew. **This is the single largest correctness problem in the matrix:** a reader following any link lands on unrelated code. The 11 new rows in §1 use verified line numbers.

### P2 — The changelog claims MCP OAuth login/logout was wired; the host returns unsupported

| Evidence | Detail |
|---|---|
| `vscode/CHANGELOG.md:59` (release 3.0.14, "Fixed") | *"wired the real engine capabilities behind them, including MCP OAuth login/logout, Wake All, exact turn-level fork, self-dev build/reload, and all nine lifecycle hooks"* |
| `vscode/host/runtime/featureRouters.ts:5240-5248` | `"plugins.mcp.login"` → `{ ok: false, message: "MCP OAuth login via runtime_command is not supported yet; run \`rayu mcp login\` in the terminal." }`; `"plugins.mcp.logout"` → the equivalent for logout. |
| `vscode/webview/src/lib/operation-result.ts:9-10` | Both methods are in `permanentlyUnavailableMethods`, so the UI control is correctly disabled. |

**The gating is correct; the changelog is not.** The other claims in that sentence (turn-level fork, self-dev) are verifiable and hold. Recorded so the release note is corrected rather than the code.

### P2 — `popMessagesManager.test.ts` exists but never runs

| Evidence | Detail |
|---|---|
| `vscode/test/popMessagesManager.test.ts` | Present (6,379 bytes). |
| `vscode/scripts/run-host-tests.mjs:14-23` | The non-live entry list is `binaryInstaller`, `featureRouters`, `harnessSession`, `rayuHostAuthManager`, `reversePatch`, `securityHardening`, `sessionHub`, `workbenchPlacement`. `popMessagesManager.test.ts` is **not** listed. |
| `vscode/package.json:9, 12` | `test:host` runs `node scripts/run-host-tests.mjs`; `test` is `test:host && test:webview`. |

The manager itself is not orphaned — it is imported by `vscode/host/harnessExtension.ts:16` and instantiated at `:179`, with `changed` / `newUnseen` listeners at `:286` and `:296`. The three `notifications.*` RPCs above depend on it, which makes the missing test entry more consequential: the only test for the notification manager is dead code.

### P2 — The live-engine contract suite is not in CI

| Evidence | Detail |
|---|---|
| `vscode/package.json:10` | `"test:live-rust": "node scripts/run-host-tests.mjs --live-rust"`. |
| `vscode/package.json:12` | `"test"` does not include it. |
| `vscode/scripts/run-host-tests.mjs:11-13` | `--live-rust` **replaces** the entry list with `["test/liveRustContract.test.ts"]`, so it never runs alongside the other host suites. |
| `.github/workflows/ci.yml:89-93` | The VS Code job runs `pnpm verify:vscode`, `pnpm package:vscode`, `pnpm test:release-scripts`. None invokes `test:live-rust`. |

`vscode/test/liveRustContract.test.ts:160-177` resolves a self-dev binary from several candidate paths and initialises two Git worktrees, so the suite is runnable — it is simply not wired.

### P3 — Panel CSP allows any HTTPS image

`vscode/host/panel/workspacePanelManager.ts:1211-1218`:

```
default-src 'none';
script-src 'nonce-${nonce}' ${webview.cspSource};
style-src ${webview.cspSource} 'unsafe-inline';
font-src ${webview.cspSource};
img-src ${webview.cspSource} data: https:;
connect-src 'none'
```

`img-src … https:` permits an image load from any HTTPS origin, which is a remote-beacon surface if any rendered content can carry an attacker-controlled image URL. `style-src 'unsafe-inline'` is required by the token system. Everything else matches the documented design: a fresh 18-byte nonce per render (`:1199`), a nonce meta tag (`:1225`), and nonced bootstrap and module scripts (`:1232-1236`).

### P3 — `@types/vscode` is older than `engines.vscode` (already documented)

`vscode/extension.manifest.json:23-24` requires `^1.106.0`; `vscode/package.json:56` pins `@types/vscode` to `1.101.0`. This is already recorded as a deliberate tradeoff with runtime-guarded shell-integration APIs at `vscode/docs/VSCODE_RUST_ENGINE_AUDIT.md:304`. Listed here for completeness, not as a new finding.

---

## 2. Verified-correct (do not re-report)

| Area | Evidence |
|---|---|
| Panel CSP is present and nonce-based | `workspacePanelManager.ts:1199, 1211-1218, 1224-1236` — random nonce, `default-src 'none'`, `connect-src 'none'`. |
| Swarm mutation gating is correct | The engine advertises `swarm_mutations_v1` at `rayucode-v2/crates/rayucode-harness-api-server/src/lib.rs:927`, inside a block filtered by `runtime_commands_supported` (`:938`). The host gates on it at `featureRouters.ts:3971, 3992, 4094, 4125, 4146, 4230, 4273, 4313`; the webview gates the same methods at `webview/src/lib/operation-result.ts:26-37`. **An earlier audit pass claimed this string did not exist in the engine — that was a bad search and is retracted.** |
| `permanentlyUnavailableMethods` matches host behaviour for 15 of 17 entries | `operation-result.ts:6-24` lists exactly **17** methods. **15** correspond to a host stub returning an explicit unsupported result — `automations.overnight.pause` / `runNow` (`featureRouters.ts:4500-4509`), `plugins.mcp.login` / `logout` (`:5240-5249`), `plugins.skills.run` (`:5490-5494`), `plugins.memory.remember` / `forget` / `tag` / `link` (`:5584-5618`), `plugins.workspace.trigger` (`:5640-5643`), `remote.cloud.moveToCloud` / `returnLocal` / `attach` / `syncEnv` (`:6303-6318`), `settings.feedback.submit` (`:7578-7581`). The remaining **2** do not — see the defect below. |
| Capability-gated schedules | `operation-result.ts:35-36` gates `automations.schedules.toggle` / `runNow` on `schedules_cron_v1`, advertised at `lib.rs:930`. |
| Turn-level fork boundary | `featureRouters.ts:3631-3655` handles `upToMessageIndex` / `upToMessageId` with an `atTurnId` fallback. |
| Live-engine test harness is runnable | `test/liveRustContract.test.ts:160-177` resolves `target/selfdev/rayu` and sibling engine paths; `:178-182` initialises two worktrees. |
| Cross-feature deep imports are linted | `vscode/scripts/lint-design.mjs` rule 6 enforces `@/features/<name>` barrel-only imports; rule 1 forbids raw hex; rule 4 forbids UI emoji. |

---

## 3. Needs runtime verification

1. **Packaged VSIX smoke.** No CI step installs the built VSIX into a VS Code instance and exercises a session.
2. **`connect-src 'none'` vs host-side fetching.** The webview cannot fetch, so any network access must go through host RPC. Confirm no webview code path attempts a direct request (a grep for `fetch(` / `XMLHttpRequest` / `new Image` across `vscode/webview/src` returned only React Query `refetch()` calls and a QR-matrix helper).
3. **Capability handshake against an older engine.** Verify the disabled-control state for `swarm_mutations_v1` and `schedules_cron_v1` against an engine that lacks them.

---

## 4. Retracted claims

| Retracted claim | Why it is wrong |
|---|---|
| "VS Code permanently disables MCP login/logout although they are implemented." | The host returns an explicit unsupported result (`featureRouters.ts:5240-5249`). The inaccurate artifact is `CHANGELOG.md:59`. Note that two *other* entries in the same set are wrongly disabled — see §1. |
| "The engine does not advertise `swarm_mutations_v1`, so all VS Code swarm mutations can never unlock." | The engine advertises it (`lib.rs:927`). VS Code's gating is correct. The gap is on the Desktop side. |
| "VS Code has exactly ~200 RPCs." | "≈200" came from a grep capped at 200 regions. The exact AST count is **200**, and the matrix has **189** rows. |
| "`popMessagesManager` is orphaned code." | It is imported and used by `host/harnessExtension.ts:16, 179, 286, 296`. Only its test is unwired. |
| "The extension requires `^1.106.0` but is unverified against it." | Already documented as a known tradeoff at `VSCODE_RUST_ENGINE_AUDIT.md:304`. |
| "Every `permanentlyUnavailableMethods` entry mirrors a host stub." | 15 of 17 do. `settings.voice.update` and `plugins.mcp.oauth` do not — see §1. |
| "The matrix's handler links are usable." | All 189 point at the wrong line — see §1. |

---

## 5. VS Code feature inventory (audit areas)

| # | Area | Verified anchors |
|---|---|---|
| B1 | Engine bridge, install, reconnect | `host/runtime/featureRouters.ts` (`daemon.*` handlers); `test/binaryInstaller.test.ts`; `test/liveRustContract.test.ts:160-177` |
| B2 | Session hub, streaming, history reconciliation | `host/runtime/sessionHub.ts`; `test/sessionHub.test.ts`; `test/harnessSession.test.ts` |
| B3 | Typed RPC contract and router parity | `shared/vscodeProtocol.ts:1593-3004`; `docs/VSCODE_RPC_TEST_MATRIX.md` |
| B4 | Composer and chat (shared message UI) | `webview/src/features/composer/components/SessionComposer.tsx`; `ModelAccessModal.tsx` |
| B5 | Editor, Git, reverse-patch bridges | `test/reversePatch.test.ts`; `test/workbenchPlacement.test.ts` |
| B6 | Panel lifecycle and CSP | `host/panel/workspacePanelManager.ts:1199, 1211-1236` |
| B7 | Background processes | `webview/src/features/` background dock and drawer |
| B8 | Swarm and automations capability gating | `featureRouters.ts:3971-4317`; `webview/src/lib/operation-result.ts:26-37` |
| B9 | Plugins, remote, settings, auth | `host/auth/rayuHostAuthManager.ts`; `host/notifications/popMessagesManager.ts`; `webview/src/features/plugins/hooks/usePlugins.ts` |
| B10 | Manifest, build, package, release | `extension.manifest.json:5, 23-24`; `vscode/package.json:5-16, 56`; `scripts/run-host-tests.mjs` |

---

## 6. Recommended audit order (VS Code slice)

**Wave 0 — Freeze the baseline.** Check in the 200-method contract list and the 189-row matrix as a machine-readable pair, so drift becomes a diff. The enumeration script used for this document is an AST walk of `RpcContractSchemas`; it should become a test.

**Wave 1 — Contract honesty.** (1) Add the 11 missing matrix rows, repair all 189 stale handler links, and correct the three false counts in `VSCODE_RUST_ENGINE_AUDIT.md`; (2) correct `CHANGELOG.md:59`; (3) reconcile `permanentlyUnavailableMethods` with the host — `settings.voice.update` and `plugins.mcp.oauth` are the two that disagree.

**Wave 2 — Test wiring.** Add `popMessagesManager.test.ts` to `run-host-tests.mjs`; decide whether `test:live-rust` joins CI or stays a manual gate, and make that explicit in the workflow.

**Wave 3 — Session, permission and stream correctness.** Shared `message-ui` first, then: permission ack before first send, two concurrent sessions, approval/question lifecycle, steer/queue FIFO, fork boundary, history↔live reconciliation.

**Wave 4 — Security boundaries.** `img-src https:` scope, binary containment, `connect-src 'none'` enforcement, native workbench actions.

**Wave 5 — Permanent gates.** Packaged VSIX smoke in CI; a test that fails when a declared RPC has no matrix row.

---

## 7. Exact enumeration (2026-12-10, working tree)

`RpcContractSchemas` (`vscode/shared/vscodeProtocol.ts:1593-3004`) — **200** methods, no duplicates:

| Prefix | Methods | Prefix | Methods |
|---|---:|---|---:|
| `settings` | 39 | `changes` | 13 |
| `plugins` | 27 | `swarm` | 13 |
| `sessions` | 25 | `daemon` | 8 |
| `automations` | 21 | `background` | 6 |
| `workspace` | 19 | `inspector` | 6 |
| `remote` | 17 | `notifications` | 3 |
| | | `config` | 2 |
| | | `capabilities` | 1 |
| | | **Total** | **200** |

Matrix: **189** rows, **189** unique methods, **11** contract methods missing (see §1), **0** stale rows, **0** duplicates.

---

## 8. Open decisions

1. **Live-engine gate.** Should `test:live-rust` run in CI, or remain a manual pre-release gate? It currently replaces the other host suites rather than adding to them.
2. **Changelog correction.** Amend the 3.0.14 release note for the MCP OAuth claim, or add a correction entry in the next release?
3. **Runtime verification.** Set up a packaged VSIX run with an isolated engine, or stay static-only?

## 9. Assumptions

- This document records findings. No product code was changed.
- The 189 matrix rows that do match the contract were not individually re-verified for handler-line accuracy in this pass — that check was done in aggregate and found all 189 links stale (§1). The 11 missing methods and the totals were established exactly. Repairing the links is Wave 1 work.
