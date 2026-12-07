export type NotebookCellType = "code" | "markdown" | "raw"

export type NotebookOutputItem =
  | {
      kind: "stream"
      streamName: "stdout" | "stderr"
      text: string
    }
  | {
      kind: "image"
      mime: string
      dataUrl: string
      executionCount: number | null
    }
  | {
      kind: "html"
      sanitizedHtml: string
      plainFallback: string
      executionCount: number | null
    }
  | {
      kind: "markdown"
      markdown: string
      executionCount: number | null
    }
  | {
      kind: "json"
      prettyJson: string
      executionCount: number | null
    }
  | {
      kind: "text"
      text: string
      executionCount: number | null
    }
  | {
      kind: "error"
      ename: string
      evalue: string
      traceback: string
    }

export interface NotebookAttachmentImage {
  name: string
  mime: string
  dataUrl: string
}

export interface ParsedNotebookCell {
  id: string
  index: number
  cellType: NotebookCellType
  source: string
  executionCount: number | null
  outputs: NotebookOutputItem[]
  attachments: NotebookAttachmentImage[]
}

export interface ParsedNotebookDocument {
  nbformat: number
  nbformatMinor: number
  kernelDisplayName: string
  language: string
  cells: ParsedNotebookCell[]
  codeCellCount: number
  markdownCellCount: number
  rawCellCount: number
  outputCount: number
}

export type ParseNotebookResult =
  | { ok: true; notebook: ParsedNotebookDocument }
  | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function joinMultiline(value: unknown): string {
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    return value
      .filter((part): part is string => typeof part === "string")
      .join("")
  }
  return ""
}

/**
 * Strip ANSI CSI/OSC escape sequences without using control-character regexes
 * (keeps ESLint `no-control-regex` clean and avoids ReDoS on huge outputs).
 */
export function stripAnsiCodes(input: string): string {
  if (!input) return ""
  let out = ""
  let i = 0
  const len = input.length

  while (i < len) {
    const code = input.charCodeAt(i)
    if (code === 0x1b) {
      const next = i + 1 < len ? input.charCodeAt(i + 1) : -1
      // CSI: ESC [ ... (final byte 0x40..0x7E)
      if (next === 0x5b) {
        i += 2
        while (i < len) {
          const c = input.charCodeAt(i)
          i += 1
          if (c >= 0x40 && c <= 0x7e) break
        }
        continue
      }
      // OSC: ESC ] ... (BEL 0x07 or ST ESC \)
      if (next === 0x5d) {
        i += 2
        while (i < len) {
          const c = input.charCodeAt(i)
          if (c === 0x07) {
            i += 1
            break
          }
          if (c === 0x1b && i + 1 < len && input.charCodeAt(i + 1) === 0x5c) {
            i += 2
            break
          }
          i += 1
        }
        continue
      }
      // Two-byte escape sequence
      i += next >= 0 ? 2 : 1
      continue
    }

    // Handle bare carriage returns used by progress bars (keep final segment)
    if (code === 0x0d && i + 1 < len && input.charCodeAt(i + 1) === 0x0a) {
      i += 1
      continue
    }

    out += input[i]
    i += 1
  }

  return out
}

const SAFE_RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let binary = ""
    const chunkSize = 0x8000
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize)
      binary += String.fromCharCode(...slice)
    }
    return btoa(binary)
  }
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0
    const b1 = bytes[i + 1] ?? 0
    const b2 = bytes[i + 2] ?? 0
    const triplet = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f]
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f]
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : "="
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triplet & 0x3f] : "="
  }
  return out
}

function encodeUtf8ToBase64(text: string): string {
  return encodeBytesToBase64(new TextEncoder().encode(text))
}

export function buildSafeNotebookImageUrl(
  mime: string,
  rawPayload: unknown
): string | null {
  const normalizedMime = mime.toLowerCase().trim()
  const joined = joinMultiline(rawPayload).trim()
  if (!joined) return null

  if (SAFE_RASTER_IMAGE_MIMES.has(normalizedMime)) {
    const compact = joined.replace(/\s+/g, "")
    if (!compact || !/^[A-Za-z0-9+/=]+$/.test(compact)) return null
    return `data:${normalizedMime};base64,${compact}`
  }

  if (normalizedMime === "image/svg+xml") {
    // Render SVG strictly via data URI in an <img> element so scripts cannot run
    if (joined.startsWith("<")) {
      return `data:image/svg+xml;base64,${encodeUtf8ToBase64(joined)}`
    }
    const compact = joined.replace(/\s+/g, "")
    if (/^[A-Za-z0-9+/=]+$/.test(compact)) {
      return `data:image/svg+xml;base64,${compact}`
    }
  }

  return null
}

const ALLOWED_HTML_TAGS = new Set([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "colgroup",
  "col",
  "div",
  "span",
  "p",
  "br",
  "hr",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "sub",
  "sup",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "a",
  "img",
])

const DROP_SUBTREE_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "form",
  "input",
  "textarea",
  "select",
  "button",
  "noscript",
  "template",
  "link",
  "meta",
  "base",
  "head",
  "title",
])

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function isSafeHttpHref(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  for (let i = 0; i < trimmed.length; i += 1) {
    const c = trimmed.charCodeAt(i)
    if (c <= 0x20 || c === 0x7f) return false
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:" || parsed.protocol === "http:"
  } catch {
    return false
  }
}

function isSafeInlineImgSrc(raw: string): boolean {
  const trimmed = raw.trim()
  return /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(
    trimmed
  )
}

function serializeSanitizedNode(node: Node): string {
  if (node.nodeType === 3) {
    return escapeHtmlText(node.textContent ?? "")
  }
  if (node.nodeType !== 1) return ""
  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (DROP_SUBTREE_TAGS.has(tag)) return ""

  let childrenHtml = ""
  for (let i = 0; i < el.childNodes.length; i += 1) {
    childrenHtml += serializeSanitizedNode(el.childNodes[i])
  }

  if (!ALLOWED_HTML_TAGS.has(tag)) {
    return childrenHtml
  }

  const attrs: string[] = []
  if (tag === "td" || tag === "th") {
    const colspan = el.getAttribute("colspan")
    if (colspan && /^\d{1,3}$/.test(colspan.trim())) {
      attrs.push(`colspan="${colspan.trim()}"`)
    }
    const rowspan = el.getAttribute("rowspan")
    if (rowspan && /^\d{1,3}$/.test(rowspan.trim())) {
      attrs.push(`rowspan="${rowspan.trim()}"`)
    }
    const scope = el.getAttribute("scope")?.trim().toLowerCase()
    if (scope === "row" || scope === "col" || scope === "rowgroup" || scope === "colgroup") {
      attrs.push(`scope="${scope}"`)
    }
  }

  if (tag === "a") {
    const href = el.getAttribute("href") ?? ""
    if (isSafeHttpHref(href)) {
      attrs.push(`href="${escapeHtmlAttr(href.trim())}"`)
      attrs.push('target="_blank"')
      attrs.push('rel="noopener noreferrer"')
    }
  }

  if (tag === "img") {
    const src = el.getAttribute("src") ?? ""
    if (!isSafeInlineImgSrc(src)) return ""
    attrs.push(`src="${escapeHtmlAttr(src.replace(/\s+/g, ""))}"`)
    const alt = el.getAttribute("alt")
    if (alt) attrs.push(`alt="${escapeHtmlAttr(alt.slice(0, 200))}"`)
  }

  const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : ""
  if (tag === "br" || tag === "hr" || tag === "img" || tag === "col") {
    return `<${tag}${attrStr} />`
  }
  return `<${tag}${attrStr}>${childrenHtml}</${tag}>`
}

/**
 * Strictly sanitize Jupyter `text/html` output (e.g. pandas DataFrames) using
 * an allowlist DOM walk so scripts, styles, iframes, and event handlers are stripped.
 */
export function sanitizeNotebookHtml(rawHtml: string): string {
  const trimmed = rawHtml.trim()
  if (!trimmed) return ""
  if (typeof DOMParser === "undefined") {
    return escapeHtmlText(trimmed.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim())
  }
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(trimmed, "text/html")
    let out = ""
    for (let i = 0; i < doc.body.childNodes.length; i += 1) {
      out += serializeSanitizedNode(doc.body.childNodes[i])
    }
    return out.trim()
  } catch {
    return escapeHtmlText(trimmed)
  }
}

function normalizeKernelLanguage(rawLang: string): string {
  const lower = rawLang.trim().toLowerCase()
  if (!lower) return "python"
  if (lower.startsWith("python") || lower === "py" || lower === "ipython") {
    return "python"
  }
  if (lower === "typescript" || lower === "ts") return "typescript"
  if (lower === "javascript" || lower === "js" || lower === "node") {
    return "javascript"
  }
  if (lower === "rust" || lower === "rs") return "rust"
  if (lower === "bash" || lower === "sh" || lower === "shell" || lower === "zsh") {
    return "bash"
  }
  if (lower === "sql") return "sql"
  if (lower === "go" || lower === "golang") return "go"
  if (lower === "java") return "java"
  if (lower === "kotlin") return "kotlin"
  if (lower === "swift") return "swift"
  if (lower === "ruby") return "ruby"
  if (lower === "php") return "php"
  if (lower === "c++" || lower === "cpp") return "cpp"
  if (lower === "c") return "c"
  if (lower === "c#" || lower === "csharp") return "csharp"
  return lower
}

function parseOutputBundle(
  data: Record<string, unknown>,
  executionCount: number | null
): NotebookOutputItem | null {
  // Prefer rich visual outputs first
  for (const mime of [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
  ]) {
    if (mime in data) {
      const dataUrl = buildSafeNotebookImageUrl(mime, data[mime])
      if (dataUrl) {
        return { kind: "image", mime, dataUrl, executionCount }
      }
    }
  }

  if ("text/html" in data) {
    const rawHtml = joinMultiline(data["text/html"])
    const sanitizedHtml = sanitizeNotebookHtml(rawHtml)
    const plainFallback = stripAnsiCodes(joinMultiline(data["text/plain"]))
    if (sanitizedHtml) {
      return {
        kind: "html",
        sanitizedHtml,
        plainFallback,
        executionCount,
      }
    }
  }

  if ("text/markdown" in data) {
    const markdown = joinMultiline(data["text/markdown"]).trim()
    if (markdown) {
      return { kind: "markdown", markdown, executionCount }
    }
  }

  if ("application/json" in data) {
    try {
      const rawJson = data["application/json"]
      const prettyJson =
        typeof rawJson === "string"
          ? JSON.stringify(JSON.parse(rawJson), null, 2)
          : JSON.stringify(rawJson, null, 2)
      if (prettyJson) {
        return { kind: "json", prettyJson, executionCount }
      }
    } catch {
      // fall through to text/plain
    }
  }

  if ("text/plain" in data) {
    const text = stripAnsiCodes(joinMultiline(data["text/plain"]))
    if (text) {
      return { kind: "text", text, executionCount }
    }
  }

  return null
}

function parseCellOutput(raw: unknown): NotebookOutputItem | null {
  if (!isRecord(raw)) return null
  const outputType =
    typeof raw.output_type === "string" ? raw.output_type.toLowerCase() : ""

  if (outputType === "stream") {
    const streamName =
      raw.name === "stderr" || raw.stream === "stderr" ? "stderr" : "stdout"
    const text = stripAnsiCodes(joinMultiline(raw.text))
    if (!text) return null
    return { kind: "stream", streamName, text }
  }

  if (outputType === "error" || outputType === "pyerr") {
    const ename = typeof raw.ename === "string" ? raw.ename : "Error"
    const evalue = typeof raw.evalue === "string" ? stripAnsiCodes(raw.evalue) : ""
    const tracebackLines = Array.isArray(raw.traceback)
      ? raw.traceback.filter((line): line is string => typeof line === "string")
      : []
    const traceback = stripAnsiCodes(tracebackLines.join("\n"))
    return { kind: "error", ename, evalue, traceback }
  }

  if (
    outputType === "execute_result" ||
    outputType === "display_data" ||
    outputType === "pyout"
  ) {
    const executionCount =
      typeof raw.execution_count === "number"
        ? raw.execution_count
        : typeof raw.prompt_number === "number"
          ? raw.prompt_number
          : null

    if (isRecord(raw.data)) {
      return parseOutputBundle(raw.data, executionCount)
    }

    // nbformat v3 stores MIME keys directly on the output object (png, jpeg, svg, html, text)
    const v3Bundle: Record<string, unknown> = {}
    if ("png" in raw) v3Bundle["image/png"] = raw.png
    if ("jpeg" in raw) v3Bundle["image/jpeg"] = raw.jpeg
    if ("svg" in raw) v3Bundle["image/svg+xml"] = raw.svg
    if ("html" in raw) v3Bundle["text/html"] = raw.html
    if ("text" in raw) v3Bundle["text/plain"] = raw.text
    if (Object.keys(v3Bundle).length > 0) {
      return parseOutputBundle(v3Bundle, executionCount)
    }
  }

  return null
}

function parseCellAttachments(raw: unknown): NotebookAttachmentImage[] {
  if (!isRecord(raw)) return []
  const attachments: NotebookAttachmentImage[] = []
  for (const [name, bundle] of Object.entries(raw)) {
    if (!isRecord(bundle)) continue
    for (const [mime, payload] of Object.entries(bundle)) {
      const dataUrl = buildSafeNotebookImageUrl(mime, payload)
      if (dataUrl) {
        attachments.push({ name, mime, dataUrl })
        break
      }
    }
  }
  return attachments
}

export function parseJupyterNotebook(rawText: string): ParseNotebookResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid notebook JSON",
    }
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: "Notebook root must be a JSON object." }
  }

  const nbformat = typeof parsed.nbformat === "number" ? parsed.nbformat : 4
  const nbformatMinor =
    typeof parsed.nbformat_minor === "number" ? parsed.nbformat_minor : 0

  let rawCells: unknown[] = []
  if (Array.isArray(parsed.cells)) {
    rawCells = parsed.cells
  } else if (Array.isArray(parsed.worksheets)) {
    for (const sheet of parsed.worksheets) {
      if (isRecord(sheet) && Array.isArray(sheet.cells)) {
        rawCells.push(...sheet.cells)
      }
    }
  } else {
    return {
      ok: false,
      error: "File does not contain Jupyter notebook cells.",
    }
  }

  const metadata = isRecord(parsed.metadata) ? parsed.metadata : {}
  const kernelspec = isRecord(metadata.kernelspec) ? metadata.kernelspec : {}
  const languageInfo = isRecord(metadata.language_info)
    ? metadata.language_info
    : {}

  const rawLang =
    (typeof languageInfo.name === "string" && languageInfo.name) ||
    (typeof kernelspec.language === "string" && kernelspec.language) ||
    (typeof kernelspec.name === "string" && kernelspec.name) ||
    "python"

  const kernelDisplayName =
    (typeof kernelspec.display_name === "string" &&
      kernelspec.display_name.trim()) ||
    (typeof languageInfo.name === "string" && languageInfo.name.trim()) ||
    (typeof kernelspec.name === "string" && kernelspec.name.trim()) ||
    "Python"

  const cells: ParsedNotebookCell[] = []
  let codeCellCount = 0
  let markdownCellCount = 0
  let rawCellCount = 0
  let outputCount = 0

  rawCells.forEach((rawCell, index) => {
    if (!isRecord(rawCell)) return
    const rawType =
      typeof rawCell.cell_type === "string"
        ? rawCell.cell_type.toLowerCase()
        : "raw"

    let cellType: NotebookCellType
    let source = joinMultiline(rawCell.source ?? rawCell.input)

    if (rawType === "code") {
      cellType = "code"
      codeCellCount += 1
    } else if (rawType === "markdown") {
      cellType = "markdown"
      markdownCellCount += 1
    } else if (rawType === "heading") {
      cellType = "markdown"
      markdownCellCount += 1
      const level =
        typeof rawCell.level === "number"
          ? Math.max(1, Math.min(6, Math.floor(rawCell.level)))
          : 1
      source = `${"#".repeat(level)} ${source}`
    } else {
      cellType = "raw"
      rawCellCount += 1
    }

    const executionCount =
      typeof rawCell.execution_count === "number"
        ? rawCell.execution_count
        : typeof rawCell.prompt_number === "number"
          ? rawCell.prompt_number
          : null

    const outputs: NotebookOutputItem[] = []
    if (Array.isArray(rawCell.outputs)) {
      for (const rawOutput of rawCell.outputs) {
        const parsedOutput = parseCellOutput(rawOutput)
        if (parsedOutput) {
          outputs.push(parsedOutput)
        }
      }
    }
    outputCount += outputs.length

    const id =
      typeof rawCell.id === "string" && rawCell.id.trim()
        ? rawCell.id.trim()
        : `cell-${index}`

    cells.push({
      id,
      index,
      cellType,
      source,
      executionCount,
      outputs,
      attachments: parseCellAttachments(rawCell.attachments),
    })
  })

  return {
    ok: true,
    notebook: {
      nbformat,
      nbformatMinor,
      kernelDisplayName,
      language: normalizeKernelLanguage(rawLang),
      cells,
      codeCellCount,
      markdownCellCount,
      rawCellCount,
      outputCount,
    },
  }
}
