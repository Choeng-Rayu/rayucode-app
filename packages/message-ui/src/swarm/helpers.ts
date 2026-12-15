import {
  mergeSwarmActivityModels,
  summarizeSwarmActivity,
  type SwarmActivityModel,
  type SwarmAgentNode,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";

import type {
  SharedSwarmAgent,
  SharedSwarmAgentState,
  SharedSwarmSpawnInput,
  SharedSwarmStarterTemplate,
  SharedSwarmState,
  SharedSwarmTeamPreset,
  SharedSwarmTelemetry,
} from "./types";

export const INHERIT_MODEL_VALUE = "__inherit__";

export const SWARM_WORKER_ROLES = [
  "Worker",
  "Verifier",
  "Reviewer",
  "Researcher",
  "Worktree Manager",
] as const;

export const SWARM_EFFORT_OPTIONS = [
  { value: "auto", label: "Effort: Auto" },
  { value: "low", label: "Effort: Low" },
  { value: "medium", label: "Effort: Medium" },
  { value: "high", label: "Effort: High" },
  { value: "xhigh", label: "Effort: Extra High" },
  { value: "max", label: "Effort: Max" },
] as const;

export const SWARM_WORKTREE_SCOPES = [
  { value: "new git worktree", label: "Create new git worktree" },
  { value: "local checkout", label: "Current workspace" },
] as const;

export const SWARM_TEAM_PRESETS: readonly SharedSwarmTeamPreset[] = [
  {
    id: "build-verify",
    label: "Build + Verify",
    workerCountLabel: "2 agents",
    description: "One agent writes code in a new branch while another tests it",
    workers: [
      {
        name: "builder-1",
        role: "Worker",
        worktree: "new git worktree",
        buildTask: (goal) => goal,
        summary: "@builder-1 (new branch)",
      },
      {
        name: "verifier-1",
        role: "Verifier",
        worktree: "local checkout",
        buildTask: (goal) => `Write and run verification tests for: ${goal}`,
        summary: "@verifier-1 (tests)",
      },
    ],
  },
  {
    id: "fix-review",
    label: "Fix + Review",
    workerCountLabel: "2 agents",
    description: "One agent patches the issue while another audits edge cases",
    workers: [
      {
        name: "fixer-1",
        role: "Worker",
        worktree: "new git worktree",
        buildTask: (goal) => goal,
        summary: "@fixer-1 (new branch)",
      },
      {
        name: "reviewer-1",
        role: "Reviewer",
        worktree: "local checkout",
        buildTask: (goal) =>
          `Review edge cases, regressions, and diff safety for: ${goal}`,
        summary: "@reviewer-1 (review)",
      },
    ],
  },
  {
    id: "single",
    label: "Single worker",
    workerCountLabel: "1 agent",
    description: "One background worker running in its own git worktree",
    workers: [
      {
        name: "worker-1",
        role: "Worker",
        worktree: "new git worktree",
        buildTask: (goal) => goal,
        summary: "@worker-1 (new branch)",
      },
    ],
  },
] as const;

export const SWARM_STARTER_TEMPLATES: readonly SharedSwarmStarterTemplate[] = [
  {
    id: "feature-tests",
    title: "Build a feature with parallel tests",
    subtitle: "Implement in an isolated branch while a verifier writes tests",
    presetId: "build-verify",
    goal: "Implement the requested feature in an isolated worktree and add unit tests covering key paths",
    icon: "layers",
  },
  {
    id: "bug-hunt",
    title: "Track down and fix a bug",
    subtitle: "Patch the root cause and audit regressions in parallel",
    presetId: "fix-review",
    goal: "Reproduce the failing behavior, patch the root cause, and check for related edge cases",
    icon: "wrench",
  },
  {
    id: "safe-refactor",
    title: "Refactor a module safely",
    subtitle: "Clean up code in a separate worktree without touching your branch",
    presetId: "single",
    goal: "Refactor the target module for clarity and run the existing test suite to confirm no regressions",
    icon: "shield",
  },
] as const;

export function isCoordinatorAgent(agent: SharedSwarmAgent): boolean {
  return (
    agent.isCoordinator === true ||
    agent.id === "coordinator" ||
    agent.state === "coordinating" ||
    agent.role.trim().toLowerCase() === "coordinator"
  );
}

export function getAgentStateDotClass(state: SharedSwarmAgentState): string {
  switch (state) {
    case "running":
      return "bg-brand shadow-[0_0_0_3px_var(--accent-soft)]";
    case "coordinating":
    case "completed":
      return "bg-brand/70";
    case "paused":
    case "blocked":
      return "bg-warn";
    case "stopped":
    case "failed":
      return "bg-danger";
  }
}

export function getAgentStateTextClass(state: SharedSwarmAgentState): string {
  switch (state) {
    case "running":
      return "text-brand-text";
    case "paused":
    case "blocked":
      return "text-warn";
    case "stopped":
    case "failed":
      return "text-danger";
    case "coordinating":
    case "completed":
      return "text-muted-ink";
  }
}

export function formatPlanVersion(planVersion: string): {
  planLabel: string;
  planVersionShort: string;
} {
  const match = planVersion.match(/v\d+/i);
  const short = match ? match[0].toLowerCase() : planVersion;
  return {
    planLabel: `Shared Plan ${short}`,
    planVersionShort: short,
  };
}

export function computeSharedSwarmTelemetry(
  swarm: SharedSwarmState | null | undefined,
): SharedSwarmTelemetry {
  const agents = swarm?.agents ?? [];
  const worktrees = swarm?.worktrees ?? [];
  const runningCount = agents.filter((a) => a.state === "running").length;
  const completedCount = agents.filter((a) => a.state === "completed").length;
  const rootCount = agents.filter((a) => isCoordinatorAgent(a)).length;
  const stoppedCount = agents.filter((a) => a.state === "stopped").length;
  const pausedCount = agents.filter((a) => a.state === "paused").length;
  const blockedCount = agents.filter((a) => a.state === "blocked").length;
  const failedCount = agents.filter((a) => a.state === "failed").length;
  const wakeableCount = agents.filter(
    (a) =>
      !isCoordinatorAgent(a) &&
      (a.canResume !== undefined
        ? a.canResume
        : a.state === "paused" || a.state === "failed"),
  ).length;
  const pendingProposalCount = (swarm?.pendingProposals ?? []).filter(
    (p) => p.status === "pending",
  ).length;
  const { planLabel, planVersionShort } = formatPlanVersion(
    swarm?.planVersion ?? "plan v1",
  );

  return {
    totalAgents: agents.length,
    runningCount,
    completedCount,
    rootCount,
    stoppedCount,
    pausedCount,
    blockedCount,
    failedCount,
    worktreeCount: worktrees.length,
    conflictCount: swarm?.conflictCount ?? 0,
    wakeableCount,
    allWorkersPaused: runningCount === 0 && wakeableCount > 0,
    planLabel,
    planVersionShort,
    pendingProposalCount,
  };
}

export function getDefaultWorkerName(existingNames: readonly string[]): string {
  const normalized = new Set(
    existingNames.map((name) => name.trim().toLowerCase()),
  );
  let index = 1;
  while (normalized.has(`worker-${index}`)) {
    index += 1;
  }
  return `worker-${index}`;
}

export function validateSpawnWorkerInput(
  input: SharedSwarmSpawnInput,
  existingAgentNames: readonly string[],
): { ok: true; data: SharedSwarmSpawnInput } | { ok: false; fieldErrors: Record<string, string> } {
  const name = input.name.trim();
  const role = input.role.trim() || "Worker";
  const model = input.model.trim();
  const worktree = input.worktree.trim();
  const task = input.task.trim();
  const effort = input.effort?.trim();
  const fieldErrors: Record<string, string> = {};
  const existingLower = new Set(
    existingAgentNames.map((existing) => existing.trim().toLowerCase()),
  );

  if (name.length < 2) {
    fieldErrors.name = "Worker name must be at least 2 characters";
  } else if (name.length > 32) {
    fieldErrors.name = "Worker name must be at most 32 characters";
  } else if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) {
    fieldErrors.name = "Use letters, numbers, hyphens, or underscores only";
  } else if (existingLower.has(name.toLowerCase())) {
    fieldErrors.name = `Worker "${name}" already exists in this swarm`;
  }

  if (!model) {
    fieldErrors.model = "Select a model";
  }
  if (!worktree) {
    fieldErrors.worktree = "Select a workspace worktree";
  }
  if (task.length < 4) {
    fieldErrors.task = "Describe the todo lane task (at least 4 characters)";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    data: {
      name,
      role,
      model,
      worktree,
      task,
      ...(effort && effort !== "auto" ? { effort } : {}),
      ...(input.swarmId?.trim() ? { swarmId: input.swarmId.trim() } : {}),
    },
  };
}

export function validateSendDmInput(
  message: string,
): { ok: true; message: string } | { ok: false; error: string } {
  const trimmed = message.trim();
  if (!trimmed) {
    return { ok: false, error: "Steering message cannot be empty" };
  }
  return { ok: true, message: trimmed };
}

export function parseReadFileEntry(raw: string): { path: string; line: number } {
  const trimmed = raw.trim();
  // Match trailing :line, :line-end, or :line:col (without splitting a Windows drive prefix like C:\...)
  const match = trimmed.match(/^(.+?):(\d+)(?::\d+)?(?:-\d+(?::\d+)?)?$/);
  if (match && match[1] && !/^[a-zA-Z]$/.test(match[1])) {
    const parsedLine = Number.parseInt(match[2] ?? "1", 10);
    return {
      path: match[1],
      line: Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : 1,
    };
  }
  // Skip any Windows drive letter prefix (e.g. "C:\" or "C:/") before scanning for suffix colons.
  const searchStart = /^[a-zA-Z]:[\\/]/.test(trimmed) ? 2 : 0;
  const colonIdx = trimmed.indexOf(":", searchStart);
  if (colonIdx > searchStart) {
    return { path: trimmed.slice(0, colonIdx), line: 1 };
  }
  return { path: trimmed, line: 1 };
}

export function basenameOfPath(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function resolveSwarmControlTarget(agent: SwarmAgentNode): string {
  const sid = agent.sessionId?.trim() ?? "";
  if (
    !sid ||
    sid.startsWith("spawn:") ||
    sid.startsWith("worker:") ||
    sid.startsWith("sub:")
  ) {
    return agent.name;
  }
  return sid;
}

export interface ChatSwarmTurnLike {
  isLive?: boolean;
  swarmActivity?: SwarmActivityModel | null;
}

export interface DerivedChatSwarmState {
  mergedLatestSwarmActivity: SwarmActivityModel | null;
  liveDockSwarmModel: SwarmActivityModel | null;
  hasAnySwarmContext: boolean;
  hasActiveSwarmWork: boolean;
}

/**
 * Shared state derivation for inline chat subagent/swarm activity cards and
 * the bottom SwarmLiveDock across both Desktop and VS Code.
 */
export function deriveChatSwarmState(params: {
  turns: readonly ChatSwarmTurnLike[];
  sessionSnapshot: SwarmActivityModel | null;
  globalSnapshot?: SwarmActivityModel | null;
  pushMessages: readonly SwarmDialogueMessage[];
}): DerivedChatSwarmState {
  const { turns, sessionSnapshot, globalSnapshot = null, pushMessages } = params;

  const effectiveSnapshot =
    globalSnapshot && sessionSnapshot
      ? globalSnapshot.updatedAtMs > sessionSnapshot.updatedAtMs
        ? mergeSwarmActivityModels(sessionSnapshot, globalSnapshot)
        : mergeSwarmActivityModels(globalSnapshot, sessionSnapshot)
      : (globalSnapshot ?? sessionSnapshot);

  let latestSwarmTurn: ChatSwarmTurnLike | null = null;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]?.swarmActivity) {
      latestSwarmTurn = turns[i] ?? null;
      break;
    }
  }
  const latestSwarmTurnActivity = latestSwarmTurn?.swarmActivity ?? null;

  const snapshotMatchesLatestTurn = (() => {
    if (!effectiveSnapshot) return false;
    if (!latestSwarmTurnActivity) return true;
    if (!latestSwarmTurnActivity.swarmId || !effectiveSnapshot.swarmId) {
      return true;
    }
    return latestSwarmTurnActivity.swarmId === effectiveSnapshot.swarmId;
  })();

  const mergedLatestSwarmActivity = (() => {
    if (!latestSwarmTurnActivity) return null;
    if (!effectiveSnapshot && pushMessages.length === 0) {
      return latestSwarmTurnActivity;
    }
    const matchingSnapshot =
      latestSwarmTurn?.isLive || snapshotMatchesLatestTurn
        ? effectiveSnapshot
        : null;
    if (!matchingSnapshot && pushMessages.length === 0) {
      return latestSwarmTurnActivity;
    }
    return mergeSwarmActivityModels(
      latestSwarmTurnActivity,
      matchingSnapshot,
      pushMessages,
    );
  })();

  let liveTurn: ChatSwarmTurnLike | undefined;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i]?.isLive) {
      liveTurn = turns[i];
      break;
    }
  }
  const liveDockSwarmModel = (() => {
    if (effectiveSnapshot || pushMessages.length > 0) {
      const turnBase =
        latestSwarmTurnActivity &&
        (latestSwarmTurn?.isLive || snapshotMatchesLatestTurn)
          ? latestSwarmTurnActivity
          : null;
      return mergeSwarmActivityModels(
        turnBase,
        effectiveSnapshot,
        pushMessages,
      );
    }
    if (
      liveTurn?.swarmActivity &&
      summarizeSwarmActivity(liveTurn.swarmActivity).hasActiveWork
    ) {
      return liveTurn.swarmActivity;
    }
    return null;
  })();

  const hasAnySwarmContext = Boolean(
    latestSwarmTurnActivity || effectiveSnapshot || pushMessages.length > 0,
  );
  const hasActiveSwarmWork = summarizeSwarmActivity(
    liveDockSwarmModel ?? mergedLatestSwarmActivity,
  ).hasActiveWork;

  return {
    mergedLatestSwarmActivity,
    liveDockSwarmModel,
    hasAnySwarmContext,
    hasActiveSwarmWork,
  };
}
