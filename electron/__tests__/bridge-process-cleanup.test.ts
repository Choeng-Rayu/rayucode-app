import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatWindowsApplicationControlMessage,
  isSameSocketPath,
  isWindowsApplicationControlError,
  matchesApiBridgeCommandLine,
  normalizeSocketMatchKey,
  parseWindowsBridgeCimOutput,
  readDaemonPidsFromRegistries,
  tokenizeCommandLine,
} from "../shared/bridge-process-cleanup.js";

describe("bridge-process-cleanup", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches Windows socket paths case-insensitively across separator styles", () => {
    const a = "C:\\Users\\Meas Sophanarith\\.rayu\\desktop-instance\\run\\rayu-api.sock";
    const b = "c:/users/meas sophanarith/.rayu/desktop-instance/run/rayu-api.sock";
    expect(normalizeSocketMatchKey(a, "win32")).toBe(
      normalizeSocketMatchKey(b, "win32"),
    );
    expect(isSameSocketPath(a, b, "win32")).toBe(true);
    expect(
      isSameSocketPath(
        a,
        "C:\\Users\\Other\\.rayu\\desktop-instance\\run\\rayu-api.sock",
        "win32",
      ),
    ).toBe(false);
  });

  it("tokenizes quoted Windows command lines containing spaces", () => {
    const cmd =
      '"C:\\Users\\Meas Sophanarith\\AppData\\Roaming\\rayucode\\engine\\versions\\v3.0.63\\rayu.exe" --no-update api-bridge --api-socket "C:\\Users\\Meas Sophanarith\\.rayu\\desktop-instance\\run\\rayu-api.sock"';
    expect(tokenizeCommandLine(cmd)).toEqual([
      "C:\\Users\\Meas Sophanarith\\AppData\\Roaming\\rayucode\\engine\\versions\\v3.0.63\\rayu.exe",
      "--no-update",
      "api-bridge",
      "--api-socket",
      "C:\\Users\\Meas Sophanarith\\.rayu\\desktop-instance\\run\\rayu-api.sock",
    ]);
    expect(
      matchesApiBridgeCommandLine(
        cmd,
        "c:/users/meas sophanarith/.rayu/desktop-instance/run/rayu-api.sock",
        "win32",
      ),
    ).toBe(true);
    expect(
      matchesApiBridgeCommandLine(
        cmd,
        "C:\\Users\\Meas Sophanarith\\.rayu\\vscode-instance\\run\\rayu-api.sock",
        "win32",
      ),
    ).toBe(false);
  });

  it("parses both single-object and array PowerShell CIM JSON output", () => {
    const target =
      "C:\\Users\\Meas Sophanarith\\.rayu\\desktop-instance\\run\\rayu-api.sock";
    const singleObject = JSON.stringify({
      ProcessId: 4242,
      CommandLine: `"C:\\rayu.exe" --no-update api-bridge --api-socket "${target}"`,
    });
    expect(parseWindowsBridgeCimOutput(singleObject, target, 9999)).toEqual([4242]);

    const arrayOutput = JSON.stringify([
      {
        ProcessId: 9999,
        CommandLine: `"C:\\rayu.exe" api-bridge --api-socket="${target}"`,
      },
      {
        ProcessId: 5151,
        CommandLine: `"C:\\rayu.exe" serve`,
      },
      {
        ProcessId: 6262,
        CommandLine: `"C:\\rayu.exe" api-bridge --api-socket="${target.toLowerCase()}"`,
      },
    ]);
    expect(parseWindowsBridgeCimOutput(arrayOutput, target, 9999)).toEqual([6262]);
  });

  it("rejects recycled non-rayu PIDs in servers.json by default while resolving matching entries", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-reg-test-"));
    tempDirs.push(tmpDir);
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      stdio: "ignore",
    });
    try {
      const daemonSocket = path.join(tmpDir, "run", "rayu.sock");
      fs.writeFileSync(
        path.join(tmpDir, "servers.json"),
        JSON.stringify({
          blazing: {
            socket: daemonSocket,
            pid: child.pid,
          },
          other: {
            socket: path.join(tmpDir, "other.sock"),
            pid: child.pid,
          },
        }),
      );
      // Identity check refuses to kill a recycled PID that is not a rayu daemon.
      expect(readDaemonPidsFromRegistries([tmpDir, tmpDir], daemonSocket)).toEqual([]);
      // Socket matching still finds the deduplicated entry when verification is bypassed.
      expect(
        readDaemonPidsFromRegistries([tmpDir, tmpDir], daemonSocket, {
          skipProcessVerification: true,
        }),
      ).toEqual([child.pid]);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("detects Windows Smart App Control / Application Control policy errors including localized errno 4551", () => {
    expect(
      isWindowsApplicationControlError(
        new Error("Program 'rayu.exe' failed to run: An Application Control policy has blocked this file"),
      ),
    ).toBe(true);
    expect(isWindowsApplicationControlError("Win32 error 0x800711C7")).toBe(true);
    expect(isWindowsApplicationControlError("spawn failed (4551)")).toBe(true);
    expect(isWindowsApplicationControlError({ errno: -4551, message: "localized error" })).toBe(true);
    expect(
      isWindowsApplicationControlError(
        new Error("wrapper", { cause: { errno: 4551, message: "localized" } }),
      ),
    ).toBe(true);
    expect(isWindowsApplicationControlError("ENOENT: file not found")).toBe(false);
    const formatted = formatWindowsApplicationControlMessage("rayu.exe");
    expect(formatted).toMatch(/Smart App Control/i);
    // Re-wrapped formatted Smart App Control errors must still be recognized downstream.
    expect(isWindowsApplicationControlError(new Error(formatted))).toBe(true);
  });
});
