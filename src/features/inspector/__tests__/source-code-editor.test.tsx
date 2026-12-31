import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import * as fileTheme from "@/lib/file-icon-theme"
import { useAppStore } from "@/lib/app-store"
import { createQueryClient } from "@/lib/query-client"

import { SourceCodeEditor } from "../components/source-code-editor"
import type { InspectorCodeFile } from "../types"

function renderWithProviders(ui: React.ReactElement) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>
  )
}

const SAMPLE_TS_FILE: InspectorCodeFile = {
  pill: "app.ts",
  path: "src/app.ts",
  language: "typescript",
  startLine: 1,
  defaultLine: 1,
  lines: [
    'import { serve } from "./server"',
    "export async function start(port = 3000) {",
    '  return serve("localhost", port)',
    "}",
  ],
  revision: "rev_1",
}

describe("SourceCodeEditor live syntax-highlighted editing", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({ theme: "dark" })
  })

  it("does not tokenize the hidden editor behind the read-only preview", () => {
    const tokenize = vi.spyOn(fileTheme, "tokenizeCodeLine")
    renderWithProviders(
      <SourceCodeEditor fileKey="app.ts" file={SAMPLE_TS_FILE} renderReadOnlyView={() => <div />} />
    )
    expect(tokenize).not.toHaveBeenCalled()
  })

  it("renders a live syntax-highlighted code backdrop behind the transparent editable textarea", async () => {
    renderWithProviders(
      <SourceCodeEditor
        fileKey="app.ts"
        file={SAMPLE_TS_FILE}
        renderReadOnlyView={({ onStartEditing }) => (
          <button type="button" onClick={() => onStartEditing(1)}>
            Read-only body
          </button>
        )}
      />
    )

    fireEvent.click(screen.getByTestId("code-editor-edit-btn"))

    const textarea = screen.getByTestId("source-code-editor-textarea")
    const highlight = screen.getByTestId("source-code-editor-highlight")

    expect(textarea).toBeInTheDocument()
    expect(highlight).toBeInTheDocument()
    expect(textarea.className).toContain("text-transparent")
    expect(textarea.className).toContain("bg-transparent")

    // Verify immediate synchronous syntax tokens are rendered inside the editor backdrop
    const kwTokens = highlight.querySelectorAll(".text-code-kw")
    const strTokens = highlight.querySelectorAll(".text-code-str")
    const numTokens = highlight.querySelectorAll(".text-code-num")
    expect(kwTokens.length).toBeGreaterThan(0)
    expect(strTokens.length).toBeGreaterThan(0)
    expect(numTokens.length).toBeGreaterThan(0)

    // Typing new code updates the live syntax-highlighted layer immediately
    fireEvent.change(textarea, {
      target: {
        value: 'const greeting = "hello world"\n// comment line',
      },
    })
    expect(highlight).toHaveTextContent('const greeting = "hello world"')
    expect(highlight.querySelectorAll(".text-code-com").length).toBeGreaterThan(0)
    expect(screen.getByTestId("code-editor-unsaved-badge")).toHaveTextContent(
      "Unsaved"
    )

    // Verify async Shiki grammar pass applies full VS Code-grade token colors
    await waitFor(() => {
      const shikiColoredSpans = highlight.querySelectorAll('span[style*="color"]')
      expect(shikiColoredSpans.length).toBeGreaterThan(0)
    })
  })

  it("syncs scroll position between the editable textarea and the syntax-highlighted layer", () => {
    renderWithProviders(
      <SourceCodeEditor
        fileKey="app.ts"
        file={SAMPLE_TS_FILE}
        renderReadOnlyView={() => <div>Read-only</div>}
      />
    )

    fireEvent.click(screen.getByTestId("code-editor-edit-btn"))
    const textarea = screen.getByTestId(
      "source-code-editor-textarea"
    ) as HTMLTextAreaElement
    const highlight = screen.getByTestId(
      "source-code-editor-highlight"
    ) as HTMLPreElement

    textarea.scrollTop = 120
    textarea.scrollLeft = 48
    fireEvent.scroll(textarea)

    expect(highlight.scrollTop).toBe(120)
    expect(highlight.scrollLeft).toBe(48)
  })

  it("shows an accurate >2 MB truncation banner and notebook preview switch for oversized .ipynb files", () => {
    const truncatedNotebook: InspectorCodeFile = {
      pill: "model.ipynb",
      path: "notebooks/model.ipynb",
      language: "json",
      startLine: 1,
      defaultLine: 1,
      lines: ['{"nbformat": 4}'],
      sizeBytes: 3_500_000,
      truncated: true,
    }

    renderWithProviders(
      <SourceCodeEditor
        fileKey="notebooks/model.ipynb"
        file={truncatedNotebook}
        renderReadOnlyView={() => <div>Read-only body</div>}
      />
    )

    expect(screen.getByTestId("code-editor-edit-btn")).toBeDisabled()
    const banner = screen.getByTestId("code-editor-truncated-banner")
    expect(banner).toHaveTextContent("Showing first 2 MB of 3.34 MB file")

    fireEvent.click(screen.getByTestId("code-editor-open-notebook-btn"))
    expect(useAppStore.getState().activeRightTab).toBe("notebook")
    expect(useAppStore.getState().activeNotebookFilePath).toBe(
      "notebooks/model.ipynb"
    )
  })
})
