/**
 * Errors in words for the user. The engine, the system and Electron put codes,
 * class names and addresses into their texts. Those belong into the log.
 */

const OFFLINE = "RayuCode lost the connection to its engine. Please try again in a moment."
const FAILED = "That did not work. Please try again."

/** What the codes of the engine mean for the user. */
const BY_CODE: Record<string, string> = {
  disconnected: OFFLINE,
  connect_failed: OFFLINE,
  timeout: "That took too long. Please try again.",
  RPC_TIMEOUT: "That took too long. Please try again.",
  unknown_session: "This chat is no longer there.",
  busy: "This chat is still working. Try again when it is done.",
  unsupported: "This needs a newer RayuCode engine. RayuCode updates it by itself.",
  unsupported_version: "This needs a newer RayuCode engine. RayuCode updates it by itself.",
  unknown_request: "This needs a newer RayuCode engine. RayuCode updates it by itself.",
  auth_required: "Please sign in to RayuCode again.",
}

/** What the system reports, wherever it stands in the text. */
const BY_SYSTEM: [RegExp, string][] = [
  [/\b(ECONNREFUSED|ECONNRESET|EPIPE|ENOTCONN|socket hang up)\b|\b(socket|connection|bridge)\b.{0,24}\bclosed\b/i, OFFLINE],
  [/\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH)\b|\bfetch failed\b|\bFailed to fetch\b/i, "No connection to the internet. Please try again when you are online."],
  [/\b(ETIMEDOUT|ESOCKETTIMEDOUT)\b/, "That took too long. Please try again."],
  [/\bENOSPC\b/, "There is no space left on this disk."],
  [/\b(EACCES|EPERM)\b/, "RayuCode is not allowed to do that on this computer."],
  [/\bENOENT\b/, "The file or folder is no longer there."],
]

/** Class names and Electron's own words in front of the message. */
const WRAPPERS = /^(?:Error invoking remote method '[^']*'|(?:[A-Z]\w*)?Error|Uncaught(?: \(in promise\))?):?\s+/
/** "unknown_session: session does not exist" */
const CODE = new RegExp(
  `^(${[...Object.keys(BY_CODE), "invalid_request", "internal", "unexpected_reply"].join("|")}):\\s+`
)

/** Traces of a program: nothing that helps the user. */
const TECHNICAL =
  /^\s*[[{]|\[object |\b(undefined|NaN)\b|\bis not (a function|iterable)\b|\bCannot read propert|\bUnexpected token\b|\binvalid_(type|union|enum_value|string)\b|\n\s+at |\b0x[0-9a-f]{4,}|\/(?:node_modules|\.sock)\b|\bpanicked\b|\bno harness API\b/

function rawText(error: unknown): string {
  if (typeof error === "string") return error
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message)
  return error === undefined || error === null ? "" : String(error)
}

/** The code of the engine, when the text begins with one that we know. */
export function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code
  }
  let text = rawText(error).trim()
  while (WRAPPERS.test(text)) text = text.replace(WRAPPERS, "")
  return CODE.exec(text)?.[1]
}

/** One short sentence for the user. A text that is already one stays as it is. */
export function explainError(error: unknown): string {
  const raw = rawText(error).trim()
  let text = raw
  while (WRAPPERS.test(text)) text = text.replace(WRAPPERS, "")
  const code = CODE.exec(text)?.[1] ?? errorCode(error)
  if (code && BY_CODE[code]) return BY_CODE[code]
  for (const [pattern, words] of BY_SYSTEM) if (pattern.test(text)) return words
  text = text.replace(CODE, "").trim()
  if (!text || text.length > 300 || TECHNICAL.test(text)) return FAILED
  return text === raw ? text : text.charAt(0).toUpperCase() + text.slice(1)
}

/** The same error in plain words. Its `cause` and `code` keep what it was. */
export function toPlainError(error: unknown): Error {
  const code = errorCode(error)
  return Object.assign(new Error(explainError(error), { cause: error }), code ? { code } : {})
}

/**
 * Wraps the functions that a page calls in the main process: whatever fails
 * there reaches the page in plain words.
 */
export function withPlainErrors<T extends object>(api: T): T {
  const known = new Map<PropertyKey, unknown>()
  return new Proxy({} as T, {
    has: (_target, key) => key in api,
    ownKeys: () => Reflect.ownKeys(api),
    getOwnPropertyDescriptor: (_target, key) =>
      key in api ? { configurable: true, enumerable: true } : undefined,
    get: (_target, key) => {
      const value = Reflect.get(api, key) as unknown
      if (typeof value === "object" && value !== null) {
        if (!known.has(key)) known.set(key, withPlainErrors(value))
        return known.get(key)
      }
      if (typeof value !== "function") return value
      return (...args: unknown[]) => {
        const result = Reflect.apply(value, api, args) as unknown
        return result instanceof Promise
          ? result.catch((error: unknown) => {
              throw toPlainError(error)
            })
          : result
      }
    },
  })
}

/** Texts that come as values, such as `{ ok: false, error }`, end in a toast too. */
export function installPlainToasts(toast: { error: (message: never, ...rest: never[]) => unknown }): void {
  const show = toast.error as (message: unknown, ...rest: unknown[]) => unknown
  toast.error = (message: unknown, ...rest: unknown[]) => {
    const words = typeof message === "string" ? explainError(message) : message
    if (words !== message) console.warn("[RayuCode]", message)
    const [options, ...more] = rest as [{ description?: unknown } | undefined, ...unknown[]]
    return typeof options?.description === "string"
      ? show(words, { ...options, description: explainError(options.description) }, ...more)
      : show(words, ...rest)
  }
}
