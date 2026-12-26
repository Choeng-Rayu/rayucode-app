import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import {
  agentsQueryKeys,
  agentsQueryOptions,
  deleteAgentProfile,
  setAgentRoleModel,
  setDefaultSubagentEffort,
  setDefaultSubagentModel,
  upsertAgentProfile,
} from "../api/agents-api"
import type {
  AgentRoleId,
  AgentScope,
  AgentsState,
  UpsertAgentProfileInput,
} from "../types"

export function useAgentsState(sessionId?: string | null) {
  return useQuery(agentsQueryOptions(sessionId))
}

export function useSetAgentRoleModel(sessionId?: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      role: AgentRoleId
      model: string
      scope: AgentScope
    }) => setAgentRoleModel({ ...input, sessionId }),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AgentsState>(
        agentsQueryKeys.state(sessionId),
        result.data
      )
    },
  })
}

function useSubagentMutation<T>(mutationFn: (input: T) => ReturnType<typeof setDefaultSubagentModel>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData(agentsQueryKeys.state(result.data.sessionId), result.data)
      void queryClient.invalidateQueries({ queryKey: agentsQueryKeys.all })
    },
  })
}

export function useSetDefaultSubagentModel(sessionId?: string | null) {
  return useSubagentMutation((input: { model: string; scope?: AgentScope }) =>
    setDefaultSubagentModel({ ...input, sessionId })
  )
}

export function useSetDefaultSubagentEffort(sessionId?: string | null) {
  return useSubagentMutation((input: { effort: string; scope?: AgentScope }) =>
    setDefaultSubagentEffort({ ...input, sessionId })
  )
}

export function useUpsertAgentProfile(sessionId?: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: UpsertAgentProfileInput) =>
      upsertAgentProfile({ ...input, sessionId }),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AgentsState>(
        agentsQueryKeys.state(sessionId),
        result.data
      )
    },
  })
}

export function useDeleteAgentProfile(sessionId?: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; scope: AgentScope }) =>
      deleteAgentProfile({ ...input, sessionId }),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AgentsState>(
        agentsQueryKeys.state(sessionId),
        result.data
      )
    },
  })
}
