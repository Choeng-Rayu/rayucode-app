import * as React from "react";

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
  { value: INHERIT_MODEL_VALUE, label: "Same model" },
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
        form: err instanceof Error ? err.message : "The agent could not be started.",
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

  const clearError = (field: string) => {
    if (!fieldErrors[field]) return;
    setFieldErrors(({ [field]: _gone, ...rest }) => rest);
  };
  const fieldClass = (hasError: boolean) =>
    cn(
      "h-8 rounded-[9px] border bg-inset px-2.5 text-[13px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none",
      hasError ? "border-danger" : "border-premium",
    );

  return (
    <form
      data-slot="spawn-worker-bar"
      data-testid="spawn-worker-bar"
      aria-label="Add an agent"
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
      className={cn("shrink-0 border-b border-hairline bg-pane px-4 py-3", className)}
    >
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-2">
        <input
          ref={taskInputRef}
          id="sw-new-task"
          type="text"
          value={task}
          onChange={(e) => {
            setTask(e.target.value);
            clearError("task");
          }}
          aria-label="Task of the agent"
          aria-invalid={Boolean(fieldErrors.task)}
          placeholder="What should the new agent do?"
          className={cn("w-full", fieldClass(Boolean(fieldErrors.task)))}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="sw-new-name"
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              clearError("name");
            }}
            aria-label="Name of the agent"
            aria-invalid={Boolean(fieldErrors.name)}
            placeholder="worker-3"
            className={cn("w-[116px]", fieldClass(Boolean(fieldErrors.name)))}
          />
          <SwarmSelect
            ariaLabel="Model"
            value={effectiveModel}
            onValueChange={setModel}
            options={resolvedModels}
            className="min-w-[128px] flex-1"
            triggerClassName="h-8"
          />
          <SwarmSelect
            ariaLabel="How much it thinks"
            value={effort}
            onValueChange={setEffort}
            options={SWARM_EFFORT_OPTIONS}
            className="min-w-[116px] flex-1"
            triggerClassName="h-8"
          />
          <SwarmSelect
            ariaLabel="Folder"
            value={worktree}
            onValueChange={setWorktree}
            options={SWARM_WORKTREE_SCOPES}
            className="min-w-[150px] flex-1"
            triggerClassName="h-8"
          />
        </div>
        <div className="flex items-center gap-2">
          {errorList.length > 0 ? (
            <p role="alert" data-slot="spawn-worker-error" className="m-0 min-w-0 flex-1 text-[12px] text-danger">
              {errorList[0]}
            </p>
          ) : (
            <span className="flex-1" />
          )}
          <UiButton type="button" variant="ghost" onClick={onCancel} disabled={isSubmitting}>
            Cancel
          </UiButton>
          <UiButton type="submit" variant="primary" disabled={isSubmitting}>
            {isSubmitting ? "Starting..." : "Start"}
          </UiButton>
        </div>
      </div>
    </form>
  );
}
