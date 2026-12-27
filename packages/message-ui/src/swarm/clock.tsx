import * as React from "react";

import { durationWords } from "./agents";

const listeners = new Set<() => void>();
let timer: number | null = null;

function isHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** One clock for every running time on the board. It stands still while nobody can see it. */
function setClock(): void {
  const shouldRun = listeners.size > 0 && !isHidden();
  if (shouldRun && timer === null) {
    timer = window.setInterval(() => listeners.forEach((listener) => listener()), 1_000);
  } else if (!shouldRun && timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function onVisibility(): void {
  setClock();
  if (!isHidden()) listeners.forEach((listener) => listener());
}

function subscribeClock(listener: () => void): () => void {
  if (listeners.size === 0) document.addEventListener("visibilitychange", onVisibility);
  listeners.add(listener);
  setClock();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) document.removeEventListener("visibilitychange", onVisibility);
    setClock();
  };
}

/**
 * The time since a moment, such as "11 s". Only these words are drawn again when
 * they change. The engine counts whole seconds, so the moment that it means
 * moves a little with every update: the clock does not follow that.
 */
export const Clock = React.memo(function Clock({ sinceMs }: { sinceMs: number }) {
  const [since, setSince] = React.useState(sinceMs);
  if (Math.abs(sinceMs - since) > 1_500) setSince(sinceMs);
  const words = () => durationWords((Date.now() - since) / 1_000);
  return <>{React.useSyncExternalStore(subscribeClock, words, words)}</>;
});

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** The last value from when the page could be seen, so that a hidden page draws nothing. */
export function useWhileVisible<T>(value: T): T {
  const hidden = React.useSyncExternalStore(subscribeVisibility, isHidden, () => false);
  const [shown, setShown] = React.useState(value);
  if (!hidden && shown !== value) setShown(value);
  return hidden ? shown : value;
}
