import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import { EventEmitter } from "node:events"
import path from "node:path"

import { getRayuAppConfigDir } from "./auth-bridge.js"
import {
  computeBundleTreeDigest,
  computeMacBaseBundleSha16,
  decompressZstdFile,
  extractTarZstToDir,
  parseDesktopUpdateManifest,
  sha256FileAsync,
  type DesktopUpdateManifest,
  type DesktopUpdateStrategy,
  type StagedArtifactKind,
} from "./shared/desktop-patch-utils.js"
import fs from "./shared/real-fs.js"
import {
  supportsZstdDecompress,
  supportsZstdDeltaDecompress,
} from "./shared/engine-binary-installer.js"
import {
  isDirectoryWritableSync,
  isInsideDir,
  isSafeAssetFilename,
  isTrustedDownloadUrl,
  isValidGitHubRepoSlug,
  isValidReleaseTag,
  quotePosixArg,
  renameWithWindowsRetrySync,
  rmSyncWithWindowsRetry,
} from "./shared/path-and-git-guards.js"
import {
  readDesktopPreferences,
  writeDesktopPreferences,
} from "./storage-bridge.js"

export type DesktopUpdateChannel = "stable" | "preview"

export type DesktopInstallMode =
  | "mac-app"
  | "linux-appimage"
  | "linux-targz"
  | "linux-deb"
  | "linux-rpm"
  | "win-nsis"
  | "win-portable"
  | "win-store"
  | "dev"

export type DesktopUpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "installing"
  | "error"

export interface DesktopUpdateState {
  status: DesktopUpdateStatus
  currentVersion: string
  latestVersion?: string
  releaseUrl?: string
  releaseNotesSummary?: string
  assetName?: string
  updateStrategy?: DesktopUpdateStrategy
  downloadedPath?: string
  downloadedBytes?: number
  totalBytes?: number
  progressPct?: number
  channel: DesktopUpdateChannel
  autoUpdateEnabled: boolean
  installMode: DesktopInstallMode
  canSelfInstall: boolean
  manualCommand?: string
  lastCheckedAt?: number
  dismissedVersion?: string
  error?: string
}

export interface ParsedSemver {
  major: number
  minor: number
  patch: number
  pre: string[] | null
}

export interface InstallTargetDetectionInput {
  platform: NodeJS.Platform
  arch: string
  isPackaged: boolean
  execPath: string
  appImagePath?: string
  userDataDir?: string | (() => string | undefined)
  windowsStore?: boolean
  pathExists?: (targetPath: string) => boolean
  isWritable?: (targetPath: string) => boolean
  preferRpm?: boolean
}

export interface DetectedInstallTarget {
  installMode: DesktopInstallMode
  canSelfInstall: boolean
  assetPattern: RegExp | null
  targetPath?: string
}

interface GitHubAssetInfo {
  name: string
  browser_download_url: string
  size?: number
}

interface GitHubReleaseInfo {
  tag_name: string
  draft?: boolean
  prerelease?: boolean
  html_url?: string
  body?: string
  assets?: GitHubAssetInfo[]
}

interface PersistedUpdateMetadata {
  lastCheckedAt?: number
  rateLimitedUntil?: number
  dismissedVersion?: string
  stagedVersion?: string
  stagedAssetName?: string
  stagedFilePath?: string
  stagedSha256?: string
  stagedKind?: StagedArtifactKind
  stagedStrategy?: DesktopUpdateStrategy
  stagedReleaseUrl?: string
  stagedNotesSummary?: string
  stagedTotalBytes?: number
}

export interface RayuDesktopUpdaterOptions {
  appVersion: string
  electronVersion?: string
  isPackaged: boolean
  execPath?: string
  resourcesPath?: string
  platform?: NodeJS.Platform
  arch?: string
  appImagePath?: string
  userDataDir?: string | (() => string | undefined)
  windowsStore?: boolean
  preferRpm?: boolean
  configDir?: string
  repo?: string
  fetchFn?: typeof fetch
  checkIntervalMs?: number
  initialDelayMs?: number
  periodicIntervalMs?: number
  nowFn?: () => number
  onQuitForUpdate?: () => void
  /** Shows the updates of the Microsoft Store. */
  openStore?: () => void
  readPreferences?: () => {
    autoUpdateEnabled?: boolean
    updateChannel?: DesktopUpdateChannel
  }
  writePreferences?: (patch: {
    autoUpdateEnabled?: boolean
    updateChannel?: DesktopUpdateChannel
  }) => void
  pathExists?: (targetPath: string) => boolean
  isWritable?: (targetPath: string) => boolean
  verifyMacCodesign?: (appBundlePath: string) => boolean
  cloneMacBundle?: (sourceApp: string, destApp: string) => void
  spawnUpdater?: (
    command: string,
    args: string[]
  ) => void
}

const DEFAULT_REPO = "Choeng-Rayu/rayucode-app"
const UPDATE_STATE_FILE = "desktop-update-state.json"
const DEFAULT_CHECK_INTERVAL_MS = 30 * 60 * 1000
const DEFAULT_INITIAL_DELAY_MS = 4000
const DEFAULT_PERIODIC_INTERVAL_MS = 60 * 60 * 1000
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000
const DOWNLOAD_MAX_ATTEMPTS = 3
const PROGRESS_EMIT_INTERVAL_MS = 120

function defaultPathExists(targetPath: string): boolean {
  try {
    return fs.existsSync(targetPath)
  } catch {
    return false
  }
}

function defaultIsWritable(targetPath: string): boolean {
  return isDirectoryWritableSync(targetPath)
}

export function resolveDefaultChannel(
  currentVersion: string
): DesktopUpdateChannel {
  return /-(alpha|beta|rc|preview)\b/i.test(currentVersion)
    ? "preview"
    : "stable"
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw
    .trim()
    .replace(/^(desktop-)?v/i, "")
    .split("+")[0]
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned)
  if (!match) return null

  const major = Number.parseInt(match[1], 10)
  const minor = Number.parseInt(match[2], 10)
  const patch = Number.parseInt(match[3], 10)
  const pre = match[4] ? match[4].split(".").filter(Boolean) : null

  return { major, minor, patch, pre }
}

function comparePrereleaseSegments(a: string[], b: string[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const left = a[i]
    const right = b[i]
    if (left === undefined) return -1
    if (right === undefined) return 1

    const leftIsNum = /^\d+$/.test(left)
    const rightIsNum = /^\d+$/.test(right)
    if (leftIsNum && rightIsNum) {
      const ln = Number.parseInt(left, 10)
      const rn = Number.parseInt(right, 10)
      if (ln !== rn) return ln < rn ? -1 : 1
    } else if (leftIsNum !== rightIsNum) {
      return leftIsNum ? -1 : 1
    } else if (left !== right) {
      return left < right ? -1 : 1
    }
  }
  return 0
}

export function isVersionNewer(candidate: string, current: string): boolean {
  const cand = parseSemver(candidate)
  const curr = parseSemver(current)
  if (!cand || !curr) return false

  if (cand.major !== curr.major) return cand.major > curr.major
  if (cand.minor !== curr.minor) return cand.minor > curr.minor
  if (cand.patch !== curr.patch) return cand.patch > curr.patch

  if (!cand.pre && curr.pre) return true
  if (cand.pre && !curr.pre) return false
  if (!cand.pre && !curr.pre) return false

  return comparePrereleaseSegments(cand.pre!, curr.pre!) > 0
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (match) {
      map.set(path.posix.basename(match[2].trim().replace(/\\/g, "/")), match[1].toLowerCase())
    }
  }
  return map
}

export async function verifyFileSha256(
  filePath: string,
  expectedSha256: string
): Promise<boolean> {
  if (!expectedSha256 || !fs.existsSync(filePath)) {
    return false
  }
  const actual = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256")
    const stream = fs.createReadStream(filePath)
    stream.on("data", (chunk) => hash.update(chunk))
    stream.on("error", reject)
    stream.on("end", () => resolve(hash.digest("hex").toLowerCase()))
  }).catch(() => "")

  return Boolean(actual) && actual === expectedSha256.toLowerCase()
}

export function verifyFileSha256Sync(
  filePath: string,
  expectedSha256: string
): boolean {
  if (!expectedSha256 || !fs.existsSync(filePath)) {
    return false
  }
  try {
    const hash = crypto.createHash("sha256")
    const fd = fs.openSync(filePath, "r")
    try {
      const buf = Buffer.allocUnsafe(64 * 1024)
      let bytesRead = 0
      while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(buf.subarray(0, bytesRead))
      }
    } finally {
      fs.closeSync(fd)
    }
    return hash.digest("hex").toLowerCase() === expectedSha256.toLowerCase()
  } catch {
    return false
  }
}

export function detectInstallTarget(
  input: InstallTargetDetectionInput
): DetectedInstallTarget {
  if (!input.isPackaged) {
    return {
      installMode: "dev",
      canSelfInstall: false,
      assetPattern: null,
    }
  }

  const exists = input.pathExists ?? defaultPathExists
  const writable = input.isWritable ?? defaultIsWritable
  const normArch = input.arch === "arm64" || input.arch === "aarch64" ? "arm64" : "x64"

  if (input.platform === "darwin") {
    const normalized = input.execPath.replace(/\\/g, "/")
    const bundleMatch = /^(.*\.app)(?:\/|$)/.exec(normalized)
    const appBundlePath = bundleMatch
      ? bundleMatch[1]
      : path.posix.resolve(path.posix.dirname(normalized), "..", "..")
    const parentDir = path.posix.dirname(appBundlePath)
    const canSelfInstall =
      !appBundlePath.startsWith("/Volumes/") && writable(parentDir)
    return {
      installMode: "mac-app",
      canSelfInstall,
      assetPattern: new RegExp(`^RayuCode-.*-mac-${normArch}\\.zip$`),
      targetPath: appBundlePath,
    }
  }

  if (input.platform === "linux") {
    if (input.appImagePath && input.appImagePath.trim().length > 0) {
      const appImageTarget = input.appImagePath.trim()
      const appImageArch = normArch === "arm64" ? "arm64" : "x86_64"
      return {
        installMode: "linux-appimage",
        canSelfInstall: writable(path.posix.dirname(appImageTarget)),
        assetPattern: new RegExp(
          `^RayuCode-.*-linux-${appImageArch}\\.AppImage$`
        ),
        targetPath: appImageTarget,
      }
    }

    const execDir = path.posix.dirname(input.execPath)
    if (
      !execDir.startsWith("/opt/") &&
      !execDir.startsWith("/usr/") &&
      writable(execDir) &&
      exists(input.execPath)
    ) {
      return {
        installMode: "linux-targz",
        canSelfInstall: true,
        assetPattern: new RegExp(`^RayuCode-.*-linux-${normArch}\\.tar\\.gz$`),
        targetPath: execDir,
      }
    }

    const isRpm =
      input.preferRpm ??
      ((exists("/usr/lib/sysimage/rpm") || exists("/var/lib/rpm")) &&
        !exists("/var/lib/dpkg/status"))

    if (isRpm) {
      const rpmArch = normArch === "arm64" ? "aarch64" : "x86_64"
      return {
        installMode: "linux-rpm",
        canSelfInstall: false,
        assetPattern: new RegExp(`^RayuCode-.*-linux-${rpmArch}\\.rpm$`),
      }
    }

    const debArch = normArch === "arm64" ? "arm64" : "amd64"
    return {
      installMode: "linux-deb",
      canSelfInstall: false,
      assetPattern: new RegExp(`^RayuCode-.*-linux-${debArch}\\.deb$`),
    }
  }

  if (input.platform === "win32") {
    if (input.windowsStore || /[/\\]WindowsApps[/\\]/i.test(input.execPath)) {
      return {
        installMode: "win-store",
        canSelfInstall: false,
        assetPattern: null,
      }
    }

    const execDir = path.win32.dirname(input.execPath)
    const uninstallerPath = path.win32.join(execDir, "Uninstall RayuCode.exe")
    if (exists(uninstallerPath)) {
      return {
        installMode: "win-nsis",
        canSelfInstall: true,
        assetPattern: new RegExp(`^RayuCode-.*-win-${normArch}-setup\\.exe$`),
        targetPath: execDir,
      }
    }

    return {
      installMode: "win-portable",
      canSelfInstall: writable(execDir),
      assetPattern: new RegExp(`^RayuCode-.*-win-${normArch}\\.zip$`),
      targetPath: execDir,
    }
  }

  return {
    installMode: "dev",
    canSelfInstall: false,
    assetPattern: null,
  }
}

function summarizeReleaseNotes(body?: string): string | undefined {
  if (!body) return undefined
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
  if (lines.length === 0) return undefined
  const joined = lines.slice(0, 3).join(" ")
  return joined.length > 220 ? `${joined.slice(0, 217)}...` : joined
}

function buildManualInstallCommand(
  installMode: DesktopInstallMode,
  downloadedPath: string
): string | undefined {
  if (installMode === "linux-deb") {
    return `sudo apt install ${quotePosixArg(downloadedPath)}`
  }
  if (installMode === "linux-rpm") {
    return `sudo dnf install ${quotePosixArg(downloadedPath)}`
  }
  return undefined
}

function defaultSpawnDetached(command: string, args: string[]): void {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env,
  })
  child.unref()
}

const POSIX_UPDATE_HELPERS = `
log_msg() {
  if [ -n "\${LOG_PATH:-}" ]; then
    printf '[%s] %s\\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo now)" "$*" >> "$LOG_PATH" 2>/dev/null || true
  fi
}

strip_prefix_entries() {
  local raw="$1"
  local prefix="$2"
  local out=""
  local item=""
  local old_ifs="$IFS"
  IFS=':'
  for item in $raw; do
    [ -z "$item" ] && continue
    case "$item" in
      "$prefix"|"$prefix"/*) continue ;;
    esac
    if [ -n "$out" ]; then
      out="\${out}:\${item}"
    else
      out="$item"
    fi
  done
  IFS="$old_ifs"
  printf '%s' "$out"
}

scrub_appimage_env() {
  local old_appdir="\${APPDIR:-}"
  unset APPDIR APPIMAGE ARGV0 OWD APPIMAGE_EXIT_AFTER_INSTALL ELECTRON_RUN_AS_NODE
  if [ -n "$old_appdir" ]; then
    local cleaned=""
    for var in PATH LD_LIBRARY_PATH XDG_DATA_DIRS GSETTINGS_SCHEMA_DIR; do
      local cur="\${!var:-}"
      if [ -n "$cur" ]; then
        cleaned="$(strip_prefix_entries "$cur" "$old_appdir")"
        if [ -n "$cleaned" ]; then
          export "$var=$cleaned"
        else
          unset "$var"
        fi
      fi
    done
  fi
}

wait_for_parent_and_unlock() {
  local parent_pid="$1"
  local user_data_dir="\${2:-}"
  for _ in $(seq 1 180); do
    kill -0 "$parent_pid" 2>/dev/null || break
    sleep 0.25
  done
  if [ -n "$user_data_dir" ]; then
    local lock_file="\${user_data_dir}/SingletonLock"
    for _ in $(seq 1 40); do
      if [ ! -e "$lock_file" ] && [ ! -L "$lock_file" ]; then
        break
      fi
      sleep 0.25
    done
  fi
}
`

export class RayuDesktopUpdater extends EventEmitter {
  private readonly options: RayuDesktopUpdaterOptions
  private readonly configDir: string
  private readonly stateFilePath: string
  private readonly updatesDir: string
  private readonly target: DetectedInstallTarget
  private readonly platform: NodeJS.Platform
  private readonly normArch: "arm64" | "x64"
  private readonly electronVersion: string
  private readonly fetchFn: typeof fetch
  private readonly nowFn: () => number
  private readonly checkIntervalMs: number
  private readonly initialDelayMs: number
  private readonly periodicIntervalMs: number
  private readonly spawnUpdater: (command: string, args: string[]) => void

  private state: DesktopUpdateState
  private meta: PersistedUpdateMetadata
  private pendingRelease: GitHubReleaseInfo | null = null
  private pendingAsset: GitHubAssetInfo | null = null
  private pendingSumsUrl: string | null = null
  private pendingSha256: string | null = null
  private pendingStagedKind: StagedArtifactKind = "full"

  private activeCheckPromise: Promise<DesktopUpdateState> | null = null
  private activeDownloadPromise: Promise<DesktopUpdateState> | null = null
  private installDispatched = false
  /** The user chose to restart; the update is installed once everything is closed. */
  private restartRequested = false
  private initialTimer: ReturnType<typeof setTimeout> | null = null
  private periodicTimer: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(options: RayuDesktopUpdaterOptions) {
    super()
    this.options = options
    this.configDir = options.configDir ?? getRayuAppConfigDir()
    this.stateFilePath = path.join(this.configDir, UPDATE_STATE_FILE)
    this.updatesDir = path.join(this.configDir, "updates")
    this.fetchFn = options.fetchFn ?? fetch
    this.nowFn = options.nowFn ?? Date.now
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS
    this.periodicIntervalMs =
      options.periodicIntervalMs ?? DEFAULT_PERIODIC_INTERVAL_MS
    this.spawnUpdater = options.spawnUpdater ?? defaultSpawnDetached

    const platform = options.platform ?? process.platform
    const arch = options.arch ?? process.arch
    const execPath = options.execPath ?? process.execPath
    const appImagePath = options.appImagePath ?? process.env.APPIMAGE
    this.platform = platform
    this.normArch = arch === "arm64" || arch === "aarch64" ? "arm64" : "x64"
    this.electronVersion = (
      options.electronVersion ??
      process.versions.electron ??
      ""
    ).trim()

    this.target = detectInstallTarget({
      platform,
      arch,
      isPackaged: options.isPackaged,
      execPath,
      appImagePath,
      windowsStore: options.windowsStore,
      preferRpm: options.preferRpm,
      pathExists: options.pathExists,
      isWritable: options.isWritable,
    })

    const prefs = this.readPrefs()
    this.meta = this.readMetadata()

    const channel =
      prefs.updateChannel ?? resolveDefaultChannel(options.appVersion)
    const autoUpdateEnabled = prefs.autoUpdateEnabled ?? true

    this.state = {
      status: "idle",
      currentVersion: options.appVersion,
      channel,
      autoUpdateEnabled,
      installMode: this.target.installMode,
      canSelfInstall: this.target.canSelfInstall,
      lastCheckedAt: this.meta.lastCheckedAt,
      dismissedVersion: this.meta.dismissedVersion,
    }

    this.restoreStagedUpdateSync()
  }

  private getRepo(): string {
    const candidate = (
      this.options.repo ??
      process.env.RAYU_DESKTOP_REPO ??
      DEFAULT_REPO
    ).trim()
    return isValidGitHubRepoSlug(candidate) ? candidate : DEFAULT_REPO
  }

  private readPrefs(): {
    autoUpdateEnabled?: boolean
    updateChannel?: DesktopUpdateChannel
  } {
    if (this.options.readPreferences) {
      return this.options.readPreferences()
    }
    const prefs = readDesktopPreferences()
    return {
      autoUpdateEnabled: prefs.autoUpdateEnabled,
      updateChannel: prefs.updateChannel,
    }
  }

  private writePrefs(patch: {
    autoUpdateEnabled?: boolean
    updateChannel?: DesktopUpdateChannel
  }): void {
    if (this.options.writePreferences) {
      this.options.writePreferences(patch)
      return
    }
    writeDesktopPreferences(patch)
  }

  private readMetadata(): PersistedUpdateMetadata {
    try {
      const raw = fs.readFileSync(this.stateFilePath, "utf8")
      return JSON.parse(raw) as PersistedUpdateMetadata
    } catch {
      return {}
    }
  }

  private writeMetadata(): void {
    try {
      fs.mkdirSync(this.configDir, { recursive: true })
      fs.writeFileSync(
        this.stateFilePath,
        `${JSON.stringify(this.meta, null, 2)}\n`,
        { mode: 0o600 }
      )
    } catch {
      // non-fatal persistence failure
    }
  }

  private verifyStagedArtifactSync(
    stagedPath: string,
    expectedDigest: string,
    kind: StagedArtifactKind
  ): boolean {
    if (!stagedPath || !expectedDigest || !isInsideDir(this.updatesDir, stagedPath)) {
      return false
    }
    if (kind === "mac-bundle-dir") {
      try {
        if (!fs.existsSync(stagedPath) || !fs.statSync(stagedPath).isDirectory()) {
          return false
        }
        return computeBundleTreeDigest(stagedPath) === expectedDigest.toLowerCase()
      } catch {
        return false
      }
    }
    return verifyFileSha256Sync(stagedPath, expectedDigest)
  }

  private restoreStagedUpdateSync(): void {
    const {
      stagedVersion,
      stagedAssetName,
      stagedFilePath,
      stagedSha256,
      stagedKind,
      stagedStrategy,
      stagedReleaseUrl,
      stagedNotesSummary,
      stagedTotalBytes,
    } = this.meta

    if (!stagedVersion || !stagedFilePath || !stagedSha256) {
      return
    }
    const kind: StagedArtifactKind = stagedKind ?? "full"
    if (!isVersionNewer(stagedVersion, this.options.appVersion)) {
      this.clearStagedMetadata()
      this.pruneOldUpdateDirs("")
      return
    }
    if (!this.verifyStagedArtifactSync(stagedFilePath, stagedSha256, kind)) {
      this.clearStagedMetadata()
      return
    }

    this.pendingSha256 = stagedSha256
    this.pendingStagedKind = kind
    this.state = {
      ...this.state,
      status: "ready",
      latestVersion: stagedVersion,
      assetName: stagedAssetName,
      updateStrategy: stagedStrategy ?? "full",
      downloadedPath: stagedFilePath,
      downloadedBytes: stagedTotalBytes,
      totalBytes: stagedTotalBytes,
      progressPct: 100,
      releaseUrl: stagedReleaseUrl,
      releaseNotesSummary: stagedNotesSummary,
      manualCommand: buildManualInstallCommand(
        this.target.installMode,
        stagedFilePath
      ),
    }
  }

  private clearStagedMetadata(): void {
    delete this.meta.stagedVersion
    delete this.meta.stagedAssetName
    delete this.meta.stagedFilePath
    delete this.meta.stagedSha256
    delete this.meta.stagedKind
    delete this.meta.stagedStrategy
    delete this.meta.stagedReleaseUrl
    delete this.meta.stagedNotesSummary
    delete this.meta.stagedTotalBytes
    this.pendingStagedKind = "full"
    this.writeMetadata()
  }

  private emitState(patch: Partial<DesktopUpdateState>): DesktopUpdateState {
    this.state = { ...this.state, ...patch }
    if (!this.disposed) {
      this.emit("state-changed", this.getState())
    }
    return this.getState()
  }

  public getState(): DesktopUpdateState {
    return { ...this.state }
  }

  public start(): void {
    if (this.disposed || !this.options.isPackaged) {
      return
    }
    if (
      !this.state.autoUpdateEnabled ||
      process.env.RAYU_NO_AUTO_UPDATE === "1" ||
      process.env.RAYU_NO_AUTO_UPDATE === "true" ||
      this.target.installMode === "win-store" ||
      this.target.installMode === "dev"
    ) {
      return
    }

    if (this.initialTimer === null) {
      this.initialTimer = setTimeout(() => {
        this.initialTimer = null
        if (!this.disposed && this.state.autoUpdateEnabled) {
          void this.checkForUpdates({ force: false })
        }
      }, this.initialDelayMs)
      this.initialTimer.unref?.()
    }

    if (this.periodicTimer === null) {
      this.periodicTimer = setInterval(() => {
        if (!this.disposed && this.state.autoUpdateEnabled) {
          void this.checkForUpdates({ force: false })
        }
      }, this.periodicIntervalMs)
      this.periodicTimer.unref?.()
    }
  }

  public setPreferences(patch: {
    autoUpdateEnabled?: boolean
    updateChannel?: DesktopUpdateChannel
  }): DesktopUpdateState {
    this.writePrefs(patch)
    const wasAuto = this.state.autoUpdateEnabled
    const nextChannel = patch.updateChannel ?? this.state.channel
    const nextAuto = patch.autoUpdateEnabled ?? this.state.autoUpdateEnabled
    const channelChanged = nextChannel !== this.state.channel

    this.emitState({
      autoUpdateEnabled: nextAuto,
      channel: nextChannel,
    })

    if (!nextAuto) {
      if (this.initialTimer !== null) {
        clearTimeout(this.initialTimer)
        this.initialTimer = null
      }
      if (this.periodicTimer !== null) {
        clearInterval(this.periodicTimer)
        this.periodicTimer = null
      }
    } else if (!wasAuto && this.options.isPackaged) {
      this.start()
      if (!channelChanged) {
        void this.checkForUpdates({ force: false, channel: nextChannel })
      }
    }

    if (channelChanged && this.options.isPackaged) {
      void this.checkForUpdates({ force: true, channel: nextChannel })
    }
    return this.getState()
  }

  public dismissUpdate(version?: string): DesktopUpdateState {
    const targetVersion = version ?? this.state.latestVersion
    if (targetVersion) {
      this.meta.dismissedVersion = targetVersion
      this.writeMetadata()
      this.emitState({ dismissedVersion: targetVersion })
    }
    return this.getState()
  }

  public async checkForUpdates(opts?: {
    force?: boolean
    channel?: DesktopUpdateChannel
  }): Promise<DesktopUpdateState> {
    if (this.activeCheckPromise) {
      return this.activeCheckPromise
    }

    const force = Boolean(opts?.force)
    const channel = opts?.channel ?? this.state.channel

    if (!force && this.activeDownloadPromise) {
      return this.getState()
    }

    const now = this.nowFn()
    if (!force) {
      if (this.meta.rateLimitedUntil && now < this.meta.rateLimitedUntil) {
        return this.getState()
      }
      if (
        this.meta.lastCheckedAt &&
        now - this.meta.lastCheckedAt < this.checkIntervalMs
      ) {
        return this.getState()
      }
    }

    this.activeCheckPromise = this.runCheck(channel, force).finally(() => {
      this.activeCheckPromise = null
    })
    return this.activeCheckPromise
  }

  private async runCheck(
    channel: DesktopUpdateChannel,
    force: boolean
  ): Promise<DesktopUpdateState> {
    if (!this.target.assetPattern) {
      return this.emitState({
        status: "up-to-date",
        lastCheckedAt: this.nowFn(),
        error: undefined,
      })
    }

    const prevStatus = this.state.status
    this.emitState({ status: "checking", channel, error: undefined })

    try {
      const release = await this.fetchTargetRelease(channel)
      const checkedAt = this.nowFn()
      this.meta.lastCheckedAt = checkedAt
      delete this.meta.rateLimitedUntil
      this.writeMetadata()

      if (!release) {
        return this.emitState({
          status: "up-to-date",
          lastCheckedAt: checkedAt,
          error: undefined,
        })
      }

      if (!isVersionNewer(release.tag_name, this.options.appVersion)) {
        return this.emitState({
          status: "up-to-date",
          latestVersion: release.tag_name,
          releaseUrl: release.html_url,
          lastCheckedAt: checkedAt,
          error: undefined,
        })
      }

      const assets = release.assets ?? []
      const matchedAsset = assets.find((a) =>
        this.target.assetPattern!.test(a.name)
      )
      const sumsAsset = assets.find((a) => a.name === "SHA256SUMS")
      if (!matchedAsset || !sumsAsset) {
        return this.emitState({
          status: prevStatus === "ready" ? "ready" : "up-to-date",
          lastCheckedAt: checkedAt,
          error: undefined,
        })
      }

      const notesSummary = summarizeReleaseNotes(release.body)
      const stagedKind: StagedArtifactKind = this.meta.stagedKind ?? "full"

      if (
        this.meta.stagedVersion === release.tag_name &&
        this.meta.stagedFilePath &&
        this.meta.stagedSha256 &&
        this.verifyStagedArtifactSync(
          this.meta.stagedFilePath,
          this.meta.stagedSha256,
          stagedKind
        )
      ) {
        this.pendingRelease = release
        this.pendingAsset = matchedAsset
        this.pendingSumsUrl = sumsAsset.browser_download_url
        this.pendingSha256 = this.meta.stagedSha256
        this.pendingStagedKind = stagedKind
        return this.emitState({
          status: "ready",
          latestVersion: release.tag_name,
          releaseUrl: release.html_url,
          releaseNotesSummary: notesSummary,
          assetName: this.meta.stagedAssetName ?? matchedAsset.name,
          updateStrategy: this.meta.stagedStrategy ?? "full",
          downloadedPath: this.meta.stagedFilePath,
          downloadedBytes: this.meta.stagedTotalBytes ?? matchedAsset.size,
          totalBytes: this.meta.stagedTotalBytes ?? matchedAsset.size,
          progressPct: 100,
          lastCheckedAt: checkedAt,
          manualCommand: buildManualInstallCommand(
            this.target.installMode,
            this.meta.stagedFilePath
          ),
          error: undefined,
        })
      }

      this.pendingRelease = release
      this.pendingAsset = matchedAsset
      this.pendingSumsUrl = sumsAsset.browser_download_url
      this.pendingSha256 = null

      if (force && this.meta.dismissedVersion === release.tag_name) {
        delete this.meta.dismissedVersion
        this.writeMetadata()
      }

      this.emitState({
        status: "available",
        latestVersion: release.tag_name,
        releaseUrl: release.html_url,
        releaseNotesSummary: notesSummary,
        assetName: matchedAsset.name,
        totalBytes: matchedAsset.size,
        downloadedBytes: 0,
        progressPct: 0,
        lastCheckedAt: checkedAt,
        dismissedVersion: this.meta.dismissedVersion,
        error: undefined,
      })

      if (
        this.state.autoUpdateEnabled &&
        this.state.dismissedVersion !== release.tag_name
      ) {
        void this.downloadUpdate()
      }

      return this.getState()
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to check for updates"
      if (force) {
        return this.emitState({
          status: "error",
          error: message,
        })
      }
      return this.emitState({
        status: prevStatus === "ready" ? "ready" : "idle",
      })
    }
  }

  private async fetchGitHubJson<T>(url: string): Promise<T> {
    const res = await this.fetchFn(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "rayucode-desktop-updater",
      },
      signal: AbortSignal.timeout(8000),
    })

    if (res.status === 403 || res.status === 429) {
      const resetHeader = res.headers.get("x-ratelimit-reset")
      const resetMs = resetHeader ? Number.parseInt(resetHeader, 10) * 1000 : 0
      const now = this.nowFn()
      this.meta.rateLimitedUntil =
        resetMs > now ? resetMs : now + DEFAULT_RATE_LIMIT_BACKOFF_MS
      this.writeMetadata()
      throw new Error(`GitHub API rate limit reached (HTTP ${res.status}).`)
    }

    if (!res.ok) {
      const err = new Error(
        `GitHub API returned HTTP ${res.status} for ${url}`
      ) as Error & { status?: number }
      err.status = res.status
      throw err
    }

    return (await res.json()) as T
  }

  private async fetchTargetReleaseViaWeb(
    channel: DesktopUpdateChannel
  ): Promise<GitHubReleaseInfo | null> {
    const repo = this.getRepo()
    let tag: string | null = null

    if (channel === "stable") {
      try {
        const res = await this.fetchFn(
          `https://github.com/${repo}/releases/latest`,
          {
            method: "HEAD",
            redirect: "follow",
            headers: { "User-Agent": "rayucode-desktop-updater" },
            signal: AbortSignal.timeout(8000),
          }
        )
        if (res.ok && res.url) {
          const m = /\/releases\/tag\/([^/?#]+)/.exec(res.url)
          if (m?.[1]) {
            tag = decodeURIComponent(m[1])
          }
        }
      } catch {
        // fall through to Atom feed
      }
    }

    if (!tag) {
      const atomRes = await this.fetchFn(
        `https://github.com/${repo}/releases.atom`,
        {
          headers: { "User-Agent": "rayucode-desktop-updater" },
          signal: AbortSignal.timeout(8000),
        }
      )
      if (!atomRes.ok) {
        return null
      }
      const atomText = await atomRes.text()
      const m =
        /<entry>[\s\S]*?href=["'][^"']*\/releases\/tag\/([^"'/?#]+)["']/.exec(
          atomText
        )
      if (m?.[1]) {
        tag = decodeURIComponent(m[1])
      }
    }

    if (!tag) {
      return null
    }

    const downloadBase = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`
    const sumsUrl = `${downloadBase}/SHA256SUMS`
    const sumsRes = await this.fetchFn(sumsUrl, {
      headers: { "User-Agent": "rayucode-desktop-updater" },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    })
    if (!sumsRes.ok) {
      return null
    }

    const checksums = parseSha256Sums(await sumsRes.text())
    const assets: GitHubAssetInfo[] = [
      {
        name: "SHA256SUMS",
        browser_download_url: sumsUrl,
      },
    ]
    for (const fileName of checksums.keys()) {
      assets.push({
        name: fileName,
        browser_download_url: `${downloadBase}/${encodeURIComponent(fileName)}`,
      })
    }

    return {
      tag_name: tag,
      draft: false,
      prerelease: /-(alpha|beta|rc|preview)/i.test(tag),
      html_url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
      assets,
    }
  }

  private async fetchTargetRelease(
    channel: DesktopUpdateChannel
  ): Promise<GitHubReleaseInfo | null> {
    const base = `https://api.github.com/repos/${this.getRepo()}/releases`

    try {
      if (channel === "preview") {
        const releases = await this.fetchGitHubJson<GitHubReleaseInfo[]>(
          `${base}?per_page=20`
        )
        return (
          releases.find((rel) => !rel.draft && Boolean(rel.tag_name)) ?? null
        )
      }

      try {
        const latest = await this.fetchGitHubJson<GitHubReleaseInfo>(
          `${base}/latest`
        )
        if (latest && !latest.draft && latest.tag_name) {
          return latest
        }
      } catch (err) {
        const status = (err as { status?: number })?.status
        if (status !== 404) {
          throw err
        }
      }

      const releases = await this.fetchGitHubJson<GitHubReleaseInfo[]>(
        `${base}?per_page=20`
      )
      return releases.find((rel) => !rel.draft && Boolean(rel.tag_name)) ?? null
    } catch (apiErr) {
      // Zero-API-quota fallback via github.com/releases/latest + releases.atom + SHA256SUMS
      try {
        const webRelease = await this.fetchTargetReleaseViaWeb(channel)
        if (webRelease) {
          return webRelease
        }
      } catch {
        // fall through and rethrow original API error (preserving rate-limit backoff)
      }
      throw apiErr
    }
  }

  public async downloadUpdate(): Promise<DesktopUpdateState> {
    if (this.target.installMode === "win-store") {
      this.options.openStore?.()
      return this.getState()
    }
    if (this.activeDownloadPromise) {
      return this.activeDownloadPromise
    }

    if (!this.pendingRelease || !this.pendingAsset || !this.pendingSumsUrl) {
      await this.checkForUpdates({ force: true })
      if (!this.pendingRelease || !this.pendingAsset || !this.pendingSumsUrl) {
        return this.getState()
      }
    }

    this.activeDownloadPromise = this.runDownload().finally(() => {
      this.activeDownloadPromise = null
    })
    return this.activeDownloadPromise
  }

  private pruneOldUpdateDirs(keepVersion: string): void {
    try {
      if (!fs.existsSync(this.updatesDir)) return
      for (const entry of fs.readdirSync(this.updatesDir, {
        withFileTypes: true,
      })) {
        if (entry.isDirectory() && entry.name !== keepVersion) {
          fs.rmSync(path.join(this.updatesDir, entry.name), {
            recursive: true,
            force: true,
          })
        }
      }
    } catch {
      // non-fatal cleanup
    }
  }

  private resolveLocalAppAsarPath(): string | null {
    const resDir =
      this.options.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    const candidates: string[] = []
    if (resDir) {
      candidates.push(path.join(resDir, "app.asar"))
    }
    if (this.target.targetPath) {
      candidates.push(path.join(this.target.targetPath, "resources", "app.asar"))
    }
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate
      }
    }
    return null
  }

  private resolveManifestTargetKey(): string | null {
    if (this.platform === "win32") return `win-${this.normArch}`
    if (this.platform === "linux") return `linux-${this.normArch}`
    if (this.platform === "darwin") return `mac-${this.normArch}`
    return null
  }

  private findReleaseAsset(
    release: GitHubReleaseInfo,
    assetName: string
  ): GitHubAssetInfo | null {
    const found = (release.assets ?? []).find((a) => a.name === assetName)
    if (found) return found
    return null
  }

  private async fetchVerifiedManifest(
    release: GitHubReleaseInfo,
    checksums: Map<string, string>
  ): Promise<DesktopUpdateManifest | null> {
    const manifestAsset = this.findReleaseAsset(
      release,
      "desktop-update-manifest.json"
    )
    const expectedSha = checksums.get("desktop-update-manifest.json")
    if (
      !manifestAsset ||
      !expectedSha ||
      !isTrustedDownloadUrl(manifestAsset.browser_download_url)
    ) {
      return null
    }
    try {
      const res = await this.fetchFn(manifestAsset.browser_download_url, {
        headers: { "User-Agent": "rayucode-desktop-updater" },
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) return null
      const buf = Buffer.from(await res.arrayBuffer())
      const actualSha = crypto
        .createHash("sha256")
        .update(buf)
        .digest("hex")
        .toLowerCase()
      if (actualSha !== expectedSha.toLowerCase()) {
        return null
      }
      return parseDesktopUpdateManifest(JSON.parse(buf.toString("utf8")))
    } catch {
      return null
    }
  }

  private verifyMacBundleCodesign(appBundlePath: string): boolean {
    if (this.options.verifyMacCodesign) {
      return this.options.verifyMacCodesign(appBundlePath)
    }
    if (process.platform !== "darwin") {
      return true
    }
    try {
      execFileSync("codesign", ["--verify", "--deep", "--strict", appBundlePath], {
        stdio: "ignore",
      })
      return true
    } catch {
      return false
    }
  }

  private cloneMacBundleDir(sourceApp: string, destApp: string): void {
    if (this.options.cloneMacBundle) {
      this.options.cloneMacBundle(sourceApp, destApp)
      return
    }
    if (process.platform === "darwin") {
      execFileSync("ditto", [sourceApp, destApp], { stdio: "ignore" })
      return
    }
    fs.cpSync(sourceApp, destApp, { recursive: true, verbatimSymlinks: true })
  }

  private finalizeStagedUpdate(params: {
    release: GitHubReleaseInfo
    assetName: string
    stagedPath: string
    expectedSha: string
    kind: StagedArtifactKind
    strategy: DesktopUpdateStrategy
    totalBytes: number
  }): DesktopUpdateState {
    this.pruneOldUpdateDirs(params.release.tag_name)
    this.pendingSha256 = params.expectedSha
    this.pendingStagedKind = params.kind
    this.meta.stagedVersion = params.release.tag_name
    this.meta.stagedAssetName = params.assetName
    this.meta.stagedFilePath = params.stagedPath
    this.meta.stagedSha256 = params.expectedSha
    this.meta.stagedKind = params.kind
    this.meta.stagedStrategy = params.strategy
    this.meta.stagedReleaseUrl = params.release.html_url
    this.meta.stagedNotesSummary = summarizeReleaseNotes(params.release.body)
    this.meta.stagedTotalBytes = params.totalBytes
    this.writeMetadata()

    return this.emitState({
      status: "ready",
      assetName: params.assetName,
      updateStrategy: params.strategy,
      downloadedPath: params.stagedPath,
      downloadedBytes: params.totalBytes,
      totalBytes: params.totalBytes,
      progressPct: 100,
      manualCommand: buildManualInstallCommand(
        this.target.installMode,
        params.stagedPath
      ),
      error: undefined,
    })
  }

  private async tryDownloadAppAsarPatch(
    release: GitHubReleaseInfo,
    manifest: DesktopUpdateManifest,
    checksums: Map<string, string>,
    versionDir: string
  ): Promise<DesktopUpdateState | null> {
    const mode = this.target.installMode
    if (
      (mode !== "win-nsis" &&
        mode !== "win-portable" &&
        mode !== "linux-targz") ||
      !this.target.canSelfInstall ||
      !supportsZstdDecompress()
    ) {
      return null
    }
    if (!manifest.electronVersion || !this.electronVersion) {
      return null
    }
    if (manifest.electronVersion !== this.electronVersion) {
      return null
    }

    const targetKey = this.resolveManifestTargetKey()
    if (!targetKey) return null
    const asarTarget = manifest.appAsarTargets[targetKey]
    if (!asarTarget) return null

    const localAsarPath = this.resolveLocalAppAsarPath()
    if (!localAsarPath) return null
    const writable = this.options.isWritable ?? defaultIsWritable
    if (!writable(path.dirname(localAsarPath))) return null

    const stagedAsarPath = path.join(versionDir, "app.asar")
    const tmpAsarPath = path.join(versionDir, "app.asar.reconstructed")
    if (!isInsideDir(this.updatesDir, stagedAsarPath)) return null

    // 1a. Try tiny `zstd --patch-from` app.asar delta first
    if (supportsZstdDeltaDecompress() && asarTarget.deltas.length > 0) {
      try {
        const localSha = await sha256FileAsync(localAsarPath)
        const baseSha16 = localSha.slice(0, 16)
        const delta = asarTarget.deltas.find((d) => d.baseSha16 === baseSha16)
        const deltaAsset = delta
          ? this.findReleaseAsset(release, delta.asset)
          : null
        const expectedDeltaSha = delta ? checksums.get(delta.asset) : undefined
        if (
          delta &&
          deltaAsset &&
          expectedDeltaSha &&
          isSafeAssetFilename(delta.asset) &&
          isTrustedDownloadUrl(deltaAsset.browser_download_url)
        ) {
          const deltaPartPath = path.join(versionDir, `${delta.asset}.part`)
          try {
            this.emitState({
              status: "downloading",
              latestVersion: release.tag_name,
              assetName: delta.asset,
              updateStrategy: "app-asar-delta",
              downloadedBytes: 0,
              totalBytes: deltaAsset.size ?? delta.size,
              progressPct: 0,
              error: undefined,
            })
            await this.downloadAssetWithRetry(deltaAsset, deltaPartPath)
            this.emitState({ status: "verifying", progressPct: 100 })
            if (!(await verifyFileSha256(deltaPartPath, expectedDeltaSha))) {
              throw new Error("app.asar delta SHA-256 mismatch")
            }
            await decompressZstdFile(deltaPartPath, tmpAsarPath, {
              dictionaryPath: localAsarPath,
              windowLogMax: Math.max(delta.windowLog + 1, 30),
            })
            if (!(await verifyFileSha256(tmpAsarPath, asarTarget.sha256))) {
              throw new Error("Reconstructed app.asar SHA-256 mismatch")
            }
            renameWithWindowsRetrySync(tmpAsarPath, stagedAsarPath)
            rmSyncWithWindowsRetry(deltaPartPath, { force: true })
            return this.finalizeStagedUpdate({
              release,
              assetName: delta.asset,
              stagedPath: stagedAsarPath,
              expectedSha: asarTarget.sha256,
              kind: "app-asar",
              strategy: "app-asar-delta",
              totalBytes: deltaAsset.size ?? delta.size,
            })
          } catch {
            fs.rmSync(deltaPartPath, { force: true })
            fs.rmSync(tmpAsarPath, { force: true })
          }
        }
      } catch {
        // fall through to full app.asar.zst
      }
    }

    // 1b. Fall back to full compressed `app.asar.zst` (still tiny vs full installer!)
    const zstAsset = this.findReleaseAsset(release, asarTarget.zstAsset)
    const expectedZstSha = checksums.get(asarTarget.zstAsset)
    if (
      !zstAsset ||
      !expectedZstSha ||
      !isSafeAssetFilename(asarTarget.zstAsset) ||
      !isTrustedDownloadUrl(zstAsset.browser_download_url)
    ) {
      return null
    }
    const zstPartPath = path.join(versionDir, `${asarTarget.zstAsset}.part`)
    try {
      this.emitState({
        status: "downloading",
        latestVersion: release.tag_name,
        assetName: asarTarget.zstAsset,
        updateStrategy: "app-asar",
        downloadedBytes: 0,
        totalBytes: zstAsset.size ?? asarTarget.zstSize,
        progressPct: 0,
        error: undefined,
      })
      await this.downloadAssetWithRetry(zstAsset, zstPartPath)
      this.emitState({ status: "verifying", progressPct: 100 })
      if (!(await verifyFileSha256(zstPartPath, expectedZstSha))) {
        throw new Error("app.asar.zst SHA-256 mismatch")
      }
      await decompressZstdFile(zstPartPath, tmpAsarPath)
      if (!(await verifyFileSha256(tmpAsarPath, asarTarget.sha256))) {
        throw new Error("Decompressed app.asar SHA-256 mismatch")
      }
      renameWithWindowsRetrySync(tmpAsarPath, stagedAsarPath)
      rmSyncWithWindowsRetry(zstPartPath, { force: true })
      return this.finalizeStagedUpdate({
        release,
        assetName: asarTarget.zstAsset,
        stagedPath: stagedAsarPath,
        expectedSha: asarTarget.sha256,
        kind: "app-asar",
        strategy: "app-asar",
        totalBytes: zstAsset.size ?? asarTarget.zstSize,
      })
    } catch {
      fs.rmSync(zstPartPath, { force: true })
      fs.rmSync(tmpAsarPath, { force: true })
      return null
    }
  }

  private async tryDownloadBinaryDelta(
    release: GitHubReleaseInfo,
    fullAsset: GitHubAssetInfo,
    expectedFullSha: string,
    manifest: DesktopUpdateManifest,
    checksums: Map<string, string>,
    versionDir: string,
    finalPath: string
  ): Promise<DesktopUpdateState | null> {
    if (
      this.target.installMode !== "linux-appimage" ||
      !this.target.targetPath ||
      !fs.existsSync(this.target.targetPath) ||
      !supportsZstdDeltaDecompress()
    ) {
      return null
    }

    try {
      const localSha = await sha256FileAsync(this.target.targetPath)
      const baseSha16 = localSha.slice(0, 16)
      const delta = manifest.binaryDeltas.find(
        (d) =>
          d.targetAsset === fullAsset.name &&
          d.baseSha16 === baseSha16 &&
          d.targetSha256 === expectedFullSha.toLowerCase()
      )
      if (!delta) return null

      const deltaAsset = this.findReleaseAsset(release, delta.asset)
      const expectedDeltaSha = checksums.get(delta.asset)
      if (
        !deltaAsset ||
        !expectedDeltaSha ||
        !isSafeAssetFilename(delta.asset) ||
        !isTrustedDownloadUrl(deltaAsset.browser_download_url)
      ) {
        return null
      }

      const deltaPartPath = path.join(versionDir, `${delta.asset}.part`)
      const reconstructedPath = path.join(versionDir, `${fullAsset.name}.reconstructed`)
      try {
        this.emitState({
          status: "downloading",
          latestVersion: release.tag_name,
          assetName: delta.asset,
          updateStrategy: "delta",
          downloadedBytes: 0,
          totalBytes: deltaAsset.size ?? delta.size,
          progressPct: 0,
          error: undefined,
        })
        await this.downloadAssetWithRetry(deltaAsset, deltaPartPath)
        this.emitState({ status: "verifying", progressPct: 100 })
        if (!(await verifyFileSha256(deltaPartPath, expectedDeltaSha))) {
          throw new Error("Binary delta SHA-256 mismatch")
        }
        await decompressZstdFile(deltaPartPath, reconstructedPath, {
          dictionaryPath: this.target.targetPath,
          windowLogMax: Math.max(delta.windowLog + 1, 30),
        })
        if (!(await verifyFileSha256(reconstructedPath, expectedFullSha))) {
          throw new Error("Reconstructed AppImage SHA-256 mismatch")
        }
        fs.renameSync(reconstructedPath, finalPath)
        fs.chmodSync(finalPath, 0o755)
        fs.rmSync(deltaPartPath, { force: true })
        return this.finalizeStagedUpdate({
          release,
          assetName: fullAsset.name,
          stagedPath: finalPath,
          expectedSha: expectedFullSha,
          kind: "full",
          strategy: "delta",
          totalBytes: deltaAsset.size ?? delta.size,
        })
      } catch {
        fs.rmSync(deltaPartPath, { force: true })
        fs.rmSync(reconstructedPath, { force: true })
        return null
      }
    } catch {
      return null
    }
  }

  private async tryDownloadMacBundlePatch(
    release: GitHubReleaseInfo,
    manifest: DesktopUpdateManifest,
    checksums: Map<string, string>,
    versionDir: string
  ): Promise<DesktopUpdateState | null> {
    if (
      this.target.installMode !== "mac-app" ||
      !this.target.canSelfInstall ||
      !this.target.targetPath ||
      !fs.existsSync(this.target.targetPath) ||
      !supportsZstdDecompress()
    ) {
      return null
    }

    const targetKey = this.resolveManifestTargetKey()
    if (!targetKey) return null
    const patches = manifest.macBundlePatches[targetKey]
    if (!patches || patches.length === 0) return null

    // Any problem here must fall through to the full download, not end the update.
    let baseBundleSha16: string | null = null
    try {
      baseBundleSha16 = computeMacBaseBundleSha16(this.target.targetPath)
    } catch {
      return null
    }
    if (!baseBundleSha16) return null
    const patch = patches.find((p) => p.baseBundleSha16 === baseBundleSha16)
    if (!patch) return null

    const patchAsset = this.findReleaseAsset(release, patch.asset)
    const expectedPatchSha = checksums.get(patch.asset)
    if (
      !patchAsset ||
      !expectedPatchSha ||
      !isSafeAssetFilename(patch.asset) ||
      !isTrustedDownloadUrl(patchAsset.browser_download_url)
    ) {
      return null
    }

    const patchPartPath = path.join(versionDir, `${patch.asset}.part`)
    const stagingAppDir = path.join(versionDir, "RayuCode.app.staging")
    const finalAppDir = path.join(versionDir, "RayuCode.app")
    if (!isInsideDir(this.updatesDir, finalAppDir)) return null

    try {
      this.emitState({
        status: "downloading",
        latestVersion: release.tag_name,
        assetName: patch.asset,
        updateStrategy: "mac-bundle-patch",
        downloadedBytes: 0,
        totalBytes: patchAsset.size ?? patch.size,
        progressPct: 0,
        error: undefined,
      })
      await this.downloadAssetWithRetry(patchAsset, patchPartPath)
      this.emitState({ status: "verifying", progressPct: 100 })
      if (!(await verifyFileSha256(patchPartPath, expectedPatchSha))) {
        throw new Error("macOS bundle patch SHA-256 mismatch")
      }

      fs.rmSync(stagingAppDir, { recursive: true, force: true })
      fs.rmSync(finalAppDir, { recursive: true, force: true })
      this.cloneMacBundleDir(this.target.targetPath, stagingAppDir)

      for (const relDelete of patch.deletedPaths) {
        const absDelete = path.resolve(stagingAppDir, relDelete)
        if (!isInsideDir(stagingAppDir, absDelete)) {
          throw new Error(`Unsafe macOS delete path "${relDelete}"`)
        }
        fs.rmSync(absDelete, { recursive: true, force: true })
      }

      await extractTarZstToDir(patchPartPath, stagingAppDir)

      const actualTreeDigest = computeBundleTreeDigest(stagingAppDir)
      if (actualTreeDigest !== patch.targetTreeDigest) {
        throw new Error("Reconstructed macOS bundle tree digest mismatch")
      }
      if (!this.verifyMacBundleCodesign(stagingAppDir)) {
        throw new Error("Reconstructed macOS bundle failed codesign verification")
      }

      fs.renameSync(stagingAppDir, finalAppDir)
      fs.rmSync(patchPartPath, { force: true })
      return this.finalizeStagedUpdate({
        release,
        assetName: patch.asset,
        stagedPath: finalAppDir,
        expectedSha: patch.targetTreeDigest,
        kind: "mac-bundle-dir",
        strategy: "mac-bundle-patch",
        totalBytes: patchAsset.size ?? patch.size,
      })
    } catch {
      fs.rmSync(patchPartPath, { force: true })
      fs.rmSync(stagingAppDir, { recursive: true, force: true })
      fs.rmSync(finalAppDir, { recursive: true, force: true })
      return null
    }
  }

  private async runDownload(): Promise<DesktopUpdateState> {
    const release = this.pendingRelease!
    const asset = this.pendingAsset!
    const sumsUrl = this.pendingSumsUrl!
    if (!isValidReleaseTag(release.tag_name)) {
      this.emitState({
        status: "error",
        error: `Refused untrusted release tag "${release.tag_name}".`,
      })
      return this.getState()
    }
    if (!isSafeAssetFilename(asset.name)) {
      this.emitState({
        status: "error",
        error: `Refused unsafe update asset filename "${asset.name}".`,
      })
      return this.getState()
    }
    if (
      !isTrustedDownloadUrl(asset.browser_download_url) ||
      !isTrustedDownloadUrl(sumsUrl)
    ) {
      this.emitState({
        status: "error",
        error: "Refused update download from an untrusted host.",
      })
      return this.getState()
    }
    const versionDir = path.join(this.updatesDir, release.tag_name)
    const partPath = path.join(versionDir, `${asset.name}.part`)
    const finalPath = path.join(versionDir, asset.name)
    if (!isInsideDir(this.updatesDir, finalPath)) {
      this.emitState({
        status: "error",
        error: "Refused update path escaping updates directory.",
      })
      return this.getState()
    }

    try {
      fs.mkdirSync(versionDir, { recursive: true, mode: 0o700 })

      // Fetch SHA256SUMS first (~1 KB) so we can verify any manifest / delta
      // before falling back to downloading the full installer.
      const sumsRes = await this.fetchFn(sumsUrl, {
        headers: { "User-Agent": "rayucode-desktop-updater" },
        signal: AbortSignal.timeout(15_000),
      })
      if (!sumsRes.ok) {
        throw new Error(`Failed to fetch SHA256SUMS (HTTP ${sumsRes.status}).`)
      }
      const sumsText = await sumsRes.text()
      const checksums = parseSha256Sums(sumsText)
      const expectedSha = checksums.get(asset.name)
      if (!expectedSha) {
        throw new Error(`SHA256SUMS does not contain an entry for ${asset.name}.`)
      }

      // Check for verified differential / in-place patch manifest
      const manifest = await this.fetchVerifiedManifest(release, checksums)
      if (manifest) {
        const asarResult = await this.tryDownloadAppAsarPatch(
          release,
          manifest,
          checksums,
          versionDir
        )
        if (asarResult) {
          return asarResult
        }

        const deltaResult = await this.tryDownloadBinaryDelta(
          release,
          asset,
          expectedSha,
          manifest,
          checksums,
          versionDir,
          finalPath
        )
        if (deltaResult) {
          return deltaResult
        }

        const macPatchResult = await this.tryDownloadMacBundlePatch(
          release,
          manifest,
          checksums,
          versionDir
        )
        if (macPatchResult) {
          return macPatchResult
        }
      }

      // Full package fallback (with resumable HTTP Range `.part` support)
      this.emitState({
        status: "downloading",
        latestVersion: release.tag_name,
        assetName: asset.name,
        updateStrategy: "full",
        downloadedBytes: 0,
        totalBytes: asset.size,
        progressPct: 0,
        error: undefined,
      })

      await this.downloadAssetWithRetry(asset, partPath)

      this.emitState({
        status: "verifying",
        progressPct: 100,
      })

      const verified = await verifyFileSha256(partPath, expectedSha)
      if (!verified) {
        fs.rmSync(partPath, { force: true })
        throw new Error(`SHA-256 verification failed for ${asset.name}.`)
      }

      renameWithWindowsRetrySync(partPath, finalPath)
      if (this.target.installMode === "linux-appimage") {
        fs.chmodSync(finalPath, 0o755)
      }
      const stat = fs.statSync(finalPath)
      return this.finalizeStagedUpdate({
        release,
        assetName: asset.name,
        stagedPath: finalPath,
        expectedSha,
        kind: "full",
        strategy: "full",
        totalBytes: stat.size,
      })
    } catch (err) {
      try {
        fs.rmSync(partPath, { force: true })
      } catch {
        // ignore cleanup error
      }
      return this.emitState({
        status: "error",
        error:
          err instanceof Error ? err.message : "Failed to download desktop update",
      })
    }
  }

  private async downloadAssetWithRetry(
    asset: GitHubAssetInfo,
    destPath: string
  ): Promise<void> {
    let lastError: unknown
    for (let attempt = 1; attempt <= DOWNLOAD_MAX_ATTEMPTS; attempt += 1) {
      try {
        let resumeOffset = 0
        try {
          if (fs.existsSync(destPath)) {
            const st = fs.statSync(destPath)
            if (st.isFile() && st.size > 0 && (!asset.size || st.size < asset.size)) {
              resumeOffset = st.size
            }
          }
        } catch {
          resumeOffset = 0
        }

        const reqHeaders: Record<string, string> = {
          "User-Agent": "rayucode-desktop-updater",
        }
        if (resumeOffset > 0) {
          reqHeaders.Range = `bytes=${resumeOffset}-`
        }

        const res = await this.fetchFn(asset.browser_download_url, {
          headers: reqHeaders,
          redirect: "follow",
        })

        if (res.status === 416 && resumeOffset > 0) {
          fs.rmSync(destPath, { force: true })
          throw new Error("Resume offset rejected with HTTP 416; retrying from byte 0")
        }

        if (!res.ok) {
          throw new Error(`Download failed with HTTP ${res.status}`)
        }

        let appendMode = false
        let initialBytes = 0
        let totalBytes = asset.size ?? 0

        if (res.status === 206 && resumeOffset > 0) {
          const contentRange = res.headers.get("content-range") ?? ""
          const rangeMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(
            contentRange.trim()
          )
          if (rangeMatch) {
            const start = Number.parseInt(rangeMatch[1], 10)
            if (start !== resumeOffset) {
              fs.rmSync(destPath, { force: true })
              throw new Error(
                `Mismatched Content-Range start ${start} (expected ${resumeOffset})`
              )
            }
            if (rangeMatch[3] !== "*") {
              const parsedTotal = Number.parseInt(rangeMatch[3], 10)
              if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
                totalBytes = parsedTotal
              }
            }
          }
          appendMode = true
          initialBytes = resumeOffset
        }

        const headerLen = Number.parseInt(
          res.headers.get("content-length") ?? "",
          10
        )
        if (!totalBytes && Number.isFinite(headerLen) && headerLen > 0) {
          totalBytes = appendMode ? initialBytes + headerLen : headerLen
        }

        if (!res.body) {
          const buf = Buffer.from(await res.arrayBuffer())
          if (appendMode) {
            fs.appendFileSync(destPath, buf)
          } else {
            fs.writeFileSync(destPath, buf)
          }
          const finalBytes = initialBytes + buf.length
          this.emitState({
            downloadedBytes: finalBytes,
            totalBytes: totalBytes || finalBytes,
            progressPct: 100,
          })
          return
        }

        const reader = res.body.getReader()
        const out = fs.createWriteStream(destPath, {
          flags: appendMode ? "a" : "w",
        })
        let downloaded = initialBytes
        let lastEmit = 0

        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
              if (!out.write(value)) {
                await new Promise<void>((resolve) => out.once("drain", resolve))
              }
              downloaded += value.byteLength
              const now = this.nowFn()
              if (now - lastEmit >= PROGRESS_EMIT_INTERVAL_MS) {
                lastEmit = now
                const pct =
                  totalBytes > 0
                    ? Math.min(99, Math.round((downloaded / totalBytes) * 100))
                    : undefined
                this.emitState({
                  downloadedBytes: downloaded,
                  totalBytes: totalBytes || undefined,
                  progressPct: pct,
                })
              }
            }
          }
          await new Promise<void>((resolve, reject) => {
            out.on("error", reject)
            out.end(() => resolve())
          })
          this.emitState({
            downloadedBytes: downloaded,
            totalBytes: totalBytes || downloaded,
            progressPct: 100,
          })
          return
        } catch (err) {
          out.destroy()
          throw err
        }
      } catch (err) {
        lastError = err
        if (attempt < DOWNLOAD_MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, attempt * 1500))
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Desktop update download failed")
  }

  public installUpdate(opts?: { relaunch?: boolean }): DesktopUpdateState {
    if (this.installDispatched) {
      return this.getState()
    }
    const relaunch = opts?.relaunch ?? true
    const artifactPath = this.state.downloadedPath ?? this.meta.stagedFilePath
    const expectedSha = this.pendingSha256 ?? this.meta.stagedSha256
    const stagedKind: StagedArtifactKind =
      this.pendingStagedKind ?? this.meta.stagedKind ?? "full"

    if (!artifactPath || !expectedSha || this.state.status !== "ready") {
      return this.emitState({
        status: "error",
        error: "No verified desktop update is ready to install.",
      })
    }

    if (!this.verifyStagedArtifactSync(artifactPath, expectedSha, stagedKind)) {
      this.clearStagedMetadata()
      return this.emitState({
        status: "error",
        downloadedPath: undefined,
        error: "Staged update failed SHA-256 verification before install.",
      })
    }

    if (!this.target.canSelfInstall || !this.target.targetPath) {
      return this.emitState({
        status: "ready",
        manualCommand: buildManualInstallCommand(
          this.target.installMode,
          artifactPath
        ),
      })
    }

    try {
      this.dispatchPostExitInstall(
        this.target.installMode,
        artifactPath,
        this.target.targetPath,
        relaunch,
        stagedKind
      )
      this.installDispatched = true
      this.emitState({ status: "installing", error: undefined })
      if (relaunch) {
        this.options.onQuitForUpdate?.()
      }
    } catch (err) {
      return this.emitState({
        status: "error",
        error:
          err instanceof Error
            ? err.message
            : "Failed to launch desktop updater",
      })
    }

    return this.getState()
  }

  /**
   * Restart now to finish the update. The app quits first, so that it can ask about
   * running chats and the user can still stay; nothing is replaced before that.
   */
  public restartToUpdate(): DesktopUpdateState {
    if (this.installDispatched || this.restartRequested) {
      return this.getState()
    }
    const artifactPath = this.state.downloadedPath ?? this.meta.stagedFilePath
    const expectedSha = this.pendingSha256 ?? this.meta.stagedSha256
    const intact =
      artifactPath &&
      expectedSha &&
      this.verifyStagedArtifactSync(
        artifactPath,
        expectedSha,
        this.pendingStagedKind ?? this.meta.stagedKind ?? "full"
      )
    if (this.state.status !== "ready" || !this.target.canSelfInstall || !intact) {
      // Reports what is wrong, or how to install it by hand.
      return this.installUpdate({ relaunch: true })
    }
    this.restartRequested = true
    this.options.onQuitForUpdate?.()
    return this.getState()
  }

  public get isRestartRequested(): boolean {
    return this.restartRequested
  }

  /** The user was asked about running chats and stays. */
  public cancelRestart(): void {
    this.restartRequested = false
  }

  public willApplyUpdateOnQuit(): boolean {
    if (this.installDispatched || this.restartRequested) {
      return true
    }
    if (
      !this.state.autoUpdateEnabled ||
      this.state.status !== "ready" ||
      !this.target.canSelfInstall
    ) {
      return false
    }
    if (
      this.state.latestVersion &&
      this.state.dismissedVersion === this.state.latestVersion
    ) {
      return false
    }
    return (
      this.target.installMode === "mac-app" ||
      this.target.installMode === "linux-appimage" ||
      this.target.installMode === "linux-targz" ||
      this.target.installMode === "win-nsis" ||
      this.target.installMode === "win-portable"
    )
  }

  public applyReadyUpdateOnQuitIfEligible(): boolean {
    if (this.installDispatched || !this.willApplyUpdateOnQuit()) {
      return false
    }

    const res = this.installUpdate({ relaunch: this.restartRequested })
    return res.status === "installing"
  }

  private resolveUserDataDir(): string {
    const raw =
      typeof this.options.userDataDir === "function"
        ? this.options.userDataDir()
        : this.options.userDataDir
    return raw?.trim() ?? ""
  }

  private dispatchPostExitInstall(
    mode: DesktopInstallMode,
    artifactPath: string,
    targetPath: string,
    relaunch: boolean,
    stagedKind: StagedArtifactKind = "full"
  ): void {
    fs.mkdirSync(this.updatesDir, { recursive: true, mode: 0o700 })
    const pid = String(process.pid)
    const relaunchFlag = relaunch ? "1" : "0"
    const logPath = path.join(this.updatesDir, "last-update.log")
    const relaunchLogPath = path.join(this.updatesDir, "last-relaunch.log")
    const userDataDir = this.resolveUserDataDir()

    // Fast in-place `resources/app.asar` swap (zero NSIS uninstall / zero full wipe)
    if (stagedKind === "app-asar" && (mode === "win-nsis" || mode === "win-portable")) {
      const scriptPath = path.join(this.updatesDir, "apply-update.ps1")
      const exePath = this.options.execPath ?? process.execPath
      const targetAsarPath =
        this.resolveLocalAppAsarPath() ??
        path.win32.join(targetPath, "resources", "app.asar")
      const nextVersion = (this.state.latestVersion ?? "").replace(/^(desktop-)?v/i, "")
      fs.writeFileSync(
        scriptPath,
        `param(
  [int]$ParentPid,
  [string]$NewAsar,
  [string]$TargetAsar,
  [string]$ExePath,
  [string]$TargetDir,
  [string]$Relaunch,
  [string]$LogPath,
  [string]$NextVersion
)
$ErrorActionPreference = 'Stop'
function Write-UpdateLog([string]$Message) {
  if (-not $LogPath) { return }
  try {
    $ts = (Get-Date).ToString('o')
    Add-Content -LiteralPath $LogPath -Value "[$ts] $Message" -Encoding UTF8
  } catch {}
}
function Stop-RayuTargetProcesses([string]$Dir) {
  if (-not $Dir) { return }
  $prefix = $Dir.TrimEnd('\\', '/') + '\\'
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $deadline) {
    $matches = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
    if ($matches.Count -eq 0) { return }
    Start-Sleep -Milliseconds 250
  }
  $remaining = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
  foreach ($p in $remaining) {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($remaining.Count -gt 0) { Start-Sleep -Milliseconds 400 }
}
function Move-ItemWithRetry([string]$Source, [string]$Destination, [int]$MaxAttempts = 6) {
  for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
    try {
      Move-Item -LiteralPath $Source -Destination $Destination -Force
      return
    } catch {
      if ($attempt -ge $MaxAttempts) { throw }
      Start-Sleep -Milliseconds (200 * $attempt)
    }
  }
}
$backupAsar = "$TargetAsar.bak"
try {
  Write-UpdateLog "Starting in-place Windows app.asar update: target=$TargetAsar"
  Wait-Process -Id $ParentPid -Timeout 30 -ErrorAction SilentlyContinue
  Stop-RayuTargetProcesses $TargetDir
  Start-Sleep -Milliseconds 300
  Unblock-File -LiteralPath $NewAsar -ErrorAction SilentlyContinue
  $stagedCopy = "$TargetAsar.new"
  Copy-Item -LiteralPath $NewAsar -Destination $stagedCopy -Force
  Unblock-File -LiteralPath $stagedCopy -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $backupAsar) { Remove-Item -LiteralPath $backupAsar -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $TargetAsar) {
    Move-ItemWithRetry $TargetAsar $backupAsar
  }
  Move-ItemWithRetry $stagedCopy $TargetAsar
  if (Test-Path -LiteralPath $backupAsar) { Remove-Item -LiteralPath $backupAsar -Force -ErrorAction SilentlyContinue }
  Write-UpdateLog "Replaced app.asar in-place successfully"
  if ($NextVersion -and $TargetDir) {
    try {
      $cleanDir = $TargetDir.TrimEnd('\\', '/')
      Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object {
        $props = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
        if ($props.InstallLocation -and $props.InstallLocation.TrimEnd('\\', '/') -ieq $cleanDir) {
          Set-ItemProperty -Path $_.PSPath -Name 'DisplayVersion' -Value $NextVersion -ErrorAction SilentlyContinue
        }
      }
    } catch {}
  }
  $launchExe = if ($ExePath -and (Test-Path -LiteralPath $ExePath)) { $ExePath } else { Join-Path $TargetDir 'RayuCode.exe' }
  if ($Relaunch -eq '1' -and $launchExe -and (Test-Path -LiteralPath $launchExe)) {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    $workDir = Split-Path -Parent $launchExe
    Write-UpdateLog "Relaunching RayuCode Desktop: $launchExe"
    Start-Process -FilePath $launchExe -WorkingDirectory $workDir
  }
} catch {
  Write-UpdateLog "In-place Windows app.asar update failed: $($_.Exception.Message)"
  if ((Test-Path -LiteralPath $backupAsar) -and -not (Test-Path -LiteralPath $TargetAsar)) {
    try { Move-Item -LiteralPath $backupAsar -Destination $TargetAsar -Force } catch {}
  }
  exit 1
}
`,
        "utf8"
      )
      this.spawnUpdater("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        scriptPath,
        "-ParentPid",
        pid,
        "-NewAsar",
        artifactPath,
        "-TargetAsar",
        targetAsarPath,
        "-ExePath",
        exePath,
        "-TargetDir",
        targetPath,
        "-Relaunch",
        relaunchFlag,
        "-LogPath",
        logPath,
        "-NextVersion",
        nextVersion,
      ])
      return
    }

    if (stagedKind === "app-asar" && mode === "linux-targz") {
      const scriptPath = path.join(this.updatesDir, "apply-update.sh")
      const targetAsarPath =
        this.resolveLocalAppAsarPath() ??
        path.posix.join(targetPath, "resources", "app.asar")
      fs.writeFileSync(
        scriptPath,
        `#!/bin/bash
set -euo pipefail
PARENT_PID="$1"
NEW_ASAR="$2"
TARGET_ASAR="$3"
TARGET_DIR="$4"
RELAUNCH="$5"
USER_DATA_DIR="\${6:-}"
LOG_PATH="\${7:-}"
RELAUNCH_LOG="\${8:-/dev/null}"
${POSIX_UPDATE_HELPERS}
trap 'log_msg "Linux in-place app.asar update failed at line \${LINENO}"' ERR
log_msg "Starting Linux in-place app.asar update: target=$TARGET_ASAR relaunch=$RELAUNCH"
wait_for_parent_and_unlock "$PARENT_PID" "$USER_DATA_DIR"

TMP_ASAR="\${TARGET_ASAR}.tmp.$$"
cp -f "$NEW_ASAR" "$TMP_ASAR"
chmod 644 "$TMP_ASAR"
mv -f "$TMP_ASAR" "$TARGET_ASAR"
log_msg "Replaced Linux app.asar in-place successfully"

if [ "$RELAUNCH" = "1" ]; then
  unset ELECTRON_RUN_AS_NODE
  LAUNCH_ARGS=()
  if ! unshare -Ur true 2>/dev/null; then
    LAUNCH_ARGS+=(--no-sandbox)
  fi
  log_msg "Relaunching Linux binary: \${TARGET_DIR}/rayucode \${LAUNCH_ARGS[*]:-}"
  if command -v setsid >/dev/null 2>&1; then
    setsid "\${TARGET_DIR}/rayucode" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>"$RELAUNCH_LOG" &
  else
    nohup "\${TARGET_DIR}/rayucode" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>"$RELAUNCH_LOG" &
  fi
fi
`,
        { mode: 0o700 }
      )
      this.spawnUpdater("/bin/bash", [
        scriptPath,
        pid,
        artifactPath,
        targetAsarPath,
        targetPath,
        relaunchFlag,
        userDataDir,
        logPath,
        relaunchLogPath,
      ])
      return
    }

    if (mode === "mac-app" && stagedKind === "mac-bundle-dir") {
      const scriptPath = path.join(this.updatesDir, "apply-update.sh")
      fs.writeFileSync(
        scriptPath,
        `#!/bin/bash
set -euo pipefail
PARENT_PID="$1"
NEW_APP="$2"
TARGET_APP="$3"
RELAUNCH="$4"
USER_DATA_DIR="\${5:-}"
LOG_PATH="\${6:-}"
${POSIX_UPDATE_HELPERS}
trap 'log_msg "macOS bundle-patch swap failed at line \${LINENO}"' ERR
log_msg "Starting macOS pre-staged bundle swap: target=$TARGET_APP relaunch=$RELAUNCH"
wait_for_parent_and_unlock "$PARENT_PID" "$USER_DATA_DIR"

[ -d "$NEW_APP" ] || { log_msg "Staged RayuCode.app missing at $NEW_APP"; exit 1; }
xattr -dr com.apple.quarantine "$NEW_APP" >/dev/null 2>&1 || true

BACKUP_APP="\${TARGET_APP}.bak.$$"
rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi
if ! ditto "$NEW_APP" "$TARGET_APP"; then
  log_msg "Failed to copy patched RayuCode.app; restoring backup"
  if [ -d "$BACKUP_APP" ]; then
    rm -rf "$TARGET_APP"
    mv "$BACKUP_APP" "$TARGET_APP"
  fi
  exit 1
fi
rm -rf "$BACKUP_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
log_msg "Swapped patched RayuCode.app successfully"

if [ "$RELAUNCH" = "1" ]; then
  unset ELECTRON_RUN_AS_NODE
  log_msg "Relaunching macOS app: $TARGET_APP"
  open -n "$TARGET_APP" || open -a "$TARGET_APP"
fi
`,
        { mode: 0o700 }
      )
      this.spawnUpdater("/bin/bash", [
        scriptPath,
        pid,
        artifactPath,
        targetPath,
        relaunchFlag,
        userDataDir,
        logPath,
      ])
      return
    }

    if (mode === "mac-app") {
      const scriptPath = path.join(this.updatesDir, "apply-update.sh")
      fs.writeFileSync(
        scriptPath,
        `#!/bin/bash
set -euo pipefail
PARENT_PID="$1"
ZIP_PATH="$2"
TARGET_APP="$3"
RELAUNCH="$4"
USER_DATA_DIR="\${5:-}"
LOG_PATH="\${6:-}"
${POSIX_UPDATE_HELPERS}
trap 'log_msg "macOS update failed at line \${LINENO}"' ERR
log_msg "Starting macOS update: target=$TARGET_APP relaunch=$RELAUNCH"
wait_for_parent_and_unlock "$PARENT_PID" "$USER_DATA_DIR"

EXTRACT_DIR="$(mktemp -d)"
cleanup() { rm -rf "$EXTRACT_DIR"; }
trap cleanup EXIT

ditto -xk "$ZIP_PATH" "$EXTRACT_DIR"
NEW_APP="$(find "$EXTRACT_DIR" -maxdepth 2 -name "RayuCode.app" -type d | head -n 1)"
[ -n "$NEW_APP" ] || { log_msg "RayuCode.app missing inside zip"; exit 1; }
xattr -dr com.apple.quarantine "$NEW_APP" >/dev/null 2>&1 || true

BACKUP_APP="\${TARGET_APP}.bak.$$"
rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi
if ! ditto "$NEW_APP" "$TARGET_APP"; then
  log_msg "Failed to copy new RayuCode.app; restoring backup"
  if [ -d "$BACKUP_APP" ]; then
    rm -rf "$TARGET_APP"
    mv "$BACKUP_APP" "$TARGET_APP"
  fi
  exit 1
fi
rm -rf "$BACKUP_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
log_msg "Replaced RayuCode.app successfully"

if [ "$RELAUNCH" = "1" ]; then
  unset ELECTRON_RUN_AS_NODE
  log_msg "Relaunching macOS app: $TARGET_APP"
  open -n "$TARGET_APP" || open -a "$TARGET_APP"
fi
`,
        { mode: 0o700 }
      )
      this.spawnUpdater("/bin/bash", [
        scriptPath,
        pid,
        artifactPath,
        targetPath,
        relaunchFlag,
        userDataDir,
        logPath,
      ])
      return
    }

    if (mode === "linux-appimage") {
      const scriptPath = path.join(this.updatesDir, "apply-update.sh")
      fs.writeFileSync(
        scriptPath,
        `#!/bin/bash
set -euo pipefail
PARENT_PID="$1"
NEW_APPIMAGE="$2"
TARGET_APPIMAGE="$3"
RELAUNCH="$4"
USER_DATA_DIR="\${5:-}"
LOG_PATH="\${6:-}"
RELAUNCH_LOG="\${7:-/dev/null}"
${POSIX_UPDATE_HELPERS}
trap 'log_msg "Linux AppImage update failed at line \${LINENO}"' ERR
log_msg "Starting Linux AppImage update: target=$TARGET_APPIMAGE relaunch=$RELAUNCH"
wait_for_parent_and_unlock "$PARENT_PID" "$USER_DATA_DIR"

chmod 755 "$NEW_APPIMAGE"
TMP_TARGET="\${TARGET_APPIMAGE}.tmp.$$"
cp -f "$NEW_APPIMAGE" "$TMP_TARGET"
chmod 755 "$TMP_TARGET"
mv -f "$TMP_TARGET" "$TARGET_APPIMAGE"
log_msg "Replaced AppImage successfully"

if [ "$RELAUNCH" = "1" ]; then
  scrub_appimage_env
  LAUNCH_ARGS=()
  if [ "\${APPIMAGE_EXTRACT_AND_RUN:-0}" = "1" ] || [ ! -e /dev/fuse ] || [ ! -r /dev/fuse ]; then
    LAUNCH_ARGS+=(--appimage-extract-and-run)
  else
    LDCONFIG_BIN="$(command -v ldconfig 2>/dev/null || ([ -x /usr/sbin/ldconfig ] && echo /usr/sbin/ldconfig) || ([ -x /sbin/ldconfig ] && echo /sbin/ldconfig) || true)"
    if [ -n "$LDCONFIG_BIN" ] && ! "$LDCONFIG_BIN" -p 2>/dev/null | grep -q 'libfuse\\.so\\.2'; then
      LAUNCH_ARGS+=(--appimage-extract-and-run)
    fi
  fi
  log_msg "Relaunching AppImage: $TARGET_APPIMAGE \${LAUNCH_ARGS[*]:-}"
  if command -v setsid >/dev/null 2>&1; then
    setsid "$TARGET_APPIMAGE" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>"$RELAUNCH_LOG" &
  else
    nohup "$TARGET_APPIMAGE" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>"$RELAUNCH_LOG" &
  fi
fi
`,
        { mode: 0o700 }
      )
      this.spawnUpdater("/bin/bash", [
        scriptPath,
        pid,
        artifactPath,
        targetPath,
        relaunchFlag,
        userDataDir,
        logPath,
        relaunchLogPath,
      ])
      return
    }

    if (mode === "linux-targz") {
      const scriptPath = path.join(this.updatesDir, "apply-update.sh")
      fs.writeFileSync(
        scriptPath,
        `#!/bin/bash
set -euo pipefail
PARENT_PID="$1"
ARCHIVE_PATH="$2"
TARGET_DIR="$3"
RELAUNCH="$4"
USER_DATA_DIR="\${5:-}"
LOG_PATH="\${6:-}"
RELAUNCH_LOG="\${7:-/dev/null}"
${POSIX_UPDATE_HELPERS}
trap 'log_msg "Linux tar.gz update failed at line \${LINENO}"' ERR
log_msg "Starting Linux tar.gz update: target=$TARGET_DIR relaunch=$RELAUNCH"
wait_for_parent_and_unlock "$PARENT_PID" "$USER_DATA_DIR"

EXTRACT_DIR="$(mktemp -d)"
cleanup() { rm -rf "$EXTRACT_DIR"; }
trap cleanup EXIT

tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR"
FOUND_BIN="$(find "$EXTRACT_DIR" -maxdepth 3 -name "rayucode" -type f | head -n 1)"
[ -n "$FOUND_BIN" ] || { log_msg "rayucode binary missing in archive"; exit 1; }
NEW_DIR="$(dirname "$FOUND_BIN")"

PARENT_DIR="$(dirname "$TARGET_DIR")"
STAGED_DIR="\${TARGET_DIR}.new.$$"
BACKUP_DIR="\${TARGET_DIR}.bak.$$"
rm -rf "$STAGED_DIR" "$BACKUP_DIR"
mkdir -p "$PARENT_DIR"
cp -a "$NEW_DIR" "$STAGED_DIR"
chmod 755 "\${STAGED_DIR}/rayucode"

if [ -d "$TARGET_DIR" ]; then
  mv "$TARGET_DIR" "$BACKUP_DIR"
fi
if ! mv "$STAGED_DIR" "$TARGET_DIR"; then
  log_msg "Failed to move staged dir into place; restoring backup"
  if [ -d "$BACKUP_DIR" ]; then
    mv "$BACKUP_DIR" "$TARGET_DIR"
  fi
  exit 1
fi
rm -rf "$BACKUP_DIR"
log_msg "Replaced tar.gz install successfully"

if [ "$RELAUNCH" = "1" ]; then
  unset ELECTRON_RUN_AS_NODE
  LAUNCH_ARGS=()
  if ! unshare -Ur true 2>/dev/null; then
    LAUNCH_ARGS+=(--no-sandbox)
  fi
  log_msg "Relaunching Linux binary: \${TARGET_DIR}/rayucode \${LAUNCH_ARGS[*]:-}"
  if command -v setsid >/dev/null 2>&1; then
    setsid "\${TARGET_DIR}/rayucode" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>"$RELAUNCH_LOG" &
  else
    nohup "\${TARGET_DIR}/rayucode" "\${LAUNCH_ARGS[@]}" </dev/null >/dev/null 2>"$RELAUNCH_LOG" &
  fi
fi
`,
        { mode: 0o700 }
      )
      this.spawnUpdater("/bin/bash", [
        scriptPath,
        pid,
        artifactPath,
        targetPath,
        relaunchFlag,
        userDataDir,
        logPath,
        relaunchLogPath,
      ])
      return
    }

    if (mode === "win-nsis") {
      const scriptPath = path.join(this.updatesDir, "apply-update.ps1")
      const exePath = this.options.execPath ?? process.execPath
      fs.writeFileSync(
        scriptPath,
        `param(
  [int]$ParentPid,
  [string]$SetupExe,
  [string]$ExePath,
  [string]$TargetDir,
  [string]$Relaunch,
  [string]$LogPath
)
$ErrorActionPreference = 'Stop'
function Write-UpdateLog([string]$Message) {
  if (-not $LogPath) { return }
  try {
    $ts = (Get-Date).ToString('o')
    Add-Content -LiteralPath $LogPath -Value "[$ts] $Message" -Encoding UTF8
  } catch {}
}
function Stop-RayuTargetProcesses([string]$Dir) {
  if (-not $Dir) { return }
  $prefix = $Dir.TrimEnd('\\', '/') + '\\'
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $deadline) {
    $matches = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
    if ($matches.Count -eq 0) { return }
    Start-Sleep -Milliseconds 250
  }
  $remaining = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
  foreach ($p in $remaining) {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($remaining.Count -gt 0) { Start-Sleep -Milliseconds 400 }
}
try {
  Wait-Process -Id $ParentPid -Timeout 30 -ErrorAction SilentlyContinue
  Stop-RayuTargetProcesses $TargetDir
  Start-Sleep -Milliseconds 300
  Unblock-File -LiteralPath $SetupExe -ErrorAction SilentlyContinue
  $cleanTarget = if ($TargetDir) { $TargetDir.TrimEnd('\\', '/') } else { '' }
  # NSIS requires /S uppercase and /D= as the final, unquoted argument.
  $nsisArgs = if ($cleanTarget) { "/S /D=$cleanTarget" } else { '/S' }
  Write-UpdateLog "Starting NSIS updater: $SetupExe $nsisArgs"
  $proc = Start-Process -FilePath $SetupExe -ArgumentList $nsisArgs -PassThru
  # Cache Handle before WaitForExit so Windows PowerShell 5.1 populates ExitCode reliably.
  try { $null = $proc.Handle } catch {}
  $proc.WaitForExit()
  $exitCode = if ($null -ne $proc.ExitCode) { [int]$proc.ExitCode } else { 0 }
  Write-UpdateLog "NSIS updater exited with code $exitCode"
  $launchExe = $null
  $waitDeadline = (Get-Date).AddSeconds(5)
  while ((Get-Date) -lt $waitDeadline) {
    if ($ExePath -and (Test-Path -LiteralPath $ExePath)) {
      $launchExe = $ExePath
      break
    }
    if ($cleanTarget) {
      $candidate = Join-Path $cleanTarget 'RayuCode.exe'
      if (Test-Path -LiteralPath $candidate) {
        $launchExe = $candidate
        break
      }
    }
    Start-Sleep -Milliseconds 200
  }
  if ($exitCode -eq 0 -and $Relaunch -eq '1') {
    if ($launchExe -and (Test-Path -LiteralPath $launchExe)) {
      Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
      $workDir = Split-Path -Parent $launchExe
      Write-UpdateLog "Relaunching RayuCode Desktop: $launchExe"
      Start-Process -FilePath $launchExe -WorkingDirectory $workDir
    } else {
      Write-UpdateLog "Skipping relaunch: executable not found at $ExePath or $cleanTarget"
    }
  } elseif ($Relaunch -eq '1') {
    Write-UpdateLog "Skipping relaunch because NSIS updater exited with code $exitCode"
  }
} catch {
  Write-UpdateLog "Windows NSIS update failed: $($_.Exception.Message)"
  exit 1
}
`,
        "utf8"
      )
      this.spawnUpdater("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        scriptPath,
        "-ParentPid",
        pid,
        "-SetupExe",
        artifactPath,
        "-ExePath",
        exePath,
        "-TargetDir",
        targetPath,
        "-Relaunch",
        relaunchFlag,
        "-LogPath",
        logPath,
      ])
      return
    }

    if (mode === "win-portable") {
      const scriptPath = path.join(this.updatesDir, "apply-update.ps1")
      fs.writeFileSync(
        scriptPath,
        `param(
  [int]$ParentPid,
  [string]$ZipPath,
  [string]$TargetDir,
  [string]$Relaunch,
  [string]$LogPath
)
$ErrorActionPreference = 'Stop'
function Write-UpdateLog([string]$Message) {
  if (-not $LogPath) { return }
  try {
    $ts = (Get-Date).ToString('o')
    Add-Content -LiteralPath $LogPath -Value "[$ts] $Message" -Encoding UTF8
  } catch {}
}
function Stop-RayuTargetProcesses([string]$Dir) {
  if (-not $Dir) { return }
  $prefix = $Dir.TrimEnd('\\', '/') + '\\'
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $deadline) {
    $matches = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
    if ($matches.Count -eq 0) { return }
    Start-Sleep -Milliseconds 250
  }
  $remaining = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
  foreach ($p in $remaining) {
    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
  }
  if ($remaining.Count -gt 0) { Start-Sleep -Milliseconds 400 }
}
Wait-Process -Id $ParentPid -Timeout 30 -ErrorAction SilentlyContinue
Stop-RayuTargetProcesses $TargetDir
Start-Sleep -Milliseconds 400
$ExtractDir = Join-Path ([System.IO.Path]::GetTempPath()) ("rayucode-upd-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $ExtractDir -Force | Out-Null
$CleanTarget = $TargetDir.TrimEnd('\\', '/')
$StagedDir = "$CleanTarget.new.$PID"
$BackupDir = "$CleanTarget.bak.$PID"
$MovedOld = $false
try {
  Write-UpdateLog "Starting Windows portable update: target=$CleanTarget"
  Expand-Archive -LiteralPath $ZipPath -DestinationPath $ExtractDir -Force
  $FoundExe = Get-ChildItem -LiteralPath $ExtractDir -Filter 'RayuCode.exe' -File -Recurse | Select-Object -First 1
  if (-not $FoundExe) { throw 'RayuCode.exe missing in update archive.' }
  $SourceDir = $FoundExe.Directory.FullName
  if (Test-Path -LiteralPath $StagedDir) { Remove-Item -LiteralPath $StagedDir -Recurse -Force }
  if (Test-Path -LiteralPath $BackupDir) { Remove-Item -LiteralPath $BackupDir -Recurse -Force }
  Copy-Item -LiteralPath $SourceDir -Destination $StagedDir -Recurse -Force
  Get-ChildItem -LiteralPath $StagedDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $CleanTarget) {
    Move-Item -LiteralPath $CleanTarget -Destination $BackupDir -Force
    $MovedOld = $true
  }
  Move-Item -LiteralPath $StagedDir -Destination $CleanTarget -Force
  if (Test-Path -LiteralPath $BackupDir) { Remove-Item -LiteralPath $BackupDir -Recurse -Force -ErrorAction SilentlyContinue }
  $InstalledExe = Join-Path $CleanTarget 'RayuCode.exe'
  if ($Relaunch -eq '1' -and (Test-Path -LiteralPath $InstalledExe)) {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    Write-UpdateLog "Relaunching RayuCode Desktop: $InstalledExe"
    Start-Process -FilePath $InstalledExe -WorkingDirectory $CleanTarget
  }
} catch {
  Write-UpdateLog "Windows portable update failed: $($_.Exception.Message)"
  if ($MovedOld -and (Test-Path -LiteralPath $BackupDir) -and -not (Test-Path -LiteralPath $CleanTarget)) {
    try { Move-Item -LiteralPath $BackupDir -Destination $CleanTarget -Force } catch {}
  }
  if (Test-Path -LiteralPath $StagedDir) { Remove-Item -LiteralPath $StagedDir -Recurse -Force -ErrorAction SilentlyContinue }
  exit 1
} finally {
  if (Test-Path -LiteralPath $ExtractDir) { Remove-Item -LiteralPath $ExtractDir -Recurse -Force -ErrorAction SilentlyContinue }
}
`,
        "utf8"
      )
      this.spawnUpdater("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        scriptPath,
        "-ParentPid",
        pid,
        "-ZipPath",
        artifactPath,
        "-TargetDir",
        targetPath,
        "-Relaunch",
        relaunchFlag,
        "-LogPath",
        logPath,
      ])
    }
  }

  public dispose(): void {
    this.disposed = true
    if (this.initialTimer !== null) {
      clearTimeout(this.initialTimer)
      this.initialTimer = null
    }
    if (this.periodicTimer !== null) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
    this.removeAllListeners()
  }
}
