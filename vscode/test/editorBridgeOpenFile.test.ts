import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EditorBridge } from "../host/bridges/editorBridge.js";

interface MockCallRecord {
  showTextDocument: Array<{ fsPath: string; options: Record<string, unknown> }>;
  executeCommand: Array<{ command: string; args: unknown[] }>;
  warnings: string[];
  findFiles: Array<{ pattern: unknown; exclude?: unknown; maxResults?: number }>;
}

interface MockVscodeEnv {
  calls: MockCallRecord;
  setWorkspaceFolders: (folders: string[]) => void;
  setActiveEditorPath: (filePath: string | undefined) => void;
  setFindFilesImpl: (
    impl: (pattern: unknown, exclude?: unknown, maxResults?: number) => Promise<Array<{ fsPath: string }>>,
  ) => void;
  setExecuteCommandImpl: (
    impl: (command: string, ...args: unknown[]) => Promise<unknown>,
  ) => void;
  restore: () => void;
}

class MockUri {
  readonly scheme = "file";
  readonly path: string;
  readonly fsPath: string;
  readonly query: string;

  constructor(fsPath: string, query = "") {
    this.fsPath = fsPath;
    this.path = fsPath.replace(/\\/g, "/");
    this.query = query;
  }

  static file(fsPath: string): MockUri {
    return new MockUri(path.resolve(fsPath));
  }

  static parse(value: string): MockUri {
    const qIdx = value.indexOf("?");
    const rawPath = qIdx >= 0 ? value.slice(0, qIdx) : value;
    const query = qIdx >= 0 ? value.slice(qIdx + 1) : "";
    return new MockUri(rawPath, query);
  }

  static joinPath(base: MockUri, ...segments: string[]): MockUri {
    return MockUri.file(path.join(base.fsPath, ...segments));
  }
}

class MockRange {
  readonly start: { line: number; character: number };
  readonly end: { line: number; character: number };

  constructor(startLine: number, startChar: number, endLine: number, endChar: number) {
    this.start = { line: startLine, character: startChar };
    this.end = { line: endLine, character: endChar };
  }
}

class MockEventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();
  readonly event = (listener: (value: T) => void) => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };
  fire(value: T): void {
    for (const listener of this.listeners) {
      listener(value);
    }
  }
  dispose(): void {
    this.listeners.clear();
  }
}

class MockRelativePattern {
  readonly base: string;
  readonly pattern: string;
  constructor(base: string | MockUri, pattern: string) {
    this.base = typeof base === "string" ? base : base.fsPath;
    this.pattern = pattern;
  }
}

function installMockVscode(): MockVscodeEnv {
  const calls: MockCallRecord = {
    showTextDocument: [],
    executeCommand: [],
    warnings: [],
    findFiles: [],
  };

  let workspaceFolders: Array<{ uri: MockUri }> = [];
  let activeTextEditor:
    | {
        document: { uri: MockUri; languageId: string; getText: () => string };
        selection: { isEmpty: true; active: { line: number; character: number } };
        viewColumn: number;
        revealRange: () => void;
      }
    | undefined;

  let findFilesImpl: (
    pattern: unknown,
    exclude?: unknown,
    maxResults?: number,
  ) => Promise<Array<{ fsPath: string }>> = async () => [];

  let executeCommandImpl: (
    command: string,
    ...args: unknown[]
  ) => Promise<unknown> = async () => undefined;

  const noopDisposable = { dispose: () => {} };
  const mockVscode = {
    Uri: MockUri,
    Range: MockRange,
    EventEmitter: MockEventEmitter,
    RelativePattern: MockRelativePattern,
    ViewColumn: { One: 1, Two: 2, Beside: -2 },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    workspace: {
      get workspaceFolders() {
        return workspaceFolders;
      },
      registerTextDocumentContentProvider: () => noopDisposable,
      onDidChangeTextDocument: () => noopDisposable,
      onDidCloseTextDocument: () => noopDisposable,
      asRelativePath: (uri: MockUri) => uri.fsPath,
      findFiles: async (pattern: unknown, exclude?: unknown, maxResults?: number) => {
        calls.findFiles.push({ pattern, exclude, maxResults });
        const matches = await findFilesImpl(pattern, exclude, maxResults);
        return matches.map((m) => MockUri.file(m.fsPath));
      },
    },
    window: {
      get activeTextEditor() {
        return activeTextEditor;
      },
      onDidChangeTextEditorSelection: () => noopDisposable,
      onDidChangeActiveTextEditor: () => noopDisposable,
      onDidCloseTerminal: () => noopDisposable,
      showWarningMessage: (msg: string) => {
        calls.warnings.push(msg);
        return Promise.resolve(undefined);
      },
      showTextDocument: async (uri: MockUri, options: Record<string, unknown>) => {
        calls.showTextDocument.push({ fsPath: uri.fsPath, options });
        return {
          document: { uri, languageId: "typescript" },
          viewColumn: options.viewColumn,
          revealRange: () => {},
        };
      },
    },
    commands: {
      executeCommand: async (command: string, ...args: unknown[]) => {
        calls.executeCommand.push({ command, args });
        return executeCommandImpl(command, ...args);
      },
    },
    env: {
      clipboard: { writeText: async () => {} },
      openExternal: async () => true,
    },
  };

  const moduleWithLoad = Module as unknown as {
    _load: (request: string, parent: NodeModule | null, isMain: boolean) => unknown;
  };
  const originalLoad = moduleWithLoad._load;
  moduleWithLoad._load = function (request: string, parent: NodeModule | null, isMain: boolean) {
    if (request === "vscode") {
      return mockVscode;
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  return {
    calls,
    setWorkspaceFolders: (folders: string[]) => {
      workspaceFolders = folders.map((dir) => ({ uri: MockUri.file(dir) }));
    },
    setActiveEditorPath: (filePath: string | undefined) => {
      activeTextEditor = filePath
        ? {
            document: {
              uri: MockUri.file(filePath),
              languageId: "typescript",
              getText: () => "",
            },
            selection: { isEmpty: true, active: { line: 0, character: 0 } },
            viewColumn: 1,
            revealRange: () => {},
          }
        : undefined;
    },
    setFindFilesImpl: (impl) => {
      findFilesImpl = impl;
    },
    setExecuteCommandImpl: (impl) => {
      executeCommandImpl = impl;
    },
    restore: () => {
      moduleWithLoad._load = originalLoad;
    },
  };
}

function writeFile(targetPath: string, content = "export const ok = true;\n"): string {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content, "utf8");
  return targetPath;
}

function createExternalTestTempDir(prefix: string): string {
  const rayuDir = path.resolve(path.join(os.homedir(), ".rayu"));
  for (const base of [os.tmpdir(), "/tmp"]) {
    const resolved = path.resolve(base);
    if (resolved !== rayuDir && !resolved.startsWith(`${rayuDir}${path.sep}`)) {
      try {
        return fs.mkdtempSync(path.join(resolved, prefix));
      } catch {
        // try next candidate
      }
    }
  }
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function resetCalls(calls: MockCallRecord): void {
  calls.showTextDocument.length = 0;
  calls.executeCommand.length = 0;
  calls.warnings.length = 0;
  calls.findFiles.length = 0;
}

test("EditorBridge.openFile resolves bare, partial, repo-prefixed, leading-slash, @/ alias, and line/col refs even with strictBase: true", async () => {
  const mock = installMockVscode();
  const tmp = createExternalTestTempDir("rayu-vsc-open-");
  const repoDir = path.join(tmp, "my-repo");
  const appFile = writeFile(path.join(repoDir, "src", "App.tsx"));
  const turnViewFile = writeFile(path.join(repoDir, "src", "components", "TurnView.tsx"));
  const storeFile = writeFile(path.join(repoDir, "src", "lib", "app-store.ts"));
  const docFile = writeFile(path.join(repoDir, "docs", "MIGRATION_PLAN.md"), "# Plan\n");

  const bridge = new EditorBridge(() => {});
  try {
    mock.setWorkspaceFolders([repoDir]);

    const cases: Array<{ input: string; expectedPath: string; expectedLine0?: number; expectedChar0?: number }> = [
      { input: "src/App.tsx", expectedPath: appFile },
      { input: "App.tsx", expectedPath: appFile },
      { input: "MIGRATION_PLAN.md", expectedPath: docFile },
      { input: "components/TurnView.tsx", expectedPath: turnViewFile },
      { input: "my-repo/src/App.tsx", expectedPath: appFile },
      { input: "/src/App.tsx", expectedPath: appFile },
      { input: "@/lib/app-store.ts", expectedPath: storeFile },
      { input: "src/App.tsx:42:8", expectedPath: appFile, expectedLine0: 41, expectedChar0: 7 },
      { input: "`@/lib/app-store.ts#L12-L20`", expectedPath: storeFile, expectedLine0: 11, expectedChar0: 0 },
      { input: "src/components/TurnView.tsx(10,3)", expectedPath: turnViewFile, expectedLine0: 9, expectedChar0: 2 },
    ];

    for (const tc of cases) {
      resetCalls(mock.calls);
      await bridge.openFile({
        path: tc.input,
        baseDir: repoDir,
        strictBase: true,
      });
      assert.equal(
        mock.calls.warnings.length,
        0,
        `Unexpected warning for "${tc.input}": ${mock.calls.warnings.join("; ")}`,
      );
      assert.equal(
        mock.calls.showTextDocument.length,
        1,
        `Expected showTextDocument call for "${tc.input}"`,
      );
      assert.equal(
        mock.calls.showTextDocument[0]?.fsPath,
        tc.expectedPath,
        `Wrong resolved path for "${tc.input}"`,
      );
      if (tc.expectedLine0 !== undefined) {
        const sel = mock.calls.showTextDocument[0]?.options.selection as MockRange | undefined;
        assert.ok(sel, `Expected selection range for "${tc.input}"`);
        assert.equal(sel.start.line, tc.expectedLine0);
        assert.equal(sel.start.character, tc.expectedChar0 ?? 0);
      }
    }
  } finally {
    bridge.dispose();
    mock.restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("EditorBridge.openFile preserves git worktree isolation and falls back to multi-root workspace folders", async () => {
  const mock = installMockVscode();
  const tmp = createExternalTestTempDir("rayu-vsc-wt-");
  const mainRepo = path.join(tmp, "main-repo");
  const extraRoot = path.join(tmp, "shared-pkg");
  const worktreeA = path.join(tmp, "worktree-a");
  const worktreeB = path.join(tmp, "worktree-b");

  const wtApp = writeFile(path.join(worktreeA, "src", "App.tsx"), "// wt-a\n");
  writeFile(path.join(mainRepo, "src", "App.tsx"), "// main\n");
  const extraFile = writeFile(path.join(extraRoot, "src", "utils.ts"), "// extra\n");
  writeFile(path.join(worktreeB, "only-b.ts"), "// secret-wt-b\n");

  const bridge = new EditorBridge(() => {});
  try {
    mock.setWorkspaceFolders([mainRepo, extraRoot]);

    // Priority 1: file exists in BOTH worktreeA and mainRepo -> MUST open worktreeA copy
    await bridge.openFile({
      path: "src/App.tsx",
      baseDir: worktreeA,
      strictBase: true,
    });
    assert.equal(mock.calls.showTextDocument[0]?.fsPath, wtApp);

    // Priority 2: file exists only in extraRoot (multi-root workspace) -> resolves safely
    resetCalls(mock.calls);
    await bridge.openFile({
      path: "utils.ts",
      baseDir: worktreeA,
      strictBase: true,
    });
    assert.equal(mock.calls.showTextDocument[0]?.fsPath, extraFile);

    // No baseDir (e.g. session workingDir not cached yet) -> resolves against workspace folders
    resetCalls(mock.calls);
    await bridge.openFile({
      path: "shared-pkg/src/utils.ts",
      baseDir: undefined,
      strictBase: false,
    });
    assert.equal(mock.calls.showTextDocument[0]?.fsPath, extraFile);

    // File in unrelated worktreeB (not in baseDir or workspaceFolders) -> blocked
    resetCalls(mock.calls);
    await bridge.openFile({
      path: path.join(worktreeB, "only-b.ts"),
      baseDir: worktreeA,
      strictBase: true,
    });
    assert.equal(mock.calls.showTextDocument.length, 0);
    assert.equal(mock.calls.warnings.length, 1);
  } finally {
    bridge.dispose();
    mock.restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("EditorBridge.openFile blocks outside escapes, symlink escapes with decoys, and non-existent files", async () => {
  const mock = installMockVscode();
  const tmp = createExternalTestTempDir("rayu-vsc-sec-");
  const repoDir = path.join(tmp, "repo");
  const otherFolder = path.join(tmp, "other-folder");
  const outsideDir = path.join(tmp, "outside");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(otherFolder, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideSecret = writeFile(path.join(outsideDir, "secret.txt"), "top-secret");
  const outsidePng = writeFile(path.join(outsideDir, "secret.png"), "png-bytes");
  writeFile(path.join(otherFolder, "escape-link.txt"), "decoy");
  fs.symlinkSync(outsideSecret, path.join(repoDir, "escape-link.txt"));

  const bridge = new EditorBridge(() => {});
  try {
    mock.setWorkspaceFolders([repoDir, otherFolder]);

    const blockedInputs = [
      "../outside/secret.txt",
      "/etc/passwd",
      outsidePng,
      outsideSecret,
      "escape-link.txt",
      "does-not-exist.ts",
    ];

    for (const input of blockedInputs) {
      resetCalls(mock.calls);
      await bridge.openFile({
        path: input,
        baseDir: repoDir,
        strictBase: true,
      });
      assert.equal(
        mock.calls.showTextDocument.length,
        0,
        `Should NOT call showTextDocument for "${input}"`,
      );
      assert.equal(
        mock.calls.executeCommand.length,
        0,
        `Should NOT call executeCommand for "${input}"`,
      );
      assert.equal(
        mock.calls.warnings.length,
        1,
        `Expected warning for blocked/missing "${input}"`,
      );
    }
  } finally {
    bridge.dispose();
    mock.restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("EditorBridge.openFile uses findFiles RelativePattern on baseDir when file exceeds BFS depth", async () => {
  const mock = installMockVscode();
  const tmp = createExternalTestTempDir("rayu-vsc-deep-");
  const repoDir = path.join(tmp, "repo");
  const deepFile = writeFile(
    path.join(repoDir, "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "DeepTarget.ts"),
  );

  const bridge = new EditorBridge(() => {});
  try {
    mock.setWorkspaceFolders([repoDir]);
    mock.setFindFilesImpl(async (pattern) => {
      if (pattern instanceof MockRelativePattern && pattern.base === repoDir) {
        return [{ fsPath: deepFile }];
      }
      return [];
    });

    await bridge.openFile({
      path: "DeepTarget.ts",
      baseDir: repoDir,
      strictBase: true,
    });
    assert.equal(mock.calls.showTextDocument.length, 1);
    assert.equal(mock.calls.showTextDocument[0]?.fsPath, deepFile);
    assert.ok(
      mock.calls.findFiles.some(
        (call) => call.pattern instanceof MockRelativePattern && call.pattern.base === repoDir,
      ),
      "Expected scoped RelativePattern findFiles call for baseDir",
    );
  } finally {
    bridge.dispose();
    mock.restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("EditorBridge.openMarkdownPreview resolves bare/prefixed markdown paths, blocks escapes, and falls back to openFile", async () => {
  const mock = installMockVscode();
  const tmp = createExternalTestTempDir("rayu-vsc-md-");
  const repoDir = path.join(tmp, "my-app");
  const outsideDir = path.join(tmp, "outside");
  const mdFile = writeFile(path.join(repoDir, "docs", "GUIDE.md"), "# Guide\n");
  writeFile(path.join(outsideDir, "secret.md"), "# Secret\n");

  const bridge = new EditorBridge(() => {});
  try {
    mock.setWorkspaceFolders([repoDir]);

    // Bare filename
    await bridge.openMarkdownPreview("GUIDE.md", repoDir);
    assert.equal(mock.calls.executeCommand.length, 1);
    assert.equal(mock.calls.executeCommand[0]?.command, "markdown.showPreviewToSide");
    assert.equal((mock.calls.executeCommand[0]?.args[0] as MockUri).fsPath, mdFile);

    // Repo-prefixed path
    resetCalls(mock.calls);
    await bridge.openMarkdownPreview("my-app/docs/GUIDE.md", repoDir);
    assert.equal(mock.calls.executeCommand.length, 1);
    assert.equal((mock.calls.executeCommand[0]?.args[0] as MockUri).fsPath, mdFile);

    // Escape path blocked
    resetCalls(mock.calls);
    await bridge.openMarkdownPreview("../outside/secret.md", repoDir);
    assert.equal(mock.calls.executeCommand.length, 0);
    assert.equal(mock.calls.warnings.length, 1);

    // Missing file blocked
    resetCalls(mock.calls);
    await bridge.openMarkdownPreview("MISSING.md", repoDir);
    assert.equal(mock.calls.executeCommand.length, 0);
    assert.equal(mock.calls.warnings.length, 1);

    // Fallback to openFile if markdown.showPreviewToSide throws
    resetCalls(mock.calls);
    mock.setExecuteCommandImpl(async () => {
      throw new Error("preview unavailable");
    });
    await bridge.openMarkdownPreview("GUIDE.md", repoDir);
    assert.equal(mock.calls.showTextDocument.length, 1);
    assert.equal(mock.calls.showTextDocument[0]?.fsPath, mdFile);
  } finally {
    bridge.dispose();
    mock.restore();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("workspacePanelManager openFile no longer throws when session workingDir is uncached", () => {
  const managerSource = fs.readFileSync(
    path.resolve(process.cwd(), "host/panel/workspacePanelManager.ts"),
    "utf8",
  );
  assert.equal(
    managerSource.includes("Could not resolve the session worktree."),
    false,
    "workspacePanelManager openFile must fall back to workspace resolution when baseDir is undefined",
  );
  assert.match(managerSource, /strictBase:\s*Boolean\(baseDir\)/);
});
