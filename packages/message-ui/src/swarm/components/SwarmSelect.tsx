import { ChevronDown } from "lucide-react";

import { cn } from "../../helpers/cn";

export interface SwarmSelectOption {
  value: string;
  label: string;
}

export interface SwarmSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SwarmSelectOption[];
  ariaLabel: string;
  disabled?: boolean;
  testId?: string;
  className?: string;
  triggerClassName?: string;
}

/**
 * Host-agnostic select control styled with RayuCode semantic tokens.
 * Uses a native `<select>` for full keyboard/screen-reader accessibility
 * without pulling Radix peer dependencies into the shared UI package.
 */
export function SwarmSelect({
  value,
  onValueChange,
  options,
  ariaLabel,
  disabled = false,
  testId,
  className,
  triggerClassName,
}: SwarmSelectProps) {
  return (
    <div className={cn("relative inline-flex items-center", className)}>
      <select
        aria-label={ariaLabel}
        data-testid={testId}
        value={value}
        disabled={disabled}
        onChange={(e) => onValueChange(e.target.value)}
        className={cn(
          "h-[34px] w-full appearance-none rounded-[9px] border border-premium bg-inset pr-7 pl-2.5 text-[12.5px] text-ink transition-colors hover:border-hairline-strong focus:border-brand focus:outline-none disabled:cursor-not-allowed disabled:opacity-50",
          triggerClassName,
        )}
      >
        {options.map((opt) => (
          <option
            key={opt.value}
            value={opt.value}
            className="bg-popover-solid text-ink"
          >
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-2 size-3.5 text-muted-ink"
        aria-hidden="true"
      />
    </div>
  );
}
