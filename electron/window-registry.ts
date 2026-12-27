import type { SavedTabs } from "./shared/window-tabs.js"

/** The parts of a `BrowserWindow` that the registry needs. */
export interface RegistryWindow {
  readonly webContents: { send(channel: string, ...args: unknown[]): void }
  isDestroyed(): boolean
}

/** One open window, with everything that belongs to this window alone. */
export class AppWindow<W extends RegistryWindow = RegistryWindow> {
  /** Stays the same after the window is closed. Never used twice. */
  readonly id: number
  readonly win: W
  /** Kept here, because a closed window can no longer be asked. */
  readonly contents: W["webContents"]
  /** The project folder this window works in. */
  folder: string
  /** The user picked the folder. Otherwise it is only the one the app started with. */
  folderPicked = false
  tabs: SavedTabs | null = null
  /** The chat on screen. */
  shownSessionId: string | null = null
  /** The page has a tab to close. Otherwise "Close tab" closes the window. */
  canCloseTab = false
  keepAwake = false
  /** The page listens. Before that, engine events would be lost. */
  ready = false

  constructor(id: number, win: W, folder: string) {
    this.id = id
    this.win = win
    this.contents = win.webContents
    this.folder = folder
  }

  send(channel: string, ...args: unknown[]): void {
    if (!this.win.isDestroyed()) this.contents.send(channel, ...args)
  }

  /** Shows this chat, or has it in one of its tabs. */
  hasTab(sessionId: string): boolean {
    return (
      this.shownSessionId === sessionId ||
      Boolean(this.tabs?.tabs.some((chat) => chat?.sessionId === sessionId))
    )
  }
}

/** All windows of the app: who asks, who is told, and which one comes to the front. */
export class WindowRegistry<W extends RegistryWindow = RegistryWindow> {
  private readonly open: AppWindow<W>[] = []
  /** The same windows, the last used one first. */
  private byUse: AppWindow<W>[] = []
  private lastId = 0

  add(win: W, folder: string): AppWindow<W> {
    const added = new AppWindow(++this.lastId, win, folder)
    this.open.push(added)
    this.byUse.unshift(added)
    return added
  }

  remove(closed: AppWindow<W>): void {
    const at = this.open.indexOf(closed)
    if (at >= 0) this.open.splice(at, 1)
    this.byUse = this.byUse.filter((entry) => entry !== closed)
  }

  /** The user works in this window now. */
  use(used: AppWindow<W>): void {
    if (!this.open.includes(used)) return
    this.byUse = [used, ...this.byUse.filter((entry) => entry !== used)]
  }

  /** The oldest window first. */
  get all(): readonly AppWindow<W>[] {
    return this.open.filter((entry) => !entry.win.isDestroyed())
  }

  /** The oldest window. Its tabs and its place come back after a restart. */
  get first(): AppWindow<W> | undefined {
    return this.all[0]
  }

  /** The window the user worked in last. */
  get lastUsed(): AppWindow<W> | undefined {
    return this.byUse.find((entry) => !entry.win.isDestroyed())
  }

  /** The window a page belongs to. Undefined for every page that is not ours. */
  of(contents: unknown): AppWindow<W> | undefined {
    return this.all.find((entry) => entry.contents === contents)
  }

  /** The window that shows this chat, or else has it in a tab. */
  withChat(sessionId: string): AppWindow<W> | undefined {
    const byUse = this.byUse.filter((entry) => !entry.win.isDestroyed())
    return (
      byUse.find((entry) => entry.shownSessionId === sessionId) ??
      byUse.find((entry) => entry.hasTab(sessionId))
    )
  }

  /** Every chat that is on screen or in a tab somewhere. */
  get openSessionIds(): Set<string> {
    return new Set(
      this.all.flatMap(({ shownSessionId, tabs }) => [
        ...(shownSessionId ? [shownSessionId] : []),
        ...(tabs?.tabs ?? []).flatMap((chat) => chat?.sessionId ?? []),
      ])
    )
  }

  sendToAll(channel: string, ...args: unknown[]): void {
    for (const entry of this.all) entry.send(channel, ...args)
  }

  sendToOthers(than: AppWindow<W>, channel: string, ...args: unknown[]): void {
    for (const entry of this.all) if (entry !== than) entry.send(channel, ...args)
  }
}
