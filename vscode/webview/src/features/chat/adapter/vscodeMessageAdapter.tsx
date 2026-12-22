import * as React from "react";
import { toast } from "sonner";
import {
  ALL_45_RUST_TOOLS,
  ApprovalCard as SharedApprovalCard,
  CiteLink as SharedCiteLink,
  ClarifyingQuestionCard as SharedClarifyingQuestionCard,
  classifyRustTool,
  coalesceTraceGroups,
  coalesceTraceSteps,
  EditorialMarkdown as SharedEditorialMarkdown,
  InlineDiffCard as SharedInlineDiffCard,
  MessageHostProvider,
  MessageSessionContext,
  MessageStream,
  parseFileLineTarget,
  ShellCard as SharedShellCard,
  summarizeWorkTraceMetrics,
  ToolStepCard as SharedToolStepCard,
  toModelAccessPromptPayload,
  TurnActions as SharedTurnActions,
  TurnFileSummaryCard as SharedTurnFileSummaryCard,
  WorkTrace as SharedWorkTrace,
  type ApprovalCardProps as SharedApprovalCardProps,
  type CiteLinkProps,
  type ClarifyingQuestionCardProps,
  type EditorialMarkdownProps,
  type InlineDiffCardProps as SharedInlineDiffCardProps,
  type MessageApprovalRequest,
  type MessageApprovalRiskTier,
  type MessageCitationItem,
  type MessageCitationKind,
  type MessageClarifyingOption,
  type MessageClarifyingQuestionItem,
  type MessageClarifyingQuestionRequest,
  type MessageClarifyingQuestionSubmitMeta,
  type MessageDiffDecision,
  type MessageFileChangeHunk,
  type MessageFileChangesSnapshot,
  type MessageHostAdapter,
  type MessageInlineDiffCard,
  type MessageMidTurnItem,
  type MessageShellCommandStep,
  type MessageToolStepData,
  type MessageTraceGroup,
  type MessageTurn,
  type RustToolName,
  type ShellCardProps as SharedShellCardProps,
  type ToolDomainGroup,
  type ToolDomainMeta,
  type ToolStepCardProps as SharedToolStepCardProps,
  type TurnActionsProps as SharedTurnActionsProps,
  type TurnFileSummaryCardProps as SharedTurnFileSummaryCardProps,
  type WorkTraceProps as SharedWorkTraceProps,
  isLocalhostBrowserUrl,
  toOpenableLocalUrl,
} from "@rayu-dev/rayucode-message-ui";
import type {
  SwarmActivityModel,
  SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";
import type { SwarmTabOpenOptions } from "@rayu-dev/rayucode-message-ui/swarm";
import type {
  FileChangeEntryView,
  FileChangesSnapshotView,
  PermissionModeId,
  SessionSummaryView,
} from "@shared/vscodeProtocol";

import {
  callRpc,
  highlightCodeLines,
  isVsCodeWebview,
  postToHost,
  useAppStore,
  type InlineDiffCardData,
  type MidTurnMessageItem,
  type WorkStepGroup,
} from "@/lib";

import { applyFileReview, useFileReviewAvailable } from "../hooks/fileReview";
import type {
  ChatTurnView,
  SoftInterruptQueueItem,
} from "../hooks/useChatStream";

export {
  ALL_45_RUST_TOOLS,
  classifyRustTool,
  coalesceTraceGroups,
  coalesceTraceSteps,
  parseFileLineTarget,
  summarizeWorkTraceMetrics,
  type CiteLinkProps,
  type ClarifyingQuestionCardProps,
  type EditorialMarkdownProps,
  type RustToolName,
  type ToolDomainGroup,
  type ToolDomainMeta,
};

export type ApprovalRiskTier = MessageApprovalRiskTier;
export interface ApprovalCardRequest
  extends Omit<MessageApprovalRequest, "permissionMode"> {
  permissionMode?: PermissionModeId;
}
export type CitationKind = MessageCitationKind;
export type CitationItem = MessageCitationItem;
export type ClarifyingOption = MessageClarifyingOption;
export type ClarifyingQuestionItem = MessageClarifyingQuestionItem;
export type ClarifyingQuestionRequest = MessageClarifyingQuestionRequest;
export type ClarifyingQuestionSubmitMeta = MessageClarifyingQuestionSubmitMeta;
export interface ExtendedWorkStepGroup extends WorkStepGroup {
  toolSteps?: ToolStepCardData[];
  diffCards?: InlineDiffCardData[];
}
export type ToolStepCardData = MessageToolStepData;
export type InlineDiffDecision = MessageDiffDecision;

export const ChatSessionContext = MessageSessionContext;

export function firstChangedLineOf(entry: FileChangeEntryView): number {
  const hunk = entry.previewHunks[0];
  if (!hunk) return 1;
  let oldLine = Math.max(1, hunk.oldStart || 1);
  let newLine = Math.max(1, hunk.newStart || 1);
  for (const raw of hunk.lines) {
    if (raw.startsWith("+")) return newLine;
    if (raw.startsWith("-")) return oldLine;
    oldLine += 1;
    newLine += 1;
  }
  return Math.max(1, hunk.newStart || hunk.oldStart || 1);
}

export function toSharedInlineDiffCard(
  diff: InlineDiffCardData,
): MessageInlineDiffCard {
  return {
    id: diff.id,
    file: diff.file,
    additions: diff.additions,
    deletions: diff.deletions,
    hint: diff.hint,
    lines: diff.lines.map((line) => ({
      kind: line.kind,
      oldLine: line.oldLine,
      newLine: line.newLine,
      text: line.text,
    })),
  };
}

function toSharedWorkGroup(group: ExtendedWorkStepGroup): MessageTraceGroup {
  return {
    id: group.id,
    title: group.title,
    steps: group.steps,
    toolSteps: group.toolSteps,
    diffCards: group.diffCards?.map(toSharedInlineDiffCard),
  };
}

const sharedTurnCache = new WeakMap<ChatTurnView, MessageTurn>();

export function toSharedTurn(turn: ChatTurnView): MessageTurn {
  const cached = sharedTurnCache.get(turn);
  if (cached) return cached;
  const adapted: MessageTurn = {
    id: turn.id,
    sessionId: turn.sessionId,
    userMessageIndex: turn.userMessageIndex,
    sourceEndMessageIndex: turn.sourceEndMessageIndex,
    sourceEndMessageId: turn.sourceEndMessageId,
    compactedNotice: turn.compactedNotice,
    modelFallbackNotice: turn.modelFallbackNotice,
    turnNotice: turn.turnNotice,
    userRefFiles: turn.userRefFiles,
    userImages: turn.userImages,
    userPrompt: turn.userPrompt,
    userMeta: turn.userMeta,
    workedDuration: turn.workedDuration,
    startedAtMs: turn.startedAtMs,
    isLive: turn.isLive,
    connectionPhaseLabel: turn.connectionPhaseLabel,
    activeToolStatus: turn.activeToolStatus,
    showLiveBackgroundPill: turn.showLiveBackgroundPill,
    notes: turn.notes,
    groups: turn.groups.map(toSharedWorkGroup),
    timeline: turn.timeline?.map((item) =>
      item.type === "group"
        ? { type: "group" as const, group: toSharedWorkGroup(item.group) }
        : item,
    ),
    swarmActivity: turn.swarmActivity,
    answerIntro: turn.answerIntro,
    answerSummaryTitle: turn.answerSummaryTitle,
    answerBullets: turn.answerBullets,
    diffCard:
      turn.diffCard && turn.diffCard.lines.length > 0
        ? toSharedInlineDiffCard(turn.diffCard)
        : undefined,
    diffCards: turn.diffCards?.map(toSharedInlineDiffCard),
    artifacts: turn.artifacts,
    timestamp: turn.timestamp,
    credits: turn.credits,
    kvCachePct: turn.kvCachePct,
    kvCacheMissReason: turn.kvCacheMissReason,
    pinned: turn.pinned,
  };
  sharedTurnCache.set(turn, adapted);
  return adapted;
}

export function toSharedFileChangesSnapshot(
  snapshot: FileChangesSnapshotView,
): MessageFileChangesSnapshot {
  return {
    sessionId: snapshot.sessionId,
    latestTurnId: snapshot.latestTurnId,
    totalPendingFiles: snapshot.totalPendingFiles,
    totalAdditions: snapshot.totalAdditions,
    totalDeletions: snapshot.totalDeletions,
    files: snapshot.files.map((entry) => ({
      path: entry.path,
      displayPath: entry.displayPath,
      oldPath: entry.oldPath,
      kind: entry.kind,
      status: entry.status,
      additions: entry.additions,
      deletions: entry.deletions,
      changedInLatestTurn: entry.changedInLatestTurn,
      turnId: entry.turnId,
      editCount: entry.editCount,
      isBinary: entry.isBinary,
      undoable: entry.undoable,
      canRedo: entry.canRedo,
      previewHunks: entry.previewHunks.map((h) => ({
        oldStart: h.oldStart,
        oldLines: h.oldLines,
        newStart: h.newStart,
        newLines: h.newLines,
        header: h.header,
        lines: h.lines,
      })),
      previewTruncated: entry.previewTruncated,
      updatedAtMs: entry.updatedAtMs,
    })),
  };
}

export function fromSharedFileChangesSnapshot(
  snapshot: MessageFileChangesSnapshot,
): FileChangesSnapshotView {
  return {
    sessionId: snapshot.sessionId,
    latestTurnId: snapshot.latestTurnId,
    totalPendingFiles: snapshot.totalPendingFiles,
    totalAdditions: snapshot.totalAdditions,
    totalDeletions: snapshot.totalDeletions,
    files: snapshot.files.map((entry) => ({
      path: entry.path,
      displayPath: entry.displayPath,
      oldPath: entry.oldPath,
      kind: entry.kind,
      status: entry.status,
      additions: entry.additions,
      deletions: entry.deletions,
      changedInLatestTurn: entry.changedInLatestTurn,
      turnId: entry.turnId,
      editCount: entry.editCount,
      isBinary: entry.isBinary,
      undoable: entry.undoable,
      canRedo: entry.canRedo,
      previewHunks: entry.previewHunks.map((h) => ({
        oldStart: h.oldStart,
        oldLines: h.oldLines,
        newStart: h.newStart,
        newLines: h.newLines,
        header: h.header,
        lines: h.lines,
      })),
      previewTruncated: entry.previewTruncated,
      updatedAtMs: entry.updatedAtMs,
    })),
  };
}

export interface VsCodeMessageAdapterOptions {
  sessionId?: string;
  onSnapshotUpdated?: (snapshot: FileChangesSnapshotView) => void;
  onForked?: (session: SessionSummaryView) => void;
}

export function useVsCodeMessageHostAdapter(
  options: VsCodeMessageAdapterOptions = {},
): MessageHostAdapter {
  const { sessionId: explicitSessionId, onSnapshotUpdated, onForked } = options;
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
  const daemonStatus = useAppStore((s) => s.daemonStatus);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeProjectPath = useAppStore((s) => s.activeProjectPath);
  const scopedSessionId = explicitSessionId ?? activeSessionId;
  const scopedFileChanges = useAppStore((s) =>
    scopedSessionId ? s.fileChangesBySession[scopedSessionId] : undefined,
  );
  const canExactFork =
    !isVsCodeWebview() ||
    daemonStatus.capabilities.includes("exact_session_fork");

  return React.useMemo<MessageHostAdapter>(
    () => ({
      capabilities: {
        liveStatusPlacement: "footer",
        testIdProfile: "vscode",
        codeBlockEditorActions: true,
        shellOpenTerminal: true,
        shellMoveToBackground: true,
        diffOpenExternalLabel: "Open in VS Code Diff",
        turnForkAction: canExactFork,
        turnExportAction: true,
        fileSummaryRowDiffButton: true,
        inlineDiffUsesLiveReview: true,
      },
      onOpenFile: (target) => {
        postToHost({
          type: "rayucode.editor.openFile",
          sessionId: target.sessionId,
          path: target.path,
          ...(target.line ? { line: target.line } : {}),
          ...(target.column ? { column: target.column } : {}),
        });
      },
      onOpenDiff: (target) => {
        postToHost({
          type: "rayucode.editor.openDiff",
          sessionId: target.sessionId,
          path: target.path,
          scope: "session",
        });
      },
      onOpenExternalUrl: (url, opts) => {
        if (opts?.preferSimpleBrowser || isLocalhostBrowserUrl(url)) {
          postToHost({
            type: "rayucode.editor.openSimpleBrowser",
            url: toOpenableLocalUrl(url),
          });
        } else {
          postToHost({
            type: "rayucode.editor.openExternal",
            url,
          });
        }
      },
      onCopyText: async (text, feedbackMessage) => {
        postToHost({ type: "rayucode.editor.copy", text });
        try {
          if (
            typeof navigator !== "undefined" &&
            navigator.clipboard?.writeText
          ) {
            await navigator.clipboard.writeText(text);
          }
        } catch {
          // ignore clipboard errors in restricted webview contexts
        }
        if (feedbackMessage) {
          toast(feedbackMessage);
        }
      },
      onNotify: (message, level) => {
        if (level === "error") {
          toast.error(message);
        } else {
          toast(message);
        }
      },
      highlightCodeLines: (lines, language) =>
        highlightCodeLines(lines, language, resolvedTheme),
      onInsertCodeAtCursor: (code, languageId) => {
        postToHost({
          type: "rayucode.editor.insertCode",
          code,
          mode: "cursor",
          languageId,
        });
      },
      onApplyCodeAsDiff: (code, languageId) => {
        postToHost({
          type: "rayucode.editor.insertCode",
          code,
          mode: "diff",
          languageId,
        });
      },
      onOpenTerminal: (sessionId) => {
        const explicitSessionId = sessionId ?? activeSessionId ?? undefined;
        postToHost({
          type: "rayucode.editor.openTerminal",
          sessionId: explicitSessionId,
          cwd: explicitSessionId ? undefined : (activeProjectPath ?? undefined),
        });
      },
      onMoveShellToBackground: async (_step, sessionId) => {
        const sid = sessionId ?? activeSessionId;
        if (!sid) {
          toast.error("No active session to move tool to background.");
          return;
        }
        try {
          const res = await callRpc("background.backgroundTool", { sessionId: sid });
          if (res && res.ok === false) {
            toast.error("No running foreground tool to move to background.");
          }
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : "Failed to move tool to background.",
          );
        }
      },
      onBackgroundActiveTool: async (sessionId) => {
        const sid = sessionId ?? activeSessionId;
        if (!sid) {
          toast.error("No active session to move tool to background.");
          return;
        }
        try {
          const res = await callRpc("background.backgroundTool", { sessionId: sid });
          if (res && res.ok === false) {
            toast.error("No running foreground tool to move to background.");
          }
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : "Failed to move tool to background.",
          );
        }
      },
      onToolDomainAction: (toolName) => {
        const store = useAppStore.getState();
        const lower = toolName.toLowerCase();
        if (lower === "bg") {
          store.setBackgroundDrawerOpen(true);
        } else if (lower === "swarm") {
          store.setActiveRoute("swarm");
        } else if (
          lower === "schedule" ||
          lower === "overnight" ||
          lower === "ambient"
        ) {
          store.setActiveRoute("automations");
        } else if (
          lower === "memory" ||
          lower === "skill_manage" ||
          lower.startsWith("mcp") ||
          lower === "gmail" ||
          lower === "calendar" ||
          lower === "integration_tools"
        ) {
          store.setActiveRoute("plugins");
        } else if (lower === "selfdev" || lower === "desktop_selfdev") {
          store.openSettingsSection("runtime");
        }
      },
      fileReview: {
        canReview: (sessionId) =>
          Boolean(
            sessionId &&
              (!isVsCodeWebview() ||
                (daemonStatus.state === "connected" &&
                  daemonStatus.capabilities.includes("file_changes"))),
          ),
        getEntryStatus: (sessionId, filePath) => {
          if (!sessionId) return undefined;
          const snapshot =
            sessionId === scopedSessionId
              ? scopedFileChanges
              : useAppStore.getState().fileChangesBySession[sessionId];
          const entry = snapshot?.files.find(
            (file) => file.path === filePath || file.displayPath === filePath,
          );
          if (!entry) return undefined;
          return {
            path: entry.path,
            displayPath: entry.displayPath,
            status: entry.status,
            undoable: entry.undoable,
            canRedo: entry.canRedo,
          };
        },
        runAction: async (sessionId, action, opts) => {
          const result = await applyFileReview(
            sessionId,
            action,
            opts?.path,
            Boolean(opts?.force),
            onSnapshotUpdated,
          );
          return {
            ok: result.ok,
            message: result.message,
            conflict: result.conflict,
            conflicts: result.conflicts,
            snapshot: result.snapshot
              ? toSharedFileChangesSnapshot(result.snapshot)
              : undefined,
          };
        },
        loadFileDiff: async (sessionId, filePath) => {
          const diff = await callRpc("changes.diff", {
            path: filePath,
            sessionId,
            scope: "session",
          });
          if (diff.hunks && diff.hunks.length > 0) {
            return { hunks: diff.hunks as MessageFileChangeHunk[] };
          }
          if (diff.unifiedDiff.trim()) {
            const rawLines = diff.unifiedDiff.replace(/\r\n/g, "\n").split("\n");
            const fallbackLines = rawLines.filter(
              (l) =>
                !l.startsWith("diff --git") &&
                !l.startsWith("index ") &&
                !l.startsWith("--- ") &&
                !l.startsWith("+++ ") &&
                !l.startsWith("@@"),
            );
            const headerLine =
              rawLines.find((l) => l.startsWith("@@")) ?? "@@ -1 +1 @@";
            return {
              hunks: [
                {
                  oldStart: 1,
                  oldLines: fallbackLines.filter((l) => l.startsWith("-"))
                    .length,
                  newStart: 1,
                  newLines: fallbackLines.filter((l) => l.startsWith("+"))
                    .length,
                  header: headerLine,
                  lines: fallbackLines,
                },
              ],
            };
          }
          return null;
        },
      },
      onForkTurn: async ({
        sessionId,
        upToMessageIndex,
        upToMessageId,
      }) => {
        try {
          const res = await callRpc("sessions.fork", {
            sessionId,
            ...(upToMessageIndex !== undefined ? { upToMessageIndex } : {}),
            ...(upToMessageId ? { upToMessageId } : {}),
          });
          if (onForked) {
            onForked(res.session);
          } else {
            await callRpc("sessions.attach", {
              sessionId: res.session.sessionId,
            }).catch(() => {});
            useAppStore
              .getState()
              .setActiveSession(res.session.sessionId, res.session.title);
          }
          toast.success("Forked session from this turn.");
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : "Failed to fork session.",
          );
        }
      },
      onExportSession: async (sessionId) => {
        try {
          const exported = await callRpc("sessions.export", {
            sessionId,
            format: "markdown",
          });
          if (exported.content) {
            postToHost({
              type: "rayucode.editor.copy",
              text: exported.content,
            });
            toast.success("Session markdown copied to clipboard.");
          } else {
            toast.error("Session has no messages to export.");
          }
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : "Failed to export session.",
          );
        }
      },
      onEnableUseAllCredits: async () => {
        try {
          const res = await callRpc("settings.account.setBypassPacing", {
            enabled: true,
          });
          if (!res?.ok) return false;
          const currentAccount = useAppStore.getState().accountStatus;
          if (currentAccount) {
            useAppStore.getState().setAccountStatus({
              ...currentAccount,
              bypassPacing: true,
            });
          }
          return true;
        } catch (err) {
          const msg =
            err instanceof Error
              ? err.message
              : "Couldn't enable Use all credits right now.";
          toast.error(msg);
          return false;
        }
      },
      onOpenUsageView: () => {
        useAppStore.getState().openSettingsSection("account");
      },
      onOpenModelPicker: () => {
        if (typeof document === "undefined") return;
        const trigger = document.querySelector<HTMLButtonElement>(
          '[data-testid="model-effort-trigger"]',
        );
        trigger?.click();
      },
      onOpenSignIn: () => {
        useAppStore.getState().setAuthDialogOpen(true);
      },
      onOpenModelAccessPrompt: (notice) => {
        useAppStore
          .getState()
          .openModelAccessPrompt(
            toModelAccessPromptPayload(notice, scopedSessionId ?? undefined),
          );
      },
    }),
    [
      activeProjectPath,
      activeSessionId,
      canExactFork,
      daemonStatus.capabilities,
      daemonStatus.state,
      onForked,
      onSnapshotUpdated,
      resolvedTheme,
      scopedFileChanges,
      scopedSessionId,
    ],
  );
}

/* ============================================================
   Thin Host-Bound Wrappers over @rayu-dev/rayucode-message-ui
   (Zero duplicated message rendering markup in VS Code)
   ============================================================ */

export interface ApprovalCardProps
  extends Omit<SharedApprovalCardProps, "request" | "onDecision"> {
  request: ApprovalCardRequest;
  onDecision: (
    decision: "allow_once" | "allow_always" | "deny",
    request: ApprovalCardRequest,
  ) => void;
}

export function ApprovalCard({ onDecision, ...rest }: ApprovalCardProps) {
  const adapter = useVsCodeMessageHostAdapter();
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedApprovalCard
        {...rest}
        onDecision={(decision, req) =>
          onDecision(decision, req as ApprovalCardRequest)
        }
      />
    </MessageHostProvider>
  );
}

export function CiteLink(props: CiteLinkProps) {
  const adapter = useVsCodeMessageHostAdapter();
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedCiteLink {...props} />
    </MessageHostProvider>
  );
}

export function ClarifyingQuestionCard(props: ClarifyingQuestionCardProps) {
  const adapter = useVsCodeMessageHostAdapter();
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedClarifyingQuestionCard {...props} />
    </MessageHostProvider>
  );
}

export function EditorialMarkdown(props: EditorialMarkdownProps) {
  const adapter = useVsCodeMessageHostAdapter();
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedEditorialMarkdown {...props} />
    </MessageHostProvider>
  );
}

export interface InlineDiffCardProps
  extends Omit<SharedInlineDiffCardProps, "diff" | "onOpenExternalDiff"> {
  diff: InlineDiffCardData;
  onOpenInVSCodeDiff?: (file: string) => void;
}

export function InlineDiffCard({
  diff,
  onOpenInVSCodeDiff,
  ...rest
}: InlineDiffCardProps) {
  const adapter = useVsCodeMessageHostAdapter({ sessionId: rest.sessionId });
  const sharedDiff = React.useMemo(() => toSharedInlineDiffCard(diff), [diff]);
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedInlineDiffCard
        {...rest}
        diff={sharedDiff}
        onOpenExternalDiff={
          onOpenInVSCodeDiff ? (file) => onOpenInVSCodeDiff(file) : undefined
        }
      />
    </MessageHostProvider>
  );
}

export interface ShellCardProps extends SharedShellCardProps {
  step: MessageShellCommandStep;
}

export function ShellCard(props: ShellCardProps) {
  const adapter = useVsCodeMessageHostAdapter();
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedShellCard {...props} />
    </MessageHostProvider>
  );
}

export interface ToolStepCardProps extends SharedToolStepCardProps {
  step: ToolStepCardData;
}

export function ToolStepCard(props: ToolStepCardProps) {
  const adapter = useVsCodeMessageHostAdapter();
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedToolStepCard {...props} />
    </MessageHostProvider>
  );
}

export interface TurnActionsProps extends Omit<SharedTurnActionsProps, "onFork"> {
  onForked?: (session: SessionSummaryView) => void;
}

export function TurnActions({
  onForked,
  onExport,
  ...rest
}: TurnActionsProps) {
  const adapter = useVsCodeMessageHostAdapter({ onForked });
  const handleExport = React.useCallback(
    async (sid: string) => {
      onExport?.(sid);
      await adapter.onExportSession?.(sid);
    },
    [adapter, onExport],
  );
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedTurnActions {...rest} onExport={handleExport} />
    </MessageHostProvider>
  );
}

export interface TurnFileSummaryCardProps
  extends Omit<
    SharedTurnFileSummaryCardProps,
    "snapshot" | "onSnapshotUpdated"
  > {
  snapshot: FileChangesSnapshotView;
  onSnapshotUpdated?: (snapshot: FileChangesSnapshotView) => void;
}

export function TurnFileSummaryCard({
  snapshot,
  sessionId,
  isLive,
  defaultExpanded,
  onSnapshotUpdated,
  className,
}: TurnFileSummaryCardProps) {
  // Keep reactive subscription to daemon availability matching prior behavior
  useFileReviewAvailable(snapshot.sessionId || sessionId);
  const adapter = useVsCodeMessageHostAdapter({ onSnapshotUpdated });
  const sharedSnapshot = React.useMemo(
    () => toSharedFileChangesSnapshot(snapshot),
    [snapshot],
  );
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedTurnFileSummaryCard
        snapshot={sharedSnapshot}
        sessionId={sessionId}
        isLive={isLive}
        defaultExpanded={defaultExpanded}
        onSnapshotUpdated={
          onSnapshotUpdated
            ? (next) => onSnapshotUpdated(fromSharedFileChangesSnapshot(next))
            : undefined
        }
        className={className}
      />
    </MessageHostProvider>
  );
}

export interface WorkTraceProps
  extends Omit<SharedWorkTraceProps, "groups"> {
  groups: ExtendedWorkStepGroup[];
}

export function WorkTrace({ groups, ...rest }: WorkTraceProps) {
  const adapter = useVsCodeMessageHostAdapter();
  const sharedGroups = React.useMemo(
    () => groups.map(toSharedWorkGroup),
    [groups],
  );
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedWorkTrace {...rest} groups={sharedGroups} />
    </MessageHostProvider>
  );
}

export interface ChatStreamProps {
  sessionId?: string;
  turns: ChatTurnView[];
  isStreaming?: boolean;
  fileChangesSnapshot?: FileChangesSnapshotView | null;
  latestSwarmActivityOverride?: SwarmActivityModel | null;
  canControlSwarmLifecycle?: boolean;
  isSwarmMutating?: boolean;
  onStopSwarmAgent?: (agent: SwarmAgentNode) => void;
  onResumeSwarmAgent?: (agent: SwarmAgentNode) => void;
  onOpenSwarmFile?: (filePath: string) => void;
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  onOpenSwarmView?: () => void;
  onFileChangesUpdated?: (snapshot: FileChangesSnapshotView) => void;
  pendingPermission?: ApprovalCardRequest | null;
  pendingPermissionQueueCount?: number;
  isPermissionSubmitting?: boolean;
  pendingQuestion?: ClarifyingQuestionRequest | null;
  softInterrupts?: SoftInterruptQueueItem[];
  midTurnMessages?: MidTurnMessageItem[];
  isQueuePaused?: boolean;
  rewoundTurnId?: string | null;
  onPermissionDecision?: (
    decision: "allow_once" | "allow_always" | "deny",
    request: ApprovalCardRequest,
  ) => void;
  onQuestionSubmit?: (
    answers: Record<string, string>,
    notes?: Record<string, string>,
    meta?: ClarifyingQuestionSubmitMeta,
  ) => void;
  onQuestionDismiss?: () => void;
  onCancelSoftInterrupt?: (interruptId?: string) => void;
  onPromoteQueuedToSteer?: (id: string) => void;
  onEditMidTurnMessage?: (id: string) => void;
  onSendQueuedNow?: (id: string) => void;
  onCancelMidTurnMessage?: (id?: string) => void;
  onRewindTurn?: (turnId: string) => void;
  onUndoRewind?: () => void;
  onBackgroundTool?: () => void;
  onForked?: (session: SessionSummaryView) => void;
  onPinToggled?: (turnId: string, pinned: boolean) => void;
  onRetryTurn?: (turnId: string) => void;
  /** Shows `loadingFallback` while there are no turns to show. */
  isLoading?: boolean;
  loadingFallback?: React.ReactNode;
  className?: string;
  ref?: React.Ref<HTMLDivElement>;
}

export function ChatStream({
  sessionId,
  turns,
  isStreaming = false,
  fileChangesSnapshot,
  latestSwarmActivityOverride,
  canControlSwarmLifecycle = false,
  isSwarmMutating = false,
  onStopSwarmAgent,
  onResumeSwarmAgent,
  onOpenSwarmFile,
  onOpenSwarmTab,
  onOpenSwarmView,
  onFileChangesUpdated,
  pendingPermission,
  pendingPermissionQueueCount = 1,
  isPermissionSubmitting = false,
  pendingQuestion,
  softInterrupts = [],
  midTurnMessages,
  isQueuePaused = false,
  rewoundTurnId,
  onPermissionDecision,
  onQuestionSubmit,
  onQuestionDismiss,
  onCancelSoftInterrupt,
  onPromoteQueuedToSteer,
  onEditMidTurnMessage,
  onSendQueuedNow,
  onCancelMidTurnMessage,
  onRewindTurn,
  onUndoRewind,
  onBackgroundTool,
  onForked,
  onPinToggled,
  onRetryTurn,
  isLoading,
  loadingFallback,
  className,
  ref,
}: ChatStreamProps) {
  const adapter = useVsCodeMessageHostAdapter({
    sessionId,
    onSnapshotUpdated: onFileChangesUpdated,
    onForked,
  });

  const sharedTurns = React.useMemo(() => turns.map(toSharedTurn), [turns]);
  const sharedFileChanges = React.useMemo(
    () =>
      fileChangesSnapshot
        ? toSharedFileChangesSnapshot(fileChangesSnapshot)
        : null,
    [fileChangesSnapshot],
  );
  const sharedMidTurnItems = React.useMemo<MessageMidTurnItem[]>(() => {
    if (midTurnMessages && midTurnMessages.length > 0) {
      return midTurnMessages.map((item) => ({
        id: item.id,
        sessionId: item.sessionId,
        mode: item.mode,
        text: item.text,
        createdAtMs: item.createdAtMs,
      }));
    }
    return softInterrupts.map((item) => ({
      id: item.id,
      sessionId: sessionId ?? "",
      mode: "steer" as const,
      text: item.text,
      createdAtMs: item.queuedAtMs,
    }));
  }, [midTurnMessages, sessionId, softInterrupts]);

  const handleCancelMidTurn = React.useMemo(() => {
    if (onCancelMidTurnMessage) {
      return (id: string) => onCancelMidTurnMessage(id);
    }
    if (onCancelSoftInterrupt) {
      return (id: string) => onCancelSoftInterrupt(id);
    }
    return undefined;
  }, [onCancelMidTurnMessage, onCancelSoftInterrupt]);

  const handleFileChangesUpdated = React.useMemo(
    () =>
      onFileChangesUpdated
        ? (next: MessageFileChangesSnapshot) =>
            onFileChangesUpdated(fromSharedFileChangesSnapshot(next))
        : undefined,
    [onFileChangesUpdated],
  );

  const handlePermissionDecision = React.useMemo(
    () =>
      onPermissionDecision
        ? (
            decision: "allow_once" | "allow_always" | "deny",
            req: SharedApprovalCardProps["request"],
          ) => onPermissionDecision(decision, req as ApprovalCardRequest)
        : undefined,
    [onPermissionDecision],
  );

  return (
    <MessageHostProvider adapter={adapter}>
      <MessageStream
        ref={ref}
        sessionId={sessionId}
        turns={sharedTurns}
        isStreaming={isStreaming}
        fileChangesSnapshot={sharedFileChanges}
        latestSwarmActivityOverride={latestSwarmActivityOverride}
        canControlSwarmLifecycle={canControlSwarmLifecycle}
        isSwarmMutating={isSwarmMutating}
        onStopSwarmAgent={onStopSwarmAgent}
        onResumeSwarmAgent={onResumeSwarmAgent}
        onOpenSwarmFile={onOpenSwarmFile}
        onOpenSwarmTab={onOpenSwarmTab}
        onOpenSwarmView={onOpenSwarmView}
        onFileChangesUpdated={handleFileChangesUpdated}
        pendingPermission={pendingPermission}
        pendingPermissionQueueCount={pendingPermissionQueueCount}
        isPermissionSubmitting={isPermissionSubmitting}
        pendingQuestion={pendingQuestion}
        midTurnMessages={sharedMidTurnItems}
        isQueuePaused={isQueuePaused}
        rewoundTurnId={rewoundTurnId}
        onPermissionDecision={handlePermissionDecision}
        onQuestionSubmit={onQuestionSubmit}
        onQuestionDismiss={onQuestionDismiss}
        onPromoteQueuedToSteer={onPromoteQueuedToSteer}
        onEditMidTurnMessage={onEditMidTurnMessage}
        onSendQueuedNow={onSendQueuedNow}
        onCancelMidTurnMessage={handleCancelMidTurn}
        onRewindTurn={onRewindTurn}
        onUndoRewind={onUndoRewind}
        onBackgroundTool={onBackgroundTool}
        onPinToggled={onPinToggled}
        onRetryTurn={onRetryTurn}
        isLoading={isLoading}
        loadingFallback={loadingFallback}
        className={className}
      />
    </MessageHostProvider>
  );
}
