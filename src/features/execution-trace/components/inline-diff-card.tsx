import * as React from "react"
import {
  InlineDiffCard as SharedInlineDiffCard,
  MessageHostProvider,
} from "@rayu-dev/rayucode-message-ui"

import {
  DEFAULT_DESKTOP_MESSAGE_ADAPTER,
  toMessageInlineDiffCard,
} from "../adapter/desktop-message-adapter"
import type { InlineDiffCardData } from "../types"

export interface InlineDiffCardProps {
  diff: InlineDiffCardData
  isLive?: boolean
  defaultExpanded?: boolean
  onAccept?: (diffId: string) => void
  onReject?: (diffId: string) => void
  onReset?: (diffId: string) => void
  onOpenInVSCode?: (file: string, line?: number) => void
  className?: string
}

export function InlineDiffCard({
  diff,
  isLive,
  defaultExpanded,
  onAccept,
  onReject,
  onReset,
  onOpenInVSCode,
  className,
}: InlineDiffCardProps) {
  const mappedDiff = React.useMemo(() => toMessageInlineDiffCard(diff), [diff])
  return (
    <MessageHostProvider adapter={DEFAULT_DESKTOP_MESSAGE_ADAPTER}>
      <SharedInlineDiffCard
        diff={mappedDiff}
        isLive={isLive}
        defaultExpanded={defaultExpanded}
        onAccept={onAccept}
        onReject={onReject}
        onReset={onReset}
        onOpenExternalDiff={onOpenInVSCode}
        className={className}
      />
    </MessageHostProvider>
  )
}
