import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { DroppedReference } from "./composer-context.js"

export type { DroppedReference }

export async function resolveDroppedReferences(
  values: readonly string[],
): Promise<DroppedReference[]> {
  const uniqueValues = [
    ...new Set(values.map((value) => value.trim()).filter(Boolean)),
  ]
  const references = await Promise.all(
    uniqueValues.map(async (value) => {
      try {
        const rawPath = /^file:/i.test(value) ? fileURLToPath(value) : value
        if (!path.isAbsolute(rawPath)) return null
        const filePath = path.resolve(rawPath)
        const info = await stat(filePath)
        if (!info.isFile() && !info.isDirectory()) return null
        return { path: filePath, isDirectory: info.isDirectory() }
      } catch {
        return null
      }
    }),
  )
  return [
    ...new Map(
      references.flatMap((reference) =>
        reference ? [[reference.path, reference] as const] : [],
      ),
    ).values(),
  ]
}

export async function saveDroppedFile(
  root: string,
  name: string,
  base64: string,
): Promise<DroppedReference> {
  // Preserve the user's extension without allowing a submitted name to escape
  // the import directory or address a Windows device or alternate data stream.
  const safeName = Array.from(name, (ch) =>
    ch.charCodeAt(0) < 0x20 || '<>:"/\\|?*'.includes(ch) ? "_" : ch,
  )
    .join("")
    .replace(/[. ]+$/, "")
  if (
    !safeName ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safeName)
  ) {
    throw new Error("This file name cannot be imported.")
  }
  const bytes = Buffer.from(base64, "base64")
  if (bytes.toString("base64") !== base64) {
    throw new Error("Invalid dropped file contents.")
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(path.join(root, "drop-"))
  const target = path.join(dir, safeName)
  await writeFile(target, bytes, { flag: "wx", mode: 0o600 })
  return { path: target }
}
