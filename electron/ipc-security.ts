import path from "node:path"
import { fileURLToPath } from "node:url"
import type { IpcMainInvokeEvent, WebContents } from "electron"

import {
  getBlockedBrowserTargetReason,
  isSameFsPath,
} from "./shared/path-and-git-guards.js"

export interface TrustedRendererOptions {
  devServerUrl?: string
  distDir: string
}

export function isTrustedRendererUrl(
  frameUrl: string,
  options: TrustedRendererOptions
): boolean {
  const trimmed = frameUrl.trim()
  if (!trimmed) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }

  if (options.devServerUrl) {
    try {
      const devParsed = new URL(options.devServerUrl)
      if (parsed.origin === devParsed.origin) {
        return true
      }
    } catch {
      // Ignore malformed dev server URL
    }
  }

  if (parsed.protocol === "file:") {
    try {
      const filePath = path.resolve(fileURLToPath(parsed))
      return isSameFsPath(filePath, path.resolve(options.distDir, "index.html"))
    } catch {
      return false
    }
  }

  return false
}

/**
 * Only the main frame of one of our own windows may call the main process.
 * `ownContents` is the page of every open window.
 */
export function assertTrustedSender(
  event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
  options: TrustedRendererOptions,
  ownContents: Iterable<WebContents>
): void {
  const frameUrl = event.senderFrame?.url ?? ""
  const own = [...ownContents].find((contents) => contents === event.sender)
  if (
    !own ||
    event.senderFrame !== own.mainFrame ||
    !isTrustedRendererUrl(frameUrl, options)
  ) {
    throw new Error(
      "Blocked IPC call from an untrusted renderer frame."
    )
  }
}

export function isAllowedWebviewUrl(
  rawUrl?: string,
  blockedLoopbackPorts: readonly number[] = []
): boolean {
  if (!rawUrl || !rawUrl.trim()) {
    return true
  }
  const trimmed = rawUrl.trim()
  if (trimmed === "about:blank") {
    return true
  }
  return getBlockedBrowserTargetReason(trimmed, blockedLoopbackPorts) === null
}
