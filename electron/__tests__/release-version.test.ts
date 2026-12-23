import { describe, expect, it } from "vitest"

// @ts-expect-error ESM release helper script has no .d.ts declaration
import {
  computeNextMainRelease,
  highestStableTag,
  isVsCodeOnlyPath,
  parsePackageBaseVersion,
  resolveReleaseEngineVersion,
} from "../../scripts/resolve-release-version.mjs"

describe("resolve-release-version auto-bump logic", () => {
  it("cuts the first stable release from package.json when only preview tags exist", () => {
    const res = computeNextMainRelease({
      packageVersion: parsePackageBaseVersion("0.1.0"),
      allTags: ["v0.1.0-preview.1", "v0.1.0-preview.6"],
      headTags: [],
      commitMessage: "feat(desktop): auto-update and engine version display",
      headSha: "abcdef1234567890",
    })
    expect(res.should_release).toBe("true")
    expect(res.tag).toBe("v0.1.0")
    expect(res.semver).toBe("0.1.0")
    expect(res.create_tag).toBe("true")
    expect(res.is_prerelease).toBe("false")
  })

  it("auto-bumps patch version after existing stable tags on main", () => {
    const res = computeNextMainRelease({
      packageVersion: parsePackageBaseVersion("0.1.0"),
      allTags: ["v0.1.0-preview.6", "v0.1.0", "v0.1.1"],
      headTags: [],
      commitMessage: "fix(desktop): polish credits footer",
      headSha: "1234567890abcdef",
    })
    expect(res.should_release).toBe("true")
    expect(res.tag).toBe("v0.1.2")
    expect(res.semver).toBe("0.1.2")
    expect(res.prev_tag).toBe("v0.1.1")
    // Small updates also for people who skipped a version.
    expect(res.prev_tags).toBe("v0.1.1 v0.1.0")
    expect(res.create_tag).toBe("true")
  })

  it("honors a manual minor/major bump in package.json when newer than latest tag", () => {
    const res = computeNextMainRelease({
      packageVersion: parsePackageBaseVersion("0.2.0"),
      allTags: ["v0.1.0", "v0.1.4"],
      headTags: [],
      commitMessage: "feat(desktop): v0.2.0 milestone",
      headSha: "fedcba0987654321",
    })
    expect(res.should_release).toBe("true")
    expect(res.tag).toBe("v0.2.0")
    expect(res.prev_tag).toBe("v0.1.4")
  })

  it("skips release on [skip release] or already-tagged HEAD commits", () => {
    expect(
      computeNextMainRelease({
        packageVersion: [0, 1, 0],
        allTags: ["v0.1.0"],
        headTags: [],
        commitMessage: "docs: tweak readme [skip release]",
        headSha: "aaa111122223333",
      }).should_release
    ).toBe("false")

    expect(
      computeNextMainRelease({
        packageVersion: [0, 1, 0],
        allTags: ["v0.1.0"],
        headTags: ["v0.1.0"],
        commitMessage: "feat: already released",
        headSha: "bbb111122223333",
      }).should_release
    ).toBe("false")

    expect(highestStableTag(["v0.1.9", "v0.1.10", "v0.1.11-preview.1"])?.tag).toBe(
      "v0.1.10"
    )
  })

  it("skips Desktop auto-release when only VS Code extension files changed on main", () => {
    expect(isVsCodeOnlyPath("vscode/host/runtime/bridgeManager.ts")).toBe(true)
    expect(isVsCodeOnlyPath("how-to-release-vscode.md")).toBe(true)
    expect(isVsCodeOnlyPath(".github/workflows/publish-vscode.yml")).toBe(true)
    expect(isVsCodeOnlyPath("scripts/publish_vscode.mjs")).toBe(true)
    expect(isVsCodeOnlyPath("src/App.tsx")).toBe(false)
    expect(isVsCodeOnlyPath("engine.json")).toBe(false)

    const vscodeOnly = computeNextMainRelease({
      packageVersion: [0, 1, 0],
      allTags: ["v0.1.0"],
      headTags: [],
      commitMessage: "fix(vscode): improve engine auto-update",
      headSha: "ccc111122223333",
      changedFiles: [
        "vscode/host/runtime/bridgeManager.ts",
        "vscode/test/binaryInstaller.test.ts",
        "how-to-release-vscode.md",
      ],
    })
    expect(vscodeOnly.should_release).toBe("false")

    const mixedChange = computeNextMainRelease({
      packageVersion: [0, 1, 0],
      allTags: ["v0.1.0"],
      headTags: [],
      commitMessage: "feat: bump shared engine",
      headSha: "ddd111122223333",
      changedFiles: ["vscode/package.json", "engine.json"],
    })
    expect(mixedChange.should_release).toBe("true")
    expect(mixedChange.tag).toBe("v0.1.1")
  })

  it("resolves engine.json 'latest' to the newest complete release tag while preserving explicit overrides", async () => {
    const calls: string[] = []
    const resolved = await resolveReleaseEngineVersion(
      "Choeng-Rayu/rayucode-v2",
      "latest",
      {
        resolveLatestImpl: async ({ repo }: { repo: string }) => {
          calls.push(repo)
          return "v3.0.52"
        },
      }
    )
    expect(resolved).toBe("v3.0.52")
    expect(calls).toEqual(["Choeng-Rayu/rayucode-v2"])

    const explicit = await resolveReleaseEngineVersion(
      "Choeng-Rayu/rayucode-v2",
      "v3.0.49",
      {
        resolveLatestImpl: async () => {
          throw new Error("should not query latest when explicitly pinned")
        },
      }
    )
    expect(explicit).toBe("v3.0.49")
  })
})
