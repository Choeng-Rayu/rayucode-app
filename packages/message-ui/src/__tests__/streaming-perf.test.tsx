import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readSimpleCodeFence } from "../helpers/markdown-blocks";
import * as syntax from "../helpers/file-icon-theme";
import {
  coalesceTraceGroups,
  EditorialMarkdown,
  ToolOutputView,
  WorkTrace,
  LiveElapsedClock,
  MessageHostProvider,
  MessageStream,
  splitStableMarkdownBlocks,
  extractFirstMermaidSource,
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

function makeTurn(index: number, overrides: Partial<MessageTurn> = {}): MessageTurn {
  return {
    id: `turn_${index}`,
    sessionId: "ses_perf",
    userPrompt: `Prompt number ${index}`,
    workedDuration: "2s",
    isLive: false,
    notes: [],
    groups: [],
    answerIntro: `Completed answer paragraph for turn ${index}.`,
    answerBullets: [],
    timestamp: `${index}m ago`,
    ...overrides,
  };
}

describe("Phase 3 streaming & rendering performance", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("splitStableMarkdownBlocks", () => {
    it("splits top-level paragraphs and preserves fenced code blocks with internal blank lines", () => {
      const md = [
        "First paragraph.",
        "",
        "```ts",
        "const a = 1;",
        "",
        "const b = 2;",
        "```",
        "",
        "Final paragraph.",
      ].join("\n");

      const blocks = splitStableMarkdownBlocks(md);
      expect(blocks).toEqual([
        "First paragraph.",
        "```ts\nconst a = 1;\n\nconst b = 2;\n```",
        "Final paragraph.",
      ]);
    });

    it("reads standalone code fences without consuming prose or ambiguous Markdown", () => {
      expect(readSimpleCodeFence("```ts\nconst a = 1;\n\n")).toEqual({
        lang: "ts", value: "const a = 1;\n",
      });
      expect(readSimpleCodeFence("```\n\n\tx\n```\n")).toEqual({
        lang: null, value: "\n\tx",
      });
      for (const md of [
        "  ```ts\n  indented", "```js extra\nbody", "```ts\na\n```\nmore",
        "```ts\na\n  ```", "````ts\na\n```", "```ts\na\r\nb", "```ts\na\0b",
      ]) {
        expect(readSimpleCodeFence(md)).toBeNull();
      }
    });

    it("keeps unclosed streaming code fences intact as one tail block", () => {
      const md = [
        "Intro text.",
        "",
        "```rust",
        "fn main() {",
        "",
        "    println!(\"hi\");",
      ].join("\n");

      const blocks = splitStableMarkdownBlocks(md);
      expect(blocks).toEqual([
        "Intro text.",
        "```rust\nfn main() {\n\n    println!(\"hi\");",
      ]);
    });

    it("keeps loose lists and multi-paragraph blockquotes inside one block", () => {
      const md = [
        "- item one",
        "",
        "- item two",
        "",
        "> quote para 1",
        "",
        "> quote para 2",
        "",
        "Standalone closing paragraph.",
      ].join("\n");

      const blocks = splitStableMarkdownBlocks(md);
      expect(blocks).toEqual([
        "- item one\n\n- item two",
        "> quote para 1\n\n> quote para 2",
        "Standalone closing paragraph.",
      ]);
    });

    it("falls back to a single block when link reference definitions are present outside fences", () => {
      const md = [
        "See [docs][ref].",
        "",
        "[ref]: https://example.com/docs",
      ].join("\n");

      expect(splitStableMarkdownBlocks(md)).toEqual([md]);
    });

    it("extracts the first fenced mermaid diagram source", () => {
      const md = [
        "Overview",
        "",
        "```mermaid",
        "flowchart LR",
        "  A --> B",
        "```",
      ].join("\n");

      expect(extractFirstMermaidSource(md)).toBe("flowchart LR\n  A --> B");
      expect(extractFirstMermaidSource("plain text")).toBeNull();
    });
  });

  describe("LiveElapsedClock", () => {
    it("ticks locally every second while live and freezes once settled", () => {
      vi.useFakeTimers();
      const baseMs = 1_700_000_000_000;
      vi.setSystemTime(baseMs);

      const { rerender } = render(
        <LiveElapsedClock startedAtMs={baseMs} fallback="1s" isLive />,
      );
      expect(screen.getByText("1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByText("3s")).toBeInTheDocument();

      rerender(
        <LiveElapsedClock startedAtMs={baseMs} fallback="4s" isLive={false} />,
      );
      expect(screen.getByText("4s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByText("4s")).toBeInTheDocument();
    });
  });

  describe("memoization and streaming render counts", () => {
    it("does not re-render completed historical TurnView siblings inside MessageStream while streaming tokens into the live turn", () => {
      const host = createMockHost();
      let historicalRenderReads = 0;
      const historicalTurn = makeTurn(1);
      Object.defineProperty(historicalTurn, "userPrompt", {
        enumerable: true,
        configurable: true,
        get() {
          historicalRenderReads += 1;
          return "Prompt number 1";
        },
      });

      const makeView = (liveText: string) => {
        const liveTurn = makeTurn(2, {
          isLive: true,
          startedAtMs: 1_700_000_000_000,
          answerIntro: liveText,
        });
        return (
          <MessageHostProvider adapter={host}>
            <MessageStream
              sessionId="ses_perf"
              turns={[historicalTurn, liveTurn]}
              isStreaming
            />
          </MessageHostProvider>
        );
      };

      const { rerender } = render(makeView("First token"));
      const initialReads = historicalRenderReads;
      expect(initialReads).toBeGreaterThan(0);

      // Stream 20 updates onto the live turn while keeping the historical turn reference stable.
      for (let i = 1; i <= 20; i += 1) {
        rerender(makeView(`First token\n\nParagraph chunk ${i}`));
      }

      // Historical TurnView wrapped in React.memo must bail out with ZERO extra reads!
      expect(historicalRenderReads).toBe(initialReads);
      expect(screen.getByText("Paragraph chunk 20")).toBeInTheDocument();
    });

    it("only tokenizes changed lines as a code fence grows or gets corrected", () => {
      const tokenize = vi.spyOn(syntax, "tokenizeCodeLine");
      const host = createMockHost();
      const view = (source: string) => (
        <MessageHostProvider adapter={host}>
          <EditorialMarkdown content={"```ts\n" + source} isStreaming />
        </MessageHostProvider>
      );
      const { rerender, container } = render(view("const first = 1;\nconst next"));
      expect(tokenize).toHaveBeenCalledTimes(2);
      tokenize.mockClear();
      rerender(view("const first = 1;\nconst next = 2;"));
      expect(tokenize.mock.calls).toEqual([["const next = 2;"]]);
      rerender(view("const first = 0;\nconst next = 2;"));
      expect(container.querySelector("code")?.textContent).toContain("first = 0;");
    });

    it("limits long lines, total size and line count independently, counting CRLF once", () => {
      expect(syntax.exceedsHighlightBudget("x".repeat(2_000))).toBe(false);
      expect(syntax.exceedsHighlightBudget("x".repeat(2_001))).toBe(true);
      expect(syntax.exceedsHighlightBudget("a\r\n".repeat(999))).toBe(false);
      expect(syntax.exceedsHighlightBudget("a\r\n".repeat(1_000))).toBe(true);
      const line = "x".repeat(999) + "\n";
      expect(syntax.exceedsHighlightBudget(line.repeat(50))).toBe(false);
      expect(syntax.exceedsHighlightBudget(line.repeat(50) + "x")).toBe(true);
    });

    it("keeps oversized code and tool output complete without building token trees", async () => {
      const source = "const item = 42;\n".repeat(1500) + "return item;";
      const highlightCodeLines = vi.fn().mockResolvedValue([]);
      const host = createMockHost({ highlightCodeLines });
      const { container } = render(
        <MessageHostProvider adapter={host}>
          <EditorialMarkdown content={"```ts\n" + source + "\n```"} />
          <ToolOutputView output={source} toolName="read_file" />
        </MessageHostProvider>,
      );
      const panels = container.querySelectorAll("pre");
      expect(panels).toHaveLength(2);
      for (const panel of panels) {
        expect(panel.querySelectorAll("*").length).toBeLessThan(5);
        expect(panel.textContent).toBe(source);
      }
      expect(highlightCodeLines).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByTestId("code-block-copy"));
      });
      expect(host.onCopyText).toHaveBeenCalledWith(source, "Copied code block");
    });

    it("keeps finished tool groups stable while the following reasoning streams", () => {
      let reads = 0;
      const group = {
        id: "read",
        title: "Read files",
        steps: [{
          id: "step", kind: "read" as const, label: "Read",
          files: [{
            file: "a.ts", path: "a.ts", line: 1,
            get rangeLabel() { reads++; return "a.ts:1"; },
          }],
        }],
      };
      const host = createMockHost();
      const view = (text: string) => (
        <MessageHostProvider adapter={host}>
          <WorkTrace isLive workedDuration="1s" notes={[]} groups={[group]}
            timeline={[{ type: "group", group }, { type: "reasoning", id: "r", text }]} />
        </MessageHostProvider>
      );
      const { rerender } = render(view("Start"));
      expect(reads).toBeGreaterThan(0);
      reads = 0;
      rerender(view("Start reasoning"));
      expect(screen.getByText("Start reasoning")).toBeInTheDocument();
      expect(reads).toBe(0);
    });

    it("merges long read runs with linear file visits, without mutating the original steps", () => {
      let pathsRead = 0;
      const groups = Array.from({ length: 100 }, (_, index) => ({
        id: String(index), title: "Read files",
        steps: [{
          kind: "read" as const, id: String(index), label: "Read",
          files: [{
            file: "file.ts", line: 1, rangeLabel: "file.ts:1",
            get path() { pathsRead++; return (index % 90) + "/file.ts"; },
          }],
        }],
      }));
      const merged = coalesceTraceGroups(groups);
      expect(merged).toHaveLength(1);
      expect(merged[0]?.title).toBe("Explored 90 files");
      expect(groups[0]?.steps[0]?.files).toHaveLength(1);
      expect(pathsRead).toBeLessThanOrEqual(groups.length * 2);
    });

    it("debounces async Shiki code highlighting while streaming and runs immediately once settled", async () => {
      vi.useFakeTimers();
      const highlightCodeLines = vi.fn().mockResolvedValue([
        [{ content: "const x = 1;", color: "var(--color-ink)" }],
      ]);
      const host = createMockHost({ highlightCodeLines });

      const { rerender } = render(
        <MessageHostProvider adapter={host}>
          <EditorialMarkdown
            content={"```ts\nconst x = 1;\n```"}
            isStreaming
          />
        </MessageHostProvider>,
      );

      // On frame 0 while streaming, highlightCodeLines must NOT fire synchronously.
      expect(highlightCodeLines).not.toHaveBeenCalled();

      // Rapid streaming updates within 250ms reset the debounce timer.
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      rerender(
        <MessageHostProvider adapter={host}>
          <EditorialMarkdown
            content={"```ts\nconst x = 1;\nconst y = 2;\n```"}
            isStreaming
          />
        </MessageHostProvider>,
      );
      expect(highlightCodeLines).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(260);
      });
      expect(highlightCodeLines).toHaveBeenCalledTimes(1);

      // Settled code blocks trigger immediately on render.
      highlightCodeLines.mockClear();
      await act(async () => {
        rerender(
          <MessageHostProvider adapter={host}>
            <EditorialMarkdown
              content={"```ts\nconst z = 3;\n```"}
              isStreaming={false}
            />
          </MessageHostProvider>,
        );
      });
      expect(highlightCodeLines).toHaveBeenCalledTimes(1);
    });
  });

  describe("MessageStream progressive DOM windowing", () => {
    it("renders the newest 40 turns initially and reveals earlier turns on demand", () => {
      const host = createMockHost();
      const turns = Array.from({ length: 55 }, (_, i) => makeTurn(i + 1));

      render(
        <MessageHostProvider adapter={host}>
          <MessageStream sessionId="ses_perf" turns={turns} />
        </MessageHostProvider>,
      );

      const loadMoreBtn = screen.getByTestId("show-earlier-turns-btn");
      expect(loadMoreBtn).toHaveTextContent("15 hidden");
      expect(screen.queryByText("Prompt number 1")).toBeNull();
      expect(screen.getByText("Prompt number 55")).toBeInTheDocument();

      fireEvent.click(loadMoreBtn);
      expect(screen.getByText("Prompt number 1")).toBeInTheDocument();
      expect(screen.queryByTestId("show-earlier-turns-btn")).toBeNull();
    });
  });
});
