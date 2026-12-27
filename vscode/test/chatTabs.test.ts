import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { test } from "node:test";
import type * as vscode from "vscode";
import {
  CHAT_TAB_VIEW_TYPE,
  ChatTabs,
  chatTabTitle,
  type ChatTabMark,
  type ChatTabsHub,
} from "../host/panel/chatTabs.js";

const MOVE = "workbench.action.moveEditorToNewWindow";
const settle = () => new Promise((resolve) => setImmediate(resolve));

class TabInputWebview {
  constructor(readonly viewType: string) {}
}

/** A tab as VS Code draws it. */
class FakePanel {
  title: string;
  iconPath: unknown;
  visible = false;
  active = false;
  viewColumn: number | undefined;
  closed = false;
  private readonly events = new EventEmitter();

  constructor(
    title: string,
    private readonly editor: FakeEditor,
  ) {
    this.title = title;
  }

  onDidChangeViewState = (listener: () => void) => this.on("view", listener);
  onDidDispose = (listener: () => void) => this.on("closed", listener);

  reveal(): void {
    this.editor.show(this);
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.editor.panels = this.editor.panels.filter((panel) => panel !== this);
    this.events.emit("closed");
  }

  setShown(shown: boolean): void {
    if (this.visible === shown && this.viewColumn !== undefined) return;
    this.visible = this.active = shown;
    this.viewColumn = 1;
    this.events.emit("view");
  }

  private on(name: string, listener: () => void): vscode.Disposable {
    this.events.on(name, listener);
    return { dispose: () => this.events.off(name, listener) };
  }
}

/** The part of the VS Code API that chat tabs use, with one group of editors. */
class FakeEditor {
  panels: FakePanel[] = [];
  readonly ran: string[] = [];
  readonly said: string[] = [];
  /** Tabs from before a reload that were not shown yet: they have no panel. */
  waiting: string[] = [];
  canMove = true;

  readonly api = {
    env: { appName: "Visual Studio Code" },
    ViewColumn: { Active: -1, Beside: -2 },
    TabInputWebview,
    window: {
      createWebviewPanel: (_type: string, title: string) => this.create(title),
      showInformationMessage: async (text: string) => void this.said.push(text),
      tabGroups: {
        all: [this.group()],
        close: async (tab: { label: string }) => {
          this.waiting = this.waiting.filter((title) => title !== tab.label);
        },
      },
    },
    commands: {
      getCommands: async () => (this.canMove ? [MOVE] : []),
      executeCommand: async (id: string) =>
        void this.ran.push(`${id} ${this.panels.find((panel) => panel.active)?.title}`),
    },
  } as unknown as typeof vscode;

  create(title: string): FakePanel {
    const panel = new FakePanel(title, this);
    this.panels.push(panel);
    // VS Code opens the editor a moment later.
    setImmediate(() => this.show(panel));
    return panel;
  }

  show(shown: FakePanel): void {
    for (const panel of this.panels) panel.setShown(panel === shown);
  }

  private group() {
    const group = { viewColumn: 1 };
    const tabs = () =>
      [...this.panels.map((panel) => panel.title), ...this.waiting].map((label) => ({
        label,
        group,
        input: new TabInputWebview(`mainThreadWebview-${CHAT_TAB_VIEW_TYPE}`),
      }));
    return Object.defineProperty(group, "tabs", { get: tabs });
  }
}

class FakeHub extends EventEmitter {
  readonly titles = new Map<string, string>();
  readonly asking = new Set<string>();
  readonly used: string[] = [];

  getChatInfo = (sessionId: string) => {
    const title = this.titles.get(sessionId);
    return title === undefined ? undefined : { sessionId, title };
  };
  needsAnswer = (chatId: string) => this.asking.has(chatId);
  refreshChatInfo = async () => {};
  useSurface = (surfaceId: string) => void this.used.push(surfaceId);

  rename(chatId: string, title: string): void {
    this.titles.set(chatId, title);
    this.emit("chatChanged", { sessionId: chatId, title });
  }

  frame(session_id: string, ev: string, more = {}): void {
    this.emit("harnessFrame", { session_id, ev, ...more });
  }
}

function start(state = new Map<string, unknown>()) {
  const editor = new FakeEditor();
  const hub = new FakeHub();
  const loaded: string[] = [];
  const tabs = new ChatTabs({
    api: editor.api,
    hub: hub as unknown as ChatTabsHub,
    workspaceState: {
      get: (key: string, fallback: unknown) => state.get(key) ?? fallback,
      update: async (key: string, value: unknown) => void state.set(key, value),
    } as unknown as vscode.Memento,
    mediaUri: {} as vscode.Uri,
    icon: (mark?: ChatTabMark) =>
      (mark ?? "plain") as unknown as vscode.WebviewPanel["iconPath"],
    connect: (_panel, surfaceId, chatId) => {
      loaded.push(`${surfaceId} ${chatId ?? "new"}`);
      return { dispose: () => {} };
    },
  });
  return { editor, hub, tabs, loaded, state };
}

const titles = (editor: FakeEditor) => editor.panels.map((panel) => panel.title);

test("a chat has one tab: opening it again shows that tab", async () => {
  const { editor, tabs, loaded } = start();
  await tabs.open({ sessionId: "a", title: "Fix the price" });
  await tabs.open({ sessionId: "b", title: "Write the page" });
  await settle();
  assert.equal(editor.panels[1]?.active, true);

  await tabs.open({ sessionId: "a" });
  assert.deepEqual(titles(editor), ["Fix the price", "Write the page"]);
  assert.equal(editor.panels[0]?.active, true);
  assert.deepEqual(loaded, ["chat-tab-1 a", "chat-tab-2 b"]);
  assert.equal(tabs.showChat("b"), "chat-tab-2");
  assert.equal(tabs.showChat("c"), undefined);
});

test("the title of a tab follows the chat and stays short", async () => {
  const { editor, hub, tabs } = start();
  await tabs.open();
  assert.deepEqual(titles(editor), ["New chat"]);

  tabs.chatShown("chat-tab-1", "a");
  assert.deepEqual(titles(editor), ["New chat"]);
  hub.rename("a", "Fix the price of the green tea in the shop today");
  assert.deepEqual(titles(editor), ["Fix the price of the green tea in the s…"]);
  assert.equal(titles(editor)[0]?.length, 40);

  tabs.chatShown("chat-tab-1", null);
  assert.deepEqual(titles(editor), ["New chat"]);
  assert.equal(chatTabTitle("  two\n lines "), "two lines");
});

test("the icon tells that a chat needs the user, or that it is done in the background", async () => {
  const { editor, hub, tabs } = start();
  await tabs.open({ sessionId: "a" });
  await tabs.open({ sessionId: "b" });
  await settle();
  const [back, front] = editor.panels as [FakePanel, FakePanel];

  hub.asking.add("a").add("b");
  hub.emit("stateChanged");
  assert.deepEqual([back.iconPath, front.iconPath], ["waiting", "waiting"]);
  hub.asking.clear();
  hub.emit("stateChanged");
  assert.deepEqual([back.iconPath, front.iconPath], ["plain", "plain"]);

  hub.frame("a", "turn_done");
  hub.frame("b", "turn_done");
  assert.deepEqual([back.iconPath, front.iconPath], ["finished", "plain"]);
  editor.show(back);
  assert.equal(back.iconPath, "plain");

  hub.frame("b", "turn_stopped", { reason: "interrupted" });
  assert.equal(front.iconPath, "plain", "the user stopped it");
  hub.frame("b", "error", { message: "No credits" });
  assert.equal(front.iconPath, "waiting");
  hub.frame("b", "message_accepted");
  assert.equal(front.iconPath, "plain");
});

test("a new window is the tab, moved before its page loads", async () => {
  const { editor, tabs, loaded } = start();
  const opening = tabs.open({ sessionId: "a", title: "Fix the price", newWindow: true });
  assert.deepEqual(loaded, []);
  await opening;
  assert.deepEqual(editor.ran, [`${MOVE} Fix the price`]);
  assert.deepEqual(loaded, ["chat-tab-1 a"]);
  assert.deepEqual(editor.said, []);
});

test("an editor without the command gets a tab, and says so", async () => {
  const { editor, tabs, loaded } = start();
  editor.canMove = false;
  await tabs.open({ newWindow: true });
  assert.deepEqual(editor.ran, []);
  assert.deepEqual(loaded, ["chat-tab-1 new"]);
  assert.deepEqual(editor.said, [
    "Visual Studio Code cannot open a new window here. The chat is open in a tab.",
  ]);
});

test("a chat that already has a tab is not shown in a second one", async () => {
  const { editor, tabs } = start();
  await tabs.open({ sessionId: "a", title: "Fix the price" });
  await tabs.open();
  await settle();

  // The user picks the old chat in the tab of the new one.
  tabs.chatShown("chat-tab-2", "a");
  assert.deepEqual(titles(editor), ["Fix the price"]);
  assert.equal(editor.panels[0]?.active, true);
});

test("after a reload the tabs come back with their chats", async () => {
  const before = start();
  await before.tabs.open({ sessionId: "a", title: "Fix the price" });
  await before.tabs.open({ sessionId: "b", title: "Write the page" });
  before.tabs.dispose();

  const { editor, tabs, loaded } = start(before.state);
  editor.waiting = ["Fix the price"];
  tabs.restore(
    editor.create("Write the page") as unknown as vscode.WebviewPanel,
    { sessionId: "b" },
  );
  await settle();
  assert.deepEqual(loaded, ["chat-tab-1 b"]);

  // The other tab was not shown yet, so VS Code has not brought it back.
  await tabs.open({ sessionId: "a" });
  assert.deepEqual(editor.waiting, []);
  assert.deepEqual(loaded, ["chat-tab-1 b", "chat-tab-2 a"]);

  // The same chat twice, for example after "Copy into New Window".
  tabs.restore(
    editor.create("Fix the price") as unknown as vscode.WebviewPanel,
    { sessionId: "a" },
  );
  assert.equal(editor.panels.length, 2);
  // A new chat has nothing saved.
  tabs.restore(editor.create("New chat") as unknown as vscode.WebviewPanel, undefined);
  assert.equal(loaded.at(-1), "chat-tab-3 new");
});

test("the tab that comes to the front is the one in use, and a closed tab is forgotten", async () => {
  const { editor, hub, tabs, state } = start();
  await tabs.open({ sessionId: "a", title: "Fix the price" });
  await settle();
  await tabs.open({ sessionId: "b", title: "Write the page" });
  await settle();
  editor.show(editor.panels[0]!);
  assert.deepEqual(hub.used, ["chat-tab-1", "chat-tab-2", "chat-tab-1"]);
  assert.equal(tabs.hasVisible(), true);

  tabs.close("chat-tab-1");
  assert.equal(tabs.has("chat-tab-1"), false);
  assert.deepEqual(state.get("rayucode.chatTabs.open"), [
    { sessionId: "b", title: "Write the page" },
  ]);
});

test("the commands are in the palette, and the first is in the menu of the side bar", () => {
  const { contributes } = JSON.parse(
    fs.readFileSync("extension.manifest.json", "utf8"),
  ) as {
    contributes: {
      commands: Array<{ command: string; title: string }>;
      menus: Record<string, Array<{ command: string; when?: string }>>;
    };
  };
  const titles = Object.fromEntries(
    contributes.commands.map(({ command, title }) => [command, title]),
  );
  assert.equal(titles["rayucode.newChatInNewTab"], "New Chat in New Tab");
  assert.equal(titles["rayucode.newChatInNewWindow"], "New Chat in New Window");
  assert.equal(
    contributes.menus["view/title"]?.find(
      ({ command }) => command === "rayucode.newChatInNewTab",
    )?.when,
    "view == rayucode.chat",
  );
  const hidden = contributes.menus.commandPalette ?? [];
  assert.ok(!hidden.some(({ command }) => command.startsWith("rayucode.newChatIn")));
});
