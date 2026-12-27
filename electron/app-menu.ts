import type { MenuItemConstructorOptions } from "electron"

export interface AppMenuActions {
  newTab: () => void
  newWindow: () => void
  /** Closes the tab, or the window when it has only one. */
  closeTab: () => void
  closeWindow: () => void
  nextTab: () => void
  previousTab: () => void
  checkForUpdates: () => void
}

const SEPARATOR: MenuItemConstructorOptions = { type: "separator" }

/**
 * The keys for tabs and windows are here and not in the page, so that they also
 * work while a web page in the in-app browser has the focus. A page that uses
 * such a key itself, like Ctrl+W in the terminal, gets it first.
 */
export function appMenuTemplate(
  actions: AppMenuActions,
  mac: boolean
): MenuItemConstructorOptions[] {
  const updates = { label: "Check for Updates...", click: actions.checkForUpdates }
  const open: MenuItemConstructorOptions[] = [
    { label: "New tab", accelerator: "CmdOrCtrl+T", click: actions.newTab },
    { label: "New window", accelerator: "Shift+CmdOrCtrl+N", click: actions.newWindow },
  ]
  const close: MenuItemConstructorOptions[] = [
    { label: "Close tab", accelerator: "CmdOrCtrl+W", click: actions.closeTab },
    { label: "Close window", accelerator: "Shift+CmdOrCtrl+W", click: actions.closeWindow },
  ]
  const windowMenu: MenuItemConstructorOptions = {
    role: "windowMenu",
    submenu: [
      { role: "minimize" },
      { role: "zoom" },
      SEPARATOR,
      { label: "Next tab", accelerator: "Ctrl+Tab", click: actions.nextTab },
      { label: "Previous tab", accelerator: "Ctrl+Shift+Tab", click: actions.previousTab },
      ...(mac ? [SEPARATOR, { role: "front" as const }] : []),
    ],
  }

  if (mac) {
    return [
      {
        label: "RayuCode",
        submenu: [
          { role: "about", label: "About RayuCode" },
          updates,
          SEPARATOR,
          { role: "services" },
          SEPARATOR,
          { role: "hide", label: "Hide RayuCode" },
          { role: "hideOthers" },
          { role: "unhide" },
          SEPARATOR,
          { role: "quit", label: "Quit RayuCode" },
        ],
      },
      { label: "File", submenu: [...open, SEPARATOR, ...close] },
      { role: "editMenu" },
      { role: "viewMenu" },
      windowMenu,
    ]
  }
  return [
    {
      label: "File",
      submenu: [
        ...open,
        SEPARATOR,
        ...close,
        SEPARATOR,
        updates,
        SEPARATOR,
        { role: "quit", label: "Exit" },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    windowMenu,
  ]
}
