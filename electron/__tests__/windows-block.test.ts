/** @vitest-environment node */

import { afterEach, describe, expect, it, vi } from "vitest"

import {
  didWindowsRefuse,
  EngineBlockedError,
  EngineBlockWatch,
  explainStartError,
  isSmartAppControlOn,
} from "../shared/windows-block.js"

const error = (message: string, more: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), more)

/** What `reg query` prints for a value of Smart App Control. */
const registry = (value: string) => async () =>
  `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy\r\n    VerifiedAndReputablePolicyState    REG_DWORD    ${value}\r\n\r\n`

describe("a program that Windows refuses to start", () => {
  it.each([
    ["Node, which has no name for it", error("spawn UNKNOWN", { code: "UNKNOWN", errno: -4094, syscall: "spawn" })],
    ["Node, with the path of the program", error("spawn C:\\rayu.exe UNKNOWN", { code: "UNKNOWN", errno: -4094, syscall: "spawn C:\\rayu.exe" })],
    ["PowerShell", error("Program 'rayu.exe' failed to run: An Application Control policy has blocked this file")],
    ["the number of Windows, in any language", error("localized", { errno: 4551 })],
    ["an error around it", error("Failed to start Rayu", { cause: error("spawn UNKNOWN", { code: "UNKNOWN", syscall: "spawn" }) })],
  ])("is recognized from %s", (_from, reason) => {
    expect(didWindowsRefuse(reason)).toBe(true)
  })

  it.each([
    error("spawn rayu.exe ENOENT", { code: "ENOENT", syscall: "spawn rayu.exe" }),
    error("read UNKNOWN", { code: "UNKNOWN", syscall: "read" }),
    error("Rayu api-bridge exited before socket became ready (code=1)"),
    undefined,
  ])("is not mixed up with %s", (reason) => {
    expect(didWindowsRefuse(reason)).toBe(false)
  })
})

describe("explainStartError", () => {
  const refused = error("spawn UNKNOWN", { code: "UNKNOWN", errno: -4094, syscall: "spawn" })

  it.each([
    ["0x1", "smart-app-control"],
    ["0x0", "other"],
    ["0x2", "other"],
  ])("asks Windows whether Smart App Control is on: %s is %s", async (value, block) => {
    const explained = await explainStartError(refused, { platform: "win32", runProgram: registry(value) })
    expect(explained).toBeInstanceOf(EngineBlockedError)
    expect(explained).toMatchObject({ block, cause: refused })
  })

  it("leaves other errors and other systems alone", async () => {
    const missing = error("spawn rayu.exe ENOENT", { code: "ENOENT" })
    expect(await explainStartError(missing, { platform: "win32", runProgram: registry("0x1") })).toBe(missing)
    expect(await explainStartError(refused, { platform: "darwin" })).toBe(refused)
  })

  it("does not take the rest of the line for the value", async () => {
    expect(await isSmartAppControlOn(registry("0x10"))).toBe(false)
    expect(await isSmartAppControlOn(async () => "")).toBe(false)
  })
})

describe("EngineBlockWatch", () => {
  afterEach(() => vi.useRealTimers())

  it("starts again by itself as soon as Smart App Control is off, once", async () => {
    vi.useFakeTimers()
    let isOn = true
    const startAgain = vi.fn()
    const watch = new EngineBlockWatch(startAgain, async () => isOn)
    watch.blockedBy("smart-app-control")
    expect(watch.current).toBe("smart-app-control")

    await vi.advanceTimersByTimeAsync(9_000)
    expect(startAgain).not.toHaveBeenCalled()
    isOn = false
    await vi.advanceTimersByTimeAsync(9_000)
    expect(startAgain).toHaveBeenCalledTimes(1)

    // Windows can go on blocking until it is restarted.
    watch.blockedBy("other")
    expect(watch.current).toBe("restart")
  })

  it("does not wait for a switch when something else blocks the engine", async () => {
    vi.useFakeTimers()
    const startAgain = vi.fn()
    const watch = new EngineBlockWatch(startAgain, async () => false)
    watch.blockedBy("other")
    await vi.advanceTimersByTimeAsync(9_000)
    expect(watch.current).toBe("other")
    expect(startAgain).not.toHaveBeenCalled()
  })

  it("stops waiting when the engine runs", async () => {
    vi.useFakeTimers()
    const startAgain = vi.fn()
    const watch = new EngineBlockWatch(startAgain, async () => false)
    watch.blockedBy("smart-app-control")
    watch.clear()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(watch.current).toBeUndefined()
    expect(startAgain).not.toHaveBeenCalled()
  })
})
