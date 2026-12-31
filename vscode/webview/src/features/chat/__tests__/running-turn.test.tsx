import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SwarmStatusView } from "@shared/vscodeProtocol";

import { createQueryClient, isSwarmOf, useAppStore } from "@/lib";

import {
  applyTraceEvents,
  clearSessionLiveTurn,
  replayRunningTurn,
  useLiveTraceStore,
} from "../hooks/liveTraceStore";
import { toSharedTurn } from "../adapter/vscodeMessageAdapter";
import { joinRunningTurn, type ChatTurnView } from "../hooks/useChatStream";

const turn = (more: Partial<ChatTurnView>): ChatTurnView => ({
  id: "turn",
  sessionId: "cart",
  userPrompt: "",
  workedDuration: "",
  notes: [],
  groups: [],
  answerIntro: "",
  answerBullets: [],
  diffCard: { id: "d", file: "", additions: 0, deletions: 0, hint: "", lines: [] },
  timestamp: "",
  credits: "",
  kvCachePct: 0,
  pinned: false,
  ...more,
});
const read = { id: "wg_1", title: "Ran 1 tool", steps: [] };
const saved = turn({
  id: "hist_1",
  userPrompt: "Build the cart",
  notes: ["I look at the shop."],
  groups: [read],
  answerIntro: "Now I build it.",
  timestamp: "History",
});
const live = turn({
  id: "live",
  isLive: true,
  startedAtMs: 1_000,
  answerIntro: "The cart is almost",
  timeline: [{ type: "note", id: "note_1", text: "I add the button." }],
  notes: ["I add the button."],
});

describe("a turn that was running before the page was there", () => {
  it("preserves finished tools through reasoning and answer updates", () => {
    const before = turn({ groups: [read], timeline: [{ type: "group", group: read }] });
    const reasoning = applyTraceEvents(before, [{ type: "reasoning-delta", delta: "More" }])!;
    const answer = applyTraceEvents(reasoning, [{ type: "answer-delta", delta: "Done" }])!;
    expect(reasoning.timeline?.[0]).toBe(before.timeline?.[0]);
    expect(toSharedTurn(answer).groups).toBe(toSharedTurn(reasoning).groups);
    expect(toSharedTurn(answer).timeline).toBe(toSharedTurn(reasoning).timeline);
  });

  it("is one turn: the saved steps, then the live ones", () => {
    const [joined, ...others] = joinRunningTurn([saved, live]);
    expect(others).toEqual([]);
    expect(joined).toMatchObject({
      id: "live",
      isLive: true,
      userPrompt: "Build the cart",
      answerIntro: "The cart is almost",
      groups: [read],
    });
    expect(
      joined?.timeline?.map((step) => (step.type === "group" ? step.group.id : step.text)),
    ).toEqual(["I look at the shop.", "wg_1", "Now I build it.", "I add the button."]);
  });

  it("stays apart from a turn that has ended, and from one with a prompt of its own", () => {
    const ended = [{ ...saved, workedDuration: "4s" }, live];
    expect(joinRunningTurn(ended)).toBe(ended);
    const asked = [saved, { ...live, userPrompt: "And the price?" }];
    expect(joinRunningTurn(asked)).toBe(asked);
    expect(joinRunningTurn([live])).toEqual([live]);
  });

  it("is built from what the host kept of it", () => {
    replayRunningTurn(
      {
        sessionId: "cart",
        prompt: "Build the cart",
        startedAtMs: 1_000,
        frames: [
          { ev: "text_delta", session_id: "cart", text: "I look at the shop." },
        ],
      },
      createQueryClient(),
    );
    expect(useLiveTraceStore.getState().liveTurnsBySession.cart).toMatchObject({
      isLive: true,
      userPrompt: "Build the cart",
      startedAtMs: 1_000,
    });
    clearSessionLiveTurn("cart");
  });
});

describe("swarms of several chats", () => {
  const swarm = (chatId: string, agentIds: string[]) =>
    ({
      swarmId: `session:${chatId}`,
      agents: [
        { agentId: chatId, sessionId: chatId, status: "running" },
        ...agentIds.map((id) => ({
          agentId: id,
          sessionId: id,
          reportBackToSessionId: chatId,
          status: "running",
        })),
      ],
    }) as unknown as SwarmStatusView;
  const raw = (chatId: string, agentIds: string[]) => ({
    session_id: chatId,
    swarm_id: `session:${chatId}`,
    members: [
      { session_id: chatId, status: "running" },
      ...agentIds.map((session_id) => ({
        session_id,
        report_back_to_session_id: chatId,
        status: "running",
      })),
    ],
  });
  const push = (chatId: string, agentIds: string[]) =>
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: swarm(chatId, agentIds),
      rawSnapshot: raw(chatId, agentIds),
    });
  const shownSwarm = () => useAppStore.getState().activeSwarm?.swarmId;

  beforeEach(() => {
    useAppStore.setState({
      surface: "chatTab",
      activeSessionId: "shop",
      activeSwarm: null,
      activeSwarmRaw: null,
    });
  });
  afterEach(() => {
    useAppStore.setState({
      surface: "editorPanel",
      activeSwarm: null,
      activeSwarmRaw: null,
    });
  });

  it("do not mix: a page keeps the one of its chat", () => {
    push("shop", ["otter"]);
    push("office", ["crane", "wolf"]);
    expect(shownSwarm()).toBe("session:shop");
    expect(useAppStore.getState().activeSwarmRaw?.session_id).toBe("shop");

    // A full status names one swarm, and lists them all.
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: swarm("office", ["crane"]),
      rawSnapshot: {
        swarms: [{ swarm_id: "session:shop" }, { swarm_id: "session:office" }],
        members: [...raw("shop", ["otter"]).members, ...raw("office", ["crane"]).members],
      },
    });
    expect(shownSwarm()).toBe("session:shop");

    // Its agents are gone when the full status does not list them any more.
    useAppStore.getState().applyHostMessage({
      type: "rayucode.swarm.snapshot",
      swarm: swarm("office", ["crane"]),
      rawSnapshot: { swarms: [], members: raw("office", ["crane"]).members },
    });
    expect(shownSwarm()).toBe("session:office");
    expect(isSwarmOf(useAppStore.getState().activeSwarm, "shop")).toBe(false);
  });

  it("belong to the main chat and to each of its agents", () => {
    for (const snapshot of [swarm("shop", ["otter"]), raw("shop", ["otter"])]) {
      expect(isSwarmOf(snapshot, "shop")).toBe(true);
      expect(isSwarmOf(snapshot, "otter")).toBe(true);
      expect(isSwarmOf(snapshot, "office")).toBe(false);
    }
    expect(isSwarmOf(null, "shop")).toBe(false);
  });
});
