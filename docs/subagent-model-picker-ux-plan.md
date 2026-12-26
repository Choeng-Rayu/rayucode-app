# Subagent model picker: This chat and Global

**UX/UI plan for RayuCode Desktop and the VS Code extension** · 26 December 2026 · Proposed, not implemented

**Design decision for review:** Open the existing composer model picker on **Main**. When the user chooses **Subagent**, default to **This chat**, even before the first message. A new chat keeps its choice in the draft until a session exists. Only a deliberate switch to **Global** can change the default for other chats.

## 1. Problem report: VS Code only lets me change Global

> “I can’t set the subagent model only in this chat session. I can set global only.” — user report, lightly edited

**Impact:** Someone trying a different model for one conversation may change the default for unrelated work. They should never have to change Global, run a task, and remember to change it back. The original problem was also one of discovery: changing a subagent model took too many steps outside the composer.

**Expected:** Choose a model for chat A from its composer. Chat B, the global default, and the main model stay unchanged. Reopening the picker explains what A will use and why.

**Observed by the user:** Only Global was usable in VS Code. The exact build, draft versus established chat, and whether **This chat** was disabled, failed to save, or reverted after saving are unknown. This is not a confirmed Desktop defect. Treat it as a high-priority scope issue, not evidence that a global write already occurred.

### What the current code establishes

These references describe the picker-bearing working tree, not every released build. At the check, `rayucode-app` main `1d52919` lacked the picker in both clients. The feature branch `feat/composer-subagent-model-selector` contains it. The Marketplace and local 3.0.28 builds matched byte for byte in `extension.js` and `media/webview.js`. Both shipped bundles declare the session ID optional for the subagent write, and the webview sends it only when session scope and an ID are both present. This comparison covers those two files, not the entire archive. The regular local VS Code profile listed 3.0.27. Do not infer the reporter’s build from that profile.

| Evidence | Implication |
| --- | --- |
| `vscode/webview/src/features/composer/components/SessionComposer.tsx:272` and `:2273` — a supplied ID, including explicit `null`, takes precedence over the store; eligibility is `Boolean(effectiveSessionId)`. | A missing ID disables session scope. Distinguish a fresh draft from an existing chat still resolving its ID. Do not borrow a previous chat’s ID. |
| `vscode/webview/src/features/composer/components/ModelEffortPopover.tsx:977` and `:1391` — unavailable session scope selects Global and disables This chat; the explanation is a title. | This is a plausible path to the report, not a proven root cause. A disabled button’s tooltip alone is hard to discover. |
| `vscode/webview/src/features/composer/hooks/useComposerData.ts:381` and `vscode/host/runtime/featureRouters.ts:7791` — the webview attaches an ID only for a session write with an ID; the host adds `global` only for global scope. | A missing ID does **not** prove that the host converted a session request to Global. Inspect the selected scope, actual target, acknowledgement and readback separately. |
| `src/features/sessions/components/composer.tsx:583` and `:3451`; `src/features/sessions/components/model-effort-popover.tsx:555` — Desktop expects workspace mode and an agents-state session ID before enabling chat scope. | The same UX risk exists on Home and while agents state loads. Confirm the returned ID belongs to the visible chat. |
| `electron/shared/subagent-model-selection.ts:212` — the shared resolver distinguishes explicit inheritance from global fallback, and can label equal model values as Global. | Show the effective value separately from the stored rule. Equal labels alone cannot establish whether a chat is pinned. |

### Why the write target needs a second check

The disabled control and a misdirected write are **different failure modes**. The first is visible in the picker code. The second is a risk to test, not a claim about what happened to the reporter.

- **VS Code:** `vscode/host/runtime/sessionHubCore.ts:3067` can use the global endpoint for `subagent_model`. With global commands supported, a direct check of `electron/shared/runtime-commands.ts:53` returned global routing for absent and empty IDs, but not for `chat-a`. The Rust global endpoint writes configuration even without a `global` argument. Legacy fallback may instead select an active session. Reject malformed session writes **before** dispatch, regardless of daemon capabilities. Never treat the current foreground chat as proof of the original target.
- **Desktop:** `electron/agents-bridge.ts:409` requests a session check; `electron/agents-bridge.ts:182` rejects invalid IDs before routing. Keep this guard and also test a valid ID belonging to the wrong chat.
- **Protocol check:** `vscode/shared/vscodeProtocol.ts:2816` accepted `scope: "session"` with a missing, empty or whitespace-only ID. All three reached a global decision in the routing helper with global commands enabled. A valid chat ID stayed session-scoped, an explicit global request without an ID selected global routing, and an unknown scope failed validation. Require a nonblank, matching ID for session writes, and explicit global intent for global writes. Do not apply this mutation rule to status reads.
- **What the user sees:** The local 3.0.28 webview bundle contains the disabled **This chat** button and the title “Start or open a chat to set a session-only subagent model”. During triage, note whether this appears on Home or persists inside the workspace. `vscode/webview/src/App.tsx:625` supplies the active ID in the workspace; `vscode/webview/src/features/composer/components/HomePage.tsx:402` renders a Home composer without an explicit ID. Test Home with a previously active chat still in the store.
- **Evidence limits:** A controlled check passed requests through the working-tree VS Code schema, feature router and session hub with in-memory daemon substitutes. A valid chat ID targeted that chat. A session write with its ID omitted reached the global endpoint with global support, or the active chat on a legacy connection, or the first listed chat when no chat was active. Desktop’s agent manager rejected missing, empty, whitespace and synthetic `ses_draft` IDs. No real settings were written. This demonstrates a dispatch hazard, not that the UI emitted a malformed request. Existing compiled Rust tests passed for two-client state and restart, product-specific defaults, and read versus write classification. These do not reproduce a live VS Code failure.

### Triage before changing code

1. Record client/build, entry point (Home, existing chat, restored chat), whether a first message was sent, and whether the control is absent, disabled, or selectable. Use a test profile and note the original global value. Never ask for chat contents or credentials.
2. Open **model name → Subagent** on Home, then repeat in chat A after a first turn, in chat B, after switching back, and after reconnect. Capture the scope and effective summary before and after each step.
3. If disabled in an established chat, compare the visible chat, supplied ID, store ID, and loaded settings target at render time. Check the transition from missing to ready without closing the picker. If the tab is missing entirely, verify the build before debugging persistence.
4. If selectable, choose a different, allowed model. Trace the scope and redacted target from selection through the host, engine acknowledgement and fresh settings read. If A reverts, distinguish a rejected write from stale cache data or an incorrect source label. Verify B and the global value independently; do not test by changing Global in a real profile.
5. Attach the smallest failing sequence and a redacted before/after state table to the defect. Existing component tests with a supplied ID do not prove the real composer supplies it.

## 2. Proposed interaction

**One entry point, two separate questions.** The top tabs answer *whose model am I changing?* The scope control answers *where should it apply?* Do not add another permanent toolbar button. Keep main model selection, reasoning effort, permissions, and role management where they are.

### Existing chat — Desktop and wide VS Code panel

```text
Composer:  [ Main model ▾ ]   [ Effort ▾ ]                 [ Send ]
               │
               ┌─────────────────────────────────────────┐
               │  Main    [Subagent]                     │
               │  Apply to   [This chat]   Global        │
               │  Using Model B · This chat              │
               │  Only new subagents in this chat change.│
               │  [ Search models or roles…            ] │
               │  ○ Use global default         Model A   │
               │  ○ Follow main model          Model C   │
               │  Models                                 │
               │  ✓ Model B                   Provider   │
               │  ○ Model D                   Provider   │
               │  Roles                                  │
               │  ○ Reviewer                  Model E    │
               │  Manage roles…                          │
               └─────────────────────────────────────────┘
```

Illustrative names only. Populate from the real catalog and profiles. Brackets indicate the selected segment; the check marks the saved rule, not every row that resolves to the same model.

### New chat — narrow VS Code sidebar or compact Desktop

```text
┌──────────────────────────────┐
│  Main       [Subagent]       │
│  [This chat]    Global       │
│  Model B · Pending           │
│  Applies when you send your  │
│  first message.              │
│  [ Search models or roles… ] │
│  ○ Use global default        │
│    Model A                   │
│  ○ Follow main model         │
│    Model C                   │
│  ✓ Model B                   │
│    Provider                  │
└──────────────────────────────┘
```

### Core flows and copy

| Situation | User action and feedback | Effect |
| --- | --- | --- |
| Existing chat | Open model → **Subagent** → choose a model or role. Show **Saving for this chat…**, then **Using Model B · This chat**. | Three activations from the closed picker, no Settings visit. Save to A only. Close on success, return focus to the trigger and announce the result. |
| New draft | Same three actions. Show **Model B · Pending** and **Applies when you send your first message.** | Stage locally for this draft. No session creation, engine command or global change on selection. Discarding the draft discards the choice. |
| Change the default | Choose **Global**. Show **Used by chats without their own choice.** Select a row, then **Save global default** or **Cancel**. | Preview first. Only Save persists. Show **Global default saved. This chat still uses Model B.** if A has an override. Cancel, Escape or dismissal discards the preview. |
| Remove a chat override | Choose **This chat → Use global default**. Show the resolved model beside the row. | Clear A’s override. Future global changes now apply to A. Never clear Global from this view. |
| Ignore Global for this chat | Choose **This chat → Follow main model**. | A tracks its main model, even when Global is configured. It is not a reset to Global. |
| Follow main globally | Choose **Global → Follow main model → Save global default**. | Save explicit `inherit`, bypassing any hosted default. Preserve chat overrides. |
| Remove a global preference | Choose **Global → Use provider default → Save global default**. Preview the resolved model if known. | Clear the saved preference with `default`. The engine may choose a hosted default or the main model. Do not promise these are equivalent. |

On every fresh open, start with Main and reset the Subagent editing scope to This chat. Switching tabs within one open picker preserves search per tab. Switching scope never saves anything; discard uncommitted global previews on scope change. Never modify main model or effort from Subagent. Show a small, accessible indicator on the closed trigger for a chat override or pending choice; its accessible description names the model and scope. Keep the main model name visible.

**Why this approach:** Merely enabling This chat without a target risks writing to the wrong conversation. Requiring a first message leaves the first task unprotected. A draft-local choice costs more integration work but lets the first subagent use the requested model. A second toolbar picker would consume scarce sidebar width without settling scope.

## 3. State and persistence contract

| State | This chat behavior | Safety rule |
| --- | --- | --- |
| Unsaved draft | Selectable; retain the rule alongside that draft’s prompt and attachments. | Use a distinct draft identity per composer/project. Never key all windows by one Home placeholder. No durable global preference. |
| Existing chat loading | Keep This chat selected. Show **Connecting to this chat…** and temporarily disable writes. | Missing ID alone does not mean new draft. Do not switch to Global or show the prior chat’s selection. |
| Live and matched | Show actual rule and effective model. Enable valid choices. | Capture target ID at activation. Reject a session write with an absent or mismatched target in both client and host. |
| First send | Create session, bind draft to returned ID, apply pending choice, wait for acknowledgement, then submit the first prompt. | If creation fails, keep the draft. If applying fails, retain the created session and prompt; **Retry** must not create a second session or send twice. Offer **Use default and send** only as an explicit alternative. |
| Saving or switching chats | Disable duplicate saves. A late response for A updates A only. | On navigation, reset the view for B, not the target of A’s in-flight write. Never replay a stale save against the currently focused chat. |
| Offline, read-only or unresolved | Show last confirmed state with **Can’t update this chat. Reconnect or retry.** Provide Retry where supported. | No automatic global fallback. Never claim a save succeeded or silently queue a write for another session. |
| Locked, unavailable or removed model | Keep the current value legible; explain access or availability. Show an allowed alternative, not an automatic replacement. | An access request is not selection. Revalidate before applying a pending draft choice. Preserve prompt and attachments on rejection. |

**Rule resolution:** For a normal launch without a separate explicit spawn choice, a chat rule takes precedence over Global. Chat `inherit` explicitly follows main. Chat `default` removes the chat rule, revealing Global. If Global is unset, the engine may apply an eligible Rayu hosted default for that client before falling back to main. A global `inherit` deliberately skips that hosted default. Show **Provider default** or **Following main** according to the actual decision, not a guessed value.

**Engine references** (relative to `rayucode-v2`): `crates/rayucode-app-core/src/server/runtime_commands.rs:460` and `:2511` distinguish session and global writes; `:3327` exposes `effective_model`, `source`, `source_label` and `overrides`. `crates/rayucode-app-core/src/server/spawn_policy.rs:48` defines reset and `crates/rayucode-app-core/src/server/spawn_model_selection.rs:522` establishes precedence. Pass the engine’s decision through the client adapters where available. Verify exact reset payloads against the active engine before shipping. Distinguish an explicit pin equal to Global from an unset rule by reading stored override metadata, not by comparing names. If the host exposes only the resolved value, show **Using Model A** without guessing its source until the contract is extended. Do not promise persistence after a session is destroyed; refresh authoritative state when resuming an existing session.

**Scope is not execution history.** Changes affect subsequent subagent launches, not work already running. Preserve existing role-specific behavior and show the resolved role model when available. If a role cannot be resolved, do not silently substitute the main model.

## 4. Visual and accessibility specification

- Follow [Desktop design](../DESIGN.md) and [VS Code design](../vscode/VSCODE_DESIGN.md). Reuse each client’s popover, segmented controls, icons, search field, semantic surface/accent/border tokens and focus styles. No new palette or separate theme system.
- Anchor to the existing model trigger. Prefer above the composer; flip or constrain to the visible viewport. Target 360–400 logical pixels when space permits, otherwise use available width with 8-pixel side gutters. In a narrow panel, stack provider labels below names and wrap helper text. No horizontal scrolling or clipped actions.
- Keep tabs, scope, summary and search visible while the list scrolls. Pin the global confirmation actions within the panel. At low height or high zoom, let the whole panel scroll rather than hiding an action. Avoid nested scroll traps. Test 280, 320 and 400-pixel sidebars and a full Desktop window at 100% and 200% zoom.
- Use a keyboard-operable tablist for Main/Subagent and a labelled single-choice group for scope. Arrow keys move between peers; Tab moves between groups; Enter/Space activates. Escape dismisses without applying a preview and restores focus. Keep search input typing separate from list navigation.
- Provide visible focus, selected text plus a check, accessible names for truncated values, and inline explanations instead of hover-only titles. Announce pending/success politely and failures immediately. Respect reduced motion and VS Code high contrast. Target WCAG 2.2 AA: 4.5:1 normal text, 3:1 essential control boundaries and at least 24×24 CSS-pixel pointer targets.

## 5. Delivery sequence for both clients

1. **Reproduce and establish the baseline.** Compare actual shipped code, the selector branch and latest main. Preserve newer model access, effort and session-isolation changes. Add a failing integration case for the observed VS Code entry point before changing its wiring. Do not assume merging the branch fixes it.
2. **Agree on a shared contract.** Extend `electron/shared/subagent-model-selection.ts` and its tests for rule/source display and draft versus loading distinctions. Share pure decisions, not platform state stores. Validate global reset, explicit inherit, stored override visibility and first-turn ordering with the engine. If creation and submission cannot be separated, require an atomic create-with-preferences path before offering draft selection; never race the first prompt.
3. **Integrate VS Code.** Trace Home and restored chats through `SessionComposer`, `useComposerData`, the webview protocol, `featureRouters` and `sessionHubCore`. Validate session targets at the RPC boundary. Bind the staged choice before the first send, invalidate the correct settings queries and read back A’s value.
4. **Integrate Desktop.** Use `composer.tsx`, `model-effort-popover.tsx`, `use-agents.ts` and the existing IPC path. Match workspace and agents-state IDs; carry the draft choice through session creation. Refresh scoped state after acknowledgement. Keep the main model fallback isolated.
5. **Validate and release together.** Use the same interaction matrix below on each client. Review narrow/wide screenshots and keyboard recordings. Build from a known, reviewed revision. Test an isolated VSIX and a packaged Desktop build against the intended engine. Record source commit, engine version, artifact version and results. Do not reuse an already published extension version. If draft support is blocked, retain a visible explanation and block unsafe writes; do not call the full plan complete.

## 6. Acceptance tests and sign-off

Use three distinct supported models: Global **A**, desired subagent **B**, main **C**. Use two disposable chats and separate drafts. Check engine readback and the model used by a new test subagent, not just the selected row. Repeat on Desktop and VS Code unless noted.

| ID | Exercise | Pass condition |
| --- | --- | --- |
| P1 | From chat 1’s closed composer choose Subagent → B. Reopen, switch to chat 2 and return. | At most three activations. Chat 1 uses B; chat 2 and Global remain A; main remains C. No global mutation. |
| P2 | Pick B before the first message, open another draft, then send the original draft. | Other draft unchanged. No early write. Exactly one session created, B acknowledged before first turn, first subagent uses B. |
| P3 | Delay session identity on restore, then resolve it. Repeat with a stale previous ID. | No accidental Global selection or stale write. This chat becomes usable without reopening. |
| P4 | Force create failure, save failure, timeout, reconnect and double-click Retry. | No duplicate submission, no success on failure, no lost input, no fallback write. After ambiguous timeout, read back before retry. |
| P5 | Choose Use global default, then Follow main model; change Global in the test profile. | First rule tracks Global, second tracks C. A chat pinned to the former global value stays pinned if supported; otherwise record a contract gap. |
| P6 | Preview Global, cancel, repeat and confirm. Keep another chat explicitly overridden. | Cancel sends nothing. Confirm updates only the global default; the override and main model remain untouched. |
| P7 | Switch chats while saving. Reload the client and resume the same live session. | Late response appears only in its original chat; refreshed UI matches the engine, not cached guesses. |
| P8 | Search a role, select it, try a locked or removed model and an empty catalog. | Valid role applies to the chosen scope. Other cases explain the restriction, preserve the last confirmed selection and offer recovery. |
| P9 | Keyboard-only and screen reader; narrow VS Code, Desktop, light/dark/high contrast, 200% zoom. | Scope and status are spoken, focus returns, all actions remain reachable, no clipped or color-only state. |
| P10 | Install clean artifacts and repeat P1–P3 with a real session, including VS Code Home and restored chat. | Record build IDs, target/scope traces and before/after readback. A component mock or bundle string alone is not release evidence. |
| P11 | Send a session-scoped test request with absent, empty, whitespace and stale IDs. Repeat with global-command support, then simulate a legacy connection with an unrelated active chat and again with only a listed chat. | Reject before dispatch. Zero global calls, no borrowed active chat, no newly created session and no change in either chat. |
| P12 | With a hosted default distinct from main, compare Global → Use provider default with Global → Follow main model. Repeat without a hosted default. | Reset reveals the eligible hosted model or main. Explicit inheritance always follows main. Match each client’s status and new subagent route, even when Desktop and VS Code have different defaults. |

**Usability check:** Ask someone unfamiliar with the picker to “use B for subagents in this chat only, then tell me what the next chat will use.” Repeat before a first message. Record activations, wrong-scope attempts and their predicted effective model without coaching. Success means they can complete both tasks from the composer and correctly predict the next chat, with zero unintended global changes.

**Ready for implementation review when:** the team agrees on draft staging, an explicit Global save, and the first-send failure policy. **Ready to ship when:** the reported VS Code path is reproduced or bounded with documented evidence, P1–P12 pass on the target builds, and neither client can silently turn chat intent into a global change.
