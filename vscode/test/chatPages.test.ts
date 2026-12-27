import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { RayucodeClient, SessionInfo } from "@rayu-dev/rayucode-sdk";
import { WorkspaceRegistry } from "@rayu-dev/rayucode-session-core/host";
import type {
  HostToWebviewMessage,
  SurfaceKind,
} from "../shared/vscodeProtocol.js";
import {
  SessionHubCore,
  type SessionHubBridgeLike,
} from "../host/runtime/sessionHubCore.js";

type Frame = Record<string, unknown>;

/** Longer than frames wait for each other on their way to the pages. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** One connection to the engine, as far as chats on several pages need it. */
class FakeClient extends EventEmitter {
  closed = false;
  readonly attached: string[] = [];
  history: Frame[] = [];

  constructor(private readonly chats: Map<string, SessionInfo>) {
    super();
  }

  supports = () => true;
  attachSession = async (id: string) => {
    this.attached.push(id);
    return this.chats.get(id);
  };
  listSessions = async () => [...this.chats.values()];
  getHistoryWithImages = async () => ({ messages: this.history, images: [] });
  getRuntimeInfo = async (sessionId: string) => ({
    sessionId,
    healthy: true,
    capabilities: [],
    providers: ["rayu"],
    routes: [],
  });
  getFileChanges = async () => ({ files: [] });
  runtimeCommand = async (sessionId: string, command: string) => ({
    session_id: sessionId,
    command,
    data: { tasks: [] },
    message: "ok",
  });
  setPermissionMode = async () => {};
  setModel = async () => {};
  respondToPermission = async () => {};
  setReasoningEffort = async () => {};
  /** Like the real one, it is done when the engine has the message. */
  sendMessage = async (session_id: string) => {
    await settle();
    this.emit("event", { ev: "message_accepted", session_id });
  };
  sendMessageWithReminder = this.sendMessage;

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
}

class FakeBridge extends EventEmitter {
  readonly clients: FakeClient[] = [];

  constructor(private readonly chats: Map<string, SessionInfo>) {
    super();
  }

  getStatus = () => ({ state: "connected", version: "test", capabilities: [] });
  getActiveClient = () => null;
  ensureConnected = async () => this.dialClient();
  dialClient = async () => {
    const client = new FakeClient(this.chats);
    this.clients.push(client);
    return client as unknown as RayucodeClient;
  };
}

const MAIN = "session_wolf_1798370000000_aa";
const AGENT = "session_otter_1798370001000_bb";
const OTHER = "session_crane_1798370002000_cc";

const chat = (session_id: string, title: string, more: Partial<SessionInfo> = {}) =>
  ({ session_id, title, status: "idle", ...more }) as SessionInfo;

async function start(t: TestContext, infos?: SessionInfo[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vscode-chat-pages-"));
  const registry = new WorkspaceRegistry({
    filePath: path.join(dir, "workspaces.json"),
    enableWatch: false,
  });
  const chats = new Map(
    (
      infos ?? [
        chat(MAIN, "Build the shop"),
        chat(AGENT, "Cart", { parent_session_id: MAIN, swarm_status: "running" }),
        chat(OTHER, "Fix the price"),
      ]
    ).map((info) => [info.session_id, info]),
  );
  const state = new Map<string, unknown>();
  const bridge = new FakeBridge(chats);
  const hub = new SessionHubCore(
    {
      workspaceState: {
        get: <T>(key: string, fallback?: T) =>
          (state.has(key) ? state.get(key) : fallback) as T,
        update: (key: string, value: unknown) => void state.set(key, value),
      },
      getWorkspaceFolders: () => [],
      getDefaultPermissionModeRaw: () => "default",
    },
    bridge as unknown as SessionHubBridgeLike,
    { workspaceRegistry: registry },
  );
  t.after(() => {
    hub.dispose();
    registry.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Opens a page that shows a chat. Returns what it receives. */
  const open = async (id: string, chatId: string | null, kind: SurfaceKind = "chatTab") => {
    const got: HostToWebviewMessage[] = [];
    hub.registerSurface(id, kind, (message) => got.push(message));
    hub.setSurfaceChat(id, chatId);
    if (chatId) await hub.attachSession(chatId, { keepActive: true });
    await settle();
    got.length = 0;
    return got;
  };
  /** The engine sends something through the connection of a chat. */
  const engine = async (chatId: string, frame: Frame) => {
    const client = await hub.ensureAttachedClient(chatId);
    client.emit("event", { session_id: chatId, ...frame });
    await settle();
  };
  const send = async (surfaceId: string, session_id: string, content: string) => {
    await hub.handleHarnessRequest(
      { req: "send_message", id: 1, session_id, content },
      () => {},
      surfaceId,
    );
    await settle();
  };
  return { hub, chats, bridge, open, engine, send };
}

const frames = (got: HostToWebviewMessage[], ev: string) =>
  got.flatMap((message) =>
    message.type === "rayucode.harness.frame" && message.frame.ev === ev
      ? [message.frame as Frame]
      : [],
  );
test("the active chat is the one on the page that was used last", async (t) => {
  const { hub, open } = await start(t);
  await open("side", MAIN, "sidebar");
  await open("tab", OTHER);

  hub.useSurface("side");
  assert.equal(hub.getActiveSessionId(), MAIN);
  hub.useSurface("tab");
  assert.equal(hub.getActiveSessionId(), OTHER);
  assert.equal(hub.getLastUsedSurfaceId(), "tab");

  // Another page may change its chat. The user is still in the tab.
  hub.setSurfaceChat("side", AGENT);
  assert.equal(hub.getActiveSessionId(), OTHER);
  hub.setSurfaceChat("tab", null);
  assert.equal(hub.getActiveSessionId(), undefined);
});

test("the side bar keeps its chat when VS Code makes its page anew", async (t) => {
  const { hub, open } = await start(t);
  const side = hub.registerSurface("side", "sidebar", () => {});
  assert.equal(hub.getSurfaceChat("side"), undefined);
  hub.setSurfaceChat("side", MAIN);
  await open("tab", OTHER);
  hub.useSurface("tab");
  side.dispose();

  hub.registerSurface("side", "sidebar", () => {});
  assert.equal(hub.getSurfaceChat("side"), MAIN);
  hub.registerSurface("panel", "editorPanel", () => {});
  assert.equal(hub.getSurfaceChat("panel"), undefined);
});

test("a call belongs to the chat of the page that makes it", async (t) => {
  const { hub, open } = await start(t);
  await open("side", MAIN, "sidebar");
  await open("tab", OTHER);
  await open("new", null);
  hub.useSurface("side");

  assert.equal(hub.getCaller("tab")?.chatId, OTHER);
  assert.equal(hub.getCaller("side")?.chatId, MAIN);
  assert.deepEqual(hub.getCaller("new"), { chatId: undefined, newChat: {} });
  assert.equal(hub.getCaller("unknown"), undefined);
});

test("the pages that did not send a prompt show it once the engine has it", async (t) => {
  const { open, send } = await start(t);
  const side = await open("side", OTHER, "sidebar");
  const tab = await open("tab", OTHER);

  await send("tab", OTHER, "Fix it");

  assert.deepEqual(
    frames(side, "peer_user_message").map((frame) => frame.content),
    ["Fix it"],
  );
  assert.deepEqual(frames(tab, "peer_user_message"), []);
});

test("a page that opens in the middle of a turn gets the turn once, not twice", async (t) => {
  const { hub, open, engine, send } = await start(t);
  await open("side", OTHER, "sidebar");
  await send("side", OTHER, "Fix it");
  await engine(OTHER, { ev: "text_delta", text: "I look " });
  await engine(OTHER, { ev: "text_delta", text: "at the price." });
  const client = (await hub.ensureAttachedClient(OTHER)) as unknown as FakeClient;
  client.history = [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi" },
    { role: "user", content: "Fix it" },
    { role: "assistant", content: "I look at the price." },
  ];

  const { messages } = await hub.getHistory(OTHER);
  assert.deepEqual(
    messages.map((message) => message.content),
    ["Hello", "Hi", "Fix it"],
  );
  const turn = hub.getRunningTurn(OTHER);
  assert.equal(turn?.prompt, "Fix it");
  assert.deepEqual(
    turn?.frames.map((frame) => frame.text),
    ["I look at the price."],
  );

  await engine(OTHER, { ev: "turn_done" });
  assert.equal(hub.getRunningTurn(OTHER), undefined);
  assert.equal((await hub.getHistory(OTHER)).messages.length, 4);
});

test("a chat and its agent both wait while the agent asks, in whichever chat", async (t) => {
  const { hub, open, engine } = await start(t);
  await open("side", MAIN, "sidebar");
  await open("tab", AGENT);
  const chats = [MAIN, AGENT, OTHER];
  const waiting = () => chats.filter((id) => hub.needsAnswer(id));
  const ask = async (chatId: string, request_id: string, description: string) => {
    await engine(chatId, {
      ev: "permission_request",
      request_id,
      tool_name: "bash",
      description,
    });
    const { sessions } = await hub.listSessions();
    const status = new Map(sessions.map((session) => [session.sessionId, session.status]));
    assert.deepEqual(
      chats.filter((id) => status.get(id) === "waiting"),
      waiting(),
    );
  };
  const answer = (sessionId: string, requestId: string) =>
    hub.respondPermission({ sessionId, requestId, decision: "allow_once" });

  await ask(MAIN, "p1", "Worker otter: Run `ls`");
  assert.deepEqual(waiting(), [MAIN, AGENT]);
  await answer(MAIN, "p1");
  assert.deepEqual(waiting(), []);

  await ask(AGENT, "p2", "Worker otter: Run `ls`");
  assert.deepEqual(waiting(), [MAIN, AGENT]);
  await answer(AGENT, "p2");

  // The main agent itself, or an agent that the user talks to: no matter of the other.
  await ask(MAIN, "p3", "Run `ls`");
  assert.deepEqual(waiting(), [MAIN]);
  await answer(MAIN, "p3");
  await ask(AGENT, "p4", "Run `ls`");
  assert.deepEqual(waiting(), [AGENT]);
});

test("an answered question disappears on all pages", async (t) => {
  const { hub, open, engine } = await start(t);
  const side = await open("side", OTHER, "sidebar");
  const tab = await open("tab", OTHER);
  await engine(OTHER, { ev: "question_request", request_id: "q1", questions: [] });
  assert.ok(hub.needsAnswer(OTHER));

  hub.questionAnswered(OTHER, "q1");
  await settle();
  assert.ok(!hub.needsAnswer(OTHER));
  for (const got of [side, tab]) {
    assert.deepEqual(
      frames(got, "question_closed").map((frame) => frame.request_id),
      ["q1"],
    );
  }
});

test("a page hears the new name of its chat, and an agent knows its main chat", async (t) => {
  const { hub, open, engine } = await start(t);
  const side = await open("side", MAIN, "sidebar");
  const tab = await open("tab", OTHER);
  await open("agent", AGENT);
  await hub.listSessions();
  const heard: string[] = [];
  hub.on("chatChanged", (info: { title: string }) => heard.push(info.title));

  await engine(OTHER, { ev: "session_renamed", title: "The price list" });
  assert.deepEqual(heard, ["The price list"]);
  assert.deepEqual(
    tab.filter((message) => message.type === "rayucode.chat.changed"),
    [
      {
        type: "rayucode.chat.changed",
        chat: { sessionId: OTHER, title: "The price list" },
      },
    ],
  );
  assert.deepEqual(
    side.filter((message) => message.type === "rayucode.chat.changed"),
    [],
  );
  assert.equal(hub.getChatInfo(AGENT)?.mainChatId, MAIN);
});

test("all chats on pages connect again after the engine has restarted", async (t) => {
  const { hub, bridge, open } = await start(t);
  await open("side", MAIN, "sidebar");
  await open("tab", OTHER);
  hub.useSurface("tab");
  const old = bridge.clients.length;

  bridge.emit("disconnected");
  bridge.emit("connected");
  await settle();
  assert.deepEqual(
    bridge.clients.slice(old).flatMap((client) => client.attached).sort(),
    [MAIN, OTHER].sort(),
  );
  assert.equal(hub.getActiveSessionId(), OTHER);
});

test("the chats on the pages stay connected, however many others are opened", async (t) => {
  const ids = Array.from({ length: 12 }, (_, n) => `session_fox_17983700000${n}_d${n}`);
  const { hub, open } = await start(t, ids.map((id) => chat(id, id)));
  await open("side", ids[0]!, "sidebar");
  await open("tab", ids[1]!);
  const shown = await Promise.all(
    ids.slice(0, 2).map((id) => hub.ensureAttachedClient(id)),
  );
  for (const id of ids.slice(2)) await hub.attachSession(id, { keepActive: true });
  await settle();
  assert.deepEqual(
    shown.map((client) => (client as unknown as FakeClient).closed),
    [false, false],
  );
});
