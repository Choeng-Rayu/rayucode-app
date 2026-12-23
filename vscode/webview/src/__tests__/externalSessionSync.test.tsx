import * as React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummaryView } from "@shared/vscodeProtocol";

import { HomePage } from "@/features/composer";
import { ImportSessionsDialog, SidebarProjectsPane } from "@/features/shell";
import { createQueryClient, useAppStore } from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

function renderWithQuery(ui: React.ReactElement) {
  const client = createQueryClient();
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

const CODEX_SYNTHETIC_SESSION: SessionSummaryView = {
  sessionId: "codex_desktop:01a20cda-5903-7ce3-978b-9c5b6a3938f0",
  title: "Codex Desktop API Audit",
  status: "idle",
  workingDir: "/workspace/rayucode-v2",
  updatedAtMs: Date.now() - 60_000,
  source: "codex_desktop",
  sourceTool: "codex",
  externalSessionId: "01a20cda-5903-7ce3-978b-9c5b6a3938f0",
  externalPath: "/home/rayu/.codex/sessions/rollout-audit.jsonl",
  imported: false,
};

const MATERIALIZED_CODEX_SESSION: SessionSummaryView = {
  ...CODEX_SYNTHETIC_SESSION,
  sessionId: "imported_codex_desktop_01a20cda-5903-7ce3-978b-9c5b6a3938f0",
  imported: true,
};

describe("Cross-platform external session import & open flow (Codex / Claude Code)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      surface: "editorPanel",
      route: "home",
      activeRoute: "home",
      activeSessionId: null,
      activeSessionTitle: null,
      activeProjectPath: "/workspace/rayucode-v2",
      workspaces: [
        {
          name: "rayucode-v2",
          path: "/workspace/rayucode-v2",
          branch: "main",
          isPrimary: true,
        },
      ],
      workspaceLedger: null,
      sessionPrefsBySession: {},
    });
  });

  it("HomePage imports unimported codex_desktop sessions BEFORE calling sessions.attach", async () => {
    const rpcOrder: string[] = [];
    const attachedIds: string[] = [];
    const origCallRpc = rpcClient.callRpc;

    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      rpcOrder.push(method);
      if (method === "sessions.list") {
        return {
          sessions: [CODEX_SYNTHETIC_SESSION],
          activeSessionId: null,
        };
      }
      if (method === "sessions.importExternal") {
        return {
          sessions: [MATERIALIZED_CODEX_SESSION],
          skipped: [],
        };
      }
      if (method === "sessions.attach") {
        attachedIds.push(String(params?.sessionId ?? ""));
        return { session: MATERIALIZED_CODEX_SESSION };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    const onSelectSession = vi.fn();
    renderWithQuery(<HomePage userName="Rayu" onSelectSession={onSelectSession} />);

    const btn = await screen.findByTestId(
      `home-recent-session-${CODEX_SYNTHETIC_SESSION.sessionId}`,
    );
    fireEvent.click(btn);

    await waitFor(() => {
      expect(attachedIds).toEqual([MATERIALIZED_CODEX_SESSION.sessionId]);
    });
    expect(rpcOrder.indexOf("sessions.importExternal")).toBeGreaterThan(-1);
    expect(rpcOrder.indexOf("sessions.importExternal")).toBeLessThan(
      rpcOrder.indexOf("sessions.attach"),
    );
    expect(attachedIds).not.toContain(CODEX_SYNTHETIC_SESSION.sessionId);
    expect(onSelectSession).toHaveBeenCalledWith(
      MATERIALIZED_CODEX_SESSION.sessionId,
    );
    expect(useAppStore.getState().activeSessionId).toBe(
      MATERIALIZED_CODEX_SESSION.sessionId,
    );
  });

  it("SidebarProjectsPane surfaces sidebar-import-error-banner and NEVER attaches synthetic codex_desktop ID when import fails", async () => {
    const attachedIds: string[] = [];
    const origCallRpc = rpcClient.callRpc;

    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "sessions.list") {
        return {
          sessions: [CODEX_SYNTHETIC_SESSION],
          activeSessionId: null,
        };
      }
      if (method === "workspace.listFolders") {
        return {
          folders: [
            {
              name: "rayucode-v2",
              path: "/workspace/rayucode-v2",
              branch: "main",
              isPrimary: true,
            },
          ],
        };
      }
      if (method === "workspace.ledger.get") {
        return {
          version: 1,
          openFolderPaths: ["/workspace/rayucode-v2"],
          workspaces: [],
          pinnedSessionIds: [],
          archivedSessionIds: [],
          sessionWorkspaceOverrides: {},
        };
      }
      if (method === "sessions.importExternal") {
        return {
          sessions: [],
          skipped: [
            {
              source: "codex_desktop",
              externalSessionId: CODEX_SYNTHETIC_SESSION.externalSessionId!,
              reason: "not_found",
              message: "Session rollout file missing on disk",
            },
          ],
        };
      }
      if (method === "sessions.attach") {
        attachedIds.push(String(params?.sessionId ?? ""));
        return { session: CODEX_SYNTHETIC_SESSION };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    renderWithQuery(<SidebarProjectsPane />);

    const [row] = await screen.findAllByText("Codex Desktop API Audit");
    fireEvent.click(row);

    const banner = await screen.findByTestId("sidebar-import-error-banner");
    expect(banner.textContent).toContain("Session rollout file missing on disk");
    expect(attachedIds).toEqual([]);
    expect(useAppStore.getState().activeSessionId).toBeNull();
  });

  it("SidebarProjectsPane imports and attaches materialized session ID when selecting an unimported Codex session", async () => {
    const attachedIds: string[] = [];
    const origCallRpc = rpcClient.callRpc;

    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "sessions.list") {
        return {
          sessions: [CODEX_SYNTHETIC_SESSION],
          activeSessionId: null,
        };
      }
      if (method === "workspace.listFolders") {
        return {
          folders: [
            {
              name: "rayucode-v2",
              path: "/workspace/rayucode-v2",
              branch: "main",
              isPrimary: true,
            },
          ],
        };
      }
      if (method === "workspace.ledger.get") {
        return {
          version: 1,
          openFolderPaths: ["/workspace/rayucode-v2"],
          workspaces: [],
          pinnedSessionIds: [],
          archivedSessionIds: [],
          sessionWorkspaceOverrides: {},
        };
      }
      if (method === "sessions.importExternal") {
        return {
          sessions: [MATERIALIZED_CODEX_SESSION],
          skipped: [],
        };
      }
      if (method === "sessions.attach") {
        attachedIds.push(String(params?.sessionId ?? ""));
        return { session: MATERIALIZED_CODEX_SESSION };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    renderWithQuery(<SidebarProjectsPane />);

    const [row] = await screen.findAllByText("Codex Desktop API Audit");
    fireEvent.click(row);

    await waitFor(() => {
      expect(attachedIds).toEqual([MATERIALIZED_CODEX_SESSION.sessionId]);
    });
    expect(screen.queryByTestId("sidebar-import-error-banner")).toBeNull();
    expect(useAppStore.getState().activeSessionId).toBe(
      MATERIALIZED_CODEX_SESSION.sessionId,
    );
  });

  it("SidebarProjectsPane shows external source pills across workspaces, fetches targeted source on click, and shows row spinner while importing", async () => {
    const OTHER_WORKSPACE_CODEX: SessionSummaryView = {
      ...CODEX_SYNTHETIC_SESSION,
      sessionId: "codex_desktop:other-ws-1",
      externalSessionId: "other-ws-1",
      title: "Other Workspace Codex Session",
      workingDir: "/workspace/other-repo",
    };
    const DEEP_CODEX: SessionSummaryView = {
      ...CODEX_SYNTHETIC_SESSION,
      sessionId: "codex:deep-codex-2",
      externalSessionId: "deep-codex-2",
      source: "codex",
      title: "Deep Codex Zstd Session",
      workingDir: "/workspace/other-repo",
    };
    const listCalls: Array<Record<string, unknown> | undefined> = [];
    let resolveImport!: (value: {
      sessions: SessionSummaryView[];
      skipped: never[];
    }) => void;
    const origCallRpc = rpcClient.callRpc;

    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "sessions.list") {
        listCalls.push(params);
        if (
          Array.isArray(params?.sources) &&
          params.sources.includes("codex")
        ) {
          return {
            sessions: [OTHER_WORKSPACE_CODEX, DEEP_CODEX],
            activeSessionId: null,
          };
        }
        return {
          sessions: [OTHER_WORKSPACE_CODEX],
          activeSessionId: null,
        };
      }
      if (method === "workspace.listFolders") {
        return {
          folders: [
            {
              name: "rayucode-v2",
              path: "/workspace/rayucode-v2",
              branch: "main",
              isPrimary: true,
            },
          ],
        };
      }
      if (method === "workspace.ledger.get") {
        return {
          version: 1,
          openFolderPaths: ["/workspace/rayucode-v2"],
          workspaces: [
            {
              id: "ws_current",
              name: "rayucode-v2",
              path: "/workspace/rayucode-v2",
              canonicalPath: "/workspace/rayucode-v2",
              sessionIds: [],
            },
            {
              id: "ws_other",
              name: "other-repo",
              path: "/workspace/other-repo",
              canonicalPath: "/workspace/other-repo",
              sessionIds: [],
            },
          ],
          pinnedSessionIds: [],
          archivedSessionIds: [],
          sessionWorkspaceOverrides: {},
        };
      }
      if (method === "sessions.importExternal") {
        return new Promise<{ sessions: SessionSummaryView[]; skipped: never[] }>(
          (resolve) => {
            resolveImport = resolve;
          },
        );
      }
      if (method === "sessions.attach") {
        return { session: MATERIALIZED_CODEX_SESSION };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    renderWithQuery(<SidebarProjectsPane />);

    // Even though current workspace (/workspace/rayucode-v2) has no Codex sessions,
    // the Codex filter pill MUST be discoverable via globalSourceCounts.
    const codexPill = await screen.findByTestId("sidebar-source-filter-codex");
    fireEvent.click(codexPill);

    await waitFor(() => {
      expect(
        listCalls.some(
          (call) =>
            Array.isArray(call?.sources) && call.sources.includes("codex"),
        ),
      ).toBe(true);
      expect(screen.getAllByText("Deep Codex Zstd Session")).toBeTruthy();
    });

    fireEvent.click(screen.getAllByText("Deep Codex Zstd Session").at(-1)!);
    await screen.findByTestId("session-row-loading-codex:deep-codex-2");

    resolveImport({
      sessions: [
        {
          ...DEEP_CODEX,
          sessionId: "imported_codex_deep-codex-2",
          imported: true,
        },
      ],
      skipped: [],
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("session-row-loading-codex:deep-codex-2"),
      ).toBeNull();
    });
  });

  it("ImportSessionsDialog renders error state with Retry and recovers when scan succeeds", async () => {
    let attempts = 0;
    const origCallRpc = rpcClient.callRpc;

    vi.spyOn(rpcClient, "callRpc").mockImplementation((async (
      method: string,
      params?: Record<string, unknown>,
    ) => {
      if (method === "sessions.listExternalProjects") {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Bridge temporarily unavailable");
        }
        return {
          projects: [
            {
              id: "proj_claude",
              source: "claude_desktop",
              name: "Core Engine",
              workingDir: "/workspace/core-engine",
              sessionCount: 1,
              sessions: [CODEX_SYNTHETIC_SESSION],
            },
          ],
        };
      }
      return origCallRpc(method as never, params as never);
    }) as typeof rpcClient.callRpc);

    renderWithQuery(
      <ImportSessionsDialog open={true} onOpenChange={vi.fn()} />,
    );

    const errBanner = await screen.findByTestId("import-sessions-error");
    expect(errBanner.textContent).toContain("Bridge temporarily unavailable");

    fireEvent.click(screen.getByTestId("import-sessions-retry"));

    await waitFor(() => {
      expect(attempts).toBe(2);
      expect(screen.getByTestId("import-project-card-Core Engine")).toBeTruthy();
    });
  });
});
