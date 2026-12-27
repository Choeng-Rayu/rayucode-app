import * as React from "react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ModelAccessModal } from "@/features/composer";
import { useAppStore } from "@/lib/app-store";
import { cn } from "@/lib/utils";

import { useShellFormFactor } from "../hooks/useShellNavigation";
import { AuthWelcomeScreen } from "./AuthWelcomeScreen";
import { ChatTabBar } from "./ChatTabBar";
import { CompactTopBar } from "./CompactTopBar";
import { IconRail, LeftSidebar } from "./LeftSidebar";
import { PopMessagesModal } from "./PopMessagesModal";
import { SidebarProjectsPane } from "./SidebarProjectsPane";
import { DaemonBanner } from "./StatusBarPill";
import { TopBar } from "./TopBar";

export interface AppShellProps {
  children: React.ReactNode;
  backgroundDockSlot?: React.ReactNode;
  backgroundDrawerSlot?: React.ReactNode;
}

export function AppShell({
  children,
  backgroundDockSlot,
  backgroundDrawerSlot,
}: AppShellProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const { formFactor, width } = useShellFormFactor(containerRef);

  const surface = useAppStore((s) => s.surface);
  const activeRoute = useAppStore((s) => s.activeRoute);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const mobileSidebarOpen = useAppStore((s) => s.mobileSidebarOpen);
  const authDialogOpen = useAppStore((s) => s.authDialogOpen);
  const modelAccessPromptOpen = useAppStore(
    (s) => s.modelAccessPrompt !== null,
  );
  const backgroundDrawerOpen = useAppStore((s) => s.backgroundDrawerOpen);

  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const setMobileSidebarOpen = useAppStore((s) => s.setMobileSidebarOpen);
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);
  // An editor tab with one chat has no list of chats, at no width.
  const isChatTab = surface === "chatTab";

  // Global keyboard shortcuts (⇧⌘S, ⌘[, ⌘])
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.shiftKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (isChatTab) return;
        if (formFactor === "wide") {
          toggleSidebar();
        } else {
          setMobileSidebarOpen(!useAppStore.getState().mobileSidebarOpen);
        }
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === "[") {
        event.preventDefault();
        goBack();
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && event.key === "]") {
        event.preventDefault();
        goForward();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    formFactor,
    goBack,
    goForward,
    isChatTab,
    setMobileSidebarOpen,
    toggleSidebar,
  ]);

  const isFullPageSettings = activeRoute === "settings" && formFactor === "wide";
  const hasLeftPane = !isFullPageSettings && !isChatTab;
  const routeManagesOwnScroll =
    activeRoute === "home" ||
    activeRoute === "workspace" ||
    activeRoute === "swarm" ||
    activeRoute === "settings";

  return (
    <div
      ref={containerRef}
      data-slot="app-shell"
      data-testid="app-shell"
      data-route={activeRoute}
      data-surface={surface}
      data-form-factor={formFactor}
      data-width={width}
      className={cn(
        "@container/app relative flex h-screen w-screen max-w-full overflow-hidden",
        isChatTab || (!isFullPageSettings && sidebarCollapsed)
          ? "bg-canvas"
          : "bg-chrome",
      )}
    >
      {/* Persistent Left Chrome Slot — keeps main stage fiber stable across 560px / 960px */}
      {hasLeftPane && formFactor === "wide" ? (
        <LeftSidebar />
      ) : hasLeftPane && formFactor === "medium" ? (
        <IconRail
          onOpenSessionsDrawer={() => setMobileSidebarOpen(!mobileSidebarOpen)}
        />
      ) : null}

      {/* Persistent Main Stage — never unmounts {children} across form factors */}
      <div
        data-slot={
          hasLeftPane && formFactor === "wide"
            ? "workspace-split-stage"
            : "app-main-stage"
        }
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <main
          className={cn(
            "@container/main relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas",
            hasLeftPane &&
              formFactor === "wide" &&
              !sidebarCollapsed &&
              "rounded-tl-[14px] border-t border-l border-hairline",
          )}
        >
          <DaemonBanner />
          {isChatTab ? (
            <ChatTabBar />
          ) : !isFullPageSettings && formFactor === "compact" ? (
            <CompactTopBar
              onOpenSessionsDrawer={() => setMobileSidebarOpen(true)}
            />
          ) : (
            <TopBar />
          )}
          <div
            data-slot="route-viewport"
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              routeManagesOwnScroll ? "overflow-hidden" : "overflow-y-auto",
            )}
          >
            {children}
          </div>
          {!isFullPageSettings ? backgroundDockSlot : null}
        </main>
      </div>

      {/* Slide-Over Sessions & Projects Drawer for Compact & Medium Form Factors */}
      {!isChatTab && formFactor !== "wide" && mobileSidebarOpen && (
        <div
          data-testid="slide-over-sessions-drawer"
          className="fixed inset-0 z-50 flex"
        >
          <div
            aria-hidden="true"
            onClick={() => setMobileSidebarOpen(false)}
            className="rayu-animate-fade fixed inset-0 bg-chrome/70 backdrop-blur-xs"
          />
          <div className="relative z-10 flex h-full max-w-[calc(100vw-16px)] min-w-0 border-r border-premium-hi bg-chrome shadow-modal">
            {formFactor === "compact" && (
              <IconRail
                onCloseDrawer={() => setMobileSidebarOpen(false)}
              />
            )}
            <SidebarProjectsPane
              className="min-w-0 max-w-[244px] flex-1"
              onSessionSelected={() => setMobileSidebarOpen(false)}
              onCloseDrawer={() => setMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Background Process Drawer Slot */}
      {backgroundDrawerOpen && backgroundDrawerSlot && (
        <div
          data-testid="background-drawer-host"
          className="fixed inset-x-0 bottom-0 z-40 flex max-h-[65vh] flex-col overflow-hidden border-t border-premium-hi bg-pane shadow-modal"
        >
          {backgroundDrawerSlot}
        </div>
      )}

      {/* Auth Welcome / Sign-In Modal when triggered from Usage or Profile */}
      <Dialog open={authDialogOpen} onOpenChange={setAuthDialogOpen}>
        <DialogContent className="max-h-[90vh] max-w-md overflow-hidden p-0">
          <DialogTitle className="sr-only">Sign in to RayuCode</DialogTitle>
          <div className="h-[520px] max-h-[85vh] w-full">
            <AuthWelcomeScreen onContinue={() => setAuthDialogOpen(false)} />
          </div>
        </DialogContent>
      </Dialog>

      {/* Restricted Model Terms & Access Governance Modal */}
      <ModelAccessModal />

      {/* System Admin Pop Messages Modal: once, not in every chat tab */}
      {isChatTab ? null : (
        <PopMessagesModal blocked={authDialogOpen || modelAccessPromptOpen} />
      )}
    </div>
  );
}
