/**
 * Agents ask for a permission through the chat that started them. The engine
 * sends "Worker <name>: <what it wants to do>" for them. They go on when the
 * turn of the main agent has ended, so their questions stay open too.
 */
const AGENT_PERMISSION = /^Worker ([^\s:][^:\n]{0,79}): ([\s\S]+)$/

const ENDED_AGENT = new Set(["completed", "failed", "stopped", "crashed"])

export interface AgentPermission {
  /** The name of the agent, for example "otter". */
  agent: string
  /** What it wants to do. */
  description: string
}

/** `null` for a question of the main agent. */
export function readAgentPermission(description: string): AgentPermission | null {
  const match = AGENT_PERMISSION.exec(description.trim())
  return match ? { agent: match[1].trim(), description: match[2].trim() } : null
}

export function isAgentPermission(permission: { description: string }): boolean {
  return readAgentPermission(permission.description) !== null
}

/** "session_otter_1798366835633_15f3" belongs to "otter". */
function sessionName(sessionId: string): string {
  return /^session_(.+?)_\d{6,}/.exec(sessionId)?.[1]?.toLowerCase() ?? ""
}

interface KnownAgent {
  sessionId: string
  status: string
  taskLabel?: string
}

function agentsNamed(name: string, agents: readonly KnownAgent[]): KnownAgent[] {
  return agents.filter((agent) => sessionName(agent.sessionId) === name.toLowerCase())
}

/**
 * Who asks, in words that the user knows: the task of the agent, such as
 * "Login page", or else its name. `null` for a question of the main agent.
 * When its agents have woken it, the main agent asks as if it was one of them.
 * The name is empty then.
 */
export function describeAgentPermission(
  permission: { description: string; sessionId?: string },
  agents: readonly KnownAgent[]
): AgentPermission | null {
  const asked = readAgentPermission(permission.description)
  if (!asked) return null
  if (sessionName(permission.sessionId ?? "") === asked.agent.toLowerCase()) {
    return { ...asked, agent: "" }
  }
  const task = agentsNamed(asked.agent, agents)[0]?.taskLabel?.trim()
  return task && task.length <= 40 ? { ...asked, agent: task } : asked
}

/** An agent that has ended no longer waits for an answer. An unknown agent might. */
export function hasAgentEnded(
  permission: { description: string },
  agents: readonly KnownAgent[]
): boolean {
  const asked = readAgentPermission(permission.description)
  if (!asked) return false
  const known = agentsNamed(asked.agent, agents)
  return known.length > 0 && known.every((agent) => ENDED_AGENT.has(agent.status))
}

interface OpenPermission {
  requestId: string
  sessionId: string
  toolName: string
  description: string
  askedAtMs?: number
}

type OpenBySession = Readonly<Record<string, readonly OpenPermission[] | undefined>>

/**
 * The open questions of a team, oldest first, for the swarm board. Its agents ask
 * in the chat of the main agent, or in their own chat while that is open.
 */
export function permissionsOfTeam(
  agents: ReadonlyArray<{ id: string; sessionId?: string }>,
  open: OpenBySession
): Array<OpenPermission & { agentName?: string }> {
  const sessionIds = new Set(agents.map((agent) => agent.sessionId ?? agent.id))
  return [...sessionIds]
    .flatMap((sessionId) => open[sessionId] ?? [])
    .map(({ requestId, sessionId, toolName, description, askedAtMs }) => {
      const asked = readAgentPermission(description)
      return {
        requestId,
        sessionId,
        toolName,
        description: asked?.description ?? description,
        ...(asked ? { agentName: asked.agent } : {}),
        ...(askedAtMs ? { askedAtMs } : {}),
      }
    })
    .sort((a, b) => (a.askedAtMs ?? 0) - (b.askedAtMs ?? 0))
}

/**
 * The names of the agents that wait for an answer of the user, for a chat of
 * their team. This can also be the chat of one of them.
 */
export function namesOfWaitingAgents(
  sessionId: string | undefined,
  agents: ReadonlyArray<{ sessionId: string; name: string }>,
  open: OpenBySession
): string[] {
  const nameOf = new Map(agents.map((agent) => [agent.sessionId, agent.name]))
  // The questions of this chat itself are right there. Its card is about the others.
  if (sessionId) nameOf.set(sessionId, "")
  return [...nameOf].flatMap(([chat, name]) =>
    (open[chat] ?? []).flatMap(
      (permission) => readAgentPermission(permission.description)?.agent || name || []
    )
  )
}

/** The engine does not know this question any more: it was answered elsewhere, or the agent has ended. */
export function isPermissionGone(error: unknown): boolean {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  const message = cause instanceof Error ? cause.message : String(cause ?? "")
  return /unknown or closed permission request|permission request was cancelled/i.test(message)
}

/** The open questions of every chat, for the program that holds the connections. */
export class OpenPermissions {
  private readonly bySession = new Map<string, Map<string, { description: string }>>()

  ask(sessionId: string, requestId: string, description: string): void {
    if (!sessionId || !requestId) return
    const open = this.bySession.get(sessionId) ?? new Map<string, { description: string }>()
    this.bySession.set(sessionId, open.set(requestId, { description }))
  }

  has(sessionId: string): boolean {
    return this.bySession.has(sessionId)
  }

  close(sessionId: string, requestId: string): void {
    this.keep(sessionId, ([id]) => id !== requestId)
  }

  /** The turn of the main agent has ended. Its agents may still wait for answers. */
  endTurn(sessionId: string): void {
    this.keep(sessionId, ([, permission]) => isAgentPermission(permission))
  }

  /** The connection of this chat is gone. Returns the questions that end with it. */
  forget(sessionId: string): string[] {
    const requestIds = [...(this.bySession.get(sessionId)?.keys() ?? [])]
    this.bySession.delete(sessionId)
    return requestIds
  }

  private keep(
    sessionId: string,
    isOpen: (entry: [string, { description: string }]) => boolean
  ): void {
    const open = [...(this.bySession.get(sessionId) ?? [])].filter(isOpen)
    if (open.length > 0) this.bySession.set(sessionId, new Map(open))
    else this.bySession.delete(sessionId)
  }
}
