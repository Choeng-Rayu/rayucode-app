import { isAgentPermission } from "./shared/agent-permissions.js"

export interface EngineFrame {
  ev?: unknown
  session_id?: unknown
  [key: string]: unknown
}

interface RunningTurn {
  frames: EngineFrame[]
  size: number
  /** Too long to keep. A new window then only learns that the chat is working. */
  dropped: boolean
}

const RUNNING = new Set(["running", "processing", "busy", "generating", "tool_running"])

/** Events that only happen while a turn is running. */
const OF_A_TURN = new Set([
  "message_accepted",
  "turn_start",
  "peer_user_message",
  "text_delta",
  "reasoning_delta",
  "thinking_delta",
  "tool_start",
  "tool_input_delta",
  "tool_exec",
  "tool_call",
])

/** Only the last one of these counts. */
const LAST_ONLY = new Set([
  "connection_phase",
  "token_usage",
  "model_info",
  "runtime_info",
  "permission_mode_changed",
  "side_panel_state",
  "applet_state",
  "todo_state",
  "file_changes_state",
])

/** The pages keep the agents of this many chats too. */
const MAX_SWARMS = 6
const MAX_TURN_FRAMES = 6_000
const MAX_TURN_SIZE = 8_000_000

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")

/**
 * The engine says everything once, to all windows that are open. A window that
 * opens while chats are working gets this first: the running turns from their
 * start, the questions that wait for an answer, and the agents.
 */
export class WindowCatchUp {
  private readonly turns = new Map<string, RunningTurn>()
  private readonly requests = new Map<string, EngineFrame>()
  private readonly swarms = new Map<string, EngineFrame>()

  /** Call for every event that the windows get. */
  record(frame: EngineFrame): void {
    const sessionId = text(frame.session_id)
    const ev = text(frame.ev)
    if (!sessionId || !ev) return

    if (ev === "swarm_status") {
      this.swarms.delete(sessionId)
      this.swarms.set(sessionId, frame)
      if (this.swarms.size > MAX_SWARMS) {
        this.swarms.delete(this.swarms.keys().next().value!)
      }
      return
    }

    const requestKey = `${sessionId}\n${text(frame.request_id)}`
    if (ev === "permission_request" || ev === "question_request" || ev === "ask_user_question") {
      this.requests.set(requestKey, frame)
      return
    }
    if (ev === "permission_resolved" || ev === "question_closed") {
      this.requests.delete(requestKey)
      return
    }

    const status = ev === "session_status" ? text(frame.status).toLowerCase() : ""
    if (
      ev === "turn_done" ||
      ev === "turn_stopped" ||
      ev === "turn_aborted" ||
      // An error with `reply_to` answers one request. The turn goes on.
      (ev === "error" && frame.reply_to === undefined && frame.non_turn !== true) ||
      status === "idle" ||
      status === "cancelled"
    ) {
      this.endTurn(sessionId)
      return
    }

    if (ev === "error") return

    let turn = this.turns.get(sessionId)
    if (!turn) {
      if (!OF_A_TURN.has(ev) && !RUNNING.has(status)) return
      turn = { frames: [], size: 0, dropped: false }
      this.turns.set(sessionId, turn)
    }
    if (ev === "peer_user_message") {
      // A message into a running turn. What came before it is in the history now.
      turn.frames = turn.frames.filter((earlier) => LAST_ONLY.has(text(earlier.ev)))
      turn.size = 0
      turn.dropped = false
    }
    // `frames` says itself that the chat is working.
    if (!turn.dropped && ev !== "session_status") this.append(turn, ev, frame)
  }

  /** What a window has to hear that opens now, in the right order. */
  frames(): EngineFrame[] {
    return [
      ...this.swarms.values(),
      ...[...this.turns].flatMap(([session_id, turn]) => [
        { v: 1, ev: "session_status", session_id, status: "running" },
        ...turn.frames,
      ]),
      ...this.requests.values(),
    ]
  }

  /** The connection to the engine is gone, and with it all running turns. */
  clear(): void {
    this.turns.clear()
    this.requests.clear()
    this.swarms.clear()
  }

  private endTurn(sessionId: string): void {
    this.turns.delete(sessionId)
    for (const [key, request] of this.requests) {
      // The question of an agent stays: it goes on after the turn of its main chat.
      const isOfAgent = isAgentPermission({ description: text(request.description) })
      if (text(request.session_id) === sessionId && !isOfAgent) this.requests.delete(key)
    }
  }

  private append(turn: RunningTurn, ev: string, frame: EngineFrame): void {
    const field = typeof frame.text === "string" ? "text" : "delta"
    const added = frame[field]
    if (typeof added === "string") turn.size += added.length

    const last = turn.frames[turn.frames.length - 1]
    const continues =
      ev.endsWith("_delta") &&
      last?.ev === ev &&
      typeof added === "string" &&
      typeof last[field] === "string" &&
      last.message_id === frame.message_id &&
      last.call_id === frame.call_id
    if (continues) {
      turn.frames[turn.frames.length - 1] = { ...frame, [field]: `${last[field]}${added}` }
    } else {
      if (LAST_ONLY.has(ev)) turn.frames = turn.frames.filter((earlier) => earlier.ev !== ev)
      turn.frames.push(frame)
    }

    if (turn.frames.length > MAX_TURN_FRAMES || turn.size > MAX_TURN_SIZE) {
      turn.dropped = true
      turn.frames = []
    }
  }
}
