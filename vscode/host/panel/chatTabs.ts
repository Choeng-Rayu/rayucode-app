import type * as vscode from "vscode";
import type { ChatInfoView } from "../../shared/vscodeProtocol.js";
import type { SessionHubCore } from "../runtime/sessionHubCore.js";
import { revealColumn } from "./editorPanelPlacement.js";

export const CHAT_TAB_VIEW_TYPE = "rayucode.chatTab";

/** Part of VS Code since 1.85, but not of every editor that is built on it. */
const MOVE_TO_NEW_WINDOW = "workbench.action.moveEditorToNewWindow";
const OPEN_TABS_KEY = "rayucode.chatTabs.open";
const NEW_CHAT_TITLE = "New chat";
/** VS Code makes a tab as wide as its title. */
const MAX_TITLE_LENGTH = 40;
const EDITOR_OPENS_WITHIN_MS = 2_000;

/** What the icon of a tab says: the chat needs the user, or it is done. */
export type ChatTabMark = "waiting" | "finished";

export interface ChatTabRequest {
  /** Missing for a new chat. */
  sessionId?: string;
  title?: string;
  newWindow?: boolean;
}

export type ChatTabsHub = Pick<
  SessionHubCore,
  "getChatInfo" | "refreshChatInfo" | "needsAnswer" | "useSurface" | "on"
>;

export interface ChatTabsOptions {
  api: typeof vscode;
  hub: ChatTabsHub;
  workspaceState: vscode.Memento;
  mediaUri: vscode.Uri;
  icon: (mark?: ChatTabMark) => vscode.WebviewPanel["iconPath"];
  /** Loads the page of a tab. */
  connect: (
    panel: vscode.WebviewPanel,
    surfaceId: string,
    chatId: string | undefined,
  ) => vscode.Disposable;
}

interface ChatTab {
  surfaceId: string;
  panel: vscode.WebviewPanel;
  chatId?: string;
  page?: vscode.Disposable;
  /** What happened while the tab was hidden. */
  news?: ChatTabMark;
  mark?: ChatTabMark;
  wasActive: boolean;
  closed: boolean;
}

interface OpenTabRecord {
  sessionId: string;
  title: string;
}

export function chatTabTitle(title: string | undefined): string {
  const text = title?.replace(/\s+/g, " ").trim();
  if (!text) return NEW_CHAT_TITLE;
  return text.length > MAX_TITLE_LENGTH
    ? `${text.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
    : text;
}

/** What the end of a turn means for a tab that nobody looks at. */
function newsOf(frame: Record<string, unknown>): ChatTabMark | undefined {
  if (frame.ev === "turn_done") return "finished";
  if (frame.ev === "error") {
    return frame.reply_to === undefined ? "waiting" : undefined;
  }
  if (frame.ev !== "turn_stopped") return undefined;
  const reason = String(frame.reason ?? "").toLowerCase();
  if (reason === "completed") return "finished";
  // The user stopped it.
  if (/^(interrupted|user_cancel|cancelled)$/.test(reason)) return undefined;
  return "waiting";
}

/** Editor tabs that show one chat each. */
export class ChatTabs {
  private readonly tabs = new Map<string, ChatTab>();
  private count = 0;
  private disposing = false;
  /**
   * After a reload, VS Code brings a tab in the background back only when it is
   * shown. Until then this is all we know about it.
   */
  private unrestored: OpenTabRecord[];

  constructor(private readonly options: ChatTabsOptions) {
    this.unrestored = options.workspaceState.get<OpenTabRecord[]>(OPEN_TABS_KEY, []);
    options.hub.on("stateChanged", () => {
      for (const tab of this.tabs.values()) this.updateMark(tab);
    });
    options.hub.on("chatChanged", (chat: ChatInfoView) => {
      const tab = this.tabOf(chat.sessionId);
      if (tab) this.updateTitle(tab);
    });
    options.hub.on("harnessFrame", (frame: Record<string, unknown>) =>
      this.onFrame(frame),
    );
  }

  /** Shows the tab of a chat, or a new tab. Returns its surface. */
  async open(request: ChatTabRequest = {}): Promise<string> {
    const open = request.sessionId ? this.tabOf(request.sessionId) : undefined;
    const tab = open ?? this.create(request);
    if (open) this.show(open);
    // The page loads again in another window, so it waits for the move.
    if (request.newWindow) await this.moveToNewWindow(tab);
    this.load(tab);
    return tab.surfaceId;
  }

  /** Shows the tab of a chat if it has one, and returns its surface. */
  showChat(chatId: string): string | undefined {
    const tab = this.tabOf(chatId);
    if (tab) this.show(tab);
    return tab?.surfaceId;
  }

  /** Shows the tab of a surface if it is one of these tabs. */
  showSurface(surfaceId: string): boolean {
    const tab = this.tabs.get(surfaceId);
    if (tab) this.show(tab);
    return Boolean(tab);
  }

  close(surfaceId: string): void {
    this.tabs.get(surfaceId)?.panel.dispose();
  }

  has(surfaceId: string): boolean {
    return this.tabs.has(surfaceId);
  }

  /** What the tab knows about its chat, until the engine tells more. */
  chatOf(surfaceId: string): ChatInfoView | undefined {
    const tab = this.tabs.get(surfaceId);
    return tab?.chatId
      ? { sessionId: tab.chatId, title: tab.panel.title }
      : undefined;
  }

  columnOf(surfaceId: string): vscode.ViewColumn | undefined {
    return this.tabs.get(surfaceId)?.panel.viewColumn;
  }

  hasVisible(): boolean {
    return [...this.tabs.values()].some((tab) => tab.panel.visible);
  }

  /** VS Code brings a tab back after a reload. */
  restore(panel: vscode.WebviewPanel, state: unknown): void {
    const saved = (state as { sessionId?: unknown } | null | undefined)?.sessionId;
    const chatId = typeof saved === "string" && saved ? saved : undefined;
    if (chatId) this.forgetUnrestored(chatId);
    const open = chatId ? this.tabOf(chatId) : undefined;
    if (open) {
      panel.dispose();
      this.show(open);
      return;
    }
    this.load(this.adopt(panel, chatId));
  }

  /** The page of a tab tells which chat it shows now. */
  chatShown(surfaceId: string, chatId: string | null): void {
    const tab = this.tabs.get(surfaceId);
    if (!tab || tab.chatId === (chatId ?? undefined)) return;
    const other = chatId ? this.tabOf(chatId) : undefined;
    if (other) {
      // An older chat, picked in the tab of a new one.
      tab.panel.dispose();
      this.show(other);
      return;
    }
    tab.chatId = chatId ?? undefined;
    tab.news = undefined;
    this.updateTitle(tab);
    this.updateMark(tab);
    this.saveOpenTabs();
    if (chatId) this.askForTitle(chatId);
  }

  dispose(): void {
    this.disposing = true;
    for (const tab of [...this.tabs.values()]) tab.panel.dispose();
  }

  private tabOf(chatId: string): ChatTab | undefined {
    for (const tab of this.tabs.values()) {
      if (tab.chatId === chatId) return tab;
    }
    return undefined;
  }

  private show(tab: ChatTab): void {
    tab.panel.reveal(revealColumn(tab.panel.viewColumn, undefined), false);
  }

  private create(request: ChatTabRequest): ChatTab {
    const { api, hub, mediaUri } = this.options;
    const { sessionId } = request;
    const old = sessionId ? this.takeUnrestored(sessionId) : undefined;
    const title =
      (sessionId ? hub.getChatInfo(sessionId)?.title : undefined) ?? request.title;
    const panel = api.window.createWebviewPanel(
      CHAT_TAB_VIEW_TYPE,
      chatTabTitle(title),
      old?.group.viewColumn ?? api.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [mediaUri],
      },
    );
    if (old) void api.window.tabGroups.close(old, true);
    return this.adopt(panel, sessionId);
  }

  private adopt(panel: vscode.WebviewPanel, chatId?: string): ChatTab {
    this.count += 1;
    const tab: ChatTab = {
      surfaceId: `chat-tab-${this.count}`,
      panel,
      chatId,
      wasActive: false,
      closed: false,
    };
    this.tabs.set(tab.surfaceId, tab);
    panel.iconPath = this.options.icon();
    panel.onDidChangeViewState(() => this.onViewState(tab));
    panel.onDidDispose(() => {
      tab.closed = true;
      this.tabs.delete(tab.surfaceId);
      if (!this.disposing) this.saveOpenTabs();
    });
    this.saveOpenTabs();
    return tab;
  }

  private load(tab: ChatTab): void {
    if (tab.closed || tab.page) return;
    tab.page = this.options.connect(tab.panel, tab.surfaceId, tab.chatId);
    this.updateMark(tab);
    this.onViewState(tab);
    if (tab.chatId) this.askForTitle(tab.chatId);
  }

  private onViewState(tab: ChatTab): void {
    if (tab.closed) return;
    const { active, visible } = tab.panel;
    if (active && !tab.wasActive) this.options.hub.useSurface(tab.surfaceId);
    tab.wasActive = active;
    if (visible) tab.news = undefined;
    this.updateMark(tab);
  }

  private onFrame(frame: Record<string, unknown>): void {
    const chatId = typeof frame.session_id === "string" ? frame.session_id : "";
    const tab = chatId ? this.tabOf(chatId) : undefined;
    if (!tab) return;
    if (frame.ev === "message_accepted" || frame.ev === "turn_start") {
      tab.news = undefined;
      this.updateMark(tab);
      this.askForTitle(chatId);
      return;
    }
    const news = newsOf(frame);
    if (!news) return;
    if (!tab.panel.visible) tab.news = news;
    this.updateMark(tab);
    this.askForTitle(chatId);
  }

  private updateMark(tab: ChatTab): void {
    if (tab.closed) return;
    const mark =
      tab.chatId && this.options.hub.needsAnswer(tab.chatId)
        ? "waiting"
        : tab.news;
    if (mark === tab.mark) return;
    tab.mark = mark;
    tab.panel.iconPath = this.options.icon(mark);
  }

  private updateTitle(tab: ChatTab): void {
    const chat = tab.chatId
      ? this.options.hub.getChatInfo(tab.chatId)
      : undefined;
    // Without a name yet, a chat keeps the title that it has.
    if (tab.chatId && !chat) return;
    tab.panel.title = chatTabTitle(chat?.title);
    this.saveOpenTabs();
  }

  private askForTitle(chatId: string): void {
    void this.options.hub.refreshChatInfo(chatId).catch(() => {});
  }

  private async moveToNewWindow(tab: ChatTab): Promise<void> {
    const { api } = this.options;
    const known = await api.commands.getCommands(true);
    if (known.includes(MOVE_TO_NEW_WINDOW)) {
      // The command moves the active editor, so this one has to be it.
      await this.untilActive(tab);
      if (tab.closed) return;
      try {
        await api.commands.executeCommand(MOVE_TO_NEW_WINDOW);
        return;
      } catch {
        // Said below.
      }
    }
    void api.window.showInformationMessage(
      `${api.env.appName} cannot open a new window here. The chat is open in a tab.`,
    );
  }

  /** `createWebviewPanel` returns before the editor is open. Then it has no column yet. */
  private untilActive(tab: ChatTab): Promise<void> {
    const { panel } = tab;
    const isActive = () => panel.active && panel.viewColumn !== undefined;
    if (isActive()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        for (const listener of listeners) listener.dispose();
        resolve();
      };
      const timer = setTimeout(done, EDITOR_OPENS_WITHIN_MS);
      const listeners = [
        panel.onDidDispose(done),
        panel.onDidChangeViewState(() => {
          if (isActive()) done();
        }),
      ];
    });
  }

  private saveOpenTabs(): void {
    const open = [...this.tabs.values()].flatMap((tab) =>
      tab.chatId ? [{ sessionId: tab.chatId, title: tab.panel.title }] : [],
    );
    const waiting = this.unrestored.filter(
      (record) => this.editorTabsNamed(record.title).length > 0,
    );
    void this.options.workspaceState.update(OPEN_TABS_KEY, [...waiting, ...open]);
  }

  private forgetUnrestored(chatId: string): OpenTabRecord | undefined {
    const record = this.unrestored.find((each) => each.sessionId === chatId);
    this.unrestored = this.unrestored.filter((each) => each !== record);
    return record;
  }

  /** The tab of a chat that is there but was not shown since the reload. */
  private takeUnrestored(chatId: string): vscode.Tab | undefined {
    const record = this.forgetUnrestored(chatId);
    if (!record) return undefined;
    const isTaken =
      this.unrestored.some((each) => each.title === record.title) ||
      [...this.tabs.values()].some((tab) => tab.panel.title === record.title);
    // Two tabs with this title: when the other one is shown, it closes itself.
    if (isTaken) return undefined;
    return this.editorTabsNamed(record.title)[0];
  }

  private editorTabsNamed(title: string): vscode.Tab[] {
    const { api } = this.options;
    return api.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          tab.label === title &&
          tab.input instanceof api.TabInputWebview &&
          tab.input.viewType.endsWith(CHAT_TAB_VIEW_TYPE),
      );
  }
}
