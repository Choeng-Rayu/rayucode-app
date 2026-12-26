import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetAllLiveTraces } from "@/features/chat";
import * as rpcClient from "@/lib/rpc-client";
import {
  handleMockRpcCall,
  __resetMockV116StateForTest,
} from "@/lib/mock-vscode-bridge";
import { createQueryClient, useAppStore } from "@/lib";

import { useSubmitComposer } from "../hooks/useSubmitComposer";

const WORKDIR = "/workspace/rayucode-v2";
const DRAFT_KEY = JSON.stringify(["draft-effort", null, WORKDIR]);

function Probe({
  onReady,
}: {
  onReady: (submit: ReturnType<typeof useSubmitComposer>) => void;
}) {
  const submit = useSubmitComposer();
  React.useEffect(() => onReady(submit), [onReady, submit]);
  return null;
}

describe("VS Code subagent effort staging and first-send", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetAllLiveTraces();
    __resetMockV116StateForTest();
    useAppStore.setState({
      surface: "editorPanel",
      route: "home",
      activeRoute: "home",
      activeSessionId: null,
      activeSessionTitle: null,
      activeProjectPath: WORKDIR,
      activeDraft: {
        draftId: "draft-effort",
        workingDir: WORKDIR,
        workspaceId: null,
        createdAt: 1,
      },
      composerDrafts: {},
      draftSubagentModels: {},
      draftSubagentEfforts: {},
      sessionPrefsBySession: {},
      pendingSessionPrefsBySession: {},
      isStreamActive: false,
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps staged effort independent of staged model and validates keys/tokens", () => {
    const store = useAppStore.getState();
    store.setDraftSubagentModel(DRAFT_KEY, "rayu:model-a");
    store.setDraftSubagentEffort(DRAFT_KEY, " high ");

    expect(useAppStore.getState().draftSubagentEfforts[DRAFT_KEY]).toBe("high");
    expect(useAppStore.getState().draftSubagentModels[DRAFT_KEY]).toBe(
      "rayu:model-a",
    );

    useAppStore.getState().setDraftSubagentEffort(DRAFT_KEY, "two words");
    expect(useAppStore.getState().draftSubagentEfforts[DRAFT_KEY]).toBe("high");
    useAppStore.getState().setDraftSubagentEffort("", "low");
    expect(useAppStore.getState().draftSubagentEfforts[""]).toBeUndefined();

    useAppStore.getState().clearDraftSubagentModel(DRAFT_KEY);
    expect(useAppStore.getState().draftSubagentEfforts[DRAFT_KEY]).toBe("high");
    expect(useAppStore.getState().draftSubagentModels[DRAFT_KEY]).toBeUndefined();

    useAppStore.getState().clearActiveDraft();
    expect(useAppStore.getState().draftSubagentEfforts).toEqual({});
  });

  it("mock bridge updates session/global subagent effort and 'default' clears only effort", async () => {
    const before = await handleMockRpcCall("settings.models.get", {
      sessionId: "ses_eff_1",
    });
    const sessionSet = await handleMockRpcCall(
      "settings.agents.setSubagentEffort",
      { effort: "high", scope: "session", sessionId: "ses_eff_1" },
    );
    expect(sessionSet.ok).toBe(true);

    const afterSession = await handleMockRpcCall("settings.models.get", {
      sessionId: "ses_eff_1",
    });
    expect(afterSession.subagentEffort).toBe("high");
    expect(afterSession.subagentModel).toBe(before.subagentModel);

    await handleMockRpcCall("settings.agents.setSubagentEffort", {
      effort: "low",
      scope: "global",
    });
    const afterGlobal = await handleMockRpcCall("settings.models.get", {
      sessionId: "ses_eff_1",
    });
    expect(afterGlobal.globalSubagentEffort).toBe("low");
    expect(afterGlobal.subagentEffort).toBe("high");
    expect(afterGlobal.subagentModel).toBe(before.subagentModel);

    await handleMockRpcCall("settings.agents.setSubagentEffort", {
      effort: "default",
      scope: "session",
      sessionId: "ses_eff_1",
    });
    const afterClear = await handleMockRpcCall("settings.models.get", {
      sessionId: "ses_eff_1",
    });
    expect(afterClear.subagentEffort).toBeNull();
    expect(afterClear.globalSubagentEffort).toBe("low");
    expect(afterClear.subagentModel).toBe(before.subagentModel);
  });

  it("applies staged effort on first send before prompt, retries without duplicate session creation, and preserves main effort", async () => {
    let sessionEffort: string | null = null;
    const order: string[] = [];
    let createCount = 0;
    let failEffortOnce = true;

    const original = rpcClient.callRpc;
    vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "sessions.create") {
        createCount += 1;
        order.push(`create:${createCount}`);
        return {
          session: {
            sessionId: "ses_effort_created",
            title: "Effort draft",
            workingDir: WORKDIR,
          },
        } as never;
      }
      if (method === "settings.models.get") {
        return {
          defaultModel: "rayu:model-a",
          subagentModel: "rayu:model-a",
          subagentSessionOverride: null,
          subagentEffort: sessionEffort,
          subagentSessionEffort: sessionEffort,
          supportsSubagentEffort: true,
          roleOverrides: [],
          routes: [],
        } as never;
      }
      if (method === "settings.agents.setSubagentEffort") {
        const p = params as { effort: string };
        order.push(`effort:${p.effort}`);
        if (failEffortOnce) {
          failEffortOnce = false;
          throw new Error("transient effort write timeout");
        }
        sessionEffort = p.effort;
        return { ok: true, effort: sessionEffort } as never;
      }
      return (original as (m: string, p?: unknown) => Promise<unknown>)(
        method,
        params,
      ) as never;
    });
    const ackSpy = vi
      .spyOn(rpcClient, "requestHarnessAck")
      .mockImplementation(async () => {
        order.push("send");
      });

    useAppStore.getState().setDraftSubagentEffort(DRAFT_KEY, "xhigh");
    let submitFn!: ReturnType<typeof useSubmitComposer>;
    const client = createQueryClient();
    render(
      <QueryClientProvider client={client}>
        <Probe
          onReady={(fn) => {
            submitFn = fn;
          }}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(submitFn).toBeDefined());

    const payload = {
      prompt: "hello",
      project: WORKDIR,
      checkout: WORKDIR,
      modelId: "rayu:model-a",
      modelLabel: "Model A",
      permissionMode: "default" as const,
      effort: "low" as const,
      subagentDraftKey: DRAFT_KEY,
    };
    await expect(
      submitFn(payload, { fromDraft: true }),
    ).rejects.toThrow(/transient effort write timeout/);
    expect(order).not.toContain("send");
    expect(useAppStore.getState().draftSubagentEfforts[DRAFT_KEY]).toBe("xhigh");

    // Retry confirms staged effort via readback/write without duplicating session.
    const created = await submitFn(payload, { fromDraft: true });
    expect(created?.sessionId).toBe("ses_effort_created");
    expect(createCount).toBe(1);
    expect(sessionEffort).toBe("xhigh");
    expect(order.indexOf("effort:xhigh")).toBeLessThan(order.indexOf("send"));
    expect(useAppStore.getState().draftSubagentEfforts[DRAFT_KEY]).toBeUndefined();
    expect(ackSpy.mock.calls[0]?.[0]).toMatchObject({
      session_id: "ses_effort_created",
      effort: "low",
    });
  });
});
