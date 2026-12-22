import { afterEach, describe, expect, it, vi } from "vitest"

import { ipcClient } from "@/lib/ipc-client"
import { installWindowChrome } from "@/lib/window-chrome"

describe("installWindowChrome", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.documentElement.removeAttribute("style")
    delete document.documentElement.dataset.windowButtons
  })

  it("follows page zoom on macOS so the window buttons keep their space", () => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel")
    const zoom = vi.spyOn(ipcClient.desktop, "getZoomFactor").mockReturnValue(1)
    const setRow = vi
      .spyOn(ipcClient.desktop, "setTitleRowZoom")
      .mockResolvedValue()

    const dispose = installWindowChrome()
    const root = document.documentElement
    expect(root.dataset.windowButtons).toBe("overlay")
    expect(root.style.getPropertyValue("--page-zoom")).toBe("1")

    zoom.mockReturnValue(0.75)
    window.dispatchEvent(new Event("resize"))
    window.dispatchEvent(new Event("resize"))
    expect(root.style.getPropertyValue("--page-zoom")).toBe("0.75")
    expect(setRow.mock.calls).toEqual([[1], [0.75]])

    dispose()
    zoom.mockReturnValue(1)
    window.dispatchEvent(new Event("resize"))
    expect(setRow).toHaveBeenCalledTimes(2)
  })
})
