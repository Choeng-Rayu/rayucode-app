import { HarnessError, type RayucodeClient } from "@rayu-dev/rayucode-sdk"

type CompactClient = Pick<RayucodeClient, "compact" | "request">

/**
 * Asks the engine to compact a chat. `keep` is what the summary has to keep.
 *
 * It is sent as a plain request, because the `compact` of SDKs before v1.25
 * would drop it without a word. An engine that does not know it yet ignores it.
 */
export async function compactSession(
  client: CompactClient,
  sessionId: string,
  keep?: string
): Promise<string> {
  const instructions = keep?.trim()
  if (!instructions) return client.compact(sessionId)
  const request = { req: "compact", session_id: sessionId, instructions } as const
  const frame = await client.request(request)
  if (frame.ev === "error") {
    throw new HarnessError(String(frame.code), String(frame.message))
  }
  return typeof frame.message === "string" ? frame.message : ""
}
