/**
 * Engine bridge capability parity checks shared by RayuCode Desktop and
 * RayuCode for VS Code so outdated daemons or mismatched `api-bridge` binaries
 * are surfaced clearly rather than silently failing on Telegram or product auth.
 */

export type ClientProduct = "desktop" | "vscode"

/** An engine with this can connect phones. Before it, the apps have no page for them. */
export const PHONE_CAPABILITY = "phone_v1"

export interface EngineCompatReport {
  productIsolated: boolean
  sharedDaemon: boolean
  supportsMultiProductSessions: boolean
  supportsUpgradeRuntime: boolean
  supportsGlobalRuntimeCommands: boolean
  supportsSwarmLiveEvents: boolean
  supportsAntigravitySessions: boolean
  missingCore: string[]
  warning: string | null
}

const CORE_BRIDGE_CAPABILITIES = [
  "global_runtime_commands",
  "product_isolation",
] as const

export function inspectEngineCapabilities(
  capabilities: readonly string[] | undefined,
  expectedProduct: ClientProduct
): EngineCompatReport {
  const caps = new Set(capabilities ?? [])
  const productTag = `product:${expectedProduct}`
  const productIsolated =
    caps.has("product_isolation") && (caps.has(productTag) || !hasAnyProductTag(caps))
  const sharedDaemon = caps.has("shared_daemon_v1")
  const supportsMultiProductSessions = caps.has("multi_product_sessions")
  const supportsUpgradeRuntime = caps.has("upgrade_runtime_v1")
  const supportsGlobalRuntimeCommands = caps.has("global_runtime_commands")
  const supportsSwarmLiveEvents =
    caps.has("swarm_live_events") || caps.has("swarm_control")
  const supportsAntigravitySessions = caps.has("external_sessions_antigravity")

  const missingCore: string[] = []
  for (const required of CORE_BRIDGE_CAPABILITIES) {
    if (!caps.has(required)) {
      missingCore.push(required)
    }
  }

  let warning: string | null = null
  if (capabilities && capabilities.length > 0 && missingCore.length > 0) {
    warning = `Connected Rayu daemon is missing expected engine capabilities (${missingCore.join(", ")}). Update or restart the Rayu runtime so Telegram and per-product sign-in work properly.`
  } else if (
    caps.has("product_isolation") &&
    hasAnyProductTag(caps) &&
    !caps.has(productTag)
  ) {
    warning = `Connected Rayu daemon belongs to a different product instead of ${expectedProduct}. Restart the ${expectedProduct} runtime to restore product isolation.`
  }

  return {
    productIsolated,
    sharedDaemon,
    supportsMultiProductSessions,
    supportsUpgradeRuntime,
    supportsGlobalRuntimeCommands,
    supportsSwarmLiveEvents,
    supportsAntigravitySessions,
    missingCore,
    warning,
  }
}

function hasAnyProductTag(caps: ReadonlySet<string>): boolean {
  for (const cap of caps) {
    if (cap.startsWith("product:")) return true
  }
  return false
}
