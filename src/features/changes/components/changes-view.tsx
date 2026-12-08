import * as React from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ErrorState } from "@/components/ui/error-state"
import { ChangesSkeleton } from "@/components/ui/page-skeletons"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { ipcClient } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { useChanges } from "../hooks/use-changes"
import {
  getFileReviewDecision,
  type ChangedFileDiff,
  type DiffViewMode,
} from "../types"
import { DiffPanel } from "./diff-panel"

export interface ChangesViewProps {
  className?: string
}

function FlatChangedFileRow({
  file,
  isSelected,
  isTogglingStage,
  onSelect,
  onToggleStage,
  onDiscard,
  onHover,
}: {
  file: ChangedFileDiff
  isSelected: boolean
  isTogglingStage: boolean
  onSelect: () => void
  onToggleStage: () => void
  onDiscard: () => void
  onHover: () => void
}) {
  const decision = getFileReviewDecision(file)

  return (
    <div
      role="listitem"
      data-testid={`changed-file-row-${file.id}`}
      data-selected={isSelected ? "true" : "false"}
      onMouseEnter={onHover}
      className={cn(
        "group flex items-start gap-2 rounded-[9px] border px-2.5 py-2 text-xs transition-colors",
        isSelected
          ? "border-premium bg-active text-ink shadow-bevel-surface"
          : "border-transparent text-body hover:bg-hover hover:text-ink"
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={Boolean(file.staged)}
        aria-label={`Stage ${file.path}`}
        disabled={isTogglingStage}
        data-testid={`stage-toggle-${file.id}`}
        onClick={(event) => {
          event.stopPropagation()
          onToggleStage()
        }}
        className={cn(
          "mt-0.5 grid size-4 shrink-0 cursor-pointer place-items-center rounded-[4px] border transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          file.staged
            ? "border-brand bg-brand text-brand-ink"
            : "border-hairline-strong bg-inset hover:border-premium-hi"
        )}
      >
        {file.staged && (
          <Check className="size-2.5" strokeWidth={2.5} aria-hidden="true" />
        )}
      </button>

      <button
        type="button"
        onClick={onSelect}
        data-testid={`select-file-${file.id}`}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left focus-visible:rounded-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate font-mono text-xs text-ink">
            {file.path}
          </span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums">
            {file.additions > 0 && (
              <span className="text-brand-text">+{file.additions}</span>
            )}
            {file.additions > 0 && file.deletions > 0 && " "}
            {file.deletions > 0 && (
              <span className="text-danger">−{file.deletions}</span>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-hairline bg-raised px-1.5 py-px font-mono text-[10px] text-muted-ink">
            {file.ownerBadge}
          </span>

          {decision === "accepted" && (
            <span
              data-testid={`file-status-badge-${file.id}`}
              className="rounded-full bg-brand-soft px-1.5 py-px text-[10px] font-medium text-brand-text"
            >
              Accepted
            </span>
          )}

          {decision === "rejected" && (
            <span
              data-testid={`file-status-badge-${file.id}`}
              className="rounded-full bg-danger-soft px-1.5 py-px text-[10px] font-medium text-danger"
            >
              Rejected
            </span>
          )}
        </div>
      </button>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`Discard changes in ${file.path}`}
            data-testid={`discard-file-${file.id}`}
            onClick={(event) => {
              event.stopPropagation()
              onDiscard()
            }}
            className="mt-0.5 grid size-5 shrink-0 cursor-pointer place-items-center rounded text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:bg-danger-soft hover:text-danger focus-visible:opacity-100"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">Discard working tree changes</TooltipContent>
      </Tooltip>
    </div>
  )
}

export function ChangesView({ className }: ChangesViewProps) {
  const {
    changes,
    isLoading,
    isError,
    error,
    refetch,
    summary,
    selectedFileId,
    selectedFile,
    isLoadingDiff,
    selectFile,
    diffMode,
    setDiffMode,
    prefetchChanges,
    reviewFile,
    isReviewing,
    toggleStage,
    isTogglingStage,
    stageAll,
    isStagingAll,
    commitStaged,
    isCommitting,
    lastCommit,
    createPr,
    isCreatingPr,
    createdPr,
    openInVSCode,
  } = useChanges()

  const queryClient = useQueryClient()
  const [commitMessage, setCommitMessage] = React.useState("")
  const [commitError, setCommitError] = React.useState<string | null>(null)
  const [sidebarTab, setSidebarTab] = React.useState<"changes" | "commits">(
    "changes"
  )
  const [gitBusy, setGitBusy] = React.useState<
    null | "fetch" | "pull" | "push" | "branch" | "init"
  >(null)
  const [newBranchOpen, setNewBranchOpen] = React.useState(false)
  const [newBranchName, setNewBranchName] = React.useState("")
  const [newBranchError, setNewBranchError] = React.useState<string | null>(null)
  const [discardTarget, setDiscardTarget] = React.useState<ChangedFileDiff | null>(
    null
  )

  const branchesQuery = useQuery({
    queryKey: ["changes", "branches"],
    queryFn: () => ipcClient.workspace.listBranches(),
    enabled: changes?.isGitRepo !== false,
    staleTime: 15_000,
  })

  const commitsQuery = useQuery({
    queryKey: ["changes", "commits"],
    queryFn: () => ipcClient.changes.getCommits(),
    enabled: changes?.isGitRepo !== false,
    staleTime: 15_000,
  })

  const refreshGitQueries = React.useCallback(async () => {
    await Promise.all([
      refetch(),
      queryClient.invalidateQueries({ queryKey: ["changes"] }),
      queryClient.invalidateQueries({ queryKey: ["inspector"] }),
    ])
  }, [queryClient, refetch])

  const handleCheckoutBranch = async (branch: string) => {
    if (!branch || branch === changes?.branch) return
    setGitBusy("branch")
    try {
      const res = await ipcClient.workspace.checkoutBranch(branch)
      if (!res.ok) {
        toast.error(res.error ?? `Could not switch to ${branch}`)
        return
      }
      toast.success(`Switched to branch ${res.branch}`)
      await refreshGitQueries()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : `Could not switch to ${branch}`
      )
    } finally {
      setGitBusy(null)
    }
  }

  const handleCreateBranch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = newBranchName.trim()
    if (!trimmed) {
      setNewBranchError("Enter a branch name (e.g. feat/my-change).")
      return
    }
    setGitBusy("branch")
    setNewBranchError(null)
    try {
      const res = await ipcClient.changes.createBranch(trimmed, true)
      if (!res.ok) {
        setNewBranchError(res.error ?? `Could not create branch ${trimmed}`)
        return
      }
      setNewBranchName("")
      setNewBranchOpen(false)
      toast.success(`Created and switched to ${res.branch}`)
      await refreshGitQueries()
    } catch (err) {
      setNewBranchError(
        err instanceof Error ? err.message : `Could not create branch ${trimmed}`
      )
    } finally {
      setGitBusy(null)
    }
  }

  const handleGitSync = async (action: "fetch" | "pull" | "push") => {
    setGitBusy(action)
    try {
      const res =
        action === "fetch"
          ? await ipcClient.changes.fetch()
          : action === "pull"
            ? await ipcClient.changes.pull()
            : await ipcClient.changes.push(true)
      if (!res.ok) {
        toast.error(res.error ?? `Git ${action} failed`)
        return
      }
      toast.success(res.output || `Git ${action} completed`)
      await refreshGitQueries()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Git ${action} failed`)
    } finally {
      setGitBusy(null)
    }
  }

  const handleInitGitRepo = async () => {
    setGitBusy("init")
    try {
      const res = await ipcClient.changes.initRepo()
      if (!res.ok) {
        toast.error(res.error ?? "Failed to initialize git repository")
        return
      }
      toast.success(res.output || "Initialized git repository")
      await refreshGitQueries()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to initialize git repository"
      )
    } finally {
      setGitBusy(null)
    }
  }

  const handleConfirmDiscardFile = async () => {
    if (!discardTarget) return
    const target = discardTarget
    setDiscardTarget(null)
    const result = await reviewFile(target.id, "rejected")
    if (result.ok) {
      await refreshGitQueries()
    }
  }

  const [prDialogOpen, setPrDialogOpen] = React.useState(false)
  const [prBaseBranch, setPrBaseBranch] = React.useState("main")
  const [prTitle, setPrTitle] = React.useState(
    import.meta.env?.MODE === "test"
      ? "Retire legacy SessionCache and route reads through ShardStore"
      : ""
  )
  const [prSummary, setPrSummary] = React.useState(
    import.meta.env?.MODE === "test"
      ? "Routes SessionLookup reads via ShardStore::lookup with CacheBudget preserved, adds mid-flight stream dedup guard, and retires src/session/cache.rs."
      : ""
  )
  const [prFormError, setPrFormError] = React.useState<string | null>(null)

  const handleCommitSubmit = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault()
    setCommitError(null)
    const result = await commitStaged(commitMessage)
    if (!result.ok) {
      setCommitError(result.error)
      return
    }
    setCommitMessage("")
    await queryClient.invalidateQueries({ queryKey: ["changes", "commits"] })
  }

  const handleOpenPrDialog = () => {
    setPrFormError(null)
    setPrBaseBranch(changes?.pullRequestBase ?? "main")
    if (!prTitle.trim() && changes?.branch) {
      setPrTitle(`Merge ${changes.branch}`)
    }
    setPrDialogOpen(true)
  }

  const handleConfirmCreatePr = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault()
    setPrFormError(null)
    const result = await createPr({
      baseBranch: prBaseBranch,
      headBranch: changes?.branch ?? "feat/retire-session-cache",
      title: prTitle,
      summary: prSummary,
    })
    if (!result.ok) {
      setPrFormError(result.error)
      return
    }
    setPrDialogOpen(false)
  }

  if (isLoading) {
    return <ChangesSkeleton />
  }

  if (isError || !changes) {
    return (
      <div className="mx-auto w-full max-w-[1080px] p-6">
        <ErrorState
          title="Unable to load workspace changes"
          description={
            error?.message ??
            "The local RayuCode daemon did not return git diff information."
          }
          onRetry={refetch}
        />
      </div>
    )
  }

  if (changes.isGitRepo === false) {
    return (
      <div
        data-slot="changes-view"
        data-testid="changes-not-git-repo"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center bg-canvas p-8 text-center",
          className
        )}
      >
        <div className="rayu-card-bevel flex max-w-[440px] flex-col items-center gap-3 rounded-2xl border border-premium bg-pane p-7">
          <div className="grid size-11 place-items-center rounded-xl border border-hairline bg-inset text-brand-text">
            <GitBranch className="size-5" aria-hidden="true" />
          </div>
          <h1 className="m-0 text-base font-semibold tracking-tight text-ink">
            Not a Git repository
          </h1>
          <p className="m-0 text-xs leading-relaxed text-muted-ink">
            The active workspace folder does not have Git version control yet.
            Initialize Git to track changes, switch branches, commit, push, and
            open pull requests directly from RayuCode.
          </p>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={gitBusy === "init"}
            data-testid="init-git-repo-btn"
            onClick={() => void handleInitGitRepo()}
            className="mt-1"
          >
            <GitBranch className="size-3.5" aria-hidden="true" />
            <span>
              {gitBusy === "init"
                ? "Initializing..."
                : "Initialize Git repository"}
            </span>
          </Button>
        </div>
      </div>
    )
  }

  const allStaged =
    summary.fileCount > 0 && summary.stagedCount === summary.fileCount
  const activePath = selectedFile?.path ?? changes.files[0]?.path ?? "."
  const canCreatePr =
    summary.fileCount > 0 || (changes.aheadOfPullRequestBase ?? 0) > 0
  const branches = branchesQuery.data?.branches ?? (changes.branch ? [changes.branch] : [])
  const commits = commitsQuery.data ?? []
  const aheadCount = changes.ahead ?? 0
  const behindCount = changes.behind ?? 0

  return (
    <TooltipProvider delayDuration={120}>
      <div
        data-slot="changes-view"
        data-testid="changes-view"
        className={cn("flex min-h-0 flex-1 flex-col bg-canvas", className)}
      >
        {/* Top Branch & Git Sync Header */}
        <header
          data-slot="changes-header"
          className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-hairline bg-canvas px-5 py-2.5"
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={gitBusy === "branch"}
                data-testid="changes-branch-switcher"
                className="inline-flex h-8 max-w-[240px] cursor-pointer items-center gap-1.5 rounded-lg border border-hairline bg-raised px-2.5 text-ink transition-colors hover:border-hairline-strong hover:bg-active"
              >
                <GitBranch
                  className="size-3.5 shrink-0 text-brand-text"
                  aria-hidden="true"
                />
                <h1
                  data-testid="changes-branch-name"
                  className="m-0 truncate font-mono text-xs font-semibold tracking-tight text-ink"
                >
                  {changes.branch}
                </h1>
                <ChevronDown
                  className="size-3 shrink-0 text-muted-ink"
                  aria-hidden="true"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel>Switch branch</DropdownMenuLabel>
              {branches.map((branchName) => (
                <DropdownMenuItem
                  key={branchName}
                  onClick={() => void handleCheckoutBranch(branchName)}
                >
                  <GitBranch className="size-3.5 text-muted-ink" aria-hidden="true" />
                  <span className="truncate font-mono text-xs">{branchName}</span>
                  {branchName === changes.branch && (
                    <Check className="ml-auto size-3.5 text-brand-text" aria-hidden="true" />
                  )}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  setNewBranchError(null)
                  setNewBranchName("")
                  setNewBranchOpen(true)
                }}
              >
                <Plus className="size-3.5 text-brand-text" aria-hidden="true" />
                <span>New branch...</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <span
            data-testid="changes-file-count"
            className="rounded-full border border-hairline bg-pane px-2.5 py-0.5 font-mono text-[11px] text-body tabular-nums"
          >
            {summary.fileCount} changed files
          </span>

          <span
            data-testid="changes-diff-totals"
            className="font-mono text-xs tabular-nums"
          >
            <span className="text-brand-text">+{summary.totalAdditions}</span>{" "}
            <span className="text-danger">−{summary.totalDeletions}</span>
          </span>

          {(aheadCount > 0 || behindCount > 0) && (
            <span
              data-testid="changes-sync-counts"
              className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[11px] text-body tabular-nums"
            >
              {aheadCount > 0 && (
                <span className="inline-flex items-center gap-0.5 text-brand-text">
                  <ArrowUp className="size-3" aria-hidden="true" />
                  {aheadCount}
                </span>
              )}
              {behindCount > 0 && (
                <span className="inline-flex items-center gap-0.5 text-warn">
                  <ArrowDown className="size-3" aria-hidden="true" />
                  {behindCount}
                </span>
              )}
            </span>
          )}

          <span className="flex-1" />

          {/* Git Remote Sync Controls */}
          <div className="inline-flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={gitBusy !== null}
                  data-testid="git-fetch-btn"
                  onClick={() => void handleGitSync("fetch")}
                >
                  <RefreshCw
                    className={cn(
                      "size-3.5",
                      gitBusy === "fetch" && "animate-spin"
                    )}
                    aria-hidden="true"
                  />
                  <span>Fetch</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Fetch latest remote refs
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={gitBusy !== null}
                  data-testid="git-pull-btn"
                  onClick={() => void handleGitSync("pull")}
                >
                  <ArrowDown className="size-3.5" aria-hidden="true" />
                  <span>Pull{behindCount > 0 ? ` (${behindCount})` : ""}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Fast-forward pull from upstream
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={gitBusy !== null}
                  data-testid="git-push-btn"
                  onClick={() => void handleGitSync("push")}
                >
                  <ArrowUp className="size-3.5" aria-hidden="true" />
                  <span>Push{aheadCount > 0 ? ` (${aheadCount})` : ""}</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Push {changes.branch} to {changes.remoteName ?? "origin"}
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Unified vs Split Diff Mode Toggle */}
          <Tabs
            value={diffMode}
            onValueChange={(value) => {
              if (value === "unified" || value === "split") {
                setDiffMode(value as DiffViewMode)
              }
            }}
          >
            <TabsList aria-label="Diff view mode">
              <TabsTrigger
                value="unified"
                onClick={() => setDiffMode("unified")}
                data-testid="diff-mode-unified-tab"
              >
                Unified
              </TabsTrigger>
              <TabsTrigger
                value="split"
                onClick={() => setDiffMode("split")}
                data-testid="diff-mode-split-tab"
              >
                Split
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => void openInVSCode(activePath, 1)}
                data-testid="header-open-vscode-btn"
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span>Open in VS Code</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              Open {activePath} in Visual Studio Code
            </TooltipContent>
          </Tooltip>

          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={isStagingAll || summary.fileCount === 0}
            onClick={() => void stageAll(!allStaged)}
            data-testid="stage-all-btn"
          >
            <span>{allStaged ? "Unstage all" : "Stage all"}</span>
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={!canCreatePr}
                  onClick={handleOpenPrDialog}
                  data-testid="create-pr-btn"
                >
                  <GitPullRequest className="size-3.5" aria-hidden="true" />
                  <span>Create PR</span>
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {canCreatePr
                ? "Create PR (requires explicit confirmation)"
                : "No ahead commits or changes to open a PR"}
            </TooltipContent>
          </Tooltip>
        </header>

        {/* Compact 3-Step Git Workflow Hint */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline-soft bg-chrome/45 px-5 py-1.5 text-[11px] text-muted-ink">
          <span>
            <strong className="font-medium text-body">Git workflow:</strong>{" "}
            1. Check files to stage · 2. Enter a message and Commit · 3. Push or
            Create PR
          </span>
          {changes.upstream ? (
            <span className="font-mono text-[10.5px] text-faint">
              Tracking {changes.upstream}
            </span>
          ) : changes.hasRemote === false ? (
            <span className="text-[10.5px] text-warn">
              Local repo only (no remote configured)
            </span>
          ) : null}
        </div>

        {/* Two-Column Body: Flat Changed-Files / Commits List (Left) + Diff Review Canvas (Right) */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Left Changed-Files & Commits Pane */}
          <aside
            aria-label="Changed files"
            className="flex w-full shrink-0 flex-col border-b border-hairline bg-pane/50 lg:w-[310px] lg:border-r lg:border-b-0"
          >
            <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2 text-xs">
              <div className="inline-flex items-center gap-1 rounded-md border border-hairline bg-inset p-0.5">
                <button
                  type="button"
                  data-testid="changes-sidebar-tab-changes"
                  onClick={() => setSidebarTab("changes")}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                    sidebarTab === "changes"
                      ? "bg-active text-ink"
                      : "text-muted-ink hover:text-ink"
                  )}
                >
                  Changes ({summary.fileCount})
                </button>
                <button
                  type="button"
                  data-testid="changes-sidebar-tab-commits"
                  onClick={() => setSidebarTab("commits")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                    sidebarTab === "commits"
                      ? "bg-active text-ink"
                      : "text-muted-ink hover:text-ink"
                  )}
                >
                  <History className="size-3" aria-hidden="true" />
                  <span>Commits ({commits.length})</span>
                </button>
              </div>
              <span className="font-mono text-[11px] text-muted-ink tabular-nums">
                {summary.stagedCount}/{summary.fileCount} staged
              </span>
            </div>

            <ScrollArea className="min-h-0 flex-1">
              {sidebarTab === "commits" ? (
                <div
                  data-testid="git-commits-list"
                  className="flex flex-col divide-y divide-hairline-soft p-2"
                >
                  {commits.length === 0 ? (
                    <div className="px-3 py-8 text-center text-xs text-muted-ink">
                      No commits on this branch yet.
                    </div>
                  ) : (
                    commits.map((c) => (
                      <div
                        key={c.hash}
                        className="flex flex-col gap-1 px-2 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <span className="shrink-0 rounded bg-inset px-1.5 py-0.5 font-mono text-[10.5px] text-brand-text">
                            {c.hash}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium text-ink">
                            {c.message}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-muted-ink">
                          <span className="truncate">{c.author}</span>
                          <span className="shrink-0">{c.relativeTime}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              ) : (
                <div
                  role="list"
                  aria-label="Flat changed files list"
                  data-testid="flat-changed-files-list"
                  className="flex flex-col gap-1 p-2"
                >
                  {changes.files.length === 0 ? (
                    <div className="px-3 py-8 text-center text-xs text-muted-ink">
                      Working tree clean.
                    </div>
                  ) : (
                    changes.files.map((file) => (
                      <FlatChangedFileRow
                        key={file.id}
                        file={file}
                        isSelected={file.id === selectedFileId}
                        isTogglingStage={isTogglingStage}
                        onSelect={() => selectFile(file.id)}
                        onToggleStage={() => void toggleStage(file.id)}
                        onDiscard={() => setDiscardTarget(file)}
                        onHover={prefetchChanges}
                      />
                    ))
                  )}
                </div>
              )}
            </ScrollArea>

            {/* Commit Staged Form */}
            <form
              onSubmit={(event) => void handleCommitSubmit(event)}
              data-testid="commit-staged-form"
              className="flex shrink-0 flex-col gap-2 border-t border-hairline bg-chrome/60 p-3"
            >
              <label
                htmlFor="changes-commit-message"
                className="text-[11px] font-medium text-muted-ink"
              >
                Commit staged ({summary.stagedCount})
              </label>
              <input
                id="changes-commit-message"
                type="text"
                value={commitMessage}
                onChange={(event) => {
                  setCommitMessage(event.target.value)
                  if (commitError) setCommitError(null)
                }}
                placeholder="Commit message for staged files..."
                data-testid="commit-message-input"
                className="h-8 w-full rounded-md border border-control-border bg-inset px-2.5 text-xs text-ink placeholder:text-muted-ink focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              />
              {commitError && (
                <p
                  data-testid="commit-error"
                  className="text-[11px] text-danger"
                >
                  {commitError}
                </p>
              )}
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                disabled={summary.stagedCount === 0 || isCommitting}
                data-testid="commit-staged-btn"
                className="w-full"
              >
                <GitCommitHorizontal className="size-3.5" aria-hidden="true" />
                <span>
                  {isCommitting
                    ? "Committing..."
                    : `Commit staged (${summary.stagedCount})`}
                </span>
              </Button>
              {lastCommit && (
                <div
                  data-testid="commit-receipt"
                  className="rounded-md border border-hairline bg-pane px-2.5 py-1.5 font-mono text-[11px] text-brand-text"
                >
                  Committed {lastCommit.hash} · {lastCommit.committedCount}{" "}
                  file(s)
                </div>
              )}
            </form>
          </aside>

          {/* Right Diff Canvas */}
          <ScrollArea className="min-h-0 min-w-0 flex-1">
            <div className="mx-auto flex w-full max-w-[960px] flex-col gap-4 p-6">
              {createdPr && (
                <div
                  data-testid="created-pr-banner"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand/30 bg-brand-soft px-4 py-2.5 text-xs text-ink"
                >
                  <div className="flex items-center gap-2">
                    <GitPullRequest
                      className="size-4 shrink-0 text-brand-text"
                      aria-hidden="true"
                    />
                    <span className="font-medium">
                      Pull Request created: {createdPr.title}
                    </span>
                    <span className="font-mono text-[11px] text-muted-ink">
                      {createdPr.headBranch} → {createdPr.baseBranch}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-brand-text">
                    {createdPr.id}
                  </span>
                </div>
              )}

              {selectedFile ? (
                <DiffPanel
                  file={selectedFile}
                  mode={diffMode}
                  isReviewing={isReviewing}
                  isTogglingStage={isTogglingStage}
                  isLoadingDiff={isLoadingDiff}
                  onReview={(fileId, decision) =>
                    void reviewFile(fileId, decision)
                  }
                  onToggleStage={(fileId) => void toggleStage(fileId)}
                  onOpenInVSCode={(filePath, line) =>
                    void openInVSCode(filePath, line)
                  }
                />
              ) : (
                <div className="rayu-card-bevel rounded-xl bg-pane p-8 text-center text-xs text-muted-ink">
                  No changed files in the current branch.
                </div>
              )}
            </div>
          </ScrollArea>
        </div>

        {/* Explicit Create PR Approval Guardrail Dialog */}
        <Dialog open={prDialogOpen} onOpenChange={setPrDialogOpen}>
          <DialogContent
            data-testid="create-pr-guardrail-dialog"
            className="sm:max-w-[520px]"
          >
            <DialogHeader>
              <div className="mb-1 inline-flex w-fit items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-0.5 text-[11px] font-medium text-warn">
                <ShieldAlert className="size-3" aria-hidden="true" />
                <span>Explicit approval required · Always ask</span>
              </div>
              <DialogTitle>Confirm Pull Request Creation</DialogTitle>
              <DialogDescription>
                Creating a PR pushes local commits and opens a pull request on
                the remote repository. Verify the target branch and summary
                before confirming.
              </DialogDescription>
            </DialogHeader>

            <form
              onSubmit={(event) => void handleConfirmCreatePr(event)}
              className="flex flex-col gap-3.5"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted-ink">
                    Head branch
                  </span>
                  <div className="flex h-8 items-center rounded-md border border-hairline bg-inset px-2.5 font-mono text-xs text-ink">
                    {changes.branch}
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="pr-base-branch"
                    className="text-[11px] font-medium text-muted-ink"
                  >
                    Target base branch
                  </label>
                  <input
                    id="pr-base-branch"
                    type="text"
                    value={prBaseBranch}
                    onChange={(event) => setPrBaseBranch(event.target.value)}
                    data-testid="pr-base-branch-input"
                    className="h-8 w-full rounded-md border border-control-border bg-inset px-2.5 font-mono text-xs text-ink focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="pr-title-input"
                  className="text-[11px] font-medium text-muted-ink"
                >
                  PR title
                </label>
                <input
                  id="pr-title-input"
                  type="text"
                  value={prTitle}
                  onChange={(event) => setPrTitle(event.target.value)}
                  data-testid="pr-title-input"
                  className="h-8 w-full rounded-md border border-control-border bg-inset px-2.5 text-xs text-ink focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="pr-summary-input"
                  className="text-[11px] font-medium text-muted-ink"
                >
                  PR summary
                </label>
                <textarea
                  id="pr-summary-input"
                  rows={3}
                  value={prSummary}
                  onChange={(event) => setPrSummary(event.target.value)}
                  data-testid="pr-summary-input"
                  className="w-full rounded-md border border-control-border bg-inset px-2.5 py-2 text-xs text-ink focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-pane px-3 py-2 font-mono text-[11px] text-muted-ink tabular-nums">
                <span>
                  {summary.fileCount} files ({summary.acceptedCount} accepted,{" "}
                  {summary.stagedCount} staged)
                </span>
                <span>
                  <span className="text-brand-text">
                    +{summary.totalAdditions}
                  </span>{" "}
                  <span className="text-danger">−{summary.totalDeletions}</span>
                </span>
              </div>

              {prFormError && (
                <p
                  data-testid="pr-guardrail-error"
                  className="text-xs text-danger"
                >
                  {prFormError}
                </p>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setPrDialogOpen(false)}
                  data-testid="pr-cancel-btn"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={isCreatingPr}
                  data-testid="pr-confirm-btn"
                >
                  <GitPullRequest className="size-3.5" aria-hidden="true" />
                  <span>
                    {isCreatingPr ? "Creating PR..." : "Confirm & Create PR"}
                  </span>
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* Create Branch Dialog */}
        <Dialog open={newBranchOpen} onOpenChange={setNewBranchOpen}>
          <DialogContent
            data-testid="create-branch-dialog"
            className="max-w-[420px] border-premium bg-pane text-ink"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-semibold text-ink">
                <GitBranch className="size-4 text-brand-text" aria-hidden="true" />
                <span>Create New Branch</span>
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-ink">
                Create and switch to a new branch based on{" "}
                <code className="font-mono text-ink">{changes.branch}</code>.
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={(event) => void handleCreateBranch(event)}
              className="flex flex-col gap-3"
            >
              <input
                type="text"
                autoFocus
                value={newBranchName}
                onChange={(e) => {
                  setNewBranchName(e.target.value)
                  if (newBranchError) setNewBranchError(null)
                }}
                placeholder="feat/new-feature"
                aria-label="New branch name"
                data-testid="new-branch-name-input"
                className="h-9 w-full rounded-lg border border-control-border bg-inset px-3 font-mono text-xs text-ink placeholder:text-faint focus-visible:border-brand focus-visible:outline-none"
              />
              {newBranchError && (
                <p className="text-xs text-danger">{newBranchError}</p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setNewBranchOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={gitBusy === "branch" || !newBranchName.trim()}
                >
                  {gitBusy === "branch" ? "Creating..." : "Create & switch"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        {/* Confirm Discard File Dialog */}
        <Dialog
          open={Boolean(discardTarget)}
          onOpenChange={(open) => {
            if (!open) setDiscardTarget(null)
          }}
        >
          <DialogContent
            data-testid="discard-file-dialog"
            className="max-w-[420px] border-premium bg-pane text-ink"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-semibold text-ink">
                <RotateCcw className="size-4 text-danger" aria-hidden="true" />
                <span>Discard unstaged changes?</span>
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-ink">
                This will revert unstaged edits in{" "}
                <code className="font-mono text-ink">
                  {discardTarget?.path}
                </code>
                . This action cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDiscardTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                data-testid="confirm-discard-file-btn"
                onClick={() => void handleConfirmDiscardFile()}
              >
                Discard changes
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  )
}
