import nodeFs from "node:fs"
import { createRequire } from "node:module"

/**
 * File access that sees `app.asar` as the file it is.
 *
 * Electron patches `node:fs` so archives look like folders. Reading one then
 * fails with EISDIR, which stopped every update that compares app.asar.
 */
const realFs: typeof nodeFs = process.versions.electron
  ? (createRequire(import.meta.url)("original-fs") as typeof nodeFs)
  : nodeFs

export default realFs
