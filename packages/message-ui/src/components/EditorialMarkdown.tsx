import * as React from "react";
import {
  BookOpen,
  Braces,
  Check,
  Code2,
  Copy,
  Eye,
  FileDiff,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Music,
  Globe,
  Network,
  PanelRightOpen,
  Presentation,
  TextCursorInput,
} from "lucide-react";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import {
  useMessageHost,
  useMessageSessionId,
  type HighlightedCodeToken,
  type MessageHostAdapter,
} from "../adapter/MessageHostContext";
import { isLocalhostBrowserUrl } from "../helpers/local-url";
import { cn } from "../helpers/cn";
import { parseDiffLinesFromText } from "../helpers/diff-highlight";
import {
  extractFirstMermaidSource,
  readSimpleCodeFence,
  splitStableMarkdownBlocks,
} from "../helpers/markdown-blocks";
import {
  classifyInlineCode,
  exceedsHighlightBudget,
  tokenizeCodeLine,
  type InlineCodeCategory,
} from "../helpers/file-icon-theme";
import {
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  isLocalFileLinkUrl,
  parseFileLineTarget,
  type FilePreviewCategory,
} from "../helpers/file-preview-classifier";
import { layoutMermaidFlowchart } from "../helpers/mermaid-flowchart";
import { MermaidDiagramSvg } from "../helpers/MermaidDiagramSvg";
import type { MessageCitationKind } from "../types";
import { CiteLink } from "./CiteLink";
import { DiffCodeView } from "./DiffCodeView";

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  depth?: number;
  ordered?: boolean;
  lang?: string | null;
  align?: Array<"left" | "right" | "center" | null>;
  children?: MdastNode[];
}

const markdownProcessor = unified().use(remarkParse).use(remarkGfm);

function getInlineCodeClasses(category: InlineCodeCategory): string {
  switch (category) {
    case "folder":
    case "file-ts":
    case "file-rust":
    case "file-doc":
    case "file-data":
    case "file-media":
      return "text-brand-text hover:bg-brand-soft/60";
    case "command":
      return "bg-brand-softer text-brand-text";
    case "component":
      return "bg-pill-edit-bg/60 text-code-type";
    case "symbol":
      return "bg-info-soft/55 text-code-fn";
    default:
      return "bg-hover/55 text-ink";
  }
}

function getCodeLangBadgeClasses(lang: string): string {
  const lower = lang.trim().toLowerCase();
  if (lower === "diff" || lower === "patch") {
    return "bg-pill-edit-bg text-pill-edit-fg";
  }
  if (lower === "ts" || lower === "typescript" || lower === "tsx") {
    return "bg-tech-ts-bg text-tech-ts-fg";
  }
  if (lower === "js" || lower === "javascript" || lower === "jsx") {
    return "bg-tech-js-bg text-tech-js-fg";
  }
  if (lower === "rs" || lower === "rust" || lower === "toml") {
    return "bg-tech-rs-bg text-tech-rs-fg";
  }
  if (lower === "py" || lower === "python") {
    return "bg-tech-py-bg text-tech-py-fg";
  }
  if (lower === "go" || lower === "golang") {
    return "bg-tech-go-bg text-tech-go-fg";
  }
  if (lower === "json" || lower === "jsonc" || lower === "yaml" || lower === "yml") {
    return "bg-tech-json-bg text-tech-json-fg";
  }
  if (lower === "sh" || lower === "bash" || lower === "zsh" || lower === "shell") {
    return "bg-tech-sh-bg text-tech-sh-fg";
  }
  if (lower === "css" || lower === "scss") {
    return "bg-tech-css-bg text-tech-css-fg";
  }
  if (lower === "html" || lower === "xml") {
    return "bg-tech-html-bg text-tech-html-fg";
  }
  if (lower === "sql") {
    return "bg-tech-sql-bg text-tech-sql-fg";
  }
  if (lower === "md" || lower === "markdown") {
    return "bg-tech-md-bg text-tech-md-fg";
  }
  return "bg-active/70 text-muted-ink";
}

function FileCategoryInlineIcon({
  category,
  className = "size-3 shrink-0",
}: {
  category: FilePreviewCategory;
  className?: string;
}) {
  switch (category) {
    case "folder":
      return <Folder className={className} aria-hidden="true" />;
    case "excel":
      return <FileSpreadsheet className={className} aria-hidden="true" />;
    case "slide":
      return <Presentation className={className} aria-hidden="true" />;
    case "video":
      return <Film className={className} aria-hidden="true" />;
    case "audio":
      return <Music className={className} aria-hidden="true" />;
    case "image":
      return <ImageIcon className={className} aria-hidden="true" />;
    case "data":
      return <Braces className={className} aria-hidden="true" />;
    case "notebook":
      return <BookOpen className={className} aria-hidden="true" />;
    case "diagram":
      return <Network className={className} aria-hidden="true" />;
    case "word":
    case "pdf":
    case "markdown":
    case "code":
    default:
      return <FileText className={className} aria-hidden="true" />;
  }
}

function categoryToCitationKind(cat: FilePreviewCategory): MessageCitationKind {
  if (cat === "folder" || cat === "diagram") return "code";
  return cat;
}

const STREAMING_SHIKI_DEBOUNCE_MS = 250;

// During streaming only the last line typically changes. Shiki can still
// replace any line once it has tokenized the complete block.
const CodeLine = React.memo(function CodeLine({
  line,
  tokens,
}: {
  line: string;
  tokens?: HighlightedCodeToken[];
}) {
  return (
    <span className="block">
      {tokens
        ? tokens.map((token, index) => (
            <span
              key={index}
              className={token.tokenClass}
              style={token.color ? { color: token.color } : undefined}
            >
              {token.content}
            </span>
          ))
        : tokenizeCodeLine(line).map((token, index) => (
            <span key={index} className={token.className}>
              {token.text}
            </span>
          ))}
    </span>
  );
});

const CodeBlockView = React.memo(function CodeBlockView({
  value,
  lang,
  isStreaming = false,
}: {
  value: string;
  lang?: string | null;
  isStreaming?: boolean;
}) {
  const host = useMessageHost();
  const [copied, setCopied] = React.useState(false);
  const lines = React.useMemo(
    () => exceedsHighlightBudget(value) ? null : value.split(/\r?\n/),
    [value],
  );
  const langLabel = lang?.trim() || "code";
  const lowerLang = langLabel.toLowerCase();
  const parsedDiff = React.useMemo(() => {
    if (!lines) return null;
    if (lowerLang === "diff" || lowerLang === "patch") {
      const parsed = parseDiffLinesFromText(value);
      if (parsed) return parsed;
      // Even a minimal +/- snippet explicitly tagged ```diff gets green/red diff rendering
      let additions = 0;
      let deletions = 0;
      const simpleLines = lines.map((raw) => {
        if (raw.startsWith("@@")) {
          return { kind: "hunk" as const, lineNumber: null, mark: "", text: raw };
        }
        if (raw.startsWith("+") && !raw.startsWith("+++")) {
          additions += 1;
          return { kind: "add" as const, lineNumber: null, mark: "+", text: raw.slice(1) };
        }
        if (raw.startsWith("-") && !raw.startsWith("---")) {
          deletions += 1;
          return { kind: "del" as const, lineNumber: null, mark: "−", text: raw.slice(1) };
        }
        return {
          kind: "context" as const,
          lineNumber: null,
          mark: " ",
          text: raw.startsWith(" ") ? raw.slice(1) : raw,
        };
      });
      return additions > 0 || deletions > 0
        ? { lines: simpleLines, additions, deletions, files: [] }
        : null;
    }
    if (!lang) {
      return parseDiffLinesFromText(value);
    }
    return null;
  }, [lang, lines, lowerLang, value]);

  const highlightKey = `${langLabel}\0${value}`;
  const [highlightedState, setHighlightedState] = React.useState<{
    key: string;
    tokens: HighlightedCodeToken[][];
  } | null>(null);

  React.useEffect(() => {
    if (!lines || parsedDiff) return;
    const highlighter = host.highlightCodeLines;
    if (!highlighter) return;
    let cancelled = false;
    const runHighlight = () => {
      void highlighter(lines, langLabel)
        .then((tokens) => {
          if (!cancelled && tokens.length === lines.length) {
            setHighlightedState({ key: highlightKey, tokens });
          }
        })
        .catch(() => {
          // Fallback to instant synchronous tokenizeCodeLine
        });
    };

    if (isStreaming) {
      // While tokens are actively streaming into a code fence, render instant
      // synchronous highlighting and debounce Shiki to avoid 60 Hz re-tokenization.
      const timer = setTimeout(runHighlight, STREAMING_SHIKI_DEBOUNCE_MS);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }

    runHighlight();
    return () => {
      cancelled = true;
    };
  }, [host.highlightCodeLines, highlightKey, isStreaming, lines, langLabel, parsedDiff]);

  const highlighted =
    !parsedDiff && host.highlightCodeLines && highlightedState?.key === highlightKey
      ? highlightedState.tokens
      : null;

  const handleCopy = async () => {
    await host.onCopyText(value, "Copied code block");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const showEditorActions = Boolean(host.capabilities?.codeBlockEditorActions);

  return (
    <div
      data-slot="markdown-code-block"
      data-code-lang={parsedDiff ? "diff" : lowerLang}
      className="my-1.5 overflow-hidden rounded-xl border border-hairline bg-inset/80"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft bg-pane/50 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "rounded px-1.5 py-0.5 font-mono text-[11px] font-medium",
              getCodeLangBadgeClasses(parsedDiff ? "diff" : langLabel),
            )}
          >
            {parsedDiff && !lang ? "diff" : langLabel}
          </span>
          {parsedDiff ? (
            <span className="font-mono text-[11px] font-medium tabular-nums">
              {parsedDiff.additions > 0 ? (
                <span className="text-diff-add-fg">+{parsedDiff.additions}</span>
              ) : null}
              {parsedDiff.additions > 0 && parsedDiff.deletions > 0 ? " " : null}
              {parsedDiff.deletions > 0 ? (
                <span className="text-diff-del-fg">−{parsedDiff.deletions}</span>
              ) : null}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {showEditorActions && host.onInsertCodeAtCursor && (
            <button
              type="button"
              data-testid="code-block-insert-cursor"
              onClick={() => host.onInsertCodeAtCursor?.(value, langLabel)}
              title="Insert code at active editor cursor"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <TextCursorInput className="size-3" aria-hidden="true" />
              <span>Insert at Cursor</span>
            </button>
          )}

          {showEditorActions && host.onApplyCodeAsDiff && (
            <button
              type="button"
              data-testid="code-block-apply-diff"
              onClick={() => host.onApplyCodeAsDiff?.(value, langLabel)}
              title="Compare or apply as diff against active editor"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <FileDiff className="size-3" aria-hidden="true" />
              <span>Apply as Diff</span>
            </button>
          )}

          <button
            type="button"
            data-testid="code-block-copy"
            onClick={() => void handleCopy()}
            aria-label="Copy code"
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink",
              copied && "text-brand-text",
            )}
          >
            {copied ? (
              <>
                <Check className="size-3" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="size-3" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {parsedDiff ? (
        <DiffCodeView
          lines={parsedDiff.lines}
          showFileHeaders
          dataSlot="markdown-diff-block"
          className="max-h-[360px] overflow-y-auto"
        />
      ) : (
        <pre className="m-0 max-h-[320px] overflow-auto px-3.5 py-3 font-mono text-[12.2px] leading-[1.6] tabular-nums">
          <code>
            {lines
              ? lines.map((line, index) => (
                  <CodeLine key={index} line={line} tokens={highlighted?.[index]} />
                ))
              : value}
          </code>
        </pre>
      )}
    </div>
  );
});

function isMermaidCodeBlock(value: string, lang?: string | null): boolean {
  const lower = (lang ?? "").trim().toLowerCase();
  if (lower === "mermaid" || lower === "mmd") {
    return true;
  }
  if (!lower || lower === "text" || lower === "txt") {
    return /^(?:flowchart|graph)\s+(?:LR|RL|TD|TB|BT)\b/im.test(value.trim());
  }
  return false;
}

function isDiagramInlineToken(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    /\.(?:mmd|mermaid)$/i.test(trimmed) ||
    /^(?:flowchart(?:\s+(?:LR|RL|TD|TB|BT))?|mermaid(?:\s+diagram)?|architecture\s+diagram|diagram)$/i.test(
      trimmed,
    )
  );
}

function findFirstMermaidInTree(node: MdastNode): string | null {
  if (node.type === "code" && isMermaidCodeBlock(node.value ?? "", node.lang)) {
    return node.value ?? null;
  }
  if (node.children) {
    for (const child of node.children) {
      const found = findFirstMermaidInTree(child);
      if (found) return found;
    }
  }
  return null;
}

function MermaidCodeBlockCard({ value }: { value: string }) {
  const host = useMessageHost();
  const [viewMode, setViewMode] = React.useState<"preview" | "code">("preview");
  const [copied, setCopied] = React.useState(false);
  const layout = React.useMemo(() => layoutMermaidFlowchart(value), [value]);
  const lines = React.useMemo(() => value.split(/\r?\n/), [value]);

  const handleCopy = async () => {
    await host.onCopyText(value, "Copied Mermaid diagram source");
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div
      data-slot="markdown-mermaid-block"
      data-view-mode={viewMode}
      className="my-1.5 overflow-hidden rounded-[12px] border border-premium bg-pane shadow-bevel-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft bg-inset/80 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md bg-brand-soft px-2 py-0.5 font-mono text-[10.5px] font-medium tracking-wide text-brand-text uppercase">
            <Network className="size-3 shrink-0" aria-hidden="true" />
            <span>mermaid</span>
          </span>
          <span className="truncate text-xs font-medium text-ink">
            {layout.title}
          </span>
          <span className="hidden font-mono text-[10px] text-muted-ink @min-[420px]/chat:inline">
            {layout.direction}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="tablist"
            aria-label="Diagram view mode"
            className="inline-flex items-center rounded-md border border-hairline bg-pane p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "preview"}
              data-testid="inline-mermaid-preview-btn"
              onClick={() => setViewMode("preview")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium transition-colors",
                viewMode === "preview"
                  ? "bg-active text-ink shadow-xs"
                  : "text-muted-ink hover:text-ink",
              )}
            >
              <Eye className="size-3" aria-hidden="true" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "code"}
              data-testid="inline-mermaid-code-btn"
              onClick={() => setViewMode("code")}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium transition-colors",
                viewMode === "code"
                  ? "bg-active text-ink shadow-xs"
                  : "text-muted-ink hover:text-ink",
              )}
            >
              <Code2 className="size-3" aria-hidden="true" />
              <span>Code</span>
            </button>
          </div>

          {host.capabilities?.mermaidOpenInSidebar && host.onOpenDiagram && (
            <button
              type="button"
              data-testid="mermaid-open-sidebar-btn"
              onClick={() => host.onOpenDiagram?.(value, layout.title)}
              title="Open interactive diagram in right sidebar"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <PanelRightOpen className="size-3" aria-hidden="true" />
              <span>Sidebar</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label="Copy Mermaid diagram source"
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink",
              copied && "text-brand-text",
            )}
          >
            {copied ? (
              <>
                <Check className="size-3" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="size-3" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {viewMode === "preview" ? (
        <div className="p-2">
          <MermaidDiagramSvg source={value} />
        </div>
      ) : (
        <pre className="m-0 max-h-[320px] overflow-auto bg-inset px-3.5 py-3 font-mono text-[12.2px] leading-[1.6] tabular-nums">
          <code>
            {lines.map((line, lineIdx) => (
              <span key={lineIdx} className="block">
                {tokenizeCodeLine(line).map((tok, tokIdx) => (
                  <span key={tokIdx} className={tok.className}>
                    {tok.text}
                  </span>
                ))}
              </span>
            ))}
          </code>
        </pre>
      )}
    </div>
  );
}

const AT_FILE_MENTION_RE =
  /(^|[\s([{"'])(@[A-Za-z0-9._\\/-]+(?::\d+(?:-\d+|:\d+(?:-\d+(?::\d+)?)?)?|#[Ll]\d+(?:[Cc]\d+)?(?:-[Ll]?\d+(?:[Cc]\d+)?)?|#\d+(?:-\d+)?|#[A-Za-z0-9](?:[A-Za-z0-9_.\-%~]*[A-Za-z0-9_%\-~])?|\?[A-Za-z0-9_=&.\-%~]+)?)/g;

function renderPlainTextWithFilesAndMentions(
  text: string,
  keyPrefix: string,
  host: MessageHostAdapter,
  sessionId?: string,
): React.ReactNode {
  if (!text) return text;

  const renderPlainChunk = (chunk: string, chunkKey: string): React.ReactNode => {
    if (!chunk.includes(".")) return chunk;
    const segments = extractPlainTextFileSegments(chunk);
    if (segments.length === 1 && segments[0]?.type === "text") {
      return chunk;
    }
    return (
      <React.Fragment key={chunkKey}>
        {segments.map((seg, idx) => {
          if (seg.type !== "file") {
            return (
              <React.Fragment key={`${chunkKey}-t-${idx}`}>
                {seg.value}
              </React.Fragment>
            );
          }
          const parsed = parseFileLineTarget(seg.value);
          return (
            <button
              key={`${chunkKey}-f-${idx}`}
              type="button"
              data-slot="inline-file-path"
              data-preview-kind={seg.category}
              title={`Open ${seg.value}`}
              onClick={() =>
                host.onOpenFile({
                  path: parsed.path,
                  line: parsed.line ?? null,
                  endLine: parsed.endLine ?? null,
                  column: parsed.column ?? null,
                  kind: categoryToCitationKind(seg.category),
                  sessionId,
                })
              }
              className="inline cursor-pointer rounded px-0.5 font-mono text-[0.9em] font-medium text-brand-text underline decoration-brand/40 underline-offset-3 transition-colors hover:bg-brand-soft/60 hover:text-brand-bright hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {seg.value}
            </button>
          );
        })}
      </React.Fragment>
    );
  };

  if (!text.includes("@")) {
    return renderPlainChunk(text, keyPrefix);
  }

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let matchIdx = 0;
  AT_FILE_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = AT_FILE_MENTION_RE.exec(text)) !== null) {
    const lead = match[1] ?? "";
    const rawToken = match[2] ?? "";
    const trimmedToken = rawToken.replace(/[.,;!?)]+$/, "");
    const trailingPunct = rawToken.slice(trimmedToken.length);
    const category = classifyInlineCode(trimmedToken);
    const isFileMention =
      category === "file-ts" ||
      category === "file-rust" ||
      category === "file-doc" ||
      category === "file-data" ||
      category === "file-media";
    if (!isFileMention) continue;

    const tokenStart = match.index + lead.length;
    if (tokenStart > lastIndex) {
      nodes.push(
        renderPlainChunk(
          text.slice(lastIndex, tokenStart),
          `${keyPrefix}-pre-${matchIdx}`,
        ),
      );
    }
    const parsed = parseFileLineTarget(trimmedToken);
    const previewCat = classifyFilePreviewCategory(parsed.path);
    nodes.push(
      <CiteLink
        key={`${keyPrefix}-mention-${matchIdx++}`}
        citation={{
          label: trimmedToken,
          file: parsed.path,
          line: parsed.line,
          endLine: parsed.endLine,
          column: parsed.column,
          kind: categoryToCitationKind(previewCat),
        }}
      />,
    );
    if (trailingPunct) {
      nodes.push(trailingPunct);
    }
    lastIndex = match.index + match[0].length;
  }

  if (nodes.length === 0) {
    return renderPlainChunk(text, keyPrefix);
  }
  if (lastIndex < text.length) {
    nodes.push(
      renderPlainChunk(text.slice(lastIndex), `${keyPrefix}-tail`),
    );
  }
  return <React.Fragment key={keyPrefix}>{nodes}</React.Fragment>;
}

interface RenderCtx {
  host: MessageHostAdapter;
  sessionId?: string;
  contextDiagramSource: string | null;
  isStreaming: boolean;
}

function renderMdastChildren(
  nodes: MdastNode[] | undefined,
  keyPrefix: string,
  ctx: RenderCtx,
  insideInteractive = false,
): React.ReactNode {
  if (!nodes || nodes.length === 0) return null;
  return nodes.map((node, index) =>
    renderMdastNode(node, `${keyPrefix}-${index}`, ctx, insideInteractive),
  );
}

function renderMdastNode(
  node: MdastNode,
  key: string,
  ctx: RenderCtx,
  insideInteractive = false,
): React.ReactNode {
  const { host, sessionId, contextDiagramSource } = ctx;

  switch (node.type) {
    case "root":
      return (
        <React.Fragment key={key}>
          {renderMdastChildren(node.children, key, ctx, insideInteractive)}
        </React.Fragment>
      );
    case "paragraph":
      return (
        <p
          key={key}
          className="rayu-prose m-0 max-w-[72ch] text-[14px] leading-[1.6] text-body"
        >
          {renderMdastChildren(node.children, key, ctx, insideInteractive)}
        </p>
      );
    case "heading": {
      if (node.depth && node.depth <= 2) {
        return (
          <h3
            key={key}
            className="mt-4 mb-0.5 text-[15.5px] font-semibold tracking-tight text-ink"
          >
            {renderMdastChildren(node.children, key, ctx, insideInteractive)}
          </h3>
        );
      }
      return (
        <h4
          key={key}
          className="mt-2.5 -mb-0.5 text-[14.5px] font-semibold tracking-tight text-ink"
        >
          {renderMdastChildren(node.children, key, ctx, insideInteractive)}
        </h4>
      );
    }
    case "strong":
      return (
        <strong key={key} className="font-semibold text-ink">
          {renderMdastChildren(node.children, key, ctx, insideInteractive)}
        </strong>
      );
    case "emphasis":
      return (
        <em key={key} className="italic">
          {renderMdastChildren(node.children, key, ctx, insideInteractive)}
        </em>
      );
    case "delete":
      return (
        <del key={key} className="text-muted-ink line-through">
          {renderMdastChildren(node.children, key, ctx, insideInteractive)}
        </del>
      );
    case "inlineCode": {
      const value = node.value ?? "";
      if (insideInteractive) {
        return (
          <code key={key} className="font-mono text-[0.92em] break-all">
            {value}
          </code>
        );
      }

      if (
        isDiagramInlineToken(value) &&
        (Boolean(contextDiagramSource) || /\.(?:mmd|mermaid)$/i.test(value))
      ) {
        const canOpenDiagram = Boolean(host.onOpenDiagram);
        if (canOpenDiagram) {
          return (
            <button
              key={key}
              type="button"
              data-code-kind="diagram"
              onClick={() =>
                host.onOpenDiagram?.(
                  contextDiagramSource ?? "",
                  value.replace(/\.(?:mmd|mermaid)$/i, ""),
                )
              }
              title={`Open ${value} diagram`}
              className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-[0.5px] text-left align-baseline font-mono text-[0.88em] font-medium break-all text-brand-text transition-colors hover:bg-brand-soft/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Network className="size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 self-baseline break-all">{value}</span>
            </button>
          );
        }
        return (
          <code
            key={key}
            data-code-kind="diagram"
            className="inline-flex max-w-full items-center gap-1 rounded px-1 py-[0.5px] text-left align-baseline font-mono text-[0.88em] font-medium break-all text-code-type"
          >
            <Network className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 self-baseline break-all">{value}</span>
          </code>
        );
      }

      // Agents usually write the address of a server they started as code.
      if (isLocalhostBrowserUrl(value)) {
        return (
          <button
            key={key}
            type="button"
            data-code-kind="local-url"
            title={`Open ${value} in browser`}
            onClick={() =>
              host.onOpenExternalUrl(value, { preferSimpleBrowser: true })
            }
            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-[0.5px] text-left align-baseline font-mono text-[0.88em] font-medium break-all text-brand-text transition-colors hover:bg-brand-soft/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Globe className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 self-baseline break-all">{value}</span>
          </button>
        );
      }

      const category = classifyInlineCode(value);
      const isClickableFile =
        category === "file-ts" ||
        category === "file-rust" ||
        category === "file-doc" ||
        category === "file-data" ||
        category === "file-media";

      if (isClickableFile) {
        const parsed = parseFileLineTarget(value);
        const previewCat = classifyFilePreviewCategory(parsed.path);
        return (
          <CiteLink
            key={key}
            codeKind={category}
            citation={{
              label: value,
              file: parsed.path,
              line: parsed.line,
              endLine: parsed.endLine,
              column: parsed.column,
              kind: categoryToCitationKind(previewCat),
            }}
          />
        );
      }

      if (category === "folder") {
        if (host.capabilities?.folderInlineCodeClickable) {
          return (
            <button
              key={key}
              type="button"
              data-code-kind="folder"
              onClick={() =>
                host.onOpenFile({
                  path: value,
                  kind: "folder",
                  pillLabel: value,
                  sessionId,
                })
              }
              className={cn(
                "inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-[0.5px] text-left align-baseline font-mono text-[0.88em] font-medium break-all transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                getInlineCodeClasses(category),
              )}
            >
              <Folder className="size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 self-baseline break-all">{value}</span>
            </button>
          );
        }
        return (
          <code
            key={key}
            data-code-kind="folder"
            className={cn(
              "inline-flex max-w-full items-center gap-1 rounded px-1 py-[0.5px] text-left align-baseline font-mono text-[0.88em] font-medium break-all",
              getInlineCodeClasses(category),
            )}
          >
            <Folder className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 self-baseline break-all">{value}</span>
          </code>
        );
      }

      return (
        <code
          key={key}
          data-code-kind={category}
          className={cn(
            "inline-flex max-w-full items-center rounded px-1 py-[0.5px] align-baseline font-mono text-[0.88em] break-all",
            getInlineCodeClasses(category),
          )}
        >
          <span className="min-w-0 break-all">{value}</span>
        </code>
      );
    }
    case "code": {
      const rawValue = node.value ?? "";
      if (isMermaidCodeBlock(rawValue, node.lang)) {
        return <MermaidCodeBlockCard key={key} value={rawValue} />;
      }
      return (
        <CodeBlockView
          key={key}
          value={rawValue}
          lang={node.lang}
          isStreaming={ctx.isStreaming}
        />
      );
    }
    case "table": {
      const rows = node.children ?? [];
      const [headerRow, ...bodyRows] = rows;
      const alignList = node.align ?? [];
      const isNumericCell = (cell?: MdastNode): boolean => {
        if (!cell?.children?.length) return false;
        const text = cell.children
          .map((c) => c.value ?? "")
          .join("")
          .trim();
        return /^[$€£¥+\-−]?\d[\d,._]*%?$/.test(text);
      };
      const numericCols = (headerRow?.children ?? []).map((_, cIdx) => {
        if (alignList[cIdx] === "right") return true;
        if (alignList[cIdx] === "left" || alignList[cIdx] === "center") {
          return false;
        }
        return (
          bodyRows.length > 0 &&
          bodyRows.every((r) => isNumericCell(r.children?.[cIdx]))
        );
      });
      return (
        <div
          key={key}
          data-slot="markdown-table"
          className="my-2 max-w-full overflow-x-auto"
        >
          <table className="w-full border-collapse text-left text-[13.5px] leading-[1.6] tabular-nums">
            {headerRow ? (
              <thead>
                <tr className="border-b border-hairline">
                  {(headerRow.children ?? []).map((cell, cIdx) => (
                    <th
                      key={`${key}-th-${cIdx}`}
                      className={cn(
                        "py-2.5 pr-5 pl-0 text-[13px] font-semibold text-ink last:pr-0",
                        (alignList[cIdx] === "right" || numericCols[cIdx]) &&
                          "text-right",
                        alignList[cIdx] === "center" && "text-center",
                      )}
                    >
                      {renderMdastChildren(
                        cell.children,
                        `${key}-th-${cIdx}`,
                        ctx,
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
            ) : null}
            {bodyRows.length > 0 ? (
              <tbody className="divide-y divide-hairline-soft">
                {bodyRows.map((row, rIdx) => (
                  <tr key={`${key}-tr-${rIdx}`}>
                    {(row.children ?? []).map((cell, cIdx) => (
                      <td
                        key={`${key}-td-${rIdx}-${cIdx}`}
                        className={cn(
                          "py-3 pr-5 pl-0 align-top text-body last:pr-0",
                          (alignList[cIdx] === "right" || numericCols[cIdx]) &&
                            "text-right font-mono text-[13px] text-ink",
                          alignList[cIdx] === "center" && "text-center",
                        )}
                      >
                        {renderMdastChildren(
                          cell.children,
                          `${key}-td-${rIdx}-${cIdx}`,
                          ctx,
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ) : null}
          </table>
        </div>
      );
    }
    case "list":
      if (node.ordered) {
        return (
          <ol
            key={key}
            className="rayu-prose m-0 flex max-w-[72ch] list-decimal flex-col gap-2 pl-5 text-[14px] leading-[1.6] text-body marker:font-medium marker:text-muted-ink"
          >
            {renderMdastChildren(node.children, key, ctx)}
          </ol>
        );
      }
      return (
        <ul
          key={key}
          className="rayu-prose m-0 flex max-w-[72ch] list-disc flex-col gap-2 pl-5 text-[14px] leading-[1.6] text-body marker:text-muted-ink"
        >
          {renderMdastChildren(node.children, key, ctx)}
        </ul>
      );
    case "listItem":
      return (
        <li key={key} className="pl-0.5 text-body">
          {renderMdastChildren(node.children, key, ctx)}
        </li>
      );
    case "blockquote":
      return (
        <blockquote
          key={key}
          className="m-0 border-l-2 border-hairline-strong py-0.5 pl-3.5 text-[13.5px] leading-[1.6] text-muted-ink"
        >
          {renderMdastChildren(node.children, key, ctx)}
        </blockquote>
      );
    case "image": {
      const src = (node.url ?? "").trim();
      const label =
        node.alt?.trim() ||
        src.split(/[\\/]/).filter(Boolean).pop() ||
        "Image";
      if (!src) {
        return <React.Fragment key={key}>{label}</React.Fragment>;
      }
      if (!insideInteractive && isLocalFileLinkUrl(src)) {
        const parsed = parseFileLineTarget(src);
        const previewCat = classifyFilePreviewCategory(parsed.path);
        return (
          <button
            key={key}
            type="button"
            data-slot="markdown-file-image"
            data-preview-kind={previewCat}
            title={`Open ${parsed.path}`}
            onClick={() =>
              host.onOpenFile({
                path: parsed.path,
                line: parsed.line ?? null,
                endLine: parsed.endLine ?? null,
                column: parsed.column ?? null,
                kind: categoryToCitationKind(previewCat),
                pillLabel: label,
                sessionId,
              })
            }
            className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-hairline bg-inset/70 px-2 py-0.5 align-baseline text-[12px] font-medium text-brand-text transition-colors hover:border-hairline-strong hover:bg-brand-soft/60 hover:text-brand-bright focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FileCategoryInlineIcon category={previewCat} />
            <span className="min-w-0 truncate">{label}</span>
          </button>
        );
      }
      return (
        <a
          key={key}
          href={src}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (/^https?:\/\//i.test(src)) {
              e.preventDefault();
              host.onOpenExternalUrl(src);
            }
          }}
          className="inline-flex items-center gap-1 font-medium text-brand-text underline-offset-3 hover:text-brand-bright hover:underline"
        >
          <ImageIcon className="size-3 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </a>
      );
    }
    case "link": {
      const href = (node.url ?? "").trim();
      if (!insideInteractive && isLocalFileLinkUrl(href)) {
        const parsed = parseFileLineTarget(href);
        const previewCat = classifyFilePreviewCategory(parsed.path);
        const linkText =
          node.children?.map((c) => c.value ?? "").join("").trim() ||
          parsed.path;
        const targetLabel = `${parsed.path}${parsed.line ? `:${parsed.line}` : ""}`;
        const isDesktopProfile = host.capabilities?.testIdProfile === "desktop";
        return (
          <button
            key={key}
            type="button"
            data-slot="markdown-file-link"
            data-testid={`cite-link-${targetLabel}`}
            data-preview-kind={previewCat}
            title={
              isDesktopProfile
                ? `Open ${targetLabel}`
                : `Open ${targetLabel} in VS Code Editor`
            }
            onClick={() =>
              host.onOpenFile({
                path: parsed.path,
                line: parsed.line ?? null,
                endLine: parsed.endLine ?? null,
                column: parsed.column ?? null,
                kind: categoryToCitationKind(previewCat),
                pillLabel: linkText,
                sessionId,
              })
            }
            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-0.5 text-left align-baseline font-medium text-brand-text underline-offset-3 transition-colors hover:bg-brand-soft/60 hover:text-brand-bright hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FileCategoryInlineIcon category={previewCat} />
            <span className="min-w-0 break-words">
              {renderMdastChildren(node.children, key, ctx, true)}
            </span>
          </button>
        );
      }

      const opensInSimpleBrowser = isLocalhostBrowserUrl(href);
      return (
        <a
          key={key}
          href={href || "#"}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => {
            if (/^https?:\/\//i.test(href)) {
              e.preventDefault();
              host.onOpenExternalUrl(href, {
                preferSimpleBrowser: opensInSimpleBrowser,
              });
            }
          }}
          title={
            opensInSimpleBrowser ? `Open ${href} in browser` : undefined
          }
          className="font-medium text-brand-text underline-offset-3 hover:text-brand-bright hover:underline"
        >
          {renderMdastChildren(node.children, key, ctx, true)}
        </a>
      );
    }
    case "break":
      return <br key={key} />;
    case "thematicBreak":
      return <hr key={key} className="my-2 border-hairline" />;
    case "text": {
      const rawText = node.value ?? "";
      if (insideInteractive) {
        return <React.Fragment key={key}>{rawText}</React.Fragment>;
      }
      return (
        <React.Fragment key={key}>
          {renderPlainTextWithFilesAndMentions(rawText, key, host, sessionId)}
        </React.Fragment>
      );
    }
    default:
      if (node.children) {
        return (
          <React.Fragment key={key}>
            {renderMdastChildren(node.children, key, ctx)}
          </React.Fragment>
        );
      }
      return <React.Fragment key={key}>{node.value ?? ""}</React.Fragment>;
  }
}

export interface EditorialMarkdownProps {
  content: string;
  inline?: boolean;
  isStreaming?: boolean;
  className?: string;
}

const MarkdownBlock = React.memo(function MarkdownBlock({
  content,
  blockKey,
  host,
  sessionId,
  contextDiagramSource,
  isStreaming,
}: {
  content: string;
  blockKey: string;
  host: MessageHostAdapter;
  sessionId?: string;
  contextDiagramSource: string | null;
  isStreaming: boolean;
}) {
  const tree = React.useMemo<MdastNode>(() => {
    const fence = readSimpleCodeFence(content);
    if (fence) return { type: "root", children: [{ type: "code", ...fence }] };
    return markdownProcessor.parse(content) as unknown as MdastNode;
  }, [content]);
  const ctx = React.useMemo<RenderCtx>(
    () => ({ host, sessionId, contextDiagramSource, isStreaming }),
    [host, sessionId, contextDiagramSource, isStreaming],
  );
  return <>{renderMdastNode(tree, blockKey, ctx)}</>;
});

export const EditorialMarkdown = React.memo(function EditorialMarkdown({
  content,
  inline = false,
  isStreaming = false,
  className,
}: EditorialMarkdownProps) {
  const host = useMessageHost();
  const sessionId = useMessageSessionId();

  const inlineTree = React.useMemo(
    () =>
      inline
        ? (markdownProcessor.parse(content) as unknown as MdastNode)
        : null,
    [content, inline],
  );

  const blocks = React.useMemo(
    () => (inline ? [] : splitStableMarkdownBlocks(content)),
    [content, inline],
  );

  const contextDiagramSource = React.useMemo(() => {
    if (inline && inlineTree) {
      return findFirstMermaidInTree(inlineTree);
    }
    return extractFirstMermaidSource(content);
  }, [content, inline, inlineTree]);

  if (inline && inlineTree) {
    const inlineCtx: RenderCtx = {
      host,
      sessionId,
      contextDiagramSource,
      isStreaming,
    };
    const firstChild = inlineTree.children?.[0];
    if (
      inlineTree.children?.length === 1 &&
      firstChild?.type === "paragraph" &&
      firstChild.children
    ) {
      return (
        <span className={cn("rayu-prose", className)}>
          {renderMdastChildren(firstChild.children, "md-inline", inlineCtx)}
        </span>
      );
    }
    return (
      <div
        data-slot="editorial-markdown"
        className={cn(
          "rayu-prose flex min-w-0 flex-col gap-3 text-[14px] leading-[1.6] break-words",
          className,
        )}
      >
        {renderMdastNode(inlineTree, "md-root", inlineCtx)}
      </div>
    );
  }

  return (
    <div
      data-slot="editorial-markdown"
      className={cn(
        "rayu-prose flex min-w-0 flex-col gap-3 text-[14px] leading-[1.6] break-words",
        className,
      )}
    >
      {blocks.map((block, idx) => (
        <MarkdownBlock
          key={`b-${idx}`}
          blockKey={`md-b${idx}`}
          content={block}
          host={host}
          sessionId={sessionId}
          contextDiagramSource={contextDiagramSource}
          isStreaming={Boolean(isStreaming && idx === blocks.length - 1)}
        />
      ))}
    </div>
  );
});
