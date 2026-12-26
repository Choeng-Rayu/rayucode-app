import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummaryView } from "@shared/vscodeProtocol";

import { SidebarProjectsPane } from "@/features/shell";
import { createQueryClient, useAppStore } from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

const FOLDER = "/workspace/rayucode-v2";
const now = Date.now();

const chat = (
  sessionId: string,
  title: string,
  minutesAgo: number,
  more: Partial<SessionSummaryView> = {},
): SessionSummaryView => ({
  sessionId,
  title,
  workingDir: FOLDER,
  status: "idle",
  updatedAtMs: now - minutesAgo * 60_000,
  ...more,
});
const agent = (
  sessionId: string,
  title: string,
  minutesAgo: number,
  more: Partial<SessionSummaryView> = {},
) => chat(sessionId, title, minutesAgo, { parentSessionId: "shop", ...more });

const SWARM = [
  chat("shop", "Build the online shop", 5),
  agent("snail", "Write the product page", 3, { agentStatus: "closed" }),
  agent("tiger", "Test the payment", 1, { agentStatus: "crashed" }),
  chat("font", "Fix the font", 9),
];

function show(sessions: SessionSummaryView[]) {
  const original = rpcClient.callRpc;
  vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
    method: string,
    params?: Record<string, unknown>,
  ) => {
    if (method === "sessions.list") return { sessions };
    if (method === "workspace.ledger.get") return null;
    return original(method as never, params as never);
  }) as typeof rpcClient.callRpc);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <SidebarProjectsPane />
    </QueryClientProvider>,
  );
}

/** The chats of the project, from top to bottom. */
const rows = () =>
  screen
    .queryAllByTestId(/^session-row-(shop|snail|tiger|font|a\d+)$/)
    .map((row) => row.getAttribute("data-testid")!.replace("session-row-", ""));
const inProject = async () =>
  within(
    (await screen.findByTestId("session-row-font")).closest<HTMLElement>(
      '[data-testid^="project-group-"]',
    )!,
  );

describe("agents in the sidebar", () => {
  beforeEach(() => {
    useAppStore.setState({
      activeSessionId: null,
      workspaceLedger: null,
      workspaces: [{ name: "rayucode-v2", path: FOLDER, isPrimary: true }],
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("are listed under the chat that started them, and only on request", async () => {
    show(SWARM);
    const project = await inProject();
    const toggle = project.getByRole("button", {
      name: "Show 2 subagents of Build the online shop",
    });
    expect(rows()).toEqual(["shop", "font"]);

    fireEvent.click(toggle);
    expect(rows()).toEqual(["shop", "tiger", "snail", "font"]);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      project.getByRole("img", {
        name: "Subagent of Build the online shop, did not finish",
      }),
    ).toBeTruthy();

    fireEvent.click(toggle);
    expect(rows()).toEqual(["shop", "font"]);
  });

  it("are shown when one of them is open", async () => {
    useAppStore.setState({ activeSessionId: "snail" });
    show(SWARM);
    await inProject();
    expect(rows()).toEqual(["shop", "tiger", "snail", "font"]);
  });

  it("are found by a search", async () => {
    show(SWARM);
    await inProject();
    fireEvent.click(screen.getByTestId("sidebar-search-toggle"));
    fireEvent.change(screen.getByPlaceholderText("Search chats..."), {
      target: { value: "payment" },
    });
    expect(rows()).toEqual(["tiger"]);
  });

  it("go away with their chat when it is archived", async () => {
    show(
      SWARM.map((each) =>
        each.sessionId === "shop" ? { ...each, archived: true } : each,
      ),
    );
    await inProject();
    expect(rows()).toEqual(["font"]);
  });

  it("can be archived on their own", async () => {
    show(
      SWARM.map((each) =>
        each.sessionId === "tiger" ? { ...each, archived: true } : each,
      ),
    );
    const project = await inProject();
    fireEvent.click(project.getByRole("button", { name: /^Show 1 subagent of/ }));
    expect(rows()).toEqual(["shop", "snail", "font"]);
  });

  it("count as work of a closed project", async () => {
    show(
      SWARM.map((each) =>
        each.sessionId === "snail" ? { ...each, status: "running" as const } : each,
      ),
    );
    const project = await inProject();
    expect(
      project.getByTestId("agent-chats-toggle").getAttribute("title"),
    ).toBe("2 subagents, 1 working");
    fireEvent.click(project.getByText("rayucode-v2"));
    const badge = await screen.findByTestId("project-running-rayucode-v2");
    expect(badge.getAttribute("aria-label")).toBe("1 chat is working");
    fireEvent.click(screen.getByText("rayucode-v2"));
  });
});
