import { z } from "zod"

import { shellCommandStepSchema } from "@/features/execution-trace"

export const swarmAgentStateSchema = z.enum([
  "coordinating",
  "running",
  "completed",
  "paused",
  "stopped",
  "blocked",
  "failed",
  "not_started",
])

export const swarmToolIntentSchema = z.object({
  toolName: z.string(),
  intent: z.string(),
  status: z.enum(["running", "completed", "error"]),
  progress: z
    .object({
      current: z.number(),
      total: z.number(),
      unit: z.string().optional(),
    })
    .optional(),
})

export const swarmTodoItemSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  status: z.enum(["done", "now", "pending"]),
  toolIntents: z.array(swarmToolIntentSchema).optional(),
})

export const swarmAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.string().min(1),
  worktree: z.string().min(1),
  state: swarmAgentStateSchema,
  task: z.string(),
  model: z.string().min(1),
  todoLane: z.array(swarmTodoItemSchema),
  commands: z.array(shellCommandStepSchema),
  readFiles: z.array(z.string()).optional(),
  note: z.string().optional(),
  kind: z
    .enum(["coordinator", "worker", "subagent", "review", "judge"])
    .optional(),
  taskLabel: z.string().optional(),
  progress: z.object({ done: z.number(), total: z.number() }).optional(),
  parentId: z.string().optional(),
  prompt: z.string().optional(),
  livePhase: z.string().optional(),
  activeToolName: z.string().optional(),
  activeToolIntent: z.string().optional(),
  toolIntents: z.array(swarmToolIntentSchema).optional(),
  elapsedSecs: z.number().optional(),
  startedAtMs: z.number().optional(),
  outputTps: z.number().optional(),
  contextTokens: z.number().optional(),
  contextLimit: z.number().optional(),
  stalledSecs: z.number().optional(),
  pendingAttention: z.string().optional(),
  attentionKind: z
    .enum(["permission", "question", "stdin", "stalled", "failed"])
    .optional(),
  waitReason: z.string().optional(),
  waitsFor: z.array(z.string()).optional(),
  comesAfter: z.array(z.string()).optional(),
  changedFiles: z.array(z.string()).optional(),
  isInTurn: z.boolean().optional(),
  completionReport: z.string().optional(),
  effort: z.string().optional(),
  isCoordinator: z.boolean().optional(),
  sessionId: z.string().optional(),
  branch: z.string().optional(),
  worktreePath: z.string().optional(),
  outputTail: z.string().optional(),
  canSalvage: z.boolean().optional(),
  canResume: z.boolean().optional(),
})

export const swarmBoardMessageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  text: z.string(),
  tag: z.string(),
  isOk: z.boolean().optional(),
  kind: z
    .enum([
      "spawn",
      "dm",
      "broadcast",
      "channel",
      "report",
      "subagent",
      "lifecycle",
      "file_touch",
      "plan",
    ])
    .optional(),
  seq: z.number().optional(),
  fromId: z.string().optional(),
  toId: z.string().optional(),
  tldr: z.string().optional(),
  channel: z.string().optional(),
  timestampMs: z.number().optional(),
  source: z.enum(["board", "push", "turn"]).optional(),
})

export const swarmPlanProposalSchema = z.object({
  id: z.string().min(1),
  summary: z.string(),
  proposedBy: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  rationale: z.string().optional(),
})

export const swarmConflictSchema = z.object({
  id: z.string().min(1),
  file: z.string().min(1),
  agentIds: z.array(z.string()),
})

export const swarmPlanScopeSchema = z.object({
  id: z.string().min(1),
  ownerRoute: z.string().min(1),
  description: z.string(),
  statusTag: z.string(),
  blockedBy: z.array(z.string()).optional(),
})

export const swarmWorktreeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  branch: z.string().min(1),
  owner: z.string().min(1),
  file: z.string().min(1),
  path: z.string().optional(),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
})

export const swarmSummarySchema = z.object({
  swarmId: z.string().min(1),
  title: z.string().min(1),
  memberCount: z.number().int().min(0),
  mainSessionId: z.string().optional(),
})

export const swarmStateSchema = z.object({
  swarmId: z.string().min(1),
  title: z.string().min(1),
  planVersion: z.string().min(1),
  credits: z.string().optional(),
  kvCachePct: z.number().optional(),
  conflicts: z.array(swarmConflictSchema).optional(),
  pendingProposals: z.array(swarmPlanProposalSchema).optional(),
  swarms: z.array(swarmSummarySchema).optional(),
  agents: z.array(swarmAgentSchema),
  messages: z.array(swarmBoardMessageSchema),
  planScopes: z.array(swarmPlanScopeSchema),
  worktrees: z.array(swarmWorktreeSchema),
  available: z.boolean().optional(),
  unavailableReason: z.string().optional(),
  updatedAtMs: z.number().optional(),
})

export const spawnWorkerInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Worker name must be at least 2 characters")
    .max(32, "Worker name must be at most 32 characters")
    .regex(
      /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/,
      "Use letters, numbers, hyphens, or underscores only"
    ),
  role: z.string().trim().min(1).default("Worker"),
  effort: z.string().trim().optional(),
  model: z.string().trim().min(1, "Select a model"),
  worktree: z.string().trim().min(1, "Select a workspace worktree"),
  task: z
    .string()
    .trim()
    .min(4, "Describe the todo lane task (at least 4 characters)"),
  swarmId: z.string().trim().min(1).optional(),
})

export const toggleAgentStateInputSchema = z.object({
  agentId: z.string().trim().min(1, "Agent ID is required"),
})

export const sendDmInputSchema = z.object({
  agentId: z.string().trim().min(1, "Target agent is required"),
  message: z.string().trim().min(1, "Steering message cannot be empty"),
})
