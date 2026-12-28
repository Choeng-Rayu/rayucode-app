import type { OpenDocTabItem, RightTabId } from "./app-store"

/** A side of the chat where panels can stand. Without a choice, a panel is on the right. */
export type SideDockId = "left" | "bottom"
export type DockId = SideDockId | "right"

export interface SideDock {
  tab: RightTabId | null
  pill: string | null
  isOpen: boolean
  size: number
}

/** The part of the app's state that says where each panel is. */
export interface PanelPlaces {
  rightCollapsed: boolean
  rightMode: "context" | "document"
  activeRightTab: RightTabId
  activeDocPill: string | null
  openDocTabs: OpenDocTabItem[]
  /** Panels that the user has moved. A viewer shows one file at a time, so all of its tabs move together. */
  movedPanels: Partial<Record<RightTabId, SideDockId>>
  sideDocks: Record<SideDockId, SideDock>
}

const KEY = "rayu-panel-places"
const SIZES: Record<SideDockId, number> = { left: 380, bottom: 280 }
const MAX_TABS = 30
export const MIN_DOCK_SIZE = 140

/** Panels that go on while another one is in front: a running command, an open page. */
export const LIVE_PANELS: ReadonlySet<RightTabId> = new Set(["terminal", "browser", "files", "diff"])

/** There is one terminal panel and one browser, whatever their tab is called. Files have a tab each. */
export const isSameTab = (one: { tab: RightTabId; pill: string | null }, other: { tab: RightTabId; pill: string | null }) =>
  one.tab === other.tab && (one.pill === other.pill || LIVE_PANELS.has(one.tab))

export const dockOf = ({ movedPanels }: Pick<PanelPlaces, "movedPanels">, tab: RightTabId): DockId =>
  movedPanels[tab] ?? "right"

export const tabsIn = (places: PanelPlaces, dock: DockId): OpenDocTabItem[] =>
  places.openDocTabs.filter(({ tab }) => dockOf(places, tab) === dock)

/** The tab in front of a dock, or null when the dock is closed. */
export function frontOf(places: PanelPlaces, dock: DockId): { tab: RightTabId; pill: string | null } | null {
  if (dock !== "right") {
    const { isOpen, tab, pill } = places.sideDocks[dock]
    return isOpen && tab ? { tab, pill } : null
  }
  return places.rightCollapsed || places.rightMode === "context"
    ? null
    : { tab: places.activeRightTab, pill: places.activeDocPill }
}

export const isPanelShown = (places: PanelPlaces, tab: RightTabId): boolean =>
  frontOf(places, dockOf(places, tab))?.tab === tab

/** The name on the tab of a viewer, while it is in front. */
export const pillInFront = (places: PanelPlaces, tab: RightTabId): string | null => {
  const front = frontOf(places, dockOf(places, tab))
  return front?.tab === tab ? front.pill : null
}

/** Brings a panel to the front, on the side where the user keeps it. */
export function bringToFront(places: PanelPlaces, tab: RightTabId, pill: string | null): Partial<PanelPlaces> {
  const dock = dockOf(places, tab)
  if (dock === "right") {
    return { rightCollapsed: false, rightMode: "document", activeRightTab: tab, activeDocPill: pill }
  }
  return { sideDocks: { ...places.sideDocks, [dock]: { ...places.sideDocks[dock], tab, pill, isOpen: true } } }
}

/** Adds a tab or gives it a new path. A very long row loses its oldest file, never a running panel. */
export function withTab(tabs: readonly OpenDocTabItem[], item: OpenDocTabItem): OpenDocTabItem[] {
  if (tabs.some((old) => isSameTab(old, item))) {
    return tabs.map((old) => (isSameTab(old, item) ? { ...old, ...item } : old))
  }
  const all = [...tabs, item]
  const oldest = all.length > MAX_TABS ? all.findIndex(({ tab }) => !LIVE_PANELS.has(tab)) : -1
  return oldest < 0 ? all : all.filter((_, index) => index !== oldest)
}

/** What a dock shows when the tab in front has gone. */
export function showNextIn(places: PanelPlaces, dock: DockId): Partial<PanelPlaces> {
  const next = tabsIn(places, dock).at(-1)
  if (next) return bringToFront(places, next.tab, next.pill)
  if (dock === "right") return { rightMode: "context", activeRightTab: "overview", activeDocPill: null }
  return {
    sideDocks: { ...places.sideDocks, [dock]: { ...places.sideDocks[dock], tab: null, pill: null, isOpen: false } },
  }
}

export function movePanelTo(places: PanelPlaces, tab: RightTabId, dock: DockId): Partial<PanelPlaces> {
  const from = dockOf(places, tab)
  if (from === dock) return {}
  const front = frontOf(places, from)
  const { [tab]: _old, ...others } = places.movedPanels
  let next: PanelPlaces = { ...places, movedPanels: dock === "right" ? others : { ...others, [tab]: dock } }
  if (front?.tab === tab) {
    next = { ...next, ...showNextIn(next, from) }
    // Nothing is left there, and nobody asked for the overview.
    if (from === "right" && next.rightMode === "context") next.rightCollapsed = true
  }
  const pill = front?.tab === tab ? front.pill : (places.openDocTabs.filter((item) => item.tab === tab).at(-1)?.pill ?? null)
  next = { ...next, ...bringToFront(next, tab, pill) }
  const { rightCollapsed, rightMode, activeRightTab, activeDocPill, movedPanels, sideDocks } = next
  return { rightCollapsed, rightMode, activeRightTab, activeDocPill, movedPanels, sideDocks }
}

const isSide = (value: unknown): value is SideDockId => value === "left" || value === "bottom"

/** The places and sizes of the last time. The docks themselves start closed. */
export function readPlaces(): Pick<PanelPlaces, "movedPanels" | "sideDocks"> {
  let saved: { moved?: Record<string, unknown>; sizes?: Partial<Record<SideDockId, unknown>> } = {}
  try {
    saved = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") ?? {}
  } catch {
    // The panels then start on the right.
  }
  const dock = (id: SideDockId): SideDock => {
    const size = saved.sizes?.[id]
    return { tab: null, pill: null, isOpen: false, size: typeof size === "number" && size >= MIN_DOCK_SIZE ? size : SIZES[id] }
  }
  return {
    movedPanels: Object.fromEntries(Object.entries(saved.moved ?? {}).filter(([, side]) => isSide(side))),
    sideDocks: { left: dock("left"), bottom: dock("bottom") },
  }
}

export function keepPlaces({ movedPanels, sideDocks }: Pick<PanelPlaces, "movedPanels" | "sideDocks">): void {
  try {
    const sizes = { left: sideDocks.left.size, bottom: sideDocks.bottom.size }
    window.localStorage.setItem(KEY, JSON.stringify({ moved: movedPanels, sizes }))
  } catch {
    // The places still count until the window closes.
  }
}
