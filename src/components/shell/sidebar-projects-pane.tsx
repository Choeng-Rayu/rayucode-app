import * as React from "react"
import {
  deriveSidebarTree,
  formatActiveProductLabel,
  formatSessionSourceLabel,
  type ActiveProductId,
  type SessionSourceFilter,
  type SidebarWorkspaceLike,
} from "@rayu-dev/rayucode-session-core/client"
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
} from "@rayu-dev/rayucode-message-ui"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  getFileManagerName,
  indexWorkspaceFolders,
  normalizeWorkspacePathKey,
  pathMatchesWorkspaceFolder,
  shortenHomeDisplayPath,
} from "@/lib/platform-paths"
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  Eye,
  Folder,
  GitBranch,
  GripVertical,
  Laptop,
  List,
  Loader2,
  MessageCircle,
  Monitor,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Settings,
  SlidersHorizontal,
  SquarePen,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { useStore } from "zustand"
import { createStore } from "zustand/vanilla"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  prefetchTraceTurns,
  traceKeys,
  useLiveTraceStore,
} from "@/features/execution-trace"
import { fetchSessions, sessionsQueryOptions } from "@/features/sessions"
import { useAppStore } from "@/lib/app-store"
import { closeTabsOf } from "@/lib/chat-tabs-store"
import { formatRelativeTimestamp, isTempDirectoryPath } from "@/lib/harness-adapter"
import {
  ipcClient,
  type ProjectGroup,
  type ProjectGroupSessionItem,
  type SidebarProjectMeta,
  type SidebarSectionItem,
  type SidebarState,
} from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { AgentSourceBadge, AgentSourceIcon } from "./agent-source-badge"
import { ChatRowMenu, openChatIn, wantsNewTab, type ChatPlace } from "./chat-row-menu"
import { CreateProjectDialog } from "./create-project-dialog"
import { EditProjectDialog } from "./edit-project-dialog"
import { ImportSessionsDialog } from "./import-sessions-dialog"
import { ProjectIconGlyph } from "./project-icon-picker"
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
} from "../../../electron/shared/session-list-window.js"

const SOURCE_FILTER_ORDER: SessionSourceFilter[] = [
  "all",
  "rayu",
  "claude",
  "codex",
  "cursor",
  "opencode",
  "pi",
  "antigravity",
]

const SOURCE_FILTER_LABELS: Record<SessionSourceFilter, string> = {
  all: "All",
  rayu: "Rayu",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Antigravity",
}

const SYNTHETIC_EXTERNAL_SESSION_RE =
  /^(claude_code|claude_desktop|codex|codex_desktop|cursor|opencode|pi|antigravity):(.+)$/

function parseSyntheticExternalId(
  sessionId: string
): { source: string; externalSessionId: string } | null {
  const match = SYNTHETIC_EXTERNAL_SESSION_RE.exec(sessionId.trim())
  if (!match) return null
  const externalSessionId = match[2]?.trim() ?? ""
  if (!externalSessionId) return null
  return { source: match[1], externalSessionId }
}

interface ChatListItem {
  id: string
  title: string
  route?: string
  projectId?: string
  projectName?: string
  workingDir?: string
  connection: "local" | "cloud"
  relativeTime: string
  updatedAtMs: number
  saved?: boolean
  parentSessionId?: string
  agentStatus?: string
  activeProducts?: ActiveProductId[]
  source?: string
  externalSessionId?: string
  externalPath?: string
  externalProjectName?: string
  imported?: boolean
  syncStale?: boolean
}

interface MergedProject extends SidebarProjectMeta {
  expanded: boolean
  hasDraft: boolean
  lastActivityMs: number
  sessions: ChatListItem[]
}

type HoverCardTarget =
  | { kind: "project"; project: MergedProject }
  | { kind: "chat"; chat: ChatListItem; project: MergedProject | null }

type ActiveHoverCard = HoverCardTarget & { top: number; left: number }

// Transient hover previews live outside the pane's state so opening and closing
// a card never re-renders the project/chat list.
type SidebarHoverStore = ReturnType<typeof createSidebarHoverStore>
const createSidebarHoverStore = () =>
  createStore<{ card: ActiveHoverCard | null }>(() => ({ card: null }))

interface SidebarHoverPreviewProps {
  store: SidebarHoverStore
  onCancelHide: () => void
  onMouseLeave: () => void
  onToggleProjectPin: (project: MergedProject) => void
  onEditProject: (project: MergedProject) => void
  dismissHoverCard: () => void
}

/** Only the floating preview follows hover state; the list itself stays untouched. */
function SidebarHoverPreview({
  store,
  onCancelHide,
  onMouseLeave,
  onToggleProjectPin,
  onEditProject,
  dismissHoverCard,
}: SidebarHoverPreviewProps) {
  const card = useStore(store, (s) => s.card)
  if (!card) return null

  return (
    <div
      data-testid={
        card.kind === "project" ? "project-hover-card" : "chat-hover-card"
      }
      onMouseEnter={onCancelHide}
      onMouseLeave={onMouseLeave}
      style={{ top: `${card.top}px`, left: `${card.left}px` }}
      className="fixed z-50 w-[268px] rounded-2xl border border-premium-hi bg-popover p-1.5 text-ink shadow-bevel-card shadow-rayu-2"
    >
      {card.kind === "project" ? (
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-2 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-2 text-[14px] font-medium text-ink">
              <ProjectIconGlyph
                iconKind={card.project.iconKind}
                iconValue={card.project.iconValue}
                iconColor={card.project.iconColor}
                expanded={card.project.expanded}
              />
              <span className="truncate">{card.project.name}</span>
            </div>
            <button
              type="button"
              aria-label={
                card.project.pinned ? "Unpin project" : "Pin project"
              }
              data-testid="hover-card-pin-project"
              onClick={() => onToggleProjectPin(card.project)}
              className={cn(
                "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink",
                card.project.pinned && "text-brand-text"
              )}
            >
              <Pin className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-2 px-2.5 pb-2 text-xs text-muted-ink">
            <MessageCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {card.project.sessions.length} chat
              {card.project.sessions.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="mx-1.5 h-px bg-hairline-soft" />

          <div className="flex flex-col gap-1.5 px-2.5 py-2 text-xs text-body">
            {card.project.gitRemote ? (
              <div className="flex items-center gap-2 truncate">
                <GitBranch
                  className="size-3.5 shrink-0 text-muted-ink"
                  aria-hidden="true"
                />
                <span className="truncate font-mono text-[12px]">
                  {card.project.gitRemote}
                </span>
              </div>
            ) : null}
            <div className="flex items-center gap-2 truncate">
              <Folder
                className="size-3.5 shrink-0 text-muted-ink"
                aria-hidden="true"
              />
              <span className="truncate font-mono text-[12px]">
                {shortenDisplayPath(card.project.folders[0] ?? "~/workspace")}
              </span>
            </div>
          </div>

          <div className="mx-1.5 h-px bg-hairline-soft" />

          <button
            type="button"
            data-testid="hover-card-edit-project"
            onClick={() => {
              onEditProject(card.project)
              dismissHoverCard()
            }}
            className="mt-1 flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13.5px] text-body transition-colors hover:bg-hover hover:text-ink"
          >
            <Settings
              className="size-3.5 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
            <span>Edit project</span>
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5 px-2.5 py-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-medium text-ink">
              <span className="line-clamp-2">{card.chat.title}</span>
              <span
                data-connection={card.chat.connection}
                className="inline-flex shrink-0 items-center"
              >
                {card.chat.connection === "local" ? (
                  <Laptop
                    className="size-3.5 text-muted-ink"
                    aria-hidden="true"
                  />
                ) : (
                  <Cloud
                    className="size-3.5 text-muted-ink"
                    aria-hidden="true"
                  />
                )}
              </span>
            </div>
            <span className="shrink-0 font-mono text-[11.5px] text-muted-ink">
              {card.chat.relativeTime}
            </span>
          </div>
          {card.project ? (
            <div className="flex items-center gap-1.5 text-xs text-muted-ink">
              <ProjectIconGlyph
                iconKind={card.project.iconKind}
                iconValue={card.project.iconValue}
                iconColor={card.project.iconColor}
                className="size-3.5 text-[12px]"
              />
              <span className="truncate">{card.project.name}</span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

function useHoverTimer() {
  const timer = React.useRef<number | undefined>(undefined)
  const cancel = React.useCallback(() => {
    if (timer.current === undefined) return
    window.clearTimeout(timer.current)
    timer.current = undefined
  }, [])
  React.useEffect(() => cancel, [cancel])
  const schedule = (delay: number, run?: () => void) => {
    cancel()
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      run?.()
    }, delay)
  }
  return { schedule, cancel, pending: () => timer.current !== undefined }
}

// Wait for the pointer to rest so sweeping rows opens nothing, reads no layout, prefetches nothing.
const HOVER_INTENT_MS = 220
// Time the card stays up while the pointer crosses between a row and its card.
const HOVER_HIDE_MS = 140
// Rows passing under the cursor while the list scrolls must not open previews.
const SCROLL_IDLE_MS = 140

const FLAT_CHATS_SHOWN = 30

const EMPTY_SIDEBAR_STATE: SidebarState = {
  projects: [],
  sections: [],
  pinnedChatIds: [],
  archivedChatIds: [],
  organizeBy: "project",
  sortBy: "updated",
  showProjectChatsInRecents: true,
  manualProjectOrder: [],
  collapsedProjectIds: [],
  hiddenProjectPaths: [],
}

function shortenDisplayPath(rawPath: string): string {
  return shortenHomeDisplayPath(rawPath)
}

function normalizePathForMatch(raw?: string | null): string {
  return normalizeWorkspacePathKey(raw).toLowerCase()
}

function pathMatchesFolder(sessionDir: string, folder: string): boolean {
  return pathMatchesWorkspaceFolder(sessionDir, folder)
}

export interface SidebarProjectsPaneProps {
  onOpenSession: (sessionId: string, route?: string, title?: string) => void
  searchQuery?: string
}

export function SidebarProjectsPane({
  onOpenSession,
  searchQuery = "",
}: SidebarProjectsPaneProps) {
  const queryClient = useQueryClient()
  const activeRoute = useAppStore((s) => s.activeRoute)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const activeDraft = useAppStore((s) => s.activeDraft)
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const daemonMode = useAppStore((s) => s.daemonMode)
  const setActiveSession = useAppStore((s) => s.setActiveSession)
  const setActiveSessionTitle = useAppStore((s) => s.setActiveSessionTitle)
  const setActiveRoute = useAppStore((s) => s.setActiveRoute)
  const openNewChatDraft = useAppStore((s) => s.openNewChatDraft)
  const liveSessionIds = useLiveTraceStore((s) => s.liveSessionIds)
  const midTurnMessagesBySession = useAppStore(
    (s) => s.midTurnMessagesBySession
  )

  const sessionsQuery = useQuery(sessionsQueryOptions())
  const projectsQuery = useQuery({
    queryKey: ["sessions", "projects", daemonMode],
    queryFn: () => ipcClient.sessions.listProjects(),
    staleTime: 15_000,
    // The key changes when the engine drops or returns; keep the list meanwhile.
    placeholderData: keepPreviousData,
  })
  const recentsQuery = useQuery({
    queryKey: ["sessions", "recents", daemonMode],
    queryFn: () => ipcClient.sessions.listRecents(),
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  })

  const [sidebarState, setSidebarState] =
    React.useState<SidebarState>(EMPTY_SIDEBAR_STATE)
  const [expandedOverrides, setExpandedOverrides] = React.useState<
    Record<string, boolean>
  >({})
  // How many chats each list shows; a missing list shows its first few.
  const [listLimits, setListLimits] = React.useState<Record<string, number>>({})
  // Chats whose agents are listed or not, by list. A missing one decides itself.
  const [agentsOpen, setAgentsOpen] = React.useState<Record<string, boolean>>({})
  const [recentsCollapsed, setRecentsCollapsed] = React.useState(() =>
    readSectionCollapsed("recents")
  )
  const [projectsCollapsed, setProjectsCollapsed] = React.useState(false)
  const [emptyProjectsShown, setEmptyProjectsShown] = React.useState(false)
  // Empty projects that stay in the list until this window closes.
  const [createdFolders, setCreatedFolders] = React.useState<readonly string[]>([])
  const [editingProject, setEditingProject] =
    React.useState<SidebarProjectMeta | null>(null)
  const [creatingProject, setCreatingProject] = React.useState(false)
  const [importDialogOpen, setImportDialogOpen] = React.useState(false)
  const [sourceFilter, setSourceFilter] =
    React.useState<SessionSourceFilter>("all")
  const sourceSessionsQuery = useQuery({
    queryKey: ["sessions", "list", "source", sourceFilter, daemonMode],
    queryFn: () =>
      fetchSessions({ includeExternal: true, sources: [sourceFilter] }),
    enabled: sourceFilter !== "all" && sourceFilter !== "rayu",
    staleTime: 15_000,
  })
  const [openingChatId, setOpeningChatId] = React.useState<string | null>(null)
  const openingChatRef = React.useRef<string | null>(null)
  const [creatingSection, setCreatingSection] = React.useState(false)
  const [newSectionName, setNewSectionName] = React.useState("")
  const [renamingChatId, setRenamingChatId] = React.useState<string | null>(
    null
  )
  const [renamingTitle, setRenamingTitle] = React.useState("")
  // A chat can be in Recents and in its project; rename only the clicked row.
  const [renamingInRecents, setRenamingInRecents] = React.useState(false)
  /** The row whose menu is open. Recents and projects can both list the same chat. */
  const [rowMenu, setRowMenu] = React.useState<string | null>(null)
  const [hoverStore] = React.useState(createSidebarHoverStore)
  const menuOpenCount = React.useRef(0)

  const hoverIntent = useHoverTimer()
  const hideCard = useHoverTimer()
  const titleIntent = useHoverTimer()
  const titleTarget = React.useRef<HTMLElement | null>(null)
  const scrollIdle = useHoverTimer()

  React.useEffect(() => {
    let cancelled = false
    void ipcClient.sidebar.getState().then((savedState) => {
      if (cancelled) return
      setSidebarState({
        ...EMPTY_SIDEBAR_STATE,
        ...savedState,
        collapsedProjectIds: savedState.collapsedProjectIds ?? [],
        hiddenProjectPaths: savedState.hiddenProjectPaths ?? [],
      })
    })
    const unsubscribeExternal = ipcClient.sidebar.onStateChange((updated) => {
      if (cancelled) return
      setSidebarState({
        ...EMPTY_SIDEBAR_STATE,
        ...updated,
        collapsedProjectIds: updated.collapsedProjectIds ?? [],
        hiddenProjectPaths: updated.hiddenProjectPaths ?? [],
      })
      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
    })
    return () => {
      cancelled = true
      unsubscribeExternal()
    }
  }, [daemonMode, queryClient])

  const persistSidebarState = React.useCallback(
    (updater: (prev: SidebarState) => SidebarState) => {
      setSidebarState((prev) => {
        const next = updater(prev)
        void ipcClient.sidebar.saveState(next)
        return next
      })
    },
    []
  )

  const clearTitleReveal = () => {
    titleIntent.cancel()
    titleTarget.current?.removeAttribute("title")
    titleTarget.current = null
  }

  const dismissHoverCard = () => {
    hoverIntent.cancel()
    hideCard.cancel()
    clearTitleReveal()
    hoverStore.setState({ card: null })
  }

  const scheduleHoverIntent = (anchor: HTMLElement, run: () => void) => {
    if (menuOpenCount.current > 0 || scrollIdle.pending()) return
    hoverIntent.schedule(HOVER_INTENT_MS, () => {
      if (anchor.isConnected) run()
    })
  }

  const scheduleHideHoverCard = () => {
    hoverIntent.cancel()
    if (hoverStore.getState().card) {
      hideCard.schedule(HOVER_HIDE_MS, () =>
        hoverStore.setState({ card: null })
      )
    }
  }

  const showHoverCard = (target: HoverCardTarget, anchor: HTMLElement) => {
    hideCard.cancel()
    const rect = anchor.getBoundingClientRect()
    const height = target.kind === "project" ? 210 : 110
    hoverStore.setState({
      card: {
        ...target,
        top: Math.max(12, Math.min(rect.top - 4, window.innerHeight - height)),
        left: rect.right + 10,
      },
    })
  }

  const scheduleTitleReveal = (el: HTMLElement, title: string) => {
    if (menuOpenCount.current > 0 || scrollIdle.pending()) return
    titleIntent.schedule(HOVER_INTENT_MS, () => {
      if (!el.isConnected) return
      titleTarget.current = el
      el.title = el.scrollWidth > el.clientWidth ? title : ""
    })
  }

  const handleSidebarScroll = () => {
    if (!scrollIdle.pending()) dismissHoverCard()
    scrollIdle.schedule(SCROLL_IDLE_MS)
  }

  const handleMenuOpenChange = (open: boolean) => {
    if (open) dismissHoverCard()
    menuOpenCount.current = Math.max(
      0,
      menuOpenCount.current + (open ? 1 : -1)
    )
  }

  const baseProjects: ProjectGroup[] = React.useMemo(
    () => projectsQuery.data ?? [],
    [projectsQuery.data]
  )
  const baseRecents: ProjectGroupSessionItem[] = React.useMemo(
    () => recentsQuery.data ?? [],
    [recentsQuery.data]
  )
  const liveSessions = React.useMemo(() => {
    const base = sessionsQuery.data ?? []
    const extra =
      sourceFilter !== "all" && sourceFilter !== "rayu"
        ? (sourceSessionsQuery.data ?? [])
        : []
    if (extra.length === 0) return base
    const byId = new Map(base.map((session) => [session.id, session]))
    for (const session of extra) {
      byId.set(session.id, session)
    }
    return Array.from(byId.values())
  }, [sessionsQuery.data, sourceFilter, sourceSessionsQuery.data])
  const runningSessionIds = React.useMemo(() => {
    const running = new Set<string>()
    for (const sid of Object.keys(liveSessionIds)) {
      if (liveSessionIds[sid]) {
        running.add(sid)
      }
    }
    for (const session of liveSessions) {
      const normalized = session.status?.trim().toLowerCase()
      if (normalized === "running" || normalized === "processing") {
        running.add(session.id)
      }
    }
    return running
  }, [liveSessions, liveSessionIds])

  const archivedSet = React.useMemo(
    () => new Set(sidebarState.archivedChatIds),
    [sidebarState.archivedChatIds]
  )
  const [unpinnedChatIds, setUnpinnedChatIds] = React.useState<Set<string>>(
    () => new Set()
  )
  const pinnedChatSet = React.useMemo(() => {
    const next = new Set(sidebarState.pinnedChatIds)
    for (const session of liveSessions) {
      if (session.saved && !unpinnedChatIds.has(session.id)) {
        next.add(session.id)
      }
    }
    return next
  }, [liveSessions, sidebarState.pinnedChatIds, unpinnedChatIds])
  const collapsedSet = React.useMemo(
    () => new Set(sidebarState.collapsedProjectIds ?? []),
    [sidebarState.collapsedProjectIds]
  )
  const hiddenPathSet = React.useMemo(
    () =>
      new Set(
        (sidebarState.hiddenProjectPaths ?? [])
          .map((p) => normalizePathForMatch(p))
          .filter(Boolean)
      ),
    [sidebarState.hiddenProjectPaths]
  )

  const normalizedSearch = React.useDeferredValue(searchQuery.trim().toLowerCase())

  // Build deduplicated project list and derive strict disjoint grouping via deriveSidebarTree
  const sessionPool = React.useMemo(() => {
    const baseById = new Map(baseProjects.map((bp) => [bp.id, bp]))
    const baseByPath = new Map<string, number>()
    baseProjects.forEach((project, index) => {
      const key = normalizePathForMatch(project.path)
      if (key && !baseByPath.has(key)) baseByPath.set(key, index)
    })
    const liveById = new Map(liveSessions.map((s) => [s.id, s]))

    const candidateMetas: Array<{
      meta: SidebarProjectMeta
      baseGroup?: ProjectGroup
    }> = []
    const seenIds = new Set<string>()
    const seenNormFolders = new Set<string>()

    for (const saved of sidebarState.projects) {
      if (seenIds.has(saved.id)) continue
      const savedNormFolders = saved.folders
        .map((f) => normalizePathForMatch(f))
        .filter(Boolean)
      if (
        savedNormFolders.length > 0 &&
        savedNormFolders.every((nf) => seenNormFolders.has(nf))
      ) {
        continue
      }
      seenIds.add(saved.id)
      for (const nf of savedNormFolders) {
        seenNormFolders.add(nf)
      }
      let firstMatch = baseProjects.length
      for (const folder of savedNormFolders) {
        firstMatch = Math.min(firstMatch, baseByPath.get(folder) ?? firstMatch)
      }
      candidateMetas.push({
        meta: saved,
        baseGroup: baseById.get(saved.id) ?? baseProjects[firstMatch],
      })
    }

    // Do NOT halt project auto-discovery simply because sidebarState.projects.length > 0;
    // still skip temp directories and explicitly hidden paths.
    for (const bp of baseProjects) {
      if (seenIds.has(bp.id)) continue
      if (isTempDirectoryPath(bp.path)) continue
      const nf = normalizePathForMatch(bp.path)
      if (nf && (seenNormFolders.has(nf) || hiddenPathSet.has(nf))) continue
      if (nf) seenNormFolders.add(nf)
      seenIds.add(bp.id)
      candidateMetas.push({
        meta: {
          id: bp.id,
          name: bp.name,
          folders: [bp.path],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          pinned: false,
          sectionId: null,
          updatedAt: 0,
        },
        baseGroup: bp,
      })
    }

    const candidateById = new Map(
      candidateMetas.map((entry) => [entry.meta.id, entry])
    )

    // Collect unified deduplicated session pool from liveSessions, baseProjects, and baseRecents
    const chatMap = new Map<string, ChatListItem>()
    const explicitOwnerBySessionId = new Map<string, string>()

    const matchBestProject = indexWorkspaceFolders(candidateMetas.map(({ meta }) => meta))

    for (const session of liveSessions) {
      if (session.archived || archivedSet.has(session.id)) continue
      const owner = matchBestProject(session.workingDir)
      if (!owner && isTempDirectoryPath(session.workingDir)) continue
      if (owner) {
        explicitOwnerBySessionId.set(session.id, owner.id)
      }
      const updatedAtMs = session.updatedAtMs ?? 0
      chatMap.set(session.id, {
        id: session.id,
        title: readableSessionTitle(session.title),
        projectId: owner?.id,
        projectName: owner?.name,
        workingDir: session.workingDir,
        connection:
          session.connection ??
          (session.id.startsWith("ses_") ? "cloud" : "local"),
        relativeTime: formatRelativeTimestamp(
          session.updatedAtMs,
          session.updatedAt || "Now"
        ),
        updatedAtMs,
        saved: session.saved,
        parentSessionId: session.parentSessionId,
        agentStatus: session.agentStatus,
        ...(session.activeProducts && session.activeProducts.length > 0
          ? { activeProducts: session.activeProducts }
          : {}),
        source: session.source ?? "rayu",
        externalSessionId: session.externalSessionId,
        externalPath: session.externalPath,
        externalProjectName: session.externalProjectName,
        imported: session.imported,
        syncStale: session.syncStale,
      })
    }

    // Fallback for test/mock ProjectGroups whose sessions lack workingDir on liveSessions
    for (const { meta, baseGroup } of candidateMetas) {
      if (!baseGroup) continue
      for (const raw of baseGroup.sessions) {
        if (archivedSet.has(raw.id)) continue
        const existing = chatMap.get(raw.id)
        if (existing) {
          if (raw.route && !existing.route) {
            existing.route = raw.route
          }
          continue
        }
        if (raw.workingDir) {
          const matchesOwn = meta.folders.some((f) =>
            pathMatchesFolder(raw.workingDir!, f)
          )
          if (!matchesOwn) continue
        }
        const live = liveById.get(raw.id)
        if (live?.workingDir) continue
        explicitOwnerBySessionId.set(raw.id, meta.id)
        const updatedAtMs = raw.updatedAtMs ?? live?.updatedAtMs ?? 0
        chatMap.set(raw.id, {
          id: raw.id,
          title: live?.title ?? raw.title,
          route: raw.route,
          projectId: meta.id,
          projectName: meta.name,
          workingDir: raw.workingDir ?? meta.folders[0],
          connection:
            raw.connection ??
            live?.connection ??
            (raw.id.startsWith("ses_") ? "cloud" : "local"),
          relativeTime: formatRelativeTimestamp(
            updatedAtMs || undefined,
            raw.updatedAt ?? live?.updatedAt ?? "Now"
          ),
          updatedAtMs,
          saved: raw.saved ?? live?.saved,
          ...((raw.activeProducts ?? live?.activeProducts)?.length
            ? { activeProducts: raw.activeProducts ?? live?.activeProducts }
            : {}),
          source: raw.source ?? live?.source ?? "rayu",
          externalSessionId: raw.externalSessionId ?? live?.externalSessionId,
          externalPath: raw.externalPath ?? live?.externalPath,
          externalProjectName:
            raw.externalProjectName ?? live?.externalProjectName,
          imported: raw.imported ?? live?.imported,
          syncStale: raw.syncStale ?? live?.syncStale,
        })
      }
    }

    // Include any mock/recent sessions absent from liveSessions (e.g. swarm route entries)
    for (const raw of baseRecents) {
      if (archivedSet.has(raw.id)) continue
      const existing = chatMap.get(raw.id)
      if (existing) {
        if (raw.route && !existing.route) {
          existing.route = raw.route
        }
        continue
      }
      const live = liveById.get(raw.id)
      const workingDir = raw.workingDir ?? live?.workingDir
      const owner = matchBestProject(workingDir)
      if (!owner && isTempDirectoryPath(workingDir)) continue
      if (owner) {
        explicitOwnerBySessionId.set(raw.id, owner.id)
      }
      const updatedAtMs = raw.updatedAtMs ?? live?.updatedAtMs ?? 0
      chatMap.set(raw.id, {
        id: raw.id,
        title: live?.title ?? raw.title,
        route: raw.route,
        projectId: owner?.id,
        projectName: owner?.name,
        workingDir,
        connection:
          raw.connection ??
          live?.connection ??
          (raw.id.startsWith("ses_") ? "cloud" : "local"),
        relativeTime: formatRelativeTimestamp(
          updatedAtMs || undefined,
          raw.updatedAt ?? live?.updatedAt ?? "Now"
        ),
        updatedAtMs,
        saved: raw.saved ?? live?.saved,
        ...((raw.activeProducts ?? live?.activeProducts)?.length
          ? { activeProducts: raw.activeProducts ?? live?.activeProducts }
          : {}),
        source: raw.source ?? live?.source ?? "rayu",
        externalSessionId: raw.externalSessionId ?? live?.externalSessionId,
        externalPath: raw.externalPath ?? live?.externalPath,
        externalProjectName:
          raw.externalProjectName ?? live?.externalProjectName,
        imported: raw.imported ?? live?.imported,
        syncStale: raw.syncStale ?? live?.syncStale,
      })
    }

    const explicitIdsByWorkspace = new Map<string, string[]>()
    for (const [sid, wsId] of explicitOwnerBySessionId.entries()) {
      const bucket = explicitIdsByWorkspace.get(wsId) ?? []
      bucket.push(sid)
      explicitIdsByWorkspace.set(wsId, bucket)
    }

    const workspaceInputs: SidebarWorkspaceLike[] = candidateMetas.map(
      ({ meta }) => ({
        id: meta.id,
        name: meta.name,
        path: meta.folders[0] ?? "",
        canonicalPath: meta.folders[0] ?? "",
        sessionIds: explicitIdsByWorkspace.get(meta.id) ?? [],
        hidden: false,
        lastOpenedAt: meta.updatedAt,
      })
    )

    const allSessions = Array.from(chatMap.values())
    return { allSessions, candidateById, workspaceInputs }
  }, [archivedSet, baseProjects, baseRecents, hiddenPathSet, liveSessions, sidebarState.projects])

  const { agentsOf, titleById, mergedProjects, sourceCounts, filterTree } = React.useMemo(() => {
    const { allSessions, candidateById, workspaceInputs } = sessionPool
    const { chats, agentsOf } = groupAgentChats(allSessions, (session) =>
      pinnedChatSet.has(session.id)
    )

    const derivedAll = deriveSidebarTree({
      sessions: chats,
      workspaces: workspaceInputs,
      pinnedSessionIds: sidebarState.pinnedChatIds,
      archivedSessionIds: sidebarState.archivedChatIds,
      collapsedWorkspaceIds: sidebarState.collapsedProjectIds ?? [],
      manualWorkspaceOrder: sidebarState.manualProjectOrder,
      viewMode: sidebarState.organizeBy === "flat" ? "flat" : "grouped",
      sortBy: sidebarState.sortBy,
      sourceFilter,
      activeDraft,
    })

    const deriveFilteredTree = (normalizedSearch: string) => normalizedSearch
      ? deriveSidebarTree({
          sessions: filterSessionsByWords(allSessions, normalizedSearch),
          workspaces: workspaceInputs,
          pinnedSessionIds: sidebarState.pinnedChatIds,
          archivedSessionIds: sidebarState.archivedChatIds,
          collapsedWorkspaceIds: sidebarState.collapsedProjectIds ?? [],
          manualWorkspaceOrder: sidebarState.manualProjectOrder,
          viewMode: sidebarState.organizeBy === "flat" ? "flat" : "grouped",
          sortBy: sidebarState.sortBy,
          searchQuery: sidebarTreeQuery(normalizedSearch),
          sourceFilter,
          activeDraft,
        })
      : derivedAll

    const toMergedProjects = (
      tree: typeof derivedAll,
      forceExpand: boolean
    ): MergedProject[] => {
      const mapped = tree.groups.map((group) => {
        const entry = candidateById.get(group.workspace.id)
        const meta: SidebarProjectMeta = entry?.meta ?? {
          id: group.workspace.id,
          name: group.workspace.name,
          folders: group.workspace.path ? [group.workspace.path] : [],
          iconKind: "icon",
          iconValue: "folder",
          iconColor: "folder",
          pinned: false,
          sectionId: null,
          updatedAt: group.latestUpdatedAtMs,
        }
        const expanded = forceExpand
          ? true
          : (expandedOverrides[meta.id] ??
            (collapsedSet.has(meta.id)
              ? false
              : (entry?.baseGroup?.expanded ?? !group.isCollapsed)))
        return {
          ...meta,
          expanded,
          hasDraft: group.hasDraft,
          lastActivityMs: Math.max(meta.updatedAt ?? 0, group.latestUpdatedAtMs),
          sessions: group.sessions.map((s) => ({
            ...s,
            projectId: meta.id,
            projectName: meta.name,
          })),
        }
      })

      // Keep pinned projects at the top while preserving deriveSidebarTree sort order within groups
      const orderIdx = new Map(
        sidebarState.manualProjectOrder.map((id, i) => [id, i])
      )
      mapped.sort((a, b) => {
        const aPin = a.pinned ? 1 : 0
        const bPin = b.pinned ? 1 : 0
        if (aPin !== bPin) return bPin - aPin
        if (sidebarState.sortBy === "manual") {
          const ai = orderIdx.get(a.id) ?? Number.MAX_SAFE_INTEGER
          const bi = orderIdx.get(b.id) ?? Number.MAX_SAFE_INTEGER
          if (ai !== bi) return ai - bi
        }
        return b.lastActivityMs - a.lastActivityMs
      })
      return mapped
    }

    const allMerged = toMergedProjects(derivedAll, false)
    return {
      agentsOf,
      titleById: new Map(allSessions.map((session) => [session.id, session.title])),
      mergedProjects: allMerged,
      sourceCounts: derivedAll.sourceCounts,
      filterTree: (query: string) => {
        const tree = deriveFilteredTree(query)
        return { tree, projects: query ? toMergedProjects(tree, true) : allMerged }
      },
    }
  }, [
    activeDraft, collapsedSet, expandedOverrides, pinnedChatSet, sessionPool,
    sidebarState.archivedChatIds, sidebarState.collapsedProjectIds,
    sidebarState.manualProjectOrder, sidebarState.organizeBy,
    sidebarState.pinnedChatIds, sidebarState.sortBy, sourceFilter,
  ])

  const { filteredProjects, filteredRecentChats, allFlatChats, ungroupedHasDraft } = React.useMemo(() => {
    const { tree: derivedFiltered, projects: filteredMerged } = filterTree(normalizedSearch)

    const sortFlatWithPins = (list: ChatListItem[]): ChatListItem[] =>
      [...list].sort((a, b) => {
        const aPin = pinnedChatSet.has(a.id) ? 1 : 0
        const bPin = pinnedChatSet.has(b.id) ? 1 : 0
        if (aPin !== bPin) return bPin - aPin
        return b.updatedAtMs - a.updatedAtMs
      })

    const flatList = sortFlatWithPins(derivedFiltered.flat)
    // Search results already list project chats under their project.
    const recentsList =
      sidebarState.showProjectChatsInRecents && !normalizedSearch
        ? flatList
        : derivedFiltered.ungrouped

    return {
      filteredProjects: filteredMerged,
      filteredRecentChats: recentsList,
      allFlatChats: flatList,
      ungroupedHasDraft: derivedFiltered.ungroupedHasDraft,
    }
  }, [filterTree, normalizedSearch, pinnedChatSet, sidebarState.showProjectChatsInRecents])

  const projectById = React.useMemo(
    () => new Map(mergedProjects.map((p) => [p.id, p])),
    [mergedProjects]
  )

  const ensureProjectInState = React.useCallback(
    (
      proj: MergedProject,
      mutate: (meta: SidebarProjectMeta) => SidebarProjectMeta
    ) => {
      persistSidebarState((prev) => {
        const exists = prev.projects.some((p) => p.id === proj.id)
        const baseMeta: SidebarProjectMeta = exists
          ? prev.projects.find((p) => p.id === proj.id)!
          : {
              id: proj.id,
              name: proj.name,
              folders: proj.folders,
              iconKind: proj.iconKind,
              iconValue: proj.iconValue,
              iconColor: proj.iconColor,
              pinned: proj.pinned,
              sectionId: proj.sectionId ?? null,
              gitRemote: proj.gitRemote,
              updatedAt: Date.now(),
            }
        const updated = mutate(baseMeta)
        const nextProjects = exists
          ? prev.projects.map((p) => (p.id === proj.id ? updated : p))
          : [...prev.projects, updated]
        return { ...prev, projects: nextProjects }
      })
    },
    [persistSidebarState]
  )

  const handleToggleProjectExpanded = (proj: MergedProject) => {
    const nextExpanded = !proj.expanded
    setExpandedOverrides((prev) => ({ ...prev, [proj.id]: nextExpanded }))
    persistSidebarState((prev) => {
      const current = new Set(prev.collapsedProjectIds ?? [])
      if (nextExpanded) {
        current.delete(proj.id)
      } else {
        current.add(proj.id)
      }
      return { ...prev, collapsedProjectIds: Array.from(current) }
    })
  }

  const handleCreateProject = (project: SidebarProjectMeta) => {
    const primary = project.folders[0]
    const normNewFolders = new Set(
      project.folders.map((f) => normalizePathForMatch(f)).filter(Boolean)
    )
    setCreatedFolders((prev) => [...prev, ...normNewFolders])
    persistSidebarState((prev) => {
      const remaining = prev.projects.filter(
        (existing) =>
          existing.id !== project.id &&
          !existing.folders.some((f) =>
            normNewFolders.has(normalizePathForMatch(f))
          )
      )
      return {
        ...prev,
        projects: [project, ...remaining],
        manualProjectOrder: [
          project.id,
          ...prev.manualProjectOrder.filter((x) => x !== project.id),
        ],
        hiddenProjectPaths: (prev.hiddenProjectPaths ?? []).filter(
          (p) => !normNewFolders.has(normalizePathForMatch(p))
        ),
      }
    })
    setExpandedOverrides((prev) => ({ ...prev, [project.id]: true }))
    setProjectsCollapsed(false)
    if (primary) {
      useAppStore.getState().setActiveWorkspacePath(primary)
      void ipcClient.workspace.setPath(primary)
    }
    void queryClient.invalidateQueries({ queryKey: ["changes"] })
    void queryClient.invalidateQueries({ queryKey: ["inspector"] })
    void queryClient.invalidateQueries({ queryKey: ["plugins"] })
    void queryClient.invalidateQueries({ queryKey: ["sessions"] })
    toast(`Created project ${project.name}`)
  }

  const handleToggleProjectPin = (proj: MergedProject) => {
    const nextPinned = !proj.pinned
    ensureProjectInState(proj, (m) => ({
      ...m,
      pinned: nextPinned,
      updatedAt: Date.now(),
    }))
    toast(nextPinned ? `Pinned ${proj.name}` : `Unpinned ${proj.name}`)
  }

  const handleAssignProjectSection = (
    proj: MergedProject,
    sectionId: string | null
  ) => {
    ensureProjectInState(proj, (m) => ({
      ...m,
      sectionId,
      updatedAt: Date.now(),
    }))
    const sectionName =
      sidebarState.sections.find((s) => s.id === sectionId)?.name ?? "Projects"
    toast(`Moved ${proj.name} to ${sectionName}`)
  }

  const handleMoveProjectManual = (projId: string, delta: -1 | 1) => {
    const ids = mergedProjects.map((p) => p.id)
    const idx = ids.indexOf(projId)
    const nextIdx = idx + delta
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return
    const swapped = [...ids]
    ;[swapped[idx], swapped[nextIdx]] = [swapped[nextIdx], swapped[idx]]
    persistSidebarState((prev) => ({
      ...prev,
      sortBy: "manual",
      manualProjectOrder: swapped,
    }))
  }

  const handleRevealInFinder = (proj: MergedProject) => {
    const target = proj.folders[0]
    if (!target) {
      toast.error(`No folder configured for ${proj.name}`)
      return
    }
    void ipcClient.native.revealInFinder(target)
    toast(`Revealed ${shortenDisplayPath(target)} in ${getFileManagerName()}`)
  }

  const handleArchiveProjectChats = (proj: MergedProject) => {
    const ids = proj.sessions.map((s) => s.id)
    if (ids.length === 0) {
      toast(`No active chats to archive in ${proj.name}`)
      return
    }
    closeTabsOf(ids)
    if (ids.includes(useAppStore.getState().activeSessionId ?? "")) {
      setActiveSession(null)
      setActiveRoute("home")
    }
    persistSidebarState((prev) => ({
      ...prev,
      archivedChatIds: Array.from(new Set([...prev.archivedChatIds, ...ids])),
    }))
    void Promise.all(ids.map((id) => ipcClient.sessions.archive(id))).then(() =>
      queryClient.invalidateQueries({ queryKey: ["sessions"] })
    )
    toast(
      `Archived ${ids.length} chat${ids.length === 1 ? "" : "s"} in ${proj.name}`,
      {
        action: {
          label: "Undo",
          onClick: () => {
            persistSidebarState((prev) => ({
              ...prev,
              archivedChatIds: prev.archivedChatIds.filter(
                (id) => !ids.includes(id)
              ),
            }))
            void Promise.all(
              ids.map((id) => ipcClient.sessions.restore(id))
            ).then(() =>
              queryClient.invalidateQueries({ queryKey: ["sessions"] })
            )
          },
        },
      }
    )
  }

  const handleRemoveProject = (projectId: string) => {
    const target = mergedProjects.find((p) => p.id === projectId)
    const removedFolders = target?.folders ?? []
    persistSidebarState((prev) => ({
      ...prev,
      projects: prev.projects.filter((p) => p.id !== projectId),
      manualProjectOrder: prev.manualProjectOrder.filter(
        (id) => id !== projectId
      ),
      collapsedProjectIds: (prev.collapsedProjectIds ?? []).filter(
        (id) => id !== projectId
      ),
      hiddenProjectPaths: Array.from(
        new Set([...(prev.hiddenProjectPaths ?? []), ...removedFolders])
      ),
    }))
    dismissHoverCard()
    toast(`Removed ${target?.name ?? "project"} from sidebar`)
  }

  const handleSaveEditedProject = (updated: SidebarProjectMeta) => {
    persistSidebarState((prev) => {
      const exists = prev.projects.some((p) => p.id === updated.id)
      return {
        ...prev,
        projects: exists
          ? prev.projects.map((p) => (p.id === updated.id ? updated : p))
          : [updated, ...prev.projects],
      }
    })
    toast(`Saved ${updated.name}`)
  }

  const handleStartNewChatInProject = async (proj: MergedProject) => {
    const targetPath = proj.folders[0]
    if (targetPath) {
      useAppStore.getState().setActiveWorkspacePath(targetPath)
      await ipcClient.workspace.setPath(targetPath)
      void queryClient.invalidateQueries({ queryKey: ["changes"] })
      void queryClient.invalidateQueries({ queryKey: ["inspector"] })
      void queryClient.invalidateQueries({ queryKey: ["plugins"] })
      void queryClient.invalidateQueries({ queryKey: ["workspace", "files"] })
    }
    openNewChatDraft({
      workingDir: targetPath ?? null,
      workspaceId: proj.id,
    })
    toast(`New chat in ${proj.name}`)
  }

  const handleOpenChat = async (
    chat: ChatListItem,
    parentProj: MergedProject | null,
    /** Other than in the tab on screen. */
    place?: ChatPlace
  ) => {
    if (openingChatRef.current === chat.id) return
    const targetDir = chat.workingDir ?? parentProj?.folders[0]
    const open: typeof onOpenSession = place
      ? (sessionId, _route, title) =>
          openChatIn(place, { sessionId, title: title ?? chat.title, folder: targetDir })
      : onOpenSession
    if (
      !place &&
      targetDir &&
      normalizePathForMatch(targetDir) !==
        normalizePathForMatch(activeWorkspacePath)
    ) {
      useAppStore.getState().setActiveWorkspacePath(targetDir)
      void ipcClient.workspace
        .setPath(targetDir)
        .catch(() => null)
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ["changes"] })
          void queryClient.invalidateQueries({ queryKey: ["inspector"] })
          void queryClient.invalidateQueries({ queryKey: ["plugins"] })
          void queryClient.invalidateQueries({ queryKey: ["workspace", "files"] })
        })
    }

    const parsedSynthetic = parseSyntheticExternalId(chat.id)
    const externalSessionId =
      chat.externalSessionId ?? parsedSynthetic?.externalSessionId
    const isUnimportedExternal =
      chat.imported === false || parsedSynthetic !== null
    const needsImportOrSync =
      Boolean(externalSessionId) &&
      (isUnimportedExternal || Boolean(chat.syncStale))

    if (needsImportOrSync && externalSessionId) {
      openingChatRef.current = chat.id
      setOpeningChatId(chat.id)
      const resolvedSource =
        chat.source ?? parsedSynthetic?.source ?? "claude_code"
      try {
        const result = await ipcClient.sessions.importExternal([
          {
            source: resolvedSource,
            external_session_id: externalSessionId,
            external_path: chat.externalPath,
            working_dir: targetDir,
          },
        ])
        const imported = result.sessions[0]
        if (imported) {
          void queryClient.invalidateQueries({ queryKey: ["sessions"] })
          void queryClient.invalidateQueries({
            queryKey: traceKeys.turns(imported.id),
          })
          open(imported.id, chat.route, imported.title)
          return
        }
        const conflict = result.skipped.find((s) => s.reason === "conflict")
        if (conflict) {
          const existingId = conflict.existingSessionId ?? chat.id
          const sourceLabel = formatSessionSourceLabel(resolvedSource)
          toast(`Newer messages detected in ${sourceLabel}`, {
            action: {
              label: "Open synced copy",
              onClick: () => {
                void ipcClient.sessions
                  .importExternal(
                    [
                      {
                        source: resolvedSource,
                        external_session_id: externalSessionId,
                        external_path: chat.externalPath,
                        working_dir: targetDir,
                      },
                    ],
                    { forkOnConflict: true }
                  )
                  .then((forked) => {
                    const copy = forked.sessions[0]
                    if (copy) {
                      void queryClient.invalidateQueries({
                        queryKey: ["sessions"],
                      })
                      open(copy.id, chat.route, copy.title)
                    }
                  })
                  .catch((forkErr) => {
                    toast.error(
                      forkErr instanceof Error
                        ? forkErr.message
                        : "Failed to open synced copy."
                    )
                  })
              },
            },
          })
          if (!parseSyntheticExternalId(existingId)) {
            open(existingId, chat.route, chat.title)
          }
          return
        }
        const firstSkip = result.skipped[0]
        if (isUnimportedExternal) {
          toast.error(
            firstSkip?.message ||
              `Could not load ${formatSessionSourceLabel(resolvedSource)} session from disk.`
          )
          return
        }
      } catch (err) {
        if (isUnimportedExternal) {
          toast.error(
            err instanceof Error
              ? err.message
              : `Failed to import ${formatSessionSourceLabel(resolvedSource)} session.`
          )
          return
        }
        toast.error(
          err instanceof Error
            ? `Could not sync latest messages: ${err.message}`
            : "Could not sync latest messages; opening last synced copy."
        )
      } finally {
        if (openingChatRef.current === chat.id) {
          openingChatRef.current = null
        }
        setOpeningChatId((prev) => (prev === chat.id ? null : prev))
      }
    }

    open(chat.id, chat.route, chat.title)
  }

  const handleTogglePinChat = (chat: ChatListItem) => {
    const wasPinned = pinnedChatSet.has(chat.id)
    const nextPinned = !wasPinned
    setUnpinnedChatIds((prev) => {
      const next = new Set(prev)
      if (nextPinned) next.delete(chat.id)
      else next.add(chat.id)
      return next
    })
    persistSidebarState((prev) => ({
      ...prev,
      pinnedChatIds: nextPinned
        ? Array.from(new Set([chat.id, ...prev.pinnedChatIds]))
        : prev.pinnedChatIds.filter((id) => id !== chat.id),
    }))
    void ipcClient.sessions
      .setSaved(chat.id, nextPinned)
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ["sessions"] })
        toast(nextPinned ? `Pinned "${chat.title}"` : `Unpinned "${chat.title}"`)
      })
      .catch((err: unknown) => {
        setUnpinnedChatIds((prev) => {
          const next = new Set(prev)
          if (wasPinned) next.delete(chat.id)
          else next.add(chat.id)
          return next
        })
        persistSidebarState((prev) => ({
          ...prev,
          pinnedChatIds: wasPinned
            ? Array.from(new Set([chat.id, ...prev.pinnedChatIds]))
            : prev.pinnedChatIds.filter((id) => id !== chat.id),
        }))
        toast.error(
          err instanceof Error
            ? err.message
            : `Failed to ${nextPinned ? "pin" : "unpin"} "${chat.title}"`
        )
      })
  }

  const handleArchiveChat = (chat: ChatListItem) => {
    const prevActive = activeSessionId === chat.id ? chat.id : null
    closeTabsOf([chat.id])
    if (useAppStore.getState().activeSessionId === chat.id) {
      setActiveSession(null)
      setActiveRoute("home")
    }
    persistSidebarState((prev) => ({
      ...prev,
      archivedChatIds: Array.from(new Set([...prev.archivedChatIds, chat.id])),
    }))
    dismissHoverCard()
    void ipcClient.sessions
      .archive(chat.id)
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ["sessions"] })
        toast(`Archived "${chat.title}"`, {
          action: {
            label: "Undo",
            onClick: () => {
              persistSidebarState((prev) => ({
                ...prev,
                archivedChatIds: prev.archivedChatIds.filter(
                  (id) => id !== chat.id
                ),
              }))
              void ipcClient.sessions
                .restore(chat.id)
                .then(() => {
                  void queryClient.invalidateQueries({ queryKey: ["sessions"] })
                })
                .catch((err: unknown) => {
                  persistSidebarState((prev) => ({
                    ...prev,
                    archivedChatIds: Array.from(
                      new Set([...prev.archivedChatIds, chat.id])
                    ),
                  }))
                  toast.error(
                    err instanceof Error
                      ? err.message
                      : `Failed to restore "${chat.title}"`
                  )
                })
            },
          },
        })
      })
      .catch((err: unknown) => {
        persistSidebarState((prev) => ({
          ...prev,
          archivedChatIds: prev.archivedChatIds.filter((id) => id !== chat.id),
        }))
        if (prevActive) {
          setActiveSession(prevActive)
          setActiveRoute("workspace")
        }
        toast.error(
          err instanceof Error
            ? err.message
            : `Failed to archive "${chat.title}"`
        )
      })
  }

  const handleCommitRenameChat = async (chat: ChatListItem) => {
    const clean = renamingTitle.trim()
    setRenamingChatId(null)
    setRenamingTitle("")
    if (!clean || clean === chat.title) return
    try {
      await ipcClient.sessions.rename(chat.id, clean)
      if (activeSessionId === chat.id) {
        setActiveSessionTitle(clean)
      }
      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
      toast(`Renamed chat to "${clean}"`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : `Failed to rename "${chat.title}"`
      )
    }
  }

  const handleCreateSection = (event: React.FormEvent) => {
    event.preventDefault()
    const clean = newSectionName.trim()
    if (!clean) {
      setCreatingSection(false)
      return
    }
    const section: SidebarSectionItem = {
      id: `sec_${Date.now().toString(36)}`,
      name: clean,
      collapsed: false,
    }
    persistSidebarState((prev) => ({
      ...prev,
      sections: [...prev.sections, section],
    }))
    setNewSectionName("")
    setCreatingSection(false)
    toast(`Created section "${clean}"`)
  }

  const handleToggleSectionCollapsed = (sectionId: string) => {
    persistSidebarState((prev) => ({
      ...prev,
      sections: prev.sections.map((s) =>
        s.id === sectionId ? { ...s, collapsed: !s.collapsed } : s
      ),
    }))
  }

  /** The agents of a chat and whether this list shows them. */
  const agentGroup = (chat: ChatListItem, inRecents: boolean) => {
    const agents = normalizedSearch ? undefined : agentsOf.get(chat.id)
    if (!agents) return null
    const key = `${inRecents ? "recents" : "list"}:${chat.id}`
    const open =
      agentsOpen[key] ?? agents.some((agent) => agent.id === activeSessionId)
    return {
      agents,
      open,
      toggle: () => setAgentsOpen((prev) => ({ ...prev, [key]: !open })),
    }
  }

  /** A chat, followed by its agents when they are shown. */
  const renderChat = (chat: ChatListItem, indented: boolean, inRecents = false) => {
    const group = agentGroup(chat, inRecents)
    const listId = `agents-${chat.id}`
    const agents = group?.open
      ? windowChats(listId, group.agents, AGENTS_SHOWN)
      : null
    return (
      <React.Fragment key={chat.id}>
        {renderChatRow(chat, indented, inRecents)}
        {agents ? (
          <AgentChatList chat={chat.title}>
            {agents.visible.map((agent) => renderChatRow(agent, true, inRecents))}
            {renderListControls(listId, agents.hidden, AGENTS_SHOWN)}
          </AgentChatList>
        ) : null}
      </React.Fragment>
    )
  }

  const renderChatRow = (chat: ChatListItem, indented: boolean, inRecents = false) => {
    const isActive = activeRoute === "workspace" && activeSessionId === chat.id
    const isPinned = pinnedChatSet.has(chat.id)
    const isRunning = runningSessionIds.has(chat.id)
    const group = agentGroup(chat, inRecents)
    const agentTitle = chat.parentSessionId ? splitAgentTitle(chat.title) : null
    const isOpening = openingChatId === chat.id
    const isUnimportedExternal =
      chat.imported === false || parseSyntheticExternalId(chat.id) !== null
    const queuedCount = midTurnMessagesBySession[chat.id]?.length ?? 0
    const isRenaming =
      renamingChatId === chat.id && renamingInRecents === inRecents
    const parentProj = chat.projectId
      ? (projectById.get(chat.projectId) ?? null)
      : null
    const rowId = `${inRecents ? "recents" : "list"}:${chat.id}`
    const showRowMenu = (open: boolean) => {
      setRowMenu(open ? rowId : null)
      handleMenuOpenChange(open)
    }

    if (isRenaming) {
      return (
        <form
          key={chat.id}
          onSubmit={(e) => {
            e.preventDefault()
            void handleCommitRenameChat(chat)
          }}
          className="flex w-full items-center gap-1 rounded-[9px] bg-inset px-2 py-1"
        >
          <input
            type="text"
            autoFocus
            aria-label={`Rename chat ${chat.title}`}
            value={renamingTitle}
            onChange={(e) => setRenamingTitle(e.target.value)}
            onBlur={() => void handleCommitRenameChat(chat)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setRenamingChatId(null)
                setRenamingTitle("")
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] leading-[1.38] text-ink outline-none"
          />
        </form>
      )
    }

    return (
      <div
        key={chat.id}
        data-testid="sidebar-chat-row"
        data-chat-id={chat.id}
        onMouseEnter={(e) => {
          const row = e.currentTarget
          scheduleHoverIntent(row, () => {
            const current = useAppStore.getState()
            if (
              !isUnimportedExternal &&
              !current.isStreamActive &&
              !useLiveTraceStore.getState().liveSessionIds[chat.id] &&
              chat.id !== current.activeSessionId &&
              !chat.id.startsWith("ses_") &&
              !queryClient.getQueryData(traceKeys.turns(chat.id))
            ) {
              void prefetchTraceTurns(queryClient, chat.id)
            }
            if (inRecents) return
            showHoverCard({ kind: "chat", chat, project: parentProj }, row)
          })
        }}
        onMouseLeave={scheduleHideHoverCard}
        onContextMenu={(e) => {
          e.preventDefault()
          if (rowMenu !== rowId) showRowMenu(true)
        }}
        className={cn(
          "group relative flex w-full items-center gap-1 rounded-[9px] pr-1 transition-colors",
          indented ? "pl-2.5" : "pl-2.5",
          isActive
            ? "bg-active text-ink"
            : "text-body hover:bg-hover hover:text-ink"
        )}
      >
        <button
          type="button"
          disabled={isOpening}
          aria-busy={isOpening || undefined}
          onClick={(e) => {
            dismissHoverCard()
            void handleOpenChat(
              chat,
              parentProj,
              wantsNewTab(e) ? "background-tab" : undefined
            )
          }}
          onMouseDown={(e) => {
            // Without this, a middle click starts to scroll on Windows.
            if (e.button === 1) e.preventDefault()
          }}
          onAuxClick={(e) => {
            if (e.button === 1) void handleOpenChat(chat, parentProj, "background-tab")
          }}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-[6px] text-left text-[13.5px] leading-[1.38] disabled:cursor-wait disabled:opacity-75",
            isActive && "font-medium"
          )}
        >
          {chat.parentSessionId ? (
            <AgentChatMark
              startedBy={titleById.get(chat.parentSessionId)}
              failed={agentFailed(chat)}
            />
          ) : (
            <AgentSourceBadge source={chat.source} />
          )}
          <span
            className="min-w-0 flex-1 truncate"
            onPointerEnter={inRecents
              ? ({ currentTarget }) => scheduleTitleReveal(currentTarget, chat.title)
              : undefined}
            onPointerLeave={inRecents ? clearTitleReveal : undefined}
          >
            {agentTitle ? agentTitle.task : chat.title}
          </span>
          {agentTitle?.name ? (
            <span className="shrink-0 text-muted-ink">{agentTitle.name}</span>
          ) : null}
          {chat.activeProducts && chat.activeProducts.length > 0 ? (
            <span
              data-testid={`sidebar-chat-products-${chat.id}`}
              className="inline-flex shrink-0 items-center gap-0.5 group-hover:hidden group-focus-within:hidden"
              title={`Open in ${chat.activeProducts.map(formatActiveProductLabel).join(", ")}`}
            >
              {chat.activeProducts.map((product) => (
                <span
                  key={product}
                  className="rounded border border-hairline bg-control px-1 py-px font-mono text-[9.5px] font-medium leading-tight text-muted-ink"
                >
                  {formatActiveProductLabel(product)}
                </span>
              ))}
            </span>
          ) : null}
          {isOpening ? (
            <Loader2
              data-testid={`sidebar-chat-loading-${chat.id}`}
              aria-label="Loading external session"
              className="size-3 shrink-0 animate-spin text-muted-ink"
            />
          ) : null}
          {queuedCount > 0 ? (
            <span
              data-testid={`sidebar-chat-queued-${chat.id}`}
              className="shrink-0 rounded bg-brand-soft px-1.5 py-px font-mono text-[10px] font-medium text-brand-text tabular-nums"
              title={`${queuedCount} pending mid-turn message${queuedCount === 1 ? "" : "s"}`}
            >
              {queuedCount}
            </span>
          ) : null}
          {isRunning ? (
            <span
              data-testid={`sidebar-chat-running-${chat.id}`}
              aria-label="Working in background"
              title="Working in background"
              className="size-2 shrink-0 animate-pulse rounded-full bg-brand"
            />
          ) : null}
        </button>

        {group ? (
          <AgentChatsToggle
            chat={chat.title}
            count={group.agents.length}
            working={
              group.agents.filter((agent) => runningSessionIds.has(agent.id))
                .length
            }
            open={group.open}
            onToggle={group.toggle}
          />
        ) : null}

        {isPinned ? (
          <Pin
            className="size-3 shrink-0 text-muted-ink group-hover:hidden"
            aria-hidden="true"
          />
        ) : null}

        <div
          className={cn(
            "hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex",
            rowMenu === rowId && "flex"
          )}
        >
          {isChatOfAnotherTool(chat.id) ? null : (
            <button
              type="button"
              aria-label={`Rename chat ${chat.title}`}
              data-testid={`chat-rename-btn-${chat.id}`}
              onClick={(e) => {
                e.stopPropagation()
                dismissHoverCard()
                setRenamingChatId(chat.id)
                setRenamingInRecents(inRecents)
                setRenamingTitle(chat.title)
              }}
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink"
            >
              <Pencil className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-label={
              isPinned ? `Unpin chat ${chat.title}` : `Pin chat ${chat.title}`
            }
            data-testid={`chat-pin-btn-${chat.id}`}
            onClick={(e) => {
              e.stopPropagation()
              handleTogglePinChat(chat)
            }}
            className={cn(
              "grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink",
              isPinned && "text-brand-text"
            )}
          >
            <Pin className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Archive chat ${chat.title}`}
            data-testid={`chat-archive-btn-${chat.id}`}
            onClick={(e) => {
              e.stopPropagation()
              handleArchiveChat(chat)
            }}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink"
          >
            <Archive
              className="size-3.5"
              strokeWidth={1.65}
              aria-hidden="true"
            />
          </button>
          <ChatRowMenu
            title={chat.title}
            isOnScreen={isActive}
            open={rowMenu === rowId}
            onOpenChange={showRowMenu}
            onOpenIn={(place) => void handleOpenChat(chat, parentProj, place)}
          />
        </div>
      </div>
    )
  }

  const withAgents = (chat: ChatListItem) => [
    chat,
    ...(agentsOf.get(chat.id) ?? []),
  ]

  /** The chat is open or working, or one of its agents is. */
  const isInUse = (chat: ChatListItem) =>
    withAgents(chat).some(
      ({ id }) => id === activeSessionId || runningSessionIds.has(id)
    )

  const windowChats = (
    listId: string,
    chats: readonly ChatListItem[],
    initial: number
  ) =>
    windowSessions(
      chats,
      normalizedSearch ? chats.length : (listLimits[listId] ?? initial),
      (chat) => pinnedChatSet.has(chat.id) || isInUse(chat)
    )

  const renderListControls = (listId: string, hidden: number, initial: number) => {
    const limit = listLimits[listId] ?? initial
    if (normalizedSearch || (hidden === 0 && limit === initial)) return null
    const linkClass =
      "inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12.5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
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
    )
  }

  const countRunning = (chats: readonly ChatListItem[]) =>
    chats.flatMap(withAgents).filter(({ id }) => runningSessionIds.has(id)).length

  /** Shown on a closed folder or section, where the chats' own dots are hidden. */
  const renderRunningBadge = (count: number, testId: string, className?: string) => {
    if (count === 0) return null
    const label = count === 1 ? "1 chat is working" : `${count} chats are working`
    return (
      <span
        data-testid={testId}
        role="img"
        aria-label={label}
        title={label}
        className={cn("inline-flex shrink-0 items-center gap-1.5", className)}
      >
        {count > 1 ? (
          <span className="font-mono text-[10.5px] font-medium text-brand-text tabular-nums">
            {count}
          </span>
        ) : null}
        <span className="size-2 animate-pulse rounded-full bg-brand" />
      </span>
    )
  }

  // The projects arrive before their chats. Until then none of them is empty.
  const chatsLoaded = sessionsQuery.data !== undefined
  const folderHints = React.useMemo(
    () =>
      projectFolderHints(
        mergedProjects.map(({ id, name, folders }) => ({ id, name, path: folders[0] }))
      ),
    [mergedProjects]
  )

  const renderProjectBlock = (proj: MergedProject) => {
    const { visible: visibleSessions, hidden: hiddenCount } = windowChats(
      proj.id,
      proj.sessions,
      PROJECT_SESSIONS_SHOWN
    )
    // Nothing to open: a click starts the first chat there.
    const isEmpty = chatsLoaded && proj.sessions.length === 0 && !proj.hasDraft
    const isExpanded = proj.expanded && !isEmpty
    const folderHint = folderHints.get(proj.id)

    return (
      <div key={proj.id} className="mb-0.5" data-testid="sidebar-project-group">
        <div
          data-testid="sidebar-project-row"
          data-project-id={proj.id}
          onMouseEnter={(e) => {
            const row = e.currentTarget
            scheduleHoverIntent(row, () => {
              showHoverCard({ kind: "project", project: proj }, row)
            })
          }}
          onMouseLeave={scheduleHideHoverCard}
          className="group relative flex w-full items-center rounded-[8px] text-body transition-colors hover:bg-hover hover:text-ink"
        >
          {isExpanded
            ? null
            : renderRunningBadge(
                countRunning(proj.sessions),
                `sidebar-project-running-${proj.id}`,
                // The buttons take this place while the row is hovered.
                "pointer-events-none absolute right-1 transition-opacity group-focus-within:opacity-0 group-hover:opacity-0"
              )}
          <button
            type="button"
            aria-expanded={isEmpty ? undefined : isExpanded}
            title={isEmpty ? `New chat in ${proj.name}` : undefined}
            onClick={() => {
              if (isEmpty) void handleStartNewChatInProject(proj)
              else handleToggleProjectExpanded(proj)
            }}
            // The buttons need their place only while the row is in use.
            className={cn(
              "flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-[6px] pr-2 pl-2.5 text-left text-[13.5px] leading-[1.38] group-focus-within:pr-[58px] group-hover:pr-[58px]",
              isEmpty && "text-muted-ink"
            )}
          >
            <ProjectIconGlyph
              iconKind={proj.iconKind}
              iconValue={proj.iconValue}
              iconColor={proj.iconColor}
              expanded={isExpanded}
            />
            <span
              className={cn(
                "truncate font-normal",
                // Where the open chat is, when its row is folded away.
                !isExpanded &&
                  activeRoute === "workspace" &&
                  proj.sessions.some((chat) => chat.id === activeSessionId) &&
                  "font-medium text-ink"
              )}
            >
              {proj.name}
            </span>
            {folderHint ? (
              <span
                data-testid="sidebar-project-folder-hint"
                className="max-w-[45%] shrink-0 truncate text-[12px] text-faint"
              >
                {folderHint}
              </span>
            ) : null}
            {proj.pinned ? (
              <Pin
                className="ml-0.5 size-3 shrink-0 text-muted-ink group-hover:hidden"
                aria-hidden="true"
              />
            ) : null}
          </button>

          {/* Hover Mini Actions: ... Overflow Menu + New Chat in Project */}
          <div className="absolute right-1 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <DropdownMenu onOpenChange={handleMenuOpenChange}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Project options for ${proj.name}`}
                  data-testid={`project-menu-trigger-${proj.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"
                >
                  <MoreHorizontal className="size-3.5" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="right"
                align="start"
                sideOffset={8}
                className="w-[208px] rounded-xl"
              >
                <DropdownMenuItem
                  data-testid="project-menu-pin"
                  onClick={() => handleToggleProjectPin(proj)}
                >
                  <Pin className="size-3.5" aria-hidden="true" />
                  <span>{proj.pinned ? "Unpin" : "Pin"}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="project-menu-edit"
                  onClick={() => setEditingProject(proj)}
                >
                  <Settings className="size-3.5" aria-hidden="true" />
                  <span>Edit</span>
                </DropdownMenuItem>

                {sidebarState.sortBy === "manual" ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => handleMoveProjectManual(proj.id, -1)}
                    >
                      <ArrowUp className="size-3.5" aria-hidden="true" />
                      <span>Move up</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => handleMoveProjectManual(proj.id, 1)}
                    >
                      <ArrowDown className="size-3.5" aria-hidden="true" />
                      <span>Move down</span>
                    </DropdownMenuItem>
                  </>
                ) : null}

                <DropdownMenuSeparator />

                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <List className="size-3.5" aria-hidden="true" />
                    <span>Section</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-[180px] rounded-xl">
                    <DropdownMenuItem
                      onClick={() => handleAssignProjectSection(proj, null)}
                    >
                      <span>Projects (Default)</span>
                      {!proj.sectionId ? (
                        <Check className="ml-auto size-3.5" aria-hidden="true" />
                      ) : null}
                    </DropdownMenuItem>
                    {sidebarState.sections.map((sec) => (
                      <DropdownMenuItem
                        key={sec.id}
                        onClick={() => handleAssignProjectSection(proj, sec.id)}
                      >
                        <span className="truncate">{sec.name}</span>
                        {proj.sectionId === sec.id ? (
                          <Check
                            className="ml-auto size-3.5"
                            aria-hidden="true"
                          />
                        ) : null}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => setCreatingSection(true)}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>New section</span>
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>

                <DropdownMenuItem
                  data-testid="project-menu-reveal"
                  onClick={() => handleRevealInFinder(proj)}
                >
                  <Folder className="size-3.5" aria-hidden="true" />
                  <span>Reveal in {getFileManagerName()}</span>
                </DropdownMenuItem>

                <DropdownMenuSeparator />

                <DropdownMenuItem
                  data-testid="project-menu-archive"
                  onClick={() => handleArchiveProjectChats(proj)}
                >
                  <Archive className="size-3.5" aria-hidden="true" />
                  <span>Archive chats</span>
                </DropdownMenuItem>

                <DropdownMenuSeparator />

                <DropdownMenuItem
                  variant="destructive"
                  data-testid="project-menu-remove"
                  onClick={() => handleRemoveProject(proj.id)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                  <span>Remove project</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <button
              type="button"
              aria-label={`New chat in ${proj.name}`}
              data-testid={`project-new-chat-${proj.id}`}
              onClick={(e) => {
                e.stopPropagation()
                void handleStartNewChatInProject(proj)
              }}
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-active hover:text-ink"
            >
              <SquarePen className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
            </button>
          </div>
        </div>

        {isExpanded ? (
          <div className="mt-0.5 flex flex-col gap-px pl-[18px]">
            {proj.hasDraft ? (
              <button
                type="button"
                data-testid="sidebar-draft-row"
                onClick={() =>
                  openNewChatDraft({
                    workingDir: proj.folders[0] ?? null,
                    workspaceId: proj.id,
                  })
                }
                className={cn(
                  "flex w-full cursor-pointer items-center gap-1.5 rounded-[9px] px-2.5 py-[6px] text-left text-[13.5px] leading-[1.38] italic transition-colors",
                  activeRoute === "home" && !activeSessionId
                    ? "bg-active font-medium text-ink"
                    : "text-muted-ink hover:bg-hover hover:text-ink"
                )}
              >
                <span className="truncate">New chat</span>
              </button>
            ) : null}
            {visibleSessions.map((chat) => renderChat(chat, true))}
            {renderListControls(proj.id, hiddenCount, PROJECT_SESSIONS_SHOWN)}
          </div>
        ) : null}
      </div>
    )
  }

  const unsectionedProjects = filteredProjects.filter(
    (p) =>
      !p.sectionId || !sidebarState.sections.some((s) => s.id === p.sectionId)
  )
  const keptFolders = new Set([
    ...createdFolders,
    normalizePathForMatch(activeWorkspacePath),
  ])
  const {
    visible: visibleProjects,
    hidden: hiddenProjectCount,
    empty: emptyProjects,
  } = windowProjects(
    unsectionedProjects,
    normalizedSearch
      ? unsectionedProjects.length
      : (listLimits["projects"] ?? PROJECTS_SHOWN),
    (p) =>
      !chatsLoaded ||
      Boolean(normalizedSearch) ||
      p.pinned ||
      p.hasDraft ||
      p.folders.some((folder) => keptFolders.has(normalizePathForMatch(folder))) ||
      p.sessions.some(isInUse)
  )

  const organizeMenu = (
    <DropdownMenu onOpenChange={handleMenuOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Organize sidebar"
          data-testid="sidebar-organize-trigger"
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink"
        >
          <SlidersHorizontal
            className="size-3.5"
            strokeWidth={1.65}
            aria-hidden="true"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="start"
        sideOffset={8}
        data-testid="sidebar-organize-menu"
        className="w-[216px] rounded-xl"
      >
        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-testid="organize-submenu-trigger">
            <PanelLeft className="size-3.5" aria-hidden="true" />
            <span>Organize sidebar</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-[186px] rounded-xl">
            <DropdownMenuItem
              data-testid="organize-by-project"
              onClick={() =>
                persistSidebarState((prev) => ({
                  ...prev,
                  organizeBy: "project",
                }))
              }
            >
              <Folder className="size-3.5" aria-hidden="true" />
              <span>By project</span>
              {sidebarState.organizeBy === "project" ? (
                <Check className="ml-auto size-3.5" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="organize-by-connection"
              onClick={() =>
                persistSidebarState((prev) => ({
                  ...prev,
                  organizeBy: "connection",
                }))
              }
            >
              <Monitor className="size-3.5" aria-hidden="true" />
              <span>By connection</span>
              {sidebarState.organizeBy === "connection" ? (
                <Check className="ml-auto size-3.5" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="organize-in-one-list"
              onClick={() =>
                persistSidebarState((prev) => ({
                  ...prev,
                  organizeBy: "flat",
                }))
              }
            >
              <List className="size-3.5" aria-hidden="true" />
              <span>In one list</span>
              {sidebarState.organizeBy === "flat" ? (
                <Check className="ml-auto size-3.5" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-testid="sort-submenu-trigger">
            <ArrowUpDown className="size-3.5" aria-hidden="true" />
            <span>Sort chats by</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-[180px] rounded-xl">
            <DropdownMenuItem
              data-testid="sort-by-updated"
              onClick={() =>
                persistSidebarState((prev) => ({
                  ...prev,
                  sortBy: "updated",
                }))
              }
            >
              <Calendar className="size-3.5" aria-hidden="true" />
              <span>Last updated</span>
              {sidebarState.sortBy === "updated" ? (
                <Check className="ml-auto size-3.5" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="sort-by-manual"
              onClick={() =>
                persistSidebarState((prev) => ({
                  ...prev,
                  sortBy: "manual",
                }))
              }
            >
              <GripVertical className="size-3.5" aria-hidden="true" />
              <span>Manual order</span>
              {sidebarState.sortBy === "manual" ? (
                <Check className="ml-auto size-3.5" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuSub>
          <DropdownMenuSubTrigger data-testid="show-submenu-trigger">
            <Eye className="size-3.5" aria-hidden="true" />
            <span>Show</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-[180px] rounded-xl">
            <DropdownMenuItem
              data-testid="show-project-chats-toggle"
              onClick={() =>
                persistSidebarState((prev) => ({
                  ...prev,
                  showProjectChatsInRecents: !prev.showProjectChatsInRecents,
                }))
              }
            >
              <span>Project chats</span>
              {sidebarState.showProjectChatsInRecents ? (
                <Check className="ml-auto size-3.5" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          data-testid="sidebar-new-section-btn"
          onClick={() => setCreatingSection(true)}
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>New section</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const recents = windowChats(
    "recents",
    filteredRecentChats,
    RECENT_SESSIONS_SHOWN
  )
  const flatChats = windowChats("flat", allFlatChats, FLAT_CHATS_SHOWN)
  // The newest chats come first. While searching, project matches do.
  const recentsFirst = sidebarState.organizeBy === "project" && !normalizedSearch

  // "Recents", "All chats" or "By connection", depending on the organize mode
  const chatsSection = (
    <>
      <div className="flex items-center justify-between px-2.5 pt-3 pb-1 text-[12.5px] font-medium text-muted-ink">
        {recentsFirst ? (
          <button
            type="button"
            data-testid="recents-toggle"
            aria-expanded={!recentsCollapsed}
            onClick={() => {
              writeSectionCollapsed("recents", !recentsCollapsed)
              setRecentsCollapsed(!recentsCollapsed)
            }}
            className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-ink"
          >
            <span>Recents</span>
            {recentsCollapsed ? (
              <>
                <span className="font-normal text-faint tabular-nums">
                  {filteredRecentChats.length}
                </span>
                <ChevronRight className="size-3" aria-hidden="true" />
                {renderRunningBadge(
                  countRunning(filteredRecentChats),
                  "sidebar-recents-running",
                  "ml-1"
                )}
              </>
            ) : (
              <ChevronDown className="size-3" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span>
            {sidebarState.organizeBy === "connection"
              ? "By connection"
              : sidebarState.organizeBy === "flat"
                ? "All chats"
                : "Recents"}
          </span>
        )}

        <div className="flex items-center gap-0.5">
          {sidebarState.organizeBy !== "project" ? organizeMenu : null}

          <button
            type="button"
            aria-label="New recent conversation"
            onClick={() => {
              openNewChatDraft({ workingDir: null, workspaceId: null })
            }}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
          >
            <SquarePen
              className="size-3.5"
              strokeWidth={1.65}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* Chats list according to active organizeBy mode */}
      {recentsFirst && recentsCollapsed ? null : sidebarState.organizeBy ===
        "connection" ? (
        <div
          className="flex flex-col gap-2"
          data-testid="connection-grouped-list"
        >
          <div>
            <div className="flex items-center gap-1.5 px-2.5 py-1 text-[12.5px] font-medium text-muted-ink">
              <Laptop className="size-3.5" aria-hidden="true" />
              <span>Local daemon</span>
            </div>
            {allFlatChats
              .filter((c) => c.connection === "local")
              .map((c) => renderChat(c, false))}
          </div>
          <div>
            <div className="flex items-center gap-1.5 px-2.5 py-1 text-[12.5px] font-medium text-muted-ink">
              <Cloud className="size-3.5" aria-hidden="true" />
              <span>Rayu Cloud</span>
            </div>
            {allFlatChats
              .filter((c) => c.connection === "cloud")
              .map((c) => renderChat(c, false))}
          </div>
        </div>
      ) : sidebarState.organizeBy === "flat" ? (
        <div className="flex flex-col gap-0.5" data-testid="flat-chat-list">
          {allFlatChats.length === 0 ? (
            <div className="px-2.5 py-1.5 text-[13px] text-faint">
              {normalizedSearch ? "No matching chats" : "No conversations yet"}
            </div>
          ) : (
            <>
              {flatChats.visible.map((c) => renderChat(c, false))}
              {renderListControls("flat", flatChats.hidden, FLAT_CHATS_SHOWN)}
            </>
          )}
        </div>
      ) : filteredRecentChats.length === 0 && !ungroupedHasDraft ? (
        <div className="px-2.5 py-1.5 text-[13px] text-faint">
          {!normalizedSearch
            ? "No conversations yet"
            : filteredProjects.length === 0
              ? "No matching chats"
              : "No other matches"}
        </div>
      ) : (
        <div className="flex flex-col gap-px" data-testid="ungrouped-chat-list">
          {ungroupedHasDraft ? (
            <button
              type="button"
              data-testid="sidebar-draft-row"
              onClick={() =>
                openNewChatDraft({ workingDir: null, workspaceId: null })
              }
              className={cn(
                "flex w-full cursor-pointer items-center gap-1.5 rounded-[9px] px-2.5 py-[6px] text-left text-[13.5px] leading-[1.38] italic transition-colors",
                activeRoute === "home" && !activeSessionId
                  ? "bg-active font-medium text-ink"
                  : "text-muted-ink hover:bg-hover hover:text-ink"
              )}
            >
              <span className="truncate">New chat</span>
            </button>
          ) : null}
          {recents.visible.map((c) => renderChat(c, false, true))}
          {renderListControls("recents", recents.hidden, RECENT_SESSIONS_SHOWN)}
        </div>
      )}
    </>
  )

  return (
    <>
      <div
        data-testid="sidebar-scroll-container"
        onScroll={handleSidebarScroll}
        className="min-h-0 flex-1 overflow-y-auto pb-2"
      >
        {/* Coding Agent Source Filter Bar (shown when external synced chats exist or filter active) */}
        {(sourceCounts.all > sourceCounts.rayu || sourceFilter !== "all") && (
          <div
            role="group"
            aria-label="Filter chats by coding agent"
            data-testid="desktop-source-filter-bar"
            className="flex flex-wrap items-center gap-1 px-2.5 pt-2 pb-1"
          >
            {SOURCE_FILTER_ORDER.filter(
              (key) =>
                key === "all" ||
                key === "rayu" ||
                sourceCounts[key] > 0 ||
                sourceFilter === key
            ).map((key) => {
              const active = sourceFilter === key
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`desktop-source-filter-${key}`}
                  aria-pressed={active}
                  onClick={() => setSourceFilter(key)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] transition-colors",
                    active
                      ? "border-premium bg-active font-medium text-ink"
                      : "border-hairline bg-pane text-muted-ink hover:bg-hover hover:text-ink"
                  )}
                >
                  {key !== "all" && (
                    <AgentSourceIcon source={key} className="size-3" />
                  )}
                  <span>{SOURCE_FILTER_LABELS[key]}</span>
                  <span className="font-mono text-[9.5px] opacity-75">
                    {sourceCounts[key]}
                  </span>
                </button>
              )
            })}
            {sourceSessionsQuery.isFetching ? (
              <Loader2
                data-testid="desktop-source-filter-loading"
                aria-label="Loading sessions"
                className="ml-0.5 size-3 shrink-0 animate-spin text-muted-ink"
              />
            ) : null}
          </div>
        )}

        {recentsFirst ? chatsSection : null}

        {/* Projects Section (shown in "By project" mode) */}
        {sidebarState.organizeBy === "project" ? (
          <>
            <div className="flex items-center justify-between px-2.5 pt-3 pb-1 text-[12.5px] font-medium text-muted-ink">
              <button
                type="button"
                onClick={() => setProjectsCollapsed((c) => !c)}
                className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-ink"
              >
                <span>Projects</span>
                {projectsCollapsed ? (
                  <>
                    <ChevronRight className="size-3" aria-hidden="true" />
                    {renderRunningBadge(
                      countRunning(filteredProjects.flatMap((p) => p.sessions)),
                      "sidebar-projects-running",
                      "ml-1"
                    )}
                  </>
                ) : (
                  <ChevronDown className="size-3" aria-hidden="true" />
                )}
              </button>
              <div className="flex items-center gap-0.5">
                {organizeMenu}
                <button
                  type="button"
                  aria-label="Import sessions and projects"
                  title="Import chats & projects from Claude, Codex, Cursor..."
                  data-testid="desktop-sidebar-import-btn"
                  onClick={() => setImportDialogOpen(true)}
                  className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <Download
                    className="size-3.5"
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  aria-label="Create project"
                  data-testid="sidebar-create-project-btn"
                  onClick={() => setCreatingProject(true)}
                  className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <Plus className="size-3.5" strokeWidth={1.65} aria-hidden="true" />
                </button>
              </div>
            </div>

            {!projectsCollapsed ? (
              <>
                {visibleProjects.map(renderProjectBlock)}
                {renderListControls("projects", hiddenProjectCount, PROJECTS_SHOWN)}
                {emptyProjects.length > 0 ? (
                  <button
                    type="button"
                    data-testid="projects-show-empty"
                    aria-expanded={emptyProjectsShown}
                    onClick={() => setEmptyProjectsShown((shown) => !shown)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12.5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                  >
                    {emptyProjectsShown ? (
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    )}
                    {emptyProjectsLabel(emptyProjects.length)}
                  </button>
                ) : null}
                {emptyProjectsShown ? emptyProjects.map(renderProjectBlock) : null}

                {/* Custom user sections */}
                {sidebarState.sections.map((section) => {
                  const sectionProjects = filteredProjects.filter(
                    (p) => p.sectionId === section.id
                  )
                  return (
                    <div
                      key={section.id}
                      data-testid="sidebar-custom-section"
                      className="mt-2"
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleSectionCollapsed(section.id)}
                        className="flex w-full cursor-pointer items-center gap-1 px-2.5 py-1 text-[12.5px] font-medium text-muted-ink transition-colors hover:text-ink"
                      >
                        {section.collapsed ? (
                          <ChevronRight className="size-3" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="size-3" aria-hidden="true" />
                        )}
                        <span className="truncate">{section.name}</span>
                        {section.collapsed
                          ? renderRunningBadge(
                              countRunning(sectionProjects.flatMap((p) => p.sessions)),
                              `sidebar-section-running-${section.id}`,
                              "mr-1 ml-auto"
                            )
                          : null}
                      </button>
                      {!section.collapsed ? (
                        sectionProjects.length > 0 ? (
                          sectionProjects.map(renderProjectBlock)
                        ) : (
                          <div className="px-3 py-1 text-[12.5px] text-faint">
                            Use project ··· → Section to move here
                          </div>
                        )
                      ) : null}
                    </div>
                  )
                })}
              </>
            ) : null}
          </>
        ) : null}

        {/* Inline New Section Creator */}
        {creatingSection ? (
          <form
            onSubmit={handleCreateSection}
            data-testid="new-section-form"
            className="mx-2 mt-2 flex items-center gap-1 rounded-lg border border-hairline-strong bg-inset px-2 py-1"
          >
            <input
              type="text"
              autoFocus
              aria-label="New section name"
              data-testid="new-section-input"
              value={newSectionName}
              onChange={(e) => setNewSectionName(e.target.value)}
              placeholder="Section name..."
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted-ink"
            />
            <button
              type="submit"
              className="cursor-pointer rounded px-1.5 py-0.5 text-xs font-medium text-brand-text hover:bg-hover"
            >
              Add
            </button>
            <button
              type="button"
              aria-label="Cancel new section"
              onClick={() => {
                setCreatingSection(false)
                setNewSectionName("")
              }}
              className="cursor-pointer rounded p-0.5 text-muted-ink hover:text-ink"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </form>
        ) : null}

        {recentsFirst ? null : chatsSection}
      </div>

      {/* Floating Mini Hover Card (Project or Chat) */}
      <SidebarHoverPreview
        store={hoverStore}
        onCancelHide={hideCard.cancel}
        onMouseLeave={scheduleHideHoverCard}
        onToggleProjectPin={handleToggleProjectPin}
        onEditProject={setEditingProject}
        dismissHoverCard={dismissHoverCard}
      />

      {/* Import Sessions & Projects Dialog */}
      <ImportSessionsDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        onImported={(imported) => {
          onOpenSession(imported.id, undefined, imported.title)
        }}
      />

      {/* Create Project Dialog */}
      <CreateProjectDialog
        open={creatingProject}
        onOpenChange={setCreatingProject}
        onCreate={handleCreateProject}
      />

      {/* Edit Project Dialog */}
      <EditProjectDialog
        project={editingProject}
        open={editingProject !== null}
        onOpenChange={(open) => {
          if (!open) setEditingProject(null)
        }}
        onSave={handleSaveEditedProject}
        onRemove={handleRemoveProject}
      />
    </>
  )
}
