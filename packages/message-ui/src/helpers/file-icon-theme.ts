import {
  isAmbiguousBareFilename,
  isRecognizedFilePath,
  KNOWN_EXTENSIONLESS_FILENAMES,
  parseFileLineTarget,
} from "./file-preview-classifier";

export type InlineCodeCategory =
  | "folder"
  | "file-ts"
  | "file-rust"
  | "file-doc"
  | "file-data"
  | "file-media"
  | "component"
  | "command"
  | "symbol"
  | "plain";

export function getFileColorClass(filenameOrPath: string): string {
  const lower = filenameOrPath.trim().toLowerCase();
  if (lower.endsWith("/") || lower.endsWith("\\")) return "text-folder";
  if (/\.(tsx?|jsx?|mjs|cjs|mts|cts)$/.test(lower)) return "text-code-fn";
  if (/\.(rs|toml|c|cpp|h|hpp|go|py|java|kt|swift|rb|php)$/.test(lower)) {
    return "text-code-num";
  }
  if (/\.(json|jsonc|ya?ml|env|lock)$/.test(lower)) return "text-code-str";
  if (/\.(md|mdx|txt|log)$/.test(lower)) return "text-code-type";
  if (/\.(xlsx|xlsm|xls|csv|tsv)$/.test(lower)) return "text-office-excel";
  if (/\.(docx?|rtf)$/.test(lower)) return "text-office-word";
  if (/\.(pptx|ppt|key|ipynb)$/.test(lower)) return "text-office-ppt";
  if (/\.pdf$/.test(lower)) return "text-danger";
  if (/\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/.test(lower)) return "text-code-type";
  if (/\.(mp3|wav|m4a|ogg|flac|aac|opus)$/.test(lower)) return "text-code-kw";
  if (/\.(png|jpg|jpeg|gif|webp|avif|bmp|ico|svg)$/.test(lower)) {
    return "text-office-excel";
  }
  if (/\.(css|scss|html|htm|xml)$/.test(lower)) return "text-info";
  if (/\.(sh|zsh|bash|ps1)$/.test(lower)) return "text-code-kw";
  return "text-code-fn";
}

function classifyPathLikeFile(rawToken: string): InlineCodeCategory | null {
  if (!rawToken || /\s/.test(rawToken)) return null;
  if (/^(?:https?|mailto):/i.test(rawToken)) return null;

  const cleaned = parseFileLineTarget(rawToken).path;
  if (!cleaned || cleaned.endsWith("/") || cleaned.endsWith("\\")) return null;
  if (isAmbiguousBareFilename(cleaned)) return null;

  const baseName = cleaned.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (!baseName) return null;

  if (
    KNOWN_EXTENSIONLESS_FILENAMES.has(baseName) ||
    /^\.env\.[a-z0-9_-]+$/i.test(baseName)
  ) {
    return baseName.startsWith(".env") || baseName.endsWith(".lock")
      ? "file-data"
      : "file-doc";
  }

  // Reject bare extensions like `.tsx` or `.json` without a filename stem
  if (/^\.[a-z0-9]{1,8}$/i.test(cleaned)) {
    return null;
  }

  if (
    /\.(mp4|m4v|webm|mov|mkv|ogv|avi|mp3|wav|m4a|ogg|flac|aac|opus|png|jpe?g|gif|webp|avif|bmp|ico|svg|pdf)$/i.test(
      baseName,
    )
  ) {
    return "file-media";
  }
  if (
    /\.(tsx?|jsx?|mjs|cjs|mts|cts|css|scss|sass|less|html?|vue|svelte|astro)$/i.test(
      baseName,
    )
  ) {
    return "file-ts";
  }
  if (
    /\.(rs|toml|go|py|pyi|ipynb|sh|zsh|bash|fish|ps1|bat|cmd|c|h|cc|cpp|cxx|hpp|java|kt|kts|swift|rb|php|zig|lua|ex|exs|dart|scala|r|jl|dockerfile|prisma|proto|tf|hcl|sql|graphql|gql)$/i.test(
      baseName,
    )
  ) {
    return "file-rust";
  }
  if (/\.(md|mdx|markdown|rst|docx?|rtf|pptx?|key|txt|log)$/i.test(baseName)) {
    return "file-doc";
  }
  if (
    /\.(jsonc?|json5|ya?ml|env(?:\.[a-z0-9_-]+)?|ini|cfg|conf|xml|lock|xlsx?|xlsm|csv|tsv)$/i.test(
      baseName,
    )
  ) {
    return "file-data";
  }
  if (isRecognizedFilePath(rawToken)) {
    return "file-ts";
  }

  return null;
}

export function classifyInlineCode(raw: string): InlineCodeCategory {
  const val = raw.trim();
  if (!val) return "plain";

  const hasWhitespace = /\s/.test(val);

  if (
    (val.endsWith("/") || val.endsWith("\\")) &&
    val.length > 1 &&
    !val.startsWith("http") &&
    !hasWhitespace
  ) {
    return "folder";
  }

  const fileCategory = classifyPathLikeFile(val);
  if (fileCategory) {
    return fileCategory;
  }

  if (
    /^(pnpm|npm|npx|yarn|bun|cargo|git|node|tsc|vite|vitest|eslint|pip3?|python3?|uv|brew|curl|gh|docker|make|markitdown|libreoffice|soffice|\/[a-z0-9_-]|rayu:|--[a-z]|GET |POST |PUT |DELETE )/i.test(
      val,
    )
  ) {
    return "command";
  }

  if (
    /^<[A-Z][A-Za-z0-9]*[\s/>]/.test(val) ||
    /^[A-Z][a-zA-Z0-9]{2,}$/.test(val)
  ) {
    return "component";
  }

  if (
    !hasWhitespace &&
    (/^[a-z_][a-z0-9]*_[a-z0-9_]+$/i.test(val) ||
      /^[a-zA-Z_$][a-zA-Z0-9_$.]*\([^)]*\)$/.test(val) ||
      /^\.[a-z0-9]{2,6}$/i.test(val))
  ) {
    return "symbol";
  }

  return "plain";
}

export interface CodeSyntaxToken {
  text: string;
  className: string;
}

const CODE_KEYWORDS = new Set([
  "import",
  "export",
  "from",
  "default",
  "as",
  "const",
  "let",
  "var",
  "function",
  "return",
  "async",
  "await",
  "if",
  "else",
  "switch",
  "case",
  "break",
  "continue",
  "for",
  "while",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "class",
  "extends",
  "implements",
  "interface",
  "type",
  "enum",
  "readonly",
  "private",
  "public",
  "protected",
  "static",
  "true",
  "false",
  "null",
  "undefined",
  "pub",
  "fn",
  "struct",
  "impl",
  "trait",
  "match",
  "use",
  "mod",
  "mut",
  "ref",
  "self",
  "Self",
  "where",
  "crate",
  "def",
  "pass",
  "in",
  "of",
  "package",
  "func",
  "defer",
  "go",
  "chan",
  "subgraph",
  "end",
  "flowchart",
  "graph",
  "sequenceDiagram",
]);

// Token spans and highlighter grammars can cost much more than the source,
// especially for generated files, minified lines and large command outputs.
// Keep the original text available for reading, copying and editor actions.
export function exceedsHighlightBudget(source: string): boolean {
  if (source.length > 50_000) return true;
  let lines = 1;
  let lineStart = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n" || source[i] === "\r") {
      if (++lines > 1_000) return true;
      if (source[i] === "\r" && source[i + 1] === "\n") i++;
      lineStart = i + 1;
    } else if (i - lineStart >= 2_000) {
      return true;
    }
  }
  return false;
}

const TOKEN_PATTERN =
  /(\/\/.*$|#\[[^\]]+\]|#.*$|@[A-Za-z_][A-Za-z0-9_]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b(?=\s*\()|\b[a-z_$][A-Za-z0-9_$]*\b(?=\s*:)|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*\b)/g;

export function tokenizeCodeLine(line: string): CodeSyntaxToken[] {
  if (!line) return [{ text: " ", className: "text-code-plain" }];

  const tokens: CodeSyntaxToken[] = [];
  let lastIndex = 0;
  TOKEN_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        text: line.slice(lastIndex, match.index),
        className: "text-code-plain",
      });
    }

    const raw = match[0];
    let className = "text-code-plain";

    if (raw.startsWith("#[")) {
      className = "text-code-fn";
    } else if (raw.startsWith("//") || raw.startsWith("#")) {
      className = "text-code-com italic";
    } else if (raw.startsWith("@")) {
      className = "text-code-fn font-medium";
    } else if (
      raw.startsWith('"') ||
      raw.startsWith("'") ||
      raw.startsWith("`")
    ) {
      className = "text-code-str";
    } else if (/^\d/.test(raw)) {
      className = "text-code-num";
    } else if (CODE_KEYWORDS.has(raw)) {
      className = "text-code-kw";
    } else if (/^[A-Z]/.test(raw)) {
      className = "text-code-type";
    } else {
      const nextSlice = line.slice(match.index + raw.length);
      if (/^\s*\(/.test(nextSlice)) {
        className = "text-code-fn";
      } else if (/^\s*:/.test(nextSlice)) {
        className = "text-code-prop";
      }
    }

    tokens.push({ text: raw, className });
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < line.length) {
    tokens.push({
      text: line.slice(lastIndex),
      className: "text-code-plain",
    });
  }

  return tokens;
}
