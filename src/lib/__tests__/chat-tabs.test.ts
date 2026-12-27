import { createOrReuseDraft } from "@rayu-dev/rayucode-session-core/client"
import { describe, expect, it } from "vitest"

import {
  activeTabOf,
  closeChats,
  closeTab,
  fillTab,
  firstTab,
  keepTab,
  noteNewChat,
  openNewTab,
  openTab,
  restoreTabs,
  saveTabs,
  showChat,
  showNewChat,
  stepTab,
  tabOfChat,
  updateChats,
  type ChatTabs,
  type TabChat,
} from "../chat-tabs"

const chat = (sessionId: string): TabChat => ({ sessionId, title: `The ${sessionId}` })
const agent = (sessionId: string, main = "shop"): TabChat => ({
  ...chat(sessionId),
  main: chat(main),
})
const draft = (now: number) => createOrReuseDraft(null, { workingDir: "/work" }, now)

/** The tabs from left to right, with a star at the active one. */
const show = (state: ChatTabs) =>
  state.tabs
    .map((tab) => `${tab.chat?.sessionId ?? "new"}${tab.id === state.activeId ? "*" : ""}`)
    .join(" ")

const start = (first: TabChat) => showChat(firstTab(), first)
/** Opens chats in new tabs, without going to them. */
const plus = (state: ChatTabs, ...chats: TabChat[]) =>
  chats.reduce((all, next) => openTab(all, next, false), state)
const select = (state: ChatTabs, sessionId: string): ChatTabs => ({
  ...state,
  activeId: tabOfChat(state, sessionId)!.id,
})

describe("one tab", () => {
  it("shows whatever is on screen and never becomes two by itself", () => {
    let state = firstTab()
    expect(show(state)).toBe("new*")
    state = showChat(state, chat("shop"))
    expect(show(state)).toBe("shop*")
    // An agent, another chat and a new chat all replace each other, as without tabs.
    state = showChat(state, agent("login"))
    expect(show(state)).toBe("login*")
    state = showNewChat(state, draft(1))
    state = showNewChat(state, null)
    expect(show(state)).toBe("new*")
    state = showChat(showChat(state, chat("font")), chat("shop"))
    expect(show(state)).toBe("shop*")
  })

  it("stays the same object when nothing changes", () => {
    const state = start(chat("shop"))
    expect(showChat(state, chat("shop"))).toBe(state)
    expect(showNewChat(firstTab(), null)).toEqual(firstTab())
    const withDraft = showNewChat(firstTab(), draft(1))
    expect(showNewChat(withDraft, withDraft.tabs[0]!.draft!)).toBe(withDraft)
  })
})

describe("opening tabs", () => {
  it("opens a chat beside the one on screen, or goes to it", () => {
    const state = start(chat("shop"))
    expect(show(openTab(state, chat("font"), false))).toBe("shop* font")
    expect(show(openTab(state, chat("font"), true))).toBe("shop font*")
  })

  it("never opens a chat twice", () => {
    const state = plus(start(chat("shop")), chat("font"))
    expect(show(openTab(state, chat("font"), false))).toBe("shop* font")
    expect(show(openTab(state, chat("font"), true))).toBe("shop font*")
    expect(show(showChat(state, chat("font")))).toBe("shop font*")
  })

  it("shows a normal click in the active tab", () => {
    const state = plus(start(chat("shop")), chat("font"))
    expect(show(showChat(state, chat("tests")))).toBe("tests* font")
  })

  it("adds a new chat at the end, each with its own draft", () => {
    let state = openNewTab(start(chat("shop")), draft(1))
    state = openNewTab(state, draft(2))
    expect(show(state)).toBe("shop new new*")
    // Back to the first draft: its tab, not a third one.
    state = showNewChat(select(state, "shop"), draft(1))
    expect(show(state)).toBe("shop new* new")
    // The project of a draft can change. It stays the same draft.
    state = showNewChat(state, { ...draft(1), workingDir: "/other" })
    expect(show(state)).toBe("shop new* new")
    expect(activeTabOf(state).draft?.workingDir).toBe("/other")
  })
})

describe("a main chat and its agents", () => {
  it("stand together, wherever the agents are opened from", () => {
    const state = plus(start(chat("shop")), chat("font"), agent("login"), agent("cart"))
    expect(show(state)).toBe("shop* login cart font")
  })

  it("come together when only the agent is opened", () => {
    expect(show(openTab(start(chat("font")), agent("login"), true))).toBe("font shop login*")
    // An agent alone on screen gets its main chat as soon as there are tabs.
    expect(show(openNewTab(start(agent("login")), draft(1)))).toBe("shop login new*")
  })

  it("keeps the main chat when a normal click goes to one of its agents", () => {
    let state = plus(start(chat("shop")), chat("font"))
    state = showChat(state, agent("login"))
    expect(show(state)).toBe("shop login* font")
    // The next agent uses the same tab, also after a look at the main chat.
    state = showChat(state, agent("cart"))
    expect(show(state)).toBe("shop cart* font")
    state = showChat(select(state, "shop"), agent("tests"))
    expect(show(state)).toBe("shop tests* font")
  })

  it("keeps the main chat when a normal click goes elsewhere", () => {
    let state = plus(start(chat("shop")), agent("login"))
    state = showChat(state, chat("font"))
    expect(show(state)).toBe("shop login font*")
    state = showChat(select(state, "shop"), chat("tests"))
    expect(show(state)).toBe("shop login tests*")
    state = showNewChat(select(state, "shop"), draft(1))
    expect(show(state)).toBe("shop login new*")
  })

  it("does not take a tab away in which the user works", () => {
    let state = showChat(plus(start(chat("shop")), agent("login")), chat("font"))
    state = keepTab(state, state.activeId)
    state = showChat(select(state, "shop"), chat("tests"))
    expect(show(state)).toBe("shop login font tests*")

    // The same when the chat is then opened in a tab on purpose.
    state = openTab(state, chat("tests"), false)
    state = showChat(select(state, "shop"), chat("mail"))
    expect(show(state)).toBe("shop login font tests mail*")
  })

  it("moves a tab out of the block when it shows another chat", () => {
    const state = select(plus(start(chat("shop")), agent("login"), agent("cart")), "login")
    expect(show(showChat(state, chat("font")))).toBe("shop cart font*")
  })

  it("knows two main chats apart", () => {
    const state = plus(
      start(chat("shop")),
      chat("blog"),
      agent("login"),
      agent("post", "blog"),
      agent("cart")
    )
    expect(show(state)).toBe("shop* login cart blog post")
  })
})

describe("a new chat with text in it", () => {
  const written = (text: string) => {
    const state = openNewTab(start(chat("shop")), draft(1))
    return noteNewChat(state, state.activeId, { text })
  }

  it("stays when a normal click goes to another chat", () => {
    const state = showChat(written("A long message"), chat("font"))
    expect(show(state)).toBe("shop new font*")
    expect(state.tabs[1]!.text).toBe("A long message")
  })

  it("makes room when it is empty", () => {
    expect(show(showChat(written("  "), chat("font")))).toBe("shop font*")
  })

  it("takes its text along when the chat starts", () => {
    let state = written("Hello")
    const id = state.activeId
    state = fillTab(select(state, "shop"), id, chat("hello"))
    expect(show(state)).toBe("shop* hello")
    expect(state.tabs[1]!.text).toBeUndefined()
    // It has started already, or was closed meanwhile.
    expect(fillTab(state, id, chat("other"))).toBe(state)
    expect(fillTab(state, "tab_99", chat("other"))).toBe(state)
  })
})

describe("closing tabs", () => {
  const swarm = plus(start(chat("shop")), agent("login"), agent("cart"), chat("font"))

  it("goes from an agent back to its main chat, otherwise to the next tab", () => {
    const from = (sessionId: string) =>
      show(closeTab(select(swarm, sessionId), tabOfChat(swarm, sessionId)!.id))
    expect(from("cart")).toBe("shop* login font")
    expect(from("font")).toBe("shop login cart*")
    const plain = select(plus(start(chat("a")), chat("b"), chat("c")), "b")
    expect(show(closeTab(plain, plain.activeId))).toBe("a c*")
  })

  it("leaves the active tab alone when another one is closed", () => {
    expect(show(closeTab(swarm, tabOfChat(swarm, "cart")!.id))).toBe("shop* login font")
    expect(closeTab(swarm, "tab_99")).toBe(swarm)
  })

  it("closes the agents with their main chat", () => {
    expect(show(closeTab(swarm, tabOfChat(swarm, "shop")!.id))).toBe("font*")
  })

  it("always leaves a tab", () => {
    const state = start(chat("shop"))
    const closed = closeTab(state, state.activeId)
    expect(show(closed)).toBe("new*")
    expect(closed.activeId).not.toBe(state.activeId)
  })

  it("drops chats that are gone, with their agents", () => {
    expect(show(closeChats(swarm, new Set(["login"])))).toBe("shop* cart font")
    expect(show(closeChats(swarm, new Set(["shop"])))).toBe("font*")
    expect(closeChats(swarm, new Set(["unknown"]))).toBe(swarm)
  })
})

describe("going from tab to tab", () => {
  it("goes round in both directions", () => {
    const state = plus(start(chat("a")), chat("b"), chat("c"))
    const go = (from: string, by: 1 | -1) =>
      state.tabs.find((tab) => tab.id === stepTab(select(state, from), by))?.chat?.sessionId
    expect([go("a", 1), go("b", 1), go("c", 1)]).toEqual(["b", "c", "a"])
    expect([go("a", -1), go("c", -1)]).toEqual(["c", "b"])
  })
})

describe("the chat list", () => {
  it("gives tabs new titles, and agents their main chat", () => {
    const state = plus(start(chat("login")), chat("font"))
    const next = updateChats(state, (known) =>
      known.sessionId === "login" ? { ...agent("login"), title: "Login page" } : undefined
    )
    expect(show(next)).toBe("shop login* font")
    expect(activeTabOf(next).chat?.title).toBe("Login page")
    expect(updateChats(next, (known) => ({ ...known }))).toBe(next)
  })
})

describe("after a restart", () => {
  it("brings the tabs back in order, with the same one in front", () => {
    const state = select(plus(start(chat("shop")), agent("login"), chat("font")), "login")
    expect(show(restoreTabs(saveTabs(state)))).toBe("shop login* font")
  })

  it("leaves out empty new chats, except the one in front", () => {
    const saved = (active: number) => ({
      tabs: [null, chat("shop"), null, chat("font")],
      active,
    })
    expect(show(restoreTabs(saved(1)))).toBe("shop* font")
    expect(show(restoreTabs(saved(2)))).toBe("shop new* font")
  })

  it("copes with a strange file", () => {
    const twice = { tabs: [chat("shop"), chat("shop"), chat("font")], active: 1 }
    expect(show(restoreTabs(twice))).toBe("shop* font")
    expect(show(restoreTabs({ tabs: [null, null], active: 7 }))).toBe("new*")
    expect(show(restoreTabs({ tabs: [chat("font"), agent("login")], active: 0 }))).toBe(
      "font* shop login"
    )
  })
})
