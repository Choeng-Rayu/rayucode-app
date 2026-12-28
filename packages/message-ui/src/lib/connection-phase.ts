/**
 * What a live turn waits for, in plain words. The engine sends a fixed set of phases, and
 * complete sentences while it tries to connect again. Those are shown as they are.
 *
 * `null` means that the model is answering: then the turn shows what it does instead,
 * such as "Thinking..." or "Writing response...".
 */
export function describeConnectionPhase(
  phase: string | null | undefined,
): string | null {
  const text = phase?.trim();
  if (!text || text === "streaming") return null;
  const retry = /^retrying \((\d+)\/(\d+)\)$/.exec(text);
  if (retry) return `Trying again (${retry[1]} of ${retry[2]})...`;
  switch (text) {
    case "authenticating":
      return "Checking your sign-in...";
    case "connecting":
      return "Connecting to Rayu...";
    case "sending request":
      return "Sending your message...";
    case "waiting for response":
      return "Waiting for the model...";
    default:
      return text;
  }
}
