import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatInfoView,
  SessionSummaryView,
  WebviewToHostMessage,
} from "@shared/vscodeProtocol";

import { App } from "@/App";
import { TooltipProvider } from "@/components/ui";
import { SidebarProjectsPane } from "@/features/shell";
import {
  __dispatchHostMessageForTest,
  createQueryClient,
  onHostMessage,
  reportSurfaceToHost,
  RpcError,
  useAppStore,
} from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

const FOLDER = "/workspace/shop";
const SHOP: SessionSummaryView = {
  sessionId: "shop",
  title: "Build the shop",
  workingDir: FOLDER,
  status: "idle",
  updatedAtMs: Date.now() - 60_000,
};
const CART: SessionSummaryView = {
  ...SHOP,
  sessionId: "cart",
  title: "Cart",
  parentSessionId: "shop",
};

/** The engine calls this agent "otter". */
const OTTER = "session_otter_1798366835633_15f3";

let posted: WebviewToHostMessage[] = [];
let stopHostSync: () => void;
const postedOf = (type: WebviewToHostMessage["type"]) =>
  posted.filter((message) => message.type === type);

/** The engine knows the two chats above. */
function answerCalls(isGone = false) {
  const original = rpcClient.callRpc;
  vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
    method: string,
    params?: Record<string, unknown>,
  ) => {
    if (method === "sessions.list") return { sessions: [SHOP, CART] };
    if (method === "workspace.ledger.get") return null;
    if (method === "sessions.respondPermission") return { ok: true };
    if (method === "sessions.history") {
      if (isGone) throw new RpcError("sessions.history", "SESSION_NOT_FOUND", "unknown session");
      return {
        sessionId: params?.sessionId,
        messages: [
          { id: "m1", role: "user", content: "Build the cart" },
          { id: "m2", role: "assistant", content: "The cart is ready." },
        ],
      };
    }
    return original(method as never, params as never);
  }) as typeof rpcClient.callRpc);
}

function renderWith(children: React.ReactNode) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>,
  );
}

/** What the host sends to the page of a new tab. */
function init(chat?: ChatInfoView) {
  act(() => {
    __dispatchHostMessageForTest({
      type: "rayucode.host.init",
      surface: "chatTab",
      mediaBaseUri: "",
      theme: "auto",
      accent: "green",
      density: "comfortable",
      reduceMotion: false,
      route: chat ? "workspace" : "home",
      ...(chat ? { sessionId: chat.sessionId, chat } : {}),
      capabilities: [],
      daemonStatus: { state: "connected", capabilities: [] },
      workspaces: [{ name: "shop", path: FOLDER, isPrimary: true }],
    } as never);
  });
}

beforeEach(() => {
  posted = [];
  stopHostSync = onHostMessage((message) =>
    useAppStore.getState().applyHostMessage(message),
  );
  vi.spyOn(rpcClient, "postToHost").mockImplementation((message) => {
    posted.push(message);
  });
  useAppStore.setState({
    surface: "chatTab",
    activeSessionId: null,
    activeChat: null,
    workspaceLedger: null,
    workspaces: [{ name: "shop", path: FOLDER, isPrimary: true }],
    authLoaded: true,
    authBypassed: true,
  });
});
afterEach(() => {
  cleanup();
  stopHostSync();
  vi.restoreAllMocks();
  useAppStore.setState({ surface: "editorPanel", activeChat: null });
});

describe("opening a chat in an editor tab", () => {
  const row = async (id: string) => {
    if (id === "cart") {
      fireEvent.click(
        (await screen.findAllByRole("button", { name: /^Show 1 subagent/ })).at(-1)!,
      );
    }
    return screen.findByTestId(`session-row-${id}`);
  };
  const opened = () => postedOf("rayucode.ui.openChatTab");

  beforeEach(() => {
    useAppStore.setState({ surface: "sidebar" });
    answerCalls();
    renderWith(<SidebarProjectsPane />);
  });

  it.each([
    ["Open in new tab", {}],
    ["Open in new window", { newWindow: true }],
  ])("is in the menu of a chat and of an agent: %s", async (label, more) => {
    for (const [id, title] of [
      ["shop", "Build the shop"],
      ["cart", "Cart"],
    ] as const) {
      const button = within(await row(id)).getByRole("button", {
        name: `More for chat ${title}`,
      });
      fireEvent.keyDown(button, { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: label }));
      await waitFor(() =>
        expect(opened().at(-1)).toEqual({
          type: "rayucode.ui.openChatTab",
          sessionId: id,
          title,
          ...more,
        }),
      );
    }
    expect(useAppStore.getState().activeSessionId).toBeNull();
  });

  it("works with Cmd, Ctrl and the middle button, and this page keeps its chat", async () => {
    const name = within(await row("shop")).getByText("Build the shop");
    const press = (button: number) =>
      fireEvent(name, new MouseEvent("auxclick", { bubbles: true, button }));
    fireEvent.click(name, { metaKey: true });
    fireEvent.click(name, { ctrlKey: true });
    press(1);
    await waitFor(() => expect(opened()).toHaveLength(3));
    expect(useAppStore.getState().activeSessionId).toBeNull();

    // The right button opens nothing, and a plain click opens the chat here.
    press(2);
    fireEvent.click(name);
    await waitFor(() =>
      expect(useAppStore.getState().activeSessionId).toBe("shop"),
    );
    expect(opened()).toHaveLength(3);
  });
});

describe("the tab of a chat", () => {
  it("shows the chat and its name, without the list of chats", async () => {
    answerCalls();
    renderWith(<App />);
    init({ sessionId: "shop", title: "Build the shop" });

    const bar = await screen.findByTestId("chat-tab-bar");
    expect(within(bar).getByText("Build the shop")).toBeTruthy();
    expect(within(bar).queryByText("Main chat")).toBeNull();
    expect(await screen.findByText("The cart is ready.")).toBeTruthy();
    for (const id of ["left-sidebar", "icon-rail", "compact-top-bar", "top-bar"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }

    act(() => {
      __dispatchHostMessageForTest({
        type: "rayucode.chat.changed",
        chat: { sessionId: "shop", title: "The new shop" },
      });
    });
    expect(within(bar).getByText("The new shop")).toBeTruthy();
  });

  it("leads from an agent to its main chat", async () => {
    answerCalls();
    renderWith(<App />);
    init({ sessionId: "cart", title: "Cart", mainChatId: "shop" });

    fireEvent.click(await screen.findByRole("button", { name: "Main chat" }));
    expect(postedOf("rayucode.ui.showChat")).toEqual([
      { type: "rayucode.ui.showChat", sessionId: "shop" },
    ]);
  });

  it("shows what the agent asks in the main chat, and answers it there", async () => {
    answerCalls();
    renderWith(<App />);
    init({ sessionId: OTTER, title: "Cart", mainChatId: "shop" });
    await screen.findByText("The cart is ready.");
    const ask = (request_id: string, description: string) =>
      act(() => {
        __dispatchHostMessageForTest({
          type: "rayucode.harness.frame",
          frame: {
            ev: "permission_request",
            session_id: "shop",
            request_id,
            tool_name: "bash",
            description,
          },
        });
      });

    ask("p1", "Worker crane: Run `git diff`");
    ask("p2", "Worker otter: Run `git log`");
    const asked = await screen.findByTestId("approval-command-preview");
    expect(asked.textContent).toContain("git log");

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await waitFor(() =>
      expect(rpcClient.callRpc).toHaveBeenCalledWith("sessions.respondPermission", {
        sessionId: "shop",
        requestId: "p2",
        decision: "allow_once",
      }),
    );
    expect(screen.queryByTestId("approval-command-preview")).toBeNull();
  });

  it("comes back from other pages", async () => {
    answerCalls();
    renderWith(<App />);
    init({ sessionId: "shop", title: "Build the shop" });
    await screen.findByText("The cart is ready.");

    act(() => useAppStore.getState().setActiveRoute("plugins"));
    fireEvent.click(await screen.findByRole("button", { name: "Back to chat" }));
    expect(await screen.findByText("The cart is ready.")).toBeTruthy();
  });

  it("says that its chat no longer exists", async () => {
    answerCalls(true);
    renderWith(<App />);
    init({ sessionId: "shop", title: "Build the shop" });

    expect((await screen.findByTestId("missing-chat")).textContent).toContain(
      "This chat no longer exists.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Close tab" }));
    expect(postedOf("rayucode.ui.closeTab")).toHaveLength(1);
  });

  it("is a new chat when it was opened without one", async () => {
    answerCalls();
    renderWith(<App />);
    init();
    const bar = await screen.findByTestId("chat-tab-bar");
    expect(within(bar).getByText("New chat")).toBeTruthy();
    expect(await screen.findByTestId("home-page")).toBeTruthy();
  });
});

describe("what a page tells the host", () => {
  it("is the chat that it shows, and when it gets the focus", () => {
    const stop = reportSurfaceToHost();
    const shown = () =>
      postedOf("rayucode.ui.chatShown").map((message) =>
        "sessionId" in message ? message.sessionId : undefined,
      );
    useAppStore.setState({ activeRoute: "workspace", activeSessionId: "old" });
    expect(shown()).toEqual([]);

    init({ sessionId: "shop", title: "Build the shop" });
    expect(shown()).toEqual(["shop"]);
    act(() => useAppStore.getState().setActiveRoute("plugins"));
    expect(shown()).toEqual(["shop"]);
    act(() => useAppStore.getState().setActiveRoute("home"));
    expect(shown()).toEqual(["shop", null]);

    window.dispatchEvent(new Event("focus"));
    expect(postedOf("rayucode.ui.focused")).toHaveLength(1);
    stop();
  });
});
