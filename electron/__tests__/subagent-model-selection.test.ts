import { describe, expect, it } from "vitest";
import {
  areSubagentSpecsEquivalent,
  formatSubagentModelSpec,
  matchesSubagentModel,
  matchesSavedSubagentEffort,
  readSubagentEffort,
  normalizeSubagentValue,
  resolveEffectiveSubagentSummary,
  resolveSubagentSelection,
  type SubagentModelChoice,
  type SubagentProfileChoice,
} from "../shared/subagent-model-selection.js";

const SAMPLE_MODELS: readonly SubagentModelChoice[] = [
  {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    provider: "rayu",
    modelSpec: "rayu:claude-haiku-4-5",
  },
  {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "anthropic",
  },
  {
    id: "gpt-5.4-mini",
    label: "GPT-5.4 Mini",
    provider: "openai",
  },
];

const SAMPLE_PROFILES: readonly SubagentProfileChoice[] = [
  {
    name: "coder",
    model: "rayu:claude-haiku-4-5",
    effort: "medium",
    description: "Fast implementation worker",
    scope: "global",
  },
];

describe("subagent-model-selection", () => {
  it("requires an explicit null for an effort reset and keeps Off distinct", () => {
    for (const raw of [undefined, " ", {}, 0, "none"]) {
      expect(matchesSavedSubagentEffort(readSubagentEffort(raw), "default")).toBe(false);
    }
    expect(matchesSavedSubagentEffort(readSubagentEffort(null), "default")).toBe(true);
    expect(matchesSavedSubagentEffort(readSubagentEffort(" none "), "none")).toBe(true);
  });

  it("formats canonical subagent model specs for hosted and direct providers", () => {
    expect(
      formatSubagentModelSpec({
        id: "claude-haiku-4-5",
        provider: "rayu",
      }),
    ).toBe("rayu:claude-haiku-4-5");
    expect(
      formatSubagentModelSpec({
        id: "claude-haiku-4-5",
        provider: "rayu-cloud",
      }),
    ).toBe("rayu:claude-haiku-4-5");
    expect(
      formatSubagentModelSpec({
        id: "claude-sonnet-4-6",
        provider: "anthropic",
      }),
    ).toBe("anthropic:claude-sonnet-4-6");
    expect(
      formatSubagentModelSpec({
        id: "gpt-5.4-mini",
        provider: "openai",
        modelSpec: "openai:gpt-5.4-mini",
      }),
    ).toBe("openai:gpt-5.4-mini");
  });

  it("normalizes empty, default, and inherit values to null", () => {
    expect(normalizeSubagentValue(null)).toBeNull();
    expect(normalizeSubagentValue(undefined)).toBeNull();
    expect(normalizeSubagentValue("   ")).toBeNull();
    expect(normalizeSubagentValue("default")).toBeNull();
    expect(normalizeSubagentValue("INHERIT")).toBeNull();
    expect(normalizeSubagentValue("rayu:claude-haiku-4-5")).toBe(
      "rayu:claude-haiku-4-5",
    );
  });

  it("matches qualified and bare hosted model specs without cross-provider collisions", () => {
    const hostedHaiku = SAMPLE_MODELS[0]!;
    const directSonnet = SAMPLE_MODELS[1]!;

    expect(matchesSubagentModel("rayu:claude-haiku-4-5", hostedHaiku)).toBe(
      true,
    );
    expect(matchesSubagentModel("claude-haiku-4-5", hostedHaiku)).toBe(true);
    expect(
      matchesSubagentModel("anthropic:claude-haiku-4-5", hostedHaiku),
    ).toBe(false);
    expect(
      matchesSubagentModel("anthropic:claude-sonnet-4-6", directSonnet),
    ).toBe(true);
    expect(matchesSubagentModel("openai:claude-sonnet-4-6", directSonnet)).toBe(
      false,
    );
    expect(
      areSubagentSpecsEquivalent("claude-haiku-4-5", "rayu:claude-haiku-4-5"),
    ).toBe(true);
    expect(
      areSubagentSpecsEquivalent(
        "anthropic:claude-haiku-4-5",
        "rayu:claude-haiku-4-5",
      ),
    ).toBe(false);
  });

  it("resolves personas before catalog models and falls back gracefully for custom specs", () => {
    const persona = resolveSubagentSelection(
      "coder",
      SAMPLE_MODELS,
      SAMPLE_PROFILES,
    );
    expect(persona.kind).toBe("persona");
    expect(persona.label).toBe("coder");
    expect(persona.isOverride).toBe(true);
    expect(resolveSubagentSelection("profile:coder", SAMPLE_MODELS, SAMPLE_PROFILES)).toEqual(persona);

    const model = resolveSubagentSelection(
      "rayu:claude-haiku-4-5",
      SAMPLE_MODELS,
      SAMPLE_PROFILES,
    );
    expect(model.kind).toBe("model");
    expect(model.label).toBe("Claude Haiku 4.5");
    expect(model.isOverride).toBe(true);

    const custom = resolveSubagentSelection(
      "openrouter:deepseek-r1",
      SAMPLE_MODELS,
      SAMPLE_PROFILES,
    );
    expect(custom.kind).toBe("custom");
    expect(custom.label).toBe("deepseek-r1");
    expect(custom.isOverride).toBe(true);
  });

  it("computes effective summary across session, global, and explicit inherit states", () => {
    // Inherit everywhere
    const none = resolveEffectiveSubagentSummary({
      sessionSubagentModel: null,
      globalSubagentModel: null,
      canUseSessionScope: true,
      models: SAMPLE_MODELS,
      profiles: SAMPLE_PROFILES,
    });
    expect(none.isOverride).toBe(false);
    expect(none.effectiveScopeLabel).toBeNull();

    // Effective from global default in active session
    const fromGlobal = resolveEffectiveSubagentSummary({
      sessionSubagentModel: "rayu:claude-haiku-4-5",
      globalSubagentModel: "rayu:claude-haiku-4-5",
      canUseSessionScope: true,
      models: SAMPLE_MODELS,
      profiles: SAMPLE_PROFILES,
    });
    expect(fromGlobal.isOverride).toBe(true);
    expect(fromGlobal.effectiveLabel).toBe("Claude Haiku 4.5");
    expect(fromGlobal.effectiveScopeLabel).toBeNull();
    expect(fromGlobal.sessionRule).toBeNull();
    const same = {
      sessionSubagentModel: "rayu:claude-haiku-4-5",
      globalSubagentModel: "rayu:claude-haiku-4-5",
      canUseSessionScope: true,
      models: SAMPLE_MODELS,
    };
    expect(
      resolveEffectiveSubagentSummary({
        ...same,
        subagentSessionOverride: null,
      }).effectiveScopeLabel,
    ).toBe("Global");
    expect(
      resolveEffectiveSubagentSummary({
        ...same,
        subagentSessionOverride: same.globalSubagentModel,
      }).effectiveScopeLabel,
    ).toBe("This chat");
    const hosted = {
      ...same,
      providerDefaultSubagentModel: same.globalSubagentModel,
      globalSubagentModel: null,
      subagentSessionOverride: null,
    };
    expect(resolveEffectiveSubagentSummary(hosted).effectiveScopeLabel).toBe(
      "Provider default",
    );
    expect(
      resolveEffectiveSubagentSummary({
        ...hosted,
        globalSubagentModel: "inherit",
      }).effectiveRaw,
    ).toBeNull();
    expect(
      resolveEffectiveSubagentSummary({
        ...hosted,
        subagentSessionOverride: "inherit",
      }).sessionExplicitInherit,
    ).toBe(true);

    // Session override differs from global
    const sessionOverride = resolveEffectiveSubagentSummary({
      sessionSubagentModel: "openai:gpt-5.4-mini",
      globalSubagentModel: "rayu:claude-haiku-4-5",
      canUseSessionScope: true,
      models: SAMPLE_MODELS,
      profiles: SAMPLE_PROFILES,
    });
    expect(sessionOverride.isOverride).toBe(true);
    expect(sessionOverride.effectiveLabel).toBe("GPT-5.4 Mini");
    expect(sessionOverride.effectiveScopeLabel).toBe("This chat");

    // Session explicitly inherits main model despite global default
    const explicitInherit = resolveEffectiveSubagentSummary({
      sessionSubagentModel: "inherit",
      globalSubagentModel: "rayu:claude-haiku-4-5",
      canUseSessionScope: true,
      models: SAMPLE_MODELS,
      profiles: SAMPLE_PROFILES,
    });
    expect(explicitInherit.isOverride).toBe(false);
    expect(explicitInherit.sessionExplicitInherit).toBe(true);
    expect(explicitInherit.effectiveLabel).toBe("Inherit main model");

    // Home / no session uses global scope
    const homeGlobal = resolveEffectiveSubagentSummary({
      sessionSubagentModel: "openai:gpt-5.4-mini",
      globalSubagentModel: "rayu:claude-haiku-4-5",
      canUseSessionScope: false,
      models: SAMPLE_MODELS,
      profiles: SAMPLE_PROFILES,
    });
    expect(homeGlobal.isOverride).toBe(true);
    expect(homeGlobal.effectiveLabel).toBe("Claude Haiku 4.5");
    expect(homeGlobal.effectiveScopeLabel).toBe("Global");
  });
});
