#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";

const vscodeDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(vscodeDir, "dist");

const isLiveRust = process.argv.includes("--live-rust");
const testEntries = isLiveRust
  ? ["test/liveRustContract.test.ts"]
  : [
      "test/binaryInstaller.test.ts",
      "test/bridgeManager.test.ts",
      "test/chatPages.test.ts",
      "test/chatTabs.test.ts",
      "test/editorBridgeOpenFile.test.ts",
      "test/featureRouters.test.ts",
      "test/harnessSession.test.ts",
      "test/newerExtension.test.ts",
      "test/rayuHostAuthManager.test.ts",
      "test/reversePatch.test.ts",
      "test/runningTurns.test.ts",
      "test/securityHardening.test.ts",
      "test/sessionHub.test.ts",
      "test/swarmParity.test.ts",
      "test/workbenchPlacement.test.ts",
    ];

await mkdir(distDir, { recursive: true });

const outFiles = [];
await Promise.all(
  testEntries.map(async (entry) => {
    const base = path.basename(entry, ".ts");
    const outfile = path.join(distDir, `${base}.mjs`);
    outFiles.push(outfile);
    await esbuild({
      absWorkingDir: vscodeDir,
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: "node",
      packages: "external",
      format: "esm",
      banner: {
        js: "import { createRequire as __rayuCreateRequire } from 'node:module'; const require = __rayuCreateRequire(import.meta.url);",
      },
    });
  }),
);

outFiles.sort();
const result = spawnSync(process.execPath, ["--test", ...outFiles], {
  cwd: vscodeDir,
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
