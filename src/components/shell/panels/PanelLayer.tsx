import * as React from "react"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"

import { InspectorSidebar } from "@/features/inspector"
import { PreviewsHost } from "@/features/previews"
import { useAppStore, type RightTabId } from "@/lib/app-store"
import { dockOf, LIVE_PANELS } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

const HasLayer = React.createContext(false)

/** The empty areas in the docks, where the panels of the layer belong. */
const useSlots = create<Partial<Record<RightTabId, HTMLElement>>>(() => ({}))

function PanelContent({ tab, swarmSlot }: { tab: RightTabId; swarmSlot?: React.ReactNode }) {
  return (
    <InspectorSidebar
      mode="document"
      tab={tab}
      previewFallback={(kind) => <PreviewsHost tab={kind} />}
      swarmSlot={swarmSlot}
    />
  )
}

/**
 * The place of a panel in a dock. A live panel is not a part of the dock: a page of the
 * browser loads again and a terminal ends when it moves in the document. It stays in
 * the layer, which lays it over this place.
 */
export function PanelSlot({ tab, swarmSlot }: { tab: RightTabId; swarmSlot?: React.ReactNode }) {
  const isLive = React.useContext(HasLayer) && LIVE_PANELS.has(tab)
  const ref = React.useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return
      useSlots.setState({ [tab]: element })
      return () => {
        if (useSlots.getState()[tab] === element) useSlots.setState({ [tab]: undefined })
      }
    },
    [tab]
  )
  if (!isLive) return <PanelContent tab={tab} swarmSlot={swarmSlot} />
  return <div ref={ref} data-panel-slot={tab} className="min-h-0 flex-1" />
}

/** Where an element is in the window. A transform that slides a dock in does not count. */
function placeOf(element: HTMLElement): React.CSSProperties {
  let [left, top] = [0, 0]
  for (let at: HTMLElement | null = element; at; at = at.offsetParent as HTMLElement | null) {
    // The distance to the outer element starts inside of its border.
    left += at.offsetLeft + (at === element ? 0 : at.clientLeft)
    top += at.offsetTop + (at === element ? 0 : at.clientTop)
  }
  return { left, top, width: element.offsetWidth, height: element.offsetHeight }
}

function LivePanel({ tab }: { tab: RightTabId }) {
  const slot = useSlots((slots) => slots[tab])
  const isFull = useAppStore((s) => s.fullView && dockOf(s, tab) === "right")
  const [place, setPlace] = React.useState<React.CSSProperties>({})

  React.useLayoutEffect(() => {
    if (!slot) return
    const follow = () => {
      setPlace(placeOf(slot))
      // Panels that measure themselves only hear of a new size, not of a new place.
      window.dispatchEvent(new Event("panel-moved"))
    }
    follow()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(follow)
    // A dock moves without a new size of its own when something next to it grows.
    for (let at: HTMLElement | null = slot; at; at = at.parentElement) observer.observe(at)
    window.addEventListener("resize", follow)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", follow)
    }
  }, [slot, isFull])

  return (
    <div
      data-testid={`live-panel-${tab}`}
      style={place}
      className={cn("absolute flex flex-col overflow-hidden", slot ? "flex" : "hidden", isFull ? "z-41" : "z-10")}
    >
      <PanelContent tab={tab} />
    </div>
  )
}

export function PanelLayer({ children }: { children: React.ReactNode }) {
  const live = useAppStore(
    useShallow((s) => [...new Set(s.openDocTabs.map(({ tab }) => tab))].filter((tab) => LIVE_PANELS.has(tab)).sort())
  )
  return (
    <HasLayer.Provider value={true}>
      {children}
      {live.map((tab) => (
        <LivePanel key={tab} tab={tab} />
      ))}
    </HasLayer.Provider>
  )
}
