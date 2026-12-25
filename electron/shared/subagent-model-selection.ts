import { isHostedModelRoute } from "./model-presentation.js";

export type SubagentScope = "session" | "global";

export interface SubagentModelChoice {
  id: string;
  label: string;
  provider?: string;
  modelSpec?: string;
  apiMethod?: string;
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
  effectiveScopeLabel: "This chat" | "Global" | null;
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

function normalizeProviderKey(provider?: string, apiMethod?: string, id?: string): string | null {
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
  const providerKey = normalizeProviderKey(model.provider, model.apiMethod, preferred);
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
  if (model.modelSpec && normalized.toLowerCase() === model.modelSpec.trim().toLowerCase()) {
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
  const modelIsHosted = isHostedModelRoute(model.provider, model.apiMethod, canonicalSpec);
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

  const matchedProfile = profiles.find(
    (p) => p.name.trim().toLowerCase() === normalized.toLowerCase(),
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
  canUseSessionScope: boolean;
  models: readonly SubagentModelChoice[];
  profiles?: readonly SubagentProfileChoice[];
}): EffectiveSubagentSummary {
  const {
    sessionSubagentModel,
    globalSubagentModel,
    canUseSessionScope,
    models,
    profiles = [],
  } = input;

  const globalSelection = resolveSubagentSelection(
    globalSubagentModel,
    models,
    profiles,
  );
  const sessionExplicitInherit =
    canUseSessionScope && isExplicitInheritValue(sessionSubagentModel);
  const sessionSelection = resolveSubagentSelection(
    sessionSubagentModel,
    models,
    profiles,
  );

  if (!canUseSessionScope) {
    return {
      isOverride: globalSelection.isOverride,
      effectiveLabel: globalSelection.label,
      effectiveScopeLabel: globalSelection.isOverride ? "Global" : null,
      effectiveRaw: globalSelection.spec,
      sessionExplicitInherit: false,
      globalSelection,
      sessionSelection: globalSelection,
    };
  }

  if (sessionExplicitInherit) {
    return {
      isOverride: false,
      effectiveLabel: "Inherit main model",
      effectiveScopeLabel: globalSelection.isOverride ? "This chat" : null,
      effectiveRaw: null,
      sessionExplicitInherit: true,
      globalSelection,
      sessionSelection,
    };
  }

  if (sessionSelection.isOverride) {
    const matchesGlobal =
      globalSelection.isOverride &&
      areSubagentSpecsEquivalent(sessionSubagentModel, globalSubagentModel);
    return {
      isOverride: true,
      effectiveLabel: sessionSelection.label,
      effectiveScopeLabel: matchesGlobal ? "Global" : "This chat",
      effectiveRaw: sessionSelection.spec,
      sessionExplicitInherit: false,
      globalSelection,
      sessionSelection,
    };
  }

  if (globalSelection.isOverride) {
    return {
      isOverride: true,
      effectiveLabel: globalSelection.label,
      effectiveScopeLabel: "Global",
      effectiveRaw: globalSelection.spec,
      sessionExplicitInherit: false,
      globalSelection,
      sessionSelection,
    };
  }

  return {
    isOverride: false,
    effectiveLabel: "Inherit main model",
    effectiveScopeLabel: null,
    effectiveRaw: null,
    sessionExplicitInherit: false,
    globalSelection,
    sessionSelection,
  };
}
