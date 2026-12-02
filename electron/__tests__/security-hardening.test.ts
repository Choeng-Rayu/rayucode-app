import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  shell: {
    openPath: vi.fn().mockResolvedValue(""),
    openExternal: vi.fn().mockResolvedValue(undefined),
    showItemInFolder: vi.fn(),
  },
  webContents: {
    getAllWebContents: () => [],
  },
}))

import { isCloudFallbackToolAllowed } from "../auth-bridge.js"
import { BrowserCdpController } from "../browser-cdp.js"
import { checkoutGitBranch } from "../git-bridge.js"
import { isAllowedWebviewUrl } from "../ipc-security.js"
import {
  allowExternalMediaPath,
  clearMediaRegistryForTests,
  handleMediaProtocolRequest,
  inspectMediaFile,
} from "../media-bridge.js"
import {
  isBlockedDefaultAppExtension,
  openInExcel,
  openInWord,
  openPathInDefaultApp,
} from "../native-bridge.js"
import { RayuDesktopUpdater } from "../update-bridge.js"
import { renderSafeMarkdown } from "@rayu-dev/rayucode-ui"

describe("Desktop security hardening regressions (S1-S7, S9)", () => {
  it("S1: blocks run_command and browser mutations in offline cloud fallback", () => {
    expect(isCloudFallbackToolAllowed("run_command")).toBe(false)
    expect(isCloudFallbackToolAllowed("bash")).toBe(false)
    expect(isCloudFallbackToolAllowed("browser_navigate")).toBe(false)
    expect(isCloudFallbackToolAllowed("read_file")).toBe(true)
    expect(isCloudFallbackToolAllowed("list_files")).toBe(true)
  })

  it("S2: neutralizes javascript: links and raw script tags in rendered markdown", () => {
    const html = renderSafeMarkdown(
      "[click](javascript:alert(1))\n\n<script>alert('xss')</script><img src=x onerror=alert(1)>"
    )
    expect(html.toLowerCase()).not.toContain("javascript:")
    expect(html.toLowerCase()).not.toContain("<script")
    expect(html.toLowerCase()).not.toContain("onerror=")
  })

  it("S4: rejects executable launch in native-bridge and enforces extension allowlists", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-native-sec-"))
    const scriptFile = path.join(tmp, "evil.sh")
    const exeFile = path.join(tmp, "evil.exe")
    fs.writeFileSync(scriptFile, "#!/bin/sh\necho pwned\n")
    fs.writeFileSync(exeFile, "MZ")

    try {
      expect(isBlockedDefaultAppExtension(scriptFile)).toBe(true)
      expect(isBlockedDefaultAppExtension(exeFile)).toBe(true)
      expect(isBlockedDefaultAppExtension("/tmp/report.pdf")).toBe(false)

      const resDefault = await openPathInDefaultApp(scriptFile, tmp)
      expect(resDefault.ok).toBe(false)
      expect(resDefault.error).toMatch(/executable|script/i)

      const resExcel = await openInExcel(scriptFile, tmp)
      expect(resExcel.ok).toBe(false)
      expect(resExcel.error).toMatch(/non-spreadsheet/i)

      const resWord = await openInWord(exeFile, tmp)
      expect(resWord.ok).toBe(false)
      expect(resWord.error).toMatch(/non-document/i)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("S4: blocks media inspection outside workspace and adds sandbox CSP to rayu-media://", async () => {
    clearMediaRegistryForTests()
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-media-sec-"))
    const workspace = path.join(tmp, "workspace")
    const outside = path.join(tmp, "outside")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    const svgInWorkspace = path.join(workspace, "icon.svg")
    const pngOutside = path.join(outside, "secret.png")
    fs.writeFileSync(svgInWorkspace, "<svg><script>alert(1)</script></svg>")
    fs.writeFileSync(pngOutside, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    try {
      expect(() => inspectMediaFile(workspace, pngOutside)).toThrow(
        /outside the active workspace/i
      )

      const descriptor = inspectMediaFile(workspace, svgInWorkspace)
      const response = await handleMediaProtocolRequest(
        new Request(descriptor.mediaUrl)
      )
      expect(response.status).toBe(200)
      expect(response.headers.get("content-security-policy")).toBe(
        "default-src 'none'; sandbox"
      )
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("S5: blocks cloud metadata, file://, and active OAuth loopback port in BrowserCdpController", async () => {
    const cdp = new BrowserCdpController({
      getBlockedLoopbackPorts: () => [49123],
    })
    const metaRes = await cdp.navigate("http://169.254.169.254/latest/meta-data/")
    expect(metaRes.ok).toBe(false)
    expect(metaRes.error).toMatch(/restricted host/i)

    const oauthRes = await cdp.navigate("http://127.0.0.1:49123/callback?code=1")
    expect(oauthRes.ok).toBe(false)
    expect(oauthRes.error).toMatch(/authentication port/i)

    const fileRes = await cdp.navigate("file:///etc/passwd")
    expect(fileRes.ok).toBe(false)

    // Webview redirect/navigation guard also blocks metadata IPs & OAuth ports
    expect(isAllowedWebviewUrl("https://example.com", [49123])).toBe(true)
    expect(isAllowedWebviewUrl("about:blank", [49123])).toBe(true)
    expect(
      isAllowedWebviewUrl("http://169.254.169.254/latest/meta-data/", [49123])
    ).toBe(false)
    expect(
      isAllowedWebviewUrl("http://127.0.0.1:49123/callback?code=1", [49123])
    ).toBe(false)
  })

  it("S4b: allows explicitly OS-picked external media while blocking unpicked external paths", () => {
    clearMediaRegistryForTests()
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-ws-pick-"))
    const extDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-ext-pick-"))
    const extPng = path.join(extDir, "picked.png")
    fs.writeFileSync(extPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    try {
      expect(() => inspectMediaFile(ws, extPng)).toThrow(/outside the active workspace/i)
      allowExternalMediaPath(extPng)
      const asset = inspectMediaFile(ws, extPng)
      expect(asset.fileName).toBe("picked.png")
    } finally {
      clearMediaRegistryForTests()
      fs.rmSync(ws, { recursive: true, force: true })
      fs.rmSync(extDir, { recursive: true, force: true })
    }
  })

  it("S6: rejects git flag injection in checkoutGitBranch", async () => {
    const res = await checkoutGitBranch(process.cwd(), "--track")
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/Invalid branch name/i)
  })

  it("S7: rejects untrusted download host in RayuDesktopUpdater", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-upd-sec-"))
    const assetName = "RayuCode-0.2.0-linux-x86_64.AppImage"
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          {
            tag_name: "v0.2.0-preview.1",
            draft: false,
            assets: [
              {
                name: assetName,
                size: 12,
                browser_download_url: `https://evil.example.com/${assetName}`,
              },
              {
                name: "SHA256SUMS",
                browser_download_url: "https://evil.example.com/SHA256SUMS",
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    )

    const updater = new RayuDesktopUpdater({
      appVersion: "0.1.0-preview.5",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      execPath: "/tmp/.mount_Rayu/rayucode",
      appImagePath: path.join(tmpDir, "RayuCode.AppImage"),
      configDir: tmpDir,
      fetchFn: mockFetch as unknown as typeof fetch,
      readPreferences: () => ({ autoUpdateEnabled: true, updateChannel: "stable" }),
      writePreferences: () => {},
      isWritable: () => true,
    })

    try {
      await updater.checkForUpdates({ force: true })
      await vi.waitFor(() => {
        expect(updater.getState().status).toBe("error")
      })
      expect(updater.getState().error).toMatch(/untrusted host/i)
    } finally {
      updater.dispose()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
