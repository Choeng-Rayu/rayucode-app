import type { MessageTurnNotice, MessageTurnNoticeSeverity } from "../types";

export interface NormalizeTurnNoticeOptions {
  webBase?: string;
  nowMs?: number;
  fallbackMessage?: string;
  stopReason?: string;
}

const DEFAULT_WEB_BASE = "https://rayucode.com";

function cleanBase(webBase?: string): string {
  const trimmed = (webBase ?? DEFAULT_WEB_BASE).trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_WEB_BASE;
}

export function formatResetEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "shortly";
  const days = Math.round(seconds / 86_400);
  if (days >= 1) return `in about ${days} day${days === 1 ? "" : "s"}`;
  const hours = Math.round(seconds / 3_600);
  if (hours >= 1) return `in about ${hours} hour${hours === 1 ? "" : "s"}`;
  if (seconds < 60) {
    const secs = Math.max(1, Math.round(seconds));
    return `in about ${secs} second${secs === 1 ? "" : "s"}`;
  }
  const mins = Math.max(1, Math.round(seconds / 60));
  return `in about ${mins} minute${mins === 1 ? "" : "s"}`;
}

export function formatCountdownSeconds(remainingSec: number): string {
  const safe = Math.max(0, Math.ceil(remainingSec));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function extractRequestId(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^request_id:\s*([a-zA-Z0-9._-]+)/i);
    if (match?.[1]) return match[1];
  }
  const inline = text.match(/\brequest_id:\s*([a-zA-Z0-9._-]+)/i);
  return inline?.[1];
}

function stripRequestIdLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*request_id:/i.test(line))
    .join("\n")
    .replace(/\s*\brequest_id:\s*\S+/gi, "")
    .trim();
}

function stripHttpNoise(text: string): string {
  return text
    .replace(/\s*\(HTTP\s+\d{3}\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseSpacedEtaSeconds(lower: string): number | undefined {
  const match = lower.match(
    /(?:resets?|renews?|retry(?:\s+after)?)\s+(?:in\s+)?(?:about\s+)?(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/,
  );
  if (!match) return undefined;
  const value = Number.parseInt(match[1], 10);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const unit = match[2];
  if (unit.startsWith("d")) return value * 86_400;
  if (unit.startsWith("h")) return value * 3_600;
  if (unit.startsWith("m")) return value * 60;
  return value;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

const STRUCTURED_NOTICES = new WeakSet<MessageTurnNotice>();

function asBoolean(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

function parseStructuredWireNotice(
  raw: Record<string, unknown>,
  nowMs: number,
  rawMessage?: string,
  code?: string,
): MessageTurnNotice | null {
  const severity: MessageTurnNoticeSeverity | null =
    raw.severity === "limit" || raw.severity === "error" ? raw.severity : null;
  const title = asString(raw.title);
  const message = asString(raw.message);
  const category = asString(raw.category);
  if (!severity || !title || !message || !category) return null;

  const resetSeconds = asNumber(raw.reset_seconds ?? raw.resetSeconds);
  const transient = asBoolean(raw.transient) ?? false;
  const resetAtMs =
    transient && resetSeconds && resetSeconds > 0
      ? nowMs + resetSeconds * 1000
      : undefined;

  const parsed: MessageTurnNotice = {
    severity,
    category,
    reason: asString(raw.reason),
    title,
    message,
    scope: asString(raw.scope),
    resetSeconds: resetSeconds && resetSeconds > 0 ? resetSeconds : undefined,
    resetAtMs,
    transient,
    httpStatus: asNumber(raw.http_status ?? raw.httpStatus),
    code,
    requestId: asString(raw.request_id ?? raw.requestId),
    rawMessage,
    actionUrl: asString(raw.action_url ?? raw.actionUrl),
    secondaryUrl: asString(raw.secondary_url ?? raw.secondaryUrl),
    modelCode: asString(raw.model_code ?? raw.modelCode),
    creditLimit: asNumber(raw.credit_limit ?? raw.creditLimit),
    canEnableUseAllCredits:
      asBoolean(raw.can_enable_use_all_credits ?? raw.canEnableUseAllCredits) ??
      false,
  };
  STRUCTURED_NOTICES.add(parsed);
  return parsed;
}

function sanitizeCustomNoticeText(raw: string): string {
  // Strip OSC (ESC ] ... BEL/ST), CSI (ESC [ ... @-~), lone ESC, and ASCII control chars.
  // eslint-disable-next-line no-control-regex
  const withoutOsc = raw.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
  // eslint-disable-next-line no-control-regex
  const withoutAnsi = withoutOsc.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
  // eslint-disable-next-line no-control-regex
  const withoutCtrl = withoutAnsi.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
  const withoutLeadingHttp = withoutCtrl
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^HTTP\s+\d{3}:\s*/i, "");
  return stripHttpNoise(withoutLeadingHttp).slice(0, 300);
}

function extractEmbeddedJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const parsed = JSON.parse(text.slice(start)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractHttpStatus(text: string): number | undefined {
  const m = text.match(/\b(?:HTTP|status|returned)\s+([45]\d{2})\b|\(([45]\d{2})\)/i);
  const raw = m?.[1] ?? m?.[2];
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return n >= 400 && n <= 599 ? n : undefined;
}

function coerceNoticeFrameInput(input: unknown): Record<string, unknown> {
  if (typeof input === "string") {
    return { message: input };
  }
  if (input && typeof input === "object") {
    const rec = input as Record<string, unknown>;
    const msg =
      asString(rec.message) ??
      (input instanceof Error && input.message.trim()
        ? input.message.trim()
        : undefined);
    return {
      ...rec,
      ...(msg ? { message: msg } : {}),
    };
  }
  return {};
}

/**
 * Why Rayu got no answer at all, from the text of the engine's error (lower case). Each
 * case needs something else from the user, so they do not share one message.
 */
function describeConnectionProblem(
  lower: string,
): Pick<MessageTurnNotice, "reason" | "title" | "message"> | null {
  const safe = "Your prompt and conversation history are safe.";
  if (
    lower.includes("initial response timeout") ||
    lower.includes("stream idle timeout")
  ) {
    return {
      reason: "model_timeout",
      title: "The model took too long",
      message: `The model sent nothing for a long time, so Rayu stopped waiting. Retry, or choose a lower effort or another model. ${safe}`,
    };
  }
  const connecting =
    lower.includes("client error (connect)") ||
    lower.includes("error trying to connect") ||
    lower.includes("tcp connect error");
  if (!connecting) return null;
  if (
    lower.includes("dns error") ||
    lower.includes("failed to lookup address") ||
    lower.includes("network is unreachable")
  ) {
    return {
      reason: "offline",
      title: "No internet connection",
      message: `Rayu could not find its server. Check your internet connection, then retry. ${safe}`,
    };
  }
  if (lower.includes("certificate")) {
    return {
      reason: "untrusted_certificate",
      title: "This network blocks Rayu",
      message: `Something between you and Rayu changes the secure connection. A VPN, an antivirus or a company network can do this. Turn it off or try another network, then retry. ${safe}`,
    };
  }
  return {
    reason: lower.includes("timed out") ? "gateway_timeout" : "gateway_unreachable",
    title: "Can't reach Rayu",
    message: `Rayu kept trying but could not connect to its server. If other websites open, turn off your VPN or try another network, then retry. ${safe}`,
  };
}

/**
 * Normalize either a structured `TurnNotice` frame from `rayucode-v2` OR a legacy
 * error / `turn_stopped` / rejected Promise error / HTTP payload into one canonical
 * `MessageTurnNotice` used by both Desktop and VS Code.
 */
export function normalizeTurnNotice(
  frameOrError: unknown,
  options: NormalizeTurnNoticeOptions = {},
): MessageTurnNotice {
  const nowMs = options.nowMs ?? Date.now();
  const base = cleanBase(options.webBase);
  const planUrl = `${base}/dashboard/plan`;
  const creditsUrl = `${base}/dashboard/credits`;
  const usageUrl = `${base}/dashboard/usage`;
  const teamUrl = `${base}/dashboard/team`;
  const apiKeysUrl = `${base}/dashboard/api-keys`;
  const settingsUrl = `${base}/dashboard/settings`;

  const frame = coerceNoticeFrameInput(frameOrError);

  const rawText =
    asString(frame.message) ??
    asString(frame.error) ??
    asString(frame.detail) ??
    options.fallbackMessage ??
    "The request could not be completed.";
  const code = asString(frame.code);
  const detailCode = asString(frame.detail_code ?? frame.detailCode);
  const modelCode = asString(frame.model_code ?? frame.modelCode);
  const requestUrl = asString(frame.request_url ?? frame.requestUrl);
  const retryAfterSecs = asNumber(frame.retry_after_secs ?? frame.retryAfterSecs);
  const stopReason = asString(frame.reason) ?? options.stopReason;

  // 1. Authoritative structured notice emitted by updated rayucode-v2 / Desktop cloud fallback
  const wireNotice =
    frame.notice && typeof frame.notice === "object" && !Array.isArray(frame.notice)
      ? parseStructuredWireNotice(
          frame.notice as Record<string, unknown>,
          nowMs,
          rawText,
          code,
        )
      : null;
  if (wireNotice) {
    if (!wireNotice.requestId) {
      wireNotice.requestId = extractRequestId(rawText);
    }
    return wireNotice;
  }

  // 2. Fallback classifier for older daemons, direct HTTP responses, and pre-accept errors
  const requestId =
    asString(frame.request_id ?? frame.requestId) ?? extractRequestId(rawText);
  const embedded = extractEmbeddedJson(rawText);
  const embeddedError =
    embedded?.error && typeof embedded.error === "object" && !Array.isArray(embedded.error)
      ? (embedded.error as Record<string, unknown>)
      : null;
  const embeddedReason =
    asString(embedded?.reason) ??
    asString(embeddedError?.rayu_code) ??
    asString(embeddedError?.code) ??
    detailCode;
  const embeddedScope = asString(frame.scope) ?? asString(embedded?.scope);
  const embeddedReset = asNumber(embedded?.resetSeconds ?? embedded?.reset_seconds);
  const embeddedTransient =
    asBoolean(frame.transient) ?? asBoolean(embedded?.transient);
  const embeddedCreditLimit =
    asNumber(frame.credit_limit ?? frame.creditLimit) ??
    asNumber(embedded?.creditLimit ?? embedded?.credit_limit);
  const embeddedMsg = asString(embeddedError?.message);
  const bodyOnly = stripRequestIdLines(embeddedMsg ?? rawText);
  const lower = `${bodyOnly} ${rawText} ${embeddedReason ?? ""}`.toLowerCase();
  const httpStatus = extractHttpStatus(rawText);
  const parsedReset = embeddedReset ?? retryAfterSecs ?? parseSpacedEtaSeconds(lower);

  const makeLimit = (
    fields: Omit<MessageTurnNotice, "severity" | "requestId" | "rawMessage" | "code"> & {
      resetSeconds?: number;
    },
  ): MessageTurnNotice => {
    const secs = fields.resetSeconds ?? parsedReset;
    const isTransient = Boolean(fields.transient);
    return {
      severity: "limit",
      ...fields,
      resetSeconds: secs && secs > 0 ? secs : undefined,
      resetAtMs: isTransient && secs && secs > 0 ? nowMs + secs * 1000 : undefined,
      httpStatus: fields.httpStatus ?? httpStatus,
      code,
      requestId,
      rawMessage: rawText,
    };
  };

  const isRayuCustom =
    asBoolean(frame.rayu_custom ?? frame.rayuCustom) === true ||
    asBoolean(embeddedError?.rayu_custom) === true;

  // Priority #1: Admin-authored per-model notice (`rayu_custom: true`).
  // Always wins over generic 429/502/503 text so the admin's wording reaches the user verbatim.
  if (isRayuCustom) {
    const cleanCustom = sanitizeCustomNoticeText(bodyOnly);
    const resolvedModel =
      modelCode ?? asString(embedded?.model_code ?? embeddedError?.model_code);
    return makeLimit({
      category: "custom_model_notice",
      reason: "custom_model_notice",
      title: resolvedModel ? `Notice · ${resolvedModel}` : "Model notice",
      message: cleanCustom || "This model is currently unavailable. Please switch to another model.",
      scope: "personal",
      transient: false,
      httpStatus,
      modelCode: resolvedModel,
    });
  }

  // Restricted model governance
  const governanceCode =
    embeddedReason &&
    [
      "model_access_request_required",
      "model_access_request_pending",
      "model_policy_acceptance_required",
      "model_identity_verification_required",
      "model_permission_required",
    ].includes(embeddedReason)
      ? embeddedReason
      : lower.includes("identity verification")
        ? "model_identity_verification_required"
        : lower.includes("accept the active usage policy")
          ? "model_policy_acceptance_required"
          : lower.includes("/dashboard/models/request/") ||
              lower.includes("don't have permission to use model")
            ? "model_access_request_required"
            : undefined;
  if (governanceCode) {
    return makeLimit({
      category: "model_access",
      reason: governanceCode,
      title:
        governanceCode === "model_identity_verification_required"
          ? "Identity verification required"
          : "Model access required",
      message: stripHttpNoise(bodyOnly),
      scope: "personal",
      httpStatus: 403,
      modelCode,
      actionUrl: requestUrl,
    });
  }

  // Personal / Team pacing windows (weekly & 5h session)
  if (
    embeddedReason === "weekly_limit" ||
    lower.includes("weekly credit allowance") ||
    lower.includes("week's credit allowance") ||
    lower.includes("weekly credit pacing") ||
    lower.includes("weekly credit limit") ||
    lower.includes("weekly_limit")
  ) {
    const isTeam = embeddedScope === "team" || lower.includes("team");
    return makeLimit({
      category: "pacing_limit",
      reason: "weekly_limit",
      title: isTeam ? "Team weekly allowance reached" : "Weekly credit allowance reached",
      message: isTeam
        ? `Your team has reached its weekly credit pacing allowance. Ask a team admin to turn off credit pacing at ${teamUrl}, or wait for it to reset.`
        : `You've used this week's credit pacing allowance. Turn on "Use all credits" below or at ${usageUrl} to remove 5-hour and weekly credit limits and keep using your remaining monthly credits (pacing stays off until your next billing renewal), or wait for the weekly reset.`,
      scope: isTeam ? "team" : "personal",
      transient: false,
      httpStatus: 429,
      actionUrl: isTeam ? teamUrl : planUrl,
      secondaryUrl: usageUrl,
      canEnableUseAllCredits: !isTeam,
    });
  }

  if (
    embeddedReason === "session_window_limit" ||
    lower.includes("session credit allowance") ||
    lower.includes("this session's credit allowance") ||
    lower.includes("5-hour session's credit allowance") ||
    lower.includes("session credit pacing") ||
    lower.includes("session credit limit") ||
    lower.includes("5-hour credit pacing") ||
    lower.includes("5-hour credit limit") ||
    lower.includes("team's credit allowance") ||
    lower.includes("session_window_limit")
  ) {
    const isTeam = embeddedScope === "team" || lower.includes("team");
    return makeLimit({
      category: "pacing_limit",
      reason: "session_window_limit",
      title: isTeam ? "Team session allowance reached" : "Session credit allowance reached",
      message: isTeam
        ? `Your team has reached its credit pacing allowance for this window. Ask a team admin to turn off credit pacing at ${teamUrl}, or wait for it to reset.`
        : `You've used your 5-hour credit pacing allowance. Turn on "Use all credits" below or at ${usageUrl} to remove 5-hour and weekly credit limits and keep using your remaining monthly credits (pacing stays off until your next billing renewal), or wait for the window to reset.`,
      scope: isTeam ? "team" : "personal",
      transient: false,
      httpStatus: 429,
      actionUrl: isTeam ? teamUrl : planUrl,
      secondaryUrl: usageUrl,
      canEnableUseAllCredits: !isTeam,
    });
  }

  // Daily turn cap
  if (
    embeddedReason === "daily_turn_limit" ||
    lower.includes("daily turn limit") ||
    lower.includes("daily_turn_limit")
  ) {
    return makeLimit({
      category: "daily_limit",
      reason: "daily_turn_limit",
      title: "Daily limit reached",
      message:
        "You've reached your plan's daily turn limit. Upgrade your plan or add credits to continue without daily caps, or wait for tomorrow's reset.",
      scope: "personal",
      transient: false,
      httpStatus: 429,
      actionUrl: planUrl,
      secondaryUrl: creditsUrl,
    });
  }

  // Team pool exhaustion
  if (
    embeddedReason === "pool_limit" ||
    embeddedReason === "bucket_limit" ||
    lower.includes("team's credit pool") ||
    lower.includes("team credit pool") ||
    lower.includes("pool_limit")
  ) {
    return makeLimit({
      category: "team_limit",
      reason: embeddedReason ?? "pool_limit",
      title: "Team credit pool exhausted",
      message:
        "Your team has used all available credits for this period. Ask a team admin to add credits or upgrade the team plan.",
      scope: "team",
      transient: false,
      httpStatus: 429,
      actionUrl: teamUrl,
    });
  }

  // Team plan required (402)
  if (
    embeddedReason === "team_plan_required" ||
    lower.includes("team has no active credit plan") ||
    lower.includes("team doesn't have an active credit plan") ||
    lower.includes("team has no credit until you buy a team plan") ||
    httpStatus === 402
  ) {
    return makeLimit({
      category: "team_limit",
      reason: "team_plan_required",
      title: "Team plan required",
      message:
        "This team doesn't have an active credit plan yet. Purchase a team plan to start using RayuCode in this workspace.",
      scope: "team",
      transient: false,
      httpStatus: 402,
      actionUrl: planUrl,
    });
  }

  // API key credit cap
  if (
    embeddedReason === "api_key_credit_limit" ||
    lower.includes("api key credit limit") ||
    lower.includes("api_key_credit_limit")
  ) {
    return makeLimit({
      category: "api_key_limit",
      reason: "api_key_credit_limit",
      title: "API key credit limit reached",
      message:
        "This API key has reached its credit spending cap for the current billing period. Raise the key's limit or switch to another key to continue.",
      scope: "api_key",
      transient: false,
      httpStatus: 429,
      creditLimit: embeddedCreditLimit,
      actionUrl: apiKeysUrl,
    });
  }

  // API key RPM limit
  if (
    embeddedReason === "api_key_rpm_limit" ||
    embeddedReason === "api_key_rate_limit" ||
    lower.includes("api key rate limit")
  ) {
    return makeLimit({
      category: "rate_limit",
      reason: "api_key_rpm_limit",
      title: "API key rate limit reached",
      message:
        "Too many requests were sent with this API key in the last minute. Wait a moment and retry, or adjust the key's rate limit.",
      scope: "api_key",
      transient: true,
      httpStatus: 429,
      resetSeconds: parsedReset ?? 60,
      actionUrl: apiKeysUrl,
    });
  }

  // Personal monthly / period credit exhaustion (explicit Rayu billing markers)
  if (
    embeddedReason === "period_limit" ||
    lower.includes("credit limit for this billing period") ||
    lower.includes("monthly credit limit reached") ||
    lower.includes("credit limit reached") ||
    lower.includes("credit balance is too low") ||
    lower.includes("credits have run out") ||
    lower.includes("insufficient credit") ||
    lower.includes("out of credits")
  ) {
    return makeLimit({
      category: "credit_limit",
      reason: "period_limit",
      title: "Monthly credit limit reached",
      message: `You've used all available credits for this billing period. Upgrade your plan at ${planUrl} or add top-up credits at ${creditsUrl} to continue, or wait for your plan to renew.`,
      scope: "personal",
      transient: false,
      httpStatus: 429,
      actionUrl: planUrl,
      secondaryUrl: creditsUrl,
    });
  }

  // Upstream model quota / capacity exhaustion (Rayu-only: do not claim user's Rayu credits ran out)
  if (
    lower.includes("provider quota") ||
    lower.includes("quota_exceeded") ||
    lower.includes("quota exceeded") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("usage_limit_reached") ||
    lower.includes("insufficient_quota")
  ) {
    const cleanDetail = stripHttpNoise(bodyOnly).replace(/[.!?\s]+$/, "");
    return makeLimit({
      category: "provider_limit",
      reason: embeddedReason ?? "provider_quota_exceeded",
      title: "Model quota limit reached",
      message: cleanDetail
        ? `${cleanDetail}. Switch to another Rayu model or try again shortly.`
        : "This model has reached its upstream quota or capacity limit. Switch to another Rayu model or try again shortly.",
      scope: "personal",
      transient: true,
      httpStatus: httpStatus ?? 429,
    });
  }

  // Concurrency / short-window / ingress transient 429s
  if (
    embeddedReason === "concurrency" ||
    lower.includes("concurrency limit") ||
    lower.includes("too many concurrent requests")
  ) {
    return makeLimit({
      category: "rate_limit",
      reason: "concurrency",
      title: "Too many active requests",
      message:
        "Another request is already running on your account. This is a temporary concurrency limit, not your credit balance.",
      scope: embeddedScope ?? "personal",
      transient: true,
      httpStatus: 429,
      resetSeconds: parsedReset ?? 2,
    });
  }

  if (
    embeddedReason === "requests" ||
    embeddedReason === "account_rate_limit" ||
    embeddedReason === "ingress_rate_limit" ||
    embeddedReason === "metadata_rate_limit" ||
    lower.includes("not your credit balance") ||
    lower.includes("too many requests to the rayu gateway") ||
    (embeddedTransient === true && (httpStatus === undefined || httpStatus === 429))
  ) {
    return makeLimit({
      category: "rate_limit",
      reason: embeddedReason ?? "requests",
      title: "Temporarily rate limited",
      message:
        "Requests are arriving faster than the short-term rate limit allows. This is a temporary pause, not your credit balance.",
      scope: embeddedScope ?? "personal",
      transient: true,
      httpStatus: 429,
      resetSeconds: parsedReset ?? 30,
    });
  }

  // Upstream provider rate limit (429)
  if (
    lower.includes("model provider is rate limiting") ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit_exceeded") ||
    httpStatus === 429
  ) {
    return makeLimit({
      category: "provider_limit",
      reason: "provider_rate_limited",
      title: "Model temporarily busy",
      message:
        "The model provider is rate-limiting requests right now. Wait a moment and retry, or switch to another model.",
      scope: "personal",
      transient: true,
      httpStatus: 429,
      resetSeconds: parsedReset ?? 30,
    });
  }

  // Plan / API key model availability
  if (
    lower.includes("not available on your current rayu plan") ||
    lower.includes("not available on your plan") ||
    lower.includes("not included on your plan") ||
    lower.includes("not enabled on your current plan")
  ) {
    return makeLimit({
      category: "plan_access",
      reason: embeddedReason ?? "plan_model_not_available",
      title: "Model not included on your plan",
      message: stripHttpNoise(bodyOnly),
      scope: "personal",
      transient: false,
      httpStatus: 403,
      modelCode,
      actionUrl: planUrl,
      secondaryUrl: creditsUrl,
    });
  }

  if (
    lower.includes("not allowed for this api key") ||
    lower.includes("api key does not have access to")
  ) {
    return makeLimit({
      category: "plan_access",
      reason: "api_key_model_not_allowed",
      title: "Model not allowed for this API key",
      message: stripHttpNoise(bodyOnly),
      scope: "api_key",
      transient: false,
      httpStatus: 403,
      modelCode,
      actionUrl: apiKeysUrl,
    });
  }

  if (stopReason === "limit_reached") {
    return makeLimit({
      category: "credit_limit",
      reason: "limit_reached",
      title: "Usage limit reached",
      message: stripHttpNoise(bodyOnly),
      scope: "personal",
      transient: false,
      actionUrl: planUrl,
    });
  }

  // --- Family B: Real Errors -------------------------------------------------

  if (
    code === "auth_required" ||
    httpStatus === 401 ||
    lower.includes("session expired") ||
    lower.includes("not signed in") ||
    lower.includes("invalid api key") ||
    lower.includes("api key rejected") ||
    lower.includes("authentication required")
  ) {
    const isApiKey = lower.includes("api key");
    return {
      severity: "error",
      category: "auth_required",
      reason: isApiKey ? "invalid_api_key" : "session_expired",
      title: isApiKey ? "Invalid API key" : "Session expired",
      message: isApiKey
        ? "Your Rayu API key was rejected (invalid, revoked, or expired). Update your API key or sign in with your Rayu account to continue."
        : "Your Rayu sign-in has expired. Sign in again to continue — your conversation is preserved.",
      scope: isApiKey ? "api_key" : "personal",
      httpStatus: httpStatus ?? 401,
      code: code ?? "auth_required",
      requestId,
      rawMessage: rawText,
      actionUrl: isApiKey ? apiKeysUrl : undefined,
    };
  }

  if (lower.includes("account is suspended") || lower.includes("account is banned") || lower.includes("account is disabled")) {
    return {
      severity: "error",
      category: "account_inactive",
      reason: "account_inactive",
      title: "Account unavailable",
      message: stripHttpNoise(bodyOnly),
      httpStatus: httpStatus ?? 403,
      code,
      requestId,
      rawMessage: rawText,
      actionUrl: settingsUrl,
    };
  }

  if (
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    lower.includes("high demand") ||
    lower.includes("high volume") ||
    lower.includes("temporarily unavailable") ||
    lower.includes("provider_unavailable") ||
    lower.includes("gateway_capacity") ||
    lower.includes("overloaded")
  ) {
    return {
      severity: "error",
      category: "service_unavailable",
      reason: embeddedReason ?? "service_unavailable",
      title: "Service temporarily unavailable",
      message:
        "The AI service is experiencing high demand or a brief interruption. No credits were charged — please retry shortly.",
      transient: true,
      httpStatus,
      code,
      requestId,
      rawMessage: rawText,
    };
  }

  if (
    lower.includes("connection to rayu daemon lost") ||
    lower.includes("daemon connection closed") ||
    lower.includes("local engine disconnected")
  ) {
    return {
      severity: "error",
      category: "network",
      reason: "daemon_disconnected",
      title: "Local engine disconnected",
      message:
        "Lost connection to the local Rayu engine process. Your prompt and conversation history are safe.",
      transient: true,
      httpStatus,
      code,
      requestId,
      rawMessage: rawText,
    };
  }

  const connectionProblem = describeConnectionProblem(lower);
  if (connectionProblem) {
    return {
      severity: "error",
      category: "network",
      ...connectionProblem,
      transient: true,
      httpStatus,
      code,
      requestId,
      rawMessage: rawText,
    };
  }

  if (
    lower.includes("timed out") ||
    lower.includes("network") ||
    lower.includes("econnrefused") ||
    lower.includes("econnreset") ||
    lower.includes("stream stalled") ||
    lower.includes("failed to send rayu gateway request")
  ) {
    return {
      severity: "error",
      category: "network",
      reason: "connection_interrupted",
      title: "Connection interrupted",
      message:
        "Lost connection before the response completed. Your prompt and conversation history are safe.",
      transient: true,
      httpStatus,
      code,
      requestId,
      rawMessage: rawText,
    };
  }

  if (
    httpStatus === 400 ||
    httpStatus === 413 ||
    httpStatus === 422 ||
    lower.includes("cannot read images") ||
    lower.includes("does not support extended thinking") ||
    lower.includes("body too large")
  ) {
    const title = lower.includes("cannot read images")
      ? "Model doesn't support images"
      : lower.includes("extended thinking")
        ? "Model doesn't support extended thinking"
        : httpStatus === 413 || lower.includes("body too large")
          ? "Request too large"
          : "Request couldn't be processed";
    return {
      severity: "error",
      category: "invalid_request",
      reason: embeddedReason,
      title,
      message: stripHttpNoise(bodyOnly),
      httpStatus,
      code,
      requestId,
      rawMessage: rawText,
    };
  }

  return {
    severity: "error",
    category: "internal",
    reason: stopReason === "crash" ? "crash" : embeddedReason,
    title: "Something went wrong",
    message: stripHttpNoise(bodyOnly) || "The turn stopped unexpectedly. Please try again.",
    httpStatus,
    code,
    requestId,
    rawMessage: rawText,
  };
}

/**
 * Merge a paired `turn_stopped` notice and subsequent `error` notice for the same
 * turn so the UI renders ONE clean card, keeping the richer structured metadata.
 */
export function mergeTurnNotices(
  existing: MessageTurnNotice | undefined,
  incoming: MessageTurnNotice,
): MessageTurnNotice {
  if (!existing) return incoming;
  const existingIsStructured = STRUCTURED_NOTICES.has(existing);
  const incomingIsStructured = STRUCTURED_NOTICES.has(incoming);
  const keepExistingPrimary =
    (existing.severity === "limit" && incoming.severity !== "limit") ||
    (existingIsStructured && !incomingIsStructured) ||
    (Boolean(existing.reason && existing.reason !== "limit_reached") &&
      (!incoming.reason || incoming.reason === "limit_reached") &&
      existing.severity === incoming.severity);

  if (keepExistingPrimary) {
    const merged: MessageTurnNotice = {
      ...existing,
      resetSeconds: existing.resetSeconds ?? incoming.resetSeconds,
      resetAtMs: existing.resetAtMs ?? incoming.resetAtMs,
      requestId: existing.requestId ?? incoming.requestId,
      actionUrl: existing.actionUrl ?? incoming.actionUrl,
      secondaryUrl: existing.secondaryUrl ?? incoming.secondaryUrl,
      modelCode: existing.modelCode ?? incoming.modelCode,
      httpStatus: existing.httpStatus ?? incoming.httpStatus,
      rawMessage: existing.rawMessage ?? incoming.rawMessage,
      canEnableUseAllCredits:
        existing.canEnableUseAllCredits || incoming.canEnableUseAllCredits,
    };
    if (existingIsStructured) STRUCTURED_NOTICES.add(merged);
    return merged;
  }

  const merged: MessageTurnNotice = {
    ...existing,
    ...incoming,
    resetSeconds: incoming.resetSeconds ?? existing.resetSeconds,
    resetAtMs: incoming.resetAtMs ?? existing.resetAtMs,
    requestId: incoming.requestId ?? existing.requestId,
    actionUrl: incoming.actionUrl ?? existing.actionUrl,
    secondaryUrl: incoming.secondaryUrl ?? existing.secondaryUrl,
    modelCode: incoming.modelCode ?? existing.modelCode,
    httpStatus: incoming.httpStatus ?? existing.httpStatus,
    rawMessage: incoming.rawMessage ?? existing.rawMessage,
    canEnableUseAllCredits:
      incoming.canEnableUseAllCredits || existing.canEnableUseAllCredits,
  };
  if (incomingIsStructured || existingIsStructured) STRUCTURED_NOTICES.add(merged);
  return merged;
}

/** Short calm summary for pre-acceptance composer toast notifications. */
export function formatTurnNoticeToast(notice: MessageTurnNotice): {
  level: "warning" | "error";
  title: string;
  description?: string;
} {
  if (notice.severity === "limit") {
    const resetText =
      notice.resetSeconds && notice.resetSeconds > 0
        ? notice.transient
          ? ` Retry ${formatResetEta(notice.resetSeconds)}.`
          : notice.reason === "period_limit"
            ? ` Renews ${formatResetEta(notice.resetSeconds)}.`
            : ` Resets ${formatResetEta(notice.resetSeconds)}.`
        : "";
    return {
      level: "warning",
      title: notice.title,
      description: `${notice.message}${resetText}`.trim(),
    };
  }
  return {
    level: "error",
    title: notice.title,
    description: notice.message,
  };
}

export interface TurnNoticeToastSink {
  warning: (message: string, data?: { description?: string }) => unknown;
  error: (message: string, data?: { description?: string }) => unknown;
}

/** Emit a calm warning (limits) or soft error toast from a normalized `TurnNotice`. */
export function showTurnNoticeToast(
  toastSink: TurnNoticeToastSink,
  notice: MessageTurnNotice,
  options?: { descriptionSuffix?: string },
): void {
  const formatted = formatTurnNoticeToast(notice);
  const baseDesc = formatted.description ?? "";
  const description = options?.descriptionSuffix
    ? `${baseDesc}${baseDesc ? " " : ""}${options.descriptionSuffix}`
    : baseDesc || undefined;
  if (formatted.level === "warning") {
    toastSink.warning(formatted.title, description ? { description } : undefined);
  } else {
    toastSink.error(formatted.title, description ? { description } : undefined);
  }
}

/** Map a `model_access` notice to the shared `ModelAccessModal` prompt payload. */
export function toModelAccessPromptPayload(
  notice: MessageTurnNotice,
  sessionId?: string,
): {
  modelCode: string;
  accessStatus: string;
  requestUrl?: string;
  message: string;
  sessionId?: string;
} {
  const code = notice.reason ?? notice.code;
  const accessStatus =
    code === "model_policy_acceptance_required"
      ? "policy_acceptance_required"
      : code === "model_access_request_pending"
        ? "request_pending"
        : code === "model_identity_verification_required"
          ? "identity_verification_required"
          : code === "model_permission_required"
            ? "permission_required"
            : "request_required";
  return {
    modelCode: notice.modelCode || "restricted-model",
    accessStatus,
    ...(notice.actionUrl ? { requestUrl: notice.actionUrl } : {}),
    message: notice.message,
    ...(sessionId ? { sessionId } : {}),
  };
}

const GOVERNANCE_DETAIL_CODES = new Set([
  "model_access_request_required",
  "model_access_request_pending",
  "model_policy_acceptance_required",
  "model_identity_verification_required",
  "model_permission_required",
]);

/**
 * Shared parser for Desktop & VS Code harness adapters to detect restricted-model
 * governance blocks from a wire frame (`turn_stopped` / `error`) or fallback text.
 */
export function extractModelAccessBlockedFromFrame(
  frame: Record<string, unknown>,
  settledMessage: string,
): {
  code: string;
  modelCode?: string;
  requestUrl?: string;
  message: string;
} | null {
  const frameNotice =
    frame.notice && typeof frame.notice === "object" && !Array.isArray(frame.notice)
      ? (frame.notice as Record<string, unknown>)
      : null;
  const detailCode =
    typeof frame.detail_code === "string" && frame.detail_code.trim()
      ? frame.detail_code.trim()
      : typeof frameNotice?.reason === "string" && frameNotice.reason.trim()
        ? frameNotice.reason.trim()
        : typeof frameNotice?.code === "string" && frameNotice.code.trim()
          ? frameNotice.code.trim()
          : "";
  const frameModelCode =
    typeof frame.model_code === "string" && frame.model_code.trim()
      ? frame.model_code.trim()
      : typeof frameNotice?.model_code === "string" && frameNotice.model_code.trim()
        ? frameNotice.model_code.trim()
        : undefined;
  const frameRequestUrl =
    typeof frame.request_url === "string" && frame.request_url.trim()
      ? frame.request_url.trim()
      : typeof frameNotice?.action_url === "string" && frameNotice.action_url.trim()
        ? frameNotice.action_url.trim()
        : undefined;

  const lower = settledMessage.toLowerCase();
  const urlMatch = settledMessage.match(
    /https?:\/\/[^\s"'<>)]+\/dashboard\/models\/request\/([^\s"'<>)?#]+)/i,
  );
  const inferredUrl = urlMatch?.[0];
  let inferredModelCode: string | undefined;
  if (urlMatch?.[1]) {
    try {
      inferredModelCode = decodeURIComponent(urlMatch[1]);
    } catch {
      inferredModelCode = urlMatch[1];
    }
  }
  if (!inferredModelCode) {
    const quoted = settledMessage.match(/model\s+["']([^"']+)["']/i);
    if (quoted?.[1]) inferredModelCode = quoted[1].trim();
  }

  let code = GOVERNANCE_DETAIL_CODES.has(detailCode) ? detailCode : "";
  if (!code) {
    if (
      lower.includes("model_policy_acceptance_required") ||
      lower.includes("accept the active usage policy") ||
      lower.includes("usage policy acceptance")
    ) {
      code = "model_policy_acceptance_required";
    } else if (
      lower.includes("model_access_request_pending") ||
      lower.includes("pending administrator review") ||
      lower.includes("pending rayucode team review")
    ) {
      code = "model_access_request_pending";
    } else if (
      lower.includes("model_identity_verification_required") ||
      lower.includes("identity verification")
    ) {
      code = "model_identity_verification_required";
    } else if (
      lower.includes("model_access_request_required") ||
      lower.includes("/dashboard/models/request/")
    ) {
      code = "model_access_request_required";
    } else if (
      lower.includes("model_permission_required") ||
      lower.includes("don't have permission to use model") ||
      lower.includes("request access from the rayucode team")
    ) {
      code = "model_permission_required";
    }
  }
  if (!code) return null;

  return {
    code,
    modelCode: frameModelCode ?? inferredModelCode,
    requestUrl: frameRequestUrl ?? inferredUrl,
    message: settledMessage,
  };
}
