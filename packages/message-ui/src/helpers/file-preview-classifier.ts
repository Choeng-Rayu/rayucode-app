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
  | "notebook"
  | "markdown"
  | "diagram"
  | "code";

export interface ParsedFileReference {
  raw: string;
  cleanPath: string;
  basename: string;
  ext: string;
  line: number | null;
  endLine?: number;
  column?: number;
  isFolder: boolean;
}

export interface ParsedFileLineTarget {
  path: string;
  line?: number;
  endLine?: number;
  column?: number;
}

const EXCEL_EXTS = new Set([".xlsx", ".xlsm", ".xls", ".csv", ".tsv"]);
const WORD_EXTS = new Set([".docx", ".doc"]);
const SLIDE_EXTS = new Set([".pptx", ".ppt"]);
const VIDEO_EXTS = new Set([
  ".mp4",
  ".m4v",
  ".webm",
  ".mov",
  ".mkv",
  ".ogv",
  ".avi",
]);
const AUDIO_EXTS = new Set([
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".flac",
  ".aac",
  ".opus",
]);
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
]);
const PDF_EXTS = new Set([".pdf"]);
const DATA_EXTS = new Set([".json", ".jsonc", ".json5", ".yaml", ".yml"]);
const NOTEBOOK_EXTS = new Set([".ipynb"]);
const MARKDOWN_EXTS = new Set([".md", ".mdx", ".markdown"]);
const DIAGRAM_EXTS = new Set([".mmd", ".mermaid"]);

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
  ".pyi",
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
  ".zig",
  ".lua",
  ".ex",
  ".exs",
  ".dart",
  ".scala",
  ".r",
  ".jl",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".bat",
  ".cmd",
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
  ".rst",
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
]);

export const ALL_RECOGNIZED_FILE_EXTS = new Set<string>([
  ...EXCEL_EXTS,
  ...WORD_EXTS,
  ...SLIDE_EXTS,
  ...VIDEO_EXTS,
  ...AUDIO_EXTS,
  ...IMAGE_EXTS,
  ...PDF_EXTS,
  ...DATA_EXTS,
  ...NOTEBOOK_EXTS,
  ...MARKDOWN_EXTS,
  ...DIAGRAM_EXTS,
  ...CODE_AND_TEXT_EXTS,
]);

export const KNOWN_EXTENSIONLESS_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "justfile",
  "procfile",
  "jenkinsfile",
  "vagrantfile",
  "gemfile",
  "rakefile",
  "brewfile",
  "license",
  "readme",
  "changelog",
  "cargo.lock",
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".dockerignore",
  ".npmrc",
  ".nvmrc",
  ".editorconfig",
  ".prettierrc",
  ".eslintrc",
  ".env",
  ".env.local",
  ".env.example",
  ".env.development",
  ".env.production",
  ".env.test",
]);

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
]);

const SINGLE_LETTER_PROSE_EXTS = new Set([".c", ".h"]);

function getExtLower(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? filePath;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx).toLowerCase();
}

export function parseFileLineTarget(raw: string): ParsedFileLineTarget {
  let trimmed = raw.trim().replace(/^[`'"<]+|[`'">]+$/g, "");
  if (trimmed.startsWith("@") && !trimmed.startsWith("@/")) {
    trimmed = trimmed.slice(1);
  }
  let wasFileUrl = false;
  if (/^file:\/\//i.test(trimmed)) {
    wasFileUrl = true;
    const withoutScheme = trimmed.replace(/^file:\/\//i, "");
    // Distinguish local file URLs (`file:///C:/...` or `file:///Users/...`)
    // from Windows UNC URLs (`file://server/share/...`).
    if (withoutScheme.startsWith("/")) {
      trimmed = withoutScheme;
    } else if (/^localhost[\\/]/i.test(withoutScheme)) {
      trimmed = withoutScheme.slice("localhost".length);
    } else {
      trimmed = `\\\\${withoutScheme.replace(/\//g, "\\")}`;
    }
    try {
      trimmed = decodeURIComponent(trimmed);
    } catch {
      // keep raw path if malformed escape sequence
    }
    if (/^\/[A-Za-z]:[\\/]/.test(trimmed)) {
      trimmed = trimmed.slice(1);
    }
  }

  let line: number | undefined;
  let endLine: number | undefined;
  let column: number | undefined;

  const hashMatch = trimmed.match(/^(.+?)#L(\d+)(?:-L?(\d+))?$/i);
  if (hashMatch && hashMatch[1]) {
    trimmed = hashMatch[1];
    line = Number.parseInt(hashMatch[2] ?? "1", 10);
    endLine = hashMatch[3] ? Number.parseInt(hashMatch[3], 10) : undefined;
  } else {
    const colonMatch = trimmed.match(/^(.+?):(\d+)(?:-(\d+)|:(\d+))?$/);
    if (colonMatch && colonMatch[1] && !/^[A-Za-z]$/.test(colonMatch[1])) {
      trimmed = colonMatch[1];
      line = Number.parseInt(colonMatch[2] ?? "1", 10);
      endLine = colonMatch[3] ? Number.parseInt(colonMatch[3], 10) : undefined;
      column = colonMatch[4] ? Number.parseInt(colonMatch[4], 10) : undefined;
    }
  }

  if (!wasFileUrl && /%[0-9A-Fa-f]{2}/.test(trimmed)) {
    try {
      trimmed = decodeURIComponent(trimmed);
    } catch {
      // keep raw path when percent sequence is malformed
    }
  }

  return {
    path: trimmed,
    ...(line !== undefined && Number.isFinite(line) ? { line } : {}),
    ...(endLine !== undefined && Number.isFinite(endLine) ? { endLine } : {}),
    ...(column !== undefined && Number.isFinite(column) ? { column } : {}),
  };
}

export function parseFileReference(raw: string): ParsedFileReference {
  const parsedTarget = parseFileLineTarget(raw);
  const working = parsedTarget.path;

  const isFolder =
    (working.endsWith("/") || working.endsWith("\\")) &&
    working.length > 1 &&
    !/^[a-z]+:\/\//i.test(working);

  const trimmedNoTrailing = working.replace(/[\\/]+$/, "");
  const basename =
    trimmedNoTrailing.split(/[\\/]/).filter(Boolean).pop() ?? working;
  const ext = isFolder ? "" : getExtLower(basename);

  return {
    raw,
    cleanPath: working,
    basename,
    ext,
    line: parsedTarget.line ?? null,
    endLine: parsedTarget.endLine,
    column: parsedTarget.column,
    isFolder,
  };
}

export function classifyFilePreviewCategory(
  rawPath: string,
): FilePreviewCategory {
  const parsed = parseFileReference(rawPath);
  if (parsed.isFolder) return "folder";
  const { ext } = parsed;

  if (EXCEL_EXTS.has(ext)) return "excel";
  if (WORD_EXTS.has(ext)) return "word";
  if (SLIDE_EXTS.has(ext)) return "slide";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (PDF_EXTS.has(ext)) return "pdf";
  if (DATA_EXTS.has(ext)) return "data";
  if (NOTEBOOK_EXTS.has(ext)) return "notebook";
  if (MARKDOWN_EXTS.has(ext)) return "markdown";
  if (DIAGRAM_EXTS.has(ext)) return "diagram";
  return "code";
}

export function isRecognizedFilePath(
  raw: string,
  options?: { allowSpaces?: boolean },
): boolean {
  const trimmed = raw.trim();
  if (!trimmed || (!options?.allowSpaces && /\s/.test(trimmed))) return false;
  if (/^(?:https?|mailto|tel|data|javascript):/i.test(trimmed)) return false;
  if (trimmed.startsWith("#")) return false;

  const parsed = parseFileReference(trimmed);
  if (parsed.isFolder) return true;

  const lowerBase = parsed.basename.toLowerCase();
  if (KNOWN_EXTENSIONLESS_FILENAMES.has(lowerBase)) return true;
  if (/^\.env\.[a-z0-9_-]+$/i.test(lowerBase)) return true;

  // Avoid bare dot-extensions like ".mp4" or ".xlsx"
  if (/^\.[a-z0-9]+$/i.test(parsed.cleanPath)) return false;

  if (!parsed.ext) return false;
  if (!ALL_RECOGNIZED_FILE_EXTS.has(parsed.ext)) return false;

  // Guard against common JS/code expressions when no slash is present
  const hasPathSep = /[\\/]/.test(parsed.cleanPath);
  if (!hasPathSep && parsed.ext === ".log" && lowerBase === "console.log") {
    return false;
  }
  if (!hasPathSep && parsed.ext === ".env" && lowerBase === "process.env") {
    return false;
  }
  if (
    !hasPathSep &&
    parsed.ext === ".rs" &&
    /^(?:self|super|crate)\.rs$/i.test(lowerBase)
  ) {
    return false;
  }

  return true;
}

export function isLocalFileLinkUrl(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#")) return false;
  if (/^(?:https?|mailto|tel|data|javascript|blob):/i.test(trimmed)) {
    return false;
  }
  if (/^file:\/\//i.test(trimmed)) return true;
  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith(".\\") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("..\\") ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("~\\") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\\\") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  ) {
    return true;
  }
  return isRecognizedFilePath(trimmed, { allowSpaces: true });
}

export type PlainTextSegment =
  | { type: "text"; value: string }
  | { type: "file"; value: string; category: FilePreviewCategory };

const PLAIN_FILE_CANDIDATE_RE =
  /(?:^|[\s([{"'`])((?:(?:~[\\/]|(?:\.\.?)[\\/]|\/|\\\\|[A-Za-z]:[\\/])[A-Za-z0-9._@+\-\\/]*[A-Za-z0-9_-]|[A-Za-z0-9][A-Za-z0-9._@+\-\\/]*)\.[A-Za-z0-9]{1,8}(?::\d+(?:-\d+|:\d+)?|#L\d+(?:-L?\d+)?)?)(?=$|[\s)\]}"'`,;!?]|(?:\.(?:\s|$)))/g;

export function extractPlainTextFileSegments(text: string): PlainTextSegment[] {
  if (!text || !text.includes(".")) {
    return [{ type: "text", value: text }];
  }

  const segments: PlainTextSegment[] = [];
  let lastIndex = 0;
  PLAIN_FILE_CANDIDATE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PLAIN_FILE_CANDIDATE_RE.exec(text)) !== null) {
    const fullMatch = match[0];
    const candidate = match[1];
    if (!candidate) continue;

    const leadingLen = fullMatch.length - candidate.length;
    const startIdx = match.index + leadingLen;
    const endIdx = startIdx + candidate.length;

    const beforeCtx = text.slice(Math.max(0, startIdx - 12), startIdx);
    if (
      /https?:\/\/[^\s]*$/i.test(beforeCtx) ||
      /@$/.test(beforeCtx) ||
      /www\.$/i.test(beforeCtx)
    ) {
      continue;
    }

    if (
      candidate.includes("@") ||
      /^v?\d+\.\d+(?:\.\d+)*$/i.test(candidate)
    ) {
      continue;
    }

    if (!isRecognizedFilePath(candidate)) {
      continue;
    }

    const parsedCandidate = parseFileReference(candidate);
    const hasPathSep = /[\\/]/.test(parsedCandidate.cleanPath);
    if (!hasPathSep) {
      if (
        AMBIGUOUS_PROSE_FRAMEWORK_NAMES.has(
          parsedCandidate.basename.toLowerCase(),
        )
      ) {
        continue;
      }
      if (SINGLE_LETTER_PROSE_EXTS.has(parsedCandidate.ext)) {
        continue;
      }
    }

    if (startIdx > lastIndex) {
      segments.push({ type: "text", value: text.slice(lastIndex, startIdx) });
    }
    segments.push({
      type: "file",
      value: candidate,
      category: classifyFilePreviewCategory(candidate),
    });
    lastIndex = endIdx;
  }

  if (segments.length === 0) {
    return [{ type: "text", value: text }];
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", value: text.slice(lastIndex) });
  }

  return segments;
}
