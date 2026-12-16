import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const RAYU_DEFAULT_API_BASE = "https://api.rayucode.com/api"
export const RAYU_DEFAULT_WEB_BASE = "https://rayucode.com"
export const RAYU_DEFAULT_GATEWAY_BASE = "https://gateway.rayucode.com"

export const RAYU_SESSION_FILE = "rayu-auth.json"
/** Per-product sign-in dir under `~/.rayu` (mirrors engine `session_path_for`). */
export const RAYU_PRODUCT_AUTH_DIR = "auth"
export const RAYU_ENV_FILE = "rayu.env"
export const RAYU_KEY_PREFIX = "rayu_sk_live_"
export const RAYU_REFRESH_SKEW_MS = 60_000
export const RAYU_LOGIN_TIMEOUT_MS = 5 * 60 * 1000
export const RAYU_TOKEN_EXCHANGE_TIMEOUT_MS = 15_000
export const RAYU_TOKEN_EXCHANGE_MAX_ATTEMPTS = 3
const RAYU_TRANSIENT_RETRY_STATUSES = new Set([429, 502, 503, 504])
const RAYU_MAX_RETRY_AFTER_MS = 5_000

export const RAYU_API_KEY_STATE_FILE = "rayu-apikey-state.json"
export const RAYU_ACCOUNT_CACHE_FILES = [
  RAYU_API_KEY_STATE_FILE,
  "rayu-entitlements.json",
  "rayu-feature-usage.json",
] as const

export const RAYU_PRODUCT_ISOLATION_CAPABILITY = "product_isolation"
export const RAYU_PRODUCT_CAPABILITY_PREFIX = "product:"

export type RayuIsolatedProduct = "vscode" | "desktop"
export type RayuLoopbackTokenEndpoint =
  | "/cli/token"
  | "/vscode/token"
  | "/desktop/token"

export interface StoredRayuSessionRecord<TUser> {
  accessToken: string
  refreshToken: string
  expiresAt: number
  user: TUser
}

export function isSafeRayuBaseUrl(base: string): boolean {
  try {
    const url = new URL(base)
    if (url.username || url.password) return false
    if (url.protocol === "https:") return Boolean(url.hostname)
    if (url.protocol === "http:") {
      const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
      return host === "localhost" || host === "127.0.0.1" || host === "::1"
    }
    return false
  } catch {
    return false
  }
}

export function validatedRayuBaseUrl(envKey: string, fallback: string): string {
  const raw = process.env[envKey]?.trim()
  if (!raw) return fallback
  const candidate = raw.replace(/\/+$/, "")
  return isSafeRayuBaseUrl(candidate) ? candidate : fallback
}

export function getRayuApiBase(): string {
  return validatedRayuBaseUrl("RAYU_API_URL", RAYU_DEFAULT_API_BASE)
}

export function getRayuWebBase(): string {
  return validatedRayuBaseUrl("RAYU_WEB_URL", RAYU_DEFAULT_WEB_BASE)
}

export function getRayuGatewayBase(): string {
  return validatedRayuBaseUrl("RAYU_GATEWAY_URL", RAYU_DEFAULT_GATEWAY_BASE)
}

/**
 * Resolve the shared Rayu auth directory (`~/.rayu` by default).
 * Priority matches Rust `crates/rayucode-base/src/rayu/urls.rs`:
 *   `RAYU_AUTH_CONFIG_DIR > RAYU_HOME > RAYU_CONFIG_DIR > ~/.rayu`
 */
export function resolveRayuAuthDir(): string {
  for (const key of ["RAYU_AUTH_CONFIG_DIR", "RAYU_HOME", "RAYU_CONFIG_DIR"]) {
    const val = process.env[key]?.trim()
    if (val) return val
  }
  return path.join(os.homedir(), ".rayu")
}

/**
 * Resolve the application config directory for `rayu.env`.
 * Priority matches Rust `crate::storage::app_config_dir()`:
 *   `RAYU_HOME/config/rayucode` / `RAYU_CONFIG_DIR/config/rayucode`
 *   -> macOS `~/Library/Application Support/rayucode`
 *   -> Windows `%APPDATA%/rayucode`
 *   -> Linux `${XDG_CONFIG_HOME || ~/.config}/rayucode`
 */
export function resolveRayuAppConfigDir(): string {
  for (const key of ["RAYU_HOME", "RAYU_CONFIG_DIR"]) {
    const val = process.env[key]?.trim()
    if (val) return path.join(val, "config", "rayucode")
  }
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "rayucode")
  }
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA?.trim() ||
      path.join(os.homedir(), "AppData", "Roaming")
    return path.join(appData, "rayucode")
  }
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  if (xdg) return path.join(xdg, "rayucode")
  return path.join(os.homedir(), ".config", "rayucode")
}

export function resolveLegacyXdgConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  if (xdg) return path.join(xdg, "rayucode")
  return path.join(os.homedir(), ".config", "rayucode")
}

/**
 * Whether an engine advertising `capabilities` keeps `product`'s own sign-in:
 * it supports `product_isolation` and runs as `product:<id>`.
 */
export function ownsProductSignIn(
  capabilities: readonly string[] | undefined,
  product: RayuIsolatedProduct
): boolean {
  if (!capabilities) return false
  return (
    capabilities.includes(RAYU_PRODUCT_ISOLATION_CAPABILITY) &&
    capabilities.includes(`${RAYU_PRODUCT_CAPABILITY_PREFIX}${product}`)
  )
}

export function productSessionFileName(product: RayuIsolatedProduct): string {
  return `${product}.json`
}

export function productSessionRelativePath(product: RayuIsolatedProduct): string {
  return path.join(RAYU_PRODUCT_AUTH_DIR, productSessionFileName(product))
}

export function resolveRayuSessionFilePath(
  authDir: string,
  product: RayuIsolatedProduct,
  isolated: boolean
): string {
  return isolated
    ? path.join(authDir, productSessionRelativePath(product))
    : path.join(authDir, RAYU_SESSION_FILE)
}

export function buildCliLoginUrl(
  webBaseUrl: string,
  port: number,
  state: string,
  client?: RayuIsolatedProduct
): string {
  const url = new URL(`${webBaseUrl.replace(/\/+$/, "")}/cli-login`)
  url.searchParams.set("port", String(port))
  url.searchParams.set("state", state)
  if (client) url.searchParams.set("client", client)
  return url.toString()
}

export function loopbackTokenEndpoint<P extends RayuIsolatedProduct>(
  product: P,
  isolated: boolean
): `/${P}/token` | "/cli/token" {
  return isolated ? `/${product}/token` : "/cli/token"
}

export function hardenOwnerOnlyFile(filePath: string): void {
  if (process.platform === "win32") return
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // ignore on filesystems that don't support chmod
  }
}

export function hardenOwnerOnlyDir(dirPath: string): void {
  if (process.platform === "win32") return
  try {
    fs.chmodSync(dirPath, 0o700)
  } catch {
    // ignore on filesystems that don't support chmod
  }
}

export function readRayuSessionFile<TUser>(
  filePath: string,
  fallbackUser: TUser
): StoredRayuSessionRecord<TUser> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<StoredRayuSessionRecord<TUser>>
    if (typeof parsed.accessToken !== "string" || !parsed.accessToken) {
      return null
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken:
        typeof parsed.refreshToken === "string" ? parsed.refreshToken : "",
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0,
      user: parsed.user ?? fallbackUser,
    }
  } catch {
    return null
  }
}

function writeOwnerOnlyFileAtomic(filePath: string, content: string): void {
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random()
    .toString(16)
    .slice(2, 8)}`
  try {
    fs.writeFileSync(tmpPath, content, { mode: 0o600 })
    hardenOwnerOnlyFile(tmpPath)
    try {
      fs.renameSync(tmpPath, filePath)
    } catch {
      // On Windows, AV scanners or concurrent readers can transiently block
      // renameSync with EPERM/EBUSY; fall back to direct overwrite.
      fs.writeFileSync(filePath, content, { mode: 0o600 })
    }
    hardenOwnerOnlyFile(filePath)
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath)
      }
    } catch {
      // ignore temp cleanup failure
    }
  }
}

export function writeRayuSessionFile(
  filePath: string,
  session: unknown,
  isolated: boolean
): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (isolated) hardenOwnerOnlyDir(dir)
  // Match Rust / rayu-cli JSON.stringify(session, null, 2)
  const content = JSON.stringify(session, null, 2)
  writeOwnerOnlyFileAtomic(filePath, content)
}

function extractRayuApiKeyEnvValue(line: string): string | null {
  let trimmed = line.trimStart()
  if (trimmed.startsWith("export ")) {
    trimmed = trimmed.slice("export ".length).trimStart()
  }
  if (!trimmed.startsWith("RAYU_API_KEY=")) return null
  return trimmed
    .slice("RAYU_API_KEY=".length)
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .trim()
}

export function readApiKeyFromEnvFile(envPath: string): string | null {
  try {
    const content = fs.readFileSync(envPath, "utf8")
    for (const line of content.split(/\r?\n/)) {
      const val = extractRayuApiKeyEnvValue(line)
      if (val && val.startsWith(RAYU_KEY_PREFIX)) return val
    }
  } catch {
    // absent or unreadable
  }
  return null
}

export function readConfiguredApiKey(envPaths: readonly string[]): string | null {
  const envVal = process.env.RAYU_API_KEY?.trim()
    .replace(/^['"]|['"]$/g, "")
    .trim()
  if (envVal && envVal.startsWith(RAYU_KEY_PREFIX)) return envVal

  for (const envPath of envPaths) {
    const found = readApiKeyFromEnvFile(envPath)
    if (found) return found
  }
  return null
}

export function saveApiKeyToEnvFile(appConfigDir: string, key: string): string {
  fs.mkdirSync(appConfigDir, { recursive: true, mode: 0o700 })
  const envPath = path.join(appConfigDir, RAYU_ENV_FILE)
  let lines: string[]
  try {
    lines = fs
      .readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .filter(
        (line) => line.trim().length > 0 && extractRayuApiKeyEnvValue(line) === null
      )
  } catch {
    lines = []
  }
  lines.push(`RAYU_API_KEY=${key}`)
  fs.writeFileSync(envPath, `${lines.join("\n")}\n`, { mode: 0o600 })
  hardenOwnerOnlyFile(envPath)
  return envPath
}

export function clearApiKeyFromEnvFiles(envPaths: readonly string[]): void {
  for (const envPath of new Set(envPaths)) {
    if (!fs.existsSync(envPath)) continue
    try {
      const lines = fs
        .readFileSync(envPath, "utf8")
        .split(/\r?\n/)
        .filter(
          (line) => line.trim().length > 0 && extractRayuApiKeyEnvValue(line) === null
        )
      const nextContent = lines.length > 0 ? `${lines.join("\n")}\n` : ""
      fs.writeFileSync(envPath, nextContent, { mode: 0o600 })
      hardenOwnerOnlyFile(envPath)
    } catch {
      // best-effort cleanup
    }
  }
}

export function purgeRayuAccountCaches(
  authDir: string,
  keepApiKeyState = false
): void {
  for (const fileName of RAYU_ACCOUNT_CACHE_FILES) {
    if (keepApiKeyState && fileName === RAYU_API_KEY_STATE_FILE) continue
    try {
      fs.unlinkSync(path.join(authDir, fileName))
    } catch {
      // ignore if absent
    }
  }

  const cacheDir = path.join(authDir, "cache")
  try {
    const entries = fs.readdirSync(cacheDir)
    for (const name of entries) {
      if (name.startsWith("rayu_models_") && name.endsWith(".json")) {
        try {
          fs.unlinkSync(path.join(cacheDir, name))
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // cache dir absent
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function renderLoopbackAuthHtml(
  ok: boolean,
  message: string,
  dashboardUrl: string
): string {
  const accent = ok ? "#3DBD84" : "#E5534B"
  const heading = ok ? "Signed in to RayuCode" : "RayuCode sign-in failed"
  const safeMsg = escapeHtml(message)
  const safeDash = escapeHtml(dashboardUrl)
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${heading}</title>
  </head>
  <body style="font-family:-apple-system,BlinkMacSystemFont,Inter,sans-serif;background:#11110E;color:#ECEAE3;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
    <div style="background:#161613;border:1px solid #2A2924;border-radius:14px;padding:28px 32px;max-width:420px;text-align:center">
      <h2 style="margin:0 0 8px;color:${accent}">${heading}</h2>
      <p style="margin:0 0 16px;color:#D4D0C5;font-size:14px;line-height:1.5">${safeMsg}</p>
      <a href="${safeDash}" style="color:#5FD19C;font-size:13px;text-decoration:none">Open RayuCode Dashboard</a>
    </div>
  </body>
</html>`
}

export interface RefreshRayuSessionOptions<TUser> {
  apiBase: string
  clientProduct: RayuIsolatedProduct
  sessionFilePath: string
  isolated: boolean
  fallbackUser: TUser
  staleToken?: string
  /**
   * Returns false once the caller has switched product isolation or signed out
   * since this refresh started, preventing writes/unlinks to another session.
   */
  isStillCurrent: () => boolean
  onBeforeWrite?: () => void
}

/**
 * Refresh the Rayu OAuth session stored at `sessionFilePath` against
 * `POST {apiBase}/cli/refresh`, pinning the target path and checking
 * `isStillCurrent()` across every await boundary so isolation flips or
 * sign-out can never corrupt another product's sign-in file.
 */
export async function refreshRayuSessionToken<TUser>(
  options: RefreshRayuSessionOptions<TUser>
): Promise<string | null> {
  const {
    apiBase,
    clientProduct,
    sessionFilePath,
    isolated,
    fallbackUser,
    staleToken,
    isStillCurrent,
    onBeforeWrite,
  } = options

  const session = readRayuSessionFile(sessionFilePath, fallbackUser)
  if (!session?.refreshToken) return null
  if (
    staleToken &&
    session.accessToken !== staleToken &&
    Date.now() < session.expiresAt - RAYU_REFRESH_SKEW_MS
  ) {
    return session.accessToken
  }

  try {
    const res = await fetch(`${apiBase}/cli/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-rayu-client": clientProduct,
      },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
      redirect: "manual",
    })
    if (!isStillCurrent()) return null

    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        const latest = readRayuSessionFile(sessionFilePath, fallbackUser)
        if (latest?.refreshToken === session.refreshToken) {
          onBeforeWrite?.()
          try {
            fs.unlinkSync(sessionFilePath)
          } catch {
            // ignore
          }
        }
      }
      return null
    }

    const data = (await res.json()) as {
      accessToken?: string
      refreshToken?: string
      expiresAt?: number
    }
    if (!isStillCurrent() || !data.accessToken) return null

    const latest = readRayuSessionFile(sessionFilePath, fallbackUser)
    if (!latest || latest.refreshToken !== session.refreshToken) {
      return latest?.accessToken ?? data.accessToken
    }
    const updated: StoredRayuSessionRecord<TUser> = {
      ...latest,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken ?? latest.refreshToken,
      expiresAt: data.expiresAt ?? latest.expiresAt,
    }
    onBeforeWrite?.()
    writeRayuSessionFile(sessionFilePath, updated, isolated)
    return updated.accessToken
  } catch {
    return null
  }
}

export interface ExchangeRayuAuthCodeOptions<TUser> {
  apiBase: string
  endpoint: RayuLoopbackTokenEndpoint
  code: string
  state: string
  fallbackUser: TUser
  maxAttempts?: number
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function parseRetryDelayMs(res: Response, attempt: number): number {
  const raw = res.headers?.get?.("retry-after")?.trim()
  if (raw) {
    const seconds = Number(raw)
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(RAYU_MAX_RETRY_AFTER_MS, Math.max(250, Math.round(seconds * 1000)))
    }
  }
  return attempt === 1 ? 400 : 1_200
}

/**
 * Redeem a one-time OAuth handoff code at `POST {apiBase}{endpoint}` with
 * per-attempt timeout and bounded retries on transient upstream/network errors
 * (`429`, `502`, `503`, `504`, or thrown fetch/timeout errors).
 *
 * Never retries `400`, `401`, `403`, `404`, or `500` because non-transient
 * responses either already rejected/consumed the code or represent a hard
 * server error.
 */
export async function exchangeRayuAuthCode<TUser>(
  options: ExchangeRayuAuthCodeOptions<TUser>
): Promise<StoredRayuSessionRecord<TUser>> {
  const {
    apiBase,
    endpoint,
    code,
    state,
    fallbackUser,
    maxAttempts = RAYU_TOKEN_EXCHANGE_MAX_ATTEMPTS,
    timeoutMs = RAYU_TOKEN_EXCHANGE_TIMEOUT_MS,
    sleep = defaultSleep,
  } = options

  const attempts = Math.max(1, maxAttempts)
  const url = `${apiBase}${endpoint}`
  let lastError: Error | null = null

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()

    let res: Response
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, state }),
        redirect: "manual",
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timer)
      const isAbort =
        err instanceof Error &&
        (err.name === "AbortError" || controller.signal.aborted)
      lastError = new Error(
        isAbort
          ? "Rayu Cloud token exchange timed out. Check your connection and try again."
          : `Rayu Cloud token exchange network error: ${err instanceof Error ? err.message : String(err)}`
      )
      if (attempt < attempts) {
        await sleep(attempt === 1 ? 400 : 1_200)
        continue
      }
      throw lastError
    } finally {
      clearTimeout(timer)
    }

    if (!res.ok) {
      let detail = ""
      try {
        const errBody = (await res.json()) as { message?: string; error?: string }
        detail = errBody.message || errBody.error || ""
      } catch {
        // ignore parse failure
      }
      lastError = new Error(
        `Rayu Cloud token exchange failed (HTTP ${res.status})${detail ? `: ${detail}` : "."}`
      )
      if (RAYU_TRANSIENT_RETRY_STATUSES.has(res.status) && attempt < attempts) {
        await sleep(parseRetryDelayMs(res, attempt))
        continue
      }
      throw lastError
    }

    const payload = (await res.json()) as Partial<StoredRayuSessionRecord<TUser>>
    if (typeof payload.accessToken !== "string" || !payload.accessToken) {
      throw new Error("Rayu Cloud returned an empty access token.")
    }

    return {
      accessToken: payload.accessToken,
      refreshToken:
        typeof payload.refreshToken === "string" ? payload.refreshToken : "",
      expiresAt:
        typeof payload.expiresAt === "number"
          ? payload.expiresAt
          : Date.now() + 3_600_000,
      user: payload.user ?? fallbackUser,
    }
  }

  throw lastError ?? new Error("Rayu Cloud token exchange failed.")
}

export interface MigratePreIsolationSessionOptions<TUser> {
  authDir: string
  product: RayuIsolatedProduct
  session: StoredRayuSessionRecord<TUser>
  cliHadPriorSession: boolean
  fallbackUser: TUser
  onBeforeWrite?: () => void
}

/**
 * Promote a fresh sign-in completed by this product process right before the
 * engine connected and enabled `product_isolation` into `auth/<product>.json`.
 * Never touches a pre-existing CLI sign-in file.
 */
export function migratePreIsolationSession<TUser>(
  options: MigratePreIsolationSessionOptions<TUser>
): void {
  const {
    authDir,
    product,
    session,
    cliHadPriorSession,
    fallbackUser,
    onBeforeWrite,
  } = options

  const isolatedPath = resolveRayuSessionFilePath(authDir, product, true)
  onBeforeWrite?.()
  writeRayuSessionFile(isolatedPath, session, true)

  if (!cliHadPriorSession) {
    const sharedPath = resolveRayuSessionFilePath(authDir, product, false)
    const currentShared = readRayuSessionFile(sharedPath, fallbackUser)
    if (currentShared?.accessToken === session.accessToken) {
      onBeforeWrite?.()
      try {
        fs.unlinkSync(sharedPath)
      } catch {
        // ignore if already removed
      }
    }
  }
}

export const RAYU_ONLY_PROVIDER_ERROR =
  "Only Rayu authentication and RAYU_API_KEY are supported. Third-party providers and API keys are disabled."

const RAYU_PROVIDER_ALIASES = new Set([
  "rayu",
  "rayucode",
  "rayu-cloud",
  "rayu-code",
  "subscription",
  "rayu-api",
  "rayu-key",
  "rayu-apikey",
])

export function isRayuProviderId(provider: string | null | undefined): boolean {
  if (typeof provider !== "string") return false
  return RAYU_PROVIDER_ALIASES.has(provider.trim().toLowerCase())
}

export function assertRayuProviderId(provider: string | null | undefined): "rayu" {
  if (!isRayuProviderId(provider)) {
    throw new Error(RAYU_ONLY_PROVIDER_ERROR)
  }
  return "rayu"
}

/**
 * Normalize raw user input for a Rayu API key (matching Rust `normalize_api_key_input`):
 * strips surrounding whitespace, optional `export RAYU_API_KEY=` / `RAYU_API_KEY=`,
 * and surrounding single/double quotes.
 */
export function normalizeRayuApiKeyInput(raw: string): string {
  const stripLine = (line: string): string => {
    let s = line.trim()
    if (s.startsWith("export ")) s = s.slice(7).trimStart()
    if (s.startsWith("RAYU_API_KEY=")) s = s.slice("RAYU_API_KEY=".length).trimStart()
    return s.replace(/^['"]+|['"]+$/g, "").trim()
  }
  const lines = raw.split(/\r?\n/)
  for (const line of lines) {
    const candidate = stripLine(line)
    if (candidate.startsWith(RAYU_KEY_PREFIX)) {
      return candidate
    }
  }
  for (const line of lines) {
    const candidate = stripLine(line)
    if (candidate) return candidate
  }
  return ""
}

/**
 * Whether signing out should also clear the shared `RAYU_API_KEY` env/file.
 * Under product isolation, signing out of an OAuth session leaves any shared
 * `RAYU_API_KEY` (and other products' OAuth sessions) intact, whereas signing
 * out when the active method IS `"apiKey"` must clear `RAYU_API_KEY` so the
 * user actually signs out.
 */
export function shouldClearSharedApiKeyOnSignOut(
  authMethod: "oauth" | "apiKey" | "none",
  isolated: boolean
): boolean {
  return !isolated || authMethod === "apiKey"
}

export interface PendingProductSignInRecord {
  state: string
  createdAt: number
  expiresAt: number
  isolated?: boolean
}

export function pendingProductSignInFilePath(
  authDir: string,
  product: RayuIsolatedProduct
): string {
  return path.join(authDir, RAYU_PRODUCT_AUTH_DIR, `.pending-${product}-signin.json`)
}

export function writePendingProductSignIn(
  authDir: string,
  product: RayuIsolatedProduct,
  record: PendingProductSignInRecord
): void {
  try {
    const filePath = pendingProductSignInFilePath(authDir, product)
    const dir = path.dirname(filePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    hardenOwnerOnlyDir(dir)
    writeOwnerOnlyFileAtomic(filePath, JSON.stringify(record))
  } catch {
    // best-effort cross-window state sync
  }
}

export function consumePendingProductSignInRecord(
  authDir: string,
  product: RayuIsolatedProduct,
  expectedState: string,
  now = Date.now()
): PendingProductSignInRecord | null {
  const filePath = pendingProductSignInFilePath(authDir, product)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<PendingProductSignInRecord>
    if (
      typeof parsed.state !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      fs.unlinkSync(filePath)
      return null
    }
    if (parsed.expiresAt <= now) {
      fs.unlinkSync(filePath)
      return null
    }
    if (parsed.state !== expectedState) {
      return null
    }
    fs.unlinkSync(filePath)
    return {
      state: parsed.state,
      createdAt:
        typeof parsed.createdAt === "number" ? parsed.createdAt : now,
      expiresAt: parsed.expiresAt,
      ...(typeof parsed.isolated === "boolean"
        ? { isolated: parsed.isolated }
        : {}),
    }
  } catch {
    return null
  }
}

export function consumePendingProductSignIn(
  authDir: string,
  product: RayuIsolatedProduct,
  expectedState: string,
  now = Date.now()
): boolean {
  return consumePendingProductSignInRecord(authDir, product, expectedState, now) !== null
}

export function clearPendingProductSignIn(
  authDir: string,
  product: RayuIsolatedProduct,
  expectedState?: string
): void {
  const filePath = pendingProductSignInFilePath(authDir, product)
  try {
    if (expectedState) {
      const raw = fs.readFileSync(filePath, "utf8")
      const parsed = JSON.parse(raw) as Partial<PendingProductSignInRecord>
      if (parsed.state && parsed.state !== expectedState) {
        return
      }
    }
    fs.unlinkSync(filePath)
  } catch {
    // absent or unreadable
  }
}
