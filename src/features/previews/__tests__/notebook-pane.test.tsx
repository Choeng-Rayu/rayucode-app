import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { processHarnessFrame } from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import { openFileInPreview } from "@/lib/file-preview-router"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import { NotebookPane } from "../components/notebook-pane"
import {
  buildSafeNotebookImageUrl,
  parseJupyterNotebook,
  sanitizeNotebookHtml,
  stripAnsiCodes,
} from "../utils/notebook-parser"

function renderWithProviders(ui: React.ReactElement) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>
  )
}

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

const SAMPLE_NOTEBOOK_JSON = JSON.stringify(
  {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: "Python 3 (ipykernel)",
        language: "python",
        name: "python3",
      },
      language_info: {
        name: "python",
      },
    },
    cells: [
      {
        id: "c1",
        cell_type: "markdown",
        metadata: {},
        source: ["# Experiment Summary\n", "\n", "Loss converged cleanly."],
      },
      {
        id: "c2",
        cell_type: "code",
        execution_count: 1,
        metadata: {},
        source: ["import pandas as pd\n", "print('epoch 1: loss=0.12')"],
        outputs: [
          {
            output_type: "stream",
            name: "stdout",
            text: ["\u001b[32mepoch 1: loss=0.12\u001b[0m\n"],
          },
          {
            output_type: "display_data",
            metadata: {},
            data: {
              "image/png": TINY_PNG_B64,
              "text/plain": ["<Figure size 640x480>"],
            },
          },
          {
            output_type: "execute_result",
            execution_count: 1,
            metadata: {},
            data: {
              "text/html": [
                '<div><table><thead><tr><th>metric</th><th>value</th></tr></thead><tbody><tr><td>acc</td><td>0.98</td></tr></tbody></table><script>alert("xss")</script></div>',
              ],
              "text/plain": ["metric  value\nacc     0.98"],
            },
          },
        ],
      },
      {
        id: "c3",
        cell_type: "code",
        execution_count: 2,
        metadata: {},
        source: ["raise ValueError('bad batch')"],
        outputs: [
          {
            output_type: "error",
            ename: "ValueError",
            evalue: "bad batch",
            traceback: [
              "\u001b[31mValueError\u001b[0m: bad batch",
              "  File <cell>, line 1",
            ],
          },
        ],
      },
    ],
  },
  null,
  2
)

describe("Jupyter notebook parser & NotebookPane viewer", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      theme: "dark",
      accent: "green",
      activeWorkspacePath: "/workspace",
      rightCollapsed: true,
      rightMode: "context",
      activeRightTab: "overview",
      activeDocPill: null,
      openDocTabs: [],
      activeNotebookFilePath: null,
      activeCodeFile: null,
    })
  })

  it("strips ANSI escape sequences, validates safe image data URIs, and sanitizes HTML outputs", () => {
    expect(stripAnsiCodes("\u001b[1;31mError:\u001b[0m failed")).toBe(
      "Error: failed"
    )

    expect(buildSafeNotebookImageUrl("image/png", TINY_PNG_B64)).toBe(
      `data:image/png;base64,${TINY_PNG_B64}`
    )
    expect(buildSafeNotebookImageUrl("image/png", "not!valid!b64")).toBeNull()
    expect(
      buildSafeNotebookImageUrl("image/svg+xml", "<svg><circle r='5'/></svg>")
    ).toMatch(/^data:image\/svg\+xml;base64,/)

    const sanitized = sanitizeNotebookHtml(
      '<table onclick="evil()"><tr><th>Col</th><td>Val</td></tr></table><script>window.pwn=1</script><a href="javascript:alert(1)">bad</a><a href="https://rayucode.com">good</a><iframe src="https://evil.example"></iframe>'
    )
    expect(sanitized).toContain("<table>")
    expect(sanitized).toContain("<th>Col</th>")
    expect(sanitized).toContain("<td>Val</td>")
    expect(sanitized).toContain('href="https://rayucode.com"')
    expect(sanitized).not.toContain("<script")
    expect(sanitized).not.toContain("onclick")
    expect(sanitized).not.toContain("javascript:")
    expect(sanitized).not.toContain("<iframe")
  })

  it("parses nbformat v3 worksheets and headings cleanly", () => {
    const v3Json = JSON.stringify({
      nbformat: 3,
      nbformat_minor: 0,
      metadata: { name: "legacy" },
      worksheets: [
        {
          cells: [
            { cell_type: "heading", level: 2, source: ["Legacy Title"] },
            {
              cell_type: "code",
              input: ["1 + 1"],
              prompt_number: 7,
              outputs: [{ output_type: "pyout", prompt_number: 7, text: ["2"] }],
            },
          ],
        },
      ],
    })
    const parsed = parseJupyterNotebook(v3Json)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.notebook.nbformat).toBe(3)
    expect(parsed.notebook.cells).toHaveLength(2)
    expect(parsed.notebook.cells[0]?.cellType).toBe("markdown")
    expect(parsed.notebook.cells[0]?.source).toBe("## Legacy Title")
    expect(parsed.notebook.cells[1]?.executionCount).toBe(7)
    expect(parsed.notebook.cells[1]?.outputs[0]).toEqual({
      kind: "text",
      text: "2",
      executionCount: 7,
    })
  })

  it("requests up to 25 MB and renders markdown, code, plots, sanitized tables, and error tracebacks", async () => {
    const getCodeFileSpy = vi
      .spyOn(ipcClient.inspector, "getCodeFile")
      .mockResolvedValue({
        pill: "experiment.ipynb",
        path: "notebooks/experiment.ipynb",
        language: "json",
        startLine: 1,
        lines: SAMPLE_NOTEBOOK_JSON.split("\n"),
        sizeBytes: 420_000,
        truncated: false,
        isBinary: false,
      })

    openFileInPreview("notebooks/experiment.ipynb")
    expect(useAppStore.getState().activeRightTab).toBe("notebook")
    expect(useAppStore.getState().activeNotebookFilePath).toBe(
      "notebooks/experiment.ipynb"
    )

    renderWithProviders(<NotebookPane />)

    await waitFor(() => {
      expect(screen.getByTestId("notebook-file-name")).toHaveTextContent(
        "experiment.ipynb"
      )
    })

    expect(getCodeFileSpy).toHaveBeenCalledWith("notebooks/experiment.ipynb", {
      maxBytes: 25 * 1024 * 1024,
    })
    expect(screen.getByTestId("notebook-kernel-badge")).toHaveTextContent(
      "Python 3 (ipykernel)"
    )

    // Markdown cell rendered
    expect(screen.getByTestId("notebook-cell-markdown-0")).toHaveTextContent(
      "Experiment Summary"
    )
    // Code cell + ANSI-stripped stream output + image plot + sanitized HTML table
    expect(screen.getByTestId("notebook-cell-code-1")).toHaveTextContent(
      "In [1]"
    )
    expect(screen.getByTestId("notebook-output-stream-stdout")).toHaveTextContent(
      "epoch 1: loss=0.12"
    )
    const img = screen
      .getByTestId("notebook-output-image")
      .querySelector("img")
    expect(img).toHaveAttribute("src", `data:image/png;base64,${TINY_PNG_B64}`)

    const htmlOut = screen.getByTestId("notebook-output-html")
    expect(htmlOut).toHaveTextContent("acc")
    expect(htmlOut.querySelector("script")).toBeNull()

    // Error output
    expect(screen.getByTestId("notebook-output-error")).toHaveTextContent(
      "ValueError: bad batch"
    )

    // Toggle outputs hidden
    fireEvent.click(screen.getByTestId("notebook-toggle-outputs-btn"))
    expect(screen.queryByTestId("notebook-output-image")).not.toBeInTheDocument()

    // Filter cells
    fireEvent.change(screen.getByTestId("notebook-search-input"), {
      target: { value: "ValueError" },
    })
    expect(screen.queryByTestId("notebook-cell-markdown-0")).not.toBeInTheDocument()
    expect(screen.getByTestId("notebook-cell-code-2")).toBeInTheDocument()
  })

  it("shows a clear notice with VS Code handoff when a notebook exceeds the 25 MB preview cap", async () => {
    vi.spyOn(ipcClient.inspector, "getCodeFile").mockResolvedValue({
      pill: "huge.ipynb",
      path: "notebooks/huge.ipynb",
      language: "json",
      startLine: 1,
      lines: ['{"nbformat": 4, "cells": ['],
      sizeBytes: 34 * 1024 * 1024,
      truncated: true,
      isBinary: false,
    })
    const openVsCodeSpy = vi
      .spyOn(ipcClient.native, "openInVSCode")
      .mockResolvedValue({ ok: true })

    openFileInPreview("notebooks/huge.ipynb")
    renderWithProviders(<NotebookPane />)

    const notice = await screen.findByTestId("notebook-truncated-notice")
    expect(notice).toHaveTextContent("exceeds 25 MB inline preview limit")
    expect(notice).toHaveTextContent("34.0 MB")

    fireEvent.click(screen.getByTestId("notebook-open-vscode-btn"))
    await waitFor(() => {
      expect(openVsCodeSpy).toHaveBeenCalledWith("notebooks/huge.ipynb", 1)
    })
  })

  it("invalidates notebook-pane query on file_changes_state edits and when undoing the last notebook edit", () => {
    const queryClient = createQueryClient()
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries")

    // 1. Editing an .ipynb invalidates notebook-pane even if pane is not active yet
    useAppStore.setState({ activeNotebookFilePath: "" })
    processHarnessFrame(
      {
        ev: "file_changes_state",
        session_id: "sess_nb_live",
        snapshot: {
          session_id: "sess_nb_live",
          files: [
            {
              path: "/workspace/notebooks/analysis.ipynb",
              display_path: "notebooks/analysis.ipynb",
              kind: "modified",
              status: "pending",
              additions: 2,
              deletions: 1,
              edit_count: 1,
              undoable: true,
            },
          ],
          can_redo: false,
        },
      },
      queryClient,
      "sess_nb_live"
    )
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["notebook-pane"] })

    // 2. Non-notebook edit with NotebookPane closed does NOT invalidate notebook-pane
    invalidateSpy.mockClear()
    processHarnessFrame(
      {
        ev: "file_changes_state",
        session_id: "sess_nb_live",
        snapshot: {
          session_id: "sess_nb_live",
          files: [
            {
              path: "/workspace/src/main.rs",
              display_path: "src/main.rs",
              kind: "modified",
              status: "pending",
              additions: 1,
              deletions: 0,
              edit_count: 1,
              undoable: true,
            },
          ],
          can_redo: false,
        },
      },
      queryClient,
      "sess_nb_live"
    )
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: ["notebook-pane"],
    })

    // 3. Undoing the only .ipynb edit produces an empty snapshot; open NotebookPane must still refresh
    invalidateSpy.mockClear()
    useAppStore.setState({ activeNotebookFilePath: "notebooks/analysis.ipynb" })
    processHarnessFrame(
      {
        ev: "file_changes_state",
        session_id: "sess_nb_live",
        snapshot: {
          session_id: "sess_nb_live",
          files: [],
          can_redo: true,
        },
      },
      queryClient,
      "sess_nb_live"
    )
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["notebook-pane"] })
  })
})
