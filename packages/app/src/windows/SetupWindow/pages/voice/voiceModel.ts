import type { Requirement } from "@teros/shared"
import { isLocalServiceBusy } from "@teros/shared"

export type VoiceServiceId = "openai" | "groq" | "eleven" | "server"
export type VoiceStage = "choose" | "local" | "localActive" | "onlineActive"

export interface VoiceService {
  id: VoiceServiceId
  provider: "whisper" | "elevenlabs"
  url: string
  model: string
  keyRequired: boolean
  preset: boolean
}

export const VOICE_ITEM_ID = "voice.notes"
export const VOICE_VARIANT = "small"

export const VOICE_SERVICES: VoiceService[] = [
  { id: "openai", provider: "whisper", url: "https://api.openai.com/v1", model: "whisper-1", keyRequired: true, preset: true },
  { id: "groq", provider: "whisper", url: "https://api.groq.com/openai/v1", model: "whisper-large-v3", keyRequired: true, preset: true },
  { id: "eleven", provider: "elevenlabs", url: "", model: "", keyRequired: true, preset: false },
  { id: "server", provider: "whisper", url: "", model: "", keyRequired: false, preset: false },
]

export function serviceById(id: VoiceServiceId): VoiceService {
  return VOICE_SERVICES.find((s) => s.id === id) ?? VOICE_SERVICES[0]
}

export function fieldValue(item: Requirement, key: string): string {
  return item.fields?.find((f) => f.key === key)?.value ?? ""
}

export function keyIsSet(item: Requirement): boolean {
  return item.fields?.find((f) => f.key === "apiKey")?.isSet === true
}

export function savedService(item: Requirement): VoiceServiceId | null {
  if (item.state !== "ready" || item.local?.active) return null
  if (fieldValue(item, "provider") === "elevenlabs") return "eleven"
  const url = fieldValue(item, "baseUrl")
  if (!url) return item.fields ? "openai" : null
  if (/^https?:\/\/api\.openai\.com(\/|$)/i.test(url)) return "openai"
  if (/^https?:\/\/api\.groq\.com(\/|$)/i.test(url)) return "groq"
  return "server"
}

export function voiceStage(item: Requirement): VoiceStage {
  const local = item.local
  if (local && (isLocalServiceBusy(local.status) || (local.status.phase === "failed" && local.status.variant))) return "local"
  if (item.state === "ready" && local?.active) return "localActive"
  if (item.state === "ready") return "onlineActive"
  return "choose"
}
