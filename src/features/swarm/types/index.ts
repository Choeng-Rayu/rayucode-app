import type {
  SwarmAgent,
  SwarmBoardMessage,
  SwarmPlanScope,
  SwarmState,
  SwarmWorktree,
} from "@/lib/ipc-client"

export type {
  SwarmAgent,
  SwarmBoardMessage,
  SwarmPlanScope,
  SwarmState,
  SwarmWorktree,
}

export type SwarmAgentState = SwarmAgent["state"]
export type SwarmTodoItem = SwarmAgent["todoLane"][number]
export type SwarmTodoStatus = SwarmTodoItem["status"]

export interface SpawnWorkerInput {
  name: string
  role: string
  model: string
  worktree: string
  task: string
  effort?: string
  swarmId?: string
}

export interface SendDmInput {
  agentId: string
  message: string
}
