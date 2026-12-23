import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

// @ts-expect-error ESM release helper script has no .d.ts declaration
import { buildDesktopDeltas, computeBundleTreeDigest } from "../../scripts/build-desktop-deltas.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, "..", "..")

function sha256(buf: Buffer | string): string {
  return crypto.createHash("sha256").update(buf).digest("hex")
}

function createFakeTarGz(outPath: string, files: Record<string, Buffer>, rootDirName: string): void {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-fake-targz-"))
  try {
    const base = path.join(work, rootDirName)
    for (const [rel, content] of Object.entries(files)) {
      const dest = path.join(base, rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, content)
    }
    execFileSync("tar", ["-czf", outPath, "-C", work, rootDirName])
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

function hasCommand(cmd: string): boolean {
  const locator = process.platform === "win32" ? "where.exe" : "which"
  try {
    execFileSync(locator, [cmd], { stdio: "ignore", windowsHide: true })
    return true
  } catch {
    return false
  }
}

function createFakeZip(
  outPath: string,
  entries: Record<string, Buffer | { symlink: string }>,
  prefix = ""
): void {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-fake-zip-"))
  try {
    for (const [rel, spec] of Object.entries(entries)) {
      const fullRel = prefix ? path.join(prefix, rel) : rel
      const dest = path.join(work, fullRel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      if (Buffer.isBuffer(spec)) {
        fs.writeFileSync(dest, spec)
      } else {
        try {
          fs.symlinkSync(spec.symlink, dest)
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code
          if (process.platform === "win32" && code === "EPERM") {
            fs.writeFileSync(dest, spec.symlink, "utf8")
          } else {
            throw err
          }
        }
      }
    }
    if (process.platform === "win32" && !hasCommand("zip")) {
      const psScript = `
param([string]$SrcDir, [string]$OutZip)
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path -LiteralPath $OutZip) { Remove-Item -LiteralPath $OutZip -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory($SrcDir, $OutZip)
`
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `& { ${psScript} } -SrcDir $args[0] -OutZip $args[1]`,
          work,
          outPath,
        ],
        { windowsHide: true }
      )
    } else {
      execFileSync("zip", ["-q", "-r", "--symlinks", outPath, "."], {
        cwd: work,
        windowsHide: true,
      })
    }
  } finally {
    fs.rmSync(work, {
      recursive: true,
      force: true,
      ...(process.platform === "win32" ? { maxRetries: 5, retryDelay: 80 } : {}),
    })
  }
}

describe("build-desktop-deltas release generator", () => {
  let tmpDir: string

  it("gives a small update to people who skipped a version", async () => {
    const prevDir = path.join(tmpDir, "prev")
    const stagingDir = path.join(tmpDir, "staging")
    fs.mkdirSync(prevDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })
    const shared = crypto.randomBytes(256 * 1024)
    const files = (version: string) => ({
      "Contents/Info.plist": Buffer.from(`<plist>${version}</plist>`),
      "Contents/MacOS/RayuCode": shared,
      "Contents/Resources/app.asar": Buffer.concat([shared, Buffer.from(version)]),
    })
    for (const [version, dir] of [
      ["0.1.16", prevDir],
      ["0.1.17", prevDir],
      ["0.1.18", stagingDir],
    ]) {
      createFakeZip(path.join(dir, `RayuCode-${version}-mac-arm64.zip`), files(version), "RayuCode.app")
      createFakeZip(path.join(dir, `RayuCode-${version}-win-x64.zip`), {
        "RayuCode.exe": shared,
        "resources/app.asar": files(version)["Contents/Resources/app.asar"],
      })
    }

    const manifest = await buildDesktopDeltas({
      stagingDir,
      tag: "v0.1.18",
      semver: "0.1.18",
      electronVersion: "45.5.0",
      prevTags: ["v0.1.17", "v0.1.16"],
      prevDir,
    })

    const patches = [
      manifest.macBundlePatches["mac-arm64"],
      manifest.appAsarTargets["win-x64"].deltas,
    ]
    for (const list of patches) {
      expect(list.map((patch) => patch.fromVersion)).toEqual(["0.1.17", "0.1.16"])
      expect(new Set(list.map((patch) => patch.baseSha16 ?? patch.baseBundleSha16)).size).toBe(2)
      for (const patch of list) {
        expect(fs.existsSync(path.join(stagingDir, patch.asset))).toBe(true)
      }
    }
    const published = JSON.parse(
      fs.readFileSync(path.join(stagingDir, "desktop-update-manifest.json"), "utf8")
    )
    expect(published.asarPatches.macBundlePatches).toEqual(manifest.macBundlePatches)
  })

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-desktop-deltas-test-"))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("generates verified app.asar zstd & delta patches, AppImage binary delta, macOS bundle patch, and manifest", async () => {
    const prevDir = path.join(tmpDir, "prev")
    const stagingDir = path.join(tmpDir, "staging")
    fs.mkdirSync(prevDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })

    // Shared 2 MiB base payload with small 8 KiB change between v0.1.17 -> v0.1.18
    const sharedElectron = crypto.randomBytes(1024 * 1024)
    const prevAsar = Buffer.concat([
      Buffer.from("ASAR-HEADER-v0.1.17"),
      crypto.randomBytes(512 * 1024),
      Buffer.from("TAIL-v0.1.17"),
    ])
    const newAsar = Buffer.from(prevAsar)
    Buffer.from("ASAR-HEADER-v0.1.18").copy(newAsar, 0)
    Buffer.from("TAIL-v0.1.18").copy(newAsar, newAsar.length - 12)

    // 1. Linux AppImage (prev & new)
    const prevAppImage = Buffer.concat([sharedElectron, prevAsar])
    const newAppImage = Buffer.concat([sharedElectron, newAsar])
    fs.writeFileSync(path.join(prevDir, "RayuCode-0.1.17-linux-x86_64.AppImage"), prevAppImage)
    fs.writeFileSync(path.join(stagingDir, "RayuCode-0.1.18-linux-x86_64.AppImage"), newAppImage)

    // 2. Linux tar.gz (prev & new)
    createFakeTarGz(
      path.join(prevDir, "RayuCode-0.1.17-linux-x64.tar.gz"),
      { rayucode: sharedElectron, "resources/app.asar": prevAsar },
      "RayuCode-0.1.17"
    )
    createFakeTarGz(
      path.join(stagingDir, "RayuCode-0.1.18-linux-x64.tar.gz"),
      { rayucode: sharedElectron, "resources/app.asar": newAsar },
      "RayuCode-0.1.18"
    )

    // 3. Windows x64 zip (prev & new)
    createFakeZip(path.join(prevDir, "RayuCode-0.1.17-win-x64.zip"), {
      "RayuCode.exe": sharedElectron,
      "resources/app.asar": prevAsar,
    })
    createFakeZip(path.join(stagingDir, "RayuCode-0.1.18-win-x64.zip"), {
      "RayuCode.exe": sharedElectron,
      "resources/app.asar": newAsar,
    })

    // 4. macOS arm64 zip (prev & new, including deep symlink & deleted file)
    const deepRel =
      "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/VeryLongDirectoryNameForTestingPosixPaxHeaders/asset.bin"
    createFakeZip(
      path.join(prevDir, "RayuCode-0.1.17-mac-arm64.zip"),
      {
        "Contents/Info.plist": Buffer.from("<plist>0.1.17</plist>"),
        "Contents/MacOS/RayuCode": sharedElectron,
        "Contents/Resources/app.asar": prevAsar,
        "Contents/Resources/obsolete.txt": Buffer.from("remove-me"),
        [deepRel]: Buffer.from("deep-unchanged"),
        "Contents/Frameworks/Electron Framework.framework/Versions/Current": { symlink: "A" },
      },
      "RayuCode.app"
    )
    createFakeZip(
      path.join(stagingDir, "RayuCode-0.1.18-mac-arm64.zip"),
      {
        "Contents/Info.plist": Buffer.from("<plist>0.1.18</plist>"),
        "Contents/MacOS/RayuCode": sharedElectron,
        "Contents/Resources/app.asar": newAsar,
        [deepRel]: Buffer.from("deep-unchanged"),
        "Contents/Frameworks/Electron Framework.framework/Versions/Current": { symlink: "A" },
      },
      "RayuCode.app"
    )

    const manifest = await buildDesktopDeltas({
      stagingDir,
      tag: "v0.1.18",
      semver: "0.1.18",
      electronVersion: "45.5.0",
      prevTag: "v0.1.17",
      prevDir,
    })

    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.version).toBe("0.1.18")
    expect(manifest.electronVersion).toBe("45.5.0")

    // Verify manifest file written to staging/
    const manifestPath = path.join(stagingDir, "desktop-update-manifest.json")
    expect(fs.existsSync(manifestPath)).toBe(true)

    // Released apps up to 0.1.39 fail on asar patches, so they must not see any
    const published = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    expect(published.appAsarTargets).toEqual({})
    expect(published.macBundlePatches).toEqual({})
    expect(published.asarPatches.macBundlePatches).toEqual(manifest.macBundlePatches)

    // Verify app.asar targets (win-x64 and linux-x64 share identical app.asar)
    const winAsarTarget = manifest.appAsarTargets["win-x64"]
    const linuxAsarTarget = manifest.appAsarTargets["linux-x64"]
    expect(winAsarTarget).toBeDefined()
    expect(linuxAsarTarget).toBeDefined()
    expect(winAsarTarget.sha256).toBe(sha256(newAsar))
    expect(fs.existsSync(path.join(stagingDir, winAsarTarget.zstAsset))).toBe(true)
    expect(winAsarTarget.deltas.length).toBeGreaterThanOrEqual(1)

    const asarDelta = winAsarTarget.deltas[0]
    expect(asarDelta.baseSha16).toBe(sha256(prevAsar).slice(0, 16))
    expect(asarDelta.size).toBeLessThan(newAsar.length * 0.25)

    // Round-trip verify app.asar delta using Node native zlib (same runtime as Electron!)
    const asarDeltaBuf = fs.readFileSync(path.join(stagingDir, asarDelta.asset))
    const reconstructedAsar = zlib.zstdDecompressSync(asarDeltaBuf, {
      dictionary: prevAsar,
      params: { [zlib.constants.ZSTD_d_windowLogMax]: 30 },
    })
    expect(reconstructedAsar.equals(newAsar)).toBe(true)

    // Verify Linux AppImage binary delta
    const appImageDelta = manifest.binaryDeltas.find(
      (d: { targetAsset: string }) => d.targetAsset === "RayuCode-0.1.18-linux-x86_64.AppImage"
    )
    expect(appImageDelta).toBeDefined()
    expect(appImageDelta.baseSha16).toBe(sha256(prevAppImage).slice(0, 16))
    expect(appImageDelta.size).toBeLessThan(newAppImage.length * 0.25)

    const appImageDeltaBuf = fs.readFileSync(path.join(stagingDir, appImageDelta.asset))
    const reconstructedAppImage = zlib.zstdDecompressSync(appImageDeltaBuf, {
      dictionary: prevAppImage,
      params: { [zlib.constants.ZSTD_d_windowLogMax]: 30 },
    })
    expect(reconstructedAppImage.equals(newAppImage)).toBe(true)

    // Verify macOS bundle patch
    const macPatch = manifest.macBundlePatches["mac-arm64"]?.[0]
    expect(macPatch).toBeDefined()
    expect(macPatch.deletedPaths).toContain("Contents/Resources/obsolete.txt")
    expect(macPatch.size).toBeLessThan(sharedElectron.length)
    expect(typeof macPatch.targetTreeDigest).toBe("string")
    expect(macPatch.targetTreeDigest).toHaveLength(64)
    expect(fs.existsSync(path.join(stagingDir, macPatch.asset))).toBe(true)
    expect(typeof computeBundleTreeDigest).toBe("function")
  })

  it("wires build-desktop-deltas.mjs and electron_version output into release.yml", () => {
    const workflow = fs.readFileSync(
      path.join(APP_ROOT, ".github", "workflows", "release.yml"),
      "utf8"
    )
    expect(workflow).toContain("electron_version:")
    expect(workflow).toContain("scripts/build-desktop-deltas.mjs")
    expect(workflow).toContain("--electron-version")
    expect(workflow).toContain("--prev-tag")
  })
})
