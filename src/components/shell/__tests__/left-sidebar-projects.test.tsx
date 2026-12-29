import "@testing-library/jest-dom/vitest"
import type { ComponentProps } from "react"
import type * as AgentSourceBadgeModule from "../agent-source-badge"
import type * as ProjectIconPickerModule from "../project-icon-picker"
import { QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { mapSessionInfoToSummary } from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { SidebarProjectsPane } from "../sidebar-projects-pane"

const rowRenderCounts = vi.hoisted(() => ({ projectIcons: 0, chatBadges: 0 }))

vi.mock("../project-icon-picker", async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectIconPickerModule>()
  const Actual = actual.ProjectIconGlyph
  return {
    ...actual,
    ProjectIconGlyph: (props: ComponentProps<typeof Actual>) => {
      rowRenderCounts.projectIcons += 1
      return <Actual {...props} />
    },
  }
})

vi.mock("../agent-source-badge", async (importOriginal) => {
  const actual = await importOriginal<typeof AgentSourceBadgeModule>()
  const Actual = actual.AgentSourceBadge
  return {
    ...actual,
    AgentSourceBadge: (props: ComponentProps<typeof Actual>) => {
      rowRenderCounts.chatBadges += 1
      return <Actual {...props} />
    },
  }
})

function renderPane(onOpenSession = vi.fn()) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <SidebarProjectsPane onOpenSession={onOpenSession} />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

const settleHover = () => act(() => { vi.advanceTimersByTime(300) })

/** Rows of open projects, which are the ones that show their chats. Opens one if all are closed. */
async function findOpenProjectRows() {
  const rows = await screen.findAllByTestId("sidebar-project-row")
  const isOpen = (row: HTMLElement) => row.querySelector('[aria-expanded="true"]') !== null
  if (!rows.some(isOpen)) {
    fireEvent.click(rows[0]!.querySelector('[aria-expanded="false"]')!)
  }
  return screen.getAllByTestId("sidebar-project-row").filter(isOpen)
}

describe("SidebarProjectsPane (Codex-style projects, hover cards, edit dialog & organize menu)", () => {
  afterEach(() => { vi.useRealTimers() })

  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      activeRoute: "home",
      activeSessionId: null,
      activeDraft: null,
      daemonMode: "demo",
    })
  })

  it("shows mini project hover card on hover, edits name + emoji icon + source folder, and saves", async () => {
    vi.spyOn(ipcClient.workspace, "pickFolder").mockResolvedValue({
      host: "localhost",
      path: "/Users/dev/workspace/extra-folder",
      project: "extra-folder",
      branch: "main",
    })

    renderPane()

    const projectRows = await findOpenProjectRows()
    expect(projectRows.length).toBeGreaterThan(0)

    // Verify 2-state folder icon toggles between open and closed on click
    const toggleBtn = projectRows[0].querySelector('button[aria-expanded]')!
    expect(toggleBtn.querySelector('[data-folder-state="open"]')).toBeTruthy()
    fireEvent.click(toggleBtn)
    expect(toggleBtn.querySelector('[data-folder-state="closed"]')).toBeTruthy()
    fireEvent.click(toggleBtn)
    expect(toggleBtn.querySelector('[data-folder-state="open"]')).toBeTruthy()

    // Hover project row -> mini hover card appears with Edit project action
    fireEvent.mouseEnter(projectRows[0])
    const hoverCard = await screen.findByTestId("project-hover-card")
    expect(hoverCard).toHaveTextContent("Edit project")

    // Open Edit project modal from hover card
    fireEvent.click(screen.getByTestId("hover-card-edit-project"))
    expect(await screen.findByTestId("edit-project-dialog")).toBeInTheDocument()

    // Rename project
    const nameInput = screen.getByTestId("edit-project-name-input")
    fireEvent.change(nameInput, { target: { value: "veajalabs" } })

    // Open mini emoji/icon picker and pick Rocket emoji
    fireEvent.click(screen.getByTestId("project-icon-picker-trigger"))
    const rocketBtn = await screen.findByTestId("project-emoji-rocket")
    fireEvent.click(rocketBtn)

    // Add a second source folder
    fireEvent.click(screen.getByTestId("edit-project-add-folder-btn"))
    await waitFor(() => {
      expect(
        screen.getAllByTestId("edit-project-folder-row").length
      ).toBeGreaterThanOrEqual(2)
    })

    // Save project changes
    fireEvent.click(screen.getByTestId("edit-project-save-btn"))

    await waitFor(() => {
      expect(screen.getByText("veajalabs")).toBeInTheDocument()
      expect(
        document.querySelector('[data-project-icon-kind="emoji"]')
      ).toBeTruthy()
    })
  })

  it("only reveals truncated Recents titles and supports inline pin and archive actions", async () => {
    renderPane()

    const chatRows = await screen.findAllByTestId("sidebar-chat-row")
    expect(chatRows.length).toBeGreaterThan(0)
    const firstChatId = chatRows[0].getAttribute("data-chat-id")!

    const title = chatRows[0].querySelector<HTMLElement>(".truncate")!
    Object.defineProperties(title, {
      clientWidth: { configurable: true, value: 200 },
      scrollWidth: { configurable: true, value: 200 },
    })
    vi.useFakeTimers()
    fireEvent.pointerEnter(title)
    fireEvent.pointerLeave(title)
    settleHover()
    expect(title).not.toHaveAttribute("title")

    fireEvent.pointerEnter(title)
    settleHover()
    expect(title).toHaveAttribute("title", "")
    expect(screen.queryByTestId("chat-hover-card")).not.toBeInTheDocument()

    Object.defineProperty(title, "scrollWidth", { value: 250 })
    fireEvent.pointerLeave(title)
    fireEvent.pointerEnter(title)
    settleHover()
    expect(title).toHaveAttribute("title", title.textContent)
    fireEvent.pointerLeave(title)
    expect(title).not.toHaveAttribute("title")

    vi.useRealTimers()
    // Pin & archive controls exist and work
    const pinBtn = screen.getAllByTestId(`chat-pin-btn-${firstChatId}`)[0]
    fireEvent.click(pinBtn)

    const archiveBtn = screen.getAllByTestId(`chat-archive-btn-${firstChatId}`)[0]
    fireEvent.click(archiveBtn)

    await waitFor(() => {
      expect(
        screen.queryAllByTestId(`chat-archive-btn-${firstChatId}`).length
      ).toBe(0)
    })
  })

  it("waits for hover intent, cancels swept hovers, and dismisses cards while the sidebar scrolls", async () => {
    renderPane()
    const projectRows = await findOpenProjectRows()
    const row = projectRows[0]!
    const measure = vi.spyOn(row, "getBoundingClientRect")
    vi.useFakeTimers()

    // Sweeping past a row cancels the pending card.
    fireEvent.mouseEnter(row)
    fireEvent.mouseLeave(row)
    settleHover()
    expect(screen.queryByTestId("project-hover-card")).not.toBeInTheDocument()

    expect(measure).not.toHaveBeenCalled()

    fireEvent.mouseEnter(row)
    settleHover()
    expect(screen.getByTestId("project-hover-card")).toBeInTheDocument()

    // Scrolling hides the card and keeps rows passing under the cursor quiet.
    const scrollContainer = screen.getByTestId("sidebar-scroll-container")
    fireEvent.scroll(scrollContainer)
    expect(screen.queryByTestId("project-hover-card")).not.toBeInTheDocument()
    fireEvent.mouseEnter(row)
    settleHover()
    expect(screen.queryByTestId("project-hover-card")).not.toBeInTheDocument()

    // Once scrolling settles, resting on the row opens it again.
    fireEvent.mouseLeave(row)
    fireEvent.mouseEnter(row)
    settleHover()
    expect(screen.getByTestId("project-hover-card")).toBeInTheDocument()
  })

  it("shows and hides hover previews without re-rendering the project or chat rows", async () => {
    const now = Date.now()
    vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([])
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_alpha",
          name: "alpha",
          folders: ["/Users/dev/workspace/alpha"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now,
        },
        {
          id: "proj_beta",
          name: "beta",
          folders: ["/Users/dev/workspace/beta"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now - 1000,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
      collapsedProjectIds: [],
      hiddenProjectPaths: [],
    })
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      mapSessionInfoToSummary({
        session_id: "ses_alpha_1",
        title: "Alpha chat",
        working_dir: "/Users/dev/workspace/alpha",
        updated_at_ms: now,
      }),
      mapSessionInfoToSummary({
        session_id: "ses_beta_1",
        title: "Beta chat",
        working_dir: "/Users/dev/workspace/beta",
        updated_at_ms: now - 5 * 60_000,
      }),
    ])
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])

    renderPane()
    const alphaChat = (await screen.findByText("Alpha chat")).closest(
      '[data-testid="sidebar-chat-row"]'
    )!
    const projectRows = await findOpenProjectRows()
    expect(projectRows).toHaveLength(2)
    expect(rowRenderCounts.projectIcons).toBeGreaterThan(0)
    expect(rowRenderCounts.chatBadges).toBeGreaterThan(0)

    rowRenderCounts.projectIcons = 0
    rowRenderCounts.chatBadges = 0
    vi.useFakeTimers()

    // A settled project preview renders only the card, not the list rows.
    fireEvent.mouseEnter(projectRows[0]!)
    settleHover()
    expect(screen.getByTestId("project-hover-card")).toBeInTheDocument()
    expect(rowRenderCounts.projectIcons).toBe(1)
    expect(rowRenderCounts.chatBadges).toBe(0)

    // Closing it is just as local to the preview.
    rowRenderCounts.projectIcons = 0
    rowRenderCounts.chatBadges = 0
    fireEvent.mouseLeave(projectRows[0]!)
    settleHover()
    expect(screen.queryByTestId("project-hover-card")).not.toBeInTheDocument()
    expect(rowRenderCounts.projectIcons).toBe(0)
    expect(rowRenderCounts.chatBadges).toBe(0)

    // The chat preview stays local too: only the card's project glyph renders.
    rowRenderCounts.projectIcons = 0
    rowRenderCounts.chatBadges = 0
    fireEvent.mouseEnter(alphaChat)
    settleHover()
    expect(screen.getByTestId("chat-hover-card")).toBeInTheDocument()
    expect(rowRenderCounts.projectIcons).toBe(1)
    expect(rowRenderCounts.chatBadges).toBe(0)

    rowRenderCounts.projectIcons = 0
    rowRenderCounts.chatBadges = 0
    fireEvent.mouseLeave(alphaChat)
    settleHover()
    expect(screen.queryByTestId("chat-hover-card")).not.toBeInTheDocument()
    expect(rowRenderCounts.projectIcons).toBe(0)
    expect(rowRenderCounts.chatBadges).toBe(0)
  })

  it("prefetches trace turns only after the pointer rests on a chat, not during a sweep", async () => {
    useAppStore.setState({ isStreamActive: false })
    const now = Date.now()
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_otter",
          name: "otter",
          folders: ["/Users/dev/workspace/otter"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      mapSessionInfoToSummary({
        session_id: "session_otter_1",
        title: "Otter chat",
        working_dir: "/Users/dev/workspace/otter",
        updated_at_ms: now,
      }),
    ])
    const listTurns = vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([])

    renderPane()
    const row = (await screen.findByText("Otter chat")).closest(
      '[data-testid="sidebar-chat-row"]'
    )!
    vi.useFakeTimers()

    fireEvent.mouseEnter(row)
    fireEvent.mouseLeave(row)
    settleHover()
    expect(listTurns).not.toHaveBeenCalled()

    fireEvent.mouseEnter(row)
    fireEvent.scroll(screen.getByTestId("sidebar-scroll-container"))
    settleHover()
    expect(listTurns).not.toHaveBeenCalled()

    fireEvent.mouseEnter(row)
    settleHover()
    expect(listTurns).toHaveBeenCalledWith("session_otter_1")
    expect(listTurns).toHaveBeenCalledTimes(1)
  })

  it("creates a project from the Projects header + button with name and source folder", async () => {
    vi.spyOn(ipcClient.workspace, "pickFolder").mockResolvedValue({
      host: "localhost",
      path: "/Users/dev/workspace/brand-new-app",
      project: "brand-new-app",
      branch: "main",
    })
    vi.spyOn(ipcClient.workspace, "setPath").mockResolvedValue(null)

    renderPane()
    await screen.findAllByTestId("sidebar-project-row")
    expect(screen.queryByText("+ Open")).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId("sidebar-create-project-btn"))
    expect(await screen.findByTestId("create-project-dialog")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("create-project-add-folder-btn"))
    await screen.findByTestId("create-project-folder-row")

    fireEvent.change(screen.getByTestId("create-project-name-input"), {
      target: { value: "Launchpad" },
    })
    fireEvent.click(screen.getByTestId("create-project-submit-btn"))

    await waitFor(() => {
      expect(screen.queryByTestId("create-project-dialog")).not.toBeInTheDocument()
      expect(screen.getByText("Launchpad")).toBeInTheDocument()
    })
    // It has no chat yet, but it stays in sight, also when another project is selected.
    useAppStore.getState().setActiveWorkspacePath("/Users/dev/workspace/other")
    await waitFor(() => {
      expect(screen.getByText("Launchpad")).toBeInTheDocument()
    })
  })

  it("supports creating custom sections and switching Organize sidebar modes", async () => {
    renderPane()
    await screen.findAllByTestId("sidebar-project-row")

    // Open Organize menu -> click + New section
    const orgTrigger = screen.getByTestId("sidebar-organize-trigger")
    fireEvent.pointerDown(orgTrigger)
    fireEvent.click(orgTrigger)

    const newSecItem = await screen.findByTestId("sidebar-new-section-btn")
    fireEvent.click(newSecItem)

    const secInput = await screen.findByTestId("new-section-input")
    fireEvent.change(secInput, { target: { value: "Client Work" } })
    fireEvent.submit(secInput.closest("form")!)

    expect(await screen.findByTestId("sidebar-custom-section")).toHaveTextContent(
      "Client Work"
    )
  })

  it("groups sessions strictly by workingDir under matching projects and leaves an empty project without a list", async () => {
    const now = Date.now()
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_youtube",
          name: "youtube",
          folders: ["/Users/dev/workspace/youtube"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now - 10_000,
        },
        {
          id: "proj_rayucode",
          name: "rayucode",
          folders: ["/Users/dev/workspace/rayu/rayucode-v2"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now - 5_000,
        },
        {
          id: "proj_movie_farm",
          name: "movie-farm",
          folders: ["/Users/dev/workspace/movie-farm"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now - 1_000,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: true,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      {
        id: "ses_rayu_1",
        title: "Fix sidebar routing",
        project: "rayucode-v2",
        workingDir: "/Users/dev/workspace/rayu/rayucode-v2",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "3h",
        updatedAtMs: now - 3 * 3600_000,
        connection: "cloud",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
      {
        id: "ses_movie_1",
        title: "Tell me about movie-farm",
        project: "movie-farm",
        workingDir: "/Users/dev/workspace/movie-farm",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "5m",
        updatedAtMs: now - 5 * 60_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
    ])
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([
      {
        id: "proj_movie_farm_discovered",
        name: "movie-farm",
        path: "/Users/dev/workspace/movie-farm",
        expanded: true,
        sessions: [
          {
            id: "ses_movie_1",
            title: "Tell me about movie-farm",
            workingDir: "/Users/dev/workspace/movie-farm",
          },
        ],
      },
    ])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([
      { id: "ses_movie_1", title: "Tell me about movie-farm" },
      { id: "ses_rayu_1", title: "Fix sidebar routing" },
    ])

    renderPane()

    const rayuGroup = (await screen.findByText("rayucode")).closest(
      '[data-testid="sidebar-project-group"]'
    )!
    const movieGroup = screen
      .getByText("movie-farm")
      .closest('[data-testid="sidebar-project-group"]')!
    fireEvent.click(screen.getByTestId("projects-show-empty"))
    const youtubeGroup = screen
      .getByText("youtube")
      .closest('[data-testid="sidebar-project-group"]')!

    expect(rayuGroup).toHaveTextContent("Fix sidebar routing")
    expect(rayuGroup).not.toHaveTextContent("Tell me about movie-farm")
    expect(movieGroup).toHaveTextContent("Tell me about movie-farm")
    expect(movieGroup).not.toHaveTextContent("Fix sidebar routing")
    expect(youtubeGroup.textContent).toBe("youtube")

    // Hover card renders real timestamp ("3h") and real connection ("cloud")
    const rayuChatRow = rayuGroup.querySelector('[data-chat-id="ses_rayu_1"]')!
    fireEvent.mouseEnter(rayuChatRow)
    const chatHoverCard = await screen.findByTestId("chat-hover-card")
    expect(chatHoverCard).toHaveTextContent("3h")
    expect(chatHoverCard.querySelector('[data-connection="cloud"]')).toBeTruthy()
  })

  it("archives active chat via ipcClient.sessions.archive, clears activeSessionId, and switches workspace on chat click", async () => {
    const now = Date.now()
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: "ses_a",
      activeWorkspacePath: "/Users/dev/workspace/proj-a",
    })
    const archiveSpy = vi
      .spyOn(ipcClient.sessions, "archive")
      .mockResolvedValue(undefined)
    const setPathSpy = vi
      .spyOn(ipcClient.workspace, "setPath")
      .mockResolvedValue(null)
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_a",
          name: "proj-a",
          folders: ["/Users/dev/workspace/proj-a"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now,
        },
        {
          id: "proj_b",
          name: "proj-b",
          folders: ["/Users/dev/workspace/proj-b"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now - 1000,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      {
        id: "ses_a",
        title: "Alpha chat",
        project: "proj-a",
        workingDir: "/Users/dev/workspace/proj-a",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "Now",
        updatedAtMs: now,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
      {
        id: "ses_b",
        title: "Beta chat",
        project: "proj-b",
        workingDir: "/Users/dev/workspace/proj-b",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "10m",
        updatedAtMs: now - 600_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
    ])

    const onOpenSession = vi.fn()
    renderPane(onOpenSession)

    // Click Beta chat -> switches activeWorkspacePath to proj-b
    const betaBtn = await screen.findByRole("button", { name: "Beta chat" })
    fireEvent.click(betaBtn)
    expect(onOpenSession).toHaveBeenCalledWith("ses_b", undefined, "Beta chat")
    expect(useAppStore.getState().activeWorkspacePath).toBe(
      "/Users/dev/workspace/proj-b"
    )
    expect(setPathSpy).toHaveBeenCalledWith("/Users/dev/workspace/proj-b")

    // Archive active chat Alpha -> clears activeSessionId and calls sessions.archive
    fireEvent.click(screen.getByTestId("chat-archive-btn-ses_a"))
    await waitFor(() => {
      expect(archiveSpy).toHaveBeenCalledWith("ses_a")
      expect(useAppStore.getState().activeSessionId).toBeNull()
    })
  })

  it("caps visible chats per project at 5 with a Show more toggle and filters by searchQuery", async () => {
    const now = Date.now()
    const manySessions = Array.from({ length: 7 }, (_, i) => ({
      id: `ses_${i + 1}`,
      title: `Task item ${i + 1}`,
      project: "big-proj",
      workingDir: "/Users/dev/workspace/big-proj",
      checkout: "Local Checkout",
      branch: "main",
      updatedAt: `${i + 1}m`,
      updatedAtMs: now - (i + 1) * 60_000,
      connection: "local" as const,
      modelId: "claude-opus-5-5",
      modelLabel: "Claude Opus 5.5",
      effort: "Medium" as const,
      permissionMode: "default" as const,
      kvWarmPct: 0,
      creditsUsed: 0,
    }))
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_big",
          name: "big-proj",
          folders: ["/Users/dev/workspace/big-proj"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue(manySessions)

    const client = createQueryClient()
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <SidebarProjectsPane onOpenSession={vi.fn()} searchQuery="" />
        </TooltipProvider>
      </QueryClientProvider>
    )

    expect(await screen.findByText("Task item 1")).toBeInTheDocument()
    expect(screen.queryByText("Task item 6")).not.toBeInTheDocument()
    const showMoreBtn = screen.getByRole("button", { name: /Show 2 more/i })
    fireEvent.click(showMoreBtn)
    expect(await screen.findByText("Task item 6")).toBeInTheDocument()
    expect(screen.getByText("Task item 7")).toBeInTheDocument()

    // Search filters chats live
    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <SidebarProjectsPane onOpenSession={vi.fn()} searchQuery="item 6" />
        </TooltipProvider>
      </QueryClientProvider>
    )
    expect(screen.getByText("Task item 6")).toBeInTheDocument()
    expect(screen.queryByText("Task item 1")).not.toBeInTheDocument()
  })

  it("shows running chats on a closed project and keeps that project in the short list", async () => {
    const now = Date.now()
    const names = Array.from({ length: 11 }, (_, i) => `proj-${i + 1}`)
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: names.map((name, i) => ({
        id: name,
        name,
        folders: [`/Users/dev/workspace/${name}`],
        iconKind: "icon",
        iconValue: "folder",
        iconColor: "folder",
        updatedAt: now - (i + 5) * 86_400_000,
      })),
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])
    // Every project has a chat except proj-1. The last one has two at work.
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue(
      [...names.slice(1), "proj-11"].map((name, i) => ({
        id: `chat_${i}`,
        title: i === 0 ? "<cwd>/Users/dev/workspace/proj-2" : `Chat ${i}`,
        project: name,
        workingDir: `/Users/dev/workspace/${name}`,
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "9d",
        updatedAtMs: now - (i + 9) * 86_400_000,
        connection: "local" as const,
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium" as const,
        permissionMode: "default" as const,
        kvWarmPct: 0,
        creditsUsed: 0,
        status: name === "proj-11" ? ("running" as const) : undefined,
      })) as never
    )
    renderPane()

    const row = (await screen.findByText("proj-11")).closest("button")!
    expect(screen.queryByText("proj-1")).not.toBeInTheDocument()
    expect(screen.queryByText(/<cwd>/)).not.toBeInTheDocument()

    // Open: each chat has its own dot. Closed: the folder carries it.
    expect(screen.queryByTestId("sidebar-project-running-proj-11")).toBeNull()
    fireEvent.click(row)
    const badge = screen.getByTestId("sidebar-project-running-proj-11")
    expect(badge).toHaveAccessibleName("2 chats are working")
    expect(badge).toHaveTextContent("2")
    expect(screen.queryByTestId("sidebar-project-running-proj-2")).toBeNull()

    // A project without a chat has a line of its own at the end.
    fireEvent.click(screen.getByTestId("projects-show-more"))
    expect(screen.queryByText("proj-1")).not.toBeInTheDocument()
    const showEmpty = screen.getByTestId("projects-show-empty")
    expect(showEmpty).toHaveTextContent("1 empty project")
    fireEvent.click(showEmpty)

    // There is nothing to open in it: a click starts a chat there.
    vi.spyOn(ipcClient.workspace, "setPath").mockResolvedValue(null)
    fireEvent.click(screen.getByText("proj-1"))
    await waitFor(() => {
      expect(useAppStore.getState().activeDraft?.workspaceId).toBe("proj-1")
    })
  })

  it("offers no new name for a chat of another tool", async () => {
    const chat = (id: string, title: string) => ({
      id,
      title,
      project: "shop",
      workingDir: "/Users/dev/shop",
      checkout: "Local Checkout",
      branch: "main",
      updatedAt: "Now",
      updatedAtMs: Date.now(),
      connection: "local" as const,
      modelId: "claude-opus-5-5",
      modelLabel: "Claude Opus 5.5",
      effort: "Medium" as const,
      permissionMode: "default" as const,
      kvWarmPct: 0,
      creditsUsed: 0,
    })
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: true,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      chat("session_otter_1798366835633_aa", "Our own chat"),
      chat("codex:0199-ab", "A chat of another tool"),
    ] as never)
    renderPane()
    await screen.findAllByText("A chat of another tool")
    expect(screen.queryAllByTestId("chat-rename-btn-codex:0199-ab")).toHaveLength(0)
    expect(screen.queryAllByTestId("chat-archive-btn-codex:0199-ab").length).toBeGreaterThan(0)
    expect(
      screen.queryAllByTestId("chat-rename-btn-session_otter_1798366835633_aa").length
    ).toBeGreaterThan(0)
  })

  it("shows the folder of projects that have the same name", async () => {
    const now = Date.now()
    const folders = ["/Users/dev/work/plan", "/Users/dev/school/plan", "/Users/dev/shop"]
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: folders.map((folder) => ({
        id: folder,
        name: folder.split("/").pop()!,
        folders: [folder],
        iconKind: "icon",
        iconValue: "folder",
        iconColor: "folder",
        updatedAt: now,
      })),
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([])
    renderPane()

    fireEvent.click(await screen.findByTestId("projects-show-empty"))
    await screen.findByText("shop")
    expect(
      screen.getAllByTestId("sidebar-project-folder-hint").map((hint) => hint.textContent)
    ).toEqual(expect.arrayContaining(["work", "school"]))
    expect(screen.getAllByTestId("sidebar-project-folder-hint")).toHaveLength(2)
  })

  it("excludes auto-discovered OS temp directories (/tmp, /private/tmp, /var/folders) from Projects and Recents while keeping real project folders", async () => {
    const now = Date.now()
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: true,
      manualProjectOrder: [],
      collapsedProjectIds: [],
      hiddenProjectPaths: [],
    })
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      {
        id: "ses_tmp_1",
        title: "<conversation_history> Use this context",
        project: "tmp",
        workingDir: "/tmp",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "Now",
        updatedAtMs: now,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
      {
        id: "ses_tmp_2",
        title: "Temp folder test",
        project: "T",
        workingDir: "/var/folders/aa/bb/T/sub",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "5m",
        updatedAtMs: now - 300_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
      {
        id: "ses_real_1",
        title: "Real project task",
        project: "rayucode-v2",
        workingDir: "/Users/tester/workspace/rayucode-v2",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "1m",
        updatedAtMs: now - 60_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
    ])
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([
      {
        id: "proj_tmp",
        name: "tmp",
        path: "/tmp",
        expanded: true,
        sessions: [
          {
            id: "ses_tmp_1",
            title: "<conversation_history> Use this context",
            workingDir: "/tmp",
          },
        ],
      },
      {
        id: "proj_real",
        name: "rayucode",
        path: "/Users/tester/workspace/rayucode-v2",
        expanded: true,
        sessions: [
          {
            id: "ses_real_1",
            title: "Real project task",
            workingDir: "/Users/tester/workspace/rayucode-v2",
          },
        ],
      },
    ])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([
      {
        id: "ses_tmp_1",
        title: "<conversation_history> Use this context",
        workingDir: "/tmp",
      },
      {
        id: "ses_tmp_2",
        title: "Temp folder test",
        workingDir: "/var/folders/aa/bb/T/sub",
      },
      {
        id: "ses_real_1",
        title: "Real project task",
        workingDir: "/Users/tester/workspace/rayucode-v2",
      },
    ])

    renderPane()

    expect(await screen.findByText("rayucode")).toBeInTheDocument()
    expect(screen.getAllByText("Real project task").length).toBeGreaterThan(0)
    expect(screen.queryByText("tmp")).not.toBeInTheDocument()
    expect(
      screen.queryByText("<conversation_history> Use this context")
    ).not.toBeInTheDocument()
    expect(screen.queryByText("Temp folder test")).not.toBeInTheDocument()
  })

  it("auto-discovers non-hidden projects even when saved projects exist and keeps Projects and Ungrouped strictly disjoint when project chats are off in Recents", async () => {
    const now = Date.now()
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_rayucode",
          name: "rayucode",
          folders: ["/Users/dev/workspace/rayu/rayucode-v2"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
      collapsedProjectIds: [],
      hiddenProjectPaths: ["/Users/dev/workspace/nek-rean-it"],
    })
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue([
      {
        id: "proj_rayucode_auto",
        name: "rayucode-v2",
        path: "/Users/dev/workspace/rayu/rayucode-v2",
        expanded: true,
        sessions: [],
      },
      {
        id: "proj_nek",
        name: "nek-rean-it",
        path: "/Users/dev/workspace/nek-rean-it",
        expanded: true,
        sessions: [],
      },
      {
        id: "proj_youtube",
        name: "Youtube",
        path: "/Users/dev/workspace/Youtube",
        expanded: true,
        sessions: [],
      },
    ])
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      {
        id: "ses_rayu_chat",
        title: "Fix sidebar routing",
        project: "rayucode-v2",
        workingDir: "/Users/dev/workspace/rayu/rayucode-v2",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "2m",
        updatedAtMs: now - 120_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
      {
        id: "ses_yt_chat",
        title: "Build remotion pipeline",
        project: "Youtube",
        workingDir: "/Users/dev/workspace/Youtube",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "5m",
        updatedAtMs: now - 300_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
      {
        id: "ses_ungrouped_chat",
        title: "Quick standalone question",
        project: "scratch",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "1m",
        updatedAtMs: now - 60_000,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
      },
    ])
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([
      {
        id: "ses_rayu_chat",
        title: "Fix sidebar routing",
        workingDir: "/Users/dev/workspace/rayu/rayucode-v2",
        updatedAt: "2m",
        updatedAtMs: now - 120_000,
      },
      {
        id: "ses_yt_chat",
        title: "Build remotion pipeline",
        workingDir: "/Users/dev/workspace/Youtube",
        updatedAt: "5m",
        updatedAtMs: now - 300_000,
      },
      {
        id: "ses_ungrouped_chat",
        title: "Quick standalone question",
        updatedAt: "1m",
        updatedAtMs: now - 60_000,
      },
    ])

    renderPane()

    expect(await screen.findByText("rayucode")).toBeInTheDocument()
    // Non-hidden discovered project (Youtube) is shown; hidden project (nek-rean-it) is skipped;
    // duplicate path (rayucode-v2) is deduplicated against saved project (rayucode).
    expect(screen.getByText("Youtube")).toBeInTheDocument()
    expect(screen.queryByText("nek-rean-it")).not.toBeInTheDocument()
    expect(screen.getAllByTestId("sidebar-project-row")).toHaveLength(2)

    // Strict disjoint grouping: project chats render ONCE (only in Projects, not duplicated in Recents)
    expect(
      screen.getAllByRole("button", { name: "Fix sidebar routing" })
    ).toHaveLength(1)
    expect(
      screen.getAllByRole("button", { name: "Build remotion pipeline" })
    ).toHaveLength(1)

    // Ungrouped session appears exclusively in Recents
    const ungroupedList = screen.getByTestId("ungrouped-chat-list")
    expect(ungroupedList).toHaveTextContent("Quick standalone question")
    expect(ungroupedList).not.toHaveTextContent("Fix sidebar routing")
    expect(ungroupedList).not.toHaveTextContent("Build remotion pipeline")
  })

  it("uses lazy client-side draft via createOrReuseDraft on New chat without spawning empty daemon sessions", async () => {
    const createSessionSpy = vi.spyOn(ipcClient.sessions, "createSession")
    vi.spyOn(ipcClient.workspace, "setPath").mockResolvedValue(null)
    renderPane()

    const projectRows = await findOpenProjectRows()
    const projId = projectRows[0]!.getAttribute("data-project-id")!
    const newChatBtn = screen.getByTestId(`project-new-chat-${projId}`)

    fireEvent.click(newChatBtn)
    fireEvent.click(newChatBtn)

    await waitFor(() => {
      expect(screen.getAllByTestId("sidebar-draft-row")).toHaveLength(1)
    })
    expect(createSessionSpy).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeDraft?.workspaceId).toBe(projId)
  })

  it("C-1: renders active-product chips and hides them on row hover/focus-within so action buttons do not crush chat titles", async () => {
    const now = Date.now()
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [
        {
          id: "proj_shared",
          name: "shared-proj",
          folders: ["/Users/dev/workspace/shared-proj"],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          updatedAt: now,
        },
      ],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: false,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue([
      {
        id: "ses_multi_1",
        title: "Investigate shared daemon presence badges across all three UIs",
        project: "shared-proj",
        workingDir: "/Users/dev/workspace/shared-proj",
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "Now",
        updatedAtMs: now,
        connection: "local",
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default",
        kvWarmPct: 0,
        creditsUsed: 0,
        activeProducts: ["cli", "desktop", "vscode"],
      },
    ])

    renderPane()

    const chips = await screen.findByTestId("sidebar-chat-products-ses_multi_1")
    expect(chips).toHaveTextContent("CLI")
    expect(chips).toHaveTextContent("Desktop")
    expect(chips).toHaveTextContent("VS Code")
    expect(chips.className).toContain("group-hover:hidden")
    expect(chips.className).toContain("group-focus-within:hidden")
  })

  it("lists the newest chats from every project in Recents above Projects, 8 at a time, and renames only the clicked row", async () => {
    const now = Date.now()
    vi.spyOn(ipcClient.sidebar, "getState").mockResolvedValue({
      projects: [],
      sections: [],
      pinnedChatIds: [],
      archivedChatIds: [],
      organizeBy: "project",
      sortBy: "updated",
      showProjectChatsInRecents: true,
      manualProjectOrder: [],
    })
    vi.spyOn(ipcClient.sessions, "listRecents").mockResolvedValue([])
    vi.spyOn(ipcClient.sessions, "listProjects").mockResolvedValue(
      ["alpha", "beta"].map((name) => ({
        id: `proj_${name}`,
        name,
        path: `/Users/dev/workspace/${name}`,
        expanded: true,
        sessions: [],
      }))
    )
    vi.spyOn(ipcClient.sessions, "list").mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        id: `session_${i}`,
        title: `Chat number ${i}`,
        project: i % 2 ? "alpha" : "beta",
        workingDir: `/Users/dev/workspace/${i % 2 ? "alpha" : "beta"}`,
        checkout: "Local Checkout",
        branch: "main",
        updatedAt: "Now",
        updatedAtMs: now - i * 60_000,
        connection: "local" as const,
        modelId: "claude-opus-5-5",
        modelLabel: "Claude Opus 5.5",
        effort: "Medium",
        permissionMode: "default" as const,
        kvWarmPct: 0,
        creditsUsed: 0,
      }))
    )
    renderPane()

    const recents = await screen.findByTestId("ungrouped-chat-list")
    const recentIds = () =>
      within(recents)
        .getAllByTestId("sidebar-chat-row")
        .map((row) => row.dataset.chatId)
    await waitFor(() =>
      expect(recentIds()).toEqual(
        Array.from({ length: 8 }, (_, i) => `session_${i}`)
      )
    )
    const firstProject = screen.getAllByTestId("sidebar-project-row")[0]!
    expect(
      recents.compareDocumentPosition(firstProject) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    fireEvent.click(screen.getByTestId("recents-show-more"))
    expect(recentIds()).toHaveLength(10)
    fireEvent.click(screen.getByTestId("recents-show-less"))
    expect(recentIds()).toHaveLength(8)

    // Closing the section hides its chats and shows how many there are
    fireEvent.click(screen.getByTestId("recents-toggle"))
    expect(screen.queryByTestId("ungrouped-chat-list")).not.toBeInTheDocument()
    expect(screen.getByTestId("recents-toggle")).toHaveTextContent("Recents10")
    fireEvent.click(screen.getByTestId("recents-toggle"))

    // The same chat is also under its project; only the clicked row is edited
    fireEvent.click(
      within(screen.getByTestId("ungrouped-chat-list")).getByTestId(
        "chat-rename-btn-session_0"
      )
    )
    expect(
      screen.getAllByRole("textbox", { name: "Rename chat Chat number 0" })
    ).toHaveLength(1)
  })
})
