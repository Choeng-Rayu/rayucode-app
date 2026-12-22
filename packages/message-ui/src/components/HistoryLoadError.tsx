import * as React from "react";

export interface HistoryLoadErrorProps {
  onRetry: () => void;
}

/**
 * Shown in place of the chat when a session's history could not be loaded.
 * An empty chat would look like the conversation was lost.
 */
export function HistoryLoadError({
  onRetry,
}: HistoryLoadErrorProps): React.JSX.Element {
  return (
    <div
      role="alert"
      data-testid="history-load-error"
      className="mx-auto flex max-w-[420px] flex-col items-center gap-3 py-16 text-center"
    >
      <p className="m-0 text-[14px] font-semibold text-ink">
        Couldn’t load this chat
      </p>
      <p className="m-0 text-[13px] leading-[1.55] text-body">
        Your messages are still saved. The Rayu engine may be restarting, so try
        again in a moment.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex cursor-pointer items-center rounded-full border border-hairline bg-pane px-3.5 py-1.5 text-xs font-medium text-body transition-colors hover:border-premium hover:bg-hover hover:text-ink"
      >
        Try Again
      </button>
    </div>
  );
}
