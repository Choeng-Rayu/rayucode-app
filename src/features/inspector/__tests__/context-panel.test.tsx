import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { CodeViewer } from "../components/code-viewer"
import { FilesTabPanel } from "../components/files-tab-panel"
import { TerminalPanel } from "../components/terminal-panel"
import { ContextPanel, InspectorSidebar } from "../index"

function renderWithProviders(ui: React.ReactElement) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>
  )
}

describe("Inspector feature (ContextPanel, CodeViewer, TerminalPanel, InspectorSidebar)", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      theme: "dark",
      accent: "green",
      activeRoute: "workspace",
      activeSessionId: "ses_retire_cache",
      leftCollapsed: false,
      rightCollapsed: false,
      rightMode: "context",
      activeRightTab: "overview",
      activeDocPill: null,
      activeCodeFile: "lookup.rs",
      activeCodeLine: 21,
      fullView: false,
    })
  })

  it("expands and collapses inline token breakdowns for all 5 dotted-underline rows", async () => {
    renderWithProviders(<ContextPanel />)

    await screen.findByText("3% used")
    expect(screen.getByText("28K / 1M")).toBeInTheDocument()

    const dottedRows: Array<{
      label: string
      breakdownTestId: string
      expectedItem: string
    }> = [
      {
        label: "MCP tools",
        breakdownTestId: "ctx-breakdown-mcp-tools",
        expectedItem: "rayu-core-mcp (18 tools)",
      },
      {
        label: "Skills",
        breakdownTestId: "ctx-breakdown-skills",
        expectedItem: "superpowers:subagent-driven-development",
      },
      {
        label: "Memory files",
        breakdownTestId: "ctx-breakdown-memory-files",
        expectedItem: "CLAUDE.md",
      },
      {
        label: "MCP server instructions",
        breakdownTestId: "ctx-breakdown-mcp-instructions",
        expectedItem: "rayu-core-mcp",
      },
      {
        label: "Custom agents",
        breakdownTestId: "ctx-breakdown-custom-agents",
        expectedItem: "coordinator · Claude Opus 5.5",
      },
    ]

    for (const row of dottedRows) {
      const trigger = screen.getByRole("button", { name: row.label })
      expect(trigger).toHaveAttribute("aria-expanded", "false")
      expect(
        screen.queryByTestId(row.breakdownTestId)
      ).not.toBeInTheDocument()

      fireEvent.click(trigger)
      expect(trigger).toHaveAttribute("aria-expanded", "true")
      const breakdown = screen.getByTestId(row.breakdownTestId)
      expect(breakdown).toBeInTheDocument()
      expect(within(breakdown).getByText(row.expectedItem)).toBeInTheDocument()

      fireEvent.click(trigger)
      expect(trigger).toHaveAttribute("aria-expanded", "false")
      expect(
        screen.queryByTestId(row.breakdownTestId)
      ).not.toBeInTheDocument()
    }

    // Bottom expandable disclosure rows
    const mcpDisclosure = screen.getByRole("button", { name: /MCP tools \(18\)/i })
    expect(mcpDisclosure).toHaveAttribute("aria-expanded", "false")
    fireEvent.click(mcpDisclosure)
    expect(mcpDisclosure).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("rayu-core-mcp · 18 tools")).toBeInTheDocument()
    fireEvent.click(mcpDisclosure)
    expect(mcpDisclosure).toHaveAttribute("aria-expanded", "false")
  })

  it("toggles Connectors Show more and Show less for secondary connectors", async () => {
    renderWithProviders(<ContextPanel />)

    await screen.findByText("GitHub")
    expect(screen.getByText("Linear")).toBeInTheDocument()
    expect(screen.getByText("Slack")).toBeInTheDocument()

    expect(screen.queryByText("Google Drive")).not.toBeInTheDocument()
    expect(screen.queryByText("Notion")).not.toBeInTheDocument()
    expect(screen.queryByText("Sentry")).not.toBeInTheDocument()

    const showMoreBtn = screen.getByRole("button", { name: "Show more" })
    fireEvent.click(showMoreBtn)

    expect(screen.getByText("Google Drive")).toBeInTheDocument()
    expect(screen.getByText("Notion")).toBeInTheDocument()
    expect(screen.getByText("Sentry")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Show less" })
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Show less" }))
    expect(screen.queryByText("Google Drive")).not.toBeInTheDocument()
    expect(screen.queryByText("Notion")).not.toBeInTheDocument()
    expect(screen.queryByText("Sentry")).not.toBeInTheDocument()
  })

  it("wires Environment settings gear, Outputs preview links, and Changes Inspect action", async () => {
    renderWithProviders(<ContextPanel />)

    await screen.findByText("Local · macOS Sequoia (M4 Max)")

    fireEvent.click(
      screen.getByRole("button", { name: "Environment settings" })
    )
    expect(useAppStore.getState().activeRoute).toBe("settings")

    fireEvent.click(
      screen.getByRole("button", { name: "Q4-Token-Cost-Model.xlsx" })
    )
    expect(useAppStore.getState().rightMode).toBe("document")
    expect(useAppStore.getState().activeRightTab).toBe("excel")
    expect(useAppStore.getState().activeDocPill).toBe(
      "Q4-Token-Cost-Model.xlsx"
    )

    fireEvent.click(screen.getByRole("button", { name: "Inspect" }))
    expect(useAppStore.getState().activeRightTab).toBe("code")
    expect(useAppStore.getState().activeCodeFile).toBe("lookup.rs")
    expect(useAppStore.getState().activeCodeLine).toBe(21)
  })

  it("highlights activeCodeLine (line 21 of lookup.rs) and switches file tabs in CodeViewer", async () => {
    renderWithProviders(<CodeViewer />)

    const pathEl = await screen.findByTestId("code-viewer-path")
    expect(pathEl).toHaveTextContent(
      "crates/rayucode-core/src/session/lookup.rs"
    )

    const line21 = document.querySelector('[data-line-number="21"]')
    expect(line21).not.toBeNull()
    expect(line21).toHaveAttribute("data-highlighted", "true")
    expect(line21).toHaveClass("border-l-brand", "bg-brand-softer")

    const storeTab = screen.getByRole("tab", { name: "store.rs" })
    fireEvent.click(storeTab)

    await waitFor(() => {
      expect(screen.getByTestId("code-viewer-path")).toHaveTextContent(
        "crates/rayucode-core/src/shard/store.rs"
      )
    })
    expect(useAppStore.getState().activeCodeFile).toBe("store.rs")
    expect(useAppStore.getState().activeCodeLine).toBe(15)

    const line15 = document.querySelector('[data-line-number="15"]')
    expect(line15).not.toBeNull()
    expect(line15).toHaveAttribute("data-highlighted", "true")

    const cacheTab = screen.getByRole("tab", { name: "cache.rs" })
    fireEvent.click(cacheTab)

    await waitFor(() => {
      expect(screen.getByTestId("code-viewer-path")).toHaveTextContent(
        "crates/rayucode-core/src/session/cache.rs"
      )
    })
    expect(useAppStore.getState().activeCodeFile).toBe("cache.rs")
    expect(useAppStore.getState().activeCodeLine).toBe(5)
  })

  it("runs interactive commands and clears output in TerminalPanel", async () => {
    renderWithProviders(<TerminalPanel />)

    await screen.findByText("rayu daemon")
    const input = screen.getByRole("textbox", {
      name: "Terminal command input",
    })
    fireEvent.change(input, { target: { value: "git status" } })
    fireEvent.submit(input.closest("form")!)

    await screen.findByText(/crates\/rayucode-core\/src\/session\/lookup\.rs/)

    fireEvent.click(screen.getByRole("button", { name: "Clear terminal" }))
    expect(
      screen.getByText(/Terminal cleared\. Type a command below/i)
    ).toBeInTheDocument()
  })

  it("switches InspectorSidebar cleanly across context, code, diff, files, and previewFallback", async () => {
    renderWithProviders(
      <InspectorSidebar
        previewFallback={(tab) => (
          <div data-testid={`custom-preview-${tab}`}>Preview: {tab}</div>
        )}
      />
    )

    await screen.findByText("3% used")

    await act(async () => {
      useAppStore.getState().openCodeFile("lookup.rs", 21)
    })
    await screen.findByTestId("inspector-code-viewer")

    await act(async () => {
      useAppStore.getState().openRightTab("diff")
    })
    const diffPanel = await screen.findByTestId("inspector-diff-panel")
    expect(within(diffPanel).getByText("Changed files")).toBeInTheDocument()
    expect(within(diffPanel).getByText("Commit changes")).toBeInTheDocument()

    // Open inline Commit changes drawer in diff panel
    fireEvent.click(within(diffPanel).getByRole("button", { name: /Commit changes/i }))
    expect(
      within(diffPanel).getByRole("textbox", { name: "Commit message" })
    ).toBeInTheDocument()

    await act(async () => {
      useAppStore.getState().openRightTab("files")
    })
    await screen.findByTestId("inspector-files-panel")

    await act(async () => {
      useAppStore.getState().openDocPreview("excel", "Q4-Token-Cost-Model.xlsx")
    })
    await screen.findByTestId("custom-preview-excel")
  })

  it("displays session-scoped live token usage in ContextPanel instead of hardcoded placeholder percentages", async () => {
    const store = useAppStore.getState() as unknown as {
      setSessionTokenUsage?: (
        sessionId: string,
        usage: {
          input: number
          output: number
          cacheRead: number
          cacheCreation: number
          effectiveBudget: number | null
        }
      ) => void
    }
    expect(typeof store.setSessionTokenUsage).toBe("function")
    store.setSessionTokenUsage!("ses_retire_cache", {
      input: 20_000,
      output: 5_000,
      cacheRead: 25_000,
      cacheCreation: 0,
      effectiveBudget: 200_000,
    })

    renderWithProviders(<ContextPanel />)

    await screen.findByText("23% used")
    expect(screen.getByText("45K / 200K")).toBeInTheDocument()
  })

  it("allows editing and saving source files directly in FilesTabPanel and handles conflict recovery", async () => {
    const rev1 = "rev_initial_111"
    const rev2 = "rev_saved_222"
    vi.spyOn(ipcClient.inspector, "getCodeFile").mockResolvedValue({
      pill: "app.ts",
      path: "src/app.ts",
      language: "typescript",
      startLine: 1,
      lines: ["export const greeting = 'hello'"],
      isBinary: false,
      truncated: false,
      revision: rev1,
    })
    const saveSpy = vi
      .spyOn(ipcClient.inspector, "saveCodeFile")
      .mockResolvedValueOnce({
        ok: false,
        conflict: true,
        currentRevision: "rev_external",
        error: "File changed on disk since you opened it.",
      })
      .mockResolvedValueOnce({
        ok: true,
        file: {
          pill: "app.ts",
          path: "src/app.ts",
          language: "typescript",
          startLine: 1,
          lines: ["export const greeting = 'updated'"],
          isBinary: false,
          truncated: false,
          revision: rev2,
        },
      })

    useAppStore.setState({ openFilesActiveFile: "src/app.ts" })
    renderWithProviders(<FilesTabPanel />)

    const editBtn = await screen.findByTestId("code-editor-edit-btn")
    fireEvent.click(editBtn)

    const editor = await screen.findByTestId("source-code-editor-textarea")
    fireEvent.change(editor, {
      target: { value: "export const greeting = 'updated'" },
    })
    expect(screen.getByTestId("code-editor-unsaved-badge")).toBeInTheDocument()

    // First save hits conflict -> shows conflict banner with Overwrite/Reload
    fireEvent.keyDown(editor, { key: "s", ctrlKey: true })
    await screen.findByTestId("code-editor-conflict-banner")
    expect(saveSpy).toHaveBeenCalledWith(
      "src/app.ts",
      "export const greeting = 'updated'",
      { expectedRevision: rev1, force: false }
    )

    // Clicking Overwrite forces save and clears both conflict and unsaved badges
    fireEvent.click(screen.getByTestId("code-editor-overwrite-btn"))
    await waitFor(() => {
      expect(
        screen.queryByTestId("code-editor-conflict-banner")
      ).not.toBeInTheDocument()
      expect(
        screen.queryByTestId("code-editor-unsaved-badge")
      ).not.toBeInTheDocument()
    })
    expect(saveSpy).toHaveBeenLastCalledWith(
      "src/app.ts",
      "export const greeting = 'updated'",
      { expectedRevision: undefined, force: true }
    )
  })

  it("supports direct editing in CodeViewer and disables editing on binary or truncated files", async () => {
    vi.spyOn(ipcClient.inspector, "getCodeFile").mockResolvedValueOnce({
      pill: "image.bin",
      path: "assets/image.bin",
      language: "text",
      startLine: 1,
      lines: ["[Binary file — preview unavailable]"],
      isBinary: true,
      truncated: false,
    })

    useAppStore.setState({ activeCodeFile: "assets/image.bin" })
    const { unmount } = renderWithProviders(<CodeViewer />)
    const binaryEditBtn = await screen.findByTestId("code-editor-edit-btn")
    expect(binaryEditBtn).toBeDisabled()
    unmount()

    vi.spyOn(ipcClient.inspector, "getCodeFile").mockResolvedValueOnce({
      pill: "lookup.rs",
      path: "crates/rayucode-core/src/session/lookup.rs",
      language: "rust",
      startLine: 1,
      lines: ["pub fn find() -> bool { true }"],
      isBinary: false,
      truncated: false,
      revision: "rev_rs_1",
    })
    const saveSpy = vi
      .spyOn(ipcClient.inspector, "saveCodeFile")
      .mockResolvedValueOnce({
        ok: true,
        file: {
          pill: "lookup.rs",
          path: "crates/rayucode-core/src/session/lookup.rs",
          language: "rust",
          startLine: 1,
          lines: ["pub fn find() -> bool { false }"],
          isBinary: false,
          truncated: false,
          revision: "rev_rs_2",
        },
      })

    useAppStore.setState({ activeCodeFile: "lookup.rs", activeCodeLine: 1 })
    renderWithProviders(<CodeViewer />)

    fireEvent.click(await screen.findByTestId("code-editor-edit-btn"))
    const textarea = await screen.findByTestId("source-code-editor-textarea")
    fireEvent.change(textarea, {
      target: { value: "pub fn find() -> bool { false }" },
    })
    fireEvent.click(screen.getByTestId("code-editor-save-btn"))

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledWith(
        "crates/rayucode-core/src/session/lookup.rs",
        "pub fn find() -> bool { false }",
        { expectedRevision: "rev_rs_1", force: false }
      )
    })
  })
})
