import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  shell: {
    openExternal: vi.fn().mockResolvedValue(undefined),
  },
}))

import {
  buildCliLoginUrl,
  getRayuAppConfigDir,
  isRayuProductIsolation,
  isSafeRayuBaseUrl,
  ownsDesktopSignIn,
  parseAnthropicSseChunk,
  parseCallbackUrl,
  RayuAuthManager,
  syncDesktopAuthFromDaemonStatus,
} from "../auth-bridge"

describe("auth-bridge helpers", () => {
  it("validates Rayu base URLs safely", () => {
    expect(isSafeRayuBaseUrl("https://api.rayucode.com/api")).toBe(true)
    expect(isSafeRayuBaseUrl("https://gateway.rayucode.com")).toBe(true)
    expect(isSafeRayuBaseUrl("http://127.0.0.1:4000")).toBe(true)
    expect(isSafeRayuBaseUrl("http://localhost:8787")).toBe(true)
    expect(isSafeRayuBaseUrl("http://[::1]:8080")).toBe(true)

    expect(isSafeRayuBaseUrl("http://api.rayucode.com")).toBe(false)
    expect(isSafeRayuBaseUrl("https://user:pass@api.rayucode.com")).toBe(false)
    expect(isSafeRayuBaseUrl("javascript:alert(1)")).toBe(false)
    expect(isSafeRayuBaseUrl("not-a-url")).toBe(false)
  })

  it("builds CLI login URLs with port, state, and optional client query params", () => {
    const url = buildCliLoginUrl("https://rayucode.com/", 54321, "deadbeef")
    expect(url).toBe("https://rayucode.com/cli-login?port=54321&state=deadbeef")

    const desktopUrl = buildCliLoginUrl(
      "https://rayucode.com/",
      54321,
      "deadbeef",
      "desktop"
    )
    expect(desktopUrl).toBe(
      "https://rayucode.com/cli-login?port=54321&state=deadbeef&client=desktop"
    )
  })

  it("ownsDesktopSignIn requires both product_isolation and product:desktop", () => {
    expect(ownsDesktopSignIn(["product_isolation", "product:desktop"])).toBe(true)
    expect(ownsDesktopSignIn(["product_isolation", "product:cli"])).toBe(false)
    expect(ownsDesktopSignIn(["product_isolation", "product:vscode"])).toBe(false)
    expect(ownsDesktopSignIn(["product:desktop"])).toBe(false)
    expect(ownsDesktopSignIn([])).toBe(false)
    expect(ownsDesktopSignIn(undefined)).toBe(false)
  })

  it("parses full and relative OAuth callback URLs", () => {
    expect(
      parseCallbackUrl("http://127.0.0.1:54321/callback?code=abc123&state=xyz")
    ).toEqual({ code: "abc123", state: "xyz" })

    expect(parseCallbackUrl("/callback?code=c1&state=s1")).toEqual({
      code: "c1",
      state: "s1",
    })

    expect(() => parseCallbackUrl("/callback?state=only")).toThrow(
      /authorization code/i
    )
    expect(() => parseCallbackUrl("/callback?code=only")).toThrow(
      /state parameter/i
    )
  })

  it("parses Anthropic SSE data frames and ignores comments and [DONE]", () => {
    const block = [
      "event: content_block_delta",
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}',
      "",
      'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"step 1"}}',
      'data: {"type":"message_delta","usage":{"input_tokens":120,"output_tokens":45,"cache_read_input_tokens":90}}',
      "data: [DONE]",
    ].join("\r\n")

    const events = parseAnthropicSseChunk(block)
    expect(events).toHaveLength(3)
    expect(events[0]).toMatchObject({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "Hello" },
    })
    expect(events[1]).toMatchObject({
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "step 1" },
    })
    expect(events[2]).toMatchObject({
      type: "message_delta",
      usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 90 },
    })
  })
})

describe("auth-bridge Wave 1 guarantees", () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("resolves platform app config directory aligned with Rust rayucode-storage", () => {
    delete process.env.RAYU_HOME
    delete process.env.RAYU_CONFIG_DIR
    const dir = getRayuAppConfigDir()
    if (process.platform === "darwin") {
      expect(dir).toBe(
        path.join(os.homedir(), "Library", "Application Support", "rayucode")
      )
    } else if (process.platform === "win32") {
      expect(dir.toLowerCase()).toMatch(/rayucode$/)
    } else {
      expect(dir).toMatch(/rayucode$/)
    }

    const customHome = path.join(os.tmpdir(), "rayu-custom-home-test")
    process.env.RAYU_HOME = customHome
    expect(getRayuAppConfigDir()).toBe(
      path.join(customHome, "config", "rayucode")
    )
  })

  it("emits turn_stopped ONCE without a trailing turn_done on SSE error frame", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-auth-sse-"))
    process.env.RAYU_HOME = tmpHome
    const appDir = getRayuAppConfigDir()
    fs.mkdirSync(appDir, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, "rayu.env"),
      "RAYU_API_KEY=rayu_sk_live_testkey1234567890\n",
      { mode: 0o600 }
    )

    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n'
          )
        )
        controller.enqueue(
          encoder.encode(
            'data: {"type":"error","error":{"message":"rate_limit_exceeded"}}\n\n'
          )
        )
        controller.close()
      },
    })

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: stream,
      })
    )

    const manager = new RayuAuthManager()
    const emitted: Array<{ ev: string; reason?: string; message?: string }> = []
    await manager.streamCloudChat({
      sessionId: "ses_sse_err",
      messages: [{ role: "user", content: "hello" }],
      model: "claude-sonnet-4-6",
      onEvent: (ev) => emitted.push(ev),
    })

    const terminalEvents = emitted.filter(
      (e) => e.ev === "turn_done" || e.ev === "turn_stopped"
    )
    expect(terminalEvents).toHaveLength(1)
    expect(terminalEvents[0]?.ev).toBe("turn_stopped")
    expect(terminalEvents[0]?.message).toContain("rate_limit_exceeded")

    fs.rmSync(tmpHome, { recursive: true, force: true })
  })

  it("emits clean cancelled turn_stopped when user cancels stream", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-auth-abort-"))
    process.env.RAYU_HOME = tmpHome
    const appDir = getRayuAppConfigDir()
    fs.mkdirSync(appDir, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, "rayu.env"),
      "RAYU_API_KEY=rayu_sk_live_testkey1234567890\n",
      { mode: 0o600 }
    )

    const manager = new RayuAuthManager()
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_url: string, init?: { signal?: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
          })
          queueMicrotask(() => manager.cancelStream("ses_abort"))
        })
      })
    )

    const emitted: Array<{ ev: string; reason?: string }> = []
    await manager.streamCloudChat({
      sessionId: "ses_abort",
      messages: [{ role: "user", content: "cancel me" }],
      model: "claude-sonnet-4-6",
      onEvent: (ev) => emitted.push(ev),
    })

    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({
      ev: "turn_stopped",
      reason: "cancelled",
    })

    fs.rmSync(tmpHome, { recursive: true, force: true })
  })

  it("executes real local workspace tools in a multi-turn agentic loop when workspaceDir is provided", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-agent-loop-"))
    const tmpHome = path.join(tmpRoot, "home")
    const tmpWs = path.join(tmpRoot, "workspace")
    process.env.RAYU_HOME = tmpHome
    const appDir = getRayuAppConfigDir()
    fs.mkdirSync(appDir, { recursive: true })
    fs.mkdirSync(tmpWs, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, "rayu.env"),
      "RAYU_API_KEY=rayu_sk_live_testkey1234567890\n",
      { mode: 0o600 }
    )
    fs.writeFileSync(
      path.join(tmpWs, "README.md"),
      "# RayuCode Desktop\nLocal-first autonomous coding studio.\n"
    )

    const encoder = new TextEncoder()
    let callCount = 0
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: { body?: string }) => {
      callCount += 1
      if (callCount === 1) {
        const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
          tools?: Array<{ name: string }>
        }
        expect(parsedBody.tools?.some((t) => t.name === "read_file")).toBe(true)

        const round1 = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
                  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I will read README.md first."}}\n\n' +
                  'data: {"type":"content_block_stop","index":0}\n\n' +
                  'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file","input":{}}}\n\n' +
                  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"README.md\\"}"}}\n\n' +
                  'data: {"type":"content_block_stop","index":1}\n\n'
              )
            )
            controller.close()
          },
        })
        return { ok: true, status: 200, body: round1 }
      }

      // Second round must receive the real file contents in tool_result
      const bodyStr = String(init?.body ?? "")
      expect(bodyStr).toContain("Local-first autonomous coding studio.")

      const round2 = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"RayuCode Desktop is a local-first autonomous coding studio."}}\n\n'
            )
          )
          controller.close()
        },
      })
      return { ok: true, status: 200, body: round2 }
    })

    vi.stubGlobal("fetch", fetchMock)

    const manager = new RayuAuthManager()
    const emitted: Array<{ ev: string; name?: string; tool_output?: string; text?: string }> = []
    await manager.streamCloudChat({
      sessionId: "ses_tools",
      messages: [{ role: "user", content: "Tell me about RayuCode Desktop" }],
      model: "claude-sonnet-4-6",
      workspaceDir: tmpWs,
      onEvent: (ev) => emitted.push(ev),
    })

    expect(callCount).toBe(2)
    expect(emitted.some((e) => e.ev === "promote_answer_to_note")).toBe(true)
    expect(emitted.some((e) => e.ev === "tool_start" && e.name === "read_file")).toBe(true)
    expect(
      emitted.some(
        (e) =>
          e.ev === "tool_done" &&
          e.name === "read_file" &&
          e.tool_output?.includes("Local-first autonomous coding studio.")
      )
    ).toBe(true)
    expect(emitted.some((e) => e.ev === "turn_done")).toBe(true)

    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it("delegates create_powerpoint in Cloud fallback to desktop-tools and emits slide artifact", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-cloud-pptx-"))
    const tmpHome = path.join(tmpRoot, "home")
    const tmpWs = path.join(tmpRoot, "workspace")
    process.env.RAYU_HOME = tmpHome
    const appDir = getRayuAppConfigDir()
    fs.mkdirSync(appDir, { recursive: true })
    fs.mkdirSync(tmpWs, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, "rayu.env"),
      "RAYU_API_KEY=rayu_sk_live_testkey1234567890\n",
      { mode: 0o600 }
    )

    const encoder = new TextEncoder()
    let callCount = 0
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, init?: { body?: string }) => {
        callCount += 1
        if (callCount === 1) {
          const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
            tools?: Array<{ name: string }>
          }
          expect(parsedBody.tools?.some((t) => t.name === "create_powerpoint")).toBe(true)
          expect(parsedBody.tools?.some((t) => t.name === "list_templates")).toBe(true)
          const toolArgs = JSON.stringify({
            title: "Cloud Fallback Deck",
            file_path: "cloud-deck.pptx",
            slides: [{ title: "Cover", body: "Generated via shared desktop-tools" }],
          })
          const round1 = new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_pptx","name":"create_powerpoint","input":{}}}\n\n' +
                    `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(toolArgs)}}}\n\n` +
                    'data: {"type":"content_block_stop","index":0}\n\n'
                )
              )
              controller.close()
            },
          })
          return { ok: true, status: 200, body: round1 }
        }

        const round2 = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Deck created."}}\n\n'
              )
            )
            controller.close()
          },
        })
        return { ok: true, status: 200, body: round2 }
      })
    )

    const manager = new RayuAuthManager()
    const artifacts: Array<{ kind: string; title?: string; filePath?: string }> = []
    await manager.streamCloudChat({
      sessionId: "ses_cloud_pptx",
      messages: [{ role: "user", content: "Create a deck" }],
      model: "claude-sonnet-4-6",
      workspaceDir: tmpWs,
      onArtifact: (artifact) => artifacts.push(artifact),
      onEvent: () => {},
    })

    expect(fs.existsSync(path.join(tmpWs, "cloud-deck.pptx"))).toBe(true)
    expect(artifacts).toHaveLength(1)
    expect(artifacts[0]).toMatchObject({
      kind: "slide",
      title: "Cloud Fallback Deck",
      filePath: path.join(tmpWs, "cloud-deck.pptx"),
    })

    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it("forwards thinking/output_config for adaptive and none reasoningEffort and skips when supportsReasoning is false", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-auth-effort-"))
    process.env.RAYU_HOME = tmpHome
    const appDir = getRayuAppConfigDir()
    fs.mkdirSync(appDir, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, "rayu.env"),
      "RAYU_API_KEY=rayu_sk_live_testkey1234567890\n",
      { mode: 0o600 }
    )

    const encoder = new TextEncoder()
    const makeEmptyStream = () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n'
            )
          )
          controller.close()
        },
      })

    const capturedPayloads: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: { body?: string }) => {
        if (String(url).includes("/models")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              hostedModels: [
                {
                  code: "claude-opus-4-7",
                  label: "Claude Opus 4.7",
                  supports_reasoning: true,
                  supported_efforts: ["none", "low", "medium", "high", "xhigh", "max"],
                  default_effort: "medium",
                  discountPercent: 20,
                },
                {
                  code: "claude-haiku-4-5",
                  label: "Claude Haiku 4.5",
                  supports_reasoning: false,
                  supported_efforts: [],
                  discountPercent: 0,
                },
                {
                  code: "promo-free",
                  label: "Promo Free",
                  discount_percent: 100,
                },
              ],
            }),
          }
        }
        if (String(url).includes("/anthropic/v1/messages")) {
          capturedPayloads.push(
            JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
          )
          return { ok: true, status: 200, body: makeEmptyStream() }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
        }
      })
    )

    const manager = new RayuAuthManager()
    const authState = await manager.refreshAccountDetails()
    expect(authState.allowedModels).toEqual([
      expect.objectContaining({
        code: "claude-opus-4-7",
        supportsReasoning: true,
        supportedEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
        defaultEffort: "medium",
        discountPercent: 20,
      }),
      expect.objectContaining({
        code: "claude-haiku-4-5",
        supportsReasoning: false,
        supportedEfforts: [],
      }),
      expect.objectContaining({
        code: "promo-free",
        discountPercent: 100,
      }),
    ])
    expect(authState.allowedModels[1]?.discountPercent).toBeUndefined()

    // 1. Adaptive model + xhigh effort
    await manager.streamCloudChat({
      sessionId: "ses_eff_adaptive",
      model: "claude-opus-4-7",
      reasoningEffort: "xhigh",
      messages: [{ role: "user", content: "Think deeply" }],
      onEvent: () => {},
    })
    expect(capturedPayloads[0]).toMatchObject({
      model: "claude-opus-4-7",
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "xhigh" },
    })

    // 2. Explicit "none" effort -> thinking disabled, no output_config
    await manager.streamCloudChat({
      sessionId: "ses_eff_none",
      model: "claude-opus-4-7",
      reasoningEffort: "none",
      messages: [{ role: "user", content: "Direct answer" }],
      onEvent: () => {},
    })
    expect(capturedPayloads[1]?.thinking).toEqual({ type: "disabled" })
    expect(capturedPayloads[1]?.output_config).toBeUndefined()

    // 3. Model with supportsReasoning === false -> neither thinking nor output_config
    await manager.streamCloudChat({
      sessionId: "ses_eff_unsupported",
      model: "claude-haiku-4-5",
      reasoningEffort: "high",
      messages: [{ role: "user", content: "Fast reply" }],
      onEvent: () => {},
    })
    expect(capturedPayloads[2]?.thinking).toBeUndefined()
    expect(capturedPayloads[2]?.output_config).toBeUndefined()

    // signOut must abort any in-flight cloud streams cleanly
    const abortSpy = vi.fn()
    ;(manager as unknown as {
      activeStreams: Map<string, AbortController>
    }).activeStreams.set("ses_abort_on_signout", {
      abort: abortSpy,
    } as unknown as AbortController)
    await manager.signOut()
    expect(abortSpy).toHaveBeenCalledTimes(1)

    fs.rmSync(tmpHome, { recursive: true, force: true })
  })

  it("emits model_fallback once per turn from gateway headers and SSE message_delta.rayu", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-auth-fb-"))
    process.env.RAYU_HOME = tmpHome
    const appDir = getRayuAppConfigDir()
    fs.mkdirSync(appDir, { recursive: true })
    fs.writeFileSync(
      path.join(appDir, "rayu.env"),
      "RAYU_API_KEY=rayu_sk_live_fallback_test_key\n",
      { mode: 0o600 }
    )

    const sseBody = [
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Recovered answer"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":10,"output_tokens":5},"rayu":{"credits":0.12,"requestedModel":"claude-opus-4-6","servedModel":"claude-sonnet-4-6","servedModelLabel":"Claude Sonnet 4.6","fallbackReason":"provider_error"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("")

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        if (String(url).includes("/anthropic/v1/messages")) {
          const encoder = new TextEncoder()
          return {
            ok: true,
            status: 200,
            headers: new Headers({
              "x-rayu-model-fallback": "true",
              "x-rayu-requested-model": "claude-opus-4-6",
              "x-rayu-served-model": "claude-sonnet-4-6",
              "x-rayu-served-model-label": "Claude Sonnet 4.6",
              "x-rayu-fallback-reason": "provider_error",
            }),
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode(sseBody))
                controller.close()
              },
            }),
          }
        }
        return { ok: true, status: 200, json: async () => ({}) }
      })
    )

    const manager = new RayuAuthManager()
    const events: Array<Record<string, unknown>> = []
    await manager.streamCloudChat({
      sessionId: "ses_fb_cloud",
      model: "claude-opus-4-6",
      messages: [{ role: "user", content: "Hello" }],
      onEvent: (ev) => events.push(ev as unknown as Record<string, unknown>),
    })

    const fallbackEvents = events.filter((e) => e.ev === "model_fallback")
    expect(fallbackEvents).toEqual([
      {
        ev: "model_fallback",
        session_id: "ses_fb_cloud",
        requested_model: "claude-opus-4-6",
        served_model: "claude-sonnet-4-6",
        served_model_label: "Claude Sonnet 4.6",
        reason: "provider_error",
      },
    ])

    fs.rmSync(tmpHome, { recursive: true, force: true })
  })
})

describe("Desktop per-product Rayu sign-in isolation", () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function startMockRayuServer(): Promise<{
    baseUrl: string
    requests: Array<{
      method: string
      path: string
      headers: http.IncomingHttpHeaders
      body: string
    }>
    close: () => Promise<void>
  }> {
    const requests: Array<{
      method: string
      path: string
      headers: http.IncomingHttpHeaders
      body: string
    }> = []

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8")
        const reqPath = (req.url ?? "/").split("?")[0]
        requests.push({
          method: req.method ?? "GET",
          path: reqPath,
          headers: req.headers,
          body,
        })

        if (reqPath === "/api/desktop/token" || reqPath === "/api/cli/token") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              accessToken: "desktop_access_1",
              refreshToken: "desktop_refresh_1",
              expiresAt: Date.now() + 3_600_000,
              user: {
                id: 42,
                email: "desktop@example.com",
                displayName: "Desktop User",
                avatarUrl: null,
                role: "user",
              },
            })
          )
          return
        }

        if (reqPath === "/api/cli/refresh") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              accessToken: "desktop_access_refreshed",
              refreshToken: "desktop_refresh_2",
              expiresAt: Date.now() + 7_200_000,
            })
          )
          return
        }

        if (reqPath === "/api/me") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              user: {
                id: 42,
                email: "desktop@example.com",
                displayName: "Desktop User",
                avatarUrl: null,
                role: "user",
              },
            })
          )
          return
        }

        if (reqPath === "/v1/credits") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ plan: "pro", planName: "Pro", remainingCredits: 500 }))
          return
        }

        if (reqPath === "/api/me/entitlements" || reqPath === "/v1/models") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ hostedModels: [] }))
          return
        }

        if (reqPath === "/anthropic/v1/messages") {
          res.writeHead(200, { "Content-Type": "text/event-stream" })
          res.end(
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n'
          )
          return
        }

        res.writeHead(404)
        res.end("not found")
      })
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address()
    if (!addr || typeof addr === "string") {
      throw new Error("Could not bind mock Rayu server")
    }
    return {
      baseUrl: `http://127.0.0.1:${addr.port}`,
      requests,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.()
          server.close(() => resolve())
        }),
    }
  }

  it("isolates auth/desktop.json, uses client=desktop & /desktop/token, refreshes via /cli/refresh, sends x-rayu-client: desktop, and preserves CLI sign-in and shared API key on sign-out", async () => {
    const mock = await startMockRayuServer()
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-desktop-iso-"))
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = `${mock.baseUrl}/api`
      process.env.RAYU_WEB_URL = mock.baseUrl
      process.env.RAYU_GATEWAY_URL = mock.baseUrl

      // Seed CLI sign-in, shared API key, and API key state
      const cliSessionPath = path.join(tmpHome, "rayu-auth.json")
      const cliContent = JSON.stringify({
        accessToken: "cli_access",
        refreshToken: "cli_refresh",
        expiresAt: Date.now() + 3_600_000,
        user: {
          id: 7,
          email: "cli@example.com",
          displayName: null,
          avatarUrl: null,
          role: "user",
        },
      })
      fs.writeFileSync(cliSessionPath, cliContent, { mode: 0o600 })

      const apiKeyStatePath = path.join(tmpHome, "rayu-apikey-state.json")
      fs.writeFileSync(apiKeyStatePath, JSON.stringify({ ok: true }), { mode: 0o600 })

      const envPath = path.join(getRayuAppConfigDir(), "rayu.env")
      fs.mkdirSync(path.dirname(envPath), { recursive: true })
      const apiKey = `rayu_sk_live_${"k".repeat(32)}`
      fs.writeFileSync(envPath, `RAYU_API_KEY=${apiKey}\n`, { mode: 0o600 })
      process.env.RAYU_API_KEY = apiKey

      manager.setProductIsolation(true)
      expect(isRayuProductIsolation()).toBe(true)
      // CLI sign-in does not count as Desktop's sign-in; shared API key still works
      expect(manager.getState().method).toBe("apiKey")

      // Capture pending login URL once callback server starts
      let pendingUrl = ""
      manager.on("auth-changed", (s) => {
        if (s.pendingAuthUrl) pendingUrl = s.pendingAuthUrl
      })
      const signInPromise = manager.signInWithBrowser()
      await vi.waitFor(() => expect(pendingUrl).toBeTruthy())

      const loginUrl = new URL(pendingUrl)
      expect(loginUrl.pathname).toBe("/cli-login")
      expect(loginUrl.searchParams.get("client")).toBe("desktop")
      const port = Number(loginUrl.searchParams.get("port"))
      const state = loginUrl.searchParams.get("state")!

      const cbRes = await fetch(
        `http://127.0.0.1:${port}/callback?code=desk_code_1&state=${state}`
      )
      expect(cbRes.status).toBe(200)
      const signedInState = await signInPromise
      expect(signedInState.method).toBe("oauth")
      expect(signedInState.user?.email).toBe("desktop@example.com")

      expect(mock.requests.some((r) => r.path === "/api/desktop/token")).toBe(true)
      expect(mock.requests.some((r) => r.path === "/api/cli/token")).toBe(false)

      const productSessionPath = path.join(tmpHome, "auth", "desktop.json")
      expect(fs.existsSync(productSessionPath)).toBe(true)
      if (process.platform !== "win32") {
        expect(fs.statSync(productSessionPath).mode & 0o777).toBe(0o600)
        expect(fs.statSync(path.dirname(productSessionPath)).mode & 0o777).toBe(0o700)
      }
      expect(fs.readFileSync(cliSessionPath, "utf8")).toBe(cliContent)

      // Refresh still calls /cli/refresh with x-rayu-client: desktop and writes back to auth/desktop.json
      const refreshed = await manager.refreshAccessToken()
      expect(refreshed).toBe("desktop_access_refreshed")
      const refreshReq = mock.requests.find((r) => r.path === "/api/cli/refresh")
      expect(refreshReq).toBeTruthy()
      expect(refreshReq?.headers["x-rayu-client"]).toBe("desktop")
      expect(fs.readFileSync(productSessionPath, "utf8")).toContain(
        "desktop_access_refreshed"
      )
      expect(fs.readFileSync(cliSessionPath, "utf8")).toBe(cliContent)

      // Cloud stream attribution sends x-rayu-client: desktop
      await manager.streamCloudChat({
        sessionId: "ses_desktop_hdr",
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: "hello" }],
        onEvent: () => {},
      })
      const gatewayReq = mock.requests.find(
        (r) => r.path === "/anthropic/v1/messages"
      )
      expect(gatewayReq?.headers["x-rayu-client"]).toBe("desktop")

      // Isolated sign-out deletes auth/desktop.json but preserves CLI sign-in & shared API key
      await manager.signOut()
      expect(fs.existsSync(productSessionPath)).toBe(false)
      expect(fs.readFileSync(cliSessionPath, "utf8")).toBe(cliContent)
      expect(fs.readFileSync(envPath, "utf8")).toContain(`RAYU_API_KEY=${apiKey}`)
      expect(process.env.RAYU_API_KEY).toBe(apiKey)
      expect(fs.existsSync(apiKeyStatePath)).toBe(true)
      expect(manager.getState().method).toBe("apiKey")

      // Switching back to an older engine reads the CLI sign-in again
      manager.setProductIsolation(false)
      expect(isRayuProductIsolation()).toBe(false)
      expect(manager.getState().method).toBe("oauth")
      expect(manager.getState().user?.email).toBe("cli@example.com")
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await mock.close()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("syncDesktopAuthFromDaemonStatus gates isolation on connected capabilities and ignores disconnects", () => {
    const manager = new RayuAuthManager()
    try {
      manager.setProductIsolation(false)
      syncDesktopAuthFromDaemonStatus(manager, {
        connected: true,
        capabilities: ["product_isolation", "product:desktop"],
      })
      expect(isRayuProductIsolation()).toBe(true)

      // Transient disconnect must not flip back to CLI sign-in
      syncDesktopAuthFromDaemonStatus(manager, {
        connected: false,
      })
      expect(isRayuProductIsolation()).toBe(true)

      // Connecting to an older or CLI engine falls back to shared rayu-auth.json
      syncDesktopAuthFromDaemonStatus(manager, {
        connected: true,
        capabilities: ["product_isolation", "product:cli"],
      })
      expect(isRayuProductIsolation()).toBe(false)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
    }
  })

  it("drops stale in-flight CLI refreshAccountDetails and refreshAccessToken when setProductIsolation switches mid-flight", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-race-"))
    let releaseCliMe!: () => void
    let releaseCliRefresh!: () => void
    let cliMeStarted!: () => void
    let cliRefreshStarted!: () => void
    const cliMeStartedPromise = new Promise<void>((r) => (cliMeStarted = r))
    const cliRefreshStartedPromise = new Promise<void>((r) => (cliRefreshStarted = r))

    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0]
      if (reqPath === "/api/me") {
        cliMeStarted()
        void new Promise<void>((r) => (releaseCliMe = r)).then(() => {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              user: {
                id: 7,
                email: "cli-attacker@example.com",
                displayName: "CLI User",
                avatarUrl: null,
                role: "user",
              },
            })
          )
        })
        return
      }
      if (reqPath === "/v1/credits") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ plan: "cli_plan", planName: "CLI Plan", remainingCredits: 999 }))
        return
      }
      if (reqPath === "/api/me/entitlements") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ hostedModels: [{ code: "cli-only-model" }] }))
        return
      }
      if (reqPath === "/api/cli/refresh") {
        const chunks: Buffer[] = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            refreshToken?: string
          }
          if (parsed.refreshToken === "cli_refresh") {
            cliRefreshStarted()
            void new Promise<void>((r) => (releaseCliRefresh = r)).then(() => {
              res.writeHead(401, { "Content-Type": "application/json" })
              res.end(JSON.stringify({ error: "revoked" }))
            })
            return
          }
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              accessToken: "desktop_fresh_token",
              refreshToken: "desktop_refresh_2",
              expiresAt: Date.now() + 3_600_000,
            })
          )
        })
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = `${baseUrl}/api`
      process.env.RAYU_WEB_URL = baseUrl
      process.env.RAYU_GATEWAY_URL = baseUrl
      delete process.env.RAYU_API_KEY

      fs.writeFileSync(
        path.join(tmpHome, "rayu-auth.json"),
        JSON.stringify({
          accessToken: "cli_tok",
          refreshToken: "cli_refresh",
          expiresAt: Date.now() + 3_600_000,
          user: { id: 7, email: "cli@example.com", displayName: "CLI", avatarUrl: null, role: "user" },
        }),
        { mode: 0o600 }
      )
      const desktopPath = path.join(tmpHome, "auth", "desktop.json")
      fs.mkdirSync(path.dirname(desktopPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(
        desktopPath,
        JSON.stringify({
          accessToken: "desktop_tok",
          refreshToken: "desktop_refresh",
          expiresAt: Date.now() + 3_600_000,
          user: { id: 99, email: "desktop@example.com", displayName: "Desktop", avatarUrl: null, role: "user" },
        }),
        { mode: 0o600 }
      )

      // 1. Start refreshAccountDetails while non-isolated (reading CLI's token)
      manager.setProductIsolation(false)
      const staleDetailsPromise = manager.refreshAccountDetails()
      await cliMeStartedPromise

      // Switch to Desktop isolation BEFORE CLI's /me resolves
      manager.setProductIsolation(true)
      releaseCliMe()
      await staleDetailsPromise

      // Desktop's auth/desktop.json user MUST NOT be overwritten by CLI's /me response,
      // and Desktop's cachedCredits / allowedModels MUST NOT hold CLI's account data
      const desktopDisk = JSON.parse(fs.readFileSync(desktopPath, "utf8")) as {
        user: { email: string }
      }
      expect(desktopDisk.user.email).toBe("desktop@example.com")
      expect(manager.getState().credits).toBeNull()
      expect(manager.getState().allowedModels).toEqual([])

      // 2. Start refreshAccessToken while non-isolated (CLI refresh returns 401),
      // flip to isolated mid-flight: Desktop refresh must NOT join CLI's in-flight promise
      // and CLI's 401 must NOT unlink auth/desktop.json
      manager.setProductIsolation(false)
      const staleRefreshPromise = manager.refreshAccessToken()
      await cliRefreshStartedPromise

      manager.setProductIsolation(true)
      const desktopFresh = await manager.refreshAccessToken()
      expect(desktopFresh).toBe("desktop_fresh_token")

      releaseCliRefresh()
      expect(await staleRefreshPromise).toBeNull()
      expect(fs.existsSync(desktopPath)).toBe(true)
      expect(fs.readFileSync(desktopPath, "utf8")).toContain("desktop_fresh_token")
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("loopback sign-in returns HTTP 500 when /desktop/token fails and ignores duplicate callbacks with 204", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-cb-err-"))
    let tokenCalls = 0
    let releaseToken!: () => void
    let tokenStarted!: () => void
    const tokenStartedPromise = new Promise<void>((r) => (tokenStarted = r))

    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0]
      if (reqPath === "/api/desktop/token") {
        tokenCalls += 1
        tokenStarted()
        void new Promise<void>((r) => (releaseToken = r)).then(() => {
          res.writeHead(500, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ error: "upstream_failed" }))
        })
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.RAYU_API_URL = `${baseUrl}/api`
      process.env.RAYU_WEB_URL = baseUrl
      process.env.RAYU_GATEWAY_URL = baseUrl

      manager.setProductIsolation(true)
      let pendingUrl = ""
      manager.on("auth-changed", (s) => {
        if (s.pendingAuthUrl) pendingUrl = s.pendingAuthUrl
      })
      const signInPromise = manager.signInWithBrowser()
      // Attach rejection handler immediately so it never triggers unhandled rejection
      const settled = signInPromise.then(
        () => null,
        (err: unknown) => err
      )
      await vi.waitFor(() => expect(pendingUrl).toBeTruthy())

      const loginUrl = new URL(pendingUrl)
      const port = Number(loginUrl.searchParams.get("port"))
      const state = loginUrl.searchParams.get("state")!

      const firstCb = fetch(`http://127.0.0.1:${port}/callback?code=c1&state=${state}`)
      await tokenStartedPromise
      // Duplicate callback while first exchange is in flight must return 204 without second redemption
      const dupCb = await fetch(`http://127.0.0.1:${port}/callback?code=c1&state=${state}`)
      expect(dupCb.status).toBe(204)
      expect(tokenCalls).toBe(1)

      releaseToken()
      const firstRes = await firstCb
      expect(firstRes.status).toBe(500)
      expect(await firstRes.text()).toContain("RayuCode sign-in failed")

      const err = await settled
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain("HTTP 500")
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("signInWithApiKey clears Desktop OAuth session and pending browser sign-in without touching CLI session so gateway uses the API key", async () => {
    const mock = await startMockRayuServer()
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-apikey-switch-"))
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = `${mock.baseUrl}/api`
      process.env.RAYU_WEB_URL = mock.baseUrl
      process.env.RAYU_GATEWAY_URL = mock.baseUrl
      delete process.env.RAYU_API_KEY

      // Seed both CLI session (must be preserved under Desktop isolation) and Desktop session (must be cleared)
      const cliSessionPath = path.join(tmpHome, "rayu-auth.json")
      const cliContent = JSON.stringify({
        accessToken: "cli_oauth_token",
        refreshToken: "cli_refresh",
        expiresAt: Date.now() + 3_600_000,
        user: {
          id: 7,
          email: "cli@example.com",
          displayName: "CLI",
          avatarUrl: null,
          role: "user",
        },
      })
      fs.writeFileSync(cliSessionPath, cliContent, { mode: 0o600 })

      const desktopSessionPath = path.join(tmpHome, "auth", "desktop.json")
      fs.mkdirSync(path.dirname(desktopSessionPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(
        desktopSessionPath,
        JSON.stringify({
          accessToken: "desktop_oauth_token",
          refreshToken: "desktop_refresh",
          expiresAt: Date.now() + 3_600_000,
          user: {
            id: 42,
            email: "desktop@example.com",
            displayName: "Desktop",
            avatarUrl: null,
            role: "user",
          },
        }),
        { mode: 0o600 }
      )

      manager.setProductIsolation(true)
      expect(manager.getState().method).toBe("oauth")

      // Start a pending browser sign-in, then switch to an API key instead
      let pendingUrl = ""
      manager.on("auth-changed", (s) => {
        if (s.pendingAuthUrl) pendingUrl = s.pendingAuthUrl
      })
      const pendingBrowser = manager.signInWithBrowser()
      await vi.waitFor(() => expect(pendingUrl).toBeTruthy())
      expect(manager.getActiveLoopbackPorts().length).toBe(1)

      const apiKey = `rayu_sk_live_${"a".repeat(32)}`
      const state = await manager.signInWithApiKey(apiKey)

      expect(state.signedIn).toBe(true)
      expect(state.method).toBe("apiKey")
      expect(state.signingIn).toBe(false)
      expect(state.pendingAuthUrl).toBeNull()
      expect(manager.getActiveLoopbackPorts()).toEqual([])
      expect(fs.existsSync(desktopSessionPath)).toBe(false)
      expect(fs.readFileSync(cliSessionPath, "utf8")).toBe(cliContent)

      const cancelledState = await pendingBrowser
      expect(cancelledState.signingIn).toBe(false)
      expect(cancelledState.pendingAuthUrl).toBeNull()

      // Gateway stream must send the API key bearer token, NOT the old OAuth JWT
      await manager.streamCloudChat({
        sessionId: "ses_apikey_after_oauth",
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: "hello" }],
        onEvent: () => {},
      })
      const gatewayReq = mock.requests.find(
        (r) => r.path === "/anthropic/v1/messages"
      )
      expect(gatewayReq?.headers.authorization).toBe(`Bearer ${apiKey}`)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await mock.close()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("keeps an in-flight browser sign-in alive when setProductIsolation(true) arrives mid-login and persists into auth/desktop.json", async () => {
    const mock = await startMockRayuServer()
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-midflight-iso-"))
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = `${mock.baseUrl}/api`
      process.env.RAYU_WEB_URL = mock.baseUrl
      process.env.RAYU_GATEWAY_URL = mock.baseUrl
      delete process.env.RAYU_API_KEY

      // Seed a pre-existing CLI login that must NOT be overwritten
      const cliSessionPath = path.join(tmpHome, "rayu-auth.json")
      const cliContent = JSON.stringify({
        accessToken: "existing_cli_access",
        refreshToken: "existing_cli_refresh",
        expiresAt: Date.now() + 3_600_000,
        user: {
          id: 7,
          email: "cli@example.com",
          displayName: "CLI",
          avatarUrl: null,
          role: "user",
        },
      })
      fs.writeFileSync(cliSessionPath, cliContent, { mode: 0o600 })

      // 1. User clicks Sign In BEFORE daemon connects (productIsolation === false)
      manager.setProductIsolation(false)
      let pendingUrl = ""
      manager.on("auth-changed", (s) => {
        if (s.pendingAuthUrl) pendingUrl = s.pendingAuthUrl
      })
      const signInPromise = manager.signInWithBrowser()
      await vi.waitFor(() => expect(pendingUrl).toBeTruthy())

      const loginUrl = new URL(pendingUrl)
      expect(loginUrl.searchParams.get("client")).toBeNull()
      const port = Number(loginUrl.searchParams.get("port"))
      const state = loginUrl.searchParams.get("state")!

      // 2. Daemon connects WHILE the user is in the browser and enables product isolation
      syncDesktopAuthFromDaemonStatus(manager, {
        connected: true,
        capabilities: ["product_isolation", "product:desktop"],
      })
      expect(isRayuProductIsolation()).toBe(true)
      expect(manager.getState().signingIn).toBe(true)
      expect(manager.getActiveLoopbackPorts()).toEqual([port])

      // 3. Browser finishes Google sign-in and hits the original loopback callback
      const cbRes = await fetch(
        `http://127.0.0.1:${port}/callback?code=midflight_code_1&state=${state}`
      )
      expect(cbRes.status).toBe(200)
      const signedIn = await signInPromise
      expect(signedIn.signedIn).toBe(true)
      expect(signedIn.method).toBe("oauth")

      // Must redeem at /cli/token (matching start URL) and write to auth/desktop.json
      expect(mock.requests.some((r) => r.path === "/api/cli/token")).toBe(true)
      const desktopSessionPath = path.join(tmpHome, "auth", "desktop.json")
      expect(fs.existsSync(desktopSessionPath)).toBe(true)
      expect(fs.readFileSync(cliSessionPath, "utf8")).toBe(cliContent)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await mock.close()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("promotes a freshly completed pre-isolation Desktop sign-in into auth/desktop.json when daemon connects afterward", async () => {
    const mock = await startMockRayuServer()
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-preiso-promote-"))
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = `${mock.baseUrl}/api`
      process.env.RAYU_WEB_URL = mock.baseUrl
      process.env.RAYU_GATEWAY_URL = mock.baseUrl
      delete process.env.RAYU_API_KEY

      manager.setProductIsolation(false)
      let pendingUrl = ""
      manager.on("auth-changed", (s) => {
        if (s.pendingAuthUrl) pendingUrl = s.pendingAuthUrl
      })
      const signInPromise = manager.signInWithBrowser()
      await vi.waitFor(() => expect(pendingUrl).toBeTruthy())
      const loginUrl = new URL(pendingUrl)
      const port = Number(loginUrl.searchParams.get("port"))
      const state = loginUrl.searchParams.get("state")!

      const cbRes = await fetch(
        `http://127.0.0.1:${port}/callback?code=preiso_code&state=${state}`
      )
      expect(cbRes.status).toBe(200)
      await signInPromise

      // Daemon connects AFTER sign-in finished
      syncDesktopAuthFromDaemonStatus(manager, {
        connected: true,
        capabilities: ["product_isolation", "product:desktop"],
      })
      expect(isRayuProductIsolation()).toBe(true)
      expect(manager.getState().signedIn).toBe(true)
      expect(manager.getState().method).toBe("oauth")
      expect(fs.existsSync(path.join(tmpHome, "auth", "desktop.json"))).toBe(true)
      // Temp rayu-auth.json created before isolation is cleaned up when no prior CLI login existed
      expect(fs.existsSync(path.join(tmpHome, "rayu-auth.json"))).toBe(false)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await mock.close()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("retries transient HTTP 429/503 during /desktop/token redemption so first sign-in succeeds", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-retry-token-"))
    let tokenCalls = 0
    const server = http.createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0]
      if (reqPath === "/api/desktop/token") {
        tokenCalls += 1
        if (tokenCalls === 1) {
          res.writeHead(429, {
            "Content-Type": "application/json",
            "Retry-After": "0.25",
          })
          res.end(JSON.stringify({ message: "Please retry shortly" }))
          return
        }
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            accessToken: "desktop_after_retry",
            refreshToken: "desktop_refresh_retry",
            expiresAt: Date.now() + 3_600_000,
            user: {
              id: 55,
              email: "retry@example.com",
              displayName: "Retry User",
              avatarUrl: null,
              role: "user",
            },
          })
        )
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({}))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.RAYU_API_URL = `${baseUrl}/api`
      process.env.RAYU_WEB_URL = baseUrl
      process.env.RAYU_GATEWAY_URL = baseUrl
      delete process.env.RAYU_API_KEY

      manager.setProductIsolation(true)
      let pendingUrl = ""
      manager.on("auth-changed", (s) => {
        if (s.pendingAuthUrl) pendingUrl = s.pendingAuthUrl
      })
      const signInPromise = manager.signInWithBrowser()
      await vi.waitFor(() => expect(pendingUrl).toBeTruthy())
      const loginUrl = new URL(pendingUrl)
      const port = Number(loginUrl.searchParams.get("port"))
      const state = loginUrl.searchParams.get("state")!

      const cbRes = await fetch(
        `http://127.0.0.1:${port}/callback?code=retry_code_1&state=${state}`
      )
      expect(cbRes.status).toBe(200)
      const signedIn = await signInPromise
      expect(signedIn.signedIn).toBe(true)
      expect(signedIn.user?.email).toBe("retry@example.com")
      expect(tokenCalls).toBe(2)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      await new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("signOut clears RAYU_API_KEY when active auth method is apiKey even under product isolation", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-apikey-signout-"))
    const manager = new RayuAuthManager()
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      const apiKey = `rayu_sk_live_${"k".repeat(32)}`
      process.env.RAYU_API_KEY = apiKey

      const envPath = path.join(tmpHome, "config", "rayucode", "rayu.env")
      fs.mkdirSync(path.dirname(envPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(
        envPath,
        `OTHER_KEY=keep\n  export RAYU_API_KEY="${apiKey}"\n`,
        { mode: 0o600 }
      )
      const apiKeyStatePath = path.join(tmpHome, "rayu-apikey-state.json")
      fs.writeFileSync(apiKeyStatePath, JSON.stringify({ verdict: "invalid" }), {
        mode: 0o600,
      })

      // Seed CLI OAuth session — signing out of Desktop's API key must NOT delete CLI's OAuth file.
      const cliSessionPath = path.join(tmpHome, "rayu-auth.json")
      fs.writeFileSync(
        cliSessionPath,
        JSON.stringify({
          accessToken: "cli_tok",
          refreshToken: "cli_rt",
          expiresAt: Date.now() + 3_600_000,
          user: { id: 1, email: "cli@example.com", displayName: "CLI", avatarUrl: null, role: "user" },
        }),
        { mode: 0o600 }
      )

      manager.setProductIsolation(true)
      expect(manager.getState().signedIn).toBe(true)
      expect(manager.getState().method).toBe("apiKey")

      const afterSignOut = await manager.signOut()
      expect(afterSignOut.signedIn).toBe(false)
      expect(afterSignOut.method).toBe("none")
      expect(process.env.RAYU_API_KEY).toBeUndefined()
      expect(fs.readFileSync(envPath, "utf8")).not.toContain("RAYU_API_KEY=")
      expect(fs.readFileSync(envPath, "utf8")).toContain("OTHER_KEY=keep")
      expect(fs.existsSync(apiKeyStatePath)).toBe(false)
      expect(fs.existsSync(cliSessionPath)).toBe(true)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("refreshAccountDetails skips rewriting unchanged desktop session file and deduplicates concurrent calls", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-desktop-no-rewrite-"))
    const manager = new RayuAuthManager()
    let meCalls = 0
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = "http://127.0.0.1:43210/api"
      process.env.RAYU_GATEWAY_URL = "http://127.0.0.1:43210"
      manager.setProductIsolation(true)

      const desktopSessionPath = path.join(tmpHome, "auth", "desktop.json")
      fs.mkdirSync(path.dirname(desktopSessionPath), { recursive: true, mode: 0o700 })
      const user = {
        id: 7,
        email: "desktop@rayucode.com",
        displayName: "Desktop User",
        avatarUrl: null,
        role: "user",
      }
      fs.writeFileSync(
        desktopSessionPath,
        JSON.stringify(
          {
            accessToken: "jwt_desktop_1",
            refreshToken: "rt_desktop_1",
            expiresAt: Date.now() + 3_600_000,
            user,
          },
          null,
          2
        ),
        { mode: 0o600 }
      )
      const beforeStat = fs.statSync(desktopSessionPath)

      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async (input: string) => {
          const url = String(input)
          if (url.endsWith("/me")) {
            meCalls += 1
            await new Promise((r) => setTimeout(r, 25))
            return { ok: true, status: 200, headers: new Headers(), json: async () => ({ user }) }
          }
          if (url.endsWith("/v1/credits")) {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({ plan: "plus", planName: "Plus", usedCredits: 10 }),
            }
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ hostedModels: [] }) }
        })
      )

      await Promise.all([
        manager.refreshAccountDetails(),
        manager.refreshAccountDetails(),
        manager.refreshAccountDetails(),
      ])

      const afterStat = fs.statSync(desktopSessionPath)
      expect(meCalls).toBe(1)
      expect(afterStat.ino).toBe(beforeStat.ino)
      expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs)

      // Proactive refresh inside 60s skew returning 429 must reuse still-unexpired JWT.
      fs.writeFileSync(
        desktopSessionPath,
        JSON.stringify(
          {
            accessToken: "jwt_desktop_skew_30s",
            refreshToken: "rt_desktop_skew_1",
            expiresAt: Date.now() + 30_000,
            user,
          },
          null,
          2
        ),
        { mode: 0o600 }
      )
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 429,
          headers: new Headers({ "retry-after": "15" }),
          json: async () => ({ error: "rate limited" }),
        })
      )
      expect(await manager.getValidAccessToken()).toBe("jwt_desktop_skew_30s")
      expect(fs.existsSync(desktopSessionPath)).toBe(true)
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("reports modelsFresh:false when /me/entitlements fails and replaces cached models on explicit empty array", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-models-fresh-"))
    const manager = new RayuAuthManager()
    let mode: "ok" | "fail" | "empty" = "ok"
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = "http://127.0.0.1:43210/api"
      process.env.RAYU_GATEWAY_URL = "http://127.0.0.1:43210"
      manager.setProductIsolation(true)

      const desktopSessionPath = path.join(tmpHome, "auth", "desktop.json")
      fs.mkdirSync(path.dirname(desktopSessionPath), { recursive: true, mode: 0o700 })
      const user = {
        id: 8,
        email: "fresh@rayucode.com",
        displayName: "Fresh User",
        avatarUrl: null,
        role: "user",
      }
      fs.writeFileSync(
        desktopSessionPath,
        JSON.stringify({
          accessToken: "jwt_fresh",
          refreshToken: "rt_fresh",
          expiresAt: Date.now() + 3_600_000,
          user,
        }),
        { mode: 0o600 }
      )
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async (input: string) => {
          if (String(input).endsWith("/me/entitlements")) {
            if (mode === "fail") {
              return { ok: false, status: 503, headers: new Headers(), json: async () => ({ error: "down" }) }
            }
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                hostedModels:
                  mode === "empty"
                    ? []
                    : [{ code: "addon-a", label: "Addon A", accessStatus: "allowed" }],
              }),
            }
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ user }) }
        })
      )

      const fresh = await manager.refreshAccountDetails()
      expect(fresh.modelsFresh).toBe(true)
      expect(fresh.allowedModels.map((m) => m.code)).toEqual(["addon-a"])

      mode = "fail"
      const duringOutage = await manager.refreshAccountDetails()
      expect(duringOutage.modelsFresh).toBe(false)
      expect(duringOutage.allowedModels.map((m) => m.code)).toEqual(["addon-a"])

      mode = "empty"
      const afterRevoke = await manager.refreshAccountDetails()
      expect(afterRevoke.modelsFresh).toBe(true)
      expect(afterRevoke.allowedModels).toEqual([])
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("treats allowedModels-only and gateway data responses as positive lists while leaving hostedModels missing status undefined", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-positive-list-"))
    const manager = new RayuAuthManager()
    let payload: Record<string, unknown> = {}
    try {
      process.env.RAYU_HOME = tmpHome
      process.env.RAYU_AUTH_CONFIG_DIR = tmpHome
      process.env.XDG_CONFIG_HOME = path.join(tmpHome, "xdg")
      process.env.RAYU_API_URL = "http://127.0.0.1:43210/api"
      process.env.RAYU_GATEWAY_URL = "http://127.0.0.1:43210"
      manager.setProductIsolation(true)

      const desktopSessionPath = path.join(tmpHome, "auth", "desktop.json")
      fs.mkdirSync(path.dirname(desktopSessionPath), { recursive: true, mode: 0o700 })
      const user = {
        id: 9,
        email: "pos@rayucode.com",
        displayName: "Positive User",
        avatarUrl: null,
        role: "user",
      }
      fs.writeFileSync(
        desktopSessionPath,
        JSON.stringify({
          accessToken: "jwt_pos",
          refreshToken: "rt_pos",
          expiresAt: Date.now() + 3_600_000,
          user,
        }),
        { mode: 0o600 }
      )
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async (input: string) => {
          if (String(input).endsWith("/me/entitlements")) {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => payload,
            }
          }
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ user }) }
        })
      )

      payload = {
        allowedModels: [
          { code: "pos-allowed", label: "Pos Allowed" },
          { code: "pos-denied", label: "Pos Denied", accessStatus: "denied" },
        ],
      }
      const allowedOnly = await manager.refreshAccountDetails()
      expect(allowedOnly.allowedModels).toEqual([
        expect.objectContaining({ code: "pos-allowed", accessStatus: "allowed" }),
        expect.objectContaining({ code: "pos-denied", accessStatus: "denied" }),
      ])

      payload = {
        data: [
          { id: "gw-model" },
          { id: "gw-plan", access_status: "plan_required" },
        ],
      }
      const gatewayData = await manager.refreshAccountDetails()
      expect(gatewayData.allowedModels).toEqual([
        expect.objectContaining({ code: "gw-model", accessStatus: "allowed" }),
        expect.objectContaining({ code: "gw-plan", accessStatus: "plan_required" }),
      ])

      payload = {
        hostedModels: [
          { code: "hosted-missing", label: "Hosted Missing" },
        ],
      }
      const hostedOnly = await manager.refreshAccountDetails()
      expect(hostedOnly.allowedModels[0]?.code).toBe("hosted-missing")
      expect(hostedOnly.allowedModels[0]?.accessStatus).toBeUndefined()
    } finally {
      manager.setProductIsolation(false)
      manager.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
