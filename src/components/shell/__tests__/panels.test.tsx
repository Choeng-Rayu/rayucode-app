import "@testing-library/jest-dom/vitest"
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { App } from "@/App"
import { useAppStore } from "@/lib/app-store"
import { dockOf, frontOf, readPlaces, tabsIn, type DockId } from "@/lib/panel-dock"

const app = () => useAppStore.getState()
const names = (dock: DockId) => tabsIn(app(), dock).map(({ pill }) => pill)
const front = (dock: DockId) => frontOf(app(), dock)?.tab ?? null

beforeEach(() => {
  window.localStorage.clear()
  useAppStore.setState({
    activeRoute: "workspace",
    activeSessionId: "ses_model_picker",
    rightCollapsed: true,
    rightMode: "context",
    activeRightTab: "overview",
    activeDocPill: null,
    fullView: false,
    openDocTabs: [],
    ...readPlaces(),
  })
})
afterEach(cleanup)

describe("where panels are", () => {
  it("keeps all that is open, and one tab for each tool", () => {
    app().openRightTab("terminal")
    app().openRightTab("files")
    app().openCodeFile("src/a.ts")
    app().openDocPreview("markdown", "README.md", "/shop/README.md")
    for (let i = 0; i < 4; i++) app().openCodeFile(`src/${i}.ts`)
    app().openDocPreview("browser", "localhost:3000")
    app().openDocPreview("browser", "Browser")
    expect(names("right")).toEqual(["Terminal", "Files", "src/a.ts", "README.md", "src/0.ts", "src/1.ts", "src/2.ts", "src/3.ts", "Browser"])
    for (let i = 0; i < 40; i++) app().openCodeFile(`src/many/${i}.ts`)
    expect(names("right")).toHaveLength(30)
    expect(names("right")).toEqual(expect.arrayContaining(["Terminal", "Files", "Browser"]))
  })

  it("moves a panel, shows the next one in its old place, and opens it there again", () => {
    app().openRightTab("files")
    app().openRightTab("terminal")
    app().movePanel("terminal", "bottom")
    expect([front("right"), front("bottom")]).toEqual(["files", "terminal"])
    app().movePanel("files", "left")
    expect([front("left"), front("right")]).toEqual(["files", null])
    expect(app().rightCollapsed).toBe(true)

    app().closeDocTab("Terminal", "terminal")
    expect(front("bottom")).toBeNull()
    app().openRightTab("terminal")
    expect(front("bottom")).toBe("terminal")
    app().hideSideDock("bottom")
    expect(names("bottom")).toEqual(["Terminal"])

    app().setSideDockSize("bottom", 333.4)
    expect(readPlaces()).toMatchObject({ movedPanels: { terminal: "bottom", files: "left" }, sideDocks: { bottom: { size: 333, isOpen: false } } })
    app().movePanel("terminal", "right")
    expect(readPlaces().movedPanels).toEqual({ files: "left" })
  })

  it("tells a viewer which file it shows after the one in front was closed", () => {
    app().openDocPreview("markdown", "a.md", "/shop/a.md")
    app().openDocPreview("markdown", "b.md", "/shop/b.md")
    app().movePanel("markdown", "bottom")
    app().closeDocTab("b.md", "markdown")
    expect(app().activeMarkdownFilePath).toBe("/shop/a.md")
    expect(app().sideDocks.bottom.pill).toBe("a.md")
  })

  it("starts with the usual places when the saved ones are broken", () => {
    window.localStorage.setItem("rayu-panel-places", '{"moved":{"files":"moon"},"sizes":{"left":"x"}}')
    expect(readPlaces()).toMatchObject({ movedPanels: {}, sideDocks: { left: { size: 380 } } })
    window.localStorage.setItem("rayu-panel-places", "{")
    expect(dockOf(readPlaces(), "files")).toBe("right")
  })
})

describe("panels in the window", () => {
  const open = async (...tabs: Array<"terminal" | "files" | "diff">) => {
    await act(async () => void render(<App />))
    for (const tab of tabs) await act(async () => app().openRightTab(tab))
  }

  it("keeps the same terminal while other panels are in front, and when it moves", async () => {
    await open("terminal")
    const terminal = await screen.findByTestId("inspector-terminal-panel")
    fireEvent.click(within(terminal).getByRole("button", { name: "New terminal" }))
    await act(async () => app().openRightTab("files"))
    expect(await screen.findByTestId("inspector-files-panel")).toBeInTheDocument()
    expect(screen.getByTestId("live-panel-terminal")).toHaveClass("hidden")
    await act(async () => app().movePanel("terminal", "bottom"))
    expect(screen.getByTestId("live-panel-terminal")).not.toHaveClass("hidden")
    expect(screen.getByTestId("inspector-terminal-panel")).toBe(terminal)
    expect(within(terminal).getByText("Terminal 2")).toBeInTheDocument()
    expect(document.querySelector('[data-dock="bottom"] [data-panel-slot="terminal"]')).toBeInTheDocument()
  })

  it("moves by dragging a tab to a side", async () => {
    await open("files", "diff")
    const types: string[] = []
    const dataTransfer = { types, setData: (type: string) => types.push(type), effectAllowed: "", dropEffect: "" }
    const fire = (name: "dragStart" | "dragOver" | "drop", element: Element) => {
      const event = createEvent[name](element)
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
      fireEvent(element, event)
    }
    expect(screen.queryByTestId("panel-drop-zones")).toBeNull()
    fire("dragStart", document.querySelector('[data-panel-tab="diff"]')!)
    fire("dragOver", await screen.findByTestId("panel-drop-left"))
    expect(screen.getByTestId("panel-drop-zones")).toHaveTextContent("Left")
    fire("drop", screen.getByTestId("panel-drop-left"))
    expect([front("left"), front("right")]).toEqual(["diff", "files"])
    expect(screen.queryByTestId("panel-drop-zones")).toBeNull()
  })

  it("moves with the menu of a tab, and resizes with the keyboard", async () => {
    await open("files")
    fireEvent.contextMenu(document.querySelector('[data-panel-tab="files"]')!)
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to the bottom" }))
    await waitFor(() => expect(front("bottom")).toBe("files"))
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize the panels at the bottom" }), { key: "ArrowUp" })
    expect(app().sideDocks.bottom.size).toBe(304)
    fireEvent.click(screen.getByRole("button", { name: "Hide the panels at the bottom" }))
    expect(front("bottom")).toBeNull()
  })
})
