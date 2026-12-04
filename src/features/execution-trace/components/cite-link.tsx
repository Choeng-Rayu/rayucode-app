import {
  CiteLink as SharedCiteLink,
  EditorialMarkdown as SharedEditorialMarkdown,
  MessageHostProvider,
  type CiteLinkProps as SharedCiteLinkProps,
  type EditorialMarkdownProps,
} from "@rayu-dev/rayucode-message-ui"

import { DEFAULT_DESKTOP_MESSAGE_ADAPTER } from "../adapter/desktop-message-adapter"
import type { CitationItem } from "../types"

export type { EditorialMarkdownProps }

export interface CiteLinkProps {
  citation: CitationItem
  onNavigate?: (citation: CitationItem) => void
  className?: string
}

export function CiteLink({ citation, onNavigate, className }: CiteLinkProps) {
  return (
    <MessageHostProvider adapter={DEFAULT_DESKTOP_MESSAGE_ADAPTER}>
      <SharedCiteLink
        citation={citation}
        onNavigate={
          onNavigate
            ? (nav) =>
                onNavigate({
                  label: nav.label,
                  kind: (nav.kind as CitationItem["kind"]) ?? citation.kind,
                  file: nav.file,
                  line: nav.line,
                })
            : undefined
        }
        className={className}
      />
    </MessageHostProvider>
  )
}

export function EditorialMarkdown(props: EditorialMarkdownProps) {
  return (
    <MessageHostProvider adapter={DEFAULT_DESKTOP_MESSAGE_ADAPTER}>
      <SharedEditorialMarkdown {...props} />
    </MessageHostProvider>
  )
}

export type { SharedCiteLinkProps }
