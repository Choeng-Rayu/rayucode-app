import { ArrowLeft } from "lucide-react"

import { useAppStore } from "@/lib/app-store"
import { activeTabOf } from "@/lib/chat-tabs"
import { goToChat, useChatTabs } from "@/lib/chat-tabs-store"

/** An agent has the chat on screen. Says whose agent it is, and leads back there. */
export function AgentChatBar() {
  const isInChat = useAppStore((s) => s.activeRoute === "workspace")
  const main = useChatTabs((s) => activeTabOf(s).chat?.main)
  if (!isInChat || !main) return null

  return (
    <div
      data-testid="agent-chat-bar"
      className="flex h-9 shrink-0 items-center gap-1 border-b border-hairline-soft bg-canvas px-3 text-[12.5px] text-muted-ink"
    >
      <button
        type="button"
        onClick={() => goToChat(main)}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 font-medium text-ink transition-colors hover:bg-hover"
      >
        <ArrowLeft className="size-3.5 text-muted-ink" strokeWidth={1.75} aria-hidden="true" />
        Main chat
      </button>
      <span className="min-w-0 truncate" title={main.title}>
        Agent of {main.title}
      </span>
    </div>
  )
}
