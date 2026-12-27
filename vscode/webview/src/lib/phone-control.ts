import { createPhoneControl } from "@rayu-dev/rayucode-message-ui";

import { callRpc } from "./rpc-client";

/**
 * How the shared phone page talks to the engine. Phones belong to no chat, so
 * there is no session. Outside of the page, because the command "Connect a
 * Phone" asks for a code before the page is loaded.
 */
export const phoneControl = createPhoneControl(async (args) => {
  const answer = await callRpc("sessions.runtimeCommand", { command: "phone", args });
  if (!answer.ok) throw new Error(answer.message);
  return answer.data;
});
