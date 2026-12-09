import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  RayuDesktopUpdater,
  detectInstallTarget,
  isVersionNewer,
  type DesktopUpdateState,
} from "../update-bridge"

describe("update-bridge semver & platform detection", () => {
  it("compares stable and prerelease SemVer strings accurately", () => {
    expect(isVersionNewer("v0.1.0", "0.1.0-preview.5")).toBe(true)
    expect(isVersionNewer("v0.1.0-preview.10", "0.1.0-preview.9")).toBe(true)
    expect(isVersionNewer("v0.2.0", "v0.1.9")).toBe(true)
    expect(isVersionNewer("0.1.0-preview.6", "0.1.0")).toBe(false)
    expect(isVersionNewer("v0.1.0-preview.5", "0.1.0-preview.5")).toBe(false)
  })

  it("detects install modes across macOS, Linux, Windows, and dev", () => {
    expect(
      detectInstallTarget({
        platform: "linux",
        arch: "x64",
        isPackaged: false,
        execPath: "/repo/node_modules/.bin/electron",
      }).installMode
    ).toBe("dev")

    const macWritable = detectInstallTarget({
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      execPath: "/Applications/RayuCode.app/Contents/MacOS/RayuCode",
      isWritable: (p) => p === "/Applications",
    })
    expect(macWritable.installMode).toBe("mac-app")
    expect(macWritable.canSelfInstall).toBe(true)
    expect(macWritable.assetPattern?.test("RayuCode-0.2.0-mac-arm64.zip")).toBe(
      true
    )

    const macReadOnly = detectInstallTarget({
      platform: "darwin",
      arch: "x64",
      isPackaged: true,
      execPath: "/Volumes/RayuCode/RayuCode.app/Contents/MacOS/RayuCode",
      isWritable: () => true,
    })
    expect(macReadOnly.canSelfInstall).toBe(false)

    const appImage = detectInstallTarget({
      platform: "linux",
      arch: "x64",
      isPackaged: true,
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: "/home/u/.local/share/rayucode/RayuCode.AppImage",
      isWritable: () => true,
    })
    expect(appImage.installMode).toBe("linux-appimage")
    expect(appImage.canSelfInstall).toBe(true)
    expect(
      appImage.assetPattern?.test("RayuCode-0.2.0-linux-x86_64.AppImage")
    ).toBe(true)

    const targz = detectInstallTarget({
      platform: "linux",
      arch: "arm64",
      isPackaged: true,
      execPath: "/home/u/.local/share/rayucode/app/rayucode",
      pathExists: () => true,
      isWritable: () => true,
    })
    expect(targz.installMode).toBe("linux-targz")
    expect(targz.canSelfInstall).toBe(true)
    expect(targz.assetPattern?.test("RayuCode-0.2.0-linux-arm64.tar.gz")).toBe(
      true
    )

    const deb = detectInstallTarget({
      platform: "linux",
      arch: "x64",
      isPackaged: true,
      execPath: "/opt/RayuCode/rayucode",
      preferRpm: false,
      isWritable: () => false,
    })
    expect(deb.installMode).toBe("linux-deb")
    expect(deb.canSelfInstall).toBe(false)

    const rpm = detectInstallTarget({
      platform: "linux",
      arch: "arm64",
      isPackaged: true,
      execPath: "/opt/RayuCode/rayucode",
      preferRpm: true,
      isWritable: () => false,
    })
    expect(rpm.installMode).toBe("linux-rpm")
    expect(rpm.assetPattern?.test("RayuCode-0.2.0-linux-aarch64.rpm")).toBe(
      true
    )

    const winNsis = detectInstallTarget({
      platform: "win32",
      arch: "x64",
      isPackaged: true,
      execPath: "C:\\Users\\u\\AppData\\Local\\Programs\\RayuCode\\RayuCode.exe",
      pathExists: (p) => p.endsWith("Uninstall RayuCode.exe"),
      isWritable: () => true,
    })
    expect(winNsis.installMode).toBe("win-nsis")
    expect(winNsis.canSelfInstall).toBe(true)
    expect(winNsis.assetPattern?.test("RayuCode-0.2.0-win-x64-setup.exe")).toBe(
      true
    )

    const winPortable = detectInstallTarget({
      platform: "win32",
      arch: "arm64",
      isPackaged: true,
      execPath: "C:\\Tools\\RayuCode\\RayuCode.exe",
      pathExists: () => false,
      isWritable: () => true,
    })
    expect(winPortable.installMode).toBe("win-portable")
    expect(winPortable.canSelfInstall).toBe(true)
    expect(winPortable.assetPattern?.test("RayuCode-0.2.0-win-arm64.zip")).toBe(
      true
    )

    const winStore = detectInstallTarget({
      platform: "win32",
      arch: "x64",
      isPackaged: true,
      windowsStore: true,
      execPath: "C:\\Program Files\\WindowsApps\\Rayu.RayuCode\\RayuCode.exe",
    })
    expect(winStore.installMode).toBe("win-store")
    expect(winStore.canSelfInstall).toBe(false)
  })
})

describe("RayuDesktopUpdater check, SHA-256 download & install flow", () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-updater-test-"))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("falls back from /latest 404 to preview releases, verifies SHA-256, and triggers atomic install", async () => {
    const assetName = "RayuCode-0.2.0-linux-x86_64.AppImage"
    const payload = Buffer.from("#!/bin/sh\necho rayucode-v0.2.0\n", "utf8")
    const expectedSha = crypto
      .createHash("sha256")
      .update(payload)
      .digest("hex")
    const sumsText = `${expectedSha}  ${assetName}\n`

    let now = 1_700_000_000_000
    let fetchCount = 0
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      fetchCount += 1
      if (url.endsWith("/releases/latest")) {
        return new Response("Not Found", { status: 404 })
      }
      if (url.includes("/releases?per_page=20")) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v0.2.0-preview.1",
              draft: false,
              prerelease: true,
              html_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/tag/v0.2.0-preview.1",
              body: "# Release\nFixes & improvements",
              assets: [
                {
                  name: assetName,
                  size: payload.length,
                  browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0-preview.1/${assetName}`,
                },
                {
                  name: "SHA256SUMS",
                  browser_download_url:
                    "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0-preview.1/SHA256SUMS",
                },
              ],
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith(assetName)) {
        return new Response(payload, {
          status: 200,
          headers: { "content-length": String(payload.length) },
        })
      }
      if (url.endsWith("SHA256SUMS")) {
        return new Response(sumsText, { status: 200 })
      }
      return new Response("Not Found", { status: 404 })
    })

    const spawnMock = vi.fn()
    const quitMock = vi.fn()
    const states: DesktopUpdateState[] = []

    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.0-preview.5",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: path.join(tmpDir, "RayuCode.AppImage"),
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      nowFn: () => now,
      spawnUpdater: spawnMock,
      onQuitForUpdate: quitMock,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })
    updater.on("state-changed", (s) => states.push(s))

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => {
      expect(updater.getState().status).toBe("ready")
    })

    const ready = updater.getState()
    expect(ready.latestVersion).toBe("v0.2.0-preview.1")
    expect(ready.downloadedPath).toBeTruthy()
    expect(fs.existsSync(ready.downloadedPath!)).toBe(true)

    // 30-minute auto-check throttle skips network request
    const countBeforeThrottle = fetchCount
    now += 60_000
    await updater.checkForUpdates({ force: false })
    expect(fetchCount).toBe(countBeforeThrottle)

    // Install spawns post-exit updater and quits app
    const installing = updater.installUpdate({ relaunch: true })
    expect(installing.status).toBe("installing")
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(quitMock).toHaveBeenCalledTimes(1)
    updater.dispose()
  })

  it("aborts and deletes partial download on SHA-256 checksum mismatch", async () => {
    const assetName = "RayuCode-0.2.0-win-x64-setup.exe"
    const payload = Buffer.from("tampered-installer-bytes", "utf8")
    const fakeExpectedSha = "0".repeat(64)

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.includes("/releases?per_page=20")) {
        return new Response(
          JSON.stringify([
            {
              tag_name: "v0.2.0-preview.1",
              draft: false,
              assets: [
                {
                  name: assetName,
                  size: payload.length,
                  browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0-preview.1/${assetName}`,
                },
                {
                  name: "SHA256SUMS",
                  browser_download_url:
                    "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0-preview.1/SHA256SUMS",
                },
              ],
            },
          ]),
          { status: 200 }
        )
      }
      if (url.endsWith(assetName)) {
        return new Response(payload, { status: 200 })
      }
      if (url.endsWith("SHA256SUMS")) {
        return new Response(`${fakeExpectedSha}  ${assetName}\n`, { status: 200 })
      }
      return new Response("Not Found", { status: 404 })
    })

    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.0-preview.5",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      execPath: "C:\\RayuCode\\RayuCode.exe",
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      readPreferences: () => ({ autoUpdateEnabled: false, updateChannel: "preview" }),
      writePreferences: () => {},
      pathExists: (p) => p.endsWith("Uninstall RayuCode.exe"),
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    expect(updater.getState().status).toBe("available")

    const afterDownload = await updater.downloadUpdate()
    expect(afterDownload.status).toBe("error")
    expect(afterDownload.error).toMatch(/SHA-256 verification failed/i)
    const partPath = path.join(
      tmpDir,
      "updates",
      "v0.2.0-preview.1",
      `${assetName}.part`
    )
    expect(fs.existsSync(partPath)).toBe(false)
    updater.dispose()
  })

  it("handles HTTP 403 GitHub API rate-limit backoff gracefully", async () => {
    const now = 1_700_000_000_000
    const mockFetch = vi.fn(async () => {
      return new Response("rate limit exceeded", {
        status: 403,
        headers: { "x-ratelimit-reset": String(Math.floor(now / 1000) + 600) },
      })
    })

    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.0-preview.5",
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      execPath: "/Applications/RayuCode.app/Contents/MacOS/RayuCode",
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      nowFn: () => now,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "preview" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    const res = await updater.checkForUpdates({ force: true })
    expect(res.status).toBe("error")
    expect(res.error).toMatch(/rate limit/i)

    const callsAfterFirst = mockFetch.mock.calls.length
    await updater.checkForUpdates({ force: false })
    expect(mockFetch.mock.calls.length).toBe(callsAfterFirst)
    updater.dispose()
  })

  it("falls back to zero-quota github.com redirect + SHA256SUMS when api.github.com is rate-limited", async () => {
    const assetName = "RayuCode-0.1.2-win-x64-setup.exe"
    const payload = Buffer.from("MZ-fake-nsis-installer-v0.1.2", "utf8")
    const expectedSha = crypto
      .createHash("sha256")
      .update(payload)
      .digest("hex")
    const sumsText = `${expectedSha}  ${assetName}\n`

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith("https://api.github.com/")) {
        return new Response("rate limit exceeded", { status: 403 })
      }
      if (url === "https://github.com/Choeng-Rayu/rayucode-app/releases/latest") {
        const res = new Response("", { status: 200 })
        Object.defineProperty(res, "url", {
          value: "https://github.com/Choeng-Rayu/rayucode-app/releases/tag/v0.1.2",
        })
        return res
      }
      if (url.endsWith("/releases/download/v0.1.2/SHA256SUMS")) {
        return new Response(sumsText, { status: 200 })
      }
      if (url.endsWith(`/releases/download/v0.1.2/${assetName}`)) {
        return new Response(payload, {
          status: 200,
          headers: { "content-length": String(payload.length) },
        })
      }
      return new Response("Not Found", { status: 404 })
    })

    const spawnMock = vi.fn()
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.1",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Users\\u\\AppData\\Local\\Programs\\RayuCode\\RayuCode.exe",
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: spawnMock,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: (p) => p.endsWith("Uninstall RayuCode.exe"),
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => {
      expect(updater.getState().status).toBe("ready")
    })

    expect(updater.getState().latestVersion).toBe("v0.1.2")
    expect(updater.willApplyUpdateOnQuit()).toBe(true)
    // Verify win-nsis is eligible to auto-apply on quit
    expect(updater.applyReadyUpdateOnQuitIfEligible()).toBe(true)
    expect(spawnMock).toHaveBeenCalledTimes(1)

    const [spawnCmd, spawnArgs] = spawnMock.mock.calls[0] as [string, string[]]
    expect(spawnCmd).toBe("powershell.exe")
    expect(spawnArgs).toContain("-TargetDir")
    expect(spawnArgs).toContain("C:\\Users\\u\\AppData\\Local\\Programs\\RayuCode")
    expect(spawnArgs).toContain("-LogPath")
    const psScriptPath = spawnArgs[spawnArgs.indexOf("-File") + 1]
    const psScript = fs.readFileSync(psScriptPath, "utf8")
    expect(psScript).toContain("Stop-RayuTargetProcesses")
    expect(psScript).toContain("Unblock-File")
    expect(psScript).toContain('"/S /D=$cleanTarget"')
    expect(psScript).toContain("$proc.Handle")
    expect(psScript).toContain("$proc.WaitForExit()")
    expect(psScript).not.toContain("-Wait -PassThru")
    expect(psScript).toContain("Write-UpdateLog")
    updater.dispose()
  })
})
