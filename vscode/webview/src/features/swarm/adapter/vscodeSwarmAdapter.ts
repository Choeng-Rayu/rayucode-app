import type { MessageShellCommandStep } from "@rayu-dev/rayucode-message-ui";
import { presentModelRoute } from "../../../../../../electron/shared/model-presentation.js";
import {
  formatRustRoleLabel,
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
    role.toLowerCase() === "coordinator" &&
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
  const source: ReadonlyArray<{
    content: string;
    status: string;
    toolIntents?: SharedSwarmTodoItem["toolIntents"];
  }> = peekTodos.length > 0 ? peekTodos : (agent.todoItems ?? []);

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
      ...(item.toolIntents && item.toolIntents.length > 0
        ? { toolIntents: item.toolIntents }
        : {}),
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

function toSharedAgent(
  agent: SwarmAgentView,
  isSelected: boolean,
  selectedTodos: readonly TodoItemView[],
  selectedEntries: readonly unknown[],
  agentLookup: ReadonlyMap<string, { id: string; label: string }>,
  coordinatorId?: string,
  swarmIsLive = true,
): SharedSwarmAgent {
  const isCoordinator =
    agent.role.toLowerCase() === "coordinator" || agent.kind === "coordinator";
  const isSubagent =
    agent.kind === "subagent" ||
    agent.kind === "review" ||
    agent.kind === "judge";
  const worktreeLabel = isSubagent
    ? "in-process"
    : agent.worktreePath
      ? basenameOf(agent.worktreePath)
      : agent.branch || (isCoordinator ? "root" : "local checkout");

  const mappedState = mapVsCodeAgentStatus(
    agent.status,
    agent.role,
    agent.latestCompletionReport,
  );
  const isActiveAgent =
    mappedState === "running" || mappedState === "blocked";
  const isTerminalAgent =
    mappedState === "completed" ||
    mappedState === "stopped" ||
    mappedState === "failed";

  const laneProgressLabel =
    typeof agent.todoTotal === "number" && agent.todoTotal > 0
      ? `${agent.todoCompleted ?? 0}/${agent.todoTotal} todos`
      : isCoordinator
        ? `depth ${agent.depth}`
        : isSubagent
          ? agent.kind ?? "subagent"
          : mappedState;

  const duration =
    typeof agent.elapsedSecs === "number"
      ? formatDurationSeconds(agent.elapsedSecs)
      : agent.updatedAtMs
        ? formatRelativeTime(agent.updatedAtMs)
        : "live";

  const resolvedTask =
    agent.currentIntent ||
    agent.taskLabel ||
    (isActiveAgent ? agent.liveStatus : undefined) ||
    (isCoordinator
      ? "Coordinating swarm workers"
      : "Executing assigned task");

  const rawNote =
    agent.latestCompletionReport ||
    (!isTerminalAgent ? agent.waitReason : undefined) ||
    (isActiveAgent ? agent.liveStatus : undefined);
  const note = rawNote && rawNote !== resolvedTask ? rawNote : undefined;

  const parentRef =
    agent.parentId || agent.reportBackToSessionId || undefined;
  const parentMatch = parentRef ? agentLookup.get(parentRef) : undefined;
  const resolvedParentId = isCoordinator
    ? undefined
    : parentMatch?.id ?? coordinatorId;
  const resolvedReportsTo = isCoordinator
    ? undefined
    : parentMatch?.label ??
      (coordinatorId ? agentLookup.get(coordinatorId)?.label : undefined) ??
      "coordinator";

  const todoLane = mapAgentTodos(agent, isSelected ? selectedTodos : []);
  const toolIntents = todoLane.flatMap((t) => t.toolIntents ?? []);

  return {
    id: agent.agentId,
    name: agent.label,
    role: isCoordinator
      ? `Root · depth ${agent.depth}`
      : formatRustRoleLabel(agent.role, agent.kind),
    kind: agent.kind ?? (isCoordinator ? "coordinator" : "worker"),
    parentId: resolvedParentId,
    prompt: agent.prompt,
    worktree: worktreeLabel,
    worktreePath: agent.worktreePath,
    branch: agent.branch,
    state: mappedState,
    task: resolvedTask,
    model: agent.model || (isSubagent ? "subagent" : "Inherit"),
    effort: agent.effort,
    laneProgressLabel,
    duration,
    elapsedSecs: agent.elapsedSecs,
    reportsTo: resolvedReportsTo,
    todoLane,
    toolIntents: toolIntents.length > 0 ? toolIntents : undefined,
    commands: isSelected ? parseTraceCommands(selectedEntries) : [],
    readFiles: agent.filesTouched,
    note,
    livePhase: isActiveAgent ? agent.liveStatus : undefined,
    outputTail:
      agent.outputTail ||
      (isSelected ? extractPeekOutputTail(selectedEntries) : undefined),
    outputTokens: agent.outputTokens,
    outputTps: isActiveAgent ? agent.outputTps : undefined,
    contextTokens: agent.contextTokens,
    contextLimit: agent.contextLimit,
    stalledSecs: !isTerminalAgent ? agent.stalledSecs : undefined,
    pendingAttention: !isTerminalAgent
      ? (agent.pendingAttention ?? agent.waitReason)
      : undefined,
    waitReason: !isTerminalAgent ? agent.waitReason : undefined,
    completionReport: agent.latestCompletionReport,
    isCoordinator,
    sessionId: agent.sessionId,
    canResume:
      swarmIsLive &&
      !isCoordinator &&
      !isSubagent &&
      (agent.status === "failed" ||
        agent.status === "crashed" ||
        agent.status === "ready"),
    canSalvage:
      !isCoordinator &&
      !isSubagent &&
      (agent.status === "failed" ||
        agent.status === "crashed" ||
        agent.status === "stopped"),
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
    kind: msg.kind === "completion" ? "report" : msg.kind,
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
        : wt.path || wt.branch,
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
  const agentLookup = new Map<string, { id: string; label: string }>();
  let coordinatorId: string | undefined;
  for (const a of swarm.agents) {
    if (a.role.toLowerCase() === "coordinator" && !coordinatorId) {
      coordinatorId = a.agentId;
    }
    agentLookup.set(a.agentId, { id: a.agentId, label: a.label });
    if (a.sessionId) {
      agentLookup.set(a.sessionId, { id: a.agentId, label: a.label });
    }
  }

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
    conflicts: swarm.conflicts.map((c, idx) => ({
      id: `conflict_${idx}_${c.path}`,
      file: c.path,
      agentIds: c.agents.map((a) => agentLookup.get(a)?.id ?? a),
      agentNames: c.agents.map((a) => agentLookup.get(a)?.label ?? a),
    })),
    agents: swarm.agents.map((agent) =>
      toSharedAgent(
        agent,
        Boolean(
          options.selectedAgentId &&
            (agent.agentId === options.selectedAgentId ||
              agent.sessionId === options.selectedAgentId ||
              agent.label === options.selectedAgentId),
        ),
        options.selectedAgentTodos,
        options.selectedAgentEntries,
        agentLookup,
        coordinatorId,
        swarm.isLive !== false,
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
    ...(input.effort ? { effort: input.effort } : {}),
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
