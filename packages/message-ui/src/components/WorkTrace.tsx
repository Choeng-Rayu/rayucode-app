import * as React from "react";
import {
  BookOpen,
  ChevronRight,
  FileDiff,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  Hand,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Monitor,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";

import {
  useMessageHost,
  useMessageSessionId,
} from "../adapter/MessageHostContext";
import { cn } from "../helpers/cn";
import { getFileColorClass } from "../helpers/file-icon-theme";
import { classifyFilePreviewCategory } from "../helpers/file-preview-classifier";
import { RayuProcessingMark } from "../helpers/RayuProcessingMark";
import { TechFileBadge } from "../helpers/TechFileBadge";
import {
  isEditStepLabel,
  isEditToolName,
  resolveToolVisual,
} from "../helpers/tool-visuals";
import type {
  MessageFileReadStep,
  MessageFileReadTarget,
  MessageListStep,
  MessagePreviewDocKind,
  MessageShellCommandStep,
  MessageTraceGroup,
  MessageTraceStepItem,
  MessageTraceTimelineItem,
} from "../types";
import { DiffCodeView } from "./DiffCodeView";
import { EditorialMarkdown } from "./EditorialMarkdown";
import { InlineDiffCard } from "./InlineDiffCard";
import { LiveElapsedClock } from "./LiveElapsedClock";
import { ShellCard } from "./ShellCard";
import { ToolDuration } from "./ToolDuration";
import { ToolStepCard } from "./ToolStepCard";
import { ToolVisualIcon } from "./ToolVisualIcon";
import { describeConnectionPhase } from "../lib/connection-phase";

export interface WorkTraceSummaryMetrics {
  fileCount: number;
  cmdCount: number;
  toolCount: number;
  summaryText: string;
}

function isCoalesceableReadStep(
  step: MessageTraceStepItem | undefined,
): step is MessageFileReadStep {
  return Boolean(
    step &&
      step.kind === "read" &&
      step.durationMs === undefined &&
      !isEditStepLabel(step.label) &&
      !isEditToolName(step.toolName) &&
      !(step.diffLines && step.diffLines.length > 0),
  );
}

/**
 * Coalesces consecutive `read` steps within a step list so consecutive file reads
 * render as a single "Explored N files" step with deduplicated file targets.
 * Edit/write/patch steps are never swallowed into read groups.
 */
export function coalesceTraceSteps(
  steps: MessageTraceStepItem[],
): MessageTraceStepItem[] {
  const out: MessageTraceStepItem[] = [];

  for (const step of steps) {
    const prev = out[out.length - 1];
    if (isCoalesceableReadStep(step) && isCoalesceableReadStep(prev)) {
      const existingKeys = new Set(
        prev.files.map((f) => `${f.path}:${f.line}`),
      );
      const mergedFiles: MessageFileReadTarget[] = [...prev.files];
      for (const file of step.files) {
        const key = `${file.path}:${file.line}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          mergedFiles.push(file);
        }
      }
      out[out.length - 1] = {
        ...prev,
        label:
          mergedFiles.length > 1
            ? `Explored ${mergedFiles.length} files`
            : prev.label,
        files: mergedFiles,
      };
    } else if (
      step.kind === "read" &&
      !isEditStepLabel(step.label) &&
      !isEditToolName(step.toolName) &&
      step.files.length > 1
    ) {
      out.push({
        ...step,
        label:
          step.label === "Read"
            ? `Explored ${step.files.length} files`
            : step.label,
      });
    } else {
      out.push(step);
    }
  }

  return out;
}

function isReadSearchOrListStep(s: MessageTraceStepItem): boolean {
  if (s.kind === "search" || s.kind === "list") return true;
  if (s.kind === "read") {
    return (
      !isEditStepLabel(s.label) &&
      !isEditToolName(s.toolName) &&
      !(s.diffLines && s.diffLines.length > 0)
    );
  }
  return false;
}

/**
 * Coalesces consecutive read/search/list groups and merges consecutive FileReadSteps.
 */
export function coalesceTraceGroups(
  groups: MessageTraceGroup[],
): MessageTraceGroup[] {
  const mergedGroups: MessageTraceGroup[] = [];

  for (const group of groups) {
    const coalescedSteps = coalesceTraceSteps(group.steps);
    const prev = mergedGroups[mergedGroups.length - 1];
    const isReadOrSearchGroup =
      group.steps.length > 0 &&
      group.steps.every(isReadSearchOrListStep) &&
      (!group.toolSteps || group.toolSteps.length === 0) &&
      (!group.diffCards || group.diffCards.length === 0);

    const prevIsReadOrSearchGroup =
      prev &&
      prev.steps.length > 0 &&
      prev.steps.every(isReadSearchOrListStep) &&
      (!prev.toolSteps || prev.toolSteps.length === 0) &&
      (!prev.diffCards || prev.diffCards.length === 0);

    if (isReadOrSearchGroup && prevIsReadOrSearchGroup && prev) {
      const combinedSteps = coalesceTraceSteps([
        ...prev.steps,
        ...coalescedSteps,
      ]);
      const readFilesCount = combinedSteps.reduce(
        (acc, s) => (s.kind === "read" ? acc + s.files.length : acc),
        0,
      );
      mergedGroups[mergedGroups.length - 1] = {
        ...prev,
        title:
          readFilesCount > 1
            ? `Explored ${readFilesCount} files`
            : prev.title,
        steps: combinedSteps,
      };
    } else {
      mergedGroups.push({
        ...group,
        steps: coalescedSteps,
      });
    }
  }

  return mergedGroups;
}

export function summarizeWorkTraceMetrics(
  workedDuration: string,
  groups: MessageTraceGroup[],
): WorkTraceSummaryMetrics {
  const uniqueFiles = new Set<string>();
  let cmdCount = 0;
  let toolCount = 0;

  for (const group of groups) {
    for (const step of group.steps) {
      toolCount += 1;
      if (step.kind === "read") {
        for (const f of step.files) {
          uniqueFiles.add(f.path);
        }
      } else if (step.kind === "command") {
        if (step.isMono !== false) {
          cmdCount += 1;
        }
      }
    }
    for (const ts of group.toolSteps ?? []) {
      toolCount += 1;
      if (ts.filePath) {
        uniqueFiles.add(ts.filePath);
      }
      if (
        ts.toolName === "bash" ||
        ts.toolName === "run_command" ||
        ts.toolName === "bg"
      ) {
        cmdCount += 1;
      }
    }
    for (const dc of group.diffCards ?? []) {
      uniqueFiles.add(dc.file);
    }
  }

  const fileCount = uniqueFiles.size;
  const parts: string[] = [`Worked for ${workedDuration}`];
  if (fileCount > 0) {
    parts.push(`${fileCount} ${fileCount === 1 ? "file" : "files"}`);
  }
  if (cmdCount > 0) {
    parts.push(`${cmdCount} ${cmdCount === 1 ? "cmd" : "cmds"}`);
  }

  return {
    fileCount,
    cmdCount,
    toolCount,
    summaryText: parts.join(" · "),
  };
}

export interface WorkTraceProps {
  workedDuration: string;
  startedAtMs?: number;
  isLive?: boolean;
  /** True once answer prose has begun streaming so live Thinking settles cleanly */
  hasAnswer?: boolean;
  liveStatusPlacement?: "header" | "footer";
  connectionPhaseLabel?: string | null;
  notes: string[];
  groups: MessageTraceGroup[];
  timeline?: MessageTraceTimelineItem[];
  activeToolStatus?: string | null;
  showLiveBackgroundPill?: boolean;
  sessionId?: string;
  defaultExpanded?: boolean;
  defaultOpenShellIds?: string[];
  onOpenCodeFile?: (file: string, line?: number | null) => void;
  onOpenDocPreview?: (
    kind: MessagePreviewDocKind,
    pillLabel: string,
    filePath?: string,
  ) => void;
  onBackgroundTool?: () => void;
  className?: string;
}

function TraceGroupIcon({ title }: { title: string }) {
  const lower = title.toLowerCase();
  if (
    lower.includes("edited") ||
    lower.includes("wrote") ||
    lower.includes("patch") ||
    lower.includes("diff")
  ) {
    return (
      <FileDiff
        className="size-[15px] shrink-0 text-code-type"
        aria-hidden="true"
      />
    );
  }
  if (lower.includes("loaded a tool") || lower.includes("skill")) {
    return (
      <Wrench
        className="size-[15px] shrink-0 text-code-str"
        aria-hidden="true"
      />
    );
  }
  if (lower.includes("read files") || lower.includes("explored")) {
    return (
      <Folder
        className="size-[15px] shrink-0 text-folder"
        aria-hidden="true"
      />
    );
  }
  if (lower.includes("searched")) {
    return (
      <Search
        className="size-[15px] shrink-0 text-office-excel"
        aria-hidden="true"
      />
    );
  }
  if (
    lower.includes("viewed an image") ||
    lower.includes("viewed ") ||
    lower.includes("preview")
  ) {
    return (
      <ImageIcon
        className="size-[15px] shrink-0 text-code-num"
        aria-hidden="true"
      />
    );
  }
  if (lower.includes("browser") || lower.includes("computer use")) {
    return (
      <Monitor
        className="size-[15px] shrink-0 text-info"
        aria-hidden="true"
      />
    );
  }
  if (lower.includes("permission")) {
    return (
      <Hand
        className="size-[15px] shrink-0 text-warn"
        aria-hidden="true"
      />
    );
  }
  if (
    lower.includes("inspect") ||
    lower.includes("import") ||
    lower.includes("artifact") ||
    lower.includes("integration")
  ) {
    return (
      <LayoutGrid
        className="size-[15px] shrink-0 text-code-type"
        aria-hidden="true"
      />
    );
  }
  if (
    lower.includes("ran a command") ||
    lower.includes("ran command") ||
    lower.includes("ran ")
  ) {
    return (
      <Terminal
        className="size-[15px] shrink-0 text-brand-text"
        aria-hidden="true"
      />
    );
  }
  return (
    <BookOpen
      className="size-[15px] shrink-0 text-code-fn"
      aria-hidden="true"
    />
  );
}

interface FileReadStepRowProps {
  step: MessageFileReadStep;
  sessionId?: string;
  onOpenCodeFile: (file: string, line?: number | null, path?: string) => void;
  onOpenDocPreview: (
    kind: MessagePreviewDocKind,
    pillLabel: string,
    filePath?: string,
  ) => void;
}

function FileReadStepRow({
  step,
  sessionId,
  onOpenCodeFile,
  onOpenDocPreview,
}: FileReadStepRowProps) {
  const host = useMessageHost();
  const isSkillStep = step.label.toLowerCase().includes("skill");
  const isEditStep =
    isEditStepLabel(step.label) ||
    isEditToolName(step.toolName) ||
    Boolean(step.diffLines && step.diffLines.length > 0);
  const hasDiffLines = Boolean(step.diffLines && step.diffLines.length > 0);
  const hasDiffStats =
    (step.additions !== undefined && step.additions > 0) ||
    (step.deletions !== undefined && step.deletions > 0);
  const [diffOpen, setDiffOpen] = React.useState(true);
  const diffBodyId = React.useId();

  return (
    <div
      data-slot={isEditStep ? "work-step-edit" : "work-step-read"}
      data-testid={`work-step-read-${step.id}`}
      data-tool-category={isEditStep ? "edit" : isSkillStep ? "docs" : "read"}
      className="flex flex-col gap-1 text-[13px] leading-[1.4]"
    >
      <div className="-ml-2 flex w-full flex-wrap items-center gap-2 rounded-[9px] px-2 py-1 text-muted-ink">
        {isEditStep ? (
          <FileDiff
            className="size-3.5 shrink-0 text-code-type"
            aria-hidden="true"
          />
        ) : isSkillStep ? (
          <Wrench
            className="size-3.5 shrink-0 text-code-str"
            aria-hidden="true"
          />
        ) : (
          <BookOpen
            className="size-3.5 shrink-0 text-code-fn"
            aria-hidden="true"
          />
        )}

        <span className="inline-flex flex-wrap items-center gap-1.5">
          {isEditStep ? (
            <span className="rounded px-1.5 py-px text-[11px] font-medium bg-pill-edit-bg text-pill-edit-fg">
              {step.label}
            </span>
          ) : (
            <span className="text-muted-ink">{step.label}</span>
          )}
          {step.files.map((target, idx) => {
            const targetPath = target.path || target.file;
            const category = classifyFilePreviewCategory(targetPath);
            const isExplicitSlideLabel = target.file
              .toLowerCase()
              .includes("slide");
            return (
              <React.Fragment key={`${step.id}-${target.path}-${target.line}`}>
                {idx > 0 && <span className="text-faint">,</span>}
                <span className="inline-flex items-center gap-1">
                  <TechFileBadge path={targetPath} className="size-3.5" />
                  <button
                    type="button"
                    data-testid={`trace-file-link-${target.path}`}
                    onClick={() => {
                      if (
                        category === "slide" &&
                        targetPath.toLowerCase().endsWith(".pptx")
                      ) {
                        host.onOpenFile({
                          path: targetPath,
                          kind: "slide",
                          pillLabel: target.file,
                          sessionId,
                        });
                      } else if (category === "slide" || isExplicitSlideLabel) {
                        onOpenDocPreview("slide", "Slide", targetPath);
                      } else if (category === "markdown") {
                        if (onOpenDocPreview) {
                          onOpenDocPreview("markdown", target.file, targetPath);
                        } else {
                          host.onOpenFile({
                            path: targetPath,
                            kind: "markdown",
                            pillLabel: target.file,
                            sessionId,
                          });
                        }
                      } else if (
                        category === "excel" ||
                        category === "word" ||
                        category === "video" ||
                        category === "audio" ||
                        category === "image" ||
                        category === "pdf" ||
                        category === "data" ||
                        category === "notebook"
                      ) {
                        host.onOpenFile({
                          path: targetPath,
                          kind: category,
                          pillLabel: target.file,
                          sessionId,
                        });
                      } else {
                        onOpenCodeFile(target.file, target.line, target.path);
                      }
                    }}
                    className={cn(
                      "cursor-pointer font-mono text-[12.2px] underline decoration-hairline-strong underline-offset-[3px] transition-colors hover:text-ink hover:decoration-current focus-visible:rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      getFileColorClass(targetPath),
                    )}
                  >
                    {target.rangeLabel}
                  </button>
                </span>
              </React.Fragment>
            );
          })}
        </span>

        {hasDiffStats ? (
          <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums">
            {step.additions ? (
              <span className="text-diff-add-fg">+{step.additions}</span>
            ) : null}
            {step.additions && step.deletions ? " " : null}
            {step.deletions ? (
              <span className="text-diff-del-fg">−{step.deletions}</span>
            ) : null}
          </span>
        ) : null}

        <ToolDuration durationMs={step.durationMs} />

        {hasDiffLines ? (
          <button
            type="button"
            data-testid={`trace-step-diff-toggle-${step.id}`}
            aria-expanded={diffOpen}
            aria-controls={diffBodyId}
            onClick={() => setDiffOpen((prev) => !prev)}
            title={diffOpen ? "Hide inline diff" : "Show inline diff"}
            className="ml-0.5 inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-ink transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{diffOpen ? "Hide diff" : "View diff"}</span>
            <ChevronRight
              className={cn(
                "size-3 shrink-0 transition-transform duration-150",
                diffOpen && "rotate-90 text-ink",
              )}
              aria-hidden="true"
            />
          </button>
        ) : null}
      </div>

      {hasDiffLines && diffOpen && step.diffLines ? (
        <div
          id={diffBodyId}
          data-slot="work-step-diff-preview"
          data-testid={`work-step-diff-${step.id}`}
          className="overflow-hidden rounded-[10px] border border-hairline bg-inset shadow-bevel-surface"
        >
          <DiffCodeView
            lines={step.diffLines}
            keyPrefix={step.id}
            maxVisibleLines={12}
            showFileHeaders="multi"
            compact
          />
        </div>
      ) : null}
    </div>
  );
}

interface TraceGroupSectionProps {
  group: MessageTraceGroup;
  sessionId?: string;
  isLive?: boolean;
  defaultOpen?: boolean;
  defaultOpenShellSet: Set<string>;
  onOpenCodeFile: (file: string, line?: number | null, path?: string) => void;
  onOpenDocPreview: (
    kind: MessagePreviewDocKind,
    pillLabel: string,
    filePath?: string,
  ) => void;
  onMoveShellToBackground?: (step: MessageShellCommandStep) => void;
}

function TraceGroupSection({
  group,
  sessionId,
  isLive = false,
  defaultOpen = true,
  defaultOpenShellSet,
  onOpenCodeFile,
  onOpenDocPreview,
  onMoveShellToBackground,
}: TraceGroupSectionProps) {
  const host = useMessageHost();
  const [groupOpen, setGroupOpen] = React.useState(defaultOpen);
  const railId = `work-rail-${group.id}`;
  const hasSteps =
    group.steps.length > 0 ||
    (group.toolSteps?.length ?? 0) > 0 ||
    (group.diffCards?.length ?? 0) > 0;

  const renderFileReadStep = (step: MessageFileReadStep) => (
    <FileReadStepRow
      key={step.id}
      step={step}
      sessionId={sessionId}
      onOpenCodeFile={onOpenCodeFile}
      onOpenDocPreview={onOpenDocPreview}
    />
  );

  const renderListOrPreviewStep = (step: MessageListStep) => {
    if (step.kind === "previews") {
      return (
        <div
          key={step.id}
          data-slot="work-step-previews"
          className="flex flex-col gap-1.5"
        >
          {step.text || step.durationMs !== undefined ? (
            <div className="-ml-2 flex w-full items-center gap-2 rounded-[9px] px-2 py-1 text-[13px] leading-[1.4] text-muted-ink">
              <ImageIcon
                className="size-3.5 shrink-0 text-code-num"
                aria-hidden="true"
              />
              {step.text && <span>{step.text}</span>}
              <ToolDuration durationMs={step.durationMs} />
            </div>
          ) : null}
          {step.previews && step.previews.length > 0 && (
            <div className="flex items-stretch gap-2.5 overflow-x-auto pt-1 pb-0.5">
              {step.previews.map((thumb) => {
                if (thumb.kind === "slide") {
                  return (
                    <button
                      key={thumb.id}
                      type="button"
                      data-testid={`work-slide-thumb-${thumb.id}`}
                      onClick={() => {
                        if (thumb.filePath) {
                          host.onOpenFile({
                            path: thumb.filePath,
                            kind: "slide",
                            pillLabel: thumb.pillLabel,
                            sessionId,
                          });
                        } else {
                          onOpenDocPreview("slide", thumb.pillLabel);
                        }
                      }}
                      className="flex h-[88px] w-[156px] shrink-0 cursor-pointer flex-col justify-between overflow-hidden rounded-[9px] border border-premium bg-raised px-3 py-2 text-left shadow-sm transition-all hover:-translate-y-px hover:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div>
                        <div className="truncate font-mono text-[8px] font-medium text-muted-ink uppercase">
                          {thumb.badge || ".pptx"}
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-tight font-semibold text-office-ppt">
                          {thumb.label}
                        </div>
                      </div>
                      <div className="my-1 h-px w-full bg-hairline" />
                      <div className="truncate text-[9px] font-medium text-muted-ink">
                        Open in Slide Studio
                      </div>
                    </button>
                  );
                }

                return (
                  <button
                    key={thumb.id}
                    type="button"
                    onClick={() => {
                      if (
                        thumb.filePath &&
                        (thumb.kind === "word" || thumb.kind === "excel")
                      ) {
                        host.onOpenFile({
                          path: thumb.filePath,
                          kind: thumb.kind,
                          pillLabel: thumb.pillLabel,
                          sessionId,
                        });
                      } else {
                        onOpenDocPreview(
                          thumb.kind,
                          thumb.pillLabel,
                          thumb.filePath,
                        );
                      }
                    }}
                    className="flex h-[70px] w-[112px] shrink-0 cursor-pointer flex-col justify-between rounded-lg border border-premium bg-pane px-2 py-[7px] text-left transition-all hover:-translate-y-px hover:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex items-center gap-1 font-mono text-[10px] text-muted-ink">
                      {thumb.kind === "browser" && (
                        <Globe
                          className="size-[11px] shrink-0 text-info"
                          aria-hidden="true"
                        />
                      )}
                      {thumb.kind === "excel" && (
                        <FileSpreadsheet
                          className="size-[11px] shrink-0 text-office-excel"
                          aria-hidden="true"
                        />
                      )}
                      {thumb.kind === "word" && (
                        <FileText
                          className="size-[11px] shrink-0 text-office-word"
                          aria-hidden="true"
                        />
                      )}
                      {(thumb.kind === "markdown" ||
                        thumb.kind === "pdf" ||
                        thumb.kind === "html") && (
                        <FileText
                          className="size-[11px] shrink-0 text-code-type"
                          aria-hidden="true"
                        />
                      )}
                      {thumb.kind === "diagram" && (
                        <Globe
                          className="size-[11px] shrink-0 text-info"
                          aria-hidden="true"
                        />
                      )}
                      <span>{thumb.badge}</span>
                    </span>
                    <span className="flex flex-col gap-[3px]" aria-hidden="true">
                      <span className="block h-1 w-[78%] rounded-[2px] bg-active" />
                      <span className="block h-1 w-[54%] rounded-[2px] bg-hover" />
                    </span>
                    <span className="truncate text-[10.5px] font-medium text-body">
                      {thumb.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        key={step.id}
        data-slot={`work-step-${step.kind}`}
        data-tool-category={step.kind === "search" ? "search" : "list"}
        className="-ml-2 flex w-full items-center gap-2 rounded-[9px] px-2 py-1 text-[13px] leading-[1.4] text-muted-ink"
      >
        {step.kind === "search" ? (
          <Search
            className="size-3.5 shrink-0 text-office-excel"
            aria-hidden="true"
          />
        ) : (
          <Folder
            className="size-3.5 shrink-0 text-folder"
            aria-hidden="true"
          />
        )}
        <span>
          {step.text}
          {step.highlight ? (
            <>
              {" "}
              <strong
                className={cn(
                  "rounded px-1.5 py-px font-mono text-[12px] font-medium",
                  step.kind === "search"
                    ? "bg-pill-grep-bg text-pill-grep-fg"
                    : "bg-folder-soft text-folder",
                )}
              >
                {step.highlight}
              </strong>
            </>
          ) : null}
        </span>
        <ToolDuration durationMs={step.durationMs} />
      </div>
    );
  };

  const renderStep = (step: MessageTraceStepItem) => {
    switch (step.kind) {
      case "command":
        return (
          <ShellCard
            key={step.id}
            step={step}
            sessionId={sessionId}
            defaultExpanded={defaultOpenShellSet.has(step.id)}
            onMoveToBackground={onMoveShellToBackground}
          />
        );
      case "read":
        return renderFileReadStep(step);
      case "list":
      case "search":
      case "previews":
        return renderListOrPreviewStep(step);
    }
  };

  return (
    <div data-slot="work-group" className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={groupOpen}
        aria-controls={railId}
        onClick={() => setGroupOpen((prev) => !prev)}
        className="group/work-group inline-flex cursor-pointer items-center gap-2 self-start rounded-lg py-0.5 pr-2 pl-0.5 text-[13.5px] font-normal text-muted-ink transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <TraceGroupIcon title={group.title} />
        <span>{group.title}</span>
        {hasSteps ? (
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-ink transition-all duration-150",
              groupOpen
                ? "rotate-90 opacity-80"
                : "opacity-0 group-hover/work-group:opacity-80",
            )}
            aria-hidden="true"
          />
        ) : null}
      </button>

      {groupOpen && hasSteps && (
        <div
          id={railId}
          data-slot="work-rail"
          className="ml-2 flex flex-col gap-1.5 border-l border-hairline py-0.5 pl-4"
        >
          {group.steps.map(renderStep)}
          {group.toolSteps?.map((ts) => (
            <ToolStepCard key={ts.id} step={ts} sessionId={sessionId} />
          ))}
          {group.diffCards?.map((dc) => (
            <InlineDiffCard
              key={dc.id}
              diff={dc}
              sessionId={sessionId}
              isLive={isLive}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export interface ThinkingPreviewTail {
  /** Newest 3 logical lines (capped to a bounded character window for huge unwrapped paragraphs) */
  tailText: string;
  /** True when earlier lines or characters rolled off the top of the 3-line window */
  hasTruncatedHead: boolean;
}

const THINKING_PREVIEW_MAX_LINES = 3;
const THINKING_PREVIEW_MAX_CHARS = 900;

/**
 * Mirrors RayuCode CLI TUI `prepare_live_reasoning`: keeps the live rolling
 * 3-line tail (including any incomplete partial streaming line at the end) so
 * collapsed thinking streams newest lines continuously instead of freezing on
 * the oldest 3 lines.
 */
export function extractThinkingPreviewTail(
  text: string,
  maxLines = THINKING_PREVIEW_MAX_LINES,
): ThinkingPreviewTail {
  const normalized = text.replace(/\r\n?/g, "\n");
  const rawLines = normalized.split("\n");
  const nonEmptyLines = rawLines.filter((line) => line.trim().length > 0);
  if (nonEmptyLines.length === 0) {
    return { tailText: "", hasTruncatedHead: false };
  }

  let hasTruncatedHead = nonEmptyLines.length > maxLines;
  const tailLines = nonEmptyLines.slice(-maxLines);
  let tailText = tailLines.join("\n");

  if (tailText.length > THINKING_PREVIEW_MAX_CHARS) {
    hasTruncatedHead = true;
    const rawSlice = tailText.slice(-THINKING_PREVIEW_MAX_CHARS);
    const firstSpace = rawSlice.search(/\s/);
    tailText =
      firstSpace > 0 && firstSpace < 80
        ? rawSlice.slice(firstSpace + 1)
        : rawSlice;
  }

  return { tailText, hasTruncatedHead };
}

interface ThinkingDisclosureProps {
  id: string;
  text: string;
  isStreaming?: boolean;
  defaultOpen?: boolean;
}

const THINKING_TOP_FADE_STYLE: React.CSSProperties = {
  maskImage:
    "linear-gradient(to bottom, color-mix(in srgb, currentColor 42%, transparent) 0%, currentColor 32%, currentColor 100%)",
  WebkitMaskImage:
    "linear-gradient(to bottom, color-mix(in srgb, currentColor 42%, transparent) 0%, currentColor 32%, currentColor 100%)",
};

/**
 * Displays AI thinking/reasoning collapsed by default as a live rolling 3-line
 * tail window (matching RayuCode CLI TUI's compact streaming thinking display).
 * As new thinking tokens stream in, the newest 3 visual wrapped lines stay
 * visible at the bottom while older lines roll off the top. Clicking the toggle
 * or the 3-line preview expands ONLY this thinking block to show the full text.
 */
function ThinkingDisclosure({
  id,
  text,
  isStreaming = false,
  defaultOpen = false,
}: ThinkingDisclosureProps) {
  const [open, setOpen] = React.useState(defaultOpen);
  const [isVisuallyClipped, setIsVisuallyClipped] = React.useState(false);
  const previewViewportRef = React.useRef<HTMLSpanElement | null>(null);
  const panelId = `work-reasoning-body-${id}`;

  const { tailText, hasTruncatedHead } = React.useMemo(
    () => extractThinkingPreviewTail(text, THINKING_PREVIEW_MAX_LINES),
    [text],
  );

  // Pin the 3-visual-line viewport to the bottom on every streamed chunk so
  // even a single long unwrapped paragraph rolls smoothly to its latest 3 rows.
  React.useLayoutEffect(() => {
    if (open) return;
    const el = previewViewportRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [open, tailText]);

  // Keep bottom-pinned and track visual overflow across panel/sidebar resizes.
  React.useEffect(() => {
    if (open) return;
    const el = previewViewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight;
      setIsVisuallyClipped(el.scrollHeight > el.clientHeight + 2);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  const showTopFade = hasTruncatedHead || isVisuallyClipped;

  return (
    <div
      data-slot="work-reasoning"
      data-testid="work-reasoning"
      data-expanded={open ? "true" : "false"}
      data-streaming={isStreaming ? "true" : "false"}
      className="flex max-w-[70ch] flex-col gap-1"
    >
      <button
        type="button"
        data-slot="work-reasoning-toggle"
        data-testid="work-reasoning-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((prev) => !prev)}
        className="group/reasoning inline-flex cursor-pointer items-center gap-1.5 self-start rounded-lg py-0.5 pr-2 pl-0.5 text-[12.5px] font-medium text-muted-ink transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Sparkles
          className={cn(
            "size-3.5 shrink-0",
            isStreaming ? "animate-pulse text-brand-text" : "text-code-num",
          )}
          aria-hidden="true"
        />
        <span className={cn(isStreaming && "animate-pulse")}>
          {isStreaming ? "Thinking..." : "Thinking"}
        </span>
        <ChevronRight
          className={cn(
            "size-3 shrink-0 text-muted-ink transition-transform duration-150 group-hover/reasoning:text-ink",
            open && "rotate-90",
          )}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div
          id={panelId}
          data-slot="work-reasoning-body"
          data-testid="work-reasoning-body"
          className="ml-2 border-l-2 border-hairline-strong py-0.5 pl-3 text-[13px] leading-[1.6] whitespace-pre-wrap text-muted-ink"
        >
          {text}
        </div>
      ) : tailText.length > 0 ? (
        <button
          type="button"
          data-slot="work-reasoning-preview"
          data-testid="work-reasoning-preview"
          data-streaming={isStreaming ? "true" : "false"}
          data-rolling-tail="true"
          data-tail-truncated={hasTruncatedHead ? "true" : "false"}
          onClick={() => setOpen(true)}
          title="Expand to read full thinking"
          className={cn(
            "group/thinking-preview ml-2 block w-full cursor-pointer border-l-2 py-0.5 pl-3 text-left text-[12.5px] leading-[1.55] text-muted-ink/85 transition-colors hover:border-brand/60 hover:text-muted-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isStreaming ? "border-brand/50" : "border-hairline-strong",
          )}
        >
          <span
            ref={previewViewportRef}
            data-slot="work-reasoning-preview-viewport"
            className="block max-h-[4.65em] overflow-hidden break-words whitespace-pre-wrap"
            style={showTopFade ? THINKING_TOP_FADE_STYLE : undefined}
          >
            {tailText}
            {isStreaming && (
              <span
                aria-hidden="true"
                data-slot="work-reasoning-cursor"
                className="ml-1 inline-block h-[0.88em] w-[2px] translate-y-[1.5px] animate-pulse rounded-full bg-brand-text/80 align-baseline"
              />
            )}
          </span>
        </button>
      ) : null}
    </div>
  );
}

export const WorkTrace = React.memo(function WorkTrace({
  workedDuration,
  startedAtMs,
  isLive = false,
  hasAnswer = false,
  liveStatusPlacement,
  connectionPhaseLabel,
  notes,
  groups,
  timeline,
  activeToolStatus,
  showLiveBackgroundPill = false,
  sessionId,
  defaultExpanded,
  defaultOpenShellIds = [],
  onOpenCodeFile,
  onOpenDocPreview,
  onBackgroundTool,
  className,
}: WorkTraceProps) {
  const host = useMessageHost();
  const resolvedSessionId = useMessageSessionId(sessionId);
  const effectivePlacement = liveStatusPlacement ?? "header";

  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  const bodyId = React.useId();

  const hasTimeline = Boolean(timeline && timeline.length > 0);
  const expanded = userExpanded ?? defaultExpanded ?? Boolean(isLive);

  const coalescedGroups = React.useMemo(
    () => coalesceTraceGroups(groups),
    [groups],
  );

  const defaultOpenShellSet = React.useMemo(
    () => new Set(defaultOpenShellIds),
    [defaultOpenShellIds],
  );

  const handleOpenCodeFile = React.useCallback(
    (file: string, line?: number | null, path?: string) => {
      const resolvedPath = path || file;
      if (onOpenCodeFile) {
        onOpenCodeFile(resolvedPath, line);
        return;
      }
      host.onOpenFile({
        path: resolvedPath,
        line: line ?? null,
        kind: "code",
        pillLabel: file,
        sessionId: resolvedSessionId,
      });
    },
    [host, onOpenCodeFile, resolvedSessionId],
  );

  const handleOpenDocPreview = React.useCallback(
    (kind: MessagePreviewDocKind, pillLabel: string, filePath?: string) => {
      if (onOpenDocPreview) {
        onOpenDocPreview(kind, pillLabel, filePath);
      } else if (host.onOpenDocPreview) {
        host.onOpenDocPreview(kind, pillLabel, filePath);
      } else if (filePath) {
        host.onOpenFile({
          path: filePath,
          kind,
          pillLabel,
          sessionId: resolvedSessionId,
        });
      }
    },
    [host, onOpenDocPreview, resolvedSessionId],
  );

  const handleLiveBackgroundClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onBackgroundTool) {
      onBackgroundTool();
      return;
    }
    await host.onBackgroundActiveTool?.(resolvedSessionId);
  };

  const interleaveCount = Math.max(notes.length, coalescedGroups.length);
  const hideLiveHeader = Boolean(isLive && effectivePlacement === "footer");
  const hasTraceBodyContent =
    hasTimeline || notes.length > 0 || coalescedGroups.length > 0;

  const traceMetrics = React.useMemo(
    () => summarizeWorkTraceMetrics(workedDuration, coalescedGroups),
    [coalescedGroups, workedDuration],
  );

  const connectionPhase = describeConnectionPhase(connectionPhaseLabel);
  const liveHeaderContent = React.useMemo(
    () => (
      <>
        Working ·{" "}
        <LiveElapsedClock
          startedAtMs={startedAtMs}
          isLive={isLive}
          fallback={workedDuration || "1s"}
        />
        {connectionPhase ? ` · ${connectionPhase}` : null}
      </>
    ),
    [connectionPhase, isLive, startedAtMs, workedDuration],
  );

  const completedHeaderLabel = React.useMemo(() => {
    if (effectivePlacement === "footer") {
      const detailParts: string[] = [];
      if (traceMetrics.fileCount > 0) {
        detailParts.push(
          `${traceMetrics.fileCount} ${traceMetrics.fileCount === 1 ? "file" : "files"}`,
        );
      }
      if (traceMetrics.cmdCount > 0) {
        detailParts.push(
          `${traceMetrics.cmdCount} ${traceMetrics.cmdCount === 1 ? "cmd" : "cmds"}`,
        );
      }
      if (detailParts.length > 0) {
        return `Steps · ${detailParts.join(" · ")}`;
      }
      if (traceMetrics.toolCount > 0) {
        return `${traceMetrics.toolCount} ${traceMetrics.toolCount === 1 ? "step" : "steps"}`;
      }
      if (hasTimeline && timeline?.some((e) => e.type === "reasoning")) {
        return "Thinking & steps";
      }
      return "Execution trace";
    }
    return workedDuration ? `Worked for ${workedDuration}` : "Work trace";
  }, [
    effectivePlacement,
    hasTimeline,
    timeline,
    traceMetrics,
    workedDuration,
  ]);

  if (hideLiveHeader && !hasTraceBodyContent) {
    return null;
  }

  return (
    <div
      data-slot="work-trace"
      data-testid="work-trace"
      data-live={isLive ? "true" : "false"}
      data-depth={expanded ? "1" : "0"}
      className={cn("flex flex-col gap-2.5", className)}
    >
      {!hideLiveHeader && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="work-trace-toggle"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => setUserExpanded(!expanded)}
            title="Inspect execution steps and shell output"
            className={cn(
              "-ml-2 inline-flex cursor-pointer items-center gap-1.5 self-start rounded-full border border-transparent py-1 pr-2.5 pl-2 text-[13px] font-medium text-muted-ink transition-colors hover:border-hairline hover:bg-hover hover:text-ink focus-visible:border-brand focus-visible:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isLive && "text-ink",
            )}
          >
            {isLive && (
              <RayuProcessingMark animated className="size-4 shrink-0" />
            )}
            <span data-testid="work-trace-summary" className="tabular-nums">
              {isLive ? liveHeaderContent : completedHeaderLabel}
            </span>
            <ChevronRight
              className={cn(
                "size-[13px] text-muted-ink transition-transform duration-150",
                expanded && "rotate-90",
              )}
              aria-hidden="true"
            />
          </button>

          {isLive && showLiveBackgroundPill && (
            <button
              type="button"
              data-testid="work-trace-live-bg-btn"
              onClick={(e) => void handleLiveBackgroundClick(e)}
              title="Move foreground command to Background Process Viewer (Alt+B)"
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-hairline bg-pane px-2.5 py-0.5 text-[11px] font-medium text-muted-ink transition-colors hover:border-premium hover:bg-hover hover:text-ink"
            >
              <Layers className="size-3 shrink-0" aria-hidden="true" />
              <span>Background</span>
              <kbd className="ml-0.5 font-mono text-[10px] text-faint">
                Alt+B
              </kbd>
            </button>
          )}
        </div>
      )}

      {expanded && (
        <div
          id={bodyId}
          data-slot="work-body"
          data-testid="work-trace-body"
          className="flex flex-col gap-2.5 pb-1.5"
        >
          {hasTimeline && timeline
            ? timeline.map((entry, idx) => {
                if (entry.type === "reasoning") {
                  const isActivelyReasoning = Boolean(
                    isLive &&
                      !activeToolStatus &&
                      !hasAnswer &&
                      idx === timeline.length - 1,
                  );
                  return (
                    <ThinkingDisclosure
                      key={entry.id}
                      id={entry.id}
                      text={entry.text}
                      isStreaming={isActivelyReasoning}
                    />
                  );
                }
                if (entry.type === "note") {
                  return (
                    <div
                      key={entry.id}
                      data-slot="work-note"
                      className="rayu-prose max-w-[70ch] min-w-0 text-[14px] leading-[1.6] break-words text-ink"
                    >
                      <EditorialMarkdown content={entry.text} inline />
                    </div>
                  );
                }
                const coalescedGroup = {
                  ...entry.group,
                  steps: coalesceTraceSteps(entry.group.steps),
                };
                const isImagePreviewGroup = coalescedGroup.steps.some(
                  (s) => s.kind === "previews",
                );
                return (
                  <TraceGroupSection
                    key={coalescedGroup.id}
                    group={coalescedGroup}
                    sessionId={resolvedSessionId}
                    isLive={Boolean(isLive)}
                    defaultOpen={isImagePreviewGroup || Boolean(isLive)}
                    defaultOpenShellSet={defaultOpenShellSet}
                    onOpenCodeFile={handleOpenCodeFile}
                    onOpenDocPreview={handleOpenDocPreview}
                  />
                );
              })
            : Array.from({ length: interleaveCount }, (_, index) => {
                const note = notes[index];
                const group = coalescedGroups[index];
                return (
                  <React.Fragment key={`trace-slice-${index}`}>
                    {note && (
                      <div
                        data-slot="work-note"
                        className="rayu-prose max-w-[70ch] min-w-0 text-[14px] leading-[1.6] break-words text-ink"
                      >
                        <EditorialMarkdown content={note} inline />
                      </div>
                    )}
                    {group && (
                      <TraceGroupSection
                        group={group}
                        sessionId={resolvedSessionId}
                        isLive={Boolean(isLive)}
                        defaultOpen
                        defaultOpenShellSet={defaultOpenShellSet}
                        onOpenCodeFile={handleOpenCodeFile}
                        onOpenDocPreview={handleOpenDocPreview}
                      />
                    )}
                  </React.Fragment>
                );
              })}

          {!hideLiveHeader && isLive && activeToolStatus ? (
            (() => {
              const activeVisual = resolveToolVisual(undefined, {
                label: activeToolStatus,
              });
              return (
                <div
                  data-testid="work-active-tool-status"
                  className="inline-flex items-center gap-2 py-0.5 text-[13px] text-muted-ink"
                >
                  <ToolVisualIcon
                    kind={activeVisual.iconKind}
                    className={cn(
                      "size-[15px] animate-pulse",
                      activeVisual.iconClass,
                    )}
                  />
                  <span className={cn("animate-pulse", activeVisual.accentTextClass)}>
                    {activeToolStatus}
                  </span>
                </div>
              );
            })()
          ) : !hideLiveHeader &&
            isLive &&
            notes.length === 0 &&
            coalescedGroups.length === 0 &&
            !hasTimeline ? (
            <div
              data-testid="work-thinking-indicator"
              className="py-0.5 pl-[25px] text-[12.5px] text-muted-ink"
            >
              Thinking...
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});
