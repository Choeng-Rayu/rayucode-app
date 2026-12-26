import * as React from "react";
import { isBuiltinClaudeSetupInput } from "../../../../../../electron/shared/session-slash-requests.js";
import { matchesSavedRule, matchesSubagentModel, isSubagentRouteUnavailable, matchesSavedSubagentEffort, subagentDraftKey } from "../../../../../../electron/shared/subagent-model-selection.js";
import { useQueryClient } from "@tanstack/react-query";
import type { RpcResult, SessionSummaryView } from "@shared/vscodeProtocol";
import {
  acknowledgeSessionTurn,
  chatHistoryQueryKey,
  clearSessionLiveTurn,
  startSessionLiveTurn,
  useLiveTraceStore,
  type ChatTurnView,
} from "@/features/chat";
import {
  callRpc,
  requestHarnessAck,
  useAppStore,
  type SessionComposerPrefs,
} from "@/lib";
import type { ComposerSubmitPayload } from "../types";

interface SubmitTarget {
  sessionId?: string;
  fromDraft?: boolean;
  shouldContinue?: () => boolean;
}

function readSessionSubagentRule(settings: RpcResult<"settings.models.get">) {
  if (settings.subagentSessionOverride !== undefined) return settings.subagentSessionOverride;
  return settings.roleOverrides?.find(r => r.role === "swarm" && r.scope === "session")?.model;
}

type ModelSettingsResult = RpcResult<"settings.models.get">;

async function applyStagedSubagentSetting(
  sessionId: string,
  options: {
    fallbackMessage: string;
    isSaved: (settings: ModelSettingsResult) => boolean;
    beforeWrite?: (settings: ModelSettingsResult) => void;
    write: () => Promise<{ ok: boolean; message?: string }>;
  },
): Promise<void> {
  if (!sessionId.trim()) throw new Error("Cannot apply staged subagent settings without a session ID.");
  const preSettings = await callRpc("settings.models.get", { sessionId });
  options.beforeWrite?.(preSettings);
  if (options.isSaved(preSettings)) {
    return;
  }
  try {
    const res = await options.write();
    if (!res.ok) {
      throw new Error(res.message || options.fallbackMessage);
    }
  } catch (error) {
    // Ambiguous transport/timeout failure: confirm via readback before failing so retry never duplicates.
    const readback = await callRpc("settings.models.get", { sessionId }).catch(() => null);
    if (readback && options.isSaved(readback)) {
      return;
    }
    throw error;
  }
}

async function applyStagedSubagentModel(
  sessionId: string,
  desired: string,
): Promise<void> {
  return applyStagedSubagentSetting(sessionId, {
    fallbackMessage: "Could not apply the staged subagent model to this chat.",
    isSaved: (settings) =>
      matchesSavedRule(readSessionSubagentRule(settings), desired),
    beforeWrite: (preSettings) => {
      const route = preSettings.routes?.find(r => matchesSubagentModel(desired, r));
      if (route && isSubagentRouteUnavailable(route)) {
        throw new Error("The chosen subagent model is no longer available. Choose another model or use the global default.");
      }
    },
    write: () =>
      callRpc("settings.agents.setSubagentModel", {
        model: desired,
        scope: "session",
        sessionId,
      }),
  });
}

async function applyStagedSubagentEffort(
  sessionId: string,
  desired: string,
): Promise<void> {
  return applyStagedSubagentSetting(sessionId, {
    fallbackMessage: "Could not apply the staged subagent effort to this chat.",
    isSaved: (settings) =>
      matchesSavedSubagentEffort(settings.subagentEffort, desired),
    write: () =>
      callRpc("settings.agents.setSubagentEffort", {
        effort: desired,
        scope: "session",
        sessionId,
      }),
  });
}

export function useSubmitComposer() {
  const queryClient = useQueryClient();
  const retryDraft = React.useRef<
    { session: SessionSummaryView; draftKey?: string } | undefined
  >(undefined);
  const inFlight = React.useRef(new Set<string>());
  return React.useCallback(async (payload: ComposerSubmitPayload, target?: SubmitTarget) => {
    const state = useAppStore.getState();
    const draft = target?.fromDraft ? state.activeDraft : undefined;
    let sessionId = target?.sessionId ?? (target?.fromDraft ? undefined : state.activeSessionId ?? undefined);
    const submitKey = sessionId ?? "__draft__";
    if (inFlight.current.has(submitKey)) throw new Error("A prompt is already being submitted to this session.");
    inFlight.current.add(submitKey);
    const workingDir = payload.workingDir ?? draft?.workingDir ?? undefined;
    const permissionMode = payload.permissionMode ?? state.defaultPermissionMode;
    const model = payload.modelSpec || payload.modelId || undefined;
    let created: SessionSummaryView | undefined;
    let submittedTurnId: string | undefined;
    const draftIdentityKey = payload.subagentDraftKey ?? (draft ? subagentDraftKey(draft, state.activeProjectPath) : undefined);
    const ensureDraftTarget = () => {
      if (!target?.fromDraft || !payload.subagentDraftKey) return;
      const now = useAppStore.getState();
      if (subagentDraftKey(now.activeDraft, now.activeProjectPath) !== payload.subagentDraftKey) {
        throw new Error("The draft changed. Review the chat before sending.");
      }
    };
    try {
      if (!sessionId) {
        if (
          retryDraft.current &&
          retryDraft.current.draftKey === draftIdentityKey &&
          (!workingDir || retryDraft.current.session.workingDir === workingDir)
        ) {
          created = retryDraft.current.session;
        } else {
          const result = await callRpc("sessions.create", {
            workingDir,
            permissionMode,
            model,
            apiMethod: payload.apiMethod,
            effort: payload.effort,
            deferSettings: true,
          });
          created = result.session;
          retryDraft.current = { session: created, draftKey: draftIdentityKey };
        }
        sessionId = created.sessionId;
      }
      if (target?.shouldContinue?.() === false) return;

      ensureDraftTarget();
      const stagedSubagentKey = created ? payload.subagentDraftKey : undefined;
      const stagedSubagentJobs = stagedSubagentKey
        ? [
            {
              value: useAppStore.getState().draftSubagentModels[stagedSubagentKey],
              apply: applyStagedSubagentModel,
              readCurrent: () =>
                useAppStore.getState().draftSubagentModels[stagedSubagentKey],
              clear: () =>
                useAppStore.getState().clearDraftSubagentModel(stagedSubagentKey),
            },
            {
              value: useAppStore.getState().draftSubagentEfforts[stagedSubagentKey],
              apply: applyStagedSubagentEffort,
              readCurrent: () =>
                useAppStore.getState().draftSubagentEfforts[stagedSubagentKey],
              clear: () =>
                useAppStore.getState().clearDraftSubagentEffort(stagedSubagentKey),
            },
          ]
        : [];
      let appliedSubagentJob = false;
      for (const job of stagedSubagentJobs) {
        if (!job.value) continue;
        await job.apply(sessionId, job.value);
        appliedSubagentJob = true;
        ensureDraftTarget();
        if (job.readCurrent() !== job.value) {
          throw new Error("The draft choice changed. Review it before sending.");
        }
        if (target?.shouldContinue?.() === false) return;
      }
      if (appliedSubagentJob) {
        void queryClient.invalidateQueries({
          queryKey: ["composer", "model-settings"],
        });
        void queryClient.invalidateQueries({
          queryKey: ["settings", "models"],
        });
      }

      const currentAckPrefs = useAppStore.getState().sessionPrefsBySession[sessionId] ?? {};
      const pendingPatch: Partial<SessionComposerPrefs> = {};
      if (model !== undefined && model !== currentAckPrefs.modelId) {
        pendingPatch.modelId = model;
        if (payload.modelLabel) pendingPatch.modelLabel = payload.modelLabel;
        if (payload.apiMethod) pendingPatch.apiMethod = payload.apiMethod;
      }
      if (payload.effort !== undefined && payload.effort !== currentAckPrefs.effort) {
        pendingPatch.effort = payload.effort;
      }
      if (permissionMode !== undefined && permissionMode !== currentAckPrefs.permissionMode) {
        pendingPatch.permissionMode = permissionMode;
      }
      if (
        payload.serviceTier !== undefined &&
        payload.serviceTier !== currentAckPrefs.serviceTier
      ) {
        pendingPatch.serviceTier = payload.serviceTier;
      }
      if (Object.keys(pendingPatch).length > 0) {
        state.setPendingSessionPrefs(sessionId, pendingPatch);
      }

      const selected = isBuiltinClaudeSetupInput(payload.prompt)
        ? null
        : payload.editorSelection;
      const selectionContext = selected
        ? `\n\n[Active Editor Selection: ${selected.relativePath}#L${selected.lineStart}-L${selected.lineEnd}]`
        : "";
      const history = queryClient.getQueryData<ChatTurnView[]>(chatHistoryQueryKey(sessionId)) ?? [];
      const settled = useLiveTraceStore.getState().completedTurnsBySession[sessionId] ?? [];
      const nextSlot = settled.reduce(
        (count, turn) => Math.max(count, (turn.baseHistoryTurnCount ?? -1) + 1),
        settled.length,
      );
      const turn = startSessionLiveTurn({
        sessionId,
        userPrompt: payload.prompt,
        userRefFiles: selected ? `${selected.relativePath}:${selected.lineStart}-${selected.lineEnd}` : undefined,
        userImages: payload.images?.map((image) => ({ name: image.name ?? "Attachment", dataUrl: image.data })),
        startedAtMs: Date.now(),
        baseHistoryTurnCount: Math.max(history.length, nextSlot),
        awaitingAcceptance: true,
      });
      submittedTurnId = turn.id;
      if (useAppStore.getState().activeSessionId === sessionId) state.setIsStreamActive(true);
      await requestHarnessAck({
        req: "send_message",
        session_id: sessionId,
        content: payload.prompt + selectionContext,
        model,
        api_method: payload.apiMethod,
        effort: payload.effort,
        permission_mode: permissionMode,
        service_tier: payload.serviceTier,
        images: payload.images,
      });

      state.setSessionPrefs(sessionId, {
        modelId: model,
        modelLabel: payload.modelLabel,
        apiMethod: payload.apiMethod,
        effort: payload.effort,
        permissionMode,
        serviceTier: payload.serviceTier,
      });
      state.clearPendingSessionPrefs(sessionId);
      for (const job of stagedSubagentJobs) {
        if (job.value && job.readCurrent() === job.value) {
          job.clear();
        }
      }
      if (created) {
        retryDraft.current = undefined;
        if (target?.shouldContinue?.() !== false && useAppStore.getState().activeRoute === "home") {
          state.setActiveSession(sessionId, created.title);
        }
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
        void queryClient.invalidateQueries({ queryKey: ["workspace", "ledger"] });
      }
      return created;
    } catch (error) {
      if (sessionId && submittedTurnId && useLiveTraceStore.getState().liveTurnsBySession[sessionId]?.id === submittedTurnId) {
        clearSessionLiveTurn(sessionId);
        if (sessionId === useAppStore.getState().activeSessionId) state.setIsStreamActive(false);
      }
      if (sessionId) void queryClient.invalidateQueries({ queryKey: chatHistoryQueryKey(sessionId) });
      throw error;
    } finally {
      if (sessionId && submittedTurnId) acknowledgeSessionTurn(sessionId, submittedTurnId);
      inFlight.current.delete(submitKey);
    }
  }, [queryClient]);
}
