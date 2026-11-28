import * as React from "react"

import type { ThemeMode } from "@/lib/app-store"
import { tokenizeCodeLine } from "@/lib/file-icon-theme"
import {
  highlightCodeLines,
  type HighlightedToken,
} from "@/lib/shiki-highlighter"

function tokenizeLineFallback(line: string): HighlightedToken[] {
  const raw = tokenizeCodeLine(line)
  if (raw.length === 0) {
    return [{ content: "", tokenClass: "text-[var(--code-plain)]" }]
  }
  return raw.map((tok) => ({
    content: tok.text,
    tokenClass: tok.className,
  }))
}

export interface UseHighlightedCodeOptions {
  /** Debounce async Shiki tokenization during rapid typing (default 0ms for read-only). */
  debounceMs?: number
  /** Disable Shiki pass (e.g., for binary placeholders). */
  disabled?: boolean
}

/**
 * Shared syntax-highlighting hook reusing `tokenizeCodeLine` (instant 0ms fallback)
 * and `highlightCodeLines` (Shiki with LRU cache). Used by `SourceCodeEditor`,
 * `CodeViewer`, and `FilesTabPanel` so preview and edit modes share identical coloring.
 */
export function useHighlightedCodeLines(
  lines: string[],
  language: string,
  theme: ThemeMode,
  options: UseHighlightedCodeOptions = {}
): HighlightedToken[][] {
  const { debounceMs = 0, disabled = false } = options

  const source = React.useMemo(() => lines.join("\n"), [lines])
  const highlightKey = `${language}::${theme}::${source}`

  const fallbackTokens = React.useMemo<HighlightedToken[][]>(
    () => lines.map(tokenizeLineFallback),
    [lines]
  )

  const [shikiResult, setShikiResult] = React.useState<{
    key: string
    tokens: HighlightedToken[][]
  } | null>(null)

  React.useEffect(() => {
    if (disabled || lines.length === 0) return
    let cancelled = false

    const runHighlight = () => {
      void highlightCodeLines(lines, language, theme)
        .then((tokens) => {
          if (!cancelled) {
            setShikiResult({ key: highlightKey, tokens })
          }
        })
        .catch(() => {
          // Keep synchronous fallback tokenizer on unsupported languages/tests
        })
    }

    if (debounceMs > 0) {
      const timer = window.setTimeout(runHighlight, debounceMs)
      return () => {
        cancelled = true
        window.clearTimeout(timer)
      }
    }

    runHighlight()
    return () => {
      cancelled = true
    }
  }, [debounceMs, disabled, highlightKey, language, lines, theme])

  if (
    !disabled &&
    shikiResult &&
    shikiResult.key === highlightKey &&
    shikiResult.tokens.length === lines.length
  ) {
    return shikiResult.tokens
  }

  return fallbackTokens
}
