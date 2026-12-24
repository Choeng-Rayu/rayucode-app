import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { useAppStore } from "@/lib/app-store"
import {
  createHarnessStreamTracker,
  mapHarnessFrameToLiveEvents,
} from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"

import { ModelAccessModal } from "../components/model-access-modal"
import { modelOptionSchema } from "../schemas"

describe("Desktop model access governance", () => {
  beforeEach(() => {
    useAppStore.setState({ modelAccessPrompt: null, activeSessionId: "ses_test_1" })
    vi.restoreAllMocks()
  })

  it("preserves all governance fields through Zod modelOptionSchema", () => {
    const parsed = modelOptionSchema.parse({
      id: "deepseek-4.1-flash-1017-special",
      label: "DeepSeek Special",
      provider: "Rayu",
      apiMethod: "rayu",
      available: false,
      accessMode: "restricted",
      accessStatus: "policy_acceptance_required",
      requestUrl:
        "https://rayucode.com/dashboard/models/request/deepseek-4.1-flash-1017-special",
      requiresPolicy: true,
      policyVersion: 2,
      policyTitle: "Uncensored Model Terms",
    })
    expect(parsed.accessMode).toBe("restricted")
    expect(parsed.accessStatus).toBe("policy_acceptance_required")
    expect(parsed.policyVersion).toBe(2)
    expect(parsed.policyTitle).toBe("Uncensored Model Terms")
    expect(parsed.requestUrl).toContain("deepseek-4.1-flash-1017-special")
  })

  it("emits model-access-blocked on structured and legacy governance error frames", () => {
    const tracker = createHarnessStreamTracker()
    tracker.turnActive = true
    const events = mapHarnessFrameToLiveEvents(
      {
        ev: "error",
        session_id: "ses_gov_1",
        code: "internal",
        detail_code: "model_policy_acceptance_required",
        model_code: "uncensored-pro",
        request_url: "https://rayucode.com/dashboard/models/request/uncensored-pro",
        message: "Accept active usage policy before using model 'uncensored-pro'.",
      },
      tracker
    )
    const blocked = events.find((e) => e.type === "model-access-blocked")
    expect(blocked).toMatchObject({
      type: "model-access-blocked",
      code: "model_policy_acceptance_required",
      modelCode: "uncensored-pro",
      requestUrl: "https://rayucode.com/dashboard/models/request/uncensored-pro",
    })
  })

  it("gates in-app terms acceptance on policy agreement checkbox and unlocks model on submit", async () => {
    vi.spyOn(ipcClient.auth, "getModelAccessDetail").mockResolvedValue({
      model: {
        id: 7,
        code: "uncensored-pro",
        label: "Uncensored Pro",
        accessMode: "restricted",
        requestable: true,
      },
      accessStatus: "policy_acceptance_required",
      effectiveAccess: false,
      hasActiveGrant: true,
      policy: {
        id: 1,
        slug: "uncensored-model-default",
        title: "Uncensored Model Terms",
        riskLevel: "uncensored",
        version: 2,
        summary: "Use strictly at your own responsibility.",
        content: "Full terms body.",
        requiresAdminApproval: true,
        requiresIdentityVerification: true,
        requiresPolicyAcceptance: true,
      },
    })
    const acceptSpy = vi
      .spyOn(ipcClient.auth, "acceptModelPolicy")
      .mockResolvedValue({
        model: { id: 7, code: "uncensored-pro", label: "Uncensored Pro" },
        accessStatus: "allowed",
        effectiveAccess: true,
        hasActiveGrant: true,
      })
    vi.spyOn(ipcClient.auth, "refresh").mockResolvedValue({
      signedIn: true,
      method: "oauth",
      signingIn: false,
      pendingAuthUrl: null,
      user: null,
      credits: null,
      allowedModels: [],
      apiBase: "https://api.rayucode.com",
      webBase: "https://rayucode.com",
      gatewayBase: "https://gateway.rayucode.com",
      error: null,
    })
    vi.spyOn(ipcClient.models, "refresh").mockResolvedValue([])
    const setModelSpy = vi
      .spyOn(ipcClient.harness, "setModel")
      .mockResolvedValue({ ok: true })

    useAppStore.getState().openModelAccessPrompt({
      modelCode: "uncensored-pro",
      modelLabel: "Uncensored Pro",
      accessStatus: "policy_acceptance_required",
    })

    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <ModelAccessModal />
      </QueryClientProvider>
    )

    const acceptBtn = (await screen.findByTestId(
      "model-access-accept-btn"
    )) as HTMLButtonElement
    expect(acceptBtn.disabled).toBe(true)
    expect(
      screen.queryByTestId("model-access-recording-checkbox")
    ).toBeNull()

    fireEvent.click(screen.getByTestId("model-access-agree-checkbox"))
    expect(acceptBtn.disabled).toBe(false)

    fireEvent.click(acceptBtn)

    await waitFor(() => {
      expect(acceptSpy).toHaveBeenCalledWith({
        modelCode: "uncensored-pro",
        acceptedPolicyVersion: 2,
        agreeToPolicy: true,
      })
    })
    expect(setModelSpy).toHaveBeenCalledWith("ses_test_1", "uncensored-pro")
    expect(useAppStore.getState().modelAccessPrompt).toBeNull()
  })
})

describe("Desktop model catalog refresh & cloud governance reconciliation", () => {
  const originalRayu = () => (window as unknown as { rayu?: unknown }).rayu
  let savedRayu: unknown

  beforeEach(async () => {
    savedRayu = originalRayu()
    ;(window as unknown as { rayu?: unknown }).rayu = undefined
    await ipcClient.auth.signOut()
    useAppStore.setState({ modelAccessPrompt: null, activeSessionId: null })
    vi.restoreAllMocks()
  })

  afterEach(() => {
    ;(window as unknown as { rayu?: unknown }).rayu = savedRayu
  })

  function makeAuthState(
    overrides: Partial<{
      signedIn: boolean
      userId: number
      email: string
      modelsFresh: boolean
      allowedModels: Array<Record<string, unknown>>
    }> = {}
  ) {
    const signedIn = overrides.signedIn ?? true
    return {
      signedIn,
      method: signedIn ? ("oauth" as const) : ("none" as const),
      signingIn: false,
      pendingAuthUrl: null,
      user: signedIn
        ? {
            id: overrides.userId ?? 1,
            email: overrides.email ?? "buyer@rayu.ai",
            displayName: "Buyer",
            avatarUrl: null,
            role: "user",
          }
        : null,
      credits: null,
      allowedModels: overrides.allowedModels ?? [],
      ...(overrides.modelsFresh !== undefined
        ? { modelsFresh: overrides.modelsFresh }
        : {}),
      apiBase: "https://api.rayucode.com",
      webBase: "https://rayucode.com",
      gatewayBase: "https://gateway.rayucode.com",
      error: null,
    }
  }

  function makeRoute(
    model: string,
    overrides: Partial<{
      available: boolean
      detail: string
      access_status: string
      access_mode: string
      requires_policy: boolean
      policy_version: number
      policy_title: string
      request_url: string
    }> = {}
  ) {
    const hasAccess =
      overrides.access_status !== undefined ||
      overrides.access_mode !== undefined ||
      overrides.requires_policy !== undefined ||
      overrides.policy_version !== undefined ||
      overrides.policy_title !== undefined ||
      overrides.request_url !== undefined
    return {
      model,
      provider: "rayu",
      api_method: "rayu",
      available: overrides.available ?? true,
      ...(overrides.detail !== undefined ? { detail: overrides.detail } : {}),
      ...(hasAccess
        ? {
            access: {
              ...(overrides.access_mode ? { access_mode: overrides.access_mode } : {}),
              ...(overrides.access_status ? { access_status: overrides.access_status } : {}),
              ...(overrides.requires_policy !== undefined
                ? { requires_policy: overrides.requires_policy }
                : {}),
              ...(overrides.policy_version !== undefined
                ? { policy_version: overrides.policy_version }
                : {}),
              ...(overrides.policy_title ? { policy_title: overrides.policy_title } : {}),
              ...(overrides.request_url ? { request_url: overrides.request_url } : {}),
            },
          }
        : {}),
    }
  }

  function setRayuBridge(config: {
    auth: Record<string, unknown>
    daemon?: Record<string, unknown>
    harness?: Record<string, unknown>
  }) {
    ;(window as unknown as { rayu?: unknown }).rayu = {
      auth: config.auth,
      daemon: config.daemon ?? {
        getStatus: vi.fn().mockResolvedValue({ connected: true, mode: "live" }),
      },
      ...(config.harness ? { harness: config.harness } : {}),
    }
  }

  it("reconciles authoritative governance, handles plan_required->allowed, guards missing rows, preserves independent disabled states, and ignores stale cloud snapshots", async () => {
    const staleCachedAuth = makeAuthState({
      allowedModels: [
        { code: "addon-locked", label: "Addon Locked", accessStatus: "allowed" },
        { code: "stale-hidden-model", label: "Stale Hidden", accessStatus: "allowed" },
      ],
    })
    const refreshedAuth = makeAuthState({
      modelsFresh: true,
      allowedModels: [
        { code: "addon-locked", label: "Addon Locked", accessStatus: "allowed", accessMode: "public" },
        { code: "plan-upgraded", label: "Plan Upgraded", accessStatus: "allowed", accessMode: "public" },
        { code: "downgraded-to-plan", label: "Downgraded To Plan", accessStatus: "plan_required" },
        { code: "addon-new-missing", label: "Addon New Missing", accessStatus: "allowed", contextWindow: 200000 },
        { code: "missing-plan-required", label: "Missing Plan Required", accessStatus: "plan_required" },
        { code: "missing-disabled", label: "Missing Disabled", accessStatus: "disabled" },
        { code: "missing-unknown", label: "Missing Unknown" },
        { code: "engine-stale-allowed", label: "Engine Stale Allowed", accessStatus: "denied", requestUrl: "https://rayucode.com/dashboard/models/request/engine-stale-allowed" },
        { code: "offline-allowed", label: "Offline Allowed", accessStatus: "allowed" },
        { code: "disabled-allowed", label: "Disabled Allowed", accessStatus: "allowed" },
        { code: "engine-locked-no-cloud-status", label: "Engine Locked No Cloud Status" },
      ],
    })

    const runtimeCommand = vi
      .fn()
      .mockResolvedValue({ command: "refresh_model_list", data: {}, message: "ok" })
    const getRuntimeInfo = vi.fn().mockResolvedValue({
      provider: "rayu",
      model: "rayu:claude-sonnet-4-6",
      routes: [
        makeRoute("rayu:addon-locked", {
          available: false,
          detail: "Request access",
          access_mode: "restricted",
          access_status: "request_required",
          requires_policy: true,
          policy_version: 2,
          policy_title: "Old Terms",
          request_url: "https://rayucode.com/dashboard/models/request/addon-locked",
        }),
        makeRoute("rayu:plan-upgraded", {
          available: false,
          detail: "Upgrade plan",
          access_status: "plan_required",
        }),
        makeRoute("rayu:downgraded-to-plan", {
          available: true,
          access_status: "allowed",
        }),
        makeRoute("rayu:removed-from-cloud", {
          available: true,
          access_status: "allowed",
        }),
        makeRoute("rayu:engine-stale-allowed", {
          available: true,
          access_status: "allowed",
        }),
        makeRoute("rayu:offline-allowed", {
          available: false,
          detail: "Provider maintenance",
        }),
        makeRoute("rayu:disabled-allowed", {
          available: false,
          detail: "Model disabled",
          access_status: "disabled",
        }),
        makeRoute("rayu:engine-locked-no-cloud-status", {
          available: false,
          detail: "Accept terms",
          access_mode: "restricted",
          access_status: "policy_acceptance_required",
          requires_policy: true,
        }),
      ],
    })

    setRayuBridge({
      auth: {
        getState: vi.fn().mockResolvedValue(staleCachedAuth),
        refresh: vi.fn().mockResolvedValue(refreshedAuth),
      },
      harness: { getRuntimeInfo, runtimeCommand },
    })

    // Before authoritative refresh, stale cached snapshot must NOT unlock or resurrect hidden models
    await ipcClient.auth.getState()
    const beforeRefresh = await ipcClient.models.list("sess-live-1")
    expect(beforeRefresh.find((m) => m.id === "rayu:addon-locked")?.available).toBe(false)
    expect(beforeRefresh.find((m) => m.id === "rayu:addon-locked")?.accessStatus).toBe("request_required")
    expect(beforeRefresh.find((m) => m.id === "stale-hidden-model")).toBeUndefined()

    const models = await ipcClient.models.refresh("sess-live-1")
    expect(runtimeCommand).toHaveBeenCalledWith("sess-live-1", "refresh_model_list")

    const unlocked = models.find((m) => m.id === "rayu:addon-locked")
    expect(unlocked).toMatchObject({ accessStatus: "allowed", available: true })
    expect(unlocked?.requestUrl).toBeUndefined()
    expect(unlocked?.requiresPolicy).toBeUndefined()
    expect(unlocked?.policyVersion).toBeUndefined()
    expect(unlocked?.policyTitle).toBeUndefined()
    expect(unlocked?.unavailableReason).toBeUndefined()

    expect(models.find((m) => m.id === "rayu:plan-upgraded")).toMatchObject({
      accessStatus: "allowed",
      available: true,
    })
    expect(models.find((m) => m.id === "rayu:plan-upgraded")?.unavailableReason).toBeUndefined()
    expect(models.find((m) => m.id === "rayu:downgraded-to-plan")).toMatchObject({
      accessStatus: "plan_required",
      available: false,
      recommended: false,
    })
    expect(models.find((m) => m.id === "rayu:removed-from-cloud")).toBeUndefined()

    expect(models.find((m) => m.id === "addon-new-missing")).toMatchObject({
      accessStatus: "allowed",
      available: true,
    })
    expect(models.find((m) => m.id === "missing-plan-required")).toBeUndefined()
    expect(models.find((m) => m.id === "missing-disabled")).toBeUndefined()
    expect(models.find((m) => m.id === "missing-unknown")).toBeUndefined()

    expect(models.find((m) => m.id === "rayu:engine-stale-allowed")).toMatchObject({
      accessStatus: "denied",
      available: false,
      recommended: false,
    })
    expect(models.find((m) => m.id === "rayu:offline-allowed")).toMatchObject({
      available: false,
      unavailableReason: "Provider maintenance",
    })
    expect(models.find((m) => m.id === "rayu:disabled-allowed")).toMatchObject({
      available: false,
      unavailableReason: "Model disabled",
    })
    expect(models.find((m) => m.id === "rayu:engine-locked-no-cloud-status")).toMatchObject({
      accessStatus: "policy_acceptance_required",
      available: false,
    })
  })

  it("coalesces concurrent refreshes and uses globalRuntimeCommand when daemon is live with no session", async () => {
    const auth = makeAuthState({
      allowedModels: [{ code: "addon-global", label: "Addon Global", accessStatus: "allowed" }],
    })
    const authRefresh = vi.fn().mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(auth), 20))
    )
    const globalRuntimeCommand = vi
      .fn()
      .mockResolvedValue({ command: "refresh_model_list", data: {}, message: "ok" })
    const runtimeCommand = vi.fn()

    setRayuBridge({
      auth: { getState: vi.fn().mockResolvedValue(auth), refresh: authRefresh },
      harness: { listSessions: vi.fn().mockResolvedValue([]), runtimeCommand, globalRuntimeCommand },
    })

    await ipcClient.auth.getState()
    const [first, second] = await Promise.all([
      ipcClient.models.refresh(null),
      ipcClient.models.refresh(null),
    ])

    expect(authRefresh).toHaveBeenCalledTimes(1)
    expect(globalRuntimeCommand).toHaveBeenCalledTimes(1)
    expect(globalRuntimeCommand).toHaveBeenCalledWith("refresh_model_list")
    expect(runtimeCommand).not.toHaveBeenCalled()
    expect(first.find((m) => m.id === "addon-global")?.available).not.toBe(false)
    expect(second).toEqual(first)
  })

  it("does not trust resolved auth.refresh() with modelsFresh:false, and clears stale Rayu routes on fresh empty list", async () => {
    const staleRefresh = makeAuthState({
      modelsFresh: false,
      allowedModels: [
        { code: "addon-locked", label: "Addon Locked", accessStatus: "allowed" },
        { code: "stale-hidden", label: "Stale Hidden", accessStatus: "allowed" },
      ],
    })
    const freshEmpty = makeAuthState({ modelsFresh: true, allowedModels: [] })
    const authRefresh = vi
      .fn()
      .mockResolvedValueOnce(staleRefresh)
      .mockResolvedValueOnce(freshEmpty)
    const getRuntimeInfo = vi.fn().mockResolvedValue({
      provider: "rayu",
      routes: [
        makeRoute("rayu:addon-locked", { available: false, access_status: "request_required" }),
        makeRoute("rayu:stale-allowed", { available: true, access_status: "allowed" }),
        { model: "claude-byok", provider: "anthropic", api_method: "messages", available: true },
      ],
    })

    setRayuBridge({
      auth: { getState: vi.fn().mockResolvedValue(staleRefresh), refresh: authRefresh },
      harness: { getRuntimeInfo, runtimeCommand: vi.fn().mockResolvedValue({ command: "refresh_model_list", data: {}, message: "ok" }) },
    })

    await ipcClient.auth.getState()
    const afterStaleRefresh = await ipcClient.models.refresh("sess-live-1")
    expect(afterStaleRefresh.find((m) => m.id === "rayu:addon-locked")?.available).toBe(false)
    expect(afterStaleRefresh.find((m) => m.id === "stale-hidden")).toBeUndefined()

    const afterFreshEmpty = await ipcClient.models.refresh("sess-live-1")
    expect(afterFreshEmpty.find((m) => m.id === "rayu:stale-allowed")).toBeUndefined()
    expect(afterFreshEmpty.find((m) => m.id === "rayu:addon-locked")).toBeUndefined()
  })

  it("drops stale refresh response if account signs out or switches mid-flight", async () => {
    let resolveUserARefresh!: (val: ReturnType<typeof makeAuthState>) => void
    let markRefreshStarted!: () => void
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve
    })
    const listener: { cb: ((state: ReturnType<typeof makeAuthState>) => void) | null } = {
      cb: null,
    }
    const userA = makeAuthState({
      userId: 101,
      email: "a@rayu.ai",
      allowedModels: [{ code: "user-a-model", label: "User A Model", accessStatus: "allowed" }],
    })
    const userB = makeAuthState({
      userId: 202,
      email: "b@rayu.ai",
      allowedModels: [{ code: "user-b-model", label: "User B Model", accessStatus: "allowed" }],
    })

    setRayuBridge({
      auth: {
        getState: vi.fn().mockResolvedValue(userA),
        refresh: vi.fn().mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveUserARefresh = resolve
              markRefreshStarted()
            })
        ),
        onAuthChange: vi.fn((cb: (state: ReturnType<typeof makeAuthState>) => void) => {
          listener.cb = cb
          return () => {
            listener.cb = null
          }
        }),
      },
      daemon: { getStatus: vi.fn().mockResolvedValue({ connected: false, mode: "demo" }) },
    })

    await ipcClient.auth.getState()
    const unsub = ipcClient.auth.onAuthChange(() => {})
    const staleRefreshPromise = ipcClient.models.refresh(null)
    await refreshStarted

    listener.cb?.(userB)
    resolveUserARefresh(
      makeAuthState({
        userId: 101,
        email: "a@rayu.ai",
        modelsFresh: true,
        allowedModels: [{ code: "user-a-secret-addon", label: "Secret Addon", accessStatus: "allowed" }],
      })
    )

    const result = await staleRefreshPromise
    unsub()

    expect(result.find((m) => m.id === "user-a-secret-addon")).toBeUndefined()
    expect(result.find((m) => m.id === "user-b-model")).toBeDefined()
  })

  it("clears cloud-only fallback to [] on fresh authoritative empty list and never enables non-allowed or fresh missing statuses", async () => {
    const initialCloud = makeAuthState({
      modelsFresh: true,
      allowedModels: [
        { code: "cloud-ok", label: "Cloud OK", accessStatus: "allowed" },
        { code: "cloud-plan", label: "Cloud Plan", accessStatus: "plan_required" },
        { code: "cloud-unknown", label: "Cloud Unknown", accessStatus: "beta_hold" },
        { code: "cloud-missing", label: "Cloud Missing" },
        { code: "cloud-locked", label: "Cloud Locked", accessStatus: "request_required" },
      ],
    })
    const freshEmpty = makeAuthState({ modelsFresh: true, allowedModels: [] })
    const authRefresh = vi
      .fn()
      .mockResolvedValueOnce(initialCloud)
      .mockResolvedValueOnce(freshEmpty)

    setRayuBridge({
      auth: { getState: vi.fn().mockResolvedValue(initialCloud), refresh: authRefresh },
      daemon: { getStatus: vi.fn().mockResolvedValue({ connected: false, mode: "demo" }) },
    })

    await ipcClient.auth.getState()
    const populated = await ipcClient.models.refresh(null)
    expect(populated.find((m) => m.id === "cloud-ok")?.available).toBe(true)
    expect(populated.find((m) => m.id === "cloud-plan")?.available).toBe(false)
    expect(populated.find((m) => m.id === "cloud-unknown")?.available).toBe(false)
    expect(populated.find((m) => m.id === "cloud-missing")?.available).toBe(false)
    expect(populated.find((m) => m.id === "cloud-locked")?.available).toBe(false)

    const cleared = await ipcClient.models.refresh(null)
    expect(cleared).toEqual([])
    const listedAgain = await ipcClient.models.list(null)
    expect(listedAgain).toEqual([])
  })

  it("prevents stale cached locks from overriding live affirmative or disabled routes and disables fresh unknown statuses", async () => {
    const staleCachedLocks = makeAuthState({
      modelsFresh: false,
      allowedModels: [
        { code: "live-allowed", label: "Live Allowed", accessStatus: "denied" },
        { code: "live-available", label: "Live Available", accessStatus: "request_required" },
        { code: "live-disabled", label: "Live Disabled", accessStatus: "request_required" },
        { code: "fresh-unknown-target", label: "Fresh Unknown", accessStatus: "beta_hold" },
      ],
    })
    const freshWithUnknown = makeAuthState({
      modelsFresh: true,
      allowedModels: [
        { code: "live-allowed", label: "Live Allowed", accessStatus: "allowed" },
        { code: "live-available", label: "Live Available", accessStatus: "allowed" },
        { code: "live-disabled", label: "Live Disabled", accessStatus: "allowed" },
        { code: "fresh-unknown-target", label: "Fresh Unknown", accessStatus: "beta_hold" },
      ],
    })

    const getRuntimeInfo = vi.fn().mockResolvedValue({
      provider: "rayu",
      routes: [
        makeRoute("rayu:live-allowed", { available: true, access_status: "allowed" }),
        makeRoute("rayu:live-available", { available: true }),
        makeRoute("rayu:live-disabled", { available: false, access_status: "disabled", detail: "Model disabled" }),
        makeRoute("rayu:fresh-unknown-target", { available: true, access_status: "allowed" }),
      ],
    })

    setRayuBridge({
      auth: {
        getState: vi.fn().mockResolvedValue(staleCachedLocks),
        refresh: vi.fn().mockResolvedValue(freshWithUnknown),
      },
      harness: {
        getRuntimeInfo,
        runtimeCommand: vi.fn().mockResolvedValue({ command: "refresh_model_list", data: {}, message: "ok" }),
      },
    })

    await ipcClient.auth.getState()
    const whileStale = await ipcClient.models.list("sess-live-1")
    const liveAllowed = whileStale.find((m) => m.id === "rayu:live-allowed")
    expect(liveAllowed?.accessStatus).toBe("allowed")
    expect(liveAllowed?.available).not.toBe(false)
    expect(whileStale.find((m) => m.id === "rayu:live-available")?.available).not.toBe(false)
    expect(whileStale.find((m) => m.id === "rayu:live-disabled")).toMatchObject({
      accessStatus: "disabled",
      available: false,
      unavailableReason: "Model disabled",
    })
    expect(whileStale.find((m) => m.id === "rayu:fresh-unknown-target")?.available).not.toBe(false)

    const afterFresh = await ipcClient.models.refresh("sess-live-1")
    expect(afterFresh.find((m) => m.id === "rayu:fresh-unknown-target")).toMatchObject({
      accessStatus: "beta_hold",
      available: false,
      recommended: false,
    })
    expect(afterFresh.find((m) => m.id === "rayu:live-disabled")).toMatchObject({
      available: false,
      unavailableReason: "Model disabled",
    })
  })
})
