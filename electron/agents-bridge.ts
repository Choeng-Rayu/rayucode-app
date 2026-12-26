import type { RuntimeCommand } from "@rayu-dev/rayucode-sdk"
import { isLiveDesktopSessionId as isLiveDaemonSessionId, readSubagentEffort, SUBAGENT_EFFORT_TOKEN } from "./shared/subagent-model-selection.js"
import { presentModelRoute } from "./shared/model-presentation.js"

import type { AgentProfileItem, AgentRoleId, AgentsRouteOption, AgentsState } from "./shared/agents-state.js"
export type { AgentProfileItem, AgentRoleId, AgentsRouteOption, AgentsState } from "./shared/agents-state.js"

export interface AgentsDaemonAdapter {
  runtimeCommand(
    sessionId: string,
    command: RuntimeCommand,
    args?: string[]
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }>
  runGlobalRuntimeCommand?(
    command: RuntimeCommand,
    args?: string[],
    workingDir?: string
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }>
  runRuntimeCommandOnAnySession(
    command: RuntimeCommand,
    args?: string[],
    workingDir?: string
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }>
  getRuntimeInfo?: (
    sessionId: string
  ) => Promise<{
    model?: string
    provider?: string
    routes?: Array<{
      id?: string
      model?: string
      provider?: string
      provider_label?: string
      label?: string
      detail?: string
      presentation?: unknown
      available?: boolean
      api_method?: string
    }>
  } | null>
  listSessions?: (
    includeArchived?: boolean
  ) => Promise<Array<{ session_id?: string }>>
}

const ROLE_IDS: readonly AgentRoleId[] = [
  "swarm",
  "review",
  "judge",
  "memory",
  "ambient",
]

function emptyRoleRecord(): Record<AgentRoleId, string | null> {
  return {
    swarm: null,
    review: null,
    judge: null,
    memory: null,
    ambient: null,
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function parseRoleRecord(raw: unknown): Record<AgentRoleId, string | null> {
  const rec = asRecord(raw)
  const out = emptyRoleRecord()
  for (const role of ROLE_IDS) {
    const val = rec[role]
    out[role] =
      typeof val === "string" && val.trim().length > 0 ? val.trim() : null
  }
  return out
}

function parseProfileItem(
  raw: unknown,
  fallbackScope: "global" | "session"
): AgentProfileItem | null {
  const rec = asRecord(raw)
  const name = typeof rec.name === "string" ? rec.name.trim() : ""
  const model = typeof rec.model === "string" ? rec.model.trim() : ""
  if (!name || !model) return null
  const scopeRaw = rec.scope
  const scope: "global" | "session" =
    scopeRaw === "global" || scopeRaw === "session" ? scopeRaw : fallbackScope
  const effort =
    typeof rec.effort === "string" && rec.effort.trim().length > 0
      ? rec.effort.trim()
      : null
  const description =
    typeof rec.description === "string" ? rec.description.trim() : ""
  return { name, model, description, effort, scope }
}

function parseProfileList(
  raw: unknown,
  fallbackScope: "global" | "session"
): AgentProfileItem[] {
  if (!Array.isArray(raw)) return []
  const items: AgentProfileItem[] = []
  for (const entry of raw) {
    const parsed = parseProfileItem(entry, fallbackScope)
    if (parsed) items.push(parsed)
  }
  return items
}

function formatModelSpec(model: string, provider: string): string {
  if (model.includes(":")) return model
  const normalizedProvider = provider.trim().toLowerCase()
  if (!normalizedProvider) return model
  if (
    normalizedProvider === "rayu" ||
    normalizedProvider === "rayu-cloud" ||
    normalizedProvider === "subscription"
  ) {
    return `rayu:${model}`
  }
  return `${normalizedProvider}:${model}`
}

export class RayuAgentsManager {
  constructor(
    private readonly daemonClient: AgentsDaemonAdapter,
    private readonly getWorkingDir: () => string
  ) {}

  private async runCommand(
    command: RuntimeCommand,
    args: string[],
    sessionId?: string | null,
    options?: { requireSession?: boolean }
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }> {
    const isGlobalCommand = args[0] === "global"
    if (options?.requireSession && !isLiveDaemonSessionId(sessionId)) {
      throw new Error(
        "Select an active Rust session before editing session-scoped agent settings."
      )
    }
    if (!isGlobalCommand && isLiveDaemonSessionId(sessionId)) {
      return this.daemonClient.runtimeCommand(sessionId.trim(), command, args)
    }
    if (typeof this.daemonClient.runGlobalRuntimeCommand === "function") {
      return this.daemonClient.runGlobalRuntimeCommand(
        command,
        args,
        this.getWorkingDir()
      )
    }
    return this.daemonClient.runRuntimeCommandOnAnySession(
      command,
      args,
      this.getWorkingDir()
    )
  }

  private resolveSessionId(requestedSessionId?: string | null): string | null {
    if (isLiveDaemonSessionId(requestedSessionId)) {
      return requestedSessionId.trim()
    }
    return null
  }

  async getState(sessionId?: string | null): Promise<AgentsState> {
    try {
      const targetSessionId = this.resolveSessionId(sessionId)
      const [agentsRes, subagentRes, runtimeInfo] = await Promise.all([
        this.runCommand("agents", ["status"], targetSessionId),
        this.runCommand("subagent_model", ["status"], targetSessionId).catch(
          () => ({ command: "subagent_model" as RuntimeCommand, data: {}, message: "" })
        ),
        targetSessionId && this.daemonClient.getRuntimeInfo
          ? this.daemonClient.getRuntimeInfo(targetSessionId).catch(() => null)
          : Promise.resolve(null),
      ])

      const data = asRecord(agentsRes.data)
      const subData = asRecord(subagentRes.data)

      const defaults = parseRoleRecord(data.defaults)
      if ("configured_default" in subData) {
        defaults.swarm = typeof subData.configured_default === "string" ? subData.configured_default.trim() || null : null
      }
      const overrides = parseRoleRecord(data.overrides)
      const effectiveRaw = parseRoleRecord(data.effective)
      const effective = emptyRoleRecord()
      for (const role of ROLE_IDS) {
        effective[role] =
          effectiveRaw[role] ?? overrides[role] ?? defaults[role] ?? null
      }

      const globalProfiles = parseProfileList(data.global_profiles, "global")
      const sessionProfiles = parseProfileList(data.session_profiles, "session")
      const profiles = parseProfileList(data.profiles, "global")

      const mergedProfiles =
        profiles.length > 0
          ? profiles
          : [
              ...globalProfiles.filter(
                (gp) =>
                  !sessionProfiles.some(
                    (sp) => sp.name.toLowerCase() === gp.name.toLowerCase()
                  )
              ),
              ...sessionProfiles,
            ]

      const models = Array.isArray(data.models)
        ? data.models
            .map((m) => String(m).trim())
            .filter((m) => m.length > 0)
        : []

      const swarmAllowlist = Array.isArray(data.swarm_allowlist)
        ? data.swarm_allowlist
            .map((m) => String(m).trim())
            .filter((m) => m.length > 0)
        : []

      const routes: AgentsRouteOption[] = []
      const seenSpecs = new Set<string>()
      const appendRouteItems = (rawList: unknown) => {
        if (!Array.isArray(rawList)) return
        for (const entry of rawList) {
          if (!entry || typeof entry !== "object") continue
          const r = entry as {
            id?: string
            label?: string
            detail?: string
            provider?: string
            model?: string
            api_method?: string
            presentation?: Record<string, unknown>
            available?: boolean
          }
          const model = (r.model ?? r.id ?? "").trim()
          const provider = (r.provider ?? "rayu").trim()
          if (!model) continue
          const modelSpec = formatModelSpec(model, provider)
          if (seenSpecs.has(modelSpec)) continue
          seenSpecs.add(modelSpec)
          const display = presentModelRoute({
            model,
            provider,
            apiMethod: r.api_method,
            label: r.label,
            detail: r.detail,
            presentation: r.presentation,
          })
          routes.push({
            id: (r.id ?? modelSpec).trim(),
            label: display.label,
            provider,
            model,
            modelSpec,
            available: r.available !== false,
          })
        }
      }
      appendRouteItems(runtimeInfo?.routes)
      appendRouteItems(data.routes)
      appendRouteItems(subData.routes)
      for (const modelSpec of models) {
        if (seenSpecs.has(modelSpec)) continue
        seenSpecs.add(modelSpec)
        const colonIdx = modelSpec.indexOf(":")
        const provider = colonIdx > 0 ? modelSpec.slice(0, colonIdx) : "default"
        const model = colonIdx > 0 ? modelSpec.slice(colonIdx + 1) : modelSpec
        routes.push({
          id: modelSpec,
          label: presentModelRoute({ model, provider }).label,
          provider,
          model,
          modelSpec,
          available: true,
        })
      }

      const subagentModel =
        typeof subData.model === "string" && subData.model.trim()
          ? subData.model.trim()
          : typeof data.subagent_model === "string" &&
              data.subagent_model.trim()
            ? data.subagent_model.trim()
            : null

      const inheritModel =
        typeof subData.inherit_model === "string" &&
        subData.inherit_model.trim()
          ? subData.inherit_model.trim()
          : typeof data.inherit_model === "string" && data.inherit_model.trim()
            ? data.inherit_model.trim()
            : runtimeInfo?.model?.trim() || null

      const subagentOverrideSource =
        subData.overrides &&
        typeof subData.overrides === "object" &&
        !Array.isArray(subData.overrides)
          ? (subData.overrides as Record<string, unknown>).swarm ?? subData.model
          : subData.model
      const subagentSessionOverride = !targetSessionId
        ? undefined
        : typeof subagentOverrideSource === "string" && subagentOverrideSource.trim()
          ? subagentOverrideSource.trim()
          : "model" in subData || "overrides" in subData
            ? null
            : undefined
      const rawProviderDefault =
        "rayu_default_subagent_model" in subData
          ? subData.rayu_default_subagent_model
          : data.rayu_default_subagent_model
      const providerDefaultSubagentModel =
        typeof rawProviderDefault === "string"
          ? rawProviderDefault.trim() || null
          : rawProviderDefault === null
            ? null
            : undefined
      const subagentEffort = readSubagentEffort(subData.session_effort)
      const globalSubagentEffort = readSubagentEffort(subData.configured_effort)
      const supportsSubagentEffort = subData.supports_effort_override === true

      return {
        sessionId: targetSessionId,
        subagentModel,
        subagentSessionOverride,
        providerDefaultSubagentModel,
        subagentEffort: targetSessionId ? subagentEffort : undefined,
        globalSubagentEffort,
        supportsSubagentEffort,
        inheritModel,
        defaults,
        overrides,
        effective,
        profiles: mergedProfiles,
        globalProfiles,
        sessionProfiles,
        swarmAllowlist,
        models,
        routes,
        configPath:
          typeof data.config_path === "string" && data.config_path.trim()
            ? data.config_path.trim()
            : "~/.rayu/config.toml",
        daemonConnected: true,
        daemonError: null,
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Rust daemon is offline"
      return {
        sessionId: sessionId ?? null,
        subagentModel: null,
        subagentSessionOverride: undefined,
        providerDefaultSubagentModel: undefined,
        subagentEffort: undefined,
        globalSubagentEffort: undefined,
        supportsSubagentEffort: false,
        inheritModel: null,
        defaults: emptyRoleRecord(),
        overrides: emptyRoleRecord(),
        effective: emptyRoleRecord(),
        profiles: [],
        globalProfiles: [],
        sessionProfiles: [],
        swarmAllowlist: [],
        models: [],
        routes: [],
        configPath: "~/.rayu/config.toml",
        daemonConnected: false,
        daemonError: message,
      }
    }
  }

  async setRoleModel(input: {
    role: AgentRoleId
    model: string
    scope: "global" | "session"
    sessionId?: string | null
  }): Promise<AgentsState> {
    const args =
      input.scope === "global"
        ? ["global", input.role, input.model.trim()]
        : [input.role, input.model.trim()]
    await this.runCommand("agents", args, input.sessionId, {
      requireSession: input.scope === "session",
    })
    return this.getState(input.sessionId)
  }

  async setSubagentModel(input: {
    model: string
    scope?: "global" | "session"
    sessionId?: string | null
  }): Promise<AgentsState> {
    const effectiveScope = input.scope ?? "session"
    if (!input.model.trim()) {
      throw new Error("Subagent model selection cannot be empty.")
    }
    const args =
      effectiveScope === "global"
        ? ["global", input.model.trim()]
        : [input.model.trim()]
    await this.runCommand("subagent_model", args, input.sessionId, {
      requireSession: effectiveScope === "session",
    })
    return this.getState(input.sessionId)
  }

  async setSubagentEffort(input: {
    effort: string
    scope?: "global" | "session"
    sessionId?: string | null
  }): Promise<AgentsState> {
    const effectiveScope = input.scope ?? "session"
    const effort = input.effort.trim()
    if (!SUBAGENT_EFFORT_TOKEN.test(effort)) {
      throw new Error("Invalid subagent thinking effort selection.")
    }
    if (effectiveScope === "session" && !isLiveDaemonSessionId(input.sessionId)) {
      throw new Error(
        "Select an active Rust session before editing session-scoped agent settings.",
      )
    }
    // Probe capability before writing: older engines reject the two-argument
    // effort form, and probing avoids dispatching unsupported effort commands.
    const status = await this.runCommand(
      "subagent_model",
      ["status"],
      input.sessionId,
    )
    if (asRecord(status.data).supports_effort_override !== true) {
      throw new Error(
        "Subagent thinking effort override is not supported by this Rayu engine.",
      )
    }
    const args =
      effectiveScope === "global"
        ? ["global", "effort", effort]
        : ["effort", effort]
    await this.runCommand("subagent_model", args, input.sessionId, {
      requireSession: effectiveScope === "session",
    })
    return this.getState(input.sessionId)
  }

  async upsertProfile(input: {
    name: string
    model: string
    effort?: string | null
    description?: string
    scope: "global" | "session"
    sessionId?: string | null
  }): Promise<AgentsState> {
    const args: string[] = []
    if (input.scope === "global") {
      args.push("global")
    }
    args.push("profile", "add", input.name.trim(), input.model.trim())
    const effort = input.effort?.trim()
    if (effort && effort !== "auto" && effort !== "none") {
      args.push("--effort", effort)
    }
    const description = input.description?.trim()
    if (description) {
      args.push(description)
    }
    await this.runCommand("agents", args, input.sessionId, {
      requireSession: input.scope === "session",
    })
    return this.getState(input.sessionId)
  }

  async deleteProfile(input: {
    name: string
    scope: "global" | "session"
    sessionId?: string | null
  }): Promise<AgentsState> {
    const args =
      input.scope === "global"
        ? ["global", "profile", "rm", input.name.trim()]
        : ["profile", "rm", input.name.trim()]
    await this.runCommand("agents", args, input.sessionId, {
      requireSession: input.scope === "session",
    })
    return this.getState(input.sessionId)
  }
}
