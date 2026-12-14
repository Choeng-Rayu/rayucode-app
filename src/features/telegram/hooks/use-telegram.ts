import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { useAppStore } from "@/lib/app-store"

import {
  getTelegramPollIntervalMs,
  isValidTelegramSessionId,
} from "../../../../electron/shared/telegram-constants.js"
import {
  connectTelegramBotToken,
  disconnectTelegramBridge,
  resolveTelegramApproval,
  selectTelegramSession,
  sendTelegramTestPing,
  setTelegramMode,
  setTelegramRemoteUninstall,
  startHostedTelegramPairing,
  telegramQueryKeys,
  telegramQueryOptions,
} from "../api/telegram-api"
import type {
  ConnectBotTokenInput,
  TelegramApprovalDecision,
  TelegramConnectionMode,
  TelegramState,
} from "../types"

let lastObservedTelegramLinked: boolean | undefined = undefined
let lastAutoBoundTelegramKey: string | null = null

export function resetTelegramLinkObserverForTests() {
  lastObservedTelegramLinked = undefined
  lastAutoBoundTelegramKey = null
}

export function useTelegramState(options?: { enabled?: boolean }) {
  return useQuery({
    ...telegramQueryOptions(),
    enabled: options?.enabled ?? true,
    refetchInterval: (query) => getTelegramPollIntervalMs(query.state.data),
  })
}

/**
 * Persistent background observer mounted at app root so navigating away from
 * the Telegram view while scanning a QR code keeps polling active, surfaces
 * the "Telegram connected" toast, and auto-attaches the active session.
 */
export function useTelegramLinkObserver() {
  const queryClient = useQueryClient()
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const selectSessionMutation = useSelectTelegramSession()
  const [cachedState, setCachedState] = React.useState<TelegramState | undefined>(
    () => queryClient.getQueryData<TelegramState>(telegramQueryKeys.state())
  )

  React.useEffect(() => {
    const sync = () => {
      setCachedState(
        queryClient.getQueryData<TelegramState>(telegramQueryKeys.state())
      )
    }
    sync()
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.query.queryKey[0] === telegramQueryKeys.all[0] &&
        event.query.queryKey[1] === "state"
      ) {
        sync()
      }
    })
  }, [queryClient])

  const shouldPollInBackground = Boolean(
    cachedState &&
      !cachedState.linked &&
      !cachedState.expired &&
      (cachedState.qrPath || cachedState.pairingLink || cachedState.configured)
  )

  const liveQuery = useTelegramState({ enabled: shouldPollInBackground })
  const data = liveQuery.data ?? cachedState

  React.useEffect(() => {
    const prevLinked = lastObservedTelegramLinked
    const currentLinked = data?.linked
    if (prevLinked === false && currentLinked === true && data) {
      toast.success(
        `Telegram connected (${data.connectedBotHandle} · Chat ID ${data.chatId})`
      )
      const currentDriving = data.drivingSession?.trim()
      const hasDriving =
        Boolean(currentDriving) && currentDriving.toLowerCase() !== "none"
      const bindKey = `${data.connectedBotHandle}:${data.chatId}:${activeSessionId ?? ""}`
      const isLiveSession = isValidTelegramSessionId(
        activeSessionId,
        import.meta.env.MODE === "test"
      )
      if (
        !hasDriving &&
        data.bridgeRunning !== false &&
        isLiveSession &&
        lastAutoBoundTelegramKey !== bindKey
      ) {
        lastAutoBoundTelegramKey = bindKey
        void selectSessionMutation
          .mutateAsync(activeSessionId!)
          .then((res) => {
            if (res.ok) {
              toast.success(
                `Auto-attached active session (${activeSessionId}) to Telegram`
              )
            }
          })
          .catch(() => {})
      }
    }
    if (currentLinked !== undefined) {
      lastObservedTelegramLinked = currentLinked
    }
  }, [activeSessionId, data, selectSessionMutation])
}

export function TelegramLinkObserver() {
  useTelegramLinkObserver()
  return null
}

export function useSetTelegramMode() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (mode: TelegramConnectionMode) => setTelegramMode(mode),
    onMutate: async (mode) => {
      await queryClient.cancelQueries({ queryKey: telegramQueryKeys.state() })
      const previous = queryClient.getQueryData<TelegramState>(
        telegramQueryKeys.state()
      )
      if (previous) {
        queryClient.setQueryData<TelegramState>(telegramQueryKeys.state(), {
          ...previous,
          mode,
        })
      }
      return { previous }
    },
    onError: (_error, _mode, context) => {
      if (context?.previous) {
        queryClient.setQueryData(telegramQueryKeys.state(), context.previous)
      }
    },
    onSuccess: (result, _mode, context) => {
      if (!result.ok) {
        if (context?.previous) {
          queryClient.setQueryData(telegramQueryKeys.state(), context.previous)
        }
        return
      }
      queryClient.setQueryData<TelegramState>(
        telegramQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useStartHostedPairing() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (replaceExisting: boolean = false) =>
      startHostedTelegramPairing(replaceExisting),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<TelegramState>(
        telegramQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useConnectBotToken() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: ConnectBotTokenInput) => connectTelegramBotToken(input),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<TelegramState>(
        telegramQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useResolveTelegramApproval() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      approvalId,
      decision,
    }: {
      approvalId: string
      decision: TelegramApprovalDecision
    }) => resolveTelegramApproval(approvalId, decision),
    onMutate: async ({ approvalId, decision }) => {
      await queryClient.cancelQueries({ queryKey: telegramQueryKeys.state() })
      const previous = queryClient.getQueryData<TelegramState>(
        telegramQueryKeys.state()
      )
      if (previous) {
        queryClient.setQueryData<TelegramState>(telegramQueryKeys.state(), {
          ...previous,
          approvals: previous.approvals.map((item) =>
            item.id === approvalId ? { ...item, status: decision } : item
          ),
        })
      }
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(telegramQueryKeys.state(), context.previous)
      }
    },
    onSuccess: (result, _variables, context) => {
      if (!result.ok) {
        if (context?.previous) {
          queryClient.setQueryData(telegramQueryKeys.state(), context.previous)
        }
        return
      }
      queryClient.setQueryData<TelegramState>(
        telegramQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useSetRemoteUninstall() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (enabled: boolean) => setTelegramRemoteUninstall(enabled),
    onMutate: async (enabled) => {
      await queryClient.cancelQueries({ queryKey: telegramQueryKeys.state() })
      const previous = queryClient.getQueryData<TelegramState>(
        telegramQueryKeys.state()
      )
      if (previous) {
        queryClient.setQueryData<TelegramState>(telegramQueryKeys.state(), {
          ...previous,
          remoteUninstallEnabled: enabled,
        })
      }
      return { previous }
    },
    onError: (_error, _enabled, context) => {
      if (context?.previous) {
        queryClient.setQueryData(telegramQueryKeys.state(), context.previous)
      }
    },
    onSuccess: (result, _enabled, context) => {
      if (!result.ok) {
        if (context?.previous) {
          queryClient.setQueryData(telegramQueryKeys.state(), context.previous)
        }
        return
      }
      queryClient.setQueryData<TelegramState>(
        telegramQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useSelectTelegramSession() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (sessionId: string) => selectTelegramSession(sessionId),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<TelegramState>(
        telegramQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useTelegramBridgeActions() {
  const queryClient = useQueryClient()

  const disconnect = React.useCallback(
    async (localOnly = false) => {
      const result = await disconnectTelegramBridge(localOnly)
      if (result.ok) {
        queryClient.setQueryData<TelegramState>(
          telegramQueryKeys.state(),
          result.data
        )
      }
      return result
    },
    [queryClient]
  )

  const ping = React.useCallback(async () => {
    return sendTelegramTestPing()
  }, [])

  return {
    disconnect,
    ping,
  }
}
