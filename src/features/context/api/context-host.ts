import type { ContextHost } from "@rayu-dev/rayucode-message-ui"

import { ipcClient } from "@/lib/ipc-client"

/** Electron puts its own words in front of an error of the main process. */
const IPC_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/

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
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(message.replace(IPC_PREFIX, ""), { cause: error })
    }
  },
  compact: (sessionId, keep) => ipcClient.harness.compact(sessionId, keep),
}
