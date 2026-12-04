import { EventEmitter } from "node:events"
import { describe, expect, it, vi } from "vitest"
import {
  SessionSocketPool,
  type SessionClientLike,
} from "@rayu-dev/rayucode-session-core/host"

import { evictPooledSession } from "../shared/session-pool-compat.js"

function makeFakeClient() {
  const emitter = new EventEmitter()
  const close = vi.fn()
  const detachSession = vi.fn().mockResolvedValue(undefined)
  const client = Object.assign(emitter, {
    close,
    detachSession,
  }) as unknown as SessionClientLike & {
    close: ReturnType<typeof vi.fn>
    detachSession: ReturnType<typeof vi.fn>
  }
  return client
}

describe("evictPooledSession", () => {
  it("delegates directly to native SessionSocketPool.evictSession when available", () => {
    const nativeEvict = vi.fn().mockReturnValue(true)
    const pool = new SessionSocketPool<SessionClientLike>({
      dialClient: async () => makeFakeClient(),
    })
    Object.defineProperty(pool, "evictSession", {
      value: nativeEvict,
      configurable: true,
    })

    expect(evictPooledSession(pool, "sess_native")).toBe(true)
    expect(nativeEvict).toHaveBeenCalledWith("sess_native")
  })

  it("evicts idle sessions and protects active-turn / pending-permission sessions on v3.0.38 pools", () => {
    const evictedCalls: string[] = []
    const pool = new SessionSocketPool<SessionClientLike>({
      dialClient: async () => makeFakeClient(),
      onClientEvicted: (sid) => evictedCalls.push(sid),
    })
    // Simulate a v3.0.38 SessionSocketPool without native evictSession
    Object.defineProperty(pool, "evictSession", {
      value: undefined,
      configurable: true,
    })

    const idleClient = makeFakeClient()
    const pinnedClient = makeFakeClient()
    const busyClient = makeFakeClient()
    const permClient = makeFakeClient()

    pool.pinClient(pinnedClient)
    pool.register("sess_idle", idleClient)
    pool.register("sess_pinned", pinnedClient)
    pool.register("sess_busy", busyClient)
    pool.register("sess_perm", permClient)
    pool.setFocusedSession("sess_idle")
    pool.markTurnActive("sess_busy")
    pool.markPermissionPending("sess_perm", true)

    // Protected sessions must not be evicted
    expect(evictPooledSession(pool, "sess_busy")).toBe(false)
    expect(pool.has("sess_busy")).toBe(true)
    expect(evictPooledSession(pool, "sess_perm")).toBe(false)
    expect(pool.has("sess_perm")).toBe(true)

    // Idle focused session is evicted and its unpinned socket detaches/closes
    expect(evictPooledSession(pool, "sess_idle")).toBe(true)
    expect(pool.has("sess_idle")).toBe(false)
    expect(pool.getFocusedSession()).toBeNull()
    expect(evictedCalls).toContain("sess_idle")
    expect(idleClient.detachSession).toHaveBeenCalledWith("sess_idle")

    // Pinned primary socket is unbound & detached but never closed
    expect(evictPooledSession(pool, "sess_pinned")).toBe(true)
    expect(pool.has("sess_pinned")).toBe(false)
    expect(pinnedClient.detachSession).toHaveBeenCalledWith("sess_pinned")
    expect(pinnedClient.close).not.toHaveBeenCalled()

    // Missing session returns false
    expect(evictPooledSession(pool, "sess_missing")).toBe(false)
  })
})
