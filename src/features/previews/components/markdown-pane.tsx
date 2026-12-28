import * as React from "react"
import { renderSafeMarkdown } from "@rayu-dev/rayucode-ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  Pencil,
  RefreshCw,
  Save,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type OfficeMarkdownPayload } from "@/lib/ipc-client"
import {
  applyLineEnding,
  detectLineEnding,
  normalizeToLf,
} from "@/lib/platform-paths"
import { isPanelShown, pillInFront } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

import { openMarkdownInVSCode, previewsQueryOptions } from "../api/previews-api"
import type { MarkdownViewMode } from "../types"

const IS_TEST_ENV = import.meta.env?.MODE === "test"

export interface MarkdownPaneProps {
  className?: string
}

type ExtendedMarkdownMode = MarkdownViewMode | "edit"

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function renderMarkdownToHtml(source: string): string {
  try {
    return renderSafeMarkdown(source)
  } catch {
    return `<p>${escapeHtmlText(source)}</p>`
  }
}

function extractMarkdownSections(
  source: string
): Array<{ id: string; title: string }> {
  const sections: Array<{ id: string; title: string }> = []
  for (const line of normalizeToLf(source).split("\n")) {
    const match = line.match(/^#{1,3}\s+(.+)$/)
    if (!match) continue
    const title = match[1].trim()
    if (!title) continue
    sections.push({
      id: `sec_${sections.length + 1}`,
      title,
    })
  }
  return sections
}

export function MarkdownPane({ className }: MarkdownPaneProps) {
  const queryClient = useQueryClient()
  const fullView = useAppStore((s) => s.fullView)
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const isInFront = useAppStore((s) => isPanelShown(s, "markdown"))
  const activeDocPill = useAppStore((s) => pillInFront(s, "markdown"))
  const activeMarkdownFilePath = useAppStore((s) => s.activeMarkdownFilePath)
  const openMarkdownFile = useAppStore((s) => s.openMarkdownFile)

  const [pickedDoc, setPickedDoc] = React.useState<OfficeMarkdownPayload | null>(
    null
  )
  const [viewMode, setViewMode] = React.useState<ExtendedMarkdownMode>("rendered")
  const [copied, setCopied] = React.useState(false)
  const [editDraft, setEditDraft] = React.useState("")
  const [isDirty, setIsDirty] = React.useState(false)
  const [isSaving, setIsSaving] = React.useState(false)

  const { data } = useQuery({
    ...previewsQueryOptions(),
    enabled: IS_TEST_ENV,
  })

  const pillLooksLikeFile =
    Boolean(activeDocPill?.trim()) &&
    (/\.(md|mdx|markdown)$/i.test(activeDocPill!.trim()) ||
      /[\\/]/.test(activeDocPill!.trim()))

  const requestedPath =
    isInFront
      ? activeMarkdownFilePath?.trim() ||
        (pillLooksLikeFile ? activeDocPill!.trim() : "")
      : ""

  const liveFileQueryKey = [
    "markdown-pane",
    "file",
    activeWorkspacePath ?? "default",
    activeSessionId ?? "global",
    requestedPath,
  ] as const

  const liveFileQuery = useQuery({
    queryKey: liveFileQueryKey,
    queryFn: async (): Promise<OfficeMarkdownPayload> => {
      const md = await ipcClient.office.readMarkdown(requestedPath)
      if (md) return md
      const codeFile = await ipcClient.inspector.getCodeFile(requestedPath)
      const joined = codeFile.lines.join("\n")
      if (
        !joined.trim() ||
        joined.trim() ===
          "// Select a workspace file from Files or Diff to inspect."
      ) {
        throw new Error(`Could not read Markdown file "${requestedPath}".`)
      }
      const resolvedPath = codeFile.path || requestedPath
      const parts = resolvedPath.split(/[\\/]/).filter(Boolean)
      return {
        fileName: parts[parts.length - 1] || resolvedPath,
        filePath: resolvedPath,
        content: joined,
        truncated: codeFile.truncated,
      }
    },
    enabled:
      !IS_TEST_ENV &&
      Boolean(requestedPath) &&
      pickedDoc?.filePath !== requestedPath,
    retry: false,
  })

  const activeLiveDoc: OfficeMarkdownPayload | undefined = React.useMemo(() => {
    if (IS_TEST_ENV) return undefined
    if (pickedDoc && requestedPath && pickedDoc.filePath === requestedPath) {
      return pickedDoc
    }
    if (!requestedPath) return undefined
    return liveFileQuery.data
  }, [liveFileQuery.data, pickedDoc, requestedPath])

  const markdown = React.useMemo(() => {
    if (IS_TEST_ENV) return data?.markdown
    if (!activeLiveDoc) return undefined
    return {
      fileName: activeLiveDoc.fileName,
      filePath: activeLiveDoc.filePath,
      rawContent: activeLiveDoc.content,
      sections: extractMarkdownSections(activeLiveDoc.content),
      truncated: activeLiveDoc.truncated,
    }
  }, [activeLiveDoc, data?.markdown])

  const originalEol = React.useMemo(
    () => detectLineEnding(markdown?.rawContent ?? ""),
    [markdown?.rawContent]
  )
  const savedNormalizedContent = React.useMemo(
    () => normalizeToLf(markdown?.rawContent ?? ""),
    [markdown?.rawContent]
  )

  const loadedKey = markdown ? `${markdown.filePath}:${markdown.rawContent.length}` : ""
  const [syncedKey, setSyncedKey] = React.useState(loadedKey)
  if (loadedKey !== syncedKey) {
    setSyncedKey(loadedKey)
    setEditDraft(savedNormalizedContent)
    setIsDirty(false)
  }

  const fileName =
    markdown?.fileName ??
    (IS_TEST_ENV ? "MIGRATION_PLAN.md" : requestedPath || "Markdown")
  const filePath =
    markdown?.filePath ??
    (IS_TEST_ENV ? "docs/MIGRATION_PLAN.md" : requestedPath || "No file open")
  const rawContent = isDirty ? editDraft : (markdown?.rawContent ?? "")
  const sections = React.useMemo(
    () => (isDirty ? extractMarkdownSections(editDraft) : (markdown?.sections ?? [])),
    [editDraft, isDirty, markdown?.sections]
  )

  const renderedHtml = React.useMemo(
    () => renderMarkdownToHtml(rawContent),
    [rawContent]
  )

  const rawLines = React.useMemo(
    () => normalizeToLf(rawContent).replace(/\n$/, "").split("\n"),
    [rawContent]
  )

  const handlePickMarkdown = async () => {
    try {
      const picked = await ipcClient.office.pickMarkdownFile()
      if (!picked) return
      setPickedDoc(picked)
      setEditDraft(normalizeToLf(picked.content))
      setIsDirty(false)
      openMarkdownFile(picked.filePath, picked.fileName)
      toast.success(`Opened ${picked.fileName}`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not open Markdown file"
      )
    }
  }

  const handleSave = async () => {
    if (!markdown?.filePath || isSaving) return
    setIsSaving(true)
    try {
      const contentToSave = applyLineEnding(editDraft, originalEol)
      const res = await ipcClient.inspector.saveCodeFile(
        markdown.filePath,
        contentToSave,
        { force: true }
      )
      if (!res.ok) {
        toast.error(res.error ?? `Failed to save ${fileName}`)
        return
      }
      setPickedDoc((prev) =>
        prev && prev.filePath === markdown.filePath
          ? { ...prev, content: contentToSave }
          : prev
      )
      setIsDirty(false)
      await queryClient.invalidateQueries({
        queryKey: liveFileQueryKey,
      })
      toast.success(`Saved ${fileName}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to save ${fileName}`)
    } finally {
      setIsSaving(false)
    }
  }

  const handleCopy = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(rawContent)
      }
      setCopied(true)
      toast(`Copied ${fileName} to clipboard`)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      toast("Clipboard access unavailable")
    }
  }

  const handleOpenInVSCode = async () => {
    const target = markdown?.filePath || requestedPath || fileName
    await openMarkdownInVSCode(target, 1)
    toast(`Opened ${filePath} in Visual Studio Code`)
  }

  const loadErrorMessage =
    !IS_TEST_ENV && !markdown && liveFileQuery.isError
      ? liveFileQuery.error instanceof Error
        ? liveFileQuery.error.message
        : `Unable to load ${requestedPath}`
      : null

  return (
    <div
      data-testid="markdown-pane"
      data-view-mode={viewMode}
      className={cn("flex min-h-0 flex-1 flex-col bg-canvas", className)}
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-chrome px-3 py-2 select-none">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText
            className="size-3.5 shrink-0 text-brand-text"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span
            data-testid="markdown-file-path"
            title={filePath}
            className="truncate font-mono text-xs font-medium text-ink"
          >
            {filePath}
          </span>
          <span className="hidden rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[10px] text-muted-ink sm:inline">
            GFM
          </span>
          {isDirty && (
            <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[10px] font-medium text-warn">
              Unsaved
            </span>
          )}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Tabs
            value={viewMode}
            onValueChange={(value) => {
              if (value === "rendered" || value === "raw" || value === "edit") {
                setViewMode(value)
              }
            }}
          >
            <TabsList className="h-7 rounded-md border border-hairline bg-inset p-0.5">
              <TabsTrigger
                value="rendered"
                className="h-6 gap-1 rounded-[5px] px-2 text-[11px]"
              >
                <Eye className="size-3" strokeWidth={1.65} aria-hidden="true" />
                <span>Rendered</span>
              </TabsTrigger>
              <TabsTrigger
                value="raw"
                className="h-6 gap-1 rounded-[5px] px-2 text-[11px]"
              >
                <Code2
                  className="size-3"
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
                <span>Raw</span>
              </TabsTrigger>
              {!IS_TEST_ENV && Boolean(markdown) && (
                <TabsTrigger
                  value="edit"
                  className="h-6 gap-1 rounded-[5px] px-2 text-[11px]"
                >
                  <Pencil
                    className="size-3"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <span>Edit</span>
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>

          {!IS_TEST_ENV && isDirty && (
            <Button
              type="button"
              variant="primary"
              size="xs"
              disabled={isSaving}
              onClick={() => void handleSave()}
              className="h-7 px-2.5 text-[11px]"
            >
              <Save className="size-3" strokeWidth={1.65} aria-hidden="true" />
              <span>{isSaving ? "Saving..." : "Save"}</span>
            </Button>
          )}

          {!IS_TEST_ENV && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void handlePickMarkdown()}
              className="h-7 px-2 text-[11px]"
            >
              <FolderOpen
                className="size-3"
                strokeWidth={1.65}
                aria-hidden="true"
              />
              <span>Open .md</span>
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleCopy()}
            className="h-7 px-2 text-[11px]"
          >
            {copied ? (
              <Check
                className="size-3 text-brand-text"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <Copy className="size-3" strokeWidth={1.65} aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleOpenInVSCode()}
            className="h-7 px-2 text-[11px]"
          >
            <ExternalLink
              className="size-3"
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <span>Open in VS Code</span>
          </Button>
        </div>
      </div>

      {/* Document Body */}
      {viewMode === "edit" && markdown ? (
        <div className="flex min-h-0 flex-1 flex-col bg-inset p-3">
          <textarea
            aria-label="Edit Markdown content"
            data-testid="markdown-edit-textarea"
            value={editDraft}
            onChange={(e) => {
              setEditDraft(e.target.value)
              setIsDirty(e.target.value !== savedNormalizedContent)
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
                e.preventDefault()
                void handleSave()
              }
            }}
            className="min-h-0 flex-1 resize-none rounded-lg border border-hairline bg-canvas p-3.5 font-mono text-xs leading-6 text-ink outline-none focus:border-brand"
          />
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1 bg-canvas">
          {!markdown ? (
            IS_TEST_ENV || liveFileQuery.isLoading ? (
              <div className="space-y-3 p-5">
                <div className="h-6 w-2/3 animate-pulse rounded bg-active" />
                <div className="h-4 w-full animate-pulse rounded bg-active" />
                <div className="h-4 w-5/6 animate-pulse rounded bg-active" />
              </div>
            ) : loadErrorMessage ? (
              <div
                data-testid="markdown-error-state"
                className="flex min-h-[260px] flex-col items-center justify-center gap-3 px-6 py-12 text-center"
              >
                <AlertTriangle
                  className="size-6 text-warn"
                  aria-hidden="true"
                />
                <div className="text-sm font-medium text-ink">
                  Unable to load Markdown file
                </div>
                <p className="max-w-[360px] text-xs text-muted-ink">
                  {loadErrorMessage}
                </p>
                <div className="flex items-center gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void liveFileQuery.refetch()}
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                    <span>Retry</span>
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="xs"
                    onClick={() => void handlePickMarkdown()}
                  >
                    <FolderOpen className="size-3" aria-hidden="true" />
                    <span>Open .md file</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div
                data-testid="markdown-empty-state"
                className="flex min-h-[260px] flex-col items-center justify-center gap-3 px-6 py-12 text-center"
              >
                <FileText
                  className="size-6 text-muted-ink"
                  aria-hidden="true"
                />
                <div className="text-sm font-medium text-ink">
                  No Markdown file open
                </div>
                <p className="max-w-[340px] text-xs text-muted-ink">
                  Open a <code className="font-mono">.md</code> file from your
                  computer, click one in the Files panel, or ask RayuCode to
                  draft a document.
                </p>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => void handlePickMarkdown()}
                >
                  <FolderOpen className="size-3.5" aria-hidden="true" />
                  <span>Open .md file</span>
                </Button>
              </div>
            )
          ) : viewMode === "rendered" ? (
            <div
              data-testid="markdown-rendered-view"
              className={cn(
                "mx-auto p-5",
                fullView
                  ? "grid max-w-[920px] grid-cols-[170px_minmax(0,1fr)] gap-7"
                  : "max-w-[720px]"
              )}
            >
              {fullView && sections.length > 0 && (
                <nav
                  aria-label="On this page"
                  className="sticky top-0 flex flex-col gap-1 self-start"
                >
                  <div className="mb-1 text-[10px] font-semibold tracking-wider text-muted-ink uppercase">
                    On this page
                  </div>
                  {sections.map((section, idx) => (
                    <span
                      key={section.id}
                      className={cn(
                        "rounded-sm px-2 py-1 text-xs",
                        idx === 0
                          ? "bg-hover font-medium text-ink"
                          : "text-muted-ink"
                      )}
                    >
                      {section.title}
                    </span>
                  ))}
                </nav>
              )}

              <article
                className={cn(
                  "max-w-[68ch] text-sm leading-relaxed text-body",
                  "[&_h1]:mb-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h1]:tracking-tight [&_h1]:text-ink",
                  "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:border-b [&_h2]:border-hairline [&_h2]:pb-1.5 [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-ink",
                  "[&_p]:mb-3 [&_p]:text-[13px] [&_p]:leading-relaxed [&_p]:text-body",
                  "[&_strong]:font-semibold [&_strong]:text-ink",
                  "[&_blockquote]:my-3 [&_blockquote]:rounded-md [&_blockquote]:border [&_blockquote]:border-brand/35 [&_blockquote]:bg-brand-softer [&_blockquote]:px-3.5 [&_blockquote]:py-2.5 [&_blockquote]:text-xs [&_blockquote]:text-ink [&_blockquote_p]:mb-0",
                  "[&_ul]:my-2.5 [&_ul]:space-y-1.5 [&_ul]:pl-4 [&_ul]:text-[13px]",
                  "[&_li]:text-body [&_li_input]:mr-2 [&_li_input]:accent-brand",
                  "[&_code]:rounded [&_code]:border [&_code]:border-hairline [&_code]:bg-inset [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11.5px] [&_code]:text-ink",
                  "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-hairline [&_pre]:bg-inset [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:leading-relaxed [&_pre]:text-ink",
                  "[&_pre_code]:border-0 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
                  "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:overflow-hidden [&_table]:rounded-lg [&_table]:border [&_table]:border-hairline [&_table]:text-xs [&_table]:tabular-nums",
                  "[&_th]:border [&_th]:border-hairline [&_th]:bg-inset [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_th]:text-ink",
                  "[&_td]:border [&_td]:border-hairline [&_td]:px-3 [&_td]:py-1.5 [&_td]:text-body"
                )}
                dangerouslySetInnerHTML={{ __html: renderedHtml }}
              />
            </div>
          ) : (
            <div
              data-testid="markdown-raw-view"
              className="bg-inset p-3 font-mono text-xs leading-6 text-body tabular-nums"
            >
              {rawLines.map((line, index) => (
                <div
                  key={index}
                  data-line-number={index + 1}
                  className="grid grid-cols-[36px_minmax(0,1fr)] gap-3 rounded-xs px-1 hover:bg-hover"
                >
                  <span className="text-right text-faint select-none">
                    {index + 1}
                  </span>
                  <span className="break-words whitespace-pre-wrap text-ink">
                    {line || " "}
                  </span>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>
      )}
    </div>
  )
}
