import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { findNewerExtension, watchNewerExtension } from "../host/runtime/newerExtension.js";

describe("a newer version of the extension", () => {
  let folder: string;
  const add = (...names: string[]) => names.forEach((name) => fs.mkdirSync(path.join(folder, name)));
  const find = (current = "3.0.32") =>
    findNewerExtension(path.join(folder, `rayucode.rayucode-${current}`), "RayuCode.rayucode", current);

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-extensions-"));
    add("rayucode.rayucode-3.0.32");
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  it("is found next to the running one, with or without the system in its name", async () => {
    assert.equal(await find(), undefined);
    add("rayucode.rayucode-3.0.9", "other.rayucode-9.0.0", "rayucode.rayucode-themes-9.0.0");
    assert.equal(await find(), undefined);
    add("rayucode.rayucode-3.0.33-darwin-arm64");
    assert.equal(await find(), "3.0.33");
    add("rayucode.rayucode-3.0.100");
    assert.equal(await find(), "3.0.100");
  });

  it("does not count when VS Code is about to delete it, and nothing breaks without the folder", async () => {
    add("rayucode.rayucode-3.0.33");
    fs.writeFileSync(path.join(folder, ".obsolete"), JSON.stringify({ "rayucode.rayucode-3.0.33": true }));
    assert.equal(await find(), undefined);
    fs.writeFileSync(path.join(folder, ".obsolete"), "{");
    assert.equal(await find(), "3.0.33");
    assert.equal(await findNewerExtension("/no/such/folder/x", "RayuCode.rayucode", "3.0.32"), undefined);
  });

  it("is told once, and again when an even newer one comes", async () => {
    const versions = [undefined, "3.0.33", "3.0.33", "3.0.34"];
    const told: string[] = [];
    const watch = watchNewerExtension(async () => versions.shift(), (version) => told.push(version));
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      watch.lookNow();
    }
    await new Promise((resolve) => setImmediate(resolve));
    watch.dispose();
    assert.deepEqual(told, ["3.0.33", "3.0.34"]);
  });
});
