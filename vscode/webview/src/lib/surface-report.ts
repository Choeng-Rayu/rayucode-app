import { useAppStore, type AppStoreState } from "./app-store";
import { onHostMessage, postToHost } from "./rpc-client";

/** A page can be behind settings and still belong to a chat. */
function shownChat(state: AppStoreState): string | null {
  return state.activeRoute === "home" ? null : state.activeSessionId;
}

/**
 * Tells the host which chat this page shows, and when the user works in it.
 * What exists only once, such as the status bar, follows the page used last.
 */
export function reportSurfaceToHost(): () => void {
  // What a page shows before the host has told its chat means nothing.
  let isReady = false;
  let told: string | null | undefined;

  const report = () => {
    const chatId = shownChat(useAppStore.getState());
    if (!isReady || chatId === told) return;
    told = chatId;
    postToHost({ type: "rayucode.ui.chatShown", sessionId: chatId });
  };
  const onFocus = () => postToHost({ type: "rayucode.ui.focused" });

  const stopMessages = onHostMessage((msg) => {
    if (msg.type !== "rayucode.host.init") return;
    isReady = true;
    told = undefined;
    report();
  });
  const stopStore = useAppStore.subscribe(report);
  window.addEventListener("focus", onFocus);
  if (document.hasFocus()) onFocus();

  return () => {
    stopMessages();
    stopStore();
    window.removeEventListener("focus", onFocus);
  };
}
