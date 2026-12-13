import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ALL_45_RUST_TOOLS,
  buildAnnotatedDiffRows,
  classifyRustTool,
  classifyStructuredOutput,
  coalesceTraceSteps,
  DiffCodeView,
  EditorialMarkdown,
  extractApplyPatchPrimaryFile,
  extractDiffPreviewFromToolCall,
  InlineDiffCard,
  MessageHostProvider,
  parseDiffLinesFromText,
  resolveToolVisual,
  ShellCard,
  ToolStepCard,
  TurnFileSummaryCard,
  WorkTrace,
  type MessageHostAdapter,
} from "..";

function createMockHost(): MessageHostAdapter {
  return {
    capabilities: {
      liveStatusPlacement: "footer",
      testIdProfile: "desktop",
    },
    onOpenFile: vi.fn(),
    onOpenDiff: vi.fn(),
    onOpenExternalUrl: vi.fn(),
    onOpenDiagram: vi.fn(),
    onOpenDocPreview: vi.fn(),
    onCopyText: vi.fn(),
    onNotify: vi.fn(),
  };
}

const SAMPLE_UNIFIED_DIFF = [
  "diff --git a/src/auth.ts b/src/auth.ts",
  "--- a/src/auth.ts",
  "+++ b/src/auth.ts",
  "@@ -10,4 +10,5 @@ export function verify(token: string) {",
  " export function verify(token: string) {",
  "-  return token.length > 0;",
  "+  const trimmed = token.trim();",
  "+  return trimmed.startsWith('rayu_');",
  " }",
].join("\n");

const SAMPLE_CODEX_PATCH = [
  "*** Begin Patch",
  "*** Update File: crates/engine/src/cache.rs",
  "@@",
  " pub fn lookup(key: &str) -> Option<String> {",
  "-    None",
  "+    Some(key.to_string())",
  " }",
  "*** End Patch",
].join("\n");

describe("Diff & Semantic Tool Coloring", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("parses unified diffs, apply_patch payloads, and numbered diffs without false positives on bullets", () => {
    const unified = parseDiffLinesFromText(SAMPLE_UNIFIED_DIFF);
    expect(unified).not.toBeNull();
    expect(unified?.additions).toBe(2);
    expect(unified?.deletions).toBe(1);
    expect(unified?.files).toEqual(["src/auth.ts"]);
    expect(unified?.lines.some((l) => l.kind === "hunk")).toBe(true);
    expect(unified?.lines.some((l) => l.kind === "add")).toBe(true);
    expect(unified?.lines.some((l) => l.kind === "del")).toBe(true);

    const patch = parseDiffLinesFromText(SAMPLE_CODEX_PATCH);
    expect(patch).not.toBeNull();
    expect(patch?.additions).toBe(1);
    expect(patch?.deletions).toBe(1);
    expect(patch?.files).toEqual(["crates/engine/src/cache.rs"]);
    expect(extractApplyPatchPrimaryFile(SAMPLE_CODEX_PATCH)).toBe(
      "crates/engine/src/cache.rs",
    );

    const numbered = parseDiffLinesFromText("41- const oldVal = 1;\n41+ const newVal = 2;");
    expect(numbered).not.toBeNull();
    expect(numbered?.additions).toBe(1);
    expect(numbered?.deletions).toBe(1);

    // Ordinary markdown bullet list must NOT be misclassified as a diff
    expect(parseDiffLinesFromText("- First item\n- Second item\n- Third item")).toBeNull();
  });

  it("extracts structured diff previews from edit, multiedit, write, and apply_patch tool args", () => {
    const editPreview = extractDiffPreviewFromToolCall(
      "edit",
      {
        file_path: "src/app.ts",
        old_string: "const timeout = 1000;\nexport const mode = 'dev';",
        new_string: "const timeout = 5000;\nexport const mode = 'prod';",
      },
      "Edited src/app.ts",
    );
    expect(editPreview).not.toBeNull();
    expect(editPreview?.additions).toBe(2);
    expect(editPreview?.deletions).toBe(2);
    expect(editPreview?.file).toBe("src/app.ts");

    const multiPreview = extractDiffPreviewFromToolCall(
      "multiedit",
      {
        file_path: "src/store.ts",
        edits: [
          { old_string: "let a = 1;", new_string: "const a = 2;" },
          { old_string: "let b = 3;", new_string: "const b = 4;" },
        ],
      },
      "Applied 2 edits",
    );
    expect(multiPreview?.additions).toBe(2);
    expect(multiPreview?.deletions).toBe(2);
    expect(multiPreview?.lines.some((l) => l.kind === "hunk")).toBe(true);

    const writePreview = extractDiffPreviewFromToolCall(
      "write_file",
      {
        file_path: "src/new.ts",
        content: "export const hello = 'world';\nexport const count = 1;\n",
      },
      "Wrote src/new.ts",
    );
    expect(writePreview?.additions).toBe(2);
    expect(writePreview?.deletions).toBe(0);

    const patchPreview = extractDiffPreviewFromToolCall(
      "apply_patch",
      { patch_text: SAMPLE_CODEX_PATCH },
      "Patch applied",
    );
    expect(patchPreview?.file).toBe("crates/engine/src/cache.rs");
    expect(patchPreview?.additions).toBe(1);
    expect(patchPreview?.deletions).toBe(1);
  });

  it("computes intra-line word-level diff spans layered over syntax tokens", () => {
    const rows = buildAnnotatedDiffRows([
      { kind: "del", oldLine: 5, mark: "−", text: "const retries = 3;" },
      { kind: "add", newLine: 5, mark: "+", text: "const retries = 5;" },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.spans.some((s) => s.wordDiff === "del" && s.text === "3")).toBe(true);
    expect(rows[1]?.spans.some((s) => s.wordDiff === "add" && s.text === "5")).toBe(true);
    expect(rows[1]?.spans.some((s) => s.className === "text-code-kw" && s.text === "const")).toBe(
      true,
    );
  });

  it("classifies diff, diffstat, git-status, grep, json, and terminal tool outputs", () => {
    expect(classifyStructuredOutput(SAMPLE_UNIFIED_DIFF)).toBe("diff");
    expect(
      classifyStructuredOutput(
        " src/a.ts | 10 +++++-----\n 1 file changed, 5 insertions(+), 5 deletions(-)",
      ),
    ).toBe("diffstat");
    expect(classifyStructuredOutput(" M src/a.ts\n?? src/new.ts")).toBe("git-status");
    expect(
      classifyStructuredOutput("src/a.ts:12:export const ready = true;\nsrc/b.ts:4:import a;"),
    ).toBe("grep");
    expect(classifyStructuredOutput('{"status":"ok","count":2}')).toBe("json");
    expect(
      classifyStructuredOutput("running 4 tests\ntest ok ... ok\ntest result: ok. 4 passed; 0 failed", "bash"),
    ).toBe("terminal");
  });

  it("resolves semantic chromatic visuals for all 45 Rust tools and failure states", () => {
    for (const toolName of ALL_45_RUST_TOOLS) {
      const visual = resolveToolVisual(toolName);
      expect(visual.iconClass).toMatch(/^text-/);
      expect(visual.pillClass).toMatch(/bg-/);
    }
    expect(resolveToolVisual("edit_file").category).toBe("edit");
    expect(resolveToolVisual("read_file").category).toBe("read");
    expect(resolveToolVisual("agentgrep").category).toBe("search");
    expect(resolveToolVisual("list_files").category).toBe("list");
    expect(resolveToolVisual("bash").category).toBe("shell");
    expect(resolveToolVisual("bash", { isFailed: true }).category).toBe("failed");
    expect(resolveToolVisual("bash", { isFailed: true }).iconClass).toBe("text-diff-del-fg");
  });

  it("renders colored DiffCodeView with word-diff highlights, semantic classes, and fold toggle", () => {
    const manyLines = Array.from({ length: 16 }, (_, i) => ({
      kind: (i % 2 === 0 ? "del" : "add") as "del" | "add",
      lineNumber: i + 1,
      mark: i % 2 === 0 ? "−" : "+",
      text: `const value_${i} = ${i};`,
    }));

    const { container } = render(<DiffCodeView lines={manyLines} maxVisibleLines={6} />);
    expect(container.querySelectorAll('[data-line-type="add"]').length).toBe(3);
    expect(container.querySelectorAll('[data-line-type="del"]').length).toBe(3);
    expect(container.querySelector('[data-line-type="add"]')?.className).toContain("bg-diff-add");
    expect(container.querySelector('[data-line-type="del"]')?.className).toContain("bg-diff-del");
    expect(container.querySelector('[data-word-diff="add"]')).not.toBeNull();
    expect(container.querySelector('[data-word-diff="del"]')).not.toBeNull();

    const foldBtn = container.querySelector('[data-slot="diff-fold-toggle"]');
    expect(foldBtn).toHaveTextContent(/Show 10 more lines/i);
    fireEvent.click(foldBtn!);
    expect(container.querySelectorAll('[data-line-type="add"]').length).toBe(8);
  });

  it("renders InlineDiffCard and TurnFileSummaryCard with semantic diff foreground and word-diff highlights", () => {
    const host = createMockHost();
    const { container } = render(
      <MessageHostProvider adapter={host}>
        <InlineDiffCard
          diff={{
            id: "d_color",
            file: "src/config.ts",
            additions: 1,
            deletions: 1,
            hint: "Updated retry budget",
            lines: [
              { kind: "del", oldLine: 8, mark: "−", text: "export const retries = 2;" },
              { kind: "add", newLine: 8, mark: "+", text: "export const retries = 5;" },
            ],
          }}
        />
        <TurnFileSummaryCard
          sessionId="ses_color"
          snapshot={{
            sessionId: "ses_color",
            latestTurnId: 1,
            totalPendingFiles: 1,
            totalAdditions: 1,
            totalDeletions: 1,
            files: [
              {
                path: "src/config.ts",
                displayPath: "src/config.ts",
                kind: "modified",
                status: "pending",
                additions: 1,
                deletions: 1,
                changedInLatestTurn: true,
                turnId: 1,
                editCount: 1,
                isBinary: false,
                undoable: true,
                canRedo: false,
                previewHunks: [
                  {
                    oldStart: 8,
                    oldLines: 1,
                    newStart: 8,
                    newLines: 1,
                    header: "@@ -8,1 +8,1 @@",
                    lines: [
                      "-export const retries = 2;",
                      "+export const retries = 5;",
                    ],
                  },
                ],
                previewTruncated: false,
                updatedAtMs: 1,
              },
            ],
          }}
        />
      </MessageHostProvider>,
    );

    const inlineCard = screen.getByTestId("inline-diff-card-d_color");
    expect(inlineCard.querySelector('[data-word-diff="add"]')?.textContent).toBe("5");
    expect(inlineCard.querySelector('[data-word-diff="del"]')?.textContent).toBe("2");
    expect(inlineCard.innerHTML).toContain("text-diff-add-fg");
    expect(inlineCard.innerHTML).toContain("text-diff-del-fg");

    fireEvent.click(screen.getByTestId("file-row-toggle-src/config.ts"));
    const summaryDiff = screen.getByTestId("file-diff-preview-src/config.ts");
    expect(summaryDiff.querySelector('[data-line-type="hunk"]')?.className).toContain(
      "bg-diff-hunk",
    );
    expect(summaryDiff.querySelector('[data-word-diff="add"]')?.textContent).toBe("5");
    expect(container.querySelectorAll('[data-line-type="add"]').length).toBeGreaterThanOrEqual(2);
  });

  it("keeps edit steps distinct from read coalescing and renders colored inline diff previews in WorkTrace", () => {
    const merged = coalesceTraceSteps([
      {
        id: "r1",
        kind: "read",
        label: "Read",
        files: [{ file: "a.ts", path: "src/a.ts", line: 1, rangeLabel: "src/a.ts" }],
      },
      {
        id: "e1",
        kind: "read",
        label: "Edited",
        toolName: "edit",
        files: [{ file: "a.ts", path: "src/a.ts", line: 1, rangeLabel: "src/a.ts" }],
        additions: 1,
        deletions: 1,
        diffLines: [
          { kind: "del", oldLine: 1, mark: "−", text: "const x = 1;" },
          { kind: "add", newLine: 1, mark: "+", text: "const x = 2;" },
        ],
      },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[1]?.kind === "read" && merged[1].label).toBe("Edited");

    const host = createMockHost();
    const { container } = render(
      <MessageHostProvider adapter={host}>
        <WorkTrace
          workedDuration="3s"
          isLive
          notes={[]}
          groups={[
            {
              id: "g_edit",
              title: "Read files",
              steps: [
                ...merged,
                { id: "s1", kind: "search", text: "Searched for", highlight: "SessionCache" },
                { id: "l1", kind: "list", text: "Listed files in", highlight: "src/lib" },
              ],
            },
          ]}
        />
      </MessageHostProvider>,
    );

    const editStep = container.querySelector('[data-slot="work-step-edit"]');
    expect(editStep).not.toBeNull();
    expect(editStep).toHaveAttribute("data-tool-category", "edit");
    expect(screen.getByTestId("work-step-diff-e1")).toBeInTheDocument();
    expect(
      screen.getByTestId("work-step-diff-e1").querySelector('[data-line-type="add"]')?.className,
    ).toContain("bg-diff-add");

    // Can collapse and re-expand the inline edit diff
    fireEvent.click(screen.getByTestId("trace-step-diff-toggle-e1"));
    expect(screen.queryByTestId("work-step-diff-e1")).toBeNull();
    fireEvent.click(screen.getByTestId("trace-step-diff-toggle-e1"));
    expect(screen.getByTestId("work-step-diff-e1")).toBeInTheDocument();

    // Search and list steps expose semantic tool categories
    expect(container.querySelector('[data-slot="work-step-search"]')).toHaveAttribute(
      "data-tool-category",
      "search",
    );
    expect(container.querySelector('[data-slot="work-step-list"]')).toHaveAttribute(
      "data-tool-category",
      "list",
    );
  });

  it("renders ShellCard, ToolStepCard, and EditorialMarkdown diff blocks with semantic output colors", () => {
    const host = createMockHost();
    const { container } = render(
      <MessageHostProvider adapter={host}>
        <ShellCard
          defaultExpanded
          step={{
            id: "sh_diff",
            kind: "command",
            toolName: "bash",
            command: "git diff src/auth.ts",
            displayCommand: "Inspected git diff",
            output: SAMPLE_UNIFIED_DIFF,
            exitCode: 0,
            statusLabel: "Success",
            isMono: false,
          }}
        />
        <ShellCard
          defaultExpanded
          step={{
            id: "sh_tests",
            kind: "command",
            toolName: "bash",
            command: "cargo test",
            displayCommand: "cargo test",
            output: "Compiling app\ntest auth ... ok\nerror: assertion failed\nwarning: unused var",
            exitCode: 1,
            statusLabel: "Exit 1",
            isFailed: true,
            isMono: true,
          }}
        />
        <ToolStepCard
          defaultExpanded
          step={{
            id: "ts_patch",
            toolName: "apply_patch",
            intent: "Patched cache.rs",
            filePath: "crates/engine/src/cache.rs",
            additions: 1,
            deletions: 1,
            output: SAMPLE_CODEX_PATCH,
          }}
        />
        <EditorialMarkdown
          content={`Here is the patch:\n\n\`\`\`diff\n${SAMPLE_UNIFIED_DIFF}\n\`\`\``}
        />
      </MessageHostProvider>,
    );

    const diffShell = screen.getByTestId("shell-card-sh_diff");
    expect(diffShell.querySelector('[data-output-kind="diff"]')).not.toBeNull();
    expect(diffShell.querySelector('[data-line-type="add"]')?.className).toContain("bg-diff-add");
    expect(diffShell.querySelector('[data-line-type="del"]')?.className).toContain("bg-diff-del");

    const testShell = screen.getByTestId("shell-card-sh_tests");
    expect(testShell).toHaveAttribute("data-tool-category", "failed");
    expect(testShell.querySelector('[data-log-tone="success"]')).not.toBeNull();
    expect(testShell.querySelector('[data-log-tone="error"]')).not.toBeNull();
    expect(testShell.querySelector('[data-log-tone="warn"]')).not.toBeNull();

    const patchStep = screen.getByTestId("tool-step-ts_patch");
    expect(patchStep).toHaveAttribute("data-tool-category", "edit");
    expect(
      screen.getByTestId("tool-step-detail-ts_patch").querySelector('[data-output-kind="diff"]'),
    ).not.toBeNull();

    const mdDiff = container.querySelector('[data-slot="markdown-diff-block"]');
    expect(mdDiff).not.toBeNull();
    expect(mdDiff?.querySelector('[data-line-type="add"]')?.className).toContain("bg-diff-add");
  });

  it("handles Rayu numbered context/headers, skips failed patch sections, prevents math false positives, and supports functions.* and batch diffs", () => {
    const rayuMultiOutput = [
      "\u2713 Updated src/alpha.ts",
      "10  export function alpha() {",
      "11-   return 1;",
      "11+   return 2;",
      "\u2717 Failed src/broken.ts",
      "5-   shouldNotBeCounted();",
      "\u2713 Created src/beta.ts",
      "1+ export const beta = true;",
    ].join("\n");
    const parsedRayu = parseDiffLinesFromText(rayuMultiOutput);
    expect(parsedRayu).not.toBeNull();
    expect(parsedRayu?.files).toEqual(["src/alpha.ts", "src/beta.ts"]);
    expect(parsedRayu?.additions).toBe(2);
    expect(parsedRayu?.deletions).toBe(1);
    expect(parsedRayu?.lines.some((l) => l.kind === "context" && l.text.includes("alpha"))).toBe(
      true,
    );

    // Single-line arithmetic must NOT be misclassified as a diff
    expect(parseDiffLinesFromText("1+ 2 = 3")).toBeNull();
    expect(parseDiffLinesFromText("100- 50 = 50")).toBeNull();

    // Multi-file diff -u where second file is deleted right after first file's hunk
    const multiUnifiedWithDelete = [
      "--- a/src/keep.ts",
      "+++ b/src/keep.ts",
      "@@ -1,1 +1,1 @@",
      "-const a = 1;",
      "+const a = 2;",
      "--- a/src/removed.ts",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-export const legacy = true;",
    ].join("\n");
    const parsedDel = parseDiffLinesFromText(multiUnifiedWithDelete);
    expect(parsedDel?.files).toEqual(["src/keep.ts", "src/removed.ts"]);
    expect(parsedDel?.additions).toBe(1);
    expect(parsedDel?.deletions).toBe(2);

    // functions.* prefixed tool names resolve cleanly
    expect(resolveToolVisual("functions.edit").category).toBe("edit");
    expect(classifyRustTool("functions.apply_patch").group).toBe("files_edit_patch_grep");
    expect(classifyRustTool("rayu_docs").pillClass).toContain("bg-pill-done-bg");
    const prefixedDiff = extractDiffPreviewFromToolCall(
      "functions.edit",
      { file_path: "src/a.ts", old_string: "let x = 1;", new_string: "const x = 2;" },
      "Edited src/a.ts",
    );
    expect(prefixedDiff?.additions).toBe(1);
    expect(prefixedDiff?.deletions).toBe(1);

    // Batch tool containing edit subcalls extracts combined multi-file diff preview
    const batchDiff = extractDiffPreviewFromToolCall(
      "batch",
      {
        tool_calls: [
          {
            tool: "edit",
            parameters: {
              file_path: "src/one.ts",
              old_string: "const v = 1;",
              new_string: "const v = 2;",
            },
          },
          {
            tool: "edit",
            parameters: {
              file_path: "src/two.ts",
              old_string: "const w = 3;",
              new_string: "const w = 4;",
            },
          },
        ],
      },
      "--- [1] edit ---\nEdited src/one.ts\n--- [2] edit ---\nEdited src/two.ts",
    );
    expect(batchDiff?.files).toEqual(["src/one.ts", "src/two.ts"]);
    expect(batchDiff?.additions).toBe(2);
    expect(batchDiff?.deletions).toBe(2);
  });

  it("renders multi-file DiffCodeView headers above hunks, preserves syntax colors on word diffs, and avoids plaintext badges", () => {
    const host = createMockHost();
    const multiPatch = parseDiffLinesFromText(
      [
        "*** Begin Patch",
        "*** Update File: src/first.ts",
        "@@ -1,2 +1,2 @@",
        "-const mode = 'old';",
        "+const mode = 'new';",
        "*** Update File: src/second.ts",
        "@@ -4,1 +4,1 @@",
        "-let count = 1;",
        "+const count = 1;",
        "*** End Patch",
      ].join("\n"),
    );
    expect(multiPatch).not.toBeNull();

    const { container } = render(
      <MessageHostProvider adapter={host}>
        <DiffCodeView lines={multiPatch!.lines} showFileHeaders="multi" />
        <ShellCard
          defaultExpanded
          step={{
            id: "sh_legacy_skill",
            kind: "command",
            command: "Loaded skill: testing",
            displayCommand: "Loaded skill: testing",
            output: "Ready",
            exitCode: 0,
            statusLabel: "Loaded",
            isMono: false,
          }}
        />
        <ToolStepCard
          step={{
            id: "ts_autodiff",
            toolName: "apply_patch",
            intent: "Applied patch",
            output: SAMPLE_UNIFIED_DIFF,
          }}
        />
      </MessageHostProvider>,
    );

    const fileHeaders = container.querySelectorAll('[data-slot="diff-file-header"]');
    expect(fileHeaders.length).toBe(2);
    expect(fileHeaders[0]).toHaveTextContent("src/first.ts");
    expect(fileHeaders[1]).toHaveTextContent("src/second.ts");

    // Syntax color token (`text-code-kw`) is preserved inside word-diff highlight spans
    const kwWordDiff = Array.from(
      container.querySelectorAll('[data-word-diff="add"]'),
    ).find((el) => el.textContent === "const");
    expect(kwWordDiff).toBeTruthy();
    expect(kwWordDiff?.className).toContain("bg-diff-add-word");
    expect(kwWordDiff?.className).toContain("text-code-kw");
    expect(kwWordDiff?.className).not.toContain("text-ink");

    // Legacy ShellCard without toolName uses semantic badge label, never "plaintext"
    const legacyShell = screen.getByTestId("shell-card-sh_legacy_skill");
    expect(legacyShell).toHaveTextContent("Skill");
    expect(legacyShell).not.toHaveTextContent("plaintext");

    // ToolStepCard auto-derives +2 −1 from diff output even when additions/deletions props are omitted
    const autoStep = screen.getByTestId("tool-step-ts_autodiff");
    expect(autoStep).toHaveTextContent("+2");
    expect(autoStep).toHaveTextContent("−1");
  });
});
