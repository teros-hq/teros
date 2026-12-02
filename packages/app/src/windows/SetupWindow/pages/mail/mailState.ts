import type { Requirement } from "@teros/shared"

export type MailMode = "domain" | "test"
export const RESEND_TEST_SENDER = "onboarding@resend.dev"

export type MailBadge = { tone: "g" | "a" | "r"; key: "active" | "off" | "broken" }

export function mailBadge(item: Requirement | undefined): MailBadge {
  if (item?.state === "ready") return { tone: "g", key: "active" }
  if (item?.state === "broken") return { tone: "r", key: "broken" }
  return { tone: "a", key: "off" }
}

export function initialMode(fromEmail: string): MailMode {
  return fromEmail === RESEND_TEST_SENDER ? "test" : "domain"
}

export function fieldValue(item: Requirement | undefined, key: string): string {
  return item?.fields?.find((f) => f.key === key)?.value ?? ""
}

export function keyIsSet(item: Requirement | undefined): boolean {
  return !!item?.fields?.find((f) => f.key === "resendApiKey")?.isSet
}

export function failureHint(message: string): "badKey" | "domain" | "other" {
  if (/\b(401|403)\b|api key|unauthor/i.test(message) && !/domain/i.test(message)) return "badKey"
  if (/domain|verif|from/i.test(message)) return "domain"
  return "other"
}

export function readableFailure(message: string): string {
  const at = message.indexOf("{")
  if (at < 0) return message
  try {
    const body = JSON.parse(message.slice(at))
    const status = /HTTP (\d+)/.exec(message)?.[1]
    return body?.message ? `${body.message}${status ? ` (HTTP ${status})` : ""}` : message
  } catch {
    return message
  }
}
