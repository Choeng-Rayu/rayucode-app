import * as React from "react"
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Grid,
  Image as ImageIcon,
  List,
  Loader2,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { pillInFront } from "@/lib/panel-dock"
import { ipcClient, type MediaAssetDescriptor } from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

import { formatByteSize } from "../utils/media-format"

export interface ImagePaneProps {
  className?: string
}

const MIN_ZOOM = 25
const MAX_ZOOM = 400

export function ImagePane({ className }: ImagePaneProps) {
  const activeMediaFilePath = useAppStore((s) => s.activeMediaFilePath)
  const activeImageDataUrl = useAppStore((s) => s.activeImageDataUrl)
  const activeDocPill = useAppStore((s) => pillInFront(s, "image"))
  const openImageFile = useAppStore((s) => s.openImageFile)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)

  const [asset, setAsset] = React.useState<MediaAssetDescriptor | null>(null)
  const [loadedPath, setLoadedPath] = React.useState<string | null>(null)
  const [errorState, setErrorState] = React.useState<{
    path: string
    message: string
  } | null>(null)

  const [zoom, setZoom] = React.useState<number | "fit">("fit")
  const [rotation, setRotation] = React.useState(0)
  const [checkerboard, setCheckerboard] = React.useState(true)
  const [svgViewMode, setSvgViewMode] = React.useState<"rendered" | "source">(
    "rendered"
  )
  const [copiedSource, setCopiedSource] = React.useState(false)
  const [naturalSize, setNaturalSize] = React.useState<{
    width: number
    height: number
  } | null>(null)
  const [pan, setPan] = React.useState({ x: 0, y: 0 })
  const [dragging, setDragging] = React.useState(false)
  const dragOriginRef = React.useRef({ x: 0, y: 0, startX: 0, startY: 0 })

  const trimmedPath = activeMediaFilePath?.trim() ?? ""
  const isDataUrlMode = !trimmedPath && Boolean(activeImageDataUrl)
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
            message: `Image preview requires desktop media bridge (${targetPath})`,
          })
          return
        }
        setAsset(descriptor)
        setLoadedPath(targetPath)
        setErrorState(null)
        setZoom("fit")
        setRotation(0)
        setPan({ x: 0, y: 0 })
        setSvgViewMode("rendered")
        setNaturalSize(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setErrorState({
          path: targetPath,
          message:
            err instanceof Error
              ? err.message
              : `Could not open image: ${targetPath}`,
        })
      })

    return () => {
      cancelled = true
    }
  }, [isAlreadyLoaded, trimmedPath])

  const imageSrc = isDataUrlMode
    ? activeImageDataUrl!
    : (asset?.mediaUrl ?? "")
  const displayName = isDataUrlMode
    ? (activeDocPill ?? "Attached image")
    : (asset?.fileName ?? "Image")
  const isSvg = Boolean(
    !isDataUrlMode &&
      (asset?.ext === ".svg" || asset?.mime === "image/svg+xml")
  )

  const handleZoomIn = () => {
    setZoom((prev) => {
      const base = prev === "fit" ? 100 : prev
      return Math.min(MAX_ZOOM, Math.round(base + 25))
    })
  }

  const handleZoomOut = () => {
    setZoom((prev) => {
      const base = prev === "fit" ? 100 : prev
      return Math.max(MIN_ZOOM, Math.round(base - 25))
    })
  }

  const handleResetView = () => {
    setZoom("fit")
    setRotation(0)
    setPan({ x: 0, y: 0 })
  }

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    if (e.deltaY < 0) handleZoomIn()
    else handleZoomOut()
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (zoom === "fit") return
    setDragging(true)
    dragOriginRef.current = {
      x: pan.x,
      y: pan.y,
      startX: e.clientX,
      startY: e.clientY,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setPan({
      x: dragOriginRef.current.x + (e.clientX - dragOriginRef.current.startX),
      y: dragOriginRef.current.y + (e.clientY - dragOriginRef.current.startY),
    })
  }

  const handlePointerUp = () => {
    setDragging(false)
  }

  const handlePickImage = async () => {
    try {
      const picked = await ipcClient.media.pick("image")
      if (!picked) return
      setAsset(picked)
      setLoadedPath(picked.filePath)
      setErrorState(null)
      openImageFile(picked.filePath, picked.fileName)
      toast(`Opened image: ${picked.fileName}`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to open image file"
      )
    }
  }

  const handleCopySvg = async () => {
    if (!asset?.textContent) return
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(asset.textContent)
      }
      setCopiedSource(true)
      toast(`Copied ${asset.fileName} SVG source`)
      window.setTimeout(() => setCopiedSource(false), 1500)
    } catch {
      toast.error("Clipboard access unavailable")
    }
  }

  const handleOpenExternal = async () => {
    if (!asset?.filePath) return
    const res = await ipcClient.native.openPath(asset.filePath)
    if (res.ok) {
      toast(`Opened ${asset.fileName} in default viewer`)
    } else {
      toast.error(res.error ?? "Could not launch image viewer")
    }
  }

  if (isLoading && !imageSrc) {
    return (
      <div
        data-testid="image-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2 className="size-5 animate-spin text-office-excel" aria-hidden="true" />
        <span>Loading image...</span>
      </div>
    )
  }

  if (!imageSrc) {
    return (
      <div
        data-testid="image-pane"
        data-empty="true"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-office-excel-soft text-office-excel">
          <ImageIcon className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          {loadError ? "Unable to open image" : "No image open yet"}
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          {loadError ??
            "Click any .png, .jpg, .webp, .gif, or .svg file in chat or pick an image to inspect it."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="image-empty-open-btn"
          onClick={() => void handlePickImage()}
        >
          <FolderOpen className="size-3.5" aria-hidden="true" />
          <span>Open image</span>
        </Button>
      </div>
    )
  }

  return (
    <div
      data-testid="image-pane"
      data-zoom={String(zoom)}
      data-svg-mode={isSvg ? svgViewMode : "image"}
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-pane text-ink select-none",
        className
      )}
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-chrome px-3 py-2">
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-office-excel-soft text-office-excel"
        >
          <ImageIcon className="size-3" strokeWidth={1.85} />
        </span>
        <span
          data-testid="image-file-name"
          className="min-w-0 truncate text-xs font-semibold text-ink"
        >
          {displayName}
        </span>

        {isSvg && asset?.textContent !== undefined && (
          <Tabs
            value={svgViewMode}
            onValueChange={(v) => {
              if (v === "rendered" || v === "source") setSvgViewMode(v)
            }}
            className="gap-0"
          >
            <TabsList className="h-6 p-0.5">
              <TabsTrigger value="rendered" className="h-5 px-2 text-[10.5px]">
                <Eye className="size-2.5" aria-hidden="true" />
                <span>Rendered</span>
              </TabsTrigger>
              <TabsTrigger value="source" className="h-5 px-2 text-[10.5px]">
                <Code2 className="size-2.5" aria-hidden="true" />
                <span>SVG</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1">
          {svgViewMode === "rendered" && (
            <>
              <button
                type="button"
                aria-label="Zoom out"
                onClick={handleZoomOut}
                className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
              >
                <ZoomOut className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="image-zoom-reset"
                onClick={handleResetView}
                className="h-6 cursor-pointer rounded-md border border-hairline bg-raised px-2 font-mono text-[10.5px] text-ink hover:bg-hover tabular-nums"
              >
                {zoom === "fit" ? "Fit" : `${zoom}%`}
              </button>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={handleZoomIn}
                className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
              >
                <ZoomIn className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Rotate 90 degrees"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
              >
                <RotateCw className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Toggle transparency grid"
                aria-pressed={checkerboard}
                onClick={() => setCheckerboard((prev) => !prev)}
                className={cn(
                  "grid size-6 cursor-pointer place-items-center rounded-md border transition-colors",
                  checkerboard
                    ? "border-brand/40 bg-brand-soft text-brand-text"
                    : "border-transparent text-muted-ink hover:bg-hover hover:text-ink"
                )}
              >
                <Grid className="size-3.5" aria-hidden="true" />
              </button>
            </>
          )}

          {isSvg && svgViewMode === "source" && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void handleCopySvg()}
              className="h-6 px-2 text-[11px]"
            >
              {copiedSource ? (
                <Check className="size-3 text-brand-text" aria-hidden="true" />
              ) : (
                <Copy className="size-3" aria-hidden="true" />
              )}
              <span>{copiedSource ? "Copied" : "Copy SVG"}</span>
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handlePickImage()}
            className="h-6 px-2 text-[11px]"
          >
            <FolderOpen className="size-3" aria-hidden="true" />
            <span>Open</span>
          </Button>

          {asset?.filePath && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void handleOpenExternal()}
              className="h-6 px-2 text-[11px]"
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Preview</span>
            </Button>
          )}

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

      {/* Main Image / SVG Stage */}
      {isSvg && svgViewMode === "source" && asset?.textContent !== undefined ? (
        <ScrollArea className="min-h-0 flex-1 bg-inset">
          <pre
            data-testid="image-svg-source"
            className="m-0 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-body select-text"
          >
            {asset.textContent}
          </pre>
        </ScrollArea>
      ) : (
        <div
          data-testid="image-stage"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={
            checkerboard
              ? {
                  backgroundImage:
                    "linear-gradient(45deg, var(--bg-raised) 25%, transparent 25%), linear-gradient(-45deg, var(--bg-raised) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg-raised) 75%), linear-gradient(-45deg, transparent 75%, var(--bg-raised) 75%)",
                  backgroundSize: "16px 16px",
                  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
                }
              : undefined
          }
          className={cn(
            "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-inset p-5",
            zoom !== "fit" && (dragging ? "cursor-grabbing" : "cursor-grab")
          )}
        >
          <img
            data-testid="image-preview-element"
            src={imageSrc}
            alt={displayName}
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNaturalSize({
                  width: el.naturalWidth,
                  height: el.naturalHeight,
                })
              }
            }}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) rotate(${rotation}deg) scale(${zoom === "fit" ? 1 : zoom / 100})`,
            }}
            className={cn(
              "rounded border border-hairline shadow-rayu-2 transition-transform duration-100",
              zoom === "fit"
                ? "max-h-full max-w-full object-contain"
                : "max-w-none"
            )}
          />
        </div>
      )}

      {/* Metadata Status Strip */}
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-hairline bg-chrome px-3 font-mono text-[10.5px] text-muted-ink tabular-nums">
        {asset?.filePath ? (
          <button
            type="button"
            title="Reveal file in system file manager"
            onClick={() => void ipcClient.native.revealInFinder(asset.filePath)}
            className="min-w-0 cursor-pointer truncate text-left transition-colors hover:text-ink"
          >
            {asset.filePath}
          </button>
        ) : (
          <span className="truncate">In-memory image attachment</span>
        )}
        <span className="flex-1" />
        {naturalSize ? (
          <span>
            {naturalSize.width} × {naturalSize.height} px
          </span>
        ) : null}
        {asset ? <span>{formatByteSize(asset.sizeBytes)}</span> : null}
      </div>
    </div>
  )
}
