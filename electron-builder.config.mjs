/**
 * Dynamic electron-builder configuration for RayuCode Desktop.
 *
 * Designed for $0 builds (SignPath Foundation OSS signing + Microsoft Store
 * free `.appx` signing) while also supporting optional Apple Developer signing
 * + notarization, Azure Artifact Signing, or legacy PFX certificates when CI
 * secrets are populated.
 *
 * Set `RAYU_SKIP_WIN_SIGN=1` when building Microsoft Store `.appx` packages or
 * intermediate SignPath `--dir` / `--prepackaged` passes so electron-builder
 * does not overwrite `appx.publisher` (`MS_STORE_PUBLISHER`) or mutate already
 * SignPath-signed executables.
 */

const RENDERER_ONLY_NODE_MODULES = [
  "@rayu-dev/rayucode-message-ui",
  "@rayu-dev/rayucode-ui",
  "@radix-ui",
  "@shikijs",
  "@tanstack",
  "@xterm",
  "class-variance-authority",
  "clsx",
  "cn",
  "highlight.js",
  "lucide-react",
  "oniguruma-to-es",
  "qrcode.react",
  "radix-ui",
  "react",
  "react-dom",
  "rehype-stringify",
  "remark-gfm",
  "remark-parse",
  "remark-rehype",
  "shiki",
  "sonner",
  "tailwind-merge",
  "unified",
  "vscode-oniguruma",
  "vscode-textmate",
  "zustand",
]

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {import("electron-builder").Configuration}
 */
export function buildElectronBuilderConfig(env = process.env) {
  const hasMacCert = Boolean(env.CSC_LINK && env.CSC_KEY_PASSWORD)

  const hasMacNotarize =
    hasMacCert &&
    Boolean(
      (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) ||
        (env.APPLE_ID &&
          env.APPLE_APP_SPECIFIC_PASSWORD &&
          env.APPLE_TEAM_ID) ||
        (env.APPLE_KEYCHAIN && env.APPLE_KEYCHAIN_PROFILE)
    )

  const skipWinSign = env.RAYU_SKIP_WIN_SIGN === "1"

  const hasWinAzureSigning =
    !skipWinSign &&
    Boolean(
      env.AZURE_TENANT_ID &&
        env.AZURE_CLIENT_ID &&
        env.AZURE_CLIENT_SECRET &&
        env.AZURE_SIGNING_ENDPOINT &&
        env.AZURE_SIGNING_ACCOUNT &&
        env.AZURE_SIGNING_PROFILE &&
        env.AZURE_SIGNING_PUBLISHER_NAME
    )

  const hasWinCert =
    !skipWinSign &&
    (hasWinAzureSigning ||
      Boolean(
        (env.WIN_CSC_LINK && env.WIN_CSC_KEY_PASSWORD) ||
          (env.CSC_LINK && env.CSC_KEY_PASSWORD)
      ))

  /** @type {import("electron-builder").Configuration} */
  return {
    appId: "dev.rayu.rayucode",
    productName: "RayuCode",
    copyright: "Copyright © 2026 Rayu",
    forceCodeSigning: false,
    asar: true,

    directories: {
      buildResources: "build",
      output: "release",
    },

    files: [
      "dist/**/*",
      "dist-electron/**/*",
      "package.json",
      "engine.json",
      "!**/node_modules/*/{CHANGELOG.md,README.md,README,readme.md,readme}",
      "!**/node_modules/.bin",
      "!**/node_modules/**/*.{d.ts,d.ts.map,js.map,mjs.map,cjs.map}",
      // Frontend UI dependencies are already tree-shaken and bundled into `dist/`
      // by Vite; excluding them from `app.asar` removes ~70+ MB of dead weight
      // and keeps delta / app.asar updates tiny.
      ...RENDERER_ONLY_NODE_MODULES.map((pkg) => `!**/node_modules/${pkg}/**/*`),
    ],

    // Bundle the compiled Rust `rayu` CLI sidecar and icons outside app.asar
    // Staged per platform+arch by `node scripts/stage-rayu-binary.mjs`
    extraResources: [
      {
        from: "resources/bin/${os}-${arch}",
        to: "bin",
        filter: ["**/*"],
      },
      {
        from: "build/icon.png",
        to: "icon.png",
      },
      {
        from: "build/icons",
        to: "icons",
        filter: ["*.png"],
      },
    ],

    afterPack: "scripts/after-pack.mjs",

    mac: {
      category: "public.app-category.developer-tools",
      extendInfo: {
        NSMicrophoneUsageDescription:
          "RayuCode uses the microphone when you start voice dictation.",
      },
      icon: "build/icon.icns",
      artifactName: "RayuCode-${version}-mac-${arch}.${ext}",
      ...(hasMacCert
        ? {
            hardenedRuntime: true,
            gatekeeperAssess: false,
            entitlements: "build/entitlements.mac.plist",
            entitlementsInherit: "build/entitlements.mac.plist",
            notarize: hasMacNotarize,
          }
        : {
            identity: null,
            hardenedRuntime: false,
            gatekeeperAssess: false,
            notarize: false,
          }),
      target: [
        { target: "dmg", arch: ["arm64", "x64"] },
        { target: "zip", arch: ["arm64", "x64"] },
      ],
    },

    dmg: {
      title: "RayuCode",
      contents: [
        { x: 130, y: 220 },
        { x: 410, y: 220, type: "link", path: "/Applications" },
      ],
    },

    win: {
      icon: "build/icon.ico",
      artifactName: "RayuCode-${version}-win-${arch}.${ext}",
      signExecutable: hasWinCert,
      ...(hasWinAzureSigning
        ? {
            azureSignOptions: {
              publisherName: env.AZURE_SIGNING_PUBLISHER_NAME,
              endpoint: env.AZURE_SIGNING_ENDPOINT,
              codeSigningAccountName: env.AZURE_SIGNING_ACCOUNT,
              certificateProfileName: env.AZURE_SIGNING_PROFILE,
              fileDigest: "SHA256",
              timestampRfc3161: "http://timestamp.acs.microsoft.com",
              timestampDigest: "SHA256",
            },
          }
        : {}),
      target: [
        { target: "nsis", arch: ["x64", "arm64"] },
        { target: "appx", arch: ["x64", "arm64"] },
        { target: "zip", arch: ["x64", "arm64"] },
      ],
    },

    nsis: {
      artifactName: "RayuCode-${version}-win-${arch}-setup.${ext}",
      installerIcon: "build/icon.ico",
      uninstallerIcon: "build/icon.ico",
      installerHeaderIcon: "build/icon.ico",
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: "RayuCode",
    },

    // Windows Store / MSIX-compatible AppX package (built with
    // RAYU_SKIP_WIN_SIGN=1 so Partner Center's MS_STORE_PUBLISHER is never
    // overridden; signed by Microsoft Partner Center upon Store ingestion for $0)
    appx: {
      artifactName: "RayuCode-${version}-win-${arch}.${ext}",
      displayName: "RayuCode",
      applicationId: env.MS_STORE_APPLICATION_ID || "RayuCode",
      identityName: env.MS_STORE_IDENTITY_NAME || "Rayu.RayuCode",
      publisher: env.MS_STORE_PUBLISHER || "CN=Rayu",
      publisherDisplayName: env.MS_STORE_PUBLISHER_DISPLAY_NAME || "Rayu",
      languages: ["en-US"],
      // Microsoft Store Partner Center requires the 4th revision segment of
      // AppxManifest Version ("X.Y.Z.0") to be 0; setting buildNumber causes
      // Store ingestion rejection.
      setBuildNumber: false,
    },

    linux: {
      executableName: "rayucode",
      syncDesktopName: true,
      icon: "build/icons",
      category: "Development",
      maintainer: "Rayu <hello@rayu.dev>",
      vendor: "Rayu",
      synopsis: "RayuCode Desktop — cross-platform AI coding workspace",
      artifactName: "RayuCode-${version}-linux-${arch}.${ext}",
      target: [
        { target: "AppImage", arch: ["x64", "arm64"] },
        { target: "deb", arch: ["x64", "arm64"] },
        { target: "rpm", arch: ["x64", "arm64"] },
        { target: "tar.gz", arch: ["x64", "arm64"] },
      ],
    },

    deb: {
      packageName: "rayucode",
    },

    rpm: {
      packageName: "rayucode",
    },
  }
}

const config = buildElectronBuilderConfig()

export default config
