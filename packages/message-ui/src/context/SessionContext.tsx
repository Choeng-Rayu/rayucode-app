import { useCompactionNotice, requestCompaction } from "../lib/compaction-notice";
import { ContextPanel, type PlanUsageRow } from "./ContextPanel";
import { loadContextSummary, loadContextUsage, readContextUsage } from "./context-usage";
import { showContextUsage, useContextUsage, type LiveContextUsage } from "./use-context-usage";

/** What an app has to offer so that a chat can show its context. */
export interface ContextHost {
  /** Runs a command of the engine and returns the data of its answer. */
  ask: (
    sessionId: string,
    command: "context" | "autocompact",
    args: string[],
  ) => Promise<unknown>;
  /** `keep` is what the user wants the summary to keep. Can be empty. */
  compact: (
    sessionId: string,
    keep: string,
  ) => Promise<{ ok: boolean; message?: string; error?: string; outcomeFollows?: boolean }>;
}

/** The live context of a chat. Every place that shows it shares one request. */
export function useSessionContext(
  sessionId: string | null | undefined,
  host: ContextHost,
): LiveContextUsage {
  return useContextUsage(sessionId, (id) =>
    loadContextUsage((args) => host.ask(id, "context", args)),
  );
}

export interface SessionContextPanelProps {
  sessionId: string;
  host: ContextHost;
  /** How the app calls a model, e.g. "Opus 5.5". */
  labelOf?: (model: string) => string | undefined;
  /** The AI is working in this chat. */
  turnRunning?: boolean;
  planUsage?: readonly PlanUsageRow[];
  /** The user has asked for a compaction, so a popover can close. */
  onCompactStart?: () => void;
  /** An answer to show, such as why nothing was compacted. */
  onAnswer?: (answer: { ok: boolean; message: string }) => void;
  className?: string;
}

/** The {@link ContextPanel} of a chat, with everything it can do. */
export function SessionContextPanel({
  sessionId,
  host,
  labelOf,
  turnRunning,
  planUsage,
  onCompactStart,
  onAnswer,
  className,
}: SessionContextPanelProps) {
  const context = useSessionContext(sessionId, host);
  const compaction = useCompactionNotice(sessionId);

  const compact = async (keep: string) => {
    onCompactStart?.();
    try {
      const answer = await requestCompaction(sessionId, () => host.compact(sessionId, keep), {
        turnRunning,
      });
      // Without an answer, the notice above the input tells how it goes.
      if (answer) {
        const message = answer.message ?? answer.error ?? "";
        onAnswer?.({ ok: answer.ok, message });
      }
    } catch (error) {
      onAnswer?.({ ok: false, message: error instanceof Error ? error.message : String(error) });
    }
  };

  // The sizes are those of the model that the chat runs on. The user may have
  // picked another one for the next message.
  const model = context.usage?.model;
  return (
    <ContextPanel
      key={sessionId}
      usage={context.usage}
      error={context.error}
      modelLabel={model ? (labelOf?.(model) ?? model) : undefined}
      compacting={compaction?.status === "running" ? compaction.message : undefined}
      turnRunning={turnRunning}
      planUsage={planUsage}
      onReadSummary={() => loadContextSummary((args) => host.ask(sessionId, "context", args))}
      summaryVersion={context.compactions}
      onCompact={(keep) => void compact(keep)}
      onAutoCompact={async (size) => {
        const answer = await host.ask(sessionId, "autocompact", [String(size)]);
        showContextUsage(sessionId, readContextUsage(answer));
      }}
      className={className}
    />
  );
}
