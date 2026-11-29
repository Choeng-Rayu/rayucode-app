import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface DroppedReference {
  path: string;
  isDirectory?: boolean;
}

export async function resolveDroppedReferences(values: readonly string[]): Promise<DroppedReference[]> {
  const references = await Promise.all([...new Set(values)].map(async (value) => {
    try {
      const filePath = value.startsWith("file:") ? fileURLToPath(value) : value;
      if (!path.isAbsolute(filePath)) return null;
      const info = await stat(filePath);
      if (!info.isFile() && !info.isDirectory()) return null;
      return { path: filePath, isDirectory: info.isDirectory() };
    } catch {
      return null;
    }
  }));
  return [...new Map(
    references.flatMap((reference) => reference ? [[reference.path, reference] as const] : []),
  ).values()];
}

export async function saveDroppedFile(root: string, name: string, base64: string): Promise<DroppedReference> {
  // Preserve the user's extension without allowing a submitted name to escape
  // the import directory or address a Windows device or alternate data stream.
  const safeName = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
  if (!safeName || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safeName)) {
    throw new Error("This file name cannot be imported.");
  }
  const bytes = Buffer.from(base64, "base64");
  if (bytes.toString("base64") !== base64) throw new Error("Invalid dropped file contents.");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(root, "drop-"));
  const target = path.join(dir, safeName);
  await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
  return { path: target };
}
