/**
 * Canonical Telegram chat command catalog and status helpers shared across
 * RayuCode Desktop and RayuCode for VS Code so command names (such as
 * `/uninstall`) and bridge health warnings never drift between products.
 */

export interface TelegramCommandDefinition {
  command: string
  description: string
}

export interface TelegramEligibleSession {
  id: string
  title: string
  cwd: string
  attached: boolean
  status: string
  product?: "cli" | "desktop" | "vscode" | null
  updatedAt?: number
}

export function formatTelegramProductBadge(
  product?: string | null
): string | null {
  if (product === "desktop") return "Desktop"
  if (product === "vscode") return "VS Code"
  if (product === "cli") return "CLI"
  return null
}

export function isValidTelegramSessionId(
  id: string | null | undefined,
  allowTestDraftPrefix = false
): boolean {
  if (!id) return false
  const trimmed = id.trim()
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(trimmed)) return false
  if (!allowTestDraftPrefix && trimmed.startsWith("ses_")) return false
  return true
}

export const TELEGRAM_CHAT_COMMANDS: readonly TelegramCommandDefinition[] = [
  {
    command: "/sessions",
    description: "Pick which RayuCode session (CLI, Desktop, or VS Code) to drive",
  },
  {
    command: "/switch",
    description: "Switch directly to another open or recent RayuCode session",
  },
  {
    command: "/status",
    description: "Inspect active session, model route, and turn state",
  },
  {
    command: "/model",
    description: "Choose a configured model for the selected session",
  },
  {
    command: "/provider",
    description: "Browse configured providers on this host",
  },
  {
    command: "/connect",
    description: "Show local host sign-in instructions for a provider",
  },
  {
    command: "/interrupt",
    description: "Cancel the currently running turn on the selected session",
  },
  {
    command: "/answer",
    description: "Reply to a pending interactive question from the agent",
  },
  {
    command: "/disconnect",
    description: "Disconnect Telegram remote control from this host",
  },
  {
    command: "/stop",
    description: "Alias for /disconnect — unlink Telegram from this host",
  },
  {
    command: "/uninstall",
    description: "Remove managed CLI (guarded by Safety toggle + code)",
  },
]

export const DEFAULT_HOSTED_BOT_HANDLE = "@rayu_clawbot"

export function getTelegramPollIntervalMs(state: {
  linked?: boolean
  configured?: boolean
  expired?: boolean
  qrPath?: string | null
  pairingLink?: string | null
  pairingUrl?: string | null
  daemonConnected?: boolean
  daemonOnline?: boolean
} | null | undefined): number | false {
  if (!state) return false
  const hasPendingPairing = Boolean(
    !state.linked &&
      !state.expired &&
      (state.qrPath || state.pairingLink || state.pairingUrl || state.configured)
  )
  const isOffline =
    state.daemonConnected === false || state.daemonOnline === false
  if (hasPendingPairing) {
    return isOffline ? 3_000 : 2_000
  }
  if (state.linked) {
    return 5_000
  }
  return false
}

export function deriveTelegramHealthWarning(state: {
  linked?: boolean
  configured?: boolean
  bridgeRunning?: boolean
  bridgeWarning?: string | null
  lastError?: string | null
  drivingSession?: string | null
  statusLabel?: string | null
}): string | null {
  if (state.bridgeWarning && state.bridgeWarning.trim().length > 0) {
    return state.bridgeWarning.trim()
  }
  if (state.lastError && state.lastError.trim().length > 0) {
    return state.lastError.trim()
  }
  if (state.configured && state.bridgeRunning === false) {
    return "Telegram polling bridge is inactive. Restart the Rayu daemon or sign in with the linked Rayu account."
  }
  if (state.linked && (!state.drivingSession || !state.drivingSession.trim())) {
    return "No local session is selected yet. Open a session or pick one below (or send /sessions in Telegram) so messages route immediately."
  }
  return null
}
