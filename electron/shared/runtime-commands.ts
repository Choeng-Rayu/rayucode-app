/**
 * Shared runtime command classification and global-vs-session dispatch policy
 * consumed by both RayuCode Desktop (`electron/daemon-client.ts`) and
 * RayuCode for VS Code (`vscode/host/runtime/sessionHubCore.ts`).
 */

export const GLOBAL_RUNTIME_COMMANDS: ReadonlySet<string> = new Set([
  "telegram",
  "mcp",
  "schedules",
  "auth",
  "account",
  "features",
  "models",
  "providers",
  "skills",
  "agents",
  "subagent_model",
  "swarm",
  "overnight",
  "memory",
  "refresh_model_list",
  "server_reload",
  "plugins",
  "background",
  "permissions",
  "usage",
  "quota",
])

export function isGlobalRuntimeCommand(command: string): boolean {
  return GLOBAL_RUNTIME_COMMANDS.has(command.trim().toLowerCase())
}

export function supportsGlobalRuntimeCommands(
  capabilities: readonly string[] | undefined
): boolean {
  return Boolean(capabilities?.includes("global_runtime_commands"))
}

/**
 * Decide whether a runtime command should be dispatched over the session-less
 * `global_runtime_command` RPC instead of attaching to or creating a session.
 */
export function shouldUseGlobalRuntimeCommand(
  command: string,
  capabilities: readonly string[] | undefined,
  explicitSessionId?: string
): boolean {
  if (explicitSessionId && explicitSessionId.trim().length > 0) {
    return false
  }
  return (
    supportsGlobalRuntimeCommands(capabilities) &&
    isGlobalRuntimeCommand(command)
  )
}
