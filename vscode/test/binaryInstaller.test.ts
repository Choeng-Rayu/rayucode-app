import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import {
  checkAndUpdateManagedBinary,
  compareReleaseVersions,
  ensureManagedBinary,
  extractBinaryFromTarGz,
  extractBinaryFromTarZst,
  fetchLatestReleaseVersion,
  isValidReleaseTag,
  parseDeltaAssetName,
  parseSha256Sums,
  readInstallerState,
  readManagedBinaryInfo,
  resolveReleaseTarget,
  supportsZstdDecompress,
  supportsZstdDeltaDecompress,
} from "../host/runtime/binaryInstaller.js";

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-installer-test-"));
  const finish = () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return Promise.resolve(fn(dir)).finally(finish);
}

test("managed engine lookup resolves the binary within its storage root", { skip: process.platform === "win32" }, async () => {
  await withTempDir((dir) => {
    const storage = path.join(dir, "storage");
    fs.mkdirSync(storage);
    const file = path.join(storage, "engine");
    fs.writeFileSync(file, "test fixture", { mode: 0o700 });
    fs.writeFileSync(path.join(storage, "current.json"), JSON.stringify({ version: "1.0.0", binaryPath: file }));
    assert.equal(readManagedBinaryInfo(storage)?.binaryPath, fs.realpathSync(file));
  });
});

function buildUstarHeader(name: string, size: number, typeflag = "0"): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(name.length, 100), "utf8");
  header.write("0000755\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += header[i];
  }
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function buildTarBuffer(
  entries: Array<{ name: string; content: Buffer; type?: string }>,
): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    if (entry.type === "L") {
      const nameBuf = Buffer.from(`${entry.content.toString("utf8")}\0`, "utf8");
      blocks.push(buildUstarHeader("././@LongLink", nameBuf.length, "L"));
      blocks.push(nameBuf);
      const pad = (512 - (nameBuf.length % 512)) % 512;
      if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
      continue;
    }
    blocks.push(buildUstarHeader(entry.name, entry.content.length, entry.type ?? "0"));
    if (entry.content.length > 0) {
      blocks.push(entry.content);
      const pad = (512 - (entry.content.length % 512)) % 512;
      if (pad > 0) blocks.push(Buffer.alloc(pad, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

function buildTarGzBuffer(
  entries: Array<{ name: string; content: Buffer; type?: string }>,
): Buffer {
  return zlib.gzipSync(buildTarBuffer(entries));
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

test("resolveReleaseTarget maps all 6 release targets and rejects unsupported arch", () => {
  assert.equal(resolveReleaseTarget("linux", "x64")?.assetName, "rayu-linux-x86_64.tar.gz");
  assert.equal(resolveReleaseTarget("linux", "arm64")?.assetName, "rayu-linux-aarch64.tar.gz");
  assert.equal(resolveReleaseTarget("darwin", "arm64")?.assetName, "rayu-macos-aarch64.tar.gz");
  assert.equal(resolveReleaseTarget("darwin", "x64")?.assetName, "rayu-macos-x86_64.tar.gz");
  assert.equal(resolveReleaseTarget("win32", "x64")?.binaryName, "rayu-windows-x86_64.exe");
  assert.equal(
    resolveReleaseTarget("win32", "arm64")?.fallbackAssetName,
    "rayu-windows-aarch64.exe",
  );
  assert.equal(resolveReleaseTarget("freebsd", "x64"), null);
});

test("isValidReleaseTag and compareReleaseVersions validate and compare semver tags accurately", () => {
  assert.equal(isValidReleaseTag("3.0.1"), true);
  assert.equal(isValidReleaseTag("v3.1.0"), true);
  assert.equal(isValidReleaseTag("3.1.0-rc.2"), true);
  assert.equal(isValidReleaseTag("../bad"), false);
  assert.equal(isValidReleaseTag("3.0.1/extra"), false);
  assert.equal(isValidReleaseTag("latest"), false);

  assert.equal(compareReleaseVersions("3.0.10", "3.0.2"), 1);
  assert.equal(compareReleaseVersions("v3.1.0", "3.0.9"), 1);
  assert.equal(compareReleaseVersions("3.1.0", "3.1.0-rc.1"), 1);
  assert.equal(compareReleaseVersions("v3.0.1", "3.0.1"), 0);
  assert.equal(compareReleaseVersions("2.9.9", "3.0.0"), -1);
});

test("parseSha256Sums parses both standard and binary/dot-slash checksum lines", () => {
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);
  const parsed = parseSha256Sums(
    `${hashA}  ./rayu-linux-x86_64.tar.gz\n${hashB} *rayu-windows-x86_64.exe\n# comment\n`,
  );
  assert.equal(parsed.get("rayu-linux-x86_64.tar.gz"), hashA);
  assert.equal(parsed.get("rayu-windows-x86_64.exe"), hashB);
});

test("extractBinaryFromTarGz extracts target binary cleanly and ignores license/traversal entries", async () => {
  await withTempDir(async (dir) => {
    const archivePath = path.join(dir, "rayu.tar.gz");
    const destPath = path.join(dir, "out", "rayu-linux-x86_64");
    const expectedBytes = Buffer.from("#!/bin/sh\necho rayu\n");

    const tgz = buildTarGzBuffer([
      { name: "./THIRD_PARTY_NOTICES", content: Buffer.from("MIT license") },
      { name: "../../evil-binary", content: Buffer.from("bad") },
      { name: "./rayu-linux-x86_64", content: expectedBytes },
    ]);
    fs.writeFileSync(archivePath, tgz);

    await extractBinaryFromTarGz(archivePath, "rayu-linux-x86_64", destPath);
    assert.equal(fs.readFileSync(destPath, "utf8"), expectedBytes.toString("utf8"));
  });
});

test("extractBinaryFromTarGz supports GNU LongName header and rejects missing binary", async () => {
  await withTempDir(async (dir) => {
    const archivePath = path.join(dir, "long.tar.gz");
    const destPath = path.join(dir, "bin", "rayu-macos-aarch64");
    const payload = Buffer.from("macho-binary-stub");

    const tgz = buildTarGzBuffer([
      {
        name: "long",
        content: Buffer.from("dist/nested/very-long-prefix/rayu-macos-aarch64"),
        type: "L",
      },
      { name: "truncated", content: payload },
    ]);
    fs.writeFileSync(archivePath, tgz);
    await extractBinaryFromTarGz(archivePath, "rayu-macos-aarch64", destPath);
    assert.deepEqual(fs.readFileSync(destPath), payload);

    const missingArchive = path.join(dir, "missing.tar.gz");
    fs.writeFileSync(
      missingArchive,
      buildTarGzBuffer([{ name: "README.md", content: Buffer.from("hi") }]),
    );
    await assert.rejects(
      extractBinaryFromTarGz(missingArchive, "rayu-macos-aarch64", path.join(dir, "none")),
      /did not contain rayu-macos-aarch64/,
    );
  });
});

test("fetchLatestReleaseVersion falls back from release-metadata to GitHub API and HTML redirect", async () => {
  const redirectFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("release-metadata")) {
      return new Response("not found", { status: 404 });
    }
    if (url.includes("api.github.com")) {
      return new Response("rate limited", { status: 403 });
    }
    const resp = new Response(null, { status: 200 });
    Object.defineProperty(resp, "url", {
      value: "https://github.com/Choeng-Rayu/rayucode-v2/releases/tag/3.2.5",
    });
    return resp;
  };

  const version = await fetchLatestReleaseVersion({ fetchImpl: redirectFetch });
  assert.equal(version, "3.2.5");
});

test("ensureManagedBinary downloads, verifies SHA-256, writes versioned layout, and caches offline", async () => {
  await withTempDir(async (dir) => {
    const binContent = Buffer.from("#!/bin/sh\necho rayu-3.1.0\n");
    const tgz = buildTarGzBuffer([{ name: "rayu-linux-x86_64", content: binContent }]);
    const tgzSha = sha256Hex(tgz);

    let downloadHits = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) {
        return new Response("3.1.0\n", { status: 200 });
      }
      if (url.endsWith("/3.1.0/SHA256SUMS")) {
        return new Response(`${tgzSha}  rayu-linux-x86_64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/3.1.0/download-bases")) {
        return new Response(
          "https://evil.example.com/releases/3.1.0\nhttps://releases.rayucode.com/releases/3.1.0\n",
          { status: 200 },
        );
      }
      if (url === "https://releases.rayucode.com/releases/3.1.0/rayu-linux-x86_64.tar.gz") {
        downloadHits += 1;
        return new Response(new Uint8Array(tgz), {
          status: 200,
          headers: { "content-length": String(tgz.length) },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const progressEvents: Array<{
      phase: string;
      percent?: number;
      downloadedBytes?: number;
      totalBytes?: number;
      message: string;
    }> = [];
    const first = await ensureManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      extensionVersion: "3.0.1",
      fetchImpl: fakeFetch,
      onProgress: (ev) =>
        progressEvents.push({
          phase: ev.phase,
          percent: ev.percent,
          downloadedBytes: ev.downloadedBytes,
          totalBytes: ev.totalBytes,
          message: ev.message,
        }),
    });

    assert.equal(first.version, "3.1.0");
    assert.equal(first.updated, true);
    assert.equal(first.source, "managed-downloaded");
    assert.equal(downloadHits, 1);
    assert.equal(fs.readFileSync(first.binaryPath, "utf8"), binContent.toString("utf8"));
    const downloadEvent = progressEvents.find(
      (ev) => ev.phase === "downloading" && (ev.downloadedBytes ?? 0) > 0,
    );
    assert.ok(downloadEvent);
    assert.equal(downloadEvent.totalBytes, tgz.length);
    assert.ok(downloadEvent.message.includes("please wait"));
    const numericPercents = progressEvents
      .map((ev) => ev.percent)
      .filter((p): p is number => typeof p === "number");
    assert.ok(numericPercents.includes(90));
    assert.ok(numericPercents.includes(95));
    assert.ok(numericPercents.includes(100));
    for (let i = 1; i < numericPercents.length; i += 1) {
      assert.ok(numericPercents[i] >= numericPercents[i - 1]);
    }

    const info = readManagedBinaryInfo(dir);
    assert.equal(info?.version, "3.1.0");
    assert.equal(info?.extensionVersion, "3.0.1");

    // Second call uses local cache without touching fetch
    const offlineFetch: typeof fetch = async () => {
      throw new Error("should not call fetch when cached");
    };
    const second = await ensureManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      extensionVersion: "3.0.1",
      fetchImpl: offlineFetch,
    });
    assert.equal(second.source, "managed-cached");
    assert.equal(second.binaryPath, first.binaryPath);
  });
});

test("ensureManagedBinary rejects SHA-256 mismatch and leaves current.json untouched", async () => {
  await withTempDir(async (dir) => {
    const tgz = buildTarGzBuffer([
      { name: "rayu-linux-x86_64", content: Buffer.from("tampered") },
    ]);
    const wrongSha = "f".repeat(64);
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) return new Response("3.1.0\n", { status: 200 });
      if (url.endsWith("/SHA256SUMS")) {
        return new Response(`${wrongSha}  rayu-linux-x86_64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
      if (url.endsWith("/rayu-linux-x86_64.tar.gz")) {
        return new Response(new Uint8Array(tgz), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    await assert.rejects(
      ensureManagedBinary({
        storageDir: dir,
        platform: "linux",
        arch: "x64",
        fetchImpl: fakeFetch,
      }),
      /Checksum mismatch/,
    );
    assert.equal(readManagedBinaryInfo(dir), null);
  });
});

test("checkAndUpdateManagedBinary respects 4h cooldown, bypasses on Marketplace upgrade, and preserves previous binary on error", async () => {
  await withTempDir(async (dir) => {
    const v1Bin = Buffer.from("#!/bin/sh\necho v3.1.0\n");
    const v1Tgz = buildTarGzBuffer([{ name: "rayu-macos-aarch64", content: v1Bin }]);
    const v2Bin = Buffer.from("#!/bin/sh\necho v3.2.0\n");
    const v2Tgz = buildTarGzBuffer([{ name: "rayu-macos-aarch64", content: v2Bin }]);

    let servedLatest = "3.1.0";
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) {
        return new Response(`${servedLatest}\n`, { status: 200 });
      }
      if (url.endsWith("/3.1.0/SHA256SUMS")) {
        return new Response(`${sha256Hex(v1Tgz)}  rayu-macos-aarch64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/3.2.0/SHA256SUMS")) {
        return new Response(`${sha256Hex(v2Tgz)}  rayu-macos-aarch64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
      if (url.includes("/3.1.0/rayu-macos-aarch64.tar.gz")) {
        return new Response(new Uint8Array(v1Tgz), { status: 200 });
      }
      if (url.includes("/3.2.0/rayu-macos-aarch64.tar.gz")) {
        return new Response(new Uint8Array(v2Tgz), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    await ensureManagedBinary({
      storageDir: dir,
      platform: "darwin",
      arch: "arm64",
      extensionVersion: "3.0.1",
      fetchImpl: fakeFetch,
    });

    // Server publishes 3.2.0, but within 4h cooldown & same extensionVersion -> skips check
    servedLatest = "3.2.0";
    const skipped = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "darwin",
      arch: "arm64",
      extensionVersion: "3.0.1",
      fetchImpl: fakeFetch,
    });
    assert.equal(skipped.checked, false);
    assert.equal(skipped.updated, false);
    assert.equal(readManagedBinaryInfo(dir)?.version, "3.1.0");

    // Extension upgrades from 3.0.1 -> 3.0.2 on Marketplace -> bypasses 4h cooldown immediately
    const upgraded = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "darwin",
      arch: "arm64",
      extensionVersion: "3.0.2",
      fetchImpl: fakeFetch,
    });
    assert.equal(upgraded.checked, true);
    assert.equal(upgraded.updated, true);
    assert.equal(upgraded.currentVersion, "3.2.0");
    assert.equal(readManagedBinaryInfo(dir)?.extensionVersion, "3.0.2");

    // Failed check keeps 3.2.0 intact
    const failingFetch: typeof fetch = async () => {
      throw new Error("offline");
    };
    const failed = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "darwin",
      arch: "arm64",
      extensionVersion: "3.0.2",
      force: true,
      fetchImpl: failingFetch,
    });
    assert.equal(failed.updated, false);
    assert.equal(failed.error, "offline");
    assert.equal(readManagedBinaryInfo(dir)?.version, "3.2.0");
    assert.ok(readInstallerState(dir)?.lastError);
  });
});

test("checkAndUpdateManagedBinary retries immediately when managed binary is missing despite recent state check", async () => {
  await withTempDir(async (dir) => {
    const bin = Buffer.from("#!/bin/sh\necho v3.3.0\n");
    const tgz = buildTarGzBuffer([{ name: "rayu-linux-x86_64", content: bin }]);

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "state.json"),
      JSON.stringify({
        lastCheckedAt: new Date().toISOString(),
        lastExtensionVersion: "3.0.1",
        lastError: "offline earlier",
      }),
    );

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) return new Response("3.3.0\n", { status: 200 });
      if (url.endsWith("/3.3.0/SHA256SUMS")) {
        return new Response(`${sha256Hex(tgz)}  rayu-linux-x86_64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
      if (url.endsWith("/3.3.0/rayu-linux-x86_64.tar.gz")) {
        return new Response(new Uint8Array(tgz), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const res = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      extensionVersion: "3.0.1",
      fetchImpl: fakeFetch,
    });
    assert.equal(res.checked, true);
    assert.equal(res.updated, true);
    assert.equal(res.currentVersion, "3.3.0");
  });
});

test("extractBinaryFromTarGz extracts portable wrapper, companion .bin, and OpenSSL shared libraries together", async () => {
  await withTempDir(async (dir) => {
    const archivePath = path.join(dir, "portable.tar.gz");
    const versionDir = path.join(dir, "versions", "v3.0.9");
    const destPath = path.join(versionDir, "rayu-linux-x86_64");

    const wrapperScript = Buffer.from(
      '#!/usr/bin/env sh\nself_dir="$(cd "$(dirname "$0")" && pwd)"\nexec "$self_dir/rayu-linux-x86_64.bin" "$@"\n',
    );
    const companionBin = Buffer.from("#!/usr/bin/env sh\necho 'rayu v3.0.9'\n");
    const libssl = Buffer.from("elf-libssl");
    const libcrypto = Buffer.from("elf-libcrypto");
    const notices = Buffer.from("Apache-2.0");

    fs.writeFileSync(
      archivePath,
      buildTarGzBuffer([
        { name: "rayu-linux-x86_64", content: wrapperScript },
        { name: "rayu-linux-x86_64.bin", content: companionBin },
        { name: "libssl.so.3", content: libssl },
        { name: "libcrypto.so.3", content: libcrypto },
        { name: "THIRD_PARTY_NOTICES", content: notices },
      ]),
    );

    await extractBinaryFromTarGz(archivePath, "rayu-linux-x86_64", destPath);
    assert.equal(fs.readFileSync(destPath, "utf8"), wrapperScript.toString("utf8"));
    assert.equal(
      fs.readFileSync(path.join(versionDir, "rayu-linux-x86_64.bin"), "utf8"),
      companionBin.toString("utf8"),
    );
    assert.equal(fs.readFileSync(path.join(versionDir, "libssl.so.3"), "utf8"), "elf-libssl");
    assert.equal(
      fs.readFileSync(path.join(versionDir, "libcrypto.so.3"), "utf8"),
      "elf-libcrypto",
    );
    assert.equal(fs.existsSync(path.join(versionDir, "THIRD_PARTY_NOTICES")), false);

    if (process.platform !== "win32") {
      const { execFileSync } = await import("node:child_process");
      const out = execFileSync(destPath, ["--version"], { encoding: "utf8" });
      assert.equal(out.trim(), "rayu v3.0.9");
    }
  });
});

test("ensureManagedBinary supports Windows .exe fallback when .tar.gz is absent", async () => {
  await withTempDir(async (dir) => {
    const exeStub = Buffer.from("MZ-windows-pe-stub");
    const exeSha = sha256Hex(exeStub);
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) return new Response("3.1.0\n", { status: 200 });
      if (url.endsWith("/3.1.0/SHA256SUMS")) {
        return new Response(`${exeSha}  rayu-windows-x86_64.exe\n`, { status: 200 });
      }
      if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
      if (url.endsWith("/3.1.0/rayu-windows-x86_64.exe")) {
        return new Response(new Uint8Array(exeStub), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const res = await ensureManagedBinary({
      storageDir: dir,
      platform: "win32",
      arch: "x64",
      fetchImpl: fakeFetch,
    });
    assert.equal(res.version, "3.1.0");
    assert.ok(res.binaryPath.endsWith("rayu-windows-x86_64.exe"));
    assert.deepEqual(fs.readFileSync(res.binaryPath), exeStub);
  });
});

test("checkAndUpdateManagedBinary uses installedVersionHint to skip up-to-date local CLI and auto-upgrade outdated ones", async () => {
  await withTempDir(async (dir) => {
    const binBytes = Buffer.from("#!/bin/sh\necho rayu-3.0.14\n");
    const archive = buildTarGzBuffer([
      { name: "rayu-linux-x86_64", content: binBytes },
    ]);
    const archiveSha = sha256Hex(archive);

    let downloads = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) return new Response("v3.0.14\n", { status: 200 });
      if (url.endsWith("/v3.0.14/SHA256SUMS")) {
        return new Response(`${archiveSha}  rayu-linux-x86_64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
      if (url.endsWith("/v3.0.14/rayu-linux-x86_64.tar.gz")) {
        downloads += 1;
        return new Response(new Uint8Array(archive), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const upToDate = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      extensionVersion: "3.0.4",
      installedVersionHint: "3.0.14",
      fetchImpl: fakeFetch,
    });
    assert.equal(upToDate.checked, true);
    assert.equal(upToDate.updated, false);
    assert.equal(downloads, 0);

    // Subsequent check within cooldown honors checkIntervalMs without extra network hits
    const cooledDown = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      extensionVersion: "3.0.4",
      installedVersionHint: "3.0.14",
      fetchImpl: async () => {
        throw new Error("should not hit network during cooldown for up-to-date local CLI");
      },
    });
    assert.equal(cooledDown.checked, false);
    assert.equal(cooledDown.updated, false);
    assert.equal(cooledDown.currentVersion, "3.0.14");

    const upgraded = await checkAndUpdateManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      extensionVersion: "3.0.4",
      installedVersionHint: "3.0.13",
      force: true,
      fetchImpl: fakeFetch,
    });
    assert.equal(upgraded.checked, true);
    assert.equal(upgraded.updated, true);
    assert.equal(upgraded.currentVersion, "v3.0.14");
    assert.equal(downloads, 1);
  });
});

test("parseDeltaAssetName validates platform, version characters, and hex SHA prefix", () => {
  const parsed = parseDeltaAssetName(
    "rayu-delta-linux-x86_64-from-3.0.59-0123456789ABCDEF.tar.zst",
    "linux-x86_64",
  );
  assert.deepEqual(parsed, {
    fromVersion: "3.0.59",
    baseShaPrefix: "0123456789abcdef",
  });

  const pre = parseDeltaAssetName(
    "rayu-delta-macos-aarch64-from-3.0.59-preview.2-abcdef0123456789abcdef0123456789.tar.zst",
    "macos-aarch64",
  );
  assert.deepEqual(pre, {
    fromVersion: "3.0.59-preview.2",
    baseShaPrefix: "abcdef0123456789abcdef0123456789",
  });

  for (const bad of [
    "rayu-delta-macos-aarch64-from-3.0.59-0123456789abcdef.tar.zst",
    "rayu-delta-linux-x86_64-from-3.0.59-0123456789abcdef.tar.gz",
    "rayu-delta-linux-x86_64-from-3.0.59-0123456789abcd.tar.zst",
    "rayu-delta-linux-x86_64-from-3.0.59-0123456789abcdeg.tar.zst",
    "rayu-delta-linux-x86_64-from-../3.0.59-0123456789abcdef.tar.zst",
    "rayu-delta-linux-x86_64-from-3.0:59-0123456789abcdef.tar.zst",
    "rayu-delta-linux-x86_64-from-3.0?59-0123456789abcdef.tar.zst",
    "rayu-delta-linux-x86_64-from--0123456789abcdef.tar.zst",
  ]) {
    assert.equal(parseDeltaAssetName(bad, "linux-x86_64"), null, `expected rejection for ${bad}`);
  }
});

test(
  "ensureManagedBinary uses zstd delta from shared CLI base, skips full archives, and falls back to full .tar.zst on corrupt delta",
  { skip: !supportsZstdDeltaDecompress() },
  async () => {
    const { execFileSync } = await import("node:child_process");
    try {
      execFileSync("zstd", ["--version"], { stdio: "ignore" });
    } catch {
      return;
    }

    await withTempDir(async (dir) => {
      const storageDir = path.join(dir, "managed");
      const sharedCliVersions = path.join(dir, "cli-versions");
      const prevCliDir = path.join(sharedCliVersions, "3.0.59");
      fs.mkdirSync(prevCliDir, { recursive: true });

      // Deterministic pseudo-random 256 KiB payload with small patch in the middle.
      const oldPayload = Buffer.alloc(256 * 1024);
      for (let i = 0; i < oldPayload.length; i += 1) {
        oldPayload[i] = (i * 131 + (i >> 8) * 37) & 0xff;
      }
      const newPayload = Buffer.from(oldPayload);
      for (let i = 4096; i < 4160; i += 1) {
        newPayload[i] ^= 0x5a;
      }
      const wrapper = Buffer.from(
        '#!/usr/bin/env sh\nexec "$(dirname "$0")/rayu-linux-x86_64.bin" "$@"\n',
      );
      fs.writeFileSync(path.join(prevCliDir, "rayu"), wrapper, { mode: 0o755 });
      fs.writeFileSync(path.join(prevCliDir, "rayu-linux-x86_64.bin"), oldPayload, {
        mode: 0o755,
      });

      const tarBytes = buildTarBuffer([
        { name: "rayu-linux-x86_64", content: wrapper },
        { name: "rayu-linux-x86_64.bin", content: newPayload },
      ]);
      const tarPath = path.join(dir, "new.tar");
      const fullZstPath = path.join(dir, "full.tar.zst");
      const deltaZstPath = path.join(dir, "delta.tar.zst");
      fs.writeFileSync(tarPath, tarBytes);
      execFileSync("zstd", ["-q", "-f", "--check", "-6", tarPath, "-o", fullZstPath]);
      execFileSync("zstd", [
        "-q",
        "-f",
        "--check",
        "--long=22",
        "--patch-from",
        path.join(prevCliDir, "rayu-linux-x86_64.bin"),
        "-6",
        tarPath,
        "-o",
        deltaZstPath,
      ]);
      const fullZst = fs.readFileSync(fullZstPath);
      const deltaZst = fs.readFileSync(deltaZstPath);
      const fullTgz = zlib.gzipSync(tarBytes);

      const baseSha16 = sha256Hex(oldPayload).slice(0, 16);
      const deltaName = `rayu-delta-linux-x86_64-from-3.0.59-${baseSha16}.tar.zst`;
      const zstName = "rayu-zst-linux-x86_64.tar.zst";
      const tgzName = "rayu-linux-x86_64.tar.gz";

      const requestedAssets: string[] = [];
      const sumsText = [
        `${sha256Hex(deltaZst)}  ${deltaName}`,
        `${sha256Hex(fullZst)}  ${zstName}`,
        `${sha256Hex(fullTgz)}  ${tgzName}`,
      ].join("\n");

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/releases/latest/version")) {
          return new Response("v3.0.60\n", { status: 200 });
        }
        if (url.endsWith("/v3.0.60/SHA256SUMS")) {
          return new Response(`${sumsText}\n`, { status: 200 });
        }
        if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
        if (url.endsWith(`/${deltaName}`)) {
          requestedAssets.push(deltaName);
          return new Response(new Uint8Array(deltaZst), {
            status: 200,
            headers: { "content-length": String(deltaZst.length) },
          });
        }
        if (url.endsWith(`/${zstName}`)) {
          requestedAssets.push(zstName);
          return new Response(new Uint8Array(fullZst), {
            status: 200,
            headers: { "content-length": String(fullZst.length) },
          });
        }
        if (url.endsWith(`/${tgzName}`)) {
          requestedAssets.push(tgzName);
          return new Response(new Uint8Array(fullTgz), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      };

      const res = await ensureManagedBinary({
        storageDir,
        platform: "linux",
        arch: "x64",
        sharedVersionsDirs: [sharedCliVersions],
        fetchImpl: fakeFetch,
      });

      assert.equal(res.version, "v3.0.60");
      assert.deepEqual(requestedAssets, [deltaName]);
      assert.deepEqual(
        fs.readFileSync(path.join(path.dirname(res.binaryPath), "rayu-linux-x86_64.bin")),
        newPayload,
      );

      // Corrupt delta (passes SHA-256, fails zstd decode) must automatically
      // fall back to full `rayu-zst-linux-x86_64.tar.zst`.
      const fallbackStorage = path.join(dir, "managed-fallback");
      const corruptDelta = Buffer.from("not a valid zstd delta");
      const fallbackRequests: string[] = [];
      const fallbackSums = [
        `${sha256Hex(corruptDelta)}  ${deltaName}`,
        `${sha256Hex(fullZst)}  ${zstName}`,
        `${sha256Hex(fullTgz)}  ${tgzName}`,
      ].join("\n");

      const fallbackFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/releases/latest/version")) {
          return new Response("v3.0.60\n", { status: 200 });
        }
        if (url.endsWith("/v3.0.60/SHA256SUMS")) {
          return new Response(`${fallbackSums}\n`, { status: 200 });
        }
        if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
        if (url.endsWith(`/${deltaName}`)) {
          fallbackRequests.push(deltaName);
          return new Response(new Uint8Array(corruptDelta), { status: 200 });
        }
        if (url.endsWith(`/${zstName}`)) {
          fallbackRequests.push(zstName);
          return new Response(new Uint8Array(fullZst), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      };

      const fallbackRes = await ensureManagedBinary({
        storageDir: fallbackStorage,
        platform: "linux",
        arch: "x64",
        sharedVersionsDirs: [sharedCliVersions],
        fetchImpl: fallbackFetch,
      });
      assert.deepEqual(fallbackRequests, [deltaName, zstName]);
      assert.deepEqual(
        fs.readFileSync(
          path.join(path.dirname(fallbackRes.binaryPath), "rayu-linux-x86_64.bin"),
        ),
        newPayload,
      );
    });
  },
);

test(
  "extractBinaryFromTarZst extracts full .tar.zst archives via shared tar parser",
  { skip: !supportsZstdDecompress() },
  async () => {
    const zstdCompress = (
      zlib as unknown as { zstdCompressSync?: (buf: Buffer) => Buffer }
    ).zstdCompressSync;
    if (typeof zstdCompress !== "function") return;

    await withTempDir(async (dir) => {
      const payload = Buffer.from("#!/bin/sh\necho zst-ok\n");
      const zstArchive = zstdCompress(
        buildTarBuffer([{ name: "./rayu-macos-aarch64", content: payload }]),
      );
      const archivePath = path.join(dir, "rayu.tar.zst");
      const destPath = path.join(dir, "out", "rayu-macos-aarch64");
      fs.writeFileSync(archivePath, zstArchive);

      await extractBinaryFromTarZst(archivePath, "rayu-macos-aarch64", destPath);
      assert.deepEqual(fs.readFileSync(destPath), payload);
    });
  },
);

test("ensureManagedBinary resumes existing .part via HTTP Range and retries corrupt .part cleanly", async () => {
  await withTempDir(async (dir) => {
    const bin = Buffer.from("#!/bin/sh\necho resumed-3.4.0\n");
    const tgz = buildTarGzBuffer([{ name: "rayu-linux-x86_64", content: bin }]);
    const tgzSha = sha256Hex(tgz);
    const split = Math.floor(tgz.length / 2);

    const tmpDir = path.join(dir, "tmp");
    fs.mkdirSync(tmpDir, { recursive: true });
    const partPath = path.join(tmpDir, "3.4.0-rayu-linux-x86_64.tar.gz.part");
    fs.writeFileSync(partPath, tgz.subarray(0, split));

    const seenRanges: Array<string | null> = [];
    const rangeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/releases/latest/version")) return new Response("3.4.0\n", { status: 200 });
      if (url.endsWith("/3.4.0/SHA256SUMS")) {
        return new Response(`${tgzSha}  rayu-linux-x86_64.tar.gz\n`, { status: 200 });
      }
      if (url.endsWith("/download-bases")) return new Response("", { status: 404 });
      if (url.endsWith("/3.4.0/rayu-linux-x86_64.tar.gz")) {
        const rangeHeader =
          (init?.headers as Record<string, string> | undefined)?.Range ?? null;
        seenRanges.push(rangeHeader);
        if (rangeHeader) {
          const m = /^bytes=(\d+)-$/.exec(rangeHeader);
          const start = m ? Number.parseInt(m[1], 10) : 0;
          const tail = tgz.subarray(start);
          return new Response(new Uint8Array(tail), {
            status: 206,
            headers: {
              "content-length": String(tail.length),
              "content-range": `bytes ${start}-${tgz.length - 1}/${tgz.length}`,
            },
          });
        }
        return new Response(new Uint8Array(tgz), {
          status: 200,
          headers: { "content-length": String(tgz.length) },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const resumed = await ensureManagedBinary({
      storageDir: dir,
      platform: "linux",
      arch: "x64",
      sharedVersionsDirs: [],
      fetchImpl: rangeFetch,
    });
    assert.deepEqual(seenRanges, [`bytes=${split}-`]);
    assert.deepEqual(fs.readFileSync(resumed.binaryPath), bin);
    assert.equal(fs.existsSync(partPath), false);

    // Corrupt `.part` of full size must be discarded and retried once from byte 0.
    const dir2 = path.join(dir, "corrupt-case");
    const tmpDir2 = path.join(dir2, "tmp");
    fs.mkdirSync(tmpDir2, { recursive: true });
    const partPath2 = path.join(tmpDir2, "3.4.0-rayu-linux-x86_64.tar.gz.part");
    fs.writeFileSync(partPath2, Buffer.alloc(tgz.length, 0xff));
    seenRanges.length = 0;

    const recovered = await ensureManagedBinary({
      storageDir: dir2,
      platform: "linux",
      arch: "x64",
      sharedVersionsDirs: [],
      fetchImpl: rangeFetch,
    });
    assert.equal(seenRanges.length, 2);
    assert.equal(seenRanges[0], `bytes=${tgz.length}-`);
    assert.equal(seenRanges[1], null);
    assert.deepEqual(fs.readFileSync(recovered.binaryPath), bin);
  });
});
