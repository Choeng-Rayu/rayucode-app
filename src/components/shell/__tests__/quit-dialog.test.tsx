import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"

import { sessionsQueryOptions } from "@/features/sessions"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type DesktopQuitPrompt } from "@/lib/ipc-client"

import { QuitDialog } from "../QuitDialog"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setup() {
  let ask: (prompt: DesktopQuitPrompt) => void = () => {}
  vi.spyOn(ipcClient.desktop, "onConfirmQuit").mockImplementation((cb) => {
    ask = cb
    return () => {}
  })
  const reply = vi.spyOn(ipcClient.desktop, "replyQuit").mockResolvedValue()
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  client.setQueryData(sessionsQueryOptions().queryKey, [
    { id: "a", title: "Build the photo translator" },
  ] as never)
  render(
    <QueryClientProvider client={client}>
      <QuitDialog />
    </QueryClientProvider>
  )
  return { ask: (p: DesktopQuitPrompt) => act(() => ask(p)), reply }
}

describe("QuitDialog", () => {
  const facts = { sessionIds: [], commands: [], stopsWork: false }

  it("names the running chats, warns that work stops, and focuses Cancel", () => {
    const { ask, reply } = setup()
    ask({ ...facts, id: 3, sessionIds: ["a", "x"], stopsWork: true })
    expect(reply).toHaveBeenCalledWith(3, "shown")
    expect(screen.getByText("Rayu is still working in 2 chats")).toBeInTheDocument()
    expect(screen.getByText("Untitled chat")).toBeInTheDocument()
    expect(screen.getByText(/Quitting stops this work/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus()

    fireEvent.click(screen.getByRole("button", { name: "Quit anyway" }))
    expect(reply).toHaveBeenLastCalledWith(3, "quit")
  })

  it("opens a chat from the list instead of quitting", () => {
    const { ask, reply } = setup()
    ask({ ...facts, id: 5, sessionIds: ["a"], stopsWork: true })
    fireEvent.click(screen.getByRole("button", { name: "Build the photo translator" }))
    expect(reply).toHaveBeenLastCalledWith(5, "stay")
    expect(useAppStore.getState().activeSessionId).toBe("a")
    expect(screen.queryByTestId("quit-dialog")).toBeNull()
  })

  it("names the commands that a restart would stop", () => {
    const { ask } = setup()
    ask({ ...facts, id: 6, commands: [{ command: "npm run dev", folder: "shop" }], restarts: true })
    expect(screen.getByText("1 command is still running")).toBeInTheDocument()
    expect(screen.getByText("Restarting for the update stops it.")).toBeInTheDocument()
    expect(screen.getByRole("listitem")).toHaveTextContent("npm run devshop")
    expect(screen.getByRole("button", { name: "Restart anyway" })).toBeInTheDocument()
  })

  it("says the work continues on a shared engine, and Escape stays", () => {
    const { ask, reply } = setup()
    ask({ ...facts, id: 4, sessionIds: ["a"] })
    expect(screen.getByText(/It keeps going after you quit/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Quit" })).toHaveFocus()
    fireEvent.keyDown(screen.getByTestId("quit-dialog"), { key: "Escape" })
    expect(reply).toHaveBeenLastCalledWith(4, "stay")
  })
})
