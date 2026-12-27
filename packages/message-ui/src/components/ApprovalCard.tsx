import { Laptop, ShieldAlert, Terminal } from "lucide-react";

import { useMessageHost } from "../adapter/MessageHostContext";
import { cn } from "../helpers/cn";
import { UiBadge, UiButton } from "../primitives";
import type {
  MessageApprovalRequest,
  MessageApprovalRiskTier,
} from "../types";

export interface ApprovalCardProps {
  request: MessageApprovalRequest;
  onDecision: (
    decision: "allow_once" | "allow_always" | "deny",
    request: MessageApprovalRequest,
  ) => void;
  queueCount?: number;
  isSubmitting?: boolean;
  className?: string;
}

function resolveRiskBadge(riskTier?: MessageApprovalRiskTier): {
  label: string;
  variant: "brand" | "info" | "warn" | "danger";
} {
  switch (riskTier) {
    case "safe":
      return { label: "Safe", variant: "brand" };
    case "bounded":
      return { label: "Bounded", variant: "info" };
    case "confirm":
      return { label: "Confirm", variant: "warn" };
    case "catastrophic":
    case "hard_deny":
      return { label: "Catastrophic", variant: "danger" };
    default:
      return { label: "Confirm", variant: "warn" };
  }
}

function formatCommandPreview(request: MessageApprovalRequest): string {
  if (request.command?.trim()) return request.command.trim();
  const desc = request.description.trim();
  const runBacktickMatch = /^Run `([\s\S]+)`$/.exec(desc);
  if (runBacktickMatch?.[1]) {
    return runBacktickMatch[1];
  }
  return desc;
}

export function ApprovalCard({
  request,
  onDecision,
  queueCount = 1,
  isSubmitting = false,
  className,
}: ApprovalCardProps) {
  const host = useMessageHost();
  const isDesktop = host.capabilities?.testIdProfile === "desktop";
  const riskMeta = resolveRiskBadge(request.riskTier);
  const previewText = formatCommandPreview(request);
  const isComputerUse =
    /\b(computer[\s_-]*use|desktop[\s_-]*|powerpoint|excel|presentation)\b/i.test(
      `${request.toolName} ${request.description}`,
    );

  return (
    <div
      data-slot="approval-card"
      data-testid={isDesktop ? "live-permission-banner" : "approval-card"}
      data-risk-tier={request.riskTier ?? "confirm"}
      className={cn(
        "rayu-card-bevel flex flex-col gap-3 rounded-xl border border-premium-hi bg-pane p-3.5 shadow-rayu-2",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "grid size-6 shrink-0 place-items-center rounded-md border border-hairline bg-inset",
              isComputerUse ? "text-info" : "text-warn",
            )}
          >
            {isComputerUse ? (
              <Laptop className="size-3.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="size-3.5" aria-hidden="true" />
            )}
          </span>
          <span className="font-mono text-xs font-semibold text-ink">
            {isComputerUse && isDesktop
              ? request.toolName.trim().toLowerCase() === "computer use"
                ? "Computer Use"
                : `Computer Use · ${request.toolName}`
              : request.toolName}
          </span>
          {queueCount > 1 ? (
            <UiBadge
              data-testid="approval-queue-badge"
              variant="outline"
              className="font-mono text-[10px]"
            >
              1 of {queueCount} pending
            </UiBadge>
          ) : null}
        </div>

        <UiBadge
          data-testid="approval-risk-badge"
          variant={riskMeta.variant}
          className="font-mono text-[10.5px]"
        >
          {riskMeta.label}
        </UiBadge>
      </div>

      <div className="flex flex-col gap-1.5">
        <p className="m-0 text-[13.5px] leading-snug font-medium text-ink">
          {request.description.trim().endsWith("?")
            ? request.description
            : request.agentName
              ? `Allow the agent “${request.agentName}” to run ${request.toolName}?`
              : `Allow RayuCode to run ${request.toolName}?`}
        </p>

        {(request.command || !request.description.trim().endsWith("?")) && (
          <div
            data-testid="approval-command-preview"
            className="flex items-center gap-2 overflow-x-auto rounded-lg border border-hairline-soft bg-inset px-3 py-2 font-mono text-xs text-body"
          >
            <Terminal
              className="size-3.5 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
            <code className="whitespace-pre">{previewText}</code>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
        {isDesktop ? (
          <>
            <UiButton
              type="button"
              variant="outline"
              size="sm"
              disabled={isSubmitting}
              data-testid="permission-always-allow-btn"
              onClick={() => onDecision("allow_always", request)}
              className="mr-auto rounded-full"
            >
              Allow for session
            </UiButton>
            <UiButton
              type="button"
              variant="destructive"
              size="sm"
              disabled={isSubmitting}
              data-testid="permission-deny-btn"
              onClick={() => onDecision("deny", request)}
              className="rounded-full"
            >
              Deny
            </UiButton>
            <UiButton
              type="button"
              variant="primary"
              size="sm"
              disabled={isSubmitting}
              data-testid="permission-allow-conversation-btn"
              onClick={() => onDecision("allow_once", request)}
              className="rounded-full"
            >
              Allow once
            </UiButton>
          </>
        ) : (
          <>
            <UiButton
              type="button"
              variant="destructive"
              size="sm"
              disabled={isSubmitting}
              data-testid="approval-deny-btn"
              onClick={() => onDecision("deny", request)}
            >
              Deny
            </UiButton>

            <UiButton
              type="button"
              variant="default"
              size="sm"
              disabled={isSubmitting}
              data-testid="approval-allow-once-btn"
              onClick={() => onDecision("allow_once", request)}
            >
              Allow once
            </UiButton>

            <UiButton
              type="button"
              variant="primary"
              size="sm"
              disabled={isSubmitting}
              data-testid="approval-allow-session-btn"
              onClick={() => onDecision("allow_always", request)}
            >
              Allow for session
            </UiButton>
          </>
        )}
      </div>
    </div>
  );
}
