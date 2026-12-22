import * as React from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Gauge,
  KeyRound,
  Lock,
  LogIn,
  RotateCcw,
  Sparkles,
} from "lucide-react";

import { useMessageHost } from "../adapter/MessageHostContext";
import { cn } from "../helpers/cn";
import { formatCountdownSeconds, formatResetEta } from "../lib/turn-notice";
import type { MessageTurnNotice } from "../types";

export interface TurnNoticeCardProps {
  notice: MessageTurnNotice;
  onRetry?: () => void;
  className?: string;
}

function NoticeIcon({ notice }: { notice: MessageTurnNotice }) {
  const iconClass =
    notice.severity === "limit"
      ? "mt-0.5 size-4 shrink-0 text-warn"
      : "mt-0.5 size-4 shrink-0 text-danger";

  if (notice.severity === "error") {
    if (notice.category === "auth_required") {
      return <LogIn className={iconClass} aria-hidden="true" />;
    }
    return <AlertCircle className={iconClass} aria-hidden="true" />;
  }

  switch (notice.category) {
    case "pacing_limit":
      return <Gauge className={iconClass} aria-hidden="true" />;
    case "credit_limit":
    case "team_limit":
      return <CreditCard className={iconClass} aria-hidden="true" />;
    case "api_key_limit":
      return <KeyRound className={iconClass} aria-hidden="true" />;
    case "model_access":
    case "plan_access":
      return <Lock className={iconClass} aria-hidden="true" />;
    case "custom_model_notice":
      return <AlertCircle className={iconClass} aria-hidden="true" />;
    default:
      return <Clock className={iconClass} aria-hidden="true" />;
  }
}

export const TurnNoticeCard = React.memo(function TurnNoticeCard({
  notice,
  onRetry,
  className,
}: TurnNoticeCardProps) {
  const host = useMessageHost();
  const isLimit = notice.severity === "limit";

  // Live 1-second countdown for short transient rate limits (no sync setState in effect)
  const initialRemaining =
    notice.transient && notice.resetSeconds && notice.resetSeconds > 0
      ? Math.ceil(notice.resetSeconds)
      : 0;
  const [tickState, setTickState] = React.useState<{
    resetAtMs?: number;
    remainingSec: number;
  }>(() => ({
    resetAtMs: notice.resetAtMs,
    remainingSec: initialRemaining,
  }));
  const countdownSec = notice.transient
    ? tickState.resetAtMs === notice.resetAtMs
      ? tickState.remainingSec
      : initialRemaining
    : 0;

  React.useEffect(() => {
    const resetAtMs = notice.resetAtMs;
    if (!notice.transient || !resetAtMs) return;
    const timer = window.setInterval(() => {
      const rem = Math.max(0, Math.ceil((resetAtMs - Date.now()) / 1000));
      setTickState({ resetAtMs, remainingSec: rem });
      if (rem <= 0) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [notice.transient, notice.resetAtMs]);

  // Inline 1-step confirmation for "Use all credits" (one-way lock until billing renewal)
  const [confirmingUnlock, setConfirmingUnlock] = React.useState(false);
  const [unlocking, setUnlocking] = React.useState(false);
  const [unlocked, setUnlocked] = React.useState(false);
  const [unlockError, setUnlockError] = React.useState<string | null>(null);

  // Collapsible technical Details disclosure (only shown on real errors)
  const [detailsOpen, setDetailsOpen] = React.useState(false);

  const handleConfirmUseAllCredits = async () => {
    if (!host.onEnableUseAllCredits || unlocking) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      const result = await host.onEnableUseAllCredits();
      if (result === false) {
        setUnlockError("Could not update pacing mode. Please try in your dashboard.");
      } else {
        setUnlocked(true);
        setConfirmingUnlock(false);
        host.onNotify?.(
          "Use all credits enabled — credit pacing is off until your next billing renewal.",
          "success",
        );
      }
    } catch (err) {
      setUnlockError(
        err instanceof Error && err.message
          ? err.message
          : "Could not update pacing mode. Please try in your dashboard.",
      );
    } finally {
      setUnlocking(false);
    }
  };

  const resetBadge = React.useMemo(() => {
    if (notice.transient && notice.resetAtMs) {
      return countdownSec > 0
        ? `Retry in ${formatCountdownSeconds(countdownSec)}`
        : "Ready to retry";
    }
    if (notice.resetSeconds && notice.resetSeconds > 0) {
      const eta = formatResetEta(notice.resetSeconds);
      if (notice.transient) return `Retry ${eta}`;
      if (notice.reason === "period_limit") return `Renews ${eta}`;
      return `Resets ${eta}`;
    }
    if (notice.reason === "daily_turn_limit") {
      return "Resets at 00:00 UTC";
    }
    return null;
  }, [notice.transient, notice.resetAtMs, notice.resetSeconds, notice.reason, countdownSec]);

  const hasTechnicalDetails =
    !isLimit &&
    Boolean(
      notice.httpStatus ||
        notice.code ||
        notice.reason ||
        notice.requestId ||
        (notice.rawMessage && notice.rawMessage.trim() !== notice.message.trim()),
    );

  const showSwitchModel =
    Boolean(host.onOpenModelPicker) &&
    (notice.category === "provider_limit" ||
      notice.category === "plan_access" ||
      notice.category === "model_access" ||
      notice.category === "custom_model_notice" ||
      notice.category === "service_unavailable" ||
      (notice.category === "invalid_request" &&
        (notice.reason === "model_no_image_support" ||
          notice.reason === "model_no_thinking_support")));

  const showRetry =
    Boolean(onRetry) &&
    (unlocked ||
      notice.transient ||
      notice.category === "service_unavailable" ||
      notice.category === "network" ||
      notice.category === "internal");

  const primaryBtnClass =
    "inline-flex items-center gap-1.5 rounded-lg border border-brand/50 bg-brand px-2.5 py-1 text-[12px] font-medium text-brand-ink shadow-bevel-primary transition-colors hover:bg-brand-bright disabled:opacity-50";
  const secondaryBtnClass =
    "inline-flex items-center gap-1.5 rounded-lg border border-hairline-strong bg-raised px-2.5 py-1 text-[12px] font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50";

  return (
    <div
      role={isLimit ? "status" : "alert"}
      data-slot={isLimit ? "turn-notice-card" : "turn-error-card"}
      data-testid={isLimit ? "turn-notice-card" : "turn-error-card"}
      data-notice-category={notice.category}
      data-notice-reason={notice.reason ?? ""}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-[1.5]",
        isLimit
          ? "border-warn/35 bg-warn-soft text-ink"
          : "border-danger/30 bg-danger-soft text-ink",
        className,
      )}
    >
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <NoticeIcon notice={notice} />
          <span className="font-semibold tracking-tight text-ink">
            {notice.title}
          </span>
        </div>
        {resetBadge && (
          <span
            data-testid="turn-notice-reset-badge"
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums",
              isLimit
                ? "border-warn/30 bg-raised/80 text-ink"
                : "border-danger/25 bg-raised/80 text-ink",
            )}
          >
            <Clock className="size-3 shrink-0 text-muted-ink" aria-hidden="true" />
            {resetBadge}
          </span>
        )}
      </div>

      {/* Calm explanation body (renders inline https:// links as clickable buttons) */}
      <p className="m-0 pl-6 text-[12.5px] leading-[1.55] text-body break-words">
        {notice.message.split(/(https?:\/\/[^\s)>,]+)/g).map((part, idx) => {
          if (!/^https?:\/\//i.test(part)) {
            return <React.Fragment key={idx}>{part}</React.Fragment>;
          }
          const trailingMatch = part.match(/[.,;:!?]+$/);
          const trailing = trailingMatch ? trailingMatch[0] : "";
          const cleanUrl = trailing ? part.slice(0, -trailing.length) : part;
          return (
            <React.Fragment key={`${idx}-${cleanUrl}`}>
              <button
                type="button"
                onClick={() => host.onOpenExternalUrl(cleanUrl)}
                className="inline cursor-pointer font-medium text-ink underline decoration-ink/40 underline-offset-2 hover:decoration-ink"
              >
                {cleanUrl}
              </button>
              {trailing}
            </React.Fragment>
          );
        })}
      </p>

      {/* Inline 1-step confirmation for "Use all credits" */}
      {confirmingUnlock && !unlocked && (
        <div
          data-testid="use-all-credits-confirm"
          className="ml-6 flex flex-col gap-2 rounded-lg border border-warn/30 bg-inset p-2.5 text-[12px] text-body"
        >
          <p className="m-0">
            Turning on <strong className="font-semibold text-ink">Use all credits</strong> disables
            5-hour and weekly credit pacing so you can spend your remaining monthly balance now.
            Pacing stays off until your next billing renewal.
          </p>
          {unlockError && (
            <p className="m-0 text-[12px] text-danger">{unlockError}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={unlocking}
              onClick={handleConfirmUseAllCredits}
              className={primaryBtnClass}
              data-testid="confirm-use-all-credits-btn"
            >
              <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
              {unlocking ? "Enabling..." : "Confirm & unlock"}
            </button>
            <button
              type="button"
              disabled={unlocking}
              onClick={() => {
                setConfirmingUnlock(false);
                setUnlockError(null);
              }}
              className={secondaryBtnClass}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {unlocked && (
        <p className="m-0 pl-6 text-[12px] font-medium text-ink">
          Use all credits is now enabled. You can retry your message below.
        </p>
      )}

      {/* Action buttons + Details toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pl-6">
        <div className="flex flex-wrap items-center gap-2">
          {/* Pacing: in-app "Use all credits" */}
          {notice.canEnableUseAllCredits &&
            !unlocked &&
            !confirmingUnlock &&
            host.onEnableUseAllCredits && (
              <button
                type="button"
                onClick={() => setConfirmingUnlock(true)}
                className={primaryBtnClass}
                data-testid="use-all-credits-btn"
              >
                <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                Use all credits
              </button>
            )}

          {/* Pacing fallback link when in-app toggle isn't available */}
          {notice.canEnableUseAllCredits &&
            !unlocked &&
            !host.onEnableUseAllCredits &&
            (notice.secondaryUrl || notice.actionUrl) && (
              <button
                type="button"
                onClick={() =>
                  host.onOpenExternalUrl((notice.secondaryUrl || notice.actionUrl)!)
                }
                className={primaryBtnClass}
              >
                Use all credits
                <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
              </button>
            )}

          {/* Pacing: direct dashboard link alongside Use all credits */}
          {notice.canEnableUseAllCredits &&
            !unlocked &&
            host.onEnableUseAllCredits &&
            notice.secondaryUrl && (
              <button
                type="button"
                onClick={() => host.onOpenExternalUrl(notice.secondaryUrl!)}
                className={secondaryBtnClass}
                data-testid="open-usage-dashboard-btn"
              >
                Usage dashboard
                <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
              </button>
            )}

          {/* Pacing: View usage */}
          {notice.category === "pacing_limit" && host.onOpenUsageView && (
            <button
              type="button"
              onClick={() => host.onOpenUsageView?.()}
              className={secondaryBtnClass}
              data-testid="view-usage-btn"
            >
              View usage
            </button>
          )}

          {/* Monthly credit / daily turn / personal plan limits: Upgrade + Top up */}
          {(notice.category === "credit_limit" ||
            notice.category === "daily_limit" ||
            (notice.category === "plan_access" && notice.scope !== "api_key")) && (
            <>
              {notice.actionUrl && (
                <button
                  type="button"
                  onClick={() => host.onOpenExternalUrl(notice.actionUrl!)}
                  className={primaryBtnClass}
                  data-testid="upgrade-plan-btn"
                >
                  Upgrade plan
                  <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                </button>
              )}
              {notice.secondaryUrl && (
                <button
                  type="button"
                  onClick={() => host.onOpenExternalUrl(notice.secondaryUrl!)}
                  className={secondaryBtnClass}
                  data-testid="top-up-credits-btn"
                >
                  Top up credits
                  <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                </button>
              )}
            </>
          )}

          {/* Team pool / team pacing / team plan required */}
          {(notice.category === "team_limit" ||
            (notice.category === "pacing_limit" && notice.scope === "team")) &&
            notice.actionUrl && (
              <button
                type="button"
                onClick={() => host.onOpenExternalUrl(notice.actionUrl!)}
                className={primaryBtnClass}
                data-testid="open-team-dashboard-btn"
              >
                {notice.reason === "team_plan_required"
                  ? "Choose a team plan"
                  : "Open team dashboard"}
                <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
              </button>
            )}

          {/* API key credit / RPM / allowlist limits */}
          {(notice.category === "api_key_limit" ||
            notice.reason === "api_key_rpm_limit" ||
            notice.reason === "api_key_model_not_allowed") &&
            notice.actionUrl && (
              <button
                type="button"
                onClick={() => host.onOpenExternalUrl(notice.actionUrl!)}
                className={
                  notice.category === "api_key_limit" ? primaryBtnClass : secondaryBtnClass
                }
                data-testid="manage-api-keys-btn"
              >
                Manage API keys
                <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
              </button>
            )}

          {/* Model access governance */}
          {notice.category === "model_access" &&
            (host.onOpenModelAccessPrompt || notice.actionUrl) && (
              <button
                type="button"
                onClick={() => {
                  if (host.onOpenModelAccessPrompt) {
                    host.onOpenModelAccessPrompt(notice);
                  } else if (notice.actionUrl) {
                    host.onOpenExternalUrl(notice.actionUrl);
                  }
                }}
                className={primaryBtnClass}
              >
                Open access details
                {!host.onOpenModelAccessPrompt && (
                  <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                )}
              </button>
            )}

          {/* Auth expired: Sign in again */}
          {notice.category === "auth_required" && host.onOpenSignIn && (
            <button
              type="button"
              onClick={() => host.onOpenSignIn?.()}
              className={primaryBtnClass}
              data-testid="sign-in-again-btn"
            >
              <LogIn className="size-3.5 shrink-0" aria-hidden="true" />
              Sign in again
            </button>
          )}

          {/* Account inactive: Account settings */}
          {notice.category === "account_inactive" && notice.actionUrl && (
            <button
              type="button"
              onClick={() => host.onOpenExternalUrl(notice.actionUrl!)}
              className={secondaryBtnClass}
            >
              Account settings
              <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
            </button>
          )}

          {/* Switch model */}
          {showSwitchModel && (
            <button
              type="button"
              onClick={() => host.onOpenModelPicker?.()}
              className={
                notice.category === "provider_limit" ||
                notice.category === "custom_model_notice"
                  ? primaryBtnClass
                  : secondaryBtnClass
              }
              data-testid="switch-model-btn"
            >
              <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden="true" />
              Switch model
            </button>
          )}

          {/* Retry (transient limits, unlocked pacing, or retryable errors) */}
          {showRetry && (
            <button
              type="button"
              onClick={onRetry}
              className={
                unlocked || (!showSwitchModel && notice.transient)
                  ? primaryBtnClass
                  : secondaryBtnClass
              }
              data-testid="turn-notice-retry-btn"
            >
              <RotateCcw className="size-3.5 shrink-0" aria-hidden="true" />
              {countdownSec > 0
                ? `Retry (${formatCountdownSeconds(countdownSec)})`
                : "Retry"}
            </button>
          )}
        </div>

        {/* Collapsible Details disclosure (real errors only) */}
        {hasTechnicalDetails && (
          <button
            type="button"
            onClick={() => setDetailsOpen((prev) => !prev)}
            aria-expanded={detailsOpen}
            data-testid="turn-error-details-toggle"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-muted-ink transition-colors hover:text-ink"
          >
            {detailsOpen ? (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            Details
          </button>
        )}
      </div>

      {/* Expanded technical diagnostics */}
      {hasTechnicalDetails && detailsOpen && (
        <div
          data-testid="turn-error-details"
          className="ml-6 flex flex-col gap-1.5 rounded-lg border border-hairline bg-inset px-3 py-2 font-mono text-[11.5px] text-muted-ink"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {notice.httpStatus && <span>HTTP {notice.httpStatus}</span>}
              {notice.code && <span>code: {notice.code}</span>}
              {notice.reason && <span>reason: {notice.reason}</span>}
            </div>
            {notice.requestId && (
              <button
                type="button"
                onClick={() =>
                  host.onCopyText(notice.requestId!, "Copied request ID")
                }
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-ink hover:bg-hover hover:text-ink"
                title="Copy request ID"
              >
                <Copy className="size-3 shrink-0" aria-hidden="true" />
                {notice.requestId}
              </button>
            )}
          </div>
          {notice.rawMessage && notice.rawMessage.trim() !== notice.message.trim() && (
            <div className="break-all whitespace-pre-wrap text-[11px] text-muted-ink/90">
              {notice.rawMessage.trim()}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
