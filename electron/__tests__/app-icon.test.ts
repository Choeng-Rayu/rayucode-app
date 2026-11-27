import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import {
  ensureLinuxDesktopIconIntegration,
  resolveAppIconPath,
} from "../app-icon"

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("resolveAppIconPath", () => {
  it("prefers bundled resourcesPath/icon.png and dist/app-icon.png before source paths", () => {
    const root = makeTempDir("rayu-icon-resolve-")
    const electronDir = path.join(root, "dist-electron")
    const resourcesPath = path.join(root, "resources")
    const distDir = path.join(root, "dist")
    const buildDir = path.join(root, "build")
    const publicDir = path.join(root, "public")

    fs.mkdirSync(electronDir, { recursive: true })
    fs.mkdirSync(resourcesPath, { recursive: true })
    fs.mkdirSync(distDir, { recursive: true })
    fs.mkdirSync(buildDir, { recursive: true })
    fs.mkdirSync(publicDir, { recursive: true })

    const resourceIcon = path.join(resourcesPath, "icon.png")
    const distIcon = path.join(distDir, "app-icon.png")
    const buildIcon = path.join(buildDir, "icon.png")
    const publicIcon = path.join(publicDir, "app-icon.png")

    fs.writeFileSync(publicIcon, "public")
    fs.writeFileSync(buildIcon, "build")
    fs.writeFileSync(distIcon, "dist")
    fs.writeFileSync(resourceIcon, "resource")

    expect(resolveAppIconPath({ electronDir, resourcesPath })).toBe(resourceIcon)

    fs.rmSync(resourceIcon)
    expect(resolveAppIconPath({ electronDir, resourcesPath })).toBe(distIcon)

    fs.rmSync(distIcon)
    expect(resolveAppIconPath({ electronDir, resourcesPath })).toBe(buildIcon)

    fs.rmSync(buildIcon)
    expect(resolveAppIconPath({ electronDir, resourcesPath })).toBe(publicIcon)
  })
})

describe("ensureLinuxDesktopIconIntegration", () => {
  it("repairs legacy rayucode.desktop missing Icon= and installs hicolor icons idempotently", () => {
    const root = makeTempDir("rayu-linux-desktop-heal-")
    const resourcesPath = path.join(root, "resources")
    const iconsSrcDir = path.join(resourcesPath, "icons")
    const xdgDataHome = path.join(root, "xdg-data")
    const appsDir = path.join(xdgDataHome, "applications")
    const rayucodeDataDir = path.join(xdgDataHome, "rayucode")
    const desktopFile = path.join(appsDir, "rayucode.desktop")

    fs.mkdirSync(iconsSrcDir, { recursive: true })
    fs.mkdirSync(appsDir, { recursive: true })
    fs.mkdirSync(rayucodeDataDir, { recursive: true })

    for (const size of [
      "16x16",
      "24x24",
      "32x32",
      "48x48",
      "64x64",
      "128x128",
      "256x256",
      "512x512",
    ]) {
      fs.writeFileSync(path.join(iconsSrcDir, `${size}.png`), `png-${size}`)
    }
    fs.writeFileSync(path.join(resourcesPath, "icon.png"), "png-512x512")

    fs.writeFileSync(
      desktopFile,
      [
        "[Desktop Entry]",
        "Name=RayuCode",
        "Comment=RayuCode Desktop — cross-platform AI coding workspace",
        "Exec=/home/user/.local/bin/rayucode-desktop %U",
        "Terminal=false",
        "Type=Application",
        "Categories=Development;IDE;",
        "StartupWMClass=RayuCode",
        "",
      ].join("\n"),
      "utf8"
    )

    const first = ensureLinuxDesktopIconIntegration({
      platform: "linux",
      isPackaged: true,
      resourcesPath,
      xdgDataHome,
    })

    const expected512Icon = path.join(
      xdgDataHome,
      "icons",
      "hicolor",
      "512x512",
      "apps",
      "rayucode.png"
    )
    expect(first).toEqual({ updated: true, iconPath: expected512Icon })
    expect(fs.existsSync(expected512Icon)).toBe(true)
    expect(
      fs.existsSync(
        path.join(xdgDataHome, "icons", "hicolor", "48x48", "apps", "rayucode.png")
      )
    ).toBe(true)
    expect(
      fs.existsSync(path.join(rayucodeDataDir, "rayucode.png"))
    ).toBe(true)

    const updatedDesktop = fs.readFileSync(desktopFile, "utf8")
    expect(updatedDesktop).toContain(`Icon=${expected512Icon}`)
    expect(updatedDesktop).toContain("StartupWMClass=rayucode")
    expect(updatedDesktop).not.toContain("StartupWMClass=RayuCode")

    // Second call is an idempotent no-op
    const second = ensureLinuxDesktopIconIntegration({
      platform: "linux",
      isPackaged: true,
      resourcesPath,
      xdgDataHome,
    })
    expect(second).toEqual({ updated: false })
  })

  it("does nothing when rayucode.desktop is absent, un-packaged, or non-Linux", () => {
    const root = makeTempDir("rayu-linux-desktop-noop-")
    const resourcesPath = path.join(root, "resources")
    const xdgDataHome = path.join(root, "xdg-data")
    fs.mkdirSync(resourcesPath, { recursive: true })
    fs.writeFileSync(path.join(resourcesPath, "icon.png"), "png")

    expect(
      ensureLinuxDesktopIconIntegration({
        platform: "linux",
        isPackaged: true,
        resourcesPath,
        xdgDataHome,
      })
    ).toEqual({ updated: false })

    const appsDir = path.join(xdgDataHome, "applications")
    fs.mkdirSync(appsDir, { recursive: true })
    fs.writeFileSync(path.join(appsDir, "rayucode.desktop"), "[Desktop Entry]\nName=RayuCode\n")

    expect(
      ensureLinuxDesktopIconIntegration({
        platform: "linux",
        isPackaged: false,
        resourcesPath,
        xdgDataHome,
      })
    ).toEqual({ updated: false })

    expect(
      ensureLinuxDesktopIconIntegration({
        platform: "darwin",
        isPackaged: true,
        resourcesPath,
        xdgDataHome,
      })
    ).toEqual({ updated: false })
  })
})
