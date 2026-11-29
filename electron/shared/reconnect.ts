export const RECONNECT_ATTEMPT_LIMIT = 10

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

  constructor(private readonly onChange: () => void) {}

  get progress(): ReconnectProgress | undefined {
    return this.current && { ...this.current }
  }

  start(connect: () => Promise<unknown>): void {
    if (this.current) return
    const generation = ++this.generation
    const schedule = (attempt: number) => {
      this.current = { attempt, exhausted: false }
      const delay = Math.min(15_000, 1_000 * 2 ** (attempt - 1))
      this.timer = setTimeout(() => {
        this.timer = undefined
        void run(attempt)
      }, delay)
      if (typeof this.timer === "object") (this.timer as { unref?: () => void }).unref?.()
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
    this.current = undefined
  }
}
