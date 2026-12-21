import type { MessageInlineDiffLine } from "../types";
import { tokenizeCodeLine } from "./file-icon-theme";

const MAX_LCS_LINES = 240;
const MAX_PREVIEW_LINES = 160;
const MAX_WRITE_PREVIEW_LINES = 60;
const MAX_WORD_DIFF_LINE_CHARS = 1500;
const MAX_WORD_DIFF_TOKENS = 220;
const MAX_WORD_DIFF_CHANGE_RATIO = 0.55;

export interface ParsedDiffResult {
  lines: MessageInlineDiffLine[];
  additions: number;
  deletions: number;
  files: string[];
}

export interface AnnotatedDiffSpan {
  text: string;
  className: string;
  wordDiff: "add" | "del" | null;
}

export interface AnnotatedDiffRow {
  line: MessageInlineDiffLine;
  spans: AnnotatedDiffSpan[];
}

export type StructuredOutputKind =
  | "diff"
  | "diffstat"
  | "git-status"
  | "grep"
  | "json"
  | "terminal"
  | "code"
  | "plain";

interface CharRange {
  start: number;
  end: number;
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function splitLinesPreservingContent(value: string): string[] {
  if (!value) return [];
  const normalized = normalizeNewlines(value);
  const parts = normalized.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}

function cleanPatchFilePath(raw: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (trimmed === "/dev/null") return "";
  return trimmed.replace(/^[ab]\//, "");
}

/**
 * Extracts the primary target file path from an `apply_patch` / unified diff payload.
 */
export function extractApplyPatchPrimaryFile(patchText: string): string | null {
  if (!patchText) return null;
  for (const rawLine of normalizeNewlines(patchText).split("\n")) {
    const trimmed = rawLine.trim();
    const codexMatch = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$/.exec(
      trimmed,
    );
    if (codexMatch?.[1]) {
      const cleaned = cleanPatchFilePath(codexMatch[1]);
      if (cleaned) return cleaned;
    }
    const plusMatch = /^\+\+\+\s+(.+?)(?:\t.*)?$/.exec(rawLine);
    if (plusMatch?.[1]) {
      const cleaned = cleanPatchFilePath(plusMatch[1]);
      if (cleaned) return cleaned;
    }
    const gitMatch = /^diff --git\s+a\/(.+?)\s+b\/(.+)$/.exec(trimmed);
    if (gitMatch?.[2]) {
      const cleaned = cleanPatchFilePath(gitMatch[2]);
      if (cleaned) return cleaned;
    }
    const minusMatch = /^---\s+(.+?)(?:\t.*)?$/.exec(rawLine);
    if (minusMatch?.[1]) {
      const cleaned = cleanPatchFilePath(minusMatch[1]);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

function parseHunkHeaderStarts(
  header: string,
): { oldStart: number; newStart: number } | null {
  const match = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(
    header.trim(),
  );
  if (!match) return null;
  const oldStart = Number.parseInt(match[1] ?? "1", 10);
  const newStart = Number.parseInt(match[2] ?? "1", 10);
  return {
    oldStart: Number.isFinite(oldStart) ? Math.max(1, oldStart) : 1,
    newStart: Number.isFinite(newStart) ? Math.max(1, newStart) : 1,
  };
}

/**
 * Computes a context-preserving line diff between `oldText` and `newText`.
 * Bounded for safety on large files so streaming and history rendering stay fast.
 */
export function computeLineDiffFromStrings(
  oldText: string,
  newText: string,
  options?: {
    contextLines?: number;
    maxLines?: number;
    baseOldLine?: number;
    baseNewLine?: number;
    filePath?: string;
  },
): ParsedDiffResult {
  const contextLines = options?.contextLines ?? 2;
  const maxLines = options?.maxLines ?? MAX_PREVIEW_LINES;
  const baseOld = options?.baseOldLine ?? 1;
  const baseNew = options?.baseNewLine ?? 1;
  const filePath = options?.filePath;

  const oldLines = splitLinesPreservingContent(oldText);
  const newLines = splitLinesPreservingContent(newText);

  // Fast prefix / suffix trim so identical surrounding context is cheap
  let prefixLen = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] ===
      newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const midNew = newLines.slice(prefixLen, newLines.length - suffixLen);

  if (midOld.length === 0 && midNew.length === 0) {
    return {
      lines: [],
      additions: 0,
      deletions: 0,
      files: filePath ? [filePath] : [],
    };
  }

  type Op = { kind: "context" | "del" | "add"; oldIdx?: number; newIdx?: number; text: string };
  const midOps: Op[] = [];

  if (
    midOld.length <= MAX_LCS_LINES &&
    midNew.length <= MAX_LCS_LINES &&
    midOld.length * midNew.length <= 24_000
  ) {
    const m = midOld.length;
    const n = midNew.length;
    const dp: Uint16Array[] = Array.from(
      { length: m + 1 },
      () => new Uint16Array(n + 1),
    );
    for (let i = m - 1; i >= 0; i -= 1) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          row[j] = (nextRow[j + 1] ?? 0) + 1;
        } else {
          const down = nextRow[j] ?? 0;
          const right = row[j + 1] ?? 0;
          row[j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        midOps.push({
          kind: "context",
          oldIdx: prefixLen + i,
          newIdx: prefixLen + j,
          text: midOld[i]!,
        });
        i += 1;
        j += 1;
      } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
        midOps.push({
          kind: "del",
          oldIdx: prefixLen + i,
          text: midOld[i]!,
        });
        i += 1;
      } else {
        midOps.push({
          kind: "add",
          newIdx: prefixLen + j,
          text: midNew[j]!,
        });
        j += 1;
      }
    }
    while (i < m) {
      midOps.push({ kind: "del", oldIdx: prefixLen + i, text: midOld[i]! });
      i += 1;
    }
    while (j < n) {
      midOps.push({ kind: "add", newIdx: prefixLen + j, text: midNew[j]! });
      j += 1;
    }
  } else {
    for (let i = 0; i < midOld.length; i += 1) {
      midOps.push({ kind: "del", oldIdx: prefixLen + i, text: midOld[i]! });
    }
    for (let j = 0; j < midNew.length; j += 1) {
      midOps.push({ kind: "add", newIdx: prefixLen + j, text: midNew[j]! });
    }
  }

  let additions = 0;
  let deletions = 0;
  for (const op of midOps) {
    if (op.kind === "add") additions += 1;
    else if (op.kind === "del") deletions += 1;
  }

  const lines: MessageInlineDiffLine[] = [];
  const leadContextStart = Math.max(0, prefixLen - contextLines);
  for (let i = leadContextStart; i < prefixLen; i += 1) {
    lines.push({
      kind: "context",
      oldLine: baseOld + i,
      newLine: baseNew + i,
      lineNumber: baseNew + i,
      mark: " ",
      text: oldLines[i]!,
      ...(filePath ? { filePath } : {}),
    });
  }

  for (const op of midOps) {
    if (lines.length >= maxLines) break;
    if (op.kind === "del") {
      const ln = baseOld + (op.oldIdx ?? 0);
      lines.push({
        kind: "del",
        oldLine: ln,
        lineNumber: ln,
        mark: "−",
        text: op.text,
        ...(filePath ? { filePath } : {}),
      });
    } else if (op.kind === "add") {
      const ln = baseNew + (op.newIdx ?? 0);
      lines.push({
        kind: "add",
        newLine: ln,
        lineNumber: ln,
        mark: "+",
        text: op.text,
        ...(filePath ? { filePath } : {}),
      });
    } else {
      const oLn = baseOld + (op.oldIdx ?? 0);
      const nLn = baseNew + (op.newIdx ?? 0);
      lines.push({
        kind: "context",
        oldLine: oLn,
        newLine: nLn,
        lineNumber: nLn,
        mark: " ",
        text: op.text,
        ...(filePath ? { filePath } : {}),
      });
    }
  }

  const tailContextCount = Math.min(suffixLen, contextLines);
  const oldTailStart = oldLines.length - suffixLen;
  const newTailStart = newLines.length - suffixLen;
  for (let k = 0; k < tailContextCount && lines.length < maxLines; k += 1) {
    lines.push({
      kind: "context",
      oldLine: baseOld + oldTailStart + k,
      newLine: baseNew + newTailStart + k,
      lineNumber: baseNew + newTailStart + k,
      mark: " ",
      text: oldLines[oldTailStart + k]!,
      ...(filePath ? { filePath } : {}),
    });
  }

  return {
    lines,
    additions,
    deletions,
    files: filePath ? [filePath] : [],
  };
}

/**
 * Parses unified diffs (`diff --git`, `@@ ... @@`), Codex `apply_patch` payloads
 * (`*** Begin Patch` / `*** Update File:`), or Rayu numbered diff output
 * (`42+ code` / `42- code`) into structured `MessageInlineDiffLine[]`.
 * Returns `null` when the text is not a diff.
 */
export function parseDiffLinesFromText(text: string): ParsedDiffResult | null {
  if (!text || text.trim().length === 0) return null;

  const rawLines = normalizeNewlines(text).split("\n");
  const lines: MessageInlineDiffLine[] = [];
  const files: string[] = [];
  const fileSet = new Set<string>();

  let currentFile: string | undefined;
  let inHunk = false;
  let sawStrongDiffMarker = false;
  let sawRayuEditHeader = false;
  let inFailedPatchSection = false;
  let oldLn: number | null = null;
  let newLn: number | null = null;
  let additions = 0;
  let deletions = 0;
  let numberedDiffLines = 0;

  const registerFile = (candidate: string) => {
    const cleaned = cleanPatchFilePath(candidate);
    if (!cleaned) return;
    currentFile = cleaned;
    if (!fileSet.has(cleaned)) {
      fileSet.add(cleaned);
      files.push(cleaned);
    }
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const rawLine = rawLines[idx] ?? "";
    const nextLine = rawLines[idx + 1] ?? "";
    const trimmed = rawLine.trim();

    if (trimmed === "*** Begin Patch" || trimmed === "*** End Patch") {
      sawStrongDiffMarker = true;
      inFailedPatchSection = false;
      continue;
    }

    const codexFileMatch = /^\*\*\*\s+(Update|Add|Delete)\s+File:\s*(.+)$/.exec(
      trimmed,
    );
    if (codexFileMatch) {
      sawStrongDiffMarker = true;
      inFailedPatchSection = false;
      const action = codexFileMatch[1] ?? "Update";
      const fileTarget = cleanPatchFilePath(codexFileMatch[2] ?? "");
      if (fileTarget) {
        registerFile(fileTarget);
        lines.push({
          kind: "hunk",
          lineNumber: null,
          mark: "",
          text: `${action} ${fileTarget}`,
          filePath: fileTarget,
        });
      }
      inHunk = true;
      // Only newly added files definitively start at line 1 without an @@ header
      oldLn = action === "Add" ? 1 : null;
      newLn = action === "Add" ? 1 : null;
      continue;
    }

    // Rayu tool summary headers (e.g. "Edited src/a.rs", "✓ Updated src/b.rs", "✗ Failed src/c.rs")
    if (!inHunk) {
      if (/^[\u2717\u2716]\s+/.test(trimmed)) {
        inFailedPatchSection = true;
        continue;
      }
      const rayuHeaderMatch =
        /^(?:[\u2713\u2714]\s+)?(?:Edited|Updated|Created|Deleted|Patched|Wrote)\s+([^\s(][^\n(]*?)(?:\s+\(.*\))?$/.exec(
          trimmed,
        );
      if (rayuHeaderMatch?.[1]) {
        const candidatePath = rayuHeaderMatch[1].trim().replace(/:$/, "");
        if (candidatePath.includes("/") || candidatePath.includes(".")) {
          sawRayuEditHeader = true;
          inFailedPatchSection = false;
          registerFile(candidatePath);
          continue;
        }
      }
    }

    if (inFailedPatchSection) {
      continue;
    }

    if (trimmed.startsWith("diff --git ")) {
      sawStrongDiffMarker = true;
      const m = /^diff --git\s+a\/(.+?)\s+b\/(.+)$/.exec(trimmed);
      if (m?.[2]) {
        registerFile(m[2]);
      }
      inHunk = false;
      oldLn = null;
      newLn = null;
      continue;
    }

    if (
      trimmed.startsWith("index ") &&
      /^index\s+[0-9a-f]{6,}\.\.[0-9a-f]{6,}/i.test(trimmed)
    ) {
      sawStrongDiffMarker = true;
      continue;
    }

    if (
      rawLine.startsWith("--- ") &&
      (!inHunk || nextLine.startsWith("+++ "))
    ) {
      const target = rawLine.slice(4).split("\t")[0] ?? "";
      if (target.startsWith("a/") || target === "/dev/null") {
        sawStrongDiffMarker = true;
      }
      inHunk = false;
      oldLn = null;
      newLn = null;
      const cleaned = cleanPatchFilePath(target);
      if (cleaned) {
        registerFile(cleaned);
      }
      continue;
    }

    if (rawLine.startsWith("+++ ") && !inHunk) {
      const target = rawLine.slice(4).split("\t")[0] ?? "";
      if (target.startsWith("b/") || target === "/dev/null") {
        sawStrongDiffMarker = true;
      }
      const cleaned = cleanPatchFilePath(target);
      if (cleaned) {
        registerFile(cleaned);
      }
      continue;
    }

    if (trimmed.startsWith("\\ No newline") || trimmed.startsWith("*** Move to:")) {
      continue;
    }

    if (trimmed.startsWith("@@")) {
      sawStrongDiffMarker = true;
      inHunk = true;
      const starts = parseHunkHeaderStarts(trimmed);
      oldLn = starts?.oldStart ?? null;
      newLn = starts?.newStart ?? null;
      lines.push({
        kind: "hunk",
        lineNumber: null,
        mark: "",
        text: trimmed,
        ...(currentFile ? { filePath: currentFile } : {}),
      });
      continue;
    }

    // Rayu numbered diff lines outside unified hunks (`42+ code` / `42- code` / `42  context`)
    if (!inHunk) {
      const numberedMatch = /^\s*(\d+)([+-])\s(.*)$/.exec(rawLine);
      if (numberedMatch) {
        const ln = Number.parseInt(numberedMatch[1] ?? "0", 10);
        const sign = numberedMatch[2];
        const code = numberedMatch[3] ?? "";
        numberedDiffLines += 1;
        if (sign === "+") {
          additions += 1;
          lines.push({
            kind: "add",
            newLine: ln,
            lineNumber: ln,
            mark: "+",
            text: code,
            ...(currentFile ? { filePath: currentFile } : {}),
          });
        } else {
          deletions += 1;
          lines.push({
            kind: "del",
            oldLine: ln,
            lineNumber: ln,
            mark: "−",
            text: code,
            ...(currentFile ? { filePath: currentFile } : {}),
          });
        }
        continue;
      }
      // Numbered context lines (`40  const x = 1;`) when adjacent to numbered diff lines or after a Rayu edit header
      if (
        sawRayuEditHeader ||
        numberedDiffLines > 0 ||
        /^\s*\d+[+-]\s/.test(nextLine)
      ) {
        const numberedCtxMatch = /^\s*(\d+)\s{2}(.*)$/.exec(rawLine);
        if (numberedCtxMatch) {
          const ln = Number.parseInt(numberedCtxMatch[1] ?? "0", 10);
          const code = numberedCtxMatch[2] ?? "";
          lines.push({
            kind: "context",
            oldLine: ln,
            newLine: ln,
            lineNumber: ln,
            mark: " ",
            text: code,
            ...(currentFile ? { filePath: currentFile } : {}),
          });
          continue;
        }
      }
    }

    if (inHunk) {
      if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
        const ln = newLn;
        if (newLn !== null) newLn += 1;
        additions += 1;
        lines.push({
          kind: "add",
          ...(ln !== null ? { newLine: ln, lineNumber: ln } : { lineNumber: null }),
          mark: "+",
          text: rawLine.slice(1),
          ...(currentFile ? { filePath: currentFile } : {}),
        });
        continue;
      }
      if (rawLine.startsWith("-") && !rawLine.startsWith("---")) {
        const ln = oldLn;
        if (oldLn !== null) oldLn += 1;
        deletions += 1;
        lines.push({
          kind: "del",
          ...(ln !== null ? { oldLine: ln, lineNumber: ln } : { lineNumber: null }),
          mark: "−",
          text: rawLine.slice(1),
          ...(currentFile ? { filePath: currentFile } : {}),
        });
        continue;
      }
      if (rawLine.startsWith(" ")) {
        const oLn = oldLn;
        const nLn = newLn;
        if (oldLn !== null) oldLn += 1;
        if (newLn !== null) newLn += 1;
        lines.push({
          kind: "context",
          ...(oLn !== null ? { oldLine: oLn } : {}),
          ...(nLn !== null ? { newLine: nLn, lineNumber: nLn } : { lineNumber: null }),
          mark: " ",
          text: rawLine.slice(1),
          ...(currentFile ? { filePath: currentFile } : {}),
        });
        continue;
      }
      if (rawLine === "") {
        continue;
      }
      // Non-diff line ends the hunk cleanly unless it's another file header
      inHunk = false;
    }
  }

  const hasChanges = additions > 0 || deletions > 0;
  if (!hasChanges) return null;
  if (!sawStrongDiffMarker && !sawRayuEditHeader && numberedDiffLines < 2) {
    return null;
  }

  return {
    lines: lines.slice(0, MAX_PREVIEW_LINES),
    additions,
    deletions,
    files,
  };
}

function readStringField(
  args: Record<string, unknown> | null,
  keys: readonly string[],
): string | undefined {
  if (!args) return undefined;
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string") return val;
  }
  return undefined;
}

/**
 * Extracts a structured diff preview (`lines`, `additions`, `deletions`, `file`)
 * from any edit/write/patch/notebook tool call or diff-bearing tool output.
 */
export function extractDiffPreviewFromToolCall(
  toolName: string,
  args: Record<string, unknown> | null,
  output: string,
): (ParsedDiffResult & { file?: string }) | null {
  const lower = toolName.trim().toLowerCase().replace(/^functions\./, "");

  // 1. If the tool output itself already contains a unified/numbered/patch diff, use it.
  const fromOutput = parseDiffLinesFromText(output);
  const argFilePath =
    readStringField(args, ["file_path", "path", "notebook_path", "filePath"]) ??
    undefined;

  if (fromOutput) {
    return {
      ...fromOutput,
      file: argFilePath ?? fromOutput.files[0],
    };
  }

  // 1b. Batch tool calls containing edit/write/patch subcalls (e.g. historical batch steps)
  if (lower === "batch" && Array.isArray(args?.tool_calls)) {
    const combinedLines: MessageInlineDiffLine[] = [];
    const combinedFiles: string[] = [];
    const fileSet = new Set<string>();
    let additions = 0;
    let deletions = 0;

    for (const rawSub of args.tool_calls) {
      if (!rawSub || typeof rawSub !== "object" || Array.isArray(rawSub)) continue;
      const entry = rawSub as Record<string, unknown>;
      const subName =
        readStringField(entry, ["tool", "name", "tool_name"]) ?? "";
      if (!subName || subName.toLowerCase() === "batch") continue;
      const nested =
        (entry.parameters && typeof entry.parameters === "object" && !Array.isArray(entry.parameters)
          ? (entry.parameters as Record<string, unknown>)
          : null) ??
        (entry.arguments && typeof entry.arguments === "object" && !Array.isArray(entry.arguments)
          ? (entry.arguments as Record<string, unknown>)
          : null) ??
        (entry.args && typeof entry.args === "object" && !Array.isArray(entry.args)
          ? (entry.args as Record<string, unknown>)
          : null) ??
        (entry.input && typeof entry.input === "object" && !Array.isArray(entry.input)
          ? (entry.input as Record<string, unknown>)
          : null) ??
        entry;
      const subDiff = extractDiffPreviewFromToolCall(subName, nested, "");
      if (!subDiff || subDiff.lines.length === 0) continue;
      additions += subDiff.additions;
      deletions += subDiff.deletions;
      for (const f of subDiff.files) {
        if (!fileSet.has(f)) {
          fileSet.add(f);
          combinedFiles.push(f);
        }
      }
      if (subDiff.file && !fileSet.has(subDiff.file)) {
        fileSet.add(subDiff.file);
        combinedFiles.push(subDiff.file);
      }
      for (const line of subDiff.lines) {
        if (combinedLines.length >= MAX_PREVIEW_LINES) break;
        combinedLines.push(
          subDiff.file && !line.filePath ? { ...line, filePath: subDiff.file } : line,
        );
      }
      if (combinedLines.length >= MAX_PREVIEW_LINES) break;
    }

    if (combinedLines.length > 0) {
      return {
        lines: combinedLines,
        additions,
        deletions,
        files: combinedFiles,
        file: combinedFiles[0],
      };
    }
    return null;
  }

  // 2. apply_patch / patch tool input
  if (lower === "apply_patch" || lower === "patch") {
    const patchText = readStringField(args, [
      "patch_text",
      "patch",
      "diff",
      "input",
    ]);
    if (patchText) {
      const parsed = parseDiffLinesFromText(patchText);
      if (parsed) {
        return {
          ...parsed,
          file: argFilePath ?? parsed.files[0] ?? extractApplyPatchPrimaryFile(patchText) ?? undefined,
        };
      }
    }
    return null;
  }

  // 3. multiedit tool input (`edits: [{ old_string, new_string }]`)
  if (lower === "multiedit" || lower === "multi_edit") {
    const rawEdits = Array.isArray(args?.edits) ? args.edits : [];
    const combinedLines: MessageInlineDiffLine[] = [];
    let additions = 0;
    let deletions = 0;

    for (let idx = 0; idx < rawEdits.length; idx += 1) {
      const item = rawEdits[idx];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const oldStr = readStringField(rec, ["old_string", "old_text", "oldString", "oldText"]) ?? "";
      const newStr = readStringField(rec, ["new_string", "new_text", "newString", "newText"]) ?? "";
      if (!oldStr && !newStr) continue;

      if (combinedLines.length > 0 && rawEdits.length > 1) {
        combinedLines.push({
          kind: "hunk",
          lineNumber: null,
          mark: "",
          text: `@@ edit ${idx + 1} @@`,
          ...(argFilePath ? { filePath: argFilePath } : {}),
        });
      }
      const part = computeLineDiffFromStrings(oldStr, newStr, {
        contextLines: 2,
        maxLines: Math.max(12, MAX_PREVIEW_LINES - combinedLines.length),
        filePath: argFilePath,
      });
      additions += part.additions;
      deletions += part.deletions;
      combinedLines.push(...part.lines);
      if (combinedLines.length >= MAX_PREVIEW_LINES) break;
    }

    if (combinedLines.length === 0) return null;
    return {
      lines: combinedLines.slice(0, MAX_PREVIEW_LINES),
      additions,
      deletions,
      files: argFilePath ? [argFilePath] : [],
      file: argFilePath,
    };
  }

  // 4. Single edit / replace tool input (`old_string` -> `new_string`)
  if (lower === "edit" || lower === "edit_file" || lower === "replace") {
    const oldStr = readStringField(args, ["old_string", "old_text", "oldString", "oldText"]);
    const newStr = readStringField(args, ["new_string", "new_text", "newString", "newText"]);
    if (oldStr !== undefined || newStr !== undefined) {
      const diff = computeLineDiffFromStrings(oldStr ?? "", newStr ?? "", {
        contextLines: 2,
        filePath: argFilePath,
      });
      if (diff.lines.length > 0) {
        return { ...diff, file: argFilePath };
      }
    }
    return null;
  }

  // 5. write / write_file tool input (`content`)
  if (lower === "write" || lower === "write_file") {
    const content = readStringField(args, ["content", "text", "new_content"]);
    if (content && content.length > 0) {
      const allLines = splitLinesPreservingContent(content);
      const previewSlice = allLines.slice(0, MAX_WRITE_PREVIEW_LINES);
      const lines: MessageInlineDiffLine[] = previewSlice.map((line, i) => ({
        kind: "add",
        newLine: i + 1,
        lineNumber: i + 1,
        mark: "+",
        text: line,
        ...(argFilePath ? { filePath: argFilePath } : {}),
      }));
      return {
        lines,
        additions: allLines.length,
        deletions: 0,
        files: argFilePath ? [argFilePath] : [],
        file: argFilePath,
      };
    }
    return null;
  }

  // 6. notebook_edit / notebookedit tool input
  if (lower === "notebook_edit" || lower === "notebookedit") {
    const editMode = (readStringField(args, ["edit_mode"]) ?? "replace").toLowerCase();
    const oldSrc = readStringField(args, ["old_source", "old_string"]) ?? "";
    const newSrc = readStringField(args, ["new_source", "new_string"]) ?? "";
    if (editMode === "delete" && oldSrc) {
      const diff = computeLineDiffFromStrings(oldSrc, "", { filePath: argFilePath });
      return diff.lines.length > 0 ? { ...diff, file: argFilePath } : null;
    }
    if (oldSrc || newSrc) {
      const diff = computeLineDiffFromStrings(oldSrc, newSrc, { filePath: argFilePath });
      return diff.lines.length > 0 ? { ...diff, file: argFilePath } : null;
    }
  }

  return null;
}

const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g;

interface OffsetToken {
  text: string;
  start: number;
  end: number;
}

function splitWordTokens(line: string): OffsetToken[] {
  const out: OffsetToken[] = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_TOKEN_RE.exec(line)) !== null) {
    out.push({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return out;
}

function mergeRanges(ranges: CharRange[]): CharRange[] {
  if (ranges.length <= 1) return ranges;
  const merged: CharRange[] = [ranges[0]!];
  for (let i = 1; i < ranges.length; i += 1) {
    const prev = merged[merged.length - 1]!;
    const cur = ranges[i]!;
    if (cur.start <= prev.end) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function computeWordDiffRanges(
  oldLine: string,
  newLine: string,
): { delRanges: CharRange[]; addRanges: CharRange[] } | null {
  if (
    !oldLine ||
    !newLine ||
    oldLine === newLine ||
    oldLine.length > MAX_WORD_DIFF_LINE_CHARS ||
    newLine.length > MAX_WORD_DIFF_LINE_CHARS
  ) {
    return null;
  }

  const oldTokens = splitWordTokens(oldLine);
  const newTokens = splitWordTokens(newLine);
  if (
    oldTokens.length === 0 ||
    newTokens.length === 0 ||
    oldTokens.length > MAX_WORD_DIFF_TOKENS ||
    newTokens.length > MAX_WORD_DIFF_TOKENS
  ) {
    return null;
  }

  const m = oldTokens.length;
  const n = newTokens.length;
  const dp: Uint16Array[] = Array.from(
    { length: m + 1 },
    () => new Uint16Array(n + 1),
  );
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    const oldText = oldTokens[i]!.text;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldText === newTokens[j]!.text) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const delRanges: CharRange[] = [];
  const addRanges: CharRange[] = [];
  let changedDelChars = 0;
  let changedAddChars = 0;

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldTokens[i]!.text === newTokens[j]!.text) {
      i += 1;
      j += 1;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      const tok = oldTokens[i]!;
      delRanges.push({ start: tok.start, end: tok.end });
      changedDelChars += tok.end - tok.start;
      i += 1;
    } else {
      const tok = newTokens[j]!;
      addRanges.push({ start: tok.start, end: tok.end });
      changedAddChars += tok.end - tok.start;
      j += 1;
    }
  }
  while (i < m) {
    const tok = oldTokens[i]!;
    delRanges.push({ start: tok.start, end: tok.end });
    changedDelChars += tok.end - tok.start;
    i += 1;
  }
  while (j < n) {
    const tok = newTokens[j]!;
    addRanges.push({ start: tok.start, end: tok.end });
    changedAddChars += tok.end - tok.start;
    j += 1;
  }

  const totalChars = oldLine.length + newLine.length;
  const changedRatio = (changedDelChars + changedAddChars) / Math.max(1, totalChars);
  if (changedRatio > MAX_WORD_DIFF_CHANGE_RATIO) {
    return null;
  }

  return {
    delRanges: mergeRanges(delRanges),
    addRanges: mergeRanges(addRanges),
  };
}

function overlayWordDiffOnSyntaxTokens(
  lineText: string,
  ranges: CharRange[] | undefined,
  diffKind: "add" | "del" | null,
): AnnotatedDiffSpan[] {
  const syntaxTokens = tokenizeCodeLine(lineText);
  if (!ranges || ranges.length === 0 || !diffKind) {
    return syntaxTokens.map((tok) => ({
      text: tok.text,
      className: tok.className,
      wordDiff: null,
    }));
  }

  const spans: AnnotatedDiffSpan[] = [];
  let cursor = 0;
  let rangeIdx = 0;

  for (const tok of syntaxTokens) {
    const tokStart = cursor;
    const tokEnd = cursor + tok.text.length;
    cursor = tokEnd;

    let pos = tokStart;
    while (rangeIdx < ranges.length && ranges[rangeIdx]!.end <= tokStart) {
      rangeIdx += 1;
    }

    let r = rangeIdx;
    while (r < ranges.length && ranges[r]!.start < tokEnd) {
      const range = ranges[r]!;
      if (range.start > pos) {
        spans.push({
          text: tok.text.slice(pos - tokStart, range.start - tokStart),
          className: tok.className,
          wordDiff: null,
        });
      }
      const overlapStart = Math.max(pos, range.start);
      const overlapEnd = Math.min(tokEnd, range.end);
      if (overlapEnd > overlapStart) {
        spans.push({
          text: tok.text.slice(overlapStart - tokStart, overlapEnd - tokStart),
          className: tok.className,
          wordDiff: diffKind,
        });
      }
      pos = Math.max(pos, overlapEnd);
      if (range.end <= tokEnd) {
        r += 1;
      } else {
        break;
      }
    }

    if (pos < tokEnd) {
      spans.push({
        text: tok.text.slice(pos - tokStart),
        className: tok.className,
        wordDiff: null,
      });
    }
  }

  return spans;
}

/**
 * Annotates diff rows with both syntax token classes (`tokenizeCodeLine`) AND
 * intra-line word-level diff highlights on paired `del` / `add` blocks.
 */
export function buildAnnotatedDiffRows(
  lines: MessageInlineDiffLine[],
): AnnotatedDiffRow[] {
  const rangeByIndex = new Map<number, { kind: "add" | "del"; ranges: CharRange[] }>();

  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind !== "del") {
      i += 1;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i]?.kind === "del") {
      i += 1;
    }
    const delEnd = i;
    const addStart = i;
    while (i < lines.length && lines[i]?.kind === "add") {
      i += 1;
    }
    const addEnd = i;

    const delCount = delEnd - delStart;
    const addCount = addEnd - addStart;
    const pairCount = Math.min(delCount, addCount);

    for (let k = 0; k < pairCount; k += 1) {
      const delIdx = delStart + k;
      const addIdx = addStart + k;
      const paired = computeWordDiffRanges(
        lines[delIdx]!.text,
        lines[addIdx]!.text,
      );
      if (paired) {
        if (paired.delRanges.length > 0) {
          rangeByIndex.set(delIdx, { kind: "del", ranges: paired.delRanges });
        }
        if (paired.addRanges.length > 0) {
          rangeByIndex.set(addIdx, { kind: "add", ranges: paired.addRanges });
        }
      }
    }
  }

  return lines.map((line, index) => {
    if (line.kind === "hunk") {
      return {
        line,
        spans: [
          {
            text: line.text,
            className: "text-diff-hunk-fg",
            wordDiff: null,
          },
        ],
      };
    }

    const wordDiff = rangeByIndex.get(index);
    return {
      line,
      spans: overlayWordDiffOnSyntaxTokens(
        line.text,
        wordDiff?.ranges,
        wordDiff?.kind ?? null,
      ),
    };
  });
}

/**
 * Classifies arbitrary tool output so `ToolOutputView` renders diffs, diffstats,
 * git status, grep matches, JSON, test/terminal logs, and code with semantic colors.
 */
export function classifyStructuredOutput(
  output: string,
  toolName?: string,
): StructuredOutputKind {
  const trimmed = output.trim();
  if (!trimmed || trimmed === "(no output)") return "plain";

  if (parseDiffLinesFromText(output) !== null) {
    return "diff";
  }

  const lines = normalizeNewlines(output)
    .split("\n")
    .filter((l) => l.trim().length > 0);

  // git diff --stat output
  const diffStatLineCount = lines.filter((l) =>
    /^\s*\S.+\|\s+\d+\s+[+-]+\s*$/.test(l),
  ).length;
  const hasDiffStatSummary = lines.some((l) =>
    /\d+\s+files?\s+changed\b/.test(l),
  );
  if (diffStatLineCount > 0 && (hasDiffStatSummary || diffStatLineCount >= 2)) {
    return "diffstat";
  }

  // git status --short output (` M path`, `?? path`, `A  path`, `D  path`, `R  a -> b`)
  if (
    lines.length > 0 &&
    lines.length <= 200 &&
    lines.every((l) =>
      /^(?:[ MADRCU?!]{2}|[MADRCU?!])\s+(?:"[^"]+"|\S+)(?:\s+->\s+(?:"[^"]+"|\S+))?\s*$/.test(
        l,
      ),
    ) &&
    lines.every((l) => /[MADRCU?!]/.test(l.slice(0, 2)))
  ) {
    return "git-status";
  }

  // JSON payload
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      // fall through
    }
  }

  // grep / ripgrep / compiler location lines (`path/file.rs:42: code` or `C:\path\file.rs:42: code`)
  const grepLineCount = lines.filter((l) =>
    /^(?:[A-Za-z]:[\\/])?[^\s:]+\.[a-z0-9]{1,8}:\d+(?::\d+)?:/.test(l.trim()),
  ).length;
  if (grepLineCount >= 1 && grepLineCount >= Math.ceil(lines.length * 0.4)) {
    return "grep";
  }

  // Terminal / build / test output
  const lowerTool = (toolName ?? "").trim().toLowerCase();
  const hasTerminalSignals = lines.some((l) =>
    /\b(?:PASS|FAIL|passed|failed|error(?:\[E\d+\])?:|warning:|WARN|Compiling|Finished|running \d+ tests?|Test Files|ok\.)\b/i.test(
      l,
    ) ||
    /^\s*[\u2713\u2717\u2714\u2716]\s/.test(l),
  );
  if (
    hasTerminalSignals ||
    lowerTool === "bash" ||
    lowerTool === "run_command" ||
    lowerTool === "shell" ||
    lowerTool === "bg"
  ) {
    return "terminal";
  }

  // Source code (e.g. read_file output or code snippet)
  if (
    lowerTool === "read" ||
    lowerTool === "read_file" ||
    lowerTool === "codemode" ||
    lines.some((l) =>
      /^\s*(?:import |export |const |let |function |pub |fn |struct |impl |class |def |interface |type )/.test(
        l,
      ),
    )
  ) {
    return "code";
  }

  return "plain";
}
