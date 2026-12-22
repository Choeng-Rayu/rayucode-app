import { act, cleanup, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { createDesktopMessageHostAdapter } from "@/features/execution-trace"

import { BrowserPane } from "../components/browser-pane"

const address = () =>
  (screen.getByTestId("browser-url-input") as HTMLInputElement).value

function renderPane() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <BrowserPane />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

describe("in-app browser address", () => {
  afterEach(() => {
    cleanup()
    useAppStore.setState({ browserTarget: null })
  })

  it("opens on the page the agent asked for, follows later requests, and comes back to it", () => {
    act(() => useAppStore.getState().openInAppBrowser("http://127.0.0.1:7862/"))
    expect(useAppStore.getState()).toMatchObject({
      rightCollapsed: false,
      activeRightTab: "browser",
    })
    const view = renderPane()
    expect(address()).toContain("127.0.0.1:7862")

    act(() => useAppStore.getState().openInAppBrowser("http://0.0.0.0:8000/docs"))
    expect(address()).toBe("localhost:8000")

    view.unmount()
    renderPane()
    expect(address()).toBe("localhost:8000")
  })

  it("opens localhost links from the chat in the app, and other sites outside", () => {
    const adapter = createDesktopMessageHostAdapter()
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    adapter.onOpenExternalUrl("http://127.0.0.1:7862/")
    expect(useAppStore.getState().browserTarget?.url).toBe(
      "http://127.0.0.1:7862/"
    )
    expect(open).not.toHaveBeenCalled()

    adapter.onOpenExternalUrl("https://rayucode.com/")
    expect(open).toHaveBeenCalledTimes(1)
    open.mockRestore()
  })
})
