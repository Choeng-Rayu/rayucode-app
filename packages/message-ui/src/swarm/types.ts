import type { SwarmActivityModel } from "@rayu-dev/rayucode-session-core/client";
import type { MessageShellCommandStep } from "../types";

export type SharedSwarmAgentState =
  | "coordinating"
  | "running"
  | "completed"
  | "paused"
  | "stopped"
  | "blocked"
  | "failed";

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

export interface SharedSwarmAgent {
  id: string;
  name: string;
  role: string;
  worktree: string;
  state: SharedSwarmAgentState;
  task: string;
  model: string;
  laneProgressLabel: string;
  duration: string;
  reportsTo?: string;
  todoLane: SharedSwarmTodoItem[];
  commands: MessageShellCommandStep[];
  readFiles?: string[];
  note?: string;
  /** Optional host enrichments (rendered cleanly when provided). */
  kind?: SharedSwarmAgentKind;
  parentId?: string;
  prompt?: string;
  livePhase?: string;
  activeToolName?: string;
  activeToolIntent?: string;
  toolIntents?: SharedSwarmToolIntent[];
  elapsedSecs?: number;
  startedAtMs?: number;
  outputTokens?: number;
  outputTps?: number;
  contextTokens?: number;
  contextLimit?: number;
  stalledSecs?: number;
  pendingAttention?: string;
  waitReason?: string;
  completionReport?: string;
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
  time: string;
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
}

export interface SharedSwarmConflict {
  id: string;
  file: string;
  agentIds: string[];
  agentNames: string[];
}

export interface SharedSwarmPlanScope {
  id: string;
  scopeLabel: string;
  ownerRoute: string;
  description: string;
  statusTag: string;
  isOk?: boolean;
}

export interface SharedSwarmPlanProposal {
  id: string;
  summary: string;
  proposedBy: string;
  status: "pending" | "approved" | "rejected";
  createdAt?: string;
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
  conflictCount?: number;
  available?: boolean;
  unavailableReason?: string;
  updatedAtMs?: number;
}

export type SharedSwarmViewMode = "virtual" | "roster";

export interface SwarmTabOpenOptions {
  swarmId?: string;
  sessionId?: string;
  focusAgentId?: string;
  preserveFocus?: boolean;
  /** Optional turn-scoped subagent/swarm activity snapshot for instant hydration. */
  activity?: SwarmActivityModel;
}

export type SharedSwarmLedgerTab = "board" | "plan" | "worktrees";
export type SharedSwarmCompactPanel =
  | "roster"
  | "inspector"
  | "board"
  | "plan"
  | "worktrees";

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

export interface SharedSwarmTelemetry {
  totalAgents: number;
  runningCount: number;
  completedCount: number;
  rootCount: number;
  stoppedCount: number;
  pausedCount: number;
  blockedCount: number;
  failedCount: number;
  worktreeCount: number;
  conflictCount: number;
  wakeableCount: number;
  allWorkersPaused: boolean;
  planLabel: string;
  planVersionShort: string;
  pendingProposalCount: number;
}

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
  workerCountLabel: string;
  description: string;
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
