import {
  isSwarmAgentActiveStatus,
  mergeSwarmActivityModels,
  summarizeSwarmActivity,
  type SwarmActivityModel,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";

import { isTechnicalName } from "./agent-text";
import { endingOf } from "./endings";
import type {
  SharedSwarmAgent,
  SharedSwarmSpawnInput,
  SharedSwarmStarterTemplate,
  SharedSwarmTeamPreset,
} from "./types";

export const INHERIT_MODEL_VALUE = "__inherit__";

export const SWARM_EFFORT_OPTIONS = [
  { value: "auto", label: "Thinks: automatic" },
  { value: "low", label: "Thinks: low" },
  { value: "medium", label: "Thinks: medium" },
  { value: "high", label: "Thinks: high" },
  { value: "xhigh", label: "Thinks: extra high" },
  { value: "max", label: "Thinks: max" },
] as const;

export const SWARM_WORKTREE_SCOPES = [
  { value: "new git worktree", label: "New git worktree" },
  { value: "local checkout", label: "This folder" },
] as const;

export const SWARM_TEAM_PRESETS: readonly SharedSwarmTeamPreset[] = [
  {
    id: "build-verify",
    label: "Build and test",
    workers: [
      {
        name: "builder-1",
        role: "Worker",
        worktree: "new git worktree",
        buildTask: (goal) => goal,
        summary: "builder-1 to write the code",
      },
      {
        name: "verifier-1",
        role: "Verifier",
        worktree: "local checkout",
        buildTask: (goal) => `Write and run verification tests for: ${goal}`,
        summary: "verifier-1 to test it",
      },
    ],
  },
  {
    id: "fix-review",
    label: "Fix and review",
    workers: [
      {
        name: "fixer-1",
        role: "Worker",
        worktree: "new git worktree",
        buildTask: (goal) => goal,
        summary: "fixer-1 to repair it",
      },
      {
        name: "reviewer-1",
        role: "Reviewer",
        worktree: "local checkout",
        buildTask: (goal) =>
          `Review edge cases, regressions, and diff safety for: ${goal}`,
        summary: "reviewer-1 to check the change",
      },
    ],
  },
  {
    id: "single",
    label: "One agent",
    workers: [
      {
        name: "worker-1",
        role: "Worker",
        worktree: "new git worktree",
        buildTask: (goal) => goal,
        summary: "worker-1",
      },
    ],
  },
] as const;

export const SWARM_STARTER_TEMPLATES: readonly SharedSwarmStarterTemplate[] = [
  {
    id: "feature-tests",
    title: "Build a feature with tests",
    subtitle: "One agent writes the code, another one the tests",
    presetId: "build-verify",
    goal: "Implement the requested feature in an isolated worktree and add unit tests covering key paths",
    icon: "layers",
  },
  {
    id: "bug-hunt",
    title: "Find and fix a bug",
    subtitle: "One agent repairs it, another one looks for side effects",
    presetId: "fix-review",
    goal: "Reproduce the failing behavior, patch the root cause, and check for related edge cases",
    icon: "wrench",
  },
  {
    id: "safe-refactor",
    title: "Clean up a module",
    subtitle: "One agent works away from your files, in a worktree of its own",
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
    fieldErrors.name = "The name needs at least 2 characters";
  } else if (name.length > 32) {
    fieldErrors.name = "The name can have at most 32 characters";
  } else if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) {
    fieldErrors.name = "Use letters, numbers, hyphens, or underscores only";
  } else if (existingLower.has(name.toLowerCase())) {
    fieldErrors.name = `There is already an agent "${name}"`;
  }

  if (!model) {
    fieldErrors.model = "Choose a model";
  }
  if (!worktree) {
    fieldErrors.worktree = "Choose a folder";
  }
  if (task.length < 4) {
    fieldErrors.task = "Say what the agent should do (at least 4 characters)";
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

/** "/Users/me/shop/src/cart.ts" of an agent in the folder "shop" is "src/cart.ts". */
export function pathInProject(filePath: string, folder: string | undefined): string {
  const inside = folder ? `/${folder.replace(/^wt\//, "")}/` : "";
  const at = inside ? filePath.replace(/\\/g, "/").lastIndexOf(inside) : -1;
  return at >= 0 ? filePath.slice(at + inside.length) : filePath;
}

export interface ChatSwarmTurnLike {
  isLive?: boolean;
  swarmActivity?: SwarmActivityModel | null;
}

/**
 * Joins what a chat knows with what the engine says. A chat that only wrote to an
 * agent has no name for it, and it does not see when somebody else stops an agent.
 */
function mergeActivity(
  known: SwarmActivityModel | null,
  latest: SwarmActivityModel | null,
  pushMessages: readonly SwarmDialogueMessage[] = [],
): SwarmActivityModel | null {
  const merged = mergeSwarmActivityModels(known, latest, pushMessages);
  if (!merged || !latest) return merged;
  const agents = merged.agents.map((agent) => {
    const inTeam = latest.agents.find((other) => other.sessionId === agent.sessionId);
    const ending = inTeam ? undefined : endingOf(agent.sessionId);
    if (ending) return { ...agent, status: ending };
    return inTeam && isTechnicalName(agent.name)
      ? { ...agent, name: inTeam.name, taskLabel: agent.taskLabel ?? inTeam.taskLabel }
      : agent;
  });
  const hasActiveWork = agents.some(
    (agent) => agent.kind !== "coordinator" && isSwarmAgentActiveStatus(agent.status),
  );
  return { ...merged, agents, hasActiveWork };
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
        ? mergeActivity(sessionSnapshot, globalSnapshot)
        : mergeActivity(globalSnapshot, sessionSnapshot)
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
    return mergeActivity(latestSwarmTurnActivity, matchingSnapshot, pushMessages);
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
      return mergeActivity(turnBase, effectiveSnapshot, pushMessages);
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
