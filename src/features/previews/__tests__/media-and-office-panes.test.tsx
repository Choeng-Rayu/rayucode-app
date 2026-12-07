import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { EditorialMarkdown } from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import {
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  isLocalFileLinkUrl,
  openFileInPreview,
} from "@/lib/file-preview-router"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import {
  AudioPane,
  DataTreePane,
  ImagePane,
  PdfPane,
  SlidePane,
  VideoPane,
  WordPane,
} from "../index"
import { parseStructuredData } from "../utils/media-format"

function renderWithProviders(ui: React.ReactElement) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>
  )
}

describe("Universal file-preview router & rich media/Office/data panes", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState({
      theme: "dark",
      accent: "green",
      rightCollapsed: true,
      rightMode: "context",
      activeRightTab: "overview",
      activeDocPill: null,
      openDocTabs: [],
      activeCodeFile: null,
      activeCodeLine: null,
      activeSlideFilePath: null,
      activeExcelFilePath: null,
      activeWordFilePath: null,
      activeMarkdownFilePath: null,
      activeMediaFilePath: null,
      activeImageDataUrl: null,
      activeDataFilePath: null,
      activeNotebookFilePath: null,
      slideDeck: null,
      liveWordDocument: null,
    })
  })

  it("classifies all Office, Video, Audio, Image, PDF, Data, Markdown, and Code extensions accurately", () => {
    expect(classifyFilePreviewCategory("video/brag.mp4")).toBe("video")
    expect(classifyFilePreviewCategory("clips/demo.webm")).toBe("video")
    expect(classifyFilePreviewCategory("audio/voice.mp3")).toBe("audio")
    expect(classifyFilePreviewCategory("sound/track.wav")).toBe("audio")
    expect(classifyFilePreviewCategory("assets/hero.png")).toBe("image")
    expect(classifyFilePreviewCategory("icons/logo.svg")).toBe("image")
    expect(classifyFilePreviewCategory("docs/whitepaper.pdf")).toBe("pdf")
    expect(classifyFilePreviewCategory("reports/q4.xlsx")).toBe("excel")
    expect(classifyFilePreviewCategory("reports/metrics.csv")).toBe("excel")
    expect(classifyFilePreviewCategory("reports/export.tsv")).toBe("excel")
    expect(classifyFilePreviewCategory("docs/spec.docx")).toBe("word")
    expect(classifyFilePreviewCategory("decks/pitch.pptx")).toBe("slide")
    expect(classifyFilePreviewCategory("package.json")).toBe("data")
    expect(classifyFilePreviewCategory("config/app.yaml")).toBe("data")
    expect(classifyFilePreviewCategory("notebooks/train.ipynb")).toBe("notebook")
    expect(classifyFilePreviewCategory("docs/guide.md")).toBe("markdown")
    expect(classifyFilePreviewCategory("src/main.rs:42")).toBe("code")
    expect(classifyFilePreviewCategory("src/features/")).toBe("folder")

    expect(isLocalFileLinkUrl("docs/report.pdf")).toBe(true)
    expect(isLocalFileLinkUrl("./video/brag.mp4")).toBe(true)
    expect(isLocalFileLinkUrl("https://rayucode.com/docs/report.pdf")).toBe(false)
    expect(isLocalFileLinkUrl("mailto:team@rayucode.com")).toBe(false)
  })

  it("extracts clickable plain-text file paths while ignoring URLs, emails, versions, and JS expressions", () => {
    const text =
      "Rendered video/brag.mp4 and decks/Q4.pptx (see https://example.com/a.mp4, v1.2.3, console.log, team@rayu.dev)."
    const segments = extractPlainTextFileSegments(text)
    const files = segments
      .filter((s) => s.type === "file")
      .map((s) => ({ value: s.value, category: s.category }))

    expect(files).toEqual([
      { value: "video/brag.mp4", category: "video" },
      { value: "decks/Q4.pptx", category: "slide" },
    ])
  })

  it("routes clicked inline code, markdown links, and plain-text file paths in messages to the right sidebar preview", () => {
    renderWithProviders(
      <EditorialMarkdown
        content={[
          "Play `video/brag.mp4` or inspect [Board Deck](decks/Board.pptx).",
          "Also check reports/annual.pdf, data/metrics.csv, config/app.yaml, notebooks/train.ipynb, and `docs/nested/guide.md`.",
        ].join("\n\n")}
      />
    )

    // 1. Backticked video path -> Video tab
    fireEvent.click(screen.getByRole("button", { name: "video/brag.mp4" }))
    expect(useAppStore.getState().activeRightTab).toBe("video")
    expect(useAppStore.getState().activeMediaFilePath).toBe("video/brag.mp4")

    // 2. Markdown local link -> Slide tab with exact file path
    fireEvent.click(screen.getByRole("button", { name: "Board Deck" }))
    expect(useAppStore.getState().activeRightTab).toBe("slide")
    expect(useAppStore.getState().activeSlideFilePath).toBe("decks/Board.pptx")

    // 3. Plain-text PDF path -> PDF tab
    fireEvent.click(screen.getByRole("button", { name: "reports/annual.pdf" }))
    expect(useAppStore.getState().activeRightTab).toBe("pdf")
    expect(useAppStore.getState().activeMediaFilePath).toBe("reports/annual.pdf")

    // 4. Plain-text CSV path -> Excel tab
    fireEvent.click(screen.getByRole("button", { name: "data/metrics.csv" }))
    expect(useAppStore.getState().activeRightTab).toBe("excel")
    expect(useAppStore.getState().activeExcelFilePath).toBe("data/metrics.csv")

    // 5. Plain-text YAML path -> Data Tree tab
    fireEvent.click(screen.getByRole("button", { name: "config/app.yaml" }))
    expect(useAppStore.getState().activeRightTab).toBe("data")
    expect(useAppStore.getState().activeDataFilePath).toBe("config/app.yaml")

    // 5b. Plain-text Jupyter notebook path -> Notebook tab
    fireEvent.click(screen.getByRole("button", { name: "notebooks/train.ipynb" }))
    expect(useAppStore.getState().activeRightTab).toBe("notebook")
    expect(useAppStore.getState().activeNotebookFilePath).toBe("notebooks/train.ipynb")

    // 6. Nested markdown path preserves full path in activeMarkdownFilePath
    fireEvent.click(screen.getByRole("button", { name: "docs/nested/guide.md" }))
    expect(useAppStore.getState().activeRightTab).toBe("markdown")
    expect(useAppStore.getState().activeMarkdownFilePath).toBe("docs/nested/guide.md")
    expect(useAppStore.getState().activeDocPill).toBe("guide.md")
  })

  it("renders VideoPane with streaming rayu-media:// source and external player handoff", async () => {
    vi.spyOn(ipcClient.media, "inspect").mockResolvedValue({
      token: "tok_video",
      mediaUrl: "rayu-media://asset/tok_video/brag.mp4",
      filePath: "/workspace/video/brag.mp4",
      fileName: "brag.mp4",
      ext: ".mp4",
      mime: "video/mp4",
      category: "video",
      sizeBytes: 2_186_781,
      modifiedAt: "2026-11-30T00:00:00.000Z",
    })
    const openPathSpy = vi
      .spyOn(ipcClient.native, "openPath")
      .mockResolvedValue({ ok: true })
    const revealSpy = vi
      .spyOn(ipcClient.native, "revealInFinder")
      .mockResolvedValue({ ok: true })

    openFileInPreview("video/brag.mp4")
    renderWithProviders(<VideoPane />)

    const videoEl = await screen.findByTestId("video-player-element")
    expect(videoEl).toHaveAttribute(
      "src",
      "rayu-media://asset/tok_video/brag.mp4"
    )
    expect(screen.getByTestId("video-file-name")).toHaveTextContent("brag.mp4")

    fireEvent.click(screen.getByTestId("video-open-external-btn"))
    await waitFor(() => {
      expect(openPathSpy).toHaveBeenCalledWith("/workspace/video/brag.mp4")
    })

    fireEvent.click(screen.getByRole("button", { name: "/workspace/video/brag.mp4" }))
    await waitFor(() => {
      expect(revealSpy).toHaveBeenCalledWith("/workspace/video/brag.mp4")
    })
  })

  it("renders ImagePane with zoom controls and SVG Rendered/Source toggle", async () => {
    vi.spyOn(ipcClient.media, "inspect").mockResolvedValue({
      token: "tok_svg",
      mediaUrl: "rayu-media://asset/tok_svg/logo.svg",
      filePath: "/workspace/assets/logo.svg",
      fileName: "logo.svg",
      ext: ".svg",
      mime: "image/svg+xml",
      category: "image",
      sizeBytes: 420,
      modifiedAt: "2026-11-30T00:00:00.000Z",
      textContent: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
    })

    openFileInPreview("assets/logo.svg")
    renderWithProviders(<ImagePane />)

    const img = await screen.findByTestId("image-preview-element")
    expect(img).toHaveAttribute("src", "rayu-media://asset/tok_svg/logo.svg")

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }))
    expect(screen.getByTestId("image-zoom-reset")).toHaveTextContent("125%")

    const svgTab = screen.getByRole("tab", { name: /SVG/i })
    fireEvent.mouseDown(svgTab)
    fireEvent.click(svgTab)

    const sourceEl = await screen.findByTestId("image-svg-source")
    expect(sourceEl).toHaveTextContent('<circle cx="12" cy="12" r="8"/>')
  })

  it("renders PdfPane with embedded frame, page navigation, and external viewer button", async () => {
    vi.spyOn(ipcClient.media, "inspect").mockResolvedValue({
      token: "tok_pdf",
      mediaUrl: "rayu-media://asset/tok_pdf/spec.pdf",
      filePath: "/workspace/docs/spec.pdf",
      fileName: "spec.pdf",
      ext: ".pdf",
      mime: "application/pdf",
      category: "pdf",
      sizeBytes: 512_000,
      modifiedAt: "2026-11-30T00:00:00.000Z",
    })

    openFileInPreview("docs/spec.pdf")
    renderWithProviders(<PdfPane />)

    const frame = await screen.findByTestId("pdf-embed-frame")
    expect(frame.getAttribute("src")).toContain(
      "rayu-media://asset/tok_pdf/spec.pdf#page=1&view=FitH"
    )

    const pageInput = screen.getByLabelText("PDF page number")
    fireEvent.change(pageInput, { target: { value: "4" } })
    fireEvent.submit(pageInput.closest("form")!)

    await waitFor(() => {
      expect(screen.getByTestId("pdf-embed-frame").getAttribute("src")).toContain(
        "#page=4&"
      )
    })
  })

  it("renders AudioPane with streaming rayu-media:// audio element", async () => {
    vi.spyOn(ipcClient.media, "inspect").mockResolvedValue({
      token: "tok_audio",
      mediaUrl: "rayu-media://asset/tok_audio/narration.mp3",
      filePath: "/workspace/audio/narration.mp3",
      fileName: "narration.mp3",
      ext: ".mp3",
      mime: "audio/mpeg",
      category: "audio",
      sizeBytes: 1_048_576,
      modifiedAt: "2026-11-30T00:00:00.000Z",
    })

    openFileInPreview("audio/narration.mp3")
    renderWithProviders(<AudioPane />)

    const audioEl = await screen.findByTestId("audio-player-element")
    expect(audioEl).toHaveAttribute(
      "src",
      "rayu-media://asset/tok_audio/narration.mp3"
    )
    expect(screen.getByTestId("audio-file-name")).toHaveTextContent(
      "narration.mp3"
    )
  })

  it("renders DataTreePane for JSON/YAML with search filtering, path selection, and Code Editor handoff", async () => {
    vi.spyOn(ipcClient.inspector, "getCodeFile").mockResolvedValue({
      pill: "config.yaml",
      path: "config/config.yaml",
      language: "yaml",
      startLine: 1,
      lines: [
        "app:",
        "  name: RayuCode",
        "  port: 5173",
        "features:",
        "  - office",
        "  - video",
      ],
    })

    openFileInPreview("config/config.yaml")
    renderWithProviders(<DataTreePane />)

    expect(await screen.findByTestId("data-tree-view")).toBeInTheDocument()
    expect(screen.getByText('"RayuCode"')).toBeInTheDocument()
    expect(screen.getByText("5173")).toBeInTheDocument()

    // Filter down to "port"
    fireEvent.change(screen.getByTestId("data-tree-search-input"), {
      target: { value: "port" },
    })
    expect(screen.getByText("5173")).toBeInTheDocument()
    expect(screen.queryByText('"RayuCode"')).not.toBeInTheDocument()

    // Hand off to Code Editor
    fireEvent.click(screen.getByTestId("data-open-editor-btn"))
    expect(useAppStore.getState().activeRightTab).toBe("code")
    expect(useAppStore.getState().activeCodeFile).toBe("config/config.yaml")
  })

  it("loads a real .pptx file from disk in SlidePane with tables, images, and thumbnail strip", async () => {
    const readPptxSpy = vi
      .spyOn(ipcClient.office, "readPowerPoint")
      .mockResolvedValue({
        fileName: "Launch.pptx",
        filePath: "/abs/workspace/decks/Launch.pptx",
        title: "Product Launch",
        slideCount: 2,
        aspectRatio: 1.778,
        slides: [
          {
            id: "s1",
            kicker: "Launch",
            title: "RayuCode Media Studio",
            subtitle: "Office + Video + PDF",
            body: "Rendered natively from disk.",
            tables: [
              {
                headers: ["Format", "Support"],
                rows: [["PowerPoint", "Full OOXML"]],
              },
            ],
            images: [
              {
                dataUrl: "data:image/png;base64,iVBORw0KGgo=",
                alt: "Architecture diagram",
              },
            ],
            notes: "Demo slide 1 first.",
          },
          {
            id: "s2",
            kicker: "Next",
            title: "Roadmap",
            body: "Ship everywhere.",
          },
        ],
      })

    openFileInPreview("decks/Launch.pptx")
    renderWithProviders(<SlidePane />)

    expect(
      await screen.findByText("RayuCode Media Studio")
    ).toBeInTheDocument()
    expect(readPptxSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("slide-tables-container")).toHaveTextContent(
      "Full OOXML"
    )
    expect(screen.getByTestId("slide-images-container")).toBeInTheDocument()

    // Toggle slide thumbnails rail
    fireEvent.click(screen.getByTestId("slide-thumbnails-toggle"))
    expect(screen.getByTestId("slide-thumbnails-rail")).toHaveTextContent(
      "Roadmap"
    )
  })

  it("renders embedded images and clickable hyperlinks inside WordPane", async () => {
    const openExtSpy = vi
      .spyOn(ipcClient.native, "openExternal")
      .mockResolvedValue({ ok: true })

    useAppStore.getState().setLiveWordDocument({
      fileName: "RichSpec.docx",
      filePath: "/tmp/RichSpec.docx",
      title: "Rich Specification",
      blocks: [
        {
          id: "p1",
          type: "paragraph",
          text: "Read the RayuCode Docs for details.",
          runs: [
            { text: "Read the " },
            { text: "RayuCode Docs", href: "https://rayucode.com/docs" },
            { text: " for details." },
          ],
        },
        {
          id: "img1",
          type: "image",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
          alt: "System topology",
        },
      ],
      stats: { words: 9, paragraphs: 1, headings: 0, tables: 0, pages: 1, images: 1 },
    })

    renderWithProviders(<WordPane />)

    expect(screen.getByTestId("word-embedded-image")).toHaveTextContent(
      "System topology"
    )

    fireEvent.click(screen.getByRole("button", { name: "RayuCode Docs" }))
    await waitFor(() => {
      expect(openExtSpy).toHaveBeenCalledWith("https://rayucode.com/docs")
    })
  })

  it("ignores prose framework names and single-letter extensions, decodes encoded local links, and renders local markdown images as clickable pills", () => {
    const prose =
      "Built with Next.js, Node.js, Three.js, and Tailwind.css (not a.c), but open src/main.c and video/demo.mp4."
    const proseFiles = extractPlainTextFileSegments(prose)
      .filter((s) => s.type === "file")
      .map((s) => s.value)
    expect(proseFiles).toEqual(["src/main.c", "video/demo.mp4"])

    renderWithProviders(
      <EditorialMarkdown
        content={[
          "Watch [Demo Clip](videos/my%20demo.mp4) and check [Board Deck](<decks/Q4 Board.pptx>).",
          "![System Diagram](assets/system%20arch.png)",
        ].join("\n\n")}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "Demo Clip" }))
    expect(useAppStore.getState().activeRightTab).toBe("video")
    expect(useAppStore.getState().activeMediaFilePath).toBe("videos/my demo.mp4")

    fireEvent.click(screen.getByRole("button", { name: "Board Deck" }))
    expect(useAppStore.getState().activeRightTab).toBe("slide")
    expect(useAppStore.getState().activeSlideFilePath).toBe("decks/Q4 Board.pptx")

    fireEvent.click(screen.getByRole("button", { name: "System Diagram" }))
    expect(useAppStore.getState().activeRightTab).toBe("image")
    expect(useAppStore.getState().activeMediaFilePath).toBe(
      "assets/system arch.png"
    )
  })

  it("restores each tab's filePath when switching background document tabs in app-store", () => {
    const store = useAppStore.getState()
    store.openVideoFile("clips/first.mp4", "first.mp4")
    store.openPdfFile("docs/manual.pdf", "manual.pdf")
    store.openSlideFile("decks/pitch.pptx", "pitch.pptx")

    const videoTab = useAppStore
      .getState()
      .openDocTabs.find((t) => t.tab === "video")
    expect(videoTab?.filePath).toBe("clips/first.mp4")

    // Switch back to the background video tab via openRightTab with stored filePath
    useAppStore
      .getState()
      .openRightTab("video", videoTab?.pill ?? "first.mp4", videoTab?.filePath)
    expect(useAppStore.getState().activeRightTab).toBe("video")
    expect(useAppStore.getState().activeMediaFilePath).toBe("clips/first.mp4")

    // Closing the active video tab falls back to the last remaining tab (slide) and restores its filePath
    useAppStore.getState().closeDocTab("first.mp4")
    expect(useAppStore.getState().activeRightTab).toBe("slide")
    expect(useAppStore.getState().activeSlideFilePath).toBe("decks/pitch.pptx")

    // Closing the slide tab falls back to the PDF tab and restores activeMediaFilePath
    useAppStore.getState().closeDocTab("pitch.pptx")
    expect(useAppStore.getState().activeRightTab).toBe("pdf")
    expect(useAppStore.getState().activeMediaFilePath).toBe("docs/manual.pdf")
  })

  it("parses JSONC without corrupting commas or URLs inside string literals and handles quoted YAML keys with colons", () => {
    const jsonc = `{
      // trailing comment
      "url": "https://rayucode.dev/api//v1",
      "pattern": "a, ] and b, }",
      "items": [1, 2, ],
    }`
    const parsedJson = parseStructuredData(jsonc, "tsconfig.jsonc")
    expect(parsedJson.ok).toBe(true)
    if (parsedJson.ok) {
      expect(parsedJson.data).toEqual({
        url: "https://rayucode.dev/api//v1",
        pattern: "a, ] and b, }",
        items: [1, 2],
      })
    }

    const yaml = `"http://api": 200\nroutes:\n  - https://rayucode.dev\n`
    const parsedYaml = parseStructuredData(yaml, "routes.yaml")
    expect(parsedYaml.ok).toBe(true)
    if (parsedYaml.ok) {
      expect(parsedYaml.data).toEqual({
        "http://api": 200,
        routes: ["https://rayucode.dev"],
      })
    }
  })
})
