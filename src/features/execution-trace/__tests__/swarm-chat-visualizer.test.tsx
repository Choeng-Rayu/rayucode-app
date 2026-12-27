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
import {
  createHarnessStreamTracker,
  mapHarnessFrameToLiveEvents,
  mapHistoryMessagesToTurns,
} from "@/lib/harness-adapter"
import { ipcClient, type ExecutionTurn } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import {
  clearSessionLiveTurn,
  processHarnessFrame,
  startSessionLiveTurn,
} from "../hooks/live-trace-store"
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
    expect(screen.getByTestId("swarm-team-words")).toHaveTextContent("2 agents, all working")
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
    expect(screen.getByTestId("swarm-team-words")).toHaveTextContent("1 agent, working")
    // Its question is already in the card, before the user has opened anything.
    act(() => {
      useAppStore.getState().setPendingPermission({
        sessionId: SESSION_ID,
        requestId: "perm_1",
        toolName: "bash",
        description: "Worker tests-worker: Run `vitest run`",
      })
    })
    expect(screen.getByTestId("swarm-team-words")).toHaveTextContent("1 agent, needs you")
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
    expect(screen.getByTestId("swarm-team-words")).toHaveTextContent("2 agents, all done")
    // Completed historical turn does NOT auto-open the Swarm tab
    expect(useAppStore.getState().swarmTab.open).toBe(false)

    // Clicking Open Swarm Tab opens dedicated tab on demand
    fireEvent.click(screen.getByTestId("swarm-open-tab-btn"))
    expect(useAppStore.getState().swarmTab.open).toBe(true)
  })

  it("hands agents that could not be started to the Swarm page when the chat closes", () => {
    const turns = mapHistoryMessagesToTurns(SESSION_ID, [
      { role: "user", content: "Build the search" },
      {
        role: "tool",
        tool: {
          id: "tu_1",
          name: "swarm",
          input: { action: "spawn", label: "Search", prompt: "Build it" },
        },
        content: "Error: Failed to spawn agent: no folder /x",
      },
      { role: "assistant", content: "That did not work." },
    ])
    const { unmount } = renderStream(turns)
    expect(screen.getByTestId("swarm-team-words")).toHaveTextContent(
      "1 agent, not started"
    )
    unmount()
    const { swarmTab, swarmTabTurnActivity } = useAppStore.getState()
    expect(swarmTab).toMatchObject({ open: false, sessionId: SESSION_ID })
    expect(swarmTabTurnActivity!.agents).toContainEqual(
      expect.objectContaining({ name: "Search", status: "failed" })
    )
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

  it("keeps the time when a message was sent, also when its tool answers later", () => {
    const tracker = createHarnessStreamTracker()
    const now = vi.spyOn(Date, "now")
    const frame = (ev: string, id: string, atMs: number, output?: string) => {
      now.mockReturnValue(atMs)
      return mapHarnessFrameToLiveEvents(
        {
          ev,
          session_id: "session_owl_1000_0001",
          call_id: id,
          name: "swarm",
          input: { action: "spawn", label: id, prompt: `Build ${id}` },
          ...(output ? { output } : {}),
        },
        tracker
      )
    }
    frame("tool_exec", "one", 1_000)
    frame("tool_exec", "two", 1_010)
    const events = frame("tool_done", "one", 5_000, "Spawned new agent: session_fox_1000_beef")
    const live = events.find((event) => event.type === "swarm-activity")
    expect(
      live?.type === "swarm-activity" && live.activity.messages.map((message) => message.timestampMs)
    ).toEqual([1_000, 1_010])
  })

  it("finalizes turn swarmActivity on turn_done (resolving Rust spawn session IDs) and resets tracker.swarmToolCalls across turns", () => {
    const tracker = createHarnessStreamTracker()
    mapHarnessFrameToLiveEvents(
      { ev: "turn_start", session_id: "session_owl_1000_0001" },
      tracker
    )
    mapHarnessFrameToLiveEvents(
      {
        ev: "tool_exec",
        session_id: "session_owl_1000_0001",
        call_id: "call_sw_1",
        name: "swarm",
        input: { action: "spawn", label: "Implement auth", prompt: "Add PKCE" },
      },
      tracker
    )
    const doneToolEvents = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        session_id: "session_owl_1000_0001",
        call_id: "call_sw_1",
        name: "swarm",
        input: { action: "spawn", label: "Implement auth", prompt: "Add PKCE" },
        output:
          "Spawned new agent: session_fox_1000_beef\nLane lane_1: 1 todo item(s) prepopulated.",
      },
      tracker
    )
    const liveSwarmEv = doneToolEvents.find((e) => e.type === "swarm-activity")
    expect(liveSwarmEv?.type).toBe("swarm-activity")
    if (liveSwarmEv?.type === "swarm-activity") {
      expect(liveSwarmEv.activity.hasActiveWork).toBe(true)
      expect(
        liveSwarmEv.activity.agents.find((a) => a.kind === "worker")?.sessionId
      ).toBe("session_fox_1000_beef")
    }

    // Main agent finishes response -> turn_done MUST finalize swarmActivity (no stuck "running")
    const turnDoneEvents = mapHarnessFrameToLiveEvents(
      { ev: "turn_done", session_id: "session_owl_1000_0001" },
      tracker
    )
    const finalSwarmEv = turnDoneEvents.find((e) => e.type === "swarm-activity")
    expect(finalSwarmEv?.type).toBe("swarm-activity")
    if (finalSwarmEv?.type === "swarm-activity") {
      expect(finalSwarmEv.activity.hasActiveWork).toBe(false)
      expect(
        finalSwarmEv.activity.agents.every((a) => a.status === "completed")
      ).toBe(true)
    }
    // Tracker cleared so Turn 2 never leaks Turn 1's swarm calls
    expect(tracker.swarmToolCalls).toHaveLength(0)
  })

  it("marks swarmActivity failed on error, stopped on user_cancel turn_stopped, recognizes functions.swarm prefix, and settles Full Swarm Tab without ChatStream mounted", async () => {
    // 1. functions.swarm prefix + error frame -> "failed" outcome and cleared tracker
    const errTracker = createHarnessStreamTracker()
    mapHarnessFrameToLiveEvents(
      { ev: "turn_start", session_id: "session_owl_err_1" },
      errTracker
    )
    const startEvs = mapHarnessFrameToLiveEvents(
      {
        ev: "tool_start",
        session_id: "session_owl_err_1",
        call_id: "c_fn_1",
        name: "functions.swarm",
        input: { action: "spawn", label: "Builder", prompt: "Build API" },
      },
      errTracker
    )
    expect(startEvs.some((e) => e.type === "swarm-activity")).toBe(true)
    const errorEvs = mapHarnessFrameToLiveEvents(
      {
        ev: "error",
        session_id: "session_owl_err_1",
        message: "Upstream gateway timeout",
      },
      errTracker
    )
    const errSwarmEv = errorEvs.find((e) => e.type === "swarm-activity")
    expect(errSwarmEv?.type).toBe("swarm-activity")
    if (errSwarmEv?.type === "swarm-activity") {
      expect(errSwarmEv.activity.hasActiveWork).toBe(false)
      expect(
        errSwarmEv.activity.agents.some((a) => a.status === "failed")
      ).toBe(true)
    }
    expect(errTracker.swarmToolCalls).toHaveLength(0)

    // 2. turn_stopped with user_cancel -> "stopped" outcome (NOT falsely "completed")
    const cancelTracker = createHarnessStreamTracker()
    mapHarnessFrameToLiveEvents(
      { ev: "turn_start", session_id: "session_owl_cancel_1" },
      cancelTracker
    )
    mapHarnessFrameToLiveEvents(
      {
        ev: "tool_done",
        session_id: "session_owl_cancel_1",
        call_id: "c_cancel_1",
        name: "swarm",
        input: { action: "spawn", label: "Audit", prompt: "Audit code" },
        output: "Spawned new agent: session_fox_999_beef",
      },
      cancelTracker
    )
    const cancelEvs = mapHarnessFrameToLiveEvents(
      {
        ev: "turn_stopped",
        session_id: "session_owl_cancel_1",
        reason: "user_cancel",
      },
      cancelTracker
    )
    const cancelSwarmEv = cancelEvs.find((e) => e.type === "swarm-activity")
    expect(cancelSwarmEv?.type).toBe("swarm-activity")
    if (cancelSwarmEv?.type === "swarm-activity") {
      expect(cancelSwarmEv.activity.hasActiveWork).toBe(false)
      expect(
        cancelSwarmEv.activity.agents.find((a) => a.kind === "worker")?.status
      ).toBe("stopped")
    }

    // 3. Full Swarm Tab mode (ChatStream UNMOUNTED!): turn_done settles swarmTabTurnActivity directly
    const fullTabSession = "ses_full_swarm_tab"
    clearSessionLiveTurn(fullTabSession)
    vi.spyOn(ipcClient.swarm, "getRawSnapshot").mockResolvedValue(null)
    useAppStore.getState().openSwarmTab({
      sessionId: fullTabSession,
      mode: "tab",
      activity: {
        rootSessionId: fullTabSession,
        agents: [
          {
            id: fullTabSession,
            sessionId: fullTabSession,
            name: "Main Agent",
            kind: "coordinator",
            role: "coordinator",
            status: "running",
            todoItems: [],
            todoCompleted: 0,
            todoTotal: 0,
            filesTouched: [],
          },
          {
            id: "sub_full_1",
            sessionId: "sub_full_1",
            name: "Verifier",
            kind: "subagent",
            role: "verifier",
            parentSessionId: fullTabSession,
            status: "running",
            todoItems: [],
            todoCompleted: 0,
            todoTotal: 0,
            filesTouched: [],
          },
        ],
        messages: [],
        planItems: [],
        hasActiveWork: true,
        updatedAtMs: 1000,
      },
    })

    const qc = createQueryClient()
    startSessionLiveTurn({ sessionId: fullTabSession, userPrompt: "Verify" })
    processHarnessFrame(
      {
        ev: "tool_done",
        session_id: fullTabSession,
        call_id: "c_full_1",
        name: "subagent",
        input: { name: "Verifier", prompt: "Verify" },
        output: "All checks green",
      },
      qc
    )
    processHarnessFrame(
      { ev: "turn_done", session_id: fullTabSession },
      qc
    )

    await waitFor(() => {
      const synced = useAppStore.getState().swarmTabTurnActivity
      expect(synced?.hasActiveWork).toBe(false)
      expect(
        synced?.agents.every((a) => a.status === "completed")
      ).toBe(true)
    })
    clearSessionLiveTurn(fullTabSession)
  })
})
