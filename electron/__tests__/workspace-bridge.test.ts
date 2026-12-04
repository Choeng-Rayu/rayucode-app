import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  detectLanguageFromPath,
  readWorkspaceFile,
  resolveSafeWorkspacePath,
  writeWorkspaceFile,
} from "../workspace-bridge"

describe("workspace-bridge security and language detection", () => {
  it("allows relative and absolute paths inside workspace root", () => {
    const root = "/tmp/rayu-workspace"
    expect(resolveSafeWorkspacePath(root, "src/main.rs")).toBe(
      path.resolve(root, "src/main.rs")
    )
    expect(resolveSafeWorkspacePath(root, "/tmp/rayu-workspace/Cargo.toml")).toBe(
      path.resolve(root, "Cargo.toml")
    )
  })

  it("blocks path traversal escaping workspace root", () => {
    const root = "/tmp/rayu-workspace"
    expect(() => resolveSafeWorkspacePath(root, "../../etc/passwd")).toThrow(
      /escapes active workspace root/i
    )
    expect(() => resolveSafeWorkspacePath(root, "/etc/passwd")).toThrow(
      /escapes active workspace root/i
    )
  })

  it("detects common Shiki languages from file extension", () => {
    expect(detectLanguageFromPath("src/session/lookup.rs")).toBe("rust")
    expect(detectLanguageFromPath("src/App.tsx")).toBe("tsx")
    expect(detectLanguageFromPath("package.json")).toBe("json")
    expect(detectLanguageFromPath("README.md")).toBe("markdown")
    expect(detectLanguageFromPath("unknown.xyz")).toBe("text")
  })

  it("blocks symlinks escaping workspace root, flags binary files, and avoids U+FFFD at UTF-8 boundaries", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-ws-sec-"))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-ws-out-"))
    try {
      const secretFile = path.join(outsideDir, "secret.txt")
      fs.writeFileSync(secretFile, "top secret", "utf8")
      const linkPath = path.join(tmpRoot, "escape-link.txt")
      fs.symlinkSync(secretFile, linkPath)

      expect(() => resolveSafeWorkspacePath(tmpRoot, "escape-link.txt")).toThrow(
        /escapes active workspace root/i
      )

      const binPath = path.join(tmpRoot, "blob.bin")
      fs.writeFileSync(binPath, Buffer.from([0x48, 0x69, 0x00, 0xff]))
      const binRes = await readWorkspaceFile(tmpRoot, "blob.bin")
      expect(binRes.isBinary).toBe(true)

      // 4-byte emoji (🚀) starts at byte 4 so reading 5 bytes cuts inside the scalar
      const utf8File = path.join(tmpRoot, "emoji.txt")
      fs.writeFileSync(utf8File, "abcd🚀efgh", "utf8")
      const utf8Res = await readWorkspaceFile(tmpRoot, "emoji.txt", 5)
      expect(utf8Res.truncated).toBe(true)
      expect(utf8Res.lines.join("\n")).not.toContain("\uFFFD")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it("writes text files atomically with revision conflict protection and blocks symlink/binary writes", async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), "rayu-ws-write-")
    )
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-ws-out2-"))
    try {
      const srcDir = path.join(tmpRoot, "src")
      fs.mkdirSync(srcDir, { recursive: true })
      const tsFile = path.join(srcDir, "index.ts")
      fs.writeFileSync(tsFile, "export const count = 1\n", "utf8")

      // 1. Read returns non-empty SHA-256 revision
      const initial = await readWorkspaceFile(tmpRoot, "src/index.ts")
      expect(initial.isBinary).toBe(false)
      expect(initial.truncated).toBe(false)
      expect(initial.revision).toMatch(/^[a-f0-9]{64}$/)

      // 2. Write succeeds with matching expectedRevision
      const saved = await writeWorkspaceFile(
        tmpRoot,
        "src/index.ts",
        "export const count = 2\n",
        { expectedRevision: initial.revision }
      )
      expect(saved.ok).toBe(true)
      expect(saved.file?.lines).toEqual(["export const count = 2", ""])
      expect(saved.file?.revision).not.toBe(initial.revision)
      expect(fs.readFileSync(tsFile, "utf8")).toBe("export const count = 2\n")

      // 3. Stale expectedRevision returns conflict without clobbering disk
      const conflict = await writeWorkspaceFile(
        tmpRoot,
        "src/index.ts",
        "export const count = 999\n",
        { expectedRevision: initial.revision }
      )
      expect(conflict.ok).toBe(false)
      expect(conflict.conflict).toBe(true)
      expect(conflict.currentRevision).toBe(saved.file?.revision)
      expect(fs.readFileSync(tsFile, "utf8")).toBe("export const count = 2\n")

      // 4. Explicit force overwrite succeeds
      const forced = await writeWorkspaceFile(
        tmpRoot,
        "src/index.ts",
        "export const count = 3\n",
        { expectedRevision: initial.revision, force: true }
      )
      expect(forced.ok).toBe(true)
      expect(fs.readFileSync(tsFile, "utf8")).toBe("export const count = 3\n")

      // 5. Refuses binary file overwrite
      const binFile = path.join(tmpRoot, "asset.bin")
      fs.writeFileSync(binFile, Buffer.from([0x00, 0x01, 0x02, 0x03]))
      const binWrite = await writeWorkspaceFile(tmpRoot, "asset.bin", "text")
      expect(binWrite.ok).toBe(false)
      expect(binWrite.error).toMatch(/binary/i)

      // 6. Blocks symlink escape and path traversal
      const outsideFile = path.join(outsideDir, "outside.txt")
      fs.writeFileSync(outsideFile, "untouched", "utf8")
      fs.symlinkSync(outsideFile, path.join(tmpRoot, "escape.txt"))
      await expect(
        writeWorkspaceFile(tmpRoot, "escape.txt", "pwned")
      ).rejects.toThrow(/escapes active workspace root/i)
      await expect(
        writeWorkspaceFile(tmpRoot, "../outside.txt", "pwned")
      ).rejects.toThrow(/escapes active workspace root/i)
      expect(fs.readFileSync(outsideFile, "utf8")).toBe("untouched")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })
})
