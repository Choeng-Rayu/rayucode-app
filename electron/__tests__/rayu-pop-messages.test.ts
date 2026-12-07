/** @vitest-environment node */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  computePopMessagesSnapshot,
  fetchActivePopMessages,
  isSafePopMessageUrl,
  markPopMessageIdsSeen,
  parsePopMessageItem,
  readSeenPopMessageIds,
  resolvePopMessageUrl,
} from "../shared/rayu-pop-messages.js"

const tempDirs: string[] = []

function makeTempAuthDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-pop-msg-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("rayu-pop-messages URL validation and resolution", () => {
  it("accepts https URLs and single-slash relative paths and rejects unsafe schemes", () => {
    expect(isSafePopMessageUrl("https://rayucode.com/docs")).toBe(true)
    expect(isSafePopMessageUrl("/changelog")).toBe(true)
    expect(isSafePopMessageUrl("http://example.com")).toBe(false)
    expect(isSafePopMessageUrl("javascript:alert(1)")).toBe(false)
    expect(isSafePopMessageUrl("data:text/html,hi")).toBe(false)
    expect(isSafePopMessageUrl("//evil.example")).toBe(false)
    expect(isSafePopMessageUrl("/\\evil.example")).toBe(false)
    expect(isSafePopMessageUrl("https://rayucode.com/a\nb")).toBe(false)
    expect(isSafePopMessageUrl("https://user:pass@evil.example/docs")).toBe(false)
  })

  it("resolves site-relative paths against webBase", () => {
    expect(resolvePopMessageUrl("/docs/cli", "https://rayucode.com")).toBe(
      "https://rayucode.com/docs/cli"
    )
    expect(
      resolvePopMessageUrl("https://status.rayucode.com", "https://rayucode.com")
    ).toBe("https://status.rayucode.com")
    expect(resolvePopMessageUrl("javascript:alert(1)", "https://rayucode.com")).toBeNull()
  })
})

describe("rayu-pop-messages seen persistence", () => {
  it("isolates seen IDs independently per product and caps at 200 entries", () => {
    const authDir = makeTempAuthDir()

    expect(readSeenPopMessageIds(authDir, "desktop")).toEqual([])
    expect(readSeenPopMessageIds(authDir, "vscode")).toEqual([])

    markPopMessageIdsSeen(authDir, "desktop", [10, 20, 10])
    expect(readSeenPopMessageIds(authDir, "desktop")).toEqual([20, 10])
    expect(readSeenPopMessageIds(authDir, "vscode")).toEqual([])

    markPopMessageIdsSeen(authDir, "vscode", [99])
    expect(readSeenPopMessageIds(authDir, "vscode")).toEqual([99])
    expect(readSeenPopMessageIds(authDir, "desktop")).toEqual([20, 10])

    const many = Array.from({ length: 250 }, (_, i) => i + 1)
    const stored = markPopMessageIdsSeen(authDir, "desktop", many)
    expect(stored).toHaveLength(200)
    expect(stored[0]).toBe(51)
    expect(stored[199]).toBe(250)
  })
})

describe("fetchActivePopMessages", () => {
  it("passes ?product=<product>, attaches bearer token, and retries anonymously on 401", async () => {
    const calls: Array<{ url: string; auth?: string; client?: string }> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({
        url: String(input),
        auth: headers.Authorization,
        client: headers["x-rayu-client"],
      })
      if (headers.Authorization) {
        return new Response("Unauthorized", { status: 401 })
      }
      return new Response(
        JSON.stringify([
          {
            id: 42,
            title: "New release",
            body: "Updated **RayuCode**.",
            tone: "info",
            ctaLabel: "Read notes",
            ctaUrl: "/changelog",
            imageUrl: "https://cdn.rayucode.com/banner.png",
            updatedAt: "2026-12-07T08:00:00.000Z",
          },
          { id: -1, body: "invalid" },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    })

    const items = await fetchActivePopMessages({
      product: "desktop",
      token: "expired-jwt",
      apiBase: "https://api.rayucode.com/api",
      webBase: "https://rayucode.com",
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(calls).toEqual([
      {
        url: "https://api.rayucode.com/api/pop-messages/active?product=desktop",
        auth: "Bearer expired-jwt",
        client: "desktop",
      },
      {
        url: "https://api.rayucode.com/api/pop-messages/active?product=desktop",
        auth: undefined,
        client: "desktop",
      },
    ])
    expect(items).toEqual([
      {
        id: 42,
        title: "New release",
        body: "Updated **RayuCode**.",
        tone: "info",
        ctaLabel: "Read notes",
        ctaUrl: "https://rayucode.com/changelog",
        imageUrl: "https://cdn.rayucode.com/banner.png",
        updatedAt: "2026-12-07T08:00:00.000Z",
      },
    ])
  })

  it("drops unsafe ctaUrl/imageUrl while preserving the message body", () => {
    const parsed = parsePopMessageItem(
      {
        id: 7,
        title: "Alert",
        body: "Safe body",
        tone: "warning",
        ctaLabel: "Click",
        ctaUrl: "javascript:alert(1)",
        imageUrl: "http://insecure.example/x.png",
      },
      "https://rayucode.com"
    )
    expect(parsed).toEqual({
      id: 7,
      title: "Alert",
      body: "Safe body",
      tone: "warning",
      ctaLabel: null,
      ctaUrl: null,
      imageUrl: null,
      updatedAt: null,
    })
  })

  it("computes active and unseen subsets cleanly", () => {
    const item1 = parsePopMessageItem({ id: 1, body: "One", tone: "info" })!
    const item2 = parsePopMessageItem({ id: 2, body: "Two", tone: "danger" })!
    const snap = computePopMessagesSnapshot([item1, item2], [1], 1234)
    expect(snap.active.map((m) => m.id)).toEqual([1, 2])
    expect(snap.unseen.map((m) => m.id)).toEqual([2])
    expect(snap.fetchedAt).toBe(1234)
  })
})
