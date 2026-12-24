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
    </QueryClientProvider>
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
    useAppStore.setState({ activeSessionId: null, sessionModelInfoBySession: {} })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("renders dynamic N-stop ladder from resolveEffortLadder including xhigh and never fabricates Auto", () => {
    const onEffortChange = vi.fn()
    renderWithProviders(
      <ControlledModelEffortHarness onEffortChange={onEffortChange} />
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(trigger).toHaveTextContent("Claude Opus 4.6")
    expect(trigger).toHaveTextContent("Medium")

    fireEvent.click(trigger)
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()

    // Never fabricates "Auto"
    expect(screen.queryByRole("button", { name: "Auto" })).not.toBeInTheDocument()
    // Renders "Extra High" stop (with compact "X-High" tick)
    const xhighBtn = screen.getByRole("button", { name: "Extra High" })
    fireEvent.click(xhighBtn)
    expect(onEffortChange).toHaveBeenCalledWith("xhigh")
    expect(screen.getByTestId("effort-level-value")).toHaveTextContent(
      "Extra High"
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
      />
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(trigger).toHaveTextContent("GPT-4o Mini")
    expect(
      screen.queryByTestId("model-effort-trigger-effort")
    ).not.toBeInTheDocument()

    // Opens straight into Stage 2 model list without a back button
    fireEvent.click(trigger)
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    expect(screen.queryByTestId("effort-stage-card")).not.toBeInTheDocument()
    expect(
      screen.queryByTestId("model-list-back-btn")
    ).not.toBeInTheDocument()
    expect(screen.getByTestId("model-list-heading")).toHaveTextContent(
      "Select model"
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
      />
    )
    fireEvent.click(screen.getByTestId("model-effort-trigger"))
    expect(screen.getByRole("button", { name: "Off" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Minimal" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "High" })).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /swarm/i })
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
      await screen.findByTestId("effort-deferred-badge")
    ).toHaveTextContent("Applies on next turn")
    expect(screen.getByTestId("composer-deferred-badge")).toHaveTextContent(
      "Applies on next turn"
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
      "Ask"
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
      screen.queryByTestId("composer-approve-for-me-btn")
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
    expect(screen.queryByRole("button", { name: "Auto" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Off" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Extra High" })).toBeInTheDocument()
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
      screen.queryByTestId("model-effort-trigger-effort")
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
      />
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(screen.getByTestId("model-effort-trigger-effort")).toHaveTextContent(
      "High"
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
      />
    )

    fireEvent.click(screen.getByRole("option", { name: /Uncensored Pro/i }))
    expect(onSelectModel).not.toHaveBeenCalled()
    expect(screen.getByTestId("model-access-required-card")).toBeInTheDocument()
    expect(screen.queryByTestId("model-recorded-indicator")).not.toBeInTheDocument()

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
      />
    )

    fireEvent.click(screen.getByRole("option", { name: /Uncensored Pro/i }))
    fireEvent.click(screen.getByTestId("model-access-open-form-btn"))
    expect(openExternalSpy).toHaveBeenCalledWith(
      "https://rayucode.com/dashboard/models/request/uncensored-pro"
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
      />
    )

    const trigger = screen.getByTestId("model-effort-trigger")
    expect(trigger).toHaveTextContent("Claude Opus 5.5")
    expect(screen.getByTestId("model-effort-trigger-effort")).toHaveTextContent(
      "Medium"
    )

    fireEvent.click(trigger)
    expect(screen.getByTestId("effort-stage-card")).toBeInTheDocument()
    expect(screen.getByTestId("effort-slider")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("open-model-list-btn"))
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
    expect(
      screen.getByTestId("offline-preview-catalog-banner")
    ).toHaveTextContent("Offline preview catalog")
    expect(
      screen.getByRole("option", { name: /Claude Opus 5\.5/i })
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
      />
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

    const optLocked = screen.getByRole("option", { name: /Locked Discount Model/i })
    expect(optLocked.textContent?.match(/25% off/g)).toHaveLength(1)
    expect(optLocked).toHaveTextContent("Request access")

    const optByok = screen.getByRole("option", { name: /BYOK Claude/i })
    expect(optByok.querySelector('[data-testid="model-discount-badge"]')).toBeNull()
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
      const [models, setModels] = React.useState<readonly ModelOption[]>(lockedCatalog)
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

    const unlockedOption = await screen.findByRole("option", { name: /Addon Model/i })
    expect(unlockedOption).toHaveAttribute("data-access-status", "allowed")
    const deniedOption = await screen.findByRole("option", { name: /Revoked Model/i })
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
      expect.objectContaining({ id: "addon-model", accessStatus: "allowed" })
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
      />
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
      </QueryClientProvider>
    )
    expect(screen.queryByTestId("model-access-required-card")).not.toBeInTheDocument()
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
      </QueryClientProvider>
    )
    expect(screen.queryByTestId("model-access-required-card")).not.toBeInTheDocument()
    expect(screen.getByTestId("model-list-card")).toBeInTheDocument()
  })
})
