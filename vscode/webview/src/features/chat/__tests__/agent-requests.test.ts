import { describe, expect, it } from "vitest";
import { requestsFromOtherChats } from "@shared/agentRequests";

const OTTER = "session_otter_1798366835633_15f3";
const CRANE = "session_crane_1798366835700_20aa";
const ask = (sessionId: string, description: string) => ({ sessionId, description });
const open = {
  shop: [
    ask("shop", "Run `git status`"),
    ask("shop", "Worker otter: Run `ls`"),
    ask("shop", "Worker crane: Run `pwd`"),
  ],
  [CRANE]: [ask(CRANE, "Worker crane: Run `cat README.md`"), ask(CRANE, "Run `date`")],
  office: [ask("office", "Worker otter: Run `rm notes.txt`")],
};
const shownIn = (sessionId: string, mainChatId?: string, agents: string[] = []) =>
  requestsFromOtherChats({ sessionId, mainChatId }, open, (id) => agents.includes(id)).map(
    ({ description }) => description,
  );

describe("the permissions that agents ask for", () => {
  it("are shown by an agent when its main chat asks for it", () => {
    expect(shownIn(OTTER, "shop")).toEqual(["Worker otter: Run `ls`"]);
    expect(shownIn(CRANE, "shop")).toEqual(["Worker crane: Run `pwd`"]);
  });

  it("are shown by the main chat when an agent asks in its own chat", () => {
    expect(shownIn("shop", undefined, [OTTER, CRANE])).toEqual([
      "Worker crane: Run `cat README.md`",
    ]);
  });

  it("are not shown by other chats", () => {
    expect(shownIn("font")).toEqual([]);
    expect(shownIn("office", undefined, [])).toEqual([]);
  });
});
