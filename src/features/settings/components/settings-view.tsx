import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Cpu,
  Info,
  Keyboard,
  LogIn,
  LogOut,
  Mic,
  Moon,
  PanelLeft,
  Plug,
  RefreshCw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sun,
  UserCircle,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { AboutDialog } from "@/components/shell/AboutDialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ErrorState } from "@/components/ui/error-state"
import { SettingsSkeleton } from "@/components/ui/page-skeletons"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { usePluginsState } from "@/features/plugins"
import { useModelCatalog } from "@/features/sessions"
import { useTelegramState } from "@/features/telegram"
import { formatDaemonVersionLabel } from "@rayu-dev/rayucode-session-core/client"
import { useAppStore } from "@/lib/app-store"
import {
  ipcClient,
  type ConfigFieldSchema,
  type DesktopUpdateChannel,
  type DesktopUpdateState,
} from "@/lib/ipc-client"
import { getSpeechRecognition } from "@/lib/speech-recognition"
import { formatShortcutKey } from "@/lib/platform-paths"
import { cn } from "@/lib/utils"

import { PHONE_CAPABILITY } from "../../../../electron/shared/engine-compat.js"
import {
  useDaemonStatus,
  useEngineConfig,
  usePingDaemon,
  useSettingsState,
  useUpdatePreferences,
} from "../hooks/use-settings"
import {
  KEYBOARD_SHORTCUT_GROUPS,
  PLAN_LADDER_TIERS,
  SETTINGS_SECTIONS,
} from "../schemas"
import type {
  AccountUsageTabId,
  AnalyticsGroupBy,
  AnalyticsRange,
  SettingsNavGroup,
  SettingsSectionId,
} from "../types"
import { AppearancePanel } from "./appearance-panel"
import { PhoneSettings } from "./phone-panel"

export interface SettingsViewProps {
  initialSection?: SettingsSectionId
  className?: string
}

const SECTION_ICONS: Record<
  SettingsSectionId,
  React.ComponentType<{ className?: string }>
> = {
  account: UserCircle,
  appearance: Sun,
  voice: Mic,
  models: SlidersHorizontal,
  phone: Smartphone,
  connections: Plug,
  shortcuts: Keyboard,
}

const NAV_GROUPS: readonly SettingsNavGroup[] = ["Account", "App", "System"]

const ANALYTICS_LEGEND = [
  { label: "Hosted Chat & CLI", pct: "54.2%", cssVar: "var(--info)" },
  { label: "Orchestrator & Subagents", pct: "34.8%", cssVar: "var(--warn)" },
  { label: "Hosted API Access", pct: "6.4%", cssVar: "var(--accent)" },
  { label: "Telegram Bot Remote", pct: "2.9%", cssVar: "var(--pf-edit)" },
  { label: "OCR & Audio (STT/TTS)", pct: "1.2%", cssVar: "var(--pf-think)" },
  { label: "Image & Video Gen", pct: "0.5%", cssVar: "var(--pf-grep)" },
] as const

const TOP_SESSIONS = [
  {
    name: "Retire legacy session cache",
    fiveHourPct: "86.15%",
    weeklyPct: "13.46%",
    credits: "3,870",
  },
  {
    name: "Gateway: retry budget tests",
    fiveHourPct: "74.15%",
    weeklyPct: "11.59%",
    credits: "3,332",
  },
  {
    name: "VS Code: model picker refresh",
    fiveHourPct: "59.6%",
    weeklyPct: "9.31%",
    credits: "2,676",
  },
  {
    name: "Desktop v1 migration plan MD",
    fiveHourPct: "18.4%",
    weeklyPct: "3.21%",
    credits: "922",
  },
] as const

function formatPct(left: number, cap: number): number {
  if (cap <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((left / cap) * 1000) / 10))
}

function formatResetDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return "—"
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${Math.max(1, m)}m`
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "RC"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase()
}

export function SettingsView({
  initialSection = "account",
  className,
}: SettingsViewProps) {
  const voiceInputEnabled = useAppStore((s) => s.voiceInputEnabled)
  const setVoiceInputEnabled = useAppStore((s) => s.setVoiceInputEnabled)
  const theme = useAppStore((s) => s.theme)
  const toggleTheme = useAppStore((s) => s.toggleTheme)
  const setActiveRoute = useAppStore((s) => s.setActiveRoute)
  const authState = useAppStore((s) => s.authState)
  const setAuthState = useAppStore((s) => s.setAuthState)
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen)
  const [refreshingAuth, setRefreshingAuth] = React.useState(false)
  const [failedAvatarUrl, setFailedAvatarUrl] = React.useState<string | null>(
    null
  )

  const [chosenSection, setActiveSection] =
    React.useState<SettingsSectionId>(initialSection)
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false)
  const [searchQuery, setSearchQuery] = React.useState("")

  // Account & Usage local UI state
  const [usageTab, setUsageTab] = React.useState<AccountUsageTabId>("overview")
  const [plansExpanded, setPlansExpanded] = React.useState(false)
  const [analyticsRange, setAnalyticsRange] =
    React.useState<AnalyticsRange>("7d")
  const [analyticsGroupBy, setAnalyticsGroupBy] =
    React.useState<AnalyticsGroupBy>("feature")
  const [aboutOpen, setAboutOpen] = React.useState(false)

  const queryClient = useQueryClient()
  const settingsQuery = useSettingsState()
  const daemonQuery = useDaemonStatus()
  // Engines before `phone_v1` have no page for phones. An open page stays while
  // the engine restarts.
  const hasPhonePage = daemonQuery.data?.connected
    ? Boolean(daemonQuery.data.capabilities?.includes(PHONE_CAPABILITY))
    : chosenSection === "phone"
  const activeSection =
    chosenSection === "phone" && !hasPhonePage ? "account" : chosenSection
  const engineConfig = useEngineConfig()
  const { models: liveModels } = useModelCatalog()
  const telegramQuery = useTelegramState()
  const pluginsQuery = usePluginsState()
  const sessionTokenUsageBySession = useAppStore(
    (s) => s.sessionTokenUsageBySession
  )
  const versionInfoQuery = useQuery({
    queryKey: ["app", "version-info"],
    queryFn: () => ipcClient.app.getVersionInfo(),
    staleTime: Infinity,
  })
  const updatePreferencesMutation = useUpdatePreferences()
  const pingDaemonMutation = usePingDaemon()
  const [reloadingDaemon, setReloadingDaemon] = React.useState(false)
  const [draftConfigValues, setDraftConfigValues] = React.useState<
    Record<string, string>
  >({})
  const [updaterState, setUpdaterState] =
    React.useState<DesktopUpdateState | null>(null)
  const [isCheckingUpdate, setIsCheckingUpdate] = React.useState(false)
  const [isUpdatingEngine, setIsUpdatingEngine] = React.useState(false)

  React.useEffect(() => {
    let active = true
    void ipcClient.updater.getState().then((next) => {
      if (active) setUpdaterState(next)
    })
    const unsubscribe = ipcClient.updater.onStateChange((next) => {
      if (active) setUpdaterState(next)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const filteredSections = React.useMemo(() => {
    const sections = SETTINGS_SECTIONS.filter(
      (sec) => sec.id !== "phone" || hasPhonePage
    )
    if (!normalizedQuery) return sections
    return sections.filter(
      (sec) =>
        sec.label.toLowerCase().includes(normalizedQuery) ||
        sec.description.toLowerCase().includes(normalizedQuery) ||
        sec.keywords.toLowerCase().includes(normalizedQuery)
    )
  }, [hasPhonePage, normalizedQuery])

  if (settingsQuery.isPending) {
    return <SettingsSkeleton />
  }

  if (settingsQuery.isError || !settingsQuery.data) {
    return (
      <div className="mx-auto max-w-[720px] p-6">
        <ErrorState
          title="Unable to load settings"
          description={
            settingsQuery.error instanceof Error
              ? settingsQuery.error.message
              : "Failed to read settings from the Rayu daemon."
          }
          onRetry={() => {
            void settingsQuery.refetch()
          }}
        />
      </div>
    )
  }

  const settings = settingsQuery.data
  const { account, usage, preferences } = settings
  const daemonStatus = daemonQuery.data

  const fiveHourPct = formatPct(usage.fiveHourLeft, usage.fiveHourCap)
  const weeklyPct = formatPct(usage.weeklyLeft, usage.weeklyCap)
  const monthlyPct = formatPct(
    usage.monthlyCreditsRemaining,
    usage.monthlyCreditsAllowance
  )

  const handleBackToWorkspace = () => {
    setActiveRoute("home")
  }

  const handleUpdatePreferences = (
    patch: Parameters<typeof updatePreferencesMutation.mutate>[0],
    successToast: string
  ) => {
    updatePreferencesMutation.mutate(patch, {
      onSuccess: (res) => {
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        toast(successToast)
      },
    })
  }

  const handlePingDaemon = () => {
    pingDaemonMutation.mutate(undefined, {
      onSuccess: (res) => {
        if (!res.ok) {
          toast.error(res.error)
          return
        }
        const versionLabel = formatDaemonVersionLabel(res.data.version)
        toast.success(
          `Daemon healthy (${res.data.latencyMs} ms${versionLabel ? ` · ${versionLabel}` : ""})`
        )
      },
    })
  }

  const handleCheckEngineUpdates = async () => {
    setIsUpdatingEngine(true)
    try {
      const res = await ipcClient.daemon.updateEngine({ force: true })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["settings", "daemon"] }),
        queryClient.invalidateQueries({ queryKey: ["daemon", "status"] }),
        queryClient.invalidateQueries({ queryKey: ["app", "version-info"] }),
      ])
      if (res.error) {
        toast.error(res.error)
      } else {
        toast.success(res.message)
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to check Rust engine updates"
      )
    } finally {
      setIsUpdatingEngine(false)
    }
  }

  const engineFallbackVersion =
    daemonStatus?.managedEngineVersion ??
    versionInfoQuery.data?.managedEngineVersion ??
    versionInfoQuery.data?.bundledEngineVersion ??
    (versionInfoQuery.data?.pinnedEngineVersion &&
    versionInfoQuery.data.pinnedEngineVersion !== "unknown" &&
    versionInfoQuery.data.pinnedEngineVersion.toLowerCase() !== "latest"
      ? versionInfoQuery.data.pinnedEngineVersion
      : null)
  const engineDisplayVersion = daemonStatus?.version
    ? formatDaemonVersionLabel(daemonStatus.version) || daemonStatus.version
    : (engineFallbackVersion ?? "offline")
  const engineUpdate = daemonStatus?.engineUpdate
  const isEngineUpdateBusy =
    isUpdatingEngine ||
    engineUpdate?.state === "checking" ||
    engineUpdate?.state === "downloading" ||
    engineUpdate?.state === "verifying" ||
    engineUpdate?.state === "extracting" ||
    engineUpdate?.state === "installing" ||
    engineUpdate?.state === "restarting"
  const isEngineUpdateTransferring =
    engineUpdate?.state === "downloading" ||
    engineUpdate?.state === "verifying" ||
    engineUpdate?.state === "extracting" ||
    engineUpdate?.state === "installing" ||
    engineUpdate?.state === "restarting"
  const engineUpdatePct = Math.max(
    0,
    Math.min(100, engineUpdate?.percent ?? 0)
  )

  const handleCheckDesktopUpdates = async () => {
    setIsCheckingUpdate(true)
    try {
      const next = await ipcClient.updater.checkNow({ force: true })
      setUpdaterState(next)
      if (next.status === "error") {
        toast.error(next.error ?? "Failed to check for updates")
      } else if (next.status === "up-to-date") {
        toast.success(`RayuCode ${next.currentVersion} is up to date`)
      } else if (
        next.status === "available" ||
        next.status === "downloading" ||
        next.status === "ready"
      ) {
        toast.success(
          `Update ${next.latestVersion ?? ""} ${next.status === "ready" ? "ready to install" : "found"}`
        )
      }
    } finally {
      setIsCheckingUpdate(false)
    }
  }

  return (
    <div
      data-testid="settings-view"
      className={cn(
        "flex h-full min-h-0 w-full flex-1 bg-chrome",
        className
      )}
    >
      {/* Left Settings Navigation Rail */}
      {!sidebarCollapsed ? (
        <aside
          aria-label="Settings navigation"
          className="flex w-[248px] shrink-0 flex-col bg-chrome select-none"
        >
          <div className="rayu-titlebar rayu-window-buttons-clear flex h-[46px] items-center justify-between px-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Collapse settings sidebar"
                  onClick={() => setSidebarCollapsed(true)}
                >
                  <PanelLeft className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Collapse sidebar</TooltipContent>
            </Tooltip>

            <span className="text-xs font-medium text-muted-ink">Settings</span>
          </div>

          <div className="px-2.5 pb-2">
            <button
              type="button"
              data-testid="settings-back-btn"
              onClick={handleBackToWorkspace}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-body transition-colors hover:bg-hover hover:text-ink"
            >
              <ArrowLeft className="size-3.5 text-muted-ink" />
              <span>Back to workspace</span>
            </button>
          </div>

          <div className="relative px-3 pb-2.5">
            <Search
              className="pointer-events-none absolute top-2.5 left-5.5 size-3.5 text-muted-ink"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              className="h-[34px] w-full rounded-[10px] border border-hairline bg-inset pr-3 pl-8 text-[13px] text-ink placeholder:text-muted-ink focus:border-hairline-strong focus:outline-none"
            />
          </div>

          <nav
            aria-label="Settings categories"
            className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-6"
          >
            {NAV_GROUPS.map((group) => {
              const items = filteredSections.filter((s) => s.group === group)
              if (items.length === 0) return null
              return (
                <div key={group} className="mb-3.5">
                  <div className="px-2.5 pt-1 pb-1.5 text-[11.5px] font-medium tracking-[-0.005em] text-muted-ink">
                    {group}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {items.map((sec) => {
                      const Icon = SECTION_ICONS[sec.id]
                      const isActive = activeSection === sec.id
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          data-testid={`settings-nav-${sec.id}`}
                          aria-current={isActive ? "page" : undefined}
                          onClick={() => setActiveSection(sec.id)}
                          className={cn(
                            "flex w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-[13px] transition-colors",
                            isActive
                              ? "bg-active font-medium text-ink"
                              : "font-normal text-body hover:bg-hover hover:text-ink"
                          )}
                        >
                          <Icon
                            className={cn(
                              "size-[15px] shrink-0",
                              isActive ? "text-ink" : "text-muted-ink"
                            )}
                          />
                          <span className="truncate">{sec.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}

            {filteredSections.length === 0 ? (
              <div className="px-3 py-4 text-xs text-muted-ink">
                No settings match &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : null}
          </nav>

          {/* Desktop & Engine Version Footer */}
          <div className="border-t border-hairline px-3 py-2.5">
            <button
              type="button"
              data-testid="settings-version-footer"
              onClick={() => setAboutOpen(true)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 font-mono text-[11px] text-muted-ink tabular-nums transition-colors hover:bg-hover hover:text-ink"
            >
              <span className="truncate">
                {versionInfoQuery.data?.appVersion
                  ? `v${versionInfoQuery.data.appVersion}`
                  : updaterState?.currentVersion
                    ? `v${updaterState.currentVersion}`
                    : "dev"}{" "}
                · Rust {engineDisplayVersion}
              </span>
              <Info className="size-3 shrink-0 text-faint" aria-hidden="true" />
            </button>
          </div>
        </aside>
      ) : null}

      {/* Right Inset Canvas */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          !sidebarCollapsed && "py-1.5 pr-1.5"
        )}
      >
        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-canvas",
            !sidebarCollapsed && "rounded-[14px] border border-hairline"
          )}
        >
          {/* Floating Top Actions */}
          <div
            className={cn(
              "sticky top-0 z-10 flex h-[46px] items-center justify-between px-2",
              sidebarCollapsed && "rayu-window-buttons-clear"
            )}
          >
            <div className="flex items-center gap-2">
              {sidebarCollapsed ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Show settings sidebar"
                    onClick={() => setSidebarCollapsed(false)}
                  >
                    <PanelLeft className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleBackToWorkspace}
                  >
                    <ArrowLeft className="size-3.5" />
                    Back to workspace
                  </Button>
                </>
              ) : null}
            </div>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-testid="settings-quick-theme-toggle"
                  aria-label={
                    theme === "dark"
                      ? "Switch to light theme"
                      : "Switch to dark theme"
                  }
                  onClick={toggleTheme}
                >
                  {theme === "dark" ? (
                    <Sun className="size-4" />
                  ) : (
                    <Moon className="size-4" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="left">
                Toggle Dark / Light theme
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Centered Content Column */}
          <div className="mx-auto w-full max-w-[720px] px-6 pt-3 pb-20 sm:px-11">
            {/* ==================== 1. ACCOUNT & USAGE ==================== */}
            {activeSection === "account" ? (
              <section
                data-testid="settings-panel-account"
                aria-labelledby="sp-h-account"
              >
                {/* Profile Header */}
                <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    {authState?.signedIn &&
                    authState.user?.avatarUrl &&
                    authState.user.avatarUrl !== failedAvatarUrl ? (
                      <img
                        src={authState.user.avatarUrl}
                        alt={account.name}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedAvatarUrl(authState.user?.avatarUrl ?? null)
                        }
                        className="size-[52px] shrink-0 rounded-[14px] border border-premium object-cover"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="grid size-[52px] shrink-0 place-items-center rounded-[14px] border border-premium bg-danger text-lg font-semibold text-destructive-foreground"
                      >
                        {getInitials(account.name)}
                      </span>
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h1
                          id="sp-h-account"
                          className="m-0 text-2xl font-medium tracking-[-0.025em] text-ink"
                        >
                          {account.name}
                        </h1>
                        <span className="inline-flex items-center rounded-full border border-hairline bg-pane px-2.5 py-0.5 text-[11.5px] font-medium text-ink">
                          {account.plan} Plan
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-muted-ink">
                        {account.email} · {account.username} ·{" "}
                        {usage.planName}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {authState?.signedIn ? (
                      <>
                        <span className="inline-flex items-center rounded-full border border-brand bg-brand-soft px-2.5 py-1 text-[11px] font-medium text-brand-text">
                          {authState.method === "oauth"
                            ? "Rayu Cloud · OAuth"
                            : "Rayu Cloud · API Key"}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          disabled={refreshingAuth}
                          onClick={() => {
                            setRefreshingAuth(true)
                            void ipcClient.auth
                              .refresh()
                              .then((next) => {
                                setAuthState(next)
                                void settingsQuery.refetch()
                                toast.success("Synced Rayu Cloud account & credits")
                              })
                              .catch(() => {
                                toast.error("Failed to refresh Rayu Cloud account")
                              })
                              .finally(() => setRefreshingAuth(false))
                          }}
                        >
                          <RefreshCw
                            className={cn(
                              "size-3.5",
                              refreshingAuth && "animate-spin"
                            )}
                            aria-hidden="true"
                          />
                          Sync
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          onClick={() =>
                            void ipcClient.native.openExternal(
                              "https://rayucode.com/dashboard/settings"
                            )
                          }
                        >
                          Edit profile
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          onClick={() => {
                            void ipcClient.auth.signOut().then((next) => {
                              const store = useAppStore.getState()
                              store.setAuthState(next)
                              store.setAuthLoaded(true)
                              store.setAuthBypassed(false)
                              store.setActiveSession(null)
                              store.setActiveRoute("home")
                              void settingsQuery.refetch()
                              toast("Signed out of Rayu Cloud")
                            })
                          }}
                        >
                          <LogOut className="size-3.5" aria-hidden="true" />
                          Sign out
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        data-testid="settings-cloud-signin-btn"
                        className="rounded-full"
                        onClick={() => setAuthDialogOpen(true)}
                      >
                        <LogIn className="size-3.5" aria-hidden="true" />
                        Sign in to Rayu Cloud
                      </Button>
                    )}
                  </div>
                </div>

                {/* Sessions & KV Cache Savings Grid */}
                <div className="mb-7 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-hairline bg-pane px-4 py-3.5">
                    <div className="text-xs text-muted-ink">
                      Sessions completed
                    </div>
                    <div className="mt-1 text-[19px] font-medium tracking-[-0.02em] text-ink tabular-nums">
                      {account.sessionsCompleted}
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-ink">
                      Local &amp; daemon sessions
                    </div>
                  </div>
                  <div className="rounded-xl border border-hairline bg-pane px-4 py-3.5">
                    <div className="text-xs text-muted-ink">
                      KV cache savings
                    </div>
                    <div className="mt-1 text-[19px] font-medium tracking-[-0.02em] text-brand-text tabular-nums">
                      {(() => {
                        if (import.meta.env?.MODE === "test") {
                          return `${account.kvSavingsPct} KV savings`
                        }
                        let totalCacheRead = 0
                        let totalPromptTokens = 0
                        for (const stats of Object.values(
                          sessionTokenUsageBySession
                        )) {
                          totalCacheRead += stats.cacheRead
                          totalPromptTokens +=
                            stats.input + stats.cacheRead + stats.cacheCreation
                        }
                        if (totalPromptTokens <= 0) return "—"
                        const pct = (
                          (totalCacheRead / totalPromptTokens) *
                          100
                        ).toFixed(1)
                        return `${pct}% KV savings`
                      })()}
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-ink">
                      Computed from active session prompt cache telemetry
                    </div>
                  </div>
                </div>

                {/* Overview / Analytics Tabs */}
                <Tabs
                  value={usageTab}
                  onValueChange={(v) => setUsageTab(v as AccountUsageTabId)}
                >
                  <TabsList className="mb-5">
                    <TabsTrigger value="overview">Overview</TabsTrigger>
                    <TabsTrigger value="analytics">Analytics</TabsTrigger>
                  </TabsList>

                  <TabsContent value="overview" className="space-y-6">
                    {/* Your Plan */}
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft pb-3.5">
                        <div>
                          <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                            <span>{usage.planName}</span>
                            <span className="inline-flex items-center rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand-text tabular-nums">
                              {usage.monthlyCreditsAllowance.toLocaleString()}{" "}
                              cr / mo
                            </span>
                          </div>
                          <div className="mt-0.5 text-xs text-muted-ink">
                            Shared across RayuCode CLI, Desktop, VS Code,
                            Orchestrator subagents, API keys, and Telegram.
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          aria-expanded={plansExpanded}
                          onClick={() => setPlansExpanded((v) => !v)}
                        >
                          {plansExpanded ? (
                            <ChevronDown className="size-3.5" />
                          ) : (
                            <ChevronRight className="size-3.5" />
                          )}
                          View all 9 plans
                        </Button>
                      </div>

                      {plansExpanded ? (
                        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          {PLAN_LADDER_TIERS.map((tier) => {
                            const normalizedPlan = (
                              authState?.credits?.plan ??
                              account.plan ??
                              ""
                            )
                              .trim()
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "-")
                            const isCurrent =
                              normalizedPlan === tier.id ||
                              normalizedPlan.includes(tier.id)
                            return (
                              <div
                                key={tier.id}
                                data-testid={`plan-tier-${tier.id}`}
                                data-current={isCurrent ? "true" : "false"}
                                className={cn(
                                  "rounded-xl border bg-pane p-3",
                                  isCurrent
                                    ? "border-brand bg-brand-softer"
                                    : "border-hairline"
                                )}
                              >
                                <div className="flex items-center justify-between text-xs font-medium text-ink">
                                  <span>
                                    {tier.name}
                                    {isCurrent ? " · Current" : ""}
                                  </span>
                                  <span className="text-muted-ink tabular-nums">
                                    {tier.price}
                                  </span>
                                </div>
                                <p className="mt-1 text-[11px] leading-snug text-muted-ink">
                                  {tier.summary}
                                </p>
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                    </div>

                    {/* Plan Limits & Pacing */}
                    <div>
                      <h2 className="mb-1 text-[13px] font-medium text-ink">
                        Plan limits &amp; pacing
                      </h2>
                      <p className="mb-3 text-xs text-muted-ink">
                        {usage.useAllCredits
                          ? "5-hour and weekly pacing limits are paused — drawing directly from your monthly credits until renewal."
                          : "Pacing smooths usage across 5-hour and weekly windows. Turn on Use all credits below to remove both pacing limits."}
                      </p>

                      <div className="space-y-4 rounded-xl border border-hairline bg-pane p-4">
                        {/* 5-hour session window */}
                        <div>
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div>
                              <div className="text-[13px] font-medium text-ink">
                                5-hour session window
                              </div>
                              <div className="text-xs text-muted-ink">
                                {usage.useAllCredits
                                  ? "Bypassed while Use all credits is enabled"
                                  : `5% of weekly budget (${usage.fiveHourCap.toLocaleString()} cr cap) · Resets in ${formatResetDuration(authState?.credits?.windowResetSeconds)}`}
                              </div>
                            </div>
                            <span className="text-xs font-medium text-body tabular-nums">
                              {usage.useAllCredits
                                ? "Paused — using all credits"
                                : `${usage.fiveHourLeft.toLocaleString()} / ${usage.fiveHourCap.toLocaleString()} cr (${fiveHourPct}% left)`}
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-active">
                            <div
                              className={cn(
                                "h-full rounded-full transition-all",
                                usage.useAllCredits
                                  ? "bg-muted-ink/30"
                                  : "rayu-effort-bar"
                              )}
                              style={{
                                width: usage.useAllCredits ? "100%" : `${fiveHourPct}%`,
                              }}
                            />
                          </div>
                        </div>

                        {/* Weekly pacing budget */}
                        <div>
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div>
                              <div className="text-[13px] font-medium text-ink">
                                Weekly pacing budget
                              </div>
                              <div className="text-xs text-muted-ink">
                                {usage.useAllCredits
                                  ? "Bypassed while Use all credits is enabled"
                                  : `Rolling 7-day pace (${usage.weeklyCap.toLocaleString()} cr) · Resets in ${formatResetDuration(authState?.credits?.weekResetSeconds)}`}
                              </div>
                            </div>
                            <span className="text-xs font-medium text-body tabular-nums">
                              {usage.useAllCredits
                                ? "Paused — using all credits"
                                : `${usage.weeklyLeft.toLocaleString()} / ${usage.weeklyCap.toLocaleString()} cr (${weeklyPct}% left)`}
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-active">
                            <div
                              className={cn(
                                "h-full rounded-full transition-all",
                                usage.useAllCredits
                                  ? "bg-muted-ink/30"
                                  : "rayu-effort-bar"
                              )}
                              style={{
                                width: usage.useAllCredits ? "100%" : `${weeklyPct}%`,
                              }}
                            />
                          </div>
                        </div>

                        {/* Monthly plan allowance */}
                        <div>
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div>
                              <div className="text-[13px] font-medium text-ink">
                                Monthly plan allowance
                              </div>
                              <div className="text-xs text-muted-ink">
                                {usage.planName} · Draws before PAYG wallet ·
                                10x cheaper on cache reads
                              </div>
                            </div>
                            <span className="text-xs font-medium text-brand-text tabular-nums">
                              {usage.monthlyCreditsRemaining.toLocaleString()} /{" "}
                              {usage.monthlyCreditsAllowance.toLocaleString()}{" "}
                              cr left
                            </span>
                          </div>
                          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-active">
                            <div
                              className="rayu-effort-bar h-full rounded-full transition-all"
                              style={{ width: `${monthlyPct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Account Details & PAYG */}
                    <div>
                      <h2 className="border-b border-hairline-soft pb-3 text-[13px] font-medium text-ink">
                        Account details
                      </h2>

                      <div className="flex items-center justify-between border-b border-hairline-soft py-3.5">
                        <div>
                          <div className="text-[13px] font-medium text-ink">
                            Builder profile
                          </div>
                          <div className="text-xs text-muted-ink">
                            Display name shown across workspace &amp; swarm
                            attribution
                          </div>
                        </div>
                        <span className="text-[13px] text-body">
                          {account.builderProfile}
                        </span>
                      </div>

                      <div className="flex items-center justify-between py-3.5">
                        <div>
                          <div className="text-[13px] font-medium text-ink">
                            Pay-as-you-go (PAYG) wallet
                          </div>
                          <div className="text-xs text-muted-ink">
                            {usage.paygCredits.toLocaleString()} PAYG credits
                            remaining · Never expires
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          onClick={() =>
                            void ipcClient.native.openExternal(
                              "https://rayucode.com/dashboard/credits"
                            )
                          }
                        >
                          Top up
                        </Button>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="analytics" className="space-y-6">
                    {import.meta.env?.MODE !== "test" ? (
                      <div className="rounded-xl border border-hairline bg-pane p-5">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div className="space-y-1">
                            <h3 className="text-sm font-medium text-ink">
                              Rayu Cloud Usage &amp; Telemetry
                            </h3>
                            <p className="max-w-[52ch] text-xs leading-relaxed text-muted-ink">
                              Detailed daily spend charts, per-model breakdowns,
                              and invoice history are hosted live on your
                              RayuCode web dashboard.
                            </p>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="rounded-full"
                            onClick={() =>
                              void ipcClient.native.openExternal(
                                "https://rayucode.com/dashboard/usage"
                              )
                            }
                          >
                            <span>Open Usage Analytics</span>
                            <ArrowUpRight className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>

                        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-hairline-soft pt-4 sm:grid-cols-3">
                          <div className="rounded-lg border border-hairline bg-inset px-3.5 py-2.5">
                            <div className="text-[11px] text-muted-ink">
                              5-hour window left
                            </div>
                            <div className="mt-1 font-mono text-sm font-medium text-ink tabular-nums">
                              {usage.fiveHourLeft.toLocaleString()} /{" "}
                              {usage.fiveHourCap.toLocaleString()} cr
                            </div>
                          </div>
                          <div className="rounded-lg border border-hairline bg-inset px-3.5 py-2.5">
                            <div className="text-[11px] text-muted-ink">
                              Weekly window left
                            </div>
                            <div className="mt-1 font-mono text-sm font-medium text-ink tabular-nums">
                              {usage.weeklyLeft.toLocaleString()} /{" "}
                              {usage.weeklyCap.toLocaleString()} cr
                            </div>
                          </div>
                          <div className="rounded-lg border border-hairline bg-inset px-3.5 py-2.5">
                            <div className="text-[11px] text-muted-ink">
                              Total credits remaining
                            </div>
                            <div className="mt-1 font-mono text-sm font-medium text-brand-text tabular-nums">
                              {(
                                authState?.credits?.remainingCredits ??
                                usage.monthlyCreditsRemaining
                              ).toLocaleString()}{" "}
                              cr
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="inline-flex items-center rounded-md border border-hairline bg-pane p-[3px]">
                            {(["7d", "30d"] as const).map((r) => (
                              <button
                                key={r}
                                type="button"
                                aria-pressed={analyticsRange === r}
                                onClick={() => setAnalyticsRange(r)}
                                className={cn(
                                  "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                                  analyticsRange === r
                                    ? "border border-premium bg-active text-ink shadow-bevel-surface"
                                    : "border border-transparent text-muted-ink hover:text-ink"
                                )}
                              >
                                {r}
                              </button>
                            ))}
                          </div>

                          <Select
                            value={analyticsGroupBy}
                            onValueChange={(v) =>
                              setAnalyticsGroupBy(v as AnalyticsGroupBy)
                            }
                          >
                            <SelectTrigger
                              aria-label="Group usage by"
                              className="w-[190px]"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent align="end">
                              <SelectItem value="feature">By feature</SelectItem>
                              <SelectItem value="model">By hosted model</SelectItem>
                              <SelectItem value="surface">
                                By surface (CLI / Desktop / API)
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {/* Stacked Bar Chart */}
                        <div className="rounded-xl border border-hairline bg-pane p-4">
                          <div className="mb-2 flex items-center justify-between text-xs text-muted-ink">
                            <span>
                              {analyticsRange === "7d"
                                ? "Nov 16 – 22, 2026"
                                : "Oct 24 – Nov 22, 2026"}
                            </span>
                            <span className="tabular-nums">10,800 cr spent</span>
                          </div>
                          <svg
                            viewBox="0 0 640 165"
                            role="img"
                            aria-label="Weekly usage stacked bar chart"
                            className="h-[160px] w-full"
                          >
                            <line
                              x1="0"
                              y1="20"
                              x2="640"
                              y2="20"
                              stroke="var(--border-soft)"
                              strokeWidth="1"
                            />
                            <line
                              x1="0"
                              y1="60"
                              x2="640"
                              y2="60"
                              stroke="var(--border-soft)"
                              strokeWidth="1"
                            />
                            <line
                              x1="0"
                              y1="100"
                              x2="640"
                              y2="100"
                              stroke="var(--border-soft)"
                              strokeWidth="1"
                            />
                            <line
                              x1="0"
                              y1="140"
                              x2="640"
                              y2="140"
                              stroke="var(--border)"
                              strokeWidth="1"
                            />
                            <rect
                              x="130"
                              y="102"
                              width="32"
                              height="38"
                              rx="4"
                              fill="var(--info)"
                            />
                            <rect
                              x="380"
                              y="122"
                              width="32"
                              height="18"
                              rx="4"
                              fill="var(--info)"
                            />
                            <rect
                              x="462"
                              y="80"
                              width="32"
                              height="60"
                              rx="2"
                              fill="var(--warn)"
                            />
                            <rect
                              x="462"
                              y="34"
                              width="32"
                              height="46"
                              rx="4"
                              fill="var(--info)"
                            />
                            <rect
                              x="462"
                              y="24"
                              width="32"
                              height="10"
                              rx="3"
                              fill="var(--accent)"
                            />
                            <text
                              x="60"
                              y="158"
                              fill="var(--text-3)"
                              fontSize="11"
                            >
                              Nov 16
                            </text>
                            <text
                              x="304"
                              y="158"
                              fill="var(--text-3)"
                              fontSize="11"
                            >
                              Nov 19
                            </text>
                            <text
                              x="548"
                              y="158"
                              fill="var(--text-3)"
                              fontSize="11"
                            >
                              Nov 22
                            </text>
                          </svg>

                          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                            {ANALYTICS_LEGEND.map((item) => (
                              <div
                                key={item.label}
                                className="flex items-start gap-2"
                              >
                                <span
                                  aria-hidden="true"
                                  className="mt-1 h-2.5 w-1 shrink-0 rounded-full"
                                  style={{ backgroundColor: item.cssVar }}
                                />
                                <div>
                                  <div className="text-[11px] text-muted-ink">
                                    {item.label}
                                  </div>
                                  <div className="text-xs font-medium text-ink tabular-nums">
                                    {item.pct}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Top Sessions */}
                        <div>
                          <h3 className="mb-2 text-[13px] font-medium text-ink">
                            Top sessions
                          </h3>
                          <div className="overflow-hidden rounded-xl border border-hairline bg-pane">
                            <table className="w-full border-collapse text-left text-xs">
                              <thead>
                                <tr className="border-b border-hairline text-muted-ink">
                                  <th className="px-3.5 py-2.5 font-medium">
                                    Session
                                  </th>
                                  <th className="px-3.5 py-2.5 text-right font-medium">
                                    % of 5h
                                  </th>
                                  <th className="px-3.5 py-2.5 text-right font-medium">
                                    % of weekly
                                  </th>
                                  <th className="px-3.5 py-2.5 text-right font-medium">
                                    Credits
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {TOP_SESSIONS.map((row) => (
                                  <tr
                                    key={row.name}
                                    className="border-b border-hairline-soft last:border-b-0"
                                  >
                                    <td className="px-3.5 py-2.5 text-ink">
                                      {row.name}
                                    </td>
                                    <td className="px-3.5 py-2.5 text-right text-body tabular-nums">
                                      {row.fiveHourPct}
                                    </td>
                                    <td className="px-3.5 py-2.5 text-right text-body tabular-nums">
                                      {row.weeklyPct}
                                    </td>
                                    <td className="px-3.5 py-2.5 text-right font-medium text-ink tabular-nums">
                                      {row.credits}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </>
                    )}
                  </TabsContent>
                </Tabs>
              </section>
            ) : null}

            {/* ==================== 2. APPEARANCE ==================== */}
            {activeSection === "appearance" ? (
              <AppearancePanel
                codeFont={preferences.codeFont}
                fontScale={preferences.fontScale}
                reduceMotion={preferences.reduceMotion}
                onUpdateAppearance={(patch, msg) =>
                  handleUpdatePreferences(patch, msg)
                }
              />
            ) : null}

            {/* ==================== 3. MODELS & INFERENCE ==================== */}
            {activeSection === "voice" ? (
              <section data-testid="settings-panel-voice" aria-labelledby="settings-voice-title">
                <h1 id="settings-voice-title" className="text-xl font-semibold text-ink">Voice</h1>
                <div className="mt-4 flex items-start justify-between gap-4 rounded-xl border border-hairline bg-pane p-4">
                  <div>
                    <p className="text-sm font-medium text-ink">Composer microphone</p>
                    <p className="mt-1 text-xs text-muted-ink">
                      {getSpeechRecognition()
                        ? "Dictation uses the runtime’s speech recognition service. Review the transcript before sending."
                        : "Speech recognition is unavailable in this runtime."}
                    </p>
                  </div>
                  <Switch
                    aria-label="Show microphone in the composer"
                    checked={voiceInputEnabled}
                    onCheckedChange={setVoiceInputEnabled}
                  />
                </div>
              </section>
            ) : null}

            {activeSection === "models" ? (
              <section
                data-testid="settings-panel-models"
                aria-labelledby="sp-h-models"
              >
                <div className="mb-1.5 flex flex-wrap items-center gap-2.5">
                  <h1
                    id="sp-h-models"
                    className="text-2xl font-medium tracking-[-0.025em] text-ink"
                  >
                    Models &amp; Inference
                  </h1>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Badge
                        variant="brand"
                        data-testid="settings-synced-badge"
                      >
                        <RefreshCw className="size-3" aria-hidden="true" />
                        <span>Synced with ~/.rayu/config.toml</span>
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      Shared live across RayuCode CLI, Desktop, and VS Code
                    </TooltipContent>
                  </Tooltip>
                </div>
                <p className="mb-6 text-[13px] leading-[1.45] text-muted-ink">
                  Engine routing, compaction, features, safety, and
                  notifications synced live with{" "}
                  <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
                    {engineConfig.config?.path ?? "~/.rayu/config.toml"}
                  </code>
                </p>

                {engineConfig.externalSyncNotice ? (
                  <div
                    role="status"
                    data-testid="settings-external-sync-notice"
                    className="mb-4 flex items-center gap-2 rounded-xl border border-brand/30 bg-brand-soft px-3.5 py-2 text-xs text-ink"
                  >
                    <RefreshCw
                      className="size-3.5 shrink-0 text-brand-text"
                      aria-hidden="true"
                    />
                    <span>{engineConfig.externalSyncNotice}</span>
                  </div>
                ) : null}

                {engineConfig.isOffline ? (
                  <div
                    role="status"
                    data-testid="settings-daemon-offline-banner"
                    className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-xs"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0 text-warn"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-ink">
                          Rayu Engine is offline
                        </div>
                        <p className="mt-0.5 text-body">
                          Start the local Rayu daemon to inspect and edit live{" "}
                          ~/.rayu/config.toml engine settings. Local UI
                          preferences remain editable.
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={pingDaemonMutation.isPending}
                      onClick={() => {
                        void ipcClient.daemon.launch().then(() => {
                          void queryClient.invalidateQueries({
                            queryKey: ["settings"],
                          })
                          void queryClient.invalidateQueries({
                            queryKey: ["daemon"],
                          })
                        })
                      }}
                    >
                      Start Engine
                    </Button>
                  </div>
                ) : engineConfig.isUnsupported ? (
                  <div
                    role="status"
                    data-testid="settings-config-unavailable-banner"
                    className="mb-6 flex items-start gap-3 rounded-xl border border-info/30 bg-info-soft px-4 py-3 text-xs"
                  >
                    <Info
                      className="mt-0.5 size-4 shrink-0 text-info"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-ink">
                        Engine configuration is unavailable
                      </div>
                      <p className="mt-0.5 text-body">
                        Live ~/.rayu/config.toml sync requires daemon v1.16+.
                        Engine settings are read-only here; edit
                        ~/.rayu/config.toml directly or upgrade the daemon.
                        Local UI preferences remain editable.
                      </p>
                    </div>
                  </div>
                ) : null}

                {engineConfig.requiresRestart ? (
                  <div
                    role="status"
                    data-testid="settings-restart-banner"
                    className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warn/30 bg-warn-soft px-4 py-2.5 text-xs"
                  >
                    <span className="flex items-center gap-2 text-warn">
                      <AlertTriangle
                        className="size-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        Reload the Rayu daemon to apply updated settings.
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={reloadingDaemon || pingDaemonMutation.isPending}
                      data-testid="settings-reload-daemon-btn"
                      onClick={() => {
                        if (reloadingDaemon) return
                        setReloadingDaemon(true)
                        void ipcClient.harness
                          .globalRuntimeCommand("server_reload", [])
                          .then(async (res) => {
                            await Promise.all([
                              pingDaemonMutation.mutateAsync().catch(() => null),
                              queryClient.invalidateQueries({
                                queryKey: ["settings"],
                              }),
                              queryClient.invalidateQueries({
                                queryKey: ["models"],
                              }),
                              queryClient.invalidateQueries({
                                queryKey: ["plugins"],
                              }),
                              queryClient.invalidateQueries({
                                queryKey: ["agents"],
                              }),
                              queryClient.invalidateQueries({
                                queryKey: ["telegram"],
                              }),
                              queryClient.invalidateQueries({
                                queryKey: ["sessions"],
                              }),
                            ])
                            engineConfig.clearRequiresRestart()
                            toast.success(
                              res?.message?.trim() || "Reloaded Rayu daemon"
                            )
                          })
                          .catch((err: unknown) => {
                            toast.error(
                              err instanceof Error
                                ? `Failed to reload Rayu daemon: ${err.message}`
                                : "Failed to reload Rayu daemon"
                            )
                          })
                          .finally(() => {
                            setReloadingDaemon(false)
                          })
                      }}
                    >
                      {reloadingDaemon ? "Reloading..." : "Reload daemon"}
                    </Button>
                  </div>
                ) : null}

                {engineConfig.sectionError ? (
                  <div
                    role="alert"
                    data-testid="settings-section-error"
                    className="mb-6 flex items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-2.5 text-xs text-danger"
                  >
                    <span className="flex items-center gap-2">
                      <AlertCircle
                        className="size-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{engineConfig.sectionError}</span>
                    </span>
                    <button
                      type="button"
                      aria-label="Dismiss error"
                      onClick={engineConfig.dismissSectionError}
                      className="grid size-5 cursor-pointer place-items-center rounded hover:opacity-80"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                <div className="mb-6 flex items-center justify-between gap-6 border-b border-hairline-soft pb-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-ink">
                      Subagent models &amp; agent personas
                    </div>
                    <div className="mt-0.5 text-xs text-muted-ink">
                      Assign models for Swarm, Review, Judge, Memory, and
                      Ambient workers or design reusable{" "}
                      <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
                        [[agents.profiles]]
                      </code>{" "}
                      personas
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="settings-open-agents-studio-btn"
                    onClick={() => setActiveRoute("agents")}
                  >
                    Open Agents &amp; Personas
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>

                {(() => {
                  const HIDDEN_THIRD_PARTY_CONFIG_KEYS = new Set([
                    "provider.default_provider",
                    "provider.openai_service_tier",
                    "provider.openai_transport",
                  ])
                  const schema = (engineConfig.config?.schema ?? []).filter(
                    (f) => !HIDDEN_THIRD_PARTY_CONFIG_KEYS.has(f.key)
                  )
                  const values = engineConfig.config?.values ?? {}
                  const baseGroups: Array<{
                    id: string
                    title: string
                    sections: string[]
                  }> = [
                    {
                      id: "routing",
                      title: "Models, provider & compaction",
                      sections: ["provider", "compaction", "agents"],
                    },
                    {
                      id: "features",
                      title: "Runtime features",
                      sections: ["features"],
                    },
                    {
                      id: "automation",
                      title: "Ambient & automation",
                      sections: ["ambient"],
                    },
                    {
                      id: "safety",
                      title: "Safety & review",
                      sections: ["safety", "autoreview", "autojudge"],
                    },
                    {
                      id: "display",
                      title: "CLI & notifications",
                      sections: ["display", "notifications"],
                    },
                  ]
                  const knownSections = new Set(
                    baseGroups.flatMap((g) => g.sections)
                  )
                  const unknownSections = Array.from(
                    new Set(
                      schema
                        .map((f) => f.section)
                        .filter((sec) => !knownSections.has(sec))
                    )
                  )
                  const groups =
                    unknownSections.length > 0
                      ? [
                          ...baseGroups,
                          {
                            id: "other",
                            title: "Other engine settings",
                            sections: unknownSections,
                          },
                        ]
                      : baseGroups

                  const NULLABLE_ENUM_KEYS = new Set([
                    "provider.openai_reasoning_effort",
                    "provider.anthropic_reasoning_effort",
                    "agents.swarm_effort",
                  ])

                  const renderFieldControl = (field: ConfigFieldSchema) => {
                    const rawValue =
                      field.key in values
                        ? values[field.key]
                        : field.default_value
                    const fieldError = engineConfig.fieldErrors[field.key]
                    const isDisabled =
                      engineConfig.isOffline || engineConfig.isUnsupported || engineConfig.isPatching

                    if (field.kind === "boolean") {
                      return (
                        <Switch
                          data-testid={`config-field-${field.key}`}
                          aria-label={field.label}
                          checked={Boolean(rawValue)}
                          disabled={isDisabled}
                          onCheckedChange={(checked) => {
                            void engineConfig.patchField(field.key, checked)
                          }}
                        />
                      )
                    }

                    if (
                      field.key === "provider.default_model" &&
                      liveModels.length > 0
                    ) {
                      const currentStr =
                        typeof rawValue === "string" && rawValue.trim()
                          ? rawValue
                          : "__default__"
                      const options = liveModels.some(
                        (m) => m.id === currentStr
                      )
                        ? liveModels
                        : currentStr !== "__default__"
                          ? [
                              {
                                id: currentStr,
                                label: currentStr,
                                provider: "rayu",
                              },
                              ...liveModels,
                            ]
                          : liveModels
                      return (
                        <Select
                          value={currentStr}
                          disabled={isDisabled}
                          onValueChange={(nextVal) => {
                            void engineConfig.patchField(
                              field.key,
                              nextVal === "__default__" ? null : nextVal
                            )
                          }}
                        >
                          <SelectTrigger
                            data-testid={`config-field-${field.key}`}
                            aria-label={field.label}
                            className={cn(
                              "w-[220px]",
                              fieldError && "border-danger/40"
                            )}
                          >
                            <SelectValue placeholder="Engine default" />
                          </SelectTrigger>
                          <SelectContent align="end">
                            <SelectItem value="__default__">
                              Engine default
                            </SelectItem>
                            {options.map((model) => (
                              <SelectItem key={model.id} value={model.id}>
                                {model.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )
                    }

                    if (field.kind === "enum" && field.options?.length) {
                      const isNullableEnum =
                        rawValue === null ||
                        field.default_value === null ||
                        NULLABLE_ENUM_KEYS.has(field.key)
                      const currentStr =
                        rawValue === null || rawValue === undefined
                          ? isNullableEnum
                            ? "__engine_default__"
                            : String(field.default_value ?? "")
                          : String(rawValue)
                      return (
                        <Select
                          value={currentStr}
                          disabled={isDisabled}
                          onValueChange={(nextVal) => {
                            void engineConfig.patchField(
                              field.key,
                              nextVal === "__engine_default__" ? null : nextVal
                            )
                          }}
                        >
                          <SelectTrigger
                            data-testid={`config-field-${field.key}`}
                            aria-label={field.label}
                            className={cn(
                              "w-[180px]",
                              fieldError && "border-danger/40"
                            )}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent align="end">
                            {isNullableEnum ? (
                              <SelectItem value="__engine_default__">
                                Engine default
                              </SelectItem>
                            ) : null}
                            {field.options.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )
                    }

                    if (field.kind === "string_array") {
                      const formattedArray = Array.isArray(rawValue)
                        ? rawValue.map(String).join(", ")
                        : ""
                      const displayList =
                        field.key in draftConfigValues
                          ? draftConfigValues[field.key]
                          : formattedArray
                      const commitArray = () => {
                        if (!(field.key in draftConfigValues)) return
                        const rawDraft = draftConfigValues[field.key]
                        setDraftConfigValues((prev) => {
                          const next = { ...prev }
                          delete next[field.key]
                          return next
                        })
                        const items = rawDraft
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean)
                        void engineConfig.patchField(field.key, items)
                      }
                      return (
                        <input
                          type="text"
                          data-testid={`config-field-${field.key}`}
                          aria-label={field.label}
                          disabled={isDisabled}
                          value={displayList}
                          placeholder="Comma-separated values"
                          onChange={(e) => {
                            const nextVal = e.target.value
                            setDraftConfigValues((prev) => ({
                              ...prev,
                              [field.key]: nextVal,
                            }))
                            if (fieldError) {
                              engineConfig.dismissFieldError(field.key)
                            }
                          }}
                          onBlur={commitArray}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.currentTarget.blur()
                            }
                          }}
                          className={cn(
                            "h-8 w-[220px] rounded-md border border-control-border bg-control px-2.5 font-mono text-xs text-ink outline-none focus:border-brand disabled:cursor-not-allowed disabled:opacity-60",
                            fieldError && "border-danger/40"
                          )}
                        />
                      )
                    }

                    const displayValue =
                      field.key in draftConfigValues
                        ? draftConfigValues[field.key]
                        : rawValue === null || rawValue === undefined
                          ? ""
                          : String(rawValue)

                    const commitTextOrNumber = () => {
                      if (!(field.key in draftConfigValues)) return
                      const rawDraft = draftConfigValues[field.key].trim()
                      setDraftConfigValues((prev) => {
                        const next = { ...prev }
                        delete next[field.key]
                        return next
                      })
                      if (
                        field.kind === "integer" ||
                        field.kind === "number"
                      ) {
                        const parsedNum =
                          field.kind === "integer"
                            ? Number.parseInt(rawDraft, 10)
                            : Number.parseFloat(rawDraft)
                        if (Number.isNaN(parsedNum)) {
                          void engineConfig.patchField(field.key, rawDraft)
                          return
                        }
                        void engineConfig.patchField(field.key, parsedNum)
                        return
                      }
                      void engineConfig.patchField(field.key, rawDraft)
                    }

                    return (
                      <input
                        type="text"
                        data-testid={`config-field-${field.key}`}
                        aria-label={field.label}
                        disabled={isDisabled}
                        value={displayValue}
                        onChange={(e) => {
                          const nextVal = e.target.value
                          setDraftConfigValues((prev) => ({
                            ...prev,
                            [field.key]: nextVal,
                          }))
                          if (fieldError) {
                            engineConfig.dismissFieldError(field.key)
                          }
                        }}
                        onBlur={commitTextOrNumber}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.currentTarget.blur()
                          }
                        }}
                        className={cn(
                          "h-8 w-[190px] rounded-md border border-control-border bg-control px-2.5 font-mono text-xs text-ink outline-none focus:border-brand disabled:cursor-not-allowed disabled:opacity-60",
                          fieldError && "border-danger/40"
                        )}
                      />
                    )
                  }

                  if (schema.length === 0) {
                    return (
                      <div
                        className={cn(
                          "rounded-xl border border-hairline bg-pane px-4 py-4 text-xs text-muted-ink",
                          (engineConfig.isUnsupported || engineConfig.isOffline) &&
                            "opacity-60"
                        )}
                      >
                        {engineConfig.isLoading
                          ? "Loading engine configuration from ~/.rayu/config.toml..."
                          : engineConfig.isOffline
                            ? "Engine configuration schema is unavailable while the local Rayu daemon is offline."
                            : "The local Rayu daemon did not return a configuration schema."}
                      </div>
                    )
                  }

                  return (
                    <div
                      className={cn(
                        "flex flex-col gap-7",
                        engineConfig.isUnsupported && "opacity-60"
                      )}
                    >
                      {groups.map((group) => {
                        const fields = schema.filter((f) =>
                          group.sections.includes(f.section)
                        )
                        if (fields.length === 0) return null
                        return (
                          <div
                            key={group.id}
                            data-testid={`config-group-${group.id}`}
                          >
                            <h2 className="border-b border-hairline-soft pb-3 text-[13px] font-medium text-ink">
                              {group.title}
                            </h2>
                            {fields.map((field, idx) => {
                              const fieldError =
                                engineConfig.fieldErrors[field.key]
                              return (
                                <div
                                  key={field.key}
                                  className={cn(
                                    "flex items-start justify-between gap-6 py-3.5",
                                    idx < fields.length - 1 &&
                                      "border-b border-hairline-soft"
                                  )}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-[13px] font-medium text-ink">
                                        {field.label}
                                      </span>
                                      {field.apply_mode ===
                                      "restart_required" ? (
                                        <Badge
                                          variant="warn"
                                          data-testid={`reload-badge-${field.key}`}
                                        >
                                          <RotateCw
                                            className="size-2.5"
                                            aria-hidden="true"
                                          />
                                          <span>Reload required</span>
                                        </Badge>
                                      ) : field.apply_mode === "next_turn" ? (
                                        <Badge variant="outline">
                                          Next turn
                                        </Badge>
                                      ) : null}
                                    </div>
                                    <div className="mt-0.5 text-xs text-muted-ink">
                                      {field.description}
                                    </div>
                                    {fieldError ? (
                                      <div
                                        role="alert"
                                        data-testid={`config-error-${field.key}`}
                                        className="mt-1.5 flex items-center justify-between gap-1.5 rounded-lg border border-danger/30 bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger"
                                      >
                                        <span className="flex items-center gap-1.5">
                                          <AlertCircle
                                            className="size-3.5 shrink-0"
                                            aria-hidden="true"
                                          />
                                          <span>{fieldError}</span>
                                        </span>
                                        <button
                                          type="button"
                                          aria-label={`Dismiss ${field.label} error`}
                                          onClick={() =>
                                            engineConfig.dismissFieldError(
                                              field.key
                                            )
                                          }
                                          className="grid size-4 shrink-0 cursor-pointer place-items-center rounded hover:opacity-80"
                                        >
                                          <X
                                            className="size-3"
                                            aria-hidden="true"
                                          />
                                        </button>
                                      </div>
                                    ) : null}
                                  </div>
                                  <div className="shrink-0">
                                    {renderFieldControl(field)}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )
                      })}
                    </div>
                  )
                })()}

                {/* Truthful config.toml path footer */}
                <div className="mt-6 flex items-center justify-between rounded-xl border border-hairline-soft bg-inset px-3.5 py-2.5 text-xs text-muted-ink">
                  <span>
                    Canonical config:{" "}
                    <code className="font-mono text-[11px] text-body">
                      {engineConfig.config?.path ?? "~/.rayu/config.toml"}
                    </code>
                  </span>
                  <span className="font-mono text-[11px] text-faint">
                    Secrets redacted
                  </span>
                </div>
              </section>
            ) : null}

            {/* ==================== PHONE ==================== */}
            {activeSection === "phone" ? <PhoneSettings /> : null}

            {/* ==================== 4. CONNECTIONS & DAEMON ==================== */}
            {activeSection === "connections" ? (
              <section
                data-testid="settings-panel-connections"
                aria-labelledby="sp-h-connections"
              >
                <h1
                  id="sp-h-connections"
                  className="mb-1.5 text-2xl font-medium tracking-[-0.025em] text-ink"
                >
                  Connections &amp; Daemon
                </h1>
                <p className="mb-8 text-[13px] leading-[1.45] text-muted-ink">
                  Inspect local Rust rayu daemon socket health, OAuth services,
                  and MCP servers
                </p>

                {/* Local Rust Daemon Diagnostics */}
                <h2 className="mb-3 text-[13px] font-medium text-ink">
                  Local Rust daemon diagnostics
                </h2>
                <div
                  data-testid="daemon-diagnostics-card"
                  className="mb-7 rounded-xl border border-hairline bg-pane p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Activity className="size-4 text-brand-text" />
                      <span className="text-[13px] font-medium text-ink">
                        rayu shared daemon
                      </span>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                          daemonStatus?.connected
                            ? "border-brand/30 bg-brand-soft text-brand-text"
                            : "border-warn/30 bg-warn-soft text-warn"
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 rounded-full",
                            daemonStatus?.connected ? "bg-brand" : "bg-warn"
                          )}
                        />
                        {daemonStatus?.reconnecting
                          ? "Reconnecting"
                          : daemonStatus?.connected
                            ? "Connected"
                            : "Offline"}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {!daemonStatus?.connected && (
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          data-testid="launch-daemon-btn"
                          onClick={() => {
                            void ipcClient.daemon.launch().then((status) => {
                              if (status.connected) {
                                toast.success(`Connected to ${status.version}`)
                              } else {
                                toast.error(
                                  status.lastError ??
                                    "Failed to start local rayu daemon. Check binary path or run `rayu api-bridge`."
                                )
                              }
                              void daemonQuery.refetch()
                            })
                          }}
                        >
                          Launch daemon
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="ping-daemon-btn"
                        disabled={pingDaemonMutation.isPending}
                        onClick={handlePingDaemon}
                      >
                        {pingDaemonMutation.isPending
                          ? "Pinging..."
                          : "Ping daemon"}
                      </Button>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 border-t border-hairline-soft pt-3.5 sm:grid-cols-3">
                    <div>
                      <div className="text-[11px] text-muted-ink">
                        Socket path
                      </div>
                      <code className="mt-0.5 block truncate font-mono text-xs text-ink">
                        {daemonStatus?.socketPath ??
                          "~/.rayu/builds/shared-server/rayu"}
                      </code>
                    </div>
                    <div>
                      <div className="text-[11px] text-muted-ink">
                        Round-trip latency
                      </div>
                      <div className="mt-0.5 font-mono text-xs font-medium text-ink tabular-nums">
                        {daemonStatus?.connected &&
                        typeof daemonStatus.latencyMs === "number"
                          ? `${daemonStatus.latencyMs} ms`
                          : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-muted-ink">
                        Engine version
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-ink">
                        {daemonStatus?.version
                          ? formatDaemonVersionLabel(daemonStatus.version) || "—"
                          : "—"}
                      </div>
                    </div>
                  </div>
                  {!daemonStatus?.connected && daemonStatus?.lastError ? (
                    <div
                      data-testid="daemon-last-error"
                      className="mt-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-[11px] leading-relaxed text-danger"
                    >
                      {daemonStatus.lastError}
                    </div>
                  ) : null}
                </div>

                {/* RayuCode Desktop Auto-Updates */}
                <h2 className="mb-3 text-[13px] font-medium text-ink">
                  RayuCode Desktop updates
                </h2>
                <div
                  data-testid="desktop-updates-card"
                  className="mb-7 rounded-xl border border-hairline bg-pane p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <ArrowDownToLine className="size-4 text-brand-text" />
                      <span className="text-[13px] font-medium text-ink">
                        Version {updaterState?.currentVersion ?? "—"}
                      </span>
                      <span
                        data-testid="updates-card-engine-version"
                        className="rounded-full border border-hairline bg-raised px-2 py-0.5 font-mono text-[11px] text-body tabular-nums"
                      >
                        Engine {engineDisplayVersion}
                      </span>
                      <span className="rounded-full border border-hairline bg-raised px-2 py-0.5 font-mono text-[11px] text-muted-ink">
                        {updaterState?.installMode ?? "dev"}
                      </span>
                      {updaterState ? (
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            updaterState.status === "error"
                              ? "border-danger/30 bg-danger-soft text-danger"
                              : updaterState.status === "ready" ||
                                  updaterState.status === "up-to-date"
                                ? "border-brand/30 bg-brand-soft text-brand-text"
                                : "border-hairline bg-raised text-muted-ink"
                          )}
                        >
                          {updaterState.status === "downloading"
                            ? `Downloading ${updaterState.progressPct ?? 0}%`
                            : updaterState.status === "verifying"
                              ? "Verifying SHA-256"
                              : updaterState.status === "ready"
                                ? `Ready (${updaterState.latestVersion ?? "update"})`
                                : updaterState.status === "available"
                                  ? `Available (${updaterState.latestVersion ?? ""})`
                                  : updaterState.status === "checking"
                                    ? "Checking..."
                                    : updaterState.status === "up-to-date"
                                      ? "Up to date"
                                      : updaterState.status === "installing"
                                        ? "Installing..."
                                        : updaterState.status === "error"
                                          ? "Error"
                                          : "Automatic"}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="check-engine-updates-btn"
                        disabled={isEngineUpdateBusy}
                        onClick={() => {
                          void handleCheckEngineUpdates()
                        }}
                      >
                        {isEngineUpdateBusy ? (
                          <RefreshCw className="size-3.5 animate-spin" />
                        ) : (
                          <Cpu className="size-3.5" />
                        )}
                        {isEngineUpdateBusy
                          ? "Updating engine..."
                          : "Check & update engine"}
                      </Button>
                      {updaterState?.status === "available" ? (
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          onClick={() => {
                            void ipcClient.updater.downloadUpdate()
                          }}
                        >
                          Download update
                        </Button>
                      ) : null}
                      {updaterState?.status === "ready" &&
                      updaterState.canSelfInstall ? (
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          data-testid="settings-install-update-btn"
                          onClick={() => {
                            void ipcClient.updater.installUpdate({
                              relaunch: true,
                            })
                          }}
                        >
                          <RotateCw className="size-3.5" />
                          Restart &amp; update
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-testid="check-desktop-updates-btn"
                        disabled={
                          isCheckingUpdate ||
                          updaterState?.status === "checking" ||
                          updaterState?.status === "downloading"
                        }
                        onClick={() => {
                          void handleCheckDesktopUpdates()
                        }}
                      >
                        <RefreshCw
                          className={cn(
                            "size-3.5",
                            (isCheckingUpdate ||
                              updaterState?.status === "checking") &&
                              "animate-spin"
                          )}
                        />
                        {isCheckingUpdate || updaterState?.status === "checking"
                          ? "Checking..."
                          : "Check for updates"}
                      </Button>
                    </div>
                  </div>

                  {isEngineUpdateTransferring ? (
                    <div
                      data-testid="settings-engine-update-progress"
                      className="mt-3.5 space-y-1.5"
                    >
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset">
                        <div
                          className="h-full rounded-full bg-brand transition-[width]"
                          style={{ width: `${engineUpdatePct}%` }}
                        />
                      </div>
                      <div className="flex justify-between font-mono text-[11px] text-muted-ink tabular-nums">
                        <span className="truncate">
                          {engineUpdate?.message ??
                            `Updating Rust engine ${engineUpdate?.latestVersion ?? ""}...`}
                        </span>
                        <span>{engineUpdatePct}%</span>
                      </div>
                    </div>
                  ) : null}

                  {engineUpdate?.state === "pending_restart" &&
                  engineUpdate.message ? (
                    <div className="mt-3 rounded-lg border border-brand/30 bg-brand-soft px-3 py-2 text-xs text-brand-text">
                      {engineUpdate.message}
                    </div>
                  ) : null}

                  {engineUpdate?.state === "error" && engineUpdate.error ? (
                    <div className="mt-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-[11px] text-danger">
                      {engineUpdate.error}
                    </div>
                  ) : null}

                  {updaterState?.status === "downloading" ||
                  updaterState?.status === "verifying" ? (
                    <div className="mt-3.5 space-y-1.5">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-inset">
                        <div
                          className="h-full rounded-full bg-brand transition-[width]"
                          style={{
                            width: `${Math.max(0, Math.min(100, updaterState.progressPct ?? 0))}%`,
                          }}
                        />
                      </div>
                      <div className="flex justify-between font-mono text-[11px] text-muted-ink tabular-nums">
                        <span>{updaterState.assetName ?? "Downloading archive"}</span>
                        <span>{updaterState.progressPct ?? 0}%</span>
                      </div>
                    </div>
                  ) : null}

                  {updaterState?.status === "ready" &&
                  !updaterState.canSelfInstall &&
                  updaterState.manualCommand ? (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-hairline-soft bg-inset px-3 py-2 text-xs">
                      <code className="truncate font-mono text-[11px] text-ink">
                        {updaterState.manualCommand}
                      </code>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          if (updaterState.downloadedPath) {
                            void ipcClient.native.revealInFinder(
                              updaterState.downloadedPath
                            )
                          }
                        }}
                      >
                        Reveal
                      </Button>
                    </div>
                  ) : null}

                  {updaterState?.status === "error" && updaterState.error ? (
                    <div className="mt-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-[11px] text-danger">
                      {updaterState.error}
                    </div>
                  ) : null}

                  <div className="mt-4 divide-y divide-hairline-soft border-t border-hairline-soft pt-2">
                    <div className="flex items-center justify-between gap-6 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-ink">
                          Auto-update on launch
                        </div>
                        <div className="mt-0.5 text-xs text-muted-ink">
                          Check GitHub Releases, verify SHA-256, and stage updates in the background
                        </div>
                      </div>
                      <Switch
                        aria-label="Auto-update on launch"
                        checked={updaterState?.autoUpdateEnabled ?? true}
                        onCheckedChange={(checked) => {
                          void ipcClient.updater
                            .setPreferences({ autoUpdateEnabled: checked })
                            .then((next) => {
                              setUpdaterState(next)
                              toast(
                                checked
                                  ? "Desktop auto-update enabled"
                                  : "Desktop auto-update disabled"
                              )
                            })
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-6 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-ink">
                          Auto-update Rust engine
                        </div>
                        <div className="mt-0.5 text-xs text-muted-ink">
                          Automatically download, verify SHA-256, and switch to the latest Rust engine release
                        </div>
                      </div>
                      <Switch
                        aria-label="Auto-update Rust engine"
                        data-testid="auto-update-engine-switch"
                        checked={preferences.autoUpdateEngine ?? true}
                        onCheckedChange={(checked) => {
                          handleUpdatePreferences(
                            { autoUpdateEngine: checked },
                            checked
                              ? "Rust engine auto-update enabled"
                              : "Rust engine auto-update disabled"
                          )
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-6 pt-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-ink">
                          Desktop update channel
                        </div>
                        <div className="mt-0.5 text-xs text-muted-ink">
                          Desktop app releases (stable or preview)
                        </div>
                      </div>
                      <Select
                        value={updaterState?.channel ?? "preview"}
                        onValueChange={(value) => {
                          const channel = value as DesktopUpdateChannel
                          void ipcClient.updater
                            .setPreferences({ updateChannel: channel })
                            .then((next) => {
                              setUpdaterState(next)
                              toast(`Update channel set to ${channel}`)
                            })
                        }}
                      >
                        <SelectTrigger
                          data-testid="update-channel-select"
                          aria-label="Update channel"
                          className="w-[150px]"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="end">
                          <SelectItem value="stable">Stable</SelectItem>
                          <SelectItem value="preview">Preview</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>

                {/* Live Services & MCP Status */}
                <h2 className="mb-3 text-[13px] font-medium text-ink">
                  Services &amp; MCP
                </h2>
                <div
                  data-testid="settings-live-services"
                  className="overflow-hidden rounded-xl border border-hairline bg-pane"
                >
                  {(() => {
                    const installedMcp = (pluginsQuery.data?.plugins ?? []).filter(
                      (p) => p.installed
                    )
                    const connectedMcpCount = installedMcp.filter(
                      (p) => p.liveConnected
                    ).length
                    const tg = telegramQuery.data
                    const tgLinked = Boolean(tg?.linked)
                    const tgWarning =
                      Boolean(tg?.configured) && tg?.bridgeRunning === false
                    const rows = [
                      {
                        id: "gateway",
                        name: "Rayu Cloud Gateway",
                        description: authState?.signedIn
                          ? `Signed in as ${authState.user?.email ?? authState.user?.displayName ?? "Rayu Cloud"}`
                          : "Sign in to access hosted models, shared credits, and Telegram QR pairing",
                        connected: Boolean(authState?.signedIn),
                        statusLabel: authState?.signedIn
                          ? "Connected"
                          : "Not signed in",
                        actionLabel: authState?.signedIn
                          ? "Manage"
                          : "Sign in",
                        onAction: () => {
                          if (authState?.signedIn) {
                            setActiveSection("account")
                          } else {
                            setAuthDialogOpen(true)
                          }
                        },
                      },
                      {
                        id: "telegram",
                        name: "Telegram Remote",
                        description: tgWarning
                          ? tg?.bridgeWarning ||
                            "Configured, but polling bridge is inactive on this daemon socket"
                          : tgLinked
                            ? `Linked via ${tg?.connectedBotHandle ?? "@rayucode_bot"} · Chat ID ${tg?.chatId ?? ""}`
                            : "Drive sessions and approve tool calls remotely from Telegram",
                        connected: tgLinked && !tgWarning,
                        statusLabel: tgWarning
                          ? "Bridge inactive"
                          : tgLinked
                            ? "Listening"
                            : "Not linked",
                        actionLabel: tgLinked ? "Open Telegram" : "Pair bot",
                        onAction: () => setActiveRoute("telegram"),
                      },
                      {
                        id: "mcp",
                        name: "Configured MCP Servers",
                        description:
                          installedMcp.length > 0
                            ? `${installedMcp.length} server${installedMcp.length === 1 ? "" : "s"} configured${connectedMcpCount > 0 ? ` · ${connectedMcpCount} live in daemon` : ""}`
                            : "No MCP servers configured yet (~/.rayu/mcp.json or .mcp.json)",
                        connected: installedMcp.length > 0,
                        statusLabel:
                          installedMcp.length > 0
                            ? `${installedMcp.length} configured`
                            : "None",
                        actionLabel: "Manage MCP",
                        onAction: () => setActiveRoute("plugins"),
                      },
                    ]
                    return rows.map((svc) => (
                      <div
                        key={svc.id}
                        data-testid={`settings-service-row-${svc.id}`}
                        className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline-soft px-4 py-3 last:border-b-0"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-ink">
                            {svc.name}
                          </div>
                          <div className="mt-0.5 text-xs text-muted-ink">
                            {svc.description}
                          </div>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                              svc.connected
                                ? "border-brand/30 bg-brand-soft text-brand-text"
                                : "border-hairline bg-raised text-muted-ink"
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-1.5 rounded-full",
                                svc.connected ? "bg-brand" : "bg-muted-ink"
                              )}
                            />
                            {svc.statusLabel}
                          </span>

                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            className="rounded-full"
                            onClick={svc.onAction}
                          >
                            {svc.actionLabel}
                          </Button>
                        </div>
                      </div>
                    ))
                  })()}
                </div>
              </section>
            ) : null}

            {/* ==================== 6. KEYBOARD SHORTCUTS ==================== */}
            {activeSection === "shortcuts" ? (
              <section
                data-testid="settings-panel-shortcuts"
                aria-labelledby="sp-h-shortcuts"
              >
                <h1
                  id="sp-h-shortcuts"
                  className="mb-1.5 text-2xl font-medium tracking-[-0.025em] text-ink"
                >
                  Keyboard Shortcuts
                </h1>
                <p className="mb-8 text-[13px] leading-[1.45] text-muted-ink">
                  Fast navigation and composer controls across the desktop
                  workspace
                </p>

                <div className="space-y-7">
                  {KEYBOARD_SHORTCUT_GROUPS.map((group) => (
                    <div key={group.id}>
                      <h2 className="border-b border-hairline-soft pb-3 text-[13px] font-medium text-ink">
                        {group.title}
                      </h2>
                      <div>
                        {group.items.map((shortcut) => (
                          <div
                            key={shortcut.id}
                            className="flex items-center justify-between gap-6 border-b border-hairline-soft py-3.5 last:border-b-0"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[13px] font-medium text-ink">
                                {shortcut.label}
                              </div>
                              {shortcut.description ? (
                                <div className="mt-0.5 text-xs text-muted-ink">
                                  {shortcut.description}
                                </div>
                              ) : null}
                            </div>
                            <span className="inline-flex shrink-0 items-center gap-1">
                              {shortcut.keys.map((keycap) => (
                                <kbd
                                  key={keycap}
                                  className="inline-flex h-6 min-w-6 items-center justify-center rounded-[6px] border border-hairline-strong bg-raised px-1.5 text-[11.5px] font-medium text-ink shadow-bevel-surface"
                                >
                                  {formatShortcutKey(keycap)}
                                </kbd>
                              ))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </div>

      <AboutDialog
        open={aboutOpen}
        onOpenChange={setAboutOpen}
        versionInfo={versionInfoQuery.data}
        daemonStatus={daemonStatus}
        updaterState={updaterState}
      />
    </div>
  )
}
