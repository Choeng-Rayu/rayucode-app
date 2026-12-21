import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { transportEndpoint } from "@rayu-dev/rayucode-sdk";

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

export function normalizeSocketMatchKey(
  socketPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = socketPath.trim();
  if (!trimmed) return "";
  if (platform === "win32") {
    const resolved = path.win32.resolve(trimmed);
    return resolved.replace(/\\/g, "/").toLowerCase();
  }
  return path.resolve(trimmed);
}

export function isSameSocketPath(
  left: string | undefined | null,
  right: string | undefined | null,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!left || !right) return false;
  return (
    normalizeSocketMatchKey(left, platform) ===
    normalizeSocketMatchKey(right, platform)
  );
}

/**
 * Split a command line string into tokens, preserving Windows/POSIX double-quoted
 * arguments containing spaces (such as `C:\Users\First Last\.rayu\...`).
 */
export function tokenizeCommandLine(commandLine: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function matchesApiBridgeArgv(
  argv: readonly string[],
  socketPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!argv.includes("api-bridge")) return false;
  const targetKey = normalizeSocketMatchKey(socketPath, platform);
  if (!targetKey) return false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--api-socket" && i + 1 < argv.length) {
      const candidate = argv[i + 1] ?? "";
      if (normalizeSocketMatchKey(candidate, platform) === targetKey) {
        return true;
      }
    } else if (arg.startsWith("--api-socket=")) {
      const candidate = arg.slice("--api-socket=".length);
      if (normalizeSocketMatchKey(candidate, platform) === targetKey) {
        return true;
      }
    }
  }
  return false;
}

export function matchesApiBridgeCommandLine(
  commandLine: string,
  socketPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!commandLine || !commandLine.includes("api-bridge")) return false;
  return matchesApiBridgeArgv(tokenizeCommandLine(commandLine), socketPath, platform);
}

export interface WindowsRayuProcessEntry {
  pid: number;
  commandLine: string;
}

/**
 * Parse JSON emitted by PowerShell:
 * `Get-CimInstance Win32_Process ... | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`
 */
export function parseWindowsRayuCimEntries(
  stdout: string,
  selfPid: number = process.pid,
): WindowsRayuProcessEntry[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const entries: WindowsRayuProcessEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as { ProcessId?: unknown; CommandLine?: unknown };
    const pid =
      typeof rec.ProcessId === "number"
        ? rec.ProcessId
        : typeof rec.ProcessId === "string"
          ? Number.parseInt(rec.ProcessId, 10)
          : NaN;
    const commandLine = typeof rec.CommandLine === "string" ? rec.CommandLine : "";
    if (!Number.isInteger(pid) || pid <= 1 || pid === selfPid) continue;
    entries.push({ pid, commandLine });
  }
  return entries;
}

export function parseWindowsBridgeCimOutput(
  stdout: string,
  socketPath: string,
  selfPid: number = process.pid,
): number[] {
  const found = new Set<number>();
  for (const entry of parseWindowsRayuCimEntries(stdout, selfPid)) {
    if (matchesApiBridgeCommandLine(entry.commandLine, socketPath, "win32")) {
      found.add(entry.pid);
    }
  }
  return Array.from(found);
}

function queryWindowsRayuProcesses(): Map<number, string> | null {
  try {
    const psScript =
      "$procs = @(Get-CimInstance Win32_Process -Filter \"Name = 'rayu.exe' OR Name = 'rayucode.exe' OR Name LIKE 'rayu-windows-%.exe'\" -ErrorAction SilentlyContinue | Select-Object ProcessId,CommandLine); if ($procs.Count -gt 0) { $procs | ConvertTo-Json -Compress }";
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      {
        encoding: "utf8",
        timeout: 3_000,
        windowsHide: true,
      },
    );
    const map = new Map<number, string>();
    for (const entry of parseWindowsRayuCimEntries(out, process.pid)) {
      map.set(entry.pid, entry.commandLine);
    }
    return map;
  } catch {
    return null;
  }
}

function queryDarwinProcessTable(): Map<number, string> | null {
  try {
    const out = execFileSync("ps", ["-eo", "pid=,args="], {
      encoding: "utf8",
      timeout: 2_000,
    });
    const map = new Map<number, string>();
    for (const line of out.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number.parseInt(match[1] ?? "", 10);
      const args = match[2] ?? "";
      if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
        map.set(pid, args);
      }
    }
    return map;
  } catch {
    return null;
  }
}

function readLinuxProcArgv(pid: number): string[] | null {
  try {
    return fs
      .readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .filter(Boolean);
  } catch {
    return null;
  }
}

function looksLikeRayuDaemonCommand(argv: readonly string[]): boolean {
  if (argv.length === 0) return false;
  const exe = path.basename(argv[0] ?? "").toLowerCase();
  const isRayuExe = exe.includes("rayu") || argv.some((part) => /\brayu\b/i.test(part));
  return isRayuExe && argv.includes("serve");
}

function readCandidateLockPid(lockPath: string): number | undefined {
  try {
    const rawPid = fs.readFileSync(lockPath, "utf8").trim();
    const lockPid = Number.parseInt(rawPid, 10);
    return isProcessAlive(lockPid) ? lockPid : undefined;
  } catch {
    return undefined;
  }
}

function readCandidatePidFile(
  pidFilePath: string,
  socketPath: string,
  platform: NodeJS.Platform,
): number | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(pidFilePath, "utf8")) as {
      pid?: unknown;
      socketPath?: unknown;
    };
    if (
      typeof meta.pid === "number" &&
      isProcessAlive(meta.pid) &&
      typeof meta.socketPath === "string" &&
      isSameSocketPath(meta.socketPath, socketPath, platform)
    ) {
      return meta.pid;
    }
  } catch {
    // No valid pid metadata.
  }
  return undefined;
}

export function findBridgePidsForSocket(
  socketPath: string,
  options?: {
    pidFilePath?: string;
    platform?: NodeJS.Platform;
  },
): number[] {
  const platform = options?.platform ?? process.platform;
  const found = new Set<number>();

  const lockPath = socketPath.endsWith(".sock")
    ? `${socketPath.slice(0, -".sock".length)}.lock`
    : `${socketPath}.lock`;
  const lockPid = readCandidateLockPid(lockPath);
  const metaPid = options?.pidFilePath
    ? readCandidatePidFile(options.pidFilePath, socketPath, platform)
    : undefined;
  const hintPids = [lockPid, metaPid].filter((p): p is number => p !== undefined);

  if (platform === "linux") {
    for (const pid of hintPids) {
      const argv = readLinuxProcArgv(pid);
      if (argv && argv.includes("api-bridge")) {
        found.add(pid);
      }
    }
    const myUid =
      typeof process.getuid === "function" ? process.getuid() : undefined;
    try {
      for (const entry of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        const pid = Number.parseInt(entry, 10);
        if (!isProcessAlive(pid)) continue;
        if (myUid !== undefined) {
          try {
            if (fs.statSync(`/proc/${pid}`).uid !== myUid) continue;
          } catch {
            continue;
          }
        }
        const argv = readLinuxProcArgv(pid);
        if (argv && matchesApiBridgeArgv(argv, socketPath, "linux")) {
          found.add(pid);
        }
      }
    } catch {
      // /proc unavailable.
    }
  } else if (platform === "darwin") {
    const table = queryDarwinProcessTable();
    if (table) {
      for (const pid of hintPids) {
        const args = table.get(pid);
        if (args && /\bapi-bridge\b/.test(args)) {
          found.add(pid);
        }
      }
      for (const [pid, args] of table) {
        if (matchesApiBridgeCommandLine(args, socketPath, "darwin")) {
          found.add(pid);
        }
      }
    } else {
      for (const pid of hintPids) {
        found.add(pid);
      }
    }
  } else if (platform === "win32") {
    // Always verify candidate PIDs against live rayu.exe/rayucode.exe processes
    // so a stale rayu-api.lock PID recycled by Windows never kills an unrelated app.
    const winProcs = queryWindowsRayuProcesses();
    if (winProcs) {
      for (const pid of hintPids) {
        const cmd = winProcs.get(pid);
        if (cmd !== undefined && (!cmd || /\bapi-bridge\b/i.test(cmd))) {
          found.add(pid);
        }
      }
      for (const [pid, cmd] of winProcs) {
        if (matchesApiBridgeCommandLine(cmd, socketPath, "win32")) {
          found.add(pid);
        }
      }
    }
  }

  return Array.from(found);
}

/**
 * Read live, identity-verified daemon PIDs from one or more `servers.json`
 * registries whose `socket` matches `daemonSocketPath`.
 */
export function readDaemonPidsFromRegistries(
  homeDirs: readonly string[],
  daemonSocketPath: string,
  options?: {
    platform?: NodeJS.Platform;
    skipProcessVerification?: boolean;
  },
): number[] {
  const platform = options?.platform ?? process.platform;
  const candidates = new Set<number>();
  const seenHomes = new Set<string>();
  for (const homeDir of homeDirs) {
    if (!homeDir) continue;
    const key = normalizeSocketMatchKey(homeDir, platform);
    if (seenHomes.has(key)) continue;
    seenHomes.add(key);
    try {
      const raw = fs.readFileSync(path.join(homeDir, "servers.json"), "utf8");
      const registry = JSON.parse(raw) as Record<
        string,
        { socket?: unknown; pid?: unknown }
      >;
      for (const entry of Object.values(registry)) {
        if (
          typeof entry?.socket === "string" &&
          typeof entry?.pid === "number" &&
          isSameSocketPath(entry.socket, daemonSocketPath, platform) &&
          isProcessAlive(entry.pid)
        ) {
          candidates.add(entry.pid);
        }
      }
    } catch {
      // Missing or unreadable registry.
    }
  }

  if (candidates.size === 0 || options?.skipProcessVerification) {
    return Array.from(candidates);
  }

  const verified: number[] = [];
  if (platform === "linux") {
    for (const pid of candidates) {
      const argv = readLinuxProcArgv(pid);
      if (argv && looksLikeRayuDaemonCommand(argv)) {
        verified.push(pid);
      }
    }
  } else if (platform === "darwin") {
    const table = queryDarwinProcessTable();
    for (const pid of candidates) {
      if (!table) {
        verified.push(pid);
        continue;
      }
      const args = table.get(pid);
      if (args && looksLikeRayuDaemonCommand(tokenizeCommandLine(args))) {
        verified.push(pid);
      }
    }
  } else if (platform === "win32") {
    const winProcs = queryWindowsRayuProcesses();
    if (winProcs) {
      for (const pid of candidates) {
        const cmd = winProcs.get(pid);
        if (cmd !== undefined && (!cmd || /\bserve\b/i.test(cmd))) {
          verified.push(pid);
        }
      }
    }
  }
  return verified;
}

export function removeStaleWindowsBridgeLockIfClosed(socketPath: string): void {
  if (process.platform !== "win32") return;
  const lockPath = socketPath.endsWith(".sock")
    ? `${socketPath.slice(0, -".sock".length)}.lock`
    : `${socketPath}.lock`;
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    // non-fatal
  }
}

export async function terminatePidsBestEffort(
  pids: readonly number[],
  options?: {
    graceMs?: number;
    hardMs?: number;
    platform?: NodeJS.Platform;
  },
): Promise<void> {
  const uniquePids = Array.from(new Set(pids)).filter((pid) => isProcessAlive(pid));
  if (uniquePids.length === 0) return;

  const platform = options?.platform ?? process.platform;
  const graceMs = options?.graceMs ?? 1_500;
  const hardMs = options?.hardMs ?? 1_000;

  if (platform === "win32") {
    for (const pid of uniquePids) {
      let killedByTaskkill = false;
      try {
        execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          timeout: 3_000,
          windowsHide: true,
        });
        killedByTaskkill = true;
      } catch {
        // Fall back to direct handle termination.
      }
      if (!killedByTaskkill || isProcessAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
    }
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && uniquePids.some((pid) => isProcessAlive(pid))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return;
  }

  for (const pid of uniquePids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already exited.
    }
  }
  const graceDeadline = Date.now() + graceMs;
  while (
    Date.now() < graceDeadline &&
    uniquePids.some((pid) => isProcessAlive(pid))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const survivors = uniquePids.filter((pid) => isProcessAlive(pid));
  for (const pid of survivors) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
  if (survivors.length > 0) {
    const hardDeadline = Date.now() + hardMs;
    while (
      Date.now() < hardDeadline &&
      survivors.some((pid) => isProcessAlive(pid))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

export async function isBridgeEndpointListening(
  socketPath: string,
): Promise<boolean> {
  if (process.platform !== "win32" && !fs.existsSync(socketPath)) {
    return false;
  }
  const endpoint = transportEndpoint(socketPath);
  return await new Promise<boolean>((resolve) => {
    const sock = net.createConnection(endpoint);
    let settled = false;
    const done = (ready: boolean) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ready);
    };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(150, () => done(false));
  });
}

export async function waitForEndpointClosed(
  socketPath: string,
  timeoutMs = 2_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isBridgeEndpointListening(socketPath))) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !(await isBridgeEndpointListening(socketPath));
}

const WIN_APP_CONTROL_RE =
  /smart app control|application control(?:\s*\/\s*wdac)?\s+policy|0x800711c7|ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION|\b4551\b/i;

export function isWindowsApplicationControlError(errOrMessage: unknown): boolean {
  if (errOrMessage && typeof errOrMessage === "object") {
    const rec = errOrMessage as NodeJS.ErrnoException & {
      errno?: unknown;
      cause?: unknown;
    };
    if (rec.errno === 4551 || rec.errno === -4551) {
      return true;
    }
    if (rec.cause && isWindowsApplicationControlError(rec.cause)) {
      return true;
    }
  }
  const raw =
    errOrMessage instanceof Error
      ? `${errOrMessage.message} ${(errOrMessage as NodeJS.ErrnoException).code ?? ""}`
      : String(errOrMessage ?? "");
  return WIN_APP_CONTROL_RE.test(raw);
}

export function formatWindowsApplicationControlMessage(subject: string): string {
  return (
    `Windows Smart App Control (or an enterprise Application Control / WDAC policy) blocked ${subject} because the binary is not Authenticode-signed. ` +
    `On a personal Windows 11 PC, check Windows Security -> App & browser control -> Smart App Control; on a managed work PC, ask IT to allow RayuCode.`
  );
}
