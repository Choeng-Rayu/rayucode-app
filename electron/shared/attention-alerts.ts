/**
 * Decides when RayuCode should call the user back to a session they are not
 * looking at. Shared by Desktop (system notifications) and VS Code (toasts).
 *
 * Pure logic over harness frames: hosts decide whether the user is away and how
 * an alert is shown. Alert text never includes command text or file contents,
 * because it can appear on a lock screen.
 */

import { isAgentPermission } from "./agent-permissions.js"

export type AttentionAlertKind = "permission" | "question" | "failed" | "finished"

export interface AttentionAlert {
  kind: AttentionAlertKind
  sessionId: string
  title: string
  body: string
}

export interface AttentionFrame {
  ev?: unknown
  session_id?: unknown
  [key: string]: unknown
}

export interface AttentionTrackerOptions {
  onAlert: (alert: AttentionAlert) => void
  /** Grace period so requests the host answers by itself never alert. */
  requestDelayMs?: number
  /** Shorter turns finish without an alert. */
  finishedMinMs?: number
  now?: () => number
}

const DEFAULT_REQUEST_DELAY_MS = 800
const DEFAULT_FINISHED_MIN_MS = 30_000
/** Bounds the memory of answered request ids in a process that runs for weeks. */
const MAX_SEEN_REQUESTS = 500

const RUNNING_STATUSES = new Set([
  "running",
  "processing",
  "generating",
  "tool_running",
  "busy",
])
/** Stops the user asked for, which need no alert. */
const EXPECTED_STOPS = new Set([
  "completed",
  "interrupted",
  "user_cancel",
  "cancelled",
])

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export class AttentionTracker {
  private readonly onAlert: (alert: AttentionAlert) => void
  private readonly requestDelayMs: number
  private readonly finishedMinMs: number
  private readonly now: () => number
  private readonly turnStartedAt = new Map<string, number>()
  private readonly running = new Set<string>()
  private readonly pendingRequests = new Map<
    string,
    { sessionId: string; timer: ReturnType<typeof setTimeout>; ofAgent: boolean }
  >()
  private readonly seenRequests = new Set<string>()

  constructor(options: AttentionTrackerOptions) {
    this.onAlert = options.onAlert
    this.requestDelayMs = options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS
    this.finishedMinMs = options.finishedMinMs ?? DEFAULT_FINISHED_MIN_MS
    this.now = options.now ?? Date.now
  }

  /** Sessions with a turn in progress. */
  get runningCount(): number {
    return this.running.size
  }

  get runningSessionIds(): string[] {
    return [...this.running]
  }

  handleFrame(frame: AttentionFrame): void {
    const sessionId = text(frame.session_id)
    if (!sessionId) return

    switch (frame.ev) {
      case "message_accepted":
      case "turn_start":
        this.markRunning(sessionId)
        return
      case "soft_interrupt_injected":
        // A message sent while idle starts a turn of its own.
        if (frame.point === "turn_start") this.markRunning(sessionId)
        return
      case "session_status": {
        const status = text(frame.status).toLowerCase()
        if (RUNNING_STATUSES.has(status)) {
          this.markRunning(sessionId)
        } else if (status === "idle" || status === "cancelled") {
          // Keep the start time: `idle` can arrive just before `turn_done`.
          this.running.delete(sessionId)
        }
        return
      }
      case "permission_request":
        this.scheduleRequest(
          sessionId,
          text(frame.request_id),
          {
            kind: "permission",
            sessionId,
            title: "RayuCode needs your approval",
            body: `Waiting for permission to use ${text(frame.tool_name) || "a tool"}.`,
          },
          isAgentPermission({ description: text(frame.description) })
        )
        return
      case "question_request":
      case "ask_user_question":
        this.scheduleRequest(sessionId, text(frame.request_id), {
          kind: "question",
          sessionId,
          title: "RayuCode has a question",
          body: "The agent is waiting for your answer.",
        })
        return
      case "permission_resolved":
      case "question_closed":
        this.cancelRequests(sessionId, text(frame.request_id))
        return
      case "turn_done":
        this.endTurn(sessionId, "finished")
        return
      case "turn_aborted":
        this.endTurn(sessionId, null)
        return
      case "turn_stopped":
        this.endTurn(
          sessionId,
          EXPECTED_STOPS.has(text(frame.reason).toLowerCase()) ? null : "failed"
        )
        return
      case "error":
        // Errors with `reply_to` answer one request; they do not end the turn.
        if (frame.reply_to === undefined) this.endTurn(sessionId, "failed")
        return
      default:
        return
    }
  }

  /** Forget turns whose end can no longer be observed (engine disconnected). */
  reset(): void {
    for (const { timer } of this.pendingRequests.values()) clearTimeout(timer)
    this.pendingRequests.clear()
    this.turnStartedAt.clear()
    this.running.clear()
  }

  private markRunning(sessionId: string): void {
    if (!this.running.has(sessionId)) {
      this.running.add(sessionId)
      this.turnStartedAt.set(sessionId, this.now())
    }
  }

  private endTurn(sessionId: string, outcome: "finished" | "failed" | null): void {
    // Agents go on after the turn and still wait for their answers.
    this.cancelRequests(sessionId, "", { keepAgents: true })
    const startedAt = this.turnStartedAt.get(sessionId)
    this.running.delete(sessionId)
    this.turnStartedAt.delete(sessionId)
    // A failed turn sends both `error` and `turn_stopped`; only the first one
    // still has a start time, so it alerts once.
    if (startedAt === undefined || outcome === null) return
    if (outcome === "failed") {
      this.onAlert({
        kind: "failed",
        sessionId,
        title: "RayuCode stopped with an error",
        body: "The turn did not finish. Open the session to see why.",
      })
    } else if (this.now() - startedAt >= this.finishedMinMs) {
      this.onAlert({
        kind: "finished",
        sessionId,
        title: "RayuCode finished",
        body: "The agent is done and ready for your next message.",
      })
    }
  }

  private scheduleRequest(
    sessionId: string,
    requestId: string,
    alert: AttentionAlert,
    ofAgent = false
  ): void {
    if (!requestId) return
    const key = `${sessionId}\n${requestId}`
    // Pending requests are replayed on every re-attach; alert once per request.
    if (this.seenRequests.has(key)) return
    this.seenRequests.add(key)
    if (this.seenRequests.size > MAX_SEEN_REQUESTS) {
      const oldest = this.seenRequests.values().next().value
      if (oldest !== undefined) this.seenRequests.delete(oldest)
    }
    const timer = setTimeout(() => {
      this.pendingRequests.delete(key)
      this.onAlert(alert)
    }, this.requestDelayMs)
    this.pendingRequests.set(key, { sessionId, timer, ofAgent })
  }

  private cancelRequests(
    sessionId: string,
    requestId: string,
    options: { keepAgents?: boolean } = {}
  ): void {
    for (const [key, pending] of this.pendingRequests) {
      if (pending.sessionId !== sessionId) continue
      if (options.keepAgents && pending.ofAgent) continue
      if (requestId && key !== `${sessionId}\n${requestId}`) continue
      clearTimeout(pending.timer)
      this.pendingRequests.delete(key)
    }
  }
}
