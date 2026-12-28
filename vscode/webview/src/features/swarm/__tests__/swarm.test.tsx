import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useLiveTraceStore, type ChatTurnView } from "@/features/chat";
import { SwarmView } from "@/features/swarm";
import { __dispatchHostMessageForTest, createQueryClient, useAppStore } from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

const MAIN = "session_owl_1798366835633_15f3";
const FOX = "session_fox_1798366835700_1a2b";
const BAT = "session_bat_1798366835800_3c4d";

function rawSwarm(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    swarm_id: "swm_1",
    swarms: [
      { swarm_id: "swm_1", label: null, title: "Build the shop", coordinator_session_id: MAIN, member_count: 3 },
      { swarm_id: "swm_2", label: "Fix the invoices", members: [{ session_id: "ses_x", friendly_name: "crab", swarm_id: "swm_2", role: "agent", status: "ready" }] },
    ],
    members: [
      { session_id: MAIN, swarm_id: "swm_1", friendly_name: "owl", role: "coordinator", status: "ready" },
      { session_id: FOX, swarm_id: "swm_1", friendly_name: "fox", role: "agent", status: "running", task_label: "Login page", files_touched: ["/work/shop/src/login.tsx"] },
      { session_id: BAT, swarm_id: "swm_1", friendly_name: "bat", role: "agent", status: "failed", detail: "HTTP 403", task_label: "Cart" },
    ],
    board: [
      { id: 1, session_id: MAIN, timestamp_ms: 1_798_366_840_000, event: { type: "notification", notification_type: "dm", to_session: FOX, message: "Use the form." } },
    ],
    ...more,
  };
}

const dispatch = (message: Record<string, unknown>) =>
  act(() => __dispatchHostMessageForTest(message as Parameters<typeof __dispatchHostMessageForTest>[0]));
const snapshot = (raw = rawSwarm()) =>
  dispatch({ type: "rayucode.swarm.snapshot", swarm: null, rawSnapshot: raw });

/** The page as VS Code runs it: every call goes to the host, and `answers` says what comes back. */
function show(answers: Record<string, unknown> = {}) {
  const callRpc = vi.spyOn(rpcClient, "callRpc").mockImplementation((async (method: string) => {
    const answer = method in answers ? answers[method] : method === "settings.models.get" ? { routes: [] } : { ok: true };
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof rpcClient.callRpc);
  vi.spyOn(rpcClient, "isVsCodeWebview").mockReturnValue(true);
  const postToHost = vi.spyOn(rpcClient, "postToHost").mockImplementation(() => {});
  render(
    <QueryClientProvider client={createQueryClient()}>
      <SwarmView />
    </QueryClientProvider>,
  );
  const callsOf = (method: string) =>
    callRpc.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
  return { callRpc, postToHost, callsOf };
}

const openMenu = () => fireEvent.click(screen.getByTestId("swarm-menu"));

describe("Swarm view in VS Code", () => {
  let stopListening = () => {};

  afterEach(() => stopListening());

  beforeEach(() => {
    vi.restoreAllMocks();
    stopListening = rpcClient.onHostMessage((msg) => useAppStore.getState().applyHostMessage(msg));
    window.localStorage?.clear();
    useAppStore.setState({
      surface: "swarmTab",
      activeSessionId: MAIN,
      activeSwarm: null,
      activeSwarmRaw: null,
      swarmFocus: null,
      capabilities: ["swarm_mutations_v1"],
      pendingPermissionsBySession: {},
      pendingPermissionBySession: {},
      sessionSwarmSnapshotBySession: {},
      sessionSwarmPushMessagesBySession: {},
    });
  });

  it("reads the raw snapshot of the engine, and is named after the chat", async () => {
    const { callsOf } = show();
    snapshot();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Build the shop");
    fireEvent.click(screen.getByTestId("swarm-tab-board"));
    expect(screen.getByRole("article").getAttribute("aria-label")).toBe("1, Main agent to Login page");
    expect(screen.getByTestId("need-failed").textContent).toContain("Cart failed");
    expect(callsOf("swarm.status")).toHaveLength(1);
    // Another swarm comes from the same snapshot.
    openMenu();
    fireEvent.click(screen.getByTestId("switch-swarm-swm_2"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Fix the invoices");
  });

  it("answers questions of agents, and forgets those that were answered in the chat", async () => {
    const { callsOf } = show();
    snapshot();
    const ask = (requestId: string, description: string) => ({
      sessionId: MAIN,
      requestId,
      toolName: "bash",
      description,
      askedAtMs: Date.now(),
    });
    dispatch({
      type: "rayucode.permission.openChanged",
      pendingPermissions: { [MAIN]: [ask("p1", "Worker fox: Run `npm test`"), ask("p2", "Worker fox: Run `ls`")] },
    });
    expect(screen.getAllByTestId("need-permission")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("need-allow-session-p1"));
    await waitFor(() => expect(screen.getAllByTestId("need-permission")).toHaveLength(1));
    expect(callsOf("sessions.respondPermission")).toEqual([
      { sessionId: MAIN, requestId: "p1", decision: "allow_always" },
    ]);
    dispatch({ type: "rayucode.permission.resolved", sessionId: MAIN, requestId: "p2", decision: "deny" });
    expect(screen.queryByTestId("need-permission")).toBeNull();
  });

  it("keeps a question open when the answer did not arrive", async () => {
    show({ "sessions.respondPermission": new Error("Socket closed") });
    snapshot();
    dispatch({
      type: "rayucode.permission.openChanged",
      pendingPermissions: { [FOX]: [{ sessionId: FOX, requestId: "p1", toolName: "write", description: "write a.txt" }] },
    });
    fireEvent.click(screen.getByTestId("need-deny-p1"));
    expect((await screen.findByRole("alert")).textContent).toBe("Socket closed");
    expect(screen.getByTestId("need-permission").textContent).toContain("Login page wants to write a file");
  });

  it("sends every action to the host, with the swarm and the chat of the agent", async () => {
    const { callsOf } = show();
    snapshot(rawSwarm({ pending_proposals: [{ proposal_id: FOX, author: "fox", summary: "1 item(s)", status: "pending" }] }));
    fireEvent.click(screen.getByTestId(`approve-proposal-${FOX}`));
    fireEvent.click(screen.getByTestId(`need-resume-${BAT}`));
    openMenu();
    fireEvent.click(screen.getByTestId("swarm-pause-all-btn"));
    fireEvent.click(screen.getByTestId("swarm-stop-all-yes"));
    fireEvent.click(screen.getByTestId("swarm-tab-board"));
    const input = screen.getByTestId("write-box-input");
    fireEvent.change(input, { target: { value: "Use cents." } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callsOf("swarm.broadcast")).toEqual([{ swarmId: "swm_1", message: "Use cents." }]));
    expect(callsOf("swarm.planDecide")).toEqual([{ swarmId: "swm_1", proposalId: FOX, decision: "approve" }]);
    expect(callsOf("swarm.kill")).toEqual([{ swarmId: "swm_1", agentId: BAT, resume: true }]);
    expect(callsOf("swarm.pauseAll")).toEqual([{ swarmId: "swm_1", pause: true }]);
  });

  it("says what went wrong and keeps the text", async () => {
    show({ "swarm.dm": { ok: false, message: "The agent has ended" } });
    snapshot();
    fireEvent.click(screen.getByTestId("swarm-tab-board"));
    const input = screen.getByTestId("write-box-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "@login" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "Hello" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect((await screen.findByTestId("write-box-error")).textContent).toBe("The agent has ended");
    expect(input.value).toBe("Hello");
  });

  it("only looks into the history of the agent whose details are open", async () => {
    const { callsOf, postToHost } = show({
      "swarm.peekSession": {
        entries: [{ id: "1", role: "tool", tool: { name: "bash", input: { command: "npm test" } }, content: "ok" }],
        todos: [{ content: "Build the form", status: "in_progress" }],
      },
    });
    snapshot();
    expect(callsOf("swarm.peekSession")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("swarm-tab-agents"));
    fireEvent.click(screen.getByTestId(`select-agent-${FOX}`));
    const details = screen.getByTestId("agent-inspector");
    expect(await within(details).findByText("Build the form")).toBeTruthy();
    expect(within(details).getAllByText(/npm test/).length).toBeGreaterThan(0);
    expect(callsOf("swarm.peekSession")).toEqual([{ sessionId: FOX }]);
    fireEvent.click(within(details).getByText("/work/shop/src/login.tsx"));
    expect(postToHost).toHaveBeenCalledWith({
      type: "rayucode.editor.openFile",
      path: "/work/shop/src/login.tsx",
      line: 1,
    });
    // The swarm tab has no chat of its own, and the main chat keeps its place.
    const tab = { type: "rayucode.ui.openChatTab", sessionId: FOX, title: "Login page" };
    fireEvent.click(screen.getByTestId("inspector-open-chat-btn"));
    expect(postToHost).toHaveBeenLastCalledWith(tab);
    fireEvent.click(screen.getByTestId("inspector-back"));
    fireEvent.click(screen.getByTestId(`agent-menu-${FOX}`));
    fireEvent.click(screen.getByText("Open in new window"));
    expect(postToHost).toHaveBeenLastCalledWith({ ...tab, newWindow: true });
  });

  it("hides what the connected engine cannot do", () => {
    useAppStore.setState({ capabilities: [] });
    show();
    snapshot();
    openMenu();
    expect(screen.queryByTestId("swarm-toggle-spawn-btn")).toBeNull();
    expect(screen.queryByTestId("swarm-pause-all-btn")).toBeNull();
    expect(screen.queryByTestId("swarm-rename-btn")).toBeNull();
    expect(screen.queryByTestId(`need-resume-${BAT}`)).toBeNull();
    fireEvent.click(screen.getByTestId("swarm-tab-board"));
    expect(screen.queryByTestId("write-box")).toBeNull();
  });

  it("starts the agents of a new swarm together, not in the old one", async () => {
    const { callsOf } = show({ "swarm.spawn": { ok: true, agent: { swarmId: "swm_9", sessionId: "ses_new" } } });
    snapshot();
    openMenu();
    fireEvent.click(screen.getByTestId("open-launchpad-menu-item"));
    fireEvent.change(screen.getByTestId("swarm-launchpad-goal"), { target: { value: "Fix the total" } });
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));
    await waitFor(() => expect(screen.queryByTestId("swarm-launchpad")).toBeNull());
    expect(callsOf("swarm.spawn")).toMatchObject([
      { label: "builder-1", useWorktree: true, prompt: "Fix the total" },
      { label: "verifier-1", swarmId: "swm_9", useWorktree: false },
    ]);
    expect((callsOf("swarm.spawn")[0] as { swarmId?: string }).swarmId).toBeUndefined();
  });

  it("opens in a tab of its own from the side bar, and switches the automatic opening", () => {
    useAppStore.setState({ surface: "sidebar" });
    const { postToHost } = show();
    snapshot();
    fireEvent.click(screen.getByTestId("swarm-expand-editor-btn"));
    expect(postToHost).toHaveBeenCalledWith({
      type: "rayucode.ui.openSwarmTab",
      swarmId: "swm_1",
      sessionId: MAIN,
      preserveFocus: false,
    });
    openMenu();
    const was = useAppStore.getState().autoOpenSwarmTab;
    fireEvent.click(screen.getByTestId("swarm-auto-open-toggle"));
    expect(useAppStore.getState().autoOpenSwarmTab).toBe(!was);
  });

  it("shows helpers of the chat, and the agent that was clicked there", () => {
    const { callsOf } = show();
    const node = { todoItems: [], todoCompleted: 0, todoTotal: 0, filesTouched: [], status: "running" };
    dispatch({
      type: "rayucode.swarm.focus",
      sessionId: MAIN,
      focusAgentId: "sub_1",
      focusSeq: 1,
      turnActivity: {
        rootSessionId: MAIN,
        agents: [
          { ...node, id: MAIN, sessionId: MAIN, name: "coordinator", kind: "coordinator", role: "coordinator" },
          { ...node, id: "sub_1", sessionId: "sub_1", name: "Look around", kind: "subagent", role: "subagent", parentSessionId: MAIN },
        ],
        messages: [],
        planItems: [],
        hasActiveWork: true,
        updatedAtMs: Date.now(),
      },
    });
    expect(screen.getByTestId("agent-inspector").getAttribute("data-agent-id")).toBe("sub_1");
    // A helper has no chat that could be read.
    expect(callsOf("swarm.peekSession")).toHaveLength(0);
    expect(screen.queryByTestId("inspector-open-chat-btn")).toBeNull();
  });

  it("follows the turn of its chat, which goes on while this page has taken its place", () => {
    const starting = (status: "spawned" | "failed") => ({
      swarmId: "swm_1",
      agents: [
        { id: "spawn:1", sessionId: "spawn:1", name: "Search", kind: "worker" as const, role: "worker", status, taskLabel: "Search", prompt: "Build the search", todoItems: [], todoCompleted: 0, todoTotal: 0, filesTouched: [] },
      ],
      messages: [],
      planItems: [],
      hasActiveWork: true,
      updatedAtMs: 1,
    });
    useAppStore.getState().setSwarmFocus({ swarmId: "swm_1", sessionId: MAIN, turnActivity: starting("spawned") });
    show();
    snapshot();
    expect(screen.queryByTestId("need-not_started")).toBeNull();
    act(() =>
      useLiveTraceStore.setState({
        liveTurnsBySession: { [MAIN]: { swarmActivity: starting("failed") } as Partial<ChatTurnView> as ChatTurnView },
      }),
    );
    expect(screen.getByTestId("need-not_started").textContent).toContain("Search could not be started");
    fireEvent.click(screen.getByTestId("swarm-tab-board"));
    expect(screen.getByRole("feed").textContent).toContain("Not started. Build the search");
    act(() => useLiveTraceStore.setState({ liveTurnsBySession: {} }));
  });

  it("works in the preview without a host", async () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <SwarmView />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "VS Code Extension Wave 2" })).toBeTruthy();
    expect(screen.getByTestId("need-plan").textContent).toContain("wants to change the plan");
  });
});
