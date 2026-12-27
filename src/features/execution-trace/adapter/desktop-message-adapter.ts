import * as React from "react"
import {
  isLocalhostBrowserUrl,
  toModelAccessPromptPayload,
} from "@rayu-dev/rayucode-message-ui"
import type {
  MessageApprovalRequest,
  MessageArtifactExtraAction,
  MessageClarifyingQuestionRequest,
  MessageFileChangeHunk,
  MessageFileChangesSnapshot,
  MessageHostAdapter,
  MessageInlineDiffCard,
  MessageMidTurnItem,
  MessageOutputArtifact,
  MessageTurn,
} from "@rayu-dev/rayucode-message-ui"
import type { SwarmAgentNode } from "@rayu-dev/rayucode-session-core/client"
import type { QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { changesQueryKeys } from "@/features/changes"
import {
  useAppStore,
  type MidTurnMessageItem,
  type PendingPermission,
  type PendingQuestion,
} from "@/lib/app-store"
import { openFileInPreview } from "@/lib/file-preview-router"
import { ipcClient } from "@/lib/ipc-client"
import { fileChangePathsMatch } from "@/lib/platform-paths"

import { describeAgentPermission } from "../../../../electron/shared/agent-permissions.js"
import {
  forkTurnFromHere,
  openDiffInVSCode,
} from "../api/trace-api"
import type {
  ExecutionTurn,
  FileChangeHunk,
  FileChangesSnapshot,
  InlineDiffCardData,
  SessionSummary,
} from "../types"

export function toMessageInlineDiffCard(
  diff: InlineDiffCardData
): MessageInlineDiffCard {
  return {
    id: diff.id,
    file: diff.file,
    additions: diff.additions,
    deletions: diff.deletions,
    ownerBadge: diff.ownerBadge,
    hint: diff.hint,
    accepted: diff.accepted,
    rejected: diff.rejected,
    lines: diff.lines.map((line) => ({
      kind: line.type === "ctx" ? "context" : line.type,
      lineNumber: line.lineNumber,
      mark: line.mark,
      text: line.content,
    })),
  }
}

const messageTurnCache = new WeakMap<ExecutionTurn, MessageTurn>()

export function toMessageTurn(turn: ExecutionTurn): MessageTurn {
  const cached = messageTurnCache.get(turn)
  if (cached) return cached
  const adapted: MessageTurn = {
    id: turn.id,
    sessionId: turn.sessionId,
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
    notes: turn.notes,
    groups: turn.groups,
    timeline: turn.timeline,
    swarmActivity: turn.swarmActivity,
    answerIntro: turn.answerIntro,
    answerSummaryTitle: turn.answerSummaryTitle,
    answerBullets: turn.answerBullets,
    diffCard:
      turn.diffCard && turn.diffCard.lines.length > 0
        ? toMessageInlineDiffCard(turn.diffCard)
        : undefined,
    artifacts: turn.outputArtifact ? [turn.outputArtifact] : undefined,
    timestamp: turn.timestamp,
    credits: turn.credits || undefined,
    creditsExact: turn.creditsExact,
    kvCachePct: turn.kvCachePct,
    kvCacheMissReason: turn.kvCacheMissReason,
    pinned: turn.pinned,
    sourceEndMessageIndex: turn.sourceEndMessageIndex,
    sourceEndMessageId: turn.sourceEndMessageId,
  }
  messageTurnCache.set(turn, adapted)
  return adapted
}

function toMessageHunk(hunk: FileChangeHunk): MessageFileChangeHunk {
  return {
    oldStart: hunk.old_start,
    oldLines: hunk.old_lines,
    newStart: hunk.new_start,
    newLines: hunk.new_lines,
    header: hunk.header,
    lines: hunk.lines,
  }
}

export function toMessageFileChangesSnapshot(
  snap: FileChangesSnapshot
): MessageFileChangesSnapshot {
  return {
    sessionId: snap.session_id,
    latestTurnId: snap.latest_turn_id,
    totalPendingFiles: snap.total_pending_files,
    totalAdditions: snap.total_additions,
    totalDeletions: snap.total_deletions,
    files: snap.files.map((entry) => ({
      path: entry.path,
      displayPath: entry.display_path,
      oldPath: entry.old_path,
      kind: entry.kind,
      status: entry.status,
      additions: entry.additions,
      deletions: entry.deletions,
      changedInLatestTurn: entry.changed_in_latest_turn,
      turnId: entry.turn_id,
      editCount: entry.edit_count,
      isBinary: entry.is_binary,
      undoable: entry.undoable,
      canRedo: entry.can_redo,
      previewHunks: (entry.preview_hunks ?? []).map(toMessageHunk),
      previewTruncated: Boolean(entry.preview_truncated),
      updatedAtMs: entry.updated_at_ms,
    })),
  }
}

export function toMessageApprovalRequest(
  req: PendingPermission,
  agents: readonly SwarmAgentNode[] = []
): MessageApprovalRequest {
  const agent = describeAgentPermission(req, agents)
  return {
    sessionId: req.sessionId,
    requestId: req.requestId,
    toolName: req.toolName,
    description: agent?.description ?? req.description,
    ...(agent?.agent ? { agentName: agent.agent } : {}),
  }
}

export function toMessageClarifyingQuestionRequest(
  req: PendingQuestion
): MessageClarifyingQuestionRequest {
  const first = req.questions[0]
  return {
    requestId: req.requestId,
    sessionId: req.sessionId,
    prompt: first?.question ?? "",
    multiSelect: first?.multiSelect,
    options: (first?.options ?? []).map((opt, idx) => ({
      id: `opt_${idx}`,
      key: String(idx + 1),
      title: opt.label,
      subtitle: opt.description || undefined,
      preview: opt.preview || undefined,
    })),
    questions: req.questions.map((q) => ({
      question: q.question,
      header: q.header,
      multiSelect: q.multiSelect,
      placeholder: "Add a custom answer or clarification...",
      options: q.options.map((opt, idx) => ({
        id: `${q.header}_${idx}`,
        key: String(idx + 1),
        title: opt.label,
        subtitle: opt.description || undefined,
        preview: opt.preview || undefined,
      })),
    })),
  }
}

export function toMessageMidTurnItem(
  item: MidTurnMessageItem
): MessageMidTurnItem {
  return {
    id: item.id,
    sessionId: item.sessionId,
    mode: item.mode,
    text: item.text,
    createdAtMs: item.createdAtMs,
  }
}

export interface DesktopMessageAdapterOptions {
  queryClient?: QueryClient
  onForked?: (session: SessionSummary) => void
}

function buildDesktopArtifactExtraActions(
  artifact: MessageOutputArtifact
): MessageArtifactExtraAction[] {
  if (artifact.kind === "slide") {
    return [
      {
        id: "open-powerpoint",
        label: "Open in Microsoft PowerPoint",
        isExternal: true,
        onSelect: () => {
          const deck = useAppStore.getState().slideDeck
          if (!deck || deck.slides.length === 0) {
            toast.error("No presentation deck loaded yet")
            return
          }
          void ipcClient.native
            .openInPowerPoint({
              filePath: deck.filePath,
              title: deck.title,
              slides: deck.slides,
            })
            .then((res) => {
              if (res.ok) {
                toast(`Opened "${deck.title}" in Microsoft PowerPoint`)
              }
            })
        },
      },
    ]
  }
  if (artifact.kind === "word") {
    return [
      {
        id: "open-word",
        label: "Open in Microsoft Word",
        isExternal: true,
        onSelect: () => {
          const targetPath =
            artifact.filePath ||
            useAppStore.getState().liveWordDocument?.filePath
          if (!targetPath) {
            toast.error("No Word document file path available")
            return
          }
          void ipcClient.native.openInWord(targetPath).then((res) => {
            if (res.ok) {
              toast(`Opened "${artifact.title}" in Microsoft Word`)
            } else {
              toast.error(res.error ?? "Could not launch Microsoft Word")
            }
          })
        },
      },
    ]
  }
  if (artifact.kind === "excel") {
    return [
      {
        id: "open-excel",
        label: "Open in Microsoft Excel",
        isExternal: true,
        onSelect: () => {
          const targetPath =
            artifact.filePath ||
            useAppStore.getState().liveExcelWorkbook?.filePath
          if (!targetPath) {
            toast.error("No Excel workbook file path available")
            return
          }
          void ipcClient.native.openInExcel(targetPath).then((res) => {
            if (res.ok) {
              toast(`Opened "${artifact.title}" in Microsoft Excel`)
            } else {
              toast.error(res.error ?? "Could not launch Microsoft Excel")
            }
          })
        },
      },
    ]
  }
  return []
}

export function createDesktopMessageHostAdapter(
  options: DesktopMessageAdapterOptions = {}
): MessageHostAdapter {
  const { queryClient, onForked } = options

  return {
    capabilities: {
      liveStatusPlacement: "footer",
      testIdProfile: "desktop",
      mermaidOpenInSidebar: true,
      diffOpenExternalLabel: "VS Code",
      turnForkAction: true,
      fileSummaryExternalVsCodeButton: true,
      inlineDiffUsesLiveReview: true,
      folderInlineCodeClickable: true,
      artifactPrimaryLabel: "Open in RayuCode split view",
      artifactExtraActions: buildDesktopArtifactExtraActions,
    },
    onOpenFile: (target) => {
      const store = useAppStore.getState()
      const rawPill = target.pillLabel?.trim() || undefined
      const pill =
        rawPill && !/[\\/]/.test(rawPill) ? rawPill : undefined
      if (target.kind === "folder") {
        store.openRightTab("files", target.path)
        return
      }
      if (target.kind === "diagram") {
        store.openDocPreview("diagram", pill || target.path)
        return
      }
      if (target.kind === "code") {
        store.openCodeFile(target.path, target.line ?? null)
        return
      }
      if (target.kind === "browser") {
        store.openInAppBrowser(
          /^https?:\/\//i.test(target.path)
            ? target.path
            : `http://${target.path}`
        )
        return
      }
      const raw =
        target.line && !/:\d+$/.test(target.path)
          ? `${target.path}:${target.line}`
          : target.path
      openFileInPreview(raw, pill)
    },
    onOpenImageDataUrl: (dataUrl, label) => {
      useAppStore.getState().openImageDataUrl(dataUrl, label)
    },
    onOpenDiff: (target) => {
      if (target.external) {
        const lineNum = target.line ?? undefined
        void openDiffInVSCode(target.path, lineNum).then((res) => {
          const lineSuffix = lineNum ? `:${lineNum}` : ""
          if (res.ok) {
            toast(`Opened ${target.path}${lineSuffix} in Visual Studio Code`)
          } else {
            toast.error(res.error)
          }
        })
        return
      }
      useAppStore.getState().openDiffFile(target.path, target.sessionId)
    },
    onOpenExternalUrl: (url) => {
      if (isLocalhostBrowserUrl(url)) {
        useAppStore.getState().openInAppBrowser(url)
        return
      }
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(url, "_blank", "noopener,noreferrer")
      }
    },
    onOpenDiagram: (source, title) => {
      useAppStore.getState().openDiagramPreview(source, title)
    },
    onOpenDocPreview: (kind, pillLabel, filePath) => {
      const store = useAppStore.getState()
      if (filePath) {
        if (kind === "word") {
          store.openWordFile(filePath, pillLabel)
          return
        }
        if (kind === "excel") {
          store.openExcelFile(filePath, pillLabel)
          return
        }
        if (kind === "slide") {
          store.openSlideFile(filePath, pillLabel)
          return
        }
        if (kind === "markdown") {
          store.openMarkdownFile(filePath, pillLabel)
          return
        }
        if (kind === "notebook") {
          store.openNotebookFile(filePath, pillLabel)
          return
        }
      }
      const validTabs = new Set([
        "browser",
        "excel",
        "word",
        "markdown",
        "slide",
        "diagram",
        "pdf",
        "video",
        "audio",
        "image",
        "data",
        "notebook",
      ])
      const tab = validTabs.has(kind)
        ? (kind as
            | "browser"
            | "excel"
            | "word"
            | "markdown"
            | "slide"
            | "diagram"
            | "pdf"
            | "video"
            | "audio"
            | "image"
            | "data"
            | "notebook")
        : "markdown"
      store.openDocPreview(tab, pillLabel)
    },
    onCopyText: async (text, feedbackMessage) => {
      try {
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard?.writeText
        ) {
          await navigator.clipboard.writeText(text)
        }
      } catch {
        // ignore clipboard errors in restricted environments
      }
      if (feedbackMessage) {
        toast(feedbackMessage)
      }
    },
    onNotify: (message, level) => {
      if (level === "error") {
        toast.error(message)
      } else {
        toast(message)
      }
    },
    fileReview: {
      canReview: (sessionId) => {
        const trimmed = sessionId?.trim()
        if (!trimmed) return false
        if (!trimmed.startsWith("ses_")) return true
        return (
          import.meta.env.MODE === "test" &&
          Boolean(
            useAppStore.getState().sessionFileChangesBySession[trimmed]?.files
              ?.length
          )
        )
      },
      getEntryStatus: (sessionId, filePath) => {
        if (!sessionId) return undefined
        const snapshot =
          useAppStore.getState().sessionFileChangesBySession[sessionId]
        if (!snapshot?.files?.length) return undefined
        const match = snapshot.files.find((entry) =>
          fileChangePathsMatch(entry.path, entry.display_path, filePath)
        )
        if (!match) return undefined
        return {
          path: match.path,
          displayPath: match.display_path,
          status: match.status,
          undoable: match.undoable,
          canRedo: match.can_redo,
        }
      },
      runAction: async (sessionId, action, opts) => {
        const cleanOpts =
          opts && (opts.path !== undefined || opts.force !== undefined)
            ? {
                ...(opts.path !== undefined ? { path: opts.path } : {}),
                ...(opts.force ? { force: true } : {}),
              }
            : undefined
        const response = await ipcClient.fileChanges.action(
          sessionId,
          action,
          cleanOpts
        )
        if (response.snapshot) {
          useAppStore
            .getState()
            .setSessionFileChanges(
              response.snapshot.session_id || sessionId,
              response.snapshot
            )
        }
        if (queryClient) {
          void queryClient.invalidateQueries({
            queryKey: changesQueryKeys.state(),
          })
          void queryClient.invalidateQueries({
            queryKey: ["inspector", "changes"],
          })
        }
        return {
          ok: response.ok,
          message: response.message,
          conflicts: (response.conflicts ?? []).map((c) => ({
            path: c.path,
            displayPath: c.display_path,
            reason: c.reason,
          })),
          snapshot: response.snapshot
            ? toMessageFileChangesSnapshot(response.snapshot)
            : undefined,
        }
      },
      loadFileDiff: async (sessionId, filePath) => {
        const payload = await ipcClient.fileChanges.diff(sessionId, filePath)
        if (!payload) return null
        return {
          hunks: (payload.hunks ?? []).map(toMessageHunk),
          isBinary: payload.is_binary,
        }
      },
    },
    onForkTurn: async ({
      sessionId,
      turnId,
      upToMessageIndex,
      upToMessageId,
    }) => {
      const boundary =
        upToMessageIndex !== undefined || upToMessageId !== undefined
          ? { upToMessageIndex, upToMessageId }
          : undefined
      const result = await forkTurnFromHere(sessionId, turnId, boundary)
      if (result.ok) {
        onForked?.(result.data)
        toast("Forked new session from this point · original kept as is")
      } else {
        toast.error(result.error)
      }
    },
    onEnableUseAllCredits: async () => {
      try {
        const nextAuth = await ipcClient.auth.setLimitMode("full_credits")
        useAppStore.getState().setAuthState(nextAuth)
        if (queryClient) {
          void queryClient.invalidateQueries({ queryKey: ["settings"] })
        }
        return true
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Couldn't enable Use all credits right now."
        toast.error(message)
        return false
      }
    },
    onOpenUsageView: () => {
      useAppStore.getState().setActiveRoute("settings")
    },
    onOpenModelPicker: () => {
      if (typeof document === "undefined") return
      const trigger = document.querySelector<HTMLButtonElement>(
        '[data-testid="model-effort-trigger"]'
      )
      trigger?.click()
    },
    onOpenSignIn: () => {
      useAppStore.getState().setAuthDialogOpen(true)
    },
    onOpenModelAccessPrompt: (notice) => {
      useAppStore
        .getState()
        .openModelAccessPrompt(toModelAccessPromptPayload(notice))
    },
  }
}

export const DEFAULT_DESKTOP_MESSAGE_ADAPTER = createDesktopMessageHostAdapter()

export function useDesktopMessageHostAdapter(
  options: DesktopMessageAdapterOptions = {}
): MessageHostAdapter {
  const { queryClient, onForked } = options
  return React.useMemo(
    () => createDesktopMessageHostAdapter({ queryClient, onForked }),
    [onForked, queryClient]
  )
}
