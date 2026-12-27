import type {
  SdkTool,
  SessionToolDefinition,
  ToolResult,
} from "@rayu-dev/rayucode-sdk"

import type { BrowserCdpController } from "./browser-cdp.js"
import {
  createRealPowerPointDeck,
  formatExcelSummaryForAi,
  formatPowerPointSummaryForAi,
  formatWordSummaryForAi,
  readRealExcelWorkbook,
  readRealPowerPointDeck,
  readRealWordDocument,
  writeRealExcelWorkbook,
  writeRealWordDocument,
  type OfficeExcelWorkbookPayload,
  type OfficePowerPointSlideSpec,
  type OfficeWordBlockInput,
  type OfficeWordDocumentPayload,
} from "./office-bridge.js"
import {
  readCustomTemplates,
  saveCustomTemplate,
} from "./storage-bridge.js"

export type DesktopArtifactEvent =
  | {
      kind: "slide"
      sessionId?: string
      title: string
      filePath: string
      slides: OfficePowerPointSlideSpec[]
    }
  | {
      kind: "excel"
      sessionId?: string
      workbook: OfficeExcelWorkbookPayload
    }
  | {
      kind: "word"
      sessionId?: string
      document: OfficeWordDocumentPayload
    }

export interface DesktopToolDeps {
  getWorkspaceDir: () => string
  getWorkspaceDirForSession?: (sessionId?: string) => string
  /** The browser of the window that shows the chat. */
  getBrowserCdp?: (sessionId?: string) => BrowserCdpController | undefined
  onArtifact?: (artifact: DesktopArtifactEvent) => void
}

export const DESKTOP_TOOL_DEFINITIONS: SessionToolDefinition[] = [
  {
    name: "read_excel",
    description:
      "Read a real .xlsx Microsoft Excel workbook from the workspace or filesystem, returning sheets, cell values, and formulas.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Path to the .xlsx file (relative to workspace or absolute).",
        },
        file_path: {
          type: "string",
          description: "Alias for path.",
        },
      },
    },
  },
  {
    name: "write_excel",
    description:
      "Create or update a real .xlsx Microsoft Excel workbook on disk with worksheets, formatted cells, and real Excel formulas (=SUM, =AVERAGE, etc.).",
    parameters: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Output .xlsx path (relative to workspace or absolute).",
        },
        sheets: {
          type: "array",
          description: "Worksheets to write.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              columns: { type: "array", items: { type: "string" } },
              headers: {
                anyOf: [
                  {
                    type: "object",
                    additionalProperties: { type: "string" },
                  },
                  {
                    type: "array",
                    items: { type: "string" },
                  },
                ],
                description:
                  "Column headers as an object keyed by column letter (e.g. { A: 'Item', B: 'Cost' }) or an ordered array of header strings.",
              },
              rows: {
                type: "array",
                description:
                  "Rows as objects ({ rowNumber, cells, formulas, formats, isTotal }), header-keyed objects, or value arrays.",
                items: {
                  anyOf: [{ type: "object" }, { type: "array" }],
                },
              },
            },
            required: ["name", "headers", "rows"],
          },
        },
      },
      required: ["file_path", "sheets"],
    },
  },
  {
    name: "create_powerpoint",
    description:
      "Create a real .pptx Microsoft PowerPoint presentation on disk with cover, scorecard KPI cards, bullet slides, and speaker notes.",
    parameters: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description:
            "Optional output .pptx path (defaults to ~/.rayu/presentations/<title>.pptx).",
        },
        file_name: {
          type: "string",
          description: "Optional output filename stem.",
        },
        title: {
          type: "string",
          description: "Presentation title.",
        },
        slides: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              kicker: { type: "string" },
              title: { type: "string" },
              subtitle: { type: "string" },
              body: { type: "string" },
              bullets: { type: "array", items: { type: "string" } },
              metrics: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    value: { type: "string" },
                    note: { type: "string" },
                  },
                  required: ["label", "value"],
                },
              },
              notes: { type: "string" },
              layout: {
                type: "string",
                enum: ["cover", "scorecard", "bullets"],
              },
            },
            required: ["title", "body"],
          },
        },
      },
      required: ["title", "slides"],
    },
  },
  {
    name: "read_powerpoint",
    description:
      "Read a real .pptx PowerPoint deck from the workspace or filesystem, returning each slide's title, subtitle, body text, bullets, tables, image count and speaker notes.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Path to the .pptx file (relative to workspace or absolute).",
        },
        file_path: {
          type: "string",
          description: "Alias for path.",
        },
      },
    },
  },
  {
    name: "read_word",
    description:
      "Read a real .docx Microsoft Word document from the workspace or filesystem, returning structured title, headings, paragraphs, lists, callouts, and tables.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Path to the .docx file (relative to workspace or absolute).",
        },
        file_path: {
          type: "string",
          description: "Alias for path.",
        },
      },
    },
  },
  {
    name: "write_word",
    description:
      "Create or update a real .docx Microsoft Word document on disk with styled title, headings, paragraphs, bullet/numbered lists, callout boxes, and tables, and open it in RayuCode Desktop's live Word preview.",
    parameters: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description:
            "Optional output .docx path (relative to workspace or absolute; defaults to ~/.rayu/documents/<title>.docx).",
        },
        file_name: {
          type: "string",
          description: "Optional output filename stem.",
        },
        title: {
          type: "string",
          description: "Document title.",
        },
        subtitle: {
          type: "string",
          description: "Optional document subtitle.",
        },
        author: {
          type: "string",
          description: "Optional author metadata.",
        },
        blocks: {
          type: "array",
          description:
            "Structured document blocks (heading, paragraph, list, table, callout, divider).",
          items: {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "heading",
                  "paragraph",
                  "list",
                  "table",
                  "callout",
                  "divider",
                ],
              },
              level: { type: "integer", minimum: 1, maximum: 3 },
              text: { type: "string" },
              align: { type: "string", enum: ["left", "center", "right"] },
              ordered: { type: "boolean" },
              items: { type: "array", items: { type: "string" } },
              headers: { type: "array", items: { type: "string" } },
              rows: {
                type: "array",
                items: { type: "array", items: { type: "string" } },
              },
              title: { type: "string" },
            },
            required: ["type"],
          },
        },
        sections: {
          type: "array",
          description:
            "Alternative shorthand sections array ({ heading, body, bullets, table }).",
          items: {
            type: "object",
            properties: {
              heading: { type: "string" },
              level: { type: "integer", minimum: 1, maximum: 3 },
              body: { type: "string" },
              bullets: { type: "array", items: { type: "string" } },
              ordered: { type: "boolean" },
              callout: { type: "string" },
              table: {
                type: "object",
                properties: {
                  headers: { type: "array", items: { type: "string" } },
                  rows: {
                    type: "array",
                    items: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
        },
        markdown: {
          type: "string",
          description:
            "Alternative Markdown body automatically converted into styled Word headings, paragraphs, lists, callouts, and tables.",
        },
        content: {
          type: "string",
          description: "Alias for markdown.",
        },
      },
      required: ["title"],
    },
  },
  {
    name: "list_templates",
    description:
      "List saved custom user templates (spreadsheets, presentations, documents) created in RayuCode Desktop so you can follow their structure and styling.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["spreadsheet", "presentation", "document"],
          description: "Optional filter by template kind.",
        },
      },
    },
  },
  {
    name: "save_template",
    description:
      "Save a reusable spreadsheet, presentation, or document template to RayuCode Desktop's persisted template library.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Optional existing template ID to update." },
        kind: {
          type: "string",
          enum: ["spreadsheet", "presentation", "document"],
          description: "Template category.",
        },
        name: { type: "string", description: "Template display name." },
        description: { type: "string", description: "Short summary of the template." },
        prompt_spec: {
          type: "string",
          description: "Detailed template structure, sections, formulas, or styling instructions.",
        },
        promptSpec: {
          type: "string",
          description: "Alias for prompt_spec.",
        },
        accent: {
          type: "string",
          enum: ["emerald", "navy", "amber", "forest", "obsidian"],
          description: "Optional visual accent tag.",
        },
      },
      required: ["kind", "name", "prompt_spec"],
    },
  },
  {
    name: "browser_navigate",
    description:
      "Show a web page to the user in the app's own Browser panel, on the internet or localhost (opens the panel if needed). Use this instead of `open` for pages, including servers you just started.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full URL or domain to load." },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_snapshot",
    description:
      "Inspect the live embedded browser page via Chrome DevTools Protocol Accessibility Tree, returning compact numbered refs ([e1], [e2]...) for clicking and typing.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "browser_click",
    description:
      "Click an interactive element in the embedded browser using its ref from browser_snapshot (e.g. 'e12').",
    parameters: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          description: "Element ref from browser_snapshot.",
        },
      },
      required: ["ref"],
    },
  },
  {
    name: "browser_type",
    description:
      "Type text into an input/searchbox in the embedded browser using its ref from browser_snapshot.",
    parameters: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          description: "Element ref from browser_snapshot.",
        },
        text: { type: "string", description: "Text to type." },
        submit: {
          type: "boolean",
          description: "Press Enter after typing.",
        },
      },
      required: ["ref", "text"],
    },
  },
]

export const DESKTOP_CLOUD_TOOL_SCHEMAS = DESKTOP_TOOL_DEFINITIONS.map(
  (def) => ({
    name: def.name,
    description: def.description,
    input_schema: def.parameters,
  })
)

const DESKTOP_TOOL_NAMES = new Set(DESKTOP_TOOL_DEFINITIONS.map((d) => d.name))

function colIndexToLetter(index: number): string {
  let n = index
  let result = ""
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result || "A"
}

function normalizeExcelSheets(
  rawSheets: unknown[]
): Parameters<typeof writeRealExcelWorkbook>[1]["sheets"] {
  const normalized: Parameters<typeof writeRealExcelWorkbook>[1]["sheets"] = []

  for (let sIdx = 0; sIdx < rawSheets.length; sIdx += 1) {
    const raw = rawSheets[sIdx]
    if (!raw || typeof raw !== "object") continue
    const sheetObj = raw as Record<string, unknown>
    const name =
      typeof sheetObj.name === "string" && sheetObj.name.trim()
        ? sheetObj.name.trim()
        : `Sheet${sIdx + 1}`

    let columns: string[] = []
    const headers: Record<string, string> = {}

    if (Array.isArray(sheetObj.headers)) {
      sheetObj.headers.forEach((h, idx) => {
        const col = colIndexToLetter(idx + 1)
        columns.push(col)
        headers[col] = String(h ?? col)
      })
    } else if (sheetObj.headers && typeof sheetObj.headers === "object") {
      const headerEntries = Object.entries(
        sheetObj.headers as Record<string, unknown>
      )
      for (const [k, v] of headerEntries) {
        headers[k] = String(v ?? k)
      }
      columns =
        Array.isArray(sheetObj.columns) && sheetObj.columns.length > 0
          ? sheetObj.columns.map(String)
          : Object.keys(headers)
    } else if (Array.isArray(sheetObj.columns)) {
      columns = sheetObj.columns.map(String)
      for (const col of columns) {
        headers[col] = col
      }
    }

    const headerNameToCol = new Map<string, string>()
    for (const [col, label] of Object.entries(headers)) {
      headerNameToCol.set(label, col)
      headerNameToCol.set(label.toLowerCase(), col)
    }

    const rawRows = Array.isArray(sheetObj.rows) ? sheetObj.rows : []
    const rows: Parameters<typeof writeRealExcelWorkbook>[1]["sheets"][number]["rows"] =
      []

    for (let rIdx = 0; rIdx < rawRows.length; rIdx += 1) {
      const rawRow = rawRows[rIdx]
      if (Array.isArray(rawRow)) {
        const cells: Record<string, string | number> = {}
        const formulas: Record<string, string> = {}
        rawRow.forEach((val, cIdx) => {
          const col = columns[cIdx] ?? colIndexToLetter(cIdx + 1)
          if (!columns.includes(col)) columns.push(col)
          if (typeof val === "string" && val.trim().startsWith("=")) {
            formulas[col] = val.trim()
            cells[col] = ""
          } else if (typeof val === "number" || typeof val === "string") {
            cells[col] = val
          } else if (val !== null && val !== undefined) {
            cells[col] = String(val)
          }
        })
        rows.push({
          rowNumber: rIdx + 2,
          cells,
          ...(Object.keys(formulas).length > 0 ? { formulas } : {}),
        })
      } else if (rawRow && typeof rawRow === "object") {
        const rowObj = rawRow as Record<string, unknown>
        if (rowObj.cells && typeof rowObj.cells === "object") {
          const cells: Record<string, string | number> = {}
          const formulas: Record<string, string> =
            rowObj.formulas && typeof rowObj.formulas === "object"
              ? { ...(rowObj.formulas as Record<string, string>) }
              : {}
          for (const [k, v] of Object.entries(
            rowObj.cells as Record<string, unknown>
          )) {
            if (typeof v === "string" && v.trim().startsWith("=")) {
              if (!formulas[k]) {
                formulas[k] = v.trim()
              }
              cells[k] = ""
            } else if (typeof v === "number" || typeof v === "string") {
              cells[k] = v
            } else if (v !== null && v !== undefined) {
              cells[k] = String(v)
            }
          }
          rows.push({
            rowNumber:
              typeof rowObj.rowNumber === "number"
                ? rowObj.rowNumber
                : rIdx + 2,
            cells,
            formulas: Object.keys(formulas).length > 0 ? formulas : undefined,
            formats:
              rowObj.formats && typeof rowObj.formats === "object"
                ? (rowObj.formats as Record<
                    string,
                    "currency" | "percent" | "number" | "text"
                  >)
                : undefined,
            isTotal:
              typeof rowObj.isTotal === "boolean" ? rowObj.isTotal : undefined,
          })
        } else {
          // Flat object keyed by column letter or header name
          const cells: Record<string, string | number> = {}
          const formulas: Record<string, string> = {}
          for (const [k, v] of Object.entries(rowObj)) {
            const col =
              k in headers
                ? k
                : (headerNameToCol.get(k) ??
                  headerNameToCol.get(k.toLowerCase()))
            if (!col) continue
            if (typeof v === "string" && v.trim().startsWith("=")) {
              formulas[col] = v.trim()
              cells[col] = ""
            } else if (typeof v === "number" || typeof v === "string") {
              cells[col] = v
            } else if (v !== null && v !== undefined) {
              cells[col] = String(v)
            }
          }
          rows.push({
            rowNumber: rIdx + 2,
            cells,
            ...(Object.keys(formulas).length > 0 ? { formulas } : {}),
          })
        }
      }
    }

    normalized.push({
      name,
      columns: columns.length > 0 ? columns : undefined,
      headers,
      rows,
    })
  }

  return normalized
}

function parseMarkdownToWordBlocks(markdown: string): OfficeWordBlockInput[] {
  const blocks: OfficeWordBlockInput[] = []
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  let i = 0

  while (i < lines.length) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()
    if (!trimmed) {
      i += 1
      continue
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ type: "divider" })
      i += 1
      continue
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level =
        headingMatch[1].length <= 1 ? 1 : headingMatch[1].length === 2 ? 2 : 3
      blocks.push({
        type: "heading",
        level,
        text: headingMatch[2].trim(),
      })
      i += 1
      continue
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""))
        i += 1
      }
      const joined = quoteLines.join("\n").trim()
      if (joined) {
        blocks.push({ type: "callout", text: joined })
      }
      continue
    }

    // Markdown pipe table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())
    ) {
      const parseRow = (line: string) =>
        line
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((cell) => cell.trim())
      const headers = parseRow(trimmed)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().includes("|")) {
        const line = lines[i].trim()
        if (!line) break
        rows.push(parseRow(line))
        i += 1
      }
      blocks.push({ type: "table", headers, rows })
      continue
    }

    // Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""))
        i += 1
      }
      blocks.push({ type: "list", ordered: false, items })
      continue
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ""))
        i += 1
      }
      blocks.push({ type: "list", ordered: true, items })
      continue
    }

    // Regular paragraph (merge consecutive plain lines)
    const paraLines: string[] = [trimmed]
    i += 1
    while (i < lines.length) {
      const next = lines[i].trim()
      if (
        !next ||
        /^#{1,6}\s+/.test(next) ||
        /^[-*+]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next) ||
        next.startsWith(">") ||
        /^[-*_]{3,}$/.test(next)
      ) {
        break
      }
      paraLines.push(next)
      i += 1
    }
    blocks.push({ type: "paragraph", text: paraLines.join(" ") })
  }

  return blocks
}

function normalizeWordBlocks(args: Record<string, unknown>): OfficeWordBlockInput[] {
  const blocks: OfficeWordBlockInput[] = []

  if (Array.isArray(args.blocks)) {
    for (const raw of args.blocks) {
      if (!raw || typeof raw !== "object") continue
      const obj = raw as Record<string, unknown>
      const type = typeof obj.type === "string" ? obj.type.toLowerCase() : "paragraph"
      if (type === "heading") {
        const rawLevel = Number(obj.level)
        const level: 1 | 2 | 3 = rawLevel === 2 ? 2 : rawLevel === 3 ? 3 : 1
        blocks.push({
          type: "heading",
          level,
          text: String(obj.text ?? obj.title ?? "").trim(),
        })
      } else if (type === "list") {
        const items = Array.isArray(obj.items)
          ? obj.items.map((item) => String(item ?? "").trim()).filter(Boolean)
          : []
        if (items.length > 0) {
          blocks.push({
            type: "list",
            ordered: Boolean(obj.ordered),
            items,
          })
        }
      } else if (type === "table") {
        const headers = Array.isArray(obj.headers)
          ? obj.headers.map((h) => String(h ?? ""))
          : []
        const rows = Array.isArray(obj.rows)
          ? obj.rows.map((r) =>
              Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]
            )
          : []
        if (headers.length > 0 || rows.length > 0) {
          blocks.push({ type: "table", headers, rows })
        }
      } else if (type === "callout") {
        blocks.push({
          type: "callout",
          title: typeof obj.title === "string" ? obj.title : undefined,
          text: String(obj.text ?? "").trim(),
        })
      } else if (type === "divider") {
        blocks.push({ type: "divider" })
      } else {
        const text = String(obj.text ?? "").trim()
        if (text) {
          const align =
            obj.align === "center" || obj.align === "right" ? obj.align : "left"
          blocks.push({ type: "paragraph", text, align })
        }
      }
    }
  }

  if (blocks.length === 0 && Array.isArray(args.sections)) {
    for (const raw of args.sections) {
      if (!raw || typeof raw !== "object") continue
      const sec = raw as Record<string, unknown>
      if (typeof sec.heading === "string" && sec.heading.trim()) {
        const rawLevel = Number(sec.level)
        const level: 1 | 2 | 3 = rawLevel === 2 ? 2 : rawLevel === 3 ? 3 : 1
        blocks.push({ type: "heading", level, text: sec.heading.trim() })
      }
      if (typeof sec.body === "string" && sec.body.trim()) {
        for (const para of sec.body.split(/\n{2,}/)) {
          const trimmed = para.trim()
          if (trimmed) blocks.push({ type: "paragraph", text: trimmed })
        }
      }
      if (Array.isArray(sec.bullets) && sec.bullets.length > 0) {
        blocks.push({
          type: "list",
          ordered: Boolean(sec.ordered),
          items: sec.bullets.map((b) => String(b ?? "").trim()).filter(Boolean),
        })
      }
      if (typeof sec.callout === "string" && sec.callout.trim()) {
        blocks.push({ type: "callout", text: sec.callout.trim() })
      }
      if (sec.table && typeof sec.table === "object") {
        const tbl = sec.table as Record<string, unknown>
        const headers = Array.isArray(tbl.headers)
          ? tbl.headers.map((h) => String(h ?? ""))
          : []
        const rows = Array.isArray(tbl.rows)
          ? tbl.rows.map((r) =>
              Array.isArray(r) ? r.map((c) => String(c ?? "")) : [String(r ?? "")]
            )
          : []
        if (headers.length > 0 || rows.length > 0) {
          blocks.push({ type: "table", headers, rows })
        }
      }
    }
  }

  if (blocks.length === 0) {
    const md =
      typeof args.markdown === "string" && args.markdown.trim()
        ? args.markdown
        : typeof args.content === "string" && args.content.trim()
          ? args.content
          : ""
    if (md) {
      blocks.push(...parseMarkdownToWordBlocks(md))
    }
  }

  return blocks
}

export async function executeDesktopTool(
  deps: DesktopToolDeps,
  name: string,
  args: Record<string, unknown>,
  sessionId?: string,
  signal?: AbortSignal
): Promise<ToolResult | null> {
  if (!DESKTOP_TOOL_NAMES.has(name)) {
    return null
  }
  if (signal?.aborted) {
    return { output: "", error: `Tool "${name}" was aborted.` }
  }

  const workspaceDir =
    deps.getWorkspaceDirForSession?.(sessionId) ?? deps.getWorkspaceDir()
  const browserCdp = name.startsWith("browser_")
    ? deps.getBrowserCdp?.(sessionId)
    : undefined

  try {
    switch (name) {
      case "read_excel": {
        const filePath =
          typeof args.path === "string" && args.path.trim()
            ? args.path.trim()
            : typeof args.file_path === "string"
              ? args.file_path.trim()
              : ""
        if (!filePath) return { output: "", error: "path is required" }
        const wb = await readRealExcelWorkbook(workspaceDir, filePath)
        return { output: formatExcelSummaryForAi(wb) }
      }

      case "write_excel": {
        const filePath =
          typeof args.file_path === "string" ? args.file_path.trim() : ""
        const rawSheets = Array.isArray(args.sheets) ? args.sheets : []
        if (!filePath || rawSheets.length === 0) {
          return { output: "", error: "file_path and sheets are required" }
        }
        const sheets = normalizeExcelSheets(rawSheets)
        if (sheets.length === 0) {
          return { output: "", error: "sheets must contain at least one valid sheet" }
        }
        const res = await writeRealExcelWorkbook(workspaceDir, {
          filePath,
          sheets,
        })
        deps.onArtifact?.({
          kind: "excel",
          sessionId,
          workbook: res.workbook,
        })
        return {
          output: `Saved real Excel workbook to ${res.filePath} (${res.sheetCount} sheets, ${res.rowCount} rows).`,
        }
      }

      case "create_powerpoint": {
        const title =
          typeof args.title === "string" && args.title.trim()
            ? args.title.trim()
            : "RayuCode Presentation"
        const slides = Array.isArray(args.slides)
          ? (args.slides as OfficePowerPointSlideSpec[])
          : []
        if (slides.length === 0) {
          return { output: "", error: "slides array is required" }
        }
        const filePath =
          typeof args.file_path === "string" && args.file_path.trim()
            ? args.file_path.trim()
            : undefined
        const fileName =
          typeof args.file_name === "string" && args.file_name.trim()
            ? args.file_name.trim()
            : undefined
        const res = await createRealPowerPointDeck(workspaceDir, {
          filePath,
          fileName,
          title,
          slides,
        })
        deps.onArtifact?.({
          kind: "slide",
          sessionId,
          title: res.title,
          filePath: res.filePath,
          slides: res.slides,
        })
        return {
          output: res.savedAsCopy
            ? `The deck at ${filePath} was made outside RayuCode and these edits (${res.reason ?? "structural change"}) cannot be applied in place without losing its theme. Saved a RayuCode copy to ${res.filePath} (${res.slideCount} slides); the original is unchanged.`
            : res.patched
              ? `Updated text in PowerPoint deck ${res.filePath} in place (${res.slideCount} slides, theme and layouts kept).`
              : `Created real PowerPoint deck at ${res.filePath} (${res.slideCount} slides).`,
        }
      }

      case "read_powerpoint": {
        const filePath =
          typeof args.path === "string" && args.path.trim()
            ? args.path.trim()
            : typeof args.file_path === "string"
              ? args.file_path.trim()
              : ""
        if (!filePath) return { output: "", error: "path is required" }
        const deck = await readRealPowerPointDeck(workspaceDir, filePath)
        return { output: formatPowerPointSummaryForAi(deck) }
      }

      case "read_word": {
        const filePath =
          typeof args.path === "string" && args.path.trim()
            ? args.path.trim()
            : typeof args.file_path === "string"
              ? args.file_path.trim()
              : ""
        if (!filePath) return { output: "", error: "path is required" }
        const doc = await readRealWordDocument(workspaceDir, filePath)
        return { output: formatWordSummaryForAi(doc) }
      }

      case "write_word": {
        const title =
          typeof args.title === "string" && args.title.trim()
            ? args.title.trim()
            : "RayuCode Document"
        const subtitle =
          typeof args.subtitle === "string" && args.subtitle.trim()
            ? args.subtitle.trim()
            : undefined
        const author =
          typeof args.author === "string" && args.author.trim()
            ? args.author.trim()
            : undefined
        const filePath =
          typeof args.file_path === "string" && args.file_path.trim()
            ? args.file_path.trim()
            : typeof args.path === "string" && args.path.trim()
              ? args.path.trim()
              : undefined
        const fileName =
          typeof args.file_name === "string" && args.file_name.trim()
            ? args.file_name.trim()
            : undefined
        const blocks = normalizeWordBlocks(args)
        if (blocks.length === 0) {
          return {
            output: "",
            error: "blocks, sections, or markdown content is required",
          }
        }
        const res = await writeRealWordDocument(workspaceDir, {
          filePath,
          fileName,
          title,
          subtitle,
          author,
          blocks,
        })
        deps.onArtifact?.({
          kind: "word",
          sessionId,
          document: res.document,
        })
        return {
          output: `Saved real Word document to ${res.filePath} (${res.blockCount} blocks, ${res.wordCount} words).`,
        }
      }

      case "list_templates": {
        const kindFilter =
          args.kind === "spreadsheet" ||
          args.kind === "presentation" ||
          args.kind === "document"
            ? args.kind
            : undefined
        const templates = readCustomTemplates().filter((t) =>
          kindFilter ? t.kind === kindFilter : true
        )
        if (templates.length === 0) {
          return {
            output: kindFilter
              ? `No saved ${kindFilter} templates found.`
              : "No saved custom templates found.",
          }
        }
        const lines = templates.map(
          (t) =>
            `- [${t.kind}] ${t.name} (id: ${t.id}): ${t.description}\n  Spec: ${t.promptSpec}`
        )
        return { output: lines.join("\n") }
      }

      case "save_template": {
        const kind =
          args.kind === "spreadsheet" ||
          args.kind === "presentation" ||
          args.kind === "document"
            ? args.kind
            : null
        const templateName =
          typeof args.name === "string" ? args.name.trim() : ""
        const promptSpec =
          typeof args.prompt_spec === "string" && args.prompt_spec.trim()
            ? args.prompt_spec.trim()
            : typeof args.promptSpec === "string"
              ? args.promptSpec.trim()
              : ""
        if (!kind || !templateName || !promptSpec) {
          return {
            output: "",
            error: "kind, name, and prompt_spec are required",
          }
        }
        const description =
          typeof args.description === "string" ? args.description : ""
        const accent =
          args.accent === "emerald" ||
          args.accent === "navy" ||
          args.accent === "amber" ||
          args.accent === "forest" ||
          args.accent === "obsidian"
            ? args.accent
            : undefined
        const saved = saveCustomTemplate({
          id: typeof args.id === "string" ? args.id : undefined,
          kind,
          name: templateName,
          description,
          promptSpec,
          accent,
        })
        const created = saved[0]
        return {
          output: `Saved ${kind} template "${created?.name ?? templateName}" (id: ${created?.id ?? "saved"}). Total templates: ${saved.length}.`,
        }
      }

      case "browser_navigate": {
        if (!browserCdp) {
          return { output: "", error: "Embedded browser CDP is unavailable" }
        }
        const url = typeof args.url === "string" ? args.url.trim() : ""
        if (!url) return { output: "", error: "url is required" }
        const res = await browserCdp.navigate(url)
        return res.ok
          ? { output: `Navigated to ${res.url} (${res.title || "loaded"})` }
          : { output: "", error: res.error ?? "Failed to navigate" }
      }

      case "browser_snapshot": {
        if (!browserCdp) {
          return { output: "", error: "Embedded browser CDP is unavailable" }
        }
        const res = await browserCdp.snapshot()
        return res.ok
          ? {
              output: `URL: ${res.url}\nTitle: ${res.title}\nInteractive refs: ${res.refCount}\n\n${res.tree}`,
            }
          : { output: "", error: res.error ?? "Failed to snapshot page" }
      }

      case "browser_click": {
        if (!browserCdp) {
          return { output: "", error: "Embedded browser CDP is unavailable" }
        }
        const ref = typeof args.ref === "string" ? args.ref.trim() : ""
        if (!ref) return { output: "", error: "ref is required" }
        const res = await browserCdp.click(ref)
        return res.ok
          ? { output: res.message }
          : { output: "", error: res.message }
      }

      case "browser_type": {
        if (!browserCdp) {
          return { output: "", error: "Embedded browser CDP is unavailable" }
        }
        const ref = typeof args.ref === "string" ? args.ref.trim() : ""
        const text = typeof args.text === "string" ? args.text : ""
        const submit = Boolean(args.submit)
        if (!ref) return { output: "", error: "ref is required" }
        const res = await browserCdp.type(ref, text, submit)
        return res.ok
          ? { output: res.message }
          : { output: "", error: res.message }
      }

      default:
        return null
    }
  } catch (err) {
    return {
      output: "",
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function buildDesktopSdkTools(deps: DesktopToolDeps): SdkTool[] {
  return DESKTOP_TOOL_DEFINITIONS.map((def) => ({
    ...def,
    execute: async (input, context) => {
      const result = await executeDesktopTool(
        deps,
        def.name,
        input,
        context.sessionId,
        context.signal
      )
      return result ?? { output: "", error: `Unhandled desktop tool: ${def.name}` }
    },
  }))
}
