import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import {
  isInsideDir,
  renameWithWindowsRetrySync,
  rmSyncWithWindowsRetry,
} from "./path-and-git-guards.js"

const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const WINDOWS_INVALID_SEGMENT_CHARS_RE = /[<>:"|?*]/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) < 0x20) return true
  }
  return false
}

function hasWindowsIncompatibleSegment(relPath: string): boolean {
  return relPath.split("/").some(
    (segment) =>
      WINDOWS_INVALID_SEGMENT_CHARS_RE.test(segment) ||
      hasControlChar(segment) ||
      segment.endsWith(".") ||
      segment.endsWith(" ") ||
      WINDOWS_RESERVED_DEVICE_RE.test(segment)
  )
}

export const OBSIDIAN_CONNECTORS_CATEGORY = "Obsidian Connectors"
export const OBSIDIAN_CONNECTORS_URL = "https://obsidian.md/help/connectors"
export const OBSIDIAN_SKILLS_OWNER = "obsidianmd"
export const OBSIDIAN_SKILLS_REPO = "obsidian-skills"

export interface EndorsedSkillMetadata {
  name: string
  description: string
  category: string
  source: string
  install: string
}

export const OBSIDIAN_CONNECTORS_CATALOG: readonly EndorsedSkillMetadata[] = [
  {
    name: "obsidian-markdown",
    description:
      "Create and edit Obsidian Flavored Markdown (.md) notes with wikilinks, embeds, callouts, properties, and Obsidian-specific syntax.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install obsidian-markdown (or install all 7: rayu skills install obsidian)",
  },
  {
    name: "obsidian-bases",
    description:
      "Create and edit Obsidian Bases (.base) with views, filters, formulas, and summaries.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install obsidian-bases (or install all 7: rayu skills install obsidian)",
  },
  {
    name: "json-canvas",
    description:
      "Create and edit Obsidian Canvas (.canvas) files using the JSON Canvas format with nodes, edges, groups, and connections.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install json-canvas (or install all 7: rayu skills install obsidian)",
  },
  {
    name: "obsidian-cli",
    description:
      "Interact with local Obsidian vaults via the Obsidian CLI, including searching, reading, managing notes, and plugin/theme development.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install obsidian-cli (or install all 7: rayu skills install obsidian)",
  },
  {
    name: "obsidian-headless",
    description:
      "Sync and publish Obsidian vaults from the command line using Obsidian Headless (ob) without the desktop app.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install obsidian-headless (or install all 7: rayu skills install obsidian)",
  },
  {
    name: "defuddle",
    description:
      "Extract clean Markdown from web pages using Defuddle, removing clutter to save tokens.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install defuddle (or install all 7: rayu skills install obsidian)",
  },
  {
    name: "knap",
    description:
      "Render Markdown templates from JSON or CSV data using Knap, including batch file generation.",
    category: OBSIDIAN_CONNECTORS_CATEGORY,
    source: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO} (${OBSIDIAN_CONNECTORS_URL})`,
    install:
      "rayu skills install knap (or install all 7: rayu skills install obsidian)",
  },
] as const

const ENDORSED_SKILL_REPOS: Readonly<Record<string, { owner: string; repo: string }>> = {
  ...Object.fromEntries(
    OBSIDIAN_CONNECTORS_CATALOG.map((item) => [
      item.name,
      { owner: OBSIDIAN_SKILLS_OWNER, repo: OBSIDIAN_SKILLS_REPO },
    ])
  ),
  "frontend-design": { owner: "anthropics", repo: "skills" },
  "cuopt-developer": { owner: "NVIDIA", repo: "skills" },
  "cuopt-install": { owner: "NVIDIA", repo: "skills" },
  "cuopt-numerical-optimization-api-c": { owner: "NVIDIA", repo: "skills" },
  "cuopt-numerical-optimization-api-cli": { owner: "NVIDIA", repo: "skills" },
  "cuopt-numerical-optimization-api-python": { owner: "NVIDIA", repo: "skills" },
  "cuopt-numerical-optimization-formulation": { owner: "NVIDIA", repo: "skills" },
  "cuopt-routing-api-python": { owner: "NVIDIA", repo: "skills" },
  "cuopt-routing-formulation": { owner: "NVIDIA", repo: "skills" },
  "cuopt-server-api-python": { owner: "NVIDIA", repo: "skills" },
  "cuopt-server-common": { owner: "NVIDIA", repo: "skills" },
  "cuopt-user-rules": { owner: "NVIDIA", repo: "skills" },
  "cupynumeric-install": { owner: "NVIDIA", repo: "skills" },
  "cupynumeric-migration-readiness": { owner: "NVIDIA", repo: "skills" },
  "cupynumeric-hdf5": { owner: "NVIDIA", repo: "skills" },
  "cupynumeric-parallel-data-load": { owner: "NVIDIA", repo: "skills" },
  "accelerated-computing-cudf": { owner: "NVIDIA", repo: "skills" },
  "cudaq-guide": { owner: "NVIDIA", repo: "skills" },
  "tilegym-adding-cutile-kernel": { owner: "NVIDIA", repo: "skills" },
}

const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024
const MAX_EXTRACTED_BYTES = 50 * 1024 * 1024
const MAX_EXTRACTED_FILES = 2_000
const DISCOVERY_MAX_DEPTH = 6

export type SkillInstallScope = "global" | "project"

export interface ResolvedSkillSource {
  owner: string
  repo: string
  gitRef?: string
  skillFilter: string[]
  displaySource: string
  archiveUrl: string
}

export interface InstalledSkillRecord {
  name: string
  description: string
  path: string
  scope: SkillInstallScope
  updated: boolean
}

export interface SkillInstallOutcome {
  source: string
  targetDir: string
  scope: SkillInstallScope
  installed: InstalledSkillRecord[]
}

function normalizeSkillArg(raw: string): string {
  return raw.trim().replace(/^\/+/, "")
}

function validateGitHubSegment(segment: string, label: string): void {
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("..") ||
    !/^[A-Za-z0-9._-]+$/.test(segment)
  ) {
    throw new Error(`Invalid GitHub ${label} name '${segment}'.`)
  }
}

function validateGitRef(ref: string): void {
  if (
    !ref ||
    ref.includes("..") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    !/^[A-Za-z0-9._/-]+$/.test(ref)
  ) {
    throw new Error(`Invalid git ref '${ref}'.`)
  }
}

function buildArchiveUrl(owner: string, repo: string, gitRef?: string): string {
  return gitRef
    ? `https://github.com/${owner}/${repo}/archive/${gitRef}.tar.gz`
    : `https://github.com/${owner}/${repo}/archive/HEAD.tar.gz`
}

function isObsidianConnectorsUrl(host: string, segments: string[]): boolean {
  const lower = segments.map((s) => s.toLowerCase())
  if (host === "obsidian.md" || host === "www.obsidian.md") {
    return (
      (lower.length === 2 &&
        lower[0] === "help" &&
        (lower[1] === "connectors" || lower[1] === "skills")) ||
      (lower.length === 1 && lower[0] === "connectors")
    )
  }
  if (host === "help.obsidian.md") {
    return (
      (lower.length === 1 &&
        (lower[0] === "connectors" || lower[0] === "skills")) ||
      (lower.length === 2 &&
        lower[0] === "extending-obsidian" &&
        lower[1] === "connectors")
    )
  }
  return false
}

export function resolveSkillSource(
  target: string,
  explicitSkills: readonly string[] = []
): ResolvedSkillSource {
  const trimmed = target.trim()
  if (!trimmed) {
    throw new Error(
      "Skill source is required. Pass 'obsidian', 'https://obsidian.md/help/connectors', an endorsed skill name, or 'owner/repo'."
    )
  }

  const cleanedExplicit = explicitSkills
    .map(normalizeSkillArg)
    .filter((s) => s.length > 0)

  const bare = normalizeSkillArg(trimmed)
  const lower = bare.toLowerCase()

  if (
    lower === "obsidian" ||
    lower === "obsidian-connectors" ||
    lower === "obsidian-skills" ||
    lower === "obsidian@obsidian-skills"
  ) {
    return {
      owner: OBSIDIAN_SKILLS_OWNER,
      repo: OBSIDIAN_SKILLS_REPO,
      skillFilter: cleanedExplicit,
      displaySource: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO}`,
      archiveUrl: buildArchiveUrl(OBSIDIAN_SKILLS_OWNER, OBSIDIAN_SKILLS_REPO),
    }
  }

  if (trimmed.includes("://")) {
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      throw new Error(`Invalid skill source URL: ${trimmed}`)
    }
    if (parsed.protocol !== "https:") {
      throw new Error(
        `Skill source URL must use https:// (got '${parsed.protocol}').`
      )
    }
    if (parsed.username || parsed.password) {
      throw new Error("Skill source URL must not contain embedded credentials.")
    }
    const host = parsed.hostname.toLowerCase()
    const segments = parsed.pathname.split("/").filter(Boolean)

    if (isObsidianConnectorsUrl(host, segments)) {
      return {
        owner: OBSIDIAN_SKILLS_OWNER,
        repo: OBSIDIAN_SKILLS_REPO,
        skillFilter: cleanedExplicit,
        displaySource: `${OBSIDIAN_SKILLS_OWNER}/${OBSIDIAN_SKILLS_REPO}`,
        archiveUrl: buildArchiveUrl(OBSIDIAN_SKILLS_OWNER, OBSIDIAN_SKILLS_REPO),
      }
    }

    if (host === "github.com" || host === "www.github.com") {
      if (segments.length < 2) {
        throw new Error(
          `GitHub URL must include owner and repository: ${trimmed}`
        )
      }
      const owner = segments[0]
      const repo = segments[1].replace(/\.git$/i, "")
      validateGitHubSegment(owner, "owner")
      validateGitHubSegment(repo, "repository")

      let gitRef: string | undefined
      if (segments.length >= 4 && segments[2] === "tree") {
        gitRef = segments[3]
        validateGitRef(gitRef)
      }

      return {
        owner,
        repo,
        ...(gitRef ? { gitRef } : {}),
        skillFilter: cleanedExplicit,
        displaySource: `${owner}/${repo}`,
        archiveUrl: buildArchiveUrl(owner, repo, gitRef),
      }
    }

    throw new Error(
      `Unsupported skill source host '${host}'. Supported sources are https://obsidian.md/help/connectors and https://github.com/<owner>/<repo>.`
    )
  }

  const endorsedRepo = ENDORSED_SKILL_REPOS[lower]
  if (endorsedRepo) {
    return {
      owner: endorsedRepo.owner,
      repo: endorsedRepo.repo,
      skillFilter: cleanedExplicit.length > 0 ? cleanedExplicit : [lower],
      displaySource: `${endorsedRepo.owner}/${endorsedRepo.repo}`,
      archiveUrl: buildArchiveUrl(endorsedRepo.owner, endorsedRepo.repo),
    }
  }

  const shorthandParts = trimmed.split("/")
  if (shorthandParts.length === 2) {
    const owner = shorthandParts[0]
    const repo = shorthandParts[1].replace(/\.git$/i, "")
    validateGitHubSegment(owner, "owner")
    validateGitHubSegment(repo, "repository")
    return {
      owner,
      repo,
      skillFilter: cleanedExplicit,
      displaySource: `${owner}/${repo}`,
      archiveUrl: buildArchiveUrl(owner, repo),
    }
  }

  throw new Error(
    `Unrecognized skill source '${trimmed}'. Pass 'obsidian', 'https://obsidian.md/help/connectors', an endorsed skill name, 'owner/repo', or a GitHub URL.`
  )
}

export function isUnsupportedSkillsInstallError(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes("usage: /skills") ||
    lower.includes("unknown subcommand") ||
    lower.includes("not supported")
  )
}

function readTarString(buf: Buffer, offset: number, length: number): string {
  let end = offset
  const max = Math.min(buf.length, offset + length)
  while (end < max && buf[end] !== 0) end++
  return buf.subarray(offset, end).toString("utf8")
}

function parseTarOctal(buf: Buffer, offset: number, length: number): number {
  const raw = readTarString(buf, offset, length).trim()
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 8)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function parsePaxPath(payload: Buffer): string | undefined {
  const text = payload.toString("utf8")
  let idx = 0
  while (idx < text.length) {
    const space = text.indexOf(" ", idx)
    if (space <= idx) break
    const len = Number.parseInt(text.slice(idx, space), 10)
    if (!Number.isFinite(len) || len <= 0) break
    const record = text.slice(space + 1, idx + len).replace(/\n$/, "")
    if (record.startsWith("path=")) {
      return record.slice("path=".length)
    }
    idx += len
  }
  return undefined
}

function sanitizeArchiveRelativePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/")
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized)
  ) {
    throw new Error(
      `Unsafe path '${rawPath}' in skill archive (absolute paths are not allowed).`
    )
  }
  const parts: string[] = []
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") {
      throw new Error(
        `Unsafe path '${rawPath}' in skill archive (path traversal is not allowed).`
      )
    }
    parts.push(part)
  }
  return parts.join("/")
}

function extractTarGzBufferSafely(archiveBuffer: Buffer, destRoot: string): void {
  const tarBuffer = zlib.gunzipSync(archiveBuffer, {
    maxOutputLength: MAX_EXTRACTED_BYTES + 1024 * 1024,
  })

  let offset = 0
  let pendingPaxPath: string | undefined
  let pendingGnuLongName: string | undefined
  let extractedBytes = 0
  let extractedFiles = 0

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512)
    let allZero = true
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const size = parseTarOctal(header, 124, 12)
    const typeFlag = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > tarBuffer.length) {
      throw new Error("Truncated tar archive entry.")
    }
    const payload = tarBuffer.subarray(dataStart, dataEnd)
    const blocks = Math.ceil(size / 512)
    offset = dataStart + blocks * 512

    if (typeFlag === "x") {
      pendingPaxPath = parsePaxPath(payload)
      continue
    }
    if (typeFlag === "g") {
      continue
    }
    if (typeFlag === "L") {
      pendingGnuLongName = payload.toString("utf8").replace(/\0+$/, "")
      continue
    }

    const prefix = readTarString(header, 345, 155)
    const name = readTarString(header, 0, 100)
    const rawPath =
      pendingPaxPath ??
      pendingGnuLongName ??
      (prefix ? `${prefix}/${name}` : name)
    pendingPaxPath = undefined
    pendingGnuLongName = undefined

    // Only extract regular files ('0' / '\0') and directories ('5'); skip links/special files.
    if (typeFlag !== "0" && typeFlag !== "\0" && typeFlag !== "5") {
      continue
    }

    const safeRel = sanitizeArchiveRelativePath(rawPath)
    if (!safeRel) continue
    // On Windows, skip unrelated repo entries whose names use POSIX-only
    // characters (`< > : " | ? *`), trailing dots/spaces, or reserved device names.
    if (process.platform === "win32" && hasWindowsIncompatibleSegment(safeRel)) {
      continue
    }

    const targetPath = path.join(destRoot, safeRel)
    const resolvedDest = path.resolve(destRoot)
    const resolvedTarget = path.resolve(targetPath)
    if (!isInsideDir(resolvedDest, resolvedTarget)) {
      throw new Error(
        `Unsafe path '${rawPath}' escapes extraction directory.`
      )
    }

    if (typeFlag === "5") {
      fs.mkdirSync(resolvedTarget, { recursive: true })
      continue
    }

    extractedFiles += 1
    if (extractedFiles > MAX_EXTRACTED_FILES) {
      throw new Error(
        `Skill archive contains more than ${MAX_EXTRACTED_FILES} files.`
      )
    }
    extractedBytes += size
    if (extractedBytes > MAX_EXTRACTED_BYTES) {
      throw new Error(
        `Extracted skill archive exceeds the ${MAX_EXTRACTED_BYTES / (1024 * 1024)} MiB safety limit.`
      )
    }

    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true })
    fs.writeFileSync(resolvedTarget, payload)
  }
}

function parseSkillFrontmatter(content: string): {
  name?: string
  description?: string
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  let name: string | undefined
  let description: string | undefined
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(":")
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const rawVal = line.slice(colon + 1).trim()
    const unquoted = rawVal.replace(/^["']|["']$/g, "")
    if (key === "name" && unquoted) name = unquoted
    if (key === "description" && unquoted) description = unquoted
  }
  return { name, description }
}

function sanitizeSkillFolderName(raw: string): string | null {
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.startsWith(".") ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    return null
  }
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!slug || !/[a-z0-9]/.test(slug) || WINDOWS_RESERVED_DEVICE_RE.test(slug)) {
    return null
  }
  return slug
}

interface DiscoveredSkill {
  name: string
  description: string
  dirName: string
  installDirName: string
  sourceDir: string
}

function discoverSkillsInRoot(root: string): Map<string, DiscoveredSkill> {
  const found = new Map<string, DiscoveredSkill>()
  const walk = (dir: string, depth: number) => {
    if (depth <= 0) return
    const skillFile = path.join(dir, "SKILL.md")
    if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) {
      const content = fs.readFileSync(skillFile, "utf8")
      const fm = parseSkillFrontmatter(content)
      const dirName = path.basename(dir)
      const name = fm.name?.trim() || dirName
      const description = fm.description?.trim() || `Skill ${name}`
      const installDirName =
        sanitizeSkillFolderName(name) ?? sanitizeSkillFolderName(dirName)
      if (installDirName && !found.has(name)) {
        found.set(name, {
          name,
          description,
          dirName,
          installDirName,
          sourceDir: dir,
        })
        return
      }
    }

    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (
        entry.name === ".git" ||
        entry.name === "node_modules" ||
        entry.name === "target"
      ) {
        continue
      }
      walk(path.join(dir, entry.name), depth - 1)
    }
  }
  walk(root, DISCOVERY_MAX_DEPTH)
  return found
}

function copyDirRegularFiles(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue
    const srcPath = path.join(src, entry.name)
    const dstPath = path.join(dst, entry.name)
    if (entry.isDirectory()) {
      copyDirRegularFiles(srcPath, dstPath)
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath)
    }
  }
}

export function installSkillsFromTarGzBuffer(
  archiveBuffer: Buffer,
  targetDir: string,
  scope: SkillInstallScope,
  skillFilter: readonly string[],
  sourceLabel: string
): SkillInstallOutcome {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-skill-extract-"))
  try {
    extractTarGzBufferSafely(archiveBuffer, tempRoot)
    const discovered = discoverSkillsInRoot(tempRoot)
    if (discovered.size === 0) {
      throw new Error(`No valid SKILL.md definitions found in '${sourceLabel}'.`)
    }

    const allSkills = Array.from(discovered.values())
    let selected: DiscoveredSkill[]
    if (skillFilter.length === 0) {
      selected = allSkills
    } else {
      selected = []
      const missing: string[] = []
      for (const req of skillFilter) {
        const needle = normalizeSkillArg(req).toLowerCase()
        const match = allSkills.find(
          (item) =>
            item.name.toLowerCase() === needle ||
            item.dirName.toLowerCase() === needle
        )
        if (match) {
          if (!selected.some((existing) => existing.name === match.name)) {
            selected.push(match)
          }
        } else {
          missing.push(req)
        }
      }
      if (missing.length > 0) {
        throw new Error(
          `Requested skill(s) not found in '${sourceLabel}': ${missing.join(", ")}. Available skills: ${allSkills.map((s) => s.name).join(", ")}`
        )
      }
    }

    fs.mkdirSync(targetDir, { recursive: true })
    const installed: InstalledSkillRecord[] = []
    for (const skill of selected) {
      const destDir = path.join(targetDir, skill.installDirName)
      const updated = fs.existsSync(destDir)
      const stagingRoot = fs.mkdtempSync(
        path.join(targetDir, ".rayu-skill-install-")
      )
      try {
        const stagedDir = path.join(stagingRoot, "skill")
        copyDirRegularFiles(skill.sourceDir, stagedDir)
        if (updated) {
          rmSyncWithWindowsRetry(destDir, { recursive: true, force: true })
        }
        renameWithWindowsRetrySync(stagedDir, destDir)
      } finally {
        rmSyncWithWindowsRetry(stagingRoot, { recursive: true, force: true })
      }
      installed.push({
        name: skill.name,
        description: skill.description,
        path: path.join(destDir, "SKILL.md"),
        scope,
        updated,
      })
    }

    installed.sort((a, b) => a.name.localeCompare(b.name))
    return {
      source: sourceLabel,
      targetDir,
      scope,
      installed,
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
}

export async function installSkillsFromSource(options: {
  source: string
  skills?: readonly string[]
  scope?: SkillInstallScope
  workspaceDir?: string
  rayuHome?: string
  fetchImpl?: typeof fetch
}): Promise<SkillInstallOutcome> {
  const scope: SkillInstallScope = options.scope === "project" ? "project" : "global"
  const resolved = resolveSkillSource(options.source, options.skills ?? [])

  const targetDir =
    scope === "project"
      ? path.join(
          options.workspaceDir?.trim() || process.cwd(),
          ".rayu",
          "skills"
        )
      : path.join(
          options.rayuHome?.trim() ||
            process.env.RAYU_HOME?.trim() ||
            path.join(os.homedir(), ".rayu"),
          "skills"
        )

  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  let response: Response
  try {
    response = await fetchFn(resolved.archiveUrl, {
      headers: { "User-Agent": "rayucode-skill-installer" },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    throw new Error(
      `Failed to download skill archive from ${resolved.archiveUrl} (HTTP ${response.status}).`
    )
  }

  const contentLengthHeader = response.headers.get("content-length")
  if (contentLengthHeader) {
    const len = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(len) && len > MAX_ARCHIVE_BYTES) {
      throw new Error(
        `Skill archive exceeds the ${MAX_ARCHIVE_BYTES / (1024 * 1024)} MiB safety limit.`
      )
    }
  }

  const arrayBuffer = await response.arrayBuffer()
  if (arrayBuffer.byteLength > MAX_ARCHIVE_BYTES) {
    throw new Error(
      `Skill archive exceeds the ${MAX_ARCHIVE_BYTES / (1024 * 1024)} MiB safety limit.`
    )
  }

  return installSkillsFromTarGzBuffer(
    Buffer.from(arrayBuffer),
    targetDir,
    scope,
    resolved.skillFilter,
    resolved.displaySource
  )
}
