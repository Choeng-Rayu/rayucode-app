import { describe, expect, it } from "vitest";

import {
  agentFailed,
  groupAgentChats,
  splitAgentTitle,
  subagentCount,
} from "../lib/agent-chats";

const chat = (id: string, parentSessionId?: string, updatedAtMs = 0) => ({
  id,
  parentSessionId,
  updatedAtMs,
});
const grouped = (
  sessions: ReturnType<typeof chat>[],
  hasOwnRow?: (session: { id: string }) => boolean,
) => {
  const { chats, agentsOf } = groupAgentChats(sessions, hasOwnRow);
  return {
    chats: chats.map((session) => session.id),
    agents: Object.fromEntries(
      [...agentsOf].map(([id, agents]) => [id, agents.map((agent) => agent.id)]),
    ),
  };
};

describe("agent chats", () => {
  it("lists agents under the chat that started them, most recent first", () => {
    expect(
      grouped([
        chat("snail", "shop", 10),
        chat("shop"),
        chat("tiger", "shop", 30),
        chat("other"),
      ]),
    ).toEqual({ chats: ["shop", "other"], agents: { shop: ["tiger", "snail"] } });
  });

  it("changes nothing for engines that do not tell who started an agent", () => {
    expect(grouped([chat("b"), chat("a")])).toEqual({ chats: ["b", "a"], agents: {} });
  });

  it("puts the agents of an agent under the same chat", () => {
    expect(
      grouped([chat("shop"), chat("lead", "shop", 2), chat("helper", "lead", 1)]),
    ).toEqual({ chats: ["shop"], agents: { shop: ["lead", "helper"] } });
  });

  it("leaves out agents whose chat is not in the list", () => {
    expect(grouped([chat("a"), chat("lost", "archived"), chat("deep", "lost")])).toEqual({
      chats: ["a"],
      agents: {},
    });
  });

  it("does not hang on records that name each other", () => {
    expect(grouped([chat("a", "b"), chat("b", "a"), chat("c", "c")])).toEqual({
      chats: [],
      agents: {},
    });
  });

  it("gives a pinned agent its own row, with its agents under it", () => {
    const pinned = (session: { id: string }) => session.id === "lead";
    expect(
      grouped([chat("shop"), chat("lead", "shop"), chat("helper", "lead")], pinned),
    ).toEqual({ chats: ["shop", "lead"], agents: { lead: ["helper"] } });
  });

  it("finds the name that tells agents with the same task apart", () => {
    expect(splitAgentTitle("Write the page · snail")).toEqual({
      task: "Write the page",
      name: "snail",
    });
    expect(splitAgentTitle("Write the page")).toEqual({ task: "Write the page" });
    expect(splitAgentTitle("Login · Sign up")).toEqual({ task: "Login · Sign up" });
  });

  it("knows how an agent ended", () => {
    const ended = (agentStatus?: string) => agentFailed({ id: "a", agentStatus });
    expect(["failed", "crashed", "error"].map(ended)).toEqual([true, true, true]);
    expect(["completed", "closed", "running", undefined].map(ended)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect([1, 8].map(subagentCount)).toEqual(["1 subagent", "8 subagents"]);
  });
});
