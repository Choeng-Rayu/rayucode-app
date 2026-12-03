import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createHarnessStreamTracker,
  mapHarnessFrameToLiveEvents,
  useAppStore,
} from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

import { ModelAccessModal } from "../components/ModelAccessModal";

describe("VS Code ModelAccessModal & runtime governance error handling", () => {
  beforeEach(() => {
    useAppStore.setState({
      modelAccessPrompt: null,
      activeSessionId: "ses_vscode_gov_1",
    });
    vi.restoreAllMocks();
  });

  it("emits model-access-blocked for model_permission_required without plan-upgrade copy", () => {
    const tracker = createHarnessStreamTracker();
    tracker.turnActive = true;
    const events = mapHarnessFrameToLiveEvents(
      {
        ev: "error",
        session_id: "ses_vscode_gov_1",
        code: "internal",
        detail_code: "model_permission_required",
        model_code: "deepseek-4.1-flash-1017-special",
        message:
          'You don\'t have permission to use model "deepseek-4.1-flash-1017-special". Please request access from the RayuCode team.',
      },
      tracker,
    );
    const blocked = events.find((e) => e.type === "model-access-blocked");
    expect(blocked).toMatchObject({
      type: "model-access-blocked",
      code: "model_permission_required",
      modelCode: "deepseek-4.1-flash-1017-special",
    });
  });

  it("requires both consent checkboxes for prompt-recorded uncensored model and accepts in-app", async () => {
    const callRpcSpy = vi
      .spyOn(rpcClient, "callRpc")
      .mockImplementation((async (method: string) => {
        if (method === "settings.account.getModelAccessDetail") {
          return {
            model: {
              id: 3,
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
              version: 3,
              summary: "Sole user responsibility.",
              content: "Full terms content.",
              recordingDisclosure: "Prompts recorded for 90 days.",
              requiresAdminApproval: true,
              requiresIdentityVerification: true,
              requiresPolicyAcceptance: true,
              recordPrompts: true,
              promptRetentionDays: 90,
            },
          };
        }
        if (method === "settings.account.acceptModelPolicy") {
          return {
            model: { id: 3, code: "uncensored-pro", label: "Uncensored Pro" },
            accessStatus: "allowed",
            effectiveAccess: true,
            hasActiveGrant: true,
          };
        }
        return { ok: true };
      }) as typeof rpcClient.callRpc);

    useAppStore.getState().openModelAccessPrompt({
      modelCode: "uncensored-pro",
      modelLabel: "Uncensored Pro",
      accessStatus: "policy_acceptance_required",
      recordPrompts: true,
    });

    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ModelAccessModal />
      </QueryClientProvider>,
    );

    const acceptBtn = (await screen.findByTestId(
      "model-access-accept-btn",
    )) as HTMLButtonElement;
    expect(acceptBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId("model-access-agree-checkbox"));
    expect(acceptBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId("model-access-recording-checkbox"));
    expect(acceptBtn.disabled).toBe(false);

    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(callRpcSpy).toHaveBeenCalledWith(
        "settings.account.acceptModelPolicy",
        {
          modelCode: "uncensored-pro",
          acceptedPolicyVersion: 3,
          agreeToPolicy: true,
          acknowledgeRecording: true,
        },
      );
    });
    expect(useAppStore.getState().modelAccessPrompt).toBeNull();
  });
});
