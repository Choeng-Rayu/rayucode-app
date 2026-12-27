/** @vitest-environment node */

import type { MenuItemConstructorOptions } from "electron"
import { describe, expect, it, vi } from "vitest"

import { appMenuTemplate } from "../app-menu"
import { placeBeside } from "../window-place"

const actions = {
  newTab: vi.fn(),
  newWindow: vi.fn(),
  closeTab: vi.fn(),
  closeWindow: vi.fn(),
  nextTab: vi.fn(),
  previousTab: vi.fn(),
  checkForUpdates: vi.fn(),
}
const all = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
  items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? all(item.submenu) : []),
  ])

describe("appMenuTemplate", () => {
  for (const mac of [true, false]) {
    it(`has tabs and windows ${mac ? "on macOS" : "elsewhere"}`, () => {
      const items = all(appMenuTemplate(actions, mac))
      const keys = Object.fromEntries(
        items.filter((item) => item.accelerator).map((item) => [item.label, item.accelerator])
      )
      expect(keys).toEqual({
        "New tab": "CmdOrCtrl+T",
        "New window": "Shift+CmdOrCtrl+N",
        "Close tab": "CmdOrCtrl+W",
        "Close window": "Shift+CmdOrCtrl+W",
        "Next tab": "Ctrl+Tab",
        "Previous tab": "Ctrl+Shift+Tab",
      })
      // The standard entry would close the window with the key for a tab.
      expect(items.some((item) => item.role === "close")).toBe(false)
      const click = items.find((item) => item.label === "New window")?.click as () => void
      click()
      expect(actions.newWindow).toHaveBeenCalled()
    })
  }

  it("keeps the places of quitting and updates", () => {
    const labels = (mac: boolean) =>
      (appMenuTemplate(actions, mac)[0]!.submenu as MenuItemConstructorOptions[])
        .map((item) => item.label)
        .filter(Boolean)
    expect(labels(true)).toContain("Quit RayuCode")
    expect(labels(true)).toContain("Check for Updates...")
    expect(labels(false).slice(-2)).toEqual(["Check for Updates...", "Exit"])
  })
})

describe("placeBeside", () => {
  const screen = { x: 0, y: 25, width: 1600, height: 975 }

  it("opens a little lower and to the right", () => {
    expect(placeBeside({ x: 40, y: 60, width: 1200, height: 800 }, screen)).toEqual({
      x: 68,
      y: 88,
      width: 1200,
      height: 800,
    })
  })

  it("stays on the screen", () => {
    expect(placeBeside({ x: 390, y: 180, width: 1200, height: 800 }, screen)).toEqual({
      x: 0,
      y: 25,
      width: 1200,
      height: 800,
    })
    // A window that fills the screen, or comes from a larger one.
    expect(placeBeside({ x: 0, y: 25, width: 2400, height: 1400 }, screen)).toEqual(screen)
  })
})
