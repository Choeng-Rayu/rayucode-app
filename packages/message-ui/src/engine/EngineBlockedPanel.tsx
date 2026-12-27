import type { ComponentType, ReactNode } from "react";
import { Loader2, ShieldAlert } from "lucide-react";

/** Why Windows does not start the engine. "restart": Smart App Control is off, but Windows still blocks it. */
export type EngineBlock = "smart-app-control" | "restart" | "other";

export interface EngineBlockedPanelProps {
  block: EngineBlock;
  /** The engine is starting right now. */
  isTrying: boolean;
  onOpenSecurity: () => void;
  onTryAgain: () => void;
  /** Leaves this page, for example to look at the settings. */
  onSkip?: () => void;
  /** The button of the app. */
  components: {
    Button: ComponentType<{
      type?: "button";
      variant?: "primary" | "outline" | "ghost";
      disabled?: boolean;
      onClick?: () => void;
      children?: ReactNode;
    }>;
  };
}

const WORDS: Record<EngineBlock, { title: string; about: string }> = {
  "smart-app-control": {
    title: "Windows blocks the Rayu engine",
    about:
      "Smart App Control only lets programs run that Microsoft trusts. The Rayu engine has no signature yet, so Windows stops it, and RayuCode cannot work without it.",
  },
  restart: {
    title: "Restart your PC once",
    about:
      "Smart App Control is off now, but Windows still blocks the Rayu engine. It should start after a restart.",
  },
  other: {
    title: "Windows does not start the Rayu engine",
    about:
      "An antivirus or a rule of your company can be the reason. Allow RayuCode there, or ask your IT. Then try again.",
  },
};

const STEPS = [
  "Open Windows Security with the button below.",
  "Go to “App & browser control”, then “Smart App Control settings”, and choose “Off”.",
  "Come back here. RayuCode starts by itself.",
];

/** What to do when Windows refuses to start the engine. */
export function EngineBlockedPanel({
  block,
  isTrying,
  onOpenSecurity,
  onTryAgain,
  onSkip,
  components: { Button },
}: EngineBlockedPanelProps) {
  const { title, about } = WORDS[block];
  const isSmartAppControl = block === "smart-app-control";
  return (
    <section
      data-testid="engine-blocked"
      data-block={block}
      aria-labelledby="engine-blocked-title"
      className="@container flex w-full max-w-[520px] flex-col gap-5 text-[13px] leading-[1.5] text-body"
    >
      <span className="grid size-11 place-items-center rounded-xl border border-hairline bg-inset text-warn">
        <ShieldAlert className="size-5" aria-hidden="true" />
      </span>
      <div>
        <h1
          id="engine-blocked-title"
          className="text-[22px] leading-tight font-medium tracking-[-0.02em] text-balance text-ink"
        >
          {title}
        </h1>
        <p className="mt-2 text-pretty text-muted-ink">{about}</p>
      </div>

      {isSmartAppControl ? (
        <ol className="flex flex-col gap-3 rounded-xl border border-hairline bg-pane p-4">
          {STEPS.map((step, index) => (
            <li key={step} className="flex gap-3">
              <span
                className="grid size-5 shrink-0 place-items-center rounded-full bg-inset text-[11px] font-medium text-muted-ink"
                aria-hidden="true"
              >
                {index + 1}
              </span>
              <span className="text-ink">{step}</span>
            </li>
          ))}
        </ol>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {isSmartAppControl ? (
          <Button type="button" variant="primary" onClick={onOpenSecurity}>
            Open Windows Security
          </Button>
        ) : null}
        <Button
          type="button"
          variant={isSmartAppControl ? "outline" : "primary"}
          disabled={isTrying}
          onClick={onTryAgain}
        >
          {isTrying ? "Trying..." : "Try again"}
        </Button>
        {onSkip ? (
          <Button type="button" variant="ghost" onClick={onSkip}>
            Continue without it
          </Button>
        ) : null}
      </div>

      {isSmartAppControl ? (
        <>
          <p role="status" className="flex items-center gap-2 text-xs text-muted-ink">
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            Waiting until Smart App Control is off
          </p>
          <p className="border-t border-hairline-soft pt-4 text-xs text-pretty text-muted-ink">
            Good to know: Smart App Control then no longer checks your other apps either. On older
            versions of Windows 11 you can only turn it on again by resetting the PC.
          </p>
        </>
      ) : null}
    </section>
  );
}
