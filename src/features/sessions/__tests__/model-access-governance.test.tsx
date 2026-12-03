import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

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
      recordPrompts: true,
      policyVersion: 2,
      policyTitle: "Uncensored Model Terms",
    })
    expect(parsed.accessMode).toBe("restricted")
    expect(parsed.accessStatus).toBe("policy_acceptance_required")
    expect(parsed.recordPrompts).toBe(true)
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

  it("gates in-app terms acceptance on both consent checkboxes and unlocks model on submit", async () => {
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
        recordingDisclosure: "All prompts are stored for admin review.",
        requiresAdminApproval: true,
        requiresIdentityVerification: true,
        requiresPolicyAcceptance: true,
        recordPrompts: true,
        promptRetentionDays: 90,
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
      recordPrompts: true,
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

    fireEvent.click(screen.getByTestId("model-access-agree-checkbox"))
    expect(acceptBtn.disabled).toBe(true)

    fireEvent.click(screen.getByTestId("model-access-recording-checkbox"))
    expect(acceptBtn.disabled).toBe(false)

    fireEvent.click(acceptBtn)

    await waitFor(() => {
      expect(acceptSpy).toHaveBeenCalledWith({
        modelCode: "uncensored-pro",
        acceptedPolicyVersion: 2,
        agreeToPolicy: true,
        acknowledgeRecording: true,
      })
    })
    expect(setModelSpy).toHaveBeenCalledWith("ses_test_1", "uncensored-pro")
    expect(useAppStore.getState().modelAccessPrompt).toBeNull()
  })
})
