export interface ReconcilableTurnLike {
  id: string;
  userPrompt: string;
  userRefFiles?: string;
  userImages?: readonly unknown[];
  answerMarkdown?: string;
  /** What the agent said before its answer. */
  notes?: readonly string[];
  workedDuration?: string;
  credits?: string;
  creditsExact?: string;
  kvCachePct?: number;
  kvCacheMissReason?: string;
  modelFallbackNotice?: string;
  turnNotice?: unknown;
  baseHistoryTurnCount?: number;
  isLive?: boolean;
  steps?: readonly unknown[];
  workGroups?: readonly unknown[];
  toolGroups?: readonly unknown[];
}

export interface ReconcileChatTurnsInput<TTurn extends ReconcilableTurnLike> {
  historyTurns: readonly TTurn[];
  liveTurn: TTurn | null | undefined;
  completedLiveTurns?: readonly TTurn[];
  /**
   * Number of history turns that existed at the moment `liveTurn` was submitted.
   * Ensures we only match/retire against turns created AFTER submission, so a
   * user intentionally sending the exact same prompt twice in a row keeps both turns.
   */
  baseHistoryTurnCount?: number;
}

export interface StaleLiveTurnCheckInput {
  liveTurn: ReconcilableTurnLike | null | undefined;
  sessionStatus?: string | null;
  lastEventAtMs?: number;
  nowMs?: number;
  gracePeriodMs?: number;
}

const ACTIVE_EDITOR_SELECTION_SUFFIX_RE =
  /\s*\[Active Editor Selection:\s*([^\]]+)\]\s*$/i;
const SWARM_USER_MESSAGE_REMINDER_SUFFIX_RE =
  /(?:\r?\n)+[ \t]*Use swarms to get things done in parallel\.\s*$/i;
const IMAGE_ONLY_FALLBACK_PROMPT = "Analyze the attached image(s).";

/**
 * Strips trailing host/engine prompt suffixes (`[Active Editor Selection: path#Lstart-Lend]`
 * and the swarm mode reminder appended by the Rust engine) so persisted history turns
 * render with a clean prompt bubble + clickable `userRefFiles` pill and match
 * optimistic/live turns cleanly during reconciliation.
 */
export function extractActiveEditorSelectionFromPrompt(
  raw?: string | null
): { prompt: string; refFiles?: string } {
  let text = raw ?? "";
  let refFiles: string | undefined;

  for (let i = 0; i < 4; i += 1) {
    const swarmMatch = text.match(SWARM_USER_MESSAGE_REMINDER_SUFFIX_RE);
    if (swarmMatch && swarmMatch.index !== undefined) {
      text = text.slice(0, swarmMatch.index).trimEnd();
      continue;
    }

    const match = text.match(ACTIVE_EDITOR_SELECTION_SUFFIX_RE);
    if (match && match.index !== undefined) {
      text = text.slice(0, match.index).trimEnd();
      if (!refFiles) {
        const rawRef = (match[1] ?? "").trim();
        const normalizedRef = rawRef.replace(
          /#L(\d+)(?:-L?(\d+))?$/i,
          (_m, start: string, end?: string) => (end ? `:${start}-${end}` : `:${start}`)
        );
        if (normalizedRef) {
          refFiles = normalizedRef;
        }
      }
      continue;
    }

    break;
  }

  return {
    prompt: text,
    ...(refFiles ? { refFiles } : {}),
  };
}

export function normalizePromptForDedup(prompt?: string | null): string {
  const { prompt: stripped } = extractActiveEditorSelectionFromPrompt(prompt);
  return stripped.trim().replace(/\s+/g, " ");
}

function isImageOnlyOrEmptyPrompt(normalizedPrompt: string): boolean {
  return (
    normalizedPrompt === "" ||
    normalizedPrompt === IMAGE_ONLY_FALLBACK_PROMPT
  );
}

function promptsMatchForDedup(
  historyPromptRaw: string | null | undefined,
  candidatePromptNormalized: string
): boolean {
  const historyPrompt = normalizePromptForDedup(historyPromptRaw);
  if (historyPrompt === candidatePromptNormalized) {
    return true;
  }
  if (
    isImageOnlyOrEmptyPrompt(historyPrompt) &&
    isImageOnlyOrEmptyPrompt(candidatePromptNormalized)
  ) {
    return true;
  }
  return false;
}

function normalizeAnswerForDedup(answer?: string | null): string {
  return (answer ?? "").trim().replace(/\s+/g, " ");
}

function answersMatchForDedup(
  a?: string | null,
  b?: string | null
): boolean {
  const na = normalizeAnswerForDedup(a);
  const nb = normalizeAnswerForDedup(b);
  if (!na && !nb) return true;
  if (!na || !nb) return false;
  if (na === nb) return true;
  const minLen = Math.min(na.length, nb.length);
  if (minLen >= 16) {
    return (
      na.startsWith(nb) ||
      nb.startsWith(na) ||
      na.includes(nb) ||
      nb.includes(na)
    );
  }
  return false;
}

/** Everything that the agent has said in a turn, in order. */
function textsForDedup(turn: ReconcilableTurnLike): string[] {
  return [...(turn.notes ?? []), turn.answerMarkdown].map(normalizeAnswerForDedup);
}

/**
 * An answer can go on without a new message: after an update of the engine, or
 * when agents are done. The history adds that to the turn before.
 */
function hasOwnMessage(
  turn: Pick<ReconcilableTurnLike, "userPrompt" | "userImages">
): boolean {
  return turn.userPrompt.trim() !== "" || Boolean(turn.userImages?.length);
}

/** Where the history will put the next message of the user. */
export function nextHistorySlot(
  historyTurnCount: number,
  settledTurns: readonly Pick<
    ReconcilableTurnLike,
    "userPrompt" | "userImages" | "baseHistoryTurnCount"
  >[]
): number {
  const withMessage = settledTurns.filter(hasOwnMessage);
  return withMessage.reduce(
    (slot, turn) => Math.max(slot, (turn.baseHistoryTurnCount ?? -1) + 1),
    Math.max(historyTurnCount, withMessage.length)
  );
}

/**
 * The history has the answer of this turn. Once it has gone on after its place,
 * it is complete there, and what the page has kept does not matter.
 */
function isSavedAt(
  historyTurns: readonly ReconcilableTurnLike[],
  slot: number,
  turn: ReconcilableTurnLike
): boolean {
  const saved = historyTurns[slot];
  const answer = normalizeAnswerForDedup(turn.answerMarkdown);
  // An error is only on the page.
  if (!saved || !answer || turn.turnNotice) return false;
  return (
    slot < historyTurns.length - 1 ||
    textsForDedup(saved).some((text) => text.startsWith(answer) || text.endsWith(answer))
  );
}

function isInTurnBefore(
  historyTurns: readonly ReconcilableTurnLike[],
  turn: ReconcilableTurnLike
): boolean {
  if (turn.isLive || hasOwnMessage(turn)) return false;
  const slot = Math.min(turn.baseHistoryTurnCount ?? historyTurns.length, historyTurns.length);
  return isSavedAt(historyTurns, slot - 1, turn);
}

/** The same, when the page has started the rest of the answer under the same message. */
function isInSameTurn(
  historyTurns: readonly ReconcilableTurnLike[],
  turn: ReconcilableTurnLike,
  earlier: readonly ReconcilableTurnLike[]
): boolean {
  const { baseHistoryTurnCount: slot } = turn;
  if (turn.isLive || slot === undefined) return false;
  return (
    earlier.some((other) => other.baseHistoryTurnCount === slot && other.userPrompt === turn.userPrompt) &&
    isSavedAt(historyTurns, slot, turn)
  );
}

function hasAssistantContent(turn: ReconcilableTurnLike): boolean {
  if (turn.answerMarkdown && turn.answerMarkdown.trim().length > 0) {
    return true;
  }
  if (Array.isArray(turn.steps) && turn.steps.length > 0) {
    return true;
  }
  if (Array.isArray(turn.workGroups) && turn.workGroups.length > 0) {
    return true;
  }
  if (Array.isArray(turn.toolGroups) && turn.toolGroups.length > 0) {
    return true;
  }
  if (turn.turnNotice) {
    return true;
  }
  return false;
}

interface MatchHistoryOptions {
  baseHistoryTurnCount?: number;
  minHistoryIndex?: number;
  claimedIndices?: ReadonlySet<number>;
}

function findMatchingHistoryIndex<TTurn extends ReconcilableTurnLike>(
  historyTurns: readonly TTurn[],
  candidate: TTurn,
  options: MatchHistoryOptions = {}
): number {
  const { claimedIndices } = options;
  const floorIndex = Math.max(0, options.minHistoryIndex ?? 0);

  for (let i = floorIndex; i < historyTurns.length; i += 1) {
    if (!claimedIndices?.has(i) && historyTurns[i]!.id === candidate.id) {
      return i;
    }
  }
  for (let i = 0; i < Math.min(floorIndex, historyTurns.length); i += 1) {
    if (!claimedIndices?.has(i) && historyTurns[i]!.id === candidate.id) {
      return i;
    }
  }

  const explicitBase =
    typeof options.baseHistoryTurnCount === "number" &&
    options.baseHistoryTurnCount >= 0
      ? options.baseHistoryTurnCount
      : undefined;
  const candidateSlot =
    typeof candidate.baseHistoryTurnCount === "number" &&
    candidate.baseHistoryTurnCount >= 0
      ? candidate.baseHistoryTurnCount
      : undefined;
  const effectiveSlot = explicitBase ?? candidateSlot;
  const minIndex = Math.max(floorIndex, effectiveSlot ?? 0);

  const candidatePrompt = normalizePromptForDedup(candidate.userPrompt);
  const candidateAnswer = normalizeAnswerForDedup(candidate.answerMarkdown);

  if (!candidatePrompt) {
    if (candidate.isLive) {
      const lastIdx = historyTurns.length - 1;
      if (lastIdx < minIndex || claimedIndices?.has(lastIdx)) {
        return -1;
      }
      const lastTurn = historyTurns[lastIdx]!;
      const lastPrompt = normalizePromptForDedup(lastTurn.userPrompt);
      if (
        isImageOnlyOrEmptyPrompt(lastPrompt) ||
        explicitBase !== undefined ||
        (candidateAnswer.length > 0 &&
          answersMatchForDedup(lastTurn.answerMarkdown, candidate.answerMarkdown))
      ) {
        return lastIdx;
      }
      return -1;
    }

    if (
      effectiveSlot !== undefined &&
      effectiveSlot >= floorIndex &&
      effectiveSlot < historyTurns.length &&
      !claimedIndices?.has(effectiveSlot)
    ) {
      const slotTurn = historyTurns[effectiveSlot]!;
      const slotPrompt = normalizePromptForDedup(slotTurn.userPrompt);
      if (
        (candidateAnswer.length > 0 &&
          answersMatchForDedup(slotTurn.answerMarkdown, candidate.answerMarkdown)) ||
        (isImageOnlyOrEmptyPrompt(slotPrompt) &&
          (!hasAssistantContent(slotTurn) ||
            !candidateAnswer ||
            answersMatchForDedup(slotTurn.answerMarkdown, candidate.answerMarkdown)))
      ) {
        return effectiveSlot;
      }
    }

    for (let i = historyTurns.length - 1; i >= minIndex; i -= 1) {
      if (claimedIndices?.has(i)) continue;
      const historyTurn = historyTurns[i]!;
      const historyPrompt = normalizePromptForDedup(historyTurn.userPrompt);
      if (
        candidateAnswer.length > 0 &&
        answersMatchForDedup(historyTurn.answerMarkdown, candidate.answerMarkdown)
      ) {
        return i;
      }
      if (
        isImageOnlyOrEmptyPrompt(historyPrompt) &&
        (!hasAssistantContent(historyTurn) || !candidateAnswer)
      ) {
        return i;
      }
    }
    return -1;
  }

  if (candidate.isLive) {
    const lastIdx = historyTurns.length - 1;
    if (lastIdx >= minIndex && !claimedIndices?.has(lastIdx)) {
      const lastTurn = historyTurns[lastIdx]!;
      const lastAnswer = normalizeAnswerForDedup(lastTurn.answerMarkdown);
      const lastLooksCompleted =
        lastAnswer.length > 0 &&
        (Boolean(lastTurn.workedDuration) ||
          (candidateAnswer.length > 0 &&
            !answersMatchForDedup(
              lastTurn.answerMarkdown,
              candidate.answerMarkdown
            )));
      if (
        promptsMatchForDedup(lastTurn.userPrompt, candidatePrompt) &&
        (!lastLooksCompleted ||
          (candidateAnswer.length > 0 &&
            answersMatchForDedup(
              lastTurn.answerMarkdown,
              candidate.answerMarkdown
            )))
      ) {
        return lastIdx;
      }
    }
    return -1;
  }

  if (
    effectiveSlot !== undefined &&
    effectiveSlot >= floorIndex &&
    effectiveSlot < historyTurns.length &&
    !claimedIndices?.has(effectiveSlot)
  ) {
    const slotTurn = historyTurns[effectiveSlot]!;
    if (
      promptsMatchForDedup(slotTurn.userPrompt, candidatePrompt) &&
      (!hasAssistantContent(slotTurn) ||
        !candidateAnswer ||
        answersMatchForDedup(slotTurn.answerMarkdown, candidate.answerMarkdown) ||
        // The connection broke in the middle: the history has more of the same answer.
        isSavedAt(historyTurns, effectiveSlot, candidate))
    ) {
      return effectiveSlot;
    }
  }

  for (let i = historyTurns.length - 1; i >= minIndex; i -= 1) {
    if (claimedIndices?.has(i)) continue;
    const historyTurn = historyTurns[i]!;
    if (!promptsMatchForDedup(historyTurn.userPrompt, candidatePrompt)) {
      continue;
    }
    if (!hasAssistantContent(historyTurn)) {
      return i;
    }
    if (answersMatchForDedup(historyTurn.answerMarkdown, candidate.answerMarkdown)) {
      return i;
    }
    if (
      i === historyTurns.length - 1 &&
      !candidateAnswer &&
      hasAssistantContent(historyTurn)
    ) {
      return i;
    }
  }
  return -1;
}

function mergeSettledMetadata<TTurn extends ReconcilableTurnLike>(
  historyEntry: TTurn,
  settled: TTurn
): TTurn {
  const needsDuration =
    !historyEntry.workedDuration && Boolean(settled.workedDuration);
  const needsRefFiles =
    !historyEntry.userRefFiles && Boolean(settled.userRefFiles);
  const historyHasRealCredits =
    Boolean(historyEntry.credits) && historyEntry.credits !== "0.00 cr";
  const settledHasRealCredits =
    Boolean(settled.credits) &&
    (settled.credits !== "0.00 cr" || !historyEntry.credits);
  const needsCredits = !historyHasRealCredits && settledHasRealCredits;
  const needsCreditsExact =
    !historyEntry.creditsExact && Boolean(settled.creditsExact);
  const needsKvCache =
    (!historyEntry.kvCachePct || historyEntry.kvCachePct <= 0) &&
    typeof settled.kvCachePct === "number" &&
    settled.kvCachePct > 0;
  const needsKvCacheMissReason =
    !historyEntry.kvCacheMissReason && Boolean(settled.kvCacheMissReason);
  const needsModelFallbackNotice =
    !historyEntry.modelFallbackNotice && Boolean(settled.modelFallbackNotice);
  const needsTurnNotice =
    !historyEntry.turnNotice && Boolean(settled.turnNotice);
  if (
    !needsDuration &&
    !needsRefFiles &&
    !needsCredits &&
    !needsCreditsExact &&
    !needsKvCache &&
    !needsKvCacheMissReason &&
    !needsModelFallbackNotice &&
    !needsTurnNotice
  ) {
    return historyEntry;
  }
  return {
    ...historyEntry,
    ...(needsDuration ? { workedDuration: settled.workedDuration } : {}),
    ...(needsRefFiles ? { userRefFiles: settled.userRefFiles } : {}),
    ...(needsCredits ? { credits: settled.credits } : {}),
    ...(needsCreditsExact ? { creditsExact: settled.creditsExact } : {}),
    ...(needsKvCache ? { kvCachePct: settled.kvCachePct } : {}),
    ...(needsKvCacheMissReason
      ? { kvCacheMissReason: settled.kvCacheMissReason }
      : {}),
    ...(needsModelFallbackNotice
      ? { modelFallbackNotice: settled.modelFallbackNotice }
      : {}),
    ...(needsTurnNotice ? { turnNotice: settled.turnNotice } : {}),
  };
}

function overlayLiveWithHistoryPrompt<TTurn extends ReconcilableTurnLike>(
  live: TTurn,
  historyEntry: TTurn
): TTurn {
  const needsPrompt =
    !live.userPrompt.trim() && Boolean(historyEntry.userPrompt.trim());
  const needsRefFiles =
    !live.userRefFiles && Boolean(historyEntry.userRefFiles);
  if (!needsPrompt && !needsRefFiles) {
    return live;
  }
  return {
    ...live,
    ...(needsPrompt ? { userPrompt: historyEntry.userPrompt } : {}),
    ...(needsRefFiles ? { userRefFiles: historyEntry.userRefFiles } : {}),
  };
}

function dedupeCompletedTurns<TTurn extends ReconcilableTurnLike>(
  completedLiveTurns: readonly TTurn[] | undefined,
  liveTurnId: string | undefined
): TTurn[] {
  if (!completedLiveTurns?.length) return [];
  const byId = new Map<string, number>();
  const deduped: TTurn[] = [];
  for (const turn of completedLiveTurns) {
    if (liveTurnId && turn.id === liveTurnId) {
      continue;
    }
    const existingIdx = byId.get(turn.id);
    if (existingIdx !== undefined) {
      deduped[existingIdx] = turn;
    } else {
      byId.set(turn.id, deduped.length);
      deduped.push(turn);
    }
  }
  return deduped;
}

/**
 * Prepare an immutable history snapshot once per history/completed-turn change.
 * A new turn submitted after this snapshot can only match an existing turn by
 * id. Replays and overlapping history still need the full chronological merge.
 */
export function createChatTurnReconciler<TTurn extends ReconcilableTurnLike>(
  historyTurns: readonly TTurn[],
  completedLiveTurns?: readonly TTurn[],
) {
  const settled = reconcileChatTurns({ historyTurns, completedLiveTurns, liveTurn: null });
  const knownIds = new Set(historyTurns.map((turn) => turn.id));
  for (const turn of completedLiveTurns ?? []) knownIds.add(turn.id);

  return (liveTurn: TTurn | null, baseHistoryTurnCount?: number): TTurn[] => {
    if (!liveTurn) return settled;
    if (
      liveTurn.isLive &&
      baseHistoryTurnCount !== undefined &&
      baseHistoryTurnCount >= historyTurns.length &&
      !knownIds.has(liveTurn.id)
    ) {
      return [...settled, liveTurn];
    }
    return reconcileChatTurns({ historyTurns, completedLiveTurns, liveTurn, baseHistoryTurnCount });
  };
}

/**
 * Reconciles durable `sessions.history` turns with local optimistic/streaming turns
 * while preserving the Rust engine's authoritative chronological order.
 */
export function reconcileChatTurns<TTurn extends ReconcilableTurnLike>(
  input: ReconcileChatTurnsInput<TTurn>
): TTurn[] {
  const historyTurns = input.historyTurns;
  const mergedHistory: TTurn[] = [...historyTurns];
  const claimedIndices = new Set<number>();

  const live = input.liveTurn ?? null;
  const completedList = dedupeCompletedTurns(
    input.completedLiveTurns,
    live?.id
  );

  interface LocalEntry {
    turn: TTurn;
    isInputLive: boolean;
    matchIdx: number;
  }

  const localEntries: LocalEntry[] = completedList
    .filter(
      (turn, index) =>
        !isInTurnBefore(historyTurns, turn) &&
        !isInSameTurn(historyTurns, turn, completedList.slice(0, index))
    )
    .map((turn) => ({
      turn,
      isInputLive: false,
      matchIdx: -1,
    }));
  if (live) {
    localEntries.push({
      turn: live,
      isInputLive: true,
      matchIdx: -1,
    });
  }

  let minHistoryIndex = 0;
  for (const entry of localEntries) {
    const matchIdx = findMatchingHistoryIndex(historyTurns, entry.turn, {
      baseHistoryTurnCount: entry.isInputLive
        ? input.baseHistoryTurnCount
        : undefined,
      minHistoryIndex,
      claimedIndices,
    });

    entry.matchIdx = matchIdx;
    if (matchIdx >= 0) {
      claimedIndices.add(matchIdx);
      minHistoryIndex = Math.max(minHistoryIndex, matchIdx + 1);

      const historyEntry = mergedHistory[matchIdx]!;
      if (entry.turn.isLive) {
        mergedHistory[matchIdx] = overlayLiveWithHistoryPrompt(
          entry.turn,
          historyEntry
        );
      } else if (
        !hasAssistantContent(historyEntry) &&
        hasAssistantContent(entry.turn)
      ) {
        mergedHistory[matchIdx] = overlayLiveWithHistoryPrompt(
          entry.turn,
          historyEntry
        );
      } else if (hasAssistantContent(historyEntry)) {
        mergedHistory[matchIdx] = mergeSettledMetadata(historyEntry, entry.turn);
      }
    }
  }

  const insertBefore = new Map<number, TTurn[]>();
  const nextMatchedIndex: number[] = new Array(localEntries.length).fill(-1);
  let upcomingAnchor = mergedHistory.length;
  for (let i = localEntries.length - 1; i >= 0; i -= 1) {
    const m = localEntries[i]!.matchIdx;
    if (m >= 0) {
      upcomingAnchor = m;
    } else {
      nextMatchedIndex[i] = upcomingAnchor;
    }
  }

  for (let i = 0; i < localEntries.length; i += 1) {
    if (localEntries[i]!.matchIdx >= 0) continue;
    const anchor = nextMatchedIndex[i]!;
    const bucket = insertBefore.get(anchor);
    if (bucket) {
      bucket.push(localEntries[i]!.turn);
    } else {
      insertBefore.set(anchor, [localEntries[i]!.turn]);
    }
  }

  const result: TTurn[] = [];
  for (let i = 0; i < mergedHistory.length; i += 1) {
    const before = insertBefore.get(i);
    if (before) {
      result.push(...before);
    }
    result.push(mergedHistory[i]!);
  }
  const tail = insertBefore.get(mergedHistory.length);
  if (tail) {
    result.push(...tail);
  }
  return result;
}

export function shouldClearStaleLiveTurn(
  input: StaleLiveTurnCheckInput
): boolean {
  if (!input.liveTurn?.isLive) return false;
  const status = (input.sessionStatus ?? "").trim().toLowerCase();
  if (status !== "idle") return false;
  const now = input.nowMs ?? Date.now();
  const grace = input.gracePeriodMs ?? 2_500;
  const lastEvent = input.lastEventAtMs ?? 0;
  return now - lastEvent >= grace;
}
