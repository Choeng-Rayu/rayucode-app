import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { RayucodeClient, SHARED_DAEMON_CAPABILITY } from "@rayu-dev/rayucode-sdk"
import { RayuDaemonClient } from "../daemon-client.js"
import { EngineBlockedError } from "../shared/windows-block.js"

// @ts-expect-error ESM config has no .d.ts declaration
import { buildElectronBuilderConfig } from "../../electron-builder.config.mjs"
// @ts-expect-error ESM release helper script has no .d.ts declaration
import { renderReleaseNotes } from "../../scripts/generate-release-notes.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, "..", "..")

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Windows signing & Microsoft Store packaging configuration", () => {
  it("isolates Store .appx builds when RAYU_SKIP_WIN_SIGN=1 even if Azure secrets exist", () => {
    const azureEnv = {
      AZURE_TENANT_ID: "tenant-1",
      AZURE_CLIENT_ID: "client-1",
      AZURE_CLIENT_SECRET: "secret-1",
      AZURE_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
      AZURE_SIGNING_ACCOUNT: "rayu-signing",
      AZURE_SIGNING_PROFILE: "public-trust",
      AZURE_SIGNING_PUBLISHER_NAME: "CN=Rayu Signing",
      MS_STORE_PUBLISHER: "CN=12345678-1234-1234-1234-1234567890AB",
      MS_STORE_IDENTITY_NAME: "Rayu.RayuCode",
    }

    const signedCfg = buildElectronBuilderConfig(azureEnv)
    expect(signedCfg.win.signExecutable).toBe(true)
    expect(signedCfg.win.azureSignOptions?.publisherName).toBe("CN=Rayu Signing")

    const storeCfg = buildElectronBuilderConfig({
      ...azureEnv,
      RAYU_SKIP_WIN_SIGN: "1",
    })
    expect(storeCfg.win.signExecutable).toBe(false)
    expect(storeCfg.win.azureSignOptions).toBeUndefined()
    expect(storeCfg.appx.publisher).toBe("CN=12345678-1234-1234-1234-1234567890AB")
  })

  it("recognizes SignPath Foundation and Azure signing modes in release notes", () => {
    const signPathNotes = renderReleaseNotes({
      tag: "v0.1.17",
      semver: "0.1.17",
      engineVersion: "v3.0.76",
      msStoreProductId: "9NRAYUCODE01",
      statuses: {
        "win-x64": { target: "win-x64", os: "win", mode: "signed-signpath" },
        "win-arm64": { target: "win-arm64", os: "win", mode: "signed-signpath" },
      },
    })
    expect(signPathNotes).toContain("SignPath Foundation")
    expect(signPathNotes).toContain("Free code signing provided by [SignPath.io](https://signpath.io)")
    expect(signPathNotes).toContain("winget install --id 9NRAYUCODE01 --source msstore")
    expect(signPathNotes).not.toContain("Unsigned Preview/Release")

    const azureNotes = renderReleaseNotes({
      tag: "v0.1.17",
      semver: "0.1.17",
      engineVersion: "v3.0.76",
      statuses: {
        "win-x64": { target: "win-x64", os: "win", mode: "signed-azure" },
        "win-arm64": { target: "win-arm64", os: "win", mode: "signed-azure" },
      },
    })
    expect(azureNotes).toContain("Azure Artifact Signing")
    expect(azureNotes).not.toContain("Unsigned Preview/Release")

    const unsignedNotes = renderReleaseNotes({
      tag: "v0.1.17",
      semver: "0.1.17",
      engineVersion: "v3.0.76",
      statuses: {
        "win-x64": { target: "win-x64", os: "win", mode: "unsigned" },
        "win-arm64": { target: "win-arm64", os: "win", mode: "unsigned" },
      },
    })
    expect(unsignedNotes).toContain("Smart App Control")
    expect(unsignedNotes).toContain("4551")
  })

  it("wires SignPath Foundation, isolated Store .appx, and fail-closed verification in release.yml", () => {
    const workflow = fs.readFileSync(
      path.join(APP_ROOT, ".github", "workflows", "release.yml"),
      "utf8"
    )
    expect(workflow).toContain("package-windows:")
    expect(workflow).toContain("signpath/github-action-submit-signing-request@v3")
    expect(workflow).toContain("RAYU_SKIP_WIN_SIGN: \"1\"")
    expect(workflow).toContain("--win appx --x64")
    expect(workflow).toContain("--prepackaged release/win-unpacked")
    expect(workflow).toContain("--prepackaged release/win-arm64-unpacked")
    expect(workflow).toContain("WINDOWS_SIGNING_REQUIRED")
    expect(workflow).toContain("Get-AuthenticodeSignature")
    expect(workflow).toContain("TimeStamperCertificate")
    expect(workflow).toContain("MS_STORE_PRODUCT_ID")
    // Guard against bash-style trailing `\` line continuations inside any `shell: pwsh` step.
    const steps = workflow.split(/\n\s{6}- name:/g)
    for (const stepBlock of steps) {
      if (!/^\s+shell:\s*pwsh\b/m.test(stepBlock)) continue
      const runIdx = stepBlock.indexOf("run: |")
      if (runIdx === -1) continue
      const runBody = stepBlock.slice(runIdx)
      for (const line of runBody.split(/\r?\n/)) {
        expect(line.trimEnd().endsWith("\\")).toBe(false)
      }
    }
  })

  it("falls back to the trusted bundled rayu binary if a managed update is blocked by Windows Smart App Control", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-sac-fallback-"))
    try {
      const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
      const engineStorageDir = path.join(tmpRoot, "managed")
      const managedBin = path.join(engineStorageDir, "versions", "v3.0.75", binName)
      fs.mkdirSync(path.dirname(managedBin), { recursive: true })
      fs.writeFileSync(managedBin, "managed-unsigned")
      fs.chmodSync(managedBin, 0o755)
      fs.writeFileSync(
        path.join(engineStorageDir, "managed-binary.json"),
        JSON.stringify({
          version: "v3.0.75",
          binaryPath: managedBin,
          installedAt: new Date().toISOString(),
        })
      )

      const resourcesPath = path.join(tmpRoot, "resources")
      const bundledBin = path.join(resourcesPath, "bin", binName)
      fs.mkdirSync(path.dirname(bundledBin), { recursive: true })
      fs.writeFileSync(bundledBin, "bundled-signed")
      fs.chmodSync(bundledBin, 0o755)
      fs.writeFileSync(
        path.join(resourcesPath, "bin", "engine-manifest.json"),
        JSON.stringify({ version: "v3.0.71" })
      )

      let spawnedBundled = false
      const fakeClient = Object.assign(new EventEmitter(), {
        capabilities: [SHARED_DAEMON_CAPABILITY, "product_isolation", "product:desktop"],
        server: "rayu-harness-v1",
        version: "3.0.71",
        close: vi.fn().mockResolvedValue(undefined),
        ping: vi.fn().mockResolvedValue(undefined),
      }) as unknown as RayucodeClient

      vi.spyOn(RayucodeClient, "connect").mockImplementation(async () => {
        if (!spawnedBundled) {
          throw new Error("ENOENT: not running yet")
        }
        return fakeClient
      })

      const spawnCalls: string[] = []
      const ensureSpy = vi.fn()
      const spawnSpy = vi.fn(async (opts: { binary: string }) => {
        spawnCalls.push(opts.binary)
        if (opts.binary === managedBin) {
          throw new EngineBlockedError("smart-app-control")
        }
        spawnedBundled = true
        return { pid: 4242 }
      })

      const daemon = new RayuDaemonClient("/tmp/rayu-sac-fallback-test.sock", {
        isPackaged: true,
        engineStorageDir,
        resourcesPath,
        bundledEngineVersion: "v3.0.71",
        autoUpdateEngine: true,
        spawnSharedBridgeImpl: spawnSpy,
        ensureManagedBinaryImpl: ensureSpy,
      })

      const status = await daemon.checkConnection("/tmp")
      expect(spawnCalls).toEqual([managedBin, bundledBin])
      expect(ensureSpy).not.toHaveBeenCalled()
      expect(status.connected).toBe(true)
      expect(daemon.getStatus().engineSource).toBe("bundled")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("says that Windows blocks the engine, downloads nothing, and starts it again only when asked", async () => {
    const engineStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-blocked-"))
    try {
      vi.spyOn(RayucodeClient, "connect").mockRejectedValue(new Error("ENOENT: not running"))
      const download = vi.fn()
      const start = vi.fn().mockRejectedValue(new EngineBlockedError("smart-app-control"))
      // The blocked engine may disappear before it can be compared with the bundle.
      const binName = process.platform === "win32" ? "rayu.exe" : "rayu"
      const resourcesPath = path.join(engineStorageDir, "resources")
      fs.mkdirSync(path.join(resourcesPath, "bin"), { recursive: true })
      fs.writeFileSync(path.join(resourcesPath, "bin", binName), "bundled")
      const daemon = new RayuDaemonClient("/tmp/rayu-blocked-test.sock", {
        engineStorageDir,
        resourcesPath,
        resolveBinary: () => path.join(engineStorageDir, "missing", binName),
        autoUpdateEngine: true,
        spawnSharedBridgeImpl: start,
        ensureManagedBinaryImpl: download,
      })

      const status = await daemon.checkConnection("/tmp")
      expect(status).toMatchObject({ connected: false, blockedBy: "smart-app-control" })
      expect(download).not.toHaveBeenCalled()

      // Windows shows a message for each try.
      await daemon.checkConnection("/tmp")
      await daemon.launchAndConnect("/tmp")
      expect(start).toHaveBeenCalledTimes(1)
      expect(daemon.getStatus().blockedBy).toBe("smart-app-control")

      await daemon.launchOrRetry("/tmp")
      expect(start).toHaveBeenCalledTimes(2)
      await daemon.shutdown()
    } finally {
      fs.rmSync(engineStorageDir, { recursive: true, force: true })
    }
  })
})
