import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useAppStore } from "@/lib/app-store"
import { mapHistoryMessagesToTurns } from "@/lib/harness-adapter"
import { ipcClient, type ExecutionTurn } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { clearSessionLiveTurn } from "../hooks/live-trace-store"
import { ChatStream } from "../index"

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

const SESSION_ID = "ses_swarm_visualizer"

type HarnessListener = (frame: Record<string, unknown>) => void

function captureHarnessListener() {
  const holder: { listener: HarnessListener | null } = { listener: null }
  vi.spyOn(ipcClient.harness, "onEvent").mockImplementation((cb) => {
    holder.listener = cb
    return () => {
      holder.listener = null
    }
  })
  return holder
}

function renderStream(turns?: ExecutionTurn[]) {
  const queryClient = createQueryClient()
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatStream sessionId={SESSION_ID} turns={turns} />
    </QueryClientProvider>
  )
}

describe("Desktop Main Chat Subagent & Swarm Visualizer", () => {
  beforeEach(() => {
    clearSessionLiveTurn(SESSION_ID)
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: SESSION_ID,
      pendingPermission: null,
      pendingStreamPrompt: null,
      daemonMode: "live",
      authState: null,
      sessionTodosBySession: {},
      sessionSwarmSnapshotBySession: {},
      sessionSwarmPushMessagesBySession: {},
    })
  })

  afterEach(() => {
    clearSessionLiveTurn(SESSION_ID)
    cleanup()
    vi.restoreAllMocks()
  })

  it("auto-expands Flow view during live swarm/subagent tool calls and auto-collapses when completed", async () => {
    const holder = captureHarnessListener()
    vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([])
    vi.spyOn(ipcClient.trace, "sendPrompt").mockImplementation(
      () => new Promise(() => {})
    )

    renderStream(undefined)

    act(() => {
      useAppStore.getState().setPendingStreamPrompt({
        sessionId: SESSION_ID,
        prompt: "Coordinate auth refactor with subagents",
        modelLabel: "Claude Opus 4.6",
      })
    })

    await waitFor(() => {
      expect(holder.listener).not.toBeNull()
    })

    // Stream spawn + dm + subagent tool frames using exact ApiEvent wire schema
    act(() => {
      holder.listener?.({
        ev: "tool_start",
        session_id: SESSION_ID,
        call_id: "call_spawn_1",
        name: "swarm",
        input: {
          action: "spawn",
          name: "auth-worker",
          task: "Audit JWT session refresh",
        },
      })
      holder.listener?.({
        ev: "tool_done",
        session_id: SESSION_ID,
        call_id: "call_spawn_1",
        name: "swarm",
        output: "Spawned worker auth-worker (session ses_w1)",
      })
      holder.listener?.({
        ev: "tool_start",
        session_id: SESSION_ID,
        call_id: "call_dm_1",
        name: "swarm",
        input: {
          action: "dm",
          to: "auth-worker",
          tldr: "Focus on token rotation",
          message: "Focus on token rotation and add regression tests.",
        },
      })
      holder.listener?.({
        ev: "tool_done",
        session_id: SESSION_ID,
        call_id: "call_dm_1",
        name: "swarm",
        output: "Delivered DM to auth-worker",
      })
      holder.listener?.({
        ev: "tool_start",
        session_id: SESSION_ID,
        call_id: "call_sub_1",
        name: "subagent",
        input: {
          subagent_type: "explore",
          description: "Map middleware call sites",
          prompt: "Find all JWT verification call sites",
        },
      })
    })

    const card = await screen.findByTestId("swarm-inline-activity-card")
    expect(card).toHaveAttribute("data-expanded", "true")
    expect(card).toHaveAttribute("data-active", "true")
    expect(screen.getAllByText("auth-worker").length).toBeGreaterThan(0)
    expect(screen.getAllByText("Map middleware call sites").length).toBeGreaterThan(0)

    // Switch to Messages tab inside inline card and inspect Main Agent -> Agent communication
    fireEvent.click(screen.getByTestId("swarm-tab-messages"))
    expect(screen.getByText("Focus on token rotation")).toBeInTheDocument()

    // Complete subagent + push completed swarm_status + done frame -> auto-collapses
    act(() => {
      holder.listener?.({
        ev: "tool_done",
        session_id: SESSION_ID,
        call_id: "call_sub_1",
        name: "subagent",
        output: "Mapped 4 middleware files.",
      })
      holder.listener?.({
        ev: "swarm_status",
        session_id: SESSION_ID,
        swarm_id: "swm_auth",
        members: [
          {
            session_id: SESSION_ID,
            name: "coordinator",
            role: "coordinator",
            status: "completed",
          },
          {
            session_id: "ses_w1",
            name: "auth-worker",
            role: "worker",
            status: "completed",
            detail: "Updated src/auth/jwt.ts",
          },
        ],
        subagents: [],
      })
      holder.listener?.({
        ev: "text_delta",
        session_id: SESSION_ID,
        text: "All subagents finished the auth refactor.",
      })
      holder.listener?.({
        ev: "turn_done",
        session_id: SESSION_ID,
      })
    })

    await waitFor(() => {
      expect(screen.getByTestId("swarm-inline-activity-card")).toHaveAttribute(
        "data-expanded",
        "false"
      )
    })
  })

  it("opens view-only agent inspector with Stop/Resume controls and NO DM steering input", async () => {
    const holder = captureHarnessListener()
    const toggleSpy = vi
      .spyOn(ipcClient.swarm, "toggleAgentState")
      .mockResolvedValue({
        swarmId: "swm_ctl",
        title: "Swarm",
        planVersion: "v1",
        credits: "0.00 cr",
        kvCachePct: 0,
        agents: [],
        worktrees: [],
        messages: [],
        planScopes: [],
        available: true,
      })

    renderStream([])

    await waitFor(() => {
      expect(holder.listener).not.toBeNull()
    })

    act(() => {
      holder.listener?.({
        ev: "swarm_status",
        session_id: SESSION_ID,
        swarm_id: "swm_ctl",
        members: [
          {
            session_id: SESSION_ID,
            name: "coordinator",
            role: "coordinator",
            status: "running",
          },
          {
            session_id: "ses_worker_ctl",
            name: "worker-api",
            role: "worker",
            status: "running",
            detail: "Implementing pagination",
          },
        ],
        subagents: [],
      })
    })

    // Expand the live dock to inspect worker-api
    const dockToggle = await screen.findByTestId("swarm-live-dock-toggle")
    fireEvent.click(dockToggle)

    const workerBtn = await screen.findByTestId(
      "swarm-agent-card-ses_worker_ctl"
    )
    fireEvent.click(workerBtn)

    const inspector = await screen.findByTestId(
      "swarm-agent-inspector-ses_worker_ctl"
    )
    expect(inspector).toBeInTheDocument()
    // Enforce user UX requirement: view-only inspector in Main Chat — NO steering DM input!
    expect(inspector.querySelector("input")).toBeNull()
    expect(inspector.querySelector("textarea")).toBeNull()

    const stopBtn = screen.getByTestId("swarm-stop-agent-ses_worker_ctl")
    fireEvent.click(stopBtn)

    await waitFor(() => {
      expect(toggleSpy).toHaveBeenCalledWith("ses_worker_ctl", "running")
    })
  })

  it("renders SwarmLiveDock directly above TaskChecklistCard and updates on swarm_message push", async () => {
    const holder = captureHarnessListener()

    act(() => {
      useAppStore.getState().setSessionTodos(SESSION_ID, [
        {
          id: "t1",
          content: "Verify API tests",
          status: "in_progress",
        },
      ])
    })

    const { container } = renderStream([])

    await waitFor(() => {
      expect(holder.listener).not.toBeNull()
    })

    act(() => {
      holder.listener?.({
        ev: "swarm_status",
        session_id: SESSION_ID,
        swarm_id: "swm_dock",
        members: [
          {
            session_id: SESSION_ID,
            name: "coordinator",
            role: "coordinator",
            status: "running",
          },
          {
            session_id: "ses_worker_1",
            name: "tests-worker",
            role: "worker",
            status: "running",
            live_status: {
              phase: "tool_running",
              detail: "vitest run",
              tool_name: "bash",
              elapsed_secs: 12,
            },
          },
        ],
        subagents: [],
      })
      holder.listener?.({
        ev: "swarm_message",
        session_id: SESSION_ID,
        swarm_id: "swm_dock",
        seq: 1,
        kind: "dm",
        from_session: "ses_worker_1",
        from_name: "tests-worker",
        to_session: SESSION_ID,
        to_name: "coordinator",
        tldr: "14/14 unit tests passing",
        message: "All 14 unit tests passed cleanly.",
        timestamp_ms: 1700000000000,
      })
    })

    const dockSlot = await screen.findByTestId("swarm-live-dock")
    const tasksSlot = container.querySelector(
      '[data-slot="chat-stream-tasks-slot"]'
    )
    expect(dockSlot).toBeInTheDocument()
    expect(tasksSlot).not.toBeNull()
    // SwarmLiveDock must precede TaskChecklistCard in DOM order
    expect(
      dockSlot.compareDocumentPosition(tasksSlot!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(dockSlot).toHaveAttribute("data-active", "true")

    // Transition to completed -> dismiss button appears and dismisses cleanly
    act(() => {
      holder.listener?.({
        ev: "swarm_status",
        session_id: SESSION_ID,
        swarm_id: "swm_dock",
        members: [
          {
            session_id: SESSION_ID,
            name: "coordinator",
            role: "coordinator",
            status: "completed",
          },
          {
            session_id: "ses_worker_1",
            name: "tests-worker",
            role: "worker",
            status: "completed",
          },
        ],
        subagents: [],
      })
    })

    const dismissBtn = await screen.findByTestId("swarm-live-dock-dismiss")
    fireEvent.click(dismissBtn)

    await waitFor(() => {
      expect(screen.queryByTestId("swarm-live-dock")).not.toBeInTheDocument()
    })
  })

  it("reconstructs collapsed swarmActivity from persisted history replay and expands on click", () => {
    const turns = mapHistoryMessagesToTurns(SESSION_ID, [
      {
        role: "user",
        content: "Run two parallel checks",
      },
      {
        role: "tool",
        tool: {
          id: "tu_1",
          name: "swarm",
          input: {
            action: "spawn",
            name: "lint-worker",
            task: "Check design tokens",
          },
        },
        content: "Spawned lint-worker",
      },
      {
        role: "tool",
        tool: {
          id: "tu_2",
          name: "subagent",
          input: {
            subagent_type: "review",
            description: "Review protocol changes",
          },
        },
        content: "Protocol review passed.",
      },
      {
        role: "user",
        content:
          "DM from lint-worker: \u200b\u200bswarm-tldr:collapsed\u200b\u200bDesign tokens clean\nNo hex colors found.",
      },
      {
        role: "assistant",
        content: "Both lint-worker and the review subagent succeeded.",
      },
    ])

    expect(turns).toHaveLength(1)
    expect(turns[0]?.swarmActivity).toBeDefined()

    renderStream(turns)

    const card = screen.getByTestId("swarm-inline-activity-card")
    // Completed historical turn starts collapsed
    expect(card).toHaveAttribute("data-expanded", "false")
    // No SwarmLiveDock rendered for historical archived turn with no active daemon swarm
    expect(screen.queryByTestId("swarm-live-dock")).not.toBeInTheDocument()

    // 1-click expand reveals Flow & Messages
    fireEvent.click(screen.getByTestId("swarm-inline-toggle"))
    expect(card).toHaveAttribute("data-expanded", "true")
    expect(screen.getByText("lint-worker")).toBeInTheDocument()
    expect(screen.getByText("Review protocol changes")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("swarm-tab-messages"))
    expect(screen.getByText("Design tokens clean")).toBeInTheDocument()
  })
})
