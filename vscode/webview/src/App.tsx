import * as React from "react";
import {
  forgetRunningCompactions,
  noteContextFrame,
  readCompactionFrame,
} from "@rayu-dev/rayucode-message-ui";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import type { HostToWebviewMessage } from "@shared/vscodeProtocol";

import {
  ChatSkeleton,
  PluginsSkeleton,
  SectionErrorBoundary,
  SettingsSkeleton,
  SwarmSkeleton,
} from "@/components/ui";
import {
  ChatWorkspaceView,
  LiveTraceController,
  useLiveTraceStore,
} from "@/features/chat";
import {
  HomePage,
  SessionComposer,
  useSubmitComposer,
  type ComposerSubmitPayload,
} from "@/features/composer";
import { AgentMapDialog } from "@/features/agent-map";
import {
  BackgroundDockBar,
  BackgroundProcessDrawer,
} from "@/features/processes";
import { VscodeTelegramLinkObserver } from "@/features/remote";
import { AppShell, AuthWelcomeScreen, EngineBlockedGate } from "@/features/shell";
import {
  callRpc,
  isVsCodeWebview,
  onHostMessage,
  phoneControl,
  requestHarnessAck,
  useAppStore,
  type MidTurnMessageItem,
} from "@/lib";
import { postToHost } from "@/lib/rpc-client";

const PluginsView = React.lazy(() =>
  import("@/features/plugins").then((m) => ({ default: m.PluginsView })),
);
const SettingsView = React.lazy(() =>
  import("@/features/settings").then((m) => ({ default: m.SettingsView })),
);
const SwarmView = React.lazy(() =>
  import("@/features/swarm").then((m) => ({ default: m.SwarmView })),
);

function RoutePanel({
  title,
  fallback,
  children,
}: {
  title: string;
  fallback: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <SectionErrorBoundary title={title}>
      <React.Suspense fallback={fallback}>{children}</React.Suspense>
    </SectionErrorBoundary>
  );
}

/**
 * Ultra-lightweight dedicated Swarm Tab surface (`surface === "swarmTab"`).
 * Deliberately mounts ZERO chat `<LiveTraceController />`, ZERO `useLiveTraceStore`
 * subscriptions, and ZERO composer/session queries so token streaming in chat
 * never triggers reducer work or retains duplicate chat memory inside the Swarm tab.
 */
function SwarmTabApp() {
  const queryClient = useQueryClient();
  const daemonStatus = useAppStore((s) => s.daemonStatus);
  const authBypassed = useAppStore((s) => s.authBypassed);
  const authDialogOpen = useAppStore((s) => s.authDialogOpen);
  const setAuthBypassed = useAppStore((s) => s.setAuthBypassed);
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen);

  React.useEffect(() => {
    const unsubscribe = onHostMessage((msg: HostToWebviewMessage) => {
      if (msg.type === "rayucode.host.init") {
        if (msg.daemonStatus.state === "connected") {
          void queryClient.invalidateQueries({ queryKey: ["vscode-swarm"] });
        }
        return;
      }
      if (msg.type === "rayucode.daemon.statusChanged") {
        if (msg.status.state === "connected") {
          void queryClient.invalidateQueries({ queryKey: ["vscode-swarm"] });
        }
        return;
      }
      if (
        msg.type === "rayucode.config.changed" ||
        msg.type === "rayucode.models.changed"
      ) {
        void queryClient.invalidateQueries({
          queryKey: ["vscode-swarm", "models"],
        });
      }
    });
    return unsubscribe;
  }, [queryClient]);

  const isDaemonOffline =
    (daemonStatus.state === "disconnected" || daemonStatus.state === "error") &&
    !daemonStatus.reconnect &&
    !authBypassed;

  if (authDialogOpen || isDaemonOffline) {
    return (
      <EngineBlockedGate>
        <div
          data-testid={isDaemonOffline ? "rayu-offline-gate" : "rayu-auth-gate"}
          className="h-screen w-screen overflow-hidden bg-canvas"
        >
          <AuthWelcomeScreen
            onContinue={() => {
              setAuthDialogOpen(false);
              setAuthBypassed(true);
            }}
          />
        </div>
      </EngineBlockedGate>
    );
  }

  return (
    <main
      data-slot="vscode-swarm-tab-surface"
      data-testid="vscode-swarm-tab-surface"
      className="h-screen w-screen overflow-hidden bg-canvas"
    >
      <RoutePanel
        title="Swarm studio failed to load"
        fallback={<SwarmSkeleton />}
      >
        <SwarmView />
      </RoutePanel>
    </main>
  );
}

export function App() {
  const surface = useAppStore((s) => s.surface);
  if (surface === "swarmTab") {
    return <SwarmTabApp />;
  }
  return <WorkbenchApp />;
}

function WorkbenchApp() {
  const queryClient = useQueryClient();

  const activeRoute = useAppStore((s) => s.activeRoute);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const daemonStatus = useAppStore((s) => s.daemonStatus);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const authLoaded = useAppStore((s) => s.authLoaded);
  const authBypassed = useAppStore((s) => s.authBypassed);
  const authDialogOpen = useAppStore((s) => s.authDialogOpen);
  const backgroundDrawerOpen = useAppStore((s) => s.backgroundDrawerOpen);
  const isStreamActive = useAppStore((s) => s.isStreamActive);
  const midTurnMessagesBySession = useAppStore(
    (s) => s.midTurnMessagesBySession,
  );
  const pausedQueueSessions = useAppStore((s) => s.pausedQueueSessions);
  const pendingUserTurn = useAppStore((s) => s.pendingUserTurn);
  const liveSessionIds = useLiveTraceStore((s) => s.liveSessionIds);

  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const openNewChatDraft = useAppStore((s) => s.openNewChatDraft);
  const setActiveRoute = useAppStore((s) => s.setActiveRoute);
  const setAccountStatus = useAppStore((s) => s.setAccountStatus);
  const setAuthLoaded = useAppStore((s) => s.setAuthLoaded);
  const setAuthBypassed = useAppStore((s) => s.setAuthBypassed);
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen);
  const setBackgroundDrawerOpen = useAppStore((s) => s.setBackgroundDrawerOpen);
  const requestSessionSearchFocus = useAppStore(
    (s) => s.requestSessionSearchFocus,
  );
  const requestComposerFocus = useAppStore((s) => s.requestComposerFocus);

  // Name the editor tab after the open chat.
  const hostSurface = useAppStore((s) => s.surface);
  const editorTabTitle = useAppStore((s) =>
    s.activeRoute === "workspace" ? s.activeSessionTitle : null,
  );
  React.useEffect(() => {
    if (hostSurface !== "editorPanel") return;
    postToHost({
      type: "rayucode.ui.titleChanged",
      title: editorTabTitle?.slice(0, 300) ?? null,
    });
  }, [editorTabTitle, hostSurface]);

  // Hydrate Rayu Cloud / account status immediately on mount (never blocked on daemon connection).
  React.useEffect(() => {
    if (authLoaded) return;
    let cancelled = false;
    void callRpc("settings.account.get")
      .then((account) => {
        if (cancelled) return;
        setAccountStatus(account);
        setAuthLoaded(true);
        if (account.signedIn) {
          setAuthBypassed(false);
          setAuthDialogOpen(false);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setAuthLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [
    authLoaded,
    setAccountStatus,
    setAuthBypassed,
    setAuthDialogOpen,
    setAuthLoaded,
  ]);

  // Handle host commands and query invalidations pushed from Extension Host.
  React.useEffect(() => {
    const MODEL_AND_PROVIDER_KEYS = [
      ["composer", "model-settings"],
      ["composer", "providers"],
      ["settings", "models"],
      ["settings", "providers"],
      ["agents", "models"],
      ["models"],
    ] as const;

    const invalidateModelAndProviderQueries = () => {
      for (const queryKey of MODEL_AND_PROVIDER_KEYS) {
        void queryClient.invalidateQueries({ queryKey });
      }
    };

    let catalogFlushTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingCatalogGlobal = false;
    const pendingCatalogSessions = new Set<string>();

    const flushCatalogInvalidation = () => {
      catalogFlushTimer = null;
      const isGlobal = pendingCatalogGlobal;
      const sessionIds = [...pendingCatalogSessions];
      pendingCatalogGlobal = false;
      pendingCatalogSessions.clear();

      if (isGlobal || sessionIds.length === 0) {
        invalidateModelAndProviderQueries();
        return;
      }

      for (const prefix of [
        ["composer", "model-settings"],
        ["settings", "models"],
        ["agents", "models"],
        ["models"],
      ] as const) {
        void queryClient.invalidateQueries({
          queryKey: prefix,
          predicate: (query) => {
            const session = query.queryKey.at(-1);
            return (
              session === "global" ||
              session === prefix.at(-1) ||
              (typeof session === "string" && sessionIds.includes(session))
            );
          },
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["composer", "providers"] });
      void queryClient.invalidateQueries({ queryKey: ["settings", "providers"] });
    };

    const scheduleCatalogInvalidation = (
      targetSessionIds: readonly string[],
      isGlobal: boolean,
    ) => {
      const activeSid = useAppStore.getState().activeSessionId;
      if (!isGlobal) {
        const hasMatchingActive = Boolean(
          activeSid && targetSessionIds.includes(activeSid),
        );
        const hasGlobalToken = targetSessionIds.includes("global");
        if (activeSid && !hasMatchingActive && !hasGlobalToken) {
          return;
        }
        if (hasGlobalToken) {
          pendingCatalogGlobal = true;
        } else {
          for (const sid of targetSessionIds) {
            if (sid) pendingCatalogSessions.add(sid);
          }
        }
      } else {
        pendingCatalogGlobal = true;
      }

      if (catalogFlushTimer !== null) return;
      catalogFlushTimer = setTimeout(flushCatalogInvalidation, 16);
    };

    const accountIdentityKey = (account: {
      signedIn?: boolean;
      authMethod?: string;
      userId?: string;
      email?: string;
    }): string =>
      JSON.stringify([
        Boolean(account.signedIn),
        account.authMethod ?? "none",
        account.userId ?? null,
        account.email ?? null,
      ]);
    let lastAccountIdentityKey: string | null = null;

    const unsubscribe = onHostMessage((msg: HostToWebviewMessage) => {
      const rawMsg = msg as
        | HostToWebviewMessage
        | {
            type: "rayucode.catalog.changed";
            sessionId?: string;
            sessionIds?: string[];
            credentialsChanged?: boolean;
          };
      if (msg.type === "rayucode.host.init") {
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
        void queryClient.invalidateQueries({ queryKey: ["processes"] });
        void queryClient.invalidateQueries({
          queryKey: ["workspace", "ledger"],
        });
        if (msg.accountStatus) {
          lastAccountIdentityKey = accountIdentityKey(msg.accountStatus);
          queryClient.setQueryData(["settings", "account"], msg.accountStatus);
          queryClient.setQueryData(
            ["shell", "account", "status"],
            msg.accountStatus,
          );
          invalidateModelAndProviderQueries();
        } else if (msg.daemonStatus.state === "connected") {
          invalidateModelAndProviderQueries();
        }
        return;
      }
      if (msg.type === "rayucode.account.changed") {
        const nextIdentityKey = accountIdentityKey(msg.account);
        const identityChanged = nextIdentityKey !== lastAccountIdentityKey;
        lastAccountIdentityKey = nextIdentityKey;
        queryClient.setQueryData(["settings", "account"], msg.account);
        queryClient.setQueryData(["shell", "account", "status"], msg.account);
        if (identityChanged) {
          invalidateModelAndProviderQueries();
        }
        return;
      }
      if (msg.type === "rayucode.harness.frame") {
        noteContextFrame(msg.frame);
        if (readCompactionFrame(msg.frame)) {
          void queryClient.invalidateQueries({ queryKey: ["agent-map", "context"] });
        }
        return;
      }
      if (msg.type === "rayucode.daemon.statusChanged") {
        if (msg.status.state === "connected") {
          invalidateModelAndProviderQueries();
          void queryClient.invalidateQueries({ queryKey: ["sessions"] });
          void queryClient.invalidateQueries({ queryKey: ["chat", "history"] });
          void queryClient.invalidateQueries({ queryKey: ["processes"] });
          void queryClient.invalidateQueries({
            queryKey: ["workspace", "ledger"],
          });
          void queryClient.invalidateQueries({ queryKey: ["settings", "config"] });
        } else {
          forgetRunningCompactions();
        }
        return;
      }
      if (
        rawMsg.type === "rayucode.catalog.changed" ||
        rawMsg.type === "rayucode.models.changed"
      ) {
        const singleSession =
          "sessionId" in rawMsg && typeof rawMsg.sessionId === "string"
            ? rawMsg.sessionId.trim()
            : "";
        const listSessions =
          "sessionIds" in rawMsg && Array.isArray(rawMsg.sessionIds)
            ? rawMsg.sessionIds.filter(
                (id): id is string => typeof id === "string" && id.trim().length > 0,
              )
            : [];
        const ids = [
          ...listSessions,
          ...(singleSession ? [singleSession] : []),
        ];
        const isGlobal =
          Boolean(rawMsg.credentialsChanged) ||
          ids.length === 0 ||
          ids.includes("global");
        scheduleCatalogInvalidation(ids, isGlobal);
        return;
      }
      if (msg.type === "rayucode.config.changed") {
        invalidateModelAndProviderQueries();
        void queryClient.invalidateQueries({ queryKey: ["settings", "features"] });
        void queryClient.invalidateQueries({ queryKey: ["settings", "config"] });
        return;
      }
      if (msg.type === "rayucode.processes.snapshot") {
        void queryClient.invalidateQueries({ queryKey: ["processes"] });
        return;
      }
      if (msg.type === "rayucode.fileChanges.updated") {
        void queryClient.invalidateQueries({ queryKey: ["changes"] });
        return;
      }
      if (msg.type === "rayucode.workspaces.changed") {
        void queryClient.invalidateQueries({ queryKey: ["composer"] });
        void queryClient.invalidateQueries({ queryKey: ["changes"] });
        void queryClient.invalidateQueries({
          queryKey: ["workspace", "ledger"],
        });
        return;
      }
      if (msg.type === "rayucode.workspaces.ledgerChanged") {
        queryClient.setQueryData(["workspace", "ledger"], msg.ledger);
        void queryClient.invalidateQueries({ queryKey: ["sessions"] });
        return;
      }
      if (
        msg.type === "rayucode.session.prefsSync" ||
        msg.type === "rayucode.permission.modeSync"
      ) {
        useAppStore.getState().applyHostMessage(msg);
        return;
      }
      if (msg.type === "rayucode.host.command") {
        if (msg.command === "newSession") {
          openNewChatDraft({
            workingDir: useAppStore.getState().activeProjectPath,
          });
          requestComposerFocus();
        } else if (msg.command === "openBackgroundProcesses") {
          setBackgroundDrawerOpen(true);
        } else if (
          msg.command === "sendSelection" ||
          msg.command === "focusComposer"
        ) {
          setActiveRoute(
            useAppStore.getState().activeSessionId ? "workspace" : "home",
          );
          requestComposerFocus();
        } else if (msg.command === "resumeSession") {
          requestSessionSearchFocus();
        } else if (msg.command === "connectPhone") {
          useAppStore.getState().openSettingsSection("phone");
          phoneControl.connect();
        } else if (msg.command === "openSession") {
          const { sessionId } = (msg.payload ?? {}) as { sessionId?: unknown };
          if (typeof sessionId === "string" && sessionId) {
            useAppStore.getState().setActiveSession(sessionId);
            setActiveRoute("workspace");
          }
        }
      }
    });

    return () => {
      if (catalogFlushTimer !== null) {
        clearTimeout(catalogFlushTimer);
        catalogFlushTimer = null;
      }
      unsubscribe();
    };
  }, [
    openNewChatDraft,
    queryClient,
    requestComposerFocus,
    requestSessionSearchFocus,
    setActiveRoute,
    setBackgroundDrawerOpen,
  ]);

  const submitComposer = useSubmitComposer();
  const handleWorkspaceSubmit = React.useCallback(
    async (
      payload: ComposerSubmitPayload,
      targetSessionId?: string | null,
    ) => {
      await submitComposer(
        payload,
        targetSessionId ? { sessionId: targetSessionId } : undefined,
      );
    },
    [submitComposer],
  );

  const drainingSessionsRef = React.useRef(new Set<string>());

  const handleDrainQueuedMessage = React.useCallback(
    async (item: MidTurnMessageItem) => {
      const state = useAppStore.getState();
      const sessionPrefs = {
        ...state.sessionPrefsBySession[item.sessionId],
        ...state.pendingSessionPrefsBySession[item.sessionId],
      };
      const project = state.workspaces.find(
        (workspace) => workspace.path === item.workingDir,
      );
      const modelSpec = item.modelSpec ?? sessionPrefs.modelId;
      const apiMethod = item.apiMethod ?? sessionPrefs.apiMethod;
      const effort = item.effort ?? sessionPrefs.effort;
      const serviceTier = item.serviceTier ?? sessionPrefs.serviceTier;
      const permissionMode =
        item.permissionMode ??
        sessionPrefs.permissionMode ??
        state.defaultPermissionMode ??
        "default";
      drainingSessionsRef.current.add(item.sessionId);
      try {
        await submitComposer(
          {
            prompt: item.text,
            images: item.images,
            project: project?.name ?? "workspace",
            workingDir: item.workingDir,
            checkout: project?.branch ?? "",
            modelId: modelSpec ?? "",
            modelSpec,
            modelLabel: sessionPrefs.modelLabel ?? modelSpec ?? "",
            apiMethod,
            effort,
            serviceTier,
            cacheTtl: item.cacheTtl,
            permissionMode,
            editorSelection: item.editorSelection ?? null,
            selectionIncluded: Boolean(item.editorSelection),
          },
          { sessionId: item.sessionId },
        );
      } catch (error) {
        state.setQueuePausedForSession(item.sessionId, true);
        state.addMidTurnMessage(item, true);
        toast.error(
          error instanceof Error
            ? error.message
            : "Could not send the queued message.",
        );
      } finally {
        drainingSessionsRef.current.delete(item.sessionId);
      }
    },
    [submitComposer],
  );

  // Focus-switch-proof mid-turn queue drainer across ALL sessions in the store.
  React.useEffect(() => {
    for (const [sid, messages] of Object.entries(midTurnMessagesBySession)) {
      if (!sid || !messages || messages.length === 0) continue;
      if (pausedQueueSessions[sid]) continue;
      if (liveSessionIds[sid]) continue;
      if (pendingUserTurn?.sessionId === sid) continue;
      if (drainingSessionsRef.current.has(sid)) continue;
      if (!messages.some((m) => m.mode === "queue")) continue;
      const nextQueued = useAppStore.getState().shiftNextQueuedMessage(sid);
      if (nextQueued) {
        void handleDrainQueuedMessage(nextQueued);
      }
    }
  }, [
    handleDrainQueuedMessage,
    liveSessionIds,
    midTurnMessagesBySession,
    pausedQueueSessions,
    pendingUserTurn,
  ]);

  const handleWorkspaceStop = React.useCallback(
    (targetSessionId?: string | null) => {
      const state = useAppStore.getState();
      const sessionId = targetSessionId ?? state.activeSessionId;
      if (!sessionId) return;
      state.setQueuePausedForSession(sessionId, true);
      void requestHarnessAck({ req: "cancel", session_id: sessionId }).catch(
        (error) => {
          toast.error(
            error instanceof Error
              ? error.message
              : "Rayu could not stop the turn.",
          );
        },
      );
    },
    [],
  );

  const isDaemonOffline =
    (daemonStatus.state === "disconnected" || daemonStatus.state === "error") &&
    !daemonStatus.reconnect &&
    !authBypassed;
  const isSignedOutGate =
    isVsCodeWebview() &&
    authLoaded &&
    !accountStatus?.signedIn &&
    !authBypassed;
  const showAuthGate = authDialogOpen || isSignedOutGate || isDaemonOffline;

  const renderRoute = () => {
    switch (activeRoute) {
      case "home":
        return (
          <RoutePanel title="Home failed to render" fallback={<ChatSkeleton />}>
            <HomePage
              onSelectSession={(sid) => {
                setActiveSession(sid);
              }}
            />
          </RoutePanel>
        );

      case "workspace":
        return (
          <RoutePanel
            title="Chat workspace failed to render"
            fallback={<ChatSkeleton />}
          >
            <ChatWorkspaceView
              sessionId={activeSessionId}
              backgroundDockSlot={<BackgroundDockBar />}
              composerSlot={
                <SessionComposer
                  mode="workspace"
                  sessionId={activeSessionId}
                  isSubmitting={isStreamActive}
                  onSubmit={(payload) =>
                    handleWorkspaceSubmit(payload, activeSessionId)
                  }
                  onStop={() => handleWorkspaceStop(activeSessionId)}
                />
              }
            />
          </RoutePanel>
        );

      case "plugins":
        return (
          <RoutePanel
            title="Plugins & MCP failed to load"
            fallback={<PluginsSkeleton />}
          >
            <PluginsView />
          </RoutePanel>
        );

      case "swarm":
        return (
          <RoutePanel
            title="Swarm studio failed to load"
            fallback={<SwarmSkeleton />}
          >
            <SwarmView />
          </RoutePanel>
        );

      case "settings":
      case "agents":
      case "automations":
      case "remote":
        return (
          <RoutePanel
            title="Settings failed to load"
            fallback={<SettingsSkeleton />}
          >
            <SettingsView />
          </RoutePanel>
        );

      case "changes":
      default:
        return activeSessionId ? (
          <RoutePanel
            title="Chat workspace failed to render"
            fallback={<ChatSkeleton />}
          >
            <ChatWorkspaceView
              sessionId={activeSessionId}
              backgroundDockSlot={<BackgroundDockBar />}
              composerSlot={
                <SessionComposer
                  mode="workspace"
                  sessionId={activeSessionId}
                  isSubmitting={isStreamActive}
                  onSubmit={(payload) =>
                    handleWorkspaceSubmit(payload, activeSessionId)
                  }
                  onStop={() => handleWorkspaceStop(activeSessionId)}
                />
              }
            />
          </RoutePanel>
        ) : (
          <RoutePanel title="Home failed to render" fallback={<ChatSkeleton />}>
            <HomePage
              onSelectSession={(sid) => {
                setActiveSession(sid);
              }}
            />
          </RoutePanel>
        );
    }
  };

  return (
    <>
      <LiveTraceController />
      <VscodeTelegramLinkObserver />
      <AgentMapDialog />
      {showAuthGate ? (
        <EngineBlockedGate>
          <div
            data-testid={isDaemonOffline ? "rayu-offline-gate" : "rayu-auth-gate"}
            className="h-screen w-screen overflow-hidden bg-canvas"
          >
            <AuthWelcomeScreen
              onContinue={() => {
                setAuthDialogOpen(false);
                if (
                  !useAppStore.getState().accountStatus?.signedIn ||
                  isDaemonOffline
                ) {
                  setAuthBypassed(true);
                }
              }}
            />
          </div>
        </EngineBlockedGate>
      ) : (
        <AppShell
          backgroundDockSlot={
            activeRoute === "workspace" ? undefined : <BackgroundDockBar />
          }
          backgroundDrawerSlot={
            <BackgroundProcessDrawer
              open={backgroundDrawerOpen}
              onOpenChange={setBackgroundDrawerOpen}
              onClose={() => setBackgroundDrawerOpen(false)}
            />
          }
        >
          {renderRoute()}
        </AppShell>
      )}
    </>
  );
}

export default App;
