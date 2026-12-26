export type AgentRoleId = "swarm" | "review" | "judge" | "memory" | "ambient"

export interface AgentProfileItem {
  name: string
  model: string
  description: string
  effort: string | null
  scope: "global" | "session"
}

export interface AgentsRouteOption {
  id: string
  label: string
  provider: string
  model: string
  modelSpec: string
  available: boolean
}

export interface AgentsState {
  sessionId: string | null
  subagentModel: string | null
  subagentSessionOverride?: string | null
  providerDefaultSubagentModel?: string | null
  subagentEffort?: string | null
  globalSubagentEffort?: string | null
  supportsSubagentEffort?: boolean
  inheritModel: string | null
  defaults: Record<AgentRoleId, string | null>
  overrides: Record<AgentRoleId, string | null>
  effective: Record<AgentRoleId, string | null>
  profiles: AgentProfileItem[]
  globalProfiles: AgentProfileItem[]
  sessionProfiles: AgentProfileItem[]
  swarmAllowlist: string[]
  models: string[]
  routes: AgentsRouteOption[]
  configPath: string
  daemonConnected: boolean
  daemonError: string | null
}
