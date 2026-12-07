import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import { CalendarClock, Plus } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { useCreateSchedule, useUpdateSchedule } from "../hooks/use-automations"
import {
  createScheduleInputSchema,
  SCHEDULE_CRON_PRESETS,
} from "../schemas"
import type {
  AutomationPermissionMode,
  AutomationSchedule,
  CreateScheduleInput,
} from "../types"

export interface CreateScheduleDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editingSchedule?: AutomationSchedule | null
}

function shortWorkspaceLabel(pathLike: string): string {
  const cleaned = pathLike.replace(/[\\/]+$/, "")
  const parts = cleaned.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || cleaned
}

export function CreateScheduleDialog({
  open,
  onOpenChange,
  editingSchedule = null,
}: CreateScheduleDialogProps) {
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const createMutation = useCreateSchedule()
  const updateMutation = useUpdateSchedule()
  const isEditing = Boolean(editingSchedule)
  const isSaving = createMutation.isPending || updateMutation.isPending
  const recentQuery = useQuery({
    queryKey: ["workspace", "recent"],
    queryFn: () => ipcClient.workspace.listRecent(),
    enabled: open,
    staleTime: 30_000,
  })

  const workspaceOptions = React.useMemo(() => {
    const items: Array<{ value: string; label: string }> = []
    const seen = new Set<string>()
    const add = (p?: string | null, label?: string) => {
      const trimmed = p?.trim()
      if (!trimmed || seen.has(trimmed)) return
      seen.add(trimmed)
      items.push({ value: trimmed, label: label || shortWorkspaceLabel(trimmed) })
    }
    add(activeWorkspacePath)
    add(editingSchedule?.workingDir)
    for (const r of recentQuery.data ?? []) {
      add(r.path, r.name)
    }
    return items
  }, [activeWorkspacePath, editingSchedule?.workingDir, recentQuery.data])

  const [title, setTitle] = React.useState("")
  const [prompt, setPrompt] = React.useState("")
  const [recurrenceKind, setRecurrenceKind] = React.useState<
    "cron" | "interval" | "once"
  >("cron")
  const [cronExpr, setCronExpr] = React.useState("0 9 * * *")
  const [everyMinutes, setEveryMinutes] = React.useState("60")
  const [wakeInMinutes, setWakeInMinutes] = React.useState("30")
  const [workingDirOverride, setWorkingDirOverride] = React.useState<
    string | null
  >(null)
  const [permissionMode, setPermissionMode] =
    React.useState<AutomationPermissionMode>("Default")
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const formSyncKey = open ? (editingSchedule?.id ?? "__new__") : "__closed__"
  const [prevFormSyncKey, setPrevFormSyncKey] = React.useState(formSyncKey)
  if (formSyncKey !== prevFormSyncKey) {
    setPrevFormSyncKey(formSyncKey)
    if (open) {
      if (editingSchedule) {
        setTitle(editingSchedule.title)
        setPrompt(editingSchedule.prompt ?? editingSchedule.description)
        setRecurrenceKind(editingSchedule.recurrenceKind ?? "cron")
        setCronExpr(editingSchedule.cronExpr ?? "0 9 * * *")
        setEveryMinutes(String(editingSchedule.everyMinutes ?? 60))
        setWorkingDirOverride(editingSchedule.workingDir ?? "__ambient__")
        setPermissionMode(editingSchedule.modeBadge)
        setErrorMessage(null)
      } else {
        setTitle("")
        setPrompt("")
        setRecurrenceKind("cron")
        setCronExpr("0 9 * * *")
        setEveryMinutes("60")
        setWakeInMinutes("30")
        setWorkingDirOverride(null)
        setPermissionMode("Default")
        setErrorMessage(null)
      }
    }
  }

  const workingDir = workingDirOverride ?? activeWorkspacePath ?? "__ambient__"

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setErrorMessage(null)
      setWorkingDirOverride(null)
    }
    onOpenChange(nextOpen)
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const payload: CreateScheduleInput = {
      title,
      prompt,
      recurrenceKind,
      permissionMode,
      enabled: true,
      ...(workingDir && workingDir !== "__ambient__" ? { workingDir } : {}),
      ...(recurrenceKind === "cron" ? { cronExpr: cronExpr.trim() } : {}),
      ...(recurrenceKind === "interval"
        ? { everyMinutes: Number.parseInt(everyMinutes, 10) || 0 }
        : {}),
      ...(recurrenceKind === "once"
        ? { wakeInMinutes: Number.parseInt(wakeInMinutes, 10) || 0 }
        : {}),
    }

    const parsed = createScheduleInputSchema.safeParse(payload)
    if (!parsed.success) {
      setErrorMessage(
        parsed.error.issues[0]?.message ?? "Check schedule fields"
      )
      return
    }

    setErrorMessage(null)
    const result = editingSchedule
      ? await updateMutation.mutateAsync({
          scheduleId: editingSchedule.id,
          input: { ...parsed.data, enabled: editingSchedule.enabled },
        })
      : await createMutation.mutateAsync(parsed.data)
    if (!result.ok) {
      setErrorMessage(result.error)
      toast.error(result.error)
      return
    }

    toast.success(
      editingSchedule
        ? `Updated schedule "${parsed.data.title}"`
        : `Scheduled "${parsed.data.title}"`
    )
    setTitle("")
    setPrompt("")
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid="create-schedule-dialog"
        className="max-w-[500px] border-premium bg-pane text-ink"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-ink">
            <CalendarClock
              className="size-4 text-brand-text"
              aria-hidden="true"
            />
            {isEditing ? "Edit Scheduled Task" : "New Scheduled Task"}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-ink">
            Schedule a recurring cron/interval check or one-shot task in the
            local Rust ambient scheduler.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sch-title" className="text-xs font-medium text-body">
              Title
            </label>
            <input
              id="sch-title"
              data-testid="schedule-title-input"
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                if (errorMessage) setErrorMessage(null)
              }}
              placeholder="e.g. Daily PR & CI triage"
              className="w-full rounded-[10px] border border-premium bg-inset px-3 py-2 text-xs text-ink placeholder:text-faint focus:border-brand focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="sch-prompt" className="text-xs font-medium text-body">
              Prompt
            </label>
            <textarea
              id="sch-prompt"
              data-testid="schedule-prompt-input"
              rows={3}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value)
                if (errorMessage) setErrorMessage(null)
              }}
              placeholder="Describe what Rayu should check or run when this schedule fires..."
              className="w-full resize-none rounded-[10px] border border-premium bg-inset px-3 py-2 text-xs text-ink placeholder:text-faint focus:border-brand focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-body">Cadence</span>
            <div className="grid grid-cols-3 gap-1.5 rounded-[10px] border border-hairline bg-inset p-1">
              {(
                [
                  { id: "cron", label: "Cron (UTC)" },
                  { id: "interval", label: "Interval" },
                  { id: "once", label: "One-shot" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`schedule-kind-${tab.id}`}
                  onClick={() => setRecurrenceKind(tab.id)}
                  className={cn(
                    "cursor-pointer rounded-[8px] px-2.5 py-1.5 text-xs font-medium transition-colors",
                    recurrenceKind === tab.id
                      ? "bg-active text-ink shadow-bevel-surface"
                      : "text-muted-ink hover:text-ink"
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {recurrenceKind === "cron" ? (
              <div className="flex flex-col gap-2">
                <input
                  data-testid="schedule-cron-input"
                  type="text"
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="0 9 * * *"
                  aria-label="Cron expression"
                  className="w-full rounded-[10px] border border-premium bg-inset px-3 py-2 font-mono text-xs text-ink placeholder:text-faint focus:border-brand focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5">
                  {SCHEDULE_CRON_PRESETS.map((preset) => (
                    <button
                      key={preset.expr}
                      type="button"
                      onClick={() => setCronExpr(preset.expr)}
                      className={cn(
                        "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
                        cronExpr === preset.expr
                          ? "border-brand bg-brand-soft text-brand-text"
                          : "border-hairline bg-raised text-muted-ink hover:text-ink"
                      )}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-muted-ink">
                  Cron uses UTC ({Intl.DateTimeFormat().resolvedOptions().timeZone || "local"}{" "}
                  is{" "}
                  {(() => {
                    const offsetMins = -new Date().getTimezoneOffset()
                    const sign = offsetMins >= 0 ? "+" : "-"
                    const abs = Math.abs(offsetMins)
                    const h = Math.floor(abs / 60)
                    const m = abs % 60
                    return `UTC${sign}${h}${m > 0 ? `:${String(m).padStart(2, "0")}` : ""}`
                  })()}
                  ). Runs automatically in a standalone session.
                </p>
              </div>
            ) : recurrenceKind === "interval" ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-ink">Every</span>
                <input
                  data-testid="schedule-interval-input"
                  type="number"
                  min={1}
                  max={43200}
                  value={everyMinutes}
                  onChange={(e) => setEveryMinutes(e.target.value)}
                  aria-label="Interval minutes"
                  className="w-24 rounded-[10px] border border-premium bg-inset px-3 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-brand focus:outline-none"
                />
                <span className="text-xs text-muted-ink">minutes</span>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-ink">Run once in</span>
                <input
                  data-testid="schedule-once-input"
                  type="number"
                  min={1}
                  max={43200}
                  value={wakeInMinutes}
                  onChange={(e) => setWakeInMinutes(e.target.value)}
                  aria-label="Delay in minutes"
                  className="w-24 rounded-[10px] border border-premium bg-inset px-3 py-1.5 font-mono text-xs text-ink tabular-nums focus:border-brand focus:outline-none"
                />
                <span className="text-xs text-muted-ink">minutes</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-body">Workspace</span>
              <Select value={workingDir} onValueChange={setWorkingDirOverride}>
                <SelectTrigger size="sm" aria-label="Schedule workspace">
                  <SelectValue placeholder="Workspace" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="__ambient__">Global ambient</SelectItem>
                  {workspaceOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-body">Permissions</span>
              <Select
                value={permissionMode}
                onValueChange={(v) =>
                  setPermissionMode(v as AutomationPermissionMode)
                }
              >
                <SelectTrigger size="sm" aria-label="Schedule permission mode">
                  <SelectValue placeholder="Mode" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="Default">Default (Ask)</SelectItem>
                  <SelectItem value="Plan">Plan (read-only)</SelectItem>
                  <SelectItem value="Auto-edit">Auto-edit</SelectItem>
                  <SelectItem value="Full Manage">Full Manage</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {errorMessage ? (
            <p
              role="alert"
              data-testid="create-schedule-error"
              className="m-0 rounded-[9px] border border-danger/35 bg-danger-soft px-3 py-2 text-xs text-danger"
            >
              {errorMessage}
            </p>
          ) : null}

          <DialogFooter className="pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={isSaving}
              data-testid="create-schedule-submit-btn"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              {isSaving
                ? isEditing
                  ? "Saving..."
                  : "Creating..."
                : isEditing
                  ? "Save schedule"
                  : "Create schedule"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
