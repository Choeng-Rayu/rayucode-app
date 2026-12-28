import os from "node:os"
import { describe, expect, it } from "vitest"

import { TerminalPtyManager } from "../terminal-bridge"
import { commandsInTerminals, shortCommand } from "../terminal-commands"

describe("shortCommand", () => {
  it.each([
    ["npm run dev", "npm run dev"],
    ["/usr/local/bin/node /work/my-shop/node_modules/.bin/vite --port 80", "node vite --port 80"],
    ['"C:\\Program Files\\nodejs\\node.exe"  C:\\shop\\vite.js --open', "node.exe vite.js --open"],
    ["curl https://example.com/a", "curl https://example.com/a"],
  ])("%s", (line, short) => expect(shortCommand(line)).toBe(short))
})

describe("commandsInTerminals", () => {
  it("finds what is in front of each terminal on macOS and Linux", async () => {
    // Driver, shell and command. The second shell waits, and has something in the background.
    const table = `
      10     1    10     0 python3 -u -c driver
      11    10    11    12 /bin/zsh
      12    11    12    12 npm run dev
      13    12    12    12 node /work/shop/vite
      20     1    20     0 python3 -u -c driver
      21    20    21    21 /bin/zsh
      22    21    22    21 gitstatusd`
    expect(await commandsInTerminals([10, 20, 99], { platform: "darwin", runProgram: async () => table })).toEqual([
      "npm run dev",
      "",
      "",
    ])
  })

  it("finds the children of each shell on Windows", async () => {
    const asked: string[][] = []
    const runProgram = async (_file: string, args: string[]) => {
      asked.push(args)
      return '7 "C:\\node\\node.exe" C:\\npm\\npm-cli.js run dev\r\n'
    }
    expect(await commandsInTerminals([7, 8], { platform: "win32", runProgram })).toEqual(["node.exe npm-cli.js run dev", ""])
    expect(asked[0]!.at(-1)).toContain('-Filter "ParentProcessId=7 OR ParentProcessId=8"')
  })

  it("asks nobody when no terminal is open", async () => {
    const runProgram = () => Promise.reject(new Error("not needed"))
    expect(await commandsInTerminals([], { runProgram })).toEqual([])
  })
})

describe.skipIf(process.platform === "win32")("a real terminal", () => {
  it("tells what runs in it, and nothing once that has ended", async () => {
    const manager = new TerminalPtyManager()
    manager.create({ sessionId: "1:t", cwd: os.tmpdir(), fallbackCwd: os.tmpdir(), onData: () => {}, onExit: () => {} })
    const until = async (count: number) => {
      const end = Date.now() + 8_000
      let found = await manager.runningCommands()
      while (found.length !== count && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        found = await manager.runningCommands()
      }
      return found
    }
    try {
      manager.write("1:t", "sleep 77\r")
      const [first] = await until(1)
      expect(first?.command).toBe("sleep 77")
      manager.write("1:t", "\u0003")
      expect(await until(0)).toEqual([])
    } finally {
      manager.killAll()
    }
  }, 20_000)
})
