import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BackgroundProcessView,
  SwarmAgentView,
  SwarmStatusView,
} from "@shared/vscodeProtocol";

import { AgentMapButton, AgentMapDialog } from "@/features/agent-map";
import { BackgroundProcessDrawer } from "@/features/processes";
import { useAppStore } from "@/lib/app-store";
import * as rpcClient from "@/lib/rpc-client";

import { agentsForSession } from "../hooks/useAgentMap";

const SESSION = "ses_main";

function task(patch: Partial<BackgroundProcessView> = {}): BackgroundProcessView {
  return {
    taskId: "bg_1",
    sessionId: SESSION,
    group: "shells",
    toolName: "run_command",
    displayName: "Wait for CI",
    status: "running",
    progressKind: "indeterminate",
    summary: "",
    startedAtMs: Date.now() - 35_000,
    updatedAtMs: Date.now(),
    ...patch,
  };
}

function agent(patch: Partial<SwarmAgentView>): SwarmAgentView {
  return {
    agentId: "a1",
    sessionId: "ses_a1",
    label: "worker-1",
    role: "worker",
    depth: 1,
    status: "running",
    ...patch,
  };
}

function swarm(agents: SwarmAgentView[]): SwarmStatusView {
  return {
    swarmId: "sw1",
    label: "Swarm",
    agents,
    board: [],
    planItems: [],
    worktrees: [],
    conflicts: [],
  } as unknown as SwarmStatusView;
}

function renderMap() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AgentMapButton />
      <AgentMapDialog />
      <BackgroundProcessDrawer
        open={useAppStore.getState().backgroundDrawerOpen}
      />
    </QueryClientProvider>,
  );
}

describe("Agent map", () => {
  beforeEach(() => {
    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
    ) => {
      if (method !== "workspace.contextSnapshot") throw new Error(method);
      return { sessionId: SESSION, usedTokens: 422_300, maxTokens: 1_000_000 };
    }) as never);
    useAppStore.setState({
      activeSessionId: SESSION,
      activeSessionTitle: "Fix login",
      activeRoute: "settings",
      isStreamActive: true,
      sessionPrefsBySession: { [SESSION]: { modelLabel: "Claude Opus 5.5" } },
      backgroundTasks: [],
      activeSwarm: null,
      agentMapOpen: false,
      backgroundDrawerOpen: false,
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows the main agent, agents and running tasks, and opens a task's output", async () => {
    useAppStore.setState({
      backgroundTasks: [
        task(),
        task({ taskId: "bg_done", status: "completed" }),
        task({ taskId: "bg_other", sessionId: "ses_other" }),
      ],
      activeSwarm: swarm([
        agent({ agentId: "main", sessionId: SESSION, role: "coordinator" }),
        agent({ model: "Haiku 5.5", contextTokens: 12_400, taskLabel: "Tests" }),
        agent({ agentId: "a2", sessionId: "ses_a2", status: "completed" }),
      ]),
    });
    renderMap();

    const button = screen.getByTestId("agent-map-button");
    expect(button.textContent).toBe("2");
    fireEvent.click(button);

    const main = await screen.findByTestId("agent-map-main");
    expect(main.dataset.state).toBe("working");
    await waitFor(() =>
      expect(main.textContent).toContain(
        "Main agent · Claude Opus 5.5 · 422.3k tokens in context",
      ),
    );
    expect(screen.getByTestId("agent-map-agent-a1").textContent).toContain(
      "worker · Haiku 5.5 · 12.4k tokens in context",
    );
    expect(screen.queryByTestId("agent-map-agent-main")).toBeNull();
    expect(screen.queryByTestId("agent-map-agent-a2")).toBeNull();
    expect(screen.queryByTestId("agent-map-task-bg_done")).toBeNull();
    expect(screen.queryByTestId("agent-map-task-bg_other")).toBeNull();

    const row = screen.getByTestId("agent-map-task-bg_1");
    expect(row.textContent).toMatch(/Wait for CIshell3\ds/);
    fireEvent.click(row);
    expect(useAppStore.getState().agentMapOpen).toBe(false);
    expect(useAppStore.getState().backgroundDrawerOpen).toBe(true);
  });

  it("opens an agent's session, and hides the button when nothing works", async () => {
    useAppStore.setState({
      activeSwarm: swarm([
        agent({ reportBackToSessionId: SESSION, status: "blocked" }),
      ]),
      agentMapOpen: true,
    });
    const view = renderMap();
    const row = await screen.findByTestId("agent-map-agent-a1");
    expect(row.dataset.state).toBe("attention");
    fireEvent.click(row);
    expect(useAppStore.getState().activeSessionId).toBe("ses_a1");
    view.unmount();

    useAppStore.setState({
      activeSessionId: SESSION,
      activeSwarm: null,
      agentMapOpen: true,
    });
    renderMap();
    expect(screen.queryByTestId("agent-map-button")).toBeNull();
    expect(
      await screen.findByText("No agents or background tasks are running."),
    ).toBeTruthy();
  });

  it("ignores a swarm that belongs to another session", () => {
    expect(agentsForSession(swarm([agent({})]), SESSION)).toEqual([]);
    expect(agentsForSession(null, SESSION)).toEqual([]);
  });
});
