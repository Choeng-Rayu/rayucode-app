/** Electron puts its own words in front of an error of the main process. */
const IPC_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/

/** The error as the main process has thrown it, so that a page can show it. */
export function plainIpcError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  return new Error(message.replace(IPC_PREFIX, ""), { cause: error })
}
