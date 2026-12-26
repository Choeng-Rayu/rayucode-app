import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";

import {
  isLiveDesktopSessionId,
  isSubagentRouteUnavailable,
  matchesSavedRule,
  matchesSavedSubagentEffort,
  matchesSubagentModel,
  subagentDraftKey,
} from "../../../electron/shared/subagent-model-selection.js";
import {
  agentsQueryKeys,
  fetchAgentsState,
  setDefaultSubagentEffort,
  setDefaultSubagentModel,
} from "@/features/agents";

import type { ModelOption } from "./types";

interface SubagentDraftStoreState {
  stagedByTarget: Record<string, string>;
  stagedEffortByTarget: Record<string, string>;
  setStaged: (targetKey: string, model: string) => void;
  setStagedEffort: (targetKey: string, effort: string) => void;
  clearStaged: (targetKey: string) => void;
}

// Tracks model rules already confirmed on a specific new session so an effort
// failure + first-send retry does not re-issue the model write.
const confirmedModelByTarget = new Map<
  string,
  { sessionId: string; model: string }
>();

export const useSubagentDraftStore = create<SubagentDraftStoreState>((set) => ({
  stagedByTarget: {},
  stagedEffortByTarget: {},
  setStaged: (targetKey, model) => {
    if (useSubagentDraftStore.getState().stagedByTarget[targetKey] !== model) {
      confirmedModelByTarget.delete(targetKey);
    }
    set((state) => ({
      stagedByTarget: { ...state.stagedByTarget, [targetKey]: model },
    }));
  },
  setStagedEffort: (targetKey, effort) =>
    set((state) => ({
      stagedEffortByTarget: {
        ...state.stagedEffortByTarget,
        [targetKey]: effort,
      },
    })),
  clearStaged: (targetKey) =>
    set((state) => {
      if (
        !(targetKey in state.stagedByTarget) &&
        !(targetKey in state.stagedEffortByTarget)
      ) {
        return state;
      }
      confirmedModelByTarget.delete(targetKey);
      const next = { ...state.stagedByTarget };
      const nextEffort = { ...state.stagedEffortByTarget };
      delete next[targetKey];
      delete nextEffort[targetKey];
      return { stagedByTarget: next, stagedEffortByTarget: nextEffort };
    }),
}));

export function getStagedSubagentDraft(targetKey: string): string | undefined {
  return useSubagentDraftStore.getState().stagedByTarget[targetKey];
}

export function getStagedSubagentEffort(targetKey: string): string | undefined {
  return useSubagentDraftStore.getState().stagedEffortByTarget[targetKey];
}

export function getHomeSubagentTargetKey(state: {
  activeDraft?: { draftId: string; workingDir: string | null } | null;
  activeWorkspacePath?: string | null;
}): string {
  return subagentDraftKey(state.activeDraft, state.activeWorkspacePath);
}

export function getWorkspaceSubagentTargetKey(
  sessionId: string | null | undefined,
  workspacePath?: string | null,
): string {
  if (sessionId && sessionId.trim()) return `session:${sessionId.trim()}`;
  return `draft:workspace:${workspacePath ?? "unscoped"}`;
}

export { isLiveDesktopSessionId as isLiveSubagentSessionId };

export type ApplyStagedSubagentDraftResult =
  { ok: true; applied: boolean } | { ok: false; error: string };

export async function applyStagedSubagentDraft(
  input: {
    sessionId: string;
    targetKey: string;
    models?: readonly ModelOption[];
  },
  queryClient: QueryClient,
): Promise<ApplyStagedSubagentDraftResult> {
  const staged = getStagedSubagentDraft(input.targetKey);
  const stagedEffort = getStagedSubagentEffort(input.targetKey);
  if (!staged && !stagedEffort) return { ok: true, applied: false };

  if (!isLiveDesktopSessionId(input.sessionId)) {
    return {
      ok: false,
      error: "Session is not ready for subagent settings yet.",
    };
  }

  const sessionId = input.sessionId.trim();
  let latestState;
  for (const kind of ["model", "effort"] as const) {
    const desired = kind === "model" ? staged : stagedEffort;
    if (!desired) continue;
    const target = { scope: "session" as const, sessionId };
    if (kind === "model") {
      const catalog =
        input.models ??
        queryClient.getQueryData<readonly ModelOption[]>(["models", "catalog"]);
      const route = catalog?.find((model) =>
        matchesSubagentModel(desired, model),
      );
      if (route && isSubagentRouteUnavailable(route)) {
        return {
          ok: false,
          error: `Subagent model ${route.label || route.id} is no longer available. Choose another model or use global default.`,
        };
      }
      const confirmed = confirmedModelByTarget.get(input.targetKey);
      if (confirmed?.sessionId === sessionId && confirmed.model === desired)
        continue;
    }
    const result =
      kind === "model"
        ? await setDefaultSubagentModel({ ...target, model: desired })
        : await setDefaultSubagentEffort({ ...target, effort: desired });
    if (result.ok) {
      latestState = result.data;
    } else {
      // A timeout may arrive after a write. Only accept the exact session's pin.
      const readback = await fetchAgentsState(sessionId).catch(() => null);
      if (
        !readback?.daemonConnected ||
        readback.sessionId !== sessionId ||
        !(kind === "model"
          ? matchesSavedRule(readback.subagentSessionOverride, desired)
          : matchesSavedSubagentEffort(readback.subagentEffort, desired))
      ) {
        return { ok: false, error: result.error };
      }
      latestState = readback;
    }
    if (kind === "model")
      confirmedModelByTarget.set(input.targetKey, {
        sessionId,
        model: desired,
      });
  }

  if (
    getStagedSubagentDraft(input.targetKey) !== staged ||
    getStagedSubagentEffort(input.targetKey) !== stagedEffort
  ) {
    return {
      ok: false,
      error: "The draft choice changed. Review it before sending.",
    };
  }
  useSubagentDraftStore.getState().clearStaged(input.targetKey);
  if (latestState) {
    queryClient.setQueryData(agentsQueryKeys.state(sessionId), latestState);
  }
  void queryClient.invalidateQueries({ queryKey: agentsQueryKeys.all });
  return { ok: true, applied: true };
}
