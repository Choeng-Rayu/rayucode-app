import type { ContextHost } from "@rayu-dev/rayucode-message-ui"

import { ipcClient } from "@/lib/ipc-client"
import { plainIpcError } from "@/lib/ipc-error"

/** How the shared context panel talks to the engine. */
export const contextHost: ContextHost = {
  ask: async (sessionId, command, args) => {
    try {
      const answer = await ipcClient.harness.runtimeCommand(
        sessionId,
        command,
        args
      )
      return answer.data
    } catch (error) {
      throw plainIpcError(error)
    }
  },
  compact: (sessionId, keep) => ipcClient.harness.compact(sessionId, keep),
}
