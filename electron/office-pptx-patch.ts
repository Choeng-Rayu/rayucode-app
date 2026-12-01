/**
 * In-place text patching for existing `.pptx` decks.
 *
 * PptxGenJS can only build decks from scratch, so regenerating a user deck
 * drops its theme, masters, layouts and animations. This module edits only
 * the text of the shapes the reader mapped to a slide's title, subtitle,
 * kicker, body, bullets and speaker notes. Every other part is copied
 * unchanged.
 *
 * Edits the patcher cannot place (added, removed or reordered slides,
 * changed tables, images or metrics, text for a field that has no source
 * shape) are reported as `structural` so the caller can decide where a
 * regenerated deck may be written.
 */
import { escapeXml } from "./ooxml-zip.js"
import { childElements, firstChild, openTag } from "./office-word-patch.js"
import type {
  OfficePowerPointDeckPayload,
  OfficePowerPointSlideSpec,
  PowerPointSlideSource,
} from "./office-bridge.js"

/** Parses one `<a:p>` the same way the reader does. */
export type DrawingParagraphParser = (
  pXml: string
) => { text: string; isBullet: boolean } | null

export type PowerPointPatchResult =
  | { kind: "unchanged" }
  | { kind: "patched"; entries: Map<string, Buffer> }
  | { kind: "structural"; reason: string }

const BULLET_PROPS = /<a:(?:buNone|buAutoNum|buChar|buBlip)\b[^>]*?(?:\/>|>[\s\S]*?<\/a:(?:buNone|buAutoNum|buChar|buBlip)>)/g

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function nonEmpty<T>(list: T[] | undefined): T[] | undefined {
  return list && list.length > 0 ? list : undefined
}

function firstRunRPr(pXml: string): string {
  const run = childElements(pXml, "a:r")[0]?.xml
  return run ? firstChild(run, "a:rPr") : ""
}

/** Build an `<a:p>` with `text`, reusing the paragraph and run properties of `template`. */
function paragraphLike(template: string | undefined, text: string, pPrOverride?: string): string {
  const open = template ? openTag(template, "<a:p>") : "<a:p>"
  const pPr = pPrOverride ?? (template ? firstChild(template, "a:pPr") : "")
  const rPr = template ? firstRunRPr(template) : ""
  const endPara = template ? firstChild(template, "a:endParaRPr") : ""
  const runs = text
    .split("\n")
    .map((seg, idx) => {
      const run = `<a:r>${rPr}<a:t>${escapeXml(seg)}</a:t></a:r>`
      return idx === 0 ? run : `<a:br>${rPr}</a:br>${run}`
    })
    .join("")
  return `${open}${pPr}${runs}${endPara}</a:p>`
}

function insertIntoPPr(pPr: string, xml: string): string {
  if (!pPr || /^<a:pPr\b[^>]*\/>$/.test(pPr)) {
    const attrs = pPr ? pPr.slice("<a:pPr".length, -2) : ""
    return `<a:pPr${attrs}>${xml}</a:pPr>`
  }
  const anchor = /<a:(?:tabLst|defRPr|extLst)\b|<\/a:pPr>/.exec(pPr)
  if (!anchor) return pPr
  return `${pPr.slice(0, anchor.index)}${xml}${pPr.slice(anchor.index)}`
}

function withBullet(pPr: string, bullet: boolean): string {
  const stripped = pPr.replace(BULLET_PROPS, "").replace(/<a:buFont\b[^>]*\/>/g, "")
  return insertIntoPPr(
    stripped,
    bullet ? `<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>` : `<a:buNone/>`
  )
}

/** Replace the paragraphs of a shape's `<p:txBody>`. */
function replaceTxBodyParagraphs(spXml: string, paragraphs: string[]): string | null {
  const txBody = childElements(spXml, "p:txBody")[0]
  if (!txBody) return null
  const paras = childElements(txBody.xml, "a:p")
  let nextTxBody: string
  if (paras.length > 0) {
    const first = paras[0].span.start
    const last = paras[paras.length - 1].span.end
    nextTxBody = `${txBody.xml.slice(0, first)}${paragraphs.join("")}${txBody.xml.slice(last)}`
  } else {
    const close = txBody.xml.lastIndexOf("</p:txBody>")
    if (close < 0) return null
    nextTxBody = `${txBody.xml.slice(0, close)}${paragraphs.join("")}${txBody.xml.slice(close)}`
  }
  return spXml.slice(0, txBody.span.start) + nextTxBody + spXml.slice(txBody.span.end)
}

function textParagraphs(spXml: string, parse: DrawingParagraphParser) {
  const txBody = childElements(spXml, "p:txBody")[0]
  if (!txBody) return []
  return childElements(txBody.xml, "a:p").map((p) => ({ xml: p.xml, parsed: parse(p.xml) }))
}

/** Single-field shape (title, subtitle, kicker): one paragraph, first paragraph's formatting. */
function setShapeText(spXml: string, text: string, parse: DrawingParagraphParser): string | null {
  const paras = textParagraphs(spXml, parse)
  const template = paras.find((p) => p.parsed)?.xml ?? paras[0]?.xml
  return replaceTxBodyParagraphs(spXml, [paragraphLike(template, text)])
}

function splitBody(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

/**
 * Rewrite body + bullet text across `bodyXmls`. Returns the replacement XML
 * for each shape, or a structural reason.
 */
function patchBodyShapes(
  bodyXmls: string[],
  body: string,
  bullets: string[],
  parse: DrawingParagraphParser
): string[] | { reason: string } {
  const nextBody = splitBody(body)
  const shapes = bodyXmls.map((xml) => textParagraphs(xml, parse))
  const origBodyCount = shapes.flat().filter((p) => p.parsed && !p.parsed.isBullet).length
  const origBulletCount = shapes.flat().filter((p) => p.parsed?.isBullet).length

  // Same paragraph counts: replace text one-to-one, keeping each paragraph's formatting.
  if (origBodyCount === nextBody.length && origBulletCount === bullets.length) {
    let bi = 0
    let ui = 0
    const out: string[] = []
    for (const [s, paras] of shapes.entries()) {
      const rebuilt = paras.map((p) => {
        if (!p.parsed) return p.xml
        const text = p.parsed.isBullet ? bullets[ui++] : nextBody[bi++]
        return text === p.parsed.text ? p.xml : paragraphLike(p.xml, text)
      })
      const next = replaceTxBodyParagraphs(bodyXmls[s], rebuilt)
      if (next === null) return { reason: "Body shape has no text body" }
      out.push(next)
    }
    return out
  }

  if (bodyXmls.length !== 1) {
    return { reason: "Paragraph count changed across several text boxes" }
  }
  const paras = shapes[0]
  const bodyTemplate = paras.find((p) => p.parsed && !p.parsed.isBullet)?.xml
  const bulletTemplate = paras.find((p) => p.parsed?.isBullet)?.xml
  const anyTemplate = bodyTemplate ?? bulletTemplate ?? paras[0]?.xml
  const pPrOf = (xml?: string) => (xml ? firstChild(xml, "a:pPr") : "")
  const rebuilt = [
    ...nextBody.map((text) =>
      bodyTemplate
        ? paragraphLike(bodyTemplate, text)
        : paragraphLike(anyTemplate, text, withBullet(pPrOf(anyTemplate), false))
    ),
    ...bullets.map((text) =>
      bulletTemplate
        ? paragraphLike(bulletTemplate, text)
        : paragraphLike(anyTemplate, text, withBullet(pPrOf(anyTemplate), true))
    ),
  ]
  if (rebuilt.length === 0) rebuilt.push(paragraphLike(anyTemplate, ""))
  const next = replaceTxBodyParagraphs(bodyXmls[0], rebuilt)
  return next === null ? { reason: "Body shape has no text body" } : [next]
}

function notesBodyShape(notesXml: string): string | undefined {
  const tree = /<p:spTree\b[^>]*>([\s\S]*)<\/p:spTree>/.exec(notesXml)?.[1] ?? notesXml
  return childElementsOf(tree, "p:sp").find((sp) => /<p:ph\b[^>]*\btype="body"/.test(sp))
}

function childElementsOf(xml: string, tag: string): string[] {
  return childElements(`<x>${xml}</x>`, tag).map((c) => c.xml)
}

function replaceOnce(haystack: string, needle: string, replacement: string): string | null {
  const idx = haystack.indexOf(needle)
  if (idx < 0 || haystack.indexOf(needle, idx + 1) >= 0) return null
  return haystack.slice(0, idx) + replacement + haystack.slice(idx + needle.length)
}

/**
 * Apply text edits from `nextSlides` to the parts in `entries`. Slides are
 * matched by position; a slide with an `id` must keep its original id.
 */
export function patchPowerPointText(
  entries: Map<string, Buffer>,
  original: OfficePowerPointDeckPayload,
  sources: PowerPointSlideSource[],
  nextSlides: OfficePowerPointSlideSpec[],
  parse: DrawingParagraphParser
): PowerPointPatchResult {
  if (nextSlides.length !== original.slides.length || sources.length !== original.slides.length) {
    return { kind: "structural", reason: "Slides were added or removed" }
  }
  const updated = new Map<string, string>()
  const read = (name: string) => updated.get(name) ?? entries.get(name)?.toString("utf8")

  for (const [i, next] of nextSlides.entries()) {
    const orig = original.slides[i]
    const src = sources[i]
    if (next.id && orig.id && next.id !== orig.id) {
      return { kind: "structural", reason: "Slides were reordered" }
    }
    if (!same(nonEmpty(next.tables), nonEmpty(orig.tables))) {
      return { kind: "structural", reason: `Slide ${i + 1} tables changed` }
    }
    if (!same(nonEmpty(next.images), nonEmpty(orig.images))) {
      return { kind: "structural", reason: `Slide ${i + 1} images changed` }
    }
    if (nonEmpty(next.metrics) && !same(nonEmpty(next.metrics), nonEmpty(orig.metrics))) {
      return { kind: "structural", reason: `Slide ${i + 1} metrics changed` }
    }

    let slideXml = read(src.slidePath)
    if (slideXml === undefined) return { kind: "structural", reason: "Slide part missing" }
    const swap = (from: string, to: string | null): boolean => {
      if (to === null) return false
      const replaced = replaceOnce(slideXml as string, from, to)
      if (replaced === null) return false
      slideXml = replaced
      return true
    }

    const fields: Array<[string, string, string, string | undefined]> = [
      ["title", next.title ?? "", orig.title ?? "", src.titleXml],
      ["subtitle", next.subtitle ?? "", orig.subtitle ?? "", src.subtitleXml],
      ["kicker", next.kicker ?? orig.kicker ?? "", orig.kicker ?? "", src.kickerXml],
    ]
    for (const [name, value, before, shapeXml] of fields) {
      if (value.trim() === before.trim()) continue
      if (!shapeXml || !swap(shapeXml, setShapeText(shapeXml, value.trim(), parse))) {
        return { kind: "structural", reason: `Slide ${i + 1} ${name} has no text box to update` }
      }
    }

    const nextBullets = next.bullets ?? []
    const bodyChanged =
      (next.body ?? "").trim() !== (orig.body ?? "").trim() || !same(nextBullets, orig.bullets ?? [])
    if (bodyChanged) {
      if (src.bodyXmls.length === 0) {
        return { kind: "structural", reason: `Slide ${i + 1} body has no text box to update` }
      }
      const patched = patchBodyShapes(src.bodyXmls, next.body ?? "", nextBullets, parse)
      if (!Array.isArray(patched)) return { kind: "structural", reason: `Slide ${i + 1}: ${patched.reason}` }
      for (const [k, xml] of src.bodyXmls.entries()) {
        if (!swap(xml, patched[k])) {
          return { kind: "structural", reason: `Slide ${i + 1} body could not be located` }
        }
      }
    }
    if (slideXml !== entries.get(src.slidePath)?.toString("utf8")) {
      updated.set(src.slidePath, slideXml)
    }

    if ((next.notes ?? "").trim() !== (orig.notes ?? "").trim()) {
      const notesXml = src.notesPath ? read(src.notesPath) : undefined
      const shape = notesXml ? notesBodyShape(notesXml) : undefined
      if (!notesXml || !shape || !src.notesPath) {
        return { kind: "structural", reason: `Slide ${i + 1} has no speaker notes page` }
      }
      const paras = textParagraphs(shape, parse)
      const template = paras.find((p) => p.parsed)?.xml ?? paras[0]?.xml
      const lines = (next.notes ?? "").split("\n")
      const nextShape = replaceTxBodyParagraphs(
        shape,
        lines.map((line) => paragraphLike(template, line))
      )
      const nextNotes = nextShape ? replaceOnce(notesXml, shape, nextShape) : null
      if (nextNotes === null) {
        return { kind: "structural", reason: `Slide ${i + 1} speaker notes could not be located` }
      }
      updated.set(src.notesPath, nextNotes)
    }
  }

  if (updated.size === 0) return { kind: "unchanged" }
  const out = new Map(entries)
  for (const [name, xml] of updated) out.set(name, Buffer.from(xml, "utf8"))
  return { kind: "patched", entries: out }
}
