import "@testing-library/jest-dom/vitest"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import * as React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type ExecutionTurn } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import {
  ChatStream,
  resetAllLiveTraces,
  traceKeys,
  useLiveTraceStore,
} from "../index"
import type * as DesktopMessageAdapterModule from "../adapter/desktop-message-adapter"

const adapterPerf = vi.hoisted(() => ({
  seenAdapted: new WeakSet<object>(),
  newAdaptedByTurn: new Map<string, number>(),
  proxyReadsByTurn: new Map<string, number>(),
  hostAdapterCalls: 0,
}))

vi.mock("../adapter/desktop-message-adapter", async (importOriginal) => {
  const actual = await importOriginal<typeof DesktopMessageAdapterModule>()
  const proxyByAdapted = new WeakMap<object, object>()
  return {
    ...actual,
    toMessageTurn: (turn: ExecutionTurn) => {
      const adapted = actual.toMessageTurn(turn)
      if (!adapterPerf.seenAdapted.has(adapted)) {
        adapterPerf.seenAdapted.add(adapted)
        adapterPerf.newAdaptedByTurn.set(
          adapted.id,
          (adapterPerf.newAdaptedByTurn.get(adapted.id) ?? 0) + 1
        )
      }
      let proxy = proxyByAdapted.get(adapted)
      if (!proxy) {
        proxy = new Proxy(adapted, {
          get(target, prop, receiver) {
            if (
              prop === "userPrompt" ||
              prop === "answerIntro" ||
              prop === "answerBullets" ||
              prop === "notes" ||
              prop === "groups" ||
              prop === "workedDuration" ||
              prop === "credits" ||
              prop === "timestamp" ||
              prop === "pinned"
            ) {
              adapterPerf.proxyReadsByTurn.set(
                target.id,
                (adapterPerf.proxyReadsByTurn.get(target.id) ?? 0) + 1
              )
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        proxyByAdapted.set(adapted, proxy)
      }
      return proxy
    },
    useDesktopMessageHostAdapter: (
      options: Parameters<typeof actual.useDesktopMessageHostAdapter>[0]
    ) => {
      adapterPerf.hostAdapterCalls += 1
      return actual.useDesktopMessageHostAdapter(options)
    },
  }
})

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

const SESSION_ID = "ses_render_perf_history"
const LIVE_TURN_ID = "live_turn_render_perf_1"
const EMPTY_DIFF = {
  id: "empty",
  file: "",
  additions: 0,
  deletions: 0,
  hint: "",
  lines: [],
}

function makeHistoryTurn(
  index: number,
  overrides: Partial<ExecutionTurn> = {}
): ExecutionTurn {
  return {
    id: `hist_turn_${index}`,
    sessionId: SESSION_ID,
    userPrompt: `Historical prompt ${index}`,
    workedDuration: "",
    notes: [],
    groups: [],
    answerIntro: `Historical answer ${index}`,
    answerBullets: [],
    diffCard: EMPTY_DIFF,
    timestamp: "2m ago",
    credits: "",
    kvCachePct: 0,
    pinned: false,
    ...overrides,
  }
}

function makeLiveTurn(chunk: number): ExecutionTurn {
  return {
    id: LIVE_TURN_ID,
    sessionId: SESSION_ID,
    userPrompt: "Streaming prompt",
    workedDuration: "1s",
    startedAtMs: 1_700_000_000_000,
    isLive: true,
    notes: [],
    groups: [],
    timeline: [],
    activeToolStatus: null,
    answerIntro: `Streaming answer chunk ${chunk}`,
    answerBullets: [],
    diffCard: EMPTY_DIFF,
    timestamp: "Just now",
    credits: "",
    kvCachePct: 0,
    pinned: false,
  }
}

function instrumentExecutionTurnReads(
  turn: ExecutionTurn,
  onRead: () => void
): ExecutionTurn {
  const entries = Object.entries(turn) as Array<[string, unknown]>
  for (const [key, value] of entries) {
    Object.defineProperty(turn, key, {
      enumerable: true,
      configurable: true,
      get() {
        onRead()
        return value
      },
    })
  }
  return turn
}

function pushLiveTurn(turn: ExecutionTurn) {
  useLiveTraceStore.setState((state) => ({
    liveTurnsBySession: {
      ...state.liveTurnsBySession,
      [SESSION_ID]: turn,
    },
  }))
}

function sumCounts(counts: Map<string, number>, ids: Iterable<string>): number {
  let total = 0
  for (const id of ids) {
    total += counts.get(id) ?? 0
  }
  return total
}

function readMetrics(historyIds: string[]) {
  return {
    sourceReads: sourceReadsTotal,
    adaptedHistory: sumCounts(adapterPerf.newAdaptedByTurn, historyIds),
    renderedHistoryFields: sumCounts(adapterPerf.proxyReadsByTurn, historyIds),
  }
}

let sourceReadsTotal = 0

describe("ChatStream long history rendering performance", () => {
  beforeEach(() => {
    resetAllLiveTraces()
    sourceReadsTotal = 0
    adapterPerf.seenAdapted = new WeakSet()
    adapterPerf.newAdaptedByTurn = new Map()
    adapterPerf.proxyReadsByTurn = new Map()
    adapterPerf.hostAdapterCalls = 0
    useAppStore.setState({
      activeRoute: "workspace",
      activeSessionId: SESSION_ID,
      daemonMode: "live",
      pendingStreamPrompt: null,
    })
    vi.spyOn(ipcClient.fileChanges, "get").mockReturnValue(
      new Promise<never>(() => {})
    )
    vi.spyOn(ipcClient.todos, "get").mockReturnValue(new Promise<never>(() => {}))
  })

  afterEach(() => {
    cleanup()
    resetAllLiveTraces()
    vi.restoreAllMocks()
  })

  it.each(["12s", ""])("keeps history stable while streaming with a settled turn and persisted duration %j", (savedDuration) => {
    const historyCount = 100
    const streamTicks = 12
    const history: ExecutionTurn[] = []
    const historyIds: string[] = []
    for (let i = 0; i < historyCount; i += 1) {
      const turn = makeHistoryTurn(
        i,
        i === historyCount - 1
          ? {
              workedDuration: savedDuration,
              credits: "0.42 cr",
              creditsExact: "0.42",
              kvCachePct: 77,
            }
          : undefined
      )
      history.push(
        instrumentExecutionTurnReads(turn, () => {
          sourceReadsTotal += 1
        })
      )
      historyIds.push(turn.id)
    }

    const lastHistoryId = historyIds[historyIds.length - 1]!
    const settledCompletedTurn: ExecutionTurn = {
      ...makeHistoryTurn(historyCount - 1, {
        workedDuration: "12s",
        credits: "0.42 cr",
        creditsExact: "0.42",
        kvCachePct: 77,
      }),
    }
    useLiveTraceStore.setState({
      completedLiveTurnsBySession: {
        [SESSION_ID]: [settledCompletedTurn],
      },
    })

    const queryClient = createQueryClient()
    queryClient.setQueryData<ExecutionTurn[]>(
      traceKeys.turns(SESSION_ID),
      history
    )

    const rendered = render(
      <QueryClientProvider client={queryClient}>
        <ChatStream sessionId={SESSION_ID} />
      </QueryClientProvider>
    )

    act(() => {
      pushLiveTurn(makeLiveTurn(0))
    })

    expect(
      screen.getByTestId(`turn-duration-${lastHistoryId}`)
    ).toHaveTextContent("Worked for 12s")
    expect(
      screen.getAllByTestId(`execution-turn-${lastHistoryId}`)
    ).toHaveLength(1)
    expect(screen.getByText("Streaming answer chunk 0")).toBeInTheDocument()

    const baseline = readMetrics(historyIds)
    expect(baseline.adaptedHistory).toBeGreaterThanOrEqual(historyCount)

    for (let tick = 1; tick <= streamTicks; tick += 1) {
      act(() => {
        pushLiveTurn(makeLiveTurn(tick))
      })
    }

    const after = readMetrics(historyIds)

    expect({
      // Historical ExecutionTurns must not be re-cloned or re-read by
      // toReconcilableTurn on each stream tick.
      historicalSourceReads: after.sourceReads - baseline.sourceReads,
      // Every historical turn keeps its adapted MessageTurn object reference,
      // including the turn reconciled with the settled completed copy.
      historicalMessageTurnAllocations:
        after.adaptedHistory - baseline.adaptedHistory,
      // Completed memoized TurnViews must bail out without reading turn fields
      // or re-rendering while the live turn streams new chunks.
      historicalTurnViewFieldReads:
        after.renderedHistoryFields - baseline.renderedHistoryFields,
    }).toEqual({
      historicalSourceReads: 0,
      historicalMessageTurnAllocations: 0,
      historicalTurnViewFieldReads: 0,
    })

    expect(
      screen.getByText(`Streaming answer chunk ${streamTicks}`)
    ).toBeInTheDocument()
    expect(
      screen.getByTestId(`turn-duration-${lastHistoryId}`)
    ).toHaveTextContent("Worked for 12s")
    rendered.unmount()
  })

  it("does not re-render ChatStream when a parent re-renders with stable props (composer draft boundary)", () => {
    const history = [makeHistoryTurn(1), makeHistoryTurn(2)]
    const queryClient = createQueryClient()

    function ComposerDraftHost() {
      const [draft, setDraft] = React.useState("")
      return (
        <QueryClientProvider client={queryClient}>
          <button
            type="button"
            data-testid="type-draft"
            onClick={() => setDraft((prev) => `${prev}x`)}
          >
            {draft}
          </button>
          <ChatStream sessionId={SESSION_ID} turns={history} />
        </QueryClientProvider>
      )
    }

    render(
      <TooltipProvider delayDuration={0}>
        <ComposerDraftHost />
      </TooltipProvider>
    )

    const initialChatStreamRenders = adapterPerf.hostAdapterCalls
    expect(initialChatStreamRenders).toBeGreaterThan(0)

    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByTestId("type-draft"))
    }

    expect(adapterPerf.hostAdapterCalls).toBe(initialChatStreamRenders)
  })

  it("merges metadata from a settled completed turn when history lacks it", () => {
    const history = [makeHistoryTurn(1)]
    const settledCompletedTurn: ExecutionTurn = {
      ...makeHistoryTurn(1, {
        workedDuration: "12s",
        credits: "0.42 cr",
        creditsExact: "0.42",
        kvCachePct: 77,
      }),
    }
    useLiveTraceStore.setState({
      completedLiveTurnsBySession: {
        [SESSION_ID]: [settledCompletedTurn],
      },
    })
    const queryClient = createQueryClient()
    queryClient.setQueryData<ExecutionTurn[]>(
      traceKeys.turns(SESSION_ID),
      history
    )

    render(
      <QueryClientProvider client={queryClient}>
        <ChatStream sessionId={SESSION_ID} />
      </QueryClientProvider>
    )
    act(() => {
      pushLiveTurn(makeLiveTurn(0))
    })
    act(() => {
      pushLiveTurn(makeLiveTurn(1))
    })

    expect(
      screen.getByTestId("turn-duration-hist_turn_1")
    ).toHaveTextContent("Worked for 12s")
    expect(
      screen.getAllByTestId("execution-turn-hist_turn_1")
    ).toHaveLength(1)
    expect(screen.getByText("Streaming answer chunk 1")).toBeInTheDocument()
  })

  it("keeps retry working with the latest session and turn after switching sessions", async () => {
    const sessionA = "ses_retry_switch_a"
    const sessionB = "ses_retry_switch_b"
    const sharedTurnId = "turn_shared_retry"
    const turnA: ExecutionTurn = {
      ...makeHistoryTurn(1),
      id: sharedTurnId,
      sessionId: sessionA,
      userPrompt: "Shared prompt A",
      answerIntro: "Answer from session A",
    }
    const turnB: ExecutionTurn = {
      ...makeHistoryTurn(1),
      id: sharedTurnId,
      sessionId: sessionB,
      userPrompt: "Shared prompt B",
      answerIntro: "Answer from session B",
    }
    const sendSpy = vi
      .spyOn(ipcClient.trace, "sendPrompt")
      .mockResolvedValue({ ...turnB, answerIntro: "" })
    const queryClient = createQueryClient()

    const rendered = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <ChatStream sessionId={sessionA} turns={[turnA]} />
        </TooltipProvider>
      </QueryClientProvider>
    )
    expect(screen.getByText("Answer from session A")).toBeInTheDocument()

    rendered.rerender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <ChatStream sessionId={sessionB} turns={[turnB]} />
        </TooltipProvider>
      </QueryClientProvider>
    )
    expect(screen.getByText("Answer from session B")).toBeInTheDocument()
    expect(screen.queryByText("Answer from session A")).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId(`turn-retry-${sharedTurnId}`))
    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: sessionB,
          prompt: "Shared prompt B",
        })
      )
    })
  })
})
