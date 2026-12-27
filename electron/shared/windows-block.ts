import { execFile } from "node:child_process"

import type { EngineBlock, WindowsBlock } from "./engine-block.js"

/** Windows refuses to start the engine. A download of the same or another version does not help. */
export class EngineBlockedError extends Error {
  constructor(
    readonly block: WindowsBlock,
    options?: { cause?: unknown }
  ) {
    super(
      block === "smart-app-control"
        ? "Windows Smart App Control blocks the Rayu engine."
        : "Windows does not start the Rayu engine. An antivirus or a rule of your company can be the reason.",
      options
    )
    this.name = "EngineBlockedError"
  }
}

const BLOCKED_BY_POLICY = 4551
const POLICY_TEXT =
  /smart app control|application control(?:\s*\/\s*wdac)?\s+policy|0x800711c7|ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION|\b4551\b/i

/**
 * Whether this error means that Windows did not start a program that is there.
 * Node has no name for "blocked by policy" (4551) and only says "spawn UNKNOWN".
 */
export function didWindowsRefuse(error: unknown): boolean {
  if (error && typeof error === "object") {
    const { code, errno, syscall, cause } = error as NodeJS.ErrnoException & { cause?: unknown }
    if (code === "UNKNOWN" && syscall?.startsWith("spawn")) return true
    if (errno !== undefined && Math.abs(errno) === BLOCKED_BY_POLICY) return true
    if (cause && didWindowsRefuse(cause)) return true
  }
  const text = error instanceof Error ? error.message : String(error ?? "")
  return text.includes("spawn UNKNOWN") || POLICY_TEXT.test(text)
}

/** Runs a program of Windows and gives what it prints, or "" when it fails. */
export type RunWindowsProgram = (file: string, args: string[]) => Promise<string>

const run: RunWindowsProgram = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 5_000 }, (error, stdout) =>
      resolve(error ? "" : String(stdout))
    )
  })

/** Off is 0, on is 1. While Windows still evaluates (2), nothing is blocked. */
export async function isSmartAppControlOn(runProgram: RunWindowsProgram = run): Promise<boolean> {
  const printed = await runProgram("reg.exe", [
    "query",
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy",
    "/v",
    "VerifiedAndReputablePolicyState",
  ])
  return /REG_DWORD\s+0x1\s*$/m.test(printed)
}

/** The same error, or an `EngineBlockedError` if Windows refused to start the engine. */
export async function explainStartError(
  error: unknown,
  options: { platform?: NodeJS.Platform; runProgram?: RunWindowsProgram } = {}
): Promise<unknown> {
  if ((options.platform ?? process.platform) !== "win32") return error
  if (error instanceof EngineBlockedError || !didWindowsRefuse(error)) return error
  const isOn = await isSmartAppControlOn(options.runProgram)
  return new EngineBlockedError(isOn ? "smart-app-control" : "other", { cause: error })
}

const LOOK_EVERY_MS = 3_000

/**
 * Remembers that Windows blocks the engine. Windows shows a message for each try,
 * so the engine starts again only when the user asks for it, or by itself as soon
 * as Smart App Control is off.
 */
export class EngineBlockWatch {
  private block: EngineBlock | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private wasTurnedOff = false

  constructor(
    private readonly startAgain: () => void,
    private readonly isOn: () => Promise<boolean> = isSmartAppControlOn
  ) {}

  get current(): EngineBlock | undefined {
    return this.block
  }

  blockedBy(block: WindowsBlock): void {
    this.clear()
    this.block = block === "other" && this.wasTurnedOff ? "restart" : block
    if (block === "smart-app-control") this.lookLater()
  }

  /** The engine runs, or it starts again. */
  clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.block = undefined
  }

  private lookLater(): void {
    const timer = setTimeout(() => {
      void this.isOn().then((on) => {
        if (this.timer !== timer) return
        if (on) return this.lookLater()
        this.wasTurnedOff = true
        this.startAgain()
      })
    }, LOOK_EVERY_MS)
    timer.unref?.()
    this.timer = timer
  }
}
