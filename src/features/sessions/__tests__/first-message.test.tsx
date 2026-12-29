import "@testing-library/jest-dom/vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { App } from "@/App"
import { resetAllLiveTraces } from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import { mapSessionInfoToSummary } from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"

import { HomeView } from "../components/home-view"

describe("the first message of a new chat", () => {
  beforeEach(() => useAppStore.getState().setActiveSession(null))
  afterEach(() => {
    cleanup()
    resetAllLiveTraces()
    useAppStore.getState().setDaemonMode("demo")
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

  it("keeps the same message, stream and composer as the first turn goes live", async () => {
    const session = mapSessionInfoToSummary({
      session_id: "first-live-chat",
      title: "First message",
      working_dir: "/work",
      updated_at_ms: Date.now(),
    })
    vi.spyOn(ipcClient.sessions, "createSession").mockResolvedValue(session)
    let allow!: () => void
    const permission = new Promise<{ ok: true }>((resolve) => {
      allow = () => resolve({ ok: true })
    })
    const sync = vi.spyOn(ipcClient.harness, "setPermissionMode").mockReturnValue(permission)
    const history = vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([])
    const send = vi.spyOn(ipcClient.trace, "sendPrompt").mockReturnValue(new Promise(() => {}))
    await act(async () => {
      render(<App />)
    })
    act(() => useAppStore.getState().setDaemonMode("live"))
    const input = screen.getByRole("textbox", { name: "Message RayuCode" })
    fireEvent.change(input, { target: { value: "Review this file" } })
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" })
    await waitFor(() => expect(sync).toHaveBeenCalled())
    expect(send).not.toHaveBeenCalled()
    const stream = screen.getByTestId("chat-stream")
    const bubble = stream.querySelector("[data-slot=msg-user]")
    expect(bubble?.textContent).toContain("Review this file")
    await act(async () => allow())
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(useAppStore.getState().activeSessionId).toBe(session.id)
    expect(screen.getByTestId("chat-stream") === stream).toBe(true)
    expect(stream.querySelector("[data-slot=msg-user]") === bubble).toBe(true)
    expect(screen.getByRole("textbox", { name: "Reply to RayuCode" }) === input).toBe(true)
    expect(stream.querySelectorAll("[data-slot=msg-user]")).toHaveLength(1)
    expect(stream.querySelector("[data-slot=turn-live-footer]")).toBeTruthy()
    expect(history).not.toHaveBeenCalledWith(session.id)
  })

  it("does not restore a stopped first message over the user's newer draft", async () => {
    const session = mapSessionInfoToSummary({
      session_id: "stopped-chat", title: "Stopped", working_dir: "/work", updated_at_ms: Date.now(),
    })
    vi.spyOn(ipcClient.sessions, "createSession").mockResolvedValue(session)
    let allow!: () => void
    const sync = vi.spyOn(ipcClient.harness, "setPermissionMode").mockImplementation(
      () => new Promise((resolve) => { allow = () => resolve({ ok: true }) })
    )
    const send = vi.spyOn(ipcClient.trace, "sendPrompt").mockReturnValue(new Promise(() => {}))
    await act(async () => { render(<App />) })
    const input = screen.getByRole("textbox", { name: "Message RayuCode" })
    fireEvent.change(input, { target: { value: "First draft" } })
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(() => expect(sync).toHaveBeenCalled())
    fireEvent.click(screen.getByTestId("composer-stop-btn"))
    expect(input).toHaveValue("First draft")
    fireEvent.change(input, { target: { value: "Replacement draft" } })
    await act(async () => allow())
    expect(input).toHaveValue("Replacement draft")
    expect(send).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeSessionId).toBeNull()
  })

  it("keeps a follow-up typed while the previous reply is waiting on permissions", async () => {
    useAppStore.getState().setActiveSession("follow-up-chat", "Follow up")
    vi.spyOn(ipcClient.trace, "listTurns").mockResolvedValue([])
    let allow!: () => void
    const sync = vi.spyOn(ipcClient.harness, "setPermissionMode").mockImplementation(
      () => new Promise((resolve) => { allow = () => resolve({ ok: true }) })
    )
    const send = vi.spyOn(ipcClient.trace, "sendPrompt").mockReturnValue(new Promise(() => {}))
    await act(async () => { render(<App />) })
    act(() => useAppStore.getState().setDaemonMode("live"))
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, { target: { value: "Original reply" } })
    fireEvent.click(screen.getByTestId("composer-send-btn"))
    await waitFor(() => expect(sync).toHaveBeenCalled())
    fireEvent.change(input, { target: { value: "Follow-up" } })
    await act(async () => allow())
    expect(send).toHaveBeenCalledTimes(1)
    expect(input).toHaveValue("Follow-up")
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
