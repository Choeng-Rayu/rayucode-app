import * as React from "react"
import {
  resolveEffortLadder,
  type EffortLadder,
} from "@rayu-dev/rayucode-session-core/client"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { useAppStore } from "@/lib/app-store"
import { formatHarnessModelSpec } from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"

import {
  capabilitiesQueryOptions,
  createSession,
  isLastModelsCatalogFallback,
  modelsQueryOptions,
  permissionModesQueryOptions,
  refreshModelsCatalog,
  sessionsQueryKeys,
  sessionsQueryOptions,
} from "../api/sessions-api"
import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL_ID,
  DEFAULT_MODEL_LABEL,
  DEFAULT_PERMISSION_MODE_ID,
  FALLBACK_MODELS,
  FALLBACK_PERMISSION_MODES,
} from "../constants/models"
import { permissionModeIdSchema } from "../schemas"
import type {
  CreateSessionInput,
  ModelOption,
  PermissionModeId,
  ReasoningEffort,
  SessionSummary,
} from "../types"

const MODEL_ID_STORAGE_KEY = "rayu-model-id"
/** The effort the user picked. Nothing is stored for a model at its default. */
const EFFORT_STORAGE_KEY = "rayu-effort-picked"
/** Up to 0.1.47 this also held the default of a model, "low" for all Rayu models. */
const OLD_EFFORT_STORAGE_KEY = "rayu-effort"
const PERMISSION_MODE_STORAGE_KEY = "rayu-permission-mode"

function readStoredModelId(): string {
  if (typeof window === "undefined") return DEFAULT_MODEL_ID
  try {
    return window.localStorage.getItem(MODEL_ID_STORAGE_KEY) || DEFAULT_MODEL_ID
  } catch {
    return DEFAULT_MODEL_ID
  }
}

function readStoredEffort(): ReasoningEffort {
  if (typeof window === "undefined") return DEFAULT_EFFORT
  try {
    const picked = window.localStorage.getItem(EFFORT_STORAGE_KEY)
    const old = window.localStorage.getItem(OLD_EFFORT_STORAGE_KEY)
    const raw = (picked ?? old ?? "").trim().toLowerCase()
    if (!raw || raw === "auto") return DEFAULT_EFFORT
    if (picked === null && raw === "low") return DEFAULT_EFFORT
    return raw
  } catch {
    return DEFAULT_EFFORT
  }
}

function persistEffort(nextEffort: string): void {
  if (typeof window === "undefined") return
  try {
    const normalized = nextEffort.trim().toLowerCase()
    window.localStorage.removeItem(OLD_EFFORT_STORAGE_KEY)
    if (!normalized || normalized === "auto") {
      window.localStorage.removeItem(EFFORT_STORAGE_KEY)
    } else {
      window.localStorage.setItem(EFFORT_STORAGE_KEY, normalized)
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * The effort after a switch to another model. A level the user picked moves
 * along. A level that was only the default of the old model does not.
 */
function effortAfterModelSwitch(
  current: string,
  oldDefault: string,
  picked: string,
  nextLadder: EffortLadder
): string {
  const wasOnlyDefault = current === oldDefault && current !== picked
  // A model without levels has no current one, so the picked level comes back.
  const wanted = current === "" ? picked : wasOnlyDefault ? "" : current
  return (
    nextLadder.stops.find((stop) => stop.toLowerCase() === wanted) ??
    nextLadder.defaultStop ??
    ""
  )
}

function readStoredPermissionMode(): PermissionModeId {
  if (typeof window === "undefined") return DEFAULT_PERMISSION_MODE_ID
  try {
    const raw = window.localStorage.getItem(PERMISSION_MODE_STORAGE_KEY)
    const parsed = permissionModeIdSchema.safeParse(raw)
    return parsed.success ? parsed.data : DEFAULT_PERMISSION_MODE_ID
  } catch {
    return DEFAULT_PERMISSION_MODE_ID
  }
}

function persistPermissionMode(mode: PermissionModeId): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(PERMISSION_MODE_STORAGE_KEY, mode)
  } catch {
    // ignore storage errors
  }
}

function normalizeModelKey(id: string): string {
  return id.trim().replace(/^rayu:/i, "").toLowerCase()
}

function findModelOption(
  models: readonly ModelOption[],
  modelId?: string | null,
  provider?: string | null
): ModelOption | undefined {
  const raw = modelId?.trim()
  if (!raw) return undefined
  const prov = provider?.trim().toLowerCase()
  const normalized = normalizeModelKey(raw)
  if (prov === "rayu") {
    const rayuPrefixed = raw.toLowerCase().startsWith("rayu:")
      ? raw
      : `rayu:${raw}`
    const rayuMatch = models.find(
      (m) =>
        m.id === rayuPrefixed ||
        (m.provider.toLowerCase() === "rayu" &&
          normalizeModelKey(m.id) === normalized)
    )
    if (rayuMatch) return rayuMatch
  }
  const exact = models.find((m) => m.id === raw)
  if (exact) return exact
  return models.find(
    (m) =>
      normalizeModelKey(m.id) === normalized ||
      m.label.trim().toLowerCase() === raw.toLowerCase()
  )
}

export function useSessions() {
  return useQuery(sessionsQueryOptions())
}

export function useModelCatalog() {
  const queryClient = useQueryClient()
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const query = useQuery(modelsQueryOptions(activeSessionId))

  const refreshMutation = useMutation({
    mutationFn: async () => {
      const targetSessionId = activeSessionId
      const authSnapshot = useAppStore.getState().authState
      const authKey = authSnapshot?.signedIn
        ? `${authSnapshot.method}|${authSnapshot.user?.id ?? authSnapshot.user?.email ?? ""}`
        : "signed-out"
      const models = await refreshModelsCatalog(targetSessionId)
      return { targetSessionId, authKey, models }
    },
    onSuccess: ({ targetSessionId, authKey, models }) => {
      const currentAuth = useAppStore.getState().authState
      const currentAuthKey = currentAuth?.signedIn
        ? `${currentAuth.method}|${currentAuth.user?.id ?? currentAuth.user?.email ?? ""}`
        : "signed-out"
      if (authKey !== "signed-out" && authKey !== currentAuthKey) {
        return
      }
      queryClient.setQueryData(sessionsQueryKeys.models(targetSessionId), models)
      if (targetSessionId) {
        queryClient.setQueryData(sessionsQueryKeys.models(), models)
      }
    },
    // Preserve last good catalog on refresh failure (per AGENTS.md)
  })

  return {
    ...query,
    models:
      query.data && query.data.length > 0 ? query.data : [...FALLBACK_MODELS],
    stale: !query.data || query.data.length === 0 || isLastModelsCatalogFallback(),
    refreshModels: refreshMutation.mutateAsync,
    isRefreshing: refreshMutation.isPending,
  }
}

/** How the catalog calls a model, e.g. "Opus 5.5". */
export function useModelLabel(): (model: string) => string | undefined {
  const { models } = useModelCatalog()
  return React.useCallback(
    (model) => findModelOption(models, model)?.label,
    [models]
  )
}

export function useCapabilities(sessionId?: string | null) {
  return useQuery(capabilitiesQueryOptions(sessionId ?? undefined))
}

export function usePermissionModes() {
  const query = useQuery(permissionModesQueryOptions())
  return {
    ...query,
    modes: query.data ?? [...FALLBACK_PERMISSION_MODES],
  }
}

export function useCreateSession() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CreateSessionInput) => createSession(input),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<SessionSummary[]>(
        sessionsQueryKeys.list(),
        (prev) => {
          const existing = prev ?? []
          const withoutDup = existing.filter((s) => s.id !== result.data.id)
          return [result.data, ...withoutDup]
        }
      )
      void queryClient.invalidateQueries({
        queryKey: sessionsQueryKeys.list(),
      })
      void queryClient.invalidateQueries({
        queryKey: ["models"],
      })
    },
  })
}

export function usePersistedInferenceSettings(models: readonly ModelOption[]) {
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const sessionModelInfo = useAppStore((s) =>
    s.activeSessionId ? s.sessionModelInfoBySession[s.activeSessionId] : undefined
  )
  const [localModelId, setLocalModelId] = React.useState<string>(readStoredModelId)
  const [localEffort, setLocalEffort] =
    React.useState<ReasoningEffort>(readStoredEffort)
  const [permissionMode, setPermissionModeState] =
    React.useState<PermissionModeId>(readStoredPermissionMode)
  const [deferredNoticeState, setDeferredNoticeState] = React.useState<{
    sessionId: string | null
    text: string
  } | null>(null)

  const sessionModel = sessionModelInfo?.model
  const sessionProvider = sessionModelInfo?.provider
  const selectedModel = React.useMemo<ModelOption>(() => {
    const fromSession = sessionModel
      ? findModelOption(models, sessionModel, sessionProvider)
      : undefined
    if (fromSession) return fromSession

    const fromLocal = findModelOption(models, localModelId)
    if (fromLocal) return fromLocal

    if (models[0]) return models[0]

    const fallbackId = sessionModel || localModelId || DEFAULT_MODEL_ID
    return {
      id: fallbackId,
      label:
        fallbackId && fallbackId !== DEFAULT_MODEL_ID
          ? fallbackId
          : DEFAULT_MODEL_LABEL,
      provider: sessionProvider || "rayu",
    }
  }, [localModelId, models, sessionModel, sessionProvider])

  const effortLadder = React.useMemo(
    () => resolveEffortLadder(selectedModel),
    [selectedModel]
  )

  const rawEffort = React.useMemo<ReasoningEffort>(() => {
    if (sessionModelInfo) {
      const sessionEffort =
        sessionModelInfo.reasoningEffort?.trim().toLowerCase() ?? ""
      return sessionEffort && sessionEffort !== "auto" ? sessionEffort : ""
    }
    return localEffort
  }, [localEffort, sessionModelInfo])

  const effectiveEffort = React.useMemo<ReasoningEffort>(() => {
    if (!effortLadder.supported) return ""
    const normalized = rawEffort.trim().toLowerCase()
    const match = effortLadder.stops.find((s) => s.toLowerCase() === normalized)
    return match ?? effortLadder.defaultStop ?? ""
  }, [effortLadder, rawEffort])

  const deferredNotice =
    deferredNoticeState && deferredNoticeState.sessionId === activeSessionId
      ? deferredNoticeState.text
      : null

  const defaultEffort = effortLadder.defaultStop?.toLowerCase() ?? ""
  const modelIdRef = React.useRef<string>(selectedModel.id)
  const effortRef = React.useRef<ReasoningEffort>(effectiveEffort)
  const defaultEffortRef = React.useRef<string>(defaultEffort)
  const pickedEffortRef = React.useRef<ReasoningEffort>(localEffort)
  const modelsRef = React.useRef<readonly ModelOption[]>(models)
  const permissionModeRef = React.useRef<PermissionModeId>(permissionMode)

  React.useEffect(() => {
    modelIdRef.current = selectedModel.id
  }, [selectedModel.id])

  React.useEffect(() => {
    effortRef.current = effectiveEffort
  }, [effectiveEffort])

  React.useEffect(() => {
    defaultEffortRef.current = defaultEffort
  }, [defaultEffort])

  React.useEffect(() => {
    pickedEffortRef.current = localEffort
  }, [localEffort])

  React.useEffect(() => {
    modelsRef.current = models
  }, [models])

  React.useEffect(() => {
    permissionModeRef.current = permissionMode
  }, [permissionMode])

  React.useEffect(() => {
    if (typeof window === "undefined") return
    const onSynced = (event: Event) => {
      const detail = (
        event as CustomEvent<{ sessionId?: string; mode?: PermissionModeId }>
      ).detail
      if (!detail?.mode) return
      const sid = useAppStore.getState().activeSessionId
      if (sid && detail.sessionId && detail.sessionId !== sid) return
      permissionModeRef.current = detail.mode
      setPermissionModeState(detail.mode)
      persistPermissionMode(detail.mode)
    }
    window.addEventListener("rayu:permission-mode-synced", onSynced)
    return () => {
      window.removeEventListener("rayu:permission-mode-synced", onSynced)
    }
  }, [])

  // Reconcile live active model & effort whenever daemon emits `model_info`.
  // Note: Rust `ApiEvent::ModelInfo` omits `reasoning_effort` when cleared
  // (`skip_serializing_if = "Option::is_none"`), so absent effort overwrites
  // (clears) any stale effort rather than preserving the prior value.
  React.useEffect(() => {
    return ipcClient.harness.onEvent((frame) => {
      if (frame.ev === "permission_mode_changed") {
        const sid = useAppStore.getState().activeSessionId
        const frameSid =
          typeof frame.session_id === "string" ? frame.session_id : ""
        if (sid && frameSid && frameSid !== sid) return
        const rawMode =
          typeof frame.mode === "string" ? frame.mode.trim() : ""
        const mappedMode: PermissionModeId | null =
          rawMode === "accept_edits" || rawMode === "acceptEdits"
            ? "acceptEdits"
            : rawMode === "full_manage" || rawMode === "fullManage"
              ? "fullManage"
              : rawMode === "default" ||
                  rawMode === "plan" ||
                  rawMode === "orchestrator"
                ? rawMode
                : null
        if (mappedMode) {
          permissionModeRef.current = mappedMode
          setPermissionModeState(mappedMode)
          persistPermissionMode(mappedMode)
        }
        return
      }
      if (frame.ev !== "model_info") return
      const sid = useAppStore.getState().activeSessionId
      const frameSid =
        typeof frame.session_id === "string" ? frame.session_id : ""
      if (sid && frameSid && frameSid !== sid) return

      const rawModel = typeof frame.model === "string" ? frame.model : ""
      const rawProvider =
        typeof frame.provider === "string" ? frame.provider : undefined
      const rawEffortFrame =
        typeof frame.reasoning_effort === "string"
          ? frame.reasoning_effort.trim().toLowerCase()
          : ""
      const cleanEffort =
        rawEffortFrame && rawEffortFrame !== "auto"
          ? rawEffortFrame
          : undefined

      const targetSid = frameSid || sid
      if (targetSid) {
        useAppStore.getState().setSessionModelInfo(targetSid, {
          model: rawModel || undefined,
          provider: rawProvider,
          reasoningEffort: cleanEffort,
        })
      } else {
        if (rawModel) {
          const matched = findModelOption(modelsRef.current, rawModel, rawProvider)
          if (matched) {
            setLocalModelId(matched.id)
          }
        }
        setLocalEffort(cleanEffort ?? "")
      }
      setDeferredNoticeState(null)
    })
  }, [])

  const setModel = React.useCallback(
    async (
      model: ModelOption
    ): Promise<{
      ok: boolean
      deferred?: boolean
      error?: string
      effort?: string
    }> => {
      const previousModelId = modelIdRef.current
      const previousEffort = effortRef.current
      const previousDefault = defaultEffortRef.current
      setLocalModelId(model.id)
      setDeferredNoticeState(null)

      const nextLadder = resolveEffortLadder(model)
      const reconciledEffort = effortAfterModelSwitch(
        previousEffort.trim().toLowerCase(),
        previousDefault,
        pickedEffortRef.current,
        nextLadder
      )
      defaultEffortRef.current = nextLadder.defaultStop?.toLowerCase() ?? ""

      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(MODEL_ID_STORAGE_KEY, model.id)
        } catch {
          // ignore storage errors
        }
      }

      const sid = useAppStore.getState().activeSessionId
      const previousSessionInfo = sid
        ? useAppStore.getState().sessionModelInfoBySession[sid]
        : undefined
      if (sid) {
        useAppStore.getState().setSessionModelInfo(sid, {
          provider: model.provider,
          model: model.id,
          reasoningEffort: reconciledEffort || undefined,
        })
      }

      const spec = formatHarnessModelSpec(model.id, model.provider, model.apiMethod)
      if (sid && !sid.startsWith("ses_") && spec) {
        const revertModel = () => {
          setLocalModelId(previousModelId)
          defaultEffortRef.current = previousDefault
          if (typeof window !== "undefined") {
            try {
              window.localStorage.setItem(MODEL_ID_STORAGE_KEY, previousModelId)
            } catch {
              // ignore storage errors
            }
          }
          useAppStore.getState().setSessionModelInfo(sid, {
            provider: previousSessionInfo?.provider,
            model: previousSessionInfo?.model ?? previousModelId,
            reasoningEffort:
              previousSessionInfo?.reasoningEffort ??
              (previousEffort || undefined),
          })
        }

        try {
          const res = await ipcClient.harness.setModel(sid, spec)
          if (!res || res.ok) {
            setDeferredNoticeState(null)
            if (
              nextLadder.supported &&
              reconciledEffort &&
              reconciledEffort.toLowerCase() !== previousEffort.trim().toLowerCase()
            ) {
              const effRes = await ipcClient.harness
                .setReasoningEffort(sid, reconciledEffort)
                .catch(() => null)
              if (effRes && !effRes.ok && effRes.code === "busy") {
                ipcClient.harness.clearSyncedEffort(sid)
                ipcClient.harness.stagePromptEffort(sid, reconciledEffort)
                setDeferredNoticeState({
                  sessionId: sid,
                  text: "Applies on next turn",
                })
                return { ok: true, deferred: true, effort: reconciledEffort }
              }
            }
            return { ok: true, effort: reconciledEffort }
          }
          if (res.code === "busy") {
            ipcClient.harness.clearSyncedModel(sid)
            ipcClient.harness.clearSyncedEffort(sid)
            if (reconciledEffort) {
              ipcClient.harness.stagePromptEffort(sid, reconciledEffort)
            }
            setDeferredNoticeState({
              sessionId: sid,
              text: "Applies on next turn",
            })
            return { ok: true, deferred: true, effort: reconciledEffort }
          }
          revertModel()
          const msg = res.error ?? `Failed to switch model to ${model.label}`
          toast.error(msg)
          return { ok: false, error: msg }
        } catch (error: unknown) {
          revertModel()
          const msg =
            error instanceof Error
              ? error.message
              : `Failed to switch model to ${model.label}`
          toast.error(msg)
          return { ok: false, error: msg }
        }
      }
      return { ok: true, effort: reconciledEffort }
    },
    []
  )

  const setEffort = React.useCallback(
    async (
      nextEffort: ReasoningEffort
    ): Promise<{ ok: boolean; deferred?: boolean; error?: string }> => {
      const normalized = nextEffort.trim().toLowerCase()
      if (!normalized || normalized === "auto") return { ok: true }

      const previousEffort = effortRef.current
      const previousPick = pickedEffortRef.current
      // Going back to the default is no pick, so other models keep theirs.
      const pick = normalized === defaultEffortRef.current ? "" : normalized
      pickedEffortRef.current = pick
      setLocalEffort(pick)
      persistEffort(pick)
      setDeferredNoticeState(null)

      const sid = useAppStore.getState().activeSessionId
      const previousSessionInfo = sid
        ? useAppStore.getState().sessionModelInfoBySession[sid]
        : undefined
      if (sid) {
        useAppStore.getState().setSessionModelInfo(sid, {
          ...previousSessionInfo,
          reasoningEffort: normalized,
        })
      }

      if (sid && !sid.startsWith("ses_")) {
        const revertEffort = () => {
          pickedEffortRef.current = previousPick
          setLocalEffort(previousPick)
          persistEffort(previousPick)
          useAppStore.getState().setSessionModelInfo(sid, {
            ...previousSessionInfo,
            reasoningEffort:
              previousSessionInfo?.reasoningEffort ??
              (previousEffort || undefined),
          })
        }

        try {
          const res = await ipcClient.harness.setReasoningEffort(sid, normalized)
          if (!res || res.ok) {
            setDeferredNoticeState(null)
            return { ok: true }
          }
          if (res.code === "busy") {
            ipcClient.harness.clearSyncedEffort(sid)
            ipcClient.harness.stagePromptEffort(sid, normalized)
            setDeferredNoticeState({
              sessionId: sid,
              text: "Applies on next turn",
            })
            return { ok: true, deferred: true }
          }
          revertEffort()
          const msg =
            res.error ?? `Failed to set reasoning effort to ${normalized}`
          toast.error(msg)
          return { ok: false, error: msg }
        } catch (error: unknown) {
          revertEffort()
          const msg =
            error instanceof Error
              ? error.message
              : "Failed to update reasoning effort"
          toast.error(msg)
          return { ok: false, error: msg }
        }
      }
      return { ok: true }
    },
    []
  )

  const setPermissionMode = React.useCallback(
    async (
      nextMode: PermissionModeId,
      onRevert?: (previous: PermissionModeId) => void,
      options?: { silentToast?: boolean }
    ): Promise<{ ok: boolean; error?: string; code?: string }> => {
      const previousMode = permissionModeRef.current
      permissionModeRef.current = nextMode
      setPermissionModeState(nextMode)
      persistPermissionMode(nextMode)

      const sid = useAppStore.getState().activeSessionId
      if (!sid) return { ok: true }

      const revert = (message: string) => {
        permissionModeRef.current = previousMode
        setPermissionModeState(previousMode)
        persistPermissionMode(previousMode)
        onRevert?.(previousMode)
        if (!options?.silentToast) {
          toast.error(message)
        }
      }

      try {
        const res = await ipcClient.harness.setPermissionMode(sid, nextMode)
        if (!res.ok) {
          const message =
            res.error ?? "RayuCode core rejected the permission mode"
          revert(message)
          return { ok: false, error: message, code: res.code }
        }
        return res
      } catch (error: unknown) {
        const message =
          error instanceof Error
            ? error.message
            : "Failed to update permission mode"
        revert(message)
        return { ok: false, error: message }
      }
    },
    []
  )

  return {
    activeSessionId,
    modelId: selectedModel.id,
    modelLabel: selectedModel.label,
    selectedModel,
    effort: effectiveEffort,
    effortLadder,
    deferredNotice,
    clearDeferredNotice: React.useCallback(
      () => setDeferredNoticeState(null),
      []
    ),
    permissionMode,
    setModel,
    setEffort,
    setPermissionMode,
  }
}
