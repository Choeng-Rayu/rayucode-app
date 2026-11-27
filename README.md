# RayuCode Desktop

Cross-platform Electron + React 19 + TypeScript desktop client for **RayuCode**, backed by the shared Rust `rayu` daemon engine from [`Choeng-Rayu/rayucode-v2`](https://github.com/Choeng-Rayu/rayucode-v2).

---

## Engine Sharing Architecture

- **Rust Engine & Protocol (`Choeng-Rayu/rayucode-v2`):** Compiles and publishes the `rayu` binary for all 6 targets (`darwin-arm64`, `darwin-x64`, `windows-x64`, `windows-arm64`, `linux-x64`, `linux-arm64`) with `SHA256SUMS`, plus the shared TypeScript packages (`@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, `@rayu-dev/rayucode-ui`).
- **Desktop Client (`Choeng-Rayu/rayucode-app`):** Pins the tested engine release in [`engine.json`](./engine.json), builds the shared TS packages into `.engine/`, downloads & SHA-256 verifies the prebuilt Rust binary into `resources/bin/<os>-<arch>/`, and packages installers across macOS, Windows, and Linux.

---

## Local Development

```bash
# 1. Sync shared TS engine packages (uses sibling ../rayucode-v2 when present,
#    or clones pinned tag from GitHub into .engine/)
node scripts/sync-engine.mjs

# 2. Install workspace dependencies & build shared engine packages
pnpm install
pnpm build:engine

# 3. Run typecheck, lint, design-token audit, tests, and Vite/Electron builds
pnpm verify

# 4. Run Vite dev server (localhost:5173) or full Electron app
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
| **Windows (Microsoft Store)** | Store `.appx` (MSIX-compatible) | **Zero SmartScreen warning when installed from the Microsoft Store** — Microsoft signs the package for **$0** after free Individual account registration at [`storedeveloper.microsoft.com`](https://storedeveloper.microsoft.com). *(Raw GitHub `.appx` builds are unsigned until ingested by Partner Center.)* |
| **Windows (`.exe` Installer / Portable `.zip`)** | NSIS `RayuCode-...-setup.exe`, Portable `RayuCode-...-win-<arch>.zip` + `install-desktop.ps1` | **Unsigned in $0 builds** — direct browser downloads trigger **Windows SmartScreen** until `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` secrets are added to GitHub Actions. |
| **macOS** | `.dmg`, `.zip` + `install-desktop.sh` | **Unsigned (ad-hoc signed) in $0 builds** — direct browser `.dmg` downloads trigger **Apple Gatekeeper** until paid Apple Developer signing + notarization secrets are configured. Installing via `curl -fsSL https://rayucode.com/desktop \| bash` downloads the verified `.zip` and avoids browser quarantine. |

See [docs/RELEASE_CICD.md](./docs/RELEASE_CICD.md) for the complete release guide, Microsoft Store submission steps, and optional future signing secrets.
