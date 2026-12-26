import * as React from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react"
import { toast } from "sonner"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { TooltipProvider } from "@/components/ui/tooltip"
import { useAppStore } from "@/lib/app-store"
import { ipcClient } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"

import {
  ModelEffortPopover,
  usePersistedInferenceSettings,
  type ModelOption,
} from "../index"

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}))

const LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
const hosted = (id: string, defaultEffort?: string): ModelOption => ({
  id,
  label: id,
  provider: "rayu",
  apiMethod: "rayu",
  supportedEfforts: defaultEffort ? LEVELS : [],
  ...(defaultEffort ? { defaultEffort } : {}),
})
const CLAUDE = hosted("claude-opus-5-5", "low")
const DEEPSEEK = hosted("deepseek-v4.1-flash-1017-cloud", "high")
const PLAIN = hosted("plain-model")
const CATALOG = [CLAUDE, DEEPSEEK, PLAIN]

function open() {
  const { result, unmount } = renderHook(
    () => usePersistedInferenceSettings(CATALOG),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={createQueryClient()}>
          {children}
        </QueryClientProvider>
      ),
    }
  )
  return {
    effort: () => result.current.effort,
    model: (model: ModelOption) => act(() => result.current.setModel(model)),
    pick: (level: string) => act(() => result.current.setEffort(level)),
    close: unmount,
  }
}

describe("the picked effort and a model's own default", () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.localStorage.setItem("rayu-model-id", CLAUDE.id)
    useAppStore.setState({ activeSessionId: null, sessionModelInfoBySession: {} })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useAppStore.setState({ activeSessionId: null, sessionModelInfoBySession: {} })
  })

  it("starts every model at its own default until a level is picked", async () => {
    const app = open()
    expect(app.effort()).toBe("low")
    await app.model(DEEPSEEK)
    expect(app.effort()).toBe("high")
    app.close()

    const later = open()
    expect(later.effort()).toBe("high")
    await later.model(CLAUDE)
    expect(later.effort()).toBe("low")
  })

  it("takes a picked level to other models and to the next start", async () => {
    const app = open()
    await app.model(DEEPSEEK)
    await app.pick("low")
    await app.model(CLAUDE)
    expect(app.effort()).toBe("low")
    await app.model(PLAIN)
    expect(app.effort()).toBe("")
    app.close()

    const later = open()
    await later.model(DEEPSEEK)
    expect(later.effort()).toBe("low")
  })

  it("forgets the pick when the user goes back to the default", async () => {
    const app = open()
    await app.pick("max")
    await app.pick("low")
    await app.model(DEEPSEEK)
    expect(app.effort()).toBe("high")
  })

  // Older versions saved "low" for every Rayu model, picked or not. DeepSeek
  // never followed it, so nobody loses a setting that worked.
  it.each([
    ["low", "high"],
    ["max", "max"],
  ])("reads the %s an older version saved as %s", async (saved, expected) => {
    window.localStorage.setItem("rayu-effort", saved)
    window.localStorage.setItem("rayu-model-id", DEEPSEEK.id)
    const app = open()
    expect(app.effort()).toBe(expected)

    await app.pick("high")
    app.close()
    expect(open().effort()).toBe("high")
  })

  it("sends a running chat the default of its new model", async () => {
    useAppStore.setState({
      activeSessionId: "session_live_1",
      sessionModelInfoBySession: {
        session_live_1: {
          provider: "rayu",
          model: CLAUDE.id,
          reasoningEffort: "low",
        },
      },
    })
    vi.spyOn(ipcClient.harness, "setModel").mockResolvedValue({ ok: true })
    const setEffort = vi
      .spyOn(ipcClient.harness, "setReasoningEffort")
      .mockResolvedValue({ ok: true })

    const app = open()
    expect(await app.model(DEEPSEEK)).toEqual({ ok: true, effort: "high" })
    expect(setEffort).toHaveBeenCalledWith("session_live_1", "high")
    expect(app.effort()).toBe("high")

    // A level picked in this chat stays with it.
    await app.pick("max")
    expect(await app.model(CLAUDE)).toEqual({ ok: true, effort: "max" })
  })

  it("keeps the earlier pick when the engine refuses a level", async () => {
    const app = open()
    await app.pick("max")
    useAppStore.setState({ activeSessionId: "session_live_1" })
    vi.spyOn(ipcClient.harness, "setReasoningEffort").mockResolvedValue({
      ok: false,
      error: "not now",
    })
    await app.pick("medium")
    app.close()

    useAppStore.setState({ activeSessionId: null })
    expect(open().effort()).toBe("max")
  })
})

describe("the model picker", () => {
  beforeEach(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    vi.mocked(toast).mockClear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  function picker(props: Partial<React.ComponentProps<typeof ModelEffortPopover>>) {
    render(
      <TooltipProvider>
        <ModelEffortPopover
          modelId={CLAUDE.id}
          modelLabel={CLAUDE.label}
          effort="low"
          models={CATALOG}
          onSelectModel={vi.fn()}
          onSelectEffort={vi.fn()}
          defaultOpen
          {...props}
        />
      </TooltipProvider>
    )
  }

  it("names the level the new model really starts at", async () => {
    picker({
      initialStage: "list",
      onSelectModel: async () => ({ ok: true, effort: "high" }),
    })
    fireEvent.click(screen.getByRole("option", { name: /deepseek/i }))
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(`Model: ${DEEPSEEK.label} · High`)
    )
  })

  it("resets DeepSeek to its own default, not to the level for Claude", async () => {
    vi.spyOn(ipcClient.harness, "getConfig").mockResolvedValue({
      values: { "provider.anthropic_reasoning_effort": "low" },
    } as unknown as Awaited<ReturnType<typeof ipcClient.harness.getConfig>>)
    const onSelectEffort = vi.fn()
    picker({
      modelId: DEEPSEEK.id,
      modelLabel: DEEPSEEK.label,
      effort: "max",
      models: [DEEPSEEK],
      onSelectEffort,
    })
    fireEvent.click(screen.getByTestId("effort-reset-btn"))
    await waitFor(() => expect(onSelectEffort).toHaveBeenCalledWith("high"))
  })
})
