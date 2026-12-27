import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight } from "lucide-react";
import type {
  BackgroundProcessView,
  SwarmAgentView,
} from "@shared/vscodeProtocol";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RayuProcessingMark } from "@/components/ui/rayu-processing-mark";
import { useComposerModelCatalog } from "@/features/composer";
import {
  getProcessElapsedSeconds,
  getStallQuietSeconds,
  isProcessStalled,
  openProcessOutput,
  useProcessSecondTick,
} from "@/features/processes";
import { useAppStore } from "@/lib/app-store";
import { callRpc } from "@/lib/rpc-client";
import { formatDurationSeconds } from "@/lib/utils";

import { useAgentMap } from "../hooks/useAgentMap";

const CONTEXT_REFRESH_MS = 10_000;

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

function agentDetail(agent: SwarmAgentView): string {
  return [
    agent.status === "blocked" ? "Needs attention" : agent.role,
    agent.model,
    agent.contextTokens
      ? `${formatTokenCount(agent.contextTokens)} tokens in context`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function taskDetail(task: BackgroundProcessView, nowMs: number): string {
  if (isProcessStalled(task)) {
    return `No output for ${formatDurationSeconds(getStallQuietSeconds(task, nowMs))}`;
  }
  const kind =
    task.group === "shells"
      ? "shell"
      : task.group === "agents"
        ? "tool"
        : "runtime job";
  return typeof task.percent === "number"
    ? `${kind} · ${Math.round(task.percent)}%`
    : kind;
}

function MapRow({
  title,
  detail,
  elapsed,
  state,
  testId,
  onClick,
}: {
  title: string;
  detail: string;
  elapsed?: string;
  state: "working" | "attention" | "idle";
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-state={state}
      onClick={onClick}
      className="group flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-hover"
    >
      <span className="grid size-4 shrink-0 place-items-center self-start pt-0.5">
        {state === "working" ? (
          <RayuProcessingMark animated className="size-4" />
        ) : state === "attention" ? (
          <AlertTriangle className="size-3.5 text-warn" aria-hidden="true" />
        ) : (
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-muted-ink"
          />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-medium text-ink">
          {title}
        </span>
        <span className="truncate text-xs text-muted-ink tabular-nums">
          {detail}
        </span>
      </span>
      {elapsed ? (
        <span className="shrink-0 text-xs text-muted-ink tabular-nums">
          {elapsed}
        </span>
      ) : null}
      <ChevronRight
        className="size-4 shrink-0 text-muted-ink transition-colors group-hover:text-ink"
        aria-hidden="true"
      />
    </button>
  );
}

function MapSection({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-0.5 border-t border-hairline pt-3"
    >
      <h3 className="px-2.5 pb-1 text-xs text-muted-ink">{label}</h3>
      {children}
    </section>
  );
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Mounted only while the map is open, so its queries do not run otherwise. */
function MainAgentRow({
  sessionId,
  onClick,
}: {
  sessionId: string;
  onClick: () => void;
}) {
  const title = useAppStore((s) => s.activeSessionTitle);
  const isAgent = useAppStore((s) => Boolean(s.activeChat?.mainChatId));
  const isStreaming = useAppStore((s) => s.isStreamActive);
  const prefs = useAppStore((s) => s.sessionPrefsBySession[sessionId]);
  const catalog = useComposerModelCatalog(sessionId);
  // Same order as the composer, so both name the same model.
  const modelId = prefs?.modelId ?? catalog.defaultModelId;
  const modelLabel =
    catalog.models.find(
      (model) => model.modelSpec === modelId || model.id === modelId,
    )?.label ??
    prefs?.modelLabel ??
    catalog.defaultModelLabel;

  const context = useQuery({
    queryKey: ["agent-map", "context", sessionId],
    queryFn: () =>
      callRpc("workspace.contextSnapshot", { sessionId }),
    refetchInterval: CONTEXT_REFRESH_MS,
    retry: false,
  });

  const mainDetail = [
    isAgent ? "This agent" : "Main agent",
    modelLabel,
    context.data
      ? `${formatTokenCount(context.data.usedTokens)} tokens in context`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <MapRow
      testId="agent-map-main"
      title={title || "Active session"}
      detail={mainDetail}
      state={isStreaming ? "working" : "idle"}
      onClick={onClick}
    />
  );
}

/** The main agent of the open session and everything working for it. */
export function AgentMapDialog() {
  const open = useAppStore((s) => s.agentMapOpen);
  const setOpen = useAppStore((s) => s.setAgentMapOpen);
  const sessionId = useAppStore((s) => s.activeSessionId);
  const setActiveRoute = useAppStore((s) => s.setActiveRoute);
  const openChat = useAppStore((s) => s.openChat);
  const setBackgroundDrawerOpen = useAppStore((s) => s.setBackgroundDrawerOpen);
  const { agents, tasks } = useAgentMap();
  const nowMs = useProcessSecondTick(open && tasks.length > 0);

  const go = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        data-testid="agent-map-dialog"
        className="gap-3 p-3 sm:max-w-md sm:p-4"
      >
        <DialogHeader className="px-2.5 pt-1">
          <DialogTitle className="text-[15px]">Agent map</DialogTitle>
          <DialogDescription className="sr-only">
            The main agent, its agents and background tasks
          </DialogDescription>
        </DialogHeader>

        {sessionId ? (
          <MainAgentRow
            sessionId={sessionId}
            onClick={() => go(() => setActiveRoute("workspace"))}
          />
        ) : (
          <p className="px-2.5 pb-1 text-xs text-muted-ink">
            Open a session to see its agents.
          </p>
        )}

        {agents.length > 0 ? (
          <MapSection label={plural(agents.length, "agent", "agents")}>
            {agents.map((agent) => (
              <MapRow
                key={agent.agentId}
                testId={`agent-map-agent-${agent.agentId}`}
                title={agent.taskLabel || agent.label}
                detail={agentDetail(agent)}
                elapsed={
                  agent.elapsedSecs
                    ? formatDurationSeconds(Math.round(agent.elapsedSecs))
                    : undefined
                }
                state={agent.status === "blocked" ? "attention" : "working"}
                onClick={() =>
                  go(() => openChat(agent.sessionId, agent.label))
                }
              />
            ))}
          </MapSection>
        ) : null}

        {tasks.length > 0 ? (
          <MapSection
            label={plural(tasks.length, "background task", "background tasks")}
          >
            {tasks.map((task) => (
              <MapRow
                key={task.taskId}
                testId={`agent-map-task-${task.taskId}`}
                title={task.displayName || task.toolName}
                detail={taskDetail(task, nowMs)}
                elapsed={formatDurationSeconds(
                  getProcessElapsedSeconds(task, nowMs),
                )}
                state={isProcessStalled(task) ? "attention" : "working"}
                onClick={() =>
                  go(() => {
                    openProcessOutput(task.taskId);
                    setBackgroundDrawerOpen(true);
                  })
                }
              />
            ))}
          </MapSection>
        ) : null}

        {sessionId && agents.length === 0 && tasks.length === 0 ? (
          <p className="border-t border-hairline px-2.5 pt-3 text-xs text-muted-ink">
            No agents or background tasks are running.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
