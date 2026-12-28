import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import {
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ExternalLink,
  FolderTree,
  List,
  Loader2,
  Pencil,
  Search,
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
import { useAppStore } from "@/lib/app-store"
import { pillInFront } from "@/lib/panel-dock"
import { ipcClient } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { formatByteSize, parseStructuredData } from "../utils/media-format"

const DATA_TREE_MAX_BYTES = 5 * 1024 * 1024

export interface DataTreePaneProps {
  className?: string
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function nodeMatchesQuery(
  key: string,
  value: unknown,
  query: string
): boolean {
  if (!query) return true
  if (key.toLowerCase().includes(query)) return true
  if (value === null || value === undefined) {
    return "null".includes(query)
  }
  if (typeof value === "string") {
    return value.toLowerCase().includes(query)
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).toLowerCase().includes(query)
  }
  if (Array.isArray(value)) {
    return value.some((item, idx) =>
      nodeMatchesQuery(String(idx), item, query)
    )
  }
  if (isObjectRecord(value)) {
    return Object.entries(value).some(([k, v]) =>
      nodeMatchesQuery(k, v, query)
    )
  }
  return false
}

function formatJsonPath(parentPath: string, key: string, isArrayIndex: boolean): string {
  if (!parentPath) return key
  if (isArrayIndex) return `${parentPath}[${key}]`
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
    return `${parentPath}.${key}`
  }
  return `${parentPath}["${key.replace(/"/g, '\\"')}"]`
}

function countLeavesAndNodes(value: unknown): { keys: number; depth: number } {
  if (Array.isArray(value)) {
    let keys = value.length
    let maxDepth = 1
    for (const item of value) {
      const child = countLeavesAndNodes(item)
      keys += child.keys
      if (child.depth + 1 > maxDepth) maxDepth = child.depth + 1
    }
    return { keys, depth: maxDepth }
  }
  if (isObjectRecord(value)) {
    const entries = Object.entries(value)
    let keys = entries.length
    let maxDepth = 1
    for (const [, v] of entries) {
      const child = countLeavesAndNodes(v)
      keys += child.keys
      if (child.depth + 1 > maxDepth) maxDepth = child.depth + 1
    }
    return { keys, depth: maxDepth }
  }
  return { keys: 0, depth: 0 }
}

interface TreeNodeRowProps {
  name: string
  value: unknown
  path: string
  depth: number
  isArrayItem?: boolean
  searchQuery: string
  expandSignal: { mode: "default" | "all" | "none"; nonce: number }
  onSelectPath: (path: string, value: unknown) => void
  selectedPath: string | null
}

function TreeNodeRow({
  name,
  value,
  path,
  depth,
  isArrayItem = false,
  searchQuery,
  expandSignal,
  onSelectPath,
  selectedPath,
}: TreeNodeRowProps) {
  const isExpandable = Array.isArray(value) || isObjectRecord(value)
  const [expanded, setExpanded] = React.useState(depth < 2)
  const [lastNonce, setLastNonce] = React.useState(expandSignal.nonce)

  if (expandSignal.nonce !== lastNonce) {
    setLastNonce(expandSignal.nonce)
    if (expandSignal.mode === "all") setExpanded(true)
    else if (expandSignal.mode === "none") setExpanded(depth === 0)
    else setExpanded(depth < 2)
  }

  const effectiveExpanded = searchQuery ? true : expanded
  const isSelected = selectedPath === path

  if (searchQuery && !nodeMatchesQuery(name, value, searchQuery)) {
    return null
  }

  const childEntries: Array<{ key: string; val: unknown; isIndex: boolean }> =
    Array.isArray(value)
      ? value.map((v, idx) => ({ key: String(idx), val: v, isIndex: true }))
      : isObjectRecord(value)
        ? Object.entries(value).map(([k, v]) => ({
            key: k,
            val: v,
            isIndex: false,
          }))
        : []

  const renderPrimitive = (val: unknown) => {
    if (val === null) {
      return <span className="italic text-faint">null</span>
    }
    if (typeof val === "boolean") {
      return <span className="font-medium text-code-kw">{String(val)}</span>
    }
    if (typeof val === "number") {
      return (
        <span className="text-code-num tabular-nums">{String(val)}</span>
      )
    }
    if (typeof val === "string") {
      return (
        <span className="break-all text-code-str">
          &quot;{val}&quot;
        </span>
      )
    }
    return <span className="text-body">{String(val)}</span>
  }

  return (
    <div>
      <div
        role="treeitem"
        aria-expanded={isExpandable ? effectiveExpanded : undefined}
        aria-selected={isSelected}
        style={{ paddingLeft: `${10 + depth * 16}px` }}
        onClick={() => {
          onSelectPath(path, value)
          if (isExpandable) setExpanded((prev) => !prev)
        }}
        className={cn(
          "group flex min-h-6 cursor-pointer items-start gap-1.5 rounded-md py-0.5 pr-3 font-mono text-[12px] leading-[1.55] transition-colors",
          isSelected ? "bg-active text-ink" : "hover:bg-hover"
        )}
      >
        <span className="mt-[3px] grid size-3.5 shrink-0 place-items-center text-faint">
          {isExpandable ? (
            effectiveExpanded ? (
              <ChevronDown className="size-3" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3" aria-hidden="true" />
            )
          ) : null}
        </span>

        <span
          className={cn(
            "shrink-0",
            isArrayItem ? "text-muted-ink tabular-nums" : "text-code-prop"
          )}
        >
          {isArrayItem ? `[${name}]` : name}
        </span>
        <span className="text-faint">:</span>

        {isExpandable ? (
          <span className="text-[11px] text-muted-ink tabular-nums">
            {Array.isArray(value)
              ? `Array(${value.length})`
              : `{${childEntries.length} ${childEntries.length === 1 ? "key" : "keys"}}`}
          </span>
        ) : (
          <span className="min-w-0 flex-1">{renderPrimitive(value)}</span>
        )}
      </div>

      {isExpandable && effectiveExpanded && childEntries.length > 0 && (
        <div role="group">
          {childEntries.map((child) => {
            const childPath = formatJsonPath(path, child.key, child.isIndex)
            return (
              <TreeNodeRow
                key={childPath}
                name={child.key}
                value={child.val}
                path={childPath}
                depth={depth + 1}
                isArrayItem={child.isIndex}
                searchQuery={searchQuery}
                expandSignal={expandSignal}
                onSelectPath={onSelectPath}
                selectedPath={selectedPath}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

export function DataTreePane({ className }: DataTreePaneProps) {
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const activeDataFilePath = useAppStore((s) => s.activeDataFilePath)
  const activeDocPill = useAppStore((s) => pillInFront(s, "data"))
  const openCodeFile = useAppStore((s) => s.openCodeFile)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)

  const targetPath = activeDataFilePath?.trim() || activeDocPill?.trim() || ""

  const fileQuery = useQuery({
    queryKey: [
      "data-tree-pane",
      "file",
      activeWorkspacePath ?? "default",
      activeSessionId ?? "global",
      targetPath,
    ],
    queryFn: () =>
      ipcClient.inspector.getCodeFile(targetPath, {
        maxBytes: DATA_TREE_MAX_BYTES,
      }),
    enabled: Boolean(targetPath),
  })

  const [viewMode, setViewMode] = React.useState<"tree" | "raw">("tree")
  const [filterInput, setFilterInput] = React.useState("")
  const [expandSignal, setExpandSignal] = React.useState<{
    mode: "default" | "all" | "none"
    nonce: number
  }>({ mode: "default", nonce: 0 })
  const [selectedNode, setSelectedNode] = React.useState<{
    path: string
    value: unknown
  } | null>(null)
  const [copiedPath, setCopiedPath] = React.useState(false)

  const rawText = React.useMemo(() => {
    if (!fileQuery.data) return ""
    return fileQuery.data.lines.join("\n")
  }, [fileQuery.data])

  const parsed = React.useMemo(() => {
    if (!rawText.trim()) return null
    return parseStructuredData(rawText, fileQuery.data?.path || targetPath)
  }, [fileQuery.data?.path, rawText, targetPath])

  const stats = React.useMemo(() => {
    if (!parsed || !parsed.ok) return null
    return countLeavesAndNodes(parsed.data)
  }, [parsed])

  const fileName =
    fileQuery.data?.pill ||
    targetPath.split(/[\\/]/).pop() ||
    "Structured Data"
  const filePath = fileQuery.data?.path || targetPath
  const normalizedQuery = filterInput.trim().toLowerCase()

  const handleCopySelected = async (kind: "path" | "value") => {
    if (!selectedNode) return
    const text =
      kind === "path"
        ? selectedNode.path
        : typeof selectedNode.value === "string"
          ? selectedNode.value
          : JSON.stringify(selectedNode.value, null, 2)
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
      setCopiedPath(true)
      toast(`Copied ${kind === "path" ? selectedNode.path : "node value"}`)
      window.setTimeout(() => setCopiedPath(false), 1400)
    } catch {
      toast.error("Clipboard access unavailable")
    }
  }

  if (fileQuery.isLoading && !fileQuery.data) {
    return (
      <div
        data-testid="data-tree-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2 className="size-5 animate-spin text-code-str" aria-hidden="true" />
        <span>Loading structured data...</span>
      </div>
    )
  }

  if (!targetPath || !fileQuery.data) {
    return (
      <div
        data-testid="data-tree-pane"
        data-empty="true"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-tech-json-bg text-tech-json-fg">
          <Braces className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          No JSON or YAML file open
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          Click any .json, .jsonc, .yaml, or .yml file in chat or the Files tab
          to explore keys interactively.
        </p>
      </div>
    )
  }

  return (
    <div
      data-testid="data-tree-pane"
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
          className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-tech-json-bg text-tech-json-fg"
        >
          <Braces className="size-3" strokeWidth={1.9} />
        </span>
        <span
          data-testid="data-file-name"
          className="min-w-0 truncate font-mono text-xs font-semibold text-ink"
        >
          {fileName}
        </span>
        <span className="rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[10px] text-muted-ink uppercase">
          {parsed?.format ?? "data"}
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Tabs
            value={viewMode}
            onValueChange={(v) => {
              if (v === "tree" || v === "raw") setViewMode(v)
            }}
            className="gap-0"
          >
            <TabsList className="h-6 p-0.5">
              <TabsTrigger value="tree" className="h-5 px-2 text-[10.5px]">
                <FolderTree className="size-2.5" aria-hidden="true" />
                <span>Tree</span>
              </TabsTrigger>
              <TabsTrigger value="raw" className="h-5 px-2 text-[10.5px]">
                <Code2 className="size-2.5" aria-hidden="true" />
                <span>Raw</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="data-open-editor-btn"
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
            onClick={() => void ipcClient.native.openInVSCode(filePath, 1)}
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
                <List className="size-3.5" strokeWidth={1.7} aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Environment &amp; Context</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Search & Expand Controls */}
      {viewMode === "tree" && (
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline-soft bg-pane px-3 py-1.5 select-none">
          <div className="relative flex min-w-[160px] flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-2 size-3 text-faint"
              aria-hidden="true"
            />
            <input
              type="search"
              data-testid="data-tree-search-input"
              value={filterInput}
              onChange={(e) => setFilterInput(e.target.value)}
              placeholder="Filter keys or values..."
              aria-label="Filter JSON or YAML nodes"
              className="h-7 w-full rounded-md border border-hairline bg-inset pr-6 pl-7 text-xs text-ink placeholder:text-faint outline-none focus:border-brand"
            />
            {filterInput && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setFilterInput("")}
                className="absolute right-1.5 grid size-4 cursor-pointer place-items-center rounded text-muted-ink hover:text-ink"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              setExpandSignal((s) => ({ mode: "all", nonce: s.nonce + 1 }))
            }
            className="cursor-pointer rounded px-2 py-1 text-[11px] text-muted-ink hover:bg-hover hover:text-ink"
          >
            Expand all
          </button>
          <button
            type="button"
            onClick={() =>
              setExpandSignal((s) => ({ mode: "none", nonce: s.nonce + 1 }))
            }
            className="cursor-pointer rounded px-2 py-1 text-[11px] text-muted-ink hover:bg-hover hover:text-ink"
          >
            Collapse
          </button>
        </div>
      )}

      {/* Main Tree or Raw Content */}
      <ScrollArea className="min-h-0 flex-1 bg-canvas">
        {viewMode === "raw" || fileQuery.data.truncated || (parsed && !parsed.ok) ? (
          <div data-testid="data-raw-view" className="bg-inset p-3.5">
            {fileQuery.data.truncated ? (
              <div className="mb-3 rounded-lg border border-warn/35 bg-warn-soft px-3 py-2 text-xs text-warn">
                {fileQuery.data.sizeBytes
                  ? `File is ${formatByteSize(fileQuery.data.sizeBytes)} (exceeds 5 MB tree preview limit) — showing truncated raw preview.`
                  : "File exceeds 5 MB tree preview limit — showing truncated raw preview."}
              </div>
            ) : parsed && !parsed.ok && viewMode === "tree" ? (
              <div className="mb-3 rounded-lg border border-warn/35 bg-warn-soft px-3 py-2 text-xs text-warn">
                Parse error ({parsed.error}) — showing raw source.
              </div>
            ) : null}
            <pre className="m-0 font-mono text-xs leading-6 whitespace-pre-wrap text-body tabular-nums">
              {rawText}
            </pre>
          </div>
        ) : parsed && parsed.ok ? (
          <div
            role="tree"
            aria-label={`${fileName} structure`}
            data-testid="data-tree-view"
            className="py-2.5 pr-2"
          >
            <TreeNodeRow
              name="$"
              value={parsed.data}
              path="$"
              depth={0}
              searchQuery={normalizedQuery}
              expandSignal={expandSignal}
              selectedPath={selectedNode?.path ?? null}
              onSelectPath={(path, value) => setSelectedNode({ path, value })}
            />
          </div>
        ) : null}
      </ScrollArea>

      {/* Path Breadcrumb & Stats Footer */}
      <div className="flex h-7 shrink-0 items-center gap-2 border-t border-hairline bg-chrome px-3 font-mono text-[10.5px] text-muted-ink tabular-nums">
        {selectedNode ? (
          <>
            <span
              data-testid="data-selected-path"
              className="min-w-0 truncate text-ink"
            >
              {selectedNode.path}
            </span>
            <button
              type="button"
              onClick={() => void handleCopySelected("path")}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-ink hover:bg-hover hover:text-ink"
            >
              {copiedPath ? (
                <Check className="size-2.5 text-brand-text" aria-hidden="true" />
              ) : (
                <Copy className="size-2.5" aria-hidden="true" />
              )}
              <span>Path</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopySelected("value")}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-ink hover:bg-hover hover:text-ink"
            >
              <span>Copy value</span>
            </button>
          </>
        ) : (
          <span className="truncate">{filePath}</span>
        )}
        <span className="flex-1" />
        {stats ? (
          <span>
            {stats.keys} nodes · depth {stats.depth}
          </span>
        ) : null}
      </div>
    </div>
  )
}
