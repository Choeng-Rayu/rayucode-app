/**
 * RayuCode VS Code Extension Host — Real Rayu Cloud Auth Manager.
 *
 * Pure Node module (zero `vscode` imports) so it can be unit-tested directly
 * under `node --test` and reused by `harnessExtension.ts`, `featureRouters.ts`,
 * `workspacePanelManager.ts`, and `rayuAuthProvider.ts`.
 *
 * Matches Rust CLI (`crates/rayucode-base/src/rayu/`) and RayuCode Desktop
 * (`desktop/electron/auth-bridge.ts`) credential files & API endpoints 1:1:
 *   - OAuth session: `<resolveRayuAuthDir()>/rayu-auth.json` (`0600`), or
 *                    `<resolveRayuAuthDir()>/auth/vscode.json` once the engine
 *                    advertises `product_isolation` (VS Code's own sign-in)
 *   - API key:       `<resolveRayuAppConfigDir()>/rayu.env` (`0600`, `RAYU_API_KEY=...`)
 *   - Deep-link:     `${webBase}/vscode-login?state=<hex32>` -> `vscode://rayucode.rayucode/auth?code=...&state=...` -> `POST ${apiBase}/vscode/token`
 *   - Loopback:      `${webBase}/cli-login?port=<port>&state=<hex32>` -> `http://127.0.0.1:<port>/callback?code=...&state=...` -> `POST ${apiBase}/cli/token`
 *                    (with isolation: `&client=vscode` -> `POST ${apiBase}/vscode/token`)
 *   - Refresh:       `POST ${apiBase}/cli/refresh`
 *   - Live profile:  `GET ${apiBase}/me`, `GET ${gatewayBase}/v1/credits`
 *   - Pacing mode:   `PUT ${apiBase}/billing/limit-mode`
 */

import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { normalizeModelDiscountPercent } from "../../../electron/shared/model-presentation.js";
import {
  RAYU_API_KEY_STATE_FILE,
  RAYU_ENV_FILE,
  RAYU_KEY_PREFIX,
  RAYU_LOGIN_TIMEOUT_MS,
  RAYU_PRODUCT_AUTH_DIR,
  RAYU_REFRESH_SKEW_MS,
  buildCliLoginUrl,
  clearApiKeyFromEnvFiles as clearApiKeyFromEnvFilePaths,
  clearPendingProductSignIn,
  consumePendingProductSignInRecord,
  exchangeRayuAuthCode,
  getRayuApiBase,
  getRayuGatewayBase,
  getRayuWebBase,
  hardenOwnerOnlyDir,
  isSafeRayuBaseUrl,
  loopbackTokenEndpoint as resolveLoopbackTokenEndpoint,
  migratePreIsolationSession,
  normalizeRayuApiKeyInput,
  ownsProductSignIn,
  purgeRayuAccountCaches as purgeAccountCachesInDir,
  readConfiguredApiKey as readConfiguredApiKeyFromPaths,
  readRayuSessionFile,
  refreshRayuSessionToken,
  renderLoopbackAuthHtml,
  resolveLegacyXdgConfigDir,
  resolveRayuAppConfigDir,
  resolveRayuAuthDir,
  resolveRayuSessionFilePath,
  saveApiKeyToEnvFile as saveApiKeyInConfigDir,
  shouldClearSharedApiKeyOnSignOut,
  writePendingProductSignIn,
  writeRayuSessionFile,
} from "../../../electron/shared/rayu-product-auth.js";
import type {
  AccountStatusView,
  AccountUsageWindowView,
} from "../../shared/vscodeProtocol.js";

export {
  buildCliLoginUrl,
  getRayuApiBase,
  getRayuGatewayBase,
  getRayuWebBase,
  isSafeRayuBaseUrl,
  resolveRayuAppConfigDir,
  resolveRayuAuthDir,
};

const ENV_FILE = RAYU_ENV_FILE;
const KEY_PREFIX = RAYU_KEY_PREFIX;
const REFRESH_SKEW_MS = RAYU_REFRESH_SKEW_MS;
const LOGIN_TIMEOUT_MS = RAYU_LOGIN_TIMEOUT_MS;
const CREDITS_STALE_MS = 30_000;
const DETAILS_FAILURE_BACKOFF_MS = 30_000;
const MAX_DETAILS_FAILURE_BACKOFF_MS = 300_000;
const MODELS_STALE_MS = 30_000;
const WATCH_DEBOUNCE_MS = 250;
const SELF_WRITE_SUPPRESS_MS = 600;

function sessionUsersEqual(
  a: RayuSessionUser | undefined,
  b: RayuSessionUser | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    (a.email ?? null) === (b.email ?? null) &&
    (a.displayName ?? null) === (b.displayName ?? null) &&
    (a.avatarUrl ?? null) === (b.avatarUrl ?? null) &&
    (a.role ?? "user") === (b.role ?? "user")
  );
}

function parseRetryAfterMs(headers?: { get(name: string): string | null }): number | null {
  const raw = headers?.get("retry-after")?.trim();
  if (!raw) return null;
  const secs = Number.parseInt(raw, 10);
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(secs * 1000, MAX_DETAILS_FAILURE_BACKOFF_MS);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, MAX_DETAILS_FAILURE_BACKOFF_MS);
  }
  return null;
}

export type RayuSignInMode = "vscode" | "loopback";
export type RayuAuthMethod = "oauth" | "apiKey" | "none";

export interface RayuSessionUser {
  id: number | string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  role: string;
}

export interface StoredRayuSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: RayuSessionUser;
}

export interface RayuCloudCreditsSnapshot {
  plan: string;
  planName: string;
  creditsPerPeriod: number | null;
  usedCredits: number;
  remainingCredits: number | null;
  resetSeconds: number;
  periodEnd: string | null;
  topupBalance: number;
  topUpEnabled: boolean;
  creditsPerWeek: number | null;
  weekUsedCredits: number;
  weekResetSeconds: number;
  creditsPer5h: number | null;
  windowUsedCredits: number;
  windowResetSeconds: number;
  sessionWindowMinutes: number;
  limitMode: "gated" | "full_credits" | "unlimited" | null;
  fetchedAt: number;
}

export interface RayuCloudModelEntry {
  code: string;
  label?: string;
  description?: string;
  supportsEffort?: boolean;
  supportsFast?: boolean;
  discountPercent?: number;
  accessMode?: string;
  accessStatus?: string;
  requestUrl?: string;
  requiresPolicy?: boolean;
  policyVersion?: number;
  policyTitle?: string;
}

export interface RayuHostAuthDaemonBridge {
  notifyAuthChanged?(provider: string): Promise<void>;
  setApiKey?(provider: string, apiKey: string): Promise<void>;
  clearApiKey?(provider: string): Promise<void>;
  logoutProvider?(provider: string): Promise<void>;
}

export interface RayuHostAuthManagerOptions {
  daemonBridge?: RayuHostAuthDaemonBridge;
  /** Watch auth config directories for external CLI/Desktop login/logout changes. */
  watch?: boolean;
  /** Override sign-in timeout in milliseconds (useful in tests). */
  loginTimeoutMs?: number;
  /**
   * Whether the host editor handles the `vscode://rayucode.rayucode/auth`
   * protocol scheme (true for standard VS Code; false for Cursor, Windsurf,
   * VS Code Insiders, VSCodium, etc. so sign-in uses loopback automatically).
   */
  deepLinkSupported?: boolean;
}

interface PendingSignInState {
  mode: RayuSignInMode;
  state: string;
  authUrl: string;
  createdAt: number;
  tokenEndpoint: "/vscode/token" | "/cli/token";
  signInGeneration: number;
  server?: http.Server;
}

// ---------------------------------------------------------------------------
// Product Isolation & Path Resolution
// ---------------------------------------------------------------------------

/**
 * Whether VS Code keeps its own Rayu account sign-in. True once the connected
 * engine advertises `product_isolation`. Older engines read only the CLI's
 * `rayu-auth.json`, so the extension keeps sharing it with them.
 */
let productIsolation = false;

export function isRayuProductIsolation(): boolean {
  return productIsolation;
}

export function hasIsolatedVscodeSession(): boolean {
  try {
    return fs.existsSync(
      resolveRayuSessionFilePath(resolveRayuAuthDir(), "vscode", true),
    );
  } catch {
    return false;
  }
}

/**
 * Whether an engine with these capabilities keeps VS Code's own sign-in:
 * it supports product isolation and runs as the `vscode` product.
 */
export function ownsVscodeSignIn(capabilities: readonly string[]): boolean {
  return ownsProductSignIn(capabilities, "vscode");
}

function getSessionFilePath(): string {
  return resolveRayuSessionFilePath(
    resolveRayuAuthDir(),
    "vscode",
    productIsolation,
  );
}

function getAllApiKeyEnvPaths(): string[] {
  const paths = new Set<string>([
    path.join(resolveRayuAppConfigDir(), ENV_FILE),
    path.join(resolveLegacyXdgConfigDir(), ENV_FILE),
    path.join(resolveRayuAuthDir(), ENV_FILE),
  ]);
  return [...paths];
}

// ---------------------------------------------------------------------------
// URL Builders & Callback Parsers
// ---------------------------------------------------------------------------

export function buildVscodeLoginUrl(webBaseUrl: string, state: string): string {
  const url = new URL(`${webBaseUrl.replace(/\/+$/, "")}/vscode-login`);
  url.searchParams.set("state", state);
  return url.toString();
}

/** Token endpoint that redeems a loopback sign-in code. */
function loopbackTokenEndpoint(): "/vscode/token" | "/cli/token" {
  return resolveLoopbackTokenEndpoint("vscode", productIsolation);
}

export interface ParsedAuthCallback {
  code: string;
  state: string;
  mode: RayuSignInMode | null;
}

export function parseAuthCallbackUrl(input: string): ParsedAuthCallback {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Callback URL is empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    parsed = new URL(
      `http://127.0.0.1${trimmed.startsWith("/") ? "" : "/"}${trimmed}`,
    );
  }

  const code = parsed.searchParams.get("code")?.trim() ?? "";
  const state = parsed.searchParams.get("state")?.trim() ?? "";
  if (!code) {
    throw new Error("Callback URL does not contain an authorization code.");
  }
  if (!state) {
    throw new Error("Callback URL does not contain a state parameter.");
  }

  const protocol = parsed.protocol.toLowerCase();
  const normalizedPath = parsed.pathname.replace(/\/+$/, "").toLowerCase();

  let mode: RayuSignInMode | null = null;
  if (
    protocol === "vscode:" ||
    protocol === "vscode-insiders:" ||
    protocol === "cursor:" ||
    protocol === "vscodium:" ||
    protocol === "windsurf:" ||
    normalizedPath === "/auth"
  ) {
    mode = "vscode";
  } else if (
    (protocol === "http:" || protocol === "https:") &&
    (normalizedPath === "/callback" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]")
  ) {
    mode = "loopback";
  }

  return { code, state, mode };
}

// ---------------------------------------------------------------------------
// Formatting & Plan Ladder
// ---------------------------------------------------------------------------

function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0m";
  const totalMins = Math.max(1, Math.round(seconds / 60));
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function readNum(rec: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return null;
}

function readStr(rec: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function parseCreditsPayload(raw: unknown): RayuCloudCreditsSnapshot | null {
  const r = asRecord(raw);
  if (Object.keys(r).length === 0) return null;

  const plan = readStr(r, "plan", "planCode", "plan_code") ?? "free";
  const planName = readStr(r, "planName", "plan_name") ?? plan;
  const rawLimitMode = readStr(r, "limitMode", "limit_mode")?.toLowerCase();
  const limitMode: RayuCloudCreditsSnapshot["limitMode"] =
    rawLimitMode === "gated"
      ? "gated"
      : rawLimitMode === "full_credits"
        ? "full_credits"
        : rawLimitMode === "unlimited"
          ? "unlimited"
          : null;

  return {
    plan,
    planName,
    creditsPerPeriod: readNum(r, "creditsPerPeriod", "credits_per_period"),
    usedCredits: readNum(r, "usedCredits", "used_credits") ?? 0,
    remainingCredits: readNum(r, "remainingCredits", "remaining_credits"),
    resetSeconds: readNum(r, "resetSeconds", "reset_seconds") ?? 0,
    periodEnd: readStr(r, "periodEnd", "period_end"),
    topupBalance: readNum(r, "topupBalance", "topup_balance", "topUpBalance") ?? 0,
    topUpEnabled: Boolean(r.topUpEnabled ?? r.top_up_enabled ?? false),
    creditsPerWeek: readNum(r, "creditsPerWeek", "credits_per_week"),
    weekUsedCredits: readNum(r, "weekUsedCredits", "week_used_credits") ?? 0,
    weekResetSeconds: readNum(r, "weekResetSeconds", "week_reset_seconds") ?? 0,
    creditsPer5h: readNum(r, "creditsPer5h", "credits_per_5h"),
    windowUsedCredits: readNum(r, "windowUsedCredits", "window_used_credits") ?? 0,
    windowResetSeconds:
      readNum(r, "windowResetSeconds", "window_reset_seconds") ?? 0,
    sessionWindowMinutes:
      readNum(r, "sessionWindowMinutes", "session_window_minutes") ?? 300,
    limitMode,
    fetchedAt: Date.now(),
  };
}

const LOCKED_HOSTED_ACCESS_STATUSES = new Set([
  "request_required",
  "request_pending",
  "request_rejected",
  "policy_acceptance_required",
  "permission_required",
  "denied",
]);

export function parseHostedModelsPayload(
  raw: unknown,
  webBase = getRayuWebBase(),
): RayuCloudModelEntry[] {
  const candidates: unknown[][] = [];
  let allowedCodeSet: Set<string> | null = null;
  if (Array.isArray(raw)) {
    candidates.push(raw);
  } else {
    const r = asRecord(raw);
    const hasHostedModels = Array.isArray(r.hostedModels);
    const hasAllowedModels = Array.isArray(r.allowedModels);
    if (hasHostedModels && hasAllowedModels) {
      allowedCodeSet = new Set<string>();
      for (const item of r.allowedModels as unknown[]) {
        const rawCode =
          typeof item === "string"
            ? item.trim()
            : readStr(asRecord(item), "code", "model", "id");
        const bare = rawCode?.replace(/^rayu:/i, "").trim();
        if (bare) allowedCodeSet.add(bare);
      }
    }
    if (hasHostedModels) candidates.push(r.hostedModels as unknown[]);
    if (hasAllowedModels) candidates.push(r.allowedModels as unknown[]);
    if (Array.isArray(r.models)) candidates.push(r.models);
    if (Array.isArray(r.data)) candidates.push(r.data);
  }

  for (const list of candidates) {
    const seen = new Set<string>();
    const entries: RayuCloudModelEntry[] = [];
    for (const item of list) {
      if (typeof item === "string") {
        const bare = item.trim().replace(/^rayu:/i, "").trim();
        if (!bare || seen.has(bare)) continue;
        seen.add(bare);
        if (allowedCodeSet) {
          if (allowedCodeSet.has(bare)) {
            entries.push({ code: bare, accessStatus: "allowed" });
          } else {
            entries.push({
              code: bare,
              accessStatus: "permission_required",
              requestUrl: `${webBase.replace(/\/+$/, "")}/dashboard/models/request/${encodeURIComponent(bare)}`,
            });
          }
        } else {
          entries.push({ code: bare });
        }
        continue;
      }
      const obj = asRecord(item);
      const rawCode = readStr(obj, "code", "model", "id");
      if (!rawCode) continue;
      const bare = rawCode.replace(/^rayu:/i, "").trim();
      if (!bare || seen.has(bare)) continue;
      seen.add(bare);

      const label = readStr(obj, "label", "name") ?? undefined;
      const description = readStr(obj, "description") ?? undefined;
      const supportsEffort =
        typeof obj.supportsEffort === "boolean"
          ? obj.supportsEffort
          : typeof obj.supports_effort === "boolean"
            ? obj.supports_effort
            : typeof obj.supportsReasoning === "boolean"
              ? obj.supportsReasoning
              : typeof obj.supports_reasoning === "boolean"
                ? obj.supports_reasoning
                : undefined;
      const supportsFast =
        typeof obj.supportsFast === "boolean"
          ? obj.supportsFast
          : typeof obj.supports_fast === "boolean"
            ? obj.supports_fast
            : undefined;
      const accessMode = readStr(obj, "accessMode", "access_mode") ?? undefined;
      const rawAccessStatus = readStr(obj, "accessStatus", "access_status") ?? undefined;
      const hasNonAllowedStatus = Boolean(
        rawAccessStatus && rawAccessStatus.toLowerCase() !== "allowed",
      );
      const accessStatus = allowedCodeSet
        ? !allowedCodeSet.has(bare) && !hasNonAllowedStatus
          ? "permission_required"
          : allowedCodeSet.has(bare) && rawAccessStatus === undefined
            ? "allowed"
            : rawAccessStatus
        : rawAccessStatus;
      const rawRequestUrl = readStr(obj, "requestUrl", "request_url") ?? undefined;
      const requestUrl =
        rawRequestUrl ??
        (accessStatus && LOCKED_HOSTED_ACCESS_STATUSES.has(accessStatus)
          ? `${webBase.replace(/\/+$/, "")}/dashboard/models/request/${encodeURIComponent(bare)}`
          : undefined);
      const requiresPolicy =
        typeof obj.requiresPolicy === "boolean"
          ? obj.requiresPolicy
          : typeof obj.requires_policy === "boolean"
            ? obj.requires_policy
            : undefined;
      const rawPolicyVersion =
        typeof obj.policyVersion === "number"
          ? obj.policyVersion
          : typeof obj.policy_version === "number"
            ? obj.policy_version
            : undefined;
      const policyVersion =
        rawPolicyVersion !== undefined &&
        Number.isInteger(rawPolicyVersion) &&
        rawPolicyVersion > 0
          ? rawPolicyVersion
          : undefined;
      const policyTitle = readStr(obj, "policyTitle", "policy_title") ?? undefined;
      const discountPercent = normalizeModelDiscountPercent(
        obj.discountPercent ?? obj.discount_percent,
      );

      entries.push({
        code: bare,
        ...(label !== undefined ? { label } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(supportsEffort !== undefined ? { supportsEffort } : {}),
        ...(supportsFast !== undefined ? { supportsFast } : {}),
        ...(discountPercent !== undefined ? { discountPercent } : {}),
        ...(accessMode !== undefined ? { accessMode } : {}),
        ...(accessStatus !== undefined ? { accessStatus } : {}),
        ...(requestUrl !== undefined ? { requestUrl } : {}),
        ...(requiresPolicy !== undefined ? { requiresPolicy } : {}),
        ...(policyVersion !== undefined ? { policyVersion } : {}),
        ...(policyTitle !== undefined ? { policyTitle } : {}),
      });
    }
    if (entries.length > 0) {
      return entries;
    }
  }

  return [];
}

function buildUsageWindows(
  credits: RayuCloudCreditsSnapshot | null,
): AccountUsageWindowView[] {
  if (!credits) return [];
  const windows: AccountUsageWindowView[] = [];

  if (credits.creditsPer5h !== null && credits.creditsPer5h > 0) {
    const usedPct = Math.min(
      100,
      Math.max(0, Math.round((credits.windowUsedCredits / credits.creditsPer5h) * 100)),
    );
    const hours = Math.max(1, Math.round(credits.sessionWindowMinutes / 60));
    windows.push({
      label: `${hours}h session window`,
      usedPercent: usedPct,
      remainingPercent: Math.max(0, 100 - usedPct),
      resetCountdown:
        credits.windowResetSeconds > 0
          ? formatCountdown(credits.windowResetSeconds)
          : undefined,
    });
  }

  if (credits.creditsPerWeek !== null && credits.creditsPerWeek > 0) {
    const usedPct = Math.min(
      100,
      Math.max(0, Math.round((credits.weekUsedCredits / credits.creditsPerWeek) * 100)),
    );
    windows.push({
      label: "Weekly limit",
      usedPercent: usedPct,
      remainingPercent: Math.max(0, 100 - usedPct),
      resetCountdown:
        credits.weekResetSeconds > 0
          ? formatCountdown(credits.weekResetSeconds)
          : undefined,
    });
  }

  if (credits.creditsPerPeriod !== null && credits.creditsPerPeriod > 0) {
    const usedPct = Math.min(
      100,
      Math.max(0, Math.round((credits.usedCredits / credits.creditsPerPeriod) * 100)),
    );
    windows.push({
      label: "Monthly allowance",
      usedPercent: usedPct,
      remainingPercent: Math.max(0, 100 - usedPct),
      resetsAt: credits.periodEnd ?? undefined,
      resetCountdown:
        credits.resetSeconds > 0
          ? formatCountdown(credits.resetSeconds)
          : undefined,
    });
  }

  return windows;
}

export function buildRayuPlanLadder(
  signedIn: boolean,
  planCode?: string,
  planName?: string,
): NonNullable<AccountStatusView["planLadder"]> {
  const normalized = (planCode ?? planName ?? "")
    .toLowerCase()
    .replace(/^rayu[\s_-]*/, "")
    .replace(/[\s-]+/g, "_")
    .trim();

  const matches = (id: string): boolean => {
    if (!signedIn) return id === "free";
    if (!normalized) return false;
    if (normalized === id) return true;
    if (id === "team_max") return normalized.includes("team") && normalized.includes("max");
    if (id === "team_plus") return normalized.includes("team") && normalized.includes("plus");
    if (id === "team") return normalized === "team" || normalized === "team_starter";
    if (id === "max") return normalized === "max" && !normalized.includes("team");
    if (id === "plus") return normalized === "plus" && !normalized.includes("team");
    if (id === "pro") return normalized === "pro";
    if (id === "free") return normalized === "free";
    return false;
  };

  return [
    {
      id: "free",
      name: "Free",
      priceLabel: "$0",
      current: matches("free"),
      highlights: ["Starter Rayu access", "Full CLI & VS Code tools"],
    },
    {
      id: "pro",
      name: "Pro",
      priceLabel: "$10/mo",
      current: matches("pro"),
      highlights: ["Rayu Gateway credits", "Fast hosted coding models"],
    },
    {
      id: "plus",
      name: "Plus",
      priceLabel: "$20/mo",
      current: matches("plus"),
      highlights: ["Higher monthly quota", "Priority Rayu Gateway routing"],
    },
    {
      id: "max",
      name: "Max",
      priceLabel: "$50/mo",
      current: matches("max"),
      highlights: ["Heavy Swarm & Overnight runs", "Highest personal credit pool"],
    },
    {
      id: "team",
      name: "Team",
      priceLabel: "$10/mo",
      current: matches("team"),
      highlights: ["Shared team workspace", "Centralized billing & seats"],
    },
    {
      id: "team_plus",
      name: "Team Plus",
      priceLabel: "$29/mo",
      current: matches("team_plus"),
      highlights: ["Expanded team quota", "Team API access & controls"],
    },
    {
      id: "team_max",
      name: "Team Max",
      priceLabel: "$79/mo",
      current: matches("team_max"),
      highlights: ["Maximum team capacity", "Enterprise-grade Swarm scale"],
    },
  ];
}

// ---------------------------------------------------------------------------
// File Persistence Helpers (0600 Owner-Only)
// ---------------------------------------------------------------------------

const DEFAULT_SESSION_USER: RayuSessionUser = {
  id: 0,
  email: null,
  displayName: null,
  avatarUrl: null,
  role: "user",
};

function readStoredSession(): StoredRayuSession | null {
  return readRayuSessionFile<RayuSessionUser>(
    getSessionFilePath(),
    DEFAULT_SESSION_USER,
  );
}

function readConfiguredApiKey(): string | null {
  return readConfiguredApiKeyFromPaths(getAllApiKeyEnvPaths());
}

function saveApiKeyToEnvFile(key: string): string {
  return saveApiKeyInConfigDir(resolveRayuAppConfigDir(), key);
}

function clearApiKeyFromEnvFiles(): void {
  clearApiKeyFromEnvFilePaths(getAllApiKeyEnvPaths());
}

function purgeRayuAccountCaches(keepApiKeyState = false): void {
  purgeAccountCachesInDir(resolveRayuAuthDir(), keepApiKeyState);
}

// ---------------------------------------------------------------------------
// RayuHostAuthManager
// ---------------------------------------------------------------------------

export class RayuHostAuthManager extends EventEmitter {
  private readonly daemonBridge?: RayuHostAuthDaemonBridge;
  private readonly loginTimeoutMs: number;
  private readonly deepLinkSupported: boolean;
  private pendingSignIn: PendingSignInState | null = null;
  private loginTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshInFlight: Promise<string | null> | null = null;
  private refreshDetailsInFlight: Promise<AccountStatusView> | null = null;
  private nextAllowedDetailsRefreshAt = 0;
  private lastObservedAuthFingerprint: string | null = null;
  private authGeneration = 0;
  private signInGeneration = 0;
  private preIsolationSignIn: {
    session: StoredRayuSession;
    cliHadPriorSession: boolean;
  } | null = null;
  private cachedCredits: RayuCloudCreditsSnapshot | null = null;
  private hostedCatalog:
    | {
        key: string;
        models: RayuCloudModelEntry[];
        fetchedAt: number;
        stale: boolean;
        source?: "entitlements" | "gateway";
      }
    | undefined;
  private hostedCatalogRequest = 0;
  private hostedCatalogInFlight = new Map<
    string,
    Promise<{
      models: RayuCloudModelEntry[];
      status: "fresh" | "cached" | "stale" | "failed" | "unavailable";
      source?: "entitlements" | "gateway";
    }>
  >();
  private lastError: string | null = null;
  private watchers: fs.FSWatcher[] = [];
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSelfWriteAt = 0;
  private disposed = false;

  constructor(options: RayuHostAuthManagerOptions = {}) {
    super();
    this.daemonBridge = options.daemonBridge;
    this.loginTimeoutMs = options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
    this.deepLinkSupported = options.deepLinkSupported ?? true;
    if (options.watch) {
      this.startWatching();
    }
  }

  /**
   * Switch between VS Code's own sign-in (`auth/vscode.json`) and the shared
   * CLI file. Call with the connected engine's `product_isolation` support.
   */
  setProductIsolation(enabled: boolean): boolean {
    if (productIsolation === enabled) return false;
    productIsolation = enabled;
    this.authGeneration += 1;
    this.refreshInFlight = null;
    this.refreshDetailsInFlight = null;
    this.nextAllowedDetailsRefreshAt = 0;
    this.lastObservedAuthFingerprint = null;
    this.lastError = null;
    this.cachedCredits = null;
    this.resetHostedCatalogState();
    if (enabled && this.preIsolationSignIn) {
      const pending = this.preIsolationSignIn;
      this.preIsolationSignIn = null;
      migratePreIsolationSession({
        authDir: resolveRayuAuthDir(),
        product: "vscode",
        session: pending.session,
        cliHadPriorSession: pending.cliHadPriorSession,
        fallbackUser: DEFAULT_SESSION_USER,
        onBeforeWrite: () => this.markSelfWrite(),
      });
    } else if (!enabled) {
      this.preIsolationSignIn = null;
    }
    // Keep any active browser sign-in session (deep-link state or loopback
    // server) alive across daemon startup isolation transitions so the callback
    // never fails with "No active Rayu sign-in session" or connection refused.
    if (this.watchers.length > 0) {
      this.stopWatching();
      this.startWatching();
    }
    this.emitAuthChanged();
    return true;
  }

  private markSelfWrite(): void {
    this.lastSelfWriteAt = Date.now();
  }

  private resolveCurrentAuth(): {
    method: RayuAuthMethod;
    session: StoredRayuSession | null;
    apiKey: string | null;
  } {
    const session = readStoredSession();
    const hasOAuth = Boolean(
      session?.accessToken &&
        (Date.now() < session.expiresAt - REFRESH_SKEW_MS ||
          Boolean(session.refreshToken)),
    );
    if (hasOAuth && session) {
      return { method: "oauth", session, apiKey: null };
    }
    const apiKey = readConfiguredApiKey();
    if (apiKey) {
      return { method: "apiKey", session: null, apiKey };
    }
    return { method: "none", session: null, apiKey: null };
  }

  /**
   * Synchronous token-free snapshot safe for immediate `host.init`,
   * `RayuAuthProvider`, and `rayucode.account.changed` broadcasts.
   */
  getAccountStatusSnapshot(): AccountStatusView {
    const { method, session } = this.resolveCurrentAuth();
    const signedIn = method !== "none";
    const credits = signedIn ? this.cachedCredits : null;
    const windows = buildUsageWindows(credits);
    const planLadder = buildRayuPlanLadder(
      signedIn,
      credits?.plan,
      credits?.planName,
    );

    const user = method === "oauth" ? session?.user ?? null : null;
    const displayName =
      user?.displayName?.trim() ||
      (method === "apiKey" ? "Rayu API Key" : undefined);
    const email = user?.email?.trim() || undefined;
    const avatarUrl = user?.avatarUrl?.trim() || undefined;
    const userId =
      user && user.id !== undefined && user.id !== null && String(user.id) !== "0"
        ? String(user.id)
        : undefined;
    const role = user?.role?.trim() || undefined;

    const bypassPacing =
      credits?.limitMode === "full_credits" || credits?.limitMode === "unlimited"
        ? true
        : credits?.limitMode === "gated"
          ? false
          : undefined;

    return {
      signedIn,
      authMethod: method,
      signingIn: Boolean(this.pendingSignIn),
      pendingAuthUrl: this.pendingSignIn?.authUrl ?? null,
      pendingMode: this.pendingSignIn?.mode ?? null,
      webBase: getRayuWebBase(),
      error: this.lastError,
      ...(userId ? { userId } : {}),
      ...(role ? { role } : {}),
      ...(displayName ? { displayName } : {}),
      ...(email ? { email } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(credits?.planName ? { planName: credits.planName } : {}),
      ...(credits?.remainingCredits !== null &&
      credits?.remainingCredits !== undefined
        ? { creditsRemaining: credits.remainingCredits }
        : {}),
      ...(credits?.creditsPerPeriod !== null &&
      credits?.creditsPerPeriod !== undefined
        ? { creditsPerPeriod: credits.creditsPerPeriod }
        : {}),
      ...(credits ? { usedCredits: credits.usedCredits } : {}),
      ...(credits ? { topUpBalance: credits.topupBalance } : {}),
      ...(credits ? { topUpEnabled: credits.topUpEnabled } : {}),
      ...(credits && credits.resetSeconds > 0
        ? { resetSeconds: credits.resetSeconds }
        : {}),
      ...(credits?.periodEnd ? { periodEnd: credits.periodEnd } : {}),
      ...(bypassPacing !== undefined ? { bypassPacing } : {}),
      windows,
      planLadder,
    };
  }

  private emitAuthChanged(): AccountStatusView {
    const snapshot = this.getAccountStatusSnapshot();
    this.emit("authChanged", snapshot);
    return snapshot;
  }

  private async notifyDaemonAuthChangedBestEffort(): Promise<void> {
    try {
      await this.daemonBridge?.notifyAuthChanged?.("rayu");
    } catch {
      // daemon may be offline
    }
  }

  // -------------------------------------------------------------------------
  // Token Management & Refresh
  // -------------------------------------------------------------------------

  async getValidAccessToken(): Promise<string | null> {
    const session = readStoredSession();
    if (!session?.accessToken) return null;
    if (Date.now() < session.expiresAt - REFRESH_SKEW_MS) {
      return session.accessToken;
    }
    const refreshed = await this.refreshAccessToken(session.accessToken);
    if (refreshed) return refreshed;
    // If proactive refresh failed transiently (429/5xx/network), the session
    // file is preserved. Reuse the still-unexpired access token instead of
    // reporting missing credentials.
    const latest = readStoredSession();
    if (latest?.accessToken && Date.now() < latest.expiresAt) {
      return latest.accessToken;
    }
    return null;
  }

  async refreshAccessToken(staleToken?: string): Promise<string | null> {
    if (this.refreshInFlight) return this.refreshInFlight;

    const gen = this.authGeneration;
    const isolated = productIsolation;
    const targetPath = getSessionFilePath();
    const run = refreshRayuSessionToken<RayuSessionUser>({
      apiBase: getRayuApiBase(),
      clientProduct: "vscode",
      sessionFilePath: targetPath,
      isolated,
      fallbackUser: DEFAULT_SESSION_USER,
      staleToken,
      isStillCurrent: () => this.authGeneration === gen,
      onBeforeWrite: () => this.markSelfWrite(),
    }).finally(() => {
      this.recordObservedAuthFiles();
      if (this.refreshInFlight === run) {
        this.refreshInFlight = null;
      }
    });

    this.refreshInFlight = run;
    return run;
  }

  private async getGatewayCredential(): Promise<{
    token: string;
    isOAuth: boolean;
  } | null> {
    const jwt = await this.getValidAccessToken();
    if (jwt) return { token: jwt, isOAuth: true };
    const apiKey = readConfiguredApiKey();
    if (apiKey) return { token: apiKey, isOAuth: false };
    return null;
  }

  async getPopMessageCredential(): Promise<string | null> {
    const cred = await this.getGatewayCredential();
    return cred?.token ?? null;
  }

  // -------------------------------------------------------------------------
  // Live Account Status, Credits & Entitled Models
  // -------------------------------------------------------------------------

  private async fetchHostedModelsWithCredential(cred: {
    token: string;
    isOAuth: boolean;
  }): Promise<{
    models: RayuCloudModelEntry[];
    source: "entitlements" | "gateway";
  } | null> {
    const fetchAndParse = async (url: string): Promise<RayuCloudModelEntry[] | null> => {
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${cred.token}` },
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return null;
        const raw: unknown = await res.json();
        const record = asRecord(raw);
        const lists = [raw, record.hostedModels, record.allowedModels, record.models, record.data].filter(Array.isArray);
        const models = parseHostedModelsPayload(raw);
        return models.length > 0 || (lists.length > 0 && lists.every((list) => list.length === 0)) ? models : null;
      } catch {
        return null;
      }
    };
    if (cred.isOAuth) {
      const entitlements = await fetchAndParse(`${getRayuApiBase()}/me/entitlements`);
      if (entitlements?.length) return { models: entitlements, source: "entitlements" };
    }
    const gatewayModels = await fetchAndParse(`${getRayuGatewayBase()}/v1/models`);
    return gatewayModels !== null ? { models: gatewayModels, source: "gateway" } : null;
  }

  private hostedCatalogKey(): string | undefined {
    const auth = this.resolveCurrentAuth();
    if (auth.method === "none") return undefined;
    const rawUserId = auth.session?.user?.id;
    const validUserId =
      rawUserId !== undefined &&
      rawUserId !== null &&
      String(rawUserId).trim() !== "" &&
      String(rawUserId) !== "0"
        ? String(rawUserId)
        : undefined;
    const identity =
      auth.method === "oauth"
        ? (validUserId ??
          auth.session?.user?.email?.trim() ??
          auth.session?.refreshToken ??
          auth.session?.accessToken ??
          "")
        : (auth.apiKey ?? "");
    const fingerprint = createHash("sha256").update(identity).digest("hex");
    return JSON.stringify([getRayuApiBase(), getRayuGatewayBase(), auth.method, fingerprint]);
  }

  private resetHostedCatalogState(): void {
    this.hostedCatalog = undefined;
    this.hostedCatalogRequest += 1;
    this.hostedCatalogInFlight.clear();
  }

  getCachedHostedModels(): RayuCloudModelEntry[] {
    const cached = this.hostedCatalog;
    return cached && cached.key === this.hostedCatalogKey() ? [...cached.models] : [];
  }

  async getHostedModelCatalog(forceRefresh = false): Promise<{
    models: RayuCloudModelEntry[];
    status: "fresh" | "cached" | "stale" | "failed" | "unavailable";
    source?: "entitlements" | "gateway";
  }> {
    const key = this.hostedCatalogKey();
    if (!key) return { models: [], status: "unavailable" };
    const inFlightForced = this.hostedCatalogInFlight.get(`${key}::true`);
    if (inFlightForced) {
      return inFlightForced.then((res) => ({ ...res, models: [...res.models] }));
    }
    const cached = this.hostedCatalog?.key === key ? this.hostedCatalog : undefined;
    if (!forceRefresh && cached && !cached.stale && Date.now() - cached.fetchedAt < MODELS_STALE_MS) {
      return {
        models: [...cached.models],
        status: "cached",
        ...(cached.source ? { source: cached.source } : {}),
      };
    }

    const inFlightKey = `${key}::${forceRefresh}`;
    const existing = this.hostedCatalogInFlight.get(inFlightKey);
    if (existing) {
      return existing.then((res) => ({ ...res, models: [...res.models] }));
    }

    const request = ++this.hostedCatalogRequest;
    const run = (async (): Promise<{
      models: RayuCloudModelEntry[];
      status: "fresh" | "cached" | "stale" | "failed" | "unavailable";
      source?: "entitlements" | "gateway";
    }> => {
      const auth = this.resolveCurrentAuth();
      const credential = await this.getGatewayCredential();
      const fetched =
        credential && credential.isOAuth === (auth.method === "oauth")
          ? await this.fetchHostedModelsWithCredential(credential)
          : null;

      if (key !== this.hostedCatalogKey()) {
        return { models: [], status: "unavailable" };
      }
      if (request !== this.hostedCatalogRequest) {
        const current = this.hostedCatalog?.key === key ? this.hostedCatalog : undefined;
        if (current) {
          return {
            models: [...current.models],
            status: current.stale ? "stale" : "cached",
            ...(current.source ? { source: current.source } : {}),
          };
        }
        return { models: [], status: "failed" };
      }
      if (fetched !== null) {
        this.hostedCatalog = {
          key,
          models: fetched.models,
          fetchedAt: Date.now(),
          stale: false,
          source: fetched.source,
        };
        return {
          models: [...fetched.models],
          status: "fresh",
          source: fetched.source,
        };
      }
      const fallbackCached = this.hostedCatalog?.key === key ? this.hostedCatalog : cached;
      if (fallbackCached) {
        this.hostedCatalog = { ...fallbackCached, stale: true };
        return {
          models: [...fallbackCached.models],
          status: "stale",
          ...(fallbackCached.source ? { source: fallbackCached.source } : {}),
        };
      }
      return { models: [], status: "failed" };
    })().finally(() => {
      if (this.hostedCatalogInFlight.get(inFlightKey) === run) {
        this.hostedCatalogInFlight.delete(inFlightKey);
      }
    });

    this.hostedCatalogInFlight.set(inFlightKey, run);
    return run.then((res) => ({ ...res, models: [...res.models] }));
  }

  async fetchHostedModels(forceRefresh = false): Promise<RayuCloudModelEntry[]> {
    return (await this.getHostedModelCatalog(forceRefresh)).models;
  }

  async getAccountStatus(forceRefresh = false): Promise<AccountStatusView> {
    const { method } = this.resolveCurrentAuth();
    if (method === "none") {
      this.cachedCredits = null;
      this.resetHostedCatalogState();
      return this.getAccountStatusSnapshot();
    }

    const isStale =
      !this.cachedCredits ||
      Date.now() - this.cachedCredits.fetchedAt > CREDITS_STALE_MS;
    if (!forceRefresh && !isStale) {
      return this.getAccountStatusSnapshot();
    }
    if (!forceRefresh && Date.now() < this.nextAllowedDetailsRefreshAt) {
      return this.getAccountStatusSnapshot();
    }

    return this.refreshAccountDetails();
  }

  async refreshAccountDetails(): Promise<AccountStatusView> {
    if (this.refreshDetailsInFlight) {
      return this.refreshDetailsInFlight;
    }
    const gen = this.authGeneration;
    const run = this.runRefreshAccountDetails(gen).finally(() => {
      if (this.refreshDetailsInFlight === run) {
        this.refreshDetailsInFlight = null;
      }
    });
    this.refreshDetailsInFlight = run;
    return run;
  }

  private async runRefreshAccountDetails(gen: number): Promise<AccountStatusView> {
    const isolated = productIsolation;
    const targetPath = getSessionFilePath();
    this.lastError = null;
    const cred = await this.getGatewayCredential();
    if (this.authGeneration !== gen) return this.getAccountStatusSnapshot();
    if (!cred) {
      if (this.resolveCurrentAuth().method === "none") this.cachedCredits = null;
      await this.getHostedModelCatalog(true);
      if (this.authGeneration !== gen) return this.getAccountStatusSnapshot();
      return this.emitAuthChanged();
    }

    const [meResult, creditsResult] = await Promise.allSettled([
      cred.isOAuth
        ? fetch(`${getRayuApiBase()}/me`, {
            headers: { Authorization: `Bearer ${cred.token}` },
            redirect: "manual",
          })
        : Promise.resolve(null),
      fetch(`${getRayuGatewayBase()}/v1/credits`, {
        headers: { Authorization: `Bearer ${cred.token}` },
        redirect: "manual",
      }),
      this.getHostedModelCatalog(true),
    ]);
    if (this.authGeneration !== gen) return this.getAccountStatusSnapshot();

    let retryAfterMs: number | null = null;
    let meRateLimited = false;
    if (meResult.status === "fulfilled" && meResult.value) {
      if (meResult.value.ok) {
        try {
          const body = (await meResult.value.json()) as {
            user?: RayuSessionUser;
          };
          if (this.authGeneration !== gen) return this.getAccountStatusSnapshot();
          const existing = readRayuSessionFile<RayuSessionUser>(
            targetPath,
            DEFAULT_SESSION_USER,
          );
          if (body.user && existing && !sessionUsersEqual(existing.user, body.user)) {
            this.markSelfWrite();
            writeRayuSessionFile(
              targetPath,
              { ...existing, user: body.user },
              isolated,
            );
            this.recordObservedAuthFiles();
          }
        } catch {
          // retain stored user
        }
      } else if (meResult.value.status === 429) {
        meRateLimited = true;
        retryAfterMs = parseRetryAfterMs(meResult.value.headers);
      }
    }

    let creditsSucceeded = false;
    if (creditsResult.status === "fulfilled" && creditsResult.value.ok) {
      try {
        const raw = await creditsResult.value.json();
        if (this.authGeneration !== gen) return this.getAccountStatusSnapshot();
        const parsed = parseCreditsPayload(raw);
        if (parsed) {
          this.cachedCredits = parsed;
          creditsSucceeded = true;
        }
      } catch {
        // retain last good credits
      }
    } else if (creditsResult.status === "fulfilled") {
      const parsedRetry = parseRetryAfterMs(creditsResult.value.headers);
      if (parsedRetry !== null) {
        retryAfterMs = Math.max(retryAfterMs ?? 0, parsedRetry);
      }
    }

    if (creditsSucceeded && !meRateLimited) {
      this.nextAllowedDetailsRefreshAt = 0;
    } else if (!creditsSucceeded || meRateLimited) {
      const backoffMs = Math.min(
        Math.max(DETAILS_FAILURE_BACKOFF_MS, retryAfterMs ?? DETAILS_FAILURE_BACKOFF_MS),
        MAX_DETAILS_FAILURE_BACKOFF_MS,
      );
      this.nextAllowedDetailsRefreshAt = Date.now() + backoffMs;
    }

    if (this.authGeneration !== gen) return this.getAccountStatusSnapshot();
    return this.emitAuthChanged();
  }

  // -------------------------------------------------------------------------
  // Browser OAuth Sign-In (VS Code Deep-Link + Loopback Fallback)
  // -------------------------------------------------------------------------

  private cleanupPendingSignIn(options?: { keepSharedPendingFile?: boolean }): void {
    this.signInGeneration += 1;
    if (this.loginTimer) {
      clearTimeout(this.loginTimer);
      this.loginTimer = null;
    }
    const prev = this.pendingSignIn;
    const server = prev?.server;
    this.pendingSignIn = null;
    if (prev?.mode === "vscode" && !options?.keepSharedPendingFile) {
      clearPendingProductSignIn(resolveRayuAuthDir(), "vscode", prev.state);
    }
    if (server) {
      try {
        server.close();
        server.closeIdleConnections?.();
      } catch {
        // ignore
      }
    }
  }

  private armLoginTimer(): void {
    if (this.loginTimer) {
      clearTimeout(this.loginTimer);
    }
    this.loginTimer = setTimeout(() => {
      if (!this.pendingSignIn) return;
      this.lastError = "Rayu Cloud sign-in timed out after 5 minutes.";
      this.cleanupPendingSignIn();
      this.emitAuthChanged();
    }, this.loginTimeoutMs);
    this.loginTimer.unref?.();
  }

  async startBrowserSignIn(mode: RayuSignInMode = "vscode"): Promise<{
    ok: boolean;
    authUrl: string;
    state: AccountStatusView;
  }> {
    this.cleanupPendingSignIn();
    this.lastError = null;
    const effectiveMode: RayuSignInMode =
      mode === "vscode" && !this.deepLinkSupported ? "loopback" : mode;
    const expectedState = randomBytes(16).toString("hex");
    const signInGen = ++this.signInGeneration;

    if (effectiveMode === "vscode") {
      const authUrl = buildVscodeLoginUrl(getRayuWebBase(), expectedState);
      const createdAt = Date.now();
      this.pendingSignIn = {
        mode: "vscode",
        state: expectedState,
        authUrl,
        createdAt,
        tokenEndpoint: "/vscode/token",
        signInGeneration: signInGen,
      };
      // Persist pending state (0600) so if the OS delivers `vscode://` to
      // another open VS Code window, that window can still validate and finish
      // the sign-in instead of failing with "No active Rayu sign-in session".
      writePendingProductSignIn(resolveRayuAuthDir(), "vscode", {
        state: expectedState,
        createdAt,
        expiresAt: createdAt + this.loginTimeoutMs,
        isolated: productIsolation,
      });
      this.armLoginTimer();
      const snapshot = this.emitAuthChanged();
      return { ok: true, authUrl, state: snapshot };
    }

    // Loopback fallback (`127.0.0.1:0` -> `/cli-login?port=...&state=...` -> `POST /cli/token`)
    const isolatedAtStart = productIsolation;
    const tokenEndpoint = resolveLoopbackTokenEndpoint("vscode", isolatedAtStart);
    let callbackHandled = false;
    const server = http.createServer((req, res) => {
      const reqPath = req.url ?? "/";
      let parsed: URL;
      try {
        parsed = new URL(`http://127.0.0.1${reqPath}`);
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad request");
        return;
      }

      const code = parsed.searchParams.get("code")?.trim() ?? "";
      const state = parsed.searchParams.get("state")?.trim() ?? "";

      if (!code || callbackHandled) {
        res.writeHead(204);
        res.end();
        return;
      }

      const dashboardUrl = `${getRayuWebBase()}/dashboard`;

      if (state !== expectedState) {
        res.writeHead(400, {
          "Content-Type": "text/html; charset=utf-8",
          Connection: "close",
        });
        res.end(
          renderLoopbackAuthHtml(
            false,
            "Invalid OAuth state parameter. Return to VS Code and start a fresh sign-in.",
            dashboardUrl,
          ),
          () => {
            this.lastError = "OAuth state mismatch. Please try signing in again.";
            this.cleanupPendingSignIn();
            this.emitAuthChanged();
          },
        );
        return;
      }

      callbackHandled = true;
      void this.exchangeCode(tokenEndpoint, code, state, {
        signInGeneration: signInGen,
      })
        .then(async () => {
          // Mark sign-in complete immediately before flushing HTTP 200, but
          // close the loopback server only AFTER res.end() finishes flushing
          // so Windows browsers never hit WSAECONNRESET or hang waiting on
          // background /me and /v1/credits fetches.
          const serverToClose = this.pendingSignIn?.server;
          if (this.pendingSignIn) {
            this.pendingSignIn = { ...this.pendingSignIn, server: undefined };
          }
          this.cleanupPendingSignIn();
          this.emitAuthChanged();
          await new Promise<void>((flushResolve) => {
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              Connection: "close",
            });
            res.end(
              renderLoopbackAuthHtml(
                true,
                "You can close this tab and return to RayuCode in VS Code.",
                dashboardUrl,
              ),
              () => {
                try {
                  serverToClose?.close();
                  serverToClose?.closeIdleConnections?.();
                } catch {
                  // ignore
                }
                flushResolve();
              },
            );
          });
          await this.notifyDaemonAuthChangedBestEffort();
          await this.refreshAccountDetails();
        })
        .catch(async (err: unknown) => {
          const message =
            err instanceof Error ? err.message : "Rayu Cloud sign-in failed.";
          const serverToClose = this.pendingSignIn?.server;
          if (this.pendingSignIn) {
            this.pendingSignIn = { ...this.pendingSignIn, server: undefined };
          }
          this.lastError = message;
          this.cleanupPendingSignIn();
          this.emitAuthChanged();
          await new Promise<void>((flushResolve) => {
            res.writeHead(500, {
              "Content-Type": "text/html; charset=utf-8",
              Connection: "close",
            });
            res.end(renderLoopbackAuthHtml(false, message, dashboardUrl), () => {
              try {
                serverToClose?.close();
                serverToClose?.closeIdleConnections?.();
              } catch {
                // ignore
              }
              flushResolve();
            });
          });
        });
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", (err) => {
        this.lastError = `Could not start local auth callback server: ${err.message}`;
        reject(new Error(this.lastError));
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          server.close();
          reject(new Error("Could not determine local auth callback port."));
          return;
        }
        resolve(addr.port);
      });
    });

    const authUrl = buildCliLoginUrl(
      getRayuWebBase(),
      port,
      expectedState,
      isolatedAtStart ? "vscode" : undefined,
    );
    this.pendingSignIn = {
      mode: "loopback",
      state: expectedState,
      authUrl,
      createdAt: Date.now(),
      tokenEndpoint,
      signInGeneration: signInGen,
      server,
    };
    this.armLoginTimer();
    const snapshot = this.emitAuthChanged();
    return { ok: true, authUrl, state: snapshot };
  }

  /**
   * Handle `vscode://rayucode.rayucode/auth?code=...&state=...` URI callback.
   */
  async handleUriCallback(
    uriInput: string | { toString(skipEncoding?: boolean): string },
  ): Promise<AccountStatusView> {
    this.lastError = null;
    const rawUri =
      typeof uriInput === "string" ? uriInput : uriInput.toString(true);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUri);
    } catch {
      throw new Error("Malformed Rayu authentication callback URI.");
    }

    const normalizedPath = parsedUrl.pathname.replace(/\/+$/, "").toLowerCase();
    if (normalizedPath !== "/auth") {
      throw new Error(`Unsupported Rayu callback path: ${parsedUrl.pathname}`);
    }

    const { code, state } = parseAuthCallbackUrl(rawUri);

    let signInGen: number;
    let isolatedOverride: boolean | undefined;
    if (this.pendingSignIn) {
      if (state !== this.pendingSignIn.state) {
        // Reject stale/forged callback WITHOUT wiping the active newer sign-in
        // so an old browser tab redirecting late cannot abort the fresh attempt.
        const errMsg = "OAuth state mismatch. Please try signing in again.";
        this.lastError = errMsg;
        this.emitAuthChanged();
        throw new Error(errMsg);
      }
      signInGen = this.pendingSignIn.signInGeneration;
      clearPendingProductSignIn(resolveRayuAuthDir(), "vscode", state);
    } else {
      const pendingRecord = consumePendingProductSignInRecord(
        resolveRayuAuthDir(),
        "vscode",
        state,
      );
      if (pendingRecord) {
        // Another VS Code window initiated this sign-in and the OS routed the
        // deep-link URI to this window (which may not have connected its bridge
        // yet). Honor the initiating window's isolation target (defaulting to
        // isolated auth/vscode.json for vscode:// callbacks) so we never write
        // a VS Code sign-in into CLI's rayu-auth.json.
        signInGen = ++this.signInGeneration;
        isolatedOverride = pendingRecord.isolated ?? true;
      } else {
        const errMsg =
          "No active Rayu sign-in session. Start a new sign-in from RayuCode.";
        this.lastError = errMsg;
        this.emitAuthChanged();
        throw new Error(errMsg);
      }
    }

    try {
      await this.exchangeCode("/vscode/token", code, state, {
        signInGeneration: signInGen,
        isolatedOverride,
      });
      this.cleanupPendingSignIn();
      await this.notifyDaemonAuthChangedBestEffort();
      return await this.refreshAccountDetails();
    } catch (err) {
      this.lastError =
        err instanceof Error ? err.message : "Rayu Cloud token exchange failed.";
      this.cleanupPendingSignIn();
      this.emitAuthChanged();
      throw err instanceof Error ? err : new Error(this.lastError);
    }
  }

  /**
   * Handle manual callback URL paste (either `vscode://rayucode.rayucode/auth?...`
   * OR `http://127.0.0.1:<port>/callback?...`).
   */
  async completeManualCallback(rawUrl: string): Promise<AccountStatusView> {
    this.lastError = null;
    const { code, state, mode } = parseAuthCallbackUrl(rawUrl);

    if (this.pendingSignIn && state !== this.pendingSignIn.state) {
      const errMsg =
        "Callback state does not match this sign-in session. Copy a fresh sign-in link and try again.";
      this.lastError = errMsg;
      this.emitAuthChanged();
      throw new Error(errMsg);
    }

    const effectiveMode: RayuSignInMode =
      mode ?? this.pendingSignIn?.mode ?? "vscode";
    const endpoint =
      effectiveMode === "loopback"
        ? (this.pendingSignIn?.mode === "loopback"
            ? this.pendingSignIn.tokenEndpoint
            : loopbackTokenEndpoint())
        : "/vscode/token";
    const signInGen =
      this.pendingSignIn?.signInGeneration ?? this.signInGeneration;

    try {
      await this.exchangeCode(endpoint, code, state, {
        signInGeneration: signInGen,
      });
      this.cleanupPendingSignIn();
      await this.notifyDaemonAuthChangedBestEffort();
      return await this.refreshAccountDetails();
    } catch (err) {
      this.lastError =
        err instanceof Error ? err.message : "Rayu Cloud token exchange failed.";
      this.emitAuthChanged();
      throw err instanceof Error ? err : new Error(this.lastError);
    }
  }

  cancelSignIn(): AccountStatusView {
    this.cleanupPendingSignIn();
    return this.emitAuthChanged();
  }

  private async exchangeCode(
    endpoint: "/vscode/token" | "/cli/token",
    code: string,
    state: string,
    options?: {
      signInGeneration?: number;
      isolatedOverride?: boolean;
    },
  ): Promise<StoredRayuSession> {
    const signInGen = options?.signInGeneration ?? this.signInGeneration;
    const session = await exchangeRayuAuthCode<RayuSessionUser>({
      apiBase: getRayuApiBase(),
      endpoint,
      code,
      state,
      fallbackUser: { ...DEFAULT_SESSION_USER },
    });
    if (this.signInGeneration !== signInGen) {
      throw new Error("Sign-in session was superseded before completion.");
    }
    const targetIsolated = options?.isolatedOverride ?? productIsolation;
    const targetPath = resolveRayuSessionFilePath(
      resolveRayuAuthDir(),
      "vscode",
      targetIsolated,
    );
    this.markSelfWrite();
    if (!targetIsolated) {
      const cliHadPriorSession = fs.existsSync(targetPath);
      writeRayuSessionFile(targetPath, session, false);
      this.preIsolationSignIn = { session, cliHadPriorSession };
    } else {
      this.preIsolationSignIn = null;
      writeRayuSessionFile(targetPath, session, true);
      if (!productIsolation) {
        this.setProductIsolation(true);
      }
    }
    this.resetHostedCatalogState();
    this.recordObservedAuthFiles();
    return session;
  }

  // -------------------------------------------------------------------------
  // API Key Sign-In, Pacing Mode & Sign-Out
  // -------------------------------------------------------------------------

  async signInWithApiKey(rawKey: string): Promise<AccountStatusView> {
    this.lastError = null;
    const key = normalizeRayuApiKeyInput(rawKey);
    if (!key.startsWith(KEY_PREFIX)) {
      throw new Error(`Rayu API keys must start with '${KEY_PREFIX}'.`);
    }

    const res = await fetch(`${getRayuGatewayBase()}/v1/credits`, {
      headers: {
        Authorization: `Bearer ${key}`,
        "x-rayu-client": "vscode",
      },
      redirect: "manual",
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Invalid or revoked Rayu API key (HTTP ${res.status}). Check your key and try again.`,
      );
    }
    if (!res.ok) {
      throw new Error(`Could not verify Rayu API key (HTTP ${res.status}).`);
    }

    try {
      const creditsPayload = await res.json();
      const parsed = parseCreditsPayload(creditsPayload);
      if (parsed) {
        this.cachedCredits = parsed;
      }
    } catch {
      // credits will be re-fetched below
    }

    this.authGeneration += 1;
    this.preIsolationSignIn = null;
    this.refreshInFlight = null;
    this.refreshDetailsInFlight = null;
    this.nextAllowedDetailsRefreshAt = 0;
    this.cleanupPendingSignIn();
    this.markSelfWrite();
    try {
      fs.unlinkSync(getSessionFilePath());
    } catch {
      // ignore if absent
    }
    purgeRayuAccountCaches(false);
    saveApiKeyToEnvFile(key);
    process.env.RAYU_API_KEY = key;
    this.recordObservedAuthFiles();
    this.resetHostedCatalogState();

    try {
      await this.daemonBridge?.setApiKey?.("rayu", key);
    } catch {
      // daemon may be offline
    }
    await this.notifyDaemonAuthChangedBestEffort();

    return this.emitAuthChanged();
  }

  async setBypassPacing(
    enabled: boolean,
  ): Promise<{ ok: boolean; enabled: boolean }> {
    const jwt = await this.getValidAccessToken();
    if (!jwt) {
      throw new Error(
        "Bypass pacing requires an active Rayu account (OAuth) sign-in.",
      );
    }

    const limitMode = enabled ? "full_credits" : "gated";
    const res = await fetch(`${getRayuApiBase()}/billing/limit-mode`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
        "x-rayu-client": "vscode",
      },
      body: JSON.stringify({ mode: limitMode }),
      redirect: "manual",
    });

    if (!res.ok) {
      let detail = "";
      try {
        const errBody = (await res.json()) as { message?: string; error?: string };
        detail = errBody.message || errBody.error || "";
      } catch {
        // ignore
      }
      throw new Error(
        detail || `Couldn't update credit pacing (status ${res.status}).`,
      );
    }

    if (this.cachedCredits) {
      this.cachedCredits = {
        ...this.cachedCredits,
        limitMode,
      };
    }
    this.emitAuthChanged();
    return { ok: true, enabled };
  }

  async clearSavedApiKeyOnly(): Promise<AccountStatusView> {
    this.markSelfWrite();
    clearApiKeyFromEnvFiles();
    delete process.env.RAYU_API_KEY;
    this.recordObservedAuthFiles();
    try {
      fs.unlinkSync(path.join(resolveRayuAuthDir(), RAYU_API_KEY_STATE_FILE));
    } catch {
      // ignore
    }
    try {
      await this.daemonBridge?.clearApiKey?.("rayu");
    } catch {
      // daemon may be offline
    }
    await this.notifyDaemonAuthChangedBestEffort();
    if (this.resolveCurrentAuth().method === "none") {
      this.cachedCredits = null;
      this.resetHostedCatalogState();
    }
    return this.emitAuthChanged();
  }

  async signOut(): Promise<AccountStatusView> {
    const priorMethod = this.resolveCurrentAuth().method;
    this.authGeneration += 1;
    this.preIsolationSignIn = null;
    this.refreshInFlight = null;
    this.refreshDetailsInFlight = null;
    this.nextAllowedDetailsRefreshAt = 0;
    this.cleanupPendingSignIn();
    this.markSelfWrite();

    try {
      fs.unlinkSync(getSessionFilePath());
    } catch {
      // ignore if absent
    }
    // Under product isolation, signing out of an OAuth session leaves any
    // shared RAYU_API_KEY (and CLI/Desktop sign-ins) alone; when the active
    // auth method IS the API key, clear it so Sign out actually signs out.
    const isolated = productIsolation;
    const clearSharedKey = shouldClearSharedApiKeyOnSignOut(
      priorMethod,
      isolated,
    );
    if (clearSharedKey) {
      clearApiKeyFromEnvFiles();
      delete process.env.RAYU_API_KEY;
    }
    purgeRayuAccountCaches(!clearSharedKey);
    this.recordObservedAuthFiles();

    this.cachedCredits = null;
    this.resetHostedCatalogState();
    this.lastError = null;

    // Best-effort daemon sync — sign-out MUST succeed even when daemon is offline!
    await Promise.allSettled([
      clearSharedKey ? this.daemonBridge?.clearApiKey?.("rayu") : undefined,
      this.daemonBridge?.logoutProvider?.("rayu"),
      this.daemonBridge?.notifyAuthChanged?.("rayu"),
    ]);

    return this.emitAuthChanged();
  }

  // -------------------------------------------------------------------------
  // External Sync Watcher (CLI / Desktop <-> VS Code)
  // -------------------------------------------------------------------------

  startWatching(): void {
    if (this.disposed || this.watchers.length > 0) return;

    const dirs = new Set<string>([
      resolveRayuAuthDir(),
      resolveRayuAppConfigDir(),
    ]);
    const productAuthDir = path.join(resolveRayuAuthDir(), RAYU_PRODUCT_AUTH_DIR);
    if (productIsolation) {
      dirs.add(productAuthDir);
    }
    const sessionName = path.basename(getSessionFilePath());

    this.recordObservedAuthFiles();
    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        }
        if (dir === productAuthDir) {
          hardenOwnerOnlyDir(dir);
        }
        const watcher = fs.watch(dir, (_eventType, filename) => {
          if (this.disposed) return;
          if (Date.now() - this.lastSelfWriteAt < SELF_WRITE_SUPPRESS_MS) {
            return;
          }
          const name = filename ? String(filename).toLowerCase() : "";
          if (
            name &&
            name !== sessionName.toLowerCase() &&
            name !== ENV_FILE.toLowerCase()
          ) {
            return;
          }
          this.scheduleExternalSync();
        });
        watcher.on("error", () => {
          // ignore watcher errors on ephemeral dirs
        });
        watcher.unref?.();
        this.watchers.push(watcher);
      } catch {
        // ignore if directory cannot be watched
      }
    }
  }

  private computeAuthFilesFingerprint(): string {
    const hash = createHash("sha256");
    const sessionPath = getSessionFilePath();
    const candidates = [sessionPath, ...getAllApiKeyEnvPaths()];
    for (const filePath of candidates) {
      hash.update(filePath);
      hash.update("\0");
      try {
        hash.update(fs.readFileSync(filePath));
      } catch {
        hash.update("<missing>");
      }
      hash.update("\0");
    }
    hash.update(process.env.RAYU_API_KEY ?? "");
    return hash.digest("hex");
  }

  private recordObservedAuthFiles(): void {
    this.lastObservedAuthFingerprint = this.computeAuthFilesFingerprint();
  }

  private scheduleExternalSync(): void {
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
    }
    this.watchDebounceTimer = setTimeout(() => {
      this.watchDebounceTimer = null;
      if (this.disposed) return;
      const nextFingerprint = this.computeAuthFilesFingerprint();
      if (
        this.lastObservedAuthFingerprint !== null &&
        nextFingerprint === this.lastObservedAuthFingerprint
      ) {
        return;
      }
      this.lastObservedAuthFingerprint = nextFingerprint;
      this.nextAllowedDetailsRefreshAt = 0;
      if (this.pendingSignIn && this.resolveCurrentAuth().method !== "none") {
        // Another VS Code window (or CLI/Desktop when sharing) completed sign-in.
        this.cleanupPendingSignIn({ keepSharedPendingFile: true });
      }
      // Notify this window's connected daemon too: if another VS Code window
      // without an active bridge handled a deep-link callback or CLI/Desktop
      // updated rayu.env, our daemon still needs notify_auth_changed to reload.
      void this.notifyDaemonAuthChangedBestEffort();
      void this.refreshAccountDetails().catch(() => {
        this.emitAuthChanged();
      });
    }, WATCH_DEBOUNCE_MS);
    this.watchDebounceTimer.unref?.();
  }

  stopWatching(): void {
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    this.watchers = [];
  }

  private async fetchModelAccessApi<T>(
    apiPath: string,
    init: { method?: "GET" | "POST"; body?: Record<string, unknown> } = {},
  ): Promise<T> {
    let jwt = await this.getValidAccessToken();
    if (!jwt) {
      throw new Error(
        "ACCOUNT_JWT_REQUIRED: Sign in with your Rayu account (browser login) to review or accept model terms in-app.",
      );
    }
    const base = getRayuApiBase();
    if (!isSafeRayuBaseUrl(base)) {
      throw new Error("Refusing to send Rayu token to an untrusted API URL.");
    }
    const url = `${base}${apiPath}`;
    const send = (token: string) =>
      fetch(url, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "x-rayu-client": "vscode",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        redirect: "manual",
      });

    let res = await send(jwt);
    if (res.status === 401) {
      const refreshed = await this.refreshAccessToken(jwt);
      if (refreshed) {
        jwt = refreshed;
        res = await send(jwt);
      }
    }
    const parsed = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!res.ok) {
      const rawMsg = parsed.message;
      const msg = Array.isArray(rawMsg)
        ? rawMsg.join(", ")
        : typeof rawMsg === "string" && rawMsg.trim()
          ? rawMsg.trim()
          : `Request failed (HTTP ${res.status})`;
      throw new Error(res.status === 409 ? `HTTP 409: ${msg}` : msg);
    }
    return parsed as T;
  }

  async getModelAccessDetail(
    modelCode: string,
  ): Promise<import("../../shared/vscodeProtocol.js").ModelAccessDetailView> {
    const bare = modelCode.trim().replace(/^rayu[:/]/i, "");
    return this.fetchModelAccessApi(
      `/me/model-access/${encodeURIComponent(bare)}`,
    );
  }

  async acceptModelPolicy(input: {
    modelCode: string;
    acceptedPolicyVersion: number;
    agreeToPolicy: boolean;
  }): Promise<import("../../shared/vscodeProtocol.js").ModelAccessDetailView> {
    const bare = input.modelCode.trim().replace(/^rayu[:/]/i, "");
    const detail = await this.fetchModelAccessApi<
      import("../../shared/vscodeProtocol.js").ModelAccessDetailView
    >(`/me/model-access/${encodeURIComponent(bare)}/accept-policy`, {
      method: "POST",
      body: {
        acceptedPolicyVersion: input.acceptedPolicyVersion,
        agreeToPolicy: input.agreeToPolicy,
        source: "in_app_acceptance",
      },
    });
    await this.getAccountStatus(true).catch(() => {});
    await this.fetchHostedModels(true).catch(() => {});
    return detail;
  }

  async cancelModelAccessRequest(
    modelCode: string,
  ): Promise<import("../../shared/vscodeProtocol.js").ModelAccessDetailView> {
    const bare = modelCode.trim().replace(/^rayu[:/]/i, "");
    const detail = await this.fetchModelAccessApi<
      import("../../shared/vscodeProtocol.js").ModelAccessDetailView
    >(`/me/model-access/${encodeURIComponent(bare)}/cancel-request`, {
      method: "POST",
      body: {},
    });
    await this.getAccountStatus(true).catch(() => {});
    await this.fetchHostedModels(true).catch(() => {});
    return detail;
  }

  dispose(): void {
    this.disposed = true;
    this.stopWatching();
    this.cleanupPendingSignIn();
    this.resetHostedCatalogState();
    this.removeAllListeners();
  }
}
