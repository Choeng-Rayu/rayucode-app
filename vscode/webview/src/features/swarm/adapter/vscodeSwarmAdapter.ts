import type { MessageShellCommandStep } from "@rayu-dev/rayucode-message-ui";
import {
  INHERIT_MODEL_VALUE,
  type SharedSwarmAgent,
  type SharedSwarmModelOption,
  type SharedSwarmSpawnInput,
  type SharedSwarmTodoItem,
} from "@rayu-dev/rayucode-message-ui/swarm";
import type { RpcParams, TodoItemView } from "@shared/vscodeProtocol";

import { presentModelRoute } from "../../../../../../electron/shared/model-presentation.js";

/** The commands and tools in the history of an agent, for its details. */
function parseTraceCommands(
  traceEntries: readonly unknown[],
): MessageShellCommandStep[] {
  const parsed: MessageShellCommandStep[] = [];
  for (let i = 0; i < traceEntries.length; i += 1) {
    const entry = traceEntries[i];
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.command === "string" && rec.command.trim()) {
      const exitCode = typeof rec.exitCode === "number" ? rec.exitCode : 0;
      parsed.push({
        id: String(rec.id ?? `cmd_${i}`),
        kind: "command",
        command: rec.command,
        displayCommand: rec.command,
        output: typeof rec.output === "string" ? rec.output : "",
        exitCode,
        statusLabel: exitCode === 0 ? "Success" : `Exit ${exitCode}`,
        isFailed: exitCode !== 0,
        isMono: true,
      });
      continue;
    }
    const nestedTool =
      rec.tool && typeof rec.tool === "object"
        ? (rec.tool as Record<string, unknown>)
        : null;
    const toolName =
      typeof rec.toolName === "string"
        ? rec.toolName
        : typeof rec.tool_name === "string"
          ? rec.tool_name
          : typeof nestedTool?.name === "string"
            ? nestedTool.name
            : typeof rec.name === "string" && rec.role === "tool"
              ? rec.name
              : null;
    if (toolName) {
      const input =
        rec.toolInput ?? rec.tool_input ?? nestedTool?.input ?? rec.input;
      const inputSummary =
        input &&
        typeof input === "object" &&
        typeof (input as Record<string, unknown>).command === "string"
          ? String((input as Record<string, unknown>).command)
          : input &&
              typeof input === "object" &&
              typeof (input as Record<string, unknown>).path === "string"
            ? `${toolName} ${String((input as Record<string, unknown>).path)}`
            : toolName;
      const exitCode = typeof rec.exitCode === "number" ? rec.exitCode : 0;
      parsed.push({
        id: String(rec.id ?? `tool_${i}`),
        kind: "command",
        command: inputSummary,
        displayCommand: inputSummary,
        output:
          typeof rec.content === "string" ? rec.content.slice(0, 600) : "",
        exitCode,
        statusLabel: exitCode === 0 ? "Success" : `Exit ${exitCode}`,
        isFailed: exitCode !== 0,
        isMono: true,
        toolName,
      });
    }
  }
  return parsed;
}

function extractPeekOutputTail(
  traceEntries: readonly unknown[],
): string | undefined {
  for (let i = traceEntries.length - 1; i >= 0; i -= 1) {
    const entry = traceEntries[i];
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    if (
      rec.role === "assistant" &&
      typeof rec.content === "string" &&
      rec.content.trim()
    ) {
      return rec.content.trim().slice(-1200);
    }
  }
  return undefined;
}

function toTodoLane(todos: readonly TodoItemView[]): SharedSwarmTodoItem[] {
  return todos.map((item, index) => ({
    id: item.id || `todo_${index}`,
    text: item.content,
    status:
      item.status === "completed"
        ? "done"
        : item.status === "in_progress"
          ? "now"
          : "pending",
  }));
}

/** Adds what only the history of an agent tells: its commands, its last words and its tasks. */
export function withAgentHistory(
  agent: SharedSwarmAgent,
  history: { entries: readonly unknown[]; todos: readonly TodoItemView[] },
): SharedSwarmAgent {
  return {
    ...agent,
    commands: parseTraceCommands(history.entries),
    outputTail: agent.outputTail ?? extractPeekOutputTail(history.entries),
    todoLane: history.todos.length > 0 ? toTodoLane(history.todos) : agent.todoLane,
  };
}

export function toSharedModelOptions(
  availableModels: readonly string[],
  labels?: ReadonlyMap<string, string>,
): SharedSwarmModelOption[] {
  const options: SharedSwarmModelOption[] = [];
  const seen = new Set<string>();
  for (const model of availableModels) {
    const value = model === "inherit" ? INHERIT_MODEL_VALUE : model;
    if (!value || seen.has(value)) continue;
    seen.add(value);
    options.push({
      value,
      label:
        value === INHERIT_MODEL_VALUE
          ? "Same model"
          : presentModelRoute({ model, label: labels?.get(model) }).label,
    });
  }
  if (!seen.has(INHERIT_MODEL_VALUE)) {
    options.unshift({
      value: INHERIT_MODEL_VALUE,
      label: "Same model",
    });
  }
  return options;
}

/** What the host needs to start an agent. */
export function toSpawnParams(
  input: SharedSwarmSpawnInput,
  swarmId: string | undefined,
): NonNullable<RpcParams<"swarm.spawn">> {
  return {
    swarmId: input.swarmId ?? swarmId,
    label: input.name.trim(),
    role: input.role.trim() || undefined,
    model: input.model === INHERIT_MODEL_VALUE ? undefined : input.model,
    effort: input.effort?.trim().toLowerCase() || undefined,
    useWorktree: input.worktree !== "local checkout",
    prompt: input.task.trim(),
  };
}
