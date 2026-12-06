export interface GatewayModelFallback {
  requestedModel: string
  servedModel: string
  servedModelLabel?: string
  reason?: string
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function extractModelFallbackFromHeaders(
  headers: Pick<Headers, "get"> | null | undefined
): GatewayModelFallback | null {
  if (!headers || typeof headers.get !== "function") return null
  const flag = headers.get("x-rayu-model-fallback")?.trim().toLowerCase()
  if (flag !== "true" && flag !== "1") return null

  const requestedModel = readTrimmedString(
    headers.get("x-rayu-requested-model")
  )
  const servedModel = readTrimmedString(headers.get("x-rayu-served-model"))
  if (!requestedModel || !servedModel) return null

  const servedModelLabel = readTrimmedString(
    headers.get("x-rayu-served-model-label")
  )
  const reason = readTrimmedString(headers.get("x-rayu-fallback-reason"))

  return {
    requestedModel,
    servedModel,
    ...(servedModelLabel ? { servedModelLabel } : {}),
    ...(reason ? { reason } : {}),
  }
}

export function extractModelFallbackFromRayuPayload(
  raw: unknown
): GatewayModelFallback | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const requestedModel = readTrimmedString(obj.requestedModel)
  const servedModel = readTrimmedString(obj.servedModel)
  if (!requestedModel || !servedModel) return null

  const servedModelLabel = readTrimmedString(obj.servedModelLabel)
  const reason = readTrimmedString(obj.fallbackReason)

  return {
    requestedModel,
    servedModel,
    ...(servedModelLabel ? { servedModelLabel } : {}),
    ...(reason ? { reason } : {}),
  }
}
