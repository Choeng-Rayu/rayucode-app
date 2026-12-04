import {
  MessageHostProvider,
  ShellCard as SharedShellCard,
} from "@rayu-dev/rayucode-message-ui"

import { DEFAULT_DESKTOP_MESSAGE_ADAPTER } from "../adapter/desktop-message-adapter"
import type { ShellCommandStep } from "../types"

export interface ShellCardProps {
  step: ShellCommandStep
  defaultExpanded?: boolean
  className?: string
}

export function ShellCard({
  step,
  defaultExpanded,
  className,
}: ShellCardProps) {
  return (
    <MessageHostProvider adapter={DEFAULT_DESKTOP_MESSAGE_ADAPTER}>
      <SharedShellCard
        step={step}
        defaultExpanded={defaultExpanded}
        className={className}
      />
    </MessageHostProvider>
  )
}
