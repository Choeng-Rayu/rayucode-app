import * as React from "react"
import { AppWindow, MoreHorizontal, PanelTop } from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { TabChat } from "@/lib/chat-tabs"
import { describeChat, openInNewTab } from "@/lib/chat-tabs-store"
import { ipcClient } from "@/lib/ipc-client"
import { isMacRenderer } from "@/lib/platform-paths"

/** Where a chat of the left list opens, other than in the tab on screen. */
export type ChatPlace = "tab" | "background-tab" | "window"

export function openChatIn(place: ChatPlace, chat: TabChat): void {
  if (place === "window") {
    void ipcClient.window.open(describeChat(chat.sessionId, chat))
  } else {
    openInNewTab(chat, { show: place === "tab" })
  }
}

/** Cmd-click on a Mac and Ctrl-click elsewhere. On a Mac, Ctrl-click is a right click. */
export function wantsNewTab(event: React.MouseEvent): boolean {
  return isMacRenderer() ? event.metaKey : event.ctrlKey
}

/** The menu of a chat or an agent in the left list. A right click on the row opens it too. */
export function ChatRowMenu({
  title,
  isOnScreen,
  open,
  onOpenChange,
  onOpenIn,
}: {
  title: string
  /** A chat has one tab at most, and this one is in front already. */
  isOnScreen: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenIn: (place: ChatPlace) => void
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More for chat ${title}`}
          data-testid="chat-row-menu-btn"
          onClick={(event) => event.stopPropagation()}
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"
        >
          <MoreHorizontal className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" sideOffset={8} className="w-[200px] rounded-xl">
        <DropdownMenuItem disabled={isOnScreen} onSelect={() => onOpenIn("tab")}>
          <PanelTop className="size-3.5" aria-hidden="true" />
          <span>Open in new tab</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenIn("window")}>
          <AppWindow className="size-3.5" aria-hidden="true" />
          <span>Open in new window</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
