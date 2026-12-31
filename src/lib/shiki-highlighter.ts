import type { HighlighterCore } from "shiki/core"

import type { ThemeMode } from "./app-store"

export interface HighlightedToken {
  content: string
  color?: string
  tokenClass?: string
}

const MAX_CACHE_ENTRIES = 200
// Token objects dominate dense source; source length dominates minified text.
const MAX_CACHE_TOKENS = 100_000
const MAX_CACHE_CHARS = 2_000_000
let cachedTokens = 0
let cachedChars = 0
const tokenCache = new Map<string, { lines: HighlightedToken[][]; count: number }>()
const pending = new Map<string, Promise<HighlightedToken[][]>>()

const LANG_LOADERS = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
} as const

type SupportedLang = keyof typeof LANG_LOADERS

const LANG_ALIASES: Record<string, SupportedLang> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  typescript: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  jsx: "jsx",
  rs: "rust",
  rust: "rust",
  py: "python",
  python: "python",
  json: "json",
  jsonc: "jsonc",
  ipynb: "json",
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  bash: "bash",
  css: "css",
  scss: "scss",
  less: "css",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sql: "sql",
  go: "go",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  csharp: "csharp",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  kotlin: "kotlin",
  swift: "swift",
  rb: "ruby",
  ruby: "ruby",
  php: "php",
  dockerfile: "dockerfile",
  graphql: "graphql",
  gql: "graphql",
  vue: "vue",
  svelte: "svelte",
  diff: "diff",
}

let highlighterPromise: Promise<HighlighterCore> | null = null
const loadedLangs = new Set<SupportedLang>()

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] =
        await Promise.all([
          import("shiki/core"),
          import("shiki/engine/javascript"),
        ])
      return createHighlighterCore({
        themes: [
          import("shiki/themes/vitesse-dark.mjs"),
          import("shiki/themes/vitesse-light.mjs"),
        ],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      })
    })()
  }
  return highlighterPromise
}

export function detectLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  const ext = lower.includes(".") ? lower.split(".").pop() ?? "" : ""
  return LANG_ALIASES[ext] ?? "typescript"
}

function setCached(key: string, value: HighlightedToken[][]): void {
  const count = value.reduce((total, line) => total + line.length, 0)
  if (count > MAX_CACHE_TOKENS || key.length > MAX_CACHE_CHARS) return
  while (
    tokenCache.size >= MAX_CACHE_ENTRIES ||
    cachedTokens + count > MAX_CACHE_TOKENS ||
    cachedChars + key.length > MAX_CACHE_CHARS
  ) {
    const oldest = tokenCache.entries().next().value
    if (!oldest) break
    tokenCache.delete(oldest[0])
    cachedTokens -= oldest[1].count
    cachedChars -= oldest[0].length
  }
  cachedTokens += count
  cachedChars += key.length
  tokenCache.set(key, { lines: value, count })
}

export async function highlightCodeLines(
  lines: string[],
  language: string,
  theme: ThemeMode
): Promise<HighlightedToken[][]> {
  const lowerLang = language.toLowerCase().trim()
  if (lowerLang === "text" || lowerLang === "txt" || lowerLang === "plaintext") {
    return lines.map((line) => [
      { content: line || " ", tokenClass: "text-[var(--code-plain)]" },
    ])
  }
  const normalizedLang: SupportedLang =
    LANG_ALIASES[lowerLang] ?? "typescript"
  const shikiTheme = theme === "light" ? "vitesse-light" : "vitesse-dark"
  const source = lines.join("\n")
  const cacheKey = `${normalizedLang}::${shikiTheme}::${source}`

  const cached = tokenCache.get(cacheKey)
  if (cached) {
    // Refresh LRU order
    tokenCache.delete(cacheKey)
    tokenCache.set(cacheKey, cached)
    return cached.lines
  }
  const existing = pending.get(cacheKey)
  if (existing) return existing
  const task = tokenize(source, normalizedLang, shikiTheme)
  pending.set(cacheKey, task)
  try {
    const mapped = await task
    setCached(cacheKey, mapped)
    return mapped
  } finally {
    pending.delete(cacheKey)
  }
}

async function tokenize(source: string, normalizedLang: SupportedLang, shikiTheme: string) {
  const highlighter = await getHighlighter()
  if (!loadedLangs.has(normalizedLang)) {
    const langMod = await LANG_LOADERS[normalizedLang]()
    await highlighter.loadLanguage(langMod)
    loadedLangs.add(normalizedLang)
  }

  const result = highlighter.codeToTokens(source, {
    lang: normalizedLang,
    theme: shikiTheme,
  })

  const mapped: HighlightedToken[][] = result.tokens.map((lineTokens) =>
    lineTokens.length > 0
      ? lineTokens.map((tok) => ({
          content: tok.content,
          color: tok.color,
        }))
      : [{ content: " ", tokenClass: "text-[var(--code-plain)]" }]
  )

  return mapped
}
