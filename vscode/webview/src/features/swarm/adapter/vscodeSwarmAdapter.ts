import type { MessageShellCommandStep } from "@rayu-dev/rayucode-message-ui";
import { presentModelRoute } from "../../../../../../electron/shared/model-presentation.js";
import {
  INHERIT_MODEL_VALUE,
  type SharedSwarmActionResult,
  type SharedSwarmAgent,
  type SharedSwarmAgentState,
  type SharedSwarmBoardMessage,
  type SharedSwarmModelOption,
  type SharedSwarmPlanProposal,
  type SharedSwarmPlanScope,
  type SharedSwarmSpawnInput,
  type SharedSwarmState,
  type SharedSwarmSummary,
  type SharedSwarmTodoItem,
  type SharedSwarmWorktree,
} from "@rayu-dev/rayucode-message-ui/swarm";
import type { TodoItemView } from "@shared/vscodeProtocol";

import { basenameOf, formatDurationSeconds, formatRelativeTime } from "@/lib";

import type {
  SpawnWorkerInput,
  SwarmAgentStatus,
  SwarmAgentView,
  SwarmBoardMessageView,
  SwarmPlanItemView,
  SwarmPlanProposalView,
  SwarmStatusView,
  SwarmSummaryView,
  SwarmWorktreeView,
} from "../hooks/useSwarm";

function mapVsCodeAgentStatus(
  status: SwarmAgentStatus,
  role: SwarmAgentView["role"],
  latestCompletionReport?: string,
): SharedSwarmAgentState {
  if (
    role === "coordinator" &&
    (status === "running" || status === "spawned" || status === "ready")
  ) {
    return "coordinating";
  }
  switch (status) {
    case "spawned":
    case "running":
      return "running";
    case "ready":
      return latestCompletionReport?.trim() ? "completed" : "paused";
    case "completed":
      return "completed";
    case "blocked":
      return "blocked";
    case "stopped":
      return "stopped";
    case "failed":
    case "crashed":
      return "failed";
  }
}

function mapAgentTodos(
  agent: SwarmAgentView,
  peekTodos: readonly TodoItemView[],
): SharedSwarmTodoItem[] {
  const source: ReadonlyArray<{ content: string; status: string }> =
    peekTodos.length > 0 ? peekTodos : (agent.todoItems ?? []);

  return source.map((item, index) => {
    const normalized = item.status.toLowerCase();
    const status: SharedSwarmTodoItem["status"] =
      normalized === "completed" || normalized === "done"
        ? "done"
        : normalized === "in_progress" || normalized === "now"
          ? "now"
          : "pending";
    return {
      id: `${agent.agentId}_todo_${index}`,
      text: item.content,
      status,
    };
  });
}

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
    const toolName =
      typeof rec.toolName === "string"
        ? rec.toolName
        : typeof rec.tool_name === "string"
          ? rec.tool_name
          : typeof rec.name === "string" && rec.role === "tool"
            ? rec.name
            : null;
    if (toolName) {
      const input = rec.toolInput ?? rec.tool_input ?? rec.input;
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

function toSharedAgent(
  agent: SwarmAgentView,
  isSelected: boolean,
  selectedTodos: readonly TodoItemView[],
  selectedEntries: readonly unknown[],
): SharedSwarmAgent {
  const isCoordinator = agent.role === "coordinator";
  const worktreeLabel = agent.worktreePath
    ? basenameOf(agent.worktreePath)
    : agent.branch || (isCoordinator ? "root" : "local checkout");

  const laneProgressLabel =
    typeof agent.todoTotal === "number" && agent.todoTotal > 0
      ? `${agent.todoCompleted ?? 0}/${agent.todoTotal} todos`
      : isCoordinator
        ? `depth ${agent.depth}`
        : agent.status;

  const duration =
    typeof agent.elapsedSecs === "number"
      ? formatDurationSeconds(agent.elapsedSecs)
      : agent.updatedAtMs
        ? formatRelativeTime(agent.updatedAtMs)
        : "live";

  const resolvedTask =
    agent.currentIntent ||
    agent.taskLabel ||
    agent.liveStatus ||
    (isCoordinator
      ? "Coordinating swarm workers"
      : "Executing assigned task");

  const rawNote =
    agent.latestCompletionReport || agent.waitReason || agent.liveStatus;
  const note = rawNote && rawNote !== resolvedTask ? rawNote : undefined;

  return {
    id: agent.agentId,
    name: agent.label,
    role: isCoordinator ? `Root · depth ${agent.depth}` : "Worker",
    worktree: worktreeLabel,
    worktreePath: agent.worktreePath,
    branch: agent.branch,
    state: mapVsCodeAgentStatus(
      agent.status,
      agent.role,
      agent.latestCompletionReport,
    ),
    task: resolvedTask,
    model: agent.model || "Inherit",
    laneProgressLabel,
    duration,
    reportsTo: isCoordinator ? undefined : "coordinator",
    todoLane: mapAgentTodos(agent, isSelected ? selectedTodos : []),
    commands: isSelected ? parseTraceCommands(selectedEntries) : [],
    readFiles: agent.filesTouched,
    note,
    outputTail: agent.outputTail,
    isCoordinator,
    sessionId: agent.sessionId,
    canResume:
      !isCoordinator &&
      (agent.status === "failed" ||
        agent.status === "crashed" ||
        agent.status === "ready"),
    canSalvage:
      agent.status === "failed" ||
      agent.status === "crashed" ||
      agent.status === "blocked",
  };
}

function toSharedBoardMessages(
  messages: readonly SwarmBoardMessageView[],
): SharedSwarmBoardMessage[] {
  return messages.map((msg, idx) => ({
    id: `msg_${msg.seq}_${msg.timestampMs}_${idx}`,
    time: formatRelativeTime(msg.timestampMs),
    from: msg.from,
    to: msg.to ?? (msg.channel ? `#${msg.channel}` : "@all"),
    text: msg.text,
    tag: msg.kind,
    isOk: msg.kind === "completion" || msg.kind === "dm",
    kind: msg.kind === "completion" ? "lifecycle" : msg.kind,
    seq: msg.seq,
  }));
}

function toSharedPlanScopes(
  items: readonly SwarmPlanItemView[],
): SharedSwarmPlanScope[] {
  return items.map((item) => ({
    id: item.id,
    scopeLabel: item.phase || "Step",
    ownerRoute: item.assignee ? `@${item.assignee}` : "unassigned",
    description: item.title,
    statusTag: item.status.replace("_", " "),
    isOk: item.status === "completed" || item.status === "in_progress",
  }));
}

function toSharedPlanProposals(
  proposals: readonly SwarmPlanProposalView[],
): SharedSwarmPlanProposal[] {
  return proposals.map((proposal) => ({
    id: proposal.proposalId,
    summary: proposal.summary,
    proposedBy: proposal.author,
    status: proposal.status,
    rationale: proposal.diffSummary,
    createdAt: formatRelativeTime(proposal.createdAtMs),
  }));
}

function toSharedWorktrees(
  worktrees: readonly SwarmWorktreeView[],
): SharedSwarmWorktree[] {
  return worktrees.map((wt) => ({
    id: wt.id,
    label: wt.id,
    branch: wt.branch,
    owner: wt.agents.join(", ") || wt.manager || "swarm",
    file:
      wt.dirtyFiles > 0
        ? `${wt.dirtyFiles} dirty file${wt.dirtyFiles === 1 ? "" : "s"}`
        : "",
    additions: 0,
    deletions: 0,
    path: wt.path,
  }));
}

export function toSharedSwarmState(
  swarm: SwarmStatusView,
  options: {
    selectedAgentId: string;
    selectedAgentTodos: readonly TodoItemView[];
    selectedAgentEntries: readonly unknown[];
  },
): SharedSwarmState {
  return {
    swarmId: swarm.swarmId,
    title: swarm.label,
    planVersion: `plan v${swarm.planVersion}`,
    credits:
      typeof swarm.creditsUsed === "number"
        ? `${swarm.creditsUsed.toFixed(1)} cr`
        : undefined,
    kvCachePct: swarm.kvWarmPercent,
    conflictCount: swarm.conflicts.length,
    agents: swarm.agents.map((agent) =>
      toSharedAgent(
        agent,
        agent.agentId === options.selectedAgentId,
        options.selectedAgentTodos,
        options.selectedAgentEntries,
      ),
    ),
    messages: toSharedBoardMessages(swarm.board),
    planScopes: toSharedPlanScopes(swarm.planItems),
    pendingProposals: toSharedPlanProposals(swarm.pendingProposals),
    worktrees: toSharedWorktrees(swarm.worktrees),
  };
}

export function toSharedSwarmSummaries(
  swarms: readonly SwarmSummaryView[],
): SharedSwarmSummary[] {
  return swarms.map((item) => ({
    swarmId: item.swarmId,
    title: item.label,
    memberCount: item.memberCount,
  }));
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
          ? "Inherit coordinator"
          : presentModelRoute({ model, label: labels?.get(model) }).label,
    });
  }
  if (!seen.has(INHERIT_MODEL_VALUE)) {
    options.unshift({
      value: INHERIT_MODEL_VALUE,
      label: "Inherit coordinator",
    });
  }
  return options;
}

export function fromSharedSpawnInput(
  input: SharedSwarmSpawnInput,
): SpawnWorkerInput & { swarmId?: string } {
  return {
    label: input.name,
    role: input.role,
    model: input.model === INHERIT_MODEL_VALUE ? "inherit" : input.model,
    useWorktree: input.worktree !== "local checkout",
    prompt: input.task,
    ...(input.swarmId ? { swarmId: input.swarmId } : {}),
  };
}

export function toSharedActionResult(
  result: { ok: boolean; error?: string; agent?: SwarmAgentView },
): SharedSwarmActionResult {
  if (result.ok) {
    return {
      ok: true,
      swarmId: result.agent?.swarmId,
    };
  }
  return {
    ok: false,
    error: result.error ?? "Swarm operation failed",
  };
}
