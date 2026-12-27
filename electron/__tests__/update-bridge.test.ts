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

  it("shows the updates of the Microsoft Store when the app came from there", async () => {
    const fetchFn = vi.fn()
    const openStore = vi.fn()
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.55",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      windowsStore: true,
      execPath: "C:\\Program Files\\WindowsApps\\Rayu.RayuCode\\RayuCode.exe",
      configDir: tmpDir,
      fetchFn,
      openStore,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
    })
    const state = await updater.downloadUpdate()
    expect(state.status).toBe("idle")
    expect(openStore).toHaveBeenCalledTimes(1)
    expect(fetchFn).not.toHaveBeenCalled()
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
    const quitForUpdate = vi.fn()
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.1",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Users\\u\\AppData\\Local\\Programs\\RayuCode\\RayuCode.exe",
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: spawnMock,
      onQuitForUpdate: quitForUpdate,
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

    // A restart quits first and installs nothing yet, as the user may still stay.
    updater.restartToUpdate()
    updater.restartToUpdate()
    expect(quitForUpdate).toHaveBeenCalledTimes(1)
    expect(updater.isRestartRequested).toBe(true)
    expect(spawnMock).not.toHaveBeenCalled()
    updater.cancelRestart()
    expect(updater.isRestartRequested).toBe(false)
    expect(updater.getState().status).toBe("ready")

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

  it("linux-appimage apply-update.sh passes --appimage-extract-and-run when libfuse.so.2 is absent, scrubs stale AppImage env, waits for SingletonLock, and actually relaunches", async () => {
    const assetName = "RayuCode-0.2.0-linux-x86_64.AppImage"
    const launchMarker = path.join(tmpDir, "relaunched.txt")
    // Real executable stub standing in for the updated AppImage
    const payload = Buffer.from(
      `#!/usr/bin/env bash
printf 'ARGS=%s\\nAPPDIR=%s\\nAPPIMAGE=%s\\nARGV0=%s\\nOWD=%s\\nLD_LIBRARY_PATH=%s\\n' "$*" "\${APPDIR:-}" "\${APPIMAGE:-}" "\${ARGV0:-}" "\${OWD:-}" "\${LD_LIBRARY_PATH:-}" > ${JSON.stringify(launchMarker)}
`,
      "utf8"
    )
    const expectedSha = crypto.createHash("sha256").update(payload).digest("hex")
    const targetAppImage = path.join(tmpDir, "RayuCode.AppImage")
    fs.writeFileSync(targetAppImage, "#!/bin/sh\necho old\n", { mode: 0o755 })
    const userDataDir = path.join(tmpDir, "userData")
    fs.mkdirSync(userDataDir, { recursive: true })
    const singletonLock = path.join(userDataDir, "SingletonLock")
    fs.writeFileSync(singletonLock, "stale-lock")

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.2.0",
            draft: false,
            assets: [
              {
                name: assetName,
                size: payload.length,
                browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/${assetName}`,
              },
              {
                name: "SHA256SUMS",
                browser_download_url:
                  "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/SHA256SUMS",
              },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith(assetName)) {
        return new Response(payload, { status: 200 })
      }
      if (url.endsWith("SHA256SUMS")) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 })
      }
      return new Response("Not Found", { status: 404 })
    })

    const spawnMock = vi.fn()
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: targetAppImage,
      userDataDir,
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: spawnMock,
      onQuitForUpdate: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => {
      expect(updater.getState().status).toBe("ready")
    })

    updater.installUpdate({ relaunch: true })
    expect(spawnMock).toHaveBeenCalledTimes(1)
    const [cmd, args] = spawnMock.mock.calls[0] as [string, string[]]
    expect(cmd).toBe("/bin/bash")
    const scriptPath = args[0]
    const script = fs.readFileSync(scriptPath, "utf8")
    expect(script).toContain("--appimage-extract-and-run")
    expect(script).toContain("libfuse\\.so\\.2")
    expect(script).toContain("SingletonLock")
    expect(script).toContain("log_msg")
    expect(args.some((a) => a.endsWith("last-update.log"))).toBe(true)

    if (process.platform === "linux") {
      const { spawn } = await import("node:child_process")
      const fakeBinDir = path.join(tmpDir, "fake-bin")
      fs.mkdirSync(fakeBinDir, { recursive: true })
      // Fake ldconfig reporting only libfuse3 (like Ubuntu 24.04 / 26.04)
      fs.writeFileSync(
        path.join(fakeBinDir, "ldconfig"),
        "#!/bin/sh\necho 'libfuse3.so.4 (libc6,x86-64) => /usr/lib/x86_64-linux-gnu/libfuse3.so.4'\n",
        { mode: 0o755 }
      )
      // Remove SingletonLock shortly after script starts to verify wait-for-unlock
      setTimeout(() => {
        try {
          fs.rmSync(singletonLock, { force: true })
        } catch {
          // ignore
        }
      }, 300)

      // Pass a non-existent PID so PARENT_PID loop breaks immediately
      const runArgs = [args[0], "99999999", ...args.slice(2)]
      const staleAppDir = "/tmp/appimage_extracted_stale_old"
      const child = spawn("/bin/bash", runArgs, {
        env: {
          ...process.env,
          PATH: `${staleAppDir}:${fakeBinDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          APPDIR: staleAppDir,
          APPIMAGE: targetAppImage,
          ARGV0: targetAppImage,
          OWD: "/tmp",
          LD_LIBRARY_PATH: `${staleAppDir}/usr/lib:/custom/keep`,
        },
      })
      await new Promise<void>((resolve, reject) => {
        child.on("error", reject)
        child.on("exit", (code) => {
          if (code === 0) resolve()
          else reject(new Error(`apply-update.sh exited with code ${code}`))
        })
      })

      await vi.waitFor(() => {
        expect(fs.existsSync(launchMarker)).toBe(true)
      })
      const recorded = fs.readFileSync(launchMarker, "utf8")
      expect(recorded).toContain("ARGS=--appimage-extract-and-run")
      expect(recorded).toContain("APPDIR=\n")
      expect(recorded).toContain("APPIMAGE=\n")
      expect(recorded).toContain("ARGV0=\n")
      expect(recorded).toContain("OWD=\n")
      expect(recorded).not.toContain(staleAppDir)
      expect(recorded).toContain("LD_LIBRARY_PATH=/custom/keep")
      expect(fs.existsSync(path.join(tmpDir, "updates", "last-update.log"))).toBe(true)
    }

    updater.dispose()
  })

  it("linux-targz, mac-app, and win-nsis post-exit scripts include reliable relaunch guards and update logs", async () => {
    const makeReleaseFetch = (assetName: string, payload: Buffer) => {
      const expectedSha = crypto.createHash("sha256").update(payload).digest("hex")
      return vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/releases/latest")) {
          return new Response(
            JSON.stringify({
              tag_name: "v0.2.0",
              draft: false,
              assets: [
                {
                  name: assetName,
                  size: payload.length,
                  browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/${assetName}`,
                },
                {
                  name: "SHA256SUMS",
                  browser_download_url:
                    "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/SHA256SUMS",
                },
              ],
            }),
            { status: 200 }
          )
        }
        if (url.endsWith(assetName)) return new Response(payload, { status: 200 })
        if (url.endsWith("SHA256SUMS")) return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 })
        return new Response("Not Found", { status: 404 })
      }) as unknown as typeof fetch
    }

    // 1. linux-targz
    const targzSpawn = vi.fn()
    const targzDir = path.join(tmpDir, "targz-cfg")
    const targzUpdater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/home/u/.local/share/rayucode/app/rayucode",
      userDataDir: "/home/u/.config/RayuCode",
      configDir: targzDir,
      fetchFn: makeReleaseFetch("RayuCode-0.2.0-linux-x64.tar.gz", Buffer.from("fake-targz")),
      spawnUpdater: targzSpawn,
      onQuitForUpdate: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: () => true,
      isWritable: () => true,
    })
    await targzUpdater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(targzUpdater.getState().status).toBe("ready"))
    targzUpdater.installUpdate({ relaunch: true })
    const targzArgs = targzSpawn.mock.calls[0][1] as string[]
    const targzScript = fs.readFileSync(targzArgs[0], "utf8")
    expect(targzScript).toContain("unshare -Ur true")
    expect(targzScript).toContain("--no-sandbox")
    expect(targzScript).toContain("SingletonLock")
    expect(targzScript).toContain("log_msg")
    expect(targzArgs.some((a) => a.endsWith("last-update.log"))).toBe(true)
    targzUpdater.dispose()

    // 2. mac-app
    const macSpawn = vi.fn()
    const macDir = path.join(tmpDir, "mac-cfg")
    const macUpdater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      execPath: "/Applications/RayuCode.app/Contents/MacOS/RayuCode",
      userDataDir: "/Users/u/Library/Application Support/RayuCode",
      configDir: macDir,
      fetchFn: makeReleaseFetch("RayuCode-0.2.0-mac-arm64.zip", Buffer.from("fake-maczip")),
      spawnUpdater: macSpawn,
      onQuitForUpdate: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })
    await macUpdater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(macUpdater.getState().status).toBe("ready"))
    macUpdater.installUpdate({ relaunch: true })
    const macArgs = macSpawn.mock.calls[0][1] as string[]
    const macScript = fs.readFileSync(macArgs[0], "utf8")
    expect(macScript).toContain('open -n "$TARGET_APP"')
    expect(macScript).toContain("SingletonLock")
    expect(macScript).toContain("log_msg")
    expect(macArgs.some((a) => a.endsWith("last-update.log"))).toBe(true)
    macUpdater.dispose()

    // 3. win-nsis
    const winSpawn = vi.fn()
    const winDir = path.join(tmpDir, "win-cfg")
    const winUpdater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      execPath: "C:\\Users\\u\\AppData\\Local\\Programs\\RayuCode\\RayuCode.exe",
      configDir: winDir,
      fetchFn: makeReleaseFetch("RayuCode-0.2.0-win-x64-setup.exe", Buffer.from("fake-nsis")),
      spawnUpdater: winSpawn,
      onQuitForUpdate: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: (p) => p.endsWith("Uninstall RayuCode.exe"),
      isWritable: () => true,
    })
    await winUpdater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(winUpdater.getState().status).toBe("ready"))
    winUpdater.installUpdate({ relaunch: true })
    const winArgs = winSpawn.mock.calls[0][1] as string[]
    const winScript = fs.readFileSync(winArgs[winArgs.indexOf("-File") + 1], "utf8")
    expect(winScript).toContain("ELECTRON_RUN_AS_NODE")
    expect(winScript).toContain("-WorkingDirectory")
    expect(winScript).toContain("Relaunching")
    winUpdater.dispose()
  })

  it("win-nsis uses tiny app.asar zstd delta and swaps resources/app.asar in-place without running NSIS uninstaller", async () => {
    const { execFileSync } = await import("node:child_process")
    // @ts-expect-error ESM release helper script has no .d.ts declaration
    const { buildDesktopDeltas } = await import("../../scripts/build-desktop-deltas.mjs")

    const prevDir = path.join(tmpDir, "prev")
    const stagingDir = path.join(tmpDir, "staging")
    const installDir = path.join(tmpDir, "installed-win")
    const resourcesDir = path.join(installDir, "resources")
    fs.mkdirSync(prevDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })
    fs.mkdirSync(resourcesDir, { recursive: true })

    const sharedExe = crypto.randomBytes(512 * 1024)
    const prevAsar = Buffer.concat([Buffer.from("ASAR-v0.1.17-"), crypto.randomBytes(512 * 1024)])
    const newAsar = Buffer.from(prevAsar)
    Buffer.from("ASAR-v0.1.18-").copy(newAsar, 0)

    fs.writeFileSync(path.join(installDir, "RayuCode.exe"), sharedExe)
    fs.writeFileSync(path.join(installDir, "Uninstall RayuCode.exe"), "uninstaller")
    fs.writeFileSync(path.join(resourcesDir, "app.asar"), prevAsar)

    // Create real prev & new win-x64.zip so buildDesktopDeltas generates real manifest + delta
    const mkZip = (outZip: string, asarBuf: Buffer) => {
      const work = fs.mkdtempSync(path.join(tmpDir, "z-"))
      fs.mkdirSync(path.join(work, "resources"), { recursive: true })
      fs.writeFileSync(path.join(work, "RayuCode.exe"), sharedExe)
      fs.writeFileSync(path.join(work, "resources", "app.asar"), asarBuf)
      execFileSync("zip", ["-q", "-r", outZip, "."], { cwd: work })
    }
    mkZip(path.join(prevDir, "RayuCode-0.1.17-win-x64.zip"), prevAsar)
    mkZip(path.join(stagingDir, "RayuCode-0.1.18-win-x64.zip"), newAsar)
    fs.writeFileSync(path.join(stagingDir, "RayuCode-0.1.18-win-x64-setup.exe"), Buffer.from("HUGE-FULL-NSIS"))

    await buildDesktopDeltas({
      stagingDir,
      tag: "v0.1.18",
      semver: "0.1.18",
      electronVersion: "45.5.0",
      prevTag: "v0.1.17",
      prevDir,
    })

    const stagingFiles = fs.readdirSync(stagingDir)
    const sumsLines = stagingFiles.map((f) => {
      const h = crypto.createHash("sha256").update(fs.readFileSync(path.join(stagingDir, f))).digest("hex")
      return `${h}  ${f}`
    })
    const sumsText = `${sumsLines.join("\n")}\n`

    const fetchedUrls: string[] = []
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      fetchedUrls.push(url)
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.1.18",
            draft: false,
            assets: [
              ...stagingFiles.map((name) => ({
                name,
                size: fs.statSync(path.join(stagingDir, name)).size,
                browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/${name}`,
              })),
              {
                name: "SHA256SUMS",
                browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/SHA256SUMS",
              },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/SHA256SUMS")) {
        return new Response(sumsText, { status: 200 })
      }
      const baseName = url.split("/").pop() ?? ""
      if (baseName.endsWith("-setup.exe")) {
        return new Response("Full NSIS installer must NOT be fetched when app.asar delta applies", { status: 500 })
      }
      const localPath = path.join(stagingDir, baseName)
      if (fs.existsSync(localPath)) {
        const data = fs.readFileSync(localPath)
        return new Response(data, { status: 200, headers: { "content-length": String(data.length) } })
      }
      return new Response("Not Found", { status: 404 })
    })

    const spawnMock = vi.fn()
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      execPath: path.join(installDir, "RayuCode.exe"),
      resourcesPath: resourcesDir,
      configDir: path.join(tmpDir, "cfg"),
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: spawnMock,
      onQuitForUpdate: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: (p) => fs.existsSync(p) || p.endsWith("Uninstall RayuCode.exe"),
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updater.getState().status).toBe("ready"))

    const state = updater.getState()
    expect(state.updateStrategy).toBe("app-asar-delta")
    expect(fetchedUrls.some((u) => u.endsWith("-setup.exe"))).toBe(false)
    expect(fs.readFileSync(state.downloadedPath!).equals(newAsar)).toBe(true)

    updater.installUpdate({ relaunch: true })
    expect(spawnMock).toHaveBeenCalledTimes(1)
    const psArgs = spawnMock.mock.calls[0][1] as string[]
    const psScript = fs.readFileSync(psArgs[psArgs.indexOf("-File") + 1], "utf8")
    // In-place app.asar swap must NOT run NSIS /S /D= uninstaller/installer
    expect(psScript).not.toContain('"/S /D=$cleanTarget"')
    expect(psScript).toContain("app.asar")
    expect(psScript).toContain("DisplayVersion")
    expect(psScript).toContain("Start-Process -FilePath $launchExe")
    updater.dispose()
  })

  it("win-nsis falls back to full setup.exe when Electron runtime version changes", async () => {
    const manifestObj = {
      schemaVersion: 1,
      tag: "v0.2.0",
      version: "0.2.0",
      electronVersion: "46.0.0",
      appAsarTargets: {
        "win-x64": {
          sha256: "a".repeat(64),
          size: 100,
          zstAsset: "RayuCode-0.2.0-app.asar.zst",
          zstSha256: "b".repeat(64),
          zstSize: 50,
          deltas: [],
        },
      },
      binaryDeltas: [],
      macBundlePatches: {},
    }
    const manifestBuf = Buffer.from(JSON.stringify(manifestObj))
    const fullExe = Buffer.from("MZ-FULL-SETUP-ELECTRON-46")
    const sumsText = [
      `${crypto.createHash("sha256").update(manifestBuf).digest("hex")}  desktop-update-manifest.json`,
      `${crypto.createHash("sha256").update(fullExe).digest("hex")}  RayuCode-0.2.0-win-x64-setup.exe`,
    ].join("\n")

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.2.0",
            draft: false,
            assets: [
              { name: "desktop-update-manifest.json", size: manifestBuf.length, browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/desktop-update-manifest.json" },
              { name: "RayuCode-0.2.0-win-x64-setup.exe", size: fullExe.length, browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/RayuCode-0.2.0-win-x64-setup.exe" },
              { name: "SHA256SUMS", browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/SHA256SUMS" },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("SHA256SUMS")) return new Response(sumsText, { status: 200 })
      if (url.endsWith("desktop-update-manifest.json")) return new Response(manifestBuf, { status: 200 })
      if (url.endsWith("RayuCode-0.2.0-win-x64-setup.exe")) return new Response(fullExe, { status: 200 })
      return new Response("Not Found", { status: 404 })
    })

    const installDir = path.join(tmpDir, "win-e46")
    const resourcesDir = path.join(installDir, "resources")
    fs.mkdirSync(resourcesDir, { recursive: true })
    fs.writeFileSync(path.join(resourcesDir, "app.asar"), "old-asar")

    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      execPath: path.join(installDir, "RayuCode.exe"),
      resourcesPath: resourcesDir,
      configDir: path.join(tmpDir, "cfg-e46"),
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: (p) => fs.existsSync(p) || p.endsWith("Uninstall RayuCode.exe"),
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updater.getState().status).toBe("ready"))
    expect(updater.getState().updateStrategy).toBe("full")
    expect(fs.readFileSync(updater.getState().downloadedPath!).equals(fullExe)).toBe(true)
    updater.dispose()
  })

  it("linux-appimage reconstructs full verified AppImage from small zstd binary delta and falls back cleanly on corrupt delta", async () => {
    // @ts-expect-error ESM release helper script has no .d.ts declaration
    const { buildDesktopDeltas } = await import("../../scripts/build-desktop-deltas.mjs")

    const prevDir = path.join(tmpDir, "prev-ai")
    const stagingDir = path.join(tmpDir, "staging-ai")
    fs.mkdirSync(prevDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })

    const base = crypto.randomBytes(1024 * 1024)
    const next = Buffer.from(base)
    Buffer.from("APPIMAGE-PATCH-0.1.18").copy(next, 200_000)

    const installedAppImage = path.join(tmpDir, "RayuCode.AppImage")
    fs.writeFileSync(installedAppImage, base, { mode: 0o755 })
    fs.writeFileSync(path.join(prevDir, "RayuCode-0.1.17-linux-x86_64.AppImage"), base)
    fs.writeFileSync(path.join(stagingDir, "RayuCode-0.1.18-linux-x86_64.AppImage"), next)

    await buildDesktopDeltas({
      stagingDir,
      tag: "v0.1.18",
      semver: "0.1.18",
      electronVersion: "45.5.0",
      prevTag: "v0.1.17",
      prevDir,
    })

    const stagingFiles = fs.readdirSync(stagingDir)
    const sumsText = stagingFiles
      .map((f) => `${crypto.createHash("sha256").update(fs.readFileSync(path.join(stagingDir, f))).digest("hex")}  ${f}`)
      .join("\n")

    let corruptDelta = false
    const fetchedNames: string[] = []
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.1.18",
            draft: false,
            assets: [
              ...stagingFiles.map((name) => ({
                name,
                size: fs.statSync(path.join(stagingDir, name)).size,
                browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/${name}`,
              })),
              { name: "SHA256SUMS", browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/SHA256SUMS" },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/SHA256SUMS")) return new Response(sumsText, { status: 200 })
      const name = url.split("/").pop() ?? ""
      fetchedNames.push(name)
      if (corruptDelta && name.startsWith("RayuCode-delta-")) {
        return new Response(Buffer.from("CORRUPT-DELTA"), { status: 200 })
      }
      const fp = path.join(stagingDir, name)
      if (fs.existsSync(fp)) {
        const data = fs.readFileSync(fp)
        return new Response(data, { status: 200, headers: { "content-length": String(data.length) } })
      }
      return new Response("Not Found", { status: 404 })
    })

    // 1. Happy path: reconstructs exact AppImage from tiny delta without fetching full AppImage
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: installedAppImage,
      configDir: path.join(tmpDir, "cfg-ai-ok"),
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updater.getState().status).toBe("ready"))
    expect(updater.getState().updateStrategy).toBe("delta")
    expect(fetchedNames).not.toContain("RayuCode-0.1.18-linux-x86_64.AppImage")
    expect(fs.readFileSync(updater.getState().downloadedPath!).equals(next)).toBe(true)
    updater.dispose()

    // 2. Corrupt delta: falls back seamlessly to full AppImage
    corruptDelta = true
    fetchedNames.length = 0
    const updaterFallback = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: installedAppImage,
      configDir: path.join(tmpDir, "cfg-ai-fb"),
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    await updaterFallback.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updaterFallback.getState().status).toBe("ready"))
    expect(updaterFallback.getState().updateStrategy).toBe("full")
    expect(fetchedNames).toContain("RayuCode-0.1.18-linux-x86_64.AppImage")
    expect(fs.readFileSync(updaterFallback.getState().downloadedPath!).equals(next)).toBe(true)
    updaterFallback.dispose()
  })

  it("mac-app applies small bundle-sync patch preserving symlinks, deleting obsolete files, and verifying tree digest without downloading full zip", async () => {
    const { execFileSync } = await import("node:child_process")
    // @ts-expect-error ESM release helper script has no .d.ts declaration
    const { buildDesktopDeltas } = await import("../../scripts/build-desktop-deltas.mjs")

    const prevDir = path.join(tmpDir, "prev-mac")
    const stagingDir = path.join(tmpDir, "staging-mac")
    const installedApp = path.join(tmpDir, "Applications", "RayuCode.app")
    fs.mkdirSync(prevDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })

    const sharedFramework = crypto.randomBytes(1024 * 1024)
    const prevAsar = Buffer.from("MAC-ASAR-0.1.17")
    const newAsar = Buffer.from("MAC-ASAR-0.1.18-UPDATED")
    const deepRel =
      "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/VeryLongDirectoryNameForTestingPosixPaxHeaders/changed.txt"

    const writeAppTree = (root: string, version: string, asar: Buffer, includeObsolete: boolean, deepText: string) => {
      const files: Record<string, Buffer> = {
        "Contents/Info.plist": Buffer.from(`<plist>${version}</plist>`),
        "Contents/MacOS/RayuCode": sharedFramework,
        "Contents/Resources/app.asar": asar,
        [deepRel]: Buffer.from(deepText),
      }
      if (includeObsolete) {
        files["Contents/Resources/obsolete.txt"] = Buffer.from("old-file")
      }
      for (const [rel, buf] of Object.entries(files)) {
        const dest = path.join(root, rel)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, buf)
      }
      fs.chmodSync(path.join(root, "Contents/MacOS/RayuCode"), 0o755)
      fs.symlinkSync("A", path.join(root, "Contents/Frameworks/Electron Framework.framework/Versions/Current"))
    }

    // Installed v0.1.17 RayuCode.app
    writeAppTree(installedApp, "0.1.17", prevAsar, true, "old-deep")

    // Build prev & new mac-arm64.zip
    const packMacZip = (zipPath: string, version: string, asar: Buffer, includeObsolete: boolean, deepText: string) => {
      const work = fs.mkdtempSync(path.join(tmpDir, "maczip-"))
      writeAppTree(path.join(work, "RayuCode.app"), version, asar, includeObsolete, deepText)
      execFileSync("zip", ["-q", "-r", "--symlinks", zipPath, "RayuCode.app"], { cwd: work })
    }
    packMacZip(path.join(prevDir, "RayuCode-0.1.17-mac-arm64.zip"), "0.1.17", prevAsar, true, "old-deep")
    packMacZip(path.join(stagingDir, "RayuCode-0.1.18-mac-arm64.zip"), "0.1.18", newAsar, false, "new-deep")

    await buildDesktopDeltas({
      stagingDir,
      tag: "v0.1.18",
      semver: "0.1.18",
      electronVersion: "45.5.0",
      prevTag: "v0.1.17",
      prevDir,
    })

    const stagingFiles = fs.readdirSync(stagingDir)
    const sumsText = stagingFiles
      .map((f) => `${crypto.createHash("sha256").update(fs.readFileSync(path.join(stagingDir, f))).digest("hex")}  ${f}`)
      .join("\n")

    const fetchedNames: string[] = []
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.1.18",
            draft: false,
            assets: [
              ...stagingFiles.map((name) => ({
                name,
                size: fs.statSync(path.join(stagingDir, name)).size,
                browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/${name}`,
              })),
              { name: "SHA256SUMS", browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/SHA256SUMS" },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/SHA256SUMS")) return new Response(sumsText, { status: 200 })
      const name = url.split("/").pop() ?? ""
      fetchedNames.push(name)
      if (name.endsWith(".zip")) {
        return new Response("Full mac zip must NOT be fetched when bundle patch succeeds", { status: 500 })
      }
      const fp = path.join(stagingDir, name)
      if (fs.existsSync(fp)) {
        const data = fs.readFileSync(fp)
        return new Response(data, { status: 200, headers: { "content-length": String(data.length) } })
      }
      return new Response("Not Found", { status: 404 })
    })

    const spawnMock = vi.fn()
    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      execPath: path.join(installedApp, "Contents", "MacOS", "RayuCode"),
      configDir: path.join(tmpDir, "cfg-mac-patch"),
      fetchFn: mockFetch as unknown as typeof fetch,
      spawnUpdater: spawnMock,
      onQuitForUpdate: vi.fn(),
      verifyMacCodesign: () => true,
      cloneMacBundle: (src, dst) => fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true }),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updater.getState().status).toBe("ready"))

    const ready = updater.getState()
    expect(ready.updateStrategy).toBe("mac-bundle-patch")
    expect(fetchedNames.some((n) => n.endsWith(".zip"))).toBe(false)
    const stagedApp = ready.downloadedPath!
    expect(fs.readFileSync(path.join(stagedApp, "Contents/Resources/app.asar")).equals(newAsar)).toBe(true)
    expect(fs.readFileSync(path.join(stagedApp, deepRel), "utf8")).toBe("new-deep")
    expect(fs.existsSync(path.join(stagedApp, "Contents/Resources/obsolete.txt"))).toBe(false)
    expect(fs.readlinkSync(path.join(stagedApp, "Contents/Frameworks/Electron Framework.framework/Versions/Current"))).toBe("A")

    updater.installUpdate({ relaunch: true })
    const macArgs = spawnMock.mock.calls[0][1] as string[]
    const macScript = fs.readFileSync(macArgs[0], "utf8")
    // Staged directory swap does not need ditto -xk zip extraction
    expect(macScript).not.toContain("ditto -xk")
    expect(macScript).toContain('open -n "$TARGET_APP"')
    updater.dispose()
  })

  it("resumes partial downloads via HTTP Range requests and verifies SHA-256", async () => {
    const assetName = "RayuCode-0.2.0-linux-x86_64.AppImage"
    const fullPayload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", "utf8")
    const expectedSha = crypto.createHash("sha256").update(fullPayload).digest("hex")
    const sumsText = `${expectedSha}  ${assetName}\n`
    const cfgDir = path.join(tmpDir, "cfg-range")
    const versionDir = path.join(cfgDir, "updates", "v0.2.0")
    fs.mkdirSync(versionDir, { recursive: true })
    // Pre-seed the first 10 bytes as an interrupted .part file
    fs.writeFileSync(path.join(versionDir, `${assetName}.part`), fullPayload.subarray(0, 10))

    let sawRangeHeader: string | null = null
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.2.0",
            draft: false,
            assets: [
              { name: assetName, size: fullPayload.length, browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/${assetName}` },
              { name: "SHA256SUMS", browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.2.0/SHA256SUMS" },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("SHA256SUMS")) return new Response(sumsText, { status: 200 })
      if (url.endsWith(assetName)) {
        const headers = new Headers(init?.headers)
        sawRangeHeader = headers.get("range")
        if (sawRangeHeader === "bytes=10-") {
          const rest = fullPayload.subarray(10)
          return new Response(rest, {
            status: 206,
            headers: {
              "content-length": String(rest.length),
              "content-range": `bytes 10-${fullPayload.length - 1}/${fullPayload.length}`,
            },
          })
        }
        return new Response(fullPayload, { status: 200, headers: { "content-length": String(fullPayload.length) } })
      }
      return new Response("Not Found", { status: 404 })
    })

    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.17",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: path.join(tmpDir, "RayuCode.AppImage"),
      configDir: cfgDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    await updater.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updater.getState().status).toBe("ready"))
    expect(sawRangeHeader).toBe("bytes=10-")
    expect(fs.readFileSync(updater.getState().downloadedPath!).equals(fullPayload)).toBe(true)
    updater.dispose()
  })

  it("linux-targz falls back to compressed app.asar.zst when skipping versions, restores staged kind across restarts, and swaps resources/app.asar in-place without wiping install dir", async () => {
    const { execFileSync, spawn } = await import("node:child_process")
    // @ts-expect-error ESM release helper script has no .d.ts declaration
    const { buildDesktopDeltas } = await import("../../scripts/build-desktop-deltas.mjs")

    const stagingDir = path.join(tmpDir, "staging-targz")
    const installDir = path.join(tmpDir, "installed-targz")
    const resourcesDir = path.join(installDir, "resources")
    const userDataDir = path.join(tmpDir, "targz-userdata")
    const launchMarker = path.join(tmpDir, "targz-relaunched.txt")
    fs.mkdirSync(stagingDir, { recursive: true })
    fs.mkdirSync(resourcesDir, { recursive: true })
    fs.mkdirSync(userDataDir, { recursive: true })

    // Executable stub rayucode + sibling file that must NOT be deleted by in-place swap
    const rayucodeBin = path.join(installDir, "rayucode")
    fs.writeFileSync(
      rayucodeBin,
      `#!/usr/bin/env bash\necho "RELAUNCHED_ARGS=$*" > ${JSON.stringify(launchMarker)}\n`,
      { mode: 0o755 }
    )
    const siblingKeep = path.join(installDir, "icudtl.dat")
    fs.writeFileSync(siblingKeep, "unchanged-chromium-data")
    fs.writeFileSync(path.join(resourcesDir, "app.asar"), Buffer.from("OLD-ASAR-FROM-0.1.10"))

    const newAsar = Buffer.concat([Buffer.from("NEW-ASAR-0.1.18-"), crypto.randomBytes(64 * 1024)])
    // Create new linux-x64.tar.gz without prevDir (simulating skipped versions / no delta match)
    const tarWork = fs.mkdtempSync(path.join(tmpDir, "tarwork-"))
    fs.mkdirSync(path.join(tarWork, "RayuCode-0.1.18", "resources"), { recursive: true })
    fs.writeFileSync(path.join(tarWork, "RayuCode-0.1.18", "rayucode"), "full-bin")
    fs.writeFileSync(path.join(tarWork, "RayuCode-0.1.18", "resources", "app.asar"), newAsar)
    execFileSync("tar", [
      "-czf",
      path.join(stagingDir, "RayuCode-0.1.18-linux-x64.tar.gz"),
      "-C",
      tarWork,
      "RayuCode-0.1.18",
    ])

    await buildDesktopDeltas({
      stagingDir,
      tag: "v0.1.18",
      semver: "0.1.18",
      electronVersion: "45.5.0",
    })

    const stagingFiles = fs.readdirSync(stagingDir)
    const sumsText = stagingFiles
      .map((f) => `${crypto.createHash("sha256").update(fs.readFileSync(path.join(stagingDir, f))).digest("hex")}  ${f}`)
      .join("\n")

    const fetchedNames: string[] = []
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/releases/latest")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.1.18",
            draft: false,
            assets: [
              ...stagingFiles.map((name) => ({
                name,
                size: fs.statSync(path.join(stagingDir, name)).size,
                browser_download_url: `https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/${name}`,
              })),
              { name: "SHA256SUMS", browser_download_url: "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v0.1.18/SHA256SUMS" },
            ],
          }),
          { status: 200 }
        )
      }
      if (url.endsWith("/SHA256SUMS")) return new Response(sumsText, { status: 200 })
      const name = url.split("/").pop() ?? ""
      fetchedNames.push(name)
      if (name.endsWith(".tar.gz")) {
        return new Response("Full tar.gz must NOT be fetched when app.asar.zst applies", { status: 500 })
      }
      const fp = path.join(stagingDir, name)
      if (fs.existsSync(fp)) {
        const data = fs.readFileSync(fp)
        return new Response(data, { status: 200, headers: { "content-length": String(data.length) } })
      }
      return new Response("Not Found", { status: 404 })
    })

    const cfgDir = path.join(tmpDir, "cfg-targz-asar")
    const updater1 = new RayuDesktopUpdater({
      appVersion: "0.1.10",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: rayucodeBin,
      resourcesPath: resourcesDir,
      userDataDir,
      configDir: cfgDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: (p) => fs.existsSync(p),
      isWritable: () => true,
    })

    await updater1.checkForUpdates({ force: true })
    await vi.waitFor(() => expect(updater1.getState().status).toBe("ready"))
    expect(updater1.getState().updateStrategy).toBe("app-asar")
    expect(fetchedNames.some((n) => n.endsWith(".tar.gz"))).toBe(false)
    updater1.dispose()

    // Simulate restarting the app BEFORE installing: a fresh updater restores the staged app-asar update
    const spawnMock = vi.fn()
    const updater2 = new RayuDesktopUpdater({
      appVersion: "0.1.10",
      electronVersion: "45.5.0",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: rayucodeBin,
      resourcesPath: resourcesDir,
      userDataDir,
      configDir: cfgDir,
      spawnUpdater: spawnMock,
      onQuitForUpdate: vi.fn(),
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      pathExists: (p) => fs.existsSync(p),
      isWritable: () => true,
    })

    expect(updater2.getState().status).toBe("ready")
    expect(updater2.getState().updateStrategy).toBe("app-asar")
    updater2.installUpdate({ relaunch: true })
    expect(spawnMock).toHaveBeenCalledTimes(1)

    const [cmd, args] = spawnMock.mock.calls[0] as [string, string[]]
    expect(cmd).toBe("/bin/bash")
    const script = fs.readFileSync(args[0], "utf8")
    expect(script).not.toContain("tar -xzf")
    expect(script).toContain("TARGET_ASAR")

    if (process.platform === "linux") {
      const runArgs = [args[0], "99999999", ...args.slice(2)]
      const child = spawn("/bin/bash", runArgs)
      await new Promise<void>((resolve, reject) => {
        child.on("error", reject)
        child.on("exit", (code) =>
          code === 0 ? resolve() : reject(new Error(`in-place script exited ${code}`))
        )
      })
      await vi.waitFor(() => expect(fs.existsSync(launchMarker)).toBe(true))
      // Sibling file untouched, app.asar atomically replaced, rayucode relaunched!
      expect(fs.readFileSync(siblingKeep, "utf8")).toBe("unchanged-chromium-data")
      expect(fs.readFileSync(path.join(resourcesDir, "app.asar")).equals(newAsar)).toBe(true)
    }

    updater2.dispose()
  })
})
