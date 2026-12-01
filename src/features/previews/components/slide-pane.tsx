import * as React from "react"
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  LayoutGrid,
  Loader2,
  Maximize2,
  MessageSquare,
  Plus,
  Presentation,
  Save,
  Sparkles,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  useAppStore,
  type SlideDeckState,
  type SlideItem,
} from "@/lib/app-store"
import {
  ipcClient,
  type OfficePowerPointDeckPayload,
} from "@/lib/ipc-client"
import { cn } from "@/lib/utils"

export interface SlidePaneProps {
  className?: string
}

type SlideZoomOption = "fit" | "75" | "100" | "125"

function payloadToSlideDeck(payload: OfficePowerPointDeckPayload): SlideDeckState {
  const slides: SlideItem[] = payload.slides.map((s, idx) => ({
    id: s.id ?? `pptx_slide_${idx + 1}`,
    kicker: s.kicker ?? `Slide ${idx + 1}`,
    title: s.title,
    subtitle: s.subtitle ?? "",
    body: s.body ?? "",
    ...(s.bullets && s.bullets.length > 0 ? { bullets: s.bullets } : {}),
    ...(s.metrics && s.metrics.length > 0
      ? {
          metrics: s.metrics.map((m) => ({
            label: m.label,
            value: m.value,
            note: m.note ?? "",
          })),
        }
      : {}),
    ...(s.tables && s.tables.length > 0 ? { tables: s.tables } : {}),
    ...(s.images && s.images.length > 0 ? { images: s.images } : {}),
    ...(s.notes ? { notes: s.notes } : {}),
    layout: s.layout ?? (idx === 0 ? "cover" : "bullets"),
  }))

  return {
    title: payload.title,
    templateName: payload.fileName,
    filePath: payload.filePath,
    ...(payload.author ? { author: payload.author } : {}),
    ...(payload.aspectRatio ? { aspectRatio: payload.aspectRatio } : {}),
    ...(payload.generatedBy ? { generatedBy: payload.generatedBy } : {}),
    ...(payload.mtimeMs !== undefined ? { mtimeMs: payload.mtimeMs } : {}),
    activeSlideIndex: 0,
    slides,
  }
}

function slidesSignature(deck: SlideDeckState | null): string {
  return deck ? JSON.stringify([deck.title, deck.slides]) : ""
}

function toSlideSpecs(deck: SlideDeckState) {
  return deck.slides.map((s) => ({
    id: s.id,
    kicker: s.kicker,
    title: s.title,
    subtitle: s.subtitle,
    body: s.body,
    bullets: s.bullets,
    metrics: s.metrics,
    tables: s.tables,
    images: s.images,
    notes: s.notes,
    layout:
      s.layout === "cover" || s.layout === "scorecard" || s.layout === "bullets"
        ? s.layout
        : ("bullets" as const),
  }))
}

export function SlidePane({ className }: SlidePaneProps) {
  const slideDeck = useAppStore((s) => s.slideDeck)
  const activeSlideFilePath = useAppStore((s) => s.activeSlideFilePath)
  const setSlideDeck = useAppStore((s) => s.setSlideDeck)
  const setActiveSlideIndex = useAppStore((s) => s.setActiveSlideIndex)
  const updateSlide = useAppStore((s) => s.updateSlide)
  const addSlide = useAppStore((s) => s.addSlide)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const setPendingStreamPrompt = useAppStore((s) => s.setPendingStreamPrompt)

  const [zoomMode, setZoomMode] = React.useState<SlideZoomOption>("fit")
  const [showNotes, setShowNotes] = React.useState(false)
  const [showThumbnails, setShowThumbnails] = React.useState(false)
  const [isPresenting, setIsPresenting] = React.useState(false)
  const [requestEditsOpen, setRequestEditsOpen] = React.useState(false)
  const [editPrompt, setEditPrompt] = React.useState("")
  const [isSaving, setIsSaving] = React.useState(false)
  const [editingField, setEditingField] = React.useState<
    "title" | "subtitle" | "body" | null
  >(null)
  const [lastLoadedRequestPath, setLastLoadedRequestPath] = React.useState<
    string | null
  >(null)
  const [loadErrorState, setLoadErrorState] = React.useState<{
    path: string
    message: string
  } | null>(null)
  const [saveConflict, setSaveConflict] = React.useState(false)
  // Snapshot of the deck as last loaded or saved, to know whether there are edits.
  // Every setSlideDeck (disk load, save, agent artifact) bumps the version and
  // resets the snapshot; in-pane edits go through updateSlide/addSlide instead.
  const slideDeckVersion = useAppStore((s) => s.slideDeckVersion)
  const [baseline, setBaseline] = React.useState(() => ({
    version: slideDeckVersion,
    sig: slidesSignature(slideDeck),
  }))
  if (slideDeckVersion !== baseline.version) {
    setBaseline({ version: slideDeckVersion, sig: slidesSignature(slideDeck) })
    setSaveConflict(false)
  }
  const isDirty = Boolean(slideDeck) && slidesSignature(slideDeck) !== baseline.sig
  const isExternalDeck = slideDeck?.generatedBy === "external"

  const trimmedSlidePath = activeSlideFilePath?.trim() ?? ""
  const isAlreadyLoaded = Boolean(
    trimmedSlidePath &&
      (lastLoadedRequestPath === trimmedSlidePath ||
        slideDeck?.filePath === trimmedSlidePath)
  )
  const loadError =
    loadErrorState &&
    (!trimmedSlidePath || loadErrorState.path === trimmedSlidePath)
      ? loadErrorState.message
      : null
  const isLoadingFile = Boolean(
    trimmedSlidePath &&
      !isAlreadyLoaded &&
      loadErrorState?.path !== trimmedSlidePath
  )

  // Load real .pptx from disk whenever activeSlideFilePath points to a workspace/local presentation
  React.useEffect(() => {
    const targetPath = trimmedSlidePath
    if (!targetPath || isAlreadyLoaded) return

    let cancelled = false
    void ipcClient.office
      .readPowerPoint(targetPath)
      .then((loaded) => {
        if (cancelled) return
        if (loaded && loaded.slides.length > 0) {
          setSlideDeck(payloadToSlideDeck(loaded))
          setLastLoadedRequestPath(targetPath)
          setLoadErrorState(null)
        } else {
          setLoadErrorState({
            path: targetPath,
            message: `Could not read presentation slides from ${targetPath}`,
          })
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoadErrorState({
          path: targetPath,
          message:
            err instanceof Error
              ? err.message
              : `Failed to open ${targetPath}`,
        })
      })

    return () => {
      cancelled = true
    }
  }, [isAlreadyLoaded, setSlideDeck, trimmedSlidePath])

  const slides = React.useMemo(() => slideDeck?.slides ?? [], [slideDeck])
  const activeIndex = Math.max(
    0,
    Math.min(slideDeck?.activeSlideIndex ?? 0, Math.max(0, slides.length - 1))
  )
  const activeSlide: SlideItem | undefined = slides[activeIndex]

  const goPrev = React.useCallback(() => {
    setActiveSlideIndex(Math.max(0, activeIndex - 1))
  }, [activeIndex, setActiveSlideIndex])

  const goNext = React.useCallback(() => {
    setActiveSlideIndex(Math.min(slides.length - 1, activeIndex + 1))
  }, [activeIndex, setActiveSlideIndex, slides.length])

  React.useEffect(() => {
    if (!isPresenting) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        setIsPresenting(false)
      } else if (
        e.key === "ArrowRight" ||
        e.key === "ArrowDown" ||
        e.key === " "
      ) {
        e.preventDefault()
        goNext()
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault()
        goPrev()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [goNext, goPrev, isPresenting])

  const handleOpenRealPptxFile = async () => {
    try {
      const loaded = await ipcClient.office.pickPowerPointFile()
      if (!loaded) return
      const nextDeck = payloadToSlideDeck(loaded)
      setSlideDeck(nextDeck)
      setLastLoadedRequestPath(loaded.filePath)
      setLoadErrorState(null)
      useAppStore.getState().openSlideFile(loaded.filePath, loaded.fileName)
      toast(`Opened PowerPoint deck: ${loaded.fileName} (${loaded.slideCount} slides)`)
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to open PowerPoint file"
      )
    }
  }

  const adoptSavedDeck = async (savedPath: string) => {
    const prevIndex = slideDeck?.activeSlideIndex ?? 0
    try {
      const loaded = await ipcClient.office.readPowerPoint(savedPath)
      if (loaded && loaded.slides.length > 0) {
        const next = payloadToSlideDeck(loaded)
        next.activeSlideIndex = Math.min(prevIndex, next.slides.length - 1)
        setSlideDeck(next)
        setLastLoadedRequestPath(savedPath)
        return
      }
    } catch {
      // Fall through: keep the edited deck but point it at the saved file.
    }
    if (!slideDeck) return
    const savedName = savedPath.split(/[\\/]/).pop() || slideDeck.templateName
    setSlideDeck({ ...slideDeck, filePath: savedPath, templateName: savedName })
    setLastLoadedRequestPath(savedPath)
  }

  const handleSavePptxFile = async (
    options: { overwrite?: boolean } = {}
  ): Promise<string | null> => {
    if (!slideDeck || isSaving) return null
    setIsSaving(true)
    try {
      const res = await ipcClient.office.createPowerPoint({
        filePath: slideDeck.filePath,
        fileName: slideDeck.templateName.replace(/\.pptx$/i, ""),
        title: slideDeck.title,
        slides: toSlideSpecs(slideDeck),
        ...(slideDeck.filePath && slideDeck.mtimeMs !== undefined && !options.overwrite
          ? { expectedMtimeMs: slideDeck.mtimeMs }
          : {}),
      })
      if (res.conflict) {
        setSaveConflict(true)
        toast.error("File changed on disk. Reload it or overwrite.")
        return null
      }
      if (res.ok) {
        setSaveConflict(false)
        await adoptSavedDeck(res.filePath)
        useAppStore
          .getState()
          .openSlideFile(res.filePath, res.filePath.split(/[\\/]/).pop() || undefined)
        if (res.savedAsCopy) {
          toast(
            `Saved a RayuCode copy to ${res.filePath}. The original deck keeps its theme and is unchanged.`
          )
        } else {
          toast.success(`Saved ${res.slideCount} slides to ${res.filePath}`)
        }
        return res.filePath
      }
      toast.error("Failed to save PowerPoint presentation")
      return null
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save PowerPoint file"
      )
      return null
    } finally {
      setIsSaving(false)
    }
  }

  const handleReloadFromDisk = async () => {
    const target = slideDeck?.filePath
    if (!target) return
    try {
      const loaded = await ipcClient.office.readPowerPoint(target)
      if (!loaded) return
      const next = payloadToSlideDeck(loaded)
      setSlideDeck(next)
      setSaveConflict(false)
      toast(`Reloaded ${loaded.fileName} from disk`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reload presentation")
    }
  }

  const handleOpenInPowerPoint = async () => {
    if (!slideDeck) return
    let targetPath = slideDeck.filePath
    if (!targetPath || isDirty) {
      const saved = await handleSavePptxFile()
      if (!saved) return
      targetPath = saved
    }
    // The file on disk is current, so PowerPoint opens it without a rewrite.
    const res = await ipcClient.native.openInPowerPoint({
      filePath: targetPath,
      title: slideDeck.title,
      slides: slideDeck.slides,
    })
    if (res.ok) {
      toast(`Opened "${slideDeck.title}" in Microsoft PowerPoint`)
    } else {
      toast.error("Could not launch Microsoft PowerPoint")
    }
  }

  const handleRequestEditSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = editPrompt.trim()
    if (!trimmed || !activeSlide || !slideDeck) return

    if (!activeSessionId) {
      toast.error("Open a conversation first so RayuCode can edit this deck")
      return
    }

    const target = slideDeck.filePath
      ? `the PowerPoint file at ${slideDeck.filePath}`
      : `the presentation "${slideDeck.title}"`
    const prompt = [
      `Edit ${target} (deck title: "${slideDeck.title}").`,
      `Slide ${activeIndex + 1} of ${slides.length}, currently titled "${activeSlide.title}".`,
      `Requested change: ${trimmed}`,
      slideDeck.filePath
        ? `Apply the change, then call create_powerpoint again with file_path "${slideDeck.filePath}" so the updated deck is saved and the Slide Studio refreshes.`
        : "Apply the change, then call create_powerpoint so the updated deck is saved and the Slide Studio refreshes.",
    ].join("\n")

    const activeModel =
      useAppStore.getState().sessionModelInfoBySession[activeSessionId]
        ?.model ?? "Default"
    setPendingStreamPrompt({
      sessionId: activeSessionId,
      prompt,
      modelLabel: activeModel,
    })

    setEditPrompt("")
    setRequestEditsOpen(false)
    toast(`Sent edit request for Slide ${activeIndex + 1} to RayuCode`)
  }

  const zoomScale =
    zoomMode === "75" ? 0.85 : zoomMode === "125" ? 1.08 : 1

  if (isLoadingFile) {
    return (
      <div
        data-testid="slide-pane"
        className={cn(
          "flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 bg-canvas px-6 text-xs text-muted-ink",
          className
        )}
      >
        <Loader2
          className="size-5 animate-spin text-office-ppt"
          aria-hidden="true"
        />
        <span>Loading PowerPoint deck...</span>
      </div>
    )
  }

  if (!slideDeck || !activeSlide) {
    return (
      <div
        data-testid="slide-pane"
        data-empty="true"
        className={cn(
          "relative flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas px-8 text-center text-ink select-none",
          className
        )}
      >
        <span className="grid size-10 place-items-center rounded-xl border border-hairline bg-office-ppt-soft text-office-ppt">
          <Presentation className="size-5" aria-hidden="true" />
        </span>
        <div className="text-[14px] font-medium text-ink">
          {loadError ? "Unable to open presentation" : "No presentation open yet"}
        </div>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-ink">
          {loadError ??
            "Ask RayuCode to create slides or open a .pptx file from your workspace."}
        </p>
        <div className="mt-1 flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="slide-empty-open-btn"
            onClick={() => void handleOpenRealPptxFile()}
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            <span>Open .pptx</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            onClick={() => addSlide({ title: "New Presentation" })}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>New deck</span>
          </Button>
        </div>
      </div>
    )
  }

  const aspectStyle =
    slideDeck.aspectRatio &&
    slideDeck.aspectRatio > 1 &&
    slideDeck.aspectRatio < 2.5
      ? { aspectRatio: String(slideDeck.aspectRatio) }
      : undefined

  return (
    <div
      data-testid="slide-pane"
      className={cn(
        "relative flex min-h-0 flex-1 flex-col bg-canvas text-ink select-none",
        className
      )}
    >
      {/* Top Slide Studio Sub-Header Bar */}
      <div
        style={{
          backgroundColor: "var(--office-ppt-soft)",
          borderColor: "var(--border)",
        }}
        className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3.5"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            style={{
              backgroundColor: "var(--office-ppt)",
              color: "var(--accent-ink)",
            }}
            aria-hidden="true"
            className="grid size-5 shrink-0 place-items-center rounded-[5px] font-mono text-[11px] font-bold"
          >
            P
          </span>
          <span className="truncate text-[13px] font-semibold text-office-ppt">
            Slide
          </span>

          <Popover open={requestEditsOpen} onOpenChange={setRequestEditsOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="slide-request-edits-btn"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-raised px-2.5 py-1 text-xs font-medium text-body transition-colors hover:border-premium-hi hover:bg-hover hover:text-ink"
              >
                <Sparkles
                  className="size-3.5 text-muted-ink"
                  aria-hidden="true"
                />
                <span>Request edits</span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={8}
              className="w-80 rounded-xl border border-premium-hi bg-popover-solid p-3 shadow-rayu-2"
            >
              <form onSubmit={handleRequestEditSubmit} className="space-y-2.5">
                <div className="text-xs font-medium text-ink">
                  Request edits for Slide {activeIndex + 1}
                </div>
                <input
                  type="text"
                  data-testid="slide-request-edits-input"
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  placeholder="Describe layout, copy, or metric changes..."
                  className="flex h-8 w-full rounded-md border border-hairline bg-inset px-2.5 text-xs text-ink placeholder:text-muted-ink outline-none focus:border-brand"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRequestEditsOpen(false)}
                    className="cursor-pointer rounded-md px-2.5 py-1 text-xs text-muted-ink hover:bg-hover hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="cursor-pointer rounded-md bg-brand px-3 py-1 text-xs font-medium text-brand-ink hover:bg-brand-bright"
                  >
                    Apply edit
                  </button>
                </div>
              </form>
            </PopoverContent>
          </Popover>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Slide Thumbnails Rail Toggle */}
          <button
            type="button"
            aria-label="Toggle slide thumbnails"
            aria-pressed={showThumbnails}
            data-testid="slide-thumbnails-toggle"
            onClick={() => setShowThumbnails((prev) => !prev)}
            className={cn(
              "grid size-7 cursor-pointer place-items-center rounded-full border border-hairline bg-raised text-muted-ink transition-colors hover:bg-hover hover:text-ink",
              showThumbnails && "border-brand bg-brand-soft text-brand-text"
            )}
          >
            <LayoutGrid className="size-3.5" aria-hidden="true" />
          </button>

          {/* Speaker Notes Toggle */}
          <button
            type="button"
            aria-label="Toggle speaker notes"
            aria-pressed={showNotes}
            onClick={() => setShowNotes((prev) => !prev)}
            className={cn(
              "grid size-7 cursor-pointer place-items-center rounded-full border border-hairline bg-raised text-muted-ink transition-colors hover:bg-hover hover:text-ink",
              showNotes && "border-brand bg-brand-soft text-brand-text"
            )}
          >
            <MessageSquare className="size-3.5" aria-hidden="true" />
          </button>

          {/* Fit Zoom Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="slide-zoom-trigger"
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-hairline bg-raised px-2.5 text-xs font-medium text-ink transition-colors hover:bg-hover"
              >
                <span>{zoomMode === "fit" ? "Fit" : `${zoomMode}%`}</span>
                <ChevronDown
                  className="size-3 text-muted-ink"
                  aria-hidden="true"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-32">
              <DropdownMenuItem onClick={() => setZoomMode("fit")}>
                Fit to stage
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setZoomMode("75")}>
                75%
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setZoomMode("100")}>
                100%
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setZoomMode("125")}>
                125%
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Present Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="slide-present-trigger"
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-hairline bg-raised px-3 text-xs font-medium text-ink transition-colors hover:bg-hover"
              >
                <span>Present</span>
                <ChevronDown
                  className="size-3 text-muted-ink"
                  aria-hidden="true"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => setIsPresenting(true)}>
                <Maximize2 className="mr-2 size-3.5" aria-hidden="true" />
                <span>Present from current slide</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  setActiveSlideIndex(0)
                  setIsPresenting(true)
                }}
              >
                <Presentation className="mr-2 size-3.5" aria-hidden="true" />
                <span>Present from beginning</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Open / Save / PowerPoint Dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="slide-open-trigger"
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-hairline bg-raised px-3 text-xs font-medium text-ink transition-colors hover:bg-hover"
              >
                <span>Open</span>
                <ChevronDown
                  className="size-3 text-muted-ink"
                  aria-hidden="true"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem
                data-testid="slide-pick-pptx-item"
                onClick={() => void handleOpenRealPptxFile()}
              >
                <FolderOpen className="mr-2 size-3.5" aria-hidden="true" />
                <span>Open .pptx file...</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isSaving}
                onClick={() => void handleSavePptxFile()}
              >
                <Save className="mr-2 size-3.5" aria-hidden="true" />
                <span>{isSaving ? "Saving .pptx..." : "Save .pptx"}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid="open-in-powerpoint-item"
                onClick={() => void handleOpenInPowerPoint()}
              >
                <ExternalLink className="mr-2 size-3.5" aria-hidden="true" />
                <span>Open in Microsoft PowerPoint</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  addSlide()
                  toast("Added new slide to deck")
                }}
              >
                <Plus className="mr-2 size-3.5" aria-hidden="true" />
                <span>Add new slide</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {saveConflict ? (
        <div
          role="alert"
          data-testid="slide-conflict-banner"
          className="flex items-center gap-2 border-b border-warn/30 bg-warn-soft px-3 py-1.5 text-[11px] text-warn"
        >
          <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">
            File changed on disk since you opened it.
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleReloadFromDisk()}
            className="h-6 px-2 text-[11px]"
          >
            Reload
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xs"
            onClick={() => void handleSavePptxFile({ overwrite: true })}
            className="h-6 px-2 text-[11px]"
          >
            Overwrite
          </Button>
        </div>
      ) : isExternalDeck ? (
        <div
          data-testid="slide-external-notice"
          className="truncate border-b border-hairline bg-chrome px-3 py-1 text-[11px] text-muted-ink"
        >
          Text edits save into this deck. Adding or removing slides saves a RayuCode copy, and the
          original keeps its theme.
        </div>
      ) : null}

      {/* Main Content Area: Optional Thumbnail Filmstrip + Slide Stage */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showThumbnails && (
          <aside
            data-testid="slide-thumbnails-rail"
            aria-label="Slide thumbnails"
            className="flex w-44 shrink-0 flex-col gap-2 overflow-y-auto border-r border-hairline bg-chrome p-2.5"
          >
            {slides.map((slide, idx) => {
              const isCurrent = idx === activeIndex
              return (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => setActiveSlideIndex(idx)}
                  className={cn(
                    "group flex cursor-pointer flex-col gap-1 rounded-lg border p-1.5 text-left transition-colors",
                    isCurrent
                      ? "border-brand bg-brand-softer"
                      : "border-hairline bg-pane hover:border-hairline-strong hover:bg-hover"
                  )}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-muted-ink tabular-nums">
                    <span>{String(idx + 1).padStart(2, "0")}</span>
                    {slide.images && slide.images.length > 0 ? (
                      <span className="text-[9px] text-office-ppt">IMG</span>
                    ) : slide.tables && slide.tables.length > 0 ? (
                      <span className="text-[9px] text-info">TBL</span>
                    ) : null}
                  </div>
                  <div
                    style={{
                      backgroundColor: "rgb(255, 255, 255)",
                      color: "rgb(30, 41, 59)",
                    }}
                    className="flex aspect-[16/9] w-full flex-col justify-between overflow-hidden rounded-[3px] border border-hairline-soft p-2"
                  >
                    <div
                      className="line-clamp-2 text-[8.5px] leading-tight font-bold"
                      style={{ color: "rgb(53, 88, 186)" }}
                    >
                      {slide.title}
                    </div>
                    <div
                      className="truncate text-[7px]"
                      style={{ color: "rgb(100, 116, 139)" }}
                    >
                      {slide.subtitle || slide.body || `${slide.bullets?.length ?? 0} points`}
                    </div>
                  </div>
                </button>
              )
            })}
          </aside>
        )}

        {/* Main Slide Stage + Left Vertical Slide Tick Rail */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-7 py-6">
          {/* Left Vertical Tick Indicator Rail */}
          <div
            role="tablist"
            aria-label="Slide navigation rail"
            className="absolute left-2.5 top-1/2 z-10 flex -translate-y-1/2 flex-col items-start gap-2 py-2"
          >
            {Array.from({ length: Math.max(slides.length, 10) }, (_, idx) => {
              const isRealSlide = idx < slides.length
              const isCurrent = idx === activeIndex
              return (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-label={`Slide ${idx + 1}`}
                  aria-selected={isCurrent}
                  onClick={() => {
                    if (isRealSlide) {
                      setActiveSlideIndex(idx)
                    } else {
                      addSlide({
                        title: `Slide ${idx + 1} · Operating Detail`,
                      })
                    }
                  }}
                  className="group flex cursor-pointer items-center py-0.5 focus:outline-none"
                >
                  <span
                    className={cn(
                      "block h-[2px] rounded-full transition-all",
                      isCurrent
                        ? "w-4 bg-ink"
                        : isRealSlide
                          ? "w-2.5 bg-muted-ink/60 group-hover:w-3.5 group-hover:bg-body"
                          : "w-2 bg-muted-ink/25 group-hover:w-3 group-hover:bg-muted-ink/60"
                    )}
                  />
                </button>
              )
            })}
          </div>

          {/* 16:9 Editorial White Slide Canvas */}
          <div
            data-testid="slide-canvas-card"
            style={{
              ...aspectStyle,
              transform: `scale(${zoomScale})`,
              backgroundColor: "rgb(255, 255, 255)",
              color: "rgb(30, 41, 59)",
            }}
            className="relative flex aspect-[16/9] w-full max-w-[660px] flex-col justify-between overflow-hidden rounded-[4px] border border-hairline shadow-rayu-2 transition-transform"
          >
            {/* Top Section: Kicker + Headline */}
            <div className="flex flex-col px-8 pt-7 pb-3">
              {activeSlide.kicker ? (
                <div
                  className="mb-2 text-[10px] font-medium"
                  style={{ color: "rgb(148, 163, 184)" }}
                >
                  {activeSlide.kicker}
                </div>
              ) : null}

              {editingField === "title" ? (
                <input
                  type="text"
                  autoFocus
                  value={activeSlide.title}
                  onChange={(e) =>
                    updateSlide(activeSlide.id, { title: e.target.value })
                  }
                  onBlur={() => setEditingField(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setEditingField(null)
                  }}
                  style={{ color: "rgb(53, 88, 186)" }}
                  className="w-full border-b border-info bg-transparent text-[24px] leading-[1.16] font-bold tracking-tight outline-none"
                />
              ) : (
                <h2
                  onClick={() => setEditingField("title")}
                  title="Click to edit slide title"
                  style={{ color: "rgb(53, 88, 186)" }}
                  className="max-w-[92%] cursor-text text-[24px] leading-[1.16] font-bold tracking-tight"
                >
                  {activeSlide.title}
                </h2>
              )}
            </div>

            {/* Full-bleed horizontal rule */}
            <div
              className="h-px w-full shrink-0"
              style={{ backgroundColor: "rgb(203, 213, 225)" }}
            />

            {/* Bottom Section: Subtitle + Body / Metrics / Bullets / Tables / Embedded Images */}
            <div className="flex min-h-0 flex-1 flex-col justify-start overflow-y-auto px-8 pt-3.5 pb-5">
              {editingField === "subtitle" ? (
                <input
                  type="text"
                  autoFocus
                  value={activeSlide.subtitle}
                  onChange={(e) =>
                    updateSlide(activeSlide.id, { subtitle: e.target.value })
                  }
                  onBlur={() => setEditingField(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setEditingField(null)
                  }}
                  style={{ color: "rgb(37, 71, 169)" }}
                  className="mb-1.5 w-56 border-b border-info bg-transparent text-[10.5px] font-bold outline-none"
                />
              ) : activeSlide.subtitle ? (
                <div
                  onClick={() => setEditingField("subtitle")}
                  style={{ color: "rgb(37, 71, 169)" }}
                  className="mb-1.5 cursor-text text-[10.5px] font-bold"
                >
                  {activeSlide.subtitle}
                </div>
              ) : null}

              {editingField === "body" ? (
                <textarea
                  rows={3}
                  autoFocus
                  value={activeSlide.body}
                  onChange={(e) =>
                    updateSlide(activeSlide.id, { body: e.target.value })
                  }
                  onBlur={() => setEditingField(null)}
                  style={{ color: "rgb(71, 85, 105)" }}
                  className="w-full max-w-[460px] resize-none border border-info/50 bg-transparent p-1 text-[10.5px] leading-[1.55] outline-none"
                />
              ) : activeSlide.body ? (
                <p
                  onClick={() => setEditingField("body")}
                  title="Click to edit slide body"
                  style={{ color: "rgb(71, 85, 105)" }}
                  className="max-w-[460px] cursor-text text-[10.5px] leading-[1.55] whitespace-pre-line"
                >
                  {activeSlide.body}
                </p>
              ) : null}

              {activeSlide.metrics && activeSlide.metrics.length > 0 ? (
                <div className="mt-2.5 grid grid-cols-3 gap-2">
                  {activeSlide.metrics.map((m) => (
                    <div
                      key={m.label}
                      className="rounded border px-2.5 py-1.5"
                      style={{
                        borderColor: "rgb(226, 232, 240)",
                        backgroundColor: "rgb(248, 250, 252)",
                      }}
                    >
                      <div
                        className="text-[8px] font-semibold uppercase"
                        style={{ color: "rgb(100, 116, 139)" }}
                      >
                        {m.label}
                      </div>
                      <div
                        className="mt-0.5 text-[12px] font-bold tabular-nums"
                        style={{ color: "rgb(37, 71, 169)" }}
                      >
                        {m.value}
                      </div>
                      <div
                        className="truncate text-[8px]"
                        style={{ color: "rgb(100, 116, 139)" }}
                      >
                        {m.note}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {activeSlide.bullets && activeSlide.bullets.length > 0 ? (
                <ul
                  className="mt-2 list-disc space-y-1 pl-4 text-[10px] leading-snug"
                  style={{ color: "rgb(51, 65, 85)" }}
                >
                  {activeSlide.bullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              ) : null}

              {activeSlide.tables && activeSlide.tables.length > 0 ? (
                <div
                  data-testid="slide-tables-container"
                  className="mt-2.5 space-y-2"
                >
                  {activeSlide.tables.map((tbl, tIdx) => (
                    <div
                      key={tIdx}
                      className="overflow-x-auto rounded border"
                      style={{ borderColor: "rgb(203, 213, 225)" }}
                    >
                      <table className="w-full border-collapse text-left text-[9.5px] tabular-nums">
                        {tbl.headers.length > 0 && (
                          <thead>
                            <tr
                              style={{
                                backgroundColor: "rgb(241, 245, 249)",
                                color: "rgb(15, 23, 42)",
                              }}
                            >
                              {tbl.headers.map((h, hIdx) => (
                                <th
                                  key={hIdx}
                                  className="border-b px-2 py-1 font-semibold"
                                  style={{ borderColor: "rgb(203, 213, 225)" }}
                                >
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                        )}
                        <tbody>
                          {tbl.rows.map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              style={{
                                backgroundColor:
                                  rIdx % 2 === 1
                                    ? "rgb(248, 250, 252)"
                                    : "rgb(255, 255, 255)",
                              }}
                            >
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="border-t px-2 py-1"
                                  style={{
                                    borderColor: "rgb(226, 232, 240)",
                                    color: "rgb(51, 65, 85)",
                                  }}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              ) : null}

              {activeSlide.images && activeSlide.images.length > 0 ? (
                <div
                  data-testid="slide-images-container"
                  className={cn(
                    "mt-2.5 grid gap-2",
                    activeSlide.images.length > 1 ? "grid-cols-2" : "grid-cols-1"
                  )}
                >
                  {activeSlide.images.map((img, iIdx) => (
                    <img
                      key={iIdx}
                      src={img.dataUrl}
                      alt={img.alt ?? `Slide ${activeIndex + 1} image ${iIdx + 1}`}
                      className="max-h-36 w-full rounded border object-contain"
                      style={{ borderColor: "rgb(226, 232, 240)" }}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Slide Counter & Quick Prev/Next Bar */}
      <div className="flex h-8 shrink-0 items-center justify-between border-t border-hairline bg-chrome px-4 text-xs text-muted-ink">
        <span className="truncate font-mono text-[11px] tabular-nums">
          Slide {activeIndex + 1} of {slides.length} · {slideDeck.templateName}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Previous slide"
            disabled={activeIndex === 0}
            onClick={goPrev}
            className="grid size-6 cursor-pointer place-items-center rounded text-muted-ink hover:bg-hover hover:text-ink disabled:opacity-35"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Next slide"
            disabled={activeIndex >= slides.length - 1}
            onClick={goNext}
            className="grid size-6 cursor-pointer place-items-center rounded text-muted-ink hover:bg-hover hover:text-ink disabled:opacity-35"
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Optional Speaker Notes Drawer */}
      {showNotes ? (
        <div className="border-t border-hairline bg-inset px-4 py-2.5">
          <div className="mb-1 text-[10.5px] font-semibold tracking-wider text-muted-ink uppercase">
            Speaker Notes
          </div>
          <textarea
            rows={2}
            value={activeSlide.notes ?? ""}
            onChange={(e) =>
              updateSlide(activeSlide.id, { notes: e.target.value })
            }
            placeholder="Add speaker notes or data citations for this slide..."
            className="w-full resize-none bg-transparent text-xs text-body placeholder:text-muted-ink focus:outline-none"
          />
        </div>
      ) : null}

      {/* Fullscreen Slideshow Presentation Overlay */}
      {isPresenting ? (
        <div
          data-testid="slide-fullscreen-overlay"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-canvas/95 p-10"
        >
          <div className="mb-4 flex w-full max-w-[960px] items-center justify-between text-xs text-muted-ink">
            <span>
              {slideDeck.title} — Slide {activeIndex + 1} of {slides.length}
            </span>
            <button
              type="button"
              onClick={() => setIsPresenting(false)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-hairline bg-raised px-3 py-1 text-xs text-ink hover:bg-hover"
            >
              <X className="size-3.5" aria-hidden="true" />
              <span>Exit presentation (Esc)</span>
            </button>
          </div>
          <div
            style={{
              backgroundColor: "rgb(255, 255, 255)",
              color: "rgb(30, 41, 59)",
            }}
            className="flex aspect-[16/9] w-full max-w-[960px] flex-col justify-between overflow-hidden rounded-md p-14 shadow-rayu-2"
          >
            <div>
              {activeSlide.kicker ? (
                <div
                  className="mb-4 text-sm font-medium"
                  style={{ color: "rgb(148, 163, 184)" }}
                >
                  {activeSlide.kicker}
                </div>
              ) : null}
              <h1
                className="text-4xl leading-tight font-bold"
                style={{ color: "rgb(53, 88, 186)" }}
              >
                {activeSlide.title}
              </h1>
            </div>
            <div
              className="my-5 h-px w-full"
              style={{ backgroundColor: "rgb(203, 213, 225)" }}
            />
            <div className="flex-1 overflow-y-auto">
              {activeSlide.subtitle ? (
                <div
                  className="mb-3 text-sm font-bold"
                  style={{ color: "rgb(37, 71, 169)" }}
                >
                  {activeSlide.subtitle}
                </div>
              ) : null}
              {activeSlide.body ? (
                <p
                  className="max-w-2xl text-base leading-relaxed whitespace-pre-line"
                  style={{ color: "rgb(71, 85, 105)" }}
                >
                  {activeSlide.body}
                </p>
              ) : null}
              {activeSlide.bullets && activeSlide.bullets.length > 0 ? (
                <ul
                  className="mt-4 list-disc space-y-2 pl-6 text-base leading-relaxed"
                  style={{ color: "rgb(51, 65, 85)" }}
                >
                  {activeSlide.bullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              ) : null}
              {activeSlide.images && activeSlide.images.length > 0 ? (
                <div className="mt-4 flex flex-wrap gap-3">
                  {activeSlide.images.map((img, idx) => (
                    <img
                      key={idx}
                      src={img.dataUrl}
                      alt={img.alt ?? `Slide image ${idx + 1}`}
                      className="max-h-56 rounded border object-contain"
                      style={{ borderColor: "rgb(226, 232, 240)" }}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
