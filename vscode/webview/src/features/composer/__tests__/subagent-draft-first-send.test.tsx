import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetAllLiveTraces } from "@/features/chat";
import * as rpcClient from "@/lib/rpc-client";
import { handleMockRpcCall } from "@/lib/mock-vscode-bridge";
import { createQueryClient, useAppStore } from "@/lib";

import { HomePage, SessionComposer } from "../index";

const WORKDIR = "/workspace/rayucode-v2";
const DRAFT_KEY_ALPHA = JSON.stringify(["draft-alpha", null, WORKDIR]);

function seedDraftState(draftId = "draft-alpha") {
  useAppStore.setState({
    surface: "editorPanel",
    route: "home",
    activeRoute: "home",
    activeSessionId: null,
    activeSessionTitle: null,
    activeProjectPath: WORKDIR,
    activeDraft: {
      draftId,
      workingDir: WORKDIR,
      workspaceId: null,
      createdAt: 1,
    },
    composerDrafts: {},
    draftSubagentModels: {},
    sessionPrefsBySession: {},
    pendingSessionPrefsBySession: {},
    isStreamActive: false,
    workspaces: [
      { name: "rayucode-v2", path: WORKDIR, branch: "main", isPrimary: true },
    ],
  } as never);
}

function renderWithClient(
  ui: React.ReactElement,
  client = createQueryClient(),
) {
  const utils = render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
  return { ...utils, client };
}

describe("VS Code subagent draft staging and first-send pipeline", () => {
  let sessionRule: string | null;
  let globalRule: string;
  let createCount: number;
  let order: string[];
  let extraRoutes: Array<Record<string, unknown>> | undefined;
  let setSubagentBehavior: (
    model: string,
    scope: string,
    sessionId?: string,
  ) =>
    | Promise<{ ok: boolean; message?: string; model?: string }>
    | { ok: boolean; message?: string; model?: string };
  let ackSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    resetAllLiveTraces();
    sessionRule = null;
    globalRule = "rayu:global-a";
    createCount = 0;
    order = [];
    extraRoutes = undefined;
    setSubagentBehavior = (model, scope) => {
      if (scope === "session") sessionRule = model;
      else globalRule = model;
      return { ok: true, model };
    };

    const original = rpcClient.callRpc;
    const callOriginal = (m: string, p?: unknown) =>
      (original as (m: string, p?: unknown) => Promise<unknown>)(m, p);
    vi.spyOn(rpcClient, "callRpc").mockImplementation(
      async (method, params) => {
        if (method === "capabilities.get") return { supported: false } as never;
        if (method === "sessions.create") {
          createCount += 1;
          const sessionId = `ses_created_${createCount}`;
          order.push(`create:${sessionId}`);
          return {
            session: {
              sessionId,
              title: `Draft chat ${createCount}`,
              workingDir:
                (params as { workingDir?: string })?.workingDir ?? WORKDIR,
            },
          } as never;
        }
        if (method === "settings.models.get") {
          const base = (await callOriginal(method, params).catch(
            () => ({}),
          )) as Record<string, unknown>;
          return {
            ...base,
            ...(extraRoutes ? { routes: extraRoutes } : {}),
            subagentModel: sessionRule ?? globalRule,
          subagentSessionOverride: sessionRule,
            globalSubagentModel: globalRule,
            profiles: [
              {
                name: "reviewer",
                model: "rayu:model-b",
                description: "Reviews code",
                scope: "global",
              },
            ],
            roleOverrides: [
              {
                role: "swarm",
                label: "Subagent",
                model: sessionRule ?? globalRule,
                scope: sessionRule ? "session" : "global",
              },
            ],
          } as never;
        }
        if (method === "settings.models.refresh") {
          return { ok: true } as never;
        }
        if (method === "settings.agents.setSubagentModel") {
          const p = params as {
            model: string;
            scope?: string;
            sessionId?: string;
          };
          order.push(`subagent:${p.scope}:${p.sessionId ?? "none"}`);
          return (await setSubagentBehavior(
            p.model,
            p.scope ?? "session",
            p.sessionId,
          )) as never;
        }
        return callOriginal(method, params) as never;
      },
    );

    ackSpy = vi
      .spyOn(rpcClient, "requestHarnessAck")
      .mockImplementation(async (frame) => {
        order.push(`send:${String(frame.session_id)}`);
      }) as never;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stages This chat choices locally on Home without borrowing a stale store session or calling RPC, isolated per draft", async () => {
    seedDraftState("draft-alpha");
    useAppStore.setState({ activeSessionId: "ses_stale_previous_chat" });
    const setRpcSpy = vi.spyOn(rpcClient, "callRpc");

    renderWithClient(<HomePage />);
    fireEvent.click(await screen.findByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));

    expect(
      screen.getByTestId("subagent-scope-session").getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(await screen.findByTestId("subagent-choose-model"));
    fireEvent.click(await screen.findByTestId("subagent-persona-reviewer"));

    await waitFor(() => {
      expect(useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA]).toBe(
        "reviewer",
      );
    });
    expect(
      setRpcSpy.mock.calls.filter(
        ([m]) => m === "settings.agents.setSubagentModel",
      ),
    ).toHaveLength(0);
    expect(
      setRpcSpy.mock.calls.filter(([m]) => m === "sessions.create"),
    ).toHaveLength(0);
    expect(globalRule).toBe("rayu:global-a");

    // A different draft target key keeps an independent staged rule
    useAppStore.setState({
      activeDraft: {
        draftId: "draft-beta",
        workingDir: WORKDIR,
        workspaceId: null,
        createdAt: 2,
      },
    });
    expect(
      useAppStore.getState().draftSubagentModels[
        JSON.stringify(["draft-beta", null, WORKDIR])
      ],
    ).toBeUndefined();
    expect(useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA]).toBe(
      "reviewer",
    );
  });

  it("isolates retargeted drafts and clears pending selections on discard", () => {
    seedDraftState();
    const store = useAppStore.getState();
    store.setDraftSubagentModel(DRAFT_KEY_ALPHA, "rayu:model-b");
    const draft = store.openNewChatDraft({ workingDir: "/another-project" });
    expect(draft.draftId).toBe("draft-alpha");
    const target = JSON.stringify([draft.draftId, draft.workspaceId, draft.workingDir]);
    expect(useAppStore.getState().draftSubagentModels[target]).toBeUndefined();
    store.clearActiveDraft();
    expect(useAppStore.getState().draftSubagentModels).toEqual({});
  });

  it("applies the staged draft rule to the new session after create and before the first prompt (P2)", async () => {
    seedDraftState("draft-alpha");
    useAppStore
      .getState()
      .setDraftSubagentModel(DRAFT_KEY_ALPHA, "rayu:model-b");
    const onSessionCreated = vi.fn();

    renderWithClient(<HomePage onSessionCreated={onSessionCreated} />);
    fireEvent.change(screen.getByTestId("composer-textarea"), {
      target: { value: "First task for protected subagents" },
    });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      expect(onSessionCreated).toHaveBeenCalledTimes(1);
    });

    expect(createCount).toBe(1);
    expect(order).toEqual([
      "create:ses_created_1",
      "subagent:session:ses_created_1",
      "send:ses_created_1",
    ]);
    expect(sessionRule).toBe("rayu:model-b");
    expect(globalRule).toBe("rayu:global-a");
    expect(
      useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA],
    ).toBeUndefined();
    expect(ackSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves created session and prompt on apply failure, and Retry reuses the session without double send (P4)", async () => {
    seedDraftState("draft-alpha");
    useAppStore
      .getState()
      .setDraftSubagentModel(DRAFT_KEY_ALPHA, "rayu:model-b");
    let failApply = true;
    setSubagentBehavior = (model) => {
      if (failApply) return { ok: false, message: "Subagent model rejected" };
      sessionRule = model;
      return { ok: true, model };
    };

    renderWithClient(<HomePage />);
    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Keep my prompt intact" } });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      expect(textarea.value).toBe("Keep my prompt intact");
    });
    expect(createCount).toBe(1);
    expect(ackSpy).not.toHaveBeenCalled();
    expect(useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA]).toBe(
      "rayu:model-b",
    );

    failApply = false;
    fireEvent.click(screen.getByTestId("composer-submit-btn"));
    await waitFor(() => {
      expect(ackSpy).toHaveBeenCalledTimes(1);
    });
    expect(createCount).toBe(1);
    expect(sessionRule).toBe("rayu:model-b");
    expect(order.filter((e) => e.startsWith("send:"))).toHaveLength(1);
  });

  it("recovers an ambiguous subagent apply timeout via readback without resending or duplicating sessions", async () => {
    seedDraftState("draft-alpha");
    useAppStore
      .getState()
      .setDraftSubagentModel(DRAFT_KEY_ALPHA, "rayu:model-b");
    setSubagentBehavior = async (model) => {
      // Daemon committed the write, but the transport reply timed out.
      sessionRule = model;
      throw new Error("Timed out waiting for engine response");
    };

    renderWithClient(<HomePage />);
    fireEvent.change(screen.getByTestId("composer-textarea"), {
      target: { value: "Survive ambiguous timeout" },
    });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      expect(ackSpy).toHaveBeenCalledTimes(1);
    });
    expect(createCount).toBe(1);
    expect(sessionRule).toBe("rayu:model-b");
    expect(
      useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA],
    ).toBeUndefined();
    expect(order.filter((e) => e.startsWith("send:"))).toEqual([
      "send:ses_created_1",
    ]);
  });

  it("blocks an unavailable staged subagent model before sending and keeps the draft choice and prompt (P8)", async () => {
    seedDraftState("draft-alpha");
    useAppStore
      .getState()
      .setDraftSubagentModel(DRAFT_KEY_ALPHA, "rayu:locked-b");
    extraRoutes = [
      {
        id: "rayu:locked-b",
        model: "locked-b",
        modelSpec: "rayu:locked-b",
        available: false,
        accessStatus: "denied",
      },
    ];

    renderWithClient(<HomePage />);
    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "Do not send with locked subagent" },
    });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      expect(textarea.value).toBe("Do not send with locked subagent");
    });
    expect(ackSpy).not.toHaveBeenCalled();
    expect(order.some((e) => e.startsWith("subagent:"))).toBe(false);
    expect(useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA]).toBe(
      "rayu:locked-b",
    );
  });

  it("isolates the development bridge's chat choices from other chats and Home", async () => {
    const get = (sessionId?: string) => handleMockRpcCall("settings.models.get", {sessionId});
    const set = (model: string, sessionId?: string) => handleMockRpcCall("settings.agents.setSubagentModel", {model, sessionId, scope:"session"});
    const initial = await get();
    await set("inherit", "chat-a");
    expect((await get("chat-b")).subagentModel).toBeNull();
    expect((await get()).subagentModel).toBeNull();
    expect((await get("chat-a")).subagentSessionOverride).toBe("inherit");
    await expect(set("inherit")).rejects.toThrow(/session/i);
    await set("default", "chat-a");
    expect((await get("chat-a")).subagentSessionOverride).toBeNull();
    expect((await get()).globalSubagentModel).toBe(initial.globalSubagentModel);
  });

  it("keeps a loading workspace draft out of Home staging and routes live session scope to the visible chat only", async () => {
    seedDraftState("draft-alpha");
    useAppStore.setState({ activeSessionId: null });
    const rpcSpy = vi.spyOn(rpcClient, "callRpc");

    const first = renderWithClient(
      <SessionComposer mode="workspace" sessionId={null} />,
    );
    // Unresolved workspace identity must not read or overwrite the Home draft staging key
    expect(
      useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA],
    ).toBeUndefined();
    first.unmount();

    renderWithClient(
      <SessionComposer mode="workspace" sessionId="ses_live_b" />,
    );
    fireEvent.click(await screen.findByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));
    fireEvent.click(await screen.findByTestId("subagent-choose-model"));
    fireEvent.click(await screen.findByTestId("subagent-persona-reviewer"));

    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith("settings.agents.setSubagentModel", {
        model: "reviewer",
        scope: "session",
        sessionId: "ses_live_b",
      });
    });
    expect(
      useAppStore.getState().draftSubagentModels[DRAFT_KEY_ALPHA],
    ).toBeUndefined();
  });
});
