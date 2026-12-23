// Picker copy is shared by both apps and can be read from any engine version.
interface ModelRoutePresentation {
  label: string;
  detail: string;
}

interface PickerRoute {
  model: string;
  provider?: string;
  apiMethod?: string;
  label?: string;
  detail?: string;
  // Older bridges and direct auth catalogs do not send this field.
  presentation?: unknown;
  // Direct /me/entitlements and /v1/models fallback catalogs send discountPercent.
  discountPercent?: number;
}

const RAYU_ROUTE_LABELS = new Set(["rayu", "rayu-hosted", "rayu-cloud", "rayu cloud", "rayu cloud gateway"]);
const CONTEXT_FIELD = /^\d+(?:\.\d+)?[KM]? ctx(?:\s|$)/i;
const ACCESS_SUFFIX = / (\((?:no permission|access request pending|accept Terms|visible,).*)$/;
const DISCOUNT_SEGMENT = /^(\d{1,3})%\s+off(?:\s+(\(.+))?$/i;

export function hasEnginePresentationDetail(presentation: unknown): boolean {
  return Boolean(
    presentation &&
      typeof presentation === "object" &&
      typeof (presentation as { detail?: unknown }).detail === "string",
  );
}

export function normalizeModelDiscountPercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return undefined;
  }
  return value >= 1 && value <= 100 ? value : undefined;
}

export function formatModelDiscountLabel(discountPercent?: number): string | undefined {
  const normalized = normalizeModelDiscountPercent(discountPercent);
  return normalized !== undefined ? `${normalized}% off` : undefined;
}

export function splitModelPickerDiscount(detail?: string): {
  discount?: string;
  detail: string;
} {
  const trimmed = detail?.trim() ?? "";
  if (!trimmed) return { detail: "" };
  const fields = trimmed.split(" · ");
  let discount: string | undefined;
  const kept: string[] = [];
  for (const rawField of fields) {
    const field = rawField.trim();
    if (!field) continue;
    const match = field.match(DISCOUNT_SEGMENT);
    if (match) {
      const rawPercent = Number(match[1]);
      const normalized = normalizeModelDiscountPercent(rawPercent);
      if (rawPercent === 0 || normalized !== undefined) {
        if (normalized !== undefined && discount === undefined) {
          discount = formatModelDiscountLabel(normalized);
        }
        if (match[2]) {
          kept.push(match[2].trim());
        }
        continue;
      }
    }
    kept.push(field);
  }
  return {
    ...(discount ? { discount } : {}),
    detail: kept.join(" · "),
  };
}

export function mergeModelPickerDiscount(detail?: string, discountPercent?: number): string {
  const trimmed = detail?.trim() ?? "";
  const parsed = splitModelPickerDiscount(trimmed);
  if (parsed.discount) return trimmed;
  const discount = formatModelDiscountLabel(discountPercent);
  if (!discount) return trimmed;
  if (!parsed.detail) return discount;
  return parsed.detail.startsWith("(") ? `${discount} · ${parsed.detail}` : `${parsed.detail} · ${discount}`;
}

export function isHostedModelRoute(provider?: string, apiMethod?: string, model?: string): boolean {
  return apiMethod?.trim().toLowerCase() === "rayu" ||
    RAYU_ROUTE_LABELS.has(provider?.trim().toLowerCase() ?? "") ||
    /^rayu:/i.test(model ?? "");
}

export function modelPickerProviderLabel(
  provider?: string,
  apiMethod?: string,
  displayProvider = provider,
): string | undefined {
  return isHostedModelRoute(provider, apiMethod) ? undefined : displayProvider;
}

export function modelPickerOptionLabel(
  label: string,
  provider?: string,
  apiMethod?: string,
  displayProvider = provider,
): string {
  const badge = modelPickerProviderLabel(provider, apiMethod, displayProvider);
  return badge ? `${label} (${badge})` : label;
}

export function formatModelPickerContext(tokens?: number, detail?: string): string | undefined {
  if (!tokens || !Number.isFinite(tokens) || tokens < 0 || detail?.split(" · ").some((field) => CONTEXT_FIELD.test(field))) {
    return undefined;
  }
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M ctx`;
  }
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k ctx` : `${tokens} ctx`;
}

function legacyHostedPresentation(detail: string): { label?: string; detail: string } {
  if (RAYU_ROUTE_LABELS.has(detail.toLowerCase())) return { detail: "" };
  const fields = detail.split(" · ");
  const marker = fields.findIndex((field) => field === "rayu-hosted" || field.startsWith("rayu-hosted ("));
  if (marker === -1) return { detail };
  let status = fields.splice(marker, 1)[0]!.slice("rayu-hosted".length);
  const field = fields[marker];
  let label: string | undefined;
  if (!status && field) {
    const suffix = field.match(ACCESS_SUFFIX);
    const name = suffix ? field.slice(0, suffix.index) : field;
    if (!CONTEXT_FIELD.test(name) && name !== "no tools") {
      label = name;
      status = suffix?.[0] ?? "";
      fields.splice(marker, 1);
    }
  }
  return { label, detail: (fields.join(" · ") + status).trim() };
}

function cleanLine(value: string): string {
  return value.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

export function presentModelRoute(route: PickerRoute): ModelRoutePresentation {
  const detail = route.detail?.trim() ?? "";
  if (!isHostedModelRoute(route.provider, route.apiMethod, route.model)) {
    return { label: route.label?.trim() || route.model, detail };
  }
  const id = route.model.replace(/^rayu:/i, "");
  const display = route.presentation as Partial<ModelRoutePresentation> | null | undefined;
  const legacy = legacyHostedPresentation(detail);
  const label = [display?.label, route.label, legacy.label]
    .filter((value): value is string => typeof value === "string")
    .map(cleanLine)
    .find((value) => value && value.toLowerCase() !== id.toLowerCase());
  const baseDetail = cleanLine(typeof display?.detail === "string" ? display.detail : legacy.detail);
  return {
    label: label ?? id.split(/[-_]+/).filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" "),
    detail: mergeModelPickerDiscount(baseDetail, route.discountPercent),
  };
}
