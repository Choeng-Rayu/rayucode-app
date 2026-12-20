import type {
  SessionClientLike,
  SessionSocketPool,
} from "@rayu-dev/rayucode-session-core/host"

interface MaybeEvictablePool {
  has(sessionId: string): boolean
  evictSession?: (sessionId: string) => boolean
}

interface LegacySessionSocketPoolInternals<TClient extends SessionClientLike> {
  sessionClients?: Map<string, TClient>
  clientToSessions?: Map<TClient, Set<string>>
  activeTurnSessions?: Set<string>
  pendingPermissionSessions?: Set<string>
  pinnedClients?: Set<TClient>
  focusedSessionId?: string | null
  onClientEvicted?: (sessionId: string, client: TClient) => void
  closeClientSafely?: (client: TClient, detachSessionId?: string) => void
}

/**
 * Evict an idle pooled socket for `sessionId` so the next attach reloads fresh
 * history from disk (e.g. after `importExternalSessions` re-sync).
 *
 * Delegates directly to `SessionSocketPool.evictSession` when available
 * (`rayucode-v2 >= v3.0.39`), and applies the exact same protected eviction
 * semantics on pinned `v3.0.38` builds so CI and release builds stay green
 * until the next engine release is tagged and bumped in `engine.json`.
 */
export function evictPooledSession<TClient extends SessionClientLike>(
  pool: SessionSocketPool<TClient>,
  sessionId: string
): boolean {
  if (!sessionId) return false
  const withNative: MaybeEvictablePool = pool
  if (typeof withNative.evictSession === "function") {
    return withNative.evictSession(sessionId)
  }

  const internals = pool as unknown as LegacySessionSocketPoolInternals<TClient>
  const sessionClients = internals.sessionClients
  const clientToSessions = internals.clientToSessions
  if (!sessionClients || !clientToSessions) {
    return false
  }

  const client = sessionClients.get(sessionId)
  if (!client) return false

  if (
    internals.activeTurnSessions?.has(sessionId) ||
    internals.pendingPermissionSessions?.has(sessionId)
  ) {
    return false
  }

  sessionClients.delete(sessionId)
  const boundSet = clientToSessions.get(client)
  boundSet?.delete(sessionId)
  const remainingBound = boundSet?.size ?? 0
  if (remainingBound === 0) {
    clientToSessions.delete(client)
  }

  if (internals.focusedSessionId === sessionId) {
    internals.focusedSessionId = null
  }

  internals.onClientEvicted?.(sessionId, client)

  const isPinned = internals.pinnedClients?.has(client) ?? false
  if (remainingBound === 0 && !isPinned) {
    if (typeof internals.closeClientSafely === "function") {
      internals.closeClientSafely(client, sessionId)
    } else {
      try {
        client.close()
      } catch {
        // ignore close errors during eviction
      }
    }
  } else if (typeof client.detachSession === "function") {
    void client.detachSession(sessionId).catch(() => {})
  }

  return true
}

/**
 * Return every unique client currently bound in `SessionSocketPool` so auth
 * notifications refresh every open session socket alongside the control client.
 */
export function listPooledClients<TClient extends SessionClientLike>(
  pool: SessionSocketPool<TClient>
): TClient[] {
  const internals = pool as unknown as LegacySessionSocketPoolInternals<TClient>
  if (internals.clientToSessions) {
    return Array.from(internals.clientToSessions.keys())
  }
  if (internals.sessionClients) {
    return Array.from(new Set(internals.sessionClients.values()))
  }
  return []
}

/**
 * Evict every idle pooled session socket while preserving sockets with active
 * turns or pending permissions.
 */
export function evictIdlePooledSessions<TClient extends SessionClientLike>(
  pool: SessionSocketPool<TClient>
): number {
  const internals = pool as unknown as LegacySessionSocketPoolInternals<TClient>
  const sessionIds = internals.sessionClients
    ? Array.from(internals.sessionClients.keys())
    : []
  let evicted = 0
  for (const sid of sessionIds) {
    if (evictPooledSession(pool, sid)) {
      evicted += 1
    }
  }
  return evicted
}
