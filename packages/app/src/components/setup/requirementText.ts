import type { Requirement } from "@teros/shared"
import type { TFunction } from "i18next"

function itemKey(id: string): string {
  return id.replace(/\./g, "_")
}

export function requirementTitle(t: TFunction, item: Pick<Requirement, "id" | "kind" | "title">): string {
  if (item.kind === "app") return item.title
  return t(`setup.items.${itemKey(item.id)}.title`, { defaultValue: item.title })
}

export function requirementUnlocks(t: TFunction, item: Pick<Requirement, "id" | "kind">): string | null {
  if (item.kind === "app") return null
  const value = t(`setup.items.${itemKey(item.id)}.unlocks`, { defaultValue: "" })
  return value || null
}

export function requirementReason(t: TFunction, item: Pick<Requirement, "reason">): string | null {
  if (!item.reason) return null
  return t(`setup.reason.${item.reason.code}`, { ...(item.reason.params ?? {}), defaultValue: "" }) || null
}

export interface RequirementHelp {
  steps: string
  url: string | null
  open: string | null
}

export function requirementHelp(t: TFunction, item: Pick<Requirement, "id" | "title" | "detail">): RequirementHelp | null {
  const key = itemKey(item.id)
  const provider = item.id.startsWith("oauth.") ? item.title.replace(/ apps$/, "") : ""
  const own = t(`setup.help.${key}.steps`, { provider, defaultValue: "" })
  const generic = provider ? t("setup.help.oauth_generic.steps", { provider, defaultValue: "" }) : ""
  const steps = own || generic
  if (!steps) return null
  const base = own ? `setup.help.${key}` : "setup.help.oauth_generic"
  const url = own
    ? t(`${base}.url`, { defaultValue: "" })
    : t(`setup.consoleUrl.${item.detail ?? ""}`, { defaultValue: "" })
  return { steps, url: url || null, open: url ? t(`${base}.open`, { provider, defaultValue: "" }) || null : null }
}
