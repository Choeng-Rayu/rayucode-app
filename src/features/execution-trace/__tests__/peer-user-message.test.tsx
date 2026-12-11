import { QueryClient } from "@tanstack/react-query"
import { beforeEach, describe, expect, it } from "vitest"

import {
  clearSessionLiveTurn,
  processHarnessFrame,
  useLiveTraceStore,
} from "../hooks/live-trace-store"

describe("live-trace-store peer_user_message mirroring", () => {
  beforeEach(() => {
    clearSessionLiveTurn("sess_peer_1")
    clearSessionLiveTurn("sess_peer_2")
  })

  it("starts a live mirrored turn with the peer UI prompt before assistant deltas arrive", () => {
    const qc = new QueryClient()
    processHarnessFrame(
      {
        ev: "peer_user_message",
        session_id: "sess_peer_1",
        content: "Fix the shared socket race",
        product: "cli",
      },
      qc
    )

    const liveTurn = useLiveTraceStore.getState().liveTurnsBySession.sess_peer_1
    expect(liveTurn).toBeDefined()
    expect(liveTurn?.isLive).toBe(true)
    expect(liveTurn?.userPrompt).toBe("Fix the shared socket race")
    expect(liveTurn?.activeToolStatus).toBe("From CLI...")
    expect(
      useLiveTraceStore.getState().daemonSessionStatusBySession.sess_peer_1
        ?.status
    ).toBe("running")
  })

  it("fills in a blank live turn prompt when session_status running arrives before peer_user_message", () => {
    const qc = new QueryClient()
    processHarnessFrame(
      {
        ev: "session_status",
        session_id: "sess_peer_2",
        status: "running",
      },
      qc
    )
    expect(
      useLiveTraceStore.getState().liveTurnsBySession.sess_peer_2?.userPrompt
    ).toBe("")

    processHarnessFrame(
      {
        ev: "peer_user_message",
        session_id: "sess_peer_2",
        content: "Prompt typed in VS Code",
        product: "vscode",
      },
      qc
    )

    const liveTurn = useLiveTraceStore.getState().liveTurnsBySession.sess_peer_2
    expect(liveTurn?.isLive).toBe(true)
    expect(liveTurn?.userPrompt).toBe("Prompt typed in VS Code")
  })
})
