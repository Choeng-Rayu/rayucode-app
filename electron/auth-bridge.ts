import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import {
  parseRayuRequestCharge,
  RayuCreditsAccumulator,
} from "@rayu-dev/rayucode-sdk"

import type { BrowserCdpController } from "./browser-cdp.js"
import {
  DESKTOP_CLOUD_TOOL_SCHEMAS,
  executeDesktopTool,
  type DesktopArtifactEvent,
} from "./desktop-tools.js"
import {
  extractModelFallbackFromHeaders,
  extractModelFallbackFromRayuPayload,
  type GatewayModelFallback,
} from "./shared/model-fallback.js"
import { normalizeModelDiscountPercent } from "./shared/model-presentation.js"
import { isInsideDir } from "./shared/path-and-git-guards.js"
import {
  RAYU_ENV_FILE,
  RAYU_KEY_PREFIX,
  RAYU_LOGIN_TIMEOUT_MS,
  RAYU_REFRESH_SKEW_MS,
  buildCliLoginUrl,
  clearApiKeyFromEnvFiles,
  exchangeRayuAuthCode,
  getRayuApiBase,
  getRayuGatewayBase,
  getRayuWebBase,
  isSafeRayuBaseUrl,
  loopbackTokenEndpoint,
  migratePreIsolationSession,
  normalizeRayuApiKeyInput,
  ownsProductSignIn,
  purgeRayuAccountCaches,
  readConfiguredApiKey as readConfiguredApiKeyFromPaths,
  readRayuSessionFile,
  refreshRayuSessionToken,
  renderLoopbackAuthHtml,
  resolveLegacyXdgConfigDir,
  resolveRayuAppConfigDir,
  resolveRayuAuthDir,
  shouldClearSharedApiKeyOnSignOut,
  resolveRayuSessionFilePath,
  saveApiKeyToEnvFile as saveApiKeyInConfigDir,
  writeRayuSessionFile,
} from "./shared/rayu-product-auth.js"

export {
  buildCliLoginUrl,
  getRayuApiBase,
  getRayuGatewayBase,
  getRayuWebBase,
  isSafeRayuBaseUrl,
}

const ENV_FILE = RAYU_ENV_FILE
const KEY_PREFIX = RAYU_KEY_PREFIX
const REFRESH_SKEW_MS = RAYU_REFRESH_SKEW_MS
const LOGIN_TIMEOUT_MS = RAYU_LOGIN_TIMEOUT_MS

export interface RayuSessionUser {
  id: number
  email: string | null
  displayName: string | null
  avatarUrl: string | null
  role: string
}

interface StoredRayuSession {
  accessToken: string
  refreshToken: string
  expiresAt: number
  user: RayuSessionUser
}

export interface RayuCloudCredits {
  plan: string
  planName: string
  creditsPerPeriod: number | null
  usedCredits: number
  remainingCredits: number | null
  resetSeconds: number
  periodEnd: string | null
  topupBalance: number
  topUpEnabled: boolean
  creditsPerWeek: number | null
  weekUsedCredits: number
  weekResetSeconds: number
  creditsPer5h: number | null
  windowUsedCredits: number
  windowResetSeconds: number
  sessionWindowMinutes: number
  limitMode: "gated" | "full_credits" | "unlimited" | null
  fetchedAt: number
}

export interface RayuCloudModelEntry {
  code: string
  label?: string
  description?: string
  contextWindow?: number
  supportsReasoning?: boolean
  supportedEfforts?: string[]
  defaultEffort?: string
  discountPercent?: number
  accessMode?: string
  accessStatus?: string
  requestUrl?: string
  requiresPolicy?: boolean
  policyVersion?: number
  policyTitle?: string
}

export interface RayuModelAccessDetail {
  model: {
    id: number
    code: string
    label: string
    description?: string | null
    accessMode?: string
    requestable?: boolean
  }
  userEmail?: string | null
  accessStatus: string
  effectiveAccess: boolean
  hasActiveGrant: boolean
  grantExpiresAt?: string | null
  deniedReason?: string | null
  policy?: {
    id: number
    slug: string
    title: string
    riskLevel: string
    version: number
    summary: string
    content: string
    requiresAdminApproval: boolean
    requiresIdentityVerification: boolean
    requiresPolicyAcceptance: boolean
  } | null
  acceptance?: {
    acceptedVersion: number
    acceptedAt: string
    source: string
  } | null
  latestRequest?: {
    id: number
    status: string
    submittedEmail?: string | null
    identityDocumentUrl?: string | null
    purpose?: string | null
    policyVersion: number
    rejectionReason?: string | null
    grantedExpiresAt?: string | null
    createdAt?: string | null
    reviewedAt?: string | null
  } | null
}

/**
 * Token-free snapshot safe to pass across IPC into the renderer.
 * Access tokens and API keys NEVER leave the Electron main process.
 */
export interface RayuAuthState {
  signedIn: boolean
  method: "oauth" | "apiKey" | "none"
  signingIn: boolean
  pendingAuthUrl: string | null
  user: RayuSessionUser | null
  credits: RayuCloudCredits | null
  allowedModels: RayuCloudModelEntry[]
  modelsFresh?: boolean
  apiBase: string
  webBase: string
  gatewayBase: string
  error: string | null
}

export interface CloudChatMessage {
  role: "user" | "assistant"
  content: string
  images?: Array<[string, string]>
}

export interface CloudStreamEvent {
  ev: string
  session_id: string
  text?: string
  call_id?: string
  name?: string
  tool_input?: Record<string, unknown>
  tool_output?: string
  error?: string
  input?: number
  output?: number
  cache_read_input?: number
  cache_creation_input?: number
  credits?: number
  turn_credits?: number
  billable_tokens?: number
  tokens_per_credit?: number
  requested_model?: string
  served_model?: string
  served_model_label?: string
  message?: string
  reason?: string
  detail_code?: string
  scope?: string
  transient?: boolean
  credit_limit?: number
  retry_after_secs?: number
  request_id?: string
  rayu_custom?: boolean
  model_code?: string
}

const TOOL_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "dist-electron",
  ".next",
  "release",
  ".turbo",
  "__pycache__",
  ".venv",
  "venv",
])

function resolveRealpathWithFallback(targetPath: string): string {
  const abs = path.resolve(targetPath)
  const missing: string[] = []
  let probe = abs
  while (true) {
    try {
      const real = fs.realpathSync(probe)
      return missing.length > 0 ? path.join(real, ...missing) : real
    } catch {
      const parent = path.dirname(probe)
      if (parent === probe) return abs
      missing.unshift(path.basename(probe))
      probe = parent
    }
  }
}

function resolveSafeWorkspacePath(rootDir: string, rawPath = "."): string {
  const root = path.resolve(rootDir)
  const candidate = path.resolve(root, rawPath || ".")
  if (!isInsideDir(root, candidate)) {
    throw new Error(`Path "${rawPath}" escapes workspace directory.`)
  }
  const realRoot = resolveRealpathWithFallback(root)
  const realCandidate = resolveRealpathWithFallback(candidate)
  if (!isInsideDir(realRoot, realCandidate)) {
    throw new Error(`Path "${rawPath}" escapes workspace directory via symlink.`)
  }
  return fs.existsSync(candidate) ? realCandidate : candidate
}

function executeListFilesTool(
  workspaceDir: string,
  args: Record<string, unknown>
): string {
  const relDir = typeof args.directory === "string" ? args.directory.trim() : "."
  const maxFiles = Math.min(
    200,
    Math.max(10, typeof args.max_files === "number" ? args.max_files : 120)
  )
  const startDir = resolveSafeWorkspacePath(workspaceDir, relDir)
  const resolvedRoot = path.resolve(workspaceDir)
  const results: string[] = []

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || results.length >= maxFiles) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (results.length >= maxFiles) break
      if (entry.name.startsWith(".") && entry.name !== ".env.example") continue
      const full = path.join(dir, entry.name)
      const rel = path.relative(resolvedRoot, full)
      if (entry.isDirectory()) {
        if (TOOL_IGNORED_DIRS.has(entry.name)) continue
        results.push(`${rel}/`)
        walk(full, depth + 1)
      } else if (entry.isFile()) {
        results.push(rel)
      }
    }
  }

  walk(startDir, 0)
  return results.length > 0 ? results.join("\n") : "(empty directory)"
}

function executeReadFileTool(
  workspaceDir: string,
  args: Record<string, unknown>
): string {
  const relPath = typeof args.path === "string" ? args.path.trim() : ""
  if (!relPath) throw new Error("Missing required 'path' argument.")
  const target = resolveSafeWorkspacePath(workspaceDir, relPath)
  const stat = fs.statSync(target)
  if (!stat.isFile()) throw new Error(`"${relPath}" is not a file.`)
  const raw = fs.readFileSync(target, "utf8")
  const lines = raw.split(/\r?\n/)
  const start = Math.max(
    1,
    typeof args.start_line === "number" ? Math.floor(args.start_line) : 1
  )
  const end = Math.min(
    lines.length,
    typeof args.end_line === "number"
      ? Math.floor(args.end_line)
      : start + 249
  )
  const slice = lines
    .slice(start - 1, end)
    .map((line, idx) => `${start + idx}: ${line}`)
    .join("\n")
  return slice.slice(0, 16_000)
}

function executeSearchFilesTool(
  workspaceDir: string,
  args: Record<string, unknown>
): string {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  if (!query) throw new Error("Missing required 'query' argument.")
  const relDir = typeof args.directory === "string" ? args.directory.trim() : "."
  const startDir = resolveSafeWorkspacePath(workspaceDir, relDir)
  const resolvedRoot = path.resolve(workspaceDir)
  const needle = query.toLowerCase()
  const matches: string[] = []

  const walk = (dir: string, depth: number) => {
    if (depth > 4 || matches.length >= 35) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (matches.length >= 35) break
      if (entry.name.startsWith(".")) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (TOOL_IGNORED_DIRS.has(entry.name)) continue
        walk(full, depth + 1)
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full)
          if (stat.size > 512_000) continue
          const content = fs.readFileSync(full, "utf8")
          if (!content.toLowerCase().includes(needle)) continue
          const rel = path.relative(resolvedRoot, full)
          const lines = content.split(/\r?\n/)
          for (let i = 0; i < lines.length && matches.length < 35; i += 1) {
            if (lines[i].toLowerCase().includes(needle)) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 160)}`)
            }
          }
        } catch {
          // skip unreadable or binary files
        }
      }
    }
  }

  walk(startDir, 0)
  return matches.length > 0 ? matches.join("\n") : `No matches found for "${query}".`
}

/**
 * Tools permitted when Desktop falls back to direct Rayu Cloud streaming
 * without the local Rust daemon's permission engine.
 *
 * Arbitrary shell execution (`run_command`) is strictly forbidden here so
 * prompt injection can never bypass session permission modes. Workspace-scoped
 * inspection and contained Office artifact creation remain available.
 */
const ALLOWED_CLOUD_FALLBACK_TOOLS: ReadonlySet<string> = new Set([
  "list_files",
  "read_file",
  "search_files",
  "read_excel",
  "write_excel",
  "read_word",
  "write_word",
  "read_powerpoint",
  "create_powerpoint",
  "browser_snapshot",
  "list_templates",
  "save_template",
])

export function isCloudFallbackToolAllowed(name: string): boolean {
  return ALLOWED_CLOUD_FALLBACK_TOOLS.has(name.trim())
}

async function runWorkspaceAgentTool(
  workspaceDir: string,
  name: string,
  args: Record<string, unknown>,
  options?: {
    browserCdp?: BrowserCdpController
    onArtifact?: (artifact: DesktopArtifactEvent) => void
    sessionId?: string
  }
): Promise<{ output: string; error?: string }> {
  try {
    if (!isCloudFallbackToolAllowed(name)) {
      return {
        output: "",
        error: `Tool "${name}" is disabled in offline cloud fallback mode. Connect the local Rayu daemon so commands and edits run under the session permission policy.`,
      }
    }
    switch (name) {
      case "list_files":
        return { output: executeListFilesTool(workspaceDir, args) }
      case "read_file":
        return { output: executeReadFileTool(workspaceDir, args) }
      case "search_files":
        return { output: executeSearchFilesTool(workspaceDir, args) }
      default: {
        const desktopResult = await executeDesktopTool(
          {
            getWorkspaceDir: () => workspaceDir,
            getBrowserCdp: () => options?.browserCdp,
            onArtifact: options?.onArtifact,
          },
          name,
          args,
          options?.sessionId
        )
        if (desktopResult !== null) {
          return desktopResult
        }
        return { output: "", error: `Unknown tool: ${name}` }
      }
    }
  } catch (err) {
    return {
      output: "",
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

const BASE_CLOUD_WORKSPACE_TOOLS = [
  {
    name: "list_files",
    description:
      "List files and folders inside the active local workspace directory.",
    input_schema: {
      type: "object",
      properties: {
        directory: {
          type: "string",
          description: "Relative subdirectory to inspect (defaults to workspace root '.').",
        },
        max_files: {
          type: "number",
          description: "Maximum entries to return (default 120).",
        },
      },
    },
  },
  {
    name: "read_file",
    description:
      "Read a text file from the active local workspace with line numbers.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative file path inside the workspace (e.g. 'README.md' or 'desktop/package.json').",
        },
        start_line: { type: "number" },
        end_line: { type: "number" },
      },
      required: ["path"],
    },
  },
  {
    name: "search_files",
    description:
      "Search for a text string or symbol across files in the active workspace.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term or symbol name." },
        directory: { type: "string", description: "Optional relative subdirectory." },
      },
      required: ["query"],
    },
  },
]

function getCloudWorkspaceTools() {
  return [
    ...BASE_CLOUD_WORKSPACE_TOOLS,
    ...DESKTOP_CLOUD_TOOL_SCHEMAS.filter((tool) =>
      isCloudFallbackToolAllowed(tool.name)
    ),
  ]
}

export function getRayuConfigDir(): string {
  return resolveRayuAuthDir()
}

export function getRayuAppConfigDir(): string {
  return resolveRayuAppConfigDir()
}

/**
 * Whether Desktop keeps its own Rayu account sign-in (`auth/desktop.json`).
 * True once the connected engine advertises `product_isolation` and
 * `product:desktop`. Older engines read only the CLI's `rayu-auth.json`.
 */
let productIsolation = false

export function isRayuProductIsolation(): boolean {
  return productIsolation
}

/**
 * Whether an engine with these capabilities keeps Desktop's own sign-in:
 * it supports product isolation and runs as the `desktop` product.
 */
export function ownsDesktopSignIn(
  capabilities: readonly string[] | undefined
): boolean {
  return ownsProductSignIn(capabilities, "desktop")
}

function getDesktopApiKeyEnvPaths(): string[] {
  return [
    path.join(getRayuAppConfigDir(), ENV_FILE),
    path.join(resolveLegacyXdgConfigDir(), ENV_FILE),
  ]
}

function openExternalUrlFallback(url: string): void {
  if (!isSafeRayuBaseUrl(url)) return
  try {
    if (process.platform === "darwin") {
      execFile("open", [url], () => {})
    } else if (process.platform === "win32") {
      // Never use `cmd /c start "" <url>`: cmd.exe interprets `&` in
      // `?port=...&state=...&client=desktop` as a command separator and
      // truncates the login URL. rundll32 invokes ShellExecute without cmd.
      execFile(
        "rundll32",
        ["url.dll,FileProtocolHandler", url],
        { windowsHide: true },
        () => {}
      )
    } else {
      execFile("xdg-open", [url], () => {})
    }
  } catch {
    // ignore if launcher unavailable
  }
}

export function parseCallbackUrl(input: string): { code: string; state: string } {
  const trimmed = input.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    parsed = new URL(`http://127.0.0.1${trimmed.startsWith("/") ? "" : "/"}${trimmed}`)
  }
  const code = parsed.searchParams.get("code")?.trim() ?? ""
  const state = parsed.searchParams.get("state")?.trim() ?? ""
  if (!code) {
    throw new Error("Callback URL does not contain an authorization code.")
  }
  if (!state) {
    throw new Error("Callback URL does not contain a state parameter.")
  }
  return { code, state }
}

function sessionFilePath(): string {
  return resolveRayuSessionFilePath(
    getRayuConfigDir(),
    "desktop",
    productIsolation
  )
}

const DEFAULT_SESSION_USER: RayuSessionUser = {
  id: 0,
  email: null,
  displayName: null,
  avatarUrl: null,
  role: "user",
}

function sessionUsersEqual(
  a: RayuSessionUser | undefined,
  b: RayuSessionUser | undefined
): boolean {
  if (!a || !b) return false
  return (
    a.id === b.id &&
    (a.email ?? null) === (b.email ?? null) &&
    (a.displayName ?? null) === (b.displayName ?? null) &&
    (a.avatarUrl ?? null) === (b.avatarUrl ?? null) &&
    (a.role ?? "user") === (b.role ?? "user")
  )
}

function readStoredSession(): StoredRayuSession | null {
  return readRayuSessionFile<RayuSessionUser>(
    sessionFilePath(),
    DEFAULT_SESSION_USER
  )
}

function readConfiguredApiKey(): string | null {
  return readConfiguredApiKeyFromPaths(getDesktopApiKeyEnvPaths())
}

function saveApiKeyToEnvFile(key: string): void {
  saveApiKeyInConfigDir(getRayuAppConfigDir(), key)
}

function clearApiKeyFromEnvFile(): void {
  clearApiKeyFromEnvFiles(getDesktopApiKeyEnvPaths())
}

export function parseAnthropicSseChunk(
  rawEventBlock: string
): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = []
  for (const line of rawEventBlock.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) continue
    const payload = trimmed.slice(5).trim()
    if (!payload || payload === "[DONE]") continue
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>
      results.push(parsed)
    } catch {
      // ignore malformed SSE lines
    }
  }
  return results
}

export class RayuAuthManager extends EventEmitter {
  private activeLoginServer: http.Server | null = null
  private activeLoginTimer: ReturnType<typeof setTimeout> | null = null
  private activeLoginState: string | null = null
  private activeLoginEndpoint: "/desktop/token" | "/cli/token" | null = null
  private activeLoginResolve: ((state: RayuAuthState) => void) | null = null
  private signingIn = false
  private pendingAuthUrl: string | null = null
  private refreshInFlight: Promise<string | null> | null = null
  private refreshDetailsInFlight: Promise<RayuAuthState> | null = null
  private authGeneration = 0
  private signInGeneration = 0
  private preIsolationSignIn: {
    session: StoredRayuSession
    cliHadPriorSession: boolean
  } | null = null
  private cachedCredits: RayuCloudCredits | null = null
  private cachedModels: RayuCloudModelEntry[] = []
  private cachedModelsFresh = false
  private lastError: string | null = null
  private activeStreams = new Map<string, AbortController>()

  /**
   * Switch between Desktop's own sign-in (`auth/desktop.json`) and the shared
   * CLI file. Call with the connected engine's `product_isolation` support.
   * Returns true if the isolation mode changed.
   */
  setProductIsolation(enabled: boolean): boolean {
    if (productIsolation === enabled) return false
    productIsolation = enabled
    this.authGeneration += 1
    this.refreshInFlight = null
    this.refreshDetailsInFlight = null
    this.cachedCredits = null
    this.cachedModels = []
    this.cachedModelsFresh = false
    this.lastError = null
    if (enabled && this.preIsolationSignIn) {
      const pending = this.preIsolationSignIn
      this.preIsolationSignIn = null
      migratePreIsolationSession({
        authDir: getRayuConfigDir(),
        product: "desktop",
        session: pending.session,
        cliHadPriorSession: pending.cliHadPriorSession,
        fallbackUser: DEFAULT_SESSION_USER,
      })
    } else if (!enabled) {
      this.preIsolationSignIn = null
    }
    // Keep any active browser sign-in server alive across daemon startup
    // isolation transitions so a user already in the browser never hits
    // ERR_CONNECTION_REFUSED or "superseded before completion".
    this.emitState()
    return true
  }

  getState(): RayuAuthState {
    const session = readStoredSession()
    const hasOAuth = Boolean(
      session?.accessToken &&
        (Date.now() < session.expiresAt - REFRESH_SKEW_MS ||
          Boolean(session.refreshToken))
    )
    const hasKey = Boolean(readConfiguredApiKey())
    const method: RayuAuthState["method"] = hasOAuth
      ? "oauth"
      : hasKey
        ? "apiKey"
        : "none"

    return {
      signedIn: method !== "none",
      method,
      signingIn: this.signingIn,
      pendingAuthUrl: this.pendingAuthUrl,
      user: hasOAuth ? (session?.user ?? null) : null,
      credits: this.cachedCredits,
      allowedModels: [...this.cachedModels],
      modelsFresh: this.cachedModelsFresh,
      apiBase: getRayuApiBase(),
      webBase: getRayuWebBase(),
      gatewayBase: getRayuGatewayBase(),
      error: this.lastError,
    }
  }

  private emitState(): RayuAuthState {
    const snapshot = this.getState()
    this.emit("auth-changed", snapshot)
    return snapshot
  }

  async getValidAccessToken(): Promise<string | null> {
    const session = readStoredSession()
    if (!session?.accessToken) return null
    if (Date.now() < session.expiresAt - REFRESH_SKEW_MS) {
      return session.accessToken
    }
    const refreshed = await this.refreshAccessToken(session.accessToken)
    if (refreshed) return refreshed
    // If proactive refresh failed transiently (429/5xx/network), the session
    // file is preserved. Reuse the still-unexpired access token instead of
    // reporting missing credentials.
    const latest = readStoredSession()
    if (latest?.accessToken && Date.now() < latest.expiresAt) {
      return latest.accessToken
    }
    return null
  }

  async refreshAccessToken(staleToken?: string): Promise<string | null> {
    if (this.refreshInFlight) return this.refreshInFlight

    const gen = this.authGeneration
    const isolated = productIsolation
    const targetPath = sessionFilePath()
    const run = refreshRayuSessionToken<RayuSessionUser>({
      apiBase: getRayuApiBase(),
      clientProduct: "desktop",
      sessionFilePath: targetPath,
      isolated,
      fallbackUser: DEFAULT_SESSION_USER,
      staleToken,
      isStillCurrent: () => this.authGeneration === gen,
    }).finally(() => {
      if (this.refreshInFlight === run) {
        this.refreshInFlight = null
      }
    })

    this.refreshInFlight = run
    return run
  }

  async getGatewayCredential(): Promise<string | null> {
    const jwt = await this.getValidAccessToken()
    if (jwt) return jwt
    return readConfiguredApiKey()
  }

  async refreshAccountDetails(): Promise<RayuAuthState> {
    if (this.refreshDetailsInFlight) {
      return this.refreshDetailsInFlight
    }
    const gen = this.authGeneration
    const run = this.runRefreshAccountDetails(gen).finally(() => {
      if (this.refreshDetailsInFlight === run) {
        this.refreshDetailsInFlight = null
      }
    })
    this.refreshDetailsInFlight = run
    return run
  }

  private async runRefreshAccountDetails(gen: number): Promise<RayuAuthState> {
    const isolated = productIsolation
    const targetPath = sessionFilePath()
    this.lastError = null
    const credential = await this.getGatewayCredential()
    if (this.authGeneration !== gen) return this.getState()
    if (!credential) {
      this.cachedCredits = null
      this.cachedModels = []
      this.cachedModelsFresh = false
      return this.emitState()
    }

    const jwt = await this.getValidAccessToken()
    if (this.authGeneration !== gen) return this.getState()

    const [meRes, creditsRes, modelsRes] = await Promise.allSettled([
      jwt
        ? fetch(`${getRayuApiBase()}/me`, {
            headers: { Authorization: `Bearer ${jwt}` },
            redirect: "manual",
          })
        : Promise.resolve(null),
      fetch(`${getRayuGatewayBase()}/v1/credits`, {
        headers: { Authorization: `Bearer ${credential}` },
        redirect: "manual",
      }),
      jwt
        ? fetch(`${getRayuApiBase()}/me/entitlements`, {
            headers: { Authorization: `Bearer ${jwt}` },
            redirect: "manual",
          })
        : fetch(`${getRayuGatewayBase()}/v1/models`, {
            headers: { Authorization: `Bearer ${credential}` },
            redirect: "manual",
          }),
    ])
    if (this.authGeneration !== gen) return this.getState()

    if (meRes.status === "fulfilled" && meRes.value?.ok) {
      try {
        const me = (await meRes.value.json()) as { user?: RayuSessionUser }
        if (this.authGeneration !== gen) return this.getState()
        const existing = readRayuSessionFile<RayuSessionUser>(
          targetPath,
          DEFAULT_SESSION_USER
        )
        if (me.user && existing && !sessionUsersEqual(existing.user, me.user)) {
          writeRayuSessionFile(targetPath, { ...existing, user: me.user }, isolated)
        }
      } catch {
        // keep stored user
      }
    }

    if (creditsRes.status === "fulfilled" && creditsRes.value.ok) {
      try {
        const raw = (await creditsRes.value.json()) as Partial<RayuCloudCredits>
        if (this.authGeneration !== gen) return this.getState()
        this.cachedCredits = {
          plan: raw.plan ?? "plus",
          planName: raw.planName ?? raw.plan ?? "RayuCode",
          creditsPerPeriod: raw.creditsPerPeriod ?? null,
          usedCredits: raw.usedCredits ?? 0,
          remainingCredits: raw.remainingCredits ?? null,
          resetSeconds: raw.resetSeconds ?? 0,
          periodEnd: raw.periodEnd ?? null,
          topupBalance: raw.topupBalance ?? 0,
          topUpEnabled: Boolean(raw.topUpEnabled),
          creditsPerWeek: raw.creditsPerWeek ?? null,
          weekUsedCredits: raw.weekUsedCredits ?? 0,
          weekResetSeconds: raw.weekResetSeconds ?? 0,
          creditsPer5h: raw.creditsPer5h ?? null,
          windowUsedCredits: raw.windowUsedCredits ?? 0,
          windowResetSeconds: raw.windowResetSeconds ?? 0,
          sessionWindowMinutes: raw.sessionWindowMinutes ?? 300,
          limitMode: raw.limitMode ?? null,
          fetchedAt: Date.now(),
        }
      } catch {
        // ignore parse error
      }
    }

    let modelsFetchedFresh = false
    if (modelsRes.status === "fulfilled" && modelsRes.value.ok) {
      try {
        const body = (await modelsRes.value.json()) as {
          allowedModels?: Array<Record<string, unknown>>
          hostedModels?: Array<Record<string, unknown>>
          data?: Array<Record<string, unknown>>
        }
        if (this.authGeneration !== gen) return this.getState()
        const hasHostedModels = Array.isArray(body.hostedModels)
        const rawList = Array.isArray(body.hostedModels)
          ? body.hostedModels
          : Array.isArray(body.allowedModels)
            ? body.allowedModels
            : Array.isArray(body.data)
              ? body.data
              : null
        const isPositiveList = !hasHostedModels && rawList !== null
        if (rawList !== null) {
          const entries: RayuCloudModelEntry[] = rawList
          .map((item): RayuCloudModelEntry | null => {
            const rawCode =
              typeof item.code === "string"
                ? item.code
                : typeof item.id === "string"
                  ? item.id
                  : ""
            const code = rawCode.trim()
            if (!code) return null

            const label =
              typeof item.label === "string" && item.label.trim()
                ? item.label.trim()
                : typeof item.name === "string" && item.name.trim()
                  ? item.name.trim()
                  : code
            const description =
              typeof item.description === "string" ? item.description : undefined
            const rawCtx = item.contextWindow ?? item.context_window
            const contextWindow =
              typeof rawCtx === "number" && Number.isFinite(rawCtx) && rawCtx > 0
                ? rawCtx
                : undefined
            const rawSupportsReasoning =
              item.supportsReasoning ?? item.supports_reasoning
            const supportsReasoning =
              typeof rawSupportsReasoning === "boolean"
                ? rawSupportsReasoning
                : undefined
            const rawSupportedEfforts =
              item.supportedEfforts ?? item.supported_efforts
            const supportedEfforts = Array.isArray(rawSupportedEfforts)
              ? rawSupportedEfforts
                  .filter((v): v is string => typeof v === "string")
                  .map((v) => v.trim().toLowerCase())
                  .filter(
                    (v) => v.length > 0 && v !== "auto" && !v.startsWith("swarm")
                  )
              : undefined
            const rawDefaultEffort = item.defaultEffort ?? item.default_effort
            const defaultEffort =
              typeof rawDefaultEffort === "string" &&
              rawDefaultEffort.trim().length > 0 &&
              rawDefaultEffort.trim().toLowerCase() !== "auto"
                ? rawDefaultEffort.trim().toLowerCase()
                : undefined
            const rawAccessMode = item.accessMode ?? item.access_mode
            const accessMode =
              typeof rawAccessMode === "string" && rawAccessMode.trim()
                ? rawAccessMode.trim()
                : undefined
            const rawAccessStatus = item.accessStatus ?? item.access_status
            const accessStatus =
              typeof rawAccessStatus === "string" && rawAccessStatus.trim()
                ? rawAccessStatus.trim()
                : isPositiveList
                  ? "allowed"
                  : undefined
            const isLockedStatus =
              accessStatus === "request_required" ||
              accessStatus === "request_pending" ||
              accessStatus === "request_rejected" ||
              accessStatus === "policy_acceptance_required" ||
              accessStatus === "permission_required" ||
              accessStatus === "denied"
            const rawRequestUrl = item.requestUrl ?? item.request_url
            const requestUrl =
              typeof rawRequestUrl === "string" && rawRequestUrl.trim()
                ? rawRequestUrl.trim()
                : isLockedStatus
                  ? `${getRayuWebBase().replace(/\/+$/, "")}/dashboard/models/request/${encodeURIComponent(code)}`
                  : undefined
            const rawRequiresPolicy = item.requiresPolicy ?? item.requires_policy
            const requiresPolicy =
              typeof rawRequiresPolicy === "boolean"
                ? rawRequiresPolicy
                : undefined
            const rawPolicyVersion = item.policyVersion ?? item.policy_version
            const policyVersion =
              typeof rawPolicyVersion === "number" &&
              Number.isInteger(rawPolicyVersion) &&
              rawPolicyVersion > 0
                ? rawPolicyVersion
                : undefined
            const rawPolicyTitle = item.policyTitle ?? item.policy_title
            const policyTitle =
              typeof rawPolicyTitle === "string" && rawPolicyTitle.trim()
                ? rawPolicyTitle.trim()
                : undefined
            const discountPercent = normalizeModelDiscountPercent(
              item.discountPercent ?? item.discount_percent
            )

            return {
              code,
              label,
              ...(description ? { description } : {}),
              ...(contextWindow !== undefined ? { contextWindow } : {}),
              ...(supportsReasoning !== undefined ? { supportsReasoning } : {}),
              ...(supportedEfforts !== undefined ? { supportedEfforts } : {}),
              ...(defaultEffort ? { defaultEffort } : {}),
              ...(discountPercent !== undefined ? { discountPercent } : {}),
              ...(accessMode ? { accessMode } : {}),
              ...(accessStatus ? { accessStatus } : {}),
              ...(requestUrl ? { requestUrl } : {}),
              ...(requiresPolicy !== undefined ? { requiresPolicy } : {}),
              ...(policyVersion !== undefined ? { policyVersion } : {}),
              ...(policyTitle ? { policyTitle } : {}),
            }
          })
          .filter((entry): entry is RayuCloudModelEntry => entry !== null)
          this.cachedModels = entries
          modelsFetchedFresh = true
        }
      } catch {
        // ignore parse error
      }
    }
    this.cachedModelsFresh = modelsFetchedFresh

    if (this.authGeneration !== gen) return this.getState()
    return this.emitState()
  }

  cancelBrowserSignIn(): RayuAuthState {
    this.signInGeneration += 1
    if (this.activeLoginTimer) {
      clearTimeout(this.activeLoginTimer)
      this.activeLoginTimer = null
    }
    if (this.activeLoginServer) {
      try {
        this.activeLoginServer.close()
        this.activeLoginServer.closeIdleConnections?.()
      } catch {
        // ignore
      }
      this.activeLoginServer = null
    }
    this.activeLoginState = null
    this.activeLoginEndpoint = null
    this.signingIn = false
    this.pendingAuthUrl = null
    const snapshot = this.emitState()
    if (this.activeLoginResolve) {
      const resolvePending = this.activeLoginResolve
      this.activeLoginResolve = null
      resolvePending(snapshot)
    }
    return snapshot
  }

  getActiveLoopbackPorts(): number[] {
    const addr = this.activeLoginServer?.address()
    if (addr && typeof addr !== "string" && typeof addr.port === "number") {
      return [addr.port]
    }
    return []
  }

  async completeManualCallback(rawCallbackUrl: string): Promise<RayuAuthState> {
    this.lastError = null
    const { code, state } = parseCallbackUrl(rawCallbackUrl)
    if (this.activeLoginState && state !== this.activeLoginState) {
      throw new Error(
        "Callback state does not match this sign-in session. Copy a fresh sign-in link and try again."
      )
    }
    const endpoint =
      this.activeLoginEndpoint ?? loopbackTokenEndpoint("desktop", productIsolation)
    const signInGen = this.signInGeneration
    await this.exchangeCode(code, state, {
      endpoint,
      signInGeneration: signInGen,
    })
    const resolvePending = this.activeLoginResolve
    this.activeLoginResolve = null
    this.cancelBrowserSignIn()
    const snapshot = await this.refreshAccountDetails()
    resolvePending?.(snapshot)
    return snapshot
  }

  async signInWithBrowser(): Promise<RayuAuthState> {
    this.cancelBrowserSignIn()
    this.lastError = null
    const expectedState = randomBytes(16).toString("hex")
    this.activeLoginState = expectedState
    const signInGen = ++this.signInGeneration
    const isolatedAtStart = productIsolation
    const tokenEndpoint = loopbackTokenEndpoint("desktop", isolatedAtStart)
    this.activeLoginEndpoint = tokenEndpoint
    let callbackHandled = false

    return new Promise<RayuAuthState>((resolve, reject) => {
      this.activeLoginResolve = resolve
      const server = http.createServer((req, res) => {
        const reqPath = req.url ?? "/"
        let parsed: URL
        try {
          parsed = new URL(`http://127.0.0.1${reqPath}`)
        } catch {
          res.writeHead(400)
          res.end("Bad request")
          return
        }

        const code = parsed.searchParams.get("code")?.trim() ?? ""
        const state = parsed.searchParams.get("state")?.trim() ?? ""

        if (!code || callbackHandled) {
          res.writeHead(204)
          res.end()
          return
        }

        const dashboardUrl = `${getRayuWebBase()}/dashboard`

        if (state !== expectedState) {
          res.writeHead(400, {
            "Content-Type": "text/html; charset=utf-8",
            Connection: "close",
          })
          const errMsg = "OAuth state mismatch. Please try signing in again."
          res.end(
            renderLoopbackAuthHtml(
              false,
              "Invalid OAuth state parameter. Return to RayuCode Desktop and try again.",
              dashboardUrl
            ),
            () => {
              this.lastError = errMsg
              this.activeLoginResolve = null
              this.cancelBrowserSignIn()
              reject(new Error(errMsg))
            }
          )
          return
        }

        callbackHandled = true
        void this.exchangeCode(code, state, {
          endpoint: tokenEndpoint,
          signInGeneration: signInGen,
        })
          .then(async () => {
            await new Promise<void>((flushResolve) => {
              res.writeHead(200, {
                "Content-Type": "text/html; charset=utf-8",
                Connection: "close",
              })
              res.end(
                renderLoopbackAuthHtml(
                  true,
                  "You can close this tab and return to RayuCode Desktop.",
                  dashboardUrl
                ),
                () => flushResolve()
              )
            })
            this.activeLoginResolve = null
            this.cancelBrowserSignIn()
            const snapshot = await this.refreshAccountDetails()
            resolve(snapshot)
          })
          .catch(async (err: unknown) => {
            const message =
              err instanceof Error ? err.message : "Rayu Cloud sign-in failed"
            await new Promise<void>((flushResolve) => {
              res.writeHead(500, {
                "Content-Type": "text/html; charset=utf-8",
                Connection: "close",
              })
              res.end(renderLoopbackAuthHtml(false, message, dashboardUrl), () =>
                flushResolve()
              )
            })
            this.lastError = message
            this.activeLoginResolve = null
            this.cancelBrowserSignIn()
            reject(err instanceof Error ? err : new Error(this.lastError))
          })
      })

      server.once("error", (err) => {
        this.lastError = `Could not start local auth callback server: ${err.message}`
        this.activeLoginResolve = null
        this.cancelBrowserSignIn()
        reject(new Error(this.lastError))
      })

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address()
        if (!addr || typeof addr === "string") {
          this.activeLoginResolve = null
          this.cancelBrowserSignIn()
          reject(new Error("Could not determine callback port"))
          return
        }
        this.activeLoginServer = server
        this.signingIn = true
        const loginUrl = buildCliLoginUrl(
          getRayuWebBase(),
          addr.port,
          expectedState,
          isolatedAtStart ? "desktop" : undefined
        )
        this.pendingAuthUrl = loginUrl
        this.emitState()

        void import("electron")
          .then(({ shell }) => {
            if (shell?.openExternal) {
              return shell.openExternal(loginUrl)
            }
            openExternalUrlFallback(loginUrl)
            return undefined
          })
          .catch(() => {
            openExternalUrlFallback(loginUrl)
          })

        this.activeLoginTimer = setTimeout(() => {
          this.lastError = "Rayu Cloud sign-in timed out after 5 minutes."
          this.activeLoginResolve = null
          this.cancelBrowserSignIn()
          reject(new Error(this.lastError))
        }, LOGIN_TIMEOUT_MS)
      })
    })
  }

  private async exchangeCode(
    code: string,
    state: string,
    options?: {
      endpoint?: "/desktop/token" | "/cli/token"
      signInGeneration?: number
    }
  ): Promise<RayuSessionUser> {
    const endpoint =
      options?.endpoint ?? loopbackTokenEndpoint("desktop", productIsolation)
    const signInGen = options?.signInGeneration ?? this.signInGeneration
    const session = await exchangeRayuAuthCode<RayuSessionUser>({
      apiBase: getRayuApiBase(),
      endpoint,
      code,
      state,
      fallbackUser: DEFAULT_SESSION_USER,
    })
    if (this.signInGeneration !== signInGen) {
      throw new Error("Sign-in session was superseded before completion.")
    }
    const currentIsolated = productIsolation
    const currentTargetPath = sessionFilePath()
    if (!currentIsolated) {
      const cliHadPriorSession = fs.existsSync(currentTargetPath)
      writeRayuSessionFile(currentTargetPath, session, false)
      this.preIsolationSignIn = { session, cliHadPriorSession }
    } else {
      this.preIsolationSignIn = null
      writeRayuSessionFile(currentTargetPath, session, true)
    }
    return session.user
  }

  async signInWithApiKey(rawKey: string): Promise<RayuAuthState> {
    this.lastError = null
    const key = normalizeRayuApiKeyInput(rawKey)
    if (!key.startsWith(KEY_PREFIX)) {
      throw new Error(`Rayu API keys must start with '${KEY_PREFIX}'.`)
    }

    const res = await fetch(`${getRayuGatewayBase()}/v1/credits`, {
      headers: {
        Authorization: `Bearer ${key}`,
        "x-rayu-client": "desktop",
      },
      redirect: "manual",
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Rayu API key was rejected (HTTP ${res.status}). Check your key.`
      )
    }
    if (!res.ok) {
      throw new Error(`Could not verify Rayu API key (HTTP ${res.status}).`)
    }

    this.authGeneration += 1
    this.preIsolationSignIn = null
    this.refreshInFlight = null
    this.refreshDetailsInFlight = null
    this.cancelBrowserSignIn()
    try {
      fs.unlinkSync(sessionFilePath())
    } catch {
      // ignore if absent
    }
    purgeRayuAccountCaches(getRayuConfigDir(), false)
    this.cachedCredits = null
    this.cachedModels = []
    this.cachedModelsFresh = false
    saveApiKeyToEnvFile(key)
    process.env.RAYU_API_KEY = key
    return this.refreshAccountDetails()
  }

  async setLimitMode(mode: "gated" | "full_credits"): Promise<RayuAuthState> {
    const jwt = await this.getValidAccessToken()
    if (!jwt) {
      throw new Error(
        "Changing credit pacing requires an active Rayu account sign-in."
      )
    }
    const res = await fetch(`${getRayuApiBase()}/billing/limit-mode`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
        "x-rayu-client": "desktop",
      },
      body: JSON.stringify({ mode }),
      redirect: "manual",
    })
    if (!res.ok) {
      let detail = ""
      try {
        const body = (await res.json()) as {
          message?: string
          error?: string | { message?: string }
        }
        detail =
          typeof body.message === "string"
            ? body.message
            : typeof body.error === "string"
              ? body.error
              : typeof body.error?.message === "string"
                ? body.error.message
                : ""
      } catch {
        // ignore
      }
      throw new Error(
        detail || `Could not update credit pacing (HTTP ${res.status}).`
      )
    }
    if (this.cachedCredits) {
      this.cachedCredits = {
        ...this.cachedCredits,
        limitMode: mode,
      }
    }
    return this.refreshAccountDetails()
  }

  async signOut(): Promise<RayuAuthState> {
    const priorMethod = this.getState().method
    this.authGeneration += 1
    this.preIsolationSignIn = null
    this.refreshInFlight = null
    this.refreshDetailsInFlight = null
    this.cancelBrowserSignIn()
    for (const [sessionId, controller] of Array.from(this.activeStreams.entries())) {
      controller.abort()
      this.activeStreams.delete(sessionId)
    }
    try {
      fs.unlinkSync(sessionFilePath())
    } catch {
      // ignore if absent
    }
    // Under product isolation, signing out of an OAuth session leaves any
    // shared RAYU_API_KEY and other products' OAuth sessions alone; when the
    // active sign-in method IS the API key, clear it so Sign out actually signs
    // the user out.
    const isolated = productIsolation
    const clearSharedKey = shouldClearSharedApiKeyOnSignOut(
      priorMethod,
      isolated
    )
    if (clearSharedKey) {
      clearApiKeyFromEnvFile()
      delete process.env.RAYU_API_KEY
    }
    purgeRayuAccountCaches(getRayuConfigDir(), !clearSharedKey)
    this.cachedCredits = null
    this.cachedModels = []
    this.cachedModelsFresh = false
    this.lastError = null
    return this.emitState()
  }

  cancelStream(sessionId: string): void {
    const controller = this.activeStreams.get(sessionId)
    if (controller) {
      controller.abort()
      this.activeStreams.delete(sessionId)
    }
  }

  /**
   * Direct HTTPS SSE streaming against `{gatewayBase}/anthropic/v1/messages`
   * using the authenticated Rayu Cloud JWT or API key.
   * Mirrors `crates/rayucode-provider-rayu-runtime/src/lib.rs` wire headers.
   */
  async streamCloudChat(input: {
    sessionId: string
    model: string
    messages: CloudChatMessage[]
    reasoningEffort?: string
    workspaceDir?: string
    browserCdp?: BrowserCdpController
    onArtifact?: (artifact: DesktopArtifactEvent) => void
    onEvent: (event: CloudStreamEvent) => void
  }): Promise<void> {
    let credential = await this.getGatewayCredential()
    if (!credential) {
      throw new Error("Sign in to Rayu Cloud before sending messages.")
    }

    this.cancelStream(input.sessionId)
    const controller = new AbortController()
    this.activeStreams.set(input.sessionId, controller)

    const requestedModel = input.model.replace(/^rayu:/, "").trim()
    const bareModel =
      !requestedModel || requestedModel === "default"
        ? (this.cachedModels[0]?.code ?? "claude-sonnet-4-6")
        : requestedModel
    const requestId = `rv2_${randomBytes(12).toString("hex")}`
    const workspaceDir = input.workspaceDir?.trim()
    const hasTools = Boolean(workspaceDir && fs.existsSync(workspaceDir))

    const systemPrompt = hasTools
      ? [
          `You are RayuCode, an autonomous local engineering assistant running inside RayuCode Desktop.`,
          `Active workspace directory: ${workspaceDir}`,
          `You have real local tools (list_files, read_file, search_files, run_command), real Microsoft Office tools (read_excel, write_excel, read_word, write_word, read_powerpoint, create_powerpoint for genuine .xlsx/.docx/.pptx files on disk), template library tools (list_templates, save_template), and live embedded browser CDP tools (browser_navigate, browser_snapshot, browser_click, browser_type).`,
          `When the user asks about this codebase or project, inspect key top-level files (README.md, package.json/Cargo.toml, main folders) in 1-2 quick targeted tool rounds instead of exhaustively scanning every subdirectory.`,
          `Before your first tool call, write 1 short sentence explaining what you are checking.`,
          `Keep your final reply concise, clean, and scannable (short intro + crisp bullet points with key paths). Never generate Mermaid or ASCII diagrams unless the user explicitly asks for a diagram.`,
        ].join("\n")
      : undefined

    const conversationMessages: Array<{
      role: "user" | "assistant"
      content: string | Array<Record<string, unknown>>
    }> = input.messages.map((m) => {
      if (m.role === "user" && m.images && m.images.length > 0) {
        const blocks: Array<Record<string, unknown>> = m.images.map(
          ([mediaType, base64Data]) => ({
            type: "image",
            source: {
              type: "base64",
              media_type: mediaType,
              data: base64Data,
            },
          })
        )
        blocks.push({
          type: "text",
          text: m.content.trim() || "Analyze the attached image(s).",
        })
        return {
          role: m.role,
          content: blocks,
        }
      }
      return {
        role: m.role,
        content: m.content,
      }
    })

    const matchedModelEntry = this.cachedModels.find(
      (m) => m.code.replace(/^rayu:/i, "").toLowerCase() === bareModel.toLowerCase()
    )
    const rawEffort = input.reasoningEffort?.trim().toLowerCase() ?? ""
    const normalizedEffort =
      rawEffort === "off" || rawEffort === "disabled"
        ? "none"
        : rawEffort === "med"
          ? "medium"
          : ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(
                rawEffort
              )
            ? rawEffort
            : ""

    const makeRequest = (bearer: string) => {
      const payload: Record<string, unknown> = {
        model: bareModel,
        max_tokens: 4096,
        stream: true,
        messages: conversationMessages,
      }
      if (
        normalizedEffort &&
        matchedModelEntry?.supportsReasoning !== false
      ) {
        if (normalizedEffort === "none") {
          payload.thinking = { type: "disabled" }
        } else {
          const lowerModel = bareModel.toLowerCase()
          const isClaude = lowerModel.includes("claude-")
          const isAdaptiveNoXhigh =
            lowerModel.includes("mythos") ||
            lowerModel.includes("opus-4-6") ||
            lowerModel.includes("opus-4.6") ||
            lowerModel.includes("sonnet-4-6") ||
            lowerModel.includes("sonnet-4.6")
          const isAdaptiveFull =
            isClaude &&
            !isAdaptiveNoXhigh &&
            /(?:opus|sonnet|fable|haiku)[-.](?:[5-9]|4[.-][7-9])/.test(
              lowerModel
            )

          if (isAdaptiveFull || isAdaptiveNoXhigh) {
            const wireEffort =
              normalizedEffort === "minimal"
                ? "low"
                : normalizedEffort === "xhigh" && isAdaptiveNoXhigh
                  ? "high"
                  : normalizedEffort
            payload.thinking = { type: "adaptive", display: "summarized" }
            payload.output_config = { effort: wireEffort }
          } else {
            const rawBudget =
              normalizedEffort === "minimal"
                ? 1024
                : normalizedEffort === "low"
                  ? 2048
                  : normalizedEffort === "medium"
                    ? 8192
                    : normalizedEffort === "high"
                      ? 16384
                      : normalizedEffort === "xhigh"
                        ? 24576
                        : 32768
            const maxTokens = Math.max(4096, rawBudget + 4096)
            payload.max_tokens = maxTokens
            payload.thinking = { type: "enabled", budget_tokens: rawBudget }
            if (!isClaude || lowerModel.includes("opus-4-5") || lowerModel.includes("opus-4.5")) {
              const wireEffort =
                isClaude && normalizedEffort === "minimal"
                  ? "low"
                  : isClaude && (normalizedEffort === "xhigh" || normalizedEffort === "max")
                    ? "high"
                    : normalizedEffort
              payload.output_config = { effort: wireEffort }
            }
          }
        }
      }
      if (systemPrompt) {
        payload.system = systemPrompt
      }
      if (hasTools) {
        payload.tools = getCloudWorkspaceTools()
      }
      return fetch(`${getRayuGatewayBase()}/anthropic/v1/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearer}`,
          "anthropic-version": "2023-06-01",
          "x-rayu-client": "desktop",
          "x-rayu-request-id": requestId,
          "x-rayu-logical-request-id": requestId,
          "x-rayu-query-source": "rayucode_v2_agent",
          "x-rayu-session-id": input.sessionId,
          "x-rayu-intended-model": bareModel,
        },
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: controller.signal,
      })
    }

    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let timedOutReason: string | null = null
    const armWatchdog = (ms: number, reason: string) => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        timedOutReason = reason
        controller.abort()
      }, ms)
    }

    try {
      const maxRounds = hasTools ? 6 : 1
      let terminated = false
      const turnCredits = new RayuCreditsAccumulator()
      let announcedFallbackKey: string | null = null
      const emitModelFallbackIfNew = (fb: GatewayModelFallback | null) => {
        if (!fb) return
        const key = `${fb.requestedModel}::${fb.servedModel}`
        if (announcedFallbackKey === key) return
        announcedFallbackKey = key
        input.onEvent({
          ev: "model_fallback",
          session_id: input.sessionId,
          requested_model: fb.requestedModel,
          served_model: fb.servedModel,
          ...(fb.servedModelLabel
            ? { served_model_label: fb.servedModelLabel }
            : {}),
          ...(fb.reason ? { reason: fb.reason } : {}),
        })
      }

      for (let round = 0; round < maxRounds && !terminated; round += 1) {
        armWatchdog(
          45_000,
          "Rayu Cloud timed out waiting for a response (45s)."
        )
        let res = await makeRequest(credential)
        if (res.status === 401) {
          const refreshed = await this.refreshAccessToken(credential)
          if (refreshed) {
            credential = refreshed
            armWatchdog(
              45_000,
              "Rayu Cloud timed out after token refresh (45s)."
            )
            res = await makeRequest(credential)
          }
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => "")
          const limitHeader = res.headers.get("x-rayu-limit")?.trim() || undefined
          const retryAfterRaw = res.headers.get("retry-after")?.trim()
          const retryAfterSecs =
            retryAfterRaw && /^\d+$/.test(retryAfterRaw)
              ? Number.parseInt(retryAfterRaw, 10)
              : undefined
          const requestId =
            res.headers.get("x-rayu-request-id")?.trim() ||
            res.headers.get("x-request-id")?.trim() ||
            undefined
          let parsedBody: Record<string, unknown> | null = null
          try {
            const parsed = JSON.parse(errText) as unknown
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              parsedBody = parsed as Record<string, unknown>
            }
          } catch {
            // keep raw text fallback
          }
          const errObj =
            parsedBody?.error &&
            typeof parsedBody.error === "object" &&
            !Array.isArray(parsedBody.error)
              ? (parsedBody.error as Record<string, unknown>)
              : null
          const reason =
            limitHeader ||
            (typeof parsedBody?.reason === "string" ? parsedBody.reason : undefined) ||
            (typeof errObj?.rayu_code === "string" ? errObj.rayu_code : undefined) ||
            (typeof errObj?.code === "string" ? errObj.code : undefined) ||
            (typeof errObj?.type === "string" ? errObj.type : undefined)
          const resetSeconds =
            typeof parsedBody?.resetSeconds === "number"
              ? parsedBody.resetSeconds
              : retryAfterSecs
          const scope =
            typeof parsedBody?.scope === "string" && parsedBody.scope.trim()
              ? parsedBody.scope.trim()
              : undefined
          const transient =
            typeof parsedBody?.transient === "boolean"
              ? parsedBody.transient
              : res.status === 502 || res.status === 503 || res.status === 504
          const creditLimit =
            typeof parsedBody?.creditLimit === "number"
              ? parsedBody.creditLimit
              : undefined
          const rawMsg =
            (typeof errObj?.message === "string" && errObj.message.trim()
              ? errObj.message.trim()
              : "") ||
            (errText.trim() ? errText.trim().slice(0, 360) : `HTTP ${res.status}`)
          const isCustomNotice = errObj?.rayu_custom === true
          const isLimitStatus = res.status === 429 || res.status === 402 || isCustomNotice
          const messageWithMeta = requestId
            ? `${rawMsg}\n  request_id: ${requestId}`
            : rawMsg
          input.onEvent({
            ev: "turn_stopped",
            session_id: input.sessionId,
            reason: isLimitStatus ? "limit_reached" : "failure",
            message: `HTTP ${res.status}: ${messageWithMeta}`,
            ...(reason ? { detail_code: reason } : {}),
            ...(scope ? { scope } : {}),
            transient: isCustomNotice ? false : transient,
            ...(isCustomNotice ? { rayu_custom: true } : {}),
            ...(bareModel ? { model_code: bareModel } : {}),
            ...(typeof creditLimit === "number" ? { credit_limit: creditLimit } : {}),
            ...(typeof resetSeconds === "number" && resetSeconds > 0
              ? { retry_after_secs: resetSeconds }
              : {}),
            ...(requestId ? { request_id: requestId } : {}),
          })
          return
        }

        if (!res.body) {
          throw new Error("Rayu Cloud returned an empty response stream.")
        }

        emitModelFallbackIfNew(extractModelFallbackFromHeaders(res.headers))

        const reader = res.body.getReader()
        const decoder = new TextDecoder("utf-8")
        let buffer = ""
        let roundText = ""

        const activeBlocks = new Map<
          number,
          {
            type: "text" | "tool_use"
            id?: string
            name?: string
            text: string
            inputJson: string
          }
        >()
        const completedToolCalls: Array<{
          id: string
          name: string
          input: Record<string, unknown>
        }> = []

        const processBlock = (block: string) => {
          if (terminated) return
          for (const evt of parseAnthropicSseChunk(block)) {
            const type = typeof evt.type === "string" ? evt.type : ""
            if (type === "content_block_start") {
              const index = typeof evt.index === "number" ? evt.index : 0
              const cb = evt.content_block as
                | { type?: string; id?: string; name?: string }
                | undefined
              if (cb?.type === "tool_use" && cb.id && cb.name) {
                activeBlocks.set(index, {
                  type: "tool_use",
                  id: cb.id,
                  name: cb.name,
                  text: "",
                  inputJson: "",
                })
              } else if (cb?.type === "text") {
                activeBlocks.set(index, {
                  type: "text",
                  text: "",
                  inputJson: "",
                })
              }
            } else if (type === "content_block_delta") {
              const index = typeof evt.index === "number" ? evt.index : 0
              const delta = evt.delta as
                | {
                    type?: string
                    text?: string
                    thinking?: string
                    partial_json?: string
                  }
                | undefined
              if (delta?.type === "text_delta" && delta.text) {
                roundText += delta.text
                const b = activeBlocks.get(index)
                if (b) b.text += delta.text
                input.onEvent({
                  ev: "text_delta",
                  session_id: input.sessionId,
                  text: delta.text,
                })
              } else if (delta?.type === "thinking_delta" && delta.thinking) {
                input.onEvent({
                  ev: "reasoning_delta",
                  session_id: input.sessionId,
                  text: delta.thinking,
                })
              } else if (
                delta?.type === "input_json_delta" &&
                typeof delta.partial_json === "string"
              ) {
                const b = activeBlocks.get(index)
                if (b) b.inputJson += delta.partial_json
              }
            } else if (type === "content_block_stop") {
              const index = typeof evt.index === "number" ? evt.index : 0
              const b = activeBlocks.get(index)
              if (b?.type === "tool_use" && b.id && b.name) {
                let parsedInput: Record<string, unknown> = {}
                if (b.inputJson.trim()) {
                  try {
                    const parsed = JSON.parse(b.inputJson) as unknown
                    if (parsed && typeof parsed === "object") {
                      parsedInput = parsed as Record<string, unknown>
                    }
                  } catch {
                    // keep empty input object
                  }
                }
                completedToolCalls.push({
                  id: b.id,
                  name: b.name,
                  input: parsedInput,
                })
              }
            } else if (type === "message_delta") {
              const usage = evt.usage as
                | {
                    input_tokens?: number
                    output_tokens?: number
                    cache_read_input_tokens?: number
                    cache_creation_input_tokens?: number
                  }
                | undefined
              if (usage) {
                input.onEvent({
                  ev: "token_usage",
                  session_id: input.sessionId,
                  input: usage.input_tokens ?? 0,
                  output: usage.output_tokens ?? 0,
                  cache_read_input: usage.cache_read_input_tokens ?? 0,
                  cache_creation_input: usage.cache_creation_input_tokens ?? 0,
                })
              }
              emitModelFallbackIfNew(
                extractModelFallbackFromRayuPayload(evt.rayu)
              )
              const charge = parseRayuRequestCharge(evt.rayu)
              if (charge) {
                turnCredits.recordCredits(charge.credits)
                const turnTotal = turnCredits.totalCredits ?? charge.credits
                input.onEvent({
                  ev: "rayu_credits",
                  session_id: input.sessionId,
                  credits: charge.credits,
                  turn_credits: turnTotal,
                  ...(charge.billableTokens !== undefined
                    ? { billable_tokens: charge.billableTokens }
                    : {}),
                  ...(charge.tokensPerCredit !== undefined
                    ? { tokens_per_credit: charge.tokensPerCredit }
                    : {}),
                })
              }
            } else if (type === "error") {
              terminated = true
              const errObj =
                evt.error && typeof evt.error === "object" && !Array.isArray(evt.error)
                  ? (evt.error as Record<string, unknown>)
                  : null
              const errMessage =
                typeof errObj?.message === "string" && errObj.message.trim()
                  ? errObj.message.trim()
                  : "Rayu Cloud stream error"
              const detailCode =
                (typeof errObj?.rayu_code === "string" && errObj.rayu_code.trim()
                  ? errObj.rayu_code.trim()
                  : undefined) ||
                (typeof errObj?.code === "string" && errObj.code.trim()
                  ? errObj.code.trim()
                  : undefined) ||
                (typeof errObj?.type === "string" && errObj.type.trim()
                  ? errObj.type.trim()
                  : undefined)
              const isCustomNotice = errObj?.rayu_custom === true
              const isLimitError =
                isCustomNotice ||
                detailCode === "rate_limit_exceeded" ||
                detailCode === "weekly_limit" ||
                detailCode === "session_window_limit" ||
                detailCode === "period_limit" ||
                detailCode === "pool_limit" ||
                detailCode === "daily_turn_limit" ||
                detailCode === "api_key_credit_limit"
              input.onEvent({
                ev: "turn_stopped",
                session_id: input.sessionId,
                reason: isLimitError ? "limit_reached" : "failure",
                message: errMessage,
                ...(detailCode ? { detail_code: detailCode } : {}),
                ...(isCustomNotice ? { rayu_custom: true, transient: false } : {}),
                ...(bareModel ? { model_code: bareModel } : {}),
              })
              return
            }
          }
        }

        while (!terminated) {
          armWatchdog(90_000, "Rayu Cloud stream stalled for 90s.")
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split(/\r?\n\r?\n/)
          buffer = parts.pop() ?? ""

          for (const block of parts) {
            processBlock(block)
            if (terminated) break
          }
        }

        if (!terminated && buffer.trim()) {
          processBlock(buffer)
        }

        if (terminated) break

        // Execute local workspace tool calls if the model requested tools
        if (completedToolCalls.length > 0 && workspaceDir && round < maxRounds - 1) {
          if (roundText.trim()) {
            input.onEvent({
              ev: "promote_answer_to_note",
              session_id: input.sessionId,
            })
          }

          const assistantContent: Array<Record<string, unknown>> = []
          if (roundText.trim()) {
            assistantContent.push({ type: "text", text: roundText })
          }
          const toolResults: Array<Record<string, unknown>> = []

          for (const tc of completedToolCalls) {
            assistantContent.push({
              type: "tool_use",
              id: tc.id,
              name: tc.name,
              input: tc.input,
            })
            input.onEvent({
              ev: "tool_start",
              session_id: input.sessionId,
              call_id: tc.id,
              name: tc.name,
              tool_input: tc.input,
            })

            const { output, error } = await runWorkspaceAgentTool(
              workspaceDir,
              tc.name,
              tc.input,
              {
                browserCdp: input.browserCdp,
                onArtifact: input.onArtifact,
                sessionId: input.sessionId,
              }
            )

            input.onEvent({
              ev: "tool_done",
              session_id: input.sessionId,
              call_id: tc.id,
              name: tc.name,
              tool_input: tc.input,
              tool_output: output,
              error,
            })

            toolResults.push({
              type: "tool_result",
              tool_use_id: tc.id,
              content: error ? `Error: ${error}` : output,
              ...(error ? { is_error: true } : {}),
            })
          }

          conversationMessages.push({
            role: "assistant",
            content: assistantContent,
          })
          conversationMessages.push({
            role: "user",
            content: toolResults,
          })
          continue
        }

        break
      }

      if (!terminated) {
        input.onEvent({
          ev: "turn_done",
          session_id: input.sessionId,
        })
      }
      void this.refreshAccountDetails().catch(() => {})
    } catch (err) {
      if (controller.signal.aborted) {
        if (timedOutReason) {
          input.onEvent({
            ev: "turn_stopped",
            session_id: input.sessionId,
            reason: "failure",
            message: timedOutReason,
          })
          return
        }
        // User-initiated cancellation — do not surface as a failure error
        input.onEvent({
          ev: "turn_stopped",
          session_id: input.sessionId,
          reason: "cancelled",
        })
        return
      }
      throw err
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
      this.activeStreams.delete(input.sessionId)
    }
  }

  private async fetchModelAccessApi<T>(
    apiPath: string,
    init: { method?: "GET" | "POST"; body?: Record<string, unknown> } = {}
  ): Promise<T> {
    let jwt = await this.getValidAccessToken()
    if (!jwt) {
      throw new Error(
        "ACCOUNT_JWT_REQUIRED: Sign in with your Rayu account (browser login) to review or accept model terms in-app."
      )
    }
    const base = getRayuApiBase()
    if (!isSafeRayuBaseUrl(base)) {
      throw new Error("Refusing to send Rayu token to an untrusted API URL.")
    }
    const url = `${base}${apiPath}`
    const send = (token: string) =>
      fetch(url, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "x-rayu-client": "desktop",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        redirect: "manual",
      })

    let res = await send(jwt)
    if (res.status === 401) {
      const refreshed = await this.refreshAccessToken(jwt)
      if (refreshed) {
        jwt = refreshed
        res = await send(jwt)
      }
    }
    const parsed = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >
    if (!res.ok) {
      const rawMsg = parsed.message
      const msg = Array.isArray(rawMsg)
        ? rawMsg.join(", ")
        : typeof rawMsg === "string" && rawMsg.trim()
          ? rawMsg.trim()
          : `Request failed (HTTP ${res.status})`
      const err = new Error(
        res.status === 409 ? `HTTP 409: ${msg}` : msg
      ) as Error & { status?: number }
      err.status = res.status
      throw err
    }
    return parsed as T
  }

  async getModelAccessDetail(modelCode: string): Promise<RayuModelAccessDetail> {
    const bare = modelCode.trim().replace(/^rayu[:/]/i, "")
    return this.fetchModelAccessApi<RayuModelAccessDetail>(
      `/me/model-access/${encodeURIComponent(bare)}`
    )
  }

  async acceptModelPolicy(input: {
    modelCode: string
    acceptedPolicyVersion: number
    agreeToPolicy: boolean
  }): Promise<RayuModelAccessDetail> {
    const bare = input.modelCode.trim().replace(/^rayu[:/]/i, "")
    const detail = await this.fetchModelAccessApi<RayuModelAccessDetail>(
      `/me/model-access/${encodeURIComponent(bare)}/accept-policy`,
      {
        method: "POST",
        body: {
          acceptedPolicyVersion: input.acceptedPolicyVersion,
          agreeToPolicy: input.agreeToPolicy,
          source: "in_app_acceptance",
        },
      }
    )
    await this.refreshAccountDetails().catch(() => {})
    return detail
  }

  async cancelModelAccessRequest(
    modelCode: string
  ): Promise<RayuModelAccessDetail> {
    const bare = modelCode.trim().replace(/^rayu[:/]/i, "")
    const detail = await this.fetchModelAccessApi<RayuModelAccessDetail>(
      `/me/model-access/${encodeURIComponent(bare)}/cancel-request`,
      {
        method: "POST",
        body: {},
      }
    )
    await this.refreshAccountDetails().catch(() => {})
    return detail
  }

  dispose(): void {
    this.cancelBrowserSignIn()
    for (const controller of this.activeStreams.values()) {
      controller.abort()
    }
    this.activeStreams.clear()
  }
}

/**
 * Keep Desktop's active sign-in file in step with the connected engine:
 * a Desktop product engine reads `auth/desktop.json`; older engines (or a
 * socket pointed at another product) fall back to `rayu-auth.json`.
 */
export function syncDesktopAuthFromDaemonStatus(
  authManager: RayuAuthManager,
  status: { connected?: boolean; capabilities?: readonly string[] } | undefined
): boolean {
  if (!status?.connected) return false
  const changed = authManager.setProductIsolation(
    ownsDesktopSignIn(status.capabilities)
  )
  if (changed && authManager.getState().signedIn) {
    void authManager.refreshAccountDetails().catch(() => {})
  }
  return changed
}
