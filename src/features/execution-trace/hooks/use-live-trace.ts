import * as React from "react"
import { finalizeSwarmActivityOnTurnEnd } from "@rayu-dev/rayucode-message-ui/swarm"
import { mergeTurnNotices } from "@rayu-dev/rayucode-message-ui"

import { formatDurationSeconds } from "@/lib/harness-adapter"
import type { PromptImageAttachment } from "@/lib/ipc-client"
import { createStreamBatcher, type StreamBatcher } from "@/lib/stream-batcher"

import type { ExecutionTurn, LiveTraceEvent } from "../types"

const FRAME_BATCH_WINDOW_MS = 16

export const EMPTY_DIFF_CARD = {
  id: "diff_live_pending",
  file: "",
  additions: 0,
  deletions: 0,
  hint: "",
  lines: [],
}

export function applyTraceEvents(
  current: ExecutionTurn | null,
  events: LiveTraceEvent[]
): ExecutionTurn | null {
  if (!current || events.length === 0) return current

  // Copy-on-write per slice so pure text-delta batches preserve referential
  // equality for `notes`, `groups`, `timeline`, and `answerBullets` (allowing
  // React.memo(WorkTrace) to skip 100% of re-renders while streaming prose).
  let next: ExecutionTurn = { ...current }
  let notesCloned = false
  let groupsCloned = false
  let timelineCloned = false
  let bulletsCloned = false

  const ensureNotes = () => {
    if (!notesCloned) {
      next.notes = [...next.notes]
      notesCloned = true
    }
    return next.notes
  }
  const ensureGroups = () => {
    if (!groupsCloned) {
      next.groups = next.groups.map((g) => ({ ...g, steps: [...g.steps] }))
      groupsCloned = true
    }
    return next.groups
  }
  const ensureTimeline = () => {
    if (!timelineCloned) {
      next.timeline = next.timeline
        ? next.timeline.map((entry) =>
            entry.type === "group"
              ? {
                  type: "group" as const,
                  group: { ...entry.group, steps: [...entry.group.steps] },
                }
              : { ...entry }
          )
        : []
      timelineCloned = true
    }
    return next.timeline!
  }
  const ensureBullets = () => {
    if (!bulletsCloned) {
      next.answerBullets = [...next.answerBullets]
      bulletsCloned = true
    }
    return next.answerBullets
  }

  for (const event of events) {
    switch (event.type) {
      case "reasoning-delta": {
        if (!event.delta) break
        const timeline = ensureTimeline()
        const last = timeline[timeline.length - 1]
        if (last && last.type === "reasoning") {
          timeline[timeline.length - 1] = {
            ...last,
            text: `${last.text}${event.delta}`,
          }
        } else {
          timeline.push({
            type: "reasoning",
            id: `reasoning_${timeline.length + 1}`,
            text: event.delta,
          })
        }
        break
      }
      case "note": {
        ensureNotes().push(event.text)
        const timeline = ensureTimeline()
        timeline.push({
          type: "note",
          id: `note_${timeline.length + 1}`,
          text: event.text,
        })
        break
      }
      case "promote-note": {
        const pendingText = next.answerIntro.trim()
        if (pendingText) {
          ensureNotes().push(pendingText)
          const timeline = ensureTimeline()
          timeline.push({
            type: "note",
            id: `note_${timeline.length + 1}`,
            text: pendingText,
          })
          next.answerIntro = ""
        }
        break
      }
      case "tool-status": {
        next.activeToolStatus = event.label
        break
      }
      case "step": {
        const groups = ensureGroups()
        const timeline = ensureTimeline()
        const targetGroupId =
          event.groupId ?? groups[groups.length - 1]?.id ?? "live_wg_1"
        const targetTitle = event.groupTitle ?? "Read files, ran commands"
        const existingIndex = groups.findIndex((g) => g.id === targetGroupId)
        if (existingIndex === -1) {
          const createdGroup = {
            id: targetGroupId,
            title: targetTitle,
            steps: [event.step],
          }
          groups.push(createdGroup)
          timeline.push({
            type: "group",
            group: { ...createdGroup, steps: [...createdGroup.steps] },
          })
        } else {
          const group = groups[existingIndex]
          const updatedGroup = {
            ...group,
            title: event.groupTitle ?? group.title,
            steps: [...group.steps, event.step],
          }
          groups[existingIndex] = updatedGroup
          const tlIdx = timeline.findIndex(
            (entry) =>
              entry.type === "group" && entry.group.id === targetGroupId
          )
          if (tlIdx !== -1) {
            timeline[tlIdx] = {
              type: "group",
              group: { ...updatedGroup, steps: [...updatedGroup.steps] },
            }
          }
        }
        break
      }
      case "artifact": {
        next.outputArtifact = event.artifact
        break
      }
      case "swarm-activity": {
        next.swarmActivity = event.activity
        break
      }
      case "file-changes": {
        // Authoritative session snapshot is synchronized via useAppStore.setSessionFileChanges
        break
      }
      case "answer-delta": {
        next.answerIntro = `${next.answerIntro}${event.delta}`
        break
      }
      case "answer-replace": {
        next.answerIntro = event.text
        break
      }
      case "summary-title": {
        next.answerSummaryTitle = event.title
        break
      }
      case "bullet": {
        ensureBullets().push(event.bullet)
        break
      }
      case "diff": {
        next.diffCard = event.diffCard
        break
      }
      case "duration": {
        next.workedDuration = event.workedDuration
        break
      }
      case "credits": {
        next.credits = event.credits
        if (event.creditsExact !== undefined) {
          next.creditsExact = event.creditsExact
        }
        break
      }
      case "kv-cache-miss": {
        next.kvCacheMissReason = event.reason
        break
      }
      case "model-fallback": {
        next.modelFallbackNotice = event.message
        break
      }
      case "connection-phase": {
        next.connectionPhaseLabel = event.phase
        break
      }
      case "turn-notice": {
        next.turnNotice = mergeTurnNotices(next.turnNotice, event.notice)
        break
      }
      case "complete": {
        next = {
          ...next,
          isLive: false,
          activeToolStatus: null,
          connectionPhaseLabel: null,
          ...(next.swarmActivity
            ? {
                swarmActivity:
                  finalizeSwarmActivityOnTurnEnd(next.swarmActivity) ??
                  undefined,
              }
            : {}),
          workedDuration: event.workedDuration,
          credits: event.credits ?? next.credits,
          creditsExact: event.creditsExact ?? next.creditsExact,
          kvCachePct: event.kvCachePct ?? next.kvCachePct,
          kvCacheMissReason: event.kvCacheMissReason ?? next.kvCacheMissReason,
          modelFallbackNotice:
            event.modelFallbackNotice ?? next.modelFallbackNotice,
          timestamp: event.timestamp ?? "Just now",
        }
        break
      }
    }
  }

  return next
}

export interface UseLiveTraceOptions {
  batchWindowMs?: number
  onComplete?: (completedTurn: ExecutionTurn) => void
}

export interface StartLiveTurnInput {
  sessionId: string
  userPrompt: string
  userImages?: PromptImageAttachment[]
  userRefFiles?: string
  initialNote?: string
  activeToolStatus?: string | null
  startedAtMs?: number
  baseHistoryTurnCount?: number
}

export interface UseLiveTraceResult {
  liveTurn: ExecutionTurn | null
  isStreaming: boolean
  elapsedSeconds: number
  startLiveTurn: (input: StartLiveTurnInput) => string
  pushEvent: (event: LiveTraceEvent) => void
  flushNow: () => void
  resetLiveTurn: () => void
}

export function useLiveTrace(
  options: UseLiveTraceOptions = {}
): UseLiveTraceResult {
  const { batchWindowMs = FRAME_BATCH_WINDOW_MS, onComplete } = options

  const [liveTurn, setLiveTurn] = React.useState<ExecutionTurn | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0)
  const liveTurnRef = React.useRef<ExecutionTurn | null>(null)
  const turnStartedAtRef = React.useRef<number>(0)
  const completedTurnIdsRef = React.useRef<Set<string>>(new Set())

  React.useEffect(() => {
    liveTurnRef.current = liveTurn
  }, [liveTurn])

  const onCompleteRef = React.useRef(onComplete)
  React.useEffect(() => {
    onCompleteRef.current = onComplete
  }, [onComplete])

  const batcherRef = React.useRef<StreamBatcher<LiveTraceEvent> | null>(null)
  const simulationTimersRef = React.useRef<Array<ReturnType<typeof setTimeout>>>(
    []
  )
  const sequenceRef = React.useRef(1)

  const clearSimulationTimers = React.useCallback(() => {
    for (const timer of simulationTimersRef.current) {
      clearTimeout(timer)
    }
    simulationTimersRef.current = []
  }, [])

  React.useEffect(() => {
    const batcher = createStreamBatcher<LiveTraceEvent>((events) => {
      const hasComplete = events.some((ev) => ev.type === "complete")
      setLiveTurn((prev) => {
        const updated = applyTraceEvents(prev, events)
        liveTurnRef.current = updated
        if (
          hasComplete &&
          updated &&
          onCompleteRef.current &&
          !completedTurnIdsRef.current.has(updated.id)
        ) {
          completedTurnIdsRef.current.add(updated.id)
          queueMicrotask(() => {
            onCompleteRef.current?.(updated)
          })
        }
        return updated
      })
    }, batchWindowMs)

    batcherRef.current = batcher

    return () => {
      batcher.dispose()
      batcherRef.current = null
      clearSimulationTimers()
    }
  }, [batchWindowMs, clearSimulationTimers])

  const isStreaming = Boolean(liveTurn?.isLive)

  React.useEffect(() => {
    if (!isStreaming) return
    const timer = setInterval(() => {
      const nextSec = Math.max(
        1,
        Math.floor((Date.now() - turnStartedAtRef.current) / 1000)
      )
      const formatted = formatDurationSeconds(nextSec)
      setElapsedSeconds(nextSec)
      setLiveTurn((curr) =>
        curr?.isLive ? { ...curr, workedDuration: formatted } : curr
      )
    }, 1000)
    return () => clearInterval(timer)
  }, [isStreaming])

  const startLiveTurn = React.useCallback(
    (input: StartLiveTurnInput): string => {
      clearSimulationTimers()
      batcherRef.current?.flushNow()
      const existing = liveTurnRef.current
      if (existing && existing.isLive) {
        const finalizedSec = Math.max(
          1,
          Math.floor((Date.now() - turnStartedAtRef.current) / 1000)
        )
        const finalizedTurn: ExecutionTurn = {
          ...existing,
          isLive: false,
          activeToolStatus: null,
          workedDuration: formatDurationSeconds(finalizedSec),
        }
        onCompleteRef.current?.(finalizedTurn)
      }
      const id = `live_turn_${Date.now()}_${sequenceRef.current++}`
      const startedAt =
        typeof input.startedAtMs === "number" && input.startedAtMs > 0
          ? input.startedAtMs
          : Date.now()
      turnStartedAtRef.current = startedAt
      const initialElapsedSec = Math.max(
        1,
        Math.floor((Date.now() - startedAt) / 1000)
      )
      setElapsedSeconds(initialElapsedSec)
      const initialTurn: ExecutionTurn = {
        id,
        sessionId: input.sessionId,
        userRefFiles: input.userRefFiles,
        userPrompt: input.userPrompt,
        userImages: input.userImages,
        workedDuration: formatDurationSeconds(initialElapsedSec),
        startedAtMs: startedAt,
        isLive: true,
        notes: input.initialNote ? [input.initialNote] : [],
        groups: [],
        timeline: input.initialNote
          ? [{ type: "note", id: "note_0", text: input.initialNote }]
          : [],
        activeToolStatus: null,
        answerIntro: "",
        answerBullets: [],
        diffCard: EMPTY_DIFF_CARD,
        timestamp: "Just now",
        credits: "",
        kvCachePct: 0,
        pinned: false,
      }
      liveTurnRef.current = initialTurn
      setLiveTurn(initialTurn)
      return id
    },
    [clearSimulationTimers]
  )

  const pushEvent = React.useCallback((event: LiveTraceEvent) => {
    batcherRef.current?.push(event)
  }, [])

  const flushNow = React.useCallback(() => {
    batcherRef.current?.flushNow()
  }, [])

  const resetLiveTurn = React.useCallback(() => {
    clearSimulationTimers()
    liveTurnRef.current = null
    setLiveTurn(null)
    setElapsedSeconds(0)
  }, [clearSimulationTimers])

  return {
    liveTurn,
    isStreaming,
    elapsedSeconds,
    startLiveTurn,
    pushEvent,
    flushNow,
    resetLiveTurn,
  }
}
