import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { shell } from "electron"

import {
  createRealPowerPointDeck,
  type OfficePowerPointSlideSpec,
} from "./office-bridge.js"
import {
  isExplicitOutsideEscapePath,
  resolveExistingWorkspaceFile,
  sanitizeFileOpenTarget,
} from "./shared/file-open-resolver.js"
import { expandHomePath } from "./shared/path-and-git-guards.js"
import { WINDOWS_SECURITY_URL } from "./shared/engine-block.js"

function dedupeNonEmptyRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of roots) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = path.resolve(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

function resolveBridgeUserPath(rawPath: string, workspaceDir: string): string {
  const expanded = expandHomePath(rawPath)
  return path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(workspaceDir, expanded)
}

function resolveReadableNativePath(
  rawPath: string,
  workspaceDir: string,
  extraRoots?: readonly string[]
): string {
  const roots = dedupeNonEmptyRoots([...(extraRoots ?? []), workspaceDir])
  const allowedRoots = dedupeNonEmptyRoots([
    ...roots,
    path.join(os.homedir(), ".rayu"),
  ])
  if (!isExplicitOutsideEscapePath(rawPath, allowedRoots)) {
    const matched = resolveExistingWorkspaceFile(rawPath, {
      roots,
      allowedRoots,
    })
    if (matched) {
      return matched
    }
  }
  const sanitized = sanitizeFileOpenTarget(rawPath).path || rawPath
  return resolveBridgeUserPath(sanitized, roots[0] ?? workspaceDir)
}

const EXCEL_EXTENSIONS = new Set([
  ".xlsx",
  ".xls",
  ".xlsm",
  ".xlsb",
  ".csv",
  ".ods",
])

const WORD_EXTENSIONS = new Set([".docx", ".doc", ".rtf", ".odt"])

const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".ksh",
  ".csh",
  ".command",
  ".app",
  ".action",
  ".workflow",
  ".exe",
  ".bat",
  ".cmd",
  ".com",
  ".msi",
  ".msp",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".mjs",
  ".cjs",
  ".wsf",
  ".wsh",
  ".ps1",
  ".psm1",
  ".psd1",
  ".scr",
  ".pif",
  ".lnk",
  ".hta",
  ".jar",
  ".py",
  ".rb",
  ".pl",
  ".dmg",
  ".pkg",
  ".deb",
  ".rpm",
  ".appimage",
  ".run",
  ".bin",
  ".desktop",
])

export function isBlockedDefaultAppExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)
}

function openFileWithAppOrDefault(
  filePath: string,
  macAppName: string
): Promise<boolean> {
  if (process.platform === "darwin") {
    return new Promise((resolve) => {
      execFile("open", ["-a", macAppName, filePath], (err) => {
        if (err) {
          void shell.openPath(filePath).then((errMsg) => resolve(errMsg === ""))
          return
        }
        resolve(true)
      })
    })
  }
  return shell.openPath(filePath).then((errMsg) => errMsg === "")
}

export async function openInExcel(
  filePath: string,
  workspaceDir = process.cwd(),
  extraRoots?: readonly string[]
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  try {
    const target = resolveReadableNativePath(filePath, workspaceDir, extraRoots)

    if (!fs.existsSync(target)) {
      return { ok: false, error: `Excel file not found: ${target}` }
    }
    const ext = path.extname(target).toLowerCase()
    if (!EXCEL_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        error: `Refused to open non-spreadsheet file "${path.basename(target)}" in Excel.`,
      }
    }

    const ok = await openFileWithAppOrDefault(target, "Microsoft Excel")
    return { ok, filePath: target }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function openInWord(
  filePath: string,
  workspaceDir = process.cwd(),
  extraRoots?: readonly string[]
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  try {
    const target = resolveReadableNativePath(filePath, workspaceDir, extraRoots)

    if (!fs.existsSync(target)) {
      return { ok: false, error: `Word document not found: ${target}` }
    }
    const ext = path.extname(target).toLowerCase()
    if (!WORD_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        error: `Refused to open non-document file "${path.basename(target)}" in Word.`,
      }
    }

    const ok = await openFileWithAppOrDefault(target, "Microsoft Word")
    return { ok, filePath: target }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export interface PowerPointSlideInput extends OfficePowerPointSlideSpec {
  id: string
}

export async function openInPowerPoint(
  input: {
    filePath?: string
    fileName?: string
    title: string
    slides: PowerPointSlideInput[]
    /** The pane has unsaved edits; save them (in place when possible) first. */
    dirty?: boolean
    expectedMtimeMs?: number
  },
  workspaceDir = process.cwd()
): Promise<{ ok: boolean; filePath: string; conflict?: boolean; savedAsCopy?: boolean }> {
  try {
    const existing = input.filePath?.trim()
      ? resolveUserPath(input.filePath, workspaceDir)
      : undefined
    if (existing && fs.existsSync(existing) && input.dirty !== true) {
      // Never regenerate a deck the user only wants to look at.
      const ok = await openFileWithAppOrDefault(existing, "Microsoft PowerPoint")
      return { ok, filePath: existing }
    }
    const created = await createRealPowerPointDeck(workspaceDir, {
      filePath: input.filePath,
      fileName: input.fileName,
      title: input.title,
      slides: input.slides,
      expectedMtimeMs: input.expectedMtimeMs,
    })
    if (created.conflict) {
      return { ok: false, conflict: true, filePath: created.filePath }
    }
    const ok = await openFileWithAppOrDefault(
      created.filePath,
      "Microsoft PowerPoint"
    )
    return {
      ok,
      filePath: created.filePath,
      ...(created.savedAsCopy ? { savedAsCopy: true } : {}),
    }
  } catch {
    return { ok: false, filePath: "" }
  }
}

function resolveUserPath(rawPath: string, workspaceDir: string): string {
  const expanded = resolveBridgeUserPath(rawPath, workspaceDir)
  return expanded.toLowerCase().endsWith(".pptx") ? expanded : `${expanded}.pptx`
}

function safeRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const trailingSegments: string[] = []
    let cursor = resolved
    while (true) {
      const parent = path.dirname(cursor)
      if (!parent || parent === cursor) {
        return resolved
      }
      trailingSegments.unshift(path.basename(cursor))
      cursor = parent
      try {
        return path.join(fs.realpathSync(cursor), ...trailingSegments)
      } catch {
        // Continue walking up to the deepest existing ancestor.
      }
    }
  }
}

function isPathWithinAllowedRoot(candidatePath: string, rootPath: string): boolean {
  const candidate = safeRealpath(candidatePath)
  const root = safeRealpath(rootPath)
  const rel = path.relative(root, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

export async function openInVSCode(
  targetPath: string,
  line?: number,
  workspaceDir = process.cwd(),
  extraRoots?: readonly string[]
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = targetPath.trim()
  if (!trimmed || /[\0\r\n]/.test(trimmed) || trimmed.startsWith("-")) {
    return { ok: false, error: "Invalid path for VS Code." }
  }
  const roots = dedupeNonEmptyRoots([...(extraRoots ?? []), workspaceDir])
  const sanitized = sanitizeFileOpenTarget(trimmed)
  const expanded = resolveReadableNativePath(trimmed, workspaceDir, extraRoots)
  if (expanded.startsWith("-")) {
    return { ok: false, error: "Invalid path for VS Code." }
  }
  const allowedRoots = dedupeNonEmptyRoots([
    ...roots.map((root) => path.resolve(root)),
    path.join(os.homedir(), ".rayu", "worktrees"),
  ])
  if (!allowedRoots.some((root) => isPathWithinAllowedRoot(expanded, root))) {
    return {
      ok: false,
      error: "Refused to open path outside the active workspace or ~/.rayu/worktrees.",
    }
  }
  const effectiveLine = line ?? sanitized.line
  const safeLine =
    typeof effectiveLine === "number" && Number.isInteger(effectiveLine) && effectiveLine > 0
      ? effectiveLine
      : undefined
  const target = safeLine ? `${expanded}:${safeLine}` : expanded
  return new Promise((resolve) => {
    const finish = (err: Error | null) => {
      resolve({ ok: !err, ...(err ? { error: err.message } : {}) })
    }
    if (process.platform === "win32") {
      // Node 22+ rejects direct `execFile("code.cmd", ...)` with EINVAL.
      // Reject cmd.exe metacharacters and quote `target` verbatim under `/s /c`
      // so legal Windows filename delimiters (`,`, `;`, `=`) are not split.
      if (/[&|<>^%!"\r\n\0]/.test(target)) {
        resolve({ ok: false, error: "Invalid characters in path for VS Code." })
        return
      }
      execFile(
        process.env.COMSPEC ?? "cmd.exe",
        ["/d", "/s", "/c", `"code.cmd --goto "${target}""`],
        { windowsHide: true, windowsVerbatimArguments: true },
        finish
      )
      return
    }
    execFile("code", ["--goto", target], finish)
  })
}

export async function openExternal(url: string): Promise<{ ok: boolean }> {
  try {
    const parsed = new URL(url.trim())
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false }
    }
    await shell.openExternal(parsed.toString())
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

/** Shows the page of Windows that has the switch of Smart App Control. */
export async function openWindowsSecurity(): Promise<void> {
  await shell.openExternal(WINDOWS_SECURITY_URL)
}

/** Shows the page of the Microsoft Store that updates the apps of this PC. */
export async function openStoreUpdates(): Promise<void> {
  await shell.openExternal("ms-windows-store://downloadsandupdates")
}

export async function revealInFinder(
  targetPath: string
): Promise<{ ok: boolean }> {
  try {
    const resolved = path.resolve(expandHomePath(targetPath))
    shell.showItemInFolder(resolved)
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

export async function openPathInDefaultApp(
  filePath: string,
  workspaceDir = process.cwd(),
  extraRoots?: readonly string[]
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  try {
    const target = resolveReadableNativePath(filePath, workspaceDir, extraRoots)

    if (!fs.existsSync(target)) {
      return { ok: false, error: `File not found: ${target}` }
    }
    if (isBlockedDefaultAppExtension(target)) {
      return {
        ok: false,
        error: `Refused to launch executable or script "${path.basename(target)}" with the OS default handler.`,
      }
    }

    const errMsg = await shell.openPath(target)
    if (errMsg) {
      return { ok: false, filePath: target, error: errMsg }
    }
    return { ok: true, filePath: target }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
