import type { ReactNode } from "react";
import { Bot, ChevronRight } from "lucide-react";

import { cn } from "../helpers/cn";
import { subagentCount } from "../lib/agent-chats";

export interface AgentChatsToggleProps {
  /** Title of the chat that started the agents. */
  chat: string;
  count: number;
  /** How many of them are working right now. */
  working?: number;
  open: boolean;
  onToggle: () => void;
}

/** Shows or hides the agents of a chat, and says how many there are. */
export function AgentChatsToggle({
  chat,
  count,
  working = 0,
  open,
  onToggle,
}: AgentChatsToggleProps) {
  const agents = subagentCount(count);
  return (
    <button
      type="button"
      data-testid="agent-chats-toggle"
      aria-expanded={open}
      aria-label={`${open ? "Hide" : "Show"} ${agents} of ${chat}`}
      title={working > 0 ? `${agents}, ${working} working` : agents}
      onClick={onToggle}
      className={cn(
        "inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1 font-mono text-[10px] tabular-nums transition-colors hover:bg-active hover:text-ink",
        working > 0 ? "text-brand-text" : "text-muted-ink",
      )}
    >
      <Bot className="size-3" strokeWidth={1.65} aria-hidden="true" />
      {count}
      <ChevronRight
        className={cn(
          "size-3 transition-transform motion-reduce:transition-none",
          open && "rotate-90",
        )}
        aria-hidden="true"
      />
    </button>
  );
}

/** The agents of a chat, tied to the row above them. */
export function AgentChatList({
  chat,
  children,
}: {
  chat: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      data-testid="agent-chats"
      aria-label={`Subagents of ${chat}`}
      className="ml-4 flex flex-col gap-px border-l border-hairline pl-1"
    >
      {children}
    </div>
  );
}

/**
 * Marks the chat of an agent. `startedBy` is for places where the chat that
 * started it is not right above, like the results of a search.
 */
export function AgentChatMark({
  startedBy,
  failed,
}: {
  startedBy?: string;
  failed?: boolean;
}) {
  const label = [
    startedBy ? `Subagent of ${startedBy}` : "Subagent",
    failed ? "did not finish" : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn("shrink-0", failed ? "text-danger" : "text-muted-ink")}
    >
      <Bot className="size-3" strokeWidth={1.65} aria-hidden="true" />
    </span>
  );
}
