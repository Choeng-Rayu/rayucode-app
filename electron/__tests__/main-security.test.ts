import type { WebContents, WebFrameMain } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  shell: {
    openExternal: vi.fn().mockResolvedValue(undefined),
    openPath: vi.fn().mockResolvedValue(""),
    showItemInFolder: vi.fn(),
  },
}))

import {
  assertTrustedSender,
  isAllowedWebviewUrl,
  isTrustedRendererUrl,
} from "../ipc-security"
import { openExternal, openInExcel } from "../native-bridge"

describe("Electron IPC origin security & native-bridge guards", () => {
  it("allows privileged IPC only from the owned main renderer", () => {
    const distDir = "/app/desktop/dist"
    const options = { distDir, devServerUrl: "http://localhost:5173" }
    const indexFileUrl = pathToFileURL(path.join(distDir, "index.html")).toString()
    const mainFrame = { url: indexFileUrl } as WebFrameMain
    const sender = { mainFrame } as WebContents

    expect(isTrustedRendererUrl("http://localhost:5173/index.html", options)).toBe(true)
    expect(isTrustedRendererUrl(indexFileUrl, options)).toBe(true)
    expect(isTrustedRendererUrl(pathToFileURL(path.join(distDir, "other.html")).href, options)).toBe(false)
    expect(isTrustedRendererUrl("https://example.com", options)).toBe(false)
    expect(() => assertTrustedSender({ sender, senderFrame: mainFrame }, options, [sender])).not.toThrow()
    expect(() => assertTrustedSender(
      { sender, senderFrame: { url: indexFileUrl } as WebFrameMain }, options, [sender]
    )).toThrow(/untrusted renderer frame/i)
    expect(() => assertTrustedSender(
      { sender: { mainFrame } as WebContents, senderFrame: mainFrame }, options, [sender]
    )).toThrow(/untrusted renderer frame/i)
    expect(() => assertTrustedSender({ sender, senderFrame: mainFrame }, options, [])).toThrow(
      /untrusted renderer frame/i
    )
  })

  it("accepts every window of the app, each only with its own frame", () => {
    const distDir = "/app/desktop/dist"
    const options = { distDir }
    const page = () => {
      const url = `${pathToFileURL(path.join(distDir, "index.html"))}`
      const mainFrame = { url } as WebFrameMain
      return { mainFrame } as WebContents
    }
    const [first, second, foreign] = [page(), page(), page()]
    const call = (sender: WebContents, senderFrame: WebFrameMain) => () =>
      assertTrustedSender({ sender, senderFrame }, options, [first, second])

    expect(call(first, first.mainFrame)).not.toThrow()
    expect(call(second, second.mainFrame)).not.toThrow()
    // A frame of the other window, a page that is not ours, and a page that left our file.
    expect(call(first, second.mainFrame)).toThrow(/untrusted/i)
    expect(call(foreign, foreign.mainFrame)).toThrow(/untrusted/i)
    const moved = { mainFrame: { url: "https://example.com/" } as WebFrameMain } as WebContents
    expect(() =>
      assertTrustedSender({ sender: moved, senderFrame: moved.mainFrame }, options, [first, moved])
    ).toThrow(/untrusted/i)
  })

  it("restricts webview navigation URLs and native.openExternal to safe HTTP(S) schemes", async () => {
    expect(isAllowedWebviewUrl("http://localhost:3000")).toBe(true)
    expect(isAllowedWebviewUrl("https://rayucode.com/docs")).toBe(true)
    expect(isAllowedWebviewUrl("about:blank")).toBe(true)
    expect(isAllowedWebviewUrl("file:///etc/passwd")).toBe(false)
    expect(isAllowedWebviewUrl("javascript:alert(1)")).toBe(false)

    expect(await openExternal("file:///etc/passwd")).toEqual({ ok: false })
    expect(await openExternal("javascript:alert(1)")).toEqual({ ok: false })
    expect(await openExternal("https://rayucode.com")).toEqual({ ok: true })
  })

  it("fails closed in openInExcel instead of synthesizing demo .xlsx workbooks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-native-test-"))
    const missing = path.join(tmpDir, "nonexistent-sheet.xlsx")
    expect(await openInExcel(missing, tmpDir)).toMatchObject({ ok: false })
    expect(fs.existsSync(missing)).toBe(false)
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("delegates handleTrusted in electron/main.ts to ipcMain.handle instead of calling itself recursively", () => {
    const mainSrc = fs.readFileSync(
      path.resolve(__dirname, "../main.ts"),
      "utf8"
    )
    expect(mainSrc).toMatch(
      /const handleTrusted:\s*typeof ipcMain\.handle\s*=\s*\(channel,\s*listener\)\s*=>\s*ipcMain\.handle\(channel,/
    )
  })
})
