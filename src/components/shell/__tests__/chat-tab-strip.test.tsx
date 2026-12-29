import "@testing-library/jest-dom/vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { AppProviders } from "@/components/providers/app-providers"
import { AgentChatBar } from "@/components/shell/AgentChatBar"
import { MoreOptionsMenu, TopBar } from "@/components/shell/TopBar"
import { WindowSync } from "@/components/shell/WindowSync"
import { useAppStore } from "@/lib/app-store"
import { firstTab } from "@/lib/chat-tabs"
import { openInNewTab, setChatList, useChatTabs } from "@/lib/chat-tabs-store"
import { mapSessionInfoToSummary } from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"
import { queryClient } from "@/lib/query-client"

import type { WindowCommand } from "../../../../electron/shared/window-tabs.js"

const CHATS = [
  { session_id: "shop", title: "Build the shop" },
  { session_id: "cart", title: "Build the cart", parent_session_id: "shop" },
  { session_id: "tests", title: "Write the tests", parent_session_id: "shop", status: "running" },
  { session_id: "font", title: "Fix the font" },
].map((chat) =>
  mapSessionInfoToSummary({ working_dir: "/work/shop", updated_at_ms: Date.now(), ...chat })
)

const app = () => useAppStore.getState()
const open = (...ids: string[]) =>
  act(() => ids.forEach((id) => openInNewTab({ sessionId: id, title: id }, { show: false })))
const tab = (name: string | RegExp) => screen.getByRole("tab", { name })
/** The tabs from left to right, with their place in a group. */
const strip = () =>
  screen
    .queryAllByTestId("chat-tab")
    .map((el) => `${el.dataset.tabPart}:${within(el).getByRole("tab").textContent}`)
const choose = async (name: string) => {
  fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(`^${name}`) }))
}
const labels = () => screen.getAllByRole("menuitem").map((item) => item.textContent)

describe("tabs in the title row", () => {
  let command: (command: WindowCommand) => void

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue(CHATS)
    vi.spyOn(ipcClient.window, "onCommand").mockImplementation((listener) => {
      command = (next) => act(() => listener(next))
      return () => {}
    })
    queryClient.clear()
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: null,
      activeDraft: null,
      pendingPermissionsBySession: {},
      pendingQuestionsBySession: {},
      sessionSwarmSnapshotBySession: {},
    })
    useChatTabs.setState({ ...firstTab(), unseen: {} })
    setChatList(CHATS)
    act(() => app().setActiveSession("shop", "Build the shop"))
    render(
      <AppProviders>
        <TopBar />
        <AgentChatBar />
        <WindowSync />
      </AppProviders>
    )
  })

  it("are not there while there is only one", async () => {
    expect(screen.queryByRole("tablist", { name: "Open chats" })).not.toBeInTheDocument()
    const title = screen.getByRole("button", { name: /Build the shop/ })
    fireEvent.pointerDown(title, { button: 0, ctrlKey: false })
    await choose("New tab")
    expect(strip()).toEqual(["single:Build the shop", "single:New chat"])
    expect(app().activeRoute).toBe("home")
  })

  it("opens a new chat directly beside a single title and keeps one new-tab button", () => {
    const newTab = () => screen.getByRole("button", { name: "New tab" })
    fireEvent.click(newTab())
    expect(strip()).toEqual(["single:Build the shop", "single:New chat"])
    expect(app().activeRoute).toBe("home")
    expect(tab("New chat")).toHaveAttribute("aria-selected", "true")
    expect(newTab()).toBeVisible()
    fireEvent.click(tab("Build the shop"))
    expect(app().activeSessionId).toBe("shop")
  })

  it("keep agents in one block behind their main chat", () => {
    open("font", "tests", "cart")
    expect(strip()).toEqual([
      "main:Build the shop",
      "agent:Write the tests",
      "last-agent:Build the cart",
      "single:Fix the font",
    ])
    expect(tab("Build the shop")).toHaveAttribute("aria-selected", "true")
    // The main chat stays at the left edge while the others scroll.
    expect(tab("Build the shop").closest("[data-testid=chat-tab]")).toHaveClass("sticky")
  })

  it("show a chat on a click, and lead back from an agent to its main chat", () => {
    open("cart")
    expect(screen.queryByTestId("agent-chat-bar")).not.toBeInTheDocument()
    fireEvent.click(tab("Build the cart"))
    expect(app().activeSessionId).toBe("cart")
    expect(screen.getByTestId("agent-chat-bar")).toHaveTextContent("Agent of Build the shop")
    fireEvent.click(screen.getByRole("button", { name: "Main chat" }))
    expect(app().activeSessionId).toBe("shop")
    expect(strip()).toHaveLength(2)
  })

  it("say how their chats are doing", async () => {
    open("tests", "font")
    const marks = () =>
      screen
        .queryAllByTestId("chat-tab")
        .map((el) => within(el).queryByRole("img")?.getAttribute("aria-label"))
    await waitFor(() => expect(marks()).toEqual([undefined, "Working", undefined]))
    act(() =>
      useAppStore.setState({
        pendingPermissionsBySession: { shop: [{ requestId: "1" }] },
      } as never)
    )
    act(() => useChatTabs.setState({ unseen: { font: true } }))
    expect(marks()).toEqual(["Needs an answer", "Working", "Finished"])
  })

  it("close with the button and with a middle click", () => {
    open("cart", "font")
    fireEvent.click(screen.getByRole("button", { name: "Close tab Build the cart" }))
    expect(strip()).toEqual(["single:Build the shop", "single:Fix the font"])
    fireEvent(
      tab("Fix the font"),
      new MouseEvent("auxclick", { bubbles: true, button: 1 })
    )
    expect(strip()).toEqual([])
    expect(app().activeSessionId).toBe("shop")
  })

  it("close a main chat with its agents, with a way back", async () => {
    open("cart", "tests", "font")
    fireEvent.click(
      screen.getByRole("button", { name: "Close tab Build the shop and its 2 agents" })
    )
    expect(strip()).toEqual([])
    expect(app().activeSessionId).toBe("font")
    expect(await screen.findByText("Closed 3 tabs")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    expect(strip()).toHaveLength(4)
    expect(app().activeSessionId).toBe("shop")
  })

  it("have a menu each", async () => {
    const openWindow = vi.spyOn(ipcClient.window, "open").mockResolvedValue()
    open("cart")
    // The one on screen has the menu of the title.
    fireEvent.click(tab("Build the shop"))
    await screen.findByRole("menu")
    expect(labels()).toEqual([
      expect.stringMatching(/^New chat/),
      expect.stringMatching(/^New tab/),
      expect.stringMatching(/^New window/),
      expect.stringMatching(/^Quick prompt/),
      "Open in new window",
      expect.stringMatching(/^Close tab/),
    ])
    await choose("New window")
    expect(openWindow).toHaveBeenLastCalledWith()

    fireEvent.contextMenu(tab("Build the cart"))
    await screen.findByRole("menuitem", { name: "Open in new window" })
    expect(labels()).toEqual(["Open in new window", "Close tab"])
    await choose("Open in new window")
    expect(openWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: "cart",
        main: { sessionId: "shop", title: "Build the shop" },
      })
    )
  })

  it("follow the keys", () => {
    open("cart", "font")
    const press = (shiftKey = false) =>
      act(() => {
        fireEvent.keyDown(document.body, { key: "Tab", ctrlKey: true, shiftKey })
      })
    press()
    expect(app().activeSessionId).toBe("cart")
    press(true)
    press(true)
    expect(app().activeSessionId).toBe("font")
    command("next-tab")
    expect(app().activeSessionId).toBe("shop")
    command("new-tab")
    expect(strip()).toHaveLength(4)
    command("close-tab")
    expect(strip()).toHaveLength(3)
    // Tab alone still goes from button to button.
    const before = app().activeSessionId
    fireEvent.keyDown(document.body, { key: "Tab" })
    expect(app().activeSessionId).toBe(before)
  })

  it("are not closed by a key while something else is on screen", () => {
    open("font")
    act(() => app().openSwarmTab({ mode: "tab" }))
    expect(tab("Build the shop")).toHaveAttribute("aria-selected", "false")
    command("close-tab")
    expect(app().swarmTab.open).toBe(false)
    act(() => app().setActiveRoute("settings"))
    command("close-tab")
    expect(app().activeRoute).toBe("workspace")
    expect(strip()).toHaveLength(2)
  })

  it("are listed when there is not enough room", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900)
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300)
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    open("cart", "font")
    fireEvent.pointerDown(screen.getByRole("button", { name: "All tabs" }), { button: 0 })
    await screen.findByRole("menu")
    expect(labels()).toEqual(["Build the shop", "Build the cart", "Fix the font"])
    await choose("Fix the font")
    expect(app().activeSessionId).toBe("font")
    vi.unstubAllGlobals()
  })
})

describe("the menu with more actions", () => {
  it("opens tabs and windows", async () => {
    useChatTabs.setState({ ...firstTab(), unseen: {} })
    const openWindow = vi.spyOn(ipcClient.window, "open").mockResolvedValue()
    render(
      <AppProviders>
        <MoreOptionsMenu />
      </AppProviders>
    )
    const show = () =>
      fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), { button: 0 })
    show()
    await choose("New tab")
    expect(useChatTabs.getState().tabs).toHaveLength(2)
    show()
    await choose("New window")
    expect(openWindow).toHaveBeenCalledOnce()
  })
})
