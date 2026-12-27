import * as React from "react";
import { EngineBlockedPanel } from "@rayu-dev/rayucode-message-ui";

import { Button } from "@/components/ui/button";
import { useAppStore } from "@/lib/app-store";
import { callRpc, postToHost } from "@/lib/rpc-client";
import { WINDOWS_SECURITY_URL } from "../../../../../../electron/shared/engine-block.js";

const COMPONENTS = { Button };

/** Shows what to do when Windows refuses to start the engine, instead of "offline". */
export function EngineBlockedGate({ children }: { children: React.ReactNode }) {
  const blockedBy = useAppStore((s) => s.daemonStatus.blockedBy);
  const setDaemonStatus = useAppStore((s) => s.setDaemonStatus);
  const [isTrying, setTrying] = React.useState(false);

  // While the engine starts again it is not known yet whether Windows allows it.
  const [block, setBlock] = React.useState(blockedBy);
  if (!isTrying && blockedBy !== block) setBlock(blockedBy);

  if (!block) return children;
  return (
    <div className="h-screen w-screen overflow-y-auto bg-canvas">
      <div className="flex min-h-full items-center justify-center px-5 py-8">
        <EngineBlockedPanel
          block={block}
          isTrying={isTrying}
          onOpenSecurity={() =>
            postToHost({ type: "rayucode.editor.openExternal", url: WINDOWS_SECURITY_URL })
          }
          onTryAgain={() => {
            setTrying(true);
            void callRpc("daemon.reconnect")
              .then(setDaemonStatus)
              .catch(() => {})
              .finally(() => setTrying(false));
          }}
          components={COMPONENTS}
        />
      </div>
    </div>
  );
}
