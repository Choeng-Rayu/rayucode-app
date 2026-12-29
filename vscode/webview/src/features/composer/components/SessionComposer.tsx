import { formatSlashResult, inferencePickerStage, isBuiltinClaudeSetupInput, isSkillDispatchCommand, parseSessionSlashRequest, SHOW_USAGE_REQUEST } from "../../../../../../electron/shared/session-slash-requests.js";
import {
  dismissCompactionNotice,
  normalizeTurnNotice,
  readContextUsage,
  refreshContextUsage,
  requestCompaction,
  showContextUsage,
  showTurnNoticeToast,
  toModelAccessPromptPayload,
  useCompactionNotice,
  rememberPrompt,
  usePromptHistory,
} from "@rayu-dev/rayucode-message-ui";
import { chatHistoryQueryKey, discardCompletedTurns } from "@/features/chat";
import { useAttachmentTasks } from "../../../../../../src/lib/use-attachment-tasks.js";
import {
  handleComposerDrag,
  droppedFileUris,
  droppedWorkspaceMentions,
  inferImageMediaType,
  MAX_ATTACHED_IMAGES,
  MAX_ATTACHMENT_BYTES,
  MAX_DROPPED_FILES,
  partitionDroppedFiles,
  readComposerImage,
  readFileDataUrl,
} from "../../../../../../src/lib/composer-drop.js";
import { subagentDraftKey, subagentSelectionHandlers } from "../../../../../../electron/shared/subagent-model-selection.js";
import { activeMention, formatWorkspaceMention, matchWorkspaceMentions, type WorkspaceMention } from "../../../../../../electron/shared/composer-context.js";
import * as React from "react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowUp,
  AtSign,
  Check,
  Clock,
  Image as ImageIcon,
  Lightbulb,
  ListPlus,
  Paperclip,
  Loader2,
  Network,
  Plug,
  Plus,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  EffortLevelSchema,
  type CacheTtl,
  type EditorSelectionView,
  type EffortLevel,
  type ImageAttachmentView,
  type PermissionModeId,
  type ServiceTier,
  type SessionSummaryView,
} from "@shared/vscodeProtocol";
import {
  formatEffortLabel as formatSessionCoreEffortLabel,
  parseSlashInvocation,
} from "@rayu-dev/rayucode-session-core/client";

import {
  Badge,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import {
  callRpc,
  cn,
  onHostMessage,
  prepareForMessage,
  useAppStore,
  type MidTurnSendMode,
} from "@/lib";

import {
  DEFAULT_CHECKOUT,
  DEFAULT_PERMISSION_MODE_ID,
  DEFAULT_PROJECT,
  formatHarnessModelSpec,
  getPermissionMode,
  mergeComposerInjection,
  normalizeEffortLevel,
  parsePermissionModeArg,
} from "../constants";
import {
  modelSettingsQueryOptions,
  useComposerModelCatalog,
  useSlashCommandsCatalog,
  useWorkspaceFilesSearch,
  workspaceFoldersQueryOptions,
} from "../hooks/useComposerData";
import type {
  ComposerMode,
  ComposerSubmitPayload,
  ModelOption,
  SlashCommandItem,
} from "../types";
import { ActiveSelectionPill } from "./ActiveSelectionPill";
import { MentionMenu } from "./MentionMenu";
import { ContextPopover } from "./ContextPopover";
import { ModelEffortPopover } from "./ModelEffortPopover";
import { VoiceMicButton } from "./VoiceMicButton";
import { MidTurnModeMenu } from "./MidTurnModeMenu";
import { PermissionPopover } from "./PermissionPopover";
import { SlashCommandMenu } from "./SlashCommandMenu";

export interface ActiveSlashTrigger {
  slashIndex: number;
  endIndex: number;
  query: string;
}

function clampCursor(value: string, cursor: number): number {
  return Math.max(0, Math.min(cursor, value.length));
}

function resolveTextareaCursor(
  target: HTMLTextAreaElement,
  valueLength: number,
): number {
  const sel = target.selectionStart;
  if (
    typeof sel === "number" &&
    (document.activeElement === target || sel > 0 || valueLength === 0)
  ) {
    return sel;
  }
  return valueLength;
}

export function getActiveSlashTrigger(
  value: string,
  cursor: number = value.length,
): ActiveSlashTrigger | null {
  const safeCursor = clampCursor(value, cursor);
  const beforeCursor = value.slice(0, safeCursor);
  const match = /(?:^|\s)(\/([^\s/]*))$/.exec(beforeCursor);
  if (!match) return null;
  return {
    slashIndex: safeCursor - match[1]!.length,
    endIndex: safeCursor,
    query: match[2] ?? "",
  };
}

export function applySlashSelection(
  value: string,
  trigger: ActiveSlashTrigger,
  insertText: string,
): { nextValue: string; nextCursor: number } {
  const token = insertText.trim();
  const before = value.slice(0, trigger.slashIndex);
  const after = value.slice(trigger.endIndex);
  const needsTrailingSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = needsTrailingSpace ? `${token} ` : token;
  return {
    nextValue: `${before}${inserted}${after}`,
    nextCursor: before.length + inserted.length,
  };
}

function stripSlashRange(
  value: string,
  start: number,
  end: number,
): { nextValue: string; nextCursor: number } {
  const before = value.slice(0, start);
  let after = value.slice(end);
  if (before.length > 0 && /\s$/.test(before) && /^\s/.test(after)) {
    after = after.replace(/^\s+/, "");
  }
  return {
    nextValue: `${before}${after}`,
    nextCursor: before.length,
  };
}

/** The last request for the focus that was met. One can come before the composer is there. */
let servedFocusNonce = 0;

export interface SessionComposerProps {
  ref?: React.Ref<HTMLTextAreaElement>;
  inputRef?: React.Ref<HTMLTextAreaElement>;
  mode?: ComposerMode;
  sessionId?: string | null;
  project?: string;
  checkout?: string;
  onProjectChange?: (project: string, workingDir?: string) => void;
  onCheckoutChange?: (checkout: string) => void;
  modelId?: string;
  modelLabel?: string;
  effort?: EffortLevel | string;
  serviceTier?: ServiceTier;
  cacheTtl?: CacheTtl;
  permissionMode?: PermissionModeId;
  onModelChange?: (model: ModelOption) => void;
  onEffortChange?: (effort: EffortLevel) => void;
  onServiceTierChange?: (tier: ServiceTier) => void;
  onCacheTtlChange?: (ttl: CacheTtl) => void;
  onPermissionModeChange?: (mode: PermissionModeId) => void;
  editorSelection?: EditorSelectionView | null;
  onSubmit?: (payload: ComposerSubmitPayload) => void | Promise<void>;
  onStop?: () => void;
  placeholder?: string;
  disabled?: boolean;
  isSubmitting?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  images?: ImageAttachmentView[];
  onImagesChange?: (images: ImageAttachmentView[]) => void;
  enablePermissionShortcut?: boolean;
  className?: string;
}

export function SessionComposer({
  ref,
  inputRef,
  mode = "home",
  sessionId: controlledSessionId,
  project: controlledProject,
  checkout: controlledCheckout,
  onProjectChange,
  onCheckoutChange,
  modelId: controlledModelId,
  modelLabel: controlledModelLabel,
  effort: controlledEffort,
  serviceTier: controlledServiceTier,
  cacheTtl: controlledCacheTtl,
  permissionMode: controlledPermissionMode,
  onModelChange,
  onEffortChange,
  onServiceTierChange,
  onCacheTtlChange,
  onPermissionModeChange,
  editorSelection: controlledEditorSelection,
  onSubmit,
  onStop,
  placeholder,
  disabled = false,
  isSubmitting: controlledIsSubmitting,
  value: controlledValue,
  onValueChange,
  images: controlledImages,
  onImagesChange,
  enablePermissionShortcut = true,
  className,
}: SessionComposerProps) {
  const queryClient = useQueryClient();

  const storeSessionId = useAppStore((s) => s.activeSessionId);
  const storeProjectPath = useAppStore((s) => s.activeProjectPath);
  const activeDraft = useAppStore((s) => s.activeDraft);
  const updateActiveDraft = useAppStore((s) => s.updateActiveDraft);
  const setActiveProjectPath = useAppStore((s) => s.setActiveProjectPath);
  const storeWorkspaces = useAppStore((s) => s.workspaces);
  const storeEditorSelection = useAppStore((s) => s.editorSelection);
  const setEditorSelection = useAppStore((s) => s.setEditorSelection);
  const storeIsStreamActive = useAppStore((s) => s.isStreamActive);
  const setActiveRoute = useAppStore((s) => s.setActiveRoute);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const setBackgroundDrawerOpen = useAppStore((s) => s.setBackgroundDrawerOpen);
  const composerFocusNonce = useAppStore((s) => s.composerFocusNonce);
  const midTurnSendMode = useAppStore((s) => s.midTurnSendMode);
  const setMidTurnSendMode = useAppStore((s) => s.setMidTurnSendMode);
  const addMidTurnMessage = useAppStore((s) => s.addMidTurnMessage);
  const setQueuePausedForSession = useAppStore(
    (s) => s.setQueuePausedForSession,
  );
  const pendingComposerInjection = useAppStore(
    (s) => s.pendingComposerInjection,
  );
  const consumeComposerInjection = useAppStore(
    (s) => s.consumeComposerInjection,
  );

  const effectiveSessionId =
    mode === "home"
      ? (controlledSessionId ?? null)
      : controlledSessionId !== undefined
        ? controlledSessionId
        : storeSessionId;
  const isDraftSubagentScope = !effectiveSessionId && mode !== "workspace";
  const subagentLoading = !effectiveSessionId && mode === "workspace";
  const draftStagingKey = subagentDraftKey(activeDraft, storeProjectPath);
  const subagentTargetKey = effectiveSessionId
    ? `session:${effectiveSessionId}`
    : isDraftSubagentScope
      ? draftStagingKey
      : `session-loading:${storeProjectPath ?? "pending"}`;
  const stagedSubagentModel = useAppStore(
    (s) =>
      isDraftSubagentScope
        ? s.draftSubagentModels[draftStagingKey]
        : undefined,
  );
  const setDraftSubagentModel = useAppStore((s) => s.setDraftSubagentModel);
  const stagedSubagentEffort = useAppStore(
    (s) =>
      isDraftSubagentScope
        ? s.draftSubagentEfforts[draftStagingKey]
        : undefined,
  );
  const setDraftSubagentEffort = useAppStore(
    (s) => s.setDraftSubagentEffort,
  );
  const draftKey = effectiveSessionId ?? "__home__";
  const storedDraft = useAppStore((s) => s.composerDrafts[draftKey] ?? "");
  const setComposerDraft = useAppStore((s) => s.setComposerDraft);
  const sessionOverrideKey = effectiveSessionId ?? "__draft__";
  const sessionPrefs = useAppStore(
    (s) => s.sessionPrefsBySession[sessionOverrideKey],
  );
  const pendingSessionPrefs = useAppStore((s) =>
    effectiveSessionId ? s.pendingSessionPrefsBySession[effectiveSessionId] : undefined,
  );
  const setSessionPrefs = useAppStore((s) => s.setSessionPrefs);
  const setPendingSessionPrefs = useAppStore((s) => s.setPendingSessionPrefs);
  const clearPendingSessionPrefs = useAppStore(
    (s) => s.clearPendingSessionPrefs,
  );
  const clearSessionPrefField = useAppStore((s) => s.clearSessionPrefField);
  const seedSessionPrefsFromSummary = useAppStore(
    (s) => s.seedSessionPrefsFromSummary,
  );
  const isSubmitting =
    controlledIsSubmitting !== undefined
      ? controlledIsSubmitting
      : storeIsStreamActive;

  const catalog = useComposerModelCatalog(effectiveSessionId);
  const subagentHandlers = subagentSelectionHandlers({
    draft: isDraftSubagentScope,
    ready: Boolean(effectiveSessionId?.trim()),
    stageModel: (model) => setDraftSubagentModel(draftStagingKey, model),
    stageEffort: (effort) => setDraftSubagentEffort(draftStagingKey, effort),
    saveModel: catalog.setSubagentModel,
    saveEffort: catalog.setSubagentEffort,
  });
  const modelSettingsQuery = useQuery(
    modelSettingsQueryOptions(effectiveSessionId),
  );
  const foldersQuery = useQuery(workspaceFoldersQueryOptions());

  React.useEffect(() => {
    return onHostMessage((msg) => {
      if (
        msg.type === "rayucode.session.prefsSync" ||
        msg.type === "rayucode.permission.modeSync"
      ) {
        useAppStore.getState().applyHostMessage(msg);
      }
    });
  }, []);

  const modelsWithCapabilities = React.useMemo(() => {
    const routes = modelSettingsQuery.data?.routes;
    if (!routes || routes.length === 0) return catalog.models;
    return catalog.models.map((m) => {
      const matchedRoute =
        routes.find(
          (r) =>
            (r.modelSpec && r.modelSpec === m.modelSpec) ||
            r.model === m.id ||
            r.id === m.id,
        );
      if (matchedRoute && matchedRoute.supportsFast !== undefined) {
        return { ...m, supportsFast: matchedRoute.supportsFast };
      }
      return m;
    });
  }, [catalog.models, modelSettingsQuery.data?.routes]);

  const workspaces = React.useMemo(() => {
    if (storeWorkspaces.length > 0) return storeWorkspaces;
    return foldersQuery.data?.folders ?? [];
  }, [foldersQuery.data?.folders, storeWorkspaces]);

  const activeWorkspace = React.useMemo(() => {
    const targetPath =
      (!effectiveSessionId ? activeDraft?.workingDir : null) ?? storeProjectPath;
    if (targetPath) {
      const found = workspaces.find((w) => w.path === targetPath);
      if (found) return found;
    }
    return workspaces[0] ?? null;
  }, [activeDraft?.workingDir, effectiveSessionId, storeProjectPath, workspaces]);

  const [uncontrolledImages, setUncontrolledImages] = React.useState<
    ImageAttachmentView[]
  >([]);
  const imagesRef = React.useRef<ImageAttachmentView[]>(
    controlledImages ?? uncontrolledImages,
  );
  const images =
    controlledImages !== undefined ? controlledImages : uncontrolledImages;
  imagesRef.current = images;
  const setImages = React.useCallback(
    (updater: React.SetStateAction<ImageAttachmentView[]>) => {
      const next =
        typeof updater === "function" ? updater(imagesRef.current) : updater;
      imagesRef.current = next;
      if (controlledImages === undefined) {
        setUncontrolledImages(next);
      }
      onImagesChange?.(next);
    },
    [controlledImages, onImagesChange],
  );
  const [selectionIncluded, setSelectionIncluded] = React.useState(true);
  const [plusMenuOpen, setPlusMenuOpen] = React.useState(false);
  const [draggingOver, setDraggingOver] = React.useState(false);
  const dragDepth = React.useRef(0);
  const { isAttaching, runAttachmentTask } = useAttachmentTasks(draftKey, activeWorkspace?.path);
  const [mentionIndex, setMentionIndex] = React.useState(0);
  const [slashIndex, setSlashIndex] = React.useState(0);
  const [cursorPos, setCursorPos] = React.useState<number | null>(null);
  const [pendingCaret, setPendingCaret] = React.useState<{
    pos: number;
    seq: number;
  } | null>(null);
  const [popupDismissedForText, setPopupDismissedForText] = React.useState<
    string | null
  >(null);
  const [deferredNotice, setDeferredNotice] = React.useState<string | null>(
    null,
  );
  const [commandBanner, setCommandBanner] = React.useState<{
    tone: "pending" | "success" | "busy" | "error";
    message: string;
    output?: string;
  } | null>(null);
  const compactionNotice = useCompactionNotice(effectiveSessionId);
  const banner =
    commandBanner ??
    (compactionNotice && {
      tone:
        compactionNotice.status === "running"
          ? ("pending" as const)
          : compactionNotice.status,
      message: compactionNotice.message,
      output: undefined,
    });
  const dismissBanner = () => {
    if (commandBanner) setCommandBanner(null);
    else if (effectiveSessionId) dismissCompactionNotice(effectiveSessionId);
  };
  const slashRequestPending = React.useRef(false);
  const [contextOpen, setContextOpen] = React.useState(false);
  const [modelPickerRequest, setModelPickerRequest] = React.useState<{ stage: "effort" | "list" }>();

  React.useEffect(() => {
    if (!isSubmitting) {
      setDeferredNotice(null);
    }
  }, [isSubmitting]);

  React.useEffect(() => {
    if (commandBanner?.tone !== "success" || commandBanner.output) return;
    const timer = window.setTimeout(() => {
      setCommandBanner(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [commandBanner]);

  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingCursorToEndRef = React.useRef(false);
  const lastConsumedInjectionIdRef = React.useRef<string | null>(null);

  // Hydrate remembered per-session prefs from cached sessions list when switching sessions
  React.useEffect(() => {
    if (!effectiveSessionId) return;
    const listData = queryClient.getQueryData<{
      sessions?: SessionSummaryView[];
    }>(["sessions", "list", { includeArchived: false }]);
    const summary = listData?.sessions?.find(
      (s) => s.sessionId === effectiveSessionId,
    );
    if (summary) {
      seedSessionPrefsFromSummary(summary);
    }
  }, [effectiveSessionId, queryClient, seedSessionPrefsFromSummary]);

  // If a saved model for this session became unavailable (e.g. signed out of its provider),
  // fall back cleanly to the live catalog default without wiping valid selections.
  React.useEffect(() => {
    if (catalog.models.length === 0) return;
    const savedModelId = sessionPrefs?.modelId;
    if (!savedModelId) return;
    const matches = catalog.models.filter(
      (m) => m.modelSpec === savedModelId || m.id === savedModelId,
    );
    const currentMatch =
      matches.find((m) => m.available !== false) ?? matches[0];
    const hasAvailableModel = catalog.models.some(
      (m) => m.available !== false,
    );
    if (
      currentMatch &&
      currentMatch.available === false &&
      hasAvailableModel
    ) {
      clearSessionPrefField(sessionOverrideKey, "modelId");
      clearSessionPrefField(sessionOverrideKey, "modelLabel");
      clearSessionPrefField(sessionOverrideKey, "apiMethod");
    }
  }, [
    catalog.models,
    clearSessionPrefField,
    sessionOverrideKey,
    sessionPrefs?.modelId,
  ]);

  React.useEffect(() => {
    if (composerFocusNonce > servedFocusNonce) {
      servedFocusNonce = composerFocusNonce;
      textareaRef.current?.focus();
    }
  }, [composerFocusNonce]);

  const setTextareaNode = React.useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node;
      for (const targetRef of [ref, inputRef]) {
        if (!targetRef) continue;
        if (typeof targetRef === "function") {
          targetRef(node);
        } else {
          (
            targetRef as React.MutableRefObject<HTMLTextAreaElement | null>
          ).current = node;
        }
      }
    },
    [inputRef, ref],
  );

  const textValue =
    controlledValue !== undefined ? controlledValue : storedDraft;
  const activeProject =
    controlledProject !== undefined
      ? controlledProject
      : (activeWorkspace?.name ?? DEFAULT_PROJECT);
  const activeCheckout =
    controlledCheckout !== undefined
      ? controlledCheckout
      : (activeWorkspace?.branch ?? DEFAULT_CHECKOUT);
  const activeModelId =
    controlledModelId !== undefined
      ? controlledModelId
      : (pendingSessionPrefs?.modelId ??
        sessionPrefs?.modelId ??
        catalog.defaultModelId);
  const matchedActiveModel = React.useMemo(() => {
    if (!activeModelId) return undefined;
    return (
      modelsWithCapabilities.find(
        (m) =>
          (m.modelSpec === activeModelId || m.id === activeModelId) &&
          m.available !== false,
      ) ??
      modelsWithCapabilities.find(
        (m) => m.modelSpec === activeModelId || m.id === activeModelId,
      )
    );
  }, [activeModelId, modelsWithCapabilities]);
  const activeModelLabel =
    controlledModelLabel !== undefined
      ? controlledModelLabel
      : (matchedActiveModel?.label ??
        pendingSessionPrefs?.modelLabel ??
        sessionPrefs?.modelLabel ??
        catalog.defaultModelLabel);
  const activeEffort = normalizeEffortLevel(
    controlledEffort !== undefined
      ? controlledEffort
      : (pendingSessionPrefs?.effort ??
        sessionPrefs?.effort ??
        catalog.defaultEffort),
  );
  const activeServiceTier =
    controlledServiceTier !== undefined
      ? controlledServiceTier
      : (pendingSessionPrefs?.serviceTier ??
        sessionPrefs?.serviceTier ??
        catalog.serviceTier);
  const activeCacheTtl =
    controlledCacheTtl !== undefined
      ? controlledCacheTtl
      : catalog.cacheTtl;
  const storeDefaultPermissionMode = useAppStore(
    (s) => s.defaultPermissionMode,
  );
  const activePermissionMode =
    controlledPermissionMode !== undefined
      ? controlledPermissionMode
      : (pendingSessionPrefs?.permissionMode ??
        sessionPrefs?.permissionMode ??
        storeDefaultPermissionMode ??
        DEFAULT_PERMISSION_MODE_ID);
  const activeModelSupportsFast =
    (matchedActiveModel as { supportsFast?: boolean } | undefined)
      ?.supportsFast !== false;

  const isModelPending = Boolean(
    pendingSessionPrefs?.modelId &&
      pendingSessionPrefs.modelId !== sessionPrefs?.modelId,
  );
  const isEffortPending = Boolean(
    pendingSessionPrefs?.effort &&
      pendingSessionPrefs.effort !== sessionPrefs?.effort,
  );
  const isServiceTierPending = Boolean(
    pendingSessionPrefs?.serviceTier &&
      pendingSessionPrefs.serviceTier !== sessionPrefs?.serviceTier,
  );
  const isPermissionPending = Boolean(
    pendingSessionPrefs?.permissionMode &&
      pendingSessionPrefs.permissionMode !== sessionPrefs?.permissionMode,
  );
  const activeSelection =
    controlledEditorSelection !== undefined
      ? controlledEditorSelection
      : storeEditorSelection;

  // Auto-grow textarea height smoothly up to 180px & place cursor at end after injection
  React.useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(180, Math.max(44, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
    if (pendingCursorToEndRef.current) {
      pendingCursorToEndRef.current = false;
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Ignore if selection API is unavailable
      }
    }
  }, [textValue]);

  React.useLayoutEffect(() => {
    if (!pendingCaret) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const pos = clampCursor(el.value, pendingCaret.pos);
    if (typeof el.setSelectionRange === "function") {
      el.setSelectionRange(pos, pos);
    }
    setCursorPos(pos);
  }, [pendingCaret]);

  const setTextValue = React.useCallback(
    (next: string) => {
      if (next.trim()) prepareForMessage();
      setPopupDismissedForText(null);
      setCommandBanner((prev) => (prev?.tone === "success" ? null : prev));
      if (onValueChange) {
        onValueChange(next);
      } else {
        setComposerDraft(draftKey, next);
      }
    },
    [draftKey, onValueChange, setComposerDraft],
  );

  const effectiveCursor =
    cursorPos === null ? textValue.length : clampCursor(textValue, cursorPos);

  const mentionTrigger =
    popupDismissedForText === textValue ? null : activeMention(textValue, effectiveCursor);

  // Detect `/query` slash command or skill trigger at start or mid-sentence before caret
  const slashTrigger = React.useMemo(() => {
    if (popupDismissedForText === textValue || mentionTrigger) return null;
    return getActiveSlashTrigger(textValue, effectiveCursor);
  }, [effectiveCursor, mentionTrigger, popupDismissedForText, textValue]);

  const filesSearchQuery = useWorkspaceFilesSearch(
    mentionTrigger?.query ?? "",
    Boolean(mentionTrigger),
    effectiveSessionId,
    activeWorkspace?.path,
  );
  const slashCatalog = useSlashCommandsCatalog(
    slashTrigger?.query ?? "",
    Boolean(slashTrigger),
    effectiveSessionId,
  );

  const mentionEntries = React.useMemo(() => {
    const { files = [], folders = [] } = filesSearchQuery.data ?? {};
    const entry = (path: string, isDirectory: boolean): WorkspaceMention => ({
      path,
      name: path.split(/[\\/]/).pop() ?? path,
      isDirectory,
    });
    return matchWorkspaceMentions([
      ...files.map((path) => entry(path, false)),
      ...folders.map((path) => entry(path, true)),
    ], mentionTrigger?.query ?? "", 12);
  }, [filesSearchQuery.data, mentionTrigger?.query]);

  React.useEffect(() => {
    setMentionIndex(0);
  }, [mentionTrigger?.query]);

  React.useEffect(() => {
    setSlashIndex(0);
  }, [slashTrigger?.query]);

  const handleSelectMention = (entry: WorkspaceMention) => {
    if (!mentionTrigger) return;
    const prefix = textValue.slice(0, mentionTrigger.tokenStart);
    const suffix = textValue.slice(mentionTrigger.tokenEnd);
    const inserted = formatWorkspaceMention(entry.path, entry.isDirectory);
    const next = `${prefix}${inserted}${/^\s/.test(suffix) ? "" : " "}${suffix}`;
    const nextCaret = prefix.length + inserted.length + 1;
    setTextValue(next);
    setPendingCaret((prev) => ({ pos: nextCaret, seq: (prev?.seq ?? 0) + 1 }));
  };

  const executeSlashCommand = React.useCallback(
    async (
      rawInput: string,
      onFollowUpPrompt?: (prompt: string, permissionMode: PermissionModeId, preserveDraft: boolean) => void,
    ): Promise<boolean> => {
      let parsed = parseSlashInvocation(
        rawInput,
        slashCatalog.commandDescriptors,
        slashCatalog.skillDescriptors,
      );
      if (parsed.kind === "plain_prompt") {
        const shortcutMatch = /^\/(orchestrator|mode)(?:\s+([\s\S]*))?$/i.exec(
          rawInput.trimEnd(),
        );
        if (shortcutMatch) {
          const cmd = shortcutMatch[1]!.toLowerCase();
          const rawArgs = (shortcutMatch[2] ?? "").trim();
          parsed = {
            kind: "api_request",
            req: "set_permission_mode",
            slashName: cmd,
            rawArgs,
            params:
              cmd === "orchestrator"
                ? rawArgs
                  ? { mode: "orchestrator", prompt: rawArgs }
                  : { mode: "orchestrator" }
                : rawArgs
                  ? { mode: rawArgs }
                  : {},
          };
        }
      }
      if (parsed.kind === "plain_prompt" || parsed.kind === "skill_prompt") {
        return false;
      }

      if (parsed.kind === "api_request" && parsed.req === SHOW_USAGE_REQUEST) {
        setTextValue("");
        setCursorPos(0);
        setCommandBanner(null);
        useAppStore.getState().openSettingsSection("account");
        return true;
      }

      if (slashRequestPending.current) return true;

      const pickerStage = parsed.kind === "api_request"
        ? inferencePickerStage({ kind: "api_request", req: parsed.req })
        : undefined;
      if (pickerStage && !parsed.rawArgs) {
        setTextValue("");
        setCursorPos(0);
        setCommandBanner(null);
        setModelPickerRequest({ stage: pickerStage });
        return true;
      }

      const matchedDescriptor = slashCatalog.commandDescriptors.find(
        (cmd) => cmd.name.toLowerCase() === parsed.slashName.toLowerCase(),
      );
      const allowsPreSession =
        parsed.kind === "api_request" && parsed.req === "set_permission_mode";
      if (
        matchedDescriptor?.requires_session &&
        !effectiveSessionId &&
        !allowsPreSession
      ) {
        setCommandBanner({
          tone: "error",
          message: `/${parsed.slashName} requires an active chat session.`,
        });
        return true;
      }

      const activeSessionAtSubmit = useAppStore.getState().activeSessionId;
      const submittedDraft = textareaRef.current?.value;
      const isCurrentSession = () => useAppStore.getState().activeSessionId === activeSessionAtSubmit;
      const isCurrentCommandDraft = () => isCurrentSession() && textareaRef.current?.value === submittedDraft;
      const consumeCommandDraft = () => {
        if (isCurrentCommandDraft()) {
          setTextValue("");
          setCursorPos(0);
        }
      };

      if (parsed.kind === "api_request") {
        slashRequestPending.current = true;
        setCommandBanner({
          tone: "pending",
          message: `Running /${parsed.slashName}...`,
        });
        try {
          switch (parsed.req) {
            case "compact": {
              if (!effectiveSessionId) {
                setCommandBanner({
                  tone: "error",
                  message: "/compact requires an active chat session.",
                });
                return true;
              }
              const res = await requestCompaction(
                effectiveSessionId,
                () =>
                  callRpc("workspace.compact", {
                    sessionId: effectiveSessionId,
                    ...(parsed.rawArgs.trim() ? { instructions: parsed.rawArgs.trim() } : {}),
                  }),
                { turnRunning: isSubmitting },
              );
              if (!res) {
                consumeCommandDraft();
                setCommandBanner(null);
                return true;
              }
              if (!res.ok) {
                setCommandBanner({
                  tone: res.code === "busy" ? "busy" : "error",
                  message: res.message || "Failed to compact context.",
                });
                return true;
              }
              consumeCommandDraft();
              setCommandBanner({
                tone: "success",
                ...formatSlashResult(parsed.slashName, res.message || "Compaction requested"),
              });
              return true;
            }
            case "set_model": {
              const targetModel =
                typeof parsed.params.model === "string"
                  ? parsed.params.model.trim()
                  : "";
              if (!targetModel) {
                setCommandBanner({
                  tone: "error",
                  message: "Specify a model ID (e.g. /model claude-opus-5-5).",
                });
                return true;
              }
              if (effectiveSessionId) {
                const res = await callRpc("sessions.setModel", {
                  sessionId: effectiveSessionId,
                  model: targetModel,
                });
                if (res.deferred || (!res.ok && res.code === "busy")) {
                  setPendingSessionPrefs(effectiveSessionId, {
                    modelId: targetModel,
                    modelLabel: targetModel,
                  });
                  setDeferredNotice("Applies on next turn");
                  setCommandBanner({
                    tone: "busy",
                    message: res.message || "Applies on next turn",
                  });
                  consumeCommandDraft();
                  return true;
                }
                if (!res.ok) {
                  setCommandBanner({
                    tone: "error",
                    message: res.message || `Failed to switch model to ${targetModel}.`,
                  });
                  return true;
                }
              }
              setSessionPrefs(sessionOverrideKey, {
                modelId: targetModel,
                modelLabel: targetModel,
              });
              if (!effectiveSessionId) {
                updateActiveDraft({ model: targetModel });
              }
              consumeCommandDraft();
              setCommandBanner({
                tone: "success",
                message: `Model switched to ${targetModel}`,
              });
              return true;
            }
            case "set_reasoning_effort": {
              const targetEffort =
                typeof parsed.params.effort === "string"
                  ? parsed.params.effort.trim().toLowerCase()
                  : "";
              if (!targetEffort) {
                setCommandBanner({
                  tone: "error",
                  message: "Specify a reasoning effort (e.g. /effort high).",
                });
                return true;
              }
              const effort = EffortLevelSchema.safeParse(targetEffort === "x-high" ? "xhigh" : targetEffort);
              if (!effort.success) {
                setCommandBanner({ tone: "error", message: `Unknown reasoning effort "${targetEffort}".` });
                return true;
              }
              if (effectiveSessionId) {
                const res = await callRpc("sessions.setEffort", {
                  sessionId: effectiveSessionId,
                  effort: effort.data,
                });
                if (res.deferred || (!res.ok && res.code === "busy")) {
                  setPendingSessionPrefs(effectiveSessionId, {
                    effort: effort.data,
                  });
                  setDeferredNotice("Applies on next turn");
                  setCommandBanner({
                    tone: "busy",
                    message: res.message || "Applies on next turn",
                  });
                  consumeCommandDraft();
                  return true;
                }
                if (!res.ok) {
                  setCommandBanner({
                    tone: "error",
                    message: res.message || `Failed to set reasoning effort to ${targetEffort}.`,
                  });
                  return true;
                }
              }
              setSessionPrefs(sessionOverrideKey, { effort: effort.data });
              if (!effectiveSessionId) {
                updateActiveDraft({ reasoningEffort: effort.data });
              }
              consumeCommandDraft();
              setCommandBanner({
                tone: "success",
                message: `Reasoning effort set to ${formatSessionCoreEffortLabel(targetEffort, "header")}`,
              });
              return true;
            }
            case "set_permission_mode": {
              const isOrchestratorShortcut =
                parsed.slashName.toLowerCase() === "orchestrator";
              const modeRaw = isOrchestratorShortcut
                ? "orchestrator"
                : typeof parsed.params.mode === "string"
                  ? parsed.params.mode.trim()
                  : "";
              if (!modeRaw) {
                setCommandBanner({
                  tone: "error",
                  message: `Usage: /${parsed.slashName} ${matchedDescriptor?.arg_hint ?? "default|accept_edits|plan|full_manage|orchestrator"}`,
                });
                return true;
              }
              const uiMode = parsePermissionModeArg(modeRaw);
              if (!uiMode) {
                setCommandBanner({
                  tone: "error",
                  message: `Unknown permission mode "${modeRaw}". Choose default, accept_edits, plan, full_manage, or orchestrator.`,
                });
                return true;
              }
              const modeLabel = getPermissionMode(
                uiMode,
                slashCatalog.permissionModes,
              ).label;
              if (effectiveSessionId) {
                const res = await callRpc("sessions.setPermissionMode", {
                  sessionId: effectiveSessionId,
                  mode: uiMode,
                });
                if (res && res.deferred) {
                  setPendingSessionPrefs(effectiveSessionId, {
                    permissionMode: uiMode,
                  });
                  onPermissionModeChange?.(uiMode);
                  setDeferredNotice("Applies on next turn");
                  setCommandBanner({
                    tone: "busy",
                    message: `Permission mode set to ${modeLabel} (applies on next turn)`,
                  });
                  consumeCommandDraft();
                  return true;
                }
                if (res && res.ok === false) {
                  setCommandBanner({
                    tone: "error",
                    message: `RayuCode rejected permission mode ${modeLabel}.`,
                  });
                  return true;
                }
                clearPendingSessionPrefs(effectiveSessionId, "permissionMode");
              }
              setSessionPrefs(sessionOverrideKey, { permissionMode: uiMode });
              if (!effectiveSessionId) {
                updateActiveDraft({ permissionMode: uiMode });
              }
              onPermissionModeChange?.(uiMode);
              const trailingPrompt = isOrchestratorShortcut
                ? String(parsed.params.prompt ?? parsed.rawArgs ?? "").trim()
                : "";
              const preserveDraft = !isCurrentCommandDraft();
              consumeCommandDraft();
              if (trailingPrompt && onFollowUpPrompt && isCurrentSession()) {
                setCommandBanner(null);
                onFollowUpPrompt(trailingPrompt, uiMode, preserveDraft);
                return true;
              }
              setCommandBanner({
                tone: "success",
                message: `Permission mode set to ${modeLabel}`,
              });
              return true;
            }
            default: {
              const request = parseSessionSlashRequest(parsed.req, parsed.params, parsed.slashName);
              if (!effectiveSessionId) {
                throw new Error(`/${parsed.slashName} requires an active chat session.`);
              }
              const { session } = await callRpc("sessions.runSlashRequest", {
                sessionId: effectiveSessionId,
                request,
              });
              if (request.req === "rewind") {
                refreshContextUsage(effectiveSessionId);
                discardCompletedTurns(effectiveSessionId);
                void queryClient.invalidateQueries({ queryKey: chatHistoryQueryKey(effectiveSessionId) });
              }
              if (useAppStore.getState().activeSessionId === effectiveSessionId) {
                if (session) {
                  if (request.req === "fork_session") {
                    await callRpc("sessions.attach", { sessionId: session.sessionId });
                    if (!isCurrentSession()) {
                      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
                      return true;
                    }
                  }
                  consumeCommandDraft();
                  setActiveSession(session.sessionId, session.title);
                } else if (request.req === "rename_session" || (request.req === "set_session_saved" && request.label)) {
                  useAppStore.getState().setActiveSessionTitle(
                    request.req === "rename_session" ? request.title : request.label ?? null,
                  );
                }
              }
              void queryClient.invalidateQueries({ queryKey: ["sessions"] });
              if (!session) consumeCommandDraft();
              setCommandBanner({ tone: "success", message: `Ran /${parsed.slashName}` });
              return true;
            }
          }
        } catch (error) {
          const msg =
            error instanceof Error ? error.message : String(error);
          setCommandBanner({
            tone: "error",
            message: msg,
          });
          // Preserve user input on validation/execution error so they can fix typos immediately
          return true;
        } finally {
          slashRequestPending.current = false;
        }
      }

      // runtime_command
      if (parsed.command === "background" && parsed.args.length === 0) {
        setBackgroundDrawerOpen(true);
        setTextValue("");
        setCursorPos(0);
        return true;
      }
      // The panel of the context circle shows both, and more.
      if (
        effectiveSessionId &&
        (parsed.command === "context" ||
          (parsed.command === "autocompact" && parsed.args.length === 0))
      ) {
        setContextOpen(true);
        setTextValue("");
        setCursorPos(0);
        return true;
      }
      if ((parsed.command === "mcp" || parsed.command === "skills") && parsed.args.length === 0) {
        setActiveRoute("plugins");
        setTextValue("");
        setCursorPos(0);
        return true;
      }

      slashRequestPending.current = true;
      setCommandBanner({
        tone: "pending",
        message: `Running /${parsed.slashName}...`,
      });
      try {
        const res = await callRpc("sessions.runtimeCommand", {
          sessionId: effectiveSessionId ?? undefined,
          command: parsed.command,
          args: parsed.args,
        });
        if (!res.ok) {
          setCommandBanner({
            tone: res.code === "busy" ? "busy" : "error",
            message:
              res.code === "busy"
                ? res.message || `/${parsed.slashName} is unavailable while the session is busy.`
                : res.message || `Command /${parsed.slashName} failed.`,
          });
          return true;
        }
        if (parsed.command === "refresh_model_list" || parsed.command === "skills" || parsed.command === "mcp") {
          void queryClient.invalidateQueries({ queryKey: ["composer"] });
          void queryClient.invalidateQueries({ queryKey: ["plugins"] });
        }
        consumeCommandDraft();
        if (parsed.command === "autocompact" && effectiveSessionId) {
          showContextUsage(effectiveSessionId, readContextUsage(res.data));
          setCommandBanner({ tone: "success", message: res.message?.split("\n")[0] ?? "" });
          return true;
        }
        setCommandBanner({
          tone: "success",
          ...formatSlashResult(parsed.slashName, res.message, res.data),
        });
        return true;
      } catch (error) {
        setCommandBanner({
          tone: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        return true;
      } finally {
        slashRequestPending.current = false;
      }
    },
    [
      clearPendingSessionPrefs,
      effectiveSessionId,
      isSubmitting,
      onPermissionModeChange,
      queryClient,
      sessionOverrideKey,
      setActiveRoute,
      setActiveSession,
      setBackgroundDrawerOpen,
      setPendingSessionPrefs,
      setSessionPrefs,
      setTextValue,
      slashCatalog.commandDescriptors,
      slashCatalog.permissionModes,
      slashCatalog.skillDescriptors,
      updateActiveDraft,
    ],
  );

  const submitWithTextRef = React.useRef<
    | ((
        rawText: string,
        useAlternateMidTurnMode?: boolean,
        overrides?: {
          editorSelection?: EditorSelectionView | null;
          selectionIncluded?: boolean;
          permissionMode?: PermissionModeId;
          preserveDraft?: boolean;
          skipSlashCheck?: boolean;
        },
      ) => void)
    | null
  >(null);

  const handleSelectSlashCommand = React.useCallback(
    (item: SlashCommandItem, options?: { completeOnly?: boolean }) => {
      const insertSlashToken = () => {
        if (slashTrigger) {
          const applied = applySlashSelection(
            textValue,
            slashTrigger,
            item.insertText,
          );
          setTextValue(applied.nextValue);
          setPendingCaret((prev) => ({
            pos: applied.nextCursor,
            seq: (prev?.seq ?? 0) + 1,
          }));
          return;
        }
        const fallbackText = item.insertText.endsWith(" ")
          ? item.insertText
          : `${item.insertText} `;
        setTextValue(fallbackText);
        setPendingCaret((prev) => ({
          pos: fallbackText.length,
          seq: (prev?.seq ?? 0) + 1,
        }));
      };

      const opensPicker = Boolean(inferencePickerStage(item.dispatch));
      const isSkillCommand = isSkillDispatchCommand(item.dispatch);
      // Mid-sentence completion (e.g. "Please /rev") or Tab completion always splices the token
      if (
        options?.completeOnly ||
        images.length > 0 ||
        (slashTrigger && slashTrigger.slashIndex > 0) ||
        item.kind === "skill" ||
        Boolean(item.argHint && !opensPicker && !isSkillCommand) ||
        Boolean(slashTrigger && textValue.slice(slashTrigger.endIndex).trim())
      ) {
        insertSlashToken();
        return;
      }

      // Session-gated check before dispatch
      if (item.requiresSession && !effectiveSessionId && !opensPicker) {
        setCommandBanner({
          tone: "error",
          message: `${item.command} requires an active chat session.`,
        });
        return;
      }

      // Built-in AI workflow commands (e.g. `/claude-code`, `/claude-desktop`)
      // submit straight to the agent as a prompt turn without attaching editor selection.
      if (isSkillCommand) {
        submitWithTextRef.current?.(item.command, false, {
          skipSlashCheck: true,
          selectionIncluded: false,
        });
        return;
      }

      // At start of composer with no arg_hint: dispatch immediately via parseSlashInvocation
      void executeSlashCommand(item.command);
    },
    [effectiveSessionId, executeSlashCommand, images.length, setTextValue, slashTrigger, textValue],
  );

  const handleModelSelect = React.useCallback(
    (model: ModelOption) => {
      const spec =
        model.modelSpec ||
        formatHarnessModelSpec(model.id, model.provider, model.apiMethod) ||
        model.id;
      if (effectiveSessionId && isSubmitting) {
        setPendingSessionPrefs(effectiveSessionId, {
          modelId: spec,
          modelLabel: model.label,
          apiMethod: model.apiMethod,
        });
      } else {
        setSessionPrefs(sessionOverrideKey, {
          modelId: spec,
          modelLabel: model.label,
          apiMethod: model.apiMethod,
        });
      }
      if (!effectiveSessionId) {
        updateActiveDraft({ model: spec });
      }
      onModelChange?.(model);
    },
    [
      effectiveSessionId,
      isSubmitting,
      onModelChange,
      sessionOverrideKey,
      setPendingSessionPrefs,
      setSessionPrefs,
      updateActiveDraft,
    ],
  );

  const handleEffortSelect = React.useCallback(
    (nextEffort: EffortLevel) => {
      if (effectiveSessionId && isSubmitting) {
        setPendingSessionPrefs(effectiveSessionId, { effort: nextEffort });
      } else {
        setSessionPrefs(sessionOverrideKey, { effort: nextEffort });
      }
      if (!effectiveSessionId) {
        updateActiveDraft({ reasoningEffort: nextEffort });
      }
      onEffortChange?.(nextEffort);
    },
    [
      effectiveSessionId,
      isSubmitting,
      onEffortChange,
      sessionOverrideKey,
      setPendingSessionPrefs,
      setSessionPrefs,
      updateActiveDraft,
    ],
  );

  const handleServiceTierSelect = React.useCallback(
    (nextTier: ServiceTier) => {
      if (effectiveSessionId && isSubmitting) {
        setPendingSessionPrefs(effectiveSessionId, { serviceTier: nextTier });
      } else {
        setSessionPrefs(sessionOverrideKey, { serviceTier: nextTier });
      }
      onServiceTierChange?.(nextTier);
    },
    [
      effectiveSessionId,
      isSubmitting,
      onServiceTierChange,
      sessionOverrideKey,
      setPendingSessionPrefs,
      setSessionPrefs,
    ],
  );

  const handleCacheTtlSelect = React.useCallback(
    (nextTtl: CacheTtl) => {
      void catalog.setCacheTtl(nextTtl).catch(() => {});
      onCacheTtlChange?.(nextTtl);
    },
    [catalog, onCacheTtlChange],
  );

  const handlePermissionSelect = React.useCallback(
    (nextMode: PermissionModeId) => {
      if (effectiveSessionId && isSubmitting) {
        if (nextMode === sessionPrefs?.permissionMode) {
          clearPendingSessionPrefs(effectiveSessionId, "permissionMode");
        } else {
          setPendingSessionPrefs(effectiveSessionId, {
            permissionMode: nextMode,
          });
        }
      } else {
        setSessionPrefs(sessionOverrideKey, { permissionMode: nextMode });
        if (effectiveSessionId) {
          clearPendingSessionPrefs(effectiveSessionId, "permissionMode");
        }
      }
      if (!effectiveSessionId) {
        updateActiveDraft({ permissionMode: nextMode });
      }
      onPermissionModeChange?.(nextMode);
    },
    [
      clearPendingSessionPrefs,
      effectiveSessionId,
      isSubmitting,
      onPermissionModeChange,
      sessionOverrideKey,
      sessionPrefs?.permissionMode,
      setPendingSessionPrefs,
      setSessionPrefs,
      updateActiveDraft,
    ],
  );

  const attachImages = (files: File[]) => runAttachmentTask(async (isCurrent) => {
    const loaded = (
      await Promise.all(files.slice(0, MAX_ATTACHED_IMAGES).map(readComposerImage))
    ).filter((image): image is NonNullable<typeof image> => image !== null);
    if (!isCurrent()) return;
    if (loaded.length < files.length || imagesRef.current.length + loaded.length > MAX_ATTACHED_IMAGES) {
      toast.error("Some images could not be attached. Use up to 10 images, 10 MB each.");
    }
    if (loaded.length > 0) {
      setImages((prev) => [...prev, ...loaded].slice(0, MAX_ATTACHED_IMAGES));
    }
  });

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const imageFiles = Array.from(event.clipboardData.files).filter(inferImageMediaType);
    if (imageFiles.length === 0) return;
    if (!event.clipboardData.getData?.("text/plain")) event.preventDefault();
    void attachImages(imageFiles);
  };

  const attachDrop = (data: DataTransfer) => runAttachmentTask(async (isCurrent) => {
    const workspaceMentions = droppedWorkspaceMentions(data);
    if (workspaceMentions.length > 0) {
      if (!isCurrent()) return;
      const mentions = workspaceMentions.map(({ path, isDirectory }) =>
        formatWorkspaceMention(path, isDirectory),
      );
      const textarea = textareaRef.current;
      if (mentions.length && textarea) {
        const next = mergeComposerInjection(textarea.value, { id: "file-drop", mentions });
        setTextValue(next);
        setPendingCaret((prev) => ({ pos: next.length, seq: (prev?.seq ?? 0) + 1 }));
      }
      return;
    }

    const { files, directoryNames } = partitionDroppedFiles(data);
    const nativePaths = droppedFileUris(data);
    const imageFiles = files.filter(inferImageMediaType);
    if (imageFiles.length) void attachImages(imageFiles);

    try {
      const references = nativePaths.length
        ? await callRpc("workspace.resolveDroppedReferences", { paths: nativePaths.slice(0, 100) })
        : [];
      const resolvedDirNames = new Set(
        references
          .filter((ref) => ref.isDirectory)
          .map((ref) => ref.path.split(/[\\/]/).filter(Boolean).pop() ?? ""),
      );
      const imports: Array<{ name: string; base64: string }> = [];
      let remainingBytes = MAX_ATTACHMENT_BYTES;
      let skipped = 0;
      for (const file of files) {
        if (inferImageMediaType(file)) continue;
        // Browsers without webkitGetAsEntry may surface dropped folders in
        // data.files as 0-byte typeless File handles alongside text/uri-list.
        // Skip before FileReader so we never upload a bogus 0-byte blob.
        if (file.size === 0 && !file.type && resolvedDirNames.has(file.name)) {
          continue;
        }
        if (file.size > remainingBytes || imports.length >= MAX_DROPPED_FILES) {
          skipped++;
          continue;
        }
        const url = await readFileDataUrl(file);
        if (url === null) {
          skipped++;
          continue;
        }
        imports.push({ name: file.name, base64: url.slice(url.indexOf(",") + 1) });
        remainingBytes -= file.size;
      }
      if (!isCurrent()) return;
      const result = imports.length
        ? await callRpc("workspace.importDroppedFiles", { files: imports })
        : { paths: [], failed: [] };
      if (!isCurrent()) return;
      const unresolvedDirectories = directoryNames.size > 0 && references.every((ref) => !ref.isDirectory);
      if (
        skipped ||
        result.failed.length ||
        unresolvedDirectories ||
        (nativePaths.length > 0 && references.length === 0)
      ) {
        toast.error(
          unresolvedDirectories
            ? "Dropped folders require a file path URI to attach. Hold Shift while dragging from VS Code Explorer, or drag from your file manager."
            : "Some dropped files could not be attached. File imports accept up to 10 files and 10 MB total.",
        );
      }
      const mentions = [
        ...references.map(({ path, isDirectory }) => formatWorkspaceMention(path, isDirectory)),
        ...result.paths.map((path) => formatWorkspaceMention(path)),
      ];
      const textarea = textareaRef.current;
      if (mentions.length && textarea) {
        const next = mergeComposerInjection(textarea.value, { id: "file-drop", mentions });
        setTextValue(next);
        setPendingCaret((prev) => ({ pos: next.length, seq: (prev?.seq ?? 0) + 1 }));
      }
    } catch (error) {
      if (isCurrent()) {
        toast.error(error instanceof Error ? error.message : "Could not attach dropped files.");
      }
    }
  });
  const handleDrag = (event: React.DragEvent<HTMLDivElement>) => {
    handleComposerDrag(event, dragDepth, setDraggingOver, (data) => {
      void attachDrop(data);
    }, true);
  };

  const submitWithText = React.useCallback(
    (
      rawText: string,
      useAlternateMidTurnMode = false,
      overrides?: {
        editorSelection?: EditorSelectionView | null;
        selectionIncluded?: boolean;
        permissionMode?: PermissionModeId;
        preserveDraft?: boolean;
        skipSlashCheck?: boolean;
      },
    ) => {
      const trimmed = rawText.trim();
      if (disabled || isAttaching) return;
      if (!trimmed && images.length === 0) return;
      if (!overrides?.skipSlashCheck) rememberPrompt(trimmed, effectiveSessionId);

      const resolvedPermissionMode =
        overrides?.permissionMode ?? activePermissionMode;
      const suppressEditorSelection = isBuiltinClaudeSetupInput(rawText);
      const resolvedSelection = suppressEditorSelection
        ? null
        : overrides?.editorSelection !== undefined
          ? overrides.editorSelection
          : activeSelection;
      const resolvedSelectionIncluded = suppressEditorSelection
        ? false
        : overrides?.selectionIncluded !== undefined
          ? overrides.selectionIncluded
          : selectionIncluded;

      // Route leading slash/skill commands through packages/session-core parseSlashInvocation
      if (images.length === 0 && !overrides?.skipSlashCheck) {
        const parsed = parseSlashInvocation(
          rawText,
          slashCatalog.commandDescriptors,
          slashCatalog.skillDescriptors,
        );
        const isModeShortcut =
          parsed.kind === "plain_prompt" &&
          /^\/(orchestrator|mode)(?:\s+[\s\S]*)?$/i.test(rawText.trimEnd());
        if (
          parsed.kind === "api_request" ||
          parsed.kind === "runtime_command" ||
          isModeShortcut
        ) {
          void executeSlashCommand(rawText, (followUp, nextMode, preserveDraft) => {
            submitWithText(followUp, false, {
              permissionMode: nextMode,
              preserveDraft,
              skipSlashCheck: true,
            });
          });
          return;
        }
      }

      const matchedModels = catalog.models.filter(
        (m) => m.modelSpec === activeModelId || m.id === activeModelId,
      );
      const activeModelOption =
        matchedModels.find((m) => m.available !== false) ?? matchedModels[0];
      const resolvedModelSpec =
        activeModelOption?.modelSpec ||
        (activeModelOption
          ? formatHarnessModelSpec(
              activeModelOption.id,
              activeModelOption.provider,
              activeModelOption.apiMethod,
            )
          : formatHarnessModelSpec(activeModelId)) ||
        activeModelId;

      if (isSubmitting) {
        if (!effectiveSessionId) return;
        const effectiveMidTurnMode: MidTurnSendMode = useAlternateMidTurnMode
          ? midTurnSendMode === "steer"
            ? "queue"
            : "steer"
          : midTurnSendMode;
        const attachedImages = images.length > 0 ? images : undefined;

        if (effectiveMidTurnMode === "steer") {
          const steerText = trimmed || "[Image attachment]";
          const clientId = `si_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          addMidTurnMessage({
            id: clientId,
            sessionId: effectiveSessionId,
            mode: "steer",
            text: steerText,
            createdAtMs: Date.now(),
            images: attachedImages,
          });
          void callRpc("sessions.softInterrupt", {
            sessionId: effectiveSessionId,
            text: steerText,
            urgent: false,
            clientId,
            ...(attachedImages ? { images: attachedImages } : {}),
          }).catch(() => {
            useAppStore
              .getState()
              .removeMidTurnMessage(effectiveSessionId, clientId);
            if (!overrides?.preserveDraft) setTextValue(rawText);
          });
          if (!overrides?.preserveDraft) {
            setTextValue("");
            setImages([]);
          }
          return;
        }

        const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        addMidTurnMessage({
          id,
          sessionId: effectiveSessionId,
          mode: "queue",
          workingDir: storeProjectPath ?? activeWorkspace?.path ?? undefined,
          text: trimmed,
          createdAtMs: Date.now(),
          images: attachedImages,
          editorSelection:
            resolvedSelection && resolvedSelectionIncluded
              ? resolvedSelection
              : null,
          modelSpec: resolvedModelSpec,
          apiMethod: activeModelOption?.apiMethod,
          effort: activeModelOption?.supportedEfforts?.length === 0 ? undefined : activeEffort,
          permissionMode: resolvedPermissionMode,
          serviceTier: activeServiceTier,
          cacheTtl: activeCacheTtl,
        });
        setQueuePausedForSession(effectiveSessionId, false);
        if (!overrides?.preserveDraft) {
          setTextValue("");
          setImages([]);
        }
        return;
      }

      const payload: ComposerSubmitPayload = {
        prompt: trimmed,
        images: images.length > 0 ? images : undefined,
        project: activeProject,
        workingDir: storeProjectPath ?? activeWorkspace?.path ?? undefined,
        checkout: activeCheckout,
        modelId: resolvedModelSpec,
        modelSpec: resolvedModelSpec,
        modelLabel: activeModelLabel,
        apiMethod: activeModelOption?.apiMethod,
        effort: activeModelOption?.supportedEfforts?.length === 0 ? undefined : activeEffort,
        serviceTier: activeServiceTier,
        cacheTtl: activeCacheTtl,
        permissionMode: resolvedPermissionMode,
        subagentDraftKey: isDraftSubagentScope ? draftStagingKey : undefined,
        editorSelection:
          resolvedSelection && resolvedSelectionIncluded
            ? resolvedSelection
            : null,
        selectionIncluded: Boolean(
          resolvedSelection && resolvedSelectionIncluded,
        ),
      };

      if (!overrides?.preserveDraft) {
        setTextValue("");
        setImages([]);
      }
      void Promise.resolve(onSubmit?.(payload)).catch((error) => {
        const state = useAppStore.getState();
        const draftKey = effectiveSessionId ?? "__home__";
        if (!overrides?.preserveDraft && !state.composerDrafts[draftKey]) {
          state.setComposerDraft(draftKey, rawText);
          setTextValue(rawText);
        }
        if (!overrides?.preserveDraft) {
          setImages((current) => current.length ? current : payload.images ?? []);
        }
        const notice = normalizeTurnNotice(error, {
          fallbackMessage: "Rayu could not submit the prompt.",
        });
        if (notice.category === "model_access") {
          state.openModelAccessPrompt(
            toModelAccessPromptPayload(notice, effectiveSessionId ?? undefined),
          );
          return;
        }
        showTurnNoticeToast(toast, notice);
      });
    },
    [
      activeCacheTtl,
      activeCheckout,
      activeEffort,
      activeModelId,
      activeModelLabel,
      activePermissionMode,
      activeProject,
      activeSelection,
      activeServiceTier,
      activeWorkspace?.path,
      addMidTurnMessage,
      catalog.models,
      disabled,
      effectiveSessionId,
      isDraftSubagentScope,
      draftStagingKey,
      executeSlashCommand,
      images,
      isAttaching,
      isSubmitting,
      midTurnSendMode,
      onSubmit,
      selectionIncluded,
      setQueuePausedForSession,
      setTextValue,
      slashCatalog.commandDescriptors,
      slashCatalog.skillDescriptors,
      storeProjectPath,
    ],
  );
  submitWithTextRef.current = submitWithText;

  const triggerSubmit = React.useCallback(
    (useAlternateMidTurnMode = false) => {
      submitWithText(textValue, useAlternateMidTurnMode);
    },
    [submitWithText, textValue],
  );

  // Atomically consume pending host composer injections across both controlled (HomePage) and uncontrolled (Workspace) composers.
  React.useEffect(() => {
    if (!pendingComposerInjection || (pendingComposerInjection.autoSubmit && isAttaching)) return;
    if (lastConsumedInjectionIdRef.current === pendingComposerInjection.id) {
      return;
    }
    if (
      useAppStore.getState().pendingComposerInjection?.id !==
      pendingComposerInjection.id
    ) {
      return;
    }
    lastConsumedInjectionIdRef.current = pendingComposerInjection.id;

    const injection = pendingComposerInjection;
    const nextText = mergeComposerInjection(textValue, injection);
    setTextValue(nextText);

    if (injection.selection) {
      setSelectionIncluded(true);
    }

    consumeComposerInjection(injection.id);

    const el = textareaRef.current;
    if (el) {
      el.focus();
      pendingCursorToEndRef.current = true;
      const end = nextText.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Ignore if selection API is unavailable
      }
    }

    if (
      injection.autoSubmit === true &&
      !isSubmitting &&
      !disabled &&
      nextText.trim().length > 0
    ) {
      submitWithText(nextText, false, {
        editorSelection:
          injection.selection !== undefined
            ? injection.selection
            : activeSelection,
        selectionIncluded: injection.selection ? true : selectionIncluded,
      });
    }
  }, [
    activeSelection,
    consumeComposerInjection,
    disabled,
    isAttaching,
    isSubmitting,
    pendingComposerInjection,
    selectionIncluded,
    setTextValue,
    submitWithText,
    textValue,
  ]);

  const recallPrompt = usePromptHistory({
    chat: effectiveSessionId,
    getSavedPrompts: () =>
      (effectiveSessionId
        ? queryClient.getQueryData<{ userPrompt: string }[]>(chatHistoryQueryKey(effectiveSessionId))
        : undefined
      )?.map((turn) => turn.userPrompt) ?? [],
    onRecall: (text) => {
      setTextValue(text);
      // A command from before must not open its menu, which needs the arrows too.
      setPopupDismissedForText(text);
      setPendingCaret((prev) => ({ pos: text.length, seq: (prev?.seq ?? 0) + 1 }));
    },
  });

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (mentionTrigger && mentionEntries.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((prev) => (prev + 1) % mentionEntries.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex(
          (prev) => (prev - 1 + mentionEntries.length) % mentionEntries.length,
        );
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        const target = mentionEntries[mentionIndex] ?? mentionEntries[0];
        if (target) handleSelectMention(target);
        return;
      }
    }
    if (mentionTrigger && event.key === "Escape") {
      event.preventDefault();
      setPopupDismissedForText(textValue);
      return;
    }

    if (slashTrigger && slashCatalog.commands.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((prev) => (prev + 1) % slashCatalog.commands.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex(
          (prev) =>
            (prev - 1 + slashCatalog.commands.length) %
            slashCatalog.commands.length,
        );
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const target =
          slashCatalog.commands[slashIndex] ?? slashCatalog.commands[0];
        if (target) handleSelectSlashCommand(target, { completeOnly: true });
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const target =
          slashCatalog.commands[slashIndex] ?? slashCatalog.commands[0];
        if (target) handleSelectSlashCommand(target, { completeOnly: false });
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPopupDismissedForText(textValue);
        return;
      }
    }

    if (recallPrompt(event)) return;

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      triggerSubmit(event.altKey);
    }
  };

  const handleImageFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void attachImages(files);
  };

  const insertComposerPrefix = React.useCallback(
    (prefix: "@" | "/") => {
      setPlusMenuOpen(false);
      const needsSpace = textValue.length > 0 && !/\s$/.test(textValue);
      const next = `${textValue}${needsSpace ? " " : ""}${prefix}`;
      setTextValue(next);
      setPendingCaret((prev) => ({
        pos: next.length,
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [setTextValue, textValue],
  );

  const effectivePlaceholder = React.useMemo(() => {
    if (placeholder) return placeholder;
    if (isSubmitting) {
      return midTurnSendMode === "steer"
        ? "Add to what Rayu is doing..."
        : "Write the next message...";
    }
    if (activePermissionMode === "plan") {
      return "Describe your task to generate a plan... (@ mentions, / commands)";
    }
    if (activePermissionMode === "orchestrator") {
      return "Describe a task for Orchestrator to delegate to swarm workers... (@ mentions, / commands)";
    }
    return "Message RayuCode... (@ mentions, / commands)";
  }, [activePermissionMode, isSubmitting, midTurnSendMode, placeholder]);

  const hasPromptContent = textValue.trim().length > 0 || images.length > 0;

  return (
    <div
      data-testid="session-composer"
      data-mode={mode}
      className={cn(
        "@container/composer relative mx-auto w-full max-w-[732px] min-w-0 px-2 pb-2 @min-[420px]/composer:px-2.5 @min-[420px]/composer:pb-2.5 @min-[640px]/composer:px-4 @min-[640px]/composer:pb-4",
        // The chat already pads this row; match the task list above it.
        mode === "workspace" && "px-0",
        className,
      )}
    >
        {/* Floating workspace mention menu */}
        {mentionTrigger ? (
          <div className="mb-2">
            <MentionMenu
              open={Boolean(mentionTrigger)}
              query={mentionTrigger.query}
              entries={mentionEntries}
              loading={filesSearchQuery.isFetching}
              activeIndex={mentionIndex}
              onActiveIndexChange={setMentionIndex}
              onSelect={handleSelectMention}
            />
          </div>
        ) : null}

        {/* Floating / Slash Command Menu */}
        {slashTrigger ? (
          <div className="mb-2">
            <SlashCommandMenu
              open={Boolean(slashTrigger)}
              query={slashTrigger.query}
              commands={slashCatalog.commands}
              activeSessionId={effectiveSessionId}
              activeIndex={slashIndex}
              onActiveIndexChange={setSlashIndex}
              onSelectCommand={(item) => handleSelectSlashCommand(item)}
              onClose={() => setPopupDismissedForText(textValue)}
            />
          </div>
        ) : null}

        {/* The composer's only border. It takes the accent color while typing. */}
        <div
          data-testid="composer-outer-tray"
          className={cn(
            "rounded-2xl border border-premium bg-raised p-[3px] shadow-composer transition-colors has-[textarea:focus]:border-brand",
            draggingOver && "border-brand",
          )}
        >
          {/* Inline Command Feedback & Error Banner */}
          {banner ? (
            <div
              role={banner.tone === "error" ? "alert" : "status"}
              data-testid="composer-command-banner"
              data-tone={banner.tone}
              className={cn(
                "mb-1.5 flex items-center justify-between gap-2 rounded-[10px] border px-3 py-1.5 text-xs",
                banner.tone === "pending" &&
                  "border-hairline bg-pane text-body",
                banner.tone === "success" &&
                  "border-brand/30 bg-brand-soft text-ink",
                banner.tone === "busy" &&
                  "border-warn/30 bg-warn-soft text-warn",
                banner.tone === "error" &&
                  "border-danger/30 bg-danger-soft text-danger",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                {banner.tone === "pending" ? (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-brand-text"
                    aria-hidden="true"
                  />
                ) : banner.tone === "success" ? (
                  <Check
                    className="size-3.5 shrink-0 text-brand-text"
                    aria-hidden="true"
                  />
                ) : banner.tone === "busy" ? (
                  <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle
                    className="size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate">{banner.message}</span>
              </span>
              {banner.tone === "error" ||
              banner.tone === "busy" ? (
                <button
                  type="button"
                  aria-label="Dismiss command error"
                  data-testid="composer-command-banner-dismiss"
                  onClick={dismissBanner}
                  className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-current opacity-80 transition-opacity hover:opacity-100"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}

          {banner?.output && (
            <details className="max-w-full rounded border border-hairline-soft bg-raised p-2 text-xs">
              <summary className="cursor-pointer">Command output</summary>
              <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words">{banner.output}</pre>
            </details>
          )}

          {/* Input area */}
          <div
            data-testid="composer-inner-surface"
            title="Hold Shift while dragging files or folders from Explorer into this composer"
            onDragEnter={handleDrag}
            onDragOver={handleDrag}
            onDragLeave={handleDrag}
            onDrop={handleDrag}
            className="relative flex flex-col rounded-[13px]"
          >
            {draggingOver && (
              <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-[14px] bg-raised/90">
                <span className="inline-flex items-center gap-2 text-xs font-medium text-brand-text">
                  <Paperclip className="size-3.5" aria-hidden="true" />
                  Drop images, files, or folders to attach
                </span>
              </div>
            )}
            {isAttaching && (
              <div role="status" className="px-3 pt-2 text-xs text-muted-ink">Attaching files…</div>
            )}

            {/* Active VS Code Editor Selection Pill (above textarea) */}
            {activeSelection ? (
              <div className="px-3 pt-2.5 pb-0.5">
                <ActiveSelectionPill
                  selection={activeSelection}
                  included={selectionIncluded}
                  onToggleInclude={setSelectionIncluded}
                  onDismiss={() => setEditorSelection(null)}
                />
              </div>
            ) : null}

            {/* Pasted Screenshot Thumbnails Strip (only when images pasted) */}
            {images.length > 0 ? (
              <div
                data-testid="composer-image-strip"
                className="flex flex-wrap items-center gap-2 px-3 pt-2.5"
              >
                {images.map((img, idx) => (
                  <div
                    key={`${img.name ?? "img"}_${idx}`}
                    className="group relative h-10 w-10 overflow-hidden rounded-lg border border-hairline bg-inset"
                  >
                    <img
                      src={img.data}
                      alt={img.name ?? "Attached image"}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label={`Remove ${img.name ?? "image"}`}
                      onClick={() =>
                        setImages((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="absolute top-0.5 right-0.5 grid size-4 cursor-pointer place-items-center rounded-full bg-chrome/85 text-ink opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      <X className="size-2.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            {/* Auto-growing Textarea (React 19 ref-as-prop, zero browser focus glow ring) */}
            <textarea
              ref={setTextareaNode}
              rows={1}
              value={textValue}
              disabled={disabled}
              placeholder={effectivePlaceholder}
              data-testid="composer-textarea"
              aria-label="Message RayuCode"
              onChange={(e) => {
                const nextVal = e.target.value;
                const nextCursor = resolveTextareaCursor(
                  e.target,
                  nextVal.length,
                );
                setCursorPos(nextCursor);
                setTextValue(nextVal);
              }}
              onClick={(e) =>
                setCursorPos(
                  resolveTextareaCursor(e.currentTarget, textValue.length),
                )
              }
              onKeyUp={(e) =>
                setCursorPos(
                  resolveTextareaCursor(e.currentTarget, textValue.length),
                )
              }
              onSelect={(e) =>
                setCursorPos(
                  resolveTextareaCursor(e.currentTarget, textValue.length),
                )
              }
              onKeyDown={handleKeyDown}
              onPaste={(e) => void handlePaste(e)}
              className="rayu-prose max-h-[180px] min-h-[44px] w-full resize-none border-0 bg-transparent px-3.5 pt-2.5 pb-1.5 text-[13.5px] leading-[1.55] text-ink placeholder:text-muted-ink focus:ring-0 focus:outline-none focus-visible:ring-0 focus-visible:outline-none disabled:opacity-50"
            />

            {/* Hidden image file picker for [+] menu */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              className="hidden"
              onChange={(e) => void handleImageFileSelect(e)}
            />

            {/* Bottom Control Bar — matches Desktop Composer 1:1: [+] + ModelEffortPopover | spacer | PermissionPopover + Send/Stop Orb */}
            {/* When the box is narrow, the other labels make room for the model's name. A running turn needs two more buttons, so it starts earlier. */}
            <div
              data-running={isSubmitting || undefined}
              className="group/row flex min-w-0 items-center gap-1 px-2 pt-1 pb-2 @min-[360px]/composer:gap-1.5 @min-[360px]/composer:px-2.5"
            >
              <Popover open={plusMenuOpen} onOpenChange={setPlusMenuOpen}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label="Add files and more"
                        data-testid="composer-plus-trigger"
                        className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-full border border-transparent text-muted-ink transition-colors outline-none hover:border-hairline hover:bg-hover hover:text-ink focus:outline-none data-[state=open]:border-hairline data-[state=open]:bg-active data-[state=open]:text-ink disabled:pointer-events-none disabled:opacity-50"
                      >
                        <Plus className="size-[15px]" aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    Add files, skills &amp; more
                  </TooltipContent>
                </Tooltip>
                <PopoverContent
                  side="top"
                  align="start"
                  sideOffset={10}
                  className="w-[min(248px,calc(100vw-16px))] rounded-[14px] border border-premium-hi bg-popover-solid p-1.5 shadow-popover"
                >
                  <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-ink">
                    Add
                  </div>
                  <button
                    type="button"
                    data-testid="composer-add-image"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-hover"
                  >
                    <ImageIcon
                      className="size-4 shrink-0 text-muted-ink"
                      aria-hidden="true"
                    />
                    <span className="font-medium">Attach image</span>
                  </button>
                  <button
                    type="button"
                    data-testid="composer-add-file-mention"
                    onClick={() => insertComposerPrefix("@")}
                    className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-hover"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <AtSign
                        className="size-4 shrink-0 text-muted-ink"
                        aria-hidden="true"
                      />
                      <span className="font-medium">Mention file or folder</span>
                    </span>
                    <kbd className="rounded bg-active px-1.5 py-0.5 font-mono text-[10px] text-muted-ink">
                      @
                    </kbd>
                  </button>
                  <button
                    type="button"
                    data-testid="composer-add-slash"
                    onClick={() => insertComposerPrefix("/")}
                    className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-hover"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Sparkles
                        className="size-4 shrink-0 text-muted-ink"
                        aria-hidden="true"
                      />
                      <span className="font-medium">Skills &amp; commands</span>
                    </span>
                    <kbd className="rounded bg-active px-1.5 py-0.5 font-mono text-[10px] text-muted-ink">
                      /
                    </kbd>
                  </button>
                  <button
                    type="button"
                    data-testid="composer-toggle-orchestrator"
                    onClick={() => {
                      const prevMode = activePermissionMode;
                      const nextMode: PermissionModeId =
                        activePermissionMode === "orchestrator"
                          ? storeDefaultPermissionMode === "orchestrator"
                            ? "default"
                            : storeDefaultPermissionMode
                          : "orchestrator";
                      handlePermissionSelect(nextMode);
                      if (effectiveSessionId) {
                        void callRpc("sessions.setPermissionMode", {
                          sessionId: effectiveSessionId,
                          mode: nextMode,
                        })
                          .then((res) => {
                            if (res && res.deferred) {
                              setPendingSessionPrefs(effectiveSessionId, {
                                permissionMode: nextMode,
                              });
                              setDeferredNotice("Applies on next turn");
                              return;
                            }
                            if (res && res.ok === false) {
                              handlePermissionSelect(prevMode);
                              toast.error(
                                "RayuCode rejected the Orchestrator mode change.",
                              );
                            }
                          })
                          .catch((err: unknown) => {
                            handlePermissionSelect(prevMode);
                            toast.error(
                              err instanceof Error
                                ? err.message
                                : "Failed to switch Orchestrator mode.",
                            );
                          });
                      }
                      setPlusMenuOpen(false);
                      textareaRef.current?.focus();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-hover"
                  >
                    <Network
                      className={cn(
                        "size-4 shrink-0",
                        activePermissionMode === "orchestrator"
                          ? "text-brand-text"
                          : "text-muted-ink",
                      )}
                      aria-hidden="true"
                    />
                    <span className="font-medium">Orchestrator mode</span>
                    {activePermissionMode === "orchestrator" ? (
                      <span className="ml-auto rounded-full bg-brand-soft px-2 py-0.5 text-[10.5px] font-medium text-brand-text">
                        On
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    data-testid="composer-toggle-plan"
                    onClick={() => {
                      const prevMode = activePermissionMode;
                      const nextMode: PermissionModeId =
                        activePermissionMode === "plan"
                          ? storeDefaultPermissionMode === "plan"
                            ? "default"
                            : storeDefaultPermissionMode
                          : "plan";
                      handlePermissionSelect(nextMode);
                      if (effectiveSessionId) {
                        void callRpc("sessions.setPermissionMode", {
                          sessionId: effectiveSessionId,
                          mode: nextMode,
                        })
                          .then((res) => {
                            if (res && res.deferred) {
                              setPendingSessionPrefs(effectiveSessionId, {
                                permissionMode: nextMode,
                              });
                              setDeferredNotice("Applies on next turn");
                              return;
                            }
                            if (res && res.ok === false) {
                              handlePermissionSelect(prevMode);
                              toast.error(
                                "RayuCode rejected the Plan mode change.",
                              );
                            }
                          })
                          .catch((err: unknown) => {
                            handlePermissionSelect(prevMode);
                            toast.error(
                              err instanceof Error
                                ? err.message
                                : "Failed to switch Plan mode.",
                            );
                          });
                      }
                      setPlusMenuOpen(false);
                      textareaRef.current?.focus();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-hover"
                  >
                    <Lightbulb
                      className={cn(
                        "size-4 shrink-0",
                        activePermissionMode === "plan"
                          ? "text-brand-text"
                          : "text-muted-ink",
                      )}
                      aria-hidden="true"
                    />
                    <span className="font-medium">Plan mode</span>
                    {activePermissionMode === "plan" ? (
                      <span className="ml-auto rounded-full bg-brand-soft px-2 py-0.5 text-[10.5px] font-medium text-brand-text">
                        On
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setActiveRoute("plugins");
                    }}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] text-ink transition-colors hover:bg-hover"
                  >
                    <Plug
                      className="size-4 shrink-0 text-muted-ink"
                      aria-hidden="true"
                    />
                    <span className="font-medium">Plugins &amp; MCP</span>
                  </button>
                </PopoverContent>
              </Popover>

              <ModelEffortPopover
                openRequest={modelPickerRequest}
                modelId={activeModelId}
                modelLabel={activeModelLabel}
                effort={activeEffort}
                serviceTier={activeServiceTier}
                cacheTtl={activeCacheTtl}
                sessionId={effectiveSessionId}
                models={modelsWithCapabilities}
                defaultModelId={catalog.defaultModelId}
                supportsFast={activeModelSupportsFast}
                pendingModel={isModelPending}
                pendingEffort={isEffortPending}
                pendingServiceTier={isServiceTierPending}
                deferredNotice={deferredNotice}
                onDeferredChange={setDeferredNotice}
                onSelectModel={handleModelSelect}
                onSelectEffort={handleEffortSelect}
                onSelectServiceTier={handleServiceTierSelect}
                onSelectCacheTtl={handleCacheTtlSelect}
                onRefreshModels={catalog.refreshModels}
                isRefreshing={catalog.isRefreshing}
                isStreaming={isSubmitting}
                subagentModel={
                  isDraftSubagentScope
                    ? (stagedSubagentModel ?? null)
                    : catalog.subagentModel
                }
                globalSubagentModel={catalog.globalSubagentModel}
                subagentEffort={
                  isDraftSubagentScope
                    ? (stagedSubagentEffort ?? null)
                    : catalog.subagentEffort
                }
                globalSubagentEffort={catalog.globalSubagentEffort}
                supportsSubagentEffort={catalog.supportsSubagentEffort}
                onSelectSubagentEffort={subagentHandlers.effort}
                subagentProfiles={catalog.agentProfiles}
                canUseSessionSubagentScope={
                  isDraftSubagentScope || Boolean(effectiveSessionId)
                }
                subagentDraft={isDraftSubagentScope}
                subagentLoading={subagentLoading}
                subagentTargetKey={subagentTargetKey}
                providerDefaultSubagentModel={catalog.providerDefaultSubagentModel}
                subagentSessionOverride={
                  isDraftSubagentScope
                    ? undefined
                    : catalog.subagentSessionOverride
                }
                subagentPending={
                  catalog.isSettingSubagentModel ||
                  catalog.isSettingSubagentEffort
                }
                subagentDisabled={modelSettingsQuery.isError && !isDraftSubagentScope}
                onSelectSubagentModel={subagentHandlers.model}
                onManageAgents={() => setActiveRoute("agents")}
                disabled={disabled || (isDraftSubagentScope && isSubmitting)}
              />

              {deferredNotice ? (
                <Badge
                  variant="warn"
                  data-testid="composer-deferred-badge"
                  className="shrink-0 gap-1 border-warn/30 bg-warn-soft text-warn"
                >
                  <Clock className="size-3" aria-hidden="true" />
                  <span>{deferredNotice}</span>
                </Badge>
              ) : null}

              <span className="flex-1" />

              {isPermissionPending ? (
                <span
                  data-testid="permission-pending-badge"
                  className="shrink-0 rounded-full border border-hairline bg-inset px-1.5 py-px text-[10px] font-medium text-muted-ink"
                >
                  Pending
                </span>
              ) : null}

              {effectiveSessionId ? (
                <ContextPopover
                  sessionId={effectiveSessionId}
                  labelOf={(model) =>
                    catalog.models.find((m) => m.id === model || m.modelSpec === model)?.label
                  }
                  turnRunning={isSubmitting}
                  open={contextOpen}
                  onOpenChange={setContextOpen}
                  focusInput={() => textareaRef.current?.focus()}
                  onAnswer={({ ok, message }) =>
                    setCommandBanner({ tone: ok ? "success" : "error", message })
                  }
                />
              ) : null}

              {!disabled && !isSubmitting && (
                <VoiceMicButton
                  onTranscript={(transcript) => {
                    setTextValue(`${textValue}${textValue && !/\s$/.test(textValue) ? " " : ""}${transcript}`);
                  }}
                />
              )}

              <PermissionPopover
                value={activePermissionMode}
                onChange={handlePermissionSelect}
                sessionId={effectiveSessionId}
                modes={slashCatalog.permissionModes}
                enableShortcut={enablePermissionShortcut}
                disabled={disabled}
              />

              {isSubmitting ? (
                <>
                  <MidTurnModeMenu
                    value={midTurnSendMode}
                    onChange={setMidTurnSendMode}
                    onChosen={() => textareaRef.current?.focus()}
                    disabled={disabled}
                  />

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        data-testid="composer-stop-btn"
                        aria-label="Abort active turn"
                        onClick={() => onStop?.()}
                        className="ml-0.5 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full border border-premium bg-active text-ink shadow-bevel-surface transition-colors hover:border-danger hover:bg-danger-soft hover:text-danger focus:outline-none"
                      >
                        <Square
                          className="size-3.5 fill-current"
                          aria-hidden="true"
                        />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Stop / Abort</TooltipContent>
                  </Tooltip>

                  {/* Nothing to send yet: Stop is the only action. */}
                  {hasPromptContent ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          data-testid={`composer-${midTurnSendMode}-btn`}
                          aria-label={
                            midTurnSendMode === "steer"
                              ? "Steer active turn without interrupting"
                              : "Queue message for after response"
                          }
                          disabled={disabled || isAttaching}
                          onClick={() => triggerSubmit(false)}
                          className="rayu-primary-bevel grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-brand text-brand-ink transition-all hover:scale-[1.04] hover:bg-brand-bright focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
                        >
                          {midTurnSendMode === "steer" ? (
                            <ArrowUp
                              className="size-[15px]"
                              strokeWidth={2.2}
                              aria-hidden="true"
                            />
                          ) : (
                            <ListPlus
                              className="size-4"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        {midTurnSendMode === "steer"
                          ? "Send at the next safe step (Enter)"
                          : "Send when Rayu finishes (Enter)"}
                      </TooltipContent>
                    </Tooltip>
                  ) : null}
                </>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      data-testid="composer-submit-btn"
                      aria-label="Send message"
                      disabled={disabled || isAttaching || !hasPromptContent}
                      onClick={() => triggerSubmit(false)}
                      className={cn(
                        "ml-0.5 grid size-8 shrink-0 place-items-center rounded-full transition-all outline-none focus:outline-none",
                        hasPromptContent && !disabled && !isAttaching
                          ? "rayu-primary-bevel cursor-pointer bg-brand text-brand-ink hover:scale-[1.04] hover:bg-brand-bright active:scale-[0.98]"
                          : "cursor-not-allowed border border-hairline bg-control text-faint opacity-60",
                      )}
                    >
                      <ArrowUp
                        className="size-[15px]"
                        strokeWidth={2.2}
                        aria-hidden="true"
                      />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">Send (Enter)</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      </div>
  );
}

export { SessionComposer as FloatingComposer };
