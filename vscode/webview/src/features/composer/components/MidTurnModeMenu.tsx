import * as React from "react";
import { Check, ChevronDown, CornerDownRight, ListPlus } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui";
import { cn } from "@/lib";

export type MidTurnMode = "steer" | "queue";

const MODES = [
  {
    id: "steer",
    label: "Steer",
    description: "Rayu reads it at the next safe step and keeps working.",
    Icon: CornerDownRight,
  },
  {
    id: "queue",
    label: "Queue",
    description: "Waits, then sends when Rayu finishes.",
    Icon: ListPlus,
  },
] as const;

const ALT_ENTER = /mac/i.test(globalThis.navigator?.platform ?? "")
  ? "⌥ Enter"
  : "Alt+Enter";

export interface MidTurnModeMenuProps {
  value: MidTurnMode;
  onChange: (mode: MidTurnMode) => void;
  /** Puts the cursor back in the message box after a choice. */
  onChosen?: () => void;
  disabled?: boolean;
}

/** What Enter does while Rayu is working. Looks like the permission menu beside it. */
export function MidTurnModeMenu({
  value,
  onChange,
  onChosen,
  disabled = false,
}: MidTurnModeMenuProps) {
  const [open, setOpen] = React.useState(false);
  const chosenRef = React.useRef(false);
  const active = MODES.find((mode) => mode.id === value) ?? MODES[0];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          data-testid="midturn-mode-trigger"
          data-midturn-mode={active.id}
          aria-label={`While Rayu works: ${active.label}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={active.description}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2 py-[5px] text-xs font-medium whitespace-nowrap text-body transition-all outline-none select-none hover:border-premium hover:bg-active hover:text-ink hover:shadow-bevel-surface focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=open]:border-premium data-[state=open]:bg-active data-[state=open]:text-ink data-[state=open]:shadow-bevel-surface @min-[420px]/composer:px-2.5"
        >
          <active.Icon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="@max-[390px]/composer:hidden">{active.label}</span>
          <ChevronDown
            className={cn(
              "size-3 shrink-0 text-muted-ink transition-transform duration-150 @max-[340px]/composer:hidden",
              open && "rotate-180 text-body",
            )}
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="end"
        sideOffset={12}
        collisionPadding={8}
        onCloseAutoFocus={(event) => {
          if (!chosenRef.current) return;
          chosenRef.current = false;
          if (onChosen) {
            event.preventDefault();
            onChosen();
          }
        }}
        className="rayu-card-bevel w-[min(340px,calc(100vw-24px))] rounded-2xl border border-premium-hi bg-popover-solid px-0 pt-2 pb-2.5 shadow-rayu-2"
      >
        <div className="px-[18px] pt-2 pb-2.5 text-[13px] font-medium tracking-[-0.01em] text-muted-ink">
          While Rayu works
        </div>
        <div role="listbox" aria-label="While Rayu works" className="flex flex-col">
          {MODES.map(({ id, label, description, Icon }) => {
            const selected = id === active.id;
            return (
              <button
                key={id}
                type="button"
                role="option"
                aria-selected={selected}
                data-testid={`midturn-mode-${id}`}
                onClick={() => {
                  chosenRef.current = true;
                  onChange(id);
                  setOpen(false);
                }}
                className="mx-2 my-px flex w-[calc(100%-16px)] cursor-pointer items-center gap-3.5 rounded-[11px] border border-transparent px-2.5 py-2.5 text-left transition-colors hover:border-hairline hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Icon
                  className={cn(
                    "size-[18px] shrink-0",
                    selected ? "text-ink" : "text-muted-ink",
                  )}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm leading-tight font-medium text-ink">
                    {label}
                    <kbd className="rounded-full border border-hairline bg-active px-1.5 py-0.5 font-sans text-[10.5px] leading-tight font-medium text-body">
                      {selected ? "Enter" : ALT_ENTER}
                    </kbd>
                  </span>
                  <span className="mt-1 block text-xs leading-snug text-muted-ink">
                    {description}
                  </span>
                </span>
                <Check
                  className={cn(
                    "ml-1.5 size-4 shrink-0 text-ink",
                    selected ? "opacity-100" : "opacity-0",
                  )}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
