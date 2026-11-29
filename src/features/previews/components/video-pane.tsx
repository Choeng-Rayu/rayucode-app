import * as React from "react"
import {
  Camera,
  ChevronDown,
  ExternalLink,
  Film,
  FolderOpen,
  List,
  Loader2,
  Maximize2,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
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

import { formatByteSize, formatMediaTime } from "../utils/media-format"

export interface VideoPaneProps {
  className?: string
}

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const

export function VideoPane({ className }: VideoPaneProps) {
  const activeMediaFilePath = useAppStore((s) => s.activeMediaFilePath)
  const openVideoFile = useAppStore((s) => s.openVideoFile)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)

  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const [asset, setAsset] = React.useState<MediaAssetDescriptor | null>(null)
  const [loadedPath, setLoadedPath] = React.useState<string | null>(null)
  const [errorState, setErrorState] = React.useState<{
    path: string
    message: string
  } | null>(null)

  const [isPlaying, setIsPlaying] = React.useState(false)
  const [currentTime, setCurrentTime] = React.useState(0)
  const [duration, setDuration] = React.useState(0)
  const [volume, setVolume] = React.useState(1)
  const [isMuted, setIsMuted] = React.useState(false)
  const [playbackRate, setPlaybackRate] = React.useState<number>(1)
  const [loop, setLoop] = React.useState(false)
  const [dimensions, setDimensions] = React.useState<{
    width: number
    height: number
  } | null>(null)
  const [playbackError, setPlaybackError] = React.useState<string | null>(null)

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
            message: `Video preview requires desktop media bridge (${targetPath})`,
          })
          return
        }
        setAsset(descriptor)
        setLoadedPath(targetPath)
        setErrorState(null)
        setPlaybackError(null)
        setIsPlaying(false)
        setCurrentTime(0)
        setDuration(0)
        setDimensions(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setErrorState({
          path: targetPath,
          message:
            err instanceof Error
              ? err.message
              : `Could not open video: ${targetPath}`,
        })
      })

    return () => {
      cancelled = true
    }
  }, [isAlreadyLoaded, trimmedPath])

  const togglePlay = React.useCallback(() => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      void el.play().catch(() => {
        toast.error("Unable to start video playback")
      })
    } else {
      el.pause()
    }
  }, [])

  const seekBy = React.useCallback((deltaSec: number) => {
    const el = videoRef.current
    if (!el) return
    const next = Math.max(
      0,
      Math.min(el.duration || duration || 0, el.currentTime + deltaSec)
    )
    el.currentTime = next
    setCurrentTime(next)
  }, [duration])

  const handleSeekSlider = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = videoRef.current
    const val = Number.parseFloat(e.target.value)
    if (!Number.isFinite(val)) return
    setCurrentTime(val)
    if (el) el.currentTime = val
  }

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = videoRef.current
    const val = Number.parseFloat(e.target.value)
    if (!Number.isFinite(val)) return
    setVolume(val)
    setIsMuted(val === 0)
    if (el) {
      el.volume = val
      el.muted = val === 0
    }
  }

  const toggleMute = () => {
    const el = videoRef.current
    const nextMuted = !isMuted
    setIsMuted(nextMuted)
    if (el) el.muted = nextMuted
  }

  const applyPlaybackRate = (rate: number) => {
    setPlaybackRate(rate)
    if (videoRef.current) {
      videoRef.current.playbackRate = rate
    }
  }

  const toggleLoop = () => {
    setLoop((prev) => {
      const next = !prev
      if (videoRef.current) videoRef.current.loop = next
      return next
    })
  }

  const handleFullscreen = () => {
    const el = videoRef.current
    if (!el) return
    if (typeof el.requestFullscreen === "function") {
      void el.requestFullscreen().catch(() => {})
    }
  }

  const handlePictureInPicture = async () => {
    const el = videoRef.current as
      | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
      | null
    if (!el || typeof el.requestPictureInPicture !== "function") {
      toast("Picture-in-Picture unavailable for this video")
      return
    }
    try {
      await el.requestPictureInPicture()
    } catch {
      toast("Could not start Picture-in-Picture")
    }
  }

  const handleSnapshotFrame = () => {
    const el = videoRef.current
    if (!el || el.videoWidth === 0 || el.videoHeight === 0) {
      toast("Wait for a video frame to load before capturing")
      return
    }
    try {
      const canvas = document.createElement("canvas")
      canvas.width = el.videoWidth
      canvas.height = el.videoHeight
      const ctx = canvas.getContext("2d")
      if (!ctx) return
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
      const dataUrl = canvas.toDataURL("image/png")
      useAppStore
        .getState()
        .openImageDataUrl(
          dataUrl,
          `${asset?.fileName ?? "video"} @ ${formatMediaTime(currentTime)}`
        )
      toast(`Captured frame at ${formatMediaTime(currentTime)}`)
    } catch {
      toast.error("Could not capture video frame")
    }
  }

  const handlePickVideo = async () => {
    try {
      const picked = await ipcClient.media.pick("video")
      if (!picked) return
      setAsset(picked)
      setLoadedPath(picked.filePath)
      setErrorState(null)
      setPlaybackError(null)
      openVideoFile(picked.filePath, picked.fileName)
      toast(`Opened video: ${picked.fileName}`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to open video file"
      )
    }
  }

  const handleOpenExternal = async () => {
    if (!asset?.filePath) return
    const res = await ipcClient.native.openPath(asset.filePath)
    if (res.ok) {
      toast(`Opened ${asset.fileName} in system player`)
    } else {
      toast.error(res.error ?? "Could not launch system media player")
    }
  }

  const handleRevealInFinder = async () => {
    if (!asset?.filePath) return
    await ipcClient.native.revealInFinder(asset.filePath)
  }

  if (isLoading && !asset) {
    return (
      <div
        data-testid="video-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2 className="size-5 animate-spin text-code-type" aria-hidden="true" />
        <span>Loading video stream...</span>
      </div>
    )
  }

  if (!asset) {
    return (
      <div
        data-testid="video-pane"
        data-empty="true"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-tech-md-bg text-tech-md-fg">
          <Film className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          {loadError ? "Unable to open video" : "No video open yet"}
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          {loadError ??
            "Click any .mp4, .webm, .mov, or .mkv path in chat or pick a local video to play it inline."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="video-empty-open-btn"
          onClick={() => void handlePickVideo()}
        >
          <FolderOpen className="size-3.5" aria-hidden="true" />
          <span>Open video</span>
        </Button>
      </div>
    )
  }

  const handlePaneKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.tagName === "BUTTON" ||
        target.isContentEditable)
    ) {
      return
    }
    if (e.key === " " || e.key === "k" || e.key === "K") {
      e.preventDefault()
      togglePlay()
    } else if (e.key === "ArrowLeft") {
      e.preventDefault()
      seekBy(-5)
    } else if (e.key === "ArrowRight") {
      e.preventDefault()
      seekBy(5)
    } else if (e.key === "m" || e.key === "M") {
      e.preventDefault()
      toggleMute()
    }
  }

  return (
    <div
      data-testid="video-pane"
      tabIndex={0}
      onKeyDown={handlePaneKeyDown}
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-pane text-ink select-none focus:outline-none",
        className
      )}
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-chrome px-3 py-2">
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-tech-md-bg text-tech-md-fg"
        >
          <Film className="size-3" strokeWidth={1.85} />
        </span>
        <span
          data-testid="video-file-name"
          className="min-w-0 truncate text-xs font-semibold text-ink"
        >
          {asset.fileName}
        </span>
        <span className="rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[10px] text-muted-ink uppercase">
          {asset.ext.replace(/^\./, "") || "video"}
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={handleSnapshotFrame}
            className="h-6 px-2 text-[11px]"
          >
            <Camera className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Frame</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="video-open-file-btn"
            onClick={() => void handlePickVideo()}
            className="h-6 px-2 text-[11px]"
          >
            <FolderOpen className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Open</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="video-open-external-btn"
            onClick={() => void handleOpenExternal()}
            className="h-6 px-2 text-[11px]"
          >
            <ExternalLink className="size-3" strokeWidth={1.65} aria-hidden="true" />
            <span>Player</span>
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

      {/* Video Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-inset p-4">
        {playbackError ? (
          <div
            data-testid="video-playback-error"
            className="flex max-w-[360px] flex-col items-center gap-3 rounded-xl border border-hairline bg-pane p-5 text-center shadow-bevel-card"
          >
            <Film className="size-6 text-warn" aria-hidden="true" />
            <div className="text-xs font-medium text-ink">
              Codec not supported inline
            </div>
            <p className="text-[11.5px] leading-relaxed text-muted-ink">
              {playbackError}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="xs"
                onClick={() => void handleOpenExternal()}
              >
                <ExternalLink className="size-3" aria-hidden="true" />
                <span>Open in system player</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void handleRevealInFinder()}
              >
                <span>Reveal file</span>
              </Button>
            </div>
          </div>
        ) : (
          <video
            ref={videoRef}
            key={asset.mediaUrl}
            data-testid="video-player-element"
            src={asset.mediaUrl}
            preload="metadata"
            playsInline
            loop={loop}
            onClick={togglePlay}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget
              setDuration(el.duration || 0)
              el.playbackRate = playbackRate
              el.volume = volume
              el.muted = isMuted
              if (el.videoWidth > 0 && el.videoHeight > 0) {
                setDimensions({ width: el.videoWidth, height: el.videoHeight })
              }
            }}
            onError={() =>
              setPlaybackError(
                `Chromium could not decode ${asset.fileName}. Launch it in your default OS media player instead.`
              )
            }
            className="max-h-full max-w-full cursor-pointer rounded-lg border border-hairline bg-canvas shadow-rayu-2"
          />
        )}
      </div>

      {/* Precision Playback Controls Deck */}
      <div className="flex shrink-0 flex-col gap-2 border-t border-hairline bg-chrome px-3.5 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="w-11 font-mono text-[11px] text-ink tabular-nums">
            {formatMediaTime(currentTime)}
          </span>
          <input
            type="range"
            aria-label="Seek video timeline"
            min={0}
            max={duration > 0 ? duration : 100}
            step={0.05}
            value={Math.min(currentTime, duration > 0 ? duration : 100)}
            onChange={handleSeekSlider}
            className="h-1.5 flex-1 cursor-pointer accent-brand"
          />
          <span className="w-11 text-right font-mono text-[11px] text-muted-ink tabular-nums">
            {formatMediaTime(duration)}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label={isPlaying ? "Pause video" : "Play video"}
              data-testid="video-play-toggle"
              onClick={togglePlay}
              className="grid size-7 cursor-pointer place-items-center rounded-md bg-brand text-brand-ink transition-colors hover:bg-brand-bright"
            >
              {isPlaying ? (
                <Pause className="size-3.5" aria-hidden="true" />
              ) : (
                <Play className="size-3.5 translate-x-px" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              aria-label="Skip back 5 seconds"
              onClick={() => seekBy(-5)}
              className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Skip forward 5 seconds"
              onClick={() => seekBy(5)}
              className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
            >
              <RotateCw className="size-3.5" aria-hidden="true" />
            </button>

            <span className="mx-1 h-4 w-px bg-hairline" aria-hidden="true" />

            <button
              type="button"
              aria-label={isMuted ? "Unmute video" : "Mute video"}
              onClick={toggleMute}
              className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="size-3.5" aria-hidden="true" />
              ) : (
                <Volume2 className="size-3.5" aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              aria-label="Video volume"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              onChange={handleVolumeChange}
              className="h-1 w-16 cursor-pointer accent-brand"
            />
          </div>

          <div className="flex items-center gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="video-speed-trigger"
                  className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded-md border border-hairline bg-raised px-2 font-mono text-[11px] text-ink hover:bg-hover tabular-nums"
                >
                  <span>{playbackRate}x</span>
                  <ChevronDown className="size-2.5 text-muted-ink" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-24">
                {PLAYBACK_RATES.map((rate) => (
                  <DropdownMenuItem
                    key={rate}
                    onClick={() => applyPlaybackRate(rate)}
                  >
                    <span className="font-mono tabular-nums">{rate}x</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <button
              type="button"
              aria-label="Toggle loop"
              aria-pressed={loop}
              onClick={toggleLoop}
              className={cn(
                "grid size-6 cursor-pointer place-items-center rounded-md border transition-colors",
                loop
                  ? "border-brand bg-brand-soft text-brand-text"
                  : "border-transparent text-muted-ink hover:bg-hover hover:text-ink"
              )}
            >
              <Repeat className="size-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label="Picture in Picture"
              onClick={() => void handlePictureInPicture()}
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
            >
              <PictureInPicture2 className="size-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label="Fullscreen video"
              onClick={handleFullscreen}
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-ink hover:bg-hover hover:text-ink"
            >
              <Maximize2 className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Status Bar */}
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-hairline bg-pane px-3 font-mono text-[10.5px] text-muted-ink tabular-nums">
        <button
          type="button"
          title="Reveal file in system file manager"
          onClick={() => void handleRevealInFinder()}
          className="min-w-0 cursor-pointer truncate text-left transition-colors hover:text-ink"
        >
          {asset.filePath}
        </button>
        <span className="flex-1" />
        {dimensions ? (
          <span>
            {dimensions.width} × {dimensions.height}
          </span>
        ) : null}
        <span>{formatByteSize(asset.sizeBytes)}</span>
      </div>
    </div>
  )
}
