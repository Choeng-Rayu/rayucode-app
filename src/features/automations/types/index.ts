export type OvernightRunStatus =
  | "Running"
  | "Cancelling"
  | "Paused"
  | "Completed"
  | "Cancelled"
  | "Failed"

export type AutomationPermissionMode =
  | "Default"
  | "Plan"
  | "Auto-edit"
  | "Full Manage"

export type MorningReportTargetRoute = "changes" | "workspace"

export interface OvernightRun {
  id: string
  title: string
  status: OvernightRunStatus
  host: string
  repo?: string
  workingDir?: string
  maxAgents: string
  duration: string
  wakeTime: string
  handoffTime: string
  taskCardsCount: number
  validationsGreen: number
  eventLog: string[]
  reviewAvailable?: boolean
}

export interface AutomationSchedule {
  id: string
  title: string
  modeBadge: AutomationPermissionMode
  cronSummary: string
  repo: string
  workingDir?: string
  description: string
  enabled: boolean
  prompt?: string
  recurrenceKind?: "once" | "cron" | "interval"
  cronExpr?: string
  everyMinutes?: number
  nextRunAt?: string | null
  lastRunAt?: string | null
  lastStatus?: string | null
  lastSessionId?: string | null
  lastError?: string | null
}

export interface AmbientApprovalItem {
  id: string
  toolName: string
  summary: string
  description?: string
  sessionId?: string | null
  requestedAt?: string | null
  riskLevel?: string | null
}

export interface MorningHandoffReport {
  id: string
  title: string
  status: "Completed" | "Cancelled" | "Failed"
  timestamp: string
  testsSummary: string
  credits: string
  kvWarmPct: number
  actionLabel: string
  targetRoute: MorningReportTargetRoute
}

export interface AutomationsState {
  running: OvernightRun[]
  schedules: AutomationSchedule[]
  reports: MorningHandoffReport[]
  ambientEnabled?: boolean
  ambientApprovals?: AmbientApprovalItem[]
  available?: boolean
  unavailableReason?: string
}

export interface LaunchOvernightInput {
  mission: string
  repo: string
  workingDir?: string
  duration: string
  maxAgents: string
}

export interface CreateScheduleInput {
  title: string
  prompt: string
  recurrenceKind: "once" | "cron" | "interval"
  wakeInMinutes?: number
  wakeAt?: string
  cronExpr?: string
  everyMinutes?: number
  workingDir?: string
  permissionMode?: AutomationPermissionMode
  enabled?: boolean
}

export interface OvernightReviewResult {
  runId: string
  markdown: string
  html?: string
  path?: string
}
