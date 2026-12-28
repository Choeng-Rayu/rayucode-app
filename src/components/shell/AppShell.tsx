import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"

import { AgentChatBar } from "@/components/shell/AgentChatBar"
import { DaemonBanner } from "@/components/shell/DaemonBanner"
import { LeftSidebar } from "@/components/shell/LeftSidebar"
import { QuitDialog } from "@/components/shell/QuitDialog"
import { UpdateBanner } from "@/components/shell/UpdateBanner"
import {
  RightInspectorHost,
  type RightInspectorHostProps,
} from "@/components/shell/RightInspectorHost"
import { DropZones } from "@/components/shell/panels/DropZones"
import { PanelLayer } from "@/components/shell/panels/PanelLayer"
import { SideDock } from "@/components/shell/panels/SideDock"
import { SideChatDrawer } from "@/components/shell/SideChatDrawer"
import { TopBar } from "@/components/shell/TopBar"
import { WindowControls } from "@/components/shell/WindowControls"
import { WindowSync } from "@/components/shell/WindowSync"
import { ROUTES } from "@/config/routes"
import { previewsKeys, type PreviewsViewModel } from "@/features/previews"
import { useAppStore, type SlideItem } from "@/lib/app-store"
import { ipcClient, type DesktopArtifactEvent } from "@/lib/ipc-client"
import { officeWorkbookToPreviewState } from "@/lib/office-workbook"
import { dockOf, frontOf, isPanelShown, type SideDockId } from "@/lib/panel-dock"
import { cn } from "@/lib/utils"

export interface AppShellProps extends RightInspectorHostProps {
  children: React.ReactNode
}

function basenameOf(rawPath: string): string {
  const parts = rawPath.replace(/[\\/]+$/, "").split(/[\\/]/)
  return parts[parts.length - 1] || rawPath
}

function mapArtifactSlides(
  slides: Extract<DesktopArtifactEvent, { kind: "slide" }>["slides"]
): SlideItem[] {
  return slides.map((slide, idx) => ({
    id: slide.id ?? `slide_${idx + 1}`,
    kicker: slide.kicker ?? "",
    title: slide.title,
    subtitle: slide.subtitle ?? "",
    body: slide.body,
    bullets: slide.bullets,
    metrics: slide.metrics?.map((m) => ({
      label: m.label,
      value: m.value,
      note: m.note ?? "",
    })),
    notes: slide.notes,
    layout: slide.layout,
  }))
}

export function AppShell({
  children,
  contextSlot,
  documentSlot,
  previewFallback,
  swarmSlot,
}: AppShellProps) {
  const queryClient = useQueryClient()
  const activeRoute = useAppStore((s) => s.activeRoute)
  const leftCollapsed = useAppStore((s) => s.leftCollapsed)
  const rightMode = useAppStore((s) => s.rightMode)
  const activeRightTab = useAppStore((s) => s.activeRightTab)
  const setLeftCollapsed = useAppStore((s) => s.setLeftCollapsed)
  const rightCollapsed = useAppStore((s) => s.rightCollapsed)
  const chatCollapsedByRight = useAppStore((s) => s.chatCollapsedByRight)
  const toggleLeftSidebar = useAppStore((s) => s.toggleLeftSidebar)
  const toggleSideChat = useAppStore((s) => s.toggleSideChat)
  const setChatCollapsedByRight = useAppStore((s) => s.setChatCollapsedByRight)
  const goBack = useAppStore((s) => s.goBack)
  const goForward = useAppStore((s) => s.goForward)

  // Hydrate Slide Studio / Excel pane / Browser tab from real desktop tool execution
  React.useEffect(() => {
    const unsubArtifact = ipcClient.desktop.onArtifact((artifact) => {
      const store = useAppStore.getState()
      if (artifact.kind === "slide") {
        const slides = mapArtifactSlides(artifact.slides)
        store.setSlideDeck({
          title: artifact.title,
          templateName: basenameOf(artifact.filePath),
          filePath: artifact.filePath,
          activeSlideIndex: 0,
          slides,
        })
        store.openDocPreview("slide", artifact.title || "Slide", artifact.filePath)
        return
      }
      if (artifact.kind === "excel") {
        const workbook = artifact.workbook
        store.setLiveExcelWorkbook(workbook)
        const nextExcel = officeWorkbookToPreviewState(workbook)
        queryClient.setQueryData<PreviewsViewModel>(
          previewsKeys.state(),
          (prev) => (prev ? { ...prev, excel: nextExcel } : prev)
        )
        store.openDocPreview("excel", workbook.fileName, workbook.filePath)
        return
      }
      if (artifact.kind === "word") {
        const doc = artifact.document
        store.setLiveWordDocument(doc)
        store.openDocPreview(
          "word",
          doc.fileName || doc.title || "Document",
          doc.filePath
        )
      }
    })

    const unsubBrowser = ipcClient.browser.onEnsureOpen((payload) => {
      const store = useAppStore.getState()
      if (payload.url) store.openInAppBrowser(payload.url)
      else store.openDocPreview("browser", "Browser")
    })

    // Clicking a system notification opens the session that raised it.
    const unsubOpenSession = ipcClient.desktop.onOpenSession(({ sessionId }) => {
      if (!sessionId) return
      const store = useAppStore.getState()
      if (store.activeSessionId !== sessionId) store.setActiveSession(sessionId)
      store.setActiveWorkspaceTab("chat")
      store.setActiveRoute("workspace")
    })

    return () => {
      unsubArtifact()
      unsubBrowser()
      unsubOpenSession()
    }
  }, [queryClient])

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault()
        toggleLeftSidebar()
        return
      }
      if (
        mod &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "n"
      ) {
        event.preventDefault()
        const state = useAppStore.getState()
        state.openNewChatDraft({ workingDir: state.activeWorkspacePath })
        return
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === "[") {
        event.preventDefault()
        goBack()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === "]") {
        event.preventDefault()
        goForward()
        return
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === "1") {
        const state = useAppStore.getState()
        if (state.chatCollapsedByRight) {
          event.preventDefault()
          setChatCollapsedByRight(false)
          return
        }
      }
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "j") {
        event.preventDefault()
        const state = useAppStore.getState()
        if (
          !state.rightCollapsed &&
          state.rightMode === "document" &&
          state.activeRightTab === "terminal"
        ) {
          state.toggleRightSidebar()
        } else if (isPanelShown(state, "terminal")) {
          state.hideSideDock(dockOf(state, "terminal") as SideDockId)
        } else {
          state.openRightTab("terminal", "Terminal")
        }
        return
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === ",") {
        event.preventDefault()
        const state = useAppStore.getState()
        state.setActiveRoute(
          state.activeRoute === "settings" ? "home" : "settings"
        )
        return
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === ";") {
        event.preventDefault()
        toggleSideChat()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [goBack, goForward, setChatCollapsedByRight, toggleLeftSidebar, toggleSideChat])

  const fullView = useAppStore((s) => s.fullView)
  const routeMeta = ROUTES[activeRoute] ?? ROUTES.home
  const isFullPageSettings = activeRoute === "settings"
  const hasLeftDock =
    useAppStore((s) => frontOf(s, "left") !== null) && routeMeta.hasRightInspector
  React.useEffect(() => {
    if (
      routeMeta.hasRightInspector &&
      (hasLeftDock || (!rightCollapsed && rightMode === "document")) &&
      window.innerWidth < 1280
    ) {
      setLeftCollapsed(true)
    }
  }, [activeRightTab, hasLeftDock, rightCollapsed, rightMode, routeMeta.hasRightInspector, setLeftCollapsed])

  const isChatClipped =
    routeMeta.hasRightInspector &&
    !rightCollapsed &&
    (chatCollapsedByRight || fullView)

  return (
    <div
      data-slot="app-shell"
      data-route={activeRoute}
      className={cn(
        "relative flex h-screen w-screen overflow-hidden",
        !isFullPageSettings && leftCollapsed ? "bg-canvas" : "bg-chrome"
      )}
    >
      <PanelLayer>
      {isFullPageSettings ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {children}
          </div>
          <DaemonBanner />
          <UpdateBanner />
        </div>
      ) : (
        <>
          <LeftSidebar />

          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div
            data-slot="workspace-split-stage"
            style={hasLeftDock ? ({ "--chat-room": "560px" } as React.CSSProperties) : undefined}
            className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
          >
            {hasLeftDock && <SideDock dock="left" swarmSlot={swarmSlot} />}
            {!isChatClipped && (
              <div className="flex min-h-0 min-w-[320px] flex-1 flex-col overflow-hidden">
                <main
                  className={cn(
                    "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas",
                    !leftCollapsed &&
                      "rounded-tl-[14px] border-t border-l border-hairline"
                  )}
                >
                  <TopBar />
                  <DaemonBanner />
                  <UpdateBanner />
                  <AgentChatBar />
                  <div
                    className={cn(
                      "flex min-h-0 flex-1 flex-col",
                      activeRoute === "home" ||
                        activeRoute === "workspace" ||
                        activeRoute === "swarm"
                        ? "overflow-hidden"
                        : "overflow-y-auto"
                    )}
                  >
                    {children}
                  </div>
                  <SideChatDrawer />
                </main>
              </div>
            )}

            {routeMeta.hasRightInspector && (
              <RightInspectorHost
                contextSlot={contextSlot}
                documentSlot={documentSlot}
                previewFallback={previewFallback}
                swarmSlot={swarmSlot}
              />
            )}
          </div>
          {routeMeta.hasRightInspector && (
            <>
              <SideDock dock="bottom" swarmSlot={swarmSlot} />
              <DropZones />
            </>
          )}
          </div>
          {/* Last on purpose: macOS applies drag areas in document order, so a
              title row after these buttons would swallow their clicks. */}
          <WindowControls />
        </>
      )}
      </PanelLayer>
      <QuitDialog />
      <WindowSync />
    </div>
  )
}
