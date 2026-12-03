import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ModelAccessDetailView } from "@shared/vscodeProtocol";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileCheck2,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";

import { Badge, Button } from "@/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { callRpc, cn, postToHost, useAppStore } from "@/lib";

function safeRequestUrl(raw: string | undefined, modelCode: string): string {
  const trimmed = raw?.trim();
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.toString();
      }
    } catch {
      // fall through
    }
  }
  const bare = modelCode.trim().replace(/^rayu[:/]/i, "");
  return `https://rayucode.com/dashboard/models/request/${encodeURIComponent(bare)}`;
}

export function ModelAccessModal() {
  const queryClient = useQueryClient();
  const prompt = useAppStore((s) => s.modelAccessPrompt);
  const clearPrompt = useAppStore((s) => s.clearModelAccessPrompt);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const setAccountStatus = useAppStore((s) => s.setAccountStatus);

  const [detail, setDetail] = React.useState<ModelAccessDetailView | null>(
    null,
  );
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [apiKeyOnly, setApiKeyOnly] = React.useState(false);
  const [agreeToPolicy, setAgreeToPolicy] = React.useState(false);
  const [acknowledgeRecording, setAcknowledgeRecording] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionNotice, setActionNotice] = React.useState<string | null>(null);

  const modelCode = prompt?.modelCode ?? "";
  const loadSeqRef = React.useRef(0);

  const loadDetail = React.useCallback(async (code: string) => {
    if (!code) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    setApiKeyOnly(false);
    try {
      const fetched = await callRpc("settings.account.getModelAccessDetail", {
        modelCode: code,
      });
      if (loadSeqRef.current !== seq) return;
      setDetail(fetched);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      const msg =
        err instanceof Error
          ? err.message
          : "Could not load model access details.";
      if (msg.includes("ACCOUNT_JWT_REQUIRED")) {
        setApiKeyOnly(true);
      } else {
        setLoadError(msg);
      }
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, []);

  React.useEffect(() => {
    if (!prompt?.modelCode) {
      loadSeqRef.current += 1;
      setDetail(null);
      setLoadError(null);
      setActionError(null);
      setActionNotice(null);
      setAgreeToPolicy(false);
      setAcknowledgeRecording(false);
      setApiKeyOnly(false);
      setLoading(false);
      return;
    }
    setDetail(null);
    setAgreeToPolicy(false);
    setAcknowledgeRecording(false);
    setActionError(null);
    setActionNotice(null);
    void loadDetail(prompt.modelCode);
    return () => {
      loadSeqRef.current += 1;
    };
  }, [prompt?.modelCode, prompt?.accessStatus, loadDetail]);

  if (!prompt) return null;

  const effectiveStatus = (
    detail?.accessStatus ?? prompt.accessStatus
  ).toLowerCase();
  const isPolicyMode = effectiveStatus === "policy_acceptance_required";
  const isPending = effectiveStatus === "request_pending";
  const isRejected = effectiveStatus === "request_rejected";
  const isDenied = effectiveStatus === "denied";
  const isAllowed = effectiveStatus === "allowed";

  const policy = detail?.policy ?? null;
  const recordPrompts = Boolean(policy?.recordPrompts ?? prompt.recordPrompts);
  const policyTitle =
    policy?.title ?? prompt.policyTitle ?? "Model Usage Policy & Terms";
  const policyVersion = policy?.version ?? prompt.policyVersion;
  const displayLabel = detail?.model?.label || prompt.modelLabel || modelCode;
  const requestUrl = safeRequestUrl(prompt.requestUrl, modelCode);

  const refreshAllCatalogs = async () => {
    const account = await callRpc("settings.account.refresh").catch(() => null);
    if (account) {
      setAccountStatus(account);
    }
    await callRpc("settings.models.refresh", {
      ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    }).catch(() => undefined);
    await queryClient.invalidateQueries({ queryKey: ["settings", "models"] });
  };

  const handleAcceptTerms = async () => {
    if (!policy) {
      setActionError(
        "Policy details are still loading. You can also accept on the web.",
      );
      return;
    }
    if (!agreeToPolicy) {
      setActionError("Please check the responsibility agreement to continue.");
      return;
    }
    if (policy.recordPrompts && !acknowledgeRecording) {
      setActionError(
        "Please acknowledge that prompts sent to this model are recorded for review.",
      );
      return;
    }

    setSubmitting(true);
    setActionError(null);
    setActionNotice(null);
    try {
      await callRpc("settings.account.acceptModelPolicy", {
        modelCode,
        acceptedPolicyVersion: policy.version,
        agreeToPolicy: true,
        acknowledgeRecording: policy.recordPrompts
          ? acknowledgeRecording
          : false,
      });
      await refreshAllCatalogs();
      const sid = prompt.sessionId || activeSessionId;
      if (sid) {
        await callRpc("sessions.setModel", {
          sessionId: sid,
          model: modelCode,
        }).catch(() => undefined);
      }
      toast.success(`Terms accepted — ${displayLabel} is now unlocked`);
      clearPrompt();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to accept model policy.";
      if (
        msg.includes("409") ||
        msg.toLowerCase().includes("version") ||
        msg.toLowerCase().includes("outdated")
      ) {
        setAgreeToPolicy(false);
        setAcknowledgeRecording(false);
        setActionError(
          "The policy was updated to a newer version. Reloading the latest terms for your review.",
        );
        await loadDetail(modelCode);
      } else {
        setActionError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelPending = async () => {
    setCancelling(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const updated = await callRpc(
        "settings.account.cancelModelAccessRequest",
        { modelCode },
      );
      setDetail(updated);
      await refreshAllCatalogs();
      setActionNotice(
        "Pending access request cancelled. You may submit a new request anytime.",
      );
      toast("Cancelled pending access request");
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to cancel pending request.",
      );
    } finally {
      setCancelling(false);
    }
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    setActionError(null);
    try {
      await refreshAllCatalogs();
      await loadDetail(modelCode);
      toast("Model access status refreshed");
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Dialog
      open={Boolean(prompt)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) clearPrompt();
      }}
    >
      <DialogContent
        data-testid="model-access-modal"
        className="max-w-xl border border-premium-hi bg-pane p-0 text-ink shadow-modal"
      >
        <div className="border-b border-hairline px-5 py-4">
          <DialogHeader className="space-y-1.5 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-lg border",
                  isPolicyMode
                    ? "border-brand/30 bg-brand-soft text-brand-text"
                    : isDenied || isRejected
                      ? "border-danger/30 bg-danger-soft text-danger"
                      : "border-warn/30 bg-warn-soft text-warn",
                )}
              >
                {isPolicyMode ? (
                  <FileCheck2 className="size-4" aria-hidden="true" />
                ) : isPending ? (
                  <Clock className="size-4" aria-hidden="true" />
                ) : isDenied ? (
                  <ShieldAlert className="size-4" aria-hidden="true" />
                ) : (
                  <Lock className="size-4" aria-hidden="true" />
                )}
              </span>
              <DialogTitle className="text-[15px] font-semibold text-ink">
                {isAllowed
                  ? `Access Active — ${displayLabel}`
                  : isPolicyMode
                    ? "Review & Accept Model Terms"
                    : isPending
                      ? "Access Request Pending"
                      : isRejected
                        ? "Access Request Declined"
                        : isDenied
                          ? "Model Access Revoked"
                          : "Permission Required"}
              </DialogTitle>
              {policy?.riskLevel ? (
                <Badge
                  variant={policy.riskLevel === "uncensored" ? "danger" : "warn"}
                  className="font-mono text-[10px] uppercase"
                >
                  {policy.riskLevel}
                  {policyVersion ? ` · v${policyVersion}` : ""}
                </Badge>
              ) : null}
            </div>
            <DialogDescription className="font-mono text-[11.5px] text-muted-ink">
              {modelCode}
              {policyTitle ? ` · ${policyTitle}` : ""}
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto px-5 py-4">
          {actionNotice ? (
            <div className="flex items-start gap-2 rounded-lg border border-brand/30 bg-brand-soft px-3 py-2.5 text-xs text-brand-text">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{actionNotice}</span>
            </div>
          ) : null}

          {actionError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs text-danger"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </div>
          ) : null}

          {isPolicyMode ? (
            <>
              <p className="text-xs leading-relaxed text-body">
                You have permission to use{" "}
                <code className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] text-ink">
                  {modelCode}
                </code>
                , but before your first request (or after a policy update) you
                must accept its Terms &amp; Conditions. RayuCode provides
                technical model access only — you use this model strictly at your
                own responsibility.
              </p>

              {recordPrompts ? (
                <div className="flex items-start gap-2.5 rounded-lg border border-warn/35 bg-warn-soft px-3 py-2.5 text-xs leading-relaxed text-warn">
                  <Eye className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div>
                    <div className="font-semibold">
                      Prompt Audit Recording Active
                    </div>
                    <p className="mt-0.5 text-[11.5px] opacity-90">
                      {policy?.recordingDisclosure ||
                        "All prompts and conversation inputs sent to this model are synchronously captured and stored for review by authorized RayuCode Administrators."}
                      {policy?.promptRetentionDays
                        ? ` Retention: ${policy.promptRetentionDays} days.`
                        : ""}
                    </p>
                  </div>
                </div>
              ) : null}

              {apiKeyOnly ? (
                <div className="rounded-lg border border-warn/30 bg-warn-soft p-3 text-xs leading-relaxed text-warn">
                  You are authenticated with an API key. Sign in with your Rayu
                  account or open the Web portal below to review and accept these
                  terms, then click Refresh.
                </div>
              ) : loading ? (
                <div className="flex items-center gap-2 rounded-lg border border-hairline bg-inset p-4 text-xs text-muted-ink">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  <span>Loading active usage policy terms…</span>
                </div>
              ) : loadError ? (
                <div className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-xs text-danger">
                  Could not fetch full terms ({loadError}). You can review and
                  accept on the Web portal below.
                </div>
              ) : policy ? (
                <>
                  <div
                    tabIndex={0}
                    aria-label="Model usage policy terms"
                    className="max-h-56 overflow-y-auto rounded-lg border border-hairline bg-inset p-3.5 text-xs leading-relaxed whitespace-pre-wrap text-body"
                  >
                    {policy.content}
                  </div>

                  <div className="space-y-2.5 rounded-lg border border-hairline bg-raised p-3.5">
                    <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-ink select-none">
                      <input
                        type="checkbox"
                        data-testid="model-access-agree-checkbox"
                        checked={agreeToPolicy}
                        onChange={(e) => setAgreeToPolicy(e.target.checked)}
                        className="mt-0.5 size-4 shrink-0 accent-brand"
                      />
                      <span>
                        I have read and agree to{" "}
                        <strong>
                          {policy.title} (v{policy.version})
                        </strong>
                        . I understand RayuCode provides technical model access
                        only and I accept sole legal, ethical, and operational
                        responsibility for all prompts and outputs.
                      </span>
                    </label>

                    {policy.recordPrompts ? (
                      <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-ink select-none">
                        <input
                          type="checkbox"
                          data-testid="model-access-recording-checkbox"
                          checked={acknowledgeRecording}
                          onChange={(e) =>
                            setAcknowledgeRecording(e.target.checked)
                          }
                          className="mt-0.5 size-4 shrink-0 accent-brand"
                        />
                        <span>
                          I acknowledge and consent that{" "}
                          <strong>all prompts and input context</strong> I send
                          to <code className="font-mono text-[11px]">{modelCode}</code>{" "}
                          are recorded and stored for administrator compliance
                          review.
                        </span>
                      </label>
                    ) : null}
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-body">
                {isAllowed
                  ? `Your access to ${modelCode} is now active. Click Refresh to sync your picker.`
                  : isPending
                    ? `Your access request for "${modelCode}" is pending review by the RayuCode team.`
                    : isRejected
                      ? `Your previous access request for "${modelCode}" was declined by the RayuCode team. You can review feedback or submit a new request.`
                      : isDenied
                        ? `Your access to "${modelCode}" was revoked by an administrator. Contact the RayuCode team if you believe this is an error.`
                        : `You don't have permission to use "${modelCode}". Please request access from the RayuCode team to use this model.`}
              </p>

              {detail?.deniedReason ? (
                <div className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs text-danger">
                  <strong>Reason:</strong> {detail.deniedReason}
                </div>
              ) : null}

              {detail?.latestRequest?.rejectionReason ? (
                <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs text-warn">
                  <strong>Review note:</strong>{" "}
                  {detail.latestRequest.rejectionReason}
                </div>
              ) : null}

              {recordPrompts ? (
                <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[11.5px] text-warn">
                  <Eye className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Note: Once approved, all prompts sent to this model are
                    recorded for administrator review.
                  </span>
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-raised px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {isPolicyMode && !apiKeyOnly && policy ? (
              <Button
                type="button"
                size="sm"
                data-testid="model-access-accept-btn"
                disabled={
                  submitting ||
                  !agreeToPolicy ||
                  (policy.recordPrompts && !acknowledgeRecording)
                }
                onClick={() => void handleAcceptTerms()}
                className="bg-brand text-brand-ink hover:opacity-90"
              >
                {submitting ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                Accept Terms &amp; Continue
              </Button>
            ) : null}

            {!isDenied ? (
              <Button
                type="button"
                size="sm"
                variant={isPolicyMode && !apiKeyOnly && policy ? "outline" : "default"}
                data-testid="model-access-open-web-btn"
                onClick={() =>
                  postToHost({
                    type: "rayucode.editor.openExternal",
                    url: requestUrl,
                  })
                }
                className={
                  isPolicyMode && !apiKeyOnly && policy
                    ? "border-hairline bg-pane text-ink hover:bg-hover"
                    : "bg-brand text-brand-ink hover:opacity-90"
                }
              >
                <span>
                  {isPolicyMode
                    ? "Open on Web"
                    : isPending
                      ? "View Request Status"
                      : "Request Access from RayuCode Team"}
                </span>
                <ExternalLink className="ml-1.5 size-3.5" aria-hidden="true" />
              </Button>
            ) : null}

            {isPending && !apiKeyOnly ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={cancelling}
                onClick={() => void handleCancelPending()}
                className="border-danger/35 bg-danger-soft text-danger hover:opacity-90"
              >
                {cancelling ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                Cancel Request
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={refreshing}
              onClick={() => void handleManualRefresh()}
              className="border-hairline bg-pane text-ink hover:bg-hover"
            >
              <RefreshCw
                className={cn("mr-1.5 size-3.5", refreshing && "animate-spin")}
                aria-hidden="true"
              />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={clearPrompt}
              className="text-muted-ink hover:bg-hover hover:text-ink"
            >
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
