import * as React from "react"
import {
  ChevronDown,
  ExternalLink,
  FileText,
  FolderOpen,
  List,
  Loader2,
  RotateCw,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type MediaAssetDescriptor } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { formatByteSize } from "../utils/media-format"

export interface PdfPaneProps {
  className?: string
}

type PdfZoomMode = "FitH" | "75" | "100" | "125" | "150"

export function PdfPane({ className }: PdfPaneProps) {
  const activeMediaFilePath = useAppStore((s) => s.activeMediaFilePath)
  const openPdfFile = useAppStore((s) => s.openPdfFile)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)

  const [asset, setAsset] = React.useState<MediaAssetDescriptor | null>(null)
  const [loadedPath, setLoadedPath] = React.useState<string | null>(null)
  const [errorState, setErrorState] = React.useState<{
    path: string
    message: string
  } | null>(null)

  const [pageNumber, setPageNumber] = React.useState(1)
  const [pageInput, setPageInput] = React.useState("1")
  const [zoomMode, setZoomMode] = React.useState<PdfZoomMode>("FitH")
  const [reloadNonce, setReloadNonce] = React.useState(0)

  const trimmedPath = activeMediaFilePath?.trim() ?? ""
  const isAlreadyLoaded = Boolean(
    trimmedPath &&
      (loadedPath === trimmedPath || asset?.filePath === trimmedPath)
  )
  const loadError =
    errorState && (!trimmedPath || errorState.path === trimmedPath)
      ? errorState.message
      : null
  const isLoading = Boolean(
    trimmedPath && !isAlreadyLoaded && errorState?.path !== trimmedPath
  )

  React.useEffect(() => {
    const targetPath = trimmedPath
    if (!targetPath || isAlreadyLoaded) return

    let cancelled = false
    void ipcClient.media
      .inspect(targetPath)
      .then((descriptor) => {
        if (cancelled) return
        if (!descriptor) {
          setErrorState({
            path: targetPath,
            message: `PDF preview requires desktop media bridge (${targetPath})`,
          })
          return
        }
        setAsset(descriptor)
        setLoadedPath(targetPath)
        setErrorState(null)
        setPageNumber(1)
        setPageInput("1")
        setZoomMode("FitH")
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setErrorState({
          path: targetPath,
          message:
            err instanceof Error
              ? err.message
              : `Could not open PDF: ${targetPath}`,
        })
      })

    return () => {
      cancelled = true
    }
  }, [isAlreadyLoaded, trimmedPath])

  const pdfEmbedSrc = React.useMemo(() => {
    if (!asset?.mediaUrl) return ""
    const params = [
      `page=${pageNumber}`,
      zoomMode === "FitH" ? "view=FitH" : `zoom=${zoomMode}`,
      "toolbar=1",
      "navpanes=0",
    ]
    return `${asset.mediaUrl}#${params.join("&")}`
  }, [asset?.mediaUrl, pageNumber, zoomMode])

  const handleJumpPage = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const parsed = Number.parseInt(pageInput.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1) {
      setPageInput(String(pageNumber))
      return
    }
    setPageNumber(parsed)
    setReloadNonce((n) => n + 1)
  }

  const handlePickPdf = async () => {
    try {
      const picked = await ipcClient.media.pick("pdf")
      if (!picked) return
      setAsset(picked)
      setLoadedPath(picked.filePath)
      setErrorState(null)
      setPageNumber(1)
      setPageInput("1")
      openPdfFile(picked.filePath, picked.fileName)
      toast(`Opened PDF: ${picked.fileName}`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to open PDF document"
      )
    }
  }

  const handleOpenExternal = async () => {
    if (!asset?.filePath) return
    const res = await ipcClient.native.openPath(asset.filePath)
    if (res.ok) {
      toast(`Opened ${asset.fileName} in default PDF viewer`)
    } else {
      toast.error(res.error ?? "Could not open PDF externally")
    }
  }

  if (isLoading && !asset) {
    return (
      <div
        data-testid="pdf-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2 className="size-5 animate-spin text-danger" aria-hidden="true" />
        <span>Loading PDF document...</span>
      </div>
    )
  }

  if (!asset) {
    return (
      <div
        data-testid="pdf-pane"
        data-empty="true"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-danger-soft text-danger">
          <FileText className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          {loadError ? "Unable to open PDF" : "No PDF document open yet"}
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          {loadError ??
            "Click any .pdf file path in chat or pick a PDF document to view it inline."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="pdf-empty-open-btn"
          onClick={() => void handlePickPdf()}
        >
          <FolderOpen className="size-3.5" aria-hidden="true" />
          <span>Open .pdf</span>
        </Button>
      </div>
    )
  }

  return (
    <div
      data-testid="pdf-pane"
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-pane text-ink select-none",
        className
      )}
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-chrome px-3 py-2">
        <span
          aria-hidden="true"
          className="grid h-5 shrink-0 place-items-center rounded-[5px] bg-danger-soft px-1.5 font-mono text-[9.5px] font-bold text-danger"
        >
          PDF
        </span>
        <span
          data-testid="pdf-file-name"
          className="min-w-0 truncate text-xs font-semibold text-ink"
        >
          {asset.fileName}
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <form onSubmit={handleJumpPage} className="flex items-center gap-1">
            <label
              htmlFor="pdf-page-input"
              className="text-[11px] text-muted-ink"
            >
              Page
            </label>
            <input
              id="pdf-page-input"
              type="text"
              inputMode="numeric"
              aria-label="PDF page number"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              className="h-6 w-11 rounded border border-hairline bg-inset px-1.5 text-center font-mono text-[11px] text-ink tabular-nums outline-none focus:border-brand"
            />
          </form>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="pdf-zoom-trigger"
                className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded-md border border-hairline bg-raised px-2 font-mono text-[11px] text-ink hover:bg-hover tabular-nums"
              >
                <span>{zoomMode === "FitH" ? "Fit" : `${zoomMode}%`}</span>
                <ChevronDown className="size-2.5 text-muted-ink" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-28">
              <DropdownMenuItem
                onClick={() => {
                  setZoomMode("FitH")
                  setReloadNonce((n) => n + 1)
                }}
              >
                Fit width
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setZoomMode("75")
                  setReloadNonce((n) => n + 1)
                }}
              >
                75%
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setZoomMode("100")
                  setReloadNonce((n) => n + 1)
                }}
              >
                100%
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setZoomMode("125")
                  setReloadNonce((n) => n + 1)
                }}
              >
                125%
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setZoomMode("150")
                  setReloadNonce((n) => n + 1)
                }}
              >
                150%
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            type="button"
            aria-label="Reload PDF view"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
          >
            <RotateCw className="size-3" aria-hidden="true" />
          </button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="pdf-open-file-btn"
            onClick={() => void handlePickPdf()}
            className="h-6 px-2 text-[11px]"
          >
            <FolderOpen className="size-3" aria-hidden="true" />
            <span>Open</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="pdf-open-external-btn"
            onClick={() => void handleOpenExternal()}
            className="h-6 px-2 text-[11px]"
          >
            <ExternalLink className="size-3" aria-hidden="true" />
            <span>Viewer</span>
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Context"
                onClick={closeDocumentToContext}
                className="size-6"
              >
                <List className="size-3.5" strokeWidth={1.7} aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Environment &amp; Context</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Native Chromium PDF Stage */}
      <div className="relative flex min-h-0 flex-1 flex-col bg-inset">
        <iframe
          key={`${asset.token}-${reloadNonce}-${zoomMode}-${pageNumber}`}
          data-testid="pdf-embed-frame"
          title={`PDF preview: ${asset.fileName}`}
          src={pdfEmbedSrc}
          className="min-h-0 w-full flex-1 border-0 bg-canvas"
        />
      </div>

      {/* Status Bar */}
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-hairline bg-chrome px-3 font-mono text-[10.5px] text-muted-ink tabular-nums">
        <button
          type="button"
          title="Reveal file in system file manager"
          onClick={() => void ipcClient.native.revealInFinder(asset.filePath)}
          className="min-w-0 cursor-pointer truncate text-left transition-colors hover:text-ink"
        >
          {asset.filePath}
        </button>
        <span className="flex-1" />
        <span>{formatByteSize(asset.sizeBytes)}</span>
      </div>
    </div>
  )
}
