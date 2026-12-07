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
const PLAIN_TEXT_LANGS = new Set(["text", "txt", "plaintext", "plain"])
const MAX_HIGHLIGHT_CHARS = 262_144
const MAX_HIGHLIGHT_LINES = 5_000
const MAX_HIGHLIGHT_LINE_LENGTH = 8_000

export function useHighlightedCodeLines(
  lines: string[],
  language: string,
  theme: ThemeMode,
  options: UseHighlightedCodeOptions = {}
): HighlightedToken[][] {
  const { debounceMs = 0, disabled = false } = options
  const isPlainText = PLAIN_TEXT_LANGS.has(language.toLowerCase().trim())

  const source = React.useMemo(() => lines.join("\n"), [lines])
  const isTooLargeToHighlight = React.useMemo(() => {
    if (lines.length > MAX_HIGHLIGHT_LINES || source.length > MAX_HIGHLIGHT_CHARS) {
      return true
    }
    for (let i = 0; i < lines.length; i += 1) {
      if ((lines[i]?.length ?? 0) > MAX_HIGHLIGHT_LINE_LENGTH) {
        return true
      }
    }
    return false
  }, [lines, source.length])

  const skipHighlighting = disabled || isPlainText || isTooLargeToHighlight
  const highlightKey = `${language}::${theme}::${isTooLargeToHighlight ? "plain" : source}`

  const fallbackTokens = React.useMemo<HighlightedToken[][]>(
    () =>
      isPlainText || isTooLargeToHighlight
        ? lines.map((line) => [
            { content: line || " ", tokenClass: "text-[var(--code-plain)]" },
          ])
        : lines.map(tokenizeLineFallback),
    [isPlainText, isTooLargeToHighlight, lines]
  )

  const [shikiResult, setShikiResult] = React.useState<{
    key: string
    tokens: HighlightedToken[][]
  } | null>(null)

  React.useEffect(() => {
    if (skipHighlighting || lines.length === 0) return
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
  }, [debounceMs, highlightKey, language, lines, skipHighlighting, theme])

  if (
    !skipHighlighting &&
    shikiResult &&
    shikiResult.key === highlightKey &&
    shikiResult.tokens.length === lines.length
  ) {
    return shikiResult.tokens
  }

  return fallbackTokens
}
