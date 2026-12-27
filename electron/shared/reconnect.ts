export const RECONNECT_ATTEMPT_LIMIT = 10
/** How long a request waits in line for the connection before it gives up. */
export const RECONNECT_WAIT_MS = 45_000
/** While somebody waits, the pause between two attempts is not longer than this. */
const PAUSE_WHILE_WAITING_MS = 4_000

export interface ReconnectProgress {
  attempt: number
  exhausted: boolean
}

export function reconnectMessage({ attempt, exhausted }: ReconnectProgress): string {
  return exhausted
    ? `Could not reconnect to Rayu after ${RECONNECT_ATTEMPT_LIMIT} attempts.`
    : `Reconnecting to Rayu (attempt ${attempt} of ${RECONNECT_ATTEMPT_LIMIT})…`
}

/** One recovery sequence per lost connection. Hosts supply their existing dial path. */
export class ReconnectLoop {
  private timer?: ReturnType<typeof setTimeout>
  private generation = 0
  private current?: ReconnectProgress
  private readonly waiting = new Set<() => void>()
  /** Starts the pause before the next attempt anew. */
  private hurry?: () => void

  constructor(private readonly onChange: () => void) {}

  get progress(): ReconnectProgress | undefined {
    return this.current && { ...this.current }
  }

  /**
   * For requests that come while the connection is being restored. They go on in
   * the order in which they came, when it is back, given up, or takes too long.
   * The caller then connects as usual and gets the client or the reason.
   */
  wait(timeoutMs = RECONNECT_WAIT_MS): Promise<void> {
    if (!this.current || this.current.exhausted) return Promise.resolve()
    return new Promise((resolve) => {
      const go = () => {
        clearTimeout(timer)
        this.waiting.delete(go)
        resolve()
      }
      const timer = setTimeout(go, timeoutMs)
      this.waiting.add(go)
      this.hurry?.()
    })
  }

  private release(): void {
    for (const go of [...this.waiting]) go()
  }

  start(connect: () => Promise<unknown>): void {
    if (this.current) return
    const generation = ++this.generation
    const schedule = (attempt: number) => {
      this.current = { attempt, exhausted: false }
      const pauseUntil = Date.now() + Math.min(15_000, 1_000 * 2 ** (attempt - 1))
      const pause = () => {
        const left = Math.max(0, pauseUntil - Date.now())
        clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          this.timer = undefined
          this.hurry = undefined
          void run(attempt)
        }, this.waiting.size > 0 ? Math.min(left, PAUSE_WHILE_WAITING_MS) : left)
        if (typeof this.timer === "object") (this.timer as { unref?: () => void }).unref?.()
      }
      this.hurry = () => {
        // Only the first one who waits: more of them must not push the attempt back.
        if (this.waiting.size === 1) pause()
      }
      pause()
      this.onChange()
    }
    const run = async (attempt: number) => {
      try {
        await connect()
        if (this.generation === generation) this.reset()
      } catch {
        if (this.generation !== generation) return
        if (attempt < RECONNECT_ATTEMPT_LIMIT) {
          schedule(attempt + 1)
        } else {
          this.current = { attempt, exhausted: true }
          this.release()
          this.onChange()
        }
      }
    }
    schedule(1)
  }

  reset(): void {
    this.generation++
    clearTimeout(this.timer)
    this.timer = undefined
    this.hurry = undefined
    this.current = undefined
    this.release()
  }
}

const GONE_CODES = new Set(["disconnected", "ECONNRESET", "EPIPE"])
/**
 * The SDK and the bridge of the engine say it in words only, sometimes behind a
 * code. The last one: a newer connection has replaced this one, and the bridge
 * has refused the request.
 */
const GONE_WORDS =
  /^(?:\w+: )?(client closed|daemon connection closed|daemon stream read error|harness connection closed|not attached to session)/i

/** The connection was lost: before the request, or while it was on its way. */
export function isDisconnected(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && GONE_CODES.has(String(error.code))) return true
  return "message" in error && GONE_WORDS.test(String(error.message))
}

/** The same, or nobody has answered: the engine is just starting again. */
export function isUnreachable(error: unknown): boolean {
  if (isDisconnected(error)) return true
  return typeof error === "object" && error !== null && "code" in error && error.code === "connect_failed"
}

const RUNS = 3
/** The connections of an app do not notice at the same moment that the engine is gone. */
const NOTICED_AFTER_MS = 250

/** After run number `count` has failed: `true`, a moment later, if it is worth another one. */
export async function isWorthAnotherRun(
  count: number,
  error: unknown,
  isReason: (error: unknown) => boolean = isDisconnected
): Promise<boolean> {
  if (count >= RUNS || !isReason(error)) return false
  await new Promise((resolve) => setTimeout(resolve, count * NOTICED_AFTER_MS))
  return true
}

/**
 * For requests that may run twice: reading, and changes that are the same when
 * they are made again. A lost connection is no reason to bother the user.
 */
export async function runAgainWhenBack<T>(
  run: () => Promise<T>,
  isReason?: (error: unknown) => boolean
): Promise<T> {
  for (let count = 1; ; count++) {
    try {
      return await run()
    } catch (error) {
      if (!(await isWorthAnotherRun(count, error, isReason))) throw error
    }
  }
}
