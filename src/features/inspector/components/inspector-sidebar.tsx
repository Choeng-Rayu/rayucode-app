import * as React from "react"
import {
  ArrowLeft,
  BookOpen,
  Braces,
  FileSpreadsheet,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Music,
  Network,
  Presentation,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { ContextSkeleton } from "@/components/ui/page-skeletons"
import { SectionErrorBoundary } from "@/components/ui/section-error-boundary"
import { useAppStore, type RightPaneMode, type RightTabId } from "@/lib/app-store"
import { cn } from "@/lib/utils"

import type { PreviewDocumentTab } from "../types"
import { ContextPanel } from "./context-panel"

const CodeViewer = React.lazy(() =>
  import("./code-viewer").then((m) => ({ default: m.CodeViewer }))
)
const DiffTabPanel = React.lazy(() =>
  import("./diff-tab-panel").then((m) => ({ default: m.DiffTabPanel }))
)
const FilesTabPanel = React.lazy(() =>
  import("./files-tab-panel").then((m) => ({ default: m.FilesTabPanel }))
)
const TerminalPanel = React.lazy(() =>
  import("./terminal-panel").then((m) => ({ default: m.TerminalPanel }))
)

export interface InspectorSidebarProps {
  /** Optional explicit override; defaults to `useAppStore((s) => s.rightMode)`. */
  mode?: RightPaneMode
  /** The panel to show; without it the one in front on the right. */
  tab?: RightTabId
  /**
   * Optional renderer or ReactNode for document previews (`browser` | `excel` | `markdown`),
   * supplied by `features/previews`.
   */
  previewFallback?:
    | React.ReactNode
    | ((tab: PreviewDocumentTab) => React.ReactNode)
  swarmSlot?: React.ReactNode
  className?: string
}

function DefaultPreviewPlaceholder({ tab }: { tab: PreviewDocumentTab }) {
  const activeDocPill = useAppStore((s) => s.activeDocPill)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)
  const openRightTab = useAppStore((s) => s.openRightTab)

  const meta: Record<
    PreviewDocumentTab,
    { label: string; description: string; Icon: typeof Globe }
  > = {
    browser: {
      label: activeDocPill ?? "Browser",
      description: "Live local browser preview pane ready for connection.",
      Icon: Globe,
    },
    excel: {
      label: activeDocPill ?? "Spreadsheet",
      description: "Interactive spreadsheet workbook preview pane ready.",
      Icon: FileSpreadsheet,
    },
    word: {
      label: activeDocPill ?? "Document",
      description: "Interactive Word document (.docx) preview & editor ready.",
      Icon: FileText,
    },
    markdown: {
      label: activeDocPill ?? "Document",
      description: "Rendered Markdown document preview pane ready.",
      Icon: FileText,
    },
    slide: {
      label: activeDocPill ?? "Slide",
      description: "Interactive presentation & PowerPoint slide studio ready.",
      Icon: Presentation,
    },
    diagram: {
      label: activeDocPill ?? "Flowchart",
      description: "Interactive Mermaid diagram preview & source code editor.",
      Icon: Network,
    },
    video: {
      label: activeDocPill ?? "Video",
      description: "Inline video player with seek controls and frame capture.",
      Icon: Film,
    },
    audio: {
      label: activeDocPill ?? "Audio",
      description: "Inline audio player with scrubber and playback controls.",
      Icon: Music,
    },
    image: {
      label: activeDocPill ?? "Image",
      description: "Image & SVG studio with zoom, pan, and source inspection.",
      Icon: ImageIcon,
    },
    pdf: {
      label: activeDocPill ?? "PDF",
      description: "Inline PDF document viewer with zoom and page navigation.",
      Icon: FileText,
    },
    data: {
      label: activeDocPill ?? "Data",
      description: "Interactive JSON / YAML structured tree inspector.",
      Icon: Braces,
    },
    notebook: {
      label: activeDocPill ?? "Notebook",
      description: "Interactive Jupyter Notebook (.ipynb) cell & output viewer.",
      Icon: BookOpen,
    },
  }

  const { label, description, Icon } = meta[tab]

  return (
    <div
      data-testid={`inspector-preview-fallback-${tab}`}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-pane p-6 text-center"
    >
      <div className="grid size-10 place-items-center rounded-xl border border-hairline bg-inset text-brand-text">
        <Icon className="size-5" strokeWidth={1.65} aria-hidden="true" />
      </div>
      <div className="space-y-1">
        <p className="font-mono text-xs font-medium text-ink">{label}</p>
        <p className="max-w-[240px] text-xs text-muted-ink">{description}</p>
      </div>
      <div className="flex items-center gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => openRightTab("files")}
        >
          View files
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={closeDocumentToContext}
        >
          <ArrowLeft className="size-3" strokeWidth={1.65} aria-hidden="true" />
          <span>Context</span>
        </Button>
      </div>
    </div>
  )
}

export function InspectorSidebar({
  mode,
  tab,
  previewFallback,
  swarmSlot,
  className,
}: InspectorSidebarProps) {
  const storeMode = useAppStore((s) => s.rightMode)
  const frontTab = useAppStore((s) => s.activeRightTab)
  const activeRightTab = tab ?? frontTab
  const resolvedMode = mode ?? storeMode

  const renderContent = () => {
    if (resolvedMode === "context") {
      return <ContextPanel />
    }

    switch (activeRightTab) {
      case "code":
        return <CodeViewer />
      case "terminal":
        return <TerminalPanel />
      case "diff":
        return <DiffTabPanel />
      case "files":
        return <FilesTabPanel />
      case "swarm":
        return (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
            {swarmSlot ?? null}
          </div>
        )
      case "browser":
      case "excel":
      case "word":
      case "markdown":
      case "slide":
      case "diagram":
      case "video":
      case "audio":
      case "image":
      case "pdf":
      case "data":
      case "notebook": {
        if (typeof previewFallback === "function") {
          return previewFallback(activeRightTab)
        }
        if (previewFallback !== undefined && previewFallback !== null) {
          return previewFallback
        }
        return <DefaultPreviewPlaceholder tab={activeRightTab} />
      }
      case "overview":
      default:
        return <ContextPanel />
    }
  }

  return (
    <div
      data-testid="inspector-sidebar"
      data-mode={resolvedMode}
      data-tab={activeRightTab}
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      <SectionErrorBoundary title="Inspector panel failed to render">
        <React.Suspense fallback={<ContextSkeleton />}>
          {renderContent()}
        </React.Suspense>
      </SectionErrorBoundary>
    </div>
  )
}
