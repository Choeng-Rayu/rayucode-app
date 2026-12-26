import { useEffect, useSyncExternalStore } from "react";

/** What a chat says about its compaction. */
export interface CompactionNotice {
  status: "running" | "success" | "error";
  message: string;
}

const RUNNING: CompactionNotice = {
  status: "running",
  message: "Compacting the context. You can keep working or switch chats.",
};
const SUCCESS_SHOWN_MS = 4_000;

// Kept outside of React: the result can arrive while another chat is open.
const notices = new Map<string, CompactionNotice>();
const listeners = new Set<() => void>();

function setNotice(sessionId: string, notice: CompactionNotice | undefined): void {
  if (notice) notices.set(sessionId, notice);
  else notices.delete(sessionId);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Asks for a compaction. From here on the notice of the chat shows that it is
 * running and how it ended, and the result is `null`.
 *
 * Anything else is an answer to show right away: a refusal, or the answer of an
 * engine that does not tell how a compaction ended.
 */
export async function requestCompaction<
  T extends { ok: boolean; outcomeFollows?: boolean },
>(sessionId: string, request: () => Promise<T>): Promise<T | null> {
  const before = notices.get(sessionId);
  // Before the request: a short chat can be done before its answer is here.
  if (before?.status !== "running") setNotice(sessionId, RUNNING);
  const undo = () => {
    if (notices.get(sessionId) === RUNNING) setNotice(sessionId, before);
  };
  try {
    const answer = await request();
    if (answer.ok && answer.outcomeFollows) return null;
    undo();
    return answer;
  } catch (error) {
    undo();
    throw error;
  }
}

/**
 * Takes over the engine's `compaction_ended`, also for automatic compactions.
 * Returns whether the frame was one.
 */
export function readCompactionFrame(frame: Readonly<Record<string, unknown>>): boolean {
  if (frame.ev !== "compaction_ended" || typeof frame.session_id !== "string") {
    return false;
  }
  const succeeded = frame.succeeded === true;
  const message = typeof frame.message === "string" ? frame.message.trim() : "";
  setNotice(frame.session_id, {
    status: succeeded ? "success" : "error",
    message: message || (succeeded ? "Context compacted." : "Compaction failed."),
  });
  return true;
}

/** The connection ended. The engine sends a result again if it still has one. */
export function forgetRunningCompactions(): void {
  for (const [sessionId, notice] of [...notices]) {
    if (notice.status === "running") setNotice(sessionId, undefined);
  }
}

export function dismissCompactionNotice(sessionId: string): void {
  setNotice(sessionId, undefined);
}

/** The notice of the open chat. A success goes away by itself once it was seen. */
export function useCompactionNotice(
  sessionId: string | null | undefined,
): CompactionNotice | null {
  const notice = useSyncExternalStore(subscribe, () =>
    sessionId ? (notices.get(sessionId) ?? null) : null,
  );
  useEffect(() => {
    if (!sessionId || notice?.status !== "success") return;
    const timer = setTimeout(() => dismissCompactionNotice(sessionId), SUCCESS_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [notice, sessionId]);
  return notice;
}
