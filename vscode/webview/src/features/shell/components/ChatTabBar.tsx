import { ChevronLeft, MessageSquare, Terminal } from "lucide-react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AgentMapButton } from "@/features/agent-map";
import { useAppStore } from "@/lib/app-store";
import { postToHost } from "@/lib/rpc-client";

import { SHELL_ROUTES } from "../hooks/useShellNavigation";
import { RestartToUpdate } from "./RestartToUpdate";
import { StatusBarPill } from "./StatusBarPill";
import { MoreOptionsMenu, SessionTitleMenu } from "./TopBar";

const WAY_BACK =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] pr-2 pl-1 text-xs font-medium text-body transition-colors hover:bg-hover hover:text-ink";

/** Top of an editor tab that shows one chat: no list of chats, but a way to the main chat. */
export function ChatTabBar() {
  const activeRoute = useAppStore((s) => s.activeRoute);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeProjectPath = useAppStore((s) => s.activeProjectPath);
  const mainChatId = useAppStore((s) => s.activeChat?.mainChatId);
  const setActiveRoute = useAppStore((s) => s.setActiveRoute);
  const isChat = activeRoute === "workspace" && activeSessionId !== null;

  return (
    <header
      data-slot="chat-tab-bar"
      data-testid="chat-tab-bar"
      className="flex h-[40px] shrink-0 items-center gap-1 border-b border-hairline bg-canvas px-2 select-none"
    >
      {isChat ? (
        <>
          {mainChatId ? (
            <button
              type="button"
              data-testid="chat-tab-main-chat"
              title="Go to the chat that this agent works for"
              onClick={() =>
                postToHost({ type: "rayucode.ui.showChat", sessionId: mainChatId })
              }
              className={WAY_BACK}
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
              Main chat
            </button>
          ) : null}
          <SessionTitleMenu isAgent={Boolean(mainChatId)} />
        </>
      ) : activeRoute === "home" ? (
        <span className="inline-flex min-w-0 items-center gap-1.5 px-1.5 text-[13px] font-medium text-ink">
          <MessageSquare
            className="size-3.5 shrink-0 text-muted-ink"
            aria-hidden="true"
          />
          {SHELL_ROUTES.home.title}
        </span>
      ) : (
        <>
          <button
            type="button"
            data-testid="chat-tab-back"
            onClick={() => setActiveRoute(activeSessionId ? "workspace" : "home")}
            className={WAY_BACK}
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
            Back to chat
          </button>
          <span className="min-w-0 truncate text-[13px] font-medium text-ink">
            {SHELL_ROUTES[activeRoute].title}
          </span>
        </>
      )}

      <div className="min-w-0 flex-1" />

      <div className="flex shrink-0 items-center gap-0.5">
        <RestartToUpdate isSmall />
        <StatusBarPill compact />
        <AgentMapButton />
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Open Terminal in VS Code"
              onClick={() =>
                postToHost({
                  type: "rayucode.editor.openTerminal",
                  sessionId: activeSessionId ?? undefined,
                  cwd: activeSessionId
                    ? undefined
                    : (activeProjectPath ?? undefined),
                })
              }
              className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <Terminal className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Open Terminal in VS Code</TooltipContent>
        </Tooltip>
        <MoreOptionsMenu />
      </div>
    </header>
  );
}
