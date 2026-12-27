import { createPhoneControl } from "@rayu-dev/rayucode-message-ui"

import { ipcClient } from "@/lib/ipc-client"
import { plainIpcError } from "@/lib/ipc-error"

/** How the shared phone page talks to the engine. Phones belong to no chat. */
export const phoneControl = createPhoneControl(async (args) => {
  try {
    const answer = await ipcClient.harness.globalRuntimeCommand("phone", args)
    return answer.data
  } catch (error) {
    throw plainIpcError(error)
  }
})
