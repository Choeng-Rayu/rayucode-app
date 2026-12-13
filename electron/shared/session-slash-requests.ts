import type { SlashCommandDescriptor } from "@rayu-dev/rayucode-session-core/client"
import type { RayucodeClient } from "@rayu-dev/rayucode-sdk"
import { z } from "zod"

export const SessionSlashRequestSchema = z.discriminatedUnion("req", [
  z.object({ req: z.literal("clear") }).strict(),
  z.object({ req: z.literal("fork_session") }).strict(),
  z.object({ req: z.literal("rewind"), message_index: z.number().int().positive() }),
  z.object({ req: z.literal("rename_session"), title: z.string().trim().min(1).max(200) }),
  z.object({ req: z.literal("set_session_saved"), label: z.string().trim().max(200).optional() }),
])

export type SessionSlashRequest = z.infer<typeof SessionSlashRequestSchema>

export function inferencePickerStage(
  dispatch: SlashCommandDescriptor["dispatch"] | undefined
): "list" | "effort" | undefined {
  if (dispatch?.kind !== "api_request") return
  if (dispatch.req === "set_model") return "list"
  if (dispatch.req === "set_reasoning_effort") return "effort"
}

export function isSkillDispatchCommand(
  dispatch: SlashCommandDescriptor["dispatch"] | undefined
): boolean {
  return dispatch?.kind === "skill"
}

/**
 * Built-in AI-guided Claude integration setup commands shared by Desktop App
 * and VS Code Extension. Live engine capabilities override these entries when
 * present; merging prevents drift and guarantees zero duplicates.
 */
export const BUILTIN_CLAUDE_SETUP_COMMANDS: readonly SlashCommandDescriptor[] = [
  {
    name: "claude-code",
    description: "Set up Claude Code CLI with Rayu (permanent API key or local bridge)",
    category: "tools",
    arg_hint: "[restore | <model>]",
    requires_session: false,
    dispatch: { kind: "skill", name: "claude-code" },
  },
  {
    name: "claude-desktop",
    description: "Set up Claude Desktop app with Rayu (local bridge or direct gateway)",
    category: "tools",
    arg_hint: "[restore]",
    requires_session: false,
    dispatch: { kind: "skill", name: "claude-desktop" },
  },
]

export function mergeBuiltinSlashCommands<T extends SlashCommandDescriptor>(
  commands: readonly T[]
): readonly T[] {
  const existing = new Set(
    commands.map((cmd) => cmd.name.trim().replace(/^\/+/, "").toLowerCase())
  )
  const missing = BUILTIN_CLAUDE_SETUP_COMMANDS.filter(
    (cmd) => !existing.has(cmd.name.toLowerCase())
  )
  if (missing.length === 0) return commands
  return [...commands, ...(missing as unknown as readonly T[])]
}

export function prioritizeExactSlashMatch<T>(
  items: T[],
  query: string,
  getName: (item: T) => string
): T[] {
  if (!query) return items
  const exactIndex = items.findIndex((item) => getName(item).toLowerCase() === query)
  if (exactIndex <= 0) return items
  return [items[exactIndex], ...items.slice(0, exactIndex), ...items.slice(exactIndex + 1)]
}

const SESSION_SLASH_USAGE: Record<SessionSlashRequest["req"], string> = {
  rewind: "/rewind <1-based transcript message index>",
  rename_session: "/rename <title up to 200 characters>",
  set_session_saved: "/save [label up to 200 characters]",
  clear: "/clear",
  fork_session: "/fork",
}

export function parseSessionSlashRequest(
  req: string,
  params: Record<string, unknown>,
  slashName: string
): SessionSlashRequest {
  const parsed = SessionSlashRequestSchema.safeParse({ ...params, req })
  if (parsed.success) return parsed.data
  if (Object.hasOwn(SESSION_SLASH_USAGE, req)) {
    throw new Error(`Usage: ${SESSION_SLASH_USAGE[req as SessionSlashRequest["req"]]}`)
  }
  throw new Error(`/${slashName} is unsupported by this client.`)
}

export async function clearAttachedSession(
  client: Pick<RayucodeClient, "clear" | "getRuntimeInfo">,
  sessionId: string
): Promise<string> {
  await client.clear(sessionId)
  // Clear rotates the attached ID. Its Ok reply has no payload, so ask the
  // same connection for its current ID without supplying the obsolete one.
  const runtime = await client.getRuntimeInfo("")
  if (!runtime.sessionId || runtime.sessionId === sessionId) {
    throw new Error("The engine did not return the new session after /clear.")
  }
  return runtime.sessionId
}

export function formatSlashResult(slashName: string, message?: string, data?: unknown): {
  message: string
  output?: string
} {
  const text = message?.trim()
  if (text && (text.includes("\n") || text.length > 120)) {
    return { message: `Ran /${slashName}`, output: text }
  }
  const output = data === undefined || data === null ? undefined : JSON.stringify(data, null, 2)
  return { message: text || `Ran /${slashName}`, ...(output && output !== "{}" && { output }) }
}
