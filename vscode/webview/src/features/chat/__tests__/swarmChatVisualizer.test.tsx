import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __dispatchHostMessageForTest,
  createQueryClient,
  mapHistoryMessagesToTurns,
  useAppStore,
} from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

import {
  ChatWorkspaceView,
  LiveTraceController,
  resetAllLiveTraces,
  startSessionLiveTurn,
  type ChatTurnView,
} from "../index";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const SESSION_ID = "ses_vscode_swarm";

function renderWorkspace(initialTurns?: ChatTurnView[]) {
  const client = createQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <LiveTraceController />
      <ChatWorkspaceView sessionId={SESSION_ID} initialTurns={initialTurns} />
    </QueryClientProvider>,
  );
}

describe("VS Code Main Chat Subagent & Swarm Visualizer", () => {
  beforeEach(() => {
    resetAllLiveTraces();
    useAppStore.setState({
      activeSessionId: SESSION_ID,
      activeSwarm: null,
      activeSwarmRaw: null,
      sessionSwarmSnapshotBySession: {},
      sessionSwarmPushMessagesBySession: {},
      todosBySession: {},
      pendingPermission: null,
      isStreamActive: false,
      pendingUserTurn: null,
      fileChangesBySession: {},
    });
  });

  afterEach(() => {
    resetAllLiveTraces();
    cleanup();
    vi.restoreAllMocks();
  });

  it("auto-expands Flow view during live swarm/subagent calls and auto-collapses on completion", async () => {
    renderWorkspace(undefined);

    act(() => {
      startSessionLiveTurn({
        sessionId: SESSION_ID,
        userPrompt: "Coordinate parallel lint + review subagents",
      });
    });

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_start",
          session_id: SESSION_ID,
          call_id: "vs_spawn_1",
          name: "swarm",
          input: {
            action: "spawn",
            name: "schema-worker",
            task: "Validate protocol schema",
          },
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_done",
          session_id: SESSION_ID,
          call_id: "vs_spawn_1",
          name: "swarm",
          output: "Spawned worker schema-worker (session ses_vsw1)",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_start",
          session_id: SESSION_ID,
          call_id: "vs_dm_1",
          name: "swarm",
          input: {
            action: "dm",
            to: "schema-worker",
            tldr: "Check zod schemas",
            message: "Verify all new optional fields in vscodeProtocol.ts.",
          },
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_done",
          session_id: SESSION_ID,
          call_id: "vs_dm_1",
          name: "swarm",
          output: "Delivered DM to schema-worker",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_start",
          session_id: SESSION_ID,
          call_id: "vs_sub_1",
          name: "subagent",
          input: {
            subagent_type: "explore",
            description: "Inspect webview styles",
            prompt: "Confirm Tailwind v4 @source rules",
          },
        },
      });
    });

    const card = await screen.findByTestId("swarm-inline-activity-card");
    expect(card.getAttribute("data-expanded")).toBe("true");
    expect(card.getAttribute("data-active")).toBe("true");
    expect(screen.getAllByText("schema-worker").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Inspect webview styles").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("swarm-tab-messages"));
    expect(screen.getByText("Check zod schemas")).toBeTruthy();

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "tool_done",
          session_id: SESSION_ID,
          call_id: "vs_sub_1",
          name: "subagent",
          output: "Confirmed @source points to .engine/packages/ui.",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "swarm_status",
          session_id: SESSION_ID,
          swarm_id: "swm_vs",
          members: [
            {
              session_id: SESSION_ID,
              friendly_name: "coordinator",
              role: "coordinator",
              status: "completed",
            },
            {
              session_id: "ses_vsw1",
              friendly_name: "schema-worker",
              role: "worker",
              status: "completed",
            },
          ],
          subagents: [],
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "text_delta",
          session_id: SESSION_ID,
          text: "Both checks completed cleanly.",
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "turn_done",
          session_id: SESSION_ID,
        },
      });
    });

    await waitFor(() => {
      expect(
        screen
          .getByTestId("swarm-inline-activity-card")
          .getAttribute("data-expanded"),
      ).toBe("false");
    });
  });

  it("opens view-only agent inspector with Stop/Resume via swarm.kill RPC and NO DM input", async () => {
    const origCallRpc = rpcClient.callRpc;
    const rpcSpy = vi
      .spyOn(rpcClient, "callRpc")
      .mockImplementation((method, ...rest) => {
        if (method === "swarm.kill") {
          return Promise.resolve({
            ok: true,
            message: "Stopped worker-css.",
          } as never);
        }
        return origCallRpc(method, ...(rest as [never]));
      });

    renderWorkspace([]);

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "swarm_status",
          session_id: SESSION_ID,
          swarm_id: "swm_ctl_vs",
          members: [
            {
              session_id: SESSION_ID,
              friendly_name: "coordinator",
              role: "coordinator",
              status: "running",
            },
            {
              session_id: "ses_worker_css",
              friendly_name: "worker-css",
              role: "worker",
              status: "running",
              detail: "Auditing token classes",
            },
          ],
          subagents: [],
        },
      });
    });

    fireEvent.click(await screen.findByTestId("swarm-live-dock-toggle"));
    fireEvent.click(await screen.findByTestId("swarm-agent-card-ses_worker_css"));

    const inspector = await screen.findByTestId(
      "swarm-agent-inspector-ses_worker_css",
    );
    expect(inspector).toBeTruthy();
    // Enforce user UX requirement: view-only Main Chat inspector (no DM steering input)
    expect(inspector.querySelector("input")).toBeNull();
    expect(inspector.querySelector("textarea")).toBeNull();

    fireEvent.click(screen.getByTestId("swarm-stop-agent-ses_worker_css"));

    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith(
        "swarm.kill",
        expect.objectContaining({
          agentId: "ses_worker_css",
          swarmId: "swm_ctl_vs",
          resume: false,
        }),
      );
    });
  });

  it("renders SwarmLiveDock directly above TaskChecklistCard and hydrates from rayucode.swarm.snapshot rawSnapshot", async () => {
    act(() => {
      useAppStore.getState().setSessionTodos(SESSION_ID, [
        {
          id: "vs_t1",
          content: "Compile extension bundle",
          status: "in_progress",
        },
      ]);
    });

    const { container } = renderWorkspace([]);

    act(() => {
      useAppStore.getState().applyHostMessage({
        type: "rayucode.swarm.snapshot",
        swarm: null,
        rawSnapshot: {
          swarm_id: "swm_raw_vs",
          session_id: SESSION_ID,
          members: [
            {
              session_id: SESSION_ID,
              friendly_name: "coordinator",
              role: "coordinator",
              status: "running",
            },
            {
              session_id: "ses_build_w",
              friendly_name: "build-worker",
              role: "worker",
              status: "running",
              live_status: {
                phase: "running_tool",
                tool_name: "bash",
                tool_intent: "pnpm build:host",
                elapsed_ms: 8000,
              },
            },
          ],
          subagents: [],
        },
      });
      __dispatchHostMessageForTest({
        type: "rayucode.harness.frame",
        frame: {
          ev: "swarm_message",
          session_id: SESSION_ID,
          swarm_id: "swm_raw_vs",
          seq: 2,
          kind: "dm",
          from_session: "ses_build_w",
          from_name: "build-worker",
          to_session: SESSION_ID,
          to_name: "coordinator",
          tldr: "Host compiled with 0 errors",
          message: "Host bundle finished cleanly.",
          timestamp_ms: 1700000001000,
        },
      });
    });

    const dock = await screen.findByTestId("swarm-live-dock");
    const tasksSlot = container.querySelector(
      '[data-slot="chat-tasks-dock-slot"]',
    );
    expect(dock).toBeTruthy();
    expect(tasksSlot).not.toBeNull();
    expect(
      dock.compareDocumentPosition(tasksSlot!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(dock.getAttribute("data-active")).toBe("true");
  });

  it("reconstructs collapsed swarmActivity from persisted history replay in VS Code", () => {
    const turns: ChatTurnView[] = mapHistoryMessagesToTurns(SESSION_ID, [
      {
        role: "user",
        content: "Verify both UI targets",
      },
      {
        role: "tool",
        toolName: "swarm",
        toolInput: {
          action: "spawn",
          name: "ui-worker",
          task: "Audit shared swarm components",
        },
        content: "Spawned ui-worker",
      },
      {
        role: "tool",
        toolName: "subagent",
        toolInput: {
          subagent_type: "judge",
          description: "Verify accessibility contrast",
        },
        content: "WCAG AA contrast verified.",
      },
      {
        role: "user",
        content:
          "DM from ui-worker: \u200b\u200bswarm-tldr:collapsed\u200b\u200bShared UI verified\nAll tokens valid.",
      },
      {
        role: "assistant",
        content: "UI audit and accessibility check passed.",
      },
    ]).map((t) => ({
      ...t,
      answerBullets: [],
      groups: t.groups,
    }));

    expect(turns).toHaveLength(1);
    expect(turns[0]?.swarmActivity).toBeDefined();

    renderWorkspace(turns);

    const card = screen.getByTestId("swarm-inline-activity-card");
    expect(card.getAttribute("data-expanded")).toBe("false");
    expect(screen.queryByTestId("swarm-live-dock")).toBeNull();

    fireEvent.click(screen.getByTestId("swarm-inline-toggle"));
    expect(card.getAttribute("data-expanded")).toBe("true");
    expect(screen.getByText("ui-worker")).toBeTruthy();
    expect(screen.getByText("Verify accessibility contrast")).toBeTruthy();

    fireEvent.click(screen.getByTestId("swarm-tab-messages"));
    expect(screen.getByText("Shared UI verified")).toBeTruthy();
  });
});
