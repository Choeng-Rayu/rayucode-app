import fs from "node:fs"
import path from "node:path"
import {
  getRayuApiBase,
  getRayuWebBase,
  hardenOwnerOnlyDir,
  hardenOwnerOnlyFile,
  isSafeRayuBaseUrl,
} from "./rayu-product-auth.js"

export const POP_MESSAGE_TONES = [
  "info",
  "success",
  "warning",
  "danger",
] as const
export type PopMessageTone = (typeof POP_MESSAGE_TONES)[number]

export type PopMessageClientProduct = "desktop" | "vscode"

export interface RayuPopMessage {
  id: number
  title: string | null
  body: string
  tone: PopMessageTone
  ctaLabel: string | null
  ctaUrl: string | null
  imageUrl: string | null
  updatedAt: string | null
}

export interface PopMessagesSnapshot {
  active: RayuPopMessage[]
  unseen: RayuPopMessage[]
  seenIds: number[]
  fetchedAt: number
  webBase?: string
}

const MAX_SEEN_IDS = 200
const DEFAULT_TIMEOUT_MS = 6_000

function toPositiveSafeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return null
  }
  return value
}

function hasControlOrSpaceChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Mirrors `rayu-backend/src/pop-messages/pop-message-url.ts`:
 * allows only `https://...` with non-empty host OR a site-relative path
 * starting with a single `/`. Rejects backslashes, control chars/spaces,
 * protocol-relative `//`, `http:`, `javascript:`, `data:`, etc.
 */
export function isSafePopMessageUrl(url: string | null | undefined): boolean {
  if (typeof url !== "string") return false
  const candidate = url.trim()
  if (candidate.length === 0) return false
  if (candidate.includes("\\")) return false
  if (hasControlOrSpaceChar(candidate)) return false
  if (candidate.startsWith("//")) return false
  if (candidate.startsWith("/")) return true
  if (!/^https:\/\/[^/?#]+(?:[/?#].*)?$/i.test(candidate)) return false
  try {
    const parsed = new URL(candidate)
    return (
      parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

/**
 * Validate and resolve a pop-message URL for non-web products (Desktop / VS Code).
 * Site-relative paths like `/docs` resolve against `webBase` (default `https://rayucode.com`).
 * Returns `null` for any unsafe or unresolvable URL.
 */
export function resolvePopMessageUrl(
  raw: string | null | undefined,
  webBase = getRayuWebBase()
): string | null {
  if (!isSafePopMessageUrl(raw)) return null
  const candidate = (raw as string).trim()
  if (candidate.startsWith("/")) {
    const cleanBase = webBase.trim().replace(/\/+$/, "")
    if (!isSafeRayuBaseUrl(cleanBase)) return null
    try {
      const resolved = new URL(candidate, `${cleanBase}/`).toString()
      return isSafeRayuBaseUrl(resolved) ? resolved : null
    } catch {
      return null
    }
  }
  return candidate
}

export function resolveSeenPopMessagesPath(
  authDir: string,
  product: PopMessageClientProduct
): string {
  return path.join(authDir, `pop-messages-seen-${product}.json`)
}

export function normalizeSeenIds(ids: Iterable<unknown>): number[] {
  const seen = new Set<number>()
  for (const raw of ids) {
    const id = toPositiveSafeInt(raw)
    if (id === null) continue
    seen.delete(id)
    seen.add(id)
  }
  return Array.from(seen).slice(-MAX_SEEN_IDS)
}

export function readSeenPopMessageIds(
  authDir: string,
  product: PopMessageClientProduct
): number[] {
  const filePath = resolveSeenPopMessagesPath(authDir, product)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return normalizeSeenIds(parsed)
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as { seenIds?: unknown }).seenIds)
    ) {
      return normalizeSeenIds((parsed as { seenIds: unknown[] }).seenIds)
    }
    return []
  } catch {
    return []
  }
}

export function markPopMessageIdsSeen(
  authDir: string,
  product: PopMessageClientProduct,
  ids: readonly number[]
): number[] {
  const current = readSeenPopMessageIds(authDir, product)
  const merged = normalizeSeenIds([...current, ...ids])
  const filePath = resolveSeenPopMessagesPath(authDir, product)
  try {
    const dir = path.dirname(filePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    hardenOwnerOnlyDir(dir)
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    const payload = JSON.stringify(
      { seenIds: merged, updatedAt: new Date().toISOString() },
      null,
      2
    )
    fs.writeFileSync(tmpPath, `${payload}\n`, { mode: 0o600 })
    hardenOwnerOnlyFile(tmpPath)
    fs.renameSync(tmpPath, filePath)
    hardenOwnerOnlyFile(filePath)
  } catch {
    // Best-effort persistence: never disrupt the host app on read-only FS.
  }
  return merged
}

export function parsePopMessageItem(
  raw: unknown,
  webBase = getRayuWebBase()
): RayuPopMessage | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  const id = toPositiveSafeInt(r.id)
  if (id === null) return null
  if (typeof r.body !== "string" || r.body.trim().length === 0) return null
  const tone = (POP_MESSAGE_TONES as readonly string[]).includes(
    r.tone as string
  )
    ? (r.tone as PopMessageTone)
    : "info"
  const title =
    typeof r.title === "string" && r.title.trim().length > 0
      ? r.title.trim()
      : null
  const rawCtaLabel =
    typeof r.ctaLabel === "string" && r.ctaLabel.trim().length > 0
      ? r.ctaLabel.trim()
      : null
  const resolvedCtaUrl = resolvePopMessageUrl(
    typeof r.ctaUrl === "string" ? r.ctaUrl : null,
    webBase
  )
  const ctaLabel = rawCtaLabel && resolvedCtaUrl ? rawCtaLabel : null
  const ctaUrl = ctaLabel ? resolvedCtaUrl : null
  const imageUrl = resolvePopMessageUrl(
    typeof r.imageUrl === "string" ? r.imageUrl : null,
    webBase
  )
  const updatedAt =
    typeof r.updatedAt === "string" && r.updatedAt.trim().length > 0
      ? r.updatedAt.trim()
      : null

  return {
    id,
    title,
    body: r.body.trim(),
    tone,
    ctaLabel,
    ctaUrl,
    imageUrl,
    updatedAt,
  }
}

export interface FetchActivePopMessagesOptions {
  product: PopMessageClientProduct
  token?: string | null
  apiBase?: string
  webBase?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/**
 * Fetch active pop messages for a specific product surface.
 * Returns `null` when offline or on HTTP/network error so callers can preserve
 * their previous cached list without throwing or disturbing the UI.
 */
export async function fetchActivePopMessages(
  options: FetchActivePopMessagesOptions
): Promise<RayuPopMessage[] | null> {
  const {
    product,
    token = null,
    apiBase = getRayuApiBase(),
    webBase = getRayuWebBase(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
  } = options

  const cleanApiBase = apiBase.trim().replace(/\/+$/, "")
  if (!isSafeRayuBaseUrl(cleanApiBase)) return null

  const endpoint = `${cleanApiBase}/pop-messages/active?product=${encodeURIComponent(product)}`

  const requestOnce = async (bearer: string | null): Promise<Response> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "x-rayu-client": product,
      }
      if (bearer) {
        headers.Authorization = `Bearer ${bearer}`
      }
      return await fetchImpl(endpoint, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    let res = await requestOnce(token)
    if (res.status === 401 && token) {
      res = await requestOnce(null)
    }
    if (!res.ok) return null
    const data: unknown = await res.json()
    if (!Array.isArray(data)) return null
    return data
      .map((item) => parsePopMessageItem(item, webBase))
      .filter((item): item is RayuPopMessage => item !== null)
  } catch {
    return null
  }
}

export function computePopMessagesSnapshot(
  active: readonly RayuPopMessage[],
  seenIds: readonly number[],
  fetchedAt = Date.now(),
  webBase = getRayuWebBase()
): PopMessagesSnapshot {
  const normalizedSeen = normalizeSeenIds(seenIds)
  const seenSet = new Set(normalizedSeen)
  return {
    active: [...active],
    unseen: active.filter((item) => !seenSet.has(item.id)),
    seenIds: normalizedSeen,
    fetchedAt,
    webBase,
  }
}
