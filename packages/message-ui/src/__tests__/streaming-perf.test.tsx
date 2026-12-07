import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EditorialMarkdown,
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
