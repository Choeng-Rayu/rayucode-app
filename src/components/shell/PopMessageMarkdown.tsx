import * as React from "react"

export interface PopMessageMarkdownProps {
  content: string
  onOpenUrl: (url: string) => void
  webBase?: string
}

const DEFAULT_WEB_BASE = "https://rayucode.com"

function hasControlOrSpaceChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return false
}

function resolveSafeMarkdownLink(raw: string, webBase?: string): string | null {
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.includes("\\") ||
    hasControlOrSpaceChar(trimmed) ||
    trimmed.startsWith("//")
  ) {
    return null
  }
  if (trimmed.startsWith("/")) {
    const base = (webBase?.trim() || DEFAULT_WEB_BASE).replace(/\/+$/, "")
    try {
      const resolved = new URL(trimmed, `${base}/`)
      if (resolved.username || resolved.password) return null
      if (
        resolved.protocol === "https:" ||
        (resolved.protocol === "http:" &&
          (resolved.hostname === "localhost" ||
            resolved.hostname === "127.0.0.1" ||
            resolved.hostname === "[::1]"))
      ) {
        return resolved.toString()
      }
      return null
    } catch {
      return null
    }
  }
  if (!/^https:\/\/[^/?#]+(?:[/?#].*)?$/i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
      ? trimmed
      : null
  } catch {
    return null
  }
}

function renderInline(
  text: string,
  onOpenUrl: (url: string) => void,
  keyPrefix: string,
  webBase?: string
): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  // Match inline code, markdown links, bold, strikethrough, or italic.
  // Markdown images ![alt](url) are intentionally rendered as plain alt text;
  // only the dedicated imageUrl field renders media.
  const pattern =
    /(`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let tokenIdx = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    const key = `${keyPrefix}-${tokenIdx++}`

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-inset px-1.5 py-0.5 font-mono text-[12px] text-ink"
        >
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith("![")) {
      const altMatch = /^!\[([^\]]*)\]\([^)]+\)$/.exec(token)
      if (altMatch?.[1]) {
        nodes.push(altMatch[1])
      }
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
      if (linkMatch) {
        const [, label, href] = linkMatch
        const resolvedHref = resolveSafeMarkdownLink(href, webBase)
        if (resolvedHref) {
          nodes.push(
            <button
              key={key}
              type="button"
              onClick={() => onOpenUrl(resolvedHref)}
              className="cursor-pointer font-medium text-brand-text underline decoration-brand/50 underline-offset-2 transition-colors hover:text-ink hover:decoration-brand"
            >
              {label}
            </button>
          )
        } else {
          nodes.push(label)
        }
      } else {
        nodes.push(token)
      }
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key} className="font-semibold text-ink">
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(
        <del key={key} className="text-muted-ink">
          {token.slice(2, -2)}
        </del>
      )
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key} className="italic">
          {token.slice(1, -1)}
        </em>
      )
    } else {
      nodes.push(token)
    }
    lastIndex = pattern.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

export function PopMessageMarkdown({
  content,
  onOpenUrl,
  webBase,
}: PopMessageMarkdownProps) {
  const blocks = React.useMemo(() => {
    const lines = content.replace(/\r\n?/g, "\n").split("\n")
    const out: React.ReactNode[] = []
    let i = 0
    let blockKey = 0

    while (i < lines.length) {
      const line = lines[i] ?? ""
      const trimmed = line.trim()

      if (!trimmed) {
        i += 1
        continue
      }

      if (trimmed.startsWith("```")) {
        const codeLines: string[] = []
        i += 1
        while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
          codeLines.push(lines[i] ?? "")
          i += 1
        }
        if (i < lines.length) i += 1
        out.push(
          <pre
            key={`b-${blockKey++}`}
            className="my-2.5 overflow-x-auto rounded-lg border border-hairline bg-inset p-3 font-mono text-[12px] leading-relaxed text-ink"
          >
            <code>{codeLines.join("\n")}</code>
          </pre>
        )
        continue
      }

      const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed)
      if (heading) {
        const level = heading[1].length
        const headingText = heading[2].trim()
        const cls =
          level === 1
            ? "mt-3 mb-1.5 text-[16px] font-semibold tracking-tight text-ink first:mt-0"
            : level === 2
              ? "mt-3 mb-1 text-[14.5px] font-semibold tracking-tight text-ink first:mt-0"
              : "mt-2.5 mb-1 text-[13.5px] font-semibold text-ink first:mt-0"
        out.push(
          <h3 key={`b-${blockKey++}`} className={cls}>
            {renderInline(headingText, onOpenUrl, `h-${blockKey}`, webBase)}
          </h3>
        )
        i += 1
        continue
      }

      if (/^[-*_]{3,}$/.test(trimmed)) {
        out.push(
          <hr
            key={`b-${blockKey++}`}
            className="my-3 border-0 border-t border-hairline"
          />
        )
        i += 1
        continue
      }

      if (trimmed.startsWith(">")) {
        const quoteLines: string[] = []
        while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
          quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""))
          i += 1
        }
        out.push(
          <blockquote
            key={`b-${blockKey++}`}
            className="my-2.5 border-l-2 border-brand/60 pl-3 text-[13.5px] text-muted-ink"
          >
            {renderInline(quoteLines.join(" "), onOpenUrl, `q-${blockKey}`, webBase)}
          </blockquote>
        )
        continue
      }

      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = []
        while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
          items.push((lines[i] ?? "").trim().replace(/^[-*+]\s+/, ""))
          i += 1
        }
        const keyBase = `ul-${blockKey++}`
        out.push(
          <ul
            key={keyBase}
            className="my-2 list-disc space-y-1 pl-5 text-[13.5px] leading-relaxed text-body"
          >
            {items.map((item, idx) => (
              <li key={`${keyBase}-${idx}`}>
                {renderInline(item, onOpenUrl, `${keyBase}-${idx}`, webBase)}
              </li>
            ))}
          </ul>
        )
        continue
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = []
        while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
          items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""))
          i += 1
        }
        const keyBase = `ol-${blockKey++}`
        out.push(
          <ol
            key={keyBase}
            className="my-2 list-decimal space-y-1 pl-5 text-[13.5px] leading-relaxed text-body"
          >
            {items.map((item, idx) => (
              <li key={`${keyBase}-${idx}`}>
                {renderInline(item, onOpenUrl, `${keyBase}-${idx}`, webBase)}
              </li>
            ))}
          </ol>
        )
        continue
      }

      const paraLines: string[] = []
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim()
        if (
          !cur ||
          cur.startsWith("```") ||
          /^(#{1,3})\s+/.test(cur) ||
          cur.startsWith(">") ||
          /^[-*+]\s+/.test(cur) ||
          /^\d+\.\s+/.test(cur) ||
          /^[-*_]{3,}$/.test(cur)
        ) {
          break
        }
        paraLines.push(cur)
        i += 1
      }
      const keyBase = `p-${blockKey++}`
      out.push(
        <p
          key={keyBase}
          className="my-2 text-[13.5px] leading-[1.6] text-body first:mt-0 last:mb-0"
        >
          {renderInline(paraLines.join(" "), onOpenUrl, keyBase, webBase)}
        </p>
      )
    }

    return out
  }, [content, onOpenUrl, webBase])

  return <div className="break-words">{blocks}</div>
}
