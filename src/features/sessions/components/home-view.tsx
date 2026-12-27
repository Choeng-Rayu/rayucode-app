import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import { LogIn } from "lucide-react"
import { toast } from "sonner"

import { RayuProcessingMark } from "@/components/ui/rayu-processing-mark"
import { useAppStore } from "@/lib/app-store"
import { getAuthSession } from "@/lib/auth-placeholder"
import {
  goesOnInBackground,
  keepProjectOfNewChat,
  showStartedChat,
  useChatTabs,
  useNewChatText,
} from "@/lib/chat-tabs-store"
import { formatDurationSeconds } from "@/lib/harness-adapter"
import { ipcClient } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { useCreateSession } from "../hooks/use-sessions"
import type {
  ComposerSubmitPayload,
  PromptImageAttachment,
  SessionSummary,
} from "../types"
import {
  applyStagedSubagentDraft,
  getHomeSubagentTargetKey,
} from "../subagent-draft"
import { SessionComposer } from "./composer"

export interface HomeViewProps {
  userName?: string
  onSelectSession?: (sessionId: string) => void
  onSessionCreated?: (session: SessionSummary) => void
  className?: string
}

function resolveDisplayName(
  explicitName?: string,
  cloudDisplayName?: string | null,
  cloudEmail?: string | null
): string | null {
  if (explicitName && explicitName.trim().length > 0) {
    return explicitName.trim()
  }
  const source =
    cloudDisplayName?.trim() ||
    (cloudEmail?.includes("@") ? cloudEmail.split("@")[0] : "") ||
    getAuthSession().name
  const parts = source.trim().split(/\s+/).filter(Boolean)
  const last = parts[parts.length - 1]
  if (!last) return null
  return last.charAt(0).toUpperCase() + last.slice(1)
}

/** Each tab with a new chat has a view of its own, so a message on its way stays in its tab. */
export function HomeView(props: HomeViewProps) {
  const tabId = useChatTabs((s) => s.activeId)
  return <NewChatView key={tabId} {...props} />
}

function NewChatView({ userName, onSessionCreated, className }: HomeViewProps) {
  const authState = useAppStore((s) => s.authState)
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen)
  const displayName = resolveDisplayName(
    userName,
    authState?.signedIn ? authState.user?.displayName : null,
    authState?.signedIn ? authState.user?.email : null
  )
  const showCloudSignIn = !authState?.signedIn && !userName
  const [composerValue, setComposerValue] = useNewChatText()
  const [pendingSubmit, setPendingSubmit] = React.useState<{
    prompt: string
    images?: PromptImageAttachment[]
    startedAtMs: number
  } | null>(null)
  const [pendingElapsedSec, setPendingElapsedSec] = React.useState(0)
  const submitAttemptRef = React.useRef(0)
  const createdSessionForRetryRef = React.useRef<{
    key: string
    session: SessionSummary
  } | null>(null)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const queryClient = useQueryClient()

  const createSessionMutation = useCreateSession()

  React.useEffect(() => {
    if (!pendingSubmit) return
    const timer = setInterval(() => {
      setPendingElapsedSec(
        Math.max(1, Math.floor((Date.now() - pendingSubmit.startedAtMs) / 1000))
      )
    }, 1000)
    return () => clearInterval(timer)
  }, [pendingSubmit])

  const handleStopPending = React.useCallback(() => {
    submitAttemptRef.current += 1
    if (pendingSubmit) {
      setComposerValue(pendingSubmit.prompt)
    }
    setPendingSubmit(null)
    setPendingElapsedSec(0)
  }, [pendingSubmit, setComposerValue])

  const handleSubmit = React.useCallback(
    async (payload: ComposerSubmitPayload): Promise<boolean> => {
      const attemptId = ++submitAttemptRef.current
      const submitStartedAtMs = Date.now()
      setPendingSubmit({
        prompt: payload.prompt,
        images: payload.images,
        startedAtMs: submitStartedAtMs,
      })
      setPendingElapsedSec(1)
      setComposerValue("")

      const sessionTitlePrompt =
        payload.prompt ||
        (payload.images?.length
          ? `Image: ${payload.images[0]?.name ?? "attachment"}`
          : "")

      const storeState = useAppStore.getState()
      const tabId = useChatTabs.getState().activeId
      const draftTargetKey = getHomeSubagentTargetKey(storeState)
      const isCurrentDraft = () => {
        if (submitAttemptRef.current !== attemptId) return false
        if (goesOnInBackground(tabId)) return true
        if (getHomeSubagentTargetKey(useAppStore.getState()) === draftTargetKey) return true
        setPendingSubmit(null)
        return false
      }
      const restoreDraftAfterFailure = (message: string) => {
        if (!isCurrentDraft()) return
        setPendingSubmit(null)
        setPendingElapsedSec(0)
        setComposerValue(payload.prompt)
        toast.error(message)
      }

      let session =
        createdSessionForRetryRef.current?.key === draftTargetKey
          ? createdSessionForRetryRef.current.session
          : null

      if (!session) {
        try {
          const result = await createSessionMutation.mutateAsync({
            prompt: sessionTitlePrompt,
            project: payload.project,
            workingDir:
              storeState.activeDraft?.workingDir ??
              storeState.activeWorkspacePath ??
              undefined,
            checkout: payload.checkout,
            modelId: payload.modelId,
            modelLabel: payload.modelLabel,
            effort: payload.effort,
            permissionMode: payload.permissionMode,
          })
          if (!isCurrentDraft()) return false
          if (!result.ok) {
            restoreDraftAfterFailure(result.error)
            return false
          }
          session = result.data
          createdSessionForRetryRef.current = {
            key: draftTargetKey,
            session: result.data,
          }
        } catch (error) {
          if (submitAttemptRef.current === attemptId) {
            restoreDraftAfterFailure(
              error instanceof Error
                ? error.message
                : "Failed to create session in Rayu daemon"
            )
          }
          return false
        }
      }

      void queryClient.invalidateQueries({ queryKey: ["sessions"] })
      void queryClient.invalidateQueries({ queryKey: ["models"] })

      // Sync the chosen Local Permissions mode to the Rust core before the first turn runs
      try {
        const permRes = await ipcClient.harness.setPermissionMode(
          session.id,
          payload.permissionMode
        )
        if (!permRes.ok) {
          restoreDraftAfterFailure(permRes.error ?? "RayuCode core rejected the permission mode")
          return false
        }
      } catch (error: unknown) {
        restoreDraftAfterFailure(error instanceof Error ? error.message : "Failed to set permission mode for the new session")
        return false
      }
      if (!isCurrentDraft()) return false

      // Apply the staged draft rule before the first turn can be dispatched.
      const stagedApply = await applyStagedSubagentDraft(
        { sessionId: session.id, targetKey: draftTargetKey },
        queryClient
      )
      if (!isCurrentDraft()) return false
      if (!stagedApply.ok) {
        restoreDraftAfterFailure(stagedApply.error)
        return false
      }

      setPendingSubmit(null)
      setPendingElapsedSec(0)
      createdSessionForRetryRef.current = null
      ipcClient.harness.stagePromptEffort(session.id, payload.effort)
      useAppStore.getState().setPendingStreamPrompt({
        sessionId: session.id,
        prompt: payload.prompt,
        images: payload.images,
        modelId: payload.modelId,
        modelLabel: payload.modelLabel,
        effort: payload.effort,
        startedAtMs: submitStartedAtMs,
      })
      showStartedChat(tabId, { sessionId: session.id, title: session.title })
      onSessionCreated?.(session)
      return true
    },
    [createSessionMutation, onSessionCreated, queryClient, setComposerValue]
  )

  return (
    <div
      data-testid="home-view"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {pendingSubmit ? (
        <>
          <div
            role="presentation"
            aria-hidden="true"
            className="h-[1.5px] shrink-0 animate-pulse bg-brand"
          />
          <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-5 overflow-y-auto px-6 pt-8 pb-6">
            <div className="flex max-w-[82%] flex-col items-end gap-1.5 self-end">
              {pendingSubmit.images && pendingSubmit.images.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-2">
                  {pendingSubmit.images.map((img, idx) => (
                    <img
                      key={`${img.name}_${idx}`}
                      src={img.dataUrl}
                      alt={img.name}
                      className="h-24 max-w-[180px] rounded-xl border border-hairline bg-inset object-cover shadow-bevel-surface"
                    />
                  ))}
                </div>
              ) : null}
              {pendingSubmit.prompt.trim().length > 0 ? (
                <div
                  data-testid="home-optimistic-prompt"
                  className="max-w-full rounded-2xl bg-active/85 px-4 py-2.5 text-[14.5px] leading-[1.6] text-ink whitespace-pre-wrap"
                >
                  {pendingSubmit.prompt}
                </div>
              ) : null}
            </div>

            <div
              data-testid="home-starting-indicator"
              className="flex flex-col gap-1.5"
            >
              <div className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-ink">
                <RayuProcessingMark animated className="size-[17px]" />
                <span className="tabular-nums">
                  {`Working · ${formatDurationSeconds(pendingElapsedSec)}`}
                </span>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-10 text-center">
          <img
            src="./rayu-fox.png"
            alt="Rayu Code"
            className="h-[74px] w-auto object-contain select-none"
          />

          <h1 className="m-0 text-2xl font-medium tracking-[-0.025em] text-ink">
            {displayName ? `Good to see you, ${displayName}.` : "Good to see you."}{" "}
            What&apos;s{" "}
            <em className="font-serif text-[1.08em] font-normal tracking-[-0.005em] text-brand-text italic">
              next?
            </em>
          </h1>

          {showCloudSignIn && (
            <button
              type="button"
              data-testid="home-cloud-signin-btn"
              onClick={() => setAuthDialogOpen(true)}
              className="mt-1 inline-flex cursor-pointer items-center gap-2 rounded-full border border-premium bg-raised px-3.5 py-1.5 text-xs font-medium text-ink shadow-bevel-surface transition-colors hover:border-brand hover:text-brand-text"
            >
              <LogIn className="size-3.5 text-brand-text" aria-hidden="true" />
              <span>Sign in to Rayu Cloud</span>
            </button>
          )}
        </div>
      )}

      {/* Floating 732px Composer in Home Mode (shows Project & Checkout top tray) */}
      <SessionComposer
        mode="home"
        value={composerValue}
        onValueChange={setComposerValue}
        inputRef={textareaRef}
        onProjectChange={keepProjectOfNewChat}
        onSubmit={handleSubmit}
        onStop={handleStopPending}
        isSubmitting={Boolean(pendingSubmit) || createSessionMutation.isPending}
      />
    </div>
  )
}
