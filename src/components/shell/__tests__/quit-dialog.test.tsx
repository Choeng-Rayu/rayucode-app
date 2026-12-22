import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"

import { sessionsQueryOptions } from "@/features/sessions"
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
  it("names the running chats, warns that work stops, and focuses Stay", () => {
    const { ask, reply } = setup()
    ask({ id: 3, sessionIds: ["a", "x"], stopsWork: true })
    expect(reply).toHaveBeenCalledWith(3, "shown")
    expect(screen.getByText("Rayu is still working in 2 chats")).toBeInTheDocument()
    expect(screen.getByText("Build the photo translator")).toBeInTheDocument()
    expect(screen.getByText("Untitled chat")).toBeInTheDocument()
    expect(screen.getByText(/Quitting stops this work/)).toBeInTheDocument()
    expect(screen.getByTestId("quit-dialog-stay")).toHaveFocus()

    fireEvent.click(screen.getByTestId("quit-dialog-quit"))
    expect(reply).toHaveBeenLastCalledWith(3, "quit")
  })

  it("says the work continues on a shared engine, and Escape stays", () => {
    const { ask, reply } = setup()
    ask({ id: 4, sessionIds: ["a"], stopsWork: false })
    expect(screen.getByText(/It keeps going after you quit/)).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId("quit-dialog"), { key: "Escape" })
    expect(reply).toHaveBeenLastCalledWith(4, "stay")
  })
})
