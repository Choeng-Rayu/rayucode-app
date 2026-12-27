import type { HistoryMessage, ImageAttachment } from "@rayu-dev/rayucode-sdk"

import { isDisconnected, isUnreachable, runAgainWhenBack } from "./reconnect.js"

/** What the pool of connections says when one closes during a turn. */
export const CONNECTION_LOST = "Connection to Rayu daemon lost."

/** Goes to the model only. The message of the user is in the chat already. */
export const ANSWER_NOW =
  "RayuCode was restarted before the last message of the user could be answered. Answer it now, and do not mention the restart."

/** The model writes or thinks. Nothing has been done yet. */
const WORDS = new Set(["reasoning_delta", "reasoning_done", "text_delta", "text_done", "text_replace"])

/** The agent begins to use a tool. */
const TOOLS = new Set(["tool_call", "tool_input_delta", "tool_start"])

const ENDS = new Set(["error", "turn_aborted", "turn_done", "turn_stopped"])

/** Events that say nothing about an answer. Any other one means that the agent acts. */
const QUIET = new Set([
  "applet_state",
  "attached",
  "background_progress",
  "capabilities",
  "config_changed",
  "connection_phase",
  "context_cap_changed",
  "credential_updated",
  "file_changes_state",
  "history",
  "kv_cache_miss",
  "message_accepted",
  "model_fallback",
  "model_info",
  "models",
  "ok",
  "permission_mode_changed",
  "pong",
  "rayu_credits",
  "runtime_info",
  "session_renamed",
  "session_status",
  "side_panel_state",
  "swarm_status",
  "todo_state",
  "token_usage",
  "turn_start",
])

/** An update of the engine ends the turns, and closes the connections two seconds later. */
const JUST_ENDED_MS = 10_000

export interface SentMessage {
  text: string
  images?: ImageAttachment[]
}

/** What the user adds while the agent works. The engine keeps it until the next step. */
export interface Steer extends SentMessage {
  clientId?: string
  urgent?: boolean
}

type HistoryRow = Pick<HistoryMessage, "role" | "content" | "visibility" | "response_stats">

/** What this needs from a connection to the engine. */
interface EngineConnection {
  getHistory(sessionId: string): Promise<HistoryRow[]>
  sendMessageWithReminder(
    sessionId: string,
    text: string,
    images: ImageAttachment[],
    reminder: string | undefined,
    options: { waitForAccept: true }
  ): Promise<void>
  softInterruptWithId(
    sessionId: string,
    text: string,
    options: Omit<Steer, "text">
  ): Promise<void>
  cancelSoftInterruptsById(sessionId: string, ids: string[]): Promise<unknown>
}

/** For the page, as if the engine had sent them. */
export type RecoveryFrame = { session_id: string } & (
  | { ev: "turn_done" }
  | { ev: "text_delta" | "text_replace"; text: string }
  | { ev: "turn_stopped"; reason: "failure"; message: string }
)

export interface TurnRecoveryHost {
  /** Connects again, waiting in line for that, and opens the chat. */
  attach: (sessionId: string) => Promise<EngineConnection>
  isWorking: (sessionId: string) => boolean
  markWorking: (sessionId: string, isWorking: boolean) => void
  show: (frame: RecoveryFrame) => void
}

interface Frame {
  client_ids?: unknown
  code?: unknown
  continuation_message?: unknown
  display_role?: unknown
  ev?: unknown
  message?: unknown
  reply_to?: unknown
}

interface Turn {
  /** Only if it was sent from here, and is still the last one of the user. */
  message?: SentMessage
  /** How many messages of the user the chat had before this one. */
  messagesBefore: number
  hasArrived: boolean
  steers: { steer: Steer; isInEngine: boolean }[]
  progress: "none" | "words" | "acted"
  /** The app itself has asked the engine to go on. */
  isAskedAgain: boolean
  isSecondTry: boolean
  isStopped: boolean
  endedAt?: number
  /** After an update of the engine: what the model has to hear to go on. */
  continuation?: string
  recovery?: Promise<void>
}

const newTurn = (): Turn => ({
  messagesBefore: 0,
  hasArrived: true,
  steers: [],
  progress: "none",
  isAskedAgain: false,
  isSecondTry: false,
  isStopped: false,
})

/**
 * Keeps an eye on the current turn of every chat. If the connection breaks, the
 * app connects again by itself and finds out what has become of the turn:
 *
 * - The engine still works on it, or has finished it: the chat just goes on.
 * - The engine was updated in the middle: it says how to continue.
 * - The message is lost, or the agent had done nothing but write: it is asked
 *   once more.
 * - Once the agent has acted, only the user decides.
 *
 * Whatever the user has written goes along: nothing of it may get lost.
 */
export class TurnRecovery {
  private readonly turns = new Map<string, Turn>()
  private readonly messageCounts = new Map<string, number>()

  constructor(private readonly host: TurnRecoveryHost) {}

  /** The app has read a chat. */
  read(sessionId: string, history: readonly HistoryRow[]): void {
    this.messageCounts.set(sessionId, history.filter(isMessageOfUser).length)
  }

  /**
   * A message is about to be sent. Returns a note that has to go with it, if an
   * update of the engine has cut off the turn before and nobody has continued it.
   */
  sent(sessionId: string, message: SentMessage): string | undefined {
    const note = this.turns.get(sessionId)?.continuation
    const messagesBefore = this.messageCounts.get(sessionId) ?? 0
    this.messageCounts.set(sessionId, messagesBefore + 1)
    this.turns.set(sessionId, { ...newTurn(), message, messagesBefore, hasArrived: false })
    return note
  }

  /** The user adds something while the agent works. `send` hands it to the engine. */
  async steer(sessionId: string, steer: Steer, send: () => Promise<unknown>): Promise<void> {
    const turn = this.turns.get(sessionId)
    const entry = { steer, isInEngine: false }
    turn?.steers.push(entry)
    try {
      await send()
      entry.isInEngine = true
    } catch (error) {
      // The connection broke on the way: it goes along when the chat is back.
      if (turn && isDisconnected(error) && turn.endedAt === undefined && this.isWanted(sessionId, turn)) return
      if (turn) turn.steers = turn.steers.filter((other) => other !== entry)
      throw error
    }
  }

  /** The user takes back what he has added: one, or all of it. */
  unsteer(sessionId: string, clientId?: string): void {
    const turn = this.turns.get(sessionId)
    if (!turn) return
    turn.steers = turn.steers.filter(
      ({ steer }) => clientId !== undefined && steer.clientId !== clientId
    )
  }

  /** The user has stopped the chat: nobody wants this answer any more. */
  stopped(sessionId: string): void {
    const turn = this.turns.get(sessionId)
    if (turn) turn.isStopped = true
  }

  /** Sees every frame of a chat first. `true` if it is not for the page. */
  takes(sessionId: string, frame: Frame, connection: { close(): unknown }): boolean {
    const turn = this.turns.get(sessionId)
    if (frame.ev === "error" && frame.reply_to === undefined) {
      if (isDisconnected(frame)) {
        // The bridge says that the engine is gone, and closes the connection.
        // For the pool the turn is over, but only the closing starts the recovery.
        if (turn && turn.endedAt === undefined) this.host.markWorking(sessionId, true)
        connection.close()
        return true
      }
      // It was asked again although it is still working on it.
      if (frame.code === "busy" && turn?.isAskedAgain) return true
    }
    if (frame.ev === "turn_stopped" && frame.message === CONNECTION_LOST) {
      return this.recover(sessionId) !== undefined
    }
    this.follow(sessionId, frame)
    return false
  }

  private follow(sessionId: string, frame: Frame): void {
    const { ev } = frame
    if (typeof ev !== "string") return
    let turn = this.turns.get(sessionId)
    if (ev === "session_recovery") {
      // Whoever has opened the chat: the engine was updated in the middle of a turn.
      if (turn && !turn.isStopped && typeof frame.continuation_message === "string") {
        turn.continuation = frame.continuation_message
        void this.start(sessionId, turn)
      }
      return
    }
    if (ev === "soft_interrupt_injected") {
      if (turn && frame.display_role === undefined) this.steersArrived(turn, frame.client_ids)
      return
    }
    if (ev === "message_accepted" && turn) turn.hasArrived = true
    if (frame.reply_to !== undefined || QUIET.has(ev)) return
    if (ENDS.has(ev)) {
      if (turn && ev === "turn_done") turn.endedAt = Date.now()
      else this.turns.delete(sessionId)
      return
    }
    if (!turn || turn.endedAt !== undefined) {
      if (!WORDS.has(ev) && !TOOLS.has(ev)) return
      turn = this.beganElsewhere(sessionId)
    }
    turn.hasArrived = true
    if (!WORDS.has(ev)) turn.progress = "acted"
    else if (turn.progress === "none") turn.progress = "words"
  }

  /** From here on the agent answers what the user has added. */
  private steersArrived(turn: Turn, clientIds: unknown): void {
    const ids: unknown[] = Array.isArray(clientIds) ? clientIds : []
    turn.steers = turn.steers.filter(({ steer }) => ids.length > 0 && !ids.includes(steer.clientId))
    turn.message = undefined
    turn.progress = "none"
    turn.isSecondTry = false
  }

  /** The connection is lost during a turn. `undefined` if the page has to hear it. */
  recover(sessionId: string): Promise<void> | undefined {
    const turn = this.turns.get(sessionId) ?? this.beganElsewhere(sessionId)
    return turn.isStopped ? undefined : this.start(sessionId, turn)
  }

  /**
   * The connection of a chat is closed, or those of all chats. If a turn has just
   * ended, that may have been an update, and the engine knows how to go on.
   */
  closed(sessionId?: string): void {
    for (const id of sessionId === undefined ? [...this.turns.keys()] : [sessionId]) {
      const turn = this.turns.get(id)
      if (turn?.endedAt === undefined || turn.isStopped) continue
      if (Date.now() - turn.endedAt < JUST_ENDED_MS) void this.start(id, turn)
    }
  }

  private beganElsewhere(sessionId: string): Turn {
    const turn = newTurn()
    this.turns.set(sessionId, turn)
    return turn
  }

  private start(sessionId: string, turn: Turn): Promise<void> {
    const mayAsk = !turn.isSecondTry && turn.progress !== "acted"
    // More than once: the page opens the chat at the same time, and the newer
    // connection replaces this one.
    turn.recovery ??= Promise.resolve()
      .then(() => runAgainWhenBack(() => this.goOn(sessionId, turn, mayAsk), isUnreachable))
      .catch(() => {
        if (!this.isWanted(sessionId, turn)) return
        this.turns.delete(sessionId)
        if (turn.endedAt !== undefined) return
        this.host.show({
          ev: "turn_stopped",
          reason: "failure",
          session_id: sessionId,
          message: CONNECTION_LOST,
        })
      })
      .finally(() => {
        turn.recovery = undefined
      })
    return turn.recovery
  }

  /** `false` when the user has stopped it in the meantime, or has sent something new. */
  private isWanted(sessionId: string, turn: Turn): boolean {
    return this.turns.get(sessionId) === turn && !turn.isStopped
  }

  private async goOn(sessionId: string, turn: Turn, mayAsk: boolean): Promise<void> {
    const engine = await this.host.attach(sessionId)
    if (!this.isWanted(sessionId, turn)) return
    const { continuation } = turn
    if (this.host.isWorking(sessionId)) {
      turn.continuation = undefined
      return this.steerAgain(engine, sessionId, turn)
    }
    if (turn.endedAt !== undefined && continuation === undefined) {
      this.turns.delete(sessionId)
      return
    }
    const history = await engine.getHistory(sessionId)
    await this.takeBackSteers(engine, sessionId, turn)
    if (!this.isWanted(sessionId, turn)) return
    const fate = fateOf(history, turn)

    if (fate === "answered" && continuation === undefined) {
      const text = history[history.length - 1].content
      this.host.show({ ev: "text_replace", session_id: sessionId, text })
      if (turn.steers.length === 0) {
        this.turns.delete(sessionId)
        this.host.show({ ev: "turn_done", session_id: sessionId })
      }
      // Otherwise the engine begins a new turn with them.
      return this.steerAgain(engine, sessionId, turn)
    }
    if (continuation !== undefined) {
      // For the page the turn may not have ended. The history begins a new paragraph too.
      if (turn.endedAt === undefined && turn.progress !== "none") {
        this.host.show({ ev: "text_delta", session_id: sessionId, text: "\n\n" })
      }
    } else {
      if (!mayAsk || fate === "begun") throw new Error(CONNECTION_LOST)
      // What it had written so far goes: the answer begins anew.
      if (turn.progress === "words") {
        this.host.show({ ev: "text_replace", session_id: sessionId, text: "" })
      }
      turn.isSecondTry = true
    }
    const note = continuation ?? (fate === "missing" ? undefined : ANSWER_NOW)
    await this.ask(engine, sessionId, turn, { ...(fate === "missing" ? turn.message : {}), note })
    turn.continuation = undefined
    await this.steerAgain(engine, sessionId, turn)
  }

  /** The engine is a new one. What it may still know of them goes: nothing may come twice. */
  private async takeBackSteers(
    engine: EngineConnection,
    sessionId: string,
    turn: Turn
  ): Promise<void> {
    for (const entry of turn.steers) entry.isInEngine = false
    const ids = turn.steers.flatMap(({ steer }) => steer.clientId ?? [])
    if (ids.length > 0) await engine.cancelSoftInterruptsById(sessionId, ids).catch(() => {})
  }

  private async steerAgain(
    engine: EngineConnection,
    sessionId: string,
    turn: Turn
  ): Promise<void> {
    for (const entry of turn.steers) {
      if (entry.isInEngine) continue
      const { text, ...options } = entry.steer
      await engine.softInterruptWithId(sessionId, text, options)
      entry.isInEngine = true
    }
  }

  private async ask(
    engine: EngineConnection,
    sessionId: string,
    turn: Turn,
    { note, text = "", images = [] }: Partial<SentMessage> & { note?: string }
  ): Promise<void> {
    turn.progress = "none"
    turn.endedAt = undefined
    turn.isAskedAgain = true
    this.host.markWorking(sessionId, true)
    try {
      await engine.sendMessageWithReminder(sessionId, text, images, note, { waitForAccept: true })
    } catch (error) {
      this.host.markWorking(sessionId, false)
      throw error
    }
  }
}

function isMessageOfUser(row: HistoryRow): boolean {
  return row.role === "user" && row.visibility !== "hidden"
}

/**
 * What has become of the last message of a chat, by the history that the engine
 * has saved. No sign is enough by itself: the same words can be in the chat from
 * before ("go on"), and what the engine has accepted may not be saved yet.
 */
export function fateOf(
  history: readonly HistoryRow[],
  turn: { message?: SentMessage; messagesBefore: number; hasArrived: boolean }
): "missing" | "unanswered" | "begun" | "answered" {
  if (turn.message) {
    const messages = history.filter(isMessageOfUser)
    const signs = [
      turn.hasArrived,
      messages.length > turn.messagesBefore,
      messages[messages.length - 1]?.content.trim() === turn.message.text.trim(),
    ]
    if (signs.filter(Boolean).length < 2) return "missing"
  }

  // Notes to the model are rows of the user too, only hidden.
  const answer = history.slice(history.map((row) => row.role).lastIndexOf("user") + 1)
  const last = answer[answer.length - 1]
  if (!last) return "unanswered"
  const isFinished =
    last.role === "assistant" &&
    (last.response_stats !== undefined || answer.every((row) => row.role === "assistant"))
  return isFinished ? "answered" : "begun"
}
