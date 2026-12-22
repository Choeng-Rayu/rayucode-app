export interface SearchableSession {
  title?: string | null;
  workingDir?: string | null;
  projectName?: string | null;
  externalProjectName?: string | null;
}

function searchWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Keeps sessions that contain every word of `query`, in any order, across the
 * title, folder and project name. A query of one word or none is left to
 * `deriveSidebarTree`, which also knows custom workspace names.
 */
export function filterSessionsByWords<T extends SearchableSession>(
  sessions: readonly T[],
  query: string,
): T[] {
  const words = searchWords(query);
  if (words.length < 2) return [...sessions];
  return sessions.filter((session) => {
    const text = [
      session.title,
      session.workingDir,
      session.projectName,
      session.externalProjectName,
    ]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * `deriveSidebarTree` matches its query as one phrase. After
 * `filterSessionsByWords`, passing a single word keeps its group filtering
 * without dropping sessions whose words are in another order.
 */
export function sidebarTreeQuery(query: string): string {
  const words = searchWords(query);
  return words.length > 1 ? words[0]! : query;
}
