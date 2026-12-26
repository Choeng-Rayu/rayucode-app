import * as React from "react";
import { inferencePickerStage, mergeBuiltinSlashCommands, rankSlashMatches } from "../../../../../../electron/shared/session-slash-requests.js";
import { toast } from "sonner";
import { requireOperation } from "@/lib/operation-result";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  fromHarnessPermissionMode,
  type CacheTtl,
  type CommandDescriptorView,
  type EffortLevel,
  type ModelRouteOptionView,
  type PermissionModeId,
  type ServiceTier,
} from "@shared/vscodeProtocol";
import type {
  SlashCommandDescriptor,
  SlashSkillDescriptor,
} from "@rayu-dev/rayucode-session-core/client";

import { callRpc, isVsCodeWebview, useAppStore } from "@/lib";

import {
  BUILTIN_SLASH_COMMANDS,
  DEFAULT_CACHE_TTL,
  DEFAULT_EFFORT,
  DEFAULT_MODEL_ID,
  DEFAULT_MODEL_LABEL,
  DEFAULT_SERVICE_TIER,
  FALLBACK_MODELS,
  FALLBACK_PERMISSION_MODES,
  formatHarnessModelSpec,
  normalizeEffortLevel,
  normalizeProviderIdForLookup,
} from "../constants";
import type {
  ModelOption,
  PermissionModeOption,
  SlashCommandItem,
} from "../types";

export function capabilitiesQueryOptions(sessionId?: string | null) {
  return queryOptions({
    queryKey: ["composer", "capabilities", sessionId ?? "global"] as const,
    queryFn: () =>
      callRpc("capabilities.get", {
        sessionId: sessionId ?? undefined,
      }),
    staleTime: 60_000,
  });
}

export function modelSettingsQueryOptions(sessionId?: string | null) {
  return queryOptions({
    queryKey: ["composer", "model-settings", sessionId ?? "global"] as const,
    queryFn: () =>
      callRpc("settings.models.get", {
        sessionId: sessionId ?? undefined,
      }),
    staleTime: 30_000,
  });
}

export function providersQueryOptions() {
  return queryOptions({
    queryKey: ["composer", "providers"] as const,
    queryFn: () => callRpc("settings.providers.list"),
    staleTime: 30_000,
  });
}

export function workspaceFoldersQueryOptions() {
  return queryOptions({
    queryKey: ["composer", "workspace-folders"] as const,
    queryFn: () => callRpc("workspace.listFolders"),
    staleTime: 30_000,
  });
}

export function workspaceBranchesQueryOptions(workspacePath?: string | null) {
  return queryOptions({
    queryKey: [
      "composer",
      "workspace-branches",
      workspacePath ?? "default",
    ] as const,
    queryFn: () =>
      callRpc("workspace.listBranches", {
        workspacePath: workspacePath ?? undefined,
      }),
    staleTime: 20_000,
  });
}

export function workspaceFilesQueryOptions(
  query: string,
  sessionId?: string | null,
  workspacePath?: string,
) {
  return queryOptions({
    queryKey: [
      "composer",
      "workspace-files",
      sessionId ?? workspacePath ?? "default",
      query,
    ] as const,
    queryFn: () =>
      callRpc("workspace.findFiles", {
        sessionId: sessionId ?? undefined,
        workspacePath,
        includeFolders: true,
        query,
        limit: 30,
      }),
    staleTime: 15_000,
  });
}

export function skillsListQueryOptions() {
  return queryOptions({
    queryKey: ["composer", "skills"] as const,
    queryFn: () => callRpc("plugins.skills.list"),
    staleTime: 30_000,
  });
}

export function voiceFeaturesQueryOptions() {
  return queryOptions({
    queryKey: ["composer", "voice-features"] as const,
    queryFn: () => callRpc("settings.features.get"),
    staleTime: 30_000,
  });
}

export function recentSessionsQueryOptions() {
  return queryOptions({
    queryKey: ["sessions", "list", { includeArchived: false }] as const,
    queryFn: () => callRpc("sessions.list", { includeArchived: false }),
    staleTime: 15_000,
  });
}

export function contextSnapshotQueryOptions(sessionId?: string | null) {
  const targetSessionId =
    sessionId ?? (!isVsCodeWebview() ? "ses_vscode_shell" : null);
  return queryOptions({
    queryKey: [
      "composer",
      "context-snapshot",
      targetSessionId ?? "none",
    ] as const,
    queryFn: () =>
      callRpc("workspace.contextSnapshot", {
        sessionId: targetSessionId!,
      }),
    enabled: Boolean(targetSessionId),
    staleTime: 15_000,
  });
}

function stripModelSpecPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx === -1) return trimmed;
  return trimmed.slice(colonIdx + 1) || trimmed;
}

function mapRouteToModelOption(route: ModelRouteOptionView): {
  option: ModelOption;
  explicitlyAvailable: boolean;
} {
  const id = route.model || route.id;
  const provider =
    normalizeProviderIdForLookup(route.provider || "rayu") || "rayu";
  const modelSpec =
    route.modelSpec ||
    formatHarnessModelSpec(id, route.provider || provider, route.apiMethod) ||
    id;
  const supportedEfforts =
    route.supportedEfforts !== undefined
      ? route.supportedEfforts
      : route.supportsEffort === false
        ? []
        : undefined;
  return {
    option: {
      id,
      modelSpec,
      label: route.label || id,
      provider,
      apiMethod: route.apiMethod,
      authMethod: route.authMethod,
      accountLabel: route.accountLabel,
      subtitle:
        route.detail ||
        (route.pricingLabel ? route.pricingLabel : undefined) ||
        (route.available === false ? "Unavailable" : undefined),
      available: route.available !== false,
      supportedEfforts,
      defaultEffort: route.defaultEffort,
      contextWindow: route.contextWindow,
      ...(route.accessStatus ? { accessStatus: route.accessStatus } : {}),
      ...(route.requestUrl ? { requestUrl: route.requestUrl } : {}),
      ...(route.requiresPolicy !== undefined
        ? { requiresPolicy: route.requiresPolicy }
        : {}),
      ...(route.policyVersion !== undefined
        ? { policyVersion: route.policyVersion }
        : {}),
      ...(route.policyTitle ? { policyTitle: route.policyTitle } : {}),
    },
    explicitlyAvailable: route.available === true,
  };
}

export function useComposerModelCatalog(sessionId?: string | null) {
  const queryClient = useQueryClient();
  const accountStatus = useAppStore((s) => s.accountStatus);
  const modelSettingsQuery = useQuery(modelSettingsQueryOptions(sessionId));
  const providersQuery = useQuery(providersQueryOptions());

  const accountScope = accountStatus?.signedIn
    ? `${accountStatus.authMethod}:${accountStatus.userId ?? ""}:${accountStatus.email ?? ""}:${accountStatus.displayName ?? ""}`
    : accountStatus === null
      ? "unknown"
      : "signed_out";
  const scopeKey = `${accountScope}::${sessionId ?? "global"}`;
  const scopeRef = React.useRef(scopeKey);
  scopeRef.current = scopeKey;
  const refreshInFlightRef = React.useRef<{
    scope: string;
    promise: Promise<unknown>;
  } | null>(null);

  const refreshMutation = useMutation({
    mutationFn: async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const capturedScope = scopeKey;
      const rpcPromise = callRpc("settings.models.refresh", {
        sessionId: sessionId ?? undefined,
      });
      const res = silent ? await rpcPromise : await requireOperation(rpcPromise);
      return { res, silent, capturedScope };
    },
    onSuccess: ({ res, silent, capturedScope }) => {
      if (scopeRef.current !== capturedScope) return;
      const isStaleResult = res.sources?.hosted === "stale" || !res.ok;
      const resultMessage =
        res.message ??
        (isStaleResult
          ? "Showing last known models — refresh failed"
          : undefined);
      if (!silent && resultMessage) toast.warning(resultMessage);
      const hasFreshRoutes =
        res.ok &&
        res.sources?.hosted === "fresh" &&
        Array.isArray(res.routes);
      if ((res.routes && res.routes.length > 0) || hasFreshRoutes) {
        queryClient.setQueryData(
          ["composer", "model-settings", sessionId ?? "global"] as const,
          (prev: Record<string, unknown> | undefined) =>
            prev
              ? {
                  ...prev,
                  routes: res.routes,
                  stale: isStaleResult,
                  message: isStaleResult
                    ? silent && prev.stale && typeof prev.message === "string"
                      ? prev.message
                      : resultMessage
                    : undefined,
                }
              : prev,
        );
      } else if (isStaleResult) {
        queryClient.setQueryData(
          ["composer", "model-settings", sessionId ?? "global"] as const,
          (prev: Record<string, unknown> | undefined) =>
            prev
              ? {
                  ...prev,
                  stale: true,
                  message:
                    silent && prev.stale && typeof prev.message === "string"
                      ? prev.message
                      : resultMessage,
                }
              : prev,
        );
      } else {
        void queryClient.invalidateQueries({
          queryKey: ["composer", "model-settings"],
        });
      }
      void queryClient.invalidateQueries({
        queryKey: ["composer", "providers"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["settings", "models"],
      });
    },
    onError: (err, options) => {
      if (options?.silent && scopeRef.current !== scopeKey) return;
      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : "Showing last known models — refresh failed";
      queryClient.setQueryData(
        ["composer", "model-settings", sessionId ?? "global"] as const,
        (prev: Record<string, unknown> | undefined) =>
          prev
            ? {
                ...prev,
                stale: true,
                message:
                  options?.silent && prev.stale && typeof prev.message === "string"
                    ? prev.message
                    : message,
              }
            : prev,
      );
    },
  });

  const refreshModels = React.useCallback(
    (options?: { silent?: boolean }) => {
      if (refreshInFlightRef.current?.scope === scopeKey) {
        return refreshInFlightRef.current.promise;
      }
      const promise = refreshMutation
        .mutateAsync(options)
        .then((payload) => payload.res)
        .finally(() => {
          if (refreshInFlightRef.current?.promise === promise) {
            refreshInFlightRef.current = null;
          }
        });
      refreshInFlightRef.current = { scope: scopeKey, promise };
      return promise;
    },
    [refreshMutation, scopeKey],
  );

  function invalidateModelSettings() {
    void queryClient.invalidateQueries({ queryKey: ["composer", "model-settings"] });
    void queryClient.invalidateQueries({ queryKey: ["settings", "models"] });
  }

  const setFastMutation = useMutation({
    mutationFn: (tier: ServiceTier) =>
      callRpc("settings.models.setFast", {
        tier,
        sessionId: sessionId ?? undefined,
      }),
    onSuccess: invalidateModelSettings,
  });

  const setCacheTtlMutation = useMutation({
    mutationFn: (ttl: CacheTtl) =>
      callRpc("settings.models.setCacheTtl", {
        ttl,
        sessionId: sessionId ?? undefined,
      }),
    onSuccess: invalidateModelSettings,
  });

  const setSubagentModelMutation = useMutation({
    mutationFn: (input: { model: string; scope: "session" | "global" }) =>
      requireOperation(
        callRpc("settings.agents.setSubagentModel", {
          model: input.model,
          scope: input.scope,
          ...(input.scope === "session" && sessionId ? { sessionId } : {}),
        }),
      ),
    onSuccess: invalidateModelSettings,
  });

  const setSubagentEffortMutation = useMutation({
    mutationFn: (input: { effort: string; scope: "session" | "global" }) =>
      requireOperation(
        callRpc("settings.agents.setSubagentEffort", {
          effort: input.effort,
          scope: input.scope,
          ...(input.scope === "session" && sessionId ? { sessionId } : {}),
        }),
      ),
    onSuccess: invalidateModelSettings,
  });

  // Preserve exact backend order from live discovered routes.
  // Never mix hardcoded FALLBACK_MODELS over real routes; in real VS Code webview return [] while loading/empty.
  const models: readonly ModelOption[] = (() => {
    const providers = providersQuery.data?.providers ?? [];
    const providerMap = new Map<string, (typeof providers)[number]>();
    for (const p of providers) {
      const normId = normalizeProviderIdForLookup(p.id);
      const existing = providerMap.get(normId);
      if (!existing || (existing.status !== "ready" && p.status === "ready")) {
        providerMap.set(normId, p);
      }
    }

    const liveRoutes = modelSettingsQuery.data?.routes;
    const baseEntries: Array<{
      option: ModelOption;
      explicitlyAvailable: boolean;
    }> =
      liveRoutes && liveRoutes.length > 0
        ? liveRoutes.map(mapRouteToModelOption)
        : isVsCodeWebview()
          ? []
          : FALLBACK_MODELS.map((m) => ({
              option: {
                ...m,
                provider: normalizeProviderIdForLookup(m.provider) || m.provider,
                modelSpec:
                  m.modelSpec ||
                  formatHarnessModelSpec(m.id, m.provider, m.apiMethod) ||
                  m.id,
              },
              explicitlyAvailable: false,
            }));

    const rayuProvider = providerMap.get("rayu");

    const isRayuEntry = (option: ModelOption): boolean =>
      normalizeProviderIdForLookup(option.provider) === "rayu" ||
      normalizeProviderIdForLookup(option.apiMethod) === "rayu" ||
      Boolean(option.modelSpec?.toLowerCase().startsWith("rayu:"));

    return baseEntries
      .filter(({ option }) => isRayuEntry(option))
      .map(({ option: m, explicitlyAvailable }) => {
        if (accountStatus?.signedIn) {
          return {
            ...m,
            provider: "rayu",
            available: m.available !== false,
            authMethod:
              m.authMethod ??
              (accountStatus.authMethod === "apiKey" ? "api_key" : "oauth"),
            accountLabel:
              m.accountLabel ??
              accountStatus.email ??
              accountStatus.displayName ??
              "Rayu Cloud",
            unavailableReason: undefined,
          };
        }
        if (accountStatus !== null && !accountStatus.signedIn) {
          return {
            ...m,
            provider: "rayu",
            available: false,
            unavailableReason: "Sign in to Rayu Cloud",
          };
        }
        if (rayuProvider) {
          const unavailableByProvider =
            rayuProvider.status === "expired" ||
            (rayuProvider.status === "needs_key" && !explicitlyAvailable);
          return {
            ...m,
            provider: "rayu",
            authMethod: m.authMethod ?? rayuProvider.authMethod,
            accountLabel:
              m.accountLabel ?? rayuProvider.accountLabel ?? rayuProvider.name,
            available: m.available !== false && !unavailableByProvider,
            unavailableReason:
              rayuProvider.status === "expired"
                ? `${rayuProvider.name} session expired`
                : rayuProvider.status === "needs_key" && !explicitlyAvailable
                  ? "Sign in to Rayu Cloud"
                  : m.unavailableReason,
          };
        }
        return { ...m, provider: "rayu" };
      });
  })();

  const configuredDefault =
    modelSettingsQuery.data?.defaultModel?.trim() || undefined;
  const matchedDefault: ModelOption | undefined = (() => {
    if (models.length === 0) return undefined;
    if (configuredDefault) {
      const exactSpecMatches = models.filter(
        (m) => m.modelSpec === configuredDefault,
      );
      if (exactSpecMatches.length > 0) {
        const best =
          exactSpecMatches.find((m) => m.available !== false) ??
          exactSpecMatches[0];
        if (best && best.available !== false) return best;
      }
      const idMatches = models.filter((m) => m.id === configuredDefault);
      if (idMatches.length > 0) {
        const best =
          idMatches.find((m) => m.available !== false) ?? idMatches[0];
        if (best && best.available !== false) return best;
      }
    }
    return models.find((m) => m.available !== false) ?? models[0];
  })();

  const defaultModelId =
    matchedDefault?.modelSpec ||
    matchedDefault?.id ||
    configuredDefault ||
    DEFAULT_MODEL_ID;
  const defaultModelLabel =
    matchedDefault?.label ||
    (configuredDefault
      ? stripModelSpecPrefix(configuredDefault)
      : DEFAULT_MODEL_LABEL) ||
    DEFAULT_MODEL_LABEL;
  const defaultEffort: EffortLevel = normalizeEffortLevel(
    modelSettingsQuery.data?.defaultEffort ?? DEFAULT_EFFORT,
  );
  const serviceTier: ServiceTier =
    modelSettingsQuery.data?.serviceTier ?? DEFAULT_SERVICE_TIER;
  const cacheTtl: CacheTtl =
    modelSettingsQuery.data?.cacheTtl ?? DEFAULT_CACHE_TTL;

  const rawModelSettings = modelSettingsQuery.data as
    | (NonNullable<typeof modelSettingsQuery.data> & {
        stale?: boolean;
        message?: string;
      })
    | undefined;
  const stale = Boolean(rawModelSettings?.stale);
  const catalogMessage = rawModelSettings?.message;
  const subagentModel = modelSettingsQuery.data?.subagentModel ?? null;
  const swarmGlobalDefault =
    modelSettingsQuery.data?.globalSubagentModel !== undefined
      ? modelSettingsQuery.data.globalSubagentModel
      : (modelSettingsQuery.data?.roleOverrides?.find(
          (r) => r.role === "swarm" && r.scope === "global",
        )?.model ?? null);
  const globalSubagentModel = swarmGlobalDefault ?? null;
  const agentProfiles = modelSettingsQuery.data?.profiles ?? [];
  const providerDefaultSubagentModel =
    modelSettingsQuery.data?.providerDefaultSubagentModel;
  const explicitSessionOverride = modelSettingsQuery.data?.subagentSessionOverride;
  const swarmSessionOverride = sessionId
    ? modelSettingsQuery.data?.roleOverrides?.find(
        (r) => r.role === "swarm" && r.scope === "session",
      )?.model
    : undefined;
  const subagentSessionOverride: string | null | undefined =
    explicitSessionOverride !== undefined
      ? explicitSessionOverride
      : !sessionId || !modelSettingsQuery.data
        ? undefined
        : swarmSessionOverride;

  return {
    models,
    defaultModel: matchedDefault,
    defaultModelId,
    defaultModelLabel,
    defaultEffort,
    serviceTier,
    cacheTtl,
    subagentModel,
    globalSubagentModel,
    subagentEffort: modelSettingsQuery.data?.subagentEffort ?? null,
    globalSubagentEffort: modelSettingsQuery.data?.globalSubagentEffort ?? null,
    supportsSubagentEffort:
      modelSettingsQuery.data?.supportsSubagentEffort === true,
    providerDefaultSubagentModel,
    subagentSessionOverride,
    agentProfiles,
    stale,
    catalogMessage,
    isRefreshing: refreshMutation.isPending,
    isSettingSubagentModel: setSubagentModelMutation.isPending,
    isSettingSubagentEffort: setSubagentEffortMutation.isPending,
    refreshModels,
    setServiceTier: (tier: ServiceTier) => setFastMutation.mutateAsync(tier),
    setCacheTtl: (ttl: CacheTtl) => setCacheTtlMutation.mutateAsync(ttl),
    setSubagentModel: (input: { model: string; scope: "session" | "global" }) =>
      setSubagentModelMutation.mutateAsync(input),
    setSubagentEffort: (input: {
      effort: string;
      scope: "session" | "global";
    }) => setSubagentEffortMutation.mutateAsync(input),
  };
}

export function useWorkspaceFilesSearch(
  query: string,
  enabled: boolean,
  sessionId?: string | null,
  workspacePath?: string,
) {
  return useQuery({
    ...workspaceFilesQueryOptions(query, sessionId, workspacePath),
    enabled,
  });
}

function mapDescriptorToSlashItem(
  cmd: CommandDescriptorView,
): SlashCommandItem {
  const cleanName = cmd.name.trim().replace(/^\/+/, "");
  return {
    command: `/${cleanName}`,
    name: cleanName,
    insertText: cmd.arg_hint ? `/${cleanName} ` : `/${cleanName}`,
    description: cmd.description,
    kind: "runtime",
    category: cmd.category,
    argHint: cmd.arg_hint,
    requiresSession: cmd.requires_session,
    dispatch: cmd.dispatch,
  };
}

export function useSlashCommandsCatalog(
  query: string,
  enabled: boolean,
  sessionId?: string | null,
): {
  commands: SlashCommandItem[];
  engineCommands: SlashCommandItem[];
  skillCommands: SlashCommandItem[];
  commandDescriptors: SlashCommandDescriptor[];
  skillDescriptors: SlashSkillDescriptor[];
  permissionModes: PermissionModeOption[];
  capabilitiesSupported: boolean;
  isLoading: boolean;
} {
  const capabilitiesQuery = useQuery({
    ...capabilitiesQueryOptions(sessionId),
    enabled: true,
  });
  const skillsQuery = useQuery({
    ...skillsListQueryOptions(),
    enabled: enabled || capabilitiesQuery.isSuccess,
  });

  const capabilitiesSupported = capabilitiesQuery.data?.supported === true;

  const fallbackCommandDescriptors: SlashCommandDescriptor[] =
    mergeBuiltinSlashCommands(
      BUILTIN_SLASH_COMMANDS.map((cmd) => ({
        name: cmd.command.slice(1),
        description: cmd.description,
        category: cmd.category ?? "runtime",
        arg_hint: cmd.argHint,
        requires_session: cmd.requiresSession,
        dispatch: cmd.dispatch,
      })),
    ).slice();

  const mergedEngineCommands: readonly CommandDescriptorView[] = capabilitiesSupported
    ? (mergeBuiltinSlashCommands(
        capabilitiesQuery.data?.commands ?? [],
      ) as readonly CommandDescriptorView[])
    : [];

  const rawEngineItems: SlashCommandItem[] = capabilitiesSupported
    ? mergedEngineCommands.map(mapDescriptorToSlashItem)
    : fallbackCommandDescriptors.map((cmd) =>
        mapDescriptorToSlashItem(cmd as CommandDescriptorView),
      );

  const rawSkillItems: SlashCommandItem[] = (skillsQuery.data?.skills ?? [])
    .filter((skill) => skill.installed !== false)
    .map((skill) => {
      const cleanName = skill.name.trim().replace(/^\/+/, "");
      return {
        command: `/${cleanName}`,
        name: cleanName,
        insertText: `/${cleanName} `,
        description: skill.description,
        kind: "skill" as const,
        category: "skill",
        dispatch: { kind: "skill" as const, name: cleanName },
      };
    });

  const cleanQuery = query.trim().replace(/^\/+/, "").toLowerCase();
  const matches = (item: SlashCommandItem) =>
    !cleanQuery ||
    item.command.toLowerCase().includes(cleanQuery) ||
    item.description.toLowerCase().includes(cleanQuery) ||
    (item.argHint ?? "").toLowerCase().includes(cleanQuery) ||
    (item.category ?? "").toLowerCase().includes(cleanQuery);

  const engineCommands = rankSlashMatches(
    rawEngineItems.filter(matches),
    cleanQuery,
    (item) => item.command.slice(1),
    (item) =>
      Boolean(
        item.requiresSession &&
          !sessionId &&
          !inferencePickerStage(item.dispatch),
      ),
  );
  const skillCommands = rankSlashMatches(
    rawSkillItems.filter(matches),
    cleanQuery,
    (item) => item.command.slice(1),
  );
  const commands = [...engineCommands, ...skillCommands];

  const commandDescriptors: SlashCommandDescriptor[] = capabilitiesSupported
    ? mergedEngineCommands.map((cmd) => ({
        name: cmd.name,
        description: cmd.description,
        category: cmd.category,
        arg_hint: cmd.arg_hint,
        requires_session: cmd.requires_session,
        dispatch: cmd.dispatch,
      }))
    : fallbackCommandDescriptors;

  // Keep the established VS Code shortcut for the engine's background command.
  const backgroundCommand = commandDescriptors.find((cmd) => cmd.name === "background");
  if (backgroundCommand && !commandDescriptors.some((cmd) => cmd.name === "bg")) {
    commandDescriptors.push({ ...backgroundCommand, name: "bg" });
  }

  const skillDescriptors: SlashSkillDescriptor[] = (
    skillsQuery.data?.skills ?? []
  )
    .filter((skill) => skill.installed !== false)
    .map((skill) => ({
      name: skill.name,
      description: skill.description,
    }));

  const rawPermissionModes = capabilitiesSupported
    ? (capabilitiesQuery.data?.permission_modes ?? [])
    : [];
  const permissionModes: PermissionModeOption[] =
    rawPermissionModes.length > 0
      ? rawPermissionModes.map((desc) => {
          const uiId = fromHarnessPermissionMode(desc.id);
          const fallback = FALLBACK_PERMISSION_MODES.find((m) => m.id === uiId);
          return {
            id: uiId,
            label: fallback?.label ?? desc.label,
            description: desc.description || fallback?.description || "",
            isDefault: Boolean(desc.is_default),
            iconName: fallback?.iconName ?? "lock",
          };
        })
      : [...FALLBACK_PERMISSION_MODES];

  return {
    commands,
    engineCommands,
    skillCommands,
    commandDescriptors,
    skillDescriptors,
    permissionModes,
    capabilitiesSupported,
    isLoading: capabilitiesQuery.isLoading || skillsQuery.isLoading,
  };
}

export function useCreateSessionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      workingDir?: string;
      permissionMode?: PermissionModeId;
      model?: string;
      effort?: EffortLevel;
      serviceTier?: ServiceTier;
      cacheTtl?: CacheTtl;
    }) => callRpc("sessions.create", params),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
}
