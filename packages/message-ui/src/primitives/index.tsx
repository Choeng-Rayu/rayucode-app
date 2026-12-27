import * as React from "react";
import { Check, X } from "lucide-react";

import { cn } from "../helpers/cn";

export interface UiButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "outline" | "ghost" | "destructive";
  size?: "xs" | "sm" | "icon-xs";
}

export function UiButton({
  variant = "default",
  size = "sm",
  type = "button",
  className,
  ...props
}: UiButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
        variant === "default" &&
          "border-hairline-strong bg-raised text-ink hover:bg-hover",
        variant === "primary" &&
          "border-brand/50 bg-brand text-brand-ink shadow-bevel-primary hover:bg-brand-bright",
        variant === "outline" &&
          "border-hairline-strong bg-inset text-ink hover:bg-hover",
        variant === "ghost" &&
          "border-transparent bg-transparent text-muted-ink hover:bg-hover hover:text-ink",
        variant === "destructive" &&
          "border-danger/35 bg-danger-soft text-danger hover:bg-danger hover:text-canvas",
        size === "xs" && "h-6 px-2 text-[11px]",
        size === "sm" && "h-7 px-2.5 text-xs",
        size === "icon-xs" && "size-6 p-0 text-xs",
        className,
      )}
      {...props}
    />
  );
}

export interface UiBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: "default" | "outline" | "brand" | "info" | "warn" | "danger";
}

export function UiBadge({
  variant = "default",
  className,
  ...props
}: UiBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
        variant === "default" && "border-hairline bg-raised text-body",
        variant === "outline" && "border-hairline-strong bg-inset text-muted-ink",
        variant === "brand" && "border-brand/35 bg-brand-soft text-brand-text",
        variant === "info" && "border-info/35 bg-info-soft text-info",
        variant === "warn" && "border-warn/35 bg-warn-soft text-warn",
        variant === "danger" && "border-danger/35 bg-danger-soft text-danger",
        className,
      )}
      {...props}
    />
  );
}

export interface UiTooltipProps {
  content: React.ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  contentClassName?: string;
  children: React.ReactNode;
}

export function UiTooltip({
  content,
  side = "top",
  align = "center",
  contentClassName,
  children,
}: UiTooltipProps) {
  const [open, setOpen] = React.useState(false);

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && content ? (
        <span
          role="tooltip"
          className={cn(
            "pointer-events-none absolute z-50 w-max max-w-[260px] rounded-xl border border-premium-hi bg-popover-solid px-3 py-1.5 text-left text-xs text-ink shadow-bevel-card shadow-rayu-2",
            side === "top" ? "bottom-full mb-2" : "top-full mt-2",
            align === "start" && "left-0",
            align === "center" && "left-1/2 -translate-x-1/2",
            align === "end" && "right-0",
            contentClassName,
          )}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}

export interface UiDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testId?: string;
  className?: string;
  children: React.ReactNode;
}

export function UiDialog({
  open,
  onOpenChange,
  testId,
  className,
  children,
}: UiDialogProps) {
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenChange, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/70 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onOpenChange(false);
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid={testId}
        className={cn(
          "rayu-card-bevel relative flex w-full max-w-[500px] flex-col gap-3 rounded-2xl border border-premium-hi bg-popover-solid p-5 text-ink shadow-rayu-2",
          className,
        )}
      >
        <button
          type="button"
          aria-label="Close dialog"
          onClick={() => onOpenChange(false)}
          className="absolute top-3.5 right-3.5 grid size-7 cursor-pointer place-items-center rounded-lg text-muted-ink transition-colors hover:bg-hover hover:text-ink"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
        {children}
      </div>
    </div>
  );
}

export interface UiDropdownItem {
  id: string;
  label: React.ReactNode;
  /** Without it the item is a line of text. */
  onSelect?: () => void;
  testId?: string;
  active?: boolean;
  /** The item switches something on and off, and shows a check mark while it is on. */
  checked?: boolean;
  disabled?: boolean;
  /** Draws a line above the item. */
  startsGroup?: boolean;
}

export interface UiDropdownMenuProps {
  trigger: (props: {
    open: boolean;
    toggle: () => void;
  }) => React.ReactNode;
  items: UiDropdownItem[];
  align?: "start" | "end";
  label?: string;
  menuClassName?: string;
}

const MENU_ITEMS = '[role^="menuitem"]:not(:disabled)';

/** A menu at the bottom of the window opens upwards. */
function placeMenu(menu: HTMLDivElement | null): void {
  const box = menu?.getBoundingClientRect();
  if (!menu || !box || box.bottom <= window.innerHeight - 8 || box.top < box.height + 48) return;
  menu.style.top = "auto";
  menu.style.bottom = "calc(100% + 6px)";
}

export function UiDropdownMenu({
  trigger,
  items,
  align = "end",
  label,
  menuClassName,
}: UiDropdownMenuProps) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  const close = (andFocusTrigger: boolean) => {
    setOpen(false);
    if (andFocusTrigger) rootRef.current?.querySelector("button")?.focus();
  };

  React.useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>(MENU_ITEMS)?.focus();
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        rootRef.current?.querySelector("button")?.focus();
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>(MENU_ITEMS)];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown"
        ? at + 1
        : e.key === "ArrowUp"
          ? at - 1 + (at < 0 ? all.length + 1 : 0)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? all.length - 1
              : null;
    if (next === null || all.length === 0) return;
    e.preventDefault();
    all[(next + all.length) % all.length]?.focus();
  };

  return (
    <div ref={rootRef} className="relative inline-flex">
      {trigger({ open, toggle: () => setOpen((prev) => !prev) })}
      {open && (
        <div
          ref={placeMenu}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={cn(
            "absolute top-full z-50 mt-1.5 flex min-w-[200px] flex-col gap-0.5 rounded-xl border border-premium-hi bg-popover-solid p-1 text-xs text-ink shadow-bevel-card shadow-rayu-2",
            align === "end" ? "right-0" : "left-0",
            menuClassName,
          )}
        >
          {items.map((item) => (
            <React.Fragment key={item.id}>
              {item.startsGroup && (
                <div role="separator" className="mx-1 my-0.5 h-px shrink-0 bg-hairline" />
              )}
              {item.onSelect ? (
                <button
                  type="button"
                  role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                  aria-checked={item.checked}
                  data-testid={item.testId}
                  data-active={item.active ? "true" : undefined}
                  disabled={item.disabled}
                  onClick={() => {
                    close(true);
                    item.onSelect?.();
                  }}
                  className={cn(
                    "flex w-full shrink-0 cursor-pointer items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition-colors hover:bg-hover focus:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent",
                    item.active && "bg-active font-medium",
                  )}
                >
                  {item.label}
                  {item.checked !== undefined && (
                    <Check
                      className={cn(
                        "ml-auto size-3.5 shrink-0 text-brand-text",
                        !item.checked && "invisible",
                      )}
                      aria-hidden="true"
                    />
                  )}
                </button>
              ) : (
                <div data-testid={item.testId} className="px-2.5 py-1 text-[11px] text-muted-ink">
                  {item.label}
                </div>
              )}
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

export interface UiScrollAreaProps {
  viewportRef?: React.Ref<HTMLDivElement>;
  className?: string;
  children: React.ReactNode;
}

export function UiScrollArea({
  viewportRef,
  className,
  children,
}: UiScrollAreaProps) {
  return (
    <div
      ref={viewportRef}
      data-slot="scroll-area-viewport"
      className={cn("overflow-y-auto overflow-x-hidden", className)}
    >
      {children}
    </div>
  );
}
