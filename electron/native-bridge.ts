import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { shell } from "electron"

import {
  createRealPowerPointDeck,
  type OfficePowerPointSlideSpec,
} from "./office-bridge.js"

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
  workspaceDir = process.cwd()
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  try {
    const trimmed = filePath.trim()
    const target = trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : path.isAbsolute(trimmed)
        ? trimmed
        : path.resolve(workspaceDir, trimmed)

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
  workspaceDir = process.cwd()
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  try {
    const trimmed = filePath.trim()
    const target = trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : path.isAbsolute(trimmed)
        ? trimmed
        : path.resolve(workspaceDir, trimmed)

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
  const trimmed = rawPath.trim()
  const expanded = trimmed.startsWith("~/")
    ? path.join(os.homedir(), trimmed.slice(2))
    : path.isAbsolute(trimmed)
      ? trimmed
      : path.resolve(workspaceDir, trimmed)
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
  workspaceDir = process.cwd()
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = targetPath.trim()
  if (!trimmed || /[\0\r\n]/.test(trimmed) || trimmed.startsWith("-")) {
    return { ok: false, error: "Invalid path for VS Code." }
  }
  const expanded = trimmed.startsWith("~/")
    ? path.join(os.homedir(), trimmed.slice(2))
    : path.isAbsolute(trimmed)
      ? trimmed
      : path.resolve(workspaceDir, trimmed)
  if (expanded.startsWith("-")) {
    return { ok: false, error: "Invalid path for VS Code." }
  }
  const allowedRoots = [
    path.resolve(workspaceDir),
    path.join(os.homedir(), ".rayu", "worktrees"),
  ]
  if (!allowedRoots.some((root) => isPathWithinAllowedRoot(expanded, root))) {
    return {
      ok: false,
      error: "Refused to open path outside the active workspace or ~/.rayu/worktrees.",
    }
  }
  const safeLine =
    typeof line === "number" && Number.isInteger(line) && line > 0
      ? line
      : undefined
  const target = safeLine ? `${expanded}:${safeLine}` : expanded
  return new Promise((resolve) => {
    const finish = (err: Error | null) => {
      resolve({ ok: !err, ...(err ? { error: err.message } : {}) })
    }
    if (process.platform === "win32") {
      // Node 22+ rejects direct `execFile("code.cmd", ...)` with EINVAL.
      // Reject cmd.exe metacharacters before invoking cmd.exe /c.
      if (/[&|<>^%!"\r\n\0]/.test(target)) {
        resolve({ ok: false, error: "Invalid characters in path for VS Code." })
        return
      }
      execFile(
        process.env.COMSPEC ?? "cmd.exe",
        ["/d", "/s", "/c", "code.cmd", "--goto", target],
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

export async function revealInFinder(
  targetPath: string
): Promise<{ ok: boolean }> {
  try {
    const expanded = targetPath.startsWith("~/")
      ? path.join(os.homedir(), targetPath.slice(2))
      : targetPath
    const resolved = path.resolve(expanded)
    shell.showItemInFolder(resolved)
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

export async function openPathInDefaultApp(
  filePath: string,
  workspaceDir = process.cwd()
): Promise<{ ok: boolean; filePath?: string; error?: string }> {
  try {
    const trimmed = filePath.trim()
    const target = trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(workspaceDir, trimmed)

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
