import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

import { RayuAgentsManager } from "./electron/agents-bridge"
import {
  RayuAuthManager,
  syncDesktopAuthFromDaemonStatus,
  type CloudChatMessage,
  type RayuAuthState,
} from "./electron/auth-bridge"
import { RayuDaemonClient } from "./electron/daemon-client"
import {
  AgentsDeleteProfileSchema,
  AgentsSetRoleModelSchema,
  AgentsSetSubagentModelSchema,
  AgentsSetSubagentEffortSchema,
  AgentsUpsertProfileSchema,
  TelegramConnectBotTokenSchema,
  TelegramDisconnectSchema,
  TelegramResolveApprovalSchema,
  TelegramSelectSessionSchema,
  TelegramSetRemoteUninstallSchema,
  TelegramStartHostedSchema,
} from "./electron/ipc-schemas"
import { RayuTelegramManager } from "./electron/telegram-bridge"

const MAX_DEV_BODY_BYTES = 2 * 1024 * 1024
const ALLOWED_DEV_HOSTS = new Set(["localhost:5173", "127.0.0.1:5173"])
const ALLOWED_DEV_ORIGINS = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
])

function isAllowedDevBridgeRequest(req: IncomingMessage): string | null {
  const host = (req.headers.host ?? "").trim().toLowerCase()
  if (!ALLOWED_DEV_HOSTS.has(host)) {
    return "Untrusted Host header"
  }
  const fetchSite = String(req.headers["sec-fetch-site"] ?? "")
    .trim()
    .toLowerCase()
  if (fetchSite && fetchSite !== "same-origin") {
    return "Cross-site request blocked"
  }
  const origin = String(req.headers.origin ?? "").trim().toLowerCase()
  if (origin && !ALLOWED_DEV_ORIGINS.has(origin)) {
    return "Untrusted Origin header"
  }
  if (req.method === "POST") {
    const contentLength = Number.parseInt(
      String(req.headers["content-length"] ?? "0"),
      10
    )
    const contentType = String(req.headers["content-type"] ?? "")
      .trim()
      .toLowerCase()
    if (
      (Number.isFinite(contentLength) && contentLength > 0) ||
      Boolean(contentType)
    ) {
      if (!contentType.startsWith("application/json")) {
        return "POST requests to dev bridge require application/json"
      }
    }
  }
  return null
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length
      if (totalBytes > MAX_DEV_BODY_BYTES) {
        reject(new Error("Request body exceeds 2 MiB limit"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim()
        resolve((raw ? JSON.parse(raw) : {}) as T)
      } catch (err) {
        reject(err)
      }
    })
    req.on("error", reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader("Content-Type", "application/json; charset=utf-8")
  res.end(JSON.stringify(payload))
}

/**
 * Dev-only Node middleware bridging `/__rayu_dev/*` to the exact same
 * `RayuAuthManager` used by Electron Main so Rayu Cloud sign-in, API key
 * verification, callback paste, and live SSE streaming work seamlessly in
 * BOTH Electron (`pnpm dev:electron`) and Vite dev (`http://localhost:5173`).
 */
function rayuDevAuthPlugin(): Plugin {
  return {
    name: "rayu-dev-auth-bridge",
    apply: "serve",
    configureServer(server) {
      const authManager = new RayuAuthManager()
      const daemonClient = new RayuDaemonClient()
      daemonClient.on("status", (status) => {
        syncDesktopAuthFromDaemonStatus(authManager, status)
      })
      const workspaceDir = import.meta.dirname
      const telegramManager = new RayuTelegramManager(
        daemonClient,
        () => workspaceDir
      )
      const agentsManager = new RayuAgentsManager(
        daemonClient,
        () => workspaceDir
      )
      const sseClients = new Set<ServerResponse>()

      authManager.on("auth-changed", (state: RayuAuthState) => {
        const frame = `data: ${JSON.stringify(state)}\n\n`
        for (const client of sseClients) {
          try {
            client.write(frame)
          } catch {
            sseClients.delete(client)
          }
        }
      })

      server.httpServer?.once("close", () => {
        authManager.dispose()
        daemonClient.dispose()
        for (const client of sseClients) {
          try {
            client.end()
          } catch {
            // ignore
          }
        }
        sseClients.clear()
      })

      server.middlewares.use(async (req, res, next) => {
        const urlPath = (req.url ?? "").split("?")[0]
        if (!urlPath.startsWith("/__rayu_dev/")) {
          next()
          return
        }

        const rejectedReason = isAllowedDevBridgeRequest(req)
        if (rejectedReason) {
          sendJson(res, 403, { error: rejectedReason })
          return
        }

        try {
          if (req.method === "GET" && urlPath === "/__rayu_dev/auth/state") {
            sendJson(res, 200, authManager.getState())
            return
          }

          if (req.method === "GET" && urlPath === "/__rayu_dev/auth/events") {
            res.statusCode = 200
            res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
            res.setHeader("Cache-Control", "no-cache")
            res.setHeader("Connection", "keep-alive")
            res.write(`data: ${JSON.stringify(authManager.getState())}\n\n`)
            sseClients.add(res)
            req.on("close", () => {
              sseClients.delete(res)
            })
            return
          }

          if (req.method === "POST" && urlPath === "/__rayu_dev/auth/refresh") {
            const state = await authManager.refreshAccountDetails()
            sendJson(res, 200, state)
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/auth/sign-in-browser"
          ) {
            const state = await authManager.signInWithBrowser()
            sendJson(res, 200, state)
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/auth/cancel-sign-in"
          ) {
            const state = authManager.cancelBrowserSignIn()
            sendJson(res, 200, state)
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/auth/sign-in-apikey"
          ) {
            const body = await readJsonBody<{ apiKey?: string }>(req)
            const state = await authManager.signInWithApiKey(body.apiKey ?? "")
            sendJson(res, 200, state)
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/auth/complete-callback"
          ) {
            const body = await readJsonBody<{ callbackUrl?: string }>(req)
            const state = await authManager.completeManualCallback(
              body.callbackUrl ?? ""
            )
            sendJson(res, 200, state)
            return
          }

          if (req.method === "POST" && urlPath === "/__rayu_dev/auth/sign-out") {
            const state = await authManager.signOut()
            sendJson(res, 200, state)
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/cloud/stream-chat"
          ) {
            const body = await readJsonBody<{
              sessionId: string
              model: string
              reasoningEffort?: string
              messages: CloudChatMessage[]
            }>(req)
            res.statusCode = 200
            res.setHeader("Content-Type", "text/event-stream; charset=utf-8")
            res.setHeader("Cache-Control", "no-cache")
            res.setHeader("Connection", "keep-alive")
            try {
              await authManager.streamCloudChat({
                sessionId: body.sessionId,
                model: body.model,
                reasoningEffort: body.reasoningEffort,
                messages: body.messages,
                workspaceDir: path.resolve(import.meta.dirname, ".."),
                onEvent: (frame) => {
                  res.write(`data: ${JSON.stringify(frame)}\n\n`)
                },
              })
            } catch (err) {
              res.write(
                `data: ${JSON.stringify({
                  ev: "turn_stopped",
                  session_id: body.sessionId,
                  reason: "failure",
                  message:
                    err instanceof Error
                      ? err.message
                      : "Rayu Cloud stream failed",
                })}\n\n`
              )
            }
            res.end()
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/cloud/cancel-stream"
          ) {
            const body = await readJsonBody<{ sessionId?: string }>(req)
            if (body.sessionId) authManager.cancelStream(body.sessionId)
            sendJson(res, 200, { ok: true })
            return
          }

          if (req.method === "GET" && urlPath === "/__rayu_dev/daemon/status") {
            sendJson(res, 200, await daemonClient.getOrProbeStatus(workspaceDir))
            return
          }

          if (req.method === "POST" && urlPath === "/__rayu_dev/daemon/launch") {
            sendJson(res, 200, await daemonClient.launchOrRetry(workspaceDir))
            return
          }

          if (req.method === "GET" && urlPath === "/__rayu_dev/telegram/state") {
            sendJson(res, 200, await telegramManager.getState())
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/telegram/start-hosted"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = TelegramStartHostedSchema.parse(raw ?? {})
            sendJson(
              res,
              200,
              await telegramManager.startHosted(Boolean(parsed.replaceExisting))
            )
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/telegram/connect-bot-token"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = TelegramConnectBotTokenSchema.parse(raw)
            sendJson(res, 200, await telegramManager.connectBotToken(parsed))
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/telegram/disconnect"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = TelegramDisconnectSchema.parse(raw ?? {})
            sendJson(
              res,
              200,
              await telegramManager.disconnect(Boolean(parsed.localOnly))
            )
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/telegram/resolve-approval"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = TelegramResolveApprovalSchema.parse(raw)
            sendJson(
              res,
              200,
              await telegramManager.resolveApproval(
                parsed.approvalId,
                parsed.decision
              )
            )
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/telegram/set-remote-uninstall"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = TelegramSetRemoteUninstallSchema.parse(raw)
            sendJson(
              res,
              200,
              await telegramManager.setRemoteUninstall(parsed.enabled)
            )
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/telegram/select-session"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = TelegramSelectSessionSchema.parse(raw)
            sendJson(
              res,
              200,
              await telegramManager.selectSession(parsed.sessionId)
            )
            return
          }

          if (req.method === "POST" && urlPath === "/__rayu_dev/telegram/ping") {
            sendJson(res, 200, await telegramManager.sendTestPing())
            return
          }

          if (req.method === "GET" && urlPath === "/__rayu_dev/agents/state") {
            const urlObj = new URL(req.url ?? "", "http://localhost")
            const sessionId = urlObj.searchParams.get("sessionId") ?? undefined
            sendJson(res, 200, await agentsManager.getState(sessionId))
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/agents/set-role-model"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = AgentsSetRoleModelSchema.parse(raw)
            sendJson(res, 200, await agentsManager.setRoleModel(parsed))
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/agents/set-subagent-model"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = AgentsSetSubagentModelSchema.parse(raw)
            sendJson(res, 200, await agentsManager.setSubagentModel(parsed))
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/agents/set-subagent-effort"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = AgentsSetSubagentEffortSchema.parse(raw)
            sendJson(res, 200, await agentsManager.setSubagentEffort(parsed))
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/agents/upsert-profile"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = AgentsUpsertProfileSchema.parse(raw)
            sendJson(res, 200, await agentsManager.upsertProfile(parsed))
            return
          }

          if (
            req.method === "POST" &&
            urlPath === "/__rayu_dev/agents/delete-profile"
          ) {
            const raw = await readJsonBody<unknown>(req)
            const parsed = AgentsDeleteProfileSchema.parse(raw)
            sendJson(res, 200, await agentsManager.deleteProfile(parsed))
            return
          }

          sendJson(res, 404, { error: "Unknown dev bridge route" })
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Dev bridge error",
          })
        }
      })
    },
  }
}

/**
 * Strip `'unsafe-inline'` from `script-src` in the production `dist/index.html`
 * bundle while keeping Vite's dev-only React Refresh preamble functional in
 * `vite serve`.
 */
function stripUnsafeInlineScriptCspPlugin(): Plugin {
  return {
    name: "rayu-strict-prod-csp",
    apply: "build",
    transformIndexHtml(html) {
      return html.replace(
        "script-src 'self' 'unsafe-inline';",
        "script-src 'self';"
      )
    },
  }
}

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    rayuDevAuthPlugin(),
    stripUnsafeInlineScriptCspPlugin(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    sourcemap: Boolean(process.env.RAYU_SOURCEMAP),
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-markdown",
              test: /node_modules[\\/](?:unified|remark-|rehype-|micromark|mdast-|unist-|vfile|hast-|bail|trough|property-information|comma-separated-tokens|space-separated-tokens|zwitch|decode-named-character-reference|character-entities)/,
              priority: 25,
            },
            {
              name: "vendor-radix",
              test: /node_modules[\\/](?:@radix-ui|radix-ui|@floating-ui)[\\/]/,
              priority: 20,
            },
            {
              name: "vendor-state",
              test: /node_modules[\\/](?:@tanstack|zustand|zod)[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
})
