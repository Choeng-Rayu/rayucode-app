import { describe, expect, it } from "vitest"

import type { DaemonStatus, DesktopUpdateState } from "@/lib/ipc-client"
import { nextStep } from "@/lib/upkeep"

const daemon = (more: Partial<DaemonStatus> = {}): DaemonStatus => ({
  connected: true,
  reconnecting: false,
  socketPath: "",
  version: "rayu/3.0.138",
  latencyMs: 1,
  engineSource: "managed",
  ...more,
})
const app = (more: Partial<DesktopUpdateState> = {}): DesktopUpdateState => ({
  status: "up-to-date",
  currentVersion: "0.1.55",
  channel: "stable",
  autoUpdateEnabled: true,
  installMode: "win-nsis",
  canSelfInstall: true,
  ...more,
})
const offline = { connected: false } as const

describe("nextStep", () => {
  it.each([
    ["all is well", daemon(), app(), "check", "Check for updates"],
    ["nothing is known yet", null, null, "check", "Check for updates"],
    ["the engine is off", daemon(offline), app(), "start-engine", "Start engine"],
    ["there is no engine", daemon({ ...offline, engineSource: undefined }), app(), "start-engine", "Install engine"],
    ["Windows blocks the engine", daemon({ ...offline, blockedBy: "smart-app-control" }), app(), "explain-block", "Show what to do"],
    ["an update is ready", daemon(), app({ status: "ready", latestVersion: "0.1.56" }), "restart-app", "Restart to update"],
    ["an update is ready and the engine is off", daemon(offline), app({ status: "ready" }), "restart-app", "Restart to update"],
    ["there is an update to get", daemon(), app({ status: "available", latestVersion: "0.1.56" }), "get-app", "Get version 0.1.56"],
    ["the Microsoft Store does the updates", daemon(), app({ installMode: "win-store", canSelfInstall: false }), "get-app", "Update in Microsoft Store"],
    ["an update that the user installs", daemon(), app({ status: "ready", canSelfInstall: false }), "check", "Check for updates"],
    ["the app is downloading", daemon(), app({ status: "downloading", progressPct: 41.6 }), "wait", "Downloading update 42%"],
    ["the engine is downloading", daemon({ ...offline, engineUpdate: { state: "downloading", percent: 7 } }), app(), "wait", "Downloading engine 7%"],
    ["the engine starts", daemon({ ...offline, engineUpdate: { state: "restarting" } }), app(), "wait", "Starting engine..."],
  ] as const)("when %s", (_when, engine, updater, does, label) => {
    expect(nextStep(engine, updater)).toEqual({ does, label })
  })
})
