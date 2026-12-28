import "@testing-library/jest-dom/vitest"

import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import type { SwarmActivityModel } from "@rayu-dev/rayucode-session-core/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useLiveTraceStore, type ExecutionTurn } from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import { useChatTabs } from "@/lib/chat-tabs-store"
import { ipcClient, type SwarmAgent, type SwarmState } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { toSharedSwarmAgent } from "../adapter/desktop-swarm-adapter"
import { stopAllSwarmWorkers } from "../api/swarm-api"
import { SwarmView, swarmStateSchema } from "../index"

const MAIN = "session_owl_1798366835633_15f3"
const FOX = "session_fox_1798366835700_1a2b"

function agent(id: string, name: string, more: Partial<SwarmAgent> = {}): SwarmAgent {
  return {
    id,
    name,
    sessionId: id,
    kind: "worker",
    role: "Agent",
    worktree: "shop",
    worktreePath: "/work/shop",
    state: "running",
    task: "",
    model: "Sonnet 5.6",
    todoLane: [],
    commands: [],
    ...more,
  }
}

function createSwarm(more: Partial<SwarmState> = {}): SwarmState {
  return {
    swarmId: "swm_a41f",
    title: "Swarm · owl",
    planVersion: "plan v3",
    available: true,
    updatedAtMs: 1,
    agents: [
      agent(MAIN, "owl", { kind: "coordinator", role: "Coordinator", isCoordinator: true, state: "coordinating" }),
      agent(FOX, "fox", { taskLabel: "Login page" }),
      agent("session_bat_1798366835800_3c4d", "bat", { taskLabel: "Cart", state: "paused", canResume: true }),
    ],
    messages: [
      {
        id: "1",
        kind: "dm",
        tag: "dm",
        from: "owl",
        fromId: MAIN,
        to: "fox",
        toId: FOX,
        text: "Use the form from `src/form.tsx`.",
        timestampMs: 1_798_366_840_000,
      },
    ],
    planScopes: [],
    worktrees: [],
    ...more,
  }
}

const IDLE: SwarmState = {
  swarmId: "idle",
  title: "No active swarm",
  planVersion: "plan v1",
  agents: [],
  messages: [],
  planScopes: [],
  worktrees: [],
  available: true,
}

describe("Swarm view on Desktop", () => {
  let state: SwarmState

  function show(embedded = false) {
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <SwarmView embedded={embedded} />
      </QueryClientProvider>
    )
  }
  const openTab = (name: "board" | "agents" | "graph") =>
    fireEvent.click(screen.getByTestId(`swarm-tab-${name}`))
  const ask = (requestId: string, sessionId: string, description: string) =>
    act(() =>
      useAppStore.getState().setPendingPermission({
        requestId,
        sessionId,
        toolName: "bash",
        description,
      })
    )

  beforeEach(() => {
    window.localStorage.clear()
    state = createSwarm()
    useAppStore.setState({
      activeSessionId: MAIN,
      pendingPermission: null,
      pendingPermissionsBySession: {},
      swarmTab: { open: false, mode: "split" },
      swarmTabTurnActivity: null,
      sessionSwarmSnapshotBySession: {},
      sessionSwarmPushMessagesBySession: {},
    })
    const answer = async () => structuredClone(state)
    vi.spyOn(ipcClient.swarm, "getState").mockImplementation(answer)
    vi.spyOn(ipcClient.swarm, "toggleAgentState").mockImplementation(answer)
    vi.spyOn(ipcClient.swarm, "stopAll").mockImplementation(answer)
    vi.spyOn(ipcClient.swarm, "sendDm").mockImplementation(answer)
    vi.spyOn(ipcClient.swarm, "broadcast").mockImplementation(answer)
    vi.spyOn(ipcClient.swarm, "spawnWorker").mockImplementation(answer)
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      {
        id: MAIN,
        title: "Build the shop",
        project: "shop",
        checkout: "Local",
        branch: "main",
        updatedAt: "now",
        modelId: "opus",
        modelLabel: "Opus 5.6",
        effort: "high",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
    ])
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("is named after the chat that started it", async () => {
    show()
    expect(await screen.findByRole("heading", { name: "Build the shop" })).toBeInTheDocument()
    openTab("board")
    expect(screen.getByRole("article")).toHaveAccessibleName("1, Main agent to Login page")
  })

  it("answers questions of agents, which removes them from the chat, and the other way round", async () => {
    const respond = vi
      .spyOn(ipcClient.trace, "respondToPermission")
      .mockResolvedValue({ ok: true } as Awaited<ReturnType<typeof ipcClient.trace.respondToPermission>>)
    show()
    await screen.findByTestId("swarm-tab-board")
    // Through the chat of the main agent, in its own chat, and one of another swarm.
    ask("p1", MAIN, "Worker fox: Run `npm test`")
    ask("p2", FOX, "Run `npm run build`")
    ask("p3", "session_crab_1798366835900_5e6f", "Worker crab: Run `ls`")
    expect(screen.getAllByTestId("need-permission")).toHaveLength(2)
    expect(screen.getAllByText("Login page", { selector: "[data-slot=need] button" })).toHaveLength(2)

    fireEvent.click(screen.getByTestId("need-allow-once-p1"))
    await waitFor(() => expect(respond).toHaveBeenCalledWith(MAIN, "p1", "allow"))
    await waitFor(() => expect(screen.getAllByTestId("need-permission")).toHaveLength(1))
    expect(useAppStore.getState().pendingPermissionsBySession[MAIN]).toBeUndefined()

    respond.mockRejectedValueOnce(new Error("Socket closed"))
    fireEvent.click(screen.getByTestId("need-deny-p2"))
    expect(await screen.findByRole("alert")).toHaveTextContent("Socket closed")
    expect(respond).toHaveBeenLastCalledWith(FOX, "p2", "deny")

    act(() => useAppStore.getState().clearPendingPermission(FOX, "p2"))
    expect(screen.queryByTestId("needs-you")).toBeNull()
  })

  it("forgets a question that was answered elsewhere in the meantime", async () => {
    vi.spyOn(ipcClient.trace, "respondToPermission").mockRejectedValue(new Error("unknown or closed permission request"))
    show()
    await screen.findByTestId("swarm-tab-board")
    ask("p1", MAIN, "Worker fox: Run `npm test`")
    fireEvent.click(screen.getByTestId("need-allow-session-p1"))
    await waitFor(() => expect(screen.queryByTestId("needs-you")).toBeNull())
  })

  it("stops and wakes agents, one or all of them", async () => {
    show()
    await screen.findByTestId("swarm-tab-board")
    openTab("agents")
    fireEvent.click(screen.getByTestId(`agent-menu-${FOX}`))
    fireEvent.click(screen.getByTestId(`agent-stop-${FOX}`))
    await waitFor(() =>
      expect(ipcClient.swarm.toggleAgentState).toHaveBeenLastCalledWith(FOX, "running", { canResume: false })
    )
    const bat = "session_bat_1798366835800_3c4d"
    fireEvent.click(screen.getByTestId(`agent-menu-${bat}`))
    fireEvent.click(screen.getByTestId(`agent-resume-${bat}`))
    await waitFor(() =>
      expect(ipcClient.swarm.toggleAgentState).toHaveBeenLastCalledWith(bat, "paused", { canResume: true })
    )
    fireEvent.click(screen.getByTestId("swarm-menu"))
    fireEvent.click(screen.getByTestId("swarm-pause-all-btn"))
    fireEvent.click(screen.getByTestId("swarm-stop-all-yes"))
    await waitFor(() => expect(ipcClient.swarm.stopAll).toHaveBeenCalledTimes(1))
  })

  it("writes to one agent and to all", async () => {
    show()
    await screen.findByTestId("swarm-tab-board")
    openTab("board")
    const input = screen.getByTestId("write-box-input")
    fireEvent.change(input, { target: { value: "Use cents." } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(ipcClient.swarm.broadcast).toHaveBeenCalledWith("Use cents."))
    await waitFor(() => expect(input).toHaveValue(""))
    fireEvent.change(input, { target: { value: "@login" } })
    fireEvent.keyDown(input, { key: "Enter" })
    fireEvent.change(input, { target: { value: "Add a test." } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(ipcClient.swarm.sendDm).toHaveBeenCalledWith({ agentId: FOX, message: "Add a test." }))
  })

  it("starts agents when there are none, and shows them", async () => {
    state = structuredClone(IDLE)
    vi.mocked(ipcClient.swarm.spawnWorker).mockImplementation(async () => {
      state = createSwarm()
      return structuredClone(state)
    })
    show()
    fireEvent.click(await screen.findByText("Build a feature with tests"))
    expect(screen.getByTestId("swarm-launchpad-goal")).toHaveValue(
      "Implement the requested feature in an isolated worktree and add unit tests covering key paths"
    )
    fireEvent.click(screen.getByTestId("swarm-preset-single"))
    fireEvent.click(screen.getByTestId("launch-swarm-btn"))
    await waitFor(() =>
      expect(ipcClient.swarm.spawnWorker).toHaveBeenCalledWith(
        expect.objectContaining({ name: "worker-1", model: "__inherit__", role: "Worker", worktree: "new git worktree" })
      )
    )
    expect(await screen.findByTestId("swarm-tab-board")).toBeInTheDocument()
    expect(screen.queryByTestId("swarm-launchpad")).toBeNull()
  })

  it("opens an agent and the form for a new one from the left side bar", async () => {
    show()
    await screen.findByTestId("swarm-tab-board")
    act(() => useAppStore.getState().focusSwarmAgent(FOX))
    expect(screen.getByTestId("agent-inspector")).toHaveAttribute("data-agent-id", FOX)
    act(() => useAppStore.getState().requestSwarmAgent())
    expect(screen.getByTestId("spawn-worker-bar")).toBeInTheDocument()
  })

  it("opens an agent in a tab next to its main chat, or in a window", async () => {
    const openWindow = vi.spyOn(ipcClient.window, "open").mockResolvedValue(undefined as never)
    show()
    await screen.findByTestId("swarm-tab-agents")
    openTab("agents")
    const choose = (text: string) => {
      fireEvent.click(screen.getByTestId(`agent-menu-${FOX}`))
      fireEvent.click(screen.getByText(text))
    }
    const fox = {
      sessionId: FOX,
      title: "Login page",
      main: { sessionId: MAIN, title: "Build the shop" },
    }
    choose("Open in new window")
    expect(openWindow).toHaveBeenCalledWith(fox)
    choose("Open in new tab")
    const { tabs, activeId } = useChatTabs.getState()
    // The first one is the new chat that an app without chats starts with.
    expect(tabs.map((tab) => tab.chat?.sessionId)).toEqual([undefined, MAIN, FOX])
    expect(tabs.find((tab) => tab.id === activeId)?.chat).toMatchObject(fox)
  })

  it("opens an agent again with a second click in the chat, but not when the tab changes its place", async () => {
    const focus = () =>
      act(() => useAppStore.getState().openSwarmTab({ swarmId: "swm_a41f", sessionId: MAIN, focusAgentId: FOX }))
    focus()
    show(true)
    fireEvent.click(await screen.findByTestId("inspector-back"))
    fireEvent.click(screen.getByTestId("swarm-tab-mode-toggle"))
    expect(useAppStore.getState().activeWorkspaceTab).toBe("swarm")
    expect(screen.queryByTestId("agent-inspector")).toBeNull()
    focus()
    expect(screen.getByTestId("agent-inspector")).toBeInTheDocument()
    fireEvent.click(screen.getByTestId("swarm-tab-close-btn"))
    expect(useAppStore.getState().swarmTab.open).toBe(false)
  })

  it("follows the turn of its chat, which goes on while this page has taken its place", async () => {
    const starting = (status: "spawned" | "failed"): SwarmActivityModel => ({
      swarmId: "swm_a41f",
      agents: [
        {
          id: "spawn:1",
          sessionId: "spawn:1",
          name: "Search",
          kind: "worker",
          role: "worker",
          status,
          taskLabel: "Search",
          prompt: "Build the search",
          todoItems: [],
          todoCompleted: 0,
          todoTotal: 0,
          filesTouched: [],
        },
      ],
      messages: [
        {
          id: "sw-spawn-1",
          kind: "spawn",
          fromId: MAIN,
          fromName: "Main Agent",
          toId: "spawn:1",
          toName: "Search",
          tldr: "Search",
          body: "Build the search",
          status: status === "failed" ? "error" : "delivered",
          timestampMs: 1_798_366_850_000,
        },
      ],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 1,
    })
    useAppStore.getState().keepSwarmOfChat(MAIN, starting("spawned"))
    show()
    await screen.findByTestId("swarm-tab-board")
    openTab("board")
    expect(screen.getByRole("feed")).toHaveTextContent("Task. Build the search")
    act(() =>
      useLiveTraceStore.setState({
        liveTurnsBySession: {
          [MAIN]: { swarmActivity: starting("failed") } as ExecutionTurn,
        },
      })
    )
    expect(screen.getByTestId("need-not_started")).toHaveTextContent("Search could not be started")
    expect(screen.getByRole("feed")).toHaveTextContent("Not started. Build the search")
    act(() => useLiveTraceStore.setState({ liveTurnsBySession: {} }))
  })

  it("shows helpers of the chat while the engine has no swarm", async () => {
    state = structuredClone(IDLE)
    const node = {
      todoItems: [],
      todoCompleted: 0,
      todoTotal: 0,
      filesTouched: [],
      status: "running" as const,
    }
    useAppStore.getState().openSwarmTab({
      sessionId: "ses_sub_only",
      activity: {
        rootSessionId: "ses_sub_only",
        agents: [
          { ...node, id: "ses_sub_only", sessionId: "ses_sub_only", name: "coordinator", kind: "coordinator", role: "coordinator" },
          {
            ...node,
            id: "sub_audit",
            sessionId: "sub_audit",
            name: "Check the tokens",
            kind: "review",
            role: "reviewer",
            parentSessionId: "ses_sub_only",
          },
        ],
        messages: [],
        planItems: [],
        hasActiveWork: true,
        updatedAtMs: Date.now(),
      },
    })
    show()
    await screen.findByTestId("swarm-tab-board")
    openTab("agents")
    // A helper has no chat of its own.
    expect(within(screen.getByTestId("agent-roster")).getByText("Check the tokens")).toBeInTheDocument()
    expect(screen.queryByTestId("agent-chat-sub_audit")).toBeNull()

    useAppStore.getState().setSwarmTabMode("tab")
    act(() => useAppStore.getState().setActiveSession("ses_other", "Other chat"))
    expect(useAppStore.getState().activeWorkspaceTab).toBe("chat")
    act(() => useAppStore.getState().setSwarmTabMode("split"))
    act(() => useAppStore.getState().closeDocumentToContext())
    expect(useAppStore.getState().swarmTab.open).toBe(false)
    expect(useAppStore.getState().openDocTabs.some((tab) => tab.tab === "swarm")).toBe(false)
  })
})

describe("Swarm data on Desktop", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps all fields that the view needs", () => {
    const full = createSwarm({
      planScopes: [
        { id: "a", ownerRoute: "fox", description: "", statusTag: "queued", blockedBy: ["b"] },
      ],
      swarms: [{ swarmId: "swm_a41f", title: "Swarm · owl", memberCount: 3, mainSessionId: MAIN }],
    })
    full.agents.push(
      agent("spawn:1", "Docs", {
        state: "not_started",
        taskLabel: "Docs",
        progress: { done: 1, total: 2 },
        attentionKind: "question",
        waitsFor: [FOX],
        comesAfter: [FOX],
        changedFiles: ["a.ts"],
        isInTurn: true,
      })
    )
    expect(swarmStateSchema.parse(full)).toEqual(full)
  })

  it("does not take the folder of the project for a worktree", () => {
    const at = (worktree: string) =>
      toSharedSwarmAgent(
        { ...agent("w", "w"), worktree, worktreePath: undefined },
        "/home/rayu/rayucode-app"
      ).worktreePath
    expect(at("rayucode-app")).toBeUndefined()
    expect(at("/home/rayu/rayucode-app")).toBeUndefined()
    expect(at("/home/rayu/.rayu/worktrees/feat-1")).toBe("/home/rayu/.rayu/worktrees/feat-1")
  })

  it("never stops the agents of another swarm", async () => {
    const { agents } = createSwarm()
    const swarm = createSwarm()
    vi.spyOn(ipcClient.swarm, "getState").mockResolvedValue(swarm)
    const stopAll = vi.spyOn(ipcClient.swarm, "stopAll").mockResolvedValue(swarm)
    const stopOne = vi.spyOn(ipcClient.swarm, "toggleAgentState").mockResolvedValue(swarm)
    await stopAllSwarmWorkers(agents, { isMultiSwarm: true })
    expect(stopAll).not.toHaveBeenCalled()
    expect(stopOne.mock.calls).toEqual([[FOX, "running", { canResume: false }]])
    await stopAllSwarmWorkers(agents, { isMultiSwarm: true, swarmId: "swm_a41f" })
    expect(stopAll).toHaveBeenCalledWith("swm_a41f")
    expect(stopOne).toHaveBeenCalledTimes(1)
  })
})
