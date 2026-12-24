import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildFilePathCandidates,
  isAbsoluteFilePath,
  isExplicitOutsideEscapePath,
  rankWorkspaceFileMatches,
  resolveExistingWorkspaceFile,
  sanitizeFileOpenTarget,
} from "../shared/file-open-resolver.js"

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFixture(root: string, relPath: string, content = "ok\n"): string {
  const fullPath = path.join(root, relPath)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  fs.writeFileSync(fullPath, content, "utf8")
  return fullPath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("sanitizeFileOpenTarget", () => {
  it("preserves exact compatibility with VS Code workbenchPlacement assertions", () => {
    expect(sanitizeFileOpenTarget("`@desktop/MIGRATION_PLAN.md:12-20`")).toEqual({
      path: "desktop/MIGRATION_PLAN.md",
      line: 12,
    })
    expect(
      sanitizeFileOpenTarget("file:///home/rayu/my%20repo/how-to-run.md#L5-L9")
    ).toEqual({
      path: "/home/rayu/my repo/how-to-run.md",
      line: 5,
    })
    expect(sanitizeFileOpenTarget("./src/App.tsx:42:8")).toEqual({
      path: "src/App.tsx",
      line: 42,
      column: 8,
    })
    expect(sanitizeFileOpenTarget("file:///C:/repo/src/main.rs:9")).toEqual({
      path: "C:/repo/src/main.rs",
      line: 9,
    })
  })

  it("strips punctuation and leading @ while preserving @/ aliases", () => {
    expect(sanitizeFileOpenTarget("  '\"<@/features/chat/App.tsx:10>\".,!?  ")).toEqual({
      path: "@/features/chat/App.tsx",
      line: 10,
    })
    expect(sanitizeFileOpenTarget("@src/index.ts")).toEqual({
      path: "src/index.ts",
    })
    expect(sanitizeFileOpenTarget("././.\\src/App.tsx")).toEqual({
      path: "src/App.tsx",
    })
  })

  it("parses file:// URLs including localhost, encoded Windows drives, UNC, and encoded special chars", () => {
    expect(sanitizeFileOpenTarget("file:///home/user/repo/file.ts")).toEqual({
      path: "/home/user/repo/file.ts",
    })
    expect(sanitizeFileOpenTarget("file://localhost/home/user/repo/file.ts")).toEqual({
      path: "/home/user/repo/file.ts",
    })
    expect(sanitizeFileOpenTarget("file:///C%3A/repo/src/main.rs:15:3")).toEqual({
      path: "C:/repo/src/main.rs",
      line: 15,
      column: 3,
    })
    expect(sanitizeFileOpenTarget("file://localhost/C%3A/repo/src/main.rs")).toEqual({
      path: "C:/repo/src/main.rs",
    })
    expect(sanitizeFileOpenTarget("file://server/share/my%20file.ts#L10C5")).toEqual({
      path: "\\\\server\\share\\my file.ts",
      line: 10,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("file:///home/user/foo%23bar.ts#L5")).toEqual({
      path: "/home/user/foo#bar.ts",
      line: 5,
    })
    expect(sanitizeFileOpenTarget("file:///home/user/foo%3Fbar.ts?raw=1")).toEqual({
      path: "/home/user/foo?bar.ts",
    })
    expect(sanitizeFileOpenTarget("src/bad%ZZname.ts")).toEqual({
      path: "src/bad%ZZname.ts",
    })
  })

  it("parses hash line/col ranges, heading anchors, query strings, colon ranges, and paren suffixes", () => {
    expect(sanitizeFileOpenTarget("src/a.ts#L10")).toEqual({ path: "src/a.ts", line: 10 })
    expect(sanitizeFileOpenTarget("src/a.ts#L10-L20")).toEqual({ path: "src/a.ts", line: 10 })
    expect(sanitizeFileOpenTarget("src/a.ts#L10-20")).toEqual({ path: "src/a.ts", line: 10 })
    expect(sanitizeFileOpenTarget("src/a.ts#L10C5")).toEqual({
      path: "src/a.ts",
      line: 10,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("src/a.ts#l10c5-l20c8")).toEqual({
      path: "src/a.ts",
      line: 10,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("src/a.ts#10")).toEqual({ path: "src/a.ts", line: 10 })

    expect(sanitizeFileOpenTarget("docs/GUIDE.md#installation")).toEqual({
      path: "docs/GUIDE.md",
    })
    expect(sanitizeFileOpenTarget("README.md#getting-started")).toEqual({
      path: "README.md",
    })
    expect(sanitizeFileOpenTarget("src/file.ts?raw=1")).toEqual({
      path: "src/file.ts",
    })
    expect(sanitizeFileOpenTarget("src/file.ts?raw=1#L12C4")).toEqual({
      path: "src/file.ts",
      line: 12,
      column: 4,
    })

    expect(sanitizeFileOpenTarget("src/a.ts:10:5-20")).toEqual({
      path: "src/a.ts",
      line: 10,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("src/a.ts:10:5-20:8")).toEqual({
      path: "src/a.ts",
      line: 10,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("C:\\repo\\src\\main.rs")).toEqual({
      path: "C:\\repo\\src\\main.rs",
    })
    expect(sanitizeFileOpenTarget("C:\\repo\\src\\main.rs:12:4")).toEqual({
      path: "C:\\repo\\src\\main.rs",
      line: 12,
      column: 4,
    })

    expect(sanitizeFileOpenTarget("src/app.ts(42)")).toEqual({
      path: "src/app.ts",
      line: 42,
    })
    expect(sanitizeFileOpenTarget("src/app.ts(42,5)")).toEqual({
      path: "src/app.ts",
      line: 42,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("src/app.ts(42, 5)")).toEqual({
      path: "src/app.ts",
      line: 42,
      column: 5,
    })
    expect(sanitizeFileOpenTarget("src/app/(group)/page.tsx")).toEqual({
      path: "src/app/(group)/page.tsx",
    })
  })

  it("omits non-positive line and column values", () => {
    expect(sanitizeFileOpenTarget("src/a.ts:0")).toEqual({ path: "src/a.ts" })
    expect(sanitizeFileOpenTarget("src/a.ts#L0")).toEqual({ path: "src/a.ts" })
    expect(sanitizeFileOpenTarget("src/a.ts:10:0")).toEqual({
      path: "src/a.ts",
      line: 10,
    })
  })

  it("preserves # in directory names, Windows \\\\?\\ prefix, and strips editor file URI schemes", () => {
    expect(sanitizeFileOpenTarget("issues/#123/notes.md")).toEqual({
      path: "issues/#123/notes.md",
    })
    expect(sanitizeFileOpenTarget("issues/#123/notes.md#L12")).toEqual({
      path: "issues/#123/notes.md",
      line: 12,
    })
    expect(sanitizeFileOpenTarget("issues/#123/notes.md:42")).toEqual({
      path: "issues/#123/notes.md",
      line: 42,
    })
    expect(sanitizeFileOpenTarget("\\\\?\\C:\\repo\\src\\App.tsx")).toEqual({
      path: "\\\\?\\C:\\repo\\src\\App.tsx",
    })
    expect(
      sanitizeFileOpenTarget("\\\\?\\C:\\repo\\src\\App.tsx:42?raw=1")
    ).toEqual({
      path: "\\\\?\\C:\\repo\\src\\App.tsx",
      line: 42,
    })
    expect(
      sanitizeFileOpenTarget("vscode://file/home/user/repo/src/App.tsx:42")
    ).toEqual({
      path: "/home/user/repo/src/App.tsx",
      line: 42,
    })
    expect(
      sanitizeFileOpenTarget("vscode://file/C:/repo/src/App.tsx:42:5")
    ).toEqual({
      path: "C:/repo/src/App.tsx",
      line: 42,
      column: 5,
    })
    expect(
      sanitizeFileOpenTarget(
        "vscode-insiders://file/home/user/my%20repo/src/App.tsx#L10C3"
      )
    ).toEqual({
      path: "/home/user/my repo/src/App.tsx",
      line: 10,
      column: 3,
    })
    expect(
      sanitizeFileOpenTarget("cursor://file/C%3A/repo/src/App.tsx:7")
    ).toEqual({
      path: "C:/repo/src/App.tsx",
      line: 7,
    })
    expect(
      sanitizeFileOpenTarget("rayucode://file/home/user/repo/issues/#123/notes.md")
    ).toEqual({
      path: "/home/user/repo/issues/#123/notes.md",
    })
  })
})

describe("isAbsoluteFilePath", () => {
  it("detects POSIX, Windows drive, and UNC paths", () => {
    expect(isAbsoluteFilePath("/home/user/a.ts")).toBe(true)
    expect(isAbsoluteFilePath("C:/repo/a.ts")).toBe(true)
    expect(isAbsoluteFilePath("C:\\repo\\a.ts")).toBe(true)
    expect(isAbsoluteFilePath("\\\\server\\share\\a.ts")).toBe(true)
    expect(isAbsoluteFilePath("src/a.ts")).toBe(false)
    expect(isAbsoluteFilePath("@/a.ts")).toBe(false)
    expect(isAbsoluteFilePath("~/a.ts")).toBe(false)
  })
})

describe("buildFilePathCandidates", () => {
  it("expands ~, @/, leading-slash repo paths, workspace prefixes, root-tail overlaps, and parent fallback", () => {
    const homeCandidates = buildFilePathCandidates("~/notes/todo.md", ["/repo"])
    expect(homeCandidates[0]).toBe(path.join(os.homedir(), "notes/todo.md"))
    expect(homeCandidates).toContain(path.join("/repo", "src", "notes/todo.md"))
    expect(homeCandidates).toContain(path.join("/repo", "notes/todo.md"))

    expect(buildFilePathCandidates("~", ["/repo"])).toEqual([os.homedir()])

    const aliasCandidates = buildFilePathCandidates("@/features/foo/bar.ts", ["/repo"])
    expect(aliasCandidates).toEqual([
      path.join("/repo", "src", "features/foo/bar.ts"),
      path.join("/repo", "webview/src", "features/foo/bar.ts"),
      path.join("/repo", "vscode/webview/src", "features/foo/bar.ts"),
      path.join("/repo", "app", "features/foo/bar.ts"),
      path.join("/repo", "features/foo/bar.ts"),
    ])

    const slashCandidates = buildFilePathCandidates("/src/App.tsx", ["/repo"])
    expect(slashCandidates).toContain("/src/App.tsx")
    expect(slashCandidates).toContain(path.join("/repo", "src/App.tsx"))

    const osCandidates = buildFilePathCandidates("/etc/passwd", ["/repo"])
    expect(osCandidates).toEqual(["/etc/passwd"])

    const prefixedCandidates = buildFilePathCandidates(
      "rayucode-app/src/App.tsx",
      ["/work/rayucode-app"]
    )
    expect(prefixedCandidates).toContain(path.join("/work/rayucode-app", "src/App.tsx"))

    const overlapCandidates = buildFilePathCandidates(
      "rayucode-app/vscode/host/foo.ts",
      ["/a/b/rayucode-app/vscode"]
    )
    expect(overlapCandidates).toContain(
      path.join("/a/b/rayucode-app/vscode", "host/foo.ts")
    )
    expect(overlapCandidates).toContain(
      path.join("/a/b/rayucode-app", "rayucode-app/vscode/host/foo.ts")
    )
  })

  it("does not generate repo-relative fallback for an existing absolute file on disk", () => {
    const tmp = makeTempDir("rayu-resolver-abs-")
    const workspace = path.join(tmp, "workspace")
    const outsideFile = writeFixture(path.join(tmp, "outside"), "secret.png", "png")
    fs.mkdirSync(workspace, { recursive: true })

    expect(buildFilePathCandidates(outsideFile, [workspace])).toEqual([outsideFile])
  })
})

describe("rankWorkspaceFileMatches", () => {
  it("ranks @/ alias src/ matches, leading-slash suffixes, prefixed paths, and preferredDirs", () => {
    expect(
      rankWorkspaceFileMatches(
        "MIGRATION_PLAN.md",
        [
          "/home/rayu/rayu/rayucode-v2/archive/old/MIGRATION_PLAN.md",
          "/home/rayu/rayu/rayucode-v2/desktop/MIGRATION_PLAN.md",
        ],
        ["/home/rayu/rayu/rayucode-v2/desktop"]
      )[0]
    ).toBe("/home/rayu/rayu/rayucode-v2/desktop/MIGRATION_PLAN.md")

    expect(
      rankWorkspaceFileMatches(
        "rayucode-v2/how-to-run.md",
        [
          "/home/rayu/rayu/rayucode-v2/docs/nested/how-to-run.md",
          "/home/rayu/rayu/rayucode-v2/how-to-run.md",
        ],
        ["/home/rayu/rayu/rayucode-v2"]
      )[0]
    ).toBe("/home/rayu/rayu/rayucode-v2/how-to-run.md")

    expect(
      rankWorkspaceFileMatches("@/lib/app-store.ts", [
        "/repo/other/app-store.ts",
        "/repo/packages/lib/app-store.ts",
        "/repo/src/lib/app-store.ts",
      ])
    ).toEqual([
      "/repo/src/lib/app-store.ts",
      "/repo/packages/lib/app-store.ts",
      "/repo/other/app-store.ts",
    ])

    expect(
      rankWorkspaceFileMatches("/src/App.tsx", [
        "/repo/misc/App.tsx",
        "/repo/packages/web/src/App.tsx",
      ])[0]
    ).toBe("/repo/packages/web/src/App.tsx")
  })
})

describe("isExplicitOutsideEscapePath", () => {
  it("flags traversal and outside OS/Windows/UNC/existing paths while allowing inside paths", () => {
    const tmp = makeTempDir("rayu-resolver-escape-")
    const workspace = path.join(tmp, "workspace")
    const outside = path.join(tmp, "outside")
    const outsideSecret = writeFixture(outside, "secret.png", "png")
    const insideFile = writeFixture(workspace, "src/App.tsx", "export {}\n")

    expect(isExplicitOutsideEscapePath("../outside/secret.txt", [workspace])).toBe(true)
    expect(
      isExplicitOutsideEscapePath("src/../../outside/secret.txt", [workspace])
    ).toBe(true)
    expect(isExplicitOutsideEscapePath("..\\outside\\secret.txt", [workspace])).toBe(true)
    expect(isExplicitOutsideEscapePath("src/../src/App.tsx", [workspace])).toBe(false)

    expect(isExplicitOutsideEscapePath(outsideSecret, [workspace])).toBe(true)
    expect(isExplicitOutsideEscapePath("/etc/passwd", [workspace])).toBe(true)
    expect(isExplicitOutsideEscapePath("/home/other/file.ts", [workspace])).toBe(true)
    expect(isExplicitOutsideEscapePath("C:\\Windows\\win.ini", [workspace])).toBe(true)
    expect(isExplicitOutsideEscapePath("\\\\server\\share\\file.txt", [workspace])).toBe(
      true
    )

    expect(isExplicitOutsideEscapePath("/src/App.tsx", [workspace])).toBe(false)
    expect(isExplicitOutsideEscapePath(insideFile, [workspace])).toBe(false)
  })
})

describe("resolveExistingWorkspaceFile", () => {
  it("resolves direct, leading-slash, @/, ~/, prefixed, overlap, file://, and BFS matches", () => {
    const tmp = makeTempDir("rayu-resolver-ok-")
    const workspace = path.join(tmp, "rayucode-app")
    const subRoot = path.join(workspace, "vscode")

    const appFile = writeFixture(workspace, "src/App.tsx")
    const storeFile = writeFixture(workspace, "src/lib/app-store.ts")
    const webviewFile = writeFixture(workspace, "vscode/webview/src/Panel.tsx")
    const hostFile = writeFixture(subRoot, "host/editor.ts")
    const spacedFile = writeFixture(workspace, "docs/my guide.md")
    const hashFile = writeFixture(workspace, "docs/foo#bar.ts")
    const deepMatch = writeFixture(workspace, "packages/feature/src/nested/Widget.tsx")
    const deepOnly = writeFixture(workspace, "packages/feature/src/nested/DeepOnly.tsx")
    writeFixture(workspace, "other/Widget.tsx")
    writeFixture(workspace, "node_modules/pkg/OnlyInModules.js")

    expect(
      resolveExistingWorkspaceFile("./src/App.tsx:42:8", { roots: [workspace] })
    ).toBe(appFile)
    expect(
      resolveExistingWorkspaceFile("/src/App.tsx", { roots: [workspace] })
    ).toBe(appFile)
    expect(
      resolveExistingWorkspaceFile("@/lib/app-store.ts", { roots: [workspace] })
    ).toBe(storeFile)
    expect(
      resolveExistingWorkspaceFile("~/lib/app-store.ts", { roots: [workspace] })
    ).toBe(storeFile)
    expect(
      resolveExistingWorkspaceFile("@/Panel.tsx", { roots: [workspace] })
    ).toBe(webviewFile)
    expect(
      resolveExistingWorkspaceFile("rayucode-app/src/App.tsx", { roots: [workspace] })
    ).toBe(appFile)
    expect(
      resolveExistingWorkspaceFile("rayucode-app/vscode/host/editor.ts", {
        roots: [subRoot],
      })
    ).toBe(hostFile)
    expect(
      resolveExistingWorkspaceFile(`file://${encodeURI(spacedFile)}#L3`, {
        roots: [workspace],
      })
    ).toBe(spacedFile)
    expect(
      resolveExistingWorkspaceFile(
        `file://${hashFile.replace("#", "%23")}#L1`,
        { roots: [workspace] }
      )
    ).toBe(hashFile)
    expect(
      resolveExistingWorkspaceFile("docs/my guide.md?raw=1#section", {
        roots: [workspace],
      })
    ).toBe(spacedFile)
    expect(
      resolveExistingWorkspaceFile("src/nested/Widget.tsx", { roots: [workspace] })
    ).toBe(deepMatch)
    expect(
      resolveExistingWorkspaceFile("OnlyInModules.js", { roots: [workspace] })
    ).toBeNull()
    expect(
      resolveExistingWorkspaceFile("src/nested/DeepOnly.tsx", {
        roots: [workspace],
        maxWalkDepth: 1,
      })
    ).toBeNull()
    expect(
      resolveExistingWorkspaceFile("src/nested/DeepOnly.tsx", {
        roots: [workspace],
      })
    ).toBe(deepOnly)
    expect(
      resolveExistingWorkspaceFile("src/App.tsx", {
        roots: [workspace],
        maxWalkFiles: 1,
      })
    ).toBe(appFile)
    expect(resolveExistingWorkspaceFile("", { roots: [workspace] })).toBeNull()
    expect(
      resolveExistingWorkspaceFile("src/App.tsx\0.png", { roots: [workspace] })
    ).toBeNull()
    expect(resolveExistingWorkspaceFile("src", { roots: [workspace] })).toBeNull()
  })

  it("blocks traversal, symlink escapes, outside absolute paths, and sibling leaks via allowedRoots", () => {
    const tmp = makeTempDir("rayu-resolver-sec-")
    const workspace = path.join(tmp, "workspace")
    const outside = path.join(tmp, "outside")
    const sibling = path.join(tmp, "sibling")
    const subRoot = path.join(workspace, "sub")

    const secretOutside = writeFixture(outside, "secret.txt", "secret")
    writeFixture(workspace, "secret.txt", "decoy")
    writeFixture(sibling, "shared.ts", "sibling")
    fs.mkdirSync(subRoot, { recursive: true })

    const symDir = path.join(workspace, "sym-escape")
    fs.symlinkSync(outside, symDir, "dir")
    const symFile = path.join(workspace, "linked.txt")
    fs.symlinkSync(secretOutside, symFile, "file")

    expect(
      resolveExistingWorkspaceFile("../outside/secret.txt", { roots: [workspace] })
    ).toBeNull()
    expect(
      resolveExistingWorkspaceFile(secretOutside, { roots: [workspace] })
    ).toBeNull()
    expect(
      resolveExistingWorkspaceFile("/etc/passwd", { roots: [workspace] })
    ).toBeNull()
    expect(
      resolveExistingWorkspaceFile("sym-escape/secret.txt", { roots: [workspace] })
    ).toBeNull()
    expect(
      resolveExistingWorkspaceFile("linked.txt", { roots: [workspace] })
    ).toBeNull()

    expect(
      resolveExistingWorkspaceFile("sibling/shared.ts", {
        roots: [subRoot],
        allowedRoots: [subRoot],
      })
    ).toBeNull()
  })
})
