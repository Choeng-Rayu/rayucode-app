import { describe, expect, it } from "vitest";

import { cleanAgentTask, cleanReason, firstLine, readAgentReport, spokenWords } from "../swarm/agent-text";
import { agentTitle, createAgentDirectory, describeAgent, orderAgents, swarmMood, teamWords } from "../swarm/agents";
import { askedSince, countNeeds, findNeeds } from "../swarm/attention";
import { layoutSwarmGraph, countPairs, placeLabels, routeLine } from "../swarm/layout/swarmGraph";
import { buildSwarmPosts, searchPosts, sentPostKey } from "../swarm/posts";
import type { SharedSwarmAgent, SharedSwarmBoardMessage, SharedSwarmPermission } from "../swarm";

const T = 1_798_366_835_000;

function agent(id: string, more: Partial<SharedSwarmAgent> = {}): SharedSwarmAgent {
  return {
    id,
    name: id,
    sessionId: `session_${id}_1798366835633_15f3`,
    kind: "worker",
    role: "agent",
    worktree: "shop",
    state: "running",
    task: "",
    model: "Sonnet",
    todoLane: [],
    commands: [],
    ...more,
  };
}

const main = agent("otter", { kind: "coordinator", role: "coordinator", isCoordinator: true, state: "coordinating" });
const login = agent("fox", { taskLabel: "Login page" });
const cart = agent("owl", { taskLabel: "Cart" });
const help = agent("whale", { taskLabel: "ទំព័រជំនួយ" });
const team = [main, login, cart, help];

function message(from: string, to: string, text: string, more: Partial<SharedSwarmBoardMessage> = {}): SharedSwarmBoardMessage {
  return { id: `${from}-${to}-${text}`, tag: "dm", kind: "dm", from, fromId: from, to, toId: to, text, timestampMs: T, ...more };
}

describe("words for agents", () => {
  it("takes the report from the end of what the engine sends", () => {
    const raw =
      "Agent fox finished their work and is ready for more. Recent output (automatically captured):\n\n" +
      "I look around first.\n[Tool: read README.md]\nNow I write it.\n[Tool: write src/login.tsx]\n**Done.** The page works.\n\n" +
      "Use summary/read_context for the full output. Use assign_task to give them more work.";
    expect(readAgentReport(raw)).toEqual({ text: "**Done.** The page works.", outcome: "done" });
    expect(readAgentReport("Finished with status failed. HTTP 403")).toEqual({ text: "HTTP 403", outcome: "failed" });
    expect(readAgentReport("Just a text.")).toEqual({ text: "Just a text." });
    expect(cleanReason("Error: Failed to spawn agent: no folder /x (os error 2)")).toBe("no folder /x");
  });

  it("takes the rules of the engine off a task, also where they are cut in two", () => {
    const task = "Build the cart. Use `cents`.";
    for (const end of [" Authoritative assigned todo lane:\n- [pending] Build", " Authoritative assigned todo lan...", " Authorit…"]) {
      expect(cleanAgentTask(task + end)).toBe(task);
    }
    expect(cleanAgentTask("Ask the authors. Authors know…")).toBe("Ask the authors. Authors know…");
    expect(spokenWords("⚙ read · README.md (0.0s)\nI write it now.\n⚙ bash\n✗ No such file")).toBe("I write it now.\n\nNo such file");
  });

  it("makes a short first line without the marks of Markdown", () => {
    expect(firstLine("\n## The **API** is [ready](https://x.y)\n\nMore")).toBe("The API is ready");
    expect(firstLine("- [x] Use `cartTotal()`")).toBe("Use `cartTotal()`");
    expect(firstLine("word ".repeat(80), 40)).toMatch(/^(?:word ){6,7}word…$/);
  });

  it("names agents by their task, and those with the same task also by their animal", () => {
    expect(team.map(agentTitle)).toEqual(["Main agent", "Login page", "Cart", "ទំព័រជំនួយ"]);
    const twins = createAgentDirectory([main, login, agent("bat", { taskLabel: "Login page" })]);
    expect(twins.agents.map(twins.title)).toEqual(["Main agent", "Login page · fox", "Login page · bat"]);
    expect(twins.nickname(login)).toBeUndefined();
    expect(agentTitle(agent("fox", { name: login.sessionId }))).toBe("Fox");
    const directory = createAgentDirectory(team);
    expect(directory.nickname(login)).toBe("fox");
    for (const ref of ["fox", "@fox", "Login page", "session_fox_1798366835633_15f3"]) {
      expect(directory.find(ref)).toBe(login);
    }
  });

  it("says what an agent does right now", () => {
    const directory = createAgentDirectory([
      main,
      login,
      cart,
      agent("crab", { taskLabel: "Checkout", state: "blocked", waitsFor: ["fox", "owl"] }),
    ]);
    const words = (more: Partial<SharedSwarmAgent>, asked?: number) =>
      describeAgent({ ...login, ...more }, directory, asked).text;
    expect(words({ activeToolName: "read", activeToolIntent: "Reading README.md" })).toBe("Reading README.md");
    expect(words({ activeToolName: "bash" })).toBe("Running a command");
    expect(words({ livePhase: "thinking" })).toBe("Thinking");
    expect(words({ livePhase: "running_tool" })).toBe("Working");
    expect(words({ stalledSecs: 640 })).toBe("No sign of life for 10 min");
    // The engine calls an agent silent while it waits for the user.
    expect(words({ stalledSecs: 640 }, T)).toBe("Waits for you");
    expect(words({ state: "completed", elapsedSecs: 125 })).toBe("Done in 2 min");
    expect(words({ state: "not_started" })).toBe("Could not be started");
    expect(describeAgent(directory.agents[3]!, directory).text).toBe("Waits for Login page and Cart");
    expect(describeAgent(main, directory).text).toBe("Waits for 3 agents");
    expect(describeAgent({ ...main, isInTurn: true, activeToolName: "swarm" }, directory).text).toBe(
      "Talking to the other agents",
    );
  });

  it("puts the state of the whole team into a word and a line", () => {
    const states = (...all: SharedSwarmAgent["state"][]) => [main, ...all.map((state, i) => agent(`a${i}`, { state }))];
    expect(swarmMood(states("running", "completed"), 0)).toBe("working");
    expect(swarmMood(states("running"), 1)).toBe("you");
    expect(swarmMood(states("paused", "completed"), 0)).toBe("paused");
    expect(swarmMood(states("completed", "failed"), 0)).toBe("done");
    expect(swarmMood(states("stopped"), 0)).toBe("stopped");
    const none = { total: 4, working: 0, you: 0, failed: 0, notStarted: 0, stopped: 0, done: 0 };
    expect(teamWords({ ...none, working: 3, you: 1 })).toBe("4 agents: 3 working, 1 needs you");
    expect(teamWords({ ...none, working: 2, you: 2 })).toBe("4 agents: 2 working, 2 need you");
    expect(teamWords({ ...none, done: 4 })).toBe("4 agents, all done");
    expect(teamWords({ ...none, total: 1, working: 1 })).toBe("1 agent, working");
  });

  it("lists agents as they were started, whatever order the engine has", () => {
    const at = (id: string, ms: number) => agent(id, { sessionId: `session_${id}_${ms}_15f3` });
    const agents = [agent("spawn:1", { sessionId: undefined }), at("bat", T + 900), at("owl", T + 300), main];
    expect(orderAgents(agents).map((row) => row.agent.id)).toEqual(["otter", "owl", "bat", "spawn:1"]);
  });

  it("lists helpers below the agent that started them", () => {
    const helper = agent("sub_1", { name: "Look around", kind: "subagent", parentId: "fox" });
    expect(orderAgents([login, helper, cart, main]).map((row) => [row.agent.id, row.isUnder])).toEqual([
      ["otter", false],
      ["fox", false],
      ["sub_1", true],
      ["owl", false],
    ]);
  });
});

describe("posts", () => {
  it("shows a message once that comes from the push, the chat and the board of the engine", () => {
    const text = "Which function gives me the total?\n\nI need it with tax.";
    const posts = buildSwarmPosts(team, [
      message("fox", "owl", `DM from fox: ${text.replace(/\s+/g, " ")}`, { id: "event-7", timestampMs: T + 2_000 }),
      message("fox", "owl", text, { id: "push-1", source: "push" }),
      message("fox", "owl", text, { id: "turn-1", source: "turn", timestampMs: undefined }),
    ]);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      id: "push-1",
      kind: "question",
      from: { title: "Login page", nickname: "fox" },
      to: [{ title: "Cart" }],
      line: "Which function gives me the total?",
      body: text,
    });
  });

  it("makes one post of the same text to several agents, with a number for each post", () => {
    const posts = buildSwarmPosts(team, [
      message("otter", "fox", "Read the new rules."),
      message("otter", "owl", "Read the new rules.", { timestampMs: T + 900 }),
      message("otter", "whale", "Read the new rules.", { timestampMs: T + 60_000 }),
      message("otter", "all", "Never use floats.", { kind: "broadcast", toId: undefined, timestampMs: T + 70_000 }),
    ]);
    expect(posts.map((post) => [post.number, post.to.map((party) => party.title), post.line])).toEqual([
      [1, ["Login page", "Cart"], "Read the new rules."],
      [2, ["ទំព័រជំនួយ"], "Read the new rules."],
      [3, [], "Never use floats."],
    ]);
  });

  it("does not take the words of a stopped agent for a report", () => {
    const said = (timestampMs: number) => message("fox", "otter", `Said at ${timestampMs - T}`, { kind: "report", timestampMs });
    const left = message("fox", "swarm", "fox left swarm", { kind: "lifecycle", tag: "member", isOk: false, timestampMs: T + 60_000 });
    // The engine calls its work finished in the moment it is stopped.
    const lines = buildSwarmPosts(team, [said(T), said(T + 59_900), left]).map((post) => post.line);
    expect(lines).toEqual(["Said at 0"]);
  });

  it("tells tasks, reports, questions and notes apart, and uses a summary that says more", () => {
    const done = { ...login, state: "completed" as const, completionReport: "**Done.** The page works.\n\nAll tests pass." };
    const posts = buildSwarmPosts([main, done, cart], [
      message("otter", "fox", "Build the login page.\n\nWith a form.", { kind: "spawn" }),
      message("otter", "owl", "Build the cart.", { kind: "spawn", isOk: false }),
      message("owl", "fox", "The table has a new column.\n\n```sql\nALTER TABLE x;\n```", { tldr: "New column **note**" }),
      message("fox", "otter", "Agent fox finished their work and is ready for more. Recent output (automatically captured): I lo...", {
        kind: "report",
        timestampMs: T + 5_000,
      }),
    ]);
    expect(posts.map((post) => [post.kind, post.line, post.hasSummary])).toEqual([
      ["task", "Build the login page.", false],
      ["note", "New column note", true],
      ["report", "Done. The page works.", false],
    ]);
  });

  it("marks what the user wrote, because the engine calls the main agent its sender", () => {
    const sent = [{ key: sentPostKey("Stop at the tests.", "fox"), atMs: T - 500 }];
    const posts = buildSwarmPosts([main, login], [message("otter", "fox", "Stop at the tests.")], sent);
    expect(posts[0]!.from).toEqual({ title: "You" });
    expect(buildSwarmPosts([main, login], [message("otter", "fox", "Stop at the tests.")])[0]!.from.title).toBe("Main agent");
  });

  it("finds posts by words, names and numbers", () => {
    const posts = buildSwarmPosts(team, [message("fox", "owl", "The port is 4100."), message("owl", "fox", "Thanks!", { timestampMs: T + 1 })]);
    expect(searchPosts(posts, "PORT login")).toHaveLength(1);
    expect(searchPosts(posts, "#2")).toHaveLength(1);
    expect(searchPosts(posts, "nothing")).toHaveLength(0);
  });

  it("builds 500 posts fast", () => {
    const messages = Array.from({ length: 500 }, (_, i) =>
      message(team[i % 4]!.id, team[(i + 1) % 4]!.id, `Message ${i}\n\nwith more text`, { id: `m${i}`, timestampMs: T + i * 1_000 }),
    );
    const start = performance.now();
    expect(buildSwarmPosts(team, messages)).toHaveLength(500);
    expect(performance.now() - start).toBeLessThan(150);
  });
});

describe("what needs the user", () => {
  const ask = (id: string, agentName: string, description = "Run `npm test`"): SharedSwarmPermission => ({
    requestId: id,
    sessionId: "main-chat",
    toolName: "bash",
    description,
    agentName,
    askedAtMs: T,
  });

  it("makes one need of the same question, and counts everyone who waits", () => {
    const directory = createAgentDirectory([main, { ...login, stalledSecs: 700 }, cart, help]);
    const permissions = [ask("1", "fox"), ask("2", "owl"), ask("3", "whale", "write a.txt")];
    const needs = findNeeds({ directory, permissions });
    expect(needs.map((need) => [need.kind, need.kind === "permission" && need.agents.map((item) => item.id)])).toEqual([
      ["permission", ["fox", "owl"]],
      ["permission", ["whale"]],
    ]);
    expect(countNeeds(needs)).toBe(3);
    expect(askedSince(permissions, directory).get("fox")).toBe(T);
  });

  it("knows agents that are silent, failed or not started, unless another one took over", () => {
    const search = agent("bat", { taskLabel: "Search", state: "failed", note: "Error: HTTP 403" });
    const directory = createAgentDirectory([
      main,
      { ...login, stalledSecs: 700 },
      search,
      agent("spawn:1", { name: "Docs", taskLabel: "Docs", state: "not_started", note: "no folder /x" }),
    ]);
    expect(findNeeds({ directory }).map((need) => [need.kind, "reason" in need ? need.reason : ""])).toEqual([
      ["stuck", ""],
      ["failed", "HTTP 403"],
      ["not_started", "no folder /x"],
    ]);
    const again = createAgentDirectory([main, search, agent("crab", { taskLabel: "Search" })]);
    expect(findNeeds({ directory: again })).toEqual([]);
  });

  it("asks for a decision about a plan only once", () => {
    const proposal = { id: "session_fox_1798366835633_15f3", summary: "2 item(s)", proposedBy: "fox" };
    const directory = createAgentDirectory(team);
    const kinds = (status: "pending" | "approved") =>
      findNeeds({ directory, proposals: [{ ...proposal, status }] }).map((need) => need.kind);
    expect(kinds("pending")).toEqual(["plan"]);
    expect(kinds("approved")).toEqual([]);
  });
});

describe("graph", () => {
  const helper = agent("sub_1", { name: "Look around", kind: "subagent", parentId: "a2" });
  const crowd = [
    main,
    ...Array.from({ length: 12 }, (_, i) =>
      agent(`a${i}`, { taskLabel: `Task ${i}`, ...(i === 10 ? { waitsFor: ["a1", "a4"] } : i === 11 ? { waitsFor: ["a10", "a0"] } : {}) }),
    ),
    helper,
  ];
  const talk = [message("a1", "a7", "One"), message("a3", "a4", "Two"), message("a9", "a2", "Three")];
  const layout = (agents: SharedSwarmAgent[], width: number, posts = talk) => {
    const graph = layoutSwarmGraph(createAgentDirectory(agents), countPairs(buildSwarmPosts(agents, posts)), width);
    const boxOf = new Map(graph.nodes.map((node) => [node.id, node]));
    const lines = graph.lines.map((line) => ({
      ...line,
      points: routeLine(boxOf.get(line.fromId)!, boxOf.get(line.toId)!, line, graph.nodes),
    }));
    return { graph, boxOf, lines };
  };

  it.each([340, 570, 900, 1400])("keeps boxes apart and lines out of other boxes at %i px", (width) => {
    const { graph, lines } = layout(crowd, width);
    expect(graph.nodes).toHaveLength(crowd.length);
    expect(graph.width).toBeLessThanOrEqual(width);
    for (const one of graph.nodes) {
      expect(one.width).toBeGreaterThanOrEqual(190);
      for (const other of graph.nodes) {
        if (one === other) continue;
        const isApart =
          one.x + one.width <= other.x || other.x + other.width <= one.x || one.y + one.height <= other.y || other.y + other.height <= one.y;
        expect(isApart, `${one.id} and ${other.id}`).toBe(true);
      }
    }
    for (const line of lines) {
      line.points.slice(1).forEach((end, i) => {
        const start = line.points[i]!;
        for (const box of graph.nodes) {
          if (box.id === line.fromId || box.id === line.toId) continue;
          const isOutside =
            Math.max(start.x, end.x) <= box.x ||
            Math.min(start.x, end.x) >= box.x + box.width ||
            Math.max(start.y, end.y) <= box.y ||
            Math.min(start.y, end.y) >= box.y + box.height;
          expect(isOutside, `${line.id} crosses ${box.id}`).toBe(true);
        }
      });
    }
  });

  it("goes from top to bottom when it is narrow, and puts those who wait below", () => {
    const { graph, boxOf } = layout(crowd, 360);
    expect(graph.columns).toBe(1);
    expect(new Set(graph.nodes.filter((node) => /^a\d/.test(node.id)).map((node) => node.x)).size).toBe(1);
    for (const width of [360, 1200]) {
      const at = layout(crowd, width).boxOf;
      expect(at.get("a10")!.y).toBeGreaterThan(Math.max(at.get("a1")!.y, at.get("a4")!.y));
      expect(at.get("a11")!.y).toBeGreaterThan(at.get("a10")!.y);
    }
    expect(boxOf.get("otter")!.y).toBe(Math.min(...graph.nodes.map((node) => node.y)));
  });

  it("draws a circle of agents that wait for each other", () => {
    const circle = [main, agent("a0", { waitsFor: ["a1"] }), agent("a1", { waitsFor: ["a0"] })];
    const { graph } = layout(circle, 900);
    expect(graph.lines.map((line) => line.kind).sort()).toEqual(["team", "team", "waits"]);
  });

  it("gives every number a place of its own", () => {
    const { lines } = layout(crowd, 1200);
    const labels = placeLabels(lines);
    for (const [i, one] of labels.entries()) {
      for (const other of labels.slice(i + 1)) {
        expect(Math.hypot(one.x - other.x, one.y - other.y)).toBeGreaterThan(18);
      }
    }
  });

  it("keeps the number between two agents off the line of a third one", () => {
    const six = [main, ...Array.from({ length: 6 }, (_, i) => agent(`a${i}`, { taskLabel: `Task ${i}` }))];
    const { lines } = layout(six, 900, [message("a0", "a1", "One")]);
    const labels = placeLabels(lines);
    const talkAt = lines.findIndex((line) => line.kind === "talk");
    const label = labels[talkAt]!;
    for (const [i, line] of lines.entries()) {
      if (i === talkAt) continue;
      for (const [j, end] of line.points.slice(1).entries()) {
        const start = line.points[j]!;
        const isNear =
          label.x > Math.min(start.x, end.x) - 10 &&
          label.x < Math.max(start.x, end.x) + 10 &&
          label.y > Math.min(start.y, end.y) - 10 &&
          label.y < Math.max(start.y, end.y) + 10;
        expect(isNear, line.id).toBe(false);
      }
    }
  });
});
