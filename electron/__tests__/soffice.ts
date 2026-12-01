import { execFileSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import path from "node:path"

export function hasSoffice(): boolean {
  try {
    execFileSync("soffice", ["--version"], { stdio: "ignore", timeout: 20_000 })
    return true
  } catch {
    return false
  }
}

/**
 * Convert `file` with headless LibreOffice. Each call uses its own profile
 * under `outDir`, so parallel test files do not collide on the shared
 * default profile lock.
 */
export function sofficeConvert(file: string, format: string, outDir: string): void {
  const profile = pathToFileURL(path.join(outDir, ".lo-profile")).href
  execFileSync(
    "soffice",
    [`-env:UserInstallation=${profile}`, "--headless", "--convert-to", format, "--outdir", outDir, file],
    { stdio: "ignore", timeout: 60_000 }
  )
}
