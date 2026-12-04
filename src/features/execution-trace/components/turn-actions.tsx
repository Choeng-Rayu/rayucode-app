import {
  MessageHostProvider,
  TurnActions as SharedTurnActions,
} from "@rayu-dev/rayucode-message-ui"

import { useDesktopMessageHostAdapter } from "../adapter/desktop-message-adapter"
import type { SessionSummary } from "../types"

export interface TurnActionsProps {
  sessionId: string
  turnId: string
  upToMessageIndex?: number
  upToMessageId?: string
  responseMarkdown: string
  timestamp: string
  workedDuration?: string
  credits?: string
  creditsExact?: string
  kvCachePct?: number
  kvCacheMissReason?: string
  pinned?: boolean
  onForked?: (session: SessionSummary) => void
  onPinToggled?: (turnId: string, pinned: boolean) => void
  onRetry?: (turnId: string) => void
  onReplayTrace?: () => void
  className?: string
}

export function TurnActions({
  onForked,
  onReplayTrace: _onReplayTrace,
  ...rest
}: TurnActionsProps) {
  const adapter = useDesktopMessageHostAdapter({ onForked })
  return (
    <MessageHostProvider adapter={adapter}>
      <SharedTurnActions {...rest} />
    </MessageHostProvider>
  )
}
