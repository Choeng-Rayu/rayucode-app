import { compactSession } from "../../../electron/shared/compact-request.js";
import { runAgainWhenBack } from "../../../electron/shared/reconnect.js";
import type { Steer } from "../../../electron/shared/turn-recovery.js";
import { deriveTelegramHealthWarning } from "../../../electron/shared/telegram-constants.js";
import { matchesSavedSubagentEffort, readSubagentEffort } from "../../../electron/shared/subagent-model-selection.js";
import {
  deriveWorkspaceFoldersFromFiles,
  matchWorkspaceMentions,
} from "../../../electron/shared/composer-context.js";
import {
  findDirectWorkspaceFiles,
  findWorkspaceFolders,
} from "../../../electron/shared/workspace-folders.js";
import {
  OBSIDIAN_CONNECTORS_CATALOG,
  installSkillsFromSource,
  isUnsupportedSkillsInstallError,
} from "../../../electron/shared/skill-installer.js";
import { resolveDroppedReferences, saveDroppedFile } from "../bridges/composerDrop.js";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  HarnessError,
  type RayucodeClient,
  type RuntimeCommand,
} from "@rayu-dev/rayucode-sdk";
import {
  hasEnginePresentationDetail,
  mergeModelPickerDiscount,
  presentModelRoute,
} from "../../../electron/shared/model-presentation.js";
import {
  RAYU_ONLY_PROVIDER_ERROR,
  isRayuProviderId,
} from "../../../electron/shared/rayu-product-auth.js";
import { isGlobalRuntimeCommand } from "../../../electron/shared/runtime-commands.js";
import { normalizeTodoItems } from "@rayu-dev/rayucode-session-core/client";
import {
  RPC_METHODS,
  RpcContractSchemas,
  fromHarnessPermissionMode,
  parseRpcParams,
  toHarnessPermissionMode,
  type AccountStatusView,
  type AgentProfileView,
  type AgentRoleId,
  type AgentRoleOverrideView,
  type AmbientApprovalView,
  type AmbientStatusView,
  type AnalyticsSummaryView,
  type AppletStateView,
  type BackgroundProcessOutputView,
  type BackgroundProcessView,
  type CacheTtl,
  type CatalogSourceStatus,
  type ChangedFileStatus,
  type ChangedFileView,
  type ChangesStatusView,
  type ContextSnapshotView,
  type DaemonStatusView,
  type DoctorCheckView,
  type EffortChoice,
  type EffortLevel,
  type FeatureFlagsView,
  type FileChangeActionKind,
  type FileChangeActionResultView,
  type FileChangeConflictView,
  type FileChangeEntryView,
  type FileChangeHunkView,
  type FileChangeKind,
  type FileChangeStatus,
  type FileChangesSnapshotView,
  type FileDiffView,
  type FileReviewDecision,
  type GatewayStatusView,
  type HistoryImageView,
  type HistoryMessageView,
  type HistoryResponseStatsView,
  type HookEntryView,
  type HookEventId,
  type HostToWebviewMessage,
  type McpServerView,
  type McpTransport,
  type MemoryFactView,
  type MemoryInstructionFileView,
  type MemoryStatusView,
  type ModelRouteOptionView,
  type OvernightRunView,
  type PermissionModeId,
  type PopMessagesSnapshotView,
  type ProductivityReportView,
  type ProjectIconView,
  type ProviderEntryView,
  type SurfaceKind,
  type ProviderTransport,
  type QualityStatusView,
  type RemoteInfraStatusView,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type ScheduleItemView,
  type ServiceTier,
  type SessionHistoryView,
  type SessionSearchHitView,
  type SessionSourceTool,
  type SessionSummaryView,
  type ShortcutEntryView,
  type SidePanelPageView,
  type SkillView,
  type SwarmAgentView,
  type SwarmBoardMessageView,
  type SwarmStatusView,
  type SwarmSummaryView,
  type SwarmTodoItemView,
  type TelegramApprovalView,
  type TelegramStatusView,
  type TelemetryConfigView,
  type TodoItemView,
  type UpdateChannel,
  type VoiceStatusView,
  type WorkspaceFolderView,
  type WorkspaceIntegrationsView,
  type WorkspaceLedgerView,
} from "../../shared/vscodeProtocol.js";
import type {
  BackgroundProcessGroup,
  BackgroundProcessStatus,
} from "../../shared/vscodeProtocol.js";
import {
  buildRayuPlanLadder,
  buildVscodeLoginUrl,
  getRayuWebBase,
  type RayuCloudModelEntry,
  type RayuSignInMode,
} from "../auth/rayuHostAuthManager.js";

const execFileAsync = promisify(execFile);

function safeRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const trailingSegments: string[] = [];
    let cursor = resolved;
    while (true) {
      const parent = path.dirname(cursor);
      if (!parent || parent === cursor) {
        return resolved;
      }
      trailingSegments.unshift(path.basename(cursor));
      cursor = parent;
      try {
        return path.join(fs.realpathSync(cursor), ...trailingSegments);
      } catch {
        // Continue walking up to the deepest existing ancestor.
      }
    }
  }
}

function isSwarmWorkingDirAllowed(
  candidateDir: string,
  primaryWorkspaceDir?: string,
): boolean {
  const trimmed = candidateDir.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return false;
  const resolved = path.resolve(trimmed);
  const allowedRoots = [
    path.join(os.homedir(), ".rayu", "worktrees"),
    ...(primaryWorkspaceDir?.trim() ? [path.resolve(primaryWorkspaceDir.trim())] : []),
  ];
  const candidate = safeRealpath(resolved);
  return allowedRoots.some((root) => {
    const realRoot = safeRealpath(root);
    const rel = path.relative(realRoot, candidate);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}

const SWARM_TLDR_MARKER = "\u200b\u200b";
const SWARM_TLDR_STATES = new Set([
  "swarm-tldr:collapsed",
  "swarm-tldr:expanded",
]);

function unwrapSwarmTldrText(raw: string): string {
  if (!raw || !raw.startsWith(SWARM_TLDR_MARKER)) return raw;
  const afterStart = raw.slice(SWARM_TLDR_MARKER.length);
  const secondIdx = afterStart.indexOf(SWARM_TLDR_MARKER);
  if (secondIdx <= 0) return raw;
  const state = afterStart.slice(0, secondIdx);
  if (!SWARM_TLDR_STATES.has(state)) return raw;
  const rest = afterStart.slice(secondIdx + SWARM_TLDR_MARKER.length);
  const nl = rest.indexOf("\n");
  if (nl >= 0) {
    const body = rest.slice(nl + 1).trim();
    return body || rest.slice(0, nl).trim();
  }
  return rest.trim();
}

/**
 * Create an isolated git worktree under `~/.rayu/worktrees/` for a swarm worker
 * when `cwd` is inside a git repository. Returns `null` for non-git folders or
 * test stub paths so spawning degrades cleanly to the workspace directory.
 */
async function tryCreateSwarmGitWorktree(cwd: string): Promise<string | null> {
  const resolved = path.resolve(cwd);
  try {
    if (!fs.existsSync(resolved)) return null;
    const { stdout: topLevel } = await execFileAsync(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: resolved, timeout: 5_000 },
    );
    const repoRoot = topLevel.trim();
    if (!repoRoot) return null;

    let baseBranch = "HEAD";
    try {
      const { stdout: branchOut } = await execFileAsync(
        "git",
        ["rev-parse", "--abbrev-ref", "HEAD"],
        { cwd: repoRoot, timeout: 5_000 },
      );
      const trimmed = branchOut.trim();
      if (trimmed && trimmed !== "HEAD" && !trimmed.startsWith("worktree/")) {
        baseBranch = trimmed;
      }
    } catch {
      // Fall back to HEAD
    }

    const project = path.basename(repoRoot);
    const shortId = `${Date.now().toString(36).slice(-4)}-${randomBytes(2).toString("hex")}`;
    const safeBase = baseBranch.replace(/[^a-zA-Z0-9._-]+/g, "-");
    const newBranch = `worktree/${safeBase}-${shortId}`;
    const worktreesRoot = path.join(os.homedir(), ".rayu", "worktrees");
    const worktreePath = path.join(worktreesRoot, `${project}-${shortId}`);
    fs.mkdirSync(worktreesRoot, { recursive: true });
    await execFileAsync(
      "git",
      ["worktree", "add", "-b", newBranch, worktreePath, baseBranch],
      { cwd: repoRoot, timeout: 15_000 },
    ).catch(async () => {
      await execFileAsync(
        "git",
        ["worktree", "add", "-b", newBranch, worktreePath],
        { cwd: repoRoot, timeout: 15_000 },
      );
    });
    return worktreePath;
  } catch {
    return null;
  }
}

function parseTimestampMs(val: unknown, fallback = Date.now()): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val > 0 && val < 10_000_000_000 ? Math.round(val * 1000) : val;
  }
  if (typeof val === "string" && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0m";
  const totalMins = Math.max(1, Math.round(seconds / 60));
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

export function formatHarnessModelSpec(
  model: string,
  provider?: string,
  apiMethod?: string,
): string {
  const trimmed = model.trim();
  if (!trimmed || trimmed.toLowerCase() === "default") return "";
  if (trimmed.includes(":")) return trimmed;
  if (
    normalizeUiProviderId(provider ?? "") === "rayu" ||
    normalizeUiProviderId(apiMethod ?? "") === "rayu"
  ) {
    return `rayu:${trimmed}`;
  }
  return trimmed;
}

export function mapModelRouteOption(raw: unknown): ModelRouteOptionView | null {
  const r = asRecord(raw);
  const rawModel = typeof r.model === "string" ? r.model.trim() : "";
  if (!rawModel) return null;
  const bareModel = rawModel.replace(/^rayu:/i, "").trim();
  if (!bareModel) return null;
  const rawProvider = typeof r.provider === "string" ? r.provider.trim() : "";
  const provider =
    /^rayu:/i.test(rawModel) || !rawProvider
      ? "rayu"
      : normalizeUiProviderId(rawProvider);
  const rawApiMethod =
    typeof r.api_method === "string" && r.api_method.trim()
      ? r.api_method.trim()
      : typeof r.apiMethod === "string" && r.apiMethod.trim()
        ? r.apiMethod.trim()
        : undefined;
  const apiMethod = rawApiMethod ?? (provider === "rayu" ? "rayu" : undefined);
  const modelSpec = formatHarnessModelSpec(rawModel, provider, apiMethod);
  const id =
    provider === "rayu"
      ? `rayu:${bareModel}`
      : `${apiMethod || provider}:${bareModel}`;
  const { label, detail } = presentModelRoute({
    model: bareModel,
    provider,
    apiMethod,
    label: typeof r.label === "string" ? r.label : undefined,
    detail: typeof r.detail === "string" ? r.detail : undefined,
    presentation: r.presentation,
  });
  const rawAuthMethod =
    typeof r.auth_method === "string"
      ? r.auth_method.trim().toLowerCase()
      : typeof r.authMethod === "string"
        ? r.authMethod.trim().toLowerCase()
        : undefined;
  const authMethod: ModelRouteOptionView["authMethod"] =
    rawAuthMethod === "oauth" ||
    rawAuthMethod === "api_key" ||
    rawAuthMethod === "env" ||
    rawAuthMethod === "none"
      ? rawAuthMethod
      : undefined;
  const accountLabel =
    typeof r.account_label === "string" && r.account_label.trim()
      ? r.account_label.trim()
      : typeof r.accountLabel === "string" && r.accountLabel.trim()
        ? r.accountLabel.trim()
        : undefined;
  const available = typeof r.available === "boolean" ? r.available : undefined;
  const supportsEffort =
    typeof r.supports_effort === "boolean"
      ? r.supports_effort
      : typeof r.supportsEffort === "boolean"
        ? r.supportsEffort
        : undefined;
  const rawSupportedEfforts = Array.isArray(r.supported_efforts)
    ? r.supported_efforts
    : Array.isArray(r.supportedEfforts)
      ? r.supportedEfforts
      : undefined;
  const supportedEfforts = rawSupportedEfforts
    ? rawSupportedEfforts
        .filter((e): e is string => typeof e === "string" && e.trim().length > 0)
        .map((e) => e.trim())
    : undefined;
  const defaultEffort =
    typeof r.default_effort === "string"
      ? r.default_effort
      : r.default_effort === null
        ? null
        : typeof r.defaultEffort === "string"
          ? r.defaultEffort
          : r.defaultEffort === null
            ? null
            : undefined;
  const supportsFast =
    typeof r.supports_fast === "boolean"
      ? r.supports_fast
      : typeof r.supportsFast === "boolean"
        ? r.supportsFast
        : undefined;
  const contextWindow =
    typeof r.context_window === "number" && r.context_window > 0
      ? Math.round(r.context_window)
      : typeof r.contextWindow === "number" && r.contextWindow > 0
        ? Math.round(r.contextWindow)
        : undefined;
  const pricingLabel =
    typeof r.pricing_label === "string"
      ? r.pricing_label
      : typeof r.pricingLabel === "string"
        ? r.pricingLabel
        : undefined;
  const nestedAccess = asRecord(r.access);
  const accessMode =
    typeof nestedAccess.access_mode === "string" && nestedAccess.access_mode.trim()
      ? nestedAccess.access_mode.trim()
      : typeof r.access_mode === "string" && r.access_mode.trim()
        ? r.access_mode.trim()
        : typeof r.accessMode === "string" && r.accessMode.trim()
          ? r.accessMode.trim()
          : undefined;
  const accessStatus =
    typeof nestedAccess.access_status === "string" &&
    nestedAccess.access_status.trim()
      ? nestedAccess.access_status.trim()
      : typeof r.access_status === "string" && r.access_status.trim()
        ? r.access_status.trim()
        : typeof r.accessStatus === "string" && r.accessStatus.trim()
          ? r.accessStatus.trim()
          : undefined;
  const requestUrl =
    typeof nestedAccess.request_url === "string" &&
    nestedAccess.request_url.trim()
      ? nestedAccess.request_url.trim()
      : typeof r.request_url === "string" && r.request_url.trim()
        ? r.request_url.trim()
        : typeof r.requestUrl === "string" && r.requestUrl.trim()
          ? r.requestUrl.trim()
          : undefined;
  const requiresPolicy =
    typeof nestedAccess.requires_policy === "boolean"
      ? nestedAccess.requires_policy
      : typeof r.requires_policy === "boolean"
        ? r.requires_policy
        : typeof r.requiresPolicy === "boolean"
          ? r.requiresPolicy
          : undefined;
  const rawPolicyVersion =
    typeof nestedAccess.policy_version === "number"
      ? nestedAccess.policy_version
      : typeof r.policy_version === "number"
        ? r.policy_version
        : typeof r.policyVersion === "number"
          ? r.policyVersion
          : undefined;
  const policyVersion =
    rawPolicyVersion !== undefined &&
    Number.isInteger(rawPolicyVersion) &&
    rawPolicyVersion > 0
      ? rawPolicyVersion
      : undefined;
  const policyTitle =
    typeof nestedAccess.policy_title === "string" &&
    nestedAccess.policy_title.trim()
      ? nestedAccess.policy_title.trim()
      : typeof r.policy_title === "string" && r.policy_title.trim()
        ? r.policy_title.trim()
        : typeof r.policyTitle === "string" && r.policyTitle.trim()
          ? r.policyTitle.trim()
          : undefined;

  return {
    id,
    model: bareModel,
    ...(modelSpec ? { modelSpec } : {}),
    provider,
    label,
    ...(apiMethod !== undefined ? { apiMethod } : {}),
    ...(authMethod !== undefined ? { authMethod } : {}),
    ...(accountLabel !== undefined ? { accountLabel } : {}),
    ...(available !== undefined ? { available } : {}),
    ...(detail ? { detail } : {}),
    ...(supportsEffort !== undefined ? { supportsEffort } : {}),
    ...(supportedEfforts !== undefined ? { supportedEfforts } : {}),
    ...(defaultEffort !== undefined ? { defaultEffort } : {}),
    ...(supportsFast !== undefined ? { supportsFast } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(pricingLabel !== undefined ? { pricingLabel } : {}),
    ...(accessMode !== undefined ? { accessMode } : {}),
    ...(accessStatus !== undefined ? { accessStatus } : {}),
    ...(requestUrl !== undefined ? { requestUrl } : {}),
    ...(requiresPolicy !== undefined ? { requiresPolicy } : {}),
    ...(policyVersion !== undefined ? { policyVersion } : {}),
    ...(policyTitle !== undefined ? { policyTitle } : {}),
  };
}

const LOCKED_ROUTE_ACCESS_STATUSES = new Set([
  "request_required",
  "request_pending",
  "request_rejected",
  "policy_acceptance_required",
  "permission_required",
  "denied",
]);

function isLockedRouteAccessStatus(status?: string): boolean {
  return Boolean(status && LOCKED_ROUTE_ACCESS_STATUSES.has(status));
}

const ENGINE_UNAVAILABLE_STATUSES = new Set([
  "disabled",
  "maintenance",
  "unavailable",
]);

function isAllowedRouteAccessStatus(status?: string): boolean {
  return status === undefined || status.trim().toLowerCase() === "allowed";
}

function isExplicitAllowedAccessStatus(status?: string): boolean {
  return typeof status === "string" && status.trim().toLowerCase() === "allowed";
}

function isEngineUnavailableStatus(status?: string): boolean {
  return (
    typeof status === "string" &&
    ENGINE_UNAVAILABLE_STATUSES.has(status.trim().toLowerCase())
  );
}

export interface ReconcileAuthConsistentRoutesInput {
  rawRoutes?: readonly unknown[];
  hostAccount?: AccountStatusView;
  rayuHostedModels?: readonly RayuCloudModelEntry[];
  hostedCatalogStatus?: CatalogSourceStatus;
  hostedCatalogSource?: "entitlements" | "gateway";
  runtimeModel?: string;
  runtimeProvider?: string;
  fallbackActiveModel?: string;
}

export interface ReconcileAuthConsistentRoutesResult {
  routes: ModelRouteOptionView[];
  defaultModel?: string;
}

function accountScopeKey(account?: AccountStatusView): string {
  if (!account?.signedIn) return "signed_out";
  return `${account.authMethod}:${account.userId ?? ""}:${account.email ?? ""}:${account.displayName ?? ""}`;
}

export function reconcileAuthConsistentRoutes(
  input: ReconcileAuthConsistentRoutesInput,
): ReconcileAuthConsistentRoutesResult {
  const seenIds = new Set<string>();
  const enginePresentedCodes = new Set<string>();
  const mapped: ModelRouteOptionView[] = [];
  for (const raw of input.rawRoutes ?? []) {
    const option = mapModelRouteOption(raw);
    if (!option || option.provider !== "rayu" || seenIds.has(option.id)) continue;
    seenIds.add(option.id);
    if (hasEnginePresentationDetail(asRecord(raw).presentation)) {
      enginePresentedCodes.add(option.model);
    }
    mapped.push(option);
  }

  const hostAccount = input.hostAccount;
  let reconciled: ModelRouteOptionView[];

  if (hostAccount?.signedIn === true) {
    const rayuAuthMethod: "api_key" | "oauth" =
      hostAccount.authMethod === "apiKey" ? "api_key" : "oauth";
    const rayuAccountLabel =
      hostAccount.email ??
      hostAccount.displayName ??
      (hostAccount.authMethod === "apiKey" ? "Rayu API Key" : "Rayu Cloud");

    const hostedByCode = new Map<string, RayuCloudModelEntry>();
    for (const entry of input.rayuHostedModels ?? []) {
      const bare = entry.code.trim().replace(/^rayu:/i, "").trim();
      if (bare) hostedByCode.set(bare, entry);
    }

    const hasAuthoritativeEntitlements =
      input.hostedCatalogSource === "entitlements" &&
      (input.hostedCatalogStatus === "fresh" ||
        input.hostedCatalogStatus === "cached");
    const isStaleHosted = input.hostedCatalogStatus === "stale";

    const existingRayuCodes = new Set<string>();
    reconciled = [];
    for (const route of mapped) {
      const hosted = hostedByCode.get(route.model);
      if (!hosted && hasAuthoritativeEntitlements) {
        continue;
      }
      existingRayuCodes.add(route.model);

      const routeEngineUnavailable = isEngineUnavailableStatus(
        route.accessStatus,
      );
      const hostedIsExplicitAllowed = isExplicitAllowedAccessStatus(
        hosted?.accessStatus,
      );
      const routeIsExplicitAllowed = isExplicitAllowedAccessStatus(
        route.accessStatus,
      );
      const hostedIsDenialOrLock =
        hosted?.accessStatus !== undefined && !hostedIsExplicitAllowed;
      const routeIsDenialOrLock =
        route.accessStatus !== undefined &&
        !isAllowedRouteAccessStatus(route.accessStatus);
      const staleHostedConflictsWithRuntime =
        isStaleHosted &&
        ((hostedIsExplicitAllowed && routeIsDenialOrLock) ||
          (hostedIsDenialOrLock && routeIsExplicitAllowed));

      const useHostedAccess =
        !routeEngineUnavailable &&
        hosted?.accessStatus !== undefined &&
        !staleHostedConflictsWithRuntime;

      const accessMeta = useHostedAccess
        ? hosted
        : {
            accessStatus: route.accessStatus,
            requestUrl: hosted?.requestUrl ?? route.requestUrl,
            requiresPolicy: hosted?.requiresPolicy ?? route.requiresPolicy,
            policyVersion: hosted?.policyVersion ?? route.policyVersion,
            policyTitle: hosted?.policyTitle ?? route.policyTitle,
          };

      const available = isAllowedRouteAccessStatus(accessMeta?.accessStatus);
      const detail = enginePresentedCodes.has(route.model)
        ? route.detail
        : mergeModelPickerDiscount(route.detail, hosted?.discountPercent);
      const {
        accessStatus: _prevAccessStatus,
        requestUrl: _prevRequestUrl,
        requiresPolicy: _prevRequiresPolicy,
        policyVersion: _prevPolicyVersion,
        policyTitle: _prevPolicyTitle,
        ...baseRoute
      } = route;
      reconciled.push({
        ...baseRoute,
        available,
        authMethod: rayuAuthMethod,
        accountLabel: rayuAccountLabel,
        modelSpec: formatHarnessModelSpec(route.model, "rayu", "rayu"),
        ...(detail ? { detail } : {}),
        ...(accessMeta?.accessStatus !== undefined
          ? { accessStatus: accessMeta.accessStatus }
          : {}),
        ...(accessMeta?.requestUrl !== undefined
          ? { requestUrl: accessMeta.requestUrl }
          : {}),
        ...(accessMeta?.requiresPolicy !== undefined
          ? { requiresPolicy: accessMeta.requiresPolicy }
          : {}),
        ...(accessMeta?.policyVersion !== undefined
          ? { policyVersion: accessMeta.policyVersion }
          : {}),
        ...(accessMeta?.policyTitle !== undefined
          ? { policyTitle: accessMeta.policyTitle }
          : {}),
      });
    }

    for (const entry of input.rayuHostedModels ?? []) {
      const bare = entry.code.trim().replace(/^rayu:/i, "").trim();
      if (!bare || existingRayuCodes.has(bare)) continue;
      existingRayuCodes.add(bare);
      const available = isAllowedRouteAccessStatus(entry.accessStatus);
      const locked = isLockedRouteAccessStatus(entry.accessStatus);
      const display = presentModelRoute({
        model: bare,
        provider: "rayu",
        label: entry.label,
        detail: entry.description,
        discountPercent: entry.discountPercent,
      });
      reconciled.push({
        id: `rayu:${bare}`,
        model: bare,
        modelSpec: `rayu:${bare}`,
        provider: "rayu",
        label: display.label,
        apiMethod: "rayu",
        authMethod: rayuAuthMethod,
        accountLabel: rayuAccountLabel,
        available,
        ...(display.detail ? { detail: display.detail } : {}),
        ...(entry.supportsEffort !== undefined
          ? { supportsEffort: entry.supportsEffort }
          : {}),
        ...(entry.supportsFast !== undefined
          ? { supportsFast: entry.supportsFast }
          : {}),
        ...(entry.accessStatus !== undefined
          ? { accessStatus: entry.accessStatus }
          : {}),
        ...(locked && entry.requestUrl !== undefined
          ? { requestUrl: entry.requestUrl }
          : {}),
        ...(locked && entry.requiresPolicy !== undefined
          ? { requiresPolicy: entry.requiresPolicy }
          : {}),
        ...(locked && entry.policyVersion !== undefined
          ? { policyVersion: entry.policyVersion }
          : {}),
        ...(locked && entry.policyTitle !== undefined
          ? { policyTitle: entry.policyTitle }
          : {}),
      });
    }
  } else if (hostAccount?.signedIn === false) {
    reconciled = mapped.map((route) => ({
      ...route,
      available: false,
      detail: "Sign in to Rayu Cloud",
    }));
  } else {
    reconciled = mapped;
  }

  const availableRayuRoutes: ModelRouteOptionView[] = [];
  const unavailableRoutes: ModelRouteOptionView[] = [];

  for (const route of reconciled) {
    if (route.available === false) {
      unavailableRoutes.push(route);
    } else {
      availableRayuRoutes.push(route);
    }
  }

  const routes = [...availableRayuRoutes, ...unavailableRoutes];

  const candidateModel =
    input.runtimeModel?.trim() || input.fallbackActiveModel?.trim() || "";
  const candidateBare = candidateModel.replace(/^rayu:/i, "").trim();
  const candidateProvider = /^rayu:/i.test(candidateModel)
    ? "rayu"
    : input.runtimeProvider?.trim()
      ? normalizeUiProviderId(input.runtimeProvider)
      : undefined;

  let matched: ModelRouteOptionView | undefined;
  if (candidateModel) {
    if (candidateProvider) {
      matched = routes.find(
        (r) =>
          r.provider === candidateProvider &&
          (r.modelSpec === candidateModel || r.model === candidateBare),
      );
    }
    if (!matched) {
      matched = routes.find((r) => r.modelSpec === candidateModel);
    }
    if (!matched && !candidateProvider) {
      matched =
        routes.find(
          (r) =>
            r.available !== false &&
            (r.model === candidateBare || r.modelSpec === candidateModel),
        ) ??
        routes.find(
          (r) => r.model === candidateBare || r.modelSpec === candidateModel,
        );
    }
  }

  let defaultModel: string | undefined;
  if (matched && matched.available !== false) {
    defaultModel = matched.modelSpec || matched.model;
  } else {
    const firstAvailable = routes.find((r) => r.available !== false);
    if (firstAvailable) {
      defaultModel = firstAvailable.modelSpec || firstAvailable.model;
    } else {
      defaultModel = input.runtimeModel ?? input.fallbackActiveModel;
    }
  }

  return { routes, defaultModel };
}

const DATA_URL_PREFIX_RE = /^data:([^;]+);base64,/i;

/**
 * Normalize image attachments from either `[mediaType, base64]` tuples or
 * `ImageAttachmentView` objects (`{ mediaType, data: "data:image/...;base64,..." }`)
 * into the wire-level `[mediaType, rawBase64]` tuple format expected by Rust `SendMessage`.
 */
export function normalizeImageAttachments(raw: unknown): Array<[string, string]> {
  if (!Array.isArray(raw)) return [];
  const out: Array<[string, string]> = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const mediaType = typeof item[0] === "string" ? item[0].trim() : "";
      const rawData = typeof item[1] === "string" ? item[1].trim() : "";
      const match = DATA_URL_PREFIX_RE.exec(rawData);
      const base64 = match ? rawData.slice(match[0].length) : rawData;
      const effectiveMedia = mediaType || match?.[1] || "image/png";
      if (effectiveMedia && base64) {
        out.push([effectiveMedia, base64]);
      }
      continue;
    }
    if (typeof item === "object" && item !== null) {
      const obj = item as Record<string, unknown>;
      const rawData = typeof obj.data === "string" ? obj.data.trim() : "";
      const match = DATA_URL_PREFIX_RE.exec(rawData);
      const base64 = match ? rawData.slice(match[0].length) : rawData;
      const mediaType =
        (typeof obj.mediaType === "string" && obj.mediaType.trim()) ||
        (typeof obj.media_type === "string" && obj.media_type.trim()) ||
        match?.[1] ||
        "";
      if (mediaType && base64) {
        out.push([mediaType, base64]);
      }
    }
  }
  return out;
}

/**
 * Build a Rust `QuestionResponse` wire object (`{ kind: "answered", answers }` or `{ kind: "declined" }`)
 * from flat `{ answers: Record<string, string>, notes?: Record<string, string>, selected?: Record<string, number[]>, declined?: boolean }`.
 */
export function buildQuestionResponseWire(
  answers: Record<string, string>,
  notes?: Record<string, string>,
  options?: {
    selected?: Record<string, number[]>;
    declined?: boolean;
  },
): Record<string, unknown> {
  if (options?.declined) {
    return { kind: "declined" };
  }
  const allQuestions = new Set<string>([
    ...Object.keys(answers),
    ...Object.keys(options?.selected ?? {}),
  ]);
  const structured: Record<
    string,
    { selected?: number[]; custom?: string[]; notes?: string }
  > = {};
  for (const question of allQuestions) {
    const customAnswer = answers[question]?.trim() ?? "";
    const selectedIndices = (options?.selected?.[question] ?? []).filter(
      (idx) => Number.isInteger(idx) && idx >= 0,
    );
    const note = notes?.[question]?.trim();
    if (selectedIndices.length === 0 && !customAnswer) {
      continue;
    }
    structured[question] = {
      ...(selectedIndices.length > 0
        ? { selected: selectedIndices }
        : customAnswer
          ? { custom: [customAnswer] }
          : {}),
      ...(note ? { notes: note } : {}),
    };
  }
  if (Object.keys(structured).length === 0) {
    return { kind: "declined" };
  }
  return {
    kind: "answered",
    answers: structured,
  };
}

/**
 * Normalize raw webview harness request frames into canonical Harness API v1 `req:` frames.
 * Maps legacy `type:` / `op:` discriminants -> `req:`, `user_input` -> `send_message`,
 * `permission_response` `allow_once` -> `allow`, and wraps `question_response` `answers`.
 */
export function normalizeHarnessRequestFrame(
  rawFrame: Record<string, unknown>,
): Record<string, unknown> {
  const { v: _v, id: _id, type, op, req: explicitReq, ...rest } = rawFrame;
  const rawReq = explicitReq ?? type ?? op;
  const req = rawReq === "user_input" ? "send_message" : rawReq;
  const normalized: Record<string, unknown> = { ...rest };
  if (typeof req === "string" && req.trim()) {
    normalized.req = req.trim();
  }
  if (normalized.req === "permission_response" && normalized.decision === "allow_once") {
    normalized.decision = "allow";
  }
  if (
    normalized.req === "question_response" &&
    normalized.response === undefined &&
    (normalized.declined === true ||
      (typeof normalized.answers === "object" && normalized.answers !== null))
  ) {
    const answersRec: Record<string, string> = {};
    if (typeof normalized.answers === "object" && normalized.answers !== null) {
      for (const [k, val] of Object.entries(normalized.answers as Record<string, unknown>)) {
        if (typeof val === "string") answersRec[k] = val;
      }
    }
    const notesRec: Record<string, string> | undefined =
      typeof normalized.notes === "object" && normalized.notes !== null
        ? Object.fromEntries(
            Object.entries(normalized.notes as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    const selectedRec: Record<string, number[]> | undefined =
      typeof normalized.selected === "object" && normalized.selected !== null
        ? Object.fromEntries(
            Object.entries(normalized.selected as Record<string, unknown>)
              .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
              .map(([k, arr]) => [
                k,
                arr.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0),
              ]),
          )
        : undefined;
    const declined = normalized.declined === true;
    delete normalized.answers;
    delete normalized.notes;
    delete normalized.selected;
    delete normalized.declined;
    normalized.response = buildQuestionResponseWire(answersRec, notesRec, {
      selected: selectedRec,
      declined,
    });
  }
  if (
    (normalized.req === "send_message" || normalized.req === "soft_interrupt") &&
    Array.isArray(normalized.images)
  ) {
    normalized.images = normalizeImageAttachments(normalized.images);
  }
  return normalized;
}

function mapRawResponseStats(raw: unknown): HistoryResponseStatsView | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const durationSecs = typeof r.duration_secs === "number" ? r.duration_secs : undefined;
  const inputTokens = typeof r.input_tokens === "number" ? r.input_tokens : undefined;
  const outputTokens = typeof r.output_tokens === "number" ? r.output_tokens : undefined;
  const cacheReadTokens = typeof r.cache_read_tokens === "number" ? r.cache_read_tokens : undefined;
  const cacheCreationTokens =
    typeof r.cache_creation_tokens === "number" ? r.cache_creation_tokens : undefined;
  const rayuCredits = typeof r.rayu_credits === "number" ? r.rayu_credits : undefined;
  if (
    durationSecs === undefined &&
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheCreationTokens === undefined &&
    rayuCredits === undefined
  ) {
    return undefined;
  }
  return {
    ...(durationSecs !== undefined ? { durationSecs } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    ...(rayuCredits !== undefined ? { rayuCredits } : {}),
  };
}

export function mapRawHistoryMessage(
  raw: Record<string, unknown>,
  opts: { id: string; model?: string; images?: HistoryImageView[] },
): HistoryMessageView {
  const toolObj =
    raw.tool && typeof raw.tool === "object" && !Array.isArray(raw.tool)
      ? (raw.tool as Record<string, unknown>)
      : null;
  const responseStats = mapRawResponseStats(raw.response_stats);
  return {
    id: opts.id,
    role: typeof raw.role === "string" ? raw.role : "assistant",
    content: typeof raw.content === "string" ? raw.content : "",
    ...(opts.model ? { model: opts.model } : {}),
    ...(typeof toolObj?.id === "string" ? { toolId: toolObj.id } : {}),
    ...(typeof toolObj?.name === "string" ? { toolName: toolObj.name } : {}),
    ...(toolObj && toolObj.input !== undefined ? { toolInput: toolObj.input } : {}),
    ...(typeof raw.origin === "string" ? { origin: raw.origin } : {}),
    ...(typeof raw.visibility === "string" ? { visibility: raw.visibility } : {}),
    ...(raw.attempt_id === null || typeof raw.attempt_id === "string"
      ? { attemptId: raw.attempt_id }
      : {}),
    ...(typeof raw.attempt_reason === "string" ? { attemptReason: raw.attempt_reason } : {}),
    ...(typeof raw.attempt_status === "string" ? { attemptStatus: raw.attempt_status } : {}),
    ...(raw.stop_reason === null || typeof raw.stop_reason === "string"
      ? { stopReason: raw.stop_reason }
      : {}),
    ...(responseStats ? { responseStats } : {}),
    ...(opts.images && opts.images.length > 0 ? { images: opts.images } : {}),
  };
}

function classifyProcessGroup(toolName: string): BackgroundProcessGroup {
  const lower = toolName.toLowerCase();
  if (lower.includes("swarm") || lower.includes("agent") || lower.includes("worker")) {
    return "agents";
  }
  if (lower.includes("overnight") || lower.includes("memory") || lower.includes("schedule")) {
    return "runtime";
  }
  return "shells";
}

function normalizeProcessStatus(raw: unknown, done?: boolean): BackgroundProcessStatus {
  if (done) return "completed";
  if (typeof raw !== "string") return "running";
  const lower = raw.toLowerCase();
  if (lower === "stalled") return "stalled";
  if (lower === "completed" || lower === "done" || lower === "succeeded") return "completed";
  if (lower === "failed" || lower === "error" || lower === "cancelled") return "failed";
  if (lower === "superseded") return "superseded";
  return "running";
}

export function mapRawBackgroundTask(
  raw: Record<string, unknown>,
  fallbackSessionId = "",
): BackgroundProcessView {
  const now = Date.now();
  const progress = asRecord(raw.progress);
  const taskId = String(raw.task_id ?? raw.taskId ?? raw.id ?? `bg_${now}`);
  const sessionId = String(raw.session_id ?? raw.sessionId ?? fallbackSessionId);
  const toolName = String(raw.tool_name ?? raw.toolName ?? raw.command ?? "bash");
  const displayName = String(raw.display_name ?? raw.displayName ?? raw.label ?? toolName);
  const status = normalizeProcessStatus(raw.status, raw.done === true);

  const rawPercent =
    typeof raw.percent === "number"
      ? raw.percent
      : typeof progress.percent === "number"
        ? progress.percent
        : undefined;
  const percent =
    rawPercent !== undefined && Number.isFinite(rawPercent)
      ? Math.max(0, Math.min(100, rawPercent))
      : undefined;
  const current =
    typeof raw.current === "number"
      ? raw.current
      : typeof progress.current === "number"
        ? progress.current
        : undefined;
  const total =
    typeof raw.total === "number"
      ? raw.total
      : typeof progress.total === "number"
        ? progress.total
        : undefined;
  const unit =
    typeof raw.unit === "string"
      ? raw.unit
      : typeof progress.unit === "string"
        ? progress.unit
        : undefined;
  const etaSeconds =
    typeof raw.eta_seconds === "number"
      ? raw.eta_seconds
      : typeof progress.eta_seconds === "number"
        ? progress.eta_seconds
        : undefined;
  const progressKind =
    percent !== undefined || (current !== undefined && total !== undefined)
      ? "determinate"
      : "indeterminate";

  const startedAtMs = parseTimestampMs(
    raw.started_at_ms ?? raw.startedAtMs ?? raw.started_at,
    now,
  );
  const updatedAtMs = parseTimestampMs(
    raw.updated_at_ms ?? raw.updatedAtMs ?? raw.completed_at ?? raw.started_at,
    startedAtMs,
  );

  return {
    taskId,
    sessionId,
    group: classifyProcessGroup(toolName),
    toolName,
    displayName,
    status,
    progressKind,
    percent,
    current,
    total,
    unit,
    summary: String(
      raw.summary ??
        progress.message ??
        raw.status_text ??
        (typeof raw.error === "string" && raw.error ? raw.error : undefined) ??
        displayName,
    ),
    etaSeconds,
    exitCode: typeof raw.exit_code === "number" ? raw.exit_code : undefined,
    outputFile:
      typeof raw.output_file === "string"
        ? raw.output_file
        : typeof raw.outputFile === "string"
          ? raw.outputFile
          : undefined,
    startedAtMs,
    updatedAtMs,
    durationSecs:
      typeof raw.duration_secs === "number" ? raw.duration_secs : undefined,
    stallQuietSecs:
      typeof raw.stall_quiet_secs === "number" ? raw.stall_quiet_secs : undefined,
    unread: typeof raw.unread === "boolean" ? raw.unread : undefined,
  };
}

function formatSwarmLiveStatus(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || undefined;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    const toolIntent =
      typeof rec.tool_intent === "string" && rec.tool_intent.trim()
        ? rec.tool_intent.trim()
        : typeof rec.toolIntent === "string" && rec.toolIntent.trim()
          ? rec.toolIntent.trim()
          : undefined;
    if (toolIntent) return toolIntent;

    const statusDetail =
      typeof rec.status_detail === "string" && rec.status_detail.trim()
        ? rec.status_detail.trim()
        : typeof rec.statusDetail === "string" && rec.statusDetail.trim()
          ? rec.statusDetail.trim()
          : undefined;
    const tool =
      typeof rec.tool_name === "string" && rec.tool_name.trim()
        ? rec.tool_name.trim()
        : typeof rec.toolName === "string" && rec.toolName.trim()
          ? rec.toolName.trim()
          : typeof rec.tool === "string" && rec.tool.trim()
            ? rec.tool.trim()
            : undefined;
    const phase =
      typeof rec.phase === "string" && rec.phase.trim()
        ? rec.phase.trim()
        : typeof rec.type === "string" && rec.type.trim()
          ? rec.type.trim()
          : typeof rec.kind === "string" && rec.kind.trim()
            ? rec.kind.trim()
            : typeof rec.state === "string" && rec.state.trim()
              ? rec.state.trim()
              : undefined;
    const rawBatch = rec.batch_progress ?? rec.batchProgress;
    const batchLabel = (() => {
      if (
        Array.isArray(rawBatch) &&
        rawBatch.length >= 2 &&
        typeof rawBatch[0] === "number" &&
        typeof rawBatch[1] === "number" &&
        rawBatch[1] > 0
      ) {
        return `${rawBatch[0]}/${rawBatch[1]} tools`;
      }
      if (rawBatch && typeof rawBatch === "object" && !Array.isArray(rawBatch)) {
        const batchObj = rawBatch as Record<string, unknown>;
        if (
          typeof batchObj.completed === "number" &&
          typeof batchObj.total === "number" &&
          batchObj.total > 0
        ) {
          return `${batchObj.completed}/${batchObj.total} tools`;
        }
      }
      return undefined;
    })();
    const detail =
      statusDetail ??
      (typeof rec.detail === "string" && rec.detail.trim()
        ? rec.detail.trim()
        : typeof rec.label === "string" && rec.label.trim()
          ? rec.label.trim()
          : undefined);

    if (tool && batchLabel) return `${tool} (${batchLabel})`;
    if (tool && phase && phase !== "tool_exec" && phase !== "running_tool") {
      return `${phase}: ${tool}`;
    }
    if (tool) return `Running ${tool}`;
    if (detail) return detail;
    if (batchLabel) return batchLabel;
    if (phase) return phase;
    const keys = Object.keys(rec);
    if (keys.length === 1) {
      const onlyKey = keys[0]!;
      const inner = rec[onlyKey];
      if (typeof inner === "string" && inner.trim()) {
        return `${onlyKey}: ${inner.trim()}`;
      }
      if (inner && typeof inner === "object") {
        const innerRec = inner as Record<string, unknown>;
        const innerLabel =
          typeof innerRec.tool === "string"
            ? innerRec.tool
            : typeof innerRec.name === "string"
              ? innerRec.name
              : typeof innerRec.detail === "string"
                ? innerRec.detail
                : undefined;
        return innerLabel ? `${onlyKey}: ${innerLabel}` : onlyKey;
      }
      return onlyKey;
    }
  }
  return undefined;
}

const MAX_SWARM_FILES_TOUCHED = 40;
const MAX_SWARM_OUTPUT_TAIL_CHARS = 1_200;
const MAX_SWARM_TEXT_CHARS = 1_500;
const MAX_SWARM_BOARD_MESSAGES = 80;

function truncateSwarmHead(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}…`;
}

function truncateSwarmTail(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `…${value.slice(value.length - maxChars)}`;
}

export function mapRawSwarmAgent(raw: unknown, idx: number): SwarmAgentView {
  const a = asRecord(raw);
  const runtime = asRecord(a.runtime);
  const rawTodoProg = a.todo_progress;
  let todoCompleted: number | undefined;
  let todoTotal: number | undefined;
  if (Array.isArray(rawTodoProg) && rawTodoProg.length >= 2) {
    if (typeof rawTodoProg[0] === "number") todoCompleted = rawTodoProg[0];
    if (typeof rawTodoProg[1] === "number") todoTotal = rawTodoProg[1];
  } else {
    const todoProg = asRecord(rawTodoProg);
    if (typeof a.todo_completed === "number") {
      todoCompleted = a.todo_completed;
    } else if (typeof todoProg.completed === "number") {
      todoCompleted = todoProg.completed;
    }
    if (typeof a.todo_total === "number") {
      todoTotal = a.todo_total;
    } else if (typeof todoProg.total === "number") {
      todoTotal = todoProg.total;
    }
  }

  const rawTodoItems = Array.isArray(a.todo_items) ? a.todo_items : [];
  const todoItems: SwarmTodoItemView[] = rawTodoItems
    .map((item) => {
      const rec = asRecord(item);
      const content =
        typeof rec.content === "string"
          ? rec.content
          : typeof rec.title === "string"
            ? rec.title
            : "";
      if (!content) return null;
      const rawIntents = Array.isArray(rec.tool_intents)
        ? rec.tool_intents
        : Array.isArray(rec.toolIntents)
          ? rec.toolIntents
          : [];
      const toolIntents = rawIntents
        .map((ti) => {
          const obj = asRecord(ti);
          const toolName = String(obj.tool_name ?? obj.toolName ?? "").trim();
          const intent = String(obj.intent ?? obj.summary ?? toolName).trim();
          if (!toolName && !intent) return null;
          const stRaw = String(obj.status ?? "").toLowerCase();
          const st: "running" | "completed" | "error" =
            stRaw === "running" || stRaw === "in_progress"
              ? "running"
              : stRaw === "error" || stRaw === "failed"
                ? "error"
                : stRaw === "completed" || stRaw === "done"
                  ? "completed"
                  : typeof obj.done === "boolean"
                    ? obj.done
                      ? "completed"
                      : "running"
                    : "completed";
          const progObj =
            obj.progress && typeof obj.progress === "object"
              ? asRecord(obj.progress)
              : null;
          const progress =
            progObj &&
            typeof progObj.current === "number" &&
            typeof progObj.total === "number" &&
            progObj.total > 0
              ? {
                  current: progObj.current,
                  total: progObj.total,
                  ...(typeof progObj.unit === "string" && progObj.unit.trim()
                    ? { unit: progObj.unit.trim() }
                    : {}),
                }
              : undefined;
          return {
            toolName: toolName || "tool",
            intent: intent || toolName || "tool",
            status: st,
            ...(progress ? { progress } : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return {
        content,
        status: typeof rec.status === "string" ? rec.status : "pending",
        ...(toolIntents.length > 0 ? { toolIntents } : {}),
      };
    })
    .filter((item): item is SwarmTodoItemView => item !== null);

  if (todoTotal === undefined && todoItems.length > 0) {
    todoTotal = todoItems.length;
    todoCompleted = todoItems.filter(
      (item) => item.status.toLowerCase() === "completed",
    ).length;
  }

  const rawFilesTouched = Array.isArray(a.files_touched)
    ? a.files_touched
    : Array.isArray(runtime.files_touched)
      ? runtime.files_touched
      : [];
  const filesTouched = rawFilesTouched
    .slice(-MAX_SWARM_FILES_TOUCHED)
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);

  const rawStatus = String(a.status ?? "").trim().toLowerCase();
  const status: SwarmAgentView["status"] = (
    [
      "spawned",
      "ready",
      "running",
      "blocked",
      "completed",
      "failed",
      "crashed",
      "stopped",
    ].includes(rawStatus)
      ? rawStatus
      : rawStatus === "working" ||
          rawStatus === "active" ||
          rawStatus === "running_stale" ||
          rawStatus === "streaming" ||
          rawStatus === "thinking" ||
          rawStatus === "reasoning" ||
          rawStatus === "sending" ||
          rawStatus === "connecting" ||
          rawStatus === "running_tool" ||
          rawStatus === "starting" ||
          rawStatus === "in_progress" ||
          rawStatus === "busy"
        ? "running"
        : rawStatus === "stalled" || rawStatus === "needs_attention"
          ? "blocked"
          : rawStatus === "waiting" || rawStatus === "idle" || rawStatus === "paused"
            ? "ready"
            : rawStatus === "done" || rawStatus === "finished" || rawStatus === "succeeded"
              ? "completed"
              : rawStatus === "closed" ||
                  rawStatus === "disconnected" ||
                  rawStatus === "killed" ||
                  rawStatus === "removed" ||
                  rawStatus === "left" ||
                  rawStatus === "terminated" ||
                  rawStatus === "exited" ||
                  rawStatus === "cancelled" ||
                  rawStatus === "canceled" ||
                  rawStatus === "aborted" ||
                  rawStatus === "dead"
                ? "stopped"
                : rawStatus === "error"
                  ? "failed"
                  : "ready"
  ) as SwarmAgentView["status"];
  const isActiveStatus =
    status === "running" || status === "spawned" || status === "blocked";
  const isTerminalStatus =
    status === "completed" ||
    status === "stopped" ||
    status === "failed" ||
    status === "crashed";

  const waitReason =
    typeof a.wait_reason === "string" && a.wait_reason.trim()
      ? a.wait_reason.trim()
      : typeof runtime.wait_reason === "string" && runtime.wait_reason.trim()
        ? runtime.wait_reason.trim()
        : typeof runtime.todo_blocked_reason === "string" &&
            runtime.todo_blocked_reason.trim()
          ? runtime.todo_blocked_reason.trim()
          : undefined;

  const taskLabel =
    typeof a.task_label === "string" && a.task_label.trim()
      ? a.task_label.trim()
      : undefined;

  const currentIntent =
    typeof a.detail === "string" && a.detail.trim()
      ? a.detail.trim()
      : taskLabel
        ? taskLabel
        : typeof a.current_intent === "string" && a.current_intent.trim()
          ? a.current_intent.trim()
          : typeof a.currentIntent === "string" && a.currentIntent.trim()
            ? a.currentIntent.trim()
            : waitReason;

  const model =
    typeof a.model === "string" && a.model.trim()
      ? a.model.trim()
      : typeof runtime.model === "string" && runtime.model.trim()
        ? runtime.model.trim()
        : undefined;
  const provider =
    typeof a.provider === "string" && a.provider.trim()
      ? a.provider.trim()
      : typeof runtime.provider === "string" && runtime.provider.trim()
        ? runtime.provider.trim()
        : undefined;
  const effort =
    typeof a.effort === "string" && a.effort.trim()
      ? a.effort.trim()
      : typeof runtime.effort === "string" && runtime.effort.trim()
        ? runtime.effort.trim()
        : undefined;
  const liveStatus = isActiveStatus
    ? formatSwarmLiveStatus(a.live_status ?? runtime.live_status)
    : undefined;
  const elapsedSecs =
    typeof a.elapsed_secs === "number" && Number.isFinite(a.elapsed_secs)
      ? Math.max(0, a.elapsed_secs)
      : typeof runtime.elapsed_secs === "number" &&
          Number.isFinite(runtime.elapsed_secs)
        ? Math.max(0, runtime.elapsed_secs)
        : undefined;
  const activityAgeSecs =
    typeof a.activity_age_secs === "number" &&
    Number.isFinite(a.activity_age_secs)
      ? Math.max(0, a.activity_age_secs)
      : typeof runtime.activity_age_secs === "number" &&
          Number.isFinite(runtime.activity_age_secs)
        ? Math.max(0, runtime.activity_age_secs)
        : undefined;
  const contextTokens =
    typeof a.context_tokens === "number" && Number.isFinite(a.context_tokens)
      ? Math.max(0, a.context_tokens)
      : typeof runtime.context_tokens === "number" &&
          Number.isFinite(runtime.context_tokens)
        ? Math.max(0, runtime.context_tokens)
        : undefined;
  const contextLimit =
    typeof a.context_limit === "number" && Number.isFinite(a.context_limit)
      ? Math.max(0, a.context_limit)
      : typeof runtime.context_limit === "number" &&
          Number.isFinite(runtime.context_limit)
        ? Math.max(0, runtime.context_limit)
        : undefined;
  const outputTokens =
    typeof a.output_tokens === "number" && Number.isFinite(a.output_tokens)
      ? Math.max(0, a.output_tokens)
      : typeof runtime.output_tokens === "number" &&
          Number.isFinite(runtime.output_tokens)
        ? Math.max(0, runtime.output_tokens)
        : undefined;

  const rawRole =
    typeof a.role === "string" && a.role.trim()
      ? a.role.trim()
      : "worker";
  const isCoordinatorRole = rawRole.toLowerCase() === "coordinator";
  const liveStatusObj =
    a.live_status && typeof a.live_status === "object"
      ? asRecord(a.live_status)
      : runtime.live_status && typeof runtime.live_status === "object"
        ? asRecord(runtime.live_status)
        : null;
  const outputTps = isActiveStatus
    ? typeof liveStatusObj?.output_tps === "number" &&
      Number.isFinite(liveStatusObj.output_tps)
      ? Math.max(0, liveStatusObj.output_tps)
      : typeof liveStatusObj?.output_tps_milli === "number" &&
          Number.isFinite(liveStatusObj.output_tps_milli)
        ? Math.max(0, liveStatusObj.output_tps_milli / 1000)
        : undefined
    : undefined;
  const stalledSecs = isTerminalStatus
    ? undefined
    : typeof a.stalled_secs === "number" && Number.isFinite(a.stalled_secs)
      ? Math.max(0, a.stalled_secs)
      : typeof runtime.stalled_secs === "number" &&
          Number.isFinite(runtime.stalled_secs)
        ? Math.max(0, runtime.stalled_secs)
        : status === "running" &&
            activityAgeSecs !== undefined &&
            activityAgeSecs >= 60
          ? activityAgeSecs
          : undefined;
  const extractAttention = (rawAttn: unknown): string | undefined => {
    if (typeof rawAttn === "string") {
      const trimmed = rawAttn.trim();
      return trimmed || undefined;
    }
    if (rawAttn && typeof rawAttn === "object" && !Array.isArray(rawAttn)) {
      const rec = rawAttn as Record<string, unknown>;
      for (const field of [rec.summary, rec.detail, rec.kind]) {
        if (typeof field === "string" && field.trim()) return field.trim();
      }
    }
    return undefined;
  };
  const pendingAttention = isTerminalStatus
    ? undefined
    : extractAttention(a.pending_attention) ??
      extractAttention(runtime.pending_attention);

  return {
    agentId: String(
      a.agent_id ??
        a.agentId ??
        a.friendly_name ??
        a.session_id ??
        a.id ??
        `worker-${idx + 1}`,
    ),
    sessionId: String(a.session_id ?? a.sessionId ?? ""),
    swarmId:
      typeof a.swarm_id === "string"
        ? a.swarm_id
        : typeof runtime.swarm_id === "string"
          ? runtime.swarm_id
          : undefined,
    label: String(
      a.friendly_name ??
        a.label ??
        taskLabel ??
        a.name ??
        a.session_id ??
        `worker-${idx + 1}`,
    ),
    taskLabel,
    role: rawRole,
    kind: isCoordinatorRole ? "coordinator" : "worker",
    depth:
      typeof a.depth === "number" ? a.depth : isCoordinatorRole ? 0 : 1,
    status,
    liveStatus,
    waitReason: isTerminalStatus ? undefined : waitReason,
    model,
    provider,
    effort,
    currentIntent,
    outputTail:
      typeof a.output_tail === "string" && a.output_tail.trim()
        ? truncateSwarmTail(a.output_tail, MAX_SWARM_OUTPUT_TAIL_CHARS)
        : undefined,
    latestCompletionReport:
      typeof a.latest_completion_report === "string" &&
      a.latest_completion_report.trim()
        ? truncateSwarmHead(a.latest_completion_report, MAX_SWARM_TEXT_CHARS)
        : undefined,
    ...(filesTouched.length > 0 ? { filesTouched } : {}),
    ...(todoItems.length > 0 ? { todoItems } : {}),
    worktreePath:
      typeof a.working_dir === "string"
        ? a.working_dir
        : typeof a.worktree_path === "string"
          ? a.worktree_path
          : typeof a.worktreePath === "string"
            ? a.worktreePath
            : undefined,
    branch: typeof a.branch === "string" ? a.branch : undefined,
    diffAdditions:
      typeof a.diff_additions === "number" ? a.diff_additions : undefined,
    diffDeletions:
      typeof a.diff_deletions === "number" ? a.diff_deletions : undefined,
    todoCompleted,
    todoTotal,
    elapsedSecs,
    activityAgeSecs,
    ...(stalledSecs !== undefined ? { stalledSecs } : {}),
    ...(pendingAttention ? { pendingAttention } : {}),
    contextTokens,
    contextLimit,
    outputTokens,
    ...(outputTps !== undefined ? { outputTps } : {}),
    isHeadless: typeof a.is_headless === "boolean" ? a.is_headless : undefined,
    reportBackToSessionId:
      typeof a.report_back_to_session_id === "string"
        ? a.report_back_to_session_id
        : undefined,
    updatedAtMs:
      typeof a.updated_at_ms === "number" ? a.updated_at_ms : undefined,
  };
}

export function mapRawSwarmBoardMessage(
  raw: unknown,
  idx: number,
  nameBySession?: ReadonlyMap<string, string>,
): SwarmBoardMessageView {
  const m = asRecord(raw);
  const eventObj = asRecord(m.event);
  const eventType =
    typeof eventObj.type === "string" ? eventObj.type.toLowerCase() : "";

  let kind: SwarmBoardMessageView["kind"] = "lifecycle";
  let text = "";
  let channel =
    typeof m.channel === "string"
      ? m.channel
      : typeof eventObj.channel === "string"
        ? eventObj.channel
        : undefined;

  if (typeof m.text === "string" && m.text.length > 0) {
    text = m.text;
    const rawKind = String(m.kind ?? eventObj.kind ?? "lifecycle").toLowerCase();
    kind = (
      ["dm", "broadcast", "channel", "lifecycle", "completion"].includes(rawKind)
        ? rawKind
        : "lifecycle"
    ) as SwarmBoardMessageView["kind"];
  } else if (eventType === "notification") {
    const notifType = String(eventObj.notification_type ?? "").toLowerCase();
    if (!channel && notifType.startsWith("#")) {
      channel = notifType.slice(1);
    }
    const hasToSession =
      typeof eventObj.to_session === "string" &&
      eventObj.to_session.trim().length > 0;
    kind =
      notifType === "completion" ||
      notifType.includes("complet") ||
      notifType.includes("report") ||
      notifType.includes("output")
        ? "completion"
        : notifType === "plan_rejected" ||
            notifType === "plan_approved" ||
            notifType === "plan_proposal" ||
            notifType === "role_assignment" ||
            notifType === "channel_subscribe" ||
            notifType === "channel_unsubscribe" ||
            notifType === "swarm_label"
          ? "lifecycle"
          : notifType === "channel" || notifType.startsWith("#") || Boolean(channel)
            ? "channel"
            : notifType === "dm" ||
                notifType === "direct" ||
                notifType === "cross_swarm_dm" ||
                hasToSession
              ? "dm"
              : "broadcast";
    text = String(eventObj.message ?? eventObj.text ?? "");
  } else if (eventType === "file_touch") {
    kind = "lifecycle";
    const filePath = String(eventObj.path ?? "");
    const op = String(eventObj.op ?? "touch");
    const extra =
      typeof eventObj.summary === "string" && eventObj.summary.trim()
        ? eventObj.summary.trim()
        : typeof eventObj.intent === "string" && eventObj.intent.trim()
          ? eventObj.intent.trim()
          : "";
    text = extra
      ? `${op} ${filePath} — ${extra}`
      : `${op} ${filePath}`.trim();
  } else if (eventType === "status_change") {
    const oldStatus = String(eventObj.old_status ?? "");
    const newStatus = String(eventObj.new_status ?? "");
    kind = newStatus.toLowerCase() === "completed" ? "completion" : "lifecycle";
    text = oldStatus
      ? `Status changed: ${oldStatus} -> ${newStatus}`
      : `Status: ${newStatus}`;
  } else if (eventType === "member_change") {
    kind = "lifecycle";
    text = `Member ${String(eventObj.action ?? "updated")}`;
  } else if (eventType === "plan_update") {
    kind = "lifecycle";
    const count =
      typeof eventObj.item_count === "number" ? eventObj.item_count : 0;
    text = `Shared plan updated (${count} item${count === 1 ? "" : "s"})`;
  } else if (eventType === "plan_proposal") {
    kind = "lifecycle";
    const count =
      typeof eventObj.item_count === "number" ? eventObj.item_count : 0;
    text = `Plan proposal submitted (${count} item${count === 1 ? "" : "s"})`;
  } else if (eventType === "context_update") {
    kind = "channel";
    channel = channel ?? "context";
    text = `Updated shared context key "${String(eventObj.key ?? "")}"`;
  } else {
    const rawKind = String(m.kind ?? eventObj.kind ?? "lifecycle").toLowerCase();
    kind = (
      ["dm", "broadcast", "channel", "lifecycle", "completion"].includes(rawKind)
        ? rawKind
        : "lifecycle"
    ) as SwarmBoardMessageView["kind"];
    text =
      typeof m.event === "string"
        ? m.event
        : typeof eventObj.message === "string"
          ? eventObj.message
          : typeof eventObj.text === "string"
            ? eventObj.text
            : Object.keys(eventObj).length > 0
              ? JSON.stringify(eventObj)
              : "";
  }

  const rawTo =
    typeof m.to === "string" && m.to.trim()
      ? m.to.trim()
      : typeof eventObj.to_name === "string" && eventObj.to_name.trim()
        ? eventObj.to_name.trim()
        : typeof eventObj.to_session === "string" && eventObj.to_session.trim()
          ? eventObj.to_session.trim()
          : undefined;
  const resolvedTo = rawTo ? (nameBySession?.get(rawTo) ?? rawTo) : undefined;
  const rawFrom = String(
    m.from ?? m.session_name ?? m.agent ?? m.session_id ?? "coordinator",
  );
  const resolvedFrom = nameBySession?.get(rawFrom) ?? rawFrom;

  const unwrappedText = unwrapSwarmTldrText(text);
  return {
    seq: typeof m.seq === "number" ? m.seq : typeof m.id === "number" ? m.id : idx + 1,
    kind,
    from: resolvedFrom,
    to: resolvedTo,
    channel,
    text: truncateSwarmHead(unwrappedText, MAX_SWARM_TEXT_CHARS),
    timestampMs: parseTimestampMs(m.timestamp_ms ?? m.timestampMs),
  };
}

export function mapRawSwarmStatus(
  data: Record<string, unknown>,
  requestedSwarmId?: string,
): SwarmStatusView | null {
  const rawSwarms = asArray(data.swarms).map(asRecord);
  const selectedSwarm = requestedSwarmId
    ? rawSwarms.find(
        (s) => String(s.swarm_id ?? s.swarmId ?? "") === requestedSwarmId,
      )
    : rawSwarms.find((s) => Boolean(s.live)) ?? rawSwarms[0];
  const rootSwarmId =
    typeof data.swarm_id === "string" && data.swarm_id.trim()
      ? data.swarm_id.trim()
      : typeof asRecord(data.swarm).swarm_id === "string"
        ? String(asRecord(data.swarm).swarm_id).trim()
        : undefined;
  if (
    requestedSwarmId &&
    !selectedSwarm &&
    rawSwarms.length > 0 &&
    rootSwarmId !== requestedSwarmId
  ) {
    return null;
  }
  const rawSwarm = asRecord(selectedSwarm ?? data.swarm ?? data);

  const rawMembers = asArray(
    selectedSwarm?.members ?? data.members ?? rawSwarm.members ?? rawSwarm.agents,
  );
  const rawSubagents = asArray(data.subagents ?? rawSwarm.subagents);
  const resolvedSwarmId =
    typeof rawSwarm.swarm_id === "string"
      ? rawSwarm.swarm_id
      : typeof rawSwarm.swarmId === "string"
        ? rawSwarm.swarmId
        : typeof data.swarm_id === "string"
          ? data.swarm_id
          : undefined;

  if (
    !resolvedSwarmId &&
    rawMembers.length === 0 &&
    rawSubagents.length === 0 &&
    rawSwarms.length === 0
  ) {
    return null;
  }

  const agents: SwarmAgentView[] = rawMembers.map((raw, idx) =>
    mapRawSwarmAgent(raw, idx),
  );

  // Include active and 60s-retained in-process subagents (`subagent`, `task`, `/review`, `/judge`)
  const nowMs = Date.now();
  for (let i = 0; i < rawSubagents.length; i += 1) {
    const sub = asRecord(rawSubagents[i]);
    const subId = String(sub.subagent_id ?? sub.id ?? `sub_${i}`).trim();
    if (!subId || agents.some((a) => a.agentId === subId || a.sessionId === subId)) {
      continue;
    }
    const rawKind = String(sub.kind ?? "subagent").trim().toLowerCase();
    const kind: NonNullable<SwarmAgentView["kind"]> =
      rawKind === "review"
        ? "review"
        : rawKind === "judge"
          ? "judge"
          : "subagent";
    const parentSessionId =
      typeof sub.parent_session_id === "string"
        ? sub.parent_session_id
        : undefined;
    const rawSubStatus = String(sub.status ?? "").trim().toLowerCase();
    const status: SwarmAgentView["status"] = (
      ["running", "completed", "failed", "crashed", "stopped", "blocked", "ready"].includes(
        rawSubStatus,
      )
        ? rawSubStatus
        : rawSubStatus === "done" || rawSubStatus === "finished" || rawSubStatus === "succeeded"
          ? "completed"
          : rawSubStatus === "working" ||
              rawSubStatus === "active" ||
              rawSubStatus === "running_stale" ||
              rawSubStatus === "streaming" ||
              rawSubStatus === "thinking" ||
              rawSubStatus === "reasoning" ||
              rawSubStatus === "sending" ||
              rawSubStatus === "connecting" ||
              rawSubStatus === "running_tool" ||
              rawSubStatus === "spawned" ||
              rawSubStatus === "starting" ||
              rawSubStatus === "in_progress"
            ? "running"
            : rawSubStatus === "stalled" || rawSubStatus === "needs_attention"
              ? "blocked"
              : rawSubStatus === "closed" ||
                  rawSubStatus === "disconnected" ||
                  rawSubStatus === "killed" ||
                  rawSubStatus === "terminated" ||
                  rawSubStatus === "exited" ||
                  rawSubStatus === "cancelled" ||
                  rawSubStatus === "canceled" ||
                  rawSubStatus === "aborted" ||
                  rawSubStatus === "dead"
                ? "stopped"
                : rawSubStatus === "paused" || rawSubStatus === "idle" || rawSubStatus === "waiting"
                  ? "ready"
                  : rawSubStatus === "error"
                    ? "failed"
                    : "ready"
    ) as SwarmAgentView["status"];
    const isActiveSub =
      status === "running" || status === "spawned" || status === "blocked";
    const liveObj =
      sub.live_status && typeof sub.live_status === "object"
        ? asRecord(sub.live_status)
        : null;
    const startedAtMs =
      typeof sub.started_at_ms === "number" ? sub.started_at_ms : undefined;
    const elapsedSecs =
      typeof liveObj?.elapsed_ms === "number"
        ? Math.max(0, Math.round(liveObj.elapsed_ms / 1000))
        : startedAtMs
          ? Math.max(0, Math.round((nowMs - startedAtMs) / 1000))
          : undefined;

    agents.push({
      agentId: subId,
      sessionId: subId,
      swarmId: resolvedSwarmId,
      label: String(sub.label ?? `${kind}-${i + 1}`),
      role:
        typeof sub.role === "string" && sub.role.trim()
          ? sub.role.trim()
          : kind,
      kind,
      parentId: parentSessionId,
      reportBackToSessionId: parentSessionId,
      depth: 2,
      status,
      liveStatus: isActiveSub ? formatSwarmLiveStatus(sub.live_status) : undefined,
      currentIntent:
        (typeof liveObj?.tool_intent === "string" && liveObj.tool_intent.trim()) ||
        (typeof liveObj?.status_detail === "string" &&
          liveObj.status_detail.trim()) ||
        undefined,
      outputTokens:
        typeof liveObj?.output_tokens === "number"
          ? liveObj.output_tokens
          : undefined,
      outputTps: isActiveSub
        ? typeof liveObj?.output_tps === "number" &&
          Number.isFinite(liveObj.output_tps)
          ? Math.max(0, liveObj.output_tps)
          : typeof liveObj?.output_tps_milli === "number" &&
              Number.isFinite(liveObj.output_tps_milli)
            ? Math.max(0, liveObj.output_tps_milli / 1000)
            : undefined
        : undefined,
      elapsedSecs,
      updatedAtMs: startedAtMs,
    });
  }

  const nameBySession = new Map<string, string>();
  for (const agent of agents) {
    if (agent.sessionId) nameBySession.set(agent.sessionId, agent.label);
    if (agent.agentId) nameBySession.set(agent.agentId, agent.label);
  }

  const rawBoard = asArray(data.board ?? rawSwarm.board ?? data.messages);
  const filteredBoard = rawBoard
    .map(asRecord)
    .filter((m) => {
      if (!resolvedSwarmId || !m.swarm_id) return true;
      return String(m.swarm_id) === resolvedSwarmId;
    });
  const boundedBoard =
    filteredBoard.length > MAX_SWARM_BOARD_MESSAGES
      ? filteredBoard.slice(filteredBoard.length - MAX_SWARM_BOARD_MESSAGES)
      : filteredBoard;
  const board: SwarmBoardMessageView[] = boundedBoard.map((m, idx) =>
    mapRawSwarmBoardMessage(m, idx, nameBySession),
  );

  const rawPlans = asArray(data.plans).map(asRecord);
  const rootPlanMatches =
    !resolvedSwarmId ||
    !data.swarm_id ||
    String(data.swarm_id) === resolvedSwarmId;
  const fallbackRootPlan =
    rootPlanMatches && data.plan && typeof data.plan === "object"
      ? asRecord(data.plan)
      : undefined;
  const matchedPlan = resolvedSwarmId
    ? rawPlans.find((p) => String(p.swarm_id ?? "") === resolvedSwarmId) ??
      (selectedSwarm?.plan ? asRecord(selectedSwarm.plan) : undefined) ??
      fallbackRootPlan
    : (selectedSwarm?.plan ? asRecord(selectedSwarm.plan) : undefined) ??
      rawPlans[0] ??
      fallbackRootPlan;
  const rawPlanItems = asArray(
    matchedPlan?.items ?? rawSwarm.plan_items ?? rawSwarm.planItems,
  );
  const mapPlanStatus = (
    raw: unknown,
  ): SwarmStatusView["planItems"][number]["status"] => {
    const s = String(raw ?? "pending").trim().toLowerCase();
    if (s === "completed" || s === "done" || s === "finished") return "completed";
    if (s === "queued") return "queued";
    if (
      s === "in_progress" ||
      s === "running" ||
      s === "running_stale" ||
      s === "active"
    ) {
      return "in_progress";
    }
    if (s === "failed" || s === "crashed" || s === "error") {
      return "failed";
    }
    if (s === "blocked" || s === "stopped") {
      return "blocked";
    }
    return "pending";
  };

  const explicitWorktrees = asArray(rawSwarm.worktrees).map((w, idx) => {
    const wt = asRecord(w);
    return {
      id: String(wt.id ?? `wt_${idx}`),
      branch: String(wt.branch ?? "HEAD"),
      path: String(wt.path ?? ""),
      manager: typeof wt.manager === "string" ? wt.manager : undefined,
      agents: asArray(wt.agents).map(String),
      dirtyFiles: typeof wt.dirty_files === "number" ? wt.dirty_files : 0,
    };
  });
  const synthesizedWorktrees = (() => {
    if (explicitWorktrees.length > 0) return explicitWorktrees;
    const coordDir = agents
      .find((a) => a.role === "coordinator")
      ?.worktreePath?.trim()
      .replace(/[\\/]+$/, "");
    const byPath = new Map<
      string,
      { branch: string; agents: string[]; manager?: string }
    >();
    for (const agent of agents) {
      const dir = agent.worktreePath?.trim().replace(/[\\/]+$/, "");
      if (!dir || dir === coordDir) continue;
      const existing = byPath.get(dir);
      if (existing) {
        if (!existing.agents.includes(agent.label)) {
          existing.agents.push(agent.label);
        }
      } else {
        byPath.set(dir, {
          branch: agent.branch || path.basename(dir),
          agents: [agent.label],
          manager: agent.label,
        });
      }
    }
    return Array.from(byPath.entries()).map(([wtPath, info], idx) => ({
      id: `wt_synth_${idx}`,
      branch: info.branch,
      path: wtPath,
      manager: info.manager,
      agents: info.agents,
      dirtyFiles: 0,
    }));
  })();

  const isLive =
    selectedSwarm?.live !== false &&
    selectedSwarm?.is_live !== false &&
    rawSwarm.live !== false &&
    rawSwarm.is_live !== false &&
    data.live !== false &&
    data.is_live !== false;

  return {
    swarmId: resolvedSwarmId ?? "default",
    label:
      (typeof rawSwarm.label === "string" && rawSwarm.label.trim()) ||
      resolvedSwarmId ||
      "Active Swarm",
    isLive,
    planVersion:
      typeof matchedPlan?.version === "number"
        ? matchedPlan.version
        : typeof rawSwarm.plan_version === "number"
          ? rawSwarm.plan_version
          : 1,
    planLabel:
      typeof rawSwarm.plan_label === "string" ? rawSwarm.plan_label : undefined,
    creditsUsed:
      typeof rawSwarm.credits_used === "number"
        ? rawSwarm.credits_used
        : undefined,
    kvWarmPercent:
      typeof rawSwarm.kv_warm_percent === "number"
        ? rawSwarm.kv_warm_percent
        : undefined,
    agents,
    board,
    planItems: rawPlanItems.map((p, idx) => {
      const item = asRecord(p);
      const rawAssignee =
        typeof item.assigned_to === "string" && item.assigned_to.trim()
          ? item.assigned_to.trim()
          : typeof item.assignee === "string" && item.assignee.trim()
            ? item.assignee.trim()
            : typeof item.owner === "string" && item.owner.trim()
              ? item.owner.trim()
              : undefined;
      const fileScopeLabel = (() => {
        if (typeof item.file_scope === "string" && item.file_scope.trim()) {
          return item.file_scope.trim();
        }
        if (Array.isArray(item.file_scope)) {
          const files = item.file_scope
            .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
            .map((entry) => path.basename(entry.trim()) || entry.trim());
          if (files.length === 1) return files[0];
          if (files.length > 1) {
            const head = files.slice(0, 2).join(", ");
            return files.length > 2 ? `${head} +${files.length - 2}` : head;
          }
        }
        return undefined;
      })();
      return {
        id: String(item.id ?? `plan_${idx}`),
        phase:
          typeof item.subsystem === "string" && item.subsystem.trim()
            ? item.subsystem.trim()
            : fileScopeLabel ??
              (typeof item.phase === "string" && item.phase.trim()
                ? item.phase.trim()
                : undefined),
        title: String(item.content ?? item.title ?? item.description ?? ""),
        assignee: rawAssignee
          ? nameBySession.get(rawAssignee) ?? rawAssignee
          : undefined,
        status: mapPlanStatus(item.status),
      };
    }),
    pendingProposals: asArray(
      rawSwarm.pending_proposals ??
        rawSwarm.pendingProposals ??
        (!resolvedSwarmId || String(data.swarm_id ?? "") === resolvedSwarmId
          ? data.pending_proposals ?? data.pendingProposals
          : undefined),
    ).map((p, idx) => {
      const prop = asRecord(p);
      return {
        proposalId: String(prop.proposal_id ?? prop.proposalId ?? `prop_${idx}`),
        version: typeof prop.version === "number" ? prop.version : 1,
        author: String(prop.author ?? "worker"),
        summary: String(prop.summary ?? ""),
        diffSummary:
          typeof prop.diff_summary === "string" ? prop.diff_summary : undefined,
        status: (
          ["pending", "approved", "rejected"].includes(String(prop.status))
            ? String(prop.status)
            : "pending"
        ) as SwarmStatusView["pendingProposals"][number]["status"],
        createdAtMs: parseTimestampMs(prop.created_at_ms ?? prop.created_at),
      };
    }),
    worktrees: synthesizedWorktrees,
    conflicts: (() => {
      const explicitConflicts = asArray(rawSwarm.conflicts).map((c) => {
        const cf = asRecord(c);
        return {
          path: String(cf.path ?? ""),
          agents: asArray(cf.agents).map(String),
          detail: typeof cf.detail === "string" ? cf.detail : undefined,
        };
      });
      if (explicitConflicts.length > 0) return explicitConflicts;
      // Rust `build_live_swarm_snapshot` omits `conflicts[]`; derive file overlaps across non-coordinator agents.
      const ownersByFile = new Map<string, string[]>();
      for (const agent of agents) {
        if (agent.role.toLowerCase() === "coordinator" || agent.kind === "coordinator") {
          continue;
        }
        const seen = new Set<string>();
        const ownerKey = agent.sessionId || agent.agentId;
        for (const rawFile of agent.filesTouched ?? []) {
          const clean = rawFile.split(":")[0]?.trim();
          if (!clean || seen.has(clean)) continue;
          seen.add(clean);
          const list = ownersByFile.get(clean) ?? [];
          if (!list.includes(ownerKey)) {
            list.push(ownerKey);
          }
          ownersByFile.set(clean, list);
        }
      }
      const computed: SwarmStatusView["conflicts"] = [];
      for (const [filePath, owners] of ownersByFile.entries()) {
        if (owners.length >= 2) {
          computed.push({ path: filePath, agents: owners });
        }
      }
      return computed;
    })(),
    modelAllowlist: Array.isArray(rawSwarm.model_allowlist)
      ? rawSwarm.model_allowlist.map(String)
      : undefined,
  };
}

export function parseScheduleExpression(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const unitToMinutes = (num: number, unit: string): number => {
    const u = unit.toLowerCase();
    if (u.startsWith("d")) return num * 24 * 60;
    if (u.startsWith("h")) return num * 60;
    return num;
  };
  const everyMatch = /^every\s+(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i.exec(
    trimmed,
  );
  if (everyMatch) {
    const mins = unitToMinutes(Number.parseInt(everyMatch[1]!, 10), everyMatch[2]!);
    if (mins >= 1) return { every_minutes: mins };
  }
  const relMatch = /^(?:in\s+)?(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)?$/i.exec(
    trimmed,
  );
  if (relMatch) {
    const mins = unitToMinutes(
      Number.parseInt(relMatch[1]!, 10),
      relMatch[2] ?? "m",
    );
    return { wake_in_minutes: mins };
  }
  if (/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(trimmed)) {
    return { cron: trimmed };
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed) && Number.isFinite(Date.parse(trimmed))) {
    return { wake_at: trimmed };
  }
  return { schedule: trimmed };
}

function inferFileLanguageId(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".ts": "typescript",
    ".tsx": "typescriptreact",
    ".js": "javascript",
    ".jsx": "javascriptreact",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".rs": "rust",
    ".py": "python",
    ".go": "go",
    ".json": "json",
    ".md": "markdown",
    ".css": "css",
    ".html": "html",
    ".toml": "toml",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".sh": "shellscript",
    ".sql": "sql",
  };
  return map[ext] ?? "plaintext";
}

function normalizeFileChangeKind(raw: unknown): FileChangeKind {
  switch (raw) {
    case "created":
    case "modified":
    case "deleted":
    case "renamed":
      return raw;
    default:
      return "modified";
  }
}

function normalizeFileChangeStatus(raw: unknown): FileChangeStatus {
  switch (raw) {
    case "pending":
    case "kept":
    case "undone":
      return raw;
    default:
      return "pending";
  }
}

function toNonNegInt(val: unknown, fallback = 0): number {
  return typeof val === "number" && Number.isFinite(val)
    ? Math.max(0, Math.round(val))
    : fallback;
}

export function emptyFileChangesSnapshot(
  sessionId: string,
): FileChangesSnapshotView {
  return {
    sessionId,
    latestTurnId: 0,
    totalPendingFiles: 0,
    totalAdditions: 0,
    totalDeletions: 0,
    files: [],
  };
}

export function mapRawFileChangeHunk(raw: unknown): FileChangeHunkView | null {
  const r = asRecord(raw);
  const header = typeof r.header === "string" ? r.header : "";
  const lines = asArray(r.lines).filter((l): l is string => typeof l === "string");
  if (!header && lines.length === 0) return null;
  return {
    oldStart: toNonNegInt(r.old_start ?? r.oldStart, 0),
    oldLines: toNonNegInt(r.old_lines ?? r.oldLines, 0),
    newStart: toNonNegInt(r.new_start ?? r.newStart, 0),
    newLines: toNonNegInt(r.new_lines ?? r.newLines, 0),
    header,
    lines,
  };
}

export function mapRawFileChangeEntry(raw: unknown): FileChangeEntryView | null {
  const r = asRecord(raw);
  const filePath = typeof r.path === "string" ? r.path : "";
  if (!filePath) return null;
  const displayPath =
    typeof r.display_path === "string" && r.display_path
      ? r.display_path
      : typeof r.displayPath === "string" && r.displayPath
        ? r.displayPath
        : filePath;
  const oldPath =
    typeof r.old_path === "string"
      ? r.old_path
      : typeof r.oldPath === "string"
        ? r.oldPath
        : undefined;
  const previewHunks = asArray(r.preview_hunks ?? r.previewHunks)
    .map(mapRawFileChangeHunk)
    .filter((h): h is FileChangeHunkView => h !== null);

  return {
    path: filePath,
    displayPath,
    ...(oldPath ? { oldPath } : {}),
    kind: normalizeFileChangeKind(r.kind),
    status: normalizeFileChangeStatus(r.status),
    additions: toNonNegInt(r.additions, 0),
    deletions: toNonNegInt(r.deletions, 0),
    changedInLatestTurn: Boolean(
      r.changed_in_latest_turn ?? r.changedInLatestTurn ?? false,
    ),
    turnId: toNonNegInt(r.turn_id ?? r.turnId, 0),
    editCount: toNonNegInt(r.edit_count ?? r.editCount, 1),
    isBinary: Boolean(r.is_binary ?? r.isBinary ?? false),
    undoable:
      typeof r.undoable === "boolean" ? r.undoable : true,
    canRedo: Boolean(r.can_redo ?? r.canRedo ?? false),
    previewHunks,
    previewTruncated: Boolean(
      r.preview_truncated ?? r.previewTruncated ?? false,
    ),
    updatedAtMs: parseTimestampMs(r.updated_at_ms ?? r.updatedAtMs),
  };
}

export function mapRawFileChangesSnapshot(
  raw: unknown,
  fallbackSessionId = "",
): FileChangesSnapshotView {
  const r = asRecord(raw);
  const files = asArray(r.files)
    .map(mapRawFileChangeEntry)
    .filter((f): f is FileChangeEntryView => f !== null);
  const computedPending = files.filter((f) => f.status === "pending").length;
  const computedAdditions = files.reduce((acc, f) => acc + f.additions, 0);
  const computedDeletions = files.reduce((acc, f) => acc + f.deletions, 0);

  return {
    sessionId: String(r.session_id ?? r.sessionId ?? fallbackSessionId),
    latestTurnId: toNonNegInt(r.latest_turn_id ?? r.latestTurnId, 0),
    totalPendingFiles: toNonNegInt(
      r.total_pending_files ?? r.totalPendingFiles,
      computedPending,
    ),
    totalAdditions: toNonNegInt(
      r.total_additions ?? r.totalAdditions,
      computedAdditions,
    ),
    totalDeletions: toNonNegInt(
      r.total_deletions ?? r.totalDeletions,
      computedDeletions,
    ),
    files,
  };
}

export function mapRawFileChangeDiff(
  raw: unknown,
  fallbackPath = "",
): FileDiffView {
  const r = asRecord(raw);
  const filePath = String(r.path ?? fallbackPath);
  const displayPath = String(r.display_path ?? r.displayPath ?? filePath);
  const oldPath =
    typeof r.old_path === "string"
      ? r.old_path
      : typeof r.oldPath === "string"
        ? r.oldPath
        : undefined;
  const hunks = asArray(r.hunks)
    .map(mapRawFileChangeHunk)
    .filter((h): h is FileChangeHunkView => h !== null);

  return {
    path: filePath,
    originalContent: String(r.original_content ?? r.originalContent ?? ""),
    modifiedContent: String(r.modified_content ?? r.modifiedContent ?? ""),
    unifiedDiff: String(r.unified_diff ?? r.unifiedDiff ?? ""),
    additions: toNonNegInt(r.additions, 0),
    deletions: toNonNegInt(r.deletions, 0),
    languageId: inferFileLanguageId(displayPath || filePath),
    isBinary: Boolean(r.is_binary ?? r.isBinary ?? false),
    kind: normalizeFileChangeKind(r.kind),
    status: normalizeFileChangeStatus(r.status),
    ...(oldPath ? { oldPath } : {}),
    ...(hunks.length > 0 ? { hunks } : {}),
  };
}

export function mapRawFileChangeActionResponse(
  raw: unknown,
  fallbackSessionId = "",
): FileChangeActionResultView {
  const r = asRecord(raw);
  const conflicts: FileChangeConflictView[] = asArray(r.conflicts)
    .map((item) => {
      const c = asRecord(item);
      const p = typeof c.path === "string" ? c.path : "";
      if (!p) return null;
      return {
        path: p,
        displayPath: String(c.display_path ?? c.displayPath ?? p),
        reason: String(c.reason ?? "Conflict detected"),
      };
    })
    .filter((c): c is FileChangeConflictView => c !== null);

  const snapshot =
    r.snapshot && typeof r.snapshot === "object"
      ? mapRawFileChangesSnapshot(r.snapshot, fallbackSessionId)
      : undefined;

  return {
    ok: Boolean(r.ok),
    message: typeof r.message === "string" ? r.message : undefined,
    conflict: conflicts.length > 0,
    conflicts,
    ...(snapshot ? { snapshot } : {}),
  };
}

export interface FeatureRouterBridge {
  getStatus(): DaemonStatusView;
  ping(): Promise<{ ok: boolean; latencyMs: number; version?: string }>;
  reconnect(): Promise<DaemonStatusView>;
  restart(): Promise<DaemonStatusView>;
  updateEngine?(): Promise<DaemonStatusView>;
  reloadDaemon(activeSessionId?: string): Promise<{ ok: boolean; message?: string }>;
  openOutputLog(): void;
}

export interface FeatureRouterHub {
  getSessionWorkingDir?(sessionId?: string): string | undefined;
  getSessionWorkingDirForSession?(sessionId: string): string | undefined;
  getActiveSessionId(): string | undefined;
  /** The chat that was used last, also while a new chat is open. */
  getLastChatId?(): string | undefined;
  getActiveModel(): string | undefined;
  getActiveProvider(): string | undefined;
  getActivePermissionMode(): PermissionModeId;
  getDefaultPermissionMode?(): PermissionModeId;
  setDefaultPermissionMode?(
    mode: PermissionModeId,
  ): Promise<{ ok: boolean; mode: PermissionModeId; deferred?: boolean }>;
  getClient(sessionId?: string): Promise<RayucodeClient>;
  ensureAttachedClient?(sessionId?: string): Promise<RayucodeClient>;
  steer?(sessionId: string, steer: Steer, send: () => Promise<void>): Promise<void>;
  unsteer?(sessionId: string, clientId?: string): void;
  setSessionModel?(
    sessionId: string,
    model: string,
    options?: {
      provider?: string;
      apiMethod?: string;
      applyNextTurn?: boolean;
    },
  ): Promise<{ ok: boolean; deferred?: boolean; code?: string; message?: string }>;
  setSessionEffort?(
    sessionId: string,
    effort: string,
    options?: { applyNextTurn?: boolean },
  ): Promise<{ ok: boolean; deferred?: boolean; code?: string; message?: string }>;
  listSessions(
    includeArchived?: boolean,
    options?: { includeExternal?: boolean; sources?: string[] },
  ): Promise<{
    sessions: SessionSummaryView[];
    activeSessionId?: string;
  }>;
  listExternalProjects?(
    source?: string,
  ): Promise<{ projects: import("../../shared/vscodeProtocol.js").ExternalProjectView[] }>;
  importExternalSessions?(
    items: import("../../shared/vscodeProtocol.js").ImportExternalSessionItemView[],
    options?: { forceResync?: boolean; forkOnConflict?: boolean },
  ): Promise<{
    sessions: SessionSummaryView[];
    skipped: import("../../shared/vscodeProtocol.js").ImportSkipView[];
  }>;
  createSession(options?: {
    workingDir?: string;
    permissionMode?: PermissionModeId;
    model?: string;
    provider?: string;
    apiMethod?: string;
    effort?: EffortLevel;
    serviceTier?: ServiceTier;
    cacheTtl?: CacheTtl;
    keepActive?: boolean;
  }): Promise<SessionSummaryView>;
  getSessionPrefs?(sessionId: string): {
    model?: string;
    provider?: string;
    effort?: EffortLevel;
    permissionMode?: PermissionModeId;
    serviceTier?: ServiceTier;
  } | undefined;
  saveSessionPrefs?(
    sessionId: string,
    patch: {
      model?: string;
      provider?: string;
      effort?: EffortLevel;
      permissionMode?: PermissionModeId;
      serviceTier?: ServiceTier;
    },
  ): Promise<void>;
  attachSession(
    sessionId: string,
    options?: { keepActive?: boolean },
  ): Promise<SessionSummaryView>;
  clearSession?(
    sessionId: string,
    options?: { keepActive?: boolean },
  ): Promise<SessionSummaryView>;
  getHistory(sessionId: string): Promise<SessionHistoryView>;
  setSessionPinned(sessionId: string, pinned: boolean): Promise<void>;
  setSessionArchived(sessionId: string, archived: boolean): Promise<void>;
  setPermissionMode(
    sessionId: string,
    mode: PermissionModeId,
  ): Promise<{ ok: boolean; mode: PermissionModeId; deferred?: boolean }>;
  respondPermission(options: {
    sessionId: string;
    requestId: string;
    decision: "allow_once" | "allow_always" | "deny";
  }): Promise<void>;
  questionAnswered?(sessionId: string, requestId: string): void;
  runtimeCommand(
    command: RuntimeCommand,
    args?: string[],
    sessionId?: string,
  ): Promise<{
    session_id: string;
    command: RuntimeCommand;
    data: unknown;
    message: string;
  }>;
  getBackgroundTasks(sessionId?: string): BackgroundProcessView[];
  refreshBackgroundProcesses(sessionId?: string): Promise<BackgroundProcessView[]>;
  removeCompletedBackgroundTasks(sessionId?: string): number;
  getActiveSwarm?(): SwarmStatusView | null;
  setActiveSwarm?(
    swarm: SwarmStatusView | null,
    rawSnapshot?: Record<string, unknown> | null,
  ): void;
  getSidePanelState(sessionId: string): {
    pages: SidePanelPageView[];
    activePageId?: string;
  };
  closeSidePanelPage(sessionId: string, pageId?: string): void;
  getApplets(sessionId: string): AppletStateView[];
  getCachedTodos(sessionId: string): TodoItemView[];
  setCachedTodos?(sessionId: string, todos: TodoItemView[]): void;
  mapSessionInfoToSummary(info: {
    session_id: string;
    title?: string;
    working_dir?: string;
    status: string;
    saved?: boolean;
    save_label?: string | null;
    updated_at_ms?: number;
    archived?: boolean;
  }): SessionSummaryView;
  notifyDaemonAuthChanged?(provider?: string): Promise<void>;
  notifyCatalogChanged?(sessionId?: string, credentialsChanged?: boolean): void;
  broadcastAccountChanged?(account: AccountStatusView): void;
  getFileChangesSnapshot?(sessionId: string): FileChangesSnapshotView | undefined;
  fetchFileChanges?(sessionId?: string): Promise<FileChangesSnapshotView | null>;
  getFileChangeDiff?(
    sessionId: string,
    filePath: string,
  ): Promise<FileDiffView | null>;
  runFileChangeAction?(
    sessionId: string,
    action: FileChangeActionKind,
    opts?: { path?: string; force?: boolean },
  ): Promise<FileChangeActionResultView | null>;
  broadcastFileChanges?(
    sessionId: string,
    snapshot: FileChangesSnapshotView,
  ): void;
  getWorkspaceLedger?(): WorkspaceLedgerView;
  loadWorkspaceLedger?(): Promise<WorkspaceLedgerView>;
  ensureWorkspace?(
    rawPath: string,
    options?: { name?: string; unhide?: boolean },
  ): Promise<WorkspaceLedgerView>;
  removeWorkspace?(idOrPath: string): Promise<WorkspaceLedgerView>;
  setWorkspaceCollapsed?(
    workspaceId: string,
    collapsed: boolean,
  ): Promise<WorkspaceLedgerView>;
  attachSessionToWorkspace?(
    workspaceIdOrPath: string,
    sessionId: string,
  ): Promise<WorkspaceLedgerView>;
  importProjectGroup?(
    rawPath: string,
    options: { name?: string; sessionIds: readonly string[] },
  ): Promise<WorkspaceLedgerView>;
  setSessionPinnedLedger?(
    sessionId: string,
    pinned: boolean,
  ): Promise<WorkspaceLedgerView>;
  setSessionArchivedLedger?(
    sessionId: string,
    archived: boolean,
  ): Promise<WorkspaceLedgerView>;
}

export interface FeatureRouterAuthManager {
  getAccountStatusSnapshot(): AccountStatusView;
  getAccountStatus(forceRefresh?: boolean): Promise<AccountStatusView>;
  startBrowserSignIn(mode?: RayuSignInMode): Promise<{
    ok: boolean;
    authUrl: string;
    state: AccountStatusView;
  }>;
  cancelSignIn(): AccountStatusView;
  signInWithApiKey(apiKey: string): Promise<AccountStatusView>;
  completeManualCallback(rawUrl: string): Promise<AccountStatusView>;
  signOut(): Promise<AccountStatusView>;
  clearSavedApiKeyOnly(): Promise<AccountStatusView>;
  setBypassPacing(enabled: boolean): Promise<{ ok: boolean; enabled: boolean }>;
  getCachedHostedModels?(): RayuCloudModelEntry[];
  fetchHostedModels?(forceRefresh?: boolean): Promise<RayuCloudModelEntry[]>;
  getHostedModelCatalog?(forceRefresh?: boolean): Promise<{
    models: RayuCloudModelEntry[];
    status: "fresh" | "cached" | "stale" | "failed" | "unavailable";
    source?: "entitlements" | "gateway";
  }>;
  getModelAccessDetail?(
    modelCode: string,
  ): Promise<import("../../shared/vscodeProtocol.js").ModelAccessDetailView>;
  acceptModelPolicy?(input: {
    modelCode: string;
    acceptedPolicyVersion: number;
    agreeToPolicy: boolean;
  }): Promise<import("../../shared/vscodeProtocol.js").ModelAccessDetailView>;
  cancelModelAccessRequest?(
    modelCode: string,
  ): Promise<import("../../shared/vscodeProtocol.js").ModelAccessDetailView>;
}

export interface FeatureRouterGit {
  getStatus(options?: {
    sessionId?: string;
    scope?: "session" | "git";
  }): Promise<ChangesStatusView>;
  getDiff(options: {
    path: string;
    workingDir?: string;
    sessionId?: string;
    scope?: "session" | "git";
  }): Promise<FileDiffView>;
  stage(paths: string[]): Promise<{ ok: boolean; message?: string }>;
  unstage(paths: string[]): Promise<{ ok: boolean; message?: string }>;
  keep(options: { path: string; sessionId?: string }): {
    ok: boolean;
    message?: string;
  };
  undo(options: {
    path: string;
    sessionId?: string;
  }): Promise<{ ok: boolean; conflict?: boolean; message?: string }>;
  commit(message: string): Promise<{
    ok: boolean;
    commitHash?: string;
    summary?: string;
  }>;
  createPr(options: {
    baseBranch: string;
    headBranch: string;
    title: string;
    body: string;
    draft?: boolean;
  }): Promise<{ ok: boolean; url?: string; number?: number }>;
  listBranches(cwd?: string): Promise<{ current: string; branches: string[] }>;
  checkoutBranch(
    workspacePath: string,
    branch: string,
  ): Promise<{ ok: boolean; branch: string }>;
}

export interface FeatureRouterEditor {
  openFile(options: {
    path: string;
    line?: number;
    column?: number;
    preview?: boolean;
  }): Promise<void>;
  openWorktreeWindow(
    folderPath: string,
  ): Promise<{ ok: boolean; error?: string } | void>;
  openExternal(url: string): Promise<void>;
  pickFiles(options?: {
    canSelectMany?: boolean;
    filters?: Record<string, string[]>;
  }): Promise<string[]>;
  findWorkspaceFiles(query: string, limit?: number, root?: string): Promise<string[]>;
}

export interface FeatureRouterNotifications {
  getState(): PopMessagesSnapshotView;
  refresh(): Promise<PopMessagesSnapshotView>;
  markSeen(ids: readonly number[]): PopMessagesSnapshotView;
}

export interface FeatureRouterDeps {
  bridgeManager: FeatureRouterBridge;
  sessionHub: FeatureRouterHub;
  gitBridge: FeatureRouterGit;
  editorBridge: FeatureRouterEditor;
  authManager?: FeatureRouterAuthManager;
  notificationsManager?: FeatureRouterNotifications;
  getPreferredNotificationSurface?: () => SurfaceKind | undefined;
  composerDropDir?: string;
  skillFetchImpl?: typeof fetch;
  getWorkspaceFolders: () => Promise<WorkspaceFolderView[]>;
  setProjectIcon: (
    workspacePath: string,
    icon: ProjectIconView | null,
  ) => Promise<void>;
  getGlobalState: <T>(key: string, defaultValue: T) => T;
  updateGlobalState: (key: string, value: unknown) => Promise<void>;
  getRuntimeSettings: () => {
    socketPath: string;
    binaryPath: string;
    autoStart: boolean;
  };
  updateRuntimeSettings: (patch: {
    socketPath?: string;
    binaryPath?: string;
    autoStart?: boolean;
  }) => Promise<void>;
  openKeybindings: () => Promise<void>;
  /** Starts the extensions of this window again. The engine and its chats go on. */
  restartExtensions: () => Promise<void>;
}

/** The page that calls. The extension itself calls without one. */
export interface RpcCaller {
  /** The chat that the page shows. Missing on a new chat. */
  chatId?: string;
  /** Kept as long as the page shows this new chat. */
  newChat?: { model?: string };
}

export interface FeatureRouter {
  dispatch(
    id: number,
    method: string,
    rawParams: unknown,
    caller?: RpcCaller,
  ): Promise<Extract<HostToWebviewMessage, { type: "rayucode.rpc.result" }>>;
  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>;
}

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

const DEFAULT_FEATURE_FLAGS: FeatureFlagsView = {
  memory: true,
  swarm: true,
  mermaid: true,
  auto_poke: true,
  todo_gate_digest: true,
  todo_gate_diagnostics: true,
  message_timestamps: true,
  persist_memory_injections: true,
  kv_cache_miss_notices: false,
  check_updates: true,
  update_channel: "stable",
  codemode: false,
  integration_tools: false,
};

const DEFAULT_VOICE_STATUS: VoiceStatusView = {
  supported: false,
  enabled: false,
  devices: [{ id: "default", label: "System Default Microphone" }],
  noiseSuppression: true,
  autoSendOnSilence: false,
  hotkeyHint: "Alt+V",
};

const DEFAULT_TELEMETRY_CONFIG: TelemetryConfigView = {
  lockedByEnv: Boolean(process.env.RAYU_NO_TELEMETRY),
  envVarName: process.env.RAYU_NO_TELEMETRY ? "RAYU_NO_TELEMETRY" : undefined,
  content: false,
  usage: true,
  crashes: true,
  features: true,
  cost: true,
  accounts: false,
};

const DEFAULT_SHORTCUTS: ShortcutEntryView[] = [
  {
    id: "open-from-editor-title",
    label: "Open RayuCode (Preferred Location)",
    keybinding: "Cmd/Ctrl+Alt+R",
    commandId: "rayucode.openFromEditorTitle",
  },
  {
    id: "open-beside",
    label: "Open RayuCode Beside Editor",
    keybinding: "Cmd/Ctrl+Alt+Shift+R",
    commandId: "rayucode.openBeside",
  },
  {
    id: "open-workspace-panel",
    label: "Open Mission Control Editor Panel",
    keybinding: "Cmd/Ctrl+Shift+R",
    commandId: "rayucode.openWorkspacePanel",
  },
  {
    id: "send-selection",
    label: "Add Active Selection to RayuCode Context",
    keybinding: "Cmd/Ctrl+Shift+L",
    when: "Editor Focus",
    commandId: "rayucode.sendSelection",
  },
  {
    id: "open-background-drawer",
    label: "Open Background Processes Drawer",
    keybinding: "Alt+Shift+B",
    commandId: "rayucode.openBackgroundProcesses",
  },
  {
    id: "add-to-context",
    label: "Add File(s) to RayuCode Context",
    keybinding: "Explorer / Tab Context",
    commandId: "rayucode.addToContext",
  },
  {
    id: "explain-selection",
    label: "Explain Selection with RayuCode",
    keybinding: "Editor Context Menu",
    when: "Editor Selection",
    commandId: "rayucode.explainSelection",
  },
  {
    id: "refactor-selection",
    label: "Refactor / Fix Selection with RayuCode",
    keybinding: "Editor Context Menu",
    when: "Editor Selection",
    commandId: "rayucode.refactorSelection",
  },
  {
    id: "fix-diagnostic",
    label: "Fix Diagnostic with RayuCode",
    keybinding: "Cmd/Ctrl+. (Quick Fix)",
    when: "Diagnostic on Line",
    commandId: "rayucode.fixDiagnostic",
  },
  {
    id: "ask-terminal",
    label: "Ask RayuCode about Terminal Output",
    keybinding: "Terminal Context Menu",
    commandId: "rayucode.askTerminal",
  },
  {
    id: "scm-open-changes",
    label: "Review Changes in RayuCode",
    keybinding: "Source Control Header",
    when: "Git Repository",
    commandId: "rayucode.scmOpenChanges",
  },
  {
    id: "cycle-permissions",
    label: "Cycle Local Permission Mode",
    keybinding: "Shift+Tab",
    when: "Composer Focus",
  },
  {
    id: "background-tool",
    label: "Move Running Tool to Background",
    keybinding: "Alt+B",
    when: "Active Turn",
  },
  {
    id: "toggle-session-pane",
    label: "Toggle Session & Projects Pane",
    keybinding: "Cmd/Ctrl+Shift+S",
  },
  {
    id: "search-sessions",
    label: "Search Sessions Across Tools",
    keybinding: "Cmd/Ctrl+K",
  },
  {
    id: "open-terminal",
    label: "Focus Integrated Terminal",
    keybinding: "Cmd/Ctrl+J",
  },
];

export function normalizeCredentialProviderId(providerId: string): string {
  const key = providerId.trim().toLowerCase();
  return isRayuProviderId(key) ? "rayu" : key;
}

export function normalizeLogoutProviderId(providerId: string): string {
  const key = providerId.trim().toLowerCase();
  return isRayuProviderId(key) ? "rayu" : key;
}

function normalizeUiProviderId(providerId: string): string {
  const key = providerId.trim().toLowerCase();
  return isRayuProviderId(key) ? "rayu" : key;
}

export function providerSupportsLogout(providerId: string): boolean {
  return normalizeLogoutProviderId(providerId) === "rayu";
}

function formatDurationRange(startedAtRaw: unknown, targetWakeAtRaw: unknown): string | undefined {
  const startMs = parseTimestampMs(startedAtRaw, Number.NaN);
  const endMs = parseTimestampMs(targetWakeAtRaw, Number.NaN);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return undefined;
  }
  const totalMinutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
}

function parseTelemetryFromRust(
  data: Record<string, unknown>,
  fallback: TelemetryConfigView,
): TelemetryConfigView {
  const cats = asRecord(data.categories);
  const optOutSource =
    typeof data.opt_out_source === "string" && data.opt_out_source.trim()
      ? data.opt_out_source.trim()
      : undefined;
  const pick = (key: keyof Pick<TelemetryConfigView, "content" | "usage" | "crashes" | "features" | "cost" | "accounts">): boolean => {
    if (typeof cats[key] === "boolean") return cats[key] as boolean;
    if (typeof data[key] === "boolean") return data[key] as boolean;
    return fallback[key];
  };
  return {
    lockedByEnv: Boolean(optOutSource),
    ...(optOutSource ? { envVarName: optOutSource } : {}),
    content: pick("content"),
    usage: pick("usage"),
    crashes: pick("crashes"),
    features: pick("features"),
    cost: pick("cost"),
    accounts: pick("accounts"),
  };
}

const RAYU_ONLY_PROVIDERS: ProviderEntryView[] = [
  {
    id: "rayu",
    name: "Rayu Cloud Gateway",
    category: "native",
    status: "needs_key",
    authMethod: "oauth",
    supportsOAuth: true,
    supportsLogout: true,
  },
];

const HIDDEN_THIRD_PARTY_CONFIG_KEYS = new Set([
  "provider.default_provider",
  "provider.openai_service_tier",
  "provider.openai_transport",
]);

const HOOK_EVENTS: Array<{ event: HookEventId; label: string; mode: "sync" | "async" }> = [
  { event: "pre_tool", label: "Pre-Tool Execution Gate", mode: "sync" },
  { event: "post_tool", label: "Post-Tool Notification", mode: "async" },
  { event: "post_tool_feedback", label: "Post-Tool Agent Feedback", mode: "sync" },
  { event: "turn_start", label: "Turn Start Hook", mode: "async" },
  { event: "turn_start_context", label: "Turn Start Context Injection", mode: "sync" },
  { event: "turn_end", label: "Turn End Hook", mode: "async" },
  { event: "session_start", label: "Session Start Hook", mode: "async" },
  { event: "session_start_context", label: "Session Start Context Injection", mode: "sync" },
  { event: "session_end", label: "Session End Hook", mode: "async" },
];

function readMcpConfig(target: string): Record<string, unknown> {
  try {
    if (!fs.lstatSync(target).isFile()) {
      throw new HarnessError("invalid_request", "MCP config must be a regular file.");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch {
    throw new HarnessError(
      "invalid_request",
      "Existing MCP config contains malformed JSON. Repair it before editing.",
    );
  }
  if (
    !parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
    ("mcpServers" in parsed &&
      (!parsed.mcpServers || typeof parsed.mcpServers !== "object" || Array.isArray(parsed.mcpServers)))
  ) {
    throw new HarnessError("invalid_request", "Repair the existing MCP config before editing it.");
  }
  return asRecord(parsed);
}

function writeMcpConfig(target: string, config: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** Reading, and changes that are the same when they are made twice. */
const REPEATABLE_METHODS =
  /\.(archive|attach|board|diff|get|history|list|listExternalProjects|output|patch|peekSession|pin|rename|search|set|set[A-Z]\w*|status)$/;

export function createFeatureRouter(deps: FeatureRouterDeps): FeatureRouter {
  let pendingTelegramPairing: {
    generation: string | null;
    mode: "hosted" | "botfather";
    username?: string;
    pairingUrl: string;
    pairingCode?: string;
    qrSize?: number | null;
    qrPath?: string | null;
    pairingExpiresAtMs?: number;
  } | null = null;

  const execRuntimeCmd = async (
    command: RuntimeCommand,
    args: string[] = [],
    sessionId?: string,
  ): Promise<{
    ok: boolean;
    data: Record<string, unknown>;
    rawData: unknown;
    message: string;
  }> => {
    try {
      const out = await deps.sessionHub.runtimeCommand(command, args, sessionId);
      return {
        ok: true,
        data: asRecord(out.data),
        rawData: out.data,
        message: out.message ?? "",
      };
    } catch (error) {
      return {
        ok: false,
        data: {},
        rawData: undefined,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const clientSupportsFileChanges = (client: RayucodeClient): boolean => {
    if (typeof client.supports === "function") {
      return client.supports("file_changes");
    }
    return deps.bridgeManager.getStatus().capabilities.includes("file_changes");
  };

  const resolveTrackedSessionPath = (
    sessionId: string,
    rawPath: string,
  ): string => {
    const cached = deps.sessionHub.getFileChangesSnapshot?.(sessionId);
    const matched = cached?.files.find(
      (f) => f.path === rawPath || f.displayPath === rawPath,
    );
    return matched?.path ?? rawPath;
  };

  const getSessionClient = (sessionId?: string): Promise<RayucodeClient> =>
    deps.sessionHub.ensureAttachedClient
      ? deps.sessionHub.ensureAttachedClient(sessionId)
      : deps.sessionHub.getClient(sessionId);

  const resolveEngineSnapshot = async (
    sessionId: string,
  ): Promise<FileChangesSnapshotView | null> => {
    if (typeof deps.sessionHub.fetchFileChanges === "function") {
      return deps.sessionHub.fetchFileChanges(sessionId);
    }
    try {
      const client = await getSessionClient(sessionId);
      if (
        clientSupportsFileChanges(client) &&
        typeof client.getFileChanges === "function"
      ) {
        const raw = await client.getFileChanges(sessionId);
        return mapRawFileChangesSnapshot(raw, sessionId);
      }
    } catch {
      // Fall back to cached snapshot or GitChangesBridge
    }
    return deps.sessionHub.getFileChangesSnapshot?.(sessionId) ?? null;
  };

  const tryEngineFileChangeDiff = async (
    sessionId: string,
    rawPath: string,
  ): Promise<FileDiffView | null> => {
    const targetPath = resolveTrackedSessionPath(sessionId, rawPath);
    if (typeof deps.sessionHub.getFileChangeDiff === "function") {
      try {
        return await deps.sessionHub.getFileChangeDiff(sessionId, targetPath);
      } catch {
        return null;
      }
    }
    try {
      const client = await getSessionClient(sessionId);
      if (
        clientSupportsFileChanges(client) &&
        typeof client.getFileChangeDiff === "function"
      ) {
        const raw = await client.getFileChangeDiff(sessionId, targetPath);
        return mapRawFileChangeDiff(raw, rawPath);
      }
    } catch {
      return null;
    }
    return null;
  };

  const runReviewAction = async (
    sessionId: string | undefined,
    action: FileChangeActionKind,
    opts?: { path?: string; force?: boolean },
  ): Promise<FileChangeActionResultView> => {
    if (!sessionId) {
      return { ok: false, message: "Select the session that made these edits." };
    }
    if (opts?.force && (action === "undo_all" || action === "redo_all")) {
      return { ok: false, message: "Force Restore requires an explicitly confirmed file." };
    }
    const unavailable = {
      ok: false,
      message: "Agent file actions require an engine with session file tracking.",
    };
    if (deps.sessionHub.runFileChangeAction) {
      return (await deps.sessionHub.runFileChangeAction(sessionId, action, opts)) ?? unavailable;
    }
    const client = await getSessionClient(sessionId);
    if (!clientSupportsFileChanges(client) || !client.fileChangeAction || !client.getFileChanges) {
      return unavailable;
    }
    const snapshot = mapRawFileChangesSnapshot(await client.getFileChanges(sessionId), sessionId);
    const target = opts?.path === undefined
      ? undefined
      : snapshot.files.find((file) => file.path === opts.path || file.displayPath === opts.path);
    if (snapshot.sessionId !== sessionId || (opts?.path !== undefined && !target)) {
      return { ok: false, message: "This file has no review snapshot in the selected session." };
    }
    const raw = await (async () => {
      try {
        return await client.fileChangeAction(sessionId, action, {
          ...(target ? { path: target.path } : {}),
          ...(opts?.force ? { force: true } : {}),
        });
      } catch (error) {
        try {
          const fresh = mapRawFileChangesSnapshot(await client.getFileChanges(sessionId), sessionId);
          if (fresh.sessionId === sessionId) {
            deps.sessionHub.broadcastFileChanges?.(sessionId, fresh);
          }
        } catch {
          // Best-effort snapshot recovery after uncertain error.
        }
        throw error;
      }
    })();
    const mapped = mapRawFileChangeActionResponse(raw, sessionId);
    if (mapped.snapshot?.sessionId === sessionId) {
      deps.sessionHub.broadcastFileChanges?.(sessionId, mapped.snapshot);
    } else if (!mapped.ok || !mapped.snapshot) {
      try {
        const fresh = mapRawFileChangesSnapshot(await client.getFileChanges(sessionId), sessionId);
        if (fresh.sessionId === sessionId) {
          deps.sessionHub.broadcastFileChanges?.(sessionId, fresh);
          mapped.snapshot = fresh;
        }
      } catch {
        // Leave original response intact when snapshot readback fails.
      }
    }
    return mapped;
  };

  const hasCapability = (cap: string): boolean =>
    deps.bridgeManager.getStatus().capabilities.includes(cap);

  /** The chat of the page that calls, never the chat of another page. */
  const chatOf = (caller?: RpcCaller): string | undefined =>
    caller ? caller.chatId : deps.sessionHub.getActiveSessionId();

  /** The chat that a setting "for this chat" is for. */
  const scopedChat = (
    params: { scope: "session" | "global"; sessionId?: string },
    caller?: RpcCaller,
  ): string | undefined =>
    params.sessionId ??
    (caller && params.scope === "session" ? caller.chatId : undefined);

  const getPrimaryWorkspaceDir = async (): Promise<string | undefined> => {
    try {
      const folders = await deps.getWorkspaceFolders();
      const primary = folders.find((f) => f.isPrimary) ?? folders[0];
      return primary?.path;
    } catch {
      return undefined;
    }
  };

  /**
   * Mutation runtime command helper that propagates daemon errors cleanly instead of faking `{ ok: true }`.
   */
  const requireRuntimeCmd = async (
    command: RuntimeCommand,
    args: string[] = [],
    sessionId?: string,
  ): Promise<{
    data: Record<string, unknown>;
    rawData: unknown;
    message: string;
  }> => {
    const out = await deps.sessionHub.runtimeCommand(command, args, sessionId);
    return {
      data: asRecord(out.data),
      rawData: out.data,
      message: out.message ?? "",
    };
  };

  const extractFeatureFlags = (data: Record<string, unknown>): FeatureFlagsView => {
    const remoteFeatures = asRecord(data.features);
    const remoteTools = asRecord(data.tools);
    const savedFeatures = deps.getGlobalState<Partial<FeatureFlagsView>>(
      "rayucode.settings.features",
      {},
    );
    const channelRaw =
      typeof remoteFeatures.update_channel === "string"
        ? remoteFeatures.update_channel
        : savedFeatures.update_channel;
    const update_channel: UpdateChannel =
      channelRaw === "preview" || channelRaw === "main" || channelRaw === "stable"
        ? channelRaw
        : DEFAULT_FEATURE_FLAGS.update_channel;

    return {
      ...DEFAULT_FEATURE_FLAGS,
      ...savedFeatures,
      ...(typeof remoteFeatures.check_updates === "boolean"
        ? { check_updates: remoteFeatures.check_updates }
        : {}),
      ...(typeof remoteFeatures.memory === "boolean"
        ? { memory: remoteFeatures.memory }
        : {}),
      ...(typeof remoteFeatures.swarm === "boolean"
        ? { swarm: remoteFeatures.swarm }
        : {}),
      ...(typeof remoteFeatures.mermaid === "boolean"
        ? { mermaid: remoteFeatures.mermaid }
        : {}),
      ...(typeof remoteFeatures.auto_poke === "boolean"
        ? { auto_poke: remoteFeatures.auto_poke }
        : {}),
      ...(typeof remoteFeatures.todo_gate_digest === "boolean"
        ? { todo_gate_digest: remoteFeatures.todo_gate_digest }
        : {}),
      ...(typeof remoteFeatures.todo_gate_diagnostics === "boolean"
        ? { todo_gate_diagnostics: remoteFeatures.todo_gate_diagnostics }
        : {}),
      ...(typeof remoteFeatures.message_timestamps === "boolean"
        ? { message_timestamps: remoteFeatures.message_timestamps }
        : {}),
      ...(typeof remoteFeatures.persist_memory_injections === "boolean"
        ? { persist_memory_injections: remoteFeatures.persist_memory_injections }
        : {}),
      ...(typeof remoteFeatures.kv_cache_miss_notices === "boolean"
        ? { kv_cache_miss_notices: remoteFeatures.kv_cache_miss_notices }
        : {}),
      update_channel,
      ...(typeof remoteTools.codemode === "boolean"
        ? { codemode: remoteTools.codemode }
        : {}),
      ...(typeof remoteTools.integration_tools === "boolean"
        ? { integration_tools: remoteTools.integration_tools }
        : {}),
    };
  };

  const mapTelegramApprovals = (rawList: unknown): TelegramApprovalView[] =>
    asArray(rawList).map((raw, idx) => {
      const a = asRecord(raw);
      return {
        id: String(a.id ?? `tg_app_${idx}`),
        toolName: String(a.tool_name ?? a.toolName ?? a.action ?? "action"),
        commandOrSummary: String(
          a.description ??
            a.command_or_summary ??
            a.commandOrSummary ??
            a.rationale ??
            a.action ??
            "",
        ),
        requestedBy:
          typeof a.requested_by === "string"
            ? a.requested_by
            : typeof a.urgency === "string"
              ? a.urgency
              : undefined,
        createdAtMs: parseTimestampMs(a.created_at_ms ?? a.created_at),
        status: (
          ["pending", "approved", "denied"].includes(String(a.status))
            ? String(a.status)
            : "pending"
        ) as TelegramApprovalView["status"],
      };
    });

  const mapAmbientApprovals = (rawList: unknown): AmbientApprovalView[] =>
    asArray(rawList).map((raw, idx) => {
      const a = asRecord(raw);
      return {
        id: String(a.id ?? `amb_${idx}`),
        action: String(a.action ?? a.description ?? ""),
        urgency: (
          ["low", "normal", "high"].includes(String(a.urgency).toLowerCase())
            ? String(a.urgency).toLowerCase()
            : "normal"
        ) as AmbientApprovalView["urgency"],
        reason: String(
          a.rationale ?? a.why_permission_needed ?? a.reason ?? a.description ?? "",
        ),
        createdAtMs: parseTimestampMs(a.created_at_ms ?? a.created_at),
        status: (
          ["pending", "approved", "denied"].includes(String(a.status))
            ? String(a.status)
            : "pending"
        ) as AmbientApprovalView["status"],
      };
    });

  type HandlerMap = {
    [M in RpcMethod]: (
      params: RpcParams<M>,
      caller?: RpcCaller,
    ) => Promise<RpcResult<M>>;
  };

  const workspaceRootFor = async (requestedPath?: string): Promise<string> => {
    const [folders, ledger] = await Promise.all([
      deps.getWorkspaceFolders(),
      deps.sessionHub.loadWorkspaceLedger?.() ?? deps.sessionHub.getWorkspaceLedger?.(),
    ]);
    const roots = new Set<string>();
    for (const folder of [...folders, ...(ledger?.workspaces ?? [])]) {
      try {
        roots.add(fs.realpathSync(folder.path));
      } catch {
        // An unavailable workspace cannot be a configuration target.
      }
    }
    if (requestedPath && path.isAbsolute(requestedPath)) {
      try {
        const resolved = fs.realpathSync(requestedPath);
        if (roots.has(resolved)) return resolved;
      } catch {
        throw new HarnessError("invalid_request", "Selected workspace directory does not exist on disk.");
      }
    } else if (!requestedPath && roots.size === 1) {
      return [...roots][0]!;
    }
    throw new HarnessError("invalid_request", "Select an available workspace for this change.");
  };

  const canonicalizeWorkspacePath = (rawPath: string): string => {
    const trimmed = rawPath.trim();
    try {
      return fs.realpathSync(trimmed);
    } catch {
      return path.resolve(trimmed);
    }
  };

  const resolveSessionCreateRoot = async (
    requestedPath?: string,
  ): Promise<string | undefined> => {
    const [folders, ledger] = await Promise.all([
      deps.getWorkspaceFolders(),
      deps.sessionHub.loadWorkspaceLedger?.() ??
        deps.sessionHub.getWorkspaceLedger?.(),
    ]);
    const roots = new Set<string>();
    const addRoot = (rawPath?: string) => {
      const trimmed = rawPath?.trim();
      if (!trimmed) return;
      roots.add(canonicalizeWorkspacePath(trimmed));
    };
    for (const folder of folders) {
      addRoot(folder.canonicalPath || folder.path);
    }
    for (const ws of ledger?.workspaces ?? []) {
      if (!ws.hidden && !ws.missingOnDisk) {
        addRoot(ws.canonicalPath || ws.path);
      }
    }

    const trimmedReq = requestedPath?.trim();
    if (trimmedReq) {
      if (!path.isAbsolute(trimmedReq)) {
        throw new HarnessError(
          "invalid_request",
          "Select a project workspace before starting a session.",
        );
      }
      let existsOnDisk = false;
      let canonicalReq = path.resolve(trimmedReq);
      try {
        canonicalReq = fs.realpathSync(trimmedReq);
        existsOnDisk = true;
      } catch {
        existsOnDisk = false;
      }
      if (roots.size > 0) {
        if (roots.has(canonicalReq)) {
          return canonicalReq;
        }
        if (existsOnDisk) {
          try {
            if (fs.statSync(canonicalReq).isDirectory()) {
              return canonicalReq;
            }
          } catch {
            // fall through
          }
        }
        throw new HarnessError(
          "invalid_request",
          "Selected workspace directory is not an available project workspace.",
        );
      }
      return existsOnDisk ? canonicalReq : trimmedReq;
    }

    if (roots.size > 1) {
      throw new HarnessError(
        "invalid_request",
        "Select a project workspace before starting a session.",
      );
    }
    if (roots.size === 1) {
      return [...roots][0];
    }
    return undefined;
  };

  const mcpConfigPath = async (
    scope: "global" | "workspace" | undefined,
    workspacePath?: string,
    explicitConfigPath?: string,
  ): Promise<string> => {
    const rayuHome = process.env.RAYU_HOME?.trim() || path.join(os.homedir(), ".rayu");
    if (explicitConfigPath?.trim()) {
      const candidate = path.resolve(explicitConfigPath.trim());
      const baseName = path.basename(candidate).toLowerCase();
      if (baseName === "mcp.json" || baseName === ".mcp.json") {
        const folders = await deps.getWorkspaceFolders();
        const allowedRoots = [
          path.resolve(rayuHome),
          path.resolve(path.join(os.homedir(), ".claude")),
          ...folders.map((f) => path.resolve(f.path)),
          ...(workspacePath?.trim() ? [path.resolve(workspacePath.trim())] : []),
        ];
        if (
          allowedRoots.some(
            (root) =>
              candidate === root ||
              candidate.startsWith(`${root}${path.sep}`),
          )
        ) {
          return candidate;
        }
      }
    }
    if (scope === "workspace") return path.join(await workspaceRootFor(workspacePath), ".mcp.json");
    if (scope === "global") {
      return path.join(rayuHome, "mcp.json");
    }
    throw new HarnessError("invalid_request", "Select the scope of the existing MCP connector.");
  };

  const inferLegacyMcpSources = async (
    workingDir?: string,
  ): Promise<Map<string, { layer: string; configPath: string }>> => {
    const found = new Map<string, { layer: string; configPath: string }>();
    const rayuHome = process.env.RAYU_HOME?.trim() || path.join(os.homedir(), ".rayu");
    const candidates: Array<{ layer: string; file: string }> = [
      { layer: "user", file: path.join(rayuHome, "mcp.json") },
      { layer: "claude", file: path.join(os.homedir(), ".claude", "mcp.json") },
    ];
    if (workingDir) {
      candidates.push(
        { layer: "workspace", file: path.join(workingDir, ".mcp.json") },
        { layer: "workspace", file: path.join(workingDir, ".rayu", "mcp.json") },
      );
    }
    for (const c of candidates) {
      try {
        if (!fs.existsSync(c.file) || !fs.lstatSync(c.file).isFile()) continue;
        const parsed = asRecord(JSON.parse(fs.readFileSync(c.file, "utf8")));
        const map = asRecord(parsed.mcpServers);
        for (const id of Object.keys(map)) {
          found.set(id, { layer: c.layer, configPath: c.file });
        }
      } catch {
        // Best-effort source inference for older daemons
      }
    }
    return found;
  };

  const saveMcpServer = async (
    params: RpcParams<"plugins.mcp.edit">,
    editing: boolean,
  ): Promise<RpcResult<"plugins.mcp.edit">> => {
    const id = params.id.trim();
    if (!/^[a-zA-Z0-9._-]+$/.test(id) || Object.hasOwn(Object.prototype, id)) {
      return { ok: false, saved: false, message: "Enter a valid MCP server ID." };
    }
    const configPath = await mcpConfigPath(
      params.scope,
      params.workspacePath,
      params.configPath,
    );
    const config = readMcpConfig(configPath);
    const servers = asRecord(config.mcpServers);
    const exists = Object.hasOwn(servers, id);
    if (editing !== exists) {
      return { ok: false, saved: false, message: editing ? "Connector does not exist in this config." : "This connector ID already exists in this scope." };
    }

    const existingEntry = asRecord(servers[id]);
    const entry = { ...existingEntry };
    const existingTransport: McpTransport = existingEntry.command
      ? "stdio"
      : existingEntry.type === "sse"
        ? "sse"
        : "streamable-http";
    const transport = params.transport ?? existingTransport;
    const transportChanged = !editing || (params.transport !== undefined && params.transport !== existingTransport);

    if (transport === "stdio") {
      const command = params.command ?? entry.command;
      if (typeof command !== "string" || !command.trim()) {
        return { ok: false, saved: false, message: "Provide an executable command for stdio MCP servers." };
      }
      entry.command = command.trim();
      if (params.args !== undefined) entry.args = params.args;
      if (transportChanged) {
        delete entry.type;
        delete entry.url;
      }
    } else {
      const url = params.url ?? entry.url;
      if (typeof url !== "string" || !url.trim()) {
        return { ok: false, saved: false, message: "Provide a remote URL for HTTP/SSE MCP servers." };
      }
      entry.url = url.trim();
      if (transportChanged) {
        entry.type = transport === "sse" ? "sse" : "http";
        delete entry.command;
        delete entry.args;
      } else if (params.transport && entry.type === undefined) {
        entry.type = transport === "sse" ? "sse" : "http";
      }
    }
    if (params.env) {
      const mergedEnv = { ...asRecord(entry.env) };
      for (const [k, v] of Object.entries(params.env)) {
        if (v !== "" || !(k in mergedEnv)) {
          mergedEnv[k] = v;
        }
      }
      entry.env = mergedEnv;
    }
    if (params.shared !== undefined) entry.shared = params.shared;
    if (params.timeoutSecs !== undefined) entry.timeout_secs = params.timeoutSecs;
    writeMcpConfig(configPath, { ...config, mcpServers: { ...servers, [id]: entry } });

    const reload = await execRuntimeCmd("mcp", ["reload"]);
    const liveReloaded = reload.ok && reload.data.reloaded !== false;
    const reloadError = reload.ok ? undefined : (reload.message || "Engine MCP reload failed.");
    return {
      ok: true,
      saved: true,
      reloaded: liveReloaded,
      ...(reloadError ? { reloadError } : {}),
      message: liveReloaded
        ? "Connector saved and engine reloaded."
        : reload.ok
          ? "Connector saved to disk. Changes take effect on the next session."
          : `Connector saved to disk. Engine reload failed: ${reloadError}`,
      server: {
        id,
        name: id,
        status: "cached",
        enabled: entry.enabled !== false,
        transport,
        configLayer: params.scope ?? "global",
        configPath,
        shared: entry.shared !== false,
        command: typeof entry.command === "string" ? entry.command : undefined,
        args: Array.isArray(entry.args) ? entry.args.map(String) : undefined,
        url: typeof entry.url === "string" ? entry.url : undefined,
        envKeys: entry.env ? Object.keys(asRecord(entry.env)) : undefined,
        timeoutSecs: typeof entry.timeout_secs === "number" ? entry.timeout_secs : undefined,
      },
    };
  };

  const handlers: HandlerMap = {
    // -------------------------------------------------------------------------
    // 1. Daemon / Bridge
    // -------------------------------------------------------------------------
    "daemon.status": async () => deps.bridgeManager.getStatus(),
    "daemon.ping": async () => deps.bridgeManager.ping(),
    "daemon.reconnect": async () => deps.bridgeManager.reconnect(),
    "daemon.restart": async () => deps.bridgeManager.restart(),
    "extension.restart": async () => {
      await deps.restartExtensions();
      return { ok: true };
    },
    "daemon.updateEngine": async () =>
      deps.bridgeManager.updateEngine
        ? deps.bridgeManager.updateEngine()
        : deps.bridgeManager.restart(),
    "daemon.reload": async () => {
      const sid = deps.sessionHub.getActiveSessionId();
      if (sid && deps.sessionHub.ensureAttachedClient) {
        try {
          const out = await deps.sessionHub.runtimeCommand("server_reload", [], sid);
          return { ok: true, message: out.message || "Daemon reloaded." };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }
      return deps.bridgeManager.reloadDaemon(sid);
    },
    "daemon.selfdev": async (params) => {
      const action = params?.action ?? "status";
      if (action === "status") {
        const status = deps.bridgeManager.getStatus();
        const connected = status.state === "connected";
        const parts: string[] = [];
        if (status.version) parts.push(`version=${status.version}`);
        if (status.binarySource) parts.push(`source=${status.binarySource}`);
        if (status.managedVersion) parts.push(`managed=${status.managedVersion}`);
        if (status.socketPath) parts.push(`socket=${status.socketPath}`);
        return {
          ok: connected,
          status: connected ? "ready" : status.state,
          output: parts.length > 0 ? parts.join(" · ") : status.statusMessage,
        };
      }
      return {
        ok: false,
        status: "unsupported",
        output: `Self-dev '${action}' runs via the CLI; run \`rayu self-dev --${action}\` in the integrated terminal.`,
      };
    },
    "daemon.openOutputLog": async () => {
      deps.bridgeManager.openOutputLog();
      return { ok: true, message: "Opened RayuCode Runtime output log." };
    },

    // -------------------------------------------------------------------------
    // 2. Workspace
    // -------------------------------------------------------------------------
    "workspace.listFolders": async () => ({
      folders: await deps.getWorkspaceFolders(),
    }),
    "workspace.ledger.get": async () => {
      if (typeof deps.sessionHub.loadWorkspaceLedger === "function") {
        return deps.sessionHub.loadWorkspaceLedger();
      }
      if (typeof deps.sessionHub.getWorkspaceLedger === "function") {
        return deps.sessionHub.getWorkspaceLedger();
      }
      const folders = await deps.getWorkspaceFolders();
      const now = Date.now();
      return {
        version: 1 as const,
        updatedAt: now,
        workspaces: folders.map((f, idx) => ({
          id: f.id ?? `ws_${idx}_${f.name}`,
          name: f.name,
          path: f.path,
          canonicalPath: f.canonicalPath ?? f.path,
          sessionIds: [],
          createdAt: now,
          updatedAt: now,
          lastOpenedAt: now,
          branch: f.branch,
          icon: f.icon,
          isPrimary: f.isPrimary,
        })),
        pinnedSessionIds: [],
        archivedSessionIds: [],
        collapsedWorkspaceIds: [],
        manualWorkspaceOrder: [],
        openFolderPaths: folders.map((f) => f.path),
      };
    },
    "workspace.ledger.ensure": async (params) => {
      if (typeof deps.sessionHub.ensureWorkspace === "function") {
        return deps.sessionHub.ensureWorkspace(params.path, {
          name: params.name,
          unhide: params.unhide,
        });
      }
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.ledger.remove": async (params) => {
      if (typeof deps.sessionHub.removeWorkspace === "function") {
        return deps.sessionHub.removeWorkspace(params.idOrPath);
      }
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.ledger.setPinned": async (params) => {
      if (typeof deps.sessionHub.setSessionPinnedLedger === "function") {
        return deps.sessionHub.setSessionPinnedLedger(
          params.sessionId,
          params.pinned,
        );
      }
      await deps.sessionHub.setSessionPinned(params.sessionId, params.pinned);
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.ledger.setArchived": async (params) => {
      if (typeof deps.sessionHub.setSessionArchivedLedger === "function") {
        return deps.sessionHub.setSessionArchivedLedger(
          params.sessionId,
          params.archived,
        );
      }
      await deps.sessionHub.setSessionArchived(
        params.sessionId,
        params.archived,
      );
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.ledger.setCollapsed": async (params) => {
      if (typeof deps.sessionHub.setWorkspaceCollapsed === "function") {
        return deps.sessionHub.setWorkspaceCollapsed(
          params.workspaceId,
          params.collapsed,
        );
      }
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.ledger.attachSession": async (params) => {
      if (typeof deps.sessionHub.attachSessionToWorkspace === "function") {
        return deps.sessionHub.attachSessionToWorkspace(
          params.workspaceIdOrPath,
          params.sessionId,
        );
      }
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.ledger.importProjectGroup": async (params) => {
      if (typeof deps.sessionHub.importProjectGroup === "function") {
        return deps.sessionHub.importProjectGroup(params.path, {
          name: params.name,
          sessionIds: params.sessionIds,
        });
      }
      return handlers["workspace.ledger.get"](undefined);
    },
    "workspace.findFiles": async (params, caller) => {
      const limit = params.limit ?? 50;
      const sid = params.sessionId ?? (params.includeFolders ? undefined : chatOf(caller));
      const matchedWorkspacePath = params.workspacePath
        ? (await deps.getWorkspaceFolders()).find((folder) => folder.path === params.workspacePath)?.path
        : undefined;
      const sessionRoot = sid
        ? deps.sessionHub.getSessionWorkingDirForSession?.(sid) ?? deps.sessionHub.getSessionWorkingDir?.(sid)
        : undefined;
      const root = sessionRoot ?? matchedWorkspacePath ?? await getPrimaryWorkspaceDir();
      const folderSearch = params.includeFolders && root
        ? findWorkspaceFolders(root, params.query, limit)
        : Promise.resolve([]);
      const directFileSearch = params.includeFolders && root
        ? findDirectWorkspaceFiles(root, params.query)
        : Promise.resolve([]);
      const fileSearch = async () => {
        if (sid) {
          try {
            const client = await getSessionClient(sid);
            return await client.findFiles(sid, params.query, limit);
          } catch {
            if (params.includeFolders && !root) return [];
            // Continue searching the session workspace if the engine is offline.
          }
        }
        return deps.editorBridge.findWorkspaceFiles(params.query, limit, params.includeFolders ? root : undefined);
      };
      const [files, folders, directFiles] = await Promise.all([fileSearch(), folderSearch, directFileSearch]);
      const mergedFiles = directFiles.length > 0
        ? [...new Set([...files, ...directFiles.map((file) => file.path)])]
        : files;
      const resolvedFolders = params.includeFolders
        ? (folders.length > 0
            ? folders
            : matchWorkspaceMentions(deriveWorkspaceFoldersFromFiles(mergedFiles), params.query, limit)
          ).map((folder) => folder.path)
        : undefined;
      return { files: mergedFiles, ...(resolvedFolders ? { folders: resolvedFolders } : {}) };
    },
    "workspace.resolveDroppedReferences": ({ paths }) => resolveDroppedReferences(paths),
    "workspace.importDroppedFiles": async ({ files }) => {
      const root = deps.composerDropDir;
      if (!root) throw new HarnessError("unsupported", "File drop imports are unavailable.");
      const saved = await Promise.allSettled(files.map(({ name, base64 }) => saveDroppedFile(root, name, base64)));
      return {
        paths: saved.flatMap((entry) => entry.status === "fulfilled" ? [entry.value.path] : []),
        failed: files.filter((_, index) => saved[index].status === "rejected").map((file) => file.name),
      };
    },
    "workspace.contextSnapshot": async (params) => {
      // Only the sizes. Engines before v1.25 always send the whole chat along.
      const { data } = await requireRuntimeCmd("context", ["usage"], params.sessionId).catch(() =>
        requireRuntimeCmd("context", [], params.sessionId),
      );
      const breakdown = asRecord(data.token_breakdown ?? data);
      const system = Number(breakdown.system ?? 0);
      const systemBase = Number(breakdown.system_base ?? 0);
      const instructionFiles = Number(breakdown.instruction_files ?? 0);
      const skillsTokens = Number(breakdown.skills ?? 0);
      const tools = Number(breakdown.tools ?? 0);
      const builtinTools = Number(breakdown.builtin_tools ?? 0);
      const mcpTools = Number(breakdown.mcp_tools ?? 0);
      const memory = Number(breakdown.memory ?? 0);
      const files = Number(breakdown.files ?? 0);
      const messages = Number(breakdown.messages ?? 0);
      const usedTokens = Number(
        breakdown.total_used ?? data.used_tokens ?? system + tools + memory + files + messages,
      );
      const maxTokens = Number(breakdown.context_window ?? data.max_tokens ?? 200_000);
      const freeTokens = Math.max(0, Number(breakdown.free ?? maxTokens - usedTokens));
      const usedPercent =
        maxTokens > 0 ? Math.min(100, Math.round((usedTokens / maxTokens) * 1000) / 10) : 0;

      const systemItems = [
        ...(systemBase > 0 ? [{ name: "Base System Prompt", tokens: systemBase }] : []),
        ...(instructionFiles > 0
          ? [{ name: "Instruction Files (AGENTS.md / RAYU.md)", tokens: instructionFiles }]
          : []),
        ...(skillsTokens > 0 ? [{ name: "Active Skills", tokens: skillsTokens }] : []),
      ];
      const toolItems = [
        ...(builtinTools > 0 ? [{ name: "Built-in Tools", tokens: builtinTools }] : []),
        ...(mcpTools > 0 ? [{ name: "MCP Tool Schemas", tokens: mcpTools }] : []),
      ];

      const categories: ContextSnapshotView["categories"] = [
        {
          id: "system",
          label: "System & Instructions",
          tokens: system,
          colorToken: "brand",
          ...(systemItems.length > 0 ? { items: systemItems } : {}),
        },
        {
          id: "tools",
          label: "Tools & MCP Schemas",
          tokens: tools,
          colorToken: "info",
          ...(toolItems.length > 0 ? { items: toolItems } : {}),
        },
        { id: "memory", label: "Memory Graph", tokens: memory, colorToken: "type" },
        { id: "files", label: "Referenced Files", tokens: files, colorToken: "folder" },
        { id: "messages", label: "Conversation Transcript", tokens: messages, colorToken: "num" },
      ];

      let liveCacheTtl = deps.getGlobalState<CacheTtl>("rayucode.settings.cacheTtl", "5m");
      try {
        const client = await deps.sessionHub.getClient();
        if (typeof client.getConfig === "function") {
          const cfg = await client.getConfig(["provider"]);
          const ttl1h = cfg?.values?.["provider.anthropic_cache_ttl_1h"];
          if (typeof ttl1h === "boolean") {
            liveCacheTtl = ttl1h ? "1h" : "5m";
          }
        }
      } catch {
        // Fall back to cached setting on older daemons
      }

      return {
        sessionId: params.sessionId,
        usedTokens,
        maxTokens,
        usedPercent,
        freeTokens,
        cacheTtl: liveCacheTtl,
        kvCacheHitPercent:
          typeof data.kv_cache_hit_percent === "number"
            ? data.kv_cache_hit_percent
            : undefined,
        categories,
      };
    },
    "workspace.setContextCap": async (params) => {
      try {
        const client = await getSessionClient(params.sessionId);
        await client.setContextCap(params.sessionId, params.maxTokens);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
    "workspace.compact": async (params) => {
      try {
        const client = await getSessionClient(params.sessionId);
        const message = await compactSession(client, params.sessionId, params.instructions);
        const outcomeFollows =
          typeof client.supports === "function" &&
          client.supports("compaction_outcome_v1");
        return { ok: true, message, outcomeFollows };
      } catch (err) {
        return {
          ok: false,
          code: err instanceof HarnessError ? err.code : undefined,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
    "workspace.setProjectIcon": async (params) => {
      await deps.setProjectIcon(params.workspacePath, params.icon);
      return { ok: true };
    },
    "workspace.pickFiles": async (params) => {
      const paths = await deps.editorBridge.pickFiles({
        canSelectMany: params.canSelectMany,
        filters: params.filters,
      });
      return { paths };
    },
    "workspace.listBranches": async (params) =>
      deps.gitBridge.listBranches(params?.workspacePath),
    "workspace.checkoutBranch": async (params) =>
      deps.gitBridge.checkoutBranch(params.workspacePath, params.branch),

    // -------------------------------------------------------------------------
    // 3. Sessions
    // -------------------------------------------------------------------------
    "sessions.list": async (params) => deps.sessionHub.listSessions(
      params?.includeArchived ?? false,
      { includeExternal: params?.includeExternal ?? true, sources: params?.sources },
    ),
    "sessions.listExternalProjects": async (params) => {
      if (typeof deps.sessionHub.listExternalProjects === "function") {
        return await deps.sessionHub.listExternalProjects(params?.source);
      }
      return { projects: [] };
    },
    "sessions.importExternal": async (params) => {
      if (typeof deps.sessionHub.importExternalSessions === "function") {
        return await deps.sessionHub.importExternalSessions(params.items, {
          forceResync: params.forceResync,
          forkOnConflict: params.forkOnConflict,
        });
      }
      return { sessions: [], skipped: [] };
    },
    "sessions.search": async (params) => {
      const queryWords = params.query.trim().split(/\s+/).filter(Boolean);
      const args = queryWords.length > 0 ? [...queryWords] : [params.query];
      if (params.scope && params.scope !== "all") {
        args.push("--scope", params.scope);
      }
      const { data } = await requireRuntimeCmd("session_search", args);
      const rawMatches = asArray(data.results ?? data.matches ?? data.hits);
      const validSources = new Set([
        "rayu",
        "claude",
        "codex",
        "cursor",
        "pi",
        "opencode",
        "antigravity",
      ]);
      const hits: SessionSearchHitView[] = rawMatches.map((raw, idx) => {
        const item = asRecord(raw);
        const rawSource = String(item.source ?? item.sourceTool ?? "rayu").toLowerCase();
        const sourceTool = (
          validSources.has(rawSource) ? rawSource : "rayu"
        ) as SessionSourceTool;
        const rawUpdated = item.updated_at ?? item.updatedAtMs;
        return {
          sessionId: String(item.session_id ?? item.sessionId ?? `hit_${idx}`),
          title: String(item.title ?? item.short_name ?? "Session"),
          snippet: String(item.snippet ?? ""),
          sourceTool,
          workingDir:
            typeof item.working_dir === "string"
              ? item.working_dir
              : typeof item.workingDir === "string"
                ? item.workingDir
                : undefined,
          updatedAtMs:
            rawUpdated !== undefined && rawUpdated !== null
              ? parseTimestampMs(rawUpdated)
              : undefined,
          score: typeof item.score === "number" ? item.score : undefined,
        };
      });
      return { hits };
    },
    "sessions.create": async (params, caller) => {
      const workingDir = await resolveSessionCreateRoot(params?.workingDir);
      const session = await deps.sessionHub.createSession({
        ...params,
        workingDir,
        ...(caller ? { keepActive: true } : {}),
      });
      return { session };
    },
    "sessions.attach": async (params, caller) => {
      const session = await deps.sessionHub.attachSession(params.sessionId, {
        keepActive: Boolean(caller),
      });
      return { session };
    },
    "sessions.history": async (params) => deps.sessionHub.getHistory(params.sessionId),
    "sessions.runSlashRequest": async ({ sessionId, request }, caller) => {
      if (request.req === "clear") {
        if (!deps.sessionHub.clearSession) {
          throw new HarnessError("unsupported", "This host cannot clear a session.");
        }
        const session = await deps.sessionHub.clearSession(sessionId, {
          keepActive: Boolean(caller),
        });
        return { session };
      }
      const client = await getSessionClient(sessionId);
      switch (request.req) {
        case "fork_session": {
          const session = await client.forkSession(sessionId);
          return { session: deps.sessionHub.mapSessionInfoToSummary(session) };
        }
        case "rename_session":
          await client.renameSession(sessionId, request.title);
          break;
        case "rewind":
          await client.rewind(sessionId, request.message_index);
          break;
        case "set_session_saved":
          await client.setSessionSaved(sessionId, true, request.label);
          break;
      }
      return {};
    },
    "sessions.rename": async (params) => {
      const client = await getSessionClient(params.sessionId);
      await client.renameSession(params.sessionId, params.title);
      return { ok: true, title: params.title };
    },
    "sessions.fork": async (params) => {
      const client = await getSessionClient(params.sessionId);
      let upToMessageIndex = params.upToMessageIndex;
      let upToMessageId = params.upToMessageId;
      if (
        upToMessageIndex === undefined &&
        upToMessageId === undefined &&
        params.atTurnId
      ) {
        if (/^\d+$/.test(params.atTurnId.trim())) {
          const parsed = Number.parseInt(params.atTurnId.trim(), 10);
          if (parsed > 0) upToMessageIndex = parsed;
        } else {
          upToMessageId = params.atTurnId.trim();
        }
      }
      const hasBoundary =
        upToMessageIndex !== undefined || upToMessageId !== undefined;
      const info = hasBoundary
        ? await client.forkSession(params.sessionId, {
            ...(upToMessageIndex !== undefined ? { upToMessageIndex } : {}),
            ...(upToMessageId !== undefined ? { upToMessageId } : {}),
          })
        : await client.forkSession(params.sessionId);
      return { session: deps.sessionHub.mapSessionInfoToSummary(info) };
    },
    "sessions.transfer": async (params) => {
      const client = await getSessionClient(params.sessionId);
      const info = await client.transferSession(params.sessionId);
      return { session: deps.sessionHub.mapSessionInfoToSummary(info) };
    },
    "sessions.export": async (params) => {
      const client = await getSessionClient(params.sessionId);
      const history = await client.getHistory(params.sessionId);
      if (params.format === "json") {
        return { content: JSON.stringify(history, null, 2) };
      }
      const lines = history.map(
        (msg) => `### ${msg.role.toUpperCase()}\n\n${msg.content}\n`,
      );
      return { content: lines.join("\n---\n\n") };
    },
    "sessions.archive": async (params) => {
      await deps.sessionHub.setSessionArchived(params.sessionId, params.archived);
      return { ok: true };
    },
    "sessions.pin": async (params) => {
      await deps.sessionHub.setSessionPinned(params.sessionId, params.pinned);
      return { ok: true };
    },
    "sessions.projectIcon": async (params) => {
      await deps.setProjectIcon(params.workspacePath, params.icon);
      return { ok: true };
    },
    "sessions.setPermissionMode": async (params) =>
      deps.sessionHub.setPermissionMode(params.sessionId, params.mode),
    "sessions.rewind": async (params) => {
      const client = await getSessionClient(params.sessionId);
      let index = 0;
      if (
        typeof params.messageIndex === "number" &&
        Number.isInteger(params.messageIndex) &&
        params.messageIndex >= 1
      ) {
        index = params.messageIndex;
      } else {
        const suffixMatch = /_(\d+)$/.exec(params.turnId);
        if (suffixMatch) {
          const parsedSuffix = Number.parseInt(suffixMatch[1]!, 10);
          if (Number.isFinite(parsedSuffix) && parsedSuffix >= 1) {
            index = parsedSuffix;
          }
        } else {
          const parsedDirect = Number.parseInt(params.turnId, 10);
          if (Number.isFinite(parsedDirect) && parsedDirect >= 1) {
            index = parsedDirect;
          }
        }
      }
      if (index < 1) {
        throw new HarnessError(
          "invalid_request",
          `Invalid rewind target '${params.turnId}': expected a 1-based user message index.`,
        );
      }
      await client.rewind(params.sessionId, index);
      return { ok: true };
    },
    "sessions.rewindUndo": async (params) => {
      const client = await getSessionClient(params.sessionId);
      await client.rewindUndo(params.sessionId);
      return { ok: true };
    },
    "sessions.softInterrupt": async (params) => {
      const client = await getSessionClient(params.sessionId);
      const interruptId =
        params.clientId?.trim() ||
        `si_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const images = normalizeImageAttachments(params.images);
      const steer = {
        urgent: params.urgent ?? false,
        clientId: interruptId,
        ...(images.length > 0 ? { images } : {}),
      };
      const send = () => client.softInterruptWithId(params.sessionId, params.text, steer);
      await (deps.sessionHub.steer?.(params.sessionId, { text: params.text, ...steer }, send) ??
        send());
      return { ok: true, interruptId };
    },
    "sessions.cancelSoftInterrupts": async (params) => {
      const client = await getSessionClient(params.sessionId);
      if (params.interruptId) {
        const supportsIds =
          typeof client.supports === "function"
            ? client.supports("soft_interrupt_ids")
            : true;
        if (supportsIds && typeof client.cancelSoftInterrupt === "function") {
          deps.sessionHub.unsteer?.(params.sessionId, params.interruptId);
          const cancelled = await client.cancelSoftInterrupt(
            params.sessionId,
            params.interruptId,
          );
          return { ok: true, cancelled: Boolean(cancelled) };
        }
      }
      deps.sessionHub.unsteer?.(params.sessionId);
      await client.cancelSoftInterrupts(params.sessionId);
      return { ok: true, cancelled: true };
    },
    "sessions.respondPermission": async (params) => {
      await deps.sessionHub.respondPermission(params);
      return { ok: true };
    },
    "sessions.respondQuestion": async (params) => {
      const client = await getSessionClient(params.sessionId);
      const response = buildQuestionResponseWire(params.answers, params.notes, {
        selected: params.selected,
        declined: params.declined,
      });
      const reply = await client.request({
        req: "question_response",
        session_id: params.sessionId,
        request_id: params.requestId,
        response,
      } as unknown as Parameters<RayucodeClient["request"]>[0]);
      if (reply && reply.ev === "error") {
        throw new HarnessError(
          String(reply.code ?? "internal"),
          String(reply.message ?? "Question response rejected by runtime."),
        );
      }
      deps.sessionHub.questionAnswered?.(params.sessionId, params.requestId);
      return { ok: true };
    },

    // -------------------------------------------------------------------------
    // 4. Background Tasks
    // -------------------------------------------------------------------------
    "background.list": async (params, caller) => {
      const targetSessionId = params?.sessionId ?? chatOf(caller);
      if (params?.scope === "all") {
        try {
          const { data } = await requireRuntimeCmd(
            "background",
            ["list", "all"],
            targetSessionId,
          );
          const rawTasks = asArray(data.tasks);
          const tasks = rawTasks
            .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
            .map((rec) =>
              mapRawBackgroundTask(
                rec,
                typeof rec.session_id === "string"
                  ? rec.session_id
                  : targetSessionId,
              ),
            );
          return { tasks };
        } catch {
          if (!targetSessionId) return { tasks: [] };
        }
      }
      if (!targetSessionId) {
        return { tasks: [] };
      }
      const tasks = await deps.sessionHub.refreshBackgroundProcesses(targetSessionId);
      return { tasks: tasks.filter((t) => t.sessionId === targetSessionId) };
    },
    "background.status": async (params, caller) => {
      const targetSessionId = params.sessionId ?? chatOf(caller);
      const { data } = await requireRuntimeCmd(
        "background",
        ["status", params.taskId],
        targetSessionId,
      );
      if (data.task && typeof data.task === "object") {
        return {
          task: mapRawBackgroundTask(
            data.task as Record<string, unknown>,
            targetSessionId,
          ),
        };
      }
      const existing =
        deps.sessionHub
          .getBackgroundTasks(targetSessionId)
          .find((t) => t.taskId === params.taskId) ?? null;
      return { task: existing };
    },
    "background.output": async (params, caller): Promise<BackgroundProcessOutputView> => {
      const maxBytes = params.maxBytes ?? 131_072;
      const targetSessionId = params.sessionId ?? chatOf(caller);
      const { data } = await requireRuntimeCmd(
        "background",
        ["output", params.taskId, String(maxBytes)],
        targetSessionId,
      );
      let content = "";
      let truncated = Boolean(data.truncated);
      let byteLength: number | undefined =
        typeof data.total_bytes === "number" ? data.total_bytes : undefined;
      let outputFile =
        typeof data.output_file === "string" ? data.output_file : undefined;

      if (typeof data.output === "string") {
        content = data.output;
      } else if (data.output && typeof data.output === "object") {
        const outObj = asRecord(data.output);
        content = String(outObj.text ?? outObj.content ?? "");
        truncated = Boolean(outObj.truncated ?? truncated);
        if (typeof outObj.bytes === "number") byteLength = outObj.bytes;
        if (typeof outObj.output_file === "string") outputFile = outObj.output_file;
      } else if (typeof data.text === "string" || typeof data.content === "string") {
        content = String(data.text ?? data.content ?? "");
      }

      const existing = deps.sessionHub
        .getBackgroundTasks(targetSessionId)
        .find((t) => t.taskId === params.taskId);
      return {
        taskId: params.taskId,
        content,
        truncated,
        byteLength: byteLength ?? Buffer.byteLength(content, "utf8"),
        outputFile: outputFile ?? existing?.outputFile,
        status: existing?.status ?? "running",
      };
    },
    "background.cancel": async (params, caller) => {
      const targetSessionId = params.sessionId ?? chatOf(caller);
      const { data, message } = await requireRuntimeCmd(
        "background",
        ["cancel", params.taskId],
        targetSessionId,
      );
      await deps.sessionHub.refreshBackgroundProcesses(targetSessionId);
      const cancelled = data.cancelled !== false;
      return {
        ok: cancelled,
        message: message || (cancelled ? `Stopped task ${params.taskId}.` : `Task ${params.taskId} could not be cancelled.`),
      };
    },
    "background.cleanup": async (params, caller) => {
      const targetSessionId = params?.sessionId ?? chatOf(caller);
      const { data } = await requireRuntimeCmd(
        "background",
        ["cleanup"],
        targetSessionId,
      );
      const localRemoved =
        deps.sessionHub.removeCompletedBackgroundTasks(targetSessionId);
      const removedCount =
        typeof data.removed_files === "number"
          ? data.removed_files
          : typeof data.cleaned === "number"
            ? data.cleaned
            : localRemoved;
      return { ok: true, removedCount };
    },
    "background.backgroundTool": async (params) => {
      const client = await getSessionClient(params.sessionId);
      const res = await client.backgroundToolResult(params.sessionId);
      await deps.sessionHub.refreshBackgroundProcesses(params.sessionId);
      return { ok: res.moved, taskId: res.toolCallId };
    },

    // -------------------------------------------------------------------------
    // 5. Swarm Mission Control
    // -------------------------------------------------------------------------
    "swarm.status": async (params) => {
      // Rust `swarm` accepts at most 1 arg (`status` / `list` / `board`)
      const { data } = await requireRuntimeCmd("swarm", ["status"]);
      const swarm = mapRawSwarmStatus(data, params?.swarmId);
      // Never wipe the host's live `activeSwarm` when a caller queried a specific
      // unknown/stale `swarmId` that returned `null`.
      if (!params?.swarmId || swarm !== null) {
        deps.sessionHub.setActiveSwarm?.(swarm, data);
      }
      return { swarm };
    },
    "swarm.list": async () => {
      const { data } = await requireRuntimeCmd("swarm", ["list"]);
      const swarms: SwarmSummaryView[] = asArray(data.swarms).map((raw, idx) => {
        const s = asRecord(raw);
        const members = asArray(s.members).map(asRecord);
        const memberCount =
          typeof s.member_count === "number"
            ? s.member_count
            : members.length;
        const runningCount =
          typeof s.running_count === "number"
            ? s.running_count
            : members.filter((m) =>
                [
                  "running",
                  "working",
                  "active",
                  "spawned",
                  "streaming",
                  "thinking",
                  "reasoning",
                  "sending",
                  "running_tool",
                ].includes(String(m.status ?? "").toLowerCase()),
              ).length;
        const completedCount =
          typeof s.completed_count === "number"
            ? s.completed_count
            : members.filter((m) =>
                ["completed", "done"].includes(String(m.status ?? "").toLowerCase()),
              ).length;
        return {
          swarmId: String(s.swarm_id ?? s.swarmId ?? `swarm_${idx}`),
          label: String(s.label ?? s.swarm_id ?? "Swarm"),
          coordinatorSessionId: String(
            s.coordinator_session_id ?? s.coordinatorSessionId ?? "",
          ),
          memberCount,
          runningCount,
          completedCount,
          active: Boolean(s.live ?? s.active ?? true),
        };
      });
      return { swarms };
    },
    "swarm.setLabel": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Updating swarm labels requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const args = [
        "label",
        ...(params.swarmId?.trim() ? ["--swarm", params.swarmId.trim()] : []),
        params.label.trim(),
      ];
      const { data, message } = await requireRuntimeCmd("swarm", args);
      const swarm = mapRawSwarmStatus(data, params.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      return {
        ok: true,
        message: message || `Updated swarm label to "${params.label.trim()}".`,
      };
    },
    "swarm.spawn": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Live worker spawning requires a newer Rayu engine (swarm_mutations_v1); ask the coordinator agent in chat or update the engine.",
        };
      }
      const primaryDir = await getPrimaryWorkspaceDir();
      let workingDir = params.workingDir?.trim() || primaryDir;
      if (
        params.workingDir?.trim() &&
        !isSwarmWorkingDirAllowed(params.workingDir.trim(), primaryDir)
      ) {
        return {
          ok: false,
          message:
            "Refused to spawn worker outside the active workspace or ~/.rayu/worktrees.",
        };
      }
      if (params.useWorktree && workingDir) {
        const createdWorktree = await tryCreateSwarmGitWorktree(workingDir);
        if (createdWorktree) {
          workingDir = createdWorktree;
        }
      }
      const model =
        params.model && params.model !== "inherit"
          ? params.model.trim()
          : undefined;
      const normalizedRole = params.role
        ?.trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
      const payload: Record<string, unknown> = {
        name: params.label.trim(),
        label: params.label.trim(),
        task: params.prompt.trim(),
        spawn_mode: "headless",
        ...(normalizedRole ? { role: normalizedRole } : {}),
        ...(model ? { model } : {}),
        ...(params.effort?.trim() ? { effort: params.effort.trim() } : {}),
        ...(workingDir ? { working_dir: workingDir } : {}),
        ...(primaryDir ? { coordinator_working_dir: primaryDir } : {}),
        ...(params.swarmId?.trim() ? { swarm_id: params.swarmId.trim() } : {}),
      };
      const { data, message } = await requireRuntimeCmd("swarm", [
        "spawn",
        JSON.stringify(payload),
      ]);
      const spawnedId =
        typeof data.spawned_session_id === "string"
          ? data.spawned_session_id
          : undefined;
      let targetSwarmId = params.swarmId?.trim() || undefined;
      if (!targetSwarmId && spawnedId) {
        const directMember = asArray(data.members)
          .map(asRecord)
          .find(
            (m) => String(m.session_id ?? m.id ?? "").trim() === spawnedId,
          );
        const directSwarm =
          typeof directMember?.swarm_id === "string"
            ? directMember.swarm_id.trim()
            : "";
        if (directSwarm) {
          targetSwarmId = directSwarm;
        } else {
          const matchingSwarm = asArray(data.swarms)
            .map(asRecord)
            .find((s) =>
              asArray(s.members)
                .map(asRecord)
                .some(
                  (m) => String(m.session_id ?? m.id ?? "").trim() === spawnedId,
                ),
            );
          const matchedId =
            typeof matchingSwarm?.swarm_id === "string"
              ? matchingSwarm.swarm_id.trim()
              : "";
          if (matchedId) {
            targetSwarmId = matchedId;
          }
        }
      }
      const swarm = mapRawSwarmStatus(data, targetSwarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      const agent =
        (spawnedId
          ? swarm?.agents.find((a) => a.sessionId === spawnedId)
          : undefined) ??
        swarm?.agents.find((a) => a.label === params.label.trim()) ??
        swarm?.agents[swarm.agents.length - 1];
      return {
        ok: true,
        ...(agent ? { agent } : {}),
        message: message || `Spawned worker ${params.label}.`,
      };
    },
    "swarm.kill": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Stopping or resuming swarm workers requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const scopeArgs = params.swarmId?.trim()
        ? ["--swarm", params.swarmId.trim()]
        : [];
      const args = params.resume
        ? ["resume", ...scopeArgs, params.agentId]
        : [
            "stop",
            ...scopeArgs,
            params.agentId,
            ...(params.force ? ["--force"] : []),
          ];
      const { data, message } = await requireRuntimeCmd("swarm", args);
      const swarm = mapRawSwarmStatus(data, params.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      return {
        ok: true,
        message:
          message ||
          (params.resume
            ? `Resumed worker ${params.agentId}.`
            : `Stopped worker ${params.agentId}.`),
      };
    },
    "swarm.salvage": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Salvaging swarm workers requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const args = [
        "salvage",
        ...(params.swarmId?.trim() ? ["--swarm", params.swarmId.trim()] : []),
        params.agentId,
      ];
      const { data, message } = await requireRuntimeCmd("swarm", args);
      const swarm = mapRawSwarmStatus(data, params.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      return {
        ok: true,
        message: message || `Salvaged tasks from worker ${params.agentId}.`,
      };
    },
    "swarm.pauseAll": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Stopping or resuming all swarm workers requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const scopeArgs = params?.swarmId?.trim()
        ? ["--swarm", params.swarmId.trim()]
        : [];
      if (params?.pause === false) {
        const resumeAllRes = await execRuntimeCmd("swarm", [
          "resume",
          ...scopeArgs,
          "all",
        ]);
        if (resumeAllRes.ok) {
          const swarm = mapRawSwarmStatus(resumeAllRes.data, params.swarmId);
          deps.sessionHub.setActiveSwarm?.(swarm, resumeAllRes.data);
          return {
            ok: true,
            message: resumeAllRes.message || "Resumed wakeable swarm workers.",
          };
        }
        // Fallback for older daemons without `swarm resume all`: wake each wakeable worker individually.
        const statusRes = await requireRuntimeCmd("swarm", ["status"]);
        const currentSwarm = mapRawSwarmStatus(statusRes.data, params.swarmId);
        const wakeable = (currentSwarm?.agents ?? []).filter(
          (a) =>
            a.role !== "coordinator" &&
            (a.status === "ready" || a.status === "failed" || a.status === "crashed"),
        );
        if (wakeable.length === 0) {
          return {
            ok: false,
            message:
              resumeAllRes.message ||
              "No wakeable swarm workers found (stopped workers must be respawned).",
          };
        }
        let wokeCount = 0;
        let lastError: string | undefined;
        for (const worker of wakeable) {
          const target = worker.sessionId || worker.agentId;
          const r = await execRuntimeCmd("swarm", [
            "resume",
            ...scopeArgs,
            target,
          ]);
          if (r.ok) {
            wokeCount += 1;
          } else if (r.message) {
            lastError = r.message;
          }
        }
        const refreshed = await execRuntimeCmd("swarm", ["status"]);
        if (refreshed.ok) {
          const swarm = mapRawSwarmStatus(refreshed.data, params.swarmId);
          deps.sessionHub.setActiveSwarm?.(swarm, refreshed.data);
        }
        if (wokeCount === 0) {
          return {
            ok: false,
            message: lastError || "Could not wake any swarm workers.",
          };
        }
        return {
          ok: true,
          message: `Woke ${wokeCount} swarm worker${wokeCount === 1 ? "" : "s"}.`,
        };
      }
      const { data, message } = await requireRuntimeCmd("swarm", [
        "stop",
        ...scopeArgs,
        "all",
      ]);
      const swarm = mapRawSwarmStatus(data, params?.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      return {
        ok: true,
        message: message || "Stopped active swarm workers.",
      };
    },
    "swarm.broadcast": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Broadcasting to swarm workers requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const args = [
        "broadcast",
        ...(params.swarmId?.trim() ? ["--swarm", params.swarmId.trim()] : []),
        params.message,
      ];
      const { data, message } = await requireRuntimeCmd("swarm", args);
      const swarm = mapRawSwarmStatus(data, params.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      const lastSeq = swarm?.board[swarm.board.length - 1]?.seq;
      return {
        ok: true,
        ...(typeof lastSeq === "number" ? { seq: lastSeq } : {}),
        message: message || "Broadcasted message to swarm.",
      };
    },
    "swarm.board": async (params) => {
      // Rust `swarm` accepts at most 1 arg (`board`)
      const { data } = await requireRuntimeCmd("swarm", ["board"]);
      const nameBySession = new Map<string, string>();
      const activeSwarm = deps.sessionHub.getActiveSwarm?.();
      for (const a of activeSwarm?.agents ?? []) {
        if (a.sessionId) nameBySession.set(a.sessionId, a.label);
        if (a.agentId) nameBySession.set(a.agentId, a.label);
      }
      for (const rawM of asArray(data.members)) {
        const m = asRecord(rawM);
        const sid = typeof m.session_id === "string" ? m.session_id : "";
        const fname =
          typeof m.friendly_name === "string" && m.friendly_name.trim()
            ? m.friendly_name.trim()
            : typeof m.name === "string" && m.name.trim()
              ? m.name.trim()
              : "";
        if (sid && fname) nameBySession.set(sid, fname);
      }
      const messages: SwarmBoardMessageView[] = asArray(data.board ?? data.messages)
        .map(asRecord)
        .filter((m) => {
          if (params?.swarmId && m.swarm_id && String(m.swarm_id) !== params.swarmId) {
            return false;
          }
          return true;
        })
        .map((m, idx) => mapRawSwarmBoardMessage(m, idx, nameBySession))
        .filter((msg) => {
          if (params?.filter && params.filter !== "all") {
            return msg.kind === params.filter;
          }
          return true;
        });
      return { messages };
    },
    "swarm.planDecide": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Approving or rejecting swarm plan proposals requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const subCmd =
        params.decision === "approve" ? "approve_plan" : "reject_plan";
      const args = [
        subCmd,
        ...(params.swarmId?.trim() ? ["--swarm", params.swarmId.trim()] : []),
        params.proposalId,
        ...(params.decision === "reject" && params.reason?.trim()
          ? [params.reason.trim()]
          : []),
      ];
      const { data, message } = await requireRuntimeCmd("swarm", args);
      const swarm = mapRawSwarmStatus(data, params.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      return {
        ok: true,
        message:
          message ||
          (params.decision === "approve"
            ? `Approved plan proposal ${params.proposalId}.`
            : `Rejected plan proposal ${params.proposalId}.`),
      };
    },
    "swarm.worktreeOpen": async (params) => {
      const res = await deps.editorBridge.openWorktreeWindow(params.path);
      if (res && !res.ok) {
        return {
          ok: false,
          message: res.error || "Refused to open folder outside allowed roots.",
        };
      }
      return { ok: true };
    },
    "swarm.dm": async (params) => {
      if (!hasCapability("swarm_mutations_v1")) {
        return {
          ok: false,
          message:
            "Direct-messaging swarm workers requires a newer Rayu engine (swarm_mutations_v1).",
        };
      }
      const args = [
        "dm",
        ...(params.swarmId?.trim() ? ["--swarm", params.swarmId.trim()] : []),
        params.agentId,
        params.message,
      ];
      const { data, message } = await requireRuntimeCmd("swarm", args);
      const swarm = mapRawSwarmStatus(data, params.swarmId);
      deps.sessionHub.setActiveSwarm?.(swarm, data);
      const lastSeq = swarm?.board[swarm.board.length - 1]?.seq;
      return {
        ok: true,
        ...(typeof lastSeq === "number" ? { seq: lastSeq } : {}),
        message: message || `Sent DM to ${params.agentId}.`,
      };
    },
    "swarm.peekSession": async (params) => {
      try {
        const client = await deps.sessionHub.getClient();
        const [entries, todoSnap] = await Promise.all([
          client.peekSession(params.sessionId, 50).catch(() => []),
          client.todoState(params.sessionId).catch(() => null),
        ]);
        const todos = todoSnap
          ? normalizeTodoItems(todoSnap)
          : deps.sessionHub.getCachedTodos(params.sessionId);
        return { entries, todos };
      } catch {
        return {
          entries: [],
          todos: deps.sessionHub.getCachedTodos(params.sessionId),
        };
      }
    },

    // -------------------------------------------------------------------------
    // 6. Automations
    // -------------------------------------------------------------------------
    "automations.overnight.list": async () => {
      const { data } = await requireRuntimeCmd("overnight", ["list"]);
      const runs: OvernightRunView[] = asArray(data.runs).map((raw, idx) => {
        const r = asRecord(raw);
        const taskSummary = asRecord(r.task_summary);
        const rawStatus = String(r.status ?? "running").toLowerCase();
        const status: OvernightRunView["status"] =
          rawStatus === "paused"
            ? "paused"
            : rawStatus === "completed" || rawStatus === "done"
              ? "completed"
              : rawStatus === "cancelled" || rawStatus === "cancel_requested"
                ? "cancelled"
                : rawStatus === "failed" || rawStatus === "error"
                  ? "failed"
                  : "running";
        const rawUpdated =
          r.updated_at_ms ?? r.updated_at ?? r.last_activity_at ?? r.completed_at;
        const computedDuration = formatDurationRange(
          r.started_at_ms ?? r.started_at,
          r.target_wake_at ?? r.wakes_at,
        );
        const durationLabel =
          typeof r.duration_label === "string" && r.duration_label.trim()
            ? r.duration_label.trim()
            : typeof r.duration === "string" && r.duration.trim()
              ? r.duration.trim()
              : typeof r.duration_secs === "number" && r.duration_secs > 0
                ? `${Math.round(r.duration_secs / 60)}m`
                : computedDuration ?? "4h";
        return {
          runId: String(r.run_id ?? r.runId ?? `ovn_${idx}`),
          mission: String(r.mission ?? r.goal ?? "Overnight run"),
          status,
          mode: typeof r.mode === "string" ? r.mode : "local",
          repo:
            typeof r.repo === "string"
              ? r.repo
              : typeof r.working_dir === "string"
                ? r.working_dir
                : undefined,
          branch: typeof r.branch === "string" ? r.branch : undefined,
          agentCount:
            typeof r.agent_count === "number"
              ? r.agent_count
              : typeof r.max_agents_guidance === "number"
                ? r.max_agents_guidance
                : 1,
          durationLabel,
          wakesAt:
            typeof r.wakes_at === "string"
              ? r.wakes_at
              : typeof r.target_wake_at === "string"
                ? r.target_wake_at
                : undefined,
          handoffAt:
            typeof r.handoff_at === "string"
              ? r.handoff_at
              : typeof r.handoff_ready_at === "string"
                ? r.handoff_ready_at
                : typeof r.ends_at === "string"
                  ? r.ends_at
                  : undefined,
          taskCardCount:
            typeof r.task_card_count === "number"
              ? r.task_card_count
              : typeof taskSummary.total === "number"
                ? taskSummary.total
                : 0,
          validationsGreen:
            typeof r.validations_green === "number"
              ? r.validations_green
              : typeof taskSummary.passed === "number"
                ? taskSummary.passed
                : typeof taskSummary.completed === "number"
                  ? taskSummary.completed
                  : 0,
          coordinatorSessionId:
            typeof r.coordinator_session_id === "string"
              ? r.coordinator_session_id
              : typeof r.session_id === "string"
                ? r.session_id
                : undefined,
          reviewPath:
            typeof r.review_path === "string"
              ? r.review_path
              : typeof r.path === "string"
                ? r.path
                : undefined,
          startedAtMs: parseTimestampMs(r.started_at_ms ?? r.started_at),
          updatedAtMs:
            rawUpdated !== undefined && rawUpdated !== null
              ? parseTimestampMs(rawUpdated)
              : undefined,
        };
      });
      return { runs };
    },
    "automations.overnight.start": async (params) => {
      const useJsonStart =
        hasCapability("overnight_v1") &&
        (Boolean(params.workingDir) || typeof params.maxAgents === "number");
      const startArgs = useJsonStart
        ? [
            "start",
            JSON.stringify({
              duration: params.duration,
              mission: params.mission,
              ...(params.workingDir ? { working_dir: params.workingDir } : {}),
              ...(typeof params.maxAgents === "number"
                ? { max_agents: params.maxAgents }
                : {}),
            }),
          ]
        : [params.duration, params.mission];
      const { data } = await requireRuntimeCmd("overnight", startArgs);
      const r = asRecord(data.run ?? data);
      const run: OvernightRunView = {
        runId: String(r.run_id ?? r.runId ?? `ovn_${Date.now()}`),
        mission: String(r.mission ?? params.mission),
        status: "running",
        mode: typeof r.mode === "string" ? r.mode : "local",
        repo:
          typeof r.working_dir === "string"
            ? r.working_dir
            : params.workingDir,
        branch: typeof r.branch === "string" ? r.branch : undefined,
        agentCount:
          typeof r.agent_count === "number"
            ? r.agent_count
            : params.maxAgents ?? 4,
        durationLabel: String(r.duration_label ?? params.duration),
        taskCardCount:
          typeof r.task_card_count === "number" ? r.task_card_count : 0,
        validationsGreen:
          typeof r.validations_green === "number" ? r.validations_green : 0,
        reviewPath:
          typeof r.review_path === "string" ? r.review_path : undefined,
        startedAtMs: parseTimestampMs(r.started_at_ms ?? r.started_at),
      };
      return { run };
    },
    "automations.overnight.pause": async () => ({
      ok: false,
      message:
        "Pausing or resuming overnight runs is not supported by the runtime command.",
    }),
    "automations.overnight.runNow": async () => ({
      ok: false,
      message:
        "Triggering an overnight run immediately via run_now is not supported; use Start instead.",
    }),
    "automations.overnight.cancel": async (params) => {
      const args =
        hasCapability("overnight_v1") && params.runId.trim()
          ? ["cancel", params.runId.trim()]
          : ["cancel"];
      const { message } = await requireRuntimeCmd("overnight", args);
      return { ok: true, message: message || "Cancellation requested." };
    },
    "automations.overnight.log": async (params) => {
      const args =
        hasCapability("overnight_v1") && params.runId.trim()
          ? ["log", params.runId.trim()]
          : ["log"];
      const { data } = await requireRuntimeCmd("overnight", args);
      const rawEvents = asArray(data.events ?? data.lines);
      const formatted = rawEvents.map((ev) => {
        if (typeof ev === "string") return ev;
        const obj = asRecord(ev);
        const ts = typeof obj.timestamp === "string" ? `[${obj.timestamp}] ` : "";
        const kind =
          typeof obj.kind === "string"
            ? `[${obj.kind}] `
            : typeof obj.event === "string"
              ? `[${obj.event}] `
              : "";
        const msg =
          typeof obj.message === "string"
            ? obj.message
            : typeof obj.summary === "string"
              ? obj.summary
              : JSON.stringify(obj);
        return `${ts}${kind}${msg}`.trim();
      });
      const maxLines = params.maxLines ?? 200;
      const lines =
        formatted.length > maxLines ? formatted.slice(-maxLines) : formatted;
      return {
        runId: typeof data.run_id === "string" ? data.run_id : params.runId,
        lines,
      };
    },
    "automations.overnight.report": async (params) => {
      const args =
        hasCapability("overnight_v1") && params.runId.trim()
          ? ["review", params.runId.trim()]
          : ["review"];
      const { data, message } = await requireRuntimeCmd("overnight", args);
      const r = asRecord(data.run ?? data);
      const rawTasks = asArray(data.tasks ?? r.tasks);
      const tasks = rawTasks.map((t, idx) => {
        const item = asRecord(t);
        const validation = asRecord(item.validation);
        const evidence = asArray(validation.evidence ?? item.evidence).map(String);
        const validationResult =
          typeof validation.result === "string"
            ? validation.result
            : typeof item.validation_result === "string"
              ? item.validation_result
              : undefined;
        return {
          id: String(item.id ?? `task_${idx}`),
          title: String(item.title ?? ""),
          status: String(item.status ?? "completed"),
          outcome: typeof item.outcome === "string" ? item.outcome : undefined,
          validationResult,
          evidence,
          followups: asArray(item.followups).map(String),
        };
      });
      const greenCount = tasks.filter((t) =>
        ["pass", "passed", "green", "completed", "ok"].includes(
          String(t.validationResult ?? t.status).toLowerCase(),
        ),
      ).length;
      const run: OvernightRunView = {
        runId: typeof data.run_id === "string" ? data.run_id : params.runId,
        mission: String(r.mission ?? "Completed Overnight Run"),
        status: "completed",
        agentCount: typeof r.agent_count === "number" ? r.agent_count : 1,
        durationLabel: String(r.duration_label ?? r.duration ?? "4h"),
        taskCardCount:
          typeof r.task_card_count === "number" ? r.task_card_count : tasks.length,
        validationsGreen:
          typeof r.validations_green === "number" ? r.validations_green : greenCount,
        reviewPath:
          typeof data.path === "string"
            ? data.path
            : typeof r.review_path === "string"
              ? r.review_path
              : undefined,
        startedAtMs: parseTimestampMs(r.started_at_ms ?? r.started_at),
        tasks,
      };
      return {
        run,
        markdown:
          typeof data.markdown === "string"
            ? data.markdown
            : message || undefined,
        html: typeof data.html === "string" ? data.html : undefined,
      };
    },
    "automations.schedules.list": async () => {
      const { data } = await requireRuntimeCmd("schedules", ["list"]);
      const schedules: ScheduleItemView[] = asArray(data.schedules).map(
        (raw, idx) => {
          const s = asRecord(raw);
          const recurrence = asRecord(s.recurrence);
          const recurrenceExpr =
            typeof recurrence.expr === "string" ? recurrence.expr : undefined;
          const recurrenceEvery =
            typeof recurrence.every_minutes === "number"
              ? recurrence.every_minutes
              : undefined;
          const cronExpression =
            typeof s.cron_expression === "string"
              ? s.cron_expression
              : recurrenceExpr;
          const cronSummary =
            typeof s.cron_summary === "string"
              ? s.cron_summary
              : typeof s.cronSummary === "string"
                ? s.cronSummary
                : recurrenceExpr
                  ? recurrenceExpr
                  : recurrenceEvery !== undefined
                    ? `Every ${recurrenceEvery}m`
                    : typeof s.scheduled_for === "string"
                      ? s.scheduled_for
                      : "Scheduled";
          return {
            id: String(s.id ?? `sched_${idx}`),
            title: String(
              s.title ?? s.task_description ?? s.context ?? "Scheduled Task",
            ),
            prompt: String(
              s.prompt ?? s.context ?? s.task_description ?? s.title ?? "",
            ),
            cronSummary,
            cronExpression,
            repo:
              typeof s.repo === "string"
                ? s.repo
                : typeof s.working_dir === "string"
                  ? s.working_dir
                  : undefined,
            description:
              typeof s.description === "string"
                ? s.description
                : typeof s.task_description === "string"
                  ? s.task_description
                  : undefined,
            permissionMode: fromHarnessPermissionMode(
              String(s.permission_mode ?? "default"),
            ),
            enabled: Boolean(s.enabled ?? true),
            queuedNow:
              typeof s.queued_now === "boolean" ? s.queued_now : undefined,
            nextRunAt:
              typeof s.next_run === "string"
                ? s.next_run
                : typeof s.scheduled_for === "string"
                  ? s.scheduled_for
                  : undefined,
            lastRunAt:
              typeof s.last_run_at === "string"
                ? s.last_run_at
                : typeof s.last_run === "string"
                  ? s.last_run
                  : undefined,
            lastStatus:
              typeof s.last_status === "string" ? s.last_status : undefined,
          };
        },
      );
      return { schedules };
    },
    "automations.schedules.create": async (params) => {
      const trimmedSched = params.schedule.trim();
      const parsedSched = parseScheduleExpression(trimmedSched);
      const workingDir =
        params.workingDir?.trim() || (await getPrimaryWorkspaceDir());
      const payload: Record<string, unknown> = {
        ...(params.title ? { title: params.title } : {}),
        prompt: params.prompt,
        task: params.prompt,
        schedule: trimmedSched,
        ...parsedSched,
        ...(workingDir ? { working_dir: workingDir } : {}),
        ...(params.permissionMode
          ? { permission_mode: toHarnessPermissionMode(params.permissionMode) }
          : {}),
      };
      const { data } = await requireRuntimeCmd("schedules", [
        "create",
        JSON.stringify(payload),
      ]);
      const s = asRecord(data.schedule ?? data);
      const recurrence = asRecord(s.recurrence);
      const recurrenceExpr =
        typeof recurrence.expr === "string" ? recurrence.expr : undefined;
      const schedule: ScheduleItemView = {
        id: String(s.id ?? data.id ?? `sched_${Date.now()}`),
        title: String(
          s.title ?? params.title ?? params.prompt.slice(0, 60),
        ),
        prompt: String(s.prompt ?? s.context ?? params.prompt),
        cronSummary: String(
          s.cron_summary ?? recurrenceExpr ?? s.scheduled_for ?? params.schedule,
        ),
        cronExpression:
          typeof s.cron_expression === "string"
            ? s.cron_expression
            : recurrenceExpr,
        repo:
          typeof s.working_dir === "string" ? s.working_dir : workingDir,
        nextRunAt:
          typeof s.next_run === "string"
            ? s.next_run
            : typeof s.scheduled_for === "string"
              ? s.scheduled_for
              : undefined,
        permissionMode: fromHarnessPermissionMode(
          String(s.permission_mode ?? params.permissionMode ?? "default"),
        ),
        enabled: Boolean(s.enabled ?? true),
      };
      return { schedule };
    },
    "automations.schedules.toggle": async (params) => {
      if (!hasCapability("schedules_cron_v1")) {
        return {
          ok: false,
          message:
            "Toggling scheduled tasks requires a newer Rayu engine (schedules_cron_v1); cancel and recreate or update the engine.",
        };
      }
      const { data, message } = await requireRuntimeCmd("schedules", [
        "toggle",
        params.id,
        params.enabled ? "on" : "off",
      ]);
      return {
        ok: data.toggled !== false,
        message: message || (params.enabled ? "Schedule enabled." : "Schedule paused."),
      };
    },
    "automations.schedules.runNow": async (params) => {
      if (!hasCapability("schedules_cron_v1")) {
        return {
          ok: false,
          message:
            "Triggering scheduled tasks immediately requires a newer Rayu engine (schedules_cron_v1).",
        };
      }
      const { data, message } = await requireRuntimeCmd("schedules", [
        "run",
        params.id,
      ]);
      return {
        ok: data.triggered !== false,
        message: message || "Queued scheduled task to run now.",
      };
    },
    "automations.schedules.cancel": async (params) => {
      const { data, message } = await requireRuntimeCmd("schedules", [
        "cancel",
        params.id,
      ]);
      return { ok: data.cancelled !== false, message: message || undefined };
    },
    "automations.ambient.status": async (): Promise<AmbientStatusView> => {
      const { data } = await requireRuntimeCmd("ambient", ["status"]);
      const stateObj = asRecord(data.state);
      const rawCycle = String(
        data.active_cycle ?? stateObj.status ?? stateObj.phase ?? "idle",
      ).toLowerCase();
      const currentCycleStatus: AmbientStatusView["currentCycleStatus"] =
        rawCycle === "running" || rawCycle === "active"
          ? "running"
          : rawCycle === "paused"
            ? "paused"
            : "idle";
      const nextWakeupRaw =
        data.next_wakeup ?? stateObj.next_wakeup ?? stateObj.next_wake_at;
      const approvals = mapAmbientApprovals(
        data.pending_approvals ?? data.approvals,
      );
      return {
        enabled: Boolean(data.enabled ?? false),
        currentCycleStatus,
        nextWakeupAt:
          typeof nextWakeupRaw === "string" ? nextWakeupRaw : undefined,
        recentCycles: asArray(data.recent_cycles ?? stateObj.recent_cycles).map(
          (raw, idx) => {
            const c = asRecord(raw);
            return {
              id: String(c.id ?? `cycle_${idx}`),
              summary: String(c.summary ?? ""),
              startedAtMs: parseTimestampMs(c.started_at_ms ?? c.started_at),
              status: String(c.status ?? "completed"),
            };
          },
        ),
        approvals,
      };
    },
    "automations.ambient.approvals": async () => {
      const { data } = await requireRuntimeCmd("ambient", ["approvals"]);
      return {
        approvals: mapAmbientApprovals(data.approvals ?? data.pending_approvals),
      };
    },
    "automations.ambient.decide": async (params) => {
      const { message } = await requireRuntimeCmd("ambient", [
        "decide",
        params.id,
        params.decision,
      ]);
      return { ok: true, message: message || undefined };
    },
    "automations.quality.status": async (_params, caller): Promise<QualityStatusView> => {
      let autoReviewEnabled = false;
      let autoReviewModel: string | undefined;
      let autoJudgeEnabled = false;
      let autoJudgeModel: string | undefined;
      let loadedFromConfig = false;

      try {
        const client = await deps.sessionHub.getClient();
        if (typeof client.getConfig === "function") {
          const cfg = await client.getConfig(["autoreview", "autojudge"]);
          const vals = cfg?.values;
          if (vals) {
            loadedFromConfig = true;
            if (typeof vals["autoreview.enabled"] === "boolean") {
              autoReviewEnabled = vals["autoreview.enabled"] as boolean;
            }
            if (typeof vals["autoreview.model"] === "string" && vals["autoreview.model"].trim()) {
              autoReviewModel = vals["autoreview.model"].trim();
            }
            if (typeof vals["autojudge.enabled"] === "boolean") {
              autoJudgeEnabled = vals["autojudge.enabled"] as boolean;
            }
            if (typeof vals["autojudge.model"] === "string" && vals["autojudge.model"].trim()) {
              autoJudgeModel = vals["autojudge.model"].trim();
            }
          }
        }
      } catch {
        // Legacy daemon without config_v1; fall through to runtime commands
      }

      const activeSid = chatOf(caller);
      if (activeSid || !loadedFromConfig) {
        const [arRes, ajRes] = await Promise.all([
          execRuntimeCmd("autoreview", ["status"], activeSid),
          execRuntimeCmd("autojudge", ["status"], activeSid),
        ]);
        if (arRes.ok) {
          if (typeof arRes.data.enabled === "boolean") {
            autoReviewEnabled = arRes.data.enabled;
          }
          if (typeof arRes.data.model === "string" && arRes.data.model.trim()) {
            autoReviewModel = arRes.data.model.trim();
          }
        } else if (!loadedFromConfig && !ajRes.ok) {
          throw new HarnessError(
            "invalid_request",
            arRes.message || "Could not load quality gate status.",
          );
        }
        if (ajRes.ok) {
          if (typeof ajRes.data.enabled === "boolean") {
            autoJudgeEnabled = ajRes.data.enabled;
          }
          if (typeof ajRes.data.model === "string" && ajRes.data.model.trim()) {
            autoJudgeModel = ajRes.data.model.trim();
          }
        }
      }

      return {
        autoReviewEnabled,
        autoReviewModel,
        autoJudgeEnabled,
        autoJudgeModel,
      };
    },
    "automations.quality.setAutoReview": async (params, caller) => {
      const targetSid = params.sessionId ?? chatOf(caller);
      let patchedGlobal = false;
      try {
        const client = await deps.sessionHub.getClient();
        if (typeof client.patchConfig === "function") {
          await client.patchConfig({ "autoreview.enabled": params.enabled });
          patchedGlobal = true;
        }
      } catch {
        // Older daemon without config_v1
      }
      if (targetSid || !patchedGlobal) {
        await requireRuntimeCmd(
          "autoreview",
          [params.enabled ? "on" : "off"],
          targetSid,
        );
      }
      return { ok: true, enabled: params.enabled };
    },
    "automations.quality.setAutoJudge": async (params, caller) => {
      const targetSid = params.sessionId ?? chatOf(caller);
      let patchedGlobal = false;
      try {
        const client = await deps.sessionHub.getClient();
        if (typeof client.patchConfig === "function") {
          await client.patchConfig({ "autojudge.enabled": params.enabled });
          patchedGlobal = true;
        }
      } catch {
        // Older daemon without config_v1
      }
      if (targetSid || !patchedGlobal) {
        await requireRuntimeCmd(
          "autojudge",
          [params.enabled ? "on" : "off"],
          targetSid,
        );
      }
      return { ok: true, enabled: params.enabled };
    },
    "automations.quality.runReview": async (params, caller) => {
      const { data, message } = await requireRuntimeCmd(
        "review",
        [],
        params?.sessionId ?? chatOf(caller),
      );
      return {
        ok: true,
        sessionId:
          typeof data.spawned_session_id === "string"
            ? data.spawned_session_id
            : typeof data.session_id === "string"
              ? data.session_id
              : params?.sessionId,
        summary:
          typeof data.summary === "string"
            ? data.summary
            : message || "Review started.",
      };
    },
    "automations.quality.runJudge": async (params, caller) => {
      const { data, message } = await requireRuntimeCmd(
        "judge",
        [],
        params?.sessionId ?? chatOf(caller),
      );
      return {
        ok: true,
        sessionId:
          typeof data.spawned_session_id === "string"
            ? data.spawned_session_id
            : typeof data.session_id === "string"
              ? data.session_id
              : params?.sessionId,
        summary:
          typeof data.summary === "string"
            ? data.summary
            : message || "Judge started.",
      };
    },
    "automations.quality.productivity": async (): Promise<ProductivityReportView> => {
      // Rust `productivity` accepts `[] | ["status"|"show"]` (no range arg!)
      const { data, message } = await requireRuntimeCmd("productivity", []);
      const imageObj = asRecord(data.image);
      const markdown =
        message
          ? message
          : typeof data.markdown === "string"
            ? data.markdown
            : typeof data.report === "string"
              ? data.report
              : "### Productivity Summary\n\nNo productivity report data available.";
      return {
        markdown,
        chartBase64:
          typeof imageObj.base64 === "string"
            ? imageObj.base64
            : typeof data.chart_base64 === "string"
              ? data.chart_base64
              : undefined,
        chartPath:
          typeof data.png_path === "string"
            ? data.png_path
            : typeof data.chart_path === "string"
              ? data.chart_path
              : undefined,
        generatedAtMs: Date.now(),
      };
    },

    // -------------------------------------------------------------------------
    // 7. Plugins, MCP, Skills, Memory & Workspace Integrations
    // -------------------------------------------------------------------------
    "plugins.mcp.list": async (_params, caller) => {
      const mcpArgs = ["list"];
      const wd = !chatOf(caller)
        ? await getPrimaryWorkspaceDir()
        : undefined;
      if (wd) mcpArgs.push("--working-dir", wd);
      const { data } = await requireRuntimeCmd("mcp", mcpArgs);
      const rawServers = asArray(data.servers).map(asRecord);
      const needsLegacySourceLookup = rawServers.some(
        (s) => typeof s.layer !== "string" && typeof s.config_path !== "string",
      );
      const legacySources = needsLegacySourceLookup
        ? await inferLegacyMcpSources(wd ?? (await getPrimaryWorkspaceDir()))
        : new Map<string, { layer: string; configPath: string }>();
      const servers: McpServerView[] = rawServers.map((s, idx) => {
        const id = String(s.id ?? `mcp_${idx}`);
        const enabled =
          typeof s.enabled === "boolean"
            ? s.enabled
            : String(s.status ?? "").toLowerCase() !== "disabled";
        const connected =
          typeof s.connected === "boolean"
            ? s.connected
            : String(s.status ?? "").toLowerCase() === "connected";
        const rawStatus = String(s.status ?? "").toLowerCase();
        const cachedToolCount =
          typeof s.cached_tool_count === "number"
            ? s.cached_tool_count
            : typeof s.live_tool_count === "number"
              ? s.live_tool_count
              : typeof s.tool_count === "number"
                ? s.tool_count
                : undefined;
        let status: McpServerView["status"];
        if (!enabled || rawStatus === "disabled") {
          status = "disabled";
        } else if (rawStatus === "auth_needed" || s.auth_required === true) {
          status = "auth_needed";
        } else if (rawStatus === "error") {
          status = "error";
        } else if (connected || rawStatus === "connected") {
          status = "connected";
        } else if (rawStatus === "cached" || rawStatus === "disconnected") {
          status = "cached";
        } else {
          status = "cached";
        }

        const rawTransport = String(s.transport ?? "stdio").toLowerCase();
        const transport: McpServerView["transport"] =
          rawTransport === "sse"
            ? "sse"
            : rawTransport === "streamable-http" || rawTransport === "http"
              ? "streamable-http"
              : "stdio";

        const rawToolList = Array.isArray(s.tools)
          ? s.tools
          : Array.isArray(s.live_tools) && s.live_tools.length > 0
            ? s.live_tools
            : Array.isArray(s.cached_tools)
              ? s.cached_tools
              : [];

        const tools = rawToolList.map((t) => {
          if (typeof t === "string") {
            return { name: t, fullName: `mcp__${id}__${t}` };
          }
          const tool = asRecord(t);
          const name = String(tool.name ?? "");
          return {
            name,
            fullName: String(tool.full_name ?? (name ? `mcp__${id}__${name}` : "")),
            description:
              typeof tool.description === "string"
                ? tool.description
                : undefined,
            tokenEstimate:
              typeof tool.token_estimate === "number"
                ? tool.token_estimate
                : undefined,
          };
        });

        const errorText =
          typeof s.last_error === "string" && s.last_error.trim()
            ? s.last_error.trim()
            : typeof s.error === "string" && s.error.trim()
              ? s.error.trim()
              : undefined;

        const inferred = legacySources.get(id);
        const configLayer =
          typeof s.layer === "string" && s.layer.trim()
            ? s.layer.trim()
            : typeof s.configLayer === "string" && s.configLayer.trim()
              ? s.configLayer.trim()
              : inferred?.layer ?? "user";
        const configPath =
          typeof s.config_path === "string" && s.config_path.trim()
            ? s.config_path.trim()
            : inferred?.configPath;

        return {
          id,
          name: String(s.name ?? id),
          brandId: typeof s.brand_id === "string" ? s.brand_id : undefined,
          status,
          enabled,
          transport,
          configLayer,
          configPath,
          shared: Boolean(s.shared ?? true),
          cachedToolCount: cachedToolCount ?? (tools.length > 0 ? tools.length : undefined),
          oauthRequired:
            typeof s.auth_required === "boolean"
              ? s.auth_required
              : typeof s.oauth_logged_in === "boolean"
                ? true
                : undefined,
          oauthAuthenticated:
            typeof s.oauth_logged_in === "boolean"
              ? s.oauth_logged_in
              : undefined,
          command: typeof s.command === "string" ? s.command : undefined,
          args: Array.isArray(s.args) ? s.args.map(String) : undefined,
          url: typeof s.url === "string" ? s.url : undefined,
          timeoutSecs:
            typeof s.timeout_secs === "number" && s.timeout_secs > 0
              ? Math.round(s.timeout_secs)
              : undefined,
          error: errorText,
          tools,
        };
      });
      return {
        servers,
        ...(typeof data.total_token_budget === "number"
          ? { totalTokenBudget: data.total_token_budget }
          : {}),
        ...(typeof data.used_token_budget === "number"
          ? { usedTokenBudget: data.used_token_budget }
          : {}),
      };
    },
    "plugins.mcp.test": async (params, caller) => {
      const startedAt = Date.now();
      const testArgs = ["test", params.id];
      if (!chatOf(caller)) {
        const wd = await getPrimaryWorkspaceDir();
        if (wd) testArgs.push("--working-dir", wd);
      }
      const res = await execRuntimeCmd("mcp", testArgs);
      if (!res.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          error: res.message,
        };
      }
      const testRes = asRecord(res.data.test_result ?? res.data);
      return {
        ok: Boolean(testRes.ok ?? true),
        toolCount:
          typeof testRes.tool_count === "number" ? testRes.tool_count : undefined,
        latencyMs:
          typeof testRes.latency_ms === "number"
            ? testRes.latency_ms
            : Date.now() - startedAt,
        error: typeof testRes.error === "string" ? testRes.error : undefined,
      };
    },
    "plugins.mcp.toggle": async (params, caller) => {
      const toggleArgs = ["toggle", params.id, params.enabled ? "on" : "off"];
      if (!chatOf(caller)) {
        const wd = await getPrimaryWorkspaceDir();
        if (wd) toggleArgs.push("--working-dir", wd);
      }
      const { message } = await requireRuntimeCmd("mcp", toggleArgs);
      const reload = await execRuntimeCmd("mcp", ["reload"]);
      const liveReloaded = reload.ok && reload.data.reloaded !== false;
      const reloadError = reload.ok
        ? undefined
        : reload.message || "Engine MCP reload failed.";
      return {
        ok: true,
        reloaded: liveReloaded,
        ...(reloadError ? { reloadError } : {}),
        message: message || undefined,
      };
    },
    "plugins.mcp.reload": async (_params, caller) => {
      await requireRuntimeCmd("mcp", ["reload"]);
      const listed = await handlers["plugins.mcp.list"](undefined, caller);
      return { ok: true, servers: listed.servers };
    },
    "plugins.mcp.add": async (params) => saveMcpServer(params, false),
    "plugins.mcp.edit": async (params) => saveMcpServer(params, true),
    "plugins.mcp.remove": async (params) => {
      const target = await mcpConfigPath(
        params.scope,
        params.workspacePath,
        params.configPath,
      );
      const config = readMcpConfig(target);
      const servers = { ...asRecord(config.mcpServers) };
      if (!Object.hasOwn(servers, params.id)) {
        return { ok: false, saved: false, message: "Connector does not exist in this config." };
      }
      delete servers[params.id];
      writeMcpConfig(target, { ...config, mcpServers: servers });
      const reload = await execRuntimeCmd("mcp", ["reload"]);
      const liveReloaded = reload.ok && reload.data.reloaded !== false;
      const reloadError = reload.ok ? undefined : (reload.message || "Engine MCP reload failed.");
      return {
        ok: true,
        saved: true,
        reloaded: liveReloaded,
        ...(reloadError ? { reloadError } : {}),
        message: liveReloaded
          ? "Connector removed and engine reloaded."
          : reload.ok
            ? "Connector removed from config. Changes take effect on the next session."
            : `Connector removed from config. Engine reload failed: ${reloadError}`,
      };
    },
    "plugins.mcp.login": async () => ({
      ok: false,
      message:
        "MCP OAuth login via runtime_command is not supported yet; run `rayu mcp login` in the terminal.",
    }),
    "plugins.mcp.logout": async () => ({
      ok: false,
      message:
        "MCP OAuth logout via runtime_command is not supported yet; run `rayu mcp logout` in the terminal.",
    }),
    "plugins.mcp.oauth": async (params, caller) => {
      if (params.action === "status") {
        const listed = await handlers["plugins.mcp.list"](undefined, caller);
        const server = listed.servers.find((s) => s.id === params.id);
        return {
          ok: true,
          authenticated: Boolean(server?.oauthAuthenticated),
        };
      }
      return {
        ok: false,
        authenticated: false,
        message: `MCP OAuth '${params.action}' via runtime_command is not supported yet.`,
      };
    },
    "plugins.skills.list": async (_params, caller) => {
      const skillsArgs: string[] = [];
      if (!chatOf(caller)) {
        const wd = await getPrimaryWorkspaceDir();
        if (wd) skillsArgs.push("list", "--working-dir", wd);
      }
      const { data } = await requireRuntimeCmd("skills", skillsArgs);
      const mapSkill = (raw: unknown, defaultScope: SkillView["scope"]): SkillView => {
        const s = asRecord(raw);
        return {
          name: String(s.name ?? "skill"),
          description: String(s.description ?? ""),
          path: String(s.path ?? ""),
          scope: (
            ["global", "project", "endorsed"].includes(String(s.scope))
              ? String(s.scope)
              : defaultScope
          ) as SkillView["scope"],
          allowedTools: Array.isArray(s.allowed_tools)
            ? s.allowed_tools.map(String)
            : undefined,
          activeInSession:
            typeof s.active === "boolean" ? s.active : undefined,
          installed: Boolean(s.installed ?? true),
          enabled: typeof s.enabled === "boolean" ? s.enabled : true,
          tokens: typeof s.tokens === "number" ? Math.max(0, Math.round(s.tokens)) : undefined,
          category: typeof s.category === "string" ? s.category : undefined,
        };
      };
      const mappedSkills = asArray(data.skills).map((s) => mapSkill(s, "project"));
      const installedNames = new Set(
        mappedSkills.map((s) => s.name.toLowerCase()),
      );
      const endorsedList = asArray(data.endorsed).map((s) =>
        mapSkill(s, "endorsed"),
      );
      const endorsedSeen = new Set(
        endorsedList.map((e) => e.name.toLowerCase()),
      );
      for (const obsidianSkill of OBSIDIAN_CONNECTORS_CATALOG) {
        if (endorsedSeen.has(obsidianSkill.name.toLowerCase())) continue;
        endorsedList.push({
          name: obsidianSkill.name,
          description: obsidianSkill.description,
          path: obsidianSkill.source,
          scope: "endorsed",
          installed: installedNames.has(obsidianSkill.name.toLowerCase()),
          enabled: true,
          category: obsidianSkill.category,
        });
      }
      return {
        skills: mappedSkills,
        endorsed: endorsedList,
      };
    },
    "plugins.skills.create": async (params, caller) => {
      const rawName = params.name.trim();
      if (/[/\\]/.test(rawName) || rawName.includes("..")) {
        throw new HarnessError(
          "invalid_request",
          "Skill name cannot contain path separators or '..'.",
        );
      }
      const slug = rawName
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "");
      if (!slug || !/[a-z0-9]/.test(slug)) {
        throw new HarnessError(
          "invalid_request",
          "Skill name must contain letters or numbers.",
        );
      }
      const scope = params.scope === "global" ? "global" : "project";
      const rayuHome =
        process.env.RAYU_HOME?.trim() || path.join(os.homedir(), ".rayu");
      const baseDir =
        scope === "global"
          ? path.join(rayuHome, "skills")
          : path.join(await workspaceRootFor(params.workspacePath), ".agents", "skills");
      const skillDir = path.join(baseDir, slug);
      const skillFile = path.join(skillDir, "SKILL.md");
      const cleanDescription = params.description.trim();
      const body =
        params.content?.trim() ||
        `# ${rawName}\n\nDescribe step-by-step instructions and verification rules for this skill.\n`;
      const markdown = `---\nname: ${slug}\ndescription: ${JSON.stringify(cleanDescription)}\n---\n\n${body}\n`;
      fs.mkdirSync(skillDir, { recursive: true });
      try {
        fs.writeFileSync(skillFile, markdown, { encoding: "utf8", flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new HarnessError("invalid_request", "A skill with this name already exists in this scope.");
        }
        throw error;
      }
      const refreshArgs: string[] = [];
      if (!chatOf(caller)) {
        const wd = params.workspacePath?.trim() || (await getPrimaryWorkspaceDir());
        if (wd) refreshArgs.push("list", "--working-dir", wd);
      }
      const reload = await execRuntimeCmd("skills", refreshArgs);
      const reloadError = reload.ok ? undefined : (reload.message || "Could not refresh engine skills list.");
      return {
        ok: true,
        saved: true,
        reloaded: reload.ok,
        ...(reloadError ? { reloadError } : {}),
        skill: {
          name: slug,
          description: cleanDescription,
          path: skillFile,
          scope,
          installed: true,
        },
      };
    },
    "plugins.skills.install": async (params, caller) => {
      const target = params.name.trim();
      const scope = params.scope === "project" ? "project" : "global";
      const workspaceDir =
        params.workspacePath?.trim() || (await getPrimaryWorkspaceDir());

      const engineArgs = ["install", target];
      if (Array.isArray(params.skills)) {
        for (const sk of params.skills) {
          if (sk.trim()) engineArgs.push("--skill", sk.trim());
        }
      }
      if (scope === "project") {
        engineArgs.push("--scope", "project");
      }
      if (workspaceDir && !chatOf(caller)) {
        engineArgs.push("--working-dir", workspaceDir);
      }

      if (!deps.skillFetchImpl) {
        const engineAttempt = await execRuntimeCmd("skills", engineArgs);
        if (engineAttempt.ok) {
          const rawInstalled = asArray(engineAttempt.data.installed_skills);
          const installedViews: SkillView[] = rawInstalled.map((raw) => {
            const rec = asRecord(raw);
            return {
              name: String(rec.name ?? target),
              description: String(rec.description ?? ""),
              path: String(rec.path ?? ""),
              scope: rec.scope === "project" ? "project" : "global",
              installed: true,
              enabled: true,
            };
          });
          return {
            ok: true,
            skill: installedViews[0],
            installed: installedViews,
            message:
              engineAttempt.message ||
              `Installed ${installedViews.length} skill(s) from ${target}.`,
          };
        }
        if (
          engineAttempt.message &&
          !isUnsupportedSkillsInstallError(engineAttempt.message) &&
          !engineAttempt.message.toLowerCase().includes("not connected") &&
          !engineAttempt.message.toLowerCase().includes("unavailable")
        ) {
          return {
            ok: false,
            message: engineAttempt.message,
          };
        }
      }

      try {
        const outcome = await installSkillsFromSource({
          source: target,
          skills: params.skills,
          scope,
          workspaceDir,
          fetchImpl: deps.skillFetchImpl,
        });
        const reloadArgs = workspaceDir
          ? ["reload", "--working-dir", workspaceDir]
          : ["reload"];
        await execRuntimeCmd("skills", reloadArgs);
        const installedViews: SkillView[] = outcome.installed.map((rec) => ({
          name: rec.name,
          description: rec.description,
          path: rec.path,
          scope: rec.scope,
          installed: true,
          enabled: true,
        }));
        return {
          ok: true,
          skill: installedViews[0],
          installed: installedViews,
          message: `Installed ${installedViews.length} skill${installedViews.length === 1 ? "" : "s"} from ${outcome.source}.`,
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : `Failed to install skill '${target}'.`,
        };
      }
    },
    "plugins.skills.reload": async (_params, caller) => {
      const listed = await handlers["plugins.skills.list"](undefined, caller);
      return { ok: true, skills: listed.skills };
    },
    "plugins.skills.toggle": async (params) => {
      const { message } = await requireRuntimeCmd("skills", [
        params.enabled ? "enable" : "disable",
        params.name,
      ]);
      return {
        ok: true,
        enabled: params.enabled,
        message: message || undefined,
      };
    },
    "plugins.skills.run": async () => ({
      ok: false,
      message:
        "Running skills via runtime_command is not supported yet; invoke the skill from chat.",
    }),
    "plugins.memory.status": async (_params, caller): Promise<MemoryStatusView> => {
      const memoryArgs = ["list"];
      if (!chatOf(caller)) {
        const wd = await getPrimaryWorkspaceDir();
        if (wd) memoryArgs.push("--working-dir", wd);
      }
      let data: Record<string, unknown>;
      try {
        ({ data } = await requireRuntimeCmd("memory", memoryArgs));
      } catch {
        ({ data } = await requireRuntimeCmd("memory", ["status"]));
      }
      const rawFacts = asArray(data.graph_entries ?? data.facts);
      const facts: MemoryFactView[] = rawFacts.map((raw, idx) => {
        const f = asRecord(raw);
        return {
          id: String(f.id ?? `mem_${idx}`),
          content: String(f.content ?? ""),
          scope: f.scope === "global" ? "global" : "project",
          category: typeof f.category === "string" ? f.category : undefined,
          source: typeof f.source === "string" ? f.source : undefined,
          tokens: typeof f.tokens === "number" ? Math.max(0, Math.round(f.tokens)) : undefined,
          tags: asArray(f.tags).map(String),
          confidence:
            typeof f.confidence === "number" ? f.confidence : undefined,
          updatedAtMs: parseTimestampMs(f.updated_at_ms ?? f.updated_at),
          relatedIds: Array.isArray(f.related_ids)
            ? f.related_ids.map(String)
            : undefined,
        };
      });
      const instructionFiles: MemoryInstructionFileView[] = asArray(
        data.instruction_files,
      ).map((raw, idx) => {
        const f = asRecord(raw);
        return {
          name: String(f.name ?? `instructions_${idx}.md`),
          path: String(f.path ?? ""),
          scope: f.scope === "global" ? "global" : "project",
          bytes: typeof f.bytes === "number" ? Math.max(0, Math.round(f.bytes)) : 0,
          tokens: typeof f.tokens === "number" ? Math.max(0, Math.round(f.tokens)) : 0,
          modifiedMs:
            typeof f.modified_ms === "number" ? f.modified_ms : undefined,
          preview: typeof f.preview === "string" ? f.preview : undefined,
        };
      });
      return {
        enabled: Boolean(data.enabled ?? true),
        persistInjections: Boolean(data.persist_injections ?? true),
        pipelineActive: Boolean(data.pipeline_active ?? false),
        jevProvider:
          typeof data.jev_provider === "boolean" ? data.jev_provider : undefined,
        totalCount:
          typeof data.graph_count === "number"
            ? data.graph_count
            : typeof data.total_count === "number"
              ? data.total_count
              : facts.length,
        facts,
        ...(instructionFiles.length > 0 ? { instructionFiles } : {}),
      };
    },
    "plugins.memory.toggle": async (params) => {
      await requireRuntimeCmd("memory", [params.enabled ? "on" : "off"]);
      return { ok: true, enabled: params.enabled };
    },
    "plugins.memory.extract": async (params, caller) => {
      const targetSessionId = params?.sessionId?.trim() || chatOf(caller);
      if (!targetSessionId) {
        throw new HarnessError(
          "invalid_request",
          "Open an active session before running memory extraction.",
        );
      }
      const { data, message } = await requireRuntimeCmd(
        "memory",
        ["extract"],
        targetSessionId,
      );
      return {
        ok: true,
        scheduled: Boolean(data.scheduled ?? true),
        ...(typeof data.extracted_count === "number"
          ? { extractedCount: data.extracted_count }
          : {}),
        message: message || "Memory extraction scheduled in background.",
      };
    },
    "plugins.memory.remember": async () => {
      throw new HarnessError(
        "invalid_request",
        "Saving memory facts via runtime_command is not supported yet.",
      );
    },
    "plugins.memory.recall": async (params, caller) => {
      const status = await handlers["plugins.memory.status"](undefined, caller);
      let facts = status.facts;
      if (params?.scope && params.scope !== "all") {
        facts = facts.filter((f) => f.scope === params.scope);
      }
      if (params?.tag) {
        facts = facts.filter((f) => f.tags.includes(params.tag!));
      }
      if (params?.query) {
        const q = params.query.toLowerCase();
        facts = facts.filter((f) => f.content.toLowerCase().includes(q));
      }
      return { facts };
    },
    "plugins.memory.search": async (params, caller) =>
      handlers["plugins.memory.recall"](params, caller),
    "plugins.memory.forget": async () => ({
      ok: false,
      message: "Deleting memory facts via runtime_command is not supported yet.",
    }),
    "plugins.memory.tag": async () => ({
      ok: false,
      message: "Tagging memory facts via runtime_command is not supported yet.",
    }),
    "plugins.memory.link": async () => ({
      ok: false,
      message: "Linking memory facts via runtime_command is not supported yet.",
    }),
    "plugins.workspace.status": async (): Promise<WorkspaceIntegrationsView> => ({
      available: false,
      gmail: {
        connected: false,
        actionCount: 0,
      },
      calendar: {
        connected: false,
        calendarCount: 0,
        actionCount: 0,
      },
      browser: {
        detectedBrowsers: [],
        handoffActive: false,
        actionCount: 0,
      },
      companion: {
        running: false,
        keepAwake: false,
      },
    }),
    "plugins.workspace.trigger": async (params) => ({
      ok: false,
      message: `Workspace integration action '${params.integration}:${params.action}' is not exposed via runtime_command.`,
    }),

    // -------------------------------------------------------------------------
    // 8. Changes & PR Guardrail
    // -------------------------------------------------------------------------
    "changes.status": async (params, caller) => {
      const sessionId = params?.sessionId ?? chatOf(caller);
      const gitStatus = await deps.gitBridge.getStatus({
        sessionId,
        scope: params?.scope,
      });

      if (!sessionId) {
        return gitStatus;
      }

      const snapshot = await resolveEngineSnapshot(sessionId);
      if (!snapshot || snapshot.files.length === 0) {
        return gitStatus;
      }

      const gitByPath = new Map<string, ChangedFileView>();
      for (const gf of gitStatus.files) {
        gitByPath.set(gf.path, gf);
      }

      const toChangedStatus = (kind: FileChangeKind): ChangedFileStatus => {
        if (kind === "created") return "added";
        if (kind === "deleted") return "deleted";
        if (kind === "renamed") return "renamed";
        return "modified";
      };

      const toReviewDecision = (status: FileChangeStatus): FileReviewDecision => {
        if (status === "kept") return "accepted";
        if (status === "undone") return "rejected";
        return "pending";
      };

      if (params?.scope === "session") {
        const files: ChangedFileView[] = snapshot.files.map((entry) => {
          const matchedGit =
            gitByPath.get(entry.displayPath) ?? gitByPath.get(entry.path);
          return {
            path: entry.displayPath,
            status: toChangedStatus(entry.kind),
            staged: matchedGit?.staged ?? false,
            additions: entry.additions,
            deletions: entry.deletions,
            ownerBadge: matchedGit?.ownerBadge ?? "agent",
            decision: toReviewDecision(entry.status),
            fromSession: true,
            ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
          };
        });
        return {
          ...gitStatus,
          files,
          totalAdditions: files.reduce((acc, f) => acc + f.additions, 0),
          totalDeletions: files.reduce((acc, f) => acc + f.deletions, 0),
          stagedCount: files.filter((f) => f.staged).length,
        };
      }

      const seen = new Set<string>();
      const mergedFiles = gitStatus.files.map((gf) => {
        const matched = snapshot.files.find(
          (entry) => entry.displayPath === gf.path || entry.path === gf.path,
        );
        if (!matched) return gf;
        seen.add(matched.path);
        return {
          ...gf,
          fromSession: true,
          decision: toReviewDecision(matched.status),
        };
      });

      for (const entry of snapshot.files) {
        if (seen.has(entry.path)) continue;
        mergedFiles.push({
          path: entry.displayPath,
          status: toChangedStatus(entry.kind),
          staged: false,
          additions: entry.additions,
          deletions: entry.deletions,
          ownerBadge: "agent",
          decision: toReviewDecision(entry.status),
          fromSession: true,
          ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
        });
      }

      return {
        ...gitStatus,
        files: mergedFiles,
        totalAdditions: mergedFiles.reduce((acc, f) => acc + f.additions, 0),
        totalDeletions: mergedFiles.reduce((acc, f) => acc + f.deletions, 0),
        stagedCount: mergedFiles.filter((f) => f.staged).length,
      };
    },
    "changes.getSessionSummary": async (params, caller) => {
      const sessionId = params?.sessionId ?? chatOf(caller);
      if (!sessionId) {
        return emptyFileChangesSnapshot("");
      }

      const engineSnapshot = await resolveEngineSnapshot(sessionId);
      if (engineSnapshot) {
        return engineSnapshot;
      }

      const fallbackStatus = await deps.gitBridge
        .getStatus({ sessionId, scope: "session" })
        .catch(() => null);
      if (!fallbackStatus) {
        return emptyFileChangesSnapshot(sessionId);
      }

      const sessionFiles = fallbackStatus.files.filter((f) => f.fromSession);
      const mappedFiles: FileChangeEntryView[] = sessionFiles.map((f) => ({
        path: f.path,
        displayPath: f.path,
        ...(f.oldPath ? { oldPath: f.oldPath } : {}),
        kind:
          f.status === "added" || f.status === "untracked"
            ? "created"
            : f.status === "deleted"
              ? "deleted"
              : f.status === "renamed"
                ? "renamed"
                : "modified",
        status:
          f.decision === "accepted"
            ? "kept"
            : f.decision === "rejected"
              ? "undone"
              : "pending",
        additions: f.additions,
        deletions: f.deletions,
        changedInLatestTurn: true,
        turnId: 1,
        editCount: 1,
        isBinary: false,
        undoable: false,
        canRedo: false,
        previewHunks: [],
        previewTruncated: false,
        updatedAtMs: Date.now(),
      }));

      return {
        sessionId,
        latestTurnId: mappedFiles.length > 0 ? 1 : 0,
        totalPendingFiles: mappedFiles.filter((f) => f.status === "pending").length,
        totalAdditions: mappedFiles.reduce((acc, f) => acc + f.additions, 0),
        totalDeletions: mappedFiles.reduce((acc, f) => acc + f.deletions, 0),
        files: mappedFiles,
      };
    },
    "changes.diff": async (params) => {
      const sessionId = params.sessionId;
      if (params.scope === "session" && sessionId) {
        const engineDiff = await tryEngineFileChangeDiff(sessionId, params.path);
        if (engineDiff) {
          return engineDiff;
        }
      }
      try {
        const workingDir = sessionId
          ? (deps.sessionHub.getSessionWorkingDirForSession?.(sessionId) ??
            deps.sessionHub.getSessionWorkingDir?.(sessionId))
          : undefined;
        if (
          sessionId &&
          (deps.sessionHub.getSessionWorkingDirForSession ||
            deps.sessionHub.getSessionWorkingDir) &&
          !workingDir
        ) {
          throw new HarnessError("invalid_request", "Could not resolve the session worktree for this diff.");
        }
        const gitDiff = await deps.gitBridge.getDiff({
          path: params.path,
          workingDir: workingDir || undefined,
          sessionId,
          scope: params.scope,
        });
        if (
          sessionId &&
          !gitDiff.unifiedDiff.trim() &&
          !gitDiff.originalContent &&
          !gitDiff.modifiedContent
        ) {
          const engineDiff = await tryEngineFileChangeDiff(sessionId, params.path);
          if (engineDiff) {
            return engineDiff;
          }
        }
        return gitDiff;
      } catch (err) {
        if (sessionId) {
          const engineDiff = await tryEngineFileChangeDiff(sessionId, params.path);
          if (engineDiff) {
            return engineDiff;
          }
        }
        throw err;
      }
    },
    "changes.stage": async (params) => deps.gitBridge.stage(params.paths),
    "changes.unstage": async (params) => deps.gitBridge.unstage(params.paths),
    "changes.keep": async (params) =>
      runReviewAction(params.sessionId, "keep", { path: params.path }),
    "changes.undo": async (params) =>
      runReviewAction(params.sessionId, "undo", params),
    "changes.redo": async (params) =>
      runReviewAction(params.sessionId, "redo", params),
    "changes.keepAll": async (params) =>
      runReviewAction(params?.sessionId, "keep_all"),
    "changes.undoAll": async (params) =>
      runReviewAction(params?.sessionId, "undo_all", params),
    "changes.redoAll": async (params) =>
      runReviewAction(params?.sessionId, "redo_all", params),
    "changes.commit": async (params) => deps.gitBridge.commit(params.message),
    "changes.createPr": async (params) => deps.gitBridge.createPr(params),

    // -------------------------------------------------------------------------
    // 9. Remote (Telegram, Cloud, SSH, WS Gateway)
    // -------------------------------------------------------------------------
    "remote.telegram.status": async (): Promise<TelegramStatusView> => {
      const daemonOnline = deps.bridgeManager.getStatus().state === "connected";
      if (!daemonOnline) {
        // Keep any unexpired pendingTelegramPairing intact across transient
        // daemon disconnects so QR metadata recovers when the daemon returns.
        if (
          pendingTelegramPairing?.pairingExpiresAtMs &&
          pendingTelegramPairing.pairingExpiresAtMs <= Date.now()
        ) {
          pendingTelegramPairing = null;
        }
        throw new HarnessError(
          "disconnected",
          "Start the local Rayu daemon to manage Telegram remote.",
        );
      }
      const [statusRes, approvalsRes] = await Promise.all([
        requireRuntimeCmd("telegram", ["status"]),
        requireRuntimeCmd("telegram", ["approvals"]),
      ]);
      const data = statusRes.data;
      const approvalsData = approvalsRes.data;
      const approvals = mapTelegramApprovals(
        approvalsData.approvals ?? data.approvals,
      );
      const linked = Boolean(data.linked ?? data.connected ?? false);
      const configured = Boolean(data.configured ?? linked);
      const expired = Boolean(data.expired ?? false);
      const generation =
        typeof data.generation === "string" ? data.generation : undefined;

      if (
        linked ||
        !configured ||
        expired ||
        (pendingTelegramPairing?.generation &&
          generation &&
          pendingTelegramPairing.generation !== generation)
      ) {
        pendingTelegramPairing = null;
      }

      const activePairing = pendingTelegramPairing;
      const chatIdRaw = data.owner_chat_id ?? data.chat_id;
      const pendingUntilRaw = data.pending_until;
      const rawUsername =
        typeof data.username === "string"
          ? data.username
          : typeof data.bot_handle === "string"
            ? data.bot_handle
            : activePairing?.username;
      const cleanHandle = rawUsername?.trim().replace(/^@+/, "");
      const mode: "hosted" | "botfather" | undefined =
        data.mode === "hosted" || data.mode === "botfather"
          ? data.mode
          : activePairing?.mode;

      let eligibleSessions:
        | Array<{
            id: string;
            title: string;
            cwd: string;
            attached: boolean;
            status: string;
            product?: "cli" | "desktop" | "vscode" | null;
            updatedAt?: number;
          }>
        | undefined;
      if (linked) {
        try {
          const sessionsRes = await requireRuntimeCmd("telegram", ["sessions"]);
          const rawSessions = Array.isArray(sessionsRes.data.sessions)
            ? sessionsRes.data.sessions
            : [];
          const mapped = rawSessions
            .map((item) => {
              const rec = asRecord(item);
              const id = typeof rec.id === "string" ? rec.id.trim() : "";
              if (!id) return null;
              const product: "cli" | "desktop" | "vscode" | null =
                rec.product === "cli" ||
                rec.product === "desktop" ||
                rec.product === "vscode"
                  ? rec.product
                  : null;
              return {
                id,
                title:
                  typeof rec.title === "string" && rec.title.trim()
                    ? rec.title.trim()
                    : id,
                cwd: typeof rec.cwd === "string" ? rec.cwd : "",
                attached: Boolean(rec.attached),
                status: typeof rec.status === "string" ? rec.status : "idle",
                product,
                updatedAt:
                  typeof rec.updated_at === "number"
                    ? rec.updated_at
                    : undefined,
              };
            })
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
          if (mapped.length > 0) {
            eligibleSessions = mapped;
          }
        } catch {
          // Legacy daemons without `telegram sessions` fall back to sessions.list.
        }
      }

      const lastError =
        typeof data.last_error === "string" && data.last_error.trim()
          ? data.last_error.trim()
          : null;

      return {
        linked,
        configured,
        statusLabel:
          typeof data.status === "string"
            ? data.status
            : linked
              ? "Linked"
              : "Disconnected",
        generation,
        expired,
        activeAccount:
          typeof data.active_account === "boolean"
            ? data.active_account
            : undefined,
        mode,
        botHandle: cleanHandle ? `@${cleanHandle}` : undefined,
        chatId:
          chatIdRaw !== undefined && chatIdRaw !== null
            ? String(chatIdRaw)
            : undefined,
        boundSessionId:
          typeof data.selected_session === "string" &&
          data.selected_session.trim().length > 0
            ? data.selected_session.trim()
            : undefined,
        authPath:
          typeof data.auth_path === "string" && data.auth_path.trim().length > 0
            ? data.auth_path.trim()
            : "~/.rayu/telegram-remote.json",
        daemonOnline: true,
        remoteUninstallEnabled: Boolean(data.uninstall_enabled ?? false),
        pairingUrl:
          typeof data.pairing_url === "string"
            ? data.pairing_url
            : activePairing?.pairingUrl,
        pairingCode:
          typeof data.pairing_code === "string"
            ? data.pairing_code
            : activePairing?.pairingCode,
        pairingExpiresAtMs:
          pendingUntilRaw !== undefined && pendingUntilRaw !== null
            ? parseTimestampMs(pendingUntilRaw)
            : activePairing?.pairingExpiresAtMs ??
              (typeof data.ttl_secs === "number"
                ? Date.now() + data.ttl_secs * 1000
                : undefined),
        qrSize:
          typeof data.qr_size === "number"
            ? data.qr_size
            : activePairing?.qrSize ?? null,
        qrPath:
          typeof data.qr_path === "string"
            ? data.qr_path
            : activePairing?.qrPath ?? null,
        daemonError: null,
        lastError,
        bridgeRunning:
          typeof data.bridge_running === "boolean"
            ? data.bridge_running
            : undefined,
        bridgeWarning: deriveTelegramHealthWarning({
          linked,
          configured,
          bridgeRunning:
            typeof data.bridge_running === "boolean"
              ? data.bridge_running
              : undefined,
          bridgeWarning:
            typeof data.bridge_warning === "string" && data.bridge_warning.trim()
              ? data.bridge_warning.trim()
              : null,
          lastError,
          drivingSession:
            typeof data.selected_session === "string" &&
            data.selected_session.trim().length > 0
              ? data.selected_session.trim()
              : null,
          statusLabel: typeof data.status === "string" ? data.status : null,
        }),
        approvals,
        ...(eligibleSessions ? { eligibleSessions } : {}),
      };
    },
    "remote.telegram.linkHosted": async (params) => {
      const args = params?.replaceExisting
        ? ["link_hosted", "replace"]
        : ["link_hosted"];
      const { data } = await requireRuntimeCmd("telegram", args);
      const pairingUrl =
        typeof data.pairing_url === "string" ? data.pairing_url : "";
      const pairingCode =
        typeof data.pairing_code === "string" ? data.pairing_code : undefined;
      const username =
        typeof data.username === "string" ? data.username : undefined;
      const qrSize = typeof data.qr_size === "number" ? data.qr_size : null;
      const qrPath = typeof data.qr_path === "string" ? data.qr_path : null;
      const pairingExpiresAtMs =
        data.pending_until !== undefined && data.pending_until !== null
          ? parseTimestampMs(data.pending_until)
          : undefined;
      if (pairingUrl) {
        pendingTelegramPairing = {
          generation:
            typeof data.generation === "string" ? data.generation : null,
          mode: "hosted",
          username,
          pairingUrl,
          pairingCode,
          qrSize,
          qrPath,
          pairingExpiresAtMs,
        };
      }
      const status = await handlers["remote.telegram.status"](undefined);
      return {
        ...status,
        mode: "hosted",
        botHandle: username
          ? `@${username.replace(/^@+/, "")}`
          : status.botHandle,
        pairingUrl: pairingUrl || status.pairingUrl,
        pairingCode: pairingCode ?? status.pairingCode,
        qrSize: qrSize ?? status.qrSize,
        qrPath: qrPath ?? status.qrPath,
        pairingExpiresAtMs: pairingExpiresAtMs ?? status.pairingExpiresAtMs,
      };
    },
    "remote.telegram.linkBotfather": async (params) => {
      const args = ["link_botfather", params.botToken.trim()];
      if (params.allowedChatId?.trim()) {
        args.push(params.allowedChatId.trim());
      }
      if (params.replaceExisting) {
        args.push("replace");
      }
      const { data } = await requireRuntimeCmd("telegram", args);
      const linked = Boolean(data.linked);
      const pairingUrl =
        typeof data.pairing_url === "string" ? data.pairing_url : "";
      const pairingCode =
        typeof data.pairing_code === "string" ? data.pairing_code : undefined;
      const username =
        typeof data.username === "string" ? data.username : undefined;
      const qrSize = typeof data.qr_size === "number" ? data.qr_size : null;
      const qrPath = typeof data.qr_path === "string" ? data.qr_path : null;
      const pairingExpiresAtMs =
        data.pending_until !== undefined && data.pending_until !== null
          ? parseTimestampMs(data.pending_until)
          : undefined;
      if (!linked && pairingUrl) {
        pendingTelegramPairing = {
          generation:
            typeof data.generation === "string" ? data.generation : null,
          mode: "botfather",
          username,
          pairingUrl,
          pairingCode,
          qrSize,
          qrPath,
          pairingExpiresAtMs,
        };
      } else {
        pendingTelegramPairing = null;
      }
      const status = await handlers["remote.telegram.status"](undefined);
      return {
        ...status,
        linked: linked || status.linked,
        mode: "botfather",
        botHandle: username
          ? `@${username.replace(/^@+/, "")}`
          : status.botHandle,
        pairingUrl: pairingUrl || status.pairingUrl,
        pairingCode: pairingCode ?? status.pairingCode,
        qrSize: qrSize ?? status.qrSize,
        qrPath: qrPath ?? status.qrPath,
        pairingExpiresAtMs: pairingExpiresAtMs ?? status.pairingExpiresAtMs,
      };
    },
    "remote.telegram.disconnect": async (params) => {
      const args = params?.localOnly
        ? ["disconnect", "local_only"]
        : ["disconnect"];
      const { message } = await requireRuntimeCmd("telegram", args);
      pendingTelegramPairing = null;
      return { ok: true, message: message || undefined };
    },
    "remote.telegram.testPing": async () => {
      const { data, message } = await requireRuntimeCmd("telegram", ["ping"]);
      const rawUser =
        typeof data.username === "string" ? data.username.trim() : "";
      return {
        ok: data.ok !== false,
        target: rawUser ? `@${rawUser.replace(/^@+/, "")}` : undefined,
        chatId:
          data.chat_id !== undefined && data.chat_id !== null
            ? String(data.chat_id)
            : undefined,
        message: message || undefined,
      };
    },
    "remote.telegram.driveSession": async (params) => {
      const { message } = await requireRuntimeCmd("telegram", [
        "select_session",
        params.sessionId.trim(),
      ]);
      return { ok: true, message: message || undefined };
    },
    "remote.telegram.uninstallToggle": async (params) => {
      const { data } = await requireRuntimeCmd("telegram", [
        "uninstall",
        params.enabled ? "enable" : "disable",
      ]);
      return {
        ok: true,
        enabled:
          typeof data.enabled === "boolean" ? data.enabled : params.enabled,
      };
    },
    "remote.telegram.approvals": async () => {
      const { data } = await requireRuntimeCmd("telegram", ["approvals"]);
      return { approvals: mapTelegramApprovals(data.approvals) };
    },
    "remote.telegram.decide": async (params) => {
      const { message } = await requireRuntimeCmd("telegram", [
        "decide",
        params.id,
        params.decision,
      ]);
      return { ok: true, message: message || undefined };
    },
    "remote.infra.status": async (): Promise<RemoteInfraStatusView> => {
      const { data } = await requireRuntimeCmd("remote", ["status"]);
      const gw = asRecord(data.gateway ?? data);
      const gateway: GatewayStatusView = {
        enabled: Boolean(gw.enabled ?? false),
        bindAddr: typeof gw.bind_addr === "string" ? gw.bind_addr : "127.0.0.1",
        port: typeof gw.port === "number" ? gw.port : 7643,
        dialAddress:
          typeof gw.dial_address === "string"
            ? gw.dial_address
            : "ws://127.0.0.1:7643",
        restartRequired:
          typeof gw.restart_required === "boolean"
            ? gw.restart_required
            : undefined,
        devices: asArray(gw.devices).map((d, idx) => {
          const dev = asRecord(d);
          const rawLastSeen = dev.last_seen_at_ms ?? dev.last_seen;
          return {
            id: String(dev.id ?? `dev_${idx}`),
            name: String(dev.name ?? `Mobile Device ${idx + 1}`),
            pairedAtMs: parseTimestampMs(dev.paired_at_ms ?? dev.paired_at),
            lastSeenAtMs:
              rawLastSeen !== undefined && rawLastSeen !== null
                ? parseTimestampMs(rawLastSeen)
                : undefined,
          };
        }),
      };
      return {
        gateway,
        sessions: asArray(data.sessions).map((s, idx) => {
          const sess = asRecord(s);
          return {
            id: String(sess.id ?? `rem_${idx}`),
            kind: sess.kind === "ssh" ? "ssh" : "cloud",
            label: String(sess.label ?? `Remote Session ${idx + 1}`),
            host: typeof sess.host === "string" ? sess.host : undefined,
            status: (
              ["running", "idle", "stopped"].includes(String(sess.status))
                ? String(sess.status)
                : "idle"
            ) as "running" | "idle" | "stopped",
            workingDir:
              typeof sess.working_dir === "string" ? sess.working_dir : undefined,
          };
        }),
        cloudConfigured: Boolean(data.cloud_configured ?? false),
        sshHosts: asArray(data.ssh_hosts).map(String),
      };
    },
    "remote.gateway.toggle": async (params) => {
      // Rust `remote` expects `"on"` / `"off"` (NOT `"enable"` / `"disable"`)
      const { data } = await requireRuntimeCmd("remote", [
        params.enabled ? "on" : "off",
      ]);
      const infra = await handlers["remote.infra.status"](undefined);
      return {
        ...infra.gateway,
        enabled:
          typeof data.enabled === "boolean" ? data.enabled : params.enabled,
        restartRequired:
          typeof data.restart_required === "boolean"
            ? data.restart_required
            : infra.gateway.restartRequired,
      };
    },
    "remote.gateway.pair": async () => {
      const { data } = await requireRuntimeCmd("remote", ["pair"]);
      const infra = await handlers["remote.infra.status"](undefined);
      const code = String(data.code ?? "");
      const dialAddress = String(
        data.dial_address ?? infra.gateway.dialAddress ?? "ws://127.0.0.1:7643",
      );
      const uri = String(
        data.uri ?? `rayu://pair?addr=${encodeURIComponent(dialAddress)}&code=${code}`,
      );
      const expiresInSecs =
        typeof data.expires_in_seconds === "number"
          ? data.expires_in_seconds
          : 300;
      return {
        ...infra.gateway,
        pairingQr: {
          uri,
          code,
          dialAddress,
          expiresAtMs: Date.now() + expiresInSecs * 1000,
        },
      };
    },
    "remote.gateway.revoke": async (params) => {
      const { message } = await requireRuntimeCmd("remote", [
        "revoke",
        params.deviceId,
      ]);
      return { ok: true, message: message || undefined };
    },
    "remote.cloud.moveToCloud": async () => ({
      ok: false,
      message: "Moving sessions to Rayu Cloud via runtime_command is not supported yet.",
    }),
    "remote.cloud.returnLocal": async () => ({
      ok: false,
      message: "Returning cloud sessions to local via runtime_command is not supported yet.",
    }),
    "remote.cloud.attach": async () => ({
      ok: false,
      message: "Attaching cloud sessions via runtime_command is not supported yet.",
    }),
    "remote.cloud.syncEnv": async () => ({
      ok: false,
      message: "Cloud environment sync via runtime_command is not supported yet.",
    }),

    // -------------------------------------------------------------------------
    // 10. Settings
    // -------------------------------------------------------------------------
    "settings.account.get": async (): Promise<AccountStatusView> => {
      if (deps.authManager) {
        return deps.authManager.getAccountStatus(false);
      }

      const { data } = await requireRuntimeCmd("subscription", ["status"]);
      const credits = asRecord(data.credits);
      const user = asRecord(data.user);
      const signedIn = Boolean(
        data.configured ?? data.signed_in ?? data.signedIn ?? false,
      );
      const planCode =
        typeof credits.plan === "string" ? credits.plan : undefined;
      const planName =
        typeof credits.plan_name === "string"
          ? credits.plan_name
          : typeof credits.plan === "string"
            ? credits.plan
            : typeof data.plan_name === "string"
              ? data.plan_name
              : undefined;
      const creditsPerPeriod =
        typeof credits.credits_per_period === "number"
          ? credits.credits_per_period
          : undefined;
      const usedCredits =
        typeof credits.used_credits === "number"
          ? credits.used_credits
          : undefined;
      const creditsRemaining =
        typeof credits.remaining_credits === "number"
          ? credits.remaining_credits
          : typeof data.credits_remaining === "number"
            ? data.credits_remaining
            : undefined;
      const topUpBalance =
        typeof credits.topup_balance === "number"
          ? credits.topup_balance
          : typeof data.top_up_balance === "number"
            ? data.top_up_balance
            : undefined;
      const topUpEnabled =
        typeof credits.top_up_enabled === "boolean"
          ? credits.top_up_enabled
          : undefined;
      const resetSeconds =
        typeof credits.reset_seconds === "number"
          ? credits.reset_seconds
          : undefined;
      const periodEnd =
        typeof credits.period_end === "string" ? credits.period_end : undefined;

      const windows: AccountStatusView["windows"] = [];
      const creditsPer5h =
        typeof credits.credits_per_5h === "number"
          ? credits.credits_per_5h
          : undefined;
      const windowUsed =
        typeof credits.window_used_credits === "number"
          ? credits.window_used_credits
          : 0;
      const windowResetSecs =
        typeof credits.window_reset_seconds === "number"
          ? credits.window_reset_seconds
          : undefined;
      if (creditsPer5h !== undefined && creditsPer5h > 0) {
        const usedPct = Math.min(
          100,
          Math.max(0, Math.round((windowUsed / creditsPer5h) * 100)),
        );
        windows.push({
          label: "5h session window",
          remainingPercent: Math.max(0, 100 - usedPct),
          usedPercent: usedPct,
          resetCountdown:
            windowResetSecs !== undefined && windowResetSecs > 0
              ? formatCountdown(windowResetSecs)
              : undefined,
        });
      }

      const creditsPerWeek =
        typeof credits.credits_per_week === "number"
          ? credits.credits_per_week
          : undefined;
      const weekUsed =
        typeof credits.week_used_credits === "number"
          ? credits.week_used_credits
          : 0;
      const weekResetSecs =
        typeof credits.week_reset_seconds === "number"
          ? credits.week_reset_seconds
          : undefined;
      if (creditsPerWeek !== undefined && creditsPerWeek > 0) {
        const usedPct = Math.min(
          100,
          Math.max(0, Math.round((weekUsed / creditsPerWeek) * 100)),
        );
        windows.push({
          label: "Weekly limit",
          remainingPercent: Math.max(0, 100 - usedPct),
          usedPercent: usedPct,
          resetCountdown:
            weekResetSecs !== undefined && weekResetSecs > 0
              ? formatCountdown(weekResetSecs)
              : undefined,
        });
      }

      if (creditsPerPeriod !== undefined && creditsPerPeriod > 0) {
        const usedPct = Math.min(
          100,
          Math.max(
            0,
            Math.round(((usedCredits ?? 0) / creditsPerPeriod) * 100),
          ),
        );
        const remPct = Math.min(100, Math.max(0, 100 - usedPct));
        windows.push({
          label: "Period credits",
          remainingPercent: remPct,
          usedPercent: usedPct,
          resetsAt: periodEnd,
          resetCountdown:
            resetSeconds !== undefined ? formatCountdown(resetSeconds) : undefined,
        });
      }

      const rawAuthMethod =
        typeof data.auth_method === "string" ? data.auth_method : undefined;
      const authMethod: AccountStatusView["authMethod"] =
        rawAuthMethod === "oauth"
          ? "oauth"
          : rawAuthMethod === "api_key" || rawAuthMethod === "apiKey"
            ? "apiKey"
            : signedIn
              ? "oauth"
              : "none";

      return {
        signedIn,
        authMethod,
        signingIn: false,
        pendingAuthUrl: null,
        pendingMode: null,
        webBase: getRayuWebBase(),
        error: null,
        displayName:
          typeof user.display_name === "string"
            ? user.display_name
            : typeof data.display_name === "string"
              ? data.display_name
              : undefined,
        email:
          typeof user.email === "string"
            ? user.email
            : typeof data.email === "string"
              ? data.email
              : undefined,
        avatarUrl:
          typeof user.avatar_url === "string" ? user.avatar_url : undefined,
        planName,
        creditsRemaining,
        creditsPerPeriod,
        usedCredits,
        topUpBalance,
        topUpEnabled,
        resetSeconds,
        periodEnd,
        bypassPacing: deps.getGlobalState<boolean>(
          "rayucode.account.bypassPacing",
          false,
        ),
        windows,
        planLadder: buildRayuPlanLadder(signedIn, planCode, planName),
      };
    },
    "settings.account.refresh": async () => {
      if (deps.authManager) {
        return deps.authManager.getAccountStatus(true);
      }
      return handlers["settings.account.get"](undefined);
    },
    "settings.account.getModelAccessDetail": async (params) => {
      if (deps.authManager?.getModelAccessDetail) {
        return deps.authManager.getModelAccessDetail(params.modelCode);
      }
      throw new HarnessError(
        "internal",
        "Host authentication manager is not configured for model access lookup.",
      );
    },
    "settings.account.acceptModelPolicy": async (params) => {
      if (deps.authManager?.acceptModelPolicy) {
        const detail = await deps.authManager.acceptModelPolicy(params);
        await deps.sessionHub.notifyDaemonAuthChanged?.("rayu").catch(() => {});
        return detail;
      }
      throw new HarnessError(
        "internal",
        "Host authentication manager is not configured for policy acceptance.",
      );
    },
    "settings.account.cancelModelAccessRequest": async (params) => {
      if (deps.authManager?.cancelModelAccessRequest) {
        const detail = await deps.authManager.cancelModelAccessRequest(
          params.modelCode,
        );
        await deps.sessionHub.notifyDaemonAuthChanged?.("rayu").catch(() => {});
        return detail;
      }
      throw new HarnessError(
        "internal",
        "Host authentication manager is not configured for cancelling access requests.",
      );
    },
    "settings.account.signInBrowser": async (params) => {
      if (deps.authManager) {
        const res = await deps.authManager.startBrowserSignIn(
          params?.mode ?? "vscode",
        );
        await deps.editorBridge.openExternal(res.authUrl);
        return {
          ok: res.ok,
          authUrl: res.authUrl,
          state: res.state,
        };
      }
      const fallbackState = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
      const authUrl = buildVscodeLoginUrl(getRayuWebBase(), fallbackState);
      await deps.editorBridge.openExternal(authUrl);
      const state = await handlers["settings.account.get"](undefined);
      return {
        ok: true,
        authUrl,
        state,
      };
    },
    "settings.account.cancelSignIn": async () => {
      if (deps.authManager) {
        return deps.authManager.cancelSignIn();
      }
      return handlers["settings.account.get"](undefined);
    },
    "settings.account.signInApiKey": async (params) => {
      if (deps.authManager) {
        return deps.authManager.signInWithApiKey(params.apiKey);
      }
      const client = await deps.sessionHub.getClient();
      await client.setApiKey("rayu", params.apiKey);
      await deps.sessionHub.notifyDaemonAuthChanged?.("rayu").catch(() => {});
      return handlers["settings.account.get"](undefined);
    },
    "settings.account.completeCallback": async (params) => {
      if (deps.authManager) {
        return deps.authManager.completeManualCallback(params.callbackUrl);
      }
      throw new HarnessError(
        "internal",
        "Host authentication manager is not configured for callback redemption.",
      );
    },
    "settings.account.signOut": async () => {
      if (deps.authManager) {
        return deps.authManager.signOut();
      }
      await requireRuntimeCmd("logout", ["rayu", "confirm"]);
      await deps.sessionHub.notifyDaemonAuthChanged?.("rayu").catch(() => {});
      return handlers["settings.account.get"](undefined);
    },
    "settings.account.setBypassPacing": async (params) => {
      if (deps.authManager) {
        return deps.authManager.setBypassPacing(params.enabled);
      }
      await deps.updateGlobalState("rayucode.account.bypassPacing", params.enabled);
      return { ok: true, enabled: params.enabled };
    },
    "notifications.list": async (): Promise<PopMessagesSnapshotView> => {
      const preferredModalSurface = deps.getPreferredNotificationSurface?.();
      const base = deps.notificationsManager
        ? deps.notificationsManager.getState()
        : { active: [], unseen: [], seenIds: [], fetchedAt: 0 };
      return preferredModalSurface
        ? { ...base, preferredModalSurface }
        : base;
    },
    "notifications.refresh": async (): Promise<PopMessagesSnapshotView> => {
      const preferredModalSurface = deps.getPreferredNotificationSurface?.();
      const base = deps.notificationsManager
        ? await deps.notificationsManager.refresh()
        : { active: [], unseen: [], seenIds: [], fetchedAt: Date.now() };
      return preferredModalSurface
        ? { ...base, preferredModalSurface }
        : base;
    },
    "notifications.markSeen": async (params): Promise<PopMessagesSnapshotView> => {
      const preferredModalSurface = deps.getPreferredNotificationSurface?.();
      const base = deps.notificationsManager
        ? deps.notificationsManager.markSeen(params.ids)
        : {
            active: [],
            unseen: [],
            seenIds: params.ids,
            fetchedAt: Date.now(),
          };
      return preferredModalSurface
        ? { ...base, preferredModalSurface }
        : base;
    },
    "settings.analytics.get": async (params): Promise<AnalyticsSummaryView> => ({
      available: false,
      range: params.range,
      groupBy: params.groupBy,
      totalCredits: 0,
      breakdown: [],
      topSessions: [],
    }),
    "settings.providers.list": async () => {
      const { data } = await requireRuntimeCmd("auth", ["status"]);
      // Rust `auth status` returns `data.providers` as an ARRAY of `{ id, display_name, state, readiness, credential_source, refresh_support }`
      const remoteById = new Map<string, Record<string, unknown>>();
      if (Array.isArray(data.providers)) {
        for (const item of data.providers) {
          const rec = asRecord(item);
          const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
          if (!rawId) continue;
          const uiId = normalizeUiProviderId(rawId);
          remoteById.set(uiId, rec);
        }
      } else {
        for (const [k, v] of Object.entries(asRecord(data.providers))) {
          remoteById.set(normalizeUiProviderId(k), asRecord(v));
        }
      }

      const mapRemoteStatus = (
        remote: Record<string, unknown>,
        fallback: ProviderEntryView["status"],
      ): ProviderEntryView["status"] => {
        const state = String(remote.state ?? remote.readiness ?? "").toLowerCase();
        const credSrc = String(remote.credential_source ?? "").toLowerCase();
        if (
          remote.configured === true ||
          remote.ready === true ||
          state === "ready" ||
          state === "configured" ||
          state === "authenticated" ||
          state === "ok"
        ) {
          return credSrc.includes("env") ? "env_key" : "ready";
        }
        if (state === "expired" || state === "needs_refresh") {
          return "expired";
        }
        if (
          state === "missing" ||
          state === "unconfigured" ||
          state === "needs_key" ||
          state === "logged_out"
        ) {
          return "needs_key";
        }
        return fallback;
      };

      const mapAuthMethod = (
        remote: Record<string, unknown>,
        fallback: ProviderEntryView["authMethod"],
      ): ProviderEntryView["authMethod"] => {
        const src = String(remote.credential_source ?? "").toLowerCase();
        if (src.includes("oauth")) return "oauth";
        if (src.includes("env")) return "env";
        if (src.includes("key") || src.includes("api")) return "api_key";
        return fallback;
      };

      const hostAccount = deps.authManager?.getAccountStatusSnapshot();
      const baseRayu = RAYU_ONLY_PROVIDERS[0]!;
      let rayuEntry: ProviderEntryView;
      if (hostAccount) {
        rayuEntry = {
          ...baseRayu,
          status: hostAccount.signedIn ? "ready" : "needs_key",
          authMethod: hostAccount.authMethod === "apiKey" ? "api_key" : "oauth",
          accountLabel: hostAccount.signedIn
            ? hostAccount.email ??
              hostAccount.displayName ??
              (hostAccount.authMethod === "apiKey"
                ? "Rayu API Key"
                : "Signed in")
            : undefined,
        };
      } else {
        const remote = remoteById.get("rayu");
        rayuEntry = remote
          ? {
              ...baseRayu,
              name:
                typeof remote.display_name === "string" && remote.display_name
                  ? remote.display_name
                  : baseRayu.name,
              status: mapRemoteStatus(remote, baseRayu.status),
              authMethod: mapAuthMethod(remote, baseRayu.authMethod),
              supportsLogout: true,
              accountLabel:
                typeof remote.account_label === "string"
                  ? remote.account_label
                  : typeof remote.credential_source === "string" &&
                      remote.credential_source
                    ? remote.credential_source
                    : baseRayu.accountLabel,
            }
          : { ...baseRayu };
      }

      return { providers: [rayuEntry] };
    },
    "settings.providers.setApiKey": async (params) => {
      const normalized = normalizeCredentialProviderId(params.providerId);
      if (normalized !== "rayu") {
        return {
          ok: false,
          message:
            "Only the Rayu provider is supported in this build. Use RayuCode Auth or a Rayu API key.",
        };
      }
      if (deps.authManager) {
        await deps.authManager.signInWithApiKey(params.apiKey);
        return { ok: true };
      }
      // Transmit straight to Rust daemon — never write secrets to VS Code storage
      const client = await deps.sessionHub.getClient();
      await client.setApiKey("rayu", params.apiKey);
      if (deps.sessionHub.notifyDaemonAuthChanged) {
        await deps.sessionHub.notifyDaemonAuthChanged("rayu").catch(() => {});
      } else {
        await client.notifyAuthChanged?.("rayu").catch(() => {});
      }
      return { ok: true };
    },
    "settings.providers.clearApiKey": async (params) => {
      const normalized = normalizeCredentialProviderId(params.providerId);
      if (normalized !== "rayu") {
        return {
          ok: false,
          message:
            "Only the Rayu provider is supported in this build. Use RayuCode Auth or a Rayu API key.",
        };
      }
      if (deps.authManager) {
        await deps.authManager.clearSavedApiKeyOnly();
        return { ok: true };
      }
      const client = await deps.sessionHub.getClient();
      await client.clearApiKey("rayu");
      if (deps.sessionHub.notifyDaemonAuthChanged) {
        await deps.sessionHub.notifyDaemonAuthChanged("rayu").catch(() => {});
      } else {
        await client.notifyAuthChanged?.("rayu").catch(() => {});
      }
      return { ok: true };
    },
    "settings.providers.logout": async (params) => {
      const normalized = normalizeLogoutProviderId(params.providerId);
      if (normalized !== "rayu") {
        return {
          ok: false,
          message:
            "Only the Rayu provider is supported in this build. Use RayuCode Auth or a Rayu API key.",
        };
      }
      if (deps.authManager) {
        await deps.authManager.signOut();
        return { ok: true, message: "Signed out of Rayu." };
      }
      const { message } = await requireRuntimeCmd("logout", [
        "rayu",
        "confirm",
      ]);
      await deps.sessionHub
        .notifyDaemonAuthChanged?.("rayu")
        .catch(() => {});
      return { ok: true, message: message || undefined };
    },
    "settings.doctor.run": async (params) => {
      const { data } = await requireRuntimeCmd("doctor", [params.scope]);
      const rawChecks = asArray(data.checks);
      const bridgeStatus = deps.bridgeManager.getStatus();
      const proto = bridgeStatus.protocolVersion;
      const socketMsg = proto
        ? `Connected to Harness API ${proto.startsWith("v") ? proto : `v${proto}`} socket.`
        : "Connected to Harness API socket.";
      const checks: DoctorCheckView[] =
        rawChecks.length > 0
          ? rawChecks.map((raw, idx) => {
              const c = asRecord(raw);
              const rawStatus = String(c.status ?? "pass").toLowerCase();
              return {
                id: String(c.id ?? `chk_${idx}`),
                scope: params.scope,
                label: String(c.label ?? c.name ?? "Diagnostic Check"),
                status:
                  rawStatus === "fail"
                    ? "fail"
                    : rawStatus === "warn"
                      ? "warn"
                      : "pass",
                detail: String(c.detail ?? "OK"),
              };
            })
          : [
              {
                id: `${params.scope}-bridge`,
                scope: params.scope,
                label: "Harness API Bridge Connectivity",
                status:
                  bridgeStatus.state === "connected"
                    ? "pass"
                    : "warn",
                detail:
                  bridgeStatus.state === "connected"
                    ? socketMsg
                    : "Bridge is currently offline.",
              },
            ];
      return { checks, ranAtMs: Date.now() };
    },
    "settings.models.get": async (params, caller) => {
      const daemonConnected = deps.bridgeManager.getStatus().state === "connected";
      // Any chat can tell the models, so a new chat asks the one used last.
      const lastChatId =
        deps.sessionHub.getLastChatId?.() ?? deps.sessionHub.getActiveSessionId();
      let targetSessionId = params?.sessionId ?? chatOf(caller) ?? lastChatId;
      const newChat = params?.sessionId ? undefined : caller?.newChat;
      if (!targetSessionId && daemonConnected) {
        targetSessionId = await deps.sessionHub
          .getClient()
          .then((c) =>
            typeof c.listSessions === "function"
              ? c.listSessions({ limit: 1 })
              : [],
          )
          .then((sessions) => sessions[0]?.session_id)
          .catch(() => undefined);
      }

      const hostAccount = deps.authManager?.getAccountStatusSnapshot();
      const emptyCmd = {
        ok: false,
        data: {} as Record<string, unknown>,
        rawData: undefined as unknown,
        message: "",
      };
      const [agentsRes, subagentRes, runtimeInfoResult, hostedCatalog] =
        await Promise.all([
          daemonConnected
            ? execRuntimeCmd("agents", ["status"], targetSessionId)
            : Promise.resolve(emptyCmd),
          daemonConnected
            ? execRuntimeCmd("subagent_model", ["status"], targetSessionId)
            : Promise.resolve(emptyCmd),
          targetSessionId && daemonConnected
            ? getSessionClient(targetSessionId)
                .then(async (c) => {
                  if (typeof c.getRuntimeInfo !== "function") {
                    return {
                      info: null,
                      status: "unavailable" as CatalogSourceStatus,
                    };
                  }
                  const info = await c.getRuntimeInfo(targetSessionId);
                  return {
                    info,
                    status: (info ? "fresh" : "failed") as CatalogSourceStatus,
                  };
                })
                .catch(() => ({
                  info: null,
                  status: "failed" as CatalogSourceStatus,
                }))
            : Promise.resolve({
                info: null,
                status: "unavailable" as CatalogSourceStatus,
              }),
          !hostAccount?.signedIn
            ? Promise.resolve({
                models: [] as RayuCloudModelEntry[],
                status: "unavailable" as CatalogSourceStatus,
              })
            : deps.authManager?.getHostedModelCatalog
              ? deps.authManager
                  .getHostedModelCatalog(false)
                  .catch(() => ({
                    models: [] as RayuCloudModelEntry[],
                    status: "failed" as CatalogSourceStatus,
                  }))
              : deps.authManager?.fetchHostedModels
                ? deps.authManager
                    .fetchHostedModels(false)
                    .then((models) => ({
                      models,
                      status: "fresh" as CatalogSourceStatus,
                    }))
                    .catch(() => ({
                      models: [] as RayuCloudModelEntry[],
                      status: "failed" as CatalogSourceStatus,
                    }))
                : Promise.resolve({
                    models: [] as RayuCloudModelEntry[],
                    status: "unavailable" as CatalogSourceStatus,
                  }),
        ]);
      const latestAccount =
        deps.authManager?.getAccountStatusSnapshot() ?? hostAccount;
      const accountSwitched =
        accountScopeKey(latestAccount) !== accountScopeKey(hostAccount);
      const runtimeInfo = runtimeInfoResult.info;
      const rayuHostedModels = accountSwitched ? [] : hostedCatalog.models;
      const hostedCatalogStatus: CatalogSourceStatus = accountSwitched
        ? "unavailable"
        : hostedCatalog.status;
      const hostedCatalogSource: "entitlements" | "gateway" | undefined =
        !accountSwitched &&
        "source" in hostedCatalog &&
        (hostedCatalog.source === "entitlements" ||
          hostedCatalog.source === "gateway")
          ? hostedCatalog.source
          : undefined;
      const data = agentsRes.data;
      const subagentData = subagentRes.data;

      const roles: Array<{ role: AgentRoleId; label: string }> = [
        { role: "swarm", label: "Swarm Workers" },
        { role: "review", label: "Code Review" },
        { role: "judge", label: "Acceptance Judge" },
        { role: "memory", label: "Memory Extraction" },
        { role: "ambient", label: "Ambient Cycles" },
      ];
      const overridesObj = asRecord(data.overrides);
      const defaultsObj = asRecord(data.defaults);
      const effectiveObj = asRecord(data.effective);
      const roleOverrides: AgentRoleOverrideView[] = agentsRes.ok
        ? roles.map((r) => {
            const sessionOverride = overridesObj[r.role];
            const globalDefault = defaultsObj[r.role];
            if (typeof sessionOverride === "string" && sessionOverride.trim()) {
              return {
                role: r.role,
                label: r.label,
                model: sessionOverride,
                scope: "session",
              };
            }
            return {
              role: r.role,
              label: r.label,
              model:
                typeof globalDefault === "string" && globalDefault.trim()
                  ? globalDefault
                  : "inherit",
              scope: "global",
            };
          })
        : [];

      const effectiveRoleModels: Record<string, string | null> | undefined =
        agentsRes.ok ? {} : undefined;
      if (effectiveRoleModels) {
        for (const r of roles) {
          const eff = effectiveObj[r.role];
          effectiveRoleModels[r.role] =
            typeof eff === "string" && eff.trim() ? eff.trim() : null;
        }
      }

      const mapProfileList = (
        raw: unknown,
        fallbackScope: "global" | "session",
      ): AgentProfileView[] => {
        const out: AgentProfileView[] = [];
        for (const item of asArray(raw)) {
          const rec = asRecord(item);
          const name = typeof rec.name === "string" ? rec.name.trim() : "";
          const model = typeof rec.model === "string" ? rec.model.trim() : "";
          if (!name || !model) continue;
          const scope: "global" | "session" =
            rec.scope === "global" || rec.scope === "session"
              ? rec.scope
              : fallbackScope;
          out.push({
            name,
            model,
            description:
              typeof rec.description === "string" ? rec.description.trim() : "",
            effort:
              typeof rec.effort === "string" && rec.effort.trim()
                ? rec.effort.trim()
                : null,
            scope,
          });
        }
        return out;
      };

      const globalProfiles = agentsRes.ok
        ? mapProfileList(data.global_profiles, "global")
        : undefined;
      const sessionProfiles = agentsRes.ok
        ? mapProfileList(data.session_profiles, "session")
        : undefined;
      const mergedProfiles = agentsRes.ok
        ? mapProfileList(data.profiles, "global")
        : [];
      const profiles = agentsRes.ok
        ? mergedProfiles.length > 0
          ? mergedProfiles
          : [
              ...(globalProfiles ?? []).filter(
                (gp) =>
                  !(sessionProfiles ?? []).some(
                    (sp) => sp.name.toLowerCase() === gp.name.toLowerCase(),
                  ),
              ),
              ...(sessionProfiles ?? []),
            ]
        : undefined;

      const sessionScopedPrefs = params?.sessionId
        ? deps.sessionHub.getSessionPrefs?.(params.sessionId)
        : undefined;

      const { routes, defaultModel } = reconcileAuthConsistentRoutes({
        rawRoutes: accountSwitched ? [] : runtimeInfo?.routes,
        hostAccount: latestAccount,
        rayuHostedModels,
        hostedCatalogStatus,
        hostedCatalogSource,
        runtimeModel:
          sessionScopedPrefs?.model ?? newChat?.model ?? runtimeInfo?.model,
        runtimeProvider: sessionScopedPrefs?.provider ?? runtimeInfo?.provider,
        fallbackActiveModel:
          sessionScopedPrefs?.model ??
          (params?.sessionId &&
          params.sessionId !== deps.sessionHub.getActiveSessionId()
            ? undefined
            : deps.sessionHub.getActiveModel()),
      });
      // It starts like the chat used last, but does not follow it from then on.
      if (newChat && daemonConnected) newChat.model ??= defaultModel;

      const subagentModel =
        subagentRes.ok || agentsRes.ok
          ? typeof subagentData.model === "string" && subagentData.model.trim()
            ? subagentData.model.trim()
            : typeof data.subagent_model === "string" && data.subagent_model.trim()
              ? data.subagent_model.trim()
              : null
          : undefined;
      const globalSubagentModel =
        subagentRes.ok || agentsRes.ok
          ? typeof subagentData.configured_default === "string" &&
            subagentData.configured_default.trim()
            ? subagentData.configured_default.trim()
            : typeof defaultsObj.swarm === "string" && defaultsObj.swarm.trim()
              ? defaultsObj.swarm.trim()
              : null
          : undefined;
      const statusSessionId =
        typeof subagentData.session_id === "string" &&
        subagentData.session_id.trim()
          ? subagentData.session_id.trim()
          : undefined;
      const matchesTargetSession =
        Boolean(targetSessionId?.trim()) &&
        (statusSessionId === undefined ||
          statusSessionId === targetSessionId?.trim());
      const subagentEffort = subagentRes.ok && matchesTargetSession
        ? readSubagentEffort(subagentData.session_effort)
        : undefined;
      const globalSubagentEffort = subagentRes.ok
        ? readSubagentEffort(subagentData.configured_effort)
        : undefined;
      const supportsSubagentEffort = subagentRes.ok
        ? subagentData.supports_effort_override === true
        : undefined;
      const subagentOverridesObj = asRecord(subagentData.overrides);
      let subagentSessionOverride: string | null | undefined;
      if (subagentRes.ok && subagentData.scope !== "global") {
        const rawSessionRule =
          typeof subagentOverridesObj.swarm === "string" &&
          subagentOverridesObj.swarm.trim()
            ? subagentOverridesObj.swarm
            : subagentData.model;
        subagentSessionOverride =
          typeof rawSessionRule === "string" && rawSessionRule.trim()
            ? rawSessionRule.trim()
            : null;
      } else if (agentsRes.ok && data.scope !== "global") {
        subagentSessionOverride =
          typeof data.subagent_model === "string" && data.subagent_model.trim()
            ? data.subagent_model.trim()
            : null;
      }
      const rawProviderDefault =
        subagentRes.ok && subagentData.rayu_default_subagent_model !== undefined
          ? subagentData.rayu_default_subagent_model
          : data.rayu_default_subagent_model;
      const providerDefaultSubagentModel =
        subagentRes.ok || agentsRes.ok
          ? typeof rawProviderDefault === "string" && rawProviderDefault.trim()
            ? rawProviderDefault.trim()
            : null
          : undefined;
      const inheritModel =
        subagentRes.ok || agentsRes.ok
          ? typeof subagentData.inherit_model === "string" &&
            subagentData.inherit_model.trim()
            ? subagentData.inherit_model.trim()
            : typeof data.inherit_model === "string" && data.inherit_model.trim()
              ? data.inherit_model.trim()
              : defaultModel ?? null
          : undefined;

      const sources = {
        engine: runtimeInfoResult.status,
        hosted: hostedCatalog.status,
      };
      const stale = hostedCatalog.status === "stale";
      const catalogMessage =
        hostedCatalog.status === "stale"
          ? "Hosted model catalog could not refresh. Showing last known models."
          : hostedCatalog.status === "failed" && runtimeInfoResult.status !== "fresh"
            ? "Could not load live model catalogs."
            : hostedCatalog.status === "failed"
              ? "Hosted model catalog could not be loaded."
              : runtimeInfoResult.status === "failed" &&
                  hostedCatalog.status !== "fresh" &&
                  hostedCatalog.status !== "cached"
                ? "Engine model catalog could not be loaded."
                : undefined;

      return {
        defaultModel,
        defaultEffort:
          sessionScopedPrefs?.effort ??
          deps.getGlobalState<EffortChoice>(
            "rayucode.settings.defaultEffort",
            "medium",
          ),
        serviceTier:
          sessionScopedPrefs?.serviceTier ??
          deps.getGlobalState<ServiceTier>(
            "rayucode.settings.serviceTier",
            "auto",
          ),
        cacheTtl: deps.getGlobalState<CacheTtl>("rayucode.settings.cacheTtl", "5m"),
        transport: deps.getGlobalState<ProviderTransport>(
          "rayucode.settings.transport",
          "auto",
        ),
        ...(subagentModel !== undefined ? { subagentModel } : {}),
        ...(globalSubagentModel !== undefined ? { globalSubagentModel } : {}),
        ...(subagentEffort !== undefined ? { subagentEffort } : {}),
        ...(globalSubagentEffort !== undefined ? { globalSubagentEffort } : {}),
        ...(supportsSubagentEffort !== undefined
          ? { supportsSubagentEffort }
          : {}),
        ...(subagentSessionOverride !== undefined
          ? { subagentSessionOverride }
          : {}),
        ...(providerDefaultSubagentModel !== undefined
          ? { providerDefaultSubagentModel }
          : {}),
        ...(inheritModel !== undefined ? { inheritModel } : {}),
        roleOverrides,
        ...(effectiveRoleModels !== undefined ? { effectiveRoleModels } : {}),
        ...(profiles !== undefined ? { profiles } : {}),
        ...(globalProfiles !== undefined ? { globalProfiles } : {}),
        ...(sessionProfiles !== undefined ? { sessionProfiles } : {}),
        swarmAllowlist:
          agentsRes.ok && Array.isArray(data.swarm_allowlist)
            ? data.swarm_allowlist.map(String)
            : undefined,
        ...(agentsRes.ok
          ? {
              configPath:
                typeof data.config_path === "string" && data.config_path.trim()
                  ? data.config_path.trim()
                  : "~/.rayu/config.toml",
            }
          : {}),
        ...(routes.length > 0 || runtimeInfo?.routes !== undefined
          ? { routes }
          : {}),
        sources,
        stale,
        ...(catalogMessage ? { message: catalogMessage } : {}),
      };
    },
    "settings.models.refresh": async (params, caller) => {
      const hostAccount = deps.authManager?.getAccountStatusSnapshot();
      const daemonConnected = deps.bridgeManager.getStatus().state === "connected";
      const targetSessionId =
        params?.sessionId ??
        chatOf(caller) ??
        deps.sessionHub.getLastChatId?.() ??
        deps.sessionHub.getActiveSessionId();

      const [hostedRefresh, daemonRefresh] = await Promise.all([
        !hostAccount?.signedIn
          ? Promise.resolve({
              models: [] as RayuCloudModelEntry[],
              status: "unavailable" as const,
            })
          : deps.authManager?.getHostedModelCatalog
            ? deps.authManager
                .getHostedModelCatalog(true)
                .catch(() => ({
                  models: [] as RayuCloudModelEntry[],
                  status: "failed" as const,
                }))
            : deps.authManager?.fetchHostedModels
              ? deps.authManager
                  .fetchHostedModels(true)
                  .then((models) => ({ models, status: "fresh" as const }))
                  .catch(() => ({
                    models: [] as RayuCloudModelEntry[],
                    status: "failed" as const,
                  }))
              : Promise.resolve({
                  models: [] as RayuCloudModelEntry[],
                  status: "unavailable" as const,
                }),
        daemonConnected
          ? execRuntimeCmd("refresh_model_list", [], params?.sessionId)
          : Promise.resolve({ ok: false, data: {} as Record<string, unknown>, message: "" }),
      ]);

      const latestAccount =
        deps.authManager?.getAccountStatusSnapshot() ?? hostAccount;
      const accountSwitched =
        accountScopeKey(latestAccount) !== accountScopeKey(hostAccount);

      const rayuHostedModels = accountSwitched ? [] : hostedRefresh.models;
      const hostedStatus: CatalogSourceStatus = accountSwitched
        ? "unavailable"
        : hostedRefresh.status;
      const hostedSource: "entitlements" | "gateway" | undefined =
        !accountSwitched &&
        "source" in hostedRefresh &&
        (hostedRefresh.source === "entitlements" ||
          hostedRefresh.source === "gateway")
          ? hostedRefresh.source
          : undefined;

      let rawRoutes = accountSwitched ? [] : asArray(daemonRefresh.data.routes);
      if (
        !accountSwitched &&
        daemonConnected &&
        daemonRefresh.ok &&
        !Array.isArray(daemonRefresh.data.routes) &&
        targetSessionId
      ) {
        const runtimeRoutes = await getSessionClient(targetSessionId)
          .then((c) =>
            typeof c.getRuntimeInfo === "function"
              ? c.getRuntimeInfo(targetSessionId)
              : null,
          )
          .then((info) => asArray(info?.routes))
          .catch(() => [] as unknown[]);
        if (runtimeRoutes.length > 0) rawRoutes = runtimeRoutes;
      }

      const { routes } = reconcileAuthConsistentRoutes({
        rawRoutes,
        hostAccount: latestAccount,
        rayuHostedModels,
        hostedCatalogStatus: hostedStatus,
        hostedCatalogSource: hostedSource,
      });
      const routeCount =
        routes.length > 0
          ? routes.length
          : typeof daemonRefresh.data.route_count === "number"
            ? daemonRefresh.data.route_count
            : 0;
      deps.sessionHub.notifyCatalogChanged?.(params?.sessionId);
      return {
        ok: daemonRefresh.ok || hostedStatus === "fresh",
        message: hostedStatus === "stale"
          ? "Hosted catalogs could not refresh. Keeping last known models."
          : !daemonRefresh.ok && hostedStatus !== "fresh"
            ? daemonRefresh.message || "Model catalogs could not refresh."
            : undefined,
        sources: {
          engine: daemonConnected ? (daemonRefresh.ok ? "fresh" : "failed") : "unavailable",
          hosted: hostedStatus,
        },
        routeCount,
        routes,
      };
    },
    "settings.models.setFast": async (params, caller) => {
      // On Anthropic Opus, `"auto"` enables the latency-optimized tier whereas `"off"` disables it;
      // on OpenAI `"off"` and `"auto"` both clear the override. Normalize `"auto"` -> `"off"` on the wire.
      const wireArg = params.tier === "auto" ? "off" : params.tier;
      if (params.sessionId) {
        await requireRuntimeCmd("fast", [wireArg], params.sessionId);
        await deps.sessionHub.saveSessionPrefs?.(params.sessionId, { serviceTier: params.tier });
      } else {
        let patchedGlobal = false;
        try {
          const client = await deps.sessionHub.getClient();
          if (typeof client.patchConfig === "function") {
            await client.patchConfig({
              "provider.openai_service_tier": params.tier === "auto" ? null : params.tier,
            });
            patchedGlobal = true;
          }
        } catch {
          // Older daemon without config_v1
        }
        const activeSid = chatOf(caller);
        if (activeSid) {
          await execRuntimeCmd("fast", [wireArg], activeSid);
        } else if (!patchedGlobal) {
          await requireRuntimeCmd("fast", [wireArg]);
        }
      }
      await deps.updateGlobalState("rayucode.settings.serviceTier", params.tier);
      return { ok: true, tier: params.tier };
    },
    "settings.models.setCacheTtl": async (params, caller) => {
      if (params.sessionId) {
        await requireRuntimeCmd("cache", [params.ttl], params.sessionId);
      } else {
        let patchedGlobal = false;
        try {
          const client = await deps.sessionHub.getClient();
          if (typeof client.patchConfig === "function") {
            await client.patchConfig({
              "provider.anthropic_cache_ttl_1h": params.ttl === "1h",
            });
            patchedGlobal = true;
          }
        } catch {
          // Older daemon without config_v1
        }
        const activeSid = chatOf(caller);
        if (activeSid) {
          await execRuntimeCmd("cache", [params.ttl], activeSid);
        } else if (!patchedGlobal) {
          await requireRuntimeCmd("cache", [params.ttl]);
        }
      }
      await deps.updateGlobalState("rayucode.settings.cacheTtl", params.ttl);
      return { ok: true, ttl: params.ttl };
    },
    "settings.models.setTransport": async (params, caller) => {
      if (params.sessionId) {
        await requireRuntimeCmd("transport", [params.transport], params.sessionId);
      } else {
        let patchedGlobal = false;
        try {
          const client = await deps.sessionHub.getClient();
          if (typeof client.patchConfig === "function") {
            await client.patchConfig({
              "provider.openai_transport": params.transport,
            });
            patchedGlobal = true;
          }
        } catch {
          // Older daemon without config_v1
        }
        const activeSid = chatOf(caller);
        if (activeSid) {
          await execRuntimeCmd("transport", [params.transport], activeSid);
        } else if (!patchedGlobal) {
          await requireRuntimeCmd("transport", [params.transport]);
        }
      }
      await deps.updateGlobalState("rayucode.settings.transport", params.transport);
      return { ok: true, transport: params.transport };
    },
    "settings.models.setRoleOverride": async (params, caller) => {
      // Rust `agents` expects `[role, model]` or `["global", role, model]` (never `["set", ...]`)
      const args =
        params.scope === "global"
          ? ["global", params.role, params.model]
          : [params.role, params.model];
      const { message } = await requireRuntimeCmd(
        "agents",
        args,
        scopedChat(params, caller),
      );
      return { ok: true, message: message || undefined };
    },
    "settings.agents.setSubagentModel": async (params) => {
      const model = params.model.trim();
      if (!model) {
        throw new Error("Subagent model must not be empty.");
      }
      let targetSessionId: string | undefined;
      let args: string[];
      if (params.scope === "global") {
        args = ["global", model];
      } else {
        const requestedSessionId = params.sessionId?.trim();
        if (!requestedSessionId) {
          throw new Error(
            "A nonblank sessionId is required for session-scoped subagent model writes.",
          );
        }
        targetSessionId = requestedSessionId;
        args = [model];
      }
      const { data, message } = await requireRuntimeCmd(
        "subagent_model",
        args,
        targetSessionId,
      );
      return {
        ok: true,
        model: typeof data.model === "string" ? data.model : null,
        configuredDefault:
          typeof data.configured_default === "string"
            ? data.configured_default
            : null,
        message: message || undefined,
      };
    },
    "settings.agents.setSubagentEffort": async (params) => {
      const effort = params.effort.trim();
      if (!effort || /\s/.test(effort)) {
        throw new Error("Subagent effort must be a nonblank single token.");
      }
      const isGlobal = params.scope === "global";
      const requestedSessionId = params.sessionId?.trim();
      if (!isGlobal && !requestedSessionId) {
        throw new Error(
          "A nonblank sessionId is required for session-scoped subagent effort writes.",
        );
      }
      const targetSessionId = isGlobal ? undefined : requestedSessionId;
      const status = await requireRuntimeCmd(
        "subagent_model",
        ["status"],
        targetSessionId,
      );
      if (
        !isGlobal &&
        status.data.session_id !== undefined &&
        String(status.data.session_id).trim() !== targetSessionId
      ) {
        throw new Error(
          "Subagent effort status did not match the target chat; refusing to write.",
        );
      }
      if (status.data.supports_effort_override !== true) {
        throw new Error(
          "This Rayu engine does not support subagent Thinking effort overrides. Update the engine to use this setting.",
        );
      }
      const args = isGlobal
        ? ["global", "effort", effort]
        : ["effort", effort];
      const { data, message } = await requireRuntimeCmd(
        "subagent_model",
        args,
        targetSessionId,
      );
      const readEffort = (rec: Record<string, unknown>) => {
        return readSubagentEffort(isGlobal ? rec.configured_effort : rec.session_effort);
      };
      let confirmedEffort = readEffort(data);
      if (!matchesSavedSubagentEffort(confirmedEffort, effort)) {
        const statusAfter = await requireRuntimeCmd(
          "subagent_model",
          ["status"],
          targetSessionId,
        ).catch(() => null);
        const readbackEffort = statusAfter
          ? readEffort(statusAfter.data)
          : undefined;
        if (!matchesSavedSubagentEffort(readbackEffort, effort)) {
          throw new Error(
            message ||
              "The engine did not confirm the requested subagent Thinking effort.",
          );
        }
        confirmedEffort = readbackEffort;
      }
      return {
        ok: true,
        ...(confirmedEffort !== undefined ? { effort: confirmedEffort } : {}),
        configuredEffort: readSubagentEffort(data.configured_effort),
        message: message || undefined,
      };
    },
    "settings.agents.upsertProfile": async (params, caller) => {
      const args: string[] = [];
      if (params.scope === "global") {
        args.push("global");
      }
      args.push("profile", "add", params.name.trim(), params.model.trim());
      const effort = params.effort?.trim();
      if (effort && effort !== "auto" && effort !== "none") {
        args.push("--effort", effort);
      }
      const description = params.description?.trim();
      if (description) {
        args.push(description);
      }
      const { data, message } = await requireRuntimeCmd(
        "agents",
        args,
        scopedChat(params, caller),
      );
      const profiles: AgentProfileView[] = [];
      for (const item of asArray(data.profiles)) {
        const rec = asRecord(item);
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        const model = typeof rec.model === "string" ? rec.model.trim() : "";
        if (!name || !model) continue;
        profiles.push({
          name,
          model,
          description:
            typeof rec.description === "string" ? rec.description.trim() : "",
          effort:
            typeof rec.effort === "string" && rec.effort.trim()
              ? rec.effort.trim()
              : null,
          scope:
            rec.scope === "session" || rec.scope === "global"
              ? rec.scope
              : params.scope,
        });
      }
      return { ok: true, profiles, message: message || undefined };
    },
    "settings.agents.deleteProfile": async (params, caller) => {
      const args =
        params.scope === "global"
          ? ["global", "profile", "rm", params.name.trim()]
          : ["profile", "rm", params.name.trim()];
      const { data, message } = await requireRuntimeCmd(
        "agents",
        args,
        scopedChat(params, caller),
      );
      const profiles: AgentProfileView[] = [];
      for (const item of asArray(data.profiles)) {
        const rec = asRecord(item);
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        const model = typeof rec.model === "string" ? rec.model.trim() : "";
        if (!name || !model) continue;
        profiles.push({
          name,
          model,
          description:
            typeof rec.description === "string" ? rec.description.trim() : "",
          effort:
            typeof rec.effort === "string" && rec.effort.trim()
              ? rec.effort.trim()
              : null,
          scope:
            rec.scope === "session" || rec.scope === "global"
              ? rec.scope
              : "global",
        });
      }
      return { ok: true, profiles, message: message || undefined };
    },
    "settings.features.get": async () => {
      const [{ data }, telemetryRes] = await Promise.all([
        requireRuntimeCmd("features", ["status"]),
        execRuntimeCmd("telemetry", ["status"]),
      ]);
      const features = extractFeatureFlags(data);
      const voice = deps.getGlobalState<VoiceStatusView>(
        "rayucode.settings.voice",
        DEFAULT_VOICE_STATUS,
      );
      const fallbackTelemetry = deps.getGlobalState<TelemetryConfigView>(
        "rayucode.settings.telemetry",
        DEFAULT_TELEMETRY_CONFIG,
      );
      const telemetry = telemetryRes.ok
        ? parseTelemetryFromRust(telemetryRes.data, fallbackTelemetry)
        : fallbackTelemetry;
      if (telemetryRes.ok) {
        await deps.updateGlobalState("rayucode.settings.telemetry", telemetry);
      }
      return { features, voice, telemetry };
    },
    "settings.features.set": async (params) => {
      const { data } = await requireRuntimeCmd("features", [
        "set",
        params.key,
        String(params.value),
      ]);
      const base = extractFeatureFlags(data);
      const updated: FeatureFlagsView = {
        ...base,
        [params.key]: params.value,
      };
      await deps.updateGlobalState("rayucode.settings.features", updated);
      return { ok: true, features: updated };
    },
    "settings.voice.update": async (params) => {
      const current = deps.getGlobalState<VoiceStatusView>(
        "rayucode.settings.voice",
        DEFAULT_VOICE_STATUS,
      );
      const next: VoiceStatusView = {
        ...current,
        ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
        ...(params.deviceId !== undefined ? { deviceId: params.deviceId } : {}),
        ...(params.noiseSuppression !== undefined
          ? { noiseSuppression: params.noiseSuppression }
          : {}),
        ...(params.autoSendOnSilence !== undefined
          ? { autoSendOnSilence: params.autoSendOnSilence }
          : {}),
      };
      await deps.updateGlobalState("rayucode.settings.voice", next);
      return next;
    },
    "settings.telemetry.set": async (params) => {
      const current = deps.getGlobalState<TelemetryConfigView>(
        "rayucode.settings.telemetry",
        DEFAULT_TELEMETRY_CONFIG,
      );
      let next: TelemetryConfigView;
      let args: string[];
      if (params.category === "all") {
        next = {
          ...current,
          content: true,
          usage: true,
          crashes: true,
          features: true,
          cost: true,
          accounts: true,
        };
        args = ["all"];
      } else if (params.category === "none") {
        next = {
          ...current,
          content: false,
          usage: false,
          crashes: false,
          features: false,
          cost: false,
          accounts: false,
        };
        args = ["none"];
      } else {
        const nextEnabled = params.enabled ?? !current[params.category];
        next = {
          ...current,
          [params.category]: nextEnabled,
        };
        args = [params.category, nextEnabled ? "on" : "off"];
      }
      const { data } = await requireRuntimeCmd("telemetry", args);
      const resolved = parseTelemetryFromRust(data, next);
      await deps.updateGlobalState("rayucode.settings.telemetry", resolved);
      return resolved;
    },
    "settings.hooks.list": async () => {
      const configPath = path.join(os.homedir(), ".rayu", "config.toml");
      const { data: doctorData } = await requireRuntimeCmd("doctor", ["status"]);
      const remoteHooks = asArray(doctorData.hooks).map(asRecord);
      const configuredMap = new Map<string, boolean>();
      for (const h of remoteHooks) {
        if (typeof h.name === "string") {
          configuredMap.set(h.name, Boolean(h.configured));
        }
      }

      let rawToml = "";
      if (configuredMap.size === 0) {
        try {
          rawToml = fs.readFileSync(configPath, "utf8");
        } catch {
          rawToml = "";
        }
      }

      const hooks: HookEntryView[] = HOOK_EVENTS.map((h) => ({
        event: h.event,
        label: h.label,
        mode: h.mode,
        configured: configuredMap.has(h.event)
          ? Boolean(configuredMap.get(h.event))
          : rawToml.includes(h.event),
      }));
      const detectedPluginHooks = asArray(doctorData.detected_plugin_hooks)
        .map((raw) => {
          if (typeof raw === "string") return raw.trim();
          const rec = asRecord(raw);
          const root = typeof rec.root === "string" ? rec.root.trim() : "";
          const event = typeof rec.event === "string" ? rec.event.trim() : "";
          const cmd = typeof rec.command === "string" ? rec.command.trim() : "";
          const rayuKey = typeof rec.rayu_key === "string" ? rec.rayu_key.trim() : "";
          if (!event && !cmd) return "";
          const prefix = [root, event].filter(Boolean).join(" ");
          return rayuKey
            ? `${prefix} -> [hooks] ${rayuKey}: ${cmd}`
            : `${prefix}${cmd ? `: ${cmd}` : ""}`;
        })
        .filter(Boolean);
      return {
        hooks,
        configPath,
        ...(detectedPluginHooks.length > 0 ? { detectedPluginHooks } : {}),
      };
    },
    "settings.hooks.openConfig": async () => {
      const configPath = path.join(os.homedir(), ".rayu", "config.toml");
      await deps.editorBridge.openFile({ path: configPath, preview: false });
      return { ok: true };
    },
    "settings.permission.getDefault": async () => ({
      mode: deps.sessionHub.getDefaultPermissionMode
        ? deps.sessionHub.getDefaultPermissionMode()
        : deps.sessionHub.getActivePermissionMode(),
    }),
    "settings.permission.setDefault": async (params, caller) => {
      await deps.sessionHub.setDefaultPermissionMode?.(params.mode);
      const chatId = chatOf(caller);
      if (params.applyToActiveSession && chatId) {
        return deps.sessionHub.setPermissionMode(chatId, params.mode);
      }
      return { ok: true, mode: params.mode };
    },
    "settings.shortcuts.list": async () => ({
      shortcuts: DEFAULT_SHORTCUTS,
    }),
    "settings.shortcuts.openKeybindings": async () => {
      await deps.openKeybindings();
      return { ok: true };
    },
    "settings.runtime.get": async () => {
      const rt = deps.getRuntimeSettings();
      return {
        ...rt,
        transport: deps.getGlobalState<ProviderTransport>(
          "rayucode.settings.transport",
          "auto",
        ),
      };
    },
    "settings.runtime.update": async (params) => {
      await deps.updateRuntimeSettings(params);
      return { ok: true };
    },
    "settings.feedback.submit": async () => ({
      ok: false,
      message: "Feedback submission via runtime_command is not supported yet.",
    }),

    // -------------------------------------------------------------------------
    // 11. Inspector (SidePanel, Applet, Todos)
    // -------------------------------------------------------------------------
    "inspector.sidePanel.get": async (params) =>
      deps.sessionHub.getSidePanelState(params.sessionId),
    "inspector.sidePanel.close": async (params) => {
      deps.sessionHub.closeSidePanelPage(params.sessionId, params.pageId);
      return { ok: true };
    },
    "inspector.applet.get": async (params) => ({
      applets: deps.sessionHub.getApplets(params.sessionId),
    }),
    "inspector.applet.action": async (params) => {
      const client = await getSessionClient(params.sessionId);
      await client.appletAction(
        params.sessionId,
        params.appletId,
        { action: params.action, args: params.payload },
        params.payload ?? {},
      );
      const applet = deps.sessionHub
        .getApplets(params.sessionId)
        .find((a) => a.appletId === params.appletId);
      return { ok: true, applet };
    },
    "inspector.applet.close": async (params) => {
      const client = await getSessionClient(params.sessionId);
      await client.closeApplet(params.sessionId, params.appletId);
      return { ok: true };
    },
    "capabilities.get": async (params, caller) => {
      try {
        const client = await deps.sessionHub.getClient(params?.sessionId);
        if (typeof client.getCapabilities !== "function") {
          return {
            supported: false,
            commands: [],
            permission_modes: [],
            features: [],
          };
        }
        const caps = await client.getCapabilities(
          params?.sessionId ?? chatOf(caller),
        );
        if (!caps) {
          return {
            supported: false,
            commands: [],
            permission_modes: [],
            features: [],
          };
        }
        return {
          supported: true,
          commands: caps.commands ?? [],
          permission_modes: caps.permission_modes ?? [],
          features: caps.features ?? [],
        };
      } catch (error) {
        if (
          error instanceof HarnessError &&
          (error.code === "unsupported" || error.code === "unknown_request")
        ) {
          return {
            supported: false,
            commands: [],
            permission_modes: [],
            features: [],
          };
        }
        throw error;
      }
    },
    "config.get": async (params) => {
      try {
        const client = await deps.sessionHub.getClient();
        if (typeof client.getConfig !== "function") {
          return { supported: false, config: null };
        }
        const config = await client.getConfig(params?.sections);
        if (!config) {
          return { supported: false, config: null };
        }
        const filteredSchema = (config.schema ?? []).filter(
          (field) => !HIDDEN_THIRD_PARTY_CONFIG_KEYS.has(field.key),
        );
        const filteredValues: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(config.values ?? {})) {
          if (!HIDDEN_THIRD_PARTY_CONFIG_KEYS.has(k)) {
            filteredValues[k] = v;
          }
        }
        return {
          supported: true,
          config: {
            ...config,
            schema: filteredSchema,
            values: filteredValues,
          },
        };
      } catch (error) {
        if (
          error instanceof HarnessError &&
          (error.code === "unsupported" || error.code === "unknown_request")
        ) {
          return { supported: false, config: null };
        }
        throw error;
      }
    },
    "config.patch": async (params) => {
      for (const [key, value] of Object.entries(params.patch)) {
        if (HIDDEN_THIRD_PARTY_CONFIG_KEYS.has(key)) {
          const allowsReset =
            key === "provider.default_provider" &&
            (value === null ||
              (typeof value === "string" &&
                (value.trim() === "" || isRayuProviderId(value))));
          if (!allowsReset) {
            return {
              ok: false,
              code: "invalid_request",
              message: RAYU_ONLY_PROVIDER_ERROR,
            };
          }
        }
      }
      try {
        const client = await deps.sessionHub.getClient();
        if (typeof client.patchConfig !== "function") {
          return {
            ok: false,
            code: "unsupported",
            message: "This Rayu daemon does not support config_v1.",
          };
        }
        const config = await client.patchConfig(params.patch);
        const patchedKeys = new Set(Object.keys(params.patch));
        const requiresRestart = (config.schema ?? []).some(
          (field) =>
            patchedKeys.has(field.key) &&
            field.apply_mode === "restart_required",
        );
        return {
          ok: true,
          config,
          requiresRestart,
        };
      } catch (error) {
        if (
          error instanceof HarnessError &&
          (error.code === "invalid_request" ||
            error.code === "unsupported" ||
            error.code === "busy")
        ) {
          return {
            ok: false,
            code: error.code,
            message: error.message,
          };
        }
        throw error;
      }
    },
    "sessions.setModel": async (params) => {
      if (typeof deps.sessionHub.setSessionModel === "function") {
        return deps.sessionHub.setSessionModel(params.sessionId, params.model, {
          provider: params.provider,
          apiMethod: params.apiMethod,
          applyNextTurn: params.applyNextTurn,
        });
      }
      try {
        const client = await getSessionClient(params.sessionId);
        const modelSpec = formatHarnessModelSpec(
          params.model,
          params.provider,
          params.apiMethod,
        );
        await client.setModel(params.sessionId, modelSpec || params.model);
        return { ok: true };
      } catch (error) {
        if (error instanceof HarnessError && error.code === "busy") {
          return {
            ok: false,
            deferred: true,
            code: "busy",
            message: error.message || "Applies on next turn",
          };
        }
        throw error;
      }
    },
    "sessions.setEffort": async (params) => {
      if (typeof deps.sessionHub.setSessionEffort === "function") {
        return deps.sessionHub.setSessionEffort(params.sessionId, params.effort, {
          applyNextTurn: params.applyNextTurn,
        });
      }
      try {
        const client = await getSessionClient(params.sessionId);
        await client.setReasoningEffort(params.sessionId, params.effort);
        return { ok: true };
      } catch (error) {
        if (error instanceof HarnessError && error.code === "busy") {
          return {
            ok: false,
            deferred: true,
            code: "busy",
            message: error.message || "Applies on next turn",
          };
        }
        throw error;
      }
    },
    "sessions.runtimeCommand": async (params, caller) => {
      const isForAllChats = isGlobalRuntimeCommand(params.command);
      const sessionId =
        params.sessionId ?? (isForAllChats ? undefined : caller?.chatId);
      // It must not run in the chat of another page.
      if (caller && !sessionId && !isForAllChats) {
        return {
          ok: false,
          command: params.command,
          code: "invalid_request",
          message: `/${params.command} needs an open chat.`,
        };
      }
      try {
        const out = await deps.sessionHub.runtimeCommand(
          params.command as RuntimeCommand,
          params.args ?? [],
          sessionId,
        );
        return {
          ok: true,
          command: String(out.command ?? params.command),
          message: out.message,
          data: out.data,
        };
      } catch (error) {
        if (
          error instanceof HarnessError &&
          (error.code === "busy" ||
            error.code === "unsupported" ||
            error.code === "invalid_request")
        ) {
          return {
            ok: false,
            command: params.command,
            code: error.code,
            message: error.message,
          };
        }
        throw error;
      }
    },
    "inspector.todos.get": async (params) => {
      try {
        const client = await getSessionClient(params.sessionId);
        const snap = await client.todoState(params.sessionId);
        const todos: TodoItemView[] = normalizeTodoItems(snap);
        deps.sessionHub.setCachedTodos?.(params.sessionId, todos);
        return { todos };
      } catch {
        return { todos: deps.sessionHub.getCachedTodos(params.sessionId) };
      }
    },
  };

  return {
    async call<M extends RpcMethod>(
      method: M,
      params: RpcParams<M>,
    ): Promise<RpcResult<M>> {
      const parsedParams = parseRpcParams(method, params);
      if (!parsedParams.success) {
        throw new HarnessError("invalid_request", parsedParams.error.message);
      }
      const handler = handlers[method];
      const rawResult = await handler(parsedParams.data as RpcParams<M>);
      const parsedResult = RpcContractSchemas[method].result.parse(rawResult);
      return parsedResult as RpcResult<M>;
    },

    async dispatch(
      id: number,
      method: string,
      rawParams: unknown,
      caller?: RpcCaller,
    ): Promise<Extract<HostToWebviewMessage, { type: "rayucode.rpc.result" }>> {
      if (!(RPC_METHODS as readonly string[]).includes(method)) {
        return {
          type: "rayucode.rpc.result",
          id,
          ok: false,
          code: "VALIDATION_ERROR",
          error: `Unknown RPC method: ${method}`,
        };
      }

      const rpcMethod = method as RpcMethod;
      const parsedParams = parseRpcParams(rpcMethod, rawParams);
      if (!parsedParams.success) {
        return {
          type: "rayucode.rpc.result",
          id,
          ok: false,
          code: "VALIDATION_ERROR",
          error: parsedParams.error.message,
        };
      }

      try {
        const handler = handlers[rpcMethod];
        const run = async (): Promise<unknown> =>
          handler(parsedParams.data as never, caller);
        const rawData = await (REPEATABLE_METHODS.test(rpcMethod)
          ? runAgainWhenBack(run)
          : run());
        const parsedResult = RpcContractSchemas[rpcMethod].result.safeParse(rawData);
        if (!parsedResult.success) {
          return {
            type: "rayucode.rpc.result",
            id,
            ok: false,
            code: "INTERNAL_ERROR",
            error: `RPC result schema violation for ${rpcMethod}: ${parsedResult.error.message}`,
          };
        }
        return {
          type: "rayucode.rpc.result",
          id,
          ok: true,
          data: parsedResult.data,
        };
      } catch (error) {
        const code =
          error instanceof HarnessError
            ? error.code === "connect_failed" || error.code === "disconnected"
              ? "BRIDGE_OFFLINE"
              : error.code === "unknown_session"
                ? "SESSION_NOT_FOUND"
                : error.code === "invalid_request"
                  ? "VALIDATION_ERROR"
                  : error.code === "busy"
                    ? "BUSY"
                    : error.code === "unsupported"
                      ? "UNSUPPORTED"
                      : error.code === "timeout"
                        ? "TIMEOUT"
                        : "INTERNAL_ERROR"
            : "INTERNAL_ERROR";
        const message =
          error instanceof Error ? error.message : String(error);
        return {
          type: "rayucode.rpc.result",
          id,
          ok: false,
          code,
          error: message,
        };
      }
    },
  };
}
