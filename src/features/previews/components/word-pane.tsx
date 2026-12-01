import * as React from "react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  FilePlus2,
  FileText,
  FolderOpen,
  Heading2,
  List,
  ListOrdered,
  Loader2,
  MessageSquareQuote,
  Minus,
  Pencil,
  Pilcrow,
  Save,
  Sparkles,
  Table2,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import {
  ipcClient,
  type OfficeWordBlock,
  type OfficeWordBlockInput,
  type OfficeWordDocumentPayload,
  type OfficeWordTextRun,
} from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { openWordInNativeApp } from "../api/previews-api"

export interface WordPaneProps {
  className?: string
}

type WordZoomOption = "fit" | "90" | "100" | "115"

function computeLiveStats(doc: OfficeWordDocumentPayload) {
  let words = 0
  let paragraphs = 0
  let headings = 0
  let tables = 0

  const count = (t?: string) => {
    if (!t) return
    const trimmed = t.trim()
    if (!trimmed) return
    words += trimmed.split(/\s+/).length
  }

  count(doc.title)
  count(doc.subtitle)
  for (const b of doc.blocks) {
    if (b.type === "heading") {
      headings += 1
      count(b.text)
    } else if (b.type === "paragraph") {
      paragraphs += 1
      count(b.text)
    } else if (b.type === "list") {
      paragraphs += b.items.length
      for (const item of b.items) count(item)
    } else if (b.type === "callout") {
      paragraphs += 1
      count(b.title)
      count(b.text)
    } else if (b.type === "table") {
      tables += 1
      for (const h of b.headers) count(h)
      for (const row of b.rows) {
        for (const c of row) count(c)
      }
    } else if (b.type === "image") {
      count(b.alt)
    }
  }
  return {
    words,
    paragraphs,
    headings,
    tables,
    pages: Math.max(1, Math.ceil(words / 350)),
  }
}

function docToMarkdown(doc: OfficeWordDocumentPayload): string {
  const lines: string[] = [`# ${doc.title}`]
  if (doc.subtitle) lines.push("", `_${doc.subtitle}_`)
  lines.push("")

  for (const b of doc.blocks) {
    if (b.type === "heading") {
      lines.push(`${"#".repeat(b.level + 1)} ${b.text}`, "")
    } else if (b.type === "paragraph") {
      lines.push(b.text, "")
    } else if (b.type === "list") {
      b.items.forEach((item, idx) => {
        lines.push(b.ordered ? `${idx + 1}. ${item}` : `- ${item}`)
      })
      lines.push("")
    } else if (b.type === "callout") {
      if (b.title) lines.push(`> **${b.title}**`)
      lines.push(`> ${b.text}`, "")
    } else if (b.type === "image") {
      lines.push(`![${b.alt ?? "Embedded image"}](${b.dataUrl})`, "")
    } else if (b.type === "divider") {
      lines.push("---", "")
    } else if (b.type === "table") {
      if (b.headers.length > 0) {
        lines.push(`| ${b.headers.join(" | ")} |`)
        lines.push(`| ${b.headers.map(() => "---").join(" | ")} |`)
      }
      for (const row of b.rows) {
        lines.push(`| ${row.join(" | ")} |`)
      }
      lines.push("")
    }
  }
  return lines.join("\n").trim()
}

function renderFormattedRuns(
  text: string,
  runs?: OfficeWordTextRun[]
): React.ReactNode {
  if (!runs || runs.length === 0) {
    return text
  }
  return runs.map((run, idx) => {
    if (run.code) {
      return (
        <code
          key={idx}
          className="rounded border border-hairline bg-inset px-1.5 py-0.5 font-mono text-[0.9em] text-code-fn"
        >
          {run.text}
        </code>
      )
    }
    if (run.href) {
      return (
        <button
          key={idx}
          type="button"
          title={run.href}
          onClick={() => void ipcClient.native.openExternal(run.href!)}
          className={cn(
            "inline cursor-pointer text-office-word underline underline-offset-2 transition-colors hover:text-brand-text",
            run.bold && "font-semibold",
            run.italic && "italic"
          )}
        >
          {run.text}
        </button>
      )
    }
    return (
      <span
        key={idx}
        className={cn(
          run.bold && "font-semibold text-ink",
          run.italic && "italic",
          run.underline && "underline underline-offset-2"
        )}
      >
        {run.text}
      </span>
    )
  })
}

function blocksToInputs(blocks: OfficeWordBlock[]): OfficeWordBlockInput[] {
  return blocks.map((b) => {
    if (b.type === "heading") {
      return { id: b.id, type: "heading", level: b.level, text: b.text, runs: b.runs }
    }
    if (b.type === "paragraph") {
      return {
        id: b.id,
        type: "paragraph",
        text: b.text,
        runs: b.runs,
        align: b.align,
      }
    }
    if (b.type === "list") {
      return { id: b.id, type: "list", ordered: b.ordered, items: b.items }
    }
    if (b.type === "table") {
      return { id: b.id, type: "table", headers: b.headers, rows: b.rows }
    }
    if (b.type === "callout") {
      return { id: b.id, type: "callout", title: b.title, text: b.text }
    }
    if (b.type === "image") {
      return {
        id: b.id,
        type: "image",
        dataUrl: b.dataUrl,
        alt: b.alt,
        widthPx: b.widthPx,
        heightPx: b.heightPx,
      }
    }
    return { id: b.id, type: "divider" }
  })
}

export function WordPane({ className }: WordPaneProps) {
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)
  const liveWordDocument = useAppStore((s) => s.liveWordDocument)
  const liveWordDocumentVersion = useAppStore((s) => s.liveWordDocumentVersion)
  const activeWordFilePath = useAppStore((s) => s.activeWordFilePath)
  const setLiveWordDocument = useAppStore((s) => s.setLiveWordDocument)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const setPendingStreamPrompt = useAppStore((s) => s.setPendingStreamPrompt)

  const [docState, setDocState] =
    React.useState<OfficeWordDocumentPayload | null>(liveWordDocument)
  const [appliedVersion, setAppliedVersion] = React.useState(
    liveWordDocumentVersion
  )
  const [isEditing, setIsEditing] = React.useState(false)
  const [isDirty, setIsDirty] = React.useState(false)
  const [isSaving, setIsSaving] = React.useState(false)
  const [saveConflict, setSaveConflict] = React.useState(false)
  const [lastLoadedRequestPath, setLastLoadedRequestPath] = React.useState<
    string | null
  >(null)
  const [loadErrorState, setLoadErrorState] = React.useState<{
    path: string
    message: string
  } | null>(null)
  const [zoomMode, setZoomMode] = React.useState<WordZoomOption>("fit")
  const [showOutline, setShowOutline] = React.useState(false)
  const [requestEditsOpen, setRequestEditsOpen] = React.useState(false)
  const [editPrompt, setEditPrompt] = React.useState("")

  // Adopt freshly generated/updated Word documents pushed via write_word artifact
  if (liveWordDocumentVersion !== appliedVersion) {
    setAppliedVersion(liveWordDocumentVersion)
    setDocState(liveWordDocument)
    setLastLoadedRequestPath(liveWordDocument?.filePath ?? null)
    setIsDirty(false)
    setSaveConflict(false)
    setLoadErrorState(null)
  }

  const trimmedWordPath = activeWordFilePath?.trim() ?? ""
  const isAlreadyLoaded = Boolean(
    trimmedWordPath &&
      (lastLoadedRequestPath === trimmedWordPath ||
        docState?.filePath === trimmedWordPath)
  )
  const loadError =
    loadErrorState &&
    (!trimmedWordPath || loadErrorState.path === trimmedWordPath)
      ? loadErrorState.message
      : null
  const isLoadingFile = Boolean(
    trimmedWordPath &&
      !isAlreadyLoaded &&
      loadErrorState?.path !== trimmedWordPath
  )

  // Load real .docx from workspace/disk when opened via Files tab, CiteLink, or WorkTrace
  React.useEffect(() => {
    const targetPath = trimmedWordPath
    if (!targetPath || isAlreadyLoaded) return

    let cancelled = false

    void ipcClient.office
      .readWord(targetPath)
      .then((loaded) => {
        if (cancelled) return
        if (loaded) {
          setDocState(loaded)
          setLastLoadedRequestPath(targetPath)
          setIsDirty(false)
          setLoadErrorState(null)
        } else {
          setLoadErrorState({
            path: targetPath,
            message: `Could not read ${targetPath}`,
          })
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoadErrorState({
          path: targetPath,
          message:
            err instanceof Error ? err.message : `Failed to open ${targetPath}`,
        })
      })

    return () => {
      cancelled = true
    }
  }, [isAlreadyLoaded, trimmedWordPath])

  const stats = React.useMemo(
    () => (docState ? computeLiveStats(docState) : null),
    [docState]
  )

  const headings = React.useMemo(
    () =>
      (docState?.blocks ?? []).filter(
        (b): b is Extract<OfficeWordBlock, { type: "heading" }> =>
          b.type === "heading"
      ),
    [docState?.blocks]
  )

  const updateDoc = (
    updater: (prev: OfficeWordDocumentPayload) => OfficeWordDocumentPayload
  ) => {
    setDocState((prev) => {
      if (!prev) return prev
      const next = updater(prev)
      return { ...next, stats: computeLiveStats(next) }
    })
    setIsDirty(true)
  }

  const handleOpenRealWordFile = async () => {
    try {
      const loaded = await ipcClient.office.pickWordFile()
      if (!loaded) return
      setDocState(loaded)
      setLastLoadedRequestPath(loaded.filePath)
      setLiveWordDocument(loaded)
      setIsDirty(false)
      setLoadErrorState(null)
      useAppStore.getState().openWordFile(loaded.filePath, loaded.fileName)
      toast(`Opened Word document: ${loaded.fileName}`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to open Word document"
      )
    }
  }

  const handleCreateBlankDoc = () => {
    const fresh: OfficeWordDocumentPayload = {
      fileName: "Untitled-Document.docx",
      filePath: "",
      title: "Untitled Document",
      subtitle: "Drafted in RayuCode Desktop",
      blocks: [
        { id: `wb_${Date.now()}_1`, type: "heading", level: 1, text: "Overview" },
        {
          id: `wb_${Date.now()}_2`,
          type: "paragraph",
          text: "Start writing here or click Request edits to have RayuCode draft structured sections, tables, and callouts.",
        },
      ],
      stats: { words: 22, paragraphs: 1, headings: 1, tables: 0, pages: 1 },
    }
    setDocState(fresh)
    setIsEditing(true)
    setIsDirty(true)
    setLoadErrorState(null)
  }

  const handleSaveRealWordFile = async (
    options: { overwrite?: boolean } = {}
  ): Promise<string | null> => {
    if (!docState || isSaving) return null
    setIsSaving(true)
    try {
      const res = await ipcClient.office.writeWord({
        filePath: docState.filePath || undefined,
        fileName: docState.fileName.replace(/\.docx$/i, ""),
        title: docState.title || "Untitled Document",
        subtitle: docState.subtitle,
        author: docState.author,
        blocks: blocksToInputs(docState.blocks),
        ...(docState.filePath && docState.mtimeMs !== undefined && !options.overwrite
          ? { expectedMtimeMs: docState.mtimeMs }
          : {}),
      })
      if (res.conflict) {
        setSaveConflict(true)
        toast.error("File changed on disk. Reload it or overwrite.")
        return null
      }
      if (res.ok) {
        const nextDoc: OfficeWordDocumentPayload = res.document ?? {
          ...docState,
          filePath: res.filePath,
          fileName: res.filePath.split(/[\\/]/).pop() || docState.fileName,
          stats: computeLiveStats(docState),
        }
        setDocState(nextDoc)
        setLastLoadedRequestPath(nextDoc.filePath)
        setLiveWordDocument(nextDoc)
        setIsDirty(false)
        setSaveConflict(false)
        if (nextDoc.filePath) {
          useAppStore.getState().openWordFile(nextDoc.filePath, nextDoc.fileName)
        }
        toast.success(`Saved ${nextDoc.fileName} (${res.wordCount} words)`)
        return nextDoc.filePath
      }
      toast.error("Failed to save Word document")
      return null
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save Word document"
      )
      return null
    } finally {
      setIsSaving(false)
    }
  }

  const handleReloadFromDisk = async () => {
    const target = docState?.filePath
    if (!target) return
    try {
      const loaded = await ipcClient.office.readWord(target)
      if (!loaded) return
      setDocState(loaded)
      setLastLoadedRequestPath(loaded.filePath)
      setIsDirty(false)
      setSaveConflict(false)
      toast(`Reloaded ${loaded.fileName} from disk`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reload document")
    }
  }

  const handleOpenInWordApp = async () => {
    if (!docState) {
      toast("No Word document open yet — ask RayuCode to create one or use Open .docx")
      return
    }
    let targetPath = docState.filePath
    if (!targetPath || isDirty) {
      const savedPath = await handleSaveRealWordFile()
      if (!savedPath) return
      targetPath = savedPath
    }
    if (!targetPath) {
      toast.error("Save the document first to open it in Microsoft Word")
      return
    }
    const res = await openWordInNativeApp(targetPath)
    if (res.ok) {
      toast(`Opened ${docState.fileName} in Microsoft Word`)
    } else {
      toast.error(res.error ?? "Could not launch Microsoft Word")
    }
  }

  const handleCopyMarkdown = async () => {
    if (!docState) return
    const md = docToMarkdown(docState)
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(md)
      }
      toast("Copied document as Markdown")
    } catch {
      toast.error("Could not copy to clipboard")
    }
  }

  const handleRequestEditSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = editPrompt.trim()
    if (!trimmed || !docState) return

    if (!activeSessionId) {
      toast.error("Open a conversation first so RayuCode can edit this document")
      return
    }

    const target = docState.filePath
      ? `the Word document at ${docState.filePath}`
      : `the Word document "${docState.title}"`
    const prompt = [
      `Edit ${target} (title: "${docState.title}").`,
      `Requested change: ${trimmed}`,
      docState.filePath
        ? `Apply the change, then call write_word with file_path "${docState.filePath}" so the updated .docx is saved and the Word preview refreshes.`
        : "Apply the change, then call write_word so the updated .docx is saved and the Word preview refreshes.",
    ].join("\n")

    const activeModel =
      useAppStore.getState().sessionModelInfoBySession[activeSessionId]
        ?.model ?? "Default"
    setPendingStreamPrompt({
      sessionId: activeSessionId,
      prompt,
      modelLabel: activeModel,
    })

    setEditPrompt("")
    setRequestEditsOpen(false)
    toast(`Sent edit request for "${docState.title}" to RayuCode`)
  }

  const addBlock = (type: OfficeWordBlock["type"]) => {
    const id = `wb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    let newBlock: OfficeWordBlock
    if (type === "heading") {
      newBlock = { id, type: "heading", level: 2, text: "New Section" }
    } else if (type === "list") {
      newBlock = { id, type: "list", ordered: false, items: ["First item", "Second item"] }
    } else if (type === "callout") {
      newBlock = {
        id,
        type: "callout",
        title: "Key Takeaway",
        text: "Highlight an important note or decision here.",
      }
    } else if (type === "table") {
      newBlock = {
        id,
        type: "table",
        headers: ["Column 1", "Column 2", "Column 3"],
        rows: [
          ["Row 1", "Value", "Notes"],
          ["Row 2", "Value", "Notes"],
        ],
      }
    } else if (type === "divider") {
      newBlock = { id, type: "divider" }
    } else {
      newBlock = { id, type: "paragraph", text: "Enter paragraph text..." }
    }
    updateDoc((prev) => ({
      ...prev,
      blocks: [...prev.blocks, newBlock],
    }))
    setIsEditing(true)
  }

  const updateBlock = (
    blockId: string,
    updater: (block: OfficeWordBlock) => OfficeWordBlock
  ) => {
    updateDoc((prev) => ({
      ...prev,
      blocks: prev.blocks.map((b) => (b.id === blockId ? updater(b) : b)),
    }))
  }

  const moveBlock = (index: number, delta: -1 | 1) => {
    updateDoc((prev) => {
      const target = index + delta
      if (target < 0 || target >= prev.blocks.length) return prev
      const next = [...prev.blocks]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return { ...prev, blocks: next }
    })
  }

  const removeBlock = (blockId: string) => {
    updateDoc((prev) => ({
      ...prev,
      blocks: prev.blocks.filter((b) => b.id !== blockId),
    }))
  }

  const zoomWidthClass =
    zoomMode === "90"
      ? "max-w-[620px]"
      : zoomMode === "100"
        ? "max-w-[740px]"
        : zoomMode === "115"
          ? "max-w-[860px]"
          : "max-w-[700px]"

  if (isLoadingFile && !docState) {
    return (
      <div
        data-testid="word-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-pane px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2 className="size-5 animate-spin text-office-word" aria-hidden="true" />
        <span>Loading Word document...</span>
      </div>
    )
  }

  if (!docState) {
    return (
      <div
        data-testid="word-pane"
        data-empty="true"
        className={cn(
          "relative flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-office-word-soft text-office-word">
          <FileText className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          {loadError ? "Unable to open Word document" : "No Word document open yet"}
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          {loadError ??
            "Ask RayuCode to create a Word document (.docx) or open an existing .docx file from your workspace."}
        </p>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="word-empty-open-btn"
            onClick={() => void handleOpenRealWordFile()}
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            <span>Open .docx</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            data-testid="word-empty-new-btn"
            onClick={handleCreateBlankDoc}
          >
            <FilePlus2 className="size-3.5" aria-hidden="true" />
            <span>New document</span>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div
      data-testid="word-pane"
      data-editing={isEditing ? "true" : "false"}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col bg-pane text-ink",
        className
      )}
    >
      {/* Word Header Strip (--office-word / --office-word-soft semantic tokens) */}
      <div
        style={{
          backgroundColor: "var(--office-word-soft)",
          borderColor: "var(--border)",
        }}
        className="flex flex-wrap items-center gap-2 border-b px-3 py-2 select-none"
      >
        <span
          style={{
            backgroundColor: "var(--office-word)",
            color: "var(--accent-ink)",
          }}
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-[5px] font-mono text-[11px] font-bold"
        >
          W
        </span>
        <span
          style={{ color: "var(--office-word)" }}
          className="min-w-0 truncate text-xs font-semibold"
        >
          {docState.fileName}
        </span>

        {isDirty ? (
          <span
            data-testid="word-unsaved-badge"
            className="inline-flex items-center gap-1 rounded-full border border-warn/30 bg-warn-soft px-2 py-0.5 text-[10px] font-medium text-warn"
          >
            <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />
            Unsaved
          </span>
        ) : (
          <span className="rounded-full border border-hairline bg-canvas/70 px-2 py-0.5 text-[10px] font-medium text-office-word">
            .docx
          </span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Popover open={requestEditsOpen} onOpenChange={setRequestEditsOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="word-request-edits-btn"
                className="h-6 px-2 text-[11px]"
              >
                <Sparkles className="size-3" strokeWidth={1.7} aria-hidden="true" />
                <span>Request edits</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={8}
              className="w-80 rounded-xl border border-premium-hi bg-popover-solid p-3 shadow-rayu-2"
            >
              <form onSubmit={handleRequestEditSubmit} className="space-y-2.5">
                <div className="text-xs font-medium text-ink">
                  Request edits for {docState.fileName}
                </div>
                <input
                  type="text"
                  data-testid="word-request-edits-input"
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  placeholder="Add an executive summary, tighten tone, insert a table..."
                  className="flex h-8 w-full rounded-md border border-hairline bg-inset px-2.5 text-xs text-ink placeholder:text-muted-ink outline-none focus:border-brand"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRequestEditsOpen(false)}
                    className="cursor-pointer rounded-md px-2.5 py-1 text-xs text-muted-ink hover:bg-hover hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="cursor-pointer rounded-md bg-brand px-3 py-1 text-xs font-medium text-brand-ink hover:bg-brand-bright"
                  >
                    Apply edit
                  </button>
                </div>
              </form>
            </PopoverContent>
          </Popover>

          <Button
            type="button"
            variant={isEditing ? "primary" : "outline"}
            size="xs"
            data-testid="word-edit-toggle-btn"
            onClick={() => setIsEditing((prev) => !prev)}
            className="h-6 px-2 text-[11px]"
          >
            {isEditing ? (
              <>
                <Eye className="size-3" strokeWidth={1.65} aria-hidden="true" />
                <span>Preview</span>
              </>
            ) : (
              <>
                <Pencil className="size-3" strokeWidth={1.65} aria-hidden="true" />
                <span>Edit</span>
              </>
            )}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="word-open-file-btn"
            onClick={() => void handleOpenRealWordFile()}
            className="h-6 px-2 text-[11px]"
          >
            <FolderOpen className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Open .docx</span>
          </Button>

          <Button
            type="button"
            variant={isDirty ? "primary" : "outline"}
            size="xs"
            data-testid="word-save-file-btn"
            disabled={isSaving}
            onClick={() => void handleSaveRealWordFile()}
            className="h-6 px-2 text-[11px]"
          >
            {isSaving ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="size-3" strokeWidth={1.65} aria-hidden="true" />
            )}
            <span>Save .docx</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="word-open-native-btn"
            onClick={() => void handleOpenInWordApp()}
            className="h-6 px-2 text-[11px]"
          >
            <ExternalLink className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Open in Word</span>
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

      {saveConflict ? (
        <div
          role="alert"
          data-testid="word-conflict-banner"
          className="flex items-center gap-2 border-b border-warn/30 bg-warn-soft px-3 py-1.5 text-[11px] text-warn"
        >
          <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">
            File changed on disk since you opened it.
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleReloadFromDisk()}
            className="h-6 px-2 text-[11px]"
          >
            Reload
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            onClick={() => void handleSaveRealWordFile({ overwrite: true })}
            className="h-6 px-2 text-[11px]"
          >
            Overwrite
          </Button>
        </div>
      ) : null}

      {/* Document Ribbon Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-hairline bg-chrome px-3 py-1 text-[11px] text-muted-ink select-none">
        {headings.length > 0 && (
          <button
            type="button"
            aria-pressed={showOutline}
            onClick={() => setShowOutline((prev) => !prev)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
              showOutline
                ? "bg-active font-medium text-ink"
                : "text-body hover:bg-hover hover:text-ink"
            )}
          >
            <BookOpen className="size-3" aria-hidden="true" />
            <span>Outline ({headings.length})</span>
          </button>
        )}

        {isEditing && (
          <>
            <span className="h-3.5 w-px bg-hairline" aria-hidden="true" />
            <button
              type="button"
              data-testid="word-add-heading-btn"
              onClick={() => addBlock("heading")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
            >
              <Heading2 className="size-3" aria-hidden="true" />
              <span>Heading</span>
            </button>
            <button
              type="button"
              data-testid="word-add-paragraph-btn"
              onClick={() => addBlock("paragraph")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
            >
              <Pilcrow className="size-3" aria-hidden="true" />
              <span>Paragraph</span>
            </button>
            <button
              type="button"
              onClick={() => addBlock("list")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
            >
              <ListOrdered className="size-3" aria-hidden="true" />
              <span>List</span>
            </button>
            <button
              type="button"
              onClick={() => addBlock("callout")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
            >
              <MessageSquareQuote className="size-3" aria-hidden="true" />
              <span>Callout</span>
            </button>
            <button
              type="button"
              onClick={() => addBlock("table")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
            >
              <Table2 className="size-3" aria-hidden="true" />
              <span>Table</span>
            </button>
            <button
              type="button"
              onClick={() => addBlock("divider")}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
            >
              <Minus className="size-3" aria-hidden="true" />
              <span>Divider</span>
            </button>
          </>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-body hover:bg-hover hover:text-ink"
          >
            <Copy className="size-3" aria-hidden="true" />
            <span>Copy MD</span>
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-hairline bg-raised px-2 py-0.5 font-mono text-[10.5px] text-ink hover:bg-hover"
              >
                <span>{zoomMode === "fit" ? "Fit" : `${zoomMode}%`}</span>
                <ChevronDown className="size-2.5 text-muted-ink" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-28">
              <DropdownMenuItem onClick={() => setZoomMode("fit")}>Fit</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setZoomMode("90")}>90%</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setZoomMode("100")}>100%</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setZoomMode("115")}>115%</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Main Document Body: Optional Outline Rail + Editorial Page Canvas */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showOutline && headings.length > 0 && (
          <aside
            aria-label="Document outline"
            className="w-48 shrink-0 overflow-y-auto border-r border-hairline bg-chrome p-3"
          >
            <div className="mb-2 text-[10.5px] font-semibold tracking-wider text-muted-ink uppercase">
              Outline
            </div>
            <nav className="flex flex-col gap-1">
              {headings.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    const el = document.getElementById(`word-block-${h.id}`)
                    el?.scrollIntoView({ behavior: "smooth", block: "start" })
                  }}
                  style={{ paddingLeft: `${(h.level - 1) * 10}px` }}
                  className="cursor-pointer truncate rounded px-1.5 py-1 text-left text-xs text-body transition-colors hover:bg-hover hover:text-ink"
                >
                  {h.text}
                </button>
              ))}
            </nav>
          </aside>
        )}

        <div
          data-testid="word-document-scroll"
          className="min-h-0 flex-1 overflow-y-auto bg-pane px-5 py-6"
        >
          <article
            data-testid="word-page-sheet"
            className={cn(
              "mx-auto min-h-[540px] w-full rounded-[6px] border border-hairline bg-canvas px-9 py-10 shadow-rayu-2",
              zoomWidthClass
            )}
          >
            {/* Document Title & Subtitle Header */}
            <header className="mb-6 border-b border-hairline pb-5">
              {isEditing ? (
                <div className="space-y-2">
                  <input
                    type="text"
                    aria-label="Document title"
                    value={docState.title}
                    onChange={(e) =>
                      updateDoc((prev) => ({ ...prev, title: e.target.value }))
                    }
                    className="w-full rounded border border-hairline bg-inset px-2.5 py-1.5 text-2xl font-bold tracking-tight text-ink outline-none focus:border-brand"
                  />
                  <input
                    type="text"
                    aria-label="Document subtitle"
                    value={docState.subtitle ?? ""}
                    placeholder="Optional subtitle..."
                    onChange={(e) =>
                      updateDoc((prev) => ({
                        ...prev,
                        subtitle: e.target.value || undefined,
                      }))
                    }
                    className="w-full rounded border border-hairline bg-inset px-2.5 py-1 text-sm text-muted-ink outline-none focus:border-brand"
                  />
                </div>
              ) : (
                <>
                  <h1 className="text-[24px] leading-tight font-bold tracking-tight text-ink">
                    {docState.title}
                  </h1>
                  {docState.subtitle ? (
                    <p className="mt-1.5 text-[14px] leading-relaxed text-muted-ink">
                      {docState.subtitle}
                    </p>
                  ) : null}
                  {docState.author ? (
                    <div className="mt-3 text-[11px] font-medium text-faint">
                      By {docState.author}
                    </div>
                  ) : null}
                </>
              )}
            </header>

            {/* Document Blocks */}
            <div className="flex flex-col gap-4">
              {docState.blocks.map((block, index) => (
                <div
                  key={block.id}
                  id={`word-block-${block.id}`}
                  className={cn(
                    "group relative",
                    isEditing &&
                      "rounded-lg border border-hairline-soft bg-raised/40 p-2.5"
                  )}
                >
                  {isEditing && (
                    <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-medium text-muted-ink select-none">
                      <span className="uppercase">{block.type}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label="Move block up"
                          disabled={index === 0}
                          onClick={() => moveBlock(index, -1)}
                          className="grid size-5 cursor-pointer place-items-center rounded hover:bg-hover hover:text-ink disabled:opacity-35"
                        >
                          <ArrowUp className="size-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Move block down"
                          disabled={index === docState.blocks.length - 1}
                          onClick={() => moveBlock(index, 1)}
                          className="grid size-5 cursor-pointer place-items-center rounded hover:bg-hover hover:text-ink disabled:opacity-35"
                        >
                          <ArrowDown className="size-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label="Delete block"
                          onClick={() => removeBlock(block.id)}
                          className="grid size-5 cursor-pointer place-items-center rounded text-danger hover:bg-danger-soft"
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}

                  {block.type === "heading" &&
                    (isEditing ? (
                      <div className="flex items-center gap-2">
                        <select
                          aria-label="Heading level"
                          value={block.level}
                          onChange={(e) => {
                            const lvl = Number(e.target.value)
                            updateBlock(block.id, () => ({
                              ...block,
                              level: lvl === 2 ? 2 : lvl === 3 ? 3 : 1,
                            }))
                          }}
                          className="h-8 rounded border border-hairline bg-inset px-1.5 font-mono text-xs text-ink"
                        >
                          <option value={1}>H1</option>
                          <option value={2}>H2</option>
                          <option value={3}>H3</option>
                        </select>
                        <input
                          type="text"
                          value={block.text}
                          onChange={(e) =>
                            updateBlock(block.id, () => ({
                              ...block,
                              text: e.target.value,
                              runs: undefined,
                            }))
                          }
                          className="h-8 flex-1 rounded border border-hairline bg-inset px-2.5 text-sm font-semibold text-ink outline-none focus:border-brand"
                        />
                      </div>
                    ) : block.level === 1 ? (
                      <h2 className="mt-2 text-[18px] leading-snug font-bold tracking-tight text-office-word">
                        {renderFormattedRuns(block.text, block.runs)}
                      </h2>
                    ) : block.level === 2 ? (
                      <h3 className="mt-1.5 text-[15.5px] leading-snug font-semibold text-ink">
                        {renderFormattedRuns(block.text, block.runs)}
                      </h3>
                    ) : (
                      <h4 className="mt-1 text-[14px] leading-snug font-semibold text-body">
                        {renderFormattedRuns(block.text, block.runs)}
                      </h4>
                    ))}

                  {block.type === "paragraph" &&
                    (isEditing ? (
                      <textarea
                        rows={Math.max(2, Math.ceil(block.text.length / 72))}
                        value={block.text}
                        onChange={(e) =>
                          updateBlock(block.id, () => ({
                            ...block,
                            text: e.target.value,
                            runs: undefined,
                          }))
                        }
                        className="w-full resize-y rounded border border-hairline bg-inset px-2.5 py-2 text-[13.5px] leading-relaxed text-ink outline-none focus:border-brand"
                      />
                    ) : (
                      <p
                        className={cn(
                          "text-[13.5px] leading-[1.7] text-body",
                          block.align === "center" && "text-center",
                          block.align === "right" && "text-right"
                        )}
                      >
                        {renderFormattedRuns(block.text, block.runs)}
                      </p>
                    ))}

                  {block.type === "list" &&
                    (isEditing ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() =>
                              updateBlock(block.id, () => ({
                                ...block,
                                ordered: !block.ordered,
                              }))
                            }
                            className="cursor-pointer rounded border border-hairline bg-inset px-2 py-0.5 text-body hover:text-ink"
                          >
                            {block.ordered ? "Numbered list" : "Bulleted list"}
                          </button>
                        </div>
                        <textarea
                          rows={Math.max(2, block.items.length)}
                          value={block.items.join("\n")}
                          onChange={(e) =>
                            updateBlock(block.id, () => ({
                              ...block,
                              items: e.target.value.split("\n"),
                            }))
                          }
                          placeholder="One list item per line..."
                          className="w-full resize-y rounded border border-hairline bg-inset px-2.5 py-2 text-[13px] leading-relaxed text-ink outline-none focus:border-brand"
                        />
                      </div>
                    ) : block.ordered ? (
                      <ol className="list-decimal space-y-1.5 pl-6 text-[13.5px] leading-[1.65] text-body">
                        {block.items.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ol>
                    ) : (
                      <ul className="list-disc space-y-1.5 pl-6 text-[13.5px] leading-[1.65] text-body">
                        {block.items.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    ))}

                  {block.type === "callout" &&
                    (isEditing ? (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          value={block.title ?? ""}
                          placeholder="Optional callout title..."
                          onChange={(e) =>
                            updateBlock(block.id, () => ({
                              ...block,
                              title: e.target.value || undefined,
                            }))
                          }
                          className="h-8 w-full rounded border border-hairline bg-inset px-2.5 text-xs font-semibold text-ink outline-none focus:border-brand"
                        />
                        <textarea
                          rows={2}
                          value={block.text}
                          onChange={(e) =>
                            updateBlock(block.id, () => ({
                              ...block,
                              text: e.target.value,
                            }))
                          }
                          className="w-full resize-y rounded border border-hairline bg-inset px-2.5 py-1.5 text-xs leading-relaxed text-ink outline-none focus:border-brand"
                        />
                      </div>
                    ) : (
                      <div
                        style={{
                          borderLeftColor: "var(--office-word)",
                          backgroundColor: "var(--office-word-soft)",
                        }}
                        className="rounded-r-lg border border-l-[3px] border-hairline px-4 py-3 text-[13px] leading-relaxed text-ink"
                      >
                        {block.title ? (
                          <div className="mb-1 text-xs font-semibold text-office-word">
                            {block.title}
                          </div>
                        ) : null}
                        <div className="whitespace-pre-line text-body">
                          {block.text}
                        </div>
                      </div>
                    ))}

                  {block.type === "image" && (
                    <figure
                      data-testid="word-embedded-image"
                      className="my-1 flex flex-col items-center gap-2 rounded-lg border border-hairline bg-inset/60 p-3"
                    >
                      <img
                        src={block.dataUrl}
                        alt={block.alt ?? "Embedded document image"}
                        className="max-h-[420px] max-w-full rounded object-contain"
                      />
                      {block.alt ? (
                        <figcaption className="text-[11px] text-muted-ink">
                          {block.alt}
                        </figcaption>
                      ) : null}
                    </figure>
                  )}

                  {block.type === "divider" && (
                    <hr className="my-1 border-t border-hairline" />
                  )}

                  {block.type === "table" && (
                    <div className="overflow-x-auto rounded-lg border border-hairline">
                      <table className="w-full border-collapse text-left text-xs">
                        {block.headers.length > 0 && (
                          <thead>
                            <tr className="bg-inset text-ink">
                              {block.headers.map((h, cIdx) => (
                                <th
                                  key={cIdx}
                                  className="border-b border-r border-hairline px-3 py-2 font-semibold last:border-r-0"
                                >
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={h}
                                      onChange={(e) => {
                                        const nextHeaders = [...block.headers]
                                        nextHeaders[cIdx] = e.target.value
                                        updateBlock(block.id, () => ({
                                          ...block,
                                          headers: nextHeaders,
                                        }))
                                      }}
                                      className="w-full bg-transparent font-semibold text-ink outline-none"
                                    />
                                  ) : (
                                    h
                                  )}
                                </th>
                              ))}
                            </tr>
                          </thead>
                        )}
                        <tbody>
                          {block.rows.map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              className={cn(
                                "border-b border-hairline-soft last:border-b-0",
                                rIdx % 2 === 1 && "bg-raised/40"
                              )}
                            >
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="border-r border-hairline-soft px-3 py-2 text-body last:border-r-0"
                                >
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={cell}
                                      onChange={(e) => {
                                        const nextRows = block.rows.map((r) => [
                                          ...r,
                                        ])
                                        nextRows[rIdx][cIdx] = e.target.value
                                        updateBlock(block.id, () => ({
                                          ...block,
                                          rows: nextRows,
                                        }))
                                      }}
                                      className="w-full bg-transparent text-ink outline-none"
                                    />
                                  ) : (
                                    cell
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </article>
        </div>
      </div>

      {/* Word Status Strip */}
      <div
        style={{
          backgroundColor: "var(--office-word-soft)",
          color: "var(--office-word)",
        }}
        className="flex h-6 shrink-0 items-center gap-4 border-t border-hairline px-3 font-mono text-[10.5px] font-medium tabular-nums select-none"
      >
        <span>{isEditing ? "Editing" : "Ready"}</span>
        <span className="flex-1" />
        <span data-testid="word-status-words">
          {stats?.words ?? 0} words
        </span>
        <span>{stats?.paragraphs ?? 0} paragraphs</span>
        <span>~{stats?.pages ?? 1} pg</span>
      </div>
    </div>
  )
}
