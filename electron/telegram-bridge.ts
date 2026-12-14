import type { RuntimeCommand } from "@rayu-dev/rayucode-sdk"

import type { DaemonConnectionStatus } from "./daemon-client.js"
import {
  DEFAULT_HOSTED_BOT_HANDLE,
  TELEGRAM_CHAT_COMMANDS as SHARED_TELEGRAM_CHAT_COMMANDS,
  deriveTelegramHealthWarning,
  type TelegramEligibleSession,
} from "./shared/telegram-constants.js"

export type { TelegramEligibleSession }

export interface TelegramApprovalItem {
  id: string
  toolBadge: string
  commandOrSummary: string
  requestedBy: string
  timeAgo: string
  status: "pending" | "approved" | "denied"
}

export interface TelegramCommandItem {
  command: string
  description: string
}

export interface TelegramState {
  mode: "connected" | "hosted" | "byo"
  connectedBotHandle: string
  chatId: string
  drivingSession: string
  mediaDelivery: string
  authPath: string
  pairingCommand: string
  pairingLink: string
  remoteUninstallEnabled: boolean
  approvals: TelegramApprovalItem[]
  commands: TelegramCommandItem[]
  linked?: boolean
  configured?: boolean
  expired?: boolean
  statusLabel?: string
  bridgeMode?: "hosted" | "botfather" | null
  daemonConnected?: boolean
  qrSize?: number | null
  qrPath?: string | null
  pendingUntil?: number | null
  daemonError?: string | null
  lastError?: string | null
  bridgeRunning?: boolean
  bridgeWarning?: string | null
  eligibleSessions?: TelegramEligibleSession[]
}

export interface TelegramDaemonAdapter {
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
  getOrProbeStatus(workingDir?: string): Promise<DaemonConnectionStatus>
  getStatus(): DaemonConnectionStatus
}

interface PendingPairingCache {
  generation: string | null
  username: string
  pairingUrl: string
  pairingCode: string
  qrSize: number | null
  qrPath: string | null
  pendingUntil: number | null
}

interface RustTelegramStatusData {
  generation?: string | null
  linked?: boolean
  configured?: boolean
  status?: string
  expired?: boolean
  active_account?: boolean
  username?: string | null
  mode?: "hosted" | "botfather" | null
  owner_chat_id?: number | string | null
  selected_session?: string | null
  pending_until?: number | null
  pairing_url?: string | null
  pairing_code?: string | null
  qr_size?: number | null
  qr_path?: string | null
  auth_path?: string | null
  uninstall_enabled?: boolean
  bridge_running?: boolean
  bridge_warning?: string | null
  last_error?: string | null
}

interface RustTelegramSessionRaw {
  id?: string
  title?: string
  cwd?: string
  attached?: boolean
  status?: string
  product?: string | null
  updated_at?: number
}

function mapEligibleSessions(rawList: unknown): TelegramEligibleSession[] {
  if (!Array.isArray(rawList)) return []
  const mapped: TelegramEligibleSession[] = []
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue
    const raw = item as RustTelegramSessionRaw
    const id = typeof raw.id === "string" ? raw.id.trim() : ""
    if (!id) continue
    const product =
      raw.product === "cli" ||
      raw.product === "desktop" ||
      raw.product === "vscode"
        ? raw.product
        : null
    mapped.push({
      id,
      title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : id,
      cwd: typeof raw.cwd === "string" ? raw.cwd : "",
      attached: Boolean(raw.attached),
      status: typeof raw.status === "string" ? raw.status : "idle",
      product,
      updatedAt: typeof raw.updated_at === "number" ? raw.updated_at : undefined,
    })
  }
  return mapped
}

interface RustTelegramApprovalRaw {
  id: string
  action?: string
  description?: string
  rationale?: string
  urgency?: string
  created_at?: string
}

export const TELEGRAM_CHAT_COMMANDS: readonly TelegramCommandItem[] =
  SHARED_TELEGRAM_CHAT_COMMANDS

function formatRelativeTime(isoTimestamp?: string): string {
  if (!isoTimestamp) return "just now"
  const parsed = Date.parse(isoTimestamp)
  if (!Number.isFinite(parsed)) return "just now"
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  return `${diffHr}h ago`
}

function asBotHandle(username: string | null | undefined): string {
  const clean = (username ?? "").trim().replace(/^@+/, "")
  return clean ? `@${clean}` : DEFAULT_HOSTED_BOT_HANDLE
}

export class RayuTelegramManager {
  private pendingPairing: PendingPairingCache | null = null

  constructor(
    private readonly daemonClient: TelegramDaemonAdapter,
    private readonly getWorkingDir: () => string
  ) {}

  private runGlobalTelegramCommand(
    args: string[],
    workingDir = this.getWorkingDir()
  ): Promise<{ command: RuntimeCommand; data: unknown; message: string }> {
    if (typeof this.daemonClient.runGlobalRuntimeCommand === "function") {
      return this.daemonClient.runGlobalRuntimeCommand(
        "telegram",
        args,
        workingDir
      )
    }
    return this.daemonClient.runRuntimeCommandOnAnySession(
      "telegram",
      args,
      workingDir
    )
  }

  async getState(): Promise<TelegramState> {
    const workingDir = this.getWorkingDir()
    try {
      const [statusRes, approvalsRes] = await Promise.all([
        this.runGlobalTelegramCommand(["status"], workingDir),
        this.runGlobalTelegramCommand(["approvals"], workingDir),
      ])

      const status = (statusRes.data ?? {}) as RustTelegramStatusData
      const approvalsPayload = (approvalsRes.data ?? {}) as {
        approvals?: RustTelegramApprovalRaw[]
      }

      const linked = Boolean(status.linked)
      const configured = Boolean(status.configured)
      const expired = Boolean(status.expired)

      if (
        linked ||
        !configured ||
        expired ||
        (this.pendingPairing?.generation &&
          status.generation &&
          this.pendingPairing.generation !== status.generation)
      ) {
        this.pendingPairing = null
      }

      const activePairing = this.pendingPairing
      const hydratedPairingUrl =
        !linked && !expired && typeof status.pairing_url === "string"
          ? status.pairing_url
          : activePairing?.pairingUrl ?? ""
      const hydratedPairingCode =
        !linked && !expired && typeof status.pairing_code === "string"
          ? status.pairing_code
          : activePairing?.pairingCode ?? ""
      const hydratedQrSize =
        !linked && !expired && typeof status.qr_size === "number"
          ? status.qr_size
          : activePairing?.qrSize ?? null
      const hydratedQrPath =
        !linked && !expired && typeof status.qr_path === "string"
          ? status.qr_path
          : activePairing?.qrPath ?? null

      // Fetch cross-product eligible sessions (CLI + Desktop + VS Code) only
      // when linked so unlinked polls stay lean and legacy daemons degrade cleanly.
      let eligibleSessions: TelegramEligibleSession[] | undefined
      if (linked) {
        try {
          const sessionsRes = await this.runGlobalTelegramCommand(
            ["sessions"],
            workingDir
          )
          const sessionsPayload = (sessionsRes.data ?? {}) as {
            sessions?: unknown
          }
          const mapped = mapEligibleSessions(sessionsPayload.sessions)
          if (mapped.length > 0) {
            eligibleSessions = mapped
          }
        } catch {
          // Older daemons without `telegram sessions` fall back to the local list.
        }
      }

      const mode: TelegramState["mode"] = linked
        ? "connected"
        : status.mode === "botfather"
          ? "byo"
          : "hosted"

      const handle = asBotHandle(
        status.username ?? activePairing?.username ?? null
      )
      const chatId =
        status.owner_chat_id !== null && status.owner_chat_id !== undefined
          ? String(status.owner_chat_id)
          : "Not paired"
      const mediaDelivery =
        status.mode === "botfather"
          ? "Inline images & MP4"
          : linked
            ? "Text notice"
            : "Disabled until paired"

      const approvals: TelegramApprovalItem[] = Array.isArray(
        approvalsPayload.approvals
      )
        ? approvalsPayload.approvals.map((raw) => {
            const badge = raw.action?.trim() || "Tool"
            return {
              id: raw.id,
              toolBadge: badge,
              commandOrSummary:
                raw.description?.trim() || raw.rationale?.trim() || badge,
              requestedBy: "Telegram remote",
              timeAgo: formatRelativeTime(raw.created_at),
              status: "pending" as const,
            }
          })
        : []

      const lastError =
        typeof status.last_error === "string" && status.last_error.trim()
          ? status.last_error.trim()
          : null

      return {
        mode,
        linked,
        configured,
        expired,
        statusLabel: status.status ?? (linked ? "Linked" : "Disconnected"),
        bridgeMode: status.mode ?? null,
        daemonConnected: true,
        connectedBotHandle: handle,
        chatId,
        drivingSession: status.selected_session?.trim() || "None",
        mediaDelivery,
        authPath: status.auth_path?.trim() || "~/.rayu/telegram-remote.json",
        pairingCommand: hydratedPairingCode
          ? `/start ${hydratedPairingCode}`
          : "rayu telegram link",
        pairingLink: hydratedPairingUrl,
        qrSize: hydratedQrSize,
        qrPath: hydratedQrPath,
        pendingUntil: activePairing?.pendingUntil ?? status.pending_until ?? null,
        remoteUninstallEnabled: Boolean(status.uninstall_enabled),
        approvals,
        commands: [...TELEGRAM_CHAT_COMMANDS],
        daemonError: null,
        lastError,
        bridgeRunning:
          typeof status.bridge_running === "boolean"
            ? status.bridge_running
            : undefined,
        bridgeWarning: deriveTelegramHealthWarning({
          linked,
          configured,
          bridgeRunning:
            typeof status.bridge_running === "boolean"
              ? status.bridge_running
              : undefined,
          bridgeWarning: status.bridge_warning ?? null,
          lastError,
          drivingSession: status.selected_session?.trim() || null,
          statusLabel: status.status ?? null,
        }),
        ...(eligibleSessions ? { eligibleSessions } : {}),
      }
    } catch (error) {
      // Keep any active pendingPairing cache intact across transient daemon
      // errors so QR polling stays alive and recovers automatically.
      const nowSec = Math.floor(Date.now() / 1000)
      const activePairing =
        this.pendingPairing &&
        (!this.pendingPairing.pendingUntil ||
          this.pendingPairing.pendingUntil > nowSec)
          ? this.pendingPairing
          : null
      if (!activePairing) {
        this.pendingPairing = null
      }
      const message =
        error instanceof Error ? error.message : "Rust daemon is offline"
      return {
        mode: "hosted",
        linked: false,
        configured: Boolean(activePairing),
        expired: false,
        statusLabel: "Daemon offline",
        bridgeMode: activePairing ? "hosted" : null,
        daemonConnected: false,
        connectedBotHandle: asBotHandle(activePairing?.username ?? null),
        chatId: "Not paired",
        drivingSession: "None",
        mediaDelivery: "Disabled until paired",
        authPath: "~/.rayu/telegram-remote.json",
        pairingCommand: activePairing?.pairingCode
          ? `/start ${activePairing.pairingCode}`
          : "rayu telegram link",
        pairingLink: activePairing?.pairingUrl ?? "",
        qrSize: activePairing?.qrSize ?? null,
        qrPath: activePairing?.qrPath ?? null,
        pendingUntil: activePairing?.pendingUntil ?? null,
        remoteUninstallEnabled: false,
        approvals: [],
        commands: [...TELEGRAM_CHAT_COMMANDS],
        daemonError: message,
        lastError: null,
      }
    }
  }

  async startHosted(replaceExisting = false): Promise<TelegramState> {
    const args = replaceExisting ? ["link_hosted", "replace"] : ["link_hosted"]
    const res = await this.runGlobalTelegramCommand(args)
    const data = (res.data ?? {}) as {
      generation?: string | null
      username?: string | null
      pairing_url?: string | null
      pairing_code?: string | null
      qr_size?: number | null
      qr_path?: string | null
      pending_until?: number | null
    }
    this.pendingPairing = {
      generation: data.generation ?? null,
      username: data.username ?? DEFAULT_HOSTED_BOT_HANDLE.replace(/^@+/, ""),
      pairingUrl: data.pairing_url ?? "",
      pairingCode: data.pairing_code ?? "",
      qrSize: typeof data.qr_size === "number" ? data.qr_size : null,
      qrPath: typeof data.qr_path === "string" ? data.qr_path : null,
      pendingUntil:
        typeof data.pending_until === "number" ? data.pending_until : null,
    }
    const state = await this.getState()
    return {
      ...state,
      mode: "hosted",
    }
  }

  async connectBotToken(input: {
    botToken: string
    allowedChatId?: string
    replaceExisting?: boolean
  }): Promise<TelegramState> {
    const args = ["link_botfather", input.botToken.trim()]
    if (input.allowedChatId?.trim()) {
      args.push(input.allowedChatId.trim())
    }
    if (input.replaceExisting) {
      args.push("replace")
    }
    const res = await this.runGlobalTelegramCommand(args)
    const data = (res.data ?? {}) as {
      generation?: string | null
      linked?: boolean
      username?: string | null
      pairing_url?: string | null
      pairing_code?: string | null
      qr_size?: number | null
      qr_path?: string | null
      pending_until?: number | null
    }
    if (!data.linked && data.pairing_url) {
      this.pendingPairing = {
        generation: data.generation ?? null,
        username: data.username ?? DEFAULT_HOSTED_BOT_HANDLE.replace(/^@+/, ""),
        pairingUrl: data.pairing_url,
        pairingCode: data.pairing_code ?? "",
        qrSize: typeof data.qr_size === "number" ? data.qr_size : null,
        qrPath: typeof data.qr_path === "string" ? data.qr_path : null,
        pendingUntil:
          typeof data.pending_until === "number" ? data.pending_until : null,
      }
    } else {
      this.pendingPairing = null
    }
    return this.getState()
  }

  async disconnect(localOnly = false): Promise<TelegramState> {
    const args = localOnly ? ["disconnect", "local_only"] : ["disconnect"]
    await this.runGlobalTelegramCommand(args)
    this.pendingPairing = null
    return this.getState()
  }

  async resolveApproval(
    approvalId: string,
    decision: "approved" | "denied"
  ): Promise<TelegramState> {
    await this.runGlobalTelegramCommand([
      "decide",
      approvalId,
      decision === "approved" ? "allow" : "deny",
    ])
    return this.getState()
  }

  async setRemoteUninstall(enabled: boolean): Promise<TelegramState> {
    await this.runGlobalTelegramCommand([
      "uninstall",
      enabled ? "enable" : "disable",
    ])
    return this.getState()
  }

  async selectSession(sessionId: string): Promise<TelegramState> {
    await this.runGlobalTelegramCommand(["select_session", sessionId])
    return this.getState()
  }

  async sendTestPing(): Promise<{
    ok: boolean
    target?: string
    chatId?: string
  }> {
    const res = await this.runGlobalTelegramCommand(["ping"])
    const data = (res.data ?? {}) as {
      ok?: boolean
      username?: string | null
      chat_id?: number | string | null
    }
    return {
      ok: data.ok !== false,
      target: data.username ? asBotHandle(data.username) : undefined,
      chatId:
        data.chat_id !== null && data.chat_id !== undefined
          ? String(data.chat_id)
          : undefined,
    }
  }
}
