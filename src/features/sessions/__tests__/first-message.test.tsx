import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"

import { HomeView } from "../components/home-view"

describe("the first message of a new chat", () => {
  beforeEach(() => useAppStore.getState().setActiveSession(null))
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("keeps the panel on the right as it was on Home, so the chat does not move", () => {
    expect(useAppStore.getState().rightCollapsed).toBe(true)
    useAppStore.getState().setActiveSession("s1", "hi", { isNewChat: true })
    expect(useAppStore.getState().rightCollapsed).toBe(true)
    expect(useAppStore.getState().activeRoute).toBe("workspace")
    // A chat from the list opens with it, as before.
    useAppStore.getState().setActiveSession("s2", "older")
    expect(useAppStore.getState().rightCollapsed).toBe(false)
  })

  it("shows the message where the chat will show it, before the engine has answered", async () => {
    vi.spyOn(ipcClient.sessions, "createSession").mockReturnValue(new Promise(() => {}))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HomeView />
      </QueryClientProvider>
    )
    expect(screen.getByTestId("composer-top-tray")).toBeTruthy()
    const input = screen.getByRole("textbox")
    fireEvent.change(input, { target: { value: "hi" } })
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" })

    const stream = await screen.findByTestId("chat-stream")
    expect(stream.textContent).toContain("hi")
    expect(stream.querySelector("[data-slot=turn-live-footer]")).toBeTruthy()
    expect(screen.queryByTestId("composer-top-tray")).toBeNull()
    // The input is still the same one, so nothing that is attached can get lost.
    expect(screen.getByRole("textbox")).toBe(input)
  })
})
