# Handoff: engine permission classes for Desktop Office tools

**From:** Desktop Office rendering work in `rayucode-app` (commits `9da7633`..`1d4e027`).
**To:** whoever owns `rayucode-v2` engine changes.
**Status:** not started in the engine. The Desktop side is done and works without it, but with the wrong permission behavior described below.

## Why

Desktop registers its Office and browser tools as SDK custom tools
(`client.configureTools(sessionId, { custom: desktopTools })`,
`electron/daemon-client.ts`). The engine forwards each call back to Desktop and
only decides whether the tool is visible and whether to prompt. Names missing
from `classify_exact` fall back to `Command`:

| Tool | Today (fallback) | Effect | Wanted |
| --- | --- | --- | --- |
| `read_word` | Command | Hidden in Plan mode, prompts in Ask mode | ReadOnly / `safe` |
| `read_powerpoint` (new in `1d4e027`) | Command | Same as above | ReadOnly / `safe` |
| `list_templates` | Command | Same as above | ReadOnly / `safe` |
| `write_word` | Command | Prompts every time in AcceptEdits, unlike `write_excel` | Edit / `bounded` |
| `browser_snapshot` | ReadOnly in `permission_gate.rs`, but `confirm` in `translate.rs` | Prompts in the harness API | `safe` in `translate.rs` |

## Change (additive, no protocol change)

1. `crates/rayucode-app-core/src/tool/permission_gate.rs`
   - ReadOnly arm (next to `"read_excel" | "browser_snapshot"`, around line 57): add `"read_word"`, `"read_powerpoint"`, `"list_templates"`.
   - Edit arm (next to `"write_excel" | "create_powerpoint"`, around line 80): add `"write_word"`.
   - Extend the name lists in the tests near lines 780 and 802, and add:
     - `assert!(!is_tool_hidden_for_mode(PermissionMode::Plan, "read_word"))`
     - `assert!(!is_tool_hidden_for_mode(PermissionMode::Plan, "read_powerpoint"))`
     - `assert!(is_tool_hidden_for_mode(PermissionMode::Plan, "write_word"))`
     - `assert_eq!(classify_tool("write_word"), ToolPermissionClass::Edit)`
2. `crates/rayucode-harness-api-server/src/translate.rs` `infer_permission_risk_tier` (around line 1866)
   - `safe`: add `read_word`, `read_powerpoint`, `list_templates`, `browser_snapshot`.
   - `bounded`: add `write_word`.
   - Test: `read_word` gives `Some("safe")`, `write_word` gives `Some("bounded")`.

Verify with `cargo test -p rayucode-app-core permission_gate` and
`cargo test -p rayucode-harness-api-server`.

## Contract checklist (`docs/ECOSYSTEM.md`)

- Products: Desktop (Office tools change permission behavior). CLI/TUI and VS Code do not register these tools, so they see no change.
- Protocol: no new fields, no `API_VERSION_MINOR` bump.
- Follow-up: after the next engine release, bump `engine.json` in `rayucode-app` (pinned to `v3.0.13` today).
