import { afterEach, expect, it, vi } from "vitest"
import { indexWorkspaceFolders, normalizeWorkspacePathKey, pathMatchesWorkspaceFolder } from "../platform-paths"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
})

it("shares overlapping inspector and changes reads but refreshes on the next request", async () => {
  const getChanges = vi.fn().mockResolvedValue({
    branch: "main", totalAdditions: 2, totalDeletions: 0, files: [],
  })
  vi.stubGlobal("rayu", { git: { getChanges } })
  const { ipcClient } = await import("../ipc-client")
  const [inspector] = await Promise.all([
    ipcClient.inspector.getState(), ipcClient.changes.getState(),
  ])
  expect(inspector.changesSummary.additions).toBe(2)
  expect(getChanges).toHaveBeenCalledTimes(1)
  await ipcClient.changes.getState()
  expect(getChanges).toHaveBeenCalledTimes(2)
})

it("keeps nearest project and first-match ties across platforms", () => {
  const projects = [
    { folders: ["/", "C:/"] },
    { folders: ["~/work", "C:\\Dev", "//host/share"] },
    { folders: ["~/work/app/", "C:/dev/app"] },
    { folders: ["~/WORK/app", ""] },
  ]
  const match = indexWorkspaceFolders(projects)
  for (const dir of ["/", "/src", "~/work/app", "/Users/dev/work/app/lib", "~/work/apple", "C:/", "C:/src", "c:\\DEV\\app\\src", "//host/share/sub", "relative", ""]) {
    const nearest = projects.flatMap(project => project.folders.map(folder => ({ project, folder })))
      .filter(({ folder }) => pathMatchesWorkspaceFolder(dir, folder))
      .sort((a, b) => normalizeWorkspacePathKey(b.folder).length - normalizeWorkspacePathKey(a.folder).length)[0]
    expect(match(dir), dir).toBe(nearest?.project)
  }
})

it("batches history snapshots without delaying pins or losing the last switch on exit", async () => {
  vi.useFakeTimers()
  vi.stubEnv("MODE", "production")
  vi.resetModules()
  const saveSessionStore = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal("rayu", {
    storage: { saveSessionStore },
    harness: { getHistory: async (id: string) => ({ messages: [
      { role: "user", content: id }, { role: "assistant", content: "Done" },
    ] }) },
  })
  const { ipcClient } = await import("../ipc-client")
  for (const id of ["first", "second", "third"]) {
    const turns = await ipcClient.trace.listTurns(id)
    expect(turns[0]?.userPrompt).toBe(id)
  }
  expect(saveSessionStore).not.toHaveBeenCalled()
  vi.advanceTimersByTime(250)
  expect(saveSessionStore).toHaveBeenCalledTimes(1)
  expect(saveSessionStore.mock.calls[0][0].turns).toHaveLength(3)
  const [turn] = await ipcClient.trace.listTurns("fourth")
  await ipcClient.trace.togglePin(turn.id)
  expect(saveSessionStore).toHaveBeenCalledTimes(2)
  expect(saveSessionStore.mock.calls[1][0].turns.at(-1).pinned).toBe(true)
  vi.advanceTimersByTime(500)
  expect(saveSessionStore).toHaveBeenCalledTimes(2)
  await ipcClient.trace.listTurns("last")
  window.dispatchEvent(new Event("pagehide"))
  expect(saveSessionStore).toHaveBeenCalledTimes(3)
  expect(saveSessionStore.mock.calls[2][0].turns.at(-1).sessionId).toBe("last")
})
