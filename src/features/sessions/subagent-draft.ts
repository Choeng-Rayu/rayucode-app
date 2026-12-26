import type { QueryClient } from "@tanstack/react-query"
import { create } from "zustand"

import {
  isLiveDesktopSessionId,
  isSubagentRouteUnavailable,
  matchesSavedRule,
  matchesSubagentModel,
  subagentDraftKey,
} from "../../../electron/shared/subagent-model-selection.js"
import {
  agentsQueryKeys,
  fetchAgentsState,
  setDefaultSubagentModel,
} from "@/features/agents"

import type { ModelOption } from "./types"

interface SubagentDraftStoreState {
  stagedByTarget: Record<string, string>
  setStaged: (targetKey: string, model: string) => void
  clearStaged: (targetKey: string) => void
}

export const useSubagentDraftStore = create<SubagentDraftStoreState>((set) => ({
  stagedByTarget: {},
  setStaged: (targetKey, model) =>
    set((state) => ({
      stagedByTarget: { ...state.stagedByTarget, [targetKey]: model },
    })),
  clearStaged: (targetKey) =>
    set((state) => {
      if (!(targetKey in state.stagedByTarget)) return state
      const next = { ...state.stagedByTarget }
      delete next[targetKey]
      return { stagedByTarget: next }
    }),
}))

export function getStagedSubagentDraft(targetKey: string): string | undefined {
  return useSubagentDraftStore.getState().stagedByTarget[targetKey]
}

export function getHomeSubagentTargetKey(state: {
  activeDraft?: { draftId: string; workingDir: string | null } | null
  activeWorkspacePath?: string | null
}): string {
  return subagentDraftKey(state.activeDraft, state.activeWorkspacePath)
}

export function getWorkspaceSubagentTargetKey(
  sessionId: string | null | undefined,
  workspacePath?: string | null,
): string {
  if (sessionId && sessionId.trim()) return `session:${sessionId.trim()}`
  return `draft:workspace:${workspacePath ?? "unscoped"}`
}

export { isLiveDesktopSessionId as isLiveSubagentSessionId }

export type ApplyStagedSubagentDraftResult =
  { ok: true; applied: boolean } | { ok: false; error: string }

export async function applyStagedSubagentDraft(
  input: {
    sessionId: string
    targetKey: string
    models?: readonly ModelOption[]
  },
  queryClient: QueryClient,
): Promise<ApplyStagedSubagentDraftResult> {
  const staged = getStagedSubagentDraft(input.targetKey)
  if (!staged) return { ok: true, applied: false }

  if (!isLiveDesktopSessionId(input.sessionId)) {
    return {
      ok: false,
      error: "Session is not ready for subagent settings yet.",
    }
  }

  const catalog = input.models ?? queryClient.getQueryData<readonly ModelOption[]>(["models", "catalog"])
  const unavailable = catalog?.find(model => matchesSubagentModel(staged, model))
  if (unavailable && isSubagentRouteUnavailable(unavailable)) {
    return {
      ok: false,
      error: `Subagent model ${unavailable.label || unavailable.id} is no longer available. Choose another model or use global default.`,
    }
  }

  let result = await setDefaultSubagentModel({
    model: staged,
    scope: "session",
    sessionId: input.sessionId.trim(),
  })
  if (!result.ok) {
    // A timeout can arrive after the daemon applied the rule. Never infer a pin from Global.
    const readback = await fetchAgentsState(input.sessionId).catch(() => null)
    if (
      !readback?.daemonConnected ||
      readback.sessionId !== input.sessionId ||
      !matchesSavedRule(readback.subagentSessionOverride, staged)
    ) {
      return { ok: false, error: result.error }
    }
    result = { ok: true, data: readback }
  }
  if (getStagedSubagentDraft(input.targetKey) !== staged) {
    return {
      ok: false,
      error: "The draft choice changed. Review it before sending.",
    }
  }
  useSubagentDraftStore.getState().clearStaged(input.targetKey)
  queryClient.setQueryData(
    agentsQueryKeys.state(input.sessionId.trim()),
    result.data,
  )
  void queryClient.invalidateQueries({ queryKey: agentsQueryKeys.all })
  return { ok: true, applied: true }
}
