const REF_OR_FOOTNOTE_DEF_RE = /^\s*\[[^\]]+\]:\s*\S/;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/;
const LIST_MARKER_RE = /^[ ]{0,3}(?:[-+*]|\d{1,9}[.)])\s+/;
const BLOCKQUOTE_RE = /^[ ]{0,3}>/;
const SETEXT_UNDERLINE_RE = /^[ ]{0,3}(?:=+|-+)\s*$/;

/**
 * Read the common unindented, standalone code block in a streaming response.
 * Its body is literal text. Leave indentation, metadata, nested delimiters and
 * mixed blocks to remark so we never swallow Markdown after the closing fence.
 */
export function readSimpleCodeFence(content: string): {
  lang: string | null;
  value: string;
} | null {
  const open = /^```([a-zA-Z0-9_+.-]*)[ \t]*\n/.exec(content);
  if (!open || content.includes("\r") || content.includes("\0")) return null;

  const body = content.slice(open[0].length);
  const close = body.indexOf("```");
  if (close !== -1 && (
    (close > 0 && body[close - 1] !== "\n") ||
    !/^```[ \t]*\n*$/.test(body.slice(close))
  )) return null;

  // The final line ending is part of the fence, including at end of stream.
  const code = close === -1 ? body : body.slice(0, close);
  return {
    lang: open[1] || null,
    value: code.endsWith("\n") ? code.slice(0, -1) : code,
  };
}

function isFenceClose(
  line: string,
  fenceChar: string,
  fenceLen: number,
): boolean {
  const trimmed = line.replace(/^[ ]{0,3}/, "");
  if (!trimmed.startsWith(fenceChar)) return false;
  let count = 0;
  while (count < trimmed.length && trimmed[count] === fenceChar) {
    count += 1;
  }
  return count >= fenceLen && trimmed.slice(count).trim().length === 0;
}

/**
 * Splits a Markdown document into independent top-level blocks at blank lines
 * outside fenced code blocks, loose lists, blockquotes, and setext headings.
 *
 * When a document contains link reference definitions (`[ref]: url`) or
 * footnotes (`[^1]: ...`) outside fences, returns `[content]` as a single
 * block so cross-block reference resolution remains 100% exact.
 */
export function splitStableMarkdownBlocks(content: string): string[] {
  if (!content) return [];
  if (!content.includes("\n\n") && !content.includes("\r\n\r\n")) {
    return [content];
  }

  const lines = content.split(/\r?\n/);

  // First pass: check for reference / footnote definitions outside code fences.
  let scanFenceChar = "";
  let scanFenceLen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (scanFenceChar) {
      if (isFenceClose(line, scanFenceChar, scanFenceLen)) {
        scanFenceChar = "";
        scanFenceLen = 0;
      }
      continue;
    }
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      scanFenceChar = open[1]![0]!;
      scanFenceLen = open[1]!.length;
      continue;
    }
    if (REF_OR_FOOTNOTE_DEF_RE.test(line)) {
      return [content];
    }
  }

  const blocks: string[] = [];
  let blockStart = 0;
  let fenceChar = "";
  let fenceLen = 0;
  let blockStartedAsList = false;
  let blockStartedAsQuote = false;

  const findNextNonBlank = (from: number): number => {
    for (let j = from; j < lines.length; j += 1) {
      if ((lines[j] ?? "").trim().length > 0) return j;
    }
    return -1;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (i === blockStart && trimmed.length === 0) {
      i += 1;
      blockStart = i;
      continue;
    }

    if (i === blockStart) {
      blockStartedAsList = LIST_MARKER_RE.test(line);
      blockStartedAsQuote = BLOCKQUOTE_RE.test(line);
    }

    if (fenceChar) {
      if (isFenceClose(line, fenceChar, fenceLen)) {
        fenceChar = "";
        fenceLen = 0;
      }
      i += 1;
      continue;
    }

    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      fenceChar = open[1]![0]!;
      fenceLen = open[1]!.length;
      i += 1;
      continue;
    }

    if (trimmed.length === 0) {
      const nextIdx = findNextNonBlank(i + 1);
      if (nextIdx === -1) {
        // Trailing blank lines: keep attached to current block and finish.
        break;
      }
      const nextLine = lines[nextIdx] ?? "";
      // Preserve loose lists, indented continuation paragraphs, multi-paragraph
      // blockquotes, and setext heading underlines inside the same block.
      const continuesList =
        blockStartedAsList &&
        (LIST_MARKER_RE.test(nextLine) || /^[ \t]{2,}\S/.test(nextLine));
      const continuesQuote =
        blockStartedAsQuote && BLOCKQUOTE_RE.test(nextLine);
      const isIndentedContinuation = /^[ \t]{4,}\S/.test(nextLine);
      const isSetext = SETEXT_UNDERLINE_RE.test(nextLine);

      if (
        continuesList ||
        continuesQuote ||
        isIndentedContinuation ||
        isSetext
      ) {
        i = nextIdx;
        continue;
      }

      const slice = lines.slice(blockStart, i).join("\n");
      if (slice.trim().length > 0) {
        blocks.push(slice);
      }
      blockStart = nextIdx;
      i = nextIdx;
      continue;
    }

    i += 1;
  }

  if (blockStart < lines.length) {
    const tail = lines.slice(blockStart).join("\n");
    if (tail.trim().length > 0) {
      blocks.push(tail);
    }
  }

  return blocks.length > 0 ? blocks : [content];
}

/**
 * Fast pre-scan for the first fenced mermaid diagram source so memoized
 * Markdown blocks share `contextDiagramSource` without re-parsing the whole tree.
 */
export function extractFirstMermaidSource(content: string): string | null {
  if (!content.includes("mermaid")) return null;
  const match =
    /^[ ]{0,3}(`{3,}|~{3,})[ \t]*mermaid[^\n]*\r?\n([\s\S]*?)^[ ]{0,3}\1[ \t]*$/im.exec(
      content,
    );
  const body = match?.[2]?.trim();
  return body ? body : null;
}
