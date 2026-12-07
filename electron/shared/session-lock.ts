/**
 * Per-session async serialization queue so operations for Session B never
 * head-of-line block behind slow history loads or attaches on Session A.
 */
export class SessionOperationQueue {
  private readonly tails = new Map<string, Promise<unknown>>()
  private globalTail: Promise<unknown> = Promise.resolve()

  runGlobal<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.globalTail.then(fn, fn)
    this.globalTail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  runForSession<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const key = sessionId.trim()
    if (!key) {
      return this.runGlobal(fn)
    }
    const prev = this.tails.get(key) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const settled = next.then(
      () => undefined,
      () => undefined
    )
    this.tails.set(key, settled)
    void settled.finally(() => {
      if (this.tails.get(key) === settled) {
        this.tails.delete(key)
      }
    })
    return next
  }
}
