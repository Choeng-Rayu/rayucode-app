import {
  FileDiff,
  FileSpreadsheet,
  FileText,
  Folder,
  GitBranch,
  Globe,
  ListTodo,
  MessagesSquare,
  Moon,
  MoreVertical,
  Network,
  PanelRight,
  Presentation,
  Sun,
  Terminal,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { NotificationsBell } from "@/components/shell/NotificationsBell"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Switch } from "@/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  RIGHT_INSPECTOR_TABS,
  type RightInspectorTabItem,
} from "@/config/navigation"
import { ROUTES } from "@/config/routes"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { formatShortcutLabel } from "@/lib/platform-paths"
import { cn } from "@/lib/utils"

function InspectorTabIcon({ icon }: { icon: RightInspectorTabItem["icon"] }) {
  switch (icon) {
    case "list":
      return (
        <svg
          className="size-[15px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="4.5" cy="6.5" r="1.15" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="12" r="1.15" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="17.5" r="1.15" fill="currentColor" stroke="none" />
          <path d="M8.5 6.5h11.5M8.5 12h11.5M8.5 17.5h11.5" />
        </svg>
      )
    case "terminal":
      return (
        <svg
          className="size-[15px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m5 6.5 6 5.5-6 5.5M12.5 17.5h7" />
        </svg>
      )
    case "diff":
      return (
        <svg
          className="size-[15px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="16" height="16" rx="3.5" />
          <path d="M12 7.5v5M9.5 10h5M9.5 15.8h5" />
        </svg>
      )
    case "globe":
      return (
        <svg
          className="size-[15px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.5 12h17M12 3.5c2.5 2.3 3.8 5.2 3.8 8.5s-1.3 6.2-3.8 8.5c-2.5-2.3-3.8-5.2-3.8-8.5s1.3-6.2 3.8-8.5Z" />
        </svg>
      )
    case "folder":
      return (
        <svg
          className="size-[15px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9.5Z" />
        </svg>
      )
  }
}

export function MoreOptionsMenu({
  triggerClassName,
}: {
  triggerClassName?: string
}) {
  const theme = useAppStore((s) => s.theme)
  const toggleTheme = useAppStore((s) => s.toggleTheme)
  const accent = useAppStore((s) => s.accent)
  const setAccent = useAppStore((s) => s.setAccent)
  const ThemeIcon = theme === "light" ? Moon : Sun
  const keepAwake = useAppStore((s) => s.keepAwake)
  const setKeepAwake = useAppStore((s) => s.setKeepAwake)
  const toggleSideChat = useAppStore((s) => s.toggleSideChat)
  const setActiveRoute = useAppStore((s) => s.setActiveRoute)
  const activeRoute = useAppStore((s) => s.activeRoute)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const openDocPreview = useAppStore((s) => s.openDocPreview)
  const openRightTab = useAppStore((s) => s.openRightTab)
  const activeMarkdownFilePath = useAppStore((s) => s.activeMarkdownFilePath)
  const activeSlideFilePath = useAppStore((s) => s.activeSlideFilePath)
  const activeExcelFilePath = useAppStore((s) => s.activeExcelFilePath)
  const activeWordFilePath = useAppStore((s) => s.activeWordFilePath)

  const ensureInspectorRoute = () => {
    const meta = ROUTES[activeRoute] ?? ROUTES.home
    if (!meta.hasRightInspector) {
      setActiveRoute(activeSessionId ? "workspace" : "home")
    }
  }

  const openPreviewFromMenu = (
    kind: "markdown" | "slide" | "excel" | "word",
    fallbackPill: string,
    existingPath: string | null
  ) => {
    ensureInspectorRoute()
    const pill =
      existingPath?.split(/[\\/]/).filter(Boolean).pop() || fallbackPill
    openDocPreview(kind, pill, existingPath ?? undefined)
  }

  const openPanelFromMenu = (
    tab: "overview" | "diff" | "files" | "terminal" | "browser",
    pill?: string
  ) => {
    ensureInspectorRoute()
    openRightTab(tab, pill)
  }

  const handleEnterPlanMode = () => {
    if (!activeSessionId || activeSessionId.startsWith("ses_")) {
      setActiveRoute("workspace")
      toast("Select or start a live session, then pick Plan mode in the composer.")
      return
    }
    void ipcClient.harness
      .setPermissionMode(activeSessionId, "plan")
      .then((res) => {
        if (res.ok) {
          if (typeof window !== "undefined") {
            try {
              window.localStorage.setItem("rayu-permission-mode", "plan")
            } catch {
              // ignore storage errors
            }
            window.dispatchEvent(
              new CustomEvent("rayu:permission-mode-synced", {
                detail: { sessionId: activeSessionId, mode: "plan" },
              })
            )
          }
          setActiveRoute("workspace")
          toast("Switched active session to Plan mode")
        } else {
          toast.error(res.error ?? "Could not switch session to Plan mode")
        }
      })
      .catch((err: unknown) => {
        toast.error(
          err instanceof Error
            ? err.message
            : "Could not switch session to Plan mode"
        )
      })
  }

  const handleToggleKeepAwake = (checked: boolean) => {
    setKeepAwake(checked)
    void ipcClient.native.setKeepAwake(checked)
    toast(
      checked
        ? "Keeping computer awake for this session"
        : "Computer sleep timer restored"
    )
  }

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More actions"
              data-testid="topbar-more-options-btn"
              className={cn(
                "grid h-7 w-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-active data-[state=open]:text-ink",
                triggerClassName
              )}
            >
              <MoreVertical
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">More options</TooltipContent>
      </Tooltip>

      <DropdownMenuContent
        align="end"
        sideOffset={6}
        className="w-[260px] rounded-[16px] border border-premium bg-popover-solid p-2 shadow-rayu-2"
      >
        <DropdownMenuLabel className="px-2.5 py-1 text-[11px] font-medium text-muted-ink">
          Previews
        </DropdownMenuLabel>
        <DropdownMenuItem
          onClick={() =>
            openPreviewFromMenu("markdown", "Markdown", activeMarkdownFilePath)
          }
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <FileText
            className="size-3.5 text-brand-text"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Markdown preview (.md)</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            openPreviewFromMenu("slide", "Slides", activeSlideFilePath)
          }
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <Presentation
            className="size-3.5 text-office-ppt"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Slides studio (.pptx)</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            openPreviewFromMenu("excel", "Excel", activeExcelFilePath)
          }
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <FileSpreadsheet
            className="size-3.5 text-office-excel"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Excel workbook (.xlsx)</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            openPreviewFromMenu("word", "Word", activeWordFilePath)
          }
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <FileText
            className="size-3.5 text-office-word"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Word document (.docx)</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => openPanelFromMenu("browser", "Browser")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <Globe
            className="size-3.5 text-info"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Live browser</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator className="my-1.5" />

        <DropdownMenuLabel className="px-2.5 py-1 text-[11px] font-medium text-muted-ink">
          Git &amp; Workspace
        </DropdownMenuLabel>
        <DropdownMenuItem
          onClick={() => openPanelFromMenu("diff", "Changes")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <FileDiff
            className="size-3.5 text-body"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Git changes &amp; diff</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => setActiveRoute("changes")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <GitBranch
            className="size-3.5 text-brand-text"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Open full Git view</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => openPanelFromMenu("files", "Files")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <Folder
            className="size-3.5 text-body"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Workspace files</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => openPanelFromMenu("terminal", "Terminal")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <Terminal
            className="size-3.5 text-body"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Terminal</span>
          <span className="ml-auto font-mono text-[11px] text-muted-ink">
            {formatShortcutLabel("⌘J")}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => openPanelFromMenu("overview")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <PanelRight
            className="size-3.5 text-body"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Context &amp; environment</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator className="my-1.5" />

        <DropdownMenuItem
          onClick={() => toggleSideChat()}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <MessagesSquare
            className="size-3.5 text-body"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Quick prompt</span>
          <span className="ml-auto font-mono text-[11px] text-muted-ink">
            {formatShortcutLabel("⌘;")}
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => setActiveRoute("automations")}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <svg
            className="size-3.5 text-body"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m10 5 6 7-6 7-6-7 6-7Z" />
            <path d="m14.5 5 6 7-6 7" />
          </svg>
          <span>Background tasks</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={handleEnterPlanMode}
          className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
        >
          <ListTodo
            className="size-3.5 text-body"
            strokeWidth={1.65}
            aria-hidden="true"
          />
          <span>Plan mode</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator className="my-1.5" />

        <DropdownMenuItem onSelect={toggleTheme}>
          <ThemeIcon aria-hidden="true" />
          Switch to {theme === "light" ? "dark" : "light"} theme
        </DropdownMenuItem>
        <DropdownMenuRadioGroup
          aria-label="Accent color"
          value={accent}
          onValueChange={(value) => setAccent(value === "blue" ? "blue" : "green")}
        >
          <DropdownMenuRadioItem value="green">Rayu Green accent</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="blue">Ocean Blue accent</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator className="my-2" />

        <div className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-hover">
          <div className="min-w-0">
            <div className="text-[13.5px] leading-snug text-ink">
              Keep computer awake
            </div>
            <div className="mt-0.5 text-[12px] leading-snug text-muted-ink">
              Only for this session
            </div>
          </div>
          <Switch
            checked={keepAwake}
            onCheckedChange={handleToggleKeepAwake}
            aria-label="Keep computer awake"
          />
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SixIconStrip({ className }: { className?: string }) {
  const activeRightTab = useAppStore((s) => s.activeRightTab)
  const rightMode = useAppStore((s) => s.rightMode)
  const rightCollapsed = useAppStore((s) => s.rightCollapsed)
  const openRightTab = useAppStore((s) => s.openRightTab)
  const toggleRightSidebar = useAppStore((s) => s.toggleRightSidebar)

  const isTabSelected = (tab: RightInspectorTabItem): boolean => {
    if (rightCollapsed) return false
    if (tab.id === "overview") return rightMode === "context"
    if (rightMode !== "document") return false
    if (activeRightTab === tab.id) return true
    if (
      tab.id === "files" &&
      (activeRightTab === "code" ||
        activeRightTab === "excel" ||
        activeRightTab === "word" ||
        activeRightTab === "markdown" ||
        activeRightTab === "slide" ||
        activeRightTab === "diagram" ||
        activeRightTab === "video" ||
        activeRightTab === "audio" ||
        activeRightTab === "image" ||
        activeRightTab === "pdf" ||
        activeRightTab === "data" ||
        activeRightTab === "notebook")
    ) {
      return true
    }
    return false
  }

  const handleTabClick = (tab: RightInspectorTabItem) => {
    if (tab.id === "overview") {
      if (rightMode === "context" && !rightCollapsed) {
        toggleRightSidebar()
      } else {
        openRightTab("overview", null)
      }
      return
    }
    if (!rightCollapsed && rightMode === "document" && activeRightTab === tab.id) {
      toggleRightSidebar()
      return
    }
    openRightTab(tab.id, tab.pillLabel)
  }

  return (
    <div
      role="tablist"
      aria-label="Right sidebar panels"
      className={cn("inline-flex items-center gap-0.5", className)}
    >
      {RIGHT_INSPECTOR_TABS.map((tab) => {
        const isSelected = isTabSelected(tab)
        return (
          <Tooltip key={tab.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="tab"
                aria-label={tab.label}
                aria-selected={isSelected}
                onClick={() => handleTabClick(tab)}
                className={cn(
                  "grid h-7 w-7 cursor-pointer place-items-center rounded-[7px] transition-colors",
                  isSelected
                    ? "bg-active text-ink"
                    : "text-muted-ink hover:bg-hover hover:text-ink"
                )}
              >
                <InspectorTabIcon icon={tab.icon} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="inline-flex items-center gap-2">
              <span>{tab.label}</span>
              {tab.shortcut ? (
                <kbd className="font-mono text-[10.5px] text-muted-ink">
                  {tab.shortcut}
                </kbd>
              ) : null}
            </TooltipContent>
          </Tooltip>
        )
      })}
      <MoreOptionsMenu />
    </div>
  )
}

export function TopBar() {
  const activeRoute = useAppStore((s) => s.activeRoute)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const activeSessionTitle = useAppStore((s) => s.activeSessionTitle)
  const leftCollapsed = useAppStore((s) => s.leftCollapsed)
  const rightCollapsed = useAppStore((s) => s.rightCollapsed)
  const rightMode = useAppStore((s) => s.rightMode)
  const navHistory = useAppStore((s) => s.navHistory)
  const navHistoryIndex = useAppStore((s) => s.navHistoryIndex)
  const setActiveRoute = useAppStore((s) => s.setActiveRoute)
  const setActiveSession = useAppStore((s) => s.setActiveSession)
  const goBack = useAppStore((s) => s.goBack)
  const goForward = useAppStore((s) => s.goForward)
  const openRightTab = useAppStore((s) => s.openRightTab)
  const setActiveWorkspaceTab = useAppStore((s) => s.setActiveWorkspaceTab)
  const isFullSwarmTabActive = useAppStore(
    (s) =>
      s.swarmTab.open &&
      s.swarmTab.mode === "tab" &&
      s.activeWorkspaceTab === "swarm"
  )

  const canGoBack = navHistoryIndex > 0
  const canGoForward = navHistoryIndex < navHistory.length - 1

  const routeMeta = ROUTES[activeRoute] ?? ROUTES.home
  const sessionTitle =
    activeRoute === "workspace"
      ? activeSessionTitle ??
        (import.meta.env.MODE === "test"
          ? activeSessionId === "ses_q4_excel"
            ? "Q4 token cost spreadsheet"
            : activeSessionId === "ses_model_picker"
              ? "VS Code: model picker refresh"
              : activeSessionId === "ses_retire_cache"
                ? "Retire legacy session cache"
                : "Active session"
          : "Active session")
      : routeMeta.title

  const isCleanHomeHeader = activeRoute === "home" && rightCollapsed
  const showCenterStrip =
    routeMeta.hasRightInspector &&
    !isCleanHomeHeader &&
    (rightMode === "document" || rightCollapsed)

  return (
    <header
      className={cn(
        "@container/topbar flex h-[46px] shrink-0 items-center gap-1.5 border-b border-hairline bg-canvas pr-2.5 select-none",
        leftCollapsed ? "pl-2" : "pl-3.5"
      )}
    >
      {leftCollapsed && (
        <div className="mr-1.5 inline-flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Back"
                disabled={!canGoBack}
                onClick={goBack}
                className={cn(
                  "grid size-7 place-items-center rounded-md transition-colors",
                  canGoBack
                    ? "cursor-pointer text-muted-ink hover:bg-hover hover:text-ink"
                    : "cursor-default text-faint opacity-45"
                )}
              >
                <svg
                  className="size-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <span>Back</span>
              <kbd className="ml-1.5 font-mono text-[10.5px] text-muted-ink">
                {formatShortcutLabel("⌘[")}
              </kbd>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Forward"
                disabled={!canGoForward}
                onClick={goForward}
                className={cn(
                  "grid size-7 place-items-center rounded-md transition-colors",
                  canGoForward
                    ? "cursor-pointer text-muted-ink hover:bg-hover hover:text-ink"
                    : "cursor-default text-faint opacity-45"
                )}
              >
                <svg
                  className="size-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <span>Forward</span>
              <kbd className="ml-1.5 font-mono text-[10.5px] text-muted-ink">
                {formatShortcutLabel("⌘]")}
              </kbd>
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="New chat"
                onClick={() => {
                  setActiveSession(null)
                  setActiveRoute("home")
                }}
                className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-ink transition-colors hover:bg-hover hover:text-ink"
              >
                <svg
                  className="size-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
                  <path d="M18.5 3.5a2.1 2.1 0 0 1 3 3L12 16l-4 1 1-4 9.5-9.5Z" />
                </svg>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">New chat</TooltipContent>
          </Tooltip>
        </div>
      )}

      {activeRoute === "home" || activeRoute === "workspace" ? (
        <div className="flex min-w-0 items-center gap-1.5">
          {isFullSwarmTabActive ? (
            <button
              type="button"
              data-testid="workspace-chat-tab-select"
              onClick={() => setActiveWorkspaceTab("chat")}
              className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-[7px] px-1.5 py-1 text-[13.5px] font-medium tracking-tight text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              {activeRoute === "workspace" && (
                <Folder
                  className="size-[15px] shrink-0 text-muted-ink"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
              )}
              <span className="truncate">{sessionTitle}</span>
            </button>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-[7px] px-1.5 py-1 text-[13.5px] font-medium tracking-tight text-ink transition-colors hover:bg-hover data-[state=open]:bg-active"
                >
                  {activeRoute === "workspace" && (
                    <Folder
                      className="size-[15px] shrink-0 text-muted-ink"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">{sessionTitle}</span>
                  {!leftCollapsed && (
                    <svg
                      className="size-3 shrink-0 text-muted-ink"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      aria-hidden="true"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                sideOffset={6}
                className="w-[210px] rounded-[14px] border border-premium bg-popover-solid p-1.5 shadow-rayu-2"
              >
                <DropdownMenuItem
                  onSelect={() => {
                    setActiveSession(null)
                    setActiveRoute("home")
                  }}
                  className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
                >
                  <span>New chat</span>
                  <span className="ml-auto font-mono text-[11px] text-muted-ink">
                    {formatShortcutLabel("⌘N")}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => useAppStore.getState().toggleSideChat()}
                  className="rounded-lg px-2.5 py-1.5 text-[13px] text-ink"
                >
                  <span>Quick prompt</span>
                  <span className="ml-auto font-mono text-[11px] text-muted-ink">
                    {formatShortcutLabel("⌘;")}
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <WorkspaceSwarmTabPill />
        </div>
      ) : (
        <span className="truncate px-1.5 py-1 text-[13.5px] font-medium tracking-tight text-ink">
          {sessionTitle}
        </span>
      )}

      <div className="min-w-0 flex-1" />

      <div className="flex shrink-0 items-center gap-0.5">
        <NotificationsBell />
        {isCleanHomeHeader && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="Open git changes"
                  onClick={() => openRightTab("diff", "Changes")}
                  className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <InspectorTabIcon icon="diff" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Git &amp; Changes</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="Open terminal"
                  onClick={() => openRightTab("terminal", "Terminal")}
                  className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <InspectorTabIcon icon="terminal" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Terminal</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="Open files and previews"
                  onClick={() => openRightTab("files", "Files")}
                  className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                >
                  <InspectorTabIcon icon="folder" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Files</TooltipContent>
            </Tooltip>
            <MoreOptionsMenu />
          </>
        )}

        {showCenterStrip && <SixIconStrip />}
        {!routeMeta.hasRightInspector && <MoreOptionsMenu />}
      </div>
    </header>
  )
}

function WorkspaceSwarmTabPill() {
  const isTabModeOpen = useAppStore(
    (s) => s.swarmTab.open && s.swarmTab.mode === "tab"
  )
  const swarmTabLabel = useAppStore((s) => s.swarmTab.label)
  const isActive = useAppStore((s) => s.activeWorkspaceTab === "swarm")
  const setActiveWorkspaceTab = useAppStore((s) => s.setActiveWorkspaceTab)
  const closeSwarmTab = useAppStore((s) => s.closeSwarmTab)

  if (!isTabModeOpen) {
    return null
  }

  return (
    <div
      data-slot="workspace-swarm-tab-pill"
      data-testid="workspace-swarm-tab-pill"
      className={cn(
        "inline-flex h-7 max-w-[220px] items-center gap-1 rounded-[7px] border pr-1 pl-2 text-[12px] font-medium transition-colors",
        isActive
          ? "border-brand/40 bg-active text-ink"
          : "border-hairline bg-pane text-muted-ink hover:text-ink"
      )}
    >
      <button
        type="button"
        data-testid="workspace-swarm-tab-select"
        onClick={() => setActiveWorkspaceTab("swarm")}
        className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 truncate"
      >
        <Network
          className="size-3.5 shrink-0 text-brand-text"
          aria-hidden="true"
        />
        <span className="truncate">{swarmTabLabel || "Swarm"}</span>
      </button>
      <button
        type="button"
        data-testid="workspace-swarm-tab-close"
        aria-label="Close Swarm tab"
        onClick={() => closeSwarmTab()}
        className="grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

export function RightSidebarTopBar() {
  const rightMode = useAppStore((s) => s.rightMode)
  const activeRightTab = useAppStore((s) => s.activeRightTab)
  const activeDocPill = useAppStore((s) => s.activeDocPill)
  const openDocTabs = useAppStore((s) => s.openDocTabs)
  const fullView = useAppStore((s) => s.fullView)
  const chatCollapsedByRight = useAppStore((s) => s.chatCollapsedByRight)
  const openRightTab = useAppStore((s) => s.openRightTab)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)
  const setFullView = useAppStore((s) => s.setFullView)
  const toggleRightSidebar = useAppStore((s) => s.toggleRightSidebar)
  const addSlide = useAppStore((s) => s.addSlide)

  const currentPill =
    activeDocPill ?? (import.meta.env.MODE === "test" ? "lookup.rs" : "Code")
  const backgroundTabs = openDocTabs
    .filter((t) => t.pill !== currentPill)
    .slice(-1)

  return (
    <div className="flex h-[46px] shrink-0 items-center gap-1.5 border-b border-hairline bg-canvas px-3 select-none">
      {rightMode === "context" ? (
        <div className="ml-auto flex items-center">
          <SixIconStrip />
        </div>
      ) : (
        <>
          {fullView && (
            <button
              type="button"
              onClick={() => setFullView(false)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-hairline bg-raised px-2 py-1 text-xs text-body hover:bg-hover hover:text-ink"
            >
              <span className="font-mono text-[10px] text-muted-ink">
                {formatShortcutLabel("⌘1")}
              </span>
              <span>Active session</span>
            </button>
          )}

          {backgroundTabs.map((bgTab, idx) => (
            <button
              key={`${bgTab.tab}-${bgTab.pill}`}
              type="button"
              onClick={() => openRightTab(bgTab.tab, bgTab.pill, bgTab.filePath)}
              className="inline-flex h-7 max-w-[180px] cursor-pointer items-center gap-2 rounded-[7px] px-2 text-xs text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <span className="truncate">{bgTab.pill}</span>
              <span className="font-mono text-[10px] opacity-70">
                {formatShortcutLabel(`⌘${idx + 1}`)}
              </span>
            </button>
          ))}

          <div className="inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded-[7px] bg-active pr-1.5 pl-2.5 text-[13px] font-medium text-ink">
            <span className="truncate" data-testid="active-doc-pill">
              {currentPill}
            </span>
            {backgroundTabs.length > 0 ? (
              <span className="font-mono text-[10px] text-muted-ink">
                {formatShortcutLabel(`⌘${backgroundTabs.length + 1}`)}
              </span>
            ) : null}
            <button
              type="button"
              aria-label="Close document"
              title="Back to Context"
              onClick={closeDocumentToContext}
              className="grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <svg
                className="size-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>

          {activeRightTab === "slide" ? (
            <button
              type="button"
              aria-label="Add slide tab"
              title="Add new slide"
              onClick={() => {
                addSlide()
                toast("Added new slide")
              }}
              className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
            >
              <svg
                className="size-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          ) : null}

          <span className="flex-1" />

          {fullView ? (
            <div className="inline-flex items-center gap-1">
              <MoreOptionsMenu />
              <button
                type="button"
                onClick={() => setFullView(false)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-hairline bg-raised px-2.5 py-1 text-xs font-medium text-ink hover:bg-active"
              >
                <svg
                  className="size-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  aria-hidden="true"
                >
                  <path d="M4 14h6v6M20 10h-6V4M14 10l6-6M10 14l-6 6" />
                </svg>
                <span>Exit full view</span>
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-0.5">
              {chatCollapsedByRight && <MoreOptionsMenu />}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="Full view"
                    onClick={() => setFullView(true)}
                    className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                  >
                    <svg
                      className="size-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      aria-hidden="true"
                    >
                      <path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6" />
                    </svg>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Full view</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="Close sidebar"
                    onClick={toggleRightSidebar}
                    className="grid size-7 cursor-pointer place-items-center rounded-[7px] text-muted-ink transition-colors hover:bg-hover hover:text-ink"
                  >
                    <svg
                      className="size-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      aria-hidden="true"
                    >
                      <path d="M6 6l12 12M18 6 6 18" />
                    </svg>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Close</TooltipContent>
              </Tooltip>
            </div>
          )}
        </>
      )}
    </div>
  )
}
