export type ChatLocale = "es" | "en"

export function localeFor(edition: string, language: string | undefined, cloudLocale: ChatLocale): ChatLocale {
  if (edition === "cloud") return cloudLocale
  return language?.toLowerCase().startsWith("es") ? "es" : "en"
}
