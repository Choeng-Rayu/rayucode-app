/** "Worker otter: Run `ls`" comes from the chat "session_otter_1798366835633_15f3". */
const ASKING_AGENT = /^Worker ([^\s:]+): /;
const AGENT_OF_CHAT = /^session_([^_]+)_/;

interface OpenRequest {
  sessionId?: string;
  description: string;
}

/**
 * What a chat shows of the permissions that other chats ask for.
 *
 * The engine asks for an agent in one chat only: in the chat of the agent while that
 * is open somewhere, or else in the chat that started it. The user can answer in both.
 */
export function requestsFromOtherChats<T extends OpenRequest>(
  chat: { sessionId: string; mainChatId?: string },
  open: Readonly<Record<string, readonly T[] | undefined>>,
  isItsAgent: (sessionId: string) => boolean,
): T[] {
  const { sessionId, mainChatId } = chat;
  const agent = mainChatId ? AGENT_OF_CHAT.exec(sessionId)?.[1] : undefined;
  return Object.entries(open).flatMap(([askedIn, requests = []]) => {
    if (askedIn === sessionId) return [];
    return requests.filter(({ description }) => {
      const asking = ASKING_AGENT.exec(description)?.[1];
      if (!asking) return false;
      return askedIn === mainChatId ? asking === agent : isItsAgent(askedIn);
    });
  });
}
