import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ALL_45_RUST_TOOLS,
  ApprovalCard,
  CiteLink,
  ClarifyingQuestionCard,
  classifyRustTool,
  coalesceTraceGroups,
  EditorialMarkdown,
  extractThinkingPreviewTail,
  formatTurnNoticeToast,
  InlineDiffCard,
  mergeTurnNotices,
  MessageHostProvider,
  MessageStream,
  MidTurnQueueStrip,
  normalizeTurnNotice,
  ShellCard,
  ToolStepCard,
  toModelAccessPromptPayload,
  TurnActions,
  TurnFileSummaryCard,
  TurnNoticeCard,
  TurnView,
  WorkTrace,
  type MessageFileChangesSnapshot,
  type MessageHostAdapter,
  type MessageTurn,
} from "..";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function createMockHost(
  overrides: Partial<MessageHostAdapter> = {},
): MessageHostAdapter {
  return {
    capabilities: {
      liveStatusPlacement: "header",
      testIdProfile: "desktop",
      ...overrides.capabilities,
    },
    onOpenFile: vi.fn(),
    onOpenDiff: vi.fn(),
    onOpenExternalUrl: vi.fn(),
    onOpenDiagram: vi.fn(),
    onOpenDocPreview: vi.fn(),
    onCopyText: vi.fn(),
    onNotify: vi.fn(),
    ...overrides,
  };
}

const SAMPLE_LONG_THINKING = [
  "Line 1: Inspecting session deduplication boundaries across Desktop and VS Code.",
  "Line 2: Verifying that MessageHostAdapter handles openFile and fileReview identically.",
  "Line 3: Checking Tailwind v4 @source discovery for packages/message-ui.",
  "Line 4: Confirming that expanding reveals full reasoning without leaking into other blocks.",
  "Line 5: Ready to synthesize the final answer cleanly.",
].join("\n");

describe("@rayu-dev/rayucode-message-ui", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("collapses TurnFileSummaryCard by default during live work, supports manual toggle, and auto-expands when finished", () => {
    const host = createMockHost({
      fileReview: { runAction: vi.fn(), loadFileDiff: vi.fn() },
    });
    const turn: MessageTurn = {
      id: "turn_edit", sessionId: "session_edit", userPrompt: "Update the checklist",
      workedDuration: "5s", isLive: true, notes: [], groups: [], answerIntro: "",
      answerBullets: [], timestamp: "Just now",
    };
    const snapshot: MessageFileChangesSnapshot = {
      sessionId: turn.sessionId, latestTurnId: 1,
      totalPendingFiles: 1, totalAdditions: 3, totalDeletions: 1,
      files: [{
        path: "/workspace/checklist.rs", displayPath: "checklist.rs", kind: "modified",
        status: "pending", additions: 3, deletions: 1, changedInLatestTurn: true,
        turnId: 1, editCount: 1, isBinary: false, undoable: true, canRedo: false,
        previewHunks: [], previewTruncated: false, updatedAtMs: 1,
      }],
    };
    const view = (isLive: boolean) => (
      <MessageHostProvider adapter={host}>
        <MessageStream sessionId={turn.sessionId} turns={[{ ...turn, isLive }]}
          isStreaming={isLive} fileChangesSnapshot={snapshot} />
      </MessageHostProvider>
    );
    const { rerender } = render(view(true));

    // Collapsed by default while working
    const card = screen.getByTestId("turn-file-summary-card");
    const toggle = screen.getByTestId("file-summary-card-toggle");
    expect(card).toHaveAttribute("data-expanded", "false");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("file-summary-row-checklist.rs")).toBeNull();
    expect(screen.getByTestId("summary-undo-all-btn")).toBeDisabled();

    // User can manually expand and collapse while live
    fireEvent.click(toggle);
    expect(card).toHaveAttribute("data-expanded", "true");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("file-summary-row-checklist.rs")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(card).toHaveAttribute("data-expanded", "false");
    expect(screen.queryByTestId("file-summary-row-checklist.rs")).toBeNull();

    // Auto-expands when the turn finishes
    rerender(view(false));
    expect(screen.getByTestId("turn-file-summary-card")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("file-summary-card-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("file-summary-row-checklist.rs")).toHaveLength(1);
    expect(screen.getByTestId("summary-undo-all-btn")).toBeEnabled();

    // User can manually collapse and re-expand after completion
    fireEvent.click(screen.getByTestId("file-summary-card-toggle"));
    expect(screen.getByTestId("turn-file-summary-card")).toHaveAttribute("data-expanded", "false");
    expect(screen.queryByTestId("file-summary-row-checklist.rs")).toBeNull();

    fireEvent.click(screen.getByTestId("file-summary-card-toggle"));
    expect(screen.getByTestId("turn-file-summary-card")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("file-summary-row-checklist.rs")).toBeInTheDocument();

    // Re-collapses if a subsequent live turn starts on the same mounted card
    rerender(view(true));
    expect(screen.getByTestId("turn-file-summary-card")).toHaveAttribute("data-expanded", "false");
    expect(screen.queryByTestId("file-summary-row-checklist.rs")).toBeNull();
  });

  it("collapses InlineDiffCard by default while live, supports manual toggle, and auto-expands when finished", () => {
    const host = createMockHost();
    const diff = {
      id: "d_live_1",
      file: "src/worker.ts",
      additions: 2,
      deletions: 1,
      hint: "Refactored worker loop",
      lines: [
        { kind: "del" as const, lineNumber: 4, mark: "−", text: "oldCall();" },
        { kind: "add" as const, lineNumber: 4, mark: "+", text: "newCall();" },
      ],
    };

    const view = (isLive: boolean) => (
      <MessageHostProvider adapter={host}>
        <TurnView
          turn={{
            id: "turn_inline_diff",
            sessionId: "ses_inline_diff",
            userPrompt: "Refactor worker loop",
            workedDuration: "2s",
            isLive,
            notes: [],
            groups: [],
            answerIntro: "",
            answerBullets: [],
            diffCard: diff,
            timestamp: "Just now",
          }}
        />
      </MessageHostProvider>
    );

    const { rerender } = render(view(true));
    const card = screen.getByTestId("inline-diff-card-d_live_1");
    const toggle = screen.getByTestId("toggle-diff-d_live_1");

    // Collapsed by default while live
    expect(card).toHaveAttribute("data-expanded", "false");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(card.querySelector('[data-slot="inline-diff-body"]')).toBeNull();

    // Can expand manually while live (review buttons stay disabled while live)
    fireEvent.click(toggle);
    expect(card).toHaveAttribute("data-expanded", "true");
    expect(card.querySelector('[data-slot="inline-diff-body"]')).not.toBeNull();
    expect(screen.getByTestId("accept-diff-d_live_1")).toBeDisabled();

    // Collapse manually while live, then finish -> auto-expands with review buttons enabled
    fireEvent.click(toggle);
    expect(card).toHaveAttribute("data-expanded", "false");

    rerender(view(false));
    expect(card).toHaveAttribute("data-expanded", "true");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(card.querySelector('[data-slot="inline-diff-body"]')).not.toBeNull();
    expect(screen.getByTestId("accept-diff-d_live_1")).toBeEnabled();

    // Can collapse/re-expand after completion
    fireEvent.click(toggle);
    expect(card).toHaveAttribute("data-expanded", "false");
    expect(card.querySelector('[data-slot="inline-diff-body"]')).toBeNull();
  });

  it("streams a live rolling 3-line thinking tail like the CLI TUI and expands only the clicked thinking block", () => {
    const host = createMockHost();
    const { rerender } = render(
      <MessageHostProvider adapter={host}>
        <WorkTrace
          workedDuration="4s"
          isLive
          notes={[]}
          groups={[]}
          timeline={[
            {
              type: "reasoning",
              id: "r_1",
              text: SAMPLE_LONG_THINKING,
            },
            {
              type: "reasoning",
              id: "r_2",
              text: "Second independent thinking block that should remain collapsed.",
            },
          ]}
        />
      </MessageHostProvider>,
    );

    const toggles = screen.getAllByTestId("work-reasoning-toggle");
    const previews = screen.getAllByTestId("work-reasoning-preview");
    expect(toggles).toHaveLength(2);
    expect(previews).toHaveLength(2);

    // Collapsed by default, showing the newest 3-line rolling tail (lines 3-5, NOT earliest lines 1-2)
    expect(toggles[0]).toHaveAttribute("aria-expanded", "false");
    expect(toggles[1]).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("work-reasoning-body")).toBeNull();
    expect(previews[0]).toHaveAttribute("data-rolling-tail", "true");
    expect(previews[0]).toHaveAttribute("data-tail-truncated", "true");
    expect(previews[0]).not.toHaveTextContent("Line 1: Inspecting session");
    expect(previews[0]).not.toHaveTextContent("Line 2: Verifying");
    expect(previews[0]).toHaveTextContent("Line 3: Checking Tailwind v4");
    expect(previews[0]).toHaveTextContent("Line 4: Confirming that expanding");
    expect(previews[0]).toHaveTextContent("Line 5: Ready to synthesize");
    expect(
      previews[0]?.querySelector('[data-slot="work-reasoning-preview-viewport"]'),
    ).toBeTruthy();

    // As a 6th partial line streams in live, line 3 rolls out and lines 4-6 display immediately
    rerender(
      <MessageHostProvider adapter={host}>
        <WorkTrace
          workedDuration="5s"
          isLive
          notes={[]}
          groups={[]}
          timeline={[
            {
              type: "reasoning",
              id: "r_1",
              text: `${SAMPLE_LONG_THINKING}\nLine 6: Streaming partial token`,
            },
            {
              type: "reasoning",
              id: "r_2",
              text: "Second independent thinking block that should remain collapsed.",
            },
          ]}
        />
      </MessageHostProvider>,
    );
    const updatedPreviews = screen.getAllByTestId("work-reasoning-preview");
    expect(updatedPreviews[0]).not.toHaveTextContent("Line 3: Checking Tailwind v4");
    expect(updatedPreviews[0]).toHaveTextContent("Line 4: Confirming that expanding");
    expect(updatedPreviews[0]).toHaveTextContent("Line 5: Ready to synthesize");
    expect(updatedPreviews[0]).toHaveTextContent("Line 6: Streaming partial token");

    // Clicking the 3-line preview expands ONLY the first thinking block from line 1 through line 6
    fireEvent.click(updatedPreviews[0]!);
    expect(toggles[0]).toHaveAttribute("aria-expanded", "true");
    expect(toggles[1]).toHaveAttribute("aria-expanded", "false");
    const expandedBodies = screen.getAllByTestId("work-reasoning-body");
    expect(expandedBodies).toHaveLength(1);
    expect(expandedBodies[0]).toHaveTextContent("Line 1: Inspecting session");
    expect(expandedBodies[0]).toHaveTextContent("Line 6: Streaming partial token");
    // Second block still shows its collapsed 3-line rolling preview
    expect(screen.getAllByTestId("work-reasoning-preview")).toHaveLength(1);

    // Clicking the toggle collapses the first block back to the 3-line rolling tail
    fireEvent.click(toggles[0]!);
    expect(toggles[0]).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("work-reasoning-body")).toBeNull();
    expect(screen.getAllByTestId("work-reasoning-preview")).toHaveLength(2);

    // Pure helper caps huge single-line reasoning to a bounded rolling tail
    const longSingleLine = `earliest ${"word ".repeat(300)}newest`;
    const tail = extractThinkingPreviewTail(longSingleLine);
    expect(tail.hasTruncatedHead).toBe(true);
    expect(tail.tailText).not.toContain("earliest");
    expect(tail.tailText).toContain("newest");
  });

  it("renders EditorialMarkdown with clickable files, framework prose guard, Mermaid, and host code actions", async () => {
    const onOpenFile = vi.fn();
    const onInsertCodeAtCursor = vi.fn();
    const onApplyCodeAsDiff = vi.fn();
    const onOpenDiagram = vi.fn();
    const host = createMockHost({
      capabilities: {
        codeBlockEditorActions: true,
        mermaidOpenInSidebar: true,
      },
      onOpenFile,
      onInsertCodeAtCursor,
      onApplyCodeAsDiff,
      onOpenDiagram,
    });

    const md = [
      "Built with Next.js and Node.js. Check `src/App.tsx:12`, @README.md, and docs/spec.docx.",
      "",
      "```ts",
      "export const ready = true;",
      "```",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[Desktop] --> B[Shared UI]",
      "  C[VS Code] --> B",
      "```",
    ].join("\n");

    render(
      <MessageHostProvider adapter={host}>
        <EditorialMarkdown content={md} />
      </MessageHostProvider>,
    );

    // Next.js / Node.js are NOT turned into file links
    expect(screen.queryByTestId("cite-link-Next.js")).toBeNull();
    expect(screen.queryByTestId("cite-link-Node.js")).toBeNull();

    // Inline code file link opens with line 12
    fireEvent.click(screen.getByTestId("cite-link-src/App.tsx:12"));
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "src/App.tsx", line: 12 }),
    );

    // Plain-text Office file link opens via host adapter
    fireEvent.click(screen.getByRole("button", { name: "docs/spec.docx" }));
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "docs/spec.docx", kind: "word" }),
    );

    // Code block editor actions
    fireEvent.click(screen.getByTestId("code-block-insert-cursor"));
    expect(onInsertCodeAtCursor).toHaveBeenCalledWith(
      "export const ready = true;",
      "ts",
    );
    fireEvent.click(screen.getByTestId("code-block-apply-diff"));
    expect(onApplyCodeAsDiff).toHaveBeenCalledWith(
      "export const ready = true;",
      "ts",
    );

    // Mermaid sidebar button
    fireEvent.click(screen.getByTestId("mermaid-open-sidebar-btn"));
    expect(onOpenDiagram).toHaveBeenCalledWith(
      expect.stringContaining("flowchart LR"),
      expect.any(String),
    );
  });

  it("supports all 45 Rust tools in ToolStepCard and coalesces read groups in WorkTrace", () => {
    expect(ALL_45_RUST_TOOLS.length).toBe(45);
    expect(classifyRustTool("read_file").group).toBe("files_edit_patch_grep");
    expect(classifyRustTool("notebook_edit")).toMatchObject({
      group: "files_edit_patch_grep",
      actionLabel: "Open Diff",
    });
    expect(classifyRustTool("NotebookEdit")).toMatchObject({
      group: "files_edit_patch_grep",
      actionLabel: "Open Diff",
    });
    expect(classifyRustTool("bash").group).toBe("bash_bg");
    expect(classifyRustTool("swarm_spawn").group).toBe("swarm_overnight_codemode_mcp");

    const merged = coalesceTraceGroups([
      {
        id: "g1",
        title: "Read a.ts",
        steps: [
          {
            id: "s1",
            kind: "read",
            label: "Read",
            files: [{ file: "a.ts", path: "src/a.ts", line: 1, rangeLabel: "src/a.ts:1" }],
          },
        ],
      },
      {
        id: "g2",
        title: "Read b.ts",
        steps: [
          {
            id: "s2",
            kind: "read",
            label: "Read",
            files: [{ file: "b.ts", path: "src/b.ts", line: 5, rangeLabel: "src/b.ts:5" }],
          },
        ],
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("Explored 2 files");

    const host = createMockHost();
    render(
      <MessageHostProvider adapter={host}>
        <ToolStepCard
          step={{
            id: "ts_1",
            toolName: "read_file",
            intent: "Read config",
            status: "completed",
            filePath: "src/config.ts",
            line: 8,
            output: "export const port = 3000;",
          }}
        />
      </MessageHostProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Read config/i }));
    expect(screen.getByTestId("tool-step-detail-ts_1")).toHaveTextContent(
      "export const port = 3000;",
    );
  });

  it("says which agent asks for a permission", () => {
    const request = {
      sessionId: "ses_1",
      requestId: "perm_1",
      toolName: "bash",
      description: "Run `ls -la`",
    };
    const card = (agentName?: string) => (
      <MessageHostProvider adapter={createMockHost()}>
        <ApprovalCard request={{ ...request, agentName }} onDecision={vi.fn()} />
      </MessageHostProvider>
    );
    const { rerender } = render(card("Login page"));
    expect(
      screen.getByText("Allow the agent “Login page” to run bash?"),
    ).toBeInTheDocument();
    expect(screen.getByText("ls -la")).toBeInTheDocument();
    rerender(card());
    expect(screen.getByText("Allow RayuCode to run bash?")).toBeInTheDocument();
  });

  it("renders MessageStream with footer live status, CiteLink, ShellCard, InlineDiffCard, TurnFileSummaryCard, ApprovalCard, ClarifyingQuestionCard, and MidTurnQueueStrip", async () => {
    const onOpenFile = vi.fn();
    const onDecision = vi.fn();
    const onSubmitAnswer = vi.fn();
    const host = createMockHost({
      capabilities: {
        liveStatusPlacement: "footer",
        testIdProfile: "vscode",
        shellOpenTerminal: true,
        shellMoveToBackground: true,
        turnExportAction: true,
      },
      onOpenFile,
      onOpenTerminal: vi.fn(),
      onExportSession: vi.fn(),
    });

    const liveTurn: MessageTurn = {
      id: "turn_1",
      sessionId: "ses_1",
      userPrompt: "Check src/index.ts",
      workedDuration: "2s",
      isLive: true,
      notes: [],
      groups: [],
      timeline: [
        {
          type: "reasoning",
          id: "r_stream_1",
          text: SAMPLE_LONG_THINKING,
        },
      ],
      answerIntro: "Updating file now.",
      answerBullets: [],
      timestamp: "just now",
    };

    render(
      <MessageHostProvider adapter={host}>
        <MessageStream
          sessionId="ses_1"
          turns={[liveTurn]}
          isStreaming
          pendingPermission={{
            sessionId: "ses_1",
            requestId: "req_1",
            toolName: "bash",
            description: "Run tests",
            command: "pnpm test",
            riskTier: "confirm",
          }}
          onPermissionDecision={onDecision}
          pendingQuestion={{
            requestId: "q_1",
            sessionId: "ses_1",
            prompt: "Choose strategy",
            options: [
              { id: "o1", key: "1", title: "Fast path", recommended: true },
            ],
          }}
          onQuestionSubmit={onSubmitAnswer}
          midTurnMessages={[
            {
              id: "m1",
              sessionId: "ses_1",
              mode: "queue",
              text: "Then run build",
              createdAtMs: 1,
            },
          ]}
        />
        <CiteLink citation={{ label: "index.ts:3", file: "src/index.ts", line: 3 }} />
        <ShellCard
          step={{
            id: "sh_1",
            kind: "command",
            command: "pnpm test",
            displayCommand: "pnpm test",
            output: "all passed",
            exitCode: 0,
            statusLabel: "Success",
            durationMs: 1860,
          }}
        />
        <InlineDiffCard
          diff={{
            id: "d_1",
            file: "src/index.ts",
            additions: 1,
            deletions: 0,
            hint: "1 file changed",
            lines: [{ kind: "add", lineNumber: 1, mark: "+", text: "export {};" }],
          }}
        />
        <TurnFileSummaryCard
          sessionId="ses_1"
          snapshot={{
            sessionId: "ses_1",
            latestTurnId: 1,
            totalPendingFiles: 1,
            totalAdditions: 1,
            totalDeletions: 0,
            files: [
              {
                path: "src/index.ts",
                displayPath: "src/index.ts",
                kind: "modified",
                status: "pending",
                additions: 1,
                deletions: 0,
                changedInLatestTurn: true,
                turnId: 1,
                editCount: 1,
                isBinary: false,
                undoable: true,
                canRedo: false,
                previewHunks: [],
                previewTruncated: false,
                updatedAtMs: 1,
              },
            ],
          }}
        />
        <TurnActions
          sessionId="ses_1"
          turnId="turn_done"
          responseMarkdown="Done"
          timestamp="1m ago"
        />
        <ApprovalCard
          request={{
            sessionId: "ses_1",
            requestId: "req_2",
            toolName: "bash",
            description: "Run build",
          }}
          onDecision={onDecision}
        />
        <ClarifyingQuestionCard
          question={{
            requestId: "q_2",
            sessionId: "ses_1",
            prompt: "Deploy?",
            options: [{ id: "o2", key: "1", title: "Yes" }],
          }}
          onSubmitAnswer={onSubmitAnswer}
        />
        <MidTurnQueueStrip
          items={[
            {
              id: "m2",
              sessionId: "ses_1",
              mode: "steer",
              text: "Focus on tests",
              createdAtMs: 2,
            },
          ]}
        />
      </MessageHostProvider>,
    );

    expect(screen.getByRole("button", { name: /pnpm test.*1.9s/ })).toBeInTheDocument();
    expect(screen.getByTestId("turn-live-footer-turn_1")).toBeInTheDocument();
    expect(screen.getByTestId("work-reasoning-preview")).toBeInTheDocument();
    expect(screen.getByTestId("turn-file-summary-card")).toBeInTheDocument();
    expect(screen.getByTestId("turn-export-turn_done")).toBeInTheDocument();
    expect(screen.getAllByTestId("approval-card").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByTestId("cite-link-src/index.ts:3"));
    await waitFor(() => {
      expect(onOpenFile).toHaveBeenCalledWith(
        expect.objectContaining({ path: "src/index.ts", line: 3 }),
      );
    });
  });

  it("renders Markdown option preview inside ClarifyingQuestionCard for plan approval", () => {
    const host = createMockHost({
      capabilities: { liveStatusPlacement: "footer", testIdProfile: "vscode" },
    });
    const onSubmitAnswer = vi.fn();

    render(
      <MessageHostProvider adapter={host}>
        <ClarifyingQuestionCard
          question={{
            requestId: "q_plan_1",
            sessionId: "ses_1",
            prompt: "Review the plan and choose how to proceed.",
            options: [
              {
                id: "opt_1",
                key: "1",
                title: "Approve & Orchestrate (Swarm)",
                subtitle: "Switch to Orchestrator mode",
                preview: "## Implementation Plan\n\n- Step 1: Fix permission gate\n- Step 2: Add tests",
              },
              {
                id: "opt_2",
                key: "2",
                title: "Approve & Full Manage",
                preview: "## Alternate Preview\n\nDirect execution mode.",
              },
            ],
          }}
          onSubmitAnswer={onSubmitAnswer}
        />
      </MessageHostProvider>,
    );

    const preview = screen.getByTestId("clarifying-question-preview");
    expect(preview).toHaveTextContent("Implementation Plan");
    expect(preview).toHaveTextContent("Step 1: Fix permission gate");

    fireEvent.mouseEnter(screen.getByTestId("clarifying-option-2"));
    expect(screen.getByTestId("clarifying-question-preview")).toHaveTextContent(
      "Alternate Preview",
    );
  });

  it("keeps a question open when Escape has closed something in front of it", () => {
    const onDismiss = vi.fn();
    render(
      <MessageHostProvider adapter={createMockHost()}>
        <ClarifyingQuestionCard
          question={{
            requestId: "q_escape",
            sessionId: "ses_1",
            prompt: "Which one?",
            options: [{ id: "opt_1", key: "1", title: "This one" }],
          }}
          onSubmitAnswer={vi.fn()}
          onDismiss={onDismiss}
        />
      </MessageHostProvider>,
    );
    const closeMenu = (event: KeyboardEvent) => event.preventDefault();
    document.addEventListener("keydown", closeMenu, { once: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("renders inline model fallback notice banner inside TurnView when present", () => {
    const host = createMockHost();
    const notice =
      'Model "claude-opus-4-6" is temporarily unavailable — Rayu automatically switched to "Claude Sonnet 4.6" (equivalent capability) for this response.';
    render(
      <MessageHostProvider adapter={host}>
        <TurnView
          turn={{
            id: "turn_fb_1",
            sessionId: "ses_1",
            userPrompt: "Summarize the diff",
            modelFallbackNotice: notice,
            workedDuration: "3s",
            notes: [],
            groups: [],
            answerIntro: "Here is the summary.",
            answerBullets: [],
            timestamp: "Just now",
          }}
        />
      </MessageHostProvider>,
    );

    const banner = screen.getByTestId("model-fallback-notice");
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveTextContent(notice);
  });

  it("normalizes usage limit errors vs real system errors without HTTP status noise or raw Error labels", () => {
    const pacing = normalizeTurnNotice({
      message:
        'Rayu Gateway request denied: Weekly credit allowance reached. You still have monthly credits remaining. (HTTP 429)\nrequest_id: req_pace_1\n{"reason":"weekly_limit","scope":"personal","resetSeconds":14400,"transient":false}',
    });
    expect(pacing.severity).toBe("limit");
    expect(pacing.category).toBe("pacing_limit");
    expect(pacing.reason).toBe("weekly_limit");
    expect(pacing.canEnableUseAllCredits).toBe(true);
    expect(pacing.transient).toBe(false);
    expect(pacing.resetSeconds).toBe(14_400);
    expect(pacing.requestId).toBe("req_pace_1");
    expect(pacing.message).not.toMatch(/HTTP 429/i);

    const period = normalizeTurnNotice({
      message:
        '{"error":{"message":"Monthly credit limit reached","rayu_code":"period_limit"},"reason":"period_limit","resetSeconds":172800,"transient":false}',
    });
    expect(period.severity).toBe("limit");
    expect(period.category).toBe("credit_limit");
    expect(period.actionUrl).toBe("https://rayucode.com/dashboard/plan");
    expect(period.secondaryUrl).toBe("https://rayucode.com/dashboard/credits");

    const apiKeyCap = normalizeTurnNotice({
      message: "API key credit limit reached for this key (HTTP 429)",
    });
    expect(apiKeyCap.severity).toBe("limit");
    expect(apiKeyCap.category).toBe("api_key_limit");
    expect(apiKeyCap.actionUrl).toBe("https://rayucode.com/dashboard/api-keys");

    const serverOutage = normalizeTurnNotice({
      message:
        "Upstream Gateway service temporarily unavailable (HTTP 503)\nrequest_id: req_503_abc",
    });
    expect(serverOutage.severity).toBe("error");
    expect(serverOutage.category).toBe("service_unavailable");
    expect(serverOutage.requestId).toBe("req_503_abc");

    const modelAccess = normalizeTurnNotice({
      detail_code: "model_policy_acceptance_required",
      model_code: "rayu-pro-restricted",
      request_url: "https://rayucode.com/dashboard/models/request/rayu-pro-restricted",
      message: "Policy acceptance required (HTTP 403)",
    });
    expect(modelAccess.severity).toBe("limit");
    expect(modelAccess.category).toBe("model_access");
    expect(toModelAccessPromptPayload(modelAccess, "ses_m")).toEqual({
      modelCode: "rayu-pro-restricted",
      accessStatus: "policy_acceptance_required",
      requestUrl: "https://rayucode.com/dashboard/models/request/rayu-pro-restricted",
      message: "Policy acceptance required",
      sessionId: "ses_m",
    });

    const merged = mergeTurnNotices(pacing, {
      severity: "error",
      category: "internal",
      title: "Request error",
      message: "Turn failed.",
      requestId: "req_from_err",
      transient: false,
    });
    expect(merged.severity).toBe("limit");
    expect(merged.category).toBe("pacing_limit");
    expect(merged.requestId).toBe("req_pace_1");

    const structuredPacing = normalizeTurnNotice({
      notice: {
        severity: "limit",
        category: "pacing_limit",
        reason: "weekly_limit",
        title: "Weekly credit allowance reached",
        message: 'Turn on "Use all credits" to continue.',
        can_enable_use_all_credits: true,
      },
    });
    const heuristicFallback = normalizeTurnNotice(
      "Weekly credit limit reached\nrequest_id: req_wk_9",
    );
    expect(heuristicFallback.category).toBe("pacing_limit");
    expect(heuristicFallback.reason).toBe("weekly_limit");
    const structuredMerged = mergeTurnNotices(structuredPacing, heuristicFallback);
    expect(structuredMerged.title).toBe("Weekly credit allowance reached");
    expect(structuredMerged.requestId).toBe("req_wk_9");

    const toastWarn = formatTurnNoticeToast(pacing);
    expect(toastWarn.level).toBe("warning");
    expect(toastWarn.description).toContain("Resets in about 4 hours");
  });

  it("renders amber limit card with 1-step Use all credits confirm + Retry, and red error card with collapsible Details", async () => {
    vi.useFakeTimers();
    try {
      const onEnableUseAllCredits = vi.fn().mockResolvedValue(true);
      const onOpenUsageView = vi.fn();
      const onRetry = vi.fn();
      const host = createMockHost({
        onEnableUseAllCredits,
        onOpenUsageView,
      });

      const pacingNotice = normalizeTurnNotice({
        notice: {
          severity: "limit",
          category: "pacing_limit",
          reason: "session_window_limit",
          title: "Session credit allowance reached",
          message:
            'You have reached your 5-hour session credit pacing allowance. Turn on "Use all credits" to continue.',
          reset_seconds: 10_800,
          transient: false,
          action_url: "https://rayucode.com/dashboard/plan",
          can_enable_use_all_credits: true,
        },
      });

      const { rerender } = render(
        <MessageHostProvider adapter={host}>
          <TurnNoticeCard notice={pacingNotice} onRetry={onRetry} />
        </MessageHostProvider>,
      );

      const limitCard = screen.getByTestId("turn-notice-card");
      expect(limitCard).toHaveAttribute("role", "status");
      expect(limitCard).toHaveTextContent("Session credit allowance reached");
      expect(screen.getByTestId("turn-notice-reset-badge")).toHaveTextContent(
        "Resets in about 3 hours",
      );
      expect(screen.queryByTestId("turn-error-details-toggle")).toBeNull();

      fireEvent.click(screen.getByTestId("view-usage-btn"));
      expect(onOpenUsageView).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByTestId("use-all-credits-btn"));
      expect(screen.getByTestId("use-all-credits-confirm")).toBeInTheDocument();

      vi.useRealTimers();
      fireEvent.click(screen.getByTestId("confirm-use-all-credits-btn"));
      await waitFor(() => {
        expect(onEnableUseAllCredits).toHaveBeenCalledTimes(1);
        expect(host.onNotify).toHaveBeenCalledWith(
          "Use all credits enabled — credit pacing is off until your next billing renewal.",
          "success",
        );
      });
      fireEvent.click(screen.getByTestId("turn-notice-retry-btn"));
      expect(onRetry).toHaveBeenCalledTimes(1);

      // Transient countdown check
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
      const transientLimit = normalizeTurnNotice(
        {
          notice: {
            severity: "limit",
            category: "rate_limit",
            reason: "upstream_rate_limit",
            title: "Too many requests",
            message: "Sending requests too quickly. Wait a moment and retry.",
            reset_seconds: 3,
            transient: true,
          },
        },
        { nowMs: Date.now() },
      );
      rerender(
        <MessageHostProvider adapter={host}>
          <TurnNoticeCard notice={transientLimit} onRetry={onRetry} />
        </MessageHostProvider>,
      );
      expect(screen.getByTestId("turn-notice-reset-badge")).toHaveTextContent("Retry in 3s");
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByTestId("turn-notice-reset-badge")).toHaveTextContent("Ready to retry");

      // Real error card with collapsible technical details & Sign in CTA
      const authErr = normalizeTurnNotice({
        code: "auth_required",
        message: "Rayu Cloud session expired (HTTP 401)\nrequest_id: req_auth_99",
      });
      const onOpenSignIn = vi.fn();
      rerender(
        <MessageHostProvider adapter={createMockHost({ onOpenSignIn })}>
          <TurnNoticeCard notice={authErr} />
        </MessageHostProvider>,
      );
      const errCard = screen.getByTestId("turn-error-card");
      expect(errCard).toHaveAttribute("role", "alert");
      expect(screen.queryByTestId("turn-error-details")).toBeNull();
      fireEvent.click(screen.getByTestId("turn-error-details-toggle"));
      const details = screen.getByTestId("turn-error-details");
      expect(details).toHaveTextContent("req_auth_99");
      fireEvent.click(screen.getByTestId("sign-in-again-btn"));
      expect(onOpenSignIn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("MessageStream scrolling", () => {
  function setup() {
    const stream = (text: string) => (
      <MessageHostProvider adapter={createMockHost()}>
        <MessageStream
          sessionId="scroll"
          turns={[
            {
              id: "t1",
              sessionId: "scroll",
              userPrompt: "go",
              notes: [],
              groups: [],
              answerIntro: text,
              answerBullets: [],
              isLive: true,
            } as unknown as MessageTurn,
          ]}
          isStreaming
          composerSlot={
            <div data-testid="composer">
              <textarea data-testid="draft" style={{ overflowY: "auto" }} />
            </div>
          }
        />
      </MessageHostProvider>
    );
    const view = render(stream("one"));
    const viewport = document.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
    let top = 800;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => 1200 },
      clientHeight: { configurable: true, get: () => 400 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(800, value));
        },
      },
    });
    view.rerender(stream("two"));
    return {
      viewport,
      stream: (text: string) => view.rerender(stream(text)),
      top: () => top,
    };
  }

  it("scrolls the chat when the mouse is over the composer", () => {
    const chat = setup();
    fireEvent.wheel(screen.getByTestId("composer"), { deltaY: -300 });
    expect(chat.top()).toBe(500);
    // Zoom gestures and sideways scrolling are left alone.
    fireEvent.wheel(screen.getByTestId("composer"), { deltaY: -50, ctrlKey: true });
    fireEvent.wheel(screen.getByTestId("composer"), { deltaY: -5, deltaX: 60 });
    expect(chat.top()).toBe(500);
  });

  it("lets a long draft scroll by itself", () => {
    const chat = setup();
    const draft = screen.getByTestId("draft");
    Object.defineProperties(draft, {
      scrollHeight: { value: 300 },
      clientHeight: { value: 100 },
    });
    fireEvent.wheel(draft, { deltaY: -300 });
    expect(chat.top()).toBe(800);
  });

  it("does not pull the reader back down after a small scroll up", () => {
    const chat = setup();
    fireEvent.wheel(chat.viewport, { deltaY: -20 });
    chat.viewport.scrollTop = 780;
    fireEvent.scroll(chat.viewport);
    chat.stream("three");
    expect(chat.top()).toBe(780);
    // Going back to the end follows the live answer again.
    chat.viewport.scrollTop = 800;
    fireEvent.scroll(chat.viewport);
    chat.viewport.scrollTop = 790;
    chat.stream("four");
    expect(chat.top()).toBe(800);
  });
});

