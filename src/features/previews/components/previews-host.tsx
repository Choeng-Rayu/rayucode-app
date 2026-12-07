import * as React from "react"

import { SectionErrorBoundary } from "@/components/ui/section-error-boundary"
import { Skeleton } from "@/components/ui/skeleton"
import { useAppStore } from "@/lib/app-store"
import { cn } from "@/lib/utils"

import type { PreviewTabKind } from "../types"

const BrowserPane = React.lazy(() =>
  import("./browser-pane").then((m) => ({ default: m.BrowserPane }))
)
const DiagramPane = React.lazy(() =>
  import("./diagram-pane").then((m) => ({ default: m.DiagramPane }))
)
const ExcelPane = React.lazy(() =>
  import("./excel-pane").then((m) => ({ default: m.ExcelPane }))
)
const WordPane = React.lazy(() =>
  import("./word-pane").then((m) => ({ default: m.WordPane }))
)
const MarkdownPane = React.lazy(() =>
  import("./markdown-pane").then((m) => ({ default: m.MarkdownPane }))
)
const SlidePane = React.lazy(() =>
  import("./slide-pane").then((m) => ({ default: m.SlidePane }))
)
const VideoPane = React.lazy(() =>
  import("./video-pane").then((m) => ({ default: m.VideoPane }))
)
const AudioPane = React.lazy(() =>
  import("./audio-pane").then((m) => ({ default: m.AudioPane }))
)
const ImagePane = React.lazy(() =>
  import("./image-pane").then((m) => ({ default: m.ImagePane }))
)
const PdfPane = React.lazy(() =>
  import("./pdf-pane").then((m) => ({ default: m.PdfPane }))
)
const DataTreePane = React.lazy(() =>
  import("./data-tree-pane").then((m) => ({ default: m.DataTreePane }))
)
const NotebookPane = React.lazy(() =>
  import("./notebook-pane").then((m) => ({ default: m.NotebookPane }))
)

export interface PreviewsHostProps {
  /** Optional explicit preview tab override; defaults to `useAppStore((s) => s.activeRightTab)`. */
  tab?: PreviewTabKind
  className?: string
}

function PreviewPaneSkeleton() {
  return (
    <div
      data-testid="preview-pane-skeleton"
      className="flex min-h-0 flex-1 flex-col gap-3 bg-canvas p-4"
    >
      <div className="flex items-center gap-2">
        <Skeleton className="h-7 w-24 rounded-full" />
        <Skeleton className="h-7 flex-1 rounded-full" />
        <Skeleton className="h-7 w-16 rounded-full" />
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <Skeleton className="h-20 rounded-lg" />
        <Skeleton className="h-20 rounded-lg" />
      </div>
      <Skeleton className="h-44 flex-1 rounded-lg" />
    </div>
  )
}

export function PreviewsHost({ tab, className }: PreviewsHostProps) {
  const activeRightTab = useAppStore((s) => s.activeRightTab)
  const resolvedTab = tab ?? activeRightTab

  const renderPane = () => {
    switch (resolvedTab) {
      case "browser":
        return <BrowserPane />
      case "excel":
        return <ExcelPane />
      case "word":
        return <WordPane />
      case "markdown":
        return <MarkdownPane />
      case "slide":
        return <SlidePane />
      case "diagram":
        return <DiagramPane />
      case "video":
        return <VideoPane />
      case "audio":
        return <AudioPane />
      case "image":
        return <ImagePane />
      case "pdf":
        return <PdfPane />
      case "data":
        return <DataTreePane />
      case "notebook":
        return <NotebookPane />
      default:
        return null
    }
  }

  const content = renderPane()
  if (!content) {
    return null
  }

  return (
    <div
      data-testid="previews-host"
      data-preview-tab={resolvedTab}
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      <SectionErrorBoundary title="Preview pane failed to render">
        <React.Suspense fallback={<PreviewPaneSkeleton />}>
          {content}
        </React.Suspense>
      </SectionErrorBoundary>
    </div>
  )
}
