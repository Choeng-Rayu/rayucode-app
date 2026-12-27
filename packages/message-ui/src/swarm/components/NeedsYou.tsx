import * as React from "react";
import { ChevronDown, X } from "lucide-react";

import { cn } from "../../helpers/cn";
import { UiButton } from "../../primitives";
import { firstLine } from "../agent-text";
import { agentMark, durationWords, isHelperAgent, type AgentDirectory } from "../agents";
import { canPutAside, countNeeds, type SwarmNeed } from "../attention";
import { isCoordinatorAgent, pathInProject } from "../helpers";
import type {
  SharedSwarmActionResult,
  SharedSwarmAgent,
  SharedSwarmCapabilities,
  SharedSwarmPermission,
  SharedSwarmPermissionDecision,
} from "../types";
import { AgentMark, IconButton } from "./AgentParts";
import { Clock } from "../clock";

export interface NeedActions {
  onDecidePermission?: (
    permission: SharedSwarmPermission,
    decision: SharedSwarmPermissionDecision,
  ) => Promise<SharedSwarmActionResult>;
  onDecidePlan?: (
    proposalId: string,
    decision: "approve" | "reject",
  ) => Promise<SharedSwarmActionResult>;
  onLook: (agentId: string) => void;
  onOpenChat?: (agent: SharedSwarmAgent) => void;
  onResumeAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
  onStopAgent?: (agentId: string) => Promise<SharedSwarmActionResult>;
}

/** Cards that are open at once. The others come with a click, so that the posts stay in view. */
const SHOWN = 2;

const TOOL_VERBS: ReadonlyArray<[RegExp, string]> = [
  [/^(?:write|write_file)$/, "write a file"],
  [/^(?:edit|edit_file|multi_?edit|apply_patch|patch|replace|notebook_?edit)$/, "change a file"],
  [/^(?:read|read_file)$/, "read a file"],
  [/^(?:webfetch|open|browser)$/, "open a page"],
];

/** "write src/cart.ts" of the tool "write" is: write a file, `src/cart.ts`. */
function askWords(ask: SharedSwarmPermission): { verb: string; code: string } {
  const command = /^Run `([\s\S]+)`$/.exec(ask.description)?.[1];
  if (command) return { verb: "run a command", code: command };
  const tool = ask.toolName.trim().toLowerCase();
  const verb = TOOL_VERBS.find(([names]) => names.test(tool))?.[1];
  const rest = ask.description.toLowerCase().startsWith(`${tool} `)
    ? ask.description.slice(tool.length + 1)
    : ask.description;
  return { verb: verb ?? `use ${ask.toolName}`, code: rest };
}

function Names({
  agents,
  directory,
  onLook,
}: {
  agents: readonly SharedSwarmAgent[];
  directory: AgentDirectory;
  onLook: (agentId: string) => void;
}) {
  const shown = agents.slice(0, agents.length > 4 ? 3 : 4);
  const more = agents.length - shown.length;
  return (
    <>
      {shown.map((agent, index) => (
        <React.Fragment key={agent.id}>
          {index > 0 && (index === shown.length - 1 && more === 0 ? " and " : ", ")}
          <button
            type="button"
            onClick={() => onLook(agent.id)}
            className="cursor-pointer rounded text-left font-semibold text-ink underline-offset-3 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {directory.title(agent)}
          </button>
        </React.Fragment>
      ))}
      {more > 0 && ` and ${more} more`}
    </>
  );
}

function Code({ children }: { children: string }) {
  return (
    <code className="block max-h-[84px] overflow-auto rounded-[8px] bg-inset px-2.5 py-1.5 font-mono text-[12px] leading-[1.5] break-words whitespace-pre-wrap text-body">
      {children}
    </code>
  );
}

function agentsOf(need: SwarmNeed): readonly SharedSwarmAgent[] {
  if (need.kind === "permission" || need.kind === "conflict") return need.agents;
  return need.agent ? [need.agent] : [];
}

function NeedCard({
  need,
  directory,
  capabilities,
  actions,
  isPlain,
  onPutAside,
}: {
  need: SwarmNeed;
  directory: AgentDirectory;
  capabilities?: SharedSwarmCapabilities;
  actions: NeedActions;
  isPlain: boolean;
  onPutAside?: () => void;
}) {
  const [isBusy, setIsBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const run = async (steps: Array<() => Promise<SharedSwarmActionResult>>) => {
    setIsBusy(true);
    setError(null);
    for (const step of steps) {
      try {
        const result = await step();
        if (!result.ok) setError(result.error);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "That did not work. Try again.");
      }
    }
    setIsBusy(false);
  };

  const { onLook, onOpenChat, onDecidePermission, onDecidePlan, onResumeAgent, onStopAgent } = actions;
  const agents = agentsOf(need);
  const first = agents[0];
  const names =
    agents.length > 0 ? (
      <Names agents={agents} directory={directory} onLook={onLook} />
    ) : (
      <span className="font-semibold text-ink">
        {need.kind === "plan" ? need.proposal.proposedBy : "The chat"}
      </span>
    );
  const isMany = agents.length > 1;

  let title: React.ReactNode;
  let detail: React.ReactNode;
  let buttons: React.ReactNode = null;
  switch (need.kind) {
    case "permission": {
      const { verb, code } = askWords(need.asks[0]!);
      const decide = (decision: SharedSwarmPermissionDecision) =>
        void run(need.asks.map((ask) => () => onDecidePermission!(ask, decision)));
      title = (
        <>
          {names} {isMany ? "want" : "wants"} to {verb}
        </>
      );
      detail = <Code>{code}</Code>;
      buttons = onDecidePermission && (
        <>
          <UiButton
            variant="primary"
            disabled={isBusy}
            data-testid={`need-allow-once-${need.id}`}
            onClick={() => decide("allow_once")}
          >
            Allow once
          </UiButton>
          <UiButton
            variant="outline"
            disabled={isBusy}
            data-testid={`need-allow-session-${need.id}`}
            onClick={() => decide("allow_always")}
          >
            Allow for session
          </UiButton>
          <UiButton
            variant="ghost"
            disabled={isBusy}
            data-testid={`need-deny-${need.id}`}
            onClick={() => decide("deny")}
            className="hover:text-danger"
          >
            Deny
          </UiButton>
          {isMany && (
            <span className="text-[11.5px] text-muted-ink">for all {agents.length}</span>
          )}
        </>
      );
      break;
    }
    case "question":
      title = <>{names} has a question</>;
      detail = need.text ? <p className="m-0">{need.text}</p> : null;
      buttons = onOpenChat && (
        <UiButton variant="primary" onClick={() => onOpenChat(need.agent)}>
          Answer in the chat
        </UiButton>
      );
      break;
    case "plan": {
      const { proposal } = need;
      const decide = (decision: "approve" | "reject") =>
        void run([() => onDecidePlan!(proposal.id, decision)]);
      const lines = (proposal.rationale ?? "")
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*[\w-]{1,24}:\s+/, "").trim())
        .filter(Boolean);
      title = <>{names} wants to change the plan</>;
      detail =
        lines.length > 0 ? (
          <ul className="m-0 list-disc pl-4 marker:text-faint">
            {lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        ) : (
          <p className="m-0">{proposal.summary}</p>
        );
      buttons = onDecidePlan && capabilities?.canDecidePlan !== false && (
        <>
          <UiButton
            variant="primary"
            disabled={isBusy}
            data-testid={`approve-proposal-${proposal.id}`}
            onClick={() => decide("approve")}
          >
            Approve
          </UiButton>
          <UiButton
            variant="outline"
            disabled={isBusy}
            data-testid={`reject-proposal-${proposal.id}`}
            onClick={() => decide("reject")}
          >
            Reject
          </UiButton>
        </>
      );
      break;
    }
    case "conflict":
      title = (
        <>
          {names} changed the same file:{" "}
          <code className="font-mono text-[12px] break-all text-ink">
            {pathInProject(need.file, need.agents[0]?.worktree)}
          </code>
        </>
      );
      break;
    default: {
      const { agent } = need;
      const canStop = capabilities?.canStopAgent !== false && !isHelperAgent(agent);
      title =
        need.kind === "stuck" ? (
          <>
            {names} has shown no sign of life for {durationWords(agent.stalledSecs ?? 0)}
          </>
        ) : need.kind === "failed" ? (
          <>{names} failed</>
        ) : (
          <>{names} could not be started</>
        );
      detail = need.reason ? <p className="m-0">{firstLine(need.reason, 260)}</p> : null;
      buttons = (
        <>
          {!isPlain && (
            <UiButton variant="outline" onClick={() => onLook(agent.id)}>
              Look
            </UiButton>
          )}
          {need.kind !== "not_started" && onResumeAgent && canStop && (
            <UiButton
              variant="outline"
              disabled={isBusy}
              data-testid={`need-resume-${agent.id}`}
              onClick={() => void run([() => onResumeAgent(agent.id)])}
            >
              Resume
            </UiButton>
          )}
          {need.kind === "stuck" && onStopAgent && canStop && (
            <UiButton
              variant="ghost"
              disabled={isBusy}
              data-testid={`need-stop-${agent.id}`}
              onClick={() => void run([() => onStopAgent(agent.id)])}
              className="hover:text-danger"
            >
              Stop
            </UiButton>
          )}
        </>
      );
    }
  }

  return (
    <li
      data-slot="need"
      data-testid={`need-${need.kind}`}
      data-need-id={need.id}
      className="flex flex-col gap-2 rounded-[12px] border border-hairline bg-pane p-2.5"
    >
      <div className="flex items-start gap-2.5">
        {first ? (
          <AgentMark mark={agentMark(first)} isMain={isCoordinatorAgent(first)} />
        ) : (
          <AgentMark mark={{ text: "?", isAnimal: false }} />
        )}
        <p className="m-0 min-w-0 flex-1 pt-[5px] text-[13px] leading-[1.4] text-body">{title}</p>
        {need.kind === "permission" && need.sinceMs && (
          <span className="shrink-0 pt-[7px] text-[11px] leading-[15px] text-muted-ink tabular-nums">
            <Clock sinceMs={need.sinceMs} />
          </span>
        )}
        {onPutAside && (
          <IconButton
            label="Put aside"
            data-testid={`need-put-aside-${need.id}`}
            onClick={onPutAside}
            className="mt-0.5 size-6"
          >
            <X className="size-3.5" aria-hidden="true" />
          </IconButton>
        )}
      </div>
      {(detail || buttons || error) && (
        <div
          className={cn(
            "flex gap-2 @min-[440px]/swarm:pl-[38px]",
            // Things to know take less room than questions: the buttons stand behind the reason.
            canPutAside(need) ? "flex-wrap items-center gap-x-4" : "flex-col",
          )}
        >
          {detail && (
            <div
              className={cn(
                "text-[12.5px] leading-[1.5] break-words text-body",
                canPutAside(need) && "min-w-0 flex-1 basis-[210px]",
              )}
            >
              {detail}
            </div>
          )}
          {buttons && <div className="flex flex-wrap items-center gap-1.5">{buttons}</div>}
          {error && (
            <p role="alert" className="m-0 text-[12px] text-danger">
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** Stays the same while the agents behind one question are answered one after the other. */
function keyOf(need: SwarmNeed): string {
  const ask = need.kind === "permission" ? need.asks[0] : undefined;
  return ask ? `${ask.toolName}|${ask.description}` : need.id;
}

export interface NeedsYouProps {
  needs: readonly SwarmNeed[];
  directory: AgentDirectory;
  capabilities?: SharedSwarmCapabilities;
  actions: NeedActions;
  onPutAside?: (needId: string) => void;
  /** Inside the details of one agent, where the heading is not needed. */
  isPlain?: boolean;
  className?: string;
}

/** Everything that waits for the user, with the answer right there. */
export function NeedsYou({
  needs,
  directory,
  capabilities,
  actions,
  onPutAside,
  isPlain = false,
  className,
}: NeedsYouProps) {
  const [showsAll, setShowsAll] = React.useState(false);
  if (needs.length === 0) return null;
  const canFold = !isPlain && needs.length > SHOWN + 1;
  const shown = canFold && !showsAll ? needs.slice(0, SHOWN) : needs;
  const rest = needs.slice(SHOWN);
  return (
    <section
      data-slot="needs-you"
      data-testid="needs-you"
      aria-label="Needs you"
      className={cn("flex flex-col gap-2", className)}
    >
      {!isPlain && <h2 className="m-0 text-[12px] font-semibold text-warn">Needs you</h2>}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {shown.map((need) => (
          <NeedCard
            key={keyOf(need)}
            need={need}
            directory={directory}
            capabilities={capabilities}
            actions={actions}
            isPlain={isPlain}
            onPutAside={onPutAside && canPutAside(need) ? () => onPutAside(need.id) : undefined}
          />
        ))}
      </ul>
      {canFold && (
        <button
          type="button"
          data-testid="needs-you-more"
          aria-expanded={showsAll}
          onClick={() => setShowsAll((prev) => !prev)}
          className="flex h-8 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-[12.5px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {!showsAll && (
            <span className="flex">
              {[...new Set(rest.flatMap(agentsOf))].slice(0, 4).map((agent) => (
                <AgentMark
                  key={agent.id}
                  mark={agentMark(agent)}
                  isMain={isCoordinatorAgent(agent)}
                  className="-mr-1 size-[22px] rounded-[7px] text-[11.5px]"
                />
              ))}
            </span>
          )}
          <span className={cn(!showsAll && "pl-1")}>{showsAll ? "Show fewer" : `${countNeeds(rest)} more`}</span>
          <ChevronDown className={cn("size-3.5", showsAll && "rotate-180")} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
