#!/usr/bin/env node
/**
 * Post-pack hook for electron-builder.
 *
 * When building unsigned macOS bundles (no Developer ID CSC_LINK), applies an
 * ad-hoc signature (`codesign --force --deep --sign -`) so Apple Silicon does
 * not kill the app or its bundled Rust `rayu` sidecar due to missing/mismatched
 * code signatures. When full Apple Developer credentials ARE provided, this
 * hook is a no-op so electron-builder handles production signing + notarization.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export default async function afterPack(context) {
  if (context.electronPlatformName !== "darwin" || process.platform !== "darwin") {
    return
  }

  const hasMacCert = Boolean(
    process.env.CSC_LINK && process.env.CSC_KEY_PASSWORD
  )
  if (hasMacCert) {
    console.log("afterPack: Apple CSC certificate present; skipping ad-hoc signing.")
    return
  }

  const productFilename =
    context.packager?.appInfo?.productFilename || "RayuCode"
  const appBundlePath = path.join(context.appOutDir, `${productFilename}.app`)
  if (!fs.existsSync(appBundlePath)) {
    throw new Error(`Expected macOS app bundle at ${appBundlePath}`)
  }

  const sidecarPath = path.join(
    appBundlePath,
    "Contents",
    "Resources",
    "bin",
    "rayu"
  )
  if (fs.existsSync(sidecarPath)) {
    console.log(`afterPack: Ad-hoc signing bundled rayu sidecar: ${sidecarPath}`)
    execFileSync("codesign", ["--force", "--sign", "-", sidecarPath], {
      stdio: "inherit",
    })
  }

  console.log(`afterPack: Ad-hoc signing app bundle: ${appBundlePath}`)
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", appBundlePath], {
    stdio: "inherit",
  })
}
