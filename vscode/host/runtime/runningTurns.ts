import type { RunningTurnView } from "../../shared/vscodeProtocol.js";

type Frame = Record<string, unknown>;

/** The frames that build a turn on a page. */
const TURN_FRAMES = new Set([
  "text_delta",
  "text_replace",
  "text_done",
  "promote_answer_to_note",
  "reasoning_delta",
  "thinking_delta",
  "reasoning_done",
  "tool_start",
  "tool_exec",
  "tool_input_delta",
  "tool_call",
  "tool_done",
  "connection_phase",
  "kv_cache_miss",
  "model_fallback",
  "token_usage",
  "rayu_credits",
]);

/** Texts that come in pieces: where a piece is, and what tells two texts apart. */
const PIECES: Record<string, { field: string; of: string }> = {
  text_delta: { field: "text", of: "message_id" },
  reasoning_delta: { field: "text", of: "message_id" },
  thinking_delta: { field: "text", of: "message_id" },
  tool_input_delta: { field: "delta", of: "call_id" },
};

const RUNNING = new Set([
  "running",
  "processing",
  "busy",
  "generating",
  "tool_running",
]);

/** Longer turns are not kept: a page then shows what is saved, and goes on from there. */
const MAX_TURN_CHARS = 2_000_000;

interface RunningTurn {
  prompt?: string;
  startedAtMs: number;
  /** As the pages got them, with the pieces of a text put together. */
  frames: Frame[];
  chars: number;
  tooLong: boolean;
  question?: Frame;
  /** The turn already ran when the chat was connected, so its start is missing. */
  joined: boolean;
  /** How many messages were saved when a joined turn was first shown. */
  savedMessages?: number;
}

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

function endsTurn(frame: Frame): boolean {
  switch (frame.ev) {
    case "turn_done":
    case "turn_stopped":
    case "turn_aborted":
      return true;
    case "error":
      return frame.reply_to === undefined;
    case "session_status":
      return /^(idle|cancelled)$/i.test(textOf(frame.status).trim());
    default:
      return false;
  }
}

/** Without the steps that ended: those are among the saved messages. */
function sinceLastStep(frames: Frame[]): Frame[] {
  const open = new Set<unknown>();
  let start = 0;
  frames.forEach((frame, index) => {
    if (frame.ev === "tool_start") open.add(frame.call_id);
    if (frame.ev !== "tool_done") return;
    open.delete(frame.call_id);
    if (open.size === 0) start = index + 1;
  });
  return frames.slice(start);
}

/**
 * What the running turn of each chat did so far.
 *
 * A page can open while a chat works: a new tab, or a tab that moves to a window
 * of its own, which loads the page again. It gets the saved messages and then
 * this, and so shows the same as the pages that were there from the start.
 */
export class RunningTurns {
  private readonly turns = new Map<string, RunningTurn>();
  private readonly sentPrompts = new Map<string, string>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** The prompt that is being sent right now, or nothing when that is over. */
  setSentPrompt(sessionId: string, prompt: string | undefined): void {
    if (prompt === undefined) this.sentPrompts.delete(sessionId);
    else this.sentPrompts.set(sessionId, prompt);
  }

  /** The chat was already working when it was connected. */
  join(sessionId: string): void {
    if (sessionId && !this.turns.has(sessionId)) {
      this.begin(sessionId, undefined, true);
    }
  }

  /** Takes all frames, in the order in which the pages get them. */
  note(frame: Frame): void {
    const sessionId = textOf(frame.session_id);
    const ev = textOf(frame.ev);
    if (!sessionId || !ev) return;
    if (endsTurn(frame)) {
      this.turns.delete(sessionId);
      return;
    }

    const turn = this.turns.get(sessionId);
    switch (ev) {
      case "message_accepted":
      case "turn_start":
        // One turn can announce itself more than once.
        if (!turn || turn.joined || turn.frames.length > 0) this.begin(sessionId);
        return;
      case "peer_user_message":
        if (turn && turn.frames.length > 0) this.keep(turn, frame);
        else this.begin(sessionId, textOf(frame.content));
        return;
      case "session_status":
        if (RUNNING.has(textOf(frame.status).trim().toLowerCase())) {
          this.join(sessionId);
        }
        return;
      case "question_request":
      case "ask_user_question":
        (turn ?? this.beginUnannounced(sessionId)).question = frame;
        return;
      case "question_closed":
        if (
          turn?.question &&
          (!frame.request_id || turn.question.request_id === frame.request_id)
        ) {
          delete turn.question;
        }
        return;
      default:
        if (TURN_FRAMES.has(ev)) {
          this.keep(turn ?? this.beginUnannounced(sessionId), frame);
        }
    }
  }

  view(sessionId: string): RunningTurnView | undefined {
    const turn = this.turns.get(sessionId);
    if (!turn) return undefined;
    return {
      sessionId,
      ...(turn.prompt !== undefined && !turn.tooLong
        ? { prompt: turn.prompt }
        : {}),
      startedAtMs: turn.startedAtMs,
      frames: turn.question ? [...turn.frames, turn.question] : [...turn.frames],
    };
  }

  hasQuestion(sessionId: string): boolean {
    return Boolean(this.turns.get(sessionId)?.question);
  }

  /** How many of the saved messages come before what `view` brings. */
  savedCount(
    sessionId: string,
    messages: ReadonlyArray<{ role?: string; content?: string }>,
  ): number {
    const turn = this.turns.get(sessionId);
    if (!turn || turn.tooLong) return messages.length;
    if (turn.joined) {
      if (turn.savedMessages === undefined) {
        turn.savedMessages = messages.length;
        turn.frames = sinceLastStep(turn.frames);
      }
      return Math.min(turn.savedMessages, messages.length);
    }
    const prompt = turn.prompt?.trim();
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!;
      if (message.role !== "user") continue;
      if (!prompt || message.content?.includes(prompt)) return index + 1;
    }
    return messages.length;
  }

  end(sessionId: string): void {
    this.turns.delete(sessionId);
  }

  clear(): void {
    this.turns.clear();
    this.sentPrompts.clear();
  }

  private begin(
    sessionId: string,
    prompt = this.sentPrompts.get(sessionId),
    joined = false,
  ): RunningTurn {
    const turn: RunningTurn = {
      prompt,
      startedAtMs: this.now(),
      frames: [],
      chars: 0,
      tooLong: false,
      joined,
    };
    this.turns.set(sessionId, turn);
    return turn;
  }

  /** Work that nothing announced: unless we just sent a prompt, its start is missing. */
  private beginUnannounced(sessionId: string): RunningTurn {
    return this.begin(sessionId, undefined, !this.sentPrompts.has(sessionId));
  }

  private keep(turn: RunningTurn, frame: Frame): void {
    if (turn.tooLong) return;
    const piece = PIECES[textOf(frame.ev)];
    const last = turn.frames.at(-1);
    if (
      piece &&
      last?.ev === frame.ev &&
      last?.[piece.of] === frame[piece.of] &&
      typeof last?.[piece.field] === "string" &&
      typeof frame[piece.field] === "string"
    ) {
      const more = textOf(frame[piece.field]);
      turn.frames[turn.frames.length - 1] = {
        ...last,
        [piece.field]: textOf(last[piece.field]) + more,
      };
      turn.chars += more.length;
    } else {
      turn.frames.push(frame);
      turn.chars += piece
        ? textOf(frame[piece.field]).length
        : JSON.stringify(frame).length;
    }
    if (turn.chars > MAX_TURN_CHARS) {
      turn.tooLong = true;
      turn.frames = [];
    }
  }
}
