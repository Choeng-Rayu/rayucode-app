import * as React from "react";
import { Plus, X } from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton } from "../../primitives";
import {
  getDefaultWorkerName,
  INHERIT_MODEL_VALUE,
  SWARM_EFFORT_OPTIONS,
  SWARM_WORKTREE_SCOPES,
  validateSpawnWorkerInput,
} from "../helpers";
import type {
  SharedSwarmActionResult,
  SharedSwarmModelOption,
  SharedSwarmSpawnInput,
} from "../types";
import { SwarmSelect } from "./SwarmSelect";

export interface SharedSpawnWorkerBarProps {
  existingAgentNames: readonly string[];
  modelOptions?: readonly SharedSwarmModelOption[];
  isSubmitting?: boolean;
  onSpawn: (input: SharedSwarmSpawnInput) => Promise<SharedSwarmActionResult>;
  onCancel: () => void;
  className?: string;
}

const DEFAULT_MODEL_OPTIONS: readonly SharedSwarmModelOption[] = [
  { value: INHERIT_MODEL_VALUE, label: "Inherit coordinator" },
];

export function SharedSpawnWorkerBar({
  existingAgentNames,
  modelOptions,
  isSubmitting = false,
  onSpawn,
  onCancel,
  className,
}: SharedSpawnWorkerBarProps) {
  const resolvedModels =
    modelOptions && modelOptions.length > 0
      ? modelOptions
      : DEFAULT_MODEL_OPTIONS;

  const [name, setName] = React.useState(() =>
    getDefaultWorkerName(existingAgentNames),
  );
  const [effort, setEffort] = React.useState<string>("auto");
  const [model, setModel] = React.useState<string>(
    resolvedModels[0]?.value ?? INHERIT_MODEL_VALUE,
  );
  const [worktree, setWorktree] = React.useState<string>("new git worktree");
  const [task, setTask] = React.useState<string>("");
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>(
    {},
  );

  const effectiveModel = resolvedModels.some((item) => item.value === model)
    ? model
    : (resolvedModels[0]?.value ?? INHERIT_MODEL_VALUE);

  const taskInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    taskInputRef.current?.focus();
  }, []);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const validation = validateSpawnWorkerInput(
      {
        name,
        role: "Worker",
        effort,
        model: effectiveModel,
        worktree,
        task,
      },
      existingAgentNames,
    );
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      return;
    }

    setFieldErrors({});
    let result: SharedSwarmActionResult;
    try {
      result = await onSpawn(validation.data);
    } catch (err) {
      setFieldErrors({
        form: err instanceof Error ? err.message : "Failed to spawn worker",
      });
      return;
    }
    if (!result.ok) {
      const nextErrors: Record<string, string> = {};
      if (result.fieldErrors) {
        for (const [key, messages] of Object.entries(result.fieldErrors)) {
          if (messages[0]) nextErrors[key] = messages[0];
        }
      } else {
        nextErrors.form = result.error;
      }
      setFieldErrors(nextErrors);
      return;
    }

    setTask("");
    setName(getDefaultWorkerName([...existingAgentNames, validation.data.name]));
    onCancel();
  };

  const errorList = Object.values(fieldErrors);

  return (
    <form
      data-slot="spawn-worker-bar"
      data-testid="spawn-worker-bar"
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
      className={cn(
        "rayu-card-bevel flex flex-col gap-2.5 rounded-[14px] bg-pane px-4 py-3.5",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="sw-new-name"
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (fieldErrors.name) {
              setFieldErrors((prev) => {
                const next = { ...prev };
                delete next.name;
                return next;
              });
            }
          }}
          aria-label="Worker name"
          aria-invalid={Boolean(fieldErrors.name)}
          placeholder="worker-3"
          className={cn(
            "h-[34px] w-[144px] shrink-0 rounded-[9px] border bg-inset px-2.5 font-mono text-[13px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none",
            fieldErrors.name ? "border-danger" : "border-premium",
          )}
        />

        <SwarmSelect
          ariaLabel="Reasoning effort"
          value={effort}
          onValueChange={setEffort}
          options={SWARM_EFFORT_OPTIONS}
          className="min-w-[136px]"
        />

        <SwarmSelect
          ariaLabel="Model"
          value={effectiveModel}
          onValueChange={setModel}
          options={resolvedModels}
          className="min-w-[156px]"
        />

        <SwarmSelect
          ariaLabel="Workspace scope"
          value={worktree}
          onValueChange={setWorktree}
          options={SWARM_WORKTREE_SCOPES}
          className="min-w-[172px]"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={taskInputRef}
          id="sw-new-task"
          type="text"
          value={task}
          onChange={(e) => {
            setTask(e.target.value);
            if (fieldErrors.task) {
              setFieldErrors((prev) => {
                const next = { ...prev };
                delete next.task;
                return next;
              });
            }
          }}
          aria-label="Worker task"
          aria-invalid={Boolean(fieldErrors.task)}
          placeholder="Assign todo lane task, e.g. Add mid-flight streaming retry dedup regression test"
          className={cn(
            "h-[34px] min-w-[220px] flex-1 rounded-[9px] border bg-inset px-3 text-[13px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none",
            fieldErrors.task ? "border-danger" : "border-premium",
          )}
        />

        <UiButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          <X className="size-3.5" aria-hidden="true" />
          <span>Cancel</span>
        </UiButton>

        <UiButton
          type="submit"
          variant="primary"
          size="sm"
          disabled={isSubmitting}
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>{isSubmitting ? "Spawning..." : "Spawn"}</span>
        </UiButton>
      </div>

      {errorList.length > 0 && (
        <div
          role="alert"
          data-slot="spawn-worker-error"
          className="rounded-md border border-danger/35 bg-danger-soft px-3 py-1.5 text-xs text-danger"
        >
          {errorList[0]}
        </div>
      )}
    </form>
  );
}
