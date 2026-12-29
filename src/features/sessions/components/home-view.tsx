import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import { LogIn } from "lucide-react"
import { toast } from "sonner"

import {
  ChatStream,
  makeStartingTurn,
  traceKeys,
} from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import { getAuthSession } from "@/lib/auth-placeholder"
import {
  goesOnInBackground,
  keepProjectOfNewChat,
  showStartedChat,
  useChatTabs,
  useNewChatText,
} from "@/lib/chat-tabs-store"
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
import { SessionComposer, type SessionComposerProps } from "./composer"

export interface HomeViewProps {
  workspace?: {
    sessionId: string | null
    composer: SessionComposerProps
  }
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

/** A draft and the chat it becomes share a tab, stream and composer. */
export function HomeView(props: HomeViewProps) {
  const tabId = useChatTabs((s) => s.activeId)
  return <ChatTabView key={tabId} {...props} />
}

function ChatTabView({ workspace, userName, onSessionCreated, className }: HomeViewProps) {
  const isHome = !workspace
  const authState = useAppStore((s) => isHome ? s.authState : null)
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen)
  const displayName = isHome && resolveDisplayName(
    userName,
    authState?.signedIn ? authState.user?.displayName : null,
    authState?.signedIn ? authState.user?.email : null
  )
  const showCloudSignIn = !authState?.signedIn && !userName
  const [composerValue, setComposerValue] = useNewChatText()
  const [pendingSubmit, setPendingSubmit] = React.useState<{
    turnId: string
    prompt: string
    images?: PromptImageAttachment[]
    startedAtMs: number
  } | null>(null)
  const submitAttemptRef = React.useRef(0)
  const createdSessionForRetryRef = React.useRef<{
    key: string
    session: SessionSummary
  } | null>(null)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const queryClient = useQueryClient()

  const createSessionMutation = useCreateSession()

  React.useEffect(() => {
    if (isHome) ipcClient.harness.prepare()
  }, [isHome])

  const handleStopPending = React.useCallback(() => {
    submitAttemptRef.current += 1
    setPendingSubmit(null)
  }, [])

  const handleSubmit = React.useCallback(
    async (payload: ComposerSubmitPayload): Promise<boolean> => {
      const attemptId = ++submitAttemptRef.current
      const submitStartedAtMs = Date.now()
      const turnId = `live_turn_${crypto.randomUUID()}`
      setPendingSubmit({
        turnId,
        prompt: payload.prompt,
        images: payload.images,
        startedAtMs: submitStartedAtMs,
      })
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
          // The session was just created. Don't race an empty history read against its first send.
          queryClient.setQueryData(traceKeys.turns(session.id), (existing) => existing ?? [])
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
      createdSessionForRetryRef.current = null
      ipcClient.harness.stagePromptEffort(session.id, payload.effort)
      useAppStore.getState().setPendingStreamPrompt({
        turnId,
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
    [createSessionMutation, onSessionCreated, queryClient]
  )

  const startingTurns = React.useMemo(
    () => pendingSubmit ? [makeStartingTurn({ sessionId: "", ...pendingSubmit })] : undefined,
    [pendingSubmit]
  )

  return (
    <div
      data-testid={isHome ? "home-view" : undefined}
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {workspace || startingTurns ? (
        <ChatStream
          sessionId={workspace ? workspace.sessionId : ""}
          turns={isHome ? startingTurns : undefined}
        />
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

      {workspace ? (
        <SessionComposer {...workspace.composer} mode="workspace" />
      ) : (
        <SessionComposer
          mode="home"
          value={composerValue}
          onValueChange={setComposerValue}
          inputRef={textareaRef}
          onProjectChange={keepProjectOfNewChat}
          onSubmit={handleSubmit}
          onStop={handleStopPending}
          isSubmitting={Boolean(pendingSubmit)}
          isStarting={Boolean(pendingSubmit)}
          placeholder={pendingSubmit ? "Add to what Rayu is doing..." : undefined}
        />
      )}
    </div>
  )
}
