const SECRET_VARIABLES = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]

export const REDACTED = "[redacted]"

export function secretsOf(env: Record<string, string> | null | undefined): string[] {
  if (!env) return []
  return SECRET_VARIABLES.map((name) => env[name]).filter(
    (value): value is string => typeof value === "string" && value.length >= 8,
  )
}

export function redactKeys<T>(value: T, secrets: readonly string[]): T {
  if (secrets.length === 0) return value
  if (typeof value === "string") {
    let out: string = value
    for (const secret of secrets) out = out.split(secret).join(REDACTED)
    return out as T
  }
  if (Array.isArray(value)) return value.map((item) => redactKeys(item, secrets)) as T
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = redactKeys(item, secrets)
    return out as T
  }
  return value
}
