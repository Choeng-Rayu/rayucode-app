import * as React from "react";
import { ChevronLeft, Ellipsis, FileDiff, FolderOpen, MessageSquare } from "lucide-react";

import { EditorialMarkdown } from "../../components/EditorialMarkdown";
import { ShellCard } from "../../components/ShellCard";
import { cn } from "../../helpers/cn";
import { UiButton, UiDropdownMenu } from "../../primitives";
import { cleanAgentTask, firstLine, spokenWords } from "../agent-text";
import {
  agentMark,
  agentProgress,
  describeAgent,
  type AgentDirectory,
} from "../agents";
import type { SwarmNeed } from "../attention";
import { isCoordinatorAgent, parseReadFileEntry, pathInProject } from "../helpers";
import type { SwarmPost } from "../posts";
import type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmCapabilities,
  SharedSwarmConflict,
  SharedSwarmPlanScope,
  SharedSwarmWorktree,
} from "../types";
import {
  AgentMark,
  CodeLine,
  IconButton,
  NowWords,
  ProgressLine,
  TONE_TEXT,
  ToneSign,
} from "./AgentParts";
import { NeedsYou, type NeedActions } from "./NeedsYou";
import { agentMenu, hasChat, type AgentActions } from "./SharedAgentRoster";
import { WriteBox } from "./WriteBox";

const FILES_SHOWN = 8;
const POSTS_SHOWN = 3;

const PLAN_WORDS: Readonly<Record<string, { text: string; tone: string }>> = {
  completed: { text: "Done", tone: "text-brand-text" },
  done: { text: "Done", tone: "text-brand-text" },
  running: { text: "In work", tone: "text-ink" },
  in_progress: { text: "In work", tone: "text-ink" },
  blocked: { text: "Waits", tone: "text-warn" },
  failed: { text: "Failed", tone: "text-danger" },
  crashed: { text: "Failed", tone: "text-danger" },
};

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-t border-hairline-soft pt-3.5">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="m-0 text-[12px] font-semibold text-muted-ink">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function StepDot({ status }: { status: "done" | "now" | "pending" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-[7px] size-1.5 shrink-0 rounded-full",
        status === "done" ? "bg-brand" : status === "now" ? "bg-ink" : "border border-hairline-strong",
      )}
    />
  );
}

export interface SharedAgentInspectorProps {
  agent: SharedSwarmAgent;
  directory: AgentDirectory;
  askedSinceMs?: number;
  needs: readonly SwarmNeed[];
  /** Its posts, newest last. */
  posts: readonly SwarmPost[];
  /** The plan belongs to the main agent. */
  plan?: readonly SharedSwarmPlanScope[];
  conflicts?: readonly SharedSwarmConflict[];
  worktree?: SharedSwarmWorktree;
  capabilities?: SharedSwarmCapabilities;
  actions: AgentActions & NeedActions;
  /** Where the way back leads: "Agents", "Board" or "Graph". */
  backLabel: string;
  openWorktreeLabel?: string;
  onBack: () => void;
  onSend?: (agentId: string, text: string) => Promise<SharedSwarmActionResult>;
  onSendPlan?: () => void;
  onShowPosts?: (agentId: string) => void;
  onOpenReadFile?: (path: string, line: number, rawEntry: string) => void;
  onOpenWorktree?: (agent: SharedSwarmAgent) => void | Promise<void>;
  onInspectWorktreeDiff?: (worktree: SharedSwarmWorktree) => void;
}

/** Everything about one agent, in the place of the list or picture it was opened from. */
export function SharedAgentInspector({
  agent,
  directory,
  askedSinceMs,
  needs,
  posts,
  plan = [],
  conflicts = [],
  worktree,
  capabilities,
  actions,
  backLabel,
  openWorktreeLabel = "VS Code",
  onBack,
  onSend,
  onSendPlan,
  onShowPosts,
  onOpenReadFile,
  onOpenWorktree,
  onInspectWorktreeDiff,
}: SharedAgentInspectorProps) {
  const [showsAllFiles, setShowsAllFiles] = React.useState(false);
  const isMain = isCoordinatorAgent(agent);
  const title = directory.title(agent);
  const nickname = directory.nickname(agent);
  const now = describeAgent(agent, directory, askedSinceMs);
  const progress = agentProgress(agent);
  const menu = agentMenu(agent, actions, capabilities).filter((item) => item.id !== "open-chat");
  const task = cleanAgentTask(agent.prompt ?? "");
  // Until an agent makes a list of its own, the engine lists the start of what it was told.
  const isOnlyTask =
    agent.todoLane.length === 1 && task.startsWith(cleanAgentTask(agent.todoLane[0]!.text));
  const todos = isOnlyTask ? [] : agent.todoLane;
  const hasTaskText = task !== "" && task !== title;
  const isBad = now.tone === "bad" && Boolean(agent.note);
  const outputTail = spokenWords(agent.outputTail ?? "");
  // Its task and its report have a place of their own above the posts.
  const talk = isMain
    ? posts
    : posts.filter((post) => post.kind !== "report" && (post.kind !== "task" || post.from.id === agent.id));
  const changed = new Set(agent.changedFiles ?? []);
  const files = [...changed, ...(agent.readFiles ?? []).filter((file) => !changed.has(file))];
  const shownFiles = showsAllFiles ? files : files.slice(0, FILES_SHOWN);
  const ownConflicts = conflicts.filter((conflict) => conflict.agentIds.includes(agent.id));
  const hasOwnFolder =
    Boolean(agent.worktreePath) && agent.worktreePath !== directory.main?.worktreePath;
  const parent = isMain ? undefined : directory.find(agent.parentId);
  const facts = [
    /^(?:default|subagent|inherit|worker)$/i.test(agent.model) ? "" : agent.model,
    agent.effort ? `${agent.effort} thinking` : "",
    agent.contextTokens && agent.contextLimit
      ? `${Math.round((agent.contextTokens / agent.contextLimit) * 100)}% of the context used`
      : "",
    agent.outputTps ? `${Math.round(agent.outputTps)} tokens/s` : "",
    parent && parent !== directory.main ? `started by ${directory.title(parent)}` : "",
  ].filter(Boolean);

  return (
    <section
      data-slot="agent-inspector"
      data-testid="agent-inspector"
      data-agent-id={agent.id}
      aria-label={title}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-3.5 px-4 pt-2 pb-5">
          <div className="-mx-1.5 flex items-center justify-between gap-2">
            <button
              type="button"
              autoFocus
              data-testid="inspector-back"
              onClick={onBack}
              className="inline-flex h-7 cursor-pointer items-center gap-0.5 rounded-[8px] pr-2.5 pl-1 text-[12.5px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              {backLabel}
            </button>
            <span className="flex items-center gap-1">
              {actions.onOpenChat && hasChat(agent) && (
                <UiButton
                  variant="outline"
                  data-testid="inspector-open-chat-btn"
                  onClick={() => actions.onOpenChat?.(agent)}
                >
                  <MessageSquare className="size-3.5" aria-hidden="true" />
                  Open chat
                </UiButton>
              )}
              {menu.length > 0 && (
                <UiDropdownMenu
                  label={title}
                  items={menu}
                  trigger={({ open, toggle }) => (
                    <IconButton
                      label={`More for ${title}`}
                      aria-haspopup="menu"
                      aria-expanded={open}
                      data-testid="inspector-menu"
                      onClick={toggle}
                      className={cn(open && "bg-active text-ink")}
                    >
                      <Ellipsis className="size-4" aria-hidden="true" />
                    </IconButton>
                  )}
                />
              )}
            </span>
          </div>

          <div className="flex items-start gap-3">
            <AgentMark
              mark={agentMark(agent)}
              isMain={isMain}
              className="size-10 rounded-[12px] text-[21px]"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h2 data-testid="inspector-agent-label" className="m-0 text-[15px] leading-5 font-semibold break-words text-ink">
                {title}
                {nickname && <span className="ml-1.5 text-[12px] font-normal text-faint">{nickname}</span>}
              </h2>
              <p
                data-testid="inspector-now"
                className={cn("m-0 flex items-center gap-1.5 text-[12.5px]", TONE_TEXT[now.tone])}
              >
                <ToneSign tone={now.tone} />
                <NowWords now={now} />
              </p>
              {facts.length > 0 && (
                <p className="m-0 text-[11.5px] text-muted-ink">{facts.join(" · ")}</p>
              )}
            </div>
          </div>

          {isBad && needs.length === 0 && (
            <p className="m-0 rounded-[10px] bg-danger-soft px-3 py-2 text-[12.5px] leading-[1.5] text-body">
              {agent.note}
            </p>
          )}
          <NeedsYou
            isPlain
            needs={needs}
            directory={directory}
            capabilities={capabilities}
            actions={actions}
          />

          {hasTaskText && (
            <Section title="Task">
              <EditorialMarkdown content={task} className="text-[13px] leading-[1.55]" />
            </Section>
          )}
          {isMain && plan.length > 0 ? (
            <Section
              title="Plan"
              action={
                onSendPlan && (
                  <UiButton variant="ghost" size="xs" data-testid="swarm-broadcast-plan-btn" onClick={onSendPlan}>
                    Send to all agents
                  </UiButton>
                )
              }
            >
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {plan.map((part) => {
                  const owner = directory.find(part.ownerRoute);
                  const ownerTitle = owner ? directory.title(owner) : "nobody yet";
                  const words = PLAN_WORDS[part.statusTag.replace(/ /g, "_").toLowerCase()];
                  return (
                    <li key={part.id} className="flex items-baseline gap-2 text-[13px] leading-[1.45]">
                      <span className="min-w-0 flex-1 text-body">
                        {part.description}
                        {ownerTitle !== part.description && (
                          <span className="text-[12px] text-muted-ink"> · {ownerTitle}</span>
                        )}
                      </span>
                      <span className={cn("shrink-0 text-[11.5px] font-medium", words?.tone ?? "text-muted-ink")}>
                        {words?.text ?? "Next"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Section>
          ) : todos.length > 0 ? (
            <Section
              title={isMain ? "Tasks of the team" : "Steps"}
              action={progress && <ProgressLine {...progress} className="w-[132px]" />}
            >
              <ul data-slot="agent-todo-lane" className="m-0 flex list-none flex-col gap-1.5 p-0">
                {todos.map((item) => {
                  const running = item.toolIntents?.filter((intent) => intent.status === "running").at(-1);
                  return (
                    <li key={item.id} data-status={item.status} className="flex gap-2.5 text-[13px] leading-5">
                      <StepDot status={item.status} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span
                          className={cn(
                            "break-words",
                            item.status === "done" ? "text-muted-ink" : item.status === "now" ? "font-medium text-ink" : "text-body",
                          )}
                        >
                          <span className="sr-only">
                            {item.status === "done" ? "Done: " : item.status === "now" ? "In work: " : ""}
                          </span>
                          <CodeLine text={cleanAgentTask(item.text)} />
                        </span>
                        {running && (
                          <span data-slot="agent-tool-intent" className="truncate text-[11.5px] text-muted-ink">
                            {running.intent}
                            {running.progress && ` · ${running.progress.current} of ${running.progress.total}`}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Section>
          ) : null}

          {agent.completionReport && !isMain ? (
            <Section title="Report">
              <EditorialMarkdown content={agent.completionReport} className="text-[13px] leading-[1.55]" />
            </Section>
          ) : (
            outputTail &&
            agent.commands.length === 0 && (
              <Section title="What it said last">
                <p
                  data-slot="agent-output-tail"
                  className="m-0 line-clamp-6 text-[13px] leading-[1.55] break-words whitespace-pre-line text-body"
                >
                  {outputTail}
                </p>
              </Section>
            )
          )}

          {talk.length > 0 && (
            <Section
              title="Posts"
              action={
                onShowPosts && (
                  <UiButton
                    variant="ghost"
                    size="xs"
                    data-testid="inspector-show-posts"
                    onClick={() => onShowPosts(agent.id)}
                  >
                    {talk.length > POSTS_SHOWN ? `Show all ${posts.length}` : "Show on the board"}
                  </UiButton>
                )
              }
            >
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {talk.slice(-POSTS_SHOWN).map((post) => (
                  <li key={post.id} className="flex gap-2 text-[13px] leading-[1.45] text-body">
                    <span className="shrink-0 text-muted-ink">
                      {post.from.id === agent.id ? "To" : "From"}{" "}
                      {post.from.id === agent.id
                        ? (post.to[0]?.title ?? "everyone") + (post.to.length > 1 ? ` +${post.to.length - 1}` : "")
                        : post.from.title}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{firstLine(post.line).replace(/`/g, "")}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {(files.length > 0 || hasOwnFolder) && (
            <Section
              title={hasOwnFolder ? `Files on ${agent.branch ?? agent.worktree}` : "Files"}
              action={
                hasOwnFolder && (
                  <span className="flex items-center gap-1">
                    {onInspectWorktreeDiff && worktree && (
                      <UiButton
                        variant="ghost"
                        size="xs"
                        data-testid={`view-worktree-diff-${worktree.id}`}
                        onClick={() => onInspectWorktreeDiff(worktree)}
                      >
                        <FileDiff className="size-3" aria-hidden="true" />
                        See changes
                      </UiButton>
                    )}
                    {onOpenWorktree && (
                      <UiButton
                        variant="ghost"
                        size="xs"
                        title={agent.worktreePath}
                        data-testid={`open-worktree-window-${worktree?.id ?? agent.id}`}
                        onClick={() => void onOpenWorktree(agent)}
                      >
                        <FolderOpen className="size-3" aria-hidden="true" />
                        {openWorktreeLabel}
                      </UiButton>
                    )}
                  </span>
                )
              }
            >
              {ownConflicts.map((conflict) => (
                <p key={conflict.id} className="m-0 text-[12.5px] leading-[1.45] text-warn">
                  {pathInProject(conflict.file, agent.worktree)} was also changed by{" "}
                  {conflict.agentIds
                    .filter((id) => id !== agent.id)
                    .map((id) => directory.find(id))
                    .map((other) => (other ? directory.title(other) : "another agent"))
                    .join(", ")}
                </p>
              ))}
              <ul className="m-0 flex list-none flex-col p-0">
                {shownFiles.map((file) => {
                  const { path, line } = parseReadFileEntry(file);
                  return (
                    <li key={file} className="flex items-baseline gap-2 text-[12px] leading-6">
                      <button
                        type="button"
                        data-slot="read-file-pill"
                        disabled={!onOpenReadFile}
                        title={path}
                        onClick={() => onOpenReadFile?.(path, line, file)}
                        className="min-w-0 cursor-pointer truncate rounded text-left font-mono text-body underline-offset-3 enabled:hover:text-brand-text enabled:hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                      >
                        {pathInProject(file, agent.worktree)}
                      </button>
                      {changed.has(file) && <span className="shrink-0 text-[11px] text-muted-ink">changed</span>}
                    </li>
                  );
                })}
              </ul>
              {files.length > shownFiles.length && (
                <UiButton variant="ghost" size="xs" className="self-start" onClick={() => setShowsAllFiles(true)}>
                  Show all {files.length}
                </UiButton>
              )}
            </Section>
          )}

          {agent.commands.length > 0 && (
            <Section title="Commands">
              {agent.commands.map((step, index) => (
                <ShellCard key={step.id} step={step} defaultExpanded={index === agent.commands.length - 1} />
              ))}
            </Section>
          )}
        </div>
      </div>
      {onSend && agent.state !== "not_started" && !agent.hasLeft && (
        <WriteBox directory={directory} onlyTo={agent} onSend={(text) => onSend(agent.id, text)} />
      )}
    </section>
  );
}
