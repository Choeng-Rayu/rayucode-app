import * as React from "react"
import { renderSafeMarkdown } from "@rayu-dev/rayucode-ui"
import { useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  List,
  Loader2,
  Pencil,
  RotateCw,
  Search,
  Terminal,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useHighlightedCodeLines } from "@/features/inspector"
import { useAppStore, type ThemeMode } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { pillInFront } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

import { formatByteSize } from "../utils/media-format"
import {
  parseJupyterNotebook,
  type NotebookOutputItem,
  type ParsedNotebookCell,
} from "../utils/notebook-parser"

const NOTEBOOK_MAX_BYTES = 25 * 1024 * 1024
const RAW_JSON_PREVIEW_LIMIT = 300_000
const INITIAL_VISIBLE_CELLS = 60
const OUTPUT_COLLAPSE_LINES = 30
const OUTPUT_COLLAPSE_CHARS = 4_000

export interface NotebookPaneProps {
  className?: string
}

type CellTypeFilter = "all" | "code" | "markdown"

function renderMarkdownSafely(source: string): string {
  try {
    return renderSafeMarkdown(source)
  } catch {
    return `<p>${source
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")}</p>`
  }
}

function cellMatchesFilter(
  cell: ParsedNotebookCell,
  typeFilter: CellTypeFilter,
  query: string
): boolean {
  if (typeFilter === "code" && cell.cellType !== "code") return false
  if (typeFilter === "markdown" && cell.cellType !== "markdown") return false
  if (!query) return true
  if (cell.source.toLowerCase().includes(query)) return true
  return cell.outputs.some((out) => {
    if (out.kind === "stream") return out.text.toLowerCase().includes(query)
    if (out.kind === "text") return out.text.toLowerCase().includes(query)
    if (out.kind === "markdown") return out.markdown.toLowerCase().includes(query)
    if (out.kind === "json") return out.prettyJson.toLowerCase().includes(query)
    if (out.kind === "html") return out.plainFallback.toLowerCase().includes(query)
    if (out.kind === "error") {
      return (
        out.ename.toLowerCase().includes(query) ||
        out.evalue.toLowerCase().includes(query) ||
        out.traceback.toLowerCase().includes(query)
      )
    }
    return false
  })
}

function CollapsibleTextBlock({
  text,
  tone = "plain",
  testId,
}: {
  text: string
  tone?: "plain" | "stderr" | "error"
  testId?: string
}) {
  const [expanded, setExpanded] = React.useState(false)
  const lines = React.useMemo(() => text.split("\n"), [text])
  const needsClamp =
    lines.length > OUTPUT_COLLAPSE_LINES || text.length > OUTPUT_COLLAPSE_CHARS

  const displayed = React.useMemo(() => {
    if (!needsClamp || expanded) return text
    const slicedLines = lines.slice(0, OUTPUT_COLLAPSE_LINES).join("\n")
    return slicedLines.length > OUTPUT_COLLAPSE_CHARS
      ? `${slicedLines.slice(0, OUTPUT_COLLAPSE_CHARS)}\n...`
      : slicedLines
  }, [expanded, lines, needsClamp, text])

  return (
    <div
      data-testid={testId}
      className={cn(
        "rounded-md border px-3 py-2 font-mono text-[11.5px] leading-[1.55]",
        tone === "error" || tone === "stderr"
          ? "border-danger/30 bg-danger-soft text-danger"
          : "border-hairline-soft bg-inset text-body"
      )}
    >
      <pre className="m-0 overflow-x-auto whitespace-pre-wrap break-words">
        {displayed}
      </pre>
      {needsClamp ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-brand-text hover:underline"
        >
          {expanded
            ? "Show less"
            : `Show full output (${lines.length} lines)`}
        </button>
      ) : null}
    </div>
  )
}

function NotebookOutputBlock({ output }: { output: NotebookOutputItem }) {
  switch (output.kind) {
    case "stream":
      return (
        <div className="space-y-1">
          {output.streamName === "stderr" ? (
            <div className="inline-flex items-center gap-1 font-mono text-[10px] tracking-wide text-danger uppercase">
              <Terminal className="size-2.5" aria-hidden="true" />
              <span>stderr</span>
            </div>
          ) : null}
          <CollapsibleTextBlock
            text={output.text}
            tone={output.streamName === "stderr" ? "stderr" : "plain"}
            testId={`notebook-output-stream-${output.streamName}`}
          />
        </div>
      )

    case "image":
      return (
        <div
          data-testid="notebook-output-image"
          className="overflow-x-auto rounded-lg border border-hairline bg-canvas p-2.5"
        >
          <img
            src={output.dataUrl}
            alt="Notebook cell output"
            className="max-h-[520px] max-w-full rounded object-contain"
          />
        </div>
      )

    case "html":
      return (
        <div
          data-testid="notebook-output-html"
          className="overflow-x-auto rounded-lg border border-hairline-soft bg-inset px-3 py-2.5 text-xs text-body [&_a]:text-brand-text [&_a]:underline [&_code]:rounded [&_code]:bg-active [&_code]:px-1 [&_code]:font-mono [&_table]:w-full [&_table]:border-collapse [&_table]:font-mono [&_table]:text-[11.5px] [&_td]:border [&_td]:border-hairline-soft [&_td]:px-2 [&_td]:py-1 [&_td]:text-left [&_th]:border [&_th]:border-hairline [&_th]:bg-pane [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold [&_th]:text-ink"
          dangerouslySetInnerHTML={{ __html: output.sanitizedHtml }}
        />
      )

    case "markdown":
      return (
        <div
          data-testid="notebook-output-markdown"
          className="rayu-markdown rounded-lg border border-hairline-soft bg-pane px-3.5 py-2.5 text-[13px] leading-[1.6] text-body"
          dangerouslySetInnerHTML={{
            __html: renderMarkdownSafely(output.markdown),
          }}
        />
      )

    case "json":
      return (
        <CollapsibleTextBlock
          text={output.prettyJson}
          tone="plain"
          testId="notebook-output-json"
        />
      )

    case "text":
      return (
        <CollapsibleTextBlock
          text={output.text}
          tone="plain"
          testId="notebook-output-text"
        />
      )

    case "error":
      return (
        <div
          data-testid="notebook-output-error"
          className="space-y-1.5 rounded-lg border border-danger/35 bg-danger-soft px-3 py-2.5"
        >
          <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-danger">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {output.ename}
              {output.evalue ? `: ${output.evalue}` : ""}
            </span>
          </div>
          {output.traceback ? (
            <CollapsibleTextBlock text={output.traceback} tone="error" />
          ) : null}
        </div>
      )
  }
}

function NotebookCodeCellCard({
  cell,
  language,
  theme,
  showOutputs,
}: {
  cell: ParsedNotebookCell
  language: string
  theme: ThemeMode
  showOutputs: boolean
}) {
  const [copied, setCopied] = React.useState(false)
  const [outputsExpanded, setOutputsExpanded] = React.useState(true)
  const codeLines = React.useMemo(
    () => (cell.source.length > 0 ? cell.source.split("\n") : [""]),
    [cell.source]
  )
  const highlightedLines = useHighlightedCodeLines(codeLines, language, theme)

  const execBadge =
    cell.executionCount !== null ? `In [${cell.executionCount}]` : "In [ ]"

  const handleCopyCode = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cell.source)
      }
      setCopied(true)
      toast("Copied cell code")
      window.setTimeout(() => setCopied(false), 1400)
    } catch {
      toast.error("Clipboard access unavailable")
    }
  }

  return (
    <section
      data-testid={`notebook-cell-code-${cell.index}`}
      aria-label={`Code cell ${cell.index + 1}`}
      className="overflow-hidden rounded-xl border border-hairline bg-pane"
    >
      {/* Cell Header */}
      <div className="flex h-7 items-center justify-between gap-2 border-b border-hairline-soft bg-chrome/60 px-3 font-mono text-[10.5px] text-muted-ink select-none">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-brand-text tabular-nums">
            {execBadge}
          </span>
          <span className="uppercase">{language}</span>
        </div>
        <div className="flex items-center gap-1">
          {cell.outputs.length > 0 && showOutputs ? (
            <button
              type="button"
              onClick={() => setOutputsExpanded((prev) => !prev)}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              {outputsExpanded ? (
                <ChevronDown className="size-3" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-3" aria-hidden="true" />
              )}
              <span>
                {cell.outputs.length}{" "}
                {cell.outputs.length === 1 ? "output" : "outputs"}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            aria-label={`Copy code cell ${cell.index + 1}`}
            onClick={() => void handleCopyCode()}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            {copied ? (
              <Check className="size-3 text-brand-text" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>

      {/* Syntax-Highlighted Source */}
      <div className="overflow-x-auto bg-inset py-2.5 font-mono text-[12px] leading-[1.6]">
        {codeLines.map((_, lineIdx) => {
          const tokens = highlightedLines[lineIdx] ?? []
          return (
            <div
              key={lineIdx}
              className="grid grid-cols-[36px_minmax(0,1fr)] pr-3"
            >
              <span className="pr-2.5 pl-1.5 text-right text-[10.5px] text-faint select-none tabular-nums">
                {lineIdx + 1}
              </span>
              <span className="whitespace-pre text-[var(--code-plain)]">
                {tokens.map((tok, tokIdx) => (
                  <span
                    key={tokIdx}
                    className={tok.tokenClass}
                    style={tok.color ? { color: tok.color } : undefined}
                  >
                    {tok.content}
                  </span>
                ))}
              </span>
            </div>
          )
        })}
      </div>

      {/* Cell Outputs */}
      {showOutputs && outputsExpanded && cell.outputs.length > 0 ? (
        <div
          data-testid={`notebook-cell-outputs-${cell.index}`}
          className="space-y-2 border-t border-hairline-soft bg-canvas/50 px-3 py-2.5"
        >
          {cell.outputs.map((output, outIdx) => (
            <div key={outIdx} className="space-y-1">
              {"executionCount" in output && output.executionCount !== null ? (
                <div className="font-mono text-[10px] font-medium text-muted-ink tabular-nums">
                  Out [{output.executionCount}]
                </div>
              ) : null}
              <NotebookOutputBlock output={output} />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

function NotebookMarkdownCellCard({ cell }: { cell: ParsedNotebookCell }) {
  const html = React.useMemo(
    () => renderMarkdownSafely(cell.source),
    [cell.source]
  )

  return (
    <section
      data-testid={`notebook-cell-markdown-${cell.index}`}
      aria-label={`Markdown cell ${cell.index + 1}`}
      className="rounded-xl border border-hairline-soft bg-canvas px-4 py-3"
    >
      <div
        className="rayu-markdown text-[13.5px] leading-[1.68] text-body [&_blockquote]:border-l-2 [&_blockquote]:border-hairline-strong [&_blockquote]:pl-3 [&_blockquote]:text-muted-ink [&_code]:rounded [&_code]:bg-inset [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h1]:text-ink [&_h2]:mt-3 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-ink [&_h3]:mt-2.5 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-ink [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-hairline-soft [&_pre]:bg-inset [&_pre]:p-3 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-hairline-soft [&_td]:px-2.5 [&_td]:py-1 [&_th]:border [&_th]:border-hairline [&_th]:bg-pane [&_th]:px-2.5 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold [&_th]:text-ink [&_ul]:list-disc [&_ul]:pl-5"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {cell.attachments.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {cell.attachments.map((att) => (
            <img
              key={att.name}
              src={att.dataUrl}
              alt={att.name}
              className="max-h-[420px] max-w-full rounded-lg border border-hairline object-contain"
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}

export function NotebookPane({ className }: NotebookPaneProps) {
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const activeNotebookFilePath = useAppStore((s) => s.activeNotebookFilePath)
  const activeDocPill = useAppStore((s) => pillInFront(s, "notebook"))
  const theme = useAppStore((s) => s.theme)
  const openCodeFile = useAppStore((s) => s.openCodeFile)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)

  const targetPath =
    activeNotebookFilePath?.trim() || activeDocPill?.trim() || ""

  const fileQuery = useQuery({
    queryKey: ["notebook-pane", "file", activeWorkspacePath, targetPath],
    queryFn: () =>
      ipcClient.inspector.getCodeFile(targetPath, {
        maxBytes: NOTEBOOK_MAX_BYTES,
      }),
    enabled: Boolean(targetPath),
  })

  const [viewMode, setViewMode] = React.useState<"notebook" | "raw">("notebook")
  const [cellFilter, setCellFilter] = React.useState<CellTypeFilter>("all")
  const [searchInput, setSearchInput] = React.useState("")
  const [showOutputs, setShowOutputs] = React.useState(true)
  const [visibleCount, setVisibleCount] = React.useState(INITIAL_VISIBLE_CELLS)
  const [showFullRawJson, setShowFullRawJson] = React.useState(false)
  const [prevTargetPath, setPrevTargetPath] = React.useState(targetPath)

  if (prevTargetPath !== targetPath) {
    setPrevTargetPath(targetPath)
    setViewMode("notebook")
    setCellFilter("all")
    setSearchInput("")
    setVisibleCount(INITIAL_VISIBLE_CELLS)
    setShowFullRawJson(false)
  }

  const rawText = React.useMemo(() => {
    if (!fileQuery.data) return ""
    return fileQuery.data.lines.join("\n")
  }, [fileQuery.data])

  const isUnavailablePlaceholder =
    rawText.trim() ===
    "// Select a workspace file from Files or Diff to inspect."

  const parsedResult = React.useMemo(() => {
    if (!fileQuery.data || fileQuery.data.truncated || isUnavailablePlaceholder) {
      return null
    }
    if (!rawText.trim()) return null
    return parseJupyterNotebook(rawText)
  }, [fileQuery.data, isUnavailablePlaceholder, rawText])

  const normalizedQuery = searchInput.trim().toLowerCase()
  const filteredCells = React.useMemo(() => {
    if (!parsedResult || !parsedResult.ok) return []
    return parsedResult.notebook.cells.filter((cell) =>
      cellMatchesFilter(cell, cellFilter, normalizedQuery)
    )
  }, [cellFilter, normalizedQuery, parsedResult])

  const visibleCells = React.useMemo(
    () => filteredCells.slice(0, visibleCount),
    [filteredCells, visibleCount]
  )

  const fileName =
    fileQuery.data?.pill ||
    targetPath.split(/[\\/]/).pop() ||
    "Jupyter Notebook"
  const filePath = fileQuery.data?.path || targetPath
  const sizeLabel =
    typeof fileQuery.data?.sizeBytes === "number"
      ? formatByteSize(fileQuery.data.sizeBytes)
      : null

  const handleOpenInVSCode = () => {
    void ipcClient.native.openInVSCode(filePath, 1)
    toast(`Opened ${fileName} in Visual Studio Code`)
  }

  if (fileQuery.isLoading && !fileQuery.data) {
    return (
      <div
        data-testid="notebook-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2
          className="size-5 animate-spin text-office-ppt"
          aria-hidden="true"
        />
        <span>Loading Jupyter notebook...</span>
      </div>
    )
  }

  if (!targetPath || !fileQuery.data) {
    return (
      <div
        data-testid="notebook-pane"
        data-empty="true"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-tech-rs-bg text-tech-rs-fg">
          <BookOpen className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          No Jupyter notebook open
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          Click any .ipynb file in the Files tab or conversation to view
          rendered markdown, code cells, tables, and outputs.
        </p>
      </div>
    )
  }

  const notebook = parsedResult?.ok ? parsedResult.notebook : null
  const isTruncated = Boolean(fileQuery.data.truncated)
  const rawPreviewText =
    showFullRawJson || rawText.length <= RAW_JSON_PREVIEW_LIMIT
      ? rawText
      : rawText.slice(0, RAW_JSON_PREVIEW_LIMIT)

  return (
    <div
      data-testid="notebook-pane"
      data-view-mode={viewMode}
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-canvas text-ink",
        className
      )}
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-chrome px-3 py-2 select-none">
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-tech-rs-bg font-mono text-[8.5px] font-bold text-tech-rs-fg"
        >
          NB
        </span>
        <span
          data-testid="notebook-file-name"
          className="min-w-0 truncate font-mono text-xs font-semibold text-ink"
        >
          {fileName}
        </span>
        {notebook ? (
          <span
            data-testid="notebook-kernel-badge"
            className="rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[10px] text-muted-ink"
          >
            {notebook.kernelDisplayName}
          </span>
        ) : null}
        {sizeLabel ? (
          <span className="rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[10px] text-muted-ink tabular-nums">
            {sizeLabel}
          </span>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Tabs
            value={viewMode}
            onValueChange={(v) => {
              if (v === "notebook" || v === "raw") setViewMode(v)
            }}
            className="gap-0"
          >
            <TabsList className="h-6 p-0.5">
              <TabsTrigger value="notebook" className="h-5 px-2 text-[10.5px]">
                <BookOpen className="size-2.5" aria-hidden="true" />
                <span>Notebook</span>
              </TabsTrigger>
              <TabsTrigger value="raw" className="h-5 px-2 text-[10.5px]">
                <Code2 className="size-2.5" aria-hidden="true" />
                <span>Raw JSON</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {viewMode === "notebook" && notebook && notebook.outputCount > 0 ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid="notebook-toggle-outputs-btn"
                  onClick={() => setShowOutputs((prev) => !prev)}
                  className="h-6 px-2 text-[11px]"
                >
                  {showOutputs ? (
                    <EyeOff className="size-3" aria-hidden="true" />
                  ) : (
                    <Eye className="size-3" aria-hidden="true" />
                  )}
                  <span>{showOutputs ? "Hide outputs" : "Show outputs"}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {showOutputs ? "Hide all cell outputs" : "Show all cell outputs"}
              </TooltipContent>
            </Tooltip>
          ) : null}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Reload notebook"
                onClick={() => void fileQuery.refetch()}
                className="size-6"
              >
                <RotateCw className="size-3" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Reload from disk</TooltipContent>
          </Tooltip>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="notebook-open-editor-btn"
            onClick={() => openCodeFile(filePath, 1)}
            className="h-6 px-2 text-[11px]"
          >
            <Pencil className="size-3" aria-hidden="true" />
            <span>Edit code</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="notebook-open-vscode-btn"
            onClick={handleOpenInVSCode}
            className="h-6 px-2 text-[11px]"
          >
            <ExternalLink className="size-3" aria-hidden="true" />
            <span>VS Code</span>
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Context"
                onClick={closeDocumentToContext}
                className="size-6"
              >
                <List
                  className="size-3.5"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              Environment &amp; Context
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Filter Toolbar (Notebook view only) */}
      {viewMode === "notebook" && notebook ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline-soft bg-pane px-3 py-1.5 select-none">
          <div className="relative flex min-w-[160px] flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-2 size-3 text-faint"
              aria-hidden="true"
            />
            <input
              type="search"
              data-testid="notebook-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Filter cells or outputs..."
              aria-label="Filter notebook cells"
              className="h-7 w-full rounded-md border border-hairline bg-inset pr-6 pl-7 text-xs text-ink placeholder:text-faint outline-none focus:border-brand"
            />
            {searchInput ? (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setSearchInput("")}
                className="absolute right-1.5 grid size-4 cursor-pointer place-items-center rounded text-muted-ink hover:text-ink"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                { id: "all", label: `All (${notebook.cells.length})` },
                { id: "code", label: `Code (${notebook.codeCellCount})` },
                {
                  id: "markdown",
                  label: `Markdown (${notebook.markdownCellCount})`,
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCellFilter(opt.id)}
                className={cn(
                  "cursor-pointer rounded px-2 py-1 text-[11px] tabular-nums transition-colors",
                  cellFilter === opt.id
                    ? "bg-active font-medium text-ink"
                    : "text-muted-ink hover:bg-hover hover:text-ink"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Main Content Area */}
      <ScrollArea className="min-h-0 flex-1 bg-canvas">
        {isUnavailablePlaceholder ? (
          <div
            data-testid="notebook-unavailable-notice"
            className="mx-auto flex max-w-[520px] flex-col items-center gap-3 px-6 py-12 text-center"
          >
            <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-pane text-muted-ink">
              <AlertCircle className="size-5" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <p className="text-sm font-medium text-ink">
                Unable to read notebook file
              </p>
              <p className="font-mono text-xs text-muted-ink">{filePath}</p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void fileQuery.refetch()}
              >
                <RotateCw className="size-3" aria-hidden="true" />
                <span>Retry</span>
              </Button>
              <Button
                type="button"
                variant="primary"
                size="xs"
                onClick={handleOpenInVSCode}
              >
                <ExternalLink className="size-3" aria-hidden="true" />
                <span>Open in VS Code</span>
              </Button>
            </div>
          </div>
        ) : isTruncated ? (
          <div
            data-testid="notebook-truncated-notice"
            className="mx-auto flex max-w-[520px] flex-col items-center gap-3 px-6 py-12 text-center"
          >
            <span className="grid size-10 place-items-center rounded-xl border border-warn/35 bg-warn-soft text-warn">
              <AlertTriangle className="size-5" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <p className="text-sm font-medium text-ink">
                Notebook exceeds 25 MB inline preview limit
              </p>
              <p className="text-xs leading-relaxed text-muted-ink">
                {sizeLabel
                  ? `${fileName} is ${sizeLabel}. Open it in VS Code to inspect or run all cells and embedded outputs.`
                  : `${fileName} is too large to render inline. Open it in VS Code to inspect or run all cells.`}
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="xs"
              onClick={handleOpenInVSCode}
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Open in VS Code</span>
            </Button>
          </div>
        ) : viewMode === "raw" || (parsedResult && !parsedResult.ok) ? (
          <div data-testid="notebook-raw-view" className="bg-inset p-3.5">
            {parsedResult && !parsedResult.ok && viewMode === "notebook" ? (
              <div className="mb-3 rounded-lg border border-warn/35 bg-warn-soft px-3 py-2 text-xs text-warn">
                Unable to parse Jupyter notebook ({parsedResult.error}) —
                showing raw JSON.
              </div>
            ) : null}
            <pre className="m-0 font-mono text-xs leading-6 whitespace-pre-wrap break-words text-body tabular-nums">
              {rawPreviewText}
            </pre>
            {!showFullRawJson && rawText.length > RAW_JSON_PREVIEW_LIMIT ? (
              <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-hairline bg-pane px-3 py-2 text-xs text-muted-ink">
                <span>
                  Showing first {formatByteSize(RAW_JSON_PREVIEW_LIMIT)} of{" "}
                  {formatByteSize(rawText.length)} raw JSON.
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => setShowFullRawJson(true)}
                >
                  Show full JSON
                </Button>
              </div>
            ) : null}
          </div>
        ) : notebook ? (
          <div
            data-testid="notebook-cells-list"
            className="mx-auto flex max-w-[960px] flex-col gap-3 px-4 py-4 pb-10"
          >
            {filteredCells.length === 0 ? (
              <div className="rounded-xl border border-hairline-soft bg-pane px-6 py-10 text-center text-xs text-muted-ink">
                {normalizedQuery || cellFilter !== "all"
                  ? "No cells match the current filter."
                  : "This notebook has no cells."}
              </div>
            ) : (
              <>
                {visibleCells.map((cell) => {
                  if (cell.cellType === "code") {
                    return (
                      <NotebookCodeCellCard
                        key={cell.id}
                        cell={cell}
                        language={notebook.language}
                        theme={theme}
                        showOutputs={showOutputs}
                      />
                    )
                  }
                  if (cell.cellType === "markdown") {
                    return (
                      <NotebookMarkdownCellCard key={cell.id} cell={cell} />
                    )
                  }
                  return (
                    <section
                      key={cell.id}
                      data-testid={`notebook-cell-raw-${cell.index}`}
                      aria-label={`Raw cell ${cell.index + 1}`}
                      className="rounded-xl border border-hairline-soft bg-inset px-3.5 py-2.5 font-mono text-xs leading-[1.6] text-body"
                    >
                      <div className="mb-1 text-[10px] text-faint uppercase">
                        Raw cell
                      </div>
                      <pre className="m-0 whitespace-pre-wrap break-words">
                        {cell.source}
                      </pre>
                    </section>
                  )
                })}

                {filteredCells.length > visibleCount ? (
                  <div className="flex items-center justify-center gap-2 pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        setVisibleCount((prev) => prev + INITIAL_VISIBLE_CELLS)
                      }
                    >
                      Show more cells ({filteredCells.length - visibleCount}{" "}
                      remaining)
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setVisibleCount(filteredCells.length)}
                    >
                      Show all
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </ScrollArea>

      {/* Footer Status Bar */}
      <div className="flex h-7 shrink-0 items-center gap-2 border-t border-hairline bg-chrome px-3 font-mono text-[10.5px] text-muted-ink tabular-nums">
        <span className="min-w-0 truncate">{filePath}</span>
        <span className="flex-1" />
        {notebook ? (
          <span className="shrink-0">
            nbformat {notebook.nbformat}.{notebook.nbformatMinor} ·{" "}
            {notebook.cells.length}{" "}
            {notebook.cells.length === 1 ? "cell" : "cells"}
            {notebook.outputCount > 0
              ? ` · ${notebook.outputCount} ${notebook.outputCount === 1 ? "output" : "outputs"}`
              : ""}
          </span>
        ) : null}
      </div>
    </div>
  )
}
