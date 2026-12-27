import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { inspectEngineCapabilities } from "../shared/engine-compat.js"
import {
  getBlockedBrowserTargetReason,
  isInsideDir,
  isPathWithinAnyRoot,
  isSafeAssetFilename,
  isSafeGitBranchRef,
  isTrustedDownloadUrl,
  isValidGitHubRepoSlug,
  isValidReleaseTag,
  quotePosixArg,
  resolveSafePath,
} from "../shared/path-and-git-guards.js"
import {
  isGlobalRuntimeCommand,
  shouldUseGlobalRuntimeCommand,
} from "../shared/runtime-commands.js"
import {
  TELEGRAM_CHAT_COMMANDS,
  deriveTelegramHealthWarning,
} from "../shared/telegram-constants.js"

describe("path-and-git-guards", () => {
  it("prevents sibling directory prefix bypass in isInsideDir", () => {
    expect(isInsideDir("/tmp/updates", "/tmp/updates/app.dmg")).toBe(true)
    expect(isInsideDir("/tmp/updates", "/tmp/updates")).toBe(true)
    expect(isInsideDir("/tmp/updates", "/tmp/updates-evil/app.dmg")).toBe(false)
    expect(isInsideDir("/tmp/updates", "/tmp/other")).toBe(false)
  })

  it("enforces symlink-safe containment in resolveSafePath and isPathWithinAnyRoot", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-guard-test-"))
    const root = path.join(tmp, "workspace")
    const outside = path.join(tmp, "outside")
    fs.mkdirSync(root, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(root, "ok.txt"), "ok")
    fs.writeFileSync(path.join(outside, "secret.txt"), "secret")
    const link = path.join(root, "escape-link")
    fs.symlinkSync(outside, link)

    try {
      expect(resolveSafePath(root, "ok.txt")).toBe(
        fs.realpathSync(path.join(root, "ok.txt"))
      )
      expect(() => resolveSafePath(root, "../outside/secret.txt")).toThrow()
      expect(() => resolveSafePath(root, "escape-link/secret.txt")).toThrow()
      expect(() =>
        resolveSafePath(root, "escape-link/new-file.txt", {
          allowNonExistent: true,
        })
      ).toThrow()
      expect(
        resolveSafePath(root, "subdir/new-file.txt", { allowNonExistent: true })
      ).toContain(fs.realpathSync(root))
      expect(isPathWithinAnyRoot([root], path.join(root, "ok.txt"))).toBe(true)
      expect(
        isPathWithinAnyRoot([root], path.join(root, "escape-link/secret.txt"))
      ).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("rejects git option injection and malformed branch refs", () => {
    expect(isSafeGitBranchRef("main")).toBe(true)
    expect(isSafeGitBranchRef("feat/telegram-fix-1.2")).toBe(true)
    expect(isSafeGitBranchRef("--track")).toBe(false)
    expect(isSafeGitBranchRef("-b")).toBe(false)
    expect(isSafeGitBranchRef("feat..evil")).toBe(false)
    expect(isSafeGitBranchRef("branch@{1}")).toBe(false)
    expect(isSafeGitBranchRef("bad branch")).toBe(false)
    expect(isSafeGitBranchRef("refs/heads/.hidden")).toBe(false)
    expect(isSafeGitBranchRef("foo.lock")).toBe(false)
  })

  it("validates release tags, repo slugs, asset names, and trusted hosts", () => {
    expect(isValidReleaseTag("v3.0.22")).toBe(true)
    expect(isValidReleaseTag("v3.0.22-rc.1")).toBe(true)
    expect(isValidReleaseTag("../v1.0.0")).toBe(false)
    expect(isValidReleaseTag("v1.0.0; rm -rf /")).toBe(false)

    expect(isValidGitHubRepoSlug("Choeng-Rayu/rayucode-app")).toBe(true)
    expect(isValidGitHubRepoSlug("evil.com/a/b")).toBe(false)

    expect(isSafeAssetFilename("RayuCode-3.0.22.dmg")).toBe(true)
    expect(isSafeAssetFilename("../evil.dmg")).toBe(false)
    expect(isSafeAssetFilename("a/b.dmg")).toBe(false)

    expect(
      isTrustedDownloadUrl(
        "https://github.com/Choeng-Rayu/rayucode-app/releases/download/v3.0.22/app.dmg"
      )
    ).toBe(true)
    expect(
      isTrustedDownloadUrl("https://evil.example.com/SHA256SUMS")
    ).toBe(false)
    expect(isTrustedDownloadUrl("http://github.com/foo")).toBe(false)
    expect(quotePosixArg("/tmp/a'b c.deb")).toBe("'/tmp/a'\\''b c.deb'")
  })

  it("blocks cloud metadata, link-local, non-http schemes, and OAuth loopback ports", () => {
    expect(getBlockedBrowserTargetReason("https://example.com")).toBeNull()
    expect(getBlockedBrowserTargetReason("http://localhost:3000")).toBeNull()
    expect(
      getBlockedBrowserTargetReason("http://169.254.169.254/latest/meta-data/")
    ).toMatch(/restricted host/i)
    expect(getBlockedBrowserTargetReason("http://0.0.0.0:8080/")).toMatch(
      /restricted host/i
    )
    expect(getBlockedBrowserTargetReason("file:///etc/passwd")).toMatch(
      /scheme/i
    )
    expect(getBlockedBrowserTargetReason("javascript:alert(1)")).toMatch(
      /scheme/i
    )
    expect(
      getBlockedBrowserTargetReason("http://127.0.0.1:41234/callback", [41234])
    ).toMatch(/authentication port/i)
  })
})

describe("runtime-commands, telegram-constants & engine-compat", () => {
  it("dispatches global commands globally only when supported and no explicit session is requested", () => {
    expect(isGlobalRuntimeCommand("telegram")).toBe(true)
    expect(isGlobalRuntimeCommand("mcp")).toBe(true)
    expect(isGlobalRuntimeCommand("doctor")).toBe(true)
    expect(isGlobalRuntimeCommand("logout")).toBe(true)
    expect(isGlobalRuntimeCommand("ambient")).toBe(true)
    expect(isGlobalRuntimeCommand("phone")).toBe(true)
    // Session-scoped commands must NEVER be routed over global_runtime_command
    expect(isGlobalRuntimeCommand("background")).toBe(false)
    expect(isGlobalRuntimeCommand("context")).toBe(false)
    expect(isGlobalRuntimeCommand("info")).toBe(false)
    expect(
      shouldUseGlobalRuntimeCommand("telegram", ["global_runtime_commands"])
    ).toBe(true)
    expect(
      shouldUseGlobalRuntimeCommand(
        "telegram",
        ["global_runtime_commands"],
        "sess_1"
      )
    ).toBe(false)
    expect(shouldUseGlobalRuntimeCommand("telegram", [])).toBe(false)
  })

  it("uses canonical /uninstall command and derives clear bridge warnings", () => {
    expect(
      TELEGRAM_CHAT_COMMANDS.some((c) => c.command === "/uninstall")
    ).toBe(true)
    expect(
      TELEGRAM_CHAT_COMMANDS.some((c) => c.command === "/uninstall-remote")
    ).toBe(false)
    expect(
      deriveTelegramHealthWarning({ linked: true, drivingSession: "" })
    ).toMatch(/No local session/i)
    expect(
      deriveTelegramHealthWarning({
        linked: true,
        drivingSession: "sess_1",
        bridgeWarning: "Sign in",
      })
    ).toBe("Sign in")
  })

  it("flags outdated or mismatched product daemons in inspectEngineCapabilities", () => {
    const healthy = inspectEngineCapabilities(
      [
        "global_runtime_commands",
        "product_isolation",
        "product:desktop",
        "shared_daemon_v1",
        "multi_product_sessions",
        "upgrade_runtime_v1",
        "swarm_live_events",
        "external_sessions_antigravity",
      ],
      "desktop"
    )
    expect(healthy.warning).toBeNull()
    expect(healthy.productIsolated).toBe(true)
    expect(healthy.sharedDaemon).toBe(true)
    expect(healthy.supportsMultiProductSessions).toBe(true)
    expect(healthy.supportsUpgradeRuntime).toBe(true)
    expect(healthy.supportsSwarmLiveEvents).toBe(true)
    expect(healthy.supportsAntigravitySessions).toBe(true)

    const stale = inspectEngineCapabilities(["capabilities_v1"], "vscode")
    expect(stale.sharedDaemon).toBe(false)
    expect(stale.supportsMultiProductSessions).toBe(false)
    expect(stale.supportsUpgradeRuntime).toBe(false)
    expect(stale.warning).toMatch(/global_runtime_commands/)
    expect(stale.warning).toMatch(/product_isolation/)

    const wrongProduct = inspectEngineCapabilities(
      ["global_runtime_commands", "product_isolation", "product:cli"],
      "desktop"
    )
    expect(wrongProduct.productIsolated).toBe(false)
    expect(wrongProduct.warning).toMatch(/different product/i)
  })
})
