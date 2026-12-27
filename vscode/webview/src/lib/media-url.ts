/**
 * Resolves bundled extension media assets (`rayu-fox.png`, `rayu-fox-icon.svg`, fonts)
 * cleanly in both VS Code Webview (`window.__RAYU_MEDIA_BASE__` / `rayucode.host.init`)
 * and standalone Vite dev harness (`pnpm --filter @rayu-dev/rayucode-vscode dev:webview`).
 */

import type { SurfaceKind } from "@shared/vscodeProtocol";

declare global {
  interface Window {
    __RAYU_MEDIA_BASE__?: string;
    __RAYU_SURFACE__?: SurfaceKind;
  }
}

let runtimeMediaBaseUri: string | null = null;

export function setMediaBaseUri(uri: string | null | undefined): void {
  if (!uri || !uri.trim()) return;
  runtimeMediaBaseUri = uri.replace(/\/+$/, "");
}

export function getMediaBaseUri(): string {
  if (runtimeMediaBaseUri) return runtimeMediaBaseUri;
  if (typeof window !== "undefined" && typeof window.__RAYU_MEDIA_BASE__ === "string") {
    const trimmed = window.__RAYU_MEDIA_BASE__.trim();
    if (trimmed) {
      return trimmed.replace(/\/+$/, "");
    }
  }
  return "./assets";
}

export function mediaUrl(relativePath: string): string {
  const cleaned = relativePath.replace(/^\/+/, "");
  if (/^(?:https?:|data:|vscode-webview-resource:|vscode-resource:)/i.test(cleaned)) {
    return cleaned;
  }
  const base = getMediaBaseUri();
  return `${base}/${cleaned}`;
}
