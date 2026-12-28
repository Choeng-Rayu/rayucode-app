/**
 * Shared runtime command classification and global-vs-session dispatch policy
 * consumed by both RayuCode Desktop (`electron/daemon-client.ts`) and
 * RayuCode for VS Code (`vscode/host/runtime/sessionHubCore.ts`).
 */

/**
 * Exact 1:1 mirror of Rust `RuntimeCommand::supports_global_scope()` in
 * `crates/rayucode-harness-api/src/runtime_commands.rs`.
 * Keep in sync with the engine so session-only commands (such as `background`
 * or `context`) are never sent over `global_runtime_command`.
 */
export const GLOBAL_RUNTIME_COMMANDS: ReadonlySet<string> = new Set([
  "skills",
  "memory",
  "swarm",
  "agents",
  "subagent_model",
  "telemetry",
  "subscription",
  "overnight",
  "productivity",
  "initiatives",
  "provider_test_coverage",
  "refresh_model_list",
  "resume_all",
  "server_reload",
  "auth",
  "logout",
  "mcp",
  "telegram",
  "features",
  "doctor",
  "session_search",
  "schedules",
  "ambient",
  "phone",
  "prepare",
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
