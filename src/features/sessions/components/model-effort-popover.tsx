import * as React from "react"
import {
  SubagentPicker,
  type SubagentThinkingProps,
  subagentTrigger,
  navigatePickerGroup,
} from "@rayu-dev/rayucode-message-ui"
import {
  formatModelPickerContext,
  isHostedModelRoute,
  modelPickerProviderLabel,
  splitModelPickerDiscount,
} from "../../../../electron/shared/model-presentation.js"
import {
  subagentCatalogRows,
  formatSubagentModelSpec,
  matchesSubagentModel,
  resolveEffectiveSubagentSummary,
  type SubagentProfileChoice,
  type SubagentScope,
} from "../../../../electron/shared/subagent-model-selection.js"
import {
  formatEffortLabel,
  resolveEffortLadder,
} from "@rayu-dev/rayucode-session-core/client"
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileCheck2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Zap,
} from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { FALLBACK_MODELS, getEffortDescription } from "../constants/models"
import type { ModelOption, ReasoningEffort } from "../types"

export interface ModelEffortPopoverProps extends SubagentThinkingProps {
  modelId: string
  modelLabel: string
  effort: ReasoningEffort
  models?: readonly ModelOption[]
  onSelectModel: (
    model: ModelOption
  ) => void | Promise<{ ok?: boolean; effort?: string } | void>
  onSelectEffort: (
    effort: ReasoningEffort,
  ) => void | Promise<{ ok?: boolean } | void>
  onRefreshModels?: () => void | Promise<unknown>
  isRefreshing?: boolean
  stale?: boolean
  deferredNotice?: string | null
  subagentDraft?: boolean
  subagentLoading?: boolean
  subagentTargetKey?: string
  providerDefaultSubagentModel?: string | null
  subagentSessionOverride?: string | null
  subagentModel?: string | null
  globalSubagentModel?: string | null
  subagentProfiles?: readonly SubagentProfileChoice[]
  canUseSessionSubagentScope?: boolean
  subagentPending?: boolean
  subagentDisabled?: boolean
  onSelectSubagentModel?: (input: {
    model: string
    scope: SubagentScope
  }) => void | Promise<{ ok?: boolean; error?: string } | void>
  onManageAgents?: () => void
  defaultOpen?: boolean
  openRequest?: { stage: "effort" | "list"; tab?: "main" | "subagent" }
  initialStage?: "effort" | "list"
  disabled?: boolean
  className?: string
}

const OPEN_REFRESH_THROTTLE_MS = 5_000

const LOCKED_ACCESS_STATUSES = new Set([
  "request_required",
  "request_pending",
  "request_rejected",
  "policy_acceptance_required",
  "identity_verification_required",
  "permission_required",
  "denied",
])

function isModelAccessLocked(model: ModelOption): boolean {
  return Boolean(
    model.accessStatus && LOCKED_ACCESS_STATUSES.has(model.accessStatus),
  )
}

function resolveRequestUrl(model: ModelOption): string {
  const raw = model.requestUrl?.trim()
  if (raw) {
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.toString()
      }
    } catch {
      // Fall through to safe default URL.
    }
  }
  const bare = model.id.trim().replace(/^rayu[:/]/i, "")
  return `https://rayucode.com/dashboard/models/request/${encodeURIComponent(bare)}`
}

function accessStatusBadgeLabel(status?: string): string | null {
  switch (status) {
    case "request_required":
    case "request_rejected":
    case "permission_required":
      return "Request access"
    case "request_pending":
      return "Pending"
    case "policy_acceptance_required":
      return "Accept terms"
    case "identity_verification_required":
      return "Verify ID"
    case "denied":
      return "Revoked"
    default:
      return null
  }
}

export function ModelEffortPopover({
  modelId,
  modelLabel,
  effort,
  models = FALLBACK_MODELS,
  onSelectModel,
  onSelectEffort,
  onRefreshModels,
  isRefreshing = false,
  stale = false,
  deferredNotice = null,
  subagentDraft = false,
  subagentLoading = false,
  subagentTargetKey,
  providerDefaultSubagentModel,
  subagentSessionOverride,
  subagentModel,
  globalSubagentModel,
  subagentProfiles = [],
  canUseSessionSubagentScope = false,
  subagentPending = false,
  subagentDisabled = false,
  subagentEffort,
  globalSubagentEffort,
  supportsSubagentEffort,
  onSelectSubagentEffort,
  onSelectSubagentModel,
  onManageAgents,
  defaultOpen = false,
  openRequest,
  initialStage = "effort",
  disabled = false,
  className,
}: ModelEffortPopoverProps) {
  const isOfflineFallback = Boolean(stale || models.length === 0)
  const catalog = models.length > 0 ? models : FALLBACK_MODELS
  const activeModel = React.useMemo<ModelOption | undefined>(() => {
    const exact = catalog.find((m) => m.id === modelId)
    if (exact) return exact
    const normalized = modelId
      .trim()
      .replace(/^rayu[:/]/i, "")
      .toLowerCase()
    if (normalized && normalized !== "default") {
      const matched = catalog.find(
        (m) =>
          m.id
            .trim()
            .replace(/^rayu[:/]/i, "")
            .toLowerCase() === normalized,
      )
      if (matched) return matched
    }
    if (isOfflineFallback || !normalized || normalized === "default") {
      return catalog.find((m) => m.recommended) ?? catalog[0]
    }
    return undefined
  }, [catalog, isOfflineFallback, modelId])
  const displayModelLabel =
    activeModel &&
    (isHostedModelRoute(
      activeModel.provider,
      activeModel.apiMethod,
      activeModel.id,
    ) ||
      !modelLabel.trim() ||
      (modelLabel.trim().toLowerCase() === "default" &&
        activeModel.id !== "default"))
      ? activeModel.label
      : modelLabel
  const ladder = React.useMemo(
    () => resolveEffortLadder(activeModel),
    [activeModel],
  )
  const stops = ladder.stops
  const supportsEffort = ladder.supported && stops.length > 0
  const effectiveInitialStage: "effort" | "list" = supportsEffort
    ? initialStage
    : "list"

  const [open, setOpen] = React.useState(defaultOpen || Boolean(openRequest))
  const [triggerTipOpen, setTriggerTipOpen] = React.useState(false)
  const [activeTab, setActiveTab] = React.useState<"main" | "subagent">(
    openRequest?.tab ?? "main",
  )
  const [subagentSearch, setSubagentSearch] = React.useState("")
  const [lockedOrigin, setLockedOrigin] = React.useState<"main" | "subagent">(
    "main",
  )
  const [stage, setStage] = React.useState<"effort" | "list" | "access">(
    openRequest?.stage ?? effectiveInitialStage,
  )
  const [lockedModel, setLockedModel] = React.useState<ModelOption | null>(null)
  const lastOpenRefreshAtRef = React.useRef(0)
  const openRefreshInFlightRef = React.useRef(false)
  const [previousOpenRequest, setPreviousOpenRequest] =
    React.useState(openRequest)
  if (openRequest !== previousOpenRequest) {
    setPreviousOpenRequest(openRequest)
    if (openRequest) {
      setLockedModel(null)
      setActiveTab(openRequest.tab ?? "main")
      setStage(openRequest.stage)
      setOpen(true)
    }
  }

  const triggerOpenRefresh = React.useCallback(() => {
    if (!onRefreshModels || isRefreshing || openRefreshInFlightRef.current) {
      return
    }
    const now = Date.now()
    if (now - lastOpenRefreshAtRef.current < OPEN_REFRESH_THROTTLE_MS) {
      return
    }
    lastOpenRefreshAtRef.current = now
    openRefreshInFlightRef.current = true
    void Promise.resolve(onRefreshModels())
      .catch(() => undefined)
      .finally(() => {
        openRefreshInFlightRef.current = false
      })
  }, [isRefreshing, onRefreshModels])

  const prevOpenRequestRef = React.useRef(openRequest)
  React.useEffect(() => {
    if (openRequest && openRequest !== prevOpenRequestRef.current) {
      triggerOpenRefresh()
    }
    prevOpenRequestRef.current = openRequest
  }, [openRequest, triggerOpenRefresh])

  const activeLockedModel = React.useMemo(() => {
    if (!lockedModel) return null
    const bareLocked = lockedModel.id
      .trim()
      .replace(/^rayu[:/]/i, "")
      .toLowerCase()
    const fresh = catalog.find(
      (m) =>
        m.id === lockedModel.id ||
        m.id
          .trim()
          .replace(/^rayu[:/]/i, "")
          .toLowerCase() === bareLocked,
    )
    if (!fresh) return null
    return isModelAccessLocked(fresh) ? fresh : null
  }, [catalog, lockedModel])

  if (lockedModel && !activeLockedModel) {
    setLockedModel(null)
    if (stage === "access") {
      setStage("list")
    }
  }

  const displayedStage: "effort" | "list" | "access" =
    stage === "access" && activeLockedModel
      ? "access"
      : supportsEffort
        ? stage === "effort"
          ? "effort"
          : "list"
        : "list"
  const [isDragging, setIsDragging] = React.useState(false)
  const sliderRef = React.useRef<HTMLDivElement>(null)

  const normalizedEffort = effort.trim().toLowerCase()
  const rawIndex = stops.findIndex((s) => s.toLowerCase() === normalizedEffort)
  const defaultIndex = ladder.defaultStop
    ? Math.max(
        0,
        stops.findIndex(
          (s) => s.toLowerCase() === ladder.defaultStop?.toLowerCase(),
        ),
      )
    : 0
  const effortIndex = rawIndex >= 0 ? rawIndex : defaultIndex
  const activeStop = stops[effortIndex] ?? ladder.defaultStop ?? ""
  const activeEffortHeaderLabel = activeStop
    ? formatEffortLabel(activeStop, "header")
    : ""
  const progress = stops.length > 1 ? effortIndex / (stops.length - 1) : 0

  const fastStop = React.useMemo(() => {
    if (stops.length < 2) return null
    return (
      stops.find((s) => s.toLowerCase() === "minimal") ??
      stops.find((s) => s.toLowerCase() === "low") ??
      stops[0] ??
      null
    )
  }, [stops])

  const isFastMode = Boolean(
    fastStop && activeStop.toLowerCase() === fastStop.toLowerCase(),
  )

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (nextOpen) {
      setLockedModel(null)
      setActiveTab("main")
      setSubagentSearch("")
      setStage(supportsEffort ? initialStage : "list")
      triggerOpenRefresh()
    } else {
      setIsDragging(false)
      setLockedModel(null)
      setSubagentSearch("")
    }
  }

  const applyEffortByIndex = React.useCallback(
    (nextIndex: number, announce = false) => {
      if (stops.length === 0) return
      const clamped = Math.max(
        0,
        Math.min(stops.length - 1, Math.round(nextIndex)),
      )
      const nextStop = stops[clamped]
      if (!nextStop) return
      if (nextStop.toLowerCase() !== activeStop.toLowerCase()) {
        onSelectEffort(nextStop)
      }
      if (announce) {
        toast(`Reasoning effort: ${formatEffortLabel(nextStop, "header")}`)
      }
    },
    [activeStop, onSelectEffort, stops],
  )

  const updateFromClientX = React.useCallback(
    (clientX: number) => {
      const slider = sliderRef.current
      if (!slider || stops.length < 2) return
      const rect = slider.getBoundingClientRect()
      if (rect.width <= 0) return
      const usable = Math.max(1, rect.width - 34)
      const rel = Math.max(0, Math.min(1, (clientX - rect.left - 17) / usable))
      const idx = Math.round(rel * (stops.length - 1))
      applyEffortByIndex(idx, false)
    },
    [applyEffortByIndex, stops.length],
  )

  const handleSliderPointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if ((event.target as HTMLElement).closest("[data-effort-stop]")) {
      return
    }
    setIsDragging(true)
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // ignore in environments without pointer capture support
      }
    }
    updateFromClientX(event.clientX)
  }

  const handleSliderPointerMove = (
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!isDragging) return
    updateFromClientX(event.clientX)
  }

  const handleSliderPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return
    setIsDragging(false)
    if (typeof event.currentTarget.releasePointerCapture === "function") {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // ignore
      }
    }
    if (activeEffortHeaderLabel) {
      toast(`Reasoning effort: ${activeEffortHeaderLabel}`)
    }
  }

  const handleSliderKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (stops.length === 0) return
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        event.preventDefault()
        applyEffortByIndex(effortIndex + 1, true)
        break
      case "ArrowLeft":
      case "ArrowDown":
        event.preventDefault()
        applyEffortByIndex(effortIndex - 1, true)
        break
      case "Home":
        event.preventDefault()
        applyEffortByIndex(0, true)
        break
      case "End":
        event.preventDefault()
        applyEffortByIndex(stops.length - 1, true)
        break
      default:
        break
    }
  }

  const handleFastToggle = async () => {
    if (!fastStop) return
    const targetStop = isFastMode
      ? (ladder.defaultStop ?? stops[stops.length - 1] ?? fastStop)
      : fastStop
    const res = await Promise.resolve(onSelectEffort(targetStop))
    if (res && typeof res === "object" && res.ok === false) return
    const label = formatEffortLabel(targetStop, "header")
    toast(
      !isFastMode
        ? `Quick effort enabled (${label})`
        : `Reasoning effort: ${label}`,
    )
  }

  const handleReset = async () => {
    let configDefaultModel: string | null = null
    let configAnthropicEffort: string | null = null
    let configOpenaiEffort: string | null = null
    try {
      const cfg = await ipcClient.harness.getConfig(["provider"])
      const rawModel = cfg?.values?.["provider.default_model"]
      if (typeof rawModel === "string" && rawModel.trim()) {
        configDefaultModel = rawModel.trim()
      }
      const rawAnthropic = cfg?.values?.["provider.anthropic_reasoning_effort"]
      const rawOpenai = cfg?.values?.["provider.openai_reasoning_effort"]
      if (typeof rawAnthropic === "string" && rawAnthropic.trim()) {
        configAnthropicEffort = rawAnthropic.trim()
      }
      if (typeof rawOpenai === "string" && rawOpenai.trim()) {
        configOpenaiEffort = rawOpenai.trim()
      }
    } catch {
      // Fall back to catalog default when engine config is unavailable
    }

    const matchConfigModel = configDefaultModel
      ? catalog.find(
          (m) =>
            !isModelAccessLocked(m) &&
            (m.id.toLowerCase() === configDefaultModel!.toLowerCase() ||
              `${m.provider}:${m.id}`.toLowerCase() ===
                configDefaultModel!.toLowerCase()),
        )
      : undefined

    const defaultModel =
      matchConfigModel ??
      catalog.find((m) => m.recommended && !isModelAccessLocked(m)) ??
      catalog.find((m) => !isModelAccessLocked(m)) ??
      catalog[0] ??
      activeModel
    if (!defaultModel) return
    const defaultModelLadder = resolveEffortLadder(defaultModel)
    const modelRes = await Promise.resolve(onSelectModel(defaultModel))
    if (modelRes && typeof modelRes === "object" && modelRes.ok === false) {
      return
    }
    if (defaultModelLadder.supported) {
      const providerKey =
        `${defaultModel.provider} ${defaultModel.id}`.toLowerCase()
      const configEffort =
        providerKey.includes("openai") ||
        providerKey.includes("gpt") ||
        providerKey.includes("codex")
          ? (configOpenaiEffort ?? configAnthropicEffort)
          : providerKey.includes("anthropic") || providerKey.includes("claude")
            ? (configAnthropicEffort ?? configOpenaiEffort)
            : null
      const matchedConfigEffort = configEffort
        ? defaultModelLadder.stops.find(
            (s) => s.toLowerCase() === configEffort.toLowerCase(),
          )
        : undefined
      const targetEffort = matchedConfigEffort ?? defaultModelLadder.defaultStop
      if (targetEffort) {
        const effRes = await Promise.resolve(onSelectEffort(targetEffort))
        if (effRes && typeof effRes === "object" && effRes.ok === false) {
          return
        }
        toast(
          `Reset to ${defaultModel.label} · ${formatEffortLabel(targetEffort, "header")}`,
        )
        return
      }
    }
    toast(`Reset to ${defaultModel.label}`)
  }

  const handleSelectModel = async (model: ModelOption) => {
    if (isModelAccessLocked(model)) {
      setLockedOrigin("main")
      setLockedModel(model)
      setStage("access")
      return
    }
    const nextLadder = resolveEffortLadder(model)
    setLockedModel(null)
    setStage(nextLadder.supported ? "effort" : "list")
    setOpen(false)
    const res = await Promise.resolve(onSelectModel(model))
    if (res && typeof res === "object" && res.ok === false) {
      return
    }
    if (nextLadder.supported && nextLadder.defaultStop) {
      const nextEffortLabel = formatEffortLabel(
        (res && typeof res === "object" ? res.effort : undefined) ??
          nextLadder.stops.find(
            (s) => s.toLowerCase() === activeStop.toLowerCase()
          ) ??
          nextLadder.defaultStop,
        "header"
      )
      toast(`Model: ${model.label} · ${nextEffortLabel}`)
    } else {
      toast(`Model: ${model.label}`)
    }
  }

  const hasSubagentSupport = Boolean(onSelectSubagentModel)
  const subagentSummary = resolveEffectiveSubagentSummary({
    sessionSubagentModel: subagentModel,
    globalSubagentModel,
    providerDefaultSubagentModel,
    subagentSessionOverride,
    draft: subagentDraft,
    canUseSessionScope: canUseSessionSubagentScope,
    models: catalog,
    profiles: subagentProfiles,
  })
  const inheritedModel = activeModel ?? models.find((m) => matchesSubagentModel(modelId, m))
  const { hasSubagentIndicator, subagentDescription } = subagentTrigger(
    subagentSummary, inheritedModel, models, matchesSubagentModel,
    hasSubagentSupport && !subagentLoading, subagentDraft,
    Boolean(supportsSubagentEffort && onSelectSubagentEffort),
    subagentEffort, globalSubagentEffort,
  )

  const baseTooltipLabel =
    supportsEffort && activeEffortHeaderLabel
      ? `${displayModelLabel} · ${activeEffortHeaderLabel}`
      : displayModelLabel
  const tooltipLabel = subagentDescription
    ? `${baseTooltipLabel} · ${subagentDescription}`
    : baseTooltipLabel

  const showTopTabBar = hasSubagentSupport && displayedStage !== "access"

  return (
    <TooltipProvider delayDuration={120}>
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
                aria-description={subagentDescription}
                aria-haspopup="dialog"
                aria-expanded={open}
                className={cn(
                  "inline-flex min-w-0 max-w-full shrink cursor-pointer items-center gap-1.5 overflow-hidden rounded-full border border-transparent px-2 py-[5px] text-xs font-medium whitespace-nowrap text-ink transition-all outline-none select-none hover:border-premium hover:bg-active hover:shadow-bevel-surface focus:outline-none focus-visible:outline-none data-[state=open]:border-premium data-[state=open]:bg-active data-[state=open]:shadow-bevel-surface disabled:pointer-events-none disabled:opacity-50 @min-[420px]/composer:px-[11px]",
                  className,
                )}
              >
                <span className="min-w-0 truncate font-medium text-ink">
                  {displayModelLabel}
                </span>
                {supportsEffort && activeEffortHeaderLabel ? (
                  <span
                    data-testid="model-effort-trigger-effort"
                    className="shrink-0 font-normal text-muted-ink @max-[360px]/composer:hidden group-data-running/row:@max-[420px]/composer:hidden"
                  >
                    {activeEffortHeaderLabel}
                  </span>
                ) : null}
                {hasSubagentIndicator ? (
                  <span
                    data-testid="model-subagent-override-dot"
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-brand"
                  />
                ) : null}
                <ChevronDown
                  className={cn(
                    "size-3 shrink-0 text-muted-ink transition-transform duration-150",
                    open && "rotate-180 text-body",
                  )}
                  aria-hidden="true"
                />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top">{tooltipLabel}</TooltipContent>
        </Tooltip>

        <PopoverContent
          side="top"
          align="start"
          sideOffset={12}
          className="rayu-card-bevel max-h-[var(--radix-popover-content-available-height)] w-[min(376px,calc(100vw-16px))] overflow-y-auto rounded-[18px] border border-premium-hi bg-popover-solid p-0 shadow-rayu-2"
        >
          {showTopTabBar ? (
            <div className="border-b border-hairline-soft px-2.5 pt-2.5 pb-2">
              <div
                role="tablist"
                aria-label="Model target"
                onKeyDown={navigatePickerGroup}
                className="grid grid-cols-2 gap-1 rounded-[11px] border border-hairline-soft bg-inset p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "main"}
                  tabIndex={activeTab === "main" ? 0 : -1}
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
                  tabIndex={activeTab === "subagent" ? 0 : -1}
                  data-testid="model-popover-tab-subagent"
                  onClick={() => {
                    setActiveTab("subagent")
                    triggerOpenRefresh()
                  }}
                  className={cn(
                    "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[9px] px-2.5 py-1 text-xs font-medium transition-colors",
                    activeTab === "subagent"
                      ? "bg-active text-ink shadow-bevel-surface"
                      : "text-muted-ink hover:text-ink",
                  )}
                >
                  <span>Subagent</span>
                  {hasSubagentIndicator ? (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-brand"
                    />
                  ) : null}
                </button>
              </div>
            </div>
          ) : null}

          {displayedStage === "access" && activeLockedModel ? (
            <div
              data-testid="model-access-required-card"
              className="w-full p-3"
            >
              <div className="mb-2.5 flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setLockedModel(null)
                    if (lockedOrigin === "subagent") {
                      setActiveTab("subagent")
                      setStage(supportsEffort ? "effort" : "list")
                    } else {
                      setStage("list")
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
                      activeLockedModel.accessStatus ===
                        "policy_acceptance_required"
                        ? "border-brand/30 bg-brand-soft text-brand-text"
                        : "border-warn/30 bg-warn-soft text-warn",
                    )}
                  >
                    {activeLockedModel.accessStatus ===
                    "policy_acceptance_required" ? (
                      <ShieldAlert className="size-4" aria-hidden="true" />
                    ) : (
                      <Lock className="size-4" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13px] leading-snug font-semibold text-ink">
                      {activeLockedModel.accessStatus ===
                      "policy_acceptance_required"
                        ? "First-time Terms & Conditions required"
                        : activeLockedModel.accessStatus === "request_pending"
                          ? "Access request pending review"
                          : activeLockedModel.accessStatus ===
                              "request_rejected"
                            ? "Access request declined"
                            : activeLockedModel.accessStatus === "denied"
                              ? "Model access revoked"
                              : "Permission required"}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-ink">
                      {activeLockedModel.label}
                    </div>
                  </div>
                </div>

                <p className="text-xs leading-relaxed text-muted-ink">
                  {activeLockedModel.accessStatus ===
                  "policy_acceptance_required"
                    ? "You have permission to use this model, but you must review and accept the active Terms & Conditions before your first use."
                    : activeLockedModel.accessStatus === "request_pending"
                      ? "Your request is pending review by the RayuCode team. Open the status page or manage it below."
                      : activeLockedModel.accessStatus === "request_rejected"
                        ? "Your previous request was declined. Review the RayuCode team feedback and submit a new request below."
                        : activeLockedModel.accessStatus === "denied"
                          ? "Your access to this model was revoked by an administrator. Contact the RayuCode team for assistance."
                          : "You don't have permission to use this model. Please request access from the RayuCode team before using it."}
                </p>

                <div className="mt-1 flex flex-col gap-1.5">
                  {activeLockedModel.accessStatus ===
                  "policy_acceptance_required" ? (
                    <button
                      type="button"
                      data-testid="model-access-review-terms-btn"
                      onClick={() => {
                        useAppStore.getState().openModelAccessPrompt({
                          modelCode: activeLockedModel.id,
                          modelLabel: activeLockedModel.label,
                          accessStatus:
                            activeLockedModel.accessStatus ||
                            "policy_acceptance_required",
                          requestUrl: resolveRequestUrl(activeLockedModel),
                          policyTitle: activeLockedModel.policyTitle,
                          policyVersion: activeLockedModel.policyVersion,
                        })
                        setOpen(false)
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
                      const url = resolveRequestUrl(activeLockedModel)
                      void ipcClient.native.openExternal(url)
                    }}
                    className={cn(
                      "inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-xs font-medium transition-opacity hover:opacity-90",
                      activeLockedModel.accessStatus ===
                        "policy_acceptance_required"
                        ? "border border-hairline bg-raised text-ink hover:bg-hover"
                        : "bg-brand text-brand-ink",
                    )}
                  >
                    <span>
                      {activeLockedModel.accessStatus ===
                      "policy_acceptance_required"
                        ? "Open Policy Acceptance Page"
                        : "Request Access from RayuCode Team"}
                    </span>
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </button>

                  {onRefreshModels ? (
                    <button
                      type="button"
                      data-testid="model-access-refresh-btn"
                      disabled={isRefreshing}
                      onClick={() => {
                        void Promise.resolve(onRefreshModels())
                          .catch(() => undefined)
                          .finally(() => {
                            setLockedModel(null)
                            if (lockedOrigin === "subagent") {
                              setActiveTab("subagent")
                              setStage(supportsEffort ? "effort" : "list")
                            } else {
                              setStage("list")
                            }
                          })
                      }}
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-hairline bg-raised px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50"
                    >
                      <RefreshCw
                        className={cn(
                          "size-3.5",
                          isRefreshing && "animate-spin",
                        )}
                        aria-hidden="true"
                      />
                      <span>Refresh status</span>
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : onSelectSubagentModel && activeTab === "subagent" ? (
            <SubagentPicker
              key={subagentTargetKey ?? (subagentDraft ? "draft" : "session")}
              rows={subagentCatalogRows(
                catalog,
                isModelAccessLocked,
                accessStatusBadgeLabel,
                formatSubagentModelSpec,
              )}
              profiles={subagentProfiles}
              summary={subagentSummary}
              mainModel={inheritedModel}
              stale={Boolean(stale)}
              supportsSubagentEffort={supportsSubagentEffort}
              subagentEffort={subagentEffort}
              globalSubagentEffort={globalSubagentEffort}
              onSelectSubagentEffort={onSelectSubagentEffort}
              describeEffort={getEffortDescription}
              mainLabel={displayModelLabel}
              draft={subagentDraft}
              loading={subagentLoading || !canUseSessionSubagentScope}
              disabled={subagentDisabled}
              pending={subagentPending}
              refreshing={isRefreshing}
              search={subagentSearch}
              onSearch={setSubagentSearch}
              onRefresh={onRefreshModels}
              onAccess={(model) => {
                setLockedOrigin("subagent")
                setLockedModel(model)
                setStage("access")
              }}
              onManage={
                onManageAgents
                  ? () => {
                      setOpen(false)
                      onManageAgents()
                    }
                  : undefined
              }
              onSelect={onSelectSubagentModel}
              onSaved={(message) => {
                setOpen(false)
                toast(message)
              }}
              matches={matchesSubagentModel}
            />
          ) : displayedStage === "effort" ? (
            <div
              role="dialog"
              aria-label="Reasoning effort"
              data-testid="effort-stage-card"
              className="w-full px-[18px] pt-4 pb-[18px]"
            >
              <div className="mb-2.5 grid grid-cols-[32px_1fr_32px] items-start gap-1.5">
                {supportsEffort && stops.length >= 2 && fastStop ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => {
                          void handleFastToggle()
                        }}
                        aria-label={`Quick (${formatEffortLabel(fastStop, "header")} effort)`}
                        aria-pressed={isFastMode}
                        data-testid="effort-fast-btn"
                        className={cn(
                          "grid size-[30px] cursor-pointer place-items-center rounded-[9px] border border-transparent text-muted-ink transition-colors hover:border-hairline hover:bg-hover hover:text-ink",
                          isFastMode &&
                            "border-brand/40 bg-brand-soft text-brand-text",
                        )}
                      >
                        <Zap className="size-4" aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      Quick ({formatEffortLabel(fastStop, "header")} effort)
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <span aria-hidden="true" />
                )}

                <div className="flex flex-col items-center gap-0.5 pt-0.5 text-center">
                  {supportsEffort && activeEffortHeaderLabel ? (
                    <div
                      data-testid="effort-level-value"
                      className="text-[19px] leading-[1.15] font-semibold tracking-[-0.02em] text-brand-text"
                    >
                      {activeEffortHeaderLabel}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setStage("list")
                      triggerOpenRefresh()
                    }}
                    data-testid="open-model-list-btn"
                    className="group inline-flex cursor-pointer items-center gap-0.5 rounded-full py-0.5 pr-2 pl-2.5 text-[13.5px] font-normal text-body transition-colors hover:bg-hover hover:text-ink"
                  >
                    <span>{displayModelLabel}</span>
                    <ChevronRight
                      className="size-3.5 text-muted-ink transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                      aria-hidden="true"
                    />
                  </button>
                </div>

                {supportsEffort ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => {
                          void handleReset()
                        }}
                        aria-label="Reset to default model and effort"
                        data-testid="effort-reset-btn"
                        className="grid size-[30px] cursor-pointer place-items-center rounded-[9px] border border-transparent text-muted-ink transition-colors hover:border-hairline hover:bg-hover hover:text-ink"
                      >
                        <RefreshCw className="size-4" aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      Reset to engine default
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <span aria-hidden="true" />
                )}
              </div>

              {supportsEffort ? (
                <>
                  <p
                    data-testid="effort-description"
                    className="mb-3 min-h-8 text-center text-xs leading-snug text-muted-ink"
                  >
                    {getEffortDescription(activeStop)}
                  </p>

                  {deferredNotice ? (
                    <div className="mb-3 flex justify-center">
                      <Badge variant="warn" data-testid="effort-deferred-badge">
                        <Clock className="size-3" aria-hidden="true" />
                        <span>{deferredNotice}</span>
                      </Badge>
                    </div>
                  ) : null}

                  <div
                    ref={sliderRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="Reasoning effort"
                    aria-valuemin={0}
                    aria-valuemax={Math.max(0, stops.length - 1)}
                    aria-valuenow={effortIndex}
                    aria-valuetext={activeEffortHeaderLabel}
                    data-testid="effort-slider"
                    onPointerDown={handleSliderPointerDown}
                    onPointerMove={handleSliderPointerMove}
                    onPointerUp={handleSliderPointerUp}
                    onKeyDown={handleSliderKeyDown}
                    className="relative h-9 cursor-pointer touch-none rounded-full border border-hairline bg-hover select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div
                      aria-hidden="true"
                      className="rayu-effort-bar pointer-events-none absolute inset-y-0 left-0 rounded-full transition-[width] duration-150"
                      style={{
                        width: `calc(34px + (100% - 34px) * ${progress})`,
                      }}
                    />

                    {stops.map((stop, idx) => {
                      const stopProgress =
                        stops.length > 1 ? idx / (stops.length - 1) : 0
                      const isFilled = idx < effortIndex
                      const isCurrent = idx === effortIndex
                      const headerLabel = formatEffortLabel(stop, "header")
                      return (
                        <button
                          key={stop}
                          type="button"
                          data-effort-stop={idx}
                          data-effort-value={stop}
                          aria-label={headerLabel}
                          aria-pressed={isCurrent}
                          onClick={(event) => {
                            event.stopPropagation()
                            applyEffortByIndex(idx, true)
                          }}
                          style={{
                            left: `calc(17px + (100% - 34px) * ${stopProgress})`,
                          }}
                          className="group absolute top-1/2 z-[2] grid size-[34px] -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center rounded-full focus:outline-none"
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "size-[5px] rounded-full transition-transform duration-150 group-hover:scale-125",
                              isFilled
                                ? "bg-white/60"
                                : "bg-muted-ink/45 group-hover:bg-ink/70",
                            )}
                          />
                        </button>
                      )
                    })}

                    <div
                      aria-hidden="true"
                      data-testid="effort-slider-thumb"
                      className={cn(
                        "pointer-events-none absolute top-0 z-[3] size-[34px] rounded-full border border-hairline/40 bg-white shadow-rayu-1 transition-[left,transform] duration-150",
                        isDragging && "scale-[1.04]",
                      )}
                      style={{
                        left: `calc((100% - 34px) * ${progress})`,
                      }}
                    />
                  </div>

                  <div className="mt-2 flex items-center justify-between px-1.5 text-[10.5px] font-medium text-muted-ink">
                    {stops.map((stop, idx) => (
                      <span
                        key={stop}
                        className={cn(
                          "transition-colors",
                          idx === effortIndex && "text-brand-text",
                        )}
                      >
                        {formatEffortLabel(stop, "tick")}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div
                  data-testid="effort-fixed-note"
                  className="rounded-lg border border-hairline-soft bg-inset px-3 py-2 text-center text-xs text-muted-ink"
                >
                  Reasoning effort is fixed for this model.
                </div>
              )}
            </div>
          ) : (
            <div data-testid="model-list-card" className="w-full p-1.5">
              <div className="flex items-center justify-between px-1.5 pt-1 pb-2">
                {supportsEffort ? (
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
                    data-testid="model-list-heading"
                    className="px-1.5 py-1 text-[12.5px] font-medium tracking-[-0.01em] text-muted-ink"
                  >
                    Select model
                  </span>
                )}
                {onRefreshModels ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => void onRefreshModels()}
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
                ) : null}
              </div>

              {isOfflineFallback ? (
                <div
                  data-testid="offline-preview-catalog-banner"
                  className="mx-1.5 mb-1.5 flex items-center justify-between gap-2 rounded-lg border border-hairline-soft bg-inset px-2.5 py-1.5 text-[11px] text-muted-ink"
                >
                  <span>Offline preview catalog</span>
                  <span className="font-mono text-[10px] text-faint">
                    cached
                  </span>
                </div>
              ) : null}

              <ScrollArea className="h-[326px]">
                <div
                  role="listbox"
                  aria-label="Select model"
                  className="flex flex-col gap-0.5 pr-2 pl-0.5"
                >
                  {catalog.length === 0 ? (
                    <div className="px-3 py-6 text-center text-xs text-muted-ink">
                      No discovered models yet. Refresh to query the daemon.
                    </div>
                  ) : (
                    catalog.map((model) => {
                      const isSelected =
                        model.id === (activeModel?.id ?? modelId)
                      const isHosted = isHostedModelRoute(
                        model.provider,
                        model.apiMethod,
                        model.id,
                      )
                      const subtitleSplit = isHosted
                        ? splitModelPickerDiscount(model.subtitle)
                        : { detail: model.subtitle?.trim() ?? "" }
                      const unavailableSplit = model.unavailableReason
                        ? isHosted
                          ? splitModelPickerDiscount(model.unavailableReason)
                          : { detail: model.unavailableReason.trim() }
                        : undefined
                      const discountLabel =
                        subtitleSplit.discount ?? unavailableSplit?.discount
                      const subtitleText = subtitleSplit.detail
                      const unavailableText = unavailableSplit?.detail
                      const ctxLabel = formatModelPickerContext(
                        model.contextWindow,
                        subtitleText,
                      )
                      const providerLabel = modelPickerProviderLabel(
                        model.provider,
                        model.apiMethod,
                      )
                      const locked = isModelAccessLocked(model)
                      const statusBadge = accessStatusBadgeLabel(
                        model.accessStatus,
                      )
                      return (
                        <button
                          key={model.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-model-id={model.id}
                          data-access-status={model.accessStatus}
                          onClick={() => {
                            void handleSelectModel(model)
                          }}
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-transparent px-3 py-2 text-left transition-colors hover:bg-hover",
                            isSelected && "border-hairline bg-active",
                          )}
                        >
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-sm leading-snug font-medium text-ink">
                                {model.label}
                              </span>
                              {providerLabel ? (
                                <span className="shrink-0 font-mono text-[10.5px] text-muted-ink">
                                  {providerLabel}
                                </span>
                              ) : null}
                              {ctxLabel ? (
                                <span className="shrink-0 font-mono text-[10.5px] text-muted-ink tabular-nums">
                                  {ctxLabel}
                                </span>
                              ) : null}
                              {discountLabel ? (
                                <span
                                  data-testid="model-discount-badge"
                                  className="shrink-0 rounded-full border border-brand/30 bg-brand-soft px-1.5 py-px text-[10px] font-medium whitespace-nowrap text-brand-text tabular-nums"
                                >
                                  {discountLabel}
                                </span>
                              ) : null}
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
                            ) : model.unavailableReason && unavailableText ? (
                              <span className="truncate text-xs leading-tight text-warn">
                                {unavailableText}
                              </span>
                            ) : subtitleText ? (
                              <span className="truncate text-xs leading-tight text-muted-ink">
                                {subtitleText}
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
                      )
                    })
                  )}
                </div>
              </ScrollArea>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  )
}
