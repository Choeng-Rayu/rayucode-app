import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

export function isBridgeLockContentionStderr(
  code: number | null,
  stderrText: string,
): boolean {
  if (code === 0 && /another bridge already owns\b/i.test(stderrText)) {
    return true;
  }
  return /harness API bridge: lock .* is held.*unreachable/i.test(stderrText);
}

export async function isUnixSocketListening(socketPath: string): Promise<boolean> {
  if (process.platform === "win32") return false;
  if (!fs.existsSync(socketPath)) return false;
  return await new Promise<boolean>((resolve) => {
    const sock = net.createConnection(socketPath);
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

function isVerifiedBridgePid(pid: number): boolean {
  if (!isProcessAlive(pid)) return false;
  if (process.platform === "linux") {
    try {
      const argv = fs
        .readFileSync(`/proc/${pid}/cmdline`, "utf8")
        .split("\0")
        .filter(Boolean);
      return argv.includes("api-bridge");
    } catch {
      return false;
    }
  }
  return true;
}

export function findOrphanedBridgePidsForSocket(
  socketPath: string,
  storageDir?: string,
): number[] {
  if (process.platform === "win32") return [];
  const resolvedTarget = path.resolve(socketPath);
  const found = new Set<number>();

  const lockFile = socketPath.endsWith(".sock")
    ? `${socketPath.slice(0, -".sock".length)}.lock`
    : `${socketPath}.lock`;
  try {
    const rawPid = fs.readFileSync(lockFile, "utf8").trim();
    const pid = Number.parseInt(rawPid, 10);
    if (
      Number.isInteger(pid) &&
      pid > 1 &&
      pid !== process.pid &&
      isVerifiedBridgePid(pid)
    ) {
      found.add(pid);
    }
  } catch {
    // Missing or empty lock file (e.g. legacy <= v3.0.38 bridge).
  }

  if (storageDir) {
    try {
      const meta = JSON.parse(
        fs.readFileSync(path.join(storageDir, "api-bridge.pid"), "utf8"),
      ) as { pid?: number; socketPath?: string };
      if (
        typeof meta.pid === "number" &&
        meta.pid > 1 &&
        meta.pid !== process.pid &&
        meta.socketPath &&
        (meta.socketPath === socketPath ||
          path.resolve(meta.socketPath) === resolvedTarget) &&
        isVerifiedBridgePid(meta.pid)
      ) {
        found.add(meta.pid);
      }
    } catch {
      // No pid metadata.
    }
  }

  if (process.platform === "linux") {
    const myUid =
      typeof process.getuid === "function" ? process.getuid() : undefined;
    try {
      for (const entry of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        const pid = Number.parseInt(entry, 10);
        if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
        if (myUid !== undefined) {
          try {
            if (fs.statSync(`/proc/${pid}`).uid !== myUid) continue;
          } catch {
            continue;
          }
        }
        try {
          const argv = fs
            .readFileSync(`/proc/${pid}/cmdline`, "utf8")
            .split("\0")
            .filter(Boolean);
          if (!argv.includes("api-bridge")) continue;
          for (let i = 0; i < argv.length; i += 1) {
            const arg = argv[i];
            if (arg === "--api-socket" && i + 1 < argv.length) {
              const candidate = argv[i + 1]!;
              if (
                candidate === socketPath ||
                path.resolve(candidate) === resolvedTarget
              ) {
                found.add(pid);
              }
            } else if (arg?.startsWith("--api-socket=")) {
              const candidate = arg.slice("--api-socket=".length);
              if (
                candidate === socketPath ||
                path.resolve(candidate) === resolvedTarget
              ) {
                found.add(pid);
              }
            }
          }
        } catch {
          // Process exited or unreadable.
        }
      }
    } catch {
      // /proc unavailable
    }
  } else if (process.platform === "darwin") {
    try {
      const out = execFileSync("ps", ["-eo", "pid=,args="], {
        encoding: "utf8",
        timeout: 2000,
      });
      for (const line of out.split(/\r?\n/)) {
        const match = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (!match) continue;
        const pid = Number.parseInt(match[1] ?? "", 10);
        const args = match[2] ?? "";
        if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
        if (
          /\bapi-bridge\b/.test(args) &&
          (args.includes(`--api-socket ${socketPath}`) ||
            args.includes(`--api-socket=${socketPath}`) ||
            args.includes(`--api-socket ${resolvedTarget}`) ||
            args.includes(`--api-socket=${resolvedTarget}`))
        ) {
          found.add(pid);
        }
      }
    } catch {
      // ps unavailable
    }
  }

  return Array.from(found);
}

export async function reclaimOrphanedBridgeLock(
  socketPath: string,
  storageDir?: string,
): Promise<boolean> {
  if (await isUnixSocketListening(socketPath)) {
    return false;
  }
  const pids = findOrphanedBridgePidsForSocket(socketPath, storageDir);
  if (pids.length === 0) return false;
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already exited.
    }
  }
  const graceDeadline = Date.now() + 1500;
  while (Date.now() < graceDeadline) {
    if (pids.every((pid) => !isProcessAlive(pid))) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  for (const pid of pids) {
    if (!isProcessAlive(pid)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline) {
    if (pids.every((pid) => !isProcessAlive(pid))) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  try {
    if (!(await isUnixSocketListening(socketPath))) {
      fs.unlinkSync(socketPath);
    }
  } catch {
    // Absent.
  }
  return true;
}
