import { execFile as execFileCallback } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, type Transform } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { isInsideDir, isTrustedDownloadUrl } from "./path-and-git-guards.js";
import { EngineBlockedError, explainStartError, isSmartAppControlOn } from "./windows-block.js";

const execFileAsync = promisify(execFileCallback);

export const DEFAULT_GITHUB_REPO = "Choeng-Rayu/rayucode-v2";
export const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const SHARED_INSTALL_LOCK_FILENAME = "install.lock";
export const MANAGED_BINARY_METADATA_FILENAME = "managed-binary.json";
export const VERSION_SHA256_FILENAME = ".sha256";
const MAX_REDIRECT_HOPS = 6;
const LOCK_STALE_MS = 10 * 60 * 1000;
const LOCK_WAIT_TIMEOUT_MS = 120 * 1000;
const METADATA_TIMEOUT_MS = 15 * 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const DOWNLOAD_MAX_STALLS = 4;
const PARTIAL_DOWNLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Matches Rust updater window cap (2^29 = 512 MiB, above CI's --long=28 = 256 MiB). */
const DELTA_ZSTD_WINDOW_LOG_MAX = 29;
/** 20-byte zstd --patch-from frame ("rayu-delta-capability-probe-v1" -> "...-v1!"). */
const ZSTD_DELTA_PROBE_BASE = Buffer.from("rayu-delta-capability-probe-v1");
const ZSTD_DELTA_PROBE_TARGET = Buffer.from("rayu-delta-capability-probe-v1!");
const ZSTD_DELTA_PROBE_FRAME = Buffer.from("KLUv/SQfPQAACCEBAEFUQHYvFrs=", "base64");

interface ZstdZlibLike {
  createZstdDecompress?: (options?: {
    dictionary?: Uint8Array;
    params?: Record<number, number>;
  }) => Transform;
  zstdDecompressSync?: (
    buf: Uint8Array,
    options?: {
      dictionary?: Uint8Array;
      params?: Record<number, number>;
    },
  ) => Buffer;
  constants?: {
    ZSTD_d_windowLogMax?: number;
  };
}

let cachedZstdDeltaSupport: boolean | null = null;

/** Whether this Node/Electron runtime natively supports streaming zstd decompression. */
export function supportsZstdDecompress(): boolean {
  const z = zlib as unknown as ZstdZlibLike;
  return typeof z.createZstdDecompress === "function";
}

/**
 * Whether this Node/Electron runtime natively supports zstd `--patch-from`
 * raw-prefix (`dictionary`) decompression (added in Node 24.6 / Electron 45).
 * Verified empirically once per process rather than assuming version numbers.
 */
export function supportsZstdDeltaDecompress(): boolean {
  if (cachedZstdDeltaSupport !== null) return cachedZstdDeltaSupport;
  const z = zlib as unknown as ZstdZlibLike;
  if (
    typeof z.createZstdDecompress !== "function" ||
    typeof z.zstdDecompressSync !== "function"
  ) {
    cachedZstdDeltaSupport = false;
    return false;
  }
  try {
    const out = z.zstdDecompressSync(ZSTD_DELTA_PROBE_FRAME, {
      dictionary: ZSTD_DELTA_PROBE_BASE,
    });
    cachedZstdDeltaSupport = Buffer.isBuffer(out) && out.equals(ZSTD_DELTA_PROBE_TARGET);
  } catch {
    cachedZstdDeltaSupport = false;
  }
  return cachedZstdDeltaSupport;
}

export interface ReleaseTarget {
  platform: NodeJS.Platform;
  arch: string;
  platformStem: string;
  assetName: string;
  binaryName: string;
  archiveFormat: "tar.gz" | "exe";
  fallbackAssetName?: string;
  fallbackArchiveFormat?: "tar.gz" | "exe";
}

export interface DeltaAssetMeta {
  fromVersion: string;
  baseShaPrefix: string;
}

export interface ManagedBinaryInfo {
  version: string;
  binaryPath: string;
  installedAt: string;
  extensionVersion?: string;
  assetName: string;
  sha256: string;
}

export interface InstallerState {
  lastCheckedAt: string;
  lastExtensionVersion?: string;
  lastKnownLatestVersion?: string;
  lastError?: string;
  /** Windows did not start this version. It is not downloaded again while Smart App Control is on. */
  blockedVersion?: string;
}

export type InstallProgressPhase =
  | "checking"
  | "downloading"
  | "verifying"
  | "extracting"
  | "installing"
  | "up_to_date"
  | "ready"
  | "error";

export interface InstallProgressEvent {
  phase: InstallProgressPhase;
  version?: string;
  percent?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  message: string;
}

export type FetchLike = typeof fetch;

export interface InstallerOptions {
  storageDir: string;
  extensionVersion?: string;
  /** Optional version of an existing non-managed binary (e.g. from daemon hello) to avoid redundant downloads when already current. */
  installedVersionHint?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  repo?: string;
  force?: boolean;
  checkIntervalMs?: number;
  /** Optional User-Agent header value for GitHub metadata and release requests. */
  userAgent?: string;
  /** Optional additional local `versions/` directories to search for verified delta base binaries (used in tests or custom CLI homes). */
  sharedVersionsDirs?: string[];
  fetchImpl?: FetchLike;
  onProgress?: (event: InstallProgressEvent) => void;
  /** Throws an `EngineBlockedError` if Windows does not start this version. */
  checkStart?: (binaryPath: string) => Promise<void>;
  isBlocking?: () => Promise<boolean>;
}

export interface EnsureBinaryResult {
  binaryPath: string;
  version: string;
  updated: boolean;
  source: "managed-cached" | "managed-downloaded" | "managed-updated";
}

export interface UpdateCheckResult {
  checked: boolean;
  updated: boolean;
  currentVersion?: string;
  latestVersion?: string;
  binaryPath?: string;
  error?: string;
}

const TARGET_MAP: Record<string, Omit<ReleaseTarget, "platform" | "arch">> = {
  "linux:x64": {
    platformStem: "linux-x86_64",
    assetName: "rayu-linux-x86_64.tar.gz",
    binaryName: "rayu-linux-x86_64",
    archiveFormat: "tar.gz",
  },
  "linux:arm64": {
    platformStem: "linux-aarch64",
    assetName: "rayu-linux-aarch64.tar.gz",
    binaryName: "rayu-linux-aarch64",
    archiveFormat: "tar.gz",
  },
  "darwin:arm64": {
    platformStem: "macos-aarch64",
    assetName: "rayu-macos-aarch64.tar.gz",
    binaryName: "rayu-macos-aarch64",
    archiveFormat: "tar.gz",
  },
  "darwin:x64": {
    platformStem: "macos-x86_64",
    assetName: "rayu-macos-x86_64.tar.gz",
    binaryName: "rayu-macos-x86_64",
    archiveFormat: "tar.gz",
  },
  "win32:x64": {
    platformStem: "windows-x86_64",
    assetName: "rayu-windows-x86_64.tar.gz",
    binaryName: "rayu-windows-x86_64.exe",
    archiveFormat: "tar.gz",
    fallbackAssetName: "rayu-windows-x86_64.exe",
    fallbackArchiveFormat: "exe",
  },
  "win32:arm64": {
    platformStem: "windows-aarch64",
    assetName: "rayu-windows-aarch64.tar.gz",
    binaryName: "rayu-windows-aarch64.exe",
    archiveFormat: "tar.gz",
    fallbackAssetName: "rayu-windows-aarch64.exe",
    fallbackArchiveFormat: "exe",
  },
};

export function resolveReleaseTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ReleaseTarget | null {
  const entry = TARGET_MAP[`${platform}:${arch}`];
  if (!entry) return null;
  return { platform, arch, ...entry };
}

/**
 * Canonical shared versioned engine store root matching
 * `rayucode-build-support::resolve_builds_dir` byte-for-byte:
 * 1. `$RAYU_HOME/builds` when `RAYU_HOME` is set
 * 2. `%LOCALAPPDATA%\rayu\builds` on Windows when `LOCALAPPDATA` is set
 * 3. `~/.rayu/builds` otherwise
 */
export function resolveSharedEngineStoreDir(options?: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: string;
}): string {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const home = options?.homedir ?? os.homedir();
  const rayuHome = env.RAYU_HOME?.trim();
  if (rayuHome) {
    return path.join(rayuHome, "builds");
  }
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      return path.join(localAppData, "rayu", "builds");
    }
  }
  return path.join(home, ".rayu", "builds");
}

/** Canonical executable filename inside `<shared_store>/versions/<ver>/`. */
export function canonicalEngineBinaryName(
  platform: NodeJS.Platform = process.platform,
): "rayu" | "rayu.exe" {
  return platform === "win32" ? "rayu.exe" : "rayu";
}

/** Normalize a release version tag to bare semver (`3.2.1` without leading `v`). */
export function normalizeBareReleaseVersion(raw: string): string {
  return raw.trim().replace(/^v/i, "");
}

const STRICT_RELEASE_VERSION_DIR_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function isStrictReleaseVersionDir(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 64 &&
    !name.includes("..") &&
    !name.includes("/") &&
    !name.includes("\\") &&
    STRICT_RELEASE_VERSION_DIR_RE.test(name)
  );
}

function assertNotSymlinkIfExists(targetPath: string, label: string): void {
  try {
    const lstat = fs.lstatSync(targetPath);
    if (lstat.isSymbolicLink()) {
      throw new Error(`Refusing symlinked ${label}: ${targetPath}`);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return;
    throw err;
  }
}

function ensurePrivateNonSymlinkDir(dirPath: string, label: string): void {
  assertNotSymlinkIfExists(dirPath, label);
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  const lstat = fs.lstatSync(dirPath);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new Error(`Refusing non-directory or symlinked ${label}: ${dirPath}`);
  }
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // ignore if directory is owned by another allowed parent in tests
    }
  }
}

export interface BinaryValidationResult {
  valid: boolean;
  version?: string;
  binaryPath?: string;
  reason?: string;
}

export type ExecFileVersionProbe = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * Verify that `binaryPath` is a safe, genuine Rust `rayu` engine executable
 * (rejecting legacy Node.js `rayu-cli`, symlinks into world-writable dirs,
 * group/world-writable binaries, and relative/CWD lookups on Windows) (`SEC-4`).
 */
export async function isValidRustEngineBinary(
  binaryPath: string,
  options?: {
    timeoutMs?: number;
    platform?: NodeJS.Platform;
    execFileImpl?: ExecFileVersionProbe;
  },
): Promise<BinaryValidationResult> {
  const platform = options?.platform ?? process.platform;
  const trimmed = binaryPath?.trim() ?? "";
  if (!trimmed || trimmed.includes("\0")) {
    return { valid: false, reason: "empty or invalid binary path" };
  }
  const isAbs =
    platform === "win32" ? path.win32.isAbsolute(trimmed) : path.isAbsolute(trimmed);
  if (!isAbs) {
    return { valid: false, reason: "binary path must be absolute (rejecting CWD lookup)" };
  }

  let resolvedPath: string;
  try {
    resolvedPath = fs.realpathSync(trimmed);
  } catch (err) {
    return {
      valid: false,
      reason: `binary does not exist: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch (err) {
    return {
      valid: false,
      reason: `cannot stat binary: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!stat.isFile()) {
    return { valid: false, reason: "binary path is not a regular file" };
  }

  if (platform !== "win32") {
    if (typeof process.getuid === "function") {
      const uid = process.getuid();
      if (stat.uid !== uid && stat.uid !== 0) {
        return { valid: false, reason: "binary is owned by another user" };
      }
    }
    if ((stat.mode & 0o022) !== 0) {
      return { valid: false, reason: "binary is group/world writable" };
    }
    try {
      fs.accessSync(resolvedPath, fs.constants.X_OK);
    } catch {
      return { valid: false, reason: "binary is not executable" };
    }
    try {
      const parentStat = fs.statSync(path.dirname(resolvedPath));
      if ((parentStat.mode & 0o002) !== 0) {
        return {
          valid: false,
          reason: "binary resides in a world-writable directory",
        };
      }
    } catch {
      return { valid: false, reason: "cannot stat binary parent directory" };
    }
  }

  const probe: ExecFileVersionProbe =
    options?.execFileImpl ??
    (async (file, args, opts) => {
      const out = await execFileAsync(file, [...args], opts);
      return {
        stdout: String(out.stdout ?? ""),
        stderr: String(out.stderr ?? ""),
      };
    });

  try {
    const { stdout } = await probe(resolvedPath, ["--no-update", "version", "--json"], {
      timeout: options?.timeoutMs ?? 2000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    });
    const parsed = JSON.parse(stdout.trim()) as {
      version?: unknown;
      update_semver?: unknown;
      git_hash?: unknown;
    };
    const hasGitHash = typeof parsed.git_hash === "string" && parsed.git_hash.trim().length > 0;
    const rawVer =
      typeof parsed.update_semver === "string" && parsed.update_semver.trim()
        ? parsed.update_semver.trim()
        : typeof parsed.version === "string"
          ? parsed.version.trim()
          : "";
    if (!hasGitHash || !rawVer || !isValidReleaseTag(rawVer)) {
      return {
        valid: false,
        reason: "binary did not return a valid Rust rayu version JSON report",
      };
    }
    return {
      valid: true,
      version: normalizeBareReleaseVersion(rawVer),
      binaryPath: resolvedPath,
    };
  } catch (err) {
    return {
      valid: false,
      reason: `version probe failed (legacy Node CLI or broken binary): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Parse an incremental delta release asset name:
 * `rayu-delta-<platformStem>-from-<fromVersion>-<baseShaPrefix>.tar.zst`
 */
export function parseDeltaAssetName(
  assetName: string,
  platformStem: string,
): DeltaAssetMeta | null {
  const prefix = `rayu-delta-${platformStem}-from-`;
  const suffix = ".tar.zst";
  if (!assetName.startsWith(prefix) || !assetName.endsWith(suffix)) {
    return null;
  }
  const body = assetName.slice(prefix.length, assetName.length - suffix.length);
  const splitIdx = body.lastIndexOf("-");
  if (splitIdx <= 0) return null;
  const fromVersion = body.slice(0, splitIdx);
  const baseShaPrefix = body.slice(splitIdx + 1);
  if (
    !fromVersion ||
    fromVersion.includes("/") ||
    fromVersion.includes("\\") ||
    fromVersion.includes("..") ||
    !/^[A-Za-z0-9.+_-]+$/.test(fromVersion)
  ) {
    return null;
  }
  if (
    baseShaPrefix.length < 16 ||
    baseShaPrefix.length > 64 ||
    !/^[0-9a-fA-F]+$/.test(baseShaPrefix)
  ) {
    return null;
  }
  return {
    fromVersion,
    baseShaPrefix: baseShaPrefix.toLowerCase(),
  };
}

const RELEASE_TAG_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function isValidReleaseTag(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return false;
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    return false;
  }
  return RELEASE_TAG_RE.test(trimmed);
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const stripped = raw.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const dashIdx = stripped.indexOf("-");
  const core = dashIdx === -1 ? stripped : stripped.slice(0, dashIdx);
  const pre = dashIdx === -1 ? "" : stripped.slice(dashIdx + 1);
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n, idx) => !Number.isFinite(n) || n < 0 || String(n) !== parts[idx])) {
    return null;
  }
  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    prerelease: pre ? pre.split(".") : [],
  };
}

/**
 * Compare two release version tags (`a` vs `b`).
 * Returns 1 if `a > b`, -1 if `a < b`, 0 if equivalent.
 */
export function compareReleaseVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = a.trim().replace(/^v/i, "");
    const nb = b.trim().replace(/^v/i, "");
    if (na === nb) return 0;
    return na > nb ? 1 : -1;
  }
  for (const [va, vb] of [
    [pa.major, pb.major],
    [pa.minor, pb.minor],
    [pa.patch, pb.patch],
  ] as const) {
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const sa = pa.prerelease[i];
    const sb = pb.prerelease[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const isNumA = /^\d+$/.test(sa);
    const isNumB = /^\d+$/.test(sb);
    if (isNumA && isNumB) {
      const na = Number.parseInt(sa, 10);
      const nb = Number.parseInt(sb, 10);
      if (na !== nb) return na > nb ? 1 : -1;
    } else if (isNumA !== isNumB) {
      return isNumA ? -1 : 1;
    } else if (sa !== sb) {
      return sa > sb ? 1 : -1;
    }
  }
  return 0;
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-fA-F]{64})\s+[*]?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const file = match[2].trim().replace(/^\.\//, "");
    const base = path.posix.basename(file);
    map.set(file, hash);
    if (!map.has(base)) map.set(base, hash);
  }
  return map;
}

export async function computeSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex").toLowerCase();
}

function readTarOctalOrBase256(buf: Buffer, offset: number, length: number): number {
  const slice = buf.subarray(offset, offset + length);
  if ((slice[0] & 0x80) !== 0) {
    let val = 0n;
    for (let i = 1; i < slice.length; i += 1) {
      val = (val << 8n) | BigInt(slice[i]);
    }
    return Number(val);
  }
  const str = slice.toString("ascii").replace(/\0.*$/, "").trim();
  if (!str) return 0;
  const parsed = Number.parseInt(str, 8);
  return Number.isFinite(parsed) ? parsed : 0;
}

function readNullTerminatedUtf8(buf: Buffer, offset: number, length: number): string {
  const end = buf.indexOf(0, offset);
  const limit = end !== -1 && end < offset + length ? end : offset + length;
  return buf.subarray(offset, limit).toString("utf8");
}

function parsePaxPath(payload: Buffer): string | undefined {
  const text = payload.toString("utf8");
  let idx = 0;
  while (idx < text.length) {
    const space = text.indexOf(" ", idx);
    if (space === -1) break;
    const len = Number.parseInt(text.slice(idx, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, idx + len).replace(/\n$/, "");
    const eq = record.indexOf("=");
    if (eq !== -1 && record.slice(0, eq) === "path") {
      return record.slice(eq + 1);
    }
    idx += len;
  }
  return undefined;
}

function normalizeArchiveEntryPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes("\0")) return null;
  const slashNorm = rawPath.replace(/\\/g, "/");
  // SEC-4: strictly reject absolute paths, Windows drive letters, and `..` traversal.
  if (slashNorm.startsWith("/") || /^[A-Za-z]:/.test(slashNorm)) {
    return null;
  }
  const cleaned = slashNorm.replace(/^\.\/+/, "");
  if (!cleaned) return null;
  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) return null;
  return cleaned;
}

function isUnsafeArchiveEntryPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes("\0")) return true;
  const slashNorm = rawPath.replace(/\\/g, "/");
  if (slashNorm.startsWith("/") || /^[A-Za-z]:/.test(slashNorm)) return true;
  const segments = slashNorm.split("/");
  return segments.some((seg) => seg === "..");
}

function isForbiddenTarEntryType(typeFlag: string): boolean {
  // Reject hardlinks ('1'), symlinks ('2'), char devices ('3'),
  // block devices ('4'), and FIFOs ('6') (`SEC-4`).
  return (
    typeFlag === "1" ||
    typeFlag === "2" ||
    typeFlag === "3" ||
    typeFlag === "4" ||
    typeFlag === "6"
  );
}

function matchesExtractedBinary(entryPath: string, binaryName: string): boolean {
  const normalized = normalizeArchiveEntryPath(entryPath);
  if (!normalized) return false;
  const base = path.posix.basename(normalized);
  if (base === binaryName) return true;
  if (base === "rayu" || base === "rayu.exe") return true;
  return false;
}

function isCompanionRuntimeFile(entryPath: string, targetBinaryName: string): boolean {
  const normalized = normalizeArchiveEntryPath(entryPath);
  if (!normalized) return false;
  const base = path.posix.basename(normalized);
  if (base === `${targetBinaryName}.bin` || base === "rayu.bin") return true;
  if (/^lib(?:ssl|crypto)\.so(?:\..+)?$/.test(base)) return true;
  if (/\.(?:dll|dylib)$/i.test(base)) return true;
  return false;
}

type TarDecompressorKind =
  | { format: "tar.gz" }
  | { format: "tar.zst" }
  | { format: "delta.tar.zst"; baseBinaryPath: string };

function createTarDecompressor(kind: TarDecompressorKind): Transform {
  if (kind.format === "tar.gz") {
    return zlib.createGunzip();
  }
  const z = zlib as unknown as ZstdZlibLike;
  if (typeof z.createZstdDecompress !== "function") {
    throw new Error("This Node/Electron runtime does not support zstd decompression");
  }
  const windowParamKey = z.constants?.ZSTD_d_windowLogMax;
  const params =
    typeof windowParamKey === "number"
      ? { [windowParamKey]: DELTA_ZSTD_WINDOW_LOG_MAX }
      : undefined;
  if (kind.format === "delta.tar.zst") {
    const baseBytes = fs.readFileSync(kind.baseBinaryPath);
    return z.createZstdDecompress({ dictionary: baseBytes, params });
  }
  return z.createZstdDecompress(params ? { params } : undefined);
}

/**
 * Pure-Node streaming extractor shared by `.tar.gz`, `.tar.zst`, and
 * `zstd --patch-from` delta archives containing the Rayu binary and any
 * required runtime companions (e.g. portable wrapper `.bin`, OpenSSL `.so` libs).
 * Handles ustar `prefix`, GNU LongName (`L`), and PAX extended (`x`) headers.
 */
async function extractBinaryFromTarArchive(
  archivePath: string,
  targetBinaryName: string,
  destPath: string,
  kind: TarDecompressorKind,
): Promise<string[]> {
  const destDir = path.dirname(destPath);
  ensurePrivateNonSymlinkDir(destDir, "version install directory");
  const stageDir = fs.mkdtempSync(path.join(destDir, ".stage-"));
  if (process.platform !== "win32") {
    fs.chmodSync(stageDir, 0o700);
  }

  const decompressor = createTarDecompressor(kind);
  const source = fs.createReadStream(archivePath);
  source.on("error", (err) => decompressor.destroy(err));
  source.pipe(decompressor);

  let mode: "header" | "payload" | "padding" = "header";
  let eofReached = false;
  let buf = Buffer.alloc(0);
  let pendingLongName: string | undefined;
  let pendingPaxPath: string | undefined;
  let currentType = "0";
  let remainingPayload = 0;
  let remainingPadding = 0;
  let collectChunks: Buffer[] | null = null;
  let outFd: number | null = null;
  let currentStageName: string | null = null;
  let currentIsPrimary = false;
  let primaryStagePath: string | null = null;
  const companionStageFiles: Array<{ src: string; destName: string }> = [];

  const consume = (needed: number): Buffer | null => {
    if (buf.length < needed) return null;
    const slice = buf.subarray(0, needed);
    buf = buf.subarray(needed);
    return slice;
  };

  try {
    for await (const rawChunk of decompressor) {
      if (eofReached) {
        // Keep draining the decompressor to EOF so gzip CRC32 / zstd xxHash64
        // trailer checksums are always verified on the full reconstructed stream.
        continue;
      }
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);

      while (buf.length > 0) {
        if (mode === "header") {
          const header = consume(512);
          if (!header) break;
          if (header.every((b) => b === 0)) {
            buf = Buffer.alloc(0);
            eofReached = true;
            break;
          }

          const rawType = header[156];
          currentType = rawType === 0 ? "0" : String.fromCharCode(rawType);
          const size = readTarOctalOrBase256(header, 124, 12);
          const name = readNullTerminatedUtf8(header, 0, 100);
          const magic = header.subarray(257, 263).toString("ascii");
          const prefix = magic.startsWith("ustar")
            ? readNullTerminatedUtf8(header, 345, 155)
            : "";

          const headerPath = prefix ? `${prefix}/${name}` : name;
          const fullName = pendingLongName ?? pendingPaxPath ?? headerPath;

          if (currentType === "L" || currentType === "x") {
            collectChunks = [];
          } else {
            pendingLongName = undefined;
            pendingPaxPath = undefined;
            if (isForbiddenTarEntryType(currentType)) {
              throw new Error(
                `Refusing unsafe tar entry type '${currentType}' (${fullName}) in ${path.basename(archivePath)}`,
              );
            }
            if (currentType !== "g" && isUnsafeArchiveEntryPath(fullName)) {
              throw new Error(
                `Refusing unsafe tar path '${fullName}' in ${path.basename(archivePath)}`,
              );
            }
            if ((currentType === "0" || currentType === "\0") && size > 0) {
              if (matchesExtractedBinary(fullName, targetBinaryName)) {
                currentIsPrimary = true;
                currentStageName = path.basename(destPath);
                const stagePath = path.join(stageDir, currentStageName);
                outFd = fs.openSync(stagePath, "w", 0o755);
              } else if (isCompanionRuntimeFile(fullName, targetBinaryName)) {
                currentIsPrimary = false;
                const cleanName = path.posix.basename(
                  normalizeArchiveEntryPath(fullName) ?? "",
                );
                if (cleanName && !cleanName.includes("..")) {
                  currentStageName = cleanName;
                  const stagePath = path.join(stageDir, cleanName);
                  outFd = fs.openSync(stagePath, "w", 0o755);
                }
              }
            }
          }

          remainingPayload = size;
          remainingPadding = (512 - (size % 512)) % 512;
          if (remainingPayload > 0) {
            mode = "payload";
          } else if (remainingPadding > 0) {
            mode = "padding";
          } else {
            mode = "header";
          }
        } else if (mode === "payload") {
          const take = Math.min(buf.length, remainingPayload);
          const piece = consume(take);
          if (!piece) break;

          if (collectChunks) {
            collectChunks.push(Buffer.from(piece));
          } else if (outFd !== null) {
            fs.writeSync(outFd, piece);
          }

          remainingPayload -= take;
          if (remainingPayload === 0) {
            if (collectChunks) {
              const joined = Buffer.concat(collectChunks);
              if (currentType === "L") {
                pendingLongName = joined.toString("utf8").replace(/\0.*$/, "");
              } else if (currentType === "x") {
                pendingPaxPath = parsePaxPath(joined);
              }
              collectChunks = null;
            } else if (outFd !== null) {
              fs.closeSync(outFd);
              outFd = null;
              if (currentStageName) {
                const stagedFile = path.join(stageDir, currentStageName);
                if (currentIsPrimary) {
                  primaryStagePath = stagedFile;
                } else {
                  companionStageFiles.push({
                    src: stagedFile,
                    destName: currentStageName,
                  });
                }
              }
              currentStageName = null;
              currentIsPrimary = false;
            }
            mode = remainingPadding > 0 ? "padding" : "header";
          }
        } else {
          const take = Math.min(buf.length, remainingPadding);
          const skipped = consume(take);
          if (!skipped) break;
          remainingPadding -= take;
          if (remainingPadding === 0) {
            mode = "header";
          }
        }
      }
    }

    if (!primaryStagePath) {
      throw new Error(
        `Release archive ${path.basename(archivePath)} did not contain ${targetBinaryName}`,
      );
    }

    if (process.platform !== "win32") {
      fs.chmodSync(primaryStagePath, 0o755);
      for (const comp of companionStageFiles) {
        if (comp.destName.endsWith(".bin")) {
          fs.chmodSync(comp.src, 0o755);
        }
      }
    }

    // Install companion files (e.g. .bin executable & OpenSSL libs) BEFORE the
    // primary entry script so `destPath` is never observable without its runtime.
    for (const comp of companionStageFiles) {
      atomicRenameSync(comp.src, path.join(destDir, comp.destName));
    }
    atomicRenameSync(primaryStagePath, destPath);
    return companionStageFiles.map(({ destName }) => path.join(destDir, destName));
  } finally {
    if (outFd !== null) {
      try {
        fs.closeSync(outFd);
      } catch {
        // ignore close failure on cleanup path
      }
    }
    source.destroy();
    decompressor.destroy();
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {
      // ignore staging cleanup failure
    }
  }
}

export async function extractBinaryFromTarGz(
  archivePath: string,
  targetBinaryName: string,
  destPath: string,
): Promise<void> {
  await extractBinaryFromTarArchive(archivePath, targetBinaryName, destPath, {
    format: "tar.gz",
  });
}

export async function extractBinaryFromTarZst(
  archivePath: string,
  targetBinaryName: string,
  destPath: string,
  baseBinaryPath?: string,
): Promise<void> {
  await extractBinaryFromTarArchive(
    archivePath,
    targetBinaryName,
    destPath,
    baseBinaryPath
      ? { format: "delta.tar.zst", baseBinaryPath }
      : { format: "tar.zst" },
  );
}

function atomicRenameSync(src: string, dst: string): void {
  const maxAttempts = process.platform === "win32" ? 4 : 1;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      fs.renameSync(src, dst);
      return;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (process.platform === "win32" && (code === "EPERM" || code === "EBUSY")) {
        const until = Date.now() + 30 * (attempt + 1);
        while (Date.now() < until) {
          // short spin only for Windows AV/handle release during atomic swap
        }
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

function atomicWriteTextSync(filePath: string, content: string, mode = 0o600): void {
  const dir = path.dirname(filePath);
  assertNotSymlinkIfExists(dir, "metadata directory");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNotSymlinkIfExists(filePath, path.basename(filePath));
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode });
  if (process.platform !== "win32") {
    fs.chmodSync(tempPath, mode);
  }
  atomicRenameSync(tempPath, filePath);
}

function atomicWriteJsonSync(filePath: string, value: unknown): void {
  atomicWriteTextSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

function writeVersionSha256ManifestSync(
  versionDir: string,
  binaryPath: string,
  sha256: string,
  companion?: { path: string; sha256: string },
): void {
  const entries = [{ path: binaryPath, sha256 }];
  if (companion) entries.push(companion);
  const content = entries.map((entry) =>
    `${entry.sha256.toLowerCase()}  ${path.basename(entry.path)}\n`
  ).join("");
  atomicWriteTextSync(path.join(versionDir, VERSION_SHA256_FILENAME), content, 0o600);
}

const ELF_HEADER = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const SCRIPT_HEADER = Buffer.from("#!");

function hasExecutableHeader(filePath: string, header: Buffer): boolean {
  try {
    const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      const actual = Buffer.alloc(header.length);
      return fs.readSync(fd, actual) === actual.length && actual.equals(header);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function hasManifestedLinuxCompanion(storageDir: string, companion: string): boolean {
  if (!validateRunnableBinaryInRoot(storageDir, companion, "linux") ||
    !hasExecutableHeader(companion, ELF_HEADER)) return false;
  const manifest = path.join(path.dirname(companion), VERSION_SHA256_FILENAME);
  try {
    const stat = fs.lstatSync(manifest);
    return stat.isFile() && (stat.mode & 0o022) === 0 &&
      parseSha256Sums(fs.readFileSync(manifest, "utf8")).has(path.basename(companion));
  } catch {
    return false;
  }
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    if (fs.lstatSync(filePath).isSymbolicLink()) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function validateRunnableBinaryInRoot(
  storageDir: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!candidatePath || !isInsideDir(storageDir, candidatePath)) {
    return null;
  }
  try {
    const lstat = fs.lstatSync(candidatePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    const binaryPath = fs.realpathSync(candidatePath);
    const root = fs.realpathSync(storageDir);
    if (binaryPath === root || !isInsideDir(root, binaryPath)) return null;
    const stat = fs.statSync(binaryPath);
    if (!stat.isFile() || stat.size === 0) return null;
    if (platform !== "win32") {
      if ((stat.mode & 0o022) !== 0) return null;
      fs.accessSync(binaryPath, fs.constants.X_OK);
    }
    return binaryPath;
  } catch {
    return null;
  }
}

function findRunnableBinaryInVersionDir(
  storageDir: string,
  versionDir: string,
  platform: NodeJS.Platform,
  arch: string,
): string | null {
  const canonicalName = canonicalEngineBinaryName(platform);
  const target = resolveReleaseTarget(platform, arch);
  const names: string[] = [canonicalName];
  if (target && target.binaryName !== canonicalName) {
    names.push(target.binaryName);
  }
  for (const name of names) {
    const resolved = validateRunnableBinaryInRoot(
      storageDir,
      path.join(versionDir, name),
      platform,
    );
    if (resolved) return resolved;
  }
  return null;
}

function readChannelMarkerVersion(storageDir: string, fileName: string): string | null {
  const markerPath = path.join(storageDir, fileName);
  try {
    const lstat = fs.lstatSync(markerPath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    const raw = fs.readFileSync(markerPath, "utf8").trim();
    return raw || null;
  } catch {
    return null;
  }
}

function updateChannelMarkersForRelease(
  storageDir: string,
  bareVersion: string,
  platform: NodeJS.Platform,
): void {
  try {
    const existingStable = readChannelMarkerVersion(storageDir, "stable-version");
    const shouldAdvanceStable =
      !existingStable ||
      !isValidReleaseTag(existingStable) ||
      compareReleaseVersions(bareVersion, existingStable) >= 0;

    if (!shouldAdvanceStable) {
      return;
    }

    const existingShared = readChannelMarkerVersion(storageDir, "shared-server-version");
    const sharedTracksStable =
      !existingShared ||
      (existingStable !== null && existingShared === existingStable);

    atomicWriteTextSync(path.join(storageDir, "stable-version"), `${bareVersion}\n`, 0o600);
    if (platform !== "win32") {
      updateChannelLink(storageDir, "stable", bareVersion, platform);
    }

    if (sharedTracksStable) {
      atomicWriteTextSync(
        path.join(storageDir, "shared-server-version"),
        `${bareVersion}\n`,
        0o600,
      );
      if (platform !== "win32") {
        updateChannelLink(storageDir, "shared-server", bareVersion, platform);
      }
    }
  } catch {
    // Channel markers are best-effort coordination hints for CLI/shared-server.
  }
}

/**
 * Point `<channel>/rayu` at a version, in the layout that the CLI and install.sh
 * use: the channel is a folder with a link inside. It must never be a link itself.
 * They publish `<channel>/rayu`, and through such a link that replaces the program
 * in `versions/` with a link to itself, so nothing can start it any more.
 */
function updateChannelLink(
  storageDir: string,
  channelName: string,
  bareVersion: string,
  platform: NodeJS.Platform,
): void {
  const channelDir = path.join(storageDir, channelName);
  const binaryName = canonicalEngineBinaryName(platform);
  const tmpLink = path.join(channelDir, `.${binaryName}.tmp.${process.pid}.${Date.now()}`);
  try {
    // Older app versions made the channel a link. Remove the link, not its target.
    if (fs.lstatSync(channelDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      fs.unlinkSync(channelDir);
    }
    fs.mkdirSync(channelDir, { recursive: true, mode: 0o700 });
    fs.symlinkSync(path.join(storageDir, "versions", bareVersion, binaryName), tmpLink);
    fs.renameSync(tmpLink, path.join(channelDir, binaryName));
  } catch {
    try {
      fs.rmSync(tmpLink, { force: true });
    } catch {
      // ignore
    }
  }
}

export function readManagedBinaryInfo(
  storageDir: string,
  options?: { platform?: NodeJS.Platform; arch?: string },
): ManagedBinaryInfo | null {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  try {
    if (!fs.existsSync(storageDir)) return null;
    if (fs.lstatSync(storageDir).isSymbolicLink()) return null;
  } catch {
    return null;
  }

  let best: ManagedBinaryInfo | null = null;
  const consider = (candidate: ManagedBinaryInfo | null): void => {
    if (!candidate) return;
    if (!best || compareReleaseVersions(candidate.version, best.version) > 0) {
      best = candidate;
    }
  };

  // 1. Canonical `managed-binary.json` and legacy `current.json`.
  for (const metaFile of [MANAGED_BINARY_METADATA_FILENAME, "current.json"]) {
    const info = readJsonSafe<ManagedBinaryInfo>(path.join(storageDir, metaFile));
    if (!info || typeof info.binaryPath !== "string" || typeof info.version !== "string") {
      continue;
    }
    const resolved = validateRunnableBinaryInRoot(storageDir, info.binaryPath, platform);
    if (resolved) {
      consider({
        ...info,
        version: info.version.trim(),
        binaryPath: resolved,
      });
    }
  }

  // 2. Scan `<storageDir>/versions/<semver>/` (both canonical `rayu(.exe)` and
  //    legacy `<target.binaryName>`) so CLI-installed or seeded binaries are
  //    immediately reused with zero duplicate downloads.
  const versionsDir = path.join(storageDir, "versions");
  try {
    if (fs.existsSync(versionsDir) && !fs.lstatSync(versionsDir).isSymbolicLink()) {
      for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        if (!isValidReleaseTag(entry.name)) continue;
        const bareVersion = normalizeBareReleaseVersion(entry.name);
        const vdir = path.join(versionsDir, entry.name);
        const resolved = findRunnableBinaryInVersionDir(storageDir, vdir, platform, arch);
        if (!resolved) continue;
        consider({
          version: bareVersion,
          binaryPath: resolved,
          installedAt: "",
          assetName: path.basename(resolved),
          sha256: "",
        });
      }
    }
  } catch {
    // ignore scan errors
  }

  // 3. Check CLI channel markers (`shared-server-version`, `stable-version`, `current-version`).
  for (const marker of ["shared-server-version", "stable-version", "current-version"]) {
    const rawVer = readChannelMarkerVersion(storageDir, marker);
    if (!rawVer || !isValidReleaseTag(rawVer)) continue;
    const bareVer = normalizeBareReleaseVersion(rawVer);
    const vdir = path.join(versionsDir, bareVer);
    const resolved = findRunnableBinaryInVersionDir(storageDir, vdir, platform, arch);
    if (resolved) {
      consider({
        version: bareVer,
        binaryPath: resolved,
        installedAt: "",
        assetName: path.basename(resolved),
        sha256: "",
      });
    }
  }

  return best;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * Thrown when a bundled sidecar binary fails SHA-256 integrity verification
 * before or during seeding into the unified shared store (`N-2` / `SEC-1`).
 */
export class BundledBinaryIntegrityError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BundledBinaryIntegrityError";
  }
}

function parseStrictSha256Hex(raw: unknown, sourceLabel: string): string {
  if (typeof raw !== "string" || !SHA256_HEX_RE.test(raw.trim())) {
    throw new BundledBinaryIntegrityError(
      `Invalid SHA-256 digest in ${sourceLabel}: expected 64 hexadecimal characters`,
    );
  }
  return raw.trim().toLowerCase();
}

function resolveBundledExpectedSha256(
  bundledPath: string,
  explicitSha256?: string,
): { sha256?: string; source?: string } {
  if (explicitSha256 !== undefined) {
    return {
      sha256: parseStrictSha256Hex(explicitSha256, "expectedSha256"),
      source: "expectedSha256",
    };
  }

  const bundledDir = path.dirname(bundledPath);
  const bundledBase = path.basename(bundledPath);
  const manifestPath = path.join(bundledDir, "engine-manifest.json");
  if (fs.existsSync(manifestPath)) {
    let parsed: {
      binarySha256?: unknown;
      sha256?: unknown;
      assetName?: unknown;
    };
    try {
      parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
        binarySha256?: unknown;
        sha256?: unknown;
        assetName?: unknown;
      };
    } catch (err) {
      throw new BundledBinaryIntegrityError(
        `Malformed engine-manifest.json alongside bundled binary: ${manifestPath}`,
        { cause: err },
      );
    }
    if (parsed && typeof parsed === "object") {
      if (parsed.binarySha256 !== undefined && parsed.binarySha256 !== null) {
        return {
          sha256: parseStrictSha256Hex(
            parsed.binarySha256,
            "engine-manifest.json (binarySha256)",
          ),
          source: "engine-manifest.json (binarySha256)",
        };
      }
      if (parsed.sha256 !== undefined && parsed.sha256 !== null) {
        // Older GitHub-release manifests recorded the compressed archive digest in
        // `sha256`; only treat `sha256` as the extracted binary digest when the
        // manifest does not refer to a compressed archive asset.
        const isArchiveAsset =
          typeof parsed.assetName === "string" &&
          /\.(?:tar\.gz|tar\.zst|tgz|zip)$/i.test(parsed.assetName.trim());
        if (!isArchiveAsset) {
          return {
            sha256: parseStrictSha256Hex(parsed.sha256, "engine-manifest.json (sha256)"),
            source: "engine-manifest.json (sha256)",
          };
        }
      }
    }
  }

  for (const checksumFile of [`${bundledBase}.sha256`, VERSION_SHA256_FILENAME, "SHA256SUMS"]) {
    const checksumPath = path.join(bundledDir, checksumFile);
    if (!fs.existsSync(checksumPath)) continue;
    let content: string;
    try {
      content = fs.readFileSync(checksumPath, "utf8");
    } catch (err) {
      throw new BundledBinaryIntegrityError(
        `Unreadable bundled checksum file ${checksumFile}: ${checksumPath}`,
        { cause: err },
      );
    }
    const sums = parseSha256Sums(content);
    const matched = sums.get(bundledBase);
    if (matched) {
      return { sha256: matched, source: checksumFile };
    }
    if (checksumFile !== "SHA256SUMS") {
      const firstLine = content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      if (firstLine && SHA256_HEX_RE.test(firstLine)) {
        return { sha256: firstLine.toLowerCase(), source: checksumFile };
      }
    }
  }

  return {};
}

/**
 * Seed a packaged/bundled sidecar binary into the unified shared store under
 * `install.lock` with `<version>/.sha256` (`0o600`) and `managed-binary.json`
 * (`SEC-1`), verifying against `expectedSha256`, sibling `engine-manifest.json`
 * (`binarySha256` / binary `sha256`), or sibling `SHA256SUMS`/`.sha256` before
 * copying or renaming into `storeDir`. No-op when an equal or newer version
 * already exists in `storeDir`.
 */
export async function seedBundledBinaryToSharedStore(
  bundledPath: string,
  version: string,
  storeDir: string,
  options?: {
    platform?: NodeJS.Platform;
    arch?: string;
    extensionVersion?: string;
    expectedSha256?: string;
    requireExpectedSha256?: boolean;
  },
): Promise<{ binaryPath: string; version: string; seeded: boolean; sha256?: string }> {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  if (!isValidReleaseTag(version)) {
    throw new Error(`Refusing to seed unsafe bundled version: ${version}`);
  }
  const bareVersion = normalizeBareReleaseVersion(version);
  const srcStat = fs.statSync(bundledPath);
  if (!srcStat.isFile() || srcStat.size === 0) {
    throw new Error(`Bundled binary is missing or empty: ${bundledPath}`);
  }

  const expected = resolveBundledExpectedSha256(bundledPath, options?.expectedSha256);
  if (!expected.sha256 && options?.requireExpectedSha256) {
    throw new BundledBinaryIntegrityError(
      `Refusing to seed bundled binary without an expected SHA-256 digest: ${bundledPath}`,
    );
  }
  const sourceSha = await computeSha256(bundledPath);
  if (expected.sha256 && sourceSha !== expected.sha256) {
    throw new BundledBinaryIntegrityError(
      `Bundled binary SHA-256 mismatch (${expected.source}): expected ${expected.sha256}, got ${sourceSha}`,
    );
  }

  return withInstallLock(storeDir, async () => {
    const existing = readManagedBinaryInfo(storeDir, { platform, arch });
    if (existing && compareReleaseVersions(existing.version, bareVersion) >= 0) {
      return {
        binaryPath: existing.binaryPath,
        version: existing.version,
        seeded: false,
        sha256: existing.sha256 || undefined,
      };
    }

    ensurePrivateNonSymlinkDir(storeDir, "shared engine store");
    const versionsDir = path.join(storeDir, "versions");
    ensurePrivateNonSymlinkDir(versionsDir, "versions directory");
    const versionDir = path.join(versionsDir, bareVersion);
    ensurePrivateNonSymlinkDir(versionDir, "version directory");

    const finalBinaryName = canonicalEngineBinaryName(platform);
    const finalBinaryPath = path.join(versionDir, finalBinaryName);
    const tempPath = path.join(
      versionDir,
      `.${finalBinaryName}.seed.${process.pid}.${Date.now()}`,
    );
    let sha256: string;
    try {
      fs.copyFileSync(bundledPath, tempPath);
      const copiedSha = await computeSha256(tempPath);
      const expectedDigest = expected.sha256 ?? sourceSha;
      if (copiedSha !== expectedDigest) {
        throw new BundledBinaryIntegrityError(
          `Bundled binary SHA-256 mismatch after copy${expected.source ? ` (${expected.source})` : ""}: expected ${expectedDigest}, got ${copiedSha}`,
        );
      }
      if (platform !== "win32") {
        fs.chmodSync(tempPath, 0o755);
      }
      atomicRenameSync(tempPath, finalBinaryPath);
      sha256 = copiedSha;
    } catch (err) {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        // best-effort temp cleanup
      }
      throw err;
    }

    writeVersionSha256ManifestSync(versionDir, finalBinaryPath, sha256);

    const info: ManagedBinaryInfo = {
      version: bareVersion,
      binaryPath: finalBinaryPath,
      installedAt: new Date().toISOString(),
      extensionVersion: options?.extensionVersion,
      assetName: path.basename(bundledPath),
      sha256,
    };
    atomicWriteJsonSync(path.join(storeDir, MANAGED_BINARY_METADATA_FILENAME), info);
    updateChannelMarkersForRelease(storeDir, bareVersion, platform);

    return {
      binaryPath: finalBinaryPath,
      version: bareVersion,
      seeded: true,
      sha256,
    };
  });
}

export function readInstallerState(storageDir: string): InstallerState | null {
  return readJsonSafe<InstallerState>(path.join(storageDir, "state.json"));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

async function withInstallLock<T>(storageDir: string, fn: () => Promise<T>): Promise<T> {
  ensurePrivateNonSymlinkDir(storageDir, "engine store directory");
  const lockPath = path.join(storageDir, SHARED_INSTALL_LOCK_FILENAME);
  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const start = Date.now();
  let acquired = false;

  while (!acquired) {
    assertNotSymlinkIfExists(lockPath, "install.lock");
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      try {
        fs.writeSync(
          fd,
          JSON.stringify({ pid: process.pid, createdAt: Date.now(), nonce }),
        );
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw err;

      let stale = false;
      try {
        const lstat = fs.lstatSync(lockPath);
        if (lstat.isSymbolicLink()) {
          throw new Error(`Refusing symlinked install lock: ${lockPath}`, {
            cause: err,
          });
        }
        const lockInfo = readJsonSafe<{ pid?: number; createdAt?: number }>(lockPath);
        if (Date.now() - lstat.mtimeMs > LOCK_STALE_MS) {
          stale = true;
        } else if (lockInfo?.pid && !isPidAlive(lockInfo.pid)) {
          stale = true;
        }
      } catch (innerErr) {
        if (
          innerErr instanceof Error &&
          innerErr.message.includes("Refusing symlinked install lock")
        ) {
          throw innerErr;
        }
        stale = true;
      }

      if (stale) {
        try {
          fs.rmSync(lockPath, { force: true });
        } catch {
          // ignore race
        }
        continue;
      }

      if (Date.now() - start > LOCK_WAIT_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for engine installer lock at ${lockPath}`, {
          cause: err,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      const raw = fs.readFileSync(lockPath, "utf8");
      if (raw.includes(nonce)) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {
      // ignore cleanup failure
    }
  }
}

async function fetchWithTrustedRedirects(
  fetchImpl: FetchLike,
  initialUrl: string,
  init: RequestInit,
  timeoutMs: number,
  userAgent = "rayucode-engine-installer",
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (!isTrustedDownloadUrl(currentUrl)) {
      throw new Error(`Refusing untrusted download URL: ${currentUrl}`);
    }
    const signal =
      init.signal ??
      (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined);
    const res = await fetchImpl(currentUrl, {
      ...init,
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": userAgent,
        ...(init.headers ?? {}),
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`Redirect HTTP ${res.status} without Location header from ${currentUrl}`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isTrustedDownloadUrl(nextUrl)) {
        throw new Error(`Refusing untrusted redirect target: ${nextUrl}`);
      }
      currentUrl = nextUrl;
      continue;
    }
    if (res.url && !isTrustedDownloadUrl(res.url)) {
      throw new Error(`Refusing untrusted final response URL: ${res.url}`);
    }
    return res;
  }
  throw new Error(`Too many redirects (>${MAX_REDIRECT_HOPS}) fetching ${initialUrl}`);
}

async function fetchText(
  fetchImpl: FetchLike,
  url: string,
  accept = "text/plain",
  userAgent?: string,
): Promise<string> {
  const res = await fetchWithTrustedRedirects(
    fetchImpl,
    url,
    { headers: { Accept: accept } },
    METADATA_TIMEOUT_MS,
    userAgent,
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} fetching ${url}`);
  }
  return res.text();
}

export async function fetchLatestReleaseVersion(options?: {
  repo?: string;
  fetchImpl?: FetchLike;
  userAgent?: string;
}): Promise<string> {
  const repo = options?.repo ?? DEFAULT_GITHUB_REPO;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const userAgent = options?.userAgent;

  // 1. Static release-metadata CDN branch (avoids unauthenticated GitHub API limits)
  try {
    const raw = await fetchText(
      fetchImpl,
      `https://raw.githubusercontent.com/${repo}/release-metadata/releases/latest/version`,
      "text/plain",
      userAgent,
    );
    const ver = raw.trim();
    if (isValidReleaseTag(ver)) return ver;
  } catch {
    // fall through to API
  }

  // 2. GitHub Releases REST API
  try {
    const jsonText = await fetchText(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases/latest`,
      "application/vnd.github+json",
      userAgent,
    );
    const parsed = JSON.parse(jsonText) as { tag_name?: unknown };
    if (typeof parsed.tag_name === "string" && isValidReleaseTag(parsed.tag_name)) {
      return parsed.tag_name.trim();
    }
  } catch {
    // fall through to HTML redirect probe
  }

  // 3. GitHub /releases/latest HTTP redirect probe (immune to REST API rate limit)
  const res = await fetchWithTrustedRedirects(
    fetchImpl,
    `https://github.com/${repo}/releases/latest`,
    { method: "HEAD" },
    METADATA_TIMEOUT_MS,
    userAgent,
  );
  if (res.ok && res.url) {
    const match = /\/releases\/tag\/([^/?#]+)$/.exec(res.url);
    if (match?.[1]) {
      const decoded = decodeURIComponent(match[1]).trim();
      if (isValidReleaseTag(decoded)) return decoded;
    }
  }

  throw new Error(`Unable to determine latest RayuCode engine release from ${repo}`);
}

async function fetchSha256Sums(
  repo: string,
  version: string,
  fetchImpl: FetchLike,
  userAgent?: string,
): Promise<Map<string, string>> {
  // Prefer immutable GitHub Releases tag artifact first; fall back to
  // release-metadata only if GitHub Releases is rate-limited or unreachable.
  const urls = [
    `https://github.com/${repo}/releases/download/${encodeURIComponent(version)}/SHA256SUMS`,
    `https://raw.githubusercontent.com/${repo}/release-metadata/releases/${encodeURIComponent(version)}/SHA256SUMS`,
  ];
  let lastErr: unknown;
  for (const url of urls) {
    try {
      const text = await fetchText(fetchImpl, url, "text/plain", userAgent);
      const parsed = parseSha256Sums(text);
      if (parsed.size > 0) return parsed;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Failed to fetch SHA256SUMS for ${version}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

async function fetchDownloadBases(
  repo: string,
  version: string,
  fetchImpl: FetchLike,
  userAgent?: string,
): Promise<string[]> {
  const defaultBase = `https://github.com/${repo}/releases/download/${encodeURIComponent(version)}`;
  const bases: string[] = [];
  try {
    const raw = await fetchText(
      fetchImpl,
      `https://raw.githubusercontent.com/${repo}/release-metadata/releases/${encodeURIComponent(version)}/download-bases`,
      "text/plain",
      userAgent,
    );
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim().replace(/\/+$/, "");
      if (isTrustedDownloadUrl(trimmed) && !bases.includes(trimmed)) {
        bases.push(trimmed);
      }
    }
  } catch {
    // fallback to GitHub releases URL below
  }
  if (!bases.includes(defaultBase)) {
    bases.push(defaultBase);
  }
  return bases;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sanitizeFilePart(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, "_");
}

function pruneStalePartialDownloads(dir: string): void {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".part")) continue;
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(full);
        if (Date.now() - stat.mtimeMs >= PARTIAL_DOWNLOAD_MAX_AGE_MS) {
          fs.rmSync(full, { force: true });
        }
      } catch {
        // best-effort cleanup
      }
    }
  } catch {
    // ignore
  }
}

function parseContentRangeTotal(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const slashIdx = headerValue.lastIndexOf("/");
  if (slashIdx === -1) return null;
  const totalRaw = headerValue.slice(slashIdx + 1).trim();
  if (!/^\d+$/.test(totalRaw)) return null;
  const parsed = Number.parseInt(totalRaw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function defaultSharedCliVersionsDirs(target: ReleaseTarget): string[] {
  if (target.platform !== process.platform || target.arch !== process.arch) {
    return [];
  }
  return [path.join(resolveSharedEngineStoreDir({ platform: target.platform }), "versions")];
}

function candidateBaseBinariesInVersionDir(
  versionDir: string,
  target: ReleaseTarget,
): string[] {
  const candidates: string[] = [];
  if (target.platformStem === "linux-x86_64") {
    candidates.push(path.join(versionDir, "rayu-linux-x86_64.bin"));
  }
  candidates.push(path.join(versionDir, target.binaryName));
  candidates.push(
    path.join(versionDir, target.platform === "win32" ? "rayu.exe" : "rayu"),
  );
  return candidates;
}

interface DownloadCandidate {
  assetName: string;
  archiveFormat: "tar.gz" | "tar.zst" | "delta.tar.zst" | "exe";
  expectedSha: string;
  baseBinaryPath?: string;
}

async function findMatchingDeltaCandidates(options: {
  sums: Map<string, string>;
  target: ReleaseTarget;
  storageDir: string;
  previousVersion?: string;
  sharedVersionsDirs?: string[];
}): Promise<DownloadCandidate[]> {
  const { sums, target, storageDir, previousVersion, sharedVersionsDirs } = options;
  const parsedDeltas: Array<{
    assetName: string;
    expectedSha: string;
    meta: DeltaAssetMeta;
  }> = [];
  const seenAssets = new Set<string>();

  for (const [assetName, expectedSha] of sums.entries()) {
    if (seenAssets.has(assetName)) continue;
    const meta = parseDeltaAssetName(assetName, target.platformStem);
    if (!meta) continue;
    seenAssets.add(assetName);
    parsedDeltas.push({ assetName, expectedSha, meta });
  }
  if (parsedDeltas.length === 0) return [];

  const prevNormalized = previousVersion?.trim().replace(/^v/i, "");
  parsedDeltas.sort((a, b) => {
    const aMatchesPrev = prevNormalized && a.meta.fromVersion === prevNormalized ? 1 : 0;
    const bMatchesPrev = prevNormalized && b.meta.fromVersion === prevNormalized ? 1 : 0;
    if (aMatchesPrev !== bMatchesPrev) return bMatchesPrev - aMatchesPrev;
    return compareReleaseVersions(b.meta.fromVersion, a.meta.fromVersion);
  });

  const roots = [
    path.join(storageDir, "versions"),
    ...(sharedVersionsDirs ?? defaultSharedCliVersionsDirs(target)),
  ];
  const shaCache = new Map<string, string | null>();
  const hashOf = async (filePath: string): Promise<string | null> => {
    if (shaCache.has(filePath)) return shaCache.get(filePath) ?? null;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size === 0) {
        shaCache.set(filePath, null);
        return null;
      }
      const digest = await computeSha256(filePath);
      shaCache.set(filePath, digest);
      return digest;
    } catch {
      shaCache.set(filePath, null);
      return null;
    }
  };

  const matched: DownloadCandidate[] = [];
  for (const entry of parsedDeltas) {
    const verVariants = [entry.meta.fromVersion, `v${entry.meta.fromVersion}`];
    let foundBase: string | undefined;
    outer: for (const root of roots) {
      for (const verName of verVariants) {
        const vdir = path.join(root, verName);
        for (const candidatePath of candidateBaseBinariesInVersionDir(vdir, target)) {
          const actualSha = await hashOf(candidatePath);
          if (actualSha && actualSha.startsWith(entry.meta.baseShaPrefix)) {
            foundBase = candidatePath;
            break outer;
          }
        }
      }
    }
    if (foundBase) {
      matched.push({
        assetName: entry.assetName,
        archiveFormat: "delta.tar.zst",
        expectedSha: entry.expectedSha,
        baseBinaryPath: foundBase,
      });
    }
  }
  return matched;
}

async function downloadFileWithProgress(
  fetchImpl: FetchLike,
  url: string,
  partPath: string,
  version: string,
  onProgress?: (event: InstallProgressEvent) => void,
  userAgent?: string,
  label = "Rayu engine",
): Promise<void> {
  fs.mkdirSync(path.dirname(partPath), { recursive: true });
  let downloadedBytes = 0;
  try {
    const stat = fs.statSync(partPath);
    if (stat.isFile() && stat.size > 0) {
      downloadedBytes = stat.size;
    }
  } catch {
    downloadedBytes = 0;
  }

  let totalBytes = 0;
  let lastReportedOverall = -1;
  let lastReportedUnboundedBytes = downloadedBytes;
  let stalls = 0;
  let lastError: unknown;

  while (stalls < DOWNLOAD_MAX_STALLS) {
    const resumeFrom = downloadedBytes;
    const headers: Record<string, string> = {};
    if (resumeFrom > 0) {
      headers.Range = `bytes=${resumeFrom}-`;
    }

    let res: Response;
    try {
      res = await fetchWithTrustedRedirects(
        fetchImpl,
        url,
        { headers },
        DOWNLOAD_TIMEOUT_MS,
        userAgent,
      );
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing untrusted")) {
        throw err;
      }
      lastError = err;
      stalls += 1;
      continue;
    }

    if (resumeFrom > 0 && res.status === 416) {
      const rangeTotal = parseContentRangeTotal(res.headers.get("content-range"));
      if (rangeTotal !== null && resumeFrom === rangeTotal) {
        return;
      }
      try {
        fs.rmSync(partPath, { force: true });
      } catch {
        // ignore
      }
      downloadedBytes = 0;
      totalBytes = 0;
      lastReportedOverall = -1;
      lastReportedUnboundedBytes = 0;
      stalls += 1;
      continue;
    }

    if (resumeFrom > 0 && res.status === 200) {
      // Server ignored Range and is resending from byte 0.
      downloadedBytes = 0;
      lastReportedOverall = -1;
      lastReportedUnboundedBytes = 0;
    } else if (resumeFrom > 0 && res.status !== 206) {
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        throw new Error(`HTTP ${res.status} ${res.statusText} resuming ${url}`);
      }
      lastError = new Error(`HTTP ${res.status} ${res.statusText} resuming ${url}`);
      stalls += 1;
      continue;
    } else if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} ${res.statusText} downloading ${url}`);
    }

    if (!res.body) {
      throw new Error(`Empty response body downloading ${url}`);
    }

    const contentLengthRaw = res.headers.get("content-length");
    const contentLength = contentLengthRaw ? Number.parseInt(contentLengthRaw, 10) : 0;
    if (totalBytes <= 0) {
      const rangeTotal = parseContentRangeTotal(res.headers.get("content-range"));
      if (rangeTotal !== null) {
        totalBytes = rangeTotal;
      } else if (Number.isFinite(contentLength) && contentLength > 0) {
        totalBytes =
          res.status === 206 ? downloadedBytes + contentLength : contentLength;
      }
    }

    const writeMode = res.status === 206 && downloadedBytes > 0 ? "a" : "w";
    const out = fs.createWriteStream(partPath, { flags: writeMode });
    const bytesBefore = downloadedBytes;

    try {
      const reader = Readable.fromWeb(res.body as unknown as WebReadableStream);
      for await (const rawChunk of reader) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        downloadedBytes += chunk.length;
        if (!out.write(chunk)) {
          await new Promise<void>((resolve) => out.once("drain", resolve));
        }
        if (onProgress) {
          if (totalBytes > 0) {
            const overallPct = Math.min(
              85,
              Math.floor((downloadedBytes / totalBytes) * 85),
            );
            if (
              overallPct >= lastReportedOverall + 2 ||
              downloadedBytes >= totalBytes
            ) {
              lastReportedOverall = overallPct;
              onProgress({
                phase: "downloading",
                version,
                percent: overallPct,
                downloadedBytes,
                totalBytes,
                message: `Downloading ${label} ${version} (${overallPct}%, ${formatMegabytes(downloadedBytes)} / ${formatMegabytes(totalBytes)}) — please wait...`,
              });
            }
          } else if (downloadedBytes - lastReportedUnboundedBytes >= 256 * 1024) {
            lastReportedUnboundedBytes = downloadedBytes;
            onProgress({
              phase: "downloading",
              version,
              downloadedBytes,
              message: `Downloading ${label} ${version} (${formatMegabytes(downloadedBytes)}) — please wait...`,
            });
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.on("error", reject);
        out.end(resolve);
      });

      if (totalBytes > 0 && downloadedBytes < totalBytes) {
        lastError = new Error(
          `Download ended early (${downloadedBytes} of ${totalBytes} bytes)`,
        );
        stalls = downloadedBytes > bytesBefore ? 0 : stalls + 1;
        continue;
      }
      return;
    } catch (err) {
      out.destroy();
      lastError = err;
      stalls = downloadedBytes > bytesBefore ? 0 : stalls + 1;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed downloading ${url} after ${DOWNLOAD_MAX_STALLS} stalled attempts`);
}

/**
 * Prune obsolete semver release directories inside `<storageDir>/versions/`
 * while protecting CLI channel pins, developer self-dev directories, and
 * refusing any symlink traversal (`SEC-5`).
 */
export function cleanupOldVersions(storageDir: string, keepVersions: string[]): void {
  const versionsDir = path.join(storageDir, "versions");
  try {
    if (!fs.existsSync(storageDir) || fs.lstatSync(storageDir).isSymbolicLink()) return;
    if (!fs.existsSync(versionsDir)) return;
    const versionsLstat = fs.lstatSync(versionsDir);
    if (versionsLstat.isSymbolicLink() || !versionsLstat.isDirectory()) return;
  } catch {
    return;
  }

  const keepSet = new Set<string>();
  const addKeep = (raw?: string | null): void => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    keepSet.add(trimmed);
    keepSet.add(normalizeBareReleaseVersion(trimmed));
  };

  for (const v of keepVersions) addKeep(v);
  for (const marker of [
    "stable-version",
    "current-version",
    "shared-server-version",
    "canary-version",
  ]) {
    addKeep(readChannelMarkerVersion(storageDir, marker));
  }
  const manifest = readJsonSafe<{ stable?: unknown; canary?: unknown }>(
    path.join(storageDir, "manifest.json"),
  );
  if (typeof manifest?.stable === "string") addKeep(manifest.stable);
  if (typeof manifest?.canary === "string") addKeep(manifest.canary);
  for (const metaFile of [MANAGED_BINARY_METADATA_FILENAME, "current.json"]) {
    const info = readJsonSafe<{ version?: unknown }>(path.join(storageDir, metaFile));
    if (typeof info?.version === "string") addKeep(info.version);
  }

  let realVersionsDir: string;
  try {
    realVersionsDir = fs.realpathSync(versionsDir);
  } catch {
    return;
  }

  try {
    const entries = fs.readdirSync(versionsDir, { withFileTypes: true });
    for (const entry of entries) {
      // SEC-5: never follow or delete symlinked entries inside versions/.
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      // Preserve non-semver dirs (e.g. local self-dev git-hash directories).
      if (!isStrictReleaseVersionDir(entry.name)) continue;
      if (keepSet.has(entry.name) || keepSet.has(normalizeBareReleaseVersion(entry.name))) {
        continue;
      }
      const target = path.join(versionsDir, entry.name);
      try {
        const lstat = fs.lstatSync(target);
        if (lstat.isSymbolicLink() || !lstat.isDirectory()) continue;
        const realTarget = fs.realpathSync(target);
        if (
          realTarget === realVersionsDir ||
          path.dirname(realTarget) !== realVersionsDir ||
          !isInsideDir(realVersionsDir, realTarget)
        ) {
          continue;
        }
        fs.rmSync(realTarget, { recursive: true, force: true });
      } catch {
        // Best-effort only: running Windows .exe may hold a file handle until restart
      }
    }
  } catch {
    // ignore cleanup failure
  }
}

/** A version that Windows blocks must not take the place of one that works. */
async function checkThatWindowsStartsIt(binaryPath: string): Promise<void> {
  if (process.platform !== "win32") return;
  try {
    await execFileAsync(binaryPath, ["--no-update", "version", "--json"], {
      timeout: 20_000,
      windowsHide: true,
    });
  } catch (error) {
    const explained = await explainStartError(error);
    if (explained instanceof EngineBlockedError) throw explained;
  }
}

async function installVersionLocked(options: {
  storageDir: string;
  version: string;
  target: ReleaseTarget;
  repo: string;
  extensionVersion?: string;
  previousVersion?: string;
  sharedVersionsDirs?: string[];
  userAgent?: string;
  fetchImpl: FetchLike;
  onProgress?: (event: InstallProgressEvent) => void;
  checkStart?: (binaryPath: string) => Promise<void>;
  repairUpgradeCandidate?: boolean;
}): Promise<ManagedBinaryInfo> {
  const {
    storageDir,
    version,
    target,
    repo,
    extensionVersion,
    previousVersion,
    sharedVersionsDirs,
    userAgent,
    fetchImpl,
    onProgress,
    checkStart = checkThatWindowsStartsIt,
  } = options;

  if (!isValidReleaseTag(version)) {
    throw new Error(`Refusing unsafe release tag: ${version}`);
  }

  const bareVersion = normalizeBareReleaseVersion(version);
  ensurePrivateNonSymlinkDir(storageDir, "shared engine store");
  const versionsDir = path.join(storageDir, "versions");
  ensurePrivateNonSymlinkDir(versionsDir, "versions directory");
  const versionDir = path.join(versionsDir, bareVersion);
  const canonicalBinName = canonicalEngineBinaryName(target.platform);
  const finalBinaryPath = path.join(versionDir, canonicalBinName);

  // Zero-duplicate fast path: if CLI or another product already installed this
  // exact version in the shared store, verify/record its metadata and reuse it.
  const preExisting = findRunnableBinaryInVersionDir(
    storageDir,
    versionDir,
    target.platform,
    target.arch,
  );
  if (preExisting && !options.repairUpgradeCandidate) {
    await checkStart(preExisting);
    const existingSha = await computeSha256(preExisting);
    if (!fs.existsSync(path.join(versionDir, VERSION_SHA256_FILENAME))) {
      writeVersionSha256ManifestSync(versionDir, preExisting, existingSha);
    }
    const info: ManagedBinaryInfo = {
      version,
      binaryPath: preExisting,
      installedAt: new Date().toISOString(),
      extensionVersion,
      assetName: path.basename(preExisting),
      sha256: existingSha,
    };
    atomicWriteJsonSync(path.join(storageDir, MANAGED_BINARY_METADATA_FILENAME), info);
    updateChannelMarkersForRelease(storageDir, bareVersion, target.platform);
    onProgress?.({
      phase: "ready",
      version,
      percent: 100,
      message: `Rayu engine ${version} ready in shared store — starting daemon...`,
    });
    return info;
  }

  const sums = await fetchSha256Sums(repo, version, fetchImpl, userAgent);
  const candidates: DownloadCandidate[] = [];

  if (supportsZstdDeltaDecompress()) {
    const deltaCandidates = await findMatchingDeltaCandidates({
      sums,
      target,
      storageDir,
      previousVersion,
      sharedVersionsDirs,
    });
    candidates.push(...deltaCandidates);
  }

  if (supportsZstdDecompress()) {
    const zstAssetName = `rayu-zst-${target.platformStem}.tar.zst`;
    const zstSha = sums.get(zstAssetName);
    if (zstSha) {
      candidates.push({
        assetName: zstAssetName,
        archiveFormat: "tar.zst",
        expectedSha: zstSha,
      });
    }
  }

  const primarySha = sums.get(target.assetName);
  if (primarySha) {
    candidates.push({
      assetName: target.assetName,
      archiveFormat: target.archiveFormat,
      expectedSha: primarySha,
    });
  }
  if (target.fallbackAssetName && target.fallbackArchiveFormat) {
    const fallbackSha = sums.get(target.fallbackAssetName);
    if (fallbackSha) {
      candidates.push({
        assetName: target.fallbackAssetName,
        archiveFormat: target.fallbackArchiveFormat,
        expectedSha: fallbackSha,
      });
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      `SHA256SUMS for ${version} does not include ${target.assetName}${target.fallbackAssetName ? ` or ${target.fallbackAssetName}` : ""}`,
    );
  }

  const bases = await fetchDownloadBases(repo, version, fetchImpl, userAgent);
  const tempDownloadDir = path.join(storageDir, "tmp");
  ensurePrivateNonSymlinkDir(tempDownloadDir, "installer temp directory");
  pruneStalePartialDownloads(tempDownloadDir);

  let installedAssetName: string | undefined;
  let extractedCompanions: string[] = [];
  let lastError: unknown;

  for (const candidate of candidates) {
    const partPath = path.join(
      tempDownloadDir,
      `${sanitizeFilePart(version)}-${sanitizeFilePart(candidate.assetName)}.part`,
    );
    const downloadLabel =
      candidate.archiveFormat === "delta.tar.zst"
        ? "Rayu engine delta"
        : "Rayu engine";

    const downloadFromBases = async (): Promise<boolean> => {
      for (const base of bases) {
        const url = `${base}/${encodeURIComponent(candidate.assetName)}`;
        try {
          onProgress?.({
            phase: "downloading",
            version,
            percent: 0,
            message: `Downloading ${downloadLabel} ${version} — please wait...`,
          });
          await downloadFileWithProgress(
            fetchImpl,
            url,
            partPath,
            version,
            onProgress,
            userAgent,
            downloadLabel,
          );
          return true;
        } catch (err) {
          lastError = err;
        }
      }
      return false;
    };

    const hadExistingPart = (() => {
      try {
        return fs.statSync(partPath).size > 0;
      } catch {
        return false;
      }
    })();

    if (!(await downloadFromBases())) {
      continue;
    }

    let removePartOnExit = false;
    try {
      onProgress?.({
        phase: "verifying",
        version,
        percent: 90,
        message: `Verifying Rayu engine ${version} SHA-256 checksum — please wait...`,
      });
      let actualSha = await computeSha256(partPath);
      if (actualSha !== candidate.expectedSha && hadExistingPart) {
        // A previously interrupted `.part` file may be stale or corrupted;
        // discard it and retry once cleanly from byte 0 before failing closed.
        try {
          fs.rmSync(partPath, { force: true });
        } catch {
          // ignore
        }
        if (await downloadFromBases()) {
          actualSha = await computeSha256(partPath);
        }
      }
      if (actualSha !== candidate.expectedSha) {
        removePartOnExit = true;
        throw new Error(
          `Checksum mismatch for ${candidate.assetName}: expected ${candidate.expectedSha}, got ${actualSha}`,
        );
      }

      ensurePrivateNonSymlinkDir(versionDir, "version directory");
      if (candidate.archiveFormat === "exe") {
        onProgress?.({
          phase: "installing",
          version,
          percent: 98,
          message: `Installing Rayu engine ${version} — please wait...`,
        });
        atomicRenameSync(partPath, finalBinaryPath);
      } else {
        onProgress?.({
          phase: "extracting",
          version,
          percent: 95,
          message:
            candidate.archiveFormat === "delta.tar.zst"
              ? `Applying Rayu engine delta ${version} — please wait...`
              : `Extracting Rayu engine ${version} — please wait...`,
        });
        const tarKind: TarDecompressorKind =
          candidate.archiveFormat === "delta.tar.zst" && candidate.baseBinaryPath
            ? { format: "delta.tar.zst", baseBinaryPath: candidate.baseBinaryPath }
            : candidate.archiveFormat === "tar.zst"
              ? { format: "tar.zst" }
              : { format: "tar.gz" };
        extractedCompanions = await extractBinaryFromTarArchive(
          partPath,
          target.binaryName,
          finalBinaryPath,
          tarKind,
        );
        removePartOnExit = true;
      }

      if (process.platform !== "win32") {
        fs.chmodSync(finalBinaryPath, 0o755);
      }
      installedAssetName = candidate.assetName;
      break;
    } catch (err) {
      removePartOnExit = true;
      lastError = err;
    } finally {
      if (removePartOnExit) {
        try {
          fs.rmSync(partPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  if (!installedAssetName) {
    throw new Error(
      `Failed to install Rayu engine ${version}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  try {
    await checkStart(finalBinaryPath);
  } catch (error) {
    fs.rmSync(versionDir, { recursive: true, force: true });
    throw error;
  }

  // SEC-1: compute and persist the extracted binary's SHA-256 in `<versionDir>/.sha256`
  // (`0o600`) and `managed-binary.json` so `runtime_upgrade.rs` verifies it before exec.
  const binarySha256 = await computeSha256(finalBinaryPath);
  const payload = extractedCompanions.find((file) =>
    target.platform === "linux" && path.basename(file) === `${target.binaryName}.bin` &&
    hasExecutableHeader(file, ELF_HEADER)
  );
  const companion = payload ? { path: payload, sha256: await computeSha256(payload) } : undefined;
  writeVersionSha256ManifestSync(versionDir, finalBinaryPath, binarySha256, companion);

  const info: ManagedBinaryInfo = {
    version,
    binaryPath: finalBinaryPath,
    installedAt: new Date().toISOString(),
    extensionVersion,
    assetName: installedAssetName,
    sha256: binarySha256,
  };
  if (!options.repairUpgradeCandidate) {
    atomicWriteJsonSync(path.join(storageDir, MANAGED_BINARY_METADATA_FILENAME), info);
    updateChannelMarkersForRelease(storageDir, bareVersion, target.platform);
    cleanupOldVersions(storageDir, [bareVersion, previousVersion ?? ""]);
  }

  onProgress?.({
    phase: "ready",
    version,
    percent: 100,
    message: `Rayu engine ${version} installed — starting daemon...`,
  });
  return info;
}

/**
 * Portable Linux releases keep their startup launcher and native engine side by side.
 * The daemon upgrades using the native engine covered by the verified release archive.
 */
export async function prepareRuntimeUpgradeCandidate(
  binaryPath: string,
  options: Pick<InstallerOptions, "storageDir" | "platform" | "arch" | "repo" | "fetchImpl">,
): Promise<string> {
  const { storageDir } = options;
  const target = resolveReleaseTarget(options.platform ?? process.platform, options.arch ?? process.arch);
  if (target?.platform !== "linux") {
    return binaryPath;
  }

  const versionDir = path.dirname(binaryPath);
  const version = path.basename(versionDir);
  if (!isStrictReleaseVersionDir(version) ||
    path.dirname(versionDir) !== path.resolve(storageDir, "versions") ||
    !validateRunnableBinaryInRoot(storageDir, binaryPath, target.platform) ||
    !hasExecutableHeader(binaryPath, SCRIPT_HEADER)) {
    return binaryPath;
  }

  const companion = path.join(versionDir, `${target.binaryName}.bin`);
  if (hasManifestedLinuxCompanion(storageDir, companion)) return companion;

  return withInstallLock(storageDir, async () => {
    if (hasManifestedLinuxCompanion(storageDir, companion)) return companion;
    // Older manifests covered only the wrapper. Get the companion digest from a
    // checksum-verified archive so the existing local payload cannot vouch for itself.
    const installed = await installVersionLocked({
      storageDir,
      version: `v${version}`,
      target,
      repo: options.repo ?? DEFAULT_GITHUB_REPO,
      fetchImpl: options.fetchImpl ?? fetch,
      repairUpgradeCandidate: true,
    });
    if (hasManifestedLinuxCompanion(storageDir, companion)) return companion;
    if (hasExecutableHeader(installed.binaryPath, ELF_HEADER)) return installed.binaryPath;
    throw new Error(`Rayu engine ${version} has no checksum-verified Linux executable for daemon upgrade.`);
  });
}

function writeInstallerStateSafe(storageDir: string, state: InstallerState): void {
  try {
    atomicWriteJsonSync(path.join(storageDir, "state.json"), state);
  } catch {
    // non-fatal metadata write
  }
}

/**
 * Ensure a runnable managed `rayu` binary is installed in `storageDir`.
 * Returns the cached managed binary immediately unless `force` is true.
 */
export async function ensureManagedBinary(
  options: InstallerOptions,
): Promise<EnsureBinaryResult> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const target = resolveReleaseTarget(platform, arch);
  if (!target) {
    const message = `No prebuilt Rayu engine release is available for ${platform}/${arch}`;
    options.onProgress?.({ phase: "error", message });
    throw new Error(message);
  }

  const existing = readManagedBinaryInfo(options.storageDir, { platform, arch });
  if (existing && !options.force) {
    return {
      binaryPath: existing.binaryPath,
      version: existing.version,
      updated: false,
      source: "managed-cached",
    };
  }

  const repo = options.repo ?? DEFAULT_GITHUB_REPO;
  const fetchImpl = options.fetchImpl ?? fetch;
  let activeVersion: string | undefined = existing?.version;

  try {
    return await withInstallLock(options.storageDir, async () => {
      const insideLockExisting = readManagedBinaryInfo(options.storageDir, { platform, arch });
      if (insideLockExisting && !options.force) {
        return {
          binaryPath: insideLockExisting.binaryPath,
          version: insideLockExisting.version,
          updated: false,
          source: "managed-cached",
        };
      }

      options.onProgress?.({
        phase: "checking",
        message: "Checking latest Rayu engine release — please wait...",
      });
      const latestVersion = await fetchLatestReleaseVersion({
        repo,
        fetchImpl,
        userAgent: options.userAgent,
      });
      activeVersion = latestVersion;

      if (
        insideLockExisting &&
        compareReleaseVersions(latestVersion, insideLockExisting.version) <= 0
      ) {
        writeInstallerStateSafe(options.storageDir, {
          lastCheckedAt: new Date().toISOString(),
          lastExtensionVersion: options.extensionVersion,
          lastKnownLatestVersion: latestVersion,
        });
        options.onProgress?.({
          phase: "up_to_date",
          version: insideLockExisting.version,
          percent: 100,
          message: `Rayu engine ${insideLockExisting.version} is already up to date`,
        });
        return {
          binaryPath: insideLockExisting.binaryPath,
          version: insideLockExisting.version,
          updated: false,
          source: "managed-cached",
        };
      }

      const installed = await installVersionLocked({
        storageDir: options.storageDir,
        version: latestVersion,
        target,
        repo,
        extensionVersion: options.extensionVersion,
        previousVersion: insideLockExisting?.version,
        sharedVersionsDirs: options.sharedVersionsDirs,
        userAgent: options.userAgent,
        fetchImpl,
        onProgress: options.onProgress,
        checkStart: options.checkStart,
      });

      writeInstallerStateSafe(options.storageDir, {
        lastCheckedAt: new Date().toISOString(),
        lastExtensionVersion: options.extensionVersion,
        lastKnownLatestVersion: latestVersion,
      });

      return {
        binaryPath: installed.binaryPath,
        version: installed.version,
        updated: true,
        source: insideLockExisting ? "managed-updated" : "managed-downloaded",
      };
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    options.onProgress?.({
      phase: "error",
      ...(activeVersion ? { version: activeVersion } : {}),
      message,
    });
    throw err;
  }
}

/**
 * Check GitHub Releases for a newer managed binary and install it if newer.
 * Respects `checkIntervalMs` cooldown unless `force` is true or `extensionVersion` changed.
 */
export async function checkAndUpdateManagedBinary(
  options: InstallerOptions,
): Promise<UpdateCheckResult> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const target = resolveReleaseTarget(platform, arch);
  if (!target) {
    const error = `Unsupported platform ${platform}/${arch}`;
    options.onProgress?.({ phase: "error", message: error });
    return {
      checked: false,
      updated: false,
      error,
    };
  }

  const current = readManagedBinaryInfo(options.storageDir, { platform, arch });
  const state = readInstallerState(options.storageDir);
  const checkIntervalMs =
    options.checkIntervalMs ?? DEFAULT_UPDATE_CHECK_INTERVAL_MS;
  const extensionChanged =
    Boolean(options.extensionVersion) &&
    state?.lastExtensionVersion !== options.extensionVersion;
  const hasValidVersionHint = Boolean(
    options.installedVersionHint && isValidReleaseTag(options.installedVersionHint),
  );
  const canHonorCooldown =
    Boolean(current) || (hasValidVersionHint && !state?.lastError);

  if (canHonorCooldown && !options.force && !extensionChanged && state?.lastCheckedAt) {
    const lastCheckedMs = Date.parse(state.lastCheckedAt);
    if (Number.isFinite(lastCheckedMs) && Date.now() - lastCheckedMs < checkIntervalMs) {
      return {
        checked: false,
        updated: false,
        currentVersion: current?.version ?? options.installedVersionHint?.trim(),
        latestVersion: state.lastKnownLatestVersion,
        binaryPath: current?.binaryPath,
      };
    }
  }

  const repo = options.repo ?? DEFAULT_GITHUB_REPO;
  const fetchImpl = options.fetchImpl ?? fetch;
  let activeVersion: string | undefined = current?.version;

  try {
    return await withInstallLock(options.storageDir, async () => {
      const latestCurrent = readManagedBinaryInfo(options.storageDir, { platform, arch });
      options.onProgress?.({
        phase: "checking",
        message: "Checking for Rayu engine updates — please wait...",
      });
      const latestVersion = await fetchLatestReleaseVersion({
        repo,
        fetchImpl,
        userAgent: options.userAgent,
      });
      activeVersion = latestVersion;

      const isStillBlocked =
        state?.blockedVersion === latestVersion &&
        !options.force &&
        (await (options.isBlocking ?? isSmartAppControlOn)());
      if (isStillBlocked) throw new EngineBlockedError("smart-app-control");

      const effectiveCurrentVersion =
        latestCurrent?.version ??
        (options.installedVersionHint &&
        isValidReleaseTag(options.installedVersionHint)
          ? options.installedVersionHint.trim()
          : undefined);

      if (
        effectiveCurrentVersion &&
        compareReleaseVersions(latestVersion, effectiveCurrentVersion) <= 0
      ) {
        writeInstallerStateSafe(options.storageDir, {
          lastCheckedAt: new Date().toISOString(),
          lastExtensionVersion: options.extensionVersion,
          lastKnownLatestVersion: latestVersion,
        });
        options.onProgress?.({
          phase: "up_to_date",
          version: effectiveCurrentVersion,
          percent: 100,
          message: `Rayu engine ${effectiveCurrentVersion} is up to date`,
        });
        return {
          checked: true,
          updated: false,
          currentVersion: effectiveCurrentVersion,
          latestVersion,
          binaryPath: latestCurrent?.binaryPath,
        };
      }

      const installed = await installVersionLocked({
        storageDir: options.storageDir,
        version: latestVersion,
        target,
        repo,
        extensionVersion: options.extensionVersion,
        previousVersion: latestCurrent?.version,
        sharedVersionsDirs: options.sharedVersionsDirs,
        userAgent: options.userAgent,
        fetchImpl,
        onProgress: options.onProgress,
        checkStart: options.checkStart,
      });

      writeInstallerStateSafe(options.storageDir, {
        lastCheckedAt: new Date().toISOString(),
        lastExtensionVersion: options.extensionVersion,
        lastKnownLatestVersion: latestVersion,
      });

      return {
        checked: true,
        updated: true,
        currentVersion: installed.version,
        latestVersion,
        binaryPath: installed.binaryPath,
      };
    });
  } catch (err) {
    const isBlocked = err instanceof EngineBlockedError && current;
    const message = isBlocked
      ? `${err.message} Version ${activeVersion} is not used. You keep ${current.version}.`
      : err instanceof Error
        ? err.message
        : String(err);
    writeInstallerStateSafe(options.storageDir, {
      lastCheckedAt: new Date().toISOString(),
      lastExtensionVersion: options.extensionVersion,
      lastKnownLatestVersion: state?.lastKnownLatestVersion,
      lastError: message,
      ...(err instanceof EngineBlockedError ? { blockedVersion: activeVersion } : {}),
    });
    options.onProgress?.({
      phase: "error",
      ...(activeVersion ? { version: activeVersion } : {}),
      message,
    });
    return {
      checked: true,
      updated: false,
      currentVersion: current?.version,
      binaryPath: current?.binaryPath,
      error: message,
    };
  }
}
