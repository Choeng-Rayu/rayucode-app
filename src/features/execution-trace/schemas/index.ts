import { z } from "zod"

export const stepDiffLineSchema = z.object({
  kind: z.enum(["hunk", "context", "add", "del"]),
  lineNumber: z.number().int().nullable().optional(),
  oldLine: z.number().int().optional(),
  newLine: z.number().int().optional(),
  mark: z.string().optional(),
  text: z.string(),
  filePath: z.string().optional(),
})

export const shellCommandStepSchema = z.object({
  durationMs: z.number().int().nonnegative().optional(),
  id: z.string().min(1),
  kind: z.literal("command"),
  command: z.string(),
  displayCommand: z.string(),
  output: z.string(),
  exitCode: z.number().int(),
  statusLabel: z.string(),
  isFailed: z.boolean().optional(),
  isMono: z.boolean().optional(),
  toolName: z.string().optional(),
  intent: z.string().optional(),
  filePath: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  diffLines: z.array(stepDiffLineSchema).optional(),
})

export const fileReadTargetSchema = z.object({
  file: z.string().min(1),
  path: z.string().min(1),
  line: z.number().int().min(1),
  rangeLabel: z.string().min(1),
})

export const fileReadStepSchema = z.object({
  durationMs: z.number().int().nonnegative().optional(),
  id: z.string().min(1),
  kind: z.literal("read"),
  label: z.string(),
  files: z.array(fileReadTargetSchema),
  toolName: z.string().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  diffLines: z.array(stepDiffLineSchema).optional(),
})

export const previewThumbSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["browser", "excel", "word", "markdown", "slide"]),
  badge: z.string(),
  label: z.string(),
  pillLabel: z.string(),
  filePath: z.string().optional(),
})

export const listStepSchema = z.object({
  durationMs: z.number().int().nonnegative().optional(),
  id: z.string().min(1),
  kind: z.enum(["list", "search", "previews"]),
  text: z.string(),
  highlight: z.string().optional(),
  previews: z.array(previewThumbSchema).optional(),
})

export const traceStepItemSchema = z.union([
  shellCommandStepSchema,
  fileReadStepSchema,
  listStepSchema,
])

export const traceGroupSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  steps: z.array(traceStepItemSchema),
})

export const inlineDiffHunkLineSchema = z.object({
  lineNumber: z.number().int().nullable(),
  type: z.enum(["hunk", "ctx", "add", "del"]),
  mark: z.string(),
  content: z.string(),
})

export const inlineDiffCardDataSchema = z.object({
  id: z.string().min(1),
  file: z.string(),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  ownerBadge: z.string().optional(),
  hint: z.string(),
  accepted: z.boolean().optional(),
  rejected: z.boolean().optional(),
  lines: z.array(inlineDiffHunkLineSchema),
})

export const citationSchema = z.object({
  label: z.string().min(1),
  kind: z.enum(["code", "excel", "word", "markdown", "browser", "slide"]),
  file: z.string().min(1),
  line: z.number().int().min(1).optional(),
})

export const answerBulletSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  body: z.string(),
  citations: z.array(citationSchema),
})

export const traceTimelineItemSchema = z.union([
  z.object({
    type: z.literal("reasoning"),
    id: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal("note"),
    id: z.string().min(1),
    text: z.string(),
  }),
  z.object({
    type: z.literal("group"),
    group: traceGroupSchema,
  }),
])

export const executionTurnSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  compactedNotice: z.string().optional(),
  modelFallbackNotice: z.string().optional(),
  userRefFiles: z.string().optional(),
  userImages:
    z.array(
      z.object({
        name: z.string(),
        mediaType: z.string(),
        dataUrl: z.string(),
      })
    )
    .optional(),
  userPrompt: z.string(),
  userMeta: z.string().optional(),
  baseHistoryTurnCount: z.number().int().nonnegative().optional(),
  workedDuration: z.string(),
  startedAtMs: z.number().optional(),
  isLive: z.boolean().optional(),
  notes: z.array(z.string()),
  groups: z.array(traceGroupSchema),
  timeline: z.array(traceTimelineItemSchema).optional(),
  activeToolStatus: z.string().nullable().optional(),
  outputArtifact: z
    .object({
      kind: z.enum(["slide", "excel", "word", "markdown"]),
      title: z.string(),
      subtitle: z.string(),
      pillLabel: z.string(),
      filePath: z.string().optional(),
    })
    .optional(),
  swarmActivity: z.any().optional(),
  answerIntro: z.string(),
  answerSummaryTitle: z.string().optional(),
  answerBullets: z.array(answerBulletSchema),
  diffCard: inlineDiffCardDataSchema,
  timestamp: z.string(),
  credits: z.string(),
  creditsExact: z.string().optional(),
  kvCachePct: z.number(),
  kvCacheMissReason: z.string().optional(),
  pinned: z.boolean().optional(),
  outcome: z
    .enum([
      "answered",
      "answered_partial",
      "declined",
      "failed",
      "cancelled",
      "timed_out",
    ])
    .optional(),
  attempts: z
    .array(
      z.object({
        id: z.string().min(1),
        reason: z.enum([
          "initial",
          "retry_error",
          "reassess_refusal",
          "user_regenerate",
        ]),
        status: z.enum([
          "answered",
          "answered_partial",
          "declined",
          "failed",
          "cancelled",
          "timed_out",
        ]),
        answerText: z.string(),
        stopReason: z.string().nullable().optional(),
      })
    )
    .optional(),
  finalAttemptId: z.string().nullable().optional(),
  hiddenInternalMessages: z
    .array(
      z.object({
        origin: z.enum([
          "user_typed",
          "user_attachment",
          "assistant_model",
          "engine_internal",
          "tool_output",
          "legacy_unknown",
        ]),
        visibility: z.enum(["shown", "collapsed", "hidden"]),
        content: z.string(),
      })
    )
    .optional(),
  sourceEndMessageIndex: z.number().int().nonnegative().optional(),
  sourceEndMessageId: z.string().optional(),
})

export const executionTurnListSchema = z.array(executionTurnSchema)

export const sendPromptInputSchema = z.object({
  sessionId: z.string().min(1),
  prompt: z.string().trim().min(1, "Prompt cannot be empty"),
  modelLabel: z.string().min(1),
})

export const forkTurnInputSchema = z.object({
  sessionId: z.string().min(1),
  turnId: z.string().min(1),
  upToMessageIndex: z.number().int().nonnegative().optional(),
  upToMessageId: z.string().optional(),
})

export const togglePinInputSchema = z.object({
  turnId: z.string().min(1),
})
