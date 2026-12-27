import type { SwarmActivityModel } from "@rayu-dev/rayucode-session-core/client";
import type { MessageShellCommandStep } from "../types";

export type SharedSwarmAgentState =
  | "coordinating"
  | "running"
  | "completed"
  | "paused"
  | "stopped"
  | "blocked"
  | "failed"
  /** Its start went wrong, so it has no chat and did no work. */
  | "not_started";

export type SharedSwarmTodoStatus = "done" | "now" | "pending";

export type SharedSwarmAgentKind =
  | "coordinator"
  | "worker"
  | "subagent"
  | "review"
  | "judge";

export interface SharedSwarmToolIntent {
  toolName: string;
  intent: string;
  status: "running" | "completed" | "error";
  progress?: {
    current: number;
    total: number;
    unit?: string;
  };
}

export interface SharedSwarmTodoItem {
  id: string;
  text: string;
  status: SharedSwarmTodoStatus;
  toolIntents?: SharedSwarmToolIntent[];
}

/** What an agent needs from the user, as the engine calls it. */
export type SharedSwarmAttentionKind =
  | "permission"
  | "question"
  | "stdin"
  | "stalled"
  | "failed";

export interface SharedSwarmAgent {
  id: string;
  name: string;
  role: string;
  worktree: string;
  state: SharedSwarmAgentState;
  task: string;
  model: string;
  todoLane: SharedSwarmTodoItem[];
  commands: MessageShellCommandStep[];
  readFiles?: string[];
  note?: string;
  /** Optional host enrichments (rendered cleanly when provided). */
  kind?: SharedSwarmAgentKind;
  /** Short name of its task, such as "Login page". */
  taskLabel?: string;
  /** Its tasks, for hosts that only know how many there are. */
  progress?: { done: number; total: number };
  parentId?: string;
  prompt?: string;
  livePhase?: string;
  activeToolName?: string;
  activeToolIntent?: string;
  toolIntents?: SharedSwarmToolIntent[];
  elapsedSecs?: number;
  startedAtMs?: number;
  outputTps?: number;
  contextTokens?: number;
  contextLimit?: number;
  /** Set by the engine once the agent has been silent for too long. */
  stalledSecs?: number;
  pendingAttention?: string;
  attentionKind?: SharedSwarmAttentionKind;
  waitReason?: string;
  /** Agents that have to finish a part of the plan first, by id. */
  waitsFor?: string[];
  /** The same, also once they have finished: the order of the plan. */
  comesAfter?: string[];
  /** Files that the agent wrote or edited. `readFiles` also has those it only read. */
  changedFiles?: string[];
  /** For the main agent: it has a turn right now, instead of waiting for its agents. */
  isInTurn?: boolean;
  completionReport?: string;
  /** The engine has taken it out of the team: nobody can write to it or wake it. */
  hasLeft?: boolean;
  effort?: string;
  isCoordinator?: boolean;
  sessionId?: string;
  branch?: string;
  worktreePath?: string;
  outputTail?: string;
  canSalvage?: boolean;
  /** Whether the engine can wake/resume this member (live idle/waiting/paused/failed vs closed/removed). */
  canResume?: boolean;
}

export type SharedSwarmBoardKind =
  | "spawn"
  | "dm"
  | "broadcast"
  | "channel"
  | "report"
  | "subagent"
  | "lifecycle"
  | "file_touch"
  | "plan";

export interface SharedSwarmBoardMessage {
  id: string;
  from: string;
  to: string;
  text: string;
  tag: string;
  isOk?: boolean;
  kind?: SharedSwarmBoardKind;
  seq?: number;
  fromId?: string;
  toId?: string;
  tldr?: string;
  channel?: string;
  timestampMs?: number;
  /** Where the message was seen. Unset: the board of the engine. */
  source?: "board" | "push" | "turn";
}

/** A question that waits for the user before a tool may run. */
export interface SharedSwarmPermission {
  requestId: string;
  /** The chat that holds the question: the main chat, or that of the agent. */
  sessionId: string;
  toolName: string;
  /** What the agent wants to do. */
  description: string;
  /** The name of the agent that asks. Unset: the agent that has the chat. */
  agentName?: string;
  askedAtMs?: number;
}

export type SharedSwarmPermissionDecision = "allow_once" | "allow_always" | "deny";

export interface SharedSwarmConflict {
  id: string;
  file: string;
  agentIds: string[];
}

export interface SharedSwarmPlanScope {
  id: string;
  ownerRoute: string;
  description: string;
  statusTag: string;
  /** Parts of the plan that have to be done before this one, by id. */
  blockedBy?: string[];
}

export interface SharedSwarmPlanProposal {
  id: string;
  summary: string;
  proposedBy: string;
  status: "pending" | "approved" | "rejected";
  rationale?: string;
}

export interface SharedSwarmWorktree {
  id: string;
  label: string;
  branch: string;
  owner: string;
  file: string;
  additions: number;
  deletions: number;
  path?: string;
}

export interface SharedSwarmSummary {
  swarmId: string;
  title: string;
  memberCount: number;
  /** The chat that started the swarm. */
  mainSessionId?: string;
}

export interface SharedSwarmState {
  swarmId: string;
  title: string;
  planVersion: string;
  credits?: string;
  kvCachePct?: number;
  agents: SharedSwarmAgent[];
  messages: SharedSwarmBoardMessage[];
  planScopes: SharedSwarmPlanScope[];
  worktrees: SharedSwarmWorktree[];
  pendingProposals?: SharedSwarmPlanProposal[];
  conflicts?: SharedSwarmConflict[];
  available?: boolean;
  unavailableReason?: string;
  updatedAtMs?: number;
}

export type SharedSwarmTab = "board" | "agents" | "graph";

export interface SwarmTabOpenOptions {
  swarmId?: string;
  sessionId?: string;
  focusAgentId?: string;
  preserveFocus?: boolean;
  /** Optional turn-scoped subagent/swarm activity snapshot for instant hydration. */
  activity?: SwarmActivityModel;
}

export interface SharedSwarmModelOption {
  value: string;
  label: string;
}

export interface SharedSwarmSpawnInput {
  name: string;
  role: string;
  model: string;
  worktree: string;
  task: string;
  effort?: string;
  swarmId?: string;
}

export type SharedSwarmActionResult =
  | {
      ok: true;
      swarmId?: string;
      message?: string;
    }
  | {
      ok: false;
      error: string;
      fieldErrors?: Record<string, string[]>;
    };

export interface SharedSwarmCapabilities {
  canSpawn?: boolean;
  canPauseAll?: boolean;
  canStopAgent?: boolean;
  canSalvage?: boolean;
  canDm?: boolean;
  canBroadcast?: boolean;
  canDecidePlan?: boolean;
}

export type SharedSwarmTeamPresetId = "single" | "build-verify" | "fix-review";

export interface SharedSwarmPresetWorkerSpec {
  name: string;
  role: string;
  worktree: string;
  buildTask: (goal: string) => string;
  summary: string;
}

export interface SharedSwarmTeamPreset {
  id: SharedSwarmTeamPresetId;
  label: string;
  workers: SharedSwarmPresetWorkerSpec[];
}

export interface SharedSwarmStarterTemplate {
  id: string;
  title: string;
  subtitle: string;
  presetId: SharedSwarmTeamPresetId;
  goal: string;
  icon: "layers" | "wrench" | "shield";
}
