import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"

import { useAppStore } from "../app-store"
import { firstTab } from "../chat-tabs"
import {
  closeTab,
  closeTabsOf,
  describeChat,
  goToChat,
  openInNewTab,
  openNewTab,
  reopenTabs,
  selectTab,
  setChatList,
  setUnseen,
  showStartedChat,
  startChatTabs,
  stepTab,
  useChatTabs,
  useNewChatText,
} from "../chat-tabs-store"
import { ipcClient, type SessionSummary } from "../ipc-client"

const SHOP = "/work/shop"
const BLOG = "/work/blog"
const chat = (id: string, title: string, workingDir = SHOP, parentSessionId?: string) =>
  ({ id, title, workingDir, parentSessionId }) as SessionSummary
const CHATS = [
  chat("shop", "Build the shop"),
  chat("cart", "Build the cart", SHOP, "shop"),
  chat("tests", "Write the tests", SHOP, "shop"),
  chat("helper", "Read the docs", SHOP, "cart"),
  chat("font", "Fix the font"),
  chat("post", "Write a post", BLOG),
]

const app = () => useAppStore.getState()
/** What a click in the left list does. */
const click = (id: string) => app().setActiveSession(id, CHATS.find((c) => c.id === id)?.title)
const open = (id: string, show?: boolean) => openInNewTab({ sessionId: id, title: id }, { show })
/** The chats of the tabs, with a star at the one on screen. */
const strip = () => {
  const { tabs, activeId } = useChatTabs.getState()
  return tabs.map((t) => `${t.chat?.sessionId ?? "new"}${t.id === activeId ? "*" : ""}`).join(" ")
}
const tabId = (at: number) => useChatTabs.getState().tabs[at]!.id

describe("the tabs of a window", () => {
  let setPath: MockInstance
  let follow: MockInstance

  beforeEach(() => {
    vi.restoreAllMocks()
    setPath = vi.spyOn(ipcClient.workspace, "setPath").mockResolvedValue({} as never)
    follow = vi.spyOn(ipcClient.sessions, "follow").mockResolvedValue()
    useAppStore.setState({
      activeRoute: "home",
      activeSessionId: null,
      activeSessionTitle: null,
      activeDraft: null,
      activeWorkspacePath: SHOP,
    })
    useChatTabs.setState({ ...firstTab(), unseen: {} })
    setChatList(CHATS)
  })

  it("stay one tab for as long as nobody asks for another", () => {
    for (const id of ["shop", "cart", "font", "post"]) click(id)
    app().openNewChatDraft()
    click("shop")
    expect(strip()).toBe("shop*")
  })

  it("open in the background, and hear what happens there", () => {
    click("shop")
    open("font", false)
    expect(strip()).toBe("shop* font")
    expect(app().activeSessionId).toBe("shop")
    expect(follow).toHaveBeenCalledWith("font")
    click("font")
    expect(strip()).toBe("shop font*")
  })

  it("keep the main chat of an open agent", () => {
    click("cart")
    open("font", false)
    expect(strip()).toBe("shop cart* font")
    // A normal click uses the tab on screen, but the main chat has to stay.
    goToChat({ sessionId: "shop", title: "" })
    click("post")
    expect(strip()).toBe("shop cart font post*")
    goToChat({ sessionId: "shop", title: "" })
    app().openNewChatDraft()
    expect(strip()).toBe("shop cart font new*")
  })

  it("know the main chat of an agent that another agent has started", () => {
    expect(describeChat("helper")?.main?.sessionId).toBe("shop")
    expect(describeChat("cart")).toEqual({
      sessionId: "cart",
      title: "Build the cart",
      folder: SHOP,
      main: { sessionId: "shop", title: "Build the shop" },
    })
    // The list is not there yet: what the tab remembers has to do.
    setChatList([])
    const known = { sessionId: "cart", title: "Cart" }
    expect(describeChat("cart", known)).toBe(known)
  })

  it("bring back what is written in a new chat", () => {
    click("shop")
    openNewTab()
    const { result } = renderHook(() => useNewChatText())
    act(() => result.current[1]("Half a thought"))
    act(() => stepTab(1))
    expect(strip()).toBe("shop* new")
    expect(result.current[0]).toBe("")
    act(() => stepTab(-1))
    expect(strip()).toBe("shop new*")
    expect(result.current[0]).toBe("Half a thought")
    expect(app().activeRoute).toBe("home")
  })

  it("switch the project together with the chat", async () => {
    click("shop")
    open("post")
    await vi.waitFor(() => expect(app().activeWorkspacePath).toBe(BLOG))
    expect(setPath).toHaveBeenCalledExactlyOnceWith(BLOG)
    selectTab(tabId(0))
    await vi.waitFor(() => expect(app().activeWorkspacePath).toBe(SHOP))
    // The user picks another project while the chat stays. That is not undone.
    app().setActiveWorkspacePath("/work/other")
    setChatList([...CHATS])
    expect(setPath).toHaveBeenCalledTimes(2)
  })

  it("leave the right panel as it is", () => {
    click("shop")
    open("font", false)
    app().openRightTab("files", "Files")
    const panel = () => {
      const { rightCollapsed, rightMode, activeRightTab } = app()
      return { rightCollapsed, rightMode, activeRightTab }
    }
    const before = panel()
    stepTab(1)
    expect(app().activeSessionId).toBe("font")
    expect(panel()).toEqual(before)
  })

  it("close with their agents, and come back as they were", () => {
    click("shop")
    for (const id of ["cart", "tests", "font"]) open(id, false)
    const before = useChatTabs.getState()
    expect(strip()).toBe("shop* cart tests font")
    expect(closeTab(tabId(0))).toBe(3)
    expect(strip()).toBe("font*")
    expect(app().activeSessionId).toBe("font")
    reopenTabs(before)
    expect(strip()).toBe("shop* cart tests font")
    expect(app().activeSessionId).toBe("shop")

    // From an agent back to its main chat.
    selectTab(tabId(2))
    expect(closeTab(tabId(2))).toBe(1)
    expect(strip()).toBe("shop* cart font")
  })

  it("go when their chat is deleted, and never leave the window empty", () => {
    click("shop")
    open("font", false)
    closeTabsOf(["shop", "unknown"])
    expect(app().activeSessionId).toBe("font")
    closeTabsOf(["font"])
    expect(strip()).toBe("new*")
    expect(app()).toMatchObject({ activeRoute: "home", activeSessionId: null })
  })

  it("mark a chat that has finished unseen, until it is on screen", () => {
    click("shop")
    open("font", false)
    for (const id of ["font", "post"]) setUnseen(id)
    expect(useChatTabs.getState().unseen).toEqual({ font: true })
    click("font")
    expect(useChatTabs.getState().unseen).toEqual({})
  })

  it("let a new chat start in its tab while another one is on screen", () => {
    click("shop")
    openNewTab()
    const tab = tabId(1)
    selectTab(tabId(0))
    showStartedChat(tab, { sessionId: "font", title: "Fix the font" })
    expect(strip()).toBe("shop* font")
    expect(app().activeSessionId).toBe("shop")

    openNewTab()
    showStartedChat(tabId(2), { sessionId: "post", title: "Write a post" })
    expect(strip()).toBe("shop font post*")
    expect(app().activeSessionId).toBe("post")
  })

  it("does not replace a sidebar selection when the old draft finishes starting", () => {
    const startingTab = tabId(0)
    click("shop")
    expect(tabId(0)).toBe(startingTab)
    showStartedChat(startingTab, { sessionId: "font", title: "Fix the font" })
    expect(strip()).toBe("shop*")
    expect(app().activeSessionId).toBe("shop")
  })

  it("come back after a restart, and are saved from then on", () => {
    const saved = [describeChat("shop")!, describeChat("cart")!, describeChat("font")!]
    vi.spyOn(ipcClient.window, "getStart").mockReturnValue({
      tabs: { tabs: saved, active: 1 },
      folder: SHOP,
    })
    const report = vi.spyOn(ipcClient.window, "report").mockResolvedValue()
    startChatTabs()
    expect(strip()).toBe("shop cart* font")
    expect(app()).toMatchObject({ activeRoute: "workspace", activeSessionId: "cart" })
    expect(report).toHaveBeenLastCalledWith({
      tabs: { tabs: saved, active: 1 },
      shownSessionId: "cart",
      canCloseTab: true,
    })

    closeTabsOf(["shop"])
    expect(report).toHaveBeenLastCalledWith({
      tabs: { tabs: [saved[2]], active: 0 },
      shownSessionId: "font",
      canCloseTab: false,
    })
    // "Close tab" closes the Swarm tab first.
    app().openSwarmTab({ mode: "tab" })
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ canCloseTab: true }))
  })
})
