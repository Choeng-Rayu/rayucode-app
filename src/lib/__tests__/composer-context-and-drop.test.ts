import { describe, expect, it } from "vitest"

import {
  activeMention,
  deriveWorkspaceFoldersFromFiles,
  formatWorkspaceMention,
  matchWorkspaceMentions,
  type WorkspaceMention,
} from "../../../electron/shared/composer-context.js"
import {
  droppedFileUris,
  droppedWorkspaceMentions,
  partitionDroppedFiles,
  setWorkspaceMentionDragData,
  WORKSPACE_MENTION_DRAG_TYPE,
} from "../composer-drop"

describe("shared composer mention & drop utilities", () => {
  it("parses both unquoted and quoted @mentions", () => {
    expect(activeMention("Check @src/app", 14)).toEqual({
      query: "src/app",
      tokenStart: 6,
      tokenEnd: 14,
    })

    expect(activeMention('Check @"src/Empty Fol', 21)).toEqual({
      query: "src/Empty Fol",
      tokenStart: 6,
      tokenEnd: 21,
    })

    // Closed quoted mention followed by a space is no longer active.
    expect(activeMention('Check @"src/Empty Folder/" ', 27)).toBeNull()
  })

  it("ranks shallow matches first, supports fuzzy queries, and balances empty @ between folders and files", () => {
    const entries: WorkspaceMention[] = [
      { path: "crates/a/b/c", name: "c", isDirectory: true },
      { path: "src", name: "src", isDirectory: true },
      { path: "docs", name: "docs", isDirectory: true },
      { path: "packages", name: "packages", isDirectory: true },
      { path: "tests", name: "tests", isDirectory: true },
      { path: "scripts", name: "scripts", isDirectory: true },
      { path: "README.md", name: "README.md", isDirectory: false },
      { path: "package.json", name: "package.json", isDirectory: false },
      { path: "src/features/composer/SessionComposer.tsx", name: "SessionComposer.tsx", isDirectory: false },
    ]

    // Empty query includes BOTH top-level folders AND top-level files (shallower first).
    const emptyMatches = matchWorkspaceMentions(entries, "", 6)
    expect(emptyMatches.some((e) => e.isDirectory)).toBe(true)
    expect(emptyMatches.some((e) => !e.isDirectory)).toBe(true)
    expect(emptyMatches[0].path).toBe("docs")

    // Ordered subsequence fuzzy query matches nested paths.
    const fuzzy = matchWorkspaceMentions(entries, "sfcsc", 5)
    expect(fuzzy.map((e) => e.path)).toContain("src/features/composer/SessionComposer.tsx")
  })

  it("derives parent folders cleanly and formats folder mentions with trailing slash and quotes when needed", () => {
    const derived = deriveWorkspaceFoldersFromFiles([
      "src/Empty Folder/file.ts",
      "docs/guide.md",
    ])
    expect(derived.map((d) => d.path)).toEqual(["src", "src/Empty Folder", "docs"])
    expect(formatWorkspaceMention("src/Empty Folder", true)).toBe('@"src/Empty Folder/"')
    expect(formatWorkspaceMention("src/app", true)).toBe("@src/app/")
  })

  it("round-trips workspace mention drag payloads and ignores comments in text/uri-list", () => {
    const store = new Map<string, string>()
    const dt = {
      effectAllowed: "none",
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? "",
    } as unknown as DataTransfer

    setWorkspaceMentionDragData(
      dt,
      { path: "src/Empty Folder", name: "Empty Folder", isDirectory: true },
      "/workspace/my repo",
    )
    expect(store.has(WORKSPACE_MENTION_DRAG_TYPE)).toBe(true)
    expect(droppedWorkspaceMentions(dt)).toEqual([
      { path: "src/Empty Folder", name: "Empty Folder", isDirectory: true },
    ])
    expect(droppedFileUris(dt)).toEqual([
      "file:///workspace/my%20repo/src/Empty%20Folder",
    ])

    const uriOnly = {
      getData: (type: string) =>
        type === "text/uri-list"
          ? "# comment line\n  file:///tmp/one.txt  \nFILE:///tmp/two\n"
          : "",
    } as unknown as DataTransfer
    expect(droppedFileUris(uriOnly)).toEqual([
      "file:///tmp/one.txt",
      "FILE:///tmp/two",
    ])
  })

  it("separates dropped directory handles from regular files via webkitGetAsEntry", () => {
    const regularFile = new File(["hello"], "hello.txt", { type: "text/plain" })
    const dirFile = new File([], "components", { type: "" })
    const dt = {
      files: [regularFile, dirFile],
      items: [
        {
          kind: "file",
          getAsFile: () => regularFile,
          webkitGetAsEntry: () => ({ isDirectory: false, name: "hello.txt" }),
        },
        {
          kind: "file",
          getAsFile: () => dirFile,
          webkitGetAsEntry: () => ({ isDirectory: true, name: "components" }),
        },
      ],
    } as unknown as DataTransfer

    const result = partitionDroppedFiles(dt)
    expect(result.files).toEqual([regularFile])
    expect(result.directoryFiles).toEqual([dirFile])
    expect(result.directoryNames.has("components")).toBe(true)
  })
})
