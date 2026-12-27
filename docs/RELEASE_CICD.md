# RayuCode Desktop — Cross-Platform Release & CI/CD Guide

This document explains how [`Choeng-Rayu/rayucode-app`](https://github.com/Choeng-Rayu/rayucode-app) builds and releases RayuCode Desktop across all **6 platform/architecture targets** (`macOS arm64/x64`, `Windows x64/arm64`, `Linux x64/arm64`) on a **$0 budget**, while staying ready to auto-enable paid code signing & notarization later with zero workflow changes.

---

## 1. Architecture Overview

1. **No Rust Compilation in `rayucode-app` CI (Latest by Default):**
   [`engine.json`](../engine.json) defaults to `"version": "latest"` against [`Choeng-Rayu/rayucode-v2`](https://github.com/Choeng-Rayu/rayucode-v2) so builds never stay stuck on a stale pinned engine release.
   - [`scripts/resolve-release-version.mjs`](../scripts/resolve-release-version.mjs) resolves `"latest"` **once** in the release `prepare` job (fail-closed across all 6 targets: `SHA256SUMS` plus every platform asset must be downloadable) and passes that single concrete tag to every matrix job.
   - [`scripts/sync-engine.mjs`](../scripts/sync-engine.mjs) fetches `@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, and `@rayu-dev/rayucode-ui` at that tag (or from sibling `../rayucode-v2` locally).
   - [`scripts/stage-rayu-binary.mjs`](../scripts/stage-rayu-binary.mjs) downloads `SHA256SUMS` + the target `rayu` / `rayu.exe` binary from `rayucode-v2` Releases, fails closed on any checksum mismatch, and stages it into `resources/bin/<os>-<arch>/`.
   - Packaged Desktop apps also stamp `bundledVersion` alongside `"version": "latest"` and automatically download/upgrade to newer `rayucode-v2` releases at runtime (plus a manual **Check & update engine** action in Settings and About).
   - `pnpm engine:latest` ([`scripts/use-latest-engine.mjs`](../scripts/use-latest-engine.mjs)) resolves the newest published engine release **once** locally, syncs the TypeScript packages and stages the Rust sidecar from that exact tag, and verifies both artifacts match. Pass `--pin` only when intentionally pinning a specific tag in `engine.json`.
2. **Release Channels (Preview & Stable):**
   - **Preview Release (Prerelease):** Push a tag with a prerelease suffix such as `v0.1.0-preview.1`, `v0.1.0-beta.1`, or `v0.1.0-rc.1` (or run **Release Desktop** via **Actions → Run workflow** with `prerelease: true`). Published on GitHub Releases as a **Prerelease**.
   - **Stable Release (Latest):** Push a clean SemVer tag such as `v0.1.0` (or run **Actions → Run workflow** with `prerelease: false`). Published as **Latest**.
3. **Resilient Optional Signing (`$0 Today, Upgrade Anytime`):**
   - Missing signing secrets **never** fail a release build.
   - [`electron-builder.config.mjs`](../electron-builder.config.mjs) and `.github/workflows/release.yml` inspect secrets at runtime and automatically upgrade each target's signing mode when credentials are added.

---

## 2. Generated Artifacts Across All 6 Targets

| Platform | Target Matrix | Outputs |
|---|---|---|
| **macOS Apple Silicon** | `mac-arm64` (`macos-15`) | `RayuCode-<ver>-mac-arm64.dmg`, `RayuCode-<ver>-mac-arm64.zip` |
| **macOS Intel** | `mac-x64` (`macos-15`) | `RayuCode-<ver>-mac-x64.dmg`, `RayuCode-<ver>-mac-x64.zip` |
| **Windows x64** | `win-x64` (`windows-latest`) | `RayuCode-<ver>-win-x64-setup.exe` (NSIS), `RayuCode-<ver>-win-x64.zip` (Portable), `RayuCode-<ver>-win-x64.appx` (Microsoft Store) |
| **Windows ARM64** | `win-arm64` (`windows-latest`) | `RayuCode-<ver>-win-arm64-setup.exe` (NSIS), `RayuCode-<ver>-win-arm64.zip` (Portable), `RayuCode-<ver>-win-arm64.appx` (Microsoft Store) |
| **Linux x64** | `linux-x64` (`ubuntu-latest`) | `RayuCode-<ver>-linux-x86_64.AppImage`, `RayuCode-<ver>-linux-x64.tar.gz`, `RayuCode-<ver>-linux-amd64.deb`, `RayuCode-<ver>-linux-x86_64.rpm` |
| **Linux ARM64** | `linux-arm64` (`ubuntu-24.04-arm`) | `RayuCode-<ver>-linux-arm64.AppImage`, `RayuCode-<ver>-linux-arm64.tar.gz`, `RayuCode-<ver>-linux-arm64.deb`, `RayuCode-<ver>-linux-aarch64.rpm` |

Each release also attaches:
- `SHA256SUMS` covering every installer asset
- `install-desktop.sh` for SHA-256 verified macOS & Linux terminal installation (`https://rayucode.com/desktop`)
- `install-desktop.ps1` for SHA-256 verified Windows PowerShell installation (`https://rayucode.com/install-desktop.ps1`)

---

## 3. $0 Zero-Warning Strategy & Honest Tradeoffs

### Linux (`.AppImage`, `.deb`, `.rpm` Fedora) — **$0, No OS Warning**
Direct downloads work immediately without SmartScreen or Gatekeeper popups.

### Windows — **$0 Zero-Warning via SignPath Foundation + Microsoft Store**

To eliminate Windows 11 **Smart App Control (error `4551`)** and **SmartScreen** warnings completely at **$0**, enable both free tracks below:

#### Track 1 ($0): SignPath Foundation Open-Source Authenticode Signing
Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). This signs `RayuCode.exe`, bundled `rayu.exe`, and `RayuCode-*-win-*-setup.exe` (x64 & ARM64) so `irm https://rayucode.com/install-desktop.ps1 | iex` and direct `.exe` downloads work with Smart App Control **On**:

1. Ensure GitHub MFA is enabled and [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md) is on `main`.
2. Apply at [`https://signpath.org/apply`](https://signpath.org/apply) for both `Choeng-Rayu/rayucode-v2` (Rust engine) and `Choeng-Rayu/rayucode-app` (Desktop).
3. In SignPath, create project `rayucode-app` with signing policy `release-signing` (manual approval enabled) and two Artifact Configurations:
   - **`windows-app`** (signs inner `RayuCode.exe` and unsigned `rayu.exe` for x64 + ARM64 in one request):
     ```xml
     <?xml version="1.0" encoding="utf-8"?>
     <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
       <zip-file>
         <pe-file-set>
           <include path="**/*.exe" />
           <for-each>
             <authenticode-sign />
           </for-each>
         </pe-file-set>
       </zip-file>
     </artifact-configuration>
     ```
   - **`windows-installer`** (signs both x64 and ARM64 NSIS `*-setup.exe` installers in one request):
     ```xml
     <?xml version="1.0" encoding="utf-8"?>
     <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
       <zip-file>
         <pe-file-set>
           <include path="*.exe" />
           <for-each>
             <authenticode-sign />
           </for-each>
         </pe-file-set>
       </zip-file>
     </artifact-configuration>
     ```
4. Configure GitHub Actions (**Settings → Secrets and variables → Actions**):
   - Secret: `SIGNPATH_API_TOKEN`
   - Variable: `SIGNPATH_ORGANIZATION_ID`
   - Optional variables (defaults shown): `SIGNPATH_PROJECT_SLUG=rayucode-app`, `SIGNPATH_SIGNING_POLICY_SLUG=release-signing`, `SIGNPATH_APP_ARTIFACT_CONFIGURATION_SLUG=windows-app`, `SIGNPATH_INSTALLER_ARTIFACT_CONFIGURATION_SLUG=windows-installer`
   - Variable: `WINDOWS_SIGNING_REQUIRED=true` (fail-closed guard so missing/expired credentials can never silently publish unsigned Windows installers)

#### Track 2 ($0): Microsoft Store (`.appx` / WinGet)
1. Register a free Individual developer account at [`https://storedeveloper.microsoft.com`](https://storedeveloper.microsoft.com) ($0 globally; identity verified via photo ID, no credit card needed).
2. Reserve **RayuCode** in Microsoft Partner Center and copy your Store identity values into **GitHub Repository Variables** (**Settings → Secrets and variables → Actions → Variables**):
   - `MS_STORE_IDENTITY_NAME` (from Partner Center `Package/Identity/Name`)
   - `MS_STORE_PUBLISHER` (from Partner Center `Package/Identity/Publisher`, e.g. `CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX`)
   - `MS_STORE_PUBLISHER_DISPLAY_NAME` (your Partner Center publisher display name)
   - `MS_STORE_APPLICATION_ID` (default: `RayuCode`)
   - `MS_STORE_PRODUCT_ID` (the Store Product ID, e.g. `9N...` — once set, release notes automatically publish the one-command `winget install --id <ID> --source msstore` installer)
3. Upload the isolated unsigned `.appx` (`x64` and `arm64`, built with `RAYU_SKIP_WIN_SIGN=1` so `MS_STORE_PUBLISHER` is never overwritten) produced by GitHub Releases to Partner Center. **Microsoft signs and hosts it for $0**, passing Smart App Control and SmartScreen immediately with automatic Store updates.

Windows trusts this app because of its package. A file outside of the package has no signature, even if it is a copy. So the app from the Store runs the `rayu.exe` inside its package and never downloads one: a new engine reaches these users with the next version of the app.

> **Direct GitHub `.exe` before SignPath is active:** Until `SIGNPATH_API_TOKEN` (or Azure/PFX credentials) are configured, `RayuCode-...-setup.exe` is **unsigned** — Windows 11 Smart App Control blocks unsigned `.exe` files with error `4551`, and SmartScreen warns on browser downloads. Do not represent unsigned `.exe` downloads as warning-free.

### macOS — **$0 Terminal Installer Workaround vs. Future Apple Notarization**
- Direct browser `.dmg`/`.zip` downloads without a paid **$99/year Apple Developer Program** membership are **unsigned (ad-hoc signed only via `codesign --force --deep --sign -`)** so Apple Silicon launches properly, but macOS Gatekeeper **will warn** when downloaded via Safari/Chrome.
- Users on `$0` macOS builds can either:
  - Install via [`scripts/install-desktop.sh`](../scripts/install-desktop.sh) (`curl -fsSL ... | bash`), which verifies `SHA256SUMS` and avoids browser quarantine, or
  - Right-click `RayuCode.app` → **Open** (or System Settings → Privacy & Security → **Open Anyway**).

---

## 4. Upgrading to Full Paid Signing Later (Zero Workflow Rewrites)

Add these **Repository Secrets** in GitHub (**Settings → Secrets and variables → Actions → Secrets**) whenever ready — the next tag or `workflow_dispatch` build automatically enables full signing:

### Optional Apple Developer Signing & Notarization Secrets
| Secret Name | Value |
|---|---|
| `APPLE_CSC_LINK` | Base64-encoded Developer ID Application `.p12` certificate (`base64 -i cert.p12`) |
| `APPLE_CSC_KEY_PASSWORD` | Password protecting the `.p12` file |
| `APPLE_API_KEY` | Contents of App Store Connect `AuthKey_XXXXXX.p8` file *(recommended)* |
| `APPLE_API_KEY_ID` | App Store Connect API Key ID (10 characters) |
| `APPLE_API_ISSUER` | App Store Connect Issuer UUID |

*(Alternatively, instead of `APPLE_API_KEY`/`_ID`/`_ISSUER`, you may set `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`.)*

When `APPLE_CSC_LINK` + `APPLE_CSC_KEY_PASSWORD` are set, [`electron-builder.config.mjs`](../electron-builder.config.mjs) automatically enables `hardenedRuntime: true`, `build/entitlements.mac.plist`, and notarization when API credentials are also present.

### Optional Windows Authenticode Signing Secrets
| Secret Name | Value |
|---|---|
| `WIN_CSC_LINK` | Base64-encoded Windows code-signing `.pfx`/`.p12` certificate |
| `WIN_CSC_KEY_PASSWORD` | Password protecting the certificate |

When `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` are set, NSIS `.exe` and executables are signed automatically. Missing secrets never abort any job.

---

## 5. Cutting a Release

```bash
# Bump version / update pinned engine in engine.json if needed, verify locally:
node scripts/sync-engine.mjs
pnpm install && pnpm build:engine && pnpm verify

# Or: build against the newest published engine instead of the pin (resolves once,
# syncs SDK + stages the binary from the same tag; --pin also writes engine.json):
pnpm engine:latest            # engine.json unchanged
pnpm engine:latest:pin         # also pins engine.json to the resolved tag
pnpm install && pnpm build:engine

# Preview release (published as GitHub Prerelease):
git tag v0.1.0-preview.1
git push origin v0.1.0-preview.1

# Stable release (published as Latest GitHub Release):
git tag v0.1.0
git push origin v0.1.0
```
