# Spec 04: Swarm Board

> **Shared view:** `packages/message-ui/src/swarm` (Desktop and VS Code show the same).
> **Hosts:** `src/features/swarm` (Desktop), `vscode/webview/src/features/swarm` (VS Code).
> **Engine:** `/swarm status` polls, `swarm_status` and `swarm_message` pushes, `swarm_mutations_v1` for changes.

## 1. One layout for every width

From 340 px (side bar) to a full window. Nothing is hidden in a small one, lines only wrap.

```text
┌──────────────────────────────────────────────┐
│ Build the shop   Needs you          [...][x] │  title in words, state, one menu, host buttons
│ [Board 2] Agents 5  Graph            [?] [=] │  tabs with counts, tools of the tab
├──────────────────────────────────────────────┤
│ Needs you                                    │
│  Cart wants to run a command           23 s  │
│  npm test                                    │
│  [Allow once] [Allow for session] [Deny]     │
├──────────────────────────────────────────────┤
│ Main agent -> Login page           1 · 8:15  │
│ Task. Build the login page.               v  │
│ Login page -> Cart                 2 · 8:16  │
│ Question. Which cookie name do you use?      │
├──────────────────────────────────────────────┤
│ Write to all agents, or type @ for one  [^]  │
└──────────────────────────────────────────────┘
```

- **Title:** the name of the swarm, else the title of the main chat. Never an id.
- **State:** Needs you, Working, Paused, Done, Stopped.
- **Menu:** rename, add an agent, stop all or let all go on, open by itself, other swarms, new swarm, cost, cache and plan numbers.
- **Agents** are named by their task ("Login page"). Their animal is the mark, its name stands small behind the title.

## 2. The tabs

1. **Board** (`SwarmBoard`): `NeedsYou` first (`attention.ts` decides what belongs there), then `PostFeed`, then `WriteBox`.
   - The same question of several agents is one card, the same text to several agents one post.
   - A message can arrive by push, in the chat and on the board of the engine. `posts.ts` shows it once.
   - The feed follows new posts until the user scrolls up. It draws 100 posts at a time.
2. **Agents** (`SharedAgentRoster`): what each one does right now (`describeAgent`), its progress and model. A click opens `SharedAgentInspector` in the same place.
3. **Graph** (`SwarmGraph`, `layout/swarmGraph.ts`): main agent on top, whoever waits below those it waits for. Lines run in the gaps. One column when it is narrow.

## 3. Rules

- A file conflict needs two agents that **changed** the file. Reading is no conflict.
- "Waits for you" wins over "no sign of life": the engine calls an agent silent while it waits for an answer.
- An agent whose start went wrong is "Could not be started", not completed.
- The engine takes a stopped agent out of the team and only says so on its board. `endings.ts` reads it there: the agent stays in the list as "Stopped", and the questions that it has left open close.
- The view does nothing while its page is hidden. Motion follows the reduced-motion setting.

## 4. How VS Code gets the data

- The hub keeps the raw snapshot, merges pushes and polls (`mergeRawSwarmMembers`), and names swarms after their chats. The swarm tab gets this snapshot and no frames of the chats.
- Only the chat knows its helpers and the agents that could not be started. It sends them along when it opens the tab and when they change (`turnActivity`). The page in the side bar takes the place of the chat, so it reads the turn of the chat from the store, which goes on.
- `rayucode.permission.openChanged` tells the swarm tab all open questions. Answers go through `sessions.respondPermission`, and `rayucode.permission.resolved` closes them on every page.
- `swarm.peekSession` runs only for the agent whose details are open.
