import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  Lock,
  RefreshCw,
  Search,
} from "lucide-react";
import { formatEffortLabel } from "@rayu-dev/rayucode-session-core/client";
import {
  resolveSubagentThinking,
  SubagentThinking,
  type SubagentThinkingProps,
  type ThinkingSelection,
  type Route,
} from "./SubagentThinking";

type Scope = "session" | "global";
type Rule = { value: string; label: string };
type Choice<T> = Rule & {
  model?: T;
  detail?: string;
  provider?: string;
  context?: string;
  discount?: string;
  status?: string | null;
  unavailable?: boolean;
  locked?: boolean;
  testId?: string;
};
interface Props<T> extends SubagentThinkingProps {
  mainModel?: T;
  stale?: boolean;
  describeEffort: (value: string) => string;
  rows: readonly Choice<T>[];
  profiles: readonly {
    name: string;
    model: string;
    description?: string | null;
    scope?: Scope;
    effort?: string | null;
  }[];
  summary: {
    sessionRule: string | null;
    globalRule: string;
    providerLabel: string;
    globalSelection: ThinkingSelection;
    providerSelection: ThinkingSelection;
    sessionSelection: ThinkingSelection;
    effectiveLabel: string;
    effectiveScopeLabel: string | null;
  };
  mainLabel: string;
  draft: boolean;
  loading: boolean;
  disabled: boolean;
  pending: boolean;
  refreshing: boolean;
  search: string;
  onSearch: (value: string) => void;
  onRefresh?: () => void;
  onManage?: () => void;
  onAccess: (model: T) => void;
  onSelect: (input: { model: string; scope: Scope }) => void | Promise<{
    ok?: boolean;
    message?: string;
    error?: string;
  } | void>;
  onSaved: (message: string) => void;
  matches: (value: string, model: T) => boolean;
}

export function navigatePickerGroup(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll("button:not(:disabled)"),
  ) as HTMLButtonElement[];
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) %
          buttons.length;
  buttons[next].focus();
  buttons[next].click();
}

export function SubagentPicker<
  T extends Route & { id: string; provider?: string; accessStatus?: string },
>(props: Props<T>) {
  const { summary, profiles, rows, loading, draft, disabled, search } = props;
  const [scope, setScope] = useState<Scope>("session");
  const [preview, setPreview] = useState<Rule | null>(null);
  const [effortPreview, setEffortPreview] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const busy = saving || props.pending;
  const global = scope === "global";
  const blocked = busy || disabled || (loading && !global);
  const active = global
    ? (preview?.value ?? summary.globalRule)
    : summary.sessionRule;
  const thinkingEnabled =
    props.supportsSubagentEffort === true &&
    Boolean(props.onSelectSubagentEffort);
  const showList = choosing || !thinkingEnabled;
  const chatOverride = summary.sessionRule && summary.sessionRule !== "default";
  const query = search.trim().toLowerCase();
  const matchesQuery = (...values: (string | null | undefined)[]) =>
    !query || values.some((value) => value?.toLowerCase().includes(query));
  const fallback = global
    ? summary.providerLabel
    : summary.globalSelection.label;
  const reset: Choice<T> = {
    value: "default",
    label: global ? "Use provider default" : "Use global default",
    detail: fallback === "Inherit main model" ? props.mainLabel : fallback,
    testId: "subagent-option-default",
  };
  const inherit: Choice<T> = {
    value: "inherit",
    label: "Follow main model",
    detail: global ? "Use each chat’s main model" : props.mainLabel,
    testId: "subagent-option-inherit",
  };
  const rules = [reset, inherit].filter((row) =>
    matchesQuery(row.label, row.detail, row.value),
  );
  const roles: Choice<T>[] = profiles
    .filter((p) => !global || p.scope !== "session")
    .map((p) => ({
      value: p.name,
      label: p.name,
      detail: [p.model, p.effort, p.description].filter(Boolean).join(" · "),
      testId: "subagent-persona-" + p.name,
    }));
  const visibleRoles = roles.filter((p) => matchesQuery(p.label, p.detail));
  const visibleModels = rows.filter((r) =>
    matchesQuery(
      r.label,
      r.value,
      r.provider,
      r.detail,
      r.model?.id,
      r.model?.provider,
    ),
  );
  const activeRow =
    [reset, inherit, ...roles].find((r) => r.value === active) ??
    rows.find((r) => r.value === active) ??
    rows.find((r) => active && r.model && props.matches(active, r.model));
  const validPreview =
    preview &&
    activeRow &&
    !activeRow.locked &&
    !activeRow.unavailable &&
    activeRow.value === preview.value;
  const previewProfile =
    preview && roles.find((role) => role.value === preview.value);
  const profile = previewProfile
    ? profiles.find(
        (p) => p.name === previewProfile.value && p.scope !== "session",
      )
    : undefined;
  const models = rows.flatMap((row) => (row.model ? [row.model] : []));
  const selection: ThinkingSelection = !global
    ? summary.sessionSelection
    : !preview
      ? summary.globalSelection
      : preview.value === "default"
        ? summary.providerSelection
        : preview.value === "inherit"
          ? { kind: "inherit", label: props.mainLabel }
          : profile
            ? { kind: "persona", label: profile.name, matchedProfile: profile }
            : {
                kind: "model",
                label: preview.label,
                matchedModel: activeRow?.model,
              };
  const globalEffort = effortPreview ?? props.globalSubagentEffort;
  const thinking = resolveSubagentThinking(
    selection,
    props.mainModel,
    models,
    props.matches,
    global ? null : props.subagentEffort,
    globalEffort,
  );
  const routeRow = rows.find(
    (row) => row.model && row.model === thinking.route,
  );
  const unavailable = Boolean(
    props.stale ||
    routeRow?.locked ||
    routeRow?.unavailable ||
    thinking.route?.available === false,
  );
  const effortPin = global ? globalEffort : props.subagentEffort;
  const canReset = Boolean(effortPin && effortPin !== "default");
  const effective =
    summary.effectiveLabel === "Inherit main model"
      ? props.mainLabel
      : summary.effectiveLabel;
  const effortChanged =
    effortPreview !== null &&
    (effortPreview === "default" ||
      (!unavailable && thinking.stops.includes(effortPreview)));
  const validChanges =
    (!preview || validPreview) &&
    (effortPreview === null || (thinkingEnabled && effortChanged));
  const source =
    draft && (chatOverride || props.subagentEffort)
      ? "Pending"
      : summary.effectiveScopeLabel;
  const status =
    loading && !global
      ? "Connecting to this chat…"
      : global
        ? "Global default: " +
          (summary.globalSelection.kind === "inherit"
            ? props.mainLabel
            : summary.globalSelection.label)
        : "Using " + effective + (source ? " · " + source : "");
  const feedback = global
    ? "Used by chats without their own choice."
    : draft
      ? "Applies when you send your first message."
      : "Only new subagents in this chat change.";

  function clearPreview() {
    setPreview(null);
    setEffortPreview(null);
    setError("");
  }

  async function save(choice?: Rule, effort?: string) {
    if (blocked || (!choice && !effort)) return;
    setSaving(true);
    setError("");
    let savedModel = false;
    try {
      if (choice) {
        const result = await props.onSelect({ model: choice.value, scope });
        if (result && result.ok === false)
          throw new Error(
            result.error ||
              result.message ||
              "Could not update subagent model.",
          );
        savedModel = true;
        if (mounted.current) {
          setPreview(null);
          setChoosing(false);
          props.onSearch("");
        }
      }
      if (effort) {
        if (!thinkingEnabled || !props.onSelectSubagentEffort)
          throw new Error("Update the engine to change thinking.");
        const result = await props.onSelectSubagentEffort({ effort, scope });
        if (result && result.ok === false)
          throw new Error(
            result.error || result.message || "Could not update thinking.",
          );
        if (mounted.current) setEffortPreview(null);
      }
      if (!mounted.current) return;
      if (global)
        props.onSaved(
          "Global default saved." +
            (chatOverride ? " This chat still uses " + effective + "." : ""),
        );
      else if (!thinkingEnabled && choice)
        props.onSaved(
          choice.label +
            (draft ? " · Pending until first send" : " · This chat"),
        );
    } catch (err) {
      if (mounted.current)
        setError(
          (savedModel ? "Model saved. " : "") +
            (err instanceof Error
              ? err.message
              : "Could not update the selection. Try again."),
        );
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  function option(row: Choice<T>) {
    const selected = activeRow === row;
    return (
      <button
        key={row.testId ?? row.value}
        type="button"
        role="option"
        aria-selected={selected}
        data-testid={row.testId}
        data-subagent-model-id={row.model?.id}
        data-subagent-model-spec={row.model ? row.value : undefined}
        data-access-status={row.model?.accessStatus}
        disabled={blocked || (row.unavailable && !row.locked)}
        onClick={() => {
          if (row.locked && row.model) {
            props.onAccess(row.model);
            return;
          }
          if (global) {
            setPreview(row);
            setChoosing(false);
            props.onSearch("");
            setError("");
          } else void save(row);
        }}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-transparent px-2.5 py-2 text-left text-ink transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-selected:border-hairline aria-selected:bg-active"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span
              className="min-w-0 truncate text-sm font-medium"
              title={row.label}
            >
              {row.label}
            </span>
            {row.provider && (
              <span className="truncate text-[11px] text-muted-ink">
                {row.provider}
              </span>
            )}
            {row.context && (
              <span className="font-mono text-[10.5px] text-muted-ink">
                {row.context}
              </span>
            )}
            {row.discount && (
              <span
                data-testid="model-discount-badge"
                className="rounded-full bg-brand-soft px-1.5 text-[11px] text-brand-text"
              >
                {row.discount}
              </span>
            )}
            {row.status && (
              <span className="text-[11px] text-warn">{row.status}</span>
            )}
          </span>
          {(row.locked || row.detail) && (
            <span
              className="truncate text-xs text-muted-ink"
              title={row.detail}
            >
              {row.locked ? "View access requirements" : row.detail}
            </span>
          )}
        </span>
        {row.locked ? (
          <Lock className="size-4 shrink-0 text-warn" aria-hidden />
        ) : (
          selected && (
            <Check className="size-4 shrink-0 text-brand-text" aria-hidden />
          )
        )}
      </button>
    );
  }

  return (
    <section
      aria-label="Subagent model"
      data-testid="subagent-model-card"
      className="w-full min-w-0 p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div
          role="group"
          aria-label="Subagent scope"
          onKeyDown={navigatePickerGroup}
          className="inline-flex rounded-lg border border-hairline-soft bg-inset p-0.5"
        >
          {(["session", "global"] as const).map((value) => (
            <button
              key={value}
              type="button"
              disabled={busy}
              tabIndex={scope === value ? 0 : -1}
              aria-pressed={scope === value}
              data-testid={"subagent-scope-" + value}
              onClick={() => {
                if (scope !== value) {
                  setScope(value);
                  setChoosing(false);
                  clearPreview();
                }
              }}
              className="min-h-6 cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-muted-ink hover:text-ink focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-active aria-pressed:text-ink aria-pressed:shadow-bevel-surface"
            >
              {value === "session" ? "This chat" : "Global"}
            </button>
          ))}
        </div>
        {props.onRefresh && (
          <button
            type="button"
            disabled={props.refreshing}
            aria-label="Refresh model catalog"
            onClick={props.onRefresh}
            className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw
              className={
                props.refreshing
                  ? "size-3.5 animate-spin motion-reduce:animate-none"
                  : "size-3.5"
              }
              aria-hidden
            />
          </button>
        )}
      </div>
      <div role="status" className="my-2 px-1 text-xs break-words">
        <div
          data-testid="subagent-effective-summary"
          className="font-medium text-ink"
        >
          {busy
            ? global
              ? "Saving global default…"
              : "Saving for this chat…"
            : status}
        </div>
        <div className="mt-0.5 text-muted-ink">
          {disabled ? (
            <span data-testid="subagent-offline-banner">
              Can’t update settings. Reconnect and retry.
            </span>
          ) : loading && !global ? (
            "Wait for this chat to connect before choosing a model."
          ) : props.stale && thinkingEnabled ? (
            "Refresh the catalog to change thinking."
          ) : (
            feedback
          )}
        </div>
      </div>
      {!showList ? (
        <SubagentThinking
          key={scope + thinking.modelLabel}
          thinking={thinking}
          unavailable={unavailable}
          disabled={blocked}
          canReset={canReset}
          describe={props.describeEffort}
          onChooseModel={() => setChoosing(true)}
          onChange={(effort) => {
            if (global) {
              setEffortPreview(effort);
              setError("");
            } else void save(undefined, effort);
          }}
        />
      ) : (
        <>
          {thinkingEnabled && (
            <button
              type="button"
              className="mb-1 inline-flex min-h-7 items-center gap-1 rounded-lg px-1 text-xs text-muted-ink hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setChoosing(false)}
            >
              <ChevronLeft className="size-3.5" aria-hidden />
              Back to thinking
            </button>
          )}
          <div className="relative mb-2 px-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-ink"
            />
            <input
              type="search"
              aria-label="Search models or roles"
              placeholder="Search models or roles…"
              value={search}
              onChange={(e) => props.onSearch(e.target.value)}
              data-testid="subagent-search-input"
              className="h-8 w-full rounded-lg border border-hairline bg-inset pr-2.5 pl-7 text-xs text-ink placeholder:text-muted-ink focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <div
            role="listbox"
            aria-label="Select subagent model"
            className="max-h-[min(252px,40vh)] overflow-y-auto overscroll-contain"
            onKeyDown={(e) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key))
                return;
              const buttons = Array.from(
                e.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button:not(:disabled)",
                ),
              );
              const index = buttons.indexOf(e.target as HTMLButtonElement);
              if (index < 0) return;
              e.preventDefault();
              e.stopPropagation();
              buttons[
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? buttons.length - 1
                    : (index +
                        (e.key === "ArrowDown" ? 1 : -1) +
                        buttons.length) %
                      buttons.length
              ].focus();
            }}
          >
            {rules.map(option)}
            {visibleModels.length > 0 && (
              <div
                data-testid="subagent-group-models"
                className="px-2.5 pt-2 text-[11px] font-medium text-muted-ink"
              >
                Models
              </div>
            )}
            {visibleModels.map(option)}
            {visibleRoles.length > 0 && (
              <div
                data-testid="subagent-group-personas"
                className="px-2.5 pt-2 text-[11px] font-medium text-muted-ink"
              >
                Roles
              </div>
            )}
            {visibleRoles.map(option)}
            {!visibleModels.length &&
              !visibleRoles.length &&
              (!query || !rules.length) && (
                <p className="px-2 py-3 text-xs text-muted-ink">
                  {query
                    ? "No matching models or roles."
                    : "No models available. Refresh the catalog."}
                </p>
              )}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="px-1 py-2 text-xs break-words text-warn">
          {error}
        </p>
      )}
      {global && (preview || effortPreview) && (
        <div className="mt-2 border-t border-hairline-soft px-1 pt-2">
          <p className="mb-2 text-xs break-words text-ink">
            {validChanges
              ? "New default: " +
                [
                  preview?.label,
                  effortPreview &&
                    (effortPreview === "default"
                      ? "Reset thinking"
                      : "Thinking: " + formatEffortLabel(effortPreview)),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Choice unavailable. Review the model and thinking level."}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={clearPreview}
              className="min-h-7 cursor-pointer rounded-lg px-2 text-xs text-ink hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={blocked || !validChanges}
              onClick={() =>
                void save(preview ?? undefined, effortPreview ?? undefined)
              }
              className="min-h-7 cursor-pointer rounded-lg bg-brand px-2 text-xs font-medium text-brand-ink focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              Save global default
            </button>
          </div>
        </div>
      )}
      {props.onManage && (
        <button
          type="button"
          data-testid="subagent-manage-roles-btn"
          onClick={props.onManage}
          className="mt-1 inline-flex min-h-6 cursor-pointer items-center gap-1 rounded px-1 text-xs font-medium text-brand-text hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
        >
          Manage roles <ArrowUpRight className="size-3" aria-hidden />
        </button>
      )}
    </section>
  );
}
