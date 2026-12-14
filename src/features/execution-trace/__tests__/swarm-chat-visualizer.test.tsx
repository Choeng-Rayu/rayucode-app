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

describe("Desktop Main Chat Subagent & Swarm Trigger + Dedicated Tab", () => {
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
      rightCollapsed: true,
      rightMode: "context",
      activeRightTab: "overview",
      activeWorkspaceTab: "chat",
      swarmTab: { open: false, mode: "split" },
      autoOpenSwarmTab: true,
      dismissedSwarmRunKey: null,
    })
  })

  afterEach(() => {
    clearSessionLiveTurn(SESSION_ID)
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders lightweight inline SwarmChatTriggerStrip during live subagent/swarm work, auto-opens the dedicated Swarm tab once per run, and remembers dismissal", async () => {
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

    const strip = await screen.findByTestId("swarm-chat-trigger-strip")
    expect(strip).toHaveAttribute("data-active", "true")
    expect(screen.getByTestId("swarm-trigger-agent-auth-worker")).toBeInTheDocument()
    expect(screen.getByTestId("swarm-trigger-latest-talk")).toHaveTextContent(
      "Map middleware call sites"
    )
    // Heavy duplicate dock is NOT mounted when inline trigger is already shown
    expect(screen.queryByTestId("swarm-live-dock")).not.toBeInTheDocument()

    // Dedicated Swarm tab auto-opened in Split Beside Chat mode by default
    await waitFor(() => {
      expect(useAppStore.getState().swarmTab.open).toBe(true)
      expect(useAppStore.getState().activeRightTab).toBe("swarm")
      expect(useAppStore.getState().rightCollapsed).toBe(false)
    })

    // Closing the tab remembers dismissal for this run (does not reopen automatically)
    act(() => {
      useAppStore.getState().closeSwarmTab()
    })
    expect(useAppStore.getState().swarmTab.open).toBe(false)
    expect(useAppStore.getState().dismissedSwarmRunKey).not.toBeNull()

    // Clicking an agent chip explicitly re-opens the Swarm tab focused on that agent
    fireEvent.click(screen.getByTestId("swarm-trigger-agent-auth-worker"))
    expect(useAppStore.getState().swarmTab.open).toBe(true)
    expect(useAppStore.getState().swarmTab.focusAgentId).toBeTruthy()
  })

  it("renders compact bottom dock above TaskChecklistCard for background daemon swarms and opens dedicated tab on click", async () => {
    const holder = captureHarnessListener()

    act(() => {
      useAppStore.getState().setAutoOpenSwarmTab(false)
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
    expect(
      dockSlot.compareDocumentPosition(tasksSlot!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(dockSlot).toHaveAttribute("data-active", "true")
    expect(screen.getByTestId("swarm-trigger-latest-talk")).toHaveTextContent(
      "14/14 unit tests passing"
    )
    // Auto-open is off, so Swarm tab stayed closed until clicked
    expect(useAppStore.getState().swarmTab.open).toBe(false)

    fireEvent.click(screen.getByTestId("swarm-open-tab-btn"))
    expect(useAppStore.getState().swarmTab.open).toBe(true)
    expect(useAppStore.getState().swarmTab.swarmId).toBe("swm_dock")
  })

  it("reconstructs lightweight trigger strip from persisted history replay without auto-opening tab", () => {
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

    const strip = screen.getByTestId("swarm-chat-trigger-strip")
    expect(strip).toHaveAttribute("data-active", "false")
    expect(screen.getByTestId("swarm-trigger-agent-lint-worker")).toBeInTheDocument()
    expect(screen.getByTestId("swarm-trigger-latest-talk")).toHaveTextContent(
      "Design tokens clean"
    )
    // Completed historical turn does NOT auto-open the Swarm tab
    expect(useAppStore.getState().swarmTab.open).toBe(false)

    // Clicking Open Swarm Tab opens dedicated tab on demand
    fireEvent.click(screen.getByTestId("swarm-open-tab-btn"))
    expect(useAppStore.getState().swarmTab.open).toBe(true)
  })

  it("evicts old session swarm caches past 6 sessions, decouples swarmTabTurnActivity from swarmTab, and only advances swarmPushSeq on daemon pushes", () => {
    const store = useAppStore.getState()
    useAppStore.setState({
      sessionSwarmSnapshotBySession: {},
      sessionSwarmPushMessagesBySession: {},
      swarmPushSeq: 0,
      swarmTabTurnActivity: null,
    })

    // Write 8 sessions of snapshots and push messages -> bounded to 6 most recent
    for (let i = 1; i <= 8; i += 1) {
      store.setSessionSwarmSnapshot(
        `ses_${i}`,
        {
          swarmId: `swm_${i}`,
          agents: [],
          messages: [],
          planItems: [],
          hasActiveWork: false,
          updatedAtMs: i,
        },
        "poll"
      )
    }
    // Poll updates must NOT bump swarmPushSeq (eliminates circular triple-polling)
    expect(useAppStore.getState().swarmPushSeq).toBe(0)
    const snapKeys = Object.keys(
      useAppStore.getState().sessionSwarmSnapshotBySession
    )
    expect(snapKeys).toHaveLength(6)
    expect(snapKeys).not.toContain("ses_1")
    expect(snapKeys).not.toContain("ses_2")
    expect(snapKeys).toContain("ses_8")

    // Daemon push DOES bump swarmPushSeq
    store.setSessionSwarmSnapshot(
      "ses_8",
      {
        swarmId: "swm_8",
        agents: [],
        messages: [],
        planItems: [],
        hasActiveWork: true,
        updatedAtMs: 99,
      },
      "push"
    )
    expect(useAppStore.getState().swarmPushSeq).toBe(1)

    // Updating turnActivity does NOT mutate swarmTab object identity (App/TopBar stay memoized)
    store.openSwarmTab({ sessionId: "ses_8", swarmId: "swm_8" })
    const tabRefBefore = useAppStore.getState().swarmTab
    store.setSwarmTabTurnActivity("ses_8", {
      swarmId: "swm_8",
      agents: [],
      messages: [],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 123,
    })
    expect(useAppStore.getState().swarmTab).toBe(tabRefBefore)
    expect(useAppStore.getState().swarmTabTurnActivity?.updatedAtMs).toBe(123)

    // Closing Swarm tab frees swarmTabTurnActivity immediately
    store.closeSwarmTab()
    expect(useAppStore.getState().swarmTabTurnActivity).toBeNull()
  })
})
