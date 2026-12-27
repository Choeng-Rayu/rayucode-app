import { err, ok, type ActionResult } from "@/lib/action-result"
import { useAppStore, type PendingPermission } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"

import { isPermissionGone } from "../../../../electron/shared/agent-permissions.js"

export type PermissionDecision = "allow_once" | "allow_always" | "deny"

/**
 * Answers an open question, from the chat or from the swarm board. It then goes
 * away in both. "gone": it was already answered elsewhere, or its agent has ended.
 */
export async function answerPermission(
  permission: Pick<PendingPermission, "sessionId" | "requestId">,
  decision: PermissionDecision
): Promise<ActionResult<"answered" | "gone">> {
  const { sessionId, requestId } = permission
  const { clearPendingPermission } = useAppStore.getState()
  try {
    const res = await ipcClient.trace.respondToPermission(
      sessionId,
      requestId,
      decision === "allow_once" ? "allow" : decision
    )
    if (res && res.ok === false) {
      return err("Permission decision was rejected by daemon")
    }
    clearPendingPermission(sessionId, requestId)
    return ok("answered")
  } catch (error) {
    if (isPermissionGone(error)) {
      clearPendingPermission(sessionId, requestId)
      return ok("gone")
    }
    return err(
      error instanceof Error && error.message
        ? error.message
        : "Failed to send permission decision to daemon"
    )
  }
}
