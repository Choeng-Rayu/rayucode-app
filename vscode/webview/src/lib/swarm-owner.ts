type Entry = Record<string, unknown>;

const entriesOf = (list: unknown): Entry[] =>
  Array.isArray(list)
    ? list.filter((entry): entry is Entry => typeof entry === "object" && entry !== null)
    : [];

/**
 * Whether a swarm snapshot, from the engine or from the host, is about this chat.
 * All pages get the same snapshots, so one can be about the chat of another page.
 */
export function isSwarmOf(snapshot: object | null, sessionId: string): boolean {
  if (!snapshot) return false;
  const { members, agents, swarms } = snapshot as Entry;
  return [
    snapshot as Entry,
    ...entriesOf(members),
    ...entriesOf(agents),
    ...entriesOf(swarms),
  ].some((entry) =>
    [
      entry.session_id,
      entry.sessionId,
      entry.id,
      entry.report_back_to_session_id,
      entry.reportBackToSessionId,
      entry.coordinator_session_id,
    ].includes(sessionId),
  );
}
