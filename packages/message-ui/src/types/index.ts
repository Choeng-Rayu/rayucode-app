import type { SwarmActivityModel } from "@rayu-dev/rayucode-session-core/client";

export type MessageCitationKind =
  | "code"
  | "excel"
  | "word"
  | "markdown"
  | "browser"
  | "slide"
  | "pdf"
  | "html"
  | "video"
  | "audio"
  | "image"
  | "data"
  | "notebook";

export interface MessageCitationItem {
  label: string;
  file: string;
  line?: number;
  endLine?: number;
  column?: number;
  kind?: MessageCitationKind;
}

export interface MessageAnswerBullet {
  id: string;
  title: string;
  body: string;
  citations: MessageCitationItem[];
}

export interface MessageShellCommandStep {
  id: string;
  kind: "command";
  command: string;
  displayCommand: string;
  output: string;
  exitCode: number;
  statusLabel: string;
  isFailed?: boolean;
  isMono?: boolean;
  toolName?: string;
  intent?: string;
  durationMs?: number;
  filePath?: string;
  additions?: number;
  deletions?: number;
  diffLines?: MessageInlineDiffLine[];
}

export interface MessageFileReadTarget {
  file: string;
  path: string;
  line: number;
  rangeLabel: string;
}

export interface MessageFileReadStep {
  durationMs?: number;
  id: string;
  kind: "read";
  label: string;
  files: MessageFileReadTarget[];
  toolName?: string;
  additions?: number;
  deletions?: number;
  diffLines?: MessageInlineDiffLine[];
}

export type MessagePreviewDocKind =
  | "browser"
  | "excel"
  | "word"
  | "markdown"
  | "slide"
  | "diagram"
  | "pdf"
  | "html";

export interface MessagePreviewThumb {
  id: string;
  kind: MessagePreviewDocKind;
  badge: string;
  label: string;
  pillLabel: string;
  filePath?: string;
}

export interface MessageListStep {
  durationMs?: number;
  id: string;
  kind: "list" | "search" | "previews";
  text: string;
  highlight?: string;
  previews?: MessagePreviewThumb[];
}

export type MessageTraceStepItem =
  | MessageShellCommandStep
  | MessageFileReadStep
  | MessageListStep;

export interface MessageToolStepData {
  id: string;
  toolName: string;
  intent: string;
  status?: "running" | "completed" | "failed";
  durationLabel?: string;
  filePath?: string;
  line?: number;
  additions?: number;
  deletions?: number;
  url?: string;
  payloadJson?: string;
  output?: string;
  diffLines?: MessageInlineDiffLine[];
  subSteps?: Array<{
    id: string;
    label: string;
    status: "completed" | "running" | "failed";
  }>;
}

export interface MessageInlineDiffLine {
  kind: "hunk" | "context" | "add" | "del";
  lineNumber?: number | null;
  oldLine?: number;
  newLine?: number;
  mark?: string;
  text: string;
  filePath?: string;
}

export interface MessageInlineDiffCard {
  id: string;
  file: string;
  additions: number;
  deletions: number;
  ownerBadge?: string;
  hint: string;
  accepted?: boolean;
  rejected?: boolean;
  lines: MessageInlineDiffLine[];
}

export type MessageDiffDecision = "pending" | "accepted" | "rejected";

export interface MessageTraceGroup {
  id: string;
  title: string;
  steps: MessageTraceStepItem[];
  toolSteps?: MessageToolStepData[];
  diffCards?: MessageInlineDiffCard[];
}

export type MessageTraceTimelineItem =
  | { type: "reasoning"; id: string; text: string }
  | { type: "note"; id: string; text: string }
  | { type: "group"; group: MessageTraceGroup };

export interface MessageOutputArtifact {
  kind:
    | "slide"
    | "excel"
    | "word"
    | "markdown"
    | "diagram"
    | "pdf"
    | "html"
    | "file";
  title: string;
  subtitle: string;
  pillLabel: string;
  filePath?: string;
}

export interface MessageImageAttachment {
  name: string;
  dataUrl: string;
  mediaType?: string;
}

export type MessageTurnNoticeSeverity = "limit" | "error";

export interface MessageTurnNotice {
  severity: MessageTurnNoticeSeverity;
  category: string;
  reason?: string;
  title: string;
  message: string;
  scope?: string;
  resetSeconds?: number;
  /** Epoch ms target computed when received, driving live countdowns on transient limits. */
  resetAtMs?: number;
  transient?: boolean;
  httpStatus?: number;
  code?: string;
  requestId?: string;
  rawMessage?: string;
  actionUrl?: string;
  secondaryUrl?: string;
  modelCode?: string;
  creditLimit?: number;
  canEnableUseAllCredits?: boolean;
}

export interface MessageTurn {
  id: string;
  sessionId: string;
  userMessageIndex?: number;
  compactedNotice?: string;
  modelFallbackNotice?: string;
  turnNotice?: MessageTurnNotice;
  userRefFiles?: string;
  userImages?: MessageImageAttachment[];
  userPrompt: string;
  userMeta?: string;
  workedDuration: string;
  /** Immutable epoch ms when a live turn began, enabling leaf-only clock ticks. */
  startedAtMs?: number;
  isLive?: boolean;
  connectionPhaseLabel?: string | null;
  activeToolStatus?: string | null;
  showLiveBackgroundPill?: boolean;
  notes: string[];
  groups: MessageTraceGroup[];
  timeline?: MessageTraceTimelineItem[];
  swarmActivity?: SwarmActivityModel;
  answerIntro: string;
  answerSummaryTitle?: string;
  answerBullets: MessageAnswerBullet[];
  diffCard?: MessageInlineDiffCard;
  diffCards?: MessageInlineDiffCard[];
  artifacts?: MessageOutputArtifact[];
  timestamp: string;
  credits?: string;
  creditsExact?: string;
  kvCachePct?: number;
  kvCacheMissReason?: string;
  pinned?: boolean;
  sourceEndMessageIndex?: number;
  sourceEndMessageId?: string;
}

export type MessageFileChangeKind =
  | "created"
  | "modified"
  | "deleted"
  | "renamed";

export type MessageFileChangeStatus = "pending" | "kept" | "undone";

export type MessageFileChangeActionKind =
  | "keep"
  | "undo"
  | "redo"
  | "keep_all"
  | "undo_all"
  | "redo_all";

export interface MessageFileChangeHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: string[];
}

export interface MessageFileChangeEntry {
  path: string;
  displayPath: string;
  oldPath?: string;
  kind: MessageFileChangeKind;
  status: MessageFileChangeStatus;
  additions: number;
  deletions: number;
  changedInLatestTurn: boolean;
  turnId: number;
  editCount: number;
  isBinary: boolean;
  undoable: boolean;
  canRedo: boolean;
  previewHunks: MessageFileChangeHunk[];
  previewTruncated: boolean;
  updatedAtMs: number;
}

export interface MessageFileChangesSnapshot {
  sessionId: string;
  latestTurnId: number;
  totalPendingFiles: number;
  totalAdditions: number;
  totalDeletions: number;
  files: MessageFileChangeEntry[];
}

export interface MessageFileChangeConflict {
  path: string;
  displayPath: string;
  reason: string;
}

export interface MessageFileChangeActionResult {
  ok: boolean;
  message?: string;
  conflict?: boolean;
  conflicts?: MessageFileChangeConflict[];
  snapshot?: MessageFileChangesSnapshot;
}

export type MessageApprovalRiskTier =
  | "safe"
  | "bounded"
  | "confirm"
  | "catastrophic"
  | "hard_deny";

export interface MessageApprovalRequest {
  sessionId: string;
  requestId: string;
  toolName: string;
  description: string;
  /** The agent that asks. Empty when the main agent asks. */
  agentName?: string;
  command?: string;
  riskTier?: MessageApprovalRiskTier;
  permissionMode?: string;
}

export interface MessageClarifyingOption {
  id: string;
  key: string;
  title: string;
  subtitle?: string;
  preview?: string;
  recommended?: boolean;
}

export interface MessageClarifyingQuestionItem {
  question: string;
  header?: string;
  placeholder?: string;
  multiSelect?: boolean;
  options: MessageClarifyingOption[];
}

export interface MessageClarifyingQuestionSubmitMeta {
  selected?: Record<string, number[]>;
  declined?: boolean;
}

export interface MessageClarifyingQuestionRequest {
  requestId: string;
  sessionId: string;
  prompt: string;
  placeholder?: string;
  multiSelect?: boolean;
  options: MessageClarifyingOption[];
  questions?: MessageClarifyingQuestionItem[];
}

export interface MessageMidTurnItem {
  id: string;
  sessionId: string;
  mode: "steer" | "queue";
  text: string;
  createdAtMs: number;
}
