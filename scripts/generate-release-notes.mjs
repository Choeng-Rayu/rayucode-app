#!/usr/bin/env node
/**
 * Generates transparent, accurate GitHub Release notes from per-target signing
 * status JSON files (`signing-status-*.json`) and `SHA256SUMS`.
 *
 * Strictly distinguishes unsigned GitHub builds from SignPath/Azure/PFX
 * Authenticode-signed builds, Microsoft Store-signed AppX/MSIX packages, and
 * Linux builds. Never claims unsigned macOS or Windows executables are
 * warning-free.
 */

import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const SIGNED_WIN_MODES = new Set(["signed", "signed-azure", "signed-signpath"])

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")) {
    return process.argv[idx + 1]
  }
  return fallback
}

export function readSigningStatuses(stagingDir) {
  const statuses = {}
  if (!fs.existsSync(stagingDir)) return statuses
  for (const name of fs.readdirSync(stagingDir)) {
    if (!/^signing-status-.*\.json$/.test(name)) continue
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(stagingDir, name), "utf8")
      )
      if (parsed && parsed.target) {
        statuses[parsed.target] = parsed
      }
    } catch {
      // ignore malformed status file
    }
  }
  return statuses
}

export function renderReleaseNotes({
  tag = "v0.1.0",
  semver = tag.replace(/^v/, ""),
  engineRepo = "Choeng-Rayu/rayucode-v2",
  engineVersion = "v3.0.10",
  prerelease = false,
  appRepo = "Choeng-Rayu/rayucode-app",
  msStoreProductId = "",
  statuses = {},
  files = [],
}) {
  const macSigned = ["mac-arm64", "mac-x64"].every(
    (k) => statuses[k]?.mode === "signed-notarized"
  )
  const macCertOnly =
    !macSigned &&
    ["mac-arm64", "mac-x64"].every(
      (k) =>
        statuses[k]?.mode === "signed" ||
        statuses[k]?.mode === "signed-notarized"
    )

  const winModes = ["win-x64", "win-arm64"].map((k) => statuses[k]?.mode)
  const winSigned = winModes.every((mode) => SIGNED_WIN_MODES.has(mode))
  const winSignPath = winModes.every((mode) => mode === "signed-signpath")
  const winAzure = winModes.every((mode) => mode === "signed-azure")
  const cleanStoreId = String(msStoreProductId || "").trim()

  const macStatusBadge = macSigned
    ? "Signed (Developer ID) + Apple Notarized"
    : macCertOnly
      ? "Signed (Developer ID, unnotarized — Gatekeeper may still warn on direct .dmg download)"
      : "Unsigned (Ad-hoc signed only — browser-downloaded .dmg/.zip triggers Apple Gatekeeper)"

  const winExeStatusBadge = winSignPath
    ? "Signed (Authenticode via SignPath Foundation, RFC 3161 timestamped)"
    : winAzure
      ? "Signed (Authenticode via Azure Artifact Signing, RFC 3161 timestamped)"
      : winSigned
        ? "Signed (Authenticode certificate, RFC 3161 timestamped)"
        : "Unsigned (Blocked by Windows 11 Smart App Control when enabled; triggers SmartScreen on browser downloads)"

  const winStoreStatusBadge = cleanStoreId
    ? `**Officially signed by Microsoft ($0)** via [Microsoft Store](https://apps.microsoft.com/detail/${cleanStoreId}) (\`winget install --id ${cleanStoreId} --source msstore\`) — passes Smart App Control & SmartScreen with zero warnings`
    : "Unsigned in GitHub Release; **officially signed by Microsoft ($0)** when distributed through Microsoft Store Partner Center (passes Smart App Control & SmartScreen with zero warnings)"

  const winInstallLines = []
  if (cleanStoreId) {
    winInstallLines.push(
      `- **Microsoft Store / WinGet (Recommended, $0 Microsoft-signed):** Install with one click from the [Microsoft Store](https://apps.microsoft.com/detail/${cleanStoreId}) or run:`,
      "  ```powershell",
      `  winget install --id ${cleanStoreId} --source msstore --accept-package-agreements --accept-source-agreements`,
      "  ```"
    )
  }

  if (winSigned) {
    winInstallLines.push(
      "- **Installer / Portable `.zip` (Authenticode-signed):** Run `irm https://rayucode.com/install-desktop.ps1 | iex` (pass `-Portable` for `.zip`), or download `RayuCode-...-win-<arch>-setup.exe` directly below."
    )
    if (winSignPath) {
      winInstallLines.push(
        "- *Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). Windows displays **SignPath Foundation** as the verified publisher.*"
      )
    }
  } else {
    if (!cleanStoreId) {
      winInstallLines.push(
        "- **Microsoft Store (`.appx`):** When installed via the Microsoft Store, Microsoft signs the package for free so Windows trusts it under **Smart App Control** and **SmartScreen** with automatic updates. *(Direct `.appx` downloads from GitHub are unsigned and meant for Store ingestion, not end-user sideloading.)*"
      )
    }
    winInstallLines.push(
      "- **GitHub `.exe` Installer / Portable `.zip` (Unsigned Preview/Release):** Downloading and running `RayuCode-...-win-<arch>-setup.exe` or extracting `RayuCode-...-win-<arch>.zip` (`RayuCode.exe`) directly from GitHub — or via `irm https://rayucode.com/install-desktop.ps1 | iex` — is **unsigned** until SignPath Foundation / Authenticode secrets are configured. On Windows 11 PCs with **Smart App Control** enabled, unsigned `.exe` files are blocked with error `4551` (no *Run anyway* button); on PCs with only SmartScreen, click **More info → Run anyway** after verifying `SHA256SUMS`."
    )
  }

  const lines = [
    `# RayuCode Desktop ${tag}${prerelease ? " (Preview)" : ""}`,
    "",
    `- **Desktop Version:** \`${semver}\``,
    `- **Bundled Rust Engine:** [\`${engineRepo}@${engineVersion}\`](https://github.com/${engineRepo}/releases/tag/${engineVersion}) (SHA-256 verified before bundling; Desktop tracks \`latest\` and auto-updates at runtime)`,
    "",
    "## Package Verification & Signing Status",
    "",
    "| Platform | Formats Included | Architectures | Signature / OS Trust Status |",
    "|---|---|---|---|",
    `| **macOS** | \`.dmg\`, \`.zip\` | Apple Silicon (\`arm64\`), Intel (\`x64\`) | ${macStatusBadge} |`,
    `| **Windows (Installer & Portable)** | NSIS \`.exe\`, Portable \`.zip\` | \`x64\`, \`arm64\` | ${winExeStatusBadge} |`,
    `| **Windows (Store Package)** | Store \`.appx\` (MSIX-compatible) | \`x64\`, \`arm64\` | ${winStoreStatusBadge} |`,
    `| **Linux** | \`.AppImage\`, \`.tar.gz\`, \`.deb\` (Debian/Ubuntu), \`.rpm\` (Fedora/RHEL) | \`x64\`, \`arm64\` | Standard Linux packages (no Gatekeeper/SmartScreen prompt); verify via \`SHA256SUMS\` |`,
    "",
    "## Installation Notes",
    "",
    "### Quick Terminal Install (All Platforms)",
    "",
    "- **macOS & Linux** (always resolves the latest verified release, verifies `SHA256SUMS`, and upgrades existing installs cleanly):",
    "  ```bash",
    "  curl -fsSL https://rayucode.com/desktop | bash",
    "  ```",
    `- *(Pin to this exact version: \`curl -fsSL https://github.com/${appRepo}/releases/download/${tag}/install-desktop.sh | bash -s -- --version ${tag}\`)*`,
    "- **Windows (PowerShell):**",
    "  ```powershell",
    "  irm https://rayucode.com/install-desktop.ps1 | iex",
    "  ```",
    ...(cleanStoreId
      ? [
          "- **Windows (Microsoft Store / WinGet):**",
          "  ```powershell",
          `  winget install --id ${cleanStoreId} --source msstore --accept-package-agreements --accept-source-agreements`,
          "  ```",
        ]
      : []),
    "",
    "### macOS",
    macSigned
      ? "- Or open the `.dmg` for your architecture (`arm64` for Apple Silicon, `x64` for Intel) and drag **RayuCode** to Applications."
      : [
          "- **Important:** Direct browser downloads of `.dmg`/`.zip` in this release are **unsigned** (no paid Apple Developer certificate yet), so macOS Gatekeeper will show an unverified-developer warning.",
          "- **Recommended terminal install** (`https://rayucode.com/desktop` verifies `SHA256SUMS`, installs/upgrades `/Applications/RayuCode.app`, and avoids browser quarantine):",
          "  ```bash",
          "  curl -fsSL https://rayucode.com/desktop | bash",
          "  ```",
          "- Or if you downloaded the `.dmg` manually: copy **RayuCode.app** to `/Applications`, then right-click → **Open** (or System Settings → Privacy & Security → **Open Anyway**).",
        ].join("\n"),
    "",
    "### Windows",
    ...winInstallLines,
    "",
    "### Linux (Ubuntu / Debian / Fedora / AppImage / Portable Tarball)",
    "- **One-line AppImage install (no `sudo` required):** `curl -fsSL https://rayucode.com/desktop | bash`",
    "- **Portable `.tar.gz` binary archive:** `curl -fsSL https://rayucode.com/desktop | bash -s -- --format tar.gz` (or extract manually with `tar -xzf RayuCode-*.tar.gz`)",
    "- **Fedora / RHEL:** `curl -fsSL https://rayucode.com/desktop | bash -s -- --format rpm` (or `sudo dnf install ./RayuCode-*.rpm`)",
    "- **Debian / Ubuntu:** `curl -fsSL https://rayucode.com/desktop | bash -s -- --format deb` (or `sudo apt install ./RayuCode-*.deb`)",
    "- **Manual AppImage:** `chmod +x RayuCode-*.AppImage && ./RayuCode-*.AppImage`",
    "",
    "## Checksum Verification (`SHA256SUMS`)",
    "",
    "```bash",
    `curl -fsSLO https://github.com/${appRepo}/releases/download/${tag}/SHA256SUMS`,
    "sha256sum -c --ignore-missing SHA256SUMS",
    "```",
    "",
  ]

  if (files.length > 0) {
    lines.push("### Release Assets", "")
    for (const f of files) {
      lines.push(`- \`${f}\``)
    }
    lines.push("")
  }

  return lines.join("\n")
}

function main() {
  const tag = getArg("--tag", "v0.1.0")
  const semver = getArg("--semver", tag.replace(/^v/, ""))
  const engineRepo = getArg("--engine-repo", "Choeng-Rayu/rayucode-v2")
  const engineVersion = getArg("--engine-version", "v3.0.10")
  const prerelease = getArg("--prerelease", "false") === "true"
  const stagingDir = getArg("--staging-dir", "staging")
  const outPath = getArg("--out", "release-notes.md")
  const msStoreProductId = getArg(
    "--ms-store-product-id",
    process.env.MS_STORE_PRODUCT_ID || ""
  )
  const appRepo = process.env.GITHUB_REPOSITORY || "Choeng-Rayu/rayucode-app"

  const statuses = readSigningStatuses(stagingDir)
  const files = fs.existsSync(stagingDir)
    ? fs
        .readdirSync(stagingDir)
        .filter((f) => !f.startsWith("signing-status-"))
        .sort()
    : []

  const markdown = renderReleaseNotes({
    tag,
    semver,
    engineRepo,
    engineVersion,
    prerelease,
    appRepo,
    msStoreProductId,
    statuses,
    files,
  })

  fs.writeFileSync(outPath, markdown, "utf8")
  console.log(`Wrote release notes to ${outPath}`)
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntrypoint) {
  main()
}
