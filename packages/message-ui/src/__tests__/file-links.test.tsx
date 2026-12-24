import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EditorialMarkdown,
  MessageHostProvider,
  MessageSessionContext,
  WorkTrace,
  type MessageHostAdapter,
} from "..";
import { classifyInlineCode } from "../helpers/file-icon-theme";
import {
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  isAmbiguousBareFilename,
  isLocalFileLinkUrl,
  isRecognizedFilePath,
  parseFileLineTarget,
} from "../helpers/file-preview-classifier";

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

describe("parseFileLineTarget", () => {
  afterEach(() => {
    cleanup();
  });

  it("parses hash line, column, range, bare numeric, and heading anchors", () => {
    expect(parseFileLineTarget("src/App.tsx#L10")).toEqual({
      path: "src/App.tsx",
      line: 10,
    });
    expect(parseFileLineTarget("src/App.tsx#L10-L20")).toEqual({
      path: "src/App.tsx",
      line: 10,
      endLine: 20,
    });
    expect(parseFileLineTarget("src/App.tsx#L10-20")).toEqual({
      path: "src/App.tsx",
      line: 10,
      endLine: 20,
    });
    expect(parseFileLineTarget("src/App.tsx#L10C5")).toEqual({
      path: "src/App.tsx",
      line: 10,
      column: 5,
    });
    expect(parseFileLineTarget("src/App.tsx#L10C5-L20C8")).toEqual({
      path: "src/App.tsx",
      line: 10,
      column: 5,
      endLine: 20,
    });
    expect(parseFileLineTarget("src/App.tsx#10")).toEqual({
      path: "src/App.tsx",
      line: 10,
    });
    expect(parseFileLineTarget("src/App.tsx#10-20")).toEqual({
      path: "src/App.tsx",
      line: 10,
      endLine: 20,
    });
    expect(parseFileLineTarget("docs/GUIDE.md#installation")).toEqual({
      path: "docs/GUIDE.md",
    });
    expect(parseFileLineTarget("README.md#getting-started")).toEqual({
      path: "README.md",
    });
    expect(parseFileLineTarget("./src/App.tsx#L10-L25")).toEqual({
      path: "./src/App.tsx",
      line: 10,
      endLine: 25,
    });
  });

  it("strips query strings and parses full colon ranges and compiler parens", () => {
    expect(parseFileLineTarget("docs/spec.md?raw=1")).toEqual({
      path: "docs/spec.md",
    });
    expect(parseFileLineTarget("docs/spec.md?raw=1#installation")).toEqual({
      path: "docs/spec.md",
    });
    expect(parseFileLineTarget("docs/spec.md?raw=1#L10")).toEqual({
      path: "docs/spec.md",
      line: 10,
    });
    expect(parseFileLineTarget("src/App.tsx:10:5-20:8")).toEqual({
      path: "src/App.tsx",
      line: 10,
      column: 5,
      endLine: 20,
    });
    expect(parseFileLineTarget("src/App.tsx:10:5-20")).toEqual({
      path: "src/App.tsx",
      line: 10,
      column: 5,
      endLine: 20,
    });
    expect(parseFileLineTarget("src/App.tsx(42)")).toEqual({
      path: "src/App.tsx",
      line: 42,
    });
    expect(parseFileLineTarget("src/App.tsx(42,5)")).toEqual({
      path: "src/App.tsx",
      line: 42,
      column: 5,
    });
    expect(parseFileLineTarget("src/App.tsx(42, 5)")).toEqual({
      path: "src/App.tsx",
      line: 42,
      column: 5,
    });
  });

  it("handles punctuation, file URLs, Windows paths, and non-file edge cases", () => {
    expect(parseFileLineTarget("src/App.tsx.")).toEqual({
      path: "src/App.tsx",
    });
    expect(parseFileLineTarget("src/App.tsx:10,")).toEqual({
      path: "src/App.tsx",
      line: 10,
    });
    expect(parseFileLineTarget("docs/GUIDE.md#installation.")).toEqual({
      path: "docs/GUIDE.md",
    });
    expect(parseFileLineTarget("src/App.tsx(42,5).")).toEqual({
      path: "src/App.tsx",
      line: 42,
      column: 5,
    });
    expect(parseFileLineTarget("file:///Users/me/C%23%20Notes/doc.md#setup")).toEqual({
      path: "/Users/me/C# Notes/doc.md",
    });
    expect(parseFileLineTarget("file:///C:/Users/me/app.ts#L10C3")).toEqual({
      path: "C:/Users/me/app.ts",
      line: 10,
      column: 3,
    });
    expect(parseFileLineTarget("\\\\?\\C:\\src\\App.tsx")).toEqual({
      path: "\\\\?\\C:\\src\\App.tsx",
    });
    expect(parseFileLineTarget("issues/#123/notes.md")).toEqual({
      path: "issues/#123/notes.md",
    });
    expect(parseFileLineTarget("issues/#123/notes.md#L5")).toEqual({
      path: "issues/#123/notes.md",
      line: 5,
    });
    expect(
      parseFileLineTarget("vscode://file/home/user/repo/src/App.tsx:42"),
    ).toEqual({
      path: "/home/user/repo/src/App.tsx",
      line: 42,
    });
    expect(
      parseFileLineTarget("vscode://file/C:/repo/src/App.tsx:42:5"),
    ).toEqual({
      path: "C:/repo/src/App.tsx",
      line: 42,
      column: 5,
    });
    expect(
      parseFileLineTarget(
        "vscode-insiders://file/home/user/my%20repo/src/App.tsx#L8",
      ),
    ).toEqual({
      path: "/home/user/my repo/src/App.tsx",
      line: 8,
    });
    expect(
      parseFileLineTarget("cursor://file/C%3A/repo/src/App.tsx:3:2"),
    ).toEqual({
      path: "C:/repo/src/App.tsx",
      line: 3,
      column: 2,
    });
    expect(
      parseFileLineTarget("rayucode://file/home/user/repo/issues/#123/notes.md"),
    ).toEqual({
      path: "/home/user/repo/issues/#123/notes.md",
    });
    expect(parseFileLineTarget("C#12")).toEqual({ path: "C#12" });
    expect(parseFileLineTarget("issue#123")).toEqual({ path: "issue#123" });
    expect(parseFileLineTarget("foo(42)")).toEqual({ path: "foo(42)" });
    expect(parseFileLineTarget("https://example.com/a.md#top")).toEqual({
      path: "https://example.com/a.md#top",
    });
  });

  it("classifies and recognizes links with anchors and query strings", () => {
    expect(classifyFilePreviewCategory("docs/GUIDE.md#installation")).toBe(
      "markdown",
    );
    expect(classifyFilePreviewCategory("docs/spec.md?raw=1")).toBe("markdown");
    expect(isLocalFileLinkUrl("docs/GUIDE.md#installation")).toBe(true);
    expect(isRecognizedFilePath("docs/GUIDE.md#installation")).toBe(true);
    expect(isLocalFileLinkUrl("docs/spec.md?raw=1")).toBe(true);
    expect(isRecognizedFilePath("src/App.tsx:10:5-20:8")).toBe(true);
    expect(isRecognizedFilePath("src/App.tsx#L10C5-L20C8")).toBe(true);
    expect(isRecognizedFilePath("src/App.tsx(42,5)")).toBe(true);
    expect(
      isLocalFileLinkUrl("vscode://file/home/user/repo/src/App.tsx:42"),
    ).toBe(true);
    expect(
      isLocalFileLinkUrl("vscode-insiders://file/home/user/repo/Dockerfile"),
    ).toBe(true);
    expect(isLocalFileLinkUrl("cursor://file/C:/repo/src/App.tsx:42:5")).toBe(
      true,
    );
    expect(
      isLocalFileLinkUrl("rayucode://file/home/user/repo/src/App.tsx"),
    ).toBe(true);
    expect(isLocalFileLinkUrl("#installation")).toBe(false);
  });
});

describe("ambiguous bare filename and inline code guards", () => {
  it("rejects prose framework names, code expressions, and bare single-letter extensions", () => {
    const rejected = [
      "console.log",
      "console.log()",
      "process.env",
      "Next.js",
      "Node.js",
      "React.js",
      "Vue.js",
      "Tailwind.css",
      "self.rs",
      "super.rs",
      "crate.rs",
      "color.r",
      "obj.c",
      "rect.h",
      "this.config.ts",
      "window.location.js",
      "document.body.ts",
      "globalThis.env",
      "Math.random.js",
      "Object.keys.ts",
      "Array.from.ts",
      "Promise.all.ts",
      "JSON.parse.ts",
      "console.error.log",
      "process.cwd.ts",
      "foo.bar().ts",
    ];

    for (const token of rejected) {
      expect(isAmbiguousBareFilename(token), token).toBe(true);
      const cat = classifyInlineCode(token);
      expect(cat.startsWith("file-"), `${token} -> ${cat}`).toBe(false);
    }
  });

  it("still accepts single-letter extensions when a path separator is present", () => {
    expect(isAmbiguousBareFilename("src/main.c")).toBe(false);
    expect(isAmbiguousBareFilename("include/foo.h")).toBe(false);
    expect(isAmbiguousBareFilename("scripts/plot.r")).toBe(false);

    expect(classifyInlineCode("src/main.c")).toBe("file-rust");
    expect(classifyInlineCode("include/foo.h")).toBe("file-rust");
    expect(classifyInlineCode("scripts/plot.r")).toBe("file-rust");
    expect(classifyInlineCode("src/App.tsx#L10C5")).toBe("file-ts");
    expect(classifyInlineCode("docs/GUIDE.md#installation")).toBe("file-doc");
  });

  it("filters false positives out of plain-text file detection while supporting new suffixes", () => {
    const segments = extractPlainTextFileSegments(
      "Use console.log, process.env, Next.js, color.r, and see docs/GUIDE.md#setup. Also src/App.tsx#L10C5-L20C8 and src/App.tsx:10:5-20:8.",
    );
    const files = segments.filter((s) => s.type === "file").map((s) => s.value);
    expect(files).toEqual([
      "docs/GUIDE.md#setup",
      "src/App.tsx#L10C5-L20C8",
      "src/App.tsx:10:5-20:8",
    ]);
  });
});

describe("EditorialMarkdown and WorkTrace file navigation", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens clean paths, line/col ranges, anchors, mentions, and sessionId from EditorialMarkdown", () => {
    const onOpenFile = vi.fn();
    const host = createMockHost({ onOpenFile });

    const md = [
      "Read [Guide](docs/GUIDE.md#installation) and `docs/spec.md?raw=1`.",
      "",
      "Check `src/App.tsx#L10C5-L20C8`, `src/App.tsx:10:5-20:8`, and `src/App.tsx(42,5)`.",
      "",
      "Mentions: @docs/GUIDE.md#setup and @src/App.tsx:12:3-18:9.",
      "",
      "Not files: `console.log`, `process.env`, `Next.js`, `Tailwind.css`, `self.rs`, `color.r`, `obj.c`, `rect.h`.",
      "",
      "Valid slashed: `src/main.c`, `include/foo.h`, `scripts/plot.r`.",
    ].join("\n");

    render(
      <MessageHostProvider adapter={host}>
        <MessageSessionContext.Provider value="ses_links_1">
          <EditorialMarkdown content={md} />
        </MessageSessionContext.Provider>
      </MessageHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Guide" }));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "docs/GUIDE.md",
        line: null,
        kind: "markdown",
        sessionId: "ses_links_1",
      }),
    );

    fireEvent.click(screen.getByTestId("cite-link-docs/spec.md"));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "docs/spec.md",
        kind: "markdown",
        sessionId: "ses_links_1",
      }),
    );

    const appLinks = screen.getAllByTestId("cite-link-src/App.tsx:10");
    expect(appLinks).toHaveLength(2);
    fireEvent.click(appLinks[0]!);
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "src/App.tsx",
        line: 10,
        endLine: 20,
        column: 5,
        sessionId: "ses_links_1",
      }),
    );
    fireEvent.click(appLinks[1]!);
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "src/App.tsx",
        line: 10,
        endLine: 20,
        column: 5,
        sessionId: "ses_links_1",
      }),
    );

    fireEvent.click(screen.getByTestId("cite-link-src/App.tsx:42"));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "src/App.tsx",
        line: 42,
        column: 5,
        sessionId: "ses_links_1",
      }),
    );

    const guideLinks = screen.getAllByTestId("cite-link-docs/GUIDE.md");
    expect(guideLinks).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "@docs/GUIDE.md#setup" }));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "docs/GUIDE.md",
        sessionId: "ses_links_1",
      }),
    );

    fireEvent.click(screen.getByTestId("cite-link-src/App.tsx:12"));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "src/App.tsx",
        line: 12,
        endLine: 18,
        column: 3,
        sessionId: "ses_links_1",
      }),
    );

    for (const token of [
      "console.log",
      "process.env",
      "Next.js",
      "Tailwind.css",
      "self.rs",
      "color.r",
      "obj.c",
      "rect.h",
    ]) {
      expect(screen.queryByTestId(`cite-link-${token}`), token).toBeNull();
    }

    for (const token of ["src/main.c", "include/foo.h", "scripts/plot.r"]) {
      expect(screen.getByTestId(`cite-link-${token}`), token).toBeVisible();
    }
  });

  it("renders and opens vscode://file/ links and paths with # in directory names", () => {
    const onOpenFile = vi.fn();
    const host = createMockHost({ onOpenFile });

    const md = [
      "Open [App](vscode://file/home/user/repo/src/App.tsx:42).",
      "",
      "Also see [Notes](issues/#123/notes.md).",
    ].join("\n");

    render(
      <MessageHostProvider adapter={host}>
        <MessageSessionContext.Provider value="ses_links_2">
          <EditorialMarkdown content={md} />
        </MessageSessionContext.Provider>
      </MessageHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "App" }));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "/home/user/repo/src/App.tsx",
        line: 42,
        sessionId: "ses_links_2",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    expect(onOpenFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "issues/#123/notes.md",
        line: null,
        kind: "markdown",
        sessionId: "ses_links_2",
      }),
    );
  });

  it("preserves full path and passes pillLabel on Desktop WorkTrace", () => {
    const onOpenFile = vi.fn();
    const host = createMockHost({
      capabilities: { liveStatusPlacement: "header", testIdProfile: "desktop" },
      onOpenFile,
    });

    const groups = [
      {
        id: "g1",
        title: "Explored",
        steps: [
          {
            id: "s1",
            kind: "read" as const,
            label: "Read",
            files: [
              {
                file: "code-viewer.tsx",
                path: "src/features/inspector/components/code-viewer.tsx",
                rangeLabel: "code-viewer.tsx:1-40",
                line: 1,
              },
            ],
          },
        ],
      },
    ];

    render(
      <MessageHostProvider adapter={host}>
        <WorkTrace
          workedDuration="2s"
          notes={[]}
          groups={groups}
          sessionId="ses_wt_1"
          defaultExpanded
        />
      </MessageHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "code-viewer.tsx:1-40" }));
    expect(onOpenFile).toHaveBeenCalledWith({
      path: "src/features/inspector/components/code-viewer.tsx",
      line: 1,
      kind: "code",
      pillLabel: "code-viewer.tsx",
      sessionId: "ses_wt_1",
    });

    cleanup();

    const onOpenCodeFile = vi.fn();
    render(
      <MessageHostProvider adapter={host}>
        <WorkTrace
          workedDuration="2s"
          notes={[]}
          groups={groups}
          sessionId="ses_wt_1"
          defaultExpanded
          onOpenCodeFile={onOpenCodeFile}
        />
      </MessageHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "code-viewer.tsx:1-40" }));
    expect(onOpenCodeFile).toHaveBeenCalledWith(
      "src/features/inspector/components/code-viewer.tsx",
      1,
    );
  });
});
