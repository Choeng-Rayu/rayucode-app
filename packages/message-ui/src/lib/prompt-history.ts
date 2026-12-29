import * as React from "react";

/** The prompts of this user, the oldest first. Like the history of a terminal, for all chats together. */
interface SentPrompt {
  text: string;
  /** Not known yet for the first message of a chat. */
  chat?: string;
}

const STORAGE_KEY = "rayu-prompt-history";
const MAX_PROMPTS = 100;
/** A pasted log does not belong here. */
const MAX_LENGTH = 20_000;

let sent: SentPrompt[] | null = null;

function readSent(): SentPrompt[] {
  if (sent) return sent;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    sent = Array.isArray(saved)
      ? saved.filter((item): item is SentPrompt => typeof item?.text === "string")
      : [];
  } catch {
    sent = [];
  }
  return sent;
}

export function rememberPrompt(text: string, chat?: string | null): void {
  const prompt = text.trim();
  if (!prompt || prompt.length > MAX_LENGTH) return;
  const others = readSent().filter((item) => item.text !== prompt || item.chat !== (chat ?? undefined));
  sent = [...others, { text: prompt, ...(chat ? { chat } : {}) }].slice(-MAX_PROMPTS);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sent));
  } catch {
    // It still works until the page is closed.
  }
}

/** The prompts of this chat come last, because arrow up starts there. */
export function listPrompts(chat?: string | null, savedInChat: readonly string[] = []): string[] {
  const all = readSent();
  const own = [
    ...savedInChat.map((text) => text.trim()).filter(Boolean),
    ...(chat ? all.filter((item) => item.chat === chat).map((item) => item.text) : []),
  ];
  const others = all.filter((item) => !chat || item.chat !== chat).map((item) => item.text);
  // Each prompt once, where it was used last.
  return [...new Set([...others, ...own].reverse())].reverse();
}

/** Without line breaks, neither typed ones nor those of a narrow window. */
function isOneLine(input: HTMLTextAreaElement): boolean {
  if (input.value.includes("\n")) return false;
  const style = window.getComputedStyle(input);
  const line = parseFloat(style.lineHeight);
  if (!line) return true;
  const height = input.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return height < line * 1.9;
}

export interface PromptHistoryOptions {
  chat?: string | null;
  /** What the user has sent in this chat before, the oldest first. */
  getSavedPrompts?: () => readonly string[];
  onRecall: (text: string) => void;
}

/**
 * Arrow up and down go through earlier prompts, as in a terminal. What was being written
 * comes back at the end. Returns whether the key was used for that.
 */
export function usePromptHistory({ chat, getSavedPrompts, onRecall }: PromptHistoryOptions) {
  const place = React.useRef<{ prompts: string[]; index: number; draft: string } | null>(null);
  React.useEffect(() => {
    place.current = null;
  }, [chat]);

  return (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const isUp = event.key === "ArrowUp";
    if (!isUp && event.key !== "ArrowDown") return false;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    const input = event.currentTarget;
    const { value, selectionStart, selectionEnd } = input;
    if (selectionStart !== selectionEnd) return false;

    let now = place.current;
    if (now && now.prompts[now.index] !== value) now = place.current = null;
    const isAtEnd = Boolean(now) && selectionStart === value.length;
    // In a longer text, the arrows first move through its lines.
    if (!isAtEnd && !isOneLine(input) && !(isUp && selectionStart === 0)) return false;

    if (!now) {
      if (!isUp) return false;
      const prompts = listPrompts(chat, getSavedPrompts?.()).filter((text) => text !== value.trim());
      if (prompts.length === 0) return false;
      now = { prompts, index: prompts.length, draft: value };
    }
    event.preventDefault();
    const index = isUp ? Math.max(0, now.index - 1) : now.index + 1;
    if (index === now.index) return true;
    if (index >= now.prompts.length) {
      place.current = null;
      onRecall(now.draft);
      return true;
    }
    place.current = { ...now, index };
    onRecall(now.prompts[index]!);
    return true;
  };
}
