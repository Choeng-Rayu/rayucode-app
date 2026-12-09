import { spawn } from "node:child_process"
import crypto from "node:crypto"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import path from "node:path"

import { getRayuAppConfigDir } from "./auth-bridge.js"
import {
  isInsideDir,
  isSafeAssetFilename,
  isTrustedDownloadUrl,
  isValidGitHubRepoSlug,
  isValidReleaseTag,
  quotePosixArg,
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
  stagedReleaseUrl?: string
  stagedNotesSummary?: string
  stagedTotalBytes?: number
}

export interface RayuDesktopUpdaterOptions {
  appVersion: string
  isPackaged: boolean
  execPath?: string
  platform?: NodeJS.Platform
  arch?: string
  appImagePath?: string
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
  try {
    fs.accessSync(targetPath, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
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
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
  child.unref()
}

export class RayuDesktopUpdater extends EventEmitter {
  private readonly options: RayuDesktopUpdaterOptions
  private readonly configDir: string
  private readonly stateFilePath: string
  private readonly updatesDir: string
  private readonly target: DetectedInstallTarget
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

  private activeCheckPromise: Promise<DesktopUpdateState> | null = null
  private activeDownloadPromise: Promise<DesktopUpdateState> | null = null
  private installDispatched = false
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

  private restoreStagedUpdateSync(): void {
    const {
      stagedVersion,
      stagedAssetName,
      stagedFilePath,
      stagedSha256,
      stagedReleaseUrl,
      stagedNotesSummary,
      stagedTotalBytes,
    } = this.meta

    if (!stagedVersion || !stagedFilePath || !stagedSha256) {
      return
    }
    if (!isVersionNewer(stagedVersion, this.options.appVersion)) {
      this.clearStagedMetadata()
      this.pruneOldUpdateDirs("")
      return
    }
    if (
      !isInsideDir(this.updatesDir, stagedFilePath) ||
      !verifyFileSha256Sync(stagedFilePath, stagedSha256)
    ) {
      this.clearStagedMetadata()
      return
    }

    this.pendingSha256 = stagedSha256
    this.state = {
      ...this.state,
      status: "ready",
      latestVersion: stagedVersion,
      assetName: stagedAssetName,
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
    delete this.meta.stagedReleaseUrl
    delete this.meta.stagedNotesSummary
    delete this.meta.stagedTotalBytes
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

      if (
        this.meta.stagedVersion === release.tag_name &&
        this.meta.stagedAssetName === matchedAsset.name &&
        this.meta.stagedFilePath &&
        this.meta.stagedSha256 &&
        (await verifyFileSha256(
          this.meta.stagedFilePath,
          this.meta.stagedSha256
        ))
      ) {
        this.pendingRelease = release
        this.pendingAsset = matchedAsset
        this.pendingSumsUrl = sumsAsset.browser_download_url
        this.pendingSha256 = this.meta.stagedSha256
        return this.emitState({
          status: "ready",
          latestVersion: release.tag_name,
          releaseUrl: release.html_url,
          releaseNotesSummary: notesSummary,
          assetName: matchedAsset.name,
          downloadedPath: this.meta.stagedFilePath,
          downloadedBytes: matchedAsset.size ?? this.meta.stagedTotalBytes,
          totalBytes: matchedAsset.size ?? this.meta.stagedTotalBytes,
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
      this.emitState({
        status: "downloading",
        latestVersion: release.tag_name,
        assetName: asset.name,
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

      const verified = await verifyFileSha256(partPath, expectedSha)
      if (!verified) {
        fs.rmSync(partPath, { force: true })
        throw new Error(`SHA-256 verification failed for ${asset.name}.`)
      }

      fs.renameSync(partPath, finalPath)
      if (this.target.installMode === "linux-appimage") {
        fs.chmodSync(finalPath, 0o755)
      }
      this.pruneOldUpdateDirs(release.tag_name)

      const stat = fs.statSync(finalPath)
      this.pendingSha256 = expectedSha
      this.meta.stagedVersion = release.tag_name
      this.meta.stagedAssetName = asset.name
      this.meta.stagedFilePath = finalPath
      this.meta.stagedSha256 = expectedSha
      this.meta.stagedReleaseUrl = release.html_url
      this.meta.stagedNotesSummary = summarizeReleaseNotes(release.body)
      this.meta.stagedTotalBytes = stat.size
      this.writeMetadata()

      return this.emitState({
        status: "ready",
        downloadedPath: finalPath,
        downloadedBytes: stat.size,
        totalBytes: stat.size,
        progressPct: 100,
        manualCommand: buildManualInstallCommand(
          this.target.installMode,
          finalPath
        ),
        error: undefined,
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
        const res = await this.fetchFn(asset.browser_download_url, {
          headers: { "User-Agent": "rayucode-desktop-updater" },
          redirect: "follow",
        })
        if (!res.ok) {
          throw new Error(`Download failed with HTTP ${res.status}`)
        }

        const headerLen = Number.parseInt(
          res.headers.get("content-length") ?? "",
          10
        )
        const totalBytes =
          Number.isFinite(headerLen) && headerLen > 0
            ? headerLen
            : asset.size ?? 0

        if (!res.body) {
          const buf = Buffer.from(await res.arrayBuffer())
          fs.writeFileSync(destPath, buf)
          this.emitState({
            downloadedBytes: buf.length,
            totalBytes: totalBytes || buf.length,
            progressPct: 100,
          })
          return
        }

        const reader = res.body.getReader()
        const out = fs.createWriteStream(destPath)
        let downloaded = 0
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

    if (!artifactPath || !expectedSha || this.state.status !== "ready") {
      return this.emitState({
        status: "error",
        error: "No verified desktop update is ready to install.",
      })
    }

    if (!verifyFileSha256Sync(artifactPath, expectedSha)) {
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
        relaunch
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

  public willApplyUpdateOnQuit(): boolean {
    if (this.installDispatched) {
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

    const res = this.installUpdate({ relaunch: false })
    return res.status === "installing"
  }

  private dispatchPostExitInstall(
    mode: DesktopInstallMode,
    artifactPath: string,
    targetPath: string,
    relaunch: boolean
  ): void {
    fs.mkdirSync(this.updatesDir, { recursive: true, mode: 0o700 })
    const pid = String(process.pid)
    const relaunchFlag = relaunch ? "1" : "0"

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

for _ in $(seq 1 120); do
  kill -0 "$PARENT_PID" 2>/dev/null || break
  sleep 0.25
done

EXTRACT_DIR="$(mktemp -d)"
cleanup() { rm -rf "$EXTRACT_DIR"; }
trap cleanup EXIT

ditto -xk "$ZIP_PATH" "$EXTRACT_DIR"
NEW_APP="$(find "$EXTRACT_DIR" -maxdepth 2 -name "RayuCode.app" -type d | head -n 1)"
[ -n "$NEW_APP" ] || exit 1
xattr -dr com.apple.quarantine "$NEW_APP" >/dev/null 2>&1 || true

BACKUP_APP="\${TARGET_APP}.bak.$$"
rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi
if ! ditto "$NEW_APP" "$TARGET_APP"; then
  if [ -d "$BACKUP_APP" ]; then
    rm -rf "$TARGET_APP"
    mv "$BACKUP_APP" "$TARGET_APP"
  fi
  exit 1
fi
rm -rf "$BACKUP_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true

if [ "$RELAUNCH" = "1" ]; then
  open -a "$TARGET_APP"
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

for _ in $(seq 1 120); do
  kill -0 "$PARENT_PID" 2>/dev/null || break
  sleep 0.25
done

chmod 755 "$NEW_APPIMAGE"
TMP_TARGET="\${TARGET_APPIMAGE}.tmp.$$"
cp -f "$NEW_APPIMAGE" "$TMP_TARGET"
chmod 755 "$TMP_TARGET"
mv -f "$TMP_TARGET" "$TARGET_APPIMAGE"

if [ "$RELAUNCH" = "1" ]; then
  nohup "$TARGET_APPIMAGE" >/dev/null 2>&1 &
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

for _ in $(seq 1 120); do
  kill -0 "$PARENT_PID" 2>/dev/null || break
  sleep 0.25
done

EXTRACT_DIR="$(mktemp -d)"
cleanup() { rm -rf "$EXTRACT_DIR"; }
trap cleanup EXIT

tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR"
FOUND_BIN="$(find "$EXTRACT_DIR" -maxdepth 3 -name "rayucode" -type f | head -n 1)"
[ -n "$FOUND_BIN" ] || exit 1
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
  if [ -d "$BACKUP_DIR" ]; then
    mv "$BACKUP_DIR" "$TARGET_DIR"
  fi
  exit 1
fi
rm -rf "$BACKUP_DIR"

if [ "$RELAUNCH" = "1" ]; then
  nohup "\${TARGET_DIR}/rayucode" >/dev/null 2>&1 &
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
      ])
      return
    }

    if (mode === "win-nsis") {
      const scriptPath = path.join(this.updatesDir, "apply-update.ps1")
      const logPath = path.join(this.updatesDir, "last-update.log")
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
  $launchExe = if ($ExePath -and (Test-Path -LiteralPath $ExePath)) {
    $ExePath
  } elseif ($cleanTarget) {
    Join-Path $cleanTarget 'RayuCode.exe'
  } else {
    $ExePath
  }
  if ($exitCode -eq 0 -and $Relaunch -eq '1' -and $launchExe -and (Test-Path -LiteralPath $launchExe)) {
    Start-Process -FilePath $launchExe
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
      const logPath = path.join(this.updatesDir, "last-update.log")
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
try {
  Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
  $FoundExe = Get-ChildItem -Path $ExtractDir -Filter 'RayuCode.exe' -File -Recurse | Select-Object -First 1
  if (-not $FoundExe) { throw 'RayuCode.exe missing in update archive.' }
  $SourceDir = $FoundExe.Directory.FullName
  New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
  Copy-Item -Path (Join-Path $SourceDir '*') -Destination $TargetDir -Recurse -Force
  Get-ChildItem -Path $TargetDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
  $InstalledExe = Join-Path $TargetDir 'RayuCode.exe'
  if ($Relaunch -eq '1' -and (Test-Path $InstalledExe)) {
    Start-Process -FilePath $InstalledExe
  }
} catch {
  Write-UpdateLog "Windows portable update failed: $($_.Exception.Message)"
  exit 1
} finally {
  if (Test-Path $ExtractDir) { Remove-Item -Path $ExtractDir -Recurse -Force -ErrorAction SilentlyContinue }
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
