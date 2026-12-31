import * as React from "react"
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Eye,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  Undo2,
  WrapText,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { TechFileBadge } from "@/components/ui/tech-file-badge"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import {
  applyLineEnding,
  detectLineEnding,
  normalizeToLf,
} from "@/lib/platform-paths"
import { cn } from "@/lib/utils"

import { openFileInVSCode } from "../api/inspector-api"
import { useSaveCodeFile } from "../hooks/use-context-stats"
import { useHighlightedCodeLines } from "../hooks/use-highlighted-code"
import type { InspectorCodeFile } from "../types"

function formatFileSizeLabel(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return null
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ["KB", "MB", "GB"]
  let value = bytes / 1024
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`
}

function computeCursorPosition(
  value: string,
  selectionStart: number
): { line: number; col: number } {
  const safeOffset = Math.max(0, Math.min(selectionStart, value.length))
  let line = 1
  let start = 0
  while (start < safeOffset) {
    const next = value.indexOf("\n", start)
    if (next === -1 || next >= safeOffset) break
    line++
    start = next + 1
  }
  return { line, col: safeOffset - start + 1 }
}

function applyTabEdit(
  value: string,
  start: number,
  end: number,
  outdent: boolean
): { nextValue: string; nextStart: number; nextEnd: number } {
  const indent = "  "
  if (!outdent && start === end) {
    return {
      nextValue: `${value.slice(0, start)}${indent}${value.slice(end)}`,
      nextStart: start + indent.length,
      nextEnd: start + indent.length,
    }
  }

  const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1
  const blockEndIndex = value.indexOf("\n", end)
  const lineEnd = blockEndIndex === -1 ? value.length : blockEndIndex
  const block = value.slice(lineStart, lineEnd)
  const lines = block.split("\n")

  let firstLineDelta = 0
  let totalDelta = 0
  const transformed = lines.map((line, index) => {
    if (outdent) {
      const removed = line.startsWith(indent)
        ? indent.length
        : line.startsWith("\t") || line.startsWith(" ")
          ? 1
          : 0
      if (index === 0) firstLineDelta = -removed
      totalDelta -= removed
      return line.slice(removed)
    }
    if (index === 0) firstLineDelta = indent.length
    totalDelta += indent.length
    return `${indent}${line}`
  })

  const nextBlock = transformed.join("\n")
  const nextValue = `${value.slice(0, lineStart)}${nextBlock}${value.slice(lineEnd)}`
  const nextStart = Math.max(lineStart, start + firstLineDelta)
  const nextEnd = Math.max(nextStart, end + totalDelta)
  return { nextValue, nextStart, nextEnd }
}

export interface SourceCodeEditorProps {
  fileKey: string
  file: InspectorCodeFile
  onReload?: () => Promise<unknown> | void
  vsCodeLine?: number
  vsCodeLabel?: string
  pathTestId?: string
  headerClassName?: string
  showWordWrapToggle?: boolean
  onDirtyChange?: (dirty: boolean) => void
  renderReadOnlyView: (opts: {
    wordWrap: boolean
    canEdit: boolean
    onStartEditing: (focusLine?: number) => void
  }) => React.ReactNode
}

export function SourceCodeEditor(props: SourceCodeEditorProps) {
  return (
    <SourceCodeEditorInner
      key={`${props.fileKey}::${props.file.path}`}
      {...props}
    />
  )
}

function SourceCodeEditorInner({
  fileKey,
  file,
  onReload,
  vsCodeLine = 1,
  vsCodeLabel,
  pathTestId,
  headerClassName,
  showWordWrapToggle = true,
  onDirtyChange,
  renderReadOnlyView,
}: SourceCodeEditorProps) {
  const saveMutation = useSaveCodeFile()
  const theme = useAppStore((s) => s.theme)
  const openNotebookFile = useAppStore((s) => s.openNotebookFile)
  const isNotebookFile = file.path.toLowerCase().endsWith(".ipynb")
  const sizeLabel = formatFileSizeLabel(file.sizeBytes)
  const rawSavedText = React.useMemo(() => file.lines.join("\n"), [file.lines])
  const originalEol = React.useMemo(
    () => detectLineEnding(rawSavedText),
    [rawSavedText]
  )
  const savedText = React.useMemo(
    () => normalizeToLf(rawSavedText),
    [rawSavedText]
  )
  const canEdit = Boolean(file.path) && !file.isBinary && !file.truncated
  const readOnlyReason = file.isBinary
    ? "Binary files are read-only"
    : file.truncated
      ? sizeLabel
        ? `Large file (${sizeLabel}, >2 MB limit) opens read-only — open in VS Code to edit`
        : "Large files (>2 MB) open read-only — open in VS Code to edit"
      : !file.path
        ? "Select a workspace file to edit"
        : null

  const [isEditing, setIsEditing] = React.useState(false)
  const [draftState, setDraftState] = React.useState<string | null>(null)
  const [copiedPath, setCopiedPath] = React.useState(false)
  const [wordWrap, setWordWrap] = React.useState(false)
  const [cursor, setCursor] = React.useState({ line: 1, col: 1 })
  const [focusLineOnEdit, setFocusLineOnEdit] = React.useState<number | null>(
    null
  )
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const [hasConflict, setHasConflict] = React.useState(false)

  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const gutterRef = React.useRef<HTMLDivElement | null>(null)
  const highlightRef = React.useRef<HTMLPreElement | null>(null)

  const draft = draftState ?? savedText
  const isDirty = isEditing && draft !== savedText

  React.useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  // Focus textarea and jump to clicked line when entering edit mode
  React.useEffect(() => {
    if (!isEditing || !textareaRef.current) return
    const el = textareaRef.current
    el.focus()
    if (focusLineOnEdit && focusLineOnEdit > 1) {
      const lines = el.value.split("\n")
      const clampedLine = Math.min(focusLineOnEdit, lines.length)
      let offset = 0
      for (let i = 0; i < clampedLine - 1; i += 1) {
        offset += (lines[i]?.length ?? 0) + 1
      }
      el.setSelectionRange(offset, offset)
    }
  }, [isEditing, focusLineOnEdit])

  const handleStartEditing = React.useCallback(
    (focusLine?: number) => {
      if (!canEdit) {
        if (readOnlyReason) {
          toast.info(readOnlyReason)
        }
        return
      }
      const nextFocusLine = focusLine && focusLine > 1 ? focusLine : null
      setFocusLineOnEdit(nextFocusLine)
      setCursor({ line: nextFocusLine ?? 1, col: 1 })
      setDraftState(savedText)
      setSaveError(null)
      setHasConflict(false)
      setIsEditing(true)
    },
    [canEdit, readOnlyReason, savedText]
  )

  const handleDiscard = React.useCallback(() => {
    setDraftState(null)
    setFocusLineOnEdit(null)
    setSaveError(null)
    setHasConflict(false)
    setIsEditing(false)
  }, [])

  const handleSave = React.useCallback(
    async (force = false) => {
      if (!canEdit || saveMutation.isPending) return
      if (!force && draft === savedText) return
      setSaveError(null)
      try {
        const res = await saveMutation.mutateAsync({
          fileKey,
          filePath: file.path,
          content: applyLineEnding(draft, originalEol),
          expectedRevision: force ? undefined : file.revision,
          force,
        })
        if (!res.ok) {
          setHasConflict(Boolean(res.conflict))
          const msg = res.error ?? "Failed to save file."
          setSaveError(msg)
          toast.error(msg)
          return
        }
        setDraftState(null)
        setSaveError(null)
        setHasConflict(false)
        toast.success(`Saved ${file.pill}`)
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to save workspace file."
        setSaveError(msg)
        toast.error(msg)
      }
    },
    [
      canEdit,
      draft,
      file.path,
      file.pill,
      file.revision,
      fileKey,
      originalEol,
      saveMutation,
      savedText,
    ]
  )

  const handleReloadFromDisk = React.useCallback(async () => {
    setDraftState(null)
    setFocusLineOnEdit(null)
    setSaveError(null)
    setHasConflict(false)
    setIsEditing(false)
    await onReload?.()
    toast(`Reloaded ${file.pill} from disk`)
  }, [file.pill, onReload])

  const handleCopyPath = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(file.path)
      }
      setCopiedPath(true)
      toast(`Copied path: ${file.path}`)
      window.setTimeout(() => setCopiedPath(false), 1400)
    } catch {
      toast(`Path: ${file.path}`)
    }
  }

  const handleOpenInVSCode = () => {
    void openFileInVSCode(file.path, isEditing ? cursor.line : vsCodeLine)
    toast(
      `Opened ${file.pill}${vsCodeLine > 1 ? `:${vsCodeLine}` : ""} in Visual Studio Code`
    )
  }

  const handleTextareaKeyDown = (
    event: React.KeyboardEvent<HTMLTextAreaElement>
  ) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault()
      void handleSave(false)
      return
    }
    if (event.key === "Escape" && !isDirty) {
      event.preventDefault()
      setIsEditing(false)
      return
    }
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
      const el = event.currentTarget
      const start = el.selectionStart
      const end = el.selectionEnd
      const lineStart = draft.lastIndexOf("\n", Math.max(0, start - 1)) + 1
      const currentLineBeforeCursor = draft.slice(lineStart, start)
      const indentMatch = /^([ \t]*)/.exec(currentLineBeforeCursor)
      const baseIndent = indentMatch ? indentMatch[1] : ""
      const trimmedBefore = currentLineBeforeCursor.trimEnd()
      const opensBlock =
        trimmedBefore.endsWith("{") ||
        trimmedBefore.endsWith("[") ||
        trimmedBefore.endsWith("(")
      const extraIndent = opensBlock ? "  " : ""
      if (baseIndent.length > 0 || extraIndent.length > 0) {
        event.preventDefault()
        const insertion = `\n${baseIndent}${extraIndent}`
        const nextValue = `${draft.slice(0, start)}${insertion}${draft.slice(end)}`
        const nextPos = start + insertion.length
        setDraftState(nextValue)
        requestAnimationFrame(() => {
          if (!textareaRef.current) return
          textareaRef.current.setSelectionRange(nextPos, nextPos)
          setCursor(computeCursorPosition(nextValue, nextPos))
        })
        return
      }
    }
    if (event.key === "Tab") {
      event.preventDefault()
      const el = event.currentTarget
      const { nextValue, nextStart, nextEnd } = applyTabEdit(
        draft,
        el.selectionStart,
        el.selectionEnd,
        event.shiftKey
      )
      setDraftState(nextValue)
      requestAnimationFrame(() => {
        if (!textareaRef.current) return
        textareaRef.current.setSelectionRange(nextStart, nextEnd)
        setCursor(computeCursorPosition(nextValue, nextStart))
      })
    }
  }

  const syncCursorFromElement = (el: HTMLTextAreaElement) => {
    const next = computeCursorPosition(el.value, el.selectionStart)
    setCursor(prev => prev.line === next.line && prev.col === next.col ? prev : next)
  }

  const syncScrollPositions = React.useCallback((el: HTMLTextAreaElement) => {
    if (gutterRef.current) {
      gutterRef.current.scrollTop = el.scrollTop
    }
    if (highlightRef.current) {
      highlightRef.current.scrollTop = el.scrollTop
      highlightRef.current.scrollLeft = el.scrollLeft
    }
  }, [])

  const handleEditorScroll = (event: React.UIEvent<HTMLTextAreaElement>) => {
    syncScrollPositions(event.currentTarget)
  }

  const jumpToLine = (targetLine: number) => {
    const el = textareaRef.current
    if (!el) return
    const lines = draft.split("\n")
    const clampedIdx = Math.max(
      0,
      Math.min(targetLine - file.startLine, lines.length - 1)
    )
    let offset = 0
    for (let i = 0; i < clampedIdx; i += 1) {
      offset += (lines[i]?.length ?? 0) + 1
    }
    el.focus()
    el.setSelectionRange(offset, offset)
    setCursor(computeCursorPosition(draft, offset))
  }

  const editorLines = React.useMemo(
    () => isEditing ? draft.split("\n") : [],
    [draft, isEditing]
  )
  const highlightedEditorLines = useHighlightedCodeLines(
    editorLines,
    file.language,
    theme,
    { debounceMs: 40, rawFallback: true, disabled: !isEditing || Boolean(file.isBinary) }
  )

  React.useLayoutEffect(() => {
    if (isEditing && textareaRef.current) {
      syncScrollPositions(textareaRef.current)
    }
  }, [draft, isEditing, syncScrollPositions, wordWrap])

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-canvas">
      {/* Shared File Header & Edit Controls */}
      <div
        className={cn(
          "flex h-9 shrink-0 items-center gap-1.5 border-b border-hairline-soft bg-canvas px-3.5 text-[12px] text-muted-ink",
          headerClassName
        )}
      >
        <TechFileBadge path={file.path} />
        <span
          data-testid={pathTestId}
          title={file.path}
          className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-body"
        >
          {file.path}
        </span>

        {isDirty ? (
          <span
            data-testid="code-editor-unsaved-badge"
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warn/30 bg-warn-soft px-2 py-0.5 text-[10.5px] font-medium text-warn"
          >
            <span className="size-1.5 rounded-full bg-warn" aria-hidden="true" />
            Unsaved
          </span>
        ) : file.isBinary || file.truncated ? (
          <span className="shrink-0 rounded-full border border-hairline bg-raised px-2 py-0.5 text-[10.5px] text-muted-ink">
            {file.isBinary ? "Binary" : "Read-only"}
          </span>
        ) : null}

        {isEditing ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="code-editor-discard-btn"
              onClick={handleDiscard}
              disabled={saveMutation.isPending}
              className="h-6 px-2 text-[11.5px] text-muted-ink hover:text-ink"
            >
              {isDirty ? (
                <>
                  <Undo2 className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  <span>Discard</span>
                </>
              ) : (
                <>
                  <Eye className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  <span>View</span>
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="xs"
              data-testid="code-editor-save-btn"
              disabled={!isDirty || saveMutation.isPending}
              onClick={() => void handleSave(false)}
              className="h-6 px-2.5 text-[11.5px]"
            >
              {saveMutation.isPending ? (
                <Loader2
                  className="size-3 animate-spin"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              ) : (
                <Save className="size-3" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>{saveMutation.isPending ? "Saving..." : "Save"}</span>
            </Button>
          </div>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Edit file"
                  data-testid="code-editor-edit-btn"
                  disabled={!canEdit}
                  onClick={() => handleStartEditing()}
                  className="h-6 px-2 text-[11.5px] text-body hover:text-ink disabled:opacity-45"
                >
                  <Pencil
                    className="size-3"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Edit</span>
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {readOnlyReason ?? "Edit file directly (Cmd/Ctrl+S to save)"}
            </TooltipContent>
          </Tooltip>
        )}

        {showWordWrapToggle && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Toggle word wrap"
                aria-pressed={wordWrap}
                onClick={() => setWordWrap((prev) => !prev)}
                className={cn(
                  "grid size-6 shrink-0 cursor-pointer place-items-center rounded transition-colors",
                  wordWrap
                    ? "bg-active text-ink"
                    : "text-muted-ink hover:bg-hover hover:text-ink"
                )}
              >
                <WrapText className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Toggle word wrap</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Copy file path"
              onClick={() => void handleCopyPath()}
              className="grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              {copiedPath ? (
                <Check
                  className="size-3 text-brand-text"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <Copy className="size-3" strokeWidth={1.65} aria-hidden="true" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Copy path</TooltipContent>
        </Tooltip>

        {vsCodeLabel ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={handleOpenInVSCode}
            className="h-6 shrink-0 px-2 text-xs text-body hover:text-ink"
          >
            <ExternalLink
              className="size-3"
              strokeWidth={1.65}
              aria-hidden="true"
            />
            <span>{vsCodeLabel}</span>
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Open in VS Code"
                onClick={handleOpenInVSCode}
                className="grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-ink transition-colors hover:bg-hover hover:text-ink"
              >
                <ExternalLink
                  className="size-3"
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Open in VS Code</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Conflict or Error Banner */}
      {hasConflict ? (
        <div
          role="alert"
          data-testid="code-editor-conflict-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-warn/30 bg-warn-soft px-3.5 py-2 text-xs text-warn"
        >
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {saveError ?? "File changed on disk since you opened it."}
            </span>
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="code-editor-reload-btn"
              onClick={() => void handleReloadFromDisk()}
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>Reload</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="xs"
              data-testid="code-editor-overwrite-btn"
              disabled={saveMutation.isPending}
              onClick={() => void handleSave(true)}
            >
              Overwrite
            </Button>
          </div>
        </div>
      ) : saveError ? (
        <div
          role="alert"
          data-testid="code-editor-error-banner"
          className="flex items-center gap-2 border-b border-danger/30 bg-danger-soft px-3.5 py-2 text-xs text-danger"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{saveError}</span>
        </div>
      ) : file.truncated ? (
        <div
          role="status"
          data-testid="code-editor-truncated-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-pane px-3.5 py-1.5 text-xs text-muted-ink"
        >
          <span className="min-w-0 flex-1">
            {sizeLabel
              ? `Showing first 2 MB of ${sizeLabel} file (read-only).`
              : "Large file (>2 MB) truncated to first 2 MB (read-only)."}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {isNotebookFile ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="code-editor-open-notebook-btn"
                onClick={() => openNotebookFile(file.path, file.pill)}
              >
                <Eye className="size-3" aria-hidden="true" />
                <span>View notebook</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleOpenInVSCode}
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Open in VS Code</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Main Editor or Read-Only Highlighted View */}
      {isEditing ? (
        <div className="flex min-h-0 flex-1 flex-col bg-canvas">
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Scroll-synced Line Number Gutter (click any line to jump cursor) */}
            <div
              ref={gutterRef}
              aria-hidden="true"
              className="w-[46px] shrink-0 overflow-hidden border-r border-hairline-soft bg-canvas py-2.5 pr-2.5 pl-1 text-right font-mono text-[11.5px] leading-[21px] text-faint select-none tabular-nums"
            >
              {editorLines.map((_, idx) => {
                const lineNum = file.startLine + idx
                const isActiveLine = lineNum === cursor.line
                return (
                  <div
                    key={lineNum}
                    onClick={() => jumpToLine(lineNum)}
                    className={cn(
                      "h-[21px] cursor-pointer leading-[21px]",
                      isActiveLine
                        ? "font-semibold text-brand-text"
                        : "hover:text-body"
                    )}
                  >
                    {lineNum}
                  </div>
                )
              })}
            </div>

            {/* Live Syntax-Highlighted Code Editor (Shiki backdrop + transparent caret overlay) */}
            <div className="relative min-h-0 flex-1 overflow-hidden bg-canvas">
              <pre
                ref={highlightRef}
                data-testid="source-code-editor-highlight"
                aria-hidden="true"
                style={{ tabSize: 2 }}
                className={cn(
                  "rayu-editor-backdrop pointer-events-none absolute inset-0 m-0 overflow-x-hidden overflow-y-scroll px-3 py-2.5 font-mono text-[12.5px] leading-[21px] text-[var(--code-plain)] select-none",
                  wordWrap
                    ? "whitespace-pre-wrap break-words"
                    : "whitespace-pre"
                )}
              >
                {editorLines.map((rawLine, idx) => {
                  const lineNum = file.startLine + idx
                  const isActiveLine = lineNum === cursor.line
                  const tokens = highlightedEditorLines[idx]
                  const hasVisibleText = rawLine.length > 0
                  return (
                    <div
                      key={idx}
                      data-editor-line={lineNum}
                      className={cn(
                        "-mx-3 px-3 leading-[21px]",
                        isActiveLine && "bg-brand-softer"
                      )}
                    >
                      {hasVisibleText ? (
                        !tokens ? rawLine : tokens.map((tok, tIdx) => (
                          <span
                            key={tIdx}
                            className={tok.tokenClass}
                            style={
                              tok.color ? { color: tok.color } : undefined
                            }
                          >
                            {tok.content}
                          </span>
                        ))
                      ) : (
                        <span>{"\u200B"}</span>
                      )}
                    </div>
                  )
                })}
              </pre>

              <textarea
                ref={textareaRef}
                data-testid="source-code-editor-textarea"
                aria-label={`Edit ${file.pill}`}
                value={draft}
                onChange={(e) => {
                  setDraftState(e.target.value)
                  syncCursorFromElement(e.currentTarget)
                  if (saveError) setSaveError(null)
                }}
                onKeyDown={handleTextareaKeyDown}
                onKeyUp={(e) => syncCursorFromElement(e.currentTarget)}
                onClick={(e) => syncCursorFromElement(e.currentTarget)}
                onSelect={(e) => syncCursorFromElement(e.currentTarget)}
                onScroll={handleEditorScroll}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                wrap={wordWrap ? "soft" : "off"}
                style={{
                  tabSize: 2,
                  caretColor: "var(--text-1)",
                  WebkitTextFillColor: "transparent",
                }}
                className={cn(
                  "relative z-10 h-full w-full resize-none overflow-x-auto overflow-y-scroll bg-transparent px-3 py-2.5 font-mono text-[12.5px] leading-[21px] text-transparent outline-none selection:bg-brand-soft",
                  wordWrap
                    ? "whitespace-pre-wrap break-words"
                    : "whitespace-pre"
                )}
              />
            </div>
          </div>

          {/* IDE Status Strip */}
          <div className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-hairline-soft bg-chrome px-3.5 font-mono text-[11px] text-muted-ink select-none tabular-nums">
            <div className="flex items-center gap-3">
              <span>
                Ln {cursor.line}, Col {cursor.col}
              </span>
              <span>{editorLines.length} lines</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="uppercase">{file.language}</span>
              <span>UTF-8</span>
              <span className="hidden text-faint sm:inline">
                Cmd/Ctrl+S to save
              </span>
            </div>
          </div>
        </div>
      ) : (
        renderReadOnlyView({
          wordWrap,
          canEdit,
          onStartEditing: handleStartEditing,
        })
      )}
    </div>
  )
}
