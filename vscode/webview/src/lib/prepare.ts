import { callRpc } from "./rpc-client";

/** Not with every letter. The extension itself asks the engine once a minute at most. */
const ASK_AGAIN_AFTER_MS = 60_000;
let lastAskedAtMs = -Infinity;

/** A message will come soon: the engine can open its connection to the AI meanwhile. */
export function prepareForMessage(): void {
  if (Date.now() - lastAskedAtMs < ASK_AGAIN_AFTER_MS) return;
  lastAskedAtMs = Date.now();
  // The message itself says what is wrong, if it still is.
  void Promise.resolve(callRpc("sessions.runtimeCommand", { command: "prepare" })).catch(() => {});
}
