/** @vitest-environment node */

import { describe, expect, it, vi } from "vitest"

import {
  errorCode,
  explainError,
  installPlainToasts,
  toPlainError,
  withPlainErrors,
} from "../shared/plain-error"

describe("explainError", () => {
  it.each([
    [
      "Error invoking remote method 'rayu:harness:archive-session': HarnessError: unknown_session: session does not exist",
      "This chat is no longer there.",
    ],
    [
      "Error invoking remote method 'rayu:harness:send-message': HarnessError: disconnected: Reconnecting to Rayu (attempt 1 of 10)…",
      "RayuCode lost the connection to its engine. Please try again in a moment.",
    ],
    ["busy: Session is busy", "This chat is still working. Try again when it is done."],
    ["connect ECONNREFUSED /tmp/rayu-api.sock", "RayuCode lost the connection to its engine. Please try again in a moment."],
    ["TypeError: fetch failed", "No connection to the internet. Please try again when you are online."],
    ["ENOSPC: no space left on device, write", "There is no space left on this disk."],
    ["EACCES: permission denied, open '/etc/hosts'", "RayuCode is not allowed to do that on this computer."],
    ["TypeError: Cannot read properties of undefined (reading 'id')", "That did not work. Please try again."],
    ['[\n  {\n    "code": "invalid_type",\n    "path": []\n  }\n]', "That did not work. Please try again."],
    ["x".repeat(400), "That did not work. Please try again."],
    ["", "That did not work. Please try again."],
    ["invalid_request: the folder is not a git repository", "The folder is not a git repository"],
    ["Error: internal: Cannot compact an empty chat", "Cannot compact an empty chat"],
  ])("%s", (raw, words) => {
    expect(explainError(new Error(raw))).toBe(words)
    // Whoever explains it once more does no harm.
    expect(explainError(explainError(raw))).toBe(words)
  })

  it("leaves sentences for the user as they are", () => {
    for (const text of [
      'Failed to archive "Fix the login page"',
      "Select or start a live session, then pick Plan mode in the composer.",
      "Note: this folder has 3 changes that are not saved.",
      "https://rayucode.com could not be opened.",
      "git: 'pul' is not a git command.",
      "សូមព្យាយាមម្ដងទៀត។",
    ]) {
      expect(explainError(text)).toBe(text)
    }
  })

  it("keeps the cause and the code for the program", () => {
    const raw = new Error(
      "Error invoking remote method 'x': HarnessError: unknown_session: session does not exist"
    )
    const plain = toPlainError(raw)
    expect(plain.message).toBe("This chat is no longer there.")
    expect(plain).toMatchObject({ cause: raw, code: "unknown_session" })
    expect(errorCode(Object.assign(new Error("no"), { code: "busy" }))).toBe("busy")
    expect(errorCode(new Error("Something else"))).toBeUndefined()
  })
})

describe("withPlainErrors", () => {
  it("changes only what fails, and works with a frozen interface", async () => {
    const stop = () => "stopped"
    const api = Object.freeze({
      version: 3,
      chats: Object.freeze({
        list: async (count: number) => ["a", "b", "c"].slice(0, count),
        archive: async () => {
          throw new Error("Error invoking remote method 'y': HarnessError: busy: Session is busy")
        },
        onChange: () => stop,
      }),
    })
    const plain = withPlainErrors(api)
    expect(plain.version).toBe(3)
    expect(plain.chats).toBe(plain.chats)
    expect(plain.chats.onChange()).toBe(stop)
    expect("remove" in plain.chats).toBe(false)
    expect((plain as { settings?: unknown }).settings).toBeUndefined()
    await expect(plain.chats.list(2)).resolves.toEqual(["a", "b"])
    await expect(plain.chats.archive()).rejects.toThrow(
      "This chat is still working. Try again when it is done."
    )
  })
})

describe("installPlainToasts", () => {
  it("explains texts, and keeps everything else", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.fn()
    const toast = { error }
    installPlainToasts(toast)
    toast.error("HarnessError: busy: Session is busy" as never)
    toast.error("Pick a folder first." as never, { id: "x" } as never)
    toast.error("Something went wrong" as never, { description: "unknown_session: gone" } as never)
    expect(error.mock.calls).toEqual([
      ["This chat is still working. Try again when it is done."],
      ["Pick a folder first.", { id: "x" }],
      ["Something went wrong", { description: "This chat is no longer there." }],
    ])
    expect(warn).toHaveBeenCalledWith("[RayuCode]", "HarnessError: busy: Session is busy")
  })
})
