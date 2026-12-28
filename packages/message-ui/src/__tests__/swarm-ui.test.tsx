import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  deriveChatSwarmState,
  getDefaultWorkerName,
  INHERIT_MODEL_VALUE,
  parseReadFileEntry,
  SharedChatSwarmDock,
  SharedSwarmView,
  SwarmChatTriggerStrip,
  validateSpawnWorkerInput,
  type SharedSwarmAgent,
  type SharedSwarmBoardMessage,
  type SharedSwarmPermission,
  type SharedSwarmState,
  type SharedSwarmViewProps,
} from "../swarm";
import { forgetMessages } from "../swarm/board-memory";

const T = Date.now() - 60_000;
const ok = () => vi.fn().mockResolvedValue({ ok: true as const });

function agent(id: string, taskLabel: string, more: Partial<SharedSwarmAgent> = {}): SharedSwarmAgent {
  return {
    id,
    name: id,
    sessionId: `session_${id}_1798366835633_15f3`,
    kind: "worker",
    role: "agent",
    worktree: "shop",
    worktreePath: "/work/shop",
    state: "running",
    task: taskLabel,
    taskLabel,
    model: "Sonnet 5.6",
    todoLane: [],
    commands: [],
    canResume: true,
    ...more,
  };
}

function message(id: string, from: string, to: string, text: string, more: Partial<SharedSwarmBoardMessage> = {}): SharedSwarmBoardMessage {
  return { id, tag: "dm", kind: "dm", from, fromId: from, to, toId: to, text, timestampMs: T, ...more };
}

function createSwarm(more: Partial<SharedSwarmState> = {}): SharedSwarmState {
  return {
    swarmId: "swm_1",
    title: "Build the shop",
    planVersion: "plan v3",
    credits: "1.42 cr",
    kvCachePct: 94,
    agents: [
      agent("otter", "", { kind: "coordinator", role: "coordinator", isCoordinator: true, state: "coordinating", model: "Opus 5.6" }),
      agent("fox", "Login page", {
        activeToolName: "read",
        activeToolIntent: "Reading README.md",
        startedAtMs: Date.now() - 11_000,
        todoLane: [
          { id: "1", text: "Read the routes", status: "done" },
          { id: "2", text: "Build the form", status: "now" },
        ],
        readFiles: ["src/routes.ts:10-40"],
      }),
      agent("owl", "Cart", { state: "completed", elapsedSecs: 125, completionReport: "The **cart** works." }),
    ],
    messages: [
      message("m1", "otter", "fox", "Build the login page.\n\n- with a **form**", { kind: "spawn" }),
      message("m2", "fox", "owl", "Which function gives me the total?", { timestampMs: T + 1_000 }),
      message("m3", "owl", "otter", "The **cart** works.", { kind: "report", timestampMs: T + 2_000 }),
    ],
    planScopes: [],
    worktrees: [],
    ...more,
  };
}

const ask = (id: string, agentName: string, description = "Run `npm test`"): SharedSwarmPermission => ({
  requestId: id,
  sessionId: "main-chat",
  toolName: "bash",
  description,
  agentName,
  askedAtMs: Date.now() - 5_000,
});

function show(props: Partial<SharedSwarmViewProps> = {}) {
  const view = (next: Partial<SharedSwarmViewProps>) => (
    <SharedSwarmView swarm={createSwarm()} onSpawnWorker={ok()} {...props} {...next} />
  );
  const result = render(view({}));
  return { ...result, update: (next: Partial<SharedSwarmViewProps>) => result.rerender(view(next)) };
}

const openTab = (name: "board" | "agents" | "graph") => fireEvent.click(screen.getByTestId(`swarm-tab-${name}`));
const openMenu = () => fireEvent.click(screen.getByTestId("swarm-menu"));
const menuWords = () => [...screen.getByRole("menu").querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
const postTexts = () => screen.queryAllByRole("article").map((post) => post.textContent);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  forgetMessages();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("swarm view: header and tabs", () => {
  it("says in words what it is and how it is going", () => {
    const { update } = show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Build the shop");
    expect(screen.getByTestId("swarm-mood")).toHaveTextContent("Working");
    update({ permissions: [ask("1", "fox")] });
    expect(screen.getByTestId("swarm-mood")).toHaveTextContent("Needs you");
    const finished = createSwarm();
    update({ swarm: { ...finished, agents: finished.agents.filter((item) => item.id !== "fox") } });
    expect(screen.getByTestId("swarm-mood")).toHaveTextContent("Done");
  });

  it("keeps everything rare in one menu", async () => {
    const onStopAll = ok();
    const onSelectSwarm = vi.fn();
    const onToggle = vi.fn();
    show({
      swarms: [
        { swarmId: "swm_1", title: "Build the shop", memberCount: 3 },
        { swarmId: "swm_2", title: "Fix the invoices", memberCount: 1 },
      ],
      autoOpenSwarmTab: true,
      onToggleAutoOpenSwarmTab: onToggle,
      onRenameSwarm: ok(),
      onStopAll,
      onSelectSwarm,
      onShowLaunchpad: vi.fn(),
    });
    openMenu();
    const menu = screen.getByRole("menu", { name: "Swarm" });
    expect(menuWords()).toEqual([
      "Rename",
      "Add an agent",
      "Stop all agents",
      "Open by itself when agents start",
      "Fix the invoices1 agent",
      "New swarm",
    ]);
    expect(menu).toHaveTextContent("1.42 credits · 94% from the cache");
    expect(screen.getByTestId("swarm-auto-open-toggle")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByTestId("swarm-auto-open-toggle"));
    expect(onToggle).toHaveBeenCalledWith(false);
    openMenu();
    fireEvent.click(screen.getByTestId("switch-swarm-swm_2"));
    expect(onSelectSwarm).toHaveBeenCalledWith("swm_2");

    // Stopping everyone cannot be taken back, so it asks once.
    openMenu();
    fireEvent.click(screen.getByTestId("swarm-pause-all-btn"));
    expect(onStopAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("swarm-stop-all-yes"));
    expect(onStopAll).toHaveBeenCalledTimes(1);
  });

  it("offers to go on when nobody works, and hides what the engine cannot do", () => {
    const swarm = createSwarm();
    const onResumeAll = ok();
    const paused = swarm.agents.map((item) => (item.id === "fox" ? { ...item, state: "paused" as const } : item));
    const { update } = show({ swarm: { ...swarm, agents: paused }, onStopAll: ok(), onResumeAll });
    openMenu();
    expect(screen.queryByTestId("swarm-pause-all-btn")).toBeNull();
    fireEvent.click(screen.getByTestId("swarm-resume-all-btn"));
    expect(onResumeAll).toHaveBeenCalledTimes(1);
    update({ capabilities: { canSpawn: false, canPauseAll: false } });
    openMenu();
    expect(menuWords()).toEqual([]);
    expect(screen.getByRole("menu")).toHaveTextContent("94% from the cache");
  });

  it("renames the swarm, keeps the text when that fails, and Escape leaves", async () => {
    const onRenameSwarm = vi.fn().mockResolvedValueOnce({ ok: false, error: "Name is taken" }).mockResolvedValueOnce({ ok: true });
    show({ onRenameSwarm });
    const rename = () => {
      openMenu();
      fireEvent.click(screen.getByTestId("swarm-rename-btn"));
    };
    rename();
    const input = screen.getByTestId("swarm-rename-input");
    expect(input).toHaveValue("Build the shop");
    fireEvent.change(input, { target: { value: "New shop" } });
    fireEvent.submit(input);
    expect(await screen.findByTestId("swarm-rename-error")).toHaveTextContent("Name is taken");
    fireEvent.submit(input);
    await waitFor(() => expect(screen.queryByTestId("swarm-rename-input")).toBeNull());
    expect(onRenameSwarm).toHaveBeenLastCalledWith("New shop");
    rename();
    fireEvent.keyDown(screen.getByTestId("swarm-rename-input"), { key: "Escape" });
    expect(screen.queryByTestId("swarm-rename-input")).toBeNull();
  });

  it("starts with the graph, works with the arrow keys and remembers the last tab", () => {
    const { unmount } = show();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Graph", "Agents3", "Board3"]);
    expect(screen.getByTestId("graph-agent-fox")).toBeInTheDocument();
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    tabs[0]!.focus();
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(tabs[1]).toHaveFocus();
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Agents3");
    unmount();
    show();
    expect(screen.getByTestId("swarm-tab-agents")).toHaveAttribute("aria-selected", "true");
  });

  it("does nothing while the page is hidden", () => {
    const { update } = show();
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    update({ swarm: createSwarm({ title: "Another name" }) });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Build the shop");
    hidden.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Another name");
  });
});

describe("swarm view: what needs you", () => {
  it("stands above each tab, but not above an open agent or a search", () => {
    show({ permissions: [ask("1", "fox")], onDecidePermission: ok() });
    for (const tab of ["graph", "agents", "board"] as const) {
      openTab(tab);
      expect(screen.getByTestId("need-permission")).toHaveTextContent("Login page wants to run a command");
    }
    fireEvent.click(screen.getByTestId("board-search-toggle"));
    fireEvent.change(screen.getByTestId("board-search"), { target: { value: "cart" } });
    expect(screen.queryByTestId("needs-you")).toBeNull();
    openTab("agents");
    fireEvent.click(screen.getByTestId("select-agent-owl"));
    expect(screen.queryByTestId("needs-you")).toBeNull();
  });

  it("answers the questions of agents, the same one of several agents together", async () => {
    const onDecidePermission = vi.fn().mockResolvedValue({ ok: true });
    const permissions = [ask("1", "fox"), ask("2", "owl"), ask("3", "fox", "Run `rm -r dist`")];
    const { update } = show({ permissions, onDecidePermission });
    const cards = screen.getAllByTestId("need-permission");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("Login page and Cart want to run a command");
    expect(within(cards[0]!).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Login page",
      "Cart",
      "Allow once",
      "Allow for session",
      "Deny",
    ]);

    fireEvent.click(screen.getByTestId("need-allow-session-1"));
    await waitFor(() => expect(onDecidePermission).toHaveBeenCalledTimes(2));
    expect(onDecidePermission.mock.calls).toEqual([
      [permissions[0], "allow_always"],
      [permissions[1], "allow_always"],
    ]);
    onDecidePermission.mockResolvedValue({ ok: false, error: "The engine did not answer" });
    fireEvent.click(screen.getByTestId("need-deny-3"));
    expect(await screen.findByRole("alert")).toHaveTextContent("The engine did not answer");
    expect(onDecidePermission).toHaveBeenLastCalledWith(permissions[2], "deny");

    // Answered in the chat: the question goes away here too.
    update({ permissions: [] });
    expect(screen.queryByTestId("needs-you")).toBeNull();
  });

  it("shows plans, silent and failed agents and conflicts with what can be done", async () => {
    const swarm = createSwarm({
      pendingProposals: [{ id: "session_fox_1798366835633_15f3", summary: "1 item(s)", proposedBy: "fox", status: "pending", rationale: "c1: Test the search" }],
      conflicts: [{ id: "c", file: "/work/shop/src/money.ts", agentIds: ["fox", "owl"] }],
    });
    swarm.agents.push(
      agent("bat", "Search", { stalledSecs: 700 }),
      agent("spawn:1", "Docs", { state: "not_started", note: "no folder /x", sessionId: undefined }),
    );
    const [onDecidePlan, onResumeAgent, onStopAgent] = [ok(), ok(), ok()];
    show({ swarm, onDecidePlan, onResumeAgent, onStopAgent });

    // Two at once, so that the posts stay in view.
    expect(screen.getAllByTestId(/^need-(?:plan|stuck|not_started|conflict)$/)).toHaveLength(2);
    expect(screen.getByTestId("needs-you-more")).toHaveTextContent("2 more");
    fireEvent.click(screen.getByTestId("needs-you-more"));

    expect(screen.getByTestId("need-plan")).toHaveTextContent("Login page wants to change the planTest the search");
    fireEvent.click(screen.getByTestId("approve-proposal-session_fox_1798366835633_15f3"));
    await waitFor(() => expect(onDecidePlan).toHaveBeenCalledWith("session_fox_1798366835633_15f3", "approve"));

    const stuck = screen.getByTestId("need-stuck");
    expect(stuck).toHaveTextContent("Search has shown no sign of life for 11 min");
    fireEvent.click(within(stuck).getByText("Resume"));
    await waitFor(() => expect(onResumeAgent).toHaveBeenCalledWith("bat"));
    await waitFor(() => expect(screen.getByTestId("need-stop-bat")).toBeEnabled());
    fireEvent.click(screen.getByTestId("need-stop-bat"));
    await waitFor(() => expect(onStopAgent).toHaveBeenCalledWith("bat"));

    const notStarted = screen.getByTestId("need-not_started");
    expect(notStarted).toHaveTextContent("Docs could not be startedno folder /x");
    expect(within(notStarted).queryByText("Resume")).toBeNull();
    fireEvent.click(within(notStarted).getByRole("button", { name: "Put aside" }));
    expect(screen.queryByTestId("need-not_started")).toBeNull();

    expect(screen.getByTestId("need-conflict")).toHaveTextContent("Login page and Cart changed the same file: src/money.ts");
    fireEvent.click(within(screen.getByTestId("need-stuck")).getByText("Look"));
    expect(screen.getByTestId("agent-inspector")).toHaveAttribute("data-agent-id", "bat");
  });
});

describe("swarm view: board", () => {
  beforeEach(() => window.localStorage.setItem("rayu-swarm-tab", "board"));

  it("shows who wrote to whom, and the whole text as Markdown on a click", () => {
    show();
    expect(screen.getByRole("feed", { name: "Posts" })).toBeInTheDocument();
    const [task, question, report] = screen.getAllByRole("article");
    expect(task).toHaveAccessibleName("1, Main agent to Login page");
    expect(task).toHaveTextContent("Task. Build the login page.");
    expect(question).toHaveTextContent("Question. Which function gives me the total?");
    expect(report).toHaveTextContent("Report. The cart works.");
    expect(within(question!).queryByRole("button", { expanded: false })).toBeNull();

    fireEvent.click(within(task!).getByRole("button", { expanded: false }));
    expect(within(task!).getByText("form").tagName).toBe("STRONG");
    // With the keyboard: from post to post, and Enter closes it again.
    report!.focus();
    fireEvent.keyDown(report!, { key: "ArrowUp" });
    fireEvent.keyDown(question!, { key: "ArrowUp" });
    expect(task).toHaveFocus();
    fireEvent.keyDown(task!, { key: "Enter" });
    expect(within(task!).queryByText("form")).toBeNull();
  });

  it("keeps the task of an agent on the board when the engine does not say it any more", () => {
    const swarm = createSwarm({ messages: [] });
    const withTask = (more: Partial<SharedSwarmAgent>) => ({
      ...swarm,
      agents: swarm.agents.map((item) => (item.id === "fox" ? { ...item, ...more } : item)),
    });
    const { update } = show({ swarm: withTask({ prompt: "Build the login page with a form." }) });
    expect(postTexts()).toHaveLength(1);
    update({ swarm: withTask({ prompt: undefined, state: "completed", todoLane: [{ id: "1", text: "Another step", status: "done" }] }) });
    expect(screen.getByRole("article")).toHaveTextContent("Task. Build the login page with a form.");
  });

  it("keeps old posts that the engine drops, but not those of the chat, which come again with other ids", () => {
    const text = "Use cents everywhere.";
    const own = (id: string) => message(id, "otter", "all", text, { kind: "broadcast", source: "turn", timestampMs: undefined });
    const swarm = createSwarm({ messages: [message("m1", "fox", "owl", "Hello"), own("live-1")] });
    const { update } = show({ swarm });
    expect(postTexts()).toHaveLength(2);
    update({ swarm: { ...swarm, messages: [message("m2", "owl", "fox", "Thanks", { timestampMs: T + 9_000 }), own("history-7")] } });
    expect(screen.getAllByRole("article").map((post) => post.getAttribute("aria-label"))).toEqual([
      "1, Main agent to everyone",
      "2, Login page to Cart",
      "3, Cart to Login page",
    ]);
  });

  it("takes the whole task of an agent once it is known", () => {
    const [otter, fox] = createSwarm().agents as [SharedSwarmAgent, SharedSwarmAgent];
    const withTask = (prompt: string) => ({ swarm: createSwarm({ messages: [], agents: [otter, { ...fox, prompt }] }) });
    const { update } = show(withTask("Build the login page with a fo…"));
    update(withTask("Build the login page with a form."));
    expect(postTexts()[0]).toContain("Task. Build the login page with a form.");
    update(withTask("Read the routes"));
    expect(postTexts()[0]).toContain("Task. Build the login page with a form.");
  });

  it("knows an event of the engine again, whoever has read it", () => {
    const text = "Prices are whole cents everywhere.";
    const event = (id: string) => message(id, "otter", "all", text, { kind: "broadcast", seq: 15 });
    // The chat has asked the engine a moment earlier than the board.
    const { update } = show({ swarm: createSwarm({ messages: [{ ...event("board-15"), source: "board" }] }) });
    update({ swarm: createSwarm({ messages: [event("15"), message("sw-1", "otter", "@all", text, { kind: "broadcast", source: "turn" })] }) });
    expect(postTexts()).toHaveLength(1);
  });

  it("searches the posts and shows those of one agent", () => {
    show();
    fireEvent.click(screen.getByTestId("board-search-toggle"));
    fireEvent.change(screen.getByTestId("board-search"), { target: { value: "total" } });
    expect(postTexts()).toHaveLength(1);
    fireEvent.change(screen.getByTestId("board-search"), { target: { value: "nothing like this" } });
    expect(screen.getByTestId("post-feed-empty")).toHaveTextContent("No post fits");
    fireEvent.keyDown(screen.getByTestId("board-search"), { key: "Escape" });
    expect(postTexts()).toHaveLength(3);
    fireEvent.click(screen.getByTestId("board-filter"));
    fireEvent.click(screen.getByTestId("board-filter-owl"));
    expect(postTexts()).toHaveLength(2);
    fireEvent.click(screen.getByTestId("board-filter-clear"));
    expect(postTexts()).toHaveLength(3);
  });

  it("follows new posts until the user has scrolled up", () => {
    const swarm = createSwarm();
    const { update } = show({ swarm });
    const box = screen.getByTestId("post-feed-scroll");
    Object.defineProperties(box, {
      scrollHeight: { configurable: true, value: 2_000 },
      clientHeight: { configurable: true, value: 400 },
    });
    const withMore = (count: number) => ({
      ...swarm,
      messages: [
        ...swarm.messages,
        ...Array.from({ length: count }, (_, i) => message(`n${i}`, "fox", "owl", `New ${i}`, { timestampMs: T + 5_000 + i })),
      ],
    });
    update({ swarm: withMore(1) });
    expect(box.scrollTop).toBe(2_000);
    box.scrollTop = 300;
    fireEvent.scroll(box);
    update({ swarm: withMore(3) });
    expect(box.scrollTop).toBe(300);
    fireEvent.click(screen.getByTestId("post-feed-new"));
    expect(screen.queryByTestId("post-feed-new")).toBeNull();
    expect(box.scrollTop).toBe(2_000);
  });

  it("stays small with 500 posts, and a new one draws only itself", () => {
    const swarm = createSwarm();
    const messages = Array.from({ length: 500 }, (_, i) => message(`x${i}`, "fox", "owl", `Post ${i}`, { timestampMs: T + i }));
    const { update, container } = show({ swarm: { ...swarm, messages } });
    expect(screen.getAllByRole("article")).toHaveLength(100);
    fireEvent.click(screen.getByTestId("post-feed-older"));
    expect(screen.getAllByRole("article")).toHaveLength(200);
    const known = new Set(container.querySelectorAll("article"));
    const observer = new MutationObserver(() => {});
    observer.observe(container, { subtree: true, childList: true, characterData: true });
    update({ swarm: { ...swarm, messages: [...messages.slice(1), message("new", "owl", "fox", "The last one", { timestampMs: T + 900 })] } });
    const added = observer.takeRecords().flatMap((record) => [...record.addedNodes]).filter((node) => node.nodeName === "ARTICLE");
    expect(added).toHaveLength(1);
    expect(known.has(added[0] as HTMLElement)).toBe(false);
    observer.disconnect();
  });

  it("writes to all agents or, after an @, to one, and shows it as written by you", async () => {
    const [onBroadcastPlan, onSendDm] = [ok(), ok()];
    const { update } = show({ onBroadcastPlan, onSendDm });
    const input = () => screen.getByTestId("write-box-input");
    fireEvent.change(input(), { target: { value: "Use cents for money." } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(onBroadcastPlan).toHaveBeenCalledWith("Use cents for money."));
    await waitFor(() => expect(input()).toHaveValue(""));

    fireEvent.change(input(), { target: { value: "@ca" } });
    expect(screen.getByRole("listbox", { name: "Agents" })).toHaveTextContent("Cart");
    expect(input()).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.change(input(), { target: { value: "Add a test." } });
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(onSendDm).toHaveBeenCalledWith("owl", "Add a test."));

    const swarm = createSwarm();
    const own = message("own", "otter", "owl", "Add a test.", { timestampMs: Date.now() });
    update({ swarm: { ...swarm, messages: [...swarm.messages, own] } });
    expect(screen.getAllByRole("article").at(-1)).toHaveAccessibleName("4, You to Cart");
  });

  it("keeps the text when a message could not be sent", async () => {
    show({ onSendDm: vi.fn().mockRejectedValue(new Error("Engine is gone")), capabilities: { canBroadcast: false } });
    const input = screen.getByTestId("write-box-input");
    fireEvent.change(input, { target: { value: "Hello" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("write-box-error")).toHaveTextContent("choose an agent first");
    fireEvent.change(input, { target: { value: "Hello @log" } });
    fireEvent.keyDown(input, { key: "Tab" });
    fireEvent.click(screen.getByTestId("write-box-send"));
    await waitFor(() => expect(screen.getByTestId("write-box-error")).toHaveTextContent("Engine is gone"));
    expect(input).toHaveValue("Hello");
  });
});

describe("swarm view: agents", () => {
  it("has a row for each agent with what it does, and its details in the same place", () => {
    const swarm = createSwarm();
    const onInspectAgent = vi.fn();
    const onOpenReadFile = vi.fn();
    show({ swarm, onInspectAgent, onOpenReadFile, onOpenAgentChat: vi.fn(), onSendDm: ok() });
    openTab("agents");
    const rows = within(screen.getByTestId("agent-roster")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Main agentotterWaits for Login page");
    expect(rows[1]).toHaveTextContent("Login pagefoxReading README.md, 11 s1 of 2Sonnet 5.6");
    expect(rows[2]).toHaveTextContent("CartowlDone in 2 min");
    expect(within(rows[1]!).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");

    fireEvent.click(screen.getByTestId("select-agent-fox"));
    const details = screen.getByTestId("agent-inspector");
    expect(onInspectAgent).toHaveBeenLastCalledWith("fox");
    expect(details).toHaveTextContent("Build the form");
    expect(screen.queryByTestId("agent-roster")).toBeNull();
    fireEvent.click(within(details).getByText("src/routes.ts:10-40"));
    expect(onOpenReadFile).toHaveBeenCalledWith("src/routes.ts", 10, "src/routes.ts:10-40");
    fireEvent.keyDown(details, { key: "Escape" });
    expect(screen.getByTestId("agent-roster")).toBeInTheDocument();
    expect(onInspectAgent).toHaveBeenLastCalledWith(null);

    fireEvent.click(screen.getByTestId("select-agent-owl"));
    expect(within(screen.getByTestId("agent-inspector")).getByText("cart").tagName).toBe("STRONG");
    fireEvent.click(screen.getByTestId("inspector-show-posts"));
    expect(screen.getByTestId("swarm-tab-board")).toHaveAttribute("aria-selected", "true");
    expect(postTexts()).toHaveLength(2);
  });

  it("shows the whole task of an agent that has made no list of its own", () => {
    const told = "Build the cart. Prices are whole cents, for example `1999` for $19.99.";
    const cart = agent("owl", "Cart", {
      state: "completed",
      prompt: told,
      todoLane: [{ id: "1", text: told.slice(0, 60), status: "pending" }],
    });
    const { update } = show({ swarm: createSwarm({ agents: [createSwarm().agents[0]!, cart] }), focusedAgentId: "owl" });
    const task = screen.getByRole("region", { name: "Task" });
    expect(task).toHaveTextContent(/^TaskBuild the cart\. Prices are whole cents, for example 1999 for \$19\.99\.$/);
    expect(screen.queryByRole("region", { name: "Steps" })).toBeNull();
    update({
      swarm: createSwarm({
        agents: [createSwarm().agents[0]!, { ...cart, todoLane: [{ id: "1", text: "Add `cents`", status: "done" }, { id: "2", text: "Test it", status: "now" }] }],
      }),
    });
    expect(task).toHaveTextContent("for $19.99.");
    expect(screen.getByRole("region", { name: "Steps" })).toHaveTextContent("Done: Add centsIn work: Test it");
  });

  it("calls a model by its name in the list of models", () => {
    const swarm = createSwarm();
    const agents = swarm.agents.map((item) => ({ ...item, model: "gpt-6.3-astra" }));
    show({
      swarm: { ...swarm, agents },
      modelOptions: [
        { value: "rayu:gpt-6.3-astra", label: "GPT-6.3 Astra" },
        { value: "gpt-6.3-astra", label: "gpt-6.3-astra" },
      ],
    });
    openTab("agents");
    expect(screen.getAllByText("GPT-6.3 Astra")).toHaveLength(3);
  });

  it("does not offer to write to an agent that has left the team, or to wake it", () => {
    const [main, fox] = createSwarm().agents as [SharedSwarmAgent, SharedSwarmAgent];
    const gone = agent("owl", "Cart", { state: "failed", hasLeft: true, canResume: false });
    show({
      swarm: createSwarm({ agents: [main, fox, gone] }),
      permissions: [ask("1", "owl")],
      onSendDm: ok(),
      onBroadcastPlan: ok(),
      onResumeAgent: ok(),
    });
    expect(screen.queryByTestId("needs-you")).toBeNull();
    openTab("board");
    fireEvent.change(screen.getByTestId("write-box-input"), { target: { value: "@" } });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([expect.stringContaining("Main agent"), expect.stringContaining("Login page")]);
    openTab("agents");
    fireEvent.click(screen.getByTestId("select-agent-owl"));
    expect(screen.queryByTestId("write-box")).toBeNull();
    expect(screen.queryByTestId("inspector-menu")).toBeNull();
  });

  it("offers a new tab and a new window only when the host has them", () => {
    const [onOpenAgentInNewTab, onOpenAgentInNewWindow, onStopAgent] = [vi.fn(), vi.fn(), ok()];
    const { update } = show({ onOpenAgentChat: vi.fn(), onStopAgent });
    openTab("agents");
    const items = (id: string) => {
      fireEvent.click(screen.getByTestId(`agent-menu-${id}`));
      const found = menuWords();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      return found;
    };
    expect(items("fox")).toEqual(["Open chat", "Stop"]);
    expect(items("otter")).toEqual(["Open chat"]);
    update({ onOpenAgentInNewTab, onOpenAgentInNewWindow });
    expect(items("fox")).toEqual(["Open chat", "Open in new tab", "Open in new window", "Stop"]);
    fireEvent.click(screen.getByTestId("agent-menu-fox"));
    fireEvent.click(screen.getByTestId("agent-open-window-fox"));
    expect(onOpenAgentInNewWindow.mock.calls[0]![0]).toMatchObject({ id: "fox" });
  });

  it("opens the agent that was clicked elsewhere, also a second time", () => {
    const { update } = show({ focusedAgentId: "fox", focusSeq: 1 });
    expect(screen.getByTestId("agent-inspector")).toHaveAttribute("data-agent-id", "fox");
    fireEvent.click(screen.getByTestId("inspector-back"));
    expect(screen.queryByTestId("agent-inspector")).toBeNull();
    update({ focusedAgentId: "fox", focusSeq: 2 });
    expect(screen.getByTestId("agent-inspector")).toHaveAttribute("data-agent-id", "fox");
  });

  it("shows a plan and its owners with the main agent, and sends it to everyone", async () => {
    const onBroadcastPlan = ok();
    show({
      swarm: createSwarm({
        planScopes: [
          { id: "1", ownerRoute: "fox", description: "Build the form", statusTag: "running" },
          { id: "2", ownerRoute: "unassigned", description: "Write the docs", statusTag: "queued" },
        ],
      }),
      onBroadcastPlan,
      focusedAgentId: "otter",
    });
    expect(screen.getByRole("region", { name: "Plan" })).toHaveTextContent(
      "Build the form · Login pageIn workWrite the docs · nobody yetNext",
    );
    fireEvent.click(screen.getByTestId("swarm-broadcast-plan-btn"));
    await waitFor(() => expect(onBroadcastPlan).toHaveBeenCalledWith("Our plan:\n- Build the form (Login page)\n- Write the docs"));
  });
});

describe("swarm view: graph", () => {
  const sizes = { width: 1_200, height: 700 };
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => sizes.width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => sizes.height);
  });

  it("opens the details of an agent, and the posts between two", () => {
    show({ permissions: [ask("1", "fox")] });
    openTab("graph");
    expect(screen.getByTestId("graph-agent-fox")).toHaveAttribute("data-tone", "you");
    expect(screen.getByTestId("graph-agent-fox")).toHaveTextContent("Login pageWaits for you");
    fireEvent.click(screen.getByTestId("graph-line-fox|owl"));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Login page and Cart");
    expect(postTexts()).toHaveLength(1);
    fireEvent.click(screen.getByTestId("pair-back"));
    fireEvent.click(screen.getByTestId("graph-agent-owl"));
    expect(screen.getByTestId("inspector-agent-label")).toHaveTextContent("Cart");
  });

  it("shows who waits for whom, and a new post on its way for a moment", () => {
    vi.useFakeTimers();
    const swarm = createSwarm();
    swarm.agents.push(agent("bat", "Checkout", { state: "blocked", waitsFor: ["fox"] }));
    const { update } = show({ swarm });
    openTab("graph");
    expect(screen.getByRole("button", { name: /^Checkout waits for Login page/ })).toBeInTheDocument();
    const flights = () => document.querySelectorAll('[data-slot="graph-flight"]').length;
    expect(flights()).toBe(0);
    update({ swarm: { ...swarm, messages: [...swarm.messages, message("n", "fox", "otter", "Half done", { timestampMs: T + 9_000 })] } });
    expect(flights()).toBe(1);
    act(() => void vi.advanceTimersByTime(1_500));
    expect(flights()).toBe(0);
    vi.useRealTimers();
  });

  it("can be moved and made larger, and put back", () => {
    show();
    openTab("graph");
    const box = () => screen.getByTestId("graph-agent-fox");
    const before = box().style.transform;
    fireEvent.pointerDown(box(), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 180, clientY: 140 });
    fireEvent.pointerUp(window);
    fireEvent.click(box());
    // The click that ends a move opens nothing.
    expect(screen.queryByTestId("agent-inspector")).toBeNull();
    expect(box().style.transform).not.toBe(before);
    fireEvent.click(screen.getByTestId("graph-reset"));
    expect(box().style.transform).toBe(before);
    const zoom = () => Number(screen.getByTestId("swarm-graph").dataset.zoom);
    const fits = zoom();
    fireEvent.click(screen.getByTestId("graph-zoom-out"));
    expect(zoom()).toBeLessThan(fits);
    fireEvent.click(screen.getByTestId("graph-zoom-fit"));
    expect(zoom()).toBe(fits);
  });
});

describe("new swarm", () => {
  const goal = (text: string) => fireEvent.change(screen.getByTestId("swarm-launchpad-goal"), { target: { value: text } });

  it("checks the goal and starts the agents of a team in one swarm", async () => {
    const onSpawnWorker = vi.fn().mockResolvedValue({ ok: true as const, swarmId: "swm_9" });
    const onLaunchComplete = vi.fn();
    render(<SharedSwarmView swarm={null} onSpawnWorker={onSpawnWorker} onLaunchComplete={onLaunchComplete} />);
    expect(screen.getByRole("heading", { name: "What should the agents do?" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));
    expect(screen.getByRole("alert")).toHaveTextContent(/at least 4 characters/i);
    expect(onSpawnWorker).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("swarm-preset-fix-review"));
    goal("Fix the total of the cart");
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));
    await waitFor(() => expect(onLaunchComplete).toHaveBeenCalledWith("swm_9"));
    expect(onLaunchComplete).toHaveBeenCalledTimes(1);
    expect(onSpawnWorker.mock.calls.map(([input]) => input)).toMatchObject([
      { name: "fixer-1", role: "Worker", model: INHERIT_MODEL_VALUE, worktree: "new git worktree" },
      { name: "reviewer-1", role: "Reviewer", swarmId: "swm_9" },
    ]);
  });

  it("says which agent could not be started, and leads to those that work", async () => {
    const onSpawnWorker = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, swarmId: "swm_2" })
      .mockResolvedValueOnce({ ok: false as const, error: "No credits" });
    const onLaunchComplete = vi.fn();
    render(<SharedSwarmView swarm={null} onSpawnWorker={onSpawnWorker} onLaunchComplete={onLaunchComplete} />);
    goal("Build the cart");
    fireEvent.click(screen.getByTestId("launch-swarm-btn"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Started 1 of 2 agents. verifier-1 could not be started: No credits"),
    );
    expect(onLaunchComplete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("launch-view-running-swarm-btn"));
    expect(onLaunchComplete).toHaveBeenCalledWith("swm_2");
  });

  it("adds one agent to a swarm from the menu", async () => {
    const onSpawnWorker = ok();
    show({ onSpawnWorker });
    openMenu();
    fireEvent.click(screen.getByTestId("swarm-toggle-spawn-btn"));
    const form = screen.getByTestId("spawn-worker-bar");
    fireEvent.submit(form);
    expect(within(form).getByRole("alert")).toHaveTextContent("Say what the agent should do");
    fireEvent.change(screen.getByLabelText("Task of the agent"), { target: { value: "Write the docs" } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByTestId("spawn-worker-bar")).toBeNull());
    expect(onSpawnWorker.mock.calls[0]![0]).toMatchObject({ name: "worker-1", task: "Write the docs", worktree: "new git worktree" });
  });

  it("checks names and reads file entries, also those of Windows", () => {
    const check = (name: string) =>
      validateSpawnWorkerInput({ name, role: "Worker", model: "m", worktree: "w", task: "ok" }, ["auth-worker"]);
    expect(check("bad name!")).toMatchObject({
      ok: false,
      fieldErrors: { name: expect.stringMatching(/letters, numbers/), task: expect.stringMatching(/at least 4/) },
    });
    expect(check("Auth-Worker")).toMatchObject({ fieldErrors: { name: 'There is already an agent "Auth-Worker"' } });
    expect(getDefaultWorkerName(["Worker-1", "WORKER-2"])).toBe("worker-3");
    expect(parseReadFileEntry("src/retry/stream.rs:42-118")).toEqual({ path: "src/retry/stream.rs", line: 42 });
    expect(parseReadFileEntry("README.md")).toEqual({ path: "README.md", line: 1 });
    expect(parseReadFileEntry("C:\\repo\\src\\app.ts:42:10")).toEqual({ path: "C:\\repo\\src\\app.ts", line: 42 });
    expect(parseReadFileEntry("C:/repo/src/app.ts:L12")).toEqual({ path: "C:/repo/src/app.ts", line: 1 });
  });
});

describe("the agents in the chat", () => {
  const node = (id: string, taskLabel: string, more: Record<string, unknown> = {}) => ({
    id: `session_${id}_1798366835633_15f3`,
    sessionId: `session_${id}_1798366835633_15f3`,
    name: id,
    kind: "worker" as const,
    role: "agent",
    status: "running" as const,
    taskLabel,
    todoItems: [],
    todoCompleted: 0,
    todoTotal: 0,
    filesTouched: [],
    ...more,
  });
  const model = (agents: ReturnType<typeof node>[]) => ({
    swarmId: "swm_1",
    agents,
    messages: [],
    planItems: [],
    hasActiveWork: true,
    updatedAtMs: 1,
  });

  it("says how the team is doing in one line, and leads to the board or to an agent", () => {
    const onOpenSwarmTab = vi.fn();
    const failed = node("spawn", "Docs", { id: "spawn:1", sessionId: "spawn:1", name: "Docs", status: "failed" });
    render(
      <SwarmChatTriggerStrip
        sessionId="main"
        model={model([node("fox", "Login page"), node("owl", "Cart"), node("bat", "Search", { status: "completed" }), node("cow", "Menu", { status: "stopped" }), failed])}
        waitingAgents={["owl"]}
        onOpenSwarmTab={onOpenSwarmTab}
      />,
    );
    expect(screen.getByTestId("swarm-team-words")).toHaveTextContent("5 agents: 1 working, 1 needs you, 1 not started, 1 stopped, 1 done");
    // Whoever waits for the user comes first.
    expect(screen.getAllByRole("listitem").map((item) => within(item).getByRole("button").getAttribute("aria-label"))).toEqual([
      "Cart, needs you",
      "Login page, working",
      "Search, done",
      "Menu, stopped",
      "Docs, could not be started",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Open board" }));
    expect(onOpenSwarmTab).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: "main", focusAgentId: undefined }));
    fireEvent.click(screen.getByTestId("swarm-trigger-agent-fox"));
    expect(onOpenSwarmTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ focusAgentId: "session_fox_1798366835633_15f3", swarmId: "swm_1" }),
    );
  });

  it("names an agent that this chat has only written to, and never shows its id", () => {
    const id = "session_fox_1798366835633_15f3";
    const known = model([node("fox", "", { name: id, taskLabel: undefined })]);
    const derive = (sessionSnapshot: typeof known | null) =>
      deriveChatSwarmState({ turns: [{ swarmActivity: known }], sessionSnapshot, pushMessages: [] }).mergedLatestSwarmActivity;
    const chip = () => within(screen.getByRole("listitem")).getByRole("button").textContent;
    const { rerender } = render(<SwarmChatTriggerStrip model={derive(null)} />);
    expect(chip()).toMatch(/Fox$/);
    rerender(<SwarmChatTriggerStrip model={derive(model([node("fox", "Login page")]))} />);
    expect(chip()).toMatch(/Login page$/);
  });

  it("derives the state of the chat, and shows nothing without agents", () => {
    const main = { ...node("otter", ""), kind: "coordinator" as const };
    const worker = node("fox", "Login page", { sessionId: "spawn:tmp" });
    const derived = deriveChatSwarmState({
      turns: [{ isLive: true, swarmActivity: model([main as never, worker]) }],
      sessionSnapshot: null,
      pushMessages: [],
    });
    expect(derived).toMatchObject({ hasAnySwarmContext: true, hasActiveSwarmWork: true });
    expect(derived.liveDockSwarmModel!.agents).toHaveLength(2);

    const { container, rerender } = render(<SharedChatSwarmDock sessionId="main" model={model([main as never])} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<SharedChatSwarmDock sessionId="main" model={derived.liveDockSwarmModel} />);
    expect(screen.getByTestId("swarm-live-dock")).toHaveTextContent("1 agent, working");
  });
});
