import * as React from "react";
import {
  BookOpen,
  Braces,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Music,
  Presentation,
} from "lucide-react";

import {
  useMessageHost,
  useMessageSessionId,
} from "../adapter/MessageHostContext";
import { basenameOf, cn } from "../helpers/cn";
import {
  classifyFilePreviewCategory,
  parseFileLineTarget,
} from "../helpers/file-preview-classifier";
import { TechFileBadge } from "../helpers/TechFileBadge";
import type { MessageCitationItem, MessageCitationKind } from "../types";

export interface CiteLinkProps {
  citation: MessageCitationItem;
  codeKind?: string;
  onNavigate?: (citation: MessageCitationItem) => void;
  className?: string;
}

function resolveEffectiveKind(
  citation: MessageCitationItem,
  resolvedPath: string,
): MessageCitationKind {
  if (citation.kind) return citation.kind;
  const cat = classifyFilePreviewCategory(resolvedPath);
  if (cat === "folder" || cat === "diagram") return "code";
  return cat;
}

export function CiteLink({
  citation,
  codeKind,
  onNavigate,
  className,
}: CiteLinkProps) {
  const host = useMessageHost();
  const sessionId = useMessageSessionId();
  const parsed = React.useMemo(
    () => parseFileLineTarget(citation.file),
    [citation.file],
  );
  const resolvedPath = parsed.path;
  const resolvedLine = citation.line ?? parsed.line;
  const resolvedEndLine = citation.endLine ?? parsed.endLine;
  const resolvedColumn = citation.column ?? parsed.column;
  const kind = resolveEffectiveKind(citation, resolvedPath);

  const handleClick = () => {
    if (kind === "browser" && /^https?:\/\//i.test(resolvedPath)) {
      host.onOpenExternalUrl(resolvedPath);
    } else {
      host.onOpenFile({
        path: resolvedPath,
        line: resolvedLine ?? null,
        endLine: resolvedEndLine ?? null,
        column: resolvedColumn ?? null,
        kind,
        pillLabel: citation.label || basenameOf(resolvedPath),
        sessionId,
      });
    }

    onNavigate?.({
      ...citation,
      file: resolvedPath,
      line: resolvedLine,
      endLine: resolvedEndLine,
      column: resolvedColumn,
      kind,
    });
  };

  const displayLabel =
    citation.label ||
    (resolvedLine
      ? `${basenameOf(resolvedPath)}:${resolvedLine}${
          resolvedEndLine ? `-${resolvedEndLine}` : ""
        }`
      : basenameOf(resolvedPath));

  return (
    <button
      type="button"
      data-slot="cite-link"
      data-testid={`cite-link-${resolvedPath}${resolvedLine ? `:${resolvedLine}` : ""}`}
      data-cite-kind={kind}
      data-code-kind={codeKind}
      onClick={handleClick}
      title={`Open ${resolvedPath}${resolvedLine ? `:${resolvedLine}` : ""}`}
      className={cn(
        "cite-link inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-[5px] px-1 py-0.5 align-baseline font-mono text-[12px] font-medium text-brand-text no-underline transition-colors hover:bg-brand-soft hover:text-brand-bright hover:underline hover:underline-offset-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {kind === "code" ? (
        <TechFileBadge path={resolvedPath} className="size-3.5 shrink-0" />
      ) : kind === "browser" ? (
        <Globe className="size-3 shrink-0 text-info" aria-hidden="true" />
      ) : kind === "excel" ? (
        <FileSpreadsheet
          className="size-3 shrink-0 text-office-excel"
          aria-hidden="true"
        />
      ) : kind === "word" ? (
        <FileText
          className="size-3 shrink-0 text-office-word"
          aria-hidden="true"
        />
      ) : kind === "slide" ? (
        <Presentation
          className="size-3 shrink-0 text-office-ppt"
          aria-hidden="true"
        />
      ) : kind === "video" ? (
        <Film className="size-3 shrink-0 text-code-type" aria-hidden="true" />
      ) : kind === "audio" ? (
        <Music className="size-3 shrink-0 text-code-kw" aria-hidden="true" />
      ) : kind === "image" ? (
        <ImageIcon
          className="size-3 shrink-0 text-office-excel"
          aria-hidden="true"
        />
      ) : kind === "data" ? (
        <Braces className="size-3 shrink-0 text-code-str" aria-hidden="true" />
      ) : kind === "notebook" ? (
        <BookOpen className="size-3 shrink-0 text-office-ppt" aria-hidden="true" />
      ) : kind === "markdown" || kind === "pdf" || kind === "html" ? (
        <FileText
          className="size-3 shrink-0 text-code-type"
          aria-hidden="true"
        />
      ) : (
        <FileCode2
          className="size-3 shrink-0 text-code-fn"
          aria-hidden="true"
        />
      )}
      {/* self-baseline: line the file name up with the sentence, not the icon. */}
      <span className="min-w-0 self-baseline truncate">{displayLabel}</span>
    </button>
  );
}
