import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ContextUsage } from "./context-usage";

/** Frames after which the context of their chat has another size. */
const CHANGES = new Set([
  "token_usage",
  "turn_done",
  "turn_stopped",
  "compaction_ended",
  "model_info",
  "context_cap_changed",
  "history",
]);
/** A turn with many tools reports its size all the time. */
const PAUSE_MS = 800;

// Kept outside of React: frames arrive for chats that are not open, and the
// circle and the panel show the same numbers.
const versions = new Map<string, number>();
const waiting = new Map<string, ReturnType<typeof setTimeout>>();
const known = new Map<string, ContextUsage>();
const compactions = new Map<string, number>();
const loading = new Map<string, { version: number; answer: Promise<ContextUsage | null> }>();
const listeners = new Set<() => void>();

function changed(sessionId: string): void {
  versions.set(sessionId, (versions.get(sessionId) ?? 0) + 1);
  listeners.forEach((listener) => listener());
}

/** Hand every frame of the engine to this. */
export function noteContextFrame(frame: Readonly<Record<string, unknown>>): void {
  const { ev, session_id: sessionId } = frame;
  if (typeof ev !== "string" || !CHANGES.has(ev) || typeof sessionId !== "string") return;
  // The end of a compaction is what the user is waiting for.
  if (ev === "compaction_ended") {
    compactions.set(sessionId, (compactions.get(sessionId) ?? 0) + 1);
    refreshContextUsage(sessionId);
  } else if (!waiting.has(sessionId)) {
    const timer = setTimeout(() => {
      waiting.delete(sessionId);
      changed(sessionId);
    }, PAUSE_MS);
    waiting.set(sessionId, timer);
  }
}

/** Asks again now. For what an app does itself, such as going back in a chat. */
export function refreshContextUsage(sessionId: string): void {
  clearTimeout(waiting.get(sessionId));
  waiting.delete(sessionId);
  changed(sessionId);
}

/**
 * Whether the engine takes a request to compact while the AI is working. Older
 * ones answer when the turn is over, and get nothing else done until then.
 */
export function compactsDuringTurn(sessionId: string): boolean {
  return known.get(sessionId)?.compactable !== undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Show an answer that arrived in another way, e.g. after choosing a limit. */
export function showContextUsage(sessionId: string, usage: ContextUsage | null): void {
  if (!usage) return;
  known.set(sessionId, usage);
  listeners.forEach((listener) => listener());
}

type Load = (sessionId: string) => Promise<ContextUsage | null>;

/** Asks once, however many places show the numbers. */
function loadOnce(sessionId: string, version: number, load: Load) {
  const running = loading.get(sessionId);
  if (running?.version === version) return running.answer;
  const answer = load(sessionId).then((usage) => {
    showContextUsage(sessionId, usage);
    return usage;
  });
  const entry = { version, answer };
  loading.set(sessionId, entry);
  const done = () => {
    if (loading.get(sessionId) === entry) loading.delete(sessionId);
  };
  answer.then(done, done);
  return answer;
}

export interface LiveContextUsage {
  /** `null` until the engine has answered for the first time. */
  usage: ContextUsage | null;
  error: string | null;
  /** Compactions since the app was opened. Each one writes another summary. */
  compactions: number;
  refresh: () => void;
}

/** What fills the context of a chat. Follows every request and compaction. */
export function useContextUsage(
  sessionId: string | null | undefined,
  load: Load,
): LiveContextUsage {
  const id = sessionId ?? "";
  const version = useSyncExternalStore(subscribe, () => versions.get(id) ?? 0);
  const usage = useSyncExternalStore(subscribe, () => known.get(id) ?? null);
  const compacted = useSyncExternalStore(subscribe, () => compactions.get(id) ?? 0);
  const [failure, setFailure] = useState<{ id: string; error: string } | null>(null);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });

  useEffect(() => {
    if (!id) return;
    let current = true;
    loadOnce(id, version, latest.current).then(
      () => {
        if (current) setFailure(null);
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (current) setFailure({ id, error: message });
      },
    );
    return () => {
      current = false;
    };
  }, [id, version]);

  return {
    usage,
    error: failure?.id === id ? failure.error : null,
    compactions: compacted,
    refresh: useCallback(() => refreshContextUsage(id), [id]),
  };
}
