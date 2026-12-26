import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Loader2 } from "lucide-react";

import { EditorialMarkdown } from "../components/EditorialMarkdown";
import { cn } from "../helpers/cn";
import {
  compactsSoon,
  contextPercent,
  shortTokens,
  type ContextPartId,
  type ContextUsage,
} from "./context-usage";

const COLORS: Record<ContextPartId, string> = {
  summary: "bg-info/50",
  messages: "bg-info",
  files: "bg-pill-edit-fg",
  memories: "bg-faint",
  built_in_tools: "bg-pill-think-fg",
  mcp_tools: "bg-warn",
  skills: "bg-brand",
  system_prompt: "bg-muted-ink",
  instruction_files: "bg-pill-grep-fg",
};
/** The rest of a long list only makes the panel longer. */
const ITEMS_SHOWN = 12;
/** The engine refuses less than this, because a summary would not be shorter. */
const WORTH_COMPACTING = 5_000;

export interface PlanUsageRow {
  label: string;
  usedPercent: number;
  /** For example "Resets at 1:10 AM". */
  detail?: string;
}

export interface ContextPanelProps {
  usage: ContextUsage | null;
  error?: string | null;
  /** How the app calls the model, e.g. "Opus 5.5". */
  modelLabel?: string;
  /** How the compaction that is running goes, if there is one. */
  compacting?: string;
  /** The AI is working in this chat. */
  turnRunning?: boolean;
  planUsage?: readonly PlanUsageRow[];
  /** What the AI gets instead of the compacted messages. */
  onReadSummary?: () => Promise<string>;
  /** Changes when there is another summary to read. */
  summaryVersion?: number;
  /** `keep` is what the user wants the summary to keep. */
  onCompact?: (keep: string) => void;
  onAutoCompact?: (size: number | "auto") => void | Promise<void>;
  className?: string;
}

/** What fills the context of a chat, and what the user can do about it. */
export function ContextPanel({
  usage,
  error,
  modelLabel,
  compacting,
  turnRunning = false,
  planUsage = [],
  onReadSummary,
  summaryVersion,
  onCompact,
  onAutoCompact,
  className,
}: ContextPanelProps) {
  return (
    <div
      data-testid="context-panel"
      className={cn("flex flex-col gap-3 text-[12.5px] text-body", className)}
    >
      {usage ? (
        <>
          <Summary usage={usage} />
          <Parts usage={usage} onReadSummary={onReadSummary} summaryVersion={summaryVersion} />
          {usage.autoCompact && onAutoCompact ? (
            <AutoCompactSizes
              auto={usage.autoCompact}
              modelLabel={modelLabel}
              onChoose={onAutoCompact}
            />
          ) : null}
          {onCompact ? (
            <CompactNow
              usage={usage}
              compacting={compacting}
              turnRunning={turnRunning}
              onCompact={onCompact}
            />
          ) : null}
        </>
      ) : (
        <p className="text-muted-ink">
          {error ?? "Send a message to see what fills the context."}
        </p>
      )}
      {planUsage.length > 0 ? <PlanUsage rows={planUsage} /> : null}
    </div>
  );
}

function Summary({ usage }: { usage: ContextUsage }) {
  const auto = usage.autoCompact;
  const used = `${Math.round(contextPercent(usage))}% used`;
  const width = (tokens: number) => `${Math.min(100, contextPercent(usage, tokens))}%`;
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="font-medium text-ink">Context window</h3>
        <span className="tabular-nums">{used}</span>
      </div>
      <div className="relative">
        <div
          role="img"
          aria-label={`Context window: ${used}`}
          className="flex h-1.5 gap-px overflow-hidden rounded-full bg-active"
        >
          {usage.parts.map((part) => (
            <span
              key={part.id}
              style={{ width: width(part.tokens) }}
              className={cn("h-full shrink-0", COLORS[part.id])}
            />
          ))}
        </div>
        {auto ? (
          <span
            data-testid="context-auto-compact-mark"
            style={{ left: width(auto.at) }}
            className="absolute -top-1 h-3.5 w-0.5 -translate-x-1/2 rounded-full bg-warn"
          />
        ) : null}
      </div>
      <div className="mt-2 flex justify-between gap-3 text-[11.5px] text-muted-ink tabular-nums">
        <span>
          {usage.measured ? "" : "about "}
          {shortTokens(usage.used)} of {shortTokens(usage.window)} tokens
        </span>
        {auto ? (
          <span className={cn(compactsSoon(usage) && "text-warn")}>
            auto-compact at {shortTokens(auto.at)}
          </span>
        ) : null}
      </div>
    </section>
  );
}

function Numbers({ usage, tokens }: { usage: ContextUsage; tokens: number }) {
  return (
    <>
      <span className="text-right text-muted-ink tabular-nums">{shortTokens(tokens)}</span>
      <span className="text-right text-muted-ink tabular-nums">
        {contextPercent(usage, tokens).toFixed(1)}%
      </span>
    </>
  );
}

const ROW = "grid grid-cols-[8px_minmax(0,1fr)_52px_46px] items-center gap-2.5 py-1";

const DETAILS =
  "mb-1 ml-[18px] max-h-44 overflow-y-auto rounded-lg border border-hairline bg-inset px-2.5 py-2 text-[11.5px]";

/** The size of the other details, instead of that of a chat. */
const SMALL_TEXT =
  "gap-1.5 text-[11.5px] leading-[1.5] [&_:is(ol,ul,p)]:text-[11.5px] [&_:is(ol,ul,p)]:leading-[1.5] [&_:is(ol,ul)]:gap-1 [&_:is(ol,ul)]:pl-4";

function SummaryText({ id, load }: { id: string; load: () => Promise<string> }) {
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(load);
  useEffect(() => {
    let current = true;
    latest.current().then(
      (answer) => current && setSummary(answer),
      (reason: unknown) =>
        current && setError(reason instanceof Error ? reason.message : String(reason)),
    );
    return () => {
      current = false;
    };
  }, []);
  return (
    <div id={id} data-testid="context-summary" className={DETAILS}>
      {summary !== null ? (
        <EditorialMarkdown content={summary} className={SMALL_TEXT} />
      ) : (
        <span className="text-muted-ink">{error ?? "Loading the summary"}</span>
      )}
    </div>
  );
}

function Parts({
  usage,
  onReadSummary,
  summaryVersion,
}: Pick<ContextPanelProps, "onReadSummary" | "summaryVersion"> & { usage: ContextUsage }) {
  const [open, setOpen] = useState<ContextPartId | null>(null);
  const listId = useId();
  return (
    <ul className="flex flex-col">
      {usage.parts.map((part) => {
        const expanded = open === part.id;
        const readSummary = part.id === "summary" ? onReadSummary : undefined;
        const opens = readSummary !== undefined || (part.id !== "summary" && part.items.length > 0);
        const detailsId = `${listId}-${part.id}`;
        const rest = part.items.slice(ITEMS_SHOWN);
        const row = (
          <>
            <span className={cn("size-2 rounded-full", COLORS[part.id])} aria-hidden="true" />
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate">{part.label}</span>
              {opens ? (
                <ChevronRight
                  className={cn(
                    "size-3 shrink-0 text-faint transition-transform duration-150",
                    expanded && "rotate-90",
                  )}
                  aria-hidden="true"
                />
              ) : null}
            </span>
            <Numbers usage={usage} tokens={part.tokens} />
          </>
        );
        return (
          <li key={part.id} data-testid={`context-part-${part.id}`}>
            {opens ? (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={detailsId}
                onClick={() => setOpen(expanded ? null : part.id)}
                className={cn(
                  ROW,
                  "w-full cursor-pointer rounded-md text-left outline-none hover:text-ink focus-visible:text-ink",
                )}
              >
                {row}
              </button>
            ) : (
              <div className={ROW}>{row}</div>
            )}
            {expanded && readSummary ? (
              <SummaryText key={summaryVersion} id={detailsId} load={readSummary} />
            ) : null}
            {expanded && !readSummary ? (
              <ul id={detailsId} className={cn(DETAILS, "flex flex-col gap-1")}>
                {part.items.slice(0, ITEMS_SHOWN).map((item) => (
                  <li key={item.name} className="flex justify-between gap-3">
                    <span className="truncate" title={item.name}>
                      {item.name}
                    </span>
                    <span className="shrink-0 text-muted-ink tabular-nums">
                      {shortTokens(item.tokens)}
                    </span>
                  </li>
                ))}
                {rest.length > 0 ? (
                  <li className="flex justify-between gap-3 text-muted-ink">
                    <span>{rest.length} more</span>
                    <span className="tabular-nums">
                      {shortTokens(rest.reduce((sum, item) => sum + item.tokens, 0))}
                    </span>
                  </li>
                ) : null}
              </ul>
            ) : null}
          </li>
        );
      })}
      <li className={ROW}>
        <span className="size-2 rounded-full bg-active" aria-hidden="true" />
        <span>Free space</span>
        <Numbers usage={usage} tokens={Math.max(0, usage.window - usage.used)} />
      </li>
    </ul>
  );
}

function AutoCompactSizes({
  auto,
  modelLabel,
  onChoose,
}: {
  auto: NonNullable<ContextUsage["autoCompact"]>;
  modelLabel?: string;
  onChoose: (size: number | "auto") => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sizes = [...new Set([...auto.sizes, ...(auto.chosen ? [auto.at] : [])])].sort(
    (a, b) => a - b,
  );
  const choose = async (size: number | "auto") => {
    setBusy(true);
    setError(null);
    try {
      await onChoose(size);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const chip = (size: number | "auto", label: string, active: boolean) => (
    <button
      key={size}
      type="button"
      role="radio"
      aria-checked={active}
      disabled={busy}
      onClick={() => void choose(size)}
      className={cn(
        "cursor-pointer rounded-full border px-2 py-0.5 text-[11.5px] tabular-nums transition-colors outline-none focus-visible:border-brand disabled:opacity-60",
        active
          ? "border-brand/50 bg-brand-soft text-brand-text"
          : "border-hairline text-muted-ink hover:bg-active hover:text-ink",
      )}
    >
      {label}
    </button>
  );
  const why = error
    ? error
    : auto.priceStep && auto.at > auto.priceStep
      ? `Above ${shortTokens(auto.priceStep)} this model costs more.`
      : auto.priceStep && !auto.chosen
        ? `Because above ${shortTokens(auto.priceStep)} this model costs more.`
        : null;
  return (
    <section className="border-t border-hairline pt-3">
      <h3 className="mb-2 text-ink">
        Auto-compact{modelLabel ? <span className="text-muted-ink"> for {modelLabel}</span> : null}
      </h3>
      <div role="radiogroup" aria-label="Auto-compact at" className="flex flex-wrap gap-1.5">
        {chip("auto", `Automatic · ${shortTokens(auto.automatic)}`, !auto.chosen)}
        {sizes.map((size) => chip(size, shortTokens(size), auto.chosen && auto.at === size))}
      </div>
      {why ? (
        <p className={cn("mt-2 text-[11.5px]", error ? "text-danger" : "text-muted-ink")}>{why}</p>
      ) : null}
    </section>
  );
}

function CompactNow({
  usage,
  compacting,
  turnRunning,
  onCompact,
}: {
  usage: ContextUsage;
  compacting?: string;
  turnRunning: boolean;
  onCompact: (keep: string) => void;
}) {
  const [keep, setKeep] = useState("");
  const freed = usage.compactable;
  // An older engine ignores what to keep, and does not answer during a turn.
  const older = freed === undefined;
  const nothing = !older && freed < WORTH_COMPACTING;
  const disabled = compacting !== undefined || nothing || (older && turnRunning);
  const about = compacting
    ? compacting
    : nothing
      ? "Nothing to gain yet. The last 10 messages stay in any case."
      : older
        ? turnRunning
          ? "The AI is working. You can compact when it has finished."
          : "Older messages become a short summary."
        : `Frees about ${shortTokens(freed)}. Older messages become a short summary${
            turnRunning ? ", as soon as the AI has finished" : ""
          }.`;
  return (
    <form
      className="flex flex-col gap-2 border-t border-hairline pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        // The composer behind the panel is a form as well.
        event.stopPropagation();
        onCompact(keep.trim());
        setKeep("");
      }}
    >
      <div className="flex gap-2">
        {older ? null : (
          <input
            value={keep}
            onChange={(event) => setKeep(event.target.value)}
            disabled={disabled}
            aria-label="What the summary has to keep"
            placeholder="What to keep (optional)"
            className="min-w-0 flex-1 rounded-lg border border-hairline bg-inset px-2.5 py-1.5 text-[12.5px] text-ink outline-none placeholder:text-faint focus:border-brand/50 disabled:opacity-60"
          />
        )}
        <button
          type="submit"
          disabled={disabled}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-hairline-strong bg-active px-3 py-1.5 font-medium text-ink transition-colors outline-none hover:bg-hover focus-visible:border-brand/50 disabled:cursor-default disabled:opacity-60",
            older && "flex-1",
          )}
        >
          {compacting ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          {compacting ? "Compacting" : "Compact now"}
        </button>
      </div>
      <p className="text-[11.5px] text-muted-ink">{about}</p>
    </form>
  );
}

function PlanUsage({ rows }: { rows: readonly PlanUsageRow[] }): ReactNode {
  return (
    <section className="flex flex-col gap-2.5 border-t border-hairline pt-3">
      <h3 className="text-ink">Plan usage</h3>
      {rows.map((row) => {
        const used = Math.min(100, Math.max(0, Math.round(row.usedPercent)));
        return (
          <div key={row.label}>
            <div className="mb-1.5 flex justify-between gap-3">
              <span>
                {row.label}
                {row.detail ? <span className="text-muted-ink"> · {row.detail}</span> : null}
              </span>
              <span className="shrink-0 text-muted-ink tabular-nums">{used}% used</span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-active">
              <div
                style={{ width: `${used}%` }}
                className={cn("h-full rounded-full", used >= 90 ? "bg-warn" : "bg-brand")}
              />
            </div>
          </div>
        );
      })}
    </section>
  );
}
