#!/usr/bin/env node
/**
 * Generates transparent, accurate GitHub Release notes from per-target signing
 * status JSON files (`signing-status-*.json`) and `SHA256SUMS`.
 *
 * Strictly distinguishes unsigned GitHub builds from Microsoft Store-signed
 * AppX/MSIX packages and Linux builds. Never claims unsigned macOS or Windows
 * executables are warning-free.
 */

import fs from "node:fs"
import path from "node:path"

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1]
  }
  return fallback
}

function readSigningStatuses(stagingDir) {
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

function main() {
  const tag = getArg("--tag", "v0.1.0")
  const semver = getArg("--semver", tag.replace(/^v/, ""))
  const engineRepo = getArg("--engine-repo", "Choeng-Rayu/rayucode-v2")
  const engineVersion = getArg("--engine-version", "v3.0.10")
  const prerelease = getArg("--prerelease", "false") === "true"
  const stagingDir = getArg("--staging-dir", "staging")
  const outPath = getArg("--out", "release-notes.md")
  const appRepo = process.env.GITHUB_REPOSITORY || "Choeng-Rayu/rayucode-app"

  const statuses = readSigningStatuses(stagingDir)
  const files = fs.existsSync(stagingDir)
    ? fs
        .readdirSync(stagingDir)
        .filter((f) => !f.startsWith("signing-status-"))
        .sort()
    : []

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
  const winSigned = ["win-x64", "win-arm64"].every(
    (k) => statuses[k]?.mode === "signed"
  )

  const macStatusBadge = macSigned
    ? "Signed (Developer ID) + Apple Notarized"
    : macCertOnly
      ? "Signed (Developer ID, unnotarized — Gatekeeper may still warn on direct .dmg download)"
      : "Unsigned (Ad-hoc signed only — browser-downloaded .dmg/.zip triggers Apple Gatekeeper)"

  const winExeStatusBadge = winSigned
    ? "Signed (Authenticode certificate)"
    : "Unsigned (Triggers Windows SmartScreen warning when downloaded from browser)"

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
    `| **Windows (Store Package)** | Store \`.appx\` (MSIX-compatible) | \`x64\`, \`arm64\` | Unsigned in GitHub Release; **officially signed by Microsoft ($0)** when distributed through Microsoft Store Partner Center (no SmartScreen warning from the Store) |`,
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
    winSigned
      ? "- Run `RayuCode-...-setup.exe` or extract the portable `RayuCode-...-win-<arch>.zip` (`RayuCode.exe`), or install via `irm https://rayucode.com/install-desktop.ps1 | iex` (pass `-Portable` for `.zip`)."
      : [
          "- **Microsoft Store (`.appx`):** When installed via the Microsoft Store, Microsoft signs the package for free so Windows trusts it with **no SmartScreen popup** and automatic updates. *(Direct `.appx` downloads from GitHub are unsigned and meant for Store ingestion or local developer self-signed testing, not general end-user sideloading.)*",
          "- **GitHub `.exe` Installer / Portable `.zip` (Unsigned Preview/Release):** Downloading and running `RayuCode-...-win-<arch>-setup.exe` or extracting `RayuCode-...-win-<arch>.zip` (`RayuCode.exe`) directly from GitHub — or via `irm https://rayucode.com/install-desktop.ps1 | iex` (`-Portable` for `.zip`) — will trigger **Windows SmartScreen** (*\"Windows protected your PC\"*) until an Authenticode certificate is configured in CI Secrets. Click **More info → Run anyway** only after verifying the SHA-256 checksum below (automatically verified by `install-desktop.ps1`).",
        ].join("\n"),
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

  fs.writeFileSync(outPath, lines.join("\n"), "utf8")
  console.log(`Wrote release notes to ${outPath}`)
}

main()
