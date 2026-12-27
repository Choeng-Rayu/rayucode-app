import * as React from "react";
import {
  mergeSwarmActivityIntoSharedState,
  normalizeRustSwarmStatus,
  type SharedSwarmActionResult,
  type SharedSwarmModelOption,
  type SharedSwarmPermission,
  type SharedSwarmPermissionDecision,
  type SharedSwarmSpawnInput,
  type SharedSwarmState,
  type SharedSwarmSummary,
} from "@rayu-dev/rayucode-message-ui/swarm";
import {
  mergeSwarmActivityModels,
  type SwarmActivityModel,
  type SwarmDialogueMessage,
} from "@rayu-dev/rayucode-session-core/client";
import { useQuery } from "@tanstack/react-query";

import { useLiveTraceStore } from "@/features/chat";
import { useAppStore } from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

import {
  isPermissionGone,
  permissionsOfTeam,
} from "../../../../../../electron/shared/agent-permissions.js";
import {
  toSharedModelOptions,
  toSpawnParams,
  withAgentHistory,
} from "../adapter/vscodeSwarmAdapter";

export const swarmQueryKeys = {
  all: ["vscode-swarm"] as const,
  status: () => [...swarmQueryKeys.all, "status"] as const,
  peek: (sessionId?: string) => [...swarmQueryKeys.all, "peek", sessionId ?? "none"] as const,
  models: () => [...swarmQueryKeys.all, "models"] as const,
};

const EMPTY_PUSH_MESSAGES: SwarmDialogueMessage[] = [];
const HISTORY_SHOWN = 30;

type Activity = SwarmActivityModel | null | undefined;

function joinActivity(known: Activity, latest: Activity): SwarmActivityModel | null {
  return known && latest ? mergeSwarmActivityModels(known, latest) : (latest ?? known ?? null);
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "The engine did not answer.";
}

/** The host sends the new state to all pages by itself. Only the outcome is left to say. */
async function toResult(
  call: Promise<{ ok: boolean; message?: string }>,
): Promise<SharedSwarmActionResult> {
  try {
    const { ok, message } = await call;
    return ok ? { ok: true } : { ok: false, error: message || "That did not work. Try again." };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

type Action<Args extends unknown[] = []> = (...args: Args) => Promise<SharedSwarmActionResult>;

export interface UseSwarmResult {
  swarm: SharedSwarmState | null;
  /** All swarms of the engine, for the menu. */
  swarms: readonly SharedSwarmSummary[];
  permissions: readonly SharedSwarmPermission[];
  selectSwarm: (swarmId: string) => void;
  showLaunchpad: boolean;
  setShowLaunchpad: (show: boolean) => void;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => void;
  modelOptions: SharedSwarmModelOption[];
  /** Loads the history of the agent whose details are open. */
  inspectAgent: (agentId: string | null) => void;
  isSpawning: boolean;
  spawnWorker: Action<[SharedSwarmSpawnInput]>;
  resumeAgent: Action<[string]>;
  stopAgent: Action<[string]>;
  salvageAgent: Action<[string]>;
  stopAll: Action;
  resumeAll: Action;
  sendDm: Action<[string, string]>;
  broadcast: Action<[string]>;
  decidePlan: Action<[string, "approve" | "reject"]>;
  decidePermission: Action<[SharedSwarmPermission, SharedSwarmPermissionDecision]>;
  renameSwarm: Action<[string]>;
}

export function useSwarm(): UseSwarmResult {
  const rawSwarm = useAppStore((s) => s.activeSwarmRaw);
  const rawSwarmAtMs = useAppStore((s) => s.activeSwarmRawUpdatedAtMs);
  const swarmFocus = useAppStore((s) => s.swarmFocus);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const pendingPermissions = useAppStore((s) => s.pendingPermissionsBySession);
  const chatId = swarmFocus?.sessionId ?? activeSessionId;
  const chatSnapshot = useAppStore((s) =>
    chatId ? (s.sessionSwarmSnapshotBySession[chatId] ?? null) : null,
  );
  // The turn of the chat goes on while this view has taken its place. A tab of its own has no chat.
  const turnActivity = useLiveTraceStore((s) =>
    chatId
      ? (s.liveTurnsBySession[chatId] ?? s.completedTurnsBySession[chatId]?.at(-1))?.swarmActivity
      : undefined,
  );
  const pushMessages = useAppStore((s) =>
    chatId
      ? (s.sessionSwarmPushMessagesBySession[chatId] ?? EMPTY_PUSH_MESSAGES)
      : EMPTY_PUSH_MESSAGES,
  );

  const focusedSwarmId = swarmFocus?.swarmId;
  const [selection, setSelection] = React.useState({ focusedSwarmId, swarmId: focusedSwarmId });
  const swarmId =
    selection.focusedSwarmId === focusedSwarmId ? selection.swarmId : focusedSwarmId;
  const [showLaunchpad, setShowLaunchpad] = React.useState(false);
  const [inspectedId, inspectAgent] = React.useState<string | null>(null);
  const [isSpawning, setIsSpawning] = React.useState(false);

  // The host answers with a snapshot for all pages, which comes through the store.
  const statusQuery = useQuery({
    queryKey: swarmQueryKeys.status(),
    queryFn: async () => {
      await rpcClient.callRpc("swarm.status");
      return true;
    },
    staleTime: 5_000,
    gcTime: 60_000,
  });

  const { base, swarms } = React.useMemo(() => {
    if (!rawSwarm) return { base: null, swarms: [] };
    const { swarm, swarms: summaries } = normalizeRustSwarmStatus(rawSwarm, {
      selectedSwarmId: swarmId,
    });
    return { base: { ...swarm, updatedAtMs: rawSwarmAtMs }, swarms: summaries };
  }, [rawSwarm, rawSwarmAtMs, swarmId]);

  const merged = React.useMemo(() => {
    const activity = joinActivity(
      joinActivity(swarmFocus?.turnActivity, turnActivity),
      chatSnapshot,
    );
    // What the chat knows belongs to its own swarm, not to another one chosen in the menu.
    const isOfThisSwarm =
      !base ||
      base.swarmId === "idle" ||
      ((!activity?.swarmId || activity.swarmId === base.swarmId) &&
        (!focusedSwarmId || focusedSwarmId === base.swarmId));
    return mergeSwarmActivityIntoSharedState(
      base,
      isOfThisSwarm ? activity : null,
      isOfThisSwarm ? pushMessages : undefined,
    );
  }, [base, chatSnapshot, focusedSwarmId, pushMessages, swarmFocus?.turnActivity, turnActivity]);

  const inspected = merged?.agents.find((agent) => agent.id === inspectedId);
  const historyId =
    inspected && (!inspected.kind || inspected.kind === "worker" || inspected.isCoordinator)
      ? inspected.sessionId
      : undefined;
  const isInspectedWorking = inspected?.state === "running" || Boolean(inspected?.isInTurn);
  const historyQuery = useQuery({
    queryKey: swarmQueryKeys.peek(historyId),
    queryFn: async () => {
      const history = await rpcClient.callRpc("swarm.peekSession", { sessionId: historyId! });
      return { entries: (history.entries ?? []).slice(-HISTORY_SHOWN), todos: history.todos ?? [] };
    },
    enabled: Boolean(historyId),
    staleTime: 5_000,
    gcTime: 30_000,
    refetchInterval: isInspectedWorking && rpcClient.isVsCodeWebview() ? 5_000 : false,
  });
  const history = historyId ? historyQuery.data : undefined;
  const swarm = React.useMemo(
    () =>
      merged && history
        ? {
            ...merged,
            agents: merged.agents.map((agent) =>
              agent.id === inspectedId ? withAgentHistory(agent, history) : agent,
            ),
          }
        : merged,
    [history, inspectedId, merged],
  );

  const permissions = React.useMemo(
    () => permissionsOfTeam(merged?.agents ?? [], pendingPermissions),
    [merged?.agents, pendingPermissions],
  );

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
  const modelOptions = React.useMemo(() => {
    const labels = new Map(
      (modelsQuery.data ?? []).map((route) => [route.modelSpec || route.model, route.label]),
    );
    const ofAgents = (merged?.agents ?? [])
      .filter((agent) => agent.kind === "worker" && agent.model)
      .map((agent) => agent.model);
    return toSharedModelOptions(["inherit", ...labels.keys(), ...ofAgents], labels);
  }, [merged?.agents, modelsQuery.data]);

  const targetSwarmId = base && base.swarmId !== "idle" ? base.swarmId : swarmId;
  const controlId = React.useCallback(
    (agentId: string) =>
      merged?.agents.find((agent) => agent.id === agentId)?.sessionId || agentId,
    [merged?.agents],
  );
  const actions = React.useMemo(() => {
    const { callRpc } = rpcClient;
    const inSwarm = { swarmId: targetSwarmId };
    return {
      resumeAgent: (id: string) =>
        toResult(callRpc("swarm.kill", { ...inSwarm, agentId: controlId(id), resume: true })),
      stopAgent: (id: string) =>
        toResult(callRpc("swarm.kill", { ...inSwarm, agentId: controlId(id) })),
      salvageAgent: (id: string) =>
        toResult(callRpc("swarm.salvage", { ...inSwarm, agentId: controlId(id) })),
      stopAll: () => toResult(callRpc("swarm.pauseAll", { ...inSwarm, pause: true })),
      resumeAll: () => toResult(callRpc("swarm.pauseAll", { ...inSwarm, pause: false })),
      sendDm: (id: string, message: string) =>
        toResult(callRpc("swarm.dm", { ...inSwarm, agentId: controlId(id), message })),
      broadcast: (message: string) =>
        toResult(callRpc("swarm.broadcast", { ...inSwarm, message })),
      decidePlan: (proposalId: string, decision: "approve" | "reject") =>
        toResult(callRpc("swarm.planDecide", { ...inSwarm, proposalId, decision })),
      renameSwarm: (label: string) =>
        targetSwarmId
          ? toResult(callRpc("swarm.setLabel", { swarmId: targetSwarmId, label }))
          : Promise.resolve({ ok: false as const, error: "There is no swarm to rename." }),
    };
  }, [controlId, targetSwarmId]);

  const spawnWorker = React.useCallback(
    async (input: SharedSwarmSpawnInput): Promise<SharedSwarmActionResult> => {
      setIsSpawning(true);
      try {
        const res = await rpcClient.callRpc(
          "swarm.spawn",
          toSpawnParams(input, showLaunchpad ? undefined : targetSwarmId),
        );
        if (!res.ok) {
          return { ok: false, error: res.message || "The agent could not be started." };
        }
        return { ok: true, swarmId: res.agent?.swarmId };
      } catch (error) {
        return { ok: false, error: errorText(error) };
      } finally {
        setIsSpawning(false);
      }
    },
    [showLaunchpad, targetSwarmId],
  );

  const decidePermission = React.useCallback(
    async (
      { sessionId, requestId }: SharedSwarmPermission,
      decision: SharedSwarmPermissionDecision,
    ): Promise<SharedSwarmActionResult> => {
      try {
        await rpcClient.callRpc("sessions.respondPermission", { sessionId, requestId, decision });
      } catch (error) {
        // Answered elsewhere in the meantime, or its agent has ended.
        if (!isPermissionGone(error)) return { ok: false, error: errorText(error) };
      }
      useAppStore.getState().clearPendingPermission(sessionId, requestId);
      return { ok: true };
    },
    [],
  );

  const selectSwarm = React.useCallback(
    (next: string) => {
      setSelection({ focusedSwarmId, swarmId: next });
      setShowLaunchpad(false);
    },
    [focusedSwarmId],
  );
  const { refetch: refetchStatus } = statusQuery;
  const refetch = React.useCallback(() => void refetchStatus(), [refetchStatus]);

  return {
    swarm,
    swarms,
    permissions,
    selectSwarm,
    showLaunchpad,
    setShowLaunchpad,
    isLoading: statusQuery.isLoading,
    isError: statusQuery.isError,
    error: statusQuery.error instanceof Error ? statusQuery.error : null,
    refetch,
    modelOptions,
    inspectAgent,
    isSpawning,
    spawnWorker,
    decidePermission,
    ...actions,
  };
}
