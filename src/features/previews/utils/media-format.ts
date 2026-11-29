export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ["KB", "MB", "GB", "TB"]
  let value = bytes / 1024
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`
}

export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00"
  const totalSec = Math.floor(seconds)
  const hrs = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const secStr = String(secs).padStart(2, "0")
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${secStr}`
  }
  return `${mins}:${secStr}`
}

export function stripJsonComments(input: string): string {
  let out = ""
  let inString = false
  let escaped = false
  let i = 0

  while (i < input.length) {
    const ch = input[i]
    const next = input[i + 1]

    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }

    if (ch === '"') {
      inString = true
      out += ch
      i += 1
      continue
    }

    if (ch === "/" && next === "/") {
      i += 2
      while (i < input.length && input[i] !== "\n") {
        i += 1
      }
      continue
    }

    if (ch === "/" && next === "*") {
      i += 2
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        i += 1
      }
      i += 2
      continue
    }

    out += ch
    i += 1
  }

  // Strip trailing commas before } or ] only outside string literals
  let cleaned = ""
  let inStr = false
  let esc = false
  for (let idx = 0; idx < out.length; idx += 1) {
    const ch = out[idx]
    if (inStr) {
      cleaned += ch
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      cleaned += ch
      continue
    }
    if (ch === ",") {
      let look = idx + 1
      while (look < out.length && /\s/.test(out[look])) {
        look += 1
      }
      if (out[look] === "}" || out[look] === "]") {
        continue
      }
    }
    cleaned += ch
  }

  return cleaned
}

function parseYamlScalar(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === "" || trimmed === "null" || trimmed === "~") return null
  if (trimmed === "true") return true
  if (trimmed === "false") return false
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed)
      } catch {
        return trimmed.slice(1, -1)
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed)
    } catch {
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        const inner = trimmed.slice(1, -1).trim()
        if (!inner) return []
        return inner.split(",").map((part) => parseYamlScalar(part))
      }
    }
  }
  return trimmed
}

function findYamlKeyColonIndex(text: string): number {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle && text[i - 1] !== "\\") inDouble = !inDouble
    else if (
      ch === ":" &&
      !inSingle &&
      !inDouble &&
      (i + 1 === text.length || /\s/.test(text[i + 1]))
    ) {
      return i
    }
  }
  return -1
}

function stripYamlInlineComment(line: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd()
    }
  }
  return line.trimEnd()
}

interface YamlLine {
  indent: number
  text: string
  raw: string
}

/**
 * Lightweight zero-dependency YAML parser covering nested mappings, sequences,
 * quoted/unquoted scalars, flow arrays, and block scalars (| / >).
 */
export function parseSimpleYaml(source: string): unknown {
  const rawLines = source.replace(/^\uFEFF/, "").split(/\r?\n/)
  const lines: YamlLine[] = []
  for (const raw of rawLines) {
    const stripped = stripYamlInlineComment(raw)
    if (!stripped.trim() || stripped.trim() === "---" || stripped.trim() === "...") {
      continue
    }
    const indentMatch = /^( *)/.exec(stripped)
    const indent = indentMatch ? indentMatch[1].length : 0
    lines.push({
      indent,
      text: stripped.slice(indent),
      raw,
    })
  }

  if (lines.length === 0) return {}

  let idx = 0

  const parseBlock = (minIndent: number): unknown => {
    if (idx >= lines.length) return null
    const first = lines[idx]
    if (first.text === "-" || first.text.startsWith("- ")) {
      return parseSequence(first.indent)
    }
    return parseMapping(minIndent)
  }

  const parseSequence = (seqIndent: number): unknown[] => {
    const arr: unknown[] = []
    while (idx < lines.length) {
      const line = lines[idx]
      if (line.indent < seqIndent) break
      if (line.indent > seqIndent) break
      if (!(line.text === "-" || line.text.startsWith("- "))) break

      const afterDash = line.text === "-" ? "" : line.text.slice(2).trim()
      idx += 1

      if (!afterDash) {
        if (idx < lines.length && lines[idx].indent > seqIndent) {
          arr.push(parseBlock(lines[idx].indent))
        } else {
          arr.push(null)
        }
        continue
      }

      // Inline mapping entry inside sequence item: "- key: val"
      const inlineMapMatch = /^([^:\s][^:]*?):(?:\s+(.*))?$/.exec(afterDash)
      if (inlineMapMatch && !afterDash.startsWith('"') && !afterDash.startsWith("'")) {
        const obj: Record<string, unknown> = {}
        const key = inlineMapMatch[1].trim()
        const rest = (inlineMapMatch[2] ?? "").trim()
        if (rest) {
          obj[key] = parseYamlScalar(rest)
        } else if (idx < lines.length && lines[idx].indent > seqIndent + 2) {
          obj[key] = parseBlock(lines[idx].indent)
        } else {
          obj[key] = null
        }

        // Collect sibling keys indented past `- `
        while (idx < lines.length && lines[idx].indent > seqIndent) {
          const sub = lines[idx]
          const subMatch = /^([^:\s][^:]*?):(?:\s+(.*))?$/.exec(sub.text)
          if (!subMatch) break
          const subKey = subMatch[1].trim()
          const subVal = (subMatch[2] ?? "").trim()
          const subIndent = sub.indent
          idx += 1
          if (subVal === "|" || subVal === ">") {
            const blockChunks: string[] = []
            while (idx < lines.length && lines[idx].indent > subIndent) {
              blockChunks.push(lines[idx].text)
              idx += 1
            }
            obj[subKey] = blockChunks.join(subVal === "|" ? "\n" : " ")
          } else if (subVal) {
            obj[subKey] = parseYamlScalar(subVal)
          } else if (idx < lines.length && lines[idx].indent > subIndent) {
            obj[subKey] = parseBlock(lines[idx].indent)
          } else {
            obj[subKey] = null
          }
        }

        arr.push(obj)
        continue
      }

      arr.push(parseYamlScalar(afterDash))
    }
    return arr
  }

  const parseMapping = (mapIndent: number): Record<string, unknown> => {
    const obj: Record<string, unknown> = {}
    while (idx < lines.length) {
      const line = lines[idx]
      if (line.indent < mapIndent) break
      if (line.indent > mapIndent) break
      if (line.text === "-" || line.text.startsWith("- ")) break

      const colonIdx = findYamlKeyColonIndex(line.text)
      if (colonIdx <= 0) {
        idx += 1
        continue
      }

      const rawKey = line.text.slice(0, colonIdx).trim()
      const key =
        (rawKey.startsWith('"') && rawKey.endsWith('"')) ||
        (rawKey.startsWith("'") && rawKey.endsWith("'"))
          ? rawKey.slice(1, -1)
          : rawKey
      const rest = line.text.slice(colonIdx + 1).trim()
      idx += 1

      if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
        const chunks: string[] = []
        while (idx < lines.length && lines[idx].indent > mapIndent) {
          chunks.push(lines[idx].text)
          idx += 1
        }
        obj[key] = chunks.join(rest.startsWith("|") ? "\n" : " ")
        continue
      }

      if (rest) {
        obj[key] = parseYamlScalar(rest)
      } else if (idx < lines.length && lines[idx].indent > mapIndent) {
        obj[key] = parseBlock(lines[idx].indent)
      } else if (
        idx < lines.length &&
        lines[idx].indent === mapIndent &&
        (lines[idx].text === "-" || lines[idx].text.startsWith("- "))
      ) {
        obj[key] = parseSequence(lines[idx].indent)
      } else {
        obj[key] = null
      }
    }
    return obj
  }

  return parseBlock(lines[0].indent)
}

export function parseStructuredData(
  raw: string,
  filePath: string
): { ok: true; data: unknown; format: "json" | "yaml" } | { ok: false; error: string; format: "json" | "yaml" } {
  const lower = filePath.toLowerCase()
  const isYaml = lower.endsWith(".yaml") || lower.endsWith(".yml")
  if (isYaml) {
    try {
      return { ok: true, data: parseSimpleYaml(raw), format: "yaml" }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Unable to parse YAML",
        format: "yaml",
      }
    }
  }

  try {
    const cleaned = stripJsonComments(raw)
    return { ok: true, data: JSON.parse(cleaned), format: "json" }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON syntax",
      format: "json",
    }
  }
}
