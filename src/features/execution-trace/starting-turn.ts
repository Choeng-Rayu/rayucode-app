import type { ExecutionTurn } from "./types"

/** The column of a chat. Home shows its first message in the same place. */
export const CHAT_COLUMN_CLASS =
  "max-w-[780px] px-3.5 pt-5 pb-10 @min-[520px]/chat:px-6"

/** What the user has just sent, before the engine has answered anything. */
export function makeStartingTurn(input: {
  turnId?: string
  sessionId: string
  prompt: string
  images?: ExecutionTurn["userImages"]
  startedAtMs?: number
}): ExecutionTurn {
  return {
    id: input.turnId ?? `optimistic_turn_${input.sessionId}`,
    sessionId: input.sessionId,
    userPrompt: input.prompt,
    userImages: input.images,
    workedDuration: "1s",
    startedAtMs: input.startedAtMs,
    isLive: true,
    notes: [],
    groups: [],
    timeline: [],
    activeToolStatus: null,
    answerIntro: "",
    answerBullets: [],
    diffCard: {
      id: "diff_optimistic",
      file: "",
      additions: 0,
      deletions: 0,
      hint: "",
      lines: [],
    },
    timestamp: "Just now",
    credits: "",
    kvCachePct: 0,
    pinned: false,
  }
}
