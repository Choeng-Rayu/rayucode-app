import { z } from "zod"

export const overnightRunStatusSchema = z.enum([
  "Running",
  "Cancelling",
  "Paused",
  "Completed",
  "Cancelled",
  "Failed",
])

export const automationPermissionModeSchema = z.enum([
  "Default",
  "Plan",
  "Auto-edit",
  "Full Manage",
])

export const overnightRunSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: overnightRunStatusSchema,
  host: z.string().min(1),
  repo: z.string().min(1).optional(),
  workingDir: z.string().min(1).optional(),
  maxAgents: z.string().min(1),
  duration: z.string().min(1),
  wakeTime: z.string().min(1),
  handoffTime: z.string().min(1),
  taskCardsCount: z.number().int().nonnegative(),
  validationsGreen: z.number().int().nonnegative(),
  eventLog: z.array(z.string()),
  reviewAvailable: z.boolean().optional(),
})

export const automationScheduleSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  modeBadge: automationPermissionModeSchema,
  cronSummary: z.string().min(1),
  repo: z.string().min(1),
  workingDir: z.string().optional(),
  description: z.string().min(1),
  enabled: z.boolean(),
  prompt: z.string().optional(),
  recurrenceKind: z.enum(["once", "cron", "interval"]).optional(),
  cronExpr: z.string().optional(),
  everyMinutes: z.number().int().positive().optional(),
  nextRunAt: z.string().nullable().optional(),
  lastRunAt: z.string().nullable().optional(),
  lastStatus: z.string().nullable().optional(),
  lastSessionId: z.string().nullable().optional(),
  lastError: z.string().nullable().optional(),
})

export const ambientApprovalItemSchema = z.object({
  id: z.string().min(1),
  toolName: z.string().min(1),
  summary: z.string().min(1),
  description: z.string().optional(),
  sessionId: z.string().nullable().optional(),
  requestedAt: z.string().nullable().optional(),
  riskLevel: z.string().nullable().optional(),
})

export const morningHandoffReportSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(["Completed", "Cancelled", "Failed"]),
  timestamp: z.string().min(1),
  testsSummary: z.string().min(1),
  credits: z.string().min(1),
  kvWarmPct: z.number().min(0).max(100),
  actionLabel: z.string().min(1),
  targetRoute: z.enum(["changes", "workspace"]),
})

export const automationsStateSchema = z.object({
  running: z.array(overnightRunSchema),
  schedules: z.array(automationScheduleSchema),
  reports: z.array(morningHandoffReportSchema),
  ambientEnabled: z.boolean().optional(),
  ambientApprovals: z.array(ambientApprovalItemSchema).optional(),
  available: z.boolean().optional(),
  unavailableReason: z.string().optional(),
})

export const OVERNIGHT_REPO_OPTIONS = ["Current workspace"] as const

export const OVERNIGHT_DURATION_OPTIONS = [
  { value: "2h", label: "2h focused" },
  { value: "4h", label: "4h evening" },
  { value: "8h", label: "8h overnight" },
] as const

export const OVERNIGHT_AGENT_CAP_OPTIONS = [
  { value: "2 agents", label: "max 2 agents" },
  { value: "4 agents", label: "max 4 agents" },
  { value: "6 agents", label: "max 6 agents" },
] as const

export const OVERNIGHT_PERMISSION_OPTIONS = [
  { value: "Auto-edit", label: "Auto-edit" },
  { value: "Plan (read-only)", label: "Plan (read-only)" },
  { value: "Full Manage", label: "Full Manage" },
] as const

export const OVERNIGHT_HANDOFF_TIME_OPTIONS = [
  "06:45 AM",
  "07:00 AM",
  "07:30 AM",
  "08:00 AM",
] as const

export const SCHEDULE_CRON_PRESETS = [
  { label: "Daily 09:00 UTC", expr: "0 9 * * *" },
  { label: "Weekdays 08:30 UTC", expr: "30 8 * * 1-5" },
  { label: "Every hour", expr: "0 * * * *" },
  { label: "Weekly Sun 18:00 UTC", expr: "0 18 * * 0" },
] as const

export const launchOvernightInputSchema = z.object({
  mission: z
    .string()
    .trim()
    .min(3, "Describe the overnight mission (at least 3 characters)"),
  repo: z.string().trim().min(1, "Select a target repository"),
  workingDir: z.string().trim().optional(),
  duration: z.enum([
    "2h",
    "4h",
    "8h",
    "2h focused",
    "4h evening",
    "8h overnight",
  ]),
  maxAgents: z.enum([
    "2 agents",
    "4 agents",
    "6 agents",
    "max 2 agents",
    "max 4 agents",
    "max 6 agents",
  ]),
})

export const createScheduleInputSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(2, "Enter a schedule title (at least 2 characters)"),
    prompt: z
      .string()
      .trim()
      .min(3, "Describe the task prompt (at least 3 characters)"),
    recurrenceKind: z.enum(["once", "cron", "interval"]),
    wakeInMinutes: z.number().int().min(1).max(43200).optional(),
    wakeAt: z.string().trim().optional(),
    cronExpr: z.string().trim().optional(),
    everyMinutes: z.number().int().min(1).max(43200).optional(),
    workingDir: z.string().trim().optional(),
    permissionMode: automationPermissionModeSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.recurrenceKind === "cron") {
      const expr = val.cronExpr?.trim() ?? ""
      if (!expr) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["cronExpr"],
          message: "Enter a 5-field UTC cron expression or preset",
        })
      }
    } else if (val.recurrenceKind === "interval") {
      if (!val.everyMinutes || val.everyMinutes < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["everyMinutes"],
          message: "Interval must be at least 1 minute",
        })
      }
    } else if (val.recurrenceKind === "once") {
      if ((!val.wakeInMinutes || val.wakeInMinutes < 1) && !val.wakeAt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["wakeInMinutes"],
          message: "Enter a delay in minutes (at least 1)",
        })
      }
    }
  })

export type ValidatedLaunchOvernightInput = z.infer<
  typeof launchOvernightInputSchema
>
