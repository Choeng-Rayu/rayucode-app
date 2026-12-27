/** What keeps Windows from starting a program: Smart App Control, or something else such as an antivirus or a rule of a company. */
export type WindowsBlock = "smart-app-control" | "other"

/** "restart": Smart App Control is off now, but Windows still blocks the engine. */
export type EngineBlock = WindowsBlock | "restart"

/** The page of Windows Security that has the switch of Smart App Control. */
export const WINDOWS_SECURITY_URL = "windowsdefender://appbrowser"
