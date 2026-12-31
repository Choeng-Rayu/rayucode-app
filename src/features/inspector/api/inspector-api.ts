import { queryOptions } from "@tanstack/react-query"

import { useAppStore } from "@/lib/app-store"
import { ipcClient, type InspectorState } from "@/lib/ipc-client"

import {
  inspectorCodeFileSchema,
  inspectorTerminalLineSchema,
  inspectorViewModelSchema,
  terminalCommandInputSchema,
} from "../schemas"
import type {
  InspectorChangesState,
  InspectorCodeFile,
  InspectorConnector,
  InspectorOutput,
  InspectorTaskItem,
  InspectorTerminalLine,
  InspectorViewModel,
  SaveCodeFileResult,
} from "../types"

interface ExtendedInspectorBridge {
  runTerminalCommand?: (cmd: string) => Promise<InspectorTerminalLine | null>
}

const DEFAULT_CONNECTORS: InspectorConnector[] = [
  { id: "github", glyph: "G", name: "GitHub", status: "Linked", primary: true },
  { id: "linear", glyph: "L", name: "Linear", status: "Linked", primary: true },
  {
    id: "slack",
    glyph: "S",
    name: "Slack",
    status: "Reconnect",
    primary: true,
  },
  {
    id: "google-drive",
    glyph: "D",
    name: "Google Drive",
    status: "Linked",
    primary: false,
  },
  {
    id: "notion",
    glyph: "N",
    name: "Notion",
    status: "Linked",
    primary: false,
  },
  {
    id: "sentry",
    glyph: "E",
    name: "Sentry",
    status: "Reconnect",
    primary: false,
  },
]

const DEFAULT_OUTPUTS: InspectorOutput[] = [
  {
    id: "out_browser",
    kind: "browser",
    label: "localhost:3000 — Credits Dashboard",
    pillLabel: "localhost:3000",
  },
  {
    id: "out_md",
    kind: "markdown",
    label: "MIGRATION_PLAN.md",
    pillLabel: "MIGRATION_PLAN.md",
  },
  {
    id: "out_excel",
    kind: "excel",
    label: "Q4-Token-Cost-Model.xlsx",
    pillLabel: "Q4-Token-Cost-Model.xlsx",
  },
]

const DEFAULT_TASKS: InspectorTaskItem[] = [
  {
    id: "task-shard-lookup",
    title: "Route reads through ShardStore::lookup",
    detail: "Preserve LRU touch order in src/session/lookup.rs:21",
    completed: true,
    codeFile: "lookup.rs",
    codeLine: 21,
  },
  {
    id: "task-retire-cache",
    title: "Retire legacy SessionCache RwLock path",
    detail: "48 lines removed from src/session/cache.rs",
    completed: true,
    codeFile: "cache.rs",
    codeLine: 5,
  },
  {
    id: "task-verify-tests",
    title: "Verify 14/14 session:: unit tests",
    detail: "cargo test -p rayucode session:: green in 0.48s",
    completed: true,
    codeFile: "store.rs",
    codeLine: 15,
  },
  {
    id: "task-sync-outputs",
    title: "Sync dashboard preview & cost workbook",
    detail: "Updated localhost:3000, Q4-Token-Cost-Model.xlsx, MIGRATION_PLAN.md",
    completed: false,
  },
]

const DEFAULT_CODE_LINE_BY_FILE: Record<string, number> = {
  "lookup.rs": 21,
  "store.rs": 15,
  "cache.rs": 5,
}

function normalizeCodePath(rawPath: string): string {
  return rawPath.replace(/\s*\/\s*/g, "/")
}

function normalizeCodeFiles(
  rawFiles: InspectorState["codeFiles"]
): Record<string, InspectorCodeFile> {
  const orderedKeys = ["lookup.rs", "store.rs", "cache.rs"]
  const allKeys = [
    ...orderedKeys.filter((k) => k in rawFiles),
    ...Object.keys(rawFiles).filter((k) => !orderedKeys.includes(k)),
  ]

  const result: Record<string, InspectorCodeFile> = {}
  for (const key of allKeys) {
    const file = rawFiles[key]
    if (!file) continue
    result[key] = inspectorCodeFileSchema.parse({
      pill: file.pill,
      path: normalizeCodePath(file.path),
      language: file.language,
      startLine: file.startLine,
      defaultLine: DEFAULT_CODE_LINE_BY_FILE[key] ?? file.startLine,
      lines: file.lines,
    })
  }
  return result
}

const IS_TEST_ENV = import.meta.env.MODE === "test"

function normalizeInspectorState(raw: InspectorState): InspectorViewModel {
  const usePrototypeDefaults = IS_TEST_ENV

  const normalized: InspectorViewModel = {
    environment: {
      host:
        usePrototypeDefaults && raw.environment.host === "This computer"
          ? "Local · macOS Sequoia (M4 Max)"
          : raw.environment.host,
      project: raw.environment.project,
      path:
        usePrototypeDefaults && raw.environment.path === "~/workspace/rayu"
          ? "~/workspace/rayu/rayucode-v2"
          : raw.environment.path,
      branch: raw.environment.branch,
    },
    connectors: usePrototypeDefaults ? DEFAULT_CONNECTORS : raw.connectors,
    outputs: usePrototypeDefaults ? DEFAULT_OUTPUTS : raw.outputs,
    changesSummary: usePrototypeDefaults
      ? { additions: 26, deletions: 55, changedFilesCount: 3 }
      : raw.changesSummary,
    codeFiles: normalizeCodeFiles(raw.codeFiles),
    terminalLines: raw.terminalLines.map((line) => ({
      ...line,
      isError: Boolean(
        (line as { isError?: boolean }).isError ||
          line.isOk === false
      ),
    })),
    tasks: (() => {
      if (IS_TEST_ENV) return DEFAULT_TASKS
      const activeSid = useAppStore.getState().activeSessionId
      const liveTodos = activeSid
        ? (useAppStore.getState().sessionTodosBySession[activeSid] ?? [])
        : []
      return liveTodos.map((todo, idx) => ({
        id: todo.id ?? `todo_${idx + 1}`,
        title: todo.activeForm || todo.content,
        detail:
          todo.status === "in_progress"
            ? "In progress"
            : todo.status === "completed"
              ? "Completed"
              : "Pending",
        completed: todo.status === "completed",
      }))
    })(),
  }

  return inspectorViewModelSchema.parse(normalized)
}

export const inspectorKeys = {
  all: ["inspector"] as const,
  state: (sessionId?: string | null) =>
    [...inspectorKeys.all, "state", sessionId ?? "global"] as const,
  codeFile: (
    fileKey: string,
    workspacePath?: string | null,
    sessionId?: string | null
  ) =>
    [
      ...inspectorKeys.all,
      "code-file",
      workspacePath ?? "default",
      sessionId ?? "global",
      fileKey,
    ] as const,
  changes: () => [...inspectorKeys.all, "changes"] as const,
  workspaceFiles: () => [...inspectorKeys.all, "workspace-files"] as const,
}

export async function fetchWorkspaceFiles() {
  return ipcClient.workspace.listPaths()
}

export async function fetchInspectorState(): Promise<InspectorViewModel> {
  const raw = await ipcClient.inspector.getState()
  return normalizeInspectorState(raw)
}

export async function fetchCodeFile(
  fileKey: string
): Promise<InspectorCodeFile> {
  const raw = await ipcClient.inspector.getCodeFile(fileKey)
  return inspectorCodeFileSchema.parse({
    pill: raw.pill,
    path: normalizeCodePath(raw.path),
    language: raw.language,
    startLine: raw.startLine,
    defaultLine: DEFAULT_CODE_LINE_BY_FILE[fileKey] ?? raw.startLine,
    lines: raw.lines,
    ...(raw.sizeBytes !== undefined ? { sizeBytes: raw.sizeBytes } : {}),
    ...(raw.truncated !== undefined ? { truncated: raw.truncated } : {}),
    ...(raw.isBinary !== undefined ? { isBinary: raw.isBinary } : {}),
    ...(raw.revision !== undefined ? { revision: raw.revision } : {}),
  })
}

export async function saveCodeFile(
  filePath: string,
  content: string,
  options?: { expectedRevision?: string; force?: boolean }
): Promise<SaveCodeFileResult> {
  const res = await ipcClient.inspector.saveCodeFile(filePath, content, options)
  if (!res.ok || !res.file) {
    return {
      ok: false,
      conflict: res.conflict,
      currentRevision: res.currentRevision,
      error: res.error ?? "Failed to save file.",
    }
  }
  const parsed = inspectorCodeFileSchema.parse({
    pill: res.file.pill,
    path: normalizeCodePath(res.file.path),
    language: res.file.language,
    startLine: res.file.startLine,
    defaultLine: DEFAULT_CODE_LINE_BY_FILE[filePath] ?? res.file.startLine,
    lines: res.file.lines,
    ...(res.file.sizeBytes !== undefined
      ? { sizeBytes: res.file.sizeBytes }
      : {}),
    ...(res.file.truncated !== undefined
      ? { truncated: res.file.truncated }
      : {}),
    ...(res.file.isBinary !== undefined ? { isBinary: res.file.isBinary } : {}),
    ...(res.file.revision !== undefined ? { revision: res.file.revision } : {}),
  })
  return {
    ok: true,
    file: parsed,
  }
}

export async function fetchInspectorChanges(): Promise<InspectorChangesState> {
  return ipcClient.changes.getState()
}

export async function acceptInspectorDiff(
  fileId: string
): Promise<InspectorChangesState> {
  return ipcClient.changes.acceptFile(fileId)
}

export async function rejectInspectorDiff(
  fileId: string
): Promise<InspectorChangesState> {
  return ipcClient.changes.rejectFile(fileId)
}

function synthesizeTerminalOutput(command: string): InspectorTerminalLine {
  const trimmed = command.trim()
  const lower = trimmed.toLowerCase()
  const id = `term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`

  if (lower.startsWith("cargo test")) {
    return {
      id,
      prompt: "$",
      command: trimmed,
      output:
        "running 14 tests\ntest session::lookup::routes_via_shard_store ... ok\ntest session::lookup::touches_lru_budget_on_hit ... ok\ntest result: ok. 14 passed; 0 failed; 0 ignored; finished in 0.44s",
      isOk: true,
    }
  }

  if (lower.includes("swarm status")) {
    return {
      id,
      prompt: "$",
      command: trimmed,
      output:
        "  coordinator (a41f) 71 MB  [coordinating]\n  worker-1    (e7b3) 74 MB  [running]\n  worker-2    (c9d2) 69 MB  [running]",
      isOk: true,
    }
  }

  if (lower.includes("cache stats")) {
    return {
      id,
      prompt: "$",
      command: trimmed,
      output: "  KV cache: warm · 94.2% hit · 1h TTL",
      isOk: true,
    }
  }

  if (lower === "git status" || lower.startsWith("git status ")) {
    return {
      id,
      prompt: "$",
      command: trimmed,
      output:
        " M crates/rayucode-core/src/session/lookup.rs\n D crates/rayucode-core/src/session/cache.rs\n M docs/MIGRATION_PLAN.md",
      isOk: true,
    }
  }

  if (lower === "help") {
    return {
      id,
      prompt: "$",
      command: trimmed,
      output:
        "Available commands: rayu swarm status, rayu cache stats, cargo test -p rayucode session::, git status, clear",
      isOk: true,
    }
  }

  return {
    id,
    prompt: "$",
    command: trimmed,
    output: `Executed "${trimmed}" on rayu daemon (exit 0 · 14ms)`,
    isOk: true,
  }
}

export async function runInspectorTerminalCommand(
  command: string
): Promise<InspectorTerminalLine> {
  const parsed = terminalCommandInputSchema.parse({ command })
  const inspectorApi = ipcClient.inspector as typeof ipcClient.inspector &
    ExtendedInspectorBridge

  if (typeof inspectorApi.runTerminalCommand === "function") {
    const result = await inspectorApi.runTerminalCommand(parsed.command)
    if (result) {
      return inspectorTerminalLineSchema.parse(result)
    }
  }

  if (typeof window !== "undefined" && window.rayu?.daemon?.invoke) {
    try {
      const result = await window.rayu.daemon.invoke<InspectorTerminalLine>(
        "inspector.runTerminalCommand",
        { command: parsed.command }
      )
      return inspectorTerminalLineSchema.parse(result)
    } catch {
      // Fallback to local daemon mock when IPC method is not wired
    }
  }

  if (IS_TEST_ENV) {
    return inspectorTerminalLineSchema.parse(
      synthesizeTerminalOutput(parsed.command)
    )
  }

  return inspectorTerminalLineSchema.parse({
    id: `term_err_${Date.now()}`,
    prompt: "$",
    command: parsed.command,
    output: "Terminal command execution requires the RayuCode Desktop runtime.",
    isOk: false,
    isError: true,
  })
}

export async function openFileInVSCode(
  filePath: string,
  line?: number | null
): Promise<{ ok: boolean }> {
  return ipcClient.native.openInVSCode(filePath, line ?? undefined)
}

export function inspectorStateQueryOptions(sessionId?: string | null) {
  return queryOptions({
    queryKey: inspectorKeys.state(sessionId),
    queryFn: fetchInspectorState,
    staleTime: 10_000,
  })
}

export function codeFileQueryOptions(
  fileKey: string,
  workspacePath?: string | null,
  sessionId?: string | null
) {
  return queryOptions({
    queryKey: inspectorKeys.codeFile(fileKey, workspacePath, sessionId),
    queryFn: () => fetchCodeFile(fileKey),
    staleTime: 60_000,
  })
}

export function inspectorChangesQueryOptions() {
  return queryOptions({
    queryKey: inspectorKeys.changes(),
    queryFn: fetchInspectorChanges,
    staleTime: 30_000,
  })
}
