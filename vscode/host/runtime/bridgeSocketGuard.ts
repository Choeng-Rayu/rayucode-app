import fs from "node:fs";
import path from "node:path";
import {
  findBridgePidsForSocket,
  isBridgeEndpointListening,
  terminatePidsBestEffort,
} from "../../../electron/shared/bridge-process-cleanup.js";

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
  return isBridgeEndpointListening(socketPath);
}

export function findOrphanedBridgePidsForSocket(
  socketPath: string,
  storageDir?: string,
): number[] {
  return findBridgePidsForSocket(socketPath, {
    pidFilePath: storageDir ? path.join(storageDir, "api-bridge.pid") : undefined,
  });
}

export async function reclaimOrphanedBridgeLock(
  socketPath: string,
  storageDir?: string,
): Promise<boolean> {
  if (await isBridgeEndpointListening(socketPath)) {
    return false;
  }
  const pids = findOrphanedBridgePidsForSocket(socketPath, storageDir);
  if (pids.length === 0) return false;
  await terminatePidsBestEffort(pids, { graceMs: 1500, hardMs: 1000 });
  if (process.platform !== "win32") {
    try {
      if (!(await isUnixSocketListening(socketPath))) {
        fs.unlinkSync(socketPath);
      }
    } catch {
      // Absent.
    }
  }
  return true;
}
