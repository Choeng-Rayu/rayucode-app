/**
 * Dynamic electron-builder configuration for RayuCode Desktop.
 *
 * Designed for $0 unsigned/preview builds out of the box while automatically
 * enabling Apple Developer signing + notarization and Windows Authenticode
 * signing whenever GitHub Actions Secrets are populated.
 */

const hasMacCert = Boolean(
  process.env.CSC_LINK && process.env.CSC_KEY_PASSWORD
)

const hasMacNotarize =
  hasMacCert &&
  Boolean(
    (process.env.APPLE_API_KEY &&
      process.env.APPLE_API_KEY_ID &&
      process.env.APPLE_API_ISSUER) ||
      (process.env.APPLE_ID &&
        process.env.APPLE_APP_SPECIFIC_PASSWORD &&
        process.env.APPLE_TEAM_ID) ||
      (process.env.APPLE_KEYCHAIN && process.env.APPLE_KEYCHAIN_PROFILE)
  )

const hasWinAzureSigning = Boolean(
  process.env.AZURE_TENANT_ID &&
    process.env.AZURE_CLIENT_ID &&
    process.env.AZURE_CLIENT_SECRET &&
    process.env.AZURE_SIGNING_ENDPOINT &&
    process.env.AZURE_SIGNING_ACCOUNT &&
    process.env.AZURE_SIGNING_PROFILE &&
    process.env.AZURE_SIGNING_PUBLISHER_NAME
)

const hasWinCert =
  hasWinAzureSigning ||
  Boolean(
    (process.env.WIN_CSC_LINK && process.env.WIN_CSC_KEY_PASSWORD) ||
      (process.env.CSC_LINK && process.env.CSC_KEY_PASSWORD)
  )

/** @type {import("electron-builder").Configuration} */
const config = {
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
      NSMicrophoneUsageDescription: "RayuCode uses the microphone when you start voice dictation.",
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
            publisherName: process.env.AZURE_SIGNING_PUBLISHER_NAME,
            endpoint: process.env.AZURE_SIGNING_ENDPOINT,
            codeSigningAccountName: process.env.AZURE_SIGNING_ACCOUNT,
            certificateProfileName: process.env.AZURE_SIGNING_PROFILE,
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

  // Windows Store / MSIX-compatible AppX package (unsigned in CI; signed by
  // Microsoft Partner Center upon Store ingestion for $0)
  appx: {
    artifactName: "RayuCode-${version}-win-${arch}.${ext}",
    displayName: "RayuCode",
    applicationId: process.env.MS_STORE_APPLICATION_ID || "RayuCode",
    identityName: process.env.MS_STORE_IDENTITY_NAME || "Rayu.RayuCode",
    publisher: process.env.MS_STORE_PUBLISHER || "CN=Rayu",
    publisherDisplayName:
      process.env.MS_STORE_PUBLISHER_DISPLAY_NAME || "Rayu",
    languages: ["en-US"],
    setBuildNumber: Boolean(process.env.BUILD_NUMBER),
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

export default config
