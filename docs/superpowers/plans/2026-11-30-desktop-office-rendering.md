# Desktop Office Rendering (Word / PowerPoint / Excel) Fix Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /subagent-driven-development (recommended) or /executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Desktop-only Word, PowerPoint and Excel preview panes render real Office files faithfully, save them without losing data, and stay in step with the Rust engine's tool contract.

**Architecture:** Rendering lives in Desktop-only code: `electron/office-bridge.ts` (Node OOXML read/write), `electron/desktop-tools.ts` (SDK custom tools registered with the engine through `configureTools`), IPC in `electron/main.ts` and `electron/preload.cjs`, and the panes in `src/features/previews/components/{word,slide,excel}-pane.tsx`. None of this is shared with VS Code or `packages/ui`. The engine (`rayucode-v2`) only classifies the tools for permissions (`permission_gate.rs`, `translate.rs`).

**Tech Stack:** Electron, React 19, TypeScript, ExcelJS, PptxGenJS, hand-rolled OOXML zip reader, Vitest. Engine: Rust.

**Spec:** this audit (section "Findings" below). Evidence comes from a probe run on 2026-11-30 against real files made with LibreOffice and ExcelJS.

## Status (2026-12-01)

Desktop work is done. The engine change (Task 6) is handed off: see `2026-12-01-engine-office-permissions-handoff.md`.

| Finding | Fixed in | How |
| --- | --- | --- |
| E1-E5 Excel data loss | `9da7633` | Reader resolves shared formulas and returns cell types and merges. Save diffs against the file and patches only changed `<c>` elements (`electron/office-excel-patch.ts`). Charts, rows past the read window and other sheets stay byte-identical. |
| E6 Excel mock edits, conflicts | `b5882e0` | Pane edits go to the real file on Save. `expectedMtimeMs` returns a conflict, and the pane shows Reload / Overwrite. Merged non-master cells are read-only. |
| E7 Legacy formats | `9da7633` | `assertOoxmlZip` explains `.xls` / `.doc` / `.ppt` instead of zip errors. |
| W1 Word rebuild | `d73b025`, `b32e303` | Existing `.docx` saves splice the body in place (`electron/office-word-patch.ts`). Styles, headers, footers, `sectPr`, media and unmodelled elements are kept. New rIds, docPr ids, numIds and missing style IDs are added without collisions. The pane detects conflicts. |
| P1 PowerPoint rebuild | `fb3d2e4` | Text edits patch the source shapes in place (`electron/office-pptx-patch.ts`), keeping the theme and layouts. Structural edits on external decks go to `<name>.rayu.pptx`. "Open in PowerPoint" opens an unedited file without rewriting it. |
| C1 No `read_powerpoint` | `1d4e027` | New Desktop tool. Its permission class waits on the engine handoff. |

Deviations from the task text below:
- Task 2 kept the existing `writeExcel` channel with `expectedMtimeMs` instead of adding a `patch-excel` IPC channel. The IPC channel count stays at 127.
- Task 4 patches PowerPoint text in place, so text edits to an external deck keep the original file. Only structural edits create the `.rayu.pptx` copy. The pane notice says this.
- LibreOffice round-trip tests run each conversion with its own profile (`electron/__tests__/soffice.ts`), so parallel test files do not collide.

Open items:
- Task 6 (engine) and the `engine.json` bump after that release.
- Task 8 manual check in `pnpm dev`, still to do.

## Findings (audit evidence)

Baseline: `electron/__tests__/office-bridge.test.ts` and `src/features/previews/__tests__/*` pass (33 tests). These tests only cover files RayuCode itself writes.

What works (verified with real files):
- Word read: headings, bold/italic runs, hyperlinks, ordered and unordered lists, tables, alignment, Khmer and emoji text.
- Word save round-trip is stable over 2 saves for that content.
- PowerPoint create and read, including a deck re-saved by LibreOffice: titles, subtitle, bullets, speaker notes, 16:9 ratio.
- Excel read of `.xlsx` and `.csv`: values, simple formulas, `#REF!`/`#DIV/0!`, percent stays `0.15`, Unicode.
- Missing-file and native-open paths return errors instead of creating demo files.

What is broken:
- **E1 Shared formulas lost on read.** A cell with `sharedFormula` reads as `""` with no formula (row 3, column D). Saving then writes `""` over the cell, deleting the formula.
- **E2 Merged cells duplicated.** `A6:C6` merged reads as `merged` in A, B and C. Save writes the text into B6 and C6.
- **E3 Rich text, booleans, hyperlinks flattened on save.** Read gives `"rich text"`, `"TRUE"`, `"link"`. Save writes those as plain strings, so bold runs, the boolean type and the hyperlink are lost.
- **E4 Dates become strings on save.** `B2` (a date with `yyyy-mm-dd`) is written back as the text `"2026-01-15"`.
- **E5 Every cell in every listed column is rewritten on save,** even if unchanged. This is the root cause of E1 through E4. The writer must only write cells the user changed.
- **E6 `updateExcelCell` calls a mock.** `ipcClient.previews.updateExcelCell` mutates `mockPreviews` in `src/lib/ipc-client.ts:6784`, not the file. Edits only persist on Save, and the pane mixes mock state into the query cache.
- **E7 Legacy `.xls` / `.doc` / `.ppt` are routed to the panes** (`file-preview-router.ts:26-28`) but the readers throw raw zip errors ("Can't find end of central directory").
- **W1 Word save rebuilds the `.docx` from scratch.** Styles, headers, footers, section settings, comments and fonts in the original file are dropped. Only the block model survives.
- **P1 PowerPoint save rebuilds the deck with PptxGenJS.** Themes, masters, positions, shapes, charts and images not in the slide model are dropped. `handleOpenInPowerPoint` (`native-bridge.ts:86`) also re-creates the file before opening, so "Open in PowerPoint" on a user's deck overwrites it.
- **C1 Engine contract gaps.** `read_word`, `write_word`, `list_templates` and `browser_*` tools are not in `classify_exact` (`rayucode-v2/crates/rayucode-app-core/src/tool/permission_gate.rs:47`). Unknown tools default to `Command`, so in Plan mode `read_word` is hidden, and in AcceptEdits mode `write_word` prompts every time while `write_excel` does not. `translate.rs:1847` marks them `confirm`. There is no `read_powerpoint` tool, so the agent cannot read a deck the user opened.

## Global Constraints

- Desktop-only. Do not touch `packages/ui`, `vscode/`, or shared session-core for this work.
- UI follows `DESIGN.md`: semantic tokens only, no hex literals, no emojis in TSX. `pnpm lint:design` must pass.
- Saving an existing file must never drop content the panes did not display or edit.
- Engine change is additive (new names in match arms). No protocol change, no `API_VERSION_MINOR` bump.
- Gate for app work: `pnpm verify`. Gate for engine work: `cargo test -p rayucode-app-core permission_gate` and `cargo test -p rayucode-harness-api-server`.

## Review Focus

- A workbook with a chart, pivot table or conditional formatting is opened, one cell is edited and saved: the chart and formatting must remain (Task 1 test `preserves untouched parts`).
- A user's real corporate `.pptx` is opened and "Open in PowerPoint" is clicked: the file on disk must be byte-identical afterwards (Task 4 test).
- A `.docx` with a header/footer and custom styles is edited in the pane and saved: header, footer and `styles.xml` must survive (Task 3 test).
- A file larger than the 500 row / 52 column read limit is edited and saved: rows past the limit must still exist (Task 1 test `keeps rows beyond the read window`).
- The file changes on disk (agent `write_excel`) while the pane has unsaved edits: the pane must show a conflict instead of silently overwriting (Task 2 test).

---

### Task 1: Excel cell-level patch writer

**Files:**
- Modify: `electron/office-bridge.ts:203-259` (`extractPrimitiveCellValue`), `:428-531` (`readRealExcelWorkbook`), `:533-718` (`writeRealExcelWorkbook`)
- Modify: `electron/ipc-schemas.ts` (`OfficeWriteExcelPayloadSchema`)
- Test: `electron/__tests__/office-bridge.test.ts`

**Interfaces:**
- Produces: `OfficeExcelCellPatch = { sheet: string; ref: string; value?: string | number | boolean | null; formula?: string; format?: "currency" | "percent" | "number" | "text" | "date" }`
- Produces: `patchRealExcelWorkbook(workspaceDir: string, input: { filePath: string; patches: OfficeExcelCellPatch[]; addSheets?: string[] }): Promise<{ ok: boolean; filePath: string; patchedCells: number; workbook: OfficeExcelWorkbookPayload }>`
- Produces: on read, `OfficeExcelRow` gains optional `merged?: Record<string, string>` (column to master ref) and `types?: Record<string, "date" | "boolean" | "richText" | "hyperlink">`.
- `writeRealExcelWorkbook` keeps its signature for new files and the agent tool. When the file exists it only writes cells whose value differs from what is on disk.

- [ ] **Step 1: Write failing tests** using an ExcelJS fixture built in the test (same as the audit probe): shared formula at D3 from D2, merge A6:C6, rich text A5, boolean B5, hyperlink C5, date B2 with `yyyy-mm-dd`, a second sheet, and 600 rows on a third sheet.
  - `reads shared formulas`: row 3 `formulas.D === "=C3*2"`, `cells.D === 10`.
  - `reads merged cells once`: row 6 `cells.B === ""`, `merged.B === "A6"`.
  - `patch keeps untouched cells`: patch `{ sheet: "Data", ref: "C2", value: 11 }`, then re-open with ExcelJS: `D3` still has a formula, `A5.value.richText` length 2, `B5 === true`, `C5.hyperlink === "https://x.com"`, `B2 instanceof Date`, merges still contain `A6:C6`, sheet "Other" exists.
  - `keeps rows beyond the read window`: patch row 2 on the 600-row sheet, row 600 still present.
  - `preserves untouched parts`: copy a fixture with a chart (`electron/__tests__/fixtures/chart.xlsx`, generate once with LibreOffice and commit), patch one cell, `xl/charts/chart1.xml` still in the zip.
- [ ] **Step 2: Run** `pnpm vitest run electron/__tests__/office-bridge.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** In `extractPrimitiveCellValue` handle `sharedFormula` (resolve via `cell.formula`, which ExcelJS translates), `Date`, `boolean`, rich text and hyperlink, returning a `type` tag. In the reader, record merges from `ws.model.merges` and blank out non-master cells. Write `patchRealExcelWorkbook` that loads the file, applies only the patches, writes to `<file>.<pid>.tmp`, and renames. For charts ExcelJS drops, if the source zip contains `xl/charts/`, apply patches at the XML level instead: reuse `readZipEntries`/`writeZipEntries` and edit only the `<c r="...">` nodes in `xl/worksheets/sheetN.xml`. Choose the XML path when the workbook has parts ExcelJS does not round-trip (charts, pivots, drawings).
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(office): patch Excel cells in place instead of rewriting workbooks`.

### Task 2: Excel pane uses the patch writer and drops the mock

**Files:**
- Modify: `src/features/previews/components/excel-pane.tsx:267-340, 606-642`
- Modify: `src/features/previews/api/previews-api.ts:1101-1130` (`updateExcelCell`)
- Modify: `src/lib/ipc-client.ts:6784-6821` (remove the mock path from the live client, keep it only behind `IS_TEST_ENV`)
- Modify: `electron/main.ts` and `electron/preload.cjs`: new channel `rayu:office:patch-excel`
- Test: `src/features/previews/__tests__/excel-pane.test.tsx`

**Interfaces:**
- Consumes: `patchRealExcelWorkbook` from Task 1.
- Produces: `ipcClient.office.patchExcel(input: { filePath: string; patches: OfficeExcelCellPatch[]; expectedMtimeMs?: number })`. It returns the Task 1 result, or `{ ok: false, conflict: true }` when the file's mtime differs from `expectedMtimeMs`.
- Produces: `OfficeExcelWorkbookPayload.mtimeMs?: number` set by the reader.

- [ ] **Step 1: Write failing tests.**
  - `save sends only edited cells`: edit C2 then save, and assert `patchExcel` is called with exactly `[{ sheet, ref: "C2", value: 11 }]`.
  - `edit does not touch mock previews`: `ipcClient.previews.updateExcelCell` is not called.
  - `conflict on external change`: `patchExcel` resolves `{ ok: false, conflict: true }`, so the pane shows the text "File changed on disk" with buttons "Reload" and "Overwrite".
- [ ] **Step 2: Run** `pnpm vitest run src/features/previews/__tests__/excel-pane.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep a `pendingPatches: Map<string, OfficeExcelCellPatch>` keyed by `sheet!ref` in the pane and fill it in `commitCellEdit`. Save and "Open in Excel" call `patchExcel` for files that exist. New workbooks still use `writeExcel`. Delete `updateCellMutation`.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(desktop): save Excel edits as cell patches with conflict detection`.

### Task 3: Word save preserves the original package

**Files:**
- Modify: `electron/office-bridge.ts:1899-2244` (`writeRealWordDocument`)
- Test: `electron/__tests__/office-bridge.test.ts`, fixture `electron/__tests__/fixtures/header-footer.docx` (make with LibreOffice from HTML plus a page header, then commit)

**Interfaces:**
- `writeRealWordDocument` keeps its signature. When `filePath` exists and is a valid `.docx`, it replaces only the body children of `word/document.xml` before the final `<w:sectPr>` and adds the needed rels and media. All other zip entries are copied unchanged.

- [ ] **Step 1: Write failing test** `preserves header, footer and styles`: read the fixture, write it back with the same blocks. Assert the zip still contains `word/header1.xml` and `word/footer1.xml`, `word/styles.xml` is byte-equal to the original, the `<w:sectPr>` in `document.xml` is byte-equal, and re-reading gives the same block texts.
- [ ] **Step 2: Run.** Expected: FAIL (`header1.xml` missing).
- [ ] **Step 3: Implement** the body-splice path. If the document uses a style ID (`Title`, `Heading1`..`3`, `ListParagraph`) that the original `styles.xml` lacks, append only those style definitions.
- [ ] **Step 4: Run.** Expected: PASS, and the existing Word tests still pass.
- [ ] **Step 5: Commit** `fix(office): keep docx styles, headers and sections when saving`.

### Task 4: PowerPoint, no silent overwrite of user decks

**Files:**
- Modify: `electron/native-bridge.ts:86-110` (`openInPowerPoint`)
- Modify: `src/features/previews/components/slide-pane.tsx:218-280`
- Modify: `electron/office-bridge.ts` `OfficePowerPointDeckPayload`: add `generatedBy?: "rayucode" | "external"`, set from `docProps/app.xml`/`core.xml` creator `RayuCode Desktop`
- Test: `electron/__tests__/native-bridge.test.ts`, `src/features/previews/__tests__/media-and-office-panes.test.tsx`

**Interfaces:**
- `openInPowerPoint(input)`: when `input.filePath` exists on disk and `input.dirty !== true`, it opens the file without regenerating it. Add `dirty?: boolean` to `OpenInPowerPointPayloadSchema` (optional).
- Slide pane: for an `external` deck, Save asks "Save as a new RayuCode deck" and writes to `<name>.rayu.pptx`. It does not overwrite, because PptxGenJS cannot keep themes or masters.

- [ ] **Step 1: Write failing tests.** `opens existing deck without rewriting`: sha256 of the file is unchanged after `openInPowerPoint({ filePath, title, slides })`. `external deck save goes to new path`: pane Save calls `createPowerPoint` with a path ending `.rayu.pptx`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** as described. Show a one-line notice in the pane header for external decks: "Editing creates a RayuCode copy. The original keeps its theme." Use the `text-muted` token.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(desktop): never overwrite user PowerPoint decks on open or save`.

### Task 5: Add a `read_powerpoint` tool and register it with the engine

**Files:**
- Modify: `electron/desktop-tools.ts:52-400` (definition) and `:813-960` (handler)
- Modify: `electron/office-bridge.ts`: add `formatPowerPointSummaryForAi(deck: OfficePowerPointDeckPayload): string`
- Test: `electron/__tests__/desktop-tools.test.ts`

**Interfaces:**
- Tool `read_powerpoint`, params `{ path?: string; file_path?: string }` (same shape as `read_word`). Output lists slide number, title, bullets, tables and notes.

- [ ] **Step 1: Write failing test** `read_powerpoint summarizes slides`: create a deck with `createRealPowerPointDeck` and call `executeDesktopTool(deps, "read_powerpoint", { path })`. Output contains `Slide 2: Points`, `- a`, and `Notes: speaker`.
- [ ] **Step 2: Run.** Expected: FAIL (returns `null`).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(desktop): add read_powerpoint tool`.

### Task 6: Engine permission classes for Desktop Office tools (`rayucode-v2`)

**Files:**
- Modify: `crates/rayucode-app-core/src/tool/permission_gate.rs:47-80` and tests near `:600-620`
- Modify: `crates/rayucode-harness-api-server/src/translate.rs:1847-1870`

**Interfaces:**
- ReadOnly / `safe`: add `read_word`, `read_powerpoint`, `list_templates`. `browser_snapshot` is already ReadOnly. Add it to `translate.rs` `safe`.
- Edit / `bounded`: add `write_word`.

- [ ] **Step 1: Write failing tests** in `permission_gate.rs`: `assert!(!is_tool_hidden_for_mode(PermissionMode::Plan, "read_word"))`, `assert!(!is_tool_hidden_for_mode(PermissionMode::Plan, "read_powerpoint"))`, `assert!(is_tool_hidden_for_mode(PermissionMode::Plan, "write_word"))`, `assert_eq!(classify_tool("write_word"), ToolPermissionClass::Edit)`. Add a `translate.rs` test: `infer_permission_risk_tier("read_word", &json!({}))` is `Some("safe")` and `"write_word"` is `Some("bounded")`.
- [ ] **Step 2: Run** `cargo test -p rayucode-app-core permission_gate`. Expected: FAIL.
- [ ] **Step 3: Implement** by adding the names to the match arms.
- [ ] **Step 4: Run** both crate test commands. Expected: PASS.
- [ ] **Step 5: Commit** in `rayucode-v2`. The commit body names the products affected: Desktop (Office tools), with no change to CLI/TUI or VS Code behavior. Follow-up: bump `engine.json` in `rayucode-app` after the next engine release (currently pinned to `v3.0.13`).

### Task 7: Clear errors for legacy binary formats

**Files:**
- Modify: `electron/office-bridge.ts` (`readRealExcelWorkbook`, `readRealWordDocument`, `readRealPowerPointDeck`)
- Modify: the three panes' error state, which already shows `loadErrorState.message`
- Test: `electron/__tests__/office-bridge.test.ts`

**Interfaces:**
- Produces: `assertOoxmlZip(buffer: Buffer, kind: "Excel" | "Word" | "PowerPoint", ext: string): void`. It checks for the `PK\x03\x04` magic. For a legacy file (magic `D0 CF 11 E0`) it throws `Legacy .xls files are not supported for preview. Click "Open in Excel" or save it as .xlsx.` and the same pattern for `.doc`/Word and `.ppt`/PowerPoint.

- [ ] **Step 1: Write failing tests** with an 8-byte buffer `D0 CF 11 E0 A1 B1 1A E1` written to `old.xls`, `old.doc` and `old.ppt`. Each reader rejects with the exact message above.
- [ ] **Step 2: Run.** Expected: FAIL (zip error).
- [ ] **Step 3: Implement.** The pane error state shows an "Open in <App>" button that calls the matching `ipcClient.native.openIn*`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(office): explain legacy .xls/.doc/.ppt instead of zip errors`.

### Task 8: End-to-end check in the running Desktop app

- [ ] Run `pnpm verify` in `rayucode-app`. Expected: all pass.
- [ ] Run `pnpm dev`. Open each fixture from the Files tab. Edit one cell, one paragraph and one slide title, then save. Re-open each file in LibreOffice (`soffice --headless --convert-to pdf`) to confirm it opens and the untouched content is intact.
- [ ] Ask the agent in a Plan-mode session to "read report.docx". The `read_word` call must succeed (this needs the Task 6 engine build, staged with `pnpm stage:binary`).
