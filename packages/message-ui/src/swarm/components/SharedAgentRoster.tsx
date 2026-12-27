import * as React from "react";
import {
  AppWindow,
  CircleStop,
  Ellipsis,
  GitBranch,
  MessageSquare,
  Play,
  SquarePlus,
  TriangleAlert,
  Undo2,
} from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiDropdownMenu, type UiDropdownItem } from "../../primitives";
import {
  agentMark,
  agentProgress,
  describeAgent,
  isAgentWorking,
  isHelperAgent,
  orderAgents,
  type AgentDirectory,
} from "../agents";
import { isCoordinatorAgent } from "../helpers";
import type { SharedSwarmAgent, SharedSwarmCapabilities } from "../types";
import { AgentMark, IconButton, NowWords, ProgressLine, TONE_TEXT, ToneSign } from "./AgentParts";

export interface AgentActions {
  onOpenChat?: (agent: SharedSwarmAgent) => void;
  onOpenInNewTab?: (agent: SharedSwarmAgent) => void;
  onOpenInNewWindow?: (agent: SharedSwarmAgent) => void;
  onStop?: (agentId: string) => void;
  onResume?: (agentId: string) => void;
  onRelease?: (agentId: string) => void;
}

export function hasChat(agent: SharedSwarmAgent): boolean {
  return Boolean(agent.sessionId) && !isHelperAgent(agent) && agent.state !== "not_started";
}

/** What can be done with an agent, for the menu of its row and its details. */
export function agentMenu(
  agent: SharedSwarmAgent,
  actions: AgentActions,
  capabilities: SharedSwarmCapabilities | undefined,
): UiDropdownItem[] {
  const items: UiDropdownItem[] = [];
  const add = (
    id: string,
    icon: typeof MessageSquare,
    text: string,
    onSelect: () => void,
    startsGroup = false,
  ) => {
    const Icon = icon;
    items.push({
      id,
      testId: `agent-${id}-${agent.id}`,
      startsGroup: startsGroup && items.length > 0,
      label: (
        <span className="flex items-center gap-2">
          <Icon className="size-3.5 shrink-0 text-muted-ink" aria-hidden="true" />
          {text}
        </span>
      ),
      onSelect,
    });
  };
  const { onOpenChat, onOpenInNewTab, onOpenInNewWindow, onStop, onResume, onRelease } = actions;
  if (hasChat(agent)) {
    if (onOpenChat) add("open-chat", MessageSquare, "Open chat", () => onOpenChat(agent));
    if (onOpenInNewTab) add("open-tab", SquarePlus, "Open in a new tab", () => onOpenInNewTab(agent));
    if (onOpenInNewWindow) {
      add("open-window", AppWindow, "Open in a new window", () => onOpenInNewWindow(agent));
    }
  }
  if (isCoordinatorAgent(agent) || isHelperAgent(agent)) return items;
  const canStop = capabilities?.canStopAgent !== false;
  if (onResume && canStop && agent.canResume && !isAgentWorking(agent)) {
    add("resume", Play, "Resume", () => onResume(agent.id), true);
  }
  if (onStop && canStop && (isAgentWorking(agent) || agent.canResume)) {
    add("stop", CircleStop, "Stop", () => onStop(agent.id), !items.some((item) => item.id === "resume"));
  }
  if (onRelease && capabilities?.canSalvage !== false && agent.canSalvage) {
    add("release", Undo2, "Give its tasks back", () => onRelease(agent.id));
  }
  return items;
}

export interface SharedAgentRosterProps {
  directory: AgentDirectory;
  /** Since when agents wait for an answer of the user, by id. */
  askedSince: ReadonlyMap<string, number>;
  /** Agents that changed a file which another one changed too. */
  conflictIds: ReadonlySet<string>;
  capabilities?: SharedSwarmCapabilities;
  actions: AgentActions;
  onSelectAgent: (agentId: string) => void;
}

/** One row for each agent: what it is for, and what it does right now. */
export function SharedAgentRoster({
  directory,
  askedSince,
  conflictIds,
  capabilities,
  actions,
  onSelectAgent,
}: SharedAgentRosterProps) {
  const rows = React.useMemo(() => orderAgents(directory.agents), [directory]);
  const mainFolder = directory.main?.worktreePath;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2">
      <ul
        data-slot="agent-roster"
        data-testid="agent-roster"
        aria-label="Agents"
        className="mx-auto m-0 flex w-full max-w-[760px] list-none flex-col gap-0.5 px-2"
      >
        {rows.map(({ agent, isUnder }) => {
          const now = describeAgent(agent, directory, askedSince.get(agent.id));
          const progress = agentProgress(agent);
          const nickname = directory.nickname(agent);
          const menu = agentMenu(agent, actions, capabilities);
          const hasOwnFolder = Boolean(agent.worktreePath) && agent.worktreePath !== mainFolder;
          const model = /^(?:default|subagent|inherit|worker)$/i.test(agent.model) ? "" : agent.model;
          return (
            <li
              key={agent.id}
              data-slot="agent-roster-row"
              className={cn("group relative rounded-[12px] hover:bg-hover", isUnder && "ml-7")}
            >
              <button
                type="button"
                data-testid={`select-agent-${agent.id}`}
                data-agent-id={agent.id}
                data-agent-state={agent.state}
                onClick={() => onSelectAgent(agent.id)}
                className="flex w-full cursor-pointer items-start gap-3 rounded-[12px] py-2.5 pr-[72px] pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <AgentMark
                  mark={agentMark(agent)}
                  isMain={isCoordinatorAgent(agent)}
                  className={cn("mt-0.5", isUnder ? "size-7" : "size-8 text-[17px]")}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate text-[13.5px] font-semibold text-ink">
                      {directory.title(agent)}
                    </span>
                    {nickname && <span className="shrink-0 text-[11px] text-faint">{nickname}</span>}
                  </span>
                  <span
                    data-testid={`agent-now-${agent.id}`}
                    className={cn("flex min-w-0 items-center gap-1.5 text-[12.5px]", TONE_TEXT[now.tone])}
                  >
                    <ToneSign tone={now.tone} />
                    <NowWords now={now} />
                  </span>
                  {(progress || model || hasOwnFolder || conflictIds.has(agent.id)) && (
                    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-ink">
                      {progress && <ProgressLine {...progress} className="w-[132px]" />}
                      {conflictIds.has(agent.id) && (
                        <span className="inline-flex items-center gap-1 text-warn">
                          <TriangleAlert className="size-3" aria-hidden="true" />
                          Same file as another agent
                        </span>
                      )}
                      {hasOwnFolder && (
                        <span className="inline-flex min-w-0 items-center gap-1">
                          <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{agent.branch ?? agent.worktree}</span>
                        </span>
                      )}
                      {model && <span className="min-w-0 truncate">{model}</span>}
                    </span>
                  )}
                </span>
              </button>
              <span className="absolute top-2.5 right-2 flex items-center">
                {actions.onOpenChat && hasChat(agent) && (
                  <IconButton
                    label={`Open the chat of ${directory.title(agent)}`}
                    data-testid={`agent-chat-${agent.id}`}
                    onClick={() => actions.onOpenChat?.(agent)}
                  >
                    <MessageSquare className="size-3.5" aria-hidden="true" />
                  </IconButton>
                )}
                {menu.length > 0 && (
                  <UiDropdownMenu
                    label={directory.title(agent)}
                    items={menu}
                    trigger={({ open, toggle }) => (
                      <IconButton
                        label={`More for ${directory.title(agent)}`}
                        aria-haspopup="menu"
                        aria-expanded={open}
                        data-testid={`agent-menu-${agent.id}`}
                        onClick={toggle}
                        className={cn(open && "bg-active text-ink")}
                      >
                        <Ellipsis className="size-4" aria-hidden="true" />
                      </IconButton>
                    )}
                  />
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
