import * as React from "react"
import { X } from "lucide-react"
import { useShallow } from "zustand/react/shallow"

import { useAppStore } from "@/lib/app-store"
import { frontOf, type SideDockId } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

import { PanelSlot } from "./PanelLayer"
import { PanelTabs } from "./PanelTabs"

const KEY_STEP = 24

/** The panels to the left of the chat, or below everything. */
export function SideDock({ dock, swarmSlot }: { dock: SideDockId; swarmSlot?: React.ReactNode }) {
  const front = useAppStore(useShallow((s) => frontOf(s, dock)))
  const size = useAppStore((s) => s.sideDocks[dock].size)
  const setSize = useAppStore((s) => s.setSideDockSize)
  const hide = useAppStore((s) => s.hideSideDock)
  const ref = React.useRef<HTMLElement | null>(null)
  if (!front) return null

  const isLeft = dock === "left"
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const handle = event.currentTarget
    const start = isLeft ? event.clientX : event.clientY
    const before = (isLeft ? ref.current?.offsetWidth : ref.current?.offsetHeight) ?? size
    handle.setPointerCapture(event.pointerId)
    const move = ({ clientX, clientY }: PointerEvent) =>
      setSize(dock, before + (isLeft ? clientX - start : start - clientY))
    handle.addEventListener("pointermove", move)
    handle.addEventListener("lostpointercapture", () => handle.removeEventListener("pointermove", move), { once: true })
  }

  return (
    <aside
      ref={ref}
      aria-label={isLeft ? "Panels on the left" : "Panels at the bottom"}
      data-dock={dock}
      data-testid={`side-dock-${dock}`}
      style={isLeft ? { width: size } : { height: size }}
      className={cn(
        "relative flex flex-col border-hairline bg-canvas",
        isLeft ? "max-w-[45%] min-w-[220px] shrink border-t border-r" : "max-h-[70%] w-full shrink-0 border-t"
      )}
    >
      <div
        role="separator"
        tabIndex={0}
        aria-label={isLeft ? "Resize the panels on the left" : "Resize the panels at the bottom"}
        aria-orientation={isLeft ? "vertical" : "horizontal"}
        aria-valuenow={size}
        onPointerDown={startResize}
        onKeyDown={({ key }) => {
          if (key === (isLeft ? "ArrowRight" : "ArrowUp")) setSize(dock, size + KEY_STEP)
          if (key === (isLeft ? "ArrowLeft" : "ArrowDown")) setSize(dock, size - KEY_STEP)
        }}
        className={cn(
          "absolute z-30 transition-colors hover:bg-info/45 focus-visible:bg-info/45 focus-visible:outline-none",
          isLeft ? "top-0 -right-[3px] bottom-0 w-[6px] cursor-col-resize" : "-top-[3px] right-0 left-0 h-[6px] cursor-row-resize"
        )}
      />
      <div
        className={cn(
          "flex shrink-0 items-center gap-1.5 border-b border-hairline-soft px-2.5 select-none",
          isLeft ? "rayu-titlebar rayu-titlebar-clear h-[46px]" : "h-10"
        )}
      >
        <PanelTabs dock={dock} />
        <button
          type="button"
          aria-label={isLeft ? "Hide the panels on the left" : "Hide the panels at the bottom"}
          onClick={() => hide(dock)}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
        >
          <X className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
        </button>
      </div>
      <PanelSlot tab={front.tab} swarmSlot={swarmSlot} />
    </aside>
  )
}
