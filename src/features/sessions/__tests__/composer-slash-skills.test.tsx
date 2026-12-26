import "@testing-library/jest-dom/vitest"
import * as React from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { readCompactionFrame } from "@rayu-dev/rayucode-message-ui"
import {
  act,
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
import { startSessionLiveTurn } from "@/features/execution-trace"
import { useAppStore } from "@/lib/app-store"
import { ipcClient, type CommandDescriptor } from "@/lib/ipc-client"
import { createQueryClient } from "@/lib/query-client"
import {
  isBuiltinClaudeSetupInput,
  redactRayuSecretsForDisplay,
} from "../../../../electron/shared/session-slash-requests.js"

import { SessionComposer } from "../index"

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

const LIVE_COMMANDS: readonly CommandDescriptor[] = [
  {
    name: "compact",
    description: "Summarize conversation history to free context",
    category: "session",
    requires_session: true,
    dispatch: { kind: "api_request", req: "compact" },
  },
  {
    name: "effort",
    description: "Set reasoning effort for the active session",
    category: "model",
    arg_hint: "<low|medium|high|xhigh|max>",
    requires_session: true,
    dispatch: { kind: "api_request", req: "set_reasoning_effort" },
  },
  {
    name: "review",
    description: "Run an engineering review pass",
    category: "quality",
    requires_session: true,
    dispatch: { kind: "runtime_command", command: "review" },
  },
]

function renderComposer(
  props?: Partial<React.ComponentProps<typeof SessionComposer>>
) {
  const client = createQueryClient()
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <SessionComposer
          mode="workspace"
          commands={LIVE_COMMANDS}
          {...props}
        />
      </TooltipProvider>
    </QueryClientProvider>
  )
}

describe("SessionComposer v1.16 live slash commands & skills", () => {
  beforeEach(() => {
    window.localStorage.clear()
    useAppStore.setState({ activeSessionId: "sess_live_42" })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    cleanup()
  })

  it("does not open slash menu inside URLs or file paths", () => {
    renderComposer()
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()

    fireEvent.change(input, { target: { value: "https://example.com" } })
    expect(screen.queryByTestId("composer-slash-menu")).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: "src/app/index.ts" } })
    expect(screen.queryByTestId("composer-slash-menu")).not.toBeInTheDocument()
  })

  it("attaches a whole nested folder by keyboard and a dropped file by native path", async () => {
    const findMentions = vi.spyOn(ipcClient.workspace, "findMentions").mockResolvedValue([
      { path: "src/Empty Folder", name: "Empty Folder", isDirectory: true },
    ])
    vi.spyOn(ipcClient.workspace, "getDroppedFilePath").mockReturnValue("/tmp/other project/notes.txt")
    const onSubmit = vi.fn()
    renderComposer({ onSubmit })

    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "Review @src/Em" } })
    expect(await screen.findByRole("button", { name: /src\/Empty Folder/ })).toBeInTheDocument()
    expect(findMentions).toHaveBeenCalledWith("src/em", "sess_live_42")
    fireEvent.keyDown(input, { key: "Tab" })

    const surface = screen.getByTestId("composer-inner")
    const dataTransfer = {
      types: ["Files"],
      files: [new File(["test"], "notes.txt", { type: "text/plain" })],
    }
    fireEvent.dragEnter(surface, { dataTransfer })
    expect(screen.getByTestId("composer-drop-overlay")).toBeInTheDocument()
    fireEvent.drop(surface, { dataTransfer })
    expect(screen.getByText("Attaching files…")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText("notes.txt")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      prompt: "[Attached folder: src/Empty Folder]\n[Attached file: /tmp/other project/notes.txt]\n\nReview",
    }))
  })

  it("attaches dropped OS folders as folders and accepts file-tree drags", async () => {
    vi.spyOn(ipcClient.workspace, "getDroppedFilePath").mockReturnValue("/tmp/projects/src/components")
    vi.spyOn(ipcClient.workspace, "resolveDroppedReferences").mockResolvedValue([
      { path: "/tmp/projects/src/components", isDirectory: true },
    ])
    const onSubmit = vi.fn()
    renderComposer({ onSubmit })

    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    const surface = screen.getByTestId("composer-inner")

    // 1. OS folder drop resolved via native stat -> kind: "folder" (handles trailing-slash mismatch too)
    const folderDrop = {
      types: ["Files", "text/uri-list"],
      files: [new File([], "components", { type: "" })],
      getData: (type: string) =>
        type === "text/uri-list" ? "file:///tmp/projects/src/components/\n" : "",
    }
    fireEvent.dragEnter(surface, { dataTransfer: folderDrop })
    expect(screen.getByText("Drop images, files, or folders to attach")).toBeInTheDocument()
    fireEvent.drop(surface, { dataTransfer: folderDrop })
    expect(await screen.findByText("components")).toBeInTheDocument()

    // 1b. URI-only OS drop when getDroppedFilePath returns empty still attaches once without error
    vi.spyOn(ipcClient.workspace, "getDroppedFilePath").mockReturnValue(undefined)
    vi.spyOn(ipcClient.workspace, "resolveDroppedReferences").mockResolvedValue([
      { path: "/tmp/projects/docs", isDirectory: true },
    ])
    const uriOnlyDrop = {
      types: ["Files", "text/uri-list"],
      files: [new File([], "docs", { type: "" })],
      getData: (type: string) =>
        type === "text/uri-list" ? "file:///tmp/projects/docs/\n" : "",
    }
    fireEvent.drop(surface, { dataTransfer: uriOnlyDrop })
    expect(await screen.findByText("docs")).toBeInTheDocument()

    // 2. Internal Desktop Files tree drag (folder + file)
    const treeDrag = {
      types: ["application/x-rayu-workspace-mention", "text/uri-list"],
      files: [],
      getData: (type: string) =>
        type === "application/x-rayu-workspace-mention"
          ? JSON.stringify([
              { path: "packages/ui", name: "ui", isDirectory: true },
              { path: "src/index.ts", name: "index.ts", isDirectory: false },
            ])
          : "",
    }
    fireEvent.drop(surface, { dataTransfer: treeDrag })
    expect(await screen.findByText("ui")).toBeInTheDocument()
    expect(await screen.findByText("index.ts")).toBeInTheDocument()

    fireEvent.change(input, { target: { value: "Audit" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      prompt:
        "[Attached folder: /tmp/projects/src/components]\n" +
        "[Attached folder: /tmp/projects/docs]\n" +
        "[Attached folder: packages/ui]\n" +
        "[Attached file: src/index.ts]\n\nAudit",
    }))
  })

  it("renders two-group slash popover (Engine Commands + Skills) with arg_hint", async () => {
    renderComposer()
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()

    fireEvent.change(input, { target: { value: "/" } })

    const menu = await screen.findByTestId("composer-slash-menu")
    expect(menu).toBeInTheDocument()
    expect(screen.getByTestId("slash-group-engine")).toHaveTextContent(
      "Engine Commands"
    )
    expect(screen.getByText("/compact")).toBeInTheDocument()
    expect(screen.getByText("/effort")).toBeInTheDocument()
    expect(screen.getByText("<low|medium|high|xhigh|max>")).toBeInTheDocument()
    expect(await screen.findByTestId("slash-group-skills")).toHaveTextContent(
      "Skills"
    )
  })

  it("opens plan and usage for /usage, without a chat and without sending text", async () => {
    useAppStore.setState({ activeSessionId: null, usageOpen: false })
    const onSubmit = vi.fn()
    renderComposer({ onSubmit, commands: undefined })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "/usage" } })
    expect(await screen.findByTestId("slash-group-engine")).toHaveTextContent(
      "/usage"
    )
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => expect(useAppStore.getState().usageOpen).toBe(true))
    expect(input).toHaveValue("")
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("dispatches /compact via real compact RPC rather than sending prompt text", async () => {
    const onSubmit = vi.fn()
    const compactSpy = vi
      .spyOn(ipcClient.harness, "compact")
      .mockResolvedValue({ ok: true, message: "Context compacted" })

    renderComposer({ onSubmit })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()

    fireEvent.change(input, { target: { value: "/compact" } })
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(compactSpy).toHaveBeenCalledWith("sess_live_42", "")
    })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(
      await screen.findByTestId("composer-command-feedback")
    ).toHaveTextContent("Context compacted")
  })

  it("shows that a compaction is running and how it ended, only in its chat", async () => {
    vi.spyOn(ipcClient.harness, "compact").mockResolvedValue({
      ok: true,
      message: "Compacting context",
      outcomeFollows: true,
    })
    renderComposer()
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "/compact" } })
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.keyDown(input, { key: "Enter" })

    await screen.findByText(/^Compacting the context/)
    expect(screen.getByTestId("composer-command-feedback")).toHaveAttribute(
      "data-feedback-status",
      "running"
    )
    expect(input).toHaveValue("")

    act(() => useAppStore.setState({ activeSessionId: "sess_other" }))
    expect(screen.queryByTestId("composer-command-feedback")).toBeNull()
    act(
      () =>
        void readCompactionFrame({
          ev: "compaction_ended",
          session_id: "sess_live_42",
          succeeded: false,
          trigger: "manual",
          message: "Compaction failed: no answer. Nothing was changed.",
        })
    )
    expect(screen.queryByTestId("composer-command-feedback")).toBeNull()

    act(() => useAppStore.setState({ activeSessionId: "sess_live_42" }))
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing was changed")
    fireEvent.click(screen.getByRole("button", { name: "Dismiss command error" }))
    expect(screen.queryByTestId("composer-command-feedback")).toBeNull()
  })

  it.each([
    ["/rename Release notes", "rename_session", { title: "Release notes" }],
    ["/save Important notes", "set_session_saved", { label: "Important notes" }],
    ["/rewind 2", "rewind", { message_index: 2 }],
    ["/fork", "fork_session", {}],
    ["/clear", "clear", {}],
  ] as const)("routes %s through the typed session request", async (inputText, req, params) => {
    const route = vi.spyOn(ipcClient.harness, "runSessionSlashRequest").mockResolvedValue(undefined)
    const runtime = vi.spyOn(ipcClient.harness, "runtimeCommand")
    const onSubmit = vi.fn()
    renderComposer({ onSubmit, commands: [{
      name: inputText.split(" ")[0].slice(1), description: "Session control", category: "session",
      requires_session: true, dispatch: { kind: "api_request", req },
    }] })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: inputText } })
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(route).toHaveBeenCalledWith("sess_live_42", { req, ...params }))
    // Only the context circle asks for its numbers.
    expect(runtime.mock.calls.filter(([, command]) => command !== "context")).toEqual([])
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("runs a pending command once and preserves a newer draft", async () => {
    let resolve!: (result: { ok: true; message: string }) => void
    const promise = new Promise<{ ok: true; message: string }>((done) => {
      resolve = done
    })
    const compact = vi.spyOn(ipcClient.harness, "compact").mockReturnValue(promise)
    const onSubmit = vi.fn()
    renderComposer({ onSubmit })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "/compact" } })
    fireEvent.keyDown(input, { key: "Enter" })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(compact).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { value: "My next prompt" } })
    resolve({ ok: true, message: "Compaction scheduled" })
    expect(await screen.findByText("Compaction scheduled")).toBeInTheDocument()
    expect(input).toHaveValue("My next prompt")
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("rejects unexpected /clear arguments without starting a new session", async () => {
    const route = vi.spyOn(ipcClient.harness, "runSessionSlashRequest")
    renderComposer({ commands: [{ name: "clear", description: "Start a new session", category: "session",
      requires_session: true, dispatch: { kind: "api_request", req: "clear" },
    }] })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "/clear extra" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(await screen.findByText("Usage: /clear")).toBeInTheDocument()
    expect(route).not.toHaveBeenCalled()
    expect(input).toHaveValue("/clear extra")
  })

  it("opens the model list for /model without a session", async () => {
    useAppStore.setState({ activeSessionId: null })
    const setModel = vi.spyOn(ipcClient.harness, "setModel")
    renderComposer({ commands: [
      { name: "models-refresh", description: "Refresh the model list", category: "model",
        dispatch: { kind: "runtime_command", command: "refresh_model_list" } },
      { name: "model", description: "Switch model", category: "model",
        requires_session: true, arg_hint: "<model-id>", dispatch: { kind: "api_request", req: "set_model" } },
    ] })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "/model" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(screen.getByTestId("model-list-card")).toBeInTheDocument())
    expect(setModel).not.toHaveBeenCalled()
  })

  it("runs a global command from Home and retains its multiline output", async () => {
    useAppStore.setState({ activeSessionId: null })
    const global = vi.spyOn(ipcClient.harness, "globalRuntimeCommand").mockResolvedValue({
      command: "doctor", data: { checks: [] }, message: "Engine healthy\nSocket connected",
    })
    const onSubmit = vi.fn()
    renderComposer({ onSubmit, commands: [{ name: "doctor", description: "Diagnostics", category: "runtime",
      dispatch: { kind: "runtime_command", command: "doctor" },
    }] })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()
    fireEvent.change(input, { target: { value: "/doctor" } })
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(await screen.findByText("Command output")).toBeInTheDocument()
    expect(global).toHaveBeenCalledWith("doctor", [])
    expect(screen.getByText(/Socket connected/)).toBeInTheDocument()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("dispatches /effort high via real setReasoningEffort RPC and preserves input on error", async () => {
    const onSubmit = vi.fn()
    const setEffortSpy = vi
      .spyOn(ipcClient.harness, "setReasoningEffort")
      .mockResolvedValue({ ok: true })

    renderComposer({ onSubmit })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()

    fireEvent.change(input, { target: { value: "/effort high" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(setEffortSpy).toHaveBeenCalledWith("sess_live_42", "high")
    })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(
      await screen.findByTestId("composer-command-feedback")
    ).toHaveTextContent("Reasoning effort set to High")

    // Error preserves user input so they can fix typos immediately
    setEffortSpy.mockResolvedValueOnce({
      ok: false,
      code: "invalid_request",
      error: "Unsupported effort level: turbo",
    })
    fireEvent.change(input, { target: { value: "/effort turbo" } })
    fireEvent.keyDown(input, { key: "Enter" })

    const feedback = await screen.findByTestId("composer-command-feedback")
    expect(feedback).toHaveAttribute("data-feedback-status", "error")
    expect(feedback).toHaveTextContent("Unsupported effort level: turbo")
    expect(input).toHaveValue("/effort turbo")
  })

  it("toggles Orchestrator mode via + menu with clean prompt submission and reverts on chip removal", async () => {
    const onSubmit = vi.fn()
    const setPermSpy = vi
      .spyOn(ipcClient.harness, "setPermissionMode")
      .mockResolvedValue({ ok: true })

    renderComposer({ onSubmit })

    // Open + menu and toggle Orchestrator mode on
    fireEvent.click(screen.getByTestId("composer-plus-trigger"))
    const orchBtn = await screen.findByTestId("composer-toggle-orchestrator")
    fireEvent.click(orchBtn)

    await waitFor(() => {
      expect(setPermSpy).toHaveBeenCalledWith("sess_live_42", "orchestrator")
    })
    expect(
      screen.getByTestId("composer-skill-token-orchestrator")
    ).toBeInTheDocument()

    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    expect(input).toHaveAttribute(
      "placeholder",
      expect.stringContaining("Orchestrator")
    )

    // Submitting sends clean prompt text (no bogus "/orchestrator " prefix) with permissionMode: "orchestrator"
    fireEvent.change(input, { target: { value: "Refactor auth module" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "Refactor auth module",
          permissionMode: "orchestrator",
        })
      )
    })

    // Removing the orchestrator mode chip reverts permission mode to default
    fireEvent.click(screen.getByTestId("composer-plus-trigger"))
    // Toggle off -> on so chip re-appears, then click the chip to remove
    fireEvent.click(await screen.findByTestId("composer-toggle-orchestrator"))
    fireEvent.click(screen.getByTestId("composer-plus-trigger"))
    fireEvent.click(await screen.findByTestId("composer-toggle-orchestrator"))
    fireEvent.click(screen.getByTestId("composer-skill-token-orchestrator"))
    await waitFor(() => {
      expect(setPermSpy).toHaveBeenLastCalledWith("sess_live_42", "default")
    })

    // If the daemon rejects toggling Orchestrator on, the chip is also cleared on revert
    setPermSpy.mockResolvedValueOnce({
      ok: false,
      error: "Orchestrator mode unavailable",
    })
    fireEvent.click(screen.getByTestId("composer-plus-trigger"))
    fireEvent.click(await screen.findByTestId("composer-toggle-orchestrator"))
    await waitFor(() => {
      expect(
        screen.queryByTestId("composer-skill-token-orchestrator")
      ).not.toBeInTheDocument()
    })
  })

  it("supports /orchestrator [task] and /mode orchestrator including Home pre-session and rejects invalid mode", async () => {
    const onSubmit = vi.fn()
    const setPermSpy = vi
      .spyOn(ipcClient.harness, "setPermissionMode")
      .mockResolvedValue({ ok: true })

    renderComposer({ onSubmit })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })

    // Invalid mode argument produces an error and preserves input
    fireEvent.change(input, { target: { value: "/mode invalid_mode" } })
    fireEvent.keyDown(input, { key: "Enter" })
    const errFeedback = await screen.findByTestId("composer-command-feedback")
    expect(errFeedback).toHaveAttribute("data-feedback-status", "error")
    expect(input).toHaveValue("/mode invalid_mode")
    expect(setPermSpy).not.toHaveBeenCalled()

    // `/orchestrator <task>` switches to orchestrator mode AND immediately submits the task
    fireEvent.change(input, {
      target: { value: "/orchestrator Migrate payments service" },
    })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => {
      expect(setPermSpy).toHaveBeenCalledWith("sess_live_42", "orchestrator")
    })
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt: "Migrate payments service",
          permissionMode: "orchestrator",
        })
      )
    })

    // Pre-session HomeView allows `/mode orchestrator` without error
    cleanup()
    useAppStore.setState({ activeSessionId: null })
    setPermSpy.mockClear()
    const onModeChange = vi.fn()
    renderComposer({
      mode: "home",
      onPermissionModeChange: onModeChange,
      commands: [
        ...LIVE_COMMANDS,
        {
          name: "mode",
          description: "Change permission mode",
          category: "tools",
          requires_session: true,
          dispatch: { kind: "api_request", req: "set_permission_mode" },
        },
      ],
    })
    const homeInput = screen.getByRole("textbox", { name: "Message RayuCode" })
    fireEvent.change(homeInput, { target: { value: "/mode orchestrator" } })
    fireEvent.keyDown(homeInput, { key: "Enter" })
    await waitFor(() => {
      expect(onModeChange).toHaveBeenCalledWith("orchestrator")
    })
    expect(await screen.findByTestId("composer-command-feedback")).toHaveTextContent(
      "Permission mode set to Orchestrator"
    )
  })

  it("exposes separated /claude-code and /claude-desktop commands, submits on click, and completes on Tab", async () => {
    const onSubmit = vi.fn()
    renderComposer({
      onSubmit,
      commands: undefined,
    })
    const input = screen.getByRole("textbox", { name: "Reply to RayuCode" })
    input.focus()

    fireEvent.change(input, { target: { value: "/claude" } })
    expect(await screen.findByText("/claude-code")).toBeInTheDocument()
    expect(screen.getByText("/claude-desktop")).toBeInTheDocument()

    // Tab completes with trailing space for optional args (`restore` / model)
    fireEvent.keyDown(input, { key: "Tab" })
    expect(input).toHaveValue("/claude-code ")
    expect(onSubmit).not.toHaveBeenCalled()

    // Typing `/claude-code restore` + Enter submits straight as an AI turn
    fireEvent.change(input, { target: { value: "/claude-code restore" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "/claude-code restore" })
      )
    })

    // Clicking `/claude-desktop` from the menu immediately submits `/claude-desktop`
    onSubmit.mockClear()
    fireEvent.change(input, { target: { value: "/claude" } })
    const desktopBtn = await screen.findByText("/claude-desktop")
    fireEvent.click(desktopBtn)
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "/claude-desktop" })
      )
    })
  })

  it("redacts pasted Rayu API keys in live Desktop chat turns and enforces Claude setup command boundaries", () => {
    expect(isBuiltinClaudeSetupInput("/claude-code")).toBe(true)
    expect(isBuiltinClaudeSetupInput("/CLAUDE-DESKTOP restore")).toBe(true)
    expect(isBuiltinClaudeSetupInput(" /claude-code")).toBe(false)
    expect(isBuiltinClaudeSetupInput("/claude-code/settings.json")).toBe(false)
    expect(isBuiltinClaudeSetupInput("/claude-coder")).toBe(false)

    const secret = ["rayu_sk_live_", "0123456789abcdefABCDEF"].join("")
    expect(redactRayuSecretsForDisplay(secret)).toBe("[REDACTED_SECRET]")
    expect(redactRayuSecretsForDisplay(`RAYU_API_KEY=${secret}`)).toBe(
      "RAYU_API_KEY=[REDACTED_SECRET]"
    )
    expect(redactRayuSecretsForDisplay("hello world")).toBe("hello world")

    const liveTurn = startSessionLiveTurn({
      sessionId: "ses_secret_redact",
      userPrompt: `Use this key: ${secret}`,
      startedAtMs: Date.now(),
    })
    expect(liveTurn.userPrompt).toBe("Use this key: [REDACTED_SECRET]")
  })
})
