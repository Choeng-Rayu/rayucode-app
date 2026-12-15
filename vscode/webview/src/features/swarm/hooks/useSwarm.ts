import { requireOperation } from "@/lib/operation-result";
import * as React from "react";
import type { SharedSwarmModelOption } from "@rayu-dev/rayucode-message-ui/swarm";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SwarmAgentStatus,
  SwarmAgentView,
  SwarmBoardMessageView,
  SwarmConflictView,
  SwarmPlanItemView,
  SwarmPlanProposalView,
  SwarmStatusView,
  SwarmSummaryView,
  SwarmWorktreeView,
  TodoItemView,
} from "@shared/vscodeProtocol";

import { useAppStore } from "@/lib";
import * as rpcClient from "@/lib/rpc-client";
import { toSharedModelOptions } from "../adapter/vscodeSwarmAdapter";

export interface SpawnWorkerInput {
  label: string;
  role?: string;
  model?: string;
  effort?: string;
  useWorktree?: boolean;
  prompt: string;
  swarmId?: string;
  newSwarm?: boolean;
}

export const swarmQueryKeys = {
  all: ["vscode-swarm"] as const,
  list: () => [...swarmQueryKeys.all, "list"] as const,
  status: (swarmId?: string) => [...swarmQueryKeys.all, "status", swarmId ?? "active"] as const,
  peek: (sessionId?: string) => [...swarmQueryKeys.all, "peek", sessionId ?? "none"] as const,
  models: () => [...swarmQueryKeys.all, "models"] as const,
};

function normalizeSwarmSnapshot(raw: SwarmStatusView | null): SwarmStatusView | null {
  if (!raw) return null;
  return {
    ...raw,
    agents: raw.agents.map((a) => ({ ...a })),
    board: raw.board.map((m) => ({ ...m })),
    planItems: raw.planItems.map((p) => ({ ...p })),
    worktrees: raw.worktrees.map((w) => ({ ...w, agents: [...w.agents] })),
    conflicts: raw.conflicts.map((c) => ({ ...c, agents: [...c.agents] })),
    pendingProposals: (raw.pendingProposals ?? []).map((p) => ({ ...p })),
  };
}

export interface UseSwarmOptions {
  initialSwarm?: SwarmStatusView | null;
  initialSwarms?: SwarmSummaryView[];
  startInLaunchpad?: boolean;
  /** When false (e.g. Virtual Floor slide-over inspector is closed), pauses per-agent peekSession polling. */
  inspectorOpen?: boolean;
}

export interface UseSwarmResult {
  swarm: SwarmStatusView | null | undefined;
  swarms: SwarmSummaryView[];
  activeSwarmId: string | undefined;
  selectSwarm: (swarmId: string) => void;
  showLaunchpad: boolean;
  setShowLaunchpad: (show: boolean) => void;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => void;
  selectedAgentId: string;
  selectedAgent: SwarmAgentView | undefined;
  selectAgent: (agentId: string) => void;
  selectedAgentTodos: TodoItemView[];
  selectedAgentEntries: unknown[];
  isPeekingSession: boolean;
  availableModels: SharedSwarmModelOption[];
  spawnWorker: (
    input: SpawnWorkerInput,
  ) => Promise<{ ok: boolean; error?: string; agent?: SwarmAgentView }>;
  isSpawning: boolean;
  killAgent: (
    agentId: string,
    pauseOnly?: boolean,
    options?: { resume?: boolean },
  ) => Promise<{ ok: boolean; error?: string }>;
  salvageAgent: (agentId: string) => Promise<{ ok: boolean; error?: string }>;
  isMutatingAgent: boolean;
  pauseAll: () => Promise<{ ok: boolean; error?: string }>;
  resumeAll: () => Promise<{ ok: boolean; error?: string }>;
  stopSwarm: () => Promise<{ ok: boolean; error?: string }>;
  isPausingAll: boolean;
  sendDm: (
    agentId: string,
    message: string,
  ) => Promise<{ ok: boolean; error?: string; seq?: number }>;
  isSendingDm: boolean;
  sendBroadcast: (
    message: string,
  ) => Promise<{ ok: boolean; error?: string; seq?: number }>;
  isSendingBroadcast: boolean;
  decidePlan: (
    proposalId: string,
    decision: "approve" | "reject",
    reason?: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  isDecidingPlan: boolean;
  renameSwarm: (label: string) => Promise<{ ok: boolean; error?: string }>;
  openWorktreeWindow: (path: string) => Promise<void>;
  openFileInEditor: (path: string, line?: number) => void;
  openDiffInEditor: (path: string) => void;
  openAgentSessionInChat: (agent: SwarmAgentView) => void;
}

export function useSwarm(options?: UseSwarmOptions): UseSwarmResult {
  const queryClient = useQueryClient();
  const swarmFocus = useAppStore((s) => s.swarmFocus);
  const [swarmSelection, setSwarmSelection] = React.useState<{
    focusSwarmId: string | undefined;
    value: string | undefined;
  }>({
    focusSwarmId: swarmFocus?.swarmId,
    value: options?.initialSwarm?.swarmId ?? swarmFocus?.swarmId,
  });
  const activeSwarmId =
    swarmSelection.focusSwarmId === swarmFocus?.swarmId
      ? swarmSelection.value
      : swarmFocus?.swarmId ?? swarmSelection.value;
  const setActiveSwarmId = React.useCallback(
    (next: string | undefined) => {
      setSwarmSelection({ focusSwarmId: swarmFocus?.swarmId, value: next });
    },
    [swarmFocus?.swarmId],
  );

  const [showLaunchpad, setShowLaunchpad] = React.useState<boolean>(
    Boolean(options?.startInLaunchpad),
  );
  const focusAgentKey = `${swarmFocus?.focusAgentId ?? ""}:${swarmFocus?.focusSeq ?? 0}`;
  const [agentSelection, setAgentSelection] = React.useState<{
    focusKey: string;
    value: string;
  }>({
    focusKey: focusAgentKey,
    value: swarmFocus?.focusAgentId ?? "",
  });
  const selectedAgentId =
    agentSelection.focusKey === focusAgentKey
      ? agentSelection.value
      : swarmFocus?.focusAgentId ?? agentSelection.value;
  const setSelectedAgentId = React.useCallback(
    (next: string) => {
      setAgentSelection({ focusKey: focusAgentKey, value: next });
    },
    [focusAgentKey],
  );
  const pushedActiveSwarm = useAppStore((s) => s.activeSwarm);

  const listQuery = useQuery({
    queryKey: swarmQueryKeys.list(),
    queryFn: async () => {
      const res = await rpcClient.callRpc("swarm.list");
      return res.swarms;
    },
    initialData: options?.initialSwarms,
    staleTime: 10_000,
  });

  const statusQuery = useQuery({
    queryKey: swarmQueryKeys.status(activeSwarmId),
    queryFn: async () => {
      const res = await rpcClient.callRpc(
        "swarm.status",
        activeSwarmId ? { swarmId: activeSwarmId } : undefined,
      );
      const normalized = normalizeSwarmSnapshot(res.swarm);
      if (!activeSwarmId) {
        useAppStore.getState().setActiveSwarm(normalized);
      }
      return normalized;
    },
    initialData:
      options?.initialSwarm !== undefined
        ? normalizeSwarmSnapshot(options.initialSwarm)
        : undefined,
    placeholderData: (previousData) =>
      previousData ??
      (pushedActiveSwarm &&
      (!activeSwarmId || pushedActiveSwarm.swarmId === activeSwarmId)
        ? normalizeSwarmSnapshot(pushedActiveSwarm)
        : undefined),
    staleTime: 5_000,
    gcTime: 60_000,
    refetchInterval: (query) => {
      if (!rpcClient.isVsCodeWebview()) return false;
      if (typeof document !== "undefined" && document.hidden) return false;
      // Extension Host (`SessionHubCore`) already polls the default active swarm
      // every 4s and pushes `rayucode.swarm.snapshot`; only poll from the webview
      // when inspecting a specific non-default swarm id.
      if (!activeSwarmId && pushedActiveSwarm) return false;
      const current = query.state.data;
      const hasActive = Boolean(
        current?.agents.some(
          (a) =>
            a.status === "running" ||
            a.status === "spawned" ||
            a.status === "blocked",
        ),
      );
      return hasActive ? 4_000 : false;
    },
  });

  // Sync host-pushed swarm snapshots into query cache so live background workers
  // appear immediately, and clear the default swarm query cache when a live swarm ends.
  const hadPushedSwarmRef = React.useRef(false);
  React.useEffect(() => {
    if (!pushedActiveSwarm) {
      if (hadPushedSwarmRef.current && !activeSwarmId) {
        hadPushedSwarmRef.current = false;
        queryClient.setQueryData<SwarmStatusView | null>(
          swarmQueryKeys.status(undefined),
          null,
        );
      }
      return;
    }
    hadPushedSwarmRef.current = true;
    if (activeSwarmId && pushedActiveSwarm.swarmId !== activeSwarmId) return;
    queryClient.setQueryData<SwarmStatusView | null>(
      swarmQueryKeys.status(activeSwarmId),
      normalizeSwarmSnapshot(pushedActiveSwarm),
    );
  }, [activeSwarmId, pushedActiveSwarm, queryClient]);

  const modelsQuery = useQuery({
    queryKey: swarmQueryKeys.models(),
    queryFn: async () => {
      try {
        const res = await rpcClient.callRpc("settings.models.get");
        return (res.routes ?? []).filter((route) => route.available !== false);
      } catch {
        return [];
      }
    },
    staleTime: 60_000,
  });

  const swarm = statusQuery.data;

  const swarms = React.useMemo<SwarmSummaryView[]>(() => {
    const fromList = listQuery.data ?? [];
    if (fromList.length > 0) return fromList;
    if (!swarm) return [];
    return [
      {
        swarmId: swarm.swarmId,
        label: swarm.label,
        coordinatorSessionId: swarm.agents[0]?.sessionId ?? "ses_coordinator",
        memberCount: swarm.agents.length,
        runningCount: swarm.agents.filter((a) => a.status === "running").length,
        completedCount: swarm.agents.filter((a) => a.status === "completed").length,
        active: true,
      },
    ];
  }, [listQuery.data, swarm]);

  const selectedAgent = React.useMemo<SwarmAgentView | undefined>(() => {
    const agents = swarm?.agents ?? [];
    if (agents.length === 0) return undefined;
    return (
      (selectedAgentId
        ? agents.find(
            (a) =>
              a.agentId === selectedAgentId ||
              a.sessionId === selectedAgentId ||
              a.label === selectedAgentId,
          )
        : undefined) ??
      agents.find(
        (a) => a.role.toLowerCase() !== "coordinator" && a.kind !== "coordinator",
      ) ??
      agents[0]
    );
  }, [swarm, selectedAgentId]);

  const isSelectedInProcessSubagent =
    selectedAgent?.kind === "subagent" ||
    selectedAgent?.kind === "review" ||
    selectedAgent?.kind === "judge";

  const isInspectorOpen = options?.inspectorOpen !== false;
  const peekQuery = useQuery({
    queryKey: swarmQueryKeys.peek(selectedAgent?.sessionId),
    queryFn: async () => {
      if (!selectedAgent?.sessionId) {
        return { entries: [], todos: [] };
      }
      const res = await rpcClient.callRpc("swarm.peekSession", {
        sessionId: selectedAgent.sessionId,
      });
      return {
        ...res,
        entries: Array.isArray(res.entries)
          ? res.entries.slice(-30)
          : [],
      };
    },
    enabled:
      isInspectorOpen &&
      Boolean(selectedAgent?.sessionId) &&
      !isSelectedInProcessSubagent,
    staleTime: 5_000,
    gcTime: 30_000,
    refetchInterval: () => {
      if (!isInspectorOpen) return false;
      if (!rpcClient.isVsCodeWebview()) return false;
      if (typeof document !== "undefined" && document.hidden) return false;
      if (isSelectedInProcessSubagent) return false;
      const st = selectedAgent?.status;
      return st === "running" || st === "spawned" ? 5_000 : false;
    },
  });

  const availableModels = React.useMemo(() => {
    const allowlist = swarm?.modelAllowlist ?? [];
    const labels = new Map(
      (modelsQuery.data ?? []).map((route) => [route.modelSpec || route.model, route.label]),
    );
    const agentModels = (swarm?.agents ?? [])
      .map((a) => a.model)
      .filter((m): m is string => Boolean(m));
    return toSharedModelOptions([
      "inherit",
      ...allowlist,
      ...labels.keys(),
      ...agentModels,
    ], labels);
  }, [modelsQuery.data, swarm?.agents, swarm?.modelAllowlist]);

  const updateSwarmCache = React.useCallback(
    (updater: (current: SwarmStatusView) => SwarmStatusView) => {
      queryClient.setQueryData<SwarmStatusView | null>(
        swarmQueryKeys.status(activeSwarmId),
        (prev) => {
          const base: SwarmStatusView = prev ?? {
            swarmId: activeSwarmId ?? "swarm_vscode_active",
            label: "VS Code Swarm Mission",
            planVersion: 1,
            creditsUsed: 0,
            kvWarmPercent: 94,
            agents: [],
            board: [],
            planItems: [],
            pendingProposals: [],
            worktrees: [],
            conflicts: [],
          };
          return updater(base);
        },
      );
    },
    [queryClient, activeSwarmId],
  );

  const spawnMutation = useMutation({
    mutationFn: async (input: SpawnWorkerInput) => {
      const cleanLabel = input.label.trim();
      const cleanPrompt = input.prompt.trim();
      const targetSwarmId =
        input.swarmId ??
        (input.newSwarm ? undefined : (swarm?.swarmId ?? activeSwarmId));
      const res = await requireOperation(rpcClient.callRpc("swarm.spawn", {
        swarmId: targetSwarmId,
        label: cleanLabel,
        ...(input.role?.trim() ? { role: input.role.trim() } : {}),
        model: input.model && input.model !== "inherit" ? input.model : undefined,
        ...(input.effort?.trim() && input.effort.trim().toLowerCase() !== "auto"
          ? { effort: input.effort.trim().toLowerCase() }
          : {}),
        useWorktree: input.useWorktree,
        prompt: cleanPrompt,
      }));
      if (!res.agent?.sessionId) throw new Error("The engine did not return a worker session.");
      return res;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
    },
  });

  const spawnWorker = React.useCallback(
    async (
      input: SpawnWorkerInput,
    ): Promise<{ ok: boolean; error?: string; agent?: SwarmAgentView }> => {
      const cleanLabel = input.label.trim();
      const cleanPrompt = input.prompt.trim();
      if (cleanLabel.length < 2) {
        return { ok: false, error: "Worker name must be at least 2 characters." };
      }
      if (cleanPrompt.length < 4) {
        return {
          ok: false,
          error: "Describe the worker task (at least 4 characters).",
        };
      }
      try {
        const result = await spawnMutation.mutateAsync(input);
        return { ok: true, agent: result.agent };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to spawn worker",
        };
      }
    },
    [spawnMutation],
  );

  const killAgentMutation = useMutation({
    mutationFn: async ({
      agentId,
      pauseOnly,
      resume,
    }: {
      agentId: string;
      pauseOnly?: boolean;
      resume?: boolean;
    }) => {
      const targetAgent = swarm?.agents.find(
        (a) => a.agentId === agentId || a.sessionId === agentId,
      );
      const shouldResume =
        resume !== undefined
          ? resume
          : targetAgent?.status === "failed" ||
            targetAgent?.status === "crashed" ||
            targetAgent?.status === "ready";
      await requireOperation(rpcClient.callRpc("swarm.kill", {
        swarmId: swarm?.swarmId ?? activeSwarmId,
        agentId: targetAgent?.sessionId || agentId,
        pauseOnly,
        ...(shouldResume ? { resume: true } : {}),
      }));
      return { agentId, pauseOnly, shouldResume };
    },
    onSuccess: ({ agentId, shouldResume }) => {
      updateSwarmCache((current) => ({
        ...current,
        agents: current.agents.map((agent) => {
          if (agent.agentId !== agentId && agent.sessionId !== agentId) return agent;
          const nextStatus: SwarmAgentStatus = shouldResume ? "running" : "stopped";
          return { ...agent, status: nextStatus, updatedAtMs: Date.now() };
        }),
      }));
      void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
    },
  });

  const salvageMutation = useMutation({
    mutationFn: async (agentId: string) => {
      const targetAgent = swarm?.agents.find(
        (a) => a.agentId === agentId || a.sessionId === agentId,
      );
      await requireOperation(rpcClient.callRpc("swarm.salvage", {
        swarmId: swarm?.swarmId ?? activeSwarmId,
        agentId: targetAgent?.sessionId || agentId,
      }));
      return agentId;
    },
    onSuccess: () => {
      // Rust salvage requeues stranded tasks without reviving dead workers;
      // refresh authoritative snapshot rather than faking status: "running".
      void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
    },
  });

  const renameMutation = useMutation({
    mutationFn: async (label: string) => {
      const targetSwarmId = swarm?.swarmId ?? activeSwarmId;
      if (!targetSwarmId) throw new Error("No active swarm to rename.");
      await requireOperation(
        rpcClient.callRpc("swarm.setLabel", {
          swarmId: targetSwarmId,
          label: label.trim(),
        }),
      );
      return label.trim();
    },
    onSuccess: (nextLabel) => {
      updateSwarmCache((current) => ({
        ...current,
        label: nextLabel,
      }));
      void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
    },
  });

  const pauseAllMutation = useMutation({
    mutationFn: async (pause: boolean) => {
      await requireOperation(rpcClient.callRpc("swarm.pauseAll", {
        swarmId: swarm?.swarmId ?? activeSwarmId,
        pause,
      }));
      return pause;
    },
    onSuccess: (pause) => {
      if (pause) {
        updateSwarmCache((current) => ({
          ...current,
          agents: current.agents.map((agent) => {
            const isCoord =
              agent.role.toLowerCase() === "coordinator" ||
              agent.kind === "coordinator";
            const isSub =
              agent.kind === "subagent" ||
              agent.kind === "review" ||
              agent.kind === "judge";
            const isActive =
              agent.status === "running" ||
              agent.status === "spawned" ||
              agent.status === "blocked";
            if (isCoord || isSub || !isActive) return agent;
            return {
              ...agent,
              status: "stopped",
              updatedAtMs: Date.now(),
            };
          }),
        }));
      }
      void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
    },
  });

  const dmMutation = useMutation({
    mutationFn: async ({
      agentId,
      message,
    }: {
      agentId: string;
      message: string;
    }) => {
      const targetAgent = swarm?.agents.find(
        (a) => a.agentId === agentId || a.sessionId === agentId,
      );
      const resolvedTarget = targetAgent?.sessionId || agentId;
      const res = await requireOperation(rpcClient.callRpc("swarm.dm", {
        swarmId: swarm?.swarmId ?? activeSwarmId,
        agentId: resolvedTarget,
        message,
      }));
      return { agentId: targetAgent?.agentId || agentId, message, seq: res.seq };
    },
    onSuccess: ({ agentId, message, seq }) => {
      updateSwarmCache((current) => {
        const nextSeq =
          seq ?? current.board.reduce((max, m) => Math.max(max, m.seq), 0) + 1;
        return {
          ...current,
          board: [
            ...current.board,
            {
              seq: nextSeq,
              kind: "dm",
              from: "coordinator",
              to: agentId,
              text: message,
              timestampMs: Date.now(),
            },
          ],
        };
      });
      if (rpcClient.isVsCodeWebview()) {
        void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
      }
    },
  });

  const broadcastMutation = useMutation({
    mutationFn: async (message: string) => {
      const res = await requireOperation(
        rpcClient.callRpc("swarm.broadcast", {
          swarmId: swarm?.swarmId ?? activeSwarmId,
          message,
        }),
      );
      return { message, seq: res.seq };
    },
    onSuccess: ({ message, seq }) => {
      updateSwarmCache((current) => {
        const nextSeq =
          seq ?? current.board.reduce((max, m) => Math.max(max, m.seq), 0) + 1;
        return {
          ...current,
          board: [
            ...current.board,
            {
              seq: nextSeq,
              kind: "broadcast",
              from: "coordinator",
              text: message,
              timestampMs: Date.now(),
            },
          ],
        };
      });
      void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
    },
  });

  const decidePlanMutation = useMutation({
    mutationFn: async ({
      proposalId,
      decision,
      reason,
    }: {
      proposalId: string;
      decision: "approve" | "reject";
      reason?: string;
    }) => {
      await requireOperation(rpcClient.callRpc("swarm.planDecide", {
        swarmId: swarm?.swarmId ?? activeSwarmId,
        proposalId,
        decision,
        reason,
      }));
      return { proposalId, decision };
    },
    onSuccess: ({ proposalId, decision }) => {
      updateSwarmCache((current) => {
        const target = current.pendingProposals.find(
          (p) => p.proposalId === proposalId,
        );
        const approved = decision === "approve";
        const nextPlanVersion =
          approved && target
            ? Math.max(current.planVersion + 1, target.version)
            : current.planVersion;
        const nextPlanItems: SwarmPlanItemView[] =
          approved && target
            ? [
                ...current.planItems,
                {
                  id: `plan_${proposalId}`,
                  phase: `v${nextPlanVersion}`,
                  title: target.summary,
                  assignee: target.author,
                  status: "in_progress",
                },
              ]
            : current.planItems;

        return {
          ...current,
          planVersion: nextPlanVersion,
          planItems: nextPlanItems,
          pendingProposals: current.pendingProposals.map((p) =>
            p.proposalId === proposalId
              ? { ...p, status: approved ? "approved" : "rejected" }
              : p,
          ),
        };
      });
      if (rpcClient.isVsCodeWebview()) {
        void queryClient.invalidateQueries({ queryKey: swarmQueryKeys.all });
      }
    },
  });

  const killAgent = React.useCallback(
    async (
      agentId: string,
      pauseOnly?: boolean,
      options?: { resume?: boolean },
    ) => {
      try {
        await killAgentMutation.mutateAsync({
          agentId,
          pauseOnly,
          resume: options?.resume,
        });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to update worker",
        };
      }
    },
    [killAgentMutation],
  );

  const salvageAgent = React.useCallback(
    async (agentId: string) => {
      try {
        await salvageMutation.mutateAsync(agentId);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to salvage worker",
        };
      }
    },
    [salvageMutation],
  );

  const pauseAll = React.useCallback(async () => {
    try {
      await pauseAllMutation.mutateAsync(true);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to stop swarm workers",
      };
    }
  }, [pauseAllMutation]);

  const resumeAll = React.useCallback(async () => {
    try {
      await pauseAllMutation.mutateAsync(false);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to wake swarm workers",
      };
    }
  }, [pauseAllMutation]);

  const stopSwarm = pauseAll;

  const sendDm = React.useCallback(
    async (agentId: string, message: string) => {
      const trimmed = message.trim();
      if (!trimmed) {
        return { ok: false, error: "Steering message cannot be empty." };
      }
      try {
        const res = await dmMutation.mutateAsync({ agentId, message: trimmed });
        return { ok: true, seq: res.seq };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to send DM",
        };
      }
    },
    [dmMutation],
  );

  const sendBroadcast = React.useCallback(
    async (message: string) => {
      const trimmed = message.trim();
      if (!trimmed) {
        return { ok: false, error: "Broadcast message cannot be empty." };
      }
      try {
        const res = await broadcastMutation.mutateAsync(trimmed);
        return { ok: true, seq: res.seq };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to send broadcast",
        };
      }
    },
    [broadcastMutation],
  );

  const decidePlan = React.useCallback(
    async (
      proposalId: string,
      decision: "approve" | "reject",
      reason?: string,
    ) => {
      try {
        await decidePlanMutation.mutateAsync({ proposalId, decision, reason });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error ? err.message : "Failed to decide plan proposal",
        };
      }
    },
    [decidePlanMutation],
  );

  const renameSwarm = React.useCallback(
    async (label: string) => {
      try {
        await renameMutation.mutateAsync(label);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to rename swarm",
        };
      }
    },
    [renameMutation],
  );

  const openWorktreeWindow = React.useCallback(async (path: string) => {
    if (!rpcClient.isVsCodeWebview()) {
      rpcClient.postToHost({
        type: "rayucode.editor.openWorktreeWindow",
        path,
      });
    }
    try {
      await requireOperation(rpcClient.callRpc("swarm.worktreeOpen", { path }));
    } catch {
      // requireOperation already toasted the error
    }
  }, []);

  const openFileInEditor = React.useCallback((path: string, line = 1) => {
    rpcClient.postToHost({
      type: "rayucode.editor.openFile",
      path,
      line,
    });
  }, []);

  const openDiffInEditor = React.useCallback((path: string) => {
    rpcClient.postToHost({
      type: "rayucode.editor.openDiff",
      path,
      scope: "git",
    });
  }, []);

  const openAgentSessionInChat = React.useCallback((agent: SwarmAgentView) => {
    const store = useAppStore.getState();
    if (store.surface === "swarmTab") {
      rpcClient.postToHost({
        type: "rayucode.ui.openEditorPanel",
        route: "workspace",
        sessionId: agent.sessionId,
        beside: false,
      });
      return;
    }
    store.setActiveSession(agent.sessionId, agent.label);
  }, []);

  const selectSwarm = React.useCallback(
    (swarmId: string) => {
      setActiveSwarmId(swarmId);
      setShowLaunchpad(false);
    },
    [setActiveSwarmId],
  );

  const refetch = React.useCallback(() => {
    void statusQuery.refetch();
    void listQuery.refetch();
  }, [statusQuery, listQuery]);

  return {
    swarm,
    swarms,
    activeSwarmId: swarm?.swarmId ?? activeSwarmId,
    selectSwarm,
    showLaunchpad,
    setShowLaunchpad,
    isLoading: statusQuery.isLoading,
    isError: statusQuery.isError,
    error: statusQuery.error instanceof Error ? statusQuery.error : null,
    refetch,
    selectedAgentId: selectedAgent?.agentId ?? selectedAgentId,
    selectedAgent,
    selectAgent: setSelectedAgentId,
    selectedAgentTodos: peekQuery.data?.todos ?? [],
    selectedAgentEntries: peekQuery.data?.entries ?? [],
    isPeekingSession: peekQuery.isLoading,
    availableModels,
    spawnWorker,
    isSpawning: spawnMutation.isPending,
    killAgent,
    salvageAgent,
    isMutatingAgent: killAgentMutation.isPending || salvageMutation.isPending,
    pauseAll,
    resumeAll,
    stopSwarm,
    isPausingAll: pauseAllMutation.isPending,
    sendDm,
    isSendingDm: dmMutation.isPending,
    sendBroadcast,
    isSendingBroadcast: broadcastMutation.isPending,
    decidePlan,
    isDecidingPlan: decidePlanMutation.isPending,
    renameSwarm,
    openWorktreeWindow,
    openFileInEditor,
    openDiffInEditor,
    openAgentSessionInChat,
  };
}

export type {
  SwarmAgentStatus,
  SwarmAgentView,
  SwarmBoardMessageView,
  SwarmConflictView,
  SwarmPlanItemView,
  SwarmPlanProposalView,
  SwarmStatusView,
  SwarmSummaryView,
  SwarmWorktreeView,
};
