import * as React from "react"
import {
  Bot,
  FileDiff,
  FileText,
  Folder,
  Globe,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Plus,
  SquareTerminal,
  X,
  type LucideIcon,
} from "lucide-react"
import { useShallow } from "zustand/react/shallow"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TechFileBadge } from "@/components/ui/tech-file-badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useAppStore, type OpenDocTabItem, type RightTabId } from "@/lib/app-store"
import { dockOf, frontOf, isSameTab, tabsIn, type DockId } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

import { PANEL_DRAG_TYPE, usePanelDrag } from "./panel-drag"

const ICONS: Partial<Record<RightTabId, LucideIcon>> = {
  terminal: SquareTerminal,
  browser: Globe,
  files: Folder,
  diff: FileDiff,
  swarm: Bot,
}

const TOOLS: ReadonlyArray<{ tab: RightTabId; pill: string }> = [
  { tab: "files", pill: "Files" },
  { tab: "terminal", pill: "Terminal" },
  { tab: "browser", pill: "Browser" },
  { tab: "diff", pill: "Changes" },
]

const DOCKS: ReadonlyArray<{ dock: DockId; word: string; Icon: LucideIcon }> = [
  { dock: "left", word: "Move to the left", Icon: PanelLeft },
  { dock: "right", word: "Move to the right", Icon: PanelRight },
  { dock: "bottom", word: "Move to the bottom", Icon: PanelBottom },
]

const shortName = (pill: string) => pill.split(/[\\/]/).pop() || pill

function PanelTab({ item, isFront }: { item: OpenDocTabItem; isFront: boolean }) {
  const { tab, pill, filePath } = item
  const [isMenuOpen, setMenuOpen] = React.useState(false)
  const openRightTab = useAppStore((s) => s.openRightTab)
  const closeDocTab = useAppStore((s) => s.closeDocTab)
  const movePanel = useAppStore((s) => s.movePanel)
  const dock = useAppStore((s) => dockOf(s, tab))
  const Icon = ICONS[tab] ?? FileText
  const name = TOOLS.find((tool) => tool.tab === tab)?.pill ?? shortName(pill)
  const ref = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (isFront) ref.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [isFront])

  return (
    <div
      ref={ref}
      draggable
      data-panel-tab={tab}
      onDragStart={(event) => {
        event.dataTransfer.setData(PANEL_DRAG_TYPE, tab)
        event.dataTransfer.effectAllowed = "move"
        // Chrome ends a drag at once when the page changes under the mouse in the same moment.
        setTimeout(() => usePanelDrag.setState({ tab }), 0)
      }}
      onDragEnd={() => usePanelDrag.setState({ tab: null })}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenuOpen(true)
      }}
      onAuxClick={(event) => {
        if (event.button === 1) closeDocTab(pill, tab)
      }}
      className={cn(
        "group relative inline-flex h-7 max-w-[190px] min-w-0 shrink-0 items-center rounded-[7px] text-[12.5px] font-medium transition-colors",
        isFront ? "bg-active text-ink" : "text-muted-ink hover:bg-hover hover:text-ink"
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={isFront}
        title={filePath ?? pill}
        onClick={() => openRightTab(tab, pill, filePath)}
        className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[7px] pl-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {ICONS[tab] || !/\.\w+$/.test(name) ? (
          <Icon className="size-3.5 shrink-0" strokeWidth={1.65} aria-hidden="true" />
        ) : (
          <TechFileBadge path={name} className="size-3.5 shrink-0" />
        )}
        <span className="truncate" data-testid={isFront ? "active-doc-pill" : undefined}>
          {name}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Close ${name}`}
        onClick={() => closeDocTab(pill, tab)}
        className="mx-1 grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <X className="size-3" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <DropdownMenu open={isMenuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-2" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          {DOCKS.filter((place) => place.dock !== dock).map(({ dock: to, word, Icon: Side }) => (
            <DropdownMenuItem key={to} onClick={() => movePanel(tab, to)}>
              <Side className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{word}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => closeDocTab(pill, tab)}>
            <X className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
            <span>Close</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** All that is open in a dock, like the tabs of a browser. Drag a tab to another side, or right-click it. */
export function PanelTabs({ dock }: { dock: DockId }) {
  const tabs = useAppStore(useShallow((s) => tabsIn(s, dock)))
  const front = useAppStore(useShallow((s) => frontOf(s, dock)))
  const openRightTab = useAppStore((s) => s.openRightTab)
  const movePanel = useAppStore((s) => s.movePanel)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <div role="tablist" aria-label={`Open on the ${dock}`} className="rayu-tab-list flex min-w-0 items-center gap-0.5 overflow-x-auto">
        {tabs.map((item) => (
          <PanelTab
            key={`${item.tab} ${item.pill}`}
            item={item}
            isFront={front !== null && isSameTab(front, item)}
          />
        ))}
      </div>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Open a panel"
                className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"
              >
                <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">Open a panel</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="w-44">
          {TOOLS.map(({ tab, pill }) => {
            const Icon = ICONS[tab]!
            return (
              <DropdownMenuItem
                key={tab}
                onClick={() => {
                  // It comes to the row in which the user asked for it.
                  if (!useAppStore.getState().openDocTabs.some((item) => item.tab === tab)) movePanel(tab, dock)
                  openRightTab(tab, pill)
                }}
              >
                <Icon className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
                <span>{pill}</span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
