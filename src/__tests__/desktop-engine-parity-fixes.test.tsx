import "@testing-library/jest-dom/vitest"
import {
  ApprovalCard,
  ClarifyingQuestionCard,
  InlineDiffCard,
  MessageHostProvider,
} from "@rayu-dev/rayucode-message-ui"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { RayuAgentsManager } from "../../electron/agents-bridge"
import { TooltipProvider } from "@/components/ui/tooltip"
import { createDesktopMessageHostAdapter } from "@/features/execution-trace"
import { SettingsView } from "@/features/settings"
import { openWorktreeInVSCode } from "@/features/swarm/api/swarm-api"
import { swarmStateSchema } from "@/features/swarm/schemas"
import {
  ipcClient,
  mapRustAutomationsState,
  mapRustSwarmSnapshotToSwarmState,
  type ConfigStatePayload,
} from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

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

describe("Desktop ↔ Rust engine parity regressions (Waves 1–4)", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders truthful Desktop ApprovalCard button labels and avoids false Computer Use matching on 'mac' substrings", () => {
    const onDecision = vi.fn()
    const adapter = createDesktopMessageHostAdapter()

    render(
      <MessageHostProvider adapter={adapter}>
        <ApprovalCard
          request={{
            sessionId: "sess_live_1",
            requestId: "req_1",
            toolName: "format_macro",
            description: "Run cargo fmt on macro crate?",
          }}
          onDecision={onDecision}
        />
      </MessageHostProvider>
    )

    expect(screen.getByTestId("live-permission-banner")).toHaveTextContent(
      "format_macro"
    )
    expect(screen.getByTestId("live-permission-banner")).not.toHaveTextContent(
      "Computer Use"
    )
    expect(
      screen.getByTestId("permission-always-allow-btn")
    ).toHaveTextContent("Allow for session")
    expect(
      screen.getByTestId("permission-allow-conversation-btn")
    ).toHaveTextContent("Allow once")

    fireEvent.click(screen.getByTestId("permission-allow-conversation-btn"))
    expect(onDecision).toHaveBeenCalledWith(
      "allow_once",
      expect.objectContaining({ requestId: "req_1" })
    )
  })

  it("requires all questions to be answered before enabling ClarifyingQuestionCard submit", () => {
    const onSubmit = vi.fn()
    const adapter = createDesktopMessageHostAdapter()

    render(
      <MessageHostProvider adapter={adapter}>
        <ClarifyingQuestionCard
          question={{
            requestId: "q_multi_parity",
            sessionId: "sess_live_1",
            prompt: "Target crate?",
            options: [{ id: "o1", key: "1", title: "core" }],
            questions: [
              {
                question: "Target crate?",
                options: [
                  { id: "c1", key: "1", title: "core" },
                  { id: "c2", key: "2", title: "daemon" },
                ],
              },
              {
                question: "Run integration tests?",
                options: [
                  { id: "t1", key: "1", title: "Yes" },
                  { id: "t2", key: "2", title: "No" },
                ],
              },
            ],
          }}
          onSubmitAnswer={onSubmit}
        />
      </MessageHostProvider>
    )

    const submitBtn = screen.getByTestId("live-question-submit-btn")
    expect(submitBtn).toBeDisabled()
    expect(screen.getByTestId("clarifying-answer-progress")).toHaveTextContent(
      "0 / 2 answered"
    )

    // Answering only 1 of 2 keeps Submit disabled (matching Rust ask_user_question validation)
    fireEvent.click(screen.getByText("daemon"))
    expect(submitBtn).toBeDisabled()
    expect(screen.getByTestId("clarifying-answer-progress")).toHaveTextContent(
      "1 / 2 answered"
    )

    // Answering 2 of 2 enables Submit
    fireEvent.click(screen.getByText("Yes"))
    expect(submitBtn).not.toBeDisabled()
    expect(screen.getByTestId("clarifying-answer-progress")).toHaveTextContent(
      "2 / 2 answered"
    )

    fireEvent.click(submitBtn)
    expect(onSubmit).toHaveBeenCalledWith(
      { "Target crate?": "daemon", "Run integration tests?": "Yes" },
      undefined,
      { selected: { "Target crate?": [1], "Run integration tests?": [0] } }
    )
  })

  it("dispatches live Rust file_change_action keep/undo from Desktop InlineDiffCard on live sessions", async () => {
    const actionSpy = vi
      .spyOn(ipcClient.fileChanges, "action")
      .mockResolvedValue({
        ok: true,
        message: "Kept",
        conflicts: [],
        snapshot: {
          session_id: "sess_live_diff_1",
          latest_turn_id: 1,
          total_pending_files: 0,
          total_additions: 2,
          total_deletions: 1,
          files: [],
        },
      })
    const adapter = createDesktopMessageHostAdapter()

    render(
      <MessageHostProvider adapter={adapter}>
        <InlineDiffCard
          sessionId="sess_live_diff_1"
          diff={{
            id: "diff_1",
            file: "src/main.rs",
            additions: 2,
            deletions: 1,
            hint: "Pending review",
            lines: [{ kind: "add", newLine: 10, text: "let x = 1;" }],
          }}
        />
      </MessageHostProvider>
    )

    fireEvent.click(screen.getByTestId("accept-diff-diff_1"))
    await waitFor(() => {
      expect(actionSpy).toHaveBeenCalledWith("sess_live_diff_1", "keep", {
        path: "src/main.rs",
      })
    })
  })

  it("enforces session scope safety and avoids pushing '--' separator in RayuAgentsManager", async () => {
    const runGlobal = vi.fn().mockResolvedValue({
      command: "agents",
      data: {
        defaults: {},
        overrides: {},
        effective: {},
        routes: [
          {
            id: "rayu:claude-sonnet-4-5",
            provider: "rayu",
            model: "claude-sonnet-4-5",
            label: "Claude Sonnet 4.5",
            available: true,
          },
        ],
      },
      message: "ok",
    })
    const runSession = vi.fn().mockResolvedValue({
      command: "agents",
      data: {},
      message: "ok",
    })
    const manager = new RayuAgentsManager(
      {
        runtimeCommand: runSession,
        runGlobalRuntimeCommand: runGlobal,
        runRuntimeCommandOnAnySession: runGlobal,
        listSessions: vi.fn().mockResolvedValue([{ session_id: "other_sess" }]),
      },
      () => "/repo"
    )

    // Must not silently hijack another session when sessionId is null
    const state = await manager.getState(null)
    expect(state.sessionId).toBeNull()
    expect(state.routes.some((r) => r.modelSpec === "rayu:claude-sonnet-4-5")).toBe(
      true
    )

    // Session-scoped mutation with draft/null session must throw instead of silently writing global config
    await expect(
      manager.setRoleModel({
        role: "swarm",
        model: "rayu:claude-sonnet-4-5",
        scope: "session",
        sessionId: "ses_draft_1",
      })
    ).rejects.toThrow(/active Rust session/i)

    // Dash-prefixed description must NOT insert a bogus '--' token
    await manager.upsertProfile({
      name: "auditor",
      model: "rayu:claude-opus-4-5",
      effort: "high",
      description: "- checks edge cases",
      scope: "global",
      sessionId: null,
    })
    expect(runGlobal).toHaveBeenCalledWith(
      "agents",
      [
        "global",
        "profile",
        "add",
        "auditor",
        "rayu:claude-opus-4-5",
        "--effort",
        "high",
        "- checks edge cases",
      ],
      "/repo"
    )
  })

  it("maps nested OvernightTaskCardSummary, cancel_requested, terminal failed runs, and Default schedule badge accurately", () => {
    const mapped = mapRustAutomationsState({
      overnightList: {
        runs: [
          {
            run_id: "ovn_live",
            mission: "Active soak",
            status: "cancel_requested",
            task_summary: {
              total: 5,
              counts: { completed: 3, active: 2 },
              validated: 2,
            },
          },
          {
            run_id: "ovn_fail",
            mission: "Failing run",
            status: "failed",
            task_summary: {
              total: 4,
              counts: { completed: 1, failed: 3 },
              validated: 1,
            },
          },
        ],
      },
      schedulesList: {
        schedules: [
          {
            id: "sch_default",
            title: "Safe default check",
            prompt: "Check CI",
            permission_mode: "default",
            enabled: true,
          },
        ],
      },
    })

    expect(mapped.running).toHaveLength(1)
    expect(mapped.running[0]).toMatchObject({
      id: "ovn_live",
      status: "Cancelling",
      taskCardsCount: 5,
      validationsGreen: 2,
    })
    expect(mapped.reports).toHaveLength(1)
    expect(mapped.reports[0]).toMatchObject({
      id: "ovn_fail",
      status: "Failed",
    })
    expect(mapped.reports[0].testsSummary).toContain("1 / 4 task cards completed")
    expect(mapped.schedules[0]?.modeBadge).toBe("Default")
  })

  it("maps Rust swarm snapshots without fabricated conflictCount/credits and marks closed vs wakeable members truthfully", () => {
    const mapped = mapRustSwarmSnapshotToSwarmState({
      swarms: [
        { swarm_id: "swm_1", title: "Primary", member_count: 3 },
        { swarm_id: "swm_2", title: "Secondary", member_count: 1 },
      ],
      members: [
        {
          session_id: "coord_1",
          swarm_id: "swm_1",
          friendly_name: "coordinator",
          role: "coordinator",
          status: "running",
          working_dir: "/repo",
        },
        {
          session_id: "w_stopped",
          swarm_id: "swm_1",
          friendly_name: "worker-closed",
          role: "worker",
          status: "stopped",
          working_dir: "/repo",
        },
        {
          session_id: "w_waiting",
          swarm_id: "swm_1",
          friendly_name: "worker-idle",
          role: "worker",
          status: "waiting",
          working_dir: "/repo/.worktrees/wt-1",
        },
      ],
      board: [],
      plans: [],
    })

    expect(mapped).not.toBeNull()
    expect(mapped?.swarms).toHaveLength(2)
    expect(mapped?.credits).toBeUndefined()
    expect(mapped?.kvCachePct).toBeUndefined()
    expect(mapped?.conflictCount).toBeUndefined()
    // Shared /repo directory is NOT listed as an isolated worktree
    expect(mapped?.worktrees).toHaveLength(1)
    expect(mapped?.worktrees[0]?.path).toBe("/repo/.worktrees/wt-1")

    const closed = mapped?.agents.find((a) => a.id === "w_stopped")
    const idle = mapped?.agents.find((a) => a.id === "w_waiting")
    expect(closed?.canResume).toBe(false)
    expect(idle?.canResume).toBe(true)
  })

  it("renders ambient.enabled, sends empty string (not null) for string fields, and supports string_array in SettingsView", async () => {
    const cfg: ConfigStatePayload = {
      path: "~/.rayu/config.toml",
      sections: ["ambient", "notifications", "agents"],
      values: {
        "ambient.enabled": false,
        "notifications.turn_complete_sound": "Glass",
        "agents.swarm_model_allowlist": ["claude-sonnet-4-5"],
      },
      schema: [
        {
          key: "ambient.enabled",
          section: "ambient",
          label: "Ambient Mode Enabled",
          description: "Run background ambient cycles automatically.",
          kind: "boolean",
          default_value: false,
          apply_mode: "immediate",
        },
        {
          key: "notifications.turn_complete_sound",
          section: "notifications",
          label: "Notification Sound",
          description: "Sound name (empty string mutes).",
          kind: "string",
          default_value: "Glass",
          apply_mode: "immediate",
        },
        {
          key: "agents.swarm_model_allowlist",
          section: "agents",
          label: "Swarm Model Allowlist",
          description: "Allowed worker models.",
          kind: "string_array",
          default_value: [],
          apply_mode: "next_turn",
        },
      ],
    }

    vi.spyOn(ipcClient.harness, "getConfig").mockResolvedValue(cfg)
    const patchSpy = vi
      .spyOn(ipcClient.harness, "patchConfig")
      .mockResolvedValue({ ok: true, state: cfg })

    const client = createQueryClient()
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <SettingsView initialSection="models" />
        </TooltipProvider>
      </QueryClientProvider>
    )

    // ambient.enabled renders in the Ambient & automation group
    expect(
      await screen.findByTestId("config-field-ambient.enabled")
    ).toBeInTheDocument()

    // Clearing notifications.turn_complete_sound patches "" (never null)
    const soundInput = screen.getByTestId(
      "config-field-notifications.turn_complete_sound"
    )
    fireEvent.change(soundInput, { target: { value: "" } })
    fireEvent.blur(soundInput)
    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith({
        "notifications.turn_complete_sound": "",
      })
    })

    // Editing string_array patches a string[] array
    const allowInput = screen.getByTestId(
      "config-field-agents.swarm_model_allowlist"
    )
    fireEvent.change(allowInput, {
      target: { value: "claude-sonnet-4-5, gpt-5" },
    })
    fireEvent.blur(allowInput)
    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith({
        "agents.swarm_model_allowlist": ["claude-sonnet-4-5", "gpt-5"],
      })
    })
  })

  it("maps closed, disconnected, crashed, and idle-completed swarm workers accurately", () => {
    const mapped = mapRustSwarmSnapshotToSwarmState({
      enabled: true,
      swarms: [{ swarm_id: "sw_1", title: "Audit", member_count: 5 }],
      members: [
        {
          session_id: "coord-1",
          swarm_id: "sw_1",
          role: "coordinator",
          friendly_name: "coordinator",
          status: "ready",
        },
        {
          session_id: "w-closed",
          swarm_id: "sw_1",
          role: "worker",
          friendly_name: "closed-worker",
          status: "closed",
        },
        {
          session_id: "w-disc",
          swarm_id: "sw_1",
          role: "worker",
          friendly_name: "disc-worker",
          status: "disconnected",
        },
        {
          session_id: "w-crashed",
          swarm_id: "sw_1",
          role: "worker",
          friendly_name: "crashed-worker",
          status: "crashed",
        },
        {
          session_id: "w-idle-done",
          swarm_id: "sw_1",
          role: "worker",
          friendly_name: "idle-done",
          status: "idle",
          latest_completion_report: "Finished checks",
        },
      ],
    })

    expect(mapped).not.toBeNull()
    const byId = new Map(mapped!.agents.map((a) => [a.id, a]))
    expect(byId.get("w-closed")?.state).toBe("stopped")
    expect(byId.get("w-closed")?.canResume).toBe(false)
    expect(byId.get("w-disc")?.state).toBe("stopped")
    expect(byId.get("w-disc")?.canResume).toBe(false)
    expect(byId.get("w-crashed")?.state).toBe("failed")
    expect(byId.get("w-crashed")?.canResume).toBe(true)
    expect(byId.get("w-idle-done")?.state).toBe("completed")
    expect(byId.get("w-idle-done")?.canResume).toBe(true)

    // swarmStateSchema must accept "failed" workers without crashing Desktop queries
    expect(() => swarmStateSchema.parse(mapped)).not.toThrow()
  })

  it("switches multi-swarm Desktop views using swarms[].members and label without bleeding foreign plans, and propagates openWorktreeInVSCode refusals", async () => {
    const mappedB = mapRustSwarmSnapshotToSwarmState(
      {
        swarm_id: "sw_a",
        members: [
          {
            session_id: "ses_a_coord",
            swarm_id: "sw_a",
            role: "coordinator",
            friendly_name: "coord-a",
            status: "ready",
          },
        ],
        swarms: [
          {
            swarm_id: "sw_a",
            label: "Alpha Swarm",
            members: [
              {
                session_id: "ses_a_coord",
                swarm_id: "sw_a",
                role: "coordinator",
                friendly_name: "coord-a",
                status: "ready",
              },
            ],
          },
          {
            swarm_id: "sw_b",
            label: "Beta Sprint",
            members: [
              {
                session_id: "ses_b_w1",
                swarm_id: "sw_b",
                role: "worker",
                friendly_name: "beta-worker",
                status: "streaming",
                task_label: "Refactor auth",
              },
            ],
          },
        ],
        plans: [
          {
            swarm_id: "sw_a",
            version: 4,
            items: [{ id: "p_a", content: "Alpha only task", status: "running" }],
          },
        ],
      },
      "sw_b"
    )

    expect(mappedB).not.toBeNull()
    expect(mappedB!.swarmId).toBe("sw_b")
    expect(mappedB!.title).toBe("Beta Sprint")
    expect(mappedB!.agents.map((a) => a.name)).toEqual(["beta-worker"])
    expect(mappedB!.planScopes).toHaveLength(0)
    expect(() => swarmStateSchema.parse(mappedB)).not.toThrow()

    const spy = vi
      .spyOn(ipcClient.native, "openInVSCode")
      .mockResolvedValue({ ok: false, error: "Refused outside workspace" })
    try {
      const res = await openWorktreeInVSCode("/etc/passwd")
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.error).toContain("Refused outside workspace")
      }
    } finally {
      spy.mockRestore()
    }
  })
})
