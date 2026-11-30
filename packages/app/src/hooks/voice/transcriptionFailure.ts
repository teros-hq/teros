import type { TFunction } from "i18next"

const NO_PROVIDER = /no transcription provider configured/i

export function transcriptionFailureReason(error: unknown, t: TFunction): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : ""
  if (NO_PROVIDER.test(raw)) return t("voice.noTranscriptionService")
  return raw.trim() || t("voice.transcriptionFailedUnknown")
}

export function transcriptionFailureText(error: unknown, t: TFunction): string {
  return t("voice.transcriptionFailedReason", {
    reason: transcriptionFailureReason(error, t),
  })
}
