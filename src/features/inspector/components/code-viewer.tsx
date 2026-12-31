import * as React from "react"

import { ErrorState } from "@/components/ui/error-state"
import { ContextSkeleton } from "@/components/ui/page-skeletons"
import { ScrollArea } from "@/components/ui/scroll-area"
import { TechFileBadge } from "@/components/ui/tech-file-badge"
import { useAppStore } from "@/lib/app-store"
import { cn } from "@/lib/utils"

import {
  useCodeFile,
  useInspectorState,
  usePrefetchCodeFile,
} from "../hooks/use-context-stats"
import { useHighlightedCodeLines } from "../hooks/use-highlighted-code"
import { SourceCodeEditor } from "./source-code-editor"

export interface CodeViewerProps {
  className?: string
}

export function CodeViewer({ className }: CodeViewerProps) {
  const activeCodeFile =
    useAppStore((s) => s.activeCodeFile) ??
    (import.meta.env.MODE === "test" ? "lookup.rs" : "")
  const activeCodeLine = useAppStore((s) => s.activeCodeLine)
  const theme = useAppStore((s) => s.theme)
  const openCodeFile = useAppStore((s) => s.openCodeFile)

  const { data: inspector, isLoading: isStateLoading } = useInspectorState()
  const {
    data: fetchedFile,
    isError,
    error,
    refetch,
  } = useCodeFile(activeCodeFile)
  const prefetchCodeFile = usePrefetchCodeFile()

  const highlightedLineRef = React.useRef<HTMLDivElement | null>(null)

  const codeSpec =
    fetchedFile ??
    (activeCodeFile ? inspector?.codeFiles[activeCodeFile] : undefined)

  const fileKeys = React.useMemo(
    () => (inspector ? Object.keys(inspector.codeFiles) : []),
    [inspector]
  )

  const emptyLines = React.useMemo<string[]>(() => [], [])
  const renderedLines = useHighlightedCodeLines(
    codeSpec?.lines ?? emptyLines,
    codeSpec?.language ?? "typescript",
    theme,
    { rawFallback: true, disabled: !codeSpec || Boolean(codeSpec.isBinary) }
  )

  React.useEffect(() => {
    if (!activeCodeLine || !highlightedLineRef.current) return
    if (typeof highlightedLineRef.current.scrollIntoView === "function") {
      highlightedLineRef.current.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      })
    }
  }, [activeCodeFile, activeCodeLine, codeSpec?.pill])

  if (isStateLoading && !codeSpec) {
    return <ContextSkeleton />
  }

  if (isError && !codeSpec) {
    return (
      <div className="p-4">
        <ErrorState
          title="Unable to load code file"
          description={
            error instanceof Error
              ? error.message
              : "Failed to read file contents from workspace."
          }
          actionLabel="Retry"
          onRetry={() => {
            void refetch()
          }}
        />
      </div>
    )
  }

  if (!codeSpec) {
    return <ContextSkeleton />
  }

  return (
    <div
      data-testid="inspector-code-viewer"
      className={cn("flex min-h-0 flex-1 flex-col bg-pane", className)}
    >
      {/* File tab switcher */}
      <div
        role="tablist"
        aria-label="Referenced code files"
        className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-hairline px-3 py-2"
      >
        {fileKeys.map((fileKey) => {
          const isActive = activeCodeFile === fileKey
          const targetDefaultLine =
            inspector?.codeFiles[fileKey]?.defaultLine ?? 1
          return (
            <button
              key={fileKey}
              type="button"
              role="tab"
              aria-selected={isActive}
              onMouseEnter={() => prefetchCodeFile(fileKey)}
              onFocus={() => prefetchCodeFile(fileKey)}
              onClick={() => openCodeFile(fileKey, targetDefaultLine)}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-[7px] border px-2 py-1 font-mono text-[11px] whitespace-nowrap transition-colors",
                isActive
                  ? "border-premium bg-active text-ink"
                  : "border-transparent text-muted-ink hover:bg-hover hover:text-ink"
              )}
            >
              <TechFileBadge path={fileKey} className="size-3.5" />
              <span>{fileKey}</span>
            </button>
          )
        })}
      </div>

      {/* Shared File Header, Direct Editor & Shiki Read-Only View */}
      <SourceCodeEditor
        fileKey={activeCodeFile}
        file={codeSpec}
        onReload={refetch}
        vsCodeLine={activeCodeLine ?? codeSpec.defaultLine}
        vsCodeLabel="VS Code"
        pathTestId="code-viewer-path"
        headerClassName="border-hairline"
        renderReadOnlyView={({ wordWrap, canEdit, onStartEditing }) => (
          <ScrollArea className="min-h-0 flex-1">
            <div
              role="region"
              aria-label={`Source code for ${codeSpec.pill}`}
              className="py-2.5 pb-4 font-mono text-xs leading-[1.62]"
            >
              {codeSpec.lines.map((line, index) => {
                const lineNumber = codeSpec.startLine + index
                const isHighlighted = activeCodeLine === lineNumber
                const tokens = renderedLines[index]

                return (
                  <div
                    key={`${codeSpec.pill}-${lineNumber}`}
                    ref={isHighlighted ? highlightedLineRef : undefined}
                    data-line-number={lineNumber}
                    data-highlighted={isHighlighted ? "true" : "false"}
                    onClick={() => openCodeFile(codeSpec.pill, lineNumber)}
                    onDoubleClick={() => {
                      if (canEdit) onStartEditing(lineNumber)
                    }}
                    className={cn(
                      "grid cursor-pointer grid-cols-[42px_minmax(0,1fr)] border-l-2 pr-3.5 transition-colors",
                      wordWrap
                        ? "break-all whitespace-pre-wrap"
                        : "whitespace-pre",
                      isHighlighted
                        ? "border-l-brand bg-brand-softer"
                        : "border-l-transparent hover:bg-hover"
                    )}
                  >
                    <span
                      className={cn(
                        "pr-3 pl-2 text-right select-none tabular-nums",
                        isHighlighted
                          ? "font-semibold text-brand-text"
                          : "text-faint"
                      )}
                    >
                      {lineNumber}
                    </span>
                    <span className="overflow-x-visible text-[var(--code-plain)]">
                      {!tokens ? line || " " : tokens.map((tok, tokenIdx) => (
                        <span
                          key={tokenIdx}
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
          </ScrollArea>
        )}
      />
    </div>
  )
}
