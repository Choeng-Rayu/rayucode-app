import { EventEmitter } from "node:events";
import {
  computePopMessagesSnapshot,
  fetchActivePopMessages,
  markPopMessageIdsSeen,
  readSeenPopMessageIds,
  type PopMessagesSnapshot,
  type RayuPopMessage,
} from "../../../electron/shared/rayu-pop-messages.js";
import {
  getRayuApiBase,
  getRayuWebBase,
  resolveRayuAuthDir,
} from "../../../electron/shared/rayu-product-auth.js";

const DEFAULT_POLL_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 1_500;

export interface PopMessagesAuthSource {
  getPopMessageCredential(): Promise<string | null>;
  on(event: "authChanged", listener: () => void): unknown;
  off?(event: "authChanged", listener: () => void): unknown;
  removeListener?(event: "authChanged", listener: () => void): unknown;
}

export interface RayuPopMessagesManagerOptions {
  auth: PopMessagesAuthSource;
  authDirResolver?: () => string;
  apiBaseResolver?: () => string;
  webBaseResolver?: () => string;
  fetchImpl?: typeof fetch;
  initialDelayMs?: number;
  pollIntervalMs?: number;
}

/**
 * VS Code Extension Host manager for System Admin Pop Messages (`product=vscode`).
 * Pure Node (zero `vscode` imports) so it can be unit-tested directly.
 */
export class RayuPopMessagesManager extends EventEmitter {
  private readonly auth: PopMessagesAuthSource;
  private readonly authDirResolver: () => string;
  private readonly apiBaseResolver: () => string;
  private readonly webBaseResolver: () => string;
  private readonly fetchImpl?: typeof fetch;
  private readonly initialDelayMs: number;
  private readonly pollIntervalMs: number;

  private activeMessages: RayuPopMessage[] = [];
  private fetchedAt = 0;
  private readonly announcedUnseenIds = new Set<number>();
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<PopMessagesSnapshot> | null = null;
  private fetchGeneration = 0;
  private started = false;
  private readonly onAuthChanged = () => {
    void this.refresh({ force: true });
  };

  constructor(options: RayuPopMessagesManagerOptions) {
    super();
    this.auth = options.auth;
    this.authDirResolver = options.authDirResolver ?? resolveRayuAuthDir;
    this.apiBaseResolver = options.apiBaseResolver ?? getRayuApiBase;
    this.webBaseResolver = options.webBaseResolver ?? getRayuWebBase;
    this.fetchImpl = options.fetchImpl;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.auth.on("authChanged", this.onAuthChanged);
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      void this.refresh();
    }, this.initialDelayMs);
    this.pollTimer = setInterval(() => {
      void this.refresh();
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.fetchGeneration += 1;
    this.inFlight = null;
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.auth.off) {
      this.auth.off("authChanged", this.onAuthChanged);
    } else if (this.auth.removeListener) {
      this.auth.removeListener("authChanged", this.onAuthChanged);
    }
  }

  getState(): PopMessagesSnapshot {
    const seenIds = readSeenPopMessageIds(this.authDirResolver(), "vscode");
    return computePopMessagesSnapshot(
      this.activeMessages,
      seenIds,
      this.fetchedAt,
      this.webBaseResolver(),
    );
  }

  async refresh(options?: { force?: boolean }): Promise<PopMessagesSnapshot> {
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    const force = Boolean(options?.force);
    if (!force && this.inFlight) return this.inFlight;
    const gen = ++this.fetchGeneration;
    const run = (async () => {
      const prevSig = this.signatureOf(this.getState());
      let token: string | null = null;
      try {
        token = await this.auth.getPopMessageCredential();
      } catch {
        token = null;
      }
      const fetched = await fetchActivePopMessages({
        product: "vscode",
        token,
        apiBase: this.apiBaseResolver(),
        webBase: this.webBaseResolver(),
        fetchImpl: this.fetchImpl,
      });
      if (gen !== this.fetchGeneration) {
        return this.getState();
      }
      if (fetched !== null) {
        this.activeMessages = fetched;
        this.fetchedAt = Date.now();
      }
      const next = this.getState();
      if (this.signatureOf(next) !== prevSig) {
        this.emit("changed", next);
      }
      const freshUnseen = next.unseen.filter(
        (m) => !this.announcedUnseenIds.has(m.id),
      );
      if (freshUnseen.length > 0) {
        for (const item of freshUnseen) {
          this.announcedUnseenIds.add(item.id);
        }
        this.emit("newUnseen", freshUnseen);
      }
      return next;
    })().finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null;
      }
    });
    this.inFlight = run;
    return run;
  }

  markSeen(ids: readonly number[]): PopMessagesSnapshot {
    const prevSig = this.signatureOf(this.getState());
    const seenIds = markPopMessageIdsSeen(
      this.authDirResolver(),
      "vscode",
      ids,
    );
    for (const id of ids) {
      this.announcedUnseenIds.add(id);
    }
    const next = computePopMessagesSnapshot(
      this.activeMessages,
      seenIds,
      this.fetchedAt,
      this.webBaseResolver(),
    );
    if (this.signatureOf(next) !== prevSig) {
      this.emit("changed", next);
    }
    return next;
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
    });
  }
}
