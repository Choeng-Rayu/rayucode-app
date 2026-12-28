import { execFile } from "node:child_process"

/** A program that runs in a terminal of the app. It ends together with the app. */
export interface TerminalCommand {
  command: string
  /** The name of the folder in which the terminal was opened. */
  folder: string
}

/** Runs a program and gives what it prints, or "" when it fails. */
export type RunProgram = (file: string, args: string[]) => Promise<string>

const run: RunProgram = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: 3_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => resolve(error ? "" : String(stdout))
    )
  })

/** `"C:\Program Files\nodejs\node.exe" C:\shop\vite.js --port 80` is: node.exe vite.js --port 80 */
export function shortCommand(line: string): string {
  const words = line.match(/"[^"]*"|\S+/g) ?? []
  return words
    .map((word) => word.replaceAll('"', ""))
    .map((word) => (/^(?:[a-z]:)?[\\/]/i.test(word) ? word.split(/[\\/]/).pop() : word))
    .filter(Boolean)
    .join(" ")
}

/** What runs in terminals on macOS and Linux, by the program of the app that drives each one. */
async function unixCommands(drivers: readonly number[], runProgram: RunProgram) {
  const table = await runProgram("ps", ["-axo", "pid=,ppid=,pgid=,tpgid=,args="])
  const rows = table.split("\n").flatMap((line) => {
    const [, pid, parent, group, inFront, args] =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line) ?? []
    return args ? [{ pid: +pid!, parent: +parent!, group: +group!, inFront: +inFront!, args }] : []
  })
  return drivers.map((driver) => {
    const shell = rows.find((row) => row.parent === driver)
    // A shell that waits for the user is in front of its terminal itself.
    if (!shell || shell.inFront <= 0 || shell.inFront === shell.group) return ""
    return rows.find((row) => row.group === shell.inFront)?.args ?? ""
  })
}

/** On Windows the app starts the shell itself, so its commands are the children. */
async function windowsCommands(shells: readonly number[], runProgram: RunProgram) {
  const filter = shells.map((pid) => `ParentProcessId=${pid}`).join(" OR ")
  const table = await runProgram("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "${filter}" | Where-Object Name -ne 'conhost.exe' | ForEach-Object { "$($_.ParentProcessId) $(if ($_.CommandLine) { $_.CommandLine } else { $_.Name })" }`,
  ])
  const rows = table.split(/\r?\n/)
  return shells.map((pid) => rows.find((row) => row.startsWith(`${pid} `))?.slice(`${pid} `.length) ?? "")
}

/** The command in each terminal, or "" where the shell waits for the user. */
export async function commandsInTerminals(
  pids: readonly number[],
  { platform = process.platform, runProgram = run }: { platform?: NodeJS.Platform; runProgram?: RunProgram } = {}
): Promise<string[]> {
  if (pids.length === 0) return []
  const find = platform === "win32" ? windowsCommands : unixCommands
  return (await find(pids, runProgram)).map(shortCommand)
}
