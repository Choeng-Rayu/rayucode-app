import { requireOperation } from "@/lib/operation-result";
import * as React from "react";
import {
  formatModelPickerContext,
  isHostedModelRoute,
  modelPickerProviderLabel,
  splitModelPickerDiscount,
} from "../../../../../../electron/shared/model-presentation.js";
import {
  areSubagentSpecsEquivalent,
  formatSubagentModelSpec,
  isExplicitInheritValue,
  matchesSubagentModel,
  normalizeSubagentValue,
  resolveEffectiveSubagentSummary,
  type SubagentProfileChoice,
  type SubagentScope,
} from "../../../../../../electron/shared/subagent-model-selection.js";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileCheck2,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  Zap,
} from "lucide-react";
import type { CacheTtl, EffortLevel, ServiceTier } from "@shared/vscodeProtocol";
import {
  formatEffortLabel as formatSessionCoreEffortLabel,
  resolveEffortLadder,
} from "@rayu-dev/rayucode-session-core/client";

import {
  Badge,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { callRpc, cn, postToHost, useAppStore } from "@/lib";

import {
  CACHE_TTL_OPTIONS,
  DEFAULT_CACHE_TTL,
  DEFAULT_EFFORT,
  DEFAULT_SERVICE_TIER,
  EFFORT_LEVELS,
  EFFORT_STOPS,
  FALLBACK_MODELS,
  SERVICE_TIER_OPTIONS,
  formatHarnessModelSpec,
  formatProviderBadgeLabel,
} from "../constants";
import { modelSettingsQueryOptions } from "../hooks/useComposerData";
import type { ModelOption } from "../types";

export interface ModelEffortPopoverProps {
  modelId: string;
  modelLabel: string;
  effort: EffortLevel | string;
  serviceTier?: ServiceTier;
  cacheTtl?: CacheTtl;
  sessionId?: string | null;
  models?: readonly (ModelOption & { supportsFast?: boolean })[];
  defaultModelId?: string;
  supportsFast?: boolean;
  stale?: boolean;
  catalogMessage?: string | null;
  pendingModel?: boolean;
  pendingEffort?: boolean;
  pendingServiceTier?: boolean;
  deferredNotice?: string | null;
  onDeferredChange?: (notice: string | null) => void;
  onSelectModel: (model: ModelOption) => void;
  onSelectEffort: (effort: EffortLevel) => void;
  onSelectServiceTier?: (tier: ServiceTier) => void;
  onSelectCacheTtl?: (ttl: CacheTtl) => void;
  onRefreshModels?: () => void | Promise<unknown>;
  isRefreshing?: boolean;
  isStreaming?: boolean;
  subagentModel?: string | null;
  globalSubagentModel?: string | null;
  subagentProfiles?: readonly SubagentProfileChoice[];
  canUseSessionSubagentScope?: boolean;
  subagentPending?: boolean;
  subagentDisabled?: boolean;
  onSelectSubagentModel?: (input: {
    model: string;
    scope: SubagentScope;
  }) => void | Promise<{ ok?: boolean; message?: string; error?: string } | void>;
  onManageAgents?: () => void;
  defaultOpen?: boolean;
  openRequest?: { stage: "effort" | "list"; tab?: "main" | "subagent" };
  initialStage?: "effort" | "list";
  disabled?: boolean;
  className?: string;
}

const EFFORT_DESCRIPTIONS: Record<string, string> = {
  none: "Minimal latency without extended reasoning tokens.",
  minimal: "Fastest responses with minimal reasoning overhead.",
  low: "Faster responses with lighter reasoning for quick edits.",
  medium: "Balances speed and reasoning depth for everyday tasks.",
  high: "Deeper multi-step reasoning for complex architecture and debugging.",
  xhigh: "Extended deep verification for intricate refactors and concurrency.",
  max: "Maximum reasoning depth for the hardest engineering problems.",
};

function describeEffortStop(stop: string): string {
  const key = stop.trim().toLowerCase();
  if (key in EFFORT_DESCRIPTIONS) return EFFORT_DESCRIPTIONS[key]!;
  const found = EFFORT_STOPS.find((s) => s.level === key);
  return found?.description ?? "Engine-configured reasoning depth for this model.";
}

function ModelProviderBadge({ model }: { model: ModelOption }) {
  const label = modelPickerProviderLabel(
    model.provider, model.apiMethod, formatProviderBadgeLabel(model.provider),
  );
  return label ? (
    <span className="shrink-0 rounded border border-hairline-soft bg-inset px-1.5 py-px text-[10px] font-normal text-muted-ink">
      {label}
    </span>
  ) : null;
}

function ModelDiscountBadge({ label }: { label?: string }) {
  return label ? (
    <span
      data-testid="model-discount-badge"
      className="shrink-0 rounded-full border border-brand/30 bg-brand-soft px-1.5 py-px text-[10px] font-medium whitespace-nowrap text-brand-text tabular-nums"
    >
      {label}
    </span>
  ) : null;
}

const LOCKED_ACCESS_STATUSES = new Set([
  "request_required",
  "request_pending",
  "request_rejected",
  "policy_acceptance_required",
  "permission_required",
  "denied",
]);

function isModelAccessLocked(model: ModelOption): boolean {
  return Boolean(
    model.accessStatus && LOCKED_ACCESS_STATUSES.has(model.accessStatus),
  );
}

function resolveRequestUrl(model: ModelOption): string {
  const raw = model.requestUrl?.trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.toString();
      }
    } catch {
      // Fall through to safe default URL.
    }
  }
  const bare = model.id.trim().replace(/^rayu[:/]/i, "");
  return `https://rayucode.com/dashboard/models/request/${encodeURIComponent(bare)}`;
}

function accessStatusBadgeLabel(status?: string): string | null {
  switch (status) {
    case "request_required":
    case "request_rejected":
    case "permission_required":
      return "Request access";
    case "request_pending":
      return "Pending";
    case "policy_acceptance_required":
      return "Accept terms";
    case "denied":
      return "Revoked";
    default:
      return null;
  }
}

export function ModelEffortPopover({
  modelId,
  modelLabel,
  effort: rawEffort,
  serviceTier = DEFAULT_SERVICE_TIER,
  cacheTtl = DEFAULT_CACHE_TTL,
  sessionId,
  models = FALLBACK_MODELS,
  defaultModelId,
  supportsFast,
  stale,
  catalogMessage,
  pendingModel,
  pendingEffort,
  pendingServiceTier,
  deferredNotice,
  onDeferredChange,
  onSelectModel,
  onSelectEffort,
  onSelectServiceTier,
  onSelectCacheTtl,
  onRefreshModels,
  isRefreshing = false,
  isStreaming = false,
  subagentModel,
  globalSubagentModel,
  subagentProfiles = [],
  canUseSessionSubagentScope,
  subagentPending = false,
  subagentDisabled = false,
  onSelectSubagentModel,
  onManageAgents,
  defaultOpen = false,
  openRequest,
  initialStage = "effort",
  disabled = false,
  className,
}: ModelEffortPopoverProps) {
  const effectiveCanUseSessionSubagentScope =
    canUseSessionSubagentScope ?? Boolean(sessionId);
  const [open, setOpen] = React.useState(defaultOpen || Boolean(openRequest));
  const [triggerTipOpen, setTriggerTipOpen] = React.useState(false);
  const [activeTab, setActiveTab] = React.useState<"main" | "subagent">(
    openRequest?.tab ?? "main",
  );
  const [subagentScopeOverride, setSubagentScopeOverride] =
    React.useState<SubagentScope | null>(null);
  const [subagentSearch, setSubagentSearch] = React.useState("");
  const [lockedOrigin, setLockedOrigin] = React.useState<"main" | "subagent">(
    "main",
  );
  const [isDragging, setIsDragging] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [localRefreshStale, setLocalRefreshStale] = React.useState(false);
  const [localRefreshMessage, setLocalRefreshMessage] = React.useState<
    string | null
  >(null);
  const sliderRef = React.useRef<HTMLDivElement>(null);

  const cachedModelSettings = useQuery({
    ...modelSettingsQueryOptions(sessionId),
    enabled: false,
  });
  const cachedCatalogMeta = cachedModelSettings.data as
    | { stale?: boolean; message?: string }
    | undefined;
  const isCatalogStale =
    stale ?? Boolean(cachedCatalogMeta?.stale || localRefreshStale);
  const resolvedCatalogMessage =
    catalogMessage ??
    cachedCatalogMeta?.message ??
    localRefreshMessage ??
    "Showing last known models — refresh failed";

  const storePendingPrefs = useAppStore((s) =>
    sessionId ? s.pendingSessionPrefsBySession[sessionId] : undefined,
  );
  const storeAckPrefs = useAppStore((s) =>
    sessionId ? s.sessionPrefsBySession[sessionId] : undefined,
  );

  const isModelPending =
    pendingModel !== undefined
      ? pendingModel
      : Boolean(
          storePendingPrefs?.modelId &&
            storePendingPrefs.modelId !== storeAckPrefs?.modelId,
        );
  const isEffortPending =
    pendingEffort !== undefined
      ? pendingEffort
      : Boolean(
          storePendingPrefs?.effort &&
            storePendingPrefs.effort !== storeAckPrefs?.effort,
        );
  const isServiceTierPending =
    pendingServiceTier !== undefined
      ? pendingServiceTier
      : Boolean(
          storePendingPrefs?.serviceTier &&
            storePendingPrefs.serviceTier !== storeAckPrefs?.serviceTier,
        );
  const hasAnyPending =
    isModelPending || isEffortPending || isServiceTierPending;

  const isFastTier = serviceTier === "priority" || serviceTier === "ultrafast";
  const catalog = models;

  const getOptionKey = React.useCallback((model: ModelOption): string => {
    if (model.modelSpec && model.modelSpec.includes(":")) {
      return model.modelSpec;
    }
    return `${model.provider}:${model.modelSpec ?? model.id}`;
  }, []);

  const matchedActiveModel = React.useMemo(() => {
    const exactSpec = catalog.filter((m) => m.modelSpec === modelId);
    if (exactSpec.length > 0) {
      return exactSpec.find((m) => m.available !== false) ?? exactSpec[0];
    }
    const byId = catalog.filter((m) => m.id === modelId);
    if (byId.length > 0) {
      return byId.find((m) => m.available !== false) ?? byId[0];
    }
    return undefined;
  }, [catalog, modelId]);

  const activeModel =
    matchedActiveModel ??
    catalog.find((m) => m.available !== false) ??
    catalog[0];
  const displayModelLabel = matchedActiveModel?.label ?? modelLabel;

  const activeModelSupportsFast =
    supportsFast !== undefined
      ? supportsFast
      : (activeModel as { supportsFast?: boolean } | undefined)
          ?.supportsFast !== false;

  // Resolve dynamic effort ladder from engine ModelRouteInfo via packages/session-core.
  const supportsAnthropicCache =
    activeModel?.provider.toLowerCase() === "anthropic" ||
    (activeModel?.provider.toLowerCase() === "rayu" &&
      /^claude-/i.test(activeModel.id.replace(/^rayu:/i, "")));

  // When a route explicitly reports `supportedEfforts: []`, ladder.supported is false (0-stop model).
  // Only legacy v1.15 routes with `supportedEfforts === undefined` default to the standard 5 stops.
  const ladder = React.useMemo(() => {
    if (activeModel?.supportedEfforts !== undefined) {
      return resolveEffortLadder({
        supportedEfforts: activeModel.supportedEfforts,
        defaultEffort: activeModel.defaultEffort ?? null,
      });
    }
    return resolveEffortLadder({
      supportedEfforts: EFFORT_LEVELS,
      defaultEffort: activeModel?.defaultEffort ?? DEFAULT_EFFORT,
    });
  }, [activeModel]);

  const hasEffortLadder = ladder.supported && ladder.stops.length > 0;
  const stops = ladder.stops;

  const [stage, setStage] = React.useState<"effort" | "list" | "access">(
    openRequest?.stage ?? (hasEffortLadder ? initialStage : "list"),
  );
  const [lockedModel, setLockedModel] = React.useState<ModelOption | null>(
    null,
  );

  const [previousOpenRequest, setPreviousOpenRequest] = React.useState(openRequest);
  if (openRequest !== previousOpenRequest) {
    setPreviousOpenRequest(openRequest);
    if (openRequest) {
      setLockedModel(null);
      setActiveTab(openRequest.tab ?? "main");
      setSubagentScopeOverride(null);
      setStage(openRequest.stage);
      setOpen(true);
    }
  }

  // Sync stage when switching to a 0-stop model while popover is open
  React.useEffect(() => {
    if (!hasEffortLadder && stage === "effort" && !defaultOpen) {
      setStage("list");
    }
  }, [defaultOpen, hasEffortLadder, stage]);

  const normalizedRawEffort = String(rawEffort ?? "").trim().toLowerCase();
  const matchedIdx = stops.findIndex(
    (stop) => stop.toLowerCase() === normalizedRawEffort,
  );
  const defaultIdx = ladder.defaultStop
    ? Math.max(
        0,
        stops.findIndex(
          (stop) => stop.toLowerCase() === ladder.defaultStop!.toLowerCase(),
        ),
      )
    : 0;
  const effortIndex = matchedIdx >= 0 ? matchedIdx : defaultIdx;
  const activeStop = stops[effortIndex] ?? ladder.defaultStop ?? DEFAULT_EFFORT;
  const effortLabel = hasEffortLadder
    ? formatSessionCoreEffortLabel(activeStop, "header")
    : "";
  const stopProgress =
    stops.length <= 1 ? 0 : effortIndex / (stops.length - 1);

  // Filter models while strictly preserving exact backend route order
  const filteredCatalog = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.modelSpec ?? "").toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        formatProviderBadgeLabel(m.provider).toLowerCase().includes(q) ||
        (m.subtitle ?? "").toLowerCase().includes(q),
    );
  }, [catalog, searchQuery]);

  const readyModels = React.useMemo(
    () =>
      filteredCatalog.filter(
        (m) => m.available !== false && !isModelAccessLocked(m),
      ),
    [filteredCatalog],
  );
  const approvalModels = React.useMemo(
    () => filteredCatalog.filter((m) => isModelAccessLocked(m)),
    [filteredCatalog],
  );
  const unavailableModels = React.useMemo(
    () =>
      filteredCatalog.filter(
        (m) => m.available === false && !isModelAccessLocked(m),
      ),
    [filteredCatalog],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setLockedModel(null);
      setActiveTab("main");
      setSubagentScopeOverride(null);
      setSubagentSearch("");
      setStage(hasEffortLadder ? initialStage : "list");
    } else {
      setIsDragging(false);
      setSearchQuery("");
      setSubagentSearch("");
      setLockedModel(null);
    }
  };

  const applyEffortByIndex = React.useCallback(
    (nextIndex: number) => {
      if (!hasEffortLadder || stops.length === 0) return;
      const clamped = Math.max(0, Math.min(stops.length - 1, Math.round(nextIndex)));
      const nextEffort = stops[clamped];
      if (!nextEffort) return;
      if (nextEffort.toLowerCase() !== activeStop.toLowerCase()) {
        const previousEffort = activeStop as EffortLevel;
        onSelectEffort(nextEffort as EffortLevel);
        if (sessionId) {
          if (isStreaming) {
            useAppStore.getState().setPendingSessionPrefs(sessionId, {
              effort: nextEffort as EffortLevel,
            });
          }
          void callRpc("sessions.setEffort", {
            sessionId,
            effort: nextEffort,
            ...(isStreaming ? { applyNextTurn: true } : {}),
          })
            .then((res) => {
              if (res.deferred || (!res.ok && res.code === "busy")) {
                useAppStore.getState().setPendingSessionPrefs(sessionId, {
                  effort: nextEffort as EffortLevel,
                });
                onDeferredChange?.("Applies on next turn");
              } else if (res.ok) {
                if (!isStreaming) {
                  useAppStore.getState().setSessionPrefs(sessionId, {
                    effort: nextEffort as EffortLevel,
                  });
                  useAppStore
                    .getState()
                    .clearPendingSessionPrefs(sessionId, "effort");
                }
                onDeferredChange?.(null);
              } else {
                onSelectEffort(previousEffort);
                useAppStore
                  .getState()
                  .clearPendingSessionPrefs(sessionId, "effort");
                toast.error(
                  res.message || "Could not update reasoning effort.",
                );
              }
            })
            .catch((err: unknown) => {
              onSelectEffort(previousEffort);
              useAppStore
                .getState()
                .clearPendingSessionPrefs(sessionId, "effort");
              toast.error(
                err instanceof Error
                  ? err.message
                  : "Failed to update reasoning effort.",
              );
            });
        }
      }
    },
    [
      activeStop,
      hasEffortLadder,
      isStreaming,
      onDeferredChange,
      onSelectEffort,
      sessionId,
      stops,
    ],
  );

  const updateFromClientX = React.useCallback(
    (clientX: number) => {
      const slider = sliderRef.current;
      if (!slider || stops.length <= 1) return;
      const rect = slider.getBoundingClientRect();
      if (rect.width <= 0) return;
      const usable = Math.max(1, rect.width - 34);
      const rel = Math.max(0, Math.min(1, (clientX - rect.left - 17) / usable));
      const idx = Math.round(rel * (stops.length - 1));
      applyEffortByIndex(idx);
    },
    [applyEffortByIndex, stops.length],
  );

  const handleSliderPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if ((event.target as HTMLElement).closest("[data-effort-stop]")) {
      return;
    }
    setIsDragging(true);
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // ignore in test DOM environments
      }
    }
    updateFromClientX(event.clientX);
  };

  const handleSliderPointerMove = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!isDragging) return;
    updateFromClientX(event.clientX);
  };

  const handleSliderPointerUp = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!isDragging) return;
    setIsDragging(false);
    if (typeof event.currentTarget.releasePointerCapture === "function") {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleSliderKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (stops.length === 0) return;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        event.preventDefault();
        applyEffortByIndex(effortIndex + 1);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        event.preventDefault();
        applyEffortByIndex(effortIndex - 1);
        break;
      case "Home":
        event.preventDefault();
        applyEffortByIndex(0);
        break;
      case "End":
        event.preventDefault();
        applyEffortByIndex(stops.length - 1);
        break;
      default:
        break;
    }
  };

  const handleServiceTierSelect = (nextTier: ServiceTier) => {
    if (!activeModelSupportsFast && nextTier !== "auto" && nextTier !== "off") {
      return;
    }
    if (!sessionId) {
      onSelectServiceTier?.(nextTier);
      return;
    }
    if (isStreaming) {
      useAppStore.getState().setPendingSessionPrefs(sessionId, {
        serviceTier: nextTier,
      });
    }
    void requireOperation(callRpc("settings.models.setFast", { tier: nextTier, sessionId }))
      .then((result) => {
        if (!isStreaming) {
          useAppStore.getState().setSessionPrefs(sessionId, {
            serviceTier: result.tier,
          });
          useAppStore
            .getState()
            .clearPendingSessionPrefs(sessionId, "serviceTier");
        }
        onSelectServiceTier?.(result.tier);
      })
      .catch(() => {
        useAppStore
          .getState()
          .clearPendingSessionPrefs(sessionId, "serviceTier");
      });
  };

  const handleFastToggle = () => {
    if (!activeModelSupportsFast && !isFastTier) return;
    const nextTier: ServiceTier = isFastTier ? "auto" : "priority";
    handleServiceTierSelect(nextTier);
  };

  const handleCacheTtlSelect = (nextTtl: CacheTtl) => {
    void requireOperation(
      callRpc("settings.models.setCacheTtl", {
        ttl: nextTtl,
        ...(sessionId ? { sessionId } : {}),
      }),
    )
      .then((result) => onSelectCacheTtl?.(result.ttl))
      .catch(() => {});
  };

  const resetTargetModel =
    (defaultModelId
      ? catalog.find(
          (m) => m.modelSpec === defaultModelId || m.id === defaultModelId,
        )
      : undefined) ?? catalog[0];
  const resetTargetLadder = resolveEffortLadder(
    resetTargetModel?.supportedEfforts !== undefined
      ? {
          supportedEfforts: resetTargetModel.supportedEfforts,
          defaultEffort: resetTargetModel.defaultEffort ?? null,
        }
      : {
          supportedEfforts: EFFORT_LEVELS,
          defaultEffort: resetTargetModel?.defaultEffort ?? DEFAULT_EFFORT,
        },
  );

  const handleReset = () => {
    const previousModel = activeModel;
    const previousEffort = activeStop as EffortLevel;
    if (resetTargetModel) {
      const defaultSpec =
        resetTargetModel.modelSpec ||
        formatHarnessModelSpec(
          resetTargetModel.id,
          resetTargetModel.provider,
          resetTargetModel.apiMethod,
        ) ||
        resetTargetModel.id;
      onSelectModel(resetTargetModel);
      if (sessionId) {
        void callRpc("sessions.setModel", {
          sessionId,
          model: defaultSpec,
          provider: resetTargetModel.provider,
          ...(resetTargetModel.apiMethod
            ? { apiMethod: resetTargetModel.apiMethod }
            : {}),
          ...(isStreaming ? { applyNextTurn: true } : {}),
        })
          .then((res) => {
            if (res.deferred || (!res.ok && res.code === "busy")) {
              onDeferredChange?.("Applies on next turn");
            } else if (res.ok) {
              onDeferredChange?.(null);
            } else {
              if (previousModel) onSelectModel(previousModel);
              toast.error(res.message || "Could not reset session model.");
            }
          })
          .catch((err: unknown) => {
            if (previousModel) onSelectModel(previousModel);
            toast.error(
              err instanceof Error
                ? err.message
                : "Failed to reset session model.",
            );
          });
      }
    }
    if (resetTargetLadder.defaultStop) {
      onSelectEffort(resetTargetLadder.defaultStop as EffortLevel);
      if (sessionId) {
        void callRpc("sessions.setEffort", {
          sessionId,
          effort: resetTargetLadder.defaultStop,
          ...(isStreaming ? { applyNextTurn: true } : {}),
        })
          .then((res) => {
            if (res.deferred || (!res.ok && res.code === "busy")) {
              onDeferredChange?.("Applies on next turn");
            } else if (res.ok) {
              onDeferredChange?.(null);
            } else {
              onSelectEffort(previousEffort);
              toast.error(res.message || "Could not reset reasoning effort.");
            }
          })
          .catch((err: unknown) => {
            onSelectEffort(previousEffort);
            toast.error(
              err instanceof Error
                ? err.message
                : "Failed to reset reasoning effort.",
            );
          });
      }
    }
    const targetSupportsFast =
      (resetTargetModel as { supportsFast?: boolean } | undefined)
        ?.supportsFast === true ||
      (resetTargetModel === undefined && activeModelSupportsFast);
    if (targetSupportsFast || serviceTier !== DEFAULT_SERVICE_TIER) {
      if (targetSupportsFast) {
        handleServiceTierSelect(DEFAULT_SERVICE_TIER);
      } else {
        onSelectServiceTier?.(DEFAULT_SERVICE_TIER);
      }
    }
  };

  const handleSelectModel = (model: ModelOption) => {
    if (isModelAccessLocked(model)) {
      setLockedOrigin("main");
      setLockedModel(model);
      setStage("access");
      return;
    }
    const previousModel = activeModel;
    setLockedModel(null);
    onSelectModel(model);
    const spec =
      model.modelSpec ||
      formatHarnessModelSpec(model.id, model.provider, model.apiMethod) ||
      model.id;
    if (sessionId) {
      if (isStreaming) {
        useAppStore.getState().setPendingSessionPrefs(sessionId, {
          modelId: spec,
          modelLabel: model.label,
          apiMethod: model.apiMethod,
        });
      }
      void callRpc("sessions.setModel", {
        sessionId,
        model: spec,
        provider: model.provider,
        ...(model.apiMethod ? { apiMethod: model.apiMethod } : {}),
        ...(isStreaming ? { applyNextTurn: true } : {}),
      })
        .then((res) => {
          if (res.deferred || (!res.ok && res.code === "busy")) {
            useAppStore.getState().setPendingSessionPrefs(sessionId, {
              modelId: spec,
              modelLabel: model.label,
              apiMethod: model.apiMethod,
            });
            onDeferredChange?.("Applies on next turn");
          } else if (res.ok) {
            if (!isStreaming) {
              useAppStore.getState().setSessionPrefs(sessionId, {
                modelId: spec,
                modelLabel: model.label,
                apiMethod: model.apiMethod,
              });
              useAppStore
                .getState()
                .clearPendingSessionPrefs(sessionId, "modelId");
            }
            onDeferredChange?.(null);
          } else {
            if (previousModel) onSelectModel(previousModel);
            useAppStore
              .getState()
              .clearPendingSessionPrefs(sessionId, "modelId");
            toast.error(res.message || "Could not switch session model.");
          }
        })
        .catch((err: unknown) => {
          if (previousModel) onSelectModel(previousModel);
          useAppStore
            .getState()
            .clearPendingSessionPrefs(sessionId, "modelId");
          toast.error(
            err instanceof Error
              ? err.message
              : "Failed to switch session model.",
          );
        });
    }
    const nextLadder =
      model.supportedEfforts !== undefined
        ? resolveEffortLadder({
            supportedEfforts: model.supportedEfforts,
            defaultEffort: model.defaultEffort ?? null,
          })
        : resolveEffortLadder({
            supportedEfforts: EFFORT_LEVELS,
            defaultEffort: model.defaultEffort ?? DEFAULT_EFFORT,
          });
    setStage(nextLadder.supported ? "effort" : "list");
    setOpen(false);
  };

  const handleRefresh = (): Promise<void> => {
    if (onRefreshModels) {
      return Promise.resolve(onRefreshModels())
        .then(() => {
          setLocalRefreshStale(false);
          setLocalRefreshMessage(null);
        })
        .catch((err) => {
          setLocalRefreshStale(true);
          setLocalRefreshMessage(
            err instanceof Error && err.message.trim()
              ? err.message
              : "Showing last known models — refresh failed",
          );
        });
    }
    return requireOperation(
      callRpc("settings.models.refresh", {
        sessionId: sessionId ?? undefined,
      }),
    )
      .then((res) => {
        const isStaleRes = res.sources?.hosted === "stale";
        setLocalRefreshStale(isStaleRes);
        setLocalRefreshMessage(
          isStaleRes
            ? (res.message ?? "Showing last known models — refresh failed")
            : null,
        );
        if (res.message) toast.warning(res.message);
      })
      .catch((err) => {
        setLocalRefreshStale(true);
        setLocalRefreshMessage(
          err instanceof Error && err.message.trim()
            ? err.message
            : "Showing last known models — refresh failed",
        );
      });
  };

  const authTag = React.useMemo(() => {
    if (!activeModel) return null;
    if (isHostedModelRoute(activeModel.provider, activeModel.apiMethod, activeModel.id)) {
      if (activeModel.authMethod === "api_key") return "API key";
      if (activeModel.authMethod === "oauth") {
        return activeModel.accountLabel?.includes("@")
          ? `OAuth · ${activeModel.accountLabel}`
          : "OAuth";
      }
      if (activeModel.authMethod === "env") return "Env key";
      return null;
    }
    const providerLabel = formatProviderBadgeLabel(activeModel.provider);
    if (activeModel.authMethod === "oauth") {
      return `OAuth · ${activeModel.accountLabel ?? providerLabel}`;
    }
    if (activeModel.authMethod === "api_key") {
      return `API Key · ${providerLabel}`;
    }
    if (activeModel.authMethod === "env") {
      return `Env Key · ${providerLabel}`;
    }
    return providerLabel;
  }, [activeModel]);

  const resetTooltipLabel = resetTargetModel
    ? resetTargetLadder.defaultStop
      ? `Reset to ${resetTargetModel.label} · ${formatSessionCoreEffortLabel(resetTargetLadder.defaultStop, "header")}`
      : `Reset to ${resetTargetModel.label}`
    : "Reset to engine default";

  const hasSubagentSupport = Boolean(onSelectSubagentModel);
  const effectiveSubagentScope: SubagentScope =
    !effectiveCanUseSessionSubagentScope
      ? "global"
      : (subagentScopeOverride ?? "session");

  const subagentSummary = React.useMemo(
    () =>
      resolveEffectiveSubagentSummary({
        sessionSubagentModel: subagentModel,
        globalSubagentModel,
        canUseSessionScope: effectiveCanUseSessionSubagentScope,
        models: catalog,
        profiles: subagentProfiles,
      }),
    [
      catalog,
      effectiveCanUseSessionSubagentScope,
      globalSubagentModel,
      subagentModel,
      subagentProfiles,
    ],
  );

  const hasGlobalSubagentOverride = subagentSummary.globalSelection.isOverride;
  const isSessionExplicitInherit = isExplicitInheritValue(subagentModel);
  const isSessionUsingGlobalDefault =
    hasGlobalSubagentOverride &&
    !isSessionExplicitInherit &&
    (!normalizeSubagentValue(subagentModel) ||
      areSubagentSpecsEquivalent(subagentModel, globalSubagentModel));

  const activeScopeRawTarget =
    effectiveSubagentScope === "global"
      ? normalizeSubagentValue(globalSubagentModel)
      : isSessionExplicitInherit || isSessionUsingGlobalDefault
        ? null
        : normalizeSubagentValue(subagentModel);

  const subagentSearchLower = subagentSearch.trim().toLowerCase();
  const showSubagentDefaultOption =
    !subagentSearchLower ||
    "inherit main model default global follow".includes(subagentSearchLower) ||
    subagentSummary.globalSelection.label
      .toLowerCase()
      .includes(subagentSearchLower) ||
    displayModelLabel.toLowerCase().includes(subagentSearchLower);
  const filteredSubagentProfiles = React.useMemo(() => {
    if (!subagentSearchLower) return subagentProfiles;
    return subagentProfiles.filter(
      (profile) =>
        profile.name.toLowerCase().includes(subagentSearchLower) ||
        profile.model.toLowerCase().includes(subagentSearchLower) ||
        (profile.description ?? "").toLowerCase().includes(subagentSearchLower),
    );
  }, [subagentProfiles, subagentSearchLower]);

  const filteredSubagentCatalog = React.useMemo(() => {
    if (!subagentSearchLower) return catalog;
    return catalog.filter(
      (m) =>
        m.label.toLowerCase().includes(subagentSearchLower) ||
        m.id.toLowerCase().includes(subagentSearchLower) ||
        (m.modelSpec ?? "").toLowerCase().includes(subagentSearchLower) ||
        m.provider.toLowerCase().includes(subagentSearchLower) ||
        formatProviderBadgeLabel(m.provider)
          .toLowerCase()
          .includes(subagentSearchLower) ||
        (m.subtitle ?? "").toLowerCase().includes(subagentSearchLower),
    );
  }, [catalog, subagentSearchLower]);

  const handleSelectSubagentValue = async (
    value: string,
    displayLabel: string,
  ) => {
    if (!onSelectSubagentModel || subagentPending || subagentDisabled) return;
    const scopeText =
      effectiveSubagentScope === "global" ? "Global" : "This chat";
    try {
      const res = await Promise.resolve(
        onSelectSubagentModel({
          model: value,
          scope: effectiveSubagentScope,
        }),
      );
      if (res && typeof res === "object" && res.ok === false) {
        toast.error(
          res.error || res.message || "Could not update subagent model.",
        );
        return;
      }
      setOpen(false);
      toast.success(`Subagent (${scopeText}): ${displayLabel}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Failed to update subagent model.",
      );
    }
  };

  const handleSelectSubagentModelOption = async (model: ModelOption) => {
    if (isModelAccessLocked(model)) {
      setLockedOrigin("subagent");
      setLockedModel(model);
      setStage("access");
      return;
    }
    const spec =
      model.modelSpec ||
      formatHarnessModelSpec(model.id, model.provider, model.apiMethod) ||
      formatSubagentModelSpec(model) ||
      model.id;
    await handleSelectSubagentValue(spec, model.label);
  };

  const showTopTabBar =
    hasSubagentSupport && !(stage === "access" && Boolean(lockedModel));

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip
        open={!open && triggerTipOpen}
        onOpenChange={setTriggerTipOpen}
      >
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              data-testid="model-effort-trigger"
              aria-haspopup="dialog"
              aria-expanded={open}
              className={cn(
                "inline-flex min-w-0 max-w-full shrink cursor-pointer items-center gap-1.5 overflow-hidden rounded-full border border-transparent px-2 py-[5px] text-xs font-medium whitespace-nowrap text-ink transition-all outline-none select-none hover:border-premium hover:bg-active hover:shadow-bevel-surface focus:outline-none focus-visible:outline-none data-[state=open]:border-premium data-[state=open]:bg-active data-[state=open]:shadow-bevel-surface disabled:pointer-events-none disabled:opacity-50 @min-[420px]/composer:px-[11px]",
                className,
              )}
            >
              {isFastTier ? (
                <Zap
                  className="size-3 shrink-0 text-brand-text"
                  aria-hidden="true"
                />
              ) : null}
              <span className="min-w-0 truncate font-medium text-ink">
                {displayModelLabel}
              </span>
              {hasEffortLadder ? (
                <span
                  data-testid="model-effort-trigger-label"
                  className="shrink-0 font-normal text-muted-ink @max-[460px]/composer:hidden"
                >
                  {effortLabel}
                </span>
              ) : null}
              {hasAnyPending ? (
                <span
                  data-testid="model-effort-pending-badge"
                  className="shrink-0 rounded-full border border-hairline bg-inset px-1.5 py-px text-[10px] font-medium text-muted-ink"
                >
                  Pending
                </span>
              ) : null}
              {hasSubagentSupport && subagentSummary.isOverride ? (
                <span
                  data-testid="model-subagent-override-dot"
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-brand"
                />
              ) : null}
              <ChevronDown
                className={cn(
                  "size-3 shrink-0 text-muted-ink transition-transform duration-150 @max-[340px]/composer:hidden",
                  open && "rotate-180 text-body",
                )}
                aria-hidden="true"
              />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          {displayModelLabel}
          {hasEffortLadder ? ` · ${effortLabel}` : ""}
          {isFastTier ? ` · ${serviceTier}` : ""}
          {hasSubagentSupport && subagentSummary.isOverride
            ? ` · Subagent: ${subagentSummary.effectiveLabel}${subagentSummary.effectiveScopeLabel ? ` (${subagentSummary.effectiveScopeLabel})` : ""}`
            : ""}
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side="top"
        align="start"
        sideOffset={12}
        collisionPadding={8}
        className="rayu-card-bevel w-[min(318px,calc(100vw-24px))] rounded-[18px] border border-premium-hi bg-popover-solid p-0 shadow-rayu-2"
      >
        {showTopTabBar ? (
          <div className="border-b border-hairline-soft px-2.5 pt-2.5 pb-2">
            <div
              role="tablist"
              aria-label="Model target"
              className="grid grid-cols-2 gap-1 rounded-[11px] border border-hairline-soft bg-inset p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "main"}
                data-testid="model-popover-tab-main"
                onClick={() => setActiveTab("main")}
                className={cn(
                  "cursor-pointer rounded-[9px] px-2.5 py-1 text-xs font-medium transition-colors",
                  activeTab === "main"
                    ? "bg-active text-ink shadow-bevel-surface"
                    : "text-muted-ink hover:text-ink",
                )}
              >
                Main
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "subagent"}
                data-testid="model-popover-tab-subagent"
                onClick={() => {
                  setActiveTab("subagent");
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-1 text-xs font-medium transition-colors",
                  activeTab === "subagent"
                    ? "bg-active text-ink shadow-bevel-surface"
                    : "text-muted-ink hover:text-ink",
                )}
              >
                <span>Subagent</span>
                {subagentSummary.isOverride ? (
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-brand"
                  />
                ) : null}
              </button>
            </div>
          </div>
        ) : null}

        {stage === "access" && lockedModel ? (
          <div
            data-testid="model-access-required-card"
            className="w-full p-3"
          >
            <div className="mb-2.5 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setLockedModel(null);
                  if (lockedOrigin === "subagent") {
                    setActiveTab("subagent");
                    setStage(hasEffortLadder ? "effort" : "list");
                  } else {
                    setStage("list");
                  }
                }}
                data-testid="model-access-back-btn"
                aria-label="Back to model list"
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-medium tracking-[-0.01em] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
                <span>
                  {lockedOrigin === "subagent"
                    ? "Back to subagent models"
                    : "Back to models"}
                </span>
              </button>
            </div>

            <div className="flex flex-col gap-2.5 px-1">
              <div className="flex items-start gap-2">
                <span
                  className={cn(
                    "mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border",
                    lockedModel.accessStatus === "policy_acceptance_required"
                      ? "border-brand/30 bg-brand-soft text-brand-text"
                      : "border-warn/30 bg-warn-soft text-warn",
                  )}
                >
                  {lockedModel.accessStatus === "policy_acceptance_required" ? (
                    <ShieldAlert className="size-4" aria-hidden="true" />
                  ) : (
                    <Lock className="size-4" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] leading-snug font-semibold text-ink">
                    {lockedModel.accessStatus === "policy_acceptance_required"
                      ? "First-time Terms & Conditions required"
                      : lockedModel.accessStatus === "request_pending"
                        ? "Access request pending review"
                        : lockedModel.accessStatus === "request_rejected"
                          ? "Access request declined"
                          : lockedModel.accessStatus === "denied"
                            ? "Model access revoked"
                            : "Permission required"}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-ink">
                    {lockedModel.label}
                  </div>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-muted-ink">
                {lockedModel.accessStatus === "policy_acceptance_required"
                  ? "You have permission to use this model, but you must review and accept the active Terms & Conditions before your first use."
                  : lockedModel.accessStatus === "request_pending"
                    ? "Your request is pending review by the RayuCode team. Open the status page or manage it below."
                    : lockedModel.accessStatus === "request_rejected"
                      ? "Your previous request was declined. Review the RayuCode team feedback and submit a new request below."
                      : lockedModel.accessStatus === "denied"
                        ? "Your access to this model was revoked by an administrator. Contact the RayuCode team for assistance."
                        : "You don't have permission to use this model. Please request access from the RayuCode team before using it."}
              </p>

              <div className="mt-1 flex flex-col gap-1.5">
                {lockedModel.accessStatus === "policy_acceptance_required" ? (
                  <button
                    type="button"
                    data-testid="model-access-review-terms-btn"
                    onClick={() => {
                      useAppStore.getState().openModelAccessPrompt({
                        modelCode: lockedModel.id,
                        modelLabel: lockedModel.label,
                        accessStatus:
                          lockedModel.accessStatus ||
                          "policy_acceptance_required",
                        requestUrl: resolveRequestUrl(lockedModel),
                        policyTitle: lockedModel.policyTitle,
                        policyVersion: lockedModel.policyVersion,
                        ...(sessionId ? { sessionId } : {}),
                      });
                      setOpen(false);
                    }}
                    className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] bg-brand px-3 py-2 text-xs font-medium text-brand-ink transition-opacity hover:opacity-90"
                  >
                    <FileCheck2 className="size-3.5" aria-hidden="true" />
                    <span>Review &amp; Accept Terms Here</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  data-testid="model-access-open-form-btn"
                  onClick={() => {
                    const url = resolveRequestUrl(lockedModel);
                    postToHost({
                      type: "rayucode.editor.openExternal",
                      url,
                    });
                  }}
                  className={cn(
                    "inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-xs font-medium transition-opacity hover:opacity-90",
                    lockedModel.accessStatus === "policy_acceptance_required"
                      ? "border border-hairline bg-raised text-ink hover:bg-hover"
                      : "bg-brand text-brand-ink",
                  )}
                >
                  <span>
                    {lockedModel.accessStatus === "policy_acceptance_required"
                      ? "Open Policy Acceptance Page"
                      : "Request Access from RayuCode Team"}
                  </span>
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  data-testid="model-access-refresh-btn"
                  disabled={isRefreshing}
                  onClick={() => {
                    void handleRefresh().finally(() => {
                      setLockedModel(null);
                      if (lockedOrigin === "subagent") {
                        setActiveTab("subagent");
                        setStage(hasEffortLadder ? "effort" : "list");
                      } else {
                        setStage("list");
                      }
                    });
                  }}
                  className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-hairline bg-raised px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50"
                >
                  <RefreshCw
                    className={cn("size-3.5", isRefreshing && "animate-spin")}
                    aria-hidden="true"
                  />
                  <span>Refresh status</span>
                </button>
              </div>
            </div>
          </div>
        ) : hasSubagentSupport && activeTab === "subagent" ? (
          <div
            role="tabpanel"
            aria-label="Subagent model"
            data-testid="subagent-model-card"
            className="w-full p-2"
          >
            <div className="mb-2 flex items-center justify-between gap-2 px-1 pt-0.5">
              <div
                role="group"
                aria-label="Subagent scope"
                className="inline-flex items-center rounded-lg border border-hairline-soft bg-inset p-0.5"
              >
                <button
                  type="button"
                  disabled={!effectiveCanUseSessionSubagentScope}
                  title={
                    !effectiveCanUseSessionSubagentScope
                      ? "Start or open a chat to set a session-only subagent model"
                      : undefined
                  }
                  aria-pressed={effectiveSubagentScope === "session"}
                  data-testid="subagent-scope-session"
                  onClick={() => setSubagentScopeOverride("session")}
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                    effectiveSubagentScope === "session"
                      ? "bg-active text-ink shadow-bevel-surface"
                      : "text-muted-ink hover:text-ink",
                  )}
                >
                  This chat
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveSubagentScope === "global"}
                  data-testid="subagent-scope-global"
                  onClick={() => setSubagentScopeOverride("global")}
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
                    effectiveSubagentScope === "global"
                      ? "bg-active text-ink shadow-bevel-surface"
                      : "text-muted-ink hover:text-ink",
                  )}
                >
                  Global
                </button>
              </div>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => void handleRefresh()}
                    disabled={isRefreshing}
                    aria-label="Refresh model catalog"
                    className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
                  >
                    <RefreshCw
                      className={cn(
                        "size-3.5",
                        isRefreshing && "animate-spin",
                      )}
                      aria-hidden="true"
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">Refresh models</TooltipContent>
              </Tooltip>
            </div>

            <div className="relative mb-2 px-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-ink"
                aria-hidden="true"
              />
              <input
                type="text"
                value={subagentSearch}
                onChange={(e) => setSubagentSearch(e.target.value)}
                placeholder="Filter models & personas..."
                data-testid="subagent-search-input"
                className="h-7 w-full rounded-lg border border-hairline bg-inset pr-2.5 pl-7 text-xs text-ink placeholder:text-muted-ink focus:border-premium-hi focus:outline-none"
              />
            </div>

            {subagentDisabled ? (
              <div
                data-testid="subagent-offline-banner"
                className="mx-1 mb-2 rounded-lg border border-hairline-soft bg-inset px-2.5 py-1.5 text-[11px] text-muted-ink"
              >
                Connect to the local Rayu engine to change subagent models.
              </div>
            ) : null}

            <ScrollArea className="h-[252px]">
              <div
                role="listbox"
                aria-label="Select subagent model"
                className="flex flex-col gap-0.5 pr-1.5 pl-0.5"
              >
                {showSubagentDefaultOption ? (
                  effectiveSubagentScope === "session" &&
                  hasGlobalSubagentOverride ? (
                    <>
                      <button
                        type="button"
                        role="option"
                        disabled={subagentPending || subagentDisabled}
                        aria-selected={isSessionUsingGlobalDefault}
                        data-testid="subagent-option-default"
                        onClick={() => {
                          void handleSelectSubagentValue(
                            "default",
                            `Global (${subagentSummary.globalSelection.label})`,
                          );
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50",
                          isSessionUsingGlobalDefault &&
                            "border-hairline bg-active",
                        )}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-sm leading-snug font-medium text-ink">
                            Use global default
                          </span>
                          <span className="truncate text-xs leading-tight text-muted-ink">
                            Global: {subagentSummary.globalSelection.label}
                          </span>
                        </span>
                        <Check
                          className={cn(
                            "size-[15px] shrink-0 text-ink transition-opacity duration-150",
                            isSessionUsingGlobalDefault
                              ? "opacity-100"
                              : "opacity-0",
                          )}
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        type="button"
                        role="option"
                        disabled={subagentPending || subagentDisabled}
                        aria-selected={isSessionExplicitInherit}
                        data-testid="subagent-option-inherit"
                        onClick={() => {
                          void handleSelectSubagentValue(
                            "inherit",
                            "Inherit main model",
                          );
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50",
                          isSessionExplicitInherit &&
                            "border-hairline bg-active",
                        )}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-sm leading-snug font-medium text-ink">
                            Inherit main model
                          </span>
                          <span className="truncate text-xs leading-tight text-muted-ink">
                            Follows {displayModelLabel}
                          </span>
                        </span>
                        <Check
                          className={cn(
                            "size-[15px] shrink-0 text-ink transition-opacity duration-150",
                            isSessionExplicitInherit
                              ? "opacity-100"
                              : "opacity-0",
                          )}
                          aria-hidden="true"
                        />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      role="option"
                      disabled={subagentPending || subagentDisabled}
                      aria-selected={activeScopeRawTarget === null}
                      data-testid="subagent-option-default"
                      onClick={() => {
                        void handleSelectSubagentValue(
                          "default",
                          "Inherit main model",
                        );
                      }}
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50",
                        activeScopeRawTarget === null &&
                          "border-hairline bg-active",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm leading-snug font-medium text-ink">
                          Inherit main model
                        </span>
                        <span className="truncate text-xs leading-tight text-muted-ink">
                          {effectiveSubagentScope === "global"
                            ? "Uses whichever main model is active in each chat"
                            : `Follows ${displayModelLabel}`}
                        </span>
                      </span>
                      <Check
                        className={cn(
                          "size-[15px] shrink-0 text-ink transition-opacity duration-150",
                          activeScopeRawTarget === null
                            ? "opacity-100"
                            : "opacity-0",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  )
                ) : null}

                {filteredSubagentProfiles.length > 0 ? (
                  <>
                    <div
                      data-testid="subagent-group-personas"
                      className="px-2.5 pt-2 pb-0.5 text-[10.5px] font-medium text-muted-ink"
                    >
                      Personas
                    </div>
                    {filteredSubagentProfiles.map((profile) => {
                      const isSelected =
                        activeScopeRawTarget !== null &&
                        activeScopeRawTarget.toLowerCase() ===
                          profile.name.toLowerCase();
                      return (
                        <button
                          key={profile.name}
                          type="button"
                          role="option"
                          disabled={subagentPending || subagentDisabled}
                          aria-selected={isSelected}
                          data-testid={`subagent-persona-${profile.name}`}
                          onClick={() => {
                            void handleSelectSubagentValue(
                              profile.name,
                              `Persona: ${profile.name}`,
                            );
                          }}
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50",
                            isSelected && "border-hairline bg-active",
                          )}
                        >
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-sm leading-snug font-medium text-ink">
                                {profile.name}
                              </span>
                              <span className="shrink-0 rounded border border-hairline-soft bg-inset px-1.5 py-px text-[10px] font-medium text-muted-ink">
                                Persona
                              </span>
                              {profile.effort ? (
                                <span className="shrink-0 font-mono text-[10px] text-muted-ink">
                                  {profile.effort}
                                </span>
                              ) : null}
                            </span>
                            <span className="truncate text-xs leading-tight text-muted-ink">
                              {profile.description?.trim()
                                ? `${profile.model} · ${profile.description.trim()}`
                                : profile.model}
                            </span>
                          </span>
                          <Check
                            className={cn(
                              "size-[15px] shrink-0 text-ink transition-opacity duration-150",
                              isSelected ? "opacity-100" : "opacity-0",
                            )}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </>
                ) : null}

                {filteredSubagentCatalog.length > 0 ? (
                  <div
                    data-testid="subagent-group-models"
                    className="px-2.5 pt-2 pb-0.5 text-[10.5px] font-medium text-muted-ink"
                  >
                    Models
                  </div>
                ) : null}

                {!showSubagentDefaultOption &&
                filteredSubagentCatalog.length === 0 &&
                filteredSubagentProfiles.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-muted-ink">
                    {subagentSearchLower
                      ? "No models or personas match your filter."
                      : "No models available yet."}
                  </div>
                ) : (
                  filteredSubagentCatalog.map((model) => {
                    const key = getOptionKey(model);
                    const isSelected =
                      activeScopeRawTarget !== null &&
                      matchesSubagentModel(activeScopeRawTarget, model);
                    const isHosted = isHostedModelRoute(
                      model.provider,
                      model.apiMethod,
                      model.id,
                    );
                    const subtitleSplit = isHosted
                      ? splitModelPickerDiscount(model.subtitle)
                      : { detail: model.subtitle?.trim() ?? "" };
                    const ctxLabel = formatModelPickerContext(
                      model.contextWindow,
                      subtitleSplit.detail,
                    );
                    const locked = isModelAccessLocked(model);
                    const statusBadge = accessStatusBadgeLabel(
                      model.accessStatus,
                    );
                    return (
                      <button
                        key={`subagent-${key}`}
                        type="button"
                        role="option"
                        disabled={
                          subagentPending ||
                          subagentDisabled ||
                          (model.available === false && !locked)
                        }
                        aria-selected={isSelected}
                        data-subagent-model-id={model.id}
                        data-subagent-model-spec={model.modelSpec ?? model.id}
                        data-access-status={model.accessStatus}
                        onClick={() => {
                          void handleSelectSubagentModelOption(model);
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50",
                          isSelected && "border-hairline bg-active",
                        )}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-sm leading-snug font-medium text-ink">
                              {model.label}
                            </span>
                            <ModelProviderBadge model={model} />
                            {ctxLabel ? (
                              <span className="shrink-0 font-mono text-[10.5px] text-muted-ink tabular-nums">
                                {ctxLabel}
                              </span>
                            ) : null}
                            <ModelDiscountBadge label={subtitleSplit.discount} />
                            {statusBadge ? (
                              <span
                                className={cn(
                                  "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-[10px] font-medium",
                                  model.accessStatus ===
                                    "policy_acceptance_required"
                                    ? "border-brand/30 bg-brand-soft text-brand-text"
                                    : "border-warn/30 bg-warn-soft text-warn",
                                )}
                              >
                                {statusBadge}
                              </span>
                            ) : null}
                          </span>
                          {locked ? (
                            <span className="truncate text-xs leading-tight text-warn">
                              {model.accessStatus ===
                              "policy_acceptance_required"
                                ? "Accept usage policy to enable"
                                : model.accessStatus === "request_pending"
                                  ? "Access request pending review"
                                  : "Click to request admin access & accept policy"}
                            </span>
                          ) : model.available === false &&
                            model.unavailableReason ? (
                            <span className="truncate text-xs leading-tight text-warn">
                              {model.unavailableReason}
                            </span>
                          ) : subtitleSplit.detail ? (
                            <span className="truncate text-xs leading-tight text-muted-ink">
                              {subtitleSplit.detail}
                            </span>
                          ) : null}
                        </span>
                        {locked ? (
                          <Lock
                            className="size-3.5 shrink-0 text-warn"
                            aria-hidden="true"
                          />
                        ) : (
                          <Check
                            className={cn(
                              "size-[15px] shrink-0 text-ink transition-opacity duration-150",
                              isSelected ? "opacity-100" : "opacity-0",
                            )}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </ScrollArea>

            <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-hairline-soft px-1.5 pt-2">
              <span
                data-testid="subagent-effective-summary"
                className="min-w-0 truncate text-[11px] text-muted-ink"
              >
                {subagentSummary.isOverride
                  ? `Active: ${subagentSummary.effectiveLabel}${subagentSummary.effectiveScopeLabel ? ` · ${subagentSummary.effectiveScopeLabel}` : ""}`
                  : "Following main model"}
              </span>
              {onManageAgents ? (
                <button
                  type="button"
                  data-testid="subagent-manage-roles-btn"
                  onClick={() => {
                    setOpen(false);
                    onManageAgents();
                  }}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-text transition-colors hover:bg-hover"
                >
                  <span>Manage roles</span>
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : stage === "effort" ? (
          <div
            role="dialog"
            aria-label="Reasoning effort"
            data-testid="effort-stage-card"
            className="w-full px-[18px] pt-4 pb-4"
          >
            {hasEffortLadder ? (
              <>
                <div className="mb-2.5 grid grid-cols-[32px_1fr_32px] items-start gap-1.5">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        disabled={!activeModelSupportsFast && !isFastTier}
                        onClick={handleFastToggle}
                        aria-label="Priority fast service tier"
                        aria-pressed={isFastTier}
                        data-testid="effort-fast-btn"
                        className={cn(
                          "grid size-[30px] cursor-pointer place-items-center rounded-[9px] border border-transparent text-muted-ink transition-colors hover:border-hairline hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-45",
                          isFastTier &&
                            "border-brand/40 bg-brand-soft text-brand-text",
                        )}
                      >
                        <Zap className="size-4" aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {activeModelSupportsFast
                        ? `Fast / Priority service tier (${serviceTier})`
                        : "Fast service tier is not supported by this model"}
                    </TooltipContent>
                  </Tooltip>

                  <div className="flex flex-col items-center gap-0.5 pt-0.5 text-center">
                    <div className="inline-flex items-center gap-1.5">
                      <div
                        data-testid="effort-level-value"
                        data-effort={activeStop}
                        className="text-[19px] leading-[1.15] font-semibold tracking-[-0.02em] text-brand-text"
                      >
                        {effortLabel}
                      </div>
                      {isEffortPending ? (
                        <span
                          data-testid="effort-pending-badge"
                          className="rounded-full border border-hairline bg-inset px-1.5 py-px text-[10px] font-medium text-muted-ink"
                        >
                          Pending
                        </span>
                      ) : null}
                    </div>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setStage("list")}
                        data-testid="open-model-list-btn"
                        className="group inline-flex cursor-pointer items-center gap-0.5 rounded-full py-0.5 pr-2 pl-2.5 text-[13.5px] font-normal text-body transition-colors hover:bg-hover hover:text-ink"
                      >
                        <span>{displayModelLabel}</span>
                        <ChevronRight
                          className="size-3.5 text-muted-ink transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                          aria-hidden="true"
                        />
                      </button>
                      {isModelPending ? (
                        <span
                          data-testid="model-pending-badge"
                          className="rounded-full border border-hairline bg-inset px-1.5 py-px text-[10px] font-medium text-muted-ink"
                        >
                          Pending
                        </span>
                      ) : null}
                    </div>
                    {authTag ? (
                      <span className="text-[10.5px] text-muted-ink">
                        {authTag}
                      </span>
                    ) : null}
                    {isStreaming ? (
                      <span
                        data-testid="model-effort-next-turn-hint"
                        className="mt-0.5 rounded-full border border-brand/25 bg-brand-soft px-2 py-0.5 text-[10px] font-medium text-brand-text"
                      >
                        Changes apply to next message
                      </span>
                    ) : null}
                  </div>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={handleReset}
                        aria-label="Reset to default model and effort"
                        data-testid="effort-reset-btn"
                        className="grid size-[30px] cursor-pointer place-items-center rounded-[9px] border border-transparent text-muted-ink transition-colors hover:border-hairline hover:bg-hover hover:text-ink"
                      >
                        <RefreshCw className="size-4" aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {resetTooltipLabel}
                    </TooltipContent>
                  </Tooltip>
                </div>

                <p
                  data-testid="effort-description"
                  className="mb-2.5 min-h-8 text-center text-xs leading-snug text-muted-ink"
                >
                  {describeEffortStop(activeStop)}
                </p>

                {deferredNotice ? (
                  <div className="mb-3 flex justify-center">
                    <Badge
                      variant="warn"
                      data-testid="effort-deferred-badge"
                      className="gap-1 border-warn/30 bg-warn-soft text-warn"
                    >
                      <Clock className="size-3" aria-hidden="true" />
                      <span>{deferredNotice}</span>
                    </Badge>
                  </div>
                ) : null}

                {/* Dynamic N-Stop Interactive Pill Slider */}
                <div
                  ref={sliderRef}
                  role="slider"
                  tabIndex={0}
                  aria-label="Reasoning effort"
                  aria-valuemin={0}
                  aria-valuemax={Math.max(0, stops.length - 1)}
                  aria-valuenow={effortIndex}
                  aria-valuetext={effortLabel}
                  data-testid="effort-slider"
                  onPointerDown={handleSliderPointerDown}
                  onPointerMove={handleSliderPointerMove}
                  onPointerUp={handleSliderPointerUp}
                  onKeyDown={handleSliderKeyDown}
                  className="relative h-9 cursor-pointer touch-none rounded-full border border-hairline bg-hover select-none focus:outline-none"
                >
                  <div
                    aria-hidden="true"
                    className="rayu-effort-bar pointer-events-none absolute inset-y-0 left-0 rounded-full transition-[width] duration-150"
                    style={{
                      width: `calc(34px + (100% - 34px) * ${stopProgress})`,
                    }}
                  />

                  {stops.map((stop, idx) => {
                    const isFilled = idx < effortIndex;
                    const isCurrent = idx === effortIndex;
                    const coord = stops.length <= 1 ? 0 : idx / (stops.length - 1);
                    const stopLabel = formatSessionCoreEffortLabel(stop, "header");
                    return (
                      <button
                        key={stop}
                        type="button"
                        data-effort-stop={idx}
                        data-effort-level={stop}
                        aria-label={stopLabel}
                        aria-pressed={isCurrent}
                        onClick={(event) => {
                          event.stopPropagation();
                          applyEffortByIndex(idx);
                        }}
                        style={{
                          left: `calc(17px + (100% - 34px) * ${coord})`,
                        }}
                        className="group absolute top-1/2 z-[2] grid size-[34px] -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center rounded-full focus:outline-none"
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-[5px] rounded-full transition-transform duration-150 group-hover:scale-125",
                            isFilled
                              ? "bg-ink/70"
                              : "bg-muted-ink/45 group-hover:bg-ink/70",
                          )}
                        />
                      </button>
                    );
                  })}

                  <div
                    aria-hidden="true"
                    data-testid="effort-slider-thumb"
                    className={cn(
                      "pointer-events-none absolute top-0 z-[3] size-[34px] rounded-full border border-hairline/40 bg-ink shadow-rayu-1 transition-[left,transform] duration-150",
                      isDragging && "scale-[1.04]",
                    )}
                    style={{
                      left: `calc((100% - 34px) * ${stopProgress})`,
                    }}
                  />
                </div>

                <div className="mt-2 flex items-center justify-between px-1.5 text-[10.5px] font-medium text-muted-ink">
                  {stops.map((stop) => (
                    <span
                      key={stop}
                      className={cn(
                        "transition-colors",
                        stop.toLowerCase() === activeStop.toLowerCase() &&
                          "text-brand-text",
                      )}
                    >
                      {formatSessionCoreEffortLabel(stop, "tick")}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-2.5 text-center">
                <button
                  type="button"
                  onClick={() => setStage("list")}
                  data-testid="open-model-list-btn"
                  className="group inline-flex cursor-pointer items-center gap-0.5 rounded-full py-0.5 pr-2 pl-2.5 text-[13.5px] font-medium text-ink transition-colors hover:bg-hover"
                >
                  <span>{displayModelLabel}</span>
                  <ChevronRight
                    className="size-3.5 text-muted-ink transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                    aria-hidden="true"
                  />
                </button>
                <div
                  data-testid="effort-fixed-note"
                  className="w-full rounded-lg border border-hairline-soft bg-inset px-3 py-2 text-center text-xs text-muted-ink"
                >
                  Reasoning effort is fixed for this model.
                </div>
              </div>
            )}

            {/* Service Tier & Cache TTL Selector Footer */}
            <div className="mt-3.5 flex flex-col gap-2 border-t border-hairline-soft pt-3">
              <div
                data-testid="service-tier-selector"
                className="flex flex-wrap items-center justify-between gap-1.5"
              >
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-ink">
                  <Zap className="size-3 text-brand-text" aria-hidden="true" />
                  <span>Tier</span>
                  {isServiceTierPending ? (
                    <span
                      data-testid="service-tier-pending-badge"
                      className="rounded-full border border-hairline bg-inset px-1.5 py-px text-[10px] font-medium text-muted-ink"
                    >
                      Pending
                    </span>
                  ) : null}
                </span>
                <div className="flex items-center gap-0.5 rounded-lg border border-hairline-soft bg-inset p-0.5">
                  {SERVICE_TIER_OPTIONS.map((opt) => {
                    const active = serviceTier === opt.id;
                    const isFastOption =
                      opt.id !== "auto" && opt.id !== "off";
                    const optionDisabled =
                      !activeModelSupportsFast && isFastOption;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={optionDisabled}
                        data-testid={`service-tier-${opt.id}`}
                        aria-pressed={active}
                        onClick={() => handleServiceTierSelect(opt.id)}
                        className={cn(
                          "cursor-pointer rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                          active
                            ? "bg-active text-ink shadow-bevel-surface"
                            : "text-muted-ink hover:text-ink",
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {supportsAnthropicCache && (
              <div
                data-testid="cache-ttl-selector"
                className="flex items-center justify-between gap-1.5"
              >
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-ink">
                  <Clock className="size-3 shrink-0 text-muted-ink" aria-hidden="true" />
                  <span>Anthropic Prompt Cache TTL (Global)</span>
                </span>
                <div className="flex items-center gap-0.5 rounded-lg border border-hairline-soft bg-inset p-0.5">
                  {CACHE_TTL_OPTIONS.map((opt) => {
                    const active = cacheTtl === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`cache-ttl-${opt.id}`}
                        aria-pressed={active}
                        onClick={() => handleCacheTtlSelect(opt.id)}
                        className={cn(
                          "cursor-pointer rounded-md px-2 py-0.5 font-mono text-[10.5px] font-medium whitespace-nowrap tabular-nums transition-colors",
                          active
                            ? "bg-active text-ink shadow-bevel-surface"
                            : "text-muted-ink hover:text-ink",
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              )}
            </div>
          </div>
        ) : (
          <div data-testid="model-list-card" className="w-full p-2">
            <div className="flex items-center justify-between px-1 pt-0.5 pb-1.5">
              {hasEffortLadder ? (
                <button
                  type="button"
                  onClick={() => setStage("effort")}
                  data-testid="model-list-back-btn"
                  aria-label="Back to reasoning effort"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-medium tracking-[-0.01em] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <ChevronLeft className="size-3.5" aria-hidden="true" />
                  <span>Select model</span>
                </button>
              ) : (
                <span
                  data-testid="model-list-header-static"
                  className="px-1.5 py-1 text-[12.5px] font-medium tracking-[-0.01em] text-muted-ink"
                >
                  Select model
                </span>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid="model-refresh-btn"
                    onClick={() => void handleRefresh()}
                    disabled={isRefreshing}
                    aria-label="Refresh model catalog"
                    className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
                  >
                    <RefreshCw
                      className={cn(
                        "size-3.5",
                        isRefreshing && "animate-spin",
                      )}
                      aria-hidden="true"
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">Refresh models</TooltipContent>
              </Tooltip>
            </div>

            <div className="relative mb-2 px-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-ink"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter models & providers..."
                data-testid="model-search-input"
                className="h-7 w-full rounded-lg border border-hairline bg-inset pr-2.5 pl-7 text-xs text-ink placeholder:text-muted-ink focus:border-premium-hi focus:outline-none"
              />
            </div>

            {isCatalogStale ? (
              <div
                role="status"
                data-testid="model-catalog-stale-notice"
                className="mx-1 mb-2 flex items-start gap-1.5 rounded-lg border border-warn/30 bg-warn-soft px-2.5 py-1.5 text-[11px] leading-snug text-warn"
              >
                <AlertTriangle
                  className="mt-0.5 size-3 shrink-0"
                  aria-hidden="true"
                />
                <span>{resolvedCatalogMessage}</span>
              </div>
            ) : null}

            <ScrollArea className="h-[280px]">
              <div
                role="listbox"
                aria-label="Select model"
                className="flex flex-col gap-0.5 pr-1.5 pl-0.5"
              >
                {filteredCatalog.length === 0 ? (
                  <div
                    data-testid="model-list-empty"
                    className="flex flex-col items-center justify-center gap-2.5 px-3 py-10 text-center"
                  >
                    <span className="text-xs text-muted-ink">
                      {searchQuery.trim()
                        ? "No models match your filter."
                        : "No models available yet."}
                    </span>
                    <button
                      type="button"
                      data-testid="model-empty-refresh-btn"
                      disabled={isRefreshing}
                      onClick={() => void handleRefresh()}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-hairline bg-raised px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-premium-hi hover:bg-hover disabled:opacity-50"
                    >
                      <RefreshCw
                        className={cn(
                          "size-3",
                          isRefreshing && "animate-spin",
                        )}
                        aria-hidden="true"
                      />
                      <span>Refresh models</span>
                    </button>
                  </div>
                ) : (
                  <>
                    {readyModels.length > 0 &&
                    (approvalModels.length > 0 ||
                      unavailableModels.length > 0) ? (
                      <div
                        data-testid="model-group-authenticated"
                        className="px-2.5 pt-1 pb-0.5 text-[10.5px] font-medium text-muted-ink"
                      >
                        Authenticated models
                      </div>
                    ) : null}
                    {readyModels.map((model) => {
                      const key = getOptionKey(model);
                      const isSelected = matchedActiveModel
                        ? getOptionKey(matchedActiveModel) === key
                        : model.modelSpec === modelId || model.id === modelId;
                      const isHosted = isHostedModelRoute(model.provider, model.apiMethod, model.id);
                      const subtitleSplit = isHosted
                        ? splitModelPickerDiscount(model.subtitle)
                        : { detail: model.subtitle?.trim() ?? "" };
                      const ctxLabel = formatModelPickerContext(
                        model.contextWindow, subtitleSplit.detail,
                      );
                      return (
                        <button
                          key={key}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-model-id={model.id}
                          data-model-spec={model.modelSpec ?? model.id}
                          data-provider={model.provider}
                          onClick={() => handleSelectModel(model)}
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover",
                            isSelected && "border-hairline bg-active",
                          )}
                        >
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-sm leading-snug font-medium text-ink">
                                {model.label}
                              </span>
                              <ModelProviderBadge model={model} />
                              {ctxLabel ? (
                                <span className="shrink-0 font-mono text-[10.5px] text-muted-ink tabular-nums">
                                  {ctxLabel}
                                </span>
                              ) : null}
                              <ModelDiscountBadge label={subtitleSplit.discount} />
                            </span>
                            {subtitleSplit.detail ? (
                              <span className="truncate text-xs leading-tight text-muted-ink">
                                {subtitleSplit.detail}
                              </span>
                            ) : null}
                          </span>
                          <Check
                            className={cn(
                              "size-[15px] shrink-0 text-ink transition-opacity duration-150",
                              isSelected ? "opacity-100" : "opacity-0",
                            )}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}

                    {approvalModels.length > 0 ? (
                      <>
                        <div
                          data-testid="model-group-approval"
                          className={cn(
                            "px-2.5 pt-1.5 pb-0.5 text-[10.5px] font-medium text-muted-ink",
                            readyModels.length > 0 &&
                              "mt-1 border-t border-hairline-soft pt-2",
                          )}
                        >
                          Approval or policy required
                        </div>
                        {approvalModels.map((model) => {
                          const key = getOptionKey(model);
                          const subtitleSplit = isHostedModelRoute(model.provider, model.apiMethod, model.id)
                            ? splitModelPickerDiscount(model.subtitle)
                            : { detail: model.subtitle?.trim() ?? "" };
                          const badgeLabel =
                            accessStatusBadgeLabel(model.accessStatus) ??
                            "Request access";
                          return (
                            <button
                              key={key}
                              type="button"
                              role="option"
                              aria-selected={false}
                              data-model-id={model.id}
                              data-model-spec={model.modelSpec ?? model.id}
                              data-provider={model.provider}
                              data-access-status={model.accessStatus}
                              onClick={() => handleSelectModel(model)}
                              className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover"
                            >
                              <span className="flex min-w-0 flex-col gap-0.5">
                                <span className="flex items-center gap-1.5">
                                  <span className="truncate text-sm leading-snug font-medium text-ink">
                                    {model.label}
                                  </span>
                                  <ModelProviderBadge model={model} />
                                  <ModelDiscountBadge label={subtitleSplit.discount} />
                                  <span
                                    className={cn(
                                      "shrink-0 rounded-full border px-1.5 py-px text-[10px] font-medium",
                                      model.accessStatus ===
                                        "policy_acceptance_required"
                                        ? "border-brand/30 bg-brand-soft text-brand-text"
                                        : "border-warn/30 bg-warn-soft text-warn",
                                    )}
                                  >
                                    {badgeLabel}
                                  </span>
                                </span>
                                <span className="truncate text-xs leading-tight text-warn">
                                  {model.accessStatus ===
                                  "policy_acceptance_required"
                                    ? "Accept usage policy to enable"
                                    : model.accessStatus === "request_pending"
                                      ? "Access request pending admin review"
                                      : "Click to request admin access & accept policy"}
                                </span>
                              </span>
                              <Lock
                                className="size-3.5 shrink-0 text-warn"
                                aria-hidden="true"
                              />
                            </button>
                          );
                        })}
                      </>
                    ) : null}

                    {unavailableModels.length > 0 ? (
                      <>
                        <div
                          data-testid="model-group-unavailable"
                          className={cn(
                            "px-2.5 pt-1.5 pb-0.5 text-[10.5px] font-medium text-muted-ink",
                            readyModels.length > 0 &&
                              "mt-1 border-t border-hairline-soft pt-2",
                          )}
                        >
                          Other providers (configure key)
                        </div>
                        {unavailableModels.map((model) => {
                          const key = getOptionKey(model);
                          const isSelected = matchedActiveModel
                            ? getOptionKey(matchedActiveModel) === key
                            : false;
                          const providerLabel = modelPickerProviderLabel(
                            model.provider, model.apiMethod, formatProviderBadgeLabel(model.provider),
                          );
                          const isHosted = isHostedModelRoute(model.provider, model.apiMethod, model.id);
                          const subtitleSplit = isHosted
                            ? splitModelPickerDiscount(model.subtitle)
                            : { detail: model.subtitle?.trim() ?? "" };
                          const unavailableSplit = model.unavailableReason
                            ? isHosted
                              ? splitModelPickerDiscount(model.unavailableReason)
                              : { detail: model.unavailableReason.trim() }
                            : undefined;
                          const discountLabel = subtitleSplit.discount ?? unavailableSplit?.discount;
                          const ctxLabel = formatModelPickerContext(
                            model.contextWindow, subtitleSplit.detail,
                          );
                          return (
                            <button
                              key={key}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              disabled
                              data-model-id={model.id}
                              data-model-spec={model.modelSpec ?? model.id}
                              data-provider={model.provider}
                              className="flex w-full cursor-not-allowed items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left opacity-55 transition-colors"
                            >
                              <span className="flex min-w-0 flex-col gap-0.5">
                                <span className="flex items-center gap-1.5">
                                  <span className="truncate text-sm leading-snug font-medium text-ink">
                                    {model.label}
                                  </span>
                                  <ModelProviderBadge model={model} />
                                  {ctxLabel ? (
                                    <span className="shrink-0 font-mono text-[10.5px] text-muted-ink tabular-nums">
                                      {ctxLabel}
                                    </span>
                                  ) : null}
                                  <ModelDiscountBadge label={discountLabel} />
                                </span>
                                <span className="truncate text-xs leading-tight text-warn">
                                  {unavailableSplit?.detail ||
                                    subtitleSplit.detail ||
                                    (providerLabel ? `Requires ${providerLabel} API key` : "Model unavailable")}
                                </span>
                              </span>
                              <Check
                                className="size-[15px] shrink-0 text-ink opacity-0"
                                aria-hidden="true"
                              />
                            </button>
                          );
                        })}
                      </>
                    ) : null}
                  </>
                )}
              </div>
            </ScrollArea>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
