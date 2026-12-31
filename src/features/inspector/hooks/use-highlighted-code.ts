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
  /** Caller renders raw source directly when token spans are unnecessary. */
  rawFallback?: boolean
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
  const { debounceMs = 0, disabled = false, rawFallback = false } = options
  const isPlainText = PLAIN_TEXT_LANGS.has(language.toLowerCase().trim())

  const isTooLargeToHighlight = React.useMemo(() => {
    if (lines.length > (rawFallback ? 1_000 : MAX_HIGHLIGHT_LINES)) return true
    let chars = lines.length - 1
    for (const line of lines) {
      chars += line.length
      if (line.length > MAX_HIGHLIGHT_LINE_LENGTH || chars > (rawFallback ? 64_000 : MAX_HIGHLIGHT_CHARS)) return true
    }
    return false
  }, [lines, rawFallback])

  const skipHighlighting = disabled || isPlainText || isTooLargeToHighlight
  const highlightKey = React.useMemo(() => ({ lines, language, theme }), [lines, language, theme])

  const fallbackTokens = React.useMemo<HighlightedToken[][]>(
    () => {
      if (rawFallback && skipHighlighting) return []
      if (!isPlainText && !isTooLargeToHighlight) return lines.map(tokenizeLineFallback)
      return lines.map((line) => [
        { content: line || " ", tokenClass: "text-[var(--code-plain)]" },
      ])
    },
    [isPlainText, isTooLargeToHighlight, lines, rawFallback, skipHighlighting]
  )

  const [shikiResult, setShikiResult] = React.useState<{
    key: typeof highlightKey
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
