import * as React from "react"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { formatShortcutLabel } from "@/lib/platform-paths"
import { cn } from "@/lib/utils"

interface ControlProps {
  label: string
  shortcut: string
  disabled?: boolean
  pressed?: boolean
  onClick: () => void
  children: React.ReactNode
}

function Control({
  label,
  shortcut,
  disabled = false,
  pressed,
  onClick,
  children,
}: ControlProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            "grid size-7 place-items-center rounded-[7px] transition-colors",
            disabled
              ? "cursor-default text-faint opacity-45"
              : "cursor-pointer text-muted-ink hover:bg-hover hover:text-ink"
          )}
        >
          <svg
            className="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {children}
          </svg>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <span>{label}</span>
        <kbd className="ml-1.5 font-mono text-[10.5px] text-muted-ink">
          {formatShortcutLabel(shortcut)}
        </kbd>
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Sidebar toggle, Back and Forward. They stay at the same place in the top-left
 * corner on every route, beside the macOS window buttons. Rows that start under
 * them make room with `.rayu-titlebar-clear`.
 */
export function WindowControls() {
  const leftCollapsed = useAppStore((s) => s.leftCollapsed)
  const canGoBack = useAppStore((s) => s.navHistoryIndex > 0)
  const canGoForward = useAppStore(
    (s) => s.navHistoryIndex < s.navHistory.length - 1
  )
  const toggleLeftSidebar = useAppStore((s) => s.toggleLeftSidebar)
  const goBack = useAppStore((s) => s.goBack)
  const goForward = useAppStore((s) => s.goForward)

  return (
    <div
      data-slot="window-controls"
      className="rayu-window-controls absolute top-0 z-20 flex h-[46px] items-center gap-0.5 select-none"
    >
      <Control
        label="Toggle sidebar"
        shortcut="⇧⌘S"
        pressed={!leftCollapsed}
        onClick={toggleLeftSidebar}
      >
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M9 4v16" />
      </Control>
      <Control
        label="Back"
        shortcut="⌘["
        disabled={!canGoBack}
        onClick={goBack}
      >
        <path d="m15 18-6-6 6-6" />
      </Control>
      <Control
        label="Forward"
        shortcut="⌘]"
        disabled={!canGoForward}
        onClick={goForward}
      >
        <path d="m9 6 6 6-6 6" />
      </Control>
    </div>
  )
}
