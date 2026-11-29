import { useAppStore } from "./app-store"

export type FilePreviewCategory =
  | "folder"
  | "excel"
  | "word"
  | "slide"
  | "video"
  | "audio"
  | "image"
  | "pdf"
  | "data"
  | "markdown"
  | "diagram"
  | "code"

export interface ParsedFileReference {
  raw: string
  cleanPath: string
  basename: string
  ext: string
  line: number | null
  isFolder: boolean
}

const EXCEL_EXTS = new Set([".xlsx", ".xlsm", ".xls", ".csv", ".tsv"])
const WORD_EXTS = new Set([".docx", ".doc"])
const SLIDE_EXTS = new Set([".pptx", ".ppt"])
const VIDEO_EXTS = new Set([
  ".mp4",
  ".m4v",
  ".webm",
  ".mov",
  ".mkv",
  ".ogv",
  ".avi",
])
const AUDIO_EXTS = new Set([
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".flac",
  ".aac",
  ".opus",
])
const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
  ".ico",
  ".svg",
])
const PDF_EXTS = new Set([".pdf"])
const DATA_EXTS = new Set([".json", ".jsonc", ".yaml", ".yml"])
const MARKDOWN_EXTS = new Set([".md", ".mdx"])
const DIAGRAM_EXTS = new Set([".mmd", ".mermaid"])

const CODE_AND_TEXT_EXTS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".rs",
  ".py",
  ".go",
  ".java",
  ".kt",
  ".kts",
  ".swift",
  ".c",
  ".h",
  ".cpp",
  ".cc",
  ".cxx",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".sql",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".xml",
  ".toml",
  ".ini",
  ".conf",
  ".cfg",
  ".env",
  ".txt",
  ".log",
  ".rtf",
  ".vue",
  ".svelte",
  ".astro",
  ".graphql",
  ".gql",
  ".proto",
  ".diff",
  ".patch",
  ".lock",
  ".prisma",
  ".tf",
  ".hcl",
])

export const ALL_RECOGNIZED_FILE_EXTS = new Set<string>([
  ...EXCEL_EXTS,
  ...WORD_EXTS,
  ...SLIDE_EXTS,
  ...VIDEO_EXTS,
  ...AUDIO_EXTS,
  ...IMAGE_EXTS,
  ...PDF_EXTS,
  ...DATA_EXTS,
  ...MARKDOWN_EXTS,
  ...DIAGRAM_EXTS,
  ...CODE_AND_TEXT_EXTS,
])

const KNOWN_EXTENSIONLESS_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "procfile",
  "gemfile",
  "rakefile",
  "vagrantfile",
  "license",
  "readme",
])

// Common un-slashed library/framework names in natural prose that should NOT be auto-linkified
const AMBIGUOUS_PROSE_FRAMEWORK_NAMES = new Set([
  "node.js",
  "next.js",
  "vue.js",
  "nuxt.js",
  "nest.js",
  "three.js",
  "chart.js",
  "anime.js",
  "react.js",
  "express.js",
  "pdf.js",
  "d3.js",
  "day.js",
  "prism.js",
  "mermaid.js",
  "excel.js",
  "pptxgen.js",
  "electron.js",
  "alpine.js",
  "solid.js",
  "svelte.js",
  "reveal.js",
  "highlight.js",
  "lodash.js",
  "moment.js",
  "p5.js",
  "tailwind.css",
])

const SINGLE_LETTER_PROSE_EXTS = new Set([".c", ".h"])

function getExtLower(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? filePath
  const dotIdx = base.lastIndexOf(".")
  if (dotIdx <= 0 || dotIdx === base.length - 1) return ""
  return base.slice(dotIdx).toLowerCase()
}

export function parseFileReference(raw: string): ParsedFileReference {
  let working = raw.trim()
  let wasFileUrl = false

  if (/^file:\/\//i.test(working)) {
    wasFileUrl = true
    try {
      const parsed = new URL(working)
      let decoded = decodeURIComponent(parsed.pathname)
      // On Windows file:///C:/foo becomes /C:/foo -> strip leading slash
      if (/^\/[A-Za-z]:\//.test(decoded)) {
        decoded = decoded.slice(1)
      }
      working = decoded + (parsed.hash || "")
    } catch {
      working = working.replace(/^file:\/\//i, "")
    }
  }

  let line: number | null = null

  // Match #L12 or #L12-L34
  const hashLineMatch = /#L(\d+)(?:-L?\d+)?$/i.exec(working)
  if (hashLineMatch) {
    line = Number.parseInt(hashLineMatch[1], 10)
    working = working.slice(0, hashLineMatch.index)
  } else {
    // Match :42 or :42-58 or :42:10 without clobbering Windows drive prefix (C:\...)
    const colonLineMatch = /^(.+?):(\d+)(?:[-:]\d+)?$/.exec(working)
    if (colonLineMatch && colonLineMatch[1].length > 1) {
      line = Number.parseInt(colonLineMatch[2], 10)
      working = colonLineMatch[1]
    }
  }

  if (!wasFileUrl && /%[0-9A-Fa-f]{2}/.test(working)) {
    try {
      working = decodeURIComponent(working)
    } catch {
      // keep raw path when percent sequence is malformed
    }
  }

  const isFolder =
    working.endsWith("/") &&
    working.length > 1 &&
    !/^[a-z]+:\/\//i.test(working)

  const trimmedNoTrailing = working.replace(/[\\/]+$/, "")
  const basename =
    trimmedNoTrailing.split(/[\\/]/).filter(Boolean).pop() ?? working
  const ext = isFolder ? "" : getExtLower(basename)

  return {
    raw,
    cleanPath: working,
    basename,
    ext,
    line: line !== null && Number.isFinite(line) ? line : null,
    isFolder,
  }
}

export function classifyFilePreviewCategory(
  rawPath: string
): FilePreviewCategory {
  const parsed = parseFileReference(rawPath)
  if (parsed.isFolder) return "folder"
  const { ext } = parsed

  if (EXCEL_EXTS.has(ext)) return "excel"
  if (WORD_EXTS.has(ext)) return "word"
  if (SLIDE_EXTS.has(ext)) return "slide"
  if (VIDEO_EXTS.has(ext)) return "video"
  if (AUDIO_EXTS.has(ext)) return "audio"
  if (IMAGE_EXTS.has(ext)) return "image"
  if (PDF_EXTS.has(ext)) return "pdf"
  if (DATA_EXTS.has(ext)) return "data"
  if (MARKDOWN_EXTS.has(ext)) return "markdown"
  if (DIAGRAM_EXTS.has(ext)) return "diagram"
  return "code"
}

export function isRecognizedFilePath(
  raw: string,
  options?: { allowSpaces?: boolean }
): boolean {
  const trimmed = raw.trim()
  if (!trimmed || (!options?.allowSpaces && /\s/.test(trimmed))) return false
  if (/^(?:https?|mailto|tel|data|javascript):/i.test(trimmed)) return false
  if (trimmed.startsWith("#")) return false

  const parsed = parseFileReference(trimmed)
  if (parsed.isFolder) return true

  // Avoid bare dot-extensions like ".mp4" or ".xlsx"
  if (/^\.[a-z0-9]+$/i.test(parsed.cleanPath)) return false

  const lowerBase = parsed.basename.toLowerCase()
  if (KNOWN_EXTENSIONLESS_FILENAMES.has(lowerBase)) return true

  if (!parsed.ext) return false
  if (!ALL_RECOGNIZED_FILE_EXTS.has(parsed.ext)) return false

  // Guard against common JS/code expressions like `console.log` when no slash is present
  const hasPathSep = /[\\/]/.test(parsed.cleanPath)
  if (!hasPathSep && parsed.ext === ".log" && lowerBase === "console.log") {
    return false
  }
  if (!hasPathSep && parsed.ext === ".env" && lowerBase === "process.env") {
    return false
  }
  if (!hasPathSep && parsed.ext === ".rs" && /^(?:self|super|crate)\.rs$/i.test(lowerBase)) {
    return false
  }

  return true
}

export function isLocalFileLinkUrl(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith("#")) return false
  if (/^(?:https?|mailto|tel|data|javascript|blob):/i.test(trimmed)) {
    return false
  }
  if (/^file:\/\//i.test(trimmed)) return true
  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  ) {
    return true
  }
  return isRecognizedFilePath(trimmed, { allowSpaces: true })
}

export function openFileInPreview(
  rawTarget: string,
  pillLabelOverride?: string
): FilePreviewCategory {
  const parsed = parseFileReference(rawTarget)
  const category = classifyFilePreviewCategory(rawTarget)
  const store = useAppStore.getState()
  const pill = pillLabelOverride?.trim() || parsed.basename || parsed.cleanPath

  switch (category) {
    case "folder":
      store.openRightTab("files", parsed.cleanPath)
      return category
    case "excel":
      store.openExcelFile(parsed.cleanPath, pill)
      return category
    case "word":
      store.openWordFile(parsed.cleanPath, pill)
      return category
    case "slide":
      store.openSlideFile(parsed.cleanPath, pill)
      return category
    case "video":
      store.openVideoFile(parsed.cleanPath, pill)
      return category
    case "audio":
      store.openAudioFile(parsed.cleanPath, pill)
      return category
    case "image":
      store.openImageFile(parsed.cleanPath, pill)
      return category
    case "pdf":
      store.openPdfFile(parsed.cleanPath, pill)
      return category
    case "data":
      store.openDataFile(parsed.cleanPath, pill)
      return category
    case "markdown":
      store.openMarkdownFile(parsed.cleanPath, pill)
      return category
    case "diagram":
      store.openDocPreview("diagram", pill)
      return category
    case "code":
    default:
      store.openCodeFile(parsed.cleanPath, parsed.line)
      return category
  }
}

export type PlainTextSegment =
  | { type: "text"; value: string }
  | { type: "file"; value: string; category: FilePreviewCategory }

// Matches candidate local file paths inside prose without capturing URLs or emails
const PLAIN_FILE_CANDIDATE_RE =
  /(?:^|[\s([{"'`])((?:(?:~\/|\.\.?\/|\/|[A-Za-z]:\\)[A-Za-z0-9._@+\-\\/]*[A-Za-z0-9_-]|[A-Za-z0-9][A-Za-z0-9._@+\-/]*)\.[A-Za-z0-9]{1,8}(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)?)(?=$|[\s)\]}"'`,;!?]|(?:\.(?:\s|$)))/g

export function extractPlainTextFileSegments(text: string): PlainTextSegment[] {
  if (!text || !text.includes(".")) {
    return [{ type: "text", value: text }]
  }

  const segments: PlainTextSegment[] = []
  let lastIndex = 0
  PLAIN_FILE_CANDIDATE_RE.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = PLAIN_FILE_CANDIDATE_RE.exec(text)) !== null) {
    const fullMatch = match[0]
    const candidate = match[1]
    if (!candidate) continue

    const leadingLen = fullMatch.length - candidate.length
    const startIdx = match.index + leadingLen
    const endIdx = startIdx + candidate.length

    // Skip if preceded immediately by `://`, `@`, or word char (e.g. URLs, emails)
    const beforeCtx = text.slice(Math.max(0, startIdx - 12), startIdx)
    if (
      /https?:\/\/[^\s]*$/i.test(beforeCtx) ||
      /@$/.test(beforeCtx) ||
      /www\.$/i.test(beforeCtx)
    ) {
      continue
    }

    // Skip email addresses like user@host.com or version strings like v1.2.3
    if (
      candidate.includes("@") ||
      /^v?\d+\.\d+(?:\.\d+)*$/i.test(candidate)
    ) {
      continue
    }

    // Check if candidate is a recognized file path
    if (!isRecognizedFilePath(candidate)) {
      continue
    }

    // Avoid linkifying well-known framework names ("Node.js", "Next.js") or single-letter
    // extensions (".c", ".h") in plain prose unless written with an explicit path separator.
    const parsedCandidate = parseFileReference(candidate)
    const hasPathSep = /[\\/]/.test(parsedCandidate.cleanPath)
    if (!hasPathSep) {
      if (AMBIGUOUS_PROSE_FRAMEWORK_NAMES.has(parsedCandidate.basename.toLowerCase())) {
        continue
      }
      if (SINGLE_LETTER_PROSE_EXTS.has(parsedCandidate.ext)) {
        continue
      }
    }

    if (startIdx > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, startIdx) })
    }
    segments.push({
      type: "file",
      value: candidate,
      category: classifyFilePreviewCategory(candidate),
    })
    lastIndex = endIdx
  }

  if (segments.length === 0) {
    return [{ type: "text", value: text }]
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) })
  }

  return segments
}
