import { EventEmitter } from "node:events"
import {
  computePopMessagesSnapshot,
  fetchActivePopMessages,
  markPopMessageIdsSeen,
  readSeenPopMessageIds,
  type PopMessagesSnapshot,
  type RayuPopMessage,
} from "./shared/rayu-pop-messages.js"
import {
  getRayuApiBase,
  getRayuWebBase,
  resolveRayuAuthDir,
} from "./shared/rayu-product-auth.js"

const POLL_INTERVAL_MS = 15 * 60 * 1000
const INITIAL_FETCH_DELAY_MS = 800

export interface NotificationsAuthSource {
  getGatewayCredential(): Promise<string | null>
  on(event: "auth-changed", listener: () => void): unknown
  off?(event: "auth-changed", listener: () => void): unknown
  removeListener?(event: "auth-changed", listener: () => void): unknown
}

export class RayuNotificationsBridge extends EventEmitter {
  private readonly auth: NotificationsAuthSource
  private activeMessages: RayuPopMessage[] = []
  private fetchedAt = 0
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private startTimer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<PopMessagesSnapshot> | null = null
  private fetchGeneration = 0
  private started = false
  private readonly onAuthChanged = () => {
    void this.refresh({ force: true })
  }

  constructor(auth: NotificationsAuthSource) {
    super()
    this.auth = auth
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.auth.on("auth-changed", this.onAuthChanged)
    this.startTimer = setTimeout(() => {
      this.startTimer = null
      void this.refresh()
    }, INITIAL_FETCH_DELAY_MS)
    this.pollTimer = setInterval(() => {
      void this.refresh()
    }, POLL_INTERVAL_MS)
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.fetchGeneration += 1
    this.inFlight = null
    if (this.startTimer) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.auth.off) {
      this.auth.off("auth-changed", this.onAuthChanged)
    } else if (this.auth.removeListener) {
      this.auth.removeListener("auth-changed", this.onAuthChanged)
    }
  }

  getState(): PopMessagesSnapshot {
    const seenIds = readSeenPopMessageIds(resolveRayuAuthDir(), "desktop")
    return computePopMessagesSnapshot(
      this.activeMessages,
      seenIds,
      this.fetchedAt,
      getRayuWebBase()
    )
  }

  async refresh(options?: { force?: boolean }): Promise<PopMessagesSnapshot> {
    if (this.startTimer) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
    const force = Boolean(options?.force)
    if (!force && this.inFlight) return this.inFlight
    const gen = ++this.fetchGeneration
    const run = (async () => {
      const prevSignature = this.signatureOf(this.getState())
      let token: string | null = null
      try {
        token = await this.auth.getGatewayCredential()
      } catch {
        token = null
      }
      const fetched = await fetchActivePopMessages({
        product: "desktop",
        token,
        apiBase: getRayuApiBase(),
        webBase: getRayuWebBase(),
      })
      if (gen !== this.fetchGeneration) {
        return this.getState()
      }
      if (fetched !== null) {
        this.activeMessages = fetched
        this.fetchedAt = Date.now()
      }
      const next = this.getState()
      if (this.signatureOf(next) !== prevSignature) {
        this.emit("changed", next)
      }
      return next
    })().finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null
      }
    })
    this.inFlight = run
    return run
  }

  markSeen(ids: readonly number[]): PopMessagesSnapshot {
    const prevSignature = this.signatureOf(this.getState())
    const seenIds = markPopMessageIdsSeen(resolveRayuAuthDir(), "desktop", ids)
    const next = computePopMessagesSnapshot(
      this.activeMessages,
      seenIds,
      this.fetchedAt,
      getRayuWebBase()
    )
    if (this.signatureOf(next) !== prevSignature) {
      this.emit("changed", next)
    }
    return next
  }

  private signatureOf(snapshot: PopMessagesSnapshot): string {
    return JSON.stringify({
      active: snapshot.active.map((m) => [
        m.id,
        m.updatedAt,
        m.title,
        m.body,
        m.tone,
        m.ctaLabel,
        m.ctaUrl,
        m.imageUrl,
      ]),
      unseen: snapshot.unseen.map((m) => m.id),
    })
  }
}
