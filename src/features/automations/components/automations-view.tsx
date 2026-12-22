import * as React from "react"
import {
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  Network,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { EngineRecoveryButton } from "@/components/shell/EngineRecoveryButton"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ErrorState } from "@/components/ui/error-state"
import { AutomationsSkeleton } from "@/components/ui/page-skeletons"
import { Switch } from "@/components/ui/switch"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import {
  useAutomationsState,
  useDecideAmbientApproval,
  useDeleteSchedule,
  useOvernightRunActions,
  useRunScheduleNow,
  useToggleSchedule,
} from "../hooks/use-automations"
import type {
  AmbientApprovalItem,
  AutomationPermissionMode,
  AutomationSchedule,
  MorningHandoffReport,
  OvernightReviewResult,
  OvernightRun,
  OvernightRunStatus,
} from "../types"
import { CreateScheduleDialog } from "./create-schedule-dialog"
import { OvernightLauncher } from "./overnight-launcher"

export interface AutomationsViewProps {
  className?: string
}

function RunStatusPulse({ status }: { status: OvernightRunStatus }) {
  if (status === "Running") {
    return (
      <span
        className="relative inline-flex size-1.5 shrink-0 items-center justify-center"
        aria-hidden="true"
      >
        <span className="absolute -inset-[3px] animate-ping rounded-full border border-brand-bright opacity-60" />
        <span className="size-1.5 rounded-full bg-brand-bright" />
      </span>
    )
  }
  if (status === "Paused" || status === "Cancelling") {
    return (
      <span
        className="size-1.5 shrink-0 rounded-full bg-warn"
        aria-hidden="true"
      />
    )
  }
  if (status === "Cancelled" || status === "Failed") {
    return (
      <span
        className="size-1.5 shrink-0 rounded-full bg-danger"
        aria-hidden="true"
      />
    )
  }
  return (
    <span
      className="size-1.5 shrink-0 rounded-full bg-brand"
      aria-hidden="true"
    />
  )
}

function RunStatusBadge({ status }: { status: OvernightRunStatus }) {
  const toneClass =
    status === "Running" || status === "Completed"
      ? "bg-brand-soft text-brand-text border-transparent"
      : status === "Paused" || status === "Cancelling"
        ? "bg-warn-soft text-warn border-transparent"
        : "bg-danger-soft text-danger border-transparent"

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        toneClass
      )}
    >
      {status}
    </span>
  )
}

function PermissionModeBadge({ mode }: { mode: AutomationPermissionMode }) {
  const toneClass =
    mode === "Auto-edit"
      ? "bg-brand-soft text-brand-text border-transparent"
      : mode === "Full Manage"
        ? "bg-warn-soft text-warn border-transparent"
        : "border-hairline bg-raised text-body"

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        toneClass
      )}
    >
      {mode}
    </span>
  )
}

interface OvernightRunRowProps {
  run: OvernightRun
  expanded: boolean
  isCancelling: boolean
  isReviewing: boolean
  onToggleExpand: () => void
  onReview: () => void
  onCancel: () => void
}

function OvernightRunRow({
  run,
  expanded,
  isCancelling,
  isReviewing,
  onToggleExpand,
  onReview,
  onCancel,
}: OvernightRunRowProps) {
  const isTerminal =
    run.status === "Cancelled" ||
    run.status === "Completed" ||
    run.status === "Failed"
  const isCancellingState = run.status === "Cancelling"
  const logId = `ovn-log-${run.id}`

  return (
    <div
      data-testid={`overnight-run-${run.id}`}
      className="border-t border-hairline first:border-t-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 text-[13px]">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 font-medium text-ink">
            <RunStatusPulse status={run.status} />
            <span>{run.title}</span>
            <RunStatusBadge status={run.status} />
          </div>
          <div className="mt-1 text-xs text-muted-ink">
            run_id:{" "}
            <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
              {run.id}
            </code>{" "}
            ·{" "}
            <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
              {run.host}
            </code>
            {run.repo ? (
              <>
                {" "}
                ·{" "}
                <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
                  {run.repo}
                </code>
              </>
            ) : null}{" "}
            · {run.maxAgents} · {run.duration} · wakes{" "}
            <span className="tabular-nums">{run.wakeTime}</span> (handoff ready{" "}
            <span className="tabular-nums">{run.handoffTime}</span>) ·{" "}
            <span className="tabular-nums">{run.taskCardsCount}</span> task cards ·{" "}
            <span className="tabular-nums">{run.validationsGreen}</span>{" "}
            {run.validationsGreen === 1 ? "validation" : "validations"} green
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            aria-expanded={expanded}
            aria-controls={logId}
            data-testid={`toggle-event-log-${run.id}`}
            onClick={onToggleExpand}
          >
            Event log
            <ChevronDown
              className={cn(
                "size-3.5 text-muted-ink transition-transform duration-150",
                expanded && "rotate-180"
              )}
              aria-hidden="true"
            />
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isReviewing}
            data-testid={`review-run-${run.id}`}
            onClick={onReview}
          >
            <FileText className="size-3" aria-hidden="true" />
            Inspect review
          </Button>

          {!isTerminal ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isCancelling || isCancellingState}
              data-testid={`cancel-run-${run.id}`}
              onClick={onCancel}
            >
              <X className="size-3" aria-hidden="true" />
              {isCancellingState ? "Cancelling..." : "Cancel"}
            </Button>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div
          id={logId}
          data-testid={`event-log-drawer-${run.id}`}
          className="border-t border-hairline bg-inset px-4 py-3"
        >
          <pre className="m-0 overflow-x-auto font-mono text-[11.5px] leading-[1.6] text-body tabular-nums">
            {run.eventLog.join("\n")}
          </pre>
        </div>
      ) : null}
    </div>
  )
}

interface ScheduleRowProps {
  schedule: AutomationSchedule
  triggeredRecently: boolean
  isBusy: boolean
  onEdit: () => void
  onRunNow: () => void
  onToggle: () => void
  onDelete: () => void
  onOpenSession?: (sessionId: string) => void
}

function formatScheduleTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(ms))
  } catch {
    return iso
  }
}

function ScheduleStatusBadge({
  schedule,
  triggeredRecently,
}: {
  schedule: AutomationSchedule
  triggeredRecently: boolean
}) {
  const status = schedule.lastStatus?.toLowerCase() ?? ""
  if (triggeredRecently || status === "dispatched" || status === "running") {
    return (
      <span
        data-testid={`schedule-status-${schedule.id}`}
        className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[10.5px] font-medium text-brand-text"
      >
        <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
        {triggeredRecently ? "Queued now" : "Running"}
      </span>
    )
  }
  if (status === "failed") {
    return (
      <span
        data-testid={`schedule-status-${schedule.id}`}
        title={schedule.lastError ?? "Last scheduled run failed"}
        className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-[10.5px] font-medium text-danger"
      >
        <AlertCircle className="size-2.5" aria-hidden="true" />
        Failed
      </span>
    )
  }
  if (status === "completed") {
    return (
      <span
        data-testid={`schedule-status-${schedule.id}`}
        className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[10.5px] font-medium text-brand-text"
      >
        <CheckCircle2 className="size-2.5" aria-hidden="true" />
        Completed
      </span>
    )
  }
  if (!schedule.enabled) {
    return (
      <span
        data-testid={`schedule-status-${schedule.id}`}
        className="inline-flex items-center gap-1 rounded-full border border-hairline bg-inset px-2 py-0.5 text-[10.5px] font-medium text-muted-ink"
      >
        Paused
      </span>
    )
  }
  return null
}

function ScheduleRow({
  schedule,
  triggeredRecently,
  isBusy,
  onEdit,
  onRunNow,
  onToggle,
  onDelete,
  onOpenSession,
}: ScheduleRowProps) {
  const nextRunLabel = schedule.enabled
    ? formatScheduleTimestamp(schedule.nextRunAt)
    : null
  const lastRunLabel = formatScheduleTimestamp(schedule.lastRunAt)

  return (
    <div
      data-testid={`schedule-row-${schedule.id}`}
      className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 text-[13px]"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium text-ink">
          <span>{schedule.title}</span>
          <PermissionModeBadge mode={schedule.modeBadge} />
          <ScheduleStatusBadge
            schedule={schedule}
            triggeredRecently={triggeredRecently}
          />
        </div>
        <div className="mt-1 text-xs text-muted-ink">
          <span className="tabular-nums">{schedule.cronSummary}</span> ·{" "}
          <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
            {schedule.repo}
          </code>{" "}
          · {schedule.description}
        </div>
        {(nextRunLabel || lastRunLabel || schedule.lastError) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-ink tabular-nums">
            {nextRunLabel && (
              <span className="inline-flex items-center gap-1">
                <Clock className="size-3 text-faint" aria-hidden="true" />
                <span>Next: {nextRunLabel}</span>
              </span>
            )}
            {lastRunLabel && <span>Last run: {lastRunLabel}</span>}
            {schedule.lastError && (
              <span className="truncate text-danger" title={schedule.lastError}>
                Error: {schedule.lastError}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {schedule.lastSessionId && onOpenSession && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid={`open-schedule-run-${schedule.id}`}
            onClick={() => onOpenSession(schedule.lastSessionId!)}
          >
            <ExternalLink className="size-3" aria-hidden="true" />
            <span>Open run</span>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isBusy}
          data-testid={`trigger-schedule-${schedule.id}`}
          onClick={onRunNow}
        >
          Run now
        </Button>
        <Switch
          checked={schedule.enabled}
          disabled={isBusy}
          onCheckedChange={onToggle}
          aria-label={`Enable ${schedule.title}`}
          data-testid={`schedule-switch-${schedule.id}`}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={isBusy}
          aria-label={`Edit ${schedule.title}`}
          data-testid={`edit-schedule-${schedule.id}`}
          onClick={onEdit}
          className="text-muted-ink hover:text-ink"
        >
          <Pencil className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={isBusy}
          aria-label={`Delete ${schedule.title}`}
          data-testid={`delete-schedule-${schedule.id}`}
          onClick={onDelete}
          className="text-muted-ink hover:text-danger"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

function AmbientApprovalRow({
  item,
  isBusy,
  onDecide,
}: {
  item: AmbientApprovalItem
  isBusy: boolean
  onDecide: (allow: boolean) => void
}) {
  return (
    <div
      data-testid={`ambient-approval-${item.id}`}
      className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 text-[13px]"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium text-ink">
          <span className="inline-flex items-center rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn">
            {item.toolName}
          </span>
          <span className="truncate">{item.summary}</span>
        </div>
        {item.description ? (
          <div className="mt-1 text-xs text-muted-ink">{item.description}</div>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={isBusy}
          data-testid={`ambient-deny-${item.id}`}
          onClick={() => onDecide(false)}
        >
          <X className="size-3" aria-hidden="true" />
          Deny
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={isBusy}
          data-testid={`ambient-approve-${item.id}`}
          onClick={() => onDecide(true)}
        >
          <Check className="size-3" aria-hidden="true" />
          Approve
        </Button>
      </div>
    </div>
  )
}

function MorningReportRow({
  report,
  onAction,
}: {
  report: MorningHandoffReport
  onAction: (report: MorningHandoffReport) => void
}) {
  return (
    <div
      data-testid={`morning-report-${report.id}`}
      className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 text-[13px]"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 font-medium text-ink">
          <span>{report.title}</span>
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
              report.status === "Completed"
                ? "bg-brand-soft text-brand-text"
                : "bg-danger-soft text-danger"
            )}
          >
            {report.status}
          </span>
        </div>
        <div className="mt-1 text-xs text-muted-ink tabular-nums">
          {report.timestamp} · {report.testsSummary}
          {report.credits && report.credits !== "local"
            ? ` · ${report.credits}`
            : ""}
          {report.kvWarmPct > 0 ? ` · ${report.kvWarmPct}% KV warm` : ""}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="default"
          size="sm"
          data-testid={`report-action-${report.id}`}
          onClick={() => onAction(report)}
        >
          {report.actionLabel}
        </Button>
      </div>
    </div>
  )
}

export function AutomationsView({ className }: AutomationsViewProps) {
  const { data, isPending, isError, error, refetch } = useAutomationsState()
  const toggleScheduleMutation = useToggleSchedule()
  const runScheduleNowMutation = useRunScheduleNow()
  const deleteScheduleMutation = useDeleteSchedule()
  const decideApprovalMutation = useDecideAmbientApproval()
  const { cancelRun, isCancelling, reviewRun, isReviewing, loadLog } =
    useOvernightRunActions()

  const [launcherOpen, setLauncherOpen] = React.useState(false)
  const [scheduleDialogOpen, setScheduleDialogOpen] = React.useState(false)
  const [editingSchedule, setEditingSchedule] =
    React.useState<AutomationSchedule | null>(null)
  const [enablingAmbient, setEnablingAmbient] = React.useState(false)
  const [activeReview, setActiveReview] =
    React.useState<OvernightReviewResult | null>(null)
  const [expandedLogs, setExpandedLogs] = React.useState<Record<string, boolean>>(
    {}
  )
  const [loadedLogsByRunId, setLoadedLogsByRunId] = React.useState<
    Record<string, string[]>
  >({})
  const [triggeredSchedules, setTriggeredSchedules] = React.useState<
    Record<string, { baselineLastRunAt: string | null }>
  >({})
  const pollIntervalsRef = React.useRef<Set<number>>(new Set())

  React.useEffect(() => {
    const intervals = pollIntervalsRef.current
    return () => {
      for (const id of intervals) {
        window.clearInterval(id)
      }
      intervals.clear()
    }
  }, [])

  const setActiveRoute = useAppStore((s) => s.setActiveRoute)

  const handleToggleLog = (run: OvernightRun) => {
    const willExpand = !expandedLogs[run.id]
    setExpandedLogs((prev) => ({
      ...prev,
      [run.id]: willExpand,
    }))
    const hasPlaceholderOnly =
      run.eventLog.length === 0 ||
      (run.eventLog.length === 1 &&
        run.eventLog[0] === "Event log available on expand.")
    if (willExpand && hasPlaceholderOnly && !loadedLogsByRunId[run.id]) {
      void loadLog(run.id).then((res) => {
        if (res.ok && res.data.length > 0) {
          setLoadedLogsByRunId((prev) => ({ ...prev, [run.id]: res.data }))
        }
      })
    }
  }

  const handleEnableAmbient = async () => {
    setEnablingAmbient(true)
    try {
      const res = await ipcClient.harness.patchConfig({
        "ambient.enabled": true,
      })
      if (!res.ok) {
        toast.error(res.error ?? "Failed to enable ambient scheduler")
        return
      }
      toast.success("Enabled ambient scheduler in ~/.rayu/config.toml")
      void refetch()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to enable ambient scheduler"
      )
    } finally {
      setEnablingAmbient(false)
    }
  }

  const handleReviewRun = async (runId: string) => {
    const result = await reviewRun(runId)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    setActiveReview(result.data)
  }

  const handleCancelRun = async (run: OvernightRun) => {
    const result = await cancelRun(run.id)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.info(`Cancelled overnight run ${run.id}`)
  }

  const handleToggleSchedule = async (schedule: AutomationSchedule) => {
    const result = await toggleScheduleMutation.mutateAsync(schedule.id)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    const nextState = result.data.schedules.find((s) => s.id === schedule.id)
    toast.success(
      `${schedule.title} ${nextState?.enabled ? "enabled" : "paused"}`
    )
  }

  const handleTriggerScheduleNow = async (schedule: AutomationSchedule) => {
    const result = await runScheduleNowMutation.mutateAsync(schedule.id)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    const baselineLastRunAt = schedule.lastRunAt ?? null
    setTriggeredSchedules((prev) => ({
      ...prev,
      [schedule.id]: { baselineLastRunAt },
    }))
    toast.success(`Running "${schedule.title}" now`)
    if (import.meta.env?.MODE !== "test") {
      let ticks = 0
      const intervalId = window.setInterval(() => {
        ticks += 1
        void refetch().then((res) => {
          const updated = res.data?.schedules.find((s) => s.id === schedule.id)
          const finishedStatus = updated?.lastStatus?.toLowerCase()
          const completedNewRun =
            updated &&
            (finishedStatus === "completed" || finishedStatus === "failed") &&
            (updated.lastRunAt !== baselineLastRunAt || baselineLastRunAt === null)
          if (completedNewRun || ticks >= 12) {
            window.clearInterval(intervalId)
            pollIntervalsRef.current.delete(intervalId)
            setTriggeredSchedules((prev) => {
              const next = { ...prev }
              delete next[schedule.id]
              return next
            })
          }
        })
      }, 2500)
      pollIntervalsRef.current.add(intervalId)
    }
  }

  const handleDeleteSchedule = async (schedule: AutomationSchedule) => {
    const result = await deleteScheduleMutation.mutateAsync(schedule.id)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.info(`Removed schedule "${schedule.title}"`)
  }

  const handleDecideApproval = async (
    item: AmbientApprovalItem,
    allow: boolean
  ) => {
    const result = await decideApprovalMutation.mutateAsync({
      requestId: item.id,
      allow,
    })
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(
      allow
        ? `Approved ambient request (${item.toolName})`
        : `Denied ambient request (${item.toolName})`
    )
  }

  const handleReportAction = (report: MorningHandoffReport) => {
    if (report.actionLabel === "Inspect review") {
      void handleReviewRun(report.id)
      return
    }
    setActiveRoute(report.targetRoute)
  }

  if (isPending && !data) {
    return <AutomationsSkeleton />
  }

  if (isError && !data) {
    return (
      <div className="mx-auto w-full max-w-[940px] px-6 py-10">
        <ErrorState
          title="Unable to load Automations"
          description={
            error instanceof Error
              ? error.message
              : "Failed to fetch overnight manifest and recurring schedules."
          }
          onRetry={() => {
            void refetch()
          }}
        />
      </div>
    )
  }

  const running = data?.running ?? []
  const schedules = data?.schedules ?? []
  const reports = data?.reports ?? []
  const ambientApprovals = data?.ambientApprovals ?? []
  const scheduleBusy =
    toggleScheduleMutation.isPending ||
    runScheduleNowMutation.isPending ||
    deleteScheduleMutation.isPending

  return (
    <div
      data-testid="automations-view"
      className={cn("h-full w-full overflow-y-auto", className)}
    >
      <div className="mx-auto w-full max-w-[940px] px-5 pt-7 pb-16 md:px-11 md:pt-10.5">
        {/* Page Header */}
        <header className="flex flex-wrap items-start justify-between gap-5">
          <div>
            <h1 className="m-0 text-2xl font-semibold tracking-[-0.025em] text-ink">
              Automations
            </h1>
            <p className="mt-1.5 max-w-[62ch] text-[13px] text-muted-ink">
              Run unattended overnight missions (
              <code className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11.5px] text-body">
                rayucode-overnight-core
              </code>
              ) and recurring cron/interval schedules with structured handoff
              reviews.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => setActiveRoute("swarm")}
              data-testid="automations-live-swarm-btn"
            >
              <Network className="size-3.5" aria-hidden="true" />
              Live Swarm
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={data?.available === false}
              data-testid="new-schedule-btn"
              onClick={() => setScheduleDialogOpen(true)}
            >
              <CalendarClock className="size-3.5" aria-hidden="true" />
              New schedule
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={data?.available === false}
              aria-expanded={launcherOpen}
              aria-controls="overnight-launcher"
              data-testid="new-overnight-run-btn"
              onClick={() => setLauncherOpen((prev) => !prev)}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New overnight run
            </Button>
          </div>
        </header>

        {data?.available === false ? (
          <div
            data-testid="automations-unavailable-card"
            role="status"
            className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-hairline-strong bg-pane px-4 py-3 text-xs text-muted-ink"
          >
            <span>
              {data.unavailableReason ??
                "Overnight missions and recurring schedules are not enabled in this daemon build."}
            </span>
            <div className="flex flex-wrap gap-2">
              <EngineRecoveryButton onStarted={refetch} />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void refetch()}
              >
                Check again
              </Button>
            </div>
          </div>
        ) : null}

        {/* Inline Overnight Launcher */}
        <OvernightLauncher
          open={launcherOpen}
          onClose={() => setLauncherOpen(false)}
        />

        {/* Ambient Pending Approvals (rendered whenever pending) */}
        {ambientApprovals.length > 0 ? (
          <section
            id="ovn-ambient-approvals"
            data-testid="ambient-approvals-section"
            className="mt-7.5 border-t border-hairline pt-5.5"
          >
            <div className="mb-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldAlert
                  className="size-4 text-warn"
                  aria-hidden="true"
                />
                <h2 className="m-0 text-sm font-semibold tracking-[-0.015em] text-ink">
                  Ambient Pending Approvals
                </h2>
              </div>
              <span className="rounded-full bg-warn-soft px-2 py-0.5 font-mono text-[11px] font-medium text-warn tabular-nums">
                {ambientApprovals.length} pending
              </span>
            </div>

            <div className="rayu-card-bevel divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane">
              {ambientApprovals.map((item) => (
                <AmbientApprovalRow
                  key={item.id}
                  item={item}
                  isBusy={decideApprovalMutation.isPending}
                  onDecide={(allow) => {
                    void handleDecideApproval(item, allow)
                  }}
                />
              ))}
            </div>
          </section>
        ) : null}

        {/* Section 1: Running Overnight Manifest */}
        <section id="ovn-running" className="mt-7.5 border-t border-hairline pt-5.5">
          <div className="mb-3.5 flex items-center justify-between gap-3">
            <h2 className="m-0 text-sm font-semibold tracking-[-0.015em] text-ink">
              Running Now
            </h2>
            <span className="font-mono text-[11px] text-muted-ink tabular-nums">
              {running.length} active
            </span>
          </div>

          <div
            data-testid="ovn-running-list"
            className="rayu-card-bevel overflow-hidden rounded-[14px] border border-premium bg-pane"
          >
            {running.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-ink">
                No active overnight runs. Start a new overnight mission above.
              </div>
            ) : (
              running.map((run) => (
                <OvernightRunRow
                  key={run.id}
                  run={
                    loadedLogsByRunId[run.id]
                      ? { ...run, eventLog: loadedLogsByRunId[run.id] }
                      : run
                  }
                  expanded={Boolean(expandedLogs[run.id])}
                  isCancelling={isCancelling}
                  isReviewing={isReviewing}
                  onToggleExpand={() => handleToggleLog(run)}
                  onReview={() => {
                    void handleReviewRun(run.id)
                  }}
                  onCancel={() => {
                    void handleCancelRun(run)
                  }}
                />
              ))
            )}
          </div>
        </section>

        {/* Section 2: Recurring & Scheduled Tasks */}
        <section
          id="ovn-schedules"
          className="mt-7.5 border-t border-hairline pt-5.5"
        >
          <div className="mb-3.5 flex items-center justify-between gap-3">
            <h2 className="m-0 text-sm font-semibold tracking-[-0.015em] text-ink">
              Scheduled Tasks
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={data?.available === false}
              onClick={() => {
                setEditingSchedule(null)
                setScheduleDialogOpen(true)
              }}
            >
              <Plus className="size-3" aria-hidden="true" />
              Add schedule
            </Button>
          </div>

          {data?.ambientEnabled === false && data?.available !== false ? (
            <div
              data-testid="ambient-disabled-banner"
              role="status"
              className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-warn/35 bg-warn-soft px-3.5 py-2.5 text-xs text-warn"
            >
              <span>
                Scheduled tasks run automatically in standalone sessions.
                Autonomous background reflection (
                <code className="font-mono text-[11px]">
                  ambient.enabled = false
                </code>
                ) is currently off.
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={enablingAmbient}
                data-testid="enable-ambient-btn"
                onClick={() => {
                  void handleEnableAmbient()
                }}
              >
                {enablingAmbient ? "Enabling..." : "Enable ambient scheduler"}
              </Button>
            </div>
          ) : null}

          <div
            data-testid="ovn-schedules-list"
            className="rayu-card-bevel divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
          >
            {schedules.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-ink">
                No scheduled tasks configured yet. Click New schedule to create
                a cron, interval, or one-shot task.
              </div>
            ) : (
              schedules.map((schedule) => {
                const triggerInfo = triggeredSchedules[schedule.id]
                const statusLower = schedule.lastStatus?.toLowerCase() ?? ""
                const stillQueued =
                  Boolean(triggerInfo) &&
                  !(
                    (statusLower === "completed" || statusLower === "failed") &&
                    (schedule.lastRunAt !== triggerInfo.baselineLastRunAt ||
                      triggerInfo.baselineLastRunAt === null)
                  )
                return (
                  <ScheduleRow
                    key={schedule.id}
                    schedule={schedule}
                    triggeredRecently={stillQueued}
                    isBusy={scheduleBusy}
                    onEdit={() => {
                      setEditingSchedule(schedule)
                      setScheduleDialogOpen(true)
                    }}
                    onRunNow={() => {
                      void handleTriggerScheduleNow(schedule)
                    }}
                    onToggle={() => {
                      void handleToggleSchedule(schedule)
                    }}
                    onDelete={() => {
                      void handleDeleteSchedule(schedule)
                    }}
                    onOpenSession={(sessionId) => {
                      useAppStore.getState().setActiveSession(sessionId, schedule.title)
                      setActiveRoute("workspace")
                    }}
                  />
                )
              })
            )}
          </div>
        </section>

        {/* Section 3: Morning Handoff Reports */}
        <section
          id="ovn-reports"
          className="mt-7.5 border-t border-hairline pt-5.5"
        >
          <div className="mb-3.5 flex items-center justify-between gap-3">
            <h2 className="m-0 text-sm font-semibold tracking-[-0.015em] text-ink">
              Morning Handoff Reports
            </h2>
          </div>

          <div
            data-testid="ovn-reports-list"
            className="rayu-card-bevel divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
          >
            {reports.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-ink">
                Completed overnight handoff reports will appear here.
              </div>
            ) : (
              reports.map((report) => (
                <MorningReportRow
                  key={report.id}
                  report={report}
                  onAction={handleReportAction}
                />
              ))
            )}
          </div>
        </section>
      </div>

      <CreateScheduleDialog
        open={scheduleDialogOpen}
        onOpenChange={(nextOpen) => {
          setScheduleDialogOpen(nextOpen)
          if (!nextOpen) setEditingSchedule(null)
        }}
        editingSchedule={editingSchedule}
      />

      <Dialog
        open={Boolean(activeReview)}
        onOpenChange={(open) => {
          if (!open) setActiveReview(null)
        }}
      >
        <DialogContent
          data-testid="overnight-review-dialog"
          className="max-h-[80vh] max-w-[680px] overflow-y-auto border-premium bg-pane text-ink"
        >
          <DialogHeader>
            <DialogTitle className="font-mono text-sm font-semibold text-ink">
              Overnight Review · {activeReview?.runId}
            </DialogTitle>
            {activeReview?.path ? (
              <DialogDescription className="font-mono text-[11px] text-muted-ink">
                {activeReview.path}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          <pre className="m-0 whitespace-pre-wrap rounded-[10px] border border-hairline bg-inset p-3.5 font-mono text-xs leading-relaxed text-body">
            {activeReview?.markdown}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  )
}
