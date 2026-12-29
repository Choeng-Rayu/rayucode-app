import * as React from "react"
import { splitAgentTitle } from "@rayu-dev/rayucode-message-ui"
import {
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Plus,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { TitleMenuContent } from "@/components/shell/TitleMenu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { agentTabsOf, type ChatTab } from "@/lib/chat-tabs"
import {
  closeTab,
  openNewTab,
  reopenTabs,
  selectTab,
  useChatTabs,
} from "@/lib/chat-tabs-store"
import { formatShortcutLabel } from "@/lib/platform-paths"
import { cn } from "@/lib/utils"

import { AgentSourceIcon } from "./agent-source-badge"
import { useChatTabStates, type ChatTabState } from "./chat-tab-states"

const STATE_LABEL: Record<ChatTabState, string> = {
  working: "Working",
  waiting: "Needs an answer",
  finished: "Finished",
}

const titleOf = ({ chat }: ChatTab) => (chat ? chat.title || "Chat" : "New chat")

/** Agents with the same task are told apart by their name, so that comes first. */
function shortTitleOf(tab: ChatTab): string {
  const { task, name } = splitAgentTitle(titleOf(tab))
  return tab.chat?.main && name ? `${name} · ${task}` : titleOf(tab)
}

/** Closes a tab. Nothing stops, but a whole group is worth a way back. */
export function closeTabWithUndo(id: string): void {
  const { tabs, activeId } = useChatTabs.getState()
  const closed = closeTab(id)
  if (closed > 1) {
    toast(`Closed ${closed} tabs`, {
      action: { label: "Undo", onClick: () => reopenTabs({ tabs, activeId }) },
    })
  }
}

/** How the chat is doing. Without news, whose chat it is. */
function TabMark({ state, isAgent }: { state?: ChatTabState; isAgent: boolean }) {
  if (!state) {
    return isAgent ? (
      <Bot className="size-3.5 shrink-0 text-muted-ink" strokeWidth={1.65} aria-hidden="true" />
    ) : (
      <AgentSourceIcon source="rayu" className="text-muted-ink" />
    )
  }
  const label = STATE_LABEL[state]
  return (
    <span
      role="img"
      aria-label={label}
      data-state-mark={state}
      className="grid size-3.5 shrink-0 place-items-center"
    >
      {state === "working" ? (
        <span className="size-2 animate-pulse rounded-full bg-brand" />
      ) : state === "waiting" ? (
        <CircleAlert className="size-3.5 text-warn" strokeWidth={2} aria-hidden="true" />
      ) : (
        <CircleCheck className="size-3.5 text-brand-text" strokeWidth={2} aria-hidden="true" />
      )}
    </span>
  )
}

interface TabProps {
  tab: ChatTab
  state?: ChatTabState
  isActive: boolean
  /** The tab is on screen. False while the Swarm tab covers the chat. */
  isShown: boolean
  /** Place in a main chat with its agents. Single tabs have none. */
  part?: "main" | "agent" | "last-agent"
  agents: number
}

function Tab({ tab, state, isActive, isShown, part, agents }: TabProps) {
  const [menuOpen, setMenuOpen] = React.useState(false)
  const title = titleOf(tab)
  const isAgent = Boolean(tab.chat?.main)
  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <div
        data-testid="chat-tab"
        data-tab-part={part ?? "single"}
        data-active={isActive ? "true" : undefined}
        className={cn(
          "h-7",
          // Agents get narrow first. A main chat stays readable, and in view.
          isAgent ? "w-[150px] shrink-[1000]" : "w-[190px] shrink",
          isActive || part === "main"
            ? "min-w-[132px] @max-[400px]/topbar:min-w-[96px]"
            : "min-w-[88px]",
          part === "main" && "sticky left-0 z-10 bg-canvas",
          (part === undefined || part === "last-agent") && "mr-1 last:mr-0"
        )}
      >
        <div
          onAuxClick={(event) => {
            if (event.button === 1) closeTabWithUndo(tab.id)
          }}
          onMouseDown={(event) => {
            // Without this, a middle click starts to scroll on Windows.
            if (event.button === 1) event.preventDefault()
          }}
          onContextMenu={(event) => {
            event.preventDefault()
            setMenuOpen(true)
          }}
          className={cn(
            "@container/tab relative flex h-full items-center border-hairline transition-colors",
            part ? "border-y border-r bg-pane" : "rounded-[8px] border border-transparent",
            part === "main" && "rounded-l-[8px] border-l",
            part === "last-agent" && "rounded-r-[8px]",
            isActive && isShown
              ? "bg-active text-ink"
              : "text-muted-ink hover:bg-raised hover:text-ink"
          )}
        >
          <button
            type="button"
            role="tab"
            aria-selected={isActive && isShown}
            title={isAgent ? `${title}, agent of ${tab.chat?.main?.title}` : title}
            onClick={() => {
              if (!isActive) selectTab(tab.id)
              else if (!isShown) useAppStore.getState().setActiveWorkspaceTab("chat")
              else setMenuOpen(true)
            }}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 pr-1 pl-2 text-left text-[12.5px] font-medium tracking-tight"
          >
            <TabMark state={state} isAgent={isAgent} />
            <span className="min-w-0 truncate">{shortTitleOf(tab)}</span>
            {isActive && isShown ? (
              <ChevronDown
                className="hidden size-3 shrink-0 text-muted-ink @min-[140px]/tab:block"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : null}
          </button>
          <button
            type="button"
            aria-label={
              agents > 0
                ? `Close tab ${title} and ${agents === 1 ? "its agent" : `its ${agents} agents`}`
                : `Close tab ${title}`
            }
            title={agents > 0 ? "Close tab, and those of its agents" : "Close tab"}
            onClick={() => closeTabWithUndo(tab.id)}
            className={cn(
              "mr-1 grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink",
              !isActive && "@max-[100px]/tab:hidden"
            )}
          >
            <X className="size-3" strokeWidth={1.9} aria-hidden="true" />
          </button>
          <DropdownMenuTrigger asChild>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
          </DropdownMenuTrigger>
        </div>
      </div>
      <TitleMenuContent tab={tab} onCloseTab={() => closeTabWithUndo(tab.id)} />
    </DropdownMenu>
  )
}

/** Scrolls the active tab into view, and not behind the main chat that stays on the left. */
function reveal(list: HTMLElement): void {
  const tab = list.querySelector<HTMLElement>("[data-active=true]")
  if (!tab) return
  const before = (el: HTMLElement) => el.previousElementSibling as HTMLElement | null
  const after = tab.nextElementSibling as HTMLElement | null
  const part = tab.dataset.tabPart
  // A main chat sticks to the edge. Its own place is right before its first agent.
  const left = part === "main" && after ? after.offsetLeft - tab.offsetWidth : tab.offsetLeft
  let main = part?.endsWith("agent") ? before(tab) : null
  while (main?.dataset.tabPart === "agent") main = before(main)
  const start = left - (main?.offsetWidth ?? 0)
  const end = left + tab.offsetWidth - list.clientWidth
  list.scrollLeft = Math.min(start, Math.max(end, list.scrollLeft))
}

/** True while the tabs need more room than there is. Keeps the active one in view. */
function useOverflow(
  ref: React.RefObject<HTMLElement | null>,
  tabs: readonly ChatTab[],
  activeId: string
): boolean {
  const [overflows, setOverflows] = React.useState(false)
  React.useLayoutEffect(() => {
    const list = ref.current
    if (!list || typeof ResizeObserver === "undefined") return
    const measure = () => {
      setOverflows(list.scrollWidth > list.clientWidth + 1)
      reveal(list)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [activeId, ref, tabs])
  return overflows
}

const iconButton =
  "grid size-7 shrink-0 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"

export function NewChatTabButton() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label="New tab" onClick={openNewTab} className={iconButton}>
          <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <span>New tab</span>
        <kbd className="font-mono text-[10.5px] text-muted-ink">
          {formatShortcutLabel("⌘T")}
        </kbd>
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The tabs of this window, from two on. The agents of a chat stand right behind
 * it in one block, and the main chat of the block stays in view while they scroll.
 */
export function ChatTabStrip({ isShown }: { isShown: boolean }) {
  const tabs = useChatTabs((s) => s.tabs)
  const activeId = useChatTabs((s) => s.activeId)
  const stateOf = useChatTabStates()
  const listRef = React.useRef<HTMLDivElement>(null)
  const overflows = useOverflow(listRef, tabs, activeId)

  const items = tabs.map((tab, index) => {
    const agents = agentTabsOf(tabs, tab).length
    const isAgent = Boolean(tab.chat?.main)
    const isLastAgent = isAgent && tabs[index + 1]?.chat?.main?.sessionId !== tab.chat?.main?.sessionId
    const part: TabProps["part"] = isLastAgent
      ? "last-agent"
      : isAgent
        ? "agent"
        : agents > 0
          ? "main"
          : undefined
    return { tab, agents, part, state: stateOf(tab.chat?.sessionId) }
  })

  return (
    <div data-slot="chat-tab-strip" className="flex min-w-0 items-center gap-0.5">
      <div
        ref={listRef}
        role="tablist"
        aria-label="Open chats"
        // A mouse wheel only turns one way, the tabs lie in the other.
        onWheel={(event) => {
          if (event.deltaX === 0) event.currentTarget.scrollLeft += event.deltaY
        }}
        className="rayu-tab-list relative flex min-w-0 items-center overflow-x-auto"
      >
        {items.map((item) => (
          <Tab
            key={item.tab.id}
            {...item}
            isActive={item.tab.id === activeId}
            isShown={isShown}
          />
        ))}
      </div>

      <NewChatTabButton />

      {overflows ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="All tabs"
              title="All tabs"
              data-testid="all-tabs-btn"
              className={iconButton}
            >
              <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-w-[320px] min-w-[240px] rounded-[14px] bg-popover-solid"
          >
            {items.map(({ tab, state: tabState }) => (
              <DropdownMenuItem
                key={tab.id}
                onSelect={() => selectTab(tab.id)}
                className={cn(
                  "rounded-lg px-2.5 py-1.5 text-[13px]",
                  tab.chat?.main && "pl-6"
                )}
              >
                <TabMark state={tabState} isAgent={Boolean(tab.chat?.main)} />
                <span className="min-w-0 flex-1 truncate">{shortTitleOf(tab)}</span>
                {tab.id === activeId ? (
                  <Check className="size-3.5 text-brand-text" aria-label="Active" />
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
