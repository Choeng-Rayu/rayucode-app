/**
 * In-place save for existing `.docx` files.
 *
 * Instead of regenerating the whole package, the patcher keeps every part
 * (styles, theme, headers, footers, settings, custom XML, media) and only
 * rewrites the body content in `word/document.xml`:
 *
 * - Blocks that come back unchanged keep their original XML byte for byte.
 * - Edited paragraphs, headings, callouts, lists and tables keep their
 *   paragraph, cell and first-run properties; only the text is replaced.
 * - New blocks are rendered fresh. Their hyperlinks, images and numbering
 *   are appended to the existing parts with non-colliding IDs, and any
 *   style ID they reference that the document lacks is appended to
 *   `styles.xml`.
 * - Body elements the preview does not model (empty paragraphs, bookmarks,
 *   content controls, section breaks) stay in place, and the final
 *   `<w:sectPr>` is always preserved.
 */
import {
  appendRelationships,
  decodeXmlEntities,
  ensureContentTypeDefaults,
  escapeXml,
  nextRelationshipId,
  parseOoxmlRelationships,
} from "./ooxml-zip.js"
import type {
  OfficeWordBlock,
  OfficeWordBlockInput,
  OfficeWordTextRun,
} from "./office-bridge.js"

const REL_BASE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const DOC_RELS = "word/_rels/document.xml.rels"

/** Style definitions referenced by freshly rendered blocks. */
export const DEFAULT_WORD_STYLE_DEFS: Record<string, string> = {
  Normal: `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>`,
  Title: `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr><w:rPr><w:b/><w:color w:val="0F172A"/><w:sz w:val="52"/></w:rPr></w:style>`,
  Subtitle: `<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:pPr><w:spacing w:before="0" w:after="240"/></w:pPr><w:rPr><w:color w:val="475569"/><w:sz w:val="26"/></w:rPr></w:style>`,
  Heading1: `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/></w:pPr><w:rPr><w:b/><w:color w:val="1E3A8A"/><w:sz w:val="34"/></w:rPr></w:style>`,
  Heading2: `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="100"/></w:pPr><w:rPr><w:b/><w:color w:val="2B579A"/><w:sz w:val="28"/></w:rPr></w:style>`,
  Heading3: `<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:keepNext/><w:spacing w:before="180" w:after="80"/></w:pPr><w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="24"/></w:rPr></w:style>`,
  ListParagraph: `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:pPr><w:ind w:left="540" w:hanging="260"/><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr></w:style>`,
  Callout: `<w:style w:type="paragraph" w:styleId="Callout"><w:name w:val="Callout"/><w:pPr><w:spacing w:before="140" w:after="140"/></w:pPr><w:rPr><w:color w:val="1E293B"/><w:sz w:val="21"/></w:rPr></w:style>`,
}

export function wordAbstractNumXml(abstractNumId: number, ordered: boolean): string {
  const fmt = ordered
    ? `<w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>`
    : `<w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>`
  return `<w:abstractNum w:abstractNumId="${abstractNumId}"><w:lvl w:ilvl="0"><w:start w:val="1"/>${fmt}<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="540" w:hanging="260"/></w:pPr></w:lvl></w:abstractNum>`
}

// ---------------------------------------------------------------------------
// Rendering contract shared with the from-scratch writer in office-bridge.ts
// ---------------------------------------------------------------------------

export interface WordRenderCtx {
  registerHyperlink: (href: string) => string
  registerImage: (img: { ext: string; mime: string; data: Buffer }) => {
    relId: string
    docPrId: number
  }
  listNumId: (ordered: boolean) => string
}

export interface WordPatchRenderer {
  renderBlocks: (blocks: OfficeWordBlockInput[], ctx: WordRenderCtx) => string[]
  renderRuns: (
    runs: OfficeWordTextRun[],
    registerHyperlink: (href: string) => string
  ) => string
}

/** Reader output plus where each block came from in the body XML. */
export interface ParsedWordBody {
  title: string
  subtitle?: string
  blocks: OfficeWordBlock[]
  /** Offset in `documentXml` where the body content starts / ends. */
  bodyStart: number
  bodyEnd: number
  /** Block id -> start offsets (relative to body content) of source elements. */
  sources: Map<string, number[]>
  titleOffsets: number[]
  subtitleOffsets: number[]
}

// ---------------------------------------------------------------------------
// XML element scanning
// ---------------------------------------------------------------------------

export interface XmlElementSpan {
  tag: string
  start: number
  end: number
}

const TOKEN_RE =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([A-Za-z_][\w:.-]*)(?:\s[^>]*?)?(\/?)>/g

/** Depth-aware list of the top-level elements in an XML fragment. */
export function splitTopLevelElements(xml: string): XmlElementSpan[] {
  const out: XmlElementSpan[] = []
  let depth = 0
  let start = -1
  let tag = ""
  TOKEN_RE.lastIndex = 0
  for (const m of xml.matchAll(TOKEN_RE)) {
    const name = m[2]
    if (name === undefined) continue
    const index = m.index ?? 0
    const isClose = m[1] === "/"
    const isSelf = !isClose && m[3] === "/"
    if (depth === 0) {
      if (isClose) continue
      if (isSelf) {
        out.push({ tag: name, start: index, end: index + m[0].length })
        continue
      }
      start = index
      tag = name
      depth = 1
      continue
    }
    if (isSelf) continue
    depth += isClose ? -1 : 1
    if (depth === 0) out.push({ tag, start, end: index + m[0].length })
  }
  return out
}

/** Direct children of `elementXml` (which must be a single element). */
export function childElements(elementXml: string, tag?: string): Array<{ xml: string; span: XmlElementSpan }> {
  const openEnd = elementXml.indexOf(">")
  if (openEnd < 0 || elementXml[openEnd - 1] === "/") return []
  const closeStart = elementXml.lastIndexOf("</")
  if (closeStart <= openEnd) return []
  const inner = elementXml.slice(openEnd + 1, closeStart)
  return splitTopLevelElements(inner)
    .filter((s) => !tag || s.tag === tag)
    .map((s) => ({
      xml: inner.slice(s.start, s.end),
      span: { tag: s.tag, start: s.start + openEnd + 1, end: s.end + openEnd + 1 },
    }))
}

export function openTag(elementXml: string, fallback: string): string {
  const end = elementXml.indexOf(">")
  if (end < 0) return fallback
  const tag = elementXml.slice(0, end + 1)
  return tag.endsWith("/>") ? `${tag.slice(0, -2)}>` : tag
}

export function firstChild(elementXml: string, tag: string): string {
  return childElements(elementXml, tag)[0]?.xml ?? ""
}

/** First `<w:r>` run in a paragraph, searching through hyperlinks etc. */
function firstRunRPr(pXml: string): string {
  const runMatch = /<w:r(?=[\s>])/.exec(pXml)
  if (!runMatch) return ""
  const fromRun = pXml.slice(runMatch.index)
  const run = splitTopLevelElements(fromRun)[0]
  if (!run) return ""
  return firstChild(fromRun.slice(run.start, run.end), "w:rPr")
}

function renderPlainRuns(text: string, rPr: string): string {
  return text
    .split("\n")
    .map((seg, idx) => {
      const t = `<w:t xml:space="preserve">${escapeXml(seg)}</w:t>`
      return `<w:r>${rPr}${idx === 0 ? "" : "<w:br/>"}${t}</w:r>`
    })
    .join("")
}

function setPStyle(pPr: string, styleId: string): string {
  const styleTag = `<w:pStyle w:val="${styleId}"/>`
  if (!pPr || /^<w:pPr\b[^>]*\/>$/.test(pPr)) return `<w:pPr>${styleTag}</w:pPr>`
  if (/<w:pStyle\b[^>]*\/>/.test(pPr)) return pPr.replace(/<w:pStyle\b[^>]*\/>/, styleTag)
  const openEnd = pPr.indexOf(">")
  return `${pPr.slice(0, openEnd + 1)}${styleTag}${pPr.slice(openEnd + 1)}`
}

function setJustification(pPr: string, align?: string): string {
  let next = pPr.replace(/<w:jc\b[^>]*\/>/g, "")
  if (align !== "center" && align !== "right") return next
  const jc = `<w:jc w:val="${align}"/>`
  if (!next || /^<w:pPr\b[^>]*\/>$/.test(next)) return `<w:pPr>${jc}</w:pPr>`
  const anchor = /<w:(?:textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)\b|<\/w:pPr>/.exec(next)
  if (!anchor) return next
  next = `${next.slice(0, anchor.index)}${jc}${next.slice(anchor.index)}`
  return next
}

// ---------------------------------------------------------------------------
// Block identity
// ---------------------------------------------------------------------------

function normRuns(runs?: OfficeWordTextRun[]) {
  if (!runs || runs.length === 0) return null
  return runs.map((r) => [
    r.text,
    Boolean(r.bold),
    Boolean(r.italic),
    Boolean(r.underline),
    Boolean(r.code),
    r.href ?? "",
  ])
}

/** Content fingerprint used to decide whether a block was edited. */
export function wordBlockSignature(block: OfficeWordBlockInput | OfficeWordBlock): string {
  const b = block as OfficeWordBlockInput
  switch (b.type) {
    case "heading":
      return JSON.stringify(["h", b.level ?? 1, b.text ?? "", normRuns(b.runs)])
    case "paragraph":
      return JSON.stringify([
        "p",
        b.text ?? "",
        normRuns(b.runs),
        b.align === "center" || b.align === "right" ? b.align : "",
      ])
    case "list":
      return JSON.stringify(["l", Boolean(b.ordered), b.items ?? []])
    case "table":
      return JSON.stringify(["t", b.headers ?? [], b.rows ?? []])
    case "callout":
      return JSON.stringify(["c", b.title ?? "", b.text ?? ""])
    case "image":
      return JSON.stringify(["i", b.dataUrl ?? "", b.alt ?? "", b.widthPx ?? 0, b.heightPx ?? 0])
    default:
      return "d"
  }
}

// ---------------------------------------------------------------------------
// In-place block patches (same type, block owns its elements exclusively)
// ---------------------------------------------------------------------------

interface PatchCtx {
  renderRuns: (runs: OfficeWordTextRun[]) => string
}

function patchTextParagraph(
  origXml: string,
  orig: OfficeWordBlock,
  next: OfficeWordBlockInput,
  ctx: PatchCtx
): string {
  let pPr = firstChild(origXml, "w:pPr")
  if (next.type === "heading" && orig.type === "heading" && (next.level ?? 1) !== orig.level) {
    pPr = setPStyle(pPr, `Heading${next.level ?? 1}`)
  }
  if (next.type === "paragraph" && orig.type === "paragraph" && (next.align ?? "left") !== (orig.align ?? "left")) {
    pPr = setJustification(pPr, next.align)
  }
  const origHadRuns = "runs" in orig && Boolean(orig.runs?.length)
  let content: string
  if (next.type === "callout") {
    const rPr = firstRunRPr(origXml)
    content =
      (next.title?.trim() ? renderPlainRuns(`${next.title.trim()}\n`, "<w:rPr><w:b/></w:rPr>") : "") +
      renderPlainRuns(next.text ?? "", next.title?.trim() ? "" : rPr)
  } else if (next.runs && next.runs.length > 0) {
    content = ctx.renderRuns(next.runs)
  } else {
    content = renderPlainRuns(next.text ?? "", origHadRuns ? "" : firstRunRPr(origXml))
  }
  return `${openTag(origXml, "<w:p>")}${pPr}${content}</w:p>`
}

function patchList(itemXmls: string[], next: OfficeWordBlockInput): string {
  const items = (next.items ?? []).map((i) => String(i ?? "").trim()).filter(Boolean)
  return items
    .map((item, idx) => {
      const base = itemXmls[Math.min(idx, itemXmls.length - 1)]
      return `${openTag(base, "<w:p>")}${firstChild(base, "w:pPr")}${renderPlainRuns(item, firstRunRPr(base))}</w:p>`
    })
    .join("")
}

function setCellText(tcXml: string, text: string): string {
  const tcPr = firstChild(tcXml, "w:tcPr")
  const firstP = firstChild(tcXml, "w:p")
  const pOpen = firstP ? openTag(firstP, "<w:p>") : "<w:p>"
  const pPr = firstP ? firstChild(firstP, "w:pPr") : ""
  const runs = text ? renderPlainRuns(text, firstP ? firstRunRPr(firstP) : "") : ""
  return `${openTag(tcXml, "<w:tc>")}${tcPr}${pOpen}${pPr}${runs}</w:p></w:tc>`
}

function replaceChildren(
  parentXml: string,
  children: Array<{ span: XmlElementSpan }>,
  replacement: string
): string {
  if (children.length === 0) return parentXml
  const first = children[0].span.start
  const last = children[children.length - 1].span.end
  return `${parentXml.slice(0, first)}${replacement}${parentXml.slice(last)}`
}

function patchTable(
  tblXml: string,
  orig: Extract<OfficeWordBlock, { type: "table" }>,
  next: OfficeWordBlockInput
): string | null {
  const trs = childElements(tblXml, "w:tr").filter((tr) => childElements(tr.xml, "w:tc").length > 0)
  if (trs.length === 0) return null
  const origMatrix = [orig.headers, ...orig.rows]
  const nextMatrix = [next.headers ?? [], ...(next.rows ?? [])]
  const rowXml = nextMatrix.map((cells, r) => {
    const isOrigRow = r < trs.length
    const baseTr = trs[Math.min(r, trs.length - 1)].xml
    const tcs = childElements(baseTr, "w:tc")
    const cellXml = cells.map((text, c) => {
      const isOrigCell = isOrigRow && c < tcs.length
      const baseTc = tcs[Math.min(c, tcs.length - 1)].xml
      if (isOrigCell && origMatrix[r]?.[c] === text) return baseTc
      return setCellText(baseTc, String(text ?? ""))
    })
    return replaceChildren(baseTr, tcs, cellXml.join(""))
  })
  let out = replaceChildren(tblXml, childElements(tblXml, "w:tr"), rowXml.join(""))
  const colCount = Math.max(0, ...nextMatrix.map((r) => r.length))
  const grid = firstChild(out, "w:tblGrid")
  if (grid) {
    const cols = childElements(grid, "w:gridCol")
    if (cols.length > 0 && cols.length < colCount) {
      const extra = cols[cols.length - 1].xml.repeat(colCount - cols.length)
      const grown = replaceChildren(grid, cols, cols.map((c) => c.xml).join("") + extra)
      out = out.replace(grid, grown)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Body splice
// ---------------------------------------------------------------------------

export interface WordBodySpliceInput {
  bodyXml: string
  parsed: ParsedWordBody
  blocks: OfficeWordBlockInput[]
  title: string
  subtitle?: string
  renderFresh: (block: OfficeWordBlockInput) => string
  renderRuns: (runs: OfficeWordTextRun[]) => string
}

export function spliceWordBody(input: WordBodySpliceInput): string {
  const { bodyXml, parsed } = input
  const all = splitTopLevelElements(bodyXml)
  const last = all[all.length - 1]
  const finalSectPr = last?.tag === "w:sectPr" ? bodyXml.slice(last.start, last.end) : ""
  const elements = finalSectPr ? all.slice(0, -1) : all
  const xmlAt = (i: number) => bodyXml.slice(elements[i].start, elements[i].end)
  const indexOfOffset = (offset: number) =>
    elements.findIndex((e) => e.start <= offset && offset < e.end)

  // Element ownership.
  const claims = new Map<number, string[]>()
  const blockElements = new Map<string, number[]>()
  for (const [blockId, offsets] of parsed.sources) {
    const idxs = Array.from(new Set(offsets.map(indexOfOffset).filter((i) => i >= 0))).sort(
      (a, b) => a - b
    )
    blockElements.set(blockId, idxs)
    for (const i of idxs) claims.set(i, [...(claims.get(i) ?? []), blockId])
  }
  const titleIdx = new Set(parsed.titleOffsets.map(indexOfOffset).filter((i) => i >= 0))
  const subtitleIdx = new Set(parsed.subtitleOffsets.map(indexOfOffset).filter((i) => i >= 0))

  const origById = new Map(parsed.blocks.map((b) => [b.id, b]))
  const inputById = new Map<string, OfficeWordBlockInput>()
  for (const b of input.blocks) {
    if (b.id && origById.has(b.id) && !inputById.has(b.id)) inputById.set(b.id, b)
  }
  const unchanged = (id: string) => {
    const orig = origById.get(id)
    const next = inputById.get(id)
    return Boolean(orig && next && wordBlockSignature(orig) === wordBlockSignature(next))
  }
  const verbatimOk = (i: number) => (claims.get(i) ?? []).every(unchanged)

  const out: string[] = []
  const emitted = new Array<boolean>(elements.length).fill(false)
  /** Elements already written out unchanged (safe for co-owners to skip). */
  const emittedVerbatim = new Array<boolean>(elements.length).fill(false)

  const titleChanged = input.title.trim() !== parsed.title.trim()
  const nextSubtitle = input.subtitle?.trim() ?? ""
  const subtitleChanged = nextSubtitle !== (parsed.subtitle?.trim() ?? "")
  const subtitleParagraph = () =>
    `<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr>${renderPlainRuns(nextSubtitle, "")}</w:p>`
  let subtitleInserted = subtitleIdx.size > 0 || !nextSubtitle

  const emitUnclaimed = (i: number) => {
    const xml = xmlAt(i)
    if (titleIdx.has(i)) {
      out.push(
        titleChanged
          ? `${openTag(xml, "<w:p>")}${firstChild(xml, "w:pPr")}${renderPlainRuns(input.title.trim(), firstRunRPr(xml))}</w:p>`
          : xml
      )
      if (!subtitleInserted) {
        out.push(subtitleParagraph())
        subtitleInserted = true
      }
    } else if (subtitleIdx.has(i)) {
      if (!subtitleChanged) out.push(xml)
      else if (nextSubtitle) {
        out.push(
          `${openTag(xml, "<w:p>")}${firstChild(xml, "w:pPr")}${renderPlainRuns(nextSubtitle, firstRunRPr(xml))}</w:p>`
        )
      }
    } else {
      out.push(xml)
    }
    emitted[i] = true
  }
  const flushBefore = (limit: number) => {
    for (let i = 0; i < Math.min(limit, elements.length); i++) {
      if (!emitted[i] && !claims.has(i)) emitUnclaimed(i)
    }
  }
  const renderRuns = input.renderRuns
  const matchedIdxs = input.blocks.map((block) => {
    const orig = block.id ? origById.get(block.id) : undefined
    return orig && inputById.get(orig.id) === block ? blockElements.get(orig.id) ?? [] : []
  })
  const nextMatchedStart = (from: number) => {
    for (let j = from; j < matchedIdxs.length; j++) {
      if (matchedIdxs[j].length > 0) return matchedIdxs[j][0]
    }
    return elements.length
  }
  const tagAt = (i: number) => elements[i]?.tag

  for (const [k, block] of input.blocks.entries()) {
    const orig = block.id ? origById.get(block.id) : undefined
    const idxs = matchedIdxs[k]
    if (!orig || idxs.length === 0) {
      // Keep unmodelled elements (title paragraph, spacers, section breaks)
      // ahead of new content that follows them.
      flushBefore(nextMatchedStart(k + 1))
      if (!subtitleInserted) {
        out.push(subtitleParagraph())
        subtitleInserted = true
      }
      out.push(input.renderFresh(block))
      continue
    }
    flushBefore(idxs[0])
    if (!subtitleInserted) {
      out.push(subtitleParagraph())
      subtitleInserted = true
    }
    if (idxs.every((i) => emittedVerbatim[i])) continue

    if (unchanged(orig.id) && idxs.every(verbatimOk)) {
      // Original range, including any unmodelled elements between list items.
      for (let i = idxs[0]; i <= idxs[idxs.length - 1]; i++) {
        if (emitted[i]) continue
        if (claims.has(i) && !idxs.includes(i)) continue
        if (claims.has(i)) {
          out.push(xmlAt(i))
          emitted[i] = true
          emittedVerbatim[i] = true
        } else emitUnclaimed(i)
      }
      continue
    }

    const exclusive = idxs.every((i) => (claims.get(i) ?? []).length === 1)
    let patched: string | null = null
    if (exclusive && orig.type === block.type) {
      if (
        (block.type === "paragraph" || block.type === "heading" || block.type === "callout") &&
        idxs.length === 1 &&
        tagAt(idxs[0]) === "w:p"
      ) {
        patched = patchTextParagraph(xmlAt(idxs[0]), orig, block, { renderRuns })
      } else if (
        block.type === "list" &&
        orig.type === "list" &&
        Boolean(block.ordered) === orig.ordered &&
        idxs.every((i) => tagAt(i) === "w:p")
      ) {
        patched = patchList(idxs.map(xmlAt), block)
      } else if (
        block.type === "table" &&
        orig.type === "table" &&
        idxs.length === 1 &&
        tagAt(idxs[0]) === "w:tbl"
      ) {
        patched = patchTable(xmlAt(idxs[0]), orig, block)
      }
    }
    out.push(patched ?? input.renderFresh(block))
    for (const i of idxs) emitted[i] = true
  }

  flushBefore(elements.length)
  if (!subtitleInserted) out.push(subtitleParagraph())
  return out.join("") + finalSectPr
}

// ---------------------------------------------------------------------------
// Package-level patch
// ---------------------------------------------------------------------------

function ensureRootNamespaces(documentXml: string): string {
  const ns: Record<string, string> = {
    w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    r: REL_BASE,
    wp: "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    a: "http://schemas.openxmlformats.org/drawingml/2006/main",
    pic: "http://schemas.openxmlformats.org/drawingml/2006/picture",
  }
  const m = /<w:document\b[^>]*>/.exec(documentXml)
  if (!m) return documentXml
  let tag = m[0]
  for (const [prefix, uri] of Object.entries(ns)) {
    if (new RegExp(`\\sxmlns:${prefix}=`).test(tag)) continue
    tag = tag.replace(/<w:document\b/, `<w:document xmlns:${prefix}="${uri}"`)
  }
  return documentXml.slice(0, m.index) + tag + documentXml.slice(m.index + m[0].length)
}

function addOverride(contentTypesXml: string, partName: string, contentType: string): string {
  if (contentTypesXml.includes(`PartName="${partName}"`)) return contentTypesXml
  const idx = contentTypesXml.lastIndexOf("</Types>")
  if (idx < 0) return contentTypesXml
  return `${contentTypesXml.slice(0, idx)}<Override PartName="${partName}" ContentType="${contentType}"/>${contentTypesXml.slice(idx)}`
}

function maxNumericAttr(xml: string, re: RegExp): number {
  let max = 0
  for (const m of xml.matchAll(re)) {
    const n = Number.parseInt(m[1], 10)
    if (Number.isFinite(n) && n > max) max = n
  }
  return max
}

function updateCoreProperties(coreXml: string, title: string, titleChanged: boolean): string {
  let xml = coreXml
  if (titleChanged) {
    const titleTag = `<dc:title>${escapeXml(title)}</dc:title>`
    if (/<dc:title\b[^>]*>[\s\S]*?<\/dc:title>|<dc:title\b[^>]*\/>/.test(xml)) {
      xml = xml.replace(/<dc:title\b[^>]*>[\s\S]*?<\/dc:title>|<dc:title\b[^>]*\/>/, titleTag)
    } else if (/xmlns:dc=/.test(xml)) {
      xml = xml.replace(/<\/cp:coreProperties>/, `${titleTag}</cp:coreProperties>`)
    }
  }
  return xml.replace(
    /(<dcterms:modified\b[^>]*>)[\s\S]*?(<\/dcterms:modified>)/,
    `$1${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}$2`
  )
}

export interface WordPackagePatchInput {
  title: string
  subtitle?: string
  blocks: OfficeWordBlockInput[]
}

/**
 * Apply edited blocks to an existing package. `sourceEntries` is not
 * modified; a new entry map is returned with only the touched parts
 * replaced, or `sourceEntries` itself when nothing changed.
 */
export function patchWordPackage(
  sourceEntries: Map<string, Buffer>,
  parsed: ParsedWordBody,
  input: WordPackagePatchInput,
  renderer: WordPatchRenderer
): Map<string, Buffer> {
  const entries = new Map(sourceEntries)
  const read = (name: string) => entries.get(name)?.toString("utf8")
  const documentXml = read("word/document.xml") ?? ""
  let contentTypes = read("[Content_Types].xml") ?? ""
  let relsXml =
    read(DOC_RELS) ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`
  const rels = parseOoxmlRelationships(relsXml)
  const nextRelId = nextRelationshipId(rels)
  const relLines: string[] = []
  const ctDefaults = new Map<string, string>()
  const addRel = (type: string, target: string, external = false) => {
    const id = nextRelId()
    relLines.push(
      `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ""}/>`
    )
    return id
  }
  const relTargetOfType = (suffix: string) =>
    Array.from(rels.values()).find((r) => r.type.endsWith(`/${suffix}`))?.target

  let docPrMax = 0
  for (const [name, buf] of entries) {
    if (/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name)) {
      docPrMax = Math.max(docPrMax, maxNumericAttr(buf.toString("utf8"), /<wp:docPr\b[^>]*\bid="(\d+)"/g))
    }
  }
  let mediaSeq = 0
  const numIds = new Map<boolean, string>()
  let numberingTouched = false
  const numberingPart = (() => {
    const target = relTargetOfType("numbering")
    return target ? `word/${target.replace(/^\/?word\//, "").replace(/^\//, "")}` : "word/numbering.xml"
  })()
  let numberingXml = read(numberingPart)

  const ctx: WordRenderCtx = {
    registerHyperlink: (href) => addRel(`${REL_BASE}/hyperlink`, href, true),
    registerImage: (img) => {
      let name: string
      do {
        mediaSeq += 1
        name = `word/media/rayu-image${mediaSeq}.${img.ext}`
      } while (entries.has(name))
      entries.set(name, img.data)
      ctDefaults.set(img.ext, img.mime)
      return { relId: addRel(`${REL_BASE}/image`, name.slice("word/".length)), docPrId: ++docPrMax }
    },
    listNumId: (ordered) => {
      const cached = numIds.get(ordered)
      if (cached) return cached
      if (!numberingXml) {
        numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:numbering>`
        addRel(`${REL_BASE}/numbering`, numberingPart.slice("word/".length))
        contentTypes = addOverride(
          contentTypes,
          `/${numberingPart}`,
          "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"
        )
      }
      const absId = maxNumericAttr(numberingXml, /<w:abstractNum\b[^>]*\bw:abstractNumId="(\d+)"/g) + 1
      const numId = String(maxNumericAttr(numberingXml, /<w:num\b[^>]*\bw:numId="(\d+)"/g) + 1)
      const absXml = wordAbstractNumXml(absId, ordered)
      const firstNum = /<w:num\b(?=[\s>])/.exec(numberingXml)
      numberingXml = firstNum
        ? `${numberingXml.slice(0, firstNum.index)}${absXml}${numberingXml.slice(firstNum.index)}`
        : numberingXml.replace(/<\/w:numbering>/, `${absXml}</w:numbering>`)
      const numXml = `<w:num w:numId="${numId}"><w:abstractNumId w:val="${absId}"/></w:num>`
      const cleanup = /<w:numIdMacAtCleanup\b/.exec(numberingXml)
      numberingXml = cleanup
        ? `${numberingXml.slice(0, cleanup.index)}${numXml}${numberingXml.slice(cleanup.index)}`
        : numberingXml.replace(/<\/w:numbering>/, `${numXml}</w:numbering>`)
      numIds.set(ordered, numId)
      numberingTouched = true
      return numId
    },
  }
  const renderRuns = (runs: OfficeWordTextRun[]) => renderer.renderRuns(runs, ctx.registerHyperlink)

  const bodyXml = documentXml.slice(parsed.bodyStart, parsed.bodyEnd)
  const newBody = spliceWordBody({
    bodyXml,
    parsed,
    blocks: input.blocks,
    title: input.title,
    subtitle: input.subtitle,
    renderFresh: (block) => renderer.renderBlocks([block], ctx).join(""),
    renderRuns,
  })
  const nextDocumentXml = ensureRootNamespaces(
    documentXml.slice(0, parsed.bodyStart) + newBody + documentXml.slice(parsed.bodyEnd)
  )
  if (
    newBody === bodyXml &&
    relLines.length === 0 &&
    !numberingTouched &&
    input.title.trim() === parsed.title.trim()
  ) {
    // Nothing changed: hand back the untouched package.
    return sourceEntries
  }
  entries.set("word/document.xml", Buffer.from(nextDocumentXml, "utf8"))

  // Styles referenced by new content that the document does not define.
  const usedStyles = new Set(
    Array.from(newBody.matchAll(/<w:pStyle\b[^>]*\bw:val="([^"]+)"/g), (m) => decodeXmlEntities(m[1]))
  )
  const missingDefs = Array.from(usedStyles).filter((id) => DEFAULT_WORD_STYLE_DEFS[id])
  if (missingDefs.length > 0) {
    const stylesTarget = relTargetOfType("styles")
    const stylesPart = stylesTarget ? `word/${stylesTarget.replace(/^\/?word\//, "")}` : "word/styles.xml"
    let stylesXml = read(stylesPart)
    if (!stylesXml) {
      stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:styles>`
      addRel(`${REL_BASE}/styles`, stylesPart.slice("word/".length))
      contentTypes = addOverride(
        contentTypes,
        `/${stylesPart}`,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"
      )
    }
    const additions = missingDefs
      .filter((id) => !new RegExp(`\\bw:styleId="${id}"`).test(stylesXml ?? ""))
      .map((id) => DEFAULT_WORD_STYLE_DEFS[id])
    if (additions.length > 0) {
      stylesXml = stylesXml.replace(/<\/w:styles>\s*$/, `${additions.join("")}</w:styles>`)
      entries.set(stylesPart, Buffer.from(stylesXml, "utf8"))
    }
  }

  if (numberingTouched && numberingXml) {
    entries.set(numberingPart, Buffer.from(numberingXml, "utf8"))
  }
  if (relLines.length > 0) {
    relsXml = appendRelationships(relsXml, relLines)
    entries.set(DOC_RELS, Buffer.from(relsXml, "utf8"))
  }
  if (ctDefaults.size > 0) contentTypes = ensureContentTypeDefaults(contentTypes, ctDefaults)
  if (contentTypes) entries.set("[Content_Types].xml", Buffer.from(contentTypes, "utf8"))

  const coreXml = read("docProps/core.xml")
  if (coreXml) {
    const titleChanged = input.title.trim() !== parsed.title.trim()
    entries.set(
      "docProps/core.xml",
      Buffer.from(updateCoreProperties(coreXml, input.title.trim(), titleChanged), "utf8")
    )
  }
  return entries
}
