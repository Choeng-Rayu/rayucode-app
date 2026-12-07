import { queryOptions } from "@tanstack/react-query"

import { err, ok, type ActionResult } from "@/lib/action-result"
import { ipcClient } from "@/lib/ipc-client"

import {
  automationsStateSchema,
  createScheduleInputSchema,
  launchOvernightInputSchema,
} from "../schemas"
import type {
  AutomationsState,
  CreateScheduleInput,
  LaunchOvernightInput,
  OvernightReviewResult,
} from "../types"

export const automationsQueryKeys = {
  all: ["automations"] as const,
  state: () => [...automationsQueryKeys.all, "state"] as const,
}

export async function fetchAutomationsState(): Promise<AutomationsState> {
  const raw = await ipcClient.automations.getState()
  return automationsStateSchema.parse(raw)
}

export function automationsQueryOptions() {
  return queryOptions({
    queryKey: automationsQueryKeys.state(),
    queryFn: fetchAutomationsState,
    staleTime: 15_000,
  })
}

export async function launchOvernightMission(
  input: LaunchOvernightInput
): Promise<ActionResult<AutomationsState>> {
  const parsed = launchOvernightInputSchema.safeParse(input)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form")
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message]
    }
    return err(firstIssue?.message ?? "Invalid overnight mission input", fieldErrors)
  }

  try {
    const raw = await ipcClient.automations.launchOvernight({
      mission: parsed.data.mission,
      duration: parsed.data.duration,
      maxAgents: parsed.data.maxAgents,
      ...(parsed.data.repo ? { repo: parsed.data.repo } : {}),
      ...(parsed.data.workingDir ? { workingDir: parsed.data.workingDir } : {}),
    })
    const validated = automationsStateSchema.parse(raw)

    // Preserve selected repository label on the newly launched head run when backend omits it
    const [headRun, ...restRuns] = validated.running
    if (headRun && headRun.title === parsed.data.mission && !headRun.repo) {
      return ok({
        ...validated,
        running: [{ ...headRun, repo: parsed.data.repo }, ...restRuns],
      })
    }

    return ok(validated)
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to launch overnight mission"
    return err(message)
  }
}

export async function cancelOvernightMission(
  runId: string
): Promise<ActionResult<AutomationsState>> {
  try {
    const raw = await ipcClient.automations.cancelOvernight(runId)
    return ok(automationsStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to cancel overnight run"
    )
  }
}

export async function fetchOvernightRunLog(
  runId: string
): Promise<ActionResult<string[]>> {
  try {
    const lines = await ipcClient.automations.getOvernightLog(runId)
    return ok(lines)
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to load overnight log"
    )
  }
}

export async function inspectOvernightReview(
  runId: string
): Promise<ActionResult<OvernightReviewResult>> {
  try {
    const review = await ipcClient.automations.reviewOvernight(runId)
    return ok(review)
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to load overnight review"
    )
  }
}

export async function createAutomationSchedule(
  input: CreateScheduleInput
): Promise<ActionResult<AutomationsState>> {
  const parsed = createScheduleInputSchema.safeParse(input)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form")
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message]
    }
    return err(firstIssue?.message ?? "Invalid schedule configuration", fieldErrors)
  }

  try {
    const raw = await ipcClient.automations.createSchedule(parsed.data)
    return ok(automationsStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to create schedule"
    )
  }
}

export async function updateAutomationSchedule(
  scheduleId: string,
  input: CreateScheduleInput
): Promise<ActionResult<AutomationsState>> {
  const parsed = createScheduleInputSchema.safeParse(input)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "form")
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message]
    }
    return err(firstIssue?.message ?? "Invalid schedule configuration", fieldErrors)
  }

  try {
    const raw = await ipcClient.automations.updateSchedule(scheduleId, parsed.data)
    return ok(automationsStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to update schedule"
    )
  }
}

export async function toggleAutomationSchedule(
  scheduleId: string
): Promise<ActionResult<AutomationsState>> {
  try {
    const raw = await ipcClient.automations.toggleSchedule(scheduleId)
    const validated = automationsStateSchema.parse(raw)
    return ok(validated)
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to toggle schedule"
    return err(message)
  }
}

export async function runAutomationScheduleNow(
  scheduleId: string
): Promise<ActionResult<AutomationsState>> {
  try {
    const raw = await ipcClient.automations.runScheduleNow(scheduleId)
    return ok(automationsStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to run schedule now"
    )
  }
}

export async function deleteAutomationSchedule(
  scheduleId: string
): Promise<ActionResult<AutomationsState>> {
  try {
    const raw = await ipcClient.automations.deleteSchedule(scheduleId)
    return ok(automationsStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error ? error.message : "Failed to delete schedule"
    )
  }
}

export async function resolveAmbientApproval(
  requestId: string,
  allow: boolean
): Promise<ActionResult<AutomationsState>> {
  try {
    const raw = await ipcClient.automations.decideAmbientApproval(
      requestId,
      allow
    )
    return ok(automationsStateSchema.parse(raw))
  } catch (error) {
    return err(
      error instanceof Error
        ? error.message
        : "Failed to resolve ambient approval"
    )
  }
}
