import * as React from "react";
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Layers,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Wrench,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton } from "../../primitives";
import {
  INHERIT_MODEL_VALUE,
  SWARM_STARTER_TEMPLATES,
  SWARM_TEAM_PRESETS,
} from "../helpers";
import type {
  SharedSwarmActionResult,
  SharedSwarmModelOption,
  SharedSwarmSpawnInput,
  SharedSwarmStarterTemplate,
  SharedSwarmTeamPresetId,
} from "../types";
import { SharedSpawnWorkerBar } from "./SharedSpawnWorkerBar";
import { SwarmSelect } from "./SwarmSelect";

function TemplateIcon({ kind }: { kind: SharedSwarmStarterTemplate["icon"] }) {
  switch (kind) {
    case "layers":
      return <Layers className="size-4 text-muted-ink" aria-hidden="true" />;
    case "wrench":
      return <Wrench className="size-4 text-muted-ink" aria-hidden="true" />;
    case "shield":
      return (
        <ShieldCheck className="size-4 text-muted-ink" aria-hidden="true" />
      );
  }
}

export interface SharedSwarmLaunchpadProps {
  existingAgentNames: readonly string[];
  modelOptions?: readonly SharedSwarmModelOption[];
  isSubmitting?: boolean;
  onSpawnWorker: (
    input: SharedSwarmSpawnInput,
  ) => Promise<SharedSwarmActionResult>;
  onLaunchComplete?: (launchedSwarmId?: string) => void;
  className?: string;
}

const DEFAULT_MODEL_OPTIONS: readonly SharedSwarmModelOption[] = [
  { value: INHERIT_MODEL_VALUE, label: "Inherit coordinator" },
];

export function SharedSwarmLaunchpad({
  existingAgentNames,
  modelOptions,
  isSubmitting = false,
  onSpawnWorker,
  onLaunchComplete,
  className,
}: SharedSwarmLaunchpadProps) {
  const resolvedModels =
    modelOptions && modelOptions.length > 0
      ? modelOptions
      : DEFAULT_MODEL_OPTIONS;

  const [goal, setGoal] = React.useState("");
  const [presetId, setPresetId] =
    React.useState<SharedSwarmTeamPresetId>("build-verify");
  const [model, setModel] = React.useState<string>(
    resolvedModels[0]?.value ?? INHERIT_MODEL_VALUE,
  );
  const [useWorktree, setUseWorktree] = React.useState(true);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [partialLaunch, setPartialLaunch] = React.useState<{
    spawnedCount: number;
    totalCount: number;
    swarmId?: string;
  } | null>(null);
  const [isLaunchingTeam, setIsLaunchingTeam] = React.useState(false);
  const [showCustomBar, setShowCustomBar] = React.useState(false);

  const goalInputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const isMountedRef = React.useRef(true);

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const effectiveModel = resolvedModels.some((item) => item.value === model)
    ? model
    : (resolvedModels[0]?.value ?? INHERIT_MODEL_VALUE);

  const activePreset =
    SWARM_TEAM_PRESETS.find((preset) => preset.id === presetId) ??
    SWARM_TEAM_PRESETS[0]!;

  const busy = isSubmitting || isLaunchingTeam;

  const handleLaunch = async () => {
    const trimmedGoal = goal.trim();
    if (trimmedGoal.length < 4) {
      setErrorMessage(
        "Describe what the agents should work on (at least 4 characters).",
      );
      goalInputRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    setPartialLaunch(null);
    setIsLaunchingTeam(true);
    try {
      let launchedSwarmId: string | undefined;
      let spawnedCount = 0;
      const totalCount = activePreset.workers.length;
      for (const spec of activePreset.workers) {
        let result: SharedSwarmActionResult;
        try {
          result = await onSpawnWorker({
            name: spec.name,
            role: spec.role,
            model: effectiveModel,
            worktree: useWorktree ? spec.worktree : "local checkout",
            task: spec.buildTask(trimmedGoal),
            ...(launchedSwarmId ? { swarmId: launchedSwarmId } : {}),
          });
        } catch (err) {
          if (isMountedRef.current) {
            const detail =
              err instanceof Error ? err.message : "Failed to spawn worker";
            setErrorMessage(
              spawnedCount > 0
                ? `Started ${spawnedCount}/${totalCount} workers before failing on @${spec.name}: ${detail}`
                : detail,
            );
            if (spawnedCount > 0) {
              setPartialLaunch({
                spawnedCount,
                totalCount,
                swarmId: launchedSwarmId,
              });
            }
          }
          return;
        }
        if (!result.ok) {
          if (isMountedRef.current) {
            setErrorMessage(
              spawnedCount > 0
                ? `Started ${spawnedCount}/${totalCount} workers before failing on @${spec.name}: ${result.error}`
                : result.error,
            );
            if (spawnedCount > 0) {
              setPartialLaunch({
                spawnedCount,
                totalCount,
                swarmId: launchedSwarmId,
              });
            }
          }
          return;
        }
        spawnedCount += 1;
        if (!launchedSwarmId && result.swarmId) {
          launchedSwarmId = result.swarmId;
        }
      }
      if (isMountedRef.current) {
        setGoal("");
        setPartialLaunch(null);
      }
      onLaunchComplete?.(launchedSwarmId);
    } finally {
      if (isMountedRef.current) {
        setIsLaunchingTeam(false);
      }
    }
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleLaunch();
  };

  const handleTemplatePick = (template: SharedSwarmStarterTemplate) => {
    setGoal(template.goal);
    setPresetId(template.presetId);
    setErrorMessage(null);
    requestAnimationFrame(() => {
      const el = goalInputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  return (
    <div
      data-slot="swarm-launchpad"
      data-testid="swarm-launchpad"
      className={cn(
        "mx-auto flex w-full max-w-[740px] flex-1 flex-col justify-center gap-7 px-6 py-10",
        className,
      )}
    >
      {/* Plain-English Heading */}
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-[22px] font-semibold tracking-tight text-ink">
          Run parallel agents
        </h1>
        <p className="m-0 max-w-[580px] text-[13.5px] leading-relaxed text-muted-ink">
          Give a goal once and let agents code, review, and test in isolated git
          branches at the same time.
        </p>
      </div>

      {/* Primary Composer-Style Launcher */}
      <form
        onSubmit={handleFormSubmit}
        noValidate
        className="flex flex-col gap-2.5"
      >
        <div
          className={cn(
            "flex flex-col rounded-[16px] border bg-pane transition-colors focus-within:border-brand/55",
            errorMessage ? "border-danger/60" : "border-premium",
          )}
        >
          <textarea
            ref={goalInputRef}
            id="swarm-launchpad-goal"
            data-slot="swarm-launchpad-goal"
            data-testid="swarm-launchpad-goal"
            rows={3}
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value);
              if (errorMessage) setErrorMessage(null);
              if (partialLaunch) setPartialLaunch(null);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "Enter") {
                e.preventDefault();
                void handleLaunch();
              }
            }}
            aria-label="Swarm goal"
            aria-invalid={Boolean(errorMessage)}
            placeholder="Describe what to build, fix, or refactor..."
            className="min-h-[92px] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[14px] leading-relaxed text-ink placeholder:text-muted-ink focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft px-3 py-2.5">
            <div
              role="radiogroup"
              aria-label="Team setup"
              className="flex flex-wrap items-center gap-1"
            >
              {SWARM_TEAM_PRESETS.map((preset) => {
                const selected = preset.id === presetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`swarm-preset-${preset.id}`}
                    onClick={() => setPresetId(preset.id)}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "bg-active text-ink"
                        : "text-muted-ink hover:bg-hover hover:text-ink",
                    )}
                  >
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={useWorktree}
                data-testid="swarm-worktree-toggle"
                onClick={() => setUseWorktree((prev) => !prev)}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[8px] px-2 text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  useWorktree
                    ? "bg-active text-ink"
                    : "text-muted-ink hover:bg-hover hover:text-ink",
                )}
                title="Run worker branches in isolated git worktrees"
              >
                <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{useWorktree ? "Worktree" : "Local checkout"}</span>
              </button>

              <SwarmSelect
                ariaLabel="Swarm model"
                value={effectiveModel}
                onValueChange={setModel}
                options={resolvedModels}
                className="min-w-[144px]"
                triggerClassName="h-7 rounded-[8px] border-transparent bg-transparent text-[12px] text-muted-ink hover:bg-hover hover:text-ink"
              />

              <UiButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={busy}
                data-slot="launch-swarm-btn"
                data-testid="launch-swarm-btn"
                className="h-8 rounded-[9px] px-3.5"
              >
                <span>{busy ? "Starting..." : "Start swarm"}</span>
                <ArrowUp className="size-3.5" aria-hidden="true" />
              </UiButton>
            </div>
          </div>
        </div>

        {/* Quiet Preview of What Will Launch + Custom Options Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[12px] text-muted-ink">
          <div className="flex flex-wrap items-center gap-1.5">
            <Users className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
            <span>
              Will start{" "}
              <span className="font-mono text-[11.5px] text-body">
                {activePreset.workers.map((w) => w.summary).join(" + ")}
              </span>
            </span>
          </div>

          <button
            type="button"
            data-slot="toggle-spawn-worker-btn"
            data-testid="swarm-toggle-spawn-btn"
            aria-expanded={showCustomBar}
            onClick={() => setShowCustomBar((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <SlidersHorizontal className="size-3" aria-hidden="true" />
            <span>Custom worker</span>
            {showCustomBar ? (
              <ChevronDown className="size-3" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3" aria-hidden="true" />
            )}
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            data-slot="swarm-launchpad-error"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/35 bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            <span>{errorMessage}</span>
            {partialLaunch && onLaunchComplete && (
              <UiButton
                type="button"
                variant="outline"
                size="sm"
                data-testid="launch-view-running-swarm-btn"
                onClick={() => onLaunchComplete(partialLaunch.swarmId)}
              >
                View running swarm
              </UiButton>
            )}
          </div>
        )}
      </form>

      {/* Optional Custom Single-Worker Form */}
      {showCustomBar && (
        <SharedSpawnWorkerBar
          existingAgentNames={existingAgentNames}
          modelOptions={resolvedModels}
          isSubmitting={isSubmitting}
          onSpawn={async (input) => {
            const res = await onSpawnWorker(input);
            if (res.ok) {
              onLaunchComplete?.(res.swarmId);
            }
            return res;
          }}
          onCancel={() => setShowCustomBar(false)}
        />
      )}

      {/* Compact Starter Templates */}
      <div className="flex flex-col gap-2">
        <div className="px-1 text-[12px] font-medium text-muted-ink">
          Quick templates
        </div>
        <div className="divide-y divide-hairline overflow-hidden rounded-[12px] border border-hairline bg-pane">
          {SWARM_STARTER_TEMPLATES.map((template) => {
            const preset = SWARM_TEAM_PRESETS.find(
              (p) => p.id === template.presetId,
            );
            return (
              <button
                key={template.id}
                type="button"
                data-slot="swarm-template-item"
                onClick={() => handleTemplatePick(template)}
                className="group flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <div className="grid size-8 shrink-0 place-items-center rounded-[8px] border border-hairline bg-inset">
                  <TemplateIcon kind={template.icon} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-ink">
                    {template.title}
                  </div>
                  <div className="truncate text-[12px] text-muted-ink">
                    {template.subtitle}
                  </div>
                </div>
                {preset && (
                  <span className="shrink-0 rounded-full border border-hairline bg-inset px-2 py-0.5 text-[11px] text-muted-ink">
                    {preset.label}
                  </span>
                )}
                <ChevronRight
                  className="size-3.5 shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* Subtle Footer Reassurance */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[11.5px] text-faint">
        <span className="inline-flex items-center gap-1.5">
          <GitBranch className="size-3" aria-hidden="true" />
          <span>Isolated git worktrees</span>
        </span>
        <span aria-hidden="true">·</span>
        <span>Live command trace &amp; direct steering</span>
        <span aria-hidden="true">·</span>
        <span>Inspect diffs before merging</span>
      </div>
    </div>
  );
}
