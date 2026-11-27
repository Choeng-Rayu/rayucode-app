import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export interface ResolveAppIconOptions {
  electronDir?: string
  resourcesPath?: string
  existsSync?: (targetPath: string) => boolean
}

/**
 * Resolves the best available PNG application icon across packaged builds
 * (`resourcesPath/icon.png`, `dist/app-icon.png`) and local dev checkouts.
 */
export function resolveAppIconPath(options: ResolveAppIconOptions = {}): string {
  const electronDir = options.electronDir ?? __dirname
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const exists = options.existsSync ?? fs.existsSync

  const candidates = [
    resourcesPath ? path.join(resourcesPath, "icon.png") : null,
    path.join(electronDir, "..", "dist", "app-icon.png"),
    path.join(electronDir, "..", "build", "icon.png"),
    path.join(electronDir, "..", "public", "app-icon.png"),
    path.join(electronDir, "..", "public", "rayu-fox.png"),
  ].filter((candidate): candidate is string => Boolean(candidate))

  return candidates.find((candidate) => exists(candidate)) ?? candidates[0]
}

export interface LinuxDesktopIntegrationOptions {
  platform?: NodeJS.Platform
  isPackaged: boolean
  resourcesPath?: string
  xdgDataHome?: string
  homeDir?: string
  fallbackIconPath?: string
}

export interface LinuxDesktopIntegrationResult {
  updated: boolean
  iconPath?: string
}

function copyFileIfChanged(srcPath: string, destPath: string): boolean {
  if (!fs.existsSync(srcPath)) {
    return false
  }
  const srcBytes = fs.readFileSync(srcPath)
  if (fs.existsSync(destPath)) {
    try {
      const destBytes = fs.readFileSync(destPath)
      if (destBytes.equals(srcBytes)) {
        return false
      }
    } catch {
      // Fall through and overwrite unreadable destination
    }
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp.${process.pid}`
  fs.writeFileSync(tmpPath, srcBytes)
  fs.renameSync(tmpPath, destPath)
  return true
}

function patchLinuxDesktopEntryContent(
  content: string,
  targetIconPath: string
): { nextContent: string; changed: boolean } {
  const lineEnding = content.includes("\r\n") ? "\r\n" : "\n"
  const lines = content.split(/\r?\n/)
  const hasTrailingNewline = content.endsWith("\n")

  let existingIconValue: string | null = null
  let iconLineIndex = -1
  let wmClassValue: string | null = null
  let wmClassLineIndex = -1

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.startsWith("Icon=")) {
      existingIconValue = line.slice("Icon=".length).trim()
      iconLineIndex = i
    } else if (line.startsWith("StartupWMClass=")) {
      wmClassValue = line.slice("StartupWMClass=".length).trim()
      wmClassLineIndex = i
    }
  }

  const needsIconRepair =
    iconLineIndex === -1 ||
    !existingIconValue ||
    (path.isAbsolute(existingIconValue) && !fs.existsSync(existingIconValue))

  const needsWmClassRepair =
    wmClassLineIndex === -1 ||
    !wmClassValue ||
    wmClassValue === "RayuCode"

  if (!needsIconRepair && !needsWmClassRepair) {
    return { nextContent: content, changed: false }
  }

  const updatedLines = [...lines]
  if (hasTrailingNewline && updatedLines[updatedLines.length - 1] === "") {
    updatedLines.pop()
  }

  if (needsIconRepair) {
    if (iconLineIndex >= 0) {
      updatedLines[iconLineIndex] = `Icon=${targetIconPath}`
    } else {
      const insertAfterIdx = updatedLines.findIndex((line) =>
        line.startsWith("Exec=")
      )
      if (insertAfterIdx >= 0) {
        updatedLines.splice(insertAfterIdx + 1, 0, `Icon=${targetIconPath}`)
      } else {
        updatedLines.push(`Icon=${targetIconPath}`)
      }
    }
  }

  if (needsWmClassRepair) {
    const refreshedWmIdx = updatedLines.findIndex((line) =>
      line.startsWith("StartupWMClass=")
    )
    if (refreshedWmIdx >= 0) {
      updatedLines[refreshedWmIdx] = "StartupWMClass=rayucode"
    } else {
      updatedLines.push("StartupWMClass=rayucode")
    }
  }

  const nextContent = `${updatedLines.join(lineEnding)}${hasTrailingNewline ? lineEnding : ""}`
  return { nextContent, changed: nextContent !== content }
}

/**
 * Ensures packaged Linux builds install bundled hicolor icons into the user's
 * XDG data directory and repair legacy `rayucode.desktop` entries created before
 * `Icon=` and `StartupWMClass=rayucode` were included (such as auto-updated installs).
 */
export function ensureLinuxDesktopIconIntegration(
  options: LinuxDesktopIntegrationOptions
): LinuxDesktopIntegrationResult {
  try {
    if (
      (options.platform ?? process.platform) !== "linux" ||
      !options.isPackaged
    ) {
      return { updated: false }
    }

    const homeDir = options.homeDir ?? os.homedir()
    const envDataHome = process.env.XDG_DATA_HOME?.trim()
    const dataHome =
      options.xdgDataHome ??
      (envDataHome && envDataHome.length > 0
        ? envDataHome
        : path.join(homeDir, ".local", "share"))

    const desktopFile = path.join(dataHome, "applications", "rayucode.desktop")
    if (!fs.existsSync(desktopFile)) {
      return { updated: false }
    }

    const hicolorDir = path.join(dataHome, "icons", "hicolor")
    const resourcesPath = options.resourcesPath

    if (resourcesPath) {
      const iconsDir = path.join(resourcesPath, "icons")
      if (fs.existsSync(iconsDir)) {
        for (const entry of fs.readdirSync(iconsDir)) {
          const match = /^(\d+x\d+)\.png$/i.exec(entry)
          if (!match) continue
          const sizeDir = match[1].toLowerCase()
          copyFileIfChanged(
            path.join(iconsDir, entry),
            path.join(hicolorDir, sizeDir, "apps", "rayucode.png")
          )
        }
      }
    }

    const primarySourceIcon =
      resourcesPath && fs.existsSync(path.join(resourcesPath, "icon.png"))
        ? path.join(resourcesPath, "icon.png")
        : options.fallbackIconPath && fs.existsSync(options.fallbackIconPath)
          ? options.fallbackIconPath
          : undefined

    const targetIconPath = path.join(hicolorDir, "512x512", "apps", "rayucode.png")
    if (primarySourceIcon) {
      copyFileIfChanged(primarySourceIcon, targetIconPath)
      const rayucodeDataDir = path.join(dataHome, "rayucode")
      if (fs.existsSync(rayucodeDataDir)) {
        copyFileIfChanged(
          primarySourceIcon,
          path.join(rayucodeDataDir, "rayucode.png")
        )
      }
    }

    if (!fs.existsSync(targetIconPath)) {
      return { updated: false }
    }

    const currentContent = fs.readFileSync(desktopFile, "utf8")
    const { nextContent, changed } = patchLinuxDesktopEntryContent(
      currentContent,
      targetIconPath
    )
    if (!changed) {
      return { updated: false }
    }

    const tmpDesktopFile = `${desktopFile}.tmp.${process.pid}`
    fs.writeFileSync(tmpDesktopFile, nextContent, "utf8")
    fs.renameSync(tmpDesktopFile, desktopFile)
    return { updated: true, iconPath: targetIconPath }
  } catch {
    return { updated: false }
  }
}
