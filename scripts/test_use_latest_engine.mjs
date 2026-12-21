import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ASSET_MAP as STAGER_ASSET_MAP,
  ENGINE_ASSET_NAMES,
  assertReleaseIsComplete,
  fetchLatestReleaseVersion,
  isLatestEngineSelector,
  isValidEngineVersionTag,
  isValidGitHubRepoSlug,
  readEngineConfig,
  resolveLatestEngineVersion,
  writeEngineVersion,
} from "./lib/engine-release.mjs";
import {
  buildPlan,
  parseUseLatestArgs,
  verifySameVersion,
} from "./use-latest-engine.mjs";

const REPO = "Choeng-Rayu/rayucode-v2";

/** fetch stub keyed by URL substring; unmatched URLs throw so a stray request fails loudly. */
function fetchStub(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET" });
    for (const [needle, handler] of Object.entries(routes)) {
      if (String(url).includes(needle)) {
        const out = typeof handler === "function" ? handler(url, init) : handler;
        return {
          ok: out.status === undefined || out.status < 400,
          status: out.status ?? 200,
          statusText: out.status ? "Error" : "OK",
          url: out.url ?? String(url),
          text: async () => out.body ?? "",
        };
      }
    }
    throw new Error(`Unexpected fetch: ${init.method ?? "GET"} ${url}`);
  };
  return { impl, calls };
}

const META = "release-metadata/releases/latest/version";
const API = "api.github.com/repos";
const PROBE = "github.com/Choeng-Rayu/rayucode-v2/releases/latest";

test("tag guards accept release tags and reject injection or malformed input", () => {
  assert.equal(isValidEngineVersionTag("v3.0.43"), true);
  assert.equal(isValidEngineVersionTag("v3.0.43-rc.1"), true);
  for (const bad of [
    "3.0.43", // must carry the leading v
    "v3.0",
    "vv3.0.43",
    "v3.0.43/../x",
    "../v3.0.43",
    "latest",
    "",
    "v3.0.43?x=1",
    "v3.0.43#frag",
  ]) {
    assert.equal(isValidEngineVersionTag(bad), false, `accepted ${JSON.stringify(bad)}`);
  }
  // Surrounding whitespace is trimmed (the release-metadata file ends in \n),
  // matching electron/shared/path-and-git-guards.ts isValidReleaseTag.
  assert.equal(isValidEngineVersionTag("v3.0.43\n"), true);
  assert.equal(isValidGitHubRepoSlug("Choeng-Rayu/rayucode-v2"), true);
  assert.equal(isValidGitHubRepoSlug("../evil"), false);
  // A slug never carries a path: this is the shape that would escape the URL slot.
  assert.equal(isValidGitHubRepoSlug("a/b/releases/download"), false);
  assert.equal(isValidGitHubRepoSlug("a b/c"), false);
});

test("latest lookup prefers the static metadata branch and skips the API", async () => {
  const { impl, calls } = fetchStub({
    [META]: { body: "v3.0.43\n" },
    [API]: { body: JSON.stringify({ tag_name: "v3.0.99" }) },
  });
  const version = await fetchLatestReleaseVersion({ repo: REPO, fetchImpl: impl });
  assert.equal(version, "v3.0.43");
  assert.equal(calls.some((c) => c.url.includes(API)), false);
  assert.equal(calls.some((c) => c.method === "HEAD"), false);
});

test("latest lookup falls back to the REST API when metadata is unreadable", async () => {
  const { impl, calls } = fetchStub({
    [META]: { status: 404 },
    [API]: { body: JSON.stringify({ tag_name: "v3.0.42" }) },
  });
  const version = await fetchLatestReleaseVersion({ repo: REPO, fetchImpl: impl });
  assert.equal(version, "v3.0.42");
  assert.equal(calls.some((c) => c.method === "HEAD"), false);
});

test("latest lookup falls back to the releases/latest redirect probe when the API is rate limited", async () => {
  const { impl } = fetchStub({
    [META]: { status: 404 },
    [API]: { status: 403 },
    [PROBE]: { url: "https://github.com/Choeng-Rayu/rayucode-v2/releases/tag/v3.0.41" },
  });
  const version = await fetchLatestReleaseVersion({ repo: REPO, fetchImpl: impl });
  assert.equal(version, "v3.0.41");
});

test("latest lookup ignores invalid tags at every tier and fails closed", async () => {
  const { impl } = fetchStub({
    [META]: { body: "../v3.0.43" },
    [API]: { body: JSON.stringify({ tag_name: "latest" }) },
    [PROBE]: { url: "https://github.com/Choeng-Rayu/rayucode-v2/releases/tag/not-a-tag" },
  });
  await assert.rejects(
    () => fetchLatestReleaseVersion({ repo: REPO, fetchImpl: impl }),
    /Unable to determine the latest engine release/
  );
});

test("latest lookup rejects a tampered repo slug before any network call", async () => {
  const { impl, calls } = fetchStub({});
  for (const repo of ["../evil", "a/b/releases/download", "https://evil.com/x", ""]) {
    await assert.rejects(
      () => fetchLatestReleaseVersion({ repo, fetchImpl: impl }),
      /Invalid engine repo slug/
    );
  }
  assert.equal(calls.length, 0);
});

test("completeness check passes only when SHA256SUMS and the target asset are downloadable", async () => {
  const { impl, calls } = fetchStub({
    "releases/download/v3.0.43/SHA256SUMS": { body: "abc  rayu-linux-x86_64.tar.gz" },
    "releases/download/v3.0.43/rayu-linux-x86_64.tar.gz": { status: 200 },
  });
  await assertReleaseIsComplete(REPO, "v3.0.43", { targetKey: "linux-x64", fetchImpl: impl });
  assert.deepEqual(
    calls.map((c) => c.method).sort(),
    ["GET", "HEAD"]
  );
  // Only the requested target's asset is probed, not all six.
  assert.equal(calls.filter((c) => c.url.includes("/releases/download/")).length, 2);
});

test("completeness check fails closed when the asset is not yet uploaded (half-published release)", async () => {
  const { impl } = fetchStub({
    "releases/download/v3.0.44/SHA256SUMS": { body: "abc  rayu-linux-x86_64.tar.gz" },
    "releases/download/v3.0.44/rayu-linux-x86_64.tar.gz": { status: 404 },
  });
  await assert.rejects(
    () => assertReleaseIsComplete(REPO, "v3.0.44", { targetKey: "linux-x64", fetchImpl: impl }),
    /incomplete: rayu-linux-x86_64\.tar\.gz answered HTTP 404/
  );
});

test("completeness check fails closed when SHA256SUMS is missing", async () => {
  const { impl } = fetchStub({
    "releases/download/v3.0.44/SHA256SUMS": { status: 404 },
  });
  await assert.rejects(
    () => assertReleaseIsComplete(REPO, "v3.0.44", { targetKey: "linux-x64", fetchImpl: impl }),
    /HTTP 404/
  );
});

test("completeness check rejects an unknown target key instead of probing nothing", async () => {
  const { impl, calls } = fetchStub({});
  await assert.rejects(
    () => assertReleaseIsComplete(REPO, "v3.0.43", { targetKey: "sparc-64", fetchImpl: impl }),
    /Unknown engine target 'sparc-64'/
  );
  assert.equal(calls.length, 0);
});

test("ENGINE_ASSET_NAMES is derived from the stager's real ASSET_MAP (no drift, no import cycle)", () => {
  assert.deepEqual(Object.keys(ENGINE_ASSET_NAMES).sort(), [
    "linux-arm64",
    "linux-x64",
    "mac-arm64",
    "mac-x64",
    "win-arm64",
    "win-x64",
  ]);
  // Importing the stager as an entry point must not hit a TDZ on ASSET_MAP.
  assert.deepEqual(
    Object.fromEntries(Object.entries(STAGER_ASSET_MAP).map(([k, v]) => [k, v.assetName])),
    ENGINE_ASSET_NAMES
  );
  for (const spec of Object.values(STAGER_ASSET_MAP)) {
    assert.match(spec.assetName, /^rayu-(macos|windows|linux)-(aarch64|x86_64)\.(tar\.gz|exe)$/);
  }
});

test("resolveLatestEngineVersion refuses to return a half-published latest release", async () => {
  const { impl } = fetchStub({
    [META]: { body: "v3.0.44" },
    "releases/download/v3.0.44/SHA256SUMS": { body: "abc  x" },
    "releases/download/v3.0.44/rayu-linux-x86_64.tar.gz": { status: 404 },
  });
  await assert.rejects(
    () => resolveLatestEngineVersion({ repo: REPO, targetKey: "linux-x64", fetchImpl: impl }),
    /incomplete/
  );
});

test("resolveLatestEngineVersion returns the tag once the release is provably complete", async () => {
  const { impl } = fetchStub({
    [META]: { body: "v3.0.43" },
    "releases/download/v3.0.43/SHA256SUMS": { body: "abc  x" },
    "releases/download/v3.0.43/rayu-linux-x86_64.tar.gz": { status: 200 },
  });
  const version = await resolveLatestEngineVersion({
    repo: REPO,
    targetKey: "linux-x64",
    fetchImpl: impl,
  });
  assert.equal(version, "v3.0.43");
});

test("engine.json helpers read defaults and pin a version without disturbing other keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "rayu-engine-cfg-"));
  const file = join(dir, "engine.json");
  writeFileSync(file, JSON.stringify({ version: "v3.0.38", packages: ["sdk/typescript"] }, null, 2) + "\n");

  const cfg = readEngineConfig(file);
  assert.equal(cfg.repo, REPO, "missing repo falls back to the default engine repo");
  assert.equal(cfg.version, "v3.0.38");
  assert.equal(cfg.isLatest, false);

  writeFileSync(
    file,
    JSON.stringify({ version: "latest", bundledVersion: "v3.0.52", packages: ["sdk/typescript"] }, null, 2) + "\n"
  );
  const latestCfg = readEngineConfig(file);
  assert.equal(latestCfg.version, "latest");
  assert.equal(latestCfg.bundledVersion, "v3.0.52");
  assert.equal(latestCfg.isLatest, true);
  assert.equal(isLatestEngineSelector("latest"), true);
  assert.equal(isLatestEngineSelector("  LATEST "), true);
  assert.equal(isLatestEngineSelector("v3.0.52"), false);

  writeFileSync(file, JSON.stringify({ version: "v3.0.38", packages: ["sdk/typescript"] }, null, 2) + "\n");

  writeEngineVersion(file, "v3.0.43");
  const raw = readFileSync(file, "utf8");
  assert.equal(raw, JSON.stringify({ version: "v3.0.43", packages: ["sdk/typescript"] }, null, 2) + "\n");
  assert.equal(raw.endsWith("\n"), true);

  assert.throws(() => writeEngineVersion(file, "../../x"), /Refusing to pin invalid engine version/);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).version, "v3.0.43", "file untouched after refusal");
});

test("--latest flags are parsed and --pin / --check-only are mutually exclusive", () => {
  assert.deepEqual(parseUseLatestArgs([]), { pin: false, checkOnly: false, targetOs: undefined, targetArch: undefined });
  assert.deepEqual(parseUseLatestArgs(["--pin", "--target-os", "mac", "--target-arch", "arm64"]), {
    pin: true,
    checkOnly: false,
    targetOs: "mac",
    targetArch: "arm64",
  });
  assert.equal(parseUseLatestArgs(["--check-only"]).checkOnly, true);
});

test("the plan hands the SAME resolved tag to sync and stage and forces a remote sync", () => {
  const plan = buildPlan("v3.0.43", { targetOs: "win", targetArch: "arm64" });
  assert.equal(plan.length, 2);
  assert.deepEqual(plan[0].args, [
    join("scripts", "sync-engine.mjs"),
    "--remote",
    "--version",
    "v3.0.43",
  ]);
  assert.deepEqual(plan[1].args, [
    join("scripts", "stage-rayu-binary.mjs"),
    "--engine-version",
    "v3.0.43",
    "--target-os",
    "win",
    "--target-arch",
    "arm64",
  ]);
  for (const step of plan) {
    assert.equal(step.args.includes("--latest"), false, "orchestrator must never re-resolve per step");
  }
});

test("mixed-version detection catches SDK/binary drift and missing manifests", () => {
  assert.deepEqual(
    verifySameVersion("v3.0.43", { version: "v3.0.43" }, { version: "v3.0.43" }),
    []
  );
  const drift = verifySameVersion("v3.0.43", { version: "v3.0.42" }, { version: "v3.0.43" });
  assert.equal(drift.length, 1);
  assert.match(drift[0], /TypeScript packages synced from v3\.0\.42/);
  const missing = verifySameVersion("v3.0.43", null, null);
  assert.equal(missing.length, 2);
  assert.match(missing[0], /sync-meta\.json is missing/);
  assert.match(missing[1], /engine-manifest\.json is missing/);
});

test("--latest conflicts are rejected on the CLI before any network or clone", () => {
  for (const [script, args, expected] of [
    ["sync-engine.mjs", ["--latest", "--local"], /--latest cannot be combined with --local/],
    ["sync-engine.mjs", ["--latest", "--version", "v3.0.38"], /--latest cannot be combined with --version/],
    ["stage-rayu-binary.mjs", ["--latest", "--from-local"], /--latest cannot be combined with --from-local/],
    [
      "stage-rayu-binary.mjs",
      ["--latest", "--engine-version", "v3.0.38"],
      /--latest cannot be combined with --engine-version/,
    ],
    ["use-latest-engine.mjs", ["--pin", "--check-only"], /mutually exclusive/],
  ]) {
    const res = spawnSync(process.execPath, [join("scripts", script), ...args], { encoding: "utf8" });
    assert.notEqual(res.status, 0, `${script} ${args.join(" ")} should fail`);
    assert.match(`${res.stderr}${res.stdout}`, expected);
  }
});
