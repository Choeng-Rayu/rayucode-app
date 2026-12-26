import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetAllLiveTraces,
  useLiveTraceStore,
} from "@/features/chat";
import * as rpcClient from "@/lib/rpc-client";
import type { EffortLevel } from "@shared/vscodeProtocol";
import {
  __dispatchHostMessageForTest,
  createQueryClient,
  setMediaBaseUri,
  useAppStore,
} from "@/lib";

import {
  ActiveSelectionPill,
  EFFORT_STOPS,
  formatHarnessModelSpec,
  HomePage,
  mergeComposerInjection,
  ModelEffortPopover,
  normalizeProviderIdForLookup,
  PermissionPopover,
  SessionComposer,
  useSubmitComposer,
} from "../index";

function renderWithQuery(ui: React.ReactElement) {
  const client = createQueryClient();
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("RayuCode VS Code Home & Composer Feature (Wave 3A, Spec 01)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setMediaBaseUri("vscode-webview-resource://rayu-ext/media");
    useAppStore.setState({
      surface: "editorPanel",
      route: "home",
      activeRoute: "home",
      activeSessionId: null,
      activeSessionTitle: null,
      editorSelection: null,
      pendingComposerInjection: null,
      composerDrafts: {},
      sessionPrefsBySession: {},
      pendingSessionPrefsBySession: {},
      midTurnSendMode: "steer",
      midTurnMessagesBySession: {},
      pausedQueueSessions: {},
      activeProjectPath: "/workspace/rayucode-v2",
      workspaces: [
        {
          name: "rayucode-v2",
          path: "/workspace/rayucode-v2",
          branch: "main",
          isPrimary: true,
        },
        {
          name: "rayu-cloud-api",
          path: "/workspace/rayu-cloud-api",
          branch: "feat/kv-cache",
        },
      ],
      isStreamActive: false,
      capabilities: ["sessions", "voice", "skills"],
    });
  });

  it.each(["steer", "queue"] as const)("keeps /compact out of the %s path during streaming", async (midTurnSendMode) => {
    const original = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "capabilities.get") return { supported: false } as never;
      if (method === "workspace.compact") return { ok: false, code: "busy", message: "Session is busy." } as never;
      return original(method, params);
    });
    const sessionId = "session_busy_slash";
    useAppStore.setState({ activeSessionId: sessionId, midTurnSendMode });
    const onSubmit = vi.fn();
    renderWithQuery(<SessionComposer mode="workspace" sessionId={sessionId} isSubmitting onSubmit={onSubmit} />);
    await screen.findByRole("button", { name: "Context: 19% used" });
    const textarea = screen.getByTestId("composer-textarea");
    fireEvent.change(textarea, { target: { value: "/compact" } });
    fireEvent.keyDown(textarea, { key: "Escape" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect((await screen.findByText("Session is busy.")).textContent).toBe("Session is busy.");
    expect(rpc).toHaveBeenCalledWith("workspace.compact", { sessionId });
    expect(rpc.mock.calls.some(([method]) => method === "sessions.softInterrupt")).toBe(false);
    expect(useAppStore.getState().midTurnMessagesBySession[sessionId] ?? []).toHaveLength(0);
    expect((textarea as HTMLTextAreaElement).value).toBe("/compact");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  describe("the context of the chat", () => {
    const open = (sessionId: string) => {
      const original = rpcClient.callRpc;
      const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
        if (method === "capabilities.get") {
          const command = (name: string, dispatch: object) => ({
            name,
            description: name,
            category: "session",
            requires_session: true,
            dispatch,
          });
          return {
            supported: true,
            commands: [
              command("compact", { kind: "api_request", req: "compact" }),
              command("context", { kind: "runtime_command", command: "context" }),
              command("autocompact", { kind: "runtime_command", command: "autocompact" }),
            ],
            permission_modes: [],
            features: [],
          } as never;
        }
        if (method === "workspace.compact") return { ok: true, outcomeFollows: true } as never;
        return original(method, params);
      });
      useAppStore.setState({ activeSessionId: sessionId });
      renderWithQuery(<SessionComposer mode="workspace" sessionId={sessionId} />);
      const send = (text: string) => {
        const textarea = screen.getByTestId("composer-textarea");
        fireEvent.change(textarea, { target: { value: text } });
        fireEvent.keyDown(textarea, { key: "Escape" });
        fireEvent.keyDown(textarea, { key: "Enter" });
      };
      return { rpc, send };
    };
    const command = (sessionId: string, name: string, ...args: string[]) => [
      "sessions.runtimeCommand",
      { sessionId, command: name, args },
    ];

    it("is shown next to the input, with its details behind it", async () => {
      const { rpc } = open("session_context_1");
      const circle = await screen.findByRole("button", { name: "Context: 19% used" });
      expect(rpc.mock.calls).toContainEqual(command("session_context_1", "context", "usage"));
      expect(screen.queryByTestId("context-panel")).toBeNull();
      fireEvent.click(circle);
      expect(await screen.findByText("187k of 1M tokens")).toBeTruthy();
      expect(screen.getByText("auto-compact at 400k")).toBeTruthy();
      // The engine says "claude-sonnet-4-5".
      expect(await screen.findByText("for Claude Sonnet 4.5")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Summary of earlier chat/ }));
      expect(await screen.findByText(/keep the API schema/)).toBeTruthy();
      expect(rpc.mock.calls).toContainEqual(command("session_context_1", "context", "summary"));
    });

    it("opens with /context, and /autocompact saves a size", async () => {
      const { rpc, send } = open("session_context_2");
      await screen.findByRole("button", { name: "Context: 19% used" });
      send("/context");
      expect(await screen.findByTestId("context-panel")).toBeTruthy();
      fireEvent.keyDown(screen.getByTestId("context-panel"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("context-panel")).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByTestId("composer-textarea")),
      );

      send("/autocompact 600000");
      expect(await screen.findByText("Auto-compact at 600k of 1M tokens.")).toBeTruthy();
      expect(rpc.mock.calls).toContainEqual(command("session_context_2", "autocompact", "600000"));
    });

    it("compacts after the turn if the AI is working", async () => {
      useAppStore.setState({ isStreamActive: true });
      try {
        const { rpc, send } = open("session_context_4");
        await screen.findByRole("button", { name: "Context: 19% used" });
        send("/compact");
        expect(await screen.findByText(/compacted as soon as the AI has finished/)).toBeTruthy();
        expect(rpc.mock.calls).toContainEqual([
          "workspace.compact",
          { sessionId: "session_context_4" },
        ]);
      } finally {
        useAppStore.setState({ isStreamActive: false });
      }
    });

    it("hands over what /compact has to keep", async () => {
      const { rpc, send } = open("session_context_3");
      send("/compact keep the API schema");
      await waitFor(() =>
        expect(rpc.mock.calls).toContainEqual([
          "workspace.compact",
          { sessionId: "session_context_3", instructions: "keep the API schema" },
        ]),
      );
    });
  });

  it("uses the typed rewind request and rejects a missing or invalid index", async () => {
    const original = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "capabilities.get") return { supported: false } as never;
      if (method === "sessions.runSlashRequest") return {} as never;
      return original(method, params);
    });
    const sessionId = "session_rewind_slash";
    useAppStore.setState({ activeSessionId: sessionId });
    renderWithQuery(<SessionComposer mode="workspace" sessionId={sessionId} />);
    const textarea = screen.getByTestId("composer-textarea");
    fireEvent.change(textarea, { target: { value: "/rewind 0" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(await screen.findByText("Usage: /rewind <1-based transcript message index>")).toBeTruthy();
    expect(rpc.mock.calls.some(([method]) => method === "sessions.runSlashRequest")).toBe(false);
    fireEvent.change(textarea, { target: { value: "/rewind 2" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sessions.runSlashRequest", {
      sessionId, request: { req: "rewind", message_index: 2 },
    }));
  });

  it("runs a pending command once and preserves a newer draft", async () => {
    const original = rpcClient.callRpc;
    let resolve!: (result: { ok: true; message: string }) => void;
    const promise = new Promise<{ ok: true; message: string }>((done) => {
      resolve = done;
    });
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "capabilities.get") return { supported: false } as never;
      if (method === "workspace.compact") return promise as Promise<never>;
      return original(method, params);
    });
    const sessionId = "session_pending_command";
    useAppStore.setState({ activeSessionId: sessionId });
    const onSubmit = vi.fn();
    renderWithQuery(<SessionComposer mode="workspace" sessionId={sessionId} onSubmit={onSubmit} />);
    const input = screen.getByTestId("composer-textarea");
    input.focus();
    fireEvent.change(input, { target: { value: "/compact" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rpc.mock.calls.filter(([method]) => method === "workspace.compact")).toHaveLength(1);
    fireEvent.change(input, { target: { value: "My next prompt" } });
    resolve({ ok: true, message: "Compaction scheduled" });
    expect(await screen.findByText("Compaction scheduled")).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("My next prompt");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("opens the exact /model picker with Enter before fuzzy command matches", async () => {
    const original = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "capabilities.get") return {
        supported: true,
        permissionModes: [],
        commands: [
          { name: "models-refresh", description: "Refresh the model list", category: "model",
            dispatch: { kind: "runtime_command", command: "refresh_model_list" } },
          { name: "model", description: "Switch model", category: "model", requires_session: true,
            arg_hint: "<model-id>", dispatch: { kind: "api_request", req: "set_model" } },
        ],
      } as never;
      return original(method, params);
    });
    renderWithQuery(<SessionComposer />);
    const textarea = screen.getByTestId("composer-textarea");
    fireEvent.change(textarea, { target: { value: "/model" } });
    await screen.findByText("/models-refresh");
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("model-list-card")).toBeTruthy());
    expect(rpc.mock.calls.some(([method]) => method === "sessions.runtimeCommand")).toBe(false);
  });

  it.each(["none", "minimal"] as const)("preserves /effort %s in the request and session settings", async (effort) => {
    const original = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "capabilities.get") return { supported: false } as never;
      if (method === "sessions.setEffort") return { ok: true } as never;
      return original(method, params);
    });
    const sessionId = "session_effort_slash";
    useAppStore.setState({ activeSessionId: sessionId });
    renderWithQuery(<SessionComposer mode="workspace" sessionId={sessionId} />);
    const textarea = screen.getByTestId("composer-textarea");
    fireEvent.change(textarea, { target: { value: `/effort ${effort}` } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(useAppStore.getState().sessionPrefsBySession[sessionId]?.effort).toBe(effort));
    expect(rpc).toHaveBeenCalledWith("sessions.setEffort", { sessionId, effort });
  });

  it("preserves /bg as an alias for the background tasks drawer", () => {
    const sessionId = "session_background_slash";
    useAppStore.setState({ activeSessionId: sessionId, backgroundDrawerOpen: false });
    renderWithQuery(<SessionComposer mode="workspace" sessionId={sessionId} />);
    const textarea = screen.getByTestId("composer-textarea");
    fireEvent.change(textarea, { target: { value: "/bg" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(useAppStore.getState().backgroundDrawerOpen).toBe(true);
  });

  it("keeps /skills arguments and the engine's multiline result", async () => {
    const original = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "capabilities.get") return { supported: false } as never;
      if (method === "sessions.runtimeCommand") return {
        ok: true, command: "skills", message: "Skill status\nexample disabled", data: {},
      } as never;
      return original(method, params);
    });
    renderWithQuery(<SessionComposer />);
    const textarea = screen.getByTestId("composer-textarea");
    fireEvent.change(textarea, { target: { value: "/skills disable example" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(await screen.findByText("Command output")).toBeTruthy();
    expect(screen.getByText(/example disabled/)).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("sessions.runtimeCommand", {
      command: "skills", args: ["disable", "example"], sessionId: undefined,
    });
  });

  it("renders HomePage with mediaUrl('rayu-fox.png'), serif italic 'next?' headline, 4 quick-action pills, and recent sessions preview", async () => {
    renderWithQuery(<HomePage userName="Rayu" />);

    const heroLogo = screen.getByTestId("home-hero-logo") as HTMLImageElement;
    expect(heroLogo.getAttribute("src")).toBe(
      "vscode-webview-resource://rayu-ext/media/rayu-fox.png",
    );

    const headline = screen.getByTestId("home-hero-headline");
    expect(headline.textContent).toContain("What's");
    expect(headline.textContent).toContain("next?");
    const italicAccent = headline.querySelector("em");
    expect(italicAccent?.textContent).toBe("next?");

    // 4 quiet quick-action pills populate the composer textarea on click
    const explainBtn = screen.getByTestId("quick-action-explain-selection");
    const fixTestBtn = screen.getByTestId("quick-action-fix-test-failure");
    const reviewDiffBtn = screen.getByTestId("quick-action-review-git-diff");
    const launchSwarmBtn = screen.getByTestId("quick-action-launch-swarm");
    expect(explainBtn).toBeTruthy();
    expect(fixTestBtn).toBeTruthy();
    expect(reviewDiffBtn).toBeTruthy();
    expect(launchSwarmBtn).toBeTruthy();

    fireEvent.click(reviewDiffBtn);
    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    expect(textarea.value).toContain("/review");

    // Recent sessions strip loads from mock RPC
    await waitFor(() => {
      expect(screen.getByTestId("home-recent-sessions")).toBeTruthy();
    });
  });

  it("cycles through all 5 PermissionPopover modes via Shift+Tab keyboard shortcut", () => {
    const onChange = vi.fn();
    const Wrapper = () => {
      const [mode, setMode] = React.useState<
        "default" | "acceptEdits" | "plan" | "fullManage" | "orchestrator"
      >("default");
      return (
        <PermissionPopover
          value={mode}
          onChange={(next) => {
            setMode(next);
            onChange(next);
          }}
        />
      );
    };

    renderWithQuery(<Wrapper />);

    expect(screen.getByTestId("permission-mode-label").textContent).toBe("Ask");

    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith("acceptEdits");
    expect(screen.getByTestId("permission-mode-label").textContent).toBe(
      "Auto-edit",
    );

    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith("plan");
    expect(screen.getByTestId("permission-mode-label").textContent).toBe("Plan");

    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith("fullManage");
    expect(screen.getByTestId("permission-mode-label").textContent).toBe(
      "Full Manage",
    );

    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith("orchestrator");
    expect(screen.getByTestId("permission-mode-label").textContent).toBe(
      "Orchestrator",
    );

    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith("default");
    expect(screen.getByTestId("permission-mode-label").textContent).toBe("Ask");
  });

  it("supports all 5 reasoning effort stops (low | medium | high | xhigh | max), service tier, cache TTL, and Stage 2 model selection", async () => {
    expect(EFFORT_STOPS.map((s) => s.level)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);

    const onSelectModel = vi.fn();
    const onSelectEffort = vi.fn();
    const onSelectServiceTier = vi.fn();
    const onSelectCacheTtl = vi.fn();

    const Wrapper = () => {
      const [effort, setEffort] = React.useState<EffortLevel>("medium");
      return (
        <ModelEffortPopover
          defaultOpen
          modelId="claude-opus-5-5"
          modelLabel="Claude Opus 5.5"
          effort={effort}
          onSelectModel={onSelectModel}
          onSelectEffort={(next) => {
            setEffort(next);
            onSelectEffort(next);
          }}
          onSelectServiceTier={onSelectServiceTier}
          onSelectCacheTtl={onSelectCacheTtl}
        />
      );
    };

    renderWithQuery(<Wrapper />);

    expect(screen.getByTestId("effort-level-value").textContent).toBe("Medium");

    // Click each of the 5 stops
    fireEvent.click(screen.getByLabelText("Low"));
    expect(onSelectEffort).toHaveBeenLastCalledWith("low");
    expect(screen.getByTestId("effort-level-value").textContent).toBe("Low");

    fireEvent.click(screen.getByLabelText("High"));
    expect(onSelectEffort).toHaveBeenLastCalledWith("high");
    expect(screen.getByTestId("effort-level-value").textContent).toBe("High");

    fireEvent.click(screen.getByLabelText("Extra High"));
    expect(onSelectEffort).toHaveBeenLastCalledWith("xhigh");
    expect(screen.getByTestId("effort-level-value").textContent).toBe("Extra High");

    fireEvent.click(screen.getByLabelText("Max"));
    expect(onSelectEffort).toHaveBeenLastCalledWith("max");
    expect(screen.getByTestId("effort-level-value").textContent).toBe("Max");

    // Service tier & Cache TTL selectors
    fireEvent.click(screen.getByTestId("service-tier-priority"));
    expect(onSelectServiceTier).toHaveBeenCalledWith("priority");

    fireEvent.click(screen.getByTestId("cache-ttl-1h"));
    await waitFor(() => expect(onSelectCacheTtl).toHaveBeenCalledWith("1h"));

    // Switch to Stage 2 model list and select a model
    fireEvent.click(screen.getByTestId("open-model-list-btn"));
    expect(screen.getByTestId("model-list-card")).toBeTruthy();

    const sonnetOption = screen.getByRole("option", {
      name: /Claude Sonnet 4\.5/i,
    });
    fireEvent.click(sonnetOption);
    expect(onSelectModel).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude-sonnet-4-5" }),
    );
  });

  it("opens @file MentionMenu when typing @query and inserts selected file into SessionComposer", async () => {
    renderWithQuery(<SessionComposer mode="workspace" />);

    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Inspect @globals" } });

    await waitFor(() => {
      expect(screen.getByTestId("mention-menu")).toBeTruthy();
    });

    const items = await screen.findAllByTestId("mention-item");
    expect(items.length).toBeGreaterThan(0);
    fireEvent.click(items[0]);

    expect(textarea.value).toContain(
      "Inspect @vscode/webview/src/styles/globals.css ",
    );
  });

  it("keeps same-named drop paths and blocks submission until the drop is attached", async () => {
    const realCall = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "workspace.findFiles") return { files: [], folders: ["src/Empty Folder"] };
      if (method === "workspace.resolveDroppedReferences") return [{ path: "/tmp/from explorer/notes.txt" }];
      if (method === "workspace.importDroppedFiles") return {
        paths: ["/tmp/imported notes.txt"],
        failed: [],
      };
      return realCall(method, params as never);
    });
    const submit = vi.fn();
    renderWithQuery(<SessionComposer mode="workspace" onSubmit={submit} />);
    const textarea = screen.getByTestId("composer-textarea") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Inspect @src/em" } });
    await screen.findByText("Empty Folder");
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe('Inspect @"src/Empty Folder/" ');

    const surface = screen.getByTestId("composer-inner-surface");
    const dataTransfer = {
      types: ["resourceurls", "Files"],
      files: [new File(["notes"], "notes.txt", { type: "text/plain" })],
      getData: (type: string) => type === "resourceurls" ? '["file:///tmp/from%20explorer/notes.txt"]' : "",
    };
    fireEvent.dragEnter(surface, { dataTransfer });
    expect(screen.getByText("Drop images, files, or folders to attach")).toBeTruthy();
    fireEvent.drop(surface, { dataTransfer });
    expect(screen.getByText("Attaching files…")).toBeTruthy();
    expect((screen.getByTestId("composer-submit-btn") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(submit).not.toHaveBeenCalled();
    await waitFor(() => expect(textarea.value).toContain('@"/tmp/imported notes.txt"'));
    expect(textarea.value).toContain('@"/tmp/from explorer/notes.txt"');
    expect(rpc).toHaveBeenCalledWith("workspace.importDroppedFiles", {
      files: [{ name: "notes.txt", base64: "bm90ZXM=" }],
    });
    expect((screen.getByTestId("composer-submit-btn") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Inspect @"src/Empty Folder/" @"/tmp/from explorer/notes.txt" @"/tmp/imported notes.txt"',
    }));
  });

  it("attaches dropped OS folders cleanly via URI without failing on directory File entries", async () => {
    const realCall = rpcClient.callRpc;
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method, params) => {
      if (method === "workspace.resolveDroppedReferences") {
        return [{ path: "/tmp/my workspace/src/components", isDirectory: true }];
      }
      if (method === "workspace.importDroppedFiles") {
        throw new Error("Directory drops must not be uploaded as file blobs");
      }
      return realCall(method, params as never);
    });

    renderWithQuery(<SessionComposer mode="workspace" />);
    const textarea = screen.getByTestId("composer-textarea") as HTMLTextAreaElement;
    const surface = screen.getByTestId("composer-inner-surface");

    const dirFile = new File([], "components", { type: "" });
    const dataTransfer = {
      types: ["Files", "text/uri-list"],
      files: [dirFile],
      items: [
        {
          kind: "file",
          type: "",
          getAsFile: () => dirFile,
          webkitGetAsEntry: () => ({ isDirectory: true, name: "components" }),
        },
      ],
      getData: (type: string) =>
        type === "text/uri-list"
          ? "# Finder drop\nfile:///tmp/my%20workspace/src/components\n"
          : "",
    };

    fireEvent.drop(surface, { dataTransfer });
    await waitFor(() =>
      expect(textarea.value).toContain('@"/tmp/my workspace/src/components/"'),
    );
    expect(rpc).not.toHaveBeenCalledWith(
      "workspace.importDroppedFiles",
      expect.anything(),
    );

    // Even when webkitGetAsEntry is unavailable, a 0-byte typeless directory File handle
    // matching a resolved directory URI must NOT be uploaded as a 0-byte file blob.
    const noEntryTransfer = {
      types: ["Files", "text/uri-list"],
      files: [new File([], "components", { type: "" })],
      getData: (type: string) =>
        type === "text/uri-list"
          ? "file:///tmp/my%20workspace/src/components/\n"
          : "",
    };
    fireEvent.drop(surface, { dataTransfer: noEntryTransfer });
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("workspace.resolveDroppedReferences", {
        paths: ["file:///tmp/my%20workspace/src/components/"],
      }),
    );
    expect(rpc).not.toHaveBeenCalledWith(
      "workspace.importDroppedFiles",
      expect.anything(),
    );
  });

  it("renders ActiveSelectionPill with file:L10-L42 when editorSelection is active in useAppStore, supporting toggle and dismiss", () => {
    useAppStore.getState().setEditorSelection({
      filePath: "/workspace/rayucode-v2/src/harnessSession.ts",
      relativePath: "src/harnessSession.ts",
      languageId: "typescript",
      lineStart: 10,
      lineEnd: 42,
      lineCount: 33,
      selectedText: "export class HarnessSession {}",
    });

    renderWithQuery(<ActiveSelectionPill />);

    const pill = screen.getByTestId("active-selection-pill");
    expect(pill.getAttribute("data-included")).toBe("true");
    expect(screen.getByTestId("active-selection-label").textContent).toBe(
      "harnessSession.ts:L10-L42",
    );

    // Toggle include/exclude state
    fireEvent.click(screen.getByTestId("active-selection-toggle"));
    expect(pill.getAttribute("data-included")).toBe("false");

    fireEvent.click(screen.getByTestId("active-selection-toggle"));
    expect(pill.getAttribute("data-included")).toBe("true");

    // Dismiss clears editorSelection from store
    fireEvent.click(screen.getByTestId("active-selection-dismiss"));
    expect(useAppStore.getState().editorSelection).toBeNull();
  });

  it("emits standardized req discriminant for set_reasoning_effort and set_model without duplicate permission harness frames", () => {
    const posted: unknown[] = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => posted.push(msg),
      getState: () => undefined,
      setState: () => undefined,
    });

    const onSelectModel = vi.fn();
    const onSelectEffort = vi.fn();
    const onPermChange = vi.fn();

    renderWithQuery(
      <div>
        <ModelEffortPopover
          defaultOpen
          sessionId="ses_live_1"
          modelId="claude-opus-5-5"
          modelLabel="Claude Opus 5.5"
          effort="medium"
          onSelectModel={onSelectModel}
          onSelectEffort={onSelectEffort}
        />
        <PermissionPopover
          sessionId="ses_live_1"
          value="default"
          onChange={onPermChange}
        />
      </div>,
    );

    fireEvent.click(screen.getByLabelText("High"));
    fireEvent.click(screen.getByTestId("open-model-list-btn"));
    fireEvent.click(
      screen.getByRole("option", { name: /Claude Sonnet 4\.5/i }),
    );
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });

    const rpcCalls = posted
      .filter(
        (
          m,
        ): m is {
          type: string;
          method: string;
          params: Record<string, unknown>;
        } =>
          Boolean(
            m &&
              typeof m === "object" &&
              (m as { type?: string }).type === "rayucode.rpc.call",
          ),
      );

    expect(rpcCalls).toContainEqual(
      expect.objectContaining({
        method: "sessions.setEffort",
        params: expect.objectContaining({
          sessionId: "ses_live_1",
          effort: "high",
        }),
      }),
    );
    expect(rpcCalls).toContainEqual(
      expect.objectContaining({
        method: "sessions.setModel",
        params: expect.objectContaining({
          sessionId: "ses_live_1",
          model: "rayu:claude-sonnet-4-5",
        }),
      }),
    );

    const harnessFrames = posted
      .filter(
        (m): m is { type: string; frame: Record<string, unknown> } =>
          Boolean(
            m &&
              typeof m === "object" &&
              (m as { type?: string }).type === "rayucode.harness.request",
          ),
      )
      .map((m) => m.frame);

    // Zero duplicate raw harness frames for set_model / set_reasoning_effort / set_permission_mode
    expect(harnessFrames.some((f) => "type" in f || "op" in f)).toBe(false);
    expect(
      harnessFrames.some(
        (f) =>
          f.req === "set_permission_mode" ||
          f.req === "set_model" ||
          f.req === "set_reasoning_effort",
      ),
    ).toBe(false);

    delete window.acquireVsCodeApi;
  });

  it("discovers arbitrary future models from live settings.models.get and settings.models.refresh routes", async () => {
    const discoveredRoutes = [
      {
        id: "claude-future-99-sonnet",
        model: "claude-future-99-sonnet",
        provider: "rayu-cloud",
        label: "Claude Future 99 Sonnet",
        available: true,
        detail: "Dynamically discovered route",
      },
    ];
    const refreshedRoutes = [
      ...discoveredRoutes,
      {
        id: "gpt-99-turbo-preview",
        model: "gpt-99-turbo-preview",
        modelSpec: "rayu:gpt-99-turbo-preview",
        provider: "rayu",
        apiMethod: "rayu",
        label: "GPT-99 Turbo Preview",
        available: true,
        detail: "Refreshed live catalog route",
      },
      {
        id: "openai-direct-blocked",
        model: "openai-direct-blocked",
        provider: "openai",
        label: "OpenAI Direct Blocked",
        available: true,
      },
    ];

    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => {
        const rpc = msg as { type?: string; id?: number; method?: string };
        if (rpc.type !== "rayucode.rpc.call" || typeof rpc.id !== "number") {
          return;
        }
        queueMicrotask(() => {
          if (rpc.method === "settings.models.get") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: {
                defaultModel: "claude-future-99-sonnet",
                defaultEffort: "medium",
                serviceTier: "auto",
                cacheTtl: "5m",
                transport: "auto",
                roleOverrides: [],
                routes: discoveredRoutes,
              },
            });
          } else if (rpc.method === "settings.models.refresh") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: {
                ok: true,
                routeCount: refreshedRoutes.length,
                routes: refreshedRoutes,
              },
            });
          } else if (rpc.method === "settings.providers.list") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: { providers: [] },
            });
          } else if (rpc.method === "workspace.listFolders") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: { folders: [] },
            });
          } else if (rpc.method === "workspace.listBranches") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: { current: "main", branches: ["main"] },
            });
          } else if (rpc.method === "settings.features.get") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: {
                features: {},
                voice: {
                  supported: false,
                  enabled: false,
                  devices: [],
                  noiseSuppression: true,
                  autoSendOnSilence: false,
                },
                telemetry: {},
              },
            });
          }
        });
      },
      getState: () => undefined,
      setState: () => undefined,
    });

    try {
      renderWithQuery(<SessionComposer mode="workspace" sessionId="ses_live_1" />);

      // Composer syncs visible model label from live settings.models.get instead of staying on fallback
      await waitFor(() => {
        expect(
          screen.getByTestId("model-effort-trigger").textContent,
        ).toContain("Claude Future 99 Sonnet");
      });

      // Desktop-aligned [+] trigger exists and opens the Add menu
      fireEvent.click(screen.getByTestId("composer-plus-trigger"));
      expect(screen.getByTestId("composer-add-file-mention")).toBeTruthy();
      expect(screen.getByTestId("composer-add-slash")).toBeTruthy();

      fireEvent.click(screen.getByTestId("model-effort-trigger"));
      fireEvent.click(screen.getByTestId("open-model-list-btn"));

      await waitFor(() => {
        expect(
          screen.getByRole("option", { name: /Claude Future 99 Sonnet/i }),
        ).toBeTruthy();
      });

      fireEvent.click(screen.getByTestId("model-refresh-btn"));
      await waitFor(() => {
        expect(
          screen.getByRole("option", { name: /GPT-99 Turbo Preview/i }),
        ).toBeTruthy();
      });
    } finally {
      delete window.acquireVsCodeApi;
    }
  });

  it("merges multi-file @mentions, deduplicates at token boundaries, and supports append vs replace in mergeComposerInjection", () => {
    // Multi-file normalization + intra-payload deduplication
    expect(
      mergeComposerInjection("", {
        id: "inj_1",
        mentions: ["src/a.ts", "@src/b.ts", "src/a.ts"],
      }),
    ).toBe("@src/a.ts @src/b.ts ");

    // Token-boundary safety: @src/a.ts must NOT collide with @src/a.tsx in either direction
    expect(
      mergeComposerInjection("@src/a.ts ", {
        id: "inj_2",
        mentions: ["src/a.ts", "src/a.tsx", "src/b.ts"],
      }),
    ).toBe("@src/a.ts @src/a.tsx @src/b.ts ");

    expect(
      mergeComposerInjection("@src/a.tsx ", {
        id: "inj_3",
        mentions: ["src/a.ts"],
      }),
    ).toBe("@src/a.tsx @src/a.ts ");

    // Append prompt onto empty vs non-empty text
    expect(
      mergeComposerInjection("", {
        id: "inj_4",
        prompt: "  Explain this selection  ",
      }),
    ).toBe("Explain this selection");

    expect(
      mergeComposerInjection("Keep error handling intact.", {
        id: "inj_5",
        prompt: "Explain this selection",
      }),
    ).toBe("Keep error handling intact.\n\nExplain this selection");

    // Replace mode replaces existing text cleanly, keeping mentions + prompt
    expect(
      mergeComposerInjection("Stale draft text", {
        id: "inj_6",
        mode: "replace",
        mentions: ["src/a.ts"],
        prompt: "Fix the type error",
      }),
    ).toBe("@src/a.ts\n\nFix the type error");

    expect(
      mergeComposerInjection("Stale draft text", {
        id: "inj_7",
        mode: "replace",
        prompt: "Fix the type error",
      }),
    ).toBe("Fix the type error");
  });

  it("re-attaches excluded ActiveSelectionPill on explicit injection and auto-submits fresh injected text without stale closures", async () => {
    const initialSelection = {
      filePath: "/workspace/rayucode-v2/src/a.ts",
      relativePath: "src/a.ts",
      languageId: "typescript",
      lineStart: 4,
      lineEnd: 12,
      lineCount: 9,
      selectedText: "export const a = 1;",
    };
    const nextSelection = {
      filePath: "/workspace/rayucode-v2/src/b.ts",
      relativePath: "src/b.ts",
      languageId: "typescript",
      lineStart: 20,
      lineEnd: 30,
      lineCount: 11,
      selectedText: "export function fixMe() {}",
    };

    useAppStore.getState().setEditorSelection(initialSelection);
    const onSubmit = vi.fn();

    renderWithQuery(
      <SessionComposer mode="workspace" sessionId="ses_1" onSubmit={onSubmit} />,
    );

    // User explicitly excludes the initial selection pill
    expect(
      screen.getByTestId("active-selection-pill").getAttribute("data-included"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("active-selection-toggle"));
    expect(
      screen.getByTestId("active-selection-pill").getAttribute("data-included"),
    ).toBe("false");

    // Inject fresh explicit selection with autoSubmit: false -> re-attaches pill & prefills text
    useAppStore.getState().applyHostMessage({
      type: "rayucode.composer.inject",
      injection: {
        id: "inj_reattach_1",
        mentions: ["src/b.ts"],
        prompt: "Explain this helper",
        selection: nextSelection,
        autoSubmit: false,
      },
    });

    await waitFor(() => {
      const textarea = screen.getByTestId(
        "composer-textarea",
      ) as HTMLTextAreaElement;
      expect(textarea.value).toBe("@src/b.ts\n\nExplain this helper");
    });
    expect(
      screen.getByTestId("active-selection-pill").getAttribute("data-included"),
    ).toBe("true");
    expect(useAppStore.getState().pendingComposerInjection).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();

    // Exclude again, then inject with autoSubmit: true -> submits exact freshly injected text + selection!
    fireEvent.click(screen.getByTestId("active-selection-toggle"));
    expect(
      screen.getByTestId("active-selection-pill").getAttribute("data-included"),
    ).toBe("false");

    useAppStore.getState().applyHostMessage({
      type: "rayucode.composer.inject",
      injection: {
        id: "inj_autosubmit_2",
        mode: "replace",
        prompt: "Fix TS2322 in @src/b.ts#L20-L30",
        selection: nextSelection,
        workingDir: "/workspace/rayu-cloud-api",
        autoSubmit: true,
      },
    });

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Fix TS2322 in @src/b.ts#L20-L30",
        workingDir: "/workspace/rayu-cloud-api",
        editorSelection: expect.objectContaining({ relativePath: "src/b.ts" }),
        selectionIncluded: true,
      }),
    );
    expect(useAppStore.getState().pendingComposerInjection).toBeNull();
  });

  it("consumes pendingComposerInjection inside controlled HomePage and preserves updated workingDir", async () => {
    renderWithQuery(<HomePage userName="Rayu" />);

    useAppStore.getState().applyHostMessage({
      type: "rayucode.composer.inject",
      injection: {
        id: "inj_home_1",
        mentions: ["src/app.ts", "src/utils.ts"],
        prompt: "Audit these two files",
        workingDir: "/workspace/rayu-cloud-api",
        autoSubmit: false,
      },
    });

    await waitFor(() => {
      const textarea = screen.getByTestId(
        "composer-textarea",
      ) as HTMLTextAreaElement;
      expect(textarea.value).toBe(
        "@src/app.ts @src/utils.ts\n\nAudit these two files",
      );
    });
    expect(useAppStore.getState().activeProjectPath).toBe(
      "/workspace/rayu-cloud-api",
    );
    expect(useAppStore.getState().pendingComposerInjection).toBeNull();
    // VS Code Home composer follows the open VS Code workspace without folder/branch dropdowns
    expect(screen.queryByTestId("composer-home-top-tray")).toBeNull();
    expect(screen.queryByTestId("composer-workspace-picker")).toBeNull();
    expect(screen.queryByTestId("composer-branch-picker")).toBeNull();
  });

  it("preserves injected composer draft across unmount/remount (e.g. AppShell form-factor resize across 560px/960px)", async () => {
    useAppStore.setState({
      activeSessionId: "ses_resize_test",
      route: "workspace",
      activeRoute: "workspace",
    });

    const first = renderWithQuery(
      <SessionComposer mode="workspace" sessionId="ses_resize_test" />,
    );

    useAppStore.getState().applyHostMessage({
      type: "rayucode.composer.inject",
      injection: {
        id: "inj_resize_1",
        mentions: ["src/auth.ts"],
        prompt: "Fix TS2345 on line 42.",
        mode: "replace",
        autoSubmit: false,
      },
    });

    await waitFor(() => {
      const ta = screen.getByTestId("composer-textarea") as HTMLTextAreaElement;
      expect(ta.value).toBe("@src/auth.ts\n\nFix TS2345 on line 42.");
    });

    // Simulate AppShell unmounting Wide tree and remounting Compact tree
    first.unmount();

    renderWithQuery(
      <SessionComposer mode="workspace" sessionId="ses_resize_test" />,
    );
    const remountedTa = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    expect(remountedTa.value).toBe("@src/auth.ts\n\nFix TS2345 on line 42.");
  });

  it("normalizes Rayu provider aliases and formats canonical rayu: model specs", () => {
    expect(normalizeProviderIdForLookup("Rayu Cloud Gateway")).toBe("rayu");
    expect(normalizeProviderIdForLookup("rayu-cloud")).toBe("rayu");
    expect(normalizeProviderIdForLookup("subscription")).toBe("rayu");
    expect(normalizeProviderIdForLookup("rayu-api")).toBe("rayu");
    expect(normalizeProviderIdForLookup("openai")).toBe("openai");
    expect(normalizeProviderIdForLookup("anthropic")).toBe("anthropic");

    expect(formatHarnessModelSpec("", "rayu", "rayu")).toBe("");
    expect(formatHarnessModelSpec("default", "rayu", "rayu")).toBe("");
    expect(
      formatHarnessModelSpec("claude-sonnet-4-5", "rayu-cloud", undefined),
    ).toBe("rayu:claude-sonnet-4-5");
    expect(
      formatHarnessModelSpec("qwen4-max-preview", "Rayu Cloud", "rayu"),
    ).toBe("rayu:qwen4-max-preview");
    expect(
      formatHarnessModelSpec("rayu:qwen4-max-preview", "rayu", "rayu"),
    ).toBe("rayu:qwen4-max-preview");
    expect(
      formatHarnessModelSpec("claude-sonnet-4-5", "anthropic", "claude-oauth"),
    ).toBe("claude-sonnet-4-5");
  });

  it("auto-syncs SessionComposer from initial fallback to live authenticated rayu: model from settings.models.get and submits rayu:<model>", async () => {
    useAppStore.setState({
      accountStatus: {
        signedIn: true,
        authMethod: "oauth",
        displayName: "Rayu Developer",
        email: "dev@rayucode.com",
        windows: [],
      },
    });

    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => {
        const rpc = msg as { type?: string; id?: number; method?: string };
        if (rpc.type !== "rayucode.rpc.call" || typeof rpc.id !== "number") {
          return;
        }
        queueMicrotask(() => {
          if (rpc.method === "settings.models.get") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: {
                defaultModel: "claude-sonnet-4-5",
                defaultEffort: "medium",
                serviceTier: "auto",
                cacheTtl: "5m",
                transport: "auto",
                roleOverrides: [],
                routes: [
                  {
                    id: "claude-sonnet-4-5",
                    model: "claude-sonnet-4-5",
                    provider: "anthropic",
                    label: "Claude Sonnet 4.5",
                    available: false,
                  },
                  {
                    id: "claude-sonnet-4-5",
                    model: "claude-sonnet-4-5",
                    modelSpec: "rayu:claude-sonnet-4-5",
                    provider: "rayu",
                    apiMethod: "rayu",
                    label: "Claude Sonnet 4.5",
                    available: true,
                    detail: "Rayu Cloud Gateway",
                  },
                ],
              },
            });
          } else if (rpc.method === "settings.providers.list") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: {
                providers: [
                  {
                    id: "rayu",
                    name: "Rayu Cloud Gateway",
                    category: "native",
                    status: "ready",
                    authMethod: "oauth",
                    accountLabel: "dev@rayucode.com",
                  },
                  {
                    id: "anthropic",
                    name: "Anthropic",
                    category: "native",
                    status: "needs_key",
                    authMethod: "none",
                  },
                ],
              },
            });
          } else if (rpc.method === "workspace.listFolders") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: { folders: [] },
            });
          } else if (rpc.method === "workspace.listBranches") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: { current: "main", branches: ["main"] },
            });
          } else if (rpc.method === "settings.features.get") {
            __dispatchHostMessageForTest({
              type: "rayucode.rpc.result",
              id: rpc.id!,
              ok: true,
              data: {
                features: {},
                voice: {
                  supported: false,
                  enabled: false,
                  devices: [],
                  noiseSuppression: true,
                  autoSendOnSilence: false,
                },
                telemetry: {},
              },
            });
          }
        });
      },
      getState: () => undefined,
      setState: () => undefined,
    });

    const onSubmit = vi.fn();
    try {
      renderWithQuery(
        <SessionComposer
          mode="workspace"
          sessionId="ses_auth_sync"
          onSubmit={onSubmit}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
          "Claude Sonnet 4.5",
        );
      });

      const textarea = screen.getByTestId("composer-textarea");
      fireEvent.change(textarea, {
        target: { value: "Verify authenticated Rayu model spec on submit" },
      });
      fireEvent.click(screen.getByTestId("composer-submit-btn"));

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: "rayu:claude-sonnet-4-5",
          modelSpec: "rayu:claude-sonnet-4-5",
          modelLabel: "Claude Sonnet 4.5",
          apiMethod: "rayu",
        }),
      );
    } finally {
      delete window.acquireVsCodeApi;
    }
  });

  it("distinguishes rayu (ready) vs anthropic (needs key) for the same bare model name with zero duplicate-key warnings and sends rayu:<model> on set_model", () => {
    const posted: unknown[] = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => posted.push(msg),
      getState: () => undefined,
      setState: () => undefined,
    });
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const onSelectModel = vi.fn();
      const onSelectEffort = vi.fn();
      const models = [
        {
          id: "claude-sonnet-4-5",
          modelSpec: "rayu:claude-sonnet-4-5",
          label: "Claude Sonnet 4.5",
          provider: "rayu",
          apiMethod: "rayu",
          authMethod: "oauth" as const,
          accountLabel: "dev@rayucode.com",
          available: true,
          subtitle: "Credits x3 · 1M ctx",
        },
        {
          id: "claude-sonnet-4-5",
          modelSpec: "claude-sonnet-4-5",
          label: "Claude Sonnet 4.5",
          provider: "anthropic",
          available: false,
          unavailableReason: "Requires Anthropic API key",
        },
      ];

      renderWithQuery(
        <ModelEffortPopover
          defaultOpen
          initialStage="list"
          sessionId="ses_same_bare_id"
          modelId="rayu:claude-sonnet-4-5"
          modelLabel="Claude Sonnet 4.5"
          effort="medium"
          models={models}
          onSelectModel={onSelectModel}
          onSelectEffort={onSelectEffort}
        />,
      );

      expect(screen.getByTestId("model-group-authenticated")).toBeTruthy();
      expect(screen.getByTestId("model-group-unavailable")).toBeTruthy();

      const options = screen.getAllByRole("option") as HTMLButtonElement[];
      expect(options).toHaveLength(2);
      const rayuOption = options.find(
        (el) => el.getAttribute("data-provider") === "rayu",
      );
      const anthropicOption = options.find(
        (el) => el.getAttribute("data-provider") === "anthropic",
      );

      expect(rayuOption).toBeTruthy();
      expect(rayuOption?.disabled).toBe(false);
      expect(rayuOption?.getAttribute("aria-selected")).toBe("true");
      expect(rayuOption?.textContent).toContain("Credits x3 · 1M ctx");
      expect(rayuOption?.textContent).not.toMatch(/rayu|claude-sonnet-4-5/i);

      expect(anthropicOption).toBeTruthy();
      expect(anthropicOption?.disabled).toBe(true);
      expect(anthropicOption?.getAttribute("aria-selected")).toBe("false");
      expect(anthropicOption?.textContent).toContain("Anthropic");
      expect(anthropicOption?.textContent).toContain(
        "Requires Anthropic API key",
      );

      // Zero React duplicate-key warnings
      const keyWarnings = consoleErrorSpy.mock.calls.filter((call) =>
        call.some(
          (arg) =>
            typeof arg === "string" &&
            arg.toLowerCase().includes("same key"),
        ),
      );
      expect(keyWarnings).toHaveLength(0);

      fireEvent.click(rayuOption!);
      expect(onSelectModel).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "claude-sonnet-4-5",
          modelSpec: "rayu:claude-sonnet-4-5",
          provider: "rayu",
        }),
      );

      const setModelRpcCalls = posted.filter(
        (
          m,
        ): m is {
          type: string;
          method: string;
          params: Record<string, unknown>;
        } =>
          Boolean(
            m &&
              typeof m === "object" &&
              (m as { type?: string }).type === "rayucode.rpc.call" &&
              (m as { method?: string }).method === "sessions.setModel",
          ),
      );

      expect(setModelRpcCalls).toContainEqual(
        expect.objectContaining({
          method: "sessions.setModel",
          params: expect.objectContaining({
            sessionId: "ses_same_bare_id",
            model: "rayu:claude-sonnet-4-5",
          }),
        }),
      );

      const duplicateSetModelFrames = posted.filter(
        (m) =>
          Boolean(
            m &&
              typeof m === "object" &&
              (m as { type?: string }).type === "rayucode.harness.request" &&
              (m as { frame?: { req?: string } }).frame?.req === "set_model",
          ),
      );
      expect(duplicateSetModelFrames).toHaveLength(0);
    } finally {
      consoleErrorSpy.mockRestore();
      delete window.acquireVsCodeApi;
    }
  });

  it("renders crisp empty state with Refresh models button when ModelEffortPopover receives an empty catalog", () => {
    const onRefreshModels = vi.fn();
    renderWithQuery(
      <ModelEffortPopover
        defaultOpen
        initialStage="list"
        modelId="rayu:claude-sonnet-4-5"
        modelLabel="Claude Sonnet 4.5"
        effort="medium"
        models={[]}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        onRefreshModels={onRefreshModels}
      />,
    );

    expect(screen.getByTestId("model-list-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("model-empty-refresh-btn"));
    expect(onRefreshModels).toHaveBeenCalledTimes(1);
  });

  it("shows discount badges once per row, hides 0% off, and preserves 100% discounted models", () => {
    renderWithQuery(
      <ModelEffortPopover
        defaultOpen
        initialStage="list"
        modelId="rayu:discount-20"
        modelLabel="Discounted Model"
        effort="medium"
        models={[
          {
            id: "discount-20",
            modelSpec: "rayu:discount-20",
            label: "Discounted Model",
            provider: "rayu",
            apiMethod: "rayu",
            available: true,
            subtitle: "Credits x2.4 · 20% off · 1M ctx",
          },
          {
            id: "discount-0",
            modelSpec: "rayu:discount-0",
            label: "Full Price Model",
            provider: "rayu",
            apiMethod: "rayu",
            available: true,
            subtitle: "Credits x3 · 0% off · 1M ctx",
          },
          {
            id: "discount-100",
            modelSpec: "rayu:discount-100",
            label: "Promo Free Model",
            provider: "rayu",
            apiMethod: "rayu",
            available: true,
            subtitle: "Credits x0 · 100% off · 1M ctx",
          },
          {
            id: "locked-discount",
            modelSpec: "rayu:locked-discount",
            label: "Locked Discount Model",
            provider: "rayu",
            apiMethod: "rayu",
            available: false,
            accessStatus: "request_required",
            subtitle: "Credits x1.5 · 25% off · 1M ctx",
          },
          {
            id: "claude-byok",
            modelSpec: "claude-byok",
            label: "BYOK Claude",
            provider: "anthropic",
            apiMethod: "messages",
            available: true,
            subtitle: "20% off",
          },
        ]}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
      />,
    );

    const opt20 = screen.getByRole("option", { name: /Discounted Model/i });
    expect(opt20.textContent?.match(/20% off/g)).toHaveLength(1);
    expect(opt20.textContent).toContain("Credits x2.4 · 1M ctx");

    const opt0 = screen.getByRole("option", { name: /Full Price Model/i });
    expect(opt0.textContent).not.toMatch(/% off/i);
    expect(opt0.textContent).toContain("Credits x3 · 1M ctx");

    const opt100 = screen.getByRole("option", { name: /Promo Free Model/i });
    expect(opt100.textContent?.match(/100% off/g)).toHaveLength(1);
    expect(opt100.textContent).toContain("Credits x0 · 1M ctx");

    const optLocked = screen.getByRole("option", { name: /Locked Discount Model/i });
    expect(optLocked.textContent?.match(/25% off/g)).toHaveLength(1);
    expect(optLocked.textContent).toContain("Request access");

    const optByok = screen.getByRole("option", { name: /BYOK Claude/i });
    expect(optByok.querySelector('[data-testid="model-discount-badge"]')).toBeNull();
    expect(optByok.textContent).toContain("20% off");
  });

  it("supports mid-turn Steer (default, urgent: false, caller clientId) vs Queue toggle, keeps Stop button visible, and toggles alternate mode on Alt+Enter", async () => {
    const rpcSpy = vi.spyOn(rpcClient, "callRpc");
    const onStop = vi.fn();
    const onSubmit = vi.fn();

    useAppStore.setState({
      activeSessionId: "ses_midturn_1",
      isStreamActive: true,
      midTurnSendMode: "steer",
      midTurnMessagesBySession: {},
    });

    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_midturn_1"
        isSubmitting={true}
        onStop={onStop}
        onSubmit={onSubmit}
      />,
    );

    // Mode menu and Stop are visible while streaming. Nothing typed, so no send button.
    const modeTrigger = screen.getByTestId("midturn-mode-trigger");
    expect(modeTrigger.getAttribute("data-midturn-mode")).toBe("steer");
    expect(screen.getByTestId("composer-stop-btn")).toBeTruthy();
    expect(screen.queryByTestId("composer-steer-btn")).toBeNull();

    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;

    // 1. Type text: Stop button MUST stay visible right beside Steer button
    fireEvent.change(textarea, {
      target: { value: "Keep unit tests deterministic" },
    });
    expect(screen.getByTestId("composer-stop-btn")).toBeTruthy();
    expect(screen.getByTestId("composer-steer-btn")).toBeTruthy();

    // Click Steer -> sends sessions.softInterrupt with urgent: false and caller clientId, never cancels
    fireEvent.click(screen.getByTestId("composer-steer-btn"));

    await waitFor(() => {
      const items =
        useAppStore.getState().midTurnMessagesBySession["ses_midturn_1"] ?? [];
      expect(items).toHaveLength(1);
      expect(items[0]).toEqual(
        expect.objectContaining({
          sessionId: "ses_midturn_1",
          mode: "steer",
          text: "Keep unit tests deterministic",
        }),
      );
      expect(rpcSpy).toHaveBeenCalledWith("sessions.softInterrupt", {
        sessionId: "ses_midturn_1",
        text: "Keep unit tests deterministic",
        urgent: false,
        clientId: items[0].id,
      });
    });
    expect(onStop).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(textarea.value).toBe("");

    // 2. Toggle to Queue mode -> queues without calling sessions.softInterrupt
    rpcSpy.mockClear();
    fireEvent.click(modeTrigger);
    expect(
      screen.getByTestId("midturn-mode-steer").getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("midturn-mode-queue"));
    expect(modeTrigger.getAttribute("data-midturn-mode")).toBe("queue");
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(screen.getByTestId("composer-stop-btn")).toBeTruthy();

    fireEvent.change(textarea, {
      target: { value: "Run pnpm verify afterwards" },
    });
    fireEvent.click(screen.getByTestId("composer-queue-btn"));

    const afterQueue =
      useAppStore.getState().midTurnMessagesBySession["ses_midturn_1"] ?? [];
    expect(afterQueue).toHaveLength(2);
    expect(afterQueue[1]).toEqual(
      expect.objectContaining({
        sessionId: "ses_midturn_1",
        mode: "queue",
        text: "Run pnpm verify afterwards",
      }),
    );
    expect(rpcSpy).not.toHaveBeenCalledWith(
      "sessions.softInterrupt",
      expect.anything(),
    );

    // 3. Alt+Enter while in Queue mode sends alternate mode (Steer)
    fireEvent.change(textarea, {
      target: { value: "Also check light theme contrast" },
    });
    fireEvent.keyDown(textarea, { key: "Enter", altKey: true });

    await waitFor(() => {
      const items =
        useAppStore.getState().midTurnMessagesBySession["ses_midturn_1"] ?? [];
      expect(items).toHaveLength(3);
      expect(items[2]).toEqual(
        expect.objectContaining({
          mode: "steer",
          text: "Also check light theme contrast",
        }),
      );
      expect(rpcSpy).toHaveBeenCalledWith("sessions.softInterrupt", {
        sessionId: "ses_midturn_1",
        text: "Also check light theme contrast",
        urgent: false,
        clientId: items[2].id,
      });
    });

    // 4. Switch back to Steer mode and press Alt+Enter -> sends alternate mode (Queue)
    rpcSpy.mockClear();
    fireEvent.click(modeTrigger);
    fireEvent.click(screen.getByTestId("midturn-mode-steer"));
    fireEvent.change(textarea, {
      target: { value: "Summarize changed files at the end" },
    });
    fireEvent.keyDown(textarea, { key: "Enter", altKey: true });

    const finalItems =
      useAppStore.getState().midTurnMessagesBySession["ses_midturn_1"] ?? [];
    expect(finalItems).toHaveLength(4);
    expect(finalItems[3]).toEqual(
      expect.objectContaining({
        mode: "queue",
        text: "Summarize changed files at the end",
      }),
    );
    expect(rpcSpy).not.toHaveBeenCalledWith(
      "sessions.softInterrupt",
      expect.anything(),
    );
  });

  it("tags model and reasoning effort changes with apply_next_turn while streaming and shows next-message indicator", () => {
    const posted: unknown[] = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => posted.push(msg),
      getState: () => undefined,
      setState: () => {},
    });

    try {
      const onSelectEffort = vi.fn();
      const onSelectModel = vi.fn();
      renderWithQuery(
        <ModelEffortPopover
          defaultOpen
          isStreaming
          sessionId="ses_streaming_opts"
          modelId="rayu:claude-sonnet-4-5"
          modelLabel="Claude Sonnet 4.5"
          effort="medium"
          onSelectModel={onSelectModel}
          onSelectEffort={onSelectEffort}
        />,
      );

      expect(screen.getByTestId("model-effort-next-turn-hint")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "High" }));
      expect(onSelectEffort).toHaveBeenCalledWith("high");

      const effortRpcCalls = posted.filter(
        (
          m,
        ): m is {
          type: string;
          method: string;
          params: Record<string, unknown>;
        } =>
          Boolean(
            m &&
              typeof m === "object" &&
              (m as { type?: string }).type === "rayucode.rpc.call" &&
              (m as { method?: string }).method === "sessions.setEffort",
          ),
      );

      expect(effortRpcCalls).toContainEqual(
        expect.objectContaining({
          method: "sessions.setEffort",
          params: expect.objectContaining({
            sessionId: "ses_streaming_opts",
            effort: "high",
            applyNextTurn: true,
          }),
        }),
      );

      const duplicateEffortFrames = posted.filter(
        (m) =>
          Boolean(
            m &&
              typeof m === "object" &&
              (m as { type?: string }).type === "rayucode.harness.request" &&
              (m as { frame?: { req?: string } }).frame?.req ===
                "set_reasoning_effort",
          ),
      );
      expect(duplicateEffortFrames).toHaveLength(0);
    } finally {
      delete window.acquireVsCodeApi;
    }
  });

  it("remembers configured effort and permission mode from HomePage Message #1 through Workspace Message #2", async () => {
    const createRpcSpy = vi.spyOn(rpcClient, "callRpc");
    const createdSessions: string[] = [];

    const homeRender = renderWithQuery(<HomePage userName="Rayu" />);

    // Configure Effort = High and Permission Mode = Auto-accept on HomePage before Message #1
    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByRole("button", { name: "High" }));

    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    const acceptEditsOption = document.querySelector(
      '[data-perm-id="acceptEdits"]',
    ) as HTMLButtonElement | null;
    expect(acceptEditsOption).toBeTruthy();
    fireEvent.click(acceptEditsOption!);

    expect(
      screen.getByTestId("permission-mode-trigger").getAttribute(
        "data-permission-mode",
      ),
    ).toBe("acceptEdits");
    expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
      "High",
    );

    // Send Message #1 from HomePage
    const homeTextarea = screen.getByTestId("composer-textarea");
    fireEvent.change(homeTextarea, {
      target: { value: "First message with high effort and auto-accept" },
    });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      const sid = useAppStore.getState().activeSessionId;
      expect(sid).toBeTruthy();
      if (sid) createdSessions.push(sid);
    });

    const createdSessionId = createdSessions[0]!;
    expect(createRpcSpy).toHaveBeenCalledWith(
      "sessions.create",
      expect.objectContaining({
        effort: "high",
        permissionMode: "acceptEdits",
      }),
    );

    // Simulate Message #1 finishing and HomePage -> Workspace route transition
    homeRender.unmount();
    useAppStore.getState().setIsStreamActive(false);

    const onSecondSubmit = vi.fn();
    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId={createdSessionId}
        onSubmit={onSecondSubmit}
      />,
    );

    // Must retain High effort and Auto-accept permission mode for Message #2 (never reset to defaults!)
    expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
      "High",
    );
    expect(
      screen.getByTestId("permission-mode-trigger").getAttribute(
        "data-permission-mode",
      ),
    ).toBe("acceptEdits");

    const wsTextarea = screen.getByTestId("composer-textarea");
    fireEvent.change(wsTextarea, {
      target: { value: "Second message in the same session" },
    });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    expect(onSecondSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Second message in the same session",
        effort: "high",
        permissionMode: "acceptEdits",
      }),
    );
  });

  it("remembers effort and permission mode independently per session across session switches and remounts", () => {
    const onSubmit = vi.fn();
    const view = renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_alpha"
        onSubmit={onSubmit}
      />,
    );

    // Configure Session Alpha: Extra High + Plan mode
    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByRole("button", { name: "Extra High" }));
    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    fireEvent.click(
      document.querySelector('[data-perm-id="plan"]') as HTMLButtonElement,
    );

    expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
      "Extra High",
    );
    expect(
      screen.getByTestId("permission-mode-trigger").getAttribute(
        "data-permission-mode",
      ),
    ).toBe("plan");

    // Switch to Session Beta -> starts at defaults, then configure Low + Full access
    view.rerender(
      <QueryClientProvider client={createQueryClient()}>
        <SessionComposer
          mode="workspace"
          sessionId="ses_beta"
          onSubmit={onSubmit}
        />
      </QueryClientProvider>,
    );

    expect(
      screen.getByTestId("permission-mode-trigger").getAttribute(
        "data-permission-mode",
      ),
    ).toBe("default");

    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByRole("button", { name: "Low" }));
    fireEvent.click(screen.getByTestId("permission-mode-trigger"));
    fireEvent.click(
      document.querySelector(
        '[data-perm-id="fullManage"]',
      ) as HTMLButtonElement,
    );

    // Switch back to Session Alpha -> restores xHigh + Plan mode!
    view.rerender(
      <QueryClientProvider client={createQueryClient()}>
        <SessionComposer
          mode="workspace"
          sessionId="ses_alpha"
          onSubmit={onSubmit}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
      "Extra High",
    );
    expect(
      screen.getByTestId("permission-mode-trigger").getAttribute(
        "data-permission-mode",
      ),
    ).toBe("plan");

    // Full unmount & remount (e.g. navigating to Settings and back) -> Session Beta still remembers Low + Full access
    view.unmount();
    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_beta"
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
      "Low",
    );
    expect(
      screen.getByTestId("permission-mode-trigger").getAttribute(
        "data-permission-mode",
      ),
    ).toBe("fullManage");
  });

  it("reverts PermissionPopover UI state and shows permission-sync-error when sessions.setPermissionMode fails, and syncs on rayucode.permission.modeSync", async () => {
    const onChange = vi.fn();
    vi.spyOn(rpcClient, "callRpc").mockRejectedValueOnce(
      new Error("daemon rejected mode change"),
    );

    renderWithQuery(
      <PermissionPopover
        value="default"
        onChange={onChange}
        sessionId="ses_perm_fail"
        defaultOpen
      />,
    );

    const planOption = document.querySelector(
      '[data-perm-id="plan"]',
    ) as HTMLButtonElement;
    fireEvent.click(planOption);

    await waitFor(() => {
      expect(onChange).toHaveBeenNthCalledWith(1, "plan");
      expect(onChange).toHaveBeenNthCalledWith(2, "default");
      expect(screen.getByTestId("permission-sync-error").textContent).toContain(
        "daemon rejected mode change",
      );
    });

    // Host rayucode.permission.modeSync updates both defaultPermissionMode and session prefs
    useAppStore.getState().applyHostMessage({
      type: "rayucode.permission.modeSync",
      mode: "acceptEdits",
      isDefault: true,
    });
    expect(useAppStore.getState().defaultPermissionMode).toBe("acceptEdits");

    useAppStore.getState().applyHostMessage({
      type: "rayucode.permission.modeSync",
      sessionId: "ses_perm_fail",
      mode: "fullManage",
    });
    expect(
      useAppStore.getState().sessionPrefsBySession["ses_perm_fail"]
        ?.permissionMode,
    ).toBe("fullManage");
  });

  it("preserves prompt and attachments and clears optimistic live turn on pre-send model/permission failure, and only updates acknowledged sessionPrefs after ack", async () => {
    resetAllLiveTraces();
    useAppStore.setState({
      activeSessionId: "ses_presend_fail",
      route: "workspace",
      activeRoute: "workspace",
      sessionPrefsBySession: {
        ses_presend_fail: {
          modelId: "rayu:claude-sonnet-4-5",
          effort: "medium",
          permissionMode: "default",
        },
      },
      pendingSessionPrefsBySession: {},
    });

    const ackSpy = vi
      .spyOn(rpcClient, "requestHarnessAck")
      .mockRejectedValueOnce(
        new Error("The engine cannot apply this permission mode."),
      );

    const sampleImage = {
      name: "diagram.png",
      mediaType: "image/png" as const,
      data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      sizeBytes: 68,
    };

    const HarnessWrapper = () => {
      const submitComposer = useSubmitComposer();
      const [imgs, setImgs] = React.useState<
        Array<{
          name?: string;
          mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
          data: string;
          sizeBytes?: number;
        }>
      >([sampleImage]);
      return (
        <SessionComposer
          mode="workspace"
          sessionId="ses_presend_fail"
          images={imgs}
          onImagesChange={setImgs}
          permissionMode="plan"
          effort="high"
          onSubmit={async (payload) => {
            await submitComposer(payload, { sessionId: "ses_presend_fail" });
          }}
        />
      );
    };

    renderWithQuery(<HarnessWrapper />);

    expect(screen.getByTestId("composer-image-strip")).toBeTruthy();
    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "Verify pre-send rollback" },
    });
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      expect(ackSpy).toHaveBeenCalledTimes(1);
    });

    // Prompt and image attachments are restored after pre-send rejection
    await waitFor(() => {
      expect(
        (screen.getByTestId("composer-textarea") as HTMLTextAreaElement).value,
      ).toBe("Verify pre-send rollback");
      expect(screen.getByTestId("composer-image-strip")).toBeTruthy();
    });

    // Optimistic live turn is cleared so no phantom failed turn remains in Chat
    expect(
      useLiveTraceStore.getState().liveTurnsBySession["ses_presend_fail"],
    ).toBeUndefined();
    expect(
      useLiveTraceStore.getState().completedTurnsBySession[
        "ses_presend_fail"
      ] ?? [],
    ).toHaveLength(0);

    // Acknowledged sessionPrefs remain unchanged; requested changes stay pending until acked
    expect(
      useAppStore.getState().sessionPrefsBySession["ses_presend_fail"],
    ).toEqual({
      modelId: "rayu:claude-sonnet-4-5",
      effort: "medium",
      permissionMode: "default",
    });
    expect(
      useAppStore.getState().pendingSessionPrefsBySession["ses_presend_fail"],
    ).toEqual(
      expect.objectContaining({
        effort: "high",
        permissionMode: "plan",
      }),
    );

    // Next attempt succeeds -> updates acknowledged sessionPrefs and clears pendingSessionPrefs
    ackSpy.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByTestId("composer-submit-btn"));

    await waitFor(() => {
      expect(
        useAppStore.getState().sessionPrefsBySession["ses_presend_fail"],
      ).toEqual(
        expect.objectContaining({
          effort: "high",
          permissionMode: "plan",
        }),
      );
      expect(
        useAppStore.getState().pendingSessionPrefsBySession["ses_presend_fail"],
      ).toBeUndefined();
    });
  });

  it("restores prompt and image attachments on HomePage when stopped or failed before send", async () => {
    const sampleImage = {
      name: "mockup.png",
      mediaType: "image/png" as const,
      data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      sizeBytes: 68,
    };

    const ackSpy = vi
      .spyOn(rpcClient, "requestHarnessAck")
      .mockRejectedValueOnce(new Error("Model route rejected pre-send"));

    renderWithQuery(<HomePage userName="Rayu" />);

    const textarea = screen.getByTestId(
      "composer-textarea",
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "Draft prompt with image" },
    });

    // Simulate pasting an image into HomePage composer
    const file = new File(["png"], "mockup.png", { type: "image/png" });
    const OriginalFileReader = globalThis.FileReader;
    class MockFileReader {
      result = sampleImage.data;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.onload?.();
      }
    }
    globalThis.FileReader = MockFileReader as unknown as typeof FileReader;
    try {
      fireEvent.paste(textarea, {
        clipboardData: { files: [file] },
      });

      await waitFor(() => {
        expect(screen.getByTestId("composer-image-strip")).toBeTruthy();
      });

      fireEvent.click(screen.getByTestId("composer-submit-btn"));

      await waitFor(() => {
        expect(ackSpy).toHaveBeenCalledTimes(1);
      });

      // After pre-send failure, both prompt and image attachment strip are restored
      await waitFor(() => {
        expect(
          (screen.getByTestId("composer-textarea") as HTMLTextAreaElement)
            .value,
        ).toBe("Draft prompt with image");
        expect(screen.getByTestId("composer-image-strip")).toBeTruthy();
      });
    } finally {
      globalThis.FileReader = OriginalFileReader;
    }
  });

  it("displays Pending preference badges until acknowledged via rayucode.session.prefsSync, disables Fast service tiers when supportsFast is false, and keeps Cache TTL at Anthropic global scope", async () => {
    useAppStore.setState({
      activeSessionId: "ses_pending_ui",
      isStreamActive: true,
      sessionPrefsBySession: {
        ses_pending_ui: {
          modelId: "rayu:claude-sonnet-4-5",
          modelLabel: "Claude Sonnet 4.5",
          effort: "medium",
          permissionMode: "default",
          serviceTier: "auto",
        },
      },
      pendingSessionPrefsBySession: {
        ses_pending_ui: {
          modelId: "rayu:claude-opus-5-5",
          modelLabel: "Claude Opus 5.5",
          effort: "high",
          permissionMode: "plan",
          serviceTier: "priority",
        },
      },
    });

    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_pending_ui"
        isSubmitting
      />,
    );

    // Pending badges render on model/effort trigger and permission control
    expect(screen.getByTestId("model-effort-pending-badge").textContent).toBe(
      "Pending",
    );
    expect(screen.getByTestId("permission-pending-badge").textContent).toBe(
      "Pending",
    );

    // Open ModelEffortPopover to verify effort, model, and service tier pending badges + global Cache TTL label
    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    expect(screen.getByTestId("effort-pending-badge").textContent).toBe(
      "Pending",
    );
    expect(screen.getByTestId("model-pending-badge").textContent).toBe(
      "Pending",
    );
    expect(screen.getByTestId("service-tier-pending-badge").textContent).toBe(
      "Pending",
    );
    expect(screen.getByTestId("cache-ttl-selector").textContent).toContain(
      "Anthropic Prompt Cache TTL (Global)",
    );

    // Selecting Cache TTL never writes per-session cacheTtl into sessionPrefsBySession
    fireEvent.click(screen.getByTestId("cache-ttl-1h"));
    expect(
      useAppStore.getState().sessionPrefsBySession["ses_pending_ui"]?.cacheTtl,
    ).toBeUndefined();

    // Host broadcasts rayucode.session.prefsSync acknowledging all pending changes
    __dispatchHostMessageForTest({
      type: "rayucode.session.prefsSync",
      sessionId: "ses_pending_ui",
      acknowledged: {
        model: "rayu:claude-opus-5-5",
        effort: "high",
        permissionMode: "plan",
        serviceTier: "priority",
      },
      pending: {},
    });

    await waitFor(() => {
      expect(screen.queryByTestId("model-effort-pending-badge")).toBeNull();
      expect(screen.queryByTestId("permission-pending-badge")).toBeNull();
      expect(screen.queryByTestId("effort-pending-badge")).toBeNull();
      expect(screen.queryByTestId("model-pending-badge")).toBeNull();
      expect(screen.queryByTestId("service-tier-pending-badge")).toBeNull();
    });

    // Verify supportsFast === false disables Fast service tier options
    renderWithQuery(
      <ModelEffortPopover
        defaultOpen
        modelId="deepseek-v4-flash"
        modelLabel="DeepSeek V4 Flash"
        effort="medium"
        supportsFast={false}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
      />,
    );

    expect(
      (screen.getByTestId("service-tier-priority") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("service-tier-ultrafast") as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("service-tier-flex") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("service-tier-auto") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("retains last-good models and displays stale notice without publishing success when catalog is stale or refresh fails", async () => {
    const origCallRpc = rpcClient.callRpc;
    const rpcSpy = vi.spyOn(rpcClient, "callRpc");
    const toastErrorSpy = vi.spyOn(toast, "error");
    const toastSuccessSpy = vi.spyOn(toast, "success");

    rpcSpy.mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "settings.models.get") {
        return {
          defaultModel: "rayu:future-zenith-last-good",
          defaultEffort: "medium",
          serviceTier: "auto",
          cacheTtl: "5m",
          transport: "auto",
          roleOverrides: [],
          stale: true,
          message: "Showing last known models — refresh failed",
          routes: [
            {
              id: "future-zenith-last-good",
              model: "future-zenith-last-good",
              modelSpec: "rayu:future-zenith-last-good",
              provider: "rayu",
              apiMethod: "rayu",
              label: "Future Zenith Last Good",
              available: true,
            },
          ],
        };
      }
      if (method === "settings.models.refresh") {
        return {
          ok: false,
          message: "Rayu Cloud catalog refresh failed (503)",
          sources: { engine: "failed", hosted: "stale" },
          routes: [
            {
              id: "future-zenith-last-good",
              model: "future-zenith-last-good",
              modelSpec: "rayu:future-zenith-last-good",
              provider: "rayu",
              apiMethod: "rayu",
              label: "Future Zenith Last Good",
              available: true,
            },
          ],
        };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    try {
      renderWithQuery(
        <SessionComposer mode="workspace" sessionId="ses_stale_composer" />,
      );

      await waitFor(() => {
        expect(screen.getByTestId("model-effort-trigger").textContent).toContain(
          "Future Zenith Last Good",
        );
      });

      fireEvent.click(screen.getByTestId("model-effort-trigger"));
      fireEvent.click(screen.getByTestId("open-model-list-btn"));

      await waitFor(() => {
        expect(screen.getByTestId("model-catalog-stale-notice").textContent).toContain(
          "Showing last known models — refresh failed",
        );
        expect(
          screen.getByRole("option", { name: /Future Zenith Last Good/i }),
        ).toBeTruthy();
      });

      toastErrorSpy.mockClear();
      toastSuccessSpy.mockClear();
      fireEvent.click(screen.getByTestId("model-refresh-btn"));

      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(
          "Rayu Cloud catalog refresh failed (503)",
        );
        expect(screen.getByTestId("model-catalog-stale-notice").textContent).toContain(
          "Rayu Cloud catalog refresh failed (503)",
        );
      });
      expect(toastSuccessSpy).not.toHaveBeenCalled();
      expect(
        screen.getByRole("option", { name: /Future Zenith Last Good/i }),
      ).toBeTruthy();
    } finally {
      rpcSpy.mockRestore();
      toastErrorSpy.mockRestore();
      toastSuccessSpy.mockRestore();
    }
  });

  it("shows approval-required restricted models as clickable and opens the external request & policy form without switching models", () => {
    const posted: unknown[] = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => posted.push(msg),
      getState: () => undefined,
      setState: () => undefined,
    });
    const requestUrl =
      "https://rayucode.com/dashboard/models/request/uncensored-pro";
    const onSelectModel = vi.fn();

    try {
      renderWithQuery(
        <ModelEffortPopover
          defaultOpen
          initialStage="list"
          modelId="rayu:claude-sonnet-4-5"
          modelLabel="Claude Sonnet 4.5"
          effort="low"
          models={[
            {
              id: "claude-sonnet-4-5",
              modelSpec: "rayu:claude-sonnet-4-5",
              label: "Claude Sonnet 4.5",
              provider: "rayu",
              available: true,
            },
            {
              id: "uncensored-pro",
              modelSpec: "rayu:uncensored-pro",
              label: "Uncensored Pro",
              provider: "rayu",
              available: false,
              accessStatus: "request_required",
              requiresPolicy: true,
              requestUrl,
            },
          ]}
          onSelectModel={onSelectModel}
          onSelectEffort={vi.fn()}
        />,
      );

      expect(screen.getByTestId("model-group-approval")).toBeTruthy();
      fireEvent.click(screen.getByRole("option", { name: /Uncensored Pro/i }));
      expect(onSelectModel).not.toHaveBeenCalled();
      expect(screen.getByTestId("model-access-required-card")).toBeTruthy();

      fireEvent.click(screen.getByTestId("model-access-open-form-btn"));
      expect(posted).toContainEqual({
        type: "rayucode.editor.openExternal",
        url: requestUrl,
      });
    } finally {
      delete window.acquireVsCodeApi;
    }
  });

  it("falls back to safe HTTPS URL on invalid requestUrl scheme and awaits refresh before returning to list", async () => {
    const posted: unknown[] = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (msg: unknown) => posted.push(msg),
      getState: () => undefined,
      setState: () => undefined,
    });
    let resolveRefresh!: () => void;
    const onRefreshModels = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    try {
      renderWithQuery(
        <ModelEffortPopover
          defaultOpen
          initialStage="list"
          modelId="rayu:claude-sonnet-4-5"
          modelLabel="Claude Sonnet 4.5"
          effort="low"
          models={[
            {
              id: "claude-sonnet-4-5",
              modelSpec: "rayu:claude-sonnet-4-5",
              label: "Claude Sonnet 4.5",
              provider: "rayu",
              available: true,
            },
            {
              id: "uncensored-pro",
              modelSpec: "rayu:uncensored-pro",
              label: "Uncensored Pro",
              provider: "rayu",
              available: false,
              accessStatus: "policy_acceptance_required",
              requestUrl: "javascript:alert(1)",
            },
          ]}
          onSelectModel={vi.fn()}
          onSelectEffort={vi.fn()}
          onRefreshModels={onRefreshModels}
        />,
      );

      fireEvent.click(screen.getByRole("option", { name: /Uncensored Pro/i }));
      fireEvent.click(screen.getByTestId("model-access-open-form-btn"));
      expect(posted).toContainEqual({
        type: "rayucode.editor.openExternal",
        url: "https://rayucode.com/dashboard/models/request/uncensored-pro",
      });

      fireEvent.click(screen.getByTestId("model-access-refresh-btn"));
      expect(onRefreshModels).toHaveBeenCalledTimes(1);
      // Still on access card while refresh promise is pending
      expect(screen.getByTestId("model-access-required-card")).toBeTruthy();

      resolveRefresh();
      await waitFor(() => {
        expect(screen.getByTestId("model-list-card")).toBeTruthy();
      });
    } finally {
      delete window.acquireVsCodeApi;
    }
  });

  it("revalidates silently and coalesces on picker open for locked->allowed, hidden->allowed, revocation, and outage", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error");
    const toastWarningSpy = vi.spyOn(toast, "warning");
    let refreshCalls = 0;
    let refreshResponse: Record<string, unknown> = {
      ok: true,
      sources: { engine: "fresh", hosted: "fresh" },
      routeCount: 2,
      routes: [
        {
          id: "rayu:addon-alpha",
          model: "addon-alpha",
          modelSpec: "rayu:addon-alpha",
          provider: "rayu",
          apiMethod: "rayu",
          label: "Addon Alpha",
          available: true,
        },
        {
          id: "rayu:addon-hidden-new",
          model: "addon-hidden-new",
          modelSpec: "rayu:addon-hidden-new",
          provider: "rayu",
          apiMethod: "rayu",
          label: "Addon Hidden New",
          available: true,
        },
      ],
    };

    const origCallRpc = rpcClient.callRpc;
    const rpcSpy = vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "settings.models.get") {
        return {
          defaultModel: "rayu:addon-alpha",
          defaultEffort: "medium",
          serviceTier: "auto",
          cacheTtl: "5m",
          transport: "auto",
          roleOverrides: [],
          routes: [
            {
              id: "rayu:addon-alpha",
              model: "addon-alpha",
              modelSpec: "rayu:addon-alpha",
              provider: "rayu",
              apiMethod: "rayu",
              label: "Addon Alpha",
              available: false,
              accessStatus: "request_required",
            },
            {
              id: "rayu:addon-revoked",
              model: "addon-revoked",
              modelSpec: "rayu:addon-revoked",
              provider: "rayu",
              apiMethod: "rayu",
              label: "Addon Revoked",
              available: true,
            },
          ],
        };
      }
      if (method === "settings.models.refresh") {
        refreshCalls += 1;
        return refreshResponse;
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    try {
      renderWithQuery(
        <SessionComposer mode="workspace" sessionId="ses_addon_open" />,
      );

      await waitFor(() => {
        expect(screen.getByTestId("model-effort-trigger")).toBeTruthy();
      });
      expect(refreshCalls).toBe(0);

      // Opening the picker triggers one nonblocking silent refresh
      fireEvent.click(screen.getByTestId("model-effort-trigger"));
      fireEvent.click(screen.getByTestId("open-model-list-btn"));

      await waitFor(() => {
        expect(refreshCalls).toBe(1);
        // Hidden model appeared
        expect(screen.getByRole("option", { name: /Addon Hidden New/i })).toBeTruthy();
        // Locked model moved to authenticated/selectable (no approval group)
        expect(screen.queryByTestId("model-group-approval")).toBeNull();
        // Revoked model removed
        expect(screen.queryByRole("option", { name: /Addon Revoked/i })).toBeNull();
      });

      // Closing and immediately reopening within cooldown does NOT duplicate refresh
      fireEvent.click(screen.getByTestId("model-effort-trigger"));
      fireEvent.click(screen.getByTestId("model-effort-trigger"));
      expect(refreshCalls).toBe(1);

      // Manual refresh bypasses cooldown and handles outage gracefully with stale notice
      refreshResponse = {
        ok: false,
        message: "Hosted catalogs could not refresh. Keeping last known models.",
        sources: { engine: "failed", hosted: "stale" },
        routes: [
          {
            id: "rayu:addon-alpha",
            model: "addon-alpha",
            modelSpec: "rayu:addon-alpha",
            provider: "rayu",
            apiMethod: "rayu",
            label: "Addon Alpha",
            available: true,
          },
          {
            id: "rayu:addon-hidden-new",
            model: "addon-hidden-new",
            modelSpec: "rayu:addon-hidden-new",
            provider: "rayu",
            apiMethod: "rayu",
            label: "Addon Hidden New",
            available: true,
          },
        ],
      };
      fireEvent.click(screen.getByTestId("open-model-list-btn"));
      fireEvent.click(screen.getByTestId("model-refresh-btn"));

      await waitFor(() => {
        expect(refreshCalls).toBe(2);
        expect(screen.getByTestId("model-catalog-stale-notice")).toBeTruthy();
        expect(screen.getByRole("option", { name: /Addon Alpha/i })).toBeTruthy();
      });

      // Opening silent refresh produced no spurious error/warning toasts
      expect(toastWarningSpy).not.toHaveBeenCalled();
      expect(toastErrorSpy).toHaveBeenCalledTimes(1);
    } finally {
      rpcSpy.mockRestore();
      toastErrorSpy.mockRestore();
      toastWarningSpy.mockRestore();
    }
  });

  it("supports Orchestrator mode toggle in + menu, /mode validation, and /orchestrator [task] submission", async () => {
    const rpcSpy = vi
      .spyOn(rpcClient, "callRpc")
      .mockImplementation(async (method: string, params?: unknown) => {
        if (method === "sessions.setPermissionMode") {
          return {
            ok: true,
            mode: (params as { mode: string })?.mode ?? "orchestrator",
          } as never;
        }
        return { ok: true } as never;
      });
    const onSubmit = vi.fn();

    useAppStore.setState({
      activeSessionId: "ses_orch_vsc",
      sessionPrefsBySession: {
        ses_orch_vsc: { permissionMode: "default" },
      },
    });

    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_orch_vsc"
        onSubmit={onSubmit}
      />,
    );

    // 1. Toggle Orchestrator mode via + menu
    fireEvent.click(screen.getByTestId("composer-plus-trigger"));
    fireEvent.click(await screen.findByTestId("composer-toggle-orchestrator"));

    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith("sessions.setPermissionMode", {
        sessionId: "ses_orch_vsc",
        mode: "orchestrator",
      });
    });
    expect(
      useAppStore.getState().sessionPrefsBySession["ses_orch_vsc"]?.permissionMode,
    ).toBe("orchestrator");
    const textarea = screen.getByTestId("composer-textarea");
    expect(textarea.getAttribute("placeholder")).toContain("Orchestrator");

    // 2. Invalid `/mode` argument shows error and does NOT coerce to default
    rpcSpy.mockClear();
    fireEvent.change(textarea, { target: { value: "/mode bogus_mode" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByTestId("composer-command-banner").textContent).toContain(
        'Unknown permission mode "bogus_mode"',
      );
    });
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(
      useAppStore.getState().sessionPrefsBySession["ses_orch_vsc"]?.permissionMode,
    ).toBe("orchestrator");

    // 3. `/orchestrator <task>` sets orchestrator mode and immediately submits the task
    fireEvent.change(textarea, {
      target: { value: "/orchestrator Split backend and UI fixes" },
    });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith("sessions.setPermissionMode", {
        sessionId: "ses_orch_vsc",
        mode: "orchestrator",
      });
    });
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "Split backend and UI fixes",
          permissionMode: "orchestrator",
        }),
      );
    });
  });

  it("previews and cancels global Thinking before saving it independently of this chat", async () => {
    const onModel = vi.fn();
    const onMain = vi.fn();
    const onThinking = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: "Save rejected" })
      .mockResolvedValue({ ok: true });
    renderWithQuery(
      <ModelEffortPopover
        modelId="rayu:main"
        modelLabel="Main"
        effort="low"
        defaultOpen
        sessionId="chat-a"
        models={[
          {
            id: "main",
            label: "Main",
            provider: "rayu",
            supportedEfforts: ["low", "medium"],
            defaultEffort: "medium",
          },
          {
            id: "worker",
            label: "Worker",
            provider: "rayu",
            supportedEfforts: ["none", "high", "max"],
            defaultEffort: "high",
          },
        ]}
        supportsSubagentEffort
        subagentSessionOverride="inherit"
        subagentEffort="low"
        globalSubagentModel="rayu:worker"
        globalSubagentEffort="high"
        onSelectSubagentEffort={onThinking}
        onSelectSubagentModel={onModel}
        onSelectModel={onModel}
        onSelectEffort={onMain}
      />,
    );
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));
    const slider = () =>
      screen.getByRole("slider", { name: "Subagent thinking" });
    expect(slider().getAttribute("aria-valuetext")).toBe("Low");
    fireEvent.click(screen.getByTestId("subagent-scope-global"));
    expect(slider().getAttribute("aria-valuetext")).toBe("High");
    fireEvent.click(screen.getByRole("button", { name: "Max" }));
    expect(onThinking).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(slider().getAttribute("aria-valuetext")).toBe("High");
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    const save = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Save global default" }),
      );
    save();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Save rejected",
    );
    expect(onThinking).toHaveBeenCalledWith({
      scope: "global",
      effort: "none",
    });
    save();
    await waitFor(() =>
      expect(screen.queryByTestId("subagent-model-card")).toBeNull(),
    );
    expect(onThinking).toHaveBeenCalledTimes(2);
    expect(onModel).not.toHaveBeenCalled();
    expect(onMain).not.toHaveBeenCalled();
  });

  it("lets users switch to Subagent tab in ModelEffortPopover, toggle session/global scope, pick models or personas, and call settings.agents.setSubagentModel", async () => {
    const rpcSpy = vi
      .spyOn(rpcClient, "callRpc")
      .mockImplementation(async (method, params) => {
        if (method === "settings.models.get") {
          return {
            defaultModel: "rayu:claude-sonnet-4-6",
            defaultEffort: "medium",
            serviceTier: "auto",
            cacheTtl: "5m",
            transport: "auto",
            subagentModel: "rayu:claude-haiku-4-5",
            subagentSessionOverride: "rayu:claude-haiku-4-5",
            inheritModel: "rayu:claude-sonnet-4-6",
            roleOverrides: [
              {
                role: "swarm",
                label: "Swarm Workers",
                model: "rayu:claude-haiku-4-5",
                scope: "global",
              },
            ],
            profiles: [
              {
                name: "reviewer",
                model: "rayu:claude-haiku-4-5",
                effort: "low",
                description: "Code review worker",
                scope: "global",
              },
            ],
            routes: [
              {
                id: "claude-sonnet-4-6",
                model: "claude-sonnet-4-6",
                modelSpec: "rayu:claude-sonnet-4-6",
                provider: "rayu",
                label: "Claude Sonnet 4.6",
                available: true,
                supportedEfforts: ["low", "medium", "high"],
                defaultEffort: "medium",
              },
              {
                id: "claude-haiku-4-5",
                model: "claude-haiku-4-5",
                modelSpec: "rayu:claude-haiku-4-5",
                provider: "rayu",
                label: "Claude Haiku 4.5",
                available: true,
                supportedEfforts: ["low", "medium"],
                defaultEffort: "low",
              },
            ],
          } as never;
        }
        if (method === "settings.agents.setSubagentModel") {
          return {
            ok: true,
            model: (params as { model?: string })?.model ?? null,
            configuredDefault: null,
          } as never;
        }
        if (method === "capabilities.get") {
          return { commands: [], permissionModes: [] } as never;
        }
        if (method === "settings.providers.list") {
          return { providers: [] } as never;
        }
        if (method === "plugins.skills.list") {
          return { skills: [] } as never;
        }
        if (method === "settings.features.get") {
          return { voiceInput: false } as never;
        }
        if (method === "settings.models.refresh") {
          return { ok: true, routes: [] } as never;
        }
        return { ok: true } as never;
      });

    useAppStore.setState({
      activeSessionId: "ses_subagent_vsc",
      activeRoute: "workspace",
      accountStatus: {
        signedIn: true,
        authMethod: "oauth",
        email: "dev@example.com",
        windows: [],
      },
    });

    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_subagent_vsc"
        onSubmit={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("model-subagent-override-dot"),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));

    expect(screen.getByTestId("subagent-model-card")).toBeTruthy();
    expect(
      screen.getByTestId("subagent-scope-session").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("subagent-option-default").textContent).toMatch(
      /Use global default/i,
    );
    expect(screen.getByTestId("subagent-group-personas")).toBeTruthy();

    // Selecting persona in This chat scope passes sessionId + scope="session"
    fireEvent.click(screen.getByTestId("subagent-persona-reviewer"));
    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith("settings.agents.setSubagentModel", {
        model: "reviewer",
        scope: "session",
        sessionId: "ses_subagent_vsc",
      });
    });

    // Re-open, toggle Global scope, and preview a provider reset before explicitly saving
    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));
    fireEvent.click(screen.getByTestId("subagent-scope-global"));
    fireEvent.click(screen.getByTestId("subagent-option-default"));
    expect(rpcSpy).not.toHaveBeenCalledWith("settings.agents.setSubagentModel", {model: "default", scope: "global"});
    fireEvent.click(screen.getByRole("button", { name: "Save global default" }));
    await waitFor(() => {
      expect(rpcSpy).toHaveBeenCalledWith("settings.agents.setSubagentModel", {
        model: "default",
        scope: "global",
      });
    });

    // Re-open and click Manage roles -> navigates to Settings -> agents section
    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));
    fireEvent.click(screen.getByTestId("subagent-manage-roles-btn"));
    expect(useAppStore.getState().activeRoute).toBe("settings");
    expect(useAppStore.getState().activeSettingsSection).toBe("agents");
  });

  it("keeps session-only subagent overrides separate from Global scope in VS Code", async () => {
    vi.spyOn(rpcClient, "callRpc").mockImplementation(async (method) => {
      if (method === "settings.models.get") {
        return {
          defaultModel: "rayu:claude-sonnet-4-6",
          defaultEffort: "medium",
          serviceTier: "auto",
          cacheTtl: "5m",
          transport: "auto",
          subagentModel: "rayu:claude-haiku-4-5",
          globalSubagentModel: null,
          inheritModel: "rayu:claude-sonnet-4-6",
          roleOverrides: [
            {
              role: "swarm",
              label: "Swarm Workers",
              model: "rayu:claude-haiku-4-5",
              scope: "session",
            },
          ],
          profiles: [],
          routes: [
            {
              id: "claude-sonnet-4-6",
              model: "claude-sonnet-4-6",
              modelSpec: "rayu:claude-sonnet-4-6",
              provider: "rayu",
              label: "Claude Sonnet 4.6",
              available: true,
              supportedEfforts: ["low", "medium", "high"],
              defaultEffort: "medium",
            },
            {
              id: "claude-haiku-4-5",
              model: "claude-haiku-4-5",
              modelSpec: "rayu:claude-haiku-4-5",
              provider: "rayu",
              label: "Claude Haiku 4.5",
              available: true,
              supportedEfforts: ["low", "medium"],
              defaultEffort: "low",
            },
          ],
        } as never;
      }
      if (method === "capabilities.get") {
        return { commands: [], permissionModes: [] } as never;
      }
      if (method === "settings.providers.list") {
        return { providers: [] } as never;
      }
      if (method === "plugins.skills.list") {
        return { skills: [] } as never;
      }
      if (method === "settings.features.get") {
        return { voiceInput: false } as never;
      }
      if (method === "settings.models.refresh") {
        return { ok: true, routes: [] } as never;
      }
      return { ok: true } as never;
    });

    useAppStore.setState({
      activeSessionId: "ses_session_only_sub",
      activeRoute: "workspace",
      accountStatus: {
        signedIn: true,
        authMethod: "oauth",
        email: "dev@example.com",
        windows: [],
      },
    });

    renderWithQuery(
      <SessionComposer
        mode="workspace"
        sessionId="ses_session_only_sub"
        onSubmit={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("model-subagent-override-dot")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("model-effort-trigger"));
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));

    // Following main is a distinct rule even when no global override exists.
    expect(
      screen.getByTestId("subagent-effective-summary").textContent,
    ).toContain("Claude Haiku 4.5 · This chat");
    expect(screen.getByTestId("subagent-option-default").textContent).toMatch(
      /Use global default/i,
    );
    expect(screen.getByTestId("subagent-option-inherit").textContent).toMatch(/Follow main model/i);

    // Switching to Global tab must show provider default selected (not falsely checked on Haiku)
    fireEvent.click(screen.getByTestId("subagent-scope-global"));
    expect(
      screen
        .getByTestId("subagent-option-default")
        .getAttribute("aria-selected"),
    ).toBe("true");
  });
});
