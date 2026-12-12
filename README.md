# RayuCode Clients (Desktop & VS Code)

Cross-platform React 19 + TypeScript clients for **RayuCode** — **RayuCode Desktop** (Electron) and **RayuCode for VS Code** (`vscode/`) — backed by the shared Rust `rayu` daemon engine from [`Choeng-Rayu/rayucode-v2`](https://github.com/Choeng-Rayu/rayucode-v2).

---

## Engine Sharing Architecture

- **Rust Engine & Protocol (`Choeng-Rayu/rayucode-v2`):** Compiles and publishes the `rayu` binary for all 6 targets (`darwin-arm64`, `darwin-x64`, `windows-x64`, `windows-arm64`, `linux-x64`, `linux-arm64`) with `SHA256SUMS`, plus the shared TypeScript packages (`@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, `@rayu-dev/rayucode-ui`).
- **Desktop Client (`src/`, `electron/`):** Pins the tested engine release in [`engine.json`](./engine.json), builds the shared TS packages into `.engine/`, bundles the SHA-256 verified Rust binary into `resources/bin/<os>-<arch>/`, and packages installers across macOS, Windows, and Linux with built-in auto-update.
- **VS Code Extension (`vscode/`):** Shares the same workspace, React/design-token system, and `.engine/` TypeScript packages. On first launch (when no `rayu` CLI is found) it automatically downloads and SHA-256 verifies the matching Rust `rayu` binary from `Choeng-Rayu/rayucode-v2` GitHub Releases, and automatically checks for and applies new engine releases in the background. See [how-to-release-vscode.md](./how-to-release-vscode.md).

---

## Local Development

```bash
# 1. Sync shared TS engine packages (uses sibling ../rayucode-v2 when present,
#    or clones pinned tag from GitHub into .engine/)
node scripts/sync-engine.mjs

# 2. Install workspace dependencies & build shared engine packages
pnpm install
pnpm build:engine

# 3. Run Desktop verification gate (typecheck, lint, design tokens, tests, Vite/Electron build)
pnpm verify

# 4. Run VS Code extension verification gate & VSIX packaging
pnpm verify:vscode
pnpm package:vscode

# 5. Run Vite dev server (localhost:5173) or full Electron app
pnpm dev
# or:
pnpm dev:electron
```

To test packaging locally with the SHA-256 verified sidecar binary:

```bash
pnpm stage:binary
pnpm build
pnpm package:linux   # or package:mac / package:win on that host OS
```

---

## Cross-Platform Installation & Signing Honesty ($0 Budget vs. Signed Releases)

| Platform | GitHub Release Artifacts | Trust / Warning Behavior |
|---|---|---|
| **Linux** | `.AppImage`, `.tar.gz`, `.deb` (Debian/Ubuntu), `.rpm` (Fedora/RHEL) | **No OS security popup.** Verify checksums with `sha256sum -c --ignore-missing SHA256SUMS`, or install via `curl -fsSL https://rayucode.com/desktop \| bash`. |
| **Windows (Microsoft Store)** | Store `.appx` (MSIX-compatible) | **Zero Smart App Control / SmartScreen warnings when installed from the Microsoft Store** — Microsoft signs the package for **$0** after free Individual account registration at [`storedeveloper.microsoft.com`](https://storedeveloper.microsoft.com). *(Raw GitHub `.appx` builds are unsigned for Partner Center ingestion.)* |
| **Windows (`.exe` Installer / Portable `.zip`)** | NSIS `RayuCode-...-setup.exe`, Portable `RayuCode-...-win-<arch>.zip` + `install-desktop.ps1` | **$0 Authenticode signing ready via SignPath Foundation** (automatically enabled once `SIGNPATH_API_TOKEN` + `SIGNPATH_ORGANIZATION_ID` are set in GitHub Actions; passes Windows 11 Smart App Control & SmartScreen). Until configured, direct `.exe`/`.zip` builds are **unsigned** and blocked on PCs with Smart App Control enabled. |
| **macOS** | `.dmg`, `.zip` + `install-desktop.sh` | **Unsigned (ad-hoc signed) in $0 builds** — direct browser `.dmg` downloads trigger **Apple Gatekeeper** until paid Apple Developer signing + notarization secrets are configured. Installing via `curl -fsSL https://rayucode.com/desktop \| bash` downloads the verified `.zip` and avoids browser quarantine. |

## Code Signing

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). See [CODE_SIGNING_POLICY.md](./CODE_SIGNING_POLICY.md) and [docs/RELEASE_CICD.md](./docs/RELEASE_CICD.md) for the signing scope, Microsoft Store submission steps, and CI configuration.
