import * as React from "react";
import {
  deriveSidebarTree,
  formatActiveProductLabel,
  formatSessionSourceLabel,
  pathComparisonKey,
  sessionSourceToFilterGroup,
  type SessionSourceFilter,
  type SidebarSessionLike,
  type SidebarWorkspaceLike,
} from "@rayu-dev/rayucode-session-core/client";
import {
  AgentChatList,
  AgentChatMark,
  AgentChatsToggle,
  agentFailed,
  AGENTS_SHOWN,
  filterSessionsByWords,
  groupAgentChats,
  sidebarTreeQuery,
  splitAgentTitle,
} from "@rayu-dev/rayucode-message-ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AppWindow,
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  GitFork,
  Loader2,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  SquarePlus,
  X,
} from "lucide-react";
import type {
  ProjectIconView,
  SessionSearchHitView,
  SessionSourceTool,
  SessionSummaryView,
  WorkspaceFolderView,
} from "@shared/vscodeProtocol";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { RunStatusPulse } from "@/components/ui/rayu-symbols";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  reconcileStaleLiveTurnForSession,
  reconcileStaleLiveTurnsFromSessions,
  useLiveTraceStore,
} from "@/features/chat";
import {
  type ExternalSessionOpenTarget,
  parseSyntheticExternalSessionId,
  resolveSessionForOpen,
  useAppStore,
} from "@/lib";
import { toast } from "sonner";
import { requireOperation } from "@/lib/operation-result";
import { callRpc, postToHost } from "@/lib/rpc-client";
import { basenameOf, cn, formatRelativeTime } from "@/lib/utils";

import { AgentSourceBadge, AgentSourceIcon } from "./AgentSourceBadge";
import { ImportSessionsDialog } from "./ImportSessionsDialog";
import {
  ProjectIconPicker,
  toProjectIconSpec,
  toProjectIconView,
  type ProjectIconSpec,
} from "./ProjectIconPicker";
import { RestartToUpdate } from "./RestartToUpdate";
import {
  emptyProjectsLabel,
  isChatOfAnotherTool,
  PROJECT_SESSIONS_SHOWN,
  projectFolderHints,
  PROJECTS_SHOWN,
  readableSessionTitle,
  readSectionCollapsed,
  RECENT_SESSIONS_SHOWN,
  SESSIONS_PER_STEP,
  windowProjects,
  windowSessions,
  writeSectionCollapsed,
} from "../../../../../../electron/shared/session-list-window.js";

const SOURCE_FILTER_ORDER: SessionSourceFilter[] = [
  "all",
  "rayu",
  "claude",
  "codex",
  "cursor",
  "opencode",
  "pi",
  "antigravity",
];

const SOURCE_FILTER_LABELS: Record<SessionSourceFilter, string> = {
  all: "All",
  rayu: "Rayu",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Antigravity",
};

type OrganizeMode = "project" | "chronological";
type SortMode = "updated" | "title";

interface AdaptedSidebarSession extends SidebarSessionLike {
  parentSessionId?: string;
  agentStatus?: string;
  raw: SessionSummaryView;
}

interface EnrichedSidebarWorkspace extends SidebarWorkspaceLike {
  branch?: string;
  icon?: ProjectIconView;
  isPrimary?: boolean;
}

export interface SidebarProjectsPaneProps {
  onSessionSelected?: () => void;
  onCloseDrawer?: () => void;
  className?: string;
}

export function SidebarProjectsPane({
  onSessionSelected,
  onCloseDrawer,
  className,
}: SidebarProjectsPaneProps) {
  const queryClient = useQueryClient();
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const activeProjectPath = useAppStore((s) => s.activeProjectPath);
  const activeDraft = useAppStore((s) => s.activeDraft);
  const workspaces = useAppStore((s) => s.workspaces);
  const storeLedger = useAppStore((s) => s.workspaceLedger);
  const sessionSearchFocusNonce = useAppStore((s) => s.sessionSearchFocusNonce);
  const setWorkspaces = useAppStore((s) => s.setWorkspaces);
  const setWorkspaceLedger = useAppStore((s) => s.setWorkspaceLedger);
  const setActiveSession = useAppStore((s) => s.setActiveSession);
  const openNewChatDraft = useAppStore((s) => s.openNewChatDraft);
  const setActiveProjectPath = useAppStore((s) => s.setActiveProjectPath);
  const requestComposerFocus = useAppStore((s) => s.requestComposerFocus);

  const liveSessionIds = useLiveTraceStore((s) => s.liveSessionIds);

  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const lastSearchNonceRef = React.useRef(sessionSearchFocusNonce);

  React.useEffect(() => {
    if (sessionSearchFocusNonce > lastSearchNonceRef.current) {
      lastSearchNonceRef.current = sessionSearchFocusNonce;
      setSearchOpen(true);
      queueMicrotask(() => {
        searchInputRef.current?.focus();
      });
    }
  }, [sessionSearchFocusNonce]);

  const [crossToolSearch, setCrossToolSearch] = React.useState(false);
  const [sourceScope, setSourceScope] = React.useState<
    "all" | SessionSourceTool
  >("all");
  const [sourceFilter, setSourceFilter] =
    React.useState<SessionSourceFilter>("all");
  const [importDialogOpen, setImportDialogOpen] = React.useState(false);
  const [syncConflict, setSyncConflict] = React.useState<{
    session: SessionSummaryView;
    message: string;
  } | null>(null);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [openingSessionId, setOpeningSessionId] = React.useState<string | null>(
    null,
  );
  const openingSessionRef = React.useRef<string | null>(null);
  const [organizeMode, setOrganizeMode] =
    React.useState<OrganizeMode>("project");
  const [sortMode, setSortMode] = React.useState<SortMode>("updated");
  const [showAllProjects, setShowAllProjects] = React.useState(() =>
    readSectionCollapsed("outside-workspace-shown"),
  );
  const changeShowAllProjects = (next: boolean) => {
    writeSectionCollapsed("outside-workspace-shown", next);
    setShowAllProjects(next);
  };
  const [localCollapsedIds, setLocalCollapsedIds] = React.useState<
    Record<string, boolean>
  >({});
  const [archivedExpanded, setArchivedExpanded] = React.useState(false);
  const [emptyProjectsShown, setEmptyProjectsShown] = React.useState(false);
  // How many sessions each list shows; a missing list shows its first few.
  const [listLimits, setListLimits] = React.useState<Record<string, number>>({});
  // Chats whose agents are listed or not, by list. A missing one decides itself.
  const [agentsOpen, setAgentsOpen] = React.useState<Record<string, boolean>>({});
  const [recentsCollapsed, setRecentsCollapsed] = React.useState(() =>
    readSectionCollapsed("recents"),
  );
  const midTurnMessages = useAppStore((s) => s.midTurnMessagesBySession);
  // A chat can be in Recents and in its project; only the row that was used changes.
  const [renaming, setRenaming] = React.useState<{
    sessionId: string;
    inRecents: boolean;
  } | null>(null);
  const [renameTitle, setRenameTitle] = React.useState("");

  const sessionsQuery = useQuery({
    queryKey: ["sessions", "list", { includeArchived: true, includeExternal: true }],
    queryFn: () =>
      callRpc("sessions.list", {
        includeArchived: true,
        includeExternal: true,
      }),
    staleTime: 15_000,
  });

  const sourceSessionsQuery = useQuery({
    queryKey: [
      "sessions",
      "list",
      { includeArchived: true, includeExternal: true, sources: [sourceFilter] },
    ],
    queryFn: () =>
      callRpc("sessions.list", {
        includeArchived: true,
        includeExternal: true,
        sources: [sourceFilter],
      }),
    enabled: sourceFilter !== "all" && sourceFilter !== "rayu",
    staleTime: 15_000,
  });

  const foldersQuery = useQuery({
    queryKey: ["shell", "workspace", "folders"],
    queryFn: async () => {
      const res = await callRpc("workspace.listFolders");
      return res.folders;
    },
    staleTime: 30_000,
  });

  const ledgerQuery = useQuery({
    queryKey: ["workspace", "ledger"],
    queryFn: () => callRpc("workspace.ledger.get"),
    staleTime: 30_000,
  });

  React.useEffect(() => {
    if (
      foldersQuery.data &&
      foldersQuery.data.length > 0 &&
      workspaces.length === 0
    ) {
      setWorkspaces(foldersQuery.data);
    }
  }, [foldersQuery.data, setWorkspaces, workspaces.length]);

  React.useEffect(() => {
    if (ledgerQuery.data && !storeLedger) {
      setWorkspaceLedger(ledgerQuery.data);
    }
  }, [ledgerQuery.data, setWorkspaceLedger, storeLedger]);

  // Reconcile stale liveTurn spinners when daemon session list reports idle
  React.useEffect(() => {
    if (sessionsQuery.data?.sessions) {
      reconcileStaleLiveTurnsFromSessions(sessionsQuery.data.sessions);
    }
  }, [sessionsQuery.data?.sessions]);

  const crossSearchQuery = useQuery({
    queryKey: ["sessions", "search", searchQuery, sourceScope],
    queryFn: () =>
      callRpc("sessions.search", {
        query: searchQuery.trim(),
        scope: sourceScope,
      }),
    enabled: crossToolSearch && searchQuery.trim().length > 0,
    staleTime: 10_000,
  });

  const effectiveLedger = storeLedger ?? ledgerQuery.data ?? null;

  const allSessions = React.useMemo(() => {
    const base = sessionsQuery.data?.sessions ?? [];
    const extra =
      sourceFilter !== "all" && sourceFilter !== "rayu"
        ? (sourceSessionsQuery.data?.sessions ?? [])
        : [];
    if (extra.length === 0) return base;
    const byId = new Map(base.map((session) => [session.sessionId, session]));
    for (const session of extra) {
      byId.set(session.sessionId, session);
    }
    return Array.from(byId.values());
  }, [
    sessionsQuery.data?.sessions,
    sourceFilter,
    sourceSessionsQuery.data?.sessions,
  ]);

  const resolvedFolders: WorkspaceFolderView[] = React.useMemo(() => {
    if (workspaces.length > 0) return workspaces;
    if (foldersQuery.data && foldersQuery.data.length > 0) {
      return foldersQuery.data;
    }
    return [];
  }, [foldersQuery.data, workspaces]);

  const folderMetaByKey = React.useMemo(() => {
    const map = new Map<string, WorkspaceFolderView>();
    for (const folder of resolvedFolders) {
      const key = pathComparisonKey(folder.canonicalPath || folder.path);
      if (key) map.set(key, folder);
      const rawKey = pathComparisonKey(folder.path);
      if (rawKey && !map.has(rawKey)) map.set(rawKey, folder);
    }
    return map;
  }, [resolvedFolders]);

  const sidebarWorkspaces: EnrichedSidebarWorkspace[] = React.useMemo(() => {
    if (effectiveLedger && effectiveLedger.workspaces.length > 0) {
      return effectiveLedger.workspaces.map((ws) => {
        const meta =
          folderMetaByKey.get(pathComparisonKey(ws.canonicalPath || ws.path)) ??
          folderMetaByKey.get(pathComparisonKey(ws.path));
        return {
          id: ws.id,
          name: ws.name,
          path: ws.path,
          canonicalPath: ws.canonicalPath,
          sessionIds: ws.sessionIds,
          hidden: ws.hidden,
          missingOnDisk: ws.missingOnDisk,
          lastOpenedAt: ws.lastOpenedAt,
          branch: ws.branch ?? meta?.branch,
          icon: ws.icon ?? meta?.icon,
          isPrimary: ws.isPrimary ?? meta?.isPrimary,
        };
      });
    }
    if (resolvedFolders.length > 0) {
      return resolvedFolders.map((folder, idx) => ({
        id: folder.id ?? `ws_${idx}_${folder.path}`,
        name: folder.name,
        path: folder.path,
        canonicalPath: folder.canonicalPath ?? folder.path,
        branch: folder.branch,
        icon: folder.icon,
        isPrimary: folder.isPrimary,
      }));
    }
    const fallbackDirs = Array.from(
      new Set(
        allSessions
          .map((s) => s.workingDir)
          .filter((d): d is string => Boolean(d && d.trim().length > 0)),
      ),
    );
    return fallbackDirs.map((dir, idx) => ({
      id: `ws_inferred_${idx}_${dir}`,
      name: basenameOf(dir),
      path: dir,
      canonicalPath: dir,
      isPrimary: idx === 0,
    }));
  }, [allSessions, effectiveLedger, folderMetaByKey, resolvedFolders]);

  const openFolderPaths = React.useMemo(() => {
    if (effectiveLedger && effectiveLedger.openFolderPaths.length > 0) {
      return effectiveLedger.openFolderPaths;
    }
    return resolvedFolders.map((f) => f.path);
  }, [effectiveLedger, resolvedFolders]);

  const collapsedWorkspaceIds = React.useMemo(() => {
    const set = new Set<string>(effectiveLedger?.collapsedWorkspaceIds ?? []);
    for (const [wsId, collapsed] of Object.entries(localCollapsedIds)) {
      if (collapsed) set.add(wsId);
      else set.delete(wsId);
    }
    return Array.from(set);
  }, [effectiveLedger?.collapsedWorkspaceIds, localCollapsedIds]);

  const adaptedSessions: AdaptedSidebarSession[] = React.useMemo(
    () =>
      allSessions.map((session) => ({
        id: session.sessionId,
        title: readableSessionTitle(session.title),
        workingDir: session.workingDir,
        updatedAtMs: session.updatedAtMs,
        status: session.status,
        archived: session.archived,
        isLive: Boolean(liveSessionIds[session.sessionId]),
        parentSessionId: session.parentSessionId,
        agentStatus: session.agentStatus,
        ...(session.activeProducts && session.activeProducts.length > 0
          ? { activeProducts: session.activeProducts }
          : {}),
        source: session.source ?? session.sourceTool ?? "rayu",
        externalSessionId: session.externalSessionId,
        externalPath: session.externalPath,
        externalProjectName: session.externalProjectName,
        imported: session.imported,
        syncStale: session.syncStale,
        raw: { ...session, title: readableSessionTitle(session.title) },
      })),
    [allSessions, liveSessionIds],
  );

  const pinnedSessionIds = React.useMemo(() => {
    const fromLedger = effectiveLedger?.pinnedSessionIds ?? [];
    if (fromLedger.length > 0) return fromLedger;
    return allSessions.filter((s) => s.pinned).map((s) => s.sessionId);
  }, [allSessions, effectiveLedger?.pinnedSessionIds]);

  const archivedSessionIds = React.useMemo(() => {
    const fromLedger = effectiveLedger?.archivedSessionIds ?? [];
    if (fromLedger.length > 0) return fromLedger;
    return allSessions.filter((s) => s.archived).map((s) => s.sessionId);
  }, [allSessions, effectiveLedger?.archivedSessionIds]);

  // An agent that was pinned or archived is listed like any other chat.
  const { chats, agentsOf } = React.useMemo(() => {
    const listed = new Set([...pinnedSessionIds, ...archivedSessionIds]);
    return groupAgentChats(adaptedSessions, (session) => listed.has(session.id));
  }, [adaptedSessions, archivedSessionIds, pinnedSessionIds]);
  const titleById = React.useMemo(
    () => new Map(adaptedSessions.map((session) => [session.id, session.title])),
    [adaptedSessions],
  );
  const isSearching = searchQuery.trim().length > 0;
  // A search looks through the agents as well.
  const listedSessions = isSearching ? adaptedSessions : chats;

  const sidebarTree = React.useMemo(
    () =>
      deriveSidebarTree<AdaptedSidebarSession>({
        sessions: filterSessionsByWords(listedSessions, searchQuery),
        workspaces: sidebarWorkspaces,
        pinnedSessionIds,
        archivedSessionIds,
        collapsedWorkspaceIds,
        manualWorkspaceOrder: effectiveLedger?.manualWorkspaceOrder,
        scopePaths: openFolderPaths,
        showAllProjects,
        viewMode: organizeMode === "chronological" ? "flat" : "grouped",
        sortBy: "updated",
        searchQuery: sidebarTreeQuery(searchQuery),
        sourceFilter,
        activeDraft,
      }),
    [
      activeDraft,
      archivedSessionIds,
      collapsedWorkspaceIds,
      effectiveLedger?.manualWorkspaceOrder,
      listedSessions,
      openFolderPaths,
      organizeMode,
      pinnedSessionIds,
      searchQuery,
      showAllProjects,
      sidebarWorkspaces,
      sourceFilter,
    ],
  );

  // The newest chats of all projects, also of those that are not open in VS Code.
  const recentSessions = React.useMemo(
    () =>
      deriveSidebarTree<AdaptedSidebarSession>({
        sessions: filterSessionsByWords(listedSessions, searchQuery),
        workspaces: sidebarWorkspaces,
        pinnedSessionIds,
        archivedSessionIds,
        collapsedWorkspaceIds: [],
        scopePaths: openFolderPaths,
        showAllProjects: true,
        viewMode: "flat",
        sortBy: "updated",
        searchQuery: sidebarTreeQuery(searchQuery),
        sourceFilter,
      }).flat,
    [
      archivedSessionIds,
      listedSessions,
      openFolderPaths,
      pinnedSessionIds,
      searchQuery,
      sidebarWorkspaces,
      sourceFilter,
    ],
  );

  const archivedSet = React.useMemo(
    () => new Set(archivedSessionIds),
    [archivedSessionIds],
  );

  // Global source counts across all loaded sessions (including other projects)
  // so external coding-agent pills stay discoverable even when the current
  // workspace folder itself has no external sessions yet.
  const globalSourceCounts = React.useMemo(() => {
    const counts: Record<SessionSourceFilter, number> = {
      all: 0,
      rayu: 0,
      claude: 0,
      codex: 0,
      cursor: 0,
      opencode: 0,
      pi: 0,
      antigravity: 0,
    };
    for (const session of chats) {
      if (session.archived || archivedSet.has(session.id)) continue;
      counts.all += 1;
      const group = sessionSourceToFilterGroup(session.source);
      counts[group] += 1;
    }
    return counts;
  }, [archivedSet, chats]);

  const pinnedSet = React.useMemo(
    () => new Set(pinnedSessionIds),
    [pinnedSessionIds],
  );

  const sortByUiMode = React.useCallback(
    (list: AdaptedSidebarSession[]): AdaptedSidebarSession[] => {
      if (sortMode !== "title") return list;
      return [...list].sort((a, b) => {
        const aPin = pinnedSet.has(a.id);
        const bPin = pinnedSet.has(b.id);
        if (aPin !== bPin) return aPin ? -1 : 1;
        return a.title.localeCompare(b.title);
      });
    },
    [pinnedSet, sortMode],
  );

  const refreshSessions = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    void queryClient.invalidateQueries({ queryKey: ["workspace", "ledger"] });
  }, [queryClient]);

  // Lazy draft activation — zero eager `sessions.create` RPC until user submits!
  const handleNewChatDraft = (workingDir?: string, workspaceId?: string) => {
    const targetDir =
      workingDir ??
      activeProjectPath ??
      openFolderPaths[0] ??
      sidebarWorkspaces[0]?.path ??
      null;
    const matchedWs = workspaceId
      ? sidebarWorkspaces.find((w) => w.id === workspaceId)
      : targetDir
        ? sidebarWorkspaces.find(
            (w) =>
              pathComparisonKey(w.canonicalPath || w.path) ===
                pathComparisonKey(targetDir) ||
              pathComparisonKey(w.path) === pathComparisonKey(targetDir),
          )
        : undefined;

    openNewChatDraft({
      workingDir: targetDir,
      workspaceId: matchedWs?.id ?? workspaceId ?? null,
    });
    requestComposerFocus();
    onSessionSelected?.();
  };

  const handleSelectSession = async (
    session: SessionSummaryView | ExternalSessionOpenTarget,
  ) => {
    if (openingSessionRef.current === session.sessionId) return;
    setSyncConflict(null);
    setImportError(null);
    openingSessionRef.current = session.sessionId;
    setOpeningSessionId(session.sessionId);

    let resolved: Awaited<ReturnType<typeof resolveSessionForOpen>>;
    try {
      resolved = await resolveSessionForOpen(session);
    } finally {
      if (openingSessionRef.current === session.sessionId) {
        openingSessionRef.current = null;
      }
      setOpeningSessionId((prev) =>
        prev === session.sessionId ? null : prev,
      );
    }
    if (resolved.kind === "error") {
      setImportError(resolved.message);
      return;
    }

    if (resolved.kind === "conflict") {
      setSyncConflict({
        session: session as SessionSummaryView,
        message: resolved.message,
      });
      setActiveSession(resolved.sessionId, resolved.title);
      if (resolved.workingDir) setActiveProjectPath(resolved.workingDir);
      onSessionSelected?.();
      void callRpc("sessions.attach", { sessionId: resolved.sessionId })
        .then((res) => {
          useAppStore.getState().seedSessionPrefsFromSummary(res.session);
          reconcileStaleLiveTurnForSession(
            res.session.sessionId,
            res.session.status,
          );
        })
        .catch(() => {});
      return;
    }

    if (resolved.importedSession) {
      useAppStore
        .getState()
        .seedSessionPrefsFromSummary(resolved.importedSession);
    } else if ("status" in session) {
      useAppStore.getState().seedSessionPrefsFromSummary(session);
    }
    setActiveSession(resolved.sessionId, resolved.title);
    if (resolved.workingDir) setActiveProjectPath(resolved.workingDir);
    if (resolved.wasImported) {
      refreshSessions();
      void queryClient.invalidateQueries({
        queryKey: ["chat", "history", resolved.sessionId],
      });
    }
    onSessionSelected?.();
    void callRpc("sessions.attach", { sessionId: resolved.sessionId })
      .then((res) => {
        useAppStore.getState().seedSessionPrefsFromSummary(res.session);
        reconcileStaleLiveTurnForSession(
          res.session.sessionId,
          res.session.status,
        );
      })
      .catch(() => {});
  };

  /** Opens a chat in an editor tab of its own. This page keeps its chat. */
  const openInTab = async (session: SessionSummaryView, newWindow = false) => {
    setImportError(null);
    const resolved = await resolveSessionForOpen(session);
    if (resolved.kind === "error") {
      setImportError(resolved.message);
      return;
    }
    postToHost({
      type: "rayucode.ui.openChatTab",
      sessionId: resolved.sessionId,
      title: resolved.title.slice(0, 300),
      ...(newWindow ? { newWindow } : {}),
    });
    if (resolved.kind === "open" && resolved.wasImported) refreshSessions();
    onSessionSelected?.();
  };

  const handleOpenSyncedConflictCopy = async () => {
    const s = syncConflict?.session;
    const parsedSynthetic = s
      ? parseSyntheticExternalSessionId(s.sessionId)
      : null;
    const externalId =
      s?.externalSessionId ?? parsedSynthetic?.externalSessionId;
    if (!s || !externalId) return;
    try {
      const result = await callRpc("sessions.importExternal", {
        items: [
          {
            source:
              s.source ??
              parsedSynthetic?.source ??
              s.sourceTool ??
              "claude_code",
            externalSessionId: externalId,
            externalPath: s.externalPath,
            workingDir: s.workingDir,
          },
        ],
        forkOnConflict: true,
      });
      const copied = result.sessions[0];
      if (copied) {
        setSyncConflict(null);
        useAppStore.getState().seedSessionPrefsFromSummary(copied);
        setActiveSession(copied.sessionId, copied.title);
        if (copied.workingDir) setActiveProjectPath(copied.workingDir);
        refreshSessions();
        void queryClient.invalidateQueries({
          queryKey: ["chat", "history", copied.sessionId],
        });
        onSessionSelected?.();
        void callRpc("sessions.attach", { sessionId: copied.sessionId }).catch(
          () => {},
        );
      }
    } catch {
      setSyncConflict(null);
    }
  };

  const handleToggleCollapse = (workspaceId: string, currentlyCollapsed: boolean) => {
    const nextCollapsed = !currentlyCollapsed;
    setLocalCollapsedIds((prev) => ({ ...prev, [workspaceId]: nextCollapsed }));
    void callRpc("workspace.ledger.setCollapsed", {
      workspaceId,
      collapsed: nextCollapsed,
    })
      .then((ledger) => {
        setWorkspaceLedger(ledger);
        queryClient.setQueryData(["workspace", "ledger"], ledger);
      })
      .catch(() => {});
  };

  const handleTogglePin = async (session: SessionSummaryView) => {
    const nextPinned = !(pinnedSet.has(session.sessionId) || session.pinned);
    try {
      await requireOperation(
        callRpc("sessions.pin", {
          sessionId: session.sessionId,
          pinned: nextPinned,
        }),
      );
      refreshSessions();
    } catch {
      // Error surfaced via requireOperation toast
    }
  };

  const setArchived = async (sessionIds: string[], archived: boolean) => {
    const results = await Promise.allSettled(
      sessionIds.map((sessionId) =>
        requireOperation(callRpc("sessions.archive", { sessionId, archived })),
      ),
    );
    refreshSessions();
    return sessionIds.filter((_, index) => results[index]?.status === "fulfilled");
  };

  /** Archived chats can come back at once, so there is no question before. */
  const archiveChats = async (sessionIds: string[], message: (count: number) => string) => {
    const wasOpen = activeSessionId !== null && sessionIds.includes(activeSessionId);
    const done = await setArchived(sessionIds, true);
    if (done.length === 0) return;
    if (wasOpen && done.includes(activeSessionId)) setActiveSession(null);
    toast(message(done.length), {
      action: { label: "Undo", onClick: () => void setArchived(done, false) },
    });
  };

  const handleToggleArchive = (session: SessionSummaryView) =>
    session.archived || archivedSet.has(session.sessionId)
      ? setArchived([session.sessionId], false)
      : archiveChats([session.sessionId], () => `Archived "${session.title}"`);

  const handleArchiveProject = (name: string, sessions: AdaptedSidebarSession[]) =>
    archiveChats(
      sessions.map((session) => session.id),
      (count) => `Archived ${count === 1 ? "1 chat" : `${count} chats`} in ${name}`,
    );

  const handleForkSession = async (session: SessionSummaryView) => {
    try {
      const res = await callRpc("sessions.fork", { sessionId: session.sessionId });
      setActiveSession(res.session.sessionId, res.session.title);
      refreshSessions();
      onSessionSelected?.();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to fork session.",
      );
    }
  };

  const commitRename = async (session: SessionSummaryView) => {
    const title = renameTitle.trim();
    setRenaming(null);
    if (!title || title === session.title) return;
    try {
      await requireOperation(
        callRpc("sessions.rename", { sessionId: session.sessionId, title }),
      );
      if (activeSessionId === session.sessionId) {
        setActiveSession(session.sessionId, title);
      }
      refreshSessions();
    } catch {
      // Error surfaced via requireOperation toast
    }
  };

  const handleProjectIconChange = async (
    folderPath: string,
    spec: ProjectIconSpec,
  ) => {
    const iconView = toProjectIconView(spec);
    try {
      await requireOperation(
        callRpc("workspace.setProjectIcon", {
          workspacePath: folderPath,
          icon: iconView,
        }),
      );
      const updated = resolvedFolders.map((w) =>
        w.path === folderPath ? { ...w, icon: iconView } : w,
      );
      if (updated.length > 0) {
        setWorkspaces(updated);
      }
    } catch {
      // Error surfaced via requireOperation toast
    }
  };

  const renderDraftRow = () => {
    if (!activeDraft) return null;
    const isActive = activeSessionId === null;
    return (
      <button
        key={activeDraft.draftId}
        type="button"
        data-testid="sidebar-draft-row"
        data-active={isActive ? "true" : "false"}
        onClick={() => {
          openNewChatDraft({
            workingDir: activeDraft.workingDir,
            workspaceId: activeDraft.workspaceId,
          });
          requestComposerFocus();
          onSessionSelected?.();
        }}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors",
          isActive
            ? "bg-active font-medium text-ink shadow-bevel-surface"
            : "text-body hover:bg-hover hover:text-ink",
        )}
      >
        <RunStatusPulse status="idle" />
        <span className="min-w-0 flex-1 truncate">
          {activeDraft.title || "New chat"}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-muted-ink">
          Draft
        </span>
      </button>
    );
  };

  const isRunning = (session: AdaptedSidebarSession) =>
    session.isLive || session.raw.status === "running";

  const withAgents = (session: AdaptedSidebarSession) => [
    session,
    ...(agentsOf.get(session.id) ?? []),
  ];

  /** The chat is open or working, or one of its agents is. */
  const isInUse = (session: AdaptedSidebarSession) =>
    withAgents(session).some(
      (each) => each.id === activeSessionId || isRunning(each),
    );

  /** The agents of a chat and whether this list shows them. */
  const agentGroup = (chat: AdaptedSidebarSession, inRecents: boolean) => {
    const agents = isSearching ? undefined : agentsOf.get(chat.id);
    if (!agents) return null;
    const key = `${inRecents ? "recents" : "list"}:${chat.id}`;
    const open =
      agentsOpen[key] ?? agents.some((agent) => agent.id === activeSessionId);
    return {
      agents,
      open,
      toggle: () => setAgentsOpen((prev) => ({ ...prev, [key]: !open })),
    };
  };

  /** A chat, followed by its agents when they are shown. */
  const renderSession = (chat: AdaptedSidebarSession, inRecents = false) => {
    const group = agentGroup(chat, inRecents);
    return (
      <React.Fragment key={chat.id}>
        {renderSessionRow(chat, inRecents)}
        {group?.open ? (
          <AgentChatList chat={chat.title}>
            {renderSessionList(
              `agents-${chat.id}`,
              group.agents,
              AGENTS_SHOWN,
              inRecents,
            )}
          </AgentChatList>
        ) : null}
      </React.Fragment>
    );
  };

  const renderSessionRow = (adapted: AdaptedSidebarSession, inRecents = false) => {
    const session = adapted.raw;
    const group = agentGroup(adapted, inRecents);
    const agentTitle = adapted.parentSessionId
      ? splitAgentTitle(session.title)
      : null;
    const testId = (name: string) =>
      `${inRecents ? "recent" : "session"}-${name}-${session.sessionId}`;
    const isActive = activeSessionId === session.sessionId;
    const isPinned = pinnedSet.has(session.sessionId) || Boolean(session.pinned);
    const isOpening = openingSessionId === session.sessionId;
    const effectiveStatus = adapted.isLive ? "running" : session.status;
    const tone =
      effectiveStatus === "running"
        ? "running"
        : effectiveStatus === "waiting"
          ? "warn"
          : effectiveStatus === "error"
            ? "danger"
            : "idle";
    const queuedCount = midTurnMessages[session.sessionId]?.length ?? 0;
    const isArchived = session.archived || archivedSet.has(session.sessionId);
    const iconButton =
      "grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink";

    if (
      renaming?.sessionId === session.sessionId &&
      renaming.inRecents === inRecents
    ) {
      return (
        <form
          key={session.sessionId}
          onSubmit={(e) => {
            e.preventDefault();
            void commitRename(session);
          }}
          className="flex h-8 w-full items-center rounded-[9px] bg-inset px-2.5"
        >
          <input
            type="text"
            autoFocus
            aria-label={`Rename chat ${session.title}`}
            value={renameTitle}
            onChange={(e) => setRenameTitle(e.target.value)}
            onBlur={() => void commitRename(session)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setRenaming(null);
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none"
          />
        </form>
      );
    }

    return (
      <HoverCard key={session.sessionId} openDelay={360}>
        <HoverCardTrigger asChild>
          <div
            data-testid={testId("row")}
            data-active={isActive ? "true" : "false"}
            className={cn(
              "group/session relative flex h-8 items-center gap-1 rounded-[9px] pr-1 pl-2.5 text-[13px] transition-colors",
              isActive
                ? "bg-active font-medium text-ink"
                : "text-body hover:bg-hover hover:text-ink",
            )}
          >
            <button
              type="button"
              disabled={isOpening}
              aria-busy={isOpening || undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey) void openInTab(session);
                else void handleSelectSession(session);
              }}
              // The middle button would start scrolling.
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onAuxClick={(event) => {
                if (event.button === 1) void openInTab(session);
              }}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none disabled:cursor-wait disabled:opacity-75"
            >
              {adapted.parentSessionId ? (
                <AgentChatMark
                  startedBy={titleById.get(adapted.parentSessionId)}
                  failed={agentFailed(adapted)}
                />
              ) : (
                <AgentSourceBadge source={session.source ?? session.sourceTool} />
              )}
              <span className="min-w-0 flex-1 truncate">
                {agentTitle ? agentTitle.task : session.title}
              </span>
              {agentTitle?.name ? (
                <span className="shrink-0 text-muted-ink">{agentTitle.name}</span>
              ) : null}
              {session.activeProducts && session.activeProducts.length > 0 && (
                <span
                  data-testid={testId("row-products")}
                  className="inline-flex shrink-0 items-center gap-0.5 group-hover/session:hidden"
                  title={`Open in ${session.activeProducts.map(formatActiveProductLabel).join(", ")}`}
                >
                  {session.activeProducts.map((product) => (
                    <span
                      key={product}
                      className="rounded border border-hairline bg-control px-1 py-px font-mono text-[9.5px] font-medium leading-tight text-muted-ink"
                    >
                      {formatActiveProductLabel(product)}
                    </span>
                  ))}
                </span>
              )}
              {isOpening && (
                <Loader2
                  data-testid={testId("row-loading")}
                  aria-label="Loading external session"
                  className="size-3 shrink-0 animate-spin text-muted-ink"
                />
              )}
              {queuedCount > 0 && (
                <span
                  data-testid={testId("row-queued")}
                  title={`${queuedCount} waiting message${queuedCount === 1 ? "" : "s"}`}
                  className="shrink-0 rounded bg-brand-soft px-1.5 py-px font-mono text-[10px] font-medium text-brand-text tabular-nums"
                >
                  {queuedCount}
                </span>
              )}
              {tone === "idle" ? null : <RunStatusPulse status={tone} />}
            </button>

            {group && (
              <AgentChatsToggle
                chat={session.title}
                count={group.agents.length}
                working={group.agents.filter(isRunning).length}
                open={group.open}
                onToggle={group.toggle}
              />
            )}

            {isPinned && (
              <Pin
                aria-label="Pinned"
                className="size-3 shrink-0 text-brand-text opacity-80 group-hover/session:hidden"
              />
            )}

            <div className="hidden shrink-0 items-center group-focus-within/session:flex group-hover/session:flex has-data-[state=open]:flex">
              {isChatOfAnotherTool(session.sessionId) ? null : (
                <button
                  type="button"
                  aria-label={`Rename chat ${session.title}`}
                  title="Rename"
                  onClick={() => {
                    setRenameTitle(session.title);
                    setRenaming({ sessionId: session.sessionId, inRecents });
                  }}
                  className={iconButton}
                >
                  <Pencil className="size-3.5" strokeWidth={1.65} />
                </button>
              )}
              <button
                type="button"
                aria-label={`${isPinned ? "Unpin" : "Pin"} chat ${session.title}`}
                title={isPinned ? "Unpin" : "Pin"}
                onClick={() => void handleTogglePin(session)}
                className={cn(iconButton, isPinned && "text-brand-text")}
              >
                <Pin className="size-3.5" strokeWidth={1.65} />
              </button>
              <button
                type="button"
                aria-label={`${isArchived ? "Restore" : "Archive"} chat ${session.title}`}
                title={isArchived ? "Restore" : "Archive"}
                onClick={() => void handleToggleArchive(session)}
                className={iconButton}
              >
                {isArchived ? (
                  <ArchiveRestore className="size-3.5" strokeWidth={1.65} />
                ) : (
                  <Archive className="size-3.5" strokeWidth={1.65} />
                )}
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`More for chat ${session.title}`}
                    className={iconButton}
                  >
                    <MoreHorizontal className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem onClick={() => void openInTab(session)}>
                    <SquarePlus className="size-3.5" />
                    <span>Open in new tab</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void openInTab(session, true)}>
                    <AppWindow className="size-3.5" />
                    <span>Open in new window</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => void handleForkSession(session)}>
                    <GitFork className="size-3.5" />
                    <span>Fork chat</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </HoverCardTrigger>

        <HoverCardContent side="right" align="start" className="w-64">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-ink">
                {session.title}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-muted-ink">
                {formatRelativeTime(session.updatedAtMs)}
              </span>
            </div>
            {session.previewText && (
              <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-ink">
                {session.previewText}
              </p>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-ink">
              {session.branch && (
                <Badge
                  variant="outline"
                  className="px-1.5 py-0 font-mono text-[10px]"
                >
                  {session.branch}
                </Badge>
              )}
              {session.model && (
                <span className="truncate font-mono">{session.model}</span>
              )}
              {session.diffAdditions || session.diffDeletions ? (
                <span className="inline-flex gap-1 font-mono tabular-nums">
                  <span className="text-brand-text">+{session.diffAdditions ?? 0}</span>
                  <span className="text-danger">-{session.diffDeletions ?? 0}</span>
                </span>
              ) : null}
            </div>
          </div>
        </HoverCardContent>
      </HoverCard>
    );
  };

  const renderCrossToolHit = (hit: SessionSearchHitView) => (
    <button
      key={`${hit.sourceTool}-${hit.sessionId}`}
      type="button"
      onClick={() => {
        const matched = allSessions.find(
          (s) =>
            s.sessionId === hit.sessionId ||
            s.externalSessionId === hit.sessionId,
        );
        if (matched) {
          void handleSelectSession(matched);
          return;
        }
        const parsed = parseSyntheticExternalSessionId(hit.sessionId);
        const inferredSource =
          parsed?.source ??
          (hit.sourceTool === "claude"
            ? "claude_code"
            : hit.sourceTool === "rayu"
              ? undefined
              : hit.sourceTool);
        void handleSelectSession({
          sessionId: hit.sessionId,
          title: hit.title,
          source: inferredSource,
          sourceTool: hit.sourceTool,
          ...(parsed ? { externalSessionId: parsed.externalSessionId } : {}),
        });
      }}
      className="flex w-full cursor-pointer flex-col gap-1 rounded-md border border-hairline-soft bg-pane p-2 text-left text-xs transition-colors hover:border-premium hover:bg-hover"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium text-ink">{hit.title}</span>
        <Badge variant="secondary" className="px-1.5 py-0 text-[10px] uppercase">
          {hit.sourceTool}
        </Badge>
      </div>
      <p className="line-clamp-2 text-[11px] text-muted-ink">{hit.snippet}</p>
    </button>
  );

  const showScopeToggle =
    sidebarTree.hiddenOutOfScopeCount > 0 || showAllProjects;

  const sectionHeading =
    "flex h-7 w-full cursor-pointer items-center gap-1 px-2.5 text-[12px] font-medium text-muted-ink transition-colors hover:text-ink";

  /** Shown on a closed project, where the sessions' own dots are hidden. */
  const renderRunningBadge = (
    sessions: readonly AdaptedSidebarSession[],
    testId: string,
  ) => {
    const count = sessions.flatMap(withAgents).filter(isRunning).length;
    if (count === 0) return null;
    const label =
      count === 1 ? "1 chat is working" : `${count} chats are working`;
    return (
      <span
        role="img"
        data-testid={testId}
        aria-label={label}
        title={label}
        className="ml-auto inline-flex shrink-0 items-center gap-1 pr-1"
      >
        {count > 1 ? (
          <span className="font-mono text-[10px] font-medium text-brand-text tabular-nums">
            {count}
          </span>
        ) : null}
        <RunStatusPulse status="running" />
      </span>
    );
  };

  // The projects arrive before their chats. Until then none of them is empty.
  const chatsLoaded = sessionsQuery.data !== undefined;
  const projectLimit = listLimits["projects"] ?? PROJECTS_SHOWN;
  const {
    visible: visibleGroups,
    hidden: hiddenGroupCount,
    empty: emptyGroups,
  } = windowProjects(
    sidebarTree.groups,
    isSearching ? sidebarTree.groups.length : projectLimit,
    (group) =>
      !chatsLoaded ||
      isSearching ||
      group.hasDraft ||
      Boolean((group.workspace as EnrichedSidebarWorkspace).isPrimary) ||
      group.sessions.some(isInUse),
  );
  const folderHints = projectFolderHints(
    sidebarTree.groups.map(({ workspace: { id, name, path } }) => ({
      id,
      name,
      path,
    })),
  );

  const renderListControls = (
    listId: string,
    hidden: number,
    initial: number,
  ) => {
    const limit = listLimits[listId] ?? initial;
    if (isSearching || (hidden === 0 && limit === initial)) return null;
    const linkClass =
      "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink";
    return (
      <div className="flex items-center gap-1">
        {hidden > 0 ? (
          <button
            type="button"
            data-testid={`${listId}-show-more`}
            title={`${hidden} more`}
            onClick={() =>
              setListLimits((prev) => ({
                ...prev,
                [listId]: limit + SESSIONS_PER_STEP,
              }))
            }
            className={linkClass}
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
            Show {Math.min(hidden, SESSIONS_PER_STEP)} more
          </button>
        ) : null}
        {limit > initial ? (
          <button
            type="button"
            data-testid={`${listId}-show-less`}
            onClick={() =>
              setListLimits((prev) => ({ ...prev, [listId]: initial }))
            }
            className={linkClass}
          >
            Show less
          </button>
        ) : null}
      </div>
    );
  };

  const renderGroup = (group: (typeof visibleGroups)[number]) => {
    const ws = group.workspace as EnrichedSidebarWorkspace;
    const folderSessions = sortByUiMode(group.sessions);
    const iconSpec = toProjectIconSpec(ws.icon);
    // Nothing to open: a click starts the first chat there.
    const isEmpty =
      chatsLoaded && folderSessions.length === 0 && !group.hasDraft;
    const folderHint = folderHints.get(ws.id);

    return (
      <div
        key={ws.id}
        data-testid={`project-group-${ws.name}`}
        className="flex flex-col gap-0.5"
      >
        <div className="group/proj relative flex h-7 items-center gap-1 rounded-md px-1 text-xs text-muted-ink hover:bg-hover hover:text-ink">
          <ProjectIconPicker
            compact
            value={iconSpec}
            onChange={(next) => void handleProjectIconChange(ws.path, next)}
          />
          <button
            type="button"
            title={isEmpty ? `New chat in ${ws.name}` : undefined}
            onClick={() =>
              isEmpty
                ? handleNewChatDraft(ws.path, ws.id)
                : handleToggleCollapse(ws.id, group.isCollapsed)
            }
            // The buttons need their place only while the row is in use.
            className={cn(
              "flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left font-medium group-focus-within/proj:pr-11 group-hover/proj:pr-11",
              isEmpty ? "text-muted-ink" : "text-ink",
            )}
          >
            <span className="truncate">{ws.name}</span>
            {folderHint ? (
              <span
                data-testid="project-folder-hint"
                className="max-w-[45%] shrink-0 truncate text-[11px] font-normal text-faint"
              >
                {folderHint}
              </span>
            ) : null}
            {isEmpty ? null : group.isCollapsed ? (
              <ChevronRight className="size-3 shrink-0 text-muted-ink" />
            ) : (
              <ChevronDown className="size-3 shrink-0 text-muted-ink" />
            )}
            {group.isCollapsed
              ? renderRunningBadge(
                  group.sessions,
                  `project-running-${ws.name}`,
                )
              : null}
          </button>
          <div className="absolute right-1 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/proj:opacity-100 group-hover/proj:opacity-100 has-[[data-state=open]]:opacity-100">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Options for ${ws.name}`}
                  className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-muted-ink hover:bg-active hover:text-ink"
                >
                  <MoreHorizontal className="size-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  disabled={group.sessions.length === 0}
                  onClick={() =>
                    void handleArchiveProject(ws.name, group.sessions)
                  }
                >
                  <Archive className="size-3.5" />
                  <span>Archive chats</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <button
              type="button"
              aria-label={`New chat in ${ws.name}`}
              onClick={() => handleNewChatDraft(ws.path, ws.id)}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-muted-ink hover:bg-active hover:text-ink"
            >
              <Plus className="size-3" />
            </button>
          </div>
        </div>

        {!group.isCollapsed && !isEmpty && (
          <div className="flex flex-col gap-0.5 pl-1.5">
            {group.hasDraft && renderDraftRow()}
            {renderSessionList(ws.id, folderSessions, PROJECT_SESSIONS_SHOWN)}
          </div>
        )}
      </div>
    );
  };

  const renderSessionList = (
    listId: string,
    sessions: readonly AdaptedSidebarSession[],
    initial: number,
    inRecents = false,
  ) => {
    const limit = listLimits[listId] ?? initial;
    const { visible, hidden } = windowSessions(
      sessions,
      isSearching ? sessions.length : limit,
      (session) =>
        pinnedSet.has(session.id) ||
        Boolean(session.raw.pinned) ||
        isInUse(session),
    );
    return (
      <>
        {visible.map((session) => renderSession(session, inRecents))}
        {renderListControls(listId, hidden, initial)}
      </>
    );
  };

  return (
    <aside
      aria-label="Sessions and projects"
      data-slot="sidebar-projects-pane"
      className={cn(
        "flex h-full w-[244px] shrink-0 flex-col bg-chrome text-ink select-none",
        className,
      )}
    >
      {/* Top 46px Action Header */}
      <div className="flex h-[46px] shrink-0 items-center justify-between gap-1.5 px-2.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="sidebar-new-session-btn"
          onClick={() => handleNewChatDraft()}
          className="flex-1 justify-start gap-2 px-2.5 text-[13px] font-medium"
        >
          <Plus className="size-3.5 text-brand-text" />
          <span>New chat</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Import sessions and projects"
          title="Import chats & projects from Claude, Codex, Cursor..."
          data-testid="sidebar-import-btn"
          onClick={() => setImportDialogOpen(true)}
        >
          <Download className="size-3.5" />
        </Button>

        <Button
          type="button"
          variant={searchOpen ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label="Search chats"
          aria-pressed={searchOpen}
          data-testid="sidebar-search-toggle"
          onClick={() => {
            // A closed search must not go on hiding chats.
            if (searchOpen) setSearchQuery("");
            setSearchOpen(!searchOpen);
          }}
        >
          <Search className="size-3.5" />
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Organize and sort chats"
            >
              <SlidersHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>Organize</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={organizeMode}
              onValueChange={(v) => setOrganizeMode(v as OrganizeMode)}
            >
              <DropdownMenuRadioItem value="project">
                By project
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="chronological">
                Chronological
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Sort by</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={sortMode}
              onValueChange={(v) => setSortMode(v as SortMode)}
            >
              <DropdownMenuRadioItem value="updated">
                Recently updated
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="title">
                Title (A-Z)
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        {onCloseDrawer && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close sessions drawer"
            data-testid="close-sessions-drawer-btn"
            onClick={onCloseDrawer}
            className="shrink-0"
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>

      {sessionsQuery.isError && (
        <div role="alert" className="mx-2 mb-2 flex items-center gap-2 text-xs text-muted-ink">
          <span>{sessionsQuery.data ? "Showing the last known chats." : "Could not load chats."}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => void sessionsQuery.refetch()}>Retry</Button>
        </div>
      )}

      {/* Expandable Search Filter + Cross-Tool Search Toggle */}
      {searchOpen && (
        <div className="flex flex-col gap-1.5 border-b border-hairline-soft px-2.5 pb-2.5">
          <div className="relative flex items-center">
            <Input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search chats..."
              aria-label="Search chats"
              data-testid="sidebar-search-input"
              className="h-7 pr-7 text-xs"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 cursor-pointer text-muted-ink hover:text-ink"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => setCrossToolSearch((v) => !v)}
              aria-pressed={crossToolSearch}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition-colors",
                crossToolSearch
                  ? "bg-brand-soft text-brand-text"
                  : "text-muted-ink hover:bg-hover hover:text-ink",
              )}
            >
              <Sparkles className="size-2.5" />
              <span>Cross-tool search</span>
            </button>
            {crossToolSearch && (
              <select
                aria-label="Source tool scope"
                value={sourceScope}
                onChange={(e) =>
                  setSourceScope(e.target.value as "all" | SessionSourceTool)
                }
                className="rounded border border-hairline bg-inset px-1 py-0.5 text-[10px] text-ink outline-none"
              >
                <option value="all">All tools</option>
                <option value="rayu">Rayu</option>
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
                <option value="cursor">Cursor</option>
                <option value="opencode">OpenCode</option>
                <option value="pi">Pi</option>
                <option value="antigravity">Antigravity</option>
              </select>
            )}
          </div>
        </div>
      )}

      {/* Coding Agent Source Filter Bar (shown whenever external sessions exist or filter active) */}
      {(globalSourceCounts.all > globalSourceCounts.rayu ||
        sidebarTree.sourceCounts.all > sidebarTree.sourceCounts.rayu ||
        sourceFilter !== "all") && (
        <div
          role="group"
          aria-label="Filter chats by coding agent"
          data-testid="sidebar-source-filter-bar"
          className="flex flex-wrap items-center gap-1 border-b border-hairline-soft px-2.5 py-1.5"
        >
          {SOURCE_FILTER_ORDER.filter(
            (key) =>
              key === "all" ||
              key === "rayu" ||
              sidebarTree.sourceCounts[key] > 0 ||
              globalSourceCounts[key] > 0 ||
              sourceFilter === key,
          ).map((key) => {
            const active = sourceFilter === key;
            const scopedCount = sidebarTree.sourceCounts[key];
            const globalCount = globalSourceCounts[key];
            const count =
              showAllProjects || scopedCount > 0 ? scopedCount : globalCount;
            return (
              <button
                key={key}
                type="button"
                data-testid={`sidebar-source-filter-${key}`}
                aria-pressed={active}
                onClick={() => {
                  setSourceFilter(key);
                  if (
                    key !== "all" &&
                    key !== "rayu" &&
                    !showAllProjects &&
                    scopedCount === 0 &&
                    globalCount > 0
                  ) {
                    changeShowAllProjects(true);
                  }
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors",
                  active
                    ? "border-brand/40 bg-brand-soft font-medium text-brand-text"
                    : "border-hairline bg-pane text-muted-ink hover:border-premium hover:bg-hover hover:text-ink",
                )}
              >
                {key !== "all" && (
                  <AgentSourceIcon source={key} className="size-3" />
                )}
                <span>{SOURCE_FILTER_LABELS[key]}</span>
                <span className="font-mono text-[9.5px] opacity-75">
                  {count}
                </span>
              </button>
            );
          })}
          {sourceSessionsQuery.isFetching && (
            <Loader2
              data-testid="sidebar-source-filter-loading"
              aria-label="Loading sessions"
              className="ml-0.5 size-3 shrink-0 animate-spin text-muted-ink"
            />
          )}
        </div>
      )}

      {/* Non-blocking sync conflict banner */}
      {syncConflict && (
        <div
          data-testid="sidebar-sync-conflict-banner"
          className="flex items-center justify-between gap-2 border-b border-hairline-soft bg-pane px-2.5 py-1.5 text-[11px]"
        >
          <span className="min-w-0 truncate text-muted-ink">
            {syncConflict.message}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="sidebar-open-synced-copy-btn"
              onClick={() => void handleOpenSyncedConflictCopy()}
              className="cursor-pointer rounded bg-brand-soft px-1.5 py-0.5 text-[10.5px] font-medium text-brand-text hover:opacity-90"
            >
              Open synced copy
            </button>
            <button
              type="button"
              aria-label="Dismiss sync notice"
              onClick={() => setSyncConflict(null)}
              className="cursor-pointer text-muted-ink hover:text-ink"
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking external session import error banner */}
      {importError && (
        <div
          role="alert"
          data-testid="sidebar-import-error-banner"
          className="flex items-start justify-between gap-2 border-b border-danger/35 bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger"
        >
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertCircle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words leading-snug">
              {importError}
            </span>
          </div>
          <button
            type="button"
            aria-label="Dismiss import error"
            onClick={() => setImportError(null)}
            className="shrink-0 cursor-pointer text-danger/80 hover:text-danger"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {/* Workspace Scope Toggle (shown when other projects exist outside open VS Code folders) */}
      {showScopeToggle && (
        <div className="flex items-center justify-between border-b border-hairline-soft px-2.5 py-1.5">
          <span className="text-[10.5px] font-medium text-muted-ink">
            {showAllProjects ? "All projects" : "Workspace scope"}
          </span>
          <button
            type="button"
            data-testid="sidebar-scope-toggle"
            aria-pressed={showAllProjects}
            onClick={() => changeShowAllProjects(!showAllProjects)}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors",
              showAllProjects
                ? "border-brand/40 bg-brand-soft text-brand-text"
                : "border-hairline bg-pane text-muted-ink hover:border-premium hover:bg-hover hover:text-ink",
            )}
          >
            <FolderOpen className="size-3" />
            <span>
              {showAllProjects
                ? "Current workspace"
                : `All Projects (+${sidebarTree.hiddenOutOfScopeCount})`}
            </span>
          </button>
        </div>
      )}

      {/* Sessions & Project Groups */}
      <ScrollArea className="min-h-0 flex-1 px-2 py-1.5">
        {crossToolSearch && searchQuery.trim().length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <div className="px-1 text-[10.5px] font-semibold tracking-wider text-muted-ink uppercase">
              Cross-Tool Hits ({crossSearchQuery.data?.hits.length ?? 0})
            </div>
            {(crossSearchQuery.data?.hits ?? []).map(renderCrossToolHit)}
          </div>
        ) : organizeMode === "chronological" ? (
          <div className="flex flex-col gap-0.5">
            {activeDraft && renderDraftRow()}
            {sidebarTree.flat.length === 0 && !activeDraft ? (
              <div className="px-2 py-1.5 text-[11px] text-faint">
                {isSearching ? "No matching chats" : "No chats yet"}
              </div>
            ) : (
              renderSessionList("all-chats", sortByUiMode(sidebarTree.flat), 30)
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {searchQuery.trim() &&
              sidebarTree.groups.length === 0 &&
              sidebarTree.ungrouped.length === 0 && (
                <div className="px-2 py-1.5 text-[11px] text-faint">
                  No matching chats
                </div>
              )}
            {isSearching ? null : (
              <div data-testid="recent-chats" className="flex flex-col gap-0.5">
                <button
                  type="button"
                  data-testid="recents-toggle"
                  aria-expanded={!recentsCollapsed}
                  onClick={() => {
                    writeSectionCollapsed("recents", !recentsCollapsed);
                    setRecentsCollapsed(!recentsCollapsed);
                  }}
                  className={sectionHeading}
                >
                  <span>Recents</span>
                  {recentsCollapsed ? (
                    <>
                      <span className="font-normal text-faint tabular-nums">
                        {recentSessions.length}
                      </span>
                      <ChevronRight className="size-3" aria-hidden="true" />
                      {renderRunningBadge(recentSessions, "recents-running")}
                    </>
                  ) : (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  )}
                </button>
                {sidebarTree.ungroupedHasDraft && renderDraftRow()}
                {recentsCollapsed ? null : recentSessions.length === 0 ? (
                  <div className="px-2.5 py-1.5 text-[11px] text-faint">
                    No chats yet
                  </div>
                ) : (
                  renderSessionList(
                    "recents",
                    recentSessions,
                    RECENT_SESSIONS_SHOWN,
                    true,
                  )
                )}
              </div>
            )}
            {/* Chats without a project are in Recents; a search has to list them. */}
            {isSearching
              ? sortByUiMode(sidebarTree.ungrouped).map((session) =>
                  renderSessionRow(session),
                )
              : null}
            {visibleGroups.length > 0 && !isSearching ? (
              <div className={cn(sectionHeading, "-mb-2 cursor-default hover:text-muted-ink")}>
                Projects
              </div>
            ) : null}
            {visibleGroups.map(renderGroup)}

            {renderListControls("projects", hiddenGroupCount, PROJECTS_SHOWN)}
            {emptyGroups.length > 0 ? (
              <button
                type="button"
                data-testid="projects-show-empty"
                aria-expanded={emptyProjectsShown}
                onClick={() => setEmptyProjectsShown((shown) => !shown)}
                className="inline-flex cursor-pointer items-center gap-1.5 self-start rounded-md px-2 py-1 text-[11px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
              >
                {emptyProjectsShown ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
                {emptyProjectsLabel(emptyGroups.length)}
              </button>
            ) : null}
            {emptyProjectsShown ? emptyGroups.map(renderGroup) : null}
          </div>
        )}

        {/* Collapsible Archived Section */}
        {sidebarTree.archived.length > 0 && (
          <div className="mt-4 border-t border-hairline-soft pt-2">
            <button
              type="button"
              onClick={() => setArchivedExpanded((v) => !v)}
              className="flex h-7 w-full cursor-pointer items-center justify-between rounded-md px-2 text-[11px] font-medium text-muted-ink hover:bg-hover hover:text-ink"
            >
              <span className="inline-flex items-center gap-1.5">
                <Archive className="size-3" />
                <span>Archived ({sidebarTree.archived.length})</span>
              </span>
              {archivedExpanded ? (
                <ChevronDown className="size-3" />
              ) : (
                <ChevronRight className="size-3" />
              )}
            </button>
            {archivedExpanded && (
              <div className="mt-1 flex flex-col gap-0.5 opacity-80">
                {sidebarTree.archived.map((session) => renderSession(session))}
              </div>
            )}
          </div>
        )}
      </ScrollArea>

      <RestartToUpdate className="mx-2.5 mb-2.5" />

      {/* Import Sessions & Projects Dialog */}
      <ImportSessionsDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        onImported={(imported) => {
          useAppStore.getState().seedSessionPrefsFromSummary(imported);
          setActiveSession(imported.sessionId, imported.title);
          if (imported.workingDir) setActiveProjectPath(imported.workingDir);
          refreshSessions();
          void queryClient.invalidateQueries({
            queryKey: ["chat", "history", imported.sessionId],
          });
          onSessionSelected?.();
          void callRpc("sessions.attach", { sessionId: imported.sessionId })
            .then((res) => {
              useAppStore.getState().seedSessionPrefsFromSummary(res.session);
              reconcileStaleLiveTurnForSession(
                res.session.sessionId,
                res.session.status,
              );
            })
            .catch(() => {});
        }}
      />
    </aside>
  );
}
