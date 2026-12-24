/** @vitest-environment node */

import type * as ChildProcessModule from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { openPathMock, execFileMock } = vi.hoisted(() => ({
  openPathMock: vi.fn().mockResolvedValue(""),
  execFileMock: vi.fn(
    (
      _cmd: string,
      _args: string[],
      cbOrOpts: unknown,
      maybeCb?: (err: Error | null) => void
    ) => {
      const cb = typeof cbOrOpts === "function" ? cbOrOpts : maybeCb
      if (typeof cb === "function") cb(null)
    }
  ),
}))

vi.mock("electron", () => ({
  shell: {
    openPath: openPathMock,
    openExternal: vi.fn().mockResolvedValue(undefined),
    showItemInFolder: vi.fn(),
  },
}))

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return {
    ...actual,
    execFile: execFileMock,
  }
})

import {
  MediaInspectPayloadSchema,
  OfficeReadExcelPayloadSchema,
  OfficeReadMarkdownPayloadSchema,
  OfficeReadPptxPayloadSchema,
  OfficeReadWordPayloadSchema,
  OpenInExcelPayloadSchema,
  OpenInVSCodePayloadSchema,
  OpenInWordPayloadSchema,
  OpenPathPayloadSchema,
  WorkspaceReadFilePayloadSchema,
} from "../ipc-schemas.js"
import {
  allowExternalMediaPath,
  clearMediaRegistryForTests,
  inspectMediaFile,
} from "../media-bridge.js"
import {
  openInExcel,
  openInVSCode,
  openInWord,
  openPathInDefaultApp,
} from "../native-bridge.js"
import {
  allowExternalOfficePath,
  readRealExcelWorkbook,
  readRealMarkdownFile,
  readRealPowerPointDeck,
  readRealWordDocument,
} from "../office-bridge.js"
import { readWorkspaceFile, writeWorkspaceFile } from "../workspace-bridge.js"

const FIXTURES = path.join(__dirname, "fixtures")

describe("Desktop file-open bridge resolution & session root priority", () => {
  let tmpBase: string
  let activeRoot: string
  let sessionRoot: string
  let outsideDir: string
  let previousRayuAuthConfigDir: string | undefined

  beforeEach(() => {
    clearMediaRegistryForTests()
    openPathMock.mockClear()
    execFileMock.mockClear()
    previousRayuAuthConfigDir = process.env.RAYU_AUTH_CONFIG_DIR
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-bridge-res-"))
    const fakeRayuDir = path.join(tmpBase, "rayu-config")
    process.env.RAYU_AUTH_CONFIG_DIR = fakeRayuDir
    activeRoot = path.join(tmpBase, "active-repo")
    sessionRoot = path.join(tmpBase, "session-repo")
    outsideDir = path.join(tmpBase, "outside")
    fs.mkdirSync(fakeRayuDir, { recursive: true })
    fs.mkdirSync(path.join(activeRoot, "src", "components"), { recursive: true })
    fs.mkdirSync(path.join(activeRoot, "src", "lib"), { recursive: true })
    fs.mkdirSync(path.join(sessionRoot, "src", "components"), { recursive: true })
    fs.mkdirSync(path.join(sessionRoot, "docs"), { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })
  })

  afterEach(() => {
    clearMediaRegistryForTests()
    if (previousRayuAuthConfigDir === undefined) {
      delete process.env.RAYU_AUTH_CONFIG_DIR
    } else {
      process.env.RAYU_AUTH_CONFIG_DIR = previousRayuAuthConfigDir
    }
    fs.rmSync(tmpBase, { recursive: true, force: true })
  })

  it("resolves workspace code files from bare names, partial paths, aliases, URLs, and suffixes", async () => {
    const viewerPath = path.join(activeRoot, "src", "components", "code-viewer.tsx")
    const storePath = path.join(activeRoot, "src", "lib", "app-store.ts")
    const spacedPath = path.join(activeRoot, "src", "my file.ts")
    fs.writeFileSync(viewerPath, "export const Viewer = () => null\n", "utf8")
    fs.writeFileSync(storePath, "export const store = {}\n", "utf8")
    fs.writeFileSync(spacedPath, "export const spaced = true\n", "utf8")

    const expectedRel = path.join("src", "components", "code-viewer.tsx")
    for (const ref of [
      "code-viewer.tsx",
      "components/code-viewer.tsx",
      "active-repo/src/components/code-viewer.tsx",
      "/src/components/code-viewer.tsx",
      "src/components/code-viewer.tsx:12",
      "src/components/code-viewer.tsx#L12",
      "src/components/code-viewer.tsx?tab=1",
      pathToFileURL(viewerPath).href,
    ]) {
      const file = await readWorkspaceFile(activeRoot, ref)
      expect(file.path).toBe(expectedRel)
      expect(file.lines[0]).toBe("export const Viewer = () => null")
    }

    const aliasFile = await readWorkspaceFile(activeRoot, "@/lib/app-store.ts")
    expect(aliasFile.path).toBe(path.join("src", "lib", "app-store.ts"))

    const encodedFile = await readWorkspaceFile(activeRoot, "src/my%20file.ts")
    expect(encodedFile.path).toBe(path.join("src", "my file.ts"))
  })

  it("prefers session extraRoots over activeWorkspaceDir and keeps writes strict", async () => {
    const activeTarget = path.join(activeRoot, "src", "components", "App.tsx")
    const sessionTarget = path.join(sessionRoot, "src", "components", "App.tsx")
    const activeOnly = path.join(activeRoot, "src", "lib", "only-active.ts")
    fs.writeFileSync(activeTarget, "export const source = 'active'\n", "utf8")
    fs.writeFileSync(sessionTarget, "export const source = 'session'\n", "utf8")
    fs.writeFileSync(activeOnly, "export const onlyActive = true\n", "utf8")

    const fromSession = await readWorkspaceFile(
      activeRoot,
      "App.tsx",
      undefined,
      [sessionRoot]
    )
    expect(fromSession.path).toBe(path.join("src", "components", "App.tsx"))
    expect(fromSession.lines[0]).toBe("export const source = 'session'")

    const fallbackToActive = await readWorkspaceFile(
      activeRoot,
      "only-active.ts",
      undefined,
      [sessionRoot]
    )
    expect(fallbackToActive.path).toBe(path.join("src", "lib", "only-active.ts"))
    expect(fallbackToActive.lines[0]).toBe("export const onlyActive = true")

    // Writes MUST stay strict and never overwrite the nested App.tsx when given a bare name.
    const writeRes = await writeWorkspaceFile(
      activeRoot,
      "App.tsx",
      "export const source = 'root-write'\n"
    )
    expect(writeRes.ok).toBe(true)
    expect(fs.readFileSync(path.join(activeRoot, "App.tsx"), "utf8")).toBe(
      "export const source = 'root-write'\n"
    )
    expect(fs.readFileSync(activeTarget, "utf8")).toBe(
      "export const source = 'active'\n"
    )
  })

  it("rejects traversal, outside absolute paths, and symlink escapes in readWorkspaceFile", async () => {
    const secretFile = path.join(outsideDir, "secret.txt")
    fs.writeFileSync(secretFile, "top-secret", "utf8")
    const symlinkFile = path.join(activeRoot, "evil-link.txt")
    fs.symlinkSync(secretFile, symlinkFile)

    await expect(
      readWorkspaceFile(activeRoot, "../outside/secret.txt", undefined, [sessionRoot])
    ).rejects.toThrow(/escapes active workspace root/i)

    await expect(
      readWorkspaceFile(activeRoot, secretFile, undefined, [sessionRoot])
    ).rejects.toThrow(/escapes active workspace root/i)

    await expect(
      readWorkspaceFile(activeRoot, "evil-link.txt", undefined, [sessionRoot])
    ).rejects.toThrow(/escapes active workspace root/i)
  })

  it("resolves office readers inside session roots and enforces outside/external rules", async () => {
    const mdInSession = path.join(sessionRoot, "docs", "notes.md")
    const xlsxInSession = path.join(sessionRoot, "docs", "metrics.xlsx")
    const docxInSession = path.join(sessionRoot, "docs", "brief.docx")
    const pptxInSession = path.join(sessionRoot, "docs", "deck.pptx")
    const mdOutside = path.join(outsideDir, "secret.md")
    const pickedOutside = path.join(outsideDir, "picked.md")

    fs.writeFileSync(mdInSession, "# Session Notes\n", "utf8")
    fs.copyFileSync(path.join(FIXTURES, "chart.xlsx"), xlsxInSession)
    fs.copyFileSync(path.join(FIXTURES, "header-footer.docx"), docxInSession)
    fs.copyFileSync(path.join(FIXTURES, "themed.pptx"), pptxInSession)
    fs.writeFileSync(mdOutside, "# Secret\n", "utf8")
    fs.writeFileSync(pickedOutside, "# Picked\n", "utf8")

    const md = readRealMarkdownFile(activeRoot, "notes.md#heading", [sessionRoot])
    expect(md.content).toBe("# Session Notes\n")
    expect(fs.realpathSync(md.filePath)).toBe(fs.realpathSync(mdInSession))

    const sheet = await readRealExcelWorkbook(
      activeRoot,
      pathToFileURL(xlsxInSession).href,
      [sessionRoot]
    )
    expect(sheet.fileName).toBe("metrics.xlsx")

    const deck = await readRealPowerPointDeck(activeRoot, "docs/deck.pptx", [
      sessionRoot,
    ])
    expect(deck.fileName).toBe("deck.pptx")

    const doc = await readRealWordDocument(activeRoot, "brief.docx", [
      sessionRoot,
    ])
    expect(doc.fileName).toBe("brief.docx")

    expect(() =>
      readRealMarkdownFile(activeRoot, mdOutside, [sessionRoot])
    ).toThrow(/outside the active workspace/i)

    allowExternalOfficePath(pickedOutside)
    const picked = readRealMarkdownFile(activeRoot, pickedOutside, [sessionRoot])
    expect(picked.content).toBe("# Picked\n")
  })

  it("resolves media files inside session roots while preserving outside & symlink blocks", () => {
    const pngInSession = path.join(sessionRoot, "docs", "diagram view.png")
    const pngOutside = path.join(outsideDir, "outside.png")
    const pngPicked = path.join(outsideDir, "picked.png")
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    fs.writeFileSync(pngInSession, pngBytes)
    fs.writeFileSync(pngOutside, pngBytes)
    fs.writeFileSync(pngPicked, pngBytes)
    fs.symlinkSync(pngOutside, path.join(sessionRoot, "escape.png"))

    const asset = inspectMediaFile(activeRoot, "diagram%20view.png", [sessionRoot])
    expect(fs.realpathSync(asset.filePath)).toBe(fs.realpathSync(pngInSession))

    expect(() =>
      inspectMediaFile(activeRoot, pngOutside, [sessionRoot])
    ).toThrow(/outside the active workspace/i)

    expect(() =>
      inspectMediaFile(activeRoot, "escape.png", [sessionRoot])
    ).toThrow(/outside the active workspace/i)

    allowExternalMediaPath(pngPicked)
    const pickedAsset = inspectMediaFile(activeRoot, pngPicked, [sessionRoot])
    expect(pickedAsset.fileName).toBe("picked.png")
  })

  it("resolves native openers inside session roots and enforces security checks", async () => {
    const csvInSession = path.join(sessionRoot, "docs", "data.csv")
    const docInSession = path.join(sessionRoot, "docs", "memo.docx")
    const codeInSession = path.join(sessionRoot, "src", "components", "panel.tsx")
    const pdfInSession = path.join(sessionRoot, "docs", "spec.pdf")
    const scriptInSession = path.join(sessionRoot, "docs", "run.sh")
    const outsideCode = path.join(outsideDir, "secret.ts")

    fs.writeFileSync(csvInSession, "a,b\n1,2\n", "utf8")
    fs.writeFileSync(docInSession, "doc", "utf8")
    fs.writeFileSync(codeInSession, "export const panel = 1\n", "utf8")
    fs.writeFileSync(pdfInSession, "%PDF-1.7\n", "utf8")
    fs.writeFileSync(scriptInSession, "#!/bin/sh\n", "utf8")
    fs.writeFileSync(outsideCode, "secret", "utf8")

    const excelRes = await openInExcel("data.csv", activeRoot, [sessionRoot])
    expect(excelRes.ok).toBe(true)
    expect(fs.realpathSync(excelRes.filePath!)).toBe(fs.realpathSync(csvInSession))

    const wordRes = await openInWord("memo.docx", activeRoot, [sessionRoot])
    expect(wordRes.ok).toBe(true)
    expect(fs.realpathSync(wordRes.filePath!)).toBe(fs.realpathSync(docInSession))

    const pdfRes = await openPathInDefaultApp("spec.pdf", activeRoot, [sessionRoot])
    expect(pdfRes.ok).toBe(true)
    expect(fs.realpathSync(pdfRes.filePath!)).toBe(fs.realpathSync(pdfInSession))

    const scriptRes = await openPathInDefaultApp("run.sh", activeRoot, [
      sessionRoot,
    ])
    expect(scriptRes.ok).toBe(false)
    expect(scriptRes.error).toMatch(/executable|script/i)

    const vscodeRes = await openInVSCode("panel.tsx:7", undefined, activeRoot, [
      sessionRoot,
    ])
    expect(vscodeRes.ok).toBe(true)
    if (process.platform !== "win32") {
      expect(execFileMock).toHaveBeenCalledWith(
        "code",
        ["--goto", `${codeInSession}:7`],
        expect.any(Function)
      )
    }

    const outsideVscode = await openInVSCode(outsideCode, 1, activeRoot, [
      sessionRoot,
    ])
    expect(outsideVscode.ok).toBe(false)
    expect(outsideVscode.error).toMatch(/outside the active workspace/i)
  })

  it("accepts optional sessionId across file read and open IPC schemas", () => {
    for (const schema of [
      WorkspaceReadFilePayloadSchema,
      OfficeReadExcelPayloadSchema,
      OfficeReadPptxPayloadSchema,
      OfficeReadWordPayloadSchema,
      OfficeReadMarkdownPayloadSchema,
      MediaInspectPayloadSchema,
      OpenPathPayloadSchema,
      OpenInExcelPayloadSchema,
      OpenInWordPayloadSchema,
    ]) {
      expect(schema.parse({ filePath: "foo.ts" }).sessionId).toBeUndefined()
      expect(
        schema.parse({ filePath: "foo.ts", sessionId: "sess_123" }).sessionId
      ).toBe("sess_123")
    }

    expect(
      OpenInVSCodePayloadSchema.parse({ targetPath: "foo.ts" }).sessionId
    ).toBeUndefined()
    expect(
      OpenInVSCodePayloadSchema.parse({
        targetPath: "foo.ts",
        line: 3,
        sessionId: "sess_123",
      }).sessionId
    ).toBe("sess_123")
  })
})
