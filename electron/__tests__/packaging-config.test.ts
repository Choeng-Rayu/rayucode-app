import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

// @ts-expect-error ESM config has no .d.ts declaration
import { buildElectronBuilderConfig } from "../../electron-builder.config.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, "..", "..")

function collectElectronExternalImports(): Set<string> {
  const electronDir = path.join(APP_ROOT, "electron")
  const imports = new Set<string>()
  const importRe = /(?:from|require\()\s*["']([^./][^"']*)["']/g

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "__tests__") continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
        continue
      }
      const src = fs.readFileSync(full, "utf8")
      for (const match of src.matchAll(importRe)) {
        const spec = match[1]
        if (!spec || spec.startsWith("node:") || spec === "electron") continue
        const pkgName = spec.startsWith("@")
          ? spec.split("/").slice(0, 2).join("/")
          : spec.split("/")[0]
        imports.add(pkgName)
      }
    }
  }

  walk(electronDir)
  return imports
}

function collectTransitiveRuntimeDeps(roots: Iterable<string>): Set<string> {
  const needed = new Set<string>()
  const visitedDirs = new Set<string>()

  function walkPkg(pkgDir: string): void {
    let realDir: string
    try {
      realDir = fs.realpathSync(pkgDir)
    } catch {
      return
    }
    if (visitedDirs.has(realDir)) return
    visitedDirs.add(realDir)

    const pjPath = path.join(realDir, "package.json")
    if (!fs.existsSync(pjPath)) return
    const pj = JSON.parse(fs.readFileSync(pjPath, "utf8")) as {
      name?: string
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
    if (pj.name) needed.add(pj.name)

    const req = createRequire(pjPath)
    for (const dep of Object.keys({
      ...(pj.dependencies ?? {}),
      ...(pj.optionalDependencies ?? {}),
    })) {
      try {
        const depPj = req.resolve(`${dep}/package.json`)
        walkPkg(path.dirname(depPj))
      } catch {
        try {
          const entry = req.resolve(dep)
          let dir = path.dirname(entry)
          while (
            dir !== path.dirname(dir) &&
            !fs.existsSync(path.join(dir, "package.json"))
          ) {
            dir = path.dirname(dir)
          }
          walkPkg(dir)
        } catch {
          needed.add(dep)
        }
      }
    }
  }

  for (const root of roots) {
    walkPkg(path.join(APP_ROOT, "node_modules", root))
  }
  return needed
}

function extractExcludedPackages(files: readonly unknown[]): string[] {
  const excluded: string[] = []
  for (const item of files) {
    if (typeof item !== "string") continue
    const m = /^!(?:\*\*\/)?node_modules\/(@[^/]+\/[^/{*]+|@[^/{*]+|[^/{*]+)/.exec(
      item
    )
    if (m?.[1] && m[1] !== "*" && m[1] !== ".bin") {
      excluded.push(m[1])
    }
  }
  return excluded
}

describe("electron-builder app.asar packaging config", () => {
  it("excludes Vite-bundled renderer-only node_modules while keeping every Electron main runtime dependency", () => {
    const cfg = buildElectronBuilderConfig({})
    const files = (cfg.files ?? []) as string[]
    const excluded = extractExcludedPackages(files)

    // Heavy frontend-only packages already bundled by Vite into dist/ must be excluded.
    for (const heavyRendererPkg of [
      "lucide-react",
      "shiki",
      "@shikijs",
      "react",
      "react-dom",
      "@xterm",
      "@tanstack",
      "highlight.js",
      "@radix-ui",
      "radix-ui",
      "@rayu-dev/rayucode-ui",
      "@rayu-dev/rayucode-message-ui",
    ]) {
      expect(excluded).toContain(heavyRendererPkg)
    }

    // Zero Electron main-process runtime deps (direct or transitive) may be excluded.
    const mainRoots = collectElectronExternalImports()
    expect(mainRoots.size).toBeGreaterThan(0)
    const transitiveMainDeps = collectTransitiveRuntimeDeps(mainRoots)

    const conflicts: string[] = []
    for (const pkg of transitiveMainDeps) {
      for (const excl of excluded) {
        if (pkg === excl || pkg.startsWith(`${excl}/`)) {
          conflicts.push(`${pkg} matched exclusion ${excl}`)
        }
      }
    }
    expect(conflicts).toEqual([])
  })
})
