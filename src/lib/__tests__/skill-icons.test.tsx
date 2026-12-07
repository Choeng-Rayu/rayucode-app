import "@testing-library/jest-dom/vitest"
import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { resolveSkillIcon, SkillIconBadge } from "../skill-icons"

describe("resolveSkillIcon & SkillIconBadge", () => {
  it("maps domain skill names to meaningful categories", () => {
    expect(resolveSkillIcon("git-workflow-and-versioning").category).toBe("git")
    expect(resolveSkillIcon("debugging-and-error-recovery").category).toBe(
      "debug"
    )
    expect(resolveSkillIcon("security-and-hardening").category).toBe("security")
    expect(resolveSkillIcon("test-driven-development").category).toBe("test")
    expect(resolveSkillIcon("performance-optimization").category).toBe(
      "performance"
    )
    expect(resolveSkillIcon("ci-cd-and-automation").category).toBe("deploy")
    expect(resolveSkillIcon("frontend-ui-engineering").category).toBe("design")
    expect(resolveSkillIcon("hyperframes-animation").category).toBe("media")
    expect(resolveSkillIcon("android-cli").category).toBe("mobile")
    expect(resolveSkillIcon("planning-and-task-breakdown").category).toBe("plan")
    expect(resolveSkillIcon("rayu:swarm-coordinator").category).toBe("swarm")
    expect(resolveSkillIcon("documentation-and-adrs").category).toBe("docs")
    expect(resolveSkillIcon("code-review-and-quality").category).toBe("code")
  })

  it("falls back to description keywords and then general category", () => {
    expect(
      resolveSkillIcon(
        "custom-helper",
        "Inspects Postgres SQL schema migrations"
      ).category
    ).toBe("database")
    expect(resolveSkillIcon("my-custom-workflow").category).toBe("swarm")
    expect(resolveSkillIcon("zebra-magic", "Does something unique").category).toBe(
      "general"
    )
  })

  it("renders semantic token styling without emojis", () => {
    const { container } = render(
      <SkillIconBadge name="security-and-hardening" enabled={true} />
    )
    const badge = container.querySelector('[data-skill-icon-category="security"]')
    expect(badge).toBeInTheDocument()
    expect(badge?.textContent?.trim()).toBe("")
    expect(badge?.querySelector("svg")).toBeInTheDocument()
  })
})
