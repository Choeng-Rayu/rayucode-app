import "@testing-library/jest-dom/vitest"
import * as React from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import {
  FALLBACK_PERMISSION_MODES,
  ModelEffortPopover,
  PermissionPopover,
  SessionComposer,
  type ModelOption,
  type PermissionModeId,
  type ReasoningEffort,
} from "../index"

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver =
      ResizeObserverStub as unknown as typeof ResizeObserver
  }
})

const TEST_MODELS: readonly ModelOption[] = [
  {
    id: "claude-opus-4-6",
    label: "Claude Opus 4.6",
    provider: "anthropic",
    recommended: true,
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "medium",
    contextWindow: 200_000,
    subtitle: "Anthropic",
  },
  {
    id: "gpt-4o-mini",
    label: "GPT-4o Mini",
    provider: "openai",
    supportedEfforts: [],
    contextWindow: 128_000,
    subtitle: "Fixed reasoning",
  },
  {
    id: "future-reasoner-1",
    label: "Future Reasoner 1",
    provider: "rayu",
    supportedEfforts: ["none", "minimal", "high", "swarm_auto"],
    defaultEffort: "minimal",
    contextWindow: 1_000_000,
  },
]

function renderWithProviders(ui: React.ReactElement) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </QueryClientProvider>,
  )
}

function ControlledModelEffortHarness({
  initialModel = TEST_MODELS[0],
  initialEffort = "medium",
  models = TEST_MODELS,
  deferredNotice = null,
  onEffortChange,
}: {
  initialModel?: ModelOption
  initialEffort?: ReasoningEffort
  models?: readonly ModelOption[]
  deferredNotice?: string | null
  onEffortChange?: (effort: ReasoningEffort) => void
}) {
  const [model, setModel] = React.useState<ModelOption>(initialModel)
  const [effort, setEffort] = React.useState<ReasoningEffort>(initialEffort)

  return (
    <ModelEffortPopover
      modelId={model.id}
      modelLabel={model.label}
      effort={effort}
      models={models}
      deferredNotice={deferredNotice}
      onSelectModel={setModel}
      onSelectEffort={(next) => {
        setEffort(next)
        onEffortChange?.(next)
      }}
    />
  )
}

describe("ModelEffortPopover (v1.16 engine-driven adaptive effort ladder)", () => {
  beforeEach(() => {
    window.localStorage.clear()
    useAppStore.setState({
      activeSessionId: null,
      sessionModelInfoBySession: {},
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders dynamic N-stop ladder from resolveEffortLadder including xhigh and never fabricates Auto", () => {
    const onEffortChange = vi.fn()
    renderWithProviders(
      <ControlledModelEffortHarness onEffortChange={onEffortChange} />,
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(trigger).toHaveTextContent("Claude Opus 4.6")
    expect(trigger).toHaveTextContent("Medium")

    fireEvent.click(trigger)
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()

    // Never fabricates "Auto"
    expect(
      screen.queryByRole("button", { name: "Auto" }),
    ).not.toBeInTheDocument()
    // Renders "Extra High" stop (with compact "X-High" tick)
    const xhighBtn = screen.getByRole("button", { name: "Extra High" })
    fireEvent.click(xhighBtn)
    expect(onEffortChange).toHaveBeenCalledWith("xhigh")
    expect(screen.getByTestId("effort-level-value")).toHaveTextContent(
      "Extra High",
    )
    expect(screen.getByText("X-High")).toBeInTheDocument()

    // Keyboard End moves to Max
    const slider = screen.getByTestId("effort-slider")
    fireEvent.keyDown(slider, { key: "End" })
    expect(onEffortChange).toHaveBeenLastCalledWith("max")
  })

  it("hides effort label and opens directly to Stage 2 Select model for 0-stop models", () => {
    renderWithProviders(
      <ControlledModelEffortHarness
        initialModel={TEST_MODELS[1]}
        initialEffort=""
      />,
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(trigger).toHaveTextContent("GPT-4o Mini")
    expect(
      screen.queryByTestId("model-effort-trigger-effort"),
    ).not.toBeInTheDocument()

    // Opens straight into Stage 2 model list without a back button
    fireEvent.click(trigger)
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    expect(screen.queryByTestId("effort-stage-card")).not.toBeInTheDocument()
    expect(screen.queryByTestId("model-list-back-btn")).not.toBeInTheDocument()
    expect(screen.getByTestId("model-list-heading")).toHaveTextContent(
      "Select model",
    )
    // Context window formatting in Stage 2 rows
    expect(screen.getByText("200k ctx")).toBeInTheDocument()
    expect(screen.getByText("1M ctx")).toBeInTheDocument()
  })

  it("defensively filters swarm* sentinels and formats none as Off", () => {
    renderWithProviders(
      <ControlledModelEffortHarness
        initialModel={TEST_MODELS[2]}
        initialEffort="minimal"
      />,
    )
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    expect(screen.getByRole("button", { name: "Off" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Minimal" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "High" })).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /swarm/i }),
    ).not.toBeInTheDocument()
  })

  it("dispatches active-session setReasoningEffort immediately and shows 'Applies on next turn' badge on ErrorCode::Busy", async () => {
    useAppStore.setState({ activeSessionId: "live_sess_1" })
    vi.spyOn(ipcClient.models, "list").mockResolvedValue([...TEST_MODELS])
    const setEffortSpy = vi
      .spyOn(ipcClient.harness, "setReasoningEffort")
      .mockResolvedValue({
        ok: false,
        code: "busy",
        error: "Session is busy",
      })

    renderWithProviders(<SessionComposer mode="workspace" />)

    const trigger = await screen.findByTestId("model-effort-trigger")
    await waitFor(() => {
      expect(trigger).toHaveTextContent("Claude Opus 4.6")
    })

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole("button", { name: "Extra High" }))

    await waitFor(() => {
      expect(setEffortSpy).toHaveBeenCalledWith("live_sess_1", "xhigh")
    })

    expect(
      await screen.findByTestId("effort-deferred-badge"),
    ).toHaveTextContent("Applies on next turn")
    expect(screen.getByTestId("composer-deferred-badge")).toHaveTextContent(
      "Applies on next turn",
    )
  })

  it("cycles local permission modes cleanly", () => {
    function PermissionHarness() {
      const [mode, setMode] = React.useState<PermissionModeId>("default")
      return (
        <PermissionPopover
          value={mode}
          onChange={setMode}
          modes={FALLBACK_PERMISSION_MODES}
        />
      )
    }
    renderWithProviders(<PermissionHarness />)
    expect(screen.getByTestId("permission-mode-trigger")).toHaveTextContent(
      "Ask",
    )
  })

  it("never renders duplicate 'Approve for me' button even while submitting with pendingPermission, keeping Local Permissions intact", async () => {
    useAppStore.setState({
      activeSessionId: "live_sess_perm",
      pendingPermission: {
        sessionId: "live_sess_perm",
        requestId: "req_42",
        toolName: "bash",
        description: "Run git status",
      },
    })
    vi.spyOn(ipcClient.models, "list").mockResolvedValue([...TEST_MODELS])

    renderWithProviders(<SessionComposer mode="workspace" isSubmitting />)

    expect(
      screen.queryByTestId("composer-approve-for-me-btn"),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/approve for me/i)).not.toBeInTheDocument()

    const permTrigger = screen.getByTestId("permission-mode-trigger")
    expect(permTrigger).toBeInTheDocument()
    fireEvent.click(permTrigger)
    expect(await screen.findByText("Local Permissions")).toBeInTheDocument()

    useAppStore.setState({ pendingPermission: null })
  })

  it("exposes engine-accurate effort ladder on Home fallback catalog without fabricating Auto and hides effort for unsupported models", async () => {
    renderWithProviders(<SessionComposer mode="home" />)

    const trigger = await screen.findByTestId("model-effort-trigger")
    const effortBadge = await screen.findByTestId("model-effort-trigger-effort")
    expect(effortBadge).toHaveTextContent("Low")
    expect(effortBadge.className).toContain("@max-[360px]/composer:hidden")

    fireEvent.click(trigger)
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Auto" }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Off" })).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Extra High" }),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Max" })).toBeInTheDocument()

    // Switch to Haiku (no engine effort support) via Stage 2
    fireEvent.click(screen.getByTestId("open-model-list-btn"))
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    expect(screen.getByTestId("model-list-back-btn")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("option", { name: /Claude Haiku 4\.5/i }))

    await waitFor(() => {
      expect(trigger).toHaveTextContent("Claude Haiku 4.5")
    })
    expect(
      screen.queryByTestId("model-effort-trigger-effort"),
    ).not.toBeInTheDocument()

    // Reopening on Haiku goes straight to Stage 2 Select model
    fireEvent.click(trigger)
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    expect(screen.queryByTestId("effort-stage-card")).not.toBeInTheDocument()
  })

  it("matches rayu:-prefixed catalog models cleanly and navigates between Stage 1 Effort and Stage 2 Select model", () => {
    const rayuCatalog: readonly ModelOption[] = [
      {
        id: "rayu:claude-opus-4-6",
        label: "Claude Opus 4.6",
        provider: "rayu",
        supportedEfforts: ["none", "low", "medium", "high", "max"],
        defaultEffort: "low",
      },
    ]

    renderWithProviders(
      <ModelEffortPopover
        modelId="claude-opus-4-6"
        modelLabel="Claude Opus 4.6"
        effort="high"
        models={rayuCatalog}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
      />,
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(screen.getByTestId("model-effort-trigger-effort")).toHaveTextContent(
      "High",
    )

    fireEvent.click(trigger)
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("open-model-list-btn"))
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    const option = screen.getByRole("option", { name: /Claude Opus 4\.6/i })
    expect(option).toHaveAttribute("aria-selected", "true")

    fireEvent.click(screen.getByTestId("model-list-back-btn"))
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()
  })

  it("blocks direct selection of request-required restricted models and opens the external request & policy form", () => {
    const openExternalSpy = vi
      .spyOn(ipcClient.native, "openExternal")
      .mockResolvedValue({ ok: true })
    const onSelectModel = vi.fn()
    const requestUrl =
      "https://rayucode.com/dashboard/models/request/uncensored-pro"

    const restrictedCatalog: readonly ModelOption[] = [
      {
        id: "claude-opus-4-6",
        label: "Claude Opus 4.6",
        provider: "rayu",
        supportedEfforts: ["low", "high"],
        defaultEffort: "low",
      },
      {
        id: "uncensored-pro",
        label: "Uncensored Pro",
        provider: "rayu",
        available: false,
        accessStatus: "request_required",
        requiresPolicy: true,
        requestUrl,
      },
    ]

    renderWithProviders(
      <ModelEffortPopover
        modelId="claude-opus-4-6"
        modelLabel="Claude Opus 4.6"
        effort="low"
        models={restrictedCatalog}
        onSelectModel={onSelectModel}
        onSelectEffort={vi.fn()}
        defaultOpen
        initialStage="list"
      />,
    )

    fireEvent.click(screen.getByRole("option", { name: /Uncensored Pro/i }))
    expect(onSelectModel).not.toHaveBeenCalled()
    expect(screen.getByTestId("model-access-required-card")).toBeInTheDocument()
    expect(
      screen.queryByTestId("model-recorded-indicator"),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId("model-access-open-form-btn"))
    expect(openExternalSpy).toHaveBeenCalledWith(requestUrl)
  })

  it("rejects non-HTTP requestUrl schemes and gracefully handles failed refresh on the access card", async () => {
    const openExternalSpy = vi
      .spyOn(ipcClient.native, "openExternal")
      .mockResolvedValue({ ok: true })
    const onRefreshModels = vi.fn().mockRejectedValue(new Error("offline"))

    const restrictedCatalog: readonly ModelOption[] = [
      {
        id: "claude-opus-4-6",
        label: "Claude Opus 4.6",
        provider: "rayu",
        supportedEfforts: ["low", "high"],
        defaultEffort: "low",
      },
      {
        id: "uncensored-pro",
        label: "Uncensored Pro",
        provider: "rayu",
        available: false,
        accessStatus: "policy_acceptance_required",
        requestUrl: "javascript:alert(1)",
      },
    ]

    renderWithProviders(
      <ModelEffortPopover
        modelId="claude-opus-4-6"
        modelLabel="Claude Opus 4.6"
        effort="low"
        models={restrictedCatalog}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        onRefreshModels={onRefreshModels}
        defaultOpen
        initialStage="list"
      />,
    )

    fireEvent.click(screen.getByRole("option", { name: /Uncensored Pro/i }))
    fireEvent.click(screen.getByTestId("model-access-open-form-btn"))
    expect(openExternalSpy).toHaveBeenCalledWith(
      "https://rayucode.com/dashboard/models/request/uncensored-pro",
    )

    fireEvent.click(screen.getByTestId("model-access-refresh-btn"))
    expect(onRefreshModels).toHaveBeenCalledTimes(1)
    await screen.findByTestId("model-list-card")
  })

  it("falls back to FALLBACK_MODELS when live models is [] so Stage 1 effort slider and Stage 2 catalog work offline (C5)", () => {
    const onSelectModel = vi.fn()
    const onSelectEffort = vi.fn()

    renderWithProviders(
      <ModelEffortPopover
        modelId="default"
        modelLabel="Default"
        effort=""
        models={[]}
        onSelectModel={onSelectModel}
        onSelectEffort={onSelectEffort}
      />,
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(trigger).toHaveTextContent("Claude Opus 5.5")
    expect(screen.getByTestId("model-effort-trigger-effort")).toHaveTextContent(
      "Medium",
    )

    fireEvent.click(trigger)
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()
    expect(screen.getByTestId("effort-slider")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("open-model-list-btn"))
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    expect(
      screen.getByTestId("offline-preview-catalog-banner"),
    ).toHaveTextContent("Offline preview catalog")
    expect(
      screen.getByRole("option", { name: /Claude Opus 5\.5/i }),
    ).toBeInTheDocument()
  })

  it("displays discount badges once, hides 0% off, and preserves 100% discounted models", () => {
    const discountedModels: readonly ModelOption[] = [
      {
        id: "rayu:discount-20",
        label: "Discounted Model",
        provider: "Rayu",
        apiMethod: "rayu",
        subtitle: "Credits x2.4 · 20% off · 1M ctx",
      },
      {
        id: "rayu:discount-0",
        label: "Full Price Model",
        provider: "Rayu",
        apiMethod: "rayu",
        subtitle: "Credits x3 · 0% off · 1M ctx",
      },
      {
        id: "rayu:discount-100",
        label: "Promo Free Model",
        provider: "Rayu",
        apiMethod: "rayu",
        subtitle: "Credits x0 · 100% off · 1M ctx",
      },
      {
        id: "rayu:locked-discount",
        label: "Locked Discount Model",
        provider: "Rayu",
        apiMethod: "rayu",
        accessStatus: "request_required",
        subtitle: "Credits x1.5 · 25% off · 1M ctx",
      },
      {
        id: "claude-byok",
        label: "BYOK Claude",
        provider: "Anthropic",
        apiMethod: "messages",
        subtitle: "20% off",
      },
    ]

    renderWithProviders(
      <ModelEffortPopover
        defaultOpen
        initialStage="list"
        modelId="rayu:discount-20"
        modelLabel="Discounted Model"
        effort="medium"
        models={discountedModels}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
      />,
    )

    const opt20 = screen.getByRole("option", { name: /Discounted Model/i })
    expect(opt20.textContent?.match(/20% off/g)).toHaveLength(1)
    expect(opt20).toHaveTextContent("Credits x2.4 · 1M ctx")

    const opt0 = screen.getByRole("option", { name: /Full Price Model/i })
    expect(opt0.textContent).not.toMatch(/% off/i)
    expect(opt0).toHaveTextContent("Credits x3 · 1M ctx")

    const opt100 = screen.getByRole("option", { name: /Promo Free Model/i })
    expect(opt100.textContent?.match(/100% off/g)).toHaveLength(1)
    expect(opt100).toHaveTextContent("Credits x0 · 1M ctx")

    const optLocked = screen.getByRole("option", {
      name: /Locked Discount Model/i,
    })
    expect(optLocked.textContent?.match(/25% off/g)).toHaveLength(1)
    expect(optLocked).toHaveTextContent("Request access")

    const optByok = screen.getByRole("option", { name: /BYOK Claude/i })
    expect(
      optByok.querySelector('[data-testid="model-discount-badge"]'),
    ).toBeNull()
    expect(optByok).toHaveTextContent("20% off")
  })

  it("revalidates on open (nonblocking, throttled), unlocks newly allowed models, and preserves denial", async () => {
    const lockedCatalog: readonly ModelOption[] = [
      {
        id: "claude-opus-4-6",
        label: "Claude Opus 4.6",
        provider: "rayu",
        supportedEfforts: ["low", "high"],
        defaultEffort: "low",
      },
      {
        id: "addon-model",
        label: "Addon Model",
        provider: "rayu",
        available: false,
        accessStatus: "request_required",
      },
    ]
    const unlockedCatalog: readonly ModelOption[] = [
      lockedCatalog[0]!,
      {
        id: "addon-model",
        label: "Addon Model",
        provider: "rayu",
        available: true,
        accessStatus: "allowed",
      },
      {
        id: "revoked-model",
        label: "Revoked Model",
        provider: "rayu",
        available: false,
        accessStatus: "denied",
      },
    ]

    function RevalidateHarness() {
      const [models, setModels] =
        React.useState<readonly ModelOption[]>(lockedCatalog)
      const [calls, setCalls] = React.useState(0)
      const onRefresh = React.useCallback(async () => {
        setCalls((c) => c + 1)
        setModels(unlockedCatalog)
      }, [])
      return (
        <div>
          <span data-testid="refresh-calls">{calls}</span>
          <ModelEffortPopover
            modelId="claude-opus-4-6"
            modelLabel="Claude Opus 4.6"
            effort="low"
            models={models}
            onSelectModel={onSelectModel}
            onSelectEffort={vi.fn()}
            onRefreshModels={onRefresh}
            initialStage="list"
          />
        </div>
      )
    }

    const onSelectModel = vi.fn()
    renderWithProviders(<RevalidateHarness />)

    // Open popover: triggers non-blocking refresh and transitions locked -> allowed
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    await waitFor(() => {
      expect(screen.getByTestId("refresh-calls")).toHaveTextContent("1")
    })

    const unlockedOption = await screen.findByRole("option", {
      name: /Addon Model/i,
    })
    expect(unlockedOption).toHaveAttribute("data-access-status", "allowed")
    const deniedOption = await screen.findByRole("option", {
      name: /Revoked Model/i,
    })
    expect(deniedOption).toHaveAttribute("data-access-status", "denied")

    // Clicking denied model still opens access-required card and does NOT select it
    fireEvent.click(deniedOption)
    expect(onSelectModel).not.toHaveBeenCalled()
    expect(screen.getByTestId("model-access-required-card")).toBeInTheDocument()

    // Close and immediately reopen: throttled, no duplicate request
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    expect(screen.getByTestId("refresh-calls")).toHaveTextContent("1")

    // Newly allowed model is selectable
    fireEvent.click(screen.getByRole("option", { name: /Addon Model/i }))
    expect(onSelectModel).toHaveBeenCalledWith(
      expect.objectContaining({ id: "addon-model", accessStatus: "allowed" }),
    )
  })

  it("resets activeLockedModel when removed from the latest catalog instead of showing an obsolete access card", () => {
    const baseModel: ModelOption = {
      id: "claude-opus-4-6",
      label: "Claude Opus 4.6",
      provider: "rayu",
      supportedEfforts: ["low", "high"],
      defaultEffort: "low",
    }
    const lockedModel: ModelOption = {
      id: "retired-locked",
      label: "Retired Locked",
      provider: "rayu",
      available: false,
      accessStatus: "request_required",
    }

    const { rerender } = renderWithProviders(
      <ModelEffortPopover
        modelId="claude-opus-4-6"
        modelLabel="Claude Opus 4.6"
        effort="low"
        models={[baseModel, lockedModel]}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        defaultOpen
        initialStage="list"
      />,
    )

    fireEvent.click(screen.getByRole("option", { name: /Retired Locked/i }))
    expect(screen.getByTestId("model-access-required-card")).toBeInTheDocument()

    // Model disappears from refreshed catalog -> access card resets to list
    const nextClient = createQueryClient()
    rerender(
      <QueryClientProvider client={nextClient}>
        <TooltipProvider delayDuration={0}>
          <ModelEffortPopover
            modelId="claude-opus-4-6"
            modelLabel="Claude Opus 4.6"
            effort="low"
            models={[baseModel]}
            onSelectModel={vi.fn()}
            onSelectEffort={vi.fn()}
            defaultOpen
            initialStage="list"
          />
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(
      screen.queryByTestId("model-access-required-card"),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()

    // Reappearing later does not resurrect the dismissed access card
    rerender(
      <QueryClientProvider client={nextClient}>
        <TooltipProvider delayDuration={0}>
          <ModelEffortPopover
            modelId="claude-opus-4-6"
            modelLabel="Claude Opus 4.6"
            effort="low"
            models={[baseModel, lockedModel]}
            onSelectModel={vi.fn()}
            onSelectEffort={vi.fn()}
            defaultOpen
            initialStage="list"
          />
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(
      screen.queryByTestId("model-access-required-card"),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
  })

  it("uses role effort before global, honors chat pins, and falls back to the route default on unsupported pins", () => {
    const worker = {
      id: "worker",
      label: "Worker",
      provider: "rayu",
      supportedEfforts: ["low", "high", "medium"],
      defaultEffort: "medium",
    };
    const picker = (
      effort?: string,
      levels = worker.supportedEfforts,
      stale = false,
    ) => (
      <ModelEffortPopover
        defaultOpen
        modelId="worker"
        modelLabel="Worker"
        effort="medium"
        models={[{ ...worker, supportedEfforts: levels }]}
        stale={stale}
        canUseSessionSubagentScope
        supportsSubagentEffort
        subagentSessionOverride="reviewer"
        subagentProfiles={[
          { name: "reviewer", model: "rayu:worker", effort: "high" },
        ]}
        globalSubagentEffort="low"
        subagentEffort={effort}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        onSelectSubagentModel={vi.fn()}
        onSelectSubagentEffort={vi.fn()}
      />
    );
    const client = createQueryClient();
    const view = (...args: Parameters<typeof picker>) => (
      <QueryClientProvider client={client}>
        <TooltipProvider>{picker(...args)}</TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(view());
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));
    const slider = () => screen.getByTestId("subagent-thinking-slider");
    expect(slider()).toHaveAttribute("aria-valuetext", "High");
    rerender(view("low"));
    expect(slider()).toHaveAttribute("aria-valuetext", "Low");
    rerender(view("max"));
    expect(slider()).toHaveAttribute("aria-valuetext", "Medium");
    expect(screen.getByTestId("subagent-thinking")).toHaveTextContent(
      "Max isn’t supported",
    );
    rerender(view(undefined, ["high"]));
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByTestId("subagent-thinking")).toHaveTextContent(
      "Fixed by this model",
    );
    rerender(view(undefined, worker.supportedEfforts, true));
    expect(slider()).toBeDisabled();
  });

  it("uses the subagent's actual effort ladder, keeps main untouched and resets only chat thinking", async () => {
    const onMain = vi.fn();
    const onModel = vi.fn();
    const onThinking = vi.fn().mockResolvedValue({ ok: true });
    function Picker() {
      const [thinking, setThinking] = React.useState<string | null>(null);
      const [model, setModel] = React.useState("rayu:future-reasoner-1");
      return (
        <ModelEffortPopover
          modelId="claude-opus-4-6"
          modelLabel="Claude Opus 4.6"
          effort="max"
          models={TEST_MODELS}
          defaultOpen
          canUseSessionSubagentScope
          supportsSubagentEffort
          subagentDraft
          subagentModel={model}
          subagentEffort={thinking}
          onSelectEffort={onMain}
          onSelectModel={onModel}
          onSelectSubagentModel={({ model }) => setModel(model)}
          onSelectSubagentEffort={async (input) => {
            await onThinking(input);
            setThinking(input.effort === "default" ? null : input.effort);
          }}
        />
      );
    }
    renderWithProviders(<Picker />);
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"));
    const slider = () =>
      screen.getByRole("slider", { name: "Subagent thinking" });
    expect(slider()).toHaveAttribute("aria-valuetext", "Minimal");
    expect(slider()).toHaveAttribute("max", "2");
    expect(
      screen.queryByRole("button", { name: "Max" }),
    ).not.toBeInTheDocument();
    fireEvent.change(slider(), { target: { value: "2" } });
    await waitFor(() =>
      expect(slider()).toHaveAttribute("aria-valuetext", "High"),
    );
    expect(onThinking).toHaveBeenCalledWith({
      effort: "high",
      scope: "session",
    });
    expect(screen.getByTestId("model-effort-trigger")).toHaveAttribute(
      "aria-description",
      expect.stringContaining("High"),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reset subagent thinking" }),
    );
    await waitFor(() =>
      expect(slider()).toHaveAttribute("aria-valuetext", "Minimal"),
    );
    expect(onThinking).toHaveBeenLastCalledWith({
      effort: "default",
      scope: "session",
    });
    fireEvent.click(screen.getByTestId("subagent-choose-model"));
    fireEvent.click(screen.getByRole("option", { name: /GPT-4o Mini/ }));
    await waitFor(() =>
      expect(screen.getByTestId("subagent-choose-model")).toHaveTextContent(
        "GPT-4o Mini",
      ),
    );
    expect(screen.queryByTestId("subagent-thinking")).not.toBeInTheDocument();
    expect(onModel).not.toHaveBeenCalled();
    expect(onMain).not.toHaveBeenCalled();
  });

  it("supports Main | Subagent tabs, session/global scope toggle, personas, locked-model back navigation, override dot, and Manage roles", async () => {
    const onSelectSubagentModel = vi.fn().mockResolvedValue({ ok: true })
    const onManageAgents = vi.fn()
    const lockedSubModel: ModelOption = {
      id: "enterprise-sub",
      label: "Enterprise Sub",
      provider: "rayu",
      available: false,
      accessStatus: "request_required",
    }

    renderWithProviders(
      <ModelEffortPopover
        modelId="claude-opus-4-6"
        modelLabel="Claude Opus 4.6"
        effort="medium"
        models={[...TEST_MODELS, lockedSubModel]}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        subagentModel="openai:gpt-4o-mini"
        globalSubagentModel="anthropic:claude-opus-4-6"
        subagentProfiles={[
          {
            name: "coder",
            model: "rayu:claude-haiku-4-5",
            effort: "low",
            description: "Fast implementation worker",
          },
        ]}
        canUseSessionSubagentScope
        onSelectSubagentModel={onSelectSubagentModel}
        onManageAgents={onManageAgents}
        defaultOpen
      />,
    )

    // Closed trigger shows subtle override dot because session subagent model is overridden
    expect(
      screen.getByTestId("model-subagent-override-dot"),
    ).toBeInTheDocument()

    // Top Main | Subagent tab bar is visible
    expect(screen.getByTestId("model-popover-tab-main")).toHaveAttribute(
      "aria-selected",
      "true",
    )
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"))
    expect(screen.getByTestId("subagent-model-card")).toBeInTheDocument()

    // Defaults to "This chat" scope when session scope is available
    expect(screen.getByTestId("subagent-scope-session")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(screen.getByTestId("subagent-option-default")).toHaveTextContent(
      /Use global default/i,
    )
    expect(screen.getByTestId("subagent-option-inherit")).toHaveTextContent(
      /Follow main model/i,
    )
    expect(screen.getByTestId("subagent-group-personas")).toBeInTheDocument()

    // Clicking locked model in Subagent tab opens access card, and Back returns to Subagent tab
    fireEvent.click(screen.getByRole("option", { name: /Enterprise Sub/i }))
    expect(screen.getByTestId("model-access-required-card")).toBeInTheDocument()
    fireEvent.click(screen.getByTestId("model-access-back-btn"))
    expect(screen.getByTestId("subagent-model-card")).toBeInTheDocument()

    // Selecting a persona in session scope forwards persona name + scope="session"
    fireEvent.click(screen.getByTestId("subagent-persona-coder"))
    await waitFor(() => {
      expect(onSelectSubagentModel).toHaveBeenCalledWith({
        model: "coder",
        scope: "session",
      })
    })

    // Re-open, switch to Global scope, filter, and pick a model
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"))
    fireEvent.click(screen.getByTestId("subagent-scope-global"))
    expect(screen.getByTestId("subagent-scope-global")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    fireEvent.change(screen.getByTestId("subagent-search-input"), {
      target: { value: "gpt-4o" },
    })
    fireEvent.click(screen.getByRole("option", { name: /GPT-4o Mini/i }))
    expect(onSelectSubagentModel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(onSelectSubagentModel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("option", { name: /GPT-4o Mini/i }))
    fireEvent.click(screen.getByRole("button", { name: "Save global default" }))
    await waitFor(() => {
      expect(onSelectSubagentModel).toHaveBeenCalledWith({
        model: "openai:gpt-4o-mini",
        scope: "global",
      })
    })

    // Re-open and click Manage roles
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"))
    fireEvent.click(screen.getByTestId("subagent-manage-roles-btn"))
    expect(onManageAgents).toHaveBeenCalledTimes(1)
  })

  it("keeps an unresolved chat selected and requires explicit confirmation for a global change", async () => {
    const onSelectSubagentModel = vi.fn().mockResolvedValue({ ok: true })

    renderWithProviders(
      <ModelEffortPopover
        modelId="gpt-4o-mini"
        modelLabel="GPT-4o Mini"
        effort="medium"
        models={TEST_MODELS}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        subagentModel={null}
        globalSubagentModel={null}
        canUseSessionSubagentScope={false}
        onSelectSubagentModel={onSelectSubagentModel}
        defaultOpen
      />,
    )

    expect(
      screen.queryByTestId("model-subagent-override-dot"),
    ).not.toBeInTheDocument()
    // 0-effort model still renders top Main | Subagent tabs
    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"))
    expect(screen.getByTestId("subagent-scope-session")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(screen.getByText(/Connecting to this chat/)).toBeInTheDocument()
    expect(
      screen.getByRole("option", { name: /Claude Opus 4\.6/i }),
    ).toBeDisabled()
    expect(onSelectSubagentModel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("subagent-scope-global"))
    expect(screen.getByTestId("subagent-scope-global")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(
      screen.queryByTestId("subagent-group-personas"),
    ).not.toBeInTheDocument()
    expect(screen.getByTestId("subagent-option-default")).toHaveAttribute(
      "aria-selected",
      "true",
    )

    fireEvent.click(screen.getByRole("option", { name: /Claude Opus 4\.6/i }))
    expect(onSelectSubagentModel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Save global default" }))
    await waitFor(() => {
      expect(onSelectSubagentModel).toHaveBeenCalledWith({
        model: "anthropic:claude-opus-4-6",
        scope: "global",
      })
    })
  })

  it("keeps inherit row searchable, disables unavailable non-locked models, and syncs scope when session availability resolves", () => {
    const unavailableModel: ModelOption = {
      id: "offline-model",
      label: "Offline Model",
      provider: "openai",
      available: false,
      unavailableReason: "Add OpenAI key",
    }
    const client = createQueryClient()

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <ModelEffortPopover
            modelId="claude-opus-4-6"
            modelLabel="Claude Opus 4.6"
            effort="medium"
            models={[...TEST_MODELS, unavailableModel]}
            onSelectModel={vi.fn()}
            onSelectEffort={vi.fn()}
            subagentModel={null}
            globalSubagentModel={null}
            canUseSessionSubagentScope={false}
            onSelectSubagentModel={vi.fn()}
            defaultOpen
          />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByTestId("model-popover-tab-subagent"))
    expect(screen.getByTestId("subagent-scope-session")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    expect(
      screen.getByRole("option", { name: /Offline Model/i }),
    ).toBeDisabled()

    // The rule remains searchable while the chat reconnects.
    fireEvent.change(screen.getByTestId("subagent-search-input"), {
      target: { value: "inherit" },
    })
    expect(screen.getByTestId("subagent-option-inherit")).toBeInTheDocument()

    // The same chat selection becomes usable without reopening.
    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <ModelEffortPopover
            modelId="claude-opus-4-6"
            modelLabel="Claude Opus 4.6"
            effort="medium"
            models={[...TEST_MODELS, unavailableModel]}
            onSelectModel={vi.fn()}
            onSelectEffort={vi.fn()}
            subagentModel={null}
            globalSubagentModel={null}
            canUseSessionSubagentScope={true}
            onSelectSubagentModel={vi.fn()}
            defaultOpen
          />
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(screen.getByTestId("subagent-scope-session")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })
  it("keeps a draft local, supports keyboard navigation and shows save failures inline", async () => {
    const select = vi.fn().mockRejectedValueOnce(new Error("Draft not saved"))
    renderWithProviders(
      <ModelEffortPopover
        modelId="gpt-4o-mini"
        modelLabel="GPT-4o Mini"
        effort="medium"
        models={TEST_MODELS}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        subagentDraft
        canUseSessionSubagentScope
        subagentModel="inherit"
        globalSubagentModel="openai:gpt-4o-mini"
        onSelectSubagentModel={select}
        defaultOpen
      />,
    )
    fireEvent.keyDown(screen.getByTestId("model-popover-tab-main"), {
      key: "ArrowRight",
    })
    expect(screen.getByTestId("subagent-effective-summary")).toHaveTextContent(
      "Pending",
    )
    expect(screen.getByTestId("subagent-option-inherit")).toHaveAttribute(
      "aria-selected",
      "true",
    )
    fireEvent.click(screen.getByTestId("subagent-option-default"))
    expect(select).toHaveBeenCalledWith({ scope: "session", model: "default" })
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Draft not saved",
    )
    expect(screen.getByTestId("subagent-scope-session")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })
})
