import * as React from "react";

import type {
  MessageFileChangeActionKind,
  MessageFileChangeActionResult,
  MessageFileChangeHunk,
  MessageOutputArtifact,
  MessageShellCommandStep,
  MessageToolStepData,
  MessageTurnNotice,
} from "../types";

export interface HighlightedCodeToken {
  content: string;
  color?: string;
  tokenClass?: string;
}

export interface MessageArtifactExtraAction {
  id: string;
  label: string;
  isExternal?: boolean;
  onSelect: () => void;
}

export interface MessageHostCapabilities {
  /** "header" (Desktop classic) or "footer" (VS Code bottom live bar) */
  liveStatusPlacement?: "header" | "footer";
  /** Controls testid prefix profile for TurnFileSummaryCard & ApprovalCard */
  testIdProfile?: "desktop" | "vscode";
  /** Show "Insert at Cursor" and "Apply as Diff" buttons in code blocks */
  codeBlockEditorActions?: boolean;
  /** Show "Open in sidebar" button on inline Mermaid cards */
  mermaidOpenInSidebar?: boolean;
  /** Show "Terminal" button on ShellCard */
  shellOpenTerminal?: boolean;
  /** Show "Move to Background (Alt+B)" button on ShellCard */
  shellMoveToBackground?: boolean;
  /** Label for opening external diff (e.g. "Open in VS Code Diff" vs "VS Code") */
  diffOpenExternalLabel?: string;
  /** Primary action label for output artifact dropdown (Desktop) */
  artifactPrimaryLabel?: string;
  /** Extra artifact dropdown actions (e.g. Open in Word/Excel/PowerPoint) */
  artifactExtraActions?: (
    artifact: MessageOutputArtifact,
  ) => MessageArtifactExtraAction[];
  /** Whether to show Fork button on TurnActions */
  turnForkAction?: boolean;
  /** Whether to show Export session button on TurnActions */
  turnExportAction?: boolean;
  /** Show "VS Code" external button per file row in TurnFileSummaryCard */
  fileSummaryExternalVsCodeButton?: boolean;
  /** Show inline "Open Diff" button on each row in TurnFileSummaryCard */
  fileSummaryRowDiffButton?: boolean;
  /** Whether InlineDiffCard uses live host.fileReview (true in VS Code; false in Desktop optimistic mode) */
  inlineDiffUsesLiveReview?: boolean;
  /** Whether folder inline-code pills (e.g. `src/`) render as clickable buttons (true in Desktop right sidebar) */
  folderInlineCodeClickable?: boolean;
}

export interface MessageOpenFileTarget {
  path: string;
  line?: number | null;
  endLine?: number | null;
  column?: number | null;
  kind?: string;
  pillLabel?: string;
  sessionId?: string;
}

export interface MessageOpenDiffTarget {
  path: string;
  line?: number | null;
  sessionId?: string;
  external?: boolean;
}

export interface MessageFileReviewAdapter {
  canReview?: (sessionId?: string) => boolean;
  getEntryStatus?: (
    sessionId: string | undefined,
    filePath: string,
  ) => {
    path?: string;
    displayPath?: string;
    status: "pending" | "kept" | "undone";
    undoable: boolean;
    canRedo: boolean;
  } | undefined;
  runAction: (
    sessionId: string,
    action: MessageFileChangeActionKind,
    opts?: { path?: string; force?: boolean },
  ) => Promise<MessageFileChangeActionResult>;
  loadFileDiff?: (
    sessionId: string,
    filePath: string,
  ) => Promise<{ hunks: MessageFileChangeHunk[]; isBinary?: boolean } | null>;
}

export interface MessageHostAdapter {
  capabilities?: MessageHostCapabilities;
  onOpenFile: (target: MessageOpenFileTarget) => void;
  onOpenImageDataUrl?: (dataUrl: string, label?: string) => void;
  onOpenDiff?: (target: MessageOpenDiffTarget) => void;
  onOpenExternalUrl: (
    url: string,
    opts?: { preferSimpleBrowser?: boolean },
  ) => void;
  onOpenDiagram?: (source: string, title?: string) => void;
  onOpenDocPreview?: (
    kind: string,
    pillLabel: string,
    filePath?: string,
  ) => void;
  onCopyText: (text: string, feedbackMessage?: string) => void | Promise<void>;
  onNotify?: (message: string, level?: "info" | "success" | "error") => void;
  highlightCodeLines?: (
    lines: string[],
    language: string,
  ) => Promise<HighlightedCodeToken[][]>;
  onInsertCodeAtCursor?: (code: string, languageId: string) => void;
  onApplyCodeAsDiff?: (code: string, languageId: string) => void;
  onOpenTerminal?: (sessionId?: string) => void;
  onMoveShellToBackground?: (
    step: MessageShellCommandStep,
    sessionId?: string,
  ) => void | Promise<void>;
  onBackgroundActiveTool?: (sessionId?: string) => void | Promise<void>;
  onToolDomainAction?: (
    toolName: string,
    step: MessageToolStepData,
    sessionId?: string,
  ) => void;
  fileReview?: MessageFileReviewAdapter;
  onForkTurn?: (input: {
    sessionId: string;
    turnId: string;
    upToMessageIndex?: number;
    upToMessageId?: string;
  }) => Promise<void>;
  onTogglePinTurn?: (
    sessionId: string,
    turnId: string,
    nextPinned: boolean,
  ) => Promise<boolean | void>;
  onExportSession?: (sessionId: string) => Promise<void>;
  /** In-app "Use all credits" pacing toggle (called after 1-step confirmation). */
  onEnableUseAllCredits?: () => Promise<boolean | void>;
  /** Open in-app usage / account view. */
  onOpenUsageView?: () => void;
  /** Open the model picker to switch models. */
  onOpenModelPicker?: () => void;
  /** Open sign-in flow when session expires (HTTP 401). */
  onOpenSignIn?: () => void;
  /** Re-open the model access / policy modal from an inline model-access notice. */
  onOpenModelAccessPrompt?: (notice: MessageTurnNotice) => void;
}

const DEFAULT_HOST_ADAPTER: MessageHostAdapter = {
  capabilities: {
    liveStatusPlacement: "header",
    testIdProfile: "vscode",
  },
  onOpenFile: () => {},
  onOpenExternalUrl: (url) => {
    if (typeof window !== "undefined" && typeof window.open === "function") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  },
  onCopyText: async (text) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      // ignore restricted clipboard errors
    }
  },
};

export const MessageHostContext =
  React.createContext<MessageHostAdapter>(DEFAULT_HOST_ADAPTER);

export const MessageSessionContext = React.createContext<string | undefined>(
  undefined,
);

export interface MessageHostProviderProps {
  adapter: MessageHostAdapter;
  children: React.ReactNode;
}

export function MessageHostProvider({
  adapter,
  children,
}: MessageHostProviderProps) {
  return (
    <MessageHostContext.Provider value={adapter}>
      {children}
    </MessageHostContext.Provider>
  );
}

export function useMessageHost(): MessageHostAdapter {
  return React.useContext(MessageHostContext);
}

export function useMessageSessionId(explicitSessionId?: string): string | undefined {
  const ctx = React.useContext(MessageSessionContext);
  return explicitSessionId ?? ctx;
}
