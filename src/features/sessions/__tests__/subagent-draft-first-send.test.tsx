import "@testing-library/jest-dom/vitest"
import * as React from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type AgentsState } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { HomeView } from "../components/home-view"
import { SessionComposer } from "../components/composer"
import {
  applyStagedSubagentDraft,
  getHomeSubagentTargetKey,
  getWorkspaceSubagentTargetKey,
  useSubagentDraftStore,
} from "../subagent-draft"
import type { ModelOption } from "../types"

vi.mock("../components/model-effort-popover", () => ({
  ModelEffortPopover: (props: {
    subagentDraft?: boolean
    subagentLoading?: boolean
    subagentTargetKey?: string
    subagentModel?: string | null
    subagentEffort?: string | null
    globalSubagentEffort?: string | null
    supportsSubagentEffort?: boolean
    onSelectSubagentEffort?: (input: {
      effort: string
      scope: "session" | "global"
    }) => unknown
    subagentSessionOverride?: string | null
    providerDefaultSubagentModel?: string | null
    canUseSessionSubagentScope?: boolean
    onSelectSubagentModel?: (input: {
      model: string
      scope: "session" | "global"
    }) => unknown
  }) => (
    <div
      data-testid="stub-subagent-popover"
      data-draft={String(Boolean(props.subagentDraft))}
      data-loading={String(Boolean(props.subagentLoading))}
      data-target-key={props.subagentTargetKey ?? ""}
      data-can-session={String(Boolean(props.canUseSessionSubagentScope))}
      data-model={props.subagentModel ?? ""}
      data-effort={props.subagentEffort ?? ""}
      data-global-effort={props.globalSubagentEffort ?? ""}
      data-supports-effort={String(Boolean(props.supportsSubagentEffort))}
      data-session-override={props.subagentSessionOverride ?? ""}
      data-provider-default={props.providerDefaultSubagentModel ?? ""}
    >
      <button
        type="button"
        data-testid="stub-pick-effort-session"
        onClick={() =>
          void props.onSelectSubagentEffort?.({
            scope: "session",
            effort: "xhigh",
          })
        }
      />
      <button
        type="button"
        data-testid="stub-pick-effort-global"
        onClick={() =>
          void props.onSelectSubagentEffort?.({
            scope: "global",
            effort: "low",
          })
        }
      />
      <button
        type="button"
        data-testid="stub-pick-effort-default"
        onClick={() =>
          void props.onSelectSubagentEffort?.({
            scope: "session",
            effort: "default",
          })
        }
      />
      <button
        type="button"
        data-testid="stub-pick-session-b"
        onClick={() =>
          void props.onSelectSubagentModel?.({
            scope: "session",
            model: "openai:gpt-b",
          })
        }
      />
      <button
        type="button"
        data-testid="stub-pick-global"
        onClick={() =>
          void props.onSelectSubagentModel?.({
            scope: "global",
            model: "rayu:global-a",
          })
        }
      />
    </div>
  ),
}))

function makeAgentsState(
  sessionId: string | null,
  subagentModel: string | null = null,
  extra?: Partial<AgentsState>,
): AgentsState {
  return {
    sessionId,
    subagentModel,
    inheritModel: "rayu:main-c",
    defaults: {
      swarm: "rayu:global-a",
      review: null,
      judge: null,
      memory: null,
      ambient: null,
    },
    overrides: {
      swarm: null,
      review: null,
      judge: null,
      memory: null,
      ambient: null,
    },
    effective: {
      swarm: subagentModel ?? "rayu:global-a",
      review: null,
      judge: null,
      memory: null,
      ambient: null,
    },
    profiles: [],
    globalProfiles: [],
    sessionProfiles: [],
    swarmAllowlist: [],
    models: [],
    routes: [],
    configPath: "~/.rayu/config.toml",
    daemonConnected: true,
    daemonError: null,
    ...extra,
  }
}

function makeSessionSummary(id: string) {
  return {
    id,
    title: "Draft chat",
    project: "rayucode-app",
    workingDir: "/tmp/rayucode-app",
    checkout: "main",
    branch: "main",
    updatedAt: new Date().toISOString(),
    modelId: "default",
    modelLabel: "Default",
    effort: "",
    permissionMode: "default",
    kvWarmPct: 0,
    creditsUsed: 0,
  }
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver =
      ResizeObserverStub as unknown as typeof ResizeObserver
  }
})

function renderWithProviders(
  ui: React.ReactElement,
  client = createQueryClient(),
) {
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
      </QueryClientProvider>,
    ),
  }
}

describe("Desktop subagent draft and first-send pipeline", () => {
  beforeEach(() => {
    window.localStorage.clear()
    useSubagentDraftStore.setState({ stagedByTarget: {}, stagedEffortByTarget: {} })
    useAppStore.setState({
      activeSessionId: null,
      activeRoute: "home",
      activeDraft: {
        draftId: "draft_100",
        workingDir: "/tmp/rayucode-app",
        workspaceId: null,
        createdAt: 100,
      },
      activeWorkspacePath: "/tmp/rayucode-app",
      pendingStreamPrompt: null,
    })
    vi.spyOn(ipcClient.harness, "setPermissionMode").mockResolvedValue({
      ok: true,
    } as Awaited<ReturnType<typeof ipcClient.harness.setPermissionMode>>)
    vi.spyOn(ipcClient.harness, "stagePromptEffort").mockImplementation(
      () => {},
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    cleanup()
  })

  it("stages session choices locally on Home per draft identity without engine writes, and routes Global normally", async () => {
    vi.spyOn(ipcClient.agents, "getState").mockResolvedValue(
      makeAgentsState(null, null, {
        defaults: { ...makeAgentsState(null).defaults, swarm: "rayu:global-a" },
      }),
    )
    const setSubSpy = vi
      .spyOn(ipcClient.agents, "setSubagentModel")
      .mockResolvedValue(makeAgentsState(null))

    const client = createQueryClient()
    const { rerender } = renderWithProviders(
      <SessionComposer mode="home" />,
      client,
    )
    const popover = screen.getByTestId("stub-subagent-popover")
    expect(popover).toHaveAttribute("data-draft", "true")
    expect(popover).toHaveAttribute("data-can-session", "true")
    expect(popover).toHaveAttribute("data-loading", "false")

    fireEvent.click(screen.getByTestId("stub-pick-session-b"))
    await waitFor(() =>
      expect(popover).toHaveAttribute("data-model", "openai:gpt-b"),
    )
    expect(setSubSpy).not.toHaveBeenCalled()

    const draft1Key = getHomeSubagentTargetKey(useAppStore.getState())
    expect(popover).toHaveAttribute("data-target-key", draft1Key)

    // Opening another draft leaves the original staged choice intact and isolated.
    useAppStore.setState({
      activeDraft: {
        draftId: "draft_200",
        workingDir: "/tmp/other-project",
        workspaceId: null,
        createdAt: 200,
      },
    })
    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <SessionComposer mode="home" />
        </TooltipProvider>
      </QueryClientProvider>,
    )
    await waitFor(() =>
      expect(screen.getByTestId("stub-subagent-popover")).toHaveAttribute(
        "data-target-key",
        getHomeSubagentTargetKey(useAppStore.getState()),
      ),
    )
    expect(screen.getByTestId("stub-subagent-popover")).toHaveAttribute(
      "data-model",
      "",
    )
    expect(useSubagentDraftStore.getState().stagedByTarget[draft1Key]).toBe(
      "openai:gpt-b",
    )

    // Explicit global scope still dispatches a real global write on drafts.
    fireEvent.click(screen.getByTestId("stub-pick-global"))
    await waitFor(() => expect(setSubSpy).toHaveBeenCalledTimes(1))
    expect(setSubSpy.mock.calls[0]?.[0]).toMatchObject({
      model: "rayu:global-a",
      scope: "global",
    })
  })

  it("keeps This chat disabled during unresolved/mismatched workspace state and enables it once matched without reopening", async () => {
    useAppStore.setState({
      activeSessionId: "chat-a",
      activeRoute: "workspace",
    })
    let resolvedState = makeAgentsState("chat-b", "openai:other")
    vi.spyOn(ipcClient.agents, "getState").mockImplementation(
      async () => resolvedState,
    )
    const setSubSpy = vi
      .spyOn(ipcClient.agents, "setSubagentModel")
      .mockResolvedValue(makeAgentsState("chat-a", "openai:gpt-b"))

    const { client } = renderWithProviders(<SessionComposer mode="workspace" />)
    const popover = screen.getByTestId("stub-subagent-popover")
    expect(popover).toHaveAttribute("data-draft", "false")
    await waitFor(() =>
      expect(popover).toHaveAttribute("data-can-session", "false"),
    )
    expect(popover).toHaveAttribute("data-loading", "true")
    expect(popover).toHaveAttribute("data-session-override", "")

    // Clicking while mismatched is blocked by the handler guard and never writes to chat-b.
    fireEvent.click(screen.getByTestId("stub-pick-session-b"))
    await new Promise((r) => setTimeout(r, 30))
    expect(setSubSpy).not.toHaveBeenCalled()

    resolvedState = makeAgentsState("chat-a", "openai:pinned", {
      subagentSessionOverride: "openai:pinned",
      providerDefaultSubagentModel: "rayu:hosted-default",
    })
    await client.invalidateQueries({ queryKey: ["agents"] })

    await waitFor(() => {
      const el = screen.getByTestId("stub-subagent-popover")
      expect(el).toHaveAttribute("data-can-session", "true")
      expect(el).toHaveAttribute("data-loading", "false")
      expect(el).toHaveAttribute("data-session-override", "openai:pinned")
      expect(el).toHaveAttribute("data-provider-default", "rayu:hosted-default")
    })

    fireEvent.click(screen.getByTestId("stub-pick-session-b"))
    await waitFor(() => expect(setSubSpy).toHaveBeenCalledTimes(1))
    expect(setSubSpy.mock.calls[0]?.[0]).toMatchObject({
      model: "openai:gpt-b",
      scope: "session",
      sessionId: "chat-a",
    })
  })

  it("applies staged B to the new session before dispatching the first Home prompt (P2)", async () => {
    const order: string[] = []
    vi.spyOn(ipcClient.agents, "getState").mockResolvedValue(
      makeAgentsState(null),
    )
    vi.spyOn(ipcClient.sessions, "createSession").mockImplementation(
      async () => {
        order.push("create")
        return makeSessionSummary("sess-created-1") as never
      },
    )
    vi.spyOn(ipcClient.agents, "setSubagentModel").mockImplementation(
      async (input) => {
        order.push(`apply:${input.sessionId}:${input.model}:${input.scope}`)
        return makeAgentsState(input.sessionId ?? null, input.model)
      },
    )

    renderWithProviders(<HomeView />)
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    useSubagentDraftStore.getState().setStaged(targetKey, "openai:gpt-b")

    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Hello first task" } })
    fireEvent.click(screen.getByTestId("composer-send-btn"))

    await waitFor(() => {
      expect(useAppStore.getState().pendingStreamPrompt?.sessionId).toBe(
        "sess-created-1",
      )
    })
    order.push("pending-stream")
    expect(order[0]).toBe("create")
    expect(order[1]).toBe("apply:sess-created-1:openai:gpt-b:session")
    expect(useAppStore.getState().pendingStreamPrompt?.prompt).toBe(
      "Hello first task",
    )
    expect(
      useSubagentDraftStore.getState().stagedByTarget[targetKey],
    ).toBeUndefined()
  })

  it("retains session and prompt when applying staged choice fails, and Retry neither creates a second session nor loses input (P4)", async () => {
    vi.spyOn(ipcClient.agents, "getState").mockResolvedValue(
      makeAgentsState(null),
    )
    const createSpy = vi
      .spyOn(ipcClient.sessions, "createSession")
      .mockResolvedValue(makeSessionSummary("sess-created-retry") as never)
    let failApply = true
    const setSubSpy = vi
      .spyOn(ipcClient.agents, "setSubagentModel")
      .mockImplementation(async (input) => {
        if (failApply) throw new Error("Engine rejected subagent model")
        return makeAgentsState(input.sessionId ?? null, input.model)
      })

    renderWithProviders(<HomeView />)
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    useSubagentDraftStore.getState().setStaged(targetKey, "openai:gpt-b")

    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Preserve my prompt" } })
    fireEvent.click(screen.getByTestId("composer-send-btn"))

    await waitFor(() => {
      expect(setSubSpy).toHaveBeenCalledTimes(1)
      expect((input as HTMLTextAreaElement).value).toBe("Preserve my prompt")
    })
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().pendingStreamPrompt).toBeNull()
    expect(useSubagentDraftStore.getState().stagedByTarget[targetKey]).toBe(
      "openai:gpt-b",
    )

    failApply = false
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(() => {
      expect(useAppStore.getState().pendingStreamPrompt?.sessionId).toBe(
        "sess-created-retry",
      )
    })
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(setSubSpy).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().pendingStreamPrompt?.prompt).toBe(
      "Preserve my prompt",
    )
  })

  it("keeps draft and input without engine writes when session creation fails, and blocks unavailable staged models before apply (P4/P8)", async () => {
    vi.spyOn(ipcClient.agents, "getState").mockResolvedValue(
      makeAgentsState(null),
    )
    const createSpy = vi
      .spyOn(ipcClient.sessions, "createSession")
      .mockRejectedValueOnce(new Error("daemon offline"))
      .mockResolvedValue(makeSessionSummary("sess-created-locked") as never)
    const setSubSpy = vi
      .spyOn(ipcClient.agents, "setSubagentModel")
      .mockRejectedValue(new Error("should not be called"))

    const client = createQueryClient()
    const lockedModel: ModelOption = {
      id: "gpt-b",
      label: "GPT B",
      provider: "openai",
      available: false,
      accessStatus: "request_required",
    }
    client.setQueryData(["models", "catalog"], [lockedModel])
    vi.spyOn(ipcClient.models, "list").mockResolvedValue([lockedModel])

    renderWithProviders(<HomeView />, client)
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    useSubagentDraftStore.getState().setStaged(targetKey, "openai:gpt-b")

    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Keep me safe" } })
    fireEvent.click(screen.getByTestId("composer-send-btn"))

    await waitFor(() =>
      expect((input as HTMLTextAreaElement).value).toBe("Keep me safe"),
    )
    expect(setSubSpy).not.toHaveBeenCalled()
    expect(useSubagentDraftStore.getState().stagedByTarget[targetKey]).toBe(
      "openai:gpt-b",
    )
    expect(useAppStore.getState().pendingStreamPrompt).toBeNull()

    // Now creation succeeds, but the staged model is locked in the catalog: no apply and no prompt send.
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(2))
    await new Promise((r) => setTimeout(r, 30))
    expect(setSubSpy).not.toHaveBeenCalled()
    expect(useAppStore.getState().pendingStreamPrompt).toBeNull()
    expect((input as HTMLTextAreaElement).value).toBe("Keep me safe")
  })

  it("isolates the same draft ID across projects and accepts a timed-out write only after scoped readback", async () => {
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    expect(
      getHomeSubagentTargetKey({
        activeDraft: { draftId: "draft_100", workingDir: "/other" },
      }),
    ).not.toBe(targetKey)
    useSubagentDraftStore.getState().setStaged(targetKey, "inherit")
    vi.spyOn(ipcClient.agents, "setSubagentModel").mockRejectedValue(
      new Error("timeout"),
    )
    const status = vi
      .spyOn(ipcClient.agents, "getState")
      .mockResolvedValueOnce(
        makeAgentsState("other", null, { subagentSessionOverride: "inherit" }),
      )
      .mockResolvedValueOnce(
        makeAgentsState("chat-a", null, { subagentSessionOverride: "inherit" }),
      )
    const submit = () =>
      applyStagedSubagentDraft(
        { sessionId: "chat-a", targetKey },
        createQueryClient(),
      )
    expect((await submit()).ok).toBe(false)
    expect(await submit()).toEqual({ ok: true, applied: true })
    expect(status).toHaveBeenCalledWith("chat-a")
    expect(
      useSubagentDraftStore.getState().stagedByTarget[targetKey],
    ).toBeUndefined()
  })

  it("keeps the fallback bridge scoped to the chat that made the change", async () => {
    const write = (model: string) => ipcClient.agents.setSubagentModel({sessionId: "chat-a", model, scope: "session"})
    const global = await ipcClient.agents.getState()
    const state = await write("inherit")
    expect(state.sessionId).toBe("chat-a")
    expect((await ipcClient.agents.getState("chat-b")).subagentModel).toBeNull()
    expect((await ipcClient.agents.getState("chat-a")).subagentSessionOverride).toBe("inherit")
    expect((await ipcClient.agents.getState()).defaults.swarm).toBe(global.defaults.swarm)
    expect((await write("default")).subagentSessionOverride).toBeNull()
  })

  it("keeps the pending choice if permission sync fails and sends once on retry", async () => {
    const create = vi.spyOn(ipcClient.sessions,"createSession").mockResolvedValue(makeSessionSummary("chat-a") as never)
    const save = vi.spyOn(ipcClient.agents,"setSubagentModel").mockResolvedValue(makeAgentsState("chat-a","inherit"))
    vi.mocked(ipcClient.harness.setPermissionMode).mockResolvedValueOnce({ok:false,error:"Busy"} as Awaited<ReturnType<typeof ipcClient.harness.setPermissionMode>>)
    const key = getHomeSubagentTargetKey(useAppStore.getState())
    useSubagentDraftStore.getState().setStaged(key,"inherit")
    renderWithProviders(<HomeView />)
    const input = screen.getByRole("textbox")
    fireEvent.change(input,{target:{value:"Keep this choice"}})
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(()=>expect(ipcClient.harness.setPermissionMode).toHaveBeenCalledTimes(1))
    expect(useSubagentDraftStore.getState().stagedByTarget[key]).toBe("inherit")
    expect(useAppStore.getState().pendingStreamPrompt).toBeNull()
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(()=>expect(useAppStore.getState().pendingStreamPrompt?.sessionId).toBe("chat-a"))
    expect(create).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
    expect(useSubagentDraftStore.getState().stagedByTarget[key]).toBeUndefined()
  })

  it("does not accept a successful write response for a different chat", async () => {
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    useSubagentDraftStore.getState().setStaged(targetKey, "inherit")
    vi.spyOn(ipcClient.agents, "setSubagentModel").mockResolvedValue(makeAgentsState("other", "inherit"))
    const result = await applyStagedSubagentDraft({sessionId: "chat-a", targetKey}, createQueryClient())
    expect(result.ok).toBe(false)
    expect(useSubagentDraftStore.getState().stagedByTarget[targetKey]).toBe("inherit")
  })

  it("applyStagedSubagentDraft is a no-op without a staged value and isolates workspace keys", async () => {
    const client = createQueryClient()
    const setSubSpy = vi.spyOn(ipcClient.agents, "setSubagentModel")
    const res = await applyStagedSubagentDraft(
      { sessionId: "chat-live", targetKey: "missing" },
      client,
    )
    expect(res).toEqual({ ok: true, applied: false })
    expect(setSubSpy).not.toHaveBeenCalled()
    expect(getWorkspaceSubagentTargetKey("chat-live")).not.toBe(
      getWorkspaceSubagentTargetKey(null, "/tmp/rayucode-app"),
    )
  })

  it("stages session subagent effort independently of model on Home, and routes Global effort only on explicit intent", async () => {
    vi.spyOn(ipcClient.agents, "getState").mockResolvedValue(
      makeAgentsState(null, null, { supportsSubagentEffort: true }),
    )
    const setEffortSpy = vi
      .spyOn(ipcClient.agents, "setSubagentEffort")
      .mockResolvedValue(makeAgentsState(null, null, { globalSubagentEffort: "low", supportsSubagentEffort: true }))
    const setModelSpy = vi.spyOn(ipcClient.agents, "setSubagentModel")

    renderWithProviders(<SessionComposer mode="home" />)
    const popover = screen.getByTestId("stub-subagent-popover")
    await waitFor(() => expect(popover).toHaveAttribute("data-supports-effort", "true"))

    fireEvent.click(screen.getByTestId("stub-pick-effort-session"))
    await waitFor(() => expect(popover).toHaveAttribute("data-effort", "xhigh"))
    expect(setEffortSpy).not.toHaveBeenCalled()
    expect(setModelSpy).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId("stub-pick-session-b"))
    await waitFor(() => expect(popover).toHaveAttribute("data-model", "openai:gpt-b"))
    expect(popover).toHaveAttribute("data-effort", "xhigh")

    fireEvent.click(screen.getByTestId("stub-pick-effort-global"))
    await waitFor(() => expect(setEffortSpy).toHaveBeenCalledTimes(1))
    expect(setEffortSpy.mock.calls[0]?.[0]).toEqual({
      effort: "low",
      scope: "global",
      sessionId: undefined,
    })
    expect(popover).toHaveAttribute("data-effort", "xhigh")
  })

  it("applies staged effort to the new session before first send, retains effort on failure, and retries once", async () => {
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    vi.spyOn(ipcClient.agents, "getState").mockResolvedValue(
      makeAgentsState(null, null, { supportsSubagentEffort: true }),
    )
    const createSpy = vi
      .spyOn(ipcClient.sessions, "createSession")
      .mockResolvedValue(makeSessionSummary("sess-effort-1") as never)
    let failEffort = true
    const setEffortSpy = vi
      .spyOn(ipcClient.agents, "setSubagentEffort")
      .mockImplementation(async (input) => {
        if (failEffort) throw new Error("engine busy")
        return makeAgentsState(input.sessionId ?? null, null, {
          subagentEffort: input.effort === "default" ? null : input.effort,
          supportsSubagentEffort: true,
        })
      })
    const setModelSpy = vi
      .spyOn(ipcClient.agents, "setSubagentModel")
      .mockImplementation(async (input) =>
        makeAgentsState(input.sessionId ?? null, input.model),
      )

    useSubagentDraftStore.getState().setStaged(targetKey, "openai:gpt-b")
    useSubagentDraftStore.getState().setStagedEffort(targetKey, "high")
    renderWithProviders(<HomeView />)
    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "Effort first send" } })
    fireEvent.click(screen.getByTestId("composer-send-btn"))

    await waitFor(() => expect(setEffortSpy).toHaveBeenCalledTimes(1))
    expect(useSubagentDraftStore.getState().stagedEffortByTarget[targetKey]).toBe("high")
    expect(useAppStore.getState().pendingStreamPrompt).toBeNull()

    failEffort = false
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(() =>
      expect(useAppStore.getState().pendingStreamPrompt?.sessionId).toBe("sess-effort-1"),
    )
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(setEffortSpy).toHaveBeenCalledTimes(2)
    expect(setEffortSpy.mock.calls[1]?.[0]).toMatchObject({
      effort: "high",
      scope: "session",
      sessionId: "sess-effort-1",
    })
    expect(setModelSpy).toHaveBeenCalledTimes(1)
    expect(setModelSpy.mock.calls[0]?.[0]).toMatchObject({
      model: "openai:gpt-b",
      scope: "session",
      sessionId: "sess-effort-1",
    })
    expect(useSubagentDraftStore.getState().stagedByTarget[targetKey]).toBeUndefined()
    expect(useSubagentDraftStore.getState().stagedEffortByTarget[targetKey]).toBeUndefined()
  })

  it("accepts a timed-out effort write only after scoped readback and default clears only effort in fallback transport", async () => {
    const targetKey = getHomeSubagentTargetKey(useAppStore.getState())
    useSubagentDraftStore.getState().setStagedEffort(targetKey, "medium")
    vi.spyOn(ipcClient.agents, "setSubagentEffort").mockRejectedValueOnce(new Error("timeout"))
    const getStateSpy = vi
      .spyOn(ipcClient.agents, "getState")
      .mockResolvedValueOnce(makeAgentsState("other-chat", null, { subagentEffort: "medium" }))
      .mockResolvedValueOnce(makeAgentsState("chat-a", null, { subagentEffort: "medium" }))

    const submit = () =>
      applyStagedSubagentDraft({ sessionId: "chat-a", targetKey }, createQueryClient())
    expect((await submit()).ok).toBe(false)
    expect(await submit()).toEqual({ ok: true, applied: true })
    expect(getStateSpy).toHaveBeenLastCalledWith("chat-a")

    vi.restoreAllMocks()
    await ipcClient.agents.setSubagentModel({ sessionId: "effort-fallback-chat", model: "inherit", scope: "session" })
    const pinned = await ipcClient.agents.setSubagentEffort({ sessionId: "effort-fallback-chat", effort: "low", scope: "session" })
    expect(pinned.subagentEffort).toBe("low")
    expect(pinned.subagentModel).toBe("inherit")
    expect((await ipcClient.agents.getState("effort-fallback-other")).subagentEffort).toBeNull()
    const cleared = await ipcClient.agents.setSubagentEffort({ sessionId: "effort-fallback-chat", effort: "default", scope: "session" })
    expect(cleared.subagentEffort).toBeNull()
    expect(cleared.subagentModel).toBe("inherit")
  })
})
