import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { firstTab } from "@/lib/chat-tabs"
import { setChatList, useChatTabs } from "@/lib/chat-tabs-store"
import {
  mapSessionInfoToSummary,
  type HarnessSessionInfoLike,
} from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { SidebarProjectsPane } from "../sidebar-projects-pane"

const FOLDER = "/Users/dev/workspace/shop"
const now = Date.now()

/** What the engine tells about a chat. */
const info = (
  id: string,
  title: string,
  minutesAgo: number,
  more: Partial<HarnessSessionInfoLike> = {}
): HarnessSessionInfoLike => ({
  session_id: id,
  title,
  working_dir: FOLDER,
  updated_at_ms: now - minutesAgo * 60_000,
  ...more,
})
const agent = (id: string, label: string, minutesAgo: number, status = "closed") =>
  info(id, "Follow the plan and report back", minutesAgo, {
    parent_session_id: "shop",
    agent_label: label,
    swarm_status: status,
  })

const SWARM = [
  info("shop", "Build the online shop", 5),
  agent("snail", "Write the product page", 3),
  agent("tiger", "Test the payment", 1, "crashed"),
  info("font", "Fix the font", 9),
]

function show(
  sessions: HarnessSessionInfoLike[],
  { search = "", archived = [] as string[] } = {}
) {
  vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
    projects: [
      {
        id: "proj_shop",
        name: "shop",
        folders: [FOLDER],
        iconKind: "icon",
        iconValue: "folder",
        iconColor: "folder",
        updatedAt: now,
      },
    ],
    sections: [],
    pinnedChatIds: [],
    archivedChatIds: archived,
    organizeBy: "project",
    sortBy: "updated",
    showProjectChatsInRecents: false,
    manualProjectOrder: [],
  })
  const chats = sessions.map(mapSessionInfoToSummary)
  setChatList(chats)
  vi.spyOn(ipcClient.sessions, "list").mockResolvedValue(chats)
  vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([])
  vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])
  const onOpenSession = vi.fn()
  render(
    <QueryClientProvider client={createQueryClient()}>
      <TooltipProvider delayDuration={0}>
        <SidebarProjectsPane onOpenSession={onOpenSession} searchQuery={search} />
      </TooltipProvider>
    </QueryClientProvider>
  )
  return onOpenSession
}

/** The chats in the list, from top to bottom. */
const rows = () =>
  screen
    .getAllByTestId("sidebar-chat-row")
    .map((row) => row.getAttribute("data-chat-id"))

describe("agents in the sidebar", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      activeRoute: "home",
      activeSessionId: null,
      activeDraft: null,
      daemonMode: "demo",
    })
  })

  it("are listed under the chat that started them, and only on request", async () => {
    const onOpenSession = show(SWARM)
    const toggle = await screen.findByRole("button", {
      name: "Show 2 subagents of Build the online shop",
    })
    expect(rows()).toEqual(["shop", "font"])
    expect(toggle).toHaveAttribute("aria-expanded", "false")

    fireEvent.click(toggle)
    expect(rows()).toEqual(["shop", "tiger", "snail", "font"])
    expect(toggle).toHaveAttribute("aria-expanded", "true")

    const agents = within(screen.getByTestId("agent-chats"))
    expect(agents.getByRole("img", { name: "Subagent of Build the online shop, did not finish" })).toBeInTheDocument()
    fireEvent.click(agents.getByText("Write the product page"))
    expect(onOpenSession).toHaveBeenCalledWith(
      "snail",
      undefined,
      "Write the product page"
    )

    fireEvent.click(toggle)
    expect(rows()).toEqual(["shop", "font"])
  })

  it("open in a tab or a window of their own, like chats do", async () => {
    const openWindow = vi.spyOn(ipcClient.window, "open").mockResolvedValue()
    vi.spyOn(ipcClient.sessions, "follow").mockResolvedValue()
    useChatTabs.setState({ ...firstTab(), unseen: {} })
    const onOpenSession = show(SWARM)
    fireEvent.click(await screen.findByTestId("agent-chats-toggle"))
    const row = (title: string) => screen.getAllByText(title)[0]!
    const tabs = () => useChatTabs.getState().tabs.map(({ chat }) => chat?.sessionId ?? "new")

    fireEvent.click(row("Fix the font"), { metaKey: true, ctrlKey: true })
    fireEvent(row("Test the payment"), new MouseEvent("auxclick", { bubbles: true, button: 1 }))
    // The main chat of the agent comes with it.
    expect(tabs()).toEqual(["new", "font", "shop", "tiger"])
    expect(useAppStore.getState().activeSessionId).toBeNull()

    fireEvent.contextMenu(row("Write the product page"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in new tab" }))
    expect(tabs()).toEqual(["new", "font", "shop", "tiger", "snail"])
    expect(useAppStore.getState().activeSessionId).toBe("snail")

    fireEvent.contextMenu(row("Write the product page"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open in new window" }))
    expect(openWindow).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "snail" }))
    expect(onOpenSession).not.toHaveBeenCalled()
  })

  it("are found by a search, with the chat that started them", async () => {
    show(SWARM, { search: "payment" })
    expect(await screen.findByText("Test the payment")).toBeInTheDocument()
    expect(rows()).toEqual(["tiger"])
    expect(
      screen.getByRole("img", { name: /^Subagent of Build the online shop/ })
    ).toBeInTheDocument()
  })

  it("are shown when one of them is open", async () => {
    useAppStore.setState({ activeRoute: "workspace", activeSessionId: "snail" })
    show(SWARM)
    expect(await screen.findByTestId("agent-chats")).toBeInTheDocument()
    expect(rows()).toEqual(["shop", "tiger", "snail", "font"])
  })

  it("go away with their chat when it is archived", async () => {
    show(SWARM, { archived: ["shop"] })
    expect(await screen.findByText("Fix the font")).toBeInTheDocument()
    expect(rows()).toEqual(["font"])
  })

  it("do not make a long list", async () => {
    show([
      SWARM[0]!,
      ...Array.from({ length: 250 }, (_, i) => agent(`a${i}`, `Task ${i}`, i)),
    ])
    fireEvent.click(
      await screen.findByRole("button", { name: /^Show 250 subagents/ })
    )
    expect(rows()).toHaveLength(9)
    fireEvent.click(screen.getByTestId("agents-shop-show-more"))
    expect(rows()).toHaveLength(29)
  })

  it("say how many are working", async () => {
    show(
      SWARM.map((chat) =>
        chat.session_id === "snail" ? { ...chat, status: "running" } : chat
      )
    )
    const toggle = await screen.findByTestId("agent-chats-toggle")
    expect(toggle).toHaveAttribute("title", "2 subagents, 1 working")
  })

  it("stay among the chats when an older engine does not say who started them", async () => {
    show(SWARM.map((chat) => ({ ...chat, parent_session_id: undefined })))
    expect(await screen.findByText("Build the online shop")).toBeInTheDocument()
    expect(rows()).toEqual(["tiger", "snail", "shop", "font"])
    expect(screen.queryByTestId("agent-chats-toggle")).not.toBeInTheDocument()
  })
})
