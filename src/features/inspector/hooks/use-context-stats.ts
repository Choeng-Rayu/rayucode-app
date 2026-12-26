import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { useAppStore } from "@/lib/app-store"

import {
  acceptInspectorDiff,
  codeFileQueryOptions,
  inspectorChangesQueryOptions,
  inspectorKeys,
  inspectorStateQueryOptions,
  rejectInspectorDiff,
  saveCodeFile,
} from "../api/inspector-api"
import type {
  InspectorChangesState,
  SaveCodeFileResult,
} from "../types"

export function useInspectorState() {
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  return useQuery(inspectorStateQueryOptions(activeSessionId))
}

export function useContextStats() {
  const query = useInspectorState()

  const primaryConnectors = React.useMemo(
    () => query.data?.connectors.filter((c) => c.primary) ?? [],
    [query.data]
  )

  const secondaryConnectors = React.useMemo(
    () => query.data?.connectors.filter((c) => !c.primary) ?? [],
    [query.data]
  )

  return {
    ...query,
    primaryConnectors,
    secondaryConnectors,
  }
}

export function useCodeFile(fileKey: string) {
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  return useQuery(
    codeFileQueryOptions(fileKey, activeWorkspacePath, activeSessionId)
  )
}

export function usePrefetchCodeFile() {
  const queryClient = useQueryClient()
  const activeWorkspacePath = useAppStore((s) => s.activeWorkspacePath)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  return React.useCallback(
    (fileKey: string) => {
      void queryClient.prefetchQuery(
        codeFileQueryOptions(fileKey, activeWorkspacePath, activeSessionId)
      )
    },
    [queryClient, activeWorkspacePath, activeSessionId]
  )
}

export function useInspectorChanges() {
  return useQuery(inspectorChangesQueryOptions())
}

export function useDiffDecisionMutation() {
  const queryClient = useQueryClient()

  return useMutation<
    InspectorChangesState,
    Error,
    { fileId: string; decision: "accept" | "reject" }
  >({
    mutationFn: ({ fileId, decision }) =>
      decision === "accept"
        ? acceptInspectorDiff(fileId)
        : rejectInspectorDiff(fileId),
    onSuccess: (nextState) => {
      queryClient.setQueryData(inspectorKeys.changes(), nextState)
    },
  })
}

export function useSaveCodeFile() {
  const queryClient = useQueryClient()

  return useMutation<
    SaveCodeFileResult,
    Error,
    {
      fileKey: string
      filePath: string
      content: string
      expectedRevision?: string
      force?: boolean
    },
    { workspacePath: string | null; sessionId: string | null }
  >({
    mutationFn: ({ filePath, content, expectedRevision, force }) =>
      saveCodeFile(filePath, content, { expectedRevision, force }),
    onMutate: () => {
      const state = useAppStore.getState()
      return {
        workspacePath: state.activeWorkspacePath,
        sessionId: state.activeSessionId,
      }
    },
    onSuccess: (result, variables, context) => {
      if (!result.ok || !result.file) return
      queryClient.setQueryData(
        inspectorKeys.codeFile(
          variables.fileKey,
          context?.workspacePath,
          context?.sessionId
        ),
        result.file
      )
      queryClient.setQueryData(
        inspectorKeys.codeFile(
          result.file.path,
          context?.workspacePath,
          context?.sessionId
        ),
        result.file
      )
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: inspectorKeys.changes() }),
        queryClient.invalidateQueries({ queryKey: inspectorKeys.state() }),
        queryClient.invalidateQueries({
          queryKey: inspectorKeys.workspaceFiles(),
        }),
        queryClient.invalidateQueries({ queryKey: ["changes"] }),
      ])
    },
  })
}
