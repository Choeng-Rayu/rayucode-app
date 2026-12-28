import { execFile, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"

import { expandHomePath } from "./shared/path-and-git-guards.js"
import { commandsInTerminals, type TerminalCommand } from "./terminal-commands.js"

function killProcessTreeBestEffort(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid) {
    try {
      execFile(
        "taskkill.exe",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, timeout: 3_000 },
        () => {
          try {
            child.kill()
          } catch {
            // already exited
          }
        }
      )
      return
    } catch {
      // fall through
    }
  }
  try {
    child.kill("SIGTERM")
  } catch {
    // ignore
  }
}

function interruptWindowsShellChildren(shellPid: number | undefined): void {
  if (process.platform !== "win32" || !shellPid) return
  try {
    const psScript = `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${shellPid}" -ErrorAction SilentlyContinue | ForEach-Object { taskkill.exe /PID $_.ProcessId /T /F | Out-Null }`
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, timeout: 3_000 },
      () => {}
    )
  } catch {
    // best-effort interrupt
  }
}

function normalizeWindowsTerminalOutput(text: string): string {
  return text.replace(/\r?\n/g, "\r\n")
}

export interface TerminalCommandResult {
  id: string
  prompt: string
  command: string
  output: string
  exitCode: number
  durationMs: number
  isOk: boolean
  isError: boolean
}

const MAX_OUTPUT_BYTES = 128 * 1024

function resolveDefaultShell(): string {
  if (process.platform === "win32") {
    return process.env.COMSPEC ?? "cmd.exe"
  }
  const envShell = process.env.SHELL?.trim()
  if (envShell && fs.existsSync(envShell)) {
    return envShell
  }
  const candidates =
    process.platform === "darwin"
      ? ["/bin/zsh", "/bin/bash", "/bin/sh"]
      : ["/bin/bash", "/bin/zsh", "/bin/sh"]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return "/bin/sh"
}

export async function runTerminalCommand(
  cwd: string,
  command: string,
  timeoutMs = 30_000
): Promise<TerminalCommandResult> {
  const startedAt = Date.now()
  const shell = resolveDefaultShell()

  return new Promise((resolve) => {
    const child =
      process.platform === "win32"
        ? spawn(command, {
            cwd,
            env: process.env,
            shell,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : spawn(shell, ["-lc", command], {
            cwd,
            env: process.env,
            stdio: ["ignore", "pipe", "pipe"],
          })

    let output = ""
    let truncated = false
    let timedOut = false

    const append = (chunk: Buffer) => {
      if (truncated) return
      const text = chunk.toString("utf8")
      if (output.length + text.length > MAX_OUTPUT_BYTES) {
        output += text.slice(0, MAX_OUTPUT_BYTES - output.length)
        output += "\n[output truncated at 128 KB]"
        truncated = true
      } else {
        output += text
      }
    }

    child.stdout?.on("data", append)
    child.stderr?.on("data", append)

    const timer = setTimeout(() => {
      timedOut = true
      killProcessTreeBestEffort(child)
    }, timeoutMs)

    child.once("error", (err) => {
      clearTimeout(timer)
      resolve({
        id: `term_${Date.now()}`,
        prompt: "$",
        command,
        output: err.message,
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        isOk: false,
        isError: true,
      })
    })

    child.once("close", (code) => {
      clearTimeout(timer)
      const exitCode = timedOut ? 124 : (code ?? 1)
      const trimmed = output.trimEnd()
      const finalOutput = timedOut
        ? `${trimmed}\n[timed out after ${Math.round(timeoutMs / 1000)}s]`.trim()
        : trimmed || `(exit ${exitCode})`
      resolve({
        id: `term_${Date.now()}`,
        prompt: "$",
        command,
        output: finalOutput,
        exitCode,
        durationMs: Date.now() - startedAt,
        isOk: exitCode === 0,
        isError: exitCode !== 0,
      })
    })
  })
}

const PTY_DRIVER_PY = `
import fcntl, json, os, pty, select, signal, struct, sys, termios

shell = sys.argv[1]
cols = max(20, int(sys.argv[2]))
rows = max(5, int(sys.argv[3]))

pid, master_fd = pty.fork()
if pid == 0:
    try:
        os.setsid()
    except OSError:
        pass
    os.environ["TERM"] = "xterm-256color"
    os.environ["COLORTERM"] = "truecolor"
    try:
        os.execv(shell, [shell, "-i", "-l"])
    except OSError:
        os.execv("/bin/sh", ["/bin/sh", "-i"])

stop_requested = False

def terminate_child_group(signum=None, frame=None):
    global stop_requested
    stop_requested = True
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass

signal.signal(signal.SIGTERM, terminate_child_group)
signal.signal(signal.SIGHUP, terminate_child_group)

def set_size(c, r):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
        os.kill(pid, signal.SIGWINCH)
    except OSError:
        pass

def write_all(fd, data):
    view = memoryview(data)
    while view:
        written = os.write(fd, view)
        view = view[written:]

set_size(cols, rows)
stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
in_buf = b""

while not stop_requested:
    try:
        rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.25)
    except InterruptedError:
        continue

    if master_fd in rlist:
        try:
            data = os.read(master_fd, 8192)
            if not data:
                break
            write_all(stdout_fd, data)
        except OSError:
            break

    if stdin_fd in rlist:
        try:
            chunk = os.read(stdin_fd, 8192)
        except OSError:
            break
        if not chunk:
            break
        in_buf += chunk
        while b"\\n" in in_buf:
            line, in_buf = in_buf.split(b"\\n", 1)
            if not line.strip():
                continue
            try:
                msg = json.loads(line.decode("utf-8", "ignore"))
                t = msg.get("t")
                if t == "d":
                    d = msg.get("d", "")
                    if d:
                        write_all(master_fd, d.encode("utf-8"))
                elif t == "r":
                    set_size(max(20, int(msg.get("c", 80))), max(5, int(msg.get("r", 24))))
            except Exception:
                pass

    try:
        wpid, _ = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            break
    except ChildProcessError:
        break

terminate_child_group()
try:
    os.waitpid(pid, os.WNOHANG)
except ChildProcessError:
    pass
try:
    os.close(master_fd)
except OSError:
    pass
`

function resolveExistingCwd(candidate: string | undefined, fallback: string): string {
  const raw = (candidate?.trim() || fallback).trim()
  const expanded = expandHomePath(raw)
  const resolved = path.resolve(expanded)
  try {
    if (fs.statSync(resolved).isDirectory()) {
      return resolved
    }
  } catch {
    // fall through
  }
  return fallback
}

interface WindowsLineSessionState {
  lineBuffer: string
  history: string[]
  historyIndex: number
  onData: (data: string) => void
}

interface PtySessionEntry {
  child: ChildProcess
  cwd: string
  generation: number
  winState?: WindowsLineSessionState
}

export class TerminalPtyManager {
  private sessions = new Map<string, PtySessionEntry>()
  private nextGeneration = 0

  create(options: {
    sessionId: string
    cwd?: string
    fallbackCwd: string
    cols?: number
    rows?: number
    onData: (data: string) => void
    onExit: (exitCode: number) => void
  }): { ok: boolean; cwd: string; shell: string } {
    this.kill(options.sessionId)

    const generation = ++this.nextGeneration
    const cwd = resolveExistingCwd(options.cwd, options.fallbackCwd)
    const cols = Math.max(20, Math.min(400, options.cols ?? 96))
    const rows = Math.max(5, Math.min(200, options.rows ?? 28))
    const shell = resolveDefaultShell()
    const isWindows = process.platform === "win32"

    const child = isWindows
      ? spawn(shell, ["/q"], {
          cwd,
          env: { ...process.env, TERM: "xterm-256color" },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn("python3", ["-u", "-c", PTY_DRIVER_PY, shell, String(cols), String(rows)], {
          cwd,
          env: {
            ...process.env,
            TERM: "xterm-256color",
            COLORTERM: "truecolor",
          },
          stdio: ["pipe", "pipe", "pipe"],
        })

    const winState: WindowsLineSessionState | undefined = isWindows
      ? {
          lineBuffer: "",
          history: [],
          historyIndex: -1,
          onData: options.onData,
        }
      : undefined

    this.sessions.set(options.sessionId, { child, cwd, generation, winState })
    if (isWindows) {
      options.onData(
        "[Windows terminal mode: interactive piped shell (local line editing, no ConPTY resize)]\r\n"
      )
      // Print an initial prompt immediately so the user sees the active working directory.
      child.stdin?.write("cd\r\n")
    }

    const stdoutDecoder = new StringDecoder("utf8")
    const stderrDecoder = new StringDecoder("utf8")

    const emitOutput = (rawText: string) => {
      if (!rawText) return
      options.onData(isWindows ? normalizeWindowsTerminalOutput(rawText) : rawText)
    }

    child.stdout?.on("data", (buf: Buffer) => {
      const current = this.sessions.get(options.sessionId)
      if (!current || current.generation !== generation) return
      emitOutput(stdoutDecoder.write(buf))
    })
    child.stderr?.on("data", (buf: Buffer) => {
      const current = this.sessions.get(options.sessionId)
      if (!current || current.generation !== generation) return
      emitOutput(stderrDecoder.write(buf))
    })
    child.once("error", (err) => {
      const current = this.sessions.get(options.sessionId)
      if (!current || current.generation !== generation) return
      options.onData(`\r\n[terminal error: ${err.message}]\r\n`)
    })
    child.once("close", (code) => {
      const restOut = stdoutDecoder.end()
      const restErr = stderrDecoder.end()
      const current = this.sessions.get(options.sessionId)
      if (current && current.generation === generation) {
        emitOutput(restOut)
        emitOutput(restErr)
        this.sessions.delete(options.sessionId)
        options.onExit(code ?? 0)
      }
    })

    return { ok: true, cwd, shell }
  }

  private replaceWindowsLine(
    winState: WindowsLineSessionState,
    nextLine: string
  ): void {
    if (winState.lineBuffer.length > 0) {
      winState.onData("\b \b".repeat(winState.lineBuffer.length))
    }
    winState.lineBuffer = nextLine
    if (nextLine.length > 0) {
      winState.onData(nextLine)
    }
  }

  private handleWindowsInput(entry: PtySessionEntry, data: string): void {
    const winState = entry.winState
    const stdin = entry.child.stdin
    if (!winState || !stdin || stdin.destroyed) return

    let i = 0
    while (i < data.length) {
      const ch = data[i]!

      // Escape sequences (arrow keys / function keys from xterm.js)
      if (ch === "\x1b") {
        if (data.startsWith("\x1b[A", i)) {
          // Up arrow -> previous command history
          if (winState.history.length > 0) {
            const nextIdx =
              winState.historyIndex <= 0
                ? 0
                : winState.historyIndex - 1
            winState.historyIndex = nextIdx
            this.replaceWindowsLine(winState, winState.history[nextIdx] ?? "")
          }
          i += 3
          continue
        }
        if (data.startsWith("\x1b[B", i)) {
          // Down arrow -> next command history
          if (winState.history.length > 0 && winState.historyIndex >= 0) {
            const nextIdx = winState.historyIndex + 1
            if (nextIdx >= winState.history.length) {
              winState.historyIndex = winState.history.length
              this.replaceWindowsLine(winState, "")
            } else {
              winState.historyIndex = nextIdx
              this.replaceWindowsLine(winState, winState.history[nextIdx] ?? "")
            }
          }
          i += 3
          continue
        }
        // Consume CSI sequence `\x1b[...<letter>` so raw escapes never corrupt cmd.exe stdin.
        if (data[i + 1] === "[") {
          let j = i + 2
          while (j < data.length && !/[A-Za-z~]/.test(data[j]!)) {
            j += 1
          }
          i = Math.min(data.length, j + 1)
          continue
        }
        i += 1
        continue
      }

      // Ctrl+C -> cancel line buffer and interrupt active child processes
      if (ch === "\x03") {
        winState.lineBuffer = ""
        winState.historyIndex = winState.history.length
        winState.onData("^C\r\n")
        interruptWindowsShellChildren(entry.child.pid)
        i += 1
        continue
      }

      // Ctrl+L (Clear button in UI) -> do not inject Form Feed into cmd.exe stdin
      if (ch === "\x0c") {
        i += 1
        continue
      }

      // Backspace (xterm sends 0x7f DEL or 0x08 BS)
      if (ch === "\x7f" || ch === "\x08") {
        if (winState.lineBuffer.length > 0) {
          winState.lineBuffer = winState.lineBuffer.slice(0, -1)
          winState.onData("\b \b")
        }
        i += 1
        continue
      }

      // Enter (\r, \r\n, or \n) -> flush full line with CRLF to piped cmd.exe
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && data[i + 1] === "\n") {
          i += 1
        }
        const cmd = winState.lineBuffer
        winState.lineBuffer = ""
        winState.onData("\r\n")
        const trimmed = cmd.trim()
        if (trimmed && winState.history[winState.history.length - 1] !== trimmed) {
          winState.history.push(trimmed)
          if (winState.history.length > 100) {
            winState.history.shift()
          }
        }
        winState.historyIndex = winState.history.length
        stdin.write(`${cmd}\r\n`)
        i += 1
        continue
      }

      // Ignore other non-tab control characters
      const code = ch.charCodeAt(0)
      if (code < 0x20 && ch !== "\t") {
        i += 1
        continue
      }

      winState.lineBuffer += ch
      winState.onData(ch)
      i += 1
    }
  }

  write(sessionId: string, data: string): { ok: boolean } {
    const entry = this.sessions.get(sessionId)
    if (!entry?.child.stdin || entry.child.stdin.destroyed) {
      return { ok: false }
    }
    try {
      if (process.platform === "win32") {
        this.handleWindowsInput(entry, data)
      } else {
        entry.child.stdin.write(`${JSON.stringify({ t: "d", d: data })}\n`)
      }
      return { ok: true }
    } catch {
      return { ok: false }
    }
  }

  resize(sessionId: string, cols: number, rows: number): { ok: boolean } {
    const entry = this.sessions.get(sessionId)
    if (!entry?.child.stdin || entry.child.stdin.destroyed) {
      return { ok: false }
    }
    if (process.platform === "win32") {
      return { ok: true }
    }
    try {
      entry.child.stdin.write(
        `${JSON.stringify({
          t: "r",
          c: Math.max(20, Math.min(400, Math.round(cols))),
          r: Math.max(5, Math.min(200, Math.round(rows))),
        })}\n`
      )
      return { ok: true }
    } catch {
      return { ok: false }
    }
  }

  kill(sessionId: string): { ok: boolean } {
    const entry = this.sessions.get(sessionId)
    if (!entry) return { ok: false }
    this.sessions.delete(sessionId)
    try {
      entry.child.stdin?.end()
      killProcessTreeBestEffort(entry.child)
    } catch {
      // ignore
    }
    return { ok: true }
  }

  /** What still runs in the terminals. It ends together with them. */
  async runningCommands(): Promise<TerminalCommand[]> {
    const open = [...this.sessions.values()].filter(({ child }) => child.pid)
    const commands = await commandsInTerminals(open.map(({ child }) => child.pid!))
    return open.flatMap(({ cwd }, index) =>
      commands[index] ? [{ command: commands[index], folder: path.basename(cwd) }] : []
    )
  }

  /** Ends all terminals, or only those whose id starts with `prefix`. */
  killAll(prefix = ""): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      if (sessionId.startsWith(prefix)) this.kill(sessionId)
    }
  }
}
