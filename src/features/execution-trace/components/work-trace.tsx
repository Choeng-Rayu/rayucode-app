import {
  MessageHostProvider,
  WorkTrace as SharedWorkTrace,
  type MessagePreviewDocKind,
  type WorkTraceProps as SharedWorkTraceProps,
} from "@rayu-dev/rayucode-message-ui"

import { DEFAULT_DESKTOP_MESSAGE_ADAPTER } from "../adapter/desktop-message-adapter"
import type { TraceGroup, TraceTimelineItem } from "../types"

export interface WorkTraceProps {
  workedDuration: string
  isLive?: boolean
  notes: string[]
  groups: TraceGroup[]
  timeline?: TraceTimelineItem[]
  activeToolStatus?: string | null
  defaultExpanded?: boolean
  defaultOpenShellIds?: string[]
  onOpenCodeFile?: (file: string, line?: number | null) => void
  onOpenDocPreview?: (
    kind: MessagePreviewDocKind,
    pillLabel: string,
    filePath?: string
  ) => void
  className?: string
}

export function WorkTrace(props: WorkTraceProps) {
  return (
    <MessageHostProvider adapter={DEFAULT_DESKTOP_MESSAGE_ADAPTER}>
      <SharedWorkTrace {...(props as SharedWorkTraceProps)} />
    </MessageHostProvider>
  )
}
