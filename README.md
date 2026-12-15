# RayuCode Clients (Desktop & VS Code)

Cross-platform React 19 + TypeScript clients for **RayuCode** — **RayuCode Desktop** (Electron) and **RayuCode for VS Code** (`vscode/`) — backed by the shared Rust `rayu` daemon engine from [`Choeng-Rayu/rayucode-v2`](https://github.com/Choeng-Rayu/rayucode-v2).

---

## Engine Sharing Architecture

- **Rust Engine & Protocol (`Choeng-Rayu/rayucode-v2`):** Compiles and publishes the `rayu` binary for all 6 targets (`darwin-arm64`, `darwin-x64`, `windows-x64`, `windows-arm64`, `linux-x64`, `linux-arm64`) with `SHA256SUMS`, plus the shared TypeScript packages (`@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, `@rayu-dev/rayucode-ui`).
- **Desktop Client (`src/`, `electron/`, `packages/message-ui/`):** Tracks `"version": "latest"` by default in [`engine.json`](./engine.json) (release CI resolves `"latest"` once and stamps `bundledVersion`, while `.github/workflows/bump-engine.yml` skips pinned PR bumps when tracking `"latest"`), builds the shared TS packages into `.engine/`, bundles the SHA-256 verified Rust binary into `resources/bin/<os>-<arch>/`, and packages installers across macOS, Windows, and Linux with built-in auto-update (`upgrade_runtime_v1` + desktop delta patches).
- **VS Code Extension (`vscode/`):** Shares the same workspace, React/design-token system, and `.engine/` TypeScript packages. On first launch (when no `rayu` CLI is found) it automatically downloads and SHA-256 verifies the matching Rust `rayu` binary from `Choeng-Rayu/rayucode-v2` GitHub Releases, and automatically checks for and applies new engine releases in the background. See [how-to-release-vscode.md](./how-to-release-vscode.md).
- **End-User Documentation:** See the [RayuCode Desktop Guide](https://rayucode.com/docs/08-desktop-app) (source in [`Rayu-Code/RayuCode-Docs`](https://github.com/Rayu-Code/RayuCode-Docs)).

---

## Local Development

```bash
# 1. Sync shared TS engine packages (uses sibling ../rayucode-v2 when present,
#    or resolves & clones engine.json's configured version into .engine/)
node scripts/sync-engine.mjs

# 2. Install workspace dependencies & build shared engine packages
pnpm install
pnpm build:engine

# Optional: resolve the newest published engine tag ONCE and sync TS packages +
# stage the matching Rust sidecar binary together (pass :pin to write engine.json)
pnpm engine:latest
# or:
pnpm engine:latest:pin

# 3. Run Desktop verification gate (typecheck, lint, design tokens, tests, Vite/Electron build)
pnpm verify

# 4. Run VS Code extension verification gate & VSIX packaging
pnpm verify:vscode
pnpm package:vscode

# 5. Run Vite browser dev server (http://127.0.0.1:5173 with /__rayu_dev/* Node bridge)
pnpm dev

# Or build dist/ + dist-electron/ and launch the Electron Desktop app (loads dist/index.html)
pnpm dev:electron

# Or point Electron at the live Vite dev server for renderer HMR:
# Terminal 1: pnpm dev
# Terminal 2: pnpm build:electron && VITE_DEV_SERVER_URL=http://127.0.0.1:5173 pnpm exec electron .
```

**Local Engine Binary Discovery:** In unpackaged development (`electron/daemon-client.ts`), Desktop checks `RAYU_BINARY` first, then automatically picks the newest binary in `../rayucode-v2/target/{selfdev,release,debug}/rayu` (`rayu.exe` on Windows) before falling back to `~/.rayu/builds/` or `PATH`.

To test packaging locally with the SHA-256 verified sidecar binary:

```bash
pnpm stage:binary
pnpm build
pnpm package:linux   # or package:mac / package:win on that host OS
```

---

## Desktop Architecture & Developer Guide

- **Process & Security Model:** Sandboxed Electron 45 renderer (`src/`, React 19 + Tailwind v4 + Vite 8 + `@rayu-dev/rayucode-message-ui`) communicating with Electron Main (`electron/main.ts`) exclusively over `window.rayu` (`electron/preload.cjs`). Every `ipcMain.handle` channel enforces origin validation (`assertTrustedSender`), `<webview>` panes strip `preload` and enforce sandbox/URL guards, and local media previews stream over token-gated `rayu-media://`.
- **Shared Daemon & `api-bridge` (`v1.21`):** Desktop connects to `sharedApiSocketPath()` (`base_runtime_dir()/rayu-api.sock` or Windows named pipe), spawning `rayu --no-update api-bridge --api-socket <socket>` under a cross-product lock (`electron/shared/shared-bridge-spawn.ts`, stripping `RAYU_PRODUCT`) and sending `Hello.product = "desktop"` per connection. Older `< v1.21` daemons without `shared_daemon_v1` fall back to an isolated `~/.rayu/desktop-instance` launch.
- **Auth & Local Storage:** When the daemon advertises `product_isolation` + `product:desktop`, Desktop OAuth state lives in `~/.rayu/auth/desktop.json` (`RAYU_AUTH_CONFIG_DIR` / `RAYU_HOME` / `RAYU_CONFIG_DIR` overrides apply) and redeems browser loopback tokens at `/desktop/token`; `RAYU_API_KEY` is stored in `<appConfigDir>/rayu.env`. Desktop UI state (`desktop-settings.json`, `desktop-workspaces.json`, `desktop-sidebar.json`, `desktop-window-bounds.json`, `desktop-update-state.json`) lives under the OS app config directory (`~/.config/rayucode` on Linux, `~/Library/Application Support/rayucode` on macOS, `%APPDATA%\rayu\config\rayucode` / `%APPDATA%\rayucode` on Windows), while `<authDir>/desktop-sessions.json` caches session metadata.
- **Developer References:** [AGENTS.md](./AGENTS.md), [DESIGN.md](./DESIGN.md), [docs/RELEASE_CICD.md](./docs/RELEASE_CICD.md), [docs/DESKTOP_FUNCTION_TEST_MATRIX.md](./docs/DESKTOP_FUNCTION_TEST_MATRIX.md), and [docs/QA_AUDIT_DESKTOP_2026-12-10.md](./docs/QA_AUDIT_DESKTOP_2026-12-10.md).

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
