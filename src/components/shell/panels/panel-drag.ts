import { create } from "zustand"

import type { RightTabId } from "@/lib/app-store"

/** The panel whose tab is being dragged. */
export const usePanelDrag = create<{ tab: RightTabId | null }>(() => ({ tab: null }))

export const PANEL_DRAG_TYPE = "application/x-rayu-panel"
