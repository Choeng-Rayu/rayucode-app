import * as React from "react"
import {
  MessageHostProvider,
  TurnFileSummaryCard as SharedTurnFileSummaryCard,
} from "@rayu-dev/rayucode-message-ui"
import { useQueryClient } from "@tanstack/react-query"

import {
  toMessageFileChangesSnapshot,
  useDesktopMessageHostAdapter,
} from "../adapter/desktop-message-adapter"
import type { FileChangesSnapshot } from "../types"

export interface TurnFileSummaryCardProps {
  sessionId: string
  snapshot: FileChangesSnapshot
  isLive?: boolean
  defaultExpanded?: boolean
  className?: string
}

export function TurnFileSummaryCard({
  sessionId,
  snapshot,
  isLive,
  defaultExpanded,
  className,
}: TurnFileSummaryCardProps) {
  const queryClient = useQueryClient()
  const adapter = useDesktopMessageHostAdapter({ queryClient })
  const mappedSnapshot = React.useMemo(
    () => toMessageFileChangesSnapshot(snapshot),
    [snapshot]
  )

  return (
    <MessageHostProvider adapter={adapter}>
      <SharedTurnFileSummaryCard
        sessionId={sessionId}
        snapshot={mappedSnapshot}
        isLive={isLive}
        defaultExpanded={defaultExpanded}
        className={className}
      />
    </MessageHostProvider>
  )
}
