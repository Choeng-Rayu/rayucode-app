import * as React from "react";
import type {
  SwarmActivityModel,
  SwarmAgentNode,
} from "@rayu-dev/rayucode-session-core/client";
import { SwarmChatTriggerStrip } from "../swarm/components/SwarmChatTriggerStrip";
import type { SwarmTabOpenOptions } from "../swarm/types";
import {
  ArrowLeftRight,
  ChevronDown,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Layers,
  List,
  Presentation,
  RotateCcw,
} from "lucide-react";

import {
  MessageSessionContext,
  useMessageHost,
} from "../adapter/MessageHostContext";
import { cn } from "../helpers/cn";
import {
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  parseFileLineTarget,
} from "../helpers/file-preview-classifier";
import { RayuProcessingMark } from "../helpers/RayuProcessingMark";
import { TechFileBadge } from "../helpers/TechFileBadge";
import { resolveToolVisual } from "../helpers/tool-visuals";
import { UiDropdownMenu, type UiDropdownItem } from "../primitives";
import type {
  MessageFileChangesSnapshot,
  MessageOutputArtifact,
  MessageTurn,
} from "../types";
import { CiteLink } from "./CiteLink";
import { EditorialMarkdown } from "./EditorialMarkdown";
import { InlineDiffCard } from "./InlineDiffCard";
import { LiveElapsedClock } from "./LiveElapsedClock";
import { ToolVisualIcon } from "./ToolVisualIcon";
import { TurnActions } from "./TurnActions";
import { TurnFileSummaryCard } from "./TurnFileSummaryCard";
import { TurnNoticeCard } from "./TurnNoticeCard";
import { WorkTrace } from "./WorkTrace";

export function formatTurnResponseMarkdown(turn: MessageTurn): string {
  const parts: string[] = [];
  if (turn.answerIntro.trim()) {
    parts.push(turn.answerIntro.trim());
  }
  if (turn.answerSummaryTitle) {
    parts.push(`### ${turn.answerSummaryTitle}`);
  }
  if (turn.answerBullets.length > 0) {
    const bulletLines = turn.answerBullets.map((bullet, idx) => {
      const cites =
        bullet.citations.length > 0
          ? ` (${bullet.citations.map((c) => c.label).join(", ")})`
          : "";
      return `${idx + 1}. **${bullet.title}** ${bullet.body}${cites}`;
    });
    parts.push(bulletLines.join("\n"));
  }
  return parts.join("\n\n");
}

export interface TurnViewProps {
  turn: MessageTurn;
  fileChangesSnapshot?: MessageFileChangesSnapshot | null;
  swarmActivity?: SwarmActivityModel | null;
  canControlSwarmLifecycle?: boolean;
  isSwarmMutating?: boolean;
  onStopSwarmAgent?: (agent: SwarmAgentNode) => void;
  onResumeSwarmAgent?: (agent: SwarmAgentNode) => void;
  onOpenSwarmFile?: (filePath: string) => void;
  onOpenSwarmTab?: (options?: SwarmTabOpenOptions) => void;
  onOpenSwarmView?: () => void;
  onFileChangesUpdated?: (snapshot: MessageFileChangesSnapshot) => void;
  onFork?: () => void | Promise<void>;
  onPinToggled?: (turnId: string, pinned: boolean) => void;
  onRetry?: (turnId: string) => void;
  onRewind?: (turnId: string) => void;
  onBackgroundTool?: () => void;
  onExport?: (sessionId: string) => void | Promise<void>;
}

const COMPLETED_TURN_PERF_STYLE: React.CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 280px",
};

export const TurnView = React.memo(function TurnView({
  turn,
  fileChangesSnapshot,
  swarmActivity,
  canControlSwarmLifecycle: _canControlSwarmLifecycle = false,
  isSwarmMutating: _isSwarmMutating = false,
  onStopSwarmAgent: _onStopSwarmAgent,
  onResumeSwarmAgent: _onResumeSwarmAgent,
  onOpenSwarmFile: _onOpenSwarmFile,
  onOpenSwarmTab,
  onOpenSwarmView,
  onFileChangesUpdated,
  onFork,
  onPinToggled,
  onRetry,
  onRewind,
  onBackgroundTool,
  onExport,
}: TurnViewProps) {
  const host = useMessageHost();
  const effectivePlacement = host.capabilities?.liveStatusPlacement ?? "header";

  const responseMarkdown = React.useMemo(
    () => formatTurnResponseMarkdown(turn),
    [turn],
  );

  const effectiveSwarmActivity = swarmActivity ?? turn.swarmActivity ?? null;
  const hasAnswer =
    turn.answerIntro.trim().length > 0 || turn.answerBullets.length > 0;
  const hasFileSummary =
    Boolean(fileChangesSnapshot && fileChangesSnapshot.files.length > 0);
  const hasPrimaryDiff =
    !hasFileSummary &&
    Boolean(turn.diffCard && turn.diffCard.lines.length > 0);
  const hasDiffCards =
    !hasFileSummary && Boolean(turn.diffCards && turn.diffCards.length > 0);
  const hasArtifacts = Boolean(turn.artifacts && turn.artifacts.length > 0);
  const hasTraceContent =
    turn.notes.length > 0 ||
    turn.groups.length > 0 ||
    Boolean(turn.timeline && turn.timeline.length > 0);
  const hasUserContent = Boolean(
    turn.compactedNotice ||
      turn.userRefFiles ||
      (turn.userImages && turn.userImages.length > 0) ||
      turn.userPrompt.trim().length > 0 ||
      turn.userMeta,
  );

  const lastTimelineEntry =
    turn.timeline && turn.timeline.length > 0
      ? turn.timeline[turn.timeline.length - 1]
      : null;

  const liveProgressStatus = React.useMemo(() => {
    if (turn.activeToolStatus) return turn.activeToolStatus;
    if (turn.connectionPhaseLabel) return null;
    if (hasAnswer) return "Writing response...";
    if (lastTimelineEntry?.type === "reasoning") return "Thinking...";
    // The clock beside this already says "Working".
    if (turn.groups.length > 0 || turn.notes.length > 0) return null;
    return "Thinking...";
  }, [
    hasAnswer,
    lastTimelineEntry?.type,
    turn.activeToolStatus,
    turn.connectionPhaseLabel,
    turn.groups.length,
    turn.notes.length,
  ]);

  if (
    !turn.isLive &&
    !hasUserContent &&
    !hasAnswer &&
    !hasTraceContent &&
    !hasFileSummary &&
    !hasPrimaryDiff &&
    !hasDiffCards &&
    !hasArtifacts &&
    !effectiveSwarmActivity &&
    !turn.modelFallbackNotice
  ) {
    return null;
  }

  const handleOpenArtifactPrimary = (artifact: MessageOutputArtifact) => {
    if (artifact.filePath) {
      host.onOpenFile({
        path: artifact.filePath,
        kind: artifact.kind === "file" ? undefined : artifact.kind,
        pillLabel: artifact.pillLabel,
        sessionId: turn.sessionId,
      });
    } else if (host.onOpenDocPreview) {
      host.onOpenDocPreview(artifact.kind, artifact.pillLabel);
    }
  };

  const handleFooterBackgroundClick = async () => {
    if (onBackgroundTool) {
      onBackgroundTool();
      return;
    }
    await host.onBackgroundActiveTool?.(turn.sessionId);
  };

  const userRefList = turn.userRefFiles
    ? turn.userRefFiles
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
    : [];

  const shouldMountWorkTrace =
    effectivePlacement === "footer"
      ? hasTraceContent
      : Boolean(turn.isLive || hasTraceContent);

  return (
    <MessageSessionContext.Provider value={turn.sessionId || undefined}>
      <article
        data-slot="execution-turn"
        data-testid={`execution-turn-${turn.id}`}
        data-turn-id={turn.id}
        style={!turn.isLive ? COMPLETED_TURN_PERF_STYLE : undefined}
        // content-visibility clips at the box edge. The extra padding leaves room
        // for rows that stick out to the left, such as the steps pill.
        className="group/turn -mx-2.5 flex min-w-0 flex-col gap-4 px-2.5"
      >
        {turn.compactedNotice && (
          <div
            data-slot="ctx-note"
            className="inline-flex items-center gap-[7px] py-0.5 text-[12.5px] text-muted-ink"
          >
            <List
              className="size-3.5 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
            <span>{turn.compactedNotice}</span>
          </div>
        )}

        {/* User Prompt Bubble */}
        {hasUserContent && (
          <div className="flex max-w-[92%] min-w-0 flex-col items-end gap-1.5 self-end @min-[420px]/chat:max-w-[85%]">
            {userRefList.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1.5">
                {userRefList.map((refItem, idx) => {
                  const parsedRef = parseFileLineTarget(refItem);
                  const category = classifyFilePreviewCategory(parsedRef.path);
                  return (
                    <button
                      key={`${refItem}_${idx}`}
                      type="button"
                      data-slot="user-ref-pill"
                      title={`Open ${refItem}`}
                      onClick={() =>
                        host.onOpenFile({
                          path: parsedRef.path,
                          line: parsedRef.line ?? null,
                          endLine: parsedRef.endLine ?? null,
                          column: parsedRef.column ?? null,
                          kind:
                            category === "folder" || category === "diagram"
                              ? "code"
                              : category,
                          pillLabel: refItem,
                          sessionId: turn.sessionId,
                        })
                      }
                      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[9px] border border-hairline bg-pane px-2.5 py-1 text-xs text-body transition-colors hover:border-premium hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @min-[420px]/chat:max-w-[340px]"
                    >
                      <TechFileBadge
                        path={parsedRef.path}
                        className="size-3.5"
                      />
                      <span className="truncate font-mono text-[11.5px]">
                        {refItem}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {turn.userImages && turn.userImages.length > 0 && (
              <div
                data-slot="user-image-attachments"
                className="flex flex-wrap justify-end gap-2"
              >
                {turn.userImages.map((img, idx) =>
                  host.onOpenImageDataUrl ? (
                    <button
                      key={`${img.name}_${idx}`}
                      type="button"
                      title={`Inspect ${img.name}`}
                      onClick={() =>
                        host.onOpenImageDataUrl?.(img.dataUrl, img.name)
                      }
                      className="cursor-pointer overflow-hidden rounded-xl border border-hairline bg-inset shadow-bevel-surface transition-transform hover:scale-[1.01] hover:border-brand/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <img
                        src={img.dataUrl}
                        alt={img.name}
                        className="block h-24 max-w-[180px] object-cover"
                      />
                    </button>
                  ) : (
                    <img
                      key={`${img.name}_${idx}`}
                      src={img.dataUrl}
                      alt={img.name}
                      className="h-24 max-w-[180px] rounded-xl border border-hairline bg-inset object-cover shadow-bevel-surface"
                    />
                  ),
                )}
              </div>
            )}

            {(turn.userPrompt.trim().length > 0 || Boolean(turn.userMeta)) && (
              <div className="flex items-center gap-1.5">
                {!turn.isLive && onRewind && (
                  <button
                    type="button"
                    data-testid={`turn-rewind-${turn.id}`}
                    onClick={() => onRewind(turn.id)}
                    title="Rewind session to this turn"
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-ink opacity-0 transition-all group-hover/turn:opacity-100 hover:bg-hover hover:text-ink"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                  </button>
                )}
                <div
                  data-slot="msg-user"
                  className="rayu-prose max-w-full rounded-2xl bg-active/85 px-4 py-2.5 text-[14px] leading-[1.6] break-words text-ink whitespace-pre-wrap"
                >
                  {extractPlainTextFileSegments(turn.userPrompt).map(
                    (seg, idx) =>
                      seg.type === "file" ? (
                        <button
                          key={`up-${idx}`}
                          type="button"
                          data-slot="user-inline-file"
                          data-preview-kind={seg.category}
                          title={`Open ${seg.value}`}
                          onClick={() => {
                            const parsed = parseFileLineTarget(seg.value);
                            host.onOpenFile({
                              path: parsed.path,
                              line: parsed.line ?? null,
                              endLine: parsed.endLine ?? null,
                              column: parsed.column ?? null,
                              kind:
                                seg.category === "folder" ||
                                seg.category === "diagram"
                                  ? "code"
                                  : seg.category,
                              sessionId: turn.sessionId,
                            });
                          }}
                          className="inline cursor-pointer rounded px-0.5 font-mono text-[0.9em] font-medium text-brand-text underline decoration-brand/45 underline-offset-3 transition-colors hover:bg-brand-soft/60 hover:text-brand-bright hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {seg.value}
                        </button>
                      ) : (
                        <React.Fragment key={`ut-${idx}`}>
                          {seg.value}
                        </React.Fragment>
                      ),
                  )}
                  {turn.userMeta && (
                    <div className="mt-1.5 font-mono text-[10px] text-muted-ink">
                      {turn.userMeta}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Assistant Execution Trace & Response */}
        <div data-slot="msg-agent" className="flex min-w-0 flex-col gap-3">
          {turn.modelFallbackNotice && (
            <div
              role="status"
              data-slot="model-fallback-notice"
              data-testid="model-fallback-notice"
              className="flex items-start gap-2 rounded-xl border border-warn/30 bg-warn-soft px-3 py-2 text-[12.5px] leading-[1.45] text-ink"
            >
              <ArrowLeftRight
                className="mt-0.5 size-3.5 shrink-0 text-warn"
                aria-hidden="true"
              />
              <span className="min-w-0 break-words">
                {turn.modelFallbackNotice}
              </span>
            </div>
          )}

          {shouldMountWorkTrace && (
            <WorkTrace
              workedDuration={turn.workedDuration}
              startedAtMs={turn.startedAtMs}
              isLive={turn.isLive}
              hasAnswer={hasAnswer}
              liveStatusPlacement={effectivePlacement}
              connectionPhaseLabel={turn.connectionPhaseLabel}
              notes={turn.notes}
              groups={turn.groups}
              timeline={turn.timeline}
              activeToolStatus={turn.activeToolStatus}
              showLiveBackgroundPill={turn.showLiveBackgroundPill}
              sessionId={turn.sessionId}
              defaultExpanded={
                !turn.isLive && !hasAnswer && hasTraceContent ? true : undefined
              }
              onBackgroundTool={onBackgroundTool}
            />
          )}

          {effectiveSwarmActivity && (
            <SwarmChatTriggerStrip
              sessionId={turn.sessionId}
              model={effectiveSwarmActivity}
              isTurnLive={Boolean(turn.isLive)}
              variant="inline"
              onOpenSwarmTab={onOpenSwarmTab}
              onOpenSwarmView={onOpenSwarmView}
            />
          )}

          {hasAnswer && (
            <div
              data-slot="agent-answer"
              className="flex min-w-0 flex-col gap-3 text-[14px] leading-[1.6] break-words text-body"
            >
              {turn.answerIntro.trim().length > 0 && (
                <EditorialMarkdown
                  content={turn.answerIntro}
                  isStreaming={Boolean(turn.isLive)}
                />
              )}

              {turn.answerSummaryTitle && (
                <h3 className="mt-1 -mb-1 text-[15px] font-semibold tracking-tight text-ink">
                  {turn.answerSummaryTitle}
                </h3>
              )}

              {turn.answerBullets.length > 0 && (
                <ol className="rayu-prose m-0 flex max-w-[72ch] list-decimal flex-col gap-2.5 pl-5 text-[14px] leading-[1.6] text-body marker:font-medium marker:text-muted-ink">
                  {turn.answerBullets.map((bullet) => (
                    <li key={bullet.id} className="pl-0.5 text-body">
                      <strong className="font-semibold text-ink">
                        {bullet.title}
                      </strong>{" "}
                      <EditorialMarkdown content={bullet.body} inline />
                      {bullet.citations.length > 0 && (
                        <>
                          {" "}
                          {bullet.citations.map((citation, citeIdx) => (
                            <React.Fragment
                              key={`${bullet.id}-${citation.file}-${citation.line ?? citeIdx}`}
                            >
                              {citeIdx > 0 && (
                                <span
                                  className="mx-[3px] text-muted-ink"
                                  aria-hidden="true"
                                >
                                  ·
                                </span>
                              )}
                              <CiteLink citation={citation} />
                            </React.Fragment>
                          ))}
                        </>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {turn.turnNotice && (
            <TurnNoticeCard
              notice={turn.turnNotice}
              onRetry={onRetry ? () => onRetry(turn.id) : undefined}
            />
          )}

          {hasPrimaryDiff && turn.diffCard && (
            <InlineDiffCard
              diff={turn.diffCard}
              sessionId={turn.sessionId}
              isLive={turn.isLive}
            />
          )}

          {hasDiffCards &&
            turn.diffCards?.map((dc) => (
              <InlineDiffCard
                key={dc.id}
                diff={dc}
                sessionId={turn.sessionId}
                isLive={turn.isLive}
              />
            ))}

          {hasArtifacts && (
            <div className="flex flex-col gap-2">
              {turn.artifacts!.map((artifact, idx) => {
                const extraActions =
                  host.capabilities?.artifactExtraActions?.(artifact) ?? [];
                const canOpen = Boolean(
                  artifact.filePath || host.onOpenDocPreview,
                );
                const dropdownItems: UiDropdownItem[] =
                  extraActions.length > 0
                    ? [
                        {
                          id: "primary",
                          label: (
                            <span>
                              {host.capabilities?.artifactPrimaryLabel ??
                                "Open in RayuCode split view"}
                            </span>
                          ),
                          onSelect: () => handleOpenArtifactPrimary(artifact),
                        },
                        ...extraActions.map((act) => ({
                          id: act.id,
                          label: (
                            <span className="inline-flex items-center gap-2">
                              {act.isExternal && (
                                <ExternalLink
                                  className="size-3.5 shrink-0 text-muted-ink"
                                  aria-hidden="true"
                                />
                              )}
                              <span>{act.label}</span>
                            </span>
                          ),
                          onSelect: act.onSelect,
                        })),
                      ]
                    : [];

                return (
                  <div
                    key={`${artifact.title}_${idx}`}
                    data-testid="turn-output-artifact-card"
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-[14px] border border-hairline bg-raised px-3.5 py-2.5 shadow-bevel-surface"
                  >
                    <button
                      type="button"
                      disabled={!canOpen}
                      onClick={() => handleOpenArtifactPrimary(artifact)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left disabled:cursor-default"
                    >
                      <span
                        className={cn(
                          "grid size-8 shrink-0 place-items-center rounded-[10px] border border-hairline bg-inset",
                          artifact.kind === "slide"
                            ? "text-office-ppt"
                            : artifact.kind === "excel"
                              ? "text-office-excel"
                              : artifact.kind === "word"
                                ? "text-office-word"
                                : "text-code-type",
                        )}
                      >
                        {artifact.kind === "slide" ? (
                          <Presentation className="size-4" aria-hidden="true" />
                        ) : artifact.kind === "excel" ? (
                          <FileSpreadsheet
                            className="size-4"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText className="size-4" aria-hidden="true" />
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-ink">
                          {artifact.title}
                        </span>
                        <span className="block truncate text-xs text-muted-ink">
                          {artifact.subtitle}
                        </span>
                      </span>
                    </button>

                    {dropdownItems.length > 0 ? (
                      <UiDropdownMenu
                        align="end"
                        menuClassName="w-56"
                        items={dropdownItems}
                        trigger={({ toggle }) => (
                          <button
                            type="button"
                            data-testid="artifact-open-trigger"
                            onClick={toggle}
                            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-hairline-strong bg-inset px-3 text-xs font-medium text-ink transition-colors hover:bg-hover"
                          >
                            <span>Open</span>
                            <ChevronDown
                              className="size-3.5 text-muted-ink"
                              aria-hidden="true"
                            />
                          </button>
                        )}
                      />
                    ) : canOpen ? (
                      <button
                        type="button"
                        data-testid="artifact-open-trigger"
                        onClick={() => handleOpenArtifactPrimary(artifact)}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-hairline-strong bg-inset px-3 text-xs font-medium text-ink transition-colors hover:bg-hover"
                      >
                        <ExternalLink
                          className="size-3.5 text-muted-ink"
                          aria-hidden="true"
                        />
                        <span>Open</span>
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          {hasFileSummary && fileChangesSnapshot && (
            <TurnFileSummaryCard
              snapshot={fileChangesSnapshot}
              sessionId={turn.sessionId}
              isLive={turn.isLive}
              onSnapshotUpdated={onFileChangesUpdated}
            />
          )}

          {effectivePlacement === "footer" && turn.isLive && (
            <div
              data-slot="turn-live-footer"
              data-testid={`turn-live-footer-${turn.id}`}
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center gap-2 pt-1 text-[13px] text-muted-ink"
            >
              <span
                data-testid={!hasTraceContent ? "work-trace" : undefined}
                data-live={!hasTraceContent ? "true" : undefined}
                className="inline-flex items-center gap-1.5 font-medium text-ink"
              >
                <RayuProcessingMark animated className="size-4 shrink-0" />
                <span data-testid="work-trace-summary" className="tabular-nums">
                  Working ·{" "}
                  <LiveElapsedClock
                    startedAtMs={turn.startedAtMs}
                    isLive={turn.isLive}
                    fallback={turn.workedDuration || "1s"}
                  />
                  {turn.connectionPhaseLabel
                    ? ` · ${turn.connectionPhaseLabel}`
                    : null}
                </span>
              </span>

              {liveProgressStatus &&
                (() => {
                  const statusVisual = turn.activeToolStatus
                    ? resolveToolVisual(undefined, {
                        label: turn.activeToolStatus,
                      })
                    : null;
                  return (
                    <>
                      <span className="text-faint" aria-hidden="true">
                        ·
                      </span>
                      <span
                        data-testid="turn-live-status"
                        className={cn(
                          "inline-flex min-w-0 items-center gap-1.5 truncate text-[12.5px] animate-pulse",
                          statusVisual
                            ? statusVisual.accentTextClass
                            : "text-muted-ink",
                        )}
                      >
                        {statusVisual ? (
                          <ToolVisualIcon
                            kind={statusVisual.iconKind}
                            className={cn("size-3", statusVisual.iconClass)}
                          />
                        ) : null}
                        <span className="truncate">{liveProgressStatus}</span>
                      </span>
                    </>
                  );
                })()}

              {turn.showLiveBackgroundPill && (
                <button
                  type="button"
                  data-testid="work-trace-live-bg-btn"
                  onClick={() => void handleFooterBackgroundClick()}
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

          {!turn.isLive && (
            <TurnActions
              sessionId={turn.sessionId}
              turnId={turn.id}
              upToMessageIndex={turn.sourceEndMessageIndex}
              upToMessageId={turn.sourceEndMessageId}
              responseMarkdown={responseMarkdown}
              timestamp={turn.timestamp}
              workedDuration={turn.workedDuration || undefined}
              credits={turn.credits}
              creditsExact={turn.creditsExact}
              kvCachePct={turn.kvCachePct}
              kvCacheMissReason={turn.kvCacheMissReason}
              pinned={turn.pinned}
              onFork={onFork}
              onPinToggled={onPinToggled}
              onRetry={onRetry}
              onExport={onExport}
            />
          )}
        </div>
      </article>
    </MessageSessionContext.Provider>
  );
});
