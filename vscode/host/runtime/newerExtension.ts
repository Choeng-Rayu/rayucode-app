import * as fs from "node:fs/promises";
import * as path from "node:path";

import { compareReleaseVersions } from "../../../electron/shared/engine-binary-installer.js";

const LOOK_EVERY_MS = 10 * 60 * 1000;

/**
 * VS Code installs a new version next to the running one, and starts it only after
 * its extensions restart. Gives that version, or undefined when this one is the newest.
 */
export async function findNewerExtension(
  extensionPath: string,
  id: string,
  current: string,
): Promise<string | undefined> {
  const folder = path.dirname(extensionPath);
  const names = await fs.readdir(folder).catch(() => []);
  // Folders that VS Code deletes at its next start.
  const old: Record<string, boolean> = await fs
    .readFile(path.join(folder, ".obsolete"), "utf8")
    .then(JSON.parse)
    .catch(() => ({}));
  let newest = current;
  for (const name of names) {
    if (!name.toLowerCase().startsWith(`${id.toLowerCase()}-`) || old[name]) continue;
    const version = /^\d+\.\d+\.\d+/.exec(name.slice(id.length + 1))?.[0];
    if (version && compareReleaseVersions(version, newest) > 0) newest = version;
  }
  return newest === current ? undefined : newest;
}

/** Looks for a newer version now and then, and each time `lookNow` is called. */
export function watchNewerExtension(
  find: () => Promise<string | undefined>,
  onFound: (version: string) => void,
): { lookNow: () => void; dispose: () => void } {
  let found: string | undefined;
  const lookNow = () =>
    void find().then((version) => {
      if (!version || version === found) return;
      found = version;
      onFound(version);
    });
  const timer = setInterval(lookNow, LOOK_EVERY_MS);
  timer.unref?.();
  lookNow();
  return { lookNow, dispose: () => clearInterval(timer) };
}
