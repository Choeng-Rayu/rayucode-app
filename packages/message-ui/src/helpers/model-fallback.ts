export interface ModelFallbackNoticePayload {
  requestedModel: string;
  servedModel: string;
  servedModelLabel?: string;
  reason?: string;
  message: string;
}

export function formatModelFallbackNotice(
  requestedModel: string,
  servedModel: string,
  servedModelLabel?: string,
): string {
  const requested = requestedModel.trim();
  const served = servedModel.trim();
  const servedDisplay = servedModelLabel?.trim() || served;
  return `Model "${requested}" is temporarily unavailable — Rayu automatically switched to "${servedDisplay}" (equivalent capability) for this response.`;
}

export function extractModelFallbackFromFrame(
  frame: Record<string, unknown>,
): ModelFallbackNoticePayload | null {
  const requestedModel =
    typeof frame.requested_model === "string"
      ? frame.requested_model.trim()
      : "";
  const servedModel =
    typeof frame.served_model === "string" ? frame.served_model.trim() : "";
  if (!requestedModel || !servedModel) return null;

  const servedModelLabel =
    typeof frame.served_model_label === "string" &&
    frame.served_model_label.trim()
      ? frame.served_model_label.trim()
      : undefined;
  const reason =
    typeof frame.reason === "string" && frame.reason.trim()
      ? frame.reason.trim()
      : undefined;
  const message =
    typeof frame.message === "string" && frame.message.trim()
      ? frame.message.trim()
      : formatModelFallbackNotice(
          requestedModel,
          servedModel,
          servedModelLabel,
        );

  return {
    requestedModel,
    servedModel,
    ...(servedModelLabel ? { servedModelLabel } : {}),
    ...(reason ? { reason } : {}),
    message,
  };
}
