import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import type * as Highlighter from "@/lib/shiki-highlighter"
import { highlightCodeLines } from "@/lib/shiki-highlighter"
import { DiffPanel } from "../components/diff-panel"

vi.mock("@/lib/shiki-highlighter", async (original) => ({
  ...await original<typeof Highlighter>(),
  highlightCodeLines: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function panel(content: string[]) {
  const lines = content.map((text, i) => ({
    content: text, type: "add" as const, mark: "+" as const, lineNumber: i + 1,
  }))
  return <TooltipProvider>
    <DiffPanel mode="unified" file={{ id: "a", path: "a.ts", additions: lines.length,
      deletions: 0, ownerBadge: "", hint: "", lines }}
      onReview={vi.fn()} onToggleStage={vi.fn()} onOpenInVSCode={vi.fn()} />
  </TooltipProvider>
}

it("never displays previous text when a diff changes without changing length", async () => {
  vi.mocked(highlightCodeLines).mockResolvedValueOnce([[{ content: "old text" }]])
    .mockImplementation(() => new Promise(() => {}))
  const view = render(panel(["old text"]))
  await screen.findByText("old text")
  view.rerender(panel(['new text"']))
  expect(screen.getByTestId("diff-body-unified").textContent).toContain('new text"')
})

it("keeps large diffs readable without per-token DOM or Shiki work", () => {
  vi.mocked(highlightCodeLines).mockImplementation(() => new Promise(() => {}))
  const lines = Array.from({ length: 1200 }, (_, i) => 'const x = foo(' + i + ') + bar(42)')
  render(panel(lines))
  const body = screen.getByTestId("diff-body-unified")
  expect(body.textContent).toContain(lines[1199])
  expect(body.querySelectorAll("*").length).toBeLessThanOrEqual(lines.length * 4)
  expect(highlightCodeLines).not.toHaveBeenCalled()
})
