import { useState, type KeyboardEvent } from "react";
import { ChevronRight, RotateCcw } from "lucide-react";
import {
  type EffortRouteLike,
  formatEffortLabel,
  resolveEffortLadder,
} from "@rayu-dev/rayucode-session-core/client";

export interface SubagentThinkingProps {
  supportsSubagentEffort?: boolean;
  subagentEffort?: string | null;
  globalSubagentEffort?: string | null;
  onSelectSubagentEffort?: (input: {
    effort: string;
    scope: "session" | "global";
  }) => void | Promise<void | {
    ok?: boolean;
    error?: string;
    message?: string;
  }>;
}

export type Route = EffortRouteLike & {
  label: string;
  available?: boolean;
};
type Profile = { name: string; model: string; effort?: string | null };
export type ThinkingSelection = {
  kind: "model" | "inherit" | "persona" | "custom";
  label: string;
  matchedModel?: Route;
  matchedProfile?: Profile;
};

function pin(raw?: string | null) {
  const value = raw?.trim().toLowerCase();
  return value && value !== "default" ? value : undefined;
}

export function resolveSubagentThinking<T extends Route>(
  selection: ThinkingSelection,
  main: Route | undefined,
  catalog: readonly T[],
  matches: (value: string, model: T) => boolean,
  sessionEffort?: string | null,
  globalEffort?: string | null,
) {
  const profile = selection.matchedProfile;
  const route =
    selection.kind === "inherit" ||
    (profile && /^(inherit|coordinator)$/i.test(profile.model.trim()))
      ? main
      : profile
        ? catalog.find((model) => matches(profile.model, model))
        : selection.matchedModel;
  const ladder = resolveEffortLadder(route);
  const local = pin(sessionEffort);
  const role = pin(profile?.effort);
  const global = pin(globalEffort);
  const requested = local ?? role ?? global;
  const match = ladder.stops.find((stop) => stop.toLowerCase() === requested);
  const value = match ?? ladder.defaultStop;
  return {
    ...ladder,
    value,
    modelLabel: profile
      ? profile.name + " · " + (route?.label ?? profile.model)
      : (route?.label ?? selection.label),
    route,
    source: !match
      ? "Model default"
      : local
        ? "This chat"
        : role
          ? "Role"
          : "Global",
    ignored: requested && !match ? formatEffortLabel(requested) : null,
    label: value ? formatEffortLabel(value) : null,
  };
}

type Thinking = ReturnType<typeof resolveSubagentThinking>;

export function subagentTrigger<T extends Route>(
  summary: {
    sessionSelection: ThinkingSelection;
    sessionRule: string | null;
    effectiveScopeLabel: string | null;
  },
  main: T | undefined,
  catalog: readonly T[],
  matches: (value: string, model: T) => boolean,
  enabled: boolean,
  draft: boolean,
  supported: boolean,
  session?: string | null,
  global?: string | null,
) {
  const hasSubagentIndicator =
    enabled &&
    Boolean(
      (summary.sessionRule && summary.sessionRule !== "default") ||
      (supported && pin(session)),
    );
  if (!enabled || !(supported || hasSubagentIndicator))
    return { hasSubagentIndicator, subagentDescription: undefined };
  const thinking = resolveSubagentThinking(
    summary.sessionSelection,
    main,
    catalog,
    matches,
    session,
    global,
  );
  const subagentDescription = [
    "Subagent: " + thinking.modelLabel,
    summary.effectiveScopeLabel,
    supported && thinking.label && "Thinking: " + thinking.label,
    supported &&
      thinking.label &&
      thinking.source !== summary.effectiveScopeLabel &&
      thinking.source,
    draft && hasSubagentIndicator && "Pending",
  ]
    .filter(Boolean)
    .join(" · ");
  return { hasSubagentIndicator, subagentDescription };
}

export function SubagentThinking({
  thinking,
  disabled,
  unavailable,
  canReset,
  onChooseModel,
  onChange,
  describe,
}: {
  thinking: Thinking;
  disabled: boolean;
  unavailable: boolean;
  canReset: boolean;
  onChooseModel: () => void;
  onChange: (value: string) => void;
  describe: (stop: string) => string;
}) {
  const { stops, value, source, ignored, modelLabel } = thinking;
  const fixed = stops.length === 1;
  const [drag, setDrag] = useState<number | null>(null);
  const index = drag ?? stops.indexOf(value ?? "");
  const level = stops[index] ?? value;
  const label = level ? formatEffortLabel(level) : null;
  function keyboard(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && drag !== null) {
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
    }
  }
  return (
    <div className="mb-2 rounded-xl border border-hairline-soft bg-raised px-3 py-2">
      <button
        type="button"
        data-testid="subagent-choose-model"
        aria-label={"Choose subagent model: " + modelLabel}
        disabled={disabled}
        onClick={onChooseModel}
        className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg text-left text-xs text-muted-ink hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>Model</span>
        <span
          className="ml-auto truncate font-medium text-ink"
          title={modelLabel}
        >
          {modelLabel}
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      </button>
      {(label || canReset) && (
        <div
          className="mt-1 border-t border-hairline-soft pt-2"
          data-testid="subagent-thinking"
        >
          <div className="flex min-h-7 items-center gap-2 text-xs">
            <span className="font-medium text-ink">Thinking</span>
            <span
              className="ml-auto font-semibold text-brand-text"
              aria-live="polite"
            >
              {label ?? "Unavailable"}
            </span>
            {canReset && (
              <button
                type="button"
                title="Reset thinking only"
                aria-label="Reset subagent thinking"
                disabled={disabled}
                onClick={() => onChange("default")}
                className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
              >
                <RotateCcw aria-hidden className="size-3.5" />
              </button>
            )}
          </div>
          {level && !fixed && (
            <>
              <div className="relative mt-1 h-8 rounded-lg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                <div
                  aria-hidden
                  className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-hover"
                >
                  <div
                    className="rayu-effort-bar h-full rounded-full"
                    style={{ width: (100 * index) / (stops.length - 1) + "%" }}
                  />
                </div>
                <div
                  className="pointer-events-none absolute inset-x-2 top-1/2"
                  aria-hidden
                >
                  {stops.map((s, i) => (
                    <span
                      key={s}
                      style={{ left: (100 * i) / (stops.length - 1) + "%" }}
                      className={
                        "absolute -translate-x-1/2 -translate-y-1/2 rounded-full " +
                        (i === index
                          ? "size-4 border-2 border-brand bg-raised shadow-bevel-surface"
                          : i < index
                            ? "size-1.5 bg-brand"
                            : "size-1.5 bg-muted-ink")
                      }
                    />
                  ))}
                </div>
                <input
                  type="range"
                  min={0}
                  max={stops.length - 1}
                  step={1}
                  value={index}
                  disabled={disabled || unavailable}
                  aria-label="Subagent thinking"
                  aria-valuetext={label ?? undefined}
                  data-testid="subagent-thinking-slider"
                  className="absolute inset-0 h-full w-full cursor-pointer rounded-full opacity-0 disabled:cursor-not-allowed"
                  onKeyDown={keyboard}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDrag(index);
                  }}
                  onPointerCancel={() => setDrag(null)}
                  onPointerUp={(e) => {
                    setDrag(null);
                    onChange(stops[e.currentTarget.valueAsNumber]);
                  }}
                  onChange={(e) => {
                    const next = e.currentTarget.valueAsNumber;
                    if (drag !== null) setDrag(next);
                    else onChange(stops[next]);
                  }}
                />
              </div>
              <div className="flex flex-wrap justify-between gap-x-1">
                {stops.map((s, i) => (
                  <button
                    type="button"
                    key={s}
                    aria-pressed={i === index}
                    disabled={disabled || unavailable}
                    onClick={() => onChange(s)}
                    className="min-h-6 min-w-6 cursor-pointer rounded-md text-[11px] text-muted-ink hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-pressed:font-semibold aria-pressed:text-brand-text"
                  >
                    {formatEffortLabel(s, "tick")}
                  </button>
                ))}
              </div>
            </>
          )}
          <p className="mt-1 text-[11px] leading-relaxed text-muted-ink">
            {!level
              ? "No adjustable thinking for this model."
              : fixed
                ? "Fixed by this model."
                : describe(level)}
          </p>
          {ignored ? (
            <p role="status" className="mt-1 text-[11px] text-warn">
              {ignored} isn’t supported.{" "}
              {label
                ? "Using " + label + " instead."
                : "No effort will be sent."}
            </p>
          ) : (
            level &&
            !fixed && (
              <p className="mt-1 text-[11px] text-muted-ink">{source}</p>
            )
          )}
        </div>
      )}
    </div>
  );
}
