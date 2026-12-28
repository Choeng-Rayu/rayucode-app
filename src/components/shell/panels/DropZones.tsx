import * as React from "react"

import { useAppStore } from "@/lib/app-store"
import { dockOf, type DockId } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

import { PANEL_DRAG_TYPE, usePanelDrag } from "./panel-drag"

const ZONES: ReadonlyArray<{ dock: DockId; word: string; area: string; preview: string }> = [
  { dock: "left", word: "Left", area: "top-0 bottom-[34%] left-0 w-1/3", preview: "top-0 bottom-0 left-0 w-1/3" },
  { dock: "right", word: "Right", area: "top-0 right-0 bottom-[34%] w-2/3", preview: "top-0 right-0 bottom-0 w-2/5" },
  { dock: "bottom", word: "Bottom", area: "right-0 bottom-0 left-0 h-[34%]", preview: "right-0 bottom-0 left-0 h-[34%]" },
]

/** While a tab is dragged, the places where it can be dropped. */
export function DropZones() {
  const tab = usePanelDrag((s) => s.tab)
  const [over, setOver] = React.useState<DockId | null>(null)
  const from = useAppStore((s) => tab && dockOf(s, tab))
  const movePanel = useAppStore((s) => s.movePanel)
  if (!tab) return null
  const target = ZONES.find(({ dock }) => dock === over && dock !== from)
  return (
    <div data-testid="panel-drop-zones" className="absolute inset-0 z-[42]">
      {target && (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute m-1.5 grid place-items-center rounded-xl border-2 border-brand bg-brand-soft text-[13px] font-medium text-ink",
            target.preview
          )}
        >
          <span className="rounded-lg bg-raised px-3 py-1.5">{target.word}</span>
        </div>
      )}
      {ZONES.map(({ dock, area }) => (
        <div
          key={dock}
          data-testid={`panel-drop-${dock}`}
          className={cn("absolute", area)}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(PANEL_DRAG_TYPE)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = "move"
            setOver(dock)
          }}
          onDragLeave={() => setOver((now) => (now === dock ? null : now))}
          onDrop={(event) => {
            event.preventDefault()
            usePanelDrag.setState({ tab: null })
            setOver(null)
            movePanel(tab, dock)
          }}
        />
      ))}
    </div>
  )
}
