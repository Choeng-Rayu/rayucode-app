# Code Signing Policy (`rayucode-app`)

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Scope of Signed Artifacts

This policy applies to official Windows Desktop release binaries built from the public [`Choeng-Rayu/rayucode-app`](https://github.com/Choeng-Rayu/rayucode-app) repository (MIT license):

- `RayuCode.exe` (x64 and ARM64 Electron application binaries, packed into both NSIS installers and portable `.zip` archives)
- `RayuCode-<version>-win-x64-setup.exe` and `RayuCode-<version>-win-arm64-setup.exe` (NSIS setup installers)
- Bundled `resources/bin/rayu.exe` (compiled from our companion MIT repository [`Choeng-Rayu/rayucode-v2`](https://github.com/Choeng-Rayu/rayucode-v2) and SHA-256 verified against `SHA256SUMS` before packaging)

Third-party runtime libraries distributed by upstream Electron/Chromium are excluded from signing under this policy. Because the open-source certificate is issued to the SignPath Foundation, Windows displays **SignPath Foundation** as the verified publisher.

Microsoft Store packages (`RayuCode-<version>-win-x64.appx` and `RayuCode-<version>-win-arm64.appx`) are packaged unsigned in CI and signed directly by Microsoft upon Microsoft Store Partner Center ingestion.

## Build Provenance & Signing Pipeline

- All signed Windows binaries are built exclusively on GitHub-hosted `windows-latest` runners in [`.github/workflows/release.yml`](.github/workflows/release.yml) from tagged commits on `main` with frozen dependencies (`pnpm install --frozen-lockfile`).
- Windows executables are signed in two auditable stages via `signpath/github-action-submit-signing-request@v3`:
  1. `windows-app` — signs the unpacked `RayuCode.exe` binaries (and bundled `rayu.exe` if not already signed).
  2. `windows-installer` — signs the NSIS setup installers built from the signed prepackaged directories.
- Production signing uses the `release-signing` policy, requiring explicit human approval by a designated Approver after reviewing the workflow run and commit SHA.
- Before release publication, CI verifies `Get-AuthenticodeSignature` (`Status == Valid` with an RFC 3161 timestamp) on every inner executable and NSIS installer.

## Team Roles & Security Controls

All Committers, Reviewers, and Approvers must maintain active multi-factor authentication (MFA) on both GitHub and SignPath.

| Role | Responsibility | Members |
|---|---|---|
| **Committers / Authors** | Author code, maintain dependencies, and cut releases on `main` | Repository maintainers (`Choeng-Rayu`) |
| **Reviewers** | Review pull requests, release workflows, and dependency updates | Repository maintainers (`Choeng-Rayu`) |
| **Approvers** | Inspect GitHub Actions build provenance and approve `release-signing` requests in SignPath | Repository owner (`Choeng-Rayu`) |

## Privacy & Telemetry

RayuCode Desktop does not collect or transmit personal data without clear notice and user control. Users can disable optional telemetry at any time (`RAYU_NO_TELEMETRY=1` or in Settings).

## Reporting Security Issues

If you discover a security vulnerability or suspect a compromised release artifact, please open a private security advisory on GitHub Security Advisories for `Choeng-Rayu/rayucode-app` and verify hashes against `SHA256SUMS`.
