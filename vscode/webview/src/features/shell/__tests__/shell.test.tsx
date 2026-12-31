import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "sonner";

import {
  BrandLogo,
  BRAND_LOGO_KEYS,
  MermaidDiagramSvg,
  NavGlyph,
  RayuProcessingMark,
  TechFileBadge,
  UsageRingSvg,
} from "@/components/ui";
import {
  AppShell,
  AuthWelcomeScreen,
  DaemonBanner,
  EMOJI_PRESETS,
  EngineButton,
  ProjectIconPicker,
  SidebarProjectsPane,
  StatusBarPill,
  resolveFormFactorFromWidth,
} from "@/features/shell";
import { TurnActions } from "@/features/chat";
import {
  __setMockAccountStateForTest,
  callRpc,
  createQueryClient,
  createStreamBatcher,
  installVsCodePolarityObserver,
  mediaUrl,
  setMediaBaseUri,
  useAppStore,
} from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

function renderWithQuery(ui: React.ReactElement) {
  const client = createQueryClient();
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("RayuCode VS Code UI Shell & Design System (Wave 2B)", () => {
  beforeEach(() => {
    useAppStore.setState({
      surface: "editorPanel",
      route: "home",
      activeRoute: "home",
      activeSettingsSection: "account",
      theme: "auto",
      accent: "green",
      sidebarCollapsed: false,
      mobileSidebarOpen: false,
      backgroundDrawerOpen: false,
    });
  });

  it("resolves responsive dual-form-factor breakpoints (<560 compact, 560-959 medium, >=960 wide)", () => {
    expect(resolveFormFactorFromWidth(360)).toBe("compact");
    expect(resolveFormFactorFromWidth(559)).toBe("compact");
    expect(resolveFormFactorFromWidth(560)).toBe("medium");
    expect(resolveFormFactorFromWidth(800)).toBe("medium");
    expect(resolveFormFactorFromWidth(960)).toBe("wide");
    expect(resolveFormFactorFromWidth(1440)).toBe("wide");
  });

  it("renders Wide Editor Panel AppShell (>=960px) with slimmed 2-item rail, bottom Settings button, and no IDE-duplicated chrome", async () => {
    const postSpy = vi.spyOn(rpcClient, "postToHost");
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1280,
    });

    renderWithQuery(
      <AppShell>
        <div data-testid="stage-child">Hello Workspace</div>
      </AppShell>,
    );

    expect(
      screen.getByTestId("app-shell").getAttribute("data-form-factor"),
    ).toBe("wide");
    expect(screen.getByTestId("rail-nav-home")).toBeTruthy();
    expect(screen.getByTestId("rail-nav-plugins")).toBeTruthy();
    expect(screen.getByTestId("rail-nav-settings")).toBeTruthy();
    expect(screen.queryByTestId("rail-nav-swarm")).toBeNull();
    expect(screen.queryByTestId("rail-nav-automations")).toBeNull();
    expect(screen.queryByTestId("rail-nav-changes")).toBeNull();
    expect(screen.queryByTestId("rail-nav-remote")).toBeNull();
    expect(screen.queryByTestId("six-icon-strip")).toBeNull();
    expect(screen.getByTestId("stage-child")).toBeTruthy();

    // TopBar provides 1-click Open Browser and Open Terminal actions in VS Code
    fireEvent.click(screen.getByTestId("topbar-open-browser"));
    expect(postSpy).toHaveBeenCalledWith({
      type: "rayucode.editor.openSimpleBrowser",
    });
    fireEvent.click(screen.getByTestId("topbar-open-terminal"));
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "rayucode.editor.openTerminal" }),
    );
    postSpy.mockClear();

    fireEvent.click(screen.getByTestId("rail-nav-settings"));
    expect(useAppStore.getState().activeRoute).toBe("settings");

    // Cmd/Ctrl+J must pass through to native VS Code instead of posting openTerminal
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(postSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "rayucode.editor.openTerminal" }),
    );
    postSpy.mockRestore();
  });

  it("renders Compact Docked Sidebar AppShell (<560px) with CompactTopBar browser/terminal buttons and sessions drawer without inspector or changes buttons", () => {
    const postSpy = vi.spyOn(rpcClient, "postToHost");
    useAppStore.setState({ surface: "sidebar" });
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 360,
    });

    renderWithQuery(
      <AppShell>
        <div data-testid="compact-child">Sidebar Chat</div>
      </AppShell>,
    );

    expect(
      screen.getByTestId("app-shell").getAttribute("data-form-factor"),
    ).toBe("compact");
    expect(screen.getByTestId("compact-top-bar")).toBeTruthy();
    expect(screen.getByTestId("compact-expand-editor-panel")).toBeTruthy();
    expect(screen.queryByTestId("compact-inspector-trigger")).toBeNull();
    expect(screen.queryByTestId("compact-changes-trigger")).toBeNull();

    fireEvent.click(screen.getByTestId("compact-open-browser"));
    expect(postSpy).toHaveBeenCalledWith({
      type: "rayucode.editor.openSimpleBrowser",
    });
    fireEvent.click(screen.getByTestId("compact-open-terminal"));
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "rayucode.editor.openTerminal" }),
    );

    fireEvent.click(screen.getByTestId("compact-sessions-drawer-trigger"));
    expect(screen.getByTestId("slide-over-sessions-drawer")).toBeTruthy();
    expect(screen.queryByTestId("slide-over-inspector-sheet")).toBeNull();
    postSpy.mockRestore();
  });

  it("renders all 33 BrandLogo SVGs, RayuProcessingMark, NavGlyph, UsageRingSvg, TechFileBadge, and MermaidDiagramSvg", () => {
    expect(BRAND_LOGO_KEYS.length).toBe(33);

    renderWithQuery(
      <div>
        {BRAND_LOGO_KEYS.map((key) => (
          <BrandLogo key={key} name={key} />
        ))}
        <RayuProcessingMark />
        <NavGlyph icon="home" />
        <UsageRingSvg />
        <TechFileBadge path="src/main.rs" />
        <TechFileBadge path="src/App.tsx" />
        <MermaidDiagramSvg source={"flowchart LR\n  A[Webview] --> B[Host]"} />
      </div>,
    );

    expect(screen.getByText("RS")).toBeTruthy();
    expect(screen.getByText("TX")).toBeTruthy();
  });

  it("constructs ProjectIconPicker 12 emoji presets via String.fromCodePoint and updates selection", () => {
    expect(EMOJI_PRESETS.length).toBe(12);
    const onChange = vi.fn();

    renderWithQuery(
      <ProjectIconPicker
        value={{ iconKind: "icon", iconValue: "folder", iconColor: "folder" }}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByTestId("project-icon-picker-trigger"));
    fireEvent.click(screen.getByTestId("project-emoji-rocket"));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        iconKind: "emoji",
        iconValue: String.fromCodePoint(0x1f680),
      }),
    );
  });

  it("syncs VS Code body polarity classes (vscode-light / vscode-dark / vscode-high-contrast) to root dataset", async () => {
    document.body.className = "vscode-light";
    const unsub = installVsCodePolarityObserver();

    expect(document.documentElement.getAttribute("data-resolved-theme")).toBe(
      "light",
    );

    document.body.className = "vscode-dark vscode-high-contrast";
    await waitFor(() => {
      expect(document.documentElement.getAttribute("data-resolved-theme")).toBe(
        "dark",
      );
      expect(document.documentElement.getAttribute("data-hc")).toBe("true");
    });

    unsub();
  });

  it("executes typed RPC calls against mock-vscode-bridge when acquireVsCodeApi is absent", async () => {
    const ping = await callRpc("daemon.ping");
    expect(ping.ok).toBe(true);

    const sessions = await callRpc("sessions.list", { includeArchived: false });
    expect(sessions.sessions.length).toBeGreaterThan(0);

    const created = await callRpc("sessions.create", {
      workingDir: "/workspace/rayucode-v2",
    });
    expect(created.session.sessionId).toMatch(/^ses_/);
  });

  it("bounds queued stream items and keeps their order when frames and timers stall", () => {
    const batches: number[][] = [];
    const batcher = createStreamBatcher<number>((items) => batches.push(items));
    const burst = Array.from({ length: 600 }, (_, i) => i);
    burst.forEach(batcher.push);
    expect(batches.map((items) => items.length)).toEqual([256, 256]);
    batcher.flushNow();
    batcher.push(600);
    batcher.dispose();
    batcher.flushNow();
    expect(batches.flat()).toEqual(burst);
  });

  it("batches rapid stream items in createStreamBatcher and resolves mediaUrl paths", () => {
    const flushed: string[][] = [];
    const batcher = createStreamBatcher<string>((items) => {
      flushed.push(items);
    }, 16);

    batcher.push("a");
    batcher.push("b");
    batcher.flushNow();
    expect(flushed).toEqual([["a", "b"]]);
    batcher.dispose();

    setMediaBaseUri("vscode-webview-resource://rayu/media");
    expect(mediaUrl("rayu-fox.png")).toBe(
      "vscode-webview-resource://rayu/media/rayu-fox.png",
    );
  });

  it("renders Desktop-matched AuthWelcomeScreen with browser waiting flow, localhost fallback, cancel, sign-up, manual API key & callback URL, and Open workspace bypass", async () => {
    const postSpy = vi.spyOn(rpcClient, "postToHost");
    const signedOut = __setMockAccountStateForTest({
      signedIn: false,
      authMethod: "none",
      signingIn: false,
      pendingAuthUrl: null,
      pendingMode: null,
      displayName: undefined,
      email: undefined,
      windows: [],
    });
    useAppStore.setState({
      accountStatus: signedOut,
      authLoaded: true,
      authBypassed: false,
      daemonStatus: { state: "connected", capabilities: [] },
    });

    const onContinue = vi.fn();
    renderWithQuery(<AuthWelcomeScreen onContinue={onContinue} />);

    expect(screen.getByTestId("auth-welcome-screen")).toBeTruthy();
    expect(screen.getByText("Welcome to RayuCode")).toBeTruthy();
    expect(screen.getByText("Sign in or create an account")).toBeTruthy();
    // Engine offline strip stays hidden when daemon is connected
    expect(screen.queryByTestId("auth-daemon-offline-strip")).toBeNull();

    // Sign up opens external sign-up page
    fireEvent.click(screen.getByTestId("auth-signup-btn"));
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.editor.openExternal",
        url: "https://rayucode.com/sign-up",
      }),
    );

    // Log in -> Waiting state -> Copy sign-in link -> Use localhost fallback -> Cancel
    fireEvent.click(screen.getByTestId("auth-signin-browser"));
    await waitFor(() => {
      expect(screen.getByTestId("auth-waiting-card")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("copy-signin-link-btn"));
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.editor.copy",
        text: expect.stringContaining("/vscode-login?state="),
      }),
    );

    fireEvent.click(screen.getByTestId("auth-loopback-fallback-btn"));
    await waitFor(() => {
      expect(
        useAppStore.getState().accountStatus?.pendingAuthUrl ?? "",
      ).toContain("/cli-login?port=");
    });

    fireEvent.click(screen.getByTestId("auth-cancel-signin-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("auth-waiting-card")).toBeNull();
    });

    // Connect manually: API Key rejects invalid prefix, Get API key opens dashboard, valid key succeeds
    fireEvent.click(screen.getByTestId("auth-switch-apikey"));
    expect(screen.getByTestId("manual-auth-panel")).toBeTruthy();

    fireEvent.click(screen.getByTestId("auth-get-apikey-link"));
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rayucode.editor.openExternal",
        url: "https://rayucode.com/dashboard/api-keys",
      }),
    );

    fireEvent.change(screen.getByTestId("manual-apikey-input"), {
      target: { value: "invalid_key" },
    });
    fireEvent.click(screen.getByTestId("manual-submit-apikey"));
    expect(await screen.findByTestId("auth-error-message")).toBeTruthy();

    // Callback URL tab accepts vscode:// deep-link callback
    fireEvent.click(screen.getByTestId("manual-tab-callback"));
    fireEvent.change(screen.getByTestId("manual-callback-input"), {
      target: {
        value: "vscode://rayucode.rayucode/auth?code=test_code&state=test_state",
      },
    });
    fireEvent.click(screen.getByTestId("manual-submit-callback"));
    await waitFor(() => {
      expect(useAppStore.getState().accountStatus?.signedIn).toBe(true);
    });
    expect(onContinue).toHaveBeenCalledTimes(1);

    // Open workspace bypass
    fireEvent.click(screen.getByTestId("auth-continue-byok"));
    expect(useAppStore.getState().authBypassed).toBe(true);
    postSpy.mockRestore();
  });

  it("shows compact offline engine strip with Run Doctor only when daemon is disconnected", async () => {
    useAppStore.setState({
      daemonStatus: {
        state: "disconnected",
        capabilities: [],
        error: "Socket unavailable",
      },
    });

    renderWithQuery(<AuthWelcomeScreen />);
    expect(screen.getByTestId("auth-daemon-offline-strip")).toBeTruthy();

    fireEvent.click(screen.getByTestId("auth-run-doctor"));
    await waitFor(() => {
      expect(screen.getByText("Rayu Daemon Socket")).toBeTruthy();
    });
  });

  it("shows a download, and starts the engine with the one button of the offline strip", async () => {
    useAppStore.setState({
      daemonStatus: {
        state: "downloading",
        capabilities: [],
        downloadProgress: 42,
        downloadPhase: "downloading",
        downloadVersion: "3.1.0",
        statusMessage: "Downloading Rayu engine 3.1.0 (42%, 12.0 MB / 28.5 MB) — please wait...",
      },
    });

    renderWithQuery(
      <div>
        <DaemonBanner />
        <StatusBarPill />
        <AuthWelcomeScreen />
      </div>,
    );

    expect(screen.getByTestId("auth-daemon-downloading-strip")).toBeTruthy();
    expect(screen.getByTestId("auth-daemon-progress-bar")).toBeTruthy();
    expect(screen.getByTestId("daemon-banner-progress")).toBeTruthy();
    expect(screen.getAllByText(/Downloading Rayu engine 3\.1\.0/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("status-bar-pill").textContent).toContain("Installing 42%");

    act(() => {
      useAppStore.setState({
        daemonStatus: {
          state: "error",
          capabilities: [],
          error: "Rayu CLI missing",
        },
      });
    });

    const strip = within(screen.getByTestId("auth-daemon-offline-strip"));
    expect(strip.getAllByRole("button").map((b) => b.textContent)).toEqual(["Run Doctor", "Start engine"]);
    fireEvent.click(strip.getByTestId("engine-btn"));
    await waitFor(() => {
      expect(useAppStore.getState().daemonStatus.state).toBe("connected");
    });

    // Background release updates keep live sessions connected while showing progress
    act(() => {
      useAppStore.setState({
        daemonStatus: {
          state: "connected",
          capabilities: [],
          downloadProgress: 60,
          downloadPhase: "downloading",
          downloadVersion: "3.1.0",
          statusMessage: "Downloading Rayu engine 3.1.0 (60%) — please wait...",
        },
      });
    });
    expect(screen.getByTestId("daemon-banner-progress")).toBeTruthy();
    expect(screen.getByTestId("status-bar-pill").textContent).toContain("Updating 60%");
  });

  it("gets a new engine when the old one does not start, and looks for updates when it runs", async () => {
    const off = { state: "error" as const, capabilities: [], error: "It is broken" };
    const on = { state: "connected" as const, capabilities: [], version: "3.0.139" };
    const rpc = vi.spyOn(rpcClient, "callRpc").mockImplementation((async (method: string) =>
      method === "daemon.restart" ? off : on) as typeof rpcClient.callRpc);
    useAppStore.setState({ daemonStatus: off });
    renderWithQuery(<EngineButton />);

    fireEvent.click(screen.getByText("Start engine"));
    expect(await screen.findByText("Check for updates")).toBeTruthy();
    expect(rpc.mock.calls.map(([method]) => method)).toEqual(["daemon.restart", "daemon.updateEngine"]);

    rpc.mockClear();
    fireEvent.click(screen.getByText("Check for updates"));
    await waitFor(() => expect(rpc.mock.calls.map(([method]) => method)).toEqual(["daemon.updateEngine"]));
    rpc.mockRestore();
  });

  it("posts beside: true from TopBar and CompactTopBar pop-out actions, and offers no second copy from the editor tab", () => {
    const postSpy = vi.spyOn(rpcClient, "postToHost");

    // 1. Wide TopBar on sidebar surface -> openEditorPanel includes beside: true
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1280,
    });
    useAppStore.setState({
      surface: "sidebar",
      route: "workspace",
      activeRoute: "workspace",
      activeSessionId: "ses_abc",
    });

    const { unmount } = renderWithQuery(
      <AppShell>
        <div>Sidebar Stage</div>
      </AppShell>,
    );

    const openBesideBtn = screen.getByTestId("topbar-open-editor-panel");
    expect(openBesideBtn.getAttribute("aria-label")).toBe("Open Beside Editor");
    fireEvent.click(openBesideBtn);
    expect(postSpy).toHaveBeenCalledWith({
      type: "rayucode.ui.openEditorPanel",
      route: "workspace",
      sessionId: "ses_abc",
      beside: true,
    });
    unmount();

    // 2. The editor tab offers no way to open a second copy of itself
    postSpy.mockClear();
    useAppStore.setState({
      surface: "editorPanel",
      route: "workspace",
      activeRoute: "workspace",
      activeSessionId: "ses_abc",
    });

    const { unmount: unmountEditor } = renderWithQuery(
      <AppShell>
        <div>Editor Panel Stage</div>
      </AppShell>,
    );

    expect(screen.queryByTestId("topbar-focus-sidebar")).toBeNull();
    expect(screen.queryByTestId("topbar-open-editor-panel")).toBeNull();
    unmountEditor();

    // 3. CompactTopBar on sidebar surface -> expand button posts beside: true
    postSpy.mockClear();
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 360,
    });
    useAppStore.setState({
      surface: "sidebar",
      route: "workspace",
      activeRoute: "workspace",
      activeSessionId: "ses_abc",
    });

    renderWithQuery(
      <AppShell>
        <div>Compact Stage</div>
      </AppShell>,
    );

    const compactExpandBtn = screen.getByTestId("compact-expand-editor-panel");
    expect(compactExpandBtn.getAttribute("aria-label")).toBe(
      "Open Beside Editor",
    );
    fireEvent.click(compactExpandBtn);
    expect(postSpy).toHaveBeenCalledWith({
      type: "rayucode.ui.openEditorPanel",
      route: "workspace",
      sessionId: "ses_abc",
      beside: true,
    });

    postSpy.mockRestore();
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1280,
    });
  });

  it("persists { route, sessionId } via setWebviewState on editorPanel navigation for WebviewPanelSerializer", () => {
    const savedStates: unknown[] = [];
    const prevAcquire = window.acquireVsCodeApi;
    window.acquireVsCodeApi = () => ({
      postMessage: () => {},
      getState: () => undefined,
      setState: (state: unknown) => {
        savedStates.push(state);
      },
    });

    try {
      useAppStore.setState({
        surface: "editorPanel",
        route: "home",
        activeRoute: "home",
        activeSessionId: null,
      });

      useAppStore.getState().setActiveSession("ses_persist_1", "Persisted");
      expect(savedStates[savedStates.length - 1]).toEqual({
        route: "workspace",
        sessionId: "ses_persist_1",
      });

      useAppStore.getState().setActiveRoute("plugins");
      expect(savedStates[savedStates.length - 1]).toEqual({
        route: "plugins",
        sessionId: "ses_persist_1",
      });

      useAppStore.getState().setActiveRoute("swarm");
      expect(useAppStore.getState().activeRoute).toBe("settings");
      expect(useAppStore.getState().activeSettingsSection).toBe("swarm");
      expect(savedStates[savedStates.length - 1]).toEqual({
        route: "settings",
        sessionId: "ses_persist_1",
      });

      // Sidebar surface should NOT write editorPanel serializer state
      const countBeforeSidebar = savedStates.length;
      useAppStore.setState({ surface: "sidebar" });
      useAppStore.getState().setActiveRoute("settings");
      expect(savedStates.length).toBe(countBeforeSidebar);
    } finally {
      window.acquireVsCodeApi = prevAcquire;
    }
  });

  it("shows a running session on its closed project", async () => {
    const origCallRpc = rpcClient.callRpc;
    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      const base = await origCallRpc(method as never, params as never);
      if (method !== "sessions.list") return base;
      return {
        sessions: [
          {
            sessionId: "ses_busy",
            title: "<cwd>/workspace/rayucode-v2",
            workingDir: "/workspace/rayucode-v2",
            status: "running",
            updatedAtMs: Date.now(),
          },
        ],
      };
    }) as typeof rpcClient.callRpc);

    renderWithQuery(<SidebarProjectsPane />);
    const row = await screen.findByTestId("session-row-ses_busy");
    expect(row.textContent).toContain("Untitled chat");
    const group = row.closest('[data-testid^="project-group-"]')!;
    expect(group.querySelector('[data-testid^="project-running-"]')).toBeNull();

    const name = group.getAttribute("data-testid")!.replace("project-group-", "");
    fireEvent.click(screen.getByText(name));
    await waitFor(() => {
      expect(
        screen.getByTestId(`project-running-${name}`).getAttribute("aria-label"),
      ).toBe("1 chat is working");
    });
    expect(screen.queryByTestId("session-row-ses_busy")).toBeNull();

    // Open it again: the choice is saved and later tests read it.
    fireEvent.click(screen.getByText(name));
    await screen.findByTestId("session-row-ses_busy");
    vi.restoreAllMocks();
  });

  it("restores an archived chat, and forks a whole chat or one up to a turn", async () => {
    const origCallRpc = rpcClient.callRpc;
    const rpcSpy = vi.spyOn(rpcClient, "callRpc");
    rpcSpy.mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "sessions.list") {
        const base = await origCallRpc(method as never, params as never);
        const sessions = (
          base as { sessions: Array<Record<string, unknown>> }
        ).sessions;
        return {
          sessions: [
            ...sessions,
            {
              sessionId: "ses_archived_local",
              title: "Locally Archived Session",
              workingDir: "/workspace/rayucode-v2",
              status: "idle",
              updatedAtMs: Date.now() - 120_000,
              archived: true,
            },
          ],
        };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    try {
      renderWithQuery(
        <div>
          <SidebarProjectsPane />
          <TurnActions
            sessionId="ses_1"
            turnId="turn_1"
            upToMessageIndex={3}
            upToMessageId="msg_3"
            responseMarkdown="Completed verification"
            timestamp="just now"
          />
        </div>,
      );

      await waitFor(() => {
        expect(screen.getByTestId("sidebar-new-session-btn")).toBeTruthy();
      });

      const archivedToggle = await screen.findByText(/^Archived \(/);
      const menuButtons = screen.getAllByLabelText(/^More for chat/);
      fireEvent.keyDown(menuButtons[0]!, { key: "Enter" });
      expect(await screen.findByText(/^Fork chat$/)).toBeTruthy();
      const turnForkBtn = screen.getByTestId("turn-fork-turn_1");
      expect(turnForkBtn).toBeTruthy();
      fireEvent.click(turnForkBtn);
      await waitFor(() => {
        expect(rpcSpy).toHaveBeenCalledWith("sessions.fork", {
          sessionId: "ses_1",
          upToMessageIndex: 3,
          upToMessageId: "msg_3",
        });
      });

      fireEvent.keyDown(menuButtons[0]!, { key: "Escape" });
      fireEvent.click(archivedToggle);
      fireEvent.click(
        await screen.findByLabelText("Restore chat Locally Archived Session"),
      );
      await waitFor(() => {
        expect(rpcSpy).toHaveBeenCalledWith("sessions.archive", {
          sessionId: "ses_archived_local",
          archived: false,
        });
      });
    } finally {
      rpcSpy.mockRestore();
    }
  });

  it("archives one chat or a whole project, and Undo brings them back", async () => {
    window.localStorage?.clear();
    const chat = (id: string, minutes: number) => ({
      sessionId: id,
      title: `Chat ${id}`,
      workingDir: "/w/shop",
      status: "idle",
      updatedAtMs: Date.now() - minutes * 60_000,
    });
    const rpcSpy = vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
    ) =>
      method === "sessions.list"
        ? { sessions: [chat("a", 1), chat("b", 2)] }
        : method === "workspace.listFolders"
          ? { folders: [{ name: "shop", path: "/w/shop", isPrimary: true }] }
          : method === "sessions.archive"
            ? { ok: true }
            : null) as never);
    const archived = () =>
      rpcSpy.mock.calls
        .filter(([method]) => method === "sessions.archive")
        .map(([, params]) => params);
    useAppStore.setState({
      activeSessionId: "a",
      activeDraft: null,
      workspaceLedger: null,
      workspaces: [{ name: "shop", path: "/w/shop", isPrimary: true }],
    });
    try {
      renderWithQuery(
        <div>
          <SidebarProjectsPane />
          <Toaster />
        </div>,
      );
      const project = await screen.findByTestId("project-group-shop");
      fireEvent.click(
        await within(project).findByLabelText("Archive chat Chat a"),
      );
      expect(await screen.findByText('Archived "Chat a"')).toBeTruthy();
      expect(useAppStore.getState().activeSessionId).toBeNull();
      fireEvent.click(screen.getByText("Undo"));
      await waitFor(() =>
        expect(archived().at(-1)).toEqual({ sessionId: "a", archived: false }),
      );

      fireEvent.keyDown(within(project).getByLabelText("Options for shop"), {
        key: "Enter",
      });
      fireEvent.click(await screen.findByText("Archive chats"));
      expect(await screen.findByText("Archived 2 chats in shop")).toBeTruthy();
      expect(archived().slice(-2)).toEqual([
        { sessionId: "a", archived: true },
        { sessionId: "b", archived: true },
      ]);
    } finally {
      rpcSpy.mockRestore();
    }
  });

  it("shows all chats again when the search is closed", async () => {
    renderWithQuery(<SidebarProjectsPane />);
    const toggle = await screen.findByTestId("sidebar-search-toggle");
    fireEvent.click(toggle);
    fireEvent.change(screen.getByTestId("sidebar-search-input"), {
      target: { value: "no such chat" },
    });
    expect(await screen.findByText("No matching chats")).toBeTruthy();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.queryByText("No matching chats")).toBeNull(),
    );
    fireEvent.click(toggle);
    expect(
      (screen.getByTestId("sidebar-search-input") as HTMLInputElement).value,
    ).toBe("");
  });

  it("preserves mounted child component state when resizing across 560px and 960px form-factor breakpoints (C4)", () => {
    let mountCount = 0;
    function StatefulProbe() {
      const [value, setValue] = React.useState("initial");
      React.useEffect(() => {
        mountCount += 1;
      }, []);
      return (
        <button
          type="button"
          data-testid="stateful-probe"
          onClick={() => setValue("dirty-plan-mode")}
        >
          {value}
        </button>
      );
    }

    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 360,
    });

    renderWithQuery(
      <AppShell>
        <StatefulProbe />
      </AppShell>,
    );

    expect(
      screen.getByTestId("app-shell").getAttribute("data-form-factor"),
    ).toBe("compact");
    fireEvent.click(screen.getByTestId("stateful-probe"));
    expect(screen.getByTestId("stateful-probe").textContent).toBe(
      "dirty-plan-mode",
    );
    expect(mountCount).toBe(1);

    act(() => {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: 720,
      });
      window.dispatchEvent(new Event("resize"));
    });
    expect(
      screen.getByTestId("app-shell").getAttribute("data-form-factor"),
    ).toBe("medium");
    expect(screen.getByTestId("stateful-probe").textContent).toBe(
      "dirty-plan-mode",
    );
    expect(mountCount).toBe(1);

    act(() => {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: 1280,
      });
      window.dispatchEvent(new Event("resize"));
    });
    expect(
      screen.getByTestId("app-shell").getAttribute("data-form-factor"),
    ).toBe("wide");
    expect(screen.getByTestId("stateful-probe").textContent).toBe(
      "dirty-plan-mode",
    );
    expect(mountCount).toBe(1);
  });

  it("offers one restart for a newer version, at each width", () => {
    const call = vi.spyOn(rpcClient, "callRpc").mockResolvedValue({ ok: true } as never);
    const { daemonStatus } = useAppStore.getState();
    const setWidth = (innerWidth: number) =>
      act(() => {
        Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: innerWidth });
        window.dispatchEvent(new Event("resize"));
      });
    renderWithQuery(<AppShell>Chat</AppShell>);
    expect(screen.queryByTestId("restart-to-update")).toBeNull();
    act(() => useAppStore.setState({ daemonStatus: { ...daemonStatus, newerExtension: "3.0.33" } }));
    for (const width of [360, 720, 1280]) {
      setWidth(width);
      expect(screen.getAllByRole("button", { name: "Restart to update" })).toHaveLength(1);
    }
    act(() => useAppStore.setState({ sidebarCollapsed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    expect(call).toHaveBeenLastCalledWith("extension.restart");
    act(() => useAppStore.setState({ daemonStatus }));
    call.mockRestore();
  });
});
