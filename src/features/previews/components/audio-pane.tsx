import * as React from "react"
import {
  ChevronDown,
  ExternalLink,
  FolderOpen,
  List,
  Loader2,
  Music,
  Pause,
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

export interface AudioPaneProps {
  className?: string
}

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const
const WAVEFORM_BARS = [
  24, 42, 68, 52, 86, 62, 40, 76, 94, 58, 46, 82, 70, 36, 64, 88, 54, 44, 78,
  92, 60, 48, 72, 84, 50, 38, 66, 74, 46, 30, 56, 40,
]

export function AudioPane({ className }: AudioPaneProps) {
  const activeMediaFilePath = useAppStore((s) => s.activeMediaFilePath)
  const openAudioFile = useAppStore((s) => s.openAudioFile)
  const closeDocumentToContext = useAppStore((s) => s.closeDocumentToContext)

  const audioRef = React.useRef<HTMLAudioElement | null>(null)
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
            message: `Audio preview requires desktop media bridge (${targetPath})`,
          })
          return
        }
        setAsset(descriptor)
        setLoadedPath(targetPath)
        setErrorState(null)
        setIsPlaying(false)
        setCurrentTime(0)
        setDuration(0)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setErrorState({
          path: targetPath,
          message:
            err instanceof Error
              ? err.message
              : `Could not open audio: ${targetPath}`,
        })
      })

    return () => {
      cancelled = true
    }
  }, [isAlreadyLoaded, trimmedPath])

  const togglePlay = () => {
    const el = audioRef.current
    if (!el) return
    if (el.paused) {
      void el.play().catch(() => {
        toast.error("Unable to play audio file")
      })
    } else {
      el.pause()
    }
  }

  const seekBy = (deltaSec: number) => {
    const el = audioRef.current
    if (!el) return
    const next = Math.max(
      0,
      Math.min(el.duration || duration || 0, el.currentTime + deltaSec)
    )
    el.currentTime = next
    setCurrentTime(next)
  }

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number.parseFloat(e.target.value)
    if (!Number.isFinite(val)) return
    setCurrentTime(val)
    if (audioRef.current) audioRef.current.currentTime = val
  }

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number.parseFloat(e.target.value)
    if (!Number.isFinite(val)) return
    setVolume(val)
    setIsMuted(val === 0)
    if (audioRef.current) {
      audioRef.current.volume = val
      audioRef.current.muted = val === 0
    }
  }

  const toggleMute = () => {
    const nextMuted = !isMuted
    setIsMuted(nextMuted)
    if (audioRef.current) audioRef.current.muted = nextMuted
  }

  const applyRate = (rate: number) => {
    setPlaybackRate(rate)
    if (audioRef.current) audioRef.current.playbackRate = rate
  }

  const toggleLoop = () => {
    setLoop((prev) => {
      const next = !prev
      if (audioRef.current) audioRef.current.loop = next
      return next
    })
  }

  const handlePickAudio = async () => {
    try {
      const picked = await ipcClient.media.pick("audio")
      if (!picked) return
      setAsset(picked)
      setLoadedPath(picked.filePath)
      setErrorState(null)
      openAudioFile(picked.filePath, picked.fileName)
      toast(`Opened audio: ${picked.fileName}`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to open audio file"
      )
    }
  }

  const handleOpenExternal = async () => {
    if (!asset?.filePath) return
    const res = await ipcClient.native.openPath(asset.filePath)
    if (res.ok) {
      toast(`Opened ${asset.fileName} in default audio player`)
    } else {
      toast.error(res.error ?? "Could not launch audio player")
    }
  }

  if (isLoading && !asset) {
    return (
      <div
        data-testid="audio-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2 className="size-5 animate-spin text-brand-text" aria-hidden="true" />
        <span>Loading audio stream...</span>
      </div>
    )
  }

  if (!asset) {
    return (
      <div
        data-testid="audio-pane"
        data-empty="true"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-tech-sh-bg text-tech-sh-fg">
          <Music className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          {loadError ? "Unable to open audio" : "No audio file open yet"}
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          {loadError ??
            "Click any .mp3, .wav, .m4a, .ogg, or .flac file in chat or pick an audio file to play it inline."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="audio-empty-open-btn"
          onClick={() => void handlePickAudio()}
        >
          <FolderOpen className="size-3.5" aria-hidden="true" />
          <span>Open audio</span>
        </Button>
      </div>
    )
  }

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0

  return (
    <div
      data-testid="audio-pane"
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-pane text-ink select-none",
        className
      )}
    >
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-chrome px-3 py-2">
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-tech-sh-bg text-tech-sh-fg"
        >
          <Music className="size-3" strokeWidth={1.85} />
        </span>
        <span
          data-testid="audio-file-name"
          className="min-w-0 truncate text-xs font-semibold text-ink"
        >
          {asset.fileName}
        </span>
        <span className="rounded-full border border-hairline bg-inset px-2 py-0.5 font-mono text-[10px] text-muted-ink uppercase">
          {asset.ext.replace(/^\./, "") || "audio"}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handlePickAudio()}
            className="h-6 px-2 text-[11px]"
          >
            <FolderOpen className="size-3" aria-hidden="true" />
            <span>Open</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleOpenExternal()}
            className="h-6 px-2 text-[11px]"
          >
            <ExternalLink className="size-3" aria-hidden="true" />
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

      {/* Studio Player Card */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-canvas p-6">
        <div className="flex w-full max-w-[440px] flex-col gap-5 rounded-2xl border border-premium bg-pane p-6 shadow-bevel-card">
          <audio
            ref={audioRef}
            key={asset.mediaUrl}
            data-testid="audio-player-element"
            src={asset.mediaUrl}
            preload="metadata"
            loop={loop}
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
            }}
          />

          <div className="flex items-center gap-3.5">
            <div className="grid size-12 shrink-0 place-items-center rounded-xl border border-hairline bg-tech-sh-bg text-tech-sh-fg shadow-bevel-surface">
              <Music className="size-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-ink">
                {asset.fileName}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-ink tabular-nums">
                {asset.mime} · {formatByteSize(asset.sizeBytes)}
              </div>
            </div>
          </div>

          {/* Interactive Waveform Bar Strip */}
          <div
            aria-hidden="true"
            className="flex h-16 items-end justify-between gap-1 rounded-xl border border-hairline bg-inset px-3 py-3"
          >
            {WAVEFORM_BARS.map((heightPct, idx) => {
              const barRatio = idx / (WAVEFORM_BARS.length - 1)
              const isPassed = barRatio <= progressRatio
              return (
                <button
                  key={idx}
                  type="button"
                  tabIndex={-1}
                  onClick={() => {
                    if (duration > 0) {
                      const target = barRatio * duration
                      setCurrentTime(target)
                      if (audioRef.current) audioRef.current.currentTime = target
                    }
                  }}
                  style={{ height: `${heightPct}%` }}
                  className={cn(
                    "w-1.5 cursor-pointer rounded-full transition-colors",
                    isPassed ? "bg-brand" : "bg-active hover:bg-muted-ink"
                  )}
                />
              )
            })}
          </div>

          {/* Scrubber */}
          <div className="flex flex-col gap-1.5">
            <input
              type="range"
              aria-label="Seek audio timeline"
              min={0}
              max={duration > 0 ? duration : 100}
              step={0.1}
              value={Math.min(currentTime, duration > 0 ? duration : 100)}
              onChange={handleSeek}
              className="h-1.5 w-full cursor-pointer accent-brand"
            />
            <div className="flex items-center justify-between font-mono text-[11px] text-muted-ink tabular-nums">
              <span>{formatMediaTime(currentTime)}</span>
              <span>{formatMediaTime(duration)}</span>
            </div>
          </div>

          {/* Transport Controls */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label={isMuted ? "Unmute audio" : "Mute audio"}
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
                aria-label="Audio volume"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                className="h-1 w-16 cursor-pointer accent-brand"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Skip back 10 seconds"
                onClick={() => seekBy(-10)}
                className="grid size-8 cursor-pointer place-items-center rounded-full border border-hairline bg-raised text-muted-ink hover:bg-hover hover:text-ink"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={isPlaying ? "Pause audio" : "Play audio"}
                data-testid="audio-play-toggle"
                onClick={togglePlay}
                className="grid size-10 cursor-pointer place-items-center rounded-full bg-brand text-brand-ink shadow-bevel-primary transition-colors hover:bg-brand-bright"
              >
                {isPlaying ? (
                  <Pause className="size-4" aria-hidden="true" />
                ) : (
                  <Play className="size-4 translate-x-px" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                aria-label="Skip forward 10 seconds"
                onClick={() => seekBy(10)}
                className="grid size-8 cursor-pointer place-items-center rounded-full border border-hairline bg-raised text-muted-ink hover:bg-hover hover:text-ink"
              >
                <RotateCw className="size-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    data-testid="audio-speed-trigger"
                    className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded-md border border-hairline bg-raised px-2 font-mono text-[11px] text-ink hover:bg-hover tabular-nums"
                  >
                    <span>{playbackRate}x</span>
                    <ChevronDown className="size-2.5 text-muted-ink" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-24">
                  {PLAYBACK_RATES.map((rate) => (
                    <DropdownMenuItem key={rate} onClick={() => applyRate(rate)}>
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
            </div>
          </div>
        </div>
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
