import * as React from "react";
import { ArrowUp, X } from "lucide-react";

import { cn } from "../../helpers/cn";
import { agentMark, type AgentDirectory } from "../agents";
import { isCoordinatorAgent } from "../helpers";
import type { SharedSwarmActionResult, SharedSwarmAgent } from "../types";
import { AgentMark, IconButton } from "./AgentParts";

const MAX_HEIGHT_PX = 160;
/** An @ at the start or after a space, and what is typed behind it, up to the cursor. */
const MENTION = /(?:^|\s)@([^\s@]{0,40})$/;

export interface WriteBoxProps {
  directory: AgentDirectory;
  /** Writes to this agent only. There is nothing to choose then. */
  onlyTo?: SharedSwarmAgent;
  canWriteToAll?: boolean;
  canWriteToOne?: boolean;
  onSend: (text: string, to: SharedSwarmAgent | null) => Promise<SharedSwarmActionResult>;
}

/** A line to all agents or, after an @, to one of them. */
export function WriteBox({
  directory,
  onlyTo,
  canWriteToAll = true,
  canWriteToOne = true,
  onSend,
}: WriteBoxProps) {
  const [text, setText] = React.useState("");
  const [chosenId, setChosenId] = React.useState<string | null>(null);
  const [mention, setMention] = React.useState<string | null>(null);
  const [at, setAt] = React.useState(0);
  const [isSending, setIsSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const listId = React.useId();

  const to = onlyTo ?? (chosenId ? directory.find(chosenId) : undefined);
  const canChoose = !onlyTo && canWriteToOne;
  // An agent that has ended can be woken with a message. One without a chat cannot read it.
  const found =
    canChoose && mention !== null
      ? directory.agents
          .filter((agent) => agent.state !== "not_started" && !agent.hasLeft)
          .filter((agent) =>
            `${directory.title(agent)} ${agent.name}`.toLowerCase().includes(mention.toLowerCase()),
          )
          .slice(0, 8)
      : [];
  const current = Math.min(at, Math.max(0, found.length - 1));
  const needsOne = !onlyTo && !canWriteToAll && !to;

  const readMention = (input: HTMLTextAreaElement) => {
    const typed = MENTION.exec(input.value.slice(0, input.selectionStart))?.[1];
    setMention(typed ?? null);
    setAt(0);
  };

  const choose = (agent: SharedSwarmAgent) => {
    const input = inputRef.current;
    const cursor = input?.selectionStart ?? text.length;
    setText(
      (text.slice(0, cursor).replace(MENTION, "") + text.slice(cursor)).replace(/^\s+/, ""),
    );
    setChosenId(agent.id);
    setMention(null);
    input?.focus();
  };

  const send = async () => {
    const message = text.trim();
    if (!message || isSending) return;
    if (needsOne) {
      setError("Type @ and choose an agent first.");
      return;
    }
    setIsSending(true);
    setError(null);
    try {
      const result = await onSend(message, to ?? null);
      if (result.ok) {
        setText("");
        if (inputRef.current) inputRef.current.style.height = "";
      } else {
        setError(result.error);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The message was not sent.");
    }
    setIsSending(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (found.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setAt((current + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        choose(found[current]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    if (event.key === "Backspace" && !text && chosenId) {
      setChosenId(null);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const placeholder = to
    ? `Write to ${directory.title(to)}`
    : canWriteToAll
      ? canChoose
        ? "Write to all agents, or type @ for one"
        : "Write to all agents"
      : "Type @ and choose an agent";

  return (
    <form
      data-testid="write-box"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      className="relative mx-auto w-full max-w-[760px] shrink-0 px-3 pt-1 pb-3"
    >
      {found.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Agents"
          className="absolute right-3 bottom-full left-3 z-30 m-0 mb-1 max-h-[260px] max-w-[360px] list-none overflow-y-auto rounded-xl border border-premium-hi bg-popover-solid p-1 shadow-rayu-2"
        >
          {found.map((agent, index) => {
            const nickname = directory.nickname(agent);
            return (
              <li
                key={agent.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === current}
                data-testid={`write-to-${agent.id}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setAt(index)}
                onClick={() => choose(agent)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-ink",
                  index === current && "bg-active",
                )}
              >
                <AgentMark
                  mark={agentMark(agent)}
                  isMain={isCoordinatorAgent(agent)}
                  className="size-6 rounded-[7px] text-[13px]"
                />
                <span className="min-w-0 truncate">{directory.title(agent)}</span>
                {nickname && <span className="shrink-0 text-[11px] text-faint">{nickname}</span>}
              </li>
            );
          })}
        </ul>
      )}
      <div
        className={cn(
          "flex items-end gap-1.5 rounded-[14px] border bg-raised py-1.5 pr-1.5 pl-3 transition-colors focus-within:border-brand",
          error ? "border-danger/60" : "border-premium",
        )}
      >
        {to && !onlyTo && (
          <span className="mb-[3px] inline-flex h-6 max-w-[45%] shrink-0 items-center gap-1 rounded-[7px] bg-active pr-0.5 pl-2 text-[12px] font-medium text-ink">
            <span className="truncate">{directory.title(to)}</span>
            <IconButton
              label="Write to all agents again"
              onClick={() => {
                setChosenId(null);
                inputRef.current?.focus();
              }}
              className="size-5 rounded-[5px]"
            >
              <X className="size-3" aria-hidden="true" />
            </IconButton>
          </span>
        )}
        <textarea
          ref={inputRef}
          rows={1}
          role={canChoose ? "combobox" : undefined}
          aria-autocomplete={canChoose ? "list" : undefined}
          aria-expanded={canChoose ? found.length > 0 : undefined}
          aria-controls={found.length > 0 ? listId : undefined}
          aria-activedescendant={found.length > 0 ? `${listId}-${current}` : undefined}
          aria-label={placeholder}
          aria-invalid={Boolean(error)}
          data-testid="write-box-input"
          value={text}
          placeholder={placeholder}
          onChange={(event) => {
            const input = event.target;
            setText(input.value);
            setError(null);
            readMention(input);
            input.style.height = "auto";
            input.style.height = `${Math.min(input.scrollHeight, MAX_HEIGHT_PX)}px`;
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setMention(null)}
          className="max-h-[160px] min-h-[30px] min-w-0 flex-1 resize-none bg-transparent py-[5px] text-[13px] leading-5 text-ink placeholder:text-muted-ink focus:outline-none"
        />
        <button
          type="submit"
          aria-label="Send"
          title="Send"
          data-testid="write-box-send"
          disabled={!text.trim() || isSending}
          className="grid size-[30px] shrink-0 cursor-pointer place-items-center rounded-full bg-brand text-brand-ink transition-colors hover:bg-brand-bright focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:bg-control disabled:text-muted-ink"
        >
          <ArrowUp className="size-4" strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      {error && (
        <p role="alert" data-testid="write-box-error" className="m-0 px-1 pt-1.5 text-[12px] text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
