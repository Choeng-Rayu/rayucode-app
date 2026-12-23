import { describe, expect, it } from "vitest";
import {
  formatModelDiscountLabel,
  hasEnginePresentationDetail,
  mergeModelPickerDiscount,
  modelPickerOptionLabel,
  normalizeModelDiscountPercent,
  presentModelRoute,
  splitModelPickerDiscount,
} from "../shared/model-presentation.js";

describe("model picker presentation", () => {
  it("uses the engine label and details without changing route identity", () => {
    const route = {
      model: "minimax-m4",
      provider: "Rayu",
      apiMethod: "rayu",
      detail: "Credits x3 · rayu-hosted · Mini Max M4 · 1M ctx",
      presentation: { label: "Mini Max M4", detail: "Credits x3 · 1M ctx" },
    };
    expect(presentModelRoute(route)).toEqual(route.presentation);
    expect(modelPickerOptionLabel("Mini Max M4", route.provider, route.apiMethod)).toBe("Mini Max M4");
    expect(route.model).toBe("minimax-m4");
  });

  it("reads older hosted catalogs and formats unlabeled IDs", () => {
    expect(presentModelRoute({
      model: "minimax-m4",
      provider: "Rayu",
      detail: "Credits x3 · rayu-hosted · Mini Max M4 (Preview) · 1M ctx",
    })).toEqual({ label: "Mini Max M4 (Preview)", detail: "Credits x3 · 1M ctx" });
    expect(presentModelRoute({
      model: "rayu:qwen4-max",
      detail: "Credits x6 · rayu-hosted · 1M ctx",
    })).toEqual({ label: "Qwen4 Max", detail: "Credits x6 · 1M ctx" });
  });

  it("retains access warnings and other provider labels", () => {
    expect(presentModelRoute({
      model: "rayu-code-one",
      provider: "Rayu",
      detail: "rayu-hosted · Rayu Code One (no permission — contact RayuCode team)",
    })).toEqual({
      label: "Rayu Code One",
      detail: "(no permission — contact RayuCode team)",
    });
    expect(modelPickerOptionLabel("Model", "Anthropic", "claude-oauth")).toBe("Model (Anthropic)");
  });

  it("formats and merges discountPercent once without hiding 100% free models or showing 0%", () => {
    expect(normalizeModelDiscountPercent(20)).toBe(20);
    expect(normalizeModelDiscountPercent(100)).toBe(100);
    expect(normalizeModelDiscountPercent(0)).toBeUndefined();
    expect(normalizeModelDiscountPercent(-5)).toBeUndefined();
    expect(normalizeModelDiscountPercent(101)).toBeUndefined();
    expect(normalizeModelDiscountPercent(12.5)).toBeUndefined();
    expect(normalizeModelDiscountPercent("20")).toBeUndefined();
    expect(formatModelDiscountLabel(20)).toBe("20% off");
    expect(formatModelDiscountLabel(0)).toBeUndefined();
    expect(formatModelDiscountLabel(100)).toBe("100% off");

    // Engine-provided presentation.detail is kept intact without duplication.
    expect(presentModelRoute({
      model: "minimax-m4",
      provider: "Rayu",
      apiMethod: "rayu",
      detail: "Credits x2.4 · rayu-hosted · Mini Max M4 · 20% off · 1M ctx",
      presentation: { label: "Mini Max M4", detail: "Credits x2.4 · 20% off · 1M ctx" },
      discountPercent: 20,
    })).toEqual({
      label: "Mini Max M4",
      detail: "Credits x2.4 · 20% off · 1M ctx",
    });

    // Direct catalog fallback appends discountPercent when detail lacks one.
    expect(presentModelRoute({
      model: "minimax-m4",
      provider: "rayu",
      label: "Mini Max M4",
      detail: "Credits x2.4 · 1M ctx",
      discountPercent: 20,
    })).toEqual({
      label: "Mini Max M4",
      detail: "Credits x2.4 · 1M ctx · 20% off",
    });

    // 100% discounted models keep Credits x0 and surface 100% off.
    expect(presentModelRoute({
      model: "promo-free",
      provider: "rayu",
      label: "Promo Free",
      detail: "Credits x0 · 1M ctx",
      discountPercent: 100,
    })).toEqual({
      label: "Promo Free",
      detail: "Credits x0 · 1M ctx · 100% off",
    });

    // Zero discount stays hidden and never duplicates.
    expect(mergeModelPickerDiscount("Credits x3 · 1M ctx", 0)).toBe("Credits x3 · 1M ctx");
    expect(mergeModelPickerDiscount("Credits x3 · 1M ctx", undefined)).toBe("Credits x3 · 1M ctx");
    expect(mergeModelPickerDiscount("(no permission — contact RayuCode team)", 20)).toBe(
      "20% off · (no permission — contact RayuCode team)",
    );
    expect(mergeModelPickerDiscount("Credits x2.4 · 20% off · 1M ctx", 20)).toBe(
      "Credits x2.4 · 20% off · 1M ctx",
    );
    expect(hasEnginePresentationDetail({ label: "M", detail: "Credits x3" })).toBe(true);
    expect(hasEnginePresentationDetail({ label: "M" })).toBe(false);
    expect(hasEnginePresentationDetail(undefined)).toBe(false);
  });

  it("splits discount badges cleanly and deduplicates repeated or zero segments", () => {
    expect(splitModelPickerDiscount("Credits x2.4 · 20% off · 1M ctx")).toEqual({
      discount: "20% off",
      detail: "Credits x2.4 · 1M ctx",
    });
    expect(splitModelPickerDiscount("Credits x2.4 · 20% off · 20% off · 1M ctx")).toEqual({
      discount: "20% off",
      detail: "Credits x2.4 · 1M ctx",
    });
    expect(splitModelPickerDiscount("Credits x3 · 0% off · 1M ctx")).toEqual({
      detail: "Credits x3 · 1M ctx",
    });
    expect(splitModelPickerDiscount("Credits x0 · 100% off · 1M ctx")).toEqual({
      discount: "100% off",
      detail: "Credits x0 · 1M ctx",
    });
    expect(splitModelPickerDiscount("20% off (no permission — contact RayuCode team)")).toEqual({
      discount: "20% off",
      detail: "(no permission — contact RayuCode team)",
    });
    expect(splitModelPickerDiscount("Save 50% off-peak")).toEqual({
      detail: "Save 50% off-peak",
    });
  });
});
