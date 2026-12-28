export interface CoalesceableFrame {
  ev?: string
  session_id?: string
  turn_id?: string
  message_id?: string
  call_id?: string
  text?: string
  delta?: string
  seq?: number
  [key: string]: unknown
}

export interface HostDeltaCoalescerOptions {
  /** Coalescing window in milliseconds. Text that grows 25 times a second looks smooth. */
  windowMs?: number
}

interface PendingDelta<TFrame extends CoalesceableFrame> {
  key: string
  field: "text" | "delta"
  frame: TFrame
}

const TEXT_FIELD_DELTAS = new Set([
  "text_delta",
  "reasoning_delta",
  "thinking_delta",
])

function deltaMergeInfo(frame: CoalesceableFrame): {
  sessionId: string
  key: string
  field: "text" | "delta"
  chunk: string
} | null {
  const sessionId =
    typeof frame.session_id === "string" ? frame.session_id : ""
  if (!sessionId) return null
  const ev = typeof frame.ev === "string" ? frame.ev : ""
  if (!ev) return null
  const turnId = typeof frame.turn_id === "string" ? frame.turn_id : ""

  if (TEXT_FIELD_DELTAS.has(ev) && typeof frame.text === "string") {
    const messageId =
      typeof frame.message_id === "string" ? frame.message_id : ""
    return {
      sessionId,
      key: `${ev}\0${turnId}\0${messageId}`,
      field: "text",
      chunk: frame.text,
    }
  }
  if (ev === "tool_input_delta" && typeof frame.delta === "string") {
    const callId = typeof frame.call_id === "string" ? frame.call_id : ""
    return {
      sessionId,
      key: `${ev}\0${turnId}\0${callId}`,
      field: "delta",
      chunk: frame.delta,
    }
  }
  return null
}

/**
 * Leading + trailing coalescer for high-frequency streaming deltas (`text_delta`,
 * `reasoning_delta`, `thinking_delta`, `tool_input_delta`) at the host IPC
 * boundary (Electron Main and VS Code Extension Host).
 *
 * - Leading edge: the first delta in an idle window is emitted immediately (0 ms
 *   first-token latency) and opens a `windowMs` (40 ms) coalescing window.
 * - Trailing edge: subsequent same-key deltas arriving inside the window are
 *   merged and flushed once when the window elapses (capping IPC at 25 Hz).
 * - Ordering barrier: any non-delta event or key change for the same session
 *   synchronously flushes its pending delta before emitting the new frame.
 */
export class HostDeltaCoalescer<
  TFrame extends CoalesceableFrame = CoalesceableFrame,
> {
  private readonly windowMs: number
  private readonly emit: (frame: TFrame) => void
  private readonly pendingBySession = new Map<string, PendingDelta<TFrame>>()
  private readonly cooldownSessions = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    emit: (frame: TFrame) => void,
    options: HostDeltaCoalescerOptions = {}
  ) {
    this.emit = emit
    this.windowMs = Math.max(0, options.windowMs ?? 40)
  }

  push(frame: TFrame): void {
    if (this.disposed) return

    const info = deltaMergeInfo(frame)
    if (!info || this.windowMs === 0) {
      const sessionId =
        typeof frame.session_id === "string" ? frame.session_id : ""
      if (sessionId) {
        this.flushSession(sessionId)
        this.cooldownSessions.delete(sessionId)
      }
      this.emit(frame)
      return
    }

    const existing = this.pendingBySession.get(info.sessionId)
    if (existing && existing.key === info.key) {
      const prevChunk = String(existing.frame[existing.field] ?? "")
      existing.frame = {
        ...existing.frame,
        [existing.field]: prevChunk + info.chunk,
        ...(frame.seq !== undefined ? { seq: frame.seq } : {}),
      } as TFrame
      return
    }

    if (existing) {
      this.pendingBySession.delete(info.sessionId)
      this.emit(existing.frame)
    }

    // Leading edge: emit first delta immediately when session is not in a
    // coalescing window, then coalesce subsequent bursts over `windowMs`.
    if (!this.cooldownSessions.has(info.sessionId)) {
      this.cooldownSessions.add(info.sessionId)
      this.scheduleFlush()
      this.emit(frame)
      return
    }

    this.pendingBySession.set(info.sessionId, {
      key: info.key,
      field: info.field,
      frame: { ...frame } as TFrame,
    })
    this.scheduleFlush()
  }

  flushSession(sessionId: string): void {
    const existing = this.pendingBySession.get(sessionId)
    if (!existing) return
    this.pendingBySession.delete(sessionId)
    if (
      this.pendingBySession.size === 0 &&
      this.cooldownSessions.size === 0 &&
      this.timer !== null
    ) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.emit(existing.frame)
  }

  flushAll(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.cooldownSessions.clear()
    if (this.pendingBySession.size === 0) return
    const entries = Array.from(this.pendingBySession.values())
    this.pendingBySession.clear()
    for (const entry of entries) {
      this.emit(entry.frame)
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.cooldownSessions.clear()
    this.pendingBySession.clear()
  }

  private flushFromTimer(): void {
    this.timer = null
    if (this.pendingBySession.size === 0) {
      this.cooldownSessions.clear()
      return
    }
    const entries = Array.from(this.pendingBySession.entries())
    this.pendingBySession.clear()
    this.cooldownSessions.clear()
    for (const [sessionId, entry] of entries) {
      this.cooldownSessions.add(sessionId)
      this.emit(entry.frame)
    }
    if (!this.disposed && this.cooldownSessions.size > 0) {
      this.scheduleFlush()
    }
  }

  private scheduleFlush(): void {
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.flushFromTimer()
    }, this.windowMs)
    if (typeof this.timer === "object" && "unref" in this.timer) {
      this.timer.unref?.()
    }
  }
}
