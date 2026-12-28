import * as React from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast, Toaster } from "sonner";
import { moveInStep } from "@rayu-dev/rayucode-message-ui/helpers";
import type { SurfaceKind } from "@shared/vscodeProtocol";
import { installPlainToasts } from "../../../electron/shared/plain-error.js";

import "./styles/globals.css";

import { TooltipProvider } from "@/components/ui";
import {
  installVsCodePolarityObserver,
  onHostMessage,
  queryClient,
  reportSurfaceToHost,
  setMediaBaseUri,
  signalWebviewReady,
  syncAccentToDom,
  syncThemeToDom,
  useAppStore,
} from "@/lib";

import { App } from "./App";

declare global {
  interface Window {
    __RAYU_INITIAL_SURFACE__?: SurfaceKind;
  }
}

moveInStep();
installPlainToasts(toast);

function resolveInitialSurface(): SurfaceKind {
  if (typeof window !== "undefined") {
    const injected =
      window.__RAYU_SURFACE__ ?? window.__RAYU_INITIAL_SURFACE__;
    if (
      injected === "sidebar" ||
      injected === "editorPanel" ||
      injected === "chatTab" ||
      injected === "swarmTab"
    ) {
      return injected;
    }
  }
  return "editorPanel";
}

function bootstrapWebview(): void {
  if (typeof window !== "undefined" && window.__RAYU_MEDIA_BASE__) {
    setMediaBaseUri(window.__RAYU_MEDIA_BASE__);
  }

  const initialSurface = resolveInitialSurface();
  const store = useAppStore.getState();
  store.setSurface(initialSurface);
  syncThemeToDom(store.theme, store.resolvedTheme);
  syncAccentToDom(store.accent);

  installVsCodePolarityObserver();

  onHostMessage((msg) => {
    useAppStore.getState().applyHostMessage(msg);
    if (msg.type === "rayucode.account.changed") {
      queryClient.setQueryData(["settings", "account"], msg.account);
      queryClient.setQueryData(["shell", "account", "status"], msg.account);
    }
  });
  if (initialSurface !== "swarmTab") reportSurfaceToHost();
}

bootstrapWebview();

function ThemedToaster() {
  const resolvedTheme = useAppStore((s) => s.resolvedTheme);
  return (
    <Toaster
      position="top-right"
      offset={48}
      theme={resolvedTheme}
      toastOptions={{
        classNames: {
          toast:
            "rounded-lg border border-premium-hi bg-popover-solid text-ink shadow-popover text-xs",
          title: "font-medium text-ink",
          description: "text-xs text-muted-ink",
          actionButton:
            "rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-brand-ink",
          cancelButton:
            "rounded-md bg-control px-2.5 py-1 text-xs font-medium text-ink",
        },
      }}
    />
  );
}

/**
 * The host answers with the chat and its running turn at once. So this comes
 * after the app, whose effects listen for them.
 */
function ReadySignal() {
  React.useEffect(() => {
    signalWebviewReady(useAppStore.getState().surface);
  }, []);
  return null;
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={120}>
          <App />
          <ThemedToaster />
          <ReadySignal />
        </TooltipProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
