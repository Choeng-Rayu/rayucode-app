import type { EffortRouteLike } from "@rayu-dev/rayucode-session-core/client";
import {
  isHostedModelRoute,
  splitModelPickerDiscount,
  modelPickerProviderLabel,
  formatModelPickerContext,
} from "./model-presentation.js";

export type SubagentScope = "session" | "global";

export const SUBAGENT_EFFORT_TOKEN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function readSubagentEffort(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

type SubagentWrite = Promise<{ ok?: boolean; error?: string; message?: string } | void>;

export function subagentSelectionHandlers(options: {
  draft: boolean;
  ready: boolean;
  stageModel: (model: string) => void;
  stageEffort: (effort: string) => void;
  saveModel: (input: { model: string; scope: SubagentScope }) => SubagentWrite;
  saveEffort: (input: { effort: string; scope: SubagentScope }) => SubagentWrite;
}) {
  async function select(scope: SubagentScope, value: string, stage: (value: string) => void, save: () => SubagentWrite) {
    if (!value.trim()) return { ok: false, error: "Choose a subagent model or thinking level." };
    if (scope === "global") return save();
    if (options.draft) {
      stage(value.trim());
      return { ok: true };
    }
    if (!options.ready) {
      return { ok: false, error: "Connecting to this chat… Try again once it is ready." };
    }
    return save();
  }
  return {
    model: (input: { model: string; scope: SubagentScope }) =>
      select(input.scope, input.model, options.stageModel, () => options.saveModel(input)),
    effort: (input: { effort: string; scope: SubagentScope }) =>
      select(input.scope, input.effort, options.stageEffort, () => options.saveEffort(input)),
  };
}

// A provisional draft can be retargeted to another workspace without changing its ID.
export function subagentDraftKey(
  draft:
    | {
        draftId: string;
        workingDir: string | null;
        workspaceId?: string | null;
      }
    | null
    | undefined,
  project: string | null | undefined,
): string {
  return JSON.stringify([
    draft?.draftId,
    draft?.workspaceId,
    draft?.workingDir ?? project,
  ]);
}

export function isLiveDesktopSessionId(id?: string | null): id is string {
  const value = id?.trim();
  return Boolean(value && !value.startsWith("ses_") && !value.startsWith("draft_"));
}

export function matchesSavedSubagentEffort(saved: string | null | undefined, desired: string): boolean {
  return saved === (desired === "default" ? null : desired);
}

export function matchesSavedRule(
  saved: string | null | undefined,
  desired: string,
): boolean {
  if (saved === undefined) return false;
  if (desired === "default") return saved === null || saved === "default";
  if (desired === "inherit") return saved === "inherit";
  return areSubagentSpecsEquivalent(saved, desired);
}

const restrictedRoutes = new Set([
  "request_required",
  "request_pending",
  "request_rejected",
  "policy_acceptance_required",
  "identity_verification_required",
  "permission_required",
  "plan_required",
  "denied",
]);

export function isSubagentRouteUnavailable(route: {
  available?: boolean;
  accessStatus?: string;
}): boolean {
  return (
    route.available === false || restrictedRoutes.has(route.accessStatus ?? "")
  );
}

export interface SubagentModelChoice extends EffortRouteLike {
  id: string;
  label: string;
  provider?: string;
  modelSpec?: string;
  apiMethod?: string;
  available?: boolean;
}

export interface SubagentProfileChoice {
  name: string;
  model: string;
  effort?: string | null;
  description?: string;
  scope?: SubagentScope;
}

export interface ResolvedSubagentSelection {
  kind: "inherit" | "persona" | "model" | "custom";
  label: string;
  spec: string | null;
  isOverride: boolean;
  matchedModel?: SubagentModelChoice;
  matchedProfile?: SubagentProfileChoice;
}

export interface EffectiveSubagentSummary {
  isOverride: boolean;
  effectiveLabel: string;
  effectiveScopeLabel: "This chat" | "Global" | "Provider default" | null;
  sessionRule: string | null;
  globalRule: string;
  providerLabel: string;
  providerSelection: ResolvedSubagentSelection;
  effectiveRaw: string | null;
  sessionExplicitInherit: boolean;
  globalSelection: ResolvedSubagentSelection;
  sessionSelection: ResolvedSubagentSelection;
}

function splitQualifiedSpec(value: string): {
  provider: string | null;
  bare: string;
} {
  const trimmed = value.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    const provider = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const bare = trimmed.slice(colonIdx + 1).trim();
    if (provider && bare) {
      return { provider, bare };
    }
  }
  const rayuSlash = trimmed.match(/^rayu\/(.+)$/i);
  if (rayuSlash && rayuSlash[1]?.trim()) {
    return { provider: "rayu", bare: rayuSlash[1].trim() };
  }
  return { provider: null, bare: trimmed };
}

function normalizeProviderKey(
  provider?: string,
  apiMethod?: string,
  id?: string,
): string | null {
  if (isHostedModelRoute(provider, apiMethod, id)) {
    return "rayu";
  }
  const normalized = provider?.trim().toLowerCase() ?? "";
  if (!normalized || normalized === "default") {
    return null;
  }
  return normalized;
}

export function formatSubagentModelSpec(model: SubagentModelChoice): string {
  const preferred = (model.modelSpec ?? model.id).trim();
  if (!preferred) return "";
  if (preferred.includes(":")) {
    return preferred;
  }
  const providerKey = normalizeProviderKey(
    model.provider,
    model.apiMethod,
    preferred,
  );
  return providerKey ? `${providerKey}:${preferred}` : preferred;
}

export function normalizeSubagentValue(value?: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "default" || lower === "inherit") {
    return null;
  }
  return trimmed;
}

export function isExplicitInheritValue(value?: string | null): boolean {
  return (value?.trim().toLowerCase() ?? "") === "inherit";
}

export function areSubagentSpecsEquivalent(
  a?: string | null,
  b?: string | null,
): boolean {
  const normA = normalizeSubagentValue(a);
  const normB = normalizeSubagentValue(b);
  if (!normA || !normB) return normA === normB;
  if (normA.toLowerCase() === normB.toLowerCase()) return true;

  const parsedA = splitQualifiedSpec(normA);
  const parsedB = splitQualifiedSpec(normB);
  if (parsedA.bare.toLowerCase() !== parsedB.bare.toLowerCase()) {
    return false;
  }
  if (parsedA.provider && parsedB.provider) {
    return parsedA.provider === parsedB.provider;
  }
  // Treat unqualified bare model ID as equivalent to hosted `rayu:<id>`
  const singleProvider = parsedA.provider ?? parsedB.provider;
  return singleProvider === null || singleProvider === "rayu";
}

export function matchesSubagentModel(
  target: string | null | undefined,
  model: SubagentModelChoice,
): boolean {
  const normalized = normalizeSubagentValue(target);
  if (!normalized) return false;
  const canonicalSpec = formatSubagentModelSpec(model);
  if (normalized.toLowerCase() === canonicalSpec.toLowerCase()) {
    return true;
  }
  if (
    model.modelSpec &&
    normalized.toLowerCase() === model.modelSpec.trim().toLowerCase()
  ) {
    return true;
  }
  if (normalized.toLowerCase() === model.id.trim().toLowerCase()) {
    return true;
  }

  const parsedTarget = splitQualifiedSpec(normalized);
  const parsedModel = splitQualifiedSpec(canonicalSpec || model.id);
  if (parsedTarget.bare.toLowerCase() !== parsedModel.bare.toLowerCase()) {
    return false;
  }
  if (parsedTarget.provider && parsedModel.provider) {
    return parsedTarget.provider === parsedModel.provider;
  }
  const modelIsHosted = isHostedModelRoute(
    model.provider,
    model.apiMethod,
    canonicalSpec,
  );
  if (!parsedTarget.provider) {
    return modelIsHosted || !parsedModel.provider;
  }
  return parsedTarget.provider === "rayu" && modelIsHosted;
}

export function resolveSubagentSelection(
  rawValue: string | null | undefined,
  models: readonly SubagentModelChoice[],
  profiles: readonly SubagentProfileChoice[] = [],
): ResolvedSubagentSelection {
  const normalized = normalizeSubagentValue(rawValue);
  if (!normalized) {
    return {
      kind: "inherit",
      label: "Inherit main model",
      spec: null,
      isOverride: false,
    };
  }

  const profileName = normalized.replace(/^profile:/, "").trim().toLowerCase();
  const matchedProfile = profiles.find(
    (p) => p.name.trim().toLowerCase() === profileName,
  );
  if (matchedProfile) {
    return {
      kind: "persona",
      label: matchedProfile.name,
      spec: matchedProfile.name,
      isOverride: true,
      matchedProfile,
    };
  }

  const matchedModel = models.find((m) => matchesSubagentModel(normalized, m));
  if (matchedModel) {
    return {
      kind: "model",
      label: matchedModel.label,
      spec: formatSubagentModelSpec(matchedModel),
      isOverride: true,
      matchedModel,
    };
  }

  const { bare } = splitQualifiedSpec(normalized);
  return {
    kind: "custom",
    label: bare || normalized,
    spec: normalized,
    isOverride: true,
  };
}

export function resolveEffectiveSubagentSummary(input: {
  sessionSubagentModel?: string | null;
  globalSubagentModel?: string | null;
  providerDefaultSubagentModel?: string | null;
  subagentSessionOverride?: string | null;
  canUseSessionScope: boolean;
  draft?: boolean;
  models: readonly SubagentModelChoice[];
  profiles?: readonly SubagentProfileChoice[];
}): EffectiveSubagentSummary {
  const {
    models,
    profiles = [],
    globalSubagentModel,
    providerDefaultSubagentModel,
  } = input;
  const globalProfiles = profiles.filter((p) => p.scope !== "session");
  const provider = resolveSubagentSelection(
    providerDefaultSubagentModel,
    models,
  );
  const globalRule = globalSubagentModel?.trim() || "default";
  const globalSelection =
    globalRule === "default"
      ? provider
      : resolveSubagentSelection(globalRule, models, globalProfiles);
  // Older hosts can return the resolved model without telling us whether it is pinned.
  const known = input.draft || input.subagentSessionOverride !== undefined;
  const raw =
    input.draft || !known
      ? input.sessionSubagentModel
      : input.subagentSessionOverride;
  const sessionRule = input.canUseSessionScope
    ? raw?.trim() || "default"
    : "default";
  const ambiguous =
    !known &&
    sessionRule !== "default" &&
    ((areSubagentSpecsEquivalent(sessionRule, globalSelection.spec) &&
      !isExplicitInheritValue(sessionRule)) ||
      (isExplicitInheritValue(sessionRule) &&
        isExplicitInheritValue(globalRule)));
  const sessionExplicitInherit = isExplicitInheritValue(sessionRule);
  const pinned = sessionRule !== "default";
  const sessionSelection = pinned
    ? resolveSubagentSelection(sessionRule, models, profiles)
    : globalSelection;
  const source = ambiguous
    ? null
    : pinned
      ? "This chat"
      : globalRule !== "default"
        ? "Global"
        : provider.isOverride
          ? "Provider default"
          : null;
  return {
    effectiveLabel: sessionSelection.label,
    effectiveRaw: sessionSelection.spec,
    effectiveScopeLabel: source,
    isOverride: sessionSelection.isOverride,
    sessionExplicitInherit,
    sessionSelection,
    globalSelection,
    sessionRule: ambiguous ? null : sessionRule,
    globalRule,
    providerLabel: provider.label,
    providerSelection: provider,
  };
}

export function subagentCatalogRows<
  T extends SubagentModelChoice & {
    subtitle?: string;
    contextWindow?: number;
    available?: boolean;
    unavailableReason?: string;
    accessStatus?: string;
  },
>(
  models: readonly T[],
  isLocked: (model: T) => boolean,
  badge: (status?: string) => string | null,
  spec: (model: T) => string = formatSubagentModelSpec,
  providerName?: (provider: string) => string,
) {
  return models.map((model) => {
    const hosted = isHostedModelRoute(
      model.provider,
      model.apiMethod,
      model.id,
    );
    const split = (text?: string) =>
      hosted
        ? splitModelPickerDiscount(text)
        : { detail: text?.trim() || "", discount: undefined };
    const subtitle = split(model.subtitle);
    const unavailable = split(model.unavailableReason);
    const provider = modelPickerProviderLabel(
      model.provider,
      model.apiMethod,
      providerName?.(model.provider ?? ""),
    );
    return {
      model,
      value: spec(model),
      label: model.label,
      provider,
      context: formatModelPickerContext(model.contextWindow, subtitle.detail),
      detail:
        model.available === false
          ? unavailable.detail || "Unavailable"
          : subtitle.detail,
      discount: subtitle.discount ?? unavailable.discount,
      locked: isLocked(model),
      unavailable: isSubagentRouteUnavailable(model),
      status: badge(model.accessStatus),
    };
  });
}
