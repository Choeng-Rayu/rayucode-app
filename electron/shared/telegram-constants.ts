/**
 * Canonical Telegram chat command catalog and status helpers shared across
 * RayuCode Desktop and RayuCode for VS Code so command names (such as
 * `/uninstall`) and bridge health warnings never drift between products.
 */

export interface TelegramCommandDefinition {
  command: string
  description: string
}

export const TELEGRAM_CHAT_COMMANDS: readonly TelegramCommandDefinition[] = [
  {
    command: "/sessions",
    description: "Pick which local RayuCode session to drive",
  },
  {
    command: "/switch",
    description: "Switch directly to another local RayuCode session",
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
    description: "Cancel the currently running Telegram turn",
  },
  {
    command: "/answer",
    description: "Reply to a pending interactive question from the agent",
  },
  {
    command: "/stop",
    description: "Disconnect Telegram remote control from this host",
  },
  {
    command: "/uninstall",
    description: "Remove managed CLI (guarded by Safety toggle + code)",
  },
]

export function deriveTelegramHealthWarning(state: {
  linked?: boolean
  configured?: boolean
  bridgeRunning?: boolean
  bridgeWarning?: string | null
  drivingSession?: string | null
  statusLabel?: string | null
}): string | null {
  if (state.bridgeWarning && state.bridgeWarning.trim().length > 0) {
    return state.bridgeWarning.trim()
  }
  if (state.configured && state.bridgeRunning === false) {
    return "Telegram polling bridge is inactive. Restart the Rayu daemon or sign in with the linked Rayu account."
  }
  if (state.linked && (!state.drivingSession || !state.drivingSession.trim())) {
    return "No local session is selected yet. Open a session or pick one below (or send /sessions in Telegram) so messages route immediately."
  }
  return null
}
