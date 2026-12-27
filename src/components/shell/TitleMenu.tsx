import * as React from "react"

import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { useAppStore } from "@/lib/app-store"
import type { ChatTab } from "@/lib/chat-tabs"
import { openNewTab, useChatTabs } from "@/lib/chat-tabs-store"
import { ipcClient } from "@/lib/ipc-client"
import { formatShortcutLabel } from "@/lib/platform-paths"

function Item({
  label,
  shortcut,
  onSelect,
}: {
  label: string
  shortcut?: string
  onSelect: () => void
}) {
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
    >
      <span>{label}</span>
      {shortcut ? (
        <span className="ml-auto font-mono text-[11px] text-muted-ink">
          {formatShortcutLabel(shortcut)}
        </span>
      ) : null}
    </DropdownMenuItem>
  )
}

/** The menu of the title and of a tab. A tab in the background only offers what is about itself. */
export function TitleMenuContent({
  tab,
  onCloseTab,
}: {
  tab: ChatTab
  /** Missing while there is only one tab. */
  onCloseTab?: () => void
}) {
  const isOnScreen = useChatTabs((s) => s.activeId === tab.id)
  const { chat } = tab
  // These move the cursor to the composer. The closing menu must not take it back.
  const startsChat = React.useRef(false)
  const start = (open: () => void) => () => {
    startsChat.current = true
    open()
  }

  return (
    <DropdownMenuContent
      align="start"
      sideOffset={6}
      onCloseAutoFocus={(event) => {
        if (!startsChat.current) return
        startsChat.current = false
        event.preventDefault()
        useAppStore.getState().requestComposerFocus()
      }}
      className="w-[210px] rounded-[14px] border border-premium bg-popover-solid p-1.5 shadow-rayu-2"
    >
      {isOnScreen ? (
        <>
          <Item
            label="New chat"
            shortcut="⌘N"
            onSelect={start(() => {
              const { activeWorkspacePath, openNewChatDraft } = useAppStore.getState()
              openNewChatDraft({ workingDir: activeWorkspacePath })
            })}
          />
          <Item label="New tab" shortcut="⌘T" onSelect={start(openNewTab)} />
          <Item
            label="New window"
            shortcut="⇧⌘N"
            onSelect={() => void ipcClient.window.open()}
          />
          <Item
            label="Quick prompt"
            shortcut="⌘;"
            onSelect={() => useAppStore.getState().toggleSideChat()}
          />
        </>
      ) : null}
      {isOnScreen && (chat || onCloseTab) ? <DropdownMenuSeparator /> : null}
      {chat ? (
        <Item label="Open in new window" onSelect={() => void ipcClient.window.open(chat)} />
      ) : null}
      {onCloseTab ? (
        <Item
          label="Close tab"
          shortcut={isOnScreen ? "⌘W" : undefined}
          onSelect={onCloseTab}
        />
      ) : null}
    </DropdownMenuContent>
  )
}
