export interface QuitPrompt {
  id: number
  /** Sessions with a turn in progress. */
  sessionIds: string[]
  /** False when the engine is shared and finishes the work after the app closes. */
  stopsWork: boolean
  /** The app opens again by itself, to finish an update. */
  restarts: boolean
}

export interface QuitFlowOptions {
  runningSessionIds: () => string[]
  stopsWork: () => boolean
  /** The user asked for a restart to finish an update. */
  restarts: () => boolean
  /** The user does not want to quit after all. */
  onStay?: () => void
  /** Ask inside the app window. Returns false when there is no usable window. */
  showInApp: (prompt: QuitPrompt) => boolean
  /** Plain system dialog, for when the window cannot answer. */
  askNative: (prompt: QuitPrompt) => Promise<boolean>
  closeWindows: () => void
  cleanup: () => Promise<void>
  quit: () => void
  forceExit: () => void
  promptAckMs?: number
  forceExitMs?: number
}

/**
 * Quitting in order: ask only if work is running, close the windows at once,
 * then clean up with nothing on screen. The app always ends, even if a step hangs.
 */
export class QuitFlow {
  private state: "open" | "asking" | "closing" | "ready" = "open"
  private promptId = 0
  private ackTimer: ReturnType<typeof setTimeout> | undefined
  private readonly options: QuitFlowOptions

  constructor(options: QuitFlowOptions) {
    this.options = options
  }

  /** True once the app is going away: open no windows, start no work. */
  get isClosing(): boolean {
    return this.state === "closing" || this.state === "ready"
  }

  /** Call for every `before-quit`. False means the quit must be held for now. */
  request(): boolean {
    if (this.state === "ready") return true
    if (this.state !== "open") return false

    const sessionIds = this.options.runningSessionIds()
    const stopsWork = this.options.stopsWork()
    const restarts = this.options.restarts()
    // Nothing is lost when the shared engine works on during a restart.
    if (sessionIds.length === 0 || (restarts && !stopsWork)) {
      this.close()
      return false
    }

    this.state = "asking"
    const prompt: QuitPrompt = {
      id: ++this.promptId,
      sessionIds,
      stopsWork,
      restarts,
    }
    if (this.options.showInApp(prompt)) {
      // A frozen window never answers; do not leave the user stuck.
      this.ackTimer = setTimeout(
        () => this.askNative(prompt),
        this.options.promptAckMs ?? 1500
      )
    } else {
      this.askNative(prompt)
    }
    return false
  }

  /** The app window is showing the prompt, or the user answered it. */
  reply(id: number, action: "shown" | "stay" | "quit"): void {
    if (this.state !== "asking" || id !== this.promptId) return
    clearTimeout(this.ackTimer)
    if (action === "stay") this.stay()
    if (action === "quit") this.close()
  }

  /** The window went away while it was asking. */
  windowGone(): void {
    if (this.state === "asking") {
      clearTimeout(this.ackTimer)
      this.stay()
    }
  }

  private stay(): void {
    this.state = "open"
    this.options.onStay?.()
  }

  private askNative(prompt: QuitPrompt): void {
    void this.options
      .askNative(prompt)
      .catch(() => false)
      .then((quit) => this.reply(prompt.id, quit ? "quit" : "stay"))
  }

  private close(): void {
    this.state = "closing"
    const finish = () => {
      if (this.state === "ready") return
      this.state = "ready"
      this.options.quit()
    }
    setTimeout(() => this.options.forceExit(), this.options.forceExitMs ?? 10_000)
    this.options.closeWindows()
    void Promise.resolve()
      .then(() => this.options.cleanup())
      .then(finish, finish)
  }
}
