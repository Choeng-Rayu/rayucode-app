import * as React from "react";
import { ListFilter, Search, X } from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiDropdownMenu } from "../../primitives";
import { agentMark, type AgentDirectory } from "../agents";
import type { SwarmNeed } from "../attention";
import { isCoordinatorAgent } from "../helpers";
import { isPostOf, searchPosts, type SwarmPost } from "../posts";
import type { SharedSwarmActionResult, SharedSwarmAgent, SharedSwarmCapabilities } from "../types";
import { AgentMark, IconButton } from "./AgentParts";
import { NeedsYou, type NeedActions } from "./NeedsYou";
import { PostFeed } from "./PostFeed";
import { WriteBox } from "./WriteBox";

export interface BoardLookup {
  /** Unset while the search is closed. */
  query?: string;
  agentId?: string;
}

/** Search and filter. They sit next to the tabs, so that the board starts right below. */
export function BoardTools({
  lookup,
  directory,
  onChange,
}: {
  lookup: BoardLookup;
  directory: AgentDirectory;
  onChange: (lookup: BoardLookup) => void;
}) {
  const isSearching = lookup.query !== undefined;
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <IconButton
        label={isSearching ? "Close the search" : "Search the posts"}
        aria-pressed={isSearching}
        data-testid="board-search-toggle"
        onClick={() => onChange({ ...lookup, query: isSearching ? undefined : "" })}
        className={cn(isSearching && "bg-active text-ink")}
      >
        <Search className="size-3.5" aria-hidden="true" />
      </IconButton>
      <UiDropdownMenu
        label="Show posts of"
        menuClassName="max-h-[min(420px,60vh)] w-[240px] overflow-y-auto"
        trigger={({ open, toggle }) => (
          <IconButton
            label="Show posts of one agent"
            aria-haspopup="menu"
            aria-expanded={open}
            data-testid="board-filter"
            onClick={toggle}
            className={cn((open || lookup.agentId) && "bg-active text-ink")}
          >
            <ListFilter className="size-3.5" aria-hidden="true" />
          </IconButton>
        )}
        items={[
          {
            id: "all",
            testId: "board-filter-all",
            active: !lookup.agentId,
            label: "All agents",
            onSelect: () => onChange({ ...lookup, agentId: undefined }),
          },
          ...directory.agents.map((agent, index) => ({
            id: agent.id,
            testId: `board-filter-${agent.id}`,
            active: lookup.agentId === agent.id,
            startsGroup: index === 0,
            label: (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <AgentMark
                  mark={agentMark(agent)}
                  isMain={isCoordinatorAgent(agent)}
                  className="size-5 rounded-[6px] text-[11px]"
                />
                <span className="min-w-0 truncate">{directory.title(agent)}</span>
                <span className="ml-auto shrink-0 text-[11px] text-faint">{directory.nickname(agent)}</span>
              </span>
            ),
            onSelect: () => onChange({ ...lookup, agentId: agent.id }),
          })),
        ]}
      />
    </div>
  );
}

export interface SwarmBoardProps {
  posts: readonly SwarmPost[];
  needs: readonly SwarmNeed[];
  directory: AgentDirectory;
  lookup: BoardLookup;
  capabilities?: SharedSwarmCapabilities;
  actions: NeedActions;
  onChangeLookup: (lookup: BoardLookup) => void;
  onPutAside: (needId: string) => void;
  onSendToAll?: (text: string) => Promise<SharedSwarmActionResult>;
  onSendToOne?: (agentId: string, text: string) => Promise<SharedSwarmActionResult>;
}

/** What waits for you, then what the agents tell each other, then a line to them. */
export function SwarmBoard({
  posts,
  needs,
  directory,
  lookup,
  capabilities,
  actions,
  onChangeLookup,
  onPutAside,
  onSendToAll,
  onSendToOne,
}: SwarmBoardProps) {
  const filterAgent = lookup.agentId ? directory.find(lookup.agentId) : undefined;
  const query = lookup.query?.trim() ?? "";
  const shown = React.useMemo(() => {
    const ofAgent = filterAgent ? posts.filter((post) => isPostOf(post, filterAgent.id)) : posts;
    return searchPosts(ofAgent, query);
  }, [filterAgent, posts, query]);
  const isLooking = Boolean(query || filterAgent);

  const send = (text: string, to: SharedSwarmAgent | null) =>
    to ? onSendToOne!(to.id, text) : onSendToAll!(text);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(lookup.query !== undefined || filterAgent) && (
        <div className="mx-auto flex w-full max-w-[760px] shrink-0 items-center gap-2 px-3 pt-2">
          {lookup.query !== undefined && (
            <input
              autoFocus
              type="search"
              data-testid="board-search"
              aria-label="Search the posts"
              placeholder="Search the posts"
              value={lookup.query}
              onChange={(event) => onChangeLookup({ ...lookup, query: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                onChangeLookup({ ...lookup, query: undefined });
              }}
              className="h-8 min-w-0 flex-1 rounded-[9px] border border-premium bg-inset px-2.5 text-[13px] text-ink placeholder:text-muted-ink focus:border-brand focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
          )}
          {filterAgent && (
            <span className="inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-[8px] bg-active pr-0.5 pl-2.5 text-[12px] font-medium text-ink">
              <span className="truncate">Only {directory.title(filterAgent)}</span>
              <IconButton
                label="Show all agents again"
                data-testid="board-filter-clear"
                onClick={() => onChangeLookup({ ...lookup, agentId: undefined })}
                className="size-6"
              >
                <X className="size-3" aria-hidden="true" />
              </IconButton>
            </span>
          )}
        </div>
      )}
      {!isLooking && needs.length > 0 && (
        <div className="max-h-[60%] shrink-0 overflow-y-auto border-b border-hairline-soft">
          <NeedsYou
            needs={needs}
            directory={directory}
            capabilities={capabilities}
            actions={actions}
            onPutAside={onPutAside}
            className="mx-auto w-full max-w-[760px] px-3 py-3"
          />
        </div>
      )}
      <PostFeed
        key={filterAgent?.id ?? "all"}
        posts={shown}
        follows={!query}
        onLook={actions.onLook}
        emptyText={
          isLooking
            ? "No post fits. Try other words or show all agents."
            : "No posts yet. What the agents tell each other comes here: tasks, questions and reports."
        }
      />
      {(onSendToAll || onSendToOne) && (
        <WriteBox
          directory={directory}
          canWriteToAll={Boolean(onSendToAll)}
          canWriteToOne={Boolean(onSendToOne)}
          onSend={send}
        />
      )}
    </div>
  );
}
