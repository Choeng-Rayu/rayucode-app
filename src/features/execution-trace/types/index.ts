import type { SwarmActivityModel } from "@rayu-dev/rayucode-session-core/client"
import type { MessageTurnNotice } from "@rayu-dev/rayucode-message-ui"
import type {
  ExecutionTurn,
  FileChangeActionKind,
  FileChangeActionResponse,
  FileChangeConflict,
  FileChangeDiffPayload,
  FileChangeEntrySummary,
  FileChangeHunk,
  FileChangeKind,
  FileChangesSnapshot,
  FileChangeStatus,
  FileReadStep,
  InlineDiffCardData,
  InlineDiffHunkLine,
  ListStep,
  SessionSummary,
  ShellCommandStep,
  TraceGroup,
  TraceStepItem,
  TraceTimelineItem,
  TurnOutputArtifact,
} from "@/lib/ipc-client"

export type {
  ExecutionTurn,
  FileChangeActionKind,
  FileChangeActionResponse,
  FileChangeConflict,
  FileChangeDiffPayload,
  FileChangeEntrySummary,
  FileChangeHunk,
  FileChangeKind,
  FileChangesSnapshot,
  FileChangeStatus,
  FileReadStep,
  InlineDiffCardData,
  InlineDiffHunkLine,
  ListStep,
  SessionSummary,
  ShellCommandStep,
  TraceGroup,
  TraceStepItem,
  TraceTimelineItem,
  TurnOutputArtifact,
}

export type CitationKind =
  | "code"
  | "excel"
  | "word"
  | "markdown"
  | "browser"
  | "slide"

export interface CitationItem {
  label: string
  kind: CitationKind
  file: string
  line?: number
}

export interface AnswerBullet {
  id: string
  title: string
  body: string
  citations: CitationItem[]
}

export type DiffDecision = "pending" | "accepted" | "rejected"

export type LiveTraceEvent =
  | { type: "reasoning-delta"; delta: string }
  | { type: "note"; text: string }
  | { type: "promote-note" }
  | { type: "tool-status"; label: string | null }
  | {
      type: "step"
      groupId?: string
      groupTitle?: string
      step: TraceStepItem
    }
  | { type: "artifact"; artifact: TurnOutputArtifact }
  | { type: "swarm-activity"; activity: SwarmActivityModel }
  | { type: "file-changes"; snapshot: FileChangesSnapshot }
  | { type: "answer-delta"; delta: string }
  | { type: "answer-replace"; text: string }
  | { type: "summary-title"; title: string }
  | { type: "bullet"; bullet: AnswerBullet }
  | { type: "diff"; diffCard: InlineDiffCardData }
  | { type: "duration"; workedDuration: string }
  | { type: "credits"; credits: string; creditsExact?: string }
  | { type: "kv-cache-miss"; reason: string }
  | {
      type: "model-fallback"
      requestedModel: string
      servedModel: string
      servedModelLabel?: string
      reason?: string
      message: string
    }
  | { type: "connection-phase"; phase: string | null }
  | { type: "turn-notice"; notice: MessageTurnNotice }
  | {
      type: "complete"
      workedDuration: string
      credits?: string
      creditsExact?: string
      kvCachePct?: number
      kvCacheMissReason?: string
      modelFallbackNotice?: string
      timestamp?: string
    }
