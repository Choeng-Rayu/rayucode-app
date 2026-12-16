import type {
  ModelOption,
  PermissionModeId,
  PermissionModeOption,
  QuickStartSuggestion,
  ReasoningEffort,
} from "../types"

export const DEFAULT_MODEL_ID = "default"
export const DEFAULT_MODEL_LABEL = "Default"
export const DEFAULT_EFFORT: ReasoningEffort = ""
export const DEFAULT_PERMISSION_MODE_ID: PermissionModeId = "default"
export const DEFAULT_PROJECT = "rayucode-v2"
export const DEFAULT_CHECKOUT = "Local Checkout"

/**
 * Curated offline preview catalog matching `rayucode-v2` engine effort ladders
 * (`crates/rayucode-provider-core/src/models.rs`) when the daemon is offline.
 */
export const FALLBACK_MODELS: readonly ModelOption[] = [
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    subtitle: "Rayu Cloud · Flagship reasoning",
    provider: "rayu",
    apiMethod: "rayu",
    recommended: true,
    contextWindow: 200_000,
    supportedEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
    defaultEffort: "medium",
  },
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    subtitle: "Rayu Cloud · Fast daily driver",
    provider: "rayu",
    apiMethod: "rayu",
    contextWindow: 200_000,
    supportedEfforts: ["none", "low", "medium", "high", "max"],
    defaultEffort: "medium",
  },
  {
    id: "gpt-5.2",
    label: "GPT-5.2",
    subtitle: "Rayu Cloud · High-precision coding",
    provider: "rayu",
    apiMethod: "rayu",
    contextWindow: 400_000,
    supportedEfforts: [
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ],
    defaultEffort: "medium",
  },
  {
    id: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro",
    subtitle: "Rayu Cloud · 1M context reasoning",
    provider: "rayu",
    apiMethod: "rayu",
    contextWindow: 1_000_000,
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
  },
  {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    subtitle: "Rayu Cloud · Fast lightweight",
    provider: "rayu",
    apiMethod: "rayu",
    contextWindow: 200_000,
    supportedEfforts: [],
  },
  {
    id: "deepseek-r1",
    label: "DeepSeek R1",
    subtitle: "Rayu Cloud · Open-weights reasoning",
    provider: "rayu",
    apiMethod: "rayu",
    contextWindow: 128_000,
    supportedEfforts: ["none", "low", "medium", "high", "max"],
    defaultEffort: "medium",
  },
] as const

/**
 * Minimal offline fallback for Local Permission Modes when daemon capabilities
 * are not yet loaded.
 */
export const FALLBACK_PERMISSION_MODES: readonly PermissionModeOption[] = [
  {
    id: "default",
    label: "Ask",
    description: "Ask before running tools that change anything.",
    isDefault: true,
    iconName: "lock",
  },
  {
    id: "acceptEdits",
    label: "Auto-edit",
    description: "Apply file edits without asking. Still asks for commands.",
    iconName: "shield-outline",
  },
  {
    id: "plan",
    label: "Plan",
    description:
      "Investigate and write a plan without asking. Never changes your code.",
    iconName: "eye",
  },
  {
    id: "fullManage",
    label: "Full Manage",
    description: "Run all non-interactive tools without asking.",
    iconName: "shield-alert",
  },
  {
    id: "orchestrator",
    label: "Orchestrator",
    description:
      "Full access for delegated workers; the main agent only coordinates.",
    iconName: "swarm",
  },
] as const

export const HOME_PROJECTS: readonly string[] = [
  "rayucode-v2",
  "rayu-web",
  "specs-and-docs",
] as const

export const HOME_CHECKOUTS: readonly string[] = [
  "Local Checkout",
  "Isolated Worktree",
] as const

export const QUICK_START_SUGGESTIONS: readonly QuickStartSuggestion[] = [
  {
    id: "qs_retire_cache",
    label: "Retire SessionCache via ShardStore",
    prompt:
      "Retire SessionCache in src/session/cache.rs and route reads through ShardStore::lookup with the LRU budget preserved.",
    kind: "code",
  },
  {
    id: "qs_swarm_retry",
    label: "Parallel Swarm: gateway retry tests",
    prompt:
      "Audit gateway retry budget tests and verify deduplication across worker worktrees.",
    kind: "swarm",
  },
  {
    id: "qs_cost_sheet",
    label: "Update Q4 token cost workbook",
    prompt:
      "Recalculate KV prompt cache savings in Q4-Token-Cost-Model.xlsx and summarize deltas in MIGRATION_PLAN.md.",
    kind: "sheet",
  },
  {
    id: "qs_browser_preview",
    label: "Inspect localhost:3000 dashboard",
    prompt:
      "/preview browser Verify credits usage dashboard KPIs and latency deltas on localhost:3000.",
    kind: "preview",
  },
] as const

const EFFORT_DESCRIPTIONS: Record<string, string> = {
  none: "Direct responses with extended reasoning turned off.",
  minimal: "Minimal reasoning for the fastest possible turn latency.",
  low: "Faster responses with lighter reasoning for quick edits.",
  medium: "Balances speed and reasoning depth for everyday tasks.",
  high: "Deeper multi-step reasoning for complex architecture and debugging.",
  xhigh: "Extended deep deliberation for intricate multi-file engineering.",
  max: "Maximum reasoning depth for the hardest engineering problems.",
}

export function getEffortDescription(stop: string): string {
  const key = stop.trim().toLowerCase()
  return (
    EFFORT_DESCRIPTIONS[key] ??
    "Adjusts how deeply the model deliberates before answering."
  )
}

export function nextPermissionModeId(
  current: PermissionModeId,
  modes: readonly PermissionModeOption[] = FALLBACK_PERMISSION_MODES
): PermissionModeId {
  const list = modes.length > 0 ? modes : FALLBACK_PERMISSION_MODES
  const idx = list.findIndex((mode) => mode.id === current)
  const next = list[(idx + 1) % list.length]
  return next ? next.id : DEFAULT_PERMISSION_MODE_ID
}

export function getPermissionMode(
  id: PermissionModeId,
  modes: readonly PermissionModeOption[] = FALLBACK_PERMISSION_MODES
): PermissionModeOption {
  const list = modes.length > 0 ? modes : FALLBACK_PERMISSION_MODES
  return list.find((mode) => mode.id === id) ?? list[0]
}

export function parsePermissionModeArg(raw: string): PermissionModeId | null {
  const normalized = raw.trim().toLowerCase().replace(/[\s_-]+/g, "")
  switch (normalized) {
    case "default":
    case "ask":
      return "default"
    case "acceptedits":
    case "autoedit":
      return "acceptEdits"
    case "plan":
    case "planmode":
      return "plan"
    case "fullmanage":
    case "fullaccess":
    case "bypasspermissions":
      return "fullManage"
    case "orchestrator":
    case "orchestrate":
    case "orchestratormode":
      return "orchestrator"
    default:
      return null
  }
}
