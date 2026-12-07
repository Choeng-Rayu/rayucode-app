import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import {
  automationsQueryKeys,
  automationsQueryOptions,
  cancelOvernightMission,
  createAutomationSchedule,
  deleteAutomationSchedule,
  fetchOvernightRunLog,
  inspectOvernightReview,
  launchOvernightMission,
  resolveAmbientApproval,
  runAutomationScheduleNow,
  toggleAutomationSchedule,
  updateAutomationSchedule,
} from "../api/automations-api"
import type {
  AutomationsState,
  CreateScheduleInput,
  LaunchOvernightInput,
} from "../types"

export function useAutomationsState() {
  return useQuery({
    ...automationsQueryOptions(),
    refetchInterval: (q) => {
      if (import.meta.env.MODE === "test") return false
      if (q.state.data?.available === false) return false
      return 10_000
    },
  })
}

export function useLaunchOvernightMission() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: LaunchOvernightInput) => launchOvernightMission(input),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useCreateSchedule() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CreateScheduleInput) => createAutomationSchedule(input),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useUpdateSchedule() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      scheduleId,
      input,
    }: {
      scheduleId: string
      input: CreateScheduleInput
    }) => updateAutomationSchedule(scheduleId, input),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useToggleSchedule() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (scheduleId: string) => toggleAutomationSchedule(scheduleId),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useRunScheduleNow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (scheduleId: string) => runAutomationScheduleNow(scheduleId),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useDeleteSchedule() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (scheduleId: string) => deleteAutomationSchedule(scheduleId),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useDecideAmbientApproval() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ requestId, allow }: { requestId: string; allow: boolean }) =>
      resolveAmbientApproval(requestId, allow),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })
}

export function useOvernightRunActions() {
  const queryClient = useQueryClient()

  const cancelMutation = useMutation({
    mutationFn: (runId: string) => cancelOvernightMission(runId),
    onSuccess: (result) => {
      if (!result.ok) return
      queryClient.setQueryData<AutomationsState>(
        automationsQueryKeys.state(),
        result.data
      )
    },
  })

  const reviewMutation = useMutation({
    mutationFn: (runId: string) => inspectOvernightReview(runId),
  })

  const loadLogMutation = useMutation({
    mutationFn: (runId: string) => fetchOvernightRunLog(runId),
  })

  return {
    cancelRun: (runId: string) => cancelMutation.mutateAsync(runId),
    isCancelling: cancelMutation.isPending,
    reviewRun: (runId: string) => reviewMutation.mutateAsync(runId),
    isReviewing: reviewMutation.isPending,
    loadLog: (runId: string) => loadLogMutation.mutateAsync(runId),
  }
}
